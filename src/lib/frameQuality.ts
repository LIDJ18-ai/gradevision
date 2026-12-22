/**
 * Camera frame quality check for the continuous scanner.
 *
 * It measures three problems that make small printed card text unreadable:
 * blur (low Laplacian variance), poor exposure (too dark or washed out), and
 * glare (a large share of clipped white pixels). The scanner uses these values
 * to reject a bad frame and try another frame from the live stream.
 */
export interface FrameQuality {
  /** 0..1, higher is sharper. */
  sharpness: number;
  /** Mean luma 0..255. */
  brightness: number;
  /** 0..255 luma spread. */
  contrast: number;
  /** 0..1 fraction of clipped-white pixels. */
  glare: number;
  /** 0..1 overall frame score, higher is better. */
  score: number;
  usable: boolean;
  issues: string[];
}

function makeCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

// Reuse one small work canvas so the live camera loop does not allocate a new
// canvas and image buffer for every quality check.
let sampleCanvas: HTMLCanvasElement | null = null;

export function assessFrameQuality(source: HTMLCanvasElement | HTMLVideoElement, sourceWidth?: number, sourceHeight?: number): FrameQuality {
  const width = sourceWidth ?? (source instanceof HTMLVideoElement ? source.videoWidth : source.width);
  const height = sourceHeight ?? (source instanceof HTMLVideoElement ? source.videoHeight : source.height);
  if (!width || !height) {
    return {
      sharpness: 0,
      brightness: 0,
      contrast: 0,
      glare: 0,
      score: 0,
      usable: false,
      issues: ['No camera frame is available.'],
    };
  }
  const sampleW = Math.min(320, Math.max(160, width));
  const sampleH = Math.max(1, Math.round((sampleW * height) / width));
  if (!sampleCanvas) sampleCanvas = makeCanvas(sampleW, sampleH);
  if (sampleCanvas.width !== sampleW) sampleCanvas.width = sampleW;
  if (sampleCanvas.height !== sampleH) sampleCanvas.height = sampleH;
  const canvas = sampleCanvas;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    return { sharpness: 0, brightness: 0, contrast: 0, glare: 0, score: 0, usable: false, issues: ['Canvas is not available.'] };
  }
  ctx.drawImage(source, 0, 0, width, height, 0, 0, sampleW, sampleH);
  const { data } = ctx.getImageData(0, 0, sampleW, sampleH);
  const n = sampleW * sampleH;
  const luma = new Float32Array(n);
  let sum = 0;
  let clipped = 0;
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const value = 0.2126 * data[p] + 0.7152 * data[p + 1] + 0.0722 * data[p + 2];
    luma[i] = value;
    sum += value;
    if (value >= 250) clipped++;
  }
  const brightness = sum / n;
  let varianceSum = 0;
  for (let i = 0; i < n; i++) {
    const delta = luma[i] - brightness;
    varianceSum += delta * delta;
  }
  const contrast = Math.sqrt(varianceSum / n);
  let lapSum = 0;
  let lapCount = 0;
  for (let y = 1; y < sampleH - 1; y++) {
    for (let x = 1; x < sampleW - 1; x++) {
      const i = y * sampleW + x;
      const lap = 4 * luma[i] - luma[i - 1] - luma[i + 1] - luma[i - sampleW] - luma[i + sampleW];
      lapSum += lap * lap;
      lapCount++;
    }
  }
  const lapVariance = lapCount > 0 ? lapSum / lapCount : 0;
  // Scale calibrated on phone photos of cards: text edges give a Laplacian
  // variance well above 150; a soft/blurred frame usually stays below 70.
  const sharpness = Math.max(0, Math.min(1, lapVariance / 180));
  const glare = clipped / n;
  const issues: string[] = [];
  if (sharpness < 0.16) issues.push('The image is blurry or out of focus.');
  if (brightness < 38) issues.push('The image is too dark.');
  if (brightness > 232) issues.push('The image is overexposed.');
  if (contrast < 18) issues.push('The image has too little contrast.');
  if (glare > 0.38) issues.push('Glare or a bright reflection covers too much of the card.');
  const brightnessScore = 1 - Math.min(1, Math.abs(brightness - 145) / 115);
  const contrastScore = Math.min(1, contrast / 55);
  const glareScore = Math.max(0, 1 - glare / 0.45);
  const score = Math.max(
    0,
    Math.min(1, sharpness * 0.45 + brightnessScore * 0.2 + contrastScore * 0.2 + glareScore * 0.15)
  );
  return {
    sharpness,
    brightness,
    contrast,
    glare,
    score,
    usable: issues.length === 0,
    issues,
  };
}

