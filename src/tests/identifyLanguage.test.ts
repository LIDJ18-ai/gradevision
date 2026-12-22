import { describe, expect, it } from 'vitest';
import type { OcrParse } from '@/types';
import { autoSearchLanguages } from '@/lib/identify';

function parse(overrides: Partial<OcrParse> = {}): OcrParse {
  return {
    rawTop: 'Pikachu',
    rawBottom: 'weakness 40/102',
    cleanedLines: ['Pikachu'],
    nameQueries: ['Pikachu'],
    number: null,
    script: 'latin',
    languageScores: { en: 4 },
    explicitLanguage: null,
    suggestedLanguage: 'en',
    setCodeCandidates: [],
    rarityHints: [],
    debug: [],
    ...overrides,
  };
}

describe('Language search order', () => {
  it('uses English by default for Latin-script cards', () => {
    expect(autoSearchLanguages(parse())).toEqual(['en']);
  });

  it('tries a clearly detected Latin-script language first, with English second', () => {
    expect(
      autoSearchLanguages(
        parse({
          suggestedLanguage: 'de',
          languageScores: { de: 6, en: 1 },
        })
      )
    ).toEqual(['de', 'en']);
    expect(
      autoSearchLanguages(
        parse({
          suggestedLanguage: 'fr',
          languageScores: { fr: 5, en: 2 },
        })
      )
    ).toEqual(['fr', 'en']);
  });

  it('does not switch to another Latin language on a weak or tied hint', () => {
    expect(autoSearchLanguages(parse({ suggestedLanguage: 'de', languageScores: { de: 2, en: 1 } }))).toEqual(['en']);
    expect(autoSearchLanguages(parse({ suggestedLanguage: 'de', languageScores: { de: 3, en: 3 } }))).toEqual(['en']);
  });

  it('keeps non-Latin script languages separate', () => {
    expect(autoSearchLanguages(parse({ script: 'japanese', suggestedLanguage: 'ja' }))).toEqual(['ja']);
    expect(autoSearchLanguages(parse({ script: 'korean', suggestedLanguage: 'ko' }))).toEqual(['ko']);
    expect(autoSearchLanguages(parse({ script: 'cyrillic', suggestedLanguage: 'ru' }))).toEqual(['ru']);
    expect(autoSearchLanguages(parse({ script: 'han', suggestedLanguage: 'zh-tw' }))).toEqual(['zh-tw', 'zh-cn', 'ja']);
  });
});
