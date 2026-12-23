import type {
  ConditionCode,
  ExchangeRate,
  IdentifiedCard,
  LanguageCode,
  VariantOption,
} from '@/types';
import type { ExchangeRateResult } from '@/lib/currency';
import type { CollectionEntry, CollectionPrice } from '@/lib/collection';
import { LANGUAGES, languageLabel } from '@/data/languages';
import { collectionPriceFor } from '@/lib/collection';
import { convertEurToSek } from '@/lib/calculator';
import { pickDefaultVariant } from '@/lib/bulkScan';
import { variantLabel } from '@/lib/variants';
import {
  CART_STORE,
  openDatabase,
  requestToPromise,
  transactionToPromise,
} from '@/lib/localDb';

/**
 * The Cart is a separate buying plan. It is never the permanent collection:
 * adding, changing or removing a Cart item does not touch IndexedDB collection
 * records or scan history.
 */
export type CartConditionCode = 'NM' | 'EX' | 'GD' | 'LP' | 'PL' | 'PO';
export type CartConfidence = 'verified' | 'confirmed' | 'uncertain';
export type CartSource = 'photo' | 'collection' | 'bulk' | 'manual';

export interface CartConditionDef {
  code: CartConditionCode;
  label: string;
  description: string;
}

/** Conditions requested for the Cart. PL is the stored code for Played. */
export const CART_CONDITIONS: CartConditionDef[] = [
  { code: 'NM', label: 'Near Mint', description: 'Almost no visible wear.' },
  { code: 'EX', label: 'Excellent', description: 'Minor wear or small edge marks.' },
  { code: 'GD', label: 'Good', description: 'Light edge wear or surface marks.' },
  { code: 'LP', label: 'Light Played', description: 'Noticeable edge wear or scratches.' },
  { code: 'PL', label: 'Played', description: 'Heavy wear, creases or strong edge damage.' },
  { code: 'PO', label: 'Poor', description: 'Major damage, tears or heavy creasing.' },
];

const CART_CONDITION_BY_CODE = Object.fromEntries(
  CART_CONDITIONS.map((item) => [item.code, item])
) as Record<CartConditionCode, CartConditionDef>;

/** Stored constants use MP for Played in older code. The Cart shows and stores PL. */
export function normalizeCartCondition(code: string | null | undefined): CartConditionCode {
  if (code === 'MP' || code === 'PL') return 'PL';
  if (code === 'NM' || code === 'EX' || code === 'GD' || code === 'LP' || code === 'PO') return code;
  return 'NM';
}

export function cartConditionLabel(code: string | null | undefined): string {
  const normalized = normalizeCartCondition(code);
  return `${CART_CONDITION_BY_CODE[normalized].label} (${normalized})`;
}

export interface CartPriceSnapshot {
  kind: 'guide' | 'manual';
  amountEur: number;
  label: string;
  source: string;
  updatedAt: string | null;
  caveat: string;
}

export interface CartItem {
  id: string;
  addedAt: string;
  updatedAt: string;
  source: CartSource;
  sourceId: string | null;
  /** Full exact catalogue record. The image and price always come from this record. */
  card: IdentifiedCard;
  variantId: string;
  variantLabel: string;
  condition: CartConditionCode;
  confidence: CartConfidence;
  /** Null when the printing is uncertain or no verified guide value exists. */
  price: CartPriceSnapshot | null;
  quantity: number;
  /** What the user paid per card, in EUR. Null means not entered. */
  purchaseCostEur: number | null;
  /** User-defined condition adjustment in percent. Null means no adjustment. */
  conditionAdjustmentPct: number | null;
  /** Null uses the cart-wide percentage; a number overrides it for this card. */
  percentageOverride: number | null;
  note: string | null;
}

export interface CartDraft {
  card: IdentifiedCard;
  variant: VariantOption;
  confidence: CartConfidence;
  condition?: ConditionCode | CartConditionCode;
  source: CartSource;
  sourceId?: string | null;
  /** Price already calculated from an exact collection entry, when available. */
  price?: CollectionPrice | null;
  note?: string | null;
}

export interface CartItemOverrides {
  condition?: CartConditionCode;
  quantity?: number;
  purchaseCostEur?: number | null;
  conditionAdjustmentPct?: number | null;
  percentageOverride?: number | null;
}

