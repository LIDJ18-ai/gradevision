import { describe, expect, it } from 'vitest';
import type { CardmarketListing, IdentifiedCard, VariantOption } from '@/types';
import {
  FAIR_DUPLICATE_WINDOW_MS,
  applyFairPrice,
  appendFairEntryToBulkSession,
  buildFairEntry,
  clearFairReviews,
  confirmFairReview,
  deleteFairReview,
  correctFairEntryCard,
  decideFairCardAddition,
  emptyFairDuplicateState,
  fairEntryValueEur,
  fairSessionScannedCount,
  fairSessionSummary,
  finishFairSession,
  isFairDuplicate,
  loadFairSession,
  makeFairSession,
  markFairAccepted,
  observeFairFrame,
  pendingFairReviews,
  queueFairReview,
  removeFairEntry,
  restoreFairReviews,
  saveFairSession,
  setFairBuyingPercentage,
  setFairEntryCondition,
  setFairEntryVariant,
  syncFairBulkSession,
  updateFairSessionSettings,
  type FairScanSession,
} from '@/lib/fairScan';
import { makeListingsResult, queryForListing } from '@/lib/listings';
import {
  CardmarketPriceGuideProvider,
  guideReferenceForQuote,
  type ResolvedCardPrice,
} from '@/lib/priceProviders';

function guideVariant(overrides: Partial<VariantOption> = {}): VariantOption {
  return {
    id: 'normal',
    finish: 'normal',
    finishLabel: 'Normal',
    detail: '',
    cardmarketProductId: 101,
    guideLow: 80,
    guideUpdated: '2026-12-20T00:00:00.000Z',
    cardmarketGuide: {
      productId: 101,
      mappingStatus: 'verified',
      mappingReason: 'test',
      priceColumn: 'regular',
      priceColumnReason: 'test',
      fields: { trend: 100, low: 80, avg: 90, avg1: null, avg7: null, avg30: null },
      trend: 100,
      low: 80,
      priceUpdatedAt: '2026-12-20T00:00:00.000Z',
      source: 'cardmarket-official',
      note: '',
    },
    ...overrides,
  };
}

function baseCard(overrides: Partial<IdentifiedCard> = {}): IdentifiedCard {
  return {
    key: 'en:base1-4',
    id: 'base1-4',
    name: 'Charizard',
    localId: '4',
    language: 'en',
    tcgdexLanguage: 'en',
    imageBase: 'https://assets.tcgdex.net/en/base/base1/4',
    setName: 'Base Set',
    setId: 'base1',
    setOfficial: 102,
    setTotal: 102,
    rarity: 'Rare Holo',
    category: 'Pokemon',
    variants: [guideVariant()],
    matchScore: 0.95,
    matchReasons: [],
    confidence: 'high',
    matchNameScore: 0.98,
    matchNumberScore: 1,
    matchTotalMatched: true,
    ...overrides,
  };
}

function unenrichedCard(overrides: Partial<IdentifiedCard> = {}): IdentifiedCard {
  const variant: VariantOption = {
    id: 'normal',
    finish: 'normal',
    finishLabel: 'Normal',
    detail: '',
    cardmarketProductId: 101,
    guideLow: null,
    guideUpdated: null,
  };
  return baseCard({ variants: [variant], confidence: 'high', ...overrides });
}

function listing(overrides: Partial<CardmarketListing> = {}): CardmarketListing {
  return {
    id: 'listing-1',
    productId: 101,
    language: 'en',
    finish: 'normal',
    condition: 'NM',
    priceEur: 22,
    currency: 'EUR',
    quantity: 1,
    available: true,
    sellerName: 'Seller',
    sellerCountry: 'DE',
    listingUrl: null,
    ...overrides,
  };
}

function resolvedPrice(
  card: IdentifiedCard,
  variant: VariantOption,
  condition: 'NM' | 'EX' | 'GD' | 'LP' | 'MP' | 'PO',
  rows: CardmarketListing[] = [],
  status?: 'not-configured' | 'no-listings' | 'error' | 'unavailable'
): ResolvedCardPrice {
  const query = queryForListing(card, variant, condition);
  const guide = new CardmarketPriceGuideProvider().getGuide(variant, card.language, condition);
  return {
    guide,
    reference: guideReferenceForQuote(guide, variant, card.language, condition),
    listings: makeListingsResult(rows, query, { status }),
  };
}

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
    dump: () => Object.fromEntries(data),
  };
}

