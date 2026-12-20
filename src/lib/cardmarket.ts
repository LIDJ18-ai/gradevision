import type {
  CardmarketGuideFields,
  CardmarketMappingCard,
  CardmarketMappingRecord,
  CardmarketMappingStatus,
  CardmarketMappingVariant,
  CardmarketMeta,
  CardmarketMirrorManifest,
  CardmarketPriceEntry,
  CardmarketProduct,
  VariantCardmarketGuide,
  VariantOption,
} from '@/types';

export { type CardmarketMappingCard };

export const CARDMARKET_GAME_ID = 6;
export const CARDMARKET_PRICE_GUIDE_URL =
  'https://downloads.s3.cardmarket.com/productCatalog/priceGuide/price_guide_6.json';
export const CARDMARKET_PRODUCTS_URL =
  'https://downloads.s3.cardmarket.com/productCatalog/productList/products_singles_6.json';
/** Static mirror deployed with the app. */
const APP_BASE_URL = (import.meta.env.BASE_URL || '/').replace(/\/?$/, '/');
export const CARDMARKET_MIRROR_MANIFEST_URL = `${APP_BASE_URL}cardmarket/manifest.json`;
/** Latest mirror committed by the daily workflow to the public repository. CORS is enabled. */
export const CARDMARKET_REMOTE_MIRROR_MANIFEST_URL =
  'https://raw.githubusercontent.com/LIDJ18-ai/gradevision/main/public/cardmarket/manifest.json';

export const CARDMARKET_PRICE_SOURCE = 'Cardmarket official public Price Guide';

export interface OfficialPriceGuideFile {
  version: number | null;
  createdAt: string;
  entries: CardmarketPriceEntry[];
}

export interface OfficialProductsFile {
  version: number | null;
  createdAt: string;
  entries: CardmarketProduct[];
}

export interface CardmarketCatalogueData {
  meta: CardmarketMeta;
  products: Map<number, CardmarketProduct>;
  prices: Map<number, CardmarketPriceEntry>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function textOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

/** Keep null and zero distinct from positive values. Negative or malformed values become null. */
function priceOrNull(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return value;
}

function positivePrice(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

function intOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) ? value : null;
}

function positiveId(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null;
}

export function parseOfficialPriceGuide(input: unknown): OfficialPriceGuideFile {
  if (!isRecord(input) || !Array.isArray(input.priceGuides)) {
    throw new Error('Cardmarket price guide has an unexpected structure (priceGuides array missing).');
  }
  const createdAt = textOrNull(input.createdAt);
  if (!createdAt) throw new Error('Cardmarket price guide has no createdAt timestamp.');
  const entries: CardmarketPriceEntry[] = [];
  const seen = new Map<number, CardmarketPriceEntry>();
  for (const raw of input.priceGuides) {
    if (!isRecord(raw)) continue;
    const idProduct = positiveId(raw.idProduct);
    if (idProduct == null) continue;
    const row: CardmarketPriceEntry = {
      idProduct,
      idCategory: intOrNull(raw.idCategory),
      avg: priceOrNull(raw.avg),
      low: priceOrNull(raw.low),
      trend: priceOrNull(raw.trend),
      avg1: priceOrNull(raw.avg1),
      avg7: priceOrNull(raw.avg7),
      avg30: priceOrNull(raw.avg30),
      avgHolo: priceOrNull(raw['avg-holo']),
      lowHolo: priceOrNull(raw['low-holo']),
      trendHolo: priceOrNull(raw['trend-holo']),
      avg1Holo: priceOrNull(raw['avg1-holo']),
      avg7Holo: priceOrNull(raw['avg7-holo']),
      avg30Holo: priceOrNull(raw['avg30-holo']),
    };
    const existing = seen.get(idProduct);
    if (existing) {
      Object.assign(existing, row);
    } else {
      seen.set(idProduct, row);
      entries.push(row);
    }
  }
  if (entries.length === 0) throw new Error('Cardmarket price guide contains no usable price rows.');
  return { version: intOrNull(input.version), createdAt, entries };
}

