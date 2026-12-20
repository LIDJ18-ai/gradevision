import { describe, expect, it } from 'vitest';
import type {
  BuyingListItem,
  ConditionCode,
  IdentifiedCard,
  PhotoInput,
  PriceReference,
  VariantOption,
} from '@/types';
import {
  buyingListCsvFilename,
  buyingListToCsv,
  makeBuyingListItem,
  recalculateBuyingListItem,
  summarizeBuyingList,
} from '@/lib/buyingList';
import {
  DEFAULT_PREFERENCES,
  sanitisePreferences,
  shouldSkipOptions,
} from '@/lib/preferences';

const variant: VariantOption = {
  id: 'holo',
  finish: 'holo',
  finishLabel: 'Holo',
  detail: 'Cardmarket product 12345',
  cardmarketProductId: 12345,
  guideLow: 2,
  guideUpdated: '2026-12-19T09:00:00.000Z',
  priceField: 'low-holo',
};

function makeCard(variants: VariantOption[] = [variant]): IdentifiedCard {
  return {
    key: 'en:sv03-125',
    id: 'sv03-125',
    name: 'Charizard ex',
    localId: '125',
    language: 'en',
    tcgdexLanguage: 'en',
    imageBase: 'https://assets.tcgdex.net/en/sv/sv03/125',
    setName: 'Obsidian Flames',
    setId: 'sv03',
    setOfficial: 197,
    setTotal: 197,
    rarity: 'Double rare',
    category: 'Pokemon',
    setCode: 'OBF',
    variants,
    matchScore: 0.95,
    matchReasons: ['name matches'],
    confidence: 'high',
  };
}

const photo: PhotoInput = {
  dataUrl: 'data:image/jpeg;base64,AAAA',
  width: 900,
  height: 1260,
};

function guideReference(amountEur: number): PriceReference {
  return {
    kind: 'guide',
    amountEur,
    isExact: false,
    title: 'Cardmarket guide low',
    source: 'Cardmarket public price guide, via TCGdex',
    updatedAt: '2026-12-19T09:00:00.000Z',
    availability: 'Guide · not exact',
    caveat: 'Guide low, not an exact listing.',
  };
}

function manualReference(amountEur: number): PriceReference {
  return {
    kind: 'manual',
    amountEur,
    isExact: true,
    title: 'MANUALLY VERIFIED CARDMARKET LISTING',
    source: 'Manual — checked by you on Cardmarket',
    updatedAt: '2026-12-19T10:00:00.000Z',
    availability: 'Exact listing — entered by you',
    caveat: 'Not checked live by PokeScan.',
  };
}

function makeItem(overrides: Partial<Parameters<typeof makeBuyingListItem>[0]> = {}): BuyingListItem {
  return makeBuyingListItem(
    {
      photo,
      card: makeCard(),
      variant,
      condition: 'NM',
      reference: guideReference(2),
      percentage: 80,
      buyingPriceEur: 1.6,
      ...overrides,
    },
    { id: 'item-1', createdAt: '2026-12-19T11:00:00.000Z' }
  );
}

describe('buying list items', () => {
  it('stores a guide reference separately from a manual exact reference', () => {
    const guideItem = makeItem();
    expect(guideItem.reference).toMatchObject({
      kind: 'guide',
      amountEur: 2,
      isExact: false,
      title: 'Cardmarket guide low',
    });
    expect(guideItem.guideLow).toBe(2);
    expect(guideItem.guideUpdatedAt).toBe('2026-12-19T09:00:00.000Z');
    expect(guideItem.buyingPriceEur).toBe(1.6);
    expect(guideItem.card).toMatchObject({
      name: 'Charizard ex',
      fullName: 'Charizard ex · Obsidian Flames 125/197',
      languageLabel: 'English',
      variantLabel: 'Holo · Cardmarket product 12345',
      finish: 'holo',
    });

    const manualItem = makeItem({ reference: manualReference(124.99), buyingPriceEur: 99.99 });
    expect(manualItem.reference).toMatchObject({
      kind: 'manual',
      amountEur: 124.99,
      isExact: true,
      title: 'MANUALLY VERIFIED CARDMARKET LISTING',
    });
    expect(manualItem.guideLow).toBe(2);
    expect(manualItem.buyingPriceEur).toBe(99.99);
  });

  it('rejects a card without a valid reference or buying price', () => {
    expect(() => makeItem({ reference: guideReference(0) })).toThrow();
    expect(() => makeItem({ reference: guideReference(-1) })).toThrow();
    expect(() => makeItem({ buyingPriceEur: Number.NaN })).toThrow();
  });

  it('totals cards, reference value, buying cost and savings in integer cents', () => {
    const first = makeItem();
    const second = makeItem({
      card: makeCard(),
      reference: manualReference(3.33),
      percentage: 80,
      buyingPriceEur: 2.66,
      condition: 'LP',
    });
    // Give the second item a distinct identity only where the summary needs it.
    second.id = 'item-2';

    expect(summarizeBuyingList([first, second])).toEqual({
      cardCount: 2,
      totalReferenceEur: 5.33,
      totalBuyingEur: 4.26,
      totalSavingsEur: 1.07,
    });
    expect(summarizeBuyingList([])).toEqual({
      cardCount: 0,
      totalReferenceEur: 0,
      totalBuyingEur: 0,
      totalSavingsEur: 0,
    });
  });
});