function entryFor(session: FairScanSession, card = baseCard(), condition = session.condition) {
  return buildFairEntry({
    card,
    scanId: 'scan-1',
    imageDataUrl: 'data:image/jpeg;base64,abc',
    condition,
  });
}

describe('Continuous scanner duplicate detection', () => {
  it('blocks the same card while it stays in front of the camera', () => {
    let state = emptyFairDuplicateState();
    state = markFairAccepted(state, 'en:base1-4', 0);
    // Next frames keep showing the same physical card.
    state = observeFairFrame(state, 'en:base1-4');
    expect(isFairDuplicate(state, 'en:base1-4', 1000)).toBe(true);
    expect(isFairDuplicate(state, 'en:base1-4', 60_000)).toBe(true);
  });

  it('allows a different card immediately', () => {
    let state = emptyFairDuplicateState();
    state = markFairAccepted(state, 'en:base1-4', 0);
    state = observeFairFrame(state, 'en:base2-4');
    expect(isFairDuplicate(state, 'en:base2-4', 500)).toBe(false);
  });

  it('allows two identical copies after the short window when the first card leaves', () => {
    let state = emptyFairDuplicateState();
    state = markFairAccepted(state, 'en:base1-4', 0);
    // The first card leaves the view: a frame with no card resets presence.
    state = observeFairFrame(state, null);
    // Too soon: this is treated as the same physical card shifting in the hand.
    expect(isFairDuplicate(state, 'en:base1-4', FAIR_DUPLICATE_WINDOW_MS - 1)).toBe(true);
    // After the short window the second copy is accepted.
    expect(isFairDuplicate(state, 'en:base1-4', FAIR_DUPLICATE_WINDOW_MS + 1)).toBe(false);
  });

  it('does not permanently block a card that was scanned long ago', () => {
    let state = emptyFairDuplicateState();
    state = markFairAccepted(state, 'en:base1-4', 1000);
    state = observeFairFrame(state, null);
    expect(isFairDuplicate(state, 'en:base1-4', 1000 + FAIR_DUPLICATE_WINDOW_MS * 10)).toBe(false);
  });
});

describe('Camera and manual upload duplicate rules', () => {
  it('camera still blocks the same card while it stays in view', () => {
    let state = emptyFairDuplicateState();
    const first = decideFairCardAddition('camera', state, 'en:base1-4', 0);
    expect(first.blocked).toBe(false);
    state = first.state;
    // A later camera frame shows the same physical card in the same place.
    const again = decideFairCardAddition('camera', state, 'en:base1-4', 1000);
    expect(again.blocked).toBe(true);
    expect(again.state.presentKey).toBe('en:base1-4');
    expect(again.state.acceptedKey).toBe('en:base1-4');
  });

  it('camera accepts a different card immediately', () => {
    let state = decideFairCardAddition('camera', emptyFairDuplicateState(), 'en:base1-4', 0).state;
    const next = decideFairCardAddition('camera', state, 'en:base2-4', 500);
    expect(next.blocked).toBe(false);
    state = next.state;
    expect(state.acceptedKey).toBe('en:base2-4');
  });

  it('manual upload of the same card is never blocked', () => {
    const cameraState = decideFairCardAddition('camera', emptyFairDuplicateState(), 'en:base1-4', 0).state;
    expect(decideFairCardAddition('camera', cameraState, 'en:base1-4', 100).blocked).toBe(true);
    expect(decideFairCardAddition('upload', cameraState, 'en:base1-4', 100).blocked).toBe(false);
    expect(decideFairCardAddition('upload', cameraState, 'en:base1-4', 100).state).toBe(cameraState);
  });

  it('repeated manual uploads work and do not weaken camera duplicate protection', () => {
    let state = decideFairCardAddition('camera', emptyFairDuplicateState(), 'en:base1-4', 0).state;
    for (let i = 0; i < 3; i++) {
      const upload = decideFairCardAddition('upload', state, 'en:base1-4', 100 + i * 50);
      expect(upload.blocked).toBe(false);
      expect(upload.state).toBe(state);
      state = upload.state;
    }
    // The same card is still blocked for the live camera.
    expect(decideFairCardAddition('camera', state, 'en:base1-4', 300).blocked).toBe(true);
  });

  it('manual upload of an uncertain card can be queued repeatedly', () => {
    let state = decideFairCardAddition('camera', emptyFairDuplicateState(), 'review:en:base1-4', 0).state;
    let session = makeFairSession('NM', '80');
    for (let i = 0; i < 2; i++) {
      const decision = decideFairCardAddition('upload', state, 'review:en:base1-4', 100 + i * 50);
      expect(decision.blocked).toBe(false);
      state = decision.state;
      session = queueFairReview(session, {
        scanId: `upload-${i}`,
        imageDataUrl: 'data:image/jpeg;base64,same',
        candidates: [baseCard({ confidence: 'medium' })],
        reason: 'Collector number was not confirmed.',
      }).session;
    }
    expect(pendingFairReviews(session)).toHaveLength(2);
    // Camera still blocks the same uncertain card while it remains in view.
    expect(decideFairCardAddition('camera', state, 'review:en:base1-4', 200).blocked).toBe(true);
  });
});

