import type {
  CardmarketListing,
  ConditionCode,
  Finish,
  LanguageCode,
  ListingsLookupResult,
  ListingLookupStatus,
} from '@/types';
import { CONDITION_BY_CODE, LANGUAGES, languageLabel } from '@/data/languages';
import { variantLabel } from '@/lib/variants';

export interface ListingQuery {
  cardId: string;
  cardName: string;
  setId: string;
  setName: string;
  localId: string;
  productId: number | null;
  language: LanguageCode;
  finish: Finish;
  condition: ConditionCode;
}

export const LISTING_PROVIDER_ID = 'cardmarket-actual-listings';
export const LISTING_PROVIDER_NAME = 'Approved Cardmarket listings provider';
export const LISTING_ENDPOINT = '/api/cardmarket/listings';

const LANGUAGE_CODES = new Set(LANGUAGES.map((item) => item.code));
const CONDITION_CODES = new Set(['NM', 'EX', 'GD', 'LP', 'MP', 'PO', 'PL']);

function asText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function normaliseLanguage(value: unknown): LanguageCode | null {
  const text = asText(value).toLowerCase();
  if (!text) return null;
  const aliases: Record<string, LanguageCode> = {
    english: 'en',
    eng: 'en',
    japanese: 'ja',
    jp: 'ja',
    german: 'de',
    deutsch: 'de',
    french: 'fr',
    spanish: 'es',
    italian: 'it',
    portuguese: 'pt',
    dutch: 'nl',
    polish: 'pl',
    russian: 'ru',
    korean: 'ko',
  };
  const code = aliases[text] ?? text;
  return LANGUAGE_CODES.has(code as LanguageCode) ? (code as LanguageCode) : null;
}

export function normaliseFinish(value: unknown): Finish | null {
  const text = asText(value).toLowerCase();
  if (!text) return null;
  if (/(reverse|revers|invers|ruckseite)/.test(text)) return 'reverse';
  if (/(holo|foil|brillant|scintill)/.test(text)) return 'holo';
  if (/(normal|regular|standard|non)/.test(text)) return 'normal';
  if (text === 'normal' || text === 'holo' || text === 'reverse') return text as Finish;
  return null;
}

export function normaliseCondition(value: unknown): ConditionCode | null {
  const text = asText(value).toUpperCase();
  if (!text) return null;
  if (CONDITION_CODES.has(text)) return text as ConditionCode;
  const labels: Record<string, ConditionCode> = {
    'NEAR MINT': 'NM',
    MINT: 'NM',
    EXCELLENT: 'EX',
    GOOD: 'GD',
    'LIGHT PLAYED': 'LP',
    'LIGHTLY PLAYED': 'LP',
    PLAYED: 'MP',
    'MODERATELY PLAYED': 'MP',
    'HEAVILY PLAYED': 'MP',
    POOR: 'PO',
  };
  return labels[text] ?? null;
}

function positiveNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return Math.round(value * 100) / 100;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value.replace(',', '.'));
    if (Number.isFinite(parsed) && parsed > 0) return Math.round(parsed * 100) / 100;
  }
  return null;
}

function integerOrNull(value: unknown): number | null {
  if (value == null || value === '') return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
}

/** Convert one provider row to our listing model. Invalid or non-EUR rows are rejected. */
export function normaliseListing(raw: unknown, index = 0): CardmarketListing | null {
  if (!raw || typeof raw !== 'object') return null;
  const row = raw as Record<string, unknown>;
  const priceEur = positiveNumber(row.priceEur ?? row.price ?? row.price_eur);
  const currencyText = (asText(row.currency) || 'EUR').toUpperCase();
  const language = normaliseLanguage(row.language ?? row.lang);
  const finish = normaliseFinish(row.finish ?? row.variant ?? row.printing);
  const condition = normaliseCondition(row.condition);
  const productValue = row.productId ?? row.idProduct ?? row.product_id;
  const productId = Number.isInteger(Number(productValue)) && Number(productValue) > 0 ? Number(productValue) : null;
  const availableRaw = row.available;
  const quantity = integerOrNull(row.quantity ?? row.stock ?? row.count);
  const available = availableRaw !== false && (quantity == null || quantity > 0);
  if (!language || !finish || !condition || priceEur == null || currencyText !== 'EUR') return null;
  return {
    id: asText(row.id) || `${productId ?? 'unknown'}-${language}-${finish}-${condition}-${index}`,
    productId,
    language,
    finish,
    condition,
    priceEur,
    currency: 'EUR',
    quantity,
    available,
    sellerName: asText(row.sellerName ?? row.seller ?? row.seller_name) || null,
    sellerCountry: asText(row.sellerCountry ?? row.seller_country ?? row.country).toUpperCase() || null,
    listingUrl: asText(row.listingUrl ?? row.url ?? row.listing_url) || null,
  };
}

