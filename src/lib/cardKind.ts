import type { CardKind } from '@/types';

export interface CardColorFeatures {
  /** Pixels where blue clearly dominates over red and green. */
  blueFraction: number;
  /** Pixels where red/warm orange dominates. */
  warmFraction: number;
  /** Pixels with meaningful colour saturation. */
  vividFraction: number;
  /** Warm-orange fraction in the middle band (artwork area of a face). */
  middleWarmFraction: number;
  /** Blue fraction in the top band (card-back logo/blue field). */
  topBlueFraction: number;
  /** Warm-orange fraction in the bottom band (inverted card-back logo). */
  bottomWarmFraction: number;
}

/**
 * Classic Pokémon card backs have a blue top/bottom field with large orange
 * logos at both ends and a mostly blue/white swirl in the middle. Front cards
 * with blue artwork (Blastoise, blue Charizard GX) have warm colour through
 * the middle or no warm logo field. This stays conservative: when in doubt,
 * treat the crop as a face so a real card is never skipped as a card back.
 */
export function classifyCardColorFeatures(features: CardColorFeatures): CardKind {
  if (
    features.blueFraction >= 0.32 &&
    features.warmFraction >= 0.2 &&
    features.vividFraction >= 0.5 &&
    features.middleWarmFraction <= 0.18 &&
    features.topBlueFraction >= 0.38 &&
    features.bottomWarmFraction >= 0.25
  ) {
    return 'back';
  }
  return 'face';
}

function get2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D | null {
  return canvas.getContext('2d', { willReadFrequently: true });
}

function bandFeatures(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  yStart: number,
  yEnd: number,
  step: number
): { blue: number; warm: number; vivid: number; total: number } {
  let blue = 0;
  let warm = 0;
  let vivid = 0;
  let total = 0;
  const x0 = Math.floor(width * 0.1);
  const x1 = Math.ceil(width * 0.9);
  const y0 = Math.floor(height * yStart);
  const y1 = Math.floor(height * yEnd);
  for (let y = y0; y < y1; y += step) {
    for (let x = x0; x < x1; x += step) {
      const p = (y * width + x) * 4;
      const r = data[p];
      const g = data[p + 1];
      const b = data[p + 2];
      const mx = Math.max(r, g, b);
      const mn = Math.min(r, g, b);
      total++;
      if (b > r * 1.12 && b > g * 1.04 && mx > 45) blue++;
      if (r > b * 1.15 && r > g * 0.9 && r > 70) warm++;
      if (mx - mn > 45 && mx > 70) vivid++;
    }
  }
  return { blue, warm, vivid, total };
}

/** Sample the inner 80% of an upright crop and classify card back vs face. */
export function classifyCardKindFromCanvas(crop: HTMLCanvasElement): CardKind {
  const ctx = get2d(crop);
  if (!ctx || crop.width < 8 || crop.height < 8) return 'face';
  let data: Uint8ClampedArray;
  try {
    data = ctx.getImageData(0, 0, crop.width, crop.height).data;
  } catch {
    return 'face';
  }
  const step = Math.max(1, Math.floor(Math.max(crop.width, crop.height) / 160));
  const all = bandFeatures(data, crop.width, crop.height, 0.1, 0.9, step);
  if (all.total === 0) return 'face';
  const middle = bandFeatures(data, crop.width, crop.height, 0.35, 0.65, step);
  const top = bandFeatures(data, crop.width, crop.height, 0.1, 0.3, step);
  const bottom = bandFeatures(data, crop.width, crop.height, 0.7, 0.9, step);
  const ratio = (part: number, total: number) => (total > 0 ? part / total : 0);
  return classifyCardColorFeatures({
    blueFraction: ratio(all.blue, all.total),
    warmFraction: ratio(all.warm, all.total),
    vividFraction: ratio(all.vivid, all.total),
    middleWarmFraction: ratio(middle.warm, middle.total),
    topBlueFraction: ratio(top.blue, top.total),
    bottomWarmFraction: ratio(bottom.warm, bottom.total),
  });
}
