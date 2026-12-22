import { describe, expect, it, vi } from 'vitest';
import type { CardmarketListing, IdentifiedCard, VariantOption } from '@/types';
import {
  buildNoListingsReason,
  filterAndSortListings,
  makeListingsResult,
  normaliseListing,
  normaliseListings,
  type ListingQuery,
} from '@/lib/listings';
import {
  ActualListingsProvider,
  CardmarketPriceGuideProvider,
  guideReferenceForQuote,
  resolveCardPrice,
} from '@/lib/priceProviders';

function query(overrides: Partial<ListingQuery> = {}): ListingQuery {
  return {
    cardId: 'sv03-125',
    cardName: 'Sylveon ex',
    setId: 'sv03',
    setName: 'Obsidian Flames',
    localId: '125',
    productId: 101,
    language: 'en',
    finish: 'normal',
    condition: 'NM',
    ...overrides,
  };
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
    sellerName: 'Seller A',
    sellerCountry: 'DE',
    listingUrl: 'https://example.test/listing-1',
    ...overrides,
  };
}

function rawListing(overrides: Record<string, unknown> = {}) {
  return {
    id: 'listing-1',
    productId: 101,
    language: 'en',
    finish: 'normal',
    condition: 'NM',
    price: 22,
    currency: 'EUR',
    quantity: 1,
    ...overrides,
  };
}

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

function card(overrides: Partial<IdentifiedCard> = {}): IdentifiedCard {
  return {
    key: 'en:sv03-125',
    id: 'sv03-125',
    name: 'Sylveon ex',
    localId: '125',
    language: 'en',
    tcgdexLanguage: 'en',
    imageBase: 'https://assets.tcgdex.net/en/sv/sv03/125',
    setName: 'Obsidian Flames',
    setId: 'sv03',
    setOfficial: 197,
    setTotal: 197,
    rarity: 'Special Illustration Rare',
    category: 'Pokemon',
    variants: [guideVariant()],
    matchScore: 0.95,
    matchReasons: [],
    confidence: 'high',
    ...overrides,
  };
}

