/**
 * One-photo, multi-card detector.
 *
 * Pass 1 finds every card in the same photo:
 *  - separate cards from the background with a border-colour flood fill,
 *  - fit an oriented rectangle (PCA + diagonal corner extremes) to each object,
 *  - split touching or overlapping cards with Hough lines when needed,
 *  - return perspective quads in source-photo coordinates.
 *
 * Everything runs locally in the browser. No image leaves the device.
 */

export interface Point {
  x: number;
  y: number;
}

export interface CardBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DetectedCard {
  id: string;
  /** 0-based, reading order (top to bottom, left to right). */
  index: number;
  /** Source-photo pixels, clockwise: top-left, top-right, bottom-right, bottom-left. */
  corners: [Point, Point, Point, Point];
  box: CardBox;
  center: Point;
  /** Clockwise rotation of the card in the photo, in degrees (-90..90). */
  angleDeg: number;
  widthPx: number;
  heightPx: number;
  aspect: number;
  fillRatio: number;
  areaFraction: number;
  detectionScore: number;
  source: 'foreground' | 'hough-split' | 'fallback' | 'manual';
  /** Aligned-edge support for each side (top, right, bottom, left) of an edge quad. */
  sideSupport?: [number, number, number, number];
  /** Colour step between the inside and outside of each side (0..1). Carpet texture scores near 0. */
  borderContrast?: number;
  /** Rotation applied after perspective correction (manual crop editor). */
  rotation?: 0 | 90 | 180 | 270;
  /** True when a side was inferred/hidden, so only part of the card is visible. */
  partial?: boolean;
}

export interface CardDetectionResult {
  cards: DetectedCard[];
  debug: string[];
  method: 'foreground' | 'hough-split' | 'hough' | 'fallback' | 'none';
  workWidth: number;
  workHeight: number;
  sourceWidth: number;
  sourceHeight: number;
  /** Cards found before the 10-card limit was applied. */
  totalFound: number;
  /** Overlapping or unclear card-like candidates left out because boundaries were unreliable. */
  discardedCandidates?: number;
  overlayDataUrl: string;
}

export const MAX_CARDS_PER_PHOTO = 10;
const CARD_ASPECT = 63 / 88;
const WORK_MAX_SIDE = 900;

function makeCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  return canvas;
}

function get2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Your browser could not create a canvas for image processing.');
  return ctx;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

export interface ShapeFit {
  aspect: number;
  fillRatio: number;
  areaFraction: number;
  score: number;
  valid: boolean;
  reason: string;
}

/** Pure shape gate used for every foreground / Hough component. */
export function scoreCardShape(input: {
  area: number;
  major: number;
  minor: number;
  imageArea: number;
}): ShapeFit {
  const { area, major, minor, imageArea } = input;
  if (major <= 0 || minor <= 0 || imageArea <= 0) {
    return { aspect: 0, fillRatio: 0, areaFraction: 0, score: 0, valid: false, reason: 'empty shape' };
  }
  const aspect = minor / major;
  const fillRatio = area / (major * minor);
  const areaFraction = (major * minor) / imageArea;
  const aspectDelta = Math.abs(aspect - CARD_ASPECT);
  let reason = '';
  if (areaFraction < 0.008) reason = 'too small';
  else if (areaFraction > 0.94) reason = 'covers whole frame';
  else if (aspect < 0.5 || aspect > 0.87) reason = 'not card proportions';
  else if (fillRatio < 0.62) reason = 'not rectangular enough';
  const aspectScore = clamp(1 - aspectDelta / 0.18, 0, 1);
  const fillScore = clamp((fillRatio - 0.62) / 0.33, 0, 1);
  const sizeScore = clamp(areaFraction / 0.035, 0, 1);
  const score = Math.round((0.5 * fillScore + 0.3 * aspectScore + 0.2 * sizeScore) * 1000) / 1000;
  return { aspect, fillRatio, areaFraction, score, valid: reason === '', reason };
}

interface Component {
  id: number;
  area: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  meanX: number;
  meanY: number;
  theta: number;
  ux: number;
  uy: number;
  vx: number;
  vy: number;
  major: number;
  minor: number;
  tl: Point;
  tr: Point;
  br: Point;
  bl: Point;
  center: Point;
  shape: ShapeFit;
  polygonArea?: number;
}

interface ComponentStats {
  area: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  sumX: number;
  sumY: number;
  sumXX: number;
  sumYY: number;
  sumXY: number;
}

function polygonArea(points: Point[]): number {
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2;
}

/**
 * Label connected components and fit an oriented card rectangle to each.
 * `mask[i] === 1` means the pixel belongs to an object. Image-border touching
 * components are kept: a close-up card can touch the photo edge.
 */
export function findComponents(mask: Uint8Array, width: number, height: number): Component[] {
  const total = width * height;
  const labels = new Int32Array(total);
  const stack = new Int32Array(total);
  const raw: ComponentStats[] = [];

  for (let start = 0; start < total; start++) {
    if (!mask[start] || labels[start]) continue;
    const label = raw.length + 1;
    let sp = 0;
    stack[sp++] = start;
    labels[start] = label;
    const stats: ComponentStats = {
      area: 0,
      minX: width,
      maxX: -1,
      minY: height,
      maxY: -1,
      sumX: 0,
      sumY: 0,
      sumXX: 0,
      sumYY: 0,
      sumXY: 0,
    };
    while (sp > 0) {
      const idx = stack[--sp];
      const x = idx % width;
      const y = (idx / width) | 0;
      stats.area++;
      if (x < stats.minX) stats.minX = x;
      if (x > stats.maxX) stats.maxX = x;
      if (y < stats.minY) stats.minY = y;
      if (y > stats.maxY) stats.maxY = y;
      stats.sumX += x;
      stats.sumY += y;
      stats.sumXX += x * x;
      stats.sumYY += y * y;
      stats.sumXY += x * y;
      if (x > 0 && mask[idx - 1] && !labels[idx - 1]) {
        labels[idx - 1] = label;
        stack[sp++] = idx - 1;
      }
      if (x < width - 1 && mask[idx + 1] && !labels[idx + 1]) {
        labels[idx + 1] = label;
        stack[sp++] = idx + 1;
      }
      if (y > 0 && mask[idx - width] && !labels[idx - width]) {
        labels[idx - width] = label;
        stack[sp++] = idx - width;
      }
      if (y < height - 1 && mask[idx + width] && !labels[idx + width]) {
        labels[idx + width] = label;
        stack[sp++] = idx + width;
      }
    }
    raw.push(stats);
  }

  const components: Component[] = [];
  const minArea = Math.max(40, total * 0.003);

  for (let labelIndex = 0; labelIndex < raw.length; labelIndex++) {
    const stats = raw[labelIndex];
    if (stats.area < minArea) continue;
    const mx = stats.sumX / stats.area;
    const my = stats.sumY / stats.area;
    const covXX = stats.sumXX / stats.area - mx * mx;
    const covYY = stats.sumYY / stats.area - my * my;
    const covXY = stats.sumXY / stats.area - mx * my;
    const theta = 0.5 * Math.atan2(2 * covXY, covXX - covYY);
    let ux = Math.cos(theta);
    let uy = Math.sin(theta);
    // u points down the long axis (towards the card bottom); v points right.
    if (uy < -0.0001 || (Math.abs(uy) <= 0.0001 && ux < 0)) {
      ux = -ux;
      uy = -uy;
    }
    const vx = uy;
    const vy = -ux;

    let minP = Infinity;
    let maxP = -Infinity;
    let minQ = Infinity;
    let maxQ = -Infinity;
    let tl = { x: 0, y: 0, score: Infinity };
    let tr = { x: 0, y: 0, score: Infinity };
    let br = { x: 0, y: 0, score: -Infinity };
    let bl = { x: 0, y: 0, score: -Infinity };

    // Second pass over this label only: diagonal extremes give the four corners
    // of a rotated or perspective-skewed card, not just an axis-aligned box.
    const label = labelIndex + 1;
    for (let y = 0; y < height; y++) {
      const row = y * width;
      for (let x = 0; x < width; x++) {
        const idx = row + x;
        if (labels[idx] !== label) continue;
        const p = x * ux + y * uy;
        const q = x * vx + y * vy;
        if (p < minP) minP = p;
        if (p > maxP) maxP = p;
        if (q < minQ) minQ = q;
        if (q > maxQ) maxQ = q;
        if (p + q < tl.score) tl = { x, y, score: p + q };
        if (p - q < tr.score) tr = { x, y, score: p - q };
        if (p + q > br.score) br = { x, y, score: p + q };
        if (p - q > bl.score) bl = { x, y, score: p - q };
      }
    }

    const major = maxP - minP;
    const minor = maxQ - minQ;
    if (!(major > 0) || !(minor > 0)) continue;
    const shape = scoreCardShape({ area: stats.area, major, minor, imageArea: total });
    const center = { x: mx, y: my };
    const corners = [tl, tr, br, bl].map((c) => ({ x: c.x, y: c.y })) as [Point, Point, Point, Point];
    const polygon = polygonArea(corners);
    components.push({
      id: components.length,
      area: stats.area,
      minX: stats.minX,
      maxX: stats.maxX,
      minY: stats.minY,
      maxY: stats.maxY,
      meanX: mx,
      meanY: my,
      theta,
      ux,
      uy,
      vx,
      vy,
      major,
      minor,
      tl: corners[0],
      tr: corners[1],
      br: corners[2],
      bl: corners[3],
      center,
      shape: { ...shape, fillRatio: shape.fillRatio },
      polygonArea: polygon,
    });
  }

  // Projection PCA of a perspective corner component can slightly understate
  // the rectangle; use the convex-quad area for a more reliable fill ratio.
  for (const comp of components) {
    const quadArea = comp.polygonArea ?? 0;
    const rectArea = comp.major * comp.minor;
    if (rectArea > 0 && quadArea > 0) {
      const quadFill = quadArea / rectArea;
      if (quadFill > 0.2 && quadFill < 1.4) {
        comp.shape.fillRatio = quadFill;
        // Re-check validity with the polygon-based fill ratio. Previously the
        // component stayed "valid" from the PCA fill even when the real
        // silhouette was an L-shape (a card merged with a hand or case).
        const shape = comp.shape;
        let reason = '';
        if (shape.areaFraction < 0.015) reason = 'too small';
        else if (shape.areaFraction > 0.94) reason = 'covers whole frame';
        else if (shape.aspect < 0.5 || shape.aspect > 0.87) reason = 'not card proportions';
        else if (shape.fillRatio < 0.62) reason = 'not rectangular enough';
        shape.valid = reason === '';
        shape.reason = reason;
        const fillScore = clamp((shape.fillRatio - 0.62) / 0.33, 0, 1);
        const aspectScore = clamp(1 - Math.abs(shape.aspect - CARD_ASPECT) / 0.18, 0, 1);
        const sizeScore = clamp(shape.areaFraction / 0.035, 0, 1);
        shape.score = Math.round((0.5 * fillScore + 0.3 * aspectScore + 0.2 * sizeScore) * 1000) / 1000;
      }
    }
  }
  return components;
}

function expandCorners(corners: [Point, Point, Point, Point], pad: number): [Point, Point, Point, Point] {
  const cx = (corners[0].x + corners[1].x + corners[2].x + corners[3].x) / 4;
  const cy = (corners[0].y + corners[1].y + corners[2].y + corners[3].y) / 4;
  return corners.map((corner) => ({
    x: corner.x + (corner.x - cx) * pad,
    y: corner.y + (corner.y - cy) * pad,
  })) as [Point, Point, Point, Point];
}

function boxForCorners(corners: Point[]): CardBox {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const point of corners) {
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

function toDetectedCard(
  comp: Component,
  index: number,
  scale: number,
  sourceWidth: number,
  sourceHeight: number,
  source: DetectedCard['source']
): DetectedCard {
  const expandedWork = expandCorners([comp.tl, comp.tr, comp.br, comp.bl], 0.012);
  const clamped = expandedWork.map((point) => ({
    x: clamp(point.x * scale, 0, sourceWidth),
    y: clamp(point.y * scale, 0, sourceHeight),
  })) as [Point, Point, Point, Point];
  const center = {
    x: ((comp.tl.x + comp.tr.x + comp.br.x + comp.bl.x) / 4) * scale,
    y: ((comp.tl.y + comp.tr.y + comp.br.y + comp.bl.y) / 4) * scale,
  };
  // Angle of the long axis from vertical; positive means the card is rotated
  // clockwise in the photo. PCA axes are 180-degree ambiguous, so keep -90..90.
  const angleDeg = Math.atan2(comp.ux, comp.uy) * (180 / Math.PI);
  return {
    id: `card-${index + 1}`,
    index,
    corners: clamped,
    box: boxForCorners(clamped),
    center,
    angleDeg: Math.round(angleDeg * 10) / 10,
    widthPx: comp.minor * scale,
    heightPx: comp.major * scale,
    aspect: comp.shape.aspect,
    fillRatio: comp.shape.fillRatio,
    areaFraction: comp.shape.areaFraction,
    detectionScore: comp.shape.score,
    source,
  };
}

/** Background = pixels connected to the photo border whose colour stays close to the border median. */
export function backgroundMask(data: Uint8ClampedArray, width: number, height: number): Uint8Array {
  const borderR: number[] = [];
  const borderG: number[] = [];
  const borderB: number[] = [];
  const addBorder = (x: number, y: number) => {
    const i = (y * width + x) * 4;
    borderR.push(data[i]);
    borderG.push(data[i + 1]);
    borderB.push(data[i + 2]);
  };
  for (let x = 0; x < width; x++) {
    addBorder(x, 0);
    addBorder(x, height - 1);
  }
  for (let y = 1; y < height - 1; y++) {
    addBorder(0, y);
    addBorder(width - 1, y);
  }
  const bgR = median(borderR);
  const bgG = median(borderG);
  const bgB = median(borderB);
  // Dark/vignetted tables need the flood to follow a smooth brightness
  // gradient. Light backgrounds (white table, pale cloth) keep the strict
  // global colour gate so a pale card border cannot leak into the card.
  const allowGradientDrift = 0.2126 * bgR + 0.7152 * bgG + 0.0722 * bgB < 90;
  const borderDistances: number[] = [];
  for (let i = 0; i < borderR.length; i++) {
    borderDistances.push(Math.hypot(borderR[i] - bgR, borderG[i] - bgG, borderB[i] - bgB));
  }
  borderDistances.sort((a, b) => a - b);
  const p75 = borderDistances[Math.floor(borderDistances.length * 0.75)] ?? 0;
  // Wood grain, cloth folds and shadows on the border widen the allowed range.
  const threshold = clamp(p75 * 2.1 + 30, 40, 108);

  // Edge gate: a white card border on a white table can be close to the
  // background colour. A strong local gradient marks the card edge, so the
  // background flood may not cross it and leak into the card interior.
  const total = width * height;
  const luma = new Float32Array(total);
  for (let i = 0, p = 0; i < total; i++, p += 4) {
    luma[i] = 0.2126 * data[p] + 0.7152 * data[p + 1] + 0.0722 * data[p + 2];
  }
  const gradient = new Float32Array(total);
  const gradHistogram = new Uint32Array(256);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const left = luma[y * width + Math.max(0, x - 1)];
      const right = luma[y * width + Math.min(width - 1, x + 1)];
      const up = luma[Math.max(0, y - 1) * width + x];
      const down = luma[Math.min(height - 1, y + 1) * width + x];
      const magnitude = Math.hypot(right - left, down - up);
      gradient[idx] = magnitude;
      gradHistogram[Math.min(255, Math.round(magnitude))]++;
    }
  }
  let gradThreshold = 20;
  let gradSeen = 0;
  for (let value = 0; value < 256; value++) {
    gradSeen += gradHistogram[value];
    if (gradSeen >= total * 0.82) {
      gradThreshold = value;
      break;
    }
  }
  const edgeGate = clamp(gradThreshold * 1.35 + 5, 12, 48);

  const background = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  let head = 0;
  let tail = 0;
  const canFlood = (idx: number) => {
    if (gradient[idx] >= edgeGate) return false;
    const p = idx * 4;
    const dist = Math.hypot(data[p] - bgR, data[p + 1] - bgG, data[p + 2] - bgB);
    return dist <= threshold;
  };
  const trySeed = (x: number, y: number) => {
    const idx = y * width + x;
    if (background[idx]) return;
    if (canFlood(idx)) {
      background[idx] = 1;
      queue[tail++] = idx;
    }
  };
  for (let x = 0; x < width; x++) {
    trySeed(x, 0);
    trySeed(x, height - 1);
  }
  for (let y = 1; y < height - 1; y++) {
    trySeed(0, y);
    trySeed(width - 1, y);
  }

  while (head < tail) {
    const idx = queue[head++];
    const x = idx % width;
    const y = (idx / width) | 0;
    const visit = (nx: number, ny: number) => {
      const nIdx = ny * width + nx;
      if (background[nIdx]) return;
      if (gradient[nIdx] >= edgeGate) return;
      if (canFlood(nIdx)) {
        background[nIdx] = 1;
        queue[tail++] = nIdx;
      } else if (allowGradientDrift) {
        // Allow the flood to follow a smooth vignette or soft shadow gradient
        // away from the border colour, as long as there is no strong edge.
        const p = nIdx * 4;
        const q = idx * 4;
        const localDist = Math.hypot(data[p] - data[q], data[p + 1] - data[q + 1], data[p + 2] - data[q + 2]);
        if (localDist <= 9) {
          background[nIdx] = 1;
          queue[tail++] = nIdx;
        }
      }
    };
    if (x > 0) visit(x - 1, y);
    if (x < width - 1) visit(x + 1, y);
    if (y > 0) visit(x, y - 1);
    if (y < height - 1) visit(x, y + 1);
  }
  return background;
}