export function parseOfficialProducts(input: unknown): OfficialProductsFile {
  if (!isRecord(input) || !Array.isArray(input.products)) {
    throw new Error('Cardmarket product catalogue has an unexpected structure (products array missing).');
  }
  const createdAt = textOrNull(input.createdAt);
  if (!createdAt) throw new Error('Cardmarket product catalogue has no createdAt timestamp.');
  const entries: CardmarketProduct[] = [];
  for (const raw of input.products) {
    if (!isRecord(raw)) continue;
    const idProduct = positiveId(raw.idProduct);
    const name = textOrNull(raw.name);
    if (idProduct == null || !name) continue;
    entries.push({
      idProduct,
      name,
      idCategory: intOrNull(raw.idCategory),
      categoryName: textOrNull(raw.categoryName) ?? '',
      idExpansion: intOrNull(raw.idExpansion),
      idMetacard: intOrNull(raw.idMetacard),
      dateAdded: textOrNull(raw.dateAdded),
    });
  }
  if (entries.length === 0) throw new Error('Cardmarket product catalogue contains no usable products.');
  return { version: intOrNull(input.version), createdAt, entries };
}

export function parseMirrorManifest(input: unknown): CardmarketMirrorManifest {
  const mirrorVersion = isRecord(input) ? input.mirrorVersion : null;
  if (!isRecord(input) || (mirrorVersion !== 1 && mirrorVersion !== 2) || input.gameId !== CARDMARKET_GAME_ID) {
    throw new Error('Cardmarket mirror manifest is missing or has an unsupported version.');
  }
  const sourceKey = textOrNull(input.sourceKey);
  const generatedAt = textOrNull(input.generatedAt);
  if (!sourceKey || !generatedAt) throw new Error('Cardmarket mirror manifest has no source key.');
  const parseFile = (value: unknown, label: string) => {
    if (!isRecord(value)) throw new Error(`Cardmarket mirror manifest is missing the ${label} file.`);
    const file = textOrNull(value.file);
    const createdAt = textOrNull(value.createdAt);
    const sha256 = textOrNull(value.sha256);
    if (!file || !createdAt || !sha256) throw new Error(`Cardmarket mirror ${label} entry is incomplete.`);
    if (!/^[a-zA-Z0-9._-]+\.json(\.gz)?$/.test(file)) throw new Error(`Cardmarket mirror ${label} filename is invalid.`);
    return {
      file,
      bytes: typeof value.bytes === 'number' && Number.isFinite(value.bytes) ? value.bytes : 0,
      sha256,
      createdAt,
      lastModified: textOrNull(value.lastModified),
      entries: typeof value.entries === 'number' && Number.isFinite(value.entries) ? value.entries : 0,
    };
  };
  return {
    mirrorVersion,
    gameId: CARDMARKET_GAME_ID,
    sourceKey,
    generatedAt,
    priceGuide: parseFile(input.priceGuide, 'price guide'),
    products: parseFile(input.products, 'product catalogue'),
  };
}

/** Lowercase, accent-free, punctuation-free tokens used for exact product-name checks. */
export function canonicalCardName(raw: string): string {
  return raw
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\[([^\]]*)\]/g, ' $1 ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\blv\s+\d+\b/g, ' ')
    .replace(/\blv\s+x\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Remove attack lists and other trailing product suffixes, keeping base names such as "Arcanine [G] Lv.60". */
export function productBaseName(productName: string): string {
  let value = productName.trim();
  let previous = '';
  while (value !== previous) {
    previous = value;
    value = value
      .replace(/\s+\[[^\]]*\]\s*$/, '')
      .replace(/\s+\([^)]*\)\s*$/, '')
      .trim();
  }
  return value;
}

function cardNameCandidates(cardName: string): string[] {
  const names = new Set<string>();
  const raw = cardName.trim();
  names.add(canonicalCardName(raw));
  if (raw.includes('☆')) names.add(canonicalCardName(raw.replace(/☆/g, ' Gold Star ')));
  if (raw.includes('δ')) names.add(canonicalCardName(raw.replace(/δ/g, ' Delta Species ')));
  return [...names].filter(Boolean);
}

