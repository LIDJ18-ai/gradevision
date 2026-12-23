import { describe, expect, it } from 'vitest';
import type { IdentifiedCard, VariantOption } from '@/types';
import type { CartDraft, CartItem } from '@/lib/cart';
import {
  buildAutoCartItemFromCollectionEntry,
  buildCartItemFromCollectionEntry,
  calculateCartLine,
  convertCartToSek,
  correctCartItemCard,
  makeCartItem,
  priceSnapshotForFinish,
  sanitizeCartItem,
  setCartItemCondition,
  setCartItemRarity,
  setCartItemVariant,
  summarizeCart,
} from '@/lib/cart';
import { buildCollectionEntry } from '@/lib/collection';
import {
  defaultRarityLabel,
  finishChoiceForCard,
  finishDisplayLabel,
  finishOptionsForCard,
  matchingVariantForCorrection,
  rarityOptionsForCard,
  STANDARD_FINISH_CHOICES,
} from '@/lib/cardAttributes';
import {
  capRecentScans,
  normalizeRecentScans,
  recentScanId,
  recentScanStatusLabel,
  sanitizeRecentScan,
  upsertRecentScanList,
  type RecentScanRecord,
} from '@/lib/recentScans';
import {
  bestDetectionRank,
  cardDetectionRank,
  isEnhancedDetectionBetter,
  toploaderGuidance,
} from '@/lib/toploader';
import type { ExchangeRateResult } from '@/lib/currency';

