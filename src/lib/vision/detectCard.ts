import type { Point, Quad, RgbaImage } from './imageData';

export interface DetectOptions {
  /** 0..1, minimum area fraction of the image the card must occupy. */
  minAreaFraction?: number;
  /** Luminance delta from the background for a pixel to count as "card". */
  threshold?: number;
}

export interface DetectionFailure {
  reason:
    | 'low_contrast'
    | 'no_component'
    | 'partially_out_of_frame'
    | 'multiple_cards'
    | 'not_quadrilateral'
    | 'too_small';
  detail: string;
}

export interface DetectionResult {
  quad: Quad | null;
  confidence: number;
  failure?: DetectionFailure;
}

interface ComponentStats {
  pixels: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  touchesBorder: boolean;
}

function backgroundLevel(lum: Uint8Array, width: number, height: number): number {
  // Median of the 2-pixel frame band around the image.
  const band: number[] = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (x < 2 || x >= width - 2 || y < 2 || y >= height - 2) band.push(lum[y * width + x]);
    }
  }
  band.sort((a, b) => a - b);
  return band[Math.floor(band.length / 2)] ?? 128;
}

function binarize(img: RgbaImage, threshold: number): Uint8Array {
  const width = img.width;
  const height = img.height;
  const lum = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < lum.length; i++, p += 4) {
    lum[i] = (0.2126 * img.data[p] + 0.7152 * img.data[p + 1] + 0.0722 * img.data[p + 2]) | 0;
  }
  const bg = backgroundLevel(lum, width, height);
  const mask = new Uint8Array(width * height);
  for (let i = 0; i < lum.length; i++) {
    mask[i] = Math.abs(lum[i] - bg) >= threshold ? 1 : 0;
  }
  return mask;
}

function labelLargestComponent(
  mask: Uint8Array,
  width: number,
  height: number
): { stats: ComponentStats | null; labels: Int32Array; secondLargest: number } {
  const labels = new Int32Array(mask.length);
  let nextLabel = 0;
  let best: ComponentStats | null = null;
  let bestSize = 0;
  let secondSize = 0;
  const stack = new Int32Array(mask.length);

  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || labels[start]) continue;
    nextLabel++;
    let sp = 0;
    stack[sp++] = start;
    labels[start] = nextLabel;
    const stats: ComponentStats = {
      pixels: 0,
      minX: width,
      maxX: -1,
      minY: height,
      maxY: -1,
      touchesBorder: false,
    };
    while (sp > 0) {
      const idx = stack[--sp];
      const x = idx % width;
      const y = (idx / width) | 0;
      stats.pixels++;
      if (x < stats.minX) stats.minX = x;
      if (x > stats.maxX) stats.maxX = x;
      if (y < stats.minY) stats.minY = y;
      if (y > stats.maxY) stats.maxY = y;
      if (x === 0 || x === width - 1 || y === 0 || y === height - 1) stats.touchesBorder = true;
      // 4-neighbour flood fill
      if (x > 0 && mask[idx - 1] && !labels[idx - 1]) { labels[idx - 1] = nextLabel; stack[sp++] = idx - 1; }
      if (x < width - 1 && mask[idx + 1] && !labels[idx + 1]) { labels[idx + 1] = nextLabel; stack[sp++] = idx + 1; }
      if (y > 0 && mask[idx - width] && !labels[idx - width]) { labels[idx - width] = nextLabel; stack[sp++] = idx - width; }
      if (y < height - 1 && mask[idx + width] && !labels[idx + width]) { labels[idx + width] = nextLabel; stack[sp++] = idx + width; }
    }
    if (stats.pixels > bestSize) {
      secondSize = bestSize;
      bestSize = stats.pixels;
      best = stats;
    } else if (stats.pixels > secondSize) {
      secondSize = stats.pixels;
    }
  }
  return { stats: best, labels, secondLargest: secondSize };
}

function polygonArea(points: Point[]): number {
  let area = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    area += a.x * b.y - b.x * a.y;
  }
  return Math.abs(area) / 2;
}

/**
 * Corner extraction via diagonal extrema: min/max of x+y and y−x over the
 * component give the TL, BR, TR and BL corners even for axis-aligned shapes,
 * where leftmost/topmost etc. would degenerate to shared pixels.
 */
function diagonalExtremes(
  labels: Int32Array,
  width: number,
  height: number,
  label: number
): { tl: Point; tr: Point; br: Point; bl: Point } {
  let tl: Point = { x: -1, y: -1 };
  let br: Point = { x: -1, y: -1 };
  let tr: Point = { x: -1, y: -1 };
  let bl: Point = { x: -1, y: -1 };
  let minSum = Infinity, maxSum = -Infinity, minDiff = Infinity, maxDiff = -Infinity;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (labels[y * width + x] !== label) continue;
      const sum = x + y;
      const diff = y - x;
      if (sum < minSum) { minSum = sum; tl = { x, y }; }
      if (sum > maxSum) { maxSum = sum; br = { x, y }; }
      if (diff < minDiff) { minDiff = diff; tr = { x, y }; }
      if (diff > maxDiff) { maxDiff = diff; bl = { x, y }; }
    }
  }
  return { tl, tr, br, bl };
}

/** Reorder 4 points into a consistent TL, TR, BR, BL quad. */
export function orderQuad(points: Point[]): Quad | null {
  if (points.length !== 4) return null;
  const seen = new Set(points.map((p) => `${p.x},${p.y}`));
  if (seen.size !== 4) return null;
  // TL has the smallest x+y, BR the largest; the two remaining are split by x
  // (TR is the right-most of the two).
  const sorted = [...points].sort((a, b) => a.x + a.y - (b.x + b.y));
  const tl = sorted[0];
  const br = sorted[3];
  const [m1, m2] = [sorted[1], sorted[2]].sort((a, b) => a.x - b.x);
  const bl = m1;
  const tr = m2;
  return { topLeft: tl, topRight: tr, bottomRight: br, bottomLeft: bl };
}

