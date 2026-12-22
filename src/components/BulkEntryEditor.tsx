import { useState } from 'react';
import { AlertTriangle, Check, Loader2, Search, X } from 'lucide-react';
import type {
  BulkScanEntry,
  ConditionCode,
  IdentifiedCard,
  LanguageCode,
  ManualReference,
  PriceReference,
  VariantOption,
} from '@/types';
import { CONDITION_BY_CODE, LANGUAGES, conditionOptionsFor, languageLabel } from '@/data/languages';
import { calculateBuyingPrice, parsePercentageInput, parsePriceInput } from '@/lib/calculator';
import { cardNumberLabel, formatEur, formatPercent } from '@/lib/format';
import {
  cardmarketReferenceFor,
  MANUAL_VERIFIED_LABEL,
  manualReference,
  priceReferenceBadge,
} from '@/lib/pricing';
import { variantLabel } from '@/lib/variants';
import { searchCatalogueManual } from '@/lib/identify';
import { changeCardLanguage } from '@/lib/cardCorrection';
import { enrichCardWithCardmarket, enrichCardsWithCardmarket } from '@/lib/cardmarketEnrich';

interface BulkEntryEditorProps {
  entry: BulkScanEntry;
  percentageInput: string;
  onCancel: () => void;
  onSave: (next: {
    card: IdentifiedCard;
    variant: VariantOption;
    condition: ConditionCode;
    manual: ManualReference | null;
  }) => void;
}

