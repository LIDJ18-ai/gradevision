import { describe, expect, it } from 'vitest';
import type { MultiScanCard, MultiScanResult, PhotoInput } from '@/types';
import { cardBorderContrast, spansMultipleCleanCards } from '@/lib/cardDetect';
import { buildPhotoTrace } from '@/lib/photoTrace';
import {
  commitPendingPhoto,
  makePendingPhoto,
  makePhotoJob,
  sanitizePhotoJob,
} from '@/lib/photoQueue';
import { evaluatePhotoResult, resolvePhotoJobCard } from '@/lib/photoScanRules';
import { isLiveCameraTrack, isUsableCameraTrack } from '@/lib/camera';
import { manualCropToDetection } from '@/lib/manualCrop';

function photo(index = 1): PhotoInput {
  return {
    dataUrl: `data:image/jpeg;base64,PHASE18-${index}`,
    width: 1200,
    height: 1600,
    originalWidth: 3024,
    originalHeight: 4032,
    orientation: 'portrait',
    captureMethod: 'camera-canvas',
  };
}

function failedCard(): MultiScanCard {
  return {
    id: 'no-card-boundary',
    index: 0,
    corners: [],
    box: { x: 0, y: 0, width: 0, height: 0 },
    center: { x: 0, y: 0 },
    angleDeg: 0,
    widthPx: 0,
    heightPx: 0,
    areaFraction: 0,
    detectionScore: 0,
    detectionSource: 'none',
    detectionFailed: true,
    cropDataUrl: '',
    passLog: { detection: [], enhancement: [], ocr: [], artwork: [], catalogue: [], verification: [] },
    status: 'unidentified',
    reading: null,
    parse: null,
    candidates: [],
    selectedKey: null,
    autoKey: null,
    confidence: 'low',
    warnings: [
      'No card boundary was found in this photograph. OCR was skipped so a carpet-only crop is never analyzed. Draw a crop around the card to identify it.',
    ],
    conflicts: [],
    ocrError: null,
    finishHint: null,
    processingMs: 12,
    passTimingsMs: { detect: 12, enhance: 0, ocr: 0, catalogue: 0, verify: 0 },
  };
}

function failedResult(): MultiScanResult {
  return {
    id: 'result-none',
    createdAt: '2026-01-01T00:00:00.000Z',
    photo: photo(9),
    overlayDataUrl: 'data:image/jpeg;base64,OVERLAY',
    cards: [failedCard()],
    totalFound: 0,
    discardedCandidates: 0,
    method: 'none',
    totalMs: 12,
    warnings: [failedCard().warnings[0]],
    debug: ['DETECT_MS=11', 'TOTAL_MS=12', 'NO_CARD_BOUNDARY=no reliable card outline; OCR skipped so a carpet crop is never analyzed'],
  };
}

