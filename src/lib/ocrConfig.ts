/**
 * Configuration shared by the browser OCR worker.
 *
 * The Tesseract worker runs in a Web Worker. Its core script is loaded with
 * importScripts(), so the worker and the core must both use absolute
 * same-origin URLs. Relative paths inside a blob worker are invalid, and a
 * hard-coded "/tesseract" breaks when the app is served from a sub-path.
 */
export const OCR_LANG_PATH = 'https://tessdata.projectnaptha.com/4.0.0';
/** IndexedDB key prefix used by Tesseract.js to cache traineddata between visits. */
export const OCR_CACHE_PATH = 'pokescan-ocr-v1';
export const OCR_CACHE_METHOD = 'write';

export interface OcrAssetPaths {
  workerPath: string;
  corePath: string;
}

/** Build absolute URLs from Vite's BASE_URL so dev preview and production builds both work. */
export function resolveOcrAssetPaths(baseUrl: string | undefined, origin: string): OcrAssetPaths {
  const rawBase = baseUrl && baseUrl.trim() ? baseUrl.trim() : '/';
  const root = new URL(rawBase.endsWith('/') ? rawBase : `${rawBase}/`, origin);
  const tesseractDir = new URL('tesseract/', root);
  return {
    workerPath: new URL('worker.min.js', tesseractDir).href,
    corePath: tesseractDir.href.replace(/\/$/, ''),
  };
}

/** True when an OCR error looks like a network or asset-loading failure. */
export function isOcrLoadFailure(message: string): boolean {
  return /importScripts|NetworkError|Failed to fetch|Load failed|traineddata|fetch|network|wasm/i.test(message);
}
