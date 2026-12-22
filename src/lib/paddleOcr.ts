/**
 * Browser wrapper around the official PaddleOCR.js SDK.
 *
 * Runs fully on the device with ONNX Runtime Web. The model archives, the
 * worker script and the ONNX Runtime WASM files are served from this app
 * (public/ocr-models and public/ort), so no API key, account or paid service
 * is used.
 *
 * Memory safety for phones:
 * - Phones use the compact PP-OCRv6 tiny detector and recogniser (about 6 MB)
 *   instead of the small pair (about 31 MB).
 * - Only one model pair is loaded, once, and only one predict call runs at a
 *   time.
 * - The worker is tried first. If it fails, the main thread is tried once as
 *   a controlled fallback. After that the engine stays failed until the user
 *   taps "Retry OCR engine" in Local Diagnostics. It is never reloaded on
 *   every camera frame.
 */
import type { ImageSource, OcrResult } from '@paddleocr/paddleocr-js';
import { getOcrModelProfile, type OcrModelProfile } from '@/lib/deviceProfile';
import { modelCacheFromEntries } from '@/lib/diagnosticText';

type PaddleOcrInstance = { predict(input: unknown): Promise<OcrResult[]> };

export type PaddleOcrMode = 'worker' | 'main';
export type PaddleWorkerState = 'not started' | 'loading' | 'ready' | 'failed';

export interface PaddleOcrLine {
  text: string;
  score: number;
  polygon: Array<{ x: number; y: number }>;
}

export interface PaddleOcrRead {
  lines: PaddleOcrLine[];
  text: string;
  detMs: number;
  recMs: number;
  totalMs: number;
  backend: string;
  readMs: number;
}

export type PaddleOcrEngineState = 'idle' | 'loading' | 'ready' | 'error';

export interface PaddleOcrStatus {
  state: PaddleOcrEngineState;
  /** Runtime used when the engine became ready. Null before that. */
  mode: PaddleOcrMode | null;
  /** Compact or full model pair selected for this device. */
  profile: OcrModelProfile;
  /** Human-readable model pair name. */
  modelLabel: string;
  /** Worker attempt state, separate from the overall engine state. */
  workerState: PaddleWorkerState;
  /** Error reported by the worker attempt, or null. */
  workerError: string | null;
  /** Requested execution backend. */
  backend: string;
  /** Error that stopped the engine completely. */
  error: string | null;
  /** Why the worker was skipped and the main thread was used instead. */
  fallbackReason: string | null;
  /** True when the error text looks like WASM memory exhaustion. */
  memoryFailure: boolean;
  /** Ordered list of loading/recovery attempts in this page. */
  attempts: string[];
  loadedAt: string | null;
  /** True when browser timing shows the model archives came from cache; null when not reported. */
  modelLoadedFromCache: boolean | null;
  lastReadMs: number | null;
  lastBackend: string | null;
  predictCount: number;
  predictFailures: number;
}

export interface PaddleOcrConfigSummary {
  profile: OcrModelProfile;
  detModel: string;
  recModel: string;
  detUrl: string;
  recUrl: string;
  modelSizeLabel: string;
}

const CONFIG: Record<OcrModelProfile, PaddleOcrConfigSummary> = {
  mobile: {
    profile: 'mobile',
    detModel: 'PP-OCRv6_tiny_det',
    recModel: 'PP-OCRv6_tiny_rec',
    detUrl: 'ocr-models/PP-OCRv6_tiny_det.tar',
    recUrl: 'ocr-models/PP-OCRv6_tiny_rec.tar',
    modelSizeLabel: 'PP-OCRv6 tiny (about 6 MB on first use)',
  },
  full: {
    profile: 'full',
    detModel: 'PP-OCRv6_small_det',
    recModel: 'PP-OCRv6_small_rec',
    detUrl: 'ocr-models/PP-OCRv6_small_det.tar',
    recUrl: 'ocr-models/PP-OCRv6_small_rec.tar',
    modelSizeLabel: 'PP-OCRv6 small (about 31 MB on first use)',
  },
};

const LOAD_TIMEOUT_MS = 45000;

