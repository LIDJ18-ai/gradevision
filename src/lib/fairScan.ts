import type {
  BulkScanEntry,
  BulkScanSession,
  CardmarketGuideQuote,
  CardmarketListing,
  ConditionCode,
  Finish,
  IdentifiedCard,
  LanguageCode,
  ListingLookupStatus,
  PriceReference,
  VariantOption,
} from '@/types';
import { CONDITION_BY_CODE, CONDITIONS } from '@/data/languages';
import { calculateBuyingPrice, parsePercentageInput } from '@/lib/calculator';
import { makeBulkEntry, makeBulkSession, pickDefaultVariant } from '@/lib/bulkScan';
import {
  CardmarketPriceGuideProvider,
  guideReferenceForQuote,
  type ResolvedCardPrice,
} from '@/lib/priceProviders';

/** Local-only storage key. The scanner never sends session data to a server. */
export const FAIR_SESSION_KEY = 'pokescan:fair-session:v1';
/** How long the same card is blocked after it leaves the camera view. */
export const FAIR_DUPLICATE_WINDOW_MS = 4000;
export const FAIR_DEFAULT_CONDITION: ConditionCode = 'NM';
export const FAIR_DEFAULT_PERCENT = '80';

export type FairPriceStatus = 'pending' | 'ready' | 'unavailable';

export interface FairScanEntry {
  id: string;
  /** Stable id of the capture that produced this card. */
  scanId: string;
  createdAt: string;
  imageDataUrl: string;
  card: IdentifiedCard;
  variant: VariantOption;
  condition: ConditionCode;
  /** Cardmarket Price Guide fallback value. Never called Lowest Listing. */
  reference: PriceReference | null;
  guideQuote: CardmarketGuideQuote | null;
  listingStatus: ListingLookupStatus;
  /** Verified actual Lowest Listing for this exact card, language, finish and condition. */
  listing: CardmarketListing | null;
  listingsCheckedAt: string | null;
  listingsNote: string | null;
  priceStatus: FairPriceStatus;
  /** Added automatically with medium confidence: the printed number needs a check. */
  uncertain?: boolean;
}

export interface FairReviewItem {
  id: string;
  scanId: string;
  createdAt: string;
  imageDataUrl: string;
  candidates: IdentifiedCard[];
  bestKey: string | null;
  reason: string;
  status: 'pending' | 'resolved';
  resolvedKey: string | null;
}

export interface FairScanSession {
  id: string;
  name: string;
  startedAt: string;
  updatedAt: string;
  finishedAt: string | null;
  /** Existing Bulk Scan session created when this scanner session finished. */
  bulkSessionId: string | null;
  paused: boolean;
  /** Default condition for newly scanned cards. Each card keeps its own condition. */
  condition: ConditionCode;
  /** Buying percentage used only in the final purchase summary. */
  percentageInput: string;
  entries: FairScanEntry[];
  reviews: FairReviewItem[];
}

export interface FairSessionSummary {
  cardCount: number;
  pricedCards: number;
  unpricedCards: number;
  totalReferenceEur: number;
  percentage: number | null;
  totalBuyingEur: number | null;
}

export interface FairDuplicateState {
  /** Card key that was last added (or queued for review). */
  acceptedKey: string | null;
  acceptedAt: number;
  /** Card key seen in the most recent camera capture. Null when no card was seen. */
  presentKey: string | null;
}

export function emptyFairDuplicateState(): FairDuplicateState {
  return { acceptedKey: null, acceptedAt: 0, presentKey: null };
}

/**
 * Record what the newest camera frame showed. A null key means the frame had
 * no card (or no usable match), which lets the next copy of the same card in.
 */
export function observeFairFrame(state: FairDuplicateState, presentKey: string | null): FairDuplicateState {
  if (state.presentKey === presentKey) return state;
  return { ...state, presentKey };
}

/**
 * Decide whether this card is an accidental repeat of the card still in front
 * of the camera. The same card is blocked while it stays in view, and for a
 * short window after it leaves. It is never blocked permanently: two copies of
 * the same card can be scanned when the first one leaves the view and the
 * window has passed (or when the camera sees a different card in between).
 */
