import type {
  CardmarketGuideQuote,
  ConditionCode,
  IdentifiedCard,
  LanguageCode,
  ListingsLookupResult,
  PriceReference,
  VariantOption,
} from '@/types';
import { CONDITION_BY_CODE, languageLabel } from '@/data/languages';
import {
  CARDMARKET_PRICE_GUIDE_URL,
  CARDMARKET_PRODUCT_SOURCE,
  cardmarketReferenceFor,
} from '@/lib/pricing';
import {
  LISTING_ENDPOINT,
  LISTING_PROVIDER_NAME,
  buildNoListingsReason,
  makeListingsResult,
  normaliseListings,
  queryForListing,
  type ListingQuery,
} from '@/lib/listings';

export interface PriceProviderStatus {
  id: string;
  name: string;
  configured: boolean;
  message: string;
}

export interface ProviderRequestOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

/** Common contract for every Cardmarket price provider. */
export interface CardmarketPriceProvider {
  readonly id: string;
  readonly name: string;
  getStatus(options?: ProviderRequestOptions): Promise<PriceProviderStatus>;
}

export interface ActualListingsProviderContract extends CardmarketPriceProvider {
  getListings(query: ListingQuery, options?: ProviderRequestOptions): Promise<ListingsLookupResult>;
}

export interface CardmarketGuideProviderContract extends CardmarketPriceProvider {
  getGuide(variant: VariantOption, language: LanguageCode, condition: ConditionCode): CardmarketGuideQuote | null;
}

function positive(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value * 100) / 100 : null;
}

function listingProxyPath(): string {
  const env = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env;
  const configured = env?.VITE_LISTING_PROXY_PATH?.trim();
  return configured || LISTING_ENDPOINT;
}

function notConfigured(query: ListingQuery, reason: string): ListingsLookupResult {
  return makeListingsResult([], query, {
    status: 'not-configured',
    provider: LISTING_PROVIDER_NAME,
    reason,
  });
}

function errorResult(query: ListingQuery, status: 'unavailable' | 'error', reason: string): ListingsLookupResult {
  return makeListingsResult([], query, { status, reason, provider: LISTING_PROVIDER_NAME });
}

/**
 * Talks only to our own server-side proxy. No Cardmarket credentials ever
 * exist in the browser. The proxy is replaceable with any approved provider.
 */
export class ActualListingsProvider implements ActualListingsProviderContract {
  readonly id = 'cardmarket-actual-listings';
  readonly name = LISTING_PROVIDER_NAME;
  private readonly endpoint: string;
  private readonly fetcher: typeof fetch;
  private readonly defaultTimeoutMs: number;

  constructor(options: { endpoint?: string; fetcher?: typeof fetch; timeoutMs?: number } = {}) {
    this.endpoint = options.endpoint ?? listingProxyPath();
    this.fetcher = options.fetcher ?? ((input, init) => fetch(input, init));
    this.defaultTimeoutMs = options.timeoutMs ?? 3500;
  }

  async getStatus(options: ProviderRequestOptions = {}): Promise<PriceProviderStatus> {
    void options;
    return {
      id: this.id,
      name: this.name,
      configured: true,
      message: 'Checked when a card price is requested.',
    };
  }

  async getListings(query: ListingQuery, options: ProviderRequestOptions = {}): Promise<ListingsLookupResult> {
    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const forwardAbort = () => controller.abort();
    if (options.signal) {
      if (options.signal.aborted) controller.abort();
      else options.signal.addEventListener('abort', forwardAbort, { once: true });
    }
    try {
      const response = await this.fetcher(this.endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ query }),
        signal: controller.signal,
      });
      if (response.status === 404 || response.status === 501) {
        return notConfigured(
          query,
          'No approved Cardmarket listings provider is configured. Add server-side provider credentials to enable actual Lowest Listing.'
        );
      }
      if (response.status === 429) {
        return errorResult(query, 'error', 'The listings provider is rate limited. Try again later.');
      }
      if (!response.ok) {
        return errorResult(query, 'unavailable', `The listings provider returned HTTP ${response.status}.`);
      }
      const contentType = response.headers.get('content-type') ?? '';
      if (!contentType.toLowerCase().includes('json')) {
        return notConfigured(
          query,
          'No approved Cardmarket listings provider is configured. Add server-side provider credentials to enable actual Lowest Listing.'
        );
      }
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        return errorResult(query, 'error', 'The listings provider sent an invalid response.');
      }
      if (!body || typeof body !== 'object') {
        return errorResult(query, 'error', 'The listings provider sent an invalid response.');
      }
      const payload = body as Record<string, unknown>;
      if (payload.status === 'not-configured') {
        return notConfigured(query, typeof payload.reason === 'string' ? payload.reason : 'The listings provider is not configured.');
      }
      const providerName = typeof payload.provider === 'string' && payload.provider ? payload.provider : this.name;
      if (payload.status === 'no-listings') {
        const raw = normaliseListings(payload.listings);
        return makeListingsResult(raw, query, {
          provider: providerName,
          status: 'no-listings',
          reason: typeof payload.reason === 'string' && payload.reason ? payload.reason : buildNoListingsReason(raw, query),
        });
      }
      const rawListings = payload.listings ?? payload.data;
      if (!Array.isArray(rawListings)) {
        return errorResult(query, 'error', 'The listings provider response did not contain listings.');
      }
      const listings = normaliseListings(rawListings);
      return makeListingsResult(listings, query, { provider: providerName });
    } catch (error) {
      if (timedOut) return errorResult(query, 'error', 'The listings request timed out. Showing the Price Guide fallback.');
      if (error instanceof DOMException && error.name === 'AbortError') {
        return errorResult(query, 'error', 'The listings request was cancelled.');
      }
      return errorResult(query, 'unavailable', 'The listings provider could not be reached.');
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', forwardAbort);
    }
  }
}

