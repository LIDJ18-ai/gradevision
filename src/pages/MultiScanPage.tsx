import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ExternalLink,
  History,
  Layers,
  Loader2,
  RefreshCw,
  ScanLine,
  Search,
  ShieldCheck,
  ShoppingCart,
  XCircle,
} from 'lucide-react';
import type {
  ConditionCode,
  IdentifiedCard,
  LanguageCode,
  MultiScanCard,
  MultiScanProgress,
  MultiScanResult,
  PhotoInput,
  PriceReference,
  ScanRecord,
  VariantOption,
} from '@/types';
import { CONDITION_BY_CODE, CONDITIONS, LANGUAGES, languageLabel } from '@/data/languages';
import { calculateBuyingPrice, parsePercentageInput } from '@/lib/calculator';
import { enrichCardWithCardmarket } from '@/lib/cardmarketEnrich';
import { makeBulkEntry, makeBulkSession, pickDefaultVariant, putBulkSession } from '@/lib/bulkScan';
import { makeBuyingListItem, putBuyingListItem } from '@/lib/buyingList';
import { cardNumberLabel, formatDateTime, formatEur, formatPercent } from '@/lib/format';
import { putScan } from '@/lib/history';
import { analyzeSinglePhoto } from '@/lib/multiScan';
import { searchCatalogueManual } from '@/lib/identify';
import {
  cardmarketProductUrl,
  cardmarketReferenceFor,
  cardmarketSearchUrl,
} from '@/lib/pricing';
import { loadPreferences, savePreferences } from '@/lib/preferences';
import { rarityDisplay } from '@/lib/rarity';
import { variantLabel } from '@/lib/variants';

const ACTIVE_SESSION_KEY = 'pokescan:bulk-active:v1';
const PERCENT_PRESETS = [70, 75, 80, 85, 90];
const CROP_WIDTH = 630;
const CROP_HEIGHT = 880;

interface Selection {
  candidateKey: string | null;
  variantId: string | null;
  condition: ConditionCode;
}

interface MultiScanPageProps {
  photo: PhotoInput;
  onRetake: () => void;
  onOpenBulkScan: () => void;
}

function validPercent(input: string): number | null {
  const parsed = parsePercentageInput(input);
  return parsed != null && parsed > 0 && parsed <= 100 ? parsed : null;
}