export function isFairDuplicate(
  state: FairDuplicateState,
  key: string,
  now: number,
  windowMs: number = FAIR_DUPLICATE_WINDOW_MS
): boolean {
  if (state.acceptedKey !== key) return false;
  if (state.presentKey === key) return true;
  return now - state.acceptedAt < windowMs;
}

export function markFairAccepted(state: FairDuplicateState, key: string, now: number): FairDuplicateState {
  return { acceptedKey: key, acceptedAt: now, presentKey: key };
}

export type FairScanSource = 'camera' | 'upload';

export interface FairCardDecision {
  /** True only when the continuous camera must not add this card again. */
  blocked: boolean;
  /** New duplicate state. An upload never changes it. */
  state: FairDuplicateState;
}

/**
 * Decide whether a recognized card may be added.
 *
 * The live camera blocks the same physical card while it stays in view and for
 * a short window after it leaves. A manual upload is never blocked and never
 * changes the camera duplicate state, so the same card image can be uploaded
 * repeatedly and camera protection stays intact.
 */
export function decideFairCardAddition(
  source: FairScanSource,
  state: FairDuplicateState,
  key: string,
  now: number,
  windowMs: number = FAIR_DUPLICATE_WINDOW_MS
): FairCardDecision {
  if (source === 'upload') return { blocked: false, state };
  if (isFairDuplicate(state, key, now, windowMs)) {
    return { blocked: true, state: observeFairFrame(state, key) };
  }
  return { blocked: false, state: markFairAccepted(state, key, now) };
}

export function makeFairId(prefix: string): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function makeFairScanId(): string {
  return makeFairId('fair-scan');
}

export function makeFairSession(
  condition: ConditionCode = FAIR_DEFAULT_CONDITION,
  percentageInput: string = FAIR_DEFAULT_PERCENT
): FairScanSession {
  const now = new Date().toISOString();
  return {
    id: makeFairId('fair-session'),
    name: `Scanner · ${now.slice(0, 16).replace('T', ' ')}`,
    startedAt: now,
    updatedAt: now,
    finishedAt: null,
    bulkSessionId: null,
    paused: true,
    condition,
    percentageInput: parsePercentageInput(percentageInput) != null ? percentageInput.trim() : FAIR_DEFAULT_PERCENT,
    entries: [],
    reviews: [],
  };
}

const guideProvider = new CardmarketPriceGuideProvider();

function guideFor(
  variant: VariantOption,
  card: IdentifiedCard,
  condition: ConditionCode
): { guideQuote: CardmarketGuideQuote | null; reference: PriceReference | null } {
  const guideQuote = guideProvider.getGuide(variant, card.language, condition);
  const reference = guideReferenceForQuote(guideQuote, variant, card.language, condition);
  return { guideQuote, reference };
}

function priceFieldsFromResolved(
  entry: FairScanEntry,
  card: IdentifiedCard,
  variant: VariantOption,
  condition: ConditionCode,
  resolved?: ResolvedCardPrice | null
): Pick<
  FairScanEntry,
  'card' | 'variant' | 'condition' | 'reference' | 'guideQuote' | 'listingStatus' | 'listing' | 'listingsCheckedAt' | 'listingsNote' | 'priceStatus'
> {
  const fallback = guideFor(variant, card, condition);
  if (!resolved) {
    return {
      card,
      variant,
      condition,
      reference: fallback.reference,
      guideQuote: fallback.guideQuote,
      listingStatus: entry.listingStatus === 'pending' ? 'pending' : entry.listingStatus,
      listing: entry.listing,
      listingsCheckedAt: entry.listingsCheckedAt,
      listingsNote: entry.listingsNote,
      priceStatus: fallback.reference || entry.listing ? 'ready' : entry.listingStatus === 'pending' ? 'pending' : 'unavailable',
    };
  }
  const listings = resolved.listings;
  const lowest = listings.status === 'ready' ? listings.lowest : null;
  // A stale or mismatched actual listing must never show for the wrong filters.
  const matches =
    lowest != null &&
    lowest.language === card.language &&
    lowest.finish === variant.finish &&
    lowest.condition === condition;
  return {
    card,
    variant,
    condition,
    reference: resolved.reference ?? fallback.reference,
    guideQuote: resolved.guide ?? fallback.guideQuote,
    listingStatus: listings.status,
    listing: matches ? lowest : null,
    listingsCheckedAt: listings.checkedAt,
    listingsNote: listings.reason || null,
    priceStatus: matches || resolved.reference || fallback.reference ? 'ready' : listings.status === 'pending' ? 'pending' : 'unavailable',
  };
}

