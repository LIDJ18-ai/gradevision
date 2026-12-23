import { useState } from 'react';
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronUp, Loader2, RefreshCw, Search, Trash2 } from 'lucide-react';
import type { IdentifiedCard, LanguageCode, MultiScanCard } from '@/types';
import { LANGUAGES, languageLabel } from '@/data/languages';
import { cardNumberLabel, formatDateTime, formatEur } from '@/lib/format';
import { pickDefaultVariant } from '@/lib/bulkScan';
import { collectionPriceFor } from '@/lib/collection';
import { variantLabel } from '@/lib/variants';
import { searchCatalogueManual } from '@/lib/identify';
import type { PhotoJob, PhotoJobDecision } from '@/lib/photoQueue';
import { normalizeCartCondition, type CartDraft } from '@/lib/cart';
import CardImage from '@/components/CardImage';
import AddToCartDialog from '@/components/AddToCartDialog';

const SEARCHABLE_LANGUAGES = LANGUAGES.filter((language) => language.tcgdex != null);

type CardDecision = 'confirmed' | 'uncertain';

function statusChip(job: PhotoJob) {
  switch (job.status) {
    case 'captured':
      return { label: 'Captured · waiting', className: 'border-ink-600 bg-ink-800/80 text-ink-200', icon: null };
    case 'processing':
      return { label: 'Processing', className: 'border-accent-500/30 bg-accent-500/10 text-accent-200', icon: <Loader2 size={12} className="animate-spin" /> };
    case 'identified':
      return { label: 'Identified · uncertain', className: 'border-amber-400/40 bg-amber-400/10 text-amber-200', icon: <AlertTriangle size={12} /> };
    case 'added':
      return { label: 'Added · verified', className: 'border-accent-500/40 bg-accent-500/10 text-accent-300', icon: <CheckCircle2 size={12} /> };
    case 'needs-review':
      return { label: 'Needs review', className: 'border-amber-400/45 bg-amber-400/10 text-amber-200', icon: <AlertTriangle size={12} /> };
    default:
      return { label: 'Failed', className: 'border-rose-400/45 bg-rose-400/10 text-rose-200', icon: <AlertTriangle size={12} /> };
  }
}

function candidateLine(card: IdentifiedCard): string {
  return `${card.setName} · ${cardNumberLabel(card.localId, card.setOfficial, card.setTotal)} · ${languageLabel(card.language)}`;
}

function decisionFor(job: PhotoJob, card: MultiScanCard): PhotoJobDecision {
  const found = job.decisions?.find((decision) => decision.cardIndex === card.index);
  if (found) return found;
  if (card.status === 'verified' || card.status === 'confirmed') {
    return {
      cardIndex: card.index,
      status: 'added',
      candidateKey: card.selectedKey ?? card.candidates[0]?.key ?? null,
      candidateName: card.candidates[0]?.name ?? null,
      uncertain: false,
      condition: 'NM',
      reason: null,
      collectionEntryId: null,
    };
  }
  if (card.status === 'uncertain' && card.candidates.length > 0) {
    return {
      cardIndex: card.index,
      status: 'identified',
      candidateKey: card.selectedKey ?? card.candidates[0]?.key ?? null,
      candidateName: card.candidates[0]?.name ?? null,
      uncertain: true,
      condition: 'NM',
      reason: card.conflicts[0] ?? card.warnings[0] ?? 'The exact printing is not fully established.',
      collectionEntryId: null,
    };
  }
  return {
    cardIndex: card.index,
    status: 'needs-review',
    candidateKey: card.candidates[0]?.key ?? null,
    candidateName: card.candidates[0]?.name ?? null,
    uncertain: false,
    condition: 'NM',
    reason: card.conflicts[0] ?? card.warnings[0] ?? card.ocrError ?? 'Needs a manual choice.',
    collectionEntryId: null,
  };
}

