import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  CreditCard,
  History,
  Image as ImageIcon,
  Layers,
  Loader2,
  RefreshCw,
  ScanLine,
  Search,
  ShoppingCart,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import type {
  IdentifiedCard,
  LanguageCode,
  MultiScanCard,
  MultiScanProgress,
  MultiScanResult,
  PhotoInput,
  ScanRecord,
  VariantOption,
} from '@/types';
import { CONDITION_BY_CODE, LANGUAGES, languageLabel } from '@/data/languages';
import { calculateBuyingPrice, parsePercentageInput } from '@/lib/calculator';
import { enrichCardWithCardmarket } from '@/lib/cardmarketEnrich';
import { makeBulkEntry, makeBulkSession, pickDefaultVariant, putBulkSession } from '@/lib/bulkScan';
import { makeBuyingListItem, putBuyingListItem } from '@/lib/buyingList';
import { cardNumberLabel, formatDateTime, formatEur, formatPercent } from '@/lib/format';
import { putScan } from '@/lib/history';
import { analyzeSinglePhoto } from '@/lib/multiScan';
import { searchCatalogueManual } from '@/lib/identify';
import { cardmarketReferenceFor } from '@/lib/pricing';
import { loadPreferences, savePreferences } from '@/lib/preferences';
import { variantLabel } from '@/lib/variants';

const ACTIVE_SESSION_KEY = 'pokescan:bulk-active:v1';
const PERCENT_PRESETS = [70, 75, 80, 85, 90];
const CROP_WIDTH = 630;
const CROP_HEIGHT = 880;

