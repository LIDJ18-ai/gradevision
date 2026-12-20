export const DB_NAME = 'pokescan';
export const DB_VERSION = 4;
export const SCANS_STORE = 'scans';
export const BUYING_LIST_STORE = 'buyingList';
export const BULK_SESSIONS_STORE = 'bulkSessions';
export const CARDMARKET_STORE = 'cardmarket';
export const CARDMARKET_MAPPINGS_STORE = 'cardmarketMappings';

/**
 * One IndexedDB database holds scan history, the buying list and bulk sessions.
 * Version 3 added the bulk sessions store. Version 4 adds the official Cardmarket
 * catalogue cache and the persistent Cardmarket mapping store. Existing data is kept.
 */
export function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('This browser does not support local storage (IndexedDB).'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(SCANS_STORE)) {
        const store = db.createObjectStore(SCANS_STORE, { keyPath: 'id' });
        store.createIndex('createdAt', 'createdAt', { unique: false });
      }
      if (!db.objectStoreNames.contains(BUYING_LIST_STORE)) {
        const store = db.createObjectStore(BUYING_LIST_STORE, { keyPath: 'id' });
        store.createIndex('createdAt', 'createdAt', { unique: false });
      }
      if (!db.objectStoreNames.contains(BULK_SESSIONS_STORE)) {
        const store = db.createObjectStore(BULK_SESSIONS_STORE, { keyPath: 'id' });
        store.createIndex('updatedAt', 'updatedAt', { unique: false });
      }
      if (!db.objectStoreNames.contains(CARDMARKET_STORE)) {
        db.createObjectStore(CARDMARKET_STORE, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(CARDMARKET_MAPPINGS_STORE)) {
        const store = db.createObjectStore(CARDMARKET_MAPPINGS_STORE, { keyPath: 'key' });
        store.createIndex('cardId', 'cardId', { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error('Local browser storage could not be opened.'));
    request.onblocked = () => reject(new Error('Local browser storage is blocked by another tab. Close other PokeScan tabs and try again.'));
  });
}

export function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Local storage request failed.'));
  });
}

export function transactionToPromise(transaction: IDBTransaction, errorMessage: string): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error(errorMessage));
    transaction.onabort = () => reject(transaction.error ?? new Error(errorMessage));
  });
}