function ReviewPanel({
  job,
  card,
  defaultLanguage,
  onConfirmCard,
}: {
  job: PhotoJob;
  card: MultiScanCard;
  defaultLanguage: LanguageCode;
  onConfirmCard: (jobId: string, cardIndex: number, candidate: IdentifiedCard | null, confidence: CardDecision) => Promise<void>;
}) {
  const [query, setQuery] = useState('');
  const [number, setNumber] = useState('');
  const [language, setLanguage] = useState<LanguageCode>(defaultLanguage);
  const [results, setResults] = useState<IdentifiedCard[]>([]);
  const [searching, setSearching] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const top = card.candidates.find((candidate) => candidate.key === card.selectedKey) ?? card.candidates[0] ?? null;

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

  const choose = async (candidate: IdentifiedCard | null, confidence: CardDecision) => {
    const key = candidate ? `${candidate.key}:${confidence}` : `top:${confidence}`;
    setBusyKey(key);
    setSearchError(null);
    try {
      await onConfirmCard(job.id, card.index, candidate, confidence);
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="mt-3 rounded-xl border border-ink-700 bg-ink-950/60 p-3" data-testid={`photo-review-${job.id}-${card.index}`}>
      <p className="text-xs font-semibold text-white">Choose the exact printing</p>
      <p className="mt-0.5 text-[11px] leading-relaxed text-ink-400">
        A confirmed printing can show a Cardmarket Price Guide value. Nothing is added until you choose.
      </p>

      {card.candidates.length > 0 && (
        <div className="mt-2 grid gap-2 sm:grid-cols-2">
          {card.candidates.slice(0, 5).map((candidate) => (
            <button
              key={candidate.key}
              type="button"
              className="flex items-center gap-2 rounded-lg border border-ink-700 bg-ink-900/60 p-2 text-left hover:border-accent-500/50 disabled:opacity-50"
              onClick={() => void choose(candidate, 'confirmed')}
              disabled={busyKey != null}
              data-testid={`photo-confirm-${job.id}-${card.index}-${candidate.key}`}
            >
              <div className="w-10 shrink-0">
                <CardImage imageBase={candidate.imageBase} alt={candidate.name} size="low" />
              </div>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xs font-semibold text-white">{candidate.name}</span>
                <span className="block truncate text-[10px] text-ink-400">{candidateLine(candidate)}</span>
                <span className="block text-[10px] text-ink-500">
                  Score {Math.round(candidate.matchScore * 100)}%
                  {candidate.matchNumberScore != null ? ` · number ${Math.round(candidate.matchNumberScore * 100)}%` : ''}
                </span>
              </span>
              {busyKey === `${candidate.key}:confirmed` && <Loader2 size={14} className="animate-spin text-accent-300" />}
            </button>
          ))}
        </div>
      )}

      {top && (
        <button
          type="button"
          className="btn-secondary mt-2 min-h-[44px] w-full border-amber-400/40 px-3 text-xs text-amber-100 sm:w-auto"
          onClick={() => void choose(top, 'uncertain')}
          disabled={busyKey != null}
          data-testid={`photo-add-uncertain-${job.id}-${card.index}`}
        >
          {busyKey === `top:uncertain` ? <Loader2 size={14} className="animate-spin" /> : <AlertTriangle size={14} />}
          Add {top.name} as uncertain · no price
        </button>
      )}

      <details className="mt-2 border-t border-ink-800 pt-2" data-testid={`photo-manual-search-${job.id}-${card.index}`}>
        <summary className="cursor-pointer text-xs font-semibold text-ink-300">Search the catalogue for this card</summary>
        <div className="mt-2 grid gap-2 sm:grid-cols-[1fr_6rem_7.5rem_auto]">
          <input
            className="field h-9 text-xs"
            placeholder="Card name"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            data-testid={`photo-manual-query-${job.id}-${card.index}`}
          />
          <input
            className="field h-9 text-xs"
            placeholder="Number"
            value={number}
            onChange={(event) => setNumber(event.target.value)}
            data-testid={`photo-manual-number-${job.id}-${card.index}`}
          />
          <select
            className="field h-9 text-xs"
            value={language}
            onChange={(event) => setLanguage(event.target.value as LanguageCode)}
            aria-label="Catalogue language"
            data-testid={`photo-manual-language-${job.id}-${card.index}`}
          >
            {SEARCHABLE_LANGUAGES.map((item) => (
              <option key={item.code} value={item.code}>
                {item.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn-secondary h-9 px-3 text-xs"
            onClick={() => void runSearch()}
            disabled={searching}
            data-testid={`photo-manual-run-${job.id}-${card.index}`}
          >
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
                className="flex items-center gap-2 rounded-lg border border-ink-700 bg-ink-900/60 p-2 text-left hover:border-accent-500/50 disabled:opacity-50"
                onClick={() => void choose(result, 'confirmed')}
                disabled={busyKey != null}
                data-testid={`photo-manual-result-${job.id}-${card.index}-${result.id}`}
              >
                <div className="w-10 shrink-0">
                  <CardImage imageBase={result.imageBase} alt={result.name} size="low" />
                </div>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-xs font-semibold text-white">{result.name}</span>
                  <span className="block truncate text-[10px] text-ink-400">{candidateLine(result)}</span>
                </span>
                {busyKey === `${result.key}:confirmed` && <Loader2 size={14} className="animate-spin text-accent-300" />}
              </button>
            ))}
          </div>
        )}
      </details>
    </div>
  );
}