function newRecordId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `scan-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function priceDetails(
  candidate: IdentifiedCard | null,
  variantId: string | null,
  finishHint: MultiScanCard['finishHint'],
  percent: number | null,
  condition: ConditionCode
): {
  variant: VariantOption | null;
  trend: number | null;
  low: number | null;
  referenceAmount: number | null;
  buying: number | null;
} {
  if (!candidate) return { variant: null, trend: null, low: null, referenceAmount: null, buying: null };
  const variant =
    candidate.variants.find((option) => option.id === variantId) ??
    pickDefaultVariant(candidate, finishHint?.finish ?? null);
  if (!variant) return { variant: null, trend: null, low: null, referenceAmount: null, buying: null };
  const conditionDef = CONDITION_BY_CODE[condition] ?? CONDITION_BY_CODE.NM;
  const reference = cardmarketReferenceFor(variant, candidate.language, conditionDef);
  const trend = variant.cardmarketGuide?.trend ?? variant.guideTrend ?? null;
  const low = variant.cardmarketGuide?.low ?? variant.guideLow ?? null;
  const buying = reference && percent != null ? calculateBuyingPrice(reference.amountEur, percent) : null;
  return {
    variant,
    trend,
    low,
    referenceAmount: reference?.amountEur ?? null,
    buying,
  };
}

function PassDetails({ card }: { card: MultiScanCard }) {
  const sections: Array<{ title: string; lines: string[]; timing?: number }> = [
    { title: 'Pass 1 · Card detection', lines: card.passLog.detection, timing: card.passTimingsMs.detect },
    { title: 'Pass 2 · Enhancement & crops', lines: card.passLog.enhancement, timing: card.passTimingsMs.enhance },
    { title: 'Pass 3 · OCR', lines: card.passLog.ocr, timing: card.passTimingsMs.ocr },
    { title: 'Pass 4 · Artwork analysis', lines: card.passLog.artwork },
    { title: 'Pass 5 · Catalogue matching', lines: card.passLog.catalogue, timing: card.passTimingsMs.catalogue },
    { title: 'Pass 6 · Verification', lines: card.passLog.verification, timing: card.passTimingsMs.verify },
  ];
  return (
    <details className="rounded-xl border border-ink-700/70 bg-ink-950/40 px-3 py-2.5 text-xs text-ink-300">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 font-semibold text-ink-200">
        <span className="inline-flex items-center gap-2">
          <ShieldCheck size={14} className="text-accent-400" />
          6-pass analysis details
        </span>
        <span className="num text-[11px] font-normal text-ink-400">{card.processingMs} ms</span>
      </summary>
      <div className="mt-3 space-y-3">
        {sections.map((section) => (
          <div key={section.title}>
            <p className="text-[11px] font-bold uppercase tracking-wide text-accent-300">
              {section.title}
              {section.timing != null && section.timing > 0 ? ` · ${section.timing} ms` : ''}
            </p>
            <ul className="mt-1 space-y-1">
              {section.lines.length === 0 ? (
                <li className="text-ink-500">No notes for this pass.</li>
              ) : (
                section.lines.map((line, index) => (
                  <li key={`${section.title}-${index}`} className="break-words leading-relaxed text-ink-300">
                    {line}
                  </li>
                ))
              )}
            </ul>
          </div>
        ))}
        {card.reading && (
          <div>
            <p className="text-[11px] font-bold uppercase tracking-wide text-accent-300">Raw OCR reading</p>
            <p className="mt-1 whitespace-pre-wrap break-words rounded-lg bg-ink-900/70 p-2 font-mono text-[11px] text-ink-400">
              {card.reading.topText.trim() || '(no title text)'}
              {'\n---\n'}
              {card.reading.bottomText.trim() || '(no bottom text)'}
            </p>
          </div>
        )}
      </div>
    </details>
  );
}

function CardDebug({ card }: { card: MultiScanCard }) {
  return (
    <div className="space-y-3">
      {card.warnings.length > 0 && (
        <ul className="space-y-1.5">
          {card.warnings.map((warning, index) => (
            <li
              key={index}
              className="flex items-start gap-2 rounded-lg border border-amber-400/20 bg-amber-400/[0.06] px-2.5 py-2 text-[11px] leading-relaxed text-amber-100"
            >
              <AlertTriangle size={13} className="mt-0.5 shrink-0 text-amber-300" />
              <span>{warning}</span>
            </li>
          ))}
        </ul>
      )}
      {card.conflicts.length > 0 && (
        <ul className="space-y-1.5">
          {card.conflicts.map((conflict, index) => (
            <li
              key={index}
              className="rounded-lg border border-rose-400/20 bg-rose-400/[0.06] px-2.5 py-2 text-[11px] leading-relaxed text-rose-100"
            >
              Conflict: {conflict}
            </li>
          ))}
        </ul>
      )}
      <p className="text-[11px] text-ink-500">
        Detected at {card.angleDeg}° rotation · processed in {card.processingMs} ms
        {card.angleDeg !== 0 ? ' (perspective corrected)' : ''}
      </p>
      <PassDetails card={card} />
    </div>
  );
}

function ManualSearch({
  card,
  defaultOpen,
  onChoose,
  busyKey,
}: {
  card: MultiScanCard;
  defaultOpen: boolean;
  onChoose: (candidate: IdentifiedCard) => void;
  busyKey: string | null;
}) {
  // Manual search is independent of the failed scan: it starts in English
  // regardless of what OCR guessed. The user can change the language here.
  const [query, setQuery] = useState('');
  const [number, setNumber] = useState('');
  const [language, setLanguage] = useState<LanguageCode>('en');
  const [results, setResults] = useState<IdentifiedCard[]>([]);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [searched, setSearched] = useState(false);

  const runSearch = async () => {
    if (!query.trim() && !number.trim()) {
      setError('Type a card name, a collector number, or both.');
      return;
    }
    setSearching(true);
    setError(null);
    try {
      const found = await searchCatalogueManual(query, number, language);
      setResults(found);
      setSearched(true);
      if (found.length === 0) setError('No catalogue card matched that name and number in this language.');
    } catch (searchError) {
      setError(searchError instanceof Error ? searchError.message : 'The catalogue search failed.');
    } finally {
      setSearching(false);
    }
  };

  return (
    <details open={defaultOpen} className="rounded-xl border border-ink-700/70 bg-ink-950/40 px-3 py-2.5">
      <summary className="flex cursor-pointer list-none items-center gap-2 text-xs font-semibold text-ink-200">
        <Search size={14} className="text-accent-400" />
        Search the card catalogue instead
      </summary>
      <div className="mt-3 space-y-2.5">
        <div className="grid gap-2 sm:grid-cols-[1fr_110px_120px]">
          <input
            className="field h-9 py-1.5 text-sm"
            placeholder="Pokémon name"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void runSearch();
            }}
            aria-label="Card name for manual search"
            data-testid={`manual-name-${card.index}`}
          />
          <input
            className="field num h-9 py-1.5 text-sm"
            placeholder="Number"
            value={number}
            onChange={(event) => setNumber(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void runSearch();
            }}
            aria-label="Collector number for manual search"
            data-testid={`manual-number-${card.index}`}
          />
          <select
            className="field h-9 py-1.5 text-sm"
            value={language}
            onChange={(event) => setLanguage(event.target.value as LanguageCode)}
            aria-label="Catalogue language for manual search"
          >
            {LANGUAGES.filter((item) => item.tcgdex).map((item) => (
              <option key={item.code} value={item.code}>
                {item.label}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="btn-secondary h-9 px-3 py-1.5 text-xs"
            onClick={() => void runSearch()}
            disabled={searching}
            data-testid={`manual-search-${card.index}`}
          >
            {searching ? <Loader2 size={14} className="animate-spin" /> : <Search size={14} />}
            {searching ? 'Searching…' : 'Search catalogue'}
          </button>
          {searched && results.length > 0 && (
            <span className="text-[11px] text-ink-400">{results.length} results — choose the exact printing:</span>
          )}
        </div>
        {error && <p className="text-xs text-amber-300">{error}</p>}
        {results.length > 0 && (
          <div className="max-h-64 space-y-1.5 overflow-y-auto pr-1">
            {results.map((result) => {
              const busy = busyKey === result.key;
              return (
                <button
                  key={result.key}
                  type="button"
                  onClick={() => onChoose(result)}
                  disabled={busy}
                  className="flex w-full items-center justify-between gap-2 rounded-lg border border-ink-700 bg-ink-900/70 px-2.5 py-2 text-left text-xs transition-colors hover:border-accent-500/40 hover:bg-ink-800 disabled:opacity-60"
                  data-testid={`manual-result-${card.index}-${result.id}`}
                >
                  <span className="min-w-0">
                    <span className="block truncate font-semibold text-white">{result.name}</span>
                    <span className="block truncate text-[11px] text-ink-400">
                      {result.setName} · {cardNumberLabel(result.localId, result.setOfficial, result.setTotal)} ·{' '}
                      {languageLabel(result.language)}
                    </span>
                  </span>
                  <span className="shrink-0 text-accent-300">{busy ? 'Loading…' : 'Use this card'}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </details>
  );
}

function CardCandidateRow({
  card,
  candidate,
  selected,
  onChoose,
  busy,
}: {
  card: MultiScanCard;
  candidate: IdentifiedCard;
  selected: boolean;
  onChoose: () => void;
  busy: boolean;
}) {
  return (
    <div
      className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-xs ${
        selected ? 'border-accent-500/50 bg-accent-500/[0.08]' : 'border-ink-700 bg-ink-900/60'
      }`}
    >
      <div className="min-w-0 flex-1">
        <p className="truncate font-semibold text-white">{candidate.name}</p>
        <p className="mt-0.5 truncate text-[11px] text-ink-400">
          {candidate.setName} · {cardNumberLabel(candidate.localId, candidate.setOfficial, candidate.setTotal)} ·{' '}
          {languageLabel(candidate.language)}
        </p>
      </div>
      <button
        type="button"
        className="btn-secondary h-8 shrink-0 px-2.5 py-1 text-[11px]"
        onClick={onChoose}
        disabled={busy || selected}
        data-testid={`choose-${card.index}-${candidate.id}`}
      >
        {busy ? <Loader2 size={13} className="animate-spin" /> : selected ? <Check size={13} /> : null}
        {selected ? 'Selected' : busy ? 'Loading…' : 'Use this card'}
      </button>
    </div>
  );
}