export function buildFairEntry(input: {
  card: IdentifiedCard;
  scanId: string;
  imageDataUrl: string;
  finishHint?: Finish | null;
  condition: ConditionCode;
  id?: string;
  createdAt?: string;
  uncertain?: boolean;
}): FairScanEntry {
  const now = input.createdAt ?? new Date().toISOString();
  const variant = pickDefaultVariant(input.card, input.finishHint ?? null);
  if (!variant) throw new Error('This card has no printing to save.');
  const condition = CONDITION_BY_CODE[input.condition] ? input.condition : FAIR_DEFAULT_CONDITION;
  const { guideQuote, reference } = guideFor(variant, input.card, condition);
  return {
    id: input.id ?? makeFairId('fair-card'),
    scanId: input.scanId,
    createdAt: now,
    imageDataUrl: input.imageDataUrl,
    card: input.card,
    variant,
    condition,
    reference,
    guideQuote,
    listingStatus: 'pending',
    listing: null,
    listingsCheckedAt: null,
    listingsNote: null,
    priceStatus: reference ? 'ready' : 'pending',
    ...(input.uncertain ? { uncertain: true } : {}),
  };
}

/** Value used in the final summary: actual Lowest Listing when verified, else Price Guide fallback. */
export function fairEntryValueEur(entry: FairScanEntry): number | null {
  if (entry.listingStatus === 'ready' && entry.listing) return entry.listing.priceEur;
  return entry.reference?.amountEur ?? null;
}

/**
 * Merge one late price result into the session. The result is accepted only
 * when the entry still exists and belongs to the same capture id, so an older
 * scan's async price can never overwrite a newer card. A listing for another
 * condition, finish or language is rejected.
 */
export function applyFairPrice(
  session: FairScanSession,
  entryId: string,
  scanId: string,
  enrichedCard: IdentifiedCard,
  resolved?: ResolvedCardPrice | null,
  now: string = new Date().toISOString()
): FairScanSession {
  const index = session.entries.findIndex((entry) => entry.id === entryId);
  if (index < 0) return session;
  const current = session.entries[index];
  if (current.scanId !== scanId) return session;
  const variant =
    enrichedCard.variants.find((option) => option.id === current.variant.id) ??
    pickDefaultVariant(enrichedCard, current.variant.finish ?? null);
  if (!variant) return session;
  if (resolved?.listings.lowest) {
    const lowest = resolved.listings.lowest;
    if (
      lowest.language !== enrichedCard.language ||
      lowest.finish !== variant.finish ||
      lowest.condition !== current.condition
    ) {
      return session;
    }
  }
  const entries = [...session.entries];
  entries[index] = {
    ...current,
    ...priceFieldsFromResolved(current, enrichedCard, variant, current.condition, resolved),
  };
  return { ...session, entries, updatedAt: now };
}

/**
 * Change the condition on ONE card only. Other cards keep their own condition.
 * The guide value stays the same (it is not condition-specific). Actual listing
 * prices are refreshed separately by the page.
 */
