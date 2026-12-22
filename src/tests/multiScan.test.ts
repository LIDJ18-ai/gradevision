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

  it('adds a medium-confidence candidate automatically as uncertain, and never selects a low-confidence one', () => {
    const medium = verifyIdentification([candidate({ confidence: 'medium', matchScore: 0.72 })], parse());
    expect(medium.status).toBe('uncertain');
    expect(medium.selectedKey).toBe('en:base1-4');
    expect(medium.autoKey).toBe('en:base1-4');
    expect(medium.notes.join(' ')).toMatch(/Added automatically as uncertain/i);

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

  it('verifies a strong artwork match only when the exact printed number and set total also match', () => {
    const exactByNumber = candidate({
      matchNameScore: 0,
      matchNumberScore: 1,
      artworkScore: 0.82,
      visualScore: 0.82,
      matchTotalMatched: true,
      confidence: 'high',
    });
    const outcome = verifyIdentification(
      [exactByNumber, candidate({ key: 'en:dpp-DP16', id: 'DP16', name: 'Pikachu', confidence: 'low', matchScore: 0.5 })],
      parse({ nameQueries: [], cleanedLines: [], number: { localId: '70', total: '111', raw: '70/111' } })
    );
    expect(outcome.status).toBe('verified');
    expect(outcome.selectedKey).toBe('en:base1-4');

    // Strong artwork with no reliable collector number stays in review.
    const visualOnly = verifyIdentification(
      [candidate({ matchNameScore: 0, matchNumberScore: 0.5, artworkScore: 0.9, visualScore: 0.9, matchTotalMatched: false, confidence: 'high' })],
      parse({ nameQueries: [], cleanedLines: [], number: null })
    );
    expect(visualOnly.status).toBe('needs-review');
  });

  it('never auto-identifies a Mimikyu photo as Victreebel just because the OCR name is similar', () => {
    const wrongNameMatch = candidate({
      key: 'en:sv03-105',
      id: 'sv03-105',
      name: 'Victreebel',
      localId: '105',
      matchNameScore: 0.84,
      matchNumberScore: 0.5,
      artworkScore: 0.22,
      visualScore: 0.24,
      matchTotalMatched: false,
      confidence: 'high',
    });
    const realCard = candidate({
      key: 'en:sv03-106',
      id: 'sv03-106',
      name: 'Mimikyu',
      localId: '106',
      matchNameScore: 0.95,
      matchNumberScore: 1,
      artworkScore: 0.91,
      visualScore: 0.93,
      matchTotalMatched: true,
      confidence: 'high',
    });
    const outcome = verifyIdentification([wrongNameMatch, realCard], parse({ nameQueries: ['Mimikyu'], number: null }));
    expect(outcome.status).not.toBe('verified');
    expect(outcome.selectedKey).toBeNull();
    expect(outcome.conflicts.join(' ')).toMatch(/Visual similarity is low/i);
  });

  it('adds a unique artwork + name match as uncertain (never verified) when the collector number is unreadable', () => {
    const unique = candidate({
      key: 'en:neo1-70',
      id: 'neo1-70',
      name: 'Pikachu',
      localId: '70',
      setId: 'neo1',
      setName: 'Neo Genesis',
      setOfficial: 111,
      setTotal: 111,
      matchNameScore: 1,
      matchNumberScore: 0.5,
      artworkScore: 0.81,
      visualScore: 0.81,
      matchTotalMatched: false,
      confidence: 'high',
      matchScore: 0.88,
    });
    const runnerUp = candidate({
      key: 'en:dpp-DP16',
      id: 'DP16',
      name: 'Pikachu',
      localId: 'DP16',
      setId: 'dpp',
      setName: 'DP Black Star Promos',
      matchNameScore: 1,
      matchNumberScore: 0.5,
      artworkScore: 0.65,
      visualScore: 0.65,
      confidence: 'low',
      matchScore: 0.72,
    });
    const outcome = verifyIdentification([unique, runnerUp], parse({ number: null }));
    // Name and artwork alone are not enough to claim an exact match. The card
    // is added automatically as uncertain, and the missing number is reported.
    expect(outcome.status).toBe('uncertain');
    expect(outcome.status).not.toBe('verified');
    expect(outcome.selectedKey).toBe('en:neo1-70');
    expect(outcome.conflicts.some((line) => /collector number was not read/i.test(line))).toBe(true);
    expect(outcome.notes.join(' ')).toMatch(/uncertain/i);
  });

  it('keeps a same-artwork close reprint in review when no collector number was read, and verifies only when its number is confirmed', () => {
    const top = candidate({
      key: 'en:base4-10',
      id: 'base4-10',
      name: 'Mewtwo',
      localId: '10',
      setId: 'base4',
      setName: 'Base Set 2',
      setOfficial: 130,
      setTotal: 130,
      matchNameScore: 1,
      matchNumberScore: 0.5,
      artworkScore: 0.89,
      visualScore: 0.89,
      matchTotalMatched: false,
      confidence: 'high',
      matchScore: 0.9,
    });
    const reprint = candidate({
      key: 'en:base1-10',
      id: 'base1-10',
      name: 'Mewtwo',
      localId: '10',
      setId: 'base1',
      setName: 'Base Set',
      setOfficial: 102,
      setTotal: 102,
      matchNameScore: 1,
      matchNumberScore: 0.5,
      artworkScore: 0.85,
      visualScore: 0.85,
      matchTotalMatched: false,
      confidence: 'medium',
      matchScore: 0.86,
    });
    const noNumber = verifyIdentification([top, reprint], parse({ number: null }));
    expect(noNumber.status).toBe('needs-review');
    expect(noNumber.status).not.toBe('verified');
    expect(noNumber.selectedKey).toBeNull();
    expect(noNumber.autoKey).toBe('en:base4-10');
    expect(noNumber.conflicts.join(' ')).toMatch(/collector number was not read/i);
    expect(noNumber.conflicts.join(' ')).toMatch(/almost the same artwork/i);

    const confirmed = candidate({
      ...top,
      matchNumberScore: 1,
      matchTotalMatched: true,
      matchScore: 0.94,
    });
    const withNumber = verifyIdentification(
      [confirmed, reprint],
      parse({ number: { localId: '10', total: '130', raw: '10/130' } })
    );
    expect(withNumber.status).toBe('verified');
    expect(withNumber.selectedKey).toBe('en:base4-10');
  });

  it('does not auto-select a different printing of the same Pokemon when the collector number disagrees', () => {
    const wrongPrinting = candidate({
      key: 'en:base1-4',
      id: 'base1-4',
      name: 'Charizard',
      setId: 'base1',
      setName: 'Base Set',
      localId: '4',
      matchNameScore: 0.97,
      matchNumberScore: 0.25,
      artworkScore: 0.44,
      visualScore: 0.46,
      matchTotalMatched: false,
      confidence: 'high',
    });
    const outcome = verifyIdentification([wrongPrinting], parse({ number: { localId: '125', total: '197', raw: '125/197' } }));
    expect(outcome.status).toBe('needs-review');
    expect(outcome.selectedKey).toBeNull();
    expect(outcome.conflicts.join(' ')).toMatch(/does not agree/i);
  });
});
