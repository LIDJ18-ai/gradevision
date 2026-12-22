import { describe, expect, it } from 'vitest';
import type { OcrReading } from '@/types';
import { decideCollectorNumber } from '@/lib/collectorNumber';
import {
  cleanTitleLine,
  confidenceFor,
  extractCardNumber,
  extractNameQueries,
  extractSetCodeCandidates,
  localIdMatches,
  localIdSearchVariants,
  nameSimilarity,
  normalizeLocalId,
  normalizeSetCode,
  parseOcr,
  pickBestNumber,
  scoreCandidate,
} from '@/lib/ocrParse';

const PIKACHU_EN: OcrReading = {
  topText: 'Basic Pokémon\nPikachu 40 HP @\ngy 5 — :',
  bottomText:
    'Weakness Resistance Retreat cost\n© 1995, 96, 98, 99 Nintendo, Creatures, GAMEFREAK. © 1999 Wizards. 58/102 @',
  confidence: 64,
};

const CHARIZARD_EN: OcrReading = {
  topText: 'ae — 1307\nCharizard €X #330 ©)\n€; patton — iim',
  bottomText:
    'Pokémon ex rule When your Pokémon ex is Knocked Out, your opponent takes 2 Prize cards.\nWeakness Resistance Retreat\n125/197 R',
  confidence: 51,
};

const GLURAK_DE: OcrReading = {
  topText: 'Basis\nGlurak 180 KP\nFähigkeit',
  bottomText: 'Schwäche ×2 Resistenz Rückzugskosten 2 Entwickelt sich aus Glutexo 4/102',
  confidence: 70,
};

const CHARIZARD_JA: OcrReading = {
  topText: 'たねポケモン\nリザードンex 330HP',
  bottomText: '弱点 ×2 抵抗力 にげる 2 006/073 R',
  confidence: 72,
};

describe('OCR title cleanup', () => {
  it('removes card-type prefixes and HP noise', () => {
    expect(cleanTitleLine('Basic Pokémon')).toBe('');
    expect(cleanTitleLine('Stage 1 Nuzleaf 90 HP')).toBe('Nuzleaf');
    expect(cleanTitleLine('Pikachu 40 HP @')).toBe('Pikachu');
    expect(cleanTitleLine('Charizard €X #330')).toBe('Charizard');
    expect(cleanTitleLine('CharizardeX 330 HP')).toBe('Charizard ex');
    expect(cleanTitleLine('STAGES, CharizardeX A')).toBe('Charizard ex A');
    expect(cleanTitleLine('E Charizard(s EL > 4')).toBe('E Charizard');
    expect(extractNameQueries([cleanTitleLine('E Charizard(s EL')])).toContain('Charizard');
    expect(cleanTitleLine('Glurak 180 KP')).toBe('Glurak');
    expect(cleanTitleLine('Basis')).toBe('');
    expect(cleanTitleLine('Básico')).toBe('');
    expect(cleanTitleLine('Pokémon de base')).toBe('');
  });

  it('keeps real name parts such as ex, Mr. and Japanese suffixes in search queries', () => {
    expect(extractNameQueries(['Charizard ex'])).toContain('Charizard ex');
    expect(extractNameQueries(['Charizard ex'])).toContain('Charizard');
    expect(extractNameQueries(['Mr. Mime'])).toContain('Mr. Mime');
    expect(extractNameQueries(['Pikachu VMAX'])).toContain('Pikachu');
    expect(extractNameQueries(['リザードンex'])).toContain('リザードンex');
    expect(extractNameQueries(['リザードンex'])).toContain('リザードン');
  });

  it('drops leading OCR noise but keeps the specific form suffix', () => {
    const queries = extractNameQueries(['ie Charizard ex']);
    expect(queries[0]).toBe('Charizard ex');
    expect(queries).toContain('Charizard');
    expect(queries).not.toContain('ie');
  });

  it('skips vintage evolution instruction lines above the real card name', () => {
    const parse = parseOcr({
      topText: 'STAGE 2 Evolves from Charmeleon Put Charizard on the Stage 1 card\nA Charizard 120 HP',
      bottomText: '4/102',
      confidence: 80,
    });
    expect(parse.cleanedLines.join(' | ')).not.toContain('Charmeleon');
    expect(parse.nameQueries).toContain('Charizard');
    expect(parse.number).toMatchObject({ localId: '4', total: '102' });
  });
});

