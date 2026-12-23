import type { TcgdexLanguage } from '@/types';
import { TCGDEX_BASE, type TcgCardBrief } from '@/lib/tcgdex';
import { compactName, foldText, levenshtein, localIdMatches, normalizeLocalId } from '@/lib/ocrParse';
import { loadCachedJson } from '@/lib/catalogueCache';
import { customBrief, listCustomCatalogue } from '@/lib/customCatalogue';
import { loadCatalogueImports } from '@/lib/catalogueImports';
import { printedLocalIdForBrief } from '@/lib/catalogueOverrides';

/**
 * Full per-language card list. TCGdex serves every brief (id, localId, name,
 * image) in one small request (~2 MB, cached in memory). Having the whole list
 * lets manual search and OCR recovery work without relying on the server's
 * substring-only name filter, which misses partial and misspelled names and
 * returns cards in an unrelated order.
 */
const allCardsCache = new Map<string, Promise<TcgCardBrief[]>>();
const ALL_CARDS_CACHE_MAX_AGE_MS = 6 * 60 * 60 * 1000;

async function fetchAllCards(language: TcgdexLanguage): Promise<TcgCardBrief[]> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController();
    const timer = typeof window !== 'undefined' ? window.setTimeout(() => controller.abort(), 20000) : null;
    try {
      const response = await fetch(`${TCGDEX_BASE}/${language}/cards`, {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) throw new Error(`Catalogue request failed (HTTP ${response.status}).`);
      const data = (await response.json()) as TcgCardBrief[];
      if (!Array.isArray(data)) throw new Error('The catalogue returned an unexpected list.');
      return data;
    } catch (error) {
      lastError = error;
    } finally {
      if (timer != null) window.clearTimeout(timer);
    }
  }
  throw lastError instanceof Error ? lastError : new Error('The catalogue could not be reached.');
}

/** Base TCGdex card list, cached in memory and IndexedDB for faster repeat scans. */
async function getBaseCards(language: TcgdexLanguage): Promise<TcgCardBrief[]> {
  const cached = allCardsCache.get(language);
  if (cached) return cached;
  const promise = loadCachedJson<TcgCardBrief[]>(`tcgdex:cards:${language}`, {
    maxAgeMs: ALL_CARDS_CACHE_MAX_AGE_MS,
    loader: () => fetchAllCards(language),
  })
    .then(async (result) => {
      const cards = result.value;
      const imports = await loadCatalogueImports(language).catch(() => null);
      const artwork = imports?.artwork;
      if (!artwork || Object.keys(artwork).length === 0) return cards;
      // Repair missing brief artwork only where a verified exact image exists.
      // A cached list from an older app version is repaired here too.
      let changed = false;
      const repaired = cards.map((brief) => {
        if (brief.image) return brief;
        const found = artwork[brief.id];
        if (!found) return brief;
        changed = true;
        return { ...brief, image: found.imageBase };
      });
      return changed ? repaired : cards;
    });
  promise.catch(() => allCardsCache.delete(language));
  allCardsCache.set(language, promise);
  return promise;
}

export async function getAllCards(language: TcgdexLanguage): Promise<TcgCardBrief[]> {
  const [base, custom] = await Promise.all([
    getBaseCards(language),
    listCustomCatalogue(language).catch(() => []),
  ]);
  if (custom.length === 0) return base;
  const customIds = new Set(custom.map((record) => record.id));
  const merged = base.filter((brief) => !customIds.has(brief.id));
  for (const record of custom) merged.push(customBrief(record));
  return merged;
}

/** Test hook: clear only the in-memory base card list cache. */
export function resetAllCardsCacheForTests(): void {
  allCardsCache.clear();
}

function tokenize(value: string): string[] {
  return foldText(value)
    .split(/[^a-z0-9\u00c0-\u024f\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]+/u)
    .filter(Boolean);
}

/**
 * Relevance of one typed (or OCR-read) name against a catalogue card name.
 *   1.00 exact name
 *   0.94 word match (form suffix or extra words, e.g. "Mew ex" for "Mew")
 *   0.86 partial name (start or substring, e.g. "Pika" -> "Pikachu")
 *   <=0.84 typo tolerance (e.g. "Charizrd" -> "Charizard", "Mewto" -> "Mewtwo")
 */
