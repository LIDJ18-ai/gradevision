import { useSyncExternalStore } from 'react';
import type {
  CardmarketMappingRecord,
  CardmarketMeta,
  CardmarketMirrorManifest,
  CardmarketPriceEntry,
  CardmarketProduct,
} from '@/types';
import {
  CARDMARKET_MIRROR_MANIFEST_URL,
  CARDMARKET_REMOTE_MIRROR_MANIFEST_URL,
  normaliseCardmarketTimestamp,
  parseMirrorManifest,
  parseOfficialPriceGuide,
  parseOfficialProducts,
  type CardmarketCatalogueData,
} from '@/lib/cardmarket';
import {
  CARDMARKET_MAPPINGS_STORE,
  CARDMARKET_STORE,
  openDatabase,
  requestToPromise,
  transactionToPromise,
} from '@/lib/localDb';

export const CARDMARKET_CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export interface CardmarketStoreState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  data: CardmarketCatalogueData | null;
  error: string | null;
  refreshing: boolean;
}

interface StoredMeta extends CardmarketMeta {
  key: 'meta';
}

interface StoredProducts {
  key: 'products';
  createdAt: string;
  entries: CardmarketProduct[];
}

interface StoredPrices {
  key: 'prices';
  createdAt: string;
  entries: CardmarketPriceEntry[];
}

export interface CardmarketMappingState {
  setExpansions: Map<string, number>;
  claims: Map<number, string>;
}

interface StoredMappingState {
  key: 'mapping-state';
  setExpansions: Array<[string, number]>;
  claims: Array<[number, string]>;
}

const INITIAL_STATE: CardmarketStoreState = {
  status: 'idle',
  data: null,
  error: null,
  refreshing: false,
};

let state: CardmarketStoreState = INITIAL_STATE;
const listeners = new Set<() => void>();
let initPromise: Promise<void> | null = null;
let refreshPromise: Promise<void> | null = null;

function emit(partial: Partial<CardmarketStoreState>): void {
  state = { ...state, ...partial };
  for (const listener of listeners) listener();
}

