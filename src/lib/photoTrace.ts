import type { MultiScanResult, PhotoAnalysisTrace, PhotoInput } from '@/types';
import { getPaddleOcrStatus } from '@/lib/paddleOcr';
import { cardNumberLabel } from '@/lib/format';

function orientationOf(width: number, height: number): PhotoAnalysisTrace['orientation'] {
  if (width > height) return 'landscape';
  if (height > width) return 'portrait';
  return 'square';
}

function debugNumber(debug: string[], key: string): number {
  const line = debug.find((item) => item.startsWith(`${key}=`));
  if (!line) return 0;
  const value = Number(line.slice(key.length + 1));
  return Number.isFinite(value) ? Math.round(value) : 0;
}

/**
 * Build a local trace for one photo. It records which exact photograph, card
 * polygon, perspective crop and OCR text produced the final decision. Only
 * when debug is enabled does it keep a copy of the crop image URL.
 */
export function buildPhotoTrace(args: {
  captureId?: string | null;
  fingerprint?: string | null;
  photo: PhotoInput;
  result: MultiScanResult;
  debug?: boolean;
  reason?: string | null;
}): PhotoAnalysisTrace {
  const { photo, result } = args;
  const card = result.cards[0] ?? null;
  const source = card?.detectionSource ?? 'none';
  const noDetection = result.method === 'none' || source === 'none' || !card;
  const ocrStatus = getPaddleOcrStatus();
  const width = photo.width;
  const height = photo.height;
  const debugLines = result.debug ?? [];
  const cropWidth = card ? 900 : 0;
  const cropHeight = cropWidth > 0 ? Math.round((cropWidth * 88) / 63) : 0;
  const rotation = card?.cropRotation ?? 0;
  const outputWidth = rotation === 90 || rotation === 270 ? cropHeight : cropWidth;
  const outputHeight = rotation === 90 || rotation === 270 ? cropWidth : cropHeight;
  const timings = card?.passTimingsMs ?? {};
  const candidates = card?.candidates ?? [];
  const reason =
    args.reason ??
    card?.conflicts[0] ??
    card?.warnings[0] ??
    card?.ocrError ??
    (noDetection ? 'No reliable card boundary was found. OCR was skipped.' : null);

  return {
    captureId: args.captureId ?? null,
    photoWidth: width,
    photoHeight: height,
    originalWidth: photo.originalWidth ?? width,
    originalHeight: photo.originalHeight ?? height,
    orientation: photo.orientation ?? orientationOf(width, height),
    fingerprint: args.fingerprint ?? null,
    captureMethod: photo.captureMethod ?? null,
    detection: {
      method: result.method,
      source,
      score: card?.detectionScore ?? 0,
      ...(typeof card?.borderContrast === 'number' ? { borderContrast: card.borderContrast } : {}),
      confidence: noDetection ? 'none' : (card?.detectionScore ?? 0) >= 0.8 ? 'high' : (card?.detectionScore ?? 0) >= 0.55 ? 'medium' : 'low',
      polygon: card?.corners ?? [],
      box: card?.box ?? { x: 0, y: 0, width: 0, height: 0 },
      debug: debugLines.filter((line) =>
        /^(WORK|DETECTED|DETECTED_PREFILTER|AFTER_DEDUPE|TRUSTED|CENTRAL_TARGET|CARD_|NO_CARD_BOUNDARY|QUAD_|FALLBACK|Q2_|TR_|AD_|COMP_RECT|FG_)/.test(line)
      ).slice(0, 60),
    },
    perspective: {
      succeeded: !noDetection && source !== 'fallback' && Boolean(card?.cropDataUrl),
      outputWidth: noDetection ? 0 : outputWidth,
      outputHeight: noDetection ? 0 : outputHeight,
      rotation,
    },
    crop: {
      x: card?.box.x ?? 0,
      y: card?.box.y ?? 0,
      width: card?.box.width ?? 0,
      height: card?.box.height ?? 0,
      polygon: card?.corners ?? [],
    },
    ocrInput: {
      source: noDetection ? 'none' : 'perspective-corrected-card',
      width: noDetection ? 0 : cropWidth,
      height: noDetection ? 0 : cropHeight,
      ...(args.debug && !noDetection && card?.cropDataUrl ? { dataUrl: card.cropDataUrl } : {}),
    },
    ocr: {
      engine:
        ocrStatus.state === 'ready'
          ? ocrStatus.mode === 'worker'
            ? 'PaddleOCR (Web Worker)'
            : 'PaddleOCR (main thread)'
          : 'PaddleOCR with Tesseract fallback',
      model: ocrStatus.modelLabel,
      topText: card?.reading?.topText ?? '',
      bottomText: card?.reading?.bottomText ?? '',
      confidence: card?.reading?.confidence ?? null,
    },
    candidates: candidates.slice(0, 8).map((candidate) => ({
      id: candidate.id,
      name: candidate.name,
      setName: candidate.setName,
      number: cardNumberLabel(candidate.localId, candidate.setOfficial, candidate.setTotal),
      language: candidate.language,
      score: candidate.matchScore,
      nameScore: candidate.matchNameScore ?? null,
      numberScore: candidate.matchNumberScore ?? null,
      visualScore: candidate.visualScore ?? candidate.artworkScore ?? null,
    })),
    outcome: {
      status: card?.status ?? 'unidentified',
      selectedKey: card?.selectedKey ?? null,
      reason,
    },
    timingsMs: {
      detect: debugNumber(debugLines, 'DETECT_MS') || timings.detect || 0,
      enhance: timings.enhance ?? 0,
      ocr: timings.ocr ?? 0,
      catalogue: timings.catalogue ?? 0,
      verify: timings.verify ?? 0,
      total: result.totalMs,
    },
  };
}