// ---------------------------------------------------------------------------
// Hough line detection, used to split touching / overlapping card blobs and
// as a fallback when the background cannot be separated by colour alone.
// ---------------------------------------------------------------------------

interface HoughLine {
  theta: number;
  rho: number;
  cos: number;
  sin: number;
  tMin: number;
  tMax: number;
  votes: number;
  span: number;
  /** Edge pixels found along the line; coverage = support / span. */
  support: number;
  coverage: number;
}

export interface EdgeField {
  width: number;
  height: number;
  xs: Int16Array;
  ys: Int16Array;
  magnitude: Float32Array;
  /** Gradient direction in radians, 0..PI. It is also the normal of an edge-aligned line. */
  angle: Float32Array;
}

export function sobelEdges(data: Uint8ClampedArray, width: number, height: number): EdgeField {
  const total = width * height;
  const gray = new Float32Array(total);
  for (let i = 0, p = 0; i < total; i++, p += 4) {
    gray[i] = 0.2126 * data[p] + 0.7152 * data[p + 1] + 0.0722 * data[p + 2];
  }
  // Light 3x3 box blur suppresses sensor noise before the Sobel gradient.
  const blur = new Float32Array(total);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0;
      let count = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= width) continue;
          sum += gray[yy * width + xx];
          count++;
        }
      }
      blur[y * width + x] = sum / count;
    }
  }
  const gx = new Float32Array(total);
  const gy = new Float32Array(total);
  const mag = new Float32Array(total);
  const histogram = new Uint32Array(1024);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      const tl = blur[i - width - 1];
      const tc = blur[i - width];
      const tr = blur[i - width + 1];
      const ml = blur[i - 1];
      const mr = blur[i + 1];
      const bl = blur[i + width - 1];
      const bc = blur[i + width];
      const br = blur[i + width + 1];
      const sx = -tl - 2 * ml - bl + tr + 2 * mr + br;
      const sy = -tl - 2 * tc - tr + bl + 2 * bc + br;
      gx[i] = sx;
      gy[i] = sy;
      const m = Math.hypot(sx, sy);
      mag[i] = m;
      histogram[Math.min(1023, Math.round(m))]++;
    }
  }
  // Adaptive threshold: strong enough to ignore background texture, low enough
  // for low-light card borders. Edge pixels are thinned by gradient direction.
  let threshold = 26;
  const target = total * 0.18;
  let seen = 0;
  for (let value = 0; value < 1024; value++) {
    seen += histogram[value];
    if (seen >= target) {
      threshold = clamp(value, 24, 150);
      break;
    }
  }
  const xs: number[] = [];
  const ys: number[] = [];
  const magnitudes: number[] = [];
  const angles: number[] = [];
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      const m = mag[i];
      if (m < threshold) continue;
      // Non-maximum suppression along the gradient direction, quantised to 4 axes.
      const ax = Math.abs(gx[i]);
      const ay = Math.abs(gy[i]);
      let n1: number;
      let n2: number;
      if (ax >= ay * 2) {
        n1 = mag[i - 1];
        n2 = mag[i + 1];
      } else if (ay >= ax * 2) {
        n1 = mag[i - width];
        n2 = mag[i + width];
      } else if (gx[i] * gy[i] > 0) {
        n1 = mag[i - width - 1];
        n2 = mag[i + width + 1];
      } else {
        n1 = mag[i - width + 1];
        n2 = mag[i + width - 1];
      }
      if (m < n1 || m < n2) continue;
      xs.push(x);
      ys.push(y);
      magnitudes.push(m);
      let angle = Math.atan2(gy[i], gx[i]);
      if (angle < 0) angle += Math.PI;
      if (angle >= Math.PI) angle -= Math.PI;
      angles.push(angle);
    }
  }
  return {
    width,
    height,
    xs: Int16Array.from(xs),
    ys: Int16Array.from(ys),
    magnitude: Float32Array.from(magnitudes),
    angle: Float32Array.from(angles),
  };
}

export function findHoughLines(edges: EdgeField, maxDim: number): HoughLine[] {
  const edgeCount = edges.xs.length;
  if (edgeCount < 30) return [];
  const thetaCount = 180;
  const rhoStep = 2;
  const diag = Math.ceil(Math.hypot(edges.width, edges.height));
  const rhoCount = Math.ceil((2 * diag) / rhoStep) + 2;
  const cosTable = new Float32Array(thetaCount);
  const sinTable = new Float32Array(thetaCount);
  for (let t = 0; t < thetaCount; t++) {
    const angle = (t * Math.PI) / thetaCount;
    cosTable[t] = Math.cos(angle);
    sinTable[t] = Math.sin(angle);
  }
  const accumulator = new Int32Array(thetaCount * rhoCount);
  // Only edge pixels whose gradient points across the line vote for it. Dense
  // artwork and text have edges in every direction, so the old vote let any
  // line through a card collect support. Aligned voting keeps real borders.
  const angleTolerance = (20 * Math.PI) / 180;
  const thetaTolerance = Math.ceil((angleTolerance * 180) / Math.PI);
  const hasAngles = edges.angle && edges.angle.length === edgeCount;
  for (let i = 0; i < edgeCount; i++) {
    const x = edges.xs[i];
    const y = edges.ys[i];
    const weight = edges.magnitude[i] > 110 ? 2 : 1;
    if (!hasAngles) {
      for (let t = 0; t < thetaCount; t++) {
        const rho = x * cosTable[t] + y * sinTable[t];
        const r = Math.round((rho + diag) / rhoStep);
        accumulator[t * rhoCount + r] += weight;
      }
      continue;
    }
    const phi = (edges.angle[i] * 180) / Math.PI;
    const bin = Math.round(phi);
    for (let dt = -thetaTolerance; dt <= thetaTolerance; dt++) {
      let t = (bin + dt) % thetaCount;
      if (t < 0) t += thetaCount;
      const rho = x * cosTable[t] + y * sinTable[t];
      const r = Math.round((rho + diag) / rhoStep);
      if (r < 0 || r >= rhoCount) continue;
      accumulator[t * rhoCount + r] += weight;
    }
  }

  const minSpan = Math.max(40, maxDim * 0.075);
  const lines: HoughLine[] = [];
  const maxLines = 64;
  for (let iteration = 0; iteration < maxLines; iteration++) {
    let bestIndex = -1;
    let bestVotes = 0;
    for (let i = 0; i < accumulator.length; i++) {
      if (accumulator[i] > bestVotes) {
        bestVotes = accumulator[i];
        bestIndex = i;
      }
    }
    if (bestIndex < 0 || bestVotes < minSpan * 0.5) break;
    const t = Math.floor(bestIndex / rhoCount);
    const r = bestIndex % rhoCount;
    const theta = (t * Math.PI) / thetaCount;
    const cos = cosTable[t];
    const sin = sinTable[t];
    const rho = r * rhoStep - diag;

    // Suppress neighbouring bins so one thick border does not fill the list.
    for (let dt = -3; dt <= 3; dt++) {
      const tt = t + dt;
      if (tt < 0 || tt >= thetaCount) continue;
      const base = tt * rhoCount;
      for (let dr = -4; dr <= 4; dr++) {
        const rr = r + dr;
        if (rr >= 0 && rr < rhoCount) accumulator[base + rr] = 0;
      }
    }

    const alongValues: number[] = [];
    for (let i = 0; i < edgeCount; i++) {
      const x = edges.xs[i];
      const y = edges.ys[i];
      const distance = Math.abs(x * cos + y * sin - rho);
      if (distance > 2.2) continue;
      if (hasAngles) {
        let delta = Math.abs(edges.angle[i] - theta);
        if (delta > Math.PI / 2) delta = Math.PI - delta;
        if (delta > angleTolerance) continue;
      }
      alongValues.push(-x * sin + y * cos);
    }
    if (alongValues.length < 12) continue;
    alongValues.sort((a, b) => a - b);
    // Keep the densest continuous run along the line. A stray collinear edge
    // far away must not stretch a short border into a long fake line.
    const binSize = 2;
    let bestStart = 0;
    let bestEnd = 0;
    let bestCount = 0;
    let runStart = 0;
    let count = 1;
    const maxGap = 8;
    for (let i = 1; i < alongValues.length; i++) {
      if (alongValues[i] - alongValues[i - 1] > maxGap) {
        if (count > bestCount) {
          bestCount = count;
          bestStart = runStart;
          bestEnd = i - 1;
        }
        runStart = i;
        count = 1;
      } else {
        count++;
      }
    }
    if (count > bestCount) {
      bestCount = count;
      bestStart = runStart;
      bestEnd = alongValues.length - 1;
    }
    const tMin = alongValues[bestStart];
    const tMax = alongValues[bestEnd];
    const span = tMax - tMin;
    if (span < minSpan) continue;
    // Coverage = share of 2-pixel bins along the run that hold an aligned edge.
    let bins = 0;
    let lastBin = -Infinity;
    for (let i = bestStart; i <= bestEnd; i++) {
      const b = Math.floor((alongValues[i] - tMin) / binSize);
      if (b !== lastBin) {
        bins++;
        lastBin = b;
      }
    }
    const coverage = Math.min(1, bins / Math.max(1, span / binSize));
    if (coverage < 0.5) continue;
    // Reject near-duplicates that survived suppression (for example two sides
    // of a sleeve that sit within a few pixels of the same card border).
    const duplicate = lines.some((line) => {
      let dTheta = Math.abs(line.theta - theta);
      if (dTheta > Math.PI / 2) dTheta = Math.PI - dTheta;
      if (dTheta >= 0.12) return false;
      const p1 = { x: rho * cos - tMin * sin, y: rho * sin + tMin * cos };
      const p2 = { x: rho * cos - tMax * sin, y: rho * sin + tMax * cos };
      const q1 = { x: line.rho * line.cos - line.tMin * line.sin, y: line.rho * line.sin + line.tMin * line.cos };
      const q2 = { x: line.rho * line.cos - line.tMax * line.sin, y: line.rho * line.sin + line.tMax * line.cos };
      // Midpoints are close and both directions agree: same physical edge.
      return (
        Math.hypot((p1.x + p2.x - q1.x - q2.x) / 2, (p1.y + p2.y - q1.y - q2.y) / 2) <
        Math.max(9, Math.min(span, line.span) * 0.1)
      );
    });
    if (duplicate) continue;
    lines.push({ theta, rho, cos, sin, tMin, tMax, votes: bestVotes, span, support: bestCount, coverage });
  }
  return lines;
}

interface RectCandidate {
  corners: [Point, Point, Point, Point];
  aspect: number;
  areaFraction: number;
  fillRatio: number;
  score: number;
  angleDeg: number;
  edgeSupport: number;
}

/** Fraction of sampled points along the four sides that sit on a strong edge. */
function rectangleEdgeSupport(
  corners: [Point, Point, Point, Point],
  edgeMask: Uint8Array,
  width: number,
  height: number
): number {
  let hits = 0;
  let samples = 0;
  for (let side = 0; side < 4; side++) {
    const a = corners[side];
    const b = corners[(side + 1) % 4];
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    const steps = Math.max(8, Math.round(length / 4));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const x = Math.round(a.x + (b.x - a.x) * t);
      const y = Math.round(a.y + (b.y - a.y) * t);
      samples++;
      let hit = false;
      for (let dy = -2; dy <= 2 && !hit; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= height) continue;
        for (let dx = -2; dx <= 2; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= width) continue;
          if (edgeMask[yy * width + xx]) {
            hit = true;
            break;
          }
        }
      }
      if (hit) hits++;
    }
  }
  return samples > 0 ? hits / samples : 0;
}

/** Flood one connected foreground component into its own mask. */
export function componentMaskFromSeed(
  foregroundMask: Uint8Array,
  width: number,
  height: number,
  seedX: number,
  seedY: number
): Uint8Array {
  const total = width * height;
  const mask = new Uint8Array(total);
  const seed = clamp(seedY, 0, height - 1) * width + clamp(seedX, 0, width - 1);
  if (!foregroundMask[seed]) return mask;
  const stack = new Int32Array(total);
  let sp = 0;
  stack[sp++] = seed;
  mask[seed] = 1;
  while (sp > 0) {
    const idx = stack[--sp];
    const x = idx % width;
    const y = (idx / width) | 0;
    if (x > 0 && foregroundMask[idx - 1] && !mask[idx - 1]) {
      mask[idx - 1] = 1;
      stack[sp++] = idx - 1;
    }
    if (x < width - 1 && foregroundMask[idx + 1] && !mask[idx + 1]) {
      mask[idx + 1] = 1;
      stack[sp++] = idx + 1;
    }
    if (y > 0 && foregroundMask[idx - width] && !mask[idx - width]) {
      mask[idx - width] = 1;
      stack[sp++] = idx - width;
    }
    if (y < height - 1 && foregroundMask[idx + width] && !mask[idx + width]) {
      mask[idx + width] = 1;
      stack[sp++] = idx + width;
    }
  }
  return mask;
}

