import type { ScanRecord } from '@/types';
import {
  SCANS_STORE,
  openDatabase,
  requestToPromise,
  transactionToPromise,
} from '@/lib/localDb';

export async function putScan(record: ScanRecord): Promise<void> {
  const db = await openDatabase();
  try {
    const transaction = db.transaction(SCANS_STORE, 'readwrite');
    await requestToPromise(transaction.objectStore(SCANS_STORE).put(record));
    await transactionToPromise(transaction, 'Could not save the scan.');
  } finally {
    db.close();
  }
}

export async function listScans(): Promise<ScanRecord[]> {
  const db = await openDatabase();
  try {
    const transaction = db.transaction(SCANS_STORE, 'readonly');
    const records = await requestToPromise(transaction.objectStore(SCANS_STORE).getAll() as IDBRequest<ScanRecord[]>);
    return records.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  } finally {
    db.close();
  }
}

export async function deleteScan(id: string): Promise<void> {
  const db = await openDatabase();
  try {
    const transaction = db.transaction(SCANS_STORE, 'readwrite');
    await requestToPromise(transaction.objectStore(SCANS_STORE).delete(id));
    await transactionToPromise(transaction, 'Could not delete the scan.');
  } finally {
    db.close();
  }
}

export async function clearScans(): Promise<void> {
  const db = await openDatabase();
  try {
    const transaction = db.transaction(SCANS_STORE, 'readwrite');
    await requestToPromise(transaction.objectStore(SCANS_STORE).clear());
    await transactionToPromise(transaction, 'Could not clear the history.');
  } finally {
    db.close();
  }
}
