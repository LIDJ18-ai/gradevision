import type { IdentifiedCard, MultiScanCard } from '@/types';

/**
 * Pure batch helpers for Bulk Scan: one photo -> many detected cards.
 * These rules are kept separate from the page so they can be tested without
 * a camera, OCR model or browser canvas.
 */
export type BulkCardDisposition = 'verified' | 'uncertain' | 'review';

export interface BulkBatchItem {
  id: string;
  index: number;
  card: MultiScanCard;
  state: 'pending' | 'added' | 'dismissed';
  entryId?: string;
  /** True when the card was added with the visible Uncertain marker. */
  uncertain?: boolean;
}

export interface BulkBatchCounts {
  detected: number;
  identified: number;
  added: number;
  review: number;
  dismissed: number;
}

export function hashPhotoFingerprint(photo: { dataUrl: string; width: number; height: number }): string {
  const text = photo.dataUrl || `${photo.width}x${photo.height}`;
  let hash = 2166136261;
  const step = Math.max(1, Math.floor(text.length / 4096));
  for (let i = 0; i < text.length; i += step) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `${photo.width}x${photo.height}:${(hash >>> 0).toString(16)}:${text.length}`;
}

/** Confidence rule: only a verified exact printing may be added automatically. */
export function bulkCardDisposition(status: MultiScanCard['status']): BulkCardDisposition {
  if (status === 'verified') return 'verified';
  if (status === 'uncertain') return 'uncertain';
  return 'review';
}

/** Index for the next manual crop; never reuses an existing detected index. */
export function nextManualBatchIndex(items: Array<Pick<BulkBatchItem, 'index'>>): number {
  return items.reduce((highest, item) => Math.max(highest, item.index), -1) + 1;
}

/** Best automatic candidate, or null when the card must not be auto-added. */
export function bulkAutoCandidate(card: MultiScanCard): IdentifiedCard | null {
  if (bulkCardDisposition(card.status) !== 'verified') return null;
  const chosen =
    card.candidates.find((candidate) => candidate.key === card.selectedKey) ?? card.candidates[0] ?? null;
  return chosen;
}

/** Best suggested printing for the review card, never used for auto-add. */
export function bulkSuggestedCandidate(card: MultiScanCard): IdentifiedCard | null {
  if (card.candidates.length === 0) return null;
  return card.candidates.find((candidate) => candidate.key === card.selectedKey) ?? card.candidates[0] ?? null;
}

/** Guard key for repeated processing of the same photo and same detected card. */
export function bulkAutoAddKey(photoFingerprint: string, card: Pick<MultiScanCard, 'index' | 'id'>, candidateKey: string): string {
  return `${photoFingerprint}:${card.index}:${card.id}:${candidateKey}`;
}

/** Counts shown above the batch results. Dismissed false detections are excluded. */
export function summarizeBulkBatch(items: BulkBatchItem[]): BulkBatchCounts {
  const active = items.filter((item) => item.state !== 'dismissed');
  const added = active.filter((item) => item.state === 'added').length;
  const identified = active.filter((item) => {
    if (item.state === 'added') return true;
    return item.card.candidates.length > 0 && item.card.status !== 'unidentified';
  }).length;
  return {
    detected: active.length,
    identified,
    added,
    review: active.length - added,
    dismissed: items.length - active.length,
  };
}

/** A failed card never cancels the other cards in the batch. */
export function bulkCardErrorText(card: Pick<MultiScanCard, 'ocrError' | 'warnings' | 'status' | 'conflicts'>): string | null {
  if (card.ocrError) return `This card could not be read: ${card.ocrError}`;
  if (card.status === 'card-back') {
    return card.warnings[0] ?? 'This is a card back. It is not sent to front-face identification, and no card is guessed.';
  }
  if (card.status === 'unidentified') {
    return card.warnings[0] ?? 'No reliable printing was found for this card.';
  }
  if (card.status === 'needs-review') {
    return card.conflicts[0] ?? card.warnings[0] ?? 'This card needs a manual confirmation.';
  }
  return null;
}
