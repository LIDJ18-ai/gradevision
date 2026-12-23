import type {
  ConditionCode,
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
  defaultRarityLabel,
  finishChoiceForCard,
  finishChoiceLabelForVariant,
  finishDisplayLabel,
  matchingVariantForCorrection,
  normalizeRarityLabel,
} from '@/lib/cardAttributes';
import {
  CART_STORE,
  openDatabase,
  requestToPromise,
  transactionToPromise,
} from '@/lib/localDb';

/**
 * The Cart is a separate buying plan. It is never the permanent collection:
 * adding, changing or removing a Cart item does not touch collection records.
 */
export type CartConditionCode = 'NM' | 'EX' | 'GD' | 'LP' | 'PL' | 'PO';
export type CartConfidence = 'verified' | 'confirmed' | 'uncertain';
export type CartSource = 'photo' | 'collection' | 'bulk' | 'manual';

export interface CartConditionDef {
  code: CartConditionCode;
  label: string;
  description: string;
}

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

export function normalizeCartCondition(code: string | null | undefined): CartConditionCode {
  if (code === 'MP' || code === 'PL') return 'PL';
  if (code === 'NM' || code === 'EX' || code === 'GD' || code === 'LP' || code === 'PO') return code;
  return 'NM';
}

export function cartConditionLabel(code: string | null | undefined): string {
  const normalized = normalizeCartCondition(code);
  return `${CART_CONDITION_BY_CODE[normalized].label} (${normalized})`;
}

export const DEFAULT_PURCHASE_PERCENTAGE = 100;
export const PURCHASE_PERCENTAGE_PRESETS = [50, 60, 65, 70, 75, 80, 85, 90, 95, 100];

export interface CartPriceSnapshot {
  kind: 'guide' | 'manual';
  amountEur: number;
  label: string;
  source: string;
  updatedAt: string | null;
  caveat: string;
  /** True only when the guide value belongs to the selected finish printing. */
  finishMatched?: boolean;
  /** Clear explanation when the reference price may not represent the selected finish. */
  finishNote?: string | null;
}

export interface CartItem {
  id: string;
  addedAt: string;
  updatedAt: string;
  /** Version 2 means percentages are positive purchase percentages, not discounts. */
  pricingVersion: 2;
  source: CartSource;
  sourceId: string | null;
  /** Photo fingerprints already used to add copies. Blocks repeated processing of one photo. */
  sourceFingerprints: string[];
  /** Full exact catalogue record. The image and price always come from this record. */
  card: IdentifiedCard;
  variantId: string;
  variantLabel: string;
  /** Catalogue rarity (C, U, R, RR, AR, SR, UR, ...). Separate from finish. */
  rarityLabel: string | null;
  condition: CartConditionCode;
  confidence: CartConfidence;
  /** Null when the printing is uncertain or no verified guide value exists. */
  price: CartPriceSnapshot | null;
  quantity: number;
  /** What the user paid per card, in EUR. Null means not entered. */
  purchaseCostEur: number | null;
  /** Optional user-defined condition value, positive percent of market reference. Null means 100%. */
  conditionValuePct: number | null;
  /** Null uses the cart-wide purchase percentage. A number 1–100 overrides it for this card. */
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
  sourceFingerprint?: string | null;
  price?: CollectionPrice | null;
  note?: string | null;
  rarityLabel?: string | null;
  /** Optional finish choice from the finish selector (exact printing id or a standard choice). */
  finishChoice?: string | null;
}

export interface CartItemOverrides {
  condition?: CartConditionCode;
  quantity?: number;
  purchaseCostEur?: number | null;
  conditionValuePct?: number | null;
  percentageOverride?: number | null;
  source?: CartSource;
  sourceId?: string | null;
  sourceFingerprint?: string | null;
}

export interface CartSettings {
  version: 2;
  /** Positive purchase percentage: 100 pays full market value, 75 pays 75%. */
  purchasePercentage: number;
  updatedAt: string;
}

