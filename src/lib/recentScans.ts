import type { ConditionCode, Finish, IdentifiedCard } from '@/types';
import {
  RECENT_SCANS_STORE,
  openDatabase,
  requestToPromise,
  transactionToPromise,
} from '@/lib/localDb';
import { defaultRarityLabel, normalizeRarityLabel } from '@/lib/cardAttributes';

export const RECENT_SCANS_LIMIT = 16;
export const RECENT_VISIBLE_LIMIT = 8;

export type RecentScanStatus = 'added' | 'needs-review' | 'processing' | 'failed';
export type RecentScanConfidence = 'verified' | 'confirmed' | 'uncertain';

export interface RecentScanRecord {
  /** One record per photograph fingerprint and card index. Repeated processing updates it. */
  id: string;
  jobId: string;
  photoFingerprint: string;
  cardIndex: number;
  capturedAt: string;
  updatedAt: string;
  status: RecentScanStatus;
  confidence: RecentScanConfidence | null;
  card: IdentifiedCard | null;
  cropDataUrl: string;
  candidateKey: string | null;
  variantId: string;
  variantLabel: string;
  rarityLabel: string | null;
  condition: ConditionCode;
  cartItemId: string | null;
  message: string | null;
}

export function recentScanId(photoFingerprint: string, cardIndex: number): string {
  return `${photoFingerprint}:${cardIndex}`;
}

export function recentScanStatusLabel(status: RecentScanStatus): string {
  switch (status) {
    case 'added':
      return 'Added to Cart';
    case 'needs-review':
      return 'Needs Review';
    case 'processing':
      return 'Processing';
    default:
      return 'Failed';
  }
}

function cleanString(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

function isFinish(value: unknown): value is Finish {
  return value === 'normal' || value === 'holo' || value === 'reverse' || value === 'other';
}

function sanitizeCard(raw: unknown): IdentifiedCard | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Partial<IdentifiedCard>;
  if (typeof value.id !== 'string' || !value.id || typeof value.name !== 'string' || !value.name) return null;
  if (typeof value.localId !== 'string' || typeof value.setId !== 'string' || typeof value.setName !== 'string') return null;
  if (typeof value.language !== 'string') return null;
  const variants = Array.isArray(value.variants)
    ? value.variants.filter(
        (variant): variant is IdentifiedCard['variants'][number] =>
          Boolean(variant && typeof variant === 'object' && typeof variant.id === 'string' && isFinish(variant.finish))
      )
    : [];
  return {
    ...(value as IdentifiedCard),
    key: typeof value.key === 'string' && value.key ? value.key : `${value.language}:${value.id}`,
    imageBase: typeof value.imageBase === 'string' && value.imageBase ? value.imageBase : null,
    setOfficial: typeof value.setOfficial === 'number' ? value.setOfficial : null,
    setTotal: typeof value.setTotal === 'number' ? value.setTotal : null,
    rarity: typeof value.rarity === 'string' ? value.rarity : null,
    category: typeof value.category === 'string' ? value.category : null,
    variants,
    matchScore: typeof value.matchScore === 'number' ? value.matchScore : 0,
    matchReasons: Array.isArray(value.matchReasons) ? value.matchReasons : [],
    confidence: value.confidence === 'high' || value.confidence === 'medium' ? value.confidence : 'low',
  };
}

export function sanitizeRecentScan(raw: unknown): RecentScanRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Partial<RecentScanRecord>;
  if (typeof value.id !== 'string' || !value.id) return null;
  if (typeof value.jobId !== 'string' || !value.jobId) return null;
  if (typeof value.photoFingerprint !== 'string' || !value.photoFingerprint) return null;
  const cardIndex = typeof value.cardIndex === 'number' && Number.isFinite(value.cardIndex) ? Math.max(0, Math.trunc(value.cardIndex)) : 0;
  const status: RecentScanStatus =
    value.status === 'added' || value.status === 'needs-review' || value.status === 'processing' || value.status === 'failed'
      ? value.status
      : 'failed';
  const capturedAt = typeof value.capturedAt === 'string' ? value.capturedAt : new Date().toISOString();
  const card = status === 'processing' || status === 'failed' ? sanitizeCard(value.card) : sanitizeCard(value.card);
  const variantLabel = typeof value.variantLabel === 'string' && value.variantLabel.trim() ? value.variantLabel.trim() : 'Not selected';
  const variantId = typeof value.variantId === 'string' ? value.variantId : '';
  const rarityLabel = normalizeRarityLabel(typeof value.rarityLabel === 'string' ? value.rarityLabel : card ? defaultRarityLabel(card) : null);
  const condition = typeof value.condition === 'string' ? value.condition : 'NM';
  const confidence: RecentScanConfidence | null =
    value.confidence === 'verified' || value.confidence === 'confirmed' || value.confidence === 'uncertain'
      ? value.confidence
      : null;
  const cropDataUrl = typeof value.cropDataUrl === 'string' ? value.cropDataUrl : '';
  if (!cropDataUrl && !card) return null;
  return {
    id: recentScanId(value.photoFingerprint, cardIndex),
    jobId: value.jobId,
    photoFingerprint: value.photoFingerprint,
    cardIndex,
    capturedAt,
    updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : capturedAt,
    status,
    confidence,
    card,
    cropDataUrl,
    candidateKey: cleanString(value.candidateKey),
    variantId,
    variantLabel,
    rarityLabel,
    condition: condition as ConditionCode,
    cartItemId: cleanString(value.cartItemId),
    message: cleanString(value.message),
  };
}

