import { describe, expect, it } from 'vitest';
import type { ConditionCode, IdentifiedCard, VariantOption } from '@/types';
import type { ExchangeRateResult } from '@/lib/currency';
import type { CartDraft, CartItem } from '@/lib/cart';
import {
  CART_CONDITIONS,
  addCartItem,
  adjustmentDirection,
  buildCartItemFromCollectionEntry,
  calculateCartLine,
  cartConditionLabel,
  cartDraftFromCollectionEntry,
  convertCartToSek,
  correctCartItemCard,
  formatAdjustmentPercent,
  loadCartSettings,
  makeCartItem,
  normalizeCartCondition,
  parseOptionalSignedPercentage,
  parsePurchaseCostInput,
  parseSignedPercentage,
  removeCartItem,
  sanitizeCartItem,
  sanitizeCartItems,
  saveCartSettings,
  setCartItemCondition,
  setCartItemConditionAdjustment,
  setCartItemPercentageOverride,
  setCartItemPurchaseCost,
  setCartItemQuantity,
  summarizeCart,
  type CartSettings,
} from '@/lib/cart';
import { exactCardImageBase } from '@/lib/cardImage';
import { buildCollectionEntry } from '@/lib/collection';

function variantFor(price: number | null, id = 'holo-1'): VariantOption {
  return {
    id,
    finish: 'holo',
    finishLabel: 'Holo',
    detail: '',
    cardmarketProductId: price == null ? undefined : 1234,
    guideLow: null,
    guideUpdated: null,
    guideTrend: price,
    cardmarketGuide:
      price == null
        ? undefined
        : {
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
  const price = overrides.variants?.[0]?.guideTrend ?? 190.22;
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
    variants: [variantFor(price)],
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

const fx = (rate: number | null, stale = false): ExchangeRateResult => ({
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
  stale,
  error: stale ? 'Showing the last saved rate.' : null,
});

describe('Phase 19 Cart percentage input and condition codes', () => {
  it('parses signed percentages and purchase costs without guessing', () => {
    expect(parseSignedPercentage('-10')).toBe(-10);
    expect(parseSignedPercentage('+5')).toBe(5);
    expect(parseSignedPercentage('5,5')).toBe(5.5);
    expect(parseSignedPercentage('0')).toBe(0);
    expect(parseSignedPercentage('')).toBeNull();
    expect(parseSignedPercentage('abc')).toBeNull();
    expect(parseSignedPercentage('-91')).toBeNull();
    expect(parseSignedPercentage('101')).toBeNull();
    expect(parseOptionalSignedPercentage('')).toBeNull();
    expect(parseOptionalSignedPercentage('bad')).toBe('invalid');
    expect(parsePurchaseCostInput('')).toBeNull();
    expect(parsePurchaseCostInput('12,50')).toBe(12.5);
    expect(parsePurchaseCostInput('0')).toBe(0);
    expect(parsePurchaseCostInput('-1')).toBe('invalid');
    expect(parsePurchaseCostInput('abc')).toBe('invalid');
  });

  it('labels increases, decreases and no adjustment clearly', () => {
    expect(formatAdjustmentPercent(-10)).toBe('-10%');
    expect(formatAdjustmentPercent(5.5)).toBe('+5.5%');
    expect(formatAdjustmentPercent(0)).toBe('0%');
    expect(adjustmentDirection(-10)).toMatch(/decrease by 10%/);
    expect(adjustmentDirection(5)).toMatch(/increase by 5%/);
    expect(adjustmentDirection(0)).toMatch(/No percentage adjustment/);
  });

  it('offers NM, EX, GD, LP, PL and PO and maps old MP to PL', () => {
    expect(CART_CONDITIONS.map((item) => item.code)).toEqual(['NM', 'EX', 'GD', 'LP', 'PL', 'PO']);
    expect(CART_CONDITIONS.find((item) => item.code === 'PL')?.label).toBe('Played');
    expect(normalizeCartCondition('MP')).toBe('PL');
    expect(normalizeCartCondition('LP')).toBe('LP');
    expect(normalizeCartCondition('unknown')).toBe('NM');
    expect(cartConditionLabel('MP')).toBe('Played (PL)');
  });
});

describe('Phase 19 Cart price calculations', () => {
  it('calculates original price, condition adjustment, cart percentage and difference', () => {
    const item = itemFor(makeCard({ variants: [variantFor(100)] }), { conditionAdjustmentPct: -10 });
    const line = calculateCartLine(item, -10);
    expect(line.referenceEur).toBe(100);
    expect(line.conditionAdjustedEur).toBe(90);
    expect(line.conditionDifferenceEur).toBe(-10);
    expect(line.finalUnitEur).toBe(81);
    expect(line.percentageAdjustmentEur).toBe(-9);
    expect(line.unitDifferenceEur).toBe(-19);
    expect(line.usesOverride).toBe(false);
  });

  it('uses a per-card percentage override and can increase the price', () => {
    const item = itemFor(makeCard({ variants: [variantFor(100)] }), { percentageOverride: 5 });
    const line = calculateCartLine(item, -10);
    expect(line.usesOverride).toBe(true);
    expect(line.effectivePct).toBe(5);
    expect(line.finalUnitEur).toBe(105);
    expect(line.unitDifferenceEur).toBe(5);
  });

  it('keeps quantity, line totals and purchase-cost profit separate from percentage adjustment', () => {
    const item = itemFor(makeCard({ variants: [variantFor(100)] }), {
      quantity: 2,
      purchaseCostEur: 50,
      conditionAdjustmentPct: -10,
    });
    const line = calculateCartLine(item, -10);
    expect(line.lineQuantity).toBe(2);
    expect(line.lineReferenceEur).toBe(200);
    expect(line.lineFinalEur).toBe(162);
    expect(line.lineDifferenceEur).toBe(-38);
    expect(line.linePurchaseCostEur).toBe(100);
    expect(line.lineProfitLossEur).toBe(62);
    expect(line.profitLossPct).toBe(62);
  });

  it('rounds money in whole cents', () => {
    const item = itemFor(makeCard({ variants: [variantFor(19.99)] }));
    const line = calculateCartLine(item, -15);
    expect(line.finalUnitEur).toBe(16.99);
    expect(line.percentageAdjustmentEur).toBe(-3);
    expect(line.unitDifferenceEur).toBe(-3);
  });

  it('summarizes cards, quantity, original total, adjusted total and difference', () => {
    const first = itemFor(makeCard({ variants: [variantFor(100)] }), { quantity: 2, purchaseCostEur: 50 });
    const second = makeCartItem(
      draftFor(
        makeCard({
          key: 'en:base4-2',
          id: 'base4-2',
          name: 'Blastoise',
          localId: '2',
          imageBase: 'https://assets.tcgdex.net/en/base/base4/2',
          variants: [variantFor(50, 'holo-2')],
        })
      ),
      {},
      '2026-12-23T10:01:00.000Z'
    );
    const summary = summarizeCart([first, second], -10);
    expect(summary.cardCount).toBe(2);
    expect(summary.totalQuantity).toBe(3);
    expect(summary.originalTotalEur).toBe(250);
    expect(summary.adjustedTotalEur).toBe(225);
    expect(summary.differenceEur).toBe(-25);
    expect(summary.differenceDirection).toBe('decrease');
    expect(summary.purchaseCostTotalEur).toBe(100);
    expect(summary.costedItems).toBe(1);
    expect(summary.missingCostItems).toBe(1);
    expect(summary.estimatedValueEur).toBe(225);
    expect(summary.valueMinusCostEur).toBe(125);
    expect(summary.profitLossPct).toBe(125);
  });

  it('excludes uncertain cards and cards without a price from totals and profit', () => {
    const priced = itemFor(makeCard({ variants: [variantFor(100)] }), { purchaseCostEur: 40 });
    const uncertain = makeCartItem(draftFor(makeCard({ variants: [variantFor(100)] }), 'uncertain'));
    expect(uncertain.price).toBeNull();
    const summary = summarizeCart([priced, uncertain], -10);
    expect(summary.cardCount).toBe(2);
    expect(summary.totalQuantity).toBe(2);
    expect(summary.pricedCards).toBe(1);
    expect(summary.unpricedCards).toBe(1);
    expect(summary.pricedQuantity).toBe(1);
    expect(summary.unpricedQuantity).toBe(1);
    expect(summary.originalTotalEur).toBe(100);
    expect(summary.adjustedTotalEur).toBe(90);
    expect(summary.purchaseCostTotalEur).toBe(40);
    expect(summary.valueMinusCostEur).toBe(50);
    expect(summary.profitLossPct).toBe(125);

    const allUncertain = summarizeCart([uncertain], -10);
    expect(allUncertain.originalTotalEur).toBeNull();
    expect(allUncertain.adjustedTotalEur).toBeNull();
    expect(allUncertain.differenceDirection).toBe('unavailable');
    expect(allUncertain.estimatedValueEur).toBeNull();
    expect(allUncertain.valueMinusCostEur).toBeNull();
  });

  it('handles zero purchase cost without inventing a profit percentage', () => {
    const item = itemFor(makeCard({ variants: [variantFor(100)] }), { purchaseCostEur: 0 });
    const summary = summarizeCart([item], 0);
    expect(summary.purchaseCostTotalEur).toBe(0);
    expect(summary.valueMinusCostEur).toBe(100);
    expect(summary.profitLossPct).toBeNull();
  });

  it('changes condition without inventing a condition price, and uses only a user-defined adjustment', () => {
    const original = itemFor(makeCard());
    const changed = setCartItemCondition([original], original.id, 'LP', '2026-12-23T11:00:00.000Z')[0];
    expect(changed.condition).toBe('LP');
    expect(changed.price?.amountEur).toBe(original.price?.amountEur);
    expect(calculateCartLine(changed, -10).finalUnitEur).toBe(calculateCartLine(original, -10).finalUnitEur);

    const adjusted = setCartItemConditionAdjustment([changed], changed.id, -15)[0];
    expect(adjusted.condition).toBe('LP');
    expect(adjusted.conditionAdjustmentPct).toBe(-15);
    const line = calculateCartLine(adjusted, -10);
    expect(line.conditionAdjustedEur).toBe(161.69);
    expect(line.finalUnitEur).toBe(145.52);
  });

  it('clamps quantity and clear/set optional per-card fields', () => {
    const item = itemFor(makeCard());
    expect(setCartItemQuantity([item], item.id, 0)[0].quantity).toBe(1);
    expect(setCartItemQuantity([item], item.id, 500)[0].quantity).toBe(99);
    expect(setCartItemQuantity([item], item.id, 4)[0].quantity).toBe(4);
    expect(setCartItemPurchaseCost([item], item.id, -5)[0].purchaseCostEur).toBeNull();
    expect(setCartItemPurchaseCost([item], item.id, 12.5)[0].purchaseCostEur).toBe(12.5);
    expect(setCartItemPercentageOverride([item], item.id, -20)[0].percentageOverride).toBe(-20);
    expect(setCartItemPercentageOverride([item], item.id, null)[0].percentageOverride).toBeNull();
    expect(setCartItemConditionAdjustment([item], item.id, 0)[0].conditionAdjustmentPct).toBeNull();
  });

  it('converts the adjusted total to SEK with a fresh or stale saved rate and never without a rate', () => {
    const fresh = convertCartToSek(225, fx(11.5));
    expect(fresh.amountSek).toBe(2587.5);
    expect(fresh.rate).toBe(11.5);
    expect(fresh.rateDate).toBe('2026-12-22');
    expect(fresh.stale).toBe(false);

    const stale = convertCartToSek(225, fx(11.5, true));
    expect(stale.amountSek).toBe(2587.5);
    expect(stale.stale).toBe(true);
    expect(stale.error).toMatch(/last saved rate/i);

    const missing = convertCartToSek(225, fx(null));
    expect(missing.amountSek).toBeNull();
    expect(missing.rate).toBeNull();
    expect(missing.error).toBeTruthy();

    const notLoaded = convertCartToSek(225, null);
    expect(notLoaded.amountSek).toBeNull();
    expect(convertCartToSek(null, fx(11.5)).amountSek).toBeNull();
  });
});

describe('Phase 19 Cart persistence, duplicates and exact card identity', () => {
  it('prevents duplicate additions until the user changes quantity', () => {
    const first = itemFor(makeCard());
    const duplicate = makeCartItem(draftFor(makeCard()), { condition: 'LP' }, '2026-12-23T10:02:00.000Z');
    const added = addCartItem([first], duplicate);
    expect(added.added).toBe(false);
    expect(added.duplicateOf).toBe(first.id);
    expect(added.items).toHaveLength(1);
    expect(added.items[0].condition).toBe('NM');

    const changed = setCartItemQuantity(added.items, first.id, 3);
    expect(changed[0].quantity).toBe(3);
    expect(changed).toHaveLength(1);
  });

  it('allows a different exact printing or variant as its own line', () => {
    const first = itemFor(makeCard());
    const otherCard = makeCard({
      key: 'en:base1-4',
      id: 'base1-4',
      setName: 'Base Set',
      setId: 'base1',
      imageBase: 'https://assets.tcgdex.net/en/base/base1/4',
      variants: [variantFor(500, 'holo-base1')],
    });
    const other = makeCartItem(draftFor(otherCard), {}, '2026-12-23T10:03:00.000Z');
    const result = addCartItem([first], other);
    expect(result.added).toBe(true);
    expect(result.items).toHaveLength(2);
  });

  it('keeps a separate item list and removes items without touching another card', () => {
    const first = itemFor(makeCard());
    const second = itemFor(makeCard({ key: 'en:base4-2', id: 'base4-2', name: 'Blastoise', variants: [variantFor(50, 'holo-2')] }));
    const both = [first, second];
    expect(removeCartItem(both, first.id).map((item) => item.id)).toEqual([second.id]);
  });

  it('sanitizes stored Cart records and keeps the old collection format untouched', () => {
    const uncertain = makeCartItem(draftFor(makeCard(), 'uncertain'));
    const stored = {
      ...uncertain,
      quantity: 500,
      condition: 'MP',
      purchaseCostEur: 12.5,
      price: { kind: 'guide', amountEur: 999, label: 'Fake', source: 'x' },
    };
    const cleaned = sanitizeCartItem(stored);
    expect(cleaned?.quantity).toBe(99);
    expect(cleaned?.condition).toBe('PL');
    expect(cleaned?.price).toBeNull();
    expect(cleaned?.purchaseCostEur).toBe(12.5);

    expect(sanitizeCartItem(null)).toBeNull();
    expect(sanitizeCartItem({ id: 'bad', card: { id: 'x' } })).toBeNull();
    const list = sanitizeCartItems([stored, { broken: true }, itemFor(makeCard())]);
    expect(list).toHaveLength(2);
  });

  it('saves and loads Cart percentage settings from local storage, with a safe default', () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => void map.set(key, value),
      removeItem: (key: string) => void map.delete(key),
    };
    expect(loadCartSettings(storage).percentage).toBe(0);
    const saved: CartSettings = { percentage: -10, updatedAt: '2026-12-23T10:00:00.000Z' };
    expect(saveCartSettings(saved, storage)).toBe(true);
    expect(loadCartSettings(storage).percentage).toBe(-10);
    map.set('pokescan:cart:settings:v1', '{broken');
    expect(loadCartSettings(storage).percentage).toBe(0);
    map.set('pokescan:cart:settings:v1', JSON.stringify({ percentage: 999 }));
    expect(loadCartSettings(storage).percentage).toBe(100);
  });

  it('accepts an image only when it belongs to the exact card record', () => {
    const card = makeCard();
    expect(exactCardImageBase(card)).toBe('https://assets.tcgdex.net/en/base/base4/4');
    expect(exactCardImageBase(makeCard({ imageBase: null }))).toBeNull();
    expect(exactCardImageBase(makeCard({ key: 'en:base1-4' }))).toBeNull();
    expect(exactCardImageBase(makeCard({ localId: '' }))).toBeNull();
    expect(exactCardImageBase(makeCard({ setId: '' }))).toBeNull();
    expect(exactCardImageBase(null)).toBeNull();
  });

  it('updates image, name, set, number, language and price reference together on correction', () => {
    const wrong = makeCartItem(draftFor(makeCard({ variants: [variantFor(190.22)] }), 'uncertain'), {
      condition: 'LP',
      quantity: 2,
      purchaseCostEur: 40,
      conditionAdjustmentPct: -10,
      percentageOverride: -5,
    });
    expect(wrong.price).toBeNull();
    expect(exactCardImageBase(wrong.card)).toContain('/base4/4');

    const correct = makeCard({
      key: 'ja:base1-4',
      id: 'base1-4',
      name: 'Charizard',
      language: 'ja',
      tcgdexLanguage: 'ja',
      setName: 'Base Set',
      setId: 'base1',
      localId: '4',
      setOfficial: 102,
      imageBase: 'https://assets.tcgdex.net/ja/base/base1/4',
      variants: [variantFor(500, 'holo-ja')],
    });
    const fixed = correctCartItemCard(wrong, correct, '2026-12-23T12:00:00.000Z');
    expect(fixed.card.key).toBe('ja:base1-4');
    expect(fixed.card.imageBase).toBe('https://assets.tcgdex.net/ja/base/base1/4');
    expect(fixed.card.name).toBe('Charizard');
    expect(fixed.card.setName).toBe('Base Set');
    expect(fixed.card.localId).toBe('4');
    expect(fixed.card.language).toBe('ja');
    expect(fixed.variantId).toBe('holo-ja');
    expect(fixed.confidence).toBe('confirmed');
    expect(fixed.price?.amountEur).toBe(500);
    expect(fixed.price?.label).toBe('Cardmarket Price Guide trend');
    expect(fixed.price?.caveat).toMatch(/not a Lowest Listing/i);
    expect(fixed.conditionAdjustmentPct).toBeNull();
    expect(fixed.condition).toBe('LP');
    expect(fixed.quantity).toBe(2);
    expect(fixed.purchaseCostEur).toBe(40);
    expect(fixed.percentageOverride).toBe(-5);
    expect(exactCardImageBase(fixed.card)).toContain('/ja/base/base1/4');
  });

  it('clears the old image and price when a corrected printing has neither', () => {
    const item = itemFor(makeCard({ variants: [variantFor(190.22)] }));
    const candidate = makeCard({
      key: 'en:base5-4',
      id: 'base5-4',
      setName: 'Team Rocket',
      setId: 'base5',
      imageBase: null,
      variants: [variantFor(null, 'no-price')],
    });
    // Force a variant with no price guide; buildCartItem must not keep the old reference.
    const corrected = correctCartItemCard(item, { ...candidate, variants: [{ ...candidate.variants[0], cardmarketGuide: undefined, guideTrend: null }] });
    expect(corrected.card.imageBase).toBeNull();
    expect(exactCardImageBase(corrected.card)).toBeNull();
    expect(corrected.price).toBeNull();
    expect(corrected.confidence).toBe('confirmed');
  });

  it('builds Cart items from collection entries without giving an uncertain card a price', () => {
    const verifiedCard = makeCard();
    const verified = buildCollectionEntry({
      photoJobId: 'job-1',
      cardIndex: 0,
      fingerprint: 'fp',
      capturedAt: '2026-12-23T09:00:00.000Z',
      createdAt: '2026-12-23T09:00:00.000Z',
      source: 'photo',
      confidence: 'verified',
      card: verifiedCard,
      variant: verifiedCard.variants[0],
      condition: 'NM',
      imageDataUrl: 'data:image/jpeg;base64,PHOTO',
    });
    const verifiedDraft = cartDraftFromCollectionEntry(verified);
    expect(verifiedDraft?.card.key).toBe('en:base4-4');
    const verifiedItem = buildCartItemFromCollectionEntry(verified, { quantity: 2 });
    expect(verifiedItem?.price?.amountEur).toBe(190.22);
    expect(verifiedItem?.quantity).toBe(2);
    expect(verifiedItem?.source).toBe('collection');
    expect(exactCardImageBase(verifiedItem?.card)).toBe(verifiedCard.imageBase);

    const uncertainEntry = buildCollectionEntry({
      photoJobId: 'job-2',
      cardIndex: 0,
      fingerprint: 'fp2',
      capturedAt: '2026-12-23T09:01:00.000Z',
      source: 'photo',
      confidence: 'uncertain',
      card: verifiedCard,
      variant: verifiedCard.variants[0],
      condition: 'NM',
      imageDataUrl: 'data:image/jpeg;base64,PHOTO',
    });
    const uncertainItem = buildCartItemFromCollectionEntry(uncertainEntry);
    expect(uncertainItem?.confidence).toBe('uncertain');
    expect(uncertainItem?.price).toBeNull();
    expect(summarizeCart(uncertainItem ? [uncertainItem] : [], -10).adjustedTotalEur).toBeNull();
  });

  it('keeps a manual collection price distinct from the guide and never labels it Lowest Listing', () => {
    const card = makeCard({ variants: [variantFor(190.22)] });
    const entry = buildCollectionEntry({
      photoJobId: 'job-1',
      cardIndex: 0,
      fingerprint: 'fp',
      capturedAt: '2026-12-23T09:00:00.000Z',
      source: 'photo',
      confidence: 'confirmed',
      card,
      variant: card.variants[0],
      condition: 'NM' as ConditionCode,
      imageDataUrl: 'data:image/jpeg;base64,PHOTO',
    });
    entry.price = { kind: 'manual', amountEur: 150, label: 'Manually verified Cardmarket listing', source: 'Manual — checked by you on Cardmarket', updatedAt: '2026-12-23T09:00:00.000Z', caveat: 'Checked by you.' };
    const item = buildCartItemFromCollectionEntry(entry);
    expect(item?.price?.kind).toBe('manual');
    expect(item?.price?.amountEur).toBe(150);
    expect(item?.price?.label).not.toMatch(/lowest listing/i);
  });
});
