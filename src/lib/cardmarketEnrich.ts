import type {
  CardmarketMappingCard,
  CardmarketMappingRecord,
  IdentifiedCard,
  VariantCardmarketGuide,
} from '@/types';
import { buildCardmarketMapping, buildVariantGuide, type CardmarketCatalogueData } from '@/lib/cardmarket';
import {
  getCachedMapping,
  getCardmarketSnapshot,
  initializeCardmarket,
  listCachedMappings,
  loadCachedMappingState,
  putCachedMapping,
  saveCachedMappingState,
  type CardmarketMappingState,
} from '@/lib/cardmarketData';
import { getCardDetail } from '@/lib/tcgdex';
import { buildIdentifiedCard } from '@/lib/variants';
import { isCustomCatalogueId } from '@/lib/customCatalogue';

let runtimePromise: Promise<void> | null = null;
let mappingState: CardmarketMappingState | null = null;
const mappingCache = new Map<string, CardmarketMappingRecord>();
const mappingBuilds = new Map<string, Promise<CardmarketMappingRecord>>();

async function ensureRuntimeLoaded(): Promise<CardmarketMappingState> {
  if (mappingState) return mappingState;
  if (!runtimePromise) {
    runtimePromise = (async () => {
      const [loadedState, records] = await Promise.all([loadCachedMappingState(), listCachedMappings()]);
      mappingState = loadedState;
      for (const record of records) {
        if (record && typeof record.cardId === 'string') mappingCache.set(record.cardId, record);
      }
    })();
  }
  await runtimePromise;
  if (!mappingState) mappingState = { setExpansions: new Map(), claims: new Map() };
  return mappingState;
}

async function readyCatalogue(): Promise<CardmarketCatalogueData | null> {
  await initializeCardmarket();
  return getCardmarketSnapshot().data;
}

