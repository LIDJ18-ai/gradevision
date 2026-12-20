import { describe, expect, it } from 'vitest';
import fixture from './fixtures/cardmarket-real-sample.json';
import type { CardmarketMappingCard, CardmarketMappingRecord, IdentifiedCard, VariantOption } from '@/types';
import type { TcgCardDetail } from '@/lib/tcgdex';
import {
  buildCardmarketMapping,
  buildVariantGuide,
  canonicalCardName,
  parseOfficialPriceGuide,
  parseOfficialProducts,
  productNameMatchesCard,
  type CardmarketCatalogueData,
} from '@/lib/cardmarket';
import { buildIdentifiedCard } from '@/lib/variants';
import {
  CARDMARKET_TREND_TITLE,
  cardmarketReferenceFor,
  officialCardmarketReference,
  priceReferenceBadge,
  priceReferenceLabel,
} from '@/lib/pricing';
import { CONDITION_BY_CODE } from '@/data/languages';

function fixtureCatalogue(): CardmarketCatalogueData {
  const priceGuide = parseOfficialPriceGuide(fixture.priceGuide);
  const productsFile = parseOfficialProducts(fixture.products);
  return {
    meta: {
      gameId: 6,
      sourceKey: 'fixture-source-key',
      priceGuideCreatedAt: priceGuide.createdAt,
      productsCreatedAt: productsFile.createdAt,
      priceGuideLastModified: null,
      productsLastModified: null,
      mirrorGeneratedAt: null,
      updatedAt: '2026-12-20T20:00:00.000Z',
      lastCheckedAt: '2026-12-20T20:00:00.000Z',
      productCount: productsFile.entries.length,
      priceCount: priceGuide.entries.length,
    },
    products: new Map(productsFile.entries.map((product) => [product.idProduct, product])),
    prices: new Map(priceGuide.entries.map((price) => [price.idProduct, price])),
  };
}

interface FixtureRunCard {
  card: IdentifiedCard;
  enriched: IdentifiedCard;
  mapping: CardmarketMappingRecord;
  guides: Array<{ variant: VariantOption; status: string; trend: number | null; low: number | null; column: string }>;
}

function runFixture(): { data: CardmarketCatalogueData; runs: FixtureRunCard[] } {
  const data = fixtureCatalogue();
  const setExpansions = new Map<string, number>();
  const claims = new Map<number, string>();
  const runs: FixtureRunCard[] = [];

  for (const raw of fixture.cards) {
    const card = buildIdentifiedCard(raw as unknown as TcgCardDetail, { language: 'en', tcgdexLanguage: 'en' });
    const identity: CardmarketMappingCard = {
      cardId: card.id,
      name: card.name,
      localId: card.localId,
      setId: card.setId,
      setName: card.setName,
      variants: card.variants.map((variant) => ({
        finish: variant.finish,
        productId: variant.cardmarketProductId ?? null,
      })),
    };
    const result = buildCardmarketMapping(identity, {
      products: data.products,
      expectedExpansion: setExpansions.get(card.setId) ?? null,
      claims,
      now: '2026-12-20T20:00:00.000Z',
      dataSourceKey: data.meta.sourceKey,
    });
    if (result.suggestedExpansion != null && !setExpansions.has(card.setId)) {
      setExpansions.set(card.setId, result.suggestedExpansion);
    }
    for (const claim of result.verifiedClaims) {
      if (!claims.has(claim.productId)) claims.set(claim.productId, claim.cardId);
    }

    const guides = card.variants.map((variant) => {
      const guide = buildVariantGuide(
        { finish: variant.finish, finishMatch: variant.finishMatch, cardmarketProductId: variant.cardmarketProductId },
        result.mapping,
        data.prices,
        data.meta
      );
      return { variant, status: guide.mappingStatus, trend: guide.trend, low: guide.low, column: guide.priceColumn };
    });
    const enriched: IdentifiedCard = {
      ...card,
      variants: card.variants.map((variant) => {
        const guide = buildVariantGuide(
          { finish: variant.finish, finishMatch: variant.finishMatch, cardmarketProductId: variant.cardmarketProductId },
          result.mapping,
          data.prices,
          data.meta
        );
        return { ...variant, cardmarketGuide: guide, guideLow: guide.low, guideTrend: guide.trend };
      }),
    };
    runs.push({ card, enriched, mapping: result.mapping, guides });
  }
  return { data, runs };
}

