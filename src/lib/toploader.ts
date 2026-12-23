/**
 * Toploader / sleeve helpers.
 *
 * The original photograph is never overwritten. When a plastic holder, glare
 * or low contrast makes the first pass difficult, a separate enhanced copy is
 * built for detection and OCR only. Text is still read by the normal OCR
 * safety gates; nothing is guessed from glare.
 */

export interface ToploaderLighting {
  brightness: number;
  contrast: number;
  glare: number;
  shadow: number;
  brightBorder: number;
  suspectedToploader: boolean;
  needsEnhanced: boolean;
  guidance: string[];
}

export interface EnhancedScanCopy {
  canvas: HTMLCanvasElement;
  /** original = enhanced * scale; corners on the enhanced copy are divided by scale. */
  scaleX: number;
  scaleY: number;
}

export interface DetectionLike {
  detectionScore?: number;
  areaFraction?: number;
  widthPx?: number;
  heightPx?: number;
}

/** Simple, actionable camera guidance from measured frame conditions. */
export function toploaderGuidance(input: {
  brightness?: number;
  contrast?: number;
  glare?: number;
  shadow?: number;
  brightBorder?: number;
  suspectedToploader?: boolean;
  sharpness?: number;
}): string[] {
  const messages: string[] = [];
  const glare = input.glare ?? 0;
  const brightness = input.brightness ?? 128;
  const contrast = input.contrast ?? 60;
  const shadow = input.shadow ?? 0;
  if ((input.suspectedToploader || (input.brightBorder ?? 0) > 0.2) && glare > 0.015) {
    messages.push('Glare on the plastic holder. Tilt the card or toploader slightly, or step away from direct light.');
  } else if (glare > 0.12) {
    messages.push('Strong glare. Tilt the card slightly or move away from direct light.');
  }
  if (brightness < 62) messages.push('The card is dark. Move to brighter, even light.');
  if (brightness > 205) messages.push('Too bright. Reduce direct light so the text is not washed out.');
  if (contrast < 26) messages.push('Low contrast. Hold the card flat and avoid a shadow across the title.');
  if (shadow > 0.35) messages.push('Heavy shadow on the card. Even out the light across the card.');
  if (input.sharpness != null && input.sharpness < 8) messages.push('Hold the phone steady for a sharper photo.');
  if (messages.length === 0 && input.suspectedToploader) {
    messages.push('Toploader detected. Keep the card straight inside the holder and fill most of the frame.');
  }
  return messages;
}

/** Score one detection for choosing between the original and enhanced pass. */
export function cardDetectionRank(card: DetectionLike): number {
  const score = typeof card.detectionScore === 'number' && Number.isFinite(card.detectionScore) ? card.detectionScore : 0;
  const area = typeof card.areaFraction === 'number' && Number.isFinite(card.areaFraction) ? card.areaFraction : 0;
  const width = card.widthPx ?? 0;
  const height = card.heightPx ?? 0;
  const aspect = width > 0 && height > 0 ? Math.min(width / height, height / width) : 0;
  // Pokémon cards are about 63 × 88 mm, so the shorter/longer ratio is ~0.716.
  const aspectScore = aspect > 0 ? 1 - Math.min(1, Math.abs(aspect - 0.716) / 0.36) : 0;
  const areaScore = area >= 0.03 && area <= 0.72 ? 1 : area > 0.72 ? Math.max(0.1, 1 - (area - 0.72) * 2) : 0.2;
  return score * 0.55 + aspectScore * 0.25 + areaScore * 0.2;
}

export function bestDetectionRank(cards: DetectionLike[]): number {
  if (cards.length === 0) return 0;
  return Math.max(...cards.map(cardDetectionRank));
}

/** Choose the enhanced pass only when it gives a clearly better card boundary. */
export function isEnhancedDetectionBetter(original: DetectionLike[], enhanced: DetectionLike[]): boolean {
  if (enhanced.length === 0) return false;
  if (original.length === 0) return true;
  return bestDetectionRank(enhanced) > bestDetectionRank(original) + 0.025;
}