function initialStatus(profile: OcrModelProfile): PaddleOcrStatus {
  return {
    state: 'idle',
    mode: null,
    profile,
    modelLabel: CONFIG[profile].modelSizeLabel,
    workerState: 'not started',
    workerError: null,
    backend: 'wasm',
    error: null,
    fallbackReason: null,
    memoryFailure: false,
    attempts: [],
    loadedAt: null,
    modelLoadedFromCache: null,
    lastReadMs: null,
    lastBackend: null,
    predictCount: 0,
    predictFailures: 0,
  };
}

let enginePromise: Promise<PaddleOcrInstance> | null = null;
let engineMode: PaddleOcrMode = 'worker';
let engineStatus: PaddleOcrStatus = initialStatus(getOcrModelProfile());
let predictQueue: Promise<unknown> = Promise.resolve();
const statusListeners = new Set<() => void>();

function setEngineStatus(patch: Partial<PaddleOcrStatus>): void {
  engineStatus = { ...engineStatus, ...patch };
  for (const listener of statusListeners) {
    try {
      listener();
    } catch {
      // A listener must not break OCR loading.
    }
  }
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message || error.name;
  const text = String(error);
  return text === '[object Object]' ? 'Unknown OCR engine error' : text;
}

function looksLikeMemoryError(text: string): boolean {
  return /out of memory|RangeError|no available backend|Cannot enlarge memory|Aborted\(|allocat/i.test(text);
}

/** Current local OCR engine state for the scanner diagnostics view. */
export function getPaddleOcrStatus(): PaddleOcrStatus {
  return engineStatus;
}

/** Subscribe to local OCR engine state changes. Returns an unsubscribe function. */
export function subscribePaddleOcrStatus(listener: () => void): () => void {
  statusListeners.add(listener);
  return () => statusListeners.delete(listener);
}

function assetUrl(path: string): string {
  const base = typeof document !== 'undefined' ? document.baseURI : 'http://localhost/';
  return new URL(path, base).href;
}

function detectModelCache(): boolean | null {
  if (typeof performance === 'undefined' || typeof performance.getEntriesByType !== 'function') return null;
  try {
    const entries = performance.getEntriesByType('resource') as Array<{
      name?: string;
      transferSize?: number;
      encodedBodySize?: number;
      decodedBodySize?: number;
    }>;
    return modelCacheFromEntries(entries);
  } catch {
    return null;
  }
}

/** Refresh the cached/network model state when Diagnostics opens. */
export function refreshPaddleModelCacheStatus(): void {
  if (engineStatus.state !== 'ready') return;
  const detected = detectModelCache();
  if (detected !== null && detected !== engineStatus.modelLoadedFromCache) {
    setEngineStatus({ modelLoadedFromCache: detected });
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string, onTimeout?: () => void): Promise<T> {
  let settled = false;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        onTimeout?.();
      } catch {
        // Cleanup must not hide the timeout.
      }
      reject(new Error(`${label} timed out after ${Math.round(ms / 1000)} s. The device may be low on memory.`));
    }, ms);
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

async function createEngine(mode: PaddleOcrMode, onWorker?: (worker: Worker | null) => void): Promise<PaddleOcrInstance> {
  const { PaddleOCR } = await import('@paddleocr/paddleocr-js');
  const profile = engineStatus.profile;
  const config = CONFIG[profile];
  const options: Record<string, unknown> = {
    textDetectionModelName: config.detModel,
    textDetectionModelAsset: { url: assetUrl(config.detUrl) },
    textRecognitionModelName: config.recModel,
    textRecognitionModelAsset: { url: assetUrl(config.recUrl) },
    ortOptions: {
      backend: 'wasm',
      wasmPaths: assetUrl('ort/'),
      numThreads: 1,
      simd: true,
      proxy: false,
    },
  };
  if (mode === 'worker') {
    // The SDK's default worker URL points inside node_modules and did not
    // load with the Vite dev server. The same worker bundle is served from
    // public/ort so it works in dev and in the production build.
    options.worker = {
      createWorker: () => {
        const worker = new Worker(assetUrl('ort/paddle-worker.js'), {
          type: 'module',
          name: 'paddle-ocr',
        });
        onWorker?.(worker);
        return worker;
      },
    };
  }
  return PaddleOCR.create(options);
}

