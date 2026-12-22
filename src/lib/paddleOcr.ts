/**
 * Browser wrapper around the official PaddleOCR.js SDK (PP-OCRv6 small).
 *
 * Runs fully on the device with ONNX Runtime Web. The model archives, the
 * worker script and the ONNX Runtime WASM files are served from this app
 * (public/ocr-models and public/ort), so no API key, account or paid service
 * is used.
 *
 * The SDK runs in a dedicated Web Worker by default. That keeps the page and
 * the live camera stream responsive while the collector number is read. If
 * the worker cannot start, the same engine falls back to the main thread.
 * The engine loads once and is reused for later number reads.
 */
import type { ImageSource, OcrResult } from '@paddleocr/paddleocr-js';

type PaddleOcrInstance = { predict(input: unknown): Promise<OcrResult[]> };

export type PaddleOcrMode = 'worker' | 'main';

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
}

export type PaddleOcrEngineState = 'idle' | 'loading' | 'ready' | 'error';

export interface PaddleOcrStatus {
  state: PaddleOcrEngineState;
  /** Runtime used when the engine became ready. Null before that. */
  mode: PaddleOcrMode | null;
  /** Error that stopped the engine completely. */
  error: string | null;
  /** Why the worker was skipped and the main thread was used instead. */
  fallbackReason: string | null;
}

let enginePromise: Promise<PaddleOcrInstance> | null = null;
let engineMode: PaddleOcrMode = 'worker';
let engineStatus: PaddleOcrStatus = { state: 'idle', mode: null, error: null, fallbackReason: null };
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
  return error instanceof Error ? error.message : String(error);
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

async function createEngine(mode: PaddleOcrMode): Promise<PaddleOcrInstance> {
  const { PaddleOCR } = await import('@paddleocr/paddleocr-js');
  const options: Record<string, unknown> = {
    textDetectionModelName: 'PP-OCRv6_small_det',
    textDetectionModelAsset: { url: assetUrl('ocr-models/PP-OCRv6_small_det.tar') },
    textRecognitionModelName: 'PP-OCRv6_small_rec',
    textRecognitionModelAsset: { url: assetUrl('ocr-models/PP-OCRv6_small_rec.tar') },
    ortOptions: {
      backend: 'wasm',
      wasmPaths: assetUrl('ort/'),
      numThreads: 1,
      simd: true,
    },
  };
  if (mode === 'worker') {
    // The SDK's default worker URL points inside node_modules and did not
    // load with the Vite dev server. The same worker bundle is served from
    // public/ort so it works in dev and in the production build.
    options.worker = {
      createWorker: () =>
        new Worker(assetUrl('ort/paddle-worker.js'), {
          type: 'module',
          name: 'paddle-ocr',
        }),
    };
  }
  return PaddleOCR.create(options);
}

/**
 * Load the shared PP-OCRv6 small detector and recogniser. The first call
 * downloads about 31 MB of models and 24 MiB of WASM once; later calls reuse
 * the same engine. The browser HTTP cache and the SDK's own cache keep the
 * files on the device.
 */
export async function getPaddleOcr(): Promise<PaddleOcrInstance> {
  if (!enginePromise) {
    setEngineStatus({ state: 'loading', mode: null, error: null, fallbackReason: null });
    const pending = (async (): Promise<PaddleOcrInstance> => {
      try {
        const engine = await createEngine('worker');
        engineMode = 'worker';
        setEngineStatus({ state: 'ready', mode: 'worker', error: null });
        return engine;
      } catch (workerError) {
        // A device or browser without module worker support still scans.
        console.warn('[PaddleOCR] Worker start failed; using the main thread.', workerError);
        setEngineStatus({ fallbackReason: errorText(workerError) });
        const engine = await createEngine('main');
        engineMode = 'main';
        setEngineStatus({ state: 'ready', mode: 'main', error: null });
        return engine;
      }
    })();
    enginePromise = pending.catch((error) => {
      enginePromise = null;
      setEngineStatus({ state: 'error', mode: null, error: errorText(error) });
      throw error;
    });
  }
  return enginePromise;
}

/** Where the shared engine is running. */
export function getPaddleOcrMode(): PaddleOcrMode {
  return engineMode;
}

/** True when the PaddleOCR.js files can be reached from this page. */
export function isPaddleOcrConfigured(): boolean {
  return typeof window !== 'undefined' && typeof WebAssembly !== 'undefined';
}

/** Read all text lines from one prepared image or canvas with PaddleOCR. */
export async function recognizeWithPaddle(
  source: ImageSource,
  options: { onProgress?: (message: string) => void } = {}
): Promise<PaddleOcrRead> {
  options.onProgress?.('Loading the number OCR engine…');
  const engine = await getPaddleOcr();
  options.onProgress?.('Reading the small collector number…');
  const results = (await engine.predict(source)) as OcrResult[];
  const result = results[0];
  const lines: PaddleOcrLine[] = (result?.items ?? []).map((item) => ({
    text: item.text,
    score: item.score,
    polygon: item.poly.map((point) => ({ x: point[0], y: point[1] })),
  }));
  return {
    lines,
    text: lines.map((line) => line.text).join('\n'),
    detMs: Math.round(result?.metrics?.detMs ?? 0),
    recMs: Math.round(result?.metrics?.recMs ?? 0),
    totalMs: Math.round(result?.metrics?.totalMs ?? 0),
    backend: result?.runtime?.detProvider ?? 'unknown',
  };
}

/** Test hook: forget the cached engine. */
export function resetPaddleOcrForTests(): void {
  enginePromise = null;
  engineMode = 'worker';
  engineStatus = { state: 'idle', mode: null, error: null, fallbackReason: null };
  for (const listener of statusListeners) listener();
}