describe('Review queue and per-card edits', () => {
  it('adds an uncertain card to a separate review queue without changing added cards', () => {
    const session = makeFairSession('NM', '80');
    const first = entryFor(session, baseCard());
    const withEntry: FairScanSession = { ...session, entries: [first] };
    const { session: next, review } = queueFairReview(withEntry, {
      scanId: 'scan-2',
      imageDataUrl: 'data:image/jpeg;base64,review',
      candidates: [baseCard({ id: 'base1-5', key: 'en:base1-5', name: 'Blastoise', confidence: 'medium' })],
      reason: 'Collector number did not match strongly.',
    });
    expect(next.entries).toHaveLength(1);
    expect(next.entries[0]).toEqual(first);
    expect(pendingFairReviews(next)).toHaveLength(1);
    expect(review.reason).toMatch(/Collector number/);
    expect(fairSessionScannedCount(next)).toBe(2);
  });

  it('confirms one review card without touching other entries or reviews', () => {
    const session = makeFairSession('NM', '80');
    const added = entryFor(session, baseCard());
    const queued = queueFairReview({ ...session, entries: [added] }, {
      scanId: 'scan-2',
      imageDataUrl: 'data:image/jpeg;base64,review-1',
      candidates: [baseCard({ id: 'base1-5', key: 'en:base1-5', name: 'Blastoise', confidence: 'medium' })],
      reason: 'Number uncertain.',
    });
    const queued2 = queueFairReview(queued.session, {
      scanId: 'scan-3',
      imageDataUrl: 'data:image/jpeg;base64,review-2',
      candidates: [baseCard()],
      reason: 'Another uncertain card.',
    });
    const chosen = queued2.session.reviews[0].candidates[0];
    const { session: confirmed, entry } = confirmFairReview(queued2.session, queued2.review.id, chosen);
    expect(entry?.card.id).toBe('base1-5');
    expect(confirmed.entries).toHaveLength(2);
    expect(confirmed.entries[0]).toEqual(added);
    expect(pendingFairReviews(confirmed)).toHaveLength(1);
    expect(pendingFairReviews(confirmed)[0].id).toBe(queued.review.id);
    expect(confirmed.reviews.find((item) => item.id === queued2.review.id)?.status).toBe('resolved');
    // Confirming the same review again does nothing.
    const again = confirmFairReview(confirmed, queued2.review.id, chosen);
    expect(again.session).toBe(confirmed);
    expect(again.entry).toBeNull();
  });

  it('changes condition on one card only and never changes another card or the guide amount', () => {
    const session = makeFairSession('NM', '80');
    const first = entryFor(session, baseCard());
    const second = entryFor(session, baseCard({ id: 'base1-5', key: 'en:base1-5', name: 'Blastoise' }));
    const withEntries = { ...session, entries: [first, second] };
    const changed = setFairEntryCondition(withEntries, first.id, 'LP');
    expect(changed.entries[0].condition).toBe('LP');
    expect(changed.entries[1].condition).toBe('NM');
    expect(changed.entries[0].reference?.amountEur).toBe(100);
    expect(changed.entries[1]).toEqual(second);
    // Only the changed card waits for a fresh listing; the other card keeps its state.
    expect(changed.entries[0].listingStatus).toBe('pending');
  });

  it('updates the actual listing price for the new condition without touching other cards', () => {
    const session = makeFairSession('NM', '80');
    const first = entryFor(session, baseCard());
    const second = entryFor(session, baseCard({ id: 'base1-5', key: 'en:base1-5', name: 'Blastoise' }));
    const rows = [
      listing({ id: 'nm', condition: 'NM', priceEur: 22 }),
      listing({ id: 'lp', condition: 'LP', priceEur: 14 }),
    ];
    let next: FairScanSession = { ...session, entries: [first, second] };
    next = applyFairPrice(next, first.id, 'scan-1', baseCard(), resolvedPrice(baseCard(), guideVariant(), 'NM', rows));
    expect(next.entries[0].listingStatus).toBe('ready');
    expect(next.entries[0].listing?.priceEur).toBe(22);
    expect(fairEntryValueEur(next.entries[0])).toBe(22);
    next = setFairEntryCondition(next, first.id, 'LP', resolvedPrice(baseCard(), guideVariant(), 'LP', rows));
    expect(next.entries[0].condition).toBe('LP');
    expect(next.entries[0].listing?.priceEur).toBe(14);
    expect(fairEntryValueEur(next.entries[0])).toBe(14);
    expect(next.entries[1]).toEqual(second);
  });

  it('changes finish on one card only and uses the reverse listing for that card', () => {
    const reverseVariant = guideVariant({ id: 'reverse', finish: 'reverse', finishLabel: 'Reverse Holo' });
    const card = baseCard({ variants: [guideVariant(), reverseVariant] });
    const session = makeFairSession('NM', '80');
    const first = entryFor(session, card);
    const second = entryFor(session, card);
    const rows = [
      listing({ id: 'normal', finish: 'normal', priceEur: 22 }),
      listing({ id: 'reverse', finish: 'reverse', priceEur: 27 }),
    ];
    let next: FairScanSession = { ...session, entries: [first, second] };
    next = applyFairPrice(next, first.id, 'scan-1', card, resolvedPrice(card, guideVariant(), 'NM', rows));
    expect(next.entries[0].listing?.priceEur).toBe(22);
    const pendingVariant = setFairEntryVariant(next, first.id, 'reverse');
    expect(pendingVariant.entries[0].variant.finish).toBe('reverse');
    expect(pendingVariant.entries[1].variant.finish).toBe('normal');
    next = setFairEntryVariant(pendingVariant, first.id, 'reverse', resolvedPrice(card, reverseVariant, 'NM', rows));
    expect(next.entries[0].listing?.priceEur).toBe(27);
    expect(fairEntryValueEur(next.entries[0])).toBe(27);
    expect(next.entries[1].variant.finish).toBe('normal');
    expect(next.entries[1]).toEqual(second);
  });

  it('corrects a wrong card on one entry, keeps its condition and resets only its price', () => {
    const session = makeFairSession('GD', '80');
    const first = entryFor(session, baseCard(), 'LP');
    const second = entryFor(session, baseCard({ id: 'base1-5', key: 'en:base1-5', name: 'Blastoise' }), 'NM');
    const corrected = correctFairEntryCard(
      { ...session, entries: [first, second] },
      first.id,
      baseCard({ id: 'sv03-125', key: 'en:sv03-125', name: 'Sylveon ex' })
    );
    expect(corrected.entry?.card.name).toBe('Sylveon ex');
    expect(corrected.entry?.condition).toBe('LP');
    expect(corrected.session.entries[0].listingStatus).toBe('pending');
    expect(corrected.session.entries[1]).toEqual(second);
  });
});

