import { describe, expect, it } from 'vitest';
import type { BuyingListItem, ConditionCode, IdentifiedCard, PhotoInput, PriceReference, VariantOption } from '@/types';
import { makeBuyingListItem } from '@/lib/buyingList';
import {
  buyingListFilterOptions,
  EMPTY_BUYING_LIST_FILTERS,
  filterBuyingList,
  sortBuyingList,
} from '@/lib/inventoryFilters';

const photo: PhotoInput = { dataUrl: 'data:image/jpeg;base64,AAAA', width: 600, height: 825 };

function variant(id: string, finishLabel: string, guideLow: number | null): VariantOption {
  return {
    id,
    finish: finishLabel === 'Reverse Holo' ? 'reverse' : finishLabel === 'Holo' ? 'holo' : 'normal',
    finishLabel,
    detail: 'Standard',
    cardmarketProductId: guideLow != null ? 100 + id.length : undefined,
    guideLow,
    guideUpdated: guideLow != null ? '2026-12-19T09:00:00.000Z' : null,
  };
}

function card(
  id: string,
  name: string,
  setName: string,
  language: 'en' | 'de',
  option: VariantOption
): IdentifiedCard {
  return {
    key: `${language}:${id}`,
    id,
    name,
    localId: id,
    language,
    tcgdexLanguage: language,
    imageBase: null,
    setName,
    setId: 'set',
    setOfficial: 100,
    setTotal: 100,
    rarity: null,
    category: 'Pokemon',
    variants: [option],
    matchScore: 1,
    matchReasons: [],
    confidence: 'high',
  };
}

function reference(kind: 'guide' | 'manual', amountEur: number): PriceReference {
  return {
    kind,
    amountEur,
    isExact: kind === 'manual',
    title: kind === 'manual' ? 'MANUALLY VERIFIED CARDMARKET LISTING' : 'Cardmarket guide low',
    source: kind === 'manual' ? 'Manual — checked by you on Cardmarket' : 'Cardmarket public price guide, via TCGdex',
    updatedAt: '2026-12-19T09:00:00.000Z',
    availability: '',
    caveat: '',
  };
}

function item(
  key: string,
  cardData: IdentifiedCard,
  condition: ConditionCode,
  kind: 'guide' | 'manual',
  amount: number,
  createdAt: string
): BuyingListItem {
  return makeBuyingListItem(
    {
      photo,
      card: cardData,
      variant: cardData.variants[0],
      condition,
      reference: reference(kind, amount),
      percentage: 80,
      buyingPriceEur: amount * 0.8,
    },
    { id: key, createdAt }
  );
}

const holo = variant('holo', 'Holo', 10);
const reverse = variant('reverse', 'Reverse Holo', 3);
const normal = variant('normal', 'Normal', 1);

const charizard = item('a', card('1', 'Charizard ex', 'Obsidian Flames', 'en', holo), 'NM', 'guide', 10, '2026-12-20T10:00:00Z');
const pikachu = item('b', card('2', 'Pikachu', 'Base Set', 'en', reverse), 'LP', 'manual', 20, '2026-12-20T11:00:00Z');
const glurak = item('c', card('3', 'Glurak', 'Obsidian Flammen', 'de', normal), 'NM', 'guide', 5, '2026-12-20T12:00:00Z');
const missing = {
  ...item('d', card('4', 'Mew', 'Base Set', 'en', normal), 'NM', 'guide', 5, '2026-12-20T13:00:00Z'),
  reference: { ...reference('guide', 0), amountEur: 0 },
  buyingPriceEur: 0,
};

const allItems = [charizard, pikachu, glurak, missing];

describe('buying list filters', () => {
  it('filters by language, expansion, condition, variant and price source', () => {
    expect(filterBuyingList(allItems, { ...EMPTY_BUYING_LIST_FILTERS, language: 'de' })).toEqual([glurak]);
    expect(filterBuyingList(allItems, { ...EMPTY_BUYING_LIST_FILTERS, expansion: 'Base Set' })).toEqual([
      pikachu,
      missing,
    ]);
    expect(filterBuyingList(allItems, { ...EMPTY_BUYING_LIST_FILTERS, condition: 'LP' })).toEqual([pikachu]);
    expect(filterBuyingList(allItems, { ...EMPTY_BUYING_LIST_FILTERS, variant: reverse.id })).toEqual([pikachu]);
    expect(filterBuyingList(allItems, { ...EMPTY_BUYING_LIST_FILTERS, priceSource: 'guide' })).toEqual([
      charizard,
      glurak,
    ]);
    expect(filterBuyingList(allItems, { ...EMPTY_BUYING_LIST_FILTERS, priceSource: 'manual' })).toEqual([pikachu]);
    expect(filterBuyingList(allItems, { ...EMPTY_BUYING_LIST_FILTERS, priceSource: 'missing' })).toEqual([missing]);
  });

  it('combines filters and returns an empty list when nothing matches', () => {
    expect(
      filterBuyingList(allItems, {
        language: 'en',
        expansion: 'Base Set',
        condition: 'NM',
        variant: normal.id,
        priceSource: 'missing',
      })
    ).toEqual([missing]);
    expect(
      filterBuyingList(allItems, {
        language: 'de',
        expansion: 'Base Set',
        condition: '',
        variant: '',
        priceSource: 'all',
      })
    ).toEqual([]);
  });

  it('builds sorted unique filter options', () => {
    const options = buyingListFilterOptions(allItems);
    expect(options.languages).toEqual([
      { value: 'en', label: 'English' },
      { value: 'de', label: 'German' },
    ]);
    expect(options.expansions.map((option) => option.label)).toEqual([
      'Base Set',
      'Obsidian Flames',
      'Obsidian Flammen',
    ]);
    expect(options.conditions.map((option) => option.value)).toEqual(['LP', 'NM']);
    expect(options.variants.map((option) => option.label)).toEqual([
      'Holo',
      'Normal',
      'Reverse Holo',
    ]);
  });
});

describe('buying list sorting', () => {
  it('sorts by buying price in both directions and keeps missing prices last', () => {
    expect(sortBuyingList(allItems, 'buying-asc').map((entry) => entry.id)).toEqual(['c', 'a', 'b', 'd']);
    expect(sortBuyingList(allItems, 'buying-desc').map((entry) => entry.id)).toEqual(['b', 'a', 'c', 'd']);
  });

  it('sorts by card name, set and most recent scan', () => {
    expect(sortBuyingList(allItems, 'name').map((entry) => entry.id)).toEqual(['a', 'c', 'd', 'b']);
    expect(sortBuyingList(allItems, 'set').map((entry) => entry.id)).toEqual(['d', 'b', 'a', 'c']);
    expect(sortBuyingList(allItems, 'recent').map((entry) => entry.id)).toEqual(['d', 'c', 'b', 'a']);
  });
});
