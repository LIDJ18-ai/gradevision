import type {
  Finish,
  IdentifiedCard,
  IdentifyResult,
  LanguageCode,
  OcrParse,
  OcrReading,
  TcgdexLanguage,
} from '@/types';
import { LANGUAGE_BY_CODE, languageLabel, tcgdexLanguageFor } from '@/data/languages';
import {
  confidenceFor,
  detectScript,
  levenshtein,
  localIdMatches,
  localIdSearchVariants,
  nameSimilarity,
  normalizeSetCode,
  parseOcr,
  scoreCandidate,
} from '@/lib/ocrParse';
import {
  CatalogueError,
  getCardDetail,
  getEnglishImageBase,
  getSetDetail,
  searchCards,
  type TcgCardBrief,
  type TcgCardDetail,
} from '@/lib/tcgdex';
import { buildIdentifiedCard } from '@/lib/variants';
import { imageSimilarity, type FinishHint } from '@/lib/image';

interface PoolItem {
  language: LanguageCode;
  searchLanguage: TcgdexLanguage;
  brief: TcgCardBrief;
  exactNumber: boolean;
  order: number;
}

interface LanguageMatches {
  language: LanguageCode;
  searchLanguage: TcgdexLanguage;
  exact: TcgCardBrief[];
  names: TcgCardBrief[];
  numberOnly: TcgCardBrief[];
}

function addPoolItem(
  pool: Map<string, PoolItem>,
  language: LanguageCode,
  searchLanguage: TcgdexLanguage,
  briefs: TcgCardBrief[],
  exactNumber: boolean
) {
  for (const brief of briefs) {
    const key = `${language}:${brief.id}`;
    const existing = pool.get(key);
    if (existing) {
      if (exactNumber) existing.exactNumber = true;
      continue;
    }
    pool.set(key, {
      language,
      searchLanguage,
      brief,
      exactNumber,
      order: pool.size,
    });
  }
}

/**
 * Languages to search automatically. English is the default for Latin-script
 * cards; non-Latin scripts are searched in their own catalogue language so a
 * Japanese card is never mistaken for an English card.
 */
export function autoSearchLanguages(parse: OcrParse): LanguageCode[] {
  if (parse.script === 'japanese') return ['ja'];
  if (parse.script === 'korean') return ['ko'];
  if (parse.script === 'cyrillic') return ['ru'];
  if (parse.script === 'han') return ['zh-tw', 'zh-cn', 'ja'];
  return ['en'];
}

function dedupeBriefs(briefs: TcgCardBrief[]): TcgCardBrief[] {
  const seen = new Set<string>();
  const out: TcgCardBrief[] = [];
  for (const brief of briefs) {
    if (seen.has(brief.id)) continue;
    seen.add(brief.id);
    out.push(brief);
  }
  return out;
}

async function searchLanguage(language: LanguageCode, parse: OcrParse): Promise<LanguageMatches> {
  const def = LANGUAGE_BY_CODE[language];
  const searchLanguage: TcgdexLanguage = def?.tcgdex ?? 'en';
  // Try every cleaned title candidate, not just the first few: noisy recovery
  // lines can precede the real name, and the exact name+number lookup must not
  // miss it (otherwise only the limited number-only pool remains).
  const queries = parse.nameQueries.slice(0, 10);
  const numberVariants = parse.number ? localIdSearchVariants(parse.number.localId) : [];

  const exact: TcgCardBrief[] = [];
  const names: TcgCardBrief[] = [];
  let numberOnly: TcgCardBrief[] = [];

  // Number-first queries: exact card number plus the name read from the title.
  // The localId spelling variants (58, 058, 0058) are requested in parallel.
  if (numberVariants.length > 0) {
    if (queries.length > 0) {
      for (const query of queries) {
        const batches = await Promise.all(
          numberVariants.map((localId) => searchCards(searchLanguage, { name: query, localId, limit: 20 }))
        );
        // TCGdex can ignore a name filter when no card matches and return every
        // card with that localId. Keep only briefs whose name fits the query.
        const hypotheses = [query, ...parse.cleanedLines, ...parse.nameQueries.slice(0, 2)];
        const found = dedupeBriefs(batches.flat()).filter(
          (brief) => nameSimilarity(hypotheses, brief.name) >= 0.5
        );
        if (found.length > 0) {
          exact.push(...found);
          break;
        }
      }
    }
    // When the title was too noisy and name+number found nothing, look up the
    // collector number alone. Total/set filters and artwork then narrow it.
    if (exact.length === 0) {
      const batches = await Promise.all(
        numberVariants.map((localId) => searchCards(searchLanguage, { localId, limit: 250 }))
      );
      numberOnly = dedupeBriefs(batches.flat()).slice(0, 80);
    }
  }

  // Name-only queries: show alternatives and recover when the number was
  // missing or misread. Keep all same-name printings so artwork can rank them.
  if (queries.length > 0) {
    for (const query of queries) {
      const results = await searchCards(searchLanguage, { name: query, limit: 250 });
      if (results.length > 0) {
        names.push(...results);
        break;
      }
    }
  }

  return { language, searchLanguage, exact, names, numberOnly };
}

