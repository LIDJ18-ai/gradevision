#!/usr/bin/env node
/**
 * Build the small local set index used for set-code search and expansion-symbol
 * matching. Data comes from the free TCGdex API and is stored as a static file
 * in public/ so the browser does not need extra requests per set.
 *
 * Usage: node scripts/build-set-index.mjs
 */
import { writeFile } from 'node:fs/promises';

const LANGUAGE = process.argv[2] ?? 'en';
const BASE = `https://api.tcgdex.net/v2/${LANGUAGE}`;

async function getJson(url) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch(url, { headers: { Accept: 'application/json' } });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.json();
    } catch (error) {
      if (attempt === 2) throw error;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  throw new Error('unreachable');
}

const briefs = await getJson(`${BASE}/sets`);
const sets = [];
let next = 0;
async function worker() {
  for (;;) {
    const index = next++;
    if (index >= briefs.length) return;
    const brief = briefs[index];
    try {
      const detail = await getJson(`${BASE}/sets/${encodeURIComponent(brief.id)}`);
      sets.push({
        id: detail.id,
        name: detail.name,
        abbreviation: detail.abbreviation?.official ?? null,
        tcgOnline: detail.tcgOnline ?? null,
        symbol: detail.symbol ?? null,
        releaseDate: detail.releaseDate ?? null,
        serie: detail.serie?.name ?? null,
        cardCount: detail.cardCount ?? null,
      });
    } catch (error) {
      console.error(`skip ${brief.id}: ${error instanceof Error ? error.message : error}`);
    }
  }
}
await Promise.all(Array.from({ length: 10 }, () => worker()));
sets.sort((a, b) => a.id.localeCompare(b.id));
const payload = {
  version: 1,
  language: 'en',
  generatedAt: new Date().toISOString(),
  source: `https://api.tcgdex.net/v2/${LANGUAGE}/sets`,
  sets,
};
const target = new URL(`../public/set-index-${LANGUAGE}.json`, import.meta.url);
await writeFile(target, JSON.stringify(payload));
console.log(`wrote ${sets.length} sets to public/set-index-${LANGUAGE}.json`);