describe('OCR collector numbers', () => {
  it('reads standard, zero-padded and OCR-confused fractions', () => {
    expect(extractCardNumber('58/102 @')).toMatchObject({ localId: '58', total: '102' });
    expect(extractCardNumber('OBF EN 125 125/197')).toMatchObject({ localId: '125', total: '197' });
    expect(extractCardNumber('12O/15O')).toMatchObject({ localId: '120', total: '150' });
    expect(extractCardNumber('TG01/TG30')).toMatchObject({ localId: 'TG01', total: '30' });
    expect(extractCardNumber('UBF EN 4125/,197')).toMatchObject({ localId: '125', total: '197' });
    expect(extractCardNumber('25/7197')).toMatchObject({ localId: '25', total: '197' });
    expect(extractCardNumber('223/197')).toMatchObject({ localId: '223', total: '197' });
    expect(extractCardNumber('186/165')).toMatchObject({ localId: '186', total: '165' });
    expect(extractCardNumber('noise 7/4 then 125/197 FR')).toMatchObject({ localId: '125', total: '197' });
    expect(extractCardNumber('25/197 and 125/197')).toMatchObject({ localId: '125', total: '197' });
  });

  it('reads hash numbers and rejects impossible fractions', () => {
    expect(extractCardNumber('LV. 12 #25')).toMatchObject({ localId: '25', total: null });
    expect(extractCardNumber('200/100')).toBeNull();
    expect(extractCardNumber('no number here')).toBeNull();
  });

  it('chooses the longer suffix number when focused zones disagree on a leading digit', () => {
    const dropped = extractCardNumber('25/197');
    const full = extractCardNumber('125/197');
    expect(pickBestNumber([dropped, full])).toMatchObject({ localId: '125', total: '197' });
    expect(pickBestNumber([full, dropped])).toMatchObject({ localId: '125', total: '197' });
    expect(pickBestNumber([full, extractCardNumber('25/165')])).toMatchObject({
      localId: '125',
      total: '197',
    });
    expect(pickBestNumber([null, undefined])).toBeNull();
    expect(pickBestNumber([extractCardNumber('LV. 12 #25')])).toMatchObject({ localId: '25', total: null });
  });

  it('normalizes and reads printed set codes next to the number', () => {
    expect(normalizeSetCode('obf')).toBe('OBF');
    expect(normalizeSetCode('5v2a')).toBe('SV2A');
    expect(normalizeSetCode('sv2a')).toBe('SV2A');
    expect(extractSetCodeCandidates('OBF EN 125/197')).toContain('OBF');
    expect(extractSetCodeCandidates('UBF EN 4125/,197')).toContain('UBF');
    expect(extractSetCodeCandidates('OBFenl/4 25/197')).toContain('OBF');
    expect(extractSetCodeCandidates('OBF 125/197')).toContain('OBF');
    expect(extractSetCodeCandidates('sv2a 006/165')).toContain('SV2A');
    expect(extractSetCodeCandidates('5v2a 006/165')).toContain('SV2A');
    expect(extractSetCodeCandidates('58/102')).toEqual([]);
    expect(extractSetCodeCandidates('RR 25/197 HIS SEL')).not.toContain('RR');
  });

  it('uses the focused number-zone override when the wide strip missed the number', () => {
    const parse = parseOcr({
      topText: 'Charizard ex 330 HP',
      bottomText: 'Pokémon ex rule Weakness 25/197',
      numberOverride: { localId: '125', total: '197', raw: '125/197' },
      confidence: 60,
    });
    expect(parse.number).toMatchObject({ localId: '125', total: '197' });
    expect(parse.debug.join(' ')).toContain('NUMBER=125/197');
  });

  it('reports set codes in the OCR debug output', () => {
    const parse = parseOcr({
      topText: 'Charizard ex 330 HP',
      bottomText: 'OBF EN 125/197',
      confidence: 80,
    });
    expect(parse.setCodeCandidates).toContain('OBF');
    expect(parse.debug.join(' ')).toContain('SET_CODES=OBF');
  });

  it('normalizes local IDs for comparison and query variants', () => {
    expect(normalizeLocalId('058')).toBe('58');
    expect(normalizeLocalId('0058')).toBe('58');
    expect(normalizeLocalId('tg01')).toBe('TG1');
    expect(localIdMatches('058', '58')).toBe(true);
    expect(localIdMatches('006', '6')).toBe(true);
    expect(localIdMatches('125', '126')).toBe(false);
    expect(localIdSearchVariants('58')).toEqual(['58', '058']);
    expect(localIdSearchVariants('125')).toEqual(['125']);
  });
});