/**
 * Load the shared detector and recogniser once. No engine is loaded again
 * automatically after a failure; retryPaddleOcr() is the explicit recovery.
 */
export async function getPaddleOcr(): Promise<PaddleOcrInstance> {
  if (enginePromise) return enginePromise;

  const profile = getOcrModelProfile();
  if (profile !== engineStatus.profile) {
    engineStatus = initialStatus(profile);
  }
  setEngineStatus({
    state: 'loading',
    mode: null,
    error: null,
    fallbackReason: null,
    memoryFailure: false,
    workerState: 'loading',
    workerError: null,
    lastBackend: null,
    modelLoadedFromCache: null,
  });

  const pending = (async (): Promise<PaddleOcrInstance> => {
    const spawned: { worker: Worker | null } = { worker: null };
    const addAttempt = (line: string) => {
      setEngineStatus({ attempts: [...engineStatus.attempts, line] });
    };
    addAttempt(`Worker: loading ${CONFIG[profile].modelSizeLabel}`);

    // 1. Preferred path: a dedicated worker so the camera stays smooth.
    try {
      const engine = await withTimeout(
        createEngine('worker', (worker) => {
          spawned.worker = worker;
        }),
        LOAD_TIMEOUT_MS,
        'OCR worker model loading',
        () => spawned.worker?.terminate()
      );
      engineMode = 'worker';
      addAttempt('Worker: ready');
      setEngineStatus({
        state: 'ready',
        mode: 'worker',
        workerState: 'ready',
        workerError: null,
        error: null,
        loadedAt: new Date().toISOString(),
        modelLoadedFromCache: detectModelCache(),
      });
      return engine;
    } catch (workerError) {
      const workerMessage = errorText(workerError);
      console.warn('[PaddleOCR] Worker start failed; trying the main thread once.', workerError);
      try {
        spawned.worker?.terminate();
      } catch {
        // The worker may already be gone.
      }
      addAttempt(`Worker failed: ${workerMessage}`);
      setEngineStatus({
        workerState: 'failed',
        workerError: workerMessage,
        fallbackReason: workerMessage,
        memoryFailure: looksLikeMemoryError(workerMessage),
      });

      // 2. One controlled fallback on the main thread with the same small model set.
      try {
        addAttempt('Main thread: loading models as fallback');
        const engine = await withTimeout(createEngine('main'), LOAD_TIMEOUT_MS, 'OCR model loading');
        engineMode = 'main';
        addAttempt('Main thread: ready');
        setEngineStatus({
          state: 'ready',
          mode: 'main',
          error: null,
          loadedAt: new Date().toISOString(),
          modelLoadedFromCache: detectModelCache(),
        });
        return engine;
      } catch (mainError) {
        const mainMessage = errorText(mainError);
        addAttempt(`Main thread failed: ${mainMessage}`);
        const combined = `Worker: ${workerMessage} | Main thread: ${mainMessage}`;
        const memoryFailure = looksLikeMemoryError(combined);
        setEngineStatus({
          state: 'error',
          mode: null,
          error: combined,
          memoryFailure,
        });
        const finalError = new Error(
          memoryFailure
            ? `The Paddle number OCR engine ran out of memory on this device (${combined}). Free OCR will be used instead.`
            : `The Paddle number OCR engine could not start (${combined}). Free OCR will be used instead.`
        );
        finalError.name = 'PaddleOcrUnavailableError';
        throw finalError;
      }
    }
  })();

  enginePromise = pending.catch((error) => {
    // Keep the rejected promise: later scans must not reload the model on
    // every camera frame. Use retryPaddleOcr() for an explicit safe retry.
    enginePromise = Promise.reject(error);
    enginePromise.catch(() => {
      // Handled by callers; this only avoids an unhandled rejection warning.
    });
    throw error;
  });
  enginePromise.catch(() => {
    // Handled by callers; this only avoids an unhandled rejection warning.
  });
  return enginePromise;
}

