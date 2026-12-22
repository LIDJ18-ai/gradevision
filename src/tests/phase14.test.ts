import { describe, expect, it } from 'vitest';
import { isMergedEnvelope, isWeakBorderQuad, type Point } from '@/lib/cardDetect';
import { nameQueryScore } from '@/lib/catalogueIndex';
import { verifyIdentification } from '@/lib/multiScan';
import { extractNameQueries, foldText, nameSimilarity, parseOcr } from '@/lib/ocrParse';
import type { IdentifiedCard, OcrParse } from '@/types';

const quad = (corners: Array<[number, number]>): Point[] => corners.map(([x, y]) => ({ x, y }));

const fullCard = quad([
  [395, 1257],
  [395, 738],
  [1120, 750],
  [1120, 1270],
]);
const smallInner = quad([
  [551, 463],
  [724, 379],
  [842, 620],
  [669, 705],
]);

describe('Phase 14 false-detection border gate', () => {
  it('rejects the measured hand/wrist and table-fragment edge quads', () => {
    // Measured on px-9343494 (hand) and px-9661254 (table fragment).
    expect(isWeakBorderQuad(0.78, [1, 0.87, 0.23, 0.81])).toBe(true);
    expect(isWeakBorderQuad(0.8, [0.62, 0.77, 0.69, 0.2])).toBe(true);
  });

  it('keeps real partial and strong cards with the same weak side', () => {
    // Measured real cards: px-9661252 Japanese inner card, px-9661254 partial
    // card 2, px-9661254 card 1 and px-9661256 card 1.
    expect(isWeakBorderQuad(0.81, [0.97, 0.73, 0.49, 0.98])).toBe(false);
    expect(isWeakBorderQuad(0.79, [0.38, 0.37, 1, 0.87])).toBe(false);
    expect(isWeakBorderQuad(0.83, [0.08, 0.92, 0.52, 0.51])).toBe(false);
    expect(isWeakBorderQuad(0.84, [0.88, 0.84, 0.08, 0.94])).toBe(false);
  });

  it('does not treat a smaller partial quad as the merged envelope of a larger card', () => {
    const cards = [
      { corners: smallInner, center: { x: 696, y: 542 }, detectionScore: 0.81 },
      { corners: fullCard, center: { x: 757, y: 1004 }, detectionScore: 0.99 },
    ];
    expect(isMergedEnvelope(cards[0], cards)).toBe(false);
  });
});

describe('Phase 14 Japanese name matching', () => {
  it('preserves Japanese voiced kana when folding text', () => {
    expect(foldText('リザード')).toContain('ザ');
    expect(foldText('リザード')).toContain('ド');
    expect(foldText('Café')).toBe('cafe');
  });

  it('does not make リサート equal to リザード after folding', () => {
    expect(nameQueryScore('リサート', 'リザード')).toBeLessThan(0.8);
    expect(nameQueryScore('わるいリザサー', 'わるいリザードン')).toBe(0.86);
    expect(nameQueryScore('わるいリザサー', 'わるいリザード')).toBe(0.86);
  });

  it('accepts a shared leading kana run as partial evidence only', () => {
    expect(nameSimilarity(['わるいリザサー'], 'わるいリザード')).toBe(0.8);
    expect(nameSimilarity(['わるいリザサー'], 'わるいリザードン')).toBe(0.8);
    expect(nameSimilarity(['らるいリサートシら森林モッスす'], 'わるいリザードン')).toBe(0);
    expect(nameQueryScore('らるいリサートシら森林モッスす', 'わるいリザードン')).toBe(0);
  });

  it('keeps garbage OCR as invalid queries and keeps the Japanese fragment', () => {
    const parse = parseOcr({
      topText: 'らるいリサートシら森林モッスす\n言、 わるいリザサー\nわるいリザサー',
      bottomText: '',
      confidence: 75,
    });
    expect(parse.script).toBe('japanese');
    expect(parse.suggestedLanguage).toBe('ja');
    expect(parse.nameQueries).toContain('わるいリザサー');
    expect(extractNameQueries(['わるいリザサー'])).toContain('わるいリザサー');
  });
});

function fakeCandidate(overrides: Partial<IdentifiedCard>): IdentifiedCard {
  return {
    key: 'ja:PMCG4-017',
    id: 'PMCG4-017',
    language: 'ja',
    tcgdexLanguage: 'ja',
    name: 'わるいリザードン',
    setName: 'ロケット団',
    localId: '017',
    setOfficial: null,
    setTotal: null,
    setCode: null,
    setId: 'PMCG4',
    imageBase: '',
    rarity: null,
    matchScore: 0.64,
    matchReasons: [],
    matchNameScore: 0.8,
    matchNumberScore: 0.5,
    matchTotalMatched: false,
    artworkScore: null,
    layoutScore: null,
    visualScore: null,
    printingScore: null,
    setSymbolScore: null,
    confidence: 'low',
    ...overrides,
  } as IdentifiedCard;
}

const japaneseParse: OcrParse = {
  rawTop: 'わるいリザサー',
  rawBottom: '',
  cleanedLines: ['わるいリザサー'],
  nameQueries: ['わるいリザサー'],
  number: null,
  script: 'japanese',
  languageScores: {},
  explicitLanguage: null,
  suggestedLanguage: 'ja',
  setCodeCandidates: [],
  rarityHints: [],
  debug: [],
};

describe('Phase 14 Japanese safety', () => {
  it('never verifies a partial Japanese title without a collector number', () => {
    const tie = [fakeCandidate({ key: 'ja:PMCG4-015', id: 'PMCG4-015', localId: '015', name: 'わるいリザード' }), fakeCandidate({})];
    const outcome = verifyIdentification(tie, japaneseParse);
    expect(outcome.status).not.toBe('verified');
    expect(['needs-review', 'unidentified']).toContain(outcome.status);
  });

  it('never lets a wrong collector number verify a Japanese printing', () => {
    const candidate = fakeCandidate({ matchScore: 0.95, matchNameScore: 0.8, matchNumberScore: 0.08, confidence: 'low' });
    const parse: OcrParse = {
      ...japaneseParse,
      number: { localId: '015', total: '96', raw: '015/096' },
    };
    const outcome = verifyIdentification([candidate], parse);
    expect(outcome.status).not.toBe('verified');
  });

  it('requires a readable number for automatic verification even with a strong name', () => {
    const candidate = fakeCandidate({ matchScore: 0.7, matchNameScore: 1, matchNumberScore: 0.5, confidence: 'high' });
    const outcome = verifyIdentification([candidate], { ...japaneseParse, nameQueries: ['わるいリザードン'], cleanedLines: ['わるいリザードン'] });
    expect(outcome.status).not.toBe('verified');
    expect(outcome.conflicts.some((line) => /collector number was not read/i.test(line))).toBe(true);
  });
});