/**
 * Find the largest card-proportioned solid rectangle inside one foreground
 * component, trying several rotations. A card held in a hand or resting in a
 * case merges with that object in the colour mask, but the card face is still
 * a solid 63:88 rectangle inside the merged silhouette.
 */
function findLargestCardRectangle(
  mask: Uint8Array,
  width: number,
  height: number,
  edgeMask: Uint8Array
): RectCandidate | null {
  const xs: number[] = [];
  const ys: number[] = [];
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (mask[row + x]) {
        xs.push(x);
        ys.push(y);
      }
    }
  }
  if (xs.length < 400) return null;
  const cell = 4;
  const total = width * height;
  let best: {
    area: number;
    aspect: number;
    score: number;
    left: number;
    cellsWide: number;
    cellsHigh: number;
    bottom: number;
    uMin: number;
    vMin: number;
    cos: number;
    sin: number;
  } | null = null;

  for (let deg = -45; deg <= 45; deg += 3) {
    const angle = (deg * Math.PI) / 180;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const corners = [
      [0, 0],
      [width, 0],
      [0, height],
      [width, height],
    ];
    let uMin = Infinity;
    let uMax = -Infinity;
    let vMin = Infinity;
    let vMax = -Infinity;
    for (const [x, y] of corners) {
      const u = x * cos + y * sin;
      const v = -x * sin + y * cos;
      if (u < uMin) uMin = u;
      if (u > uMax) uMax = u;
      if (v < vMin) vMin = v;
      if (v > vMax) vMax = v;
    }
    const gridW = Math.ceil((uMax - uMin) / cell) + 2;
    const gridH = Math.ceil((vMax - vMin) / cell) + 2;
    const grid = new Uint8Array(gridW * gridH);
    for (let i = 0; i < xs.length; i++) {
      const x = xs[i];
      const y = ys[i];
      const u = x * cos + y * sin - uMin;
      const v = -x * sin + y * cos - vMin;
      const ix = Math.floor(u / cell);
      const iy = Math.floor(v / cell);
      if (ix >= 0 && iy >= 0 && ix < gridW && iy < gridH) grid[iy * gridW + ix] = 1;
    }
    const heights = new Int32Array(gridW);
    const stack = new Int32Array(gridW + 1);
    for (let iy = 0; iy < gridH; iy++) {
      const rowBase = iy * gridW;
      for (let ix = 0; ix < gridW; ix++) {
        heights[ix] = grid[rowBase + ix] ? heights[ix] + 1 : 0;
      }
      let top = 0;
      for (let ix = 0; ix <= gridW; ix++) {
        const current = ix === gridW ? 0 : heights[ix];
        while (top > 0 && heights[stack[top - 1]] >= current) {
          const hCells = heights[stack[top - 1]];
          top--;
          const left = top > 0 ? stack[top - 1] + 1 : 0;
          const wCells = ix - left;
          if (wCells < 8 || hCells < 10) continue;
          const wPx = wCells * cell;
          const hPx = hCells * cell;
          const aspect = wPx / hPx;
          if (aspect < 0.58 || aspect > 0.86) continue;
          const aspectScore = 1 - Math.abs(aspect - CARD_ASPECT) / 0.16;
          if (aspectScore <= 0) continue;
          const area = wPx * hPx;
          const score = area * aspectScore;
          if (!best || score > best.score) {
            best = {
              area,
              aspect,
              score,
              left,
              cellsWide: wCells,
              cellsHigh: hCells,
              bottom: iy,
              uMin,
              vMin,
              cos,
              sin,
            };
          }
        }
        stack[top++] = ix;
      }
    }
  }
  if (!best) return null;
  const u0 = best.uMin + best.left * cell;
  const u1 = best.uMin + (best.left + best.cellsWide) * cell;
  const vBottom = best.vMin + (best.bottom + 1) * cell;
  const vTop = best.vMin + (best.bottom + 1 - best.cellsHigh) * cell;
  const toPoint = (u: number, v: number): Point => ({
    x: u * best!.cos - v * best!.sin,
    y: u * best!.sin + v * best!.cos,
  });
  const corners = orderQuadCorners([toPoint(u0, vTop), toPoint(u1, vTop), toPoint(u1, vBottom), toPoint(u0, vBottom)]);
  if (!corners) return null;
  const [tl, tr, br, bl] = corners;
  const avgW = (Math.hypot(tr.x - tl.x, tr.y - tl.y) + Math.hypot(br.x - bl.x, br.y - bl.y)) / 2;
  const avgH = (Math.hypot(bl.x - tl.x, bl.y - tl.y) + Math.hypot(br.x - tr.x, br.y - tr.y)) / 2;
  const areaFraction = best.area / total;
  const edgeSupport = rectangleEdgeSupport(corners, edgeMask, width, height);
  return {
    corners,
    aspect: avgW / avgH,
    areaFraction,
    fillRatio: 1,
    edgeSupport,
    score: Math.round(
      clamp(0.15 + 0.5 * edgeSupport + 0.25 * aspectScoreOf(avgW / avgH) + 0.1 * clamp(areaFraction / 0.08, 0, 1), 0, 1) * 1000
    ) / 1000,
    angleDeg: Math.atan2(bl.x - tl.x, bl.y - tl.y) * (180 / Math.PI),
  };
}

function aspectScoreOf(aspect: number): number {
  return clamp(1 - Math.abs(aspect - CARD_ASPECT) / 0.16, 0, 1);
}

interface BorderContrast {
  /** One 0..1 score per side: top, right, bottom, left. */
  sides: [number, number, number, number];
  mean: number;
  bestTwo: number;
  strongSides: number;
}

/**
 * Measure the real boundary of a physical card. A card edge changes the average
 * colour across a side: card face or sleeve on one side, background on the
 * other. Carpet fibres, wood grain and cloth texture make strong local edges,
 * but their average colour outside and inside a random texture line is nearly
 * equal. This separates real card outlines from carpet/table texture quads.
 */
export function cardBorderContrast(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  corners: readonly Point[]
): BorderContrast {
  if (corners.length !== 4) {
    return { sides: [0, 0, 0, 0], mean: 0, bestTwo: 0, strongSides: 0 };
  }
  const cx = (corners[0].x + corners[1].x + corners[2].x + corners[3].x) / 4;
  const cy = (corners[0].y + corners[1].y + corners[2].y + corners[3].y) / 4;
  const sampleAverage = (px: number, py: number): [number, number, number] | null => {
    let r = 0;
    let g = 0;
    let b = 0;
    let count = 0;
    for (let dy = -1; dy <= 1; dy++) {
      const yy = Math.round(py + dy);
      if (yy < 0 || yy >= height) continue;
      for (let dx = -1; dx <= 1; dx++) {
        const xx = Math.round(px + dx);
        if (xx < 0 || xx >= width) continue;
        const i = (yy * width + xx) * 4;
        r += data[i];
        g += data[i + 1];
        b += data[i + 2];
        count++;
      }
    }
    return count > 0 ? [r / count, g / count, b / count] : null;
  };
  const sideScores: number[] = [];
  for (let side = 0; side < 4; side++) {
    const a = corners[side];
    const b = corners[(side + 1) % 4];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = Math.hypot(dx, dy);
    if (length < 12) {
      sideScores.push(0);
      continue;
    }
    let nx = -dy / length;
    let ny = dx / length;
    // Point the normal towards the card centre: positive offsets are inside.
    if ((cx - a.x) * nx + (cy - a.y) * ny < 0) {
      nx = -nx;
      ny = -ny;
    }
    const steps = Math.max(10, Math.min(64, Math.round(length / 4)));
    const diffs: number[] = [];
    for (let s = 1; s < steps; s++) {
      const t = s / steps;
      const x = a.x + dx * t;
      const y = a.y + dy * t;
      let rIn = 0;
      let gIn = 0;
      let bIn = 0;
      let rOut = 0;
      let gOut = 0;
      let bOut = 0;
      let nIn = 0;
      let nOut = 0;
      for (let off = 4; off <= 11; off += 2) {
        const inner = sampleAverage(x + nx * off, y + ny * off);
        if (inner) {
          rIn += inner[0];
          gIn += inner[1];
          bIn += inner[2];
          nIn++;
        }
        const outer = sampleAverage(x - nx * off, y - ny * off);
        if (outer) {
          rOut += outer[0];
          gOut += outer[1];
          bOut += outer[2];
          nOut++;
        }
      }
      if (nIn === 0 || nOut === 0) continue;
      const diff = Math.hypot(rIn / nIn - rOut / nOut, gIn / nIn - gOut / nOut, bIn / nIn - bOut / nOut);
      diffs.push(diff);
    }
    if (diffs.length === 0) {
      sideScores.push(0);
      continue;
    }
    const sorted = [...diffs].sort((p, q) => p - q);
    // Median and mean together: a printed line close to one corner must not
    // count as a card boundary, and a single shadow must not disqualify it.
    const median = sorted[Math.floor(sorted.length / 2)];
    const mean = diffs.reduce((sum, value) => sum + value, 0) / diffs.length;
    const strongFraction = diffs.filter((value) => value >= 16).length / diffs.length;
    const strength = 0.55 * clamp((median - 8) / 34, 0, 1) + 0.25 * clamp((mean - 8) / 34, 0, 1) + 0.2 * strongFraction;
    sideScores.push(Math.round(clamp(strength, 0, 1) * 1000) / 1000);
  }
  const sides = sideScores as [number, number, number, number];
  const sortedSides = [...sides].sort((a, b) => b - a);
  return {
    sides,
    mean: Math.round((sides.reduce((sum, value) => sum + value, 0) / 4) * 1000) / 1000,
    bestTwo: Math.round(((sortedSides[0] + sortedSides[1]) / 2) * 1000) / 1000,
    strongSides: sides.filter((value) => value >= 0.32).length,
  };
}

interface QuadCandidate {
  corners: [Point, Point, Point, Point];
  aspect: number;
  areaFraction: number;
  fillRatio: number;
  score: number;
  angleDeg: number;
  /** Aligned-edge support for top, right, bottom and left sides (0..1). */
  sideSupport?: [number, number, number, number];
  /** Colour step across the four sides. */
  borderStep?: BorderContrast;
  /** True when at least one side is hidden or cut off by another card. */
  partial?: boolean;
  /** Which generator built this candidate (debug/diagnostics). */
  kind?: string;
}

function lineIntersection(a: HoughLine, b: HoughLine): Point | null {
  const det = a.cos * b.sin - a.sin * b.cos;
  if (Math.abs(det) < 0.32) return null;
  return {
    x: (a.rho * b.sin - a.sin * b.rho) / det,
    y: (a.cos * b.rho - a.rho * b.cos) / det,
  };
}

/** Order four quad points clockwise as top-left, top-right, bottom-right, bottom-left. */
function orderQuadCorners(points: Point[]): [Point, Point, Point, Point] | null {
  if (points.length !== 4) return null;
  const cx = (points[0].x + points[1].x + points[2].x + points[3].x) / 4;
  const cy = (points[0].y + points[1].y + points[2].y + points[3].y) / 4;
  const sorted = [...points].sort(
    (a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx)
  );
  // A 63:88 portrait card has short top/bottom edges and long left/right edges.
  // Pick the cyclic start where the first edge is the short top edge.
  let bestStart = -1;
  let bestTop = Infinity;
  for (let i = 0; i < 4; i++) {
    const p0 = sorted[i];
    const p1 = sorted[(i + 1) % 4];
    const p2 = sorted[(i + 2) % 4];
    const side0 = Math.hypot(p1.x - p0.x, p1.y - p0.y);
    const side1 = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    if (side0 >= side1) continue;
    const topY = (p0.y + p1.y) / 2;
    if (topY < bestTop) {
      bestTop = topY;
      bestStart = i;
    }
  }
  if (bestStart < 0) return null;
  let ordered = [0, 1, 2, 3].map((offset) => sorted[(bestStart + offset) % 4]);
  // Ensure left-to-right along the top edge.
  if (ordered[0].x > ordered[1].x) ordered = [ordered[1], ordered[0], ordered[3], ordered[2]];
  return ordered as [Point, Point, Point, Point];
}

/**
 * Physical-card quad finder. It works at any card rotation, not only near
 * vertical/horizontal, and can infer one hidden side from the card aspect ratio
 * when a card is partly covered by a neighbour or a hand.
 *
 * Each candidate is scored against edge pixels whose gradient is aligned with
 * the side (not just any nearby edge), so artwork edges do not masquerade as
 * card borders.
 */