export function quadArea(quad: Quad): number {
  return polygonArea([quad.topLeft, quad.topRight, quad.bottomRight, quad.bottomLeft]);
}

function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function quadSideLengths(quad: Quad): [number, number, number, number] {
  return [
    distance(quad.topLeft, quad.topRight),
    distance(quad.topRight, quad.bottomRight),
    distance(quad.bottomRight, quad.bottomLeft),
    distance(quad.bottomLeft, quad.topLeft),
  ];
}

/**
 * Fit the best parallelogram through the extreme points and measure how much of
 * the component's filled area the quad explains. A clean rectangle explains ~1.0.
 */
function quadExplainsComponent(quad: Quad, componentArea: number): number {
  const quadAreaValue = quadArea(quad);
  if (componentArea <= 0 || quadAreaValue <= 0) return 0;
  const ratio = componentArea / quadAreaValue;
  // Component area can slightly exceed the quad (anti-aliased corners), clamp.
  if (ratio > 1.15) return 0;
  return ratio > 1 ? 1 : ratio;
}

export function detectCardQuad(
  img: RgbaImage,
  options: DetectOptions = {}
): DetectionResult {
  const threshold = options.threshold ?? 28;
  const minAreaFraction = options.minAreaFraction ?? 0.08;
  const width = img.width;
  const height = img.height;

  const mask = binarize(img, threshold);
  const { stats, labels, secondLargest } = labelLargestComponent(mask, width, height);

  const imageArea = width * height;
  if (!stats || stats.pixels < imageArea * minAreaFraction) {
    return {
      quad: null,
      confidence: 0,
      failure: {
        reason: 'no_component',
        detail:
          'We could not find a card-shaped object with enough contrast against the background. ' +
          'Try placing the card on a darker, plainer surface.',
      },
    };
  }

  // Reject images where the component touches all four edges: the card is very
  // likely cropped or the background matches the card.
  const borderTouches =
    (stats.minX === 0 ? 1 : 0) +
    (stats.minY === 0 ? 1 : 0) +
    (stats.maxX === width - 1 ? 1 : 0) +
    (stats.maxY === height - 1 ? 1 : 0);

  const { tl, tr, br, bl } = diagonalExtremes(
    labels,
    width,
    height,
    labelOf(labels, stats, width, height)
  );

  const candidateQuad = orderQuad([tl, tr, br, bl]);
  if (!candidateQuad) {
    return {
      quad: null,
      confidence: 0,
      failure: {
        reason: 'not_quadrilateral',
        detail: 'We cannot reliably identify all four card corners. Please retake the photo with the whole card visible.',
      },
    };
  }

  // Two corners coinciding on the same extreme pixel indicates a corner is cut
  // off or the object is not card-like.
  const distinctCorners = new Set(
    [candidateQuad.topLeft, candidateQuad.topRight, candidateQuad.bottomRight, candidateQuad.bottomLeft].map(
      (p) => `${p.x},${p.y}`
    )
  );
  const explanation = quadExplainsComponent(candidateQuad, stats.pixels);

  // Confidence blends: how rectangle-like the fill ratio is, side symmetry,
  // and whether multiple competing card-sized objects exist.
  const sides = quadSideLengths(candidateQuad);
  const sideSymmetry =
    1 - Math.min(1, (Math.max(...sides) - Math.min(...sides)) / Math.max(...sides));
  const dominance = secondLargest > 0 ? 1 - secondLargest / stats.pixels : 1;
  const fillScore = explanation;

  const confidence = Math.max(0, Math.min(1, 0.5 * fillScore + 0.3 * sideSymmetry + 0.2 * dominance));

  const failures: DetectionFailure[] = [];
  if (distinctCorners.size < 4 || borderTouches === 4) {
    failures.push({
      reason: 'partially_out_of_frame',
      detail:
        'The card appears to extend beyond the photo or is touching the edge of the frame. ' +
        'Move the camera so the whole card, with a little background around it, is visible.',
    });
  } else if (stats.touchesBorder && borderTouches >= 2) {
    failures.push({
      reason: 'partially_out_of_frame',
      detail:
        'The card is very close to the edge of the photo. Leave a visible margin of background around the card.',
    });
  }
  if (secondLargest > stats.pixels * 0.6) {
    failures.push({
      reason: 'multiple_cards',
      detail:
        'More than one card-like object was detected. Photograph a single card, or crop the photo to one card.',
    });
  }
  if (explanation < 0.75) {
    failures.push({
      reason: 'not_quadrilateral',
      detail:
        'The detected object is not a clean four-sided card shape. Ensure the card lies flat and nothing overlaps it.',
    });
  }

  if (failures.length > 0) {
    return { quad: candidateQuad, confidence, failure: failures[0] };
  }

  return { quad: candidateQuad, confidence };
}

function labelOf(
  labels: Int32Array,
  stats: ComponentStats,
  width: number,
  height: number
): number {
  // The largest component's label can be recovered from any pixel inside its bbox.
  const { minY, minX, maxY, maxX } = stats;
  const midY = Math.min(height - 1, ((minY + maxY) / 2) | 0);
  const midX = Math.min(width - 1, ((minX + maxX) / 2) | 0);
  return labels[midY * width + midX];
}