export interface CartSettings {
  /** Cart-wide signed percentage. Negative lowers prices; positive raises them. */
  percentage: number;
  updatedAt: string;
}

export interface CartLineCalculation {
  hasPrice: boolean;
  referenceEur: number | null;
  conditionAdjustmentPct: number;
  conditionAdjustedEur: number | null;
  conditionDifferenceEur: number | null;
  effectivePct: number;
  usesOverride: boolean;
  percentageAdjustmentEur: number | null;
  finalUnitEur: number | null;
  unitDifferenceEur: number | null;
  lineReferenceEur: number | null;
  lineFinalEur: number | null;
  lineDifferenceEur: number | null;
  lineQuantity: number;
  linePurchaseCostEur: number | null;
  lineProfitLossEur: number | null;
  profitLossPct: number | null;
}

export type CartDifferenceDirection = 'increase' | 'decrease' | 'none' | 'unavailable';

export interface CartSummary {
  cardCount: number;
  totalQuantity: number;
  pricedCards: number;
  unpricedCards: number;
  pricedQuantity: number;
  unpricedQuantity: number;
  /** Sum of reference prices × quantity, before any adjustment. Null when no item has a price. */
  originalTotalEur: number | null;
  /** Sum of adjusted prices × quantity. Null when no item has a price. */
  adjustedTotalEur: number | null;
  differenceEur: number | null;
  differenceDirection: CartDifferenceDirection;
  purchaseCostTotalEur: number | null;
  costedItems: number;
  missingCostItems: number;
  /** Value of priced items after adjustments. */
  estimatedValueEur: number | null;
  valueMinusCostEur: number | null;
  profitLossPct: number | null;
}

export interface CartSekSummary {
  amountSek: number | null;
  rate: number | null;
  rateDate: string | null;
  fetchedAt: string | null;
  source: string | null;
  stale: boolean;
  error: string | null;
}

export const CART_SETTINGS_KEY = 'pokescan:cart:settings:v1';

const round2 = (value: number): number => Math.round(value * 100) / 100;
const toCents = (value: number): number => Math.round(value * 100);

export function makeCartId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `cart-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Accept a signed percentage from -90 to 100 with up to two decimals.
 * Negative lowers the price; positive raises it. Empty input is not valid here.
 */
export function parseSignedPercentage(input: string): number | null {
  const trimmed = input.trim().replace(',', '.');
  if (!/^[+-]?\d{1,3}(\.\d{1,2})?$/.test(trimmed)) return null;
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value < -90 || value > 100) return null;
  return Object.is(value, -0) ? 0 : value;
}

/** Empty optional adjustment input means "no adjustment". */
export function parseOptionalSignedPercentage(input: string): number | null | 'invalid' {
  if (!input.trim()) return null;
  return parseSignedPercentage(input) ?? 'invalid';
}

/** Purchase cost per card: empty means not entered; zero is allowed but has no profit percentage. */
export function parsePurchaseCostInput(input: string): number | null | 'invalid' {
  const trimmed = input.trim().replace(',', '.');
  if (!trimmed) return null;
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(trimmed)) return 'invalid';
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value < 0) return 'invalid';
  return round2(value);
}

export function formatAdjustmentPercent(pct: number): string {
  if (!Number.isFinite(pct) || pct === 0) return '0%';
  return `${pct > 0 ? '+' : ''}${Number.isInteger(pct) ? pct : pct.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')}%`;
}

export function adjustmentDirection(pct: number): string {
  if (!Number.isFinite(pct) || pct === 0) return 'No percentage adjustment';
  return pct < 0
    ? `Prices decrease by ${Math.abs(pct)}%`
    : `Prices increase by ${pct}%`;
}

export function cartIdentityKey(card: Pick<IdentifiedCard, 'key' | 'language' | 'id'>, variantId: string): string {
  return `${card.language}:${card.id}|${variantId}`;
}

function validVariant(card: IdentifiedCard, variantId?: string | null): VariantOption | null {
  if (variantId) {
    const exact = card.variants.find((variant) => variant.id === variantId);
    if (exact) return exact;
  }
  return pickDefaultVariant(card, null) ?? card.variants[0] ?? null;
}

