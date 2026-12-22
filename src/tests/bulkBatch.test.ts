import { describe, expect, it } from 'vitest';
import type { IdentifiedCard, MultiScanCard } from '@/types';
import {
  bulkAutoAddKey,
  bulkAutoCandidate,
  bulkCardDisposition,
  bulkCardErrorText,
  bulkSuggestedCandidate,
  hashPhotoFingerprint,
  summarizeBulkBatch,
  type BulkBatchItem,
} from '@/lib/bulkBatch';

/**
 * Synthetic pipeline-logic tests for Bulk Scan.
 * These build detected-card results directly (no camera or OCR model) to test
 * the safety rules: per-card independence, auto-add limits, counts, duplicates,
 * false detections and failed cards. Real-image detection is tested separately
 * with the benchmark photos; iPhone camera behaviour is not simulated here.
 */
function candidate(key: string, name: string, number: string, confidence: IdentifiedCard['confidence'] = 'high'): IdentifiedCard {
  return {
    key,
    id: key,
    name,
    localId: number,
    setName: 'Base Set',
    setOfficial: 1,
    setTotal: 102,
    language: 'en',
    confidence,
    score: confidence === 'high' ? 0.92 : 0.55,
    reasons: [],
  } as unknown as IdentifiedCard;
}

function cardResult(
  index: number,
  status: MultiScanCard['status'],
  candidates: IdentifiedCard[],
  extra: Partial<MultiScanCard> = {}
): MultiScanCard {
  return {
    index,
    id: `card-${index}`,
    cropDataUrl: `data:image/jpeg;base64,synthetic-crop-${index}`,
    candidates,
    selectedKey: candidates[0]?.key ?? null,
    autoKey: status === 'verified' ? candidates[0]?.key ?? null : null,
    status,
    box: { x: index * 100, y: 0, width: 100, height: 140 },
    warnings: [],
    conflicts: [],
    ...extra,
  } as unknown as MultiScanCard;
}

function item(index: number, card: MultiScanCard): BulkBatchItem {
  return { id: `scan:${index}`, index, card, state: 'pending' };
}