/**
 * Official Cardmarket Price Guide values from the existing enriched catalogue.
 * These are averages across the public guide. They are never Lowest Listing.
 */
export class CardmarketPriceGuideProvider implements CardmarketGuideProviderContract {
  readonly id = 'cardmarket-price-guide';
  readonly name = CARDMARKET_PRODUCT_SOURCE;

  async getStatus(): Promise<PriceProviderStatus> {
    return {
      id: this.id,
      name: this.name,
      configured: true,
      message: 'Official Cardmarket Price Guide fallback is always available after catalogue enrichment.',
    };
  }

  getGuide(variant: VariantOption, language: LanguageCode, condition: ConditionCode): CardmarketGuideQuote | null {
    const guide = variant.cardmarketGuide;
    const languageName = languageLabel(language);
    if (guide) {
      if (guide.mappingStatus !== 'verified' || guide.source !== 'cardmarket-official') return null;
      const trendEur = positive(guide.trend ?? guide.fields?.trend);
      const lowEur = positive(guide.low ?? guide.fields?.low);
      const avgEur = positive(guide.fields?.avg);
      if (trendEur == null && lowEur == null && avgEur == null) return null;
      return {
        productId: guide.productId,
        mappingStatus: guide.mappingStatus,
        priceColumn: guide.priceColumn,
        trendEur,
        lowEur,
        avgEur,
        updatedAt: guide.priceUpdatedAt,
        source: CARDMARKET_PRODUCT_SOURCE,
        sourceUrl: CARDMARKET_PRICE_GUIDE_URL,
        label: 'Cardmarket Price Guide',
        caveat: `Price Guide values for Cardmarket product #${guide.productId ?? 'unknown'}. The free guide does not separate language or condition. It is not a Lowest Listing and is not a ${languageName} Near Mint price. Your ${CONDITION_BY_CODE[condition]?.label ?? condition} selection does not change this guide value.`,
      };
    }
    const legacyLow = positive(variant.guideLow);
    if (legacyLow != null) {
      return {
        productId: variant.cardmarketProductId ?? null,
        mappingStatus: 'verified',
        priceColumn: variant.priceField === 'low-holo' ? 'holo' : 'regular',
        trendEur: null,
        lowEur: legacyLow,
        avgEur: null,
        updatedAt: variant.guideUpdated,
        source: 'Cardmarket public price guide, via TCGdex',
        sourceUrl: CARDMARKET_PRICE_GUIDE_URL,
        label: 'Cardmarket Price Guide',
        caveat: `Guide low across all conditions and languages. It is not a Lowest Listing and is not specific to ${languageName} or ${condition}.`,
      };
    }
    return null;
  }
}

export function guideReferenceForQuote(
  quote: CardmarketGuideQuote | null,
  variant: VariantOption,
  language: LanguageCode,
  condition: ConditionCode
): PriceReference | null {
  const existing = cardmarketReferenceFor(variant, language, CONDITION_BY_CODE[condition] ?? CONDITION_BY_CODE.NM);
  if (existing) return existing;
  if (!quote) return null;
  const amountEur = quote.trendEur ?? quote.lowEur ?? quote.avgEur;
  if (amountEur == null) return null;
  return {
    kind: 'guide',
    amountEur,
    isExact: false,
    title: quote.trendEur != null ? 'Cardmarket Price Guide trend' : 'Cardmarket Price Guide low',
    source: quote.source,
    sourceUrl: quote.sourceUrl,
    updatedAt: quote.updatedAt,
    availability: 'Cardmarket Price Guide fallback in EUR. It has no seller, stock, language or condition detail.',
    caveat: quote.caveat,
  };
}

export interface ResolvedCardPrice {
  guide: CardmarketGuideQuote | null;
  reference: PriceReference | null;
  listings: ListingsLookupResult;
}

export interface ResolveCardPriceOptions extends ProviderRequestOptions {
  provider?: ActualListingsProviderContract;
}

/**
 * Run the actual listings query and the Price Guide fallback independently.
 * A missing provider, timeout or error never blocks identification and never
 * turns a Price Guide value into a Lowest Listing.
 */
export async function resolveCardPrice(
  card: IdentifiedCard,
  variant: VariantOption,
  condition: ConditionCode,
  options: ResolveCardPriceOptions = {}
): Promise<ResolvedCardPrice> {
  const query = queryForListing(card, variant, condition);
  const guideProvider = new CardmarketPriceGuideProvider();
  const guide = guideProvider.getGuide(variant, card.language, condition);
  const reference = guideReferenceForQuote(guide, variant, card.language, condition);
  const actualProvider = options.provider ?? new ActualListingsProvider();
  let listings: ListingsLookupResult;
  try {
    listings = await actualProvider.getListings(query, options);
  } catch (error) {
    listings = errorResult(
      query,
      'unavailable',
      error instanceof Error ? error.message : 'The listings provider could not be reached.'
    );
  }
  return { guide, reference, listings };
}
