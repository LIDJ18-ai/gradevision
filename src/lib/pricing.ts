import type { ConditionDef, LanguageCode, ManualReference, PriceReference, VariantOption } from '@/types';
import { languageLabel } from '@/data/languages';
import { variantLabel } from '@/lib/variants';

export const CARDMARKET_PRICE_GUIDE_URL =
  'https://downloads.s3.cardmarket.com/productCatalog/priceGuide/price_guide_6.json';
export const CARDMARKET_PRODUCT_BASE_URL = 'https://www.cardmarket.com/en/Pokemon/Products';

/** Labels for the official Cardmarket Price Guide imported from the public files. */
export const CARDMARKET_TREND_TITLE = 'Cardmarket Price Guide trend';
export const CARDMARKET_TREND_FULL_LABEL = 'Cardmarket Price Guide trend — not Lowest Listing';
export const CARDMARKET_TREND_BADGE = 'Cardmarket Price Guide';
export const CARDMARKET_PRODUCT_SOURCE = 'Cardmarket official public Price Guide';
/** A saved guide value older than this is shown with an explicit stale warning. */
export const STALE_PRICE_MS = 72 * 60 * 60 * 1000;

/** True when a stored price date is missing, unreadable or older than the stale budget. */
export function isPriceStale(updatedAt: string | null | undefined, nowMs: number = Date.now()): boolean {
  if (!updatedAt) return false;
  const time = Date.parse(updatedAt);
  if (!Number.isFinite(time)) return true;
  return nowMs - time > STALE_PRICE_MS;
}

/** Required label for a listing price the user checked on Cardmarket for the selected filters. */
export const MANUAL_VERIFIED_LABEL = 'MANUALLY VERIFIED CARDMARKET LISTING';
export const GUIDE_NOT_LOWEST_LABEL = 'Guide low · not Lowest Listing';
export const GUIDE_NOT_LOWEST_FULL_LABEL = 'Cardmarket guide low — not Lowest Listing';

export function cardmarketFilterText(language: LanguageCode, variant: VariantOption, condition: ConditionDef): string {
  const variantText = variantLabel(variant);
  return `${languageLabel(language)} · ${variantText} · ${condition.label} (${condition.code})`;
}

/**
 * Official Cardmarket product page for a known product ID.
 * Cardmarket product pages may require the user's own Cardmarket login.
 * When there is no valid product ID, return null. Never guess a product slug.
 */
export function cardmarketProductUrl(productId: number | null | undefined): string | null {
  if (typeof productId !== 'number' || !Number.isInteger(productId) || productId <= 0) return null;
  return `${CARDMARKET_PRODUCT_BASE_URL}?idProduct=${productId}`;
}

export function referenceDisplayTitle(isExact: boolean): string {
  return isExact ? MANUAL_VERIFIED_LABEL : 'Cardmarket guide low';
}

export function referenceBadgeLabel(isExact: boolean): string {
  return isExact ? 'Manual verified' : GUIDE_NOT_LOWEST_LABEL;
}

/** Badge text for a stored price reference. New official guides are labelled as Price Guide values. */
export function priceReferenceBadge(reference: Pick<PriceReference, 'kind' | 'isExact' | 'title'>): string {
  if (reference.isExact) return 'Manual verified';
  if (reference.kind === 'guide' && reference.title === CARDMARKET_TREND_TITLE) return CARDMARKET_TREND_BADGE;
  return GUIDE_NOT_LOWEST_LABEL;
}

/** Long title for a stored price reference, used in cards, details and CSV exports. */
export function priceReferenceLabel(reference: Pick<PriceReference, 'kind' | 'isExact' | 'title'>): string {
  if (reference.isExact) return MANUAL_VERIFIED_LABEL;
  if (reference.kind === 'guide' && reference.title === CARDMARKET_TREND_TITLE) return CARDMARKET_TREND_FULL_LABEL;
  return GUIDE_NOT_LOWEST_FULL_LABEL;
}

/** Short reference type for CSV exports. */
export function priceReferenceCsvType(reference: Pick<PriceReference, 'kind' | 'isExact' | 'title'>): string {
  if (reference.isExact) return MANUAL_VERIFIED_LABEL;
  if (reference.kind === 'guide' && reference.title === CARDMARKET_TREND_TITLE) return CARDMARKET_TREND_FULL_LABEL;
  return 'Cardmarket guide low (not Lowest Listing)';
}

