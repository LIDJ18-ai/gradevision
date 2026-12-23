/**
 * Local set index (set id, name, official abbreviation, expansion-symbol URL).
 *
 * The index comes from the free TCGdex catalogue and is stored as a small
 * static file. It lets the scanner:
 *   - resolve a typed set code such as "CRI 038" to set me04 (Chaos Rising),
 *   - compare a printed set code with the real set abbreviation,
 *   - load the matching expansion-symbol reference image.
 *
 * Nothing here calls a paid service. When the index file cannot be loaded the
 * scanner keeps working without set-code search or symbol references.
 */

import { printedLocalIdForBrief } from '@/lib/catalogueOverrides';

export interface SetIndexEntry {
  id: string;
  name: string;
  abbreviation: string | null;
  tcgOnline: string | null;
  symbol: string | null;
  releaseDate?: string | null;
  serie?: string | null;
  cardCount?: { official?: number | null; total?: number | null } | null;
}

const setIndexPromises = new Map<string, Promise<SetIndexEntry[]>>();

export function normaliseSetCode(value: string): string {
  let code = value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (code.startsWith('5V')) code = `SV${code.slice(2)}`;
  return code;
}

function codeDistance(a: string, b: string): number {
  if (a === b) return 0;
  const rows = a.length + 1;
  const cols = b.length + 1;
  let previous = Array.from({ length: cols }, (_, index) => index);
  for (let i = 1; i < rows; i++) {
    const current = new Array<number>(cols);
    current[0] = i;
    for (let j = 1; j < cols; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
    }
    previous = current;
  }
  return previous[cols - 1];
}

/** All sets whose official abbreviation, online code or id equals the code. */
export function findSetsByCode(index: SetIndexEntry[], rawCode: string): SetIndexEntry[] {
  const code = normaliseSetCode(rawCode);
  if (code.length < 2) return [];
  const exact = index.filter((set) => {
    const codes = [set.abbreviation, set.tcgOnline, set.id]
      .filter((value): value is string => Boolean(value))
      .map(normaliseSetCode);
    return codes.includes(code);
  });
  if (exact.length > 0) return exact;
  // One-letter OCR or typing slip for a code of three or more characters.
  // Accept only a unique close match; an ambiguous code resolves to nothing.
  if (code.length < 3) return [];
  const fuzzy = index.filter((set) => {
    const codes = [set.abbreviation, set.tcgOnline]
      .filter((value): value is string => Boolean(value))
      .map(normaliseSetCode)
      .filter((value) => value.length >= 3);
    return codes.some((candidate) => codeDistance(candidate, code) <= 1);
  });
  const uniqueIds = new Set(fuzzy.map((set) => set.id));
  return uniqueIds.size === 1 ? fuzzy : [];
}

const CARD_NAME_WORDS = new Set(['EX', 'GX', 'V', 'VMAX', 'VSTAR', 'LV', 'HP', 'IN', 'RR']);

export interface ManualQuery {
  /** Remaining words for the card name. */
  nameQuery: string;
  /** Collector number (leading zeros kept for matching). */
  number: string;
  /** Printed set total from a typed fraction such as 2/130. */
  total: string;
  /** Set ids resolved from a typed set code. */
  setIds: string[];
  /** Codes that were found in the set index. */
  setCodes: string[];
}

/**
 * Split a typed query such as "CRI 038", "Phantump CRI 038" or "CRI038" into
 * a name, a collector number and a set id. Works only with real set codes from
 * the set index, so a normal card-name word is never treated as a set code.
 */