function toPriceSnapshot(price: CollectionPrice | null): CartPriceSnapshot | null {
  if (!price) return null;
  if (price.kind !== 'guide' && price.kind !== 'manual') return null;
  if (!Number.isFinite(price.amountEur) || price.amountEur <= 0) return null;
  return {
    kind: price.kind,
    amountEur: round2(price.amountEur),
    label: price.label,
    source: price.source,
    updatedAt: price.updatedAt,
    caveat: price.caveat,
  };
}

/**
 * Price snapshot for one exact printing. Uncertain cards never receive a price.
 * Guide values keep their existing Price Guide label; they are never renamed
 * to Lowest Listing.
 */
export function cartPriceSnapshot(
  card: IdentifiedCard,
  variant: VariantOption,
  condition: ConditionCode | CartConditionCode,
  confidence: CartConfidence
): CartPriceSnapshot | null {
  if (confidence === 'uncertain') return null;
  const conditionCode = normalizeCartCondition(condition) as ConditionCode;
  return toPriceSnapshot(collectionPriceFor(card, variant, conditionCode));
}

export function makeCartItem(draft: CartDraft, overrides: CartItemOverrides = {}, now: string = new Date().toISOString()): CartItem {
  const condition = overrides.condition ?? normalizeCartCondition(draft.condition);
  const confidence = draft.confidence;
  let price =
    confidence === 'uncertain'
      ? null
      : draft.price
        ? toPriceSnapshot(draft.price)
        : cartPriceSnapshot(draft.card, draft.variant, condition, confidence);
  if (confidence !== 'uncertain' && !price) {
    price = cartPriceSnapshot(draft.card, draft.variant, condition, confidence);
  }
  if (confidence === 'uncertain') price = null;
  const rawQuantity = overrides.quantity ?? 1;
  const quantity = Number.isFinite(rawQuantity) ? Math.min(99, Math.max(1, Math.trunc(rawQuantity))) : 1;
  const cost = overrides.purchaseCostEur;
  const purchaseCostEur =
    cost == null || !Number.isFinite(cost) || cost < 0 ? null : round2(cost);
  const condAdj = overrides.conditionAdjustmentPct;
  const conditionAdjustmentPct =
    condAdj == null || !Number.isFinite(condAdj) || condAdj === 0
      ? null
      : Math.min(100, Math.max(-90, condAdj));
  const override = overrides.percentageOverride;
  const percentageOverride =
    override == null || !Number.isFinite(override) ? null : Math.min(100, Math.max(-90, override));
  return {
    id: makeCartId(),
    addedAt: now,
    updatedAt: now,
    source: draft.source,
    sourceId: draft.sourceId ?? null,
    card: draft.card,
    variantId: draft.variant.id,
    variantLabel: variantLabel(draft.variant),
    condition,
    confidence,
    price,
    quantity,
    purchaseCostEur,
    conditionAdjustmentPct,
    percentageOverride,
    note: draft.note ?? null,
  };
}

export function cartDraftFromCollectionEntry(entry: CollectionEntry): CartDraft | null {
  const variant = validVariant(entry.card, entry.variantId);
  if (!variant) return null;
  return {
    card: entry.card,
    variant,
    confidence: entry.confidence === 'uncertain' ? 'uncertain' : entry.confidence,
    condition: normalizeCartCondition(entry.condition),
    source: 'collection',
    sourceId: entry.id,
    price: entry.price,
    note: entry.note,
  };
}

export function buildCartItemFromCollectionEntry(
  entry: CollectionEntry,
  overrides: CartItemOverrides = {},
  now: string = new Date().toISOString()
): CartItem | null {
  const draft = cartDraftFromCollectionEntry(entry);
  if (!draft) return null;
  // Keep the exact printing that the collection entry selected when possible.
  const variant = validVariant(entry.card, entry.variantId) ?? draft.variant;
  const condition = normalizeCartCondition(overrides.condition ?? entry.condition) as ConditionCode;
  const fallbackPrice =
    entry.confidence === 'uncertain'
      ? null
      : entry.price ?? collectionPriceFor(entry.card, variant, condition);
  return makeCartItem({ ...draft, variant, price: fallbackPrice }, overrides, now);
}

