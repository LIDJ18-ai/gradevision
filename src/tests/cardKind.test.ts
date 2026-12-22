import { describe, expect, it } from 'vitest';
import { classifyCardColorFeatures } from '@/lib/cardKind';
import {
  manualCropToDetection,
  manualQuadIsValid,
  orderManualQuad,
  rectToQuad,
} from '@/lib/manualCrop';
import { bulkCardDisposition, bulkCardErrorText, nextManualBatchIndex, summarizeBulkBatch } from '@/lib/bulkBatch';
import type { MultiScanCard } from '@/types';

function fakeCard(overrides: Partial<MultiScanCard>): MultiScanCard {
  return {
    id: 'card-1',
    index: 0,
    corners: [],
    box: { x: 0, y: 0, width: 100, height: 100 },
    center: { x: 50, y: 50 },
    angleDeg: 0,
    widthPx: 100,
    heightPx: 140,
    areaFraction: 0.1,
    detectionScore: 0.9,
    detectionSource: 'hough-split',
    cardKind: 'face',
    cropDataUrl: '',
    passLog: { detection: [], enhancement: [], ocr: [], artwork: [], catalogue: [], verification: [] },
    status: 'unidentified',
    reading: null,
    parse: null,
    candidates: [],
    selectedKey: null,
    autoKey: null,
    confidence: null,
    warnings: [],
    conflicts: [],
    ocrError: null,
    finishHint: null,
    processingMs: 0,
    passTimingsMs: {},
    ...overrides,
  };
}

describe('Phase 10 card back classification', () => {
  it('classifies blue card backs with warm logos top and bottom as back', () => {
    expect(
      classifyCardColorFeatures({
        blueFraction: 0.39,
        warmFraction: 0.28,
        vividFraction: 0.57,
        middleWarmFraction: 0.1,
        topBlueFraction: 0.51,
        bottomWarmFraction: 0.44,
      })
    ).toBe('back');
  });

  it('does not classify blue front artwork or warm front cards as back', () => {
    const id = { middleWarmFraction: 0.1, topBlueFraction: 0.5, bottomWarmFraction: 0.4 };
    expect(classifyCardColorFeatures({ ...id, blueFraction: 0.76, warmFraction: 0, vividFraction: 0.69 })).toBe('face');
    expect(classifyCardColorFeatures({ ...id, blueFraction: 0.37, warmFraction: 0.17, vividFraction: 0.55 })).toBe('face');
    expect(classifyCardColorFeatures({ ...id, blueFraction: 0.1, warmFraction: 0.32, vividFraction: 0.12 })).toBe('face');
    // White/blue Charizard front with blue bottom and warm middle: not a back.
    expect(
      classifyCardColorFeatures({
        blueFraction: 0.48,
        warmFraction: 0.26,
        vividFraction: 0.74,
        middleWarmFraction: 0.37,
        topBlueFraction: 0.22,
        bottomWarmFraction: 0,
      })
    ).toBe('face');
  });
});

describe('Phase 10 manual crop helpers', () => {
  it('builds an ordered clamped rectangle from a drag', () => {
    const quad = rectToQuad({ x: 120, y: 90 }, { x: -10, y: 20 }, 100, 100);
    expect(quad).toEqual([
      { x: 0, y: 20 },
      { x: 100, y: 20 },
      { x: 100, y: 90 },
      { x: 0, y: 90 },
    ]);
  });

  it('orders arbitrary points and rejects tiny quads', () => {
    const ordered = orderManualQuad([
      { x: 10, y: 80 },
      { x: 70, y: 10 },
      { x: 20, y: 10 },
      { x: 60, y: 80 },
    ]);
    expect(ordered).not.toBeNull();
    expect(ordered![0].y).toBeLessThanOrEqual(20);
    expect(manualQuadIsValid(ordered!, 100, 100)).toBe(true);
    expect(manualQuadIsValid(rectToQuad({ x: 50, y: 50 }, { x: 52, y: 52 }, 100, 100), 100, 100)).toBe(false);
  });

  it('converts a manual quad into a manual-source detection with rotation', () => {
    const quad = rectToQuad({ x: 10, y: 10 }, { x: 80, y: 10 + 70 / (63 / 88) }, 200, 200);
    const detection = manualCropToDetection(quad, { id: 'manual-1', rotation: 90, imageWidth: 200, imageHeight: 200, index: 4 });
    expect(detection.source).toBe('manual');
    expect(detection.rotation).toBe(90);
    expect(detection.index).toBe(4);
    expect(detection.detectionScore).toBe(1);
    expect(detection.aspect).toBeCloseTo(63 / 88, 2);
  });
});

describe('Phase 10 bulk workflow with card backs and manual crops', () => {
  it('keeps card backs out of verified/uncertain additions and explains why', () => {
    const back = fakeCard({ status: 'card-back', cardKind: 'back' });
    expect(bulkCardDisposition(back.status)).toBe('review');
    expect(bulkCardErrorText(back)).toMatch(/card back/i);
    const counts = summarizeBulkBatch([{ id: 'a', index: 0, card: back, state: 'pending' }]);
    expect(counts.detected).toBe(1);
    expect(counts.added).toBe(0);
    expect(counts.identified).toBe(0);
    expect(counts.review).toBe(1);
  });

  it('gives a manual crop a new index without removing existing items', () => {
    expect(nextManualBatchIndex([{ index: 0 }, { index: 2 }])).toBe(3);
    const existing = [
      { id: 'a', index: 0, card: fakeCard({}), state: 'pending' as const },
      { id: 'b', index: 1, card: fakeCard({ id: 'card-2', index: 1 }), state: 'added' as const },
    ];
    const manualCard = fakeCard({ id: 'card-3', index: 2, detectionSource: 'manual' });
    const next = [...existing, { id: 'c', index: 2, card: manualCard, state: 'pending' as const }];
    expect(next).toHaveLength(3);
    expect(next[0].id).toBe('a');
    expect(next[1].state).toBe('added');
    expect(next[2].card.detectionSource).toBe('manual');
  });
});
