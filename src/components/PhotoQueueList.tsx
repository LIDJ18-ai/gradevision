import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Loader2,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react';
import type { IdentifiedCard, LanguageCode, MultiScanCard } from '@/types';
import { LANGUAGES, languageLabel } from '@/data/languages';
import { cardNumberLabel, formatDateTime } from '@/lib/format';
import { searchCatalogueManual } from '@/lib/identify';
import type { PhotoJob, PhotoJobDecision } from '@/lib/photoQueue';
import { isPendingJob, jobNeedsReview } from '@/lib/photoCart';
import CardImage from '@/components/CardImage';
import MissingCardForm from '@/components/MissingCardForm';
import { customRecordToIdentifiedCard, type CustomCatalogueRecord } from '@/lib/customCatalogue';
import { pickDefaultVariant } from '@/lib/bulkScan';
import {
  defaultRarityLabel,
  finishOptionsForCard,
  rarityOptionsForCard,
} from '@/lib/cardAttributes';

export interface CardConfirmationOptions {
  variantId?: string;
  variantLabel?: string;
  rarityLabel?: string | null;
}

export interface OpenReviewRequest {
  jobId: string;
  cardIndex: number;
  nonce: number;
}

const SEARCHABLE_LANGUAGES = LANGUAGES.filter((language) => language.tcgdex != null);

type CardDecision = 'confirmed' | 'uncertain';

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

