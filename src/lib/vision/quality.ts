import type { Quad, RgbaImage } from './imageData';

export interface QualityCheck {
  id: string;
  level: 'error' | 'warning' | 'info';
  message: string;
}

export interface QualityReport {
  checks: QualityCheck[];
  sharpness: number;
  brightness: number;
  contrast: number;
  glareFraction: number;
}

export interface QualityContext {
  /** Longest side, in pixels, of the detected card region in the original photo. */
  cardLongSidePx: number;
  /** Perspective distortion estimate, 0 (flat) .. 1 (extreme). */
  distortion: number;
  /** Fraction of image border the card touches, 0..1. */
  borderTouchFraction: number;
}

const MIN_CARD_LONG_SIDE = 420;

/** Laplacian variance on luminance — the standard blur metric. */
export function laplacianVariance(img: RgbaImage): number {
  const { width, height } = img;
  if (width < 3 || height < 3) return 0;
  const values: number[] = [];
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const c = lum(img, x, y);
      const lap =
        4 * c - lum(img, x - 1, y) - lum(img, x + 1, y) - lum(img, x, y - 1) - lum(img, x, y + 1);
      values.push(lap);
    }
  }
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length;
  return variance;
}

function lum(img: RgbaImage, x: number, y: number): number {
  const i = (y * img.width + x) * 4;
  return 0.2126 * img.data[i] + 0.7152 * img.data[i + 1] + 0.0722 * img.data[i + 2];
}

/** Fraction of pixels that are blown-out highlights (glare candidates). */
export function glareFraction(img: RgbaImage): number {
  let glare = 0;
  let total = 0;
  for (let i = 0, p = 0; i < img.width * img.height; i++, p += 4) {
    const v = 0.2126 * img.data[p] + 0.7152 * img.data[p + 1] + 0.0722 * img.data[p + 2];
    if (v >= 250) glare++;
    total++;
  }
  return total === 0 ? 0 : glare / total;
}

export function brightnessAndContrast(img: RgbaImage): { brightness: number; contrast: number } {
  let sum = 0;
  let sumSq = 0;
  let n = 0;
  for (let i = 0, p = 0; i < img.width * img.height; i++, p += 4) {
    const v = 0.2126 * img.data[p] + 0.7152 * img.data[p + 1] + 0.0722 * img.data[p + 2];
    sum += v;
    sumSq += v * v;
    n++;
  }
  const brightness = sum / n;
  const contrast = Math.sqrt(Math.max(0, sumSq / n - brightness * brightness));
  return { brightness, contrast };
}

/** Perspective distortion: deviation of opposite-side length ratios from 1. */
export function perspectiveDistortion(quad: Quad): number {
  const dist = (a: { x: number; y: number }, b: { x: number; y: number }) =>
    Math.hypot(a.x - b.x, a.y - b.y);
  const top = dist(quad.topLeft, quad.topRight);
  const bottom = dist(quad.bottomLeft, quad.bottomRight);
  const left = dist(quad.topLeft, quad.bottomLeft);
  const right = dist(quad.topRight, quad.bottomRight);
  const horiz = Math.min(top, bottom) / Math.max(top, bottom);
  const vert = Math.min(left, right) / Math.max(left, right);
  return 1 - Math.min(horiz, vert);
}

export function runQualityChecks(
  warped: RgbaImage,
  ctx: QualityContext
): QualityReport {
  const checks: QualityCheck[] = [];
  const sharpness = laplacianVariance(warped);
  const { brightness, contrast } = brightnessAndContrast(warped);
  const glare = glareFraction(warped);

  if (sharpness < 120) {
    checks.push({
      id: 'blur',
      level: 'error',
      message: 'The card is too blurry. Hold the camera steady and tap to focus before shooting.',
    });
  } else if (sharpness < 300) {
    checks.push({
      id: 'blur',
      level: 'warning',
      message: 'The photo is slightly soft. A sharper photo will give more reliable measurements.',
    });
  }

  if (brightness < 60) {
    checks.push({
      id: 'exposure',
      level: 'error',
      message: 'The photo is too dark. Shoot in a well-lit spot or add a light source.',
    });
  } else if (brightness > 225) {
    checks.push({
      id: 'exposure',
      level: 'error',
      message: 'The photo is overexposed. Reduce the lighting or lower the exposure.',
    });
  }

  if (glare > 0.02) {
    checks.push({
      id: 'glare',
      level: glare > 0.06 ? 'error' : 'warning',
      message: 'There is too much glare on the card. Tilt the card or move the light source away.',
    });
  }

  if (ctx.cardLongSidePx < MIN_CARD_LONG_SIDE) {
    checks.push({
      id: 'resolution',
      level: 'warning',
      message: `The card is only about ${Math.round(ctx.cardLongSidePx)} px in the photo. Move closer or use a higher-resolution camera for best results.`,
    });
  }

  if (ctx.distortion > 0.12) {
    checks.push({
      id: 'perspective',
      level: ctx.distortion > 0.25 ? 'error' : 'warning',
      message:
        'The card is photographed at a strong angle. Shoot from directly above the card for accurate centering.',
    });
  }

  if (ctx.borderTouchFraction >= 0.5) {
    checks.push({
      id: 'framing',
      level: 'error',
      message: 'The card is too close to the edge of the image. Leave a margin of background around it.',
    });
  }

  if (contrast < 12) {
    checks.push({
      id: 'contrast',
      level: 'warning',
      message: 'The photo looks flat or washed out. Check the lighting is even across the card.',
    });
  }

  return { checks, sharpness, brightness, contrast, glareFraction: glare };
}