export function setFairEntryCondition(
  session: FairScanSession,
  entryId: string,
  condition: ConditionCode,
  resolved?: ResolvedCardPrice | null,
  now: string = new Date().toISOString()
): FairScanSession {
  if (!CONDITION_BY_CODE[condition]) return session;
  const index = session.entries.findIndex((entry) => entry.id === entryId);
  if (index < 0) return session;
  const current = session.entries[index];
  const entries = [...session.entries];
  if (resolved) {
    if (resolved.listings.lowest && resolved.listings.lowest.condition !== condition) return session;
    entries[index] = {
      ...current,
      ...priceFieldsFromResolved(current, current.card, current.variant, condition, resolved),
    };
  } else {
    const { guideQuote, reference } = guideFor(current.variant, current.card, condition);
    // Hide the old listing until the new condition query finishes.
    entries[index] = {
      ...current,
      condition,
      reference,
      guideQuote,
      listing: null,
      listingStatus: 'pending',
      listingsCheckedAt: null,
      listingsNote: null,
      priceStatus: reference ? 'ready' : 'pending',
    };
  }
  return { ...session, entries, updatedAt: now };
}

/** Change the finish on ONE card only. Other cards keep their own finish. */
export function setFairEntryVariant(
  session: FairScanSession,
  entryId: string,
  variantId: string,
  resolved?: ResolvedCardPrice | null,
  now: string = new Date().toISOString()
): FairScanSession {
  const index = session.entries.findIndex((entry) => entry.id === entryId);
  if (index < 0) return session;
  const current = session.entries[index];
  const variant = current.card.variants.find((option) => option.id === variantId);
  if (!variant) return session;
  const entries = [...session.entries];
  if (resolved) {
    if (resolved.listings.lowest && resolved.listings.lowest.finish !== variant.finish) return session;
    entries[index] = {
      ...current,
      ...priceFieldsFromResolved(current, current.card, variant, current.condition, resolved),
    };
  } else {
    const { guideQuote, reference } = guideFor(variant, current.card, current.condition);
    entries[index] = {
      ...current,
      variant,
      reference,
      guideQuote,
      listing: null,
      listingStatus: 'pending',
      listingsCheckedAt: null,
      listingsNote: null,
      priceStatus: reference ? 'ready' : 'pending',
    };
  }
  return { ...session, entries, updatedAt: now };
}

/** Replace a wrong identification on ONE card. Condition and capture photo stay. */
export function correctFairEntryCard(
  session: FairScanSession,
  entryId: string,
  candidate: IdentifiedCard,
  now: string = new Date().toISOString()
): { session: FairScanSession; entry: FairScanEntry | null } {
  const index = session.entries.findIndex((entry) => entry.id === entryId);
  if (index < 0) return { session, entry: null };
  const current = session.entries[index];
  const variant = pickDefaultVariant(candidate, current.variant.finish ?? null);
  if (!variant) return { session, entry: null };
  const { guideQuote, reference } = guideFor(variant, candidate, current.condition);
  const entry: FairScanEntry = {
    ...current,
    card: candidate,
    variant,
    reference,
    guideQuote,
    listing: null,
    listingStatus: 'pending',
    listingsCheckedAt: null,
    listingsNote: null,
    priceStatus: reference ? 'ready' : 'pending',
  };
  const entries = [...session.entries];
  entries[index] = entry;
  return { session: { ...session, entries, updatedAt: now }, entry };
}

/** Update the default condition for new cards and the summary percentage. Entries stay independent. */
export function updateFairSessionSettings(
  session: FairScanSession,
  condition: ConditionCode,
  percentageInput: string,
  now: string = new Date().toISOString()
): FairScanSession {
  const nextCondition = CONDITION_BY_CODE[condition] ? condition : session.condition;
  const nextPercent = parsePercentageInput(percentageInput) != null ? percentageInput.trim() : session.percentageInput;
  if (nextCondition === session.condition && nextPercent === session.percentageInput) return session;
  return { ...session, condition: nextCondition, percentageInput: nextPercent, updatedAt: now };
}

/** Buying percentage applies only to the total in the final purchase summary. */
export function setFairBuyingPercentage(
  session: FairScanSession,
  percentageInput: string,
  now: string = new Date().toISOString()
): FairScanSession {
  if (parsePercentageInput(percentageInput) == null) return session;
  return { ...session, percentageInput: percentageInput.trim(), updatedAt: now };
}