export function detectionAspect(card: DetectionLike): number {
  const width = card.widthPx ?? 0;
  const height = card.heightPx ?? 0;
  if (width <= 0 || height <= 0) return 0;
  return Math.min(width / height, height / width);
}

/** Measure lighting on a small sample of the frame. Cheap enough for live guidance and every capture. */
export function assessToploaderLighting(source: HTMLCanvasElement | HTMLVideoElement): ToploaderLighting {
  const width = source instanceof HTMLVideoElement ? source.videoWidth : source.width;
  const height = source instanceof HTMLVideoElement ? source.videoHeight : source.height;
  if (!width || !height) {
    return {
      brightness: 128,
      contrast: 60,
      glare: 0,
      shadow: 0,
      brightBorder: 0,
      suspectedToploader: false,
      needsEnhanced: false,
      guidance: [],
    };
  }
  const sampleW = Math.min(200, Math.max(32, width));
  const sampleH = Math.min(200, Math.max(32, Math.round(sampleW * (height / width))));
  const canvas = document.createElement('canvas');
  canvas.width = sampleW;
  canvas.height = sampleH;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) {
    return {
      brightness: 128,
      contrast: 60,
      glare: 0,
      shadow: 0,
      brightBorder: 0,
      suspectedToploader: false,
      needsEnhanced: false,
      guidance: [],
    };
  }
  context.drawImage(source, 0, 0, sampleW, sampleH);
  let data: Uint8ClampedArray;
  try {
    data = context.getImageData(0, 0, sampleW, sampleH).data;
  } catch {
    return {
      brightness: 128,
      contrast: 60,
      glare: 0,
      shadow: 0,
      brightBorder: 0,
      suspectedToploader: false,
      needsEnhanced: false,
      guidance: [],
    };
  }
  const total = sampleW * sampleH;
  let sum = 0;
  let sumSq = 0;
  let glare = 0;
  let shadow = 0;
  let borderCount = 0;
  let borderBright = 0;
  for (let y = 0; y < sampleH; y += 1) {
    for (let x = 0; x < sampleW; x += 1) {
      const index = (y * sampleW + x) * 4;
      const r = data[index];
      const g = data[index + 1];
      const b = data[index + 2];
      const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      sum += luma;
      sumSq += luma * luma;
      if (luma >= 246) glare += 1;
      if (luma <= 38) shadow += 1;
      const inBorder = x < sampleW * 0.12 || x >= sampleW * 0.88 || y < sampleH * 0.12 || y >= sampleH * 0.88;
      if (inBorder) {
        borderCount += 1;
        const max = Math.max(r, g, b);
        const min = Math.min(r, g, b);
        const saturation = max === 0 ? 0 : (max - min) / max;
        // Clear plastic edges are bright and only lightly coloured.
        if (luma >= 212 && saturation < 0.28) borderBright += 1;
      }
    }
  }
  const brightness = sum / total;
  const variance = Math.max(0, sumSq / total - brightness * brightness);
  const contrast = Math.sqrt(variance);
  const glareFraction = glare / total;
  const shadowFraction = shadow / total;
  const brightBorder = borderCount > 0 ? borderBright / borderCount : 0;
  const suspectedToploader = brightBorder >= 0.34 && (glareFraction > 0.008 || brightBorder >= 0.58);
  const needsEnhanced =
    suspectedToploader || glareFraction > 0.08 || contrast < 28 || brightness < 66 || brightness > 202 || brightBorder >= 0.42;
  const guidance = toploaderGuidance({
    brightness,
    contrast,
    glare: glareFraction,
    shadow: shadowFraction,
    brightBorder,
    suspectedToploader,
  });
  return {
    brightness: Math.round(brightness * 10) / 10,
    contrast: Math.round(contrast * 10) / 10,
    glare: Math.round(glareFraction * 10000) / 10000,
    shadow: Math.round(shadowFraction * 10000) / 10000,
    brightBorder: Math.round(brightBorder * 10000) / 10000,
    suspectedToploader,
    needsEnhanced,
    guidance,
  };
}

/**
 * Build a separate enhanced copy of the photograph.
 * - Local contrast lifts title and collector-number strokes.
 * - Highlight rolloff reduces harsh specular glare without inventing content.
 * - A mild unsharp pass sharpens edges.
 * Dimensions may be scaled down for very large photos; the returned scale maps
 * coordinates back to the original photograph.
 */
