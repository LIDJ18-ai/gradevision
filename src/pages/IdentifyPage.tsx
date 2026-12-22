import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Loader2,
  RefreshCw,
  Search,
} from 'lucide-react';
import type { ConditionCode, IdentifiedCard, IdentifyResult, LanguageCode, PhotoInput } from '@/types';
import { CONDITION_BY_CODE, LANGUAGES, languageLabel } from '@/data/languages';
import { preparePhoto } from '@/lib/image';
import { recognizeCardPhoto, recognizeJapaneseCardPhoto } from '@/lib/ocr';
import { identifyCardFromReading, searchCatalogueManual } from '@/lib/identify';
import { parseOcr } from '@/lib/ocrParse';
import { calculateBuyingPrice, parsePercentageInput } from '@/lib/calculator';
import { cardNumberLabel, formatEur, formatPercent } from '@/lib/format';
import { cardmarketReferenceFor, priceReferenceBadge } from '@/lib/pricing';
import { enrichCardsWithCardmarket } from '@/lib/cardmarketEnrich';
import { pickDefaultVariant } from '@/lib/bulkScan';
import { variantLabel } from '@/lib/variants';
import { rarityDisplay } from '@/lib/rarity';
import CardImage from '@/components/CardImage';

interface IdentifyPageProps {
  photo: PhotoInput;
  cached: IdentifyResult | null;
  onAnalysis: (result: IdentifyResult) => void;
  onConfirm: (card: IdentifiedCard) => void;
  onRetake: () => void;
  /** Selected card language; English is the default. */
  language: LanguageCode;
  onLanguageChange: (language: LanguageCode) => void;
  /** Bulk scan: show the default printing's guide price at the session percentage. */
  quickPrice?: { percentageInput: string; condition: ConditionCode } | null;
  /** Bulk scan: confirm button label that says the next scan follows. */
  confirmLabel?: string;
}

type Status = 'running' | 'done' | 'error';

const CONFIDENCE_STYLE: Record<IdentifiedCard['confidence'], { label: string; className: string }> = {
  high: {
    label: 'Strong match',
    className: 'border-accent-500/30 bg-accent-500/10 text-accent-300',
  },
  medium: {
    label: 'Check this match',
    className: 'border-amber-400/30 bg-amber-400/10 text-amber-300',
  },
  low: {
    label: 'Low confidence',
    className: 'border-rose-400/30 bg-rose-400/10 text-rose-300',
  },
};

function numberText(card: IdentifiedCard): string {
  return cardNumberLabel(card.localId, card.setOfficial, card.setTotal);
}

