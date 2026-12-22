import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Camera,
  Check,
  CheckCircle2,
  ExternalLink,
  ImagePlus,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Search,
  Trash2,
  Undo2,
  Upload,
} from 'lucide-react';
import type {
  ConditionCode,
  IdentifiedCard,
  LanguageCode,
  MultiScanCard,
  MultiScanResult,
  PhotoInput,
  VariantOption,
} from '@/types';
import { CONDITION_BY_CODE, CONDITIONS, LANGUAGES, languageLabel } from '@/data/languages';
import { parsePercentageInput } from '@/lib/calculator';
import { cardNumberLabel, formatEur } from '@/lib/format';
import { captureVideoCanvas, fileToPhoto } from '@/lib/image';
import {
  cameraErrorMessage,
  cameraSelectionNotice,
  cameraSupportError,
  getLiveCameraStream,
  openCameraStream,
  stopCameraStream,
  subscribeCamera,
} from '@/lib/camera';
import { warmOcr } from '@/lib/ocr';
import { getPaddleOcr } from '@/lib/paddleOcr';
import { isMobileDevice } from '@/lib/deviceProfile';
import {
  assessFrameQuality,
  frameSignature,
  framesLookSame,
  isStaleCameraResult,
  pickBestFrame,
  type FrameQuality,
} from '@/lib/frameQuality';
import { warmVisualCatalogue } from '@/lib/visualEngine';
import { analyzeSinglePhoto } from '@/lib/multiScan';
import { enrichCardWithCardmarket } from '@/lib/cardmarketEnrich';
import { searchCatalogueManual } from '@/lib/identify';
import { loadPreferences, savePreferences } from '@/lib/preferences';
import { listBulkSessions, putBulkSession } from '@/lib/bulkScan';
import { resolveCardPrice, type ResolvedCardPrice } from '@/lib/priceProviders';
import { variantLabel } from '@/lib/variants';
import CardImage from '@/components/CardImage';
import ScannerDiagnostics, { type ScannerDiagnosticsView } from '@/components/ScannerDiagnostics';
import {
  appendFairEntryToBulkSession,
  applyFairPrice,
  buildFairEntry,
  clearFairReviews,
  clearFairSession,
  confirmFairReview,
  correctFairEntryCard,
  decideFairCardAddition,
  deleteFairReview,
  removeFairEntry,
  restoreFairReviews,
  emptyFairDuplicateState,
  fairEntryValueEur,
  fairSessionScannedCount,
  fairSessionSummary,
  FAIR_DEFAULT_CONDITION,
  FAIR_DEFAULT_PERCENT,
  finishFairSession,
  loadFairSession,
  makeFairScanId,
  makeFairSession,
  observeFairFrame,
  pendingFairReviews,
  queueFairReview,
  saveFairSession,
  setFairBuyingPercentage,
  setFairEntryCondition,
  setFairEntryVariant,
  syncFairBulkSession,
  updateFairSessionSettings,
  type FairDuplicateState,
  type FairScanSource,
  type FairReviewItem,
  type FairScanEntry,
  type FairScanSession,
} from '@/lib/fairScan';

const PERCENT_PRESETS = [70, 75, 80, 85, 90];
/** Let the preview settle after a result before grabbing the next frame. */
const NEXT_FRAME_DELAY_MS = 160;
/** An unchanged view is checked again at this interval without running OCR again. */
const SAME_FRAME_RETRY_MS = 220;
// The first scan on a phone can include model download and WASM compile.
const ANALYSIS_TIMEOUT_MS = 30000;
const ENRICH_TIMEOUT_MS = 9000;
const LISTINGS_TIMEOUT_MS = 3500;
const SEARCHABLE_LANGUAGES = LANGUAGES.filter((language) => language.tcgdex != null);

interface FairScanPageProps {
  onOpenBulkScan: () => void;
  onOpenOnePhoto?: () => void;
  autoStartCamera?: boolean;
}

type CameraMode = 'idle' | 'starting' | 'camera' | 'error';

interface ScanStatus {
  kind: 'idle' | 'detecting' | 'identifying' | 'identified' | 'review' | 'duplicate' | 'paused' | 'finished' | 'error';
  message: string;
  detail?: string;
}

function validPercent(input: string): number | null {
  const parsed = parsePercentageInput(input);
  return parsed != null && parsed > 0 && parsed <= 100 ? parsed : null;
}

