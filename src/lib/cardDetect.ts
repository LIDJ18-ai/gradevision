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
      if (quadFill > 0.2 && quadFill < 1.4) comp.shape.fillRatio = quadFill;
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
    lines.push({ theta, rho, cos, sin, tMin, tMax, votes: bestVotes, span });
  }
  return lines;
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

function dedupeDetected(cards: DetectedCard[]): DetectedCard[] {
  const sorted = [...cards].sort((a, b) => b.detectionScore - a.detectionScore);
  const kept: DetectedCard[] = [];
  for (const card of sorted) {
    const duplicate = kept.some((other) => {
      const dx = card.center.x - other.center.x;
      const dy = card.center.y - other.center.y;
      const distance = Math.hypot(dx, dy);
      const minSize = Math.min(card.widthPx, card.heightPx, other.widthPx, other.heightPx);
      if (distance > minSize * 0.6) return false;
      const ix = Math.max(0, Math.min(card.box.x + card.box.width, other.box.x + other.box.width) - Math.max(card.box.x, other.box.x));
      const iy = Math.max(0, Math.min(card.box.y + card.box.height, other.box.y + other.box.height) - Math.max(card.box.y, other.box.y));
      const inter = ix * iy;
      const union = card.box.width * card.box.height + other.box.width * other.box.height - inter;
      return union > 0 && inter / union > 0.45;
    });
    if (!duplicate) kept.push(card);
  }
  return kept;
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
    comp.area > total * 0.02 && comp.area < total * 0.96 && (!comp.shape.valid || comp.shape.fillRatio < 0.9);
  const compoundBlobs = foregroundComponents.filter(isCompound);
  const plainForeground = validForeground.filter((comp) => !isCompound(comp));
  debug.push(`WORK=${w}x${h}`);
  debug.push(`BACKGROUND=${((backgroundCount / total) * 100).toFixed(1)}%`);
  debug.push(`FOREGROUND_COMPONENTS=${foregroundComponents.length}`);
  debug.push(`FOREGROUND_VALID=${validForeground.length}`);
  debug.push(...foregroundComponents.slice(0, 24).map((comp, index) => `FG_${index}=area:${(comp.area / total * 100).toFixed(1)}%,aspect:${comp.shape.aspect.toFixed(2)},fill:${comp.shape.fillRatio.toFixed(2)},valid:${comp.shape.valid},reason:${comp.shape.reason || 'ok'},box:${comp.minX},${comp.minY}-${comp.maxX},${comp.maxY}`));

  const detected: DetectedCard[] = [];
  let method: CardDetectionResult['method'] = 'foreground';

  const addComponents = (components: Component[], kind: DetectedCard['source']) => {
    const valid = components.filter((comp) => comp.shape.valid);
    for (const comp of valid) {
      detected.push(toDetectedCard(comp, 0, 1 / scale, sourceWidth, sourceHeight, kind));
    }
    return valid.length;
  };
  addComponents(plainForeground, 'foreground');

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

  let cards = dedupeDetected(detected);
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
  const limited = cards.slice(0, maxCards);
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