describe('Cardmarket listing filters', () => {
  it('uses the English listing (€22), not the cheaper Italian (€16) or German (€19) listing', () => {
    const rows = [
      listing({ id: 'it', language: 'it', priceEur: 16 }),
      listing({ id: 'en', language: 'en', priceEur: 22 }),
      listing({ id: 'de', language: 'de', priceEur: 19 }),
    ];
    const result = makeListingsResult(rows, query({ language: 'en' }));
    expect(result.status).toBe('ready');
    expect(result.lowest?.priceEur).toBe(22);
    expect(result.lowest?.language).toBe('en');
    expect(result.listings.map((item) => item.id)).toEqual(['en']);
  });

  it('shows "No English listings found" when only other languages exist and never uses them', () => {
    const rows = [
      listing({ id: 'it', language: 'it', priceEur: 16 }),
      listing({ id: 'de', language: 'de', priceEur: 19 }),
    ];
    const result = makeListingsResult(rows, query({ language: 'en' }));
    expect(result.status).toBe('no-listings');
    expect(result.lowest).toBeNull();
    expect(result.listings).toHaveLength(0);
    expect(result.reason).toContain('No English listings found');
  });

  it('never mixes Normal, Holo and Reverse Holo', () => {
    const rows = [
      listing({ id: 'normal', finish: 'normal', priceEur: 22 }),
      listing({ id: 'holo', finish: 'holo', priceEur: 18 }),
      listing({ id: 'reverse', finish: 'reverse', priceEur: 25 }),
    ];
    expect(filterAndSortListings(rows, query({ finish: 'normal' })).map((item) => item.id)).toEqual(['normal']);
    expect(filterAndSortListings(rows, query({ finish: 'holo' })).map((item) => item.id)).toEqual(['holo']);
    expect(filterAndSortListings(rows, query({ finish: 'reverse' })).map((item) => item.id)).toEqual(['reverse']);
    const missing = makeListingsResult(rows, query({ language: 'fr' }));
    expect(missing.status).toBe('no-listings');
    expect(missing.lowest).toBeNull();
  });

  it('never mixes conditions and returns a clear message for a missing condition', () => {
    const rows = [
      listing({ id: 'nm', condition: 'NM', priceEur: 22 }),
      listing({ id: 'lp', condition: 'LP', priceEur: 12 }),
      listing({ id: 'mp', condition: 'MP', priceEur: 9 }),
    ];
    expect(filterAndSortListings(rows, query({ condition: 'NM' })).map((item) => item.id)).toEqual(['nm']);
    expect(filterAndSortListings(rows, query({ condition: 'LP' })).map((item) => item.id)).toEqual(['lp']);
    const noPoor = makeListingsResult(rows, query({ condition: 'PO' }));
    expect(noPoor.status).toBe('no-listings');
    expect(noPoor.lowest).toBeNull();
    expect(noPoor.reason).toMatch(/Poor/);
  });

  it('rejects a different product, unavailable rows and non-EUR rows before sorting', () => {
    const rows = [
      listing({ id: 'wrong-product', productId: 999, priceEur: 1 }),
      listing({ id: 'unavailable', available: false, priceEur: 2 }),
      listing({ id: 'zero-stock', quantity: 0, priceEur: 3 }),
      listing({ id: 'usd', currency: 'USD' as 'EUR', priceEur: 4 }),
      listing({ id: 'ok-high', priceEur: 25 }),
      listing({ id: 'ok-low', priceEur: 21 }),
    ];
    const result = makeListingsResult(rows, query());
    expect(result.status).toBe('ready');
    expect(result.lowest?.id).toBe('ok-low');
    expect(result.listings.map((item) => item.id)).toEqual(['ok-low', 'ok-high']);
  });

  it('refuses to match a card with no verified Cardmarket product', () => {
    const result = makeListingsResult([listing()], query({ productId: null }));
    expect(result.status).toBe('no-listings');
    expect(result.lowest).toBeNull();
    expect(result.reason).toMatch(/no verified Cardmarket product/i);
    expect(buildNoListingsReason([listing()], query({ productId: null }))).toMatch(/no verified Cardmarket product/i);
  });

  it('normalises provider rows and drops invalid language, finish, condition, price or currency', () => {
    expect(normaliseListing(rawListing({ language: 'Italian', finish: 'Reverse Holo', condition: 'Near Mint', price: '16,50' }))).toMatchObject({
      language: 'it',
      finish: 'reverse',
      condition: 'NM',
      priceEur: 16.5,
      currency: 'EUR',
    });
    expect(normaliseListing(rawListing({ language: 'xx' }))).toBeNull();
    expect(normaliseListing(rawListing({ finish: 'special' }))).toBeNull();
    expect(normaliseListing(rawListing({ condition: 'mint-ish' }))).toBeNull();
    expect(normaliseListing(rawListing({ price: 0 }))).toBeNull();
    expect(normaliseListing(rawListing({ currency: 'GBP' }))).toBeNull();
    expect(normaliseListings([rawListing(), null, { bad: true }])).toHaveLength(1);
  });
});