/**
 * True only when the Cardmarket product name matches the whole TCGdex card name.
 * "Arcanine" matches "Arcanine [Flare | Punishing Fang]" but not "Arcanine ex [...]".
 */
export function productNameMatchesCard(cardName: string, productName: string): boolean {
  const base = canonicalCardName(productBaseName(productName));
  if (!base) return false;
  const baseWithoutDeltaSpecies = base.endsWith(' delta species')
    ? base.slice(0, -' delta species'.length).trim()
    : base;
  return cardNameCandidates(cardName).some(
    (candidate) =>
      candidate === base ||
      candidate === baseWithoutDeltaSpecies ||
      base === `${candidate} delta species`
  );
}

export interface BuildMappingOptions {
  products: Map<number, CardmarketProduct>;
  /** Expansion already agreed by other verified cards in the same TCGdex set. */
  expectedExpansion?: number | null;
  /** Product IDs already claimed by other TCGdex cards. */
  claims?: Map<number, string>;
  now: string;
  dataSourceKey: string;
}

export interface BuildMappingResult {
  mapping: CardmarketMappingRecord;
  /** Expansion suggested by the linked products. The caller stores it for later cards in the set. */
  suggestedExpansion: number | null;
  /** Product IDs verified for this card and safe to add to the claim index. */
  verifiedClaims: Array<{ productId: number; cardId: string }>;
  /** Product IDs that were already claimed by another TCGdex card. */
  conflicts: Array<{ productId: number; otherCardId: string }>;
}

function statusReason(status: CardmarketMappingStatus, productId: number | null): string {
  if (status === 'not-found') return `Cardmarket product #${productId} is not in the official singles product catalogue.`;
  if (status === 'ambiguous') return `The Cardmarket product for this printing is not uniquely verified (#${productId}).`;
  if (status === 'unverified') return 'The Cardmarket product link for this printing could not be verified.';
  return 'Verified against the official Cardmarket product catalogue.';
}

function modalExpansion(products: CardmarketProduct[]): number | null {
  const counts = new Map<number, number>();
  for (const product of products) {
    if (product.idExpansion == null) continue;
    counts.set(product.idExpansion, (counts.get(product.idExpansion) ?? 0) + 1);
  }
  let best: number | null = null;
  let bestCount = 0;
  for (const [expansion, count] of counts) {
    if (count > bestCount) {
      best = expansion;
      bestCount = count;
    }
  }
  return best;
}

/**
 * Verify every product linked to a TCGdex card. The TCGdex link identifies the exact
 * set and collector number; the official product file must then agree on the card
 * name, one consistent expansion for the set, and no conflicting card claim.
 */