function identityFromCard(card: IdentifiedCard): CardmarketMappingCard {
  return {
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
}

function guideUnavailable(productId: number | null, reason: string): VariantCardmarketGuide {
  return {
    productId,
    mappingStatus: 'unavailable',
    mappingReason: reason,
    priceColumn: 'none',
    priceColumnReason: reason,
    fields: null,
    trend: null,
    low: null,
    priceUpdatedAt: null,
    source: 'cardmarket-official',
    note: reason,
  };
}

function withUnavailableGuide(card: IdentifiedCard, reason: string): IdentifiedCard {
  return {
    ...card,
    variants: card.variants.map((variant) => ({
      ...variant,
      guideLow: null,
      guideTrend: null,
      guideUpdated: null,
      cardmarketGuide: guideUnavailable(variant.cardmarketProductId ?? null, reason),
    })),
  };
}

function applyMappingToCard(
  card: IdentifiedCard,
  mapping: CardmarketMappingRecord,
  data: CardmarketCatalogueData
): IdentifiedCard {
  return {
    ...card,
    variants: card.variants.map((variant) => {
      const guide = buildVariantGuide(
        {
          finish: variant.finish,
          finishMatch: variant.finishMatch,
          cardmarketProductId: variant.cardmarketProductId,
        },
        mapping,
        data.prices,
        data.meta
      );
      return {
        ...variant,
        guideLow: guide.low,
        guideTrend: guide.trend,
        guideUpdated: guide.priceUpdatedAt,
        cardmarketGuide: guide,
      };
    }),
  };
}

function invalidateOtherMapping(otherCardId: string, productId: number, byCardId: string): CardmarketMappingRecord | null {
  const other = mappingCache.get(otherCardId);
  if (!other) return null;
  let changed = false;
  const variants = other.variants.map((variant) => {
    if (variant.productId !== productId || variant.status !== 'verified') return variant;
    changed = true;
    return {
      ...variant,
      status: 'ambiguous' as const,
      reason: `Product #${productId} is also linked to ${byCardId}. The Cardmarket product match is ambiguous.`,
    };
  });
  if (!changed) return null;
  const stillVerified = variants.some((variant) => variant.status === 'verified');
  const updated: CardmarketMappingRecord = {
    ...other,
    variants,
    status: stillVerified ? 'verified' : 'ambiguous',
    reason: stillVerified
      ? `Verified for some printings. Product #${productId} is ambiguous because it is also linked to ${byCardId}.`
      : `Product #${productId} is also linked to ${byCardId}. The Cardmarket product match is ambiguous.`,
    verifiedAt: new Date().toISOString(),
  };
  mappingCache.set(otherCardId, updated);
  return updated;
}

async function buildAndStoreMapping(
  identity: CardmarketMappingCard,
  data: CardmarketCatalogueData
): Promise<CardmarketMappingRecord> {
  const state = await ensureRuntimeLoaded();
  const existing = mappingCache.get(identity.cardId);
  if (existing && existing.dataSourceKey === data.meta.sourceKey) return existing;

  const expectedExpansion = state.setExpansions.get(identity.setId) ?? null;
  const result = buildCardmarketMapping(identity, {
    products: data.products,
    expectedExpansion,
    claims: state.claims,
    now: new Date().toISOString(),
    dataSourceKey: data.meta.sourceKey,
  });

  const invalidated: CardmarketMappingRecord[] = [];
  for (const conflict of result.conflicts) {
    state.claims.delete(conflict.productId);
    const updatedOther = invalidateOtherMapping(conflict.otherCardId, conflict.productId, identity.cardId);
    if (updatedOther) invalidated.push(updatedOther);
  }

  if (result.suggestedExpansion != null && !state.setExpansions.has(identity.setId)) {
    state.setExpansions.set(identity.setId, result.suggestedExpansion);
  }
  for (const claim of result.verifiedClaims) {
    if (!state.claims.has(claim.productId)) state.claims.set(claim.productId, claim.cardId);
  }
  mappingCache.set(identity.cardId, result.mapping);

  await Promise.all([
    putCachedMapping(result.mapping),
    ...invalidated.map((record) => putCachedMapping(record)),
    saveCachedMappingState(state),
  ]);
  return result.mapping;
}

async function verifiedMappingFor(
  identity: CardmarketMappingCard,
  data: CardmarketCatalogueData
): Promise<CardmarketMappingRecord> {
  await ensureRuntimeLoaded();
  const existing = mappingCache.get(identity.cardId);
  if (existing && existing.dataSourceKey === data.meta.sourceKey) return existing;

  const key = `${identity.cardId}|${data.meta.sourceKey}`;
  const inflight = mappingBuilds.get(key);
  if (inflight) return inflight;
  const promise = buildAndStoreMapping(identity, data);
  mappingBuilds.set(key, promise);
  try {
    return await promise;
  } finally {
    mappingBuilds.delete(key);
  }
}

/**
 * Attach verified official Cardmarket Price Guide values to one card's printings.
 * English cards need no extra network request. Other languages use the English
 * TCGdex card with the same id for name/expansion verification when it exists.
 */
export async function enrichCardWithCardmarket(card: IdentifiedCard): Promise<IdentifiedCard> {
  if (isCustomCatalogueId(card.id)) {
    return withUnavailableGuide(
      card,
      'This is a user-verified missing card record. It has no Cardmarket product link, so no price is shown.'
    );
  }
  let data: CardmarketCatalogueData | null;
  try {
    data = await readyCatalogue();
  } catch (error) {
    return withUnavailableGuide(
      card,
      `Cardmarket prices could not be loaded: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  if (!data) {
    return withUnavailableGuide(
      card,
      'Cardmarket prices are not downloaded yet. Open the result details and press Refresh Prices.'
    );
  }

  try {
    let identity = identityFromCard(card);
    if (card.language !== 'en' || card.tcgdexLanguage !== 'en') {
      try {
        const englishDetail = await getCardDetail('en', card.id);
        const englishCard = buildIdentifiedCard(englishDetail, { language: 'en', tcgdexLanguage: 'en' });
        identity = identityFromCard(englishCard);
      } catch (error) {
        const notFound =
          error instanceof Error && (error.name === 'CatalogueError' || error.message.includes('404') || error.message.includes('not found'));
        const reason = notFound
          ? 'No English TCGdex card exists for this localized printing, so its Cardmarket product match cannot be verified. No Cardmarket price is shown.'
          : 'The English card identity could not be checked, so the Cardmarket product match is not verified. No Cardmarket price is shown.';
        return withUnavailableGuide(card, reason);
      }
    }
    const mapping = await verifiedMappingFor(identity, data);
    return applyMappingToCard(card, mapping, data);
  } catch (error) {
    return withUnavailableGuide(
      card,
      `The Cardmarket product match could not be verified: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

/** Enrich a list of candidates. The catalogue is loaded once and shared. */
export async function enrichCardsWithCardmarket(
  cards: IdentifiedCard[],
  options: { timeoutMs?: number } = {}
): Promise<IdentifiedCard[]> {
  try {
    await initializeCardmarket();
  } catch {
    // Each card receives a clear unavailable guide below.
  }
  return Promise.all(
    cards.map(async (card) => {
      if (!options.timeoutMs || options.timeoutMs <= 0) return enrichCardWithCardmarket(card);
      let timer: number | ReturnType<typeof setTimeout> | null = null;
      try {
        return await Promise.race([
          enrichCardWithCardmarket(card),
          new Promise<IdentifiedCard>((resolve) => {
            timer = setTimeout(() => {
              resolve(
                withUnavailableGuide(
                  card,
                  `The Cardmarket price check timed out after ${Math.round(options.timeoutMs! / 1000)} seconds. No unverified price is shown.`
                )
              );
            }, options.timeoutMs);
          }),
        ]);
      } finally {
        if (timer != null) clearTimeout(timer);
      }
    })
  );
}

export async function getStoredCardmarketMapping(cardId: string): Promise<CardmarketMappingRecord | null> {
  await ensureRuntimeLoaded();
  return mappingCache.get(cardId) ?? (await getCachedMapping(cardId));
}

/** Test-only reset for module-level mapping caches. */
export function resetCardmarketEnrichForTests(): void {
  runtimePromise = null;
  mappingState = null;
  mappingCache.clear();
  mappingBuilds.clear();
}
