#!/usr/bin/env node
/**
 * Build the public catalogue coverage report.
 *
 * Sources:
 *   - TCGdex v2 public API (sets and card briefs for every supported language).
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

const languages = [];
const incompleteSets = [];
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
  const missingNumber = safeCards.filter((card) => !card.localId || !String(card.localId).trim()).length;
  const missingArtwork = safeCards.filter((card) => !card.image).length;
  const setsWithMissingCounts = safeSets.filter((set) => {
    const counts = set.cardCount;
    if (!counts) return true;
    return !(Number(counts.official) > 0 || Number(counts.total) > 0);
  }).length;
  const incomplete = safeSets.filter((set) => {
    const counts = set.cardCount;
    if (!counts) return true;
    return counts.official == null || counts.total == null || counts.official !== counts.total;
  });
  if (code === 'en') {
    for (const set of incomplete) {
      const counts = set.cardCount ?? {};
      incompleteSets.push({
        id: set.id,
        name: set.name,
        official: counts.official ?? null,
        total: counts.total ?? null,
        reason:
          counts.official == null || counts.total == null
            ? 'Missing card count metadata.'
            : counts.official !== counts.total
              ? `Catalogue lists ${counts.official} official cards of ${counts.total} total entries. A higher total can be expected when secret rares exist; check the set before assuming cards are missing.`
              : 'Incomplete set metadata.',
      });
    }
  }
  languages.push({
    code,
    label,
    available: safeCards.length > 0,
    sets: safeSets.length,
    cards: safeCards.length,
    cardsWithMissingNumber: missingNumber,
    cardsWithMissingArtwork: missingArtwork,
    setsWithMissingCardCounts: setsWithMissingCounts,
    incompleteSets: incomplete.length,
    note:
      safeCards.length === 0
        ? 'TCGdex has no card list in this language. PokeScan labels the language as unsupported for automatic matching.'
        : undefined,
  });
}

const available = languages.filter((item) => item.available);
const report = {
  version: 1,
  generatedAt: new Date().toISOString(),
  sources: {
    tcgdex: 'https://api.tcgdex.net/v2',
    cardmarket: 'Cardmarket official public product catalogue and price guide (game 6)',
  },
  tcgdex: {
    languages: languages,
    totals: {
      languageCodesChecked: languages.length,
      languagesWithCards: available.length,
      setsInEnglish: languages.find((item) => item.code === 'en')?.sets ?? 0,
      cardsInEnglish: languages.find((item) => item.code === 'en')?.cards ?? 0,
      cardsWithMissingNumberInEnglish:
        languages.find((item) => item.code === 'en')?.cardsWithMissingNumber ?? 0,
      cardsWithMissingArtworkInEnglish:
        languages.find((item) => item.code === 'en')?.cardsWithMissingArtwork ?? 0,
    },
    incompleteSetsEnglish: incompleteSets,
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
    'Classic Collection reprints can keep the original printed collector number while TCGdex stores a subset position. Verified printed-number overrides cover known cases only.',
    'Swedish is not in TCGdex. PokeScan uses English metadata and labels the card Swedish.',
    'Dutch, Polish and Russian have no TCGdex card list at present. They are reported as unavailable, not covered.',
    'Missing artwork is not borrowed from another printing or invented.',
  ],
};

const target = resolve(root, 'public/catalogue-coverage.json');
await writeFile(target, `${JSON.stringify(report, null, 2)}\n`);
console.log(
  `wrote ${target}: ${report.tcgdex.totals.setsInEnglish} English sets, ${report.tcgdex.totals.cardsInEnglish} English cards, ${report.tcgdex.totals.languagesWithCards} languages with cards, ${report.tcgdex.totals.cardsWithMissingArtworkInEnglish} English cards without artwork`
);
