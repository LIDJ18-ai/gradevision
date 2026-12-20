import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  ExternalLink,
  Loader2,
  RefreshCw,
  Save,
  ScanLine,
  ShoppingCart,
  SlidersHorizontal,
} from 'lucide-react';
import type {
  ConditionCode,
  IdentifiedCard,
  ManualReference,
  PhotoInput,
  ScanRecord,
  VariantOption,
} from '@/types';
import type { ExchangeRateResult } from '@/lib/currency';
import { CONDITION_BY_CODE, languageLabel } from '@/data/languages';
import {
  calculateBuyingPrice,
  convertEurToSek,
  parsePercentageInput,
  parsePriceInput,
} from '@/lib/calculator';
import {
  cardNumberLabel,
  formatDate,
  formatDateTime,
  formatEur,
  formatPercent,
  formatSek,
} from '@/lib/format';
import {
  cardmarketProductUrl,
  cardmarketReferenceFor,
  cardmarketSearchUrl,
  MANUAL_VERIFIED_LABEL,
  manualReference,
  priceReferenceBadge,
} from '@/lib/pricing';
import { useCardmarketState } from '@/lib/cardmarketData';
import { isPositive } from '@/lib/cardmarket';
import { variantLabel } from '@/lib/variants';
import { rarityDisplay } from '@/lib/rarity';
import { deleteScan, putScan } from '@/lib/history';
import { makeBuyingListItem, putBuyingListItem } from '@/lib/buyingList';
import CardImage from '@/components/CardImage';

interface ResultPageProps {
  recordId: string;
  createdAt: string;
  photo: PhotoInput;
  card: IdentifiedCard;
  variant: VariantOption;
  condition: ConditionCode;
  percentageInput: string;
  onPercentageChange: (value: string) => void;
  onOpenBuyingList: () => void;
  manual: ManualReference | null;
  onManualChange: (manual: ManualReference | null) => void;
  fx: ExchangeRateResult;
  fxLoading: boolean;
  onRefreshPrices: () => Promise<void>;
  onEditCard: () => void;
  onEditOptions: () => void;
  onNewScan: () => void;
}

type SaveState = 'idle' | 'saving' | 'saved' | 'error';

const PRESETS = [70, 75, 80, 85, 90];

