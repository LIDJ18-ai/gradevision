import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Loader2,
  Minus,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  ShoppingCart,
  Trash2,
  X,
} from 'lucide-react';
import type { IdentifiedCard, LanguageCode } from '@/types';
import type { ExchangeRateResult } from '@/lib/currency';
import { loadExchangeRate } from '@/lib/currency';
import {
  CART_CONDITIONS,
  adjustmentDirection,
  calculateCartLine,
  cartConditionLabel,
  convertCartToSek,
  correctCartItemCard,
  formatAdjustmentPercent,
  listCartItems,
  loadCartSettings,
  normalizeCartCondition,
  parseOptionalSignedPercentage,
  parsePurchaseCostInput,
  parseSignedPercentage,
  removeCartItem,
  replaceCartItems,
  saveCartSettings,
  setCartItemCondition,
  setCartItemConditionAdjustment,
  setCartItemPercentageOverride,
  setCartItemPurchaseCost,
  setCartItemQuantity,
  summarizeCart,
  type CartConditionCode,
  type CartItem,
} from '@/lib/cart';
import { exactCardImageBase } from '@/lib/cardImage';
import { LANGUAGES, languageLabel } from '@/data/languages';
import { cardNumberLabel, formatDateTime, formatEur, formatPercent, formatSek } from '@/lib/format';
import { enrichCardWithCardmarket } from '@/lib/cardmarketEnrich';
import { searchCatalogueManual } from '@/lib/identify';
import CardImage from '@/components/CardImage';

const ADJUSTMENT_PRESETS = [-5, -10, -15, -20, -25];
const SEARCH_LANGUAGES = LANGUAGES.filter((language) => language.tcgdex != null);

type SaveState = 'idle' | 'saving' | 'saved' | 'error';

function signedEur(value: number | null): string {
  if (value == null) return '—';
  if (value > 0) return `+${formatEur(value)}`;
  return formatEur(value);
}

function confidenceChip(item: CartItem) {
  if (item.confidence === 'uncertain') {
    return (
      <span className="chip border-amber-400/45 bg-amber-400/10 text-amber-200" data-testid="cart-item-confidence">
        <AlertTriangle size={12} /> Uncertain · not verified
      </span>
    );
  }
  if (item.confidence === 'confirmed') {
    return (
      <span className="chip border-sky-400/40 bg-sky-400/10 text-sky-200" data-testid="cart-item-confidence">
        <CheckCircle2 size={12} /> Confirmed by you
      </span>
    );
  }
  return (
    <span className="chip border-accent-500/40 bg-accent-500/10 text-accent-300" data-testid="cart-item-confidence">
      <CheckCircle2 size={12} /> Verified exact printing
    </span>
  );
}

function priceSourceLine(item: CartItem): string {
  if (item.confidence === 'uncertain') return 'No price for an uncertain card';
  if (!item.price) return 'No price available';
  return item.price.kind === 'manual'
    ? 'Manual verified listing · entered by you, not checked live'
    : 'Cardmarket Price Guide trend · not Lowest Listing';
}

