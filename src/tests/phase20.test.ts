import { describe, expect, it } from 'vitest';
import type { IdentifiedCard, MultiScanCard, MultiScanResult, VariantOption } from '@/types';
import type { PhotoJob, PhotoJobDecision } from '@/lib/photoQueue';
import {
  allVerifiedCards,
  autoSourceFingerprint,
  eligibleVerifiedCards,
  jobFullyVerified,
  jobNeedsReview,
} from '@/lib/photoCart';
import {
  addOrIncrementCartItem,
  buildAutoCartItemFromCollectionEntry,
  calculateCartLine,
  makeCartItem,
  summarizeCart,
  undoCartAdditions,
} from '@/lib/cart';
import { buildCollectionEntry } from '@/lib/collection';

function variantFor(price: number, id = 'holo-1'): VariantOption {
  return {
    id,
    finish: 'holo',
    finishLabel: 'Holo',
    detail: '',
    cardmarketProductId: 1234,
    guideLow: null,
    guideUpdated: null,
    guideTrend: price,
    cardmarketGuide: {
      productId: 1234,
      mappingStatus: 'verified',
      mappingReason: 'Exact product link.',
      priceColumn: 'regular',
      priceColumnReason: 'Regular column.',
      fields: null,
      trend: price,
      low: null,
      priceUpdatedAt: '2026-12-21T02:46:58+0100',
      source: 'cardmarket-official',
      note: '',
    },
  };
}

function makeCard(overrides: Partial<IdentifiedCard> = {}): IdentifiedCard {
  const base: IdentifiedCard = {
    key: 'en:base4-4',
    id: 'base4-4',
    name: 'Charizard',
    localId: '4',
    language: 'en',
    tcgdexLanguage: 'en',
    imageBase: 'https://assets.tcgdex.net/en/base/base4/4',
    setName: 'Base Set 2',
    setId: 'base4',
    setOfficial: 130,
    setTotal: 130,
    rarity: 'Rare',
    category: 'Pokemon',
    variants: [variantFor(100)],
    matchScore: 1,
    matchReasons: [],
    confidence: 'high',
  };
  return { ...base, ...overrides };
}

function scanCard(overrides: Partial<MultiScanCard> = {}): MultiScanCard {
  const candidate = makeCard();
  return {
    id: 'card-0',
    index: 0,
    corners: [],
    box: { x: 0, y: 0, width: 100, height: 140 },
    center: { x: 50, y: 70 },
    angleDeg: 0,
    widthPx: 100,
    heightPx: 140,
    areaFraction: 0.4,
    detectionScore: 1,
    detectionSource: 'foreground',
    cropDataUrl: 'data:image/jpeg;base64,abc',
    passLog: {} as MultiScanCard['passLog'],
    status: 'verified',
    reading: null,
    parse: null,
    candidates: [candidate],
    selectedKey: candidate.key,
    autoKey: candidate.key,
    confidence: 'high',
    warnings: [],
    conflicts: [],
    ocrError: null,
    finishHint: null,
    processingMs: 10,
    passTimingsMs: {},
    ...overrides,
  };
}

function makeJob(
  overrides: {
    id?: string;
    fingerprint?: string;
    card?: MultiScanCard;
    decision?: Partial<PhotoJobDecision>;
    status?: PhotoJob['status'];
  } = {}
): PhotoJob {
  const card = overrides.card ?? scanCard();
  const candidate = card.candidates[0] ?? makeCard();
  const decision: PhotoJobDecision = {
    cardIndex: card.index,
    status: 'added',
    candidateKey: card.selectedKey ?? candidate.key,
    candidateName: candidate.name,
    uncertain: false,
    condition: 'NM',
    reason: null,
    collectionEntryId: 'entry-1',
    ...overrides.decision,
  };
  const result: MultiScanResult = {
    id: `result-${overrides.id ?? 'job-1'}`,
    createdAt: '2026-12-23T10:00:00.000Z',
    photo: { dataUrl: 'data:image/jpeg;base64,photo', width: 400, height: 600 },
    overlayDataUrl: '',
    cards: [card],
    totalFound: 1,
    method: 'test',
    totalMs: 10,
    warnings: [],
    debug: [],
  };
  const id = overrides.id ?? 'job-1';
  return {
    id,
    captureOrder: 1,
    capturedAt: '2026-12-23T10:00:00.000Z',
    photo: result.photo,
    source: 'camera',
    fingerprint: overrides.fingerprint ?? `fingerprint-${id}`,
    status: overrides.status ?? 'needs-review',
    result,
    decisions: [decision],
    updatedAt: '2026-12-23T10:00:00.000Z',
  };
}

