import { describe, expect, it } from 'vitest';
import { OCR_CACHE_METHOD, OCR_CACHE_PATH, OCR_LANG_PATH, isOcrLoadFailure, resolveOcrAssetPaths } from '@/lib/ocrConfig';

describe('OCR asset configuration', () => {
  it('uses absolute same-origin URLs at the site root', () => {
    expect(resolveOcrAssetPaths('/', 'https://preview.example')).toEqual({
      workerPath: 'https://preview.example/tesseract/worker.min.js',
      corePath: 'https://preview.example/tesseract',
    });
  });

  it('keeps a production sub-path base', () => {
    expect(resolveOcrAssetPaths('/pokescan/', 'https://cards.example')).toEqual({
      workerPath: 'https://cards.example/pokescan/tesseract/worker.min.js',
      corePath: 'https://cards.example/pokescan/tesseract',
    });
  });

  it('normalises a missing trailing slash and empty base', () => {
    expect(resolveOcrAssetPaths('/pokescan', 'https://cards.example').workerPath).toBe(
      'https://cards.example/pokescan/tesseract/worker.min.js'
    );
    expect(resolveOcrAssetPaths(undefined, 'https://cards.example').corePath).toBe(
      'https://cards.example/tesseract'
    );
  });

  it('keeps fixed free language data and persistent cache settings', () => {
    expect(OCR_LANG_PATH).toBe('https://tessdata.projectnaptha.com/4.0.0');
    expect(OCR_CACHE_PATH).toBe('pokescan-ocr-v1');
    expect(OCR_CACHE_METHOD).toBe('write');
  });

  it('recognises network and worker load failures', () => {
    expect(isOcrLoadFailure("Failed to execute 'importScripts': NetworkError")).toBe(true);
    expect(isOcrLoadFailure('Failed to fetch')).toBe(true);
    expect(isOcrLoadFailure('loading language traineddata failed')).toBe(true);
    expect(isOcrLoadFailure('Some parsing bug')).toBe(false);
  });
});
