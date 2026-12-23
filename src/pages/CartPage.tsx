import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  Loader2,
  Minus,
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
  PURCHASE_PERCENTAGE_PRESETS,
  calculateCartLine,
  convertCartToSek,
  correctCartItemCard,
  formatPurchasePercentage,
  listCartItems,
  loadCartSettings,
  normalizeCartCondition,
  parseOptionalConditionValue,
  parseOptionalPurchasePercentage,
  parsePurchaseCostInput,
  parsePurchasePercentage,
  purchasePercentageDescription,
  removeCartItem,
  replaceCartItems,
  saveCartSettings,
  setCartItemCondition,
  setCartItemConditionValue,
  setCartItemPercentageOverride,
  setCartItemPurchaseCost,
  setCartItemQuantity,
  setCartItemRarity,
  setCartItemVariant,
  summarizeCart,
  type CartConditionCode,
  type CartItem,
} from '@/lib/cart';
import { exactCardImageBase } from '@/lib/cardImage';
import { LANGUAGES, languageLabel } from '@/data/languages';
import { cardNumberLabel, formatDateTime, formatEur, formatPercent, formatSek } from '@/lib/format';
import { enrichCardWithCardmarket } from '@/lib/cardmarketEnrich';
import { searchCatalogueManual } from '@/lib/identify';
import { listCollection, putCollectionEntry } from '@/lib/collection';
import {
  finishDisplayLabel,
  finishOptionsForCard,
  rarityOptionsForCard,
} from '@/lib/cardAttributes';
import { listRecentScans, putRecentScan } from '@/lib/recentScans';
import { isPriceStale } from '@/lib/pricing';
import CardImage from '@/components/CardImage';

const SEARCH_LANGUAGES = LANGUAGES.filter((language) => language.tcgdex != null);

type SaveState = 'idle' | 'saving' | 'saved' | 'error';

function collectionPriceFromCartPrice(price: CartItem['price']) {
  if (!price) return null;
  return {
    kind: price.kind,
    amountEur: price.amountEur,
    label: price.label,
    source: price.source,
    updatedAt: price.updatedAt,
    caveat: `${price.caveat}${price.finishNote ? ` ${price.finishNote}` : ''}`.trim(),
  };
}

function signedEur(value: number | null): string {
  if (value == null) return '—';
  if (value > 0) return `+${formatEur(value)}`;
  return formatEur(value);
}

