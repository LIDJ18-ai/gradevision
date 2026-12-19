/**
 * Synthetic test suite for the GradeVision vision engine.
 *
 * Generates card images with KNOWN geometry (card quad, border widths),
 * runs the real detection + centering pipeline, and asserts measured values
 * match ground truth within documented tolerance.
 *
 * These are SYNTHETIC results: they verify the geometry math, not real-world
 * photographic accuracy. Run: npx tsx src/lib/vision/__tests__/run.ts
 */
import * as path from 'path';
import * as fs from 'fs';
import { writeFileSync, mkdtempSync } from 'fs';
import * as os from 'os';
import { PNG } from 'pngjs';
import { detectCardQuad, orderQuad } from '../detectCard';
import { warpQuad, warpOutputSize } from '../perspective';
import { measureCentering } from '../centering';
import { makeRgbaImage, type RgbaImage, type Point, type Quad } from '../imageData';
import { laplacianVariance, glareFraction } from '../quality';

// ---------- synthetic image generation ----------

interface SyntheticSpec {
  imageW: number;
  imageH: number;
  bg: [number, number, number];
  card: [number, number, number];
  border: [number, number, number];
  art: [number, number, number];
  /** physical card size in px before transform */
  cardW: number;
  cardH: number;
  /** border thickness as fraction of card dims */
  borderLeftFrac: number;
  borderRightFrac: number;
  borderTopFrac: number;
  borderBottomFrac: number;
  /** shift inner artwork box (perspective of the INNER frame not simulated) */
  rotDeg?: number;
  /** trapezoid distortion: top corners pushed outward by this many px */
  perspTopShift?: number;
  blurSigma?: number;
  glareSpots?: { x: number; y: number; r: number }[];
  noise?: number;
  secondCard?: boolean;
}

function fillRect(img: RgbaImage, x0: number, y0: number, x1: number, y1: number, c: [number, number, number]) {
  for (let y = Math.max(0, Math.round(y0)); y < Math.min(img.height, Math.round(y1)); y++) {
    for (let x = Math.max(0, Math.round(x0)); x < Math.min(img.width, Math.round(x1)); x++) {
      const i = (y * img.width + x) * 4;
      img.data[i] = c[0];
      img.data[i + 1] = c[1];
      img.data[i + 2] = c[2];
      img.data[i + 3] = 255;
    }
  }
}

function drawPolygon(img: RgbaImage, pts: Point[], c: [number, number, number]) {
  // scanline fill of a convex quad
  const ys = pts.map((p) => p.y);
  const yMin = Math.max(0, Math.floor(Math.min(...ys)));
  const yMax = Math.min(img.height - 1, Math.ceil(Math.max(...ys)));
  for (let y = yMin; y <= yMax; y++) {
    const xs: number[] = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      if (a.y === b.y) continue;
      const t = (y - a.y) / (b.y - a.y);
      if (t >= 0 && t < 1) xs.push(a.x + t * (b.x - a.x));
    }
    xs.sort((m, n) => m - n);
    if (xs.length >= 2) fillRect(img, xs[0], y, xs[xs.length - 1], y + 1, c);
  }
}

function rotatePt(p: Point, c: Point, deg: number): Point {
  const r = (deg * Math.PI) / 180;
  const dx = p.x - c.x;
  const dy = p.y - c.y;
  return {
    x: c.x + dx * Math.cos(r) - dy * Math.sin(r),
    y: c.y + dx * Math.sin(r) + dy * Math.cos(r),
  };
}

