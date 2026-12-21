import { describe, expect, it } from 'vitest';
import { scoreCardShape } from '@/lib/cardDetect';
import { verifyIdentification } from '@/lib/multiScan';
import type { IdentifiedCard, OcrParse } from '@/types';

function candidate(overrides: Partial<IdentifiedCard> = {}): IdentifiedCard {
  return {
    key: 'en:base1-4',
    id: 'base1-4',
    name: 'Charizard',
    localId: '4',
    language: 'en',
    tcgdexLanguage: 'en',
    imageBase: 'https://assets.tcgdex.net/en/base/base1/4',
    setName: 'Base Set',
    setId: 'base1',
    setOfficial: 102,
    setTotal: 102,
    rarity: 'Rare Holo',
    rarityLabel: 'Rare Holo',
    rarityCode: 'Rare Holo',
    category: 'Pokemon',
    setCode: 'BS',
    variants: [],
    matchScore: 0.95,
    matchReasons: ['name matches', 'number matches'],
    confidence: 'high',
    matchNameScore: 0.96,
    matchNumberScore: 1,
    artworkScore: 0.86,
    matchTotalMatched: true,
    ...overrides,
  };
}

function parse(overrides: Partial<OcrParse> = {}): OcrParse {
  return {
    rawTop: 'Charizard',
    rawBottom: '4/102',
    cleanedLines: ['Charizard'],
    nameQueries: ['Charizard'],
    number: { localId: '4', total: '102', raw: '4/102' },
    script: 'latin',
    languageScores: {},
    explicitLanguage: null,
    suggestedLanguage: 'en',
    setCodeCandidates: [],
    rarityHints: [],
    debug: [],
    ...overrides,
  };
}

describe('single-photo card shape gate', () => {
  it('accepts a 63:88 card-shaped object', () => {
    const fit = scoreCardShape({ area: 52500, major: 310, minor: 222, imageArea: 540000 });
    expect(fit.valid).toBe(true);
    expect(fit.aspect).toBeCloseTo(0.716, 2);
    expect(fit.score).toBeGreaterThan(0.6);
  });

  it('rejects landscape, tiny and non-rectangular shapes', () => {
    expect(scoreCardShape({ area: 52500, major: 222, minor: 310, imageArea: 540000 }).valid).toBe(false);
    expect(scoreCardShape({ area: 800, major: 30, minor: 21, imageArea: 540000 }).valid).toBe(false);
    expect(scoreCardShape({ area: 20000, major: 310, minor: 222, imageArea: 540000 }).valid).toBe(false);
  });

  it('keeps a slightly occluded card shape valid when fill stays above the gate', () => {
    const fit = scoreCardShape({ area: 44000, major: 310, minor: 222, imageArea: 540000 });
    expect(fit.fillRatio).toBeGreaterThan(0.62);
    expect(fit.valid).toBe(true);
  });
});

describe('Pass 6 independent verification', () => {
  it('verifies a high-confidence match when text, number and artwork agree', () => {
    const outcome = verifyIdentification([candidate(), candidate({ key: 'en:base1-5', id: '5', name: 'Blastoise', matchScore: 0.6, confidence: 'low' })], parse());
    expect(outcome.status).toBe('verified');
    expect(outcome.selectedKey).toBe('en:base1-4');
    expect(outcome.conflicts).toHaveLength(0);
  });

  it('downgrades a high-confidence match when artwork similarity is low', () => {
    const outcome = verifyIdentification([candidate({ artworkScore: 0.18 })], parse());
    expect(outcome.status).toBe('needs-review');
    expect(outcome.selectedKey).toBeNull();
    expect(outcome.conflicts.join(' ')).toMatch(/Visual similarity is low/i);
  });

  it('downgrades when the read collector number disagrees with the candidate', () => {
    const outcome = verifyIdentification(
      [candidate({ localId: '25', matchNumberScore: 0.4 })],
      parse({ number: { localId: '4', total: '102', raw: '4/102' } })
    );
    expect(outcome.status).toBe('needs-review');
    expect(outcome.selectedKey).toBeNull();
    expect(outcome.conflicts.join(' ')).toMatch(/does not agree/i);
  });

  it('flags artwork disagreement when OCR is uncertain and artwork prefers another candidate', () => {
    const top = candidate({ key: 'en:base1-4', id: '4', name: 'Charizard', matchNameScore: 0.5, matchNumberScore: 0.5, artworkScore: 0.35, confidence: 'medium', matchScore: 0.7 });
    const visual = candidate({ key: 'en:base1-5', id: '5', name: 'Blastoise', artworkScore: 0.9, confidence: 'low', matchScore: 0.5 });
    const outcome = verifyIdentification([top, visual], parse({ number: null }));
    expect(outcome.status).toBe('needs-review');
    expect(outcome.conflicts.join(' ')).toMatch(/Visual comparison points to Blastoise/i);
  });

  it('never auto-selects a medium-confidence candidate and never selects a low-confidence one', () => {
    const medium = verifyIdentification([candidate({ confidence: 'medium', matchScore: 0.72 })], parse());
    expect(medium.status).toBe('needs-review');
    expect(medium.selectedKey).toBeNull();
    expect(medium.autoKey).toBe('en:base1-4');

    const low = verifyIdentification([candidate({ confidence: 'low', matchScore: 0.41, matchNameScore: 0.3, matchNumberScore: 0.5 })], parse());
    expect(low.status).toBe('unidentified');
    expect(low.selectedKey).toBeNull();
    expect(low.autoKey).toBeNull();
  });

  it('marks an empty candidate list as unidentified', () => {
    const outcome = verifyIdentification([], null);
    expect(outcome.status).toBe('unidentified');
    expect(outcome.selectedKey).toBeNull();
  });

  it('never auto-verifies a visual-only match with unreadable text', () => {
    const visualOnly = candidate({
      confidence: 'medium',
      matchScore: 0.64,
      matchNameScore: 0.1,
      matchNumberScore: 0.5,
      artworkScore: null,
      visualScore: 0.96,
      matchTotalMatched: false,
    });
    const outcome = verifyIdentification([visualOnly], parse({ nameQueries: [], number: null }));
    expect(outcome.status).toBe('needs-review');
    expect(outcome.selectedKey).toBeNull();
    expect(outcome.autoKey).toBe('en:base1-4');
  });

  it('downgrades a high-confidence text match when the visual score is weak', () => {
    const outcome = verifyIdentification([candidate({ visualScore: 0.35, artworkScore: 0.8 })], parse());
    expect(outcome.status).toBe('needs-review');
    expect(outcome.selectedKey).toBeNull();
    expect(outcome.conflicts.join(' ')).toMatch(/visual match is not strong enough/i);
  });
});