describe('editing a buying list item', () => {
  it('uses the stored guide low when switching a manual item back to guide', () => {
    const item = makeItem({ reference: manualReference(124.99), buyingPriceEur: 99.99 });
    const updated = recalculateBuyingListItem(item, {
      condition: 'LP',
      percentage: 75,
      referenceKind: 'guide',
    });
    expect(updated).not.toBeNull();
    expect(updated).toMatchObject({
      condition: 'LP',
      percentage: 75,
      guideLow: 2,
      buyingPriceEur: 1.5,
      reference: {
        kind: 'guide',
        amountEur: 2,
        isExact: false,
        title: 'Cardmarket guide low',
        source: 'Cardmarket public price guide, via TCGdex',
        updatedAt: '2026-12-19T09:00:00.000Z',
      },
    });
    // Editing never overwrites the manual spreadsheet-style note with a fake exact flag.
    expect(updated?.reference.isExact).toBe(false);
  });

  it('uses a manual exact price, recalculates and keeps the guide low for later edits', () => {
    const item = makeItem();
    const updated = recalculateBuyingListItem(item, {
      condition: 'EX',
      percentage: 80,
      referenceKind: 'manual',
      manualAmountEur: 124.99,
    });
    expect(updated).not.toBeNull();
    expect(updated).toMatchObject({
      condition: 'EX',
      percentage: 80,
      buyingPriceEur: 99.99,
      guideLow: 2,
      reference: {
        kind: 'manual',
        amountEur: 124.99,
        isExact: true,
        title: 'MANUALLY VERIFIED CARDMARKET LISTING',
        source: 'Manual — checked by you on Cardmarket',
      },
    });
    expect(updated?.reference.updatedAt).toBeTruthy();
    expect(updated?.reference.updatedAt).not.toBe(item.reference.updatedAt);
    expect(updated?.updatedAt).not.toBe(item.updatedAt);

    const conditionChanged = recalculateBuyingListItem(updated as BuyingListItem, {
      condition: 'LP',
      percentage: 80,
      referenceKind: 'manual',
      manualAmountEur: 124.99,
    });
    expect(conditionChanged?.reference).toMatchObject({
      kind: 'manual',
      amountEur: 124.99,
      title: 'MANUALLY VERIFIED CARDMARKET LISTING',
    });
    expect(conditionChanged?.reference.updatedAt).toBeTruthy();
    expect(conditionChanged?.reference.updatedAt).not.toBe(item.reference.updatedAt);
    expect(conditionChanged?.condition).toBe('LP');

    const backToGuide = recalculateBuyingListItem(updated as BuyingListItem, {
      condition: 'NM',
      percentage: 80,
      referenceKind: 'guide',
    });
    expect(backToGuide?.reference).toMatchObject({ kind: 'guide', amountEur: 2, isExact: false });
    expect(backToGuide?.buyingPriceEur).toBe(1.6);
  });

  it('returns null for invalid edits instead of showing €0', () => {
    const item = makeItem();
    for (const percentage of [0, -5, 100.01, Number.NaN]) {
      expect(
        recalculateBuyingListItem(item, {
          condition: 'NM',
          percentage,
          referenceKind: 'guide',
        })
      ).toBeNull();
    }
    for (const manualAmountEur of [null, undefined, 0, -1, Number.NaN]) {
      expect(
        recalculateBuyingListItem(item, {
          condition: 'NM',
          percentage: 80,
          referenceKind: 'manual',
          manualAmountEur,
        })
      ).toBeNull();
    }
  });

  it('cannot use a missing guide low, but can save a manual exact price', () => {
    const noGuide: VariantOption = { ...variant, guideLow: null, guideUpdated: null };
    const item = makeItem({
      card: makeCard([noGuide]),
      variant: noGuide,
      reference: manualReference(500),
      buyingPriceEur: 400,
    });
    expect(
      recalculateBuyingListItem(item, {
        condition: 'NM',
        percentage: 80,
        referenceKind: 'guide',
      })
    ).toBeNull();
    const updated = recalculateBuyingListItem(item, {
      condition: 'PL',
      percentage: 70,
      referenceKind: 'manual',
      manualAmountEur: 500,
    });
    expect(updated?.buyingPriceEur).toBe(350);
    expect(updated?.reference.amountEur).toBe(500);
  });
});

