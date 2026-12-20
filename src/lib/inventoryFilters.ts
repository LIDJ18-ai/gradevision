import type { BuyingListItem } from '@/types';

export type BuyingPriceSourceFilter = 'all' | 'guide' | 'manual' | 'missing';

export interface BuyingListFilters {
  language: string;
  expansion: string;
  condition: string;
  variant: string;
  priceSource: BuyingPriceSourceFilter;
}

export type BuyingListSort = 'recent' | 'buying-asc' | 'buying-desc' | 'name' | 'set';

export const EMPTY_BUYING_LIST_FILTERS: BuyingListFilters = {
  language: '',
  expansion: '',
  condition: '',
  variant: '',
  priceSource: 'all',
};

function validReference(item: BuyingListItem): boolean {
  return (
    Number.isFinite(item.reference.amountEur) &&
    item.reference.amountEur > 0 &&
    Number.isFinite(item.buyingPriceEur) &&
    item.buyingPriceEur >= 0
  );
}

/** Apply the buying-list filters without changing the stored order. */
export function filterBuyingList(items: BuyingListItem[], filters: BuyingListFilters): BuyingListItem[] {
  return items.filter((item) => {
    if (filters.language && item.card.language !== filters.language) return false;
    if (filters.expansion && item.card.setName !== filters.expansion) return false;
    if (filters.condition && item.condition !== filters.condition) return false;
    if (filters.variant && item.card.variantId !== filters.variant) return false;

    if (filters.priceSource === 'missing') return !validReference(item);
    if (filters.priceSource === 'guide') return validReference(item) && item.reference.kind === 'guide';
    if (filters.priceSource === 'manual') return validReference(item) && item.reference.kind === 'manual';
    return true;
  });
}

/** Sort a buying list. Missing prices always go last for price sorts. */
export function sortBuyingList(items: BuyingListItem[], sort: BuyingListSort): BuyingListItem[] {
  const sorted = [...items];
  const byRecent = (a: BuyingListItem, b: BuyingListItem) =>
    a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0;

  sorted.sort((a, b) => {
    if (sort === 'recent') return byRecent(a, b);
    if (sort === 'name') {
      const diff = a.card.name.localeCompare(b.card.name, undefined, { sensitivity: 'base' });
      return diff !== 0 ? diff : byRecent(a, b);
    }
    if (sort === 'set') {
      const diff =
        a.card.setName.localeCompare(b.card.setName, undefined, { sensitivity: 'base' }) ||
        a.card.name.localeCompare(b.card.name, undefined, { sensitivity: 'base' });
      return diff !== 0 ? diff : byRecent(a, b);
    }
    const aValid = validReference(a);
    const bValid = validReference(b);
    if (aValid !== bValid) return aValid ? -1 : 1;
    if (!aValid && !bValid) return byRecent(a, b);
    const diff =
      sort === 'buying-asc'
        ? a.buyingPriceEur - b.buyingPriceEur
        : b.buyingPriceEur - a.buyingPriceEur;
    return diff !== 0 ? diff : byRecent(a, b);
  });
  return sorted;
}

export interface BuyingListFilterOptions {
  languages: { value: string; label: string }[];
  expansions: { value: string; label: string }[];
  conditions: { value: string; label: string }[];
  variants: { value: string; label: string }[];
}

/** Unique filter choices built from the saved items, in stable alphabetical order. */
export function buyingListFilterOptions(items: BuyingListItem[]): BuyingListFilterOptions {
  const languages = new Map<string, string>();
  const expansions = new Map<string, string>();
  const conditions = new Map<string, string>();
  const variants = new Map<string, string>();
  for (const item of items) {
    languages.set(item.card.language, item.card.languageLabel);
    expansions.set(item.card.setName, item.card.setName);
    conditions.set(item.condition, item.condition);
    variants.set(item.card.variantId, item.card.variantLabel);
  }
  const sortOptions = (map: Map<string, string>) =>
    [...map.entries()]
      .map(([value, label]) => ({ value, label }))
      .sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }));
  return {
    languages: sortOptions(languages),
    expansions: sortOptions(expansions),
    conditions: [...conditions.keys()].sort().map((value) => ({ value, label: value })),
    variants: sortOptions(variants),
  };
}
