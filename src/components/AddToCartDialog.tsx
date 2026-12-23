import { useEffect, useState } from 'react';
import { ArrowRight, Check, Loader2, Minus, Plus, ShoppingCart, X } from 'lucide-react';
import type { IdentifiedCard, VariantOption } from '@/types';
import {
  CART_CONDITIONS,
  addOrIncrementCartItem,
  listCartItems,
  makeCartItem,
  normalizeCartCondition,
  parseOptionalConditionValue,
  parseOptionalPurchasePercentage,
  parsePurchaseCostInput,
  replaceCartItems,
  type CartConditionCode,
  type CartDraft,
  type CartItem,
} from '@/lib/cart';
import { exactCardImageBase } from '@/lib/cardImage';
import { enrichCardWithCardmarket } from '@/lib/cardmarketEnrich';
import { pickDefaultVariant } from '@/lib/bulkScan';
import {
  defaultRarityLabel,
  finishDisplayLabel,
  finishOptionsForCard,
  rarityOptionsForCard,
} from '@/lib/cardAttributes';
import { cardNumberLabel } from '@/lib/format';
import { languageLabel } from '@/data/languages';
import CardImage from '@/components/CardImage';

interface AddToCartDialogProps {
  draft: CartDraft;
  label?: string;
  className?: string;
  disabled?: boolean;
  testId?: string;
}

/**
 * Small pre-add editor: condition, quantity, purchase cost and optional
 * adjustments can be set before the card enters the Cart. The Cart is saved
 * separately and never changes the collection.
 */