function jobStatusChip(job: PhotoJob) {
  switch (job.status) {
    case 'captured':
      return { label: 'Captured · waiting', className: 'border-ink-600 bg-ink-800/80 text-ink-200', icon: null };
    case 'processing':
      return {
        label: 'Processing',
        className: 'border-accent-500/30 bg-accent-500/10 text-accent-200',
        icon: <Loader2 size={12} className="animate-spin" />,
      };
    case 'identified':
      return {
        label: 'Uncertain · Needs Review',
        className: 'border-amber-400/40 bg-amber-400/10 text-amber-200',
        icon: <AlertTriangle size={12} />,
      };
    case 'needs-review':
      return {
        label: 'Needs Review',
        className: 'border-amber-400/45 bg-amber-400/10 text-amber-200',
        icon: <AlertTriangle size={12} />,
      };
    default:
      return { label: 'Failed', className: 'border-rose-400/45 bg-rose-400/10 text-rose-200', icon: <AlertTriangle size={12} /> };
  }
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
  onConfirmCard: (
    jobId: string,
    cardIndex: number,
    candidate: IdentifiedCard | null,
    confidence: CardDecision,
    options?: CardConfirmationOptions
  ) => Promise<void>;
}) {
  const [query, setQuery] = useState('');
  const [number, setNumber] = useState('');
  const [language, setLanguage] = useState<LanguageCode>(defaultLanguage);
  const [results, setResults] = useState<IdentifiedCard[]>([]);
  const [searching, setSearching] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const defaultCandidate = card.candidates[0] ?? null;
  const [finishValue, setFinishValue] = useState<string>(() => {
    if (!defaultCandidate) return '';
    const variant = pickDefaultVariant(defaultCandidate, card.finishHint?.finish ?? null) ?? defaultCandidate.variants[0] ?? null;
    return variant?.id ?? '';
  });
  const [rarityLabel, setRarityLabel] = useState<string>(() => defaultRarityLabel(defaultCandidate) ?? 'Not selected');
  const finishOptions = defaultCandidate ? finishOptionsForCard(defaultCandidate) : [];
  const rarityOptions = defaultCandidate ? rarityOptionsForCard(defaultCandidate) : [];
  if (rarityLabel !== 'Not selected' && !rarityOptions.includes(rarityLabel) && defaultCandidate) {
    rarityOptions.splice(1, 0, rarityLabel);
  }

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

  const choose = async (candidate: IdentifiedCard) => {
    setBusyKey(candidate.key);
    setSearchError(null);
    try {
      const candidateOptions = finishOptionsForCard(candidate);
      let selectedFinish = finishValue;
      if (
        selectedFinish &&
        !selectedFinish.startsWith('std:') &&
        !candidateOptions.some((option) => option.value === selectedFinish)
      ) {
        // The old exact printing id does not belong to the new card: keep its
        // default printing only when the chosen finish cannot be matched.
        selectedFinish = pickDefaultVariant(candidate, card.finishHint?.finish ?? null)?.id ?? '';
      }
      const finishOption = candidateOptions.find((option) => option.value === selectedFinish);
      await onConfirmCard(job.id, card.index, candidate, 'confirmed', {
        variantId: selectedFinish,
        variantLabel: finishOption?.label,
        rarityLabel: rarityLabel === 'Not selected' ? null : rarityLabel,
      });
    } finally {
      setBusyKey(null);
    }
  };

  const chooseMissing = async (record: CustomCatalogueRecord) => {
    const candidate = customRecordToIdentifiedCard(record);
    const variant = candidate.variants[0];
    await onConfirmCard(job.id, card.index, candidate, 'confirmed', {
      variantId: record.finish ? variant?.id ?? '' : '',
      variantLabel: record.finish ? variant?.finishLabel ?? 'Finish not confirmed' : 'Not selected',
      rarityLabel: record.rarity,
    });
  };

  return (
    <div className="mt-3 rounded-xl border border-ink-700 bg-ink-950/60 p-3" data-testid={`photo-review-${job.id}-${card.index}`}>
      <p className="text-xs font-semibold text-white">Choose the exact card and printing</p>
      <p className="mt-0.5 text-[11px] leading-relaxed text-ink-400">
        This card is not in the Cart. No price is attached. Choose the exact card below to add it to the Cart
        automatically.
      </p>

      {defaultCandidate && (
        <div className="mt-2 grid gap-2 sm:grid-cols-2">
          <label className="block text-[10px] font-semibold uppercase tracking-wide text-ink-400">
            Finish / Variant
            <select
              className="field mt-1 h-11 w-full text-xs"
              value={finishValue}
              onChange={(event) => setFinishValue(event.target.value)}
              data-testid={`photo-review-finish-${job.id}-${card.index}`}
            >
              {finishOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-[10px] font-semibold uppercase tracking-wide text-ink-400">
            Rarity (separate from finish)
            <select
              className="field mt-1 h-11 w-full text-xs"
              value={rarityLabel}
              onChange={(event) => setRarityLabel(event.target.value)}
              data-testid={`photo-review-rarity-${job.id}-${card.index}`}
            >
              {rarityOptions.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}

      {card.candidates.length > 0 && (
        <div className="mt-2 grid gap-2 sm:grid-cols-2">
          {card.candidates.slice(0, 5).map((candidate) => (
            <button
              key={candidate.key}
              type="button"
              className="flex items-center gap-2 rounded-lg border border-ink-700 bg-ink-900/60 p-2 text-left hover:border-accent-500/50 disabled:opacity-50"
              onClick={() => void choose(candidate)}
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
              {busyKey === candidate.key && <Loader2 size={14} className="animate-spin text-accent-300" />}
            </button>
          ))}
        </div>
      )}

      <details className="mt-2 border-t border-ink-800 pt-2" data-testid={`photo-manual-search-${job.id}-${card.index}`}>
        <summary className="cursor-pointer text-xs font-semibold text-ink-300">Search the catalogue for this card</summary>
        <div className="mt-2 grid gap-2 sm:grid-cols-[1fr_6rem_7.5rem_auto]">
          <input
            className="field h-11 text-xs"
            placeholder="Card name"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            data-testid={`photo-manual-query-${job.id}-${card.index}`}
          />
          <input
            className="field h-11 text-xs"
            placeholder="Number"
            value={number}
            onChange={(event) => setNumber(event.target.value)}
            data-testid={`photo-manual-number-${job.id}-${card.index}`}
          />
          <select
            className="field h-11 text-xs"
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
            className="btn-secondary h-11 px-3 text-xs"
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
                onClick={() => void choose(result)}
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
                {busyKey === result.key && <Loader2 size={14} className="animate-spin text-accent-300" />}
              </button>
            ))}
          </div>
        )}
      </details>

      <MissingCardForm
        defaultLanguage={language}
        defaultName={card.parse?.nameQueries[0] ?? defaultCandidate?.name ?? ''}
        defaultNumber={card.parse?.number?.localId ?? ''}
        onSaved={(record) => chooseMissing(record)}
      />
    </div>
  );
}

