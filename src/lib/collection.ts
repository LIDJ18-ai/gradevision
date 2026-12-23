import type {
  ConditionCode,
  IdentifiedCard,
  LanguageCode,
  VariantOption,
} from '@/types';
import { CONDITION_BY_CODE } from '@/data/languages';
import { cardmarketReferenceFor } from '@/lib/pricing';
import { variantLabel } from '@/lib/variants';
import {
  defaultRarityLabel,
  finishChoiceForCard,
  finishDisplayLabel,
  normalizeRarityLabel,
} from '@/lib/cardAttributes';
import {
  COLLECTION_STORE,
  openDatabase,
  requestToPromise,
  transactionToPromise,
} from '@/lib/localDb';

/**
 * The personal collection is the place where reliably identified cards from the
 * photo scanner are saved. A verified or user-confirmed card can carry a
 * Cardmarket Price Guide value. An uncertain card never carries a precise
 * price until its printing is established.
 */
export type CollectionConfidence = 'verified' | 'uncertain' | 'confirmed';

export interface CollectionPrice {
  kind: 'guide' | 'manual';
  amountEur: number;
  /** Always a Price Guide or manual value. Never a live lowest listing. */
  label: string;
  source: string;
  updatedAt: string | null;
  caveat: string;
}

export interface CollectionEntry {
  id: string;
  createdAt: string;
  /** Time the source photograph was taken. Used for capture-order sorting. */
  capturedAt: string;
  source: 'photo' | 'bulk' | 'manual';
  photoJobId: string | null;
  cardIndex: number;
  /** Stable key for duplicate detection: photo fingerprint + card index + printing. */
  fingerprint: string;
  confidence: CollectionConfidence;
  imageDataUrl: string;
  card: IdentifiedCard;
  variantId: string;
  variantLabel: string;
  /** Catalogue rarity, separate from the physical finish. */
  rarityLabel?: string | null;
  condition: ConditionCode;
  language: LanguageCode;
  price: CollectionPrice | null;
  note: string | null;
}

export interface BuildCollectionEntryInput {
  id?: string;
  photoJobId: string | null;
  cardIndex: number;
  fingerprint: string;
  capturedAt: string;
  createdAt?: string;
  source: CollectionEntry['source'];
  confidence: CollectionConfidence;
  card: IdentifiedCard;
  variant: VariantOption | null;
  /** Optional explicit finish choice (exact printing id or a standard finish value). */
  variantId?: string;
  variantLabel?: string;
  condition: ConditionCode;
  imageDataUrl: string;
  note?: string | null;
  rarityLabel?: string | null;
}