export function detectCardQuads(
  lines: HoughLine[],
  width: number,
  height: number,
  debug?: string[],
  edgeField?: EdgeField,
  pixels?: Uint8ClampedArray
): QuadCandidate[] {
  const total = width * height;
  const maxDim = Math.max(width, height);
  const minSide = Math.max(34, Math.min(width, height) * 0.05);
  const maxSeparation = maxDim * 0.72;
  const usable = [...lines]
    .filter((line) => line.span >= minSide && line.coverage >= 0.5)
    .sort((a, b) => b.span * b.coverage - a.span * a.coverage)
    .slice(0, 28);
  if (usable.length < 3) return [];

  // Quantised edge-gradient direction per pixel (24 bins of 7.5 degrees).
  const binCount = 24;
  const edgeBins = new Int8Array(total).fill(-1);
  if (edgeField) {
    for (let i = 0; i < edgeField.xs.length; i++) {
      const idx = edgeField.ys[i] * width + edgeField.xs[i];
      const bin = Math.min(binCount - 1, Math.max(0, Math.floor((edgeField.angle[i] / Math.PI) * binCount)));
      edgeBins[idx] = bin;
    }
  }
  const angleDiff = (a: number, b: number): number => {
    let d = Math.abs(a - b);
    if (d > Math.PI) d = 2 * Math.PI - d;
    if (d > Math.PI / 2) d = Math.PI - d;
    return d;
  };
  const endpoints = (line: HoughLine): [Point, Point] => [
    { x: line.rho * line.cos - line.tMin * line.sin, y: line.rho * line.sin + line.tMin * line.cos },
    { x: line.rho * line.cos - line.tMax * line.sin, y: line.rho * line.sin + line.tMax * line.cos },
  ];
  const sideSupport = (a: Point, b: Point): number => {
    if (!edgeField) return 1;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = Math.hypot(dx, dy);
    if (length < 8) return 0;
    const normal = Math.atan2(dy, dx) + Math.PI / 2;
    const expected = ((Math.floor((normal / Math.PI) * binCount) % binCount) + binCount) % binCount;
    const steps = Math.max(10, Math.round(length / 3));
    let hits = 0;
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const x = Math.round(a.x + dx * t);
      const y = Math.round(a.y + dy * t);
      let hit = false;
      for (let oy = -2; oy <= 2 && !hit; oy++) {
        const yy = y + oy;
        if (yy < 0 || yy >= height) continue;
        for (let ox = -2; ox <= 2; ox++) {
          if (ox * ox + oy * oy > 5) continue;
          const xx = x + ox;
          if (xx < 0 || xx >= width) continue;
          const bin = edgeBins[yy * width + xx];
          if (bin < 0) continue;
          let d = Math.abs(bin - expected);
          if (d > binCount / 2) d = binCount - d;
          // 3 bins = 22.5 degrees, enough for slight perspective and thick borders.
          if (d <= 3) {
            hit = true;
            break;
          }
        }
      }
      if (hit) hits++;
    }
    return hits / (steps + 1);
  };

  const candidates: QuadCandidate[] = [];
  const evaluate = (points: Point[], kind: string): void => {
    const ordered = orderQuadCorners(points);
    if (!ordered) return;
    const [tl, tr, br, bl] = ordered;
    const margin = maxDim * 0.04;
    if (
      [tl, tr, br, bl].some((p) => p.x < -margin || p.x > width + margin || p.y < -margin || p.y > height + margin)
    ) {
      return;
    }
    const top = Math.hypot(tr.x - tl.x, tr.y - tl.y);
    const bottom = Math.hypot(br.x - bl.x, br.y - bl.y);
    const left = Math.hypot(bl.x - tl.x, bl.y - tl.y);
    const right = Math.hypot(br.x - tr.x, br.y - tr.y);
    const avgW = (top + bottom) / 2;
    const avgH = (left + right) / 2;
    if (avgW < minSide || avgH < minSide * 1.15) return;
    if (Math.max(top, bottom) / Math.max(1, Math.min(top, bottom)) > 1.6) return;
    if (Math.max(left, right) / Math.max(1, Math.min(left, right)) > 1.6) return;
    const aspect = avgW / avgH;
    if (aspect < 0.52 || aspect > 0.95) return;
    const areaFraction = polygonArea(ordered) / total;
    if (areaFraction < 0.018 || areaFraction > 0.74) return;
    const supports: [number, number, number, number] = [
      sideSupport(tl, tr),
      sideSupport(tr, br),
      sideSupport(br, bl),
      sideSupport(bl, tl),
    ];
    const sorted = [...supports].sort((a, b) => b - a);
    // Two clear opposite short edges already fix four corners and the card
    // width; long sides may be hidden under a neighbouring card or washed out.
    const twoShort = kind === '2S';
    if (twoShort) {
      if (sorted[0] < 0.62 || sorted[1] < 0.5) return;
    } else if (sorted[0] < 0.75 || sorted[1] < 0.26 || sorted[2] < 0.1) return;
    // At least two sides must have real aligned border evidence. A quad built
    // from one edge plus coincidental texture on the other sides is not a card.
    if (supports.filter((value) => value >= 0.42).length < 2) return;
    const boundary = twoShort
      ? 0.55 * sorted[0] + 0.45 * sorted[1]
      : 0.45 * sorted[0] + 0.35 * sorted[1] + 0.2 * sorted[2];
    const aspectScore = clamp(1 - Math.abs(aspect - CARD_ASPECT) / 0.2, 0, 1);
    const sizeScore = clamp(areaFraction / 0.09, 0, 1);
    // Carpet, wood grain and fabric create dense local edges in every
    // direction. A real card outline also creates a sustained average colour
    // change from outside to inside along its sides. Without pixels (unit
    // tests), keep the old score so pure geometry tests stay stable.
    const borderStep = pixels ? cardBorderContrast(pixels, width, height, ordered) : null;
    const borderScore = borderStep ? borderStep.mean * 0.65 + Math.min(1, borderStep.strongSides / 2) * 0.35 : 0.5;
    const score = borderStep
      ? Math.round((0.4 * boundary + 0.16 * aspectScore + 0.14 * sizeScore + 0.3 * borderScore) * 1000) / 1000
      : Math.round((0.56 * boundary + 0.22 * aspectScore + 0.22 * sizeScore) * 1000) / 1000;
    if (score < 0.43) return;
    // A quad whose sides have no colour step is a texture pattern, not a card.
    // Covered or washed-out cards can have one or two weak sides, so require
    // at least two sides with a measured boundary.
    if (borderStep && (borderStep.bestTwo < 0.28 || borderStep.mean < 0.28)) return;
    if (borderStep && borderStep.strongSides < 2) return;
    const partial = supports.filter((value) => value < 0.55).length > 0;
    candidates.push({
      corners: ordered,
      aspect,
      areaFraction,
      fillRatio: Math.min(1, polygonArea(ordered) / Math.max(1, avgW * avgH)),
      score,
      angleDeg: Math.atan2(bl.x - tl.x, bl.y - tl.y) * (180 / Math.PI),
      sideSupport: supports,
      borderStep: borderStep ?? undefined,
      partial,
      kind,
    });
  };

  interface ParallelPair {
    a: HoughLine;
    b: HoughLine;
    distance: number;
    ai: number;
    bi: number;
  }
  const parallelPairs: ParallelPair[] = [];
  for (let i = 0; i < usable.length; i++) {
    for (let j = i + 1; j < usable.length; j++) {
      const a = usable[i];
      const b = usable[j];
      if (angleDiff(a.theta, b.theta) > (10 * Math.PI) / 180) continue;
      const [bp1, bp2] = endpoints(b);
      const mx = (bp1.x + bp2.x) / 2;
      const my = (bp1.y + bp2.y) / 2;
      const distance = Math.abs(mx * a.cos + my * a.sin - a.rho);
      if (distance < minSide || distance > maxSeparation) continue;
      // Opposite sides of one card must run side by side, not be far apart
      // along the same direction.
      const t1 = -bp1.x * a.sin + bp1.y * a.cos;
      const t2 = -bp2.x * a.sin + bp2.y * a.cos;
      const overlap = Math.max(0, Math.min(a.tMax, Math.max(t1, t2)) - Math.max(a.tMin, Math.min(t1, t2)));
      if (overlap < 14) continue;
      parallelPairs.push({ a, b, distance, ai: i, bi: j });
    }
  }

  const perpendicular = (a: HoughLine, b: HoughLine): boolean =>
    Math.abs(a.cos * b.cos + a.sin * b.sin) <= 0.36;

  // 1. Full four-line quads. Works for any rotation because there is no
  // vertical/horizontal split.
  for (const longPair of parallelPairs) {
    for (const shortPair of parallelPairs) {
      if (longPair.ai === shortPair.ai || longPair.ai === shortPair.bi || longPair.bi === shortPair.ai || longPair.bi === shortPair.bi) continue;
      if (!perpendicular(longPair.a, shortPair.a) || !perpendicular(longPair.a, shortPair.b)) continue;
      const aspect = longPair.distance / shortPair.distance;
      if (aspect < 0.54 || aspect > 0.93) continue;
      const corners = [
        lineIntersection(longPair.a, shortPair.a),
        lineIntersection(longPair.a, shortPair.b),
        lineIntersection(longPair.b, shortPair.a),
        lineIntersection(longPair.b, shortPair.b),
      ];
      if (corners.some((point) => point == null)) continue;
      evaluate(corners as Point[], '4L');
    }
  }

  // 2. Three-line quads with one short side hidden. Long-side pair + one
  // visible short side; infer the other short side from the card aspect.
  for (const longPair of parallelPairs) {
    const cardWidth = longPair.distance;
    if (cardWidth > maxDim * 0.55) continue;
    const cardHeight = cardWidth / CARD_ASPECT;
    for (let ci = 0; ci < usable.length; ci++) {
      if (ci === longPair.ai || ci === longPair.bi) continue;
      const c = usable[ci];
      if (!perpendicular(longPair.a, c)) continue;
      const pA = lineIntersection(longPair.a, c);
      const pB = lineIntersection(longPair.b, c);
      if (!pA || !pB) continue;
      const tA = -pA.x * c.sin + pA.y * c.cos;
      const tB = -pB.x * c.sin + pB.y * c.cos;
      const between = Math.abs(tA - tB);
      const overlap = Math.max(0, Math.min(c.tMax, Math.max(tA, tB)) - Math.max(c.tMin, Math.min(tA, tB)));
      if (between < 1 || overlap / between < 0.28) continue;
      for (const sign of [-1, 1]) {
        const d: HoughLine = { ...c, rho: c.rho + sign * cardHeight };
        const corners = [
          lineIntersection(longPair.a, c),
          lineIntersection(longPair.b, c),
          lineIntersection(longPair.b, d),
          lineIntersection(longPair.a, d),
        ];
        if (corners.some((point) => point == null)) continue;
        evaluate(corners as Point[], '3L+1S');
      }
    }
  }

  // 3. Three-line quads with one long side hidden. Short-side pair + one
  // visible long side; infer the other long side from the card aspect.
  for (const shortPair of parallelPairs) {
    const cardHeight = shortPair.distance;
    const cardWidth = cardHeight * CARD_ASPECT;
    if (cardHeight > maxDim * 0.72 || cardWidth < minSide) continue;
    for (let ai = 0; ai < usable.length; ai++) {
      if (ai === shortPair.ai || ai === shortPair.bi) continue;
      const a = usable[ai];
      if (!perpendicular(a, shortPair.a)) continue;
      const pC = lineIntersection(a, shortPair.a);
      const pD = lineIntersection(a, shortPair.b);
      if (!pC || !pD) continue;
      const along = Math.hypot(pD.x - pC.x, pD.y - pC.y);
      const t1 = -pC.x * a.sin + pC.y * a.cos;
      const t2 = -pD.x * a.sin + pD.y * a.cos;
      const overlap = Math.max(0, Math.min(a.tMax, Math.max(t1, t2)) - Math.max(a.tMin, Math.min(t1, t2)));
      if (along < 1 || overlap / along < 0.24) continue;
      for (const sign of [-1, 1]) {
        const b: HoughLine = { ...a, rho: a.rho + sign * cardWidth };
        const corners = [
          lineIntersection(a, shortPair.a),
          lineIntersection(b, shortPair.a),
          lineIntersection(b, shortPair.b),
          lineIntersection(a, shortPair.b),
        ];
        if (corners.some((point) => point == null)) continue;
        evaluate(corners as Point[], '3S+1L');
      }
    }
  }

  // 4. Two visible opposite short edges (top and bottom). Connect the matched
  // endpoints. Cards in sleeves often have weak long-side contrast while the
  // top and bottom borders stay clear.
  for (const shortPair of parallelPairs) {
    const heightC = shortPair.distance;
    if (heightC < minSide * 1.15 || heightC > maxDim * 0.72) continue;
    const c = shortPair.a;
    const d = shortPair.b;
    const [c1, c2] = endpoints(c);
    const [d1, d2] = endpoints(d);
    const widthC = c.span;
    const widthD = d.span;
    if (widthC < minSide || widthD < minSide) continue;
    if (Math.max(widthC, widthD) / Math.min(widthC, widthD) > 1.7) continue;
    const connector = (a: Point, b: Point) => ({ x: b.x - a.x, y: b.y - a.y, len: Math.hypot(b.x - a.x, b.y - a.y) });
    const con1 = connector(c1, d1);
    const con2 = connector(c2, d2);
    if (con1.len < minSide || con2.len < minSide) continue;
    if (Math.max(con1.len, con2.len) / Math.min(con1.len, con2.len) > 1.5) continue;
    const cDir = { x: c2.x - c1.x, y: c2.y - c1.y };
    const cLen = Math.hypot(cDir.x, cDir.y);
    const cos1 = Math.abs((cDir.x * con1.x + cDir.y * con1.y) / Math.max(1, cLen * con1.len));
    const cos2 = Math.abs((cDir.x * con2.x + cDir.y * con2.y) / Math.max(1, cLen * con2.len));
    if (cos1 > 0.42 || cos2 > 0.42) continue;
    const conCos = Math.abs((con1.x * con2.x + con1.y * con2.y) / Math.max(1, con1.len * con2.len));
    if (conCos < 0.86) continue;
    evaluate([c1, c2, d2, d1], '2S');
  }

  // 5. One fully visible short edge (top or bottom). Its two corners give the
  // card width; the height is inferred from the aspect ratio. This recovers
  // inner cards of a fan whose long sides and bottom are covered.
  const hasLongEdgeFrom = (c: HoughLine, p: Point, sign: number, heightC: number): boolean => {
    const ux = sign * c.cos;
    const uy = sign * c.sin;
    for (const l of usable) {
      if (l === c) continue;
      if (!perpendicular(c, l)) continue;
      const distance = Math.abs(p.x * l.cos + p.y * l.sin - l.rho);
      if (distance > 12) continue;
      const [l1, l2] = endpoints(l);
      const proj1 = (l1.x - p.x) * ux + (l1.y - p.y) * uy;
      const proj2 = (l2.x - p.x) * ux + (l2.y - p.y) * uy;
      // The long side must start near this corner and run into the card body.
      if (Math.max(proj1, proj2) >= heightC * 0.18 && Math.min(proj1, proj2) <= 24) return true;
    }
    return false;
  };
  for (const c of usable) {
    const widthC = c.span;
    if (widthC < minSide || widthC > maxDim * 0.62) continue;
    const heightC = widthC / CARD_ASPECT;
    const ux = c.cos;
    const uy = c.sin;
    const [p1, p2] = endpoints(c);
    for (const sign of [-1, 1]) {
      // Do not invent a card beside an edge: a real long card border must
      // leave at least one endpoint of this short edge into the chosen side.
      if (!hasLongEdgeFrom(c, p1, sign, heightC) && !hasLongEdgeFrom(c, p2, sign, heightC)) continue;
      const corners = [
        p1,
        p2,
        { x: p2.x + sign * ux * heightC, y: p2.y + sign * uy * heightC },
        { x: p1.x + sign * ux * heightC, y: p1.y + sign * uy * heightC },
      ];
      evaluate(corners, '1S');
    }
  }

  // Suppress nested copies (the inner artwork frame is a smaller quad inside
  // the full card). Prefer a larger enclosing candidate when both have strong
  // edge support on the same card.
  const boxOf = (c: QuadCandidate) => boxForCorners(c.corners);
  const filtered = candidates;
  filtered.sort((a, b) => b.score - a.score);
  const boxOverlap = (a: QuadCandidate, b: QuadCandidate) => {
    const ba = boxOf(a);
    const bb = boxOf(b);
    const ix = Math.max(0, Math.min(ba.x + ba.width, bb.x + bb.width) - Math.max(ba.x, bb.x));
    const iy = Math.max(0, Math.min(ba.y + ba.height, bb.y + bb.height) - Math.max(ba.y, bb.y));
    return ix * iy;
  };
  // A big quad that contains two separate, non-overlapping smaller card
  // candidates is probably two or more physical cards merged into one crop.
  const isMergedMultiCard = (big: QuadCandidate): boolean => {
    // Two parallel opposite short edges fix the card width and both corners;
    // they do not span two cards. Internal art frames are common inside a big
    // fanned card, so do not use contained sub-frames to veto this shape.
    if (big.kind === '2S') return false;
    const bigArea = boxOf(big).width * boxOf(big).height;
    const inner = candidates.filter((c) => {
      if (c === big || c.score < 0.58) return false;
      const area = boxOf(c).width * boxOf(c).height;
      return area >= bigArea * 0.1 && area <= bigArea * 0.82 && boxOverlap(c, big) / area > 0.74;
    });
    for (let i = 0; i < inner.length; i++) {
      for (let j = i + 1; j < inner.length; j++) {
        const a = inner[i];
        const b = inner[j];
        const areaA = boxOf(a).width * boxOf(a).height;
        const areaB = boxOf(b).width * boxOf(b).height;
        if (boxOverlap(a, b) / Math.min(areaA, areaB) > 0.3) continue;
        const ca = {
          x: (a.corners[0].x + a.corners[1].x + a.corners[2].x + a.corners[3].x) / 4,
          y: (a.corners[0].y + a.corners[1].y + a.corners[2].y + a.corners[3].y) / 4,
        };
        const cb = {
          x: (b.corners[0].x + b.corners[1].x + b.corners[2].x + b.corners[3].x) / 4,
          y: (b.corners[0].y + b.corners[1].y + b.corners[2].y + b.corners[3].y) / 4,
        };
        if (Math.hypot(ca.x - cb.x, ca.y - cb.y) > Math.sqrt(Math.min(areaA, areaB)) * 0.25) return true;
      }
    }
    return false;
  };
  const kept: QuadCandidate[] = [];
  for (const candidate of filtered) {
    const box = boxOf(candidate);
    const area = box.width * box.height;
    const center = {
      x: (candidate.corners[0].x + candidate.corners[1].x + candidate.corners[2].x + candidate.corners[3].x) / 4,
      y: (candidate.corners[0].y + candidate.corners[1].y + candidate.corners[2].y + candidate.corners[3].y) / 4,
    };
    let duplicate = false;
    for (let k = 0; k < kept.length; k++) {
      const other = kept[k];
      const otherBox = boxOf(other);
      const otherArea = otherBox.width * otherBox.height;
      const inter = boxOverlap(candidate, other);
      const union = area + otherArea - inter;
      const otherCenter = {
        x: (other.corners[0].x + other.corners[1].x + other.corners[2].x + other.corners[3].x) / 4,
        y: (other.corners[0].y + other.corners[1].y + other.corners[2].y + other.corners[3].y) / 4,
      };
      const minSize = Math.min(box.width, box.height, otherBox.width, otherBox.height);
      const overlaps = (union > 0 && inter / union > 0.4) || Math.hypot(center.x - otherCenter.x, center.y - otherCenter.y) < minSize * 0.25;
      if (!overlaps) continue;
      // Prefer a larger enclosing or overlapping card over an inset art-frame
      // or partial candidate. The full card often scores a little lower than a
      // crisp art-frame rectangle, but it must stay near the same score so a
      // wide merged box does not replace a clean single-card crop.
      const clearlyLarger = area > otherArea * 1.12;
      if (clearlyLarger && candidate.score >= other.score - 0.03 && !isMergedMultiCard(candidate)) {
        kept[k] = candidate;
        duplicate = true;
        break;
      }
      duplicate = true;
      break;
    }
    if (!duplicate) kept.push(candidate);
    if (kept.length >= 16) break;
  }
  debug?.push(`QUAD_CANDIDATES_V2=${candidates.length}→${kept.length}`);
  debug?.push(
    ...kept.slice(0, 16).map((c, i) => {
      const box = boxForCorners(c.corners);
      const sup = c.sideSupport ? c.sideSupport.map((v) => v.toFixed(2)).join('/') : '?';
      return `Q2_${i}=score:${c.score.toFixed(2)},kind:${c.kind},side:${sup},step:${c.borderStep ? c.borderStep.sides.map((v) => v.toFixed(2)).join('/') : '?'},partial:${Boolean(c.partial)},aspect:${c.aspect.toFixed(2)},area:${(c.areaFraction * 100).toFixed(1)}%,box:${Math.round(box.x)},${Math.round(box.y)}-${Math.round(box.x + box.width)},${Math.round(box.y + box.height)}`;
    })
  );
  return kept;
}

