import type { Finish, IdentifiedCard, LanguageCode, TcgdexLanguage, VariantOption } from '@/types';
import { LANGUAGE_BY_CODE } from '@/data/languages';
import { defaultRarityLabel } from '@/lib/cardAttributes';
import {
  CUSTOM_CATALOGUE_STORE,
  openDatabase,
  requestToPromise,
  transactionToPromise,
} from '@/lib/localDb';

/**
 * User-verified missing card records.
 *
 * A card that is absent from TCGdex can be added once by the user with the
 * printed details. The deterministic id prevents duplicate records for the
 * same language, set and collector number. These records never invent a price:
 * they have no Cardmarket product link unless one is verified separately.
 */
export interface CustomCatalogueRecord {
  id: string;
  name: string;
  localId: string;
  setOfficial: number | null;
  setTotal: number | null;
  setId: string;
  setName: string;
  setCode: string | null;
  language: LanguageCode;
  tcgdexLanguage: TcgdexLanguage;
  rarity: string | null;
  finish: Finish | null;
  note: string | null;
  verifiedByUser: true;
  createdAt: string;
  updatedAt: string;
}

export interface CustomCatalogueInput {
  name: string;
  localId: string;
  setOfficial?: string | number | null;
  setTotal?: string | number | null;
  setId?: string | null;
  setName: string;
  setCode?: string | null;
  language: LanguageCode;
  rarity?: string | null;
  finish?: Finish | null;
  note?: string | null;
}

export const CUSTOM_CARD_PREFIX = 'custom:';

export function isCustomCatalogueId(id: string | null | undefined): boolean {
  return typeof id === 'string' && id.startsWith(CUSTOM_CARD_PREFIX);
}