/**
 * The free Cardmarket guide low is a real number from Cardmarket, but it is the
 * cheapest guide value across all conditions and all languages. It is NOT a
 * Lowest Listing. Label it accordingly.
 */
export function guideReference(
  variant: VariantOption,
  language: LanguageCode,
  condition: ConditionDef
): PriceReference | null {
  if (variant.guideLow == null || !Number.isFinite(variant.guideLow) || variant.guideLow <= 0) return null;
  const filters = cardmarketFilterText(language, variant, condition);
  return {
    kind: 'guide',
    amountEur: variant.guideLow,
    isExact: false,
    title: 'Cardmarket guide low',
    source: 'Cardmarket public price guide, via TCGdex',
    sourceUrl: CARDMARKET_PRICE_GUIDE_URL,
    updatedAt: variant.guideUpdated,
    availability:
      'Daily price guide low across all conditions and languages. It is not a Lowest Listing and has no seller, stock or condition detail.',
    caveat: `This is the cheapest guide value in any condition and any language. It is not an exact lowest listing for ${filters}.`,
  };
}

/**
 * Official Cardmarket Price Guide reference for an enriched printing.
 * Trend is the main guide value. The free guide has no language or condition filter,
 * so the caveat never calls it an English Near Mint price or a Lowest Listing.
 */
export function officialCardmarketReference(
  variant: VariantOption,
  language: LanguageCode,
  condition: ConditionDef
): PriceReference | null {
  const guide = variant.cardmarketGuide;
  if (!guide || guide.mappingStatus !== 'verified' || guide.source !== 'cardmarket-official') return null;
  if (guide.trend == null || !Number.isFinite(guide.trend) || guide.trend <= 0) return null;

  const columnText =
    guide.priceColumn === 'holo'
      ? 'It uses the Cardmarket holo price fields for this printing.'
      : 'It uses the regular Cardmarket price fields for this product.';
  const languageName = languageLabel(language);
  const languageArticle = /^[aeiou]/i.test(languageName) ? 'an' : 'a';
  const caveat = `This is the Cardmarket Price Guide Trend for product #${guide.productId}. The free guide does not separate language or condition: it is not ${languageArticle} ${languageName} Near Mint price, and your ${condition.label} (${condition.code}) choice does not filter it. It is not a Lowest Listing. ${columnText}${
    guide.note ? ` ${guide.note}` : ''
  }`;

  return {
    kind: 'guide',
    amountEur: Math.round(guide.trend * 100) / 100,
    isExact: false,
    title: CARDMARKET_TREND_TITLE,
    source: CARDMARKET_PRODUCT_SOURCE,
    sourceUrl: CARDMARKET_PRICE_GUIDE_URL,
    updatedAt: guide.priceUpdatedAt,
    availability:
      'Cardmarket Price Guide Trend in EUR. The public guide has no seller, stock, condition or language detail.',
    caveat,
  };
}

/**
 * Use the official Cardmarket result when the card was enriched. If that result is
 * unverified or missing, never silently fall back to a different TCGdex price.
 * Legacy variants without official enrichment keep their previous guide low.
 */
export function cardmarketReferenceFor(
  variant: VariantOption,
  language: LanguageCode,
  condition: ConditionDef
): PriceReference | null {
  if (variant.cardmarketGuide) return officialCardmarketReference(variant, language, condition);
  return guideReference(variant, language, condition);
}

/** A listing price the user has personally checked on Cardmarket for the selected filters. */
export function manualReference(
  manual: ManualReference,
  language: LanguageCode,
  variant: VariantOption,
  condition: ConditionDef
): PriceReference | null {
  if (!Number.isFinite(manual.amountEur) || manual.amountEur <= 0) return null;
  const filters = cardmarketFilterText(language, variant, condition);
  return {
    kind: 'manual',
    amountEur: Math.round(manual.amountEur * 100) / 100,
    isExact: true,
    title: MANUAL_VERIFIED_LABEL,
    source: 'Manual — checked by you on Cardmarket',
    updatedAt: manual.checkedAt,
    availability: `Checked and entered by you on Cardmarket for ${filters}. PokeScan did not fetch or verify this listing live.`,
    caveat: `Your manually verified listing for ${filters}. Saved with the condition and timestamp you entered. PokeScan did not fetch this listing live.`,
  };
}

export function cardmarketSearchUrl(cardName: string): string {
  return `${CARDMARKET_PRODUCT_BASE_URL}/Search?searchString=${encodeURIComponent(cardName)}`;
}
