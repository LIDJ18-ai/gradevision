#!/usr/bin/env node
/**
 * Build the public catalogue coverage report and the detailed missing-card report.
 *
 * Sources:
 *   - TCGdex v2 public API (sets and card briefs for every supported language).
 *   - Verified imports in public/catalogue-imports/ (artwork references and
 *     printed-number overrides with their sources).
 *   - The local Cardmarket mirror manifest (official public product + price-guide files).
 *
 * The report is a point-in-time audit. It never invents missing cards, numbers or artwork.
 * Usage: node scripts/build-catalogue-coverage.mjs
 */
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';

const BASE = 'https://api.tcgdex.net/v2';
const LANGS = [
  ['en', 'English'],
  ['ja', 'Japanese'],
  ['de', 'German'],
  ['fr', 'French'],
  ['es', 'Spanish'],
  ['it', 'Italian'],
  ['pt', 'Portuguese'],
  ['nl', 'Dutch'],
  ['pl', 'Polish'],
  ['ru', 'Russian'],
  ['ko', 'Korean'],
  ['zh-tw', 'Traditional Chinese'],
  ['zh-cn', 'Simplified Chinese'],
  ['es-mx', 'Mexican Spanish'],
];

async function getJson(url) {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch(url, { headers: { Accept: 'application/json' } });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.json();
    } catch (error) {
      lastError = error;
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 400 * (attempt + 1)));
    }
  }
  throw lastError;
}

const root = resolve(new URL('..', import.meta.url).pathname);
const manifest = JSON.parse(await readFile(resolve(root, 'public/cardmarket/manifest.json'), 'utf8'));
let cardmarketCoverage = { productsWithPriceGuideRows: null, productsWithoutPriceGuideRows: null };
try {
  const productsFile = JSON.parse(
    gunzipSync(await readFile(resolve(root, 'public/cardmarket', manifest.products.file))).toString('utf8')
  ).products;
  const pricesFile = JSON.parse(
    gunzipSync(await readFile(resolve(root, 'public/cardmarket', manifest.priceGuide.file))).toString('utf8')
  ).priceGuides;
  const priceIds = new Set((pricesFile ?? []).map((row) => row.idProduct));
  const productIds = new Set((productsFile ?? []).map((row) => row.idProduct));
  let withPrice = 0;
  for (const id of productIds) if (priceIds.has(id)) withPrice += 1;
  cardmarketCoverage = {
    productsWithPriceGuideRows: withPrice,
    productsWithoutPriceGuideRows: productIds.size - withPrice,
  };
} catch {
  // The mirror counts above still remain valid if the gzip files cannot be read.
}

let importsIndex = { generatedAt: null, sources: {}, languages: {} };
try {
  importsIndex = JSON.parse(await readFile(resolve(root, 'public/catalogue-imports/index.json'), 'utf8'));
} catch {
  // A missing import index means zero verified repairs, not failure.
}

async function loadLanguageImports(code) {
  const entry = importsIndex.languages?.[code];
  if (!entry) return { artwork: {}, printedNumberOverrides: {} };
  try {
    return JSON.parse(await readFile(resolve(root, 'public/catalogue-imports', entry.file), 'utf8'));
  } catch {
    return { artwork: {}, printedNumberOverrides: {} };
  }
}

/** Audited set-level notes. A count difference is not automatically a missing card. */
const SET_AUDIT_NOTES = {
  rc: {
    status: 'alias-subset',
    listedUnder: 'bw11',
    note: 'Radiant Collection is a 25-card subset of Legendary Treasures. TCGdex stores the cards as bw11-RC1 to bw11-RC25; the rc set entry is an alias.',
  },
  wp: {
    status: 'metadata-only',
    note: 'Deprecated W Promotional metadata entry in TCGdex. The card database has no card files for this entry.',
  },
  sp: {
    status: 'metadata-only',
    note: 'Legacy Sample metadata entry in TCGdex. The card database has no card files for this entry.',
  },
  jumbo: {
    status: 'metadata-only',
    note: 'Jumbo cards are oversized versions of existing cards. TCGdex has set metadata only and no separate card records.',
  },
  mfb: {
    status: 'variant-expanded',
    note: 'TCGdex lists 34 distinct cards. The official 48 count includes stamped and blue-border master-set variants of those same 34 cards; no distinct card is missing from the 34.',
  },
  'tk-sm-l': {
    status: 'deck-duplicates',
    note: 'TCGdex lists 18 distinct card records. The 30 kit positions include repeated Fighting Energy, Hau, Great Ball, Rockruff and Lycanroc cards; those repeats are not separate missing card entries.',
  },
};