function MultiCardItem({
  card,
  selection,
  status,
  percent,
  percentageInput,
  cardCount,
  busyKey,
  onChoose,
  onVariantChange,
  onConditionChange,
  onPercentageChange,
  onSaveHistory,
  onAddBuying,
  onAddAndNext,
}: {
  card: MultiScanCard;
  selection: Selection | undefined;
  status: MultiScanCard['status'];
  percent: number | null;
  percentageInput: string;
  cardCount: number;
  busyKey: string | null;
  onChoose: (card: MultiScanCard, candidate: IdentifiedCard) => void;
  onVariantChange: (card: MultiScanCard, variantId: string) => void;
  onConditionChange: (card: MultiScanCard, condition: ConditionCode) => void;
  onPercentageChange: (value: string) => void;
  onSaveHistory: (card: MultiScanCard) => Promise<boolean>;
  onAddBuying: (card: MultiScanCard) => Promise<boolean>;
  onAddAndNext?: (card: MultiScanCard) => Promise<boolean>;
}) {
  const [addState, setAddState] = useState<'idle' | 'saving' | 'added'>('idle');
  // High-confidence matches are accepted automatically. Only unclear cards need a choice.
  const acceptedStatus = status === 'confirmed' || status === 'verified';
  const chosenKey = selection?.candidateKey ?? (status === 'verified' ? card.selectedKey : null);
  const chosen =
    acceptedStatus && chosenKey
      ? card.candidates.find((candidate) => candidate.key === chosenKey) ?? card.candidates[0] ?? null
      : null;
  const preview =
    chosen ??
    (card.autoKey ? card.candidates.find((candidate) => candidate.key === card.autoKey) : null) ??
    card.candidates[0] ??
    null;
  const actualConfirmed = acceptedStatus && chosen != null;
  const condition: ConditionCode = selection?.condition ?? 'NM';
  const conditionDef = CONDITION_BY_CODE[condition] ?? CONDITION_BY_CODE.NM;
  const price =
    actualConfirmed && chosen
      ? priceDetails(chosen, selection?.variantId ?? null, card.finishHint, percent, condition)
      : null;
  const variant = price?.variant ?? null;
  const visibleCandidates = card.candidates.slice(0, 3);
  const moreCandidates = card.candidates.slice(3, 8);
  const productUrl = chosen ? cardmarketProductUrl(variant?.cardmarketProductId) : null;
  const cardmarketUrl = chosen ? productUrl ?? cardmarketSearchUrl(chosen.name) : null;

  useEffect(() => {
    setAddState('idle');
  }, [card.id, variant?.id, condition, percent, price?.buying]);

  const handleAdd = async () => {
    setAddState('saving');
    const ok = await onAddBuying(card);
    setAddState(ok ? 'added' : 'idle');
  };

  const handleAddAndNext = async () => {
    if (!onAddAndNext) return;
    setAddState('saving');
    const ok = await onAddAndNext(card);
    setAddState(ok ? 'added' : 'idle');
  };

  const stateLabel = actualConfirmed
    ? 'Identified card'
    : status === 'card-back'
        ? 'Card back'
        : status === 'needs-review'
        ? 'Check this card'
        : status === 'unidentified'
          ? 'Card not identified'
          : status === 'error'
            ? 'Card could not be read'
            : 'Reading card';

  return (
    <article
      className="panel overflow-hidden p-4 sm:p-5"
      data-testid={`multi-card-${card.index}`}
      data-status={status}
      data-card-name={chosen?.name ?? preview?.name ?? ''}
      data-card-id={chosen?.id ?? preview?.id ?? ''}
    >
      <div className="flex gap-4">
        <div className="relative w-28 shrink-0 sm:w-36">
          <img
            src={card.cropDataUrl}
            alt={`Detected card ${card.index + 1}`}
            className="aspect-[63/88] w-full rounded-xl border border-ink-600 bg-ink-800 object-cover shadow-xl"
            data-testid={`multi-crop-${card.index}`}
          />
          {cardCount > 1 && (
            <span className="absolute left-2 top-2 flex h-7 w-7 items-center justify-center rounded-lg border border-accent-400/70 bg-ink-950/90 text-xs font-bold text-accent-300">
              {card.index + 1}
            </span>
          )}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="eyebrow">{stateLabel}</p>
            {actualConfirmed && (
              <span
                className="inline-flex items-center gap-1 rounded-full border border-accent-500/30 bg-accent-500/10 px-2 py-0.5 text-[10px] font-semibold text-accent-300"
                data-testid={`multi-status-${card.index}`}
              >
                <CheckCircle2 size={11} /> Confirmed
              </span>
            )}
            {!actualConfirmed && status === 'needs-review' && (
              <span
                className="inline-flex items-center gap-1 rounded-full border border-amber-400/30 bg-amber-400/10 px-2 py-0.5 text-[10px] font-semibold text-amber-200"
                data-testid={`multi-status-${card.index}`}
              >
                <AlertTriangle size={11} /> Needs review
              </span>
            )}
            {!actualConfirmed && (status === 'unidentified' || status === 'error') && (
              <span
                className="inline-flex items-center gap-1 rounded-full border border-rose-400/30 bg-rose-400/10 px-2 py-0.5 text-[10px] font-semibold text-rose-200"
                data-testid={`multi-status-${card.index}`}
              >
                <XCircle size={11} /> {status === 'error' ? 'Unreadable' : 'Not identified'}
              </span>
            )}
            {status === 'card-back' && (
              <span
                className="inline-flex items-center gap-1 rounded-full border border-sky-400/30 bg-sky-400/10 px-2 py-0.5 text-[10px] font-semibold text-sky-200"
                data-testid={`multi-status-${card.index}`}
              >
                <AlertTriangle size={11} /> Card back · not identified
              </span>
            )}
            {card.partial && (
              <span
                className="inline-flex items-center gap-1 rounded-full border border-sky-400/30 bg-sky-400/10 px-2 py-0.5 text-[10px] font-semibold text-sky-200"
                data-testid={`multi-partial-${card.index}`}
              >
                Partially visible
              </span>
            )}
          </div>
          {card.partial && (
            <p className="mt-1 text-[11px] leading-relaxed text-sky-200/80" data-testid={`multi-partial-note-${card.index}`}>
              Only part of this card is visible. Missing text and numbers are not guessed — check the match or retake the photo.
            </p>
          )}
          <h2
            className="mt-1 text-xl font-extrabold tracking-tight text-white sm:text-2xl"
            data-testid={`multi-name-${card.index}`}
          >
            {actualConfirmed
              ? chosen!.name
              : status === 'card-back'
                ? 'Card back'
                : status === 'error'
                  ? 'Could not read this card'
                  : preview
                    ? preview.name
                    : 'No match yet'}
          </h2>
          {status === 'card-back' && (
            <p className="mt-1 text-xs leading-relaxed text-ink-300">
              This is the back of a Pokémon card. It is not sent to front-face identification, and no card is guessed.
            </p>
          )}
          {preview && (
            <p className="mt-0.5 text-sm text-ink-300" data-testid={`multi-set-${card.index}`}>
              {preview.setName} · {cardNumberLabel(preview.localId, preview.setOfficial, preview.setTotal)}
            </p>
          )}
          {preview && (
            <p className="mt-1 text-xs text-ink-400">
              {languageLabel(preview.language)} · {rarityDisplay(preview)}
            </p>
          )}
        </div>
      </div>

      {!actualConfirmed && status !== 'verified' && status !== 'card-back' && (
        <div className="mt-4 space-y-3">
          <p className="text-sm leading-relaxed text-ink-300">
            {status === 'error'
              ? 'Search for this card below. You can reuse the same photo.'
              : status === 'unidentified'
                ? 'PokeScan is not sure which card this is. Search or pick the card below.'
                : 'Choose the correct card below before you continue.'}
          </p>
          {visibleCandidates.length > 0 && (
            <div className="space-y-1.5">
              {visibleCandidates.map((candidate) => (
                <CardCandidateRow
                  key={candidate.key}
                  card={card}
                  candidate={candidate}
                  selected={false}
                  onChoose={() => onChoose(card, candidate)}
                  busy={busyKey === `${card.id}:${candidate.key}`}
                />
              ))}
            </div>
          )}
          {moreCandidates.length > 0 && (
            <details className="rounded-xl border border-ink-700/70 bg-ink-950/40 px-3 py-2.5">
              <summary className="cursor-pointer text-xs font-semibold text-ink-200">
                Show {moreCandidates.length} more matches
              </summary>
              <div className="mt-2 space-y-1.5">
                {moreCandidates.map((candidate) => (
                  <CardCandidateRow
                    key={candidate.key}
                    card={card}
                    candidate={candidate}
                    selected={false}
                    onChoose={() => onChoose(card, candidate)}
                    busy={busyKey === `${card.id}:${candidate.key}`}
                  />
                ))}
              </div>
            </details>
          )}
          <ManualSearch
            card={card}
            defaultOpen={status === 'unidentified' || status === 'error'}
            onChoose={(candidate) => onChoose(card, candidate)}
            busyKey={busyKey}
          />
        </div>
      )}

      {actualConfirmed && chosen && variant && price && (
        <>
          {chosen.variants.length > 1 && (
            <label className="mt-4 flex items-center justify-between gap-3 text-xs text-ink-300">
              <span className="font-semibold text-ink-200">Printing</span>
              <select
                className="field h-9 max-w-[65%] py-1.5 text-xs"
                value={variant.id}
                onChange={(event) => onVariantChange(card, event.target.value)}
                data-testid={`multi-variant-${card.index}`}
              >
                {chosen.variants.map((option) => (
                  <option key={option.id} value={option.id}>
                    {variantLabel(option)}
                    {option.guideTrend != null || option.guideLow != null
                      ? ` — ${formatEur(option.guideTrend ?? option.guideLow ?? 0)}`
                      : ''}
                  </option>
                ))}
              </select>
            </label>
          )}

          <div className="mt-4">
            <p className="label">Condition</p>
            <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-6" role="group" aria-label="Card condition">
              {CONDITIONS.map((option) => {
                const active = condition === option.code;
                return (
                  <button
                    key={option.code}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onConditionChange(card, option.code)}
                    data-testid={`condition-${card.index}-${option.code}`}
                    className={`rounded-xl border px-1.5 py-2 text-center transition-colors ${
                      active
                        ? 'border-accent-400 bg-accent-400 text-ink-950'
                        : 'border-ink-600 bg-ink-900/60 text-ink-100 hover:border-ink-400'
                    }`}
                  >
                    <span className="block text-sm font-extrabold">{option.code}</span>
                    <span
                      className={`mt-0.5 block text-[10px] leading-tight ${
                        active ? 'text-ink-950/80' : 'text-ink-400'
                      }`}
                    >
                      {option.label}
                    </span>
                  </button>
                );
              })}
            </div>
            <p className="mt-2 text-[11px] leading-relaxed text-amber-100/80" data-testid={`condition-note-${card.index}`}>
              Cardmarket Price Guide is not condition-specific, so the card value stays the same when you change
              condition. A condition-specific Lowest Listing is not connected yet. Your condition ({conditionDef.label})
              is saved with the card.
            </p>
          </div>

          <div className="mt-4 rounded-2xl border border-ink-700 bg-ink-950/45 p-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="label">Card value · Trend</p>
                <p
                  className="num text-2xl font-extrabold tracking-tight text-white"
                  data-testid={`multi-card-value-${card.index}`}
                >
                  {price.referenceAmount != null ? formatEur(price.referenceAmount) : '—'}
                </p>
              </div>
              <div className="text-right">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-400">
                  Low · price guide
                </p>
                <p
                  className="num mt-1 text-base font-bold text-ink-200"
                  data-testid={`multi-guide-low-${card.index}`}
                >
                  {price.low != null ? formatEur(price.low) : 'Not available'}
                </p>
              </div>
            </div>
            <p className="mt-1 text-[11px] leading-relaxed text-ink-400">
              Cardmarket Price Guide values (Trend and Low). They are not a Lowest Listing and are not split by
              language or condition.
            </p>

            <div className="mt-4">
              <p className="label">Buying percentage</p>
              <div className="grid grid-cols-5 gap-1.5">
                {PERCENT_PRESETS.map((preset) => {
                  const active = percent === preset;
                  return (
                    <button
                      key={preset}
                      type="button"
                      aria-pressed={active}
                      onClick={() => onPercentageChange(String(preset))}
                      data-testid={`multi-percent-${card.index}-${preset}`}
                      className={`num rounded-xl border py-2 text-sm font-bold transition-colors ${
                        active
                          ? 'border-accent-400 bg-accent-400 text-ink-950'
                          : 'border-ink-600 bg-ink-900/60 text-ink-100 hover:border-ink-400 hover:bg-ink-700'
                      }`}
                    >
                      {preset}%
                    </button>
                  );
                })}
              </div>
              <div className="mt-2 flex items-center gap-2">
                <label htmlFor={`multi-percentage-${card.index}`} className="text-xs text-ink-400">
                  Custom %
                </label>
                <input
                  id={`multi-percentage-${card.index}`}
                  className="field num h-9 w-24 py-1.5 text-center text-sm"
                  inputMode="decimal"
                  value={percentageInput}
                  onChange={(event) => onPercentageChange(event.target.value)}
                  autoComplete="off"
                  data-testid={`multi-percentage-${card.index}`}
                />
                <span className="text-xs text-ink-400">%</span>
              </div>
              {percent == null && (
                <p role="alert" className="mt-1.5 text-xs text-amber-200">
                  Enter a percentage from 1 to 100, for example 82.5.
                </p>
              )}
            </div>

            <div className="mt-4 rounded-xl border border-accent-500/25 bg-accent-500/[0.07] p-4">
              <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-accent-200/80">
                Buying price
              </p>
              <p
                className={`num mt-1 text-3xl font-extrabold tracking-tight ${
                  price.buying != null ? 'text-white' : 'text-ink-500'
                }`}
                data-testid={`multi-buying-${card.index}`}
              >
                {price.buying != null ? formatEur(price.buying) : '—'}
              </p>
              <p className="mt-1 text-xs text-ink-300" data-testid={`multi-buying-formula-${card.index}`}>
                {price.referenceAmount != null && percent != null && price.buying != null
                  ? `${formatPercent(percent)} of ${formatEur(price.referenceAmount)} card value`
                  : 'Waiting for a valid card value and percentage'}
              </p>
            </div>

            {price.referenceAmount == null && (
              <p
                role="status"
                className="mt-3 rounded-lg border border-amber-400/20 bg-amber-400/[0.07] px-3 py-2 text-xs leading-relaxed text-amber-100/85"
                data-testid={`multi-no-price-${card.index}`}
              >
                No verified Cardmarket price is available for this printing. No price is shown as zero.
              </p>
            )}
          </div>

          {onAddAndNext ? (
            <div className="mt-4 space-y-2">
              <button
                type="button"
                className="btn-primary min-h-[54px] w-full text-base"
                onClick={() => void handleAddAndNext()}
                disabled={price.referenceAmount == null || price.buying == null || addState !== 'idle'}
                data-testid={`multi-add-next-${card.index}`}
              >
                {addState === 'saving' ? (
                  <Loader2 size={18} className="animate-spin" />
                ) : (
                  <ScanLine size={18} />
                )}
                {addState === 'saving' ? 'Adding…' : 'Add and scan next'}
              </button>
              <div className="grid gap-2 sm:grid-cols-2">
                <button
                  type="button"
                  className="btn-secondary min-h-[44px]"
                  onClick={() => void handleAdd()}
                  disabled={price.referenceAmount == null || price.buying == null || addState !== 'idle'}
                  data-testid={`multi-add-buying-${card.index}`}
                >
                  {addState === 'added' ? <Check size={15} /> : <ShoppingCart size={15} />}
                  {addState === 'added' ? 'Added to buying list' : 'Add to list only'}
                </button>
                <button
                  type="button"
                  className="btn-secondary min-h-[44px]"
                  onClick={() => void onSaveHistory(card)}
                  data-testid={`multi-save-history-${card.index}`}
                >
                  <History size={15} />
                  Save to history
                </button>
              </div>
            </div>
          ) : (
            <div className="mt-4 grid gap-2 sm:grid-cols-2">
              <button
                type="button"
                className="btn-primary min-h-[48px]"
                onClick={() => void handleAdd()}
                disabled={price.referenceAmount == null || price.buying == null || addState !== 'idle'}
                data-testid={`multi-add-buying-${card.index}`}
              >
                {addState === 'saving' ? (
                  <Loader2 size={16} className="animate-spin" />
                ) : addState === 'added' ? (
                  <Check size={16} />
                ) : (
                  <ShoppingCart size={16} />
                )}
                {addState === 'saving'
                  ? 'Adding…'
                  : addState === 'added'
                    ? 'Added to buying list'
                    : 'Add to buying list'}
              </button>
              <button
                type="button"
                className="btn-secondary min-h-[48px]"
                onClick={() => void onSaveHistory(card)}
                data-testid={`multi-save-history-${card.index}`}
              >
                <History size={15} />
                Save to history
              </button>
            </div>
          )}

          <details className="panel-soft mt-4 px-3 py-2.5" data-testid={`multi-details-${card.index}`}>
            <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-xs font-semibold text-ink-200">
              <span>Card details, other matches and scan data</span>
              <ChevronDown size={15} className="shrink-0 text-ink-400" />
            </summary>
            <div className="mt-3 space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                {cardmarketUrl && (
                  <a
                    href={cardmarketUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn-secondary h-9 px-3 py-1.5 text-xs"
                    data-testid={`multi-open-cardmarket-${card.index}`}
                    title={productUrl ? `Cardmarket product #${variant.cardmarketProductId}` : 'Cardmarket name search'}
                  >
                    {productUrl ? 'Open Cardmarket' : 'Search Cardmarket'}
                    <ExternalLink size={13} />
                  </a>
                )}
                <span className="text-[11px] text-ink-400">
                  {variantLabel(variant)} · {languageLabel(chosen.language)} · {rarityDisplay(chosen)}
                </span>
              </div>
              <div>
                <p className="mb-1.5 text-xs font-semibold text-white">Not this card? Choose another match</p>
                <div className="space-y-1.5">
                  {card.candidates.slice(0, 5).map((candidate) => (
                    <CardCandidateRow
                      key={candidate.key}
                      card={card}
                      candidate={candidate}
                      selected={candidate.key === chosen.key}
                      onChoose={() => onChoose(card, candidate)}
                      busy={busyKey === `${card.id}:${candidate.key}`}
                    />
                  ))}
                </div>
              </div>
              <ManualSearch
                card={card}
                defaultOpen={false}
                onChoose={(candidate) => onChoose(card, candidate)}
                busyKey={busyKey}
              />
              <CardDebug card={card} />
            </div>
          </details>
        </>
      )}

      {!actualConfirmed && status !== 'verified' && (
        <details className="panel-soft mt-3 px-3 py-2.5">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-xs font-semibold text-ink-200">
            <span>Scan details</span>
            <ChevronDown size={15} className="shrink-0 text-ink-400" />
          </summary>
          <div className="mt-3">
            <CardDebug card={card} />
          </div>
        </details>
      )}
    </article>
  );
}