/** Pick the best usable frame from a short burst, or the highest-scoring frame if none is perfect. */
export function pickBestFrame<T extends { quality: FrameQuality }>(frames: T[]): T | null {
  if (frames.length === 0) return null;
  const usable = frames.filter((frame) => frame.quality.usable);
  const pool = usable.length > 0 ? usable : frames;
  return [...pool].sort((a, b) => b.quality.score - a.quality.score)[0] ?? null;
}

/** Size of the small luma grid used to compare two camera frames. */
export const FRAME_SIGNATURE_SIZE = 32;
/** Mean luma difference (0..255) below which two frames are treated as the same view. */
export const FRAME_SAME_THRESHOLD = 6;

/**
 * Build a small grayscale signature of a camera frame. Two frames with nearly
 * the same signature show the same card in the same place, so the continuous
 * scanner can skip a repeated OCR run on an unchanged view.
 */
export function frameSignature(source: HTMLCanvasElement | HTMLVideoElement): Uint8Array {
  const width = source instanceof HTMLVideoElement ? source.videoWidth : source.width;
  const height = source instanceof HTMLVideoElement ? source.videoHeight : source.height;
  if (!width || !height) return new Uint8Array(FRAME_SIGNATURE_SIZE * FRAME_SIGNATURE_SIZE);
  const canvas = makeCanvas(FRAME_SIGNATURE_SIZE, FRAME_SIGNATURE_SIZE);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return new Uint8Array(FRAME_SIGNATURE_SIZE * FRAME_SIGNATURE_SIZE);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, width, height, 0, 0, FRAME_SIGNATURE_SIZE, FRAME_SIGNATURE_SIZE);
  const { data } = ctx.getImageData(0, 0, FRAME_SIGNATURE_SIZE, FRAME_SIGNATURE_SIZE);
  const out = new Uint8Array(FRAME_SIGNATURE_SIZE * FRAME_SIGNATURE_SIZE);
  for (let i = 0, p = 0; i < out.length; i++, p += 4) {
    out[i] = Math.round(0.2126 * data[p] + 0.7152 * data[p + 1] + 0.0722 * data[p + 2]);
  }
  return out;
}

/** Mean absolute luma difference between two frame signatures (0..255). */
export function frameSignatureDifference(a: Uint8Array, b: Uint8Array): number {
  if (a.length === 0 || a.length !== b.length) return 255;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

/** True when the new frame shows the same view as the previous processed frame. */
export function framesLookSame(
  a: Uint8Array,
  b: Uint8Array,
  threshold: number = FRAME_SAME_THRESHOLD
): boolean {
  return frameSignatureDifference(a, b) <= threshold;
}

/**
 * True when an in-flight OCR result belongs to an old camera frame. If the
 * live view changed while OCR was running, the result must be discarded so an
 * old card name or price never appears under a newly presented card. When a
 * signature is missing the caller keeps the captured-frame flow.
 */
export function isStaleCameraResult(
  capturedSignature: Uint8Array,
  liveSignature: Uint8Array,
  threshold = 12
): boolean {
  if (capturedSignature.length === 0 || liveSignature.length === 0) return false;
  return !framesLookSame(capturedSignature, liveSignature, threshold);
}
