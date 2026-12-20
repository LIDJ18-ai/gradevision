import { describe, expect, it } from 'vitest';
import type { TcgCardDetail, TcgPrice } from '@/lib/tcgdex';
import { buildIdentifiedCard, buildVariantOptions, finishFromRaw, pickGuideLow, variantLabel } from '@/lib/variants';
import {
  cardmarketFilterText,
  cardmarketProductUrl,
  guideReference,
  MANUAL_VERIFIED_LABEL,
  manualReference,
} from '@/lib/pricing';
import { CONDITION_BY_CODE } from '@/data/languages';

function price(overrides: Partial<TcgPrice> = {}): TcgPrice {
  return {
    updated: '2026-12-20T09:20:21.788Z',
    unit: 'EUR',
    low: null,
    'low-holo': null,
    ...overrides,
  };
}

describe('finish mapping', () => {
  it('never confuses Reverse Holo with Holo or Normal across languages', () => {
    expect(finishFromRaw('Normal')).toBe('normal');
    expect(finishFromRaw('Holo')).toBe('holo');
    expect(finishFromRaw('Reverse')).toBe('reverse');
    expect(finishFromRaw('Reverse Holo')).toBe('reverse');
    expect(finishFromRaw('básico')).toBe('normal');
    expect(finishFromRaw('reversa')).toBe('reverse');
    expect(finishFromRaw('Normale')).toBe('normal');
  });

  it('uses low-holo only for reverse holo and keeps missing prices missing', () => {
    const pricing = price({ low: 0.05, 'low-holo': 0.19 });
    expect(pickGuideLow(pricing, 'normal')).toMatchObject({ guideLow: 0.05, priceField: 'low' });
    expect(pickGuideLow(pricing, 'holo')).toMatchObject({ guideLow: 0.05, priceField: 'low' });
    expect(pickGuideLow(pricing, 'reverse')).toMatchObject({ guideLow: 0.19, priceField: 'low-holo' });
    expect(pickGuideLow(price({ low: 0, 'low-holo': null }), 'normal').guideLow).toBeNull();
    expect(pickGuideLow(price({ low: 5, 'low-holo': null }), 'reverse').guideLow).toBeNull();
    expect(pickGuideLow(null, 'normal').guideLow).toBeNull();
  });
});