export function subscribeCardmarket(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getCardmarketSnapshot(): CardmarketStoreState {
  return state;
}

export function useCardmarketState(): CardmarketStoreState {
  return useSyncExternalStore(subscribeCardmarket, getCardmarketSnapshot, getCardmarketSnapshot);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isMeta(value: unknown): value is StoredMeta {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<StoredMeta>;
  return (
    candidate.key === 'meta' &&
    typeof candidate.sourceKey === 'string' &&
    typeof candidate.updatedAt === 'string' &&
    typeof candidate.lastCheckedAt === 'string' &&
    typeof candidate.priceGuideCreatedAt === 'string' &&
    typeof candidate.productsCreatedAt === 'string'
  );
}

/** Load the last successful import. Incomplete or corrupt cache is ignored, never half-used. */
export async function loadCachedCatalogue(): Promise<CardmarketCatalogueData | null> {
  try {
    const db = await openDatabase();
    try {
      if (!db.objectStoreNames.contains(CARDMARKET_STORE)) return null;
      const transaction = db.transaction(CARDMARKET_STORE, 'readonly');
      const store = transaction.objectStore(CARDMARKET_STORE);
      const [metaRaw, productsRaw, pricesRaw] = await Promise.all([
        requestToPromise(store.get('meta') as IDBRequest<StoredMeta | undefined>),
        requestToPromise(store.get('products') as IDBRequest<StoredProducts | undefined>),
        requestToPromise(store.get('prices') as IDBRequest<StoredPrices | undefined>),
      ]);
      if (!isMeta(metaRaw)) return null;
      if (!productsRaw || !Array.isArray(productsRaw.entries) || !pricesRaw || !Array.isArray(pricesRaw.entries)) {
        return null;
      }
      const products = new Map<number, CardmarketProduct>();
      for (const product of productsRaw.entries) products.set(product.idProduct, product);
      const prices = new Map<number, CardmarketPriceEntry>();
      for (const price of pricesRaw.entries) prices.set(price.idProduct, price);
      if (products.size === 0 || prices.size === 0) return null;
      const meta: CardmarketMeta = {
        gameId: metaRaw.gameId,
        sourceKey: metaRaw.sourceKey,
        priceGuideCreatedAt: metaRaw.priceGuideCreatedAt,
        productsCreatedAt: metaRaw.productsCreatedAt,
        priceGuideLastModified: metaRaw.priceGuideLastModified ?? null,
        productsLastModified: metaRaw.productsLastModified ?? null,
        mirrorGeneratedAt: metaRaw.mirrorGeneratedAt ?? null,
        updatedAt: metaRaw.updatedAt,
        lastCheckedAt: metaRaw.lastCheckedAt,
        productCount: metaRaw.productCount,
        priceCount: metaRaw.priceCount,
      };
      return { meta, products, prices };
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

async function persistCatalogue(data: CardmarketCatalogueData): Promise<void> {
  const db = await openDatabase();
  try {
    const transaction = db.transaction(CARDMARKET_STORE, 'readwrite');
    const store = transaction.objectStore(CARDMARKET_STORE);
    const metaRecord: StoredMeta = { key: 'meta', ...data.meta };
    const productsRecord: StoredProducts = {
      key: 'products',
      createdAt: data.meta.productsCreatedAt,
      entries: [...data.products.values()],
    };
    const pricesRecord: StoredPrices = {
      key: 'prices',
      createdAt: data.meta.priceGuideCreatedAt,
      entries: [...data.prices.values()],
    };
    // Put the large arrays first. If anything fails, the old successful data is untouched.
    await Promise.all([
      requestToPromise(store.put(productsRecord)),
      requestToPromise(store.put(pricesRecord)),
      requestToPromise(store.put(metaRecord)),
    ]);
    await transactionToPromise(transaction, 'Could not save Cardmarket prices in local storage.');
  } finally {
    db.close();
  }
}

async function persistMeta(meta: CardmarketMeta): Promise<void> {
  const db = await openDatabase();
  try {
    const transaction = db.transaction(CARDMARKET_STORE, 'readwrite');
    const record: StoredMeta = { key: 'meta', ...meta };
    await requestToPromise(transaction.objectStore(CARDMARKET_STORE).put(record));
    await transactionToPromise(transaction, 'Could not save the Cardmarket update time.');
  } finally {
    db.close();
  }
}

export async function loadCachedMappingState(): Promise<CardmarketMappingState> {
  const empty: CardmarketMappingState = { setExpansions: new Map(), claims: new Map() };
  try {
    const db = await openDatabase();
    try {
      if (!db.objectStoreNames.contains(CARDMARKET_STORE)) return empty;
      const transaction = db.transaction(CARDMARKET_STORE, 'readonly');
      const raw = await requestToPromise(
        transaction.objectStore(CARDMARKET_STORE).get('mapping-state') as IDBRequest<StoredMappingState | undefined>
      );
      if (!raw || !Array.isArray(raw.setExpansions) || !Array.isArray(raw.claims)) return empty;
      return {
        setExpansions: new Map(raw.setExpansions),
        claims: new Map(raw.claims),
      };
    } finally {
      db.close();
    }
  } catch {
    return empty;
  }
}

export async function saveCachedMappingState(mappingState: CardmarketMappingState): Promise<void> {
  const db = await openDatabase();
  try {
    const transaction = db.transaction(CARDMARKET_STORE, 'readwrite');
    const record: StoredMappingState = {
      key: 'mapping-state',
      setExpansions: [...mappingState.setExpansions.entries()],
      claims: [...mappingState.claims.entries()],
    };
    await requestToPromise(transaction.objectStore(CARDMARKET_STORE).put(record));
    await transactionToPromise(transaction, 'Could not save Cardmarket mapping state.');
  } finally {
    db.close();
  }
}

export async function listCachedMappings(): Promise<CardmarketMappingRecord[]> {
  try {
    const db = await openDatabase();
    try {
      if (!db.objectStoreNames.contains(CARDMARKET_MAPPINGS_STORE)) return [];
      const transaction = db.transaction(CARDMARKET_MAPPINGS_STORE, 'readonly');
      return await requestToPromise(
        transaction.objectStore(CARDMARKET_MAPPINGS_STORE).getAll() as IDBRequest<CardmarketMappingRecord[]>
      );
    } finally {
      db.close();
    }
  } catch {
    return [];
  }
}

export async function getCachedMapping(cardId: string): Promise<CardmarketMappingRecord | null> {
  try {
    const db = await openDatabase();
    try {
      if (!db.objectStoreNames.contains(CARDMARKET_MAPPINGS_STORE)) return null;
      const transaction = db.transaction(CARDMARKET_MAPPINGS_STORE, 'readonly');
      const record = await requestToPromise(
        transaction.objectStore(CARDMARKET_MAPPINGS_STORE).get(cardId) as IDBRequest<CardmarketMappingRecord | undefined>
      );
      return record ?? null;
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

export async function putCachedMapping(record: CardmarketMappingRecord): Promise<void> {
  const db = await openDatabase();
  try {
    const transaction = db.transaction(CARDMARKET_MAPPINGS_STORE, 'readwrite');
    const stored = { ...record, key: record.cardId };
    await requestToPromise(transaction.objectStore(CARDMARKET_MAPPINGS_STORE).put(stored));
    await transactionToPromise(transaction, 'Could not save the Cardmarket product mapping.');
  } finally {
    db.close();
  }
}

export function isCatalogueStale(meta: CardmarketMeta, now: number = Date.now()): boolean {
  const checked = new Date(meta.lastCheckedAt).getTime();
  if (!Number.isFinite(checked)) return true;
  return now - checked >= CARDMARKET_CACHE_MAX_AGE_MS;
}

const CARDMARKET_FETCH_TIMEOUT_MS = 10000;

async function fetchWithTimeout(url: string, init: RequestInit = {}): Promise<Response> {
  const controller = new AbortController();
  const timer = typeof window !== 'undefined' ? window.setTimeout(() => controller.abort(), CARDMARKET_FETCH_TIMEOUT_MS) : null;
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error('The Cardmarket mirror request timed out. Saved prices are used if available.');
    }
    throw error;
  } finally {
    if (timer != null) window.clearTimeout(timer);
  }
}

async function fetchJson(url: string): Promise<unknown> {
  const response = await fetchWithTimeout(url, { cache: 'no-store', headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return (await response.json()) as unknown;
}

/** Read a mirror JSON file. Gzipped mirrors may arrive raw or already decoded by the browser. */
export async function fetchMirrorJson(url: string): Promise<unknown> {
  const response = await fetchWithTimeout(url, { cache: 'no-store' });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const buffer = await response.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  // Hosts can send Content-Encoding: gzip for .gz files (browser decodes it), while others
  // send the raw gzip bytes. Check the gzip magic bytes so both cases work.
  const isGzip = bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
  if (isGzip) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('This browser cannot decompress the Cardmarket mirror (gzip is not supported).');
    }
    const stream = new Blob([buffer]).stream().pipeThrough(new DecompressionStream('gzip'));
    return JSON.parse(await new Response(stream).text()) as unknown;
  }
  return JSON.parse(new TextDecoder().decode(buffer)) as unknown;
}

interface MirrorLocation {
  manifest: CardmarketMirrorManifest;
  baseUrl: string;
}

/**
 * Compare the mirror deployed with the app and the mirror published by the
 * daily workflow to the public GitHub repo. Use the newer manifest by its
 * generatedAt date, so a stale remote copy never overrides a newer local one.
 * Fall back to the other copy when either host is unavailable.
 */
async function fetchManifest(): Promise<MirrorLocation> {
  const localUrl = new URL(CARDMARKET_MIRROR_MANIFEST_URL, window.location.origin).toString();
  const urls = [localUrl, CARDMARKET_REMOTE_MIRROR_MANIFEST_URL];
  const settled = await Promise.all(
    urls.map(async (url) => {
      try {
        const manifest = parseMirrorManifest(await fetchJson(url));
        return { manifest, baseUrl: url.replace(/manifest\.json(?:\?.*)?$/, '') };
      } catch {
        return null;
      }
    })
  );
  const locations = settled.filter((item): item is MirrorLocation => item != null);
  if (locations.length === 0) throw new Error('No Cardmarket mirror is reachable.');
  locations.sort((a, b) => {
    const aTime = Date.parse(a.manifest.generatedAt);
    const bTime = Date.parse(b.manifest.generatedAt);
    return (Number.isFinite(bTime) ? bTime : 0) - (Number.isFinite(aTime) ? aTime : 0);
  });
  return locations[0];
}

async function downloadCatalogue(manifest: CardmarketMirrorManifest, baseUrl: string): Promise<CardmarketCatalogueData> {
  const [priceRaw, productsRaw] = await Promise.all([
    fetchMirrorJson(new URL(manifest.priceGuide.file, baseUrl).toString()),
    fetchMirrorJson(new URL(manifest.products.file, baseUrl).toString()),
  ]);
  const priceGuide = parseOfficialPriceGuide(priceRaw);
  const productsFile = parseOfficialProducts(productsRaw);
  if (manifest.priceGuide.entries > 0 && priceGuide.entries.length !== manifest.priceGuide.entries) {
    throw new Error('Cardmarket price guide entry count does not match the mirror manifest.');
  }
  if (manifest.products.entries > 0 && productsFile.entries.length !== manifest.products.entries) {
    throw new Error('Cardmarket product catalogue entry count does not match the mirror manifest.');
  }
  const products = new Map<number, CardmarketProduct>();
  for (const product of productsFile.entries) products.set(product.idProduct, product);
  const prices = new Map<number, CardmarketPriceEntry>();
  for (const price of priceGuide.entries) prices.set(price.idProduct, price);
  const now = new Date().toISOString();
  const priceCreated = normaliseCardmarketTimestamp(priceGuide.createdAt) ?? priceGuide.createdAt;
  const productsCreated = normaliseCardmarketTimestamp(productsFile.createdAt) ?? productsFile.createdAt;
  const meta: CardmarketMeta = {
    gameId: 6,
    sourceKey: manifest.sourceKey,
    priceGuideCreatedAt: priceCreated,
    productsCreatedAt: productsCreated,
    priceGuideLastModified: manifest.priceGuide.lastModified,
    productsLastModified: manifest.products.lastModified,
    mirrorGeneratedAt: manifest.generatedAt,
    updatedAt: now,
    lastCheckedAt: now,
    productCount: products.size,
    priceCount: prices.size,
  };
  return { meta, products, prices };
}

async function runUpdateCheck(): Promise<void> {
  if (refreshPromise) return refreshPromise;
  refreshPromise = (async () => {
    emit({ refreshing: true });
    try {
      const { manifest, baseUrl } = await fetchManifest();
      const current = state.data;
      if (current && current.meta.sourceKey === manifest.sourceKey) {
        // Same official files: only the check time changes. Do not download 30 MB again.
        const checkedAt = new Date().toISOString();
        const nextMeta: CardmarketMeta = { ...current.meta, lastCheckedAt: checkedAt };
        const nextData: CardmarketCatalogueData = { ...current, meta: nextMeta };
        try {
          await persistMeta(nextMeta);
        } catch {
          // The in-memory check time still works if IndexedDB is full.
        }
        emit({ status: 'ready', data: nextData, refreshing: false, error: null });
        return;
      }

      // Never replace newer local data with an older mirror (for example a stale fallback).
      const currentGenerated = current?.meta.mirrorGeneratedAt ? Date.parse(current.meta.mirrorGeneratedAt) : NaN;
      const candidateGenerated = Date.parse(manifest.generatedAt);
      if (current && Number.isFinite(currentGenerated) && Number.isFinite(candidateGenerated) && candidateGenerated < currentGenerated) {
        const checkedAt = new Date().toISOString();
        const nextMeta: CardmarketMeta = { ...current.meta, lastCheckedAt: checkedAt };
        try {
          await persistMeta(nextMeta);
        } catch {
          // The in-memory check time still works if IndexedDB is full.
        }
        emit({ status: 'ready', data: { ...current, meta: nextMeta }, refreshing: false, error: null });
        return;
      }

      const downloaded = await downloadCatalogue(manifest, baseUrl);
      // Replace local data only after both files downloaded, parsed and validated.
      await persistCatalogue(downloaded);
      emit({ status: 'ready', data: downloaded, refreshing: false, error: null });
    } catch (error) {
      const message = `Cardmarket prices could not be updated: ${errorText(error)}`;
      if (state.data) {
        emit({
          status: 'ready',
          refreshing: false,
          error: `${message} Showing the last saved prices.`,
        });
      } else {
        emit({ status: 'error', refreshing: false, error: message });
      }
    }
  })();
  try {
    await refreshPromise;
  } finally {
    refreshPromise = null;
  }
}

/**
 * Load the cached catalogue and check the mirror when the cache is empty or older than 24 hours.
 * Safe to call more than once; the same promise is reused.
 */
export function initializeCardmarket(): Promise<void> {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    emit({ status: state.data ? 'ready' : 'loading', error: null });
    const cached = await loadCachedCatalogue();
    if (cached) {
      emit({ status: 'ready', data: cached, error: null });
      if (!isCatalogueStale(cached.meta)) {
        emit({ refreshing: false });
        return;
      }
    }
    await runUpdateCheck();
  })();
  return initPromise;
}

/** Manual Refresh Prices button: check the manifest and download only when the source changed. */
export async function refreshCardmarketPrices(): Promise<void> {
  if (!initPromise) await initializeCardmarket();
  else await initPromise;
  await runUpdateCheck();
}

/** Test-only reset for the module-level store. */
export function resetCardmarketStoreForTests(): void {
  state = INITIAL_STATE;
  initPromise = null;
  refreshPromise = null;
  for (const listener of listeners) listener();
}