export default function ResultPage({
  recordId,
  createdAt,
  photo,
  card,
  variant,
  condition,
  percentageInput,
  onPercentageChange,
  onOpenBuyingList,
  manual,
  onManualChange,
  fx,
  fxLoading,
  onRefreshPrices,
  onEditCard,
  onEditOptions,
  onNewScan,
}: ResultPageProps) {
  const conditionDef = CONDITION_BY_CODE[condition];
  const cardmarketState = useCardmarketState();
  const guide = cardmarketReferenceFor(variant, card.language, conditionDef);
  const guideInfo = variant.cardmarketGuide ?? null;
  const guideFields = guideInfo?.fields ?? null;
  const formatField = (value: number | null | undefined) =>
    isPositive(value) ? formatEur(value) : 'Not available';

  const [manualInput, setManualInput] = useState(manual ? String(manual.amountEur) : '');
  const [manualError, setManualError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [listState, setListState] = useState<'idle' | 'saving' | 'added' | 'error'>('idle');
  const [listError, setListError] = useState<string | null>(null);

  useEffect(() => {
    setManualInput(manual ? String(manual.amountEur) : '');
    setManualError(null);
  }, [manual, variant.id, condition]);

  // A valid typed listing is used immediately, so the card value and buying
  // price update as the user types. Saving it adds the timestamp.
  const typedManualValue = parsePriceInput(manualInput);
  const liveCheckedAtRef = useRef<{ value: number | null; at: string }>({ value: null, at: '' });
  if (liveCheckedAtRef.current.value !== typedManualValue) {
    liveCheckedAtRef.current = { value: typedManualValue, at: new Date().toISOString() };
  }
  const liveCheckedAt = liveCheckedAtRef.current.at;
  const savedManualRef = manual ? manualReference(manual, card.language, variant, conditionDef) : null;
  const liveManualRef =
    typedManualValue != null
      ? manualReference({ amountEur: typedManualValue, checkedAt: liveCheckedAt }, card.language, variant, conditionDef)
      : null;
  const manualRef = liveManualRef ?? (manualInput.trim() === '' ? null : savedManualRef);
  const reference = manualRef ?? guide;

  const percent = parsePercentageInput(percentageInput);
  const buying = reference && percent != null ? calculateBuyingPrice(reference.amountEur, percent) : null;
  const rate = fx.rate;
  const buyingSek = buying != null && rate ? convertEurToSek(buying, rate.rate) : null;
  const referenceSek = reference && rate ? convertEurToSek(reference.amountEur, rate.rate) : null;

  const refKind = reference?.kind ?? null;
  const refAmount = reference?.amountEur ?? null;
  const refExact = reference?.isExact ?? false;
  const refTitle = reference?.title ?? '';
  const refSource = reference?.source ?? '';
  const refUpdatedAt = reference?.updatedAt ?? null;
  const variantText = variantLabel(variant);
  const langText = languageLabel(card.language);
  const numberLabel = cardNumberLabel(card.localId, card.setOfficial, card.setTotal);
  const fullName = `${card.name} · ${card.setName} ${numberLabel}`;
  const conditionText = conditionDef.label;
  const rateValue = rate?.rate ?? null;
  const rateDate = rate?.rateDate ?? null;
  const rateFetchedAt = rate?.fetchedAt ?? null;

  // Auto-save the scan (and update it when the percentage or price changes).
  useEffect(() => {
    if (refKind == null || refAmount == null || percent == null || buying == null) {
      setSaveState('idle');
      if (recordId) {
        deleteScan(recordId).catch(() => {
          // If the draft was never saved, there is nothing to delete.
        });
      }
      return;
    }

    setSaveState('saving');
    setSaveError(null);
    const timer = window.setTimeout(() => {
      const record: ScanRecord = {
        id: recordId,
        createdAt,
        savedAt: new Date().toISOString(),
        imageDataUrl: photo.dataUrl,
        card: {
          id: card.id,
          name: card.name,
          fullName,
          setId: card.setId,
          setName: card.setName,
          localId: card.localId,
          setOfficial: card.setOfficial,
          setTotal: card.setTotal,
          rarity: card.rarity,
          rarityLabel: card.rarityLabel ?? null,
          rarityCode: card.rarityCode ?? null,
          language: card.language,
          languageLabel: langText,
          variantId: variant.id,
          variantLabel: variantText,
          finish: variant.finish,
          cardmarketProductId: variant.cardmarketProductId,
        },
        condition,
        reference: {
          kind: refKind,
          amountEur: refAmount,
          isExact: refExact,
          title: refTitle,
          source: refSource,
          updatedAt: refUpdatedAt,
        },
        percentage: percent,
        buyingPriceEur: buying,
        sek:
          rateValue != null && rateDate != null && rateFetchedAt != null && referenceSek != null && buyingSek != null
            ? {
                rate: rateValue,
                rateDate,
                fetchedAt: rateFetchedAt,
                referenceSek,
                buyingPriceSek: buyingSek,
              }
            : null,
      };
      putScan(record)
        .then(() => setSaveState('saved'))
        .catch((error: unknown) => {
          setSaveState('error');
          setSaveError(error instanceof Error ? error.message : 'Local history storage failed.');
        });
    }, 200);

    return () => window.clearTimeout(timer);
  }, [
    recordId,
    createdAt,
    photo.dataUrl,
    card.id,
    card.name,
    card.setId,
    card.setName,
    card.localId,
    card.setOfficial,
    card.setTotal,
    card.rarity,
    card.rarityLabel,
    card.rarityCode,
    card.language,
    variant.id,
    variant.finish,
    variant.cardmarketProductId,
    condition,
    refKind,
    refAmount,
    refExact,
    refTitle,
    refSource,
    refUpdatedAt,
    percent,
    buying,
    fullName,
    langText,
    variantText,
    rateValue,
    rateDate,
    rateFetchedAt,
    referenceSek,
    buyingSek,
  ]);

  const submitManual = (event: React.FormEvent) => {
    event.preventDefault();
    const value = parsePriceInput(manualInput);
    if (value == null) {
      setManualError('Enter a price above €0.00, for example 124.99.');
      return;
    }
    setManualError(null);
    onManualChange({ amountEur: value, checkedAt: new Date().toISOString() });
  };

  // If the card, price, percentage or condition changes after adding, allow a
  // fresh add of the updated result instead of silently keeping a stale one.
  useEffect(() => {
    setListState('idle');
    setListError(null);
  }, [recordId, variant.id, condition, manual?.amountEur, manual?.checkedAt, reference?.amountEur, reference?.kind, buying]);

  const handleAddToBuyingList = async () => {
    if (!reference || buying == null || percent == null) return;
    setListState('saving');
    setListError(null);
    try {
      const item = makeBuyingListItem({
        photo,
        card,
        variant,
        condition,
        reference,
        percentage: percent,
        buyingPriceEur: buying,
      });
      await putBuyingListItem(item);
      setListState('added');
    } catch (error) {
      setListState('error');
      setListError(error instanceof Error ? error.message : 'The card could not be added to the buying list.');
    }
  };

  const addToListDisabled = !reference || buying == null || listState === 'saving' || listState === 'added';
  const productUrl = cardmarketProductUrl(variant.cardmarketProductId);
  const cardmarketUrl = productUrl ?? cardmarketSearchUrl(card.name);
  const cardmarketLinkLabel = productUrl ? 'Open Cardmarket' : 'Search Cardmarket';
  const manualPreviewBuying =
    typedManualValue != null && percent != null ? calculateBuyingPrice(typedManualValue, percent) : null;
  // EUR is always the main value. SEK is only a secondary conversion when a rate exists.
  const mainReferenceText = reference ? formatEur(reference.amountEur) : '—';
  const mainBuyingText = buying != null ? formatEur(buying) : '—';
  const lastSuccessfulUpdate = cardmarketState.data?.meta.updatedAt ?? null;
  const priceGuideCreatedAt = cardmarketState.data?.meta.priceGuideCreatedAt ?? guideInfo?.priceUpdatedAt ?? null;
  const noPriceMessage = reference
    ? null
    : guideInfo
      ? guideInfo.mappingStatus === 'verified'
        ? guideInfo.note || 'Cardmarket Trend is missing or zero for this product. No automatic buying price is shown.'
        : `No Cardmarket price is shown because the product match is not verified. ${guideInfo.mappingReason}`
      : cardmarketState.status === 'loading' || cardmarketState.refreshing
        ? 'Loading Cardmarket Price Guide data…'
        : 'No valid Cardmarket Price Guide value is available for this printing. No price is shown as zero.';

  return (
    <div className="mx-auto max-w-5xl px-4 py-6 sm:px-6 lg:py-8">
      <p className="eyebrow mb-4">Scan result</p>

      {listState === 'added' && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-accent-500/25 bg-accent-500/[0.07] px-4 py-3 text-sm">
          <p className="flex items-center gap-2 text-accent-200">
            <CheckCircle2 size={16} />
            Card added to your buying list.
          </p>
          <button type="button" className="btn-secondary" onClick={onOpenBuyingList} data-testid="view-buying-list">
            View buying list
          </button>
        </div>
      )}
      {listError && (
        <div role="alert" className="mb-4 rounded-xl border border-amber-400/25 bg-amber-400/10 px-4 py-3 text-sm text-amber-200">
          {listError}
        </div>
      )}

      <div className="grid gap-5 lg:grid-cols-[230px_minmax(0,1fr)]">
        <aside className="order-2 space-y-3 lg:sticky lg:top-24 lg:order-1 lg:col-start-1 lg:row-start-1 lg:self-start">
          <div className="panel p-4">
            <div className="mx-auto w-40 sm:w-44">
              <CardImage imageBase={card.imageBase} alt={card.name} size="high" eager />
            </div>
            <div className="mt-4 space-y-2 border-t border-ink-700/70 pt-3">
              <button type="button" className="btn-secondary w-full" onClick={onEditOptions}>
                <SlidersHorizontal size={15} />
                Finish / condition
              </button>
              <button type="button" className="btn-ghost w-full" onClick={onEditCard}>
                <ArrowLeft size={15} />
                Edit card identification
              </button>
            </div>
          </div>
        </aside>

        <div className="order-1 min-w-0 space-y-4 lg:order-2 lg:col-start-2 lg:row-start-1">
          <section className="panel p-5 sm:p-6" aria-label="Buying summary" data-testid="buying-summary">
            <div className="min-w-0">
              <h1 className="text-3xl font-bold tracking-tight text-white sm:text-4xl" data-testid="result-card-name">
                {card.name}
              </h1>
              <p className="mt-2 text-base text-ink-100" data-testid="result-set-name">
                {card.setName}
              </p>
              <dl className="mt-3 space-y-1.5 text-sm">
                <div className="flex gap-2">
                  <dt className="w-28 shrink-0 text-xs uppercase tracking-wider text-ink-400">Card number</dt>
                  <dd className="num font-semibold text-white">{numberLabel}</dd>
                </div>
                <div className="flex gap-2">
                  <dt className="w-28 shrink-0 text-xs uppercase tracking-wider text-ink-400">Language</dt>
                  <dd className="text-white">{langText}</dd>
                </div>
              </dl>
            </div>

            <div className="mt-6 rounded-2xl border border-ink-700 bg-ink-950/45 p-4 sm:p-5">
              <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-ink-400">
                {manualRef ? 'Manual verified listing' : 'Cardmarket Trend'}
              </p>
              <p className="num mt-1 text-3xl font-extrabold tracking-tight text-white sm:text-4xl" data-testid="at-a-glance-card-value">
                {mainReferenceText}
              </p>
              <p className="mt-1 text-xs text-ink-400">
                {reference
                  ? reference.isExact
                    ? 'Entered by you — not checked live'
                    : `${priceReferenceBadge(reference)} · EUR`
                  : 'No automatic price shown'}
              </p>
              {lastSuccessfulUpdate && (
                <p className="num mt-1 text-xs text-ink-400" data-testid="result-last-updated">
                  Cardmarket prices last updated: {formatDateTime(lastSuccessfulUpdate)}
                </p>
              )}
              {rate && reference && referenceSek != null && (
                <p className="num mt-1 text-xs text-ink-400">
                  In SEK: <span>{formatSek(referenceSek)}</span>
                </p>
              )}
              {noPriceMessage && (
                <p
                  role="status"
                  className="mt-3 rounded-lg border border-amber-400/20 bg-amber-400/[0.07] px-3 py-2 text-xs leading-relaxed text-amber-100/85"
                  data-testid="cardmarket-price-message"
                >
                  {noPriceMessage}
                </p>
              )}
            </div>

            <div className="mt-4 rounded-2xl border border-ink-700 bg-ink-950/45 p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-ink-400">
                  My buying percentage
                </p>
                <p className="num text-2xl font-extrabold text-white" data-testid="at-a-glance-percentage">
                  {percent != null ? formatPercent(percent) : '—'}
                </p>
              </div>
              <div className="mt-3 grid gap-2 sm:grid-cols-[minmax(0,1fr)_110px] sm:items-end">
                <div className="grid grid-cols-5 gap-2">
                  {PRESETS.map((preset) => {
                    const active = percent === preset;
                    return (
                      <button
                        key={preset}
                        type="button"
                        aria-pressed={active}
                        disabled={!reference}
                        onClick={() => onPercentageChange(String(preset))}
                        data-testid={`percent-${preset}`}
                        className={`num rounded-xl border py-2.5 text-sm font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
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
                <div>
                  <label htmlFor="custom-percent" className="label">
                    Custom %
                  </label>
                  <div className="relative">
                    <input
                      id="custom-percent"
                      className="field num pr-8"
                      inputMode="decimal"
                      value={percentageInput}
                      disabled={!reference}
                      onChange={(event) => onPercentageChange(event.target.value)}
                      data-testid="custom-percent"
                      autoComplete="off"
                    />
                    <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-sm text-ink-400">%</span>
                  </div>
                </div>
              </div>
              {percent == null && reference && (
                <p role="alert" className="mt-2 text-xs text-amber-200">
                  Enter a percentage from 1 to 100, for example 82.5.
                </p>
              )}
            </div>

            <div className="mt-4 rounded-2xl border border-accent-500/25 bg-accent-500/[0.07] p-4 sm:p-5">
              <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-accent-200/80">
                My buying price
              </p>
              <p
                className={`num mt-1 text-4xl font-extrabold tracking-tight sm:text-5xl ${
                  buying != null ? 'text-white' : 'text-ink-500'
                }`}
                data-testid="at-a-glance-buying-price"
              >
                {mainBuyingText}
              </p>
              <p className="num mt-2 text-xs text-ink-300">
                {buying != null ? (
                  <>
                    <span data-testid="final-price">{formatEur(buying)}</span>
                    {rate && buyingSek != null && (
                      <>
                        {' '}·{' '}
                        <span className="text-ink-200">
                          In SEK: <span data-testid="final-price-sek">{formatSek(buyingSek)}</span>
                        </span>
                      </>
                    )}
                  </>
                ) : (
                  '—'
                )}
              </p>
              <p className="mt-2 text-xs leading-relaxed text-ink-300">
                {reference && percent != null && buying != null
                  ? `${formatPercent(percent)} of ${formatEur(reference.amountEur)} reference`
                  : reference
                    ? 'Enter a valid percentage'
                    : 'Waiting for a valid reference price'}
                {rate && buying != null && buyingSek != null ? ` · In SEK: ${formatSek(buyingSek)}` : ''}
              </p>
            </div>

            <p className="mt-3 text-xs leading-relaxed text-ink-400" data-testid="at-a-glance-source">
              {reference
                ? reference.isExact
                  ? `Source: ${MANUAL_VERIFIED_LABEL}. You entered this price; PokeScan did not check it live.`
                  : guideInfo?.source === 'cardmarket-official'
                    ? `Source: Cardmarket Price Guide Trend for product #${guideInfo.productId}. It is not a Lowest Listing and is not separated by language or condition.`
                    : `Source: ${reference.title}. It is not an exact lowest listing.`
                : 'No valid Cardmarket price. PokeScan never shows a missing price as zero.'}
            </p>

            <div className="mt-4 flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => void handleAddToBuyingList()}
                disabled={addToListDisabled}
                data-testid="add-to-buying-list"
              >
                {listState === 'saving' ? (
                  <Loader2 size={16} className="animate-spin" />
                ) : listState === 'added' ? (
                  <Check size={16} />
                ) : (
                  <ShoppingCart size={16} />
                )}
                {listState === 'saving' ? 'Adding…' : listState === 'added' ? 'Added to buying list' : 'Add to buying list'}
              </button>
              <button
                type="button"
                className="btn-primary"
                onClick={onNewScan}
                data-testid="scan-next-card"
              >
                <ScanLine size={17} />
                Scan next card
              </button>
            </div>

            <div className="mt-3 flex items-center gap-2 text-xs" aria-live="polite">
              {saveState === 'saved' && (
                <>
                  <Save size={13} className="text-accent-400" />
                  <span className="text-ink-300">Saved to local history</span>
                </>
              )}
              {saveState === 'saving' && (
                <>
                  <Loader2 size={13} className="animate-spin text-ink-400" />
                  <span className="text-ink-400">Saving to local history…</span>
                </>
              )}
              {saveState === 'error' && <span className="text-amber-300">Not saved: {saveError}</span>}
              {saveState === 'idle' && <span className="text-ink-400">Nothing saved while there is no valid price.</span>}
            </div>
          </section>

          <details className="panel-soft group px-4 py-3">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-sm font-semibold text-ink-200">
              <span>Price source and Cardmarket details</span>
              <span className="text-xs text-ink-400 group-open:hidden">Open</span>
            </summary>
            <div className="mt-4 space-y-4 text-sm">
              <div className="grid gap-x-5 gap-y-3 rounded-xl border border-ink-700/70 bg-ink-950/40 p-4 sm:grid-cols-2" data-testid="price-summary">
                <div>
                  <p className="label">Card name</p>
                  <p className="mt-0.5 font-semibold text-white">{card.name}</p>
                </div>
                <div>
                  <p className="label">Set</p>
                  <p className="mt-0.5 text-ink-100">{card.setName}</p>
                </div>
                <div>
                  <p className="label">Card number</p>
                  <p className="mt-0.5 text-ink-100">{numberLabel}</p>
                </div>
                <div>
                  <p className="label">Language</p>
                  <p className="mt-0.5 text-ink-100">{langText}</p>
                </div>
                <div>
                  <p className="label">Rarity</p>
                  <p className="mt-0.5 text-ink-100">{rarityDisplay(card)}</p>
                </div>
                <div>
                  <p className="label">Variant</p>
                  <p className="mt-0.5 text-ink-100">{variantText}</p>
                </div>
                <div>
                  <p className="label">Condition</p>
                  <p className="mt-0.5 text-ink-100">
                    {conditionText} <span className="num text-ink-400">({condition})</span>
                  </p>
                </div>
                <div>
                  <p className="label">Cardmarket reference price</p>
                  <p className="num mt-0.5 font-semibold text-white" data-testid="summary-reference-price">
                    {reference ? formatEur(reference.amountEur) : '—'}
                  </p>
                </div>
                <div>
                  <p className="label">Price source</p>
                  <p className="mt-0.5 text-ink-100" data-testid="summary-price-source">
                    {reference ? reference.source : 'No source — no valid price'}
                  </p>
                </div>
                <div>
                  <p className="label">Last update time</p>
                  <p className="mt-0.5 text-ink-100" data-testid="summary-last-updated">
                    {reference ? formatDateTime(reference.updatedAt) : '—'}
                  </p>
                </div>
              </div>

              {guideInfo && (
                <div
                  className="grid gap-x-5 gap-y-3 rounded-xl border border-ink-700/70 bg-ink-950/40 p-4 sm:grid-cols-3"
                  data-testid="cardmarket-guide-details"
                >
                  <div>
                    <p className="label">Cardmarket Low</p>
                    <p className="num mt-0.5 font-semibold text-white" data-testid="cardmarket-low">
                      {formatField(guideInfo.low)}
                    </p>
                  </div>
                  <div>
                    <p className="label">Average</p>
                    <p className="num mt-0.5 text-ink-100">{formatField(guideFields?.avg)}</p>
                  </div>
                  <div>
                    <p className="label">Average 1 day</p>
                    <p className="num mt-0.5 text-ink-100">{formatField(guideFields?.avg1)}</p>
                  </div>
                  <div>
                    <p className="label">Average 7 days</p>
                    <p className="num mt-0.5 text-ink-100">{formatField(guideFields?.avg7)}</p>
                  </div>
                  <div>
                    <p className="label">Average 30 days</p>
                    <p className="num mt-0.5 text-ink-100">{formatField(guideFields?.avg30)}</p>
                  </div>
                  <div>
                    <p className="label">Cardmarket product ID</p>
                    <p className="num mt-0.5 text-ink-100" data-testid="cardmarket-product-id">
                      {guideInfo.productId ? `#${guideInfo.productId}` : 'Not linked'}
                    </p>
                  </div>
                  <div className="sm:col-span-3">
                    <p className="text-xs leading-relaxed text-ink-300" data-testid="cardmarket-mapping-status">
                      <span className="font-semibold text-ink-200">Product match: {guideInfo.mappingStatus}.</span>{' '}
                      {guideInfo.mappingReason}
                    </p>
                    <p className="mt-1 text-xs leading-relaxed text-ink-400">{guideInfo.priceColumnReason}</p>
                    {guideInfo.note && guideInfo.priceColumnReason !== guideInfo.note && (
                      <p className="mt-1 text-xs leading-relaxed text-amber-200/85">{guideInfo.note}</p>
                    )}
                  </div>
                </div>
              )}

              {manualRef ? (
                <div className="rounded-xl border border-accent-500/25 bg-accent-500/[0.07] p-4" data-testid="reference-banner">
                  <p className="flex items-center gap-2 text-sm font-bold tracking-wide text-accent-300">
                    <CheckCircle2 size={17} />
                    {MANUAL_VERIFIED_LABEL}
                  </p>
                  <p className="mt-2 text-sm leading-relaxed text-accent-50/80">
                    You checked Cardmarket for this language, variant and condition. PokeScan saved your price,
                    condition and timestamp. It did not verify this listing live.
                  </p>
                </div>
              ) : guide ? (
                <div className="rounded-xl border border-amber-400/25 bg-amber-400/[0.07] p-4" data-testid="reference-banner">
                  <p className="flex items-center gap-2 text-sm font-bold tracking-wide text-amber-300">
                    <AlertTriangle size={17} />
                    Cardmarket Price Guide — not a Lowest Listing
                  </p>
                  <p className="mt-2 text-sm leading-relaxed text-amber-50/80">
                    Trend is the main guide value and Low is shown separately. The free guide does not separate
                    language or condition, so these are not English Near Mint prices.{' '}
                    {guideInfo?.priceColumnReason}
                  </p>
                </div>
              ) : (
                <div className="rounded-xl border border-rose-400/25 bg-rose-400/[0.07] p-4" data-testid="reference-banner">
                  <p className="flex items-center gap-2 text-sm font-extrabold tracking-wide text-rose-200">
                    <AlertTriangle size={17} />
                    {guideInfo && guideInfo.mappingStatus !== 'verified'
                      ? 'Cardmarket product match not verified'
                      : 'No usable Cardmarket price'}
                  </p>
                  <p className="mt-2 text-sm leading-relaxed text-rose-50/75">
                    {guideInfo
                      ? guideInfo.mappingStatus !== 'verified'
                        ? guideInfo.mappingReason
                        : guideInfo.note || 'Cardmarket Trend is missing or zero for this product.'
                      : 'The Cardmarket Price Guide has no usable value for this printing. You can still enter a listing you found on Cardmarket below.'}
                  </p>
                </div>
              )}

              <div
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-ink-700/70 bg-ink-950/40 p-4"
                data-testid="cardmarket-update-status"
              >
                <div className="min-w-0">
                  <p className="label">Cardmarket prices — last successful update</p>
                  <p className="num mt-0.5 text-ink-100" data-testid="cardmarket-last-updated">
                    {lastSuccessfulUpdate ? formatDateTime(lastSuccessfulUpdate) : 'Not downloaded yet'}
                  </p>
                  <p className="mt-1 text-xs text-ink-400">
                    {priceGuideCreatedAt
                      ? `Price Guide file: ${formatDateTime(priceGuideCreatedAt)}`
                      : 'Price Guide file timestamp not available.'}
                    {cardmarketState.data?.meta.lastCheckedAt
                      ? ` · Last checked: ${formatDateTime(cardmarketState.data.meta.lastCheckedAt)}`
                      : ''}
                  </p>
                  {cardmarketState.error && (
                    <p role="alert" className="mt-2 text-xs leading-relaxed text-amber-200">
                      {cardmarketState.error}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  className="btn-secondary shrink-0"
                  onClick={() => void onRefreshPrices()}
                  disabled={cardmarketState.refreshing}
                  data-testid="refresh-cardmarket-prices"
                >
                  <RefreshCw size={15} className={cardmarketState.refreshing ? 'animate-spin' : ''} />
                  {cardmarketState.refreshing ? 'Refreshing…' : 'Refresh Prices'}
                </button>
              </div>

              <p className="text-xs leading-relaxed text-ink-400">
                {rate
                  ? `SEK uses the ECB reference rate ${rate.rate.toFixed(4)} (${formatDate(rate.rateDate)}), fetched ${formatDateTime(rate.fetchedAt)}.`
                  : fxLoading
                    ? 'Loading the EUR → SEK rate; showing EUR for now.'
                    : fx.error ?? 'Showing EUR because the SEK rate is unavailable.'}
                {fx.stale ? ' Saved rate — live update failed.' : ''}
              </p>

              <a
                href={cardmarketUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="btn-secondary w-full sm:w-auto"
                data-testid="open-cardmarket"
                title={productUrl ? `Cardmarket product #${variant.cardmarketProductId}` : 'Cardmarket name search'}
              >
                {cardmarketLinkLabel}
                <ExternalLink size={15} />
              </a>
            </div>
          </details>

          <details className="panel-soft group px-4 py-3" open={manualRef != null}>
            <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-sm font-semibold text-ink-200">
              <span>Use a manual Cardmarket listing</span>
              <span className="text-xs text-ink-400 group-open:hidden">Open</span>
            </summary>
            <div className="mt-4" data-testid="manual-listing-section">
              <p className="text-xs leading-relaxed text-ink-400">
                Open the exact Cardmarket product, set the filters to {langText} · {variantText} · {conditionDef.label} ({condition}),
                then enter the lowest listing you see. Trend and buying price update as you type.
              </p>
              <a
                href={cardmarketUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="btn-secondary mt-3"
                data-testid="open-cardmarket-manual"
              >
                {cardmarketLinkLabel}
                <ExternalLink size={15} />
              </a>
              {productUrl ? (
                <p className="mt-2 text-[11px] leading-relaxed text-ink-400">
                  Opens Cardmarket product #{variant.cardmarketProductId}. Cardmarket may ask you to log in.
                </p>
              ) : (
                <p className="mt-2 text-[11px] leading-relaxed text-amber-200/85">
                  This printing has no linked Cardmarket product ID. The button opens a Cardmarket name search.
                </p>
              )}

              <form onSubmit={submitManual} className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-start">
                <div className="min-w-0 flex-1">
                  <label htmlFor="manual-price" className="label">
                    Lowest listing for {conditionDef.label} ({condition})
                  </label>
                  <div className="relative">
                    <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-ink-400">€</span>
                    <input
                      id="manual-price"
                      className="field num pl-7"
                      inputMode="decimal"
                      value={manualInput}
                      onChange={(event) => {
                        const value = event.target.value;
                        setManualInput(value);
                        setManualError(null);
                        // Clearing the field returns to the guide low at once.
                        if (value.trim() === '' && manual) onManualChange(null);
                      }}
                      placeholder="Lowest listing, e.g. 124.99"
                      data-testid="manual-price"
                      autoComplete="off"
                    />
                  </div>
                  {manualError && (
                    <p role="alert" className="mt-1.5 text-xs text-amber-200">
                      {manualError}
                    </p>
                  )}
                </div>
                <button type="submit" className="btn-primary h-[42px] shrink-0" data-testid="manual-price-submit">
                  <Check size={16} />
                  {manual ? 'Update verified listing' : 'Save verified listing'}
                </button>
              </form>

              <div
                className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-ink-700/80 bg-ink-950/40 px-4 py-3"
                data-testid="manual-buying-preview"
              >
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-400">
                    Buying price at {percent != null ? formatPercent(percent) : 'selected percentage'}
                  </p>
                  <p
                    className={`num mt-0.5 text-2xl font-extrabold tracking-tight ${
                      manualPreviewBuying != null ? 'text-white' : 'text-ink-500'
                    }`}
                    data-testid="manual-preview-price"
                  >
                    {manualPreviewBuying != null ? formatEur(manualPreviewBuying) : '—'}
                  </p>
                </div>
                <p className="max-w-xs text-[11px] leading-relaxed text-ink-400">
                  {manualPreviewBuying != null
                    ? manual == null || manual.amountEur !== typedManualValue
                      ? 'Updates live and is used in the result above. Press Save to store this listing with a timestamp.'
                      : 'This listing is your reference. Type a new price to update the result, then press Update.'
                    : manualInput.trim()
                      ? 'Enter a price above €0.00 and a valid percentage.'
                      : 'Type the lowest listing to update the card value and buying price.'}
                </p>
              </div>

              {manual && (
                <button
                  type="button"
                  className="btn-ghost mt-2 px-0 text-xs text-ink-400 hover:bg-transparent hover:text-ink-200"
                  onClick={() => {
                    setManualError(null);
                    onManualChange(null);
                  }}
                  data-testid="remove-manual-price"
                >
                  {guide != null
                    ? `Remove manually verified listing — use Cardmarket Trend ${formatEur(guide.amountEur)}`
                    : 'Remove manually verified listing'}
                </button>
              )}
              <p className="mt-2 text-[11px] leading-relaxed text-ink-400">
                Saved as {MANUAL_VERIFIED_LABEL} with the selected condition and a timestamp. PokeScan does not verify the
                listing live.
              </p>
            </div>
          </details>
        </div>
      </div>
    </div>
  );
}