describe('variant options', () => {
  it('gives Normal and Reverse Holo separate, correct guide prices', () => {
    const detail = {
      id: 'sv03-063',
      localId: '063',
      name: 'Magnemite',
      variants_detailed: [
        {
          type: 'Normal',
          size: 'Standard',
          thirdParty: { cardmarket: 725143 },
          pricing: { cardmarket: price({ idProduct: 725143, low: 0.02, 'low-holo': 0.11 }) },
        },
        {
          type: 'Reverse',
          size: 'Standard',
          thirdParty: { cardmarket: 725143 },
          pricing: { cardmarket: price({ idProduct: 725143, low: 0.02, 'low-holo': 0.11 }) },
        },
      ],
    } as unknown as TcgCardDetail;

    const options = buildVariantOptions(detail);
    expect(options).toHaveLength(2);
    const normal = options.find((option) => option.finish === 'normal')!;
    const reverse = options.find((option) => option.finish === 'reverse')!;
    expect(normal.guideLow).toBe(0.02);
    expect(normal.priceField).toBe('low');
    expect(normal.finishLabel).toBe('Normal');
    expect(reverse.guideLow).toBe(0.11);
    expect(reverse.priceField).toBe('low-holo');
    expect(reverse.finishLabel).toBe('Reverse Holo');
    expect(normal.id).not.toBe(reverse.id);
  });

  it('uses low for a holo-only card', () => {
    const options = buildVariantOptions({
      id: 'sv03-125',
      localId: '125',
      name: 'Charizard ex',
      variants_detailed: [
        {
          type: 'holo',
          thirdParty: { cardmarket: 725205 },
          pricing: { cardmarket: price({ idProduct: 725205, low: 2, 'low-holo': null }) },
        },
      ],
    } as unknown as TcgCardDetail);
    expect(options).toHaveLength(1);
    expect(options[0].finish).toBe('holo');
    expect(options[0].guideLow).toBe(2);
  });

  it('labels duplicate Holo products with their Cardmarket product IDs', () => {
    const make = (productId: number, low: number) => ({
      type: 'holo',
      thirdParty: { cardmarket: productId },
      pricing: { cardmarket: price({ idProduct: productId, low }) },
    });
    const options = buildVariantOptions({
      id: 'sv03-125',
      localId: '125',
      name: 'Charizard ex',
      variants_detailed: [make(725205, 2), make(749033, 3.95), make(756342, 8.01)],
    } as unknown as TcgCardDetail);
    expect(options).toHaveLength(3);
    expect(options[0].detail).toContain('Cardmarket product #725205');
    expect(options[1].detail).toContain('Cardmarket product #749033');
    expect(variantLabel(options[0])).toContain('Holo');
    expect(variantLabel(options[0])).toContain('#725205');
  });

  it('uses the top-level price for generated variants such as reverse + holo', () => {
    const options = buildVariantOptions({
      id: 'swsh1-58',
      localId: '58',
      name: 'Inteleon',
      thirdParty: { cardmarket: 427216 },
      pricing: { cardmarket: price({ idProduct: 427216, low: 0.05, 'low-holo': 0.19 }) },
      variants_detailed: [
        { type: 'reverse', size: 'Standard', variantId: 'generated' },
        { type: 'holo', size: 'Standard', variantId: 'generated' },
      ],
    } as unknown as TcgCardDetail);
    const reverse = options.find((option) => option.finish === 'reverse')!;
    const holo = options.find((option) => option.finish === 'holo')!;
    expect(reverse.guideLow).toBe(0.19);
    expect(holo.guideLow).toBe(0.05);
    expect(reverse.cardmarketProductId).toBe(427216);
  });

  it('does not borrow the top-level price for a different Cardmarket product', () => {
    const options = buildVariantOptions({
      id: 'x-1',
      localId: '1',
      name: 'Test',
      thirdParty: { cardmarket: 111 },
      pricing: { cardmarket: price({ idProduct: 111, low: 12 }) },
      variants_detailed: [{ type: 'holo', thirdParty: { cardmarket: 999 }, pricing: null }],
    } as unknown as TcgCardDetail);
    expect(options[0].cardmarketProductId).toBe(999);
    expect(options[0].guideLow).toBeNull();
  });

  it('does not borrow the top-level price for a printing with no linked product', () => {
    const options = buildVariantOptions({
      id: 'base1-4',
      localId: '4',
      name: 'Charizard',
      thirdParty: { cardmarket: 273699 },
      pricing: { cardmarket: price({ idProduct: 273699, low: 80 }) },
      variants_detailed: [
        {
          type: 'holo',
          subtype: 'unlimited',
          size: 'standard',
          thirdParty: { cardmarket: 273699 },
          pricing: { cardmarket: price({ idProduct: 273699, low: 80 }) },
        },
        { type: 'holo', subtype: '1999-2000-copyright', size: 'standard' },
      ],
    } as unknown as TcgCardDetail);
    expect(options).toHaveLength(2);
    expect(options[1].detail).toContain('1999–2000 Copyright');
    expect(options[1].guideLow).toBeNull();
    expect(options[1].cardmarketProductId).toBeUndefined();
  });

  it('deduplicates identical entries and keeps edition details', () => {
    const detail = {
      id: 'base1-4',
      localId: '4',
      name: 'Charizard',
      variants_detailed: [
        { type: 'holo', subtype: 'unlimited', size: 'standard', thirdParty: { cardmarket: 273699 }, pricing: { cardmarket: price({ idProduct: 273699, low: 60 }) } },
        { type: 'holo', subtype: 'shadowless', stamp: ['1st-edition'], size: 'standard', thirdParty: { cardmarket: 660224 }, pricing: { cardmarket: price({ idProduct: 660224, low: 979 }) } },
        { type: 'holo', subtype: 'shadowless', stamp: ['1st-edition'], size: 'standard', thirdParty: { cardmarket: 660224 }, pricing: { cardmarket: price({ idProduct: 660224, low: 979 }) } },
        { type: 'holo', subtype: '1999-2000-copyright', size: 'standard' },
      ],
    } as unknown as TcgCardDetail;
    const options = buildVariantOptions(detail);
    expect(options).toHaveLength(3);
    expect(options[0].detail).toBe('Unlimited');
    expect(options[0].guideLow).toBe(60);
    expect(options[1].detail).toBe('Shadowless · 1st Edition');
    expect(options[1].guideLow).toBe(979);
    expect(options[2].detail).toContain('1999–2000 Copyright');
    expect(options[2].guideLow).toBeNull();
  });

  it('returns one Standard option when the catalogue has no variant data', () => {
    const options = buildVariantOptions({ id: 'x-2', localId: '2', name: 'Test' } as unknown as TcgCardDetail);
    expect(options).toHaveLength(1);
    expect(options[0].finishLabel).toBe('Standard');
    expect(options[0].guideLow).toBeNull();
  });

  it('builds identity fields and keeps total set size separate from the printed total', () => {
    const card = buildIdentifiedCard(
      {
        id: 'sv03-125',
        localId: '125',
        name: 'Charizard ex',
        rarity: 'Double rare',
        category: 'Pokemon',
        image: 'https://assets.tcgdex.net/en/sv/sv03/125',
        set: { id: 'sv03', name: 'Obsidian Flames', cardCount: { official: 197, total: 230 } },
        variants_detailed: [{ type: 'holo' }],
      } as unknown as TcgCardDetail,
      { language: 'en', tcgdexLanguage: 'en' }
    );
    expect(card.setOfficial).toBe(197);
    expect(card.setTotal).toBe(230);
    expect(card.rarity).toBe('Double rare');
    expect(card.key).toBe('en:sv03-125');
  });
});