function slug(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

function cleanSetId(value: string): string {
  return slug(value) || 'user-set';
}

function parseOptionalCount(value: string | number | null | undefined): number | null {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? Math.trunc(value) : null;
  const trimmed = (value ?? '').trim();
  if (!/^\d{1,4}$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return parsed > 0 ? parsed : null;
}

function normaliseNumber(value: string): string {
  return value.trim().toUpperCase().replace(/^0+(?=\d)/, '');
}

export function makeCustomCardId(input: {
  language: LanguageCode;
  setId: string;
  localId: string;
  name: string;
}): string {
  return `${CUSTOM_CARD_PREFIX}${input.language}:${cleanSetId(input.setId)}:${normaliseNumber(input.localId)}:${slug(input.name) || 'card'}`;
}

export function buildCustomCatalogueRecord(
  input: CustomCatalogueInput,
  now: string = new Date().toISOString()
): CustomCatalogueRecord {
  const language = input.language;
  const def = LANGUAGE_BY_CODE[language];
  const tcgdexLanguage = (def?.tcgdex ?? 'en') as TcgdexLanguage;
  const name = input.name.trim();
  const localId = input.localId.trim();
  const setName = input.setName.trim();
  if (!name) throw new Error('Enter the printed card name.');
  if (!localId) throw new Error('Enter the printed collector number.');
  if (!setName) throw new Error('Enter the printed set name.');
  const setId = (input.setId ?? '').trim() || `user-${slug(setName) || 'set'}`;
  return {
    id: makeCustomCardId({ language, setId, localId, name }),
    name,
    localId,
    setOfficial: parseOptionalCount(input.setOfficial),
    setTotal: parseOptionalCount(input.setTotal),
    setId,
    setName,
    setCode: (input.setCode ?? '').trim() || null,
    language,
    tcgdexLanguage,
    rarity: (input.rarity ?? '').trim() || null,
    finish: input.finish ?? null,
    note: (input.note ?? '').trim() || null,
    verifiedByUser: true,
    createdAt: now,
    updatedAt: now,
  };
}

export function sanitizeCustomRecord(raw: unknown): CustomCatalogueRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Partial<CustomCatalogueRecord>;
  if (typeof value.id !== 'string' || !isCustomCatalogueId(value.id)) return null;
  if (typeof value.name !== 'string' || !value.name.trim()) return null;
  if (typeof value.localId !== 'string' || !value.localId.trim()) return null;
  if (typeof value.setName !== 'string' || !value.setName.trim()) return null;
  if (typeof value.language !== 'string' || !(value.language in LANGUAGE_BY_CODE)) return null;
  return {
    id: value.id,
    name: value.name.trim(),
    localId: value.localId.trim(),
    setOfficial: typeof value.setOfficial === 'number' && Number.isFinite(value.setOfficial) ? value.setOfficial : null,
    setTotal: typeof value.setTotal === 'number' && Number.isFinite(value.setTotal) ? value.setTotal : null,
    setId: typeof value.setId === 'string' && value.setId ? value.setId : 'user-set',
    setName: value.setName.trim(),
    setCode: typeof value.setCode === 'string' && value.setCode.trim() ? value.setCode.trim() : null,
    language: value.language as LanguageCode,
    tcgdexLanguage: (LANGUAGE_BY_CODE[value.language]?.tcgdex ?? 'en') as TcgdexLanguage,
    rarity: typeof value.rarity === 'string' && value.rarity.trim() ? value.rarity.trim() : null,
    finish: value.finish === 'normal' || value.finish === 'holo' || value.finish === 'reverse' || value.finish === 'other' ? value.finish : null,
    note: typeof value.note === 'string' && value.note.trim() ? value.note.trim() : null,
    verifiedByUser: true,
    createdAt: typeof value.createdAt === 'string' ? value.createdAt : new Date().toISOString(),
    updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : new Date().toISOString(),
  };
}

const listCache = new Map<LanguageCode | '*', CustomCatalogueRecord[]>();

export function clearCustomCatalogueMemoryCache(): void {
  listCache.clear();
}

export async function listCustomCatalogue(language?: LanguageCode): Promise<CustomCatalogueRecord[]> {
  const cacheKey: LanguageCode | '*' = language ?? '*';
  const cached = listCache.get(cacheKey);
  if (cached) return cached;
  let records: CustomCatalogueRecord[] = [];
  try {
    const db = await openDatabase();
    try {
      if (db.objectStoreNames.contains(CUSTOM_CATALOGUE_STORE)) {
        const tx = db.transaction(CUSTOM_CATALOGUE_STORE, 'readonly');
        const raw = await requestToPromise(
          tx.objectStore(CUSTOM_CATALOGUE_STORE).getAll() as IDBRequest<unknown[]>
        );
        records = raw
          .map(sanitizeCustomRecord)
          .filter((record): record is CustomCatalogueRecord => record != null);
      }
    } finally {
      db.close();
    }
  } catch {
    records = [];
  }
  if (language) records = records.filter((record) => record.language === language);
  records.sort((a, b) => a.setName.localeCompare(b.setName) || a.localId.localeCompare(b.localId));
  listCache.set(cacheKey, records);
  return records;
}

export async function getCustomCatalogueRecord(id: string): Promise<CustomCatalogueRecord | null> {
  if (!isCustomCatalogueId(id)) return null;
  const records = await listCustomCatalogue();
  return records.find((record) => record.id === id) ?? null;
}

/** Save a verified missing card once. Same language/set/number/name returns the existing record. */
export async function saveVerifiedMissingCard(
  input: CustomCatalogueInput,
  now: string = new Date().toISOString()
): Promise<{ record: CustomCatalogueRecord; duplicate: boolean }> {
  const record = buildCustomCatalogueRecord(input, now);
  const existing = await listCustomCatalogue();
  const duplicate = existing.find(
    (item) =>
      item.language === record.language &&
      item.setId === record.setId &&
      normaliseNumber(item.localId) === normaliseNumber(record.localId) &&
      slug(item.name) === slug(record.name)
  );
  const saved = duplicate ? { ...duplicate, updatedAt: now } : record;
  const db = await openDatabase();
  try {
    const tx = db.transaction(CUSTOM_CATALOGUE_STORE, 'readwrite');
    await requestToPromise(tx.objectStore(CUSTOM_CATALOGUE_STORE).put(saved));
    await transactionToPromise(tx, 'Could not save the missing card in this browser.');
  } finally {
    db.close();
  }
  listCache.clear();
  return { record: saved, duplicate: Boolean(duplicate) };
}

export function customBrief(record: CustomCatalogueRecord): { id: string; localId: string; name: string; image: null } {
  return { id: record.id, localId: record.localId, name: record.name, image: null };
}

function unavailableGuide() {
  return {
    productId: null,
    mappingStatus: 'unavailable' as const,
    mappingReason: 'Manually verified missing-card record. No Cardmarket product match exists, so no price is shown.',
    priceColumn: 'none' as const,
    priceColumnReason: 'No Cardmarket product link is available for this user-added card.',
    fields: null,
    trend: null,
    low: null,
    priceUpdatedAt: null,
    source: 'cardmarket-official' as const,
    note: 'No Cardmarket product match exists for this manually added card. No price is invented.',
  };
}

/** Convert a saved missing-card record to the app's normal card model. */
export function customRecordToIdentifiedCard(record: CustomCatalogueRecord): IdentifiedCard {
  const finish: Finish = record.finish ?? 'other';
  const finishLabels: Record<Finish, string> = {
    normal: 'Non-Holo / Normal',
    holo: 'Holo',
    reverse: 'Reverse Holo',
    other: 'Finish not confirmed',
  };
  const variant: VariantOption = {
    id: `custom-${finish}`,
    finish,
    finishLabel: finishLabels[finish],
    detail: 'User-verified missing card · no Cardmarket product link',
    guideLow: null,
    guideUpdated: null,
    finishMatch: 'unverified',
    cardmarketGuide: unavailableGuide(),
  };
  const card: IdentifiedCard = {
    key: `${record.language}:${record.id}`,
    id: record.id,
    name: record.name,
    localId: record.localId,
    language: record.language,
    tcgdexLanguage: record.tcgdexLanguage,
    imageBase: null,
    setName: record.setName,
    setId: record.setId,
    setOfficial: record.setOfficial,
    setTotal: record.setTotal,
    rarity: record.rarity,
    rarityLabel: record.rarity,
    rarityCode: null,
    category: null,
    setCode: record.setCode,
    variants: [variant],
    matchScore: 0,
    matchReasons: ['User-verified missing card record. No price is invented.'],
    confidence: 'low',
    collectorNumberNote: 'User-verified missing card. Not present in the TCGdex catalogue when it was added.',
  };
  card.rarityLabel = defaultRarityLabel(card);
  return card;
}
