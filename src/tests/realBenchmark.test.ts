import { describe, expect, it } from 'vitest';
import type { IdentifiedCard, MultiScanCard, MultiScanResult } from '@/types';
import {
  BENCHMARK_DB_NAME,
  buildBenchmarkExportText,
  evaluateRealPhotoRun,
  latestRunPerPhoto,
  summarizeRealBenchmark,
  truthCardFromCandidate,
  type BenchmarkLabel,
  type BenchmarkTruthCard,
} from '@/lib/realBenchmark';

function truth(overrides: Partial<BenchmarkTruthCard> = {}): BenchmarkTruthCard {
  const base: BenchmarkTruthCard = {
    key: 'en:base4-4',
    language: 'en',
    id: 'base4-4',
    name: 'Charizard',
    setName: 'Base Set 2',
    expansion: 'Base Set 2',
    localId: '4',
    collectorNumber: '4',
    setOfficial: 130,
    setTotal: 130,
    ...overrides,
  };
  if (overrides.localId && overrides.collectorNumber == null) base.collectorNumber = overrides.localId;
  return base;
}

function candidate(overrides: Partial<IdentifiedCard> = {}): IdentifiedCard {
  return {
    key: 'en:base4-4',
    id: 'base4-4',
    name: 'Charizard',
    localId: '4',
    language: 'en',
    tcgdexLanguage: 'en',
    imageBase: null,
    setName: 'Base Set 2',
    setId: 'base4',
    setOfficial: 130,
    setTotal: 130,
    rarity: 'Rare Holo',
    category: 'Pokemon',
    variants: [],
    matchScore: 0.9,
    matchReasons: [],
    confidence: 'medium',
    ...overrides,
  };
}

function scanCard(index: number, candidates: IdentifiedCard[], overrides: Partial<MultiScanCard> = {}): MultiScanCard {
  return {
    id: `card-${index + 1}`,
    index,
    corners: [],
    box: { x: 0, y: 0, width: 100, height: 140 },
    center: { x: 50, y: 70 },
    angleDeg: 0,
    widthPx: 100,
    heightPx: 140,
    areaFraction: 0.2,
    detectionScore: 0.9,
    detectionSource: 'foreground',
    cropDataUrl: '',
    passLog: { detection: [], enhancement: [], ocr: [], artwork: [], catalogue: [], verification: [] },
    status: 'needs-review',
    reading: null,
    parse: null,
    candidates,
    selectedKey: null,
    autoKey: null,
    confidence: 'medium',
    warnings: [],
    conflicts: [],
    ocrError: null,
    finishHint: null,
    processingMs: 1500,
    passTimingsMs: { detect: 0, enhance: 100, ocr: 400, catalogue: 800, verify: 5 },
    ...overrides,
  };
}

function scanResult(cards: MultiScanCard[], totalMs = 2000, detectionMs = 120): MultiScanResult {
  return {
    id: 'scan-1',
    createdAt: '2026-12-21T10:00:00.000Z',
    photo: { dataUrl: '', width: 1000, height: 1500 },
    overlayDataUrl: '',
    cards,
    totalFound: cards.length,
    method: 'foreground',
    totalMs,
    warnings: [],
    debug: ['WORK=900x1350', `DETECT_MS=${detectionMs}`, `TOTAL_MS=${totalMs}`],
  };
}

function label(overrides: Partial<BenchmarkLabel> = {}): BenchmarkLabel {
  return {
    photoId: 'photo-1',
    kind: 'single',
    expectedCount: 1,
    cards: [truth()],
    verified: true,
    notes: '',
    updatedAt: '2026-12-21T10:00:00.000Z',
    ...overrides,
  };
}