export function buildCardmarketMapping(
  card: CardmarketMappingCard,
  options: BuildMappingOptions
): BuildMappingResult {
  const { products, claims, now, dataSourceKey } = options;
  const productIdSet = new Set<number>();
  for (const variant of card.variants) {
    if (variant.productId != null) productIdSet.add(variant.productId);
  }

  const linkedProducts: CardmarketProduct[] = [];
  for (const productId of productIdSet) {
    const product = products.get(productId);
    if (product && productNameMatchesCard(card.name, product.name)) linkedProducts.push(product);
  }

  const suggestedExpansion = modalExpansion(linkedProducts);
  const expectedExpansion = options.expectedExpansion ?? suggestedExpansion;
  const verifiedClaims: Array<{ productId: number; cardId: string }> = [];
  const conflicts: Array<{ productId: number; otherCardId: string }> = [];

  const variants: CardmarketMappingVariant[] = card.variants.map((variant) => {
    const productId = variant.productId ?? null;
    const base = { productId, finish: variant.finish };
    if (productId == null) {
      const reason = 'TCGdex has no Cardmarket product link for this printing.';
      return { ...base, status: 'unverified' as const, reason };
    }
    const product = products.get(productId);
    if (!product) {
      return {
        ...base,
        status: 'not-found' as const,
        reason: `Cardmarket product #${productId} is not in the official singles product catalogue.`,
      };
    }
    if (!productNameMatchesCard(card.name, product.name)) {
      return {
        ...base,
        status: 'unverified' as const,
        reason: `Product #${productId} is "${product.name}", which does not match "${card.name}".`,
      };
    }
    const otherCardId = claims?.get(productId);
    if (otherCardId && otherCardId !== card.cardId) {
      conflicts.push({ productId, otherCardId });
      return {
        ...base,
        status: 'ambiguous' as const,
        reason: `Product #${productId} is already linked to another TCGdex card (${otherCardId}).`,
      };
    }
    if (expectedExpansion != null && product.idExpansion != null && product.idExpansion !== expectedExpansion) {
      return {
        ...base,
        status: 'ambiguous' as const,
        reason: `Product #${productId} belongs to Cardmarket expansion ${product.idExpansion}, but this set maps to expansion ${expectedExpansion}.`,
      };
    }
    return {
      ...base,
      status: 'verified' as const,
      reason: `Matched by card name, set expansion (${product.idExpansion ?? 'n/a'}) and the TCGdex card printing link.`,
    };
  });

  // One claim entry per product, even when Normal and Reverse Holo share a product.
  for (const variant of variants) {
    if (variant.status === 'verified' && variant.productId != null) {
      if (!verifiedClaims.some((claim) => claim.productId === variant.productId)) {
        verifiedClaims.push({ productId: variant.productId, cardId: card.cardId });
      }
    }
  }

  const verified = variants.filter((variant) => variant.status === 'verified');
  const ambiguous = variants.filter((variant) => variant.status === 'ambiguous');
  const notFound = variants.filter((variant) => variant.status === 'not-found');
  let status: CardmarketMappingStatus;
  if (verified.length > 0) status = 'verified';
  else if (ambiguous.length > 0) status = 'ambiguous';
  else if (notFound.length > 0) status = 'not-found';
  else status = 'unverified';

  let reason: string;
  if (status === 'verified') {
    reason =
      verified.length === variants.length
        ? 'Verified against the official Cardmarket product catalogue.'
        : `Verified for ${verified.length} of ${variants.length} printings. Other printings are not shown with an unverified price.`;
  } else {
    reason = variants.find((variant) => variant.status === status)?.reason ?? statusReason(status, null);
  }

  const mapping: CardmarketMappingRecord = {
    key: card.cardId,
    cardId: card.cardId,
    name: card.name,
    localId: card.localId,
    setId: card.setId,
    setName: card.setName,
    status,
    idExpansion: expectedExpansion ?? null,
    variants,
    reason,
    verifiedAt: now,
    dataSourceKey,
  };

  return { mapping, suggestedExpansion: options.expectedExpansion ?? suggestedExpansion, verifiedClaims, conflicts };
}

function fieldsForColumn(price: CardmarketPriceEntry, column: 'regular' | 'holo'): CardmarketGuideFields {
  if (column === 'holo') {
    return {
      trend: price.trendHolo,
      low: price.lowHolo,
      avg: price.avgHolo,
      avg1: price.avg1Holo,
      avg7: price.avg7Holo,
      avg30: price.avg30Holo,
    };
  }
  return {
    trend: price.trend,
    low: price.low,
    avg: price.avg,
    avg1: price.avg1,
    avg7: price.avg7,
    avg30: price.avg30,
  };
}

function hasPositiveHoloValue(price: CardmarketPriceEntry): boolean {
  return [
    price.trendHolo,
    price.lowHolo,
    price.avgHolo,
    price.avg1Holo,
    price.avg7Holo,
    price.avg30Holo,
  ].some((value) => positivePrice(value) != null);
}

/**
 * Pick the guide column and build the display values for one printing.
 * Trend is the main value. Low stays separate. Missing and zero prices never become €0.
 */
