import { describe, expect, it } from 'vitest';
import { cameraSelectionNotice, describeCameraTrack } from '@/lib/camera';
import { browserProfileLabel, modelCacheFromEntries, plainScanError } from '@/lib/diagnosticText';
import {
  decideFairCardAddition,
  emptyFairDuplicateState,
  FAIR_DUPLICATE_WINDOW_MS,
  observeFairFrame,
} from '@/lib/fairScan';

function fakeStream(track: { label?: string; facingMode?: string; muted?: boolean }) {
  return {
    getVideoTracks: () => [
      {
        label: track.label ?? '',
        muted: track.muted ?? false,
        readyState: 'live',
        getSettings: () => ({ facingMode: track.facingMode }),
      },
    ],
  } as unknown as MediaStream;
}

describe('Phase 16 camera selection notices', () => {
  it('recognises rear and front camera tracks without silently hiding a front camera', () => {
    const rear = fakeStream({ facingMode: 'environment', label: 'Back Camera' });
    expect(describeCameraTrack(rear)).toEqual({
      facingMode: 'environment',
      label: 'Back Camera',
      frontFacing: false,
    });
    expect(cameraSelectionNotice(rear)).toBeNull();

    const frontBySetting = fakeStream({ facingMode: 'user', label: 'Camera' });
    expect(cameraSelectionNotice(frontBySetting)).toMatch(/front camera is in use/i);

    const frontByLabel = fakeStream({ label: 'FaceTime HD Camera' });
    expect(describeCameraTrack(frontByLabel).frontFacing).toBe(true);
    expect(cameraSelectionNotice(frontByLabel)).toMatch(/front camera is in use/i);

    expect(cameraSelectionNotice(null)).toBeNull();
  });
});

describe('Phase 16 diagnostics text', () => {
  it('reads model cache state from resource timing entries', () => {
    const det = { name: 'https://example.test/ocr-models/PP-OCRv6_tiny_det.tar', transferSize: 0, encodedBodySize: 1200000 };
    const rec = { name: 'https://example.test/ocr-models/PP-OCRv6_tiny_rec.tar', transferSize: 0, decodedBodySize: 2400000 };
    expect(modelCacheFromEntries([det, rec])).toBe(true);
    expect(modelCacheFromEntries([{ ...det, transferSize: 2048 }, rec])).toBe(false);
    expect(modelCacheFromEntries([])).toBeNull();
    expect(modelCacheFromEntries([{ name: det.name, transferSize: 0, encodedBodySize: 0 }])).toBeNull();
  });

  it('turns raw technical errors into plain words', () => {
    expect(plainScanError(null)).toBe('None');
    expect(plainScanError('RuntimeError: out of memory')).toMatch(/ran out of memory/i);
    expect(plainScanError('TypeError: Failed to fetch traineddata')).toMatch(/could not load/i);
    expect(plainScanError('OCR worker model loading timed out after 45 s.')).toMatch(/took too long/i);
    expect(plainScanError('NotAllowedError: Permission denied')).toMatch(/Camera permission is blocked/i);
    expect(plainScanError('Unexpected internal stack trace 42')).toMatch(/scan failed/i);
  });

  it('describes iPhone Safari, Android Chrome and desktop browsers', () => {
    const iphone =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1';
    expect(browserProfileLabel(iphone, 'iPhone', 5)).toBe('iPhone · iOS 18.2 · Safari 18.2');
    const ipadDesktop =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
    expect(browserProfileLabel(ipadDesktop, 'MacIntel', 5)).toBe('iPad · Safari 18.0');
    const android =
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
    expect(browserProfileLabel(android, 'Linux armv8l', 5)).toBe('Android · Android 14 · Chrome 131.0.0.0');
    const desktop =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
    expect(browserProfileLabel(desktop, 'Win32', 0)).toBe('Windows · Chrome 131.0.0.0');
  });
});

describe('Phase 16 continuous scanning duplicate rules', () => {
  it('keeps one card blocked for a 15 second hold and accepts a rapid card change', () => {
    let state = emptyFairDuplicateState();
    const first = decideFairCardAddition('camera', state, 'en:base4-4', 1000);
    expect(first.blocked).toBe(false);
    state = first.state;

    // The same card stays visible for 15 seconds and is never added twice.
    expect(decideFairCardAddition('camera', state, 'en:base4-4', 16000).blocked).toBe(true);

    // A different card replaces it and is accepted at once.
    const second = decideFairCardAddition('camera', state, 'en:base4-2', 16001);
    expect(second.blocked).toBe(false);
    state = second.state;

    // A third quick card is also accepted.
    const third = decideFairCardAddition('camera', state, 'en:neo1-70', 16200);
    expect(third.blocked).toBe(false);
    state = third.state;

    // The last card that leaves the view is blocked only inside the short window.
    state = observeFairFrame(state, null);
    expect(decideFairCardAddition('camera', state, 'en:neo1-70', 16201).blocked).toBe(true);
    expect(decideFairCardAddition('camera', state, 'en:neo1-70', 16200 + FAIR_DUPLICATE_WINDOW_MS + 1).blocked).toBe(false);
  });
});