function ReviewCardRow({
  job,
  card,
  defaultLanguage,
  onConfirmCard,
  onOpenCrop,
  openReviewRequest,
}: {
  job: PhotoJob;
  card: MultiScanCard;
  defaultLanguage: LanguageCode;
  onConfirmCard: (
    jobId: string,
    cardIndex: number,
    candidate: IdentifiedCard | null,
    confidence: CardDecision,
    options?: CardConfirmationOptions
  ) => Promise<void>;
  onOpenCrop: (jobId: string) => void;
  openReviewRequest?: OpenReviewRequest | null;
}) {
  const decision = decisionFor(job, card);
  const isBack = card.status === 'card-back' || card.cardKind === 'back';
  const detectionFailed = Boolean(
    card.detectionFailed || card.detectionSource === 'none' || (!card.cropDataUrl && card.candidates.length === 0 && !isBack)
  );
  const [showReview, setShowReview] = useState(!isBack && !detectionFailed && (decision.status === 'identified' || decision.uncertain));
  useEffect(() => {
    if (openReviewRequest && openReviewRequest.jobId === job.id && openReviewRequest.cardIndex === card.index) {
      setShowReview(true);
    }
  }, [openReviewRequest, job.id, card.index]);
  const candidate =
    card.candidates.find((item) => item.key === decision.candidateKey) ?? card.candidates[0] ?? null;
  const uncertain = decision.status === 'identified' || decision.uncertain;
  const needsReview = decision.status === 'needs-review';

  return (
    <div
      className="flex gap-3 border-t border-ink-800/80 pt-3 first:border-t-0 first:pt-0"
      data-testid={`photo-card-${job.id}-${card.index}`}
      data-card-status={card.status}
    >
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
          {uncertain ? (
            <span
              className="chip border-amber-400/45 bg-amber-400/10 text-amber-200"
              data-testid={`photo-status-badge-${job.id}-${card.index}`}
            >
              <AlertTriangle size={12} /> Uncertain · not in Cart
            </span>
          ) : needsReview ? (
            <span
              className="chip border-rose-400/40 bg-rose-400/10 text-rose-200"
              data-testid={`photo-status-badge-${job.id}-${card.index}`}
            >
              <AlertTriangle size={12} /> {isBack ? 'Card back' : 'Needs Review'}
            </span>
          ) : null}
          {(card.index > 0 || (job.result?.cards.length ?? 1) > 1) && (
            <span className="text-[10px] text-ink-500">
              Card {card.index + 1} of {job.result?.cards.length ?? 1} in this photo
            </span>
          )}
        </div>

        {isBack ? (
          <p className="mt-1 text-xs leading-relaxed text-ink-300">
            This is the back of a Pokémon card. It is not sent to front-face identification, and no card is guessed.
          </p>
        ) : detectionFailed ? (
          <>
            <h4 className="mt-1 text-sm font-bold leading-tight text-white">Card boundary not found</h4>
            <p className="mt-1 text-[11px] leading-relaxed text-amber-100/85" data-testid={`photo-reason-${job.id}-${card.index}`}>
              PokeScan could not find a reliable card outline in this photo. OCR did not run, so a carpet-only crop
              is never analyzed. Draw a crop around the card to identify it. The original photograph is kept.
            </p>
          </>
        ) : (
          <>
            {candidate ? (
              <>
                <h4
                  className="mt-1 text-sm font-bold leading-tight text-white"
                  data-testid={`photo-card-name-${job.id}-${card.index}`}
                >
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

            {uncertain ? (
              <p
                className="mt-1.5 text-[11px] leading-relaxed text-amber-100/85"
                data-testid={`photo-reason-${job.id}-${card.index}`}
              >
                {decision.reason ?? 'The exact printing is not fully established.'} No price is shown.
              </p>
            ) : needsReview ? (
              <p
                className="mt-1.5 text-[11px] leading-relaxed text-amber-100/85"
                data-testid={`photo-reason-${job.id}-${card.index}`}
              >
                {decision.reason ?? 'Check the candidates below or search the catalogue.'}
              </p>
            ) : (
              <p className="mt-1.5 text-[11px] leading-relaxed text-amber-100/85">
                Choose the exact card below. Only a confirmed printing is added to the Cart.
              </p>
            )}
          </>
        )}

        {!isBack && !detectionFailed && (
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
            <button
              type="button"
              className="btn-secondary min-h-[44px] px-3 text-xs"
              onClick={() => setShowReview((value) => !value)}
              data-testid={`photo-review-toggle-${job.id}-${card.index}`}
            >
              {showReview ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
              {showReview ? 'Hide choices' : uncertain ? 'Choose printing' : 'Review card'}
            </button>
          </div>
        )}

        {!isBack && !detectionFailed && showReview && (
          <ReviewPanel
            job={job}
            card={card}
            defaultLanguage={defaultLanguage}
            onConfirmCard={onConfirmCard}
          />
        )}
      </div>
    </div>
  );
}

function JobHeader({
  job,
  removable = true,
  onRemove,
  onRetry,
}: {
  job: PhotoJob;
  removable?: boolean;
  onRemove: (jobId: string) => void;
  onRetry: (jobId: string) => void;
}) {
  const chip = jobStatusChip(job);
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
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
        {removable && (
          <button
            type="button"
            className="btn-ghost min-h-[44px] min-w-[44px] px-2 text-xs text-ink-400 hover:text-rose-200"
            onClick={() => onRemove(job.id)}
            data-testid={`photo-job-remove-${job.id}`}
            aria-label={`Remove photo #${job.captureOrder} from the queue`}
          >
            <Trash2 size={15} />
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * Pending photos and Needs Review are two separate lists. Verified cards leave
 * this list: they are already in Cart and History. Uncertain cards stay here
 * with their photo and candidates until a person confirms the exact printing.
 */
export default function PhotoQueueList({
  jobs,
  defaultLanguage,
  onRemove,
  onRetry,
  onConfirmCard,
  onOpenCrop,
  openReviewRequest,
}: {
  jobs: PhotoJob[];
  defaultLanguage: LanguageCode;
  onRemove: (jobId: string) => void;
  onRetry: (jobId: string) => void;
  onConfirmCard: (
    jobId: string,
    cardIndex: number,
    candidate: IdentifiedCard | null,
    confidence: CardDecision,
    options?: CardConfirmationOptions
  ) => Promise<void>;
  onOpenCrop: (jobId: string) => void;
  openReviewRequest?: OpenReviewRequest | null;
}) {
  const pendingJobs = jobs.filter(isPendingJob);
  const reviewJobs = jobs.filter((job) => !isPendingJob(job) && jobNeedsReview(job));

  if (pendingJobs.length === 0 && reviewJobs.length === 0) {
    return (
      <div className="panel mt-4 px-5 py-7 text-center" data-testid="photo-queue-empty">
        <p className="text-sm font-semibold text-white">No pending photos or cards to review</p>
        <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-ink-400">
          Press the shutter to scan the next card. Verified cards enter the Cart and History automatically.
        </p>
      </div>
    );
  }

  return (
    <div className="mt-4 space-y-5" data-testid="photo-queue">
      {pendingJobs.length > 0 && (
        <section aria-label="Pending photos" data-testid="photo-pending-section">
          <div className="mb-2 flex items-end justify-between gap-3">
            <div>
              <p className="eyebrow">Pending photos</p>
              <h2 className="mt-0.5 text-lg font-bold tracking-tight text-white">Processing</h2>
            </div>
            <span className="chip">
              {pendingJobs.length} {pendingJobs.length === 1 ? 'photo' : 'photos'}
            </span>
          </div>
          <div className="space-y-3">
            {pendingJobs.map((job) => (
              <article
                key={job.id}
                className="panel p-3.5 sm:p-4"
                data-testid={`photo-job-${job.id}`}
                data-job-status={job.status}
              >
                <JobHeader job={job} onRemove={onRemove} onRetry={onRetry} />
                {job.status === 'captured' && (
                  <div className="mt-3 flex items-center gap-3">
                    <img
                      src={job.photo.dataUrl}
                      alt={`Photo #${job.captureOrder} waiting`}
                      className="h-16 w-12 rounded-lg border border-ink-700 object-cover"
                    />
                    <p className="text-xs text-ink-300">
                      Waiting for analysis. The photo is saved and will start automatically.
                    </p>
                  </div>
                )}
                {job.status === 'processing' && (
                  <div className="mt-3 flex items-center gap-3">
                    <img
                      src={job.photo.dataUrl}
                      alt={`Photo #${job.captureOrder} processing`}
                      className="h-16 w-12 rounded-lg border border-ink-700 object-cover"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="flex items-center gap-1.5 text-xs font-medium text-accent-200">
                        <Loader2 size={13} className="animate-spin" />
                        {job.progress?.message ?? 'Analyzing the photograph…'}
                      </p>
                      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-ink-800">
                        <div
                          className="h-full rounded-full bg-accent-400 transition-all"
                          style={{ width: `${Math.max(3, job.progress?.percent ?? 4)}%` }}
                        />
                      </div>
                      <p className="mt-1 text-[10px] text-ink-500">
                        You can take the next photo now. This photo keeps its own result.
                      </p>
                    </div>
                  </div>
                )}
                {job.status === 'failed' && (
                  <div className="mt-3 flex items-center gap-3">
                    <img
                      src={job.photo.dataUrl}
                      alt={`Photo #${job.captureOrder} failed`}
                      className="h-16 w-12 rounded-lg border border-ink-700 object-cover"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-semibold text-rose-200">This photograph could not be analyzed</p>
                      <p className="mt-0.5 text-[11px] leading-relaxed text-rose-200/80">
                        {(job.error ?? 'The scan failed. Try again.').replace(/^Error:\s*/i, '')} The photo is still
                        saved. Tap Retry.
                      </p>
                    </div>
                  </div>
                )}
              </article>
            ))}
          </div>
        </section>
      )}

      {reviewJobs.length > 0 && (
        <section aria-label="Needs Review" data-testid="photo-needs-review-section">
          <div className="mb-2 flex items-end justify-between gap-3">
            <div>
              <p className="eyebrow text-amber-200">Needs Review</p>
              <h2 className="mt-0.5 text-lg font-bold tracking-tight text-white">Confirm before adding</h2>
            </div>
            <span className="chip border-amber-400/40 bg-amber-400/10 text-amber-200">
              {reviewJobs.length} {reviewJobs.length === 1 ? 'photo' : 'photos'}
            </span>
          </div>
          <p className="mb-2 text-[11px] leading-relaxed text-ink-400">
            Uncertain cards never enter the Cart or verified totals. Choose the exact card to add it to the Cart
            automatically.
          </p>
          <div className="space-y-3">
            {reviewJobs.map((job) => {
              const cards = (job.result?.cards ?? []).filter((card) => {
                const decision = decisionFor(job, card);
                return !(decision.status === 'added' && !decision.uncertain && !decision.duplicate);
              });
              return (
                <article
                  key={job.id}
                  className="panel p-3.5 sm:p-4"
                  data-testid={`photo-job-${job.id}`}
                  data-job-status={job.status}
                >
                  <JobHeader job={job} onRemove={onRemove} onRetry={onRetry} />
                  <div className="mt-3 space-y-3">
                    {cards.length > 0 ? (
                      cards.map((card) => (
                        <ReviewCardRow
                          key={`${job.id}:${card.id}`}
                          job={job}
                          card={card}
                          defaultLanguage={defaultLanguage}
                          onConfirmCard={onConfirmCard}
                          onOpenCrop={onOpenCrop}
                          openReviewRequest={openReviewRequest}
                        />
                      ))
                    ) : (
                      <p className="text-xs text-ink-300">
                        No card face was found in this photo. Remove it, or open the crop editor and draw the card.
                      </p>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
