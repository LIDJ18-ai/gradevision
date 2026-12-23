import { CATALOGUE_CACHE_STORE, openDatabase, requestToPromise, transactionToPromise } from '@/lib/localDb';

/**
 * Small persistent JSON cache for catalogue requests (TCGdex card lists and
 * card details). It is additive: a cache miss, a corrupt record or a browser
 * without IndexedDB simply falls back to the network. Fresh data is preferred;
 * stale data is used only when the network fails, with a clear cached flag.
 */
interface CacheRecord {
  key: string;
  savedAt: string;
  value: unknown;
}

const memory = new Map<string, { savedAt: number; value: unknown }>();
const inflight = new Map<string, Promise<unknown>>();

async function readRecord(key: string): Promise<{ savedAt: number; value: unknown } | null> {
  const local = memory.get(key);
  if (local) return local;
  try {
    const db = await openDatabase();
    try {
      if (!db.objectStoreNames.contains(CATALOGUE_CACHE_STORE)) return null;
      const tx = db.transaction(CATALOGUE_CACHE_STORE, 'readonly');
      const record = await requestToPromise(
        tx.objectStore(CATALOGUE_CACHE_STORE).get(key) as IDBRequest<CacheRecord | undefined>
      );
      if (!record || record.key !== key || typeof record.savedAt !== 'string') return null;
      const savedAt = Date.parse(record.savedAt);
      if (!Number.isFinite(savedAt)) return null;
      const entry = { savedAt, value: record.value };
      memory.set(key, entry);
      return entry;
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

async function writeRecord(key: string, value: unknown, savedAt: number): Promise<void> {
  memory.set(key, { savedAt, value });
  try {
    const db = await openDatabase();
    try {
      const tx = db.transaction(CATALOGUE_CACHE_STORE, 'readwrite');
      const record: CacheRecord = { key, savedAt: new Date(savedAt).toISOString(), value };
      await requestToPromise(tx.objectStore(CATALOGUE_CACHE_STORE).put(record));
      await transactionToPromise(tx, 'Could not cache the catalogue response.');
    } finally {
      db.close();
    }
  } catch {
    // A full or blocked cache must never block a scan.
  }
}

export interface CachedLoadResult<T> {
  value: T;
  fromCache: boolean;
  stale: boolean;
  savedAt: string | null;
}

export async function loadCachedJson<T>(
  key: string,
  options: { maxAgeMs: number; loader: () => Promise<T> }
): Promise<CachedLoadResult<T>> {
  const existing = await readRecord(key);
  const now = Date.now();
  if (existing && now - existing.savedAt <= options.maxAgeMs) {
    return { value: existing.value as T, fromCache: true, stale: false, savedAt: new Date(existing.savedAt).toISOString() };
  }
  const running = inflight.get(key);
  if (running) {
    const value = (await running) as T;
    return { value, fromCache: false, stale: false, savedAt: new Date().toISOString() };
  }
  const promise = options.loader();
  inflight.set(key, promise);
  try {
    const value = await promise;
    const savedAt = Date.now();
    void writeRecord(key, value, savedAt);
    return { value, fromCache: false, stale: false, savedAt: new Date(savedAt).toISOString() };
  } catch (error) {
    if (existing) {
      return { value: existing.value as T, fromCache: true, stale: true, savedAt: new Date(existing.savedAt).toISOString() };
    }
    throw error;
  } finally {
    inflight.delete(key);
  }
}

/** Test hook: clear the in-memory catalogue cache. */
export function resetCatalogueCacheForTests(): void {
  memory.clear();
  inflight.clear();
}