function buildSynthetic(spec: SyntheticSpec): { img: RgbaImage; groundQuad: Quad; borders: { left: number; right: number; top: number; bottom: number } } {  const img = makeRgbaImage(spec.imageW, spec.imageH);
  fillRect(img, 0, 0, spec.imageW, spec.imageH, spec.bg);

  const cx = spec.imageW / 2;
  const cy = spec.imageH / 2;
  const hw = spec.cardW / 2;
  const hh = spec.cardH / 2;

  let corners: Point[] = [
    { x: cx - hw, y: cy - hh },
    { x: cx + hw, y: cy - hh },
    { x: cx + hw, y: cy + hh },
    { x: cx - hw, y: cy + hh },
  ];
  const rot = spec.rotDeg ?? 0;
  const perspShift = spec.perspTopShift ?? 0;
  // slight perspective: shift top edge corners
  corners = corners.map((p, i) => {
    const shifted = i < 2 ? { x: p.x + (i === 0 ? -perspShift : perspShift), y: p.y } : p;
    return rotatePt(shifted, { x: cx, y: cy }, rot);
  });

  if (spec.secondCard) {
    drawPolygon(img, [
      { x: 10, y: 10 },
      { x: 120, y: 12 },
      { x: 118, y: 190 },
      { x: 8, y: 188 },
    ], spec.card);
  }

  drawPolygon(img, corners, spec.card);

  // inner artwork box: border fractions of card dims
  const bl = spec.borderLeftFrac * spec.cardW;
  const br = spec.borderRightFrac * spec.cardW;
  const bt = spec.borderTopFrac * spec.cardH;
  const bb = spec.borderBottomFrac * spec.cardH;
  const inner: Point[] = [
    { x: corners[0].x + (bl / spec.cardW) * (corners[1].x - corners[0].x) + (bl / spec.cardW) * ((corners[3].x - corners[0].x) * 0), y: corners[0].y },
  ];
  // Bilinear interpolation of the inner box within the (possibly rotated) quad.
  const u0 = spec.borderLeftFrac;
  const u1 = 1 - spec.borderRightFrac;
  const v0 = spec.borderTopFrac;
  const v1 = 1 - spec.borderBottomFrac;
  const bilinear = (u: number, v: number): Point => {
    const top = { x: corners[0].x + u * (corners[1].x - corners[0].x), y: corners[0].y + u * (corners[1].y - corners[0].y) };
    const bot = { x: corners[3].x + u * (corners[2].x - corners[3].x), y: corners[3].y + u * (corners[2].y - corners[3].y) };
    return { x: top.x + v * (bot.x - top.x), y: top.y + v * (bot.y - top.y) };
  };
  inner.length = 0;
  inner.push(bilinear(u0, v0), bilinear(u1, v0), bilinear(u1, v1), bilinear(u0, v1));
  // border band
  drawPolygon(img, corners, spec.border);
  drawPolygon(img, inner, spec.art);

  if (spec.glareSpots) {
    for (const g of spec.glareSpots) {
      for (let y = Math.max(0, g.y - g.r); y < Math.min(spec.imageH, g.y + g.r); y++) {
        for (let x = Math.max(0, g.x - g.r); x < Math.min(spec.imageW, g.x + g.r); x++) {
          if ((x - g.x) ** 2 + (y - g.y) ** 2 <= g.r * g.r) {
            const i = (y * spec.imageW + x) * 4;
            img.data[i] = 255; img.data[i + 1] = 255; img.data[i + 2] = 255;
          }
        }
      }
    }
  }

  if (spec.noise) {
    for (let i = 0; i < img.data.length; i += 4) {
      const n = (Math.random() - 0.5) * spec.noise;
      img.data[i] = Math.max(0, Math.min(255, img.data[i] + n));
      img.data[i + 1] = Math.max(0, Math.min(255, img.data[i + 1] + n));
      img.data[i + 2] = Math.max(0, Math.min(255, img.data[i + 2] + n));
    }
  }

  const groundQuad = orderQuad([corners[0], corners[1], corners[2], corners[3]])!;
  return {
    img,
    groundQuad,
    borders: {
      left: spec.borderLeftFrac,
      right: spec.borderRightFrac,
      top: spec.borderTopFrac,
      bottom: spec.borderBottomFrac,
    },
  };
}

// ---------- helpers ----------

let failures = 0;
let passes = 0;

