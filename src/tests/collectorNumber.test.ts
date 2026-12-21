import { describe, expect, it } from 'vitest';
import {
  decideCollectorNumber,
  hasCloseReprintCandidate,
  parseCollectorNumberText,
  validateCollectorNumberForCandidate,
} from '@/lib/collectorNumber';
import { classifyPrintingEvidence, resolveSetSymbolEvidence } from '@/lib/setSymbol';
import { spansMultipleCleanCards } from '@/lib/cardDetect';
import type { IdentifiedCard } from '@/types';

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
    matchScore: 0,
    matchReasons: [],
    confidence: 'low',
    ...overrides,
  };
}

describe('collector-number parsing', () => {
  it('keeps printed leading zeros and reads fraction formats', () => {
    expect(parseCollectorNumberText('004/130')).toMatchObject({ localId: '004', total: '130' });
    expect(parseCollectorNumberText('87 / 130')).toMatchObject({ localId: '87', total: '130' });
    expect(parseCollectorNumberText('TG05/TG30')).toMatchObject({ localId: 'TG05', total: '30' });
  });

  it('reads promo numbers and rejects unrelated card text', () => {
    expect(parseCollectorNumberText('SWSH001')).toMatchObject({ localId: 'SWSH001', total: null });
    expect(parseCollectorNumberText('HP 120')).toBeNull();
    expect(parseCollectorNumberText('LV. 76 #6')).toBeNull();
    expect(parseCollectorNumberText('© 1995-2000 Wizards 4/130')).toBeNull();
    expect(parseCollectorNumberText('100 damage')).toBeNull();
    expect(parseCollectorNumberText('412/9999')).toBeNull();
  });

  it('accepts agreeing reads and rejects low-confidence or conflicting reads', () => {
    const good = { label: 'right', text: '004/130', confidence: 80, parsed: parseCollectorNumberText('004/130') };
    const rejected = decideCollectorNumber([good]);
    expect(rejected.accepted).toBe(true);
    expect(rejected.number?.localId).toBe('004');

    const low = decideCollectorNumber([{ ...good, confidence: 30 }]);
    expect(low.accepted).toBe(false);
    expect(low.number).toBeNull();

    const conflict = decideCollectorNumber([
      { ...good, confidence: 70 },
      { label: 'left', text: '004/102', confidence: 70, parsed: parseCollectorNumberText('004/102') },
    ]);
    expect(conflict.accepted).toBe(false);
    expect(conflict.number).toBeNull();
  });
});

describe('collector-number catalogue validation', () => {
  it('matches the same numbering with or without leading zeros and total', () => {
    const observed = parseCollectorNumberText('004/130');
    expect(validateCollectorNumberForCandidate(observed, candidate()).verdict).toBe('match');
    const promo = parseCollectorNumberText('TG05/TG30');
    expect(
      validateCollectorNumberForCandidate(promo, candidate({ localId: 'TG05', setOfficial: 30, setTotal: 30 })).verdict
    ).toBe('match');
  });

  it('reports a contradictory number or total instead of fixing it', () => {
    const wrongNumber = validateCollectorNumberForCandidate(parseCollectorNumberText('4/102'), candidate());
    expect(wrongNumber.verdict).toBe('conflict');
    const wrongTotal = validateCollectorNumberForCandidate(parseCollectorNumberText('4/102'), candidate({ setOfficial: 130 }));
    expect(wrongTotal.verdict).toBe('conflict');
  });

  it('detects close same-art reprint candidates for the focused number pass', () => {
    const a = candidate({ key: 'en:base4-4', id: 'base4-4', setId: 'base4' });
    const b = candidate({ key: 'en:lc-3', id: 'lc-3', setId: 'lc', localId: '3', setOfficial: 110 });
    const comparisons = new Map([
      ['en:base4-4', { visualScore: 0.94, artworkScore: 0.96 }],
      ['en:lc-3', { visualScore: 0.9, artworkScore: 0.92 }],
    ]);
    expect(
      hasCloseReprintCandidate({ topKey: 'en:base4-4', topVisual: 0.94, candidates: [a, b], comparisons })
    ).toBe(true);
    expect(hasCloseReprintCandidate({ topKey: 'en:base4-4', topVisual: 0.6, candidates: [a, b], comparisons })).toBe(false);
  });
});

describe('set-symbol evidence', () => {
  it('returns supporting evidence only for a clear winner', () => {
    const clear = resolveSetSymbolEvidence([
      { setId: 'base4', score: 0.86 },
      { setId: 'base1', score: 0.45 },
    ]);
    expect(clear).toMatchObject({ setId: 'base4', strength: 'supporting' });
    const tied = resolveSetSymbolEvidence([
      { setId: 'base4', score: 0.74 },
      { setId: 'lc', score: 0.7 },
    ]);
    expect(tied.setId).toBeNull();
    expect(tied.strength).toBe('weak');
    const low = resolveSetSymbolEvidence([{ setId: 'base4', score: 0.4 }]);
    expect(low.setId).toBeNull();
    expect(low.strength).toBe('none');
  });
});

describe('printing evidence classification', () => {
  const base = {
    visualScore: 0.94,
    artworkScore: 0.95,
    topArtworkScore: 0.95,
    topVisualScore: 0.94,
    topSetId: 'base4',
    topLocalId: '4',
  };
  it('classifies exact and wrong-printing outcomes', () => {
    expect(
      classifyPrintingEvidence({ ...base, candidateSetId: 'base4', candidateLocalId: '4', numberMatch: true })
    ).toBe('exact-printing');
    expect(
      classifyPrintingEvidence({ ...base, candidateSetId: 'lc', candidateLocalId: '3', numberMatch: false })
    ).toBe('correct-artwork-wrong-set');
    expect(
      classifyPrintingEvidence({ ...base, candidateSetId: 'base4', candidateLocalId: '3', numberMatch: false })
    ).toBe('correct-set-wrong-number');
    expect(
      classifyPrintingEvidence({ ...base, candidateSetId: 'other', candidateLocalId: '9', numberMatch: null })
    ).toBe('correct-artwork-wrong-set');
  });
});

describe('touching-card detection safety', () => {
  it('rejects a large edge box that spans several clean foreground cards', () => {
    const clean = [
      { x: 0, y: 0, width: 100, height: 140 },
      { x: 110, y: 0, width: 100, height: 140 },
    ];
    expect(spansMultipleCleanCards({ source: 'hough-split', box: { x: -5, y: -5, width: 220, height: 150 } }, clean)).toBe(true);
    expect(spansMultipleCleanCards({ source: 'hough-split', box: { x: 0, y: 0, width: 100, height: 140 } }, clean)).toBe(false);
    expect(spansMultipleCleanCards({ source: 'foreground', box: { x: -5, y: -5, width: 220, height: 150 } }, clean)).toBe(false);
  });
});