describe('Phase 18 photo pipeline root-cause regressions', () => {
  it('rejects carpet texture as a card boundary and accepts a real card edge', () => {
    const width = 140;
    const height = 180;
    const data = new Uint8ClampedArray(width * height * 4);
    let seed = 123456789;
    const random = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0xffffffff;
    };
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        const noise = Math.round((random() - 0.5) * 36);
        const insideCard = x >= 35 && x <= 105 && y >= 25 && y <= 155;
        // Beige carpet with visible fibre noise. The card is a pink/purple block.
        data[i] = insideCard ? 225 + noise * 0.2 : 196 + noise;
        data[i + 1] = insideCard ? 92 + noise * 0.2 : 168 + noise;
        data[i + 2] = insideCard ? 156 + noise * 0.2 : 128 + noise;
        data[i + 3] = 255;
      }
    }
    const cardCorners = [
      { x: 35, y: 25 },
      { x: 105, y: 25 },
      { x: 105, y: 155 },
      { x: 35, y: 155 },
    ];
    const card = cardBorderContrast(data, width, height, cardCorners);
    expect(card.mean).toBeGreaterThan(0.75);
    expect(card.strongSides).toBe(4);
    // A random carpet-textured quad has no sustained colour step across its sides.
    const carpetCorners = [
      { x: 8, y: 8 },
      { x: 31, y: 8 },
      { x: 31, y: 38 },
      { x: 8, y: 38 },
    ];
    const carpet = cardBorderContrast(data, width, height, carpetCorners);
    expect(carpet.mean).toBeLessThan(0.28);
    expect(carpet.bestTwo).toBeLessThan(0.28);
  });

  it('does not treat two overlapping foreground fragments of one pale card as two cards', () => {
    const card = { source: 'hough-split' as const, box: { x: 0, y: 0, width: 300, height: 420 } };
    const overlappingFragments = [
      { x: 40, y: 40, width: 140, height: 180 },
      { x: 120, y: 160, width: 140, height: 180 },
    ];
    expect(spansMultipleCleanCards(card, overlappingFragments)).toBe(false);
    const twoSeparateCards = [
      { x: 10, y: 60, width: 110, height: 150 },
      { x: 170, y: 60, width: 110, height: 150 },
    ];
    expect(spansMultipleCleanCards(card, twoSeparateCards)).toBe(true);
  });

  it('never records a centred fallback crop or OCR input when no card boundary is found', () => {
    const trace = buildPhotoTrace({
      captureId: 'capture-1',
      fingerprint: '1200x1600:abcd:1234',
      photo: failedResult().photo,
      result: failedResult(),
      debug: true,
    });
    expect(trace.detection.method).toBe('none');
    expect(trace.detection.source).toBe('none');
    expect(trace.detection.confidence).toBe('none');
    expect(trace.detection.box).toEqual({ x: 0, y: 0, width: 0, height: 0 });
    expect(trace.perspective.succeeded).toBe(false);
    expect(trace.ocrInput.source).toBe('none');
    expect(trace.ocrInput.width).toBe(0);
    expect(trace.ocrInput.dataUrl).toBeUndefined();
    expect(trace.ocr.topText).toBe('');
    expect(trace.outcome.reason).toMatch(/OCR was skipped/);
    expect(trace.timingsMs.detect).toBe(11);
    expect(trace.captureId).toBe('capture-1');
  });

  it('keeps capture, polygon, crop, OCR input and candidates linked in the local trace', () => {
    const sourcePhoto = photo(3);
    const card = {
      ...failedCard(),
      id: 'card-1',
      detectionSource: 'hough-split' as const,
      detectionFailed: false,
      cropDataUrl: 'data:image/jpeg;base64,CARD-CROP',
      cropRotation: 90 as const,
      borderContrast: 0.99,
      corners: [
        { x: 452, y: 455 },
        { x: 901, y: 567 },
        { x: 745, y: 1195 },
        { x: 295, y: 1083 },
      ],
      box: { x: 295, y: 455, width: 606, height: 740 },
      detectionScore: 1,
      status: 'verified' as const,
      selectedKey: 'en:base4-4',
      reading: { topText: 'Charizard', bottomText: '4/130', confidence: 93 },
      candidates: [
        {
          key: 'en:base4-4',
          id: 'base4-4',
          name: 'Charizard',
          localId: '4',
          language: 'en' as const,
          tcgdexLanguage: 'en',
          imageBase: null,
          setName: 'Base Set 2',
          setId: 'base4',
          setOfficial: 130,
          setTotal: 130,
          rarity: 'Rare',
          rarityLabel: 'Rare',
          rarityCode: 'R',
          category: 'Pokemon',
          variants: [],
          matchScore: 1,
          matchReasons: ['Name and number agree.'],
          confidence: 'high' as const,
          matchNameScore: 1,
          matchNumberScore: 1,
          visualScore: 0.79,
          matchTotalMatched: true,
        },
      ],
      passTimingsMs: { detect: 0, enhance: 145, ocr: 7574, catalogue: 1907, verify: 4 },
    } satisfies MultiScanCard;
    const result: MultiScanResult = {
      id: 'result-card',
      createdAt: '2026-01-01T00:00:00.000Z',
      photo: sourcePhoto,
      overlayDataUrl: 'data:image/jpeg;base64,OVERLAY',
      cards: [card],
      totalFound: 1,
      discardedCandidates: 0,
      method: 'foreground',
      totalMs: 10512,
      warnings: [],
      debug: ['DETECT_MS=844', 'TOTAL_MS=10512'],
    };
    const trace = buildPhotoTrace({
      captureId: 'capture-3',
      fingerprint: '1200x1600:abcd:1234',
      photo: sourcePhoto,
      result,
      debug: true,
    });
    expect(trace.captureId).toBe('capture-3');
    expect(trace.detection.polygon).toHaveLength(4);
    expect(trace.detection.polygon[0]).toEqual({ x: 452, y: 455 });
    expect(trace.crop).toMatchObject({ x: 295, y: 455, width: 606, height: 740 });
    expect(trace.perspective.succeeded).toBe(true);
    expect(trace.perspective.rotation).toBe(90);
    expect(trace.perspective.outputWidth).toBe(1257);
    expect(trace.ocrInput.source).toBe('perspective-corrected-card');
    expect(trace.ocrInput.dataUrl).toBe('data:image/jpeg;base64,CARD-CROP');
    expect(trace.ocr.topText).toBe('Charizard');
    expect(trace.candidates[0]).toMatchObject({ name: 'Charizard', number: '4/130', score: 1 });
    expect(trace.outcome).toMatchObject({ status: 'verified', selectedKey: 'en:base4-4' });
    expect(trace.timingsMs).toMatchObject({ detect: 844, enhance: 145, ocr: 7574, catalogue: 1907, verify: 4, total: 10512 });
  });

  it('keeps a failed-detection job in needs review without a collection entry or price', () => {
    const job = makePhotoJob(photo(1), 1, 'upload', { id: 'job-failed', now: '2026-01-01T00:00:00.000Z' });
    const evaluated = evaluatePhotoResult(job, failedResult(), { condition: 'NM' });
    expect(evaluated.entries).toHaveLength(0);
    expect(evaluated.decisions).toHaveLength(1);
    expect(evaluated.decisions[0].status).toBe('needs-review');
    expect(evaluated.decisions[0].reason).toMatch(/No card boundary was found/);
    expect(evaluated.decisions[0].reason).toMatch(/OCR was skipped/);
    expect(evaluated.status).toBe('needs-review');
  });

  it('blocks adding a failed-detection job from the catalogue panel until a crop exists', () => {
    const job = makePhotoJob(photo(1), 1, 'upload', { id: 'job-failed' });
    job.result = failedResult();
    job.status = 'needs-review';
    const candidate = {
      key: 'en:base4-4',
      id: 'base4-4',
      name: 'Charizard',
      localId: '4',
      language: 'en' as const,
      tcgdexLanguage: 'en' as const,
      imageBase: null,
      setName: 'Base Set 2',
      setId: 'base4',
      setOfficial: 130,
      setTotal: 130,
      rarity: 'Rare',
      rarityLabel: 'Rare',
      rarityCode: 'R',
      category: 'Pokemon',
      variants: [],
      matchScore: 1,
      matchReasons: [],
      confidence: 'high' as const,
    };
    const resolved = resolvePhotoJobCard(job, 0, { candidate, confidence: 'confirmed', condition: 'NM' });
    expect(resolved.entry).toBeNull();
    expect(resolved.error).toMatch(/Draw a crop around the card first/);
  });

  it('uses one capture id from pending photo to queue job and keeps original photo metadata', () => {
    const pending = makePendingPhoto(photo(2), 'camera', '2026-01-01T00:00:05.000Z', 'capture-fixed-id');
    const added = commitPendingPhoto([], pending);
    expect(added.job.id).toBe('capture-fixed-id');
    expect(added.job.photo.dataUrl).toBe(pending.photo.dataUrl);
    expect(added.job.photo.originalWidth).toBe(3024);
    expect(added.job.photo.originalHeight).toBe(4032);
    const restored = sanitizePhotoJob(JSON.parse(JSON.stringify(added.job)));
    expect(restored?.id).toBe('capture-fixed-id');
    expect(restored?.photo.originalWidth).toBe(3024);
    expect(restored?.photo.originalHeight).toBe(4032);
    expect(restored?.photo.orientation).toBe('portrait');
    expect(restored?.photo.captureMethod).toBe('camera-canvas');
  });

  it('treats a muted live track as live so an iOS interruption does not kill the camera', () => {
    const stream = (state: string, muted: boolean) =>
      ({ getVideoTracks: () => [{ readyState: state, muted }] }) as unknown as MediaStream;
    expect(isLiveCameraTrack(stream('live', true))).toBe(true);
    expect(isLiveCameraTrack(stream('live', false))).toBe(true);
    expect(isLiveCameraTrack(stream('ended', false))).toBe(false);
    expect(isLiveCameraTrack(null)).toBe(false);
    expect(isUsableCameraTrack(stream('live', true))).toBe(false);
  });

  it('keeps manual crop rotation and source through the normal detection record', () => {
    const detection = manualCropToDetection(
      [
        { x: 100, y: 100 },
        { x: 420, y: 100 },
        { x: 420, y: 548 },
        { x: 100, y: 548 },
      ],
      { id: 'manual-1', rotation: 90, imageWidth: 1200, imageHeight: 1600 }
    );
    expect(detection.source).toBe('manual');
    expect(detection.rotation).toBe(90);
    expect(detection.corners).toHaveLength(4);
    expect(detection.box).toEqual({ x: 100, y: 100, width: 320, height: 448 });
  });
});
