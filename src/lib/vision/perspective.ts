import type { Point, Quad, RgbaImage } from './imageData';
import { makeRgbaImage } from './imageData';

/** Solve an 8x8 linear system with Gaussian elimination (partial pivoting). */
function solve8(A: number[][], b: number[]): number[] | null {
  const n = 8;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(M[row][col]) > Math.abs(M[pivot][col])) pivot = row;
    }
    if (Math.abs(M[pivot][col]) < 1e-12) return null;
    [M[col], M[pivot]] = [M[pivot], M[col]];
    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = M[row][col] / M[col][col];
      for (let k = col; k <= n; k++) M[row][k] -= factor * M[col][k];
    }
  }
  return M.map((row, i) => row[n] / (M[i][i] || 1));
}

/**
 * Compute the homography H mapping destination (straightened) coordinates to
 * source (photo) coordinates: [x', y', w'] = H * [x, y, 1].
 */
export function homographyFromDstToSrc(src: Quad, outWidth: number, outHeight: number): number[] | null {
  const dst: Point[] = [
    { x: 0, y: 0 },
    { x: outWidth - 1, y: 0 },
    { x: outWidth - 1, y: outHeight - 1 },
    { x: 0, y: outHeight - 1 },
  ];
  const srcPts = [src.topLeft, src.topRight, src.bottomRight, src.bottomLeft];
  const A: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = srcPts[i];
    const { x: X, y: Y } = dst[i];
    A.push([X, Y, 1, 0, 0, 0, -X * x, -Y * x]);
    b.push(x);
    A.push([0, 0, 0, X, Y, 1, -X * y, -Y * y]);
    b.push(y);
  }
  const h = solve8(A, b);
  if (!h) return null;
  return [...h, 1];
}

export function applyHomography(H: number[], x: number, y: number): Point {
  const w = H[6] * x + H[7] * y + H[8];
  return {
    x: (H[0] * x + H[1] * y + H[2]) / w,
    y: (H[3] * x + H[4] * y + H[5]) / w,
  };
}

/**
 * Bilinear sample of a source coordinate; returns null when outside the image.
 */
export function sampleBilinear(img: RgbaImage, x: number, y: number, out: Uint8ClampedArray): boolean {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  if (x0 < 0 || y0 < 0 || x0 + 1 >= img.width || y0 + 1 >= img.height) return false;
  const fx = x - x0;
  const fy = y - y0;
  const w00 = (1 - fx) * (1 - fy);
  const w10 = fx * (1 - fy);
  const w01 = (1 - fx) * fy;
  const w11 = fx * fy;
  for (let c = 0; c < 4; c++) {
    const i00 = (y0 * img.width + x0) * 4 + c;
    const i10 = i00 + 4;
    const i01 = i00 + img.width * 4;
    const i11 = i01 + 4;
    out[c] =
      w00 * img.data[i00] +
      w10 * img.data[i10] +
      w01 * img.data[i01] +
      w11 * img.data[i11];
  }
  return true;
}

/**
 * Warp the quad region of `src` into a straightened W x H image.
 * Output aspect follows the physical quad side lengths (long side = 1000 px)
 * so later measurements keep as much resolution as possible.
 */
export function warpQuad(src: RgbaImage, quad: Quad, outWidth: number, outHeight: number): RgbaImage | null {
  const H = homographyFromDstToSrc(quad, outWidth, outHeight);
  if (!H) return null;
  const out = makeRgbaImage(outWidth, outHeight);
  const px: Uint8ClampedArray = new Uint8ClampedArray(4);
  for (let y = 0; y < outHeight; y++) {
    for (let x = 0; x < outWidth; x++) {
      const s = applyHomography(H, x, y);
      if (sampleBilinear(src, s.x, s.y, px)) {
        const o = (y * outWidth + x) * 4;
        out.data[o] = px[0];
        out.data[o + 1] = px[1];
        out.data[o + 2] = px[2];
        out.data[o + 3] = 255;
      }
    }
  }
  return out;
}

/** Longest side of the quad in pixels determines the warp resolution. */
export function warpOutputSize(quad: Quad): { width: number; height: number } {
  const dist = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
  const top = dist(quad.topLeft, quad.topRight);
  const bottom = dist(quad.bottomLeft, quad.bottomRight);
  const left = dist(quad.topLeft, quad.bottomLeft);
  const right = dist(quad.topRight, quad.bottomRight);
  const w = Math.round(Math.max(top, bottom));
  const h = Math.round(Math.max(left, right));
  const scale = 1000 / Math.max(w, h);
  return {
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale)),
  };
}
