import type { Point } from '@/lib/cardDetect';
import type { DetectedCard } from '@/lib/cardDetect';

export type CropRotation = 0 | 90 | 180 | 270;
export type ManualQuad = [Point, Point, Point, Point];

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** Build an ordered rectangle quad from two drag points, clamped to the photo. */
export function rectToQuad(
  start: Point,
  end: Point,
  width: number,
  height: number
): ManualQuad {
  const x1 = clamp(Math.min(start.x, end.x), 0, width);
  const x2 = clamp(Math.max(start.x, end.x), 0, width);
  const y1 = clamp(Math.min(start.y, end.y), 0, height);
  const y2 = clamp(Math.max(start.y, end.y), 0, height);
  return [
    { x: x1, y: y1 },
    { x: x2, y: y1 },
    { x: x2, y: y2 },
    { x: x1, y: y2 },
  ];
}

/** Order four arbitrary points clockwise: top-left, top-right, bottom-right, bottom-left. */
export function orderManualQuad(points: Point[]): ManualQuad | null {
  if (points.length !== 4) return null;
  const cx = points.reduce((sum, p) => sum + p.x, 0) / 4;
  const cy = points.reduce((sum, p) => sum + p.y, 0) / 4;
  const sorted = [...points].sort(
    (a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx)
  );
  let startIndex = 0;
  let bestTop = Infinity;
  for (let i = 0; i < 4; i++) {
    const p0 = sorted[i];
    const p1 = sorted[(i + 1) % 4];
    const top = (p0.y + p1.y) / 2;
    if (top < bestTop) {
      bestTop = top;
      startIndex = i;
    }
  }
  let ordered = [0, 1, 2, 3].map((offset) => sorted[(startIndex + offset) % 4]);
  if (ordered[0].x > ordered[1].x) ordered = [ordered[1], ordered[0], ordered[3], ordered[2]];
  return ordered as ManualQuad;
}

export function polygonArea(points: Point[]): number {
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2;
}

export function manualQuadIsValid(quad: Point[], imageWidth: number, imageHeight: number): boolean {
  if (quad.length !== 4) return false;
  const maxDim = Math.max(imageWidth, imageHeight);
  const sides = quad.map((point, i) => {
    const next = quad[(i + 1) % 4];
    return Math.hypot(next.x - point.x, next.y - point.y);
  });
  if (sides.some((side) => side < maxDim * 0.06)) return false;
  const area = polygonArea(quad);
  return area >= imageWidth * imageHeight * 0.01 && area <= imageWidth * imageHeight * 0.95;
}

/** Rotate an upright canvas by a multiple of 90 degrees clockwise. */
export function rotateCanvasBy(canvas: HTMLCanvasElement, rotation: CropRotation): HTMLCanvasElement {
  if (rotation === 0) return canvas;
  const out = document.createElement('canvas');
  const swap = rotation === 90 || rotation === 270;
  out.width = swap ? canvas.height : canvas.width;
  out.height = swap ? canvas.width : canvas.height;
  const ctx = out.getContext('2d');
  if (!ctx) return canvas;
  ctx.translate(out.width / 2, out.height / 2);
  ctx.rotate((rotation * Math.PI) / 180);
  ctx.drawImage(canvas, -canvas.width / 2, -canvas.height / 2);
  return out;
}

/** Convert a manual quad plus rotation into the normal detection record. */
export function manualCropToDetection(
  quad: ManualQuad,
  options: { id: string; rotation?: CropRotation; imageWidth: number; imageHeight: number; index?: number }
): DetectedCard {
  const [tl, tr, br, bl] = quad;
  const xs = quad.map((p) => p.x);
  const ys = quad.map((p) => p.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const widthPx = (Math.hypot(tr.x - tl.x, tr.y - tl.y) + Math.hypot(br.x - bl.x, br.y - bl.y)) / 2;
  const heightPx = (Math.hypot(bl.x - tl.x, bl.y - tl.y) + Math.hypot(br.x - tr.x, br.y - tr.y)) / 2;
  const imageArea = Math.max(1, options.imageWidth * options.imageHeight);
  return {
    id: options.id,
    index: options.index ?? 0,
    corners: quad,
    box: { x: minX, y: minY, width: maxX - minX, height: maxY - minY },
    center: { x: (minX + maxX) / 2, y: (minY + maxY) / 2 },
    angleDeg: Math.round((Math.atan2(bl.x - tl.x, bl.y - tl.y) * 180) / Math.PI * 10) / 10,
    widthPx,
    heightPx,
    aspect: widthPx / Math.max(1, heightPx),
    fillRatio: polygonArea(quad) / Math.max(1, widthPx * heightPx),
    areaFraction: polygonArea(quad) / imageArea,
    detectionScore: 1,
    source: 'manual',
    rotation: options.rotation ?? 0,
    partial: false,
  };
}
