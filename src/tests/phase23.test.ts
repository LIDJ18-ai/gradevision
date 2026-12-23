import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import type { IdentifiedCard, OcrParse } from '@/types';
import {
  applyPrintedNumberOverride,
  PRINTED_NUMBER_OVERRIDES,
  printedLocalIdForBrief,
} from '@/lib/catalogueOverrides';
import { catalogueAssetUrl } from '@/lib/tcgdex';
import { verifyIdentification } from '@/lib/multiScan';
import { parseManualCardQuery, type SetIndexEntry } from '@/lib/setIndex';
import { cardNumberLabel } from '@/lib/format';
import { buildIdentifiedCard } from '@/lib/variants';

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

interface ImportFile {
  version: number;
  language: string;
  generatedAt: string;
  artwork: Record<
    string,
    {
      imageBase: string;
      source: string;
      sourceUrl?: string;
      verificationStatus: string;
      verifiedAt: string;
      language?: string;
    }
  >;
  printedNumberOverrides?: Record<
    string,
    { localId: string; printedTotal: number; originalSet: string; source: string; verificationStatus: string }
  >;
}

interface CoverageReport {
  version: number;
  tcgdex: {
    totals: Record<string, number>;
    incompleteSetsEnglish: Array<{
      id: string;
      status: string;
      listed: number;
      total: number | null;
      missing: number;
      listedUnder?: string;
    }>;
    languages: Array<{
      code: string;
      promoSets?: Array<{
        id: string;
        listed: number;
        official: number | null;
        total: number | null;
        missingArtworkBeforeImports: number;
        importedArtworkReferences: number;
        missingArtworkAfterImports: number;
      }>;
    }>;
  };
  imports: {
    printedNumberOverrides: number;
    artworkReferencesTotal: number;
    artworkReferencesByLanguage: Record<string, number>;
  };
  cardmarket: { products: number; priceGuideRows: number };
}

const enImports = readJson<ImportFile>('public/catalogue-imports/en.json');
const jaImports = readJson<ImportFile>('public/catalogue-imports/ja.json');
const coverage = readJson<CoverageReport>('public/catalogue-coverage.json');
const missingReport = readJson<{ summary: Record<string, unknown>; languages: Record<string, unknown> }>(
  'public/catalogue-missing-report.json'
);

function candidate(overrides: Partial<IdentifiedCard> = {}): IdentifiedCard {
  return {
    key: 'en:30th-c-001',
    id: '30th-c-001',
    name: 'Charizard',
    localId: '4',
    language: 'en',
    tcgdexLanguage: 'en',
    imageBase: null,
    setName: '30th Classic Collection',
    setId: '30th-c',
    setOfficial: 102,
    setTotal: 102,
    rarity: 'None',
    variants: [],
    matchScore: 0.96,
    matchReasons: [],
    confidence: 'high',
    matchNameScore: 1,
    matchNumberScore: 1,
    matchTotalMatched: true,
    artworkScore: 0.9,
    visualScore: 0.9,
    ...overrides,
  };
}

function parseCharizard(): OcrParse {
  return {
    rawTop: 'Charizard',
    rawBottom: '4/102',
    cleanedLines: ['Charizard'],
    nameQueries: ['Charizard'],
    number: { localId: '4', total: '102', raw: '4/102' },
    script: 'latin',
    languageScores: {},
    explicitLanguage: null,
    suggestedLanguage: null,
    setCodeCandidates: [],
    rarityHints: [],
    debug: [],
  };
}

