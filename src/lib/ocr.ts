import { createWorker, PSM } from 'tesseract.js';
import { TESSERACT_JAPANESE_LANGUAGES, TESSERACT_LATIN_LANGUAGES } from '@/data/languages';
import { extractCardNumber, pickBestNumber } from '@/lib/ocrParse';
import type { OcrReading, ParsedNumber } from '@/types';
import {
  OCR_CACHE_METHOD,
  OCR_CACHE_PATH,
  OCR_LANG_PATH,
  isOcrLoadFailure,
  resolveOcrAssetPaths,
} from '@/lib/ocrConfig';

type OcrWorker = Awaited<ReturnType<typeof createWorker>>;
type OcrProfile = 'latin' | 'japanese';
/** Zones can be passed ready-made, or built lazily only when OCR needs the fallback pass. */
export type OcrZoneSource = HTMLCanvasElement[] | (() => HTMLCanvasElement[]);

export type OcrProgress = (message: string, percent: number | null) => void;

const PROFILE_LANGUAGES: Record<OcrProfile, string> = {
  latin: TESSERACT_LATIN_LANGUAGES,
  japanese: TESSERACT_JAPANESE_LANGUAGES,
};

const workers = new Map<OcrProfile, Promise<OcrWorker>>();
let progressListener: OcrProgress | null = null;
let activeStage: 'loading' | 'top' | 'bottom' = 'loading';
let activeProfile: OcrProfile = 'latin';
let activeBasePercent = 60;

function resolveZones(source: OcrZoneSource | undefined): HTMLCanvasElement[] {
  if (!source) return [];
  return typeof source === 'function' ? source() : source;
}

function handleLog(message: { status?: string; progress?: number }) {
  if (!progressListener) return;
  const status = message.status ?? '';
  const progress = typeof message.progress === 'number' ? message.progress : 0;

  if (status.includes('loading language traineddata')) {
    progressListener(
      activeProfile === 'japanese'
        ? 'Loading Japanese OCR data (first Japanese scan only)…'
        : 'Loading free OCR language data (first scan only)…',
      Math.round(8 + progress * 36)
    );
  } else if (status.includes('loading tesseract core')) {
    progressListener('Loading OCR engine…', Math.round(progress * 8));
  } else if (status.includes('initializing tesseract') || status.includes('initializing api')) {
    progressListener('Starting OCR engine…', Math.round(44 + progress * 14));
  } else if (status.includes('recognizing text')) {
    if (activeStage === 'top') {
      progressListener('Reading the card name…', Math.round(activeBasePercent + progress * 14));
    } else if (activeStage === 'bottom') {
      progressListener('Reading the card number…', Math.round(activeBasePercent + 20 + progress * 14));
    }
  }
}

function getWorker(profile: OcrProfile): Promise<OcrWorker> {
  const existing = workers.get(profile);
  if (existing) return existing;
  const assets = resolveOcrAssetPaths(import.meta.env.BASE_URL, window.location.origin);
  const promise = createWorker(PROFILE_LANGUAGES[profile], 1, {
    // Use direct same-origin worker and core URLs. Blob workers resolve relative
    // importScripts paths differently on preview hosts and strict CSPs.
    workerPath: assets.workerPath,
    corePath: assets.corePath,
    langPath: OCR_LANG_PATH,
    workerBlobURL: false,
    gzip: true,
    // Tesseract.js keeps traineddata in IndexedDB. The cache is reused on later
    // scans and later visits, so language data is not downloaded each time.
    cachePath: OCR_CACHE_PATH,
    cacheMethod: OCR_CACHE_METHOD,
    logger: handleLog,
  }).catch((error) => {
    workers.delete(profile);
    throw error;
  });
  workers.set(profile, promise);
  return promise;
}

/**
 * Start loading the OCR worker and language data in the background while the
 * camera opens. The same worker is then reused for every scan in this visit.
 */
export function warmOcr(profile: OcrProfile = 'latin'): void {
  if (typeof window === 'undefined') return;
  getWorker(profile).catch(() => {
    // The normal scan path reports any real loading error with a helpful message.
  });
}