/**
 * Final purchase summary:
 * Total buying price = Total reference value x Selected percentage / 100.
 * The percentage is applied to the total once, not per card.
 */
export function fairSessionSummary(session: FairScanSession, percentageInput: string = session.percentageInput): FairSessionSummary {
  const values = session.entries.map(fairEntryValueEur);
  const pricedValues = values.filter((value): value is number => value != null && Number.isFinite(value) && value > 0);
  const totalReferenceEur = Math.round(pricedValues.reduce((sum, value) => sum + value, 0) * 100) / 100;
  const percentage = parsePercentageInput(percentageInput);
  const totalBuyingEur =
    percentage != null && totalReferenceEur > 0 ? calculateBuyingPrice(totalReferenceEur, percentage) : null;
  return {
    cardCount: session.entries.length,
    pricedCards: pricedValues.length,
    unpricedCards: session.entries.length - pricedValues.length,
    totalReferenceEur,
    percentage,
    totalBuyingEur,
  };
}

export function queueFairReview(
  session: FairScanSession,
  input: {
    scanId: string;
    imageDataUrl: string;
    candidates: IdentifiedCard[];
    reason: string;
    createdAt?: string;
  }
): { session: FairScanSession; review: FairReviewItem } {
  const now = input.createdAt ?? new Date().toISOString();
  const review: FairReviewItem = {
    id: makeFairId('fair-review'),
    scanId: input.scanId,
    createdAt: now,
    imageDataUrl: input.imageDataUrl,
    candidates: input.candidates.slice(0, 8),
    bestKey: input.candidates[0]?.key ?? null,
    reason: input.reason,
    status: 'pending',
    resolvedKey: null,
  };
  return {
    review,
    session: { ...session, reviews: [...session.reviews, review], updatedAt: now },
  };
}

/**
 * Confirm or correct one review card. Other entries and other review items are
 * copied unchanged, so reviewing never restarts or edits the rest of the session.
 */
export function confirmFairReview(
  session: FairScanSession,
  reviewId: string,
  candidate: IdentifiedCard,
  options: { finishHint?: Finish | null; now?: string } = {}
): { session: FairScanSession; entry: FairScanEntry | null } {
  const review = session.reviews.find((item) => item.id === reviewId);
  if (!review || review.status === 'resolved') return { session, entry: null };
  const now = options.now ?? new Date().toISOString();
  const entry = buildFairEntry({
    card: candidate,
    scanId: review.scanId,
    imageDataUrl: review.imageDataUrl,
    finishHint: options.finishHint ?? null,
    condition: session.condition,
    createdAt: now,
  });
  const next: FairScanSession = {
    ...session,
    entries: [...session.entries, entry],
    reviews: session.reviews.map((item) =>
      item.id === reviewId
        ? {
            ...item,
            status: 'resolved' as const,
            resolvedKey: candidate.key,
            candidates: item.candidates.some((c) => c.key === candidate.key) ? item.candidates : [candidate, ...item.candidates].slice(0, 8),
          }
        : item
    ),
    updatedAt: now,
  };
  return { session: next, entry };
}

export function pendingFairReviews(session: FairScanSession): FairReviewItem[] {
  return session.reviews.filter((item) => item.status === 'pending');
}

/** Delete one review card immediately. Added cards and other reviews are unchanged. */
export function deleteFairReview(
  session: FairScanSession,
  reviewId: string,
  now: string = new Date().toISOString()
): FairScanSession {
  if (!session.reviews.some((item) => item.id === reviewId)) return session;
  return {
    ...session,
    reviews: session.reviews.filter((item) => item.id !== reviewId),
    updatedAt: now,
  };
}

/** Clear every card waiting in Needs review. Returns the removed items for undo. */
export function clearFairReviews(
  session: FairScanSession,
  now: string = new Date().toISOString()
): { session: FairScanSession; removed: FairReviewItem[] } {
  const removed = pendingFairReviews(session);
  if (removed.length === 0) return { session, removed: [] };
  return {
    session: {
      ...session,
      reviews: session.reviews.filter((item) => item.status !== 'pending'),
      updatedAt: now,
    },
    removed,
  };
}