export function parseManualCardQuery(query: string, number: string, index: SetIndexEntry[]): ManualQuery {
  const tokens = query.trim().split(/\s+/).filter(Boolean);
  const nameTokens: string[] = [];
  const setIds = new Set<string>();
  const setCodes: string[] = [];
  let resolvedNumber = number.trim();
  let resolvedTotal = '';
  const addCode = (raw: string) => {
    const sets = findSetsByCode(index, raw);
    for (const set of sets) {
      setIds.add(set.id);
      if (!setCodes.includes(normaliseSetCode(raw))) setCodes.push(normaliseSetCode(raw));
    }
    return sets.length > 0;
  };
  const isNumberToken = (value: string) => /^\d{1,4}(?:\s*\/\s*\d{1,4})?$/.test(value);

  for (const token of tokens) {
    // A typed set id or code can contain digits (for example SV03 = sv03, the
    // Scarlet & Violet Obsidian Flames set id), so try the whole token first.
    // Set ids can contain hyphens (P-A, 30th-c). Try the whole token as a real
    // set id/code before treating it as part of the card name.
    const codeLikeToken =
      (/^[A-Z0-9]+$/.test(token) && /[A-Z]/.test(token)) ||
      /^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)+$/.test(token);
    if (codeLikeToken && !CARD_NAME_WORDS.has(token) && addCode(token)) {
      continue;
    }
    // "CRI038" / "CRI-038": a set code and a collector number in one token.
    const joined = token.match(/^([A-Za-z]{2,5})-?(\d{2,4})$/);
    if (joined && addCode(joined[1])) {
      if (!resolvedNumber) resolvedNumber = joined[2];
      continue;
    }
    if (isNumberToken(token)) {
      if (!resolvedNumber) {
        const [localId, total] = token.split('/');
        resolvedNumber = localId.trim();
        if (total && !resolvedTotal) resolvedTotal = total.trim();
        continue;
      }
    }
    nameTokens.push(token);
  }
  return {
    nameQuery: nameTokens.join(' ').trim(),
    number: resolvedNumber,
    total: resolvedTotal,
    setIds: [...setIds],
    setCodes,
  };
}

/** Cards from specific sets, optionally narrowed by name and number. */
export function filterCardsBySet(
  cards: Array<{ id: string; localId: string; name: string; image?: string | null }>,
  setIds: string[],
  number: string,
  nameQuery: string,
  scoreName: (query: string, name: string) => number
): Array<{ brief: (typeof cards)[number]; nameScore: number }> {
  const prefixes = setIds.map((setId) => `${setId}-`);
  const result: Array<{ brief: (typeof cards)[number]; nameScore: number }> = [];
  for (const brief of cards) {
    if (!prefixes.some((prefix) => brief.id.startsWith(prefix))) continue;
    if (number && !localIdEqual(printedLocalIdForBrief(brief), number)) continue;
    if (nameQuery) {
      const score = scoreName(nameQuery, brief.name);
      if (score < 0.35) continue;
      result.push({ brief, nameScore: score });
    } else {
      result.push({ brief, nameScore: 0.5 });
    }
  }
  return result;
}

function localIdEqual(a: string, b: string): boolean {
  const trim = (value: string) => value.trim().toUpperCase().replace(/^([A-Z-]*?)0+(\d)/, '$1$2');
  return trim(a) === trim(b);
}

/**
 * Load the local set index for a language once. English and Japanese are built
 * from the same TCGdex set endpoint. Japanese set ids (SV1S, SV7, M6a, ...) are
 * not in the English index, so they need their own small index file.
 * Returns an empty list on failure.
 */
export function getSetIndex(language: 'en' | 'ja' = 'en'): Promise<SetIndexEntry[]> {
  const cached = setIndexPromises.get(language);
  if (cached) return cached;
  const promise = (async () => {
    try {
      const base = import.meta.env.BASE_URL ?? '/';
      const response = await fetch(`${base}set-index-${language}.json`);
      if (!response.ok) return [];
      const payload = (await response.json()) as { sets?: SetIndexEntry[] };
      return Array.isArray(payload.sets) ? payload.sets : [];
    } catch {
      return [];
    }
  })();
  setIndexPromises.set(language, promise);
  return promise;
}

/** Test hook: replace or clear the cached set indexes. */
export function resetSetIndexForTests(index: SetIndexEntry[] | null = null): void {
  setIndexPromises.clear();
  if (index) setIndexPromises.set('en', Promise.resolve(index));
}