const languages = [];
const incompleteSets = [];
const missingReportLanguages = {};
let totalArtworkImports = 0;
let totalCardsWithArtwork = 0;
let totalCards = 0;

for (const [code, label] of LANGS) {
  let sets = [];
  let cards = [];
  try {
    [sets, cards] = await Promise.all([
      getJson(`${BASE}/${code}/sets`).catch(() => []),
      getJson(`${BASE}/${code}/cards`).catch(() => []),
    ]);
  } catch {
    // A failed language is reported as unavailable, not as complete.
  }
  const safeSets = Array.isArray(sets) ? sets : [];
  const safeCards = Array.isArray(cards) ? cards : [];
  const imports = await loadLanguageImports(code);
  const artworkImports = imports.artwork ?? {};
  const importedIds = new Set(Object.keys(artworkImports));
  const missingNumber = safeCards.filter((card) => !card.localId || !String(card.localId).trim()).length;
  const missingBefore = safeCards.filter((card) => !card.image);
  const repaired = missingBefore.filter((card) => importedIds.has(card.id)).length;
  const missingAfter = missingBefore.filter((card) => !importedIds.has(card.id));

  // Group by set id prefix. TCGdex ids have the form setId-localId; set ids may contain hyphens.
  const bySet = new Map();
  for (const card of safeCards) {
    const id = String(card.id);
    const cut = id.lastIndexOf('-');
    const setId = cut > 0 ? id.slice(0, cut) : id;
    if (!bySet.has(setId)) bySet.set(setId, []);
    bySet.get(setId).push(card);
  }

  const unresolvedSets = [];
  let completeSets = 0;
  for (const set of safeSets) {
    const counts = set.cardCount ?? {};
    const official = counts.official ?? null;
    const total = counts.total ?? null;
    const listed = (bySet.get(set.id) ?? []).length;
    const expected = Math.max(Number(official) || 0, Number(total) || 0);
    if (listed > 0 && listed >= expected) {
      completeSets += 1;
      continue;
    }
    if (set.id === 'rc') {
      const aliasCards = (bySet.get('bw11') ?? []).filter((card) => /^RC\d+$/i.test(String(card.localId)));
      unresolvedSets.push({
        id: set.id,
        name: set.name,
        official,
        total,
        listed: aliasCards.length,
        missing: aliasCards.length >= expected ? 0 : Math.max(0, expected - aliasCards.length),
        ...SET_AUDIT_NOTES.rc,
      });
      continue;
    }
    const audit = SET_AUDIT_NOTES[set.id];
    unresolvedSets.push({
      id: set.id,
      name: set.name,
      official,
      total,
      listed,
      missing: expected > 0 ? Math.max(0, expected - listed) : 0,
      status: audit?.status ?? 'missing-cards',
      note:
        audit?.note ??
        (listed === 0
          ? 'TCGdex has set metadata but no card records for this set.'
          : `TCGdex lists ${listed} cards, while its set metadata says ${expected}. This set needs an independent checklist before missing cards can be confirmed.`),
      ...(audit?.listedUnder ? { listedUnder: audit.listedUnder } : {}),
    });
  }
  const setsWithMissingCounts = safeSets.filter((set) => {
    const counts = set.cardCount;
    if (!counts) return true;
    return !(Number(counts.official) > 0 || Number(counts.total) > 0);
  }).length;
  let promoCoverage = null;
  if (code === 'en') {
    for (const item of unresolvedSets) incompleteSets.push(item);
    promoCoverage = ['P-A', 'mep', 'svp'].map((setId) => {
      const set = safeSets.find((item) => item.id === setId);
      const listed = (bySet.get(setId) ?? []).length;
      const setMissingAfter = missingAfter.filter((card) => String(card.id).startsWith(`${setId}-`)).length;
      const setMissingBefore = missingBefore.filter((card) => String(card.id).startsWith(`${setId}-`)).length;
      return {
        id: setId,
        name: set?.name ?? setId,
        official: set?.cardCount?.official ?? null,
        total: set?.cardCount?.total ?? null,
        listed,
        missingArtworkBeforeImports: setMissingBefore,
        importedArtworkReferences: setMissingBefore - setMissingAfter,
        missingArtworkAfterImports: setMissingAfter,
      };
    });
  }

  const missingArtworkBySet = {};
  for (const card of missingAfter) {
    const cut = String(card.id).lastIndexOf('-');
    const setId = cut > 0 ? String(card.id).slice(0, cut) : String(card.id);
    missingArtworkBySet[setId] = (missingArtworkBySet[setId] ?? 0) + 1;
  }
  const missingCardsReport = {
    setsWithMissingOrIncompleteRecords: unresolvedSets,
    missingArtworkCount: missingAfter.length,
    missingArtworkBySet,
    missingArtworkIds: missingAfter.map((card) => card.id),
  };

  const languageSummary = {
    code,
    label,
    available: safeCards.length > 0,
    sets: safeSets.length,
    cards: safeCards.length,
    completeSets,
    cardsWithMissingNumber: missingNumber,
    cardsWithArtwork: safeCards.length - missingAfter.length,
    cardsWithMissingArtworkBeforeImports: missingBefore.length,
    cardsWithMissingArtwork: missingAfter.length,
    importedArtworkReferences: repaired,
    setsWithMissingCardCounts: setsWithMissingCounts,
    incompleteSets: unresolvedSets.length,
    ...(promoCoverage ? { promoSets: promoCoverage } : {}),
    unresolvedSets,
    note:
      safeCards.length === 0
        ? 'TCGdex has no card list in this language. PokeScan labels the language as unsupported for automatic matching.'
        : undefined,
  };
  languages.push(languageSummary);
  missingReportLanguages[code] = missingCardsReport;
  totalArtworkImports += repaired;
  totalCards += safeCards.length;
  totalCardsWithArtwork += safeCards.length - missingAfter.length;
}