/**
 * Add one item, but never create a duplicate line for the same exact card and
 * printing. Quantity changes are intentional and happen only in the Cart.
 */
export function addCartItem(
  items: CartItem[],
  item: CartItem
): { items: CartItem[]; added: boolean; duplicateOf: string | null } {
  const key = cartIdentityKey(item.card, item.variantId);
  const existing = items.find((current) => cartIdentityKey(current.card, current.variantId) === key);
  if (existing) return { items, added: false, duplicateOf: existing.id };
  return { items: [...items, item], added: true, duplicateOf: null };
}

export function removeCartItem(items: CartItem[], id: string): CartItem[] {
  return items.filter((item) => item.id !== id);
}

export function updateCartItem(
  items: CartItem[],
  id: string,
  patch: Partial<CartItem>,
  now: string = new Date().toISOString()
): CartItem[] {
  return items.map((item) => (item.id === id ? { ...item, ...patch, updatedAt: now } : item));
}

export function setCartItemQuantity(items: CartItem[], id: string, quantity: number, now?: string): CartItem[] {
  if (!Number.isFinite(quantity)) return items;
  const next = Math.min(99, Math.max(1, Math.trunc(quantity)));
  return updateCartItem(items, id, { quantity: next }, now);
}

/** Changing condition never invents a condition price. Only a user-defined adjustment changes the value. */
export function setCartItemCondition(
  items: CartItem[],
  id: string,
  condition: CartConditionCode | ConditionCode,
  now?: string
): CartItem[] {
  return updateCartItem(items, id, { condition: normalizeCartCondition(condition) }, now);
}

export function setCartItemConditionAdjustment(
  items: CartItem[],
  id: string,
  pct: number | null,
  now?: string
): CartItem[] {
  const value = pct == null || !Number.isFinite(pct) || pct === 0 ? null : Math.min(100, Math.max(-90, pct));
  return updateCartItem(items, id, { conditionAdjustmentPct: value }, now);
}

export function setCartItemPercentageOverride(
  items: CartItem[],
  id: string,
  pct: number | null,
  now?: string
): CartItem[] {
  const value = pct == null || !Number.isFinite(pct) ? null : Math.min(100, Math.max(-90, pct));
  return updateCartItem(items, id, { percentageOverride: value }, now);
}

export function setCartItemPurchaseCost(
  items: CartItem[],
  id: string,
  costEur: number | null,
  now?: string
): CartItem[] {
  const value = costEur == null || !Number.isFinite(costEur) || costEur < 0 ? null : round2(costEur);
  return updateCartItem(items, id, { purchaseCostEur: value }, now);
}

/**
 * Replace one wrong identification with the exact catalogue card the user
 * chose. Image base, name, set, number, language, variant and price reference
 * update together. The old price and old image are never kept as fallback.
 */
export function correctCartItemCard(
  item: CartItem,
  candidate: IdentifiedCard,
  now: string = new Date().toISOString()
): CartItem {
  const variant = pickDefaultVariant(candidate, null) ?? candidate.variants[0];
  if (!variant) {
    return {
      ...item,
      card: { ...candidate, imageBase: candidate.imageBase ?? null },
      variantId: '',
      variantLabel: 'Printing not confirmed',
      confidence: 'confirmed',
      price: null,
      conditionAdjustmentPct: null,
      note: 'Corrected by you in Cart. No price is available for this printing.',
      updatedAt: now,
    };
  }
  const conditionCode = normalizeCartCondition(item.condition) as ConditionCode;
  const price = toPriceSnapshot(collectionPriceFor(candidate, variant, conditionCode));
  return {
    ...item,
    card: candidate,
    variantId: variant.id,
    variantLabel: variantLabel(variant),
    confidence: 'confirmed',
    price,
    conditionAdjustmentPct: null,
    note: 'Corrected by you in Cart.',
    updatedAt: now,
  };
}