describe('Phase 23 verified imports and catalogue coverage', () => {
  it('covers all 30 Classic Collection reprints with printed number and original printed total', () => {
    const ids = Object.keys(PRINTED_NUMBER_OVERRIDES);
    expect(ids).toHaveLength(30);
    expect(ids.every((id) => /^30th-c-\d{3}$/.test(id))).toBe(true);
    expect(PRINTED_NUMBER_OVERRIDES['30th-c-001']).toMatchObject({
      localId: '4',
      printedTotal: 102,
      originalSet: 'Base Set',
      verificationStatus: 'cross-checked',
    });
    expect(PRINTED_NUMBER_OVERRIDES['30th-c-005']).toMatchObject({ localId: '18', printedTotal: 132 });
    expect(PRINTED_NUMBER_OVERRIDES['30th-c-019']).toMatchObject({ localId: '99', printedTotal: 102 });
    expect(PRINTED_NUMBER_OVERRIDES['30th-c-020']).toMatchObject({ localId: '100', printedTotal: 102 });
    expect(PRINTED_NUMBER_OVERRIDES['30th-c-024']).toMatchObject({ localId: '106', printedTotal: 105 });
    expect(PRINTED_NUMBER_OVERRIDES['30th-c-029']).toMatchObject({ localId: '149', printedTotal: 147 });
    expect(PRINTED_NUMBER_OVERRIDES['30th-c-030']).toMatchObject({ localId: '203', printedTotal: 193 });

    expect(printedLocalIdForBrief({ id: '30th-c-004', localId: '004' })).toBe('11');
    expect(printedLocalIdForBrief({ id: '30th-c-026', localId: '026' })).toBe('114');

    const card = applyPrintedNumberOverride(candidate({ localId: '001', setOfficial: 30, setTotal: 30 }));
    expect(card.id).toBe('30th-c-001');
    expect(card.setId).toBe('30th-c');
    expect(card.setName).toBe('30th Classic Collection');
    expect(card.localId).toBe('4');
    expect(card.catalogueLocalId).toBe('001');
    expect(card.setOfficial).toBe(102);
    expect(card.setTotal).toBe(102);
    expect(card.collectorNumberNote).toMatch(/4\/102/);
    expect(card.matchReasons.join(' ')).toMatch(/printed number override/i);
  });

  it('does not overwrite any card identity or invent overrides for other sets', () => {
    expect(PRINTED_NUMBER_OVERRIDES['base1-4']).toBeUndefined();
    expect(PRINTED_NUMBER_OVERRIDES['sv3-125']).toBeUndefined();
    const untouched = applyPrintedNumberOverride(candidate({ id: 'base1-4', key: 'en:base1-4', localId: '4', setId: 'base1', setName: 'Base Set' }));
    expect(untouched).toEqual(candidate({ id: 'base1-4', key: 'en:base1-4', localId: '4', setId: 'base1', setName: 'Base Set' }));
  });

  it('keeps import files and the printed-number override map in sync', () => {
    expect(enImports.version).toBe(1);
    expect(Object.keys(enImports.artwork)).toHaveLength(116);
    const importedOverrides = enImports.printedNumberOverrides ?? {};
    expect(Object.keys(importedOverrides)).toHaveLength(30);
    for (const [id, override] of Object.entries(PRINTED_NUMBER_OVERRIDES)) {
      const fileOverride = importedOverrides[id];
      expect(fileOverride, id).toBeDefined();
      expect(fileOverride.localId).toBe(override.localId);
      expect(fileOverride.printedTotal).toBe(override.printedTotal);
      expect(fileOverride.originalSet).toBe(override.originalSet);
    }
  });

  it('stores source and verification fields for every imported artwork reference', () => {
    const files: Array<[string, ImportFile]> = [
      ['en', enImports],
      ['ja', jaImports],
      ['de', readJson<ImportFile>('public/catalogue-imports/de.json')],
      ['fr', readJson<ImportFile>('public/catalogue-imports/fr.json')],
      ['es', readJson<ImportFile>('public/catalogue-imports/es.json')],
      ['pt', readJson<ImportFile>('public/catalogue-imports/pt.json')],
      ['zh-tw', readJson<ImportFile>('public/catalogue-imports/zh-tw.json')],
    ];
    let total = 0;
    for (const [language, file] of files) {
      for (const [id, entry] of Object.entries(file.artwork)) {
        total += 1;
        expect(entry.imageBase, id).toMatch(/^https:\/\//);
        expect(entry.source.length, id).toBeGreaterThan(2);
        expect(entry.sourceUrl, id).toMatch(/^https:\/\//);
        expect(entry.verificationStatus.length, id).toBeGreaterThan(2);
        expect(entry.verifiedAt, id).toMatch(/^2026-12-/);
        if (language === 'ja') expect(entry.imageBase, id).toContain('assets.tcgdex.net/ja/');
      }
    }
    expect(total).toBe(4945);
    expect(Object.keys(jaImports.artwork)).toHaveLength(3570);
    expect(Object.keys(enImports.artwork).filter((id) => id.startsWith('P-A-'))).toHaveLength(25);
    expect(Object.keys(enImports.artwork).filter((id) => id.startsWith('mep-'))).toHaveLength(40);
    expect(Object.keys(enImports.artwork).filter((id) => id.startsWith('30th-c-'))).toHaveLength(30);
    expect(Object.keys(enImports.artwork).filter((id) => id.startsWith('svp-'))).toHaveLength(19);
    for (const empty of ['it', 'ko', 'zh-cn', 'es-mx']) {
      const file = readJson<ImportFile>(`public/catalogue-imports/${empty}.json`);
      expect(Object.keys(file.artwork)).toHaveLength(0);
    }
  });

  it('maps imported artwork to exact size-specific URLs only on the source host', () => {
    expect(catalogueAssetUrl('https://assets.tcgdex.net/en/me/mep/001', 'low')).toBe(
      'https://assets.tcgdex.net/en/me/mep/001/low.webp'
    );
    expect(catalogueAssetUrl('https://assets.tcgdex.net/en/me/mep/001', 'high')).toBe(
      'https://assets.tcgdex.net/en/me/mep/001/high.webp'
    );
    expect(catalogueAssetUrl('https://images.scrydex.com/pokemon/me55c-4', 'low')).toBe(
      'https://images.scrydex.com/pokemon/me55c-4/small'
    );
    expect(catalogueAssetUrl('https://images.scrydex.com/pokemon/me55c-4', 'high')).toBe(
      'https://images.scrydex.com/pokemon/me55c-4/large'
    );
    expect(catalogueAssetUrl(null)).toBeNull();
    const charizard = enImports.artwork['30th-c-001'];
    expect(charizard.imageBase).toBe('https://images.scrydex.com/pokemon/me55c-4');
    expect(charizard.source).toMatch(/Pokémon TCG API/i);
    expect(Object.keys(enImports.artwork).filter((id) => id.startsWith('30th-c-')).every((id) => enImports.artwork[id].imageBase.includes('scrydex.com/pokemon/me55c-'))).toBe(true);
  });

  it('adds imported exact artwork to the visual indexes and never uses English artwork for Japanese', () => {
    const enIndex = readJson<{ items: string[] }>('public/visual-index-en.json');
    const jaIndex = readJson<{ items: string[] }>('public/visual-index-ja.json');
    const enIds = new Set(enIndex.items.map((line) => line.split('|')[0]));
    const jaIds = new Set(jaIndex.items.map((line) => line.split('|')[0]));
    expect(enIndex.items).toHaveLength(22236);
    expect(jaIndex.items).toHaveLength(7576);
    for (const id of ['30th-c-001', '30th-c-030', 'mep-001', 'P-A-074']) {
      expect(enIds.has(id), id).toBe(true);
    }
    for (const id of Object.keys(enImports.artwork)) expect(enIds.has(id), id).toBe(true);
    for (const id of Object.keys(jaImports.artwork)) expect(jaIds.has(id), id).toBe(true);
    for (const line of [...enIndex.items.slice(-116), ...jaIndex.items.slice(-3570)]) {
      expect(line.split('|')).toHaveLength(5);
    }
    expect(enIndex.items.some((line) => /^(ja|de|fr|es|pt|zh-tw)-/.test(line))).toBe(false);
  });

  it('reports P-A and MEP promos as listed instead of missing, with their artwork repair counts', () => {
    const unresolvedIds = coverage.tcgdex.incompleteSetsEnglish.map((set) => set.id);
    expect(unresolvedIds).not.toContain('P-A');
    expect(unresolvedIds).not.toContain('mep');
    expect(coverage.tcgdex.incompleteSetsEnglish.find((set) => set.id === 'rc')).toMatchObject({
      status: 'alias-subset',
      listed: 25,
      listedUnder: 'bw11',
      missing: 0,
    });
    expect(unresolvedIds).toEqual(expect.arrayContaining(['wp', 'jumbo', 'sp', 'mfb', 'tk-sm-l']));
    expect(coverage.tcgdex.incompleteSetsEnglish.find((set) => set.id === 'jumbo')?.status).toBe('metadata-only');

    const english = coverage.tcgdex.languages.find((item) => item.code === 'en');
    const promos = Object.fromEntries((english?.promoSets ?? []).map((item) => [item.id, item]));
    expect(promos['P-A']).toMatchObject({
      listed: 100,
      official: 0,
      total: 100,
      missingArtworkBeforeImports: 27,
      importedArtworkReferences: 25,
      missingArtworkAfterImports: 2,
    });
    expect(promos.mep).toMatchObject({
      listed: 119,
      official: 0,
      total: 119,
      missingArtworkBeforeImports: 119,
      importedArtworkReferences: 40,
      missingArtworkAfterImports: 79,
    });
  });

  it('reports before and after artwork coverage and the remaining gaps honestly', () => {
    expect(coverage.version).toBe(2);
    expect(coverage.tcgdex.totals).toMatchObject({
      setsInEnglish: 221,
      completeSetsInEnglish: 215,
      cardsInEnglish: 23919,
      cardsWithMissingNumberInEnglish: 0,
      cardsWithMissingArtworkBeforeImportsInEnglish: 1788,
      cardsWithMissingArtworkInEnglish: 1672,
    });
    expect(coverage.imports.printedNumberOverrides).toBe(30);
    expect(coverage.imports.artworkReferencesTotal).toBe(4945);
    expect(coverage.imports.artworkReferencesByLanguage).toMatchObject({ en: 116, ja: 3570, de: 449, fr: 284, es: 144, pt: 266, 'zh-tw': 116, it: 0, ko: 0 });
    expect(coverage.cardmarket).toMatchObject({ products: 76636, priceGuideRows: 81950 });

    const ja = coverage.tcgdex.languages.find((item) => item.code === 'ja');
    expect(ja).toBeDefined();
    expect(coverage.tcgdex.languages.find((item) => item.code === 'ko')?.promoSets).toBeUndefined();
    const summary = missingReport.summary as {
      cardsWithMissingArtworkBeforeImports: number;
      cardsWithMissingArtworkAfterImports: number;
      importedArtworkReferences: number;
    };
    expect(summary.cardsWithMissingArtworkBeforeImports).toBeGreaterThan(31737);
    expect(summary.cardsWithMissingArtworkAfterImports).toBe(26793);
    expect(summary.cardsWithMissingArtworkAfterImports).toBeLessThan(summary.cardsWithMissingArtworkBeforeImports);
    expect(Object.keys(missingReport.languages)).toHaveLength(14);
  });

  it('shows P-A and MEP promo totals instead of a zero denominator', () => {
    expect(cardNumberLabel('001', 0, 100)).toBe('001/100');
    expect(cardNumberLabel('001', 0, 119)).toBe('001/119');
    expect(cardNumberLabel('4', 102, 102)).toBe('4/102');
    expect(cardNumberLabel('001', null, 100)).toBe('001/100');
    const potion = buildIdentifiedCard(
      {
        id: 'P-A-001',
        localId: '001',
        name: 'Potion',
        image: 'https://assets.tcgdex.net/en/tcgp/P-A/001',
        set: { id: 'P-A', name: 'Promos-A', cardCount: { official: 0, total: 100 } },
      },
      { language: 'en', tcgdexLanguage: 'en' }
    );
    expect(potion.setOfficial).toBeNull();
    expect(potion.setTotal).toBe(100);
    expect(potion.name).toBe('Potion');
    expect(potion.imageBase).toBe('https://assets.tcgdex.net/en/tcgp/P-A/001');
  });

  it('lets manual search use hyphenated set ids for P-A promos and Classic Collection', () => {
    const index = [
      { id: 'P-A', name: 'Promos-A', abbreviation: null, tcgOnline: null, symbol: null, releaseDate: null, serie: null, cardCount: { official: 0, total: 100 } },
      { id: 'mep', name: 'MEP Black Star Promos', abbreviation: 'MEP', tcgOnline: null, symbol: null, releaseDate: null, serie: null, cardCount: { official: 0, total: 119 } },
      { id: '30th-c', name: '30th Classic Collection', abbreviation: '30C', tcgOnline: null, symbol: null, releaseDate: null, serie: null, cardCount: { official: 30, total: 30 } },
    ] as SetIndexEntry[];
    expect(parseManualCardQuery('P-A 001', '', index)).toMatchObject({ setIds: ['P-A'], number: '001', nameQuery: '' });
    expect(parseManualCardQuery('30th-c 4', '', index)).toMatchObject({ setIds: ['30th-c'], number: '4', nameQuery: '' });
    expect(parseManualCardQuery('MEP 001', '', index)).toMatchObject({ setIds: ['mep'], number: '001', nameQuery: '' });
    expect(parseManualCardQuery('Ho-Oh', '', index)).toMatchObject({ setIds: [], nameQuery: 'Ho-Oh' });
  });

  it('never auto-verifies when OCR read a different card name, even with exact number and strong artwork', () => {
    // Reproduces the real binder photo failure mode: OCR reads "Charmeleon" on a
    // Base Set 2 Charizard 4/130. Number and artwork point to Charizard, but the
    // readable name disagrees, so the card must stay in Needs Review.
    const charizard = candidate({
      key: 'en:base4-4',
      id: 'base4-4',
      setId: 'base4',
      setName: 'Base Set 2',
      setOfficial: 130,
      setTotal: 130,
      matchNameScore: 0.6,
      matchNumberScore: 1,
      matchTotalMatched: true,
      artworkScore: 0.84,
      visualScore: 0.83,
      matchScore: 0.826,
    });
    const parse: OcrParse = {
      ...parseCharizard(),
      rawTop: 'Charmeleon',
      rawBottom: '4/130',
      cleanedLines: ['Charmeleon'],
      nameQueries: ['Charmeleon'],
      number: { localId: '4', total: '130', raw: '4/130' },
    };
    const outcome = verifyIdentification([charizard], parse);
    expect(outcome.status).toBe('needs-review');
    expect(outcome.selectedKey).toBeNull();
    expect(outcome.autoKey).toBe('en:base4-4');
    expect(outcome.conflicts.join(' ')).toMatch(/name read does not clearly agree/i);
  });

  it('verifies the real card when the noisy title line contains its exact name token with exact number and artwork', () => {
    // Real binder photo OCR: "charmeleon charizard charmeleon hacia ars ..."
    // with 4/130 and 83% artwork. The exact token "charizard" is in the title
    // strip, so the correct Base Set 2 Charizard can be verified.
    const charizard = candidate({
      key: 'en:base4-4',
      id: 'base4-4',
      setId: 'base4',
      setName: 'Base Set 2',
      setOfficial: 130,
      setTotal: 130,
      matchNameScore: 0.6,
      matchNumberScore: 1,
      matchTotalMatched: true,
      artworkScore: 0.84,
      visualScore: 0.83,
      matchScore: 0.826,
    });
    const parse: OcrParse = {
      ...parseCharizard(),
      rawTop: 'charmeleon charizard charmeleon hacia ars put chari bilg on ars put chari bilg ars put chari gil gx',
      rawBottom: '4/130',
      cleanedLines: ['charmeleon'],
      nameQueries: ['charmeleon'],
      number: { localId: '4', total: '130', raw: '4/130' },
    };
    const outcome = verifyIdentification([charizard], parse);
    expect(outcome.status).toBe('verified');
    expect(outcome.selectedKey).toBe('en:base4-4');
    expect(outcome.notes.join(' ')).toMatch(/exact card name Charizard appears/i);
  });

  it('still allows an unreadable name to rely on exact number, total and strong unique artwork', () => {
    const charizard = candidate({
      key: 'en:base4-4',
      id: 'base4-4',
      setId: 'base4',
      setName: 'Base Set 2',
      setOfficial: 130,
      setTotal: 130,
      matchNameScore: 0,
      matchNumberScore: 1,
      matchTotalMatched: true,
      artworkScore: 0.84,
      visualScore: 0.83,
      matchScore: 0.826,
    });
    const parse: OcrParse = {
      ...parseCharizard(),
      rawTop: '',
      rawBottom: '4/130',
      cleanedLines: [],
      nameQueries: [],
      number: { localId: '4', total: '130', raw: '4/130' },
    };
    const outcome = verifyIdentification([charizard], parse);
    expect(outcome.status).toBe('verified');
    expect(outcome.selectedKey).toBe('en:base4-4');
  });

  it('leaves identical printed-number reprints in Needs Review when artwork is close', () => {
    const baseSet = candidate({
      key: 'en:base1-4',
      id: 'base1-4',
      setId: 'base1',
      setName: 'Base Set',
      visualScore: 0.88,
      artworkScore: 0.88,
      matchScore: 0.94,
    });
    const classic = candidate({ visualScore: 0.9, artworkScore: 0.9 });
    const close = verifyIdentification([classic, baseSet], parseCharizard());
    expect(close.status).toBe('needs-review');
    expect(close.selectedKey).toBeNull();
    expect(close.conflicts.join(' ')).toMatch(/shares this collector number/i);

    const weakBase = candidate({
      key: 'en:base1-4',
      id: 'base1-4',
      setId: 'base1',
      setName: 'Base Set',
      visualScore: 0.5,
      artworkScore: 0.5,
      matchScore: 0.8,
    });
    const distinct = verifyIdentification([classic, weakBase], parseCharizard());
    expect(distinct.status).toBe('verified');
    expect(distinct.selectedKey).toBe('en:30th-c-001');
  });
});