export function buildVariantGuide(
  variant: Pick<VariantOption, 'finish' | 'finishMatch' | 'cardmarketProductId'>,
  mapping: CardmarketMappingRecord | null,
  prices: Map<number, CardmarketPriceEntry>,
  meta: Pick<CardmarketMeta, 'priceGuideCreatedAt'>
): VariantCardmarketGuide {
  const productId = variant.cardmarketProductId ?? null;
  if (!mapping || productId == null) {
    const mappingReason = mapping?.reason ?? 'No verified Cardmarket product match is available for this card.';
    return {
      productId,
      mappingStatus: 'unverified',
      mappingReason,
      priceColumn: 'none',
      priceColumnReason: 'No price column selected because the product match is not verified.',
      fields: null,
      trend: null,
      low: null,
      priceUpdatedAt: null,
      source: 'cardmarket-official',
      note: mappingReason,
    };
  }

  const mapped =
    mapping.variants.find((entry) => entry.productId === productId && entry.finish === variant.finish) ??
    mapping.variants.find((entry) => entry.productId === productId) ??
    null;
  const mappingStatus: CardmarketMappingStatus = mapped?.status ?? 'unverified';
  const mappingReason = mapped?.reason ?? 'This printing is not part of the verified Cardmarket mapping.';

  if (mappingStatus !== 'verified') {
    return {
      productId,
      mappingStatus,
      mappingReason,
      priceColumn: 'none',
      priceColumnReason: 'No price column selected because the product match is not verified.',
      fields: null,
      trend: null,
      low: null,
      priceUpdatedAt: null,
      source: 'cardmarket-official',
      note: mappingReason,
    };
  }

  const price = prices.get(productId);
  if (!price) {
    const note = `The official Cardmarket price guide has no price row for product #${productId}. No price is shown.`;
    return {
      productId,
      mappingStatus,
      mappingReason,
      priceColumn: 'none',
      priceColumnReason: note,
      fields: null,
      trend: null,
      low: null,
      priceUpdatedAt: null,
      source: 'cardmarket-official',
      note,
    };
  }

  const finishNeedsHolo = variant.finish === 'holo' || variant.finish === 'reverse';
  const finishVerified = variant.finishMatch === 'verified';
  const holoAvailable = hasPositiveHoloValue(price);
  const useHolo = finishNeedsHolo && finishVerified && holoAvailable;

  let priceColumnReason: string;
  let note = '';
  if (!finishNeedsHolo) {
    priceColumnReason = 'Regular Cardmarket Price Guide values for this product.';
  } else if (!finishVerified) {
    priceColumnReason =
      'The finish could not be confidently matched to a separate Cardmarket holo price. Regular Cardmarket Price Guide values are shown.';
    note = priceColumnReason;
  } else if (!holoAvailable) {
    priceColumnReason =
      'Cardmarket lists no separate holo value for this printing. Regular Cardmarket Price Guide values are shown.';
    note = priceColumnReason;
  } else {
    priceColumnReason =
      variant.finish === 'reverse'
        ? 'Matched to the Cardmarket holo fields for the Reverse Holo printing.'
        : 'Matched to the Cardmarket holo fields for the Holo printing.';
  }

  const column = useHolo ? 'holo' : 'regular';
  const fields = fieldsForColumn(price, column);
  const trend = positivePrice(fields.trend);
  const low = positivePrice(fields.low);
  if (trend == null) {
    const missing = `Cardmarket Trend is ${fields.trend === 0 ? 'zero' : 'missing'} for this product, so no automatic buying price can be calculated.`;
    note = note ? `${note} ${missing}` : missing;
  }

  return {
    productId,
    mappingStatus,
    mappingReason,
    priceColumn: column,
    priceColumnReason,
    fields,
    trend,
    low,
    priceUpdatedAt: meta.priceGuideCreatedAt,
    source: 'cardmarket-official',
    note,
  };
}

/** Normalize Cardmarket timestamps (for example 2026-12-20T02:41:23+0100) for display and storage. */
export function normaliseCardmarketTimestamp(value: string | null | undefined): string | null {
  const parsed = textOrNull(value);
  if (!parsed) return null;
  const normalised = parsed.replace(/([+-]\d{2})(\d{2})$/, '$1:$2').replace(' ', 'T');
  const date = new Date(normalised);
  return Number.isNaN(date.getTime()) ? parsed : date.toISOString();
}

export function isPositive(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}