function variantFor(
  price: number | null,
  options: { id: string; finish: VariantOption['finish']; finishLabel: string; detail?: string; productId?: number }
): VariantOption {
  const productId = options.productId ?? 1000 + Math.round(price ?? 0);
  return {
    id: options.id,
    finish: options.finish,
    finishLabel: options.finishLabel,
    detail: options.detail ?? '',
    cardmarketProductId: price == null ? undefined : productId,
    guideLow: null,
    guideUpdated: null,
    guideTrend: price,
    cardmarketGuide:
      price == null
        ? undefined
        : {
            productId,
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

const normalVariant = variantFor(10, { id: 'normal-1', finish: 'normal', finishLabel: 'Normal', productId: 101 });
const holoVariant = variantFor(100, { id: 'holo-1', finish: 'holo', finishLabel: 'Holo', productId: 102 });
const reverseVariant = variantFor(60, { id: 'reverse-1', finish: 'reverse', finishLabel: 'Reverse Holo', productId: 103 });
const cosmosVariant = variantFor(45, {
  id: 'cosmos-1',
  finish: 'other',
  finishLabel: 'Cosmos Holo',
  productId: 104,
});

function makeCard(overrides: Partial<IdentifiedCard> = {}): IdentifiedCard {
  const base: IdentifiedCard = {
    key: 'en:base1-58',
    id: 'base1-58',
    name: 'Pikachu',
    localId: '58',
    language: 'en',
    tcgdexLanguage: 'en',
    imageBase: 'https://assets.tcgdex.net/en/base/base1/58',
    setName: 'Base Set',
    setId: 'base1',
    setOfficial: 102,
    setTotal: 102,
    rarity: 'Common',
    rarityLabel: 'Common',
    rarityCode: 'C',
    category: 'Pokemon',
    variants: [normalVariant, holoVariant, reverseVariant],
    matchScore: 1,
    matchReasons: [],
    confidence: 'high',
  };
  return { ...base, ...overrides };
}

function draftFor(card = makeCard(), confidence: CartDraft['confidence'] = 'verified'): CartDraft {
  return {
    card,
    variant: card.variants[0],
    confidence,
    condition: 'NM',
    source: 'collection',
    sourceId: 'collection-1',
  };
}

function itemFor(card = makeCard(), overrides: Parameters<typeof makeCartItem>[1] = {}): CartItem {
  return makeCartItem(draftFor(card), overrides, '2026-12-23T10:00:00.000Z');
}

const fx = (rate: number | null): ExchangeRateResult => ({
  rate:
    rate == null
      ? null
      : {
          base: 'EUR',
          quote: 'SEK',
          rate,
          rateDate: '2026-12-22',
          fetchedAt: '2026-12-23T08:00:00.000Z',
          source: 'Frankfurter · ECB reference rate',
        },
  stale: false,
  error: null,
});

function recentRecord(overrides: Partial<RecentScanRecord> = {}): RecentScanRecord {
  return {
    id: recentScanId('fp-a', 0),
    jobId: 'job-a',
    photoFingerprint: 'fp-a',
    cardIndex: 0,
    capturedAt: '2026-12-23T10:00:00.000Z',
    updatedAt: '2026-12-23T10:00:01.000Z',
    status: 'processing',
    confidence: null,
    card: null,
    cropDataUrl: 'data:image/jpeg;base64,abc',
    candidateKey: null,
    variantId: '',
    variantLabel: 'Not selected',
    rarityLabel: null,
    condition: 'NM',
    cartItemId: null,
    message: null,
    ...overrides,
  };
}

describe('Phase 21 finish and rarity are separate editable properties', () => {
  it('offers Not selected, Non-Holo / Normal, Holo, Reverse Holo, Cosmos Holo and Cracked Ice Holo', () => {
    const card = makeCard();
    const labels = finishOptionsForCard(card).map((option) => option.label);
    expect(labels[0]).toBe('Not selected');
    expect(labels).toContain('Non-Holo / Normal');
    expect(labels).toContain('Holo');
    expect(labels).toContain('Reverse Holo');
    expect(labels).toContain('Cosmos Holo');
    expect(labels).toContain('Cracked Ice Holo');
    expect(STANDARD_FINISH_CHOICES.map((choice) => choice.label)).toContain('Other special finish');
    expect(finishDisplayLabel('Normal')).toBe('Non-Holo / Normal');
    expect(finishChoiceForCard(card, '').label).toBe('Not selected');
    expect(finishChoiceForCard(card, 'std:cosmos').exact).toBe(false);
    expect(finishChoiceForCard(card, 'reverse-1').exact).toBe(true);
  });

  it('offers C, U, R, RR, AR, SR, UR and other catalogue rarities without touching finish', () => {
    const card = makeCard({ rarity: 'Illustration Rare', rarityLabel: 'Illustration Rare', rarityCode: 'IR' });
    const options = rarityOptionsForCard(card);
    for (const expected of [
      'C · Common',
      'U · Uncommon',
      'R · Rare',
      'RR · Double Rare',
      'AR · Art Rare',
      'SR · Super Rare',
      'UR · Ultra Rare',
    ]) {
      expect(options).toContain(expected);
    }
    expect(options).toContain('Not selected');
    expect(options).toContain('Other · Illustration Rare');
    expect(defaultRarityLabel(card)).toBe('AR · Art Rare');
    expect(defaultRarityLabel(makeCard({ rarity: 'Rare', rarityLabel: 'Rare', rarityCode: 'R' }))).toBe('R · Rare');
    // R does not imply Holo or Reverse Holo.
    const rareCard = makeCard({ rarity: 'Rare', rarityLabel: 'Rare', rarityCode: 'R' });
    expect(defaultRarityLabel(rareCard)).toBe('R · Rare');
  });

  it('persists finish and rarity separately in Cart items', () => {
    const card = makeCard();
    const item = itemFor(card);
    expect(item.variantId).toBe('normal-1');
    expect(item.rarityLabel).toBe('C · Common');
    const withRarity = setCartItemRarity([item], item.id, 'R · Rare')[0];
    expect(withRarity.rarityLabel).toBe('R · Rare');
    expect(withRarity.variantId).toBe(item.variantId);
    expect(withRarity.condition).toBe(item.condition);
    expect(withRarity.price).toEqual(item.price);
    const stored = sanitizeCartItem(withRarity);
    expect(stored?.variantId).toBe('normal-1');
    expect(stored?.rarityLabel).toBe('R · Rare');
    const legacy = sanitizeCartItem({ ...item, rarityLabel: undefined });
    expect(legacy?.rarityLabel).toBe('C · Common');
  });

  it('changes finish without changing rarity, condition or quantity', () => {
    const card = makeCard();
    const item = makeCartItem(draftFor(card), { quantity: 3, condition: 'LP' }, '2026-12-23T10:00:00.000Z');
    const changed = setCartItemVariant([item], item.id, 'reverse-1')[0];
    expect(changed.variantId).toBe('reverse-1');
    expect(changed.variantLabel).toBe('Reverse Holo');
    expect(changed.rarityLabel).toBe('C · Common');
    expect(changed.condition).toBe('LP');
    expect(changed.quantity).toBe(3);
    expect(changed.price?.amountEur).toBe(60);
    expect(changed.price?.finishMatched).toBe(true);
  });

  it('changing condition or rarity never changes finish or price', () => {
    const card = makeCard();
    const item = itemFor(card);
    const conditionChanged = setCartItemCondition([item], item.id, 'PO')[0];
    expect(conditionChanged.variantId).toBe(item.variantId);
    expect(conditionChanged.rarityLabel).toBe(item.rarityLabel);
    expect(conditionChanged.price).toEqual(item.price);
    const rarityChanged = setCartItemRarity([item], item.id, 'UR · Ultra Rare')[0];
    expect(rarityChanged.variantId).toBe(item.variantId);
    expect(rarityChanged.condition).toBe(item.condition);
    expect(rarityChanged.price).toEqual(item.price);
  });
});

describe('Phase 21 finish-specific pricing is transparent', () => {
  it('uses the matching finish price when a reliable separate guide exists', () => {
    const card = makeCard();
    expect(priceSnapshotForFinish(card, 'normal-1', 'Normal', 'NM', 'verified')?.amountEur).toBe(10);
    const reverse = priceSnapshotForFinish(card, 'reverse-1', 'Reverse Holo', 'NM', 'verified');
    expect(reverse?.amountEur).toBe(60);
    expect(reverse?.finishMatched).toBe(true);
    expect(reverse?.finishNote).toContain('Reverse Holo');
    const holo = priceSnapshotForFinish(card, 'holo-1', 'Holo', 'NM', 'verified');
    expect(holo?.amountEur).toBe(100);
    expect(holo?.finishMatched).toBe(true);
  });

  it('never silently treats an available Non-Holo price as an exact Reverse Holo price', () => {
    const card = makeCard({ variants: [normalVariant] });
    const reverse = priceSnapshotForFinish(card, 'std:reverse', 'Reverse Holo', 'NM', 'verified');
    expect(reverse?.amountEur).toBe(10);
    expect(reverse?.finishMatched).toBe(false);
    expect(reverse?.finishNote).toMatch(/No separate Cardmarket Price Guide value/i);
    expect(reverse?.finishNote).toMatch(/Reverse Holo/);
    expect(reverse?.finishNote).toMatch(/may not represent/i);
    const baseItem = itemFor(card);
    const item = setCartItemVariant([baseItem], baseItem.id, 'std:reverse')[0];
    expect(item.variantId).toBe('std:reverse');
    expect(item.variantLabel).toBe('Reverse Holo');
    expect(item.price?.finishMatched).toBe(false);
    expect(item.price?.finishNote).toMatch(/may not represent the selected finish/i);
  });

  it('shows an available reference with a caveat for Cosmos Holo when no separate price exists', () => {
    const card = makeCard();
    const baseItem = itemFor(card);
    const items = setCartItemVariant([baseItem], baseItem.id, 'std:cosmos');
    const item = items[0];
    expect(item.variantId).toBe('std:cosmos');
    expect(item.variantLabel).toBe('Cosmos Holo');
    expect(item.price?.finishMatched).toBe(false);
    expect(item.price?.finishNote).toMatch(/No separate Cardmarket Price Guide value was found for Cosmos Holo/i);
    expect(item.price?.finishNote).toMatch(/may not represent the selected finish/i);
    expect([10, 100, 60]).toContain(item.price?.amountEur);
    // A real Cosmos Holo catalogue variant uses its exact price.
    const cosmosCard = makeCard({ variants: [normalVariant, cosmosVariant] });
    const exact = priceSnapshotForFinish(cosmosCard, 'cosmos-1', 'Cosmos Holo', 'NM', 'verified');
    expect(exact?.amountEur).toBe(45);
    expect(exact?.finishMatched).toBe(true);
  });

  it('Not selected shows a reference with a caveat and never calls it exact', () => {
    const card = makeCard();
    const price = priceSnapshotForFinish(card, '', 'Not selected', 'NM', 'verified');
    expect(price?.amountEur).not.toBeNull();
    expect(price?.finishMatched).toBe(false);
    expect(price?.finishNote).toMatch(/Finish not selected/i);
    expect(price?.finishNote).toMatch(/may not represent the physical finish/i);
  });

  it('uncertain cards never receive a price for any finish', () => {
    const card = makeCard();
    expect(priceSnapshotForFinish(card, 'reverse-1', 'Reverse Holo', 'NM', 'uncertain')).toBeNull();
    const uncertain = makeCartItem(draftFor(card, 'uncertain'));
    const changed = setCartItemVariant([uncertain], uncertain.id, 'reverse-1')[0];
    expect(changed.price).toBeNull();
  });

  it('collection entries keep a transparent caveat when the exact finish is not priced', () => {
    const card = makeCard({ variants: [normalVariant] });
    const entry = buildCollectionEntry({
      photoJobId: 'job-1',
      cardIndex: 0,
      fingerprint: 'fp:0:en:base1-58',
      capturedAt: '2026-12-23T10:00:00.000Z',
      source: 'photo',
      confidence: 'confirmed',
      card,
      variant: normalVariant,
      variantId: 'std:reverse',
      variantLabel: 'Reverse Holo',
      rarityLabel: 'R · Rare',
      condition: 'NM',
      imageDataUrl: 'data:image/jpeg;base64,abc',
    });
    expect(entry.variantId).toBe('std:reverse');
    expect(entry.variantLabel).toBe('Reverse Holo');
    expect(entry.rarityLabel).toBe('R · Rare');
    expect(entry.price?.amountEur).toBe(10);
    expect(entry.price?.caveat).toMatch(/Reverse Holo/);
    expect(entry.price?.caveat).toMatch(/may not represent the selected finish/i);
    const cart = buildCartItemFromCollectionEntry(entry);
    expect(cart?.variantId).toBe('std:reverse');
    expect(cart?.price?.finishMatched).toBe(false);
    expect(cart?.price?.finishNote).toMatch(/may not represent the selected finish/i);
    const auto = buildAutoCartItemFromCollectionEntry(entry, 'job-1', 'fp-auto');
    expect(auto?.price?.finishMatched).toBe(false);
  });
});

describe('Phase 21 correction keeps independent card properties', () => {
  it('preserves condition, quantity and finish when valid and updates identity, rarity and price', () => {
    const oldCard = makeCard({ variants: [{ ...reverseVariant, id: 'old-reverse' }] });
    const item = makeCartItem(
      { ...draftFor(oldCard), variant: oldCard.variants[0] },
      { condition: 'LP', quantity: 2, purchaseCostEur: 12, percentageOverride: 75, conditionValuePct: 90 },
      '2026-12-23T10:00:00.000Z'
    );
    expect(item.variantId).toBe('old-reverse');
    expect(item.price?.amountEur).toBe(60);
    const candidate = makeCard({
      key: 'en:base2-58',
      id: 'base2-58',
      name: 'Pikachu',
      setName: 'Jungle',
      setId: 'base2',
      localId: '58',
      setOfficial: 64,
      imageBase: 'https://assets.tcgdex.net/en/base/base2/58',
      variants: [
        normalVariant,
        variantFor(75, { id: 'new-reverse', finish: 'reverse', finishLabel: 'Reverse Holo', productId: 203 }),
      ],
      rarity: 'Rare',
      rarityLabel: 'Rare',
      rarityCode: 'R',
    });
    const corrected = correctCartItemCard(item, candidate);
    expect(corrected.condition).toBe('LP');
    expect(corrected.quantity).toBe(2);
    expect(corrected.purchaseCostEur).toBe(12);
    expect(corrected.percentageOverride).toBe(75);
    expect(corrected.variantId).toBe('new-reverse');
    expect(corrected.variantLabel).toBe('Reverse Holo');
    expect(corrected.price?.amountEur).toBe(75);
    expect(corrected.price?.finishMatched).toBe(true);
    expect(corrected.rarityLabel).toBe('R · Rare');
    expect(corrected.card.name).toBe('Pikachu');
    expect(corrected.card.setName).toBe('Jungle');
    expect(corrected.card.localId).toBe('58');
    expect(corrected.card.imageBase).toBe('https://assets.tcgdex.net/en/base/base2/58');
    expect(corrected.confidence).toBe('confirmed');
  });

  it('keeps a virtual selected finish through correction when the new card supports it', () => {
    const oldCard = makeCard({ variants: [normalVariant] });
    const seed = itemFor(oldCard);
    const item = setCartItemVariant([seed], seed.id, 'std:reverse')[0];
    const candidate = makeCard({ id: 'neo-1', name: 'Pikachu', variants: [normalVariant, reverseVariant] });
    const corrected = correctCartItemCard(item, candidate);
    expect(corrected.variantId).toBe('reverse-1');
    expect(corrected.variantLabel).toBe('Reverse Holo');
    expect(corrected.price?.amountEur).toBe(60);
    expect(corrected.price?.finishMatched).toBe(true);
  });

  it('falls back to the new card default only when the selected finish is invalid there', () => {
    const oldCard = makeCard({ variants: [normalVariant] });
    const seed = itemFor(oldCard);
    const item = setCartItemVariant([seed], seed.id, 'std:reverse')[0];
    const candidate = makeCard({
      id: 'only-normal',
      name: 'Pikachu',
      variants: [normalVariant],
    });
    // No reverse variant on the new card: the virtual selection remains visible
    // with a caveat instead of silently pretending the normal price is exact.
    const corrected = correctCartItemCard(item, candidate);
    expect(corrected.variantId).toBe('std:reverse');
    expect(corrected.price?.finishMatched).toBe(false);
    expect(corrected.price?.finishNote).toMatch(/may not represent the selected finish/i);
    expect(matchingVariantForCorrection('normal-1', 'Non-Holo / Normal', candidate).variantId).toBe('normal-1');
  });
});

describe('Phase 21 Cart values stay clear for 100% Market Value, Purchase Percentage and Total to Pay', () => {
  const cardA = makeCard({ id: 'card-a', variants: [variantFor(100, { id: 'a', finish: 'holo', finishLabel: 'Holo' })] });
  const cardB = makeCard({ id: 'card-b', variants: [variantFor(50, { id: 'b', finish: 'normal', finishLabel: 'Normal' })] });

  it('keeps 100% Market Value unchanged when percentage changes from 80% to 70%', () => {
    const items = [itemFor(cardA), itemFor(cardB)];
    const at80 = summarizeCart(items, 80);
    const at70 = summarizeCart(items, 70);
    expect(at80.marketValueEur).toBe(150);
    expect(at70.marketValueEur).toBe(150);
    expect(at80.totalToPayEur).toBe(120);
    expect(at70.totalToPayEur).toBe(105);
    expect(at70.originalTotalEur).toBe(150);
    expect(at70.differenceEur).toBe(-45);
  });

  it('converts both market value and total to pay to SEK only when a valid rate exists', () => {
    const summary = summarizeCart([itemFor(cardA), itemFor(cardB)], 80);
    const market = convertCartToSek(summary.marketValueEur, fx(11));
    const total = convertCartToSek(summary.totalToPayEur, fx(11));
    expect(market.amountSek).toBe(1650);
    expect(total.amountSek).toBe(1320);
    expect(convertCartToSek(summary.marketValueEur, fx(null)).amountSek).toBeNull();
    expect(convertCartToSek(summary.totalToPayEur, null).amountSek).toBeNull();
  });

  it('excludes uncertain cards from market value and total to pay', () => {
    const uncertain = makeCartItem(draftFor(cardA, 'uncertain'));
    const summary = summarizeCart([itemFor(cardB), uncertain], 80);
    expect(summary.cardCount).toBe(2);
    expect(summary.pricedCards).toBe(1);
    expect(summary.marketValueEur).toBe(50);
    expect(summary.totalToPayEur).toBe(40);
    expect(uncertain.price).toBeNull();
    expect(calculateCartLine(uncertain, 80).finalUnitEur).toBeNull();
  });
});

describe('Phase 21 Recent Scans store rules', () => {
  it('uses one entry per photo fingerprint and card index', () => {
    const id = recentScanId('fp-a', 0);
    expect(id).toBe('fp-a:0');
    const processing = recentRecord({ id, status: 'processing' });
    const added = recentRecord({
      id,
      jobId: 'job-a',
      status: 'added',
      card: makeCard(),
      variantId: 'normal-1',
      variantLabel: 'Non-Holo / Normal',
      rarityLabel: 'C · Common',
      cartItemId: 'cart-1',
      updatedAt: '2026-12-23T10:00:02.000Z',
      capturedAt: '2026-12-23T10:00:00.000Z',
    });
    const list = upsertRecentScanList(upsertRecentScanList([], processing), added);
    expect(list).toHaveLength(1);
    expect(list[0].status).toBe('added');
    expect(list[0].capturedAt).toBe('2026-12-23T10:00:00.000Z');
    expect(list[0].card?.name).toBe('Pikachu');
    expect(list[0].variantLabel).toBe('Non-Holo / Normal');
    expect(list[0].rarityLabel).toBe('C · Common');
  });

  it('keeps added cards visible and distinguishes status labels', () => {
    const added = recentRecord({ status: 'added', card: makeCard(), cartItemId: 'cart-1' });
    const review = recentRecord({ id: recentScanId('fp-b', 0), photoFingerprint: 'fp-b', status: 'needs-review' });
    const list = normalizeRecentScans([added, review]);
    expect(list.map((entry) => entry.status)).toEqual(['needs-review', 'added']);
    expect(recentScanStatusLabel('added')).toBe('Added to Cart');
    expect(recentScanStatusLabel('needs-review')).toBe('Needs Review');
    expect(recentScanStatusLabel('processing')).toBe('Processing');
    expect(recentScanStatusLabel('failed')).toBe('Failed');
  });

  it('applies a visible and stored limit without duplicating fingerprints', () => {
    const many: RecentScanRecord[] = [];
    for (let index = 0; index < 12; index += 1) {
      many.push(
        recentRecord({
          id: recentScanId(`fp-${index}`, 0),
          photoFingerprint: `fp-${index}`,
          capturedAt: `2026-12-23T10:${String(index).padStart(2, '0')}:00.000Z`,
        })
      );
    }
    const limited = capRecentScans(many, 8);
    expect(limited).toHaveLength(8);
    expect(limited[0].photoFingerprint).toBe('fp-11');
    const normalized = normalizeRecentScans(many, 16);
    expect(normalized).toHaveLength(12);
  });

  it('sanitises broken records and keeps finish/rarity fields', () => {
    expect(sanitizeRecentScan({ id: 'x' })).toBeNull();
    expect(sanitizeRecentScan(null)).toBeNull();
    const clean = sanitizeRecentScan({
      ...recentRecord(),
      card: makeCard(),
      status: 'added',
      variantId: 'reverse-1',
      variantLabel: 'Reverse Holo',
      rarityLabel: 'R · Rare',
      cartItemId: 'cart-9',
    });
    expect(clean?.status).toBe('added');
    expect(clean?.variantId).toBe('reverse-1');
    expect(clean?.rarityLabel).toBe('R · Rare');
    expect(clean?.card?.name).toBe('Pikachu');
  });
});

describe('Phase 21 toploader helpers', () => {
  it('gives simple guidance for glare on a plastic holder and low light', () => {
    const plastic = toploaderGuidance({ suspectedToploader: true, brightBorder: 0.6, glare: 0.05 });
    expect(plastic.join(' ')).toMatch(/Glare on the plastic holder/i);
    expect(plastic.join(' ')).toMatch(/Tilt/i);
    const dark = toploaderGuidance({ brightness: 40, contrast: 50 });
    expect(dark.join(' ')).toMatch(/dark/i);
    const lowContrast = toploaderGuidance({ brightness: 120, contrast: 15 });
    expect(lowContrast.join(' ')).toMatch(/Low contrast/i);
    expect(toploaderGuidance({ brightness: 128, contrast: 60, glare: 0 })).toEqual([]);
  });

  it('prefers a card-shaped, sensible-area boundary over a huge plastic holder box', () => {
    const cardLike = { detectionScore: 0.9, areaFraction: 0.42, widthPx: 630, heightPx: 880 };
    const holderLike = { detectionScore: 0.95, areaFraction: 0.95, widthPx: 1000, heightPx: 1400 };
    expect(cardDetectionRank(cardLike)).toBeGreaterThan(cardDetectionRank(holderLike));
    expect(bestDetectionRank([cardLike, holderLike])).toBe(cardDetectionRank(cardLike));
    expect(isEnhancedDetectionBetter([], [cardLike])).toBe(true);
    expect(isEnhancedDetectionBetter([holderLike], [cardLike])).toBe(true);
    expect(isEnhancedDetectionBetter([cardLike], [holderLike])).toBe(false);
    expect(isEnhancedDetectionBetter([cardLike], [])).toBe(false);
  });
});
