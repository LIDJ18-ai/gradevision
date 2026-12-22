/**
 * Local expansion-symbol reference library.
 *
 * The library is built from verified TCGdex symbol images by
 * `scripts/build-symbol-library.mjs` and served from this app. Each entry is a
 * 16x16 ink mask plus the aspect ratio of the trimmed symbol. The scanner loads
 * it once and keeps it in memory, so symbol checks do not need a network call.
 */

export interface SymbolTemplate {
  setId: string;
  name: string;
  abbreviation: string | null;
  serie: string | null;
  aspect: number;
  inkRatio: number;
  /** 16x16 bits, 1 = ink. */
  bits: Uint8Array;
  sourceUrl: string;
}

interface LibraryFileEntry {
  setId: string;
  name: string;
  abbreviation: string | null;
  serie: string | null;
  aspect: number;
  inkRatio: number;
  mask16: string;
  sourceUrl: string;
}

interface LibraryFile {
  version: number;
  maskSize: number;
  count: number;
  entries: LibraryFileEntry[];
}

export const SYMBOL_MASK_SIZE = 16;

function decodeMask(base64: string): Uint8Array {
  const binary = atob(base64);
  const bits = new Uint8Array(SYMBOL_MASK_SIZE * SYMBOL_MASK_SIZE);
  for (let i = 0; i < bits.length; i++) {
    bits[i] = (binary.charCodeAt(i >> 3) >> (i & 7)) & 1;
  }
  return bits;
}

let libraryPromise: Promise<Map<string, SymbolTemplate> | null> | null = null;

/** Load the local symbol library once. Returns null when the file is missing. */
export function getSymbolLibrary(): Promise<Map<string, SymbolTemplate> | null> {
  if (libraryPromise) return libraryPromise;
  libraryPromise = (async () => {
    try {
      if (typeof fetch !== 'function' || typeof atob !== 'function') return null;
      const base = import.meta.env.BASE_URL ?? '/';
      const response = await fetch(`${base}symbol-library-en.json`);
      if (!response.ok) return null;
      const payload = (await response.json()) as LibraryFile;
      if (!Array.isArray(payload.entries)) return null;
      const map = new Map<string, SymbolTemplate>();
      for (const entry of payload.entries) {
        if (!entry.setId || !entry.mask16) continue;
        map.set(entry.setId, {
          setId: entry.setId,
          name: entry.name,
          abbreviation: entry.abbreviation,
          serie: entry.serie,
          aspect: entry.aspect,
          inkRatio: entry.inkRatio,
          bits: decodeMask(entry.mask16),
          sourceUrl: entry.sourceUrl,
        });
      }
      return map;
    } catch {
      return null;
    }
  })();
  return libraryPromise;
}

/** Test hook: replace or clear the cached library. */
export function resetSymbolLibraryForTests(entries: Array<{ setId: string; bits: Uint8Array; aspect: number }> | null = null): void {
  if (!entries) {
    libraryPromise = null;
    return;
  }
  const map = new Map<string, SymbolTemplate>();
  for (const entry of entries) {
    map.set(entry.setId, {
      setId: entry.setId,
      name: entry.setId,
      abbreviation: null,
      serie: null,
      aspect: entry.aspect,
      inkRatio: 0,
      bits: entry.bits,
      sourceUrl: '',
    });
  }
  libraryPromise = Promise.resolve(map);
}
