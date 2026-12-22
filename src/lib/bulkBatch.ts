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
export type BulkReviewFilter = 'all' | 'review' | 'verified';

/** Visible batch cards for one review filter. Dismissed false detections stay hidden. */
export function bulkFilterItems(items: BulkBatchItem[], filter: BulkReviewFilter): BulkBatchItem[] {
  const active = items.filter((item) => item.state !== 'dismissed');
  if (filter === 'all') return active;
  return active.filter((item) => {
    const verified = bulkCardDisposition(item.card.status) === 'verified';
    return filter === 'verified' ? verified : !verified;
  });
}

/**
 * Plain-language confidence explanation for one Bulk Scan card. It says in
 * words whether the exact printing is confirmed and shows the evidence that
 * supports or limits the match. A tie between two printings is named instead
 * of being hidden behind a green success state.
 */
export function bulkConfidenceExplanation(card: MultiScanCard): string {
  if (card.status === 'card-back' || card.cardKind === 'back') {
    return 'Card back. No front printing is guessed.';
  }
  const top = bulkSuggestedCandidate(card);
  const evidence = top
    ? `name ${Math.round((top.matchNameScore ?? 0) * 100)}%, number ${Math.round((top.matchNumberScore ?? 0) * 100)}%${
        top.visualScore != null ? `, artwork ${Math.round(top.visualScore * 100)}%` : ', artwork not available'
      }`
    : '';
  if (card.status === 'verified' && top) {
    return `Printing confirmed. Name, collector number and artwork agree (${evidence}).`;
  }
  const first = card.candidates[0];
  const second = card.candidates[1];
  const tie =
    first != null &&
    second != null &&
    Math.abs((first.matchScore ?? 0) - (second.matchScore ?? 0)) < 0.01 &&
    (second.matchNameScore ?? 0) >= 0.8;
  if (tie && first && second) {
    return `Printing not confirmed. ${first.name} (${first.setName}) and ${second.name} (${second.setName}) have the same visible title evidence (${evidence}). Check the collector number, then choose the correct printing.`;
  }
  if (card.status === 'uncertain' && top) {
    return `Printing not confirmed. Best match: ${top.name} · ${top.setName} (${evidence}). Added as Uncertain; check the collector number.`;
  }
  if (card.status === 'needs-review') {
    const reason = card.conflicts[0] ?? card.warnings[0] ?? 'Check the candidates below.';
    return `Printing not confirmed. ${reason}${top ? ` Evidence: ${evidence}.` : ''}`;
  }
  return `Printing not confirmed. ${
    top ? `Best candidate ${top.name} · ${top.setName} (${evidence}).` : 'No reliable printing was found.'
  }`;
}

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
