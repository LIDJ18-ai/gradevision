import type { TcgdexLanguage } from '@/types';
import { loadCachedJson } from '@/lib/catalogueCache';
import { importedArtworkBase } from '@/lib/catalogueImports';

export const TCGDEX_BASE = 'https://api.tcgdex.net/v2';

export interface TcgCardBrief {
  id: string;
  localId: string;
  name: string;
  image?: string | null;
  [key: string]: unknown;
}

export interface TcgPrice {
  updated?: string | null;
  unit?: string | null;
  idProduct?: number | null;
  avg?: number | null;
  low?: number | null;
  trend?: number | null;
  'low-holo'?: number | null;
  'avg-holo'?: number | null;
  'trend-holo'?: number | null;
  [key: string]: unknown;
}

export interface TcgVariant {
  type?: string | null;
  subtype?: string | null;
  stamp?: string[] | null;
  size?: string | null;
  variantId?: string | null;
  thirdParty?: { cardmarket?: number | null; tcgplayer?: number | null } | null;
  pricing?: { cardmarket?: TcgPrice | null } | null;
}

export interface TcgSetInfo {
  id: string;
  name: string;
  abbreviation?: { official?: string | null } | null;
  tcgOnline?: string | null;
  cardCount?: { official?: number | null; total?: number | null } | null;
  [key: string]: unknown;
}

export interface TcgCardDetail extends TcgCardBrief {
  category?: string | null;
  rarity?: string | null;
  image?: string | null;
  set?: TcgSetInfo | null;
  variants?: {
    firstEdition?: boolean;
    holo?: boolean;
    normal?: boolean;
    reverse?: boolean;
    wPromo?: boolean;
  } | null;
  variants_detailed?: TcgVariant[] | null;
  pricing?: { cardmarket?: TcgPrice | null } | null;
  thirdParty?: { cardmarket?: number | null; tcgplayer?: number | null } | null;
}

export class CatalogueError extends Error {
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = 'CatalogueError';
    this.status = status;
  }
}

const detailCache = new Map<string, Promise<TcgCardDetail>>();
const setCache = new Map<string, Promise<TcgSetInfo>>();
const searchCache = new Map<string, Promise<TcgCardBrief[]>>();

async function requestJson<T>(url: string): Promise<T> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 20000);
    try {
      const response = await fetch(url, {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      if (response.status === 404) {
        throw new CatalogueError('Not found in this catalogue language.', 404);
      }
      if (!response.ok) {
        throw new CatalogueError(`Catalogue request failed (HTTP ${response.status}).`, response.status);
      }
      return (await response.json()) as T;
    } catch (error) {
      if (error instanceof CatalogueError && error.status === 404) throw error;
      lastError = error;
    } finally {
      window.clearTimeout(timer);
    }
  }
  throw new CatalogueError(
    `The free card catalogue could not be reached. Check your internet connection and try again. (${String(
      lastError instanceof Error ? lastError.message : lastError
    )})`
  );
}

function cached<T>(map: Map<string, Promise<T>>, key: string, loader: () => Promise<T>): Promise<T> {
  const existing = map.get(key);
  if (existing) return existing;
  const promise = loader().catch((error) => {
    map.delete(key);
    throw error;
  });
  map.set(key, promise);
  return promise;
}

export function searchCards(
  language: TcgdexLanguage,
  filters: { name?: string; localId?: string; limit?: number }
): Promise<TcgCardBrief[]> {
  const params = new URLSearchParams();
  if (filters.name) params.set('name', filters.name);
  if (filters.localId) params.set('localId', filters.localId);
  params.set('pagination:itemsPerPage', String(filters.limit ?? 60));
  const url = `${TCGDEX_BASE}/${language}/cards?${params.toString()}`;
  return cached(searchCache, url, () => requestJson<TcgCardBrief[]>(url));
}

const DETAIL_CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export function getCardDetail(language: TcgdexLanguage, id: string): Promise<TcgCardDetail> {
  const url = `${TCGDEX_BASE}/${language}/cards/${encodeURIComponent(id)}`;
  return cached(detailCache, url, () =>
    loadCachedJson<TcgCardDetail>(`tcgdex:detail:${language}:${id}`, {
      maxAgeMs: DETAIL_CACHE_MAX_AGE_MS,
      loader: async () => {
        const detail = await requestJson<TcgCardDetail>(url);
        if (detail && !detail.image) {
          const imported = await importedArtworkBase(language, id);
          if (imported) return { ...detail, image: imported.imageBase };
        }
        return detail;
      },
    }).then((result) => result.value)
  );
}

/** Set details include the printed set abbreviation (for example sv03 -> OBF). */
export function getSetDetail(language: TcgdexLanguage, setId: string): Promise<TcgSetInfo> {
  const url = `${TCGDEX_BASE}/${language}/sets/${encodeURIComponent(setId)}`;
  return cached(setCache, url, () => requestJson<TcgSetInfo>(url));
}

/** Some localised cards have no image in TCGdex. An English image is a safe visual fallback. */
export async function getEnglishImageBase(id: string): Promise<string | null> {
  try {
    const english = await getCardDetail('en', id);
    return english.image ?? null;
  } catch {
    return null;
  }
}

/** Language lists that the public TCGdex v2 API exposes for the card catalogue. */
export const TCGDEX_CARD_LANGUAGES: TcgdexLanguage[] = [
  'en',
  'de',
  'fr',
  'es',
  'it',
  'pt',
  'ja',
  'nl',
  'pl',
  'ru',
  'ko',
  'zh-tw',
  'zh-cn',
  'es-mx',
];

export function catalogueAssetUrl(imageBase: string | null, size: 'low' | 'high' = 'low'): string | null {
  if (!imageBase) return null;
  // Imported exact artwork can use a different permitted image host. It keeps
  // a direct, size-specific URL and never falls back to another printing.
  if (/^https:\/\/images\.scrydex\.com\//i.test(imageBase)) {
    return `${imageBase.replace(/\/$/, '')}/${size === 'high' ? 'large' : 'small'}`;
  }
  return `${imageBase}/${size}.webp`;
}
