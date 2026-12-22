import { createWorker, PSM } from 'tesseract.js';
import { TESSERACT_JAPANESE_LANGUAGES, TESSERACT_LATIN_LANGUAGES } from '@/data/languages';
import { extractCardNumber, pickBestNumber } from '@/lib/ocrParse';
import { isMobileDevice } from '@/lib/deviceProfile';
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
  /** Tight bottom-corner crops for a digits-and-slash only pass when normal number reads fail. */
  digitNumberZones?: HTMLCanvasElement[];
  /**
   * Visual-guided fast path: visual recognition already knows the card art, so
   * skip the expensive title recovery, whole-card pass and wide fallback number
   * zones. The main title/number strips, primary number zones and digit-only
   * number zones still run to confirm the collector number.
   */
  visualGuided?: boolean;
  /**
   * Number-only guided read: the card art is already identified, so read only
   * the bottom number strip and the tight digit crops in parallel. Title OCR
   * and all recovery passes are skipped.
   */
  numberOnly?: boolean;
  /**
   * Title-only guided read: read the card name strip with one warm worker while
   * focused collector-number crops are read in parallel by the caller. All
   * recovery passes and the wide bottom strip are skipped.
   */
  titleOnly?: boolean;
}

const PROFILE_LANGUAGES: Record<OcrProfile, string> = {
  latin: TESSERACT_LATIN_LANGUAGES,
  japanese: TESSERACT_JAPANESE_LANGUAGES,
};

// A small warm pool. One photo with 10 cards reuses these workers for every
// crop instead of starting a worker per card; independent crops run in parallel.
// Phones keep one worker per profile to avoid memory pressure from several
// WASM instances at the same time.
const MAX_WORKERS: Record<OcrProfile, number> = isMobileDevice()
  ? { latin: 1, japanese: 1 }
  : { latin: 4, japanese: 2 };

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

async function runOcr(
  profile: OcrProfile,
  canvas: HTMLCanvasElement,
  psm: PSM,
  whitelist: string | null,
  onProgress: OcrProgress | null,
  stage: 'top' | 'bottom'
): Promise<{ text: string; confidence: number }> {
  const slot = await acquireSlot(profile);
  try {
    slot.listener = onProgress;
    slot.basePercent = profile === 'japanese' ? 66 : 60;
    slot.stage = stage;
    const worker = await slot.worker;
    await worker.setParameters({
      tessedit_pageseg_mode: psm,
      preserve_interword_spaces: '1',
      tessedit_char_whitelist: whitelist ?? '',
    });
    const result = await worker.recognize(canvas);
    return { text: result.data.text ?? '', confidence: result.data.confidence ?? 0 };
  } finally {
    slot.listener = null;
    releaseSlot(slot);
  }
}

export interface OcrLineDetail {
  text: string;
  confidence: number;
  bbox: { x0: number; y0: number; x1: number; y1: number };
  words: Array<{ text: string; confidence: number; bbox: { x0: number; y0: number; x1: number; y1: number } }>;
}

export interface DetailedOcrResult {
  text: string;
  confidence: number;
  lines: OcrLineDetail[];
}

/**
 * OCR with line and word boxes. Reading stages use the boxes to find the real
 * title or collector-number line, then crop and read that small region again at
 * high resolution. It uses the same warm worker pool as all other OCR work.
 */
