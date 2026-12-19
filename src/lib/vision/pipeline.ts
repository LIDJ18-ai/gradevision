import type { RgbaImage } from './imageData';
import { downsample } from './imageData';
import { detectCardQuad } from './detectCard';
import { warpQuad, warpOutputSize } from './perspective';
import { runQualityChecks, perspectiveDistortion } from './quality';
import { measureCentering, type CenteringMeasurement } from './centering';

export interface ImageAnalysis {
  detection: {
    status: 'detected' | 'failed';
    confidence: number;
    failureReason?: string;
    /** Quad in the coordinate space of the image the user sees (downsampled original). */
    quad: {
      topLeft: { x: number; y: number };
      topRight: { x: number; y: number };
      bottomRight: { x: number; y: number };
      bottomLeft: { x: number; y: number };
    } | null;
    /** Scale factor from these coords back to the original uploaded pixels. */
    scaleToOriginal: number;
  };
  straightenedPreviewDataUrl: string | null;
  quality: {
    level: 'pass' | 'warning' | 'error';
    messages: { level: 'error' | 'warning' | 'info'; message: string }[];
    sharpness: number;
    brightness: number;
    glareFraction: number;
  };
  centering: CenteringMeasurement | null;
}

export type DrawFunction = (width: number, height: number) => ImageData | null;

/** Run detection + quality + centering on one uploaded image. */
export async function analyzeImage(
  drawToCanvas: DrawFunction,
  canvasCtx: CanvasRenderingContext2D
): Promise<ImageAnalysis> {
  const imageData = drawToCanvas(0, 0);
  if (!imageData) {
    throw new Error('Could not read image pixels.');
  }
  const original: RgbaImage = { width: imageData.width, height: imageData.height, data: imageData.data };

  // Detection runs on a downsampled copy for speed; quad coords are scaled back.
  const work = downsample(original, 640);
  const scale = original.width / work.width;
  const detectionRaw = detectCardQuad(work, {});

  if (!detectionRaw.quad) {
    return {
      detection: {
        status: 'failed',
        confidence: 0,
        failureReason: detectionRaw.failure?.detail ?? 'Card could not be detected.',
        quad: null,
        scaleToOriginal: scale,
      },
      straightenedPreviewDataUrl: null,
      quality: {
        level: 'error',
        messages: [
          {
            level: 'error' as const,
            message:
              detectionRaw.failure?.detail ??
              'We could not find the card in this photo. Please retake it with the whole card visible.',
          },
        ],
        sharpness: 0,
        brightness: 0,
        glareFraction: 0,
      },
      centering: null,
    };
  }

  // Scale quad back to original image coordinates.
  const q = detectionRaw.quad;
  const scaledQuad = {
    topLeft: { x: q.topLeft.x * scale, y: q.topLeft.y * scale },
    topRight: { x: q.topRight.x * scale, y: q.topRight.y * scale },
    bottomRight: { x: q.bottomRight.x * scale, y: q.bottomRight.y * scale },
    bottomLeft: { x: q.bottomLeft.x * scale, y: q.bottomLeft.y * scale },
  };

  const outSize = warpOutputSize(scaledQuad);
  const warped = warpQuad(original, scaledQuad, outSize.width, outSize.height);
  if (!warped) {
    return {
      detection: {
        status: 'failed',
        confidence: detectionRaw.confidence,
        failureReason: 'The card corners could not be mapped. Please retake the photo.',
        quad: scaledQuad,
        scaleToOriginal: scale,
      },
      straightenedPreviewDataUrl: null,
      quality: { level: 'error', messages: [{ level: 'error', message: 'Card corners could not be mapped.' }], sharpness: 0, brightness: 0, glareFraction: 0 },
      centering: null,
    };
  }

  const quality = runQualityChecks(warped, {
    cardLongSidePx: Math.max(outSize.width, outSize.height) * scale,
    distortion: perspectiveDistortion(scaledQuad),
    borderTouchFraction: borderTouchFraction(scaledQuad, original.width, original.height),
  });

  const centering = measureCentering(warped);

  // Render straightened preview via canvas.
  canvasCtx.canvas.width = outSize.width;
  canvasCtx.canvas.height = outSize.height;
  const warpedImageData = new ImageData(new Uint8ClampedArray(warped.data), outSize.width, outSize.height);
  canvasCtx.putImageData(warpedImageData, 0, 0);
  const previewUrl = canvasCtx.canvas.toDataURL('image/jpeg', 0.85);

  const hasError = quality.checks.some((c) => c.level === 'error');
  const hasWarning = quality.checks.some((c) => c.level === 'warning');
  const detectionFailed = detectionRaw.failure !== undefined;

  return {
    detection: {
      status: detectionFailed ? 'failed' : 'detected',
      confidence: detectionRaw.confidence,
      failureReason: detectionRaw.failure?.detail,
      quad: scaledQuad,
      scaleToOriginal: scale,
    },
    straightenedPreviewDataUrl: previewUrl,
    quality: {
      level: hasError ? 'error' : hasWarning ? 'warning' : 'pass',
      messages: quality.checks.map((c) => ({ level: c.level, message: c.message })),
      sharpness: quality.sharpness,
      brightness: quality.brightness,
      glareFraction: quality.glareFraction,
    },
    centering,
  };
}

function borderTouchFraction(
  quad: { topLeft: { x: number; y: number }; topRight: { x: number; y: number }; bottomRight: { x: number; y: number }; bottomLeft: { x: number; y: number } },
  width: number,
  height: number
): number {
  const pts = [quad.topLeft, quad.topRight, quad.bottomRight, quad.bottomLeft];
  let touches = 0;
  for (const p of pts) {
    const near = (a: number, b: number) => Math.abs(a - b) <= Math.max(width, height) * 0.02;
    if (near(p.x, 0) || near(p.x, width - 1) || near(p.y, 0) || near(p.y, height - 1)) touches++;
  }
  return touches / 4;
}