function resetWorker(profile: OcrProfile) {
  const old = workers.get(profile);
  workers.delete(profile);
  if (old) {
    old
      .then((worker) => worker.terminate())
      .catch(() => {
        // The worker may already be gone.
      });
  }
}

async function recognizeWithProfile(
  profile: OcrProfile,
  topCanvas: HTMLCanvasElement,
  bottomCanvas: HTMLCanvasElement,
  onProgress: OcrProgress,
  numberZones: HTMLCanvasElement[] | undefined,
  basePercent: number,
  titleCanvas: HTMLCanvasElement | null = null,
  titleZonesSource?: OcrZoneSource,
  fallbackNumberZonesSource?: OcrZoneSource
): Promise<OcrReading> {
  progressListener = onProgress;
  activeProfile = profile;
  activeStage = 'loading';
  activeBasePercent = basePercent;
  onProgress(
    profile === 'japanese' ? 'Trying Japanese text recognition…' : 'Loading free OCR engine…',
    profile === 'japanese' ? basePercent : 2
  );

  try {
    const worker = await getWorker(profile);

    activeStage = 'top';
    await worker.setParameters({
      tessedit_pageseg_mode: profile === 'japanese' ? PSM.SINGLE_LINE : PSM.SINGLE_BLOCK,
      preserve_interword_spaces: '1',
    });
    onProgress(profile === 'japanese' ? 'Reading the Japanese title…' : 'Reading the card name…', basePercent);
    const topResult = await worker.recognize(titleCanvas ?? topCanvas);
    let topText = topResult.data.text ?? '';
    let topConfidence = topResult.data.confidence ?? 0;

    // Full-art titles are white text on busy artwork and can read as low-confidence
    // noise in the wide top strip. Retry with tight enhanced title crops only when
    // the first read is weak, then prepend the recovered text so the title parser
    // sees the card name before any noisy lines. The crops are built lazily.
    if (!titleCanvas && (topConfidence < 70 || !/\p{L}{3}/u.test(topText))) {
      const titleZones = resolveZones(titleZonesSource);
      if (titleZones.length > 0) {
        await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_BLOCK });
        const recovered: string[] = [];
        let recoveredConfidence = topConfidence;
        for (const zone of titleZones) {
          onProgress('Reading the card title again…', basePercent + 8);
          const titleResult = await worker.recognize(zone);
          const zoneText = (titleResult.data.text ?? '').trim();
          if (zoneText) recovered.push(zoneText);
          recoveredConfidence = Math.max(recoveredConfidence, titleResult.data.confidence ?? 0);
        }
        if (recovered.length > 0) {
          topText = `${recovered.join('\n')}\n${topText}`;
          topConfidence = Math.max(topConfidence, recoveredConfidence);
        }
      }
    }

    activeStage = 'bottom';
    await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT });
    onProgress(profile === 'japanese' ? 'Reading the Japanese number line…' : 'Reading the card number…', basePercent + 20);
    const bottomResult = await worker.recognize(bottomCanvas);
    let bottomText = bottomResult.data.text ?? '';
    const confidences = [topConfidence, bottomResult.data.confidence ?? 0];
    let numberOverride: ParsedNumber | null | undefined;
    const zoneTexts: string[] = [];
    const zoneNumbers: ParsedNumber[] = [];
    const wideNumber = extractCardNumber(bottomText);
    if (wideNumber) zoneNumbers.push(wideNumber);

    // Read the narrow primary collector-number zone. Wider fallback zones are
    // read only when the primary read is missing or weak, which saves two OCR
    // passes on a normal card while keeping the full recovery path.
    const primaryZones = numberZones ?? [];
    let primaryValid = false;
    let primaryConfidence = 0;
    if (primaryZones.length > 0) {
      await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_BLOCK });
      for (let index = 0; index < primaryZones.length; index++) {
        onProgress(
          profile === 'japanese' ? 'Looking for the small Japanese number…' : 'Looking for the small card number…',
          Math.min(97, basePercent + 38 + index * 3)
        );
        const zoneResult = await worker.recognize(primaryZones[index]);
        const zoneText = zoneResult.data.text ?? '';
        const confidence = zoneResult.data.confidence ?? 0;
        zoneTexts.push(`z${index + 1}: ${zoneText.replace(/\s+/g, ' ').trim().slice(0, 120)}`);
        bottomText = `${bottomText}\n${zoneText}`;
        confidences.push(confidence);
        primaryConfidence = Math.max(primaryConfidence, confidence);
        const parsed = extractCardNumber(zoneText);
        if (parsed) {
          zoneNumbers.push(parsed);
          primaryValid = true;
        }
      }
    }

    const needFallbackZones = !primaryValid || primaryConfidence < 55;
    if (needFallbackZones) {
      const fallbackZones = resolveZones(fallbackNumberZonesSource);
      if (fallbackZones.length > 0) {
        await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_BLOCK });
        for (let index = 0; index < fallbackZones.length; index++) {
          onProgress(
            profile === 'japanese' ? 'Looking for the small Japanese number…' : 'Looking for the small card number…',
            Math.min(97, basePercent + 44 + index * 3)
          );
          const zoneResult = await worker.recognize(fallbackZones[index]);
          const zoneText = zoneResult.data.text ?? '';
          zoneTexts.push(`z${primaryZones.length + index + 1}: ${zoneText.replace(/\s+/g, ' ').trim().slice(0, 120)}`);
          bottomText = `${bottomText}\n${zoneText}`;
          confidences.push(zoneResult.data.confidence ?? 0);
          const parsed = extractCardNumber(zoneText);
          if (parsed) zoneNumbers.push(parsed);
        }
      }
    }
    if (zoneNumbers.length > 0) numberOverride = pickBestNumber(zoneNumbers);

    // Restore the title setting for the next scan.
    await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_BLOCK });

    return {
      topText,
      bottomText,
      confidence: Math.round(confidences.reduce((sum, value) => sum + value, 0) / confidences.length),
      ...(numberOverride !== undefined ? { numberOverride } : {}),
      ...(zoneTexts.length > 0 ? { zoneDebug: zoneTexts.join(' || ') } : {}),
    };
  } catch (error) {
    resetWorker(profile);
    console.error('[PokéScan OCR]', error);
    const detail = error instanceof Error ? error.message : String(error);
    if (isOcrLoadFailure(detail)) {
      throw new Error(
        `${profile === 'japanese' ? 'Japanese text recognition' : 'On-device text recognition'} could not load its free OCR files. Check your internet connection and try again. You can still search the card catalogue manually below.`
      );
    }
    throw new Error(
      `${profile === 'japanese' ? 'Japanese text recognition' : 'On-device text recognition'} failed (${detail}). You can still search the catalogue manually below.`
    );
  } finally {
    progressListener = null;
    activeStage = 'loading';
  }
}