describe('Buying percentage and final summary', () => {
  it('does not store a per-card buying price and only changes session defaults for new cards', () => {
    const session = makeFairSession('NM', '80');
    const entry = entryFor(session);
    expect(entry.reference?.amountEur).toBe(100);
    expect('buyingPriceEur' in entry).toBe(false);
    const changed = updateFairSessionSettings({ ...session, entries: [entry] }, 'LP', '70');
    expect(changed.condition).toBe('LP');
    expect(changed.percentageInput).toBe('70');
    // Existing entries keep their own condition; percentage is not applied per card.
    expect(changed.entries[0].condition).toBe('NM');
    expect(changed.entries[0].reference?.amountEur).toBe(100);
  });

  it('applies 80% once to the total reference value: 12 + 8 + 30 = 50 -> 40', () => {
    const session = makeFairSession('NM', '80');
    const make = (price: number) => {
      const variant = guideVariant({
        cardmarketGuide: {
          ...guideVariant().cardmarketGuide!,
          trend: price,
          low: price,
          fields: { trend: price, low: price, avg: price, avg1: null, avg7: null, avg30: null },
        },
      });
      return entryFor(session, baseCard({ variants: [variant] }));
    };
    const withCards = { ...session, entries: [make(12), make(8), make(30)] };
    const summary = fairSessionSummary(withCards, '80');
    expect(summary.cardCount).toBe(3);
    expect(summary.totalReferenceEur).toBe(50);
    expect(summary.totalBuyingEur).toBe(40);
    expect(fairSessionSummary(withCards, '75').totalBuyingEur).toBe(37.5);
    expect(fairSessionSummary(withCards, '70').totalBuyingEur).toBe(35);
    expect(fairSessionSummary(withCards, '90').totalBuyingEur).toBe(45);
    const updated = setFairBuyingPercentage(withCards, '75');
    expect(updated.percentageInput).toBe('75');
    expect(updated.entries).toEqual(withCards.entries);
  });

  it('uses actual Lowest Listing values when verified and keeps unpriced cards out of totals', () => {
    const session = makeFairSession('NM', '80');
    const priced = entryFor(session, baseCard());
    const unpriced = entryFor(session, unenrichedCard({ id: 'base1-9', key: 'en:base1-9', name: 'Blastoise' }));
    let withEntries: FairScanSession = { ...session, entries: [priced, unpriced] };
    withEntries = applyFairPrice(
      withEntries,
      priced.id,
      'scan-1',
      baseCard(),
      resolvedPrice(baseCard(), guideVariant(), 'NM', [listing({ priceEur: 22 })])
    );
    const summary = fairSessionSummary(withEntries, '80');
    expect(summary.cardCount).toBe(2);
    expect(summary.pricedCards).toBe(1);
    expect(summary.unpricedCards).toBe(1);
    expect(summary.totalReferenceEur).toBe(22);
    expect(summary.totalBuyingEur).toBe(17.6);
    expect(fairSessionSummary(withEntries, 'not-a-percent').totalBuyingEur).toBeNull();
  });

  it('falls back to the Price Guide without calling it Lowest Listing', () => {
    const session = makeFairSession('NM', '80');
    const pending = entryFor(session, unenrichedCard());
    expect(pending.priceStatus).toBe('pending');
    expect(pending.listing).toBeNull();
    const withEntry = { ...session, entries: [pending] };
    const resolved = resolvedPrice(baseCard(), guideVariant(), 'NM', [], 'not-configured');
    const priced = applyFairPrice(withEntry, pending.id, 'scan-1', baseCard(), resolved);
    expect(priced.entries[0].priceStatus).toBe('ready');
    expect(priced.entries[0].listingStatus).toBe('not-configured');
    expect(priced.entries[0].listing).toBeNull();
    expect(priced.entries[0].reference?.kind).toBe('guide');
    expect(priced.entries[0].reference?.title).toBe('Cardmarket Price Guide trend');
    expect(priced.entries[0].guideQuote?.lowEur).toBe(80);
    expect(fairEntryValueEur(priced.entries[0])).toBe(100);
  });

  it('shows no-listings for a missing English listing and never falls back to another language', () => {
    const session = makeFairSession('NM', '80');
    const pending = entryFor(session, unenrichedCard());
    const withEntry = { ...session, entries: [pending] };
    const rows = [listing({ id: 'it', language: 'it', priceEur: 16 })];
    const priced = applyFairPrice(withEntry, pending.id, 'scan-1', baseCard(), resolvedPrice(baseCard(), guideVariant(), 'NM', rows));
    expect(priced.entries[0].listingStatus).toBe('no-listings');
    expect(priced.entries[0].listing).toBeNull();
    expect(priced.entries[0].listingsNote).toContain('No English listings found');
  });
});

