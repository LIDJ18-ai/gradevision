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

export interface OcrReadOptions {
  /**
   * Multi-card speed path: when the wide bottom strip already yields a clear
   * collector number, skip the extra narrow number-zone OCR. Fallbacks still
   * run when the wide read is weak or missing.
   */
  fastNumberRead?: boolean;
  /**
   * Upright card crop used for a whole-card recovery pass when the title strip
   * is unclear. Real photos with a case or hand margin can push the title out of
   * any fixed strip; the full crop still contains the readable name.
   */
  fullCard?: HTMLCanvasElement;
}

const PROFILE_LANGUAGES: Record<OcrProfile, string> = {
  latin: TESSERACT_LATIN_LANGUAGES,
  japanese: TESSERACT_JAPANESE_LANGUAGES,
};

// A small warm pool. One photo with 10 cards reuses these workers for every
// crop instead of starting a worker per card; independent crops run in parallel.
const MAX_WORKERS: Record<OcrProfile, number> = { latin: 3, japanese: 1 };

interface WorkerSlot {
  profile: OcrProfile;
  worker: Promise<OcrWorker>;
  busy: boolean;
  listener: OcrProgress | null;
  stage: 'loading' | 'top' | 'bottom';
  basePercent: number;
}

const pools: Record<OcrProfile, WorkerSlot[]> = { latin: [], japanese: [] };
const waiters: Array<() => void> = [];

function resolveZones(source: OcrZoneSource | undefined): HTMLCanvasElement[] {
  if (!source) return [];
  return typeof source === 'function' ? source() : source;
}

function handleLog(slot: WorkerSlot, message: { status?: string; progress?: number }) {
  const listener = slot.listener;
  if (!listener) return;
  const profile = slot.profile;
  const basePercent = slot.basePercent;
  const status = message.status ?? '';
  const progress = typeof message.progress === 'number' ? message.progress : 0;

  if (status.includes('loading language traineddata')) {
    listener(
      profile === 'japanese'
        ? 'Loading Japanese OCR data (first Japanese scan only)…'
        : 'Loading free OCR language data (first scan only)…',
      Math.round(8 + progress * 36)
    );
  } else if (status.includes('loading tesseract core')) {
    listener('Loading OCR engine…', Math.round(progress * 8));
  } else if (status.includes('initializing tesseract') || status.includes('initializing api')) {
    listener('Starting OCR engine…', Math.round(44 + progress * 14));
  } else if (status.includes('recognizing text')) {
    if (slot.stage === 'top') {
      listener('Reading the card name…', Math.round(basePercent + progress * 14));
    } else if (slot.stage === 'bottom') {
      listener('Reading the card number…', Math.round(basePercent + 20 + progress * 14));
    }
  }
}

function createSlot(profile: OcrProfile): WorkerSlot {
  const assets = resolveOcrAssetPaths(import.meta.env.BASE_URL, window.location.origin);
  const slot: WorkerSlot = {
    profile,
    worker: Promise.resolve(null as unknown as OcrWorker),
    busy: false,
    listener: null,
    stage: 'loading',
    basePercent: profile === 'japanese' ? 66 : 60,
  };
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
    logger: (message) => handleLog(slot, message),
  }).catch((error) => {
    const pool = pools[profile];
    const index = pool.indexOf(slot);
    if (index >= 0) pool.splice(index, 1);
    throw error;
  });
  slot.worker = promise;
  pools[profile].push(slot);
  return slot;
}

async function acquireSlot(profile: OcrProfile): Promise<WorkerSlot> {
  for (;;) {
    const pool = pools[profile];
    const free = pool.find((slot) => !slot.busy);
    if (free) {
      free.busy = true;
      return free;
    }
    if (pool.length < MAX_WORKERS[profile]) {
      const slot = createSlot(profile);
      slot.busy = true;
      return slot;
    }
    await new Promise<void>((resolve) => waiters.push(resolve));
  }
}

function releaseSlot(slot: WorkerSlot) {
  slot.busy = false;
  slot.listener = null;
  slot.stage = 'loading';
  const next = waiters.shift();
  if (next) next();
}

function resetSlot(slot: WorkerSlot) {
  const pool = pools[slot.profile];
  const index = pool.indexOf(slot);
  if (index >= 0) pool.splice(index, 1);
  slot.busy = false;
  slot.listener = null;
  slot.worker
    .then((worker) => worker.terminate())
    .catch(() => {
      // The worker may already be gone.
    });
  const wake = waiters.splice(0);
  for (const next of wake) next();
}

/**
 * Start loading OCR language data in the background while the camera opens.
 * The same warm worker is reused for every crop in this visit.
 */
export function warmOcr(profile: OcrProfile = 'latin'): void {
  if (typeof window === 'undefined') return;
  if (pools[profile].length > 0) return;
  createSlot(profile).worker.catch(() => {
    // The normal scan path reports any real loading error with a helpful message.
  });
}