/** Per-card price breakdown. All money math uses integer cents. */
export function calculateCartLine(item: CartItem, globalPct: number): CartLineCalculation {
  const quantity = Math.min(99, Math.max(1, Math.trunc(item.quantity || 1)));
  const conditionAdjustmentPct = item.conditionAdjustmentPct ?? 0;
  const effectivePct = item.percentageOverride ?? globalPct;
  const usesOverride = item.percentageOverride != null;
  const referenceCents = item.price ? toCents(item.price.amountEur) : null;
  const condCents =
    referenceCents != null ? Math.round((referenceCents * (100 + conditionAdjustmentPct)) / 100) : null;
  const finalCents = condCents != null ? Math.round((condCents * (100 + effectivePct)) / 100) : null;
  const referenceEur = referenceCents != null ? referenceCents / 100 : null;
  const conditionAdjustedEur = condCents != null ? condCents / 100 : null;
  const finalUnitEur = finalCents != null ? finalCents / 100 : null;
  const lineReferenceCents = referenceCents != null ? referenceCents * quantity : null;
  const lineFinalCents = finalCents != null ? finalCents * quantity : null;
  const costCents = item.purchaseCostEur != null ? toCents(item.purchaseCostEur) * quantity : null;
  const lineProfitCents =
    lineFinalCents != null && costCents != null ? lineFinalCents - costCents : null;
  const profitLossPct =
    lineProfitCents != null && costCents != null && costCents > 0
      ? round2((lineProfitCents / costCents) * 100)
      : null;
  return {
    hasPrice: finalCents != null,
    referenceEur,
    conditionAdjustmentPct,
    conditionAdjustedEur,
    conditionDifferenceEur:
      condCents != null && referenceCents != null ? (condCents - referenceCents) / 100 : null,
    effectivePct,
    usesOverride,
    percentageAdjustmentEur:
      finalCents != null && condCents != null ? (finalCents - condCents) / 100 : null,
    finalUnitEur,
    unitDifferenceEur:
      finalCents != null && referenceCents != null ? (finalCents - referenceCents) / 100 : null,
    lineReferenceEur: lineReferenceCents != null ? lineReferenceCents / 100 : null,
    lineFinalEur: lineFinalCents != null ? lineFinalCents / 100 : null,
    lineDifferenceEur:
      lineFinalCents != null && lineReferenceCents != null ? (lineFinalCents - lineReferenceCents) / 100 : null,
    lineQuantity: quantity,
    linePurchaseCostEur: costCents != null ? costCents / 100 : null,
    lineProfitLossEur: lineProfitCents != null ? lineProfitCents / 100 : null,
    profitLossPct,
  };
}

export function summarizeCart(items: CartItem[], globalPct: number): CartSummary {
  const cardCount = items.length;
  let totalQuantity = 0;
  let pricedCards = 0;
  let pricedQuantity = 0;
  let originalCents = 0;
  let adjustedCents = 0;
  let hasPriced = false;
  let costCents = 0;
  let costedItems = 0;

  for (const item of items) {
    const line = calculateCartLine(item, globalPct);
    totalQuantity += line.lineQuantity;
    if (line.lineReferenceEur != null && line.lineFinalEur != null) {
      hasPriced = true;
      pricedCards += 1;
      pricedQuantity += line.lineQuantity;
      originalCents += toCents(line.lineReferenceEur);
      adjustedCents += toCents(line.lineFinalEur);
    }
    if (item.purchaseCostEur != null) {
      costedItems += 1;
      costCents += toCents(item.purchaseCostEur) * line.lineQuantity;
    }
  }

  const originalTotalEur = hasPriced ? originalCents / 100 : null;
  const adjustedTotalEur = hasPriced ? adjustedCents / 100 : null;
  const differenceEur = hasPriced ? (adjustedCents - originalCents) / 100 : null;
  const differenceDirection: CartDifferenceDirection =
    differenceEur == null ? 'unavailable' : differenceEur > 0 ? 'increase' : differenceEur < 0 ? 'decrease' : 'none';
  const purchaseCostTotalEur = costedItems > 0 ? costCents / 100 : null;
  const valueMinusCostEur =
    adjustedTotalEur != null && purchaseCostTotalEur != null
      ? round2(adjustedTotalEur - purchaseCostTotalEur)
      : null;
  const profitLossPct =
    valueMinusCostEur != null && purchaseCostTotalEur != null && purchaseCostTotalEur > 0
      ? round2((valueMinusCostEur / purchaseCostTotalEur) * 100)
      : null;

  return {
    cardCount,
    totalQuantity,
    pricedCards,
    unpricedCards: cardCount - pricedCards,
    pricedQuantity,
    unpricedQuantity: totalQuantity - pricedQuantity,
    originalTotalEur,
    adjustedTotalEur,
    differenceEur,
    differenceDirection,
    purchaseCostTotalEur,
    costedItems,
    missingCostItems: cardCount - costedItems,
    estimatedValueEur: adjustedTotalEur,
    valueMinusCostEur,
    profitLossPct,
  };
}