describe('Price provider fallback and missing credentials', () => {
  it('keeps Price Guide values separate from Lowest Listing and does not change them by condition', () => {
    const guide = new CardmarketPriceGuideProvider();
    const variant = guideVariant();
    const nm = guide.getGuide(variant, 'en', 'NM');
    const lp = guide.getGuide(variant, 'en', 'LP');
    expect(nm?.trendEur).toBe(100);
    expect(nm?.lowEur).toBe(80);
    expect(nm?.label).toBe('Cardmarket Price Guide');
    expect(nm?.caveat).toContain('not a Lowest Listing');
    expect(lp?.trendEur).toBe(nm?.trendEur);
    expect(lp?.lowEur).toBe(nm?.lowEur);
    const reference = guideReferenceForQuote(nm, variant, 'en', 'NM');
    expect(reference?.kind).toBe('guide');
    expect(reference?.isExact).toBe(false);
    expect(reference?.title).toBe('Cardmarket Price Guide trend');
    const unverified = guide.getGuide(
      guideVariant({
        cardmarketGuide: {
          ...guideVariant().cardmarketGuide!,
          mappingStatus: 'ambiguous',
        },
      }),
      'en',
      'NM'
    );
    expect(unverified).toBeNull();
  });

  it('returns not-configured (501) when the proxy has no credentials, and still resolves the Price Guide fallback', async () => {
    const fetcher = vi.fn(async () =>
      new Response(JSON.stringify({ status: 'not-configured', reason: 'Add server secrets.' }), {
        status: 501,
        headers: { 'Content-Type': 'application/json' },
      })
    ) as unknown as typeof fetch;
    const provider = new ActualListingsProvider({ endpoint: '/api/cardmarket/listings', fetcher });
    const resolved = await resolveCardPrice(card(), guideVariant(), 'NM', { provider });
    expect(resolved.listings.status).toBe('not-configured');
    expect(resolved.listings.lowest).toBeNull();
    expect(resolved.guide?.trendEur).toBe(100);
    expect(resolved.guide?.lowEur).toBe(80);
    expect(resolved.reference?.amountEur).toBe(100);
    expect(resolved.reference?.kind).toBe('guide');
  });

  it('returns the lowest English listing when the proxy is configured and filters all listed rows', async () => {
    const fetcher = vi.fn(async () =>
      new Response(
        JSON.stringify({
          status: 'ready',
          provider: 'Test Provider',
          listings: [
            rawListing({ id: 'it', language: 'it', price: 16 }),
            rawListing({ id: 'en', language: 'en', price: 22 }),
            rawListing({ id: 'de', language: 'de', price: 19 }),
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    ) as unknown as typeof fetch;
    const provider = new ActualListingsProvider({ fetcher });
    const resolved = await resolveCardPrice(card(), guideVariant(), 'NM', { provider });
    expect(resolved.listings.status).toBe('ready');
    expect(resolved.listings.provider).toBe('Test Provider');
    expect(resolved.listings.lowest?.priceEur).toBe(22);
    expect(resolved.listings.lowest?.language).toBe('en');
    // Price Guide fallback is still separate and is not called Lowest Listing.
    expect(resolved.guide?.label).toBe('Cardmarket Price Guide');
  });

  it('treats a non-JSON static fallback response as not configured', async () => {
    const fetcher = vi.fn(async () =>
      new Response('<!doctype html><html></html>', { status: 200, headers: { 'Content-Type': 'text/html' } })
    ) as unknown as typeof fetch;
    const provider = new ActualListingsProvider({ fetcher });
    const result = await provider.getListings(query());
    expect(result.status).toBe('not-configured');
    expect(result.lowest).toBeNull();
  });

  it('times out a slow listing request and returns error status without blocking', async () => {
    const fetcher = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        })
    ) as unknown as typeof fetch;
    const provider = new ActualListingsProvider({ fetcher });
    const result = await provider.getListings(query(), { timeoutMs: 15 });
    expect(result.status).toBe('error');
    expect(result.reason).toMatch(/timed out/i);
    expect(result.lowest).toBeNull();
  });

  it('surfaces no-listings instead of substituting another language', async () => {
    const fetcher = vi.fn(async () =>
      new Response(
        JSON.stringify({ status: 'ready', listings: [rawListing({ id: 'it', language: 'it', price: 16 })] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    ) as unknown as typeof fetch;
    const provider = new ActualListingsProvider({ fetcher });
    const result = await provider.getListings(query({ language: 'en' }));
    expect(result.status).toBe('no-listings');
    expect(result.lowest).toBeNull();
    expect(result.reason).toContain('No English listings found');
  });
});

describe('Server-side listings proxy preparation', () => {
  it('returns 501 not-configured without server secrets and never echoes a key', async () => {
    const { handleListingsRequest } = await import('../../server/cardmarketListings.mjs');
    const request = new Request('https://example.test/api/cardmarket/listings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: query() }),
    });
    const response = await handleListingsRequest(request, {});
    expect(response.status).toBe(501);
    const body = await response.json();
    expect(body.status).toBe('not-configured');
    expect(JSON.stringify(body)).not.toContain('test-secret-key');
  });

  it('rejects non-POST methods', async () => {
    const { handleListingsRequest } = await import('../../server/cardmarketListings.mjs');
    const response = await handleListingsRequest(new Request('https://example.test/api/cardmarket/listings'), {});
    expect(response.status).toBe(405);
  });

  it('sends the server secret only to the approved provider and returns listings', async () => {
    const { handleListingsRequest } = await import('../../server/cardmarketListings.mjs');
    const fetcher = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.headers).toMatchObject({ Authorization: 'Bearer test-secret-key' });
      return new Response(JSON.stringify({ listings: [rawListing()] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    const request = new Request('https://example.test/api/cardmarket/listings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: query() }),
    });
    const response = await handleListingsRequest(
      request,
      {
        CARDMARKET_LISTINGS_API_URL: 'https://approved-provider.example/listings',
        CARDMARKET_LISTINGS_API_KEY: 'test-secret-key',
        CARDMARKET_LISTINGS_PROVIDER: 'Test Provider',
      },
      fetcher
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.status).toBe('ready');
    expect(body.provider).toBe('Test Provider');
    expect(body.listings).toHaveLength(1);
    expect(JSON.stringify(body)).not.toContain('test-secret-key');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