describe('Background pricing and stale results', () => {
  it('adds a card first with a pending price and merges the late result', () => {
    const session = makeFairSession('NM', '80');
    const pending = entryFor(session, unenrichedCard());
    const withEntry = { ...session, entries: [pending] };
    const priced = applyFairPrice(withEntry, pending.id, 'scan-1', baseCard());
    expect(priced.entries[0].priceStatus).toBe('ready');
    expect(priced.entries[0].reference?.amountEur).toBe(100);
  });

  it('ignores a late price from an older capture', () => {
    const session = makeFairSession('NM', '80');
    const pending = entryFor(session, unenrichedCard());
    const withEntry = { ...session, entries: [pending] };
    const stale = applyFairPrice(withEntry, pending.id, 'scan-0', baseCard());
    expect(stale).toBe(withEntry);
    const updated = applyFairPrice(withEntry, pending.id, 'scan-1', baseCard());
    expect(updated).not.toBe(withEntry);
  });

  it('rejects a listing response that belongs to a different condition or finish', () => {
    const session = makeFairSession('NM', '80');
    const pending = entryFor(session, unenrichedCard());
    const withEntry = { ...session, entries: [pending] };
    const staleRows = [listing({ id: 'lp', condition: 'LP', priceEur: 12 })];
    const stale = applyFairPrice(withEntry, pending.id, 'scan-1', baseCard(), resolvedPrice(baseCard(), guideVariant(), 'LP', staleRows));
    expect(stale).toBe(withEntry);
  });

  it('marks the price unavailable when no verified Cardmarket mapping exists', () => {
    const session = makeFairSession('NM', '80');
    const pending = entryFor(session, unenrichedCard());
    const withEntry = { ...session, entries: [pending] };
    const unavailableCard = baseCard({
      variants: [{ id: 'normal', finish: 'normal', finishLabel: 'Normal', detail: '', guideLow: null, guideUpdated: null }],
    });
    const noListings = resolvedPrice(unavailableCard, unavailableCard.variants[0], 'NM', [], 'not-configured');
    const updated = applyFairPrice(withEntry, pending.id, 'scan-1', unavailableCard, noListings);
    expect(updated.entries[0].priceStatus).toBe('unavailable');
    expect(updated.entries[0].listing).toBeNull();
    expect(fairEntryValueEur(updated.entries[0])).toBeNull();
  });
});