/** Convert the adjusted EUR total to SEK only with a real loaded rate. */
export function convertCartToSek(totalEur: number | null, fx: ExchangeRateResult | null): CartSekSummary {
  if (!fx || !fx.rate) {
    return {
      amountSek: null,
      rate: null,
      rateDate: null,
      fetchedAt: null,
      source: null,
      stale: Boolean(fx?.stale),
      error: fx?.error ?? 'The exchange rate has not loaded yet.',
    };
  }
  const amountSek = totalEur != null ? convertEurToSek(totalEur, fx.rate.rate) : null;
  return {
    amountSek,
    rate: fx.rate.rate,
    rateDate: fx.rate.rateDate,
    fetchedAt: fx.rate.fetchedAt,
    source: fx.rate.source,
    stale: fx.stale,
    error: fx.error,
  };
}

function sanitizePrice(raw: unknown): CartPriceSnapshot | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Partial<CartPriceSnapshot>;
  if (value.kind !== 'guide' && value.kind !== 'manual') return null;
  if (typeof value.amountEur !== 'number' || !Number.isFinite(value.amountEur) || value.amountEur <= 0) return null;
  if (typeof value.source !== 'string' || !value.source) return null;
  return {
    kind: value.kind,
    amountEur: round2(value.amountEur),
    label: typeof value.label === 'string' && value.label ? value.label : 'Cardmarket Price Guide trend',
    source: value.source,
    updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : null,
    caveat: typeof value.caveat === 'string' ? value.caveat : '',
  };
}

function optionalPercent(value: unknown): number | null {
  if (value == null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (value === 0) return null;
  return Math.min(100, Math.max(-90, value));
}

function cleanString(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

/** Validate one stored Cart item. Broken records are dropped instead of shown as wrong data. */
export function sanitizeCartItem(raw: unknown): CartItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Partial<CartItem> & { card?: Partial<IdentifiedCard> };
  if (typeof value.id !== 'string' || !value.id) return null;
  const card = value.card;
  if (!card || typeof card !== 'object') return null;
  if (typeof card.id !== 'string' || !card.id || typeof card.name !== 'string' || !card.name) return null;
  if (typeof card.localId !== 'string' || !card.localId) return null;
  if (typeof card.setId !== 'string' || typeof card.setName !== 'string') return null;
  if (typeof card.language !== 'string') return null;
  const language = card.language as LanguageCode;
  if (!LANGUAGES.some((item) => item.code === language)) return null;
  const cleanCard: IdentifiedCard = {
    ...(card as IdentifiedCard),
    key: typeof card.key === 'string' && card.key ? card.key : `${language}:${card.id}`,
    language,
    tcgdexLanguage: card.tcgdexLanguage ?? 'en',
    imageBase: typeof card.imageBase === 'string' && card.imageBase ? card.imageBase : null,
    setOfficial: card.setOfficial ?? null,
    setTotal: card.setTotal ?? null,
    rarity: card.rarity ?? null,
    category: card.category ?? null,
    variants: Array.isArray(card.variants) ? card.variants : [],
    matchScore: typeof card.matchScore === 'number' ? card.matchScore : 0,
    matchReasons: Array.isArray(card.matchReasons) ? card.matchReasons : [],
    confidence: card.confidence === 'high' || card.confidence === 'medium' ? card.confidence : 'low',
  };
  const confidence: CartConfidence =
    value.confidence === 'confirmed' || value.confidence === 'uncertain' ? value.confidence : 'verified';
  const quantityRaw = typeof value.quantity === 'number' && Number.isFinite(value.quantity) ? Math.trunc(value.quantity) : 1;
  const purchaseCostEur =
    typeof value.purchaseCostEur === 'number' && Number.isFinite(value.purchaseCostEur) && value.purchaseCostEur >= 0
      ? round2(value.purchaseCostEur)
      : null;
  return {
    id: value.id,
    addedAt: typeof value.addedAt === 'string' ? value.addedAt : new Date().toISOString(),
    updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : new Date().toISOString(),
    source: value.source === 'photo' || value.source === 'bulk' || value.source === 'manual' ? value.source : 'collection',
    sourceId: cleanString(value.sourceId),
    card: cleanCard,
    variantId: typeof value.variantId === 'string' ? value.variantId : '',
    variantLabel: typeof value.variantLabel === 'string' && value.variantLabel ? value.variantLabel : 'Printing not confirmed',
    condition: normalizeCartCondition(value.condition),
    confidence,
    price: confidence === 'uncertain' ? null : sanitizePrice(value.price),
    quantity: Math.min(99, Math.max(1, quantityRaw)),
    purchaseCostEur,
    conditionAdjustmentPct: optionalPercent(value.conditionAdjustmentPct),
    percentageOverride: optionalPercent(value.percentageOverride),
    note: cleanString(value.note),
  };
}

export function sanitizeCartItems(raw: unknown[]): CartItem[] {
  const items: CartItem[] = [];
  for (const record of raw) {
    const item = sanitizeCartItem(record);
    if (item) items.push(item);
  }
  return items.sort((a, b) => (a.addedAt < b.addedAt ? -1 : a.addedAt > b.addedAt ? 1 : 0));
}

export function sanitizeCartSettings(raw: unknown): CartSettings {
  const fallback: CartSettings = { percentage: 0, updatedAt: new Date().toISOString() };
  if (!raw || typeof raw !== 'object') return fallback;
  const value = raw as Partial<CartSettings>;
  const percentage =
    typeof value.percentage === 'number' && Number.isFinite(value.percentage)
      ? Math.min(100, Math.max(-90, value.percentage))
      : 0;
  return {
    percentage,
    updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : fallback.updatedAt,
  };
}

type CartStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function defaultStorage(): CartStorage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  } catch {
    // Private browsing can block localStorage access.
  }
  return null;
}