export function normaliseListings(raw: unknown): CardmarketListing[] {
  if (!Array.isArray(raw)) return [];
  const out: CardmarketListing[] = [];
  raw.forEach((row, index) => {
    const listing = normaliseListing(row, index);
    if (listing) out.push(listing);
  });
  return out;
}

function matchesProduct(listing: CardmarketListing, query: ListingQuery): boolean {
  if (query.productId == null) return false;
  return listing.productId === query.productId;
}

function matchesLanguage(listing: CardmarketListing, query: ListingQuery): boolean {
  return listing.language === query.language;
}

function matchesFinish(listing: CardmarketListing, query: ListingQuery): boolean {
  // Normal, Holo and Reverse Holo are never mixed.
  return query.finish !== 'other' && listing.finish === query.finish;
}

function matchesCondition(listing: CardmarketListing, query: ListingQuery): boolean {
  return listing.condition === query.condition;
}

function isDeliverable(listing: CardmarketListing): boolean {
  return listing.available && listing.productId != null && listing.currency === 'EUR' && listing.priceEur > 0 && (listing.quantity == null || listing.quantity > 0);
}

/**
 * Apply the required filter order before sorting:
 * 1 exact Cardmarket product / printing
 * 2 selected language
 * 3 selected finish
 * 4 selected condition
 * 5 valid and available listing
 * 6 lowest price first
 */
export function filterAndSortListings(listings: CardmarketListing[], query: ListingQuery): CardmarketListing[] {
  return listings
    .filter(
      (listing) =>
        matchesProduct(listing, query) &&
        matchesLanguage(listing, query) &&
        matchesFinish(listing, query) &&
        matchesCondition(listing, query) &&
        isDeliverable(listing)
    )
    .sort((a, b) => a.priceEur - b.priceEur || a.id.localeCompare(b.id));
}

/** Explain why no exact listing exists. Never suggest another language or condition. */
export function buildNoListingsReason(listings: CardmarketListing[], query: ListingQuery): string {
  const languageName = languageLabel(query.language);
  const finishName = variantLabel({
    id: 'query',
    finish: query.finish,
    finishLabel: query.finish === 'holo' ? 'Holo' : query.finish === 'reverse' ? 'Reverse Holo' : 'Normal',
    detail: '',
    guideLow: null,
    guideUpdated: null,
  });
  const conditionName = CONDITION_BY_CODE[query.condition]?.label ?? query.condition;
  if (query.productId == null) return 'This card has no verified Cardmarket product, so actual listings cannot be matched.';
  const valid = listings.filter((listing) => isDeliverable(listing));
  if (valid.length === 0) return 'No actual listings found for this exact Cardmarket product.';
  const sameProduct = valid.filter((listing) => matchesProduct(listing, query));
  if (sameProduct.length === 0) return 'No actual listings found for this exact Cardmarket product.';
  const sameLanguage = sameProduct.filter((listing) => matchesLanguage(listing, query));
  if (sameLanguage.length === 0) return `No ${languageName} listings found.`;
  const sameFinish = sameLanguage.filter((listing) => matchesFinish(listing, query));
  if (sameFinish.length === 0) return `No ${languageName} ${finishName} listings found.`;
  const sameCondition = sameFinish.filter((listing) => matchesCondition(listing, query));
  if (sameCondition.length === 0) {
    return `No ${languageName} ${finishName} ${conditionName} listings found.`;
  }
  return `No ${languageName} ${finishName} ${conditionName} listings found for this exact printing.`;
}

export function makeListingsResult(
  rawListings: CardmarketListing[],
  query: ListingQuery,
  options: { provider?: string; status?: ListingLookupStatus; reason?: string; now?: string } = {}
): ListingsLookupResult {
  const checkedAt = options.now ?? new Date().toISOString();
  const provider = options.provider ?? LISTING_PROVIDER_NAME;
  if (options.status && options.status !== 'ready') {
    return {
      status: options.status,
      provider,
      listings: [],
      lowest: null,
      reason: options.reason ?? 'Actual listings are not available.',
      checkedAt,
    };
  }
  const filtered = filterAndSortListings(rawListings, query);
  if (filtered.length === 0) {
    return {
      status: 'no-listings',
      provider,
      listings: [],
      lowest: null,
      reason: buildNoListingsReason(rawListings, query),
      checkedAt,
    };
  }
  return {
    status: 'ready',
    provider,
    listings: filtered,
    lowest: filtered[0],
    reason: '',
    checkedAt,
  };
}

export function queryForListing(
  card: { id: string; name: string; setId: string; setName: string; localId: string; language: LanguageCode },
  variant: { finish: Finish; cardmarketProductId?: number | null },
  condition: ConditionCode
): ListingQuery {
  return {
    cardId: card.id,
    cardName: card.name,
    setId: card.setId,
    setName: card.setName,
    localId: card.localId,
    productId: variant.cardmarketProductId ?? null,
    language: card.language,
    finish: variant.finish,
    condition,
  };
}