describe('CSV export', () => {
  it('exports headers, amounts, source types, escaped text and product URLs', () => {
    const guide = makeItem();
    guide.id = 'guide-1';

    const specialCard: IdentifiedCard = {
      ...makeCard(),
      name: 'Charizard "ex", promo',
      setName: 'Obsidian, Flames',
    };
    const manual = makeItem({
      card: specialCard,
      condition: 'LP',
      reference: manualReference(124.99),
      percentage: 82.5,
      buyingPriceEur: 103.12,
    });
    manual.id = 'manual-1';

    const lines = buyingListToCsv([guide, manual]).split('\r\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe(
      [
        'Card name',
        'Expansion',
        'Card number',
        'Language',
        'Variant',
        'Condition',
        'Reference price (EUR)',
        'Reference type',
        'Price source',
        'Reference timestamp',
        'Buying percentage (%)',
        'Buying price (EUR)',
        'Cardmarket product ID',
        'Cardmarket product URL',
      ].join(',')
    );
    expect(lines[1]).toBe(
      'Charizard ex,Obsidian Flames,125/197,English,Holo · Cardmarket product 12345,NM,2.00,Cardmarket guide low (not Lowest Listing),Cardmarket public price guide via TCGdex,2026-12-19T09:00:00.000Z,80,1.60,12345,https://www.cardmarket.com/en/Pokemon/Products?idProduct=12345'
    );
    expect(lines[2]).toContain('"Charizard ""ex"", promo","Obsidian, Flames",125/197,English');
    expect(lines[2]).toContain(',LP,124.99,MANUALLY VERIFIED CARDMARKET LISTING,');
    expect(lines[2]).toContain(',82.5,103.12,12345,https://www.cardmarket.com/en/Pokemon/Products?idProduct=12345');
  });

  it('leaves the product ID and URL blank when there is no linked product ID', () => {
    const noProduct: VariantOption = {
      ...variant,
      id: 'no-product',
      cardmarketProductId: undefined,
      guideLow: null,
      guideUpdated: null,
    };
    const item = makeItem({
      card: makeCard([noProduct]),
      variant: noProduct,
      reference: manualReference(500),
      percentage: 70,
      buyingPriceEur: 350,
    });
    const row = buyingListToCsv([item]).split('\r\n')[1];
    const fields = row.split(',');
    expect(fields).toHaveLength(14);
    expect(fields[6]).toBe('500.00');
    expect(fields[10]).toBe('70');
    expect(fields[11]).toBe('350.00');
    expect(fields[12]).toBe('');
    expect(fields[13]).toBe('');
  });

  it('exports only the header row for an empty list and uses a dated filename', () => {
    expect(buyingListToCsv([]).split('\r\n')).toHaveLength(1);
    expect(buyingListCsvFilename(new Date('2026-12-20T12:00:00.000Z'))).toBe(
      'pokescan-buying-list-2026-12-20.csv'
    );
  });
});

describe('scan preferences', () => {
  it('keeps a valid condition and percentage', () => {
    expect(sanitisePreferences({ condition: 'NM', percentageInput: '82.5' })).toEqual({
      condition: 'NM',
      percentageInput: '82.5',
    });
    expect(sanitisePreferences({ condition: 'LP', percentageInput: ' 75 ' })).toEqual({
      condition: 'LP',
      percentageInput: '75',
    });
  });

  it('falls back to safe defaults for missing or invalid values', () => {
    expect(sanitisePreferences(null)).toEqual(DEFAULT_PREFERENCES);
    expect(sanitisePreferences('bad')).toEqual(DEFAULT_PREFERENCES);
    expect(sanitisePreferences({ condition: 'MINT', percentageInput: '101' })).toEqual({
      condition: null,
      percentageInput: '80',
    });
    expect(sanitisePreferences({ condition: 'NM', percentageInput: '0' })).toEqual({
      condition: 'NM',
      percentageInput: '80',
    });
    expect(sanitisePreferences({ condition: 'NM', percentageInput: 'abc' })).toEqual({
      condition: 'NM',
      percentageInput: '80',
    });
  });

  it('skips Options only for a single-printing card with a saved condition', () => {
    const single = makeCard([variant]);
    const multiple = makeCard([variant, { ...variant, id: 'reverse', finish: 'reverse' }]);
    const condition: ConditionCode = 'NM';
    expect(shouldSkipOptions(single, { condition, percentageInput: '80' })).toBe(true);
    expect(shouldSkipOptions(single, { condition: null, percentageInput: '80' })).toBe(false);
    expect(shouldSkipOptions(multiple, { condition, percentageInput: '80' })).toBe(false);
  });
});