describe('Local recovery, old data and finish', () => {
  it('recovers the session after refresh with per-card conditions, review queue and summary percentage', () => {
    const storage = memoryStorage();
    const session = makeFairSession('NM', '75');
    const entry = entryFor(session, baseCard(), 'GD');
    const withReview = queueFairReview(
      { ...session, entries: [entry] },
      {
        scanId: 'scan-2',
        imageDataUrl: 'data:image/jpeg;base64,review',
        candidates: [baseCard({ confidence: 'medium' })],
        reason: 'Confidence is medium.',
      }
    ).session;
    expect(saveFairSession(withReview, storage)).toBe('saved');
    const loaded = loadFairSession(storage);
    expect(loaded).not.toBeNull();
    expect(loaded?.id).toBe(withReview.id);
    expect(loaded?.condition).toBe('NM');
    expect(loaded?.percentageInput).toBe('75');
    expect(loaded?.entries).toHaveLength(1);
    expect(loaded?.entries[0].condition).toBe('GD');
    expect(loaded?.reviews).toHaveLength(1);
    expect(loaded?.reviews[0].reason).toBe('Confidence is medium.');
  });

  it('loads an old saved Fair Mode session without losing its card condition or extra old fields', () => {
    const oldSession = {
      id: 'saved-old',
      condition: 'GD',
      percentageInput: '75',
      entries: [
        {
          id: 'old-entry',
          scanId: 'scan-old',
          card: baseCard(),
          variant: guideVariant(),
          condition: 'LP',
          percentage: 75,
          reference: { kind: 'guide', amountEur: 100, isExact: false, title: 'Cardmarket Price Guide trend', source: 'old', updatedAt: null, availability: '', caveat: '' },
          buyingPriceEur: 75,
          priceStatus: 'ready',
        },
      ],
      reviews: [],
    };
    const loaded = loadFairSession(memoryStorage({ 'pokescan:fair-session:v1': JSON.stringify(oldSession) }));
    expect(loaded?.entries).toHaveLength(1);
    expect(loaded?.entries[0].condition).toBe('LP');
    expect(loaded?.entries[0].reference?.amountEur).toBe(100);
    expect(loaded?.entries[0].listingStatus).toBe('unavailable');
    expect(loaded?.percentageInput).toBe('75');
  });

  it('sanitises invalid stored values instead of trusting them', () => {
    const storage = memoryStorage({
      'pokescan:fair-session:v1': JSON.stringify({
        id: 'saved-1',
        condition: 'BROKEN',
        percentageInput: 'not-a-percent',
        entries: [{ nope: true }],
        reviews: [{ nope: true }],
      }),
    });
    const loaded = loadFairSession(storage);
    expect(loaded?.condition).toBe('NM');
    expect(loaded?.percentageInput).toBe('80');
    expect(loaded?.entries).toHaveLength(0);
    expect(loaded?.reviews).toHaveLength(0);
    expect(loaded?.paused).toBe(true);
  });

  it('keeps card data when localStorage quota forces compact images', () => {
    const data = new Map<string, string>();
    let rejectNextFullSave = true;
    const storage = {
      getItem: (key: string) => data.get(key) ?? null,
      removeItem: (key: string) => {
        data.delete(key);
      },
      setItem: (key: string, value: string) => {
        if (rejectNextFullSave) {
          rejectNextFullSave = false;
          throw new Error('QuotaExceededError');
        }
        data.set(key, value);
      },
    };
    const session = makeFairSession('NM', '80');
    const big = 'data:image/jpeg;base64,' + 'x'.repeat(2000);
    for (let index = 0; index < 8; index++) {
      session.entries.push(
        buildFairEntry({
          card: baseCard(),
          scanId: `scan-${index}`,
          imageDataUrl: big,
          condition: 'NM',
        })
      );
    }
    expect(saveFairSession(session, storage)).toBe('compact');
    const loaded = loadFairSession(storage);
    expect(loaded?.entries).toHaveLength(8);
    expect(loaded?.entries[0].card.name).toBe('Charizard');
    expect(loaded?.entries[0].imageDataUrl).toBe('');
    expect(loaded?.entries[7].imageDataUrl).toBe(big);
  });

  it('finish saves each card condition to Bulk Scan and review later appends once', () => {
    const session = makeFairSession('NM', '80');
    const normalCard = baseCard();
    const reverseVariant = guideVariant({ id: 'reverse', finish: 'reverse', finishLabel: 'Reverse Holo' });
    const holoCard = baseCard({ id: 'base1-5', key: 'en:base1-5', name: 'Blastoise', variants: [guideVariant(), reverseVariant] });
    const entry = entryFor(session, normalCard, 'LP');
    const queued = queueFairReview({ ...session, entries: [entry] }, {
      scanId: 'scan-7',
      imageDataUrl: 'data:image/jpeg;base64,later',
      candidates: [holoCard],
      reason: 'Needs a human check.',
    });
    const { session: finished, bulkSession } = finishFairSession(queued.session);
    expect(finished.finishedAt).not.toBeNull();
    expect(finished.paused).toBe(true);
    expect(bulkSession?.paused).toBe(true);
    expect(bulkSession?.entries).toHaveLength(1);
    expect(bulkSession?.entries[0].condition).toBe('LP');
    expect(bulkSession?.percentageInput).toBe('80');
    expect(finished.bulkSessionId).toBe(bulkSession?.id);

    const confirmed = confirmFairReview(finished, queued.review.id, queued.review.candidates[0], { finishHint: 'reverse' });
    expect(confirmed.entry).not.toBeNull();
    const updatedBulk = appendFairEntryToBulkSession(bulkSession, confirmed.session, confirmed.entry!);
    expect(updatedBulk.id).toBe(bulkSession?.id);
    expect(updatedBulk.entries).toHaveLength(2);
    expect(updatedBulk.entries[0].card.name).toBe('Charizard');
    expect(updatedBulk.entries[0].condition).toBe('LP');
    expect(updatedBulk.entries[1].card.name).toBe('Blastoise');
    expect(updatedBulk.entries[1].variant.finish).toBe('reverse');

    // A late percentage change syncs the linked Bulk session without touching per-card data.
    const synced = syncFairBulkSession(updatedBulk, { ...confirmed.session, percentageInput: '75' });
    expect(synced.id).toBe(updatedBulk.id);
    expect(synced.percentageInput).toBe('75');
    expect(synced.entries[0].condition).toBe('LP');
    expect(synced.entries[1].variant.finish).toBe('reverse');
  });
});