function entryFor(card: IdentifiedCard, fingerprint = 'fp-1', confidence: 'verified' | 'uncertain' = 'verified') {
  return buildCollectionEntry({
    photoJobId: 'job-1',
    cardIndex: 0,
    fingerprint,
    capturedAt: '2026-12-23T10:00:00.000Z',
    source: 'photo',
    confidence,
    card,
    variant: card.variants[0],
    condition: 'NM',
    imageDataUrl: 'data:image/jpeg;base64,abc',
  });
}

describe('Phase 20 continuous scan-to-Cart eligibility', () => {
  it('uses a stable fingerprint per photo, card index and printing', () => {
    const job = makeJob({ fingerprint: 'abc' });
    expect(autoSourceFingerprint(job, 0, 'en:base4-4')).toBe('abc:0:en:base4-4');
    expect(autoSourceFingerprint(job, 0, 'en:base4-4')).toBe(autoSourceFingerprint(job, 0, 'en:base4-4'));
    expect(autoSourceFingerprint(job, 0, 'ja:base1-4')).not.toBe('abc:0:en:base4-4');
  });

  it('accepts only confidently verified or user-confirmed cards for automatic Cart addition', () => {
    const verified = makeJob({ id: 'verified' });
    expect(eligibleVerifiedCards(verified)).toHaveLength(1);
    expect(jobNeedsReview(verified)).toBe(false);
    expect(jobFullyVerified(verified)).toBe(true);

    const confirmed = makeJob({
      id: 'confirmed',
      card: scanCard({ status: 'confirmed' }),
      decision: { confirmedByUser: true },
    });
    expect(eligibleVerifiedCards(confirmed)[0].confirmedByUser).toBe(true);
    expect(jobFullyVerified(confirmed)).toBe(true);

    const uncertain = makeJob({
      id: 'uncertain',
      card: scanCard({ status: 'uncertain', confidence: 'medium' }),
      decision: { status: 'identified', uncertain: true, candidateKey: 'en:base4-4' },
      status: 'identified',
    });
    expect(eligibleVerifiedCards(uncertain)).toHaveLength(0);
    expect(jobNeedsReview(uncertain)).toBe(true);
    expect(jobFullyVerified(uncertain)).toBe(false);

    const needsReview = makeJob({
      id: 'review',
      card: scanCard({ status: 'needs-review' }),
      decision: { status: 'needs-review', candidateKey: null },
      status: 'needs-review',
    });
    expect(eligibleVerifiedCards(needsReview)).toHaveLength(0);
    expect(jobNeedsReview(needsReview)).toBe(true);

    const back = makeJob({
      id: 'back',
      card: scanCard({ status: 'card-back', cardKind: 'back', selectedKey: null, candidates: [] }),
      decision: { candidateKey: null, candidateName: null },
    });
    expect(eligibleVerifiedCards(back)).toHaveLength(0);
    expect(jobNeedsReview(back)).toBe(true);
  });

  it('does not add a duplicate-result card again from the same photograph', () => {
    const duplicate = makeJob({ id: 'dup', decision: { duplicate: true } });
    expect(eligibleVerifiedCards(duplicate)).toHaveLength(0);
  });

  it('separates verified jobs from uncertain and needs-review jobs for Add all verified', () => {
    const verifiedA = makeJob({ id: 'a', fingerprint: 'fp-a' });
    const verifiedB = makeJob({ id: 'b', fingerprint: 'fp-b' });
    const uncertain = makeJob({
      id: 'u',
      fingerprint: 'fp-u',
      status: 'identified',
      card: scanCard({ status: 'uncertain' }),
      decision: { status: 'identified', uncertain: true },
    });
    const review = makeJob({
      id: 'r',
      fingerprint: 'fp-r',
      status: 'needs-review',
      card: scanCard({ status: 'needs-review' }),
      decision: { status: 'needs-review', candidateKey: null },
    });
    const eligible = allVerifiedCards([verifiedA, uncertain, verifiedB, review]);
    expect(eligible.map((item) => item.job.id)).toEqual(['a', 'b']);
    expect(eligible.every((item) => item.decision.status === 'added' && !item.decision.uncertain)).toBe(true);
    expect([verifiedA, verifiedB].every(jobFullyVerified)).toBe(true);
    expect(jobFullyVerified(uncertain)).toBe(false);
    expect(jobFullyVerified(review)).toBe(false);
  });

  it('auto-adds a verified card, increments quantity for a new photo, and blocks a retried photo', () => {
    const card = makeCard({ variants: [variantFor(4)] });
    const entryA = entryFor(card, 'fpA:0:en:base4-4');
    const entryB = entryFor(card, 'fpB:0:en:base4-4');
    const itemA = buildAutoCartItemFromCollectionEntry(entryA, 'job-a', entryA.fingerprint);
    const itemB = buildAutoCartItemFromCollectionEntry(entryB, 'job-b', entryB.fingerprint);
    expect(itemA).not.toBeNull();
    expect(itemB).not.toBeNull();

    const first = addOrIncrementCartItem([], itemA!);
    expect(first.status).toBe('added');
    expect(first.items[0].quantity).toBe(1);
    expect(calculateCartLine(first.items[0], 75).finalUnitEur).toBe(3);

    const second = addOrIncrementCartItem(first.items, itemB!);
    expect(second.status).toBe('incremented');
    expect(second.items).toHaveLength(1);
    expect(second.items[0].quantity).toBe(2);

    // The same photograph processed again is blocked, even though it has the same card identity.
    const retryA = buildAutoCartItemFromCollectionEntry(entryA, 'job-a', entryA.fingerprint);
    const blocked = addOrIncrementCartItem(second.items, retryA!);
    expect(blocked.status).toBe('duplicate-source');
    expect(blocked.items).toBe(second.items);
    expect(blocked.items[0].quantity).toBe(2);
  });

  it('never auto-adds an uncertain entry and can undo an automatic increment', () => {
    const uncertainEntry = entryFor(makeCard({ variants: [variantFor(100)] }), 'fp-u', 'uncertain');
    expect(uncertainEntry.price).toBeNull();
    expect(buildAutoCartItemFromCollectionEntry(uncertainEntry, 'job-u', 'fp-u')).toBeNull();

    const card = makeCard({ variants: [variantFor(4)] });
    const entryA = entryFor(card, 'fpA:0:en:base4-4');
    const entryB = entryFor(card, 'fpB:0:en:base4-4');
    const itemA = buildAutoCartItemFromCollectionEntry(entryA, 'job-a', entryA.fingerprint)!;
    const itemB = buildAutoCartItemFromCollectionEntry(entryB, 'job-b', entryB.fingerprint)!;
    const first = addOrIncrementCartItem([], itemA);
    const second = addOrIncrementCartItem(first.items, itemB);
    const undone = undoCartAdditions(second.items, [
      {
        cartItemId: second.cartItemId,
        action: 'incremented',
        previousQuantity: 1,
        sourceFingerprint: entryB.fingerprint,
      },
    ]);
    expect(undone[0].quantity).toBe(1);
    expect(undone[0].sourceFingerprints).toEqual([entryA.fingerprint]);
  });
});

