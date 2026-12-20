import type {
  BuyingListItem,
  BuyingListSummary,
  ConditionCode,
  IdentifiedCard,
  PhotoInput,
  PriceReference,
  VariantOption,
} from '@/types';
import { languageLabel } from '@/data/languages';
import { calculateBuyingPrice } from '@/lib/calculator';
import { cardNumberLabel } from '@/lib/format';
import { variantLabel } from '@/lib/variants';
import {
  CARDMARKET_PRODUCT_SOURCE,
  CARDMARKET_TREND_TITLE,
  cardmarketProductUrl,
  MANUAL_VERIFIED_LABEL,
  priceReferenceCsvType,
} from '@/lib/pricing';
import {
  BUYING_LIST_STORE,
  openDatabase,
  requestToPromise,
  transactionToPromise,
} from '@/lib/localDb';

export interface BuyingListItemInput {
  photo: PhotoInput;
  card: IdentifiedCard;
  variant: VariantOption;
  condition: ConditionCode;
  reference: PriceReference;
  percentage: number;
  buyingPriceEur: number;
}

export interface BuyingListEdit {
  condition: ConditionCode;
  percentage: number;
  referenceKind: 'guide' | 'manual';
  manualAmountEur?: number | null;
}

export function makeBuyingListItem(
  input: BuyingListItemInput,
  options: { id?: string; createdAt?: string } = {}
): BuyingListItem {
  if (!Number.isFinite(input.reference.amountEur) || input.reference.amountEur <= 0) {
    throw new Error('A valid reference price is required to add a card.');
  }
  if (!Number.isFinite(input.buyingPriceEur) || input.buyingPriceEur < 0) {
    throw new Error('A valid buying price is required to add a card.');
  }
  const now = options.createdAt ?? new Date().toISOString();
  const { card, variant } = input;
  return {
    id: options.id ?? makeBuyingListId(),
    createdAt: now,
    updatedAt: now,
    imageDataUrl: input.photo.dataUrl,
    card: {
      id: card.id,
      name: card.name,
      fullName: `${card.name} · ${card.setName} ${cardNumberLabel(card.localId, card.setOfficial, card.setTotal)}`,
      setId: card.setId,
      setName: card.setName,
      localId: card.localId,
      setOfficial: card.setOfficial,
      setTotal: card.setTotal,
      rarity: card.rarity,
      rarityLabel: card.rarityLabel ?? null,
      rarityCode: card.rarityCode ?? null,
      language: card.language,
      languageLabel: languageLabel(card.language),
      variantId: variant.id,
      variantLabel: variantLabel(variant),
      finish: variant.finish,
      cardmarketProductId: variant.cardmarketProductId,
    },
    condition: input.condition,
    guideLow: variant.guideLow,
    guideTrend: variant.guideTrend ?? null,
    guideUpdatedAt: variant.guideUpdated,
    reference: {
      kind: input.reference.kind,
      amountEur: Math.round(input.reference.amountEur * 100) / 100,
      isExact: input.reference.isExact,
      title: input.reference.title,
      source: input.reference.source,
      updatedAt: input.reference.updatedAt,
    },
    percentage: input.percentage,
    buyingPriceEur: Math.round(input.buyingPriceEur * 100) / 100,
  };
}

/**
 * Recalculate one list item after an edit. Guide and manual references stay
 * separate: a guide edit always uses the stored guide low, and a manual edit
 * uses the price the user entered. Invalid values return null, never €0.
 */
export function recalculateBuyingListItem(item: BuyingListItem, edit: BuyingListEdit): BuyingListItem | null {
  if (!Number.isFinite(edit.percentage) || edit.percentage <= 0 || edit.percentage > 100) return null;

  let amountEur: number;
  let reference: BuyingListItem['reference'];
  if (edit.referenceKind === 'guide') {
    // New items store Cardmarket Price Guide Trend separately from Low. Older items
    // only have guideLow, so they keep working exactly as before.
    const savedGuide = item.guideTrend ?? item.guideLow;
    if (savedGuide == null || !Number.isFinite(savedGuide) || savedGuide <= 0) return null;
    amountEur = savedGuide;
    const isOfficialTrend = item.guideTrend != null;
    reference = {
      kind: 'guide',
      amountEur,
      isExact: false,
      title: isOfficialTrend ? CARDMARKET_TREND_TITLE : 'Cardmarket guide low',
      source: isOfficialTrend ? CARDMARKET_PRODUCT_SOURCE : 'Cardmarket public price guide, via TCGdex',
      updatedAt: item.guideUpdatedAt,
    };
  } else {
    if (
      edit.manualAmountEur == null ||
      !Number.isFinite(edit.manualAmountEur) ||
      edit.manualAmountEur <= 0
    ) {
      return null;
    }
    amountEur = Math.round(edit.manualAmountEur * 100) / 100;
    const changed =
      item.reference.kind !== 'manual' ||
      item.reference.amountEur !== amountEur ||
      item.condition !== edit.condition;
    reference = {
      kind: 'manual',
      amountEur,
      isExact: true,
      title: MANUAL_VERIFIED_LABEL,
      source: 'Manual — checked by you on Cardmarket',
      updatedAt: changed ? new Date().toISOString() : item.reference.updatedAt,
    };
  }

  const buyingPriceEur = calculateBuyingPrice(amountEur, edit.percentage);
  if (buyingPriceEur == null) return null;

  return {
    ...item,
    condition: edit.condition,
    reference,
    percentage: edit.percentage,
    buyingPriceEur,
    updatedAt: new Date().toISOString(),
  };
}