function check(name: string, cond: boolean, detail?: string) {
  if (cond) {
    passes++;
    console.log(`  PASS  ${name}`);
  } else {
    failures++;
    console.error(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function approx(a: number | null, b: number, tol: number): boolean {
  return a !== null && Math.abs(a - b) <= tol;
}

function groundTruthPcts(b: { left: number; right: number; top: number; bottom: number }) {
  const hTot = b.left + b.right;
  const vTot = b.top + b.bottom;
  return {
    leftPct: (b.left / hTot) * 100,
    rightPct: (b.right / hTot) * 100,
    topPct: (b.top / vTot) * 100,
    bottomPct: (b.bottom / vTot) * 100,
  };
}

// ---------- tests ----------

const BASE: SyntheticSpec = {
  imageW: 1200,
  imageH: 900,
  bg: [30, 34, 40],
  card: [245, 245, 242],
  border: [235, 235, 230],
  art: [40, 90, 160],
  cardW: 640,
  cardH: 896,
  borderLeftFrac: 0.06,
  borderRightFrac: 0.08,
  borderTopFrac: 0.05,
  borderBottomFrac: 0.07,
};

function test(name: string, fn: () => void) {
  console.log(`\n${name}`);
  fn();
}

test('1. Straight card, plain background — centering measured accurately', () => {
  const { img, borders } = buildSynthetic(BASE);
  const det = detectCardQuad(img, {});
  check('card detected', det.quad !== null && !det.failure, JSON.stringify(det.failure));
  if (!det.quad) return;
  const size = warpOutputSize(det.quad);
  const warped = warpQuad(img, det.quad, size.width, size.height)!;
  const m = measureCentering(warped);
  check('status measured', m.status === 'measured', m.reason);
  if (m.status !== 'measured') return;
  const gt = groundTruthPcts(borders);
  check('left border %', approx(m.leftPct, gt.leftPct, 3), `measured ${m.leftPct} vs ${gt.leftPct}`);
  check('right border %', approx(m.rightPct, gt.rightPct, 3), `measured ${m.rightPct} vs ${gt.rightPct}`);
  check('top border %', approx(m.topPct, gt.topPct, 3), `measured ${m.topPct} vs ${gt.topPct}`);
  check('bottom border %', approx(m.bottomPct, gt.bottomPct, 3), `measured ${m.bottomPct} vs ${gt.bottomPct}`);
  check('confidence high', m.confidence > 0.7, `conf ${m.confidence}`);
});

test('2. Rotated card (12deg) — measurement still accurate', () => {
  const { img, borders } = buildSynthetic({ ...BASE, rotDeg: 12 });
  const det = detectCardQuad(img, {});
  check('card detected', det.quad !== null && !det.failure, JSON.stringify(det.failure));
  if (!det.quad) return;
  const size = warpOutputSize(det.quad);
  const warped = warpQuad(img, det.quad, size.width, size.height)!;
  const m = measureCentering(warped);
  check('status measured', m.status === 'measured', m.reason);
  if (m.status !== 'measured') return;
  const gt = groundTruthPcts(borders);
  check('left border %', approx(m.leftPct, gt.leftPct, 3.5), `measured ${m.leftPct} vs ${gt.leftPct}`);
  check('top border %', approx(m.topPct, gt.topPct, 3.5), `measured ${m.topPct} vs ${gt.topPct}`);
});

test('3. Perspective distortion (trapezoid) — corners found, measurement within tolerance', () => {
  const { img, borders } = buildSynthetic({ ...BASE, perspTopShift: 40 });
  const det = detectCardQuad(img, {});
  check('card detected', det.quad !== null && !det.failure, JSON.stringify(det.failure));
  if (!det.quad) return;
  const size = warpOutputSize(det.quad);
  const warped = warpQuad(img, det.quad, size.width, size.height)!;
  const m = measureCentering(warped);
  check('status measured', m.status === 'measured', m.reason);
  if (m.status !== 'measured') return;
  const gt = groundTruthPcts(borders);
  check('left border % within tol', approx(m.leftPct, gt.leftPct, 4), `measured ${m.leftPct} vs ${gt.leftPct}`);
  check('bottom border % within tol', approx(m.bottomPct, gt.bottomPct, 4), `measured ${m.bottomPct} vs ${gt.bottomPct}`);
});

test('4. Different backgrounds (light wood, mid-gray) — detection robust', () => {
  for (const bg of [[210, 180, 140], [128, 128, 128]] as [number, number, number][]) {
    const { img } = buildSynthetic({ ...BASE, bg });
    const det = detectCardQuad(img, {});
    check(`bg rgb(${bg.join(',')}) detected`, det.quad !== null && !det.failure, JSON.stringify(det.failure));
  }
});

test('5. Uneven lighting (gradient + noise) — still detects', () => {
  const { img } = buildSynthetic({ ...BASE, noise: 10 });
  // add horizontal gradient
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const i = (y * img.width + x) * 4;
      const g = (x / img.width) * 26;
      img.data[i] = Math.max(0, img.data[i] - g);
      img.data[i + 1] = Math.max(0, img.data[i + 1] - g);
      img.data[i + 2] = Math.max(0, img.data[i + 2] - g);
    }
  }
  const det = detectCardQuad(img, {});
  check('detected under gradient+noise', det.quad !== null && !det.failure, JSON.stringify(det.failure));
});

test('6. Blurry card — blur check flags error', () => {
  const { img } = buildSynthetic({ ...BASE });
  const blurred = boxBlur(img, 6);
  const sharp = laplacianVariance(blurred);
  check('blur detected by metric', sharp < 120, `variance ${sharp}`);
});

test('7. Cropped card (partially out of frame) — rejected with reason', () => {
  const spec: SyntheticSpec = { ...BASE, cardW: 900, cardH: 1200, imageH: 900 };
  const { img } = buildSynthetic(spec);
  const det = detectCardQuad(img, {});
  check(
    'rejected as out of frame or low quality',
    det.failure !== undefined,
    JSON.stringify(det.failure)
  );
});

test('8. Two card-shaped objects — flagged as multiple cards', () => {
  const { img } = buildSynthetic({ ...BASE, secondCard: true });
  const det = detectCardQuad(img, {});
  check(
    'multiple-card flag raised',
    det.failure?.reason === 'multiple_cards',
    JSON.stringify(det.failure)
  );
});

test('9. Glare — glare fraction metric responds', () => {
  const clean = buildSynthetic(BASE);
  const glary = buildSynthetic({ ...BASE, glareSpots: [{ x: 600, y: 450, r: 120 }] });
  const fClean = glareFraction(clean.img);
  const fGlary = glareFraction(glary.img);
  check('glare metric increases', fGlary > fClean * 3, `clean ${fClean}, glary ${fGlary}`);
});

test('10. Borderless card — centering reports not_measurable (no invention)', () => {
  // artwork same color as border -> no inner edge to find
  const { img } = buildSynthetic({ ...BASE, border: [235, 235, 230], art: [235, 235, 230] });
  const det = detectCardQuad(img, {});
  check('card itself detected', det.quad !== null, JSON.stringify(det.failure));
  if (!det.quad) return;
  const size = warpOutputSize(det.quad);
  const warped = warpQuad(img, det.quad, size.width, size.height)!;
  const m = measureCentering(warped);
  check(
    'not_measurable instead of a number',
    m.status === 'not_measurable' && m.leftPct === null,
    JSON.stringify({ status: m.status, left: m.leftPct })
  );
});

test('11. Detect when card fills <8% of frame — rejected as too small', () => {
  const { img } = buildSynthetic({ ...BASE, cardW: 120, cardH: 168 });
  const det = detectCardQuad(img, {});
  check('rejected (no/too small component)', det.quad === null || det.failure !== undefined, JSON.stringify(det.failure));
});

// ---------- utils ----------

function boxBlur(img: RgbaImage, radius: number): RgbaImage {
  const out = makeRgbaImage(img.width, img.height);
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      let r = 0, g = 0, b = 0, n = 0;
      for (let dy = -radius; dy <= radius; dy += 2) {
        for (let dx = -radius; dx <= radius; dx += 2) {
          const sy = y + dy;
          const sx = x + dx;
          if (sy < 0 || sx < 0 || sy >= img.height || sx >= img.width) continue;
          const i = (sy * img.width + sx) * 4;
          r += img.data[i]; g += img.data[i + 1]; b += img.data[i + 2]; n++;
        }
      }
      const o = (y * img.width + x) * 4;
      out.data[o] = r / n; out.data[o + 1] = g / n; out.data[o + 2] = b / n; out.data[o + 3] = 255;
    }
  }
  return out;
}

// ---------- summary ----------

console.log(`\n========== SYNTHETIC TEST SUMMARY ==========`);
console.log(`passed: ${passes}   failed: ${failures}`);
console.log(`NOTE: These results are for SYNTHETIC images with known geometry.`);
console.log(`They do NOT establish real-world photographic accuracy.`);
process.exit(failures > 0 ? 1 : 0);