describe('Needs review direct actions, Clear All and Undo', () => {
  function sessionWithReviewItems(): FairScanSession {
    const session = makeFairSession('NM', '80');
    const added = entryFor(session, baseCard());
    let next: FairScanSession = { ...session, entries: [added] };
    next = queueFairReview(next, {
      scanId: 'scan-2',
      imageDataUrl: 'data:image/jpeg;base64,review-1',
      candidates: [baseCard({ id: 'base1-5', key: 'en:base1-5', name: 'Blastoise', confidence: 'medium' })],
      reason: 'Number uncertain.',
    }).session;
    next = queueFairReview(next, {
      scanId: 'scan-3',
      imageDataUrl: 'data:image/jpeg;base64,review-2',
      candidates: [baseCard()],
      reason: 'Another uncertain card.',
    }).session;
    return next;
  }

  it('deletes one review card immediately and leaves added cards and other reviews alone', () => {
    const session = sessionWithReviewItems();
    const [first] = pendingFairReviews(session);
    const next = deleteFairReview(session, first.id);
    expect(pendingFairReviews(next)).toHaveLength(1);
    expect(next.reviews.some((item) => item.id === first.id)).toBe(false);
    expect(next.entries).toEqual(session.entries);
    // Deleting a missing card is a no-op.
    expect(deleteFairReview(next, first.id)).toBe(next);
  });

  it('clears all waiting review cards and Undo restores them in order', () => {
    const session = sessionWithReviewItems();
    const before = pendingFairReviews(session).map((item) => item.id);
    const { session: cleared, removed } = clearFairReviews(session);
    expect(removed.map((item) => item.id)).toEqual(before);
    expect(pendingFairReviews(cleared)).toHaveLength(0);
    expect(cleared.entries).toEqual(session.entries);
    const restored = restoreFairReviews(cleared, removed);
    expect(pendingFairReviews(restored).map((item) => item.id)).toEqual(before);
    expect(restored.entries).toEqual(session.entries);
    expect(clearFairReviews(cleared).removed).toHaveLength(0);
  });

  it('removes one added card and keeps the rest of the session', () => {
    const session = sessionWithReviewItems();
    const entryId = session.entries[0].id;
    const next = removeFairEntry(session, entryId);
    expect(next.entries).toHaveLength(0);
    expect(next.reviews).toEqual(session.reviews);
    expect(removeFairEntry(next, entryId)).toBe(next);
  });

  it('marks an automatically added medium-confidence card as uncertain and keeps the flag after reload', () => {
    const session = makeFairSession('NM', '80');
    const entry = buildFairEntry({
      card: baseCard(),
      scanId: 'scan-1',
      imageDataUrl: 'data:image/jpeg;base64,card',
      condition: 'NM',
      uncertain: true,
    });
    expect(entry.uncertain).toBe(true);
    const withEntry = { ...session, entries: [entry] };
    expect(loadFairSession({
      getItem: () => JSON.stringify(withEntry),
      setItem: () => {},
      removeItem: () => {},
    })?.entries[0].uncertain).toBe(true);
  });
});