export default function BulkEntryEditor({
  entry,
  percentageInput,
  onCancel,
  onSave,
}: BulkEntryEditorProps) {
  const [card, setCard] = useState<IdentifiedCard>(entry.card);
  const [variant, setVariant] = useState<VariantOption>(entry.variant);
  const [condition, setCondition] = useState<ConditionCode>(entry.condition);
  const [manualKind, setManualKind] = useState<'guide' | 'manual'>(entry.manual ? 'manual' : 'guide');
  const [manualInput, setManualInput] = useState(entry.manual ? String(entry.manual.amountEur) : '');
  const [error, setError] = useState<string | null>(null);
  const [priceNote, setPriceNote] = useState<string | null>(null);
  const [languageBusy, setLanguageBusy] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [searchNumber, setSearchNumber] = useState('');
  const [searchLanguage, setSearchLanguage] = useState<LanguageCode | ''>('');
  const [searchBusy, setSearchBusy] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchResults, setSearchResults] = useState<IdentifiedCard[]>([]);

  const percent = parsePercentageInput(percentageInput);
  const conditionDef = CONDITION_BY_CODE[condition];
  const parsedManual = manualKind === 'manual' ? parsePriceInput(manualInput) : null;
  const previewManual: ManualReference | null =
    parsedManual != null ? { amountEur: parsedManual, checkedAt: new Date().toISOString() } : null;
  const previewReference: PriceReference | null =
    manualKind === 'manual'
      ? previewManual
        ? manualReference(previewManual, card.language, variant, conditionDef)
        : null
      : cardmarketReferenceFor(variant, card.language, conditionDef);
  const previewBuying =
    previewReference && percent != null ? calculateBuyingPrice(previewReference.amountEur, percent) : null;

  const selectCatalogueCard = (result: IdentifiedCard) => {
    const firstVariant = result.variants[0] ?? variant;
    setCard(result);
    setVariant(firstVariant);
    setManualKind(firstVariant.guideTrend != null || firstVariant.guideLow != null ? 'guide' : 'manual');
    setManualInput('');
    setPriceNote(null);
    setSearchResults([]);
    setSearchError(null);
    setError(null);
  };

  const handleSearch = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!searchQuery.trim() && !searchNumber.trim()) {
      setSearchError('Enter a card name, a card number, or both.');
      return;
    }
    setSearchBusy(true);
    setSearchError(null);
    try {
      const found = await searchCatalogueManual(
        searchQuery.trim(),
        searchNumber.trim(),
        searchLanguage || null
      );
      const results = await enrichCardsWithCardmarket(found);
      setSearchResults(results);
      if (results.length === 0) setSearchError('No catalogue card matched. Check the name and number.');
    } catch (searchFailure) {
      setSearchError(
        searchFailure instanceof Error ? searchFailure.message : 'The free catalogue could not be reached.'
      );
    } finally {
      setSearchBusy(false);
    }
  };

  const handleLanguage = async (next: LanguageCode) => {
    if (next === card.language) return;
    setLanguageBusy(true);
    setError(null);
    try {
      const changed = await changeCardLanguage(card, next);
      const updated = await enrichCardWithCardmarket(changed);
      setCard(updated);
      setVariant((previous) => updated.variants.find((option) => option.id === previous.id) ?? updated.variants[0]);
      if (manualKind === 'manual') {
        setManualInput('');
        setPriceNote('Language changed. Enter the manually verified price for the new language.');
      }
    } catch (languageError) {
      setError(languageError instanceof Error ? languageError.message : 'The language could not be changed.');
    } finally {
      setLanguageBusy(false);
    }
  };

  const handleVariant = (variantId: string) => {
    const next = card.variants.find((option) => option.id === variantId);
    if (!next || next.id === variant.id) return;
    setVariant(next);
    if (manualKind === 'manual') {
      setManualInput('');
      setPriceNote('Variant changed. Enter the manually verified price for the new variant.');
    }
    setError(null);
  };

  const handleCondition = (next: ConditionCode) => {
    if (next === condition) return;
    setCondition(next);
    if (manualKind === 'manual') {
      setManualInput('');
      setPriceNote(`Condition changed to ${next}. Enter the manually verified price for this condition.`);
    }
    setError(null);
  };

  const handleSave = () => {
    if (manualKind === 'manual') {
      const amount = parsePriceInput(manualInput);
      if (amount == null) {
        setError('Enter a manually verified price above €0.00, for example 124.99.');
        return;
      }
      const unchanged =
        entry.manual != null &&
        entry.manual.amountEur === amount &&
        entry.condition === condition &&
        entry.variant.id === variant.id &&
        entry.card.language === card.language;
      onSave({
        card,
        variant,
        condition,
        manual: unchanged ? entry.manual : { amountEur: amount, checkedAt: new Date().toISOString() },
      });
      return;
    }
    onSave({ card, variant, condition, manual: null });
  };

  return (
    <div
      className="mt-4 space-y-4 border-t border-ink-700/60 pt-4"
      data-testid="bulk-entry-editor"
    >
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm font-semibold text-white">Correct this card</p>
        <button
          type="button"
          className="btn-ghost px-2 py-1 text-xs text-ink-400"
          onClick={onCancel}
          aria-label="Close card correction"
        >
          <X size={14} />
          Close
        </button>
      </div>

      <div className="rounded-xl border border-ink-700 bg-ink-950/40 p-3.5">
        <p className="text-xs font-semibold uppercase tracking-wider text-ink-400">Current card</p>
        <p className="mt-1 font-semibold text-white">{card.name}</p>
        <p className="mt-0.5 text-xs text-ink-300">
          {card.setName} · {cardNumberLabel(card.localId, card.setOfficial, card.setTotal)} ·{' '}
          {languageLabel(card.language)}
        </p>
      </div>

      <form onSubmit={handleSearch} className="rounded-xl border border-ink-700 bg-ink-950/40 p-3.5">
        <p className="text-sm font-semibold text-white">Search the card catalogue</p>
        <p className="mt-1 text-xs text-ink-400">
          Find another card when OCR picked the wrong one. You can search by name, number, or both.
        </p>
        <div className="mt-3 grid gap-2 sm:grid-cols-[minmax(0,1.5fr)_120px_160px_auto]">
          <div>
            <label htmlFor={`bulk-search-name-${entry.id}`} className="label">
              Card name
            </label>
            <input
              id={`bulk-search-name-${entry.id}`}
              className="field"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder="e.g. Charizard ex"
              autoComplete="off"
              data-testid="bulk-search-name"
            />
          </div>
          <div>
            <label htmlFor={`bulk-search-number-${entry.id}`} className="label">
              Number
            </label>
            <input
              id={`bulk-search-number-${entry.id}`}
              className="field"
              value={searchNumber}
              onChange={(event) => setSearchNumber(event.target.value)}
              placeholder="e.g. 125"
              autoComplete="off"
              inputMode="numeric"
              data-testid="bulk-search-number"
            />
          </div>
          <div>
            <label htmlFor={`bulk-search-language-${entry.id}`} className="label">
              Language
            </label>
            <select
              id={`bulk-search-language-${entry.id}`}
              className="field"
              value={searchLanguage}
              onChange={(event) => setSearchLanguage(event.target.value as LanguageCode | '')}
              data-testid="bulk-search-language"
            >
              <option value="">Auto-detect</option>
              {LANGUAGES.map((language) => (
                <option key={language.code} value={language.code}>
                  {language.label}
                </option>
              ))}
            </select>
          </div>
          <div className="flex items-end">
            <button
              type="submit"
              className="btn-secondary h-[42px] w-full"
              disabled={searchBusy}
              data-testid="bulk-search-submit"
            >
              {searchBusy ? <Loader2 size={15} className="animate-spin" /> : <Search size={15} />}
              {searchBusy ? 'Searching…' : 'Search'}
            </button>
          </div>
        </div>
        {searchError && (
          <p role="alert" className="mt-2 text-xs leading-relaxed text-amber-200">
            {searchError}
          </p>
        )}
        {searchResults.length > 0 && (
          <ul className="mt-3 max-h-64 space-y-2 overflow-y-auto" data-testid="bulk-search-results">
            {searchResults.map((result) => (
              <li key={result.key}>
                <button
                  type="button"
                  onClick={() => selectCatalogueCard(result)}
                  className="flex w-full items-center justify-between gap-3 rounded-lg border border-ink-700 bg-ink-900/60 px-3 py-2.5 text-left transition-colors hover:border-accent-500/50 hover:bg-ink-800"
                  data-testid="bulk-search-result"
                >
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-semibold text-white">{result.name}</span>
                    <span className="mt-0.5 block truncate text-xs text-ink-300">
                      {result.setName} · {cardNumberLabel(result.localId, result.setOfficial, result.setTotal)} ·{' '}
                      {languageLabel(result.language)}
                    </span>
                  </span>
                  <span className="shrink-0 text-xs font-semibold text-accent-300">Use this card</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </form>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <label htmlFor={`bulk-edit-language-${entry.id}`} className="label">
            Language
          </label>
          <div className="relative">
            <select
              id={`bulk-edit-language-${entry.id}`}
              className="field appearance-none pr-8"
              value={card.language}
              disabled={languageBusy}
              onChange={(event) => void handleLanguage(event.target.value as LanguageCode)}
              data-testid="bulk-edit-language"
            >
              {LANGUAGES.map((language) => (
                <option key={language.code} value={language.code}>
                  {language.label}
                </option>
              ))}
            </select>
            {languageBusy && (
              <Loader2 size={15} className="absolute right-3 top-1/2 -translate-y-1/2 animate-spin text-accent-400" />
            )}
          </div>
        </div>
        <div>
          <label htmlFor={`bulk-edit-variant-${entry.id}`} className="label">
            Variant
          </label>
          <select
            id={`bulk-edit-variant-${entry.id}`}
            className="field"
            value={variant.id}
            onChange={(event) => handleVariant(event.target.value)}
            data-testid="bulk-edit-variant"
          >
            {card.variants.map((option) => (
              <option key={option.id} value={option.id}>
                {variantLabel(option)}
                {option.guideTrend != null || option.guideLow != null
                  ? ` — ${formatEur(option.guideTrend ?? option.guideLow ?? 0)} Cardmarket Trend`
                  : ' — no verified Cardmarket price'}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor={`bulk-edit-condition-${entry.id}`} className="label">
            Condition
          </label>
          <select
            id={`bulk-edit-condition-${entry.id}`}
            className="field"
            value={condition}
            onChange={(event) => handleCondition(event.target.value as ConditionCode)}
            data-testid="bulk-edit-condition"
          >
            {conditionOptionsFor(condition).map((option) => (
              <option key={option.code} value={option.code}>
                {option.code} · {option.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor={`bulk-edit-source-${entry.id}`} className="label">
            Price source
          </label>
          <select
            id={`bulk-edit-source-${entry.id}`}
            className="field"
            value={manualKind}
            onChange={(event) => {
              const next = event.target.value as 'guide' | 'manual';
              setManualKind(next);
              setError(null);
              setPriceNote(null);
              if (next === 'manual' && manualInput === '') {
                // Start from the current value only when it was already a manual listing.
                if (entry.manual && entry.variant.id === variant.id && entry.condition === condition) {
                  setManualInput(String(entry.manual.amountEur));
                }
              }
            }}
            data-testid="bulk-edit-price-source"
          >
            <option value="guide">
              {variant.guideTrend != null || variant.guideLow != null
                ? `Cardmarket Price Guide trend (${formatEur(variant.guideTrend ?? variant.guideLow ?? 0)})`
                : 'Cardmarket Price Guide — not available'}
            </option>
            <option value="manual">{MANUAL_VERIFIED_LABEL} — entered by you</option>
          </select>
        </div>
      </div>

      {manualKind === 'manual' && (
        <div>
          <label htmlFor={`bulk-edit-manual-${entry.id}`} className="label">
            Manually verified price (EUR)
          </label>
          <div className="relative max-w-xs">
            <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-ink-400">€</span>
            <input
              id={`bulk-edit-manual-${entry.id}`}
              className="field pl-7 num"
              inputMode="decimal"
              value={manualInput}
              onChange={(event) => {
                setManualInput(event.target.value);
                setError(null);
              }}
              placeholder="Checked listing, e.g. 124.99"
              autoComplete="off"
              data-testid="bulk-edit-manual-price"
            />
          </div>
        </div>
      )}

      {priceNote && (
        <p className="rounded-lg border border-amber-400/25 bg-amber-400/10 px-3 py-2 text-xs leading-relaxed text-amber-200">
          {priceNote}
        </p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-ink-700 bg-ink-950/40 p-3">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-400">Price check</p>
          <p className="mt-1 text-xs text-ink-300">
            {previewReference ? (
              <>
                <span className={previewReference.isExact ? 'text-accent-300' : 'text-amber-300'}>
                  {priceReferenceBadge(previewReference)}
                </span>{' '}
                · {formatEur(previewReference.amountEur)} ·{' '}
                {percent != null ? formatPercent(percent) : 'invalid percentage'}
              </>
            ) : manualKind === 'manual' && manualInput.trim() === '' ? (
              'Enter a manually verified price, or choose the Cardmarket Price Guide value.'
            ) : (
              'No reference price for this variant. It will stay out of money totals.'
            )}
          </p>
          <p className={`num mt-1 text-xl font-extrabold ${previewBuying != null ? 'text-white' : 'text-ink-500'}`}>
            {previewBuying != null ? formatEur(previewBuying) : '—'}
            <span className="ml-1 text-[11px] font-normal text-ink-400">per card</span>
          </p>
        </div>
        <div className="flex gap-2">
          <button type="button" className="btn-ghost" onClick={onCancel} data-testid="bulk-edit-cancel">
            Cancel
          </button>
          <button type="button" className="btn-primary" onClick={handleSave} data-testid="bulk-edit-save">
            <Check size={16} />
            Save changes
          </button>
        </div>
      </div>

      {error && (
        <p
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-amber-400/25 bg-amber-400/10 px-3 py-2 text-xs leading-relaxed text-amber-200"
        >
          <AlertTriangle size={14} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </p>
      )}

      <p className="flex items-start gap-2 text-[11px] leading-relaxed text-ink-400">
        <AlertTriangle size={13} className="mt-0.5 shrink-0" />
        <span>
          Cardmarket Price Guide values are not Lowest Listings and are not separated by language or condition. A
          manually verified listing is used only because you checked it and entered it. PokeScan does not verify it
          live. If you change language, variant or condition on a manual listing, enter the price for the new
          selection.
        </span>
      </p>
    </div>
  );
}