function resetWorker(profile: OcrProfile) {
  const slots = pools[profile].splice(0);
  for (const slot of slots) {
    slot
      .worker.then((worker) => worker.terminate())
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
  fallbackNumberZonesSource?: OcrZoneSource,
  options: OcrReadOptions = {}
): Promise<OcrReading> {
  onProgress(
    profile === 'japanese' ? 'Trying Japanese text recognition…' : 'Loading free OCR engine…',
    profile === 'japanese' ? basePercent : 2
  );

  let slot: WorkerSlot | null = null;
  try {
    slot = await acquireSlot(profile);
    slot.listener = onProgress;
    slot.basePercent = basePercent;
    slot.stage = 'loading';
    const worker = await slot.worker;

    slot.stage = 'top';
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
    if (!titleCanvas && (topConfidence < 55 || !/\p{L}{3}/u.test(topText))) {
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
        // Keep the wide read first so a good wide title is never buried under
        // noisy tight-zone lines; append recovered lines as extra candidates.
        if (recovered.length > 0) {
          topText = `${topText}\n${recovered.join('\n')}`;
          if (topConfidence < 55) topConfidence = Math.max(topConfidence, recoveredConfidence);
        }
      }
    }

    // Whole-card recovery: the title can be outside the strip on a photographed
    // card (case margin, hand, stage line). Read the whole upright crop once and
    // append its lines as extra title candidates when the first read was weak.
    let fullCardText = '';
    const titleStillWeak = topConfidence < 55 || !/\p{L}{3}/u.test(topText);
    if (titleStillWeak && options.fullCard) {
      await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_BLOCK });
      onProgress('Reading the whole card…', basePercent + 12);
      const fullResult = await worker.recognize(options.fullCard);
      fullCardText = fullResult.data.text ?? '';
      if (fullCardText.trim()) {
        topText = `${topText}\n${fullCardText}`;
        topConfidence = Math.max(topConfidence, fullResult.data.confidence ?? 0);
      }
    }

    slot.stage = 'bottom';
    await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT });
    onProgress(profile === 'japanese' ? 'Reading the Japanese number line…' : 'Reading the card number…', basePercent + 20);
    const bottomResult = await worker.recognize(bottomCanvas);
    let bottomText = bottomResult.data.text ?? '';
    const bottomConfidence = bottomResult.data.confidence ?? 0;
    const confidences = [topConfidence, bottomConfidence];
    let numberOverride: ParsedNumber | null | undefined;
    const zoneTexts: string[] = [];
    const zoneNumbers: ParsedNumber[] = [];
    const wideNumber = extractCardNumber(bottomText);
    if (wideNumber) zoneNumbers.push(wideNumber);
    if (!wideNumber && fullCardText) {
      const fullCardNumber = extractCardNumber(fullCardText);
      if (fullCardNumber) zoneNumbers.push(fullCardNumber);
    }

    // Fast path for one-photo multi-card scans: the wide bottom strip is already
    // enlarged and contrast-rich. If it yields a clear number with good OCR
    // confidence, skip the extra collector-number zone reads. If not, the full
    // primary + fallback recovery path below still runs.
    const wideNumberStrong =
      options.fastNumberRead === true &&
      wideNumber != null &&
      bottomConfidence >= 50 &&
      /\d/.test(bottomText);
    let primaryValid = wideNumberStrong;
    let primaryConfidence = bottomConfidence;
    const primaryZones = numberZones ?? [];

    if (!wideNumberStrong) {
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
    }
    if (zoneNumbers.length > 0) numberOverride = pickBestNumber(zoneNumbers);
    if (options.fastNumberRead === true && wideNumberStrong) {
      zoneTexts.push(`fast-wide: ${bottomText.replace(/\s+/g, ' ').trim().slice(0, 120)}`);
    }

    // Restore the title setting for the next scan that reuses this worker.
    await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_BLOCK });

    return {
      topText,
      bottomText,
      confidence: Math.round(confidences.reduce((sum, value) => sum + value, 0) / confidences.length),
      ...(numberOverride !== undefined ? { numberOverride } : {}),
      ...(zoneTexts.length > 0 ? { zoneDebug: zoneTexts.join(' || ') } : {}),
      ...(options.fastNumberRead === true && wideNumberStrong ? { fastNumberUsed: true } : {}),
    };
  } catch (error) {
    console.error('[PokéScan OCR]', error);
    if (slot) resetSlot(slot);
    else resetWorker(profile);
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
    if (slot) releaseSlot(slot);
  }
}

/**
 * First OCR pass: Latin-script languages. Runs fully in the browser.
 * Reads the top title strip and the bottom number strip; focused number and
 * title zones run only when needed, or are skipped on the multi-card fast path
 * when the wide strip already reads clearly.
 */
export async function recognizeCardPhoto(
  topCanvas: HTMLCanvasElement,
  bottomCanvas: HTMLCanvasElement,
  onProgress: OcrProgress,
  numberZones?: HTMLCanvasElement[],
  titleZones?: OcrZoneSource,
  fallbackNumberZones?: OcrZoneSource,
  options?: OcrReadOptions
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
    fallbackNumberZones,
    options
  );
}

/** Second OCR pass, used when the Latin read is weak, missing, or shows Japanese text. */
export async function recognizeJapaneseCardPhoto(
  topCanvas: HTMLCanvasElement,
  bottomCanvas: HTMLCanvasElement,
  onProgress: OcrProgress,
  numberZones?: HTMLCanvasElement[],
  titleCanvas?: HTMLCanvasElement,
  fallbackNumberZones?: OcrZoneSource,
  options?: OcrReadOptions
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
    fallbackNumberZones,
    options
  );
}
