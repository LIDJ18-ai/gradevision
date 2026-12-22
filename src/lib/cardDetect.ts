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
  source: 'foreground' | 'hough-split' | 'fallback';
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
function findComponents(mask: Uint8Array, width: number, height: number): Component[] {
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
function backgroundMask(data: Uint8ClampedArray, width: number, height: number): Uint8Array {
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

interface EdgeField {
  width: number;
  height: number;
  xs: Int16Array;
  ys: Int16Array;
  magnitude: Float32Array;
}

function sobelEdges(data: Uint8ClampedArray, width: number, height: number): EdgeField {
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
    }
  }
  return {
    width,
    height,
    xs: Int16Array.from(xs),
    ys: Int16Array.from(ys),
    magnitude: Float32Array.from(magnitudes),
  };
}

function findHoughLines(edges: EdgeField, maxDim: number): HoughLine[] {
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
  for (let i = 0; i < edgeCount; i++) {
    const x = edges.xs[i];
    const y = edges.ys[i];
    // Stronger edges vote twice to break ties toward real card borders.
    const weight = edges.magnitude[i] > 110 ? 2 : 1;
    for (let t = 0; t < thetaCount; t++) {
      const rho = x * cosTable[t] + y * sinTable[t];
      const r = Math.round((rho + diag) / rhoStep);
      accumulator[t * rhoCount + r] += weight;
    }
  }

  const minSpan = Math.max(46, maxDim * 0.085);
  const lines: HoughLine[] = [];
  const maxLines = 90;
  for (let iteration = 0; iteration < maxLines; iteration++) {
    let bestIndex = -1;
    let bestVotes = 0;
    for (let i = 0; i < accumulator.length; i++) {
      if (accumulator[i] > bestVotes) {
        bestVotes = accumulator[i];
        bestIndex = i;
      }
    }
    if (bestIndex < 0 || bestVotes < minSpan * 0.42) break;
    const t = Math.floor(bestIndex / rhoCount);
    const r = bestIndex % rhoCount;
    const theta = (t * Math.PI) / thetaCount;
    const cos = cosTable[t];
    const sin = sinTable[t];
    const rho = r * rhoStep - diag;

    // Suppress neighbouring bins so one thick border does not fill the list.
    for (let dt = -2; dt <= 2; dt++) {
      const tt = t + dt;
      if (tt < 0 || tt >= thetaCount) continue;
      const base = tt * rhoCount;
      for (let dr = -3; dr <= 3; dr++) {
        const rr = r + dr;
        if (rr >= 0 && rr < rhoCount) accumulator[base + rr] = 0;
      }
    }

    let tMin = Infinity;
    let tMax = -Infinity;
    let support = 0;
    for (let i = 0; i < edgeCount; i++) {
      const x = edges.xs[i];
      const y = edges.ys[i];
      const distance = Math.abs(x * cos + y * sin - rho);
      if (distance > 2.1) continue;
      const along = -x * sin + y * cos;
      if (along < tMin) tMin = along;
      if (along > tMax) tMax = along;
      support++;
    }
    const span = tMax - tMin;
    if (span < minSpan || support < span * 0.24) continue;
    // Reject exact duplicates.
    const duplicate = lines.some(
      (line) =>
        Math.abs(line.theta - theta) < 0.035 &&
        Math.abs(line.rho - rho) < 5 &&
        Math.abs(line.tMin - tMin) < 15 &&
        Math.abs(line.tMax - tMax) < 15
    );
    if (duplicate) continue;
    lines.push({ theta, rho, cos, sin, tMin, tMax, votes: bestVotes, span, support, coverage: support / Math.max(1, span) });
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
function componentMaskFromSeed(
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

interface QuadCandidate {
  corners: [Point, Point, Point, Point];
  aspect: number;
  areaFraction: number;
  fillRatio: number;
  score: number;
  angleDeg: number;
}

function lineIntersection(a: HoughLine, b: HoughLine): Point | null {
  const det = a.cos * b.sin - a.sin * b.cos;
  if (Math.abs(det) < 0.32) return null;
  return {
    x: (a.rho * b.sin - a.sin * b.rho) / det,
    y: (a.cos * b.rho - a.rho * b.cos) / det,
  };
}

function segmentCoverageOnLine(line: HoughLine, p: Point, q: Point): number {
  const length = Math.hypot(q.x - p.x, q.y - p.y);
  if (length < 1) return 0;
  const tp = -p.x * line.sin + p.y * line.cos;
  const tq = -q.x * line.sin + q.y * line.cos;
  const lo = Math.max(line.tMin, Math.min(tp, tq));
  const hi = Math.min(line.tMax, Math.max(tp, tq));
  return Math.max(0, hi - lo) / length;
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
 * Edge-based card finder: combine pairs of long side lines and short side
 * lines into card-proportioned quads. Works on real photos where the card
 * touches a hand, a sleeve or a textured table and a colour flood cannot
 * separate it. Every side must be well supported by an actual edge line.
 */
function detectCardQuads(lines: HoughLine[], width: number, height: number, debug?: string[]): QuadCandidate[] {
  const total = width * height;
  const verticals = lines
    .filter((line) => Math.abs(line.cos) >= Math.abs(line.sin))
    .sort((a, b) => b.votes - a.votes)
    .slice(0, 34);
  const horizontals = lines
    .filter((line) => Math.abs(line.sin) > Math.abs(line.cos))
    .sort((a, b) => b.votes - a.votes)
    .slice(0, 34);
  debug?.push(`QUAD_LINES=v${verticals.length},h${horizontals.length}`);
  if (verticals.length < 2 || horizontals.length < 2) return [];

  const midY = height / 2;
  const midX = width / 2;
  const verticalX = (line: HoughLine) => (line.rho - midY * line.sin) / line.cos;
  const horizontalY = (line: HoughLine) => (line.rho - midX * line.cos) / line.sin;

  const verticalPairs: Array<[HoughLine, HoughLine]> = [];
  for (let i = 0; i < verticals.length; i++) {
    for (let j = i + 1; j < verticals.length; j++) {
      const a = verticals[i];
      const b = verticals[j];
      // Opposite sides of one card are nearly parallel.
      if (Math.abs(a.cos * b.cos + a.sin * b.sin) < 0.9) continue;
      const dx = Math.abs(verticalX(a) - verticalX(b));
      if (dx < width * 0.08 || dx > width * 0.85) continue;
      verticalPairs.push([a, b]);
    }
  }
  const horizontalPairs: Array<[HoughLine, HoughLine]> = [];
  for (let i = 0; i < horizontals.length; i++) {
    for (let j = i + 1; j < horizontals.length; j++) {
      const a = horizontals[i];
      const b = horizontals[j];
      if (Math.abs(a.cos * b.cos + a.sin * b.sin) < 0.9) continue;
      const dy = Math.abs(horizontalY(a) - horizontalY(b));
      if (dy < height * 0.08 || dy > height * 0.9) continue;
      horizontalPairs.push([a, b]);
    }
  }
  if (verticalPairs.length === 0 || horizontalPairs.length === 0) return [];

  const candidates: QuadCandidate[] = [];
  for (const [v1, v2] of verticalPairs) {
    for (const [h1, h2] of horizontalPairs) {
      // Sides of the same quad must meet at roughly right angles.
      const perpendicular =
        Math.abs(v1.cos * h1.cos + v1.sin * h1.sin) <= 0.5 &&
        Math.abs(v1.cos * h2.cos + v1.sin * h2.sin) <= 0.5 &&
        Math.abs(v2.cos * h1.cos + v2.sin * h1.sin) <= 0.5 &&
        Math.abs(v2.cos * h2.cos + v2.sin * h2.sin) <= 0.5;
      if (!perpendicular) continue;
      const corners = [
        lineIntersection(v1, h1),
        lineIntersection(v1, h2),
        lineIntersection(v2, h1),
        lineIntersection(v2, h2),
      ];
      if (corners.some((point) => point == null)) continue;
      const pts = corners as Point[];
      const marginX = width * 0.03;
      const marginY = height * 0.03;
      if (pts.some((p) => p.x < -marginX || p.x > width + marginX || p.y < -marginY || p.y > height + marginY)) {
        continue;
      }
      const ordered = orderQuadCorners(pts);
      if (!ordered) continue;
      const [tl, tr, br, bl] = ordered;
      const top = Math.hypot(tr.x - tl.x, tr.y - tl.y);
      const bottom = Math.hypot(br.x - bl.x, br.y - bl.y);
      const left = Math.hypot(bl.x - tl.x, bl.y - tl.y);
      const right = Math.hypot(br.x - tr.x, br.y - tr.y);
      const avgW = (top + bottom) / 2;
      const avgH = (left + right) / 2;
      if (avgW < 24 || avgH < 34) continue;
      // Perspective can shorten one side, but not dramatically.
      if (Math.max(top, bottom) / Math.max(1, Math.min(top, bottom)) > 1.55) continue;
      if (Math.max(left, right) / Math.max(1, Math.min(left, right)) > 1.55) continue;
      const aspect = avgW / avgH;
      if (aspect < 0.53 || aspect > 0.85) continue;
      const areaFraction = polygonArea(ordered) / total;
      if (areaFraction < 0.015 || areaFraction > 0.92) continue;
      const coverages = [
        segmentCoverageOnLine(h1, tl, tr),
        segmentCoverageOnLine(h2, bl, br),
        segmentCoverageOnLine(v1, tl, bl),
        segmentCoverageOnLine(v2, tr, br),
      ];
      if (coverages.some((coverage) => coverage < 0.55)) continue;
      // Weight coverage by how dense real edge pixels are along each side.
      const densities = [h1, h2, v1, v2].map((line) => Math.min(1, line.coverage / 0.55));
      const edgeScore =
        (coverages[0] * densities[0] +
          coverages[1] * densities[1] +
          coverages[2] * densities[2] +
          coverages[3] * densities[3]) /
        4;
      if (edgeScore < 0.42) continue;
      const aspectScore = clamp(1 - Math.abs(aspect - CARD_ASPECT) / 0.17, 0, 1);
      const sizeScore = clamp(areaFraction / 0.05, 0, 1);
      const score = Math.round((0.55 * edgeScore + 0.25 * aspectScore + 0.2 * sizeScore) * 1000) / 1000;
      if (score < 0.45) continue;
      // Small edge quads in a busy photo are often shelf objects, glass
      // reflections or card fragments. Require a strong edge/aspect score for
      // small shapes; large cards keep the lower threshold.
      if (areaFraction < 0.05 && score < 0.85) continue;
      candidates.push({
        corners: ordered,
        aspect,
        areaFraction,
        fillRatio: areaFraction / Math.max(1e-6, (avgW * avgH) / total),
        score,
        angleDeg: Math.atan2(bl.x - tl.x, bl.y - tl.y) * (180 / Math.PI),
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  debug?.push(`QUAD_CANDIDATES=${candidates.length}`);
  debug?.push(...candidates.slice(0, 8).map((c, i) => `Q_${i}=score:${c.score},aspect:${c.aspect.toFixed(2)},area:${(c.areaFraction * 100).toFixed(1)}%,box:${Math.round(boxForCorners(c.corners).x)},${Math.round(boxForCorners(c.corners).y)}-${Math.round(boxForCorners(c.corners).x + boxForCorners(c.corners).width)},${Math.round(boxForCorners(c.corners).y + boxForCorners(c.corners).height)}`));
  const kept: QuadCandidate[] = [];
  for (const candidate of candidates) {
    const box = boxForCorners(candidate.corners);
    const center = {
      x: (candidate.corners[0].x + candidate.corners[1].x + candidate.corners[2].x + candidate.corners[3].x) / 4,
      y: (candidate.corners[0].y + candidate.corners[1].y + candidate.corners[2].y + candidate.corners[3].y) / 4,
    };
    const duplicate = kept.some((other) => {
      const otherBox = boxForCorners(other.corners);
      const otherCenter = {
        x: (other.corners[0].x + other.corners[1].x + other.corners[2].x + other.corners[3].x) / 4,
        y: (other.corners[0].y + other.corners[1].y + other.corners[2].y + other.corners[3].y) / 4,
      };
      const ix = Math.max(0, Math.min(box.x + box.width, otherBox.x + otherBox.width) - Math.max(box.x, otherBox.x));
      const iy = Math.max(0, Math.min(box.y + box.height, otherBox.y + otherBox.height) - Math.max(box.y, otherBox.y));
      const inter = ix * iy;
      const union = box.width * box.height + otherBox.width * otherBox.height - inter;
      if (union > 0 && inter / union > 0.35) return true;
      const minSize = Math.min(box.width, box.height, otherBox.width, otherBox.height);
      return Math.hypot(center.x - otherCenter.x, center.y - otherCenter.y) < minSize * 0.35;
    });
    if (!duplicate) kept.push(candidate);
    if (kept.length >= 12) break;
  }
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
  const cardArea = Math.max(1, card.box.width * card.box.height);
  let overlaps = 0;
  for (const other of cleanForeground) {
    const inter = boxOverlapArea(card.box, other);
    if (inter <= 0) continue;
    const minArea = Math.max(1, Math.min(cardArea, other.width * other.height));
    if (inter / minArea > 0.22) overlaps += 1;
  }
  return overlaps >= 2;
}

function dedupeDetected(cards: DetectedCard[]): DetectedCard[] {
  const cleanForeground = cards
    .filter((card) => card.source === 'foreground' && card.fillRatio >= 0.62)
    .map((card) => card.box);
  // A clean foreground component has precise corners; prefer it over a slightly
  // inset edge-line quad when both describe the same card.
  const rank = (card: DetectedCard) => card.detectionScore + (card.source === 'foreground' ? 0.35 : 0);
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
      if (smallerArea > 0 && inter / smallerArea > 0.6) {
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
            card.detectionScore >= other.detectionScore - 0.08 &&
            card.fillRatio >= other.fillRatio - 0.05;
          const clearlyBetterShape = card.detectionScore >= other.detectionScore + 0.05 && card.fillRatio >= other.fillRatio - 0.03;
          if (
            keptIsHoughFragment ||
            clearlyBetterShape ||
            bothEdgeQuads ||
            (largerIsTightForeground && card.fillRatio >= other.fillRatio)
          ) {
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
        if (otherIsCleanForeground || other.detectionScore >= card.detectionScore - 0.15) {
          duplicate = true;
          break;
        }
      }
    }
    if (duplicate) continue;
    duplicate = kept.some((other) => {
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
      if (union > 0 && inter / union > 0.45) return true;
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
    const score = 0.55 * centerScore + 0.25 * Math.min(1, Math.max(0, card.detectionScore)) + 0.2 * sizeScore;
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
    for (const comp of valid) {
      detected.push(toDetectedCard(comp, 0, 1 / scale, sourceWidth, sourceHeight, kind));
    }
    return valid.length;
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
    lines = findHoughLines(edges, Math.max(w, h));
    debug.push(`HOUGH_EDGES=${edges.xs.length}`);
    debug.push(`HOUGH_LINES=${lines.length}`);
    return lines;
  };

  // Edge-based quads: real photos often have the card touching a hand, sleeve,
  // case or textured table, so the colour flood merges them and fails the
  // shape gate. The card's four straight borders still form a card-shaped quad.
  const quadCandidates = detectCardQuads(ensureLines(), w, h, debug);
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
  let rejectedBlankQuads = 0;
  for (const quad of quadCandidates) {
    const density = interiorEdgeDensity(quad.corners);
    // Smooth objects (figurines, shelves, dark plastic) can still have four
    // straight silhouette sides. They lack the dense printed edges of a card
    // face (measured real cards are ~0.2, a plastic figurine outline ~0.08),
    // so reject edge-only boxes that are almost blank inside.
    if (density < 0.12) {
      rejectedBlankQuads++;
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
    });
  }

  // Merged foreground objects (card held in a hand, card in a plastic case, card
  // on a busy table) are not card-shaped as a whole. Look for the largest solid
  // card-proportioned rectangle inside each sizable component instead.
  debug.push(`QUADS_BLANK_REJECTED=${rejectedBlankQuads}`);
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
  let cards = dedupeDetected(detected);
  // In a multi-candidate photo, a much weaker candidate next to a clear card is
  // usually a shelf object or a fragment. Drop only clearly weak extras.
  if (cards.length > 1 && cards.some((card) => card.detectionScore >= 0.85)) {
    cards = cards.filter((card) =>
      card.source === 'foreground' ? card.detectionScore >= 0.5 : card.detectionScore >= 0.62
    );
  }
  const totalFound = cards.length;

  // Last resort: no boundary found. Analyze the photo as one centred card and
  // tell the UI why, so the user can correct it on the same photo.
  if (cards.length === 0) {
    method = 'fallback';
    const aspect = sourceWidth / sourceHeight;
    let quad: [Point, Point, Point, Point];
    if (aspect >= 0.58 && aspect <= 0.84) {
      quad = [
        { x: 0, y: 0 },
        { x: sourceWidth, y: 0 },
        { x: sourceWidth, y: sourceHeight },
        { x: 0, y: sourceHeight },
      ];
    } else {
      const cropHeight = Math.round(sourceHeight * 0.84);
      const cropWidth = Math.round(cropHeight * CARD_ASPECT);
      const x = Math.round((sourceWidth - cropWidth) / 2);
      const y = Math.round((sourceHeight - cropHeight) / 2);
      quad = [
        { x, y },
        { x: x + cropWidth, y },
        { x: x + cropWidth, y: y + cropHeight },
        { x, y: y + cropHeight },
      ];
    }
    cards = [
      {
        id: 'card-1',
        index: 0,
        corners: quad,
        box: boxForCorners(quad),
        center: { x: sourceWidth / 2, y: sourceHeight / 2 },
        angleDeg: 0,
        widthPx: quad[1].x - quad[0].x,
        heightPx: quad[3].y - quad[0].y,
        aspect: (quad[1].x - quad[0].x) / (quad[3].y - quad[0].y),
        fillRatio: 1,
        areaFraction: ((quad[1].x - quad[0].x) * (quad[3].y - quad[0].y)) / (sourceWidth * sourceHeight),
        detectionScore: 0,
        source: 'fallback',
      },
    ];
    debug.push('FALLBACK=centred crop (no card boundary found)');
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