/**
 * First OCR pass: Latin-script languages. Runs fully in the browser.
 * Only the top title strip, the bottom number strip, and the primary number
 * zone are read; fallback zones run only when needed.
 */
export async function recognizeCardPhoto(
  topCanvas: HTMLCanvasElement,
  bottomCanvas: HTMLCanvasElement,
  onProgress: OcrProgress,
  numberZones?: HTMLCanvasElement[],
  titleZones?: OcrZoneSource,
  fallbackNumberZones?: OcrZoneSource
): Promise<OcrReading> {
  return recognizeWithProfile(
    'latin',
    topCanvas,
    bottomCanvas,
    onProgress,
    numberZones,
    60,
    null,
    titleZones,
    fallbackNumberZones
  );
}

/** Second OCR pass, only used when the Latin read gives no strong candidate. */
export async function recognizeJapaneseCardPhoto(
  topCanvas: HTMLCanvasElement,
  bottomCanvas: HTMLCanvasElement,
  onProgress: OcrProgress,
  numberZones?: HTMLCanvasElement[],
  titleCanvas?: HTMLCanvasElement,
  fallbackNumberZones?: OcrZoneSource
): Promise<OcrReading> {
  return recognizeWithProfile(
    'japanese',
    topCanvas,
    bottomCanvas,
    onProgress,
    numberZones,
    66,
    titleCanvas ?? null,
    undefined,
    fallbackNumberZones
  );
}
