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
  extractNameQueries,
  levenshtein,
  localIdMatches,
  localIdSearchVariants,
  nameSimilarity,
  normalizeSetCode,
  numberLocalIds,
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
import type { FinishHint } from '@/lib/image';
import {
  compareCardVisual,
  searchVisualCatalogue,
  visualSimilarity,
  type VisualComparison,
  type VisualIndexEntry,
} from '@/lib/visualEngine';
import {
  filterCardsByNumber,
  getAllCards,
  nameQueryScore,
  rankCardsByName,
  searchLocalCatalogue,
  type ScoredBrief,
} from '@/lib/catalogueIndex';
import {
  filterCardsBySet,
  getSetIndex,
  parseManualCardQuery,
  type SetIndexEntry,
} from '@/lib/setIndex';
import { recogniseSetSymbol, type SymbolCandidate } from '@/lib/setSymbolRecognition';
import { printedLocalIdForBrief } from '@/lib/catalogueOverrides';
import {
  customRecordToIdentifiedCard,
  getCustomCatalogueRecord,
  isCustomCatalogueId,
} from '@/lib/customCatalogue';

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
  // English is the default. When Latin-script rules text clearly points to one
  // other supported language, try that language first and keep English second.
  const latinCandidates: LanguageCode[] = ['de', 'fr', 'es', 'it', 'pt'];
  const suggested = parse.suggestedLanguage;
  if (suggested && latinCandidates.includes(suggested)) {
    const score = parse.languageScores[suggested] ?? 0;
    const english = parse.languageScores.en ?? 0;
    if (score >= 3 && score >= english + 1) return [suggested, 'en'];
  }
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
  const numberVariants = parse.number
    ? [...new Set(numberLocalIds(parse.number).flatMap((localId) => localIdSearchVariants(localId)))]
    : [];
  const hypotheses = [...parse.cleanedLines, ...parse.nameQueries.slice(0, 2)];

  const exact: TcgCardBrief[] = [];
  const names: TcgCardBrief[] = [];
  let numberOnly: TcgCardBrief[] = [];

  // Preferred path: rank the full local card list. It finds partial names,
  // misspellings and every same-name printing, instead of trusting the
  // server's substring filter and its arbitrary order.
  let localCards: TcgCardBrief[] | null = null;
  try {
    localCards = await getAllCards(searchLanguage);
  } catch {
    localCards = null;
  }
  if (localCards) {
    const numbered = parse.number
      ? dedupeBriefs(numberLocalIds(parse.number).flatMap((localId) => filterCardsByNumber(localCards, localId)))
      : [];
    if (numbered.length > 0 && queries.length > 0) {
      const scored: ScoredBrief[] = [];
      for (const brief of numbered) {
        let best = nameSimilarity(hypotheses, brief.name);
        for (const query of queries) best = Math.max(best, nameQueryScore(query, brief.name));
        if (best >= 0.45) scored.push({ brief, nameScore: best });
      }
      scored.sort((a, b) => b.nameScore - a.nameScore);
      exact.push(...scored.slice(0, 24).map((item) => item.brief));
    }
    if (exact.length === 0 && numbered.length > 0) {
      numberOnly = numbered.slice(0, 80);
    }

    // Name-only pool: every cleaned title candidate (up to 10) is matched
    // against the whole catalogue, so a misspelled OCR title still recovers.
    if (queries.length > 0) {
      const merged = new Map<string, ScoredBrief>();
      for (const query of queries) {
        for (const item of rankCardsByName(localCards, query, { minScore: 0.4, limit: 60 })) {
          const existing = merged.get(item.brief.id);
          if (!existing || item.nameScore > existing.nameScore) merged.set(item.brief.id, item);
        }
        if (merged.size >= 160) break;
      }
      const ranked = [...merged.values()].sort((a, b) => b.nameScore - a.nameScore);
      // One card per set first, then the remaining printings. A popular name
      // such as Pikachu has more printings than the pool cap; without this the
      // oldest sets (for example Base Set 58/102) could be cut off before the
      // artwork pass ever sees them.
      const diverse: TcgCardBrief[] = [];
      const rest: TcgCardBrief[] = [];
      const seenSets = new Set<string>();
      for (const item of ranked) {
        const setKey = item.brief.id.split('-')[0] ?? item.brief.id;
        if (!seenSets.has(setKey)) {
          seenSets.add(setKey);
          diverse.push(item.brief);
        } else {
          rest.push(item.brief);
        }
      }
      names.push(...[...diverse, ...rest].slice(0, 160));
    }
    return { language, searchLanguage, exact, names, numberOnly };
  }

  // Fallback when the full list cannot be loaded: the regular search endpoint.
  // Number-first queries: exact card number plus the name read from the title.
  if (numberVariants.length > 0) {
    if (queries.length > 0) {
      for (const query of queries) {
        const batches = await Promise.all(
          numberVariants.map((localId) => searchCards(searchLanguage, { name: query, localId, limit: 20 }))
        );
        // TCGdex can ignore a name filter when no card matches and return every
        // card with that localId. Keep only briefs whose name fits the query.
        const relaxed = [query, ...parse.cleanedLines, ...parse.nameQueries.slice(0, 2)];
        const found = dedupeBriefs(batches.flat()).filter(
          (brief) => nameSimilarity(relaxed, brief.name) >= 0.5
        );
        if (found.length > 0) {
          exact.push(...found);
          break;
        }
      }
    }
    if (exact.length === 0) {
      const batches = await Promise.all(
        numberVariants.map((localId) => searchCards(searchLanguage, { localId, limit: 250 }))
      );
      numberOnly = dedupeBriefs(batches.flat()).slice(0, 80);
    }
  }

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
  // Without a usable collector number, several same-name printings must be
  // shown so the user can pick the expansion; with a number, two per language
  // is enough and artwork fills the rest.
  const nonNumberCap = parse.number ? 2 : 8;
  for (const item of sorted) {
    if (selected.length >= 14) break;
    if (item.exactNumber) continue;
    const count = perLanguage.get(item.language) ?? 0;
    if (count >= nonNumberCap) continue;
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
  limit = 12,
  maxCompare = 170
): Promise<PoolItem[]> {
  const hypothesesForOrder = [...parse.cleanedLines, ...parse.nameQueries];
  const unique = new Map<string, PoolItem>();
  for (const item of items) {
    if (!item.brief.image) continue;
    const key = `${item.language}:${item.brief.id}`;
    if (!unique.has(key)) unique.set(key, item);
  }
  // Score the strongest name matches first and cap the network work. A
  // misspelled OCR title usually leaves the real card in the top group, so
  // comparing 48 catalogue images is enough and avoids downloading 100+.
  const queue = [...unique.values()]
    .sort((a, b) => {
      if (a.exactNumber !== b.exactNumber) return a.exactNumber ? -1 : 1;
      return nameSimilarity(hypothesesForOrder, b.brief.name) - nameSimilarity(hypothesesForOrder, a.brief.name) || a.order - b.order;
    })
    .slice(0, maxCompare);
  const scored: Array<{ item: PoolItem; sim: number }> = [];
  const workers = Array.from({ length: 16 }, async () => {
    while (queue.length > 0) {
      const item = queue.shift();
      if (!item) break;
      const sim = await visualSimilarity(crop, item.brief.image ?? null);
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
  if (!numberLocalIds(parse.number).some((localId) => localIdMatches(localId, candidate.localId))) return false;
  const total = Number(parse.number.total);
  return Number(candidate.setOfficial) === total || Number(candidate.setTotal) === total;
}

export interface VisualPrefilter {
  /** Visual-index matches (all search languages), strongest first. */
  matches: VisualIndexEntry[];
  /** Cards whose details were fetched and compared visually. */
  candidates: IdentifiedCard[];
  comparisons: Map<string, VisualComparison | null>;
  topVisual: number;
  /** Rotation in degrees that aligned the strongest visual match. */
  orientation: number;
  topKey: string | null;
}

/**
 * Run visual retrieval and detailed artwork/layout comparison before OCR.
 * The result is reused by identifyCardFromReading so OCR only has to resolve
 * text and collector-number evidence instead of triggering the whole visual
 * pipeline again.
 */
export async function prefilterCardVisual(
  crop: HTMLCanvasElement,
  visualAlternative: HTMLCanvasElement | null | undefined,
  count = 12
): Promise<VisualPrefilter> {
  const languages: Array<{ language: LanguageCode; tcgdexLanguage: TcgdexLanguage }> = [
    { language: 'en', tcgdexLanguage: 'en' },
    { language: 'ja', tcgdexLanguage: 'ja' },
  ];
  const allMatches = new Map<string, VisualIndexEntry>();
  const addMatches = (list: VisualIndexEntry[]) => {
    for (const item of list) {
      const key = `${item.language}:${item.id}`;
      const existing = allMatches.get(key);
      if (!existing || item.score > existing.score) allMatches.set(key, item);
    }
  };
  const candidates = new Map<string, IdentifiedCard>();
  const comparisons = new Map<string, VisualComparison | null>();

  const evaluateMatches = async (list: VisualIndexEntry[], limit: number, useAlternative: boolean) => {
    const toFetch = list.filter((item) => !candidates.has(`${item.language}:${item.id}`)).slice(0, limit);
    const fetched = await Promise.allSettled(
      toFetch.map(async (match) => {
        const detail = await getCardDetail(match.tcgdexLanguage, match.id);
        return detailToCandidate(detail, match.language, match.tcgdexLanguage);
      })
    );
    const fresh: IdentifiedCard[] = [];
    for (const item of fetched) {
      if (item.status === 'fulfilled' && !candidates.has(item.value.key)) {
        candidates.set(item.value.key, item.value);
        fresh.push(item.value);
      }
    }
    await Promise.all(
      fresh.map(async (candidate) => {
        try {
          const primary = await compareCardVisual(crop, candidate.imageBase);
          let best = primary;
          if (useAlternative && visualAlternative && (!primary || primary.visualScore < 0.8)) {
            const secondary = await compareCardVisual(visualAlternative, candidate.imageBase).catch(() => null);
            if (secondary && (!best || secondary.visualScore > best.visualScore)) best = secondary;
          }
          comparisons.set(candidate.key, best);
        } catch {
          comparisons.set(candidate.key, null);
        }
      })
    );
  };

  const topVisualOf = () => {
    let topVisual = 0;
    let orientation = 0;
    let topKey: string | null = null;
    for (const candidate of candidates.values()) {
      const comparison = comparisons.get(candidate.key) ?? null;
      if (comparison && comparison.visualScore > topVisual) {
        topVisual = comparison.visualScore;
        orientation = comparison.orientation;
        topKey = candidate.key;
      }
    }
    return { topVisual, orientation, topKey };
  };

  // Primary crop first. Most cards match strongly here, so the expanded crop
  // search and comparisons are skipped entirely (saves about half the visual work).
  const primaryMatches = await searchVisualCatalogue(crop, languages, 14).catch(() => []);
  addMatches(primaryMatches);
  let matches = [...allMatches.values()].sort((a, b) => b.score - a.score).slice(0, 18);
  await evaluateMatches(matches, count, true);
  let top = topVisualOf();

  if (visualAlternative && top.topVisual < 0.8) {
    const altMatches = await searchVisualCatalogue(visualAlternative, languages, 14).catch(() => []);
    addMatches(altMatches);
    matches = [...allMatches.values()].sort((a, b) => b.score - a.score).slice(0, 18);
    // Re-evaluate candidates that were only compared on the primary crop.
    const weakKeys = new Set<string>();
    for (const [key, comparison] of comparisons) {
      if (!comparison || comparison.visualScore < 0.8) weakKeys.add(key);
    }
    await Promise.all(
      [...weakKeys].map(async (key) => {
        const candidate = candidates.get(key);
        if (!candidate) return;
        const secondary = await compareCardVisual(visualAlternative, candidate.imageBase).catch(() => null);
        const current = comparisons.get(key) ?? null;
        if (secondary && (!current || secondary.visualScore > current.visualScore)) comparisons.set(key, secondary);
      })
    );
    await evaluateMatches(matches, 4, true);
    top = topVisualOf();
  }

  return {
    matches,
    candidates: [...candidates.values()],
    comparisons,
    topVisual: top.topVisual,
    orientation: top.orientation,
    topKey: top.topKey,
  };
}

/**
 * Full automatic identification: OCR parse -> number/name catalogue search ->
 * candidate scoring (name, collector number, set total/code, language, rarity,
 * artwork) -> ranked matches.
 */
export async function identifyCardFromReading(
  reading: OcrReading,
  crop: HTMLCanvasElement,
  options: {
    language?: LanguageCode | null;
    finishHint?: FinishHint | null;
    preferArtwork?: boolean;
    /** Slightly expanded crop used as a second visual alignment when the
     * detected box cuts a border or sits inside a case margin. */
    visualAlternative?: HTMLCanvasElement | null;
    /** Visual retrieval/comparison already done before OCR. */
    prefilter?: VisualPrefilter | null;
    /** Higher-resolution upright card canvas used for the tiny symbol crop. */
    symbolCanvas?: HTMLCanvasElement | null;
  } = {}
): Promise<IdentifyResult> {
  let parse = parseOcr(reading);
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

  // Independent visual retrieval: search the compact visual index of the
  // whole catalogue directly from the card crop. It runs in parallel with the
  // OCR name/number catalogue lookup and works even when no text was read.
  const visualLanguages = (() => {
    if (options.language) {
      return [{ language: options.language, tcgdexLanguage: tcgdexLanguageFor(options.language) }];
    }
    const list = searchLanguages.map((language) => ({
      language,
      tcgdexLanguage: tcgdexLanguageFor(language),
    }));
    const uncertain = parse.script === 'unknown' || parse.nameQueries.length < 2;
    if (uncertain && !list.some((item) => item.language === 'ja')) {
      list.push({ language: 'ja' as LanguageCode, tcgdexLanguage: 'ja' as TcgdexLanguage });
    }
    return list;
  })();
  const visualSearchPromise = (async () => {
    if (options.prefilter) return options.prefilter.matches;
    const searches = [searchVisualCatalogue(crop, visualLanguages, 20).catch(() => [])];
    if (options.visualAlternative) {
      searches.push(searchVisualCatalogue(options.visualAlternative, visualLanguages, 20).catch(() => []));
    }
    const lists = await Promise.all(searches);
    const merged = new Map<string, (typeof lists)[number][number]>();
    for (const list of lists) {
      for (const item of list) {
        const key = `${item.language}:${item.id}`;
        const existing = merged.get(key);
        if (!existing || item.score > existing.score) merged.set(key, item);
      }
    }
    return [...merged.values()].sort((a, b) => b.score - a.score).slice(0, 26);
  })();

  const settled = await Promise.allSettled(searchLanguages.map((language) => searchLanguage(language, parse)));

  const fulfilled = settled.filter(
    (result): result is PromiseFulfilledResult<Awaited<ReturnType<typeof searchLanguage>>> => result.status === 'fulfilled'
  );

  // Validate every OCR name query against real catalogue names. A random OCR
  // fragment must not pull unrelated cards into the candidate pool just because
  // a few characters overlap. Only queries that reach a strong catalogue name
  // match (for example "Dlastoise" -> "Blastoise") stay in the parse.
  if (fulfilled.length > 0 && (parse.nameQueries.length > 0 || parse.cleanedLines.length > 0)) {
    const briefs = fulfilled.flatMap((result) => [
      ...result.value.names.slice(0, 60),
      ...result.value.exact,
    ]);
    const bestNameScore = (query: string) => {
      let best = 0;
      for (const item of briefs) best = Math.max(best, nameQueryScore(query, item.name));
      return best;
    };
    const validQueries = parse.nameQueries.filter(
      (query) => bestNameScore(query) >= 0.8 || bestNameScore(extractNameQueries([query])[0] ?? query) >= 0.8
    );
    const validLines = parse.cleanedLines.filter((line) => {
      const queries = extractNameQueries([line]);
      return queries.some((query) => validQueries.includes(query) || bestNameScore(query) >= 0.8);
    });
    if (validQueries.length !== parse.nameQueries.length || validLines.length !== parse.cleanedLines.length) {
      parse = {
        ...parse,
        nameQueries: validQueries,
        cleanedLines: validLines.length > 0 ? validLines : parse.cleanedLines.filter((line) => validLines.includes(line)),
      };
    }
  }
  if (parse.nameQueries.length === 0 && parse.cleanedLines.length === 0 && parse.number == null) {
    warnings.push(
      'The OCR text did not match any real card name, and no collector number was read. PokeScan will not guess from an unrelated card.'
    );
    return { reading, parse, candidates: [], warnings, ocrError: null, finishHint };
  }

  const scoreHypotheses = [...parse.cleanedLines, ...parse.nameQueries.slice(0, 2)];

  // OCR can misread one tiny collector-number digit (for example 2/130 read as
  // 4/130). If the printed name clearly matches a card but no card with the
  // read number has a similar name, the number is unreliable: rank by name and
  // artwork instead of letting a weak-matched number-only card hide the real
  // card. The read number stays in the parse so the review screen can flag it.
  // A bare number with no set total (for example "28" misread from attack
  // text) is weak evidence for an English card: many sets share card 28. Only
  // trust a number without a fraction when the name is missing, when the card
  // is Japanese ("No.009" style) or when the id has a letter prefix (promos).
  const bareNumericNumber =
    parse.number != null && !parse.number.total && !/[A-Za-z]/.test(parse.number.localId);
  const weakBareNumber =
    bareNumericNumber && parse.nameQueries.length > 0 && parse.script !== 'japanese' && parse.suggestedLanguage !== 'ja';
  let numberTrusted = parse.number != null && !weakBareNumber;
  if (weakBareNumber && parse.number) {
    warnings.push(
      `Collector number was read only as ${parse.number.localId} without a set total. The match below uses the card name and artwork — check the collector number and printing.`
    );
  }
  if (parse.number && parse.nameQueries.length > 0 && fulfilled.length > 0) {
    let bestNameScore = 0;
    let bestNumberedNameScore = 0;
    for (const result of fulfilled) {
      for (const brief of [...result.value.names.slice(0, 40), ...result.value.exact.slice(0, 24)]) {
        bestNameScore = Math.max(bestNameScore, nameSimilarity(scoreHypotheses, brief.name));
      }
      for (const brief of result.value.exact.slice(0, 24)) {
        let score = nameSimilarity(scoreHypotheses, brief.name);
        for (const query of parse.nameQueries) score = Math.max(score, nameQueryScore(query, brief.name));
        bestNumberedNameScore = Math.max(bestNumberedNameScore, score);
      }
    }
    if (bestNameScore >= 0.7 && bestNumberedNameScore < 0.6) {
      numberTrusted = false;
      warnings.push(
        `Collector number was read as ${parse.number.localId}${parse.number.total ? `/${parse.number.total}` : ''}, but it does not match the card name. The match below uses the name and artwork — check the collector number and printing.`
      );
    }
  }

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
    if (numberTrusted) {
      addPoolItem(pool, language, searchLang, exact, true);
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
    addPoolItem(pool, language, searchLang, names, false);
  }

  if (errors.length === settled.length) {
    throw new CatalogueError(errors[0] ?? 'The card catalogue could not be reached.');
  }
  if (errors.length > 0) warnings.push('Some catalogue languages could not be checked. Results may be incomplete.');

  const scoreParse = numberTrusted ? parse : { ...parse, number: null };
  const selected = selectPoolForDetails([...pool.values()], scoreParse);
  if (selected.length === 0 && numberOnlyItems.length === 0 && !options.prefilter?.candidates.length) {
    warnings.push(noMatchMessage());
    return { reading, parse, candidates: [], warnings, ocrError: null, finishHint };
  }

  const fetchDetails = async (items: PoolItem[]): Promise<IdentifiedCard[]> => {
    const details = await Promise.allSettled(
      items.map(async (item) => {
        if (isCustomCatalogueId(item.brief.id)) {
          const record = await getCustomCatalogueRecord(item.brief.id);
          if (!record) throw new Error('The saved missing-card record was not found.');
          return customRecordToIdentifiedCard(record);
        }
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
  // When the visual prefilter already fetched candidates, only a few text
  // finalists need details. Fetching the full text pool again is duplicate
  // network work and delays every scan.
  const textFinalists = options.prefilter ? selected.slice(0, 4) : selected;
  if (textFinalists.length > 0) {
    for (const candidate of await fetchDetails(textFinalists)) candidateMap.set(candidate.key, candidate);
  }

  // Number-only lookup: filter by the printed set total before scoring. This
  // resolves full-art and noisy-title cards from the collector number alone.
  // In prefilter mode the visual candidates already include the exact printing;
  // fetching up to 80 number matches again is unnecessary and slow.
  if (numberOnlyItems.length > 0 && !options.prefilter) {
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

  // Merge visual-index candidates. The index returns the strongest visual
  // matches across the whole catalogue; fetch their details and add any that
  // OCR did not already provide.
  const visualMatches = await visualSearchPromise;
  if (options.prefilter) {
    for (const candidate of options.prefilter.candidates) {
      if (!candidateMap.has(candidate.key)) candidateMap.set(candidate.key, candidate);
    }
  }
  const visualRank = new Map<string, number>();
  visualMatches.forEach((match, index) => visualRank.set(`${match.language}:${match.id}`, index));
  const visualFetch = options.prefilter
    ? []
    : visualMatches.slice(0, 16).filter((match) => !candidateMap.has(`${match.language}:${match.id}`));
  if (visualFetch.length > 0) {
    const fetchedVisual = await Promise.allSettled(
      visualFetch.map(async (match) => {
        const detail = await getCardDetail(match.tcgdexLanguage, match.id);
        return detailToCandidate(detail, match.language, match.tcgdexLanguage);
      })
    );
    for (const item of fetchedVisual) {
      if (item.status === 'fulfilled' && !candidateMap.has(item.value.key)) {
        candidateMap.set(item.value.key, item.value);
      }
    }
  }

  if (candidateMap.size === 0) {
    warnings.push(noMatchMessage());
    return { reading, parse, candidates: [], warnings, ocrError: null, finishHint };
  }

  // Is the number read reliable? It must match a candidate's collector number,
  // name, and (when a total was read) the set total.
  const numberReliable =
    scoreParse.number != null &&
    [...candidateMap.values()].some((candidate) => {
      if (!numberLocalIds(scoreParse.number!).some((localId) => localIdMatches(localId, candidate.localId))) return false;
      if (nameSimilarity(scoreHypotheses, candidate.name) < 0.8) return false;
      if (scoreParse.number!.total == null) return true;
      const total = Number(scoreParse.number!.total);
      return Number(candidate.setOfficial) === total || Number(candidate.setTotal) === total;
    });

  // The number was missing, misread or truncated. Catalogue names can return
  // many artworks with the same name (for example 126 Charizard printings), so
  // rank the whole name pool by artwork similarity and fetch the strongest
  // details. This adds missing printings (e.g. Base Set 2 4/130) to the
  // candidate list even when the visual index alone found unrelated cards.
  // Artwork only ranks candidates; verification thresholds are unchanged, and
  // a missing collector number never auto-verifies a printing.
  if (!numberReliable) {
    const shortlist = await shortlistByArtwork(crop, [...pool.values(), ...numberOnlyItems], parse, 10, 24);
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
  let scoringParse = scoreParse;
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
      scoringParse = { ...scoringParse, setCodeCandidates: effective };
    }
  }

  // Expansion-symbol comparison. The printed symbol is cropped from the
  // era-aware region next to the collector number and compared with the real
  // symbols of the strongest candidate sets. It is supporting evidence only:
  // resolveSetSymbolEvidence returns a set only for a clear, unique winner.
  let symbolEvidence: IdentifyResult['symbolEvidence'] = null;
  let symbolScores = new Map<string, number>();
  try {
    const setIndex = await getSetIndex(primarySearchLanguage === 'ja' ? 'ja' : 'en');
    const provisional = candidates
      .map((candidate) => ({ candidate, scored: scoreCandidate(scoringParse, candidate, undefined, preferredLanguage) }))
      .sort((a, b) => b.scored.score - a.scored.score);
    const symbolSets = new Map<string, SymbolCandidate>();
    for (const { candidate } of provisional) {
      if (!candidate.setId || symbolSets.has(candidate.setId)) continue;
      const rawSymbol = setIndex.find((set) => set.id === candidate.setId)?.symbol ?? null;
      if (!rawSymbol) continue;
      // TCGdex stores the symbol base URL without its file extension.
      const symbolUrl = rawSymbol.endsWith('.png') ? rawSymbol : `${rawSymbol}.png`;
      symbolSets.set(candidate.setId, { setId: candidate.setId, symbolUrl });
      if (symbolSets.size >= 8) break;
    }
    if (symbolSets.size >= 2) {
      const symbolResult = await recogniseSetSymbol(options.symbolCanvas ?? crop, {
        side: reading.numberSide ?? null,
        numberBox: reading.numberBox ?? null,
        sets: [...symbolSets.values()],
      });
      symbolScores = symbolResult.scores;
      symbolEvidence = symbolResult.evidence;
    }
  } catch {
    // A missing symbol reference never blocks card recognition.
  }
  // The symbol matcher is a supporting check only. It never adds score and
  // never changes the ranking; after ranking it is reported as supporting
  // only when it agrees with the name/number/artwork leader.

  // Candidate ranking combines independent evidence. Visual comparison is
  // scored for every visual-index finalist AND the strongest text candidates,
  // so a weak OCR result cannot eliminate a strong visual candidate and a
  // contradictory collector number still caps a visually similar card.
  const scoreFor = (candidate: IdentifiedCard, comparison?: VisualComparison | null) => {
    const visualScore = comparison?.visualScore;
    const scored = scoreCandidate(scoringParse, candidate, visualScore, preferredLanguage);
    if (options.preferArtwork && visualScore != null && (scored.nameScore < 0.55 || !scoringParse.number)) {
      let score = Math.min(1, scored.score + 0.1 * visualScore);
      // Very strong artwork/layout evidence must not be buried by garbage OCR
      // text that happens to resemble a different card. This only affects
      // ranking when no collector number was read: the match still stays in
      // review and is never auto-verified from visual evidence alone. A
      // reliable number conflicting with the candidate is still capped inside
      // scoreCandidate (the bonus is not added when a number was read).
      if (visualScore >= 0.85 && scored.nameScore < 0.5 && !scoringParse.number) {
        score = Math.min(1, score + 0.12);
      }
      // Printing-band similarity (collector number + set symbol region) is a
      // separate supporting signal. Use it only as a small tie-breaker when
      // full-card and artwork matches are already strong; it never verifies.
      const printing = comparison?.printingScore;
      if (printing != null && visualScore >= 0.8 && (comparison?.artworkScore ?? 0) >= 0.8) {
        score = Math.min(1, score + 0.04 * (printing - 0.5));
      }
      return { ...scored, score };
    }
    return scored;
  };

  const preScored = candidates
    .map((candidate) => ({
      candidate,
      scored: scoreFor(candidate, undefined),
    }))
    .sort((a, b) => b.scored.score - a.scored.score);

  const visualTargets = new Map<string, IdentifiedCard>();
  const prefiltered = options.prefilter ?? null;
  const textTargetLimit = prefiltered ? 6 : 14;
  const visualTargetLimit = prefiltered ? 10 : 14;
  for (const { candidate } of preScored.slice(0, textTargetLimit)) visualTargets.set(candidate.key, candidate);
  for (const candidate of candidates) {
    if ((visualRank.get(candidate.key) ?? Infinity) < visualTargetLimit) visualTargets.set(candidate.key, candidate);
  }

  const comparisonByKey = new Map<string, VisualComparison | null>();
  if (prefiltered) {
    for (const [key, comparison] of prefiltered.comparisons) comparisonByKey.set(key, comparison);
  }
  for (const key of visualTargets.keys()) {
    if (comparisonByKey.has(key)) visualTargets.delete(key);
  }
  const compareBest = async (candidate: IdentifiedCard): Promise<VisualComparison | null> => {
    const primary = await compareCardVisual(crop, candidate.imageBase).catch(() => null);
    if (!options.visualAlternative) return primary;
    // The expanded crop is only needed when the primary crop is weak (cut edge
    // or case margin). Skipping it for strong matches halves visual work.
    if (primary && primary.visualScore >= 0.8) return primary;
    const secondary = await compareCardVisual(options.visualAlternative, candidate.imageBase).catch(() => null);
    if (!primary) return secondary;
    if (!secondary) return primary;
    return secondary.visualScore > primary.visualScore ? secondary : primary;
  };
  await Promise.all(
    [...visualTargets.values()].map(async (candidate) => {
      try {
        comparisonByKey.set(candidate.key, await compareBest(candidate));
      } catch {
        comparisonByKey.set(candidate.key, null);
      }
    })
  );

  let finalScored = candidates
    .map((candidate) => ({
      candidate,
      scored: scoreFor(candidate, comparisonByKey.get(candidate.key)),
    }))
    .sort((a, b) => b.scored.score - a.scored.score);

  // Completeness: compare the top 8 if any entered without a visual score.
  const missingVisual = finalScored.slice(0, prefiltered ? 6 : 8).filter(({ candidate }) => !comparisonByKey.has(candidate.key));
  if (missingVisual.length > 0) {
    await Promise.all(
      missingVisual.map(async ({ candidate }) => {
        try {
          comparisonByKey.set(candidate.key, await compareBest(candidate));
        } catch {
          comparisonByKey.set(candidate.key, null);
        }
      })
    );
    finalScored = candidates
      .map((candidate) => ({
        candidate,
        scored: scoreFor(candidate, comparisonByKey.get(candidate.key)),
      }))
      .sort((a, b) => b.scored.score - a.scored.score);
  }

  const top = finalScored[0];
  const second = finalScored[1];
  const topComparison = comparisonByKey.get(top.candidate.key) ?? null;
  const topVisual = topComparison?.visualScore ?? null;
  const topTotalMatched = scoringParse.number != null && numberTotalMatches(scoringParse, top.candidate);
  const topConfidence = confidenceFor(
    top.scored.score,
    second?.scored.score ?? 0,
    top.scored.nameScore,
    top.scored.numberScore,
    topVisual,
    topTotalMatched
  );

  const ranked = finalScored.slice(0, 8).map(({ candidate, scored }, index) => {
    const comparison = comparisonByKey.get(candidate.key) ?? null;
    candidate.matchScore = scored.score;
    candidate.matchReasons = scored.reasons;
    candidate.matchNameScore = scored.nameScore;
    candidate.matchNumberScore = scored.numberScore;
    candidate.artworkScore = comparison?.artworkScore ?? null;
    candidate.layoutScore = comparison?.layoutScore ?? null;
    candidate.visualScore = comparison?.visualScore ?? null;
    candidate.printingScore = comparison?.printingScore ?? null;
    candidate.setSymbolScore = symbolScores.get(candidate.setId) ?? comparison?.setSymbolScore ?? null;
    candidate.matchTotalMatched = scoringParse.number != null && numberTotalMatches(scoringParse, candidate);
    candidate.confidence =
      index === 0
        ? topConfidence
        : comparison != null && comparison.visualScore >= 0.8
          ? 'medium'
          : scored.score >= 0.78 && scored.nameScore >= 0.8
            ? 'medium'
            : 'low';
    return candidate;
  });

  // A slash-less compact number ("70111" -> 70/111) must agree with an actual
  // ranked printing. Otherwise it is damage/noise, not a collector number,
  // and is dropped instead of forcing the card to Needs Review or a wrong set.
  if (parse.number?.slashless) {
    const compactNumber = parse.number;
    const agrees = ranked.some(
      (candidate) =>
        numberLocalIds(compactNumber).some((localId) => localIdMatches(candidate.localId, localId)) &&
        numberTotalMatches(parse, candidate)
    );
    if (!agrees) {
      warnings.push(
        `The slash-less collector-number read (${compactNumber.localId}/${compactNumber.total}) did not agree with any candidate printing, so it was not used.`
      );
      parse = { ...parse, number: null };
    }
  }

  const topSetId = ranked[0]?.setId ?? null;
  if (symbolEvidence?.strength === 'supporting' && symbolEvidence.setId && symbolEvidence.setId !== topSetId) {
    symbolEvidence = {
      setId: null,
      score: symbolEvidence.score,
      strength: 'weak',
      reason: `Set symbol pointed to ${symbolEvidence.setId}, but the name/number/artwork leader is ${topSetId ?? 'another set'}; the symbol was not used.`,
    };
  }

  return {
    reading,
    parse,
    candidates: ranked,
    warnings,
    ocrError: null,
    finishHint,
    symbolEvidence,
  };
}

/**
 * Manual catalogue search. The user types a name and/or number. Without an
 * explicit language, English is searched by default; Japanese text searches
 * the Japanese catalogue.
 */
interface ManualBrief {
  language: LanguageCode;
  searchLanguage: TcgdexLanguage;
  brief: TcgCardBrief;
  nameScore: number;
}

const MANUAL_RESULT_LIMIT = 30;

/**
 * Manual catalogue search. Runs on the full local card list and does not use
 * any OCR result: name matching is case-insensitive, supports partial names
 * and small typos, filters strictly by collector number when one is typed,
 * and returns many different printings (expansions, numbers, languages) so the
 * user can pick the exact card.
 */
export async function searchCatalogueManual(
  query: string,
  number: string,
  language: LanguageCode | null
): Promise<IdentifiedCard[]> {
  const setIndex: SetIndexEntry[] = await getSetIndex(language === 'ja' ? 'ja' : 'en').catch(() => []);
  // A typed set code such as "CRI 038" resolves to the real catalogue set
  // (CRI = Chaos Rising = me04, card 038) before the normal name/number search.
  const parsedQuery = parseManualCardQuery(query, number, setIndex);
  const nameQuery = parsedQuery.nameQuery;
  const numberQuery = parsedQuery.number;
  const totalQuery = parsedQuery.total;
  let matchedSetIds = parsedQuery.setIds;
  if (totalQuery && matchedSetIds.length > 0) {
    // A typed fraction also narrows a set code to sets with that printed total.
    const totalNumber = Number(totalQuery);
    const byTotal = matchedSetIds.filter((setId) => {
      const set = setIndex.find((item) => item.id === setId);
      const counts = set?.cardCount;
      return counts != null && (counts.official === totalNumber || counts.total === totalNumber);
    });
    if (byTotal.length > 0) matchedSetIds = byTotal;
  }
  if (!nameQuery && !numberQuery && matchedSetIds.length === 0) return [];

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

  const settled = await Promise.allSettled(
    languages.map(async (lang) => {
      const searchLanguage: TcgdexLanguage = tcgdexLanguageFor(lang);
      let briefs: ScoredBrief[];
      if (matchedSetIds.length > 0) {
        const cards = await getAllCards(searchLanguage);
        briefs = filterCardsBySet(cards, matchedSetIds, numberQuery, nameQuery, nameQueryScore).slice(0, 120);
      } else {
        briefs = await searchLocalCatalogue(searchLanguage, nameQuery, numberQuery, {
          limit: 120,
          fetchBriefs: (name) => searchCards(searchLanguage, { name, limit: 250 }),
        });
      }
      return { language: lang, searchLanguage, briefs };
    })
  );

  const pool = new Map<string, ManualBrief>();
  let failures = 0;
  for (const result of settled) {
    if (result.status === 'rejected') {
      failures++;
      continue;
    }
    const { language: lang, searchLanguage: searchLang, briefs } = result.value;
    for (const item of briefs) {
      const brief = item.brief;
      // When a number is typed, never show a card with a different number.
      if (numberQuery && !localIdMatches(printedLocalIdForBrief(brief), numberQuery)) continue;
      const key = `${lang}:${brief.id}`;
      const existing = pool.get(key);
      if (!existing || item.nameScore > existing.nameScore) {
        pool.set(key, { language: lang, searchLanguage: searchLang, brief, nameScore: item.nameScore });
      }
    }
  }
  if (failures === settled.length) {
    throw new CatalogueError('The free card catalogue could not be reached. Check your internet connection and try again.');
  }

  const sorted = [...pool.values()].sort((a, b) => {
    if (b.nameScore !== a.nameScore) return b.nameScore - a.nameScore;
    if (a.language !== b.language) return a.language.localeCompare(b.language);
    return a.brief.id.localeCompare(b.brief.id);
  });
  const selected = sorted.slice(0, MANUAL_RESULT_LIMIT);

  // Fetch details in small parallel batches so many printings can be listed
  // without flooding the free catalogue.
  const detailResults: Array<{ candidate: IdentifiedCard; nameScore: number } | null> = new Array(selected.length).fill(null);
  let nextIndex = 0;
  const worker = async () => {
    for (;;) {
      const index = nextIndex++;
      if (index >= selected.length) return;
      const item = selected[index];
      try {
        let candidate: IdentifiedCard;
        if (isCustomCatalogueId(item.brief.id)) {
          const record = await getCustomCatalogueRecord(item.brief.id);
          if (!record) continue;
          candidate = customRecordToIdentifiedCard(record);
        } else {
          const detail = await getCardDetail(item.searchLanguage, item.brief.id);
          candidate = await detailToCandidate(detail, item.language, item.searchLanguage);
        }
        detailResults[index] = { candidate, nameScore: item.nameScore };
      } catch {
        // One missing detail must not hide the other printings.
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(8, selected.length) }, () => worker()));

  const fakeParse: OcrParse = {
    rawTop: '',
    rawBottom: '',
    cleanedLines: nameQuery ? [nameQuery] : [],
    nameQueries: nameQuery ? [nameQuery] : [],
    number: numberQuery
      ? { localId: numberQuery, total: totalQuery || null, raw: totalQuery ? `${numberQuery}/${totalQuery}` : numberQuery }
      : null,
    script,
    languageScores: {},
    explicitLanguage: language,
    suggestedLanguage: language,
    setCodeCandidates: [],
    rarityHints: [],
    debug: [],
  };

  const candidates: Array<{ candidate: IdentifiedCard; nameScore: number; exactName: boolean }> = [];
  for (const result of detailResults) {
    if (!result) continue;
    const { candidate, nameScore } = result;
    const scored = scoreCandidate(fakeParse, candidate, undefined, languages[0]);
    const numberMatch = numberQuery ? localIdMatches(candidate.localId, numberQuery) : false;
    const queryScore = nameQuery ? nameQueryScore(nameQuery, candidate.name) : 0;
    const exactName = Boolean(nameQuery) && queryScore >= 0.99;
    candidate.matchScore = scored.score;
    candidate.matchReasons = scored.reasons;
    candidate.matchNameScore = scored.nameScore;
    candidate.matchNumberScore = numberMatch ? 1 : 0.5;
    candidate.matchTotalMatched =
      Boolean(totalQuery) && candidate.setTotal != null && candidate.setTotal === Number(totalQuery);
    candidate.confidence = nameQuery
      ? exactName && (!numberQuery || numberMatch)
        ? 'high'
        : queryScore >= 0.8
          ? 'medium'
          : 'low'
      : numberMatch
        ? 'medium'
        : 'low';
    candidates.push({ candidate, nameScore, exactName });
  }

  // When the user typed a fraction such as 2/130, keep only printings with
  // that printed set total if any exist. This separates Base Set 2 (130) from
  // Base Set (102) and other same-name, same-number printings.
  const totalMatched = totalQuery ? candidates.filter((item) => item.candidate.matchTotalMatched) : [];
  const finalCandidates = totalMatched.length > 0 ? totalMatched : candidates;
  finalCandidates.sort((a, b) => {
    if (b.nameScore !== a.nameScore) return b.nameScore - a.nameScore;
    if (a.candidate.matchTotalMatched !== b.candidate.matchTotalMatched) {
      return a.candidate.matchTotalMatched ? -1 : 1;
    }
    const aNum = /^\d+$/.test(a.candidate.localId) ? Number(a.candidate.localId) : 99999;
    const bNum = /^\d+$/.test(b.candidate.localId) ? Number(b.candidate.localId) : 99999;
    if (aNum !== bNum) return aNum - bNum;
    return a.candidate.setName.localeCompare(b.candidate.setName);
  });

  return finalCandidates.map((item) => item.candidate).slice(0, MANUAL_RESULT_LIMIT);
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
