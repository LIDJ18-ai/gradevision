import { describe, expect, it } from 'vitest';
import {
  isMergedEnvelope,
  quadOverlapFraction,
  shouldKeepMultiCardCandidate,
  type Point,
} from '@/lib/cardDetect';
import { normalizeJapaneseTitle, tightNumberCropBox } from '@/lib/cardReader';
import { shouldRunJapaneseReader } from '@/lib/multiScan';
import { extractNameQueries, parseOcr } from '@/lib/ocrParse';

const quad = (corners: Array<[number, number]>): Point[] => corners.map(([x, y]) => ({ x, y }));

// Measured quads from the physical fanned photo px-9661252 (1600 x 1067).
const front = quad([
  [996, 359],
  [1273, 546],
  [1028, 954],
  [737, 758],
]);
const gxBehind = quad([
  [752, 349],
  [1040, 364],
  [1019, 767],
  [731, 752],
]);
const japaneseBehind = quad([
  [750, 193],
  [996, 359],
  [766, 714],
  [514, 556],
]);
const frontArtFrame = quad([
  [880, 538],
  [996, 359],
  [1240, 523],
  [1126, 698],
]);

describe('Phase 13 multi-card detection geometry', () => {
  it('keeps a separate overlapped card that shares part of the front card quad', () => {
    // GX behind the front card overlaps its quad by about 56%, not 100%.
    expect(quadOverlapFraction(front, gxBehind)).toBeGreaterThan(0.5);
    expect(quadOverlapFraction(front, gxBehind)).toBeLessThan(0.62);
    expect(quadOverlapFraction(front, japaneseBehind)).toBeLessThan(0.1);
  });

  it('treats an inner artwork frame as a duplicate of its card', () => {
    expect(quadOverlapFraction(front, frontArtFrame)).toBeCloseTo(1, 1);
  });

  it('trusts a distinct 0.79-0.91 edge quad of a partially covered card', () => {
    const cards = [
      { corners: front, center: { x: 1008, y: 654 }, detectionScore: 0.96, source: 'hough-split' as const },
      { corners: gxBehind, center: { x: 885, y: 558 }, detectionScore: 0.89, source: 'hough-split' as const },
      { corners: japaneseBehind, center: { x: 756, y: 455 }, detectionScore: 0.79, source: 'hough-split' as const },
    ];
    expect(shouldKeepMultiCardCandidate(cards[1], cards)).toBe(true);
    expect(shouldKeepMultiCardCandidate(cards[2], cards)).toBe(true);
    // A weak edge quad below the threshold is still not trusted.
    expect(shouldKeepMultiCardCandidate({ ...cards[2], detectionScore: 0.7 }, cards)).toBe(false);
  });

  it('rejects a merged envelope that contains two distinct cards', () => {
    const envelope = quad([
      [557, 476],
      [851, 100],
      [1347, 422],
      [1102, 830],
    ]);
    const cards = [
      { corners: envelope, center: { x: 964, y: 457 }, detectionScore: 0.72, source: 'hough-split' as const },
      { corners: front, center: { x: 1008, y: 654 }, detectionScore: 0.96, source: 'hough-split' as const },
      { corners: gxBehind, center: { x: 885, y: 558 }, detectionScore: 0.89, source: 'hough-split' as const },
    ];
    expect(isMergedEnvelope(cards[0], cards)).toBe(true);
    expect(shouldKeepMultiCardCandidate(cards[0], cards)).toBe(false);
  });
});

describe('Phase 13 Japanese reading', () => {
  it('joins glyph gaps and normalises half-width katakana in Japanese titles', () => {
    expect(normalizeJapaneseTitle('わるいリザー')).toBe('わるいリザー');
    expect(normalizeJapaneseTitle('わるい リザードン')).toBe('わるいリザードン');
    expect(normalizeJapaneseTitle('ｷﾘｻﾞｰﾄﾞﾝ')).toBe('キリザードン');
  });

  it('runs the Japanese reader when the Latin pass contains Japanese script', () => {
    const reading = {
      topText: 'わるいリザー',
      name: { text: 'わるいリザー', lines: ['わるいリザー'], queries: [], accepted: true, confidence: 70, debug: [] },
      number: {
        number: null,
        rawText: '',
        confidence: 0,
        accepted: false,
        reason: 'none',
        debug: [],
        side: null,
        box: null,
        contextText: '',
      },
    };
    expect(shouldRunJapaneseReader(reading)).toBe(true);
    const english = {
      ...reading,
      topText: 'Charizard',
      name: { ...reading.name, text: 'Charizard', lines: ['Charizard'] },
    };
    expect(shouldRunJapaneseReader(english)).toBe(false);
    const unidentified = {
      ...english,
      name: { ...english.name, accepted: false, lines: [] },
    };
    expect(shouldRunJapaneseReader(unidentified)).toBe(true);
  });

  it('keeps a Japanese title in the Japanese script search path', () => {
    const parse = parseOcr({ topText: 'わるいリザー', bottomText: '', confidence: 60 });
    expect(parse.script).toBe('japanese');
    expect(parse.nameQueries).toContain('わるいリザー');
    expect(extractNameQueries([normalizeJapaneseTitle('わるい リザー')])).toContain('わるいリザー');
  });
});

describe('Phase 13 mobile tight collector-number crop', () => {
  it('crops around the wide-band line and keeps the region inside the card', () => {
    // Box of the SV49/SV94 line measured on the mobile tiny profile.
    const box = tightNumberCropBox({ x0: 0.354, y0: 0.939, x1: 0.512, y1: 0.964 });
    expect(box.x0).toBeGreaterThan(0.28);
    expect(box.x0).toBeLessThan(0.36);
    expect(box.x1).toBeGreaterThan(0.5);
    expect(box.x1).toBeLessThan(0.58);
    expect(box.y0).toBeGreaterThanOrEqual(0.89);
    expect(box.y1).toBeLessThanOrEqual(1);
  });

  it('clamps a line near the card edge', () => {
    const box = tightNumberCropBox({ x0: 0.9, y0: 0.97, x1: 1, y1: 1 });
    expect(box.x1).toBeLessThanOrEqual(1);
    expect(box.y1).toBeLessThanOrEqual(1);
    expect(box.x0).toBeGreaterThanOrEqual(0);
    expect(box.y0).toBeGreaterThanOrEqual(0);
  });
});
