import type {
  BulkScanEntry,
  BulkScanSession,
  BulkSessionSummary,
  ConditionCode,
  Finish,
  IdentifiedCard,
  LanguageCode,
  ManualReference,
  PriceReference,
  VariantOption,
} from '@/types';
import { CONDITION_BY_CODE, languageLabel } from '@/data/languages';
import { calculateBuyingPrice, parsePercentageInput } from '@/lib/calculator';
import { cardNumberLabel, formatDateTime } from '@/lib/format';
import {
  cardmarketProductUrl,
  cardmarketReferenceFor,
  manualReference,
  priceReferenceCsvType,
} from '@/lib/pricing';
import { variantLabel } from '@/lib/variants';
import {
  BULK_SESSIONS_STORE,
  openDatabase,
  requestToPromise,
  transactionToPromise,
} from '@/lib/localDb';

export interface BulkEntryInput {
  imageDataUrl: string;
  card: IdentifiedCard;
  variant: VariantOption;
  condition: ConditionCode;
  manual: ManualReference | null;
  quantity: number;
}

export interface BulkSessionInput {
  name: string;
  percentageInput: string;
  defaultCondition: ConditionCode;
  /** Card language remembered for the session. Defaults to English. */
  language?: LanguageCode;
  entries?: BulkScanEntry[];
}

export function makeBulkId(prefix: string): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function sanitizeQuantity(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.max(1, Math.floor(value));
}

export function makeBulkEntry(input: BulkEntryInput, options: { id?: string; createdAt?: string } = {}): BulkScanEntry {
  const now = options.createdAt ?? new Date().toISOString();
  return {
    id: options.id ?? makeBulkId('bulk-entry'),
    createdAt: now,
    updatedAt: now,
    imageDataUrl: input.imageDataUrl,
    card: input.card,
    variant: input.variant,
    condition: input.condition,
    manual: input.manual,
    quantity: sanitizeQuantity(input.quantity),
  };
}

export function makeBulkSession(input: BulkSessionInput): BulkScanSession {
  const now = new Date().toISOString();
  return {
    id: makeBulkId('bulk-session'),
    name: input.name.trim() || 'Bulk scan session',
    createdAt: now,
    updatedAt: now,
    paused: false,
    percentageInput: input.percentageInput,
    defaultCondition: input.defaultCondition,
    language: input.language ?? 'en',
    entries: input.entries ?? [],
  };
}

/**
 * Choose the printing a bulk scan saves by default: the photo finish hint when
 * that finish exists, otherwise the first printing with a guide price, then the
 * first printing. The identification screen uses the same choice for its price.
 */
export function pickDefaultVariant(card: IdentifiedCard, finishHint: Finish | null = null): VariantOption | null {
  return (
    card.variants.find((option) => finishHint != null && option.finish === finishHint) ??
    card.variants.find((option) => option.guideLow != null) ??
    card.variants[0] ??
    null
  );
}

/** Resolve the price reference for one entry. Null means no valid reference price. */
export function entryReference(entry: BulkScanEntry): PriceReference | null {
  const condition = CONDITION_BY_CODE[entry.condition] ?? CONDITION_BY_CODE.NM;
  if (entry.manual) {
    return manualReference(entry.manual, entry.card.language, entry.variant, condition);
  }
  return cardmarketReferenceFor(entry.variant, entry.card.language, condition);
}

/** Buying price per copy using the session percentage. Null when no valid price exists. */
export function entryBuyingPrice(entry: BulkScanEntry, percentage: number | null): number | null {
  if (percentage == null) return null;
  const reference = entryReference(entry);
  if (!reference) return null;
  return calculateBuyingPrice(reference.amountEur, percentage);
}

/**
 * Totals for a bulk session. Every quantity is counted in the card total, but
 * copies without a valid reference price never add money to any total.
 */