function confidenceChip(item: CartItem) {
  if (item.confidence === 'uncertain') {
    return (
      <span className="chip border-amber-400/45 bg-amber-400/10 text-amber-200" data-testid="cart-item-confidence">
        <AlertTriangle size={12} /> Uncertain · not in totals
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
      <CheckCircle2 size={12} /> Verified
    </span>
  );
}

function priceSourceLine(item: CartItem): string {
  if (item.confidence === 'uncertain') return 'No price for an uncertain card';
  if (!item.price) return 'No price available';
  const date = item.price.updatedAt ? ` · source date ${formatDateTime(item.price.updatedAt)}` : ' · source date not stored';
  return (item.price.kind === 'manual'
    ? 'Manual verified listing · entered by you, not checked live'
    : 'Cardmarket Price Guide · not Lowest Listing') + date;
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
            Choose the exact card. Its image, name, set, number, language, printing and price reference change together.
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

function CartItemRow({
  item,
  cartPct,
  correcting,
  onToggleCorrect,
  onCorrect,
  onQuantity,
  onCondition,
  onVariantChange,
  onRarityChange,
  onConditionValue,
  onOverride,
  onPurchaseCost,
  onRemove,
}: {
  item: CartItem;
  cartPct: number;
  correcting: boolean;
  onToggleCorrect: () => void;
  onCorrect: (candidate: IdentifiedCard) => Promise<void>;
  onQuantity: (quantity: number) => void;
  onCondition: (condition: CartConditionCode) => void;
  onVariantChange: (variantId: string) => void;
  onRarityChange: (rarityLabel: string | null) => void;
  onConditionValue: (pct: number | null) => void;
  onOverride: (pct: number | null) => void;
  onPurchaseCost: (cost: number | null) => void;
  onRemove: () => void;
}) {
  const line = calculateCartLine(item, cartPct);
  const [costInput, setCostInput] = useState(item.purchaseCostEur != null ? String(item.purchaseCostEur) : '');
  const [conditionValueInput, setConditionValueInput] = useState(
    item.conditionValuePct != null ? String(item.conditionValuePct) : ''
  );
  const [overrideInput, setOverrideInput] = useState(item.percentageOverride != null ? String(item.percentageOverride) : '');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);

  useEffect(() => {
    setCostInput(item.purchaseCostEur != null ? String(item.purchaseCostEur) : '');
    setConditionValueInput(item.conditionValuePct != null ? String(item.conditionValuePct) : '');
    setOverrideInput(item.percentageOverride != null ? String(item.percentageOverride) : '');
    setFieldError(null);
  }, [item.id, item.updatedAt, item.purchaseCostEur, item.conditionValuePct, item.percentageOverride]);

  const commitCost = () => {
    const parsed = parsePurchaseCostInput(costInput);
    if (parsed === 'invalid') {
      setFieldError('Purchase cost must be €0 or more, for example 12.50.');
      return;
    }
    setFieldError(null);
    if (parsed !== item.purchaseCostEur) onPurchaseCost(parsed);
  };

  const commitConditionValue = () => {
    const parsed = parseOptionalConditionValue(conditionValueInput);
    if (parsed === 'invalid') {
      setFieldError('Condition value must be a positive percentage from 1 to 100. Leave it empty for 100%.');
      return;
    }
    setFieldError(null);
    if (parsed !== (item.conditionValuePct ?? null)) onConditionValue(parsed);
  };

  const commitOverride = () => {
    const parsed = parseOptionalPurchasePercentage(overrideInput);
    if (parsed === 'invalid') {
      setFieldError(`Card percentage must be from 1 to 100, for example ${formatPurchasePercentage(cartPct)}.`);
      return;
    }
    setFieldError(null);
    if (parsed !== (item.percentageOverride ?? null)) onOverride(parsed);
  };

  const condition = normalizeCartCondition(item.condition);
  const finishOptions = finishOptionsForCard(item.card);
  if (!finishOptions.some((option) => option.value === item.variantId)) {
    finishOptions.splice(1, 0, {
      value: item.variantId,
      label: finishDisplayLabel(item.variantLabel),
      finish: null,
      exact: false,
    });
  }
  const rarityOptions = rarityOptionsForCard(item.card);
  const rarityValue = item.rarityLabel ?? 'Not selected';
  if (!rarityOptions.includes(rarityValue)) rarityOptions.splice(1, 0, rarityValue);
  const finishPriceNote =
    item.confidence !== 'uncertain' && !item.price && item.variantId
      ? 'No verified Cardmarket Price Guide value was found for this finish.'
      : item.price && item.price.finishMatched === false
        ? item.price.finishNote ||
          'This available reference may not represent the selected finish.'
        : null;

  return (
    <article className="panel p-3.5 sm:p-4" data-testid="cart-item" data-item-id={item.id} data-card-id={item.card.id}>
      <div className="flex gap-3 sm:gap-4">
        <div className="w-[72px] shrink-0 self-start sm:w-20">
          <CardImage imageBase={exactCardImageBase(item.card)} alt={item.card.name} size="high" eager />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
            <div className="min-w-0 flex-1">
              <h3 className="truncate text-base font-bold leading-tight tracking-tight text-white" data-testid="cart-item-name">
                {item.card.name}
              </h3>
              <p className="mt-0.5 text-xs text-ink-300" data-testid="cart-item-identity">
                {item.card.setName} · {cardNumberLabel(item.card.localId, item.card.setOfficial, item.card.setTotal)} ·{' '}
                {languageLabel(item.card.language)}
              </p>
            </div>
            <button
              type="button"
              className="btn-ghost min-h-[40px] min-w-[40px] px-2 text-ink-400 hover:text-rose-200"
              onClick={onRemove}
              data-testid="cart-item-remove"
              aria-label={`Remove ${item.card.name} from Cart`}
            >
              <Trash2 size={16} />
            </button>
          </div>

          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            {confidenceChip(item)}
            <span className="chip text-[10px]" data-testid="cart-item-finish-label">{finishDisplayLabel(item.variantLabel)}</span>
            <span className="chip text-[10px]" data-testid="cart-item-rarity-label">{item.rarityLabel ?? 'Rarity not selected'}</span>
          </div>

          <div className="mt-3 grid grid-cols-2 gap-3 border-t border-ink-800/70 pt-3">
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-ink-400">Market price / card</p>
              <p className="num mt-0.5 text-sm font-bold text-ink-100" data-testid="cart-item-market-price">
                {line.marketUnitEur != null ? formatEur(line.marketUnitEur) : 'No price available'}
              </p>
              <p className="mt-0.5 text-[10px] leading-snug text-ink-500">{priceSourceLine(item)}</p>
            </div>
            <div className="text-right">
              <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-accent-300">Purchase price / card</p>
              <p className="num mt-0.5 text-lg font-extrabold text-white" data-testid="cart-item-purchase-price">
                {line.finalUnitEur != null ? formatEur(line.finalUnitEur) : 'No price available'}
              </p>
              <p className="mt-0.5 text-[10px] text-ink-400">
                at {formatPurchasePercentage(line.purchasePercentage)}
                {line.usesOverride ? ' (card override)' : ''}
              </p>
            </div>
          </div>

          {finishPriceNote && (
            <p
              className="mt-2 rounded-lg border border-amber-400/35 bg-amber-400/10 px-2.5 py-1.5 text-[11px] leading-relaxed text-amber-100"
              data-testid="cart-finish-price-caveat"
            >
              {finishPriceNote}
            </p>
          )}

          {item.price && isPriceStale(item.price.updatedAt) && (
            <p
              className="mt-2 rounded-lg border border-rose-400/35 bg-rose-400/10 px-2.5 py-1.5 text-[11px] leading-relaxed text-rose-100"
              data-testid="cart-price-stale"
            >
              This saved price is older than 72 hours. Treat it as stale and refresh prices before buying.
            </p>
          )}

          {line.conditionValuePct !== 100 && line.marketUnitEur != null && line.conditionValueEur != null && (
            <p
              className="mt-2 rounded-lg border border-sky-400/30 bg-sky-400/10 px-2.5 py-1.5 text-[11px] leading-relaxed text-sky-100"
              data-testid="cart-condition-estimate"
            >
              Manual condition estimate: {formatPurchasePercentage(line.conditionValuePct)} of the{' '}
              {formatEur(line.marketUnitEur)} market reference = {formatEur(line.conditionValueEur)} per card. This is
              your own estimate, not an official condition-specific market price.
            </p>
          )}

          <div className="mt-3 flex flex-wrap items-end gap-x-3 gap-y-2">
            <div>
              <label htmlFor={`cart-finish-${item.id}`} className="mb-1 block text-[10px] font-semibold uppercase tracking-[0.12em] text-ink-400">
                Finish / Variant
              </label>
              <select
                id={`cart-finish-${item.id}`}
                className="field h-11 w-auto max-w-[13rem] text-xs"
                value={item.variantId}
                onChange={(event) => onVariantChange(event.target.value)}
                data-testid="cart-finish-select"
              >
                {finishOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor={`cart-rarity-${item.id}`} className="mb-1 block text-[10px] font-semibold uppercase tracking-[0.12em] text-ink-400">
                Rarity
              </label>
              <select
                id={`cart-rarity-${item.id}`}
                className="field h-11 w-auto max-w-[13rem] text-xs"
                value={rarityValue}
                onChange={(event) => onRarityChange(event.target.value === 'Not selected' ? null : event.target.value)}
                data-testid="cart-rarity-select"
              >
                {rarityOptions.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor={`cart-condition-${item.id}`} className="mb-1 block text-[10px] font-semibold uppercase tracking-[0.12em] text-ink-400">
                Condition
              </label>
              <select
                id={`cart-condition-${item.id}`}
                className="field h-11 w-auto min-w-[8.5rem] text-xs"
                value={condition}
                onChange={(event) => onCondition(event.target.value as CartConditionCode)}
                data-testid="cart-condition-select"
              >
                {CART_CONDITIONS.map((entry) => (
                  <option key={entry.code} value={entry.code}>
                    {entry.code} · {entry.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <span className="mb-1 block text-[10px] font-semibold uppercase tracking-[0.12em] text-ink-400">Quantity</span>
              <div className="flex items-center gap-1" data-testid="cart-item-qty">
                <button
                  type="button"
                  className="btn-secondary h-11 min-w-[44px] px-2"
                  onClick={() => onQuantity(item.quantity - 1)}
                  disabled={item.quantity <= 1}
                  aria-label="Decrease quantity"
                  data-testid="cart-qty-decrease"
                >
                  <Minus size={15} />
                </button>
                <span className="num w-9 text-center text-base font-extrabold text-white" data-testid="cart-item-quantity">
                  {item.quantity}
                </span>
                <button
                  type="button"
                  className="btn-secondary h-11 min-w-[44px] px-2"
                  onClick={() => onQuantity(item.quantity + 1)}
                  disabled={item.quantity >= 99}
                  aria-label="Increase quantity"
                  data-testid="cart-qty-increase"
                >
                  <Plus size={15} />
                </button>
              </div>
            </div>
            <div className="ml-auto">
              <button
                type="button"
                className="btn-ghost min-h-[44px] px-2.5 text-xs text-accent-200"
                onClick={onToggleCorrect}
                data-testid="cart-correct-open"
              >
                <Search size={14} /> Correct card
              </button>
            </div>
          </div>

          {correcting && <CartCorrectPanel item={item} onClose={onToggleCorrect} onCorrect={onCorrect} />}

          <details
            className="mt-3 border-t border-ink-800/70 pt-2"
            open={advancedOpen}
            onToggle={(event) => setAdvancedOpen(event.currentTarget.open)}
            data-testid="cart-item-advanced"
          >
            <summary className="flex min-h-[44px] cursor-pointer list-none items-center gap-1.5 text-xs font-semibold text-ink-300">
              <ChevronDown size={14} className={`transition-transform ${advancedOpen ? 'rotate-180' : ''}`} />
              Advanced · purchase cost, card percentage, condition value
            </summary>
            <div className="mt-2 grid gap-3 sm:grid-cols-3">
              <div>
                <label htmlFor={`cart-cost-${item.id}`} className="label text-[10px]">
                  Purchase cost per card (€)
                </label>
                <div className="flex gap-1.5">
                  <input
                    id={`cart-cost-${item.id}`}
                    className="field num h-11 min-w-0 flex-1 text-sm"
                    inputMode="decimal"
                    placeholder="Not entered"
                    value={costInput}
                    onChange={(event) => setCostInput(event.target.value)}
                    onBlur={commitCost}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        commitCost();
                        event.currentTarget.blur();
                      }
                    }}
                    data-testid="cart-item-cost"
                  />
                  <button type="button" className="btn-secondary h-11 px-2.5 text-xs" onClick={commitCost}>
                    Set
                  </button>
                </div>
              </div>
              <div>
                <label htmlFor={`cart-override-${item.id}`} className="label text-[10px]">
                  Card purchase % (optional)
                </label>
                <div className="flex gap-1.5">
                  <input
                    id={`cart-override-${item.id}`}
                    className="field num h-11 min-w-0 flex-1 text-sm"
                    inputMode="decimal"
                    placeholder={`Use ${formatPurchasePercentage(cartPct)}`}
                    value={overrideInput}
                    onChange={(event) => setOverrideInput(event.target.value)}
                    onBlur={commitOverride}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        commitOverride();
                        event.currentTarget.blur();
                      }
                    }}
                    data-testid="cart-item-override"
                  />
                  <button type="button" className="btn-secondary h-11 px-2.5 text-xs" onClick={commitOverride}>
                    Set
                  </button>
                </div>
                {item.percentageOverride != null && (
                  <button
                    type="button"
                    className="mt-1 text-[11px] text-accent-200 underline-offset-2 hover:underline"
                    onClick={() => {
                      setOverrideInput('');
                      onOverride(null);
                    }}
                    data-testid="cart-item-override-clear"
                  >
                    Use cart {formatPurchasePercentage(cartPct)}
                  </button>
                )}
              </div>
              <div>
                <label htmlFor={`cart-condval-${item.id}`} className="label text-[10px]">
                  Condition estimate % (optional)
                </label>
                <div className="flex gap-1.5">
                  <input
                    id={`cart-condval-${item.id}`}
                    className="field num h-11 min-w-0 flex-1 text-sm"
                    inputMode="decimal"
                    placeholder="100"
                    value={conditionValueInput}
                    onChange={(event) => setConditionValueInput(event.target.value)}
                    onBlur={commitConditionValue}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        commitConditionValue();
                        event.currentTarget.blur();
                      }
                    }}
                    data-testid="cart-item-condition-value"
                  />
                  <button type="button" className="btn-secondary h-11 px-2.5 text-xs" onClick={commitConditionValue}>
                    Set
                  </button>
                </div>
              </div>
            </div>
            <p className="mt-2 text-[11px] leading-relaxed text-ink-500">
              Cardmarket Price Guide has no reliable condition split. Changing condition does not change the price by
              itself. Enter a condition estimate from 1 to 100 to set your own positive share of the market reference
              (default 100%). PokeScan labels that value as your estimate, not an official market price.
            </p>
            {fieldError && <p className="mt-1.5 text-xs text-rose-300" role="alert">{fieldError}</p>}
            {item.purchaseCostEur != null && (
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-ink-700 bg-ink-900/60 px-2.5 py-2 text-[11px]">
                <span className="text-ink-300">
                  Purchase cost: <span className="num font-semibold text-white">{formatEur(item.purchaseCostEur)}</span> / card
                </span>
                {line.lineProfitLossEur != null ? (
                  <span className={line.lineProfitLossEur >= 0 ? 'text-accent-200' : 'text-rose-200'} data-testid="cart-item-profit">
                    Value − cost:{' '}
                    <span className="num font-bold">
                      {signedEur(line.lineProfitLossEur)} ({line.profitLossPct != null ? formatPercent(Math.abs(line.profitLossPct)) : '—'}{' '}
                      {line.lineProfitLossEur >= 0 ? 'profit' : 'loss'} on cost)
                    </span>
                  </span>
                ) : (
                  <span className="text-ink-500">No price available for value comparison</span>
                )}
              </div>
            )}
          </details>
        </div>
      </div>
    </article>
  );
}