const available = languages.filter((item) => item.available);
const english = languages.find((item) => item.code === 'en');
const importCountsByLanguage = Object.fromEntries(
  languages.map((item) => [item.code, item.importedArtworkReferences])
);
const printedOverrideCount = Object.keys(
  (await loadLanguageImports('en')).printedNumberOverrides ?? {}
).length;

const report = {
  version: 2,
  generatedAt: new Date().toISOString(),
  sources: {
    tcgdex: 'https://api.tcgdex.net/v2',
    tcgdexAssets: 'https://assets.tcgdex.net — exact image paths checked with HTTP 200 image responses',
    pokemonTcgApi: 'https://api.pokemontcg.io/v2 — set me55c exact artwork references (third-party database)',
    cardmarket: 'Cardmarket official public product catalogue and price guide (game 6)',
    imports: importsIndex.sources ?? {},
  },
  tcgdex: {
    languages,
    totals: {
      languageCodesChecked: languages.length,
      languagesWithCards: available.length,
      setsInEnglish: english?.sets ?? 0,
      completeSetsInEnglish: english?.completeSets ?? 0,
      cardsInEnglish: english?.cards ?? 0,
      cardsWithMissingNumberInEnglish: english?.cardsWithMissingNumber ?? 0,
      cardsWithMissingArtworkBeforeImportsInEnglish: english?.cardsWithMissingArtworkBeforeImports ?? 0,
      cardsWithMissingArtworkInEnglish: english?.cardsWithMissingArtwork ?? 0,
      cardsWithArtworkAllLanguages: totalCardsWithArtwork,
      cardsAllLanguages: totalCards,
    },
    incompleteSetsEnglish: incompleteSets,
  },
  imports: {
    generatedAt: importsIndex.generatedAt,
    printedNumberOverrides: printedOverrideCount,
    artworkReferencesTotal: totalArtworkImports,
    artworkReferencesByLanguage: importCountsByLanguage,
    categories: {
      officiallyVerifiedRecords: 0,
      crossCheckedRecords: printedOverrideCount,
      thirdPartySourcedArtworkReferences: totalArtworkImports,
      note:
        'Printed-number overrides are cross-checked against published checklists and official card images. Artwork references are third-party exact-printing images whose HTTP path was verified. No record is labelled officially verified unless it came directly from an official Pokémon dataset.',
    },
  },
  cardmarket: {
    mirrorVersion: manifest.mirrorVersion,
    sourceKey: manifest.sourceKey,
    generatedAt: manifest.generatedAt,
    products: manifest.products?.entries ?? 0,
    priceGuideRows: manifest.priceGuide?.entries ?? 0,
    priceGuideCreatedAt: manifest.priceGuide?.createdAt ?? null,
    productsCreatedAt: manifest.products?.createdAt ?? null,
    ...cardmarketCoverage,
    limitations: [
      'The Cardmarket public product catalogue has product names and expansion IDs but no collector numbers.',
      'A TCGdex printing must link to a Cardmarket product ID before a price is matched. Name-only matching is never used.',
      'The public Price Guide has no condition split and no language split.',
      'Cardmarket API access for individual offers is restricted; Lowest Listings are not available without an approved provider.',
    ],
  },
  limitations: [
    'TCGdex is a free community catalogue. It can lag behind new releases or miss localized cards, variant links, collector numbers or artwork.',
    'Classic Collection reprints keep their original printed collector number and original printed total (for example 4/102). All 30 numbered cards are covered by verified overrides; other reprint subsets need their own audit.',
    'Swedish is not in TCGdex. PokeScan uses English metadata and labels the card Swedish.',
    'Dutch, Polish and Russian have no TCGdex card list at present. They are reported as unavailable, not covered.',
    'Missing artwork is never borrowed from another printing or invented. Only exact image URLs that returned HTTP 200 images were imported.',
  ],
};