function timeoutError(label: string): Error {
  const error = new Error(`${label} timed out`);
  error.name = 'TimeoutError';
  return error;
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(timeoutError(label)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

function reviewReason(card: MultiScanCard): string {
  if (card.conflicts.length > 0) return card.conflicts[0];
  if (card.candidates.length === 0) {
    return card.ocrError
      ? `The card text could not be read: ${card.ocrError}`
      : card.warnings[0] ?? 'No catalogue card matched the photo.';
  }
  const top = card.candidates[0];
  const nameScore = top.matchNameScore != null ? ` Name ${Math.round(top.matchNameScore * 100)}%.` : '';
  const numberScore = top.matchNumberScore != null ? ` Number ${Math.round(top.matchNumberScore * 100)}%.` : '';
  const visual = top.visualScore != null ? ` Artwork ${Math.round(top.visualScore * 100)}%.` : '';
  const base = card.warnings.find((line) => !/choose|search|confidence/i.test(line));
  return `${base ?? 'The identification is not strong enough for an automatic match.'}${nameScore}${numberScore}${visual}`.trim();
}

function formatPriceTime(value: string | null | undefined): string {
  if (!value) return 'Update time not available';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function candidateLine(card: IdentifiedCard): string {
  return `${card.setName} · ${cardNumberLabel(card.localId, card.setOfficial, card.setTotal)} · ${languageLabel(card.language)}`;
}

function FairReviewCard({
  review,
  defaultCondition,
  onConfirm,
  onDelete,
}: {
  review: FairReviewItem;
  defaultCondition: ConditionCode;
  onConfirm: (review: FairReviewItem, candidate: IdentifiedCard) => void;
  onDelete: (review: FairReviewItem) => void;
}) {
  const [showAll, setShowAll] = useState(false);
  const [query, setQuery] = useState('');
  const [number, setNumber] = useState('');
  const [language, setLanguage] = useState<LanguageCode>(review.candidates[0]?.language ?? 'en');
  const [results, setResults] = useState<IdentifiedCard[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const best = review.candidates.find((candidate) => candidate.key === review.bestKey) ?? review.candidates[0] ?? null;
  const alternatives = review.candidates.filter((candidate) => candidate.key !== best?.key);
  const visibleAlternatives = showAll ? alternatives : alternatives.slice(0, 3);

  const runSearch = async () => {
    if (!query.trim() && !number.trim()) {
      setSearchError('Type a card name, a collector number, or both.');
      return;
    }
    setSearching(true);
    setSearchError(null);
    try {
      const found = await searchCatalogueManual(query, number, language);
      setResults(found);
      if (found.length === 0) setSearchError('No catalogue card matched that name and number.');
    } catch (error) {
      setSearchError(error instanceof Error ? error.message : 'The catalogue search failed.');
    } finally {
      setSearching(false);
    }
  };

  return (
    <article className="panel overflow-hidden p-3.5" data-testid={`fair-review-${review.id}`}>
      <div className="flex gap-3">
        <div className="w-16 shrink-0 sm:w-20">
          {best ? (
            <CardImage imageBase={best.imageBase} alt={`${best.name} catalogue artwork`} size="low" />
          ) : review.imageDataUrl ? (
            <img
              src={review.imageDataUrl}
              alt="Captured card waiting for review"
              className="aspect-[63/88] w-full rounded-lg border border-ink-700 bg-ink-800 object-cover"
            />
          ) : (
            <div className="flex aspect-[63/88] w-full items-center justify-center rounded-lg border border-ink-700 bg-ink-900 p-1 text-center text-[10px] text-ink-500">
              No image
            </div>
          )}
        </div>
        <div className="min-w-0 flex-1">
          <p className="eyebrow text-amber-300">Needs review</p>
          <h3 className="mt-0.5 text-base font-bold text-white" data-testid={`fair-review-name-${review.id}`}>
            {best ? best.name : 'Card not identified'}
          </h3>
          {best && (
            <p className="text-xs text-ink-300">
              Best candidate: {candidateLine(best)}
            </p>
          )}
          <p className="mt-1.5 text-[11px] leading-relaxed text-amber-100/85" data-testid={`fair-review-reason-${review.id}`}>
            {review.reason}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {best && (
              <button
                type="button"
                className="btn-primary min-h-[44px] px-3 text-xs"
                onClick={() => onConfirm(review, best)}
                data-testid={`fair-confirm-best-${review.id}`}
              >
                <Check size={14} />
                Confirm {best.name}
              </button>
            )}
            <button
              type="button"
              className="btn-secondary min-h-[44px] border-rose-400/40 px-3 text-xs text-rose-200 hover:border-rose-300"
              onClick={() => onDelete(review)}
              data-testid={`fair-delete-${review.id}`}
              aria-label={`Delete ${best ? best.name : 'this card'} from Needs review`}
            >
              <Trash2 size={14} />
              Delete
            </button>
            {best && (
              <span className="text-[10px] text-ink-500">
                Added as {CONDITION_BY_CODE[defaultCondition]?.label ?? defaultCondition}. Change it on the card after confirming.
              </span>
            )}
          </div>
        </div>
      </div>

      {(alternatives.length > 0 || review.imageDataUrl) && (
        <details className="mt-2.5 border-t border-ink-800 pt-2">
          <summary className="cursor-pointer text-xs font-semibold text-ink-300">
            {alternatives.length > 0 ? `${alternatives.length} other candidates` : 'Captured photo'}
          </summary>
          {review.imageDataUrl && (
            <img
              src={review.imageDataUrl}
              alt="Captured card crop"
              className="mt-2 max-h-36 rounded-lg border border-ink-700 bg-ink-900 object-contain"
            />
          )}
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            {visibleAlternatives.map((candidate) => (
              <button
                key={candidate.key}
                type="button"
                className="flex items-center gap-2 rounded-lg border border-ink-700 bg-ink-900/60 p-2 text-left hover:border-accent-500/50"
                onClick={() => onConfirm(review, candidate)}
                data-testid={`fair-confirm-alt-${review.id}-${candidate.id}`}
              >
                <div className="w-10 shrink-0">
                  <CardImage imageBase={candidate.imageBase} alt={candidate.name} size="low" />
                </div>
                <span className="min-w-0">
                  <span className="block truncate text-xs font-semibold text-white">{candidate.name}</span>
                  <span className="block truncate text-[10px] text-ink-400">{candidateLine(candidate)}</span>
                </span>
              </button>
            ))}
          </div>
          {alternatives.length > 3 && (
            <button type="button" className="mt-2 text-xs font-semibold text-accent-300" onClick={() => setShowAll((value) => !value)}>
              {showAll ? 'Show fewer' : `Show all ${alternatives.length}`}
            </button>
          )}
        </details>
      )}

      <details className="mt-2 border-t border-ink-800 pt-2" data-testid={`fair-manual-search-${review.id}`}>
        <summary className="cursor-pointer text-xs font-semibold text-ink-300">Search the catalogue for this card</summary>
        <div className="mt-2 grid gap-2 sm:grid-cols-[1fr_6rem_7rem_auto]">
          <input
            className="field h-9 text-xs"
            placeholder="Card name"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            data-testid={`fair-manual-query-${review.id}`}
          />
          <input
            className="field h-9 text-xs"
            placeholder="Number"
            value={number}
            onChange={(event) => setNumber(event.target.value)}
            data-testid={`fair-manual-number-${review.id}`}
          />
          <select
            className="field h-9 text-xs"
            value={language}
            onChange={(event) => setLanguage(event.target.value as LanguageCode)}
            aria-label="Catalogue language"
          >
            {SEARCHABLE_LANGUAGES.map((item) => (
              <option key={item.code} value={item.code}>
                {item.label}
              </option>
            ))}
          </select>
          <button type="button" className="btn-secondary h-9 px-3 text-xs" onClick={() => void runSearch()} disabled={searching}>
            {searching ? <Loader2 size={14} className="animate-spin" /> : <Search size={14} />}
            Search
          </button>
        </div>
        {searchError && <p className="mt-1.5 text-xs text-rose-300">{searchError}</p>}
        {results.length > 0 && (
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            {results.slice(0, 6).map((result) => (
              <button
                key={result.key}
                type="button"
                className="flex items-center gap-2 rounded-lg border border-ink-700 bg-ink-900/60 p-2 text-left hover:border-accent-500/50"
                onClick={() => onConfirm(review, result)}
                data-testid={`fair-manual-result-${review.id}-${result.id}`}
              >
                <div className="w-10 shrink-0">
                  <CardImage imageBase={result.imageBase} alt={result.name} size="low" />
                </div>
                <span className="min-w-0">
                  <span className="block truncate text-xs font-semibold text-white">{result.name}</span>
                  <span className="block truncate text-[10px] text-ink-400">{candidateLine(result)}</span>
                </span>
              </button>
            ))}
          </div>
        )}
      </details>
    </article>
  );
}

function PriceSection({ entry }: { entry: FairScanEntry }) {
  const guide = entry.guideQuote;
  const listingReady = entry.listingStatus === 'ready' && entry.listing != null;
  const value = fairEntryValueEur(entry);
  const statusMessage =
    entry.listingStatus === 'not-configured'
      ? 'Actual listings provider is not configured. Showing the Cardmarket Price Guide fallback. It is not a Lowest Listing.'
      : entry.listingStatus === 'no-listings'
        ? entry.listingsNote ?? 'No matching listing found.'
        : entry.listingStatus === 'unavailable' || entry.listingStatus === 'error'
          ? entry.listingsNote ?? 'Actual listings could not be loaded. Showing the Price Guide fallback.'
          : null;

  return (
    <div className="rounded-xl border border-ink-700/80 bg-ink-950/50 p-3" data-testid="fair-price-section">
      <div className="flex items-start justify-between gap-2">
        <div>
          {listingReady && entry.listing ? (
            <>
              <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-accent-300">Lowest Listing</p>
              <p className="num mt-0.5 text-2xl font-extrabold text-white" data-testid="fair-lowest-listing">
                {formatEur(entry.listing.priceEur)}
              </p>
              <p className="mt-1 text-[11px] text-ink-300">
                {languageLabel(entry.listing.language)} · {entry.listing.finish === 'reverse' ? 'Reverse Holo' : entry.listing.finish === 'holo' ? 'Holo' : 'Normal'} ·{' '}
                {CONDITION_BY_CODE[entry.listing.condition]?.label ?? entry.listing.condition}
                {entry.listing.sellerName ? ` · ${entry.listing.sellerName}` : ''}
                {entry.listing.quantity != null ? ` · Qty ${entry.listing.quantity}` : ''}
              </p>
              <p className="mt-1 text-[10px] text-ink-500">
                Source: approved Cardmarket listings provider · checked {formatPriceTime(entry.listingsCheckedAt)}
                {entry.listing.listingUrl && (
                  <>
                    {' · '}
                    <a
                      href={entry.listing.listingUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-0.5 text-accent-300 underline"
                    >
                      Open listing <ExternalLink size={10} />
                    </a>
                  </>
                )}
              </p>
            </>
          ) : (
            <>
              <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-amber-300">Reference value</p>
              <p className="num mt-0.5 text-xl font-extrabold text-white" data-testid="fair-reference-value">
                {value != null ? formatEur(value) : entry.priceStatus === 'pending' ? 'Loading…' : 'No price'}
              </p>
              <p className="mt-0.5 text-[10px] text-ink-400">Price Guide fallback · not Lowest Listing</p>
            </>
          )}
        </div>
        {entry.listingStatus === 'pending' && (
          <span className="chip border-ink-700 bg-ink-900 text-ink-300">
            <Loader2 size={12} className="animate-spin" />
            Loading price
          </span>
        )}
      </div>

      {entry.listingStatus === 'pending' && (
        <p className="mt-2 flex items-center gap-1.5 text-[11px] text-ink-300" data-testid="fair-price-status">
          <Loader2 size={12} className="animate-spin" />
          Loading actual listings and Price Guide…
        </p>
      )}
      {statusMessage && (
        <p className="mt-2 text-[11px] leading-relaxed text-amber-200" data-testid="fair-price-status">
          {statusMessage}
        </p>
      )}

      <div className="mt-2.5 grid grid-cols-2 gap-2 border-t border-ink-800 pt-2 text-[11px]">
        <div>
          <p className="text-ink-500">Price Trend</p>
          <p className="num font-semibold text-ink-100" data-testid="fair-guide-trend">
            {guide?.trendEur != null ? formatEur(guide.trendEur) : '—'}
          </p>
        </div>
        <div>
          <p className="text-ink-500">Price Guide Low</p>
          <p className="num font-semibold text-ink-100" data-testid="fair-guide-low">
            {guide?.lowEur != null ? formatEur(guide.lowEur) : '—'}
          </p>
        </div>
      </div>
      {(guide || listingReady) && (
        <p className="mt-2 text-[10px] leading-relaxed text-ink-500" data-testid="fair-price-source">
          {listingReady
            ? 'Lowest Listing applies the exact language, finish and condition filters before sorting by price.'
            : guide
              ? `${guide.label} · ${guide.priceColumn === 'holo' ? 'Holo column' : guide.priceColumn === 'regular' ? 'Regular column' : 'No price column'} · ${guide.source} · updated ${formatPriceTime(guide.updatedAt)}. The free guide does not separate language or condition.`
              : ''}
        </p>
      )}
    </div>
  );
}

function CurrentCardPanel({
  entry,
  busyLanguage,
  onCondition,
  onVariant,
  onLanguage,
  onCorrect,
  onRetryPrice,
  onRemove,
}: {
  entry: FairScanEntry;
  busyLanguage: boolean;
  onCondition: (condition: ConditionCode) => void;
  onVariant: (variantId: string) => void;
  onLanguage: (language: LanguageCode) => void;
  onCorrect: (candidate: IdentifiedCard) => void;
  onRetryPrice: () => void;
  onRemove: () => void;
}) {
  const [showCorrection, setShowCorrection] = useState(false);
  const [query, setQuery] = useState('');
  const [number, setNumber] = useState('');
  const [language, setLanguage] = useState<LanguageCode>(entry.card.language);
  const [results, setResults] = useState<IdentifiedCard[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const card = entry.card;

  const runSearch = async () => {
    if (!query.trim() && !number.trim()) {
      setSearchError('Type a card name, a collector number, or both.');
      return;
    }
    setSearching(true);
    setSearchError(null);
    try {
      const found = await searchCatalogueManual(query, number, language);
      setResults(found);
      if (found.length === 0) setSearchError('No catalogue card matched that name and number.');
    } catch (error) {
      setSearchError(error instanceof Error ? error.message : 'The catalogue search failed.');
    } finally {
      setSearching(false);
    }
  };

  return (
    <section className="panel mt-3 p-3.5 sm:p-4" data-testid="fair-current-card" data-entry-id={entry.id}>
      <div className="flex flex-wrap items-start gap-3">
        <div className="w-20 shrink-0 sm:w-24">
          <CardImage imageBase={card.imageBase} alt={`${card.name} catalogue artwork`} size="high" eager />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="eyebrow text-accent-300">Identified card</p>
            {entry.uncertain ? (
              <span className="chip border-amber-400/50 bg-amber-400/10 text-amber-200" data-testid="fair-uncertain-badge">
                <AlertTriangle size={12} />
                Uncertain · check the collector number
              </span>
            ) : (
              <span className="chip border-ink-700 bg-ink-900 text-ink-300">
                <CheckCircle2 size={12} />
                {entry.priceStatus === 'pending' ? 'Loading price' : 'Identified'}
              </span>
            )}
          </div>
          <h2 className="mt-1 text-lg font-extrabold leading-tight text-white sm:text-xl" data-testid="fair-current-name">
            {card.name}
          </h2>
          <p className="mt-0.5 text-xs text-ink-300" data-testid="fair-current-meta">
            {card.setName} · {cardNumberLabel(card.localId, card.setOfficial, card.setTotal)} ·{' '}
            {card.rarityLabel ?? card.rarity ?? 'Rarity not listed'}
          </p>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-ink-400">
            <label className="inline-flex items-center gap-1">
              Language
              <select
                className="field h-8 w-auto py-1 text-xs"
                value={card.language}
                onChange={(event) => onLanguage(event.target.value as LanguageCode)}
                disabled={busyLanguage}
                data-testid="fair-language-select"
              >
                {SEARCHABLE_LANGUAGES.map((item) => (
                  <option key={item.code} value={item.code}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
            {busyLanguage && <Loader2 size={13} className="animate-spin" />}
            <span>·</span>
            <span>{variantLabel(entry.variant)}</span>
          </div>
        </div>
      </div>

      <div className="mt-3 grid gap-3 lg:grid-cols-[1fr_1.1fr]">
        <div>
          <p className="label">Condition · this card only</p>
          <div className="grid grid-cols-3 gap-1.5" role="group" aria-label="Card condition">
            {CONDITIONS.map((option) => {
              const active = entry.condition === option.code;
              return (
                <button
                  key={option.code}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onCondition(option.code)}
                  className={`min-h-[42px] rounded-lg border px-1 py-1.5 text-center text-xs ${
                    active ? 'border-accent-400 bg-accent-400 text-ink-950' : 'border-ink-600 bg-ink-900/60 text-ink-100'
                  }`}
                  data-testid={`fair-condition-${option.code}`}
                >
                  <span className="block font-extrabold">{option.code}</span>
                  <span className="block text-[9px] leading-tight opacity-80">{option.label}</span>
                </button>
              );
            })}
          </div>

          <p className="label mt-3">Finish · this card only</p>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Card finish">
            {card.variants.map((variant) => {
              const active = entry.variant.id === variant.id;
              const finishName =
                variant.finish === 'normal' ? 'Normal' : variant.finish === 'holo' ? 'Holo' : variant.finish === 'reverse' ? 'Reverse Holo' : variantLabel(variant);
              const sameFinishCount = card.variants.filter((option) => option.finish === variant.finish).length;
              const label = sameFinishCount > 1 ? variantLabel(variant) : finishName;
              return (
                <button
                  key={variant.id}
                  type="button"
                  aria-pressed={active}
                  title={variantLabel(variant)}
                  onClick={() => onVariant(variant.id)}
                  className={`min-h-[38px] rounded-lg border px-2.5 text-xs font-semibold ${
                    active ? 'border-accent-400 bg-accent-400 text-ink-950' : 'border-ink-600 bg-ink-900/60 text-ink-100'
                  }`}
                  data-testid={`fair-finish-${variant.id}`}
                  data-finish={variant.finish}
                >
                  {label}
                </button>
              );
            })}
          </div>
          <p className="mt-2 text-[10px] leading-relaxed text-ink-500">
            Condition and finish are stored for this card only. With only Price Guide data, the guide value does not change.
            Actual listings reload for the new filters when a listings provider is configured.
          </p>
        </div>

        <div>
          <PriceSection entry={entry} />
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="btn-secondary h-9 px-3 text-xs"
              onClick={() => setShowCorrection((value) => !value)}
              data-testid="fair-correct-toggle"
            >
              <Search size={14} />
              Wrong card or language?
            </button>
            {entry.listingStatus !== 'ready' && entry.listingStatus !== 'pending' && (
              <button type="button" className="btn-secondary h-9 px-3 text-xs" onClick={onRetryPrice} data-testid="fair-retry-price">
                <RefreshCw size={14} />
                Retry price
              </button>
            )}
            <button
              type="button"
              className="btn-secondary h-9 border-rose-400/40 px-3 text-xs text-rose-200 hover:border-rose-300"
              onClick={onRemove}
              data-testid="fair-remove-entry"
            >
              <Trash2 size={14} />
              Remove card
            </button>
          </div>
        </div>
      </div>

      {showCorrection && (
        <div className="mt-3 rounded-xl border border-ink-700 bg-ink-950/60 p-3" data-testid="fair-correct-panel">
          <p className="text-xs font-semibold text-white">Correct this card</p>
          <p className="mt-0.5 text-[11px] text-ink-400">Select the exact printing and language. Only this card changes.</p>
          <div className="mt-2 grid gap-2 sm:grid-cols-[1fr_6rem_8rem_auto]">
            <input
              className="field h-9 text-xs"
              placeholder="Card name"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              data-testid="fair-correct-query"
            />
            <input
              className="field h-9 text-xs"
              placeholder="Number"
              value={number}
              onChange={(event) => setNumber(event.target.value)}
              data-testid="fair-correct-number"
            />
            <select
              className="field h-9 text-xs"
              value={language}
              onChange={(event) => setLanguage(event.target.value as LanguageCode)}
              aria-label="Correction catalogue language"
              data-testid="fair-correct-language"
            >
              {SEARCHABLE_LANGUAGES.map((item) => (
                <option key={item.code} value={item.code}>
                  {item.label}
                </option>
              ))}
            </select>
            <button type="button" className="btn-secondary h-9 px-3 text-xs" onClick={() => void runSearch()} disabled={searching}>
              {searching ? <Loader2 size={14} className="animate-spin" /> : <Search size={14} />}
              Search
            </button>
          </div>
          {searchError && <p className="mt-1.5 text-xs text-rose-300">{searchError}</p>}
          {results.length > 0 && (
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              {results.slice(0, 6).map((result) => (
                <button
                  key={result.key}
                  type="button"
                  className="flex items-center gap-2 rounded-lg border border-ink-700 bg-ink-900/60 p-2 text-left hover:border-accent-500/50"
                  onClick={() => {
                    onCorrect(result);
                    setShowCorrection(false);
                    setResults([]);
                  }}
                  data-testid={`fair-correct-result-${result.id}`}
                >
                  <div className="w-10 shrink-0">
                    <CardImage imageBase={result.imageBase} alt={result.name} size="low" />
                  </div>
                  <span className="min-w-0">
                    <span className="block truncate text-xs font-semibold text-white">{result.name}</span>
                    <span className="block truncate text-[10px] text-ink-400">{candidateLine(result)}</span>
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

export default function FairScanPage({ onOpenBulkScan, onOpenOnePhoto, autoStartCamera = true }: FairScanPageProps) {
    const initialRef = useRef<{ session: FairScanSession; recovered: boolean } | null>(null);
  if (!initialRef.current) {
    const saved = loadFairSession();
    const prefs = loadPreferences();
    initialRef.current = saved
      ? { session: saved, recovered: true }
      : {
          session: makeFairSession(prefs.condition ?? FAIR_DEFAULT_CONDITION, prefs.percentageInput ?? FAIR_DEFAULT_PERCENT),
          recovered: false,
        };
  }

  const initial = initialRef.current!;
  const initialSession = initial.session;
  const [session, setSession] = useState<FairScanSession>(initialSession);
  const sessionRef = useRef(session);
  const [currentEntryId, setCurrentEntryId] = useState<string | null>(
    initialSession.entries[initialSession.entries.length - 1]?.id ?? null
  );
  const autoStartedRef = useRef(false);
  const [cameraMode, setCameraMode] = useState<CameraMode>('idle');
  const [cameraReady, setCameraReady] = useState(false);
  const [paused, setPaused] = useState(true);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraNotice, setCameraNotice] = useState<string | null>(null);
  const [videoNeedsTap, setVideoNeedsTap] = useState(false);
  const [trackMuted, setTrackMuted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [uploadBusy, setUploadBusy] = useState(false);
  const [busyLanguage, setBusyLanguage] = useState(false);
  const [partialNotice, setPartialNotice] = useState(false);
  const [bulkNotice, setBulkNotice] = useState<string | null>(
    initial.session.bulkSessionId && initial.session.finishedAt
      ? 'Saved to Bulk Scan. Open Bulk Scan to export or edit prices.'
      : null
  );
  const [percentDraft, setPercentDraft] = useState(session.percentageInput);
  const [loopNonce, setLoopNonce] = useState(0);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [diagView, setDiagView] = useState<ScannerDiagnosticsView | null>(null);
  const [clearedReviews, setClearedReviews] = useState<FairReviewItem[] | null>(null);
  const [status, setStatus] = useState<ScanStatus>(() =>
    initial.recovered
      ? {
          kind: initial.session.finishedAt ? 'finished' : 'paused',
          message: initial.session.finishedAt
            ? 'Saved session restored. Review the summary or start a new session.'
            : 'Recovered your scanning session from this browser.',
        }
      : { kind: 'idle', message: 'Starting camera. Hold one card in the frame.' }
  );

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const uploadRef = useRef<HTMLInputElement | null>(null);
  const mountedRef = useRef(true);
  const scanGenerationRef = useRef(0);
  const pausedRef = useRef(paused);
  const duplicateRef = useRef<FairDuplicateState>(emptyFairDuplicateState());
  // Signature of the last frame sent to OCR. An unchanged view is skipped so
  // the same card is not read again and again while it stays in the frame.
  const lastFrameSignatureRef = useRef<Uint8Array | null>(null);
  const frameIdRef = useRef(0);
  const diagRef = useRef({
    lastScanMs: null as number | null,
    lastScanAt: null as string | null,
    lastScanOutcome: null as string | null,
    lastScanSource: null as string | null,
    lastScanId: null as string | null,
    lastFrameId: null as number | null,
    lastDuplicateSkipAt: null as string | null,
    lastDuplicateSkipName: null as string | null,
    frameSkipCount: 0,
    lastFrameSkipAt: null as string | null,
    lastStaleDiscardAt: null as string | null,
    lastScanError: null as string | null,
  });
  const priceTokenRef = useRef<Map<string, number>>(new Map());
  pausedRef.current = paused;

  const commit = useCallback((next: FairScanSession) => {
    sessionRef.current = next;
    setSession(next);
  }, []);

  // Save every change locally so a refresh or accidental tab close recovers the session.
  useEffect(() => {
    const result = saveFairSession(session);
    if (result === 'compact') setPartialNotice(true);
  }, [session]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      scanGenerationRef.current += 1;
      lastFrameSignatureRef.current = null;
      streamRef.current = null;
      // Leaving the scanner must release the camera and its hardware indicator.
      stopCameraStream();
    };
  }, []);

  useEffect(
    () =>
      subscribeCamera(() => {
        if (!mountedRef.current) return;
        scanGenerationRef.current += 1;
        lastFrameSignatureRef.current = null;
        streamRef.current = null;
        stopCameraStream();
        setCameraReady(false);
        setVideoNeedsTap(false);
        setTrackMuted(false);
        setCameraMode('error');
        setPaused(true);
        setCameraError('The camera stopped. Check camera permission or close other camera apps, then start it again.');
        setStatus({ kind: 'error', message: 'Camera stopped. Start it again to continue scanning.' });
      }),
    []
  );

  // Local diagnostics view. It polls local state only while it is open.
  useEffect(() => {
    if (!showDiagnostics) {
      setDiagView(null);
      return;
    }
    const update = () => {
      const video = videoRef.current;
      const track = streamRef.current?.getVideoTracks()[0];
      const settings = (track?.getSettings?.() ?? {}) as Record<string, unknown>;
      setDiagView({
        cameraMode,
        cameraReady,
        paused,
        cameraError,
        cameraNotice,
        videoWidth: video?.videoWidth ?? 0,
        videoHeight: video?.videoHeight ?? 0,
        trackState: track?.readyState ?? 'no track',
        trackMuted: track?.muted ?? false,
        facingMode: typeof settings.facingMode === 'string' ? settings.facingMode : 'unknown',
        trackLabel: track?.label || '',
        stageKind: status.kind,
        stageMessage: status.message,
        stageDetail: status.detail ?? '',
        ...diagRef.current,
        lastScanError: diagRef.current.lastScanError,
        sessionCards: session.entries.length,
        sessionReviews: pendingFairReviews(session).length,
      });
    };
    update();
    const timer = window.setInterval(update, 500);
    return () => window.clearInterval(timer);
  }, [showDiagnostics, cameraMode, cameraReady, paused, cameraError, cameraNotice, status, session]);

  const syncFinishedBulk = useCallback(async () => {
    const current = sessionRef.current;
    if (!current.finishedAt || !current.bulkSessionId) return;
    try {
      const sessions = await listBulkSessions();
      const existing = sessions.find((item) => item.id === current.bulkSessionId) ?? null;
      if (!existing) return;
      await putBulkSession(syncFairBulkSession(existing, current));
    } catch {
      // The session stays safe locally even if the Bulk Scan update fails.
    }
  }, []);

  const enqueuePrice = useCallback(
    (entry: FairScanEntry, card: IdentifiedCard, scanId: string) => {
      const token = (priceTokenRef.current.get(entry.id) ?? 0) + 1;
      priceTokenRef.current.set(entry.id, token);
      void (async () => {
        let enriched = card;
        try {
          enriched = await withTimeout(enrichCardWithCardmarket(card), ENRICH_TIMEOUT_MS, 'Cardmarket enrichment');
        } catch {
          // A failed guide lookup must not block actual listings or the camera.
        }
        if (!mountedRef.current) return;
        const before = sessionRef.current.entries.find((item) => item.id === entry.id);
        if (!before || before.scanId !== scanId) return;
        const variant: VariantOption =
          enriched.variants.find((option) => option.id === before.variant.id) ??
          enriched.variants.find((option) => option.finish === before.variant.finish) ??
          before.variant;
        let resolved: ResolvedCardPrice | null = null;
        try {
          resolved = await resolveCardPrice(enriched, variant, before.condition, { timeoutMs: LISTINGS_TIMEOUT_MS });
        } catch (priceError) {
          resolved = {
            guide: null,
            reference: null,
            listings: {
              status: priceError instanceof Error && priceError.name === 'TimeoutError' ? 'error' : 'unavailable',
              provider: 'Cardmarket listings provider',
              listings: [],
              lowest: null,
              reason:
                priceError instanceof Error && priceError.name === 'TimeoutError'
                  ? 'The listings request timed out. Showing the Price Guide fallback.'
                  : 'The listings provider could not be reached.',
              checkedAt: new Date().toISOString(),
            },
          };
        }
        if (!mountedRef.current || priceTokenRef.current.get(entry.id) !== token) return;
        const current = sessionRef.current;
        const next = applyFairPrice(current, entry.id, scanId, enriched, resolved);
        if (next !== current) {
          commit(next);
          if (next.finishedAt) void syncFinishedBulk();
        }
      })();
    },
    [commit, syncFinishedBulk]
  );

  // Resume prices for saved cards whose actual listing query was still pending.
  useEffect(() => {
    for (const entry of sessionRef.current.entries) {
      if (entry.listingStatus === 'pending') enqueuePrice(entry, entry.card, entry.scanId);
    }
  }, [enqueuePrice]);

  const processFrame = useCallback(
    async (
      photo: PhotoInput,
      scanId: string,
      generation: number,
      sourceCanvas?: HTMLCanvasElement,
      source: FairScanSource = 'camera',
      scanSignature?: Uint8Array,
      frameId?: number
    ) => {
      const scanStartedAt = performance.now();
      const recordScan = (outcome: string) => {
        diagRef.current.lastScanMs = Math.round(performance.now() - scanStartedAt);
        diagRef.current.lastScanAt = new Date().toISOString();
        diagRef.current.lastScanOutcome = outcome;
        diagRef.current.lastScanSource = source;
        diagRef.current.lastScanId = scanId;
        diagRef.current.lastFrameId = frameId ?? null;
      };
      setStatus({ kind: 'identifying', message: 'Detecting card and identifying…' });
      let run: MultiScanResult;
      try {
        run = await withTimeout(
          analyzeSinglePhoto(photo, {
            maxCards: 1,
            skipCardmarket: true,
            sourceCanvas,
            overlay: false,
          }),
          ANALYSIS_TIMEOUT_MS,
          'Card analysis'
        );
      } catch (analysisError) {
        const timedOut = analysisError instanceof Error && analysisError.name === 'TimeoutError';
        diagRef.current.lastScanError = analysisError instanceof Error ? analysisError.message : String(analysisError);
        recordScan(timedOut ? 'timed out' : 'error');
        // Let the same view be tried again instead of skipping it as unchanged.
        lastFrameSignatureRef.current = null;
        if (mountedRef.current && scanGenerationRef.current === generation) {
          setStatus({
            kind: 'error',
            message: timedOut
              ? 'Scan timed out. Hold the card steady and keep it inside the frame.'
              : 'The photo could not be analyzed. Try again or show the card closer.',
          });
          setError(!timedOut && analysisError instanceof Error ? analysisError.message : null);
        }
        return;
      }
      if (!mountedRef.current || scanGenerationRef.current !== generation) return;

      // Stale-frame guard: a result belongs only to the captured frame. If the
      // live camera view has changed a lot while OCR was running, a new card
      // (or an empty view) is in front of the camera now. Discard this result
      // instead of adding the old card after the new one arrived.
      if (source === 'camera' && scanSignature) {
        const video = videoRef.current;
        if (video && video.videoWidth > 0) {
          try {
            const liveSignature = frameSignature(video);
            if (isStaleCameraResult(scanSignature, liveSignature)) {
              lastFrameSignatureRef.current = null;
              diagRef.current.lastStaleDiscardAt = new Date().toISOString();
              recordScan('stale frame discarded');
              setStatus({ kind: 'detecting', message: 'Detecting card. Hold the new card inside the frame.' });
              return;
            }
          } catch {
            // If the live frame cannot be checked, keep the captured-frame flow.
          }
        }
      }

      const card = run.cards[0];
      if (card?.ocrError) diagRef.current.lastScanError = card.ocrError;
      const noUsableCard =
        !card || (card.detectionSource === 'fallback' && card.candidates.length === 0 && card.status !== 'verified');
      if (noUsableCard) {
        if (source === 'camera') duplicateRef.current = observeFairFrame(duplicateRef.current, null);
        recordScan('no card found');
        setStatus({ kind: 'detecting', message: 'Detecting card. Hold one card inside the frame.' });
        return;
      }

      const now = performance.now();
      const current = sessionRef.current;

      if (card.status === 'verified' || card.status === 'uncertain') {
        const uncertainAuto = card.status === 'uncertain';
        const chosen =
          card.candidates.find((candidate) => candidate.key === card.selectedKey) ?? card.candidates[0] ?? null;
        if (chosen) {
          const key = chosen.key;
          const decision = decideFairCardAddition(source, duplicateRef.current, key, now);
          duplicateRef.current = decision.state;
          if (decision.blocked) {
            diagRef.current.lastDuplicateSkipAt = new Date().toISOString();
            diagRef.current.lastDuplicateSkipName = chosen.name;
            recordScan('duplicate skipped (camera)');
            setStatus({
              kind: 'duplicate',
              message: `${chosen.name} is still in view. Remove it to scan the next card.`,
            });
            return;
          }
          let entry: FairScanEntry;
          try {
            entry = buildFairEntry({
              card: chosen,
              scanId,
              imageDataUrl: card.cropDataUrl,
              finishHint: card.finishHint?.finish ?? null,
              condition: current.condition,
              uncertain: uncertainAuto,
            });
          } catch (entryError) {
            setStatus({ kind: 'error', message: entryError instanceof Error ? entryError.message : 'This card could not be added.' });
            return;
          }
          const next = { ...current, entries: [...current.entries, entry], updatedAt: new Date().toISOString() };
          commit(next);
          setCurrentEntryId(entry.id);
          setBulkNotice(null);
          setError(null);
          setStatus({
            kind: uncertainAuto ? 'review' : 'identified',
            message: uncertainAuto ? `Added ${chosen.name} · check this card` : `Identified ${chosen.name}`,
            detail: uncertainAuto
              ? `${candidateLine(chosen)}. Added automatically with a visible Uncertainty marker because the printed collector number was not fully confirmed. Price loads in the background. Scanning continues.`
              : `${candidateLine(chosen)}. Price loads in the background. Scanning continues.`,
          });
          recordScan(`${uncertainAuto ? 'uncertain' : 'verified'} ${chosen.name} (${source})`);
          enqueuePrice(entry, chosen, scanId);
          return;
        }
      }

      // Not verified automatically: never discard it. Save it to the review queue and keep scanning.
      const top = card.candidates[0] ?? null;
      const reviewKey = top ? `review:${top.key}` : 'review:unknown';
      const reviewDecision = decideFairCardAddition(source, duplicateRef.current, reviewKey, now);
      duplicateRef.current = reviewDecision.state;
      if (reviewDecision.blocked) {
        diagRef.current.lastDuplicateSkipAt = new Date().toISOString();
        diagRef.current.lastDuplicateSkipName = top?.name ?? 'card not identified';
        recordScan('duplicate review skipped (camera)');
        setStatus({
          kind: 'duplicate',
          message: `${top?.name ?? 'This card'} is still waiting in Needs review. Remove it to scan the next card.`,
        });
        return;
      }
      const { session: next } = queueFairReview(current, {
        scanId,
        imageDataUrl: card.cropDataUrl,
        candidates: card.candidates,
        reason: reviewReason(card),
      });
      commit(next);
      setBulkNotice(null);
      setStatus({
        kind: 'review',
        message: `Needs review: ${top ? top.name : 'card not identified'}`,
        detail: `${top ? `${candidateLine(top)}. ` : ''}Saved to Needs review. Scanning continues.`,
      });
      recordScan(`needs review ${top?.name ?? 'unknown'} (${source})`);
    },
    [commit, enqueuePrice]
  );

  const startCamera = useCallback(async () => {
    setError(null);
    setCameraError(null);
    setCameraNotice(null);
    setVideoNeedsTap(false);
    setTrackMuted(false);
    const supportError = cameraSupportError();
    if (supportError) {
      setCameraMode('idle');
      setCameraError(supportError);
      setStatus({ kind: 'error', message: 'Camera not available. Upload a photo instead.' });
      return;
    }
    setCameraMode('starting');
    setCameraReady(false);
    lastFrameSignatureRef.current = null;
    warmOcr();
    warmVisualCatalogue(['en', 'ja']);
    // Start the number OCR engine in its worker while the user frames a card.
    void getPaddleOcr().catch(() => {
      // The first scan retries and reports a clear error if loading fails.
    });
    try {
      const live = getLiveCameraStream();
      const stream = live ?? (await openCameraStream());
      if (!mountedRef.current) return;
      streamRef.current = stream;
      setCameraNotice(cameraSelectionNotice(stream));
      setCameraMode('camera');
      if (sessionRef.current.finishedAt) {
        const next = { ...sessionRef.current, finishedAt: null, paused: false };
        commit(next);
      }
      setPaused(false);
      duplicateRef.current = emptyFairDuplicateState();
      setStatus({ kind: 'detecting', message: 'Detecting card. Hold one card inside the frame.' });
    } catch (cameraStartError) {
      if (!mountedRef.current) return;
      stopCameraStream();
      streamRef.current = null;
      setCameraNotice(null);
      setVideoNeedsTap(false);
      setTrackMuted(false);
      setCameraMode('error');
      setPaused(true);
      setCameraError(cameraErrorMessage(cameraStartError));
      setStatus({ kind: 'error', message: 'Camera not available. Upload a photo or start the camera again.' });
    }
  }, [commit]);

  // Mobile browsers suspend, mute or stop camera tracks when the tab goes to
  // the background. Cancel any in-flight scan while hidden. On return, reuse
  // a healthy stream; if the track is dead or muted, open a fresh stream or
  // show a clear recovery state instead of a frozen preview.
  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) {
        scanGenerationRef.current += 1;
        lastFrameSignatureRef.current = null;
        return;
      }
      lastFrameSignatureRef.current = null;
      if (cameraMode === 'error' && (cameraError ?? '').startsWith('The camera stopped')) {
        void startCamera();
        return;
      }
      if (cameraMode !== 'camera' || pausedRef.current) return;
      const stream = streamRef.current ?? getLiveCameraStream();
      const track = stream?.getVideoTracks()[0];
      const usable = Boolean(stream && track && track.readyState === 'live' && !track.muted);
      if (!usable) {
        streamRef.current = null;
        setCameraReady(false);
        setVideoNeedsTap(false);
        setTrackMuted(false);
        void startCamera();
        return;
      }
      setTrackMuted(false);
      const video = videoRef.current;
      if (video) {
        if (video.srcObject !== stream) video.srcObject = stream;
        const playResult = video.play();
        if (playResult) playResult.catch(() => setVideoNeedsTap(true));
      }
      setStatus({ kind: 'detecting', message: 'Detecting card. Hold one card inside the frame.' });
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pageshow', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pageshow', onVisibility);
    };
  }, [cameraMode, cameraError, startCamera]);

  useEffect(() => {
    if (!autoStartCamera || autoStartedRef.current) return;
    autoStartedRef.current = true;
    if (!sessionRef.current.finishedAt) void startCamera();
  }, [autoStartCamera, startCamera]);

  // Attach the live stream to the video element when camera mode turns on.
  useEffect(() => {
    if (cameraMode !== 'camera') return;
    const video = videoRef.current;
    const stream = streamRef.current ?? getLiveCameraStream();
    if (!video || !stream) return;
    video.muted = true;
    video.playsInline = true;
    video.autoplay = true;
    video.setAttribute('playsinline', '');
    video.setAttribute('webkit-playsinline', '');
    video.setAttribute('autoplay', '');
    video.srcObject = stream;
    const markReady = () => {
      if (video.videoWidth > 0 && video.videoHeight > 0 && mountedRef.current) {
        setCameraReady(true);
        setVideoNeedsTap(false);
      }
    };
    video.addEventListener('loadedmetadata', markReady);
    video.addEventListener('loadeddata', markReady);
    video.addEventListener('playing', markReady);
    video.addEventListener('resize', markReady);
    markReady();
    const playResult = video.play();
    if (playResult) {
      playResult.catch(() => {
        // Safari can block autoplay outside a tap. Show a clear tap target
        // instead of silently showing a frozen preview.
        if (mountedRef.current && video.srcObject === stream) setVideoNeedsTap(true);
      });
    }
    const track = stream.getVideoTracks()[0];
    const onMute = () => {
      if (!mountedRef.current) return;
      setTrackMuted(true);
      setStatus({
        kind: 'detecting',
        message: 'Camera interrupted. Waiting for the camera to resume.',
        detail: 'The camera stays open. Return to this app, or tap Start camera if it does not resume.',
      });
    };
    const onUnmute = () => {
      if (!mountedRef.current) return;
      setTrackMuted(false);
      setVideoNeedsTap(false);
      const retry = video.play();
      if (retry) retry.catch(() => setVideoNeedsTap(true));
      setStatus({ kind: 'detecting', message: 'Detecting card. Hold one card inside the frame.' });
    };
    track?.addEventListener('mute', onMute);
    track?.addEventListener('unmute', onUnmute);
    return () => {
      video.removeEventListener('loadedmetadata', markReady);
      video.removeEventListener('loadeddata', markReady);
      video.removeEventListener('playing', markReady);
      video.removeEventListener('resize', markReady);
      track?.removeEventListener('mute', onMute);
      track?.removeEventListener('unmute', onUnmute);
    };
  }, [cameraMode]);

  // Continuous capture loop. The camera stream stays active. Each capture has
  // its own scan id and generation; pause or finish invalidates in-flight results.
  useEffect(() => {
    if (cameraMode !== 'camera' || !cameraReady || paused || session.finishedAt) return;
    let cancelled = false;
    let timer = 0;
    const generation = scanGenerationRef.current;

    const tick = async () => {
      if (cancelled) return;
      const video = videoRef.current;
      const stream = streamRef.current ?? getLiveCameraStream();
      const track = stream?.getVideoTracks()[0];
      if (track && track.readyState !== 'live') {
        scanGenerationRef.current += 1;
        stopCameraStream();
        streamRef.current = null;
        setCameraReady(false);
        setVideoNeedsTap(false);
        setTrackMuted(false);
        setCameraMode('error');
        setPaused(true);
        setCameraError('The camera stopped. Check camera permission or close other camera apps, then start it again.');
        setStatus({ kind: 'error', message: 'Camera stopped. Start it again to continue scanning.' });
        return;
      }
      if (track?.muted) {
        setTrackMuted(true);
        timer = window.setTimeout(() => void tick(), 500);
        return;
      }
      if (!video || !video.videoWidth) {
        timer = window.setTimeout(() => void tick(), 250);
        return;
      }
      // Capture a short burst from the live stream and keep the sharpest,
      // well-exposed, glare-free frame. Bad frames are never sent to OCR.
      const frames: Array<{ canvas: HTMLCanvasElement; quality: FrameQuality }> = [];
      let chosenFrame: { canvas: HTMLCanvasElement; quality: FrameQuality } | null = null;
      for (let attempt = 0; attempt < 4; attempt++) {
        let frameCanvas: HTMLCanvasElement;
        let quality: FrameQuality;
        try {
          // Phones capture a smaller frame (1600 px) to cut canvas memory and
          // copy cost per camera frame; desktop keeps the 2400 px frame.
          frameCanvas = captureVideoCanvas(video, isMobileDevice() ? 1600 : 2400);
          quality = assessFrameQuality(frameCanvas);
        } catch {
          break;
        }
        frames.push({ canvas: frameCanvas, quality });
        const best = pickBestFrame(frames);
        if (quality.usable && quality.score >= 0.5) {
          chosenFrame = { canvas: frameCanvas, quality };
          break;
        }
        if (best && best.quality.usable && attempt >= 2) {
          chosenFrame = best;
          break;
        }
        await new Promise<void>((resolve) => window.setTimeout(resolve, 90));
        if (cancelled || scanGenerationRef.current !== generation) return;
      }
      if (!chosenFrame) {
        const best = pickBestFrame(frames);
        if (best && best.quality.usable) {
          chosenFrame = best;
        } else {
          const issue = best?.quality.issues[0] ?? 'No usable camera frame was captured.';
          setStatus({
            kind: 'detecting',
            message: 'Hold steady — trying another camera frame.',
            detail: `${issue} The camera stays active.`,
          });
          timer = window.setTimeout(() => void tick(), 180);
          return;
        }
      }
      // Skip OCR when this view is the same as the last processed frame.
      // The camera stays on; the loop checks again shortly for a new card.
      const signature = frameSignature(chosenFrame.canvas);
      const previous = lastFrameSignatureRef.current;
      if (previous && framesLookSame(previous, signature)) {
        diagRef.current.frameSkipCount += 1;
        diagRef.current.lastFrameSkipAt = new Date().toISOString();
        timer = window.setTimeout(() => void tick(), SAME_FRAME_RETRY_MS);
        return;
      }
      lastFrameSignatureRef.current = signature;
      const scanId = makeFairScanId();
      try {
        await processFrame(
          { dataUrl: '', width: chosenFrame.canvas.width, height: chosenFrame.canvas.height },
          scanId,
          generation,
          chosenFrame.canvas,
          'camera',
          signature,
          ++frameIdRef.current
        );
      } catch (scanError) {
        // An unexpected scan error must never stop the camera loop. Clear the
        // skipped-frame signature so the same card can be tried again.
        lastFrameSignatureRef.current = null;
        diagRef.current.lastScanError = scanError instanceof Error ? scanError.message : String(scanError);
        if (!cancelled && mountedRef.current && scanGenerationRef.current === generation) {
          setStatus({
            kind: 'error',
            message: 'The scan failed. The camera stays active and will try again.',
          });
        }
      }
      if (cancelled || scanGenerationRef.current !== generation) return;
      timer = window.setTimeout(() => void tick(), NEXT_FRAME_DELAY_MS);
    };

    timer = window.setTimeout(() => void tick(), 200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [cameraMode, cameraReady, paused, session.finishedAt, processFrame, loopNonce]);

  const handlePauseToggle = () => {
    scanGenerationRef.current += 1;
    const next = !paused;
    setPaused(next);
    pausedRef.current = next;
    duplicateRef.current = emptyFairDuplicateState();
    lastFrameSignatureRef.current = null;
    if (next) {
      setStatus({ kind: 'paused', message: 'Scanning paused. The camera stays on.' });
    } else {
      setStatus({ kind: 'detecting', message: 'Detecting card. Hold one card inside the frame.' });
    }
  };

  const handleUpload = async (file: File | null | undefined) => {
    if (!file) return;
    setUploadBusy(true);
    setError(null);
    try {
      const photo = await fileToPhoto(file);
      scanGenerationRef.current += 1;
      const generation = scanGenerationRef.current;
      lastFrameSignatureRef.current = null;
      await processFrame(photo, makeFairScanId(), generation, undefined, 'upload', undefined, ++frameIdRef.current);
      if (cameraMode === 'camera') setLoopNonce((value) => value + 1);
    } catch (uploadError) {
      setError(uploadError instanceof Error ? uploadError.message : 'The image could not be opened.');
    } finally {
      setUploadBusy(false);
    }
  };

  const handleDefaultCondition = (condition: ConditionCode) => {
    commit(updateFairSessionSettings(sessionRef.current, condition, sessionRef.current.percentageInput));
    savePreferences({ ...loadPreferences(), condition });
  };

  const handleEntryCondition = (entryId: string, condition: ConditionCode) => {
    const next = setFairEntryCondition(sessionRef.current, entryId, condition);
    const entry = next.entries.find((item) => item.id === entryId);
    if (!entry || next === sessionRef.current) return;
    commit(next);
    enqueuePrice(entry, entry.card, entry.scanId);
    void syncFinishedBulk();
  };

  const handleEntryVariant = (entryId: string, variantId: string) => {
    const next = setFairEntryVariant(sessionRef.current, entryId, variantId);
    const entry = next.entries.find((item) => item.id === entryId);
    if (!entry || next === sessionRef.current) return;
    commit(next);
    enqueuePrice(entry, entry.card, entry.scanId);
    void syncFinishedBulk();
  };

  const handleCorrectEntry = (entryId: string, candidate: IdentifiedCard) => {
    const corrected = correctFairEntryCard(sessionRef.current, entryId, candidate);
    if (!corrected.entry) return;
    commit(corrected.session);
    setCurrentEntryId(corrected.entry.id);
    setError(null);
    setStatus({
      kind: 'identified',
      message: `Corrected to ${candidate.name}`,
      detail: `${candidateLine(candidate)}. Price loads in the background.`,
    });
    enqueuePrice(corrected.entry, candidate, corrected.entry.scanId);
    void syncFinishedBulk();
  };

  const handleEntryLanguage = async (entryId: string, language: LanguageCode) => {
    const entry = sessionRef.current.entries.find((item) => item.id === entryId);
    if (!entry || entry.card.language === language) return;
    setBusyLanguage(true);
    setError(null);
    try {
      const results = await searchCatalogueManual('', entry.card.localId, language);
      const match =
        results.find((item) => item.id === entry.card.id) ??
        results.find((item) => item.localId === entry.card.localId && item.setId === entry.card.setId) ??
        results.find((item) => item.localId === entry.card.localId && item.setName === entry.card.setName) ??
        null;
      if (!match) {
        setError(`No ${languageLabel(language)} printing found for ${entry.card.name} #${entry.card.localId}. The card language was not changed.`);
        return;
      }
      handleCorrectEntry(entryId, match);
    } catch (languageError) {
      setError(languageError instanceof Error ? languageError.message : `The ${languageLabel(language)} catalogue could not be checked.`);
    } finally {
      setBusyLanguage(false);
    }
  };

  const handleConfirmReview = async (review: FairReviewItem, candidate: IdentifiedCard) => {
    setError(null);
    const confirmed = confirmFairReview(sessionRef.current, review.id, candidate);
    if (!confirmed.entry) return;
    const entry = confirmed.entry;
    commit(confirmed.session);
    setCurrentEntryId(entry.id);
    setStatus({
      kind: 'identified',
      message: `Confirmed ${candidate.name}`,
      detail: `${candidateLine(candidate)}. Added to this session. Price loads in the background.`,
    });
    if (sessionRef.current.finishedAt) {
      try {
        const sessions = await listBulkSessions();
        const existing = sessions.find((item) => item.id === sessionRef.current.bulkSessionId) ?? null;
        const updatedBulk = appendFairEntryToBulkSession(existing, sessionRef.current, entry);
        await putBulkSession(updatedBulk);
        commit({ ...sessionRef.current, bulkSessionId: updatedBulk.id });
      } catch (bulkError) {
        setError(bulkError instanceof Error ? bulkError.message : 'The Bulk Scan session could not be updated.');
      }
    }
    enqueuePrice(entry, candidate, entry.scanId);
  };

  const handleDeleteReview = (review: FairReviewItem) => {
    const next = deleteFairReview(sessionRef.current, review.id);
    if (next === sessionRef.current) return;
    commit(next);
    if (currentEntryId === review.id) setCurrentEntryId(null);
    setStatus({ kind: 'idle', message: 'Review card deleted.', detail: 'It was removed from Needs review. Other cards stay as they are.' });
    if (next.finishedAt) void syncFinishedBulk();
  };

  const handleClearReviews = () => {
    const { session: next, removed } = clearFairReviews(sessionRef.current);
    if (removed.length === 0) return;
    setClearedReviews(removed);
    commit(next);
    setStatus({
      kind: 'idle',
      message: `Cleared ${removed.length} ${removed.length === 1 ? 'card' : 'cards'} from Needs review.`,
      detail: 'Use Undo to put them back. Added cards were not changed.',
    });
    if (next.finishedAt) void syncFinishedBulk();
  };

  const handleUndoClearReviews = () => {
    if (!clearedReviews || clearedReviews.length === 0) return;
    const count = clearedReviews.length;
    const next = restoreFairReviews(sessionRef.current, clearedReviews);
    setClearedReviews(null);
    commit(next);
    setStatus({
      kind: 'idle',
      message: `Restored ${count} ${count === 1 ? 'card' : 'cards'} to Needs review.`,
      detail: 'The cleared cards are back in the list.',
    });
    if (next.finishedAt) void syncFinishedBulk();
  };

  const handleRemoveEntry = (entryId: string) => {
    const next = removeFairEntry(sessionRef.current, entryId);
    if (next === sessionRef.current) return;
    commit(next);
    if (currentEntryId === entryId) {
      setCurrentEntryId(next.entries[next.entries.length - 1]?.id ?? null);
    }
    setStatus({ kind: 'idle', message: 'Card removed from this session.', detail: 'History and Buying List were not changed.' });
    if (next.finishedAt) void syncFinishedBulk();
  };

  const handleFinish = async () => {
    scanGenerationRef.current += 1;
    setPaused(true);
    const { session: finished, bulkSession } = finishFairSession(sessionRef.current);
    commit(finished);
    setPercentDraft(finished.percentageInput);
    setStatus({
      kind: 'finished',
      message: `Session finished. ${finished.entries.length} ${finished.entries.length === 1 ? 'card' : 'cards'} in the summary.`,
      detail:
        pendingFairReviews(finished).length > 0
          ? `${pendingFairReviews(finished).length} ${pendingFairReviews(finished).length === 1 ? 'card needs' : 'cards need'} review. You can still review below.`
          : 'Review the purchase summary below.',
    });
    if (bulkSession) {
      try {
        await putBulkSession(bulkSession);
        commit({ ...finished, bulkSessionId: bulkSession.id });
        setBulkNotice('Saved to Bulk Scan. Open Bulk Scan to export or edit prices.');
      } catch (bulkError) {
        setError(bulkError instanceof Error ? bulkError.message : 'The Bulk Scan session could not be saved.');
      }
    }
  };

  const handleSummaryPercentage = (value: string) => {
    setPercentDraft(value);
    if (validPercent(value) == null) return;
    const next = setFairBuyingPercentage(sessionRef.current, value);
    if (next === sessionRef.current) return;
    commit(next);
    savePreferences({ ...loadPreferences(), percentageInput: value.trim() });
    void syncFinishedBulk();
  };

  const handleNewSession = () => {
    scanGenerationRef.current += 1;
    const prefs = loadPreferences();
    const next = makeFairSession(prefs.condition ?? FAIR_DEFAULT_CONDITION, prefs.percentageInput ?? FAIR_DEFAULT_PERCENT);
    clearFairSession();
    duplicateRef.current = emptyFairDuplicateState();
    lastFrameSignatureRef.current = null;
    commit(next);
    setCurrentEntryId(null);
    setPercentDraft(next.percentageInput);
    setBulkNotice(null);
    setError(null);
    setPartialNotice(false);
    setClearedReviews(null);
    if (cameraMode === 'camera') {
      setPaused(false);
      setLoopNonce((value) => value + 1);
      setStatus({ kind: 'detecting', message: 'New session. Hold one card inside the frame.' });
    } else {
      setPaused(true);
      setStatus({ kind: 'idle', message: 'New session ready. Start the camera or upload a photo.' });
    }
  };

  const reviews = pendingFairReviews(session);
  const resolvedReviews = session.reviews.filter((item) => item.status === 'resolved');
  const scanned = fairSessionScannedCount(session);
  const finished = session.finishedAt != null;
  const summary = useMemo(
    () => fairSessionSummary(session, percentDraft),
    [session, percentDraft]
  );
  const currentEntry = currentEntryId ? session.entries.find((entry) => entry.id === currentEntryId) ?? null : null;
  const statusTone =
    status.kind === 'identified'
      ? 'border-accent-500/40 bg-accent-500/10 text-accent-100'
      : status.kind === 'review' || status.kind === 'duplicate' || status.kind === 'detecting'
        ? 'border-amber-400/35 bg-amber-400/10 text-amber-100'
        : status.kind === 'error'
          ? 'border-rose-400/35 bg-rose-400/10 text-rose-100'
          : 'border-ink-700 bg-ink-900/70 text-ink-200';

  return (
    <div className="mx-auto max-w-7xl px-3 py-3 sm:px-6 sm:py-4" data-testid="fair-mode">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="eyebrow">Scanner</p>
          <h1 className="mt-0.5 text-xl font-bold tracking-tight text-white sm:text-2xl">Show a card. Remove it. Show the next.</h1>
          <p className="mt-0.5 text-xs text-ink-400">The camera stays on. Cards add automatically. Medium matches get a check marker. Low-confidence cards wait in Needs review.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {onOpenOnePhoto && (
            <button type="button" className="btn-secondary h-11 px-3 text-xs sm:h-10" onClick={onOpenOnePhoto} data-testid="fair-one-photo">
              <ImagePlus size={14} />
              One photo
            </button>
          )}
          <button
            type="button"
            className="btn-secondary h-11 px-3 text-xs sm:h-10"
            onClick={() => uploadRef.current?.click()}
            disabled={uploadBusy}
            data-testid="fair-upload"
          >
            {uploadBusy ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />}
            {uploadBusy ? 'Reading…' : 'Upload photo'}
          </button>
          <input
            ref={uploadRef}
            type="file"
            accept="image/*"
            className="hidden"
            data-testid="fair-upload-input"
            onChange={(event) => {
              const file = event.target.files?.[0];
              void handleUpload(file);
              event.target.value = '';
            }}
          />
          <button
            type="button"
            className="btn-secondary h-11 px-3 text-xs sm:h-10"
            onClick={() => setShowDiagnostics((value) => !value)}
            data-testid="fair-diagnostics-toggle"
            aria-expanded={showDiagnostics}
          >
            <Activity size={14} />
            {showDiagnostics ? 'Hide diagnostics' : 'Diagnostics'}
          </button>
        </div>
      </div>

      {showDiagnostics && diagView && (
        <ScannerDiagnostics view={diagView} onClose={() => setShowDiagnostics(false)} />
      )}

      <div className="grid gap-3 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)]">
        <div className="min-w-0">
          <section className="panel overflow-hidden p-2.5 sm:p-3" data-testid="fair-camera-panel">
            <div className="relative aspect-[3/4] max-h-[62vh] w-full overflow-hidden rounded-xl border border-ink-700 bg-black sm:aspect-[4/3] sm:max-h-[56vh]">
              {cameraMode === 'camera' ? (
                <video
                  ref={videoRef}
                  className="h-full w-full object-contain"
                  muted
                  playsInline
                  autoPlay
                  data-testid="fair-video"
                />
              ) : (
                <div className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center">
                  <Camera size={30} className="text-ink-500" />
                  <p className="text-sm font-semibold text-white">
                    {cameraMode === 'starting' ? 'Starting camera…' : cameraMode === 'error' ? 'Camera not available' : 'Camera is off'}
                  </p>
                  <p className="max-w-sm text-[11px] leading-relaxed text-ink-400">
                    {cameraError ?? 'Start the camera and point it at one card. You can also upload a photo.'}
                  </p>
                  <button
                    type="button"
                    className="btn-primary mt-1 h-11 px-4 text-sm"
                    onClick={() => void startCamera()}
                    disabled={cameraMode === 'starting'}
                    data-testid="fair-camera-start"
                  >
                    {cameraMode === 'starting' ? <Loader2 size={16} className="animate-spin" /> : <Camera size={16} />}
                    Start camera
                  </button>
                </div>
              )}

              {cameraMode === 'camera' && videoNeedsTap && (
                <button
                  type="button"
                  className="absolute inset-x-4 top-1/2 mx-auto w-fit -translate-y-1/2 rounded-xl border border-accent-400/60 bg-ink-950/90 px-5 py-3 text-sm font-semibold text-white shadow-xl"
                  onClick={() => {
                    const video = videoRef.current;
                    if (!video) return;
                    const retry = video.play();
                    if (retry) {
                      retry
                        .then(() => setVideoNeedsTap(false))
                        .catch(() => setVideoNeedsTap(true));
                    }
                  }}
                  data-testid="fair-video-tap-start"
                >
                  Tap to start the camera preview
                </button>
              )}

              {cameraMode === 'camera' && (
                <>
                  <div className="pointer-events-none absolute inset-5 rounded-xl border border-white/10">
                    <span className="absolute left-0 top-0 h-6 w-6 border-l-2 border-t-2 border-accent-400" />
                    <span className="absolute right-0 top-0 h-6 w-6 border-r-2 border-t-2 border-accent-400" />
                    <span className="absolute bottom-0 left-0 h-6 w-6 border-b-2 border-l-2 border-accent-400" />
                    <span className="absolute bottom-0 right-0 h-6 w-6 border-b-2 border-r-2 border-accent-400" />
                  </div>
                  <div
                    className={`absolute left-2.5 top-2.5 inline-flex max-w-[calc(100%-1.25rem)] items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold backdrop-blur ${statusTone}`}
                    data-testid="fair-status-message"
                    role="status"
                    aria-live="polite"
                  >
                    {status.kind === 'identifying' && <Loader2 size={12} className="animate-spin" />}
                    {status.message}
                  </div>
                </>
              )}
              {cameraMode !== 'camera' && (
                <div className={`absolute left-2.5 top-2.5 inline-flex max-w-[calc(100%-1.25rem)] items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold backdrop-blur ${statusTone}`} data-testid="fair-status-message" role="status" aria-live="polite">
                  {status.kind === 'identifying' && <Loader2 size={12} className="animate-spin" />}
                  {status.message}
                </div>
              )}
            </div>

            {status.detail && (
              <p className="mt-2 text-[11px] leading-relaxed text-ink-300" data-testid="fair-status-detail">
                {status.detail}
              </p>
            )}
            {cameraNotice && (
              <p className="mt-2 rounded-lg border border-amber-400/35 bg-amber-400/10 px-2.5 py-2 text-[11px] leading-relaxed text-amber-100" role="status" data-testid="fair-camera-notice">
                {cameraNotice}
              </p>
            )}

            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              {cameraMode === 'camera' && (
                <button
                  type="button"
                  className="btn-secondary h-11 px-3 text-xs sm:h-10"
                  onClick={handlePauseToggle}
                  data-testid="fair-camera-toggle"
                >
                  {paused ? <Play size={15} /> : <Pause size={15} />}
                  {paused ? 'Resume' : 'Pause'}
                </button>
              )}
              {!finished && (
                <button type="button" className="btn-primary h-11 px-3 text-xs sm:h-10" onClick={() => void handleFinish()} data-testid="fair-finish">
                  <Check size={15} />
                  Finish &amp; summary
                </button>
              )}
              {cameraMode === 'camera' && (
                <span className="inline-flex items-center gap-1.5 text-[11px] text-ink-400">
                  <span className={`h-2 w-2 rounded-full ${paused || videoNeedsTap || trackMuted ? 'bg-amber-400' : 'bg-accent-400'}`} />
                  {paused
                    ? 'Paused · camera still on'
                    : videoNeedsTap
                      ? 'Camera preview needs a tap'
                      : trackMuted
                        ? 'Camera interrupted · waiting to resume'
                        : 'Camera live · scanning continuously'}
                </span>
              )}
            </div>
          </section>

          {currentEntry && (
            <CurrentCardPanel
              key={currentEntry.id}
              entry={currentEntry}
              busyLanguage={busyLanguage}
              onCondition={(condition) => handleEntryCondition(currentEntry.id, condition)}
              onVariant={(variantId) => handleEntryVariant(currentEntry.id, variantId)}
              onLanguage={(language) => void handleEntryLanguage(currentEntry.id, language)}
              onCorrect={(candidate) => handleCorrectEntry(currentEntry.id, candidate)}
              onRetryPrice={() => enqueuePrice(currentEntry, currentEntry.card, currentEntry.scanId)}
              onRemove={() => handleRemoveEntry(currentEntry.id)}
            />
          )}
          {!currentEntry && (
            <section className="panel mt-3 p-4 text-xs leading-relaxed text-ink-400" data-testid="fair-empty-result">
              No card added yet. Hold one card inside the frame. When the card is verified, its exact artwork and price appear here.
              Remove the card to scan the next one.
            </section>
          )}
        </div>

        <aside className="min-w-0 space-y-3">
          <section className="panel p-3.5" data-testid="fair-session-panel">
            <div className="flex items-center justify-between gap-2">
              <div>
                <p className="eyebrow">Current session</p>
                <p className="mt-0.5 text-xs text-ink-400">
                  {session.finishedAt ? 'Finished · summary ready' : session.paused ? 'Ready' : 'Scanning'}
                </p>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <button type="button" className="btn-secondary min-h-[44px] px-3 text-xs" onClick={() => uploadRef.current?.click()}>
                  <Upload size={14} />
                  Photo
                </button>
                <button
                  type="button"
                  className="btn-secondary min-h-[44px] border-rose-400/40 px-3 text-xs text-rose-200 hover:border-rose-300"
                  onClick={handleNewSession}
                  data-testid="fair-clear-session"
                  title="Start again with an empty scanning session. History and Buying List are not changed."
                >
                  <Trash2 size={14} />
                  Clear session
                </button>
              </div>
            </div>

            <div className="mt-3 grid grid-cols-3 gap-2 text-center">
              <div className="rounded-lg border border-ink-700 bg-ink-950/50 px-2 py-2" data-testid="fair-count-scanned">
                <p className="num text-xl font-extrabold text-white">{scanned}</p>
                <p className="text-[10px] text-ink-400">Scanned</p>
              </div>
              <div className="rounded-lg border border-ink-700 bg-ink-950/50 px-2 py-2" data-testid="fair-count-added">
                <p className="num text-xl font-extrabold text-accent-300">{session.entries.length}</p>
                <p className="text-[10px] text-ink-400">Added</p>
              </div>
              <button
                type="button"
                className="rounded-lg border border-ink-700 bg-ink-950/50 px-2 py-2 text-center"
                onClick={() => document.querySelector('[data-testid="fair-review-queue"]')?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })}
                data-testid="fair-count-review"
                aria-label={`${reviews.length} cards waiting in Needs review. Go to Needs review.`}
              >
                <p className="num text-xl font-extrabold text-amber-300">{reviews.length}</p>
                <p className="text-[10px] text-ink-400">Review</p>
              </button>
            </div>

            <div className="mt-3 rounded-lg border border-ink-700 bg-ink-950/40 p-2.5">
              <label htmlFor="fair-default-condition" className="text-[11px] font-semibold text-ink-200">
                Default condition for new cards
              </label>
              <select
                id="fair-default-condition"
                className="field mt-1.5 h-9 text-xs"
                value={session.condition}
                onChange={(event) => handleDefaultCondition(event.target.value as ConditionCode)}
                data-testid="fair-default-condition"
              >
                {CONDITIONS.map((option) => (
                  <option key={option.code} value={option.code}>
                    {option.label} ({option.code})
                  </option>
                ))}
              </select>
              <p className="mt-1.5 text-[10px] leading-relaxed text-ink-500">
                Every card keeps its own condition and finish. Buying percentage is chosen only at the end in the summary.
              </p>
            </div>

            {session.entries.length > 0 && (
              <details className="mt-3 border-t border-ink-800 pt-2.5" open={session.entries.length <= 3} data-testid="fair-added-list">
                <summary className="cursor-pointer text-xs font-semibold text-ink-200">
                  Added cards ({session.entries.length})
                </summary>
                <ul className="mt-2 space-y-1.5">
                  {session.entries.map((entry) => {
                    const value = fairEntryValueEur(entry);
                    const active = entry.id === currentEntryId;
                    return (
                      <li key={entry.id}>
                        <button
                          type="button"
                          className={`flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-left text-xs ${
                            active ? 'border-accent-500/60 bg-accent-500/10' : 'border-ink-800 bg-ink-950/40 hover:border-ink-600'
                          }`}
                          onClick={() => setCurrentEntryId(entry.id)}
                          data-testid={`fair-entry-${entry.id}`}
                        >
                          <span className="min-w-0">
                            <span className="flex items-center gap-1.5 truncate font-semibold text-white">
                              {entry.uncertain && (
                                <span className="chip border-amber-400/50 bg-amber-400/10 px-1 py-0 text-[9px] text-amber-200">Uncertain</span>
                              )}
                              <span className="truncate">{entry.card.name}</span>
                            </span>
                            <span className="block truncate text-[10px] text-ink-400">
                              {entry.card.setName} · {cardNumberLabel(entry.card.localId, entry.card.setOfficial, entry.card.setTotal)} · {entry.condition} ·{' '}
                              {entry.variant.finish === 'reverse' ? 'Reverse Holo' : entry.variant.finish === 'holo' ? 'Holo' : entry.variant.finish === 'normal' ? 'Normal' : entry.variant.finishLabel}
                            </span>
                          </span>
                          <span className="shrink-0 text-right">
                            <span className="block font-semibold text-accent-300">
                              {entry.priceStatus === 'pending' && value == null
                                ? 'Loading…'
                                : value != null
                                  ? formatEur(value)
                                  : 'No price'}
                            </span>
                            <span className="block text-[9px] text-ink-500">
                              {entry.listingStatus === 'ready' ? 'Lowest Listing' : entry.listingStatus === 'pending' ? 'Checking…' : 'Guide'}
                            </span>
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </details>
            )}
            {partialNotice && (
              <p className="mt-2 text-[10px] text-amber-300">Local storage is nearly full. Older photos were removed from the saved session; card data stays.</p>
            )}
            {error && (
              <p className="mt-2 rounded-lg border border-rose-400/30 bg-rose-400/10 px-2.5 py-2 text-[11px] text-rose-100" data-testid="fair-error">
                {error}
              </p>
            )}
            {bulkNotice && (
              <div className="mt-3 rounded-lg border border-accent-500/30 bg-accent-500/10 p-2.5 text-[11px] text-accent-100" data-testid="fair-bulk-notice">
                <p>{bulkNotice}</p>
                <button type="button" className="mt-1.5 font-semibold text-accent-300 underline" onClick={onOpenBulkScan} data-testid="fair-open-bulk-scan">
                  Open Bulk Scan
                </button>
              </div>
            )}
          </section>

          {finished && (
            <section className="panel border-accent-500/30 p-3.5" data-testid="fair-summary">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="eyebrow text-accent-300">Purchase summary</p>
                  <h2 className="mt-0.5 text-lg font-extrabold text-white">Final buying price</h2>
                </div>
                <button type="button" className="btn-secondary min-h-[44px] px-2.5 text-[11px] whitespace-nowrap" onClick={handleNewSession} data-testid="fair-new-session">
                  New session
                </button>
              </div>

              <div className="mt-3 grid grid-cols-2 gap-2">
                <div className="rounded-lg border border-ink-700 bg-ink-950/50 px-2.5 py-2">
                  <p className="text-[10px] text-ink-400">Cards</p>
                  <p className="num text-lg font-bold text-white" data-testid="fair-summary-count">{summary.cardCount}</p>
                </div>
                <div className="rounded-lg border border-ink-700 bg-ink-950/50 px-2.5 py-2">
                  <p className="text-[10px] text-ink-400">Total reference value</p>
                  <p className="num text-lg font-bold text-white" data-testid="fair-summary-total-reference">
                    {formatEur(summary.totalReferenceEur)}
                  </p>
                </div>
              </div>

              {session.entries.length > 0 && (
                <ul className="mt-2.5 space-y-1 text-[11px]" data-testid="fair-summary-cards">
                  {session.entries.map((entry) => {
                    const value = fairEntryValueEur(entry);
                    return (
                      <li key={entry.id} className="flex items-center justify-between gap-2 border-b border-ink-800/70 pb-1">
                        <span className="min-w-0 truncate text-ink-200">
                          {entry.card.name} · {entry.condition} ·{' '}
                          {entry.variant.finish === 'reverse' ? 'Reverse Holo' : entry.variant.finish === 'holo' ? 'Holo' : entry.variant.finish === 'normal' ? 'Normal' : entry.variant.finishLabel}
                        </span>
                        <span className="shrink-0 text-right">
                          <span className="num font-semibold text-white">{value != null ? formatEur(value) : 'No price'}</span>
                          <span className="ml-1 text-[9px] text-ink-500">
                            {entry.listingStatus === 'ready' ? 'listing' : entry.listingStatus === 'pending' ? 'loading' : 'guide'}
                          </span>
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}
              {summary.unpricedCards > 0 && (
                <p className="mt-2 text-[10px] text-amber-300">
                  {summary.unpricedCards} {summary.unpricedCards === 1 ? 'card has' : 'cards have'} no price and {summary.unpricedCards === 1 ? 'is' : 'are'} not included in the total.
                </p>
              )}

              <div className="mt-3">
                <p className="label">Buying percentage · applied to the total</p>
                <div className="grid grid-cols-5 gap-1.5">
                  {PERCENT_PRESETS.map((preset) => {
                    const active = summary.percentage === preset;
                    return (
                      <button
                        key={preset}
                        type="button"
                        aria-pressed={active}
                        onClick={() => handleSummaryPercentage(String(preset))}
                        className={`num min-h-[40px] rounded-lg border text-sm font-bold ${
                          active ? 'border-accent-400 bg-accent-400 text-ink-950' : 'border-ink-600 bg-ink-900/60 text-ink-100'
                        }`}
                        data-testid={`fair-percent-${preset}`}
                      >
                        {preset}%
                      </button>
                    );
                  })}
                </div>
                <div className="mt-2 flex items-center gap-2">
                  <label htmlFor="fair-custom-percent" className="text-xs text-ink-400">
                    Custom %
                  </label>
                  <input
                    id="fair-custom-percent"
                    className="field num h-10 w-24 py-1.5 text-center text-sm"
                    inputMode="decimal"
                    value={percentDraft}
                    onChange={(event) => handleSummaryPercentage(event.target.value)}
                    autoComplete="off"
                    data-testid="fair-percent-custom"
                  />
                  <span className="text-xs text-ink-400">%</span>
                  {validPercent(percentDraft) == null && <span className="text-[11px] text-amber-300">Enter 1–100.</span>}
                </div>
              </div>

              <div className="mt-3 rounded-xl border border-accent-500/40 bg-accent-500/10 px-3 py-2.5">
                <div className="flex items-end justify-between gap-2">
                  <div>
                    <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-accent-300">Final buying price</p>
                    <p className="mt-0.5 text-[10px] text-ink-400">
                      {formatEur(summary.totalReferenceEur)} × {summary.percentage ?? '—'}% / 100
                    </p>
                  </div>
                  <p className="num text-2xl font-extrabold text-accent-200" data-testid="fair-summary-total-buying">
                    {summary.totalBuyingEur != null ? formatEur(summary.totalBuyingEur) : '—'}
                  </p>
                </div>
              </div>

              {pendingFairReviews(session).length > 0 && (
                <p className="mt-2 text-[11px] text-amber-200">
                  {pendingFairReviews(session).length} {pendingFairReviews(session).length === 1 ? 'card is' : 'cards are'} still in Needs review. Confirm a card below to add it.
                </p>
              )}
            </section>
          )}
        </aside>
      </div>

      <section className="mt-4" data-testid="fair-review-queue">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="eyebrow text-amber-300">Needs review</p>
            <h2 className="mt-0.5 text-lg font-bold text-white" data-testid="fair-review-count">
              {reviews.length === 0
                ? 'No cards waiting for review'
                : `${reviews.length} ${reviews.length === 1 ? 'card' : 'cards'} waiting for review`}
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {resolvedReviews.length > 0 && <span className="text-xs text-ink-400">{resolvedReviews.length} reviewed</span>}
            {reviews.length > 0 && (
              <button
                type="button"
                className="btn-secondary h-9 border-rose-400/40 px-3 text-xs text-rose-200 hover:border-rose-300"
                onClick={handleClearReviews}
                data-testid="fair-clear-reviews"
              >
                <Trash2 size={14} />
                Clear All ({reviews.length})
              </button>
            )}
          </div>
        </div>
        {clearedReviews && clearedReviews.length > 0 && (
          <div
            className="panel mb-3 flex flex-wrap items-center justify-between gap-2 border-amber-400/40 px-3 py-2 text-xs text-amber-100"
            data-testid="fair-clear-undo"
          >
            <span>
              Cleared {clearedReviews.length} {clearedReviews.length === 1 ? 'card' : 'cards'} from Needs review. Added cards were not changed.
            </span>
            <button
              type="button"
              className="btn-secondary h-8 px-2.5 text-xs"
              onClick={handleUndoClearReviews}
              data-testid="fair-undo-clear"
            >
              <Undo2 size={14} />
              Undo
            </button>
          </div>
        )}
        {reviews.length === 0 ? (
          <p className="panel px-4 py-3 text-xs leading-relaxed text-ink-400">
            Uncertain cards are saved here instead of interrupting scanning. Each card keeps its photo, best candidate, exact
            catalogue artwork, alternatives and the reason it was uncertain.
          </p>
        ) : (
          <div className="grid gap-3 lg:grid-cols-2">
            {reviews.map((review) => (
              <FairReviewCard
                key={review.id}
                review={review}
                defaultCondition={session.condition}
                onConfirm={(item, candidate) => void handleConfirmReview(item, candidate)}
                onDelete={handleDeleteReview}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