function drawLineBarrier(
  mask: Uint8Array,
  width: number,
  height: number,
  line: HoughLine,
  thickness = 1
): number {
  let painted = 0;
  const steps = Math.ceil(line.span) + 2;
  for (let s = 0; s <= steps; s++) {
    const along = line.tMin + (line.span * s) / Math.max(1, steps);
    const cx = line.rho * line.cos - along * line.sin;
    const cy = line.rho * line.sin + along * line.cos;
    for (let dy = -thickness; dy <= thickness; dy++) {
      for (let dx = -thickness; dx <= thickness; dx++) {
        const x = Math.round(cx + dx);
        const y = Math.round(cy + dy);
        if (x < 0 || y < 0 || x >= width || y >= height) continue;
        const idx = y * width + x;
        if (mask[idx]) {
          mask[idx] = 0;
          painted++;
        }
      }
    }
  }
  return painted;
}

function boxOverlapArea(a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }): number {
  const ix = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  return ix * iy;
}

function signedArea(points: Point[]): number {
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum / 2;
}

function cross(o: Point, a: Point, b: Point): number {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

function segmentIntersection(p1: Point, p2: Point, p3: Point, p4: Point): Point {
  const d1x = p2.x - p1.x;
  const d1y = p2.y - p1.y;
  const d2x = p4.x - p3.x;
  const d2y = p4.y - p3.y;
  const denom = d1x * d2y - d1y * d2x;
  if (Math.abs(denom) < 1e-9) return { x: p1.x, y: p1.y };
  const t = ((p3.x - p1.x) * d2y - (p3.y - p1.y) * d2x) / denom;
  return { x: p1.x + d1x * t, y: p1.y + d1y * t };
}

/** Sutherland-Hodgman clip of a convex polygon by another convex polygon. */
function clipConvexPolygon(subject: Point[], clip: Point[]): Point[] {
  let output = subject;
  const orientation = signedArea(clip) >= 0 ? 1 : -1;
  for (let i = 0; i < clip.length && output.length > 0; i++) {
    const a = clip[i];
    const b = clip[(i + 1) % clip.length];
    const input = output;
    output = [];
    for (let j = 0; j < input.length; j++) {
      const current = input[j];
      const previous = input[(j + input.length - 1) % input.length];
      const currentInside = cross(a, b, current) * orientation >= -1e-9;
      const previousInside = cross(a, b, previous) * orientation >= -1e-9;
      if (currentInside) {
        if (!previousInside) output.push(segmentIntersection(previous, current, a, b));
        output.push(current);
      } else if (previousInside) {
        output.push(segmentIntersection(previous, current, a, b));
      }
    }
  }
  return output;
}

/** Intersection area of two card quadrilaterals (source or working pixels). */
export function quadIntersectionArea(a: Point[], b: Point[]): number {
  if (a.length < 3 || b.length < 3) return 0;
  const clipped = clipConvexPolygon(a, b);
  return clipped.length >= 3 ? polygonArea(clipped) : 0;
}

/** Intersection area divided by the smaller quad area. */
export function quadOverlapFraction(a: Point[], b: Point[]): number {
  const smaller = Math.min(polygonArea(a), polygonArea(b));
  if (smaller <= 0) return 0;
  return quadIntersectionArea(a, b) / smaller;
}

function pointInPolygonRaw(x: number, y: number, pts: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i].x;
    const yi = pts[i].y;
    const xj = pts[j].x;
    const yj = pts[j].y;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi || 1e-9) + xi) inside = !inside;
  }
  return inside;
}

/** True when a card quad is a merged envelope that contains two or more distinct cards. */
export function isMergedEnvelope(
  candidate: { corners: Point[]; center: Point; detectionScore: number },
  others: Array<{ corners: Point[]; center: Point; detectionScore: number }>
): boolean {
  let contained = 0;
  for (const other of others) {
    if (other === candidate) continue;
    if (other.detectionScore < candidate.detectionScore - 0.02) continue;
    // An envelope is larger than the real cards inside it; a smaller partial
    // card lying over a big quad is not the envelope.
    const candidateArea = polygonArea(candidate.corners);
    const otherArea = polygonArea(other.corners);
    if (otherArea >= candidateArea * 0.95) continue;
    const overlap = quadOverlapFraction(candidate.corners, other.corners);
    if (overlap < 0.45) continue;
    if (!pointInPolygonRaw(other.center.x, other.center.y, candidate.corners)) continue;
    contained += 1;
  }
  return contained >= 2;
}

/**
 * Multi-card candidate gate. Foreground components keep their full-outline
 * trust rule. Edge quads from fanned/overlapped cards typically score
 * 0.74-0.91 because part of a border is covered by a neighbour, so they are
 * kept once they are distinct card quads. Merged envelopes around two or more
 * cards are rejected.
 */
export function shouldKeepMultiCardCandidate<
  T extends {
    corners: Point[];
    center: Point;
    detectionScore: number;
    source: DetectedCard['source'];
  }
>(card: T, cards: readonly T[]): boolean {
  if (card.source === 'foreground') return card.detectionScore >= 0.5;
  if (card.detectionScore < 0.74) return false;
  if (isMergedEnvelope(card, [...cards])) return false;
  return true;
}

/**
 * A large edge-line quad can span several clean foreground cards (for example
 * a table edge through a grid of cards). It is not one card: reject any
 * non-foreground box that overlaps two or more clean cards, or that is mostly
 * covered by clean cards.
 */
export function spansMultipleCleanCards(
  card: { source: DetectedCard['source']; box: { x: number; y: number; width: number; height: number } },
  cleanForeground: Array<{ x: number; y: number; width: number; height: number }>
): boolean {
  if (card.source === 'foreground' || cleanForeground.length === 0) return false;
  // Two overlapping clean foreground boxes are usually fragments of one pale
  // card whose colour leaked into the background flood (for example a pink
  // card on a beige carpet). Do not count overlapping fragments as two cards.
  const distinct = cleanForeground.filter((box, index) =>
    cleanForeground.every((other, otherIndex) => {
      if (index === otherIndex) return true;
      const inter = boxOverlapArea(box, other);
      const minArea = Math.max(1, Math.min(box.width * box.height, other.width * other.height));
      return inter / minArea <= 0.08;
    })
  );
  if (distinct.length < 2) return false;
  const cardArea = Math.max(1, card.box.width * card.box.height);
  let overlaps = 0;
  for (const other of distinct) {
    const inter = boxOverlapArea(card.box, other);
    if (inter <= 0) continue;
    const minArea = Math.max(1, Math.min(cardArea, other.width * other.height));
    if (inter / minArea > 0.22) overlaps += 1;
  }
  return overlaps >= 2;
}