export async function recognizeDetailed(
  canvas: HTMLCanvasElement,
  options: {
    psm?: 'block' | 'line' | 'word' | 'sparse' | 'raw';
    whitelist?: string | null;
    profile?: OcrProfile;
  } = {}
): Promise<DetailedOcrResult> {
  const profile = options.profile ?? 'latin';
  const psmMap = {
    block: PSM.SINGLE_BLOCK,
    line: PSM.SINGLE_LINE,
    word: PSM.SINGLE_WORD,
    sparse: PSM.SPARSE_TEXT,
    raw: PSM.RAW_LINE,
  } as const;
  const psm = psmMap[options.psm ?? 'block'];
  const slot = await acquireSlot(profile);
  try {
    slot.listener = null;
    slot.stage = 'bottom';
    const worker = await slot.worker;
    await worker.setParameters({
      tessedit_pageseg_mode: psm,
      preserve_interword_spaces: '1',
      tessedit_char_whitelist: options.whitelist ?? '',
    });
    const result = await worker.recognize(canvas, {}, { blocks: true, text: true });
    const data = result.data;
    const lines: OcrLineDetail[] = [];
    for (const block of data.blocks ?? []) {
      for (const paragraph of block.paragraphs ?? []) {
        for (const line of paragraph.lines ?? []) {
          if (!line.text?.trim()) continue;
          lines.push({
            text: line.text,
            confidence: line.confidence ?? 0,
            bbox: line.bbox,
            words: (line.words ?? []).map((word) => ({
              text: word.text,
              confidence: word.confidence ?? 0,
              bbox: word.bbox,
            })),
          });
        }
      }
    }
    return {
      text: data.text ?? '',
      confidence: data.confidence ?? 0,
      lines,
    };
  } finally {
    releaseSlot(slot);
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

  try {
    if (options.titleOnly === true) {
      onProgress(profile === 'japanese' ? 'Reading the Japanese title…' : 'Reading the card name…', basePercent);
      const title = await runOcr(
        profile,
        titleCanvas ?? topCanvas,
        profile === 'japanese' ? PSM.SINGLE_LINE : PSM.SINGLE_BLOCK,
        null,
        onProgress,
        'top'
      );
      return {
        topText: title.text,
        bottomText: '',
        confidence: Math.round(title.confidence),
      };
    }
    if (options.numberOnly === true) {
      onProgress(profile === 'japanese' ? 'Reading the Japanese collector number…' : 'Reading the collector number…', basePercent + 20);
      const digitZones = options.digitNumberZones ?? [];
      const tasks = [
        runOcr(profile, bottomCanvas, PSM.SPARSE_TEXT, null, onProgress, 'bottom'),
        ...digitZones.map((zone) => runOcr(profile, zone, PSM.SINGLE_BLOCK, '0123456789/', onProgress, 'bottom')),
      ];
      const results = await Promise.all(tasks);
      let bottomText = results[0].text;
      const confidences = [results[0].confidence];
      const zoneTexts: string[] = [];
      const numbers: ParsedNumber[] = [];
      const wideNumber = extractCardNumber(bottomText);
      if (wideNumber) numbers.push(wideNumber);
      for (let index = 1; index < results.length; index++) {
        const text = results[index].text;
        zoneTexts.push(`d${index}: ${text.replace(/\s+/g, ' ').trim().slice(0, 80)}`);
        bottomText = `${bottomText}\n${text}`;
        confidences.push(results[index].confidence);
        const parsed = extractCardNumber(text);
        if (parsed) numbers.push(parsed);
      }
      const best = numbers.length > 0 ? pickBestNumber(numbers) : null;
      return {
        topText: '',
        bottomText,
        confidence: Math.round(confidences.reduce((sum, value) => sum + value, 0) / confidences.length),
        ...(best ? { numberOverride: best } : {}),
        ...(zoneTexts.length > 0 ? { zoneDebug: zoneTexts.join(' || ') } : {}),
        ...(wideNumber ? { fastNumberUsed: true } : {}),
      };
    }
    // The wide title strip and the wide bottom strip are independent. Running
    // them on two warm workers at the same time cuts OCR wall time on a single
    // card; the pool queue keeps multi-card scans fair.
    onProgress(profile === 'japanese' ? 'Reading the Japanese title…' : 'Reading the card name…', basePercent);
    const topPromise = runOcr(
      profile,
      titleCanvas ?? topCanvas,
      profile === 'japanese' ? PSM.SINGLE_LINE : PSM.SINGLE_BLOCK,
      null,
      onProgress,
      'top'
    );
    onProgress(profile === 'japanese' ? 'Reading the Japanese number line…' : 'Reading the card number…', basePercent + 20);
    const bottomPromise = runOcr(profile, bottomCanvas, PSM.SPARSE_TEXT, null, onProgress, 'bottom');
    const [topRes, bottomRes] = await Promise.all([topPromise, bottomPromise]);

    let topText = topRes.text;
    let topConfidence = topRes.confidence;
    let bottomText = bottomRes.text;
    const bottomConfidence = bottomRes.confidence;
    const confidences = [topConfidence, bottomConfidence];

    // Full-art titles are white text on busy artwork and can read as low-confidence
    // noise in the wide top strip. Retry with tight title crops and a whole-card
    // read in parallel only when the first read is weak, then append the
    // recovered lines as extra title candidates.
    let fullCardText = '';
    const titleNeedsRecovery =
      options.visualGuided !== true && !titleCanvas && (topConfidence < 55 || !/\p{L}{3}/u.test(topText));
    if (titleNeedsRecovery) {
      const titleZones = resolveZones(titleZonesSource);
      const tasks: Array<Promise<{ text: string; confidence: number; isFull?: boolean }>> = [];
      if (titleZones.length > 0) {
        onProgress('Reading the card title again…', basePercent + 8);
        for (const zone of titleZones) {
          tasks.push(runOcr(profile, zone, PSM.SINGLE_BLOCK, null, null, 'top'));
        }
      }
      if (options.fullCard && (!/\p{L}{3}/u.test(topText) || topConfidence < 45)) {
        onProgress('Reading the whole card…', basePercent + 12);
        tasks.push(
          runOcr(profile, options.fullCard, PSM.SINGLE_BLOCK, null, null, 'top').then((result) => ({
            ...result,
            isFull: true,
          }))
        );
      }
      if (tasks.length > 0) {
        const recovered = await Promise.all(tasks);
        const lines: string[] = [];
        let recoveredConfidence = topConfidence;
        for (const item of recovered) {
          const text = item.text.trim();
          if (item.isFull) {
            if (text) fullCardText = item.text;
          } else if (text) {
            lines.push(text);
          }
          recoveredConfidence = Math.max(recoveredConfidence, item.confidence);
        }
        if (lines.length > 0) topText = `${topText}\n${lines.join('\n')}`;
        if (fullCardText.trim()) topText = `${topText}\n${fullCardText}`;
        if (topConfidence < 55) topConfidence = Math.max(topConfidence, recoveredConfidence);
      }
    }

    let numberOverride: ParsedNumber | null | undefined;
    const zoneTexts: string[] = [];
    const zoneNumbers: ParsedNumber[] = [];
    const wideNumber = extractCardNumber(bottomText);
    if (wideNumber) zoneNumbers.push(wideNumber);
    if (!wideNumber && fullCardText) {
      const fullCardNumber = extractCardNumber(fullCardText);
      if (fullCardNumber) zoneNumbers.push(fullCardNumber);
    }

    // Fast path: the wide bottom strip already yields a clear number with good
    // OCR confidence, so skip the extra collector-number zone reads.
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
        onProgress(
          profile === 'japanese' ? 'Looking for the small Japanese number…' : 'Looking for the small card number…',
          Math.min(97, basePercent + 38)
        );
        const primaryResults = await Promise.all(
          primaryZones.map((zone) => runOcr(profile, zone, PSM.SINGLE_BLOCK, null, null, 'bottom'))
        );
        for (let index = 0; index < primaryResults.length; index++) {
          const zoneResult = primaryResults[index];
          const zoneText = zoneResult.text;
          const confidence = zoneResult.confidence;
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

      const needFallbackZones = options.visualGuided !== true && (!primaryValid || primaryConfidence < 55);
      if (needFallbackZones) {
        const fallbackZones = resolveZones(fallbackNumberZonesSource);
        if (fallbackZones.length > 0) {
          onProgress(
            profile === 'japanese' ? 'Looking for the small Japanese number…' : 'Looking for the small card number…',
            Math.min(97, basePercent + 44)
          );
          const fallbackResults = await Promise.all(
            fallbackZones.map((zone) => runOcr(profile, zone, PSM.SINGLE_BLOCK, null, null, 'bottom'))
          );
          for (let index = 0; index < fallbackResults.length; index++) {
            const zoneResult = fallbackResults[index];
            const zoneText = zoneResult.text;
            zoneTexts.push(`z${primaryZones.length + index + 1}: ${zoneText.replace(/\s+/g, ' ').trim().slice(0, 120)}`);
            bottomText = `${bottomText}\n${zoneText}`;
            confidences.push(zoneResult.confidence);
            const parsed = extractCardNumber(zoneText);
            if (parsed) zoneNumbers.push(parsed);
          }
        }
      }
    }
    if (zoneNumbers.length > 0) numberOverride = pickBestNumber(zoneNumbers);

    // Dedicated collector-number fallback: tight corner crops read with only
    // digits and a slash allowed. This turns "W130" or "4|130" noise into a
    // readable fraction without letters from the frame or attack text. It runs
    // only when the general passes did not yield a complete fraction.
    const bestSoFar = numberOverride ?? (zoneNumbers.length > 0 ? pickBestNumber(zoneNumbers) : null);
    const needsDigitPass = !bestSoFar || (!bestSoFar.total && !/[A-Za-z]/.test(bestSoFar.localId));
    if (needsDigitPass && options.digitNumberZones && options.digitNumberZones.length > 0) {
      onProgress(
        profile === 'japanese' ? 'Reading the Japanese collector number digits…' : 'Reading the collector number digits…',
        Math.min(97, basePercent + 48)
      );
      const digitResults = await Promise.all(
        options.digitNumberZones.map((zone) => runOcr(profile, zone, PSM.SINGLE_BLOCK, '0123456789/', null, 'bottom'))
      );
      const digitNumbers: ParsedNumber[] = [];
      for (let index = 0; index < digitResults.length; index++) {
        const digitText = digitResults[index].text;
        zoneTexts.push(`d${index + 1}: ${digitText.replace(/\s+/g, ' ').trim().slice(0, 80)}`);
        bottomText = `${bottomText}\n${digitText}`;
        const parsed = extractCardNumber(digitText);
        if (parsed) digitNumbers.push(parsed);
      }
      const digitBest = digitNumbers.length > 0 ? pickBestNumber(digitNumbers) : null;
      const currentHasLetters = bestSoFar ? /[A-Za-z]/.test(bestSoFar.localId) : false;
      if (digitBest && !currentHasLetters) {
        const currentComplete = bestSoFar && bestSoFar.total;
        if (!currentComplete || (digitBest.total && digitBest.total.length >= (bestSoFar?.total?.length ?? 0))) {
          numberOverride = digitBest;
        }
      }
    }

    if (options.fastNumberRead === true && wideNumberStrong) {
      zoneTexts.push(`fast-wide: ${bottomText.replace(/\s+/g, ' ').trim().slice(0, 120)}`);
    }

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
    resetWorker(profile);
    const detail = error instanceof Error ? error.message : String(error);
    if (isOcrLoadFailure(detail)) {
      throw new Error(
        `${profile === 'japanese' ? 'Japanese text recognition' : 'On-device text recognition'} could not load its free OCR files. Check your internet connection and try again. You can still search the card catalogue manually below.`
      );
    }
    throw new Error(
      `${profile === 'japanese' ? 'Japanese text recognition' : 'On-device text recognition'} failed (${detail}). You can still search the catalogue manually below.`
    );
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

/** Recognise one prepared collector-number crop with the Latin short-text profile. */
export async function recognizeCollectorNumberCrop(
  canvas: HTMLCanvasElement,
  psm: PSM = PSM.SINGLE_LINE,
  whitelist: string | null = '0123456789/ABCDEFGHIJKLMNOPQRSTUVWXYZ-'
): Promise<{ text: string; confidence: number }> {
  return runOcr('latin', canvas, psm, whitelist, null, 'bottom');
}

/** Recognise a wider bottom-corner region that can contain a copyright line above the number. */
export async function recognizeCollectorNumberRegion(
  canvas: HTMLCanvasElement
): Promise<{ text: string; confidence: number }> {
  return runOcr('latin', canvas, PSM.SINGLE_BLOCK, null, null, 'bottom');
}