function csvCell(value: string | number | null | undefined): string {
  const text = value == null ? '' : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function eurCell(value: number): string {
  return value.toFixed(2);
}

/**
 * Export the buying list as CSV. Amounts use a dot decimal and two decimals.
 * The manual/guide source label is derived from the stored reference kind, so
 * old items with the previous manual label export with the correct current label.
 */
export function buyingListToCsv(items: BuyingListItem[]): string {
  const headers = [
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
  ];
  const rows = items.map((item) => {
    const productUrl = cardmarketProductUrl(item.card.cardmarketProductId) ?? '';
    const referenceType = priceReferenceCsvType(item.reference);
    const source = item.reference.isExact
      ? 'Manual — checked by you on Cardmarket'
      : item.reference.title === CARDMARKET_TREND_TITLE
        ? item.reference.source
        : 'Cardmarket public price guide via TCGdex';
    return [
      item.card.name,
      item.card.setName,
      cardNumberLabel(item.card.localId, item.card.setOfficial, item.card.setTotal),
      item.card.languageLabel,
      item.card.variantLabel,
      item.condition,
      eurCell(item.reference.amountEur),
      referenceType,
      source,
      item.reference.updatedAt ?? '',
      item.percentage,
      eurCell(item.buyingPriceEur),
      item.card.cardmarketProductId ?? '',
      productUrl,
    ]
      .map(csvCell)
      .join(',');
  });
  return [headers.map(csvCell).join(','), ...rows].join('\r\n');
}

export function buyingListCsvFilename(date: Date = new Date()): string {
  const stamp = date.toISOString().slice(0, 10);
  return `pokescan-buying-list-${stamp}.csv`;
}

const toCents = (value: number): number => Math.round(value * 100);

/** Integer-cent totals, so the list totals always equal the sum of the rows. */
export function summarizeBuyingList(items: BuyingListItem[]): BuyingListSummary {
  let referenceCents = 0;
  let buyingCents = 0;
  for (const item of items) {
    referenceCents += toCents(item.reference.amountEur);
    buyingCents += toCents(item.buyingPriceEur);
  }
  return {
    cardCount: items.length,
    totalReferenceEur: referenceCents / 100,
    totalBuyingEur: buyingCents / 100,
    totalSavingsEur: (referenceCents - buyingCents) / 100,
  };
}

export function makeBuyingListId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `buy-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export async function listBuyingList(): Promise<BuyingListItem[]> {
  const db = await openDatabase();
  try {
    const transaction = db.transaction(BUYING_LIST_STORE, 'readonly');
    const records = await requestToPromise(
      transaction.objectStore(BUYING_LIST_STORE).getAll() as IDBRequest<BuyingListItem[]>
    );
    return records.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  } finally {
    db.close();
  }
}

export async function putBuyingListItem(item: BuyingListItem): Promise<void> {
  const db = await openDatabase();
  try {
    const transaction = db.transaction(BUYING_LIST_STORE, 'readwrite');
    await requestToPromise(transaction.objectStore(BUYING_LIST_STORE).put(item));
    await transactionToPromise(transaction, 'Could not save the buying list item.');
  } finally {
    db.close();
  }
}

export async function deleteBuyingListItem(id: string): Promise<void> {
  const db = await openDatabase();
  try {
    const transaction = db.transaction(BUYING_LIST_STORE, 'readwrite');
    await requestToPromise(transaction.objectStore(BUYING_LIST_STORE).delete(id));
    await transactionToPromise(transaction, 'Could not remove the buying list item.');
  } finally {
    db.close();
  }
}