export function summarizeBulkSession(session: Pick<BulkScanSession, 'entries' | 'percentageInput'>): BulkSessionSummary {
  const percent = parsePercentageInput(session.percentageInput);
  let scannedCards = 0;
  let pricedCards = 0;
  let unpricedCards = 0;
  let referenceCents = 0;
  let buyingCents = 0;

  for (const entry of session.entries) {
    const quantity = sanitizeQuantity(entry.quantity);
    scannedCards += quantity;
    const reference = entryReference(entry);
    if (!reference || !Number.isFinite(reference.amountEur) || reference.amountEur <= 0) {
      unpricedCards += quantity;
      continue;
    }
    pricedCards += quantity;
    referenceCents += Math.round(reference.amountEur * 100) * quantity;
    const buying = percent != null ? calculateBuyingPrice(reference.amountEur, percent) : null;
    if (buying != null) buyingCents += Math.round(buying * 100) * quantity;
  }

  return {
    scannedCards,
    pricedCards,
    unpricedCards,
    totalReferenceEur: referenceCents / 100,
    totalBuyingEur: buyingCents / 100,
    averageBuyingEur: pricedCards > 0 ? Math.round(buyingCents / pricedCards) / 100 : 0,
  };
}

function csvCell(value: string | number | null | undefined): string {
  const text = value == null ? '' : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function eurCell(value: number): string {
  return value.toFixed(2);
}

/** Export one bulk session as CSV, one row per entry, with quantities and line totals. */
export function bulkSessionToCsv(session: BulkScanSession): string {
  const percent = parsePercentageInput(session.percentageInput);
  const headers = [
    'Card name',
    'Expansion',
    'Card number',
    'Language',
    'Variant',
    'Condition',
    'Quantity',
    'Reference price per card (EUR)',
    'Reference type',
    'Price source',
    'Reference timestamp',
    'Buying percentage (%)',
    'Buying price per card (EUR)',
    'Reference total (EUR)',
    'Buying total (EUR)',
    'Cardmarket product ID',
    'Cardmarket product URL',
  ];

  const rows = session.entries.map((entry) => {
    const quantity = sanitizeQuantity(entry.quantity);
    const reference = entryReference(entry);
    const buying = entryBuyingPrice(entry, percent);
    const productUrl = cardmarketProductUrl(entry.variant.cardmarketProductId) ?? '';
    const referenceType = !reference ? 'No reference price' : priceReferenceCsvType(reference);
    const source = !reference ? 'No valid reference price' : reference.source;

    return [
      entry.card.name,
      entry.card.setName,
      cardNumberLabel(entry.card.localId, entry.card.setOfficial, entry.card.setTotal),
      languageLabel(entry.card.language),
      variantLabel(entry.variant),
      entry.condition,
      quantity,
      reference ? eurCell(reference.amountEur) : '',
      referenceType,
      source,
      reference?.updatedAt ?? '',
      percent ?? '',
      buying != null ? eurCell(buying) : '',
      reference ? eurCell(Math.round(reference.amountEur * quantity * 100) / 100) : '',
      buying != null ? eurCell(Math.round(buying * quantity * 100) / 100) : '',
      entry.variant.cardmarketProductId ?? '',
      productUrl,
    ]
      .map(csvCell)
      .join(',');
  });

  return [headers.map(csvCell).join(','), ...rows].join('\r\n');
}

export function bulkSessionCsvFilename(name: string, date: Date = new Date()): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  const stamp = date.toISOString().slice(0, 10);
  return `pokescan-bulk-${slug || 'session'}-${stamp}.csv`;
}

export function bulkSessionDateLabel(value: string | null | undefined): string {
  return formatDateTime(value);
}

export async function listBulkSessions(): Promise<BulkScanSession[]> {
  const db = await openDatabase();
  try {
    const transaction = db.transaction(BULK_SESSIONS_STORE, 'readonly');
    const records = await requestToPromise(
      transaction.objectStore(BULK_SESSIONS_STORE).getAll() as IDBRequest<BulkScanSession[]>
    );
    // Older sessions were saved before the language field existed: default to English.
    return records
      .map((record) => ({ ...record, language: record.language ?? 'en' }))
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  } finally {
    db.close();
  }
}

export async function putBulkSession(session: BulkScanSession): Promise<void> {
  const db = await openDatabase();
  try {
    const transaction = db.transaction(BULK_SESSIONS_STORE, 'readwrite');
    await requestToPromise(transaction.objectStore(BULK_SESSIONS_STORE).put(session));
    await transactionToPromise(transaction, 'Could not save the bulk scan session.');
  } finally {
    db.close();
  }
}

export async function deleteBulkSession(id: string): Promise<void> {
  const db = await openDatabase();
  try {
    const transaction = db.transaction(BULK_SESSIONS_STORE, 'readwrite');
    await requestToPromise(transaction.objectStore(BULK_SESSIONS_STORE).delete(id));
    await transactionToPromise(transaction, 'Could not delete the bulk scan session.');
  } finally {
    db.close();
  }
}