describe('official Cardmarket file parsing', () => {
  it('reads the real fixture with the official structure and EUR fields', () => {
    const priceGuide = parseOfficialPriceGuide(fixture.priceGuide);
    const products = parseOfficialProducts(fixture.products);
    expect(priceGuide.createdAt).toBe('2026-12-20T02:41:23+0100');
    expect(products.createdAt).toBe('2026-12-20T09:48:13+0100');
    expect(priceGuide.entries).toHaveLength(62);
    expect(products.entries).toHaveLength(62);
    const arcanine = priceGuide.entries.find((row) => row.idProduct === 825901)!;
    expect(arcanine).toMatchObject({ low: 0.02, trend: 0.05, avg: 0.04, avg1: 0.08, avg7: 0.05, avg30: 0.05 });
    expect(arcanine).toMatchObject({ lowHolo: 0.02, trendHolo: 0.22, avg30Holo: 0.25 });
    expect(products.entries.find((row) => row.idProduct === 825901)).toMatchObject({
      name: 'Arcanine [Flare | Punishing Fang]',
      idExpansion: 6096,
      idCategory: 51,
    });
  });

  it('keeps null, zero and positive prices distinct and rejects broken files', () => {
    const parsed = parseOfficialPriceGuide({
      version: 1,
      createdAt: '2026-12-20T00:00:00+0100',
      priceGuides: [
        {
          idProduct: 1,
          trend: 0,
          low: 9.95,
          avg: null,
          avg1: 0,
          avg7: null,
          avg30: 4.5,
          'trend-holo': 0,
          'low-holo': null,
          'avg30-holo': 1.25,
        },
      ],
    });
    expect(parsed.entries[0]).toMatchObject({
      trend: 0,
      low: 9.95,
      avg: null,
      avg1: 0,
      avg7: null,
      avg30: 4.5,
      trendHolo: 0,
      lowHolo: null,
      avg30Holo: 1.25,
    });
    expect(() => parseOfficialPriceGuide({ createdAt: 'x' })).toThrow();
    expect(() => parseOfficialProducts({ createdAt: 'x' })).toThrow();
  });
});