/**
 * Start loading the shared number OCR engine while the camera opens. A failed
 * load stays failed until the user taps the explicit retry in Diagnostics.
 */
export function warmPaddleOcr(): void {
  if (!isPaddleOcrConfigured()) return;
  if (enginePromise || engineStatus.state !== 'idle') return;
  void getPaddleOcr().catch(() => {
    // The normal scan path reports the real error or uses free OCR fallback.
  });
}

/** True while scanning may try the number OCR engine (idle, loading or ready). */
export function isPaddleOcrUsable(): boolean {
  return engineStatus.state !== 'error';
}

/** Explicit user retry from Local Diagnostics. Old engine is dropped. */
export function retryPaddleOcr(): void {
  const profile = getOcrModelProfile();
  enginePromise = null;
  engineMode = 'worker';
  const keepAttempts = engineStatus.attempts.slice(-6);
  engineStatus = {
    ...initialStatus(profile),
    attempts: keepAttempts,
  };
  predictQueue = Promise.resolve();
  for (const listener of statusListeners) {
    try {
      listener();
    } catch {
      // A listener must not break the retry.
    }
  }
}

/** Where the shared engine is running. */
export function getPaddleOcrMode(): PaddleOcrMode {
  return engineMode;
}

/** True when the PaddleOCR.js files can be reached from this page. */
export function isPaddleOcrConfigured(): boolean {
  return typeof window !== 'undefined' && typeof WebAssembly !== 'undefined' && typeof Worker !== 'undefined';
}

/** Read all text lines from one prepared image or canvas with PaddleOCR. */
export async function recognizeWithPaddle(
  source: ImageSource,
  options: { onProgress?: (message: string) => void } = {}
): Promise<PaddleOcrRead> {
  if (engineStatus.state === 'error') {
    throw new Error(
      `Paddle number OCR is unavailable on this device (${engineStatus.error ?? 'unknown error'}). Retry it from Diagnostics, or use free OCR.`
    );
  }
  const task = predictQueue.then(async (): Promise<PaddleOcrRead> => {
    options.onProgress?.('Loading the number OCR engine…');
    const engine = await getPaddleOcr();
    options.onProgress?.('Reading the small collector number…');
    const startedAt = performance.now();
    let results: OcrResult[];
    try {
      results = (await engine.predict(source)) as OcrResult[];
    } catch (error) {
      const message = errorText(error);
      const memory = looksLikeMemoryError(message);
      const failures = engineStatus.predictFailures + 1;
      setEngineStatus({
        predictFailures: failures,
        lastBackend: null,
        ...(memory || failures >= 2
          ? {
              state: 'error' as const,
              error: `Number OCR failed while reading: ${message}`,
              memoryFailure: memory || engineStatus.memoryFailure,
            }
          : {}),
      });
      throw error;
    }
    const readMs = Math.round(performance.now() - startedAt);
    const result = results[0];
    const lines: PaddleOcrLine[] = (result?.items ?? []).map((item) => ({
      text: item.text,
      score: item.score,
      polygon: item.poly.map((point) => ({ x: point[0], y: point[1] })),
    }));
    const backend = result?.runtime?.detProvider ?? 'wasm';
    setEngineStatus({
      lastReadMs: readMs,
      lastBackend: backend,
      predictCount: engineStatus.predictCount + 1,
    });
    return {
      lines,
      text: lines.map((line) => line.text).join('\n'),
      detMs: Math.round(result?.metrics?.detMs ?? 0),
      recMs: Math.round(result?.metrics?.recMs ?? 0),
      totalMs: Math.round(result?.metrics?.totalMs ?? 0),
      backend,
      readMs,
    };
  });
  predictQueue = task.catch(() => {
    // Keep the queue usable after a failed read.
  });
  return task;
}

/** Test hook: forget the cached engine and all status. */
export function resetPaddleOcrForTests(): void {
  enginePromise = null;
  engineMode = 'worker';
  predictQueue = Promise.resolve();
  engineStatus = initialStatus(getOcrModelProfile());
  for (const listener of statusListeners) listener();
}