function dedupeDetected(cards: DetectedCard[], debugLog?: string[]): DetectedCard[] {
  const cleanForeground = cards
    .filter((card) => card.source === 'foreground' && card.fillRatio >= 0.62)
    .map((card) => card.box);
  // A clean foreground component has precise corners; prefer it over a slightly
  // inset edge-line quad when both describe the same card.
  const rank = (card: DetectedCard) => card.detectionScore + (card.source === 'foreground' ? 0.35 : 0);
  const supportMean = (card: DetectedCard) => {
    const supports = card.sideSupport;
    if (!supports) return 0;
    return supports.reduce((sum, value) => sum + value, 0) / supports.length;
  };
  const supportMin = (card: DetectedCard) => (card.sideSupport ? Math.min(...card.sideSupport) : 0);
  // Two edge quads at clearly different rotations can describe two overlapped
  // cards even when one quad is mostly inside the other's polygon. A quad that
  // is almost completely inside the other is an inner artwork frame, not a
  // second card; require a small uncovered strip for the separate-card case.
  const isSeparateRotatedQuad = (a: DetectedCard, b: DetectedCard, overlap: number, angleDelta: number): boolean => {
    if (overlap > 0.95 || angleDelta < 30) return false;
    // Only a partial edge quad may survive next to a full quad at another
    // rotation (the overlapped inner card case). Two full quads at different
    // rotations are usually inner artwork frames of the same card.
    if (!a.partial || b.partial) return false;
    if (a.source !== 'hough-split' || b.source !== 'hough-split') return false;
    if (supportMean(a) < 0.65 || supportMin(a) < 0.35) return false;
    if (b.sideSupport) return supportMean(b) >= 0.65 && supportMin(b) >= 0.35;
    return b.detectionScore >= a.detectionScore - 0.02;
  };
  const sorted = [...cards].filter((card) => !spansMultipleCleanCards(card, cleanForeground)).sort((a, b) => rank(b) - rank(a));
  const kept: DetectedCard[] = [];
  for (const card of sorted) {
    let duplicate = false;
    const cardAreaPrecheck = card.box.width * card.box.height;
    for (let k = kept.length - 1; k >= 0; k--) {
      const other = kept[k];
      const ix = Math.max(0, Math.min(card.box.x + card.box.width, other.box.x + other.box.width) - Math.max(card.box.x, other.box.x));
      const iy = Math.max(0, Math.min(card.box.y + card.box.height, other.box.y + other.box.height) - Math.max(card.box.y, other.box.y));
      const inter = ix * iy;
      const otherAreaPrecheck = other.box.width * other.box.height;
      const smallerArea = Math.min(cardAreaPrecheck, otherAreaPrecheck);
      const centerDistance = Math.hypot(card.center.x - other.center.x, card.center.y - other.center.y);
      const minSizeNow = Math.min(card.widthPx, card.heightPx, other.widthPx, other.heightPx);
      let angleDelta = Math.abs(card.angleDeg - other.angleDeg) % 180;
      if (angleDelta > 90) angleDelta = 180 - angleDelta;
      // Boxes of two tilted cards placed side by side can overlap heavily.
      // Only treat a heavy box overlap as the same card when the centres are
      // also close or the cards are aligned to nearly the same angle.
      // Two real cards placed side by side with slight tilt can have axis-
      // aligned boxes overlapping by about 60%. Two strong cards with a modest
      // angle difference and clearly separated centres are distinct cards; a
      // weaker overlapping fragment or same-angle shifted copy is not.
      const separateStrongPair =
        card.detectionScore >= 0.9 &&
        other.detectionScore >= 0.9 &&
        angleDelta >= 12 &&
        angleDelta <= 45 &&
        centerDistance > minSizeNow * 0.5;
      // Overlapping physical cards have overlapping axis-aligned boxes even
      // when their card quadrilaterals only share a narrow strip. Compare the
      // actual card quads, not the bounding boxes.
      const polyOverlap = quadOverlapFraction(card.corners, other.corners);
      // A real card behind another visible card shares only part of its card
      // quad (measured 0.26-0.56 in the fanned photos). A duplicate quad, an
      // inner artwork frame or a partial half-card fragment is mostly
      // contained in the better candidate (0.93-1.00). Use that difference to
      // keep separate overlapped cards while removing duplicates.
      const heavyBoxOverlap =
        smallerArea > 0 && inter / smallerArea > 0.58 && polyOverlap > 0.62 && !separateStrongPair;
      if (heavyBoxOverlap) {
        const otherIsCleanForeground = other.source === 'foreground' && other.fillRatio >= 0.62;
        if (cardAreaPrecheck > otherAreaPrecheck * 1.15) {
          // The new candidate contains the kept one. Do not let a loose
          // component that merged a card with a case, shelf or reflection
          // replace a tight, card-filling candidate just because it is larger.
          // Prefer the candidate with the clearly better card shape; only keep
          // a larger foreground box when its fill and detection score are at
          // least as good (or when it replaces a hough fragment of itself).
          const largerIsTightForeground = card.source === 'foreground' && card.fillRatio >= 0.82;
          const keptIsHoughFragment = other.source === 'hough-split' && card.source === 'foreground';
          const bothEdgeQuads =
            card.source === 'hough-split' &&
            other.source === 'hough-split' &&
            card.detectionScore >= other.detectionScore - 0.02 &&
            card.fillRatio >= other.fillRatio - 0.05;
          const clearlyBetterShape = card.detectionScore >= other.detectionScore + 0.05 && card.fillRatio >= other.fillRatio - 0.03;
          if (
            keptIsHoughFragment ||
            clearlyBetterShape ||
            bothEdgeQuads ||
            (largerIsTightForeground && card.fillRatio >= other.fillRatio)
          ) {
            debugLog?.push(`DEDUPE_REPLACE ${card.box.x},${card.box.y} ${card.detectionScore.toFixed(2)} replaces ${other.box.x},${other.box.y} ${other.detectionScore.toFixed(2)}`);
            kept.splice(k, 1);
          } else {
            duplicate = true;
            break;
          }
          continue;
        }
        // A clean foreground component is the whole card; an inset edge quad
        // sitting almost entirely inside it is its inner artwork frame. Keep
        // the foreground card rather than a smaller Hough rectangle.
        if (
          card.source === 'foreground' &&
          card.fillRatio >= 0.62 &&
          other.source !== 'foreground' &&
          otherAreaPrecheck <= cardAreaPrecheck * 1.1
        ) {
          kept.splice(k, 1);
          continue;
        }
        if (isSeparateRotatedQuad(card, other, polyOverlap, angleDelta)) continue;
        if (otherIsCleanForeground || other.detectionScore >= card.detectionScore - 0.15) {
          duplicate = true;
          break;
        }
      }
    }
    if (duplicate) continue;
    duplicate = kept.some((other) => {
      // Same card seen twice: same orientation, overlapping boxes, centres close
      // enough. Two physically separate cards in a fan have different angles or
      // centres farther apart.
      {
        let angleDelta0 = Math.abs(card.angleDeg - other.angleDeg) % 180;
        if (angleDelta0 > 90) angleDelta0 = 180 - angleDelta0;
        const maxDim0 = Math.max(card.widthPx, card.heightPx, other.widthPx, other.heightPx);
        const distance0 = Math.hypot(card.center.x - other.center.x, card.center.y - other.center.y);
        const overlap0 = quadOverlapFraction(card.corners, other.corners);
        if (isSeparateRotatedQuad(card, other, overlap0, angleDelta0)) return false;
        if (overlap0 > 0.3 && angleDelta0 <= 8 && distance0 < maxDim0 * 0.6) return true;
        // Different rotation and a clearly shifted centre means a second card
        // in a fan, not a duplicate quad of the same card.
        if (overlap0 > 0.62 && (angleDelta0 <= 12 || distance0 < maxDim0 * 0.22)) return true;
      }
      const ix = Math.max(0, Math.min(card.box.x + card.box.width, other.box.x + other.box.width) - Math.max(card.box.x, other.box.x));
      const iy = Math.max(0, Math.min(card.box.y + card.box.height, other.box.y + other.box.height) - Math.max(card.box.y, other.box.y));
      const inter = ix * iy;
      const cardArea = card.box.width * card.box.height;
      const otherArea = other.box.width * other.box.height;
      const union = cardArea + otherArea - inter;
      // A Hough split fragment inside a solid foreground card (internal edges of
      // the same card split it in half) is the same card, not a second one.
      if (card.source === 'hough-split' && other.source !== 'hough-split') {
        if (cardArea <= otherArea * 1.25 && inter > 0 && inter / cardArea > 0.3) return true;
        // A noticeably weaker edge quad that touches a clear foreground card is
        // a fragment of the hand/case around that card, not a second card.
        if (card.detectionScore < other.detectionScore - 0.15 && inter > 0 && inter / cardArea > 0.05) return true;
      }
      // A weak split fragment that mostly overlaps a clearer card is part of
      // that card's surroundings, not a separate card.
      if (card.source === 'hough-split' && card.detectionScore < 0.55 && union > 0 && inter / union > 0.15) {
        return true;
      }
      const dx = card.center.x - other.center.x;
      const dy = card.center.y - other.center.y;
      const distance = Math.hypot(dx, dy);
      const minSize = Math.min(card.widthPx, card.heightPx, other.widthPx, other.heightPx);
      if (distance > minSize * 0.6) return false;
      if (union > 0 && inter / union > 0.45 && quadOverlapFraction(card.corners, other.corners) > 0.45) {
        debugLog?.push(`DEDUPE_SOME ${card.box.x},${card.box.y} ${card.detectionScore.toFixed(2)} vs ${other.box.x},${other.box.y} ${other.detectionScore.toFixed(2)}`);
        return true;
      }
      return false;
    });
    if (!duplicate) kept.push(card);
  }
  return kept;
}

/**
 * Pick the card the user is holding in the central scanning area. Background
 * cards on a pile, binder page or shelf must not become the scan target.
 * A card near the frame centre wins; a clearly larger or better detected card
 * breaks a close tie.
 */
export function chooseScanTarget<
  T extends {
    center: { x: number; y: number };
    box: { x: number; y: number; width: number; height: number };
    detectionScore: number;
    areaFraction: number;
    borderContrast?: number;
  }
>(cards: T[], sourceWidth: number, sourceHeight: number): T {
  const frameCenterX = sourceWidth / 2;
  const frameCenterY = sourceHeight / 2;
  const halfDiagonal = Math.max(1, Math.hypot(frameCenterX, frameCenterY));
  const maxArea = Math.max(...cards.map((card) => card.areaFraction), 0.0001);
  let best = cards[0];
  let bestScore = -Infinity;
  for (const card of cards) {
    const distance = Math.hypot(card.center.x - frameCenterX, card.center.y - frameCenterY) / halfDiagonal;
    const centerScore = 1 - Math.min(1, distance);
    const sizeScore = Math.min(1, card.areaFraction / maxArea);
    const border = 'borderContrast' in card && typeof card.borderContrast === 'number' ? card.borderContrast : 0.5;
    const score = 0.45 * centerScore + 0.2 * Math.min(1, Math.max(0, card.detectionScore)) + 0.2 * sizeScore + 0.15 * border;
    if (score > bestScore) {
      bestScore = score;
      best = card;
    }
  }
  return best;
}

function sortReadingOrder(cards: DetectedCard[]): DetectedCard[] {
  const sorted = [...cards].sort((a, b) => {
    const rowTolerance = Math.min(a.heightPx, b.heightPx) * 0.45;
    if (Math.abs(a.center.y - b.center.y) > rowTolerance) return a.center.y - b.center.y;
    return a.center.x - b.center.x;
  });
  return sorted.map((card, index) => ({ ...card, index, id: `card-${index + 1}` }));
}

function drawOverlay(
  source: HTMLCanvasElement,
  cards: DetectedCard[]
): string {
  const maxSide = 1280;
  const scale = Math.min(1, maxSide / Math.max(source.width, source.height));
  const width = Math.round(source.width * scale);
  const height = Math.round(source.height * scale);
  const canvas = makeCanvas(width, height);
  const ctx = get2d(canvas);
  ctx.drawImage(source, 0, 0, source.width, source.height, 0, 0, width, height);
  ctx.lineJoin = 'round';
  for (const card of cards) {
    const points = card.corners.map((point) => ({ x: point.x * scale, y: point.y * scale }));
    ctx.beginPath();
    points.forEach((point, index) => {
      if (index === 0) ctx.moveTo(point.x, point.y);
      else ctx.lineTo(point.x, point.y);
    });
    ctx.closePath();
    ctx.fillStyle = 'rgba(86, 231, 134, 0.10)';
    ctx.fill();
    ctx.lineWidth = Math.max(2, width * 0.003);
    ctx.strokeStyle = '#56e786';
    ctx.stroke();
    const label = String(card.index + 1);
    const labelX = clamp(card.box.x * scale + 6, 4, width - 34);
    const labelY = clamp(card.box.y * scale + 6, 4, height - 34);
    ctx.fillStyle = '#0c110e';
    ctx.beginPath();
    ctx.roundRect(labelX, labelY, 28, 28, 7);
    ctx.fill();
    ctx.strokeStyle = '#56e786';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = '#eafff0';
    ctx.font = 'bold 16px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, labelX + 14, labelY + 15);
  }
  return canvas.toDataURL('image/jpeg', 0.82);
}

/** True for a low-score edge quad whose weakest side has almost no card border. */
export function isWeakBorderQuad(score: number, sideSupport?: readonly number[]): boolean {
  if (score >= 0.81) return false;
  const minSupport = sideSupport && sideSupport.length > 0 ? Math.min(...sideSupport) : 1;
  return minSupport < 0.26;
}

/**
 * Pass 1: detect up to 10 card boundaries in one photo.
 * The returned corners are in original source-pixel coordinates.
 */