describe('card-to-product name and mapping checks', () => {
  it('matches whole names and rejects a same-prefix different card', () => {
    expect(productNameMatchesCard('Arcanine', 'Arcanine [Flare | Punishing Fang]')).toBe(true);
    expect(productNameMatchesCard('Arcanine', 'Arcanine ex [Raging Claws | Bright Flame]')).toBe(false);
    expect(productNameMatchesCard('Arcanine', 'Fan Rotom Lv.46 [Fan Shift | Spin Storm | Air Slash]')).toBe(false);
    expect(productNameMatchesCard('Arcanine G', 'Arcanine [G] Lv.60 [Extreme Speed | Overrun]')).toBe(true);
    expect(productNameMatchesCard('Arcanine', 'Arcanine [G] Lv.60 [Extreme Speed | Overrun]')).toBe(false);
    expect(productNameMatchesCard('Charizard ex', 'Charizard ex [Infernal Reign | Burning Darkness]')).toBe(true);
    expect(productNameMatchesCard('Umbreon ☆', 'Umbreon Gold Star [Dark Ray | Feint Attack]')).toBe(true);
    expect(productNameMatchesCard('Pikachu δ', 'Pikachu δ Delta Species [Electric Punch | Heavy Metal]')).toBe(true);
    expect(canonicalCardName("Farfetch'd")).toBe('farfetch d');
  });

  it('marks a product claimed by another TCGdex card as ambiguous', () => {
    const data = fixtureCatalogue();
    const result = buildCardmarketMapping(
      {
        cardId: 'sv10-028',
        name: 'Arcanine',
        localId: '028',
        setId: 'sv10',
        setName: 'Destined Rivals',
        variants: [{ finish: 'normal', productId: 825901 }],
      },
      {
        products: data.products,
        expectedExpansion: 6096,
        claims: new Map([[825901, 'sv10-other']]),
        now: 'now',
        dataSourceKey: 'key',
      }
    );
    expect(result.mapping.status).toBe('ambiguous');
    expect(result.mapping.variants[0]).toMatchObject({ productId: 825901, status: 'ambiguous' });
    expect(result.mapping.variants[0].reason).toContain('sv10-other');
  });

  it('marks another expansion as ambiguous, but allows one product for Normal and Reverse', () => {
    const data = fixtureCatalogue();
    const wrongExpansion = buildCardmarketMapping(
      {
        cardId: 'sv03-125',
        name: 'Charizard ex',
        localId: '125',
        setId: 'sv03',
        setName: 'Obsidian Flames',
        variants: [{ finish: 'holo', productId: 756342 }],
      },
      { products: data.products, expectedExpansion: 5385, now: 'now', dataSourceKey: 'key' }
    );
    expect(wrongExpansion.mapping.status).toBe('ambiguous');
    expect(wrongExpansion.mapping.variants[0].reason).toContain('expansion 5620');

    const shared = buildCardmarketMapping(
      {
        cardId: 'sv10-028',
        name: 'Arcanine',
        localId: '028',
        setId: 'sv10',
        setName: 'Destined Rivals',
        variants: [
          { finish: 'normal', productId: 825901 },
          { finish: 'reverse', productId: 825901 },
        ],
      },
      { products: data.products, expectedExpansion: 6096, now: 'now', dataSourceKey: 'key' }
    );
    expect(shared.mapping.status).toBe('verified');
    expect(shared.mapping.variants.map((variant) => variant.status)).toEqual(['verified', 'verified']);
    expect(shared.verifiedClaims).toEqual([{ productId: 825901, cardId: 'sv10-028' }]);
  });
});

describe('real 30+ product mapping sample', () => {
  it('verifies real product IDs, catches wrong TCGdex links and keeps missing prices missing', () => {
    const { data, runs } = runFixture();
    const linkedProductIds = new Set<number>();
    for (const run of runs) {
      for (const variant of run.card.variants) {
        if (variant.cardmarketProductId != null) linkedProductIds.add(variant.cardmarketProductId);
      }
    }
    const verifiedProductIds = new Set<number>();
    const ambiguousProductIds = new Set<number>();
    for (const run of runs) {
      for (const guide of run.guides) {
        const productId = guide.variant.cardmarketProductId;
        if (productId == null) continue;
        if (guide.status === 'verified') verifiedProductIds.add(productId);
        if (guide.status === 'ambiguous') ambiguousProductIds.add(productId);
      }
    }
    const wrongLinks = runs.filter((run) => ['pl2-1', 'tk-sm-r-14', 'ecard1-56'].includes(run.card.id));
    const zeroTrendCards = runs.filter((run) => ['sv04.5-018', 'sv03.5-025', 'sv08.5-059'].includes(run.card.id));
    const zeroTrendProductIds = [794904, 794911, 806491];

    expect(data.products.size).toBe(62);
    expect(data.prices.size).toBe(62);
    expect(runs.length).toBeGreaterThanOrEqual(30);
    expect(linkedProductIds.size).toBe(62);
    expect(verifiedProductIds.size).toBe(55);
    expect(ambiguousProductIds.size).toBe(4);
    expect(runs.filter((run) => run.mapping.status === 'unverified')).toHaveLength(3);
    expect(runs.filter((run) => run.mapping.status === 'verified')).toHaveLength(37);
    // The three bad TCGdex links must never become verified prices.
    expect(wrongLinks).toHaveLength(3);
    for (const run of wrongLinks) {
      expect(run.mapping.status).toBe('unverified');
      expect(run.guides.every((guide) => guide.status !== 'verified' && guide.trend == null)).toBe(true);
    }
    // Missing / zero Trend stays null while Low remains available separately.
    for (const productId of zeroTrendProductIds) {
      expect(data.prices.get(productId)?.trend).toBe(0);
      expect(data.prices.get(productId)?.low).toBeGreaterThan(0);
    }
    for (const run of zeroTrendCards) {
      expect(run.mapping.status).toBe('verified');
      for (const productId of zeroTrendProductIds) {
        const guide = run.guides.find((entry) => entry.variant.cardmarketProductId === productId);
        if (!guide) continue;
        const price = data.prices.get(productId)!;
        expect(guide.status).toBe('verified');
        if (guide.column === 'regular') {
          // Zero regular Trend must stay missing, never become €0.
          expect(guide.trend).toBeNull();
          expect(guide.low).toBe(price.low);
          const enrichedVariant = run.enriched.variants.find((variant) => variant.cardmarketProductId === productId)!;
          expect(enrichedVariant.cardmarketGuide?.note).toContain('Trend is zero');
          expect(cardmarketReferenceFor(enrichedVariant, 'en', CONDITION_BY_CODE.NM)).toBeNull();
        } else {
          // The same product has a positive holo value, so a confidently matched Reverse Holo uses it.
          expect(guide.trend).toBe(price.trendHolo);
          expect(guide.low).toBe(price.lowHolo);
          expect(guide.trend).toBeGreaterThan(0);
        }
      }
    }
    expect(zeroTrendCards.some((run) => run.guides.some((guide) => zeroTrendProductIds.includes(guide.variant.cardmarketProductId ?? 0)))).toBe(true);
    // The special stamped Charizard ex printings are in different Cardmarket expansions.
    const charizard = runs.find((run) => run.card.id === 'sv03-125')!;
    expect(charizard.mapping.status).toBe('verified');
    expect(charizard.mapping.variants.filter((variant) => variant.status === 'ambiguous').length).toBeGreaterThan(0);
  });
});