describe('language hints', () => {
  it('detects English from rules text', () => {
    const parse = parseOcr(PIKACHU_EN);
    expect(parse.cleanedLines[0]).toBe('Pikachu');
    expect(parse.nameQueries[0]).toBe('Pikachu');
    expect(parse.number).toMatchObject({ localId: '58', total: '102' });
    expect(parse.script).toBe('latin');
    expect(parse.suggestedLanguage).toBe('en');
    expect(parse.languageScores.en).toBeGreaterThan(parse.languageScores.de ?? 0);
    expect(parse.explicitLanguage).toBeNull();
  });

  it('detects German from rules text even when the name is localised', () => {
    const parse = parseOcr(GLURAK_DE);
    expect(parse.cleanedLines[0]).toBe('Glurak');
    expect(parse.nameQueries[0]).toBe('Glurak');
    expect(parse.suggestedLanguage).toBe('de');
    expect(parse.languageScores.de).toBeGreaterThan(parse.languageScores.en ?? 0);
    expect(parse.languageScores.de).toBeGreaterThan(parse.languageScores.fr ?? 0);
    expect(parse.number).toMatchObject({ localId: '4', total: '102' });
  });

  it('ignores stray kana from noisy rules text when the title is Latin', () => {
    const parse = parseOcr({
      topText: 'Pikachu 40 |',
      bottomText: 'bこ。 an ービリ① weakness resistance retreat cost 58/102',
      confidence: 88,
    });
    expect(parse.script).toBe('latin');
    expect(parse.languageScores.ja ?? 0).toBe(0);
    expect(parse.suggestedLanguage).toBe('en');
    expect(parse.nameQueries).toContain('Pikachu');
    expect(parse.number).toMatchObject({ localId: '58', total: '102' });
  });

  it('detects Japanese script and name', () => {
    const parse = parseOcr(CHARIZARD_JA);
    expect(parse.script).toBe('japanese');
    expect(parse.suggestedLanguage).toBe('ja');
    expect(parse.nameQueries).toContain('リザードン');
    expect(parse.number).toMatchObject({ localId: '006', total: '73' });
  });

  it('reads an explicit language code from a modern set code', () => {
    const parse = parseOcr({
      topText: 'Charizard ex 330 HP',
      bottomText: 'Stage 2 Charizard 330 HP\nOBF EN 125',
      confidence: 80,
    });
    expect(parse.explicitLanguage).toBe('en');
    expect(parse.languageScores.en).toBeGreaterThanOrEqual(6);
  });

  it('does not pick a Latin language from weak or conflicting hints', () => {
    const parse = parseOcr({ topText: 'Pikachu ex 190 HP', bottomText: '125/197', confidence: 80 });
    expect(parse.suggestedLanguage).toBeNull();
    expect(parse.cleanedLines[0]).toBe('Pikachu ex');
  });
});