export function makeCollectionId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `collection-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function collectionFingerprint(photoFingerprint: string, cardIndex: number, candidateKey: string): string {
  return `${photoFingerprint}:${cardIndex}:${candidateKey}`;
}

/**
 * A verified Cardmarket Price Guide reference for one printing. Returns null
 * when the printing has no verified product mapping or no usable guide value.
 * A guide value is never labelled as a lowest listing.
 */
export function collectionPriceFor(
  card: IdentifiedCard,
  variant: VariantOption | null,
  condition: ConditionCode
): CollectionPrice | null {
  if (!variant) return null;
  const conditionDef = CONDITION_BY_CODE[condition] ?? CONDITION_BY_CODE.NM;
  const reference = cardmarketReferenceFor(variant, card.language, conditionDef);
  if (!reference) return null;
  if (reference.sourceUrl && /cardmarket/i.test(reference.source) === false) return null;
  return {
    kind: reference.kind,
    amountEur: reference.amountEur,
    label: reference.title,
    source: reference.source,
    updatedAt: reference.updatedAt,
    caveat: reference.caveat,
  };
}

/**
 * Build one collection entry. Uncertain entries never keep a price, even if a
 * caller passes a variant with a guide value.
 */
export function buildCollectionEntry(input: BuildCollectionEntryInput): CollectionEntry {
  const selectedId = input.variantId !== undefined ? input.variantId : input.variant?.id ?? '';
  const selectedLabel = input.variantLabel ?? (input.variant ? variantLabel(input.variant) : 'Printing not confirmed');
  const choice = finishChoiceForCard(input.card, selectedId, selectedLabel);
  let price: CollectionPrice | null = null;
  if (input.confidence !== 'uncertain') {
    const exact = choice.exact ? input.card.variants.find((variant) => variant.id === choice.value) ?? null : null;
    if (exact) price = collectionPriceFor(input.card, exact, input.condition);
    if (!price) {
      const fallback = input.card.variants[0] ?? input.variant;
      const reference = collectionPriceFor(input.card, fallback, input.condition);
      if (reference) {
        const fallbackLabel = finishDisplayLabel(fallback?.finishLabel ?? 'available printing');
        const note =
          choice.value === ''
            ? `Finish not selected; this guide reference is for ${fallbackLabel} and may not represent the physical finish.`
            : `No separate Cardmarket Price Guide value was found for ${choice.label}; this reference is for ${fallbackLabel} and may not represent the selected finish.`;
        price = { ...reference, caveat: `${reference.caveat} ${note}`.trim() };
      }
    }
  }
  return {
    id: input.id ?? makeCollectionId(),
    createdAt: input.createdAt ?? new Date().toISOString(),
    capturedAt: input.capturedAt,
    source: input.source,
    photoJobId: input.photoJobId,
    cardIndex: input.cardIndex,
    fingerprint: input.fingerprint,
    confidence: input.confidence,
    imageDataUrl: input.imageDataUrl,
    card: input.card,
    variantId: choice.value,
    variantLabel: input.variantId !== undefined ? choice.label : selectedLabel,
    rarityLabel: input.rarityLabel !== undefined ? normalizeRarityLabel(input.rarityLabel) : defaultRarityLabel(input.card),
    condition: input.condition,
    language: input.card.language,
    price,
    note: input.note ?? null,
  };
}

export function hasCollectionFingerprint(entries: Array<Pick<CollectionEntry, 'fingerprint'>>, fingerprint: string): boolean {
  return entries.some((entry) => entry.fingerprint === fingerprint);
}

export function sortCollection(entries: CollectionEntry[]): CollectionEntry[] {
  return [...entries].sort((a, b) => {
    if (a.capturedAt !== b.capturedAt) return a.capturedAt < b.capturedAt ? 1 : -1;
    if (a.cardIndex !== b.cardIndex) return a.cardIndex - b.cardIndex;
    return a.createdAt < b.createdAt ? 1 : -1;
  });
}

export function countCollection(entries: CollectionEntry[]): {
  total: number;
  verified: number;
  uncertain: number;
  confirmed: number;
} {
  let verified = 0;
  let uncertain = 0;
  let confirmed = 0;
  for (const entry of entries) {
    if (entry.confidence === 'verified') verified += 1;
    else if (entry.confidence === 'uncertain') uncertain += 1;
    else confirmed += 1;
  }
  return { total: entries.length, verified, uncertain, confirmed };
}

function sanitizePrice(raw: unknown): CollectionPrice | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Partial<CollectionPrice>;
  if (value.kind !== 'guide' && value.kind !== 'manual') return null;
  if (typeof value.amountEur !== 'number' || !Number.isFinite(value.amountEur) || value.amountEur <= 0) return null;
  if (typeof value.source !== 'string' || !value.source) return null;
  return {
    kind: value.kind,
    amountEur: Math.round(value.amountEur * 100) / 100,
    label: typeof value.label === 'string' ? value.label : 'Cardmarket Price Guide',
    source: value.source,
    updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : null,
    caveat: typeof value.caveat === 'string' ? value.caveat : '',
  };
}

/** Reject incomplete stored records instead of showing a broken card. */
export function sanitizeCollectionEntry(raw: unknown): CollectionEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Partial<CollectionEntry> & { card?: Partial<IdentifiedCard> };
  if (typeof value.id !== 'string' || !value.id) return null;
  if (!value.card || typeof value.card !== 'object') return null;
  if (typeof value.card.id !== 'string' || typeof value.card.name !== 'string') return null;
  if (typeof value.card.key !== 'string') value.card.key = `${value.card.language ?? 'en'}:${value.card.id}`;
  const confidence: CollectionConfidence =
    value.confidence === 'uncertain' || value.confidence === 'confirmed' ? value.confidence : 'verified';
  const card = value.card as IdentifiedCard;
  const entry: CollectionEntry = {
    id: value.id,
    createdAt: typeof value.createdAt === 'string' ? value.createdAt : new Date().toISOString(),
    capturedAt: typeof value.capturedAt === 'string' ? value.capturedAt : typeof value.createdAt === 'string' ? value.createdAt : new Date().toISOString(),
    source: value.source === 'bulk' || value.source === 'manual' ? value.source : 'photo',
    photoJobId: typeof value.photoJobId === 'string' ? value.photoJobId : null,
    cardIndex: typeof value.cardIndex === 'number' ? value.cardIndex : 0,
    fingerprint: typeof value.fingerprint === 'string' ? value.fingerprint : value.id,
    confidence,
    imageDataUrl: typeof value.imageDataUrl === 'string' ? value.imageDataUrl : '',
    card,
    variantId: typeof value.variantId === 'string' ? value.variantId : '',
    variantLabel: typeof value.variantLabel === 'string' ? value.variantLabel : 'Printing not confirmed',
    rarityLabel:
      value.rarityLabel !== undefined
        ? normalizeRarityLabel(typeof value.rarityLabel === 'string' ? value.rarityLabel : null)
        : defaultRarityLabel(card),
    condition: (typeof value.condition === 'string' ? value.condition : 'NM') as ConditionCode,
    language: (typeof card.language === 'string' ? card.language : 'en') as LanguageCode,
    price: confidence === 'uncertain' ? null : sanitizePrice(value.price),
    note: typeof value.note === 'string' ? value.note : null,
  };
  return entry;
}

export async function listCollection(): Promise<CollectionEntry[]> {
  try {
    const db = await openDatabase();
    try {
      const transaction = db.transaction(COLLECTION_STORE, 'readonly');
      const records = await requestToPromise(
        transaction.objectStore(COLLECTION_STORE).getAll() as IDBRequest<unknown[]>
      );
      const entries: CollectionEntry[] = [];
      for (const record of records) {
        const entry = sanitizeCollectionEntry(record);
        if (entry) entries.push(entry);
      }
      return sortCollection(entries);
    } finally {
      db.close();
    }
  } catch {
    return [];
  }
}

export async function putCollectionEntry(entry: CollectionEntry): Promise<void> {
  const db = await openDatabase();
  try {
    const transaction = db.transaction(COLLECTION_STORE, 'readwrite');
    await requestToPromise(transaction.objectStore(COLLECTION_STORE).put(entry));
    await transactionToPromise(transaction, 'Could not save the card to your collection.');
  } finally {
    db.close();
  }
}

export async function deleteCollectionEntry(id: string): Promise<void> {
  const db = await openDatabase();
  try {
    const transaction = db.transaction(COLLECTION_STORE, 'readwrite');
    await requestToPromise(transaction.objectStore(COLLECTION_STORE).delete(id));
    await transactionToPromise(transaction, 'Could not remove the card from your collection.');
  } finally {
    db.close();
  }
}

export async function clearCollection(): Promise<void> {
  const db = await openDatabase();
  try {
    const transaction = db.transaction(COLLECTION_STORE, 'readwrite');
    await requestToPromise(transaction.objectStore(COLLECTION_STORE).clear());
    await transactionToPromise(transaction, 'Could not clear your collection.');
  } finally {
    db.close();
  }
}