describe('Arcanine Destined Rivals price and buying calculation', () => {
  it('uses product 825901, Trend 0.05 as the guide and keeps Low 0.02 separate', () => {
    const { runs } = runFixture();
    const run = runs.find((entry) => entry.card.id === 'sv10-028')!;
    expect(run.mapping.status).toBe('verified');
    const normal = run.enriched.variants.find((variant) => variant.finish === 'normal')!;
    const reverse = run.enriched.variants.find((variant) => variant.finish === 'reverse')!;
    expect(normal.cardmarketProductId).toBe(825901);
    expect(normal.finishMatch).toBe('verified');
    expect(normal.cardmarketGuide).toMatchObject({
      mappingStatus: 'verified',
      priceColumn: 'regular',
      trend: 0.05,
      low: 0.02,
    });
    expect(normal.cardmarketGuide?.fields).toMatchObject({ avg: 0.04, avg1: 0.08, avg7: 0.05, avg30: 0.05 });
    // Reverse Holo shares product 825901 and uses the real holo fields.
    expect(reverse.finishMatch).toBe('verified');
    expect(reverse.cardmarketGuide).toMatchObject({
      mappingStatus: 'verified',
      priceColumn: 'holo',
      trend: 0.22,
      low: 0.02,
    });
    const reference = cardmarketReferenceFor(normal, 'en', CONDITION_BY_CODE.NM)!;
    expect(reference.title).toBe(CARDMARKET_TREND_TITLE);
    expect(reference.amountEur).toBe(0.05);
    expect(reference.source).toContain('Cardmarket official');
    expect(reference.caveat).toContain('not an English Near Mint price');
    expect(reference.caveat).toContain('not a Lowest Listing');
    expect(priceReferenceBadge(reference)).toBe('Cardmarket Price Guide');
    expect(priceReferenceLabel(reference)).toContain('Cardmarket Price Guide trend');
    expect(officialCardmarketReference(normal, 'en', CONDITION_BY_CODE.NM)?.amountEur).toBe(0.05);
  });

  it('falls back to the regular price column with an explanation when finish is not confident', () => {
    const { data, runs } = runFixture();
    const run = runs.find((entry) => entry.card.id === 'sv10-028')!;
    const guide = buildVariantGuide(
      { finish: 'reverse', finishMatch: 'unverified', cardmarketProductId: 825901 },
      run.mapping,
      data.prices,
      data.meta
    );
    expect(guide.priceColumn).toBe('regular');
    expect(guide.trend).toBe(0.05);
    expect(guide.priceColumnReason).toContain('finish could not be confidently matched');
    expect(guide.note).toContain('Regular Cardmarket Price Guide values');
  });

  it('does not use holo fields when Cardmarket has no separate holo value', () => {
    const data = fixtureCatalogue();
    const mapping: CardmarketMappingRecord = {
      key: 'sv03-125',
      cardId: 'sv03-125',
      name: 'Charizard ex',
      localId: '125',
      setId: 'sv03',
      setName: 'Obsidian Flames',
      status: 'verified',
      idExpansion: 5385,
      variants: [{ productId: 725205, finish: 'holo', status: 'verified', reason: 'ok' }],
      reason: 'ok',
      verifiedAt: 'now',
      dataSourceKey: 'key',
    };
    const guide = buildVariantGuide(
      { finish: 'holo', finishMatch: 'verified', cardmarketProductId: 725205 },
      mapping,
      data.prices,
      data.meta
    );
    expect(guide.priceColumn).toBe('regular');
    expect(guide.trend).toBe(3.82);
    expect(guide.low).toBe(2);
    expect(guide.note).toContain('no separate holo value');
  });

  it('returns no price when regular Trend is zero even when Low is available', () => {
    const data = fixtureCatalogue();
    const mapping: CardmarketMappingRecord = {
      key: 'sv04.5-018',
      cardId: 'sv04.5-018',
      name: 'Pikachu',
      localId: '018',
      setId: 'sv04.5',
      setName: 'Paldean Fates',
      status: 'verified',
      idExpansion: 5546,
      variants: [{ productId: 794904, finish: 'normal', status: 'verified', reason: 'ok' }],
      reason: 'ok',
      verifiedAt: 'now',
      dataSourceKey: 'key',
    };
    const guide = buildVariantGuide(
      { finish: 'normal', finishMatch: 'verified', cardmarketProductId: 794904 },
      mapping,
      data.prices,
      data.meta
    );
    expect(guide.mappingStatus).toBe('verified');
    expect(guide.trend).toBeNull();
    expect(guide.low).toBe(15);
    expect(guide.note).toContain('Trend is zero');
    const variant: VariantOption = {
      id: 'v',
      finish: 'normal',
      finishLabel: 'Normal',
      detail: '',
      cardmarketProductId: 794904,
      guideLow: guide.low,
      guideUpdated: null,
      finishMatch: 'verified',
      cardmarketGuide: guide,
      guideTrend: guide.trend,
    };
    expect(cardmarketReferenceFor(variant, 'en', CONDITION_BY_CODE.NM)).toBeNull();
  });

  it('returns no price for an unverified mapping instead of borrowing another price', () => {
    const data = fixtureCatalogue();
    const mapping: CardmarketMappingRecord = {
      key: 'pl2-1',
      cardId: 'pl2-1',
      name: 'Arcanine',
      localId: '1',
      setId: 'pl2',
      setName: 'Rising Rivals',
      status: 'unverified',
      idExpansion: null,
      variants: [{ productId: 278570, finish: 'holo', status: 'unverified', reason: 'name mismatch' }],
      reason: 'name mismatch',
      verifiedAt: 'now',
      dataSourceKey: 'key',
    };
    const guide = buildVariantGuide(
      { finish: 'holo', finishMatch: 'verified', cardmarketProductId: 278570 },
      mapping,
      data.prices,
      data.meta
    );
    expect(guide.mappingStatus).toBe('unverified');
    expect(guide.trend).toBeNull();
    const variant: VariantOption = {
      id: 'v',
      finish: 'holo',
      finishLabel: 'Holo',
      detail: '',
      cardmarketProductId: 278570,
      guideLow: null,
      guideUpdated: null,
      finishMatch: 'verified',
      cardmarketGuide: guide,
      guideTrend: null,
    };
    expect(cardmarketReferenceFor(variant, 'en', CONDITION_BY_CODE.NM)).toBeNull();
  });
});