export function detectCardsInCanvas(
  source: HTMLCanvasElement,
  options: { maxCards?: number; overlay?: boolean } = {}
): CardDetectionResult {
  const maxCards = clamp(options.maxCards ?? MAX_CARDS_PER_PHOTO, 1, MAX_CARDS_PER_PHOTO);
  const sourceWidth = source.width;
  const sourceHeight = source.height;
  const scale = Math.min(1, WORK_MAX_SIDE / Math.max(sourceWidth, sourceHeight));
  const w = Math.max(20, Math.round(sourceWidth * scale));
  const h = Math.max(20, Math.round(sourceHeight * scale));
  const work = makeCanvas(w, h);
  const workCtx = get2d(work);
  workCtx.imageSmoothingEnabled = true;
  workCtx.imageSmoothingQuality = 'high';
  workCtx.drawImage(source, 0, 0, sourceWidth, sourceHeight, 0, 0, w, h);
  const imageData = workCtx.getImageData(0, 0, w, h);
  const data = imageData.data;
  const debug: string[] = [];
  const total = w * h;

  // Foreground objects = pixels not connected to the border background.
  const background = backgroundMask(data, w, h);
  let backgroundCount = 0;
  for (let i = 0; i < total; i++) backgroundCount += background[i];
  const foregroundMask = new Uint8Array(total);
  for (let i = 0; i < total; i++) foregroundMask[i] = background[i] ? 0 : 1;
  const foregroundComponents = findComponents(foregroundMask, w, h);
  const validForeground = foregroundComponents.filter((comp) => comp.shape.valid);
  // A rectangular card fills almost all of its fitted rectangle. Two cards that
  // touch or overlap form a valid-proportion blob with a much lower fill ratio
  // (the notch between them), so treat those as compound blobs too.
  const isCompound = (comp: Component) =>
    comp.area > total * 0.02 && comp.area < total * 0.96 && (!comp.shape.valid || comp.shape.fillRatio < 0.72);
  const compoundBlobs = foregroundComponents.filter(isCompound);
  const plainForeground = validForeground.filter((comp) => !isCompound(comp));
  debug.push(`WORK=${w}x${h}`);
  debug.push(`BACKGROUND=${((backgroundCount / total) * 100).toFixed(1)}%`);
  debug.push(`FOREGROUND_COMPONENTS=${foregroundComponents.length}`);
  debug.push(`FOREGROUND_VALID=${validForeground.length}`);
  debug.push(...foregroundComponents.slice(0, 24).map((comp, index) => `FG_${index}=area:${(comp.area / total * 100).toFixed(1)}%,aspect:${comp.shape.aspect.toFixed(2)},fill:${comp.shape.fillRatio.toFixed(2)},valid:${comp.shape.valid},reason:${comp.shape.reason || 'ok'},box:${comp.minX},${comp.minY}-${comp.maxX},${comp.maxY}`));

  let detected: DetectedCard[] = [];
  let method: CardDetectionResult['method'] = 'foreground';

  const addComponents = (components: Component[], kind: DetectedCard['source']) => {
    const valid = components.filter((comp) => comp.shape.valid);
    let added = 0;
    for (const comp of valid) {
      const card = toDetectedCard(comp, 0, 1 / scale, sourceWidth, sourceHeight, kind);
      const contrast = cardBorderContrast(data, w, h, [comp.tl, comp.tr, comp.br, comp.bl]);
      card.borderContrast = contrast.mean;
      // A segmented patch with no colour step across its outline is background
      // texture (for example a carpet fold), not a card boundary.
      if (kind === 'foreground' && contrast.bestTwo < 0.12) continue;
      detected.push(card);
      added += 1;
    }
    return added;
  };
  addComponents(plainForeground, 'foreground');

  // Fast single-card path. When one-card mode already has a clean, solid
  // foreground card, the expensive Hough and rectangle passes cannot improve
  // it. Skip them. Multi-card mode and compound blobs still run every pass.
  if (maxCards === 1 && detected.length > 0) {
    const solid = detected.filter(
      (card) =>
        card.source === 'foreground' &&
        card.fillRatio >= 0.72 &&
        card.detectionScore >= 0.7 &&
        card.areaFraction <= 0.92
    );
    if (solid.length > 0) {
      let fastCards = sortReadingOrder(dedupeDetected(solid));
      const target = fastCards.length > 1 ? chooseScanTarget(fastCards, sourceWidth, sourceHeight) : fastCards[0];
      fastCards = [target];
      debug.push('FAST_SINGLE=foreground card accepted; edge passes skipped');
      debug.push(`DETECTED=1`);
      debug.push(
        ...fastCards.map((card, i) => `CARD_${i + 1}=${Math.round(card.box.x)},${Math.round(card.box.y)} ${Math.round(card.widthPx)}x${Math.round(card.heightPx)} angle=${card.angleDeg} fill=${card.fillRatio.toFixed(2)} score=${card.detectionScore}`)
      );
      return {
        cards: fastCards,
        debug,
        method: 'foreground',
        workWidth: w,
        workHeight: h,
        sourceWidth,
        sourceHeight,
        totalFound: fastCards.length,
        overlayDataUrl: options.overlay === false ? '' : drawOverlay(source, fastCards),
      };
    }
  }

  let edges: EdgeField | null = null;
  let lines: HoughLine[] | null = null;
  const ensureLines = () => {
    if (lines) return lines;
    edges = sobelEdges(data, w, h);
    // Only border and texture edges that belong to a foreground object can be
    // card boundaries. Background bokeh, shelf lines and wall edges otherwise
    // fill the Hough list with long fake lines on busy photos.
    const xs: number[] = [];
    const ys: number[] = [];
    const magnitudes: number[] = [];
    const angles: number[] = [];
    for (let i = 0; i < edges.xs.length; i++) {
      const idx = edges.ys[i] * w + edges.xs[i];
      if (!foregroundMask[idx]) continue;
      xs.push(edges.xs[i]);
      ys.push(edges.ys[i]);
      magnitudes.push(edges.magnitude[i]);
      angles.push(edges.angle[i]);
    }
    const fgEdges: EdgeField = {
      width: w,
      height: h,
      xs: Int16Array.from(xs),
      ys: Int16Array.from(ys),
      magnitude: Float32Array.from(magnitudes),
      angle: Float32Array.from(angles),
    };
    lines = findHoughLines(fgEdges, Math.max(w, h));
    debug.push(`HOUGH_EDGES=${edges.xs.length}`);
    debug.push(`HOUGH_EDGES_FG=${fgEdges.xs.length}`);
    debug.push(`HOUGH_LINES=${lines.length}`);
    return lines;
  };

  // Edge-based quads: real photos often have the card touching a hand, sleeve,
  // case or textured table, so the colour flood merges them and fails the
  // shape gate. The card's four straight borders still form a card-shaped quad.
  const quadCandidates = detectCardQuads(ensureLines(), w, h, debug, edges ?? undefined, data);
  debug.push(`QUADS=${quadCandidates.length}`);
  const edgeMask = new Uint8Array(total);
  const edgeListForQuads = edges as EdgeField | null;
  if (edgeListForQuads) {
    for (let i = 0; i < edgeListForQuads.xs.length; i++) edgeMask[edgeListForQuads.ys[i] * w + edgeListForQuads.xs[i]] = 1;
  }
  /** Dense printed details make a card face much busier than smooth objects. */
  const interiorEdgeDensity = (corners: Point[]): number => {
    if (!edgeListForQuads) return 1;
    const xs = corners.map((point) => point.x);
    const ys = corners.map((point) => point.y);
    const minX = Math.max(0, Math.round(Math.min(...xs)));
    const maxX = Math.min(w - 1, Math.round(Math.max(...xs)));
    const minY = Math.max(0, Math.round(Math.min(...ys)));
    const maxY = Math.min(h - 1, Math.round(Math.max(...ys)));
    if (maxX - minX < 8 || maxY - minY < 8) return 1;
    const padX = Math.max(1, Math.round((maxX - minX) * 0.1));
    const padY = Math.max(1, Math.round((maxY - minY) * 0.1));
    let count = 0;
    let area = 0;
    for (let yy = minY + padY; yy <= maxY - padY; yy++) {
      for (let xx = minX + padX; xx <= maxX - padX; xx++) {
        area++;
        if (edgeMask[yy * w + xx]) count++;
      }
    }
    return area > 0 ? count / area : 0;
  };
  // Validate foreground components with the same colour-step test when they
  // are passed to the result. A carpet fold can be segmented from its
  // surroundings yet still lacks a sustained card edge on its outline.
  const pointInPolygon = (x: number, y: number, pts: Point[]): boolean => {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const xi = pts[i].x;
      const yi = pts[i].y;
      const xj = pts[j].x;
      const yj = pts[j].y;
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi || 1e-9) + xi) inside = !inside;
    }
    return inside;
  };
  const foregroundCoverage = (pts: Point[]): number => {
    const minX = Math.max(0, Math.floor(Math.min(...pts.map((p) => p.x))));
    const maxX = Math.min(w - 1, Math.ceil(Math.max(...pts.map((p) => p.x))));
    const minY = Math.max(0, Math.floor(Math.min(...pts.map((p) => p.y))));
    const maxY = Math.min(h - 1, Math.ceil(Math.max(...pts.map((p) => p.y))));
    if (maxX <= minX || maxY <= minY) return 0;
    const step = Math.max(3, Math.round(Math.max(w, h) / 100));
    let total = 0;
    let inside = 0;
    for (let y = minY; y <= maxY; y += step) {
      for (let x = minX; x <= maxX; x += step) {
        if (!pointInPolygon(x, y, pts)) continue;
        total++;
        if (foregroundMask[y * w + x]) inside++;
      }
    }
    return total > 0 ? inside / total : 0;
  };
  let rejectedBlankQuads = 0;
  let rejectedForegroundQuads = 0;
  let rejectedWeakBorderQuads = 0;
  for (const quad of quadCandidates) {
    // A hand, wrist or table fragment can form a card-shaped edge quad, but
    // usually has one weak side that has no printed card border. A real card
    // with a covered side has either a higher score or stronger remaining
    // border support. Reject only the low-score + weak-border combination;
    // real partial cards with score >= 0.81 or minimum support >= 0.26 remain.
    if (isWeakBorderQuad(quad.score, quad.sideSupport)) {
      rejectedWeakBorderQuads += 1;
      debug.push(`QUAD_REJECT_WEAK=${quad.kind ?? '?'} score=${quad.score.toFixed(2)} side=${(quad.sideSupport ?? []).map((v) => v.toFixed(2)).join('/')}`);
      continue;
    }
    const density = interiorEdgeDensity(quad.corners);
    // Smooth objects (figurines, shelves, dark plastic) can still have four
    // straight silhouette sides. They lack the dense printed edges of a card
    // face (measured real cards are ~0.2, a plastic figurine outline ~0.08),
    // so reject edge-only boxes that are almost blank inside.
    // Glare on a sleeved card can wash out much of the print texture while
    // three strong aligned border sides still prove the card outline.
    const threeStrongSides =
      quad.score >= 0.9 &&
      Boolean(quad.sideSupport) &&
      (quad.sideSupport ?? []).filter((value) => value >= 0.6).length >= 3;
    if (density < 0.12 && !threeStrongSides) {
      rejectedBlankQuads++;
      debug.push(`QUAD_REJECT_BLANK=${quad.kind ?? '?'} score=${quad.score.toFixed(2)} density=${density.toFixed(3)}`);
      continue;
    }
    // Straight wood grain and table edges can form card-proportioned quads.
    // A real card lies mostly inside the segmented foreground object. Exception:
    // on a white table a light card is missed by the foreground mask, but a 2S
    // quad with two strong opposite short edges has real card borders.
    const shortEdgePairStrong =
      quad.kind === '2S' &&
      quad.score >= 0.85 &&
      Boolean(quad.sideSupport) &&
      [...(quad.sideSupport ?? [])]
        .sort((a, b) => b - a)
        .slice(0, 2)
        .every((value) => value >= 0.8);
    // A card can be close in colour to carpet or wood, so the border flood can
    // leak into part of the card face. If at least three sides still show a
    // strong outside/inside colour step, the card outline is real even when
    // the foreground mask covers only part of it.
    const strongColourBoundary =
      Boolean(quad.borderStep) && (quad.borderStep?.strongSides ?? 0) >= 3 && (quad.borderStep?.bestTwo ?? 0) >= 0.5;
    const coverage = foregroundCoverage(quad.corners);
    if (!shortEdgePairStrong && !strongColourBoundary && coverage < 0.45) {
      rejectedForegroundQuads++;
      debug.push(`QUAD_REJECT_FOREGROUND=${quad.kind ?? '?'} score=${quad.score.toFixed(2)} coverage=${coverage.toFixed(2)} step=${(quad.borderStep?.sides ?? []).map((v) => v.toFixed(2)).join('/')}`);
      continue;
    }
    const clamped = quad.corners.map((point) => ({
      x: clamp(point.x / scale, 0, sourceWidth),
      y: clamp(point.y / scale, 0, sourceHeight),
    })) as [Point, Point, Point, Point];
    const widthPx = (Math.hypot(clamped[1].x - clamped[0].x, clamped[1].y - clamped[0].y) + Math.hypot(clamped[2].x - clamped[3].x, clamped[2].y - clamped[3].y)) / 2;
    const heightPx = (Math.hypot(clamped[3].x - clamped[0].x, clamped[3].y - clamped[0].y) + Math.hypot(clamped[2].x - clamped[1].x, clamped[2].y - clamped[1].y)) / 2;
    detected.push({
      id: `card-${detected.length + 1}`,
      index: detected.length,
      corners: clamped,
      box: boxForCorners(clamped),
      center: {
        x: (clamped[0].x + clamped[1].x + clamped[2].x + clamped[3].x) / 4,
        y: (clamped[0].y + clamped[1].y + clamped[2].y + clamped[3].y) / 4,
      },
      angleDeg: Math.round(quad.angleDeg * 10) / 10,
      widthPx,
      heightPx,
      aspect: quad.aspect,
      fillRatio: quad.fillRatio,
      areaFraction: quad.areaFraction,
      detectionScore: quad.score,
      source: 'hough-split',
      sideSupport: quad.sideSupport,
      borderContrast: quad.borderStep?.mean,
      partial:
        quad.kind === '1S' ||
        quad.corners.some((point) => point.x <= 1 || point.y <= 1 || point.x >= w - 1 || point.y >= h - 1),
    });
  }

  // Merged foreground objects (card held in a hand, card in a plastic case, card
  // on a busy table) are not card-shaped as a whole. Look for the largest solid
  // card-proportioned rectangle inside each sizable component instead.
  debug.push(`QUADS_BLANK_REJECTED=${rejectedBlankQuads}`);
  debug.push(`QUADS_FOREGROUND_REJECTED=${rejectedForegroundQuads}`);
  debug.push(`QUADS_WEAK_BORDER_REJECTED=${rejectedWeakBorderQuads}`);
  const edgeList = edges as EdgeField | null;
  // Colour-family pass: a card face is a compact, vivid region even when it
  // touches a hand, sleeve or shadow that defeats the border-connected
  // foreground mask. Yellow/colourful cards (for example a small yellow card
  // held over grey asphalt) form a clean component in a saturation mask. Each
  // candidate must still be card-proportioned AND have real straight edges on
  // all four sides, so a random bright object is rejected.
  const hasStrongExisting = detected.some((card) => card.detectionScore >= 0.78);
  if (edgeList && !hasStrongExisting) {
    const tryColorFamily = (family: 'yellow' | 'vivid') => {
      const colorMask = new Uint8Array(total);
      for (let i = 0, p = 0; i < total; i++, p += 4) {
        const r = data[p];
        const g = data[p + 1];
        const b = data[p + 2];
        if (family === 'yellow') {
          const mn = Math.min(r, g);
          if (r > 115 && g > 85 && b < mn * 0.72) colorMask[i] = 1;
        } else {
          const mx = Math.max(r, g, b);
          const mn = Math.min(r, g, b);
          if (mx - mn > 75 && mx > 110 && mn < 160) colorMask[i] = 1;
        }
      }
      // Grow the mask by two pixels so text lines and artwork inside a card
      // join the card's yellow border/patch into one object instead of many
      // small colour fragments.
      for (let pass = 0; pass < 2; pass++) {
        const copy = colorMask.slice();
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const idx = y * w + x;
            if (copy[idx]) continue;
            if (
              (x > 0 && copy[idx - 1]) ||
              (x < w - 1 && copy[idx + 1]) ||
              (y > 0 && copy[idx - w]) ||
              (y < h - 1 && copy[idx + w])
            ) {
              colorMask[idx] = 1;
            }
          }
        }
      }
      const comps = findComponents(colorMask, w, h);
      let logged = 0;
      for (const comp of comps) {
        if (comp.area < total * 0.008) continue;
        const shape = comp.shape;
        const support = rectangleEdgeSupport([comp.tl, comp.tr, comp.br, comp.bl], edgeMask, w, h);
        if (logged < 6) {
          debug.push(`COLOR_${family}=area:${(shape.areaFraction * 100).toFixed(1)}%,aspect:${shape.aspect.toFixed(2)},fill:${shape.fillRatio.toFixed(2)},edges:${support.toFixed(2)},valid:${shape.valid},box:${comp.minX},${comp.minY}-${comp.maxX},${comp.maxY}`);
          logged++;
        }
        if (support < 0.4 || shape.areaFraction < 0.012) continue;
        if (shape.aspect < 0.45 || shape.aspect > 0.95) continue;
        // Do not add a colour-only candidate that sits inside or on top of a
        // card already found by foreground/edge geometry: on a colourful card
        // the mask only covers part of the face and would replace the better
        // full-card box later in dedupe.
        const colorBox = boxForCorners([comp.tl, comp.tr, comp.br, comp.bl].map((point) => ({ x: point.x / scale, y: point.y / scale })));
        const overlapsExisting = detected.some((existing) => {
          const ix = Math.max(0, Math.min(colorBox.x + colorBox.width, existing.box.x + existing.box.width) - Math.max(colorBox.x, existing.box.x));
          const iy = Math.max(0, Math.min(colorBox.y + colorBox.height, existing.box.y + existing.box.height) - Math.max(colorBox.y, existing.box.y));
          const inter = ix * iy;
          const minArea = Math.min(colorBox.width * colorBox.height, existing.box.width * existing.box.height);
          return minArea > 0 && inter / minArea > 0.25;
        });
        if (overlapsExisting) continue;
        const card = toDetectedCard(comp, 0, 1 / scale, sourceWidth, sourceHeight, 'foreground');
        const aspectScore = clamp(1 - Math.abs(shape.aspect - CARD_ASPECT) / 0.2, 0, 1);
        card.detectionScore = Math.round((0.45 * aspectScore + 0.55 * support) * 1000) / 1000;
        detected.push(card);
      }
    };
    tryColorFamily('yellow');
    tryColorFamily('vivid');
  }

  for (const comp of foregroundComponents) {
    if (comp.area < total * 0.05) continue;
    const compMask = componentMaskFromSeed(foregroundMask, w, h, Math.round(comp.meanX), Math.round(comp.meanY));
    if (!compMask.some(Boolean)) continue;
    const rect = findLargestCardRectangle(compMask, w, h, edgeMask);
    if (!rect) continue;
    const rectXs = rect.corners.map((point) => Math.round((point.x / w) * sourceWidth));
    const rectYs = rect.corners.map((point) => Math.round((point.y / h) * sourceHeight));
    debug.push(`COMP_RECT=area:${(comp.area / total * 100).toFixed(1)}%→card ${(rect.areaFraction * 100).toFixed(1)}%,aspect:${rect.aspect.toFixed(2)},edges:${rect.edgeSupport.toFixed(2)},score:${rect.score},box:${Math.min(...rectXs)},${Math.min(...rectYs)}-${Math.max(...rectXs)},${Math.max(...rectYs)}`);
    // A card boundary is made of straight edges. Soft cloth, sleeves and skin
    // do not give a rectangular edge outline even when they are solid shapes.
    // Small cards held in a hand can be as little as 2% of the photo.
    if (rect.edgeSupport < 0.3 || rect.areaFraction < 0.025) continue;
    // The rectangle inside a segmented carpet fold or table patch still needs
    // a real colour step across its outline. Otherwise it is background
    // texture shaped like a card, not a card.
    const rectContrast = cardBorderContrast(data, w, h, rect.corners);
    debug.push(`COMP_RECT_STEP=${rectContrast.sides.map((v) => v.toFixed(2)).join('/')} bestTwo=${rectContrast.bestTwo.toFixed(2)}`);
    if (rectContrast.bestTwo < 0.28 || rectContrast.mean < 0.28 || rectContrast.strongSides < 2) continue;
    const clamped = rect.corners.map((point) => ({
      x: clamp(point.x / scale, 0, sourceWidth),
      y: clamp(point.y / scale, 0, sourceHeight),
    })) as [Point, Point, Point, Point];
    const widthPx = (Math.hypot(clamped[1].x - clamped[0].x, clamped[1].y - clamped[0].y) + Math.hypot(clamped[2].x - clamped[3].x, clamped[2].y - clamped[3].y)) / 2;
    const heightPx = (Math.hypot(clamped[3].x - clamped[0].x, clamped[3].y - clamped[0].y) + Math.hypot(clamped[2].x - clamped[1].x, clamped[2].y - clamped[1].y)) / 2;
    detected.push({
      id: `card-${detected.length + 1}`,
      index: detected.length,
      corners: clamped,
      box: boxForCorners(clamped),
      center: {
        x: (clamped[0].x + clamped[1].x + clamped[2].x + clamped[3].x) / 4,
        y: (clamped[0].y + clamped[1].y + clamped[2].y + clamped[3].y) / 4,
      },
      angleDeg: Math.round(rect.angleDeg * 10) / 10,
      widthPx,
      heightPx,
      aspect: rect.aspect,
      fillRatio: rect.fillRatio,
      areaFraction: rect.areaFraction,
      detectionScore: rect.score,
      source: 'hough-split',
      borderContrast: rectContrast.mean,
    });
  }

  // Touching / overlapping cards arrive as one compound blob. Try each Hough
  // line on its own (never all at once, which would cut through card artwork)
  // and keep the line that produces the largest total area of valid cards.
  let splitAdded = 0;
  if (compoundBlobs.length > 0) {
    const houghLines = ensureLines();
    const plainAreas = plainForeground.map((comp) => comp.area).sort((a, b) => a - b);
    const medianCardArea = plainAreas.length > 0 ? plainAreas[Math.floor(plainAreas.length / 2)] : total * 0.035;
    if (houghLines.length > 0) {
      for (const blob of compoundBlobs) {
        // A single card is the reference size. A small invalid fragment (for
        // example a shadow between two cards in a dim photo) is not a merged
        // pair and must never be split into fake cards.
        if (!blob.shape.valid && blob.area < medianCardArea * 0.75) continue;
        const minPartArea = medianCardArea * 0.45;
        const blobMask = new Uint8Array(total);
        // Rebuild membership by a colour-free flood on the foreground mask.
        const seedX = Math.round(blob.meanX);
        const seedY = Math.round(blob.meanY);
        const seed = clamp(seedY, 0, h - 1) * w + clamp(seedX, 0, w - 1);
        if (!foregroundMask[seed]) continue;
        const stack = new Int32Array(total);
        let sp = 0;
        stack[sp++] = seed;
        blobMask[seed] = 1;
        while (sp > 0) {
          const idx = stack[--sp];
          const x = idx % w;
          const y = (idx / w) | 0;
          if (x > 0 && foregroundMask[idx - 1] && !blobMask[idx - 1]) {
            blobMask[idx - 1] = 1;
            stack[sp++] = idx - 1;
          }
          if (x < w - 1 && foregroundMask[idx + 1] && !blobMask[idx + 1]) {
            blobMask[idx + 1] = 1;
            stack[sp++] = idx + 1;
          }
          if (y > 0 && foregroundMask[idx - w] && !blobMask[idx - w]) {
            blobMask[idx - w] = 1;
            stack[sp++] = idx - w;
          }
          if (y < h - 1 && foregroundMask[idx + w] && !blobMask[idx + w]) {
            blobMask[idx + w] = 1;
            stack[sp++] = idx + w;
          }
        }
        let bestParts: Component[] | null = null;
        let bestValidArea = 0;
        let bestValidCount = 0;
        for (const line of houghLines) {
          // Use lines that cross the blob interior, not its own outline.
          const midAlong = (line.tMin + line.tMax) / 2;
          const mx = line.rho * line.cos - midAlong * line.sin;
          const my = line.rho * line.sin + midAlong * line.cos;
          if (mx < blob.minX - 4 || mx > blob.maxX + 4 || my < blob.minY - 4 || my > blob.maxY + 4) continue;
          const trial = new Uint8Array(blobMask);
          drawLineBarrier(trial, w, h, line, 1);
          const parts = findComponents(trial, w, h);
          const validParts = parts.filter((part) => part.shape.valid && part.area >= minPartArea);
          if (validParts.length < 2) continue;
          const validArea = validParts.reduce((sum, part) => sum + part.area, 0);
          if (validArea > bestValidArea || (validArea === bestValidArea && validParts.length > bestValidCount)) {
            bestValidArea = validArea;
            bestValidCount = validParts.length;
            bestParts = validParts;
          }
        }
        const splitOk = bestParts != null && bestValidArea >= blob.area * 0.55;
        if (splitOk && bestParts) {
          debug.push(`SPLIT_OK=${bestParts.length} parts, area ${(bestValidArea / blob.area * 100).toFixed(0)}%`);
          splitAdded += addComponents(bestParts, 'hough-split');
        } else if (blob.shape.valid) {
          addComponents([blob], 'foreground');
        }
      }
    } else {
      for (const blob of compoundBlobs) {
        if (blob.shape.valid) addComponents([blob], 'foreground');
      }
    }
  }
  if (splitAdded > 0) method = 'hough-split';

  // Fallback: if foreground segmentation could not isolate any card (for
  // example a busy background), try the Hough barrier over the whole photo.
  if (detected.length === 0) {
    const houghLines = ensureLines();
    if (houghLines.length > 0) {
      const barrierMask = new Uint8Array(total);
      barrierMask.fill(1);
      for (const line of houghLines) drawLineBarrier(barrierMask, w, h, line, 1);
      // The image frame is also a boundary; keep it as a mask edge.
      for (let x = 0; x < w; x++) {
        barrierMask[x] = 0;
        barrierMask[(h - 1) * w + x] = 0;
      }
      for (let y = 0; y < h; y++) {
        barrierMask[y * w] = 0;
        barrierMask[y * w + w - 1] = 0;
      }
      let parts = findComponents(barrierMask, w, h);
      addComponents(parts, 'hough-split');
      if (detected.length > 0) method = 'hough';
      // Also try barrier lines clipped to the foreground mask (keeps busy
      // backgrounds out while still separating touching cards).
      if (detected.length === 0) {
        const clipped = new Uint8Array(foregroundMask);
        for (const line of houghLines) drawLineBarrier(clipped, w, h, line, 1);
        parts = findComponents(clipped, w, h);
        addComponents(parts, 'hough-split');
        if (detected.length > 0) method = 'hough';
      }
    }
  }

  // Reject shapes that cannot be a real card in a photo: something covering
  // almost the whole frame (a card cluster, sleeve or table) or a full-width
  // strip. The fallback path below still handles a photo that is one card.
  detected = detected.filter((card) => {
    if (card.source === 'fallback') return true;
    // A solid, card-proportioned foreground component is a card, even when it
    // sits close to the frame edges. Its fitted-ellipse areaFraction can be
    // slightly above 0.85 while the actual component covers less of the frame.
    const solidCardForeground =
      card.source === 'foreground' &&
      card.fillRatio >= 0.8 &&
      card.aspect >= 0.55 &&
      card.aspect <= 0.85;
    if (card.areaFraction > 0.85 && !solidCardForeground) return false;
    if (!solidCardForeground && card.box.width > sourceWidth * 0.9 && card.box.height > sourceHeight * 0.45) return false;
    return true;
  });
  // Reject merged envelopes before dedupe so a loose multi-card envelope
  // cannot contain and remove a real inner-card quad.
  debug.push(`DETECTED_PREFILTER=${detected.length}`);
  let cards = dedupeDetected(detected, debug);
  debug.push(`AFTER_DEDUPE=${cards.length}`);
  debug.push(
    ...cards.slice(0, 16).map((card, i) => `AD_${i + 1}=src:${card.source},score:${card.detectionScore.toFixed(2)},border:${card.borderContrast?.toFixed(2) ?? '?'},box:${Math.round(card.box.x)},${Math.round(card.box.y)}-${Math.round(card.box.x + card.box.width)},${Math.round(card.box.y + card.box.height)}`)
  );
  // In a multi-candidate photo, a much weaker edge-line candidate next to a
  // clear card is usually a shelf object, a fragment of a card, or two cards
  // merged into one box. Keep only strong edge quads (foreground components
  // remain trusted because their whole outline is a real object). If nothing
  // passes, keep the single best candidate instead of several doubtful crops.
  let discardedCandidates = 0;
  if (cards.length > 1) {
    // Edge quads on real fanned/overlapped cards typically score 0.74-0.91
    // (part of the border is covered by the neighbour). Keep these once they
    // are distinct card quads, and drop any merged envelope around several
    // cards. Foreground components stay trusted by their full outline.
    const trusted = cards.filter((card) => shouldKeepMultiCardCandidate(card, cards));
    discardedCandidates = cards.length - trusted.length;
    debug.push(
      `TRUSTED=${trusted.length},DISCARDED=${discardedCandidates}`,
      ...trusted.slice(0, 20).map((card, i) => `TR_${i + 1}=src:${card.source},score:${card.detectionScore.toFixed(2)},box:${Math.round(card.box.x)},${Math.round(card.box.y)}-${Math.round(card.box.x + card.box.width)},${Math.round(card.box.y + card.box.height)}`)
    );
    cards = trusted.length > 0 ? trusted : [cards[0]];
  }
  const totalFound = cards.length;

  // No reliable card boundary found. Do not invent a centred "card" crop:
  // on a carpet that turns into a carpet-only OCR input. Return no cards so
  // the UI can show the original photograph and ask for a manual crop.
  if (cards.length === 0) {
    method = 'none';
    debug.push('NO_CARD_BOUNDARY=no reliable card outline; OCR skipped so a carpet crop is never analyzed');
    return {
      cards: [],
      debug,
      method: 'none',
      workWidth: w,
      workHeight: h,
      sourceWidth,
      sourceHeight,
      totalFound: 0,
      discardedCandidates: 0,
      overlayDataUrl: options.overlay === false ? '' : drawOverlay(source, []),
    };
  }

  cards = sortReadingOrder(dedupeDetected(cards));
  let limited: DetectedCard[];
  if (maxCards === 1 && cards.length > 1) {
    // One-card scanner: use the card held in the central scanning area, not a
    // background card from a pile, binder or shelf.
    const target = chooseScanTarget(cards, sourceWidth, sourceHeight);
    limited = [target];
    debug.push(`CENTRAL_TARGET=${target.id} of ${cards.length} detected`);
  } else {
    limited = cards.slice(0, maxCards);
  }
  debug.push(`DETECTED=${limited.length}`);
  if (totalFound > maxCards) debug.push(`TRUNCATED=${totalFound - maxCards} beyond ${maxCards}-card limit`);
  debug.push(...limited.map((card, i) => `CARD_${i + 1}=${Math.round(card.box.x)},${Math.round(card.box.y)} ${Math.round(card.widthPx)}x${Math.round(card.heightPx)} angle=${card.angleDeg} fill=${card.fillRatio.toFixed(2)} score=${card.detectionScore}`));

  return {
    cards: limited,
    debug,
    method,
    workWidth: w,
    workHeight: h,
    sourceWidth,
    sourceHeight,
    totalFound,
    discardedCandidates,
    overlayDataUrl: options.overlay === false ? '' : drawOverlay(source, limited),
  };
}

