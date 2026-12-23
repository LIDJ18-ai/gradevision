import type { TcgdexLanguage } from '@/types';
import { loadCachedJson } from '@/lib/catalogueCache';

/**
 * Verified catalogue imports.
 *
 * These records repair cards that already exist in TCGdex but lack artwork or
 * have a catalogue position instead of the printed collector number. Each
 * record keeps its source and verification status. Nothing here invents a card
 * identity or substitutes artwork from another printing.
 */
export interface ImportedArtwork {
  imageBase: string;
  source: string;
  sourceUrl?: string;
  verificationStatus: string;
  verifiedAt: string;
  language?: string;
}

export interface ImportedPrintedNumber {
  localId: string;
  printedTotal: number;
  originalSet: string;
  note: string;
  source: string;
  verificationStatus: string;
}

export interface CatalogueImportFile {
  version: number;
  language: string;
  generatedAt: string;
  printedNumberOverrides?: Record<string, ImportedPrintedNumber>;
  artwork: Record<string, ImportedArtwork>;
}

const importCache = new Map<string, Promise<CatalogueImportFile | null>>();
const IMPORT_CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const EMPTY_IMPORTS: CatalogueImportFile = { version: 1, language: 'en', generatedAt: '', artwork: {} };

function sanitizeImports(raw: unknown, language: string): CatalogueImportFile {
  if (!raw || typeof raw !== 'object') return { ...EMPTY_IMPORTS, language };
  const value = raw as Partial<CatalogueImportFile>;
  const artwork: Record<string, ImportedArtwork> = {};
  if (value.artwork && typeof value.artwork === 'object') {
    for (const [id, entry] of Object.entries(value.artwork)) {
      if (!entry || typeof entry !== 'object') continue;
      const item = entry as Partial<ImportedArtwork>;
      if (typeof item.imageBase !== 'string' || !/^https?:\/\//i.test(item.imageBase)) continue;
      artwork[id] = {
        imageBase: item.imageBase,
        source: typeof item.source === 'string' ? item.source : 'Verified catalogue source',
        sourceUrl: typeof item.sourceUrl === 'string' ? item.sourceUrl : undefined,
        verificationStatus: typeof item.verificationStatus === 'string' ? item.verificationStatus : 'imported',
        verifiedAt: typeof item.verifiedAt === 'string' ? item.verifiedAt : '',
        language: typeof item.language === 'string' ? item.language : language,
      };
    }
  }
  return {
    version: typeof value.version === 'number' ? value.version : 1,
    language,
    generatedAt: typeof value.generatedAt === 'string' ? value.generatedAt : '',
    printedNumberOverrides: value.printedNumberOverrides,
    artwork,
  };
}

/**
 * Load one language's verified import file. The file is part of the deployed
 * app and is cached in IndexedDB. A missing or failed file is non-fatal.
 */
export function loadCatalogueImports(language: TcgdexLanguage): Promise<CatalogueImportFile | null> {
  const cached = importCache.get(language);
  if (cached) return cached;
  const promise = (async () => {
    try {
      if (typeof fetch !== 'function') return null;
      const base = import.meta.env?.BASE_URL ?? '/';
      const result = await loadCachedJson<CatalogueImportFile>(`catalogue:imports:${language}`, {
        maxAgeMs: IMPORT_CACHE_MAX_AGE_MS,
        loader: async () => {
          const response = await fetch(`${base}catalogue-imports/${language}.json`, {
            headers: { Accept: 'application/json' },
          });
          if (!response.ok) throw new Error(`Imports request failed (HTTP ${response.status}).`);
          return sanitizeImports(await response.json(), language);
        },
      });
      return sanitizeImports(result.value, language);
    } catch {
      return null;
    }
  })();
  importCache.set(language, promise);
  return promise;
}

export async function importedArtworkBase(
  language: TcgdexLanguage,
  cardId: string
): Promise<ImportedArtwork | null> {
  const imports = await loadCatalogueImports(language);
  return imports?.artwork?.[cardId] ?? null;
}

/** Test hook: clear in-memory import files. */
export function resetCatalogueImportsForTests(): void {
  importCache.clear();
}

export { EMPTY_IMPORTS };