interface Selection {
  candidateKey: string | null;
  variantId: string | null;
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

function statusMeta(status: MultiScanCard['status']): { label: string; className: string } {
  switch (status) {
    case 'verified':
      return { label: 'Verified', className: 'border-accent-500/30 bg-accent-500/10 text-accent-300' };
    case 'confirmed':
      return { label: 'Confirmed by you', className: 'border-sky-400/30 bg-sky-400/10 text-sky-200' };
    case 'needs-review':
      return { label: 'Needs review', className: 'border-amber-400/30 bg-amber-400/10 text-amber-200' };
    case 'unidentified':
      return { label: 'Unidentified', className: 'border-rose-400/30 bg-rose-400/10 text-rose-200' };
    case 'error':
      return { label: 'Unreadable', className: 'border-rose-400/30 bg-rose-400/10 text-rose-200' };
    case 'analyzing':
      return { label: 'Analyzing', className: 'border-ink-500 bg-ink-800 text-ink-200' };
    default:
      return { label: 'Waiting', className: 'border-ink-500 bg-ink-800 text-ink-300' };
  }
}

function priceDetails(
  candidate: IdentifiedCard | null,
  variantId: string | null,
  finishHint: MultiScanCard['finishHint'],
  percent: number | null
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
  const condition = CONDITION_BY_CODE.NM;
  const reference = cardmarketReferenceFor(variant, candidate.language, condition);
  const trend = variant.cardmarketGuide?.trend ?? variant.guideTrend ?? null;
  const low = variant.cardmarketGuide?.low ?? variant.guideLow ?? null;
  const buying =
    reference && percent != null ? calculateBuyingPrice(reference.amountEur, percent) : null;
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
    <details className="mt-3 rounded-xl border border-ink-700/70 bg-ink-950/40 px-3 py-2.5 text-xs text-ink-300">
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
  const initialLanguage: LanguageCode = 'en';
  const [query, setQuery] = useState('');
  const [number, setNumber] = useState('');
  const [language, setLanguage] = useState<LanguageCode>(initialLanguage);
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
    <details open={defaultOpen} className="mt-3 rounded-xl border border-ink-700/70 bg-ink-950/40 px-3 py-2.5">
      <summary className="flex cursor-pointer list-none items-center gap-2 text-xs font-semibold text-ink-200">
        <Search size={14} className="text-accent-400" />
        Correct manually on this same photo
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
                  <span className="shrink-0 text-accent-300">{busy ? 'Loading…' : 'Use this match'}</span>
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
  isAuto,
  onChoose,
  busy,
  showPrice,
  percent,
}: {
  card: MultiScanCard;
  candidate: IdentifiedCard;
  selected: boolean;
  isAuto: boolean;
  onChoose: () => void;
  busy: boolean;
  showPrice: boolean;
  percent: number | null;
}) {
  const price = showPrice ? priceDetails(candidate, null, card.finishHint, percent) : null;
  return (
    <div
      className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-xs ${
        selected ? 'border-accent-500/50 bg-accent-500/[0.08]' : 'border-ink-700 bg-ink-900/60'
      }`}
    >
      <div className="min-w-0 flex-1">
        <p className="truncate font-semibold text-white">
          {candidate.name}
          {isAuto && !selected && (
            <span className="ml-1.5 rounded bg-amber-400/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-200">
              strongest
            </span>
          )}
          {selected && (
            <span className="ml-1.5 rounded bg-accent-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-accent-300">
              selected
            </span>
          )}
        </p>
        <p className="mt-0.5 truncate text-[11px] text-ink-400">
          {candidate.setName} · {cardNumberLabel(candidate.localId, candidate.setOfficial, candidate.setTotal)} ·{' '}
          {languageLabel(candidate.language)} · match {(candidate.matchScore * 100).toFixed(0)}%
          {candidate.artworkScore != null ? ` · art ${(candidate.artworkScore * 100).toFixed(0)}%` : ''}
        </p>
        {showPrice && price?.referenceAmount != null && (
          <p className="num mt-0.5 text-[11px] text-ink-300">
            Trend {price.trend != null ? formatEur(price.trend) : '—'} · Low {price.low != null ? formatEur(price.low) : '—'}
            {price.buying != null && percent != null ? ` · buy ${formatEur(price.buying)} at ${formatPercent(percent)}` : ''}
          </p>
        )}
      </div>
      <button
        type="button"
        className="btn-secondary h-8 shrink-0 px-2.5 py-1 text-[11px]"
        onClick={onChoose}
        disabled={busy || selected}
        data-testid={`choose-${card.index}-${candidate.id}`}
      >
        {busy ? <Loader2 size={13} className="animate-spin" /> : selected ? <Check size={13} /> : null}
        {selected ? 'Selected' : busy ? 'Loading…' : 'Use this match'}
      </button>
    </div>
  );
}

function MultiCardItem({
  card,
  selection,
  status,
  percent,
  busyKey,
  onChoose,
  onVariantChange,
  onSaveHistory,
  onAddBuying,
}: {
  card: MultiScanCard;
  selection: Selection | undefined;
  status: MultiScanCard['status'];
  percent: number | null;
  busyKey: string | null;
  onChoose: (card: MultiScanCard, candidate: IdentifiedCard) => void;
  onVariantChange: (card: MultiScanCard, variantId: string) => void;
  onSaveHistory: (card: MultiScanCard) => void;
  onAddBuying: (card: MultiScanCard) => void;
}) {
  const chosen =
    (selection?.candidateKey ? card.candidates.find((candidate) => candidate.key === selection.candidateKey) : null) ??
    (card.status === 'verified' && card.selectedKey
      ? card.candidates.find((candidate) => candidate.key === card.selectedKey) ?? null
      : null);
  const preview = chosen ?? card.candidates[0] ?? null;
  const confirmed = (status === 'verified' || status === 'confirmed') && chosen != null;
  const meta = statusMeta(status);
  const price = priceDetails(chosen, selection?.variantId ?? null, card.finishHint, percent);
  const variant = confirmed ? price.variant : null;
  const isConfirmedStatus = status === 'verified' || status === 'confirmed';
  const visibleCandidates = card.candidates.slice(0, 5);
  const hasAutoTop = card.autoKey != null && card.autoKey === card.candidates[0]?.key;

  return (
    <article
      className="panel overflow-hidden p-4 sm:p-5"
      data-testid={`multi-card-${card.index}`}
      data-status={status}
      data-card-name={chosen?.name ?? preview?.name ?? ''}
      data-card-id={chosen?.id ?? preview?.id ?? ''}
    >
      <div className="flex flex-col gap-4 sm:flex-row">
        <div className="relative mx-auto w-36 shrink-0 sm:mx-0 sm:w-40">
          <img
            src={card.cropDataUrl}
            alt={`Detected card ${card.index + 1}`}
            className="aspect-[63/88] w-full rounded-xl border border-ink-600 bg-ink-800 object-cover shadow-xl"
            data-testid={`multi-crop-${card.index}`}
          />
          <span className="absolute left-2 top-2 flex h-7 w-7 items-center justify-center rounded-lg border border-accent-400/70 bg-ink-950/90 text-xs font-bold text-accent-300">
            {card.index + 1}
          </span>
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-ink-400">
                Card {card.index + 1} · {card.detectionSource === 'fallback' ? 'whole photo fallback' : 'auto-detected'}
              </p>
              <h2 className="mt-1 truncate text-lg font-extrabold tracking-tight text-white sm:text-xl" data-testid={`multi-name-${card.index}`}>
                {confirmed
                  ? chosen!.name
                  : status === 'error'
                    ? 'Could not read this card'
                    : preview
                      ? preview.name
                      : 'No confident match yet'}
              </h2>
              {preview ? (
                <p className="mt-0.5 truncate text-sm text-ink-300" data-testid={`multi-set-${card.index}`}>
                  {preview.setName} · {cardNumberLabel(preview.localId, preview.setOfficial, preview.setTotal)}
                  {confirmed ? '' : ' (strongest candidate — not yet verified)'}
                </p>
              ) : (
                <p className="mt-0.5 text-sm text-ink-400">Use the manual search below with this same photo.</p>
              )}
            </div>
            <span
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold ${meta.className}`}
              data-testid={`multi-status-${card.index}`}
            >
              {status === 'verified' || status === 'confirmed' ? (
                <CheckCircle2 size={13} />
              ) : status === 'needs-review' ? (
                <AlertTriangle size={13} />
              ) : (
                <XCircle size={13} />
              )}
              {meta.label}
            </span>
          </div>

          {preview && (
            <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 text-xs sm:grid-cols-4">
              <div>
                <dt className="text-[10px] font-semibold uppercase tracking-wide text-ink-500">Expansion</dt>
                <dd className="mt-0.5 truncate font-medium text-ink-100" title={preview.setName}>
                  {preview.setName}
                </dd>
              </div>
              <div>
                <dt className="text-[10px] font-semibold uppercase tracking-wide text-ink-500">Collector no.</dt>
                <dd className="num mt-0.5 font-medium text-ink-100">
                  {cardNumberLabel(preview.localId, preview.setOfficial, preview.setTotal)}
                </dd>
              </div>
              <div>
                <dt className="text-[10px] font-semibold uppercase tracking-wide text-ink-500">Language</dt>
                <dd className="mt-0.5 font-medium text-ink-100">{languageLabel(preview.language)}</dd>
              </div>
              <div>
                <dt className="text-[10px] font-semibold uppercase tracking-wide text-ink-500">Rarity</dt>
                <dd className="mt-0.5 truncate font-medium text-ink-100" title={preview.rarityLabel ?? preview.rarity ?? 'Unknown'}>
                  {preview.rarityLabel ?? preview.rarity ?? 'Unknown'}
                </dd>
              </div>
            </dl>
          )}

          {confirmed && variant && price.referenceAmount != null ? (
            <div className="mt-4 rounded-xl border border-accent-500/20 bg-accent-500/[0.05] p-3" data-testid={`multi-price-${card.index}`}>
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-ink-400">Cardmarket Trend / Low</p>
                  <p className="num mt-1 text-sm font-semibold text-white">
                    Trend {price.trend != null ? formatEur(price.trend) : '—'}
                    <span className="mx-2 text-ink-600">·</span>
                    Low {price.low != null ? formatEur(price.low) : '—'}
                  </p>
                </div>
                <div className="text-left sm:text-right">
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-accent-300">
                    Buying price{percent != null ? ` (${formatPercent(percent)})` : ''}
                  </p>
                  <p className="num mt-0.5 text-2xl font-extrabold tracking-tight text-accent-300" data-testid={`multi-buying-${card.index}`}>
                    {price.buying != null ? formatEur(price.buying) : '—'}
                  </p>
                  <p className="mt-0.5 text-[10px] text-ink-400">of Trend {formatEur(price.referenceAmount)} · NM guide</p>
                </div>
              </div>
            </div>
          ) : (
            <div className="mt-4 rounded-xl border border-ink-700/80 bg-ink-950/40 p-3 text-xs text-ink-300" data-testid={`multi-no-price-${card.index}`}>
              {confirmed ? (
                <p>
                  No verified Cardmarket product price is available for this printing, so no price is shown. Choose
                  another printing below or check the Cardmarket mapping.
                </p>
              ) : (
                <p className="flex items-start gap-2">
                  <CreditCard size={14} className="mt-0.5 shrink-0 text-amber-300" />
                  No Cardmarket price is used until this match is verified or you confirm the exact printing below.
                </p>
              )}
            </div>
          )}

          {confirmed && variant && preview && preview.variants.length > 1 && (
            <label className="mt-3 flex flex-wrap items-center gap-2 text-xs text-ink-300">
              <span className="font-semibold">Printing / finish</span>
              <select
                className="field h-9 max-w-full py-1.5 text-xs"
                value={variant.id}
                onChange={(event) => onVariantChange(card, event.target.value)}
                data-testid={`multi-variant-${card.index}`}
              >
                {preview.variants.map((option) => (
                  <option key={option.id} value={option.id}>
                    {variantLabel(option)}
                    {option.guideTrend != null ? ` — Trend ${formatEur(option.guideTrend)}` : ''}
                  </option>
                ))}
              </select>
            </label>
          )}

          {confirmed && preview && (
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                className="btn-ghost h-9 px-3 py-1.5 text-xs"
                onClick={() => onAddBuying(card)}
                data-testid={`multi-add-buying-${card.index}`}
              >
                <ShoppingCart size={14} />
                Add to buying list
              </button>
              <button
                type="button"
                className="btn-ghost h-9 px-3 py-1.5 text-xs"
                onClick={() => onSaveHistory(card)}
                data-testid={`multi-save-history-${card.index}`}
              >
                <History size={14} />
                Save to history
              </button>
            </div>
          )}

          {card.warnings.length > 0 && (
            <ul className="mt-3 space-y-1.5">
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
            <ul className="mt-2 space-y-1.5">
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

          {!confirmed && visibleCandidates.length > 0 && (
            <div className="mt-3">
              <p className="mb-2 text-xs font-semibold text-white">
                Strongest candidates — choose the exact printing
              </p>
              <div className="space-y-1.5">
                {visibleCandidates.map((candidate) => (
                  <CardCandidateRow
                    key={candidate.key}
                    card={card}
                    candidate={candidate}
                    selected={selection?.candidateKey === candidate.key}
                    isAuto={hasAutoTop && candidate.key === card.autoKey}
                    onChoose={() => onChoose(card, candidate)}
                    busy={busyKey === `${card.id}:${candidate.key}`}
                    showPrice={false}
                    percent={percent}
                  />
                ))}
              </div>
            </div>
          )}

          {confirmed && (
            <details className="mt-3 rounded-xl border border-ink-700/70 bg-ink-950/40 px-3 py-2.5">
              <summary className="flex cursor-pointer list-none items-center gap-2 text-xs font-semibold text-ink-200">
                <ChevronDown size={14} className="text-ink-400" />
                Change match for card {card.index + 1}
              </summary>
              <div className="mt-2 space-y-1.5">
                {visibleCandidates.map((candidate) => (
                  <CardCandidateRow
                    key={candidate.key}
                    card={card}
                    candidate={candidate}
                    selected={selection?.candidateKey === candidate.key}
                    isAuto={hasAutoTop && candidate.key === card.autoKey}
                    onChoose={() => onChoose(card, candidate)}
                    busy={busyKey === `${card.id}:${candidate.key}`}
                    showPrice
                    percent={percent}
                  />
                ))}
              </div>
            </details>
          )}

          {!isConfirmedStatus && card.status !== 'error' && !confirmed && (
            <ManualSearch
              card={card}
              defaultOpen={card.status === 'unidentified'}
              onChoose={(candidate) => onChoose(card, candidate)}
              busyKey={busyKey}
            />
          )}
          {card.status === 'error' && (
            <ManualSearch
              card={card}
              defaultOpen
              onChoose={(candidate) => onChoose(card, candidate)}
              busyKey={busyKey}
            />
          )}
          {confirmed && (
            <details className="mt-3 rounded-xl border border-ink-700/70 bg-ink-950/40 px-3 py-2.5">
              <summary className="flex cursor-pointer list-none items-center gap-2 text-xs font-semibold text-ink-200">
                <Search size={14} className="text-ink-400" />
                Search catalogue manually for card {card.index + 1}
              </summary>
              <ManualSearch
                card={card}
                defaultOpen
                onChoose={(candidate) => onChoose(card, candidate)}
                busyKey={busyKey}
              />
            </details>
          )}

          <p className="mt-3 text-[11px] text-ink-500">
            Detected at {card.angleDeg}° rotation · processed in {card.processingMs} ms
            {card.angleDeg !== 0 ? ' (perspective corrected)' : ''}
          </p>
          <PassDetails card={card} />
        </div>
      </div>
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
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [showOverlay, setShowOverlay] = useState(true);
  const runIdRef = useRef(0);

  const percent = validPercent(percentageInput);

  const initialSelections = useCallback((next: MultiScanResult): Record<string, Selection> => {
    const map: Record<string, Selection> = {};
    for (const card of next.cards) {
      const chosen =
        card.status === 'verified' && card.selectedKey
          ? card.candidates.find((candidate) => candidate.key === card.selectedKey) ?? null
          : null;
      map[card.id] = {
        candidateKey: chosen?.key ?? null,
        variantId: chosen ? pickDefaultVariant(chosen, card.finishHint?.finish ?? null)?.id ?? null : null,
      };
    }
    return map;
  }, []);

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
        const nextVariantId = pickDefaultVariant(enriched, card.finishHint?.finish ?? null)?.id ?? null;
        updateCard(card.id, (current) => ({
          ...current,
          status: 'confirmed',
          selectedKey: enriched.key,
          candidates: current.candidates.some((item) => item.key === enriched.key)
            ? current.candidates.map((item) => (item.key === enriched.key ? enriched : item))
            : [enriched, ...current.candidates].slice(0, 8),
        }));
        setSelections((previous) => ({
          ...previous,
          [card.id]: { candidateKey: enriched.key, variantId: nextVariantId },
        }));
        setNotice(`Card ${card.index + 1} confirmed as ${enriched.name} · ${enriched.setName}.`);
      } catch (chooseError) {
        setError(chooseError instanceof Error ? chooseError.message : 'That match could not be confirmed.');
      } finally {
        setBusyKey(null);
      }
    },
    [result, updateCard]
  );

  const handleVariantChange = useCallback(
    (card: MultiScanCard, variantId: string) => {
      setSelections((previous) => ({
        ...previous,
        [card.id]: { candidateKey: previous[card.id]?.candidateKey ?? null, variantId },
      }));
    },
    []
  );

  const resolvedCard = useCallback(
    (card: MultiScanCard) => {
      const selection = selections[card.id];
      if (!selection?.candidateKey) return null;
      if (card.status !== 'verified' && card.status !== 'confirmed') return null;
      const candidate = card.candidates.find((item) => item.key === selection.candidateKey) ?? null;
      if (!candidate) return null;
      const details = priceDetails(candidate, selection.variantId, card.finishHint, percent);
      if (!details.variant) return null;
      return { candidate, variant: details.variant, details };
    },
    [selections, percent]
  );

  const verifiedReadyCount = useMemo(
    () => (result ? result.cards.filter((card) => resolvedCard(card) != null).length : 0),
    [result, resolvedCard]
  );
  const verifiedCount = result?.cards.filter((card) => card.status === 'verified').length ?? 0;
  const reviewCount = result?.cards.filter((card) => card.status === 'needs-review').length ?? 0;
  const unidentifiedCount =
    result?.cards.filter((card) => card.status === 'unidentified' || card.status === 'error').length ?? 0;

  const handlePercentageInput = (value: string) => {
    setPercentageInput(value);
    if (validPercent(value) != null) {
      savePreferences({ ...loadPreferences(), percentageInput: value.trim() });
    }
  };

  const handleAddAllToBulk = async () => {
    if (!result) return;
    const ready = result.cards
      .map((card) => ({ card, resolved: resolvedCard(card) }))
      .filter((entry): entry is { card: MultiScanCard; resolved: NonNullable<ReturnType<typeof resolvedCard>> } => entry.resolved != null);
    if (ready.length === 0) return;
    setBulkBusy(true);
    setError(null);
    try {
      const prefs = loadPreferences();
      const condition = prefs.condition ?? 'NM';
      const entries = ready.map(({ card, resolved }) =>
        makeBulkEntry({
          imageDataUrl: card.cropDataUrl,
          card: resolved.candidate,
          variant: resolved.variant,
          condition,
          manual: null,
          quantity: 1,
        })
      );
      const session = makeBulkSession({
        name: `One-photo scan · ${formatDateTime(new Date().toISOString())}`,
        percentageInput: percent != null ? percentageInput.trim() : prefs.percentageInput,
        defaultCondition: condition,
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

  const handleSaveHistory = async (card: MultiScanCard) => {
    const resolved = resolvedCard(card);
    if (!resolved || percent == null || resolved.details.referenceAmount == null) {
      setError('A verified Cardmarket reference is needed before saving this card to history.');
      return;
    }
    const { candidate, variant, details } = resolved;
    const reference = cardmarketReferenceFor(variant, candidate.language, CONDITION_BY_CODE.NM);
    if (!reference || details.buying == null) {
      setError('A verified Cardmarket reference is needed before saving this card to history.');
      return;
    }
    try {
      const now = new Date().toISOString();
      const record: ScanRecord = {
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
        condition: 'NM',
        reference: {
          kind: reference.kind,
          amountEur: reference.amountEur,
          isExact: reference.isExact,
          title: reference.title,
          source: reference.source,
          updatedAt: reference.updatedAt,
        },
        percentage: percent,
        buyingPriceEur: details.buying,
        sek: null,
      };
      await putScan(record);
      setNotice(`Saved ${candidate.name} to History.`);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'The card could not be saved to history.');
    }
  };

  const handleAddBuying = async (card: MultiScanCard) => {
    const resolved = resolvedCard(card);
    if (!resolved || percent == null || resolved.details.referenceAmount == null || resolved.details.buying == null) {
      setError('A verified Cardmarket reference is needed before adding this card to the buying list.');
      return;
    }
    const { candidate, variant, details } = resolved;
    const buyingPercent = percent;
    const buyingPriceEur = details.buying;
    if (buyingPercent == null || buyingPriceEur == null) return;
    const reference = cardmarketReferenceFor(variant, candidate.language, CONDITION_BY_CODE.NM);
    if (!reference) {
      setError('A verified Cardmarket reference is needed before adding this card to the buying list.');
      return;
    }
    try {
      const item = makeBuyingListItem({
        photo: { dataUrl: card.cropDataUrl, width: CROP_WIDTH, height: CROP_HEIGHT },
        card: candidate,
        variant,
        condition: 'NM',
        reference,
        percentage: buyingPercent,
        buyingPriceEur,
      });
      await putBuyingListItem(item);
      setNotice(`Added ${candidate.name} to the buying list.`);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'The card could not be added to the buying list.');
    }
  };

  if (!result) {
    return (
      <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6 lg:py-12" data-testid="multi-progress">
        <div className="mb-5 flex items-end justify-between gap-4">
          <div>
            <p className="eyebrow">One-photo AI scan</p>
            <h1 className="mt-1.5 text-2xl font-bold tracking-tight text-white sm:text-3xl">
              Analyzing your photo…
            </h1>
            <p className="mt-2 max-w-2xl text-sm leading-relaxed text-ink-300">
              PokeScan finds every card in the same photo, then runs detection, enhancement, OCR, artwork,
              catalogue and verification passes. No second photo is needed.
            </p>
          </div>
          <button type="button" className="btn-ghost shrink-0" onClick={onRetake} data-testid="multi-cancel">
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
          <div className="panel p-5 sm:p-6">
            <div className="flex gap-4">
              <img
                src={photo.dataUrl}
                alt="Photo being analyzed"
                className="h-28 w-28 shrink-0 rounded-xl border border-ink-700 object-cover sm:h-36 sm:w-36"
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 text-sm font-semibold text-white">
                  <Loader2 size={17} className="animate-spin text-accent-400" />
                  {progress.cardCount > 0
                    ? `${progress.cardCount} ${progress.cardCount === 1 ? 'card' : 'cards'} detected`
                    : 'Detecting card boundaries'}
                </div>
                <p className="mt-2 text-sm text-ink-300" data-testid="multi-progress-message">
                  {progress.message}
                </p>
                <div className="mt-4 h-2.5 overflow-hidden rounded-full bg-ink-800" role="progressbar" aria-valuenow={progress.percent} aria-valuemin={0} aria-valuemax={100}>
                  <div
                    className="h-full rounded-full bg-accent-500 transition-[width] duration-300"
                    style={{ width: `${Math.max(3, progress.percent)}%` }}
                    data-testid="multi-progress-bar"
                  />
                </div>
                <p className="num mt-2 text-xs text-ink-400">{progress.percent}% · analysis stays on this device</p>
                <div className="mt-4 flex flex-wrap gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-ink-400">
                  {['Detect', 'Enhance', 'OCR', 'Artwork', 'Catalogue', 'Verify'].map((label) => (
                    <span key={label} className="rounded-full border border-ink-700 bg-ink-900/60 px-2 py-1">
                      {label}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:py-10" data-testid="multi-results">
      <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="eyebrow">One photo · {result.cards.length} {result.cards.length === 1 ? 'card' : 'cards'} analyzed</p>
          <h1 className="mt-1.5 text-2xl font-bold tracking-tight text-white sm:text-3xl">
            Check all cards together
          </h1>
          <p className="mt-2 max-w-3xl text-sm leading-relaxed text-ink-300">
            One photo was processed through all six passes. Verified cards show Cardmarket Trend, Low and your
            buying price. Medium-confidence cards wait for one click; low-confidence cards never get a guessed price.
          </p>
        </div>
        <button type="button" className="btn-secondary shrink-0" onClick={onRetake} data-testid="multi-new-scan">
          <RefreshCw size={16} />
          Scan new photo
        </button>
      </div>

      {error && (
        <div role="alert" className="mb-4 rounded-xl border border-amber-400/25 bg-amber-400/10 px-4 py-3 text-sm text-amber-200">
          {error}
        </div>
      )}
      {notice && (
        <p role="status" className="mb-4 rounded-xl border border-accent-500/25 bg-accent-500/[0.07] px-4 py-3 text-sm text-accent-200" data-testid="multi-notice">
          {notice}
        </p>
      )}
      {result.warnings.length > 0 && (
        <div className="mb-4 space-y-2">
          {result.warnings.map((warning, index) => (
            <p key={index} className="flex items-start gap-2 rounded-xl border border-amber-400/20 bg-amber-400/[0.06] px-4 py-3 text-xs leading-relaxed text-amber-100">
              <AlertTriangle size={15} className="mt-0.5 shrink-0 text-amber-300" />
              {warning}
            </p>
          ))}
        </div>
      )}

      <section className="panel mb-5 p-4 sm:p-5" aria-label="Scan summary and controls">
        <div className="grid gap-4 lg:grid-cols-[1fr_auto]">
          <div>
            <div className="flex flex-wrap gap-2">
              <span className="chip" data-testid="multi-count-found">
                <ImageIcon size={13} /> {result.cards.length} detected
              </span>
              <span className="chip border-accent-500/30 bg-accent-500/10 text-accent-300" data-testid="multi-count-verified">
                <CheckCircle2 size={13} /> {verifiedCount} verified
              </span>
              <span className="chip border-amber-400/30 bg-amber-400/10 text-amber-200" data-testid="multi-count-review">
                <AlertTriangle size={13} /> {reviewCount} need review
              </span>
              <span className="chip border-rose-400/30 bg-rose-400/10 text-rose-200" data-testid="multi-count-unidentified">
                <XCircle size={13} /> {unidentifiedCount} unidentified
              </span>
              <span className="chip" data-testid="multi-total-time">
                <Clock size={13} /> {(result.totalMs / 1000).toFixed(1)} s total
              </span>
            </div>
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2 text-xs font-semibold text-ink-200">
                Buying percentage
                <input
                  className="field num h-9 w-20 py-1.5 text-center text-sm"
                  inputMode="decimal"
                  value={percentageInput}
                  onChange={(event) => handlePercentageInput(event.target.value)}
                  aria-label="Buying percentage"
                  data-testid="multi-percentage"
                />
                <span className="text-ink-400">%</span>
              </label>
              <div className="flex flex-wrap gap-1.5">
                {PERCENT_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    className={`rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                      percent === preset
                        ? 'border-accent-500/50 bg-accent-500/15 text-accent-300'
                        : 'border-ink-700 bg-ink-900/60 text-ink-300 hover:border-ink-500'
                    }`}
                    onClick={() => handlePercentageInput(String(preset))}
                  >
                    {preset}%
                  </button>
                ))}
              </div>
              {percent == null && <span className="text-xs text-amber-300">Enter a percentage from 0.1 to 100.</span>}
            </div>
          </div>

          <div className="flex flex-col items-stretch justify-between gap-3 lg:items-end">
            <button
              type="button"
              className="btn-primary min-h-[48px] px-5 text-sm"
              onClick={() => void handleAddAllToBulk()}
              disabled={bulkBusy || verifiedReadyCount === 0}
              data-testid="add-all-to-bulk"
            >
              {bulkBusy ? <Loader2 size={17} className="animate-spin" /> : <Layers size={17} />}
              {bulkBusy
                ? 'Creating Bulk Scan session…'
                : verifiedReadyCount > 0
                  ? `Add ${verifiedReadyCount} verified ${verifiedReadyCount === 1 ? 'card' : 'cards'} to Bulk Scan`
                  : 'Confirm cards to enable Bulk Scan'}
            </button>
            <p className="max-w-xs text-[11px] leading-relaxed text-ink-400 lg:text-right">
              Adds every verified or user-confirmed card with its selected printing, crop and buying percentage to a
              new Bulk Scan session. Unconfirmed cards are never added.
            </p>
          </div>
        </div>

        <div className="mt-4 border-t border-ink-700/60 pt-4">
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
            <div className="mt-3 flex flex-col gap-4 sm:flex-row sm:items-start">
              <img
                src={result.overlayDataUrl}
                alt="Original photo with numbered card boundaries"
                className="max-h-64 w-auto max-w-full rounded-xl border border-ink-700 object-contain"
                data-testid="multi-overlay"
              />
              <div className="text-xs leading-relaxed text-ink-300">
                <p className="font-semibold text-white">Original photo · {result.totalFound} found by {result.method} pass</p>
                <p className="mt-1 text-ink-400">
                  Every crop comes from this single photo. Each boundary is perspective-corrected before OCR and
                  artwork comparison.
                </p>
                <p className="num mt-2 text-ink-400">
                  Detection {result.method} · total {result.totalMs} ms · {result.cards.length}/{Math.min(10, result.totalFound)} cards analyzed
                </p>
                {result.cards.length > 1 && (
                  <p className="mt-2 text-ink-400">
                    Order: top-to-bottom, left-to-right. Card 1 is top-left.
                  </p>
                )}
              </div>
            </div>
          )}
        </div>
      </section>

      <div className="grid gap-4 xl:grid-cols-2" data-testid="multi-card-grid">
        {result.cards.map((card) => {
          const selection = selections[card.id];
          const currentStatus: MultiScanCard['status'] =
            card.status === 'needs-review' || card.status === 'unidentified' ? card.status : card.status;
          return (
            <MultiCardItem
              key={card.id}
              card={card}
              selection={selection}
              status={currentStatus}
              percent={percent}
              busyKey={busyKey}
              onChoose={(target, candidate) => void handleChoose(target, candidate)}
              onVariantChange={handleVariantChange}
              onSaveHistory={(target) => void handleSaveHistory(target)}
              onAddBuying={(target) => void handleAddBuying(target)}
            />
          );
        })}
      </div>

      <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-ink-700/70 bg-ink-900/40 px-4 py-3 text-xs text-ink-300">
        <p className="flex items-center gap-2">
          <ScanLine size={14} className="text-accent-400" />
          One photo is all PokeScan needs. Corrections above reuse the same original image.
        </p>
        <button
          type="button"
          className="btn-primary h-9 px-3 py-1.5 text-xs"
          onClick={() => void handleAddAllToBulk()}
          disabled={bulkBusy || verifiedReadyCount === 0}
          data-testid="add-all-to-bulk-bottom"
        >
          <Layers size={14} />
          {bulkBusy ? 'Creating session…' : `Add ${verifiedReadyCount} verified to Bulk Scan`}
        </button>
      </div>
    </div>
  );
}