/** Rotate a card canvas 180 degrees (orientation retry when OCR fails). */
export function rotateCanvas180(canvas: HTMLCanvasElement): HTMLCanvasElement {
  const out = makeCanvas(canvas.width, canvas.height);
  const ctx = get2d(out);
  ctx.translate(out.width, out.height);
  ctx.rotate(Math.PI);
  ctx.drawImage(canvas, 0, 0);
  return out;
}

function solveLinearSystem(matrix: number[][], vector: number[]): number[] {
  const n = vector.length;
  const a = matrix.map((row, i) => [...row, vector[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(a[row][col]) > Math.abs(a[pivot][col])) pivot = row;
    }
    if (Math.abs(a[pivot][col]) < 1e-12) throw new Error('Card corners are degenerate.');
    [a[col], a[pivot]] = [a[pivot], a[col]];
    const divisor = a[col][col];
    for (let k = col; k <= n; k++) a[col][k] /= divisor;
    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = a[row][col];
      if (factor === 0) continue;
      for (let k = col; k <= n; k++) a[row][k] -= factor * a[col][k];
    }
  }
  return a.map((row) => row[n]);
}

/**
 * Pass 2: perspective-correct and rotate one detected card into an upright
 * 63:88 canvas with bilinear sampling from the original photo.
 */
export function warpCardToCanvas(
  source: HTMLCanvasElement,
  corners: [Point, Point, Point, Point],
  outputWidth = 630
): HTMLCanvasElement {
  const outputHeight = Math.round((outputWidth * 88) / 63);
  const out = makeCanvas(outputWidth, outputHeight);
  const outCtx = get2d(out);
  const srcCtx = get2d(source);
  const srcWidth = source.width;
  const srcHeight = source.height;
  const src = srcCtx.getImageData(0, 0, srcWidth, srcHeight).data;

  const [tl, tr, br, bl] = corners;
  // Solve the homography that maps output (x,y) to source (u,v).
  // u = (a x + b y + c) / (g x + h y + 1), v = (d x + e y + f) / (g x + h y + 1)
  const dstPts = [
    [0, 0],
    [outputWidth, 0],
    [outputWidth, outputHeight],
    [0, outputHeight],
  ];
  const srcPts = [tl, tr, br, bl];
  const matrix: number[][] = [];
  const rhs: number[] = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = dstPts[i];
    const { x: u, y: v } = srcPts[i];
    matrix.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    rhs.push(u);
    matrix.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    rhs.push(v);
  }
  const [a, b, c, d, e, f, g, h] = solveLinearSystem(matrix, rhs);
  const result = outCtx.createImageData(outputWidth, outputHeight);
  const outData = result.data;

  const sample = (u: number, v: number, p: number, outDataArr: Uint8ClampedArray) => {
    if (u < 0) u = 0;
    else if (u > srcWidth - 1.001) u = srcWidth - 1.001;
    if (v < 0) v = 0;
    else if (v > srcHeight - 1.001) v = srcHeight - 1.001;
    const x0 = u | 0;
    const y0 = v | 0;
    const fx = u - x0;
    const fy = v - y0;
    const i00 = (y0 * srcWidth + x0) * 4;
    const i10 = i00 + 4;
    const i01 = i00 + srcWidth * 4;
    const i11 = i01 + 4;
    const w00 = (1 - fx) * (1 - fy);
    const w10 = fx * (1 - fy);
    const w01 = (1 - fx) * fy;
    const w11 = fx * fy;
    outDataArr[p] = src[i00] * w00 + src[i10] * w10 + src[i01] * w01 + src[i11] * w11;
    outDataArr[p + 1] = src[i00 + 1] * w00 + src[i10 + 1] * w10 + src[i01 + 1] * w01 + src[i11 + 1] * w11;
    outDataArr[p + 2] = src[i00 + 2] * w00 + src[i10 + 2] * w10 + src[i01 + 2] * w01 + src[i11 + 2] * w11;
    outDataArr[p + 3] = 255;
  };

  for (let y = 0; y < outputHeight; y++) {
    for (let x = 0; x < outputWidth; x++) {
      const denom = g * x + h * y + 1;
      const u = (a * x + b * y + c) / denom;
      const v = (d * x + e * y + f) / denom;
      sample(u, v, (y * outputWidth + x) * 4, outData);
    }
  }
  outCtx.putImageData(result, 0, 0);
  return out;
}