describe('Bulk Scan batch rules (synthetic results)', () => {
  it('1. one card in an image: a verified card is auto-addable and counted once', () => {
    const card = cardResult(0, 'verified', [candidate('base-4', 'Charizard', '4')]);
    const chosen = bulkAutoCandidate(card);
    expect(chosen?.name).toBe('Charizard');
    const counts = summarizeBulkBatch([{ ...item(0, card), state: 'added', entryId: 'e1' }]);
    expect(counts).toEqual({ detected: 1, identified: 1, added: 1, review: 0, dismissed: 0 });
  });

  it('2. two cards side by side: each card keeps its own crop and identity', () => {
    const left = cardResult(0, 'verified', [candidate('base-4', 'Charizard', '4')]);
    const right = cardResult(1, 'verified', [candidate('base-58', 'Pikachu', '58')]);
    expect(left.cropDataUrl).not.toBe(right.cropDataUrl);
    expect(bulkAutoCandidate(left)?.name).toBe('Charizard');
    expect(bulkAutoCandidate(right)?.name).toBe('Pikachu');
    const counts = summarizeBulkBatch([
      { ...item(0, left), state: 'added', entryId: 'e1' },
      { ...item(1, right), state: 'added', entryId: 'e2' },
    ]);
    expect(counts).toMatchObject({ detected: 2, identified: 2, added: 2, review: 0 });
  });

  it('3. four cards in a grid: four independent results, one uncertain card is not auto-added', () => {
    const cards = [
      cardResult(0, 'verified', [candidate('a', 'Bulbasaur', '44')]),
      cardResult(1, 'verified', [candidate('b', 'Charmander', '46')]),
      cardResult(2, 'uncertain', [candidate('c', 'Squirtle', '63', 'medium')]),
      cardResult(3, 'needs-review', [candidate('d', 'Pidgey', '57', 'medium')]),
    ];
    expect(cards.map((card) => card.index)).toEqual([0, 1, 2, 3]);
    expect(cards.map((card) => bulkAutoCandidate(card)?.name ?? null)).toEqual([
      'Bulbasaur',
      'Charmander',
      null,
      null,
    ]);
    expect(bulkCardDisposition('uncertain')).toBe('uncertain');
    expect(bulkCardDisposition('needs-review')).toBe('review');
    const counts = summarizeBulkBatch(cards.map((card, index) => item(index, card)));
    expect(counts).toEqual({ detected: 4, identified: 4, added: 0, review: 4, dismissed: 0 });
  });

  it('4. several cards close together: adding all verified handles each card once', () => {
    const items = [0, 1, 2].map((index) =>
      item(index, cardResult(index, 'verified', [candidate(`c-${index}`, `Card ${index}`, String(10 + index))]))
    );
    let sessionEntries = 0;
    const added = items.map((entry) => {
      const chosen = bulkAutoCandidate(entry.card);
      if (chosen) sessionEntries += 1;
      return chosen;
    });
    expect(added.every(Boolean)).toBe(true);
    expect(sessionEntries).toBe(3);
    expect(new Set(items.map((entry) => entry.card.cropDataUrl)).size).toBe(3);
  });

  it('5. cards with different rotations: disposition does not depend on card index or rotation', () => {
    const rotated = cardResult(0, 'verified', [candidate('base-4', 'Charizard', '4')], {
      rotation: 180,
      corners: [
        { x: 90, y: 140 },
        { x: 0, y: 140 },
        { x: 0, y: 0 },
        { x: 90, y: 0 },
      ],
    } as unknown as Partial<MultiScanCard>);
    expect(bulkAutoCandidate(rotated)?.key).toBe('base-4');
    expect(hashPhotoFingerprint({ dataUrl: 'rotated-photo-a', width: 300, height: 200 })).not.toBe(
      hashPhotoFingerprint({ dataUrl: 'rotated-photo-b', width: 300, height: 200 })
    );
  });

  it('6. partially overlapping cards: undecided separation stays in review, never silently dropped', () => {
    const split = cardResult(0, 'needs-review', [], {
      conflicts: ['This card may overlap a neighbour. Check the crop before adding.'],
    } as unknown as Partial<MultiScanCard>);
    expect(bulkAutoCandidate(split)).toBeNull();
    const counts = summarizeBulkBatch([item(0, split)]);
    expect(counts).toEqual({ detected: 1, identified: 0, added: 0, review: 1, dismissed: 0 });
    expect(bulkCardErrorText(split)).toContain('overlap');
  });

  it('7. poor lighting: low-confidence card goes to Needs Review and keeps its crop visible', () => {
    const dark = cardResult(0, 'uncertain', [candidate('base-4', 'Charizard', '4', 'low')]);
    expect(bulkAutoCandidate(dark)).toBeNull();
    expect(bulkSuggestedCandidate(dark)?.name).toBe('Charizard');
    expect(dark.cropDataUrl).toContain('synthetic-crop-0');
    const addedManual = summarizeBulkBatch([{ ...item(0, dark), state: 'added', entryId: 'e1', uncertain: true }]);
    expect(addedManual).toMatchObject({ detected: 1, added: 1, review: 0 });
  });

  it('8. image with a non-card object: no detected cards gives zero counts and no save action', () => {
    expect(summarizeBulkBatch([])).toEqual({ detected: 0, identified: 0, added: 0, review: 0, dismissed: 0 });
  });

  it('9. one identifiable card and one difficult card: one failed card does not cancel the other', () => {
    const good = cardResult(0, 'verified', [candidate('base-4', 'Charizard', '4')]);
    const difficult = cardResult(1, 'unidentified', [], {
      ocrError: 'OCR worker unavailable for this card',
    } as unknown as Partial<MultiScanCard>);
    const items = [
      { ...item(0, good), state: 'added' as const, entryId: 'e1' },
      item(1, difficult),
    ];
    const counts = summarizeBulkBatch(items);
    expect(counts).toEqual({ detected: 2, identified: 1, added: 1, review: 1, dismissed: 0 });
    expect(bulkAutoCandidate(difficult)).toBeNull();
    expect(bulkCardErrorText(difficult)).toContain('OCR worker unavailable');
  });

  it('10. same card appears twice physically: both are kept as separate items, repeated processing does not add it twice again', () => {
    const copyA = cardResult(0, 'verified', [candidate('base-4', 'Charizard', '4')]);
    const copyB = cardResult(1, 'verified', [candidate('base-4', 'Charizard', '4')]);
    const fingerprint = hashPhotoFingerprint({ dataUrl: 'photo-with-two-charizards', width: 800, height: 600 });
    const keyA = bulkAutoAddKey(fingerprint, copyA, 'base-4');
    const keyB = bulkAutoAddKey(fingerprint, copyB, 'base-4');
    expect(keyA).not.toBe(keyB);
    const items = [
      { ...item(0, copyA), state: 'added' as const, entryId: 'e1' },
      { ...item(1, copyB), state: 'added' as const, entryId: 'e2' },
    ];
    expect(summarizeBulkBatch(items)).toMatchObject({ detected: 2, added: 2 });
    // Reprocessing the same photo computes the same guard keys, so auto-add skips both.
    expect(bulkAutoAddKey(fingerprint, copyA, 'base-4')).toBe(keyA);
    expect(bulkAutoAddKey(fingerprint, copyB, 'base-4')).toBe(keyB);
    // A different photo of the same physical card has a different fingerprint.
    const nextPhoto = hashPhotoFingerprint({ dataUrl: 'next-photo-same-card', width: 800, height: 600 });
    expect(bulkAutoAddKey(nextPhoto, copyA, 'base-4')).not.toBe(keyA);
  });

  it('a name/number conflict blocks automatic verification even if one candidate is high confidence', () => {
    const conflict = cardResult(0, 'needs-review', [candidate('base-4', 'Charizard', '4')], {
      conflicts: ['Name and collector number disagree.'],
    } as unknown as Partial<MultiScanCard>);
    expect(bulkAutoCandidate(conflict)).toBeNull();
    expect(bulkCardDisposition(conflict.status)).toBe('review');
  });

  it('removing a false detection excludes it from counts without changing the other cards', () => {
    const cards = [
      cardResult(0, 'verified', [candidate('base-4', 'Charizard', '4')]),
      cardResult(1, 'unidentified', []),
    ];
    const counts = summarizeBulkBatch([
      { ...item(0, cards[0]), state: 'added', entryId: 'e1' },
      { ...item(1, cards[1]), state: 'dismissed' },
    ]);
    expect(counts).toEqual({ detected: 1, identified: 1, added: 1, review: 0, dismissed: 1 });
  });
});