const target = resolve(root, 'public/catalogue-coverage.json');
await writeFile(target, `${JSON.stringify(report, null, 2)}\n`);

const missingReport = {
  version: 1,
  generatedAt: report.generatedAt,
  summary: {
    languageCodesChecked: languages.length,
    languagesWithCards: available.length,
    cardsAllLanguages: totalCards,
    cardsWithMissingNumberAllLanguages: languages.reduce((sum, item) => sum + item.cardsWithMissingNumber, 0),
    cardsWithMissingArtworkBeforeImports: languages.reduce(
      (sum, item) => sum + item.cardsWithMissingArtworkBeforeImports,
      0
    ),
    cardsWithMissingArtworkAfterImports: languages.reduce((sum, item) => sum + item.cardsWithMissingArtwork, 0),
    importedArtworkReferences: totalArtworkImports,
    printedNumberOverrides: printedOverrideCount,
    unresolvedSetsByLanguage: Object.fromEntries(
      languages.map((item) => [item.code, item.unresolvedSets.length])
    ),
  },
  languages: missingReportLanguages,
};
const missingTarget = resolve(root, 'public/catalogue-missing-report.json');
await writeFile(missingTarget, `${JSON.stringify(missingReport)}\n`);

console.log(
  `wrote ${target}: ${report.tcgdex.totals.setsInEnglish} English sets, ${report.tcgdex.totals.cardsInEnglish} English cards, ${report.tcgdex.totals.languagesWithCards} languages with cards, ${report.tcgdex.totals.cardsWithMissingArtworkInEnglish} English cards without artwork after ${totalArtworkImports} verified artwork imports`
);
console.log(`wrote ${missingTarget}: ${missingReport.summary.cardsWithMissingArtworkAfterImports} cards without artwork remain`);