describe('Phase 20 purchase percentage examples', () => {
  it.each([
    [100, 80, 80],
    [4, 75, 3],
    [20, 90, 18],
    [10, 100, 10],
    [10, 50, 5],
    [85, 65, 55.25],
    [120, 95, 114],
  ])('market value €%s at %s%% pays €%s', (market, pct, expected) => {
    const item = makeCartItem({
      card: makeCard({ variants: [variantFor(market)] }),
      variant: makeCard({ variants: [variantFor(market)] }).variants[0],
      confidence: 'verified',
      condition: 'NM',
      source: 'photo',
    });
    const summary = summarizeCart([item], pct);
    expect(summary.marketValueEur).toBe(market);
    expect(summary.totalToPayEur).toBe(expected);
    expect(summary.differenceEur).toBeCloseTo(expected - market, 2);
  });

  it('recalculates immediately when quantity, override or removal changes', () => {
    const card = makeCard({ variants: [variantFor(4)] });
    const make = (quantity: number, override: number | null = null) =>
      makeCartItem(
        {
          card,
          variant: card.variants[0],
          confidence: 'verified',
          condition: 'NM',
          source: 'photo',
        },
        { quantity, percentageOverride: override }
      );
    const single = make(1);
    expect(summarizeCart([single], 75).totalToPayEur).toBe(3);
    expect(summarizeCart([make(3)], 75).totalToPayEur).toBe(9);
    const family = addOrIncrementCartItem([single], make(1)).items;
    expect(summarizeCart(family, 75).totalToPayEur).toBe(6);
    expect(summarizeCart(family, 75).totalQuantity).toBe(2);
    expect(summarizeCart([make(1, 50)], 75).totalToPayEur).toBe(2);
    expect(summarizeCart([], 75).cardCount).toBe(0);
  });
});