describe('candidate scoring', () => {
  it('scores a full name, number and language match highest', () => {
    const parse = parseOcr(PIKACHU_EN);
    const english = scoreCandidate(parse, {
      name: 'Pikachu',
      localId: '58',
      language: 'en',
      setOfficial: 102,
      setTotal: 102,
    });
    const german = scoreCandidate(parse, {
      name: 'Pikachu',
      localId: '58',
      language: 'de',
      setOfficial: 102,
      setTotal: 102,
    });
    const wrongNumber = scoreCandidate(parse, {
      name: 'Pikachu',
      localId: '59',
      language: 'en',
      setOfficial: 102,
      setTotal: 102,
    });
    const wrongName = scoreCandidate(parse, {
      name: 'Raichu',
      localId: '58',
      language: 'en',
      setOfficial: 102,
      setTotal: 102,
    });

    expect(english.score).toBeGreaterThan(0.95);
    expect(english.score).toBeGreaterThan(german.score);
    expect(english.score).toBeGreaterThan(wrongNumber.score);
    expect(english.score).toBeGreaterThan(wrongName.score);
    expect(english.reasons.join(' ')).toContain('number 58 matches');
  });

  it('handles the messy Charizard ex read', () => {
    const parse = parseOcr(CHARIZARD_EN);
    expect(parse.cleanedLines[0]).toBe('Charizard');
    expect(parse.nameQueries[0]).toBe('Charizard');

    const noisy = parseOcr({ ...CHARIZARD_EN, topText: 'ie Charizard ex' });
    expect(noisy.nameQueries[0]).toBe('Charizard ex');
    expect(noisy.nameQueries).toContain('Charizard');
    expect(parse.number).toMatchObject({ localId: '125', total: '197' });
    expect(parse.suggestedLanguage).toBe('en');

    const result = scoreCandidate(parse, {
      name: 'Charizard ex',
      localId: '125',
      language: 'en',
      setOfficial: 197,
      setTotal: 230,
    });
    expect(result.nameScore).toBeGreaterThanOrEqual(0.92);
    expect(result.numberScore).toBeGreaterThan(1 - 1e-9);
    expect(result.score).toBeGreaterThan(0.9);
  });

  it('matches names in other languages without confusing German and English', () => {
    expect(nameSimilarity(['Glurak'], 'Glurak')).toBe(1);
    expect(nameSimilarity(['Glurak'], 'Glurak ex')).toBeGreaterThan(0.9);
    expect(nameSimilarity(['Magnetilo'], 'Magnemite')).toBeLessThan(0.7);
    expect(nameSimilarity(['リザードン'], 'リザードンex')).toBeGreaterThan(0.9);
    expect(nameSimilarity(['Pikachu'], 'Pikachu ex')).toBeGreaterThan(0.9);
  });

  it('prefers the candidate whose printed set code matches the card', () => {
    const parse = parseOcr({
      topText: 'Charizard ex 330 HP',
      bottomText: 'Stage 2 Charizard 330 HP\nOBF EN 125/197',
      confidence: 80,
    });
    const obsidian = scoreCandidate(parse, {
      name: 'Charizard ex',
      localId: '125',
      language: 'en',
      setOfficial: 197,
      setTotal: 197,
      setCode: 'OBF',
      setId: 'sv03',
      setName: 'Obsidian Flames',
    });
    const paldea = scoreCandidate(parse, {
      name: 'Charizard ex',
      localId: '125',
      language: 'en',
      setOfficial: 197,
      setTotal: 197,
      setCode: 'PAL',
      setId: 'sv02',
      setName: 'Paldea Evolved',
    });
    expect(obsidian.reasons.join(' ')).toContain('set code OBF matches');
    expect(paldea.reasons.join(' ')).not.toContain('set code');
    expect(obsidian.score).toBeGreaterThan(paldea.score);
  });

  it('accepts one OCR letter slip in a set code but still shows it', () => {
    const parse = parseOcr({
      topText: 'Charizard ex 330 HP',
      bottomText: 'UBF EN 4125/,197',
      confidence: 60,
    });
    expect(parse.number).toMatchObject({ localId: '125', total: '197' });
    const result = scoreCandidate(parse, {
      name: 'Charizard ex',
      localId: '125',
      language: 'en',
      setOfficial: 197,
      setTotal: 197,
      setCode: 'OBF',
      setId: 'sv03',
      setName: 'Obsidian Flames',
    });
    expect(parse.number?.localId).toBe('125');
    expect(result.reasons.join(' ')).toContain('set code OBF matches (read as UBF)');
  });

  it('uses a readable set name when no set code was read', () => {
    const parse = parseOcr({
      topText: 'Charizard ex 330 HP',
      bottomText: 'Obsidian Flames 125/197',
      confidence: 80,
    });
    const result = scoreCandidate(parse, {
      name: 'Charizard ex',
      localId: '125',
      language: 'en',
      setOfficial: 197,
      setTotal: 197,
      setCode: 'OBF',
      setId: 'sv03',
      setName: 'Obsidian Flames',
    });
    expect(result.reasons.join(' ')).toContain('set name “Obsidian Flames” appears on the card');
  });

  it('requires name, number and a clear lead for high confidence', () => {
    expect(confidenceFor(0.95, 0.7, 0.95, 1)).toBe('high');
    expect(confidenceFor(0.95, 0.94, 0.95, 1)).toBe('medium');
    expect(confidenceFor(0.95, 0.7, 0.95, 0.15)).toBe('medium');
    expect(confidenceFor(0.55, 0.2, 0.6, 0.15)).toBe('low');
  });

  it('weights visual evidence for ranking but keeps a reliable contradictory number capped', () => {
    const visualParse = parseOcr({ topText: 'Pikachu 50 HP', bottomText: '70/111', confidence: 80 });
    const visualMatch = scoreCandidate(
      visualParse,
      { name: 'Pikachu', localId: '70', language: 'en', setOfficial: 111, setTotal: 111 },
      0.95,
      'en'
    );
    const noVisual = scoreCandidate(
      visualParse,
      { name: 'Pikachu', localId: '70', language: 'en', setOfficial: 111, setTotal: 111 },
      undefined,
      'en'
    );
    expect(visualMatch.score).toBeGreaterThan(noVisual.score);

    const contradictory = scoreCandidate(
      visualParse,
      { name: 'Pikachu', localId: '58', language: 'en', setOfficial: 102, setTotal: 102 },
      0.99,
      'en'
    );
    // A reliable read number that does not match must still cap this printing.
    expect(contradictory.score).toBeLessThan(visualMatch.score);
    expect(contradictory.reasons.join(' ')).toContain('number');
  });

  it('allows a visual-only match to be shown for review but never high confidence without text', () => {
    expect(confidenceFor(0.63, 0.3, 0.1, 0.5, 0.9, false)).toBe('medium');
    expect(confidenceFor(0.63, 0.3, 0.1, 0.5, undefined, false)).toBe('low');
  });

  it('gives high confidence to a unique strong artwork + full name even when the tiny number is unread', () => {
    expect(confidenceFor(0.88, 0.72, 1, 0.5, 0.81, false)).toBe('high');
    // A weak artwork or a close runner-up stays below high confidence.
    expect(confidenceFor(0.78, 0.74, 1, 0.5, 0.65, false)).toBe('medium');
    expect(confidenceFor(0.88, 0.86, 1, 0.5, 0.81, false)).toBe('medium');
  });
});