export default function MultiScanPage({ photo, onRetake, onOpenBulkScan }: MultiScanPageProps) {
  const [result, setResult] = useState<MultiScanResult | null>(null);
  const [progress, setProgress] = useState<MultiScanProgress>({
    stage: 'detect',
    cardIndex: -1,
    cardCount: 0,
    message: 'Starting one-photo analysis…',
    percent: 0,
  });
  const [error, setError] = useState<string | null>(null);
  const [selections, setSelections] = useState<Record<string, Selection>>({});
  const [percentageInput, setPercentageInput] = useState(() => loadPreferences().percentageInput);
  const [defaultCondition] = useState<ConditionCode>(() => loadPreferences().condition ?? 'NM');
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [showOverlay, setShowOverlay] = useState(false);
  const [showDebug, setShowDebug] = useState(() => {
    if (typeof window === 'undefined') return false;
    const value = new URLSearchParams(window.location.search).get('debug');
    return value === '1' || value === 'detect';
  });
  const runIdRef = useRef(0);

  const percent = validPercent(percentageInput);

  const initialSelections = useCallback(
    (next: MultiScanResult): Record<string, Selection> => {
      const map: Record<string, Selection> = {};
      for (const card of next.cards) {
        const chosen =
          card.status === 'verified' && card.selectedKey
            ? card.candidates.find((candidate) => candidate.key === card.selectedKey) ?? null
            : null;
        map[card.id] = {
          candidateKey: chosen?.key ?? null,
          variantId: chosen ? pickDefaultVariant(chosen, card.finishHint?.finish ?? null)?.id ?? null : null,
          condition: defaultCondition,
        };
      }
      return map;
    },
    [defaultCondition]
  );

  useEffect(() => {
    const runId = ++runIdRef.current;
    setResult(null);
    setError(null);
    setNotice(null);
    setSelections({});
    setBusyKey(null);
    let cancelled = false;
    analyzeSinglePhoto(photo, {
      onProgress: (nextProgress) => {
        if (!cancelled && runIdRef.current === runId) setProgress(nextProgress);
      },
    })
      .then((next) => {
        if (cancelled || runIdRef.current !== runId) return;
        setResult(next);
        setSelections(initialSelections(next));
        setProgress({
          stage: 'complete',
          cardIndex: -1,
          cardCount: next.cards.length,
          message: `Analyzed ${next.cards.length} ${next.cards.length === 1 ? 'card' : 'cards'} in ${(next.totalMs / 1000).toFixed(1)} s.`,
          percent: 100,
        });
      })
      .catch((analysisError: unknown) => {
        if (cancelled || runIdRef.current !== runId) return;
        setError(
          analysisError instanceof Error
            ? analysisError.message
            : 'The photo could not be analyzed. Check your connection and try again.'
        );
      });
    return () => {
      cancelled = true;
    };
  }, [photo, initialSelections]);

  const updateCard = useCallback((cardId: string, updater: (card: MultiScanCard) => MultiScanCard) => {
    setResult((previous) =>
      previous
        ? { ...previous, cards: previous.cards.map((card) => (card.id === cardId ? updater(card) : card)) }
        : previous
    );
  }, []);

  const confirmWithCandidate = useCallback(
    (card: MultiScanCard, candidate: IdentifiedCard) => {
      const nextVariantId = pickDefaultVariant(candidate, card.finishHint?.finish ?? null)?.id ?? null;
      updateCard(card.id, (current) => ({
        ...current,
        status: 'confirmed',
        selectedKey: candidate.key,
        candidates: current.candidates.some((item) => item.key === candidate.key)
          ? current.candidates.map((item) => (item.key === candidate.key ? candidate : item))
          : [candidate, ...current.candidates].slice(0, 8),
      }));
      setSelections((previous) => ({
        ...previous,
        [card.id]: {
          candidateKey: candidate.key,
          variantId: nextVariantId,
          condition: previous[card.id]?.condition ?? defaultCondition,
        },
      }));
    },
    [defaultCondition, updateCard]
  );

  const handleChoose = useCallback(
    async (card: MultiScanCard, candidate: IdentifiedCard) => {
      if (!result) return;
      const key = `${card.id}:${candidate.key}`;
      setBusyKey(key);
      setError(null);
      try {
        // Manual search results are not price-enriched yet. Verified card
        // candidates already carry their Cardmarket mapping; enrich only once.
        const needsEnrichment = !candidate.variants.some((variant) => variant.cardmarketGuide);
        const enriched = needsEnrichment ? await enrichCardWithCardmarket(candidate) : candidate;
        confirmWithCandidate(card, enriched);
        setNotice(`Card ${card.index + 1} confirmed as ${enriched.name} · ${enriched.setName}.`);
      } catch (chooseError) {
        setError(chooseError instanceof Error ? chooseError.message : 'That match could not be confirmed.');
      } finally {
        setBusyKey(null);
      }
    },
    [result, confirmWithCandidate]
  );

  const handleVariantChange = useCallback((card: MultiScanCard, variantId: string) => {
    setSelections((previous) => ({
      ...previous,
      [card.id]: {
        candidateKey: previous[card.id]?.candidateKey ?? null,
        variantId,
        condition: previous[card.id]?.condition ?? 'NM',
      },
    }));
  }, []);

  const handleConditionChange = useCallback((card: MultiScanCard, condition: ConditionCode) => {
    setSelections((previous) => ({
      ...previous,
      [card.id]: {
        candidateKey: previous[card.id]?.candidateKey ?? null,
        variantId: previous[card.id]?.variantId ?? null,
        condition,
      },
    }));
    savePreferences({ ...loadPreferences(), condition });
  }, []);

  const resolvedCard = useCallback(
    (card: MultiScanCard) => {
      if (card.status !== 'confirmed' && card.status !== 'verified') return null;
      const selection = selections[card.id];
      const candidateKey = selection?.candidateKey ?? (card.status === 'verified' ? card.selectedKey : null);
      if (!candidateKey) return null;
      const candidate = card.candidates.find((item) => item.key === candidateKey) ?? null;
      if (!candidate) return null;
      const condition = selection?.condition ?? 'NM';
      const details = priceDetails(candidate, selection?.variantId ?? null, card.finishHint, percent, condition);
      if (!details.variant) return null;
      const reference = cardmarketReferenceFor(
        details.variant,
        candidate.language,
        CONDITION_BY_CODE[condition] ?? CONDITION_BY_CODE.NM
      );
      return { candidate, variant: details.variant, details, condition, reference };
    },
    [selections, percent]
  );

  const verifiedReadyCount = useMemo(
    () => (result ? result.cards.filter((card) => resolvedCard(card) != null).length : 0),
    [result, resolvedCard]
  );

  const handlePercentageInput = (value: string) => {
    setPercentageInput(value);
    if (validPercent(value) != null) {
      savePreferences({ ...loadPreferences(), percentageInput: value.trim() });
    }
  };

  const buildScanRecord = (
    card: MultiScanCard,
    resolved: NonNullable<ReturnType<typeof resolvedCard>>,
    reference: PriceReference,
    buying: number,
    pct: number
  ): ScanRecord => {
    const { candidate, variant, condition } = resolved;
    const now = new Date().toISOString();
    return {
      id: newRecordId(),
      createdAt: now,
      savedAt: now,
      imageDataUrl: card.cropDataUrl,
      card: {
        id: candidate.id,
        name: candidate.name,
        fullName: `${candidate.name} · ${candidate.setName} ${cardNumberLabel(candidate.localId, candidate.setOfficial, candidate.setTotal)}`,
        setId: candidate.setId,
        setName: candidate.setName,
        localId: candidate.localId,
        setOfficial: candidate.setOfficial,
        setTotal: candidate.setTotal,
        rarity: candidate.rarity,
        rarityLabel: candidate.rarityLabel ?? null,
        rarityCode: candidate.rarityCode ?? null,
        language: candidate.language,
        languageLabel: languageLabel(candidate.language),
        variantId: variant.id,
        variantLabel: variantLabel(variant),
        finish: variant.finish,
        cardmarketProductId: variant.cardmarketProductId,
      },
      condition,
      reference: {
        kind: reference.kind,
        amountEur: reference.amountEur,
        isExact: reference.isExact,
        title: reference.title,
        source: reference.source,
        updatedAt: reference.updatedAt,
      },
      percentage: pct,
      buyingPriceEur: buying,
      sek: null,
    };
  };

  const handleAddAllToBulk = async () => {
    if (!result) return;
    const ready = result.cards
      .map((card) => ({ card, resolved: resolvedCard(card) }))
      .filter(
        (entry): entry is { card: MultiScanCard; resolved: NonNullable<ReturnType<typeof resolvedCard>> } =>
          entry.resolved != null
      );
    if (ready.length === 0) return;
    setBulkBusy(true);
    setError(null);
    try {
      const prefs = loadPreferences();
      const entries = ready.map(({ card, resolved }) =>
        makeBulkEntry({
          imageDataUrl: card.cropDataUrl,
          card: resolved.candidate,
          variant: resolved.variant,
          condition: resolved.condition,
          manual: null,
          quantity: 1,
        })
      );
      const session = makeBulkSession({
        name: `One-photo scan · ${formatDateTime(new Date().toISOString())}`,
        percentageInput: percent != null ? percentageInput.trim() : prefs.percentageInput,
        defaultCondition: ready[0].resolved.condition,
        language: ready[0].resolved.candidate.language,
        entries,
      });
      // Save paused so the Bulk Scan page opens straight on the card list.
      const pausedSession = { ...session, paused: true };
      await putBulkSession(pausedSession);
      try {
        window.localStorage.setItem(ACTIVE_SESSION_KEY, pausedSession.id);
      } catch {
        // Private browsing: Bulk Scan still shows the session in its library.
      }
      setNotice(`${entries.length} ${entries.length === 1 ? 'card' : 'cards'} added to a new Bulk Scan session.`);
      onOpenBulkScan();
    } catch (bulkError) {
      setError(bulkError instanceof Error ? bulkError.message : 'The Bulk Scan session could not be created.');
    } finally {
      setBulkBusy(false);
    }
  };

  const handleSaveHistory = async (card: MultiScanCard): Promise<boolean> => {
    const resolved = resolvedCard(card);
    if (
      !resolved ||
      percent == null ||
      resolved.details.buying == null ||
      !resolved.reference
    ) {
      setError('A verified Cardmarket price is needed before saving this card to history.');
      return false;
    }
    try {
      await putScan(buildScanRecord(card, resolved, resolved.reference, resolved.details.buying, percent));
      setNotice(`Saved ${resolved.candidate.name} (${resolved.condition}) to History.`);
      return true;
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'The card could not be saved to history.');
      return false;
    }
  };

  const handleAddBuying = async (card: MultiScanCard): Promise<boolean> => {
    const resolved = resolvedCard(card);
    if (
      !resolved ||
      percent == null ||
      resolved.details.referenceAmount == null ||
      resolved.details.buying == null ||
      !resolved.reference
    ) {
      setError('A verified Cardmarket price is needed before adding this card to the buying list.');
      return false;
    }
    const buyingPercent = percent;
    const buyingPriceEur = resolved.details.buying;
    try {
      const item = makeBuyingListItem({
        photo: { dataUrl: card.cropDataUrl, width: CROP_WIDTH, height: CROP_HEIGHT },
        card: resolved.candidate,
        variant: resolved.variant,
        condition: resolved.condition,
        reference: resolved.reference,
        percentage: buyingPercent,
        buyingPriceEur,
      });
      await putBuyingListItem(item);
      await putScan(buildScanRecord(card, resolved, resolved.reference, buyingPriceEur, buyingPercent));
      setNotice(
        `Added ${resolved.candidate.name} (${resolved.condition}) to the buying list and saved it to History.`
      );
      return true;
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'The card could not be added to the buying list.');
      return false;
    }
  };

  const handleAddAndNext = async (card: MultiScanCard): Promise<boolean> => {
    const ok = await handleAddBuying(card);
    if (ok) onRetake();
    return ok;
  };

  if (!result) {
    return (
      <div className="mx-auto max-w-xl px-4 py-6 sm:px-6" data-testid="multi-progress">
        <div className="mb-4 flex items-center justify-between gap-3">
          <p className="eyebrow">Scanning</p>
          <button type="button" className="btn-ghost" onClick={onRetake} data-testid="multi-cancel">
            <RefreshCw size={15} />
            New photo
          </button>
        </div>

        {error ? (
          <div role="alert" className="rounded-xl border border-amber-400/25 bg-amber-400/10 px-4 py-3 text-sm text-amber-200">
            {error}
            <button type="button" className="btn-secondary mt-3 h-9 px-3 py-1.5 text-xs" onClick={onRetake}>
              Try another photo
            </button>
          </div>
        ) : (
          <div className="panel p-5">
            <div className="flex gap-4">
              <img
                src={photo.dataUrl}
                alt="Photo being analyzed"
                className="h-24 w-24 shrink-0 rounded-xl border border-ink-700 object-cover"
              />
              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-2 text-base font-semibold text-white">
                  <Loader2 size={17} className="animate-spin text-accent-400" />
                  Reading your card…
                </p>
                <p className="mt-2 text-sm text-ink-300" data-testid="multi-progress-message">
                  {progress.message}
                </p>
                <div
                  className="mt-4 h-2.5 overflow-hidden rounded-full bg-ink-800"
                  role="progressbar"
                  aria-valuenow={progress.percent}
                  aria-valuemin={0}
                  aria-valuemax={100}
                >
                  <div
                    className="h-full rounded-full bg-accent-500 transition-[width] duration-300"
                    style={{ width: `${Math.max(3, progress.percent)}%` }}
                    data-testid="multi-progress-bar"
                  />
                </div>
                <p className="num mt-2 text-xs text-ink-400">{progress.percent}% · stays on this device</p>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  const single = result.cards.length === 1;

  return (
    <div className="mx-auto max-w-3xl px-4 py-5 sm:px-6 xl:max-w-5xl lg:py-8" data-testid="multi-results">
      <div className="mb-4 flex items-center justify-between gap-3">
        <div>
          <p className="eyebrow">{single ? 'Scan result' : 'Scan result · ' + result.cards.length + ' cards'}</p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-white sm:text-3xl">
            {single ? 'Check the card' : 'Check each card'}
          </h1>
        </div>
        <div className="flex shrink-0 flex-wrap justify-end gap-2">
          <button
            type="button"
            className="btn-ghost"
            onClick={() => setShowDebug((value) => !value)}
            data-testid="multi-debug-toggle"
            aria-pressed={showDebug}
          >
            <ScanLine size={15} />
            {showDebug ? 'Hide debug mode' : 'Debug mode'}
          </button>
          <button
            type="button"
            className="btn-secondary"
            onClick={onRetake}
            data-testid="multi-retake"
          >
            <RefreshCw size={15} />
            Retake photo
          </button>
          <button
            type="button"
            className="btn-secondary"
            onClick={onRetake}
            data-testid="multi-new-scan"
          >
            <RefreshCw size={16} />
            New scan
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="mb-4 rounded-xl border border-amber-400/25 bg-amber-400/10 px-4 py-3 text-sm text-amber-200">
          {error}
        </div>
      )}
      {notice && (
        <p
          role="status"
          className="mb-4 rounded-xl border border-accent-500/25 bg-accent-500/[0.07] px-4 py-3 text-sm text-accent-200"
          data-testid="multi-notice"
        >
          {notice}
        </p>
      )}
      {result.warnings.length > 0 && (
        <div
          className="mb-4 rounded-xl border border-amber-400/25 bg-amber-400/[0.08] px-4 py-3 text-sm text-amber-100"
          data-testid="multi-review-guidance"
        >
          <ul className="space-y-1.5">
            {result.warnings.map((warning, index) => (
              <li key={index} className="flex items-start gap-2">
                <AlertTriangle size={15} className="mt-0.5 shrink-0 text-amber-300" />
                <span>{warning}</span>
              </li>
            ))}
          </ul>
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <button type="button" className="btn-secondary h-9 px-3 py-1.5 text-xs" onClick={onRetake} data-testid="multi-guidance-retake">
              <RefreshCw size={13} /> Retake the photo
            </button>
            <span className="text-[11px] text-amber-200/80">
              Cards already detected stay below and are not discarded.
            </span>
          </div>
        </div>
      )}

      {showDebug && (
        <section
          className="panel mb-4 p-4"
          data-testid="multi-debug-panel"
          aria-label="Detection debug mode"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-accent-300">Debug mode · detected boundaries and crops</p>
            <p className="num text-[11px] text-ink-400">
              {result.cards.length} shown / {result.totalFound} found · {result.method} pass · {result.totalMs} ms
            </p>
          </div>
          {result.overlayDataUrl && (
            <img
              src={result.overlayDataUrl}
              alt="All detected card boundaries on the original photo"
              className="mt-3 max-h-[28rem] w-auto max-w-full rounded-xl border border-ink-700 object-contain"
              data-testid="multi-debug-overlay"
            />
          )}
          <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4">
            {result.cards.map((card) => (
              <figure key={`debug-${card.id}`} className="rounded-lg border border-ink-700 bg-ink-950/50 p-2">
                <img
                  src={card.cropDataUrl}
                  alt={`Debug crop ${card.index + 1}`}
                  className="aspect-[63/88] w-full rounded-md border border-ink-700 object-cover"
                  data-testid={`multi-debug-crop-${card.index}`}
                />
                <figcaption className="mt-1.5 text-[10px] leading-relaxed text-ink-400">
                  <span className="font-semibold text-white">#{card.index + 1}</span> · {card.detectionSource} · score{' '}
                  {card.detectionScore.toFixed(2)} · {card.angleDeg}° · {Math.round(card.widthPx)}×{Math.round(card.heightPx)}
                  {card.partial ? ' · partially visible' : ''}
                </figcaption>
              </figure>
            ))}
          </div>
          <details className="mt-3 rounded-lg border border-ink-700/70 bg-ink-950/40 px-3 py-2">
            <summary className="cursor-pointer text-[11px] font-semibold text-ink-300">Detection debug log</summary>
            <pre className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap break-words font-mono text-[10px] text-ink-400">
              {result.debug.join('\n')}
            </pre>
          </details>
        </section>
      )}

      <div className={`grid gap-4 ${single ? '' : 'xl:grid-cols-2'}`} data-testid="multi-card-grid">
        {result.cards.map((card) => (
          <MultiCardItem
            key={card.id}
            card={card}
            selection={selections[card.id]}
            status={card.status}
            percent={percent}
            percentageInput={percentageInput}
            cardCount={result.cards.length}
            busyKey={busyKey}
            onChoose={(target, candidate) => void handleChoose(target, candidate)}
            onVariantChange={handleVariantChange}
            onConditionChange={handleConditionChange}
            onPercentageChange={handlePercentageInput}
            onSaveHistory={handleSaveHistory}
            onAddBuying={handleAddBuying}
            onAddAndNext={result.cards.length === 1 ? handleAddAndNext : undefined}
          />
        ))}
      </div>

      <details className="panel-soft mt-4 px-4 py-3" data-testid="multi-scan-details">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-xs font-semibold text-ink-200">
          <span>Scan details and Bulk Scan</span>
          <ChevronDown size={15} className="shrink-0 text-ink-400" />
        </summary>
        <div className="mt-3 space-y-3">
          {result.warnings.length > 0 && (
            <ul className="space-y-2">
              {result.warnings.map((warning, index) => (
                <li
                  key={index}
                  className="flex items-start gap-2 rounded-xl border border-amber-400/20 bg-amber-400/[0.06] px-3 py-2.5 text-[11px] leading-relaxed text-amber-100"
                >
                  <AlertTriangle size={14} className="mt-0.5 shrink-0 text-amber-300" />
                  {warning}
                </li>
              ))}
            </ul>
          )}
          <button
            type="button"
            className="inline-flex items-center gap-2 text-xs font-semibold text-ink-200"
            onClick={() => setShowOverlay((value) => !value)}
            data-testid="multi-toggle-overlay"
          >
            <ChevronDown size={14} className={`transition-transform ${showOverlay ? 'rotate-180' : ''}`} />
            {showOverlay ? 'Hide detected card boundaries' : 'Show detected card boundaries on the original photo'}
          </button>
          {showOverlay && result.overlayDataUrl && (
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
              <img
                src={result.overlayDataUrl}
                alt="Original photo with numbered card boundaries"
                className="max-h-56 w-auto max-w-full rounded-xl border border-ink-700 object-contain"
                data-testid="multi-overlay"
              />
              <div className="text-[11px] leading-relaxed text-ink-400">
                <p className="font-semibold text-white">
                  Original photo · {result.totalFound} found by {result.method} pass
                </p>
                <p className="num mt-1">
                  Detection {result.method} · total {result.totalMs} ms · {result.cards.length}/
                  {Math.min(10, result.totalFound)} cards analyzed
                </p>
              </div>
            </div>
          )}

          <div className="border-t border-ink-700/60 pt-3">
            <button
              type="button"
              className="btn-secondary w-full sm:w-auto"
              onClick={() => void handleAddAllToBulk()}
              disabled={bulkBusy || verifiedReadyCount === 0}
              data-testid="add-all-to-bulk"
            >
              {bulkBusy ? <Loader2 size={16} className="animate-spin" /> : <Layers size={16} />}
              {bulkBusy
                ? 'Creating Bulk Scan session…'
                : verifiedReadyCount > 0
                  ? `Add ${verifiedReadyCount} confirmed ${verifiedReadyCount === 1 ? 'card' : 'cards'} to Bulk Scan`
                  : 'Confirm a card to enable Bulk Scan'}
            </button>
            <p className="mt-2 text-[11px] leading-relaxed text-ink-400">
              Adds every confirmed card with its condition, printing, crop and buying percentage to a new Bulk Scan
              session. Unconfirmed cards are never added.
            </p>
          </div>
        </div>
      </details>
    </div>
  );
}