function CartCorrectPanel({
  item,
  onClose,
  onCorrect,
}: {
  item: CartItem;
  onClose: () => void;
  onCorrect: (candidate: IdentifiedCard) => Promise<void>;
}) {
  const [query, setQuery] = useState(item.card.name);
  const [number, setNumber] = useState('');
  const [language, setLanguage] = useState<LanguageCode>(item.card.language);
  const [results, setResults] = useState<IdentifiedCard[]>([]);
  const [searching, setSearching] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const runSearch = async () => {
    if (!query.trim() && !number.trim()) {
      setError('Type a card name, a collector number, or both.');
      return;
    }
    setSearching(true);
    setError(null);
    try {
      const found = await searchCatalogueManual(query.trim(), number.trim(), language);
      setResults(found.slice(0, 8));
      if (found.length === 0) setError('No catalogue card matched that name and number.');
    } catch (searchError) {
      setError(searchError instanceof Error ? searchError.message : 'The catalogue search failed.');
    } finally {
      setSearching(false);
    }
  };

  const choose = async (candidate: IdentifiedCard) => {
    setBusy(true);
    setError(null);
    try {
      await onCorrect(candidate);
    } catch (correctError) {
      setError(correctError instanceof Error ? correctError.message : 'The card could not be corrected.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-3 rounded-xl border border-ink-700 bg-ink-950/70 p-3" data-testid="cart-correct-panel">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="text-xs font-semibold text-white">Correct card</p>
          <p className="mt-0.5 text-[11px] leading-relaxed text-ink-400">
            Choose the exact printing. Its image, name, set, number, language and price reference change together.
          </p>
        </div>
        <button type="button" className="btn-ghost min-h-[40px] px-2 text-ink-400" onClick={onClose} aria-label="Close correct card">
          <X size={16} />
        </button>
      </div>
      <div className="mt-2 grid gap-2 sm:grid-cols-[1fr_6rem_8rem_auto]">
        <input
          className="field h-11 text-sm"
          placeholder="Card name"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label="Card name to search"
          data-testid="cart-correct-name"
        />
        <input
          className="field h-11 text-sm"
          placeholder="Number"
          value={number}
          onChange={(event) => setNumber(event.target.value)}
          aria-label="Collector number to search"
          data-testid="cart-correct-number"
        />
        <select
          className="field h-11 text-sm"
          value={language}
          onChange={(event) => setLanguage(event.target.value as LanguageCode)}
          aria-label="Catalogue language"
          data-testid="cart-correct-language"
        >
          {SEARCH_LANGUAGES.map((option) => (
            <option key={option.code} value={option.code}>
              {option.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="btn-secondary min-h-[44px] px-3 text-xs"
          onClick={() => void runSearch()}
          disabled={searching || busy}
          data-testid="cart-correct-search"
        >
          {searching ? <Loader2 size={14} className="animate-spin" /> : <Search size={14} />}
          Search
        </button>
      </div>
      {error && <p className="mt-2 text-xs text-rose-300" role="alert">{error}</p>}
      {results.length > 0 && (
        <div className="mt-2 grid gap-2 sm:grid-cols-2">
          {results.map((result) => (
            <button
              key={result.key}
              type="button"
              className="flex items-center gap-2 rounded-lg border border-ink-700 bg-ink-900/60 p-2 text-left hover:border-accent-500/50 disabled:opacity-50"
              onClick={() => void choose(result)}
              disabled={busy}
              data-testid={`cart-correct-result-${result.id}`}
            >
              <div className="w-10 shrink-0">
                <CardImage imageBase={exactCardImageBase(result)} alt={result.name} size="low" />
              </div>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xs font-semibold text-white">{result.name}</span>
                <span className="block truncate text-[10px] text-ink-400">
                  {result.setName} · {cardNumberLabel(result.localId, result.setOfficial, result.setTotal)} ·{' '}
                  {languageLabel(result.language)}
                </span>
              </span>
              {busy && <Loader2 size={14} className="animate-spin text-accent-300" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function CartItemCard({
  item,
  globalPct,
  correcting,
  onToggleCorrect,
  onCorrect,
  onQuantity,
  onCondition,
  onConditionAdjustment,
  onOverride,
  onPurchaseCost,
  onRemove,
}: {
  item: CartItem;
  globalPct: number;
  correcting: boolean;
  onToggleCorrect: () => void;
  onCorrect: (candidate: IdentifiedCard) => Promise<void>;
  onQuantity: (quantity: number) => void;
  onCondition: (condition: CartConditionCode) => void;
  onConditionAdjustment: (pct: number | null) => void;
  onOverride: (pct: number | null) => void;
  onPurchaseCost: (cost: number | null) => void;
  onRemove: () => void;
}) {
  const line = calculateCartLine(item, globalPct);
  const [costInput, setCostInput] = useState(item.purchaseCostEur != null ? String(item.purchaseCostEur) : '');
  const [conditionAdjInput, setConditionAdjInput] = useState(
    item.conditionAdjustmentPct != null ? String(item.conditionAdjustmentPct) : ''
  );
  const [overrideInput, setOverrideInput] = useState(item.percentageOverride != null ? String(item.percentageOverride) : '');
  const [fieldError, setFieldError] = useState<string | null>(null);

  useEffect(() => {
    setCostInput(item.purchaseCostEur != null ? String(item.purchaseCostEur) : '');
    setConditionAdjInput(item.conditionAdjustmentPct != null ? String(item.conditionAdjustmentPct) : '');
    setOverrideInput(item.percentageOverride != null ? String(item.percentageOverride) : '');
    setFieldError(null);
  }, [item.id, item.updatedAt, item.purchaseCostEur, item.conditionAdjustmentPct, item.percentageOverride]);

  const commitCost = () => {
    const parsed = parsePurchaseCostInput(costInput);
    if (parsed === 'invalid') {
      setFieldError('Purchase cost must be €0 or more, for example 12.50.');
      return;
    }
    setFieldError(null);
    if (parsed !== item.purchaseCostEur) onPurchaseCost(parsed);
  };

  const commitConditionAdjustment = () => {
    const parsed = parseOptionalSignedPercentage(conditionAdjInput);
    if (parsed === 'invalid') {
      setFieldError('Condition adjustment must be from -90 to 100, for example -15.');
      return;
    }
    setFieldError(null);
    if (parsed !== (item.conditionAdjustmentPct ?? null)) onConditionAdjustment(parsed);
  };

  const commitOverride = () => {
    const parsed = parseOptionalSignedPercentage(overrideInput);
    if (parsed === 'invalid') {
      setFieldError('Card percentage must be from -90 to 100, for example -10.');
      return;
    }
    setFieldError(null);
    if (parsed !== (item.percentageOverride ?? null)) onOverride(parsed);
  };

  const condition = normalizeCartCondition(item.condition);

  return (
    <article className="panel p-4 sm:p-5" data-testid="cart-item" data-item-id={item.id} data-card-id={item.card.id}>
      <div className="flex gap-4">
        <div className="w-20 shrink-0 self-start sm:w-24">
          <CardImage imageBase={exactCardImageBase(item.card)} alt={item.card.name} size="high" eager />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
            <div className="min-w-0">
              <h3 className="truncate text-base font-bold tracking-tight text-white sm:text-lg" data-testid="cart-item-name">
                {item.card.name}
              </h3>
              <p className="mt-0.5 text-xs text-ink-300 sm:text-sm" data-testid="cart-item-identity">
                {item.card.setName} · {cardNumberLabel(item.card.localId, item.card.setOfficial, item.card.setTotal)} ·{' '}
                {languageLabel(item.card.language)}
              </p>
              <p className="mt-0.5 text-[11px] text-ink-400">{item.variantLabel}</p>
            </div>
            <div className="flex flex-col items-start gap-1.5 sm:items-end">
              {confidenceChip(item)}
              <span className="chip" data-testid="cart-item-condition-chip">{cartConditionLabel(condition)}</span>
            </div>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-ink-800/70 pt-3">
            <label className="sr-only" htmlFor={`cart-condition-${item.id}`}>Condition</label>
            <select
              id={`cart-condition-${item.id}`}
              className="field h-11 w-auto min-w-[9.5rem] text-xs"
              value={condition}
              onChange={(event) => onCondition(event.target.value as CartConditionCode)}
              data-testid="cart-condition-select"
            >
              {CART_CONDITIONS.map((option) => (
                <option key={option.code} value={option.code}>
                  {option.label} ({option.code})
                </option>
              ))}
            </select>

            <div className="flex h-11 items-center rounded-xl border border-ink-600 bg-ink-950/60" role="group" aria-label={`Quantity for ${item.card.name}`}>
              <button
                type="button"
                className="flex h-11 w-11 items-center justify-center rounded-l-xl text-ink-200 hover:bg-ink-700 disabled:text-ink-600"
                onClick={() => onQuantity(item.quantity - 1)}
                disabled={item.quantity <= 1}
                aria-label={`Decrease quantity of ${item.card.name}`}
                data-testid="cart-quantity-minus"
              >
                <Minus size={15} />
              </button>
              <span className="num min-w-[2rem] text-center text-base font-bold text-white" data-testid="cart-item-quantity">
                {item.quantity}
              </span>
              <button
                type="button"
                className="flex h-11 w-11 items-center justify-center rounded-r-xl text-ink-200 hover:bg-ink-700"
                onClick={() => onQuantity(item.quantity + 1)}
                disabled={item.quantity >= 99}
                aria-label={`Increase quantity of ${item.card.name}`}
                data-testid="cart-quantity-plus"
              >
                <Plus size={15} />
              </button>
            </div>

            <button
              type="button"
              className="btn-secondary min-h-[44px] px-3 text-xs"
              onClick={onToggleCorrect}
              data-testid="cart-correct"
            >
              {correcting ? <X size={14} /> : <Pencil size={14} />}
              {correcting ? 'Close' : 'Correct card'}
            </button>
            <button
              type="button"
              className="btn-ghost min-h-[44px] px-3 text-xs text-ink-400 hover:text-rose-200"
              onClick={onRemove}
              aria-label={`Remove ${item.card.name} from cart`}
              data-testid="cart-remove"
            >
              <Trash2 size={14} /> Remove
            </button>
          </div>

          {correcting && (
            <CartCorrectPanel item={item} onClose={onToggleCorrect} onCorrect={onCorrect} />
          )}

          <div className="mt-3 rounded-xl border border-ink-700/80 bg-ink-950/50 p-3" data-testid="cart-item-pricing">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-ink-400">Reference price per card</p>
                <p className="num mt-0.5 text-lg font-extrabold text-white" data-testid="cart-item-reference">
                  {item.price ? formatEur(item.price.amountEur) : 'No price available'}
                </p>
                <p
                  className={`mt-0.5 text-[10px] leading-relaxed ${
                    item.confidence === 'uncertain' ? 'text-amber-200' : 'text-ink-400'
                  }`}
                  data-testid="cart-item-price-source"
                >
                  {priceSourceLine(item)}
                  {item.price?.updatedAt ? ` · updated ${formatDateTime(item.price.updatedAt)}` : ''}
                </p>
                {item.price && (
                  <p className="mt-0.5 text-[10px] leading-relaxed text-ink-500">
                    {item.price.source}. The free guide does not separate language or condition.
                  </p>
                )}
              </div>
              <div className="text-right">
                <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-accent-200/80">Adjusted price / card</p>
                <p className="num mt-0.5 text-2xl font-extrabold tracking-tight text-white" data-testid="cart-item-final">
                  {line.finalUnitEur != null ? formatEur(line.finalUnitEur) : 'No price available'}
                </p>
                <p className="num mt-0.5 text-[11px] text-ink-300" data-testid="cart-item-difference">
                  {line.lineDifferenceEur != null
                    ? `Difference: ${signedEur(line.lineDifferenceEur)} for ${line.lineQuantity}`
                    : 'No price difference'}
                </p>
              </div>
            </div>

            {item.confidence === 'uncertain' && (
              <p className="mt-2 rounded-lg border border-amber-400/25 bg-amber-400/[0.07] px-2.5 py-2 text-[11px] leading-relaxed text-amber-100/90">
                This card is not verified. It has no price and is not counted in the totals. Use Correct card to choose the
                exact printing.
              </p>
            )}

            {item.confidence !== 'uncertain' && item.price && (
              <dl className="mt-3 grid gap-x-4 gap-y-1.5 border-t border-ink-800/80 pt-3 text-xs sm:grid-cols-2">
                <div className="flex justify-between gap-2">
                  <dt className="text-ink-400">Reference total ({line.lineQuantity} × {formatEur(line.referenceEur ?? 0)})</dt>
                  <dd className="num font-semibold text-ink-100" data-testid="cart-item-reference-total">{formatEur(line.lineReferenceEur ?? 0)}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-ink-400">
                    Your condition adjustment{line.conditionAdjustmentPct !== 0 ? ` (${formatAdjustmentPercent(line.conditionAdjustmentPct)})` : ''}
                  </dt>
                  <dd className="num font-semibold text-ink-100" data-testid="cart-item-condition-difference">
                    {line.conditionDifferenceEur != null
                      ? signedEur(line.conditionDifferenceEur * line.lineQuantity)
                      : '—'}
                  </dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-ink-400">
                    Percentage adjustment ({formatAdjustmentPercent(line.effectivePct)} · {line.usesOverride ? 'card override' : 'cart'})
                  </dt>
                  <dd className="num font-semibold text-ink-100" data-testid="cart-item-percentage-difference">
                    {line.percentageAdjustmentEur != null ? signedEur(line.percentageAdjustmentEur * line.lineQuantity) : '—'}
                  </dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-ink-400">Adjusted line total</dt>
                  <dd className="num font-bold text-white" data-testid="cart-item-line-total">{formatEur(line.lineFinalEur ?? 0)}</dd>
                </div>
              </dl>
            )}

            {!item.price && item.confidence !== 'uncertain' && (
              <p className="mt-2 text-[11px] leading-relaxed text-ink-500">
                No reliable Cardmarket Price Guide value is available for this exact printing. PokeScan does not guess a
                price. This card is not counted in the totals.
              </p>
            )}

            {item.price && line.conditionAdjustmentPct === 0 && (
              <p className="mt-2 text-[10px] leading-relaxed text-ink-500">
                No condition-specific guide price exists, so the reference price is unchanged by condition. Enter your
                own condition adjustment below if you want one.
              </p>
            )}

            <div className="mt-3 grid gap-2 border-t border-ink-800/80 pt-3 sm:grid-cols-3">
              <div>
                <label htmlFor={`cart-cond-adj-${item.id}`} className="label text-[10px]">
                  Your condition adjustment (%)
                </label>
                <input
                  id={`cart-cond-adj-${item.id}`}
                  className="field num h-11 text-sm"
                  inputMode="decimal"
                  placeholder="None"
                  value={conditionAdjInput}
                  onChange={(event) => setConditionAdjInput(event.target.value)}
                  onBlur={commitConditionAdjustment}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') event.currentTarget.blur();
                  }}
                  data-testid="cart-item-condition-adjustment"
                />
              </div>
              <div>
                <label htmlFor={`cart-override-${item.id}`} className="label text-[10px]">
                  Card percentage override (%)
                </label>
                <div className="flex gap-1.5">
                  <input
                    id={`cart-override-${item.id}`}
                    className="field num h-11 min-w-0 flex-1 text-sm"
                    inputMode="decimal"
                    placeholder={`Use cart ${formatAdjustmentPercent(globalPct)}`}
                    value={overrideInput}
                    onChange={(event) => setOverrideInput(event.target.value)}
                    onBlur={commitOverride}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') event.currentTarget.blur();
                    }}
                    data-testid="cart-item-override"
                  />
                  {item.percentageOverride != null && (
                    <button
                      type="button"
                      className="btn-secondary h-11 px-2 text-[10px]"
                      onClick={() => {
                        setOverrideInput('');
                        onOverride(null);
                      }}
                      data-testid="cart-item-override-clear"
                    >
                      Use cart
                    </button>
                  )}
                </div>
              </div>
              <div>
                <label htmlFor={`cart-cost-${item.id}`} className="label text-[10px]">
                  Purchase cost per card (€)
                </label>
                <input
                  id={`cart-cost-${item.id}`}
                  className="field num h-11 text-sm"
                  inputMode="decimal"
                  placeholder="What you paid"
                  value={costInput}
                  onChange={(event) => setCostInput(event.target.value)}
                  onBlur={commitCost}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') event.currentTarget.blur();
                  }}
                  data-testid="cart-item-cost"
                />
              </div>
            </div>

            {fieldError && <p className="mt-1.5 text-xs text-rose-300" role="alert">{fieldError}</p>}

            {line.linePurchaseCostEur != null && (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-ink-700 bg-ink-900/60 px-2.5 py-2 text-[11px]">
                <span className="text-ink-300">
                  Purchase cost: <span className="num font-semibold text-white">{formatEur(line.linePurchaseCostEur)}</span>
                </span>
                {line.lineProfitLossEur != null ? (
                  <span
                    className={line.lineProfitLossEur >= 0 ? 'text-accent-200' : 'text-rose-200'}
                    data-testid="cart-item-profit"
                  >
                    Value − cost: <span className="num font-bold">{signedEur(line.lineProfitLossEur)}</span>
                    {line.profitLossPct != null
                      ? ` · ${line.lineProfitLossEur >= 0 ? 'profit' : 'loss'} ${formatPercent(Math.abs(line.profitLossPct))} on cost`
                      : ''}
                  </span>
                ) : (
                  <span className="text-ink-500">No price available for value comparison</span>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </article>
  );
}

export default function CartPage() {
  const [items, setItems] = useState<CartItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [percentInput, setPercentInput] = useState('0');
  const [appliedPct, setAppliedPct] = useState(0);
  const [percentError, setPercentError] = useState<string | null>(null);
  const [fx, setFx] = useState<ExchangeRateResult | null>(null);
  const [fxLoading, setFxLoading] = useState(true);
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [correctingId, setCorrectingId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      // Load the saved Cart first. A slow exchange-rate service must never keep
      // the saved Cart hidden or block the page from recovering after refresh.
      const stored = await listCartItems();
      if (cancelled) return;
      const settings = loadCartSettings();
      setItems(stored);
      setPercentInput(String(settings.percentage));
      setAppliedPct(settings.percentage);
      setLoaded(true);
      void loadExchangeRate()
        .catch(
          (): ExchangeRateResult => ({
            rate: null,
            stale: false,
            error: 'The exchange-rate service could not be reached.',
          })
        )
        .then((rate) => {
          if (cancelled) return;
          setFx(rate);
          setFxLoading(false);
        });
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const persistItems = async (next: CartItem[]) => {
    setItems(next);
    setSaveState('saving');
    setError(null);
    try {
      await replaceCartItems(next);
      setSaveState('saved');
    } catch (saveError) {
      setSaveState('error');
      setError(saveError instanceof Error ? saveError.message : 'The Cart could not be saved in this browser.');
    }
  };

  const refreshRate = async () => {
    setFxLoading(true);
    try {
      setFx(
        await loadExchangeRate().catch(
          (): ExchangeRateResult => ({
            rate: null,
            stale: false,
            error: 'The exchange-rate service could not be reached.',
          })
        )
      );
    } finally {
      setFxLoading(false);
    }
  };

  const applyPreset = (value: number) => {
    setPercentInput(String(value));
    setAppliedPct(value);
    setPercentError(null);
    saveCartSettings({ percentage: value, updatedAt: new Date().toISOString() });
  };

  const applyCustomPercentage = () => {
    const parsed = parseSignedPercentage(percentInput);
    if (parsed == null) {
      setPercentError('Enter a percentage from -90 to 100, for example -15 or 5.');
      return;
    }
    setAppliedPct(parsed);
    setPercentError(null);
    saveCartSettings({ percentage: parsed, updatedAt: new Date().toISOString() });
  };

  const summary = useMemo(() => summarizeCart(items, appliedPct), [items, appliedPct]);
  const sek = useMemo(() => convertCartToSek(summary.adjustedTotalEur, fx), [summary.adjustedTotalEur, fx]);

  const handleCorrect = async (item: CartItem, candidate: IdentifiedCard) => {
    setError(null);
    setNotice(null);
    let enriched = candidate;
    if (!candidate.variants.some((variant) => variant.cardmarketGuide)) {
      try {
        enriched = await enrichCardWithCardmarket(candidate);
      } catch {
        // Correction works without a price. It will show "No price available".
      }
    }
    const updated = correctCartItemCard(item, enriched);
    await persistItems(items.map((current) => (current.id === item.id ? updated : current)));
    setCorrectingId(null);
    setNotice(
      `Corrected to ${updated.card.name} · ${updated.card.setName} · ${cardNumberLabel(
        updated.card.localId,
        updated.card.setOfficial,
        updated.card.setTotal
      )}. Image and price reference updated together.`
    );
  };

  const rateLine = () => {
    if (fxLoading) return 'Loading the EUR/SEK exchange rate…';
    if (!fx || !fx.rate || sek.rate == null) return sek.error ?? 'The SEK exchange rate is unavailable right now. EUR totals are still correct.';
    return `1 EUR = ${sek.rate.toFixed(4)} SEK · ${sek.source} · rate date ${sek.rateDate} · updated ${formatDateTime(sek.fetchedAt)}`;
  };

  return (
    <div className="mx-auto max-w-5xl px-4 py-6 sm:px-6 lg:py-8" data-testid="cart-page">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="eyebrow text-accent-300">Cart</p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-white sm:text-3xl">Your card cart</h1>
          <p className="mt-1.5 max-w-2xl text-sm text-ink-300">
            A separate buying plan. Adding, changing or removing cards here never changes your collection.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <a href="#/history" className="btn-secondary min-h-[44px] px-3 text-xs" data-testid="cart-open-collection">
            Open collection
          </a>
          <a href="#/scan" className="btn-primary min-h-[44px] px-3 text-xs" data-testid="cart-scan-more">
            Scan a card
          </a>
        </div>
      </div>

      {notice && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-accent-500/30 bg-accent-500/[0.08] px-3 py-2.5 text-xs text-accent-100" role="status" data-testid="cart-notice">
          <span className="flex items-center gap-2"><Check size={14} /> {notice}</span>
          <button type="button" className="btn-ghost px-2 py-1 text-accent-200" onClick={() => setNotice(null)}>Dismiss</button>
        </div>
      )}
      {error && (
        <div className="mb-4 rounded-xl border border-amber-400/30 bg-amber-400/10 px-3 py-2.5 text-xs text-amber-100" role="alert" data-testid="cart-error">
          {error}
        </div>
      )}

      <section className="panel p-4 sm:p-5" aria-label="Cart price summary" data-testid="cart-summary">
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-4">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-ink-400">Cart total after adjustments</p>
            <p className="num mt-1 text-4xl font-extrabold tracking-tight text-white sm:text-5xl" data-testid="cart-total-eur">
              {summary.adjustedTotalEur != null ? formatEur(summary.adjustedTotalEur) : 'No price available'}
            </p>
            <p className="num mt-1.5 text-lg font-bold text-ink-100" data-testid="cart-total-sek">
              {sek.amountSek != null
                ? `In SEK: ${formatSek(sek.amountSek)}`
                : fxLoading
                  ? 'SEK: loading rate…'
                  : sek.rate == null
                    ? 'SEK: unavailable'
                    : 'SEK: —'}
            </p>
            <p className="mt-1 max-w-xl text-[11px] leading-relaxed text-ink-400" data-testid="cart-rate-note">
              {rateLine()}
            </p>
            {fx?.stale && (
              <p className="mt-1.5 rounded-lg border border-amber-400/30 bg-amber-400/10 px-2.5 py-1.5 text-[11px] leading-relaxed text-amber-100" data-testid="cart-rate-warning">
                <AlertTriangle size={12} className="mr-1 inline" />
                The exchange-rate service could not be reached. The saved rate above is older than 12 hours. Treat the SEK
                total as an estimate until the rate refreshes.
              </p>
            )}
            {!fxLoading && (!fx || !fx.rate) && (
              <p className="mt-1.5 rounded-lg border border-amber-400/30 bg-amber-400/10 px-2.5 py-1.5 text-[11px] leading-relaxed text-amber-100" data-testid="cart-rate-unavailable">
                No exchange rate is available, so PokeScan does not show a SEK total. EUR totals remain correct.
              </p>
            )}
            <button
              type="button"
              className="btn-ghost mt-1 min-h-[36px] px-1 text-[11px] text-accent-200"
              onClick={() => void refreshRate()}
              disabled={fxLoading}
              data-testid="cart-rate-refresh"
            >
              {fxLoading ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
              Refresh exchange rate
            </button>
          </div>

          <div className="grid min-w-[190px] flex-1 grid-cols-2 gap-2 sm:max-w-xs" data-testid="cart-counts">
            <div className="rounded-xl border border-ink-700 bg-ink-950/50 px-3 py-2.5">
              <p className="num text-2xl font-extrabold text-white" data-testid="cart-card-count">{summary.cardCount}</p>
              <p className="text-[10px] text-ink-400">Cards (lines)</p>
            </div>
            <div className="rounded-xl border border-ink-700 bg-ink-950/50 px-3 py-2.5">
              <p className="num text-2xl font-extrabold text-white" data-testid="cart-total-quantity">{summary.totalQuantity}</p>
              <p className="text-[10px] text-ink-400">Total quantity</p>
            </div>
            <div className="rounded-xl border border-ink-700 bg-ink-950/50 px-3 py-2.5">
              <p className="num text-base font-bold text-white" data-testid="cart-original-total">
                {summary.originalTotalEur != null ? formatEur(summary.originalTotalEur) : '—'}
              </p>
              <p className="text-[10px] text-ink-400">Original total</p>
            </div>
            <div className="rounded-xl border border-ink-700 bg-ink-950/50 px-3 py-2.5">
              <p
                className={`num text-base font-bold ${
                  summary.differenceEur == null
                    ? 'text-ink-300'
                    : summary.differenceEur > 0
                      ? 'text-accent-200'
                      : summary.differenceEur < 0
                        ? 'text-rose-200'
                        : 'text-white'
                }`}
                data-testid="cart-difference"
              >
                {differenceText(summary.differenceEur, summary.differenceDirection)}
              </p>
              <p className="text-[10px] text-ink-400">Difference vs original</p>
            </div>
          </div>
        </div>

        <div className="mt-4 rounded-2xl border border-ink-700 bg-ink-950/45 p-3.5 sm:p-4" data-testid="cart-percentage-panel">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-ink-400">Percentage adjustment for whole cart</p>
            <p className="num text-lg font-extrabold text-white" data-testid="cart-applied-percentage">{formatAdjustmentPercent(appliedPct)}</p>
          </div>
          <div className="mt-2.5 flex flex-wrap gap-2" role="group" aria-label="Common cart percentage adjustments">
            {ADJUSTMENT_PRESETS.map((preset) => {
              const active = appliedPct === preset;
              return (
                <button
                  key={preset}
                  type="button"
                  aria-pressed={active}
                  className={`num min-h-[44px] min-w-[54px] rounded-xl border px-3 text-sm font-bold transition-colors ${
                    active ? 'border-accent-400 bg-accent-400 text-ink-950' : 'border-ink-600 bg-ink-900/60 text-ink-100 hover:border-ink-400'
                  }`}
                  onClick={() => applyPreset(preset)}
                  data-testid={`cart-adjust-${preset}`}
                >
                  {preset}%
                </button>
              );
            })}
            <div className="flex min-w-[170px] flex-1 items-end gap-2">
              <div className="min-w-0 flex-1">
                <label htmlFor="cart-custom-percent" className="label text-[10px]">Custom %</label>
                <input
                  id="cart-custom-percent"
                  className="field num h-11 text-sm"
                  inputMode="decimal"
                  value={percentInput}
                  onChange={(event) => setPercentInput(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') applyCustomPercentage();
                  }}
                  data-testid="cart-custom-percent"
                />
              </div>
              <button type="button" className="btn-secondary h-11 px-3 text-xs" onClick={applyCustomPercentage} data-testid="cart-apply-percent">
                Apply
              </button>
            </div>
          </div>
          <p className="mt-2 text-xs font-semibold text-ink-100" data-testid="cart-adjust-direction">
            {adjustmentDirection(appliedPct)}
          </p>
          <p className="mt-0.5 text-[11px] leading-relaxed text-ink-400">
            Negative lowers the price; positive raises it. Applies to every priced card unless that card has its own
            percentage override.
          </p>
          {percentError && <p className="mt-1.5 text-xs text-rose-300" role="alert">{percentError}</p>}
        </div>

        <div className="mt-4 rounded-2xl border border-ink-700 bg-ink-950/45 p-3.5 sm:p-4" data-testid="cart-cost-panel">
          <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-ink-400">Purchase cost and profit</p>
          <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div>
              <p className="num text-lg font-extrabold text-white" data-testid="cart-purchase-cost">
                {summary.purchaseCostTotalEur != null ? formatEur(summary.purchaseCostTotalEur) : '—'}
              </p>
              <p className="text-[10px] text-ink-400">Total purchase cost</p>
            </div>
            <div>
              <p className="num text-lg font-extrabold text-white" data-testid="cart-estimated-value">
                {summary.estimatedValueEur != null ? formatEur(summary.estimatedValueEur) : '—'}
              </p>
              <p className="text-[10px] text-ink-400">Estimated value (adjusted)</p>
            </div>
            <div>
              <p
                className={`num text-lg font-extrabold ${
                  summary.valueMinusCostEur == null ? 'text-ink-300' : summary.valueMinusCostEur >= 0 ? 'text-accent-200' : 'text-rose-200'
                }`}
                data-testid="cart-value-minus-cost"
              >
                {summary.valueMinusCostEur != null ? signedEur(summary.valueMinusCostEur) : '—'}
              </p>
              <p className="text-[10px] text-ink-400">Value − purchase cost</p>
            </div>
            <div>
              <p
                className={`num text-lg font-extrabold ${
                  summary.profitLossPct == null ? 'text-ink-300' : summary.profitLossPct >= 0 ? 'text-accent-200' : 'text-rose-200'
                }`}
                data-testid="cart-profit-loss"
              >
                {summary.profitLossPct != null
                  ? `${summary.profitLossPct >= 0 ? 'Profit' : 'Loss'} ${formatPercent(Math.abs(summary.profitLossPct))}`
                  : '—'}
              </p>
              <p className="text-[10px] text-ink-400">Profit / loss on cost</p>
            </div>
          </div>
          <p className="mt-2 text-[11px] leading-relaxed text-ink-400">
            {summary.purchaseCostTotalEur == null
              ? 'Enter what you paid on each card to see total cost, profit or loss. Percentage adjustment is not profit margin.'
              : summary.profitLossPct == null && summary.purchaseCostTotalEur === 0
                ? 'Purchase cost is €0.00, so a profit or loss percentage cannot be calculated.'
                : 'Profit / loss compares adjusted value with your entered purchase cost. It is separate from the percentage adjustment.'}
          </p>
          {summary.purchaseCostTotalEur != null && (summary.missingCostItems > 0 || summary.unpricedCards > 0) && (
            <p className="mt-1 text-[11px] leading-relaxed text-amber-200/85" data-testid="cart-cost-coverage">
              {summary.missingCostItems > 0
                ? `${summary.missingCostItems} card${summary.missingCostItems === 1 ? ' has' : 's have'} no purchase cost entered. `
                : ''}
              {summary.unpricedCards > 0
                ? `${summary.unpricedCards} card${summary.unpricedCards === 1 ? ' has' : 's have'} no price and is not in the estimated value.`
                : ''}
            </p>
          )}
        </div>

        <p className="mt-3 text-[11px] leading-relaxed text-ink-500" data-testid="cart-price-transparency">
          Prices are Cardmarket Price Guide values, not Lowest Listing. Live Cardmarket listings are not connected.
          Uncertain cards have no price and are not counted. Total excludes {summary.unpricedCards} unpriced{' '}
          {summary.unpricedCards === 1 ? 'card' : 'cards'}.
        </p>
      </section>

      <div className="mt-6 mb-3 flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="eyebrow">Cart items</p>
          <h2 className="mt-0.5 text-lg font-bold tracking-tight text-white">
            {summary.cardCount === 0 ? 'No cards yet' : `${summary.cardCount} card${summary.cardCount === 1 ? '' : 's'} · ${summary.totalQuantity} in total`}
          </h2>
        </div>
        <p className="text-[11px] text-ink-500" aria-live="polite" data-testid="cart-save-state">
          {saveState === 'saving' && <><Loader2 size={11} className="mr-1 inline animate-spin" /> Saving to this browser…</>}
          {saveState === 'saved' && <><Check size={11} className="mr-1 inline text-accent-400" /> Saved in this browser</>}
          {saveState === 'error' && 'Could not save. Your latest change may be lost on refresh.'}
          {saveState === 'idle' && loaded && 'Cart saved locally in this browser'}
        </p>
      </div>

      {!loaded ? (
        <div className="panel flex items-center justify-center gap-2 p-10 text-sm text-ink-300">
          <Loader2 size={17} className="animate-spin text-accent-400" /> Loading your Cart…
        </div>
      ) : items.length === 0 ? (
        <div className="panel flex flex-col items-center px-6 py-10 text-center" data-testid="cart-empty">
          <span className="flex h-14 w-14 items-center justify-center rounded-2xl border border-ink-600 bg-ink-800 text-accent-300">
            <ShoppingCart size={24} />
          </span>
          <h3 className="mt-4 text-base font-semibold text-white">Your cart is empty</h3>
          <p className="mt-2 max-w-md text-sm leading-relaxed text-ink-400">
            Scan a card in Photo Scan, or open your collection and press Add to cart on any card. Nothing is added to the
            Cart until you confirm it.
          </p>
          <div className="mt-5 flex flex-wrap justify-center gap-2">
            <a href="#/scan" className="btn-primary min-h-[44px] px-4 text-sm">Scan a card <ArrowRight size={15} /></a>
            <a href="#/history" className="btn-secondary min-h-[44px] px-4 text-sm">Open collection</a>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {items.map((item) => (
            <CartItemCard
              key={item.id}
              item={item}
              globalPct={appliedPct}
              correcting={correctingId === item.id}
              onToggleCorrect={() => setCorrectingId((current) => (current === item.id ? null : item.id))}
              onCorrect={(candidate) => handleCorrect(item, candidate)}
              onQuantity={(quantity) => void persistItems(setCartItemQuantity(items, item.id, quantity))}
              onCondition={(condition) => void persistItems(setCartItemCondition(items, item.id, condition))}
              onConditionAdjustment={(pct) => void persistItems(setCartItemConditionAdjustment(items, item.id, pct))}
              onOverride={(pct) => void persistItems(setCartItemPercentageOverride(items, item.id, pct))}
              onPurchaseCost={(cost) => void persistItems(setCartItemPurchaseCost(items, item.id, cost))}
              onRemove={() => {
                setCorrectingId(null);
                setNotice(`${item.card.name} removed from the Cart. Your collection is unchanged.`);
                void persistItems(removeCartItem(items, item.id));
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function differenceText(value: number | null, direction: 'increase' | 'decrease' | 'none' | 'unavailable'): string {
  if (value == null) return '—';
  if (direction === 'increase') return `+${formatEur(value)} (increase)`;
  if (direction === 'decrease') return `${formatEur(value)} (decrease)`;
  return formatEur(0);
}