describe('honest price references', () => {
  const reverseVariant = {
    id: 'v1',
    finish: 'reverse' as const,
    finishLabel: 'Reverse Holo',
    detail: 'Standard',
    cardmarketProductId: 725143,
    guideLow: 109.99,
    guideUpdated: '2026-12-20T09:20:21.788Z',
  };
  const missingVariant = { ...reverseVariant, guideLow: null };

  it('labels the Cardmarket guide low as non-exact and includes the selected condition', () => {
    const reference = guideReference(reverseVariant, 'en', CONDITION_BY_CODE.LP);
    expect(reference).not.toBeNull();
    expect(reference!.amountEur).toBe(109.99);
    expect(reference!.kind).toBe('guide');
    expect(reference!.isExact).toBe(false);
    expect(reference!.title).toBe('Cardmarket guide low');
    expect(reference!.caveat).toContain('Light Played (LP)');
    expect(reference!.caveat).toContain('not an exact lowest listing');
    expect(reference!.caveat).not.toContain('Near Mint');
  });

  it('returns no guide reference when the guide low is missing', () => {
    expect(guideReference(missingVariant, 'en', CONDITION_BY_CODE.NM)).toBeNull();
  });

  it('creates an exact manual reference only for a positive manually entered price', () => {
    const manual = manualReference(
      { amountEur: 87.5, checkedAt: '2026-12-20T10:00:00.000Z' },
      'de',
      reverseVariant,
      CONDITION_BY_CODE.NM
    );
    expect(manual).not.toBeNull();
    expect(manual!.kind).toBe('manual');
    expect(manual!.isExact).toBe(true);
    expect(manual!.title).toBe('MANUALLY VERIFIED CARDMARKET LISTING');
    expect(manual!.title).toBe(MANUAL_VERIFIED_LABEL);
    expect(manual!.amountEur).toBe(87.5);
    expect(manual!.source).toContain('Manual');
    expect(manual!.caveat).toContain('German');
    expect(manual!.caveat).toContain('Reverse Holo');
    expect(manual!.caveat).toContain('Near Mint (NM)');
    expect(manual!.caveat).toContain('did not fetch');
    expect(manualReference({ amountEur: 0, checkedAt: 'now' }, 'en', reverseVariant, CONDITION_BY_CODE.NM)).toBeNull();
    expect(manualReference({ amountEur: -4, checkedAt: 'now' }, 'en', reverseVariant, CONDITION_BY_CODE.NM)).toBeNull();
  });

  it('builds a Cardmarket product URL only from a positive integer product ID', () => {
    expect(cardmarketProductUrl(725205)).toBe('https://www.cardmarket.com/en/Pokemon/Products?idProduct=725205');
    for (const bad of [null, undefined, 0, -1, 12.5, Number.NaN]) {
      expect(cardmarketProductUrl(bad)).toBeNull();
    }
  });

  it('includes the exact selected language, variant and condition in the manual filter text', () => {
    expect(cardmarketFilterText('de', reverseVariant, CONDITION_BY_CODE.LP)).toBe(
      'German · Reverse Holo · Light Played (LP)'
    );
  });
});