export default function AddToCartDialog({
  draft,
  label = 'Add to cart',
  className = 'btn-primary min-h-[44px] px-3 text-xs',
  disabled = false,
  testId = 'add-to-cart',
}: AddToCartDialogProps) {
  const [open, setOpen] = useState(false);
  const [condition, setCondition] = useState<CartConditionCode>(normalizeCartCondition(draft.condition));
  const [finishValue, setFinishValue] = useState(draft.variant.id);
  const [rarityLabel, setRarityLabel] = useState(defaultRarityLabel(draft.card) ?? 'Not selected');
  const [quantity, setQuantity] = useState(1);
  const [costInput, setCostInput] = useState('');
  const [conditionValueInput, setConditionValueInput] = useState('');
  const [overrideInput, setOverrideInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [added, setAdded] = useState(false);
  const [addedText, setAddedText] = useState('Added to your Cart.');

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, busy]);

  const startOpen = () => {
    setCondition(normalizeCartCondition(draft.condition));
    setFinishValue(draft.variant.id);
    setRarityLabel(draft.rarityLabel ?? defaultRarityLabel(draft.card) ?? 'Not selected');
    setQuantity(1);
    setCostInput('');
    setConditionValueInput('');
    setOverrideInput('');
    setError(null);
    setAdded(false);
    setAddedText('Added to your Cart.');
    setOpen(true);
  };

  const confirmAdd = async () => {
    setError(null);
    const cost = parsePurchaseCostInput(costInput);
    if (cost === 'invalid') {
      setError('Enter a purchase cost of €0 or more, for example 12.50.');
      return;
    }
    const conditionValue = parseOptionalConditionValue(conditionValueInput);
    if (conditionValue === 'invalid') {
      setError('Condition value must be a positive percentage from 1 to 100. Leave it empty for 100%.');
      return;
    }
    const override = parseOptionalPurchasePercentage(overrideInput);
    if (override === 'invalid') {
      setError('Card purchase percentage must be from 1 to 100, for example 80.');
      return;
    }
    setBusy(true);
    try {
      let card: IdentifiedCard = draft.card;
      let variant: VariantOption = draft.variant;
      // A scan result can arrive before Cardmarket enrichment. Try to enrich the
      // exact catalogue record, never a similar card, so the guide reference is real.
      if (draft.confidence !== 'uncertain' && !variant.cardmarketGuide && variant.guideLow == null) {
        try {
          const enriched = await enrichCardWithCardmarket(card);
          const exactVariant =
            enriched.variants.find((option) => option.id === variant.id) ??
            pickDefaultVariant(enriched, variant.finish) ??
            variant;
          card = enriched;
          variant = exactVariant;
        } catch {
          // The card can be added without a price. It will show "No price available".
        }
      }
      const item: CartItem = makeCartItem(
        {
          ...draft,
          card,
          variant,
          finishChoice: finishValue,
          rarityLabel: rarityLabel === 'Not selected' ? null : rarityLabel,
        },
        {
          condition,
          quantity,
          purchaseCostEur: cost,
          conditionValuePct: conditionValue,
          percentageOverride: override,
        }
      );
      const existing = await listCartItems();
      const result = addOrIncrementCartItem(existing, item);
      if (result.status === 'duplicate-source') {
        setError('This photo is already in your Cart. Not added again.');
        return;
      }
      await replaceCartItems(result.items);
      setAddedText(
        result.status === 'incremented'
          ? `Added another copy. Quantity is now ${result.quantity}.`
          : 'Added to your Cart.'
      );
      setAdded(true);
    } catch (addError) {
      setError(addError instanceof Error ? addError.message : 'The card could not be saved to the Cart.');
    } finally {
      setBusy(false);
    }
  };

  const sourceText =
    draft.confidence === 'uncertain'
      ? 'Uncertain printing · added without a price until you correct or confirm it'
      : draft.source === 'collection'
        ? 'From your collection'
        : draft.source === 'photo'
          ? 'From Photo Scan'
          : 'From Bulk Scan';
  const numberLabel = cardNumberLabel(draft.card.localId, draft.card.setOfficial, draft.card.setTotal);
  const finishOptions = finishOptionsForCard(draft.card);
  if (!finishOptions.some((option) => option.value === draft.variant.id)) {
    finishOptions.splice(1, 0, {
      value: draft.variant.id,
      label: finishDisplayLabel(draft.variant.finishLabel),
      finish: draft.variant.finish,
      exact: true,
    });
  }
  const rarityOptions = rarityOptionsForCard(draft.card);
  if (!rarityOptions.includes(rarityLabel)) rarityOptions.splice(1, 0, rarityLabel);

  return (
    <>
      <button
        type="button"
        className={className}
        onClick={startOpen}
        disabled={disabled}
        data-testid={testId}
      >
        <ShoppingCart size={15} />
        {label}
      </button>

      {open && (
        <div
          className="fixed inset-0 z-[70] flex items-end justify-center bg-black/70 p-0 backdrop-blur-sm sm:items-center sm:p-4"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !busy) setOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Add ${draft.card.name} to cart`}
            className="max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-t-2xl border border-ink-700 bg-ink-900 p-4 shadow-2xl sm:rounded-2xl sm:p-5"
            data-testid="add-to-cart-dialog"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="eyebrow text-accent-300">Add to Cart</p>
                <h2 className="mt-1 text-lg font-bold tracking-tight text-white">Add {draft.card.name}</h2>
              </div>
              <button
                type="button"
                className="btn-ghost min-h-[44px] min-w-[44px] px-2 text-ink-300"
                onClick={() => !busy && setOpen(false)}
                aria-label="Close add to cart"
                data-testid="cart-dialog-close"
              >
                <X size={18} />
              </button>
            </div>

            <div className="mt-4 flex gap-3 rounded-xl border border-ink-700 bg-ink-950/50 p-3">
              <div className="w-16 shrink-0">
                <CardImage imageBase={exactCardImageBase(draft.card)} alt={draft.card.name} size="low" />
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="truncate text-base font-bold text-white" data-testid="cart-dialog-name">
                  {draft.card.name}
                </h3>
                <p className="mt-0.5 text-xs text-ink-300">
                  {draft.card.setName} · {numberLabel} · {languageLabel(draft.card.language)}
                </p>
                <p className="mt-0.5 text-[11px] text-ink-400">
                  {finishOptions.find((option) => option.value === finishValue)?.label ?? finishDisplayLabel(draft.variant.finishLabel)} ·{' '}
                  {rarityLabel}
                </p>
                <p
                  className={`mt-2 text-[11px] leading-relaxed ${
                    draft.confidence === 'uncertain' ? 'text-amber-200' : 'text-accent-200'
                  }`}
                  data-testid="cart-dialog-confidence"
                >
                  {sourceText}
                </p>
              </div>
            </div>

            {added ? (
              <div className="mt-4">
                <p className="flex items-center gap-2 rounded-xl border border-accent-500/30 bg-accent-500/10 px-3 py-2.5 text-sm text-accent-100" data-testid="cart-dialog-added">
                  <Check size={16} /> {addedText} Your collection is unchanged.
                </p>
                <div className="mt-4 flex flex-wrap gap-2">
                  <a className="btn-primary min-h-[44px] px-4 text-sm" href="#/cart" onClick={() => setOpen(false)} data-testid="cart-dialog-view">
                    View cart <ArrowRight size={16} />
                  </a>
                  <button type="button" className="btn-secondary min-h-[44px] px-4 text-sm" onClick={() => setOpen(false)}>
                    Keep browsing
                  </button>
                </div>
              </div>
            ) : (
              <>
                <div className="mt-4 grid gap-3 sm:grid-cols-2">
                  <div>
                    <label htmlFor="cart-dialog-condition" className="label">
                      Condition
                    </label>
                    <select
                      id="cart-dialog-condition"
                      className="field h-11 text-sm"
                      value={condition}
                      onChange={(event) => setCondition(event.target.value as CartConditionCode)}
                      data-testid="cart-dialog-condition"
                    >
                      {CART_CONDITIONS.map((item) => (
                        <option key={item.code} value={item.code}>
                          {item.label} ({item.code})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="cart-dialog-finish" className="label">
                      Finish / Variant
                    </label>
                    <select
                      id="cart-dialog-finish"
                      className="field h-11 text-sm"
                      value={finishValue}
                      onChange={(event) => setFinishValue(event.target.value)}
                      data-testid="cart-dialog-finish"
                    >
                      {finishOptions.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="cart-dialog-rarity" className="label">
                      Rarity (separate from finish)
                    </label>
                    <select
                      id="cart-dialog-rarity"
                      className="field h-11 text-sm"
                      value={rarityLabel}
                      onChange={(event) => setRarityLabel(event.target.value)}
                      data-testid="cart-dialog-rarity"
                    >
                      {rarityOptions.map((option) => (
                        <option key={option} value={option}>
                          {option}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <p className="label">Quantity</p>
                    <div className="flex h-11 items-center justify-between rounded-xl border border-ink-600 bg-ink-950/60 px-2">
                      <button
                        type="button"
                        className="flex h-9 w-9 items-center justify-center rounded-lg text-ink-200 hover:bg-ink-700 disabled:text-ink-600"
                        onClick={() => setQuantity((value) => Math.max(1, value - 1))}
                        disabled={quantity <= 1}
                        aria-label="Decrease quantity"
                        data-testid="cart-dialog-quantity-minus"
                      >
                        <Minus size={15} />
                      </button>
                      <span className="num text-base font-bold text-white" data-testid="cart-dialog-quantity">
                        {quantity}
                      </span>
                      <button
                        type="button"
                        className="flex h-9 w-9 items-center justify-center rounded-lg text-ink-200 hover:bg-ink-700"
                        onClick={() => setQuantity((value) => Math.min(99, value + 1))}
                        aria-label="Increase quantity"
                        data-testid="cart-dialog-quantity-plus"
                      >
                        <Plus size={15} />
                      </button>
                    </div>
                  </div>
                  <div>
                    <label htmlFor="cart-dialog-cost" className="label">
                      Purchase cost per card (€, optional)
                    </label>
                    <input
                      id="cart-dialog-cost"
                      className="field num h-11 text-sm"
                      inputMode="decimal"
                      placeholder="What you paid"
                      value={costInput}
                      onChange={(event) => setCostInput(event.target.value)}
                      data-testid="cart-dialog-cost"
                    />
                  </div>
                  <div>
                    <label htmlFor="cart-dialog-condition-value" className="label">
                      Condition value (%, optional)
                    </label>
                    <input
                      id="cart-dialog-condition-value"
                      className="field num h-11 text-sm"
                      inputMode="decimal"
                      placeholder="100"
                      value={conditionValueInput}
                      onChange={(event) => setConditionValueInput(event.target.value)}
                      data-testid="cart-dialog-condition-adjust"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label htmlFor="cart-dialog-override" className="label">
                      Card purchase percentage (%, optional)
                    </label>
                    <input
                      id="cart-dialog-override"
                      className="field num h-11 text-sm"
                      inputMode="decimal"
                      placeholder="Leave empty to use the Cart percentage"
                      value={overrideInput}
                      onChange={(event) => setOverrideInput(event.target.value)}
                      data-testid="cart-dialog-override"
                    />
                    <p className="mt-1 text-[10px] leading-relaxed text-ink-500">
                      Enter the positive percentage you will pay, from 1 to 100. The Cart percentage applies when this is empty.
                    </p>
                  </div>
                </div>

                <p className="mt-3 text-[11px] leading-relaxed text-ink-400">
                  Reference prices come from Cardmarket Price Guide when available and are never called Lowest
                  Listing. PokeScan does not invent a condition price: any condition value is your own estimate.
                </p>

                {error && (
                  <div role="alert" className="mt-3 rounded-xl border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-xs leading-relaxed text-amber-100" data-testid="cart-dialog-error">
                    {error}
                  </div>
                )}

                <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                  <button type="button" className="btn-secondary min-h-[44px] px-4 text-sm" onClick={() => setOpen(false)} disabled={busy}>
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="btn-primary min-h-[44px] px-4 text-sm"
                    onClick={() => void confirmAdd()}
                    disabled={busy}
                    data-testid="cart-dialog-confirm"
                  >
                    {busy ? <Loader2 size={16} className="animate-spin" /> : <ShoppingCart size={16} />}
                    {busy ? 'Saving…' : `Add to cart${quantity > 1 ? ` · ${quantity} cards` : ''}`}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}