/** Undo a Clear All action: put the removed review cards back in their original order. */
export function restoreFairReviews(
  session: FairScanSession,
  removed: FairReviewItem[],
  now: string = new Date().toISOString()
): FairScanSession {
  if (removed.length === 0) return session;
  const existing = new Set(session.reviews.map((item) => item.id));
  const restored = removed.filter((item) => !existing.has(item.id));
  if (restored.length === 0) return session;
  return {
    ...session,
    reviews: [...session.reviews, ...restored],
    updatedAt: now,
  };
}

/** Remove one added card from the current session (for example a wrong automatic match). */
export function removeFairEntry(
  session: FairScanSession,
  entryId: string,
  now: string = new Date().toISOString()
): FairScanSession {
  if (!session.entries.some((item) => item.id === entryId)) return session;
  return {
    ...session,
    entries: session.entries.filter((item) => item.id !== entryId),
    updatedAt: now,
  };
}

/** Cards seen in this session: automatically added cards plus cards still waiting for review. */
export function fairSessionScannedCount(session: FairScanSession): number {
  return session.entries.length + pendingFairReviews(session).length;
}

export function fairEntryToBulkEntry(entry: FairScanEntry): BulkScanEntry {
  return makeBulkEntry({
    imageDataUrl: entry.imageDataUrl,
    card: entry.card,
    variant: entry.variant,
    condition: entry.condition,
    manual: null,
    quantity: 1,
  });
}

/**
 * Finish converts the confirmed cards into the existing Bulk Scan session
 * format so all existing export, price and list features keep working.
 */
export function finishFairSession(
  session: FairScanSession,
  now: string = new Date().toISOString()
): { session: FairScanSession; bulkSession: BulkScanSession | null } {
  if (session.entries.length === 0) {
    return {
      session: { ...session, paused: true, finishedAt: now, updatedAt: now, bulkSessionId: session.bulkSessionId ?? null },
      bulkSession: null,
    };
  }
  const bulkSession = makeBulkSession({
    name: `Scanner · ${new Date(session.startedAt).toLocaleString()}`,
    percentageInput: session.percentageInput,
    defaultCondition: session.condition,
    language: (session.entries[0]?.card.language ?? 'en') as LanguageCode,
    entries: session.entries.map(fairEntryToBulkEntry),
  });
  bulkSession.paused = true;
  const finished: FairScanSession = {
    ...session,
    paused: true,
    finishedAt: now,
    updatedAt: now,
    bulkSessionId: bulkSession.id,
  };
  return { session: finished, bulkSession };
}

/** Rebuild the linked Bulk Scan entries after a finished-session edit. */
export function syncFairBulkSession(existing: BulkScanSession, session: FairScanSession): BulkScanSession {
  return {
    ...existing,
    updatedAt: new Date().toISOString(),
    percentageInput: session.percentageInput,
    defaultCondition: session.condition,
    entries: session.entries.map(fairEntryToBulkEntry),
  };
}

/**
 * Add a review-confirmed card to the Bulk Scan session after the session was
 * already finished. Other Bulk entries stay as they are.
 */
export function appendFairEntryToBulkSession(
  bulkSession: BulkScanSession | null,
  session: FairScanSession,
  entry: FairScanEntry
): BulkScanSession {
  if (bulkSession) {
    return {
      ...bulkSession,
      updatedAt: new Date().toISOString(),
      percentageInput: session.percentageInput,
      entries: [...bulkSession.entries, fairEntryToBulkEntry(entry)],
    };
  }
  const created = makeBulkSession({
    name: `Scanner · ${new Date(session.startedAt).toLocaleString()}`,
    percentageInput: session.percentageInput,
    defaultCondition: session.condition,
    language: entry.card.language,
    entries: session.entries.map(fairEntryToBulkEntry),
  });
  created.paused = true;
  return created;
}

const LISTING_STATUSES = new Set<ListingLookupStatus>([
  'pending',
  'ready',
  'no-listings',
  'not-configured',
  'unavailable',
  'error',
]);