export interface CartLineCalculation {
  hasPrice: boolean;
  marketUnitEur: number | null;
  conditionValuePct: number;
  conditionValueEur: number | null;
  conditionDifferenceEur: number | null;
  purchasePercentage: number;
  usesOverride: boolean;
  percentageDifferenceEur: number | null;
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
  /** Market value before purchase percentage. Null when no item has a price. */
  marketValueEur: number | null;
  /** Total to pay after purchase percentage. Null when no item has a price. */
  totalToPayEur: number | null;
  /** Alias kept for existing callers. */
  originalTotalEur: number | null;
  /** Alias kept for existing callers. */
  adjustedTotalEur: number | null;
  differenceEur: number | null;
  differenceDirection: CartDifferenceDirection;
  purchaseCostTotalEur: number | null;
  costedItems: number;
  missingCostItems: number;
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

export interface AddCartResult {
  items: CartItem[];
  status: 'added' | 'incremented' | 'duplicate-source';
  cartItemId: string;
  quantity: number;
  previousQuantity: number;
}

export interface CartUndoAction {
  cartItemId: string;
  action: 'added' | 'incremented';
  previousQuantity: number;
  sourceFingerprint: string | null;
}

export const CART_SETTINGS_KEY = 'pokescan:cart:settings:v1';

const round2 = (value: number): number => Math.round(value * 100) / 100;
const toCents = (value: number): number => Math.round(value * 100);
const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

export function makeCartId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `cart-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Parse a positive purchase percentage from 1 to 100 with up to two decimals.
 * Negative discount values are not accepted. The main Cart uses this number.
 */
export function parsePurchasePercentage(input: string): number | null {
  const trimmed = input.trim().replace(',', '.');
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(trimmed)) return null;
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value <= 0 || value > 100) return null;
  return value;
}

/** Empty override input means "use the cart percentage". */
export function parseOptionalPurchasePercentage(input: string): number | null | 'invalid' {
  if (!input.trim()) return null;
  return parsePurchasePercentage(input) ?? 'invalid';
}

/** Optional condition value: empty means 100% of the reference. Only positive values are accepted. */
export function parseOptionalConditionValue(input: string): number | null | 'invalid' {
  if (!input.trim()) return null;
  return parsePurchasePercentage(input) ?? 'invalid';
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

export function formatPurchasePercentage(pct: number): string {
  if (!Number.isFinite(pct)) return '—';
  return `${Number.isInteger(pct) ? pct : pct.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')}%`;
}

export function purchasePercentageDescription(pct: number): string {
  return `Buying at ${formatPurchasePercentage(pct)} of market value`;
}

export function cartIdentityKey(card: Pick<IdentifiedCard, 'key' | 'language' | 'id'>, variantId: string): string {
  return `${card.language}:${card.id}|${variantId}`;
}

export function cartIdentityLine(item: CartItem): string {
  const number = item.card.setOfficial != null ? `${item.card.localId}/${item.card.setOfficial}` : item.card.localId;
  return `${item.card.setName} · ${number} · ${languageLabel(item.card.language)}`;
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
  const snapshot = toPriceSnapshot(collectionPriceFor(card, variant, conditionCode));
  if (!snapshot) return null;
  return {
    ...snapshot,
    finishMatched: true,
    finishNote: `Matches selected finish: ${finishChoiceLabelForVariant(variant)}.`,
  };
}

/**
 * Finish-aware price reference. Uses the exact printing price only when a
 * reliable guide value exists for the selected finish. Otherwise shows the
 * available reference transparently with a caveat. Never invents a value.
 */
export function priceSnapshotForFinish(
  card: IdentifiedCard,
  variantId: string,
  variantLabelFallback: string | null | undefined,
  condition: ConditionCode | CartConditionCode,
  confidence: CartConfidence
): CartPriceSnapshot | null {
  if (confidence === 'uncertain') return null;
  const conditionCode = normalizeCartCondition(condition) as ConditionCode;
  const choice = finishChoiceForCard(card, variantId, variantLabelFallback);
  const exactVariant = choice.exact ? card.variants.find((variant) => variant.id === choice.value) ?? null : null;
  if (exactVariant) {
    const exact = toPriceSnapshot(collectionPriceFor(card, exactVariant, conditionCode));
    if (exact) {
      return {
        ...exact,
        finishMatched: true,
        finishNote: `Matches selected finish: ${choice.label}.`,
      };
    }
  }
  // The exact finish has no separate verified guide price. Show an available
  // reference and state clearly that it may not represent the selected finish.
  const defaultValue = pickDefaultVariant(card, null) ?? card.variants[0] ?? null;
  const candidates: VariantOption[] = [];
  const seen = new Set<string>();
  for (const candidate of [defaultValue, ...(card.variants ?? [])]) {
    if (!candidate || seen.has(candidate.id)) continue;
    seen.add(candidate.id);
    candidates.push(candidate);
  }
  for (const candidate of candidates) {
    const reference = toPriceSnapshot(collectionPriceFor(card, candidate, conditionCode));
    if (!reference) continue;
    const referenceLabel = finishDisplayLabel(finishChoiceLabelForVariant(candidate));
    return {
      ...reference,
      finishMatched: false,
      finishNote:
        choice.value === ''
          ? `Finish not selected. This available guide reference is for ${referenceLabel} and may not represent the physical finish.`
          : `No separate Cardmarket Price Guide value was found for ${choice.label}. This available reference is for ${referenceLabel} and may not represent the selected finish.`,
    };
  }
  return null;
}

export function makeCartItem(
  draft: CartDraft,
  overrides: CartItemOverrides = {},
  now: string = new Date().toISOString()
): CartItem {
  const condition = overrides.condition ?? normalizeCartCondition(draft.condition);
  const confidence = draft.confidence;
  const hasFinishChoice = draft.finishChoice != null;
  const choice = finishChoiceForCard(draft.card, hasFinishChoice ? draft.finishChoice ?? '' : draft.variant.id, variantLabel(draft.variant));
  let price: CartPriceSnapshot | null = null;
  if (confidence !== 'uncertain') {
    if (hasFinishChoice) {
      price = priceSnapshotForFinish(draft.card, choice.value, choice.label, condition, confidence);
    } else if (draft.price) {
      const snapshot = toPriceSnapshot(draft.price);
      price = snapshot
        ? {
            ...snapshot,
            finishMatched: true,
            finishNote: `Matches selected finish: ${finishChoiceLabelForVariant(draft.variant)}.`,
          }
        : null;
    }
    if (!price) {
      price = cartPriceSnapshot(draft.card, draft.variant, condition, confidence);
      if (!price) price = priceSnapshotForFinish(draft.card, choice.value, choice.label, condition, confidence);
    }
  }
  if (confidence === 'uncertain') price = null;
  const rawQuantity = overrides.quantity ?? 1;
  const quantity = Number.isFinite(rawQuantity) ? clamp(Math.trunc(rawQuantity), 1, 99) : 1;
  const cost = overrides.purchaseCostEur;
  const purchaseCostEur = cost == null || !Number.isFinite(cost) || cost < 0 ? null : round2(cost);
  const condValue = overrides.conditionValuePct;
  const conditionValuePct =
    condValue == null || !Number.isFinite(condValue) ? null : clamp(condValue, 1, 100);
  const override = overrides.percentageOverride;
  const percentageOverride =
    override == null || !Number.isFinite(override) ? null : clamp(override, 1, 100);
  const fingerprint = overrides.sourceFingerprint ?? draft.sourceFingerprint ?? null;
  return {
    id: makeCartId(),
    addedAt: now,
    updatedAt: now,
    pricingVersion: 2,
    source: overrides.source ?? draft.source,
    sourceId: overrides.sourceId !== undefined ? overrides.sourceId : draft.sourceId ?? null,
    sourceFingerprints: fingerprint ? [fingerprint] : [],
    card: draft.card,
    variantId: choice.value,
    variantLabel: hasFinishChoice ? choice.label : variantLabel(draft.variant),
    rarityLabel: draft.rarityLabel !== undefined ? normalizeRarityLabel(draft.rarityLabel) : defaultRarityLabel(draft.card),
    condition,
    confidence,
    price,
    quantity,
    purchaseCostEur,
    conditionValuePct,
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
    rarityLabel: entry.rarityLabel ?? defaultRarityLabel(entry.card),
  };
}

export function buildCartItemFromCollectionEntry(
  entry: CollectionEntry,
  overrides: CartItemOverrides = {},
  now: string = new Date().toISOString()
): CartItem | null {
  const draft = cartDraftFromCollectionEntry(entry);
  if (!draft) return null;
  const variant = validVariant(entry.card, entry.variantId) ?? draft.variant;
  const condition = normalizeCartCondition(overrides.condition ?? entry.condition) as ConditionCode;
  const manualPrice = entry.price?.kind === 'manual' && entry.variantId === variant.id;
  const fallbackPrice =
    entry.confidence === 'uncertain'
      ? null
      : entry.price ?? collectionPriceFor(entry.card, variant, condition);
  return makeCartItem(
    {
      ...draft,
      variant,
      price: fallbackPrice,
      rarityLabel: entry.rarityLabel ?? defaultRarityLabel(entry.card),
      ...(manualPrice ? {} : { finishChoice: entry.variantId ?? variant.id }),
    },
    overrides,
    now
  );
}

/** Build the automatic Cart item for one verified photo result. */
export function buildAutoCartItemFromCollectionEntry(
  entry: CollectionEntry,
  jobId: string,
  sourceFingerprint: string,
  now: string = new Date().toISOString()
): CartItem | null {
  if (entry.confidence === 'uncertain') return null;
  return buildCartItemFromCollectionEntry(
    entry,
    { source: 'photo', sourceId: jobId, sourceFingerprint, condition: normalizeCartCondition(entry.condition) },
    now
  );
}

/**
 * Add a card to the Cart. A deliberate second copy of the same exact card and
 * printing increases quantity on the same line. A result from a photograph
 * fingerprint that was already used is blocked, so retries and repeated
 * processing of one photo cannot add the card twice.
 */
export function addOrIncrementCartItem(
  items: CartItem[],
  item: CartItem,
  now: string = new Date().toISOString()
): AddCartResult {
  const key = cartIdentityKey(item.card, item.variantId);
  const index = items.findIndex((current) => cartIdentityKey(current.card, current.variantId) === key);
  if (index < 0) {
    return { items: [...items, item], status: 'added', cartItemId: item.id, quantity: item.quantity, previousQuantity: 0 };
  }
  const existing = items[index];
  const repeatedSource = item.sourceFingerprints.some(
    (fingerprint) => fingerprint.length > 0 && existing.sourceFingerprints.includes(fingerprint)
  );
  if (repeatedSource) {
    return {
      items,
      status: 'duplicate-source',
      cartItemId: existing.id,
      quantity: existing.quantity,
      previousQuantity: existing.quantity,
    };
  }
  const newQuantity = clamp(existing.quantity + item.quantity, 1, 99);
  const sourceFingerprints = [
    ...existing.sourceFingerprints,
    ...item.sourceFingerprints.filter((fingerprint) => !existing.sourceFingerprints.includes(fingerprint)),
  ];
  const updated: CartItem = {
    ...existing,
    quantity: newQuantity,
    price: existing.price ?? item.price,
    sourceFingerprints,
    updatedAt: now,
  };
  return {
    items: items.map((current, currentIndex) => (currentIndex === index ? updated : current)),
    status: 'incremented',
    cartItemId: existing.id,
    quantity: newQuantity,
    previousQuantity: existing.quantity,
  };
}

/** Add an item once; used by older callers that expect a simple add. */
export function addCartItem(
  items: CartItem[],
  item: CartItem
): { items: CartItem[]; added: boolean; duplicateOf: string | null } {
  const result = addOrIncrementCartItem(items, item);
  return {
    items: result.items,
    added: result.status === 'added',
    duplicateOf: result.status === 'duplicate-source' ? result.cartItemId : null,
  };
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
  return updateCartItem(items, id, { quantity: clamp(Math.trunc(quantity), 1, 99) }, now);
}

/** Changing condition never invents a condition price. Only a user-defined condition value changes the amount. */
export function setCartItemCondition(
  items: CartItem[],
  id: string,
  condition: CartConditionCode | ConditionCode,
  now?: string
): CartItem[] {
  // Condition is independent from finish, rarity and price reference.
  return updateCartItem(items, id, { condition: normalizeCartCondition(condition) }, now);
}

/** Change finish. Price updates only when a reliable matching value exists; otherwise a clear caveat is kept. */
export function setCartItemVariant(
  items: CartItem[],
  id: string,
  variantId: string,
  now?: string
): CartItem[] {
  const item = items.find((entry) => entry.id === id);
  if (!item) return items;
  const choice = finishChoiceForCard(item.card, variantId, item.variantLabel);
  const price = priceSnapshotForFinish(item.card, choice.value, choice.label, item.condition, item.confidence);
  return updateCartItem(
    items,
    id,
    {
      variantId: choice.value,
      variantLabel: choice.label,
      price,
      conditionValuePct: null,
      note: `Finish changed by you in Cart to ${choice.label}.`,
    },
    now
  );
}

/** Change rarity. Rarity never changes finish, condition or price. */
export function setCartItemRarity(
  items: CartItem[],
  id: string,
  rarityLabel: string | null,
  now?: string
): CartItem[] {
  return updateCartItem(items, id, { rarityLabel: normalizeRarityLabel(rarityLabel) }, now);
}

export function setCartItemConditionValue(
  items: CartItem[],
  id: string,
  pct: number | null,
  now?: string
): CartItem[] {
  const value = pct == null || !Number.isFinite(pct) ? null : clamp(pct, 1, 100);
  return updateCartItem(items, id, { conditionValuePct: value === 100 ? null : value }, now);
}

export function setCartItemPercentageOverride(
  items: CartItem[],
  id: string,
  pct: number | null,
  now?: string
): CartItem[] {
  const value = pct == null || !Number.isFinite(pct) ? null : clamp(pct, 1, 100);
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

/** Reverse one or more automatic Cart additions. */
export function undoCartAdditions(items: CartItem[], actions: CartUndoAction[], now: string = new Date().toISOString()): CartItem[] {
  let next = items;
  for (const action of actions) {
    const current = next.find((item) => item.id === action.cartItemId);
    if (!current) continue;
    if (action.action === 'added') {
      next = next.filter((item) => item.id !== action.cartItemId);
    } else {
      const fingerprints = action.sourceFingerprint
        ? current.sourceFingerprints.filter((fingerprint) => fingerprint !== action.sourceFingerprint)
        : current.sourceFingerprints;
      next = next.map((item) =>
        item.id === action.cartItemId
          ? { ...item, quantity: clamp(action.previousQuantity, 1, 99), sourceFingerprints: fingerprints, updatedAt: now }
          : item
      );
    }
  }
  return next;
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
  const finish = matchingVariantForCorrection(item.variantId, item.variantLabel, candidate);
  const conditionCode = normalizeCartCondition(item.condition) as ConditionCode;
  if (!candidate.variants || candidate.variants.length === 0) {
    return {
      ...item,
      card: { ...candidate, imageBase: candidate.imageBase ?? null },
      variantId: '',
      variantLabel: 'Printing not confirmed',
      rarityLabel: defaultRarityLabel(candidate),
      confidence: 'confirmed',
      price: null,
      conditionValuePct: null,
      note: 'Corrected by you in Cart. No price is available for this printing.',
      updatedAt: now,
    };
  }
  const price = priceSnapshotForFinish(candidate, finish.variantId, finish.label, conditionCode, 'confirmed');
  return {
    ...item,
    card: candidate,
    variantId: finish.variantId,
    variantLabel: finish.label,
    rarityLabel: defaultRarityLabel(candidate),
    confidence: 'confirmed',
    price,
    conditionValuePct: null,
    note: 'Corrected by you in Cart. Condition, quantity and finish kept when valid.',
    updatedAt: now,
  };
}

/**
 * Per-card price breakdown. All money math uses integer cents.
 * Market price × condition value % × purchase percentage % = purchase price.
 */
export function calculateCartLine(item: CartItem, purchasePercentage: number): CartLineCalculation {
  const quantity = clamp(Math.trunc(item.quantity || 1), 1, 99);
  const conditionValuePct = item.conditionValuePct ?? 100;
  const effectivePct = item.percentageOverride ?? purchasePercentage;
  const usesOverride = item.percentageOverride != null;
  const marketCents = item.price ? toCents(item.price.amountEur) : null;
  const conditionCents =
    marketCents != null ? Math.round((marketCents * conditionValuePct) / 100) : null;
  const marketUnitEur = marketCents != null ? marketCents / 100 : null;
  const conditionValueEur = conditionCents != null ? conditionCents / 100 : null;
  const lineReferenceCents = marketCents != null ? marketCents * quantity : null;
  // Round the line total once, then show the exact average per card. This keeps
  // the main rule exact: total market value × purchase % = total to pay.
  const lineFinalCents =
    marketCents != null
      ? Math.round((marketCents * quantity * conditionValuePct * effectivePct) / 10000)
      : null;
  const finalUnitEur = lineFinalCents != null ? round2(lineFinalCents / 100 / quantity) : null;
  const finalCents = lineFinalCents != null ? Math.round(lineFinalCents / quantity) : null;
  const costCents = item.purchaseCostEur != null ? toCents(item.purchaseCostEur) * quantity : null;
  const lineProfitCents =
    lineFinalCents != null && costCents != null ? lineFinalCents - costCents : null;
  const profitLossPct =
    lineProfitCents != null && costCents != null && costCents > 0
      ? round2((lineProfitCents / costCents) * 100)
      : null;
  return {
    hasPrice: finalCents != null,
    marketUnitEur,
    conditionValuePct,
    conditionValueEur,
    conditionDifferenceEur:
      conditionCents != null && marketCents != null ? (conditionCents - marketCents) / 100 : null,
    purchasePercentage: effectivePct,
    usesOverride,
    percentageDifferenceEur:
      finalCents != null && conditionCents != null ? (finalCents - conditionCents) / 100 : null,
    finalUnitEur,
    unitDifferenceEur:
      finalCents != null && marketCents != null ? (finalCents - marketCents) / 100 : null,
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

export function summarizeCart(items: CartItem[], purchasePercentage: number): CartSummary {
  const cardCount = items.length;
  let totalQuantity = 0;
  let pricedCards = 0;
  let pricedQuantity = 0;
  let marketCents = 0;
  let payCents = 0;
  let hasPriced = false;
  let allUseCartPct = true;
  let costCents = 0;
  let costedItems = 0;

  for (const item of items) {
    const line = calculateCartLine(item, purchasePercentage);
    totalQuantity += line.lineQuantity;
    if (item.percentageOverride != null || (item.conditionValuePct ?? 100) !== 100) {
      allUseCartPct = false;
    }
    if (line.lineReferenceEur != null && line.lineFinalEur != null) {
      hasPriced = true;
      pricedCards += 1;
      pricedQuantity += line.lineQuantity;
      marketCents += toCents(line.lineReferenceEur);
      payCents += toCents(line.lineFinalEur);
    }
    if (item.purchaseCostEur != null) {
      costedItems += 1;
      costCents += toCents(item.purchaseCostEur) * line.lineQuantity;
    }
  }

  // With only the cart percentage, apply it to the total market value once so
  // the top formula is exact. Card overrides or condition values use line sums.
  if (hasPriced && allUseCartPct) {
    payCents = Math.round((marketCents * purchasePercentage) / 100);
  }
  const marketValueEur = hasPriced ? marketCents / 100 : null;
  const totalToPayEur = hasPriced ? payCents / 100 : null;
  const differenceEur = hasPriced ? (payCents - marketCents) / 100 : null;
  const differenceDirection: CartDifferenceDirection =
    differenceEur == null ? 'unavailable' : differenceEur > 0 ? 'increase' : differenceEur < 0 ? 'decrease' : 'none';
  const purchaseCostTotalEur = costedItems > 0 ? costCents / 100 : null;
  const valueMinusCostEur =
    totalToPayEur != null && purchaseCostTotalEur != null
      ? round2(totalToPayEur - purchaseCostTotalEur)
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
    marketValueEur,
    totalToPayEur,
    originalTotalEur: marketValueEur,
    adjustedTotalEur: totalToPayEur,
    differenceEur,
    differenceDirection,
    purchaseCostTotalEur,
    costedItems,
    missingCostItems: cardCount - costedItems,
    estimatedValueEur: totalToPayEur,
    valueMinusCostEur,
    profitLossPct,
  };
}

/** Convert the total to pay to SEK only with a real loaded rate. */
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
    finishMatched: typeof value.finishMatched === 'boolean' ? value.finishMatched : true,
    finishNote: typeof value.finishNote === 'string' ? value.finishNote : null,
  };
}

function cleanString(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

/** Old Cart data used negative discounts. Convert them to positive purchase percentages. */
function migrateLegacyPurchasePercentage(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (value < 0) return clamp(100 + value, 1, 100);
  // Old positive percentages meant a price increase. New data stores 1–100 directly.
  return clamp(value, 1, 100);
}

function migrateLegacyConditionValue(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (value < 0) {
    const next = clamp(100 + value, 1, 100);
    return next === 100 ? null : next;
  }
  const next = clamp(value, 1, 100);
  return next === 100 ? null : next;
}

/** Validate one stored Cart item. Broken records are dropped instead of shown as wrong data. */
export function sanitizeCartItem(raw: unknown): CartItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Partial<CartItem> & {
    conditionAdjustmentPct?: unknown;
    pricingVersion?: unknown;
    card?: Partial<IdentifiedCard>;
  };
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
  const isVersion2 = value.pricingVersion === 2;
  let conditionValuePct: number | null = null;
  if (typeof value.conditionValuePct === 'number' && Number.isFinite(value.conditionValuePct)) {
    const next = clamp(value.conditionValuePct, 1, 100);
    conditionValuePct = next === 100 ? null : next;
  } else if (!isVersion2 && value.conditionAdjustmentPct != null) {
    conditionValuePct = migrateLegacyConditionValue(value.conditionAdjustmentPct);
  }
  let percentageOverride: number | null = null;
  if (typeof value.percentageOverride === 'number' && Number.isFinite(value.percentageOverride)) {
    percentageOverride = isVersion2
      ? clamp(value.percentageOverride, 1, 100)
      : migrateLegacyPurchasePercentage(value.percentageOverride);
  }
  const rawFingerprints = Array.isArray(value.sourceFingerprints)
    ? value.sourceFingerprints.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0)
    : [];
  return {
    id: value.id,
    addedAt: typeof value.addedAt === 'string' ? value.addedAt : new Date().toISOString(),
    updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : new Date().toISOString(),
    pricingVersion: 2,
    source: value.source === 'photo' || value.source === 'bulk' || value.source === 'manual' ? value.source : 'collection',
    sourceId: cleanString(value.sourceId),
    sourceFingerprints: rawFingerprints,
    card: cleanCard,
    variantId: typeof value.variantId === 'string' ? value.variantId : '',
    variantLabel: typeof value.variantLabel === 'string' && value.variantLabel ? value.variantLabel : 'Printing not confirmed',
    rarityLabel:
      value.rarityLabel !== undefined
        ? normalizeRarityLabel(typeof value.rarityLabel === 'string' ? value.rarityLabel : null)
        : defaultRarityLabel(cleanCard),
    condition: normalizeCartCondition(value.condition),
    confidence,
    price: confidence === 'uncertain' ? null : sanitizePrice(value.price),
    quantity: clamp(quantityRaw, 1, 99),
    purchaseCostEur,
    conditionValuePct,
    percentageOverride,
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
  const fallback: CartSettings = {
    version: 2,
    purchasePercentage: DEFAULT_PURCHASE_PERCENTAGE,
    updatedAt: new Date().toISOString(),
  };
  if (!raw || typeof raw !== 'object') return fallback;
  const value = raw as { version?: unknown; purchasePercentage?: unknown; percentage?: unknown; updatedAt?: unknown };
  let purchasePercentage: number;
  if (value.version === 2 && typeof value.purchasePercentage === 'number' && Number.isFinite(value.purchasePercentage)) {
    purchasePercentage = clamp(value.purchasePercentage, 1, 100);
  } else if (typeof value.percentage === 'number' && Number.isFinite(value.percentage)) {
    // Phase 19 stored discounts: 0 meant no adjustment (100%), -20 meant pay 80%.
    purchasePercentage = value.percentage <= 0 ? clamp(100 + value.percentage, 1, 100) : 100;
  } else if (typeof value.purchasePercentage === 'number' && Number.isFinite(value.purchasePercentage)) {
    purchasePercentage = clamp(value.purchasePercentage, 1, 100);
  } else {
    purchasePercentage = DEFAULT_PURCHASE_PERCENTAGE;
  }
  return {
    version: 2,
    purchasePercentage,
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
  if (!storage) return sanitizeCartSettings(null);
  try {
    const raw = storage.getItem(CART_SETTINGS_KEY);
    if (!raw) return sanitizeCartSettings(null);
    return sanitizeCartSettings(JSON.parse(raw) as unknown);
  } catch {
    return sanitizeCartSettings(null);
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