function QueueCardRow({
  job,
  card,
  defaultLanguage,
  onConfirmCard,
  onOpenCrop,
}: {
  job: PhotoJob;
  card: MultiScanCard;
  defaultLanguage: LanguageCode;
  onConfirmCard: (jobId: string, cardIndex: number, candidate: IdentifiedCard | null, confidence: CardDecision) => Promise<void>;
  onOpenCrop: (jobId: string) => void;
}) {
  const decision = decisionFor(job, card);
  const [showReview, setShowReview] = useState(decision.status === 'needs-review');
  const candidate =
    card.candidates.find((item) => item.key === decision.candidateKey) ?? card.candidates[0] ?? null;
  const variant = candidate ? pickDefaultVariant(candidate, card.finishHint?.finish ?? null) : null;
  const price =
    decision.status === 'added' && !decision.uncertain && candidate
      ? collectionPriceFor(candidate, variant, decision.condition)
      : null;
  const isBack = card.status === 'card-back' || card.cardKind === 'back';
  const detectionFailed = Boolean(
    card.detectionFailed || card.detectionSource === 'none' || (!card.cropDataUrl && card.candidates.length === 0 && !isBack)
  );
  const added = decision.status === 'added';
  const uncertain = decision.status === 'identified' || (added && decision.uncertain);
  const needsReview = decision.status === 'needs-review';
  const cartDraft: CartDraft | null =
    candidate && variant && !isBack && !detectionFailed && (added || uncertain)
      ? {
          card: candidate,
          variant,
          confidence: added && !decision.uncertain ? (decision.confirmedByUser ? 'confirmed' : 'verified') : 'uncertain',
          condition: normalizeCartCondition(decision.condition),
          source: 'photo',
          sourceId: job.id,
          note: added && !decision.uncertain ? null : 'Added from an uncertain scan result. No price until corrected.',
        }
      : null;

  return (
    <div className="flex gap-3 border-t border-ink-800/80 pt-3 first:border-t-0 first:pt-0" data-testid={`photo-card-${job.id}-${card.index}`} data-card-status={card.status}>
      <div className="w-16 shrink-0 sm:w-20">
        <img
          src={card.cropDataUrl || job.photo.dataUrl}
          alt={card.cropDataUrl ? `Detected card crop ${card.index + 1}` : 'Original photograph'}
          data-testid={`photo-card-image-${job.id}-${card.index}`}
          className={`aspect-[63/88] w-full rounded-lg border border-ink-700 bg-ink-800 ${card.cropDataUrl ? 'object-cover' : 'object-contain'}`}
        />
        {!card.cropDataUrl && (
          <p className="mt-1 text-center text-[9px] leading-tight text-ink-500">Original photo</p>
        )}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          {added && !decision.uncertain && (
            <span className="chip border-accent-500/40 bg-accent-500/10 text-accent-300" data-testid={`photo-status-badge-${job.id}-${card.index}`}>
              <CheckCircle2 size={12} /> {decision.confirmedByUser ? 'Confirmed by you · Added' : 'Verified · Added'}
            </span>
          )}
          {added && decision.uncertain && (
            <span className="chip border-amber-400/45 bg-amber-400/10 text-amber-200" data-testid={`photo-status-badge-${job.id}-${card.index}`}>
              <AlertTriangle size={12} /> Uncertain · Added without price
            </span>
          )}
          {!added && uncertain && (
            <span className="chip border-amber-400/45 bg-amber-400/10 text-amber-200" data-testid={`photo-status-badge-${job.id}-${card.index}`}>
              <AlertTriangle size={12} /> Uncertain · not added
            </span>
          )}
          {needsReview && (
            <span className="chip border-rose-400/40 bg-rose-400/10 text-rose-200" data-testid={`photo-status-badge-${job.id}-${card.index}`}>
              <AlertTriangle size={12} /> {isBack ? 'Card back' : 'Needs review'}
            </span>
          )}
          {card.index > 0 || (job.result?.cards.length ?? 1) > 1 ? (
            <span className="text-[10px] text-ink-500">Card {card.index + 1} of {job.result?.cards.length ?? 1} in this photo</span>
          ) : null}
        </div>

        {isBack ? (
          <p className="mt-1 text-xs leading-relaxed text-ink-300">
            This is the back of a Pokémon card. It is not sent to front-face identification, and no card is guessed.
          </p>
        ) : detectionFailed ? (
          <>
            <h4 className="mt-1 text-sm font-bold leading-tight text-white">Card boundary not found</h4>
            <p className="mt-1 text-[11px] leading-relaxed text-amber-100/85" data-testid={`photo-reason-${job.id}-${card.index}`}>
              PokeScan could not find a reliable card outline in this photo. OCR did not run, so a carpet-only crop is never analyzed. Draw a crop around the card to identify it. The original photograph is kept.
            </p>
          </>
        ) : (
          <>
            {candidate ? (
              <>
                <h4 className="mt-1 text-sm font-bold leading-tight text-white" data-testid={`photo-card-name-${job.id}-${card.index}`}>
                  {candidate.name}
                </h4>
                <p className="mt-0.5 text-[11px] text-ink-300">{candidateLine(candidate)}</p>
                {candidate.rarityLabel || candidate.rarity ? (
                  <p className="mt-0.5 text-[10px] text-ink-500">{candidate.rarityLabel ?? candidate.rarity}</p>
                ) : null}
              </>
            ) : (
              <h4 className="mt-1 text-sm font-bold leading-tight text-white">Card not identified</h4>
            )}

            {added && !decision.uncertain && (
              <div className="mt-1.5" data-testid={`photo-price-${job.id}-${card.index}`}>
                {price ? (
                  <>
                    <p className="num text-sm font-bold text-white">{formatEur(price.amountEur)}</p>
                    <p className="text-[10px] text-ink-400">
                      {price.label} · not Lowest Listing · {price.source}
                      {price.updatedAt ? ` · updated ${formatDateTime(price.updatedAt)}` : ''}
                    </p>
                    <p className="text-[10px] text-ink-500">
                      {decision.condition} · {variant ? variantLabel(variant) : 'finish not selected'}. The free guide does not separate language or condition.
                    </p>
                  </>
                ) : (
                  <p className="text-[10px] text-ink-500">No verified Cardmarket price is available for this printing yet.</p>
                )}
              </div>
            )}
            {added && decision.uncertain && (
              <p className="mt-1.5 text-[11px] leading-relaxed text-amber-200/85" data-testid={`photo-uncertain-note-${job.id}-${card.index}`}>
                Added as uncertain. No price is attached until the collector number and printing are confirmed.
              </p>
            )}
            {!added && uncertain && (
              <p className="mt-1.5 text-[11px] leading-relaxed text-amber-100/85" data-testid={`photo-reason-${job.id}-${card.index}`}>
                {decision.reason ?? 'The exact printing is not fully established.'} No price is shown.
              </p>
            )}
            {needsReview && (
              <p className="mt-1.5 text-[11px] leading-relaxed text-amber-100/85" data-testid={`photo-reason-${job.id}-${card.index}`}>
                {decision.reason ?? 'Check the candidates below or search the catalogue.'}
              </p>
            )}
          </>
        )}

        {!added && !isBack && (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button
              type="button"
              className={`btn-secondary min-h-[44px] px-3 text-xs ${detectionFailed ? 'border-accent-400/60 text-accent-100' : ''}`}
              onClick={() => onOpenCrop(job.id)}
              data-testid={`photo-open-crop-${job.id}-${card.index}`}
            >
              <Search size={14} />
              {detectionFailed ? 'Draw crop around card' : 'Correct crop'}
            </button>
            {!detectionFailed && uncertain && candidate && (
              <button
                type="button"
                className="btn-secondary min-h-[44px] border-amber-400/40 px-3 text-xs text-amber-100"
                onClick={() => void onConfirmCard(job.id, card.index, candidate, 'uncertain')}
                data-testid={`photo-quick-uncertain-${job.id}-${card.index}`}
              >
                Add as uncertain · no price
              </button>
            )}
            {!detectionFailed && (
              <button
                type="button"
                className="btn-secondary min-h-[44px] px-3 text-xs"
                onClick={() => setShowReview((value) => !value)}
                data-testid={`photo-review-toggle-${job.id}-${card.index}`}
              >
                {showReview ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                {showReview ? 'Hide choices' : uncertain ? 'Choose printing' : 'Review card'}
              </button>
            )}
          </div>
        )}

        {cartDraft && (
          <div className="mt-2">
            <AddToCartDialog
              draft={cartDraft}
              label={cartDraft.confidence === 'uncertain' ? 'Add to cart · uncertain' : 'Add to cart'}
              className={`min-h-[44px] px-3 text-xs ${cartDraft.confidence === 'uncertain' ? 'btn-secondary border-amber-400/40 text-amber-100' : 'btn-primary'}`}
              testId={`photo-add-to-cart-${job.id}-${card.index}`}
            />
          </div>
        )}

        {!added && !isBack && !detectionFailed && showReview && (
          <ReviewPanel
            job={job}
            card={card}
            defaultLanguage={defaultLanguage}
            onConfirmCard={async (jobId, cardIndex, chosen, confidence) => {
              await onConfirmCard(jobId, cardIndex, chosen, confidence);
              setShowReview(false);
            }}
          />
        )}
      </div>
    </div>
  );
}

/**
 * The photo queue list, shown in capture order. Each photograph keeps its own
 * image, crop, OCR result, candidates and result row.
 */
export default function PhotoQueueList({
  jobs,
  defaultLanguage,
  onRemove,
  onRetry,
  onConfirmCard,
  onOpenCrop,
}: {
  jobs: PhotoJob[];
  defaultLanguage: LanguageCode;
  onRemove: (jobId: string) => void;
  onRetry: (jobId: string) => void;
  onConfirmCard: (jobId: string, cardIndex: number, candidate: IdentifiedCard | null, confidence: CardDecision) => Promise<void>;
  onOpenCrop: (jobId: string) => void;
}) {
  if (jobs.length === 0) {
    return (
      <div className="panel mt-4 px-5 py-8 text-center" data-testid="photo-queue-empty">
        <p className="text-sm font-semibold text-white">No photos in the queue yet</p>
        <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-ink-400">
          Press the shutter to capture one card. You can take the next photo while the previous photo is still being
          analyzed.
        </p>
      </div>
    );
  }

  return (
    <section className="mt-4" data-testid="photo-queue" aria-label="Photo queue">
      <div className="mb-2 flex items-end justify-between gap-3">
        <div>
          <p className="eyebrow">Photo queue</p>
          <h2 className="mt-0.5 text-lg font-bold tracking-tight text-white">Captured photos</h2>
        </div>
        <span className="chip">{jobs.length} {jobs.length === 1 ? 'photo' : 'photos'}</span>
      </div>
      <div className="space-y-3">
        {jobs.map((job) => {
          const chip = statusChip(job);
          return (
            <article key={job.id} className="panel p-3.5 sm:p-4" data-testid={`photo-job-${job.id}`} data-job-status={job.status}>
              <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="num text-[11px] font-semibold text-ink-400">#{job.captureOrder}</span>
                  <span className={`chip ${chip.className}`} data-testid={`photo-job-status-${job.id}`}>
                    {chip.icon}
                    {chip.label}
                  </span>
                  <span className="hidden text-[10px] text-ink-500 sm:inline">{formatDateTime(job.capturedAt)}</span>
                </div>
                <div className="flex items-center gap-1">
                  {job.status === 'failed' && (
                    <button
                      type="button"
                      className="btn-secondary min-h-[44px] px-2.5 text-xs"
                      onClick={() => onRetry(job.id)}
                      data-testid={`photo-job-retry-${job.id}`}
                      aria-label={`Retry photo #${job.captureOrder}`}
                    >
                      <RefreshCw size={14} />
                      Retry
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-ghost min-h-[44px] min-w-[44px] px-2 text-xs text-ink-400 hover:text-rose-200"
                    onClick={() => onRemove(job.id)}
                    data-testid={`photo-job-remove-${job.id}`}
                    aria-label={`Remove photo #${job.captureOrder} from the queue`}
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
              </div>

              {job.status === 'captured' && (
                <div className="mt-3 flex items-center gap-3">
                  <img src={job.photo.dataUrl} alt={`Photo #${job.captureOrder} waiting`} className="h-16 w-12 rounded-lg border border-ink-700 object-cover" />
                  <p className="text-xs text-ink-300">Waiting for analysis. The photo is saved and will start automatically.</p>
                </div>
              )}

              {job.status === 'processing' && (
                <div className="mt-3 flex items-center gap-3">
                  <img src={job.photo.dataUrl} alt={`Photo #${job.captureOrder} processing`} className="h-16 w-12 rounded-lg border border-ink-700 object-cover" />
                  <div className="min-w-0 flex-1">
                    <p className="flex items-center gap-1.5 text-xs font-medium text-accent-200">
                      <Loader2 size={13} className="animate-spin" />
                      {job.progress?.message ?? 'Analyzing the photograph…'}
                    </p>
                    <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-ink-800">
                      <div className="h-full rounded-full bg-accent-400 transition-all" style={{ width: `${Math.max(3, job.progress?.percent ?? 4)}%` }} />
                    </div>
                    <p className="mt-1 text-[10px] text-ink-500">You can take the next photo now. This photo keeps its own result.</p>
                  </div>
                </div>
              )}

              {job.status === 'failed' && (
                <div className="mt-3 flex items-center gap-3">
                  <img src={job.photo.dataUrl} alt={`Photo #${job.captureOrder} failed`} className="h-16 w-12 rounded-lg border border-ink-700 object-cover" />
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-semibold text-rose-200">This photograph could not be analyzed</p>
                    <p className="mt-0.5 text-[11px] leading-relaxed text-rose-200/80">
                      {(job.error ?? 'The scan failed. Try again.').replace(/^Error:\s*/i, '')} The photo is still saved. Tap Retry.
                    </p>
                  </div>
                </div>
              )}

              {job.result && job.result.cards.length > 0 && (
                <div className="mt-3 space-y-3">
                  {job.result.cards.map((card) => (
                    <QueueCardRow
                      key={`${job.id}:${card.id}`}
                      job={job}
                      card={card}
                      defaultLanguage={defaultLanguage}
                      onConfirmCard={onConfirmCard}
                      onOpenCrop={onOpenCrop}
                    />
                  ))}
                  {job.decisions?.some((decision) => decision.duplicate) && (
                    <p className="rounded-lg border border-ink-700 bg-ink-900/60 px-2.5 py-1.5 text-[10px] text-ink-300">
                      Duplicate protection: this photograph was already added, so it was not added again.
                    </p>
                  )}
                </div>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}