function validListing(value: unknown): CardmarketListing | null {
  if (!value || typeof value !== 'object') return null;
  const item = value as Partial<CardmarketListing>;
  if (
    typeof item.id !== 'string' ||
    typeof item.priceEur !== 'number' ||
    !Number.isFinite(item.priceEur) ||
    item.priceEur <= 0 ||
    item.currency !== 'EUR' ||
    typeof item.language !== 'string' ||
    typeof item.finish !== 'string' ||
    typeof item.condition !== 'string'
  ) {
    return null;
  }
  return {
    id: item.id,
    productId: typeof item.productId === 'number' ? item.productId : null,
    language: item.language as LanguageCode,
    finish: item.finish as Finish,
    condition: item.condition as ConditionCode,
    priceEur: item.priceEur,
    currency: 'EUR',
    quantity: typeof item.quantity === 'number' ? item.quantity : null,
    available: item.available !== false,
    sellerName: typeof item.sellerName === 'string' ? item.sellerName : null,
    sellerCountry: typeof item.sellerCountry === 'string' ? item.sellerCountry : null,
    listingUrl: typeof item.listingUrl === 'string' ? item.listingUrl : null,
  };
}

/** Validate a stored session after a page refresh. Invalid data is dropped, never guessed. */
export function sanitiseFairSession(value: unknown): FairScanSession | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Partial<FairScanSession>;
  if (typeof raw.id !== 'string' || !raw.id) return null;
  if (!Array.isArray(raw.entries) || !Array.isArray(raw.reviews)) return null;
  const now = new Date().toISOString();
  const validConditions = new Set(CONDITIONS.map((item) => item.code));
  const condition =
    typeof raw.condition === 'string' && validConditions.has(raw.condition as ConditionCode)
      ? (raw.condition as ConditionCode)
      : FAIR_DEFAULT_CONDITION;
  const percentageInput =
    typeof raw.percentageInput === 'string' && parsePercentageInput(raw.percentageInput) != null
      ? raw.percentageInput.trim()
      : FAIR_DEFAULT_PERCENT;
  const isCard = (card: unknown): card is IdentifiedCard => {
    if (!card || typeof card !== 'object') return false;
    const item = card as Partial<IdentifiedCard>;
    return (
      typeof item.key === 'string' &&
      typeof item.id === 'string' &&
      typeof item.name === 'string' &&
      typeof item.localId === 'string' &&
      typeof item.language === 'string' &&
      Array.isArray(item.variants)
    );
  };
  const entries: FairScanEntry[] = [];
  for (const item of raw.entries as unknown[]) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as Partial<FairScanEntry>;
    if (!isCard(entry.card) || !entry.variant || typeof entry.variant !== 'object') continue;
    const entryCondition =
      typeof entry.condition === 'string' && validConditions.has(entry.condition as ConditionCode)
        ? (entry.condition as ConditionCode)
        : condition;
    const guideQuote = (entry.guideQuote as CardmarketGuideQuote | null | undefined) ?? null;
    const reference = (entry.reference as PriceReference | null | undefined) ?? null;
    const listingStatus =
      typeof entry.listingStatus === 'string' && LISTING_STATUSES.has(entry.listingStatus as ListingLookupStatus)
        ? (entry.listingStatus as ListingLookupStatus)
        : reference
          ? ('unavailable' as const)
          : ('pending' as const);
    const listing = listingStatus === 'ready' ? validListing(entry.listing) : null;
    entries.push({
      id: typeof entry.id === 'string' && entry.id ? entry.id : makeFairId('fair-card'),
      scanId: typeof entry.scanId === 'string' && entry.scanId ? entry.scanId : makeFairScanId(),
      createdAt: typeof entry.createdAt === 'string' ? entry.createdAt : now,
      imageDataUrl: typeof entry.imageDataUrl === 'string' ? entry.imageDataUrl : '',
      card: entry.card,
      variant: entry.variant,
      condition: entryCondition,
      reference,
      guideQuote,
      listingStatus: listing ? 'ready' : listingStatus === 'ready' ? 'unavailable' : listingStatus,
      listing,
      listingsCheckedAt: typeof entry.listingsCheckedAt === 'string' ? entry.listingsCheckedAt : null,
      listingsNote: typeof entry.listingsNote === 'string' ? entry.listingsNote : null,
      priceStatus:
        entry.priceStatus === 'pending' || entry.priceStatus === 'unavailable' || entry.priceStatus === 'ready'
          ? entry.priceStatus
          : listing || reference
            ? 'ready'
            : 'unavailable',
      ...(entry.uncertain === true ? { uncertain: true } : {}),
    });
  }
  const reviews: FairReviewItem[] = [];
  for (const item of raw.reviews as unknown[]) {
    if (!item || typeof item !== 'object') continue;
    const review = item as Partial<FairReviewItem>;
    if (!Array.isArray(review.candidates)) continue;
    const candidates = review.candidates.filter(isCard).slice(0, 8);
    reviews.push({
      id: typeof review.id === 'string' && review.id ? review.id : makeFairId('fair-review'),
      scanId: typeof review.scanId === 'string' && review.scanId ? review.scanId : makeFairScanId(),
      createdAt: typeof review.createdAt === 'string' ? review.createdAt : now,
      imageDataUrl: typeof review.imageDataUrl === 'string' ? review.imageDataUrl : '',
      candidates,
      bestKey: typeof review.bestKey === 'string' ? review.bestKey : candidates[0]?.key ?? null,
      reason: typeof review.reason === 'string' ? review.reason : 'This card could not be verified automatically.',
      status: review.status === 'resolved' ? 'resolved' : 'pending',
      resolvedKey: typeof review.resolvedKey === 'string' ? review.resolvedKey : null,
    });
  }
  return {
    id: raw.id,
    name: typeof raw.name === 'string' && raw.name ? raw.name : 'Scanner session',
    startedAt: typeof raw.startedAt === 'string' ? raw.startedAt : now,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : now,
    finishedAt: typeof raw.finishedAt === 'string' ? raw.finishedAt : null,
    bulkSessionId: typeof raw.bulkSessionId === 'string' ? raw.bulkSessionId : null,
    paused: raw.paused !== false,
    condition,
    percentageInput,
    entries,
    reviews,
  };
}

type FairStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function defaultStorage(): FairStorage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  } catch {
    // Private browsing can block localStorage access.
  }
  return null;
}

export function loadFairSession(storage: FairStorage | null = defaultStorage()): FairScanSession | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(FAIR_SESSION_KEY);
    if (!raw) return null;
    return sanitiseFairSession(JSON.parse(raw) as unknown);
  } catch {
    return null;
  }
}

export type FairSaveResult = 'saved' | 'compact' | 'failed';

/**
 * Save the session locally. If the browser quota is too small for every image,
 * keep the newest six images and save the rest as text-only cards so the
 * session (counts, review candidates, prices) is never lost.
 */
export function saveFairSession(
  session: FairScanSession,
  storage: FairStorage | null = defaultStorage()
): FairSaveResult {
  if (!storage) return 'failed';
  try {
    storage.setItem(FAIR_SESSION_KEY, JSON.stringify(session));
    return 'saved';
  } catch {
    try {
      const compact: FairScanSession = {
        ...session,
        entries: session.entries.map((entry, index, all) =>
          index < all.length - 6 ? { ...entry, imageDataUrl: '' } : entry
        ),
        reviews: session.reviews.map((review, index, all) =>
          index < all.length - 6 ? { ...review, imageDataUrl: '' } : review
        ),
      };
      storage.setItem(FAIR_SESSION_KEY, JSON.stringify(compact));
      return 'compact';
    } catch {
      return 'failed';
    }
  }
}

export function clearFairSession(storage: FairStorage | null = defaultStorage()): void {
  try {
    storage?.removeItem(FAIR_SESSION_KEY);
  } catch {
    // Nothing to clear.
  }
}

/** Clear only when the user explicitly starts a new session. */
export function fairVariantForEntry(entry: FairScanEntry): VariantOption {
  return entry.variant;
}