async function detailToCandidate(
  detail: TcgCardDetail,
  language: LanguageCode,
  searchLanguage: TcgdexLanguage,
  fallbackImageBase?: string | null
): Promise<IdentifiedCard> {
  let fallback = fallbackImageBase ?? null;
  if (!detail.image && !fallback) {
    fallback = await getEnglishImageBase(detail.id);
  }
  return buildIdentifiedCard(detail, {
    language,
    tcgdexLanguage: searchLanguage,
    fallbackImageBase: fallback,
  });
}

function selectPoolForDetails(pool: PoolItem[], parse: OcrParse): PoolItem[] {
  const hypotheses = [...parse.cleanedLines, ...parse.nameQueries];
  const sorted = [...pool].sort((a, b) => {
    if (a.exactNumber !== b.exactNumber) return a.exactNumber ? -1 : 1;
    const simDiff = nameSimilarity(hypotheses, b.brief.name) - nameSimilarity(hypotheses, a.brief.name);
    if (Math.abs(simDiff) > 0.001) return simDiff;
    return a.order - b.order;
  });

  const selected: PoolItem[] = [];
  const perLanguage = new Map<LanguageCode, number>();
  for (const item of sorted) {
    if (selected.length >= 14) break;
    if (item.exactNumber) {
      selected.push(item);
      perLanguage.set(item.language, (perLanguage.get(item.language) ?? 0) + 1);
    }
  }
  for (const item of sorted) {
    if (selected.length >= 14) break;
    if (item.exactNumber) continue;
    const count = perLanguage.get(item.language) ?? 0;
    if (count >= 2) continue;
    selected.push(item);
    perLanguage.set(item.language, count + 1);
  }
  return selected;
}

/**
 * Rank a large name-only pool by artwork similarity. Catalogue briefs already
 * include image bases, so this works before card details are downloaded. It is
 * used only when the collector number is missing or unreliable.
 */
async function shortlistByArtwork(
  crop: HTMLCanvasElement,
  items: PoolItem[],
  parse: OcrParse,
  limit = 10
): Promise<PoolItem[]> {
  const unique = new Map<string, PoolItem>();
  for (const item of items) {
    if (!item.brief.image) continue;
    const key = `${item.language}:${item.brief.id}`;
    if (!unique.has(key)) unique.set(key, item);
  }
  const queue = [...unique.values()].slice(0, 150);
  const scored: Array<{ item: PoolItem; sim: number }> = [];
  const workers = Array.from({ length: 10 }, async () => {
    while (queue.length > 0) {
      const item = queue.shift();
      if (!item) break;
      const sim = await imageSimilarity(crop, item.brief.image ?? null);
      if (sim != null) scored.push({ item, sim });
    }
  });
  await Promise.all(workers);
  const hypotheses = [...parse.cleanedLines, ...parse.nameQueries];
  scored.sort((a, b) => b.sim - a.sim || nameSimilarity(hypotheses, b.item.brief.name) - nameSimilarity(hypotheses, a.item.brief.name));
  return scored.slice(0, limit).map(({ item }) => item);
}

function numberTotalMatches(parse: OcrParse, candidate: IdentifiedCard): boolean {
  if (!parse.number?.total) return false;
  if (!localIdMatches(parse.number.localId, candidate.localId)) return false;
  const total = Number(parse.number.total);
  return Number(candidate.setOfficial) === total || Number(candidate.setTotal) === total;
}

/**
 * Full automatic identification: OCR parse -> number/name catalogue search ->
 * candidate scoring (name, collector number, set total/code, language, rarity,
 * artwork) -> ranked matches.
 */