/** Newest captured scan first. Duplicate fingerprints keep only the newest record. */
export function normalizeRecentScans(records: RecentScanRecord[], limit: number = RECENT_SCANS_LIMIT): RecentScanRecord[] {
  const byId = new Map<string, RecentScanRecord>();
  for (const record of records) {
    const existing = byId.get(record.id);
    if (!existing || record.updatedAt >= existing.updatedAt) byId.set(record.id, record);
  }
  return [...byId.values()]
    .sort((a, b) => (a.capturedAt < b.capturedAt ? 1 : a.capturedAt > b.capturedAt ? -1 : a.updatedAt < b.updatedAt ? 1 : -1))
    .slice(0, Math.max(1, limit));
}

/** Upsert one record, keep one entry per photo fingerprint, and apply the store limit. */
export function upsertRecentScanList(
  records: RecentScanRecord[],
  record: RecentScanRecord,
  limit: number = RECENT_SCANS_LIMIT
): RecentScanRecord[] {
  const normalized = sanitizeRecentScan(record);
  if (!normalized) return normalizeRecentScans(records, limit);
  return normalizeRecentScans([normalized, ...records.filter((entry) => entry.id !== normalized.id)], limit);
}

export function capRecentScans(records: RecentScanRecord[], limit: number = RECENT_SCANS_LIMIT): RecentScanRecord[] {
  return normalizeRecentScans(records, limit);
}

export function removeRecentScanFromList(records: RecentScanRecord[], id: string): RecentScanRecord[] {
  return records.filter((entry) => entry.id !== id);
}

export async function listRecentScans(): Promise<RecentScanRecord[]> {
  try {
    const db = await openDatabase();
    try {
      const transaction = db.transaction(RECENT_SCANS_STORE, 'readonly');
      const records = await requestToPromise(
        transaction.objectStore(RECENT_SCANS_STORE).getAll() as IDBRequest<unknown[]>
      );
      const cleaned: RecentScanRecord[] = [];
      for (const raw of records) {
        const record = sanitizeRecentScan(raw);
        if (record) cleaned.push(record);
      }
      return normalizeRecentScans(cleaned);
    } finally {
      db.close();
    }
  } catch {
    return [];
  }
}

export async function putRecentScan(record: RecentScanRecord): Promise<void> {
  const clean = sanitizeRecentScan(record);
  if (!clean) return;
  const db = await openDatabase();
  try {
    const transaction = db.transaction(RECENT_SCANS_STORE, 'readwrite');
    const store = transaction.objectStore(RECENT_SCANS_STORE);
    await requestToPromise(store.put(clean));
    const records = await requestToPromise(store.getAll() as IDBRequest<unknown[]>);
    const kept = normalizeRecentScans(
      records.map((raw) => sanitizeRecentScan(raw)).filter((entry): entry is RecentScanRecord => entry != null)
    );
    const keepIds = new Set(kept.map((entry) => entry.id));
    for (const raw of records) {
      const entry = sanitizeRecentScan(raw);
      if (entry && !keepIds.has(entry.id)) await requestToPromise(store.delete(entry.id));
    }
    await transactionToPromise(transaction, 'Could not save Recent Scans.');
  } finally {
    db.close();
  }
}

export async function deleteRecentScan(id: string): Promise<void> {
  const db = await openDatabase();
  try {
    const transaction = db.transaction(RECENT_SCANS_STORE, 'readwrite');
    await requestToPromise(transaction.objectStore(RECENT_SCANS_STORE).delete(id));
    await transactionToPromise(transaction, 'Could not update Recent Scans.');
  } finally {
    db.close();
  }
}

export async function clearRecentScans(): Promise<void> {
  const db = await openDatabase();
  try {
    const transaction = db.transaction(RECENT_SCANS_STORE, 'readwrite');
    await requestToPromise(transaction.objectStore(RECENT_SCANS_STORE).clear());
    await transactionToPromise(transaction, 'Could not clear Recent Scans.');
  } finally {
    db.close();
  }
}