export default function CartPage() {
  const [items, setItems] = useState<CartItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [percentInput, setPercentInput] = useState('100');
  const [purchasePct, setPurchasePct] = useState(100);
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
      setPercentInput(formatPurchasePercentage(settings.purchasePercentage).replace('%', ''));
      setPurchasePct(settings.purchasePercentage);
      setLoaded(true);
      // Opening a recent Added-to-Cart scan lands directly on that Cart row
      // with the card correction panel open.
      try {
        const targetId = sessionStorage.getItem('pokescan:cart:correct');
        if (targetId) {
          sessionStorage.removeItem('pokescan:cart:correct');
          if (stored.some((item) => item.id === targetId)) {
            setCorrectingId(targetId);
            window.setTimeout(() => {
              document
                .querySelector(`[data-item-id="${targetId}"]`)
                ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }, 120);
          }
        }
      } catch {
        // Private browsing can block sessionStorage; Cart still opens normally.
      }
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

  const applyPercentage = (value: number) => {
    setPercentInput(formatPurchasePercentage(value).replace('%', ''));
    setPurchasePct(value);
    setPercentError(null);
    saveCartSettings({ version: 2, purchasePercentage: value, updatedAt: new Date().toISOString() });
  };

  const applyCustomPercentage = () => {
    const parsed = parsePurchasePercentage(percentInput);
    if (parsed == null) {
      setPercentError('Enter a purchase percentage from 1 to 100, for example 75.');
      return;
    }
    applyPercentage(parsed);
  };

  const summary = useMemo(() => summarizeCart(items, purchasePct), [items, purchasePct]);
  const sek = useMemo(() => convertCartToSek(summary.totalToPayEur, fx), [summary.totalToPayEur, fx]);
  const marketSek = useMemo(() => convertCartToSek(summary.marketValueEur, fx), [summary.marketValueEur, fx]);
  const emptyCart = loaded && items.length === 0;
  const totalDisplay =
    emptyCart ? formatEur(0) : summary.totalToPayEur != null ? formatEur(summary.totalToPayEur) : 'No price available';
  const marketDisplay =
    emptyCart ? formatEur(0) : summary.marketValueEur != null ? formatEur(summary.marketValueEur) : 'No price available';
  const hasOverride = items.some((item) => item.percentageOverride != null);
  const hasConditionValue = items.some((item) => item.conditionValuePct != null);
  const sekDisplay = (() => {
    if (emptyCart) return 'SEK 0.00 kr';
    if (fxLoading) return 'Loading rate…';
    if (!fx || !fx.rate || sek.rate == null) return 'Unavailable · see note';
    if (sek.stale) return 'Rate is stale · see note';
    if (summary.totalToPayEur == null) return 'No price available';
    return sek.amountSek != null ? `${formatSek(sek.amountSek)}` : 'Unavailable · see note';
  })();
  const marketSekDisplay = (() => {
    if (emptyCart) return 'SEK 0.00 kr';
    if (fxLoading) return 'Loading rate…';
    if (!fx || !fx.rate || marketSek.rate == null) return 'Unavailable · see note';
    if (marketSek.stale) return 'Rate is stale · see note';
    if (summary.marketValueEur == null) return 'No price available';
    return marketSek.amountSek != null ? `${formatSek(marketSek.amountSek)}` : 'Unavailable · see note';
  })();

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
    const oldKey = item.card.key;
    const updated = correctCartItemCard(item, enriched);
    await persistItems(items.map((current) => (current.id === item.id ? updated : current)));
    // Keep History consistent with a correction made in the Cart.
    try {
      const entries = await listCollection();
      const matches = entries.filter(
        (entry) =>
          entry.id === item.sourceId ||
          (item.sourceId != null && entry.photoJobId === item.sourceId && entry.card.key === oldKey)
      );
      for (const entry of matches) {
        await putCollectionEntry({
          ...entry,
          card: enriched,
          confidence: 'confirmed',
          variantId: updated.variantId,
          variantLabel: updated.variantLabel,
          rarityLabel: updated.rarityLabel,
          language: enriched.language,
          price: collectionPriceFromCartPrice(updated.price),
          note: 'Corrected by you in Cart.',
        });
      }
    } catch {
      // The Cart correction is saved. History sync can fail without hiding it.
    }
    setCorrectingId(null);
    setNotice(
      `Corrected to ${updated.card.name} · ${updated.card.setName} · ${cardNumberLabel(
        updated.card.localId,
        updated.card.setOfficial,
        updated.card.setTotal
      )}. Image and price reference updated together.`
    );
  };

  // Finish/rarity changes in Cart are saved with the Card, History collection
  // and matching Recent Scans entry so all views agree after refresh.
  const handleAttributeChange = async (
    item: CartItem,
    change: { variantId?: string; rarityLabel?: string | null }
  ) => {
    const nextItems =
      change.variantId !== undefined
        ? setCartItemVariant(items, item.id, change.variantId)
        : setCartItemRarity(items, item.id, change.rarityLabel ?? null);
    const updated = nextItems.find((current) => current.id === item.id);
    await persistItems(nextItems);
    if (!updated) return;
    try {
      const entries = await listCollection();
      const matches = entries.filter(
        (entry) =>
          entry.id === item.sourceId ||
          (item.sourceId != null && entry.photoJobId === item.sourceId && entry.card.key === item.card.key) ||
          (entry.card.key === item.card.key &&
            entry.language === item.card.language &&
            normalizeCartCondition(entry.condition) === normalizeCartCondition(item.condition) &&
            entry.confidence !== 'uncertain')
      );
      for (const entry of matches) {
        await putCollectionEntry({
          ...entry,
          variantId: updated.variantId,
          variantLabel: updated.variantLabel,
          rarityLabel: updated.rarityLabel,
          price: collectionPriceFromCartPrice(updated.price),
          note: 'Finish or rarity updated by you in Cart.',
        });
      }
    } catch {
      // The Cart change is saved even if History sync fails.
    }
    try {
      const recents = await listRecentScans();
      for (const record of recents) {
        if (
          record.status === 'added' &&
          (record.cartItemId === updated.id ||
            (item.sourceId != null && record.jobId === item.sourceId && record.card?.key === item.card.key))
        ) {
          await putRecentScan({
            ...record,
            variantId: updated.variantId,
            variantLabel: updated.variantLabel,
            rarityLabel: updated.rarityLabel,
            updatedAt: new Date().toISOString(),
          });
        }
      }
    } catch {
      // Recent Scans is a convenience view; the Cart change is already saved.
    }
  };

  const rateLine = () => {
    if (fxLoading) return 'Loading the EUR/SEK exchange rate…';
    if (!fx || !fx.rate || sek.rate == null) {
      return sek.error ?? 'The SEK exchange rate is unavailable right now. EUR totals are still correct.';
    }
    return `1 EUR = ${sek.rate.toFixed(4)} SEK · ${sek.source} · rate date ${sek.rateDate} · updated ${formatDateTime(sek.fetchedAt)}`;
  };

  return (
    <div className="mx-auto max-w-4xl px-4 py-5 sm:px-6 lg:py-8" data-testid="cart-page">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="eyebrow text-accent-300">Cart</p>
          <h1 className="mt-0.5 text-2xl font-extrabold tracking-tight text-white">Cart</h1>
        </div>
        <div className="flex items-center gap-2">
          <a href="#/history" className="btn-secondary min-h-[44px] px-3 text-xs" data-testid="cart-open-collection">
            History
          </a>
          <a href="#/scan" className="btn-primary min-h-[44px] px-3 text-xs" data-testid="cart-scan-more">
            Scan cards
          </a>
        </div>
      </div>

      {notice && (
        <div
          className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-accent-500/30 bg-accent-500/[0.08] px-3 py-2.5 text-xs text-accent-100"
          role="status"
          data-testid="cart-notice"
        >
          <span className="flex items-center gap-2">
            <Check size={14} /> {notice}
          </span>
          <button type="button" className="btn-ghost px-2 py-1 text-accent-200" onClick={() => setNotice(null)}>
            Dismiss
          </button>
        </div>
      )}
      {error && (
        <div className="mb-3 rounded-xl border border-amber-400/30 bg-amber-400/10 px-3 py-2.5 text-xs text-amber-100" role="alert" data-testid="cart-error">
          {error}
        </div>
      )}

      <section className="panel p-4 sm:p-5" aria-label="Cart total" data-testid="cart-summary">
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-accent-300">Total to pay</p>
            <p className="num mt-0.5 text-[2.7rem] font-black leading-none tracking-tight text-white sm:text-6xl" data-testid="cart-total-eur">
              {totalDisplay}
            </p>
            <div className="mt-2.5">
              <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-ink-400">Total to pay in SEK</p>
              <p className="num mt-0.5 text-xl font-extrabold text-ink-50" data-testid="cart-total-sek">
                {sekDisplay}
              </p>
              <p className="mt-1 max-w-xl text-[11px] leading-relaxed text-ink-400" data-testid="cart-rate-note">
                {rateLine()}
              </p>
              <button
                type="button"
                className="btn-ghost mt-0.5 min-h-[36px] px-1 text-[11px] text-accent-200"
                onClick={() => void refreshRate()}
                disabled={fxLoading}
                data-testid="cart-rate-refresh"
              >
                {fxLoading ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
                Refresh exchange rate
              </button>
            </div>
            {fx?.stale && (
              <p
                className="mt-1 rounded-lg border border-amber-400/30 bg-amber-400/10 px-2.5 py-1.5 text-[11px] leading-relaxed text-amber-100"
                data-testid="cart-rate-warning"
              >
                <AlertTriangle size={12} className="mr-1 inline" />
                The exchange-rate service could not be reached. The saved rate is older than 12 hours, so PokeScan does
                not show a SEK total. Treat it as unavailable until the rate refreshes.
              </p>
            )}
            {!fxLoading && (!fx || !fx.rate) && (
              <p
                className="mt-1 rounded-lg border border-amber-400/30 bg-amber-400/10 px-2.5 py-1.5 text-[11px] leading-relaxed text-amber-100"
                data-testid="cart-rate-unavailable"
              >
                No exchange rate is available, so PokeScan does not show a SEK total. EUR totals remain correct.
              </p>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2 self-start" data-testid="cart-counts">
            <div className="rounded-xl border border-ink-700 bg-ink-950/50 px-3 py-2.5">
              <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-ink-400">100% Market Value</p>
              <p className="num mt-0.5 text-lg font-extrabold text-white" data-testid="cart-original-total">
                {marketDisplay}
              </p>
              <p className="num mt-0.5 text-xs font-semibold text-ink-300" data-testid="cart-market-sek">
                {marketSekDisplay}
              </p>
            </div>
            <div className="rounded-xl border border-ink-700 bg-ink-950/50 px-3 py-2.5">
              <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-ink-400">Number of cards</p>
              <p className="num mt-0.5 text-lg font-extrabold text-white" data-testid="cart-card-count">
                {summary.cardCount}
              </p>
              <p className="text-[10px] text-ink-500">Total quantity {summary.totalQuantity}</p>
            </div>
            <div className="col-span-2 rounded-xl border border-accent-500/30 bg-accent-500/[0.07] px-3 py-2.5">
              <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-accent-200">
                Purchase Percentage
              </p>
              <p className="num mt-0.5 text-3xl font-black text-white" data-testid="cart-applied-percentage">
                {formatPurchasePercentage(purchasePct)}
              </p>
              <p className="mt-0.5 text-[11px] text-ink-300" data-testid="cart-math-line">
                {emptyCart
                  ? 'No cards in Cart.'
                  : hasOverride || hasConditionValue
                    ? summary.totalToPayEur != null
                      ? `Adjusted total ${formatEur(summary.totalToPayEur)} to pay after your card overrides${hasConditionValue ? ' and manual condition estimates (not official condition prices)' : ''}.`
                      : 'No priced cards yet.'
                    : summary.marketValueEur != null && summary.totalToPayEur != null
                      ? `${formatEur(summary.marketValueEur)} market value × ${formatPurchasePercentage(purchasePct)} = ${formatEur(summary.totalToPayEur)} to pay`
                      : 'No priced cards yet.'}
              </p>
              {!emptyCart && summary.differenceEur != null && summary.differenceEur < 0 && (
                <p className="mt-0.5 text-[11px] font-semibold text-accent-200" data-testid="cart-difference">
                  You save {formatEur(Math.abs(summary.differenceEur))} vs market value
                </p>
              )}
            </div>
          </div>
        </div>

        <div className="mt-4 rounded-2xl border border-ink-700 bg-ink-950/45 p-3 sm:p-3.5" data-testid="cart-percentage-panel">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <p className="text-xs font-bold uppercase tracking-[0.12em] text-ink-200">Purchase Percentage</p>
            <p className="text-[11px] text-ink-400">{purchasePercentageDescription(purchasePct)}</p>
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Purchase percentage presets">
            {PURCHASE_PERCENTAGE_PRESETS.map((preset) => {
              const active = purchasePct === preset;
              return (
                <button
                  key={preset}
                  type="button"
                  aria-pressed={active}
                  className={`num min-h-[46px] min-w-[52px] flex-1 rounded-xl border px-2 text-sm font-bold transition-colors sm:flex-none ${
                    active
                      ? 'border-accent-400 bg-accent-400 text-ink-950'
                      : 'border-ink-600 bg-ink-900/60 text-ink-100 hover:border-ink-400'
                  }`}
                  onClick={() => applyPercentage(preset)}
                  data-testid={`cart-buy-pct-${preset}`}
                >
                  {preset}%
                </button>
              );
            })}
          </div>
          <div className="mt-2 flex flex-wrap items-end gap-2">
            <div className="min-w-[140px] flex-1 sm:max-w-[210px]">
              <label htmlFor="cart-custom-percent" className="label text-[10px]">
                Custom purchase % (1–100)
              </label>
              <div className="flex items-center gap-1.5">
                <input
                  id="cart-custom-percent"
                  className="field num h-11 min-w-0 flex-1 text-sm"
                  inputMode="decimal"
                  placeholder="75"
                  value={percentInput}
                  onChange={(event) => setPercentInput(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') applyCustomPercentage();
                  }}
                  data-testid="cart-custom-percent"
                />
                <span className="num text-sm font-bold text-ink-300">%</span>
                <button
                  type="button"
                  className="btn-secondary h-11 px-3 text-xs"
                  onClick={applyCustomPercentage}
                  data-testid="cart-apply-percent"
                >
                  Apply
                </button>
              </div>
            </div>
          </div>
          {percentError && <p className="mt-1.5 text-xs text-rose-300" role="alert" data-testid="cart-percent-error">{percentError}</p>}
          <p className="mt-2 text-[11px] leading-relaxed text-ink-400">
            Market value × purchase percentage = total to pay. Example: €4.00 at 75% = €3.00. The cart percentage applies
            to every card unless a card has its own override in Advanced.
          </p>
        </div>

        <details className="mt-3 rounded-2xl border border-ink-700 bg-ink-950/45 p-3 sm:p-3.5" data-testid="cart-cost-panel">
          <summary className="flex min-h-[44px] cursor-pointer items-center text-xs font-semibold text-ink-300">
            Purchase cost and profit (optional)
          </summary>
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
              <p className="text-[10px] text-ink-400">Estimated value (total to pay)</p>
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
            Enter purchase cost per card in the card's Advanced section. Profit / loss compares total to pay with your
            entered cost. It is separate from the purchase percentage.
          </p>
          {summary.purchaseCostTotalEur != null && (summary.missingCostItems > 0 || summary.unpricedCards > 0) && (
            <p className="mt-1 text-[11px] leading-relaxed text-amber-200/85" data-testid="cart-cost-coverage">
              {summary.missingCostItems > 0
                ? `${summary.missingCostItems} card${summary.missingCostItems === 1 ? ' has' : 's have'} no purchase cost entered. `
                : ''}
              {summary.unpricedCards > 0
                ? `${summary.unpricedCards} card${summary.unpricedCards === 1 ? ' has' : 's have'} no price and is not in the total.`
                : ''}
            </p>
          )}
        </details>

        <p className="mt-3 text-[11px] leading-relaxed text-ink-500" data-testid="cart-price-transparency">
          Market prices are Cardmarket Price Guide values, not Lowest Listing. Live Cardmarket listings are not
          connected. Uncertain cards and cards without a verified price show "No price available" and are not counted.
          {summary.unpricedCards > 0 ? ` ${summary.unpricedCards} unpriced card${summary.unpricedCards === 1 ? '' : 's'} excluded.` : ''}
        </p>
      </section>

      <div className="mt-5 mb-2 flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="eyebrow">Cards in Cart</p>
          <h2 className="mt-0.5 text-lg font-bold tracking-tight text-white">
            {summary.cardCount === 0
              ? 'No cards yet'
              : `${summary.cardCount} card${summary.cardCount === 1 ? '' : 's'} · ${summary.totalQuantity} in total`}
          </h2>
        </div>
        <p className="text-[11px] text-ink-500" aria-live="polite" data-testid="cart-save-state">
          {saveState === 'saving' && (
            <>
              <Loader2 size={11} className="mr-1 inline animate-spin" /> Saving…
            </>
          )}
          {saveState === 'saved' && (
            <>
              <Check size={11} className="mr-1 inline text-accent-400" /> Saved in this browser
            </>
          )}
          {saveState === 'error' && 'Could not save. Your latest change may be lost on refresh.'}
          {saveState === 'idle' && loaded && 'Saved in this browser'}
        </p>
      </div>

      {!loaded ? (
        <div className="panel flex items-center justify-center gap-2 p-10 text-sm text-ink-300">
          <Loader2 size={17} className="animate-spin text-accent-400" /> Loading your Cart…
        </div>
      ) : items.length === 0 ? (
        <div className="panel flex flex-col items-center px-6 py-9 text-center" data-testid="cart-empty">
          <span className="flex h-14 w-14 items-center justify-center rounded-2xl border border-ink-600 bg-ink-800 text-accent-300">
            <ShoppingCart size={24} />
          </span>
          <h3 className="mt-3 text-base font-semibold text-white">Your Cart is empty</h3>
          <p className="mt-1.5 max-w-md text-sm leading-relaxed text-ink-400">
            Scan cards in Photo Scan. Verified cards enter the Cart automatically. Uncertain cards wait in Needs Review
            until you confirm them.
          </p>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            <a href="#/scan" className="btn-primary min-h-[48px] px-5 text-sm">
              Scan cards
            </a>
            <a href="#/history" className="btn-secondary min-h-[48px] px-5 text-sm">
              Open History
            </a>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {items.map((item) => (
            <CartItemRow
              key={item.id}
              item={item}
              cartPct={purchasePct}
              correcting={correctingId === item.id}
              onToggleCorrect={() => setCorrectingId((current) => (current === item.id ? null : item.id))}
              onCorrect={(candidate) => handleCorrect(item, candidate)}
              onQuantity={(quantity) => void persistItems(setCartItemQuantity(items, item.id, quantity))}
              onCondition={(condition) => void persistItems(setCartItemCondition(items, item.id, condition))}
              onVariantChange={(variantId) => void handleAttributeChange(item, { variantId })}
              onRarityChange={(rarityLabel) => void handleAttributeChange(item, { rarityLabel })}
              onConditionValue={(pct) => void persistItems(setCartItemConditionValue(items, item.id, pct))}
              onOverride={(pct) => void persistItems(setCartItemPercentageOverride(items, item.id, pct))}
              onPurchaseCost={(cost) => void persistItems(setCartItemPurchaseCost(items, item.id, cost))}
              onRemove={() => {
                setCorrectingId(null);
                setNotice(`${item.card.name} removed from the Cart. Your History is unchanged.`);
                void persistItems(removeCartItem(items, item.id));
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
}
