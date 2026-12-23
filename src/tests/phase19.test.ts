import { describe, expect, it } from 'vitest';
import type { IdentifiedCard, VariantOption } from '@/types';
import type { ExchangeRateResult } from '@/lib/currency';
import type { CartDraft, CartItem } from '@/lib/cart';
import {
  CART_CONDITIONS,
  addOrIncrementCartItem,
  buildAutoCartItemFromCollectionEntry,
  buildCartItemFromCollectionEntry,
  calculateCartLine,
  cartConditionLabel,
  cartDraftFromCollectionEntry,
  convertCartToSek,
  correctCartItemCard,
  formatPurchasePercentage,
  loadCartSettings,
  makeCartItem,
  normalizeCartCondition,
  parseOptionalConditionValue,
  parseOptionalPurchasePercentage,
  parsePurchaseCostInput,
  parsePurchasePercentage,
  purchasePercentageDescription,
  removeCartItem,
  sanitizeCartItem,
  sanitizeCartItems,
  sanitizeCartSettings,
  saveCartSettings,
  setCartItemCondition,
  setCartItemConditionValue,
  setCartItemPercentageOverride,
  setCartItemPurchaseCost,
  setCartItemQuantity,
  summarizeCart,
  undoCartAdditions,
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

describe('Phase 19/20 Cart pricing, conditions and currency', () => {
  it('uses six conditions with PL for Played and defaults to NM', () => {
    expect(CART_CONDITIONS.map((condition) => condition.code)).toEqual(['NM', 'EX', 'GD', 'LP', 'PL', 'PO']);
    expect(normalizeCartCondition(undefined)).toBe('NM');
    expect(normalizeCartCondition('MP')).toBe('PL');
    expect(cartConditionLabel('PL')).toMatch(/Played/);
    expect(itemFor().condition).toBe('NM');
  });

  it('does not invent condition prices when the condition changes', () => {
    const item = itemFor(makeCard({ variants: [variantFor(100)] }));
    const changed = setCartItemCondition([item], item.id, 'PO')[0];
    expect(changed.condition).toBe('PO');
    expect(changed.price?.amountEur).toBe(100);
    expect(calculateCartLine(changed, 100).finalUnitEur).toBe(100);
  });

  it('applies a positive purchase percentage to the market value', () => {
    const item = itemFor(makeCard({ variants: [variantFor(100)] }));
    expect(calculateCartLine(item, 80).finalUnitEur).toBe(80);
    expect(calculateCartLine(item, 100).finalUnitEur).toBe(100);
    const cheaper = itemFor(makeCard({ variants: [variantFor(4)] }));
    expect(calculateCartLine(cheaper, 75).finalUnitEur).toBe(3);
    expect(calculateCartLine(itemFor(makeCard({ variants: [variantFor(20)] })), 90).finalUnitEur).toBe(18);
    expect(calculateCartLine(itemFor(makeCard({ variants: [variantFor(10)] })), 100).finalUnitEur).toBe(10);
  });

  it('summarizes market value, total to pay, card count and quantity', () => {
    const first = itemFor(makeCard({ variants: [variantFor(100)] }), { quantity: 2 });
    const second = makeCartItem(
      draftFor(makeCard({ key: 'en:base1-4', id: 'base1-4', variants: [variantFor(50, 'other')] })),
      { quantity: 1 }
    );
    const summary = summarizeCart([first, second], 80);
    expect(summary.cardCount).toBe(2);
    expect(summary.totalQuantity).toBe(3);
    expect(summary.marketValueEur).toBe(250);
    expect(summary.totalToPayEur).toBe(200);
    expect(summary.differenceEur).toBe(-50);
    expect(summary.differenceDirection).toBe('decrease');
  });

  it('rounds per unit in cents and multiplies by quantity', () => {
    const item = itemFor(makeCard({ variants: [variantFor(4)] }), { quantity: 3 });
    const line = calculateCartLine(item, 75);
    expect(line.finalUnitEur).toBe(3);
    expect(line.lineFinalEur).toBe(9);

    const odd = itemFor(makeCard({ variants: [variantFor(10.05)] }), { quantity: 2 });
    const oddLine = calculateCartLine(odd, 75);
    expect(oddLine.finalUnitEur).toBe(7.54);
    expect(oddLine.lineFinalEur).toBe(15.08);
  });

  it('applies a per-card purchase percentage override', () => {
    const item = itemFor(makeCard({ variants: [variantFor(100)] }));
    const overridden = setCartItemPercentageOverride([item], item.id, 60)[0];
    const line = calculateCartLine(overridden, 80);
    expect(line.usesOverride).toBe(true);
    expect(line.purchasePercentage).toBe(60);
    expect(line.finalUnitEur).toBe(60);
    const cleared = setCartItemPercentageOverride([overridden], item.id, null)[0];
    expect(calculateCartLine(cleared, 80).finalUnitEur).toBe(80);
    expect(setCartItemPercentageOverride([item], item.id, 0)[0].percentageOverride).toBe(1);
    expect(setCartItemPercentageOverride([item], item.id, 150)[0].percentageOverride).toBe(100);
  });

  it('supports an optional positive condition value without calling it a market price', () => {
    const item = itemFor(makeCard({ variants: [variantFor(100)] }));
    const withCondition = setCartItemConditionValue([item], item.id, 85)[0];
    expect(withCondition.conditionValuePct).toBe(85);
    expect(calculateCartLine(withCondition, 80).finalUnitEur).toBe(68);
    expect(calculateCartLine(setCartItemConditionValue([item], item.id, null)[0], 80).finalUnitEur).toBe(80);
    expect(setCartItemConditionValue([item], item.id, 500)[0].conditionValuePct).toBeNull();
  });

  it('parses positive purchase percentages and rejects negative discounts', () => {
    expect(parsePurchasePercentage('75')).toBe(75);
    expect(parsePurchasePercentage('80,5')).toBe(80.5);
    expect(parsePurchasePercentage('100')).toBe(100);
    expect(parsePurchasePercentage('-20')).toBeNull();
    expect(parsePurchasePercentage('0')).toBeNull();
    expect(parsePurchasePercentage('101')).toBeNull();
    expect(parsePurchasePercentage('abc')).toBeNull();
    expect(parseOptionalPurchasePercentage('')).toBeNull();
    expect(parseOptionalPurchasePercentage('bad')).toBe('invalid');
    expect(parseOptionalConditionValue('')).toBeNull();
    expect(parseOptionalConditionValue('-10')).toBe('invalid');
    expect(formatPurchasePercentage(80)).toBe('80%');
    expect(formatPurchasePercentage(72.5)).toBe('72.5%');
    expect(purchasePercentageDescription(80)).toMatch(/Buying at 80% of market value/);
    expect(purchasePercentageDescription(80)).not.toContain('-');
  });

  it('parses purchase cost and handles zero cost profit percentage safely', () => {
    expect(parsePurchaseCostInput('')).toBeNull();
    expect(parsePurchaseCostInput('12,50')).toBe(12.5);
    expect(parsePurchaseCostInput('0')).toBe(0);
    expect(parsePurchaseCostInput('-1')).toBe('invalid');
    expect(parsePurchaseCostInput('abc')).toBe('invalid');

    const free = itemFor(makeCard({ variants: [variantFor(100)] }), { purchaseCostEur: 0, quantity: 2 });
    const summary = summarizeCart([free], 80);
    expect(summary.purchaseCostTotalEur).toBe(0);
    expect(summary.valueMinusCostEur).toBe(160);
    expect(summary.profitLossPct).toBeNull();
  });

  it('calculates profit and loss from purchase cost, separate from the purchase percentage', () => {
    const item = itemFor(makeCard({ variants: [variantFor(100)] }), { purchaseCostEur: 50, quantity: 2 });
    const summary = summarizeCart([item], 80);
    expect(summary.totalToPayEur).toBe(160);
    expect(summary.purchaseCostTotalEur).toBe(100);
    expect(summary.valueMinusCostEur).toBe(60);
    expect(summary.profitLossPct).toBe(60);
    const changed = setCartItemPurchaseCost([item], item.id, 90)[0];
    expect(summarizeCart([changed], 80).valueMinusCostEur).toBe(-20);
    expect(summarizeCart([changed], 80).profitLossPct).toBe(-11.11);
  });

  it('excludes uncertain cards and cards without a price from totals and profit', () => {
    const priced = itemFor(makeCard({ variants: [variantFor(100)] }), { purchaseCostEur: 20 });
    const uncertain = makeCartItem(draftFor(makeCard({ variants: [variantFor(500)] }), 'uncertain'), { quantity: 2 });
    const unpriced = itemFor(makeCard({ key: 'en:none-1', id: 'none-1', variants: [variantFor(null, 'none')] }));
    const summary = summarizeCart([priced, uncertain, unpriced], 80);
    expect(summary.cardCount).toBe(3);
    expect(summary.totalQuantity).toBe(4);
    expect(summary.pricedCards).toBe(1);
    expect(summary.unpricedCards).toBe(2);
    expect(summary.totalToPayEur).toBe(80);
    expect(uncertain.price).toBeNull();
    expect(unpriced.price).toBeNull();
    expect(calculateCartLine(uncertain, 80).finalUnitEur).toBeNull();
  });

  it('converts the total to SEK with fresh, stale and missing rates', () => {
    const fresh = convertCartToSek(200, fx(11.5));
    expect(fresh.amountSek).toBe(2300);
    expect(fresh.rateDate).toBe('2026-12-22');
    expect(fresh.stale).toBe(false);

    const stale = convertCartToSek(200, fx(11.5, true));
    expect(stale.stale).toBe(true);
    expect(stale.error).toMatch(/last saved rate/i);

    expect(convertCartToSek(200, fx(null)).amountSek).toBeNull();
    expect(convertCartToSek(200, fx(null)).rate).toBeNull();
    expect(convertCartToSek(200, null).amountSek).toBeNull();
    expect(convertCartToSek(null, fx(11.5)).amountSek).toBeNull();
  });
});

describe('Phase 19/20 Cart identity, persistence, copies and correction', () => {
  it('increases quantity for an intentional second photo of the same exact card', () => {
    const first = itemFor(makeCard(), { sourceFingerprint: 'photo-a:0:en:base4-4' });
    const second = itemFor(makeCard(), { sourceFingerprint: 'photo-b:0:en:base4-4' });
    const result = addOrIncrementCartItem([first], second);
    expect(result.status).toBe('incremented');
    expect(result.previousQuantity).toBe(1);
    expect(result.quantity).toBe(2);
    expect(result.items).toHaveLength(1);
    expect(result.items[0].quantity).toBe(2);
    expect(result.items[0].sourceFingerprints).toEqual(['photo-a:0:en:base4-4', 'photo-b:0:en:base4-4']);
  });

  it('blocks the same photograph fingerprint from being processed twice', () => {
    const first = itemFor(makeCard(), { sourceFingerprint: 'photo-a:0:en:base4-4' });
    const retry = itemFor(makeCard(), { sourceFingerprint: 'photo-a:0:en:base4-4' });
    const result = addOrIncrementCartItem([first], retry);
    expect(result.status).toBe('duplicate-source');
    expect(result.items).toBe(result.items);
    expect(result.items).toHaveLength(1);
    expect(result.items[0].quantity).toBe(1);
  });

  it('keeps a different card or exact printing as its own line', () => {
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
    const result = addOrIncrementCartItem([first], other);
    expect(result.status).toBe('added');
    expect(result.items).toHaveLength(2);
  });

  it('undoes an accidental addition or a quantity increment', () => {
    const first = itemFor(makeCard(), { sourceFingerprint: 'photo-a:0:en:base4-4' });
    const second = itemFor(makeCard(), { sourceFingerprint: 'photo-b:0:en:base4-4' });
    const added = addOrIncrementCartItem([first], second);
    const undone = undoCartAdditions(added.items, [
      { cartItemId: added.cartItemId, action: 'incremented', previousQuantity: 1, sourceFingerprint: 'photo-b:0:en:base4-4' },
    ]);
    expect(undone[0].quantity).toBe(1);
    expect(undone[0].sourceFingerprints).toEqual(['photo-a:0:en:base4-4']);
    expect(undoCartAdditions(undone, [{ cartItemId: first.id, action: 'added', previousQuantity: 0, sourceFingerprint: null }])).toEqual([]);
  });

  it('limits quantity and removes one line without touching other cards', () => {
    const first = itemFor(makeCard());
    const second = itemFor(makeCard({ key: 'en:base4-2', id: 'base4-2', name: 'Blastoise', variants: [variantFor(50, 'holo-2')] }));
    expect(setCartItemQuantity([first], first.id, 500)[0].quantity).toBe(99);
    expect(setCartItemQuantity([first], first.id, 0)[0].quantity).toBe(1);
    expect(removeCartItem([first, second], first.id).map((item) => item.id)).toEqual([second.id]);
  });

  it('sanitizes stored Cart records and migrates old negative discounts', () => {
    const legacy = {
      ...itemFor(makeCard()),
      pricingVersion: undefined,
      quantity: 500,
      condition: 'MP',
      purchaseCostEur: 12.5,
      conditionAdjustmentPct: -15,
      percentageOverride: -20,
    };
    const cleaned = sanitizeCartItem(legacy);
    expect(cleaned?.quantity).toBe(99);
    expect(cleaned?.condition).toBe('PL');
    expect(cleaned?.purchaseCostEur).toBe(12.5);
    expect(cleaned?.pricingVersion).toBe(2);
    expect(cleaned?.conditionValuePct).toBe(85);
    expect(cleaned?.percentageOverride).toBe(80);

    const uncertain = { ...makeCartItem(draftFor(makeCard(), 'uncertain')), price: { kind: 'guide', amountEur: 999, label: 'Fake', source: 'x' } };
    expect(sanitizeCartItem(uncertain)?.price).toBeNull();
    expect(sanitizeCartItem(null)).toBeNull();
    expect(sanitizeCartItem({ id: 'bad', card: { id: 'x' } })).toBeNull();
    expect(sanitizeCartItems([legacy, { broken: true }, itemFor(makeCard())])).toHaveLength(2);
  });

  it('saves positive purchase percentage settings and migrates old discount settings', () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => void map.set(key, value),
      removeItem: (key: string) => void map.delete(key),
    };
    expect(loadCartSettings(storage).purchasePercentage).toBe(100);
    const saved: CartSettings = { version: 2, purchasePercentage: 75, updatedAt: '2026-12-23T10:00:00.000Z' };
    expect(saveCartSettings(saved, storage)).toBe(true);
    expect(loadCartSettings(storage).purchasePercentage).toBe(75);
    map.set('pokescan:cart:settings:v1', JSON.stringify({ percentage: -20, updatedAt: '2026-01-01T00:00:00.000Z' }));
    expect(loadCartSettings(storage).purchasePercentage).toBe(80);
    map.set('pokescan:cart:settings:v1', JSON.stringify({ percentage: 0, updatedAt: '2026-01-01T00:00:00.000Z' }));
    expect(loadCartSettings(storage).purchasePercentage).toBe(100);
    map.set('pokescan:cart:settings:v1', '{broken');
    expect(loadCartSettings(storage).purchasePercentage).toBe(100);
    map.set('pokescan:cart:settings:v1', JSON.stringify({ version: 2, purchasePercentage: 999 }));
    expect(sanitizeCartSettings(JSON.parse(map.get('pokescan:cart:settings:v1')!)).purchasePercentage).toBe(100);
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

  it('updates image, name, set, number, language, printing and price together on correction', () => {
    const wrong = makeCartItem(draftFor(makeCard({ variants: [variantFor(190.22)] }), 'uncertain'), {
      condition: 'LP',
      quantity: 2,
      purchaseCostEur: 40,
      conditionValuePct: 85,
      percentageOverride: 60,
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
    expect(fixed.conditionValuePct).toBeNull();
    expect(fixed.condition).toBe('LP');
    expect(fixed.quantity).toBe(2);
    expect(fixed.purchaseCostEur).toBe(40);
    expect(fixed.percentageOverride).toBe(60);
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
      variants: [{ ...variantFor(null, 'no-price'), cardmarketGuide: undefined, guideTrend: null }],
    });
    const corrected = correctCartItemCard(item, candidate);
    expect(corrected.card.imageBase).toBeNull();
    expect(exactCardImageBase(corrected.card)).toBeNull();
    expect(corrected.price).toBeNull();
    expect(corrected.confidence).toBe('confirmed');
  });

  it('builds Cart items from collection entries and only auto-adds verified cards', () => {
    const build = (confidence: 'verified' | 'uncertain') =>
      buildCollectionEntry({
        photoJobId: 'job-1',
        cardIndex: 0,
        fingerprint: `fp:0:en:base4-4`,
        capturedAt: '2026-12-23T10:00:00.000Z',
        source: 'photo',
        confidence,
        card: makeCard(),
        variant: makeCard().variants[0],
        condition: 'NM',
        imageDataUrl: 'data:image/jpeg;base64,abc',
      });
    const verified = build('verified');
    const draft = cartDraftFromCollectionEntry(verified);
    expect(draft?.price?.kind).toBe('guide');
    const item = buildCartItemFromCollectionEntry(verified);
    expect(item?.confidence).toBe('verified');
    const auto = buildAutoCartItemFromCollectionEntry(verified, 'job-1', 'fp-auto');
    expect(auto?.source).toBe('photo');
    expect(auto?.sourceId).toBe('job-1');
    expect(auto?.sourceFingerprints).toEqual(['fp-auto']);
    expect(auto?.price?.label).toBe('Cardmarket Price Guide trend');

    const uncertain = build('uncertain');
    expect(uncertain.price).toBeNull();
    expect(buildAutoCartItemFromCollectionEntry(uncertain, 'job-1', 'fp-u')).toBeNull();
    expect(buildCartItemFromCollectionEntry(uncertain)?.price).toBeNull();
  });
});