export function buildEnhancedScanCopy(source: HTMLCanvasElement, maxSide: number = 2000): EnhancedScanCopy {
  const sourceW = Math.max(1, source.width);
  const sourceH = Math.max(1, source.height);
  const downscale = Math.max(sourceW, sourceH) > maxSide ? maxSide / Math.max(sourceW, sourceH) : 1;
  const width = Math.max(1, Math.round(sourceW * downscale));
  const height = Math.max(1, Math.round(sourceH * downscale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) {
    return { canvas, scaleX: width / sourceW, scaleY: height / sourceH };
  }
  context.drawImage(source, 0, 0, width, height);
  let image: ImageData;
  try {
    image = context.getImageData(0, 0, width, height);
  } catch {
    return { canvas, scaleX: width / sourceW, scaleY: height / sourceH };
  }
  const data = image.data;
  const total = width * height;
  const luma = new Float32Array(total);
  let globalSum = 0;
  for (let i = 0; i < total; i += 1) {
    const index = i * 4;
    const y = 0.2126 * data[index] + 0.7152 * data[index + 1] + 0.0722 * data[index + 2];
    luma[i] = y;
    globalSum += y;
  }
  const globalMean = globalSum / total;
  // Integral image for a fast local mean (box blur).
  const stride = width + 1;
  const integral = new Float64Array(stride * (height + 1));
  for (let y = 0; y < height; y += 1) {
    let rowSum = 0;
    for (let x = 0; x < width; x += 1) {
      rowSum += luma[y * width + x];
      integral[(y + 1) * stride + (x + 1)] = integral[y * stride + (x + 1)] + rowSum;
    }
  }
  const radius = Math.max(6, Math.round(Math.min(width, height) * 0.03));
  const firstPass = new Float32Array(total);
  for (let y = 0; y < height; y += 1) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(height - 1, y + radius);
    for (let x = 0; x < width; x += 1) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(width - 1, x + radius);
      const count = (y1 - y0 + 1) * (x1 - x0 + 1);
      const boxSum =
        integral[(y1 + 1) * stride + (x1 + 1)] -
        integral[y0 * stride + (x1 + 1)] -
        integral[(y1 + 1) * stride + x0] +
        integral[y0 * stride + x0];
      const localMean = boxSum / count;
      const original = luma[y * width + x];
      // Local contrast plus a small global pull; highlight rolloff tames glare.
      let next = localMean + (original - localMean) * 1.42 + (original - globalMean) * 0.16;
      if (next > 232) next = 232 + (next - 232) * 0.55;
      if (next < 16) next = 16 - (16 - next) * 0.6;
      firstPass[y * width + x] = Math.max(0, Math.min(255, next));
    }
  }
  // Mild unsharp mask on the enhanced luminance, then colour ratio to keep hues.
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = y * width + x;
      let blur = 0;
      let samples = 0;
      for (let dy = -1; dy <= 1; dy += 1) {
        const yy = y + dy;
        if (yy < 0 || yy >= height) continue;
        for (let dx = -1; dx <= 1; dx += 1) {
          const xx = x + dx;
          if (xx < 0 || xx >= width) continue;
          blur += firstPass[yy * width + xx];
          samples += 1;
        }
      }
      blur /= Math.max(1, samples);
      const enhanced = Math.max(0, Math.min(255, firstPass[i] + (firstPass[i] - blur) * 0.45));
      const index = i * 4;
      const originalY = luma[i];
      const factor = originalY > 1 ? enhanced / originalY : 1;
      data[index] = Math.max(0, Math.min(255, Math.round(data[index] * factor)));
      data[index + 1] = Math.max(0, Math.min(255, Math.round(data[index + 1] * factor)));
      data[index + 2] = Math.max(0, Math.min(255, Math.round(data[index + 2] * factor)));
      data[index + 3] = 255;
    }
  }
  context.putImageData(image, 0, 0);
  return { canvas, scaleX: width / sourceW, scaleY: height / sourceH };
}
