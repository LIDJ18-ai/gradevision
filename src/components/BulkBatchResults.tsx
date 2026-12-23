import { useRef, useState } from 'react';
import { AlertTriangle, Check, CheckCircle2, ImagePlus, Loader2, Pencil, Search, Trash2, Undo2 } from 'lucide-react';
import type { IdentifiedCard, LanguageCode, MultiScanResult } from '@/types';
import { LANGUAGES, languageLabel } from '@/data/languages';
import { cardNumberLabel } from '@/lib/format';
import { searchCatalogueManual } from '@/lib/identify';
import {
  bulkCardDisposition,
  bulkCardErrorText,
  bulkConfidenceExplanation,
  bulkFilterItems,
  bulkSuggestedCandidate,
  summarizeBulkBatch,
  type BulkBatchItem,
  type BulkReviewFilter,
} from '@/lib/bulkBatch';
import { pickDefaultVariant } from '@/lib/bulkScan';
import type { CartDraft } from '@/lib/cart';
import CardImage from '@/components/CardImage';
import AddToCartDialog from '@/components/AddToCartDialog';

const SEARCH_LANGUAGES = LANGUAGES.filter((language) => language.tcgdex != null);

interface BatchCardProps {
  item: BulkBatchItem;
  defaultLanguage: LanguageCode;
  onAdd: (item: BulkBatchItem, card: IdentifiedCard, uncertain: boolean) => void;
  onDismiss: (item: BulkBatchItem) => void;
  onRemoveAdded: (item: BulkBatchItem) => void;
}

function candidateLine(card: IdentifiedCard): string {
  return `${card.setName} · ${cardNumberLabel(card.localId, card.setOfficial, card.setTotal)} · ${languageLabel(card.language)}`;
}