export function loadCartSettings(storage: CartStorage | null = defaultStorage()): CartSettings {
  if (!storage) return { percentage: 0, updatedAt: new Date().toISOString() };
  try {
    const raw = storage.getItem(CART_SETTINGS_KEY);
    if (!raw) return { percentage: 0, updatedAt: new Date().toISOString() };
    return sanitizeCartSettings(JSON.parse(raw) as unknown);
  } catch {
    return { percentage: 0, updatedAt: new Date().toISOString() };
  }
}

export function saveCartSettings(settings: CartSettings, storage: CartStorage | null = defaultStorage()): boolean {
  if (!storage) return false;
  try {
    storage.setItem(CART_SETTINGS_KEY, JSON.stringify(sanitizeCartSettings(settings)));
    return true;
  } catch {
    return false;
  }
}

export async function listCartItems(): Promise<CartItem[]> {
  try {
    const db = await openDatabase();
    try {
      const transaction = db.transaction(CART_STORE, 'readonly');
      const records = await requestToPromise(
        transaction.objectStore(CART_STORE).getAll() as IDBRequest<unknown[]>
      );
      return sanitizeCartItems(records);
    } finally {
      db.close();
    }
  } catch {
    return [];
  }
}

/** Save the whole Cart in one transaction so a refresh always sees one complete list. */
export async function replaceCartItems(items: CartItem[]): Promise<void> {
  const db = await openDatabase();
  try {
    const transaction = db.transaction(CART_STORE, 'readwrite');
    const store = transaction.objectStore(CART_STORE);
    store.clear();
    for (const item of items) store.put(item);
    await transactionToPromise(transaction, 'Could not save the Cart in this browser.');
  } finally {
    db.close();
  }
}

/** A short label for the exact identity, used in Cart rows and tests. */
export function cartIdentityLine(item: CartItem): string {
  const number = item.card.setOfficial != null ? `${item.card.localId}/${item.card.setOfficial}` : item.card.localId;
  return `${item.card.setName} · ${number} · ${languageLabel(item.card.language)}`;
}

export function cartExchangeMeta(rate: ExchangeRate | null): string {
  if (!rate) return 'Exchange rate unavailable';
  return `${rate.source} · rate date ${rate.rateDate}`;
}