export async function identifyCardFromReading(
  reading: OcrReading,
  crop: HTMLCanvasElement,
  options: { language?: LanguageCode | null; finishHint?: FinishHint | null; preferArtwork?: boolean } = {}
): Promise<IdentifyResult> {
  const parse = parseOcr(reading);
  const warnings: string[] = [];
  const finishHint = options.finishHint ?? null;
  const searchLanguages = options.language ? [options.language] : autoSearchLanguages(parse);
  const primarySearchLanguage = searchLanguages[0];
  const preferredLanguage = options.language ?? (searchLanguages.length === 1 ? searchLanguages[0] : null);

  if (primarySearchLanguage === 'en' && parse.script === 'japanese') {
    warnings.push(
      'This photo looks Japanese. You are searching English cards, so it was not treated as English. Change Card language to Japanese to identify it.'
    );
  } else if (
    primarySearchLanguage === 'en' &&
    parse.script === 'latin' &&
    parse.suggestedLanguage &&
    parse.suggestedLanguage !== 'en' &&
    parse.suggestedLanguage !== 'ja'
  ) {
    warnings.push(
      `The card text looks ${languageLabel(parse.suggestedLanguage)}. You are searching English cards; change Card language if this is not an English card.`
    );
  }

  const noMatchMessage = () =>
    primarySearchLanguage === 'en'
      ? 'No English card matched this photo. An English version may not exist, or the name/number was not readable. Change Card language or search manually below.'
      : `No ${languageLabel(primarySearchLanguage)} card matched this photo. That language version may not exist. Try another language or search manually below.`;

  if (!parse.nameQueries.length && !parse.number) {
    return {
      reading,
      parse,
      candidates: [],
      warnings: [
        ...warnings,
        'The scanner could not read a card name or number from this photo. Take a sharper, closer photo with the whole card in frame, or search manually below.',
      ],
      ocrError: null,
      finishHint,
    };
  }

  const settled = await Promise.allSettled(searchLanguages.map((language) => searchLanguage(language, parse)));

  const pool = new Map<string, PoolItem>();
  const numberOnlyItems: PoolItem[] = [];
  const errors: string[] = [];
  let numberOnlyOrder = 0;
  for (const result of settled) {
    if (result.status === 'rejected') {
      const reason = result.reason;
      errors.push(reason instanceof Error ? reason.message : String(reason));
      continue;
    }
    const { language, searchLanguage: searchLang, exact, names, numberOnly } = result.value;
    addPoolItem(pool, language, searchLang, exact, true);
    addPoolItem(pool, language, searchLang, names, false);
    for (const brief of numberOnly) {
      numberOnlyItems.push({
        language,
        searchLanguage: searchLang,
        brief,
        exactNumber: true,
        order: numberOnlyOrder++,
      });
    }
  }

  if (errors.length === settled.length) {
    throw new CatalogueError(errors[0] ?? 'The card catalogue could not be reached.');
  }
  if (errors.length > 0) warnings.push('Some catalogue languages could not be checked. Results may be incomplete.');

  const selected = selectPoolForDetails([...pool.values()], parse);
  if (selected.length === 0 && numberOnlyItems.length === 0) {
    warnings.push(noMatchMessage());
    return { reading, parse, candidates: [], warnings, ocrError: null, finishHint };
  }

  const fetchDetails = async (items: PoolItem[]): Promise<IdentifiedCard[]> => {
    const details = await Promise.allSettled(
      items.map(async (item) => {
        const detail = await getCardDetail(item.searchLanguage, item.brief.id);
        return detailToCandidate(detail, item.language, item.searchLanguage);
      })
    );
    const out: IdentifiedCard[] = [];
    for (const result of details) {
      if (result.status === 'fulfilled') out.push(result.value);
    }
    return out;
  };

  const candidateMap = new Map<string, IdentifiedCard>();
  if (selected.length > 0) {
    for (const candidate of await fetchDetails(selected)) candidateMap.set(candidate.key, candidate);
  }

  const scoreHypotheses = [...parse.cleanedLines, ...parse.nameQueries.slice(0, 2)];

  // Number-only lookup: filter by the printed set total before scoring. This
  // resolves full-art and noisy-title cards from the collector number alone.
  if (numberOnlyItems.length > 0) {
    const total = parse.number?.total != null ? Number(parse.number.total) : null;
    const numberOnlyCandidates = await fetchDetails(numberOnlyItems.slice(0, 80));
    for (const candidate of numberOnlyCandidates) {
      let keep: boolean;
      if (total != null) {
        keep = Number(candidate.setOfficial) === total || Number(candidate.setTotal) === total;
      } else {
        keep = nameSimilarity(scoreHypotheses, candidate.name) >= 0.65;
      }
      if (keep && !candidateMap.has(candidate.key)) candidateMap.set(candidate.key, candidate);
    }
  }

  if (candidateMap.size === 0) {
    warnings.push(noMatchMessage());
    return { reading, parse, candidates: [], warnings, ocrError: null, finishHint };
  }

  // Is the number read reliable? It must match a candidate's collector number,
  // name, and (when a total was read) the set total.
  const numberReliable =
    parse.number != null &&
    [...candidateMap.values()].some((candidate) => {
      if (!localIdMatches(parse.number!.localId, candidate.localId)) return false;
      if (nameSimilarity(scoreHypotheses, candidate.name) < 0.8) return false;
      if (parse.number!.total == null) return true;
      const total = Number(parse.number!.total);
      return Number(candidate.setOfficial) === total || Number(candidate.setTotal) === total;
    });

  // The number was missing, misread or truncated. Catalogue names can return
  // many artworks with the same name, so rank all briefs by artwork similarity
  // and fetch the strongest details. This separates cards with similar names
  // and artworks without relying on one noisy OCR pass.
  if (!numberReliable) {
    const shortlist = await shortlistByArtwork(crop, [...pool.values(), ...numberOnlyItems], parse, 10);
    const missing = shortlist.filter((item) => !candidateMap.has(`${item.language}:${item.brief.id}`));
    if (missing.length > 0) {
      for (const candidate of await fetchDetails(missing)) {
        if (!candidateMap.has(candidate.key)) candidateMap.set(candidate.key, candidate);
      }
    }
  }

  const candidates = [...candidateMap.values()];

  // Compare the printed set code (for example OBF) with each candidate set.
  // This separates reprints that share a name and even the same artwork.
  if (parse.setCodeCandidates.length > 0) {
    const sets = new Map<string, { language: TcgdexLanguage; setId: string }>();
    for (const candidate of candidates) {
      if (!candidate.setId) continue;
      const setKey = `${candidate.tcgdexLanguage}:${candidate.setId}`;
      if (!sets.has(setKey)) sets.set(setKey, { language: candidate.tcgdexLanguage, setId: candidate.setId });
    }
    const codes = new Map<string, string>();
    await Promise.all(
      [...sets.entries()].map(async ([setKey, value]) => {
        try {
          const info = await getSetDetail(value.language, value.setId);
          codes.set(setKey, info.abbreviation?.official ?? info.tcgOnline ?? info.id ?? value.setId);
        } catch {
          // Fall back to the set id; a failed set lookup must not block identification.
        }
      })
    );
    for (const candidate of candidates) {
      const setKey = `${candidate.tcgdexLanguage}:${candidate.setId}`;
      candidate.setCode = codes.get(setKey) ?? candidate.setId ?? null;
    }
  }

  // Ignore noisy OCR "set codes" that do not match any candidate set. A real
  // read code such as OBF still penalises the wrong-set candidates.
  let scoringParse = parse;
  if (parse.setCodeCandidates.length > 0) {
    const candidateCodes = candidates
      .flatMap((candidate) => [candidate.setCode, candidate.setId])
      .filter((value): value is string => Boolean(value))
      .map(normalizeSetCode)
      .filter(Boolean);
    const effective = parse.setCodeCandidates.filter((raw) => {
      const code = normalizeSetCode(raw);
      return candidateCodes.some(
        (candidateCode) =>
          candidateCode === code ||
          (candidateCode.length >= 3 && code.length >= 3 && levenshtein(candidateCode, code) <= 1)
      );
    });
    if (effective.length !== parse.setCodeCandidates.length) {
      scoringParse = { ...parse, setCodeCandidates: effective };
    }
  }

  // Multi-pass mode: when the title OCR is noisy/weak, artwork is the strongest
  // independent evidence. Give it real weight so a wrong-name candidate with
  // the same collector number cannot hide the visually matching printing.
  const scoreFor = (candidate: IdentifiedCard, visualScore?: number) => {
    const scored = scoreCandidate(scoringParse, candidate, visualScore, preferredLanguage);
    // When the collector number could not be read, name-only matches are
    // ambiguous between many printings. Artwork becomes the deciding evidence.
    if (options.preferArtwork && visualScore != null && (scored.nameScore < 0.55 || !scoringParse.number)) {
      return { ...scored, score: Math.min(1, scored.score + 0.28 * visualScore) };
    }
    return scored;
  };

  // Pre-score without artwork, then compare artwork for the strongest candidates.
  const preScored = candidates
    .map((candidate) => ({
      candidate,
      scored: scoreFor(candidate, undefined),
    }))
    .sort((a, b) => b.scored.score - a.scored.score)
    .slice(0, 20);

  const visualScores = await Promise.all(
    preScored.map(async ({ candidate }) => {
      try {
        return await imageSimilarity(crop, candidate.imageBase);
      } catch {
        return null;
      }
    })
  );
  const visualByKey = new Map<string, number | null>();
  preScored.forEach(({ candidate }, index) => visualByKey.set(candidate.key, visualScores[index]));

  let finalScored = candidates
    .map((candidate) => ({
      candidate,
      scored: scoreFor(candidate, visualByKey.get(candidate.key) ?? undefined),
    }))
    .sort((a, b) => b.scored.score - a.scored.score);

  // Pass 4 completeness: make sure every card shown in the top 8 has an
  // artwork score, even if it entered the shortlist by collector number.
  const missingVisual = finalScored.slice(0, 8).filter(({ candidate }) => !visualByKey.has(candidate.key));
  if (missingVisual.length > 0) {
    const extraScores = await Promise.all(
      missingVisual.map(async ({ candidate }) => {
        try {
          return await imageSimilarity(crop, candidate.imageBase);
        } catch {
          return null;
        }
      })
    );
    missingVisual.forEach(({ candidate }, index) => visualByKey.set(candidate.key, extraScores[index]));
    if (extraScores.some((score) => score != null)) {
      finalScored = candidates
        .map((candidate) => ({
          candidate,
          scored: scoreFor(candidate, visualByKey.get(candidate.key) ?? undefined),
        }))
        .sort((a, b) => b.scored.score - a.scored.score);
    }
  }

  const top = finalScored[0];
  const second = finalScored[1];
  const topVisual = visualByKey.get(top.candidate.key) ?? null;
  const topTotalMatched = parse.number != null && numberTotalMatches(parse, top.candidate);
  const topConfidence = confidenceFor(
    top.scored.score,
    second?.scored.score ?? 0,
    top.scored.nameScore,
    top.scored.numberScore,
    topVisual,
    topTotalMatched
  );

  const ranked = finalScored.slice(0, 8).map(({ candidate, scored }, index) => {
    candidate.matchScore = scored.score;
    candidate.matchReasons = scored.reasons;
    candidate.matchNameScore = scored.nameScore;
    candidate.matchNumberScore = scored.numberScore;
    candidate.artworkScore = visualByKey.get(candidate.key) ?? null;
    candidate.matchTotalMatched = parse.number != null && numberTotalMatches(parse, candidate);
    candidate.confidence =
      index === 0
        ? topConfidence
        : scored.score >= 0.78 && scored.nameScore >= 0.8
          ? 'medium'
          : 'low';
    return candidate;
  });

  return {
    reading,
    parse,
    candidates: ranked,
    warnings,
    ocrError: null,
    finishHint,
  };
}

