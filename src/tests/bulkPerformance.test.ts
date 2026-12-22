import { describe, expect, it } from 'vitest';
import { parseCompactSlashlessNumber } from '@/lib/collectorNumber';
import { numberLocalIds, scoreCandidate } from '@/lib/ocrParse';
import { cardProcessingConcurrency } from '@/lib/multiScan';
import type { OcrParse } from '@/types';

/**
 * Regression tests for the Phase 8 OCR speed and slash-less number fixes.
 * These are pure logic tests. They do not measure real OCR speed; browser
 * measurements are recorded in OCR_BENCHMARK.md.
 */

function parseWithNumber(localId: string, total: string | null, alternatives?: string[]): OcrParse {
  return {
    rawTop: 'Mewtwo',
    rawBottom: `${localId}/${total ?? ''}`,
    cleanedLines: ['Mewtwo'],
    nameQueries: ['Mewtwo'],
    number: {
      localId,
      total,
      raw: `${localId}/${total ?? ''}`,
      ...(alternatives ? { alternatives } : {}),
    },
    script: 'latin',
    languageScores: { en: 1 },
    explicitLanguage: null,
    suggestedLanguage: 'en',
    setCodeCandidates: [],
    rarityHints: [],
    debug: [],
  };
}

describe('slash-less compact collector numbers (Phase 8 regression)', () => {
  it('reads Paddle numbers with trailing decoration instead of rejecting them', () => {
    expect(parseCompactSlashlessNumber('4130*', 91)).toMatchObject({
      localId: '4',
      total: '130',
      slashless: true,
    });
    expect(parseCompactSlashlessNumber('20130*', 91)).toMatchObject({
      localId: '20',
      total: '130',
      alternatives: ['2'],
    });
    expect(parseCompactSlashlessNumber('101130 ★', 80)).toMatchObject({
      localId: '101',
      total: '130',
      alternatives: ['10'],
    });
  });

  it('does not invent a number from unrelated text or low confidence', () => {
    expect(parseCompactSlashlessNumber('76 6', 88)).toBeNull();
    expect(parseCompactSlashlessNumber('K338150', 58)).toBeNull();
    expect(parseCompactSlashlessNumber('LV.53 M150', 88)).toBeNull();
    expect(parseCompactSlashlessNumber('4130*', 40)).toBeNull();
    expect(parseCompactSlashlessNumber('999999', 90)).toBeNull();
  });

  it('keeps a 3-digit local number when the third digit is not a slash', () => {
    expect(parseCompactSlashlessNumber('125130', 80)).toMatchObject({
      localId: '125',
      total: '130',
    });
    expect(parseCompactSlashlessNumber('125130', 80)?.alternatives).toBeUndefined();
  });

  it('keeps both plausible local numbers for an ambiguous 6-digit read', () => {
    const reading = parseCompactSlashlessNumber('101130', 80);
    expect(reading?.localId).toBe('101');
    expect(reading?.alternatives).toEqual(['10']);
    expect(numberLocalIds(reading)).toEqual(['101', '10']);

    const impossibleLong = parseCompactSlashlessNumber('871130', 80);
    expect(impossibleLong?.localId).toBe('87');
    expect(impossibleLong?.alternatives).toBeUndefined();
  });

  it('lets catalogue evidence resolve an alternative local number', () => {
    const parse = parseWithNumber('101', '130', ['10']);
    const shortLocal = scoreCandidate(
      parse,
      { name: 'Mewtwo', localId: '10', language: 'en', setOfficial: 130, setTotal: 130 },
      0.95,
      'en'
    );
    const alternativeLocal = scoreCandidate(
      parse,
      { name: 'Mewtwo', localId: '101', language: 'en', setOfficial: 130, setTotal: 130 },
      0.55,
      'en'
    );
    const unrelated = scoreCandidate(
      parse,
      { name: 'Mewtwo', localId: '13', language: 'en', setOfficial: 130, setTotal: 130 },
      undefined,
      'en'
    );
    expect(shortLocal.numberScore).toBe(1);
    expect(shortLocal.totalMatched).toBe(true);
    expect(alternativeLocal.numberScore).toBe(1);
    expect(alternativeLocal.totalMatched).toBe(true);
    // Visual evidence still separates the two real printings.
    expect(shortLocal.score).toBeGreaterThan(alternativeLocal.score);
    expect(unrelated.numberScore).toBeLessThan(0.9);
    expect(unrelated.score).toBeLessThan(shortLocal.score);
  });
});

describe('multi-card concurrency limits (Phase 8 regression)', () => {
  it('uses one card at a time on phones and a small limit on desktop', () => {
    expect(cardProcessingConcurrency(0, false)).toBe(1);
    expect(cardProcessingConcurrency(1, false)).toBe(1);
    expect(cardProcessingConcurrency(3, false)).toBe(3);
    expect(cardProcessingConcurrency(10, false)).toBe(3);
    expect(cardProcessingConcurrency(10, true)).toBe(1);
  });
});