describe('Mimikyu/Victreebel and noisy-name failure cases', () => {
  it('does not match short OCR garbage to unrelated card names', () => {
    expect(nameSimilarity(['Re Db'], 'Red & Blue')).toBeLessThan(0.5);
    expect(nameSimilarity(['ASIN'], "Erika's Invitation")).toBeLessThan(0.5);
    expect(nameSimilarity(['Mimikyu'], 'Victreebel')).toBeLessThan(0.5);
    expect(nameSimilarity(['Re Db', 'Pikachu'], 'Pikachu')).toBe(1);
  });

  it('does not let a low-confidence "19/130" overwrite Mewtwo 10/130', () => {
    const reading = {
      label: 'right-band-2',
      text: '19/130',
      confidence: 0,
      parsed: extractCardNumber('19/130'),
    };
    const decision = decideCollectorNumber([reading]);
    expect(decision.accepted).toBe(false);
    expect(decision.number).toBeNull();
  });
});

describe('OCR collector number noise', () => {
  it('rejects a level line hash number such as "LV. 76 #6"', () => {
    expect(extractCardNumber('A brutal Pokémon LV. 76 #6')).toBeNull();
  });

  it('rejects tiny split fractions from two nearby numbers', () => {
    expect(extractCardNumber('discard 5\n| 5 damage')).toBeNull();
  });

  it('still reads a real slash number with OCR noise around it', () => {
    expect(extractCardNumber('Weakness Resistance Retreat 2/130')).toMatchObject({ localId: '2', total: '130' });
  });
});