export function nameQueryScore(query: string, candidateName: string): number {
  const q = compactName(query);
  const n = compactName(candidateName);
  if (!q || !n) return 0;
  if (q === n) return 1;

  const qTokens = tokenize(query);
  const nTokens = tokenize(candidateName);
  if (qTokens.length > 0 && nTokens.length > 0) {
    // Every typed word is a real word of the card name (in order). This handles
    // form names like "Mew ex" for "Mew" and "Charizard ex" for "Charizard".
    let searchFrom = 0;
    let allWords = true;
    for (const qToken of qTokens) {
      let found = -1;
      for (let i = searchFrom; i < nTokens.length; i++) {
        if (nTokens[i] === qToken) {
          found = i;
          break;
        }
      }
      if (found < 0) {
        allWords = false;
        break;
      }
      searchFrom = found + 1;
    }
    if (allWords) return 0.94;
  }

  // Whole-word matches are strong ("Red" for "Red & Blue"). Do not let a
  // short compact substring that crosses word boundaries ("ASIN" inside
  // "Erika's Invitation") look like a name match.
  const wholeTokens = qTokens.length > 0 && qTokens.every((qToken) => nTokens.some((nToken) => nToken === qToken));
  if (wholeTokens) return 0.92;
  if (q.length >= 3 && n.startsWith(q)) return q.length >= 4 ? 0.86 : 0.8;
  // Japanese kana titles are often cut off by a card in front or misread in
  // the last one or two characters. A shared leading run of at least four
  // characters is still real prefix evidence, but never a full-name match.
  if (/[\u3040-\u30ff\u3400-\u9fff]/u.test(q) && /[\u3040-\u30ff\u3400-\u9fff]/u.test(n)) {
    const qChars = [...q];
    const nChars = [...n];
    let common = 0;
    while (common < qChars.length && common < nChars.length && qChars[common] === nChars[common]) common += 1;
    if (common >= 4) return 0.86;
  }
  if (qTokens.length === 1 && q.length >= 4) {
    // A partial word, for example "zard" -> "Charizard".
    if (nTokens.some((token) => token.length >= 4 && token.includes(q))) return 0.82;
  }

  if (q.length >= 4) {
    const distance = levenshtein(q, n);
    const ratio = 1 - distance / Math.max(q.length, n.length);
    // Also compare against single name words so "Charizrd ex" can match a word.
    let wordRatio = 0;
    for (const token of nTokens) {
      if (token.length < 4) continue;
      const wordDistance = levenshtein(qTokens[0] ?? q, token);
      wordRatio = Math.max(wordRatio, 1 - wordDistance / Math.max(q.length, token.length));
    }
    const bestRatio = Math.max(ratio, qTokens.length === 1 ? wordRatio : 0);
    if (bestRatio >= 0.72) return Math.min(0.84, bestRatio * 0.9);
  }
  return 0;
}

export interface ScoredBrief {
  brief: TcgCardBrief;
  nameScore: number;
}

/** Rank every card in one language by name relevance. Pure and testable. */
export function rankCardsByName(
  cards: TcgCardBrief[],
  query: string,
  options: { minScore?: number; limit?: number } = {}
): ScoredBrief[] {
  const minScore = options.minScore ?? 0.45;
  const scored: ScoredBrief[] = [];
  for (const brief of cards) {
    const nameScore = nameQueryScore(query, brief.name);
    if (nameScore >= minScore) scored.push({ brief, nameScore });
  }
  scored.sort((a, b) => {
    if (b.nameScore !== a.nameScore) return b.nameScore - a.nameScore;
    // Stable, human-friendly order inside one match quality: card number, then id.
    const aDigits = /^\d+$/.test(normalizeLocalId(a.brief.localId)) ? Number(normalizeLocalId(a.brief.localId)) : 999999;
    const bDigits = /^\d+$/.test(normalizeLocalId(b.brief.localId)) ? Number(normalizeLocalId(b.brief.localId)) : 999999;
    if (aDigits !== bDigits) return aDigits - bDigits;
    return a.brief.id.localeCompare(b.brief.id);
  });
  return options.limit ? scored.slice(0, options.limit) : scored;
}

/** Cards whose collector number equals the typed number (leading zeros ignored). */
export function filterCardsByNumber(cards: TcgCardBrief[], number: string): TcgCardBrief[] {
  const trimmed = number.trim();
  if (!trimmed) return cards;
  return cards.filter((brief) => localIdMatches(printedLocalIdForBrief(brief), trimmed));
}

/**
 * Candidate briefs for a manual name/number search. Used for both manual
 * search and OCR recovery. Falls back to the simple search API only when the
 * full list cannot be loaded.
 */
export async function searchLocalCatalogue(
  language: TcgdexLanguage,
  nameQuery: string,
  numberQuery: string,
  options: { limit?: number; fetchBriefs?: (name: string) => Promise<TcgCardBrief[]> } = {}
): Promise<ScoredBrief[]> {
  const name = nameQuery.trim();
  const number = numberQuery.trim();
  const limit = options.limit ?? 40;
  let cards: TcgCardBrief[];
  try {
    cards = await getAllCards(language);
  } catch (error) {
    if (!options.fetchBriefs) throw error;
    if (!name) throw error;
    const briefs = await options.fetchBriefs(name);
    return rankCardsByName(number ? filterCardsByNumber(briefs, number) : briefs, name, { limit });
  }

  if (number) {
    const numbered = filterCardsByNumber(cards, number);
    if (!name) {
      // Number-only lookup: return the numbered cards in catalogue order.
      return numbered.slice(0, limit).map((brief) => ({ brief, nameScore: 0.5 }));
    }
    const ranked = rankCardsByName(numbered, name, { limit, minScore: 0.35 });
    return ranked;
  }
  if (!name) return [];
  return rankCardsByName(cards, name, { limit });
}