export default function IdentifyPage({
  photo,
  cached,
  onAnalysis,
  onConfirm,
  onRetake,
  language,
  onLanguageChange,
  quickPrice = null,
  confirmLabel,
}: IdentifyPageProps) {
  const [status, setStatus] = useState<Status>(cached ? 'done' : 'running');
  const [progress, setProgress] = useState({ message: 'Preparing the photo…', percent: 4 });
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<IdentifyResult | null>(cached);
  const [candidates, setCandidates] = useState<IdentifiedCard[]>(cached?.candidates ?? []);
  const [selectedKey, setSelectedKey] = useState<string | null>(cached?.candidates[0]?.key ?? null);
  const [weakAccepted, setWeakAccepted] = useState(false);
  const [userPicked, setUserPicked] = useState(false);

  const [manualQuery, setManualQuery] = useState('');
  const [manualNumber, setManualNumber] = useState('');
  const [manualLanguage, setManualLanguage] = useState<LanguageCode>(language);
  const [manualBusy, setManualBusy] = useState(false);
  const [manualError, setManualError] = useState<string | null>(null);
  const [manualMessage, setManualMessage] = useState<string | null>(null);
  const queryInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setManualLanguage(language);
  }, [language]);

  useEffect(() => {
    if (cached) {
      setResult(cached);
      setCandidates(cached.candidates);
      setSelectedKey(cached.candidates[0]?.key ?? null);
      setStatus('done');
      return;
    }

    let cancelled = false;
    setStatus('running');
    setError(null);
    setResult(null);
    setCandidates([]);
    setSelectedKey(null);
    setWeakAccepted(false);
    setUserPicked(false);
    setManualMessage(null);
    setManualError(null);

    (async () => {
      try {
        setProgress({ message: 'Preparing the photo…', percent: 4 });
        const prepared = await preparePhoto(photo.dataUrl);
        if (cancelled) return;

        let reading = null;
        let ocrError: string | null = null;
        const useJapaneseProfile = language === 'ja' || language === 'zh-tw' || language === 'zh-cn';
        setProgress({ message: 'Loading free OCR engine…', percent: 10 });
        try {
          reading = useJapaneseProfile
            ? await recognizeJapaneseCardPhoto(
                prepared.top,
                prepared.bottom,
                (message, percent) => {
                  if (!cancelled) setProgress({ message, percent: percent ?? 30 });
                },
                prepared.numberZones,
                prepared.japaneseTitle,
                prepared.prepareFallbackNumberZones,
                { fullCard: prepared.crop, digitNumberZones: prepared.digitNumberZones }
              )
            : await recognizeCardPhoto(
                prepared.top,
                prepared.bottom,
                (message, percent) => {
                  if (!cancelled) setProgress({ message, percent: percent ?? 30 });
                },
                prepared.numberZones,
                prepared.prepareTitleZones,
                prepared.prepareFallbackNumberZones,
                { fullCard: prepared.crop, digitNumberZones: prepared.digitNumberZones }
              );
        } catch (recognitionError) {
          ocrError =
            recognitionError instanceof Error
              ? recognitionError.message
              : 'On-device text recognition failed. Search the catalogue manually below.';
        }
        if (cancelled) return;

        let next: IdentifyResult;
        if (reading) {
          setProgress({ message: 'Searching the free card catalogue…', percent: 88 });
          next = await identifyCardFromReading(reading, prepared.crop, {
            language,
            finishHint: prepared.finishHint,
          });

          // Scanning a Japanese card while English is selected: do not treat it
          // as English. Run a Japanese read only to give a clear language hint.
          const weakRead = next.candidates.length === 0 || (next.candidates[0]?.matchScore ?? 0) < 0.62;
          if (weakRead && language === 'en') {
            try {
              const japaneseReading = await recognizeJapaneseCardPhoto(
                prepared.top,
                prepared.bottom,
                () => {},
                prepared.numberZones,
                prepared.japaneseTitle,
                prepared.prepareFallbackNumberZones
              );
              if (cancelled) return;
              const japaneseParse = parseOcr(japaneseReading);
              if (japaneseParse.script === 'japanese') {
                const warning =
                  'This photo looks Japanese. English search did not treat it as an English card. Change Card language to Japanese to identify it.';
                if (!next.warnings.includes(warning)) next = { ...next, warnings: [...next.warnings, warning] };
              }
            } catch {
              // The English result and manual search still work if this hint fails.
            }
          }
        } else {
          next = {
            reading: null,
            parse: null,
            candidates: [],
            warnings: [],
            ocrError,
            finishHint: prepared.finishHint,
          };
        }
        if (cancelled) return;
        if (next.candidates.length > 0) {
          setProgress({ message: 'Checking Cardmarket product matches…', percent: 95 });
          const enriched = await enrichCardsWithCardmarket(next.candidates);
          if (cancelled) return;
          next = { ...next, candidates: enriched };
        }
        if (next.parse) {
          next = { ...next, parse: { ...next.parse, debug: [...next.parse.debug, ...prepared.debug] } };
        }

        setProgress({ message: 'Ranking the possible matches…', percent: 97 });
        setResult(next);
        setCandidates(next.candidates);
        setSelectedKey(next.candidates[0]?.key ?? null);
        setWeakAccepted(false);
        setUserPicked(false);
        setStatus('done');
        onAnalysis(next);
      } catch (fatalError) {
        if (cancelled) return;
        setError(
          fatalError instanceof Error
            ? fatalError.message
            : 'Card identification failed. Search the catalogue manually below.'
        );
        setStatus('error');
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [photo.dataUrl, cached, onAnalysis, language]);

  const selected = useMemo(
    () => candidates.find((candidate) => candidate.key === selectedKey) ?? candidates[0] ?? null,
    [candidates, selectedKey]
  );

  const alternatives = useMemo(
    () => candidates.filter((candidate) => candidate.key !== selected?.key).slice(0, 4),
    [candidates, selected]
  );

  const quickVariant =
    quickPrice && selected ? pickDefaultVariant(selected, result?.finishHint?.finish ?? null) : null;
  const quickCondition = quickPrice ? CONDITION_BY_CODE[quickPrice.condition] : null;
  const quickReference =
    selected && quickVariant && quickCondition
      ? cardmarketReferenceFor(quickVariant, selected.language, quickCondition)
      : null;
  const quickPercent = quickPrice ? parsePercentageInput(quickPrice.percentageInput) : null;
  const quickBuying =
    quickReference && quickPercent != null
      ? calculateBuyingPrice(quickReference.amountEur, quickPercent)
      : null;

  useEffect(() => {
    if (status === 'done' && candidates.length === 0) queryInputRef.current?.focus();
  }, [status, candidates.length]);

  const runManualSearch = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!manualQuery.trim() && !manualNumber.trim()) {
      setManualError('Enter a card name, a card number, or both.');
      return;
    }
    setManualBusy(true);
    setManualError(null);
    setManualMessage(null);
    try {
      const found = await searchCatalogueManual(manualQuery, manualNumber, manualLanguage);
      if (found.length === 0) {
        setManualMessage(
          `No card found in ${languageLabel(manualLanguage)}. Check the spelling, try fewer words, or change Card language.`
        );
        return;
      }
      const enriched = await enrichCardsWithCardmarket(found);
      setCandidates((previous) => {
        const foundKeys = new Set(enriched.map((card) => card.key));
        return [...enriched, ...previous.filter((card) => !foundKeys.has(card.key))];
      });
      setSelectedKey(found[0].key);
      setUserPicked(true);
      setWeakAccepted(false);
      setManualMessage(
        `Found ${found.length} catalogue ${found.length === 1 ? 'card' : 'cards'}. The best result is selected above.`
      );
    } catch (searchError) {
      setManualError(
        searchError instanceof Error ? searchError.message : 'The catalogue search failed. Try again.'
      );
    } finally {
      setManualBusy(false);
    }
  };

  const showResults = status === 'done';
  const warnings = result?.warnings ?? [];
  const isWeak = selected ? selected.confidence === 'low' || selected.matchScore < 0.55 : false;
  const needsExplicitChoice = isWeak && !weakAccepted && !userPicked;

  const manualForm = (
    <form onSubmit={runManualSearch}>
      <p className="text-sm font-semibold text-white">Search the catalogue</p>
      <p className="mt-1 text-xs text-ink-400">Enter the card name and/or collector number.</p>
      <div className="mt-3 grid gap-3 sm:grid-cols-[minmax(0,1.4fr)_120px_160px_auto]">
        <div>
          <label htmlFor="manual-name" className="label">
            Card name
          </label>
          <input
            id="manual-name"
            ref={queryInputRef}
            className="field"
            value={manualQuery}
            onChange={(event) => setManualQuery(event.target.value)}
            placeholder="e.g. Charizard ex"
            autoComplete="off"
            data-testid="manual-name"
          />
        </div>
        <div>
          <label htmlFor="manual-number" className="label">
            Number
          </label>
          <input
            id="manual-number"
            className="field"
            value={manualNumber}
            onChange={(event) => setManualNumber(event.target.value)}
            placeholder="e.g. 125"
            autoComplete="off"
            inputMode="numeric"
            data-testid="manual-number"
          />
        </div>
        <div>
          <label htmlFor="manual-language" className="label">
            Language
          </label>
          <select
            id="manual-language"
            className="field"
            value={manualLanguage}
            onChange={(event) => setManualLanguage(event.target.value as LanguageCode)}
            data-testid="manual-language"
          >
            {LANGUAGES.map((item) => (
              <option key={item.code} value={item.code}>
                {item.label}
              </option>
            ))}
          </select>
        </div>
        <div className="flex items-end">
          <button type="submit" className="btn-secondary h-[42px] w-full" disabled={manualBusy}>
            {manualBusy ? <Loader2 size={16} className="animate-spin" /> : <Search size={16} />}
            {manualBusy ? 'Searching…' : 'Search'}
          </button>
        </div>
      </div>
      {manualLanguage === 'sv' && (
        <p className="mt-3 text-xs leading-relaxed text-ink-400">
          The free catalogue has no Swedish cards. English metadata is used and the card is labelled Swedish.
        </p>
      )}
      {manualError && (
        <p role="alert" className="mt-3 text-sm text-amber-200">
          {manualError}
        </p>
      )}
      {manualMessage && <p className="mt-3 text-sm text-ink-300">{manualMessage}</p>}
    </form>
  );

  return (
    <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6 lg:py-8">
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="eyebrow">Identify card</p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-white sm:text-3xl">Card result</h1>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <div>
            <label htmlFor="identify-language" className="label">
              Card language
            </label>
            <select
              id="identify-language"
              className="field h-10 w-40 py-1.5"
              value={language}
              onChange={(event) => onLanguageChange(event.target.value as LanguageCode)}
              data-testid="identify-language"
            >
              {LANGUAGES.map((item) => (
                <option key={item.code} value={item.code}>
                  {item.label}
                </option>
              ))}
            </select>
          </div>
          <button type="button" className="btn-secondary h-10" onClick={onRetake}>
            <RefreshCw size={16} />
            Retake
          </button>
        </div>
      </div>

      <div className="grid gap-5 lg:grid-cols-[240px_minmax(0,1fr)]">
        <aside className="lg:sticky lg:top-24 lg:self-start">
          <div className="panel p-3">
            <img
              src={photo.dataUrl}
              alt="Your card photo"
              className="max-h-[340px] w-full rounded-xl bg-ink-900 object-contain"
            />
            <p className="px-1 pb-1 pt-2 text-[11px] text-ink-400">Processed on this device</p>
          </div>
        </aside>

        <div className="min-w-0 space-y-4">
          {status === 'running' && (
            <div className="panel p-6" aria-live="polite" data-testid="identify-progress">
              <div className="flex items-start gap-4">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-accent-500/25 bg-accent-500/10 text-accent-400">
                  <Loader2 size={22} className="animate-spin" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-base font-semibold text-white">Identifying your card</p>
                  <p className="mt-1 text-sm text-ink-300">{progress.message}</p>
                  <div className="mt-4 h-1.5 overflow-hidden rounded-full bg-ink-700">
                    <div
                      className="h-full rounded-full bg-accent-400 transition-[width] duration-300"
                      style={{ width: `${Math.max(3, Math.min(100, progress.percent))}%` }}
                    />
                  </div>
                  <p className="num mt-2 text-right text-[11px] text-ink-400">{Math.round(progress.percent)}%</p>
                </div>
              </div>
            </div>
          )}

          {status === 'error' && (
            <div role="alert" className="rounded-2xl border border-amber-400/25 bg-amber-400/10 p-5">
              <p className="flex items-center gap-2 font-semibold text-amber-200">
                <AlertTriangle size={18} /> Automatic identification stopped
              </p>
              <p className="mt-2 text-sm leading-relaxed text-amber-100/85">{error}</p>
              <p className="mt-2 text-sm text-amber-100/70">You can still search the free catalogue manually below.</p>
            </div>
          )}

          {showResults && result?.ocrError && (
            <div role="alert" className="rounded-2xl border border-amber-400/25 bg-amber-400/10 p-4 text-sm text-amber-100/90">
              <p className="flex items-center gap-2 font-semibold text-amber-200">
                <AlertTriangle size={17} /> Text recognition did not finish
              </p>
              <p className="mt-2 leading-relaxed">{result.ocrError}</p>
            </div>
          )}

          {showResults && warnings.length > 0 && (
            <div className="rounded-2xl border border-amber-400/20 bg-amber-400/[0.06] p-4 text-sm text-amber-100/85">
              {warnings.map((warning) => (
                <p key={warning} className="flex items-start gap-2 leading-relaxed">
                  <AlertTriangle size={15} className="mt-0.5 shrink-0 text-amber-300" />
                  <span>{warning}</span>
                </p>
              ))}
            </div>
          )}

          {showResults && selected && (
            <div className="panel p-5" data-testid="identify-best-match">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <p className="eyebrow">{selected.confidence === 'high' ? 'Best match' : 'Check this card'}</p>
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold ${CONFIDENCE_STYLE[selected.confidence].className}`}
                >
                  {selected.confidence === 'high' ? <CheckCircle2 size={13} /> : <AlertTriangle size={13} />}
                  {CONFIDENCE_STYLE[selected.confidence].label}
                </span>
              </div>

              <div className="flex flex-col gap-5 sm:flex-row">
                <div className="mx-auto w-28 shrink-0 sm:mx-0 sm:w-32">
                  <CardImage imageBase={selected.imageBase} alt={selected.name} size="low" eager />
                </div>
                <div className="min-w-0 flex-1">
                  <h2 className="text-2xl font-bold tracking-tight text-white sm:text-3xl" data-testid="identified-card-name">
                    {selected.name}
                  </h2>
                  <dl className="mt-3 space-y-1.5 text-sm">
                    <div>
                      <dt className="sr-only">Set</dt>
                      <dd className="text-ink-100">{selected.setName}</dd>
                    </div>
                    <div className="flex gap-2">
                      <dt className="w-24 shrink-0 text-xs uppercase tracking-wider text-ink-400">Card number</dt>
                      <dd className="num font-semibold text-white">{numberText(selected)}</dd>
                    </div>
                    <div className="flex gap-2">
                      <dt className="w-24 shrink-0 text-xs uppercase tracking-wider text-ink-400">Language</dt>
                      <dd className="text-white">{languageLabel(selected.language)}</dd>
                    </div>
                    <div className="flex gap-2">
                      <dt className="w-24 shrink-0 text-xs uppercase tracking-wider text-ink-400">Rarity</dt>
                      <dd className="text-ink-100">{rarityDisplay(selected)}</dd>
                    </div>
                  </dl>

                  {isWeak && (
                    <div
                      role="alert"
                      data-testid="weak-match-warning"
                      className="mt-4 flex flex-wrap items-start gap-2 rounded-xl border border-amber-400/30 bg-amber-400/10 px-3.5 py-3 text-xs leading-relaxed text-amber-100"
                    >
                      <AlertTriangle size={15} className="mt-0.5 shrink-0 text-amber-300" />
                      <span className="min-w-[200px] flex-1">
                        Weak match. Check the name, set and number, or pick another match below, before you confirm.
                      </span>
                      {!weakAccepted && !userPicked && (
                        <button
                          type="button"
                          className="btn-secondary h-8 px-3 text-xs"
                          onClick={() => setWeakAccepted(true)}
                          data-testid="accept-weak-match"
                        >
                          Use this match anyway
                        </button>
                      )}
                    </div>
                  )}

                  {quickPrice && (
                    <div
                      className="mt-4 rounded-xl border border-accent-500/20 bg-accent-500/[0.06] p-4"
                      data-testid="identify-quick-price"
                    >
                      <div className="grid gap-3 sm:grid-cols-3">
                        <div>
                          <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-400">Card value</p>
                          <p className="num mt-1 text-lg font-bold text-white" data-testid="identify-card-value">
                            {quickReference ? formatEur(quickReference.amountEur) : 'No price'}
                          </p>
                        </div>
                        <div>
                          <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-400">
                            Buying percentage
                          </p>
                          <p className="num mt-1 text-lg font-bold text-white" data-testid="identify-percentage">
                            {quickPercent != null ? formatPercent(quickPercent) : '—'}
                          </p>
                        </div>
                        <div>
                          <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-400">
                            My buying price
                          </p>
                          <p className="num mt-1 text-lg font-extrabold text-accent-300" data-testid="identify-buying-price">
                            {quickBuying != null ? formatEur(quickBuying) : '—'}
                          </p>
                        </div>
                      </div>
                      <p className="mt-2 text-[11px] leading-relaxed text-ink-400">
                        {quickReference && quickVariant
                          ? `${variantLabel(quickVariant)} · ${priceReferenceBadge(quickReference)}. Price Guide is not condition-specific.`
                          : quickVariant?.cardmarketGuide?.mappingStatus === 'verified'
                            ? 'Cardmarket Trend is missing or zero for this printing. No automatic buying price is shown.'
                            : 'No verified Cardmarket price for this printing. It will be saved without a price; you can correct it after saving.'}
                      </p>
                    </div>
                  )}

                  <button
                    type="button"
                    className="btn-primary mt-4 w-full py-3.5 sm:w-auto sm:min-w-[240px]"
                    onClick={() => onConfirm(selected)}
                    disabled={needsExplicitChoice}
                    data-testid="confirm-identified-card"
                  >
                    <CheckCircle2 size={18} />
                    {needsExplicitChoice
                      ? 'Choose the correct match below'
                      : isWeak
                        ? quickPrice
                          ? 'Confirm & scan next anyway'
                          : 'Confirm this card anyway'
                        : quickPrice
                          ? confirmLabel ?? 'Confirm & scan next'
                          : 'Confirm this card'}
                  </button>
                  {isWeak && needsExplicitChoice && (
                    <p className="mt-2 text-xs text-amber-200/85">
                      A low-confidence match is never confirmed automatically.
                    </p>
                  )}
                </div>
              </div>
            </div>
          )}

          {showResults && alternatives.length > 0 && (
            <details
              className="panel overflow-hidden"
              open={selected?.confidence !== 'high' || isWeak}
              data-testid="identify-alternatives"
            >
              <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-4 py-3 text-sm font-semibold text-white">
                <span>
                  {selected?.confidence === 'high' && !isWeak
                    ? 'Not this card? Choose another match'
                    : 'Other possible matches'}
                </span>
                <ChevronDown size={16} className="shrink-0 text-ink-400" />
              </summary>
              <ul className="divide-y divide-ink-700/60 border-t border-ink-700/70">
                {alternatives.map((candidate) => (
                  <li key={candidate.key}>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedKey(candidate.key);
                        setUserPicked(true);
                        setWeakAccepted(false);
                      }}
                      aria-pressed={candidate.key === selected?.key}
                      className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-ink-800/70"
                    >
                      <div className="w-9 shrink-0">
                        <CardImage imageBase={candidate.imageBase} alt={candidate.name} size="low" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-semibold text-white">{candidate.name}</p>
                        <p className="truncate text-xs text-ink-300">{candidate.setName}</p>
                        <p className="mt-0.5 truncate text-xs text-ink-400">
                          {numberText(candidate)} · {languageLabel(candidate.language)} · {rarityDisplay(candidate)}
                        </p>
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
            </details>
          )}

          {showResults && candidates.length === 0 && !result?.ocrError && (
            <div className="panel p-5">
              {manualForm}
            </div>
          )}

          {status !== 'running' && candidates.length > 0 && (
            <details className="panel-soft group px-4 py-3">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-sm font-semibold text-ink-200">
                <span>Wrong card? Search manually</span>
                <ChevronDown size={16} className="text-ink-400 transition-transform group-open:rotate-180" />
              </summary>
              <div className="mt-4">{manualForm}</div>
            </details>
          )}

          {showResults && result?.parse && (
            <details className="panel-soft group px-4 py-3">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-sm font-semibold text-ink-200">
                <span>Match details and what the scanner read</span>
                <ChevronDown size={16} className="text-ink-400 transition-transform group-open:rotate-180" />
              </summary>
              <div className="mt-4 space-y-4 text-xs">
                {selected && selected.matchReasons.length > 0 && (
                  <ul className="space-y-1 text-ink-300">
                    {selected.matchReasons.map((reason) => (
                      <li key={reason}>· {reason}</li>
                    ))}
                  </ul>
                )}
                <div className="grid gap-4 md:grid-cols-2">
                  <div>
                    <p className="label">Title strip</p>
                    <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded-lg bg-ink-950/70 p-3 font-mono text-[11px] leading-relaxed text-ink-300 scrollbar-thin">
                      {result.reading?.topText.trim() || '(no text)'}
                    </pre>
                  </div>
                  <div>
                    <p className="label">Bottom strip</p>
                    <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded-lg bg-ink-950/70 p-3 font-mono text-[11px] leading-relaxed text-ink-300 scrollbar-thin">
                      {result.reading?.bottomText.trim() || '(no text)'}
                    </pre>
                  </div>
                </div>
                <div className="rounded-lg bg-ink-950/50 p-3 font-mono text-[11px] leading-relaxed text-ink-400">
                  {result.parse.debug.map((line) => (
                    <p key={line}>{line}</p>
                  ))}
                  {result.reading && <p>OCR_CONFIDENCE={result.reading.confidence}%</p>}
                </div>
              </div>
            </details>
          )}
        </div>
      </div>
    </div>
  );
}