function BulkBatchCard({ item, defaultLanguage, onAdd, onDismiss, onRemoveAdded }: BatchCardProps) {
  const { card } = item;
  const disposition = bulkCardDisposition(card.status);
  const suggested = bulkSuggestedCandidate(card);
  const [query, setQuery] = useState('');
  const [number, setNumber] = useState('');
  const [language, setLanguage] = useState<LanguageCode>(suggested?.language ?? defaultLanguage);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [results, setResults] = useState<IdentifiedCard[]>([]);
  const [correctOpen, setCorrectOpen] = useState(false);
  const cardRef = useRef<HTMLElement | null>(null);
  const errorLine = bulkCardErrorText(card);
  const added = item.state === 'added';
  const cartVariant = added && suggested ? pickDefaultVariant(suggested, card.finishHint?.finish ?? null) : null;
  const cartDraft: CartDraft | null =
    added && suggested && cartVariant
      ? {
          card: suggested,
          variant: cartVariant,
          confidence: item.uncertain ? 'uncertain' : 'confirmed',
          condition: 'NM',
          source: 'bulk',
          sourceId: item.id,
        }
      : null;
  const isCardBack = card.status === 'card-back' || card.cardKind === 'back';
  const isManual = card.detectionSource === 'manual';
  const printingConfirmed = added ? !item.uncertain : disposition === 'verified';
  const confidenceText =
    added && !item.uncertain ? 'Printing confirmed by your selection.' : bulkConfidenceExplanation(card);
  const openReview = () => {
    setCorrectOpen(true);
    window.setTimeout(() => cardRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 0);
  };

  const runSearch = async () => {
    if (!query.trim() && !number.trim()) {
      setSearchError('Type a card name, a collector number, or both.');
      return;
    }
    setSearching(true);
    setSearchError(null);
    try {
      const found = await searchCatalogueManual(query.trim(), number.trim(), language);
      setResults(found.slice(0, 8));
      if (found.length === 0) setSearchError('No catalogue card matched that name and number.');
    } catch (error) {
      setSearchError(error instanceof Error ? error.message : 'The catalogue search failed.');
    } finally {
      setSearching(false);
    }
  };

  const statusChip = isCardBack ? (
    <span className="chip border-sky-400/50 bg-sky-400/10 text-sky-100" data-testid={`bulk-card-status-${item.id}`}>
      <AlertTriangle size={12} /> Card back · not identified
    </span>
  ) : added ? (
    item.uncertain ? (
      <span className="chip border-amber-400/50 bg-amber-400/10 text-amber-200" data-testid={`bulk-card-status-${item.id}`}>
        <AlertTriangle size={12} /> Added · Uncertain
      </span>
    ) : (
      <span className="chip border-accent-500/40 bg-accent-500/10 text-accent-100" data-testid={`bulk-card-status-${item.id}`}>
        <CheckCircle2 size={12} /> Added · Verified
      </span>
    )
  ) : disposition === 'verified' ? (
    <span className="chip border-accent-500/40 bg-accent-500/10 text-accent-100" data-testid={`bulk-card-status-${item.id}`}>
      <CheckCircle2 size={12} /> Verified
    </span>
  ) : disposition === 'uncertain' ? (
    <span className="chip border-amber-400/50 bg-amber-400/10 text-amber-200" data-testid={`bulk-card-status-${item.id}`}>
      <AlertTriangle size={12} /> Uncertain · check the collector number
    </span>
  ) : (
    <span className="chip border-rose-400/40 bg-rose-400/10 text-rose-100" data-testid={`bulk-card-status-${item.id}`}>
      <AlertTriangle size={12} /> {card.status === 'unidentified' ? 'Not identified' : 'Needs review'}
    </span>
  );

  return (
    <article ref={cardRef} className="panel p-3.5 sm:p-4" data-testid={`bulk-card-${item.id}`} data-card-index={item.index}>
      <div className="flex flex-wrap gap-3 sm:flex-nowrap">
        <div className="flex shrink-0 gap-2">
          <img
            src={card.cropDataUrl}
            alt={`Detected card ${item.index + 1} crop`}
            className="aspect-[63/88] w-20 rounded-lg border border-ink-700 bg-ink-800 object-cover sm:w-24"
          />
          <div className="w-20 sm:w-24">
            {suggested ? (
              <CardImage imageBase={suggested.imageBase} alt={`${suggested.name} catalogue artwork`} size="low" />
            ) : (
              <div className="flex aspect-[63/88] w-full items-center justify-center rounded-lg border border-ink-700 bg-ink-900 p-1 text-center text-[10px] text-ink-500">
                No artwork
              </div>
            )}
          </div>
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="eyebrow text-ink-400">Card {item.index + 1}</span>
            {isManual && (
              <span className="chip border-accent-500/40 bg-accent-500/10 text-accent-100" data-testid={`bulk-card-manual-${item.id}`}>
                Manual crop
              </span>
            )}
            {statusChip}
          </div>
          <h3 className="mt-1 text-base font-bold text-white" data-testid={`bulk-card-name-${item.id}`}>
            {isCardBack ? 'Card back' : suggested ? suggested.name : 'Card not identified'}
          </h3>
          {suggested && (
            <p className="mt-0.5 text-xs text-ink-300" data-testid={`bulk-card-meta-${item.id}`}>
              {candidateLine(suggested)}
            </p>
          )}
          {errorLine && (
            <p className="mt-1.5 text-[11px] leading-relaxed text-amber-100/85" data-testid={`bulk-card-reason-${item.id}`}>
              {errorLine}
            </p>
          )}
          <p
            className={`mt-1.5 text-[11px] leading-relaxed ${
              printingConfirmed ? 'text-accent-200' : 'text-amber-100/90'
            }`}
            data-testid={`bulk-card-printing-${item.id}`}
          >
            {confidenceText}
          </p>
          {disposition === 'uncertain' && !added && (
            <p className="mt-1 text-[11px] leading-relaxed text-amber-200">
              Incomplete evidence. This card is not verified. Check the collector number, then add it with the Uncertain marker or correct it below.
            </p>
          )}
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {!isCardBack && !added && disposition === 'verified' && suggested && (
              <button
                type="button"
                className="btn-primary h-10 px-3 text-xs"
                onClick={() => onAdd(item, suggested, false)}
                data-testid={`bulk-card-add-${item.id}`}
              >
                <Check size={14} /> Add verified {suggested.name}
              </button>
            )}
            {!isCardBack && !added && disposition === 'uncertain' && suggested && (
              <button
                type="button"
                className="btn-primary h-10 px-3 text-xs"
                onClick={() => onAdd(item, suggested, true)}
                data-testid={`bulk-card-add-${item.id}`}
              >
                <Check size={14} /> Add as Uncertain
              </button>
            )}
            {added && cartDraft && (
              <AddToCartDialog
                draft={cartDraft}
                label={cartDraft.confidence === 'uncertain' ? 'Add to cart · uncertain' : 'Add to cart'}
                className={`min-h-[40px] px-3 text-xs ${cartDraft.confidence === 'uncertain' ? 'btn-secondary border-amber-400/40 text-amber-100' : 'btn-primary'}`}
                testId={`bulk-card-add-to-cart-${item.id}`}
              />
            )}
            {added && (
              <button
                type="button"
                className="btn-secondary h-10 border-rose-400/40 px-3 text-xs text-rose-200 hover:border-rose-300"
                onClick={() => onRemoveAdded(item)}
                data-testid={`bulk-card-remove-added-${item.id}`}
              >
                <Undo2 size={14} /> Remove from session
              </button>
            )}
            {!isCardBack && !added && (
              <button
                type="button"
                className="btn-secondary h-10 px-3 text-xs"
                onClick={openReview}
                data-testid={`bulk-card-open-${item.id}`}
              >
                <Pencil size={14} /> {disposition === 'verified' ? 'Replace printing' : 'Open uncertain card'}
              </button>
            )}
            {!added && (
              <button
                type="button"
                className="btn-secondary h-10 border-rose-400/40 px-3 text-xs text-rose-200 hover:border-rose-300"
                onClick={() => onDismiss(item)}
                data-testid={`bulk-card-dismiss-${item.id}`}
              >
                <Trash2 size={14} /> Remove false detection
              </button>
            )}
          </div>

          {!isCardBack && !added && card.candidates.length > 0 && (
            <div className="mt-2.5">
              <p className="text-[11px] font-semibold text-ink-300">Accept a suggested printing</p>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {card.candidates.slice(0, 4).map((candidate, index) => (
                  <button
                    key={candidate.key}
                    type="button"
                    className="rounded-lg border border-ink-700 bg-ink-900/60 px-2.5 py-1.5 text-left text-[11px] text-ink-100 hover:border-accent-500/50"
                    onClick={() => onAdd(item, candidate, false)}
                    data-testid={`bulk-card-suggest-${item.id}-${index}`}
                  >
                    <span className="block font-semibold text-white">{candidate.name}</span>
                    <span className="block text-[10px] text-ink-400">{candidateLine(candidate)}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {!isCardBack && !added && (
            <details
              className="mt-2.5 border-t border-ink-800 pt-2"
              open={correctOpen}
              onToggle={(event) => setCorrectOpen(event.currentTarget.open)}
            >
              <summary className="cursor-pointer text-xs font-semibold text-ink-300">Correct this card</summary>
              <div className="mt-2 grid gap-2 sm:grid-cols-[1fr_6rem_8rem_auto]">
                <input
                  className="field h-9 text-xs"
                  placeholder="Card name"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  data-testid={`bulk-card-search-name-${item.id}`}
                />
                <input
                  className="field h-9 text-xs"
                  placeholder="Number"
                  value={number}
                  onChange={(event) => setNumber(event.target.value)}
                  data-testid={`bulk-card-search-number-${item.id}`}
                />
                <select
                  className="field h-9 text-xs"
                  value={language}
                  onChange={(event) => setLanguage(event.target.value as LanguageCode)}
                  aria-label={`Search language for card ${item.index + 1}`}
                >
                  {SEARCH_LANGUAGES.map((option) => (
                    <option key={option.code} value={option.code}>
                      {option.label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn-secondary h-9 px-3 text-xs"
                  onClick={() => void runSearch()}
                  disabled={searching}
                  data-testid={`bulk-card-search-button-${item.id}`}
                >
                  {searching ? <Loader2 size={14} className="animate-spin" /> : <Search size={14} />}
                  Search
                </button>
              </div>
              {searchError && <p className="mt-1.5 text-xs text-rose-300">{searchError}</p>}
              {results.length > 0 && (
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  {results.map((result) => (
                    <button
                      key={result.key}
                      type="button"
                      className="flex items-center gap-2 rounded-lg border border-ink-700 bg-ink-900/60 p-2 text-left hover:border-accent-500/50"
                      onClick={() => onAdd(item, result, false)}
                      data-testid={`bulk-card-result-${item.id}-${result.id}`}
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
          )}
        </div>
      </div>
    </article>
  );
}

export default function BulkBatchResults({
  photo,
  result,
  items,
  sessionCardCount,
  defaultLanguage,
  busy,
  progress,
  error,
  onAdd,
  onDismiss,
  onRemoveAdded,
  onAddAllVerified,
  onRetake,
  onOpenCards,
  onOpenManualCrop,
}: {
  photo: { dataUrl: string; width: number; height: number };
  result: MultiScanResult | null;
  items: BulkBatchItem[];
  sessionCardCount: number;
  defaultLanguage: LanguageCode;
  busy: boolean;
  progress: { message: string; percent: number };
  error: string | null;
  onAdd: (item: BulkBatchItem, card: IdentifiedCard, uncertain: boolean) => void;
  onDismiss: (item: BulkBatchItem) => void;
  onRemoveAdded: (item: BulkBatchItem) => void;
  onAddAllVerified: () => void;
  onRetake: () => void;
  onOpenCards: () => void;
  onOpenManualCrop: () => void;
}) {
  const [filter, setFilter] = useState<BulkReviewFilter>('all');
  const counts = summarizeBulkBatch(items);
  const pendingVerified = items.filter(
    (item) => item.state === 'pending' && bulkCardDisposition(item.card.status) === 'verified'
  ).length;
  const visible = bulkFilterItems(items, filter);
  const activeItems = bulkFilterItems(items, 'all');
  const reviewCount = activeItems.filter((item) => bulkCardDisposition(item.card.status) !== 'verified').length;
  const verifiedCount = activeItems.filter((item) => bulkCardDisposition(item.card.status) === 'verified').length;

  return (
    <div className="mx-auto max-w-7xl px-3 py-4 sm:px-6" data-testid="bulk-batch-view">
      <section className="panel p-3.5 sm:p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="eyebrow text-accent-300">Bulk photo result</p>
            <h2 className="mt-0.5 text-lg font-extrabold text-white">Detected cards in this photo</h2>
            <p className="mt-0.5 text-xs text-ink-400">
              Each card was cropped and read on its own. Nothing is hidden: unclear cards stay below for review.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-primary h-11 px-3 text-xs" onClick={onOpenManualCrop} data-testid="bulk-open-manual-crop">
              <Pencil size={14} /> Crop missing card
            </button>
            <button type="button" className="btn-secondary h-11 px-3 text-xs" onClick={onRetake} data-testid="bulk-batch-retake">
              <ImagePlus size={14} /> Another photo
            </button>
            <button type="button" className="btn-secondary h-11 px-3 text-xs" onClick={onOpenCards} data-testid="bulk-batch-open-cards">
              Session cards ({sessionCardCount})
            </button>
          </div>
        </div>

        <img
          src={photo.dataUrl}
          alt="Original bulk photo"
          className="mt-3 max-h-48 w-auto rounded-lg border border-ink-700 bg-ink-900 object-contain"
        />

        {busy && (
          <div className="mt-3 rounded-xl border border-accent-500/30 bg-accent-500/[0.06] p-3" role="status" aria-live="polite" data-testid="bulk-batch-progress">
            <p className="flex items-center gap-2 text-sm font-semibold text-white">
              <Loader2 size={16} className="animate-spin text-accent-400" />
              {progress.message || 'Processing photo…'}
            </p>
            <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-ink-800">
              <div className="h-full rounded-full bg-accent-400 transition-all" style={{ width: `${Math.max(3, Math.min(100, progress.percent))}%` }} />
            </div>
            <p className="mt-1 text-[11px] text-ink-400">
              Cards are processed in a small batch. Keep this page open; the camera is not needed for this step.
            </p>
            <button
              type="button"
              className="btn-secondary mt-2 h-9 px-3 text-xs"
              onClick={onRetake}
              data-testid="bulk-batch-cancel"
            >
              Cancel processing
            </button>
          </div>
        )}

        {error && (
          <p className="mt-3 rounded-lg border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-xs text-amber-100" role="alert" data-testid="bulk-batch-error">
            {error}
            <button type="button" className="ml-2 font-semibold text-accent-300 underline" onClick={onRetake}>
              Try another photo
            </button>
          </p>
        )}

        {!busy && result && (
          <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-5" data-testid="bulk-batch-counts">
            <div className="rounded-lg border border-ink-700 bg-ink-950/50 px-2.5 py-2">
              <p className="num text-xl font-extrabold text-white" data-testid="bulk-batch-detected">{counts.detected}</p>
              <p className="text-[10px] text-ink-400">Detected</p>
            </div>
            <div className="rounded-lg border border-ink-700 bg-ink-950/50 px-2.5 py-2">
              <p className="num text-xl font-extrabold text-white" data-testid="bulk-batch-identified">{counts.identified}</p>
              <p className="text-[10px] text-ink-400">Identified</p>
            </div>
            <div className="rounded-lg border border-ink-700 bg-ink-950/50 px-2.5 py-2">
              <p className="num text-xl font-extrabold text-accent-300" data-testid="bulk-batch-added">{counts.added}</p>
              <p className="text-[10px] text-ink-400">Added</p>
            </div>
            <div className="rounded-lg border border-ink-700 bg-ink-950/50 px-2.5 py-2">
              <p className="num text-xl font-extrabold text-amber-300" data-testid="bulk-batch-review">{counts.review}</p>
              <p className="text-[10px] text-ink-400">Left for review</p>
            </div>
            <div className="rounded-lg border border-ink-700 bg-ink-950/50 px-2.5 py-2">
              <p className="num text-xl font-extrabold text-ink-300" data-testid="bulk-batch-total-found">{Math.min(10, result.totalFound)}</p>
              <p className="text-[10px] text-ink-400">Analyzed / {result.totalFound} found</p>
            </div>
          </div>
        )}

        {!busy && result && (
          <p className="mt-2 text-[11px] text-ink-400" data-testid="bulk-batch-summary">
            {`${counts.detected} card${counts.detected === 1 ? '' : 's'} detected · ${counts.identified} identified · ${counts.added} added · ${counts.review} left for review.`}
            {result.totalFound > result.cards.length
              ? ` ${result.totalFound - result.cards.length} more card(s) exceeded the 10-card limit.`
              : ''}
          </p>
        )}

        {pendingVerified > 0 && (
          <button type="button" className="btn-primary mt-3 h-11 px-4 text-sm" onClick={onAddAllVerified} data-testid="bulk-batch-add-all-verified">
            <Check size={16} /> Add all verified cards ({pendingVerified})
          </button>
        )}
      </section>

      {!busy && result && result.cards.length === 0 && (
        <div className="panel mt-3 px-4 py-3 text-sm text-ink-300" data-testid="bulk-batch-empty">
          <p>No card shapes were found in this photo. Try a plain background with the card edges fully visible, use one card per photo, or crop a card manually.</p>
          <button type="button" className="btn-primary mt-3 h-11 px-4 text-xs" onClick={onOpenManualCrop} data-testid="bulk-open-manual-crop-empty">
            <Pencil size={14} /> Crop a card manually
          </button>
        </div>
      )}

      {!busy && activeItems.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-2" role="group" aria-label="Filter detected cards" data-testid="bulk-batch-filters">
          <button
            type="button"
            aria-pressed={filter === 'all'}
            className={`btn-secondary h-10 px-3 text-xs ${filter === 'all' ? 'border-accent-400 text-white' : ''}`}
            onClick={() => setFilter('all')}
            data-testid="bulk-filter-all"
          >
            All cards ({activeItems.length})
          </button>
          <button
            type="button"
            aria-pressed={filter === 'review'}
            className={`btn-secondary h-10 px-3 text-xs ${filter === 'review' ? 'border-accent-400 text-white' : ''}`}
            onClick={() => setFilter('review')}
            data-testid="bulk-filter-review"
          >
            <AlertTriangle size={14} /> Review uncertain cards together ({reviewCount})
          </button>
          <button
            type="button"
            aria-pressed={filter === 'verified'}
            className={`btn-secondary h-10 px-3 text-xs ${filter === 'verified' ? 'border-accent-400 text-white' : ''}`}
            onClick={() => setFilter('verified')}
            data-testid="bulk-filter-verified"
          >
            <CheckCircle2 size={14} /> Verified ({verifiedCount})
          </button>
        </div>
      )}

      {!busy && activeItems.length > 0 && visible.length === 0 && (
        <p className="panel mt-3 px-4 py-3 text-sm text-ink-300" data-testid="bulk-batch-filter-empty">
          No cards in this group. Choose another filter to see the rest of the photo.
        </p>
      )}

      {!busy && visible.length > 0 && (
        <div className="mt-3 grid gap-3" data-testid="bulk-batch-cards">
          {visible.map((item) => (
            <BulkBatchCard
              key={item.id}
              item={item}
              defaultLanguage={defaultLanguage}
              onAdd={onAdd}
              onDismiss={onDismiss}
              onRemoveAdded={onRemoveAdded}
            />
          ))}
        </div>
      )}
    </div>
  );
}