describe('real-photo benchmark evaluation', () => {
  it('uses a separate private database name and never touches production storage', () => {
    expect(BENCHMARK_DB_NAME).toBe('pokescan-real-benchmark');
    expect(BENCHMARK_DB_NAME).not.toBe('pokescan');
  });

  it('records an exact single-card match with stage timings', () => {
    const run = evaluateRealPhotoRun(scanResult([scanCard(0, [candidate()], { status: 'verified' })]), label(), 'pikachu.jpg');
    expect(run.expectedCount).toBe(1);
    expect(run.detectedCount).toBe(1);
    expect(run.exactTop1).toBe(1);
    expect(run.exactTop3).toBe(1);
    expect(run.cards[0]).toMatchObject({
      detected: true,
      exactTop1: true,
      correctPokemon: true,
      correctExpansion: true,
      correctCollectorNumber: true,
      status: 'verified',
      visualMs: 800,
      ocrMs: 400,
    });
    expect(run.detectionMs).toBe(120);
    expect(run.totalMs).toBe(2000);
    expect(run.falseDetections).toBe(0);
    expect(run.missedCount).toBe(0);
  });

  it('reports a wrong single-card printing as wrong, not as missed plus false', () => {
    const wrong = candidate({ key: 'en:base1-4', id: 'base1-4', setName: 'Base Set', setId: 'base1', localId: '4' });
    const run = evaluateRealPhotoRun(scanResult([scanCard(0, [wrong])]), label(), 'charizard.jpg');
    expect(run.exactTop1).toBe(0);
    expect(run.cards[0].correctPokemon).toBe(true);
    expect(run.cards[0].correctExpansion).toBe(false);
    expect(run.missedCount).toBe(0);
    expect(run.falseDetections).toBe(0);
  });

  it('tracks expected, detected, missed, duplicate and false detections for multi-card photos', () => {
    const multi = label({
      kind: 'multi',
      expectedCount: 3,
      cards: [
        truth(),
        truth({ key: 'en:base4-2', id: 'base4-2', name: 'Blastoise', localId: '2' }),
        truth({ key: 'en:base4-10', id: 'base4-10', name: 'Mewtwo', localId: '10' }),
      ],
    });
    const cards = [
      scanCard(0, [candidate()]),
      scanCard(1, [candidate({ key: 'en:base4-2', id: 'base4-2', name: 'Blastoise', localId: '2' })]),
      // Second Charizard box is a duplicate detection.
      scanCard(2, [candidate()]),
      // Unknown card is a false detection.
      scanCard(3, [candidate({ key: 'en:swsh4-44', id: 'swsh4-44', name: 'Pikachu VMAX', setId: 'swsh4', setName: 'Vivid Voltage', localId: '44' })]),
    ];
    const run = evaluateRealPhotoRun(scanResult(cards, 3000, 150), multi, 'three.jpg');
    expect(run.expectedCount).toBe(3);
    expect(run.detectedCount).toBe(4);
    expect(run.matchedDetectedCount).toBe(2);
    expect(run.missedCount).toBe(1);
    expect(run.duplicateDetections).toBe(1);
    expect(run.falseDetections).toBe(1);
    expect(run.exactTop1).toBe(2);
    expect(run.cards[2].detected).toBe(false);
  });

  it('summarizes single and multi photos separately and uses the latest run per photo', () => {
    const first = evaluateRealPhotoRun(scanResult([scanCard(0, [candidate()])], 1000), label(), 'one.jpg');
    first.createdAt = '2026-12-21T10:00:00.000Z';
    const latest = evaluateRealPhotoRun(scanResult([scanCard(0, [candidate()])], 2400), label(), 'one.jpg');
    latest.createdAt = '2026-12-21T11:00:00.000Z';
    // Keep the time ordering fixed so the test does not depend on the clock.
    const multiLabel = label({
      photoId: 'photo-2',
      kind: 'multi',
      expectedCount: 2,
      cards: [truth(), truth({ key: 'en:base4-2', id: 'base4-2', name: 'Blastoise', localId: '2' })],
    });
    const multiRun = evaluateRealPhotoRun(
      scanResult([
        scanCard(0, [candidate()]),
        scanCard(1, [candidate({ key: 'en:bw6-7', id: 'bw6-7', name: 'Silcoon', setName: 'Dragons Exalted', setId: 'bw6', localId: '7' })]),
      ], 4000),
      multiLabel,
      'two.jpg'
    );
    const runs = [first, latest, multiRun];
    expect(latestRunPerPhoto(runs)).toHaveLength(2);
    const summary = summarizeRealBenchmark(runs);
    expect(summary.allRuns).toBe(3);
    expect(summary.latestPerPhoto).toBe(2);
    expect(summary.single.runs).toBe(1);
    expect(summary.single.exactPrintingAccuracy).toBe(1);
    expect(summary.single.averageTotalMs).toBe(2400);
    expect(summary.multi.runs).toBe(1);
    expect(summary.multi.exactTop1).toBe(1);
    expect(summary.multi.expected).toBe(2);
    expect(summary.multi.commonErrors.some((error) => error.label.includes('Silcoon'))).toBe(true);
    expect(summary.total.detectionRecall).toBeCloseTo(2 / 3);
  });

  it('exports labels and results without photo blobs', () => {
    const run = evaluateRealPhotoRun(scanResult([scanCard(0, [candidate()])]), label(), 'one.jpg');
    const text = buildBenchmarkExportText(
      [{ id: 'photo-1', fileName: 'one.jpg', mimeType: 'image/jpeg', size: 100, width: 10, height: 10, createdAt: '2026-12-21T10:00:00.000Z' }],
      [label()],
      [run]
    );
    const payload = JSON.parse(text);
    expect(payload.schema).toBe('pokescan-real-photo-benchmark-v1');
    expect(payload.notice).toMatch(/no photo blobs/i);
    expect(text).not.toContain('"blob"');
    expect(payload.latestRuns).toHaveLength(1);
    expect(payload.summary.single.exactPrintingAccuracy).toBe(1);
  });

  it('snapshots a catalogue candidate into an editable ground-truth card', () => {
    const snapshot = truthCardFromCandidate(candidate());
    expect(snapshot).toMatchObject({
      key: 'en:base4-4',
      name: 'Charizard',
      expansion: 'Base Set 2',
      collectorNumber: '4',
      localId: '4',
    });
    snapshot.expansion = 'Base Set 2 (edited note)';
    expect(snapshot.key).toBe('en:base4-4');
  });
});