/**
 * Manual catalogue search. The user types a name and/or number. Without an
 * explicit language, English is searched by default; Japanese text searches
 * the Japanese catalogue.
 */
export async function searchCatalogueManual(
  query: string,
  number: string,
  language: LanguageCode | null
): Promise<IdentifiedCard[]> {
  const nameQuery = query.trim();
  const numberQuery = number.trim();
  if (!nameQuery && !numberQuery) return [];

  const script = detectScript(nameQuery);
  let languages: LanguageCode[];
  if (language) {
    languages = [language];
  } else if (script === 'japanese') {
    languages = ['ja'];
  } else if (script === 'korean') {
    languages = ['ko'];
  } else if (script === 'cyrillic') {
    languages = ['ru'];
  } else if (script === 'han') {
    languages = ['zh-tw', 'zh-cn', 'ja'];
  } else {
    languages = ['en'];
  }

  const numberVariants = numberQuery ? localIdSearchVariants(numberQuery) : [];
  const settled = await Promise.allSettled(
    languages.map(async (lang) => {
      const searchLanguage: TcgdexLanguage = tcgdexLanguageFor(lang);
      const exact: TcgCardBrief[] = [];
      const names: TcgCardBrief[] = [];
      if (nameQuery && numberVariants.length > 0) {
        for (const localId of numberVariants) {
          exact.push(...(await searchCards(searchLanguage, { name: nameQuery, localId, limit: 30 })));
        }
      } else if (numberVariants.length > 0) {
        for (const localId of numberVariants) {
          exact.push(...(await searchCards(searchLanguage, { localId, limit: 100 })));
        }
      }
      if (nameQuery) {
        names.push(...(await searchCards(searchLanguage, { name: nameQuery, limit: 100 })));
      }
      return { lang, searchLanguage, exact, names };
    })
  );

  const pool = new Map<string, PoolItem>();
  let failures = 0;
  for (const result of settled) {
    if (result.status === 'rejected') {
      failures++;
      continue;
    }
    const { lang, searchLanguage: searchLang, exact, names } = result.value;
    addPoolItem(pool, lang, searchLang, exact, true);
    addPoolItem(pool, lang, searchLang, names, false);
  }
  if (failures === settled.length) {
    throw new CatalogueError('The free card catalogue could not be reached. Check your internet connection and try again.');
  }

  const fakeParse: OcrParse = {
    rawTop: '',
    rawBottom: '',
    cleanedLines: nameQuery ? [nameQuery] : [],
    nameQueries: nameQuery ? [nameQuery] : [],
    number: numberQuery ? { localId: numberQuery, total: null, raw: numberQuery } : null,
    script,
    languageScores: {},
    explicitLanguage: language,
    suggestedLanguage: language,
    setCodeCandidates: [],
    rarityHints: [],
    debug: [],
  };

  const hypotheses = nameQuery ? [nameQuery] : [];
  const sorted = [...pool.values()].sort((a, b) => {
    if (a.exactNumber !== b.exactNumber) return a.exactNumber ? -1 : 1;
    if (numberQuery) {
      const aMatch = localIdMatches(a.brief.localId, numberQuery) ? 1 : 0;
      const bMatch = localIdMatches(b.brief.localId, numberQuery) ? 1 : 0;
      if (aMatch !== bMatch) return bMatch - aMatch;
    }
    const simDiff = nameSimilarity(hypotheses, b.brief.name) - nameSimilarity(hypotheses, a.brief.name);
    if (Math.abs(simDiff) > 0.001) return simDiff;
    return a.order - b.order;
  });

  const selected: PoolItem[] = [];
  const perLanguage = new Map<LanguageCode, number>();
  for (const item of sorted) {
    if (selected.length >= 14) break;
    const count = perLanguage.get(item.language) ?? 0;
    if (count >= (item.exactNumber ? 3 : 1)) continue;
    selected.push(item);
    perLanguage.set(item.language, count + 1);
  }

  const details = await Promise.allSettled(
    selected.map(async (item) => {
      const detail = await getCardDetail(item.searchLanguage, item.brief.id);
      return detailToCandidate(detail, item.language, item.searchLanguage);
    })
  );

  const candidates: IdentifiedCard[] = [];
  for (const result of details) {
    if (result.status !== 'fulfilled') continue;
    const candidate = result.value;
    const scored = scoreCandidate(fakeParse, candidate, undefined, languages[0]);
    candidate.matchScore = scored.score;
    candidate.matchReasons = scored.reasons;
    candidate.matchNameScore = scored.nameScore;
    candidate.matchNumberScore = scored.numberScore;
    candidate.matchTotalMatched = false;
    candidate.confidence =
      scored.score >= 0.86 && scored.nameScore >= 0.8 && scored.numberScore >= 0.9
        ? 'high'
        : scored.score >= 0.55
          ? 'medium'
          : 'low';
    candidates.push(candidate);
  }

  return candidates.sort((a, b) => b.matchScore - a.matchScore).slice(0, 14);
}

export function languageForPricing(language: LanguageCode): string {
  return languageLabel(language);
}

/** Used by tests and UI copy. */
export const FINISH_LABELS: Record<Finish, string> = {
  normal: 'Normal',
  holo: 'Holo',
  reverse: 'Reverse Holo',
  other: 'Special',
};
