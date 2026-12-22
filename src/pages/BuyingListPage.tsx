import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Download,
  Info,
  Loader2,
  Pencil,
  ScanLine,
  ShoppingCart,
  Trash2,
  X,
} from 'lucide-react';
import type { BuyingListItem, ConditionCode } from '@/types';
import { CONDITION_BY_CODE, conditionOptionsFor } from '@/data/languages';
import {
  calculateBuyingPrice,
  parsePercentageInput,
  parsePriceInput,
} from '@/lib/calculator';
import { cardNumberLabel, formatDateTime, formatEur, formatPercent } from '@/lib/format';
import {
  buyingListCsvFilename,
  buyingListToCsv,
  deleteBuyingListItem,
  listBuyingList,
  putBuyingListItem,
  recalculateBuyingListItem,
  summarizeBuyingList,
} from '@/lib/buyingList';
import { MANUAL_VERIFIED_LABEL, priceReferenceBadge, priceReferenceLabel } from '@/lib/pricing';
import {
  buyingListFilterOptions,
  EMPTY_BUYING_LIST_FILTERS,
  filterBuyingList,
  sortBuyingList,
  type BuyingListFilters,
  type BuyingListSort,
} from '@/lib/inventoryFilters';

interface BuyingListPageProps {
  onScan: () => void;
}

const PRESETS = [70, 75, 80, 85, 90];

function numberText(item: BuyingListItem): string {
  return cardNumberLabel(item.card.localId, item.card.setOfficial, item.card.setTotal);
}

export default function BuyingListPage({ onScan }: BuyingListPageProps) {
  const [items, setItems] = useState<BuyingListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [filters, setFilters] = useState<BuyingListFilters>(EMPTY_BUYING_LIST_FILTERS);
  const [sort, setSort] = useState<BuyingListSort>('recent');

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editCondition, setEditCondition] = useState<ConditionCode>('NM');
  const [editPercentage, setEditPercentage] = useState('80');
  const [editKind, setEditKind] = useState<'guide' | 'manual'>('guide');
  const [editAmount, setEditAmount] = useState('');
  const [editError, setEditError] = useState<string | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);

  useEffect(() => {
    let active = true;
    listBuyingList()
      .then((records) => {
        if (active) setItems(records);
      })
      .catch((loadError: unknown) => {
        if (active) {
          setError(loadError instanceof Error ? loadError.message : 'The buying list could not be loaded.');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const editingItem = useMemo(
    () => items.find((item) => item.id === editingId) ?? null,
    [items, editingId]
  );

  const summary = useMemo(() => summarizeBuyingList(items), [items]);
  const guideCount = items.filter((item) => item.reference.kind === 'guide').length;
  const manualCount = items.length - guideCount;
  const filterOptions = useMemo(() => buyingListFilterOptions(items), [items]);
  const visibleItems = useMemo(
    () => sortBuyingList(filterBuyingList(items, filters), sort),
    [items, filters, sort]
  );
  const hasActiveFilters =
    sort !== 'recent' ||
    filters.language !== '' ||
    filters.expansion !== '' ||
    filters.condition !== '' ||
    filters.variant !== '' ||
    filters.priceSource !== 'all';
  const clearFilters = () => {
    setFilters({ ...EMPTY_BUYING_LIST_FILTERS });
    setSort('recent');
  };

  const editConditionChanged = editingItem != null && editCondition !== editingItem.condition;
  const editPercentValue = parsePercentageInput(editPercentage);
  const savedGuideAmount = (item: BuyingListItem): number | null => item.guideTrend ?? item.guideLow;
  const editAmountValue =
    editKind === 'guide' ? (editingItem ? savedGuideAmount(editingItem) : null) : parsePriceInput(editAmount);
  const editBuyingPreview =
    editPercentValue != null && editAmountValue != null
      ? calculateBuyingPrice(editAmountValue, editPercentValue)
      : null;

  const startEdit = (item: BuyingListItem) => {
    setEditingId(item.id);
    setEditCondition(item.condition);
    setEditPercentage(String(item.percentage));
    setEditKind(item.reference.kind);
    setEditAmount(String(item.reference.amountEur));
    setEditError(null);
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditError(null);
  };

  const handleSaveEdit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!editingItem) return;

    const percent = parsePercentageInput(editPercentage);
    if (percent == null) {
      setEditError('Enter a percentage between 1 and 100, for example 82.5.');
      return;
    }

    let manualAmount: number | null = null;
    if (editKind === 'manual') {
      manualAmount = parsePriceInput(editAmount);
      if (manualAmount == null) {
        setEditError(
          editConditionChanged
            ? `Condition changed from ${editingItem.condition} to ${editCondition}. Enter the lowest listing for the new condition.`
            : 'Enter a manually verified price above €0.00, for example 124.99.'
        );
        return;
      }
    }

    const updated = recalculateBuyingListItem(editingItem, {
      condition: editCondition,
      percentage: percent,
      referenceKind: editKind,
      manualAmountEur: manualAmount,
    });
    if (!updated) {
      setEditError(
        editKind === 'guide'
          ? 'This item has no saved Cardmarket Price Guide value. Choose a manually verified price instead.'
          : 'The buying price could not be calculated. Check the percentage and reference price.'
      );
      return;
    }

    setSavingEdit(true);
    setEditError(null);
    try {
      await putBuyingListItem(updated);
      setItems((previous) => previous.map((item) => (item.id === updated.id ? updated : item)));
      setEditingId(null);
    } catch (saveError) {
      setEditError(saveError instanceof Error ? saveError.message : 'The changes could not be saved.');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleRemove = async (item: BuyingListItem) => {
    if (!window.confirm(`Remove ${item.card.name} from the buying list?`)) return;
    setBusyId(item.id);
    setError(null);
    try {
      await deleteBuyingListItem(item.id);
      setItems((previous) => previous.filter((entry) => entry.id !== item.id));
      if (editingId === item.id) setEditingId(null);
    } catch (removeError) {
      setError(removeError instanceof Error ? removeError.message : 'The card could not be removed.');
    } finally {
      setBusyId(null);
    }
  };

  const handleExport = () => {
    if (items.length === 0) return;
    try {
      const csv = buyingListToCsv(items);
      const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = buyingListCsvFilename();
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setExportStatus(`Exported ${items.length} ${items.length === 1 ? 'card' : 'cards'} as CSV.`);
    } catch (exportError) {
      setError(exportError instanceof Error ? exportError.message : 'The buying list could not be exported.');
    }
  };

  const referenceNote =
    guideCount > 0 && manualCount > 0
      ? `${guideCount} guide-based ${guideCount === 1 ? 'reference is not a Lowest Listing' : 'references are not Lowest Listings'}. ${manualCount} manually verified ${manualCount === 1 ? 'listing was' : 'listings were'} entered by you and not checked live by PokeScan.`
      : guideCount > 0
        ? 'Cardmarket Price Guide values are not Lowest Listings. They can cover any condition and any language.'
        : manualCount > 0
          ? 'All references are manually verified listings entered by you. PokeScan did not check them live.'
          : '';

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:py-10">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="eyebrow">Buying list</p>
          <h1 className="mt-1.5 text-2xl font-bold tracking-tight text-white sm:text-3xl">Cards to buy</h1>
          <p className="mt-2 max-w-2xl text-sm text-ink-300">
            Add cards from a scan result. The list stays in this browser. Cardmarket guide lows and manually verified
            listings stay separate.
          </p>
        </div>
        {items.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="chip">
              {summary.cardCount} {summary.cardCount === 1 ? 'card' : 'cards'}
            </span>
            <button
              type="button"
              className="btn-secondary shrink-0"
              onClick={handleExport}
              data-testid="buying-list-export"
            >
              <Download size={16} />
              Export CSV
            </button>
            <button
              type="button"
              className="btn-primary shrink-0"
              onClick={onScan}
              data-testid="buying-list-scan-next"
            >
              <ScanLine size={17} />
              Scan Next Card
            </button>
          </div>
        )}
      </div>

      {exportStatus && (
        <p
          role="status"
          className="mb-4 rounded-xl border border-accent-500/25 bg-accent-500/[0.07] px-4 py-3 text-sm text-accent-200"
          data-testid="export-status"
        >
          {exportStatus}
        </p>
      )}

      {error && (
        <div role="alert" className="mb-4 rounded-xl border border-amber-400/25 bg-amber-400/10 px-4 py-3 text-sm text-amber-200">
          {error}
        </div>
      )}

      {loading ? (
        <div className="panel flex items-center justify-center gap-2 p-10 text-sm text-ink-300">
          <Loader2 size={17} className="animate-spin text-accent-400" />
          Loading your buying list…
        </div>
      ) : items.length === 0 ? (
        <div className="panel flex flex-col items-center px-6 py-14 text-center">
          <span className="flex h-14 w-14 items-center justify-center rounded-2xl border border-ink-600 bg-ink-800 text-ink-300">
            <ShoppingCart size={24} />
          </span>
          <h2 className="mt-5 text-lg font-semibold text-white">Your buying list is empty</h2>
          <p className="mt-2 max-w-md text-sm leading-relaxed text-ink-400">
            Scan a card, check its identity and price, then press Add to buying list on the result page. You can add
            as many cards as you need and edit each one later.
          </p>
          <button type="button" className="btn-primary mt-6" onClick={onScan}>
            <ScanLine size={17} />
            Scan a card
          </button>
        </div>
      ) : (
        <div className="space-y-5">
          <section className="panel p-5 sm:p-6" aria-label="Buying list totals">
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
              <div>
                <p className="label">Number of cards</p>
                <p className="num text-2xl font-extrabold tracking-tight text-white" data-testid="list-total-cards">
                  {summary.cardCount}
                </p>
              </div>
              <div>
                <p className="label">Total reference value</p>
                <p className="num text-2xl font-extrabold tracking-tight text-white" data-testid="list-total-reference">
                  {formatEur(summary.totalReferenceEur)}
                </p>
              </div>
              <div>
                <p className="label">Total purchase cost</p>
                <p className="num text-2xl font-extrabold tracking-tight text-accent-300" data-testid="list-total-buying">
                  {formatEur(summary.totalBuyingEur)}
                </p>
              </div>
              <div>
                <p className="label">Total potential difference</p>
                <p className="num text-2xl font-extrabold tracking-tight text-accent-300" data-testid="list-total-savings">
                  {formatEur(summary.totalSavingsEur)}
                </p>
              </div>
            </div>
            <p className="mt-4 border-t border-ink-700/60 pt-3 text-xs leading-relaxed text-ink-400">
              Total potential difference = total reference value − total purchase cost. It is not a guaranteed saving.
            </p>
            {referenceNote && (
              <p
                className={`mt-2 flex items-start gap-2 text-xs leading-relaxed ${
                  guideCount > 0 ? 'text-amber-200/85' : 'text-ink-300'
                }`}
              >
                <Info size={14} className="mt-0.5 shrink-0" />
                <span>{referenceNote}</span>
              </p>
            )}
          </section>

          <section className="panel p-4 sm:p-5" aria-label="Filter and sort buying list" data-testid="buying-list-filters">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-white">Filter and sort</h2>
                <p className="mt-0.5 text-xs text-ink-400">
                  Showing {visibleItems.length} of {items.length} {items.length === 1 ? 'card' : 'cards'}.
                  {hasActiveFilters ? ' Totals below still cover the full list.' : ''}
                </p>
              </div>
              <button
                type="button"
                className="btn-ghost px-2.5 py-1.5 text-xs text-ink-300"
                onClick={clearFilters}
                disabled={!hasActiveFilters}
                data-testid="clear-filters"
              >
                <X size={14} />
                Clear filters
              </button>
            </div>
            <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
              <div>
                <label htmlFor="filter-language" className="label">
                  Language
                </label>
                <select
                  id="filter-language"
                  className="field"
                  value={filters.language}
                  onChange={(event) => setFilters((previous) => ({ ...previous, language: event.target.value }))}
                  data-testid="filter-language"
                >
                  <option value="">All languages</option>
                  {filterOptions.languages.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="filter-expansion" className="label">
                  Expansion
                </label>
                <select
                  id="filter-expansion"
                  className="field"
                  value={filters.expansion}
                  onChange={(event) => setFilters((previous) => ({ ...previous, expansion: event.target.value }))}
                  data-testid="filter-expansion"
                >
                  <option value="">All expansions</option>
                  {filterOptions.expansions.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="filter-condition" className="label">
                  Condition
                </label>
                <select
                  id="filter-condition"
                  className="field"
                  value={filters.condition}
                  onChange={(event) => setFilters((previous) => ({ ...previous, condition: event.target.value }))}
                  data-testid="filter-condition"
                >
                  <option value="">All conditions</option>
                  {filterOptions.conditions.map((option) => (
                    <option key={option.value} value={option.value}>
                      {CONDITION_BY_CODE[option.value as ConditionCode]?.label ?? option.label} ({option.value})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="filter-variant" className="label">
                  Card variant
                </label>
                <select
                  id="filter-variant"
                  className="field"
                  value={filters.variant}
                  onChange={(event) => setFilters((previous) => ({ ...previous, variant: event.target.value }))}
                  data-testid="filter-variant"
                >
                  <option value="">All variants</option>
                  {filterOptions.variants.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="filter-price-source" className="label">
                  Price source
                </label>
                <select
                  id="filter-price-source"
                  className="field"
                  value={filters.priceSource}
                  onChange={(event) =>
                    setFilters((previous) => ({
                      ...previous,
                      priceSource: event.target.value as BuyingListFilters['priceSource'],
                    }))
                  }
                  data-testid="filter-price-source"
                >
                  <option value="all">All price sources</option>
                  <option value="guide">Cardmarket Price Guide</option>
                  <option value="manual">Manual verified listing</option>
                  <option value="missing">Cards with missing prices</option>
                </select>
              </div>
              <div>
                <label htmlFor="sort-buying-list" className="label">
                  Sort by
                </label>
                <select
                  id="sort-buying-list"
                  className="field"
                  value={sort}
                  onChange={(event) => setSort(event.target.value as BuyingListSort)}
                  data-testid="sort-buying-list"
                >
                  <option value="recent">Recently scanned</option>
                  <option value="buying-asc">Lowest buying price</option>
                  <option value="buying-desc">Highest buying price</option>
                  <option value="name">Card name</option>
                  <option value="set">Set</option>
                </select>
              </div>
            </div>
          </section>

          {visibleItems.length === 0 ? (
            <div className="panel flex flex-col items-center px-6 py-10 text-center" data-testid="filters-empty">
              <p className="font-semibold text-white">No cards match these filters</p>
              <p className="mt-1 max-w-md text-sm text-ink-400">
                Clear the filters to see all cards in your buying list.
              </p>
              <button type="button" className="btn-secondary mt-4" onClick={clearFilters}>
                Clear filters
              </button>
            </div>
          ) : (
          <div className="space-y-3">
            {visibleItems.map((item) => {
              const condition = CONDITION_BY_CODE[item.condition];
              const busy = busyId === item.id;
              const editing = editingId === item.id;
              return (
                <article key={item.id} className="panel p-4 sm:p-5" data-testid="buying-list-row">
                  <div className="flex gap-4">
                    <img
                      src={item.imageDataUrl}
                      alt={`Photo of ${item.card.name}`}
                      className="aspect-[63/88] w-16 shrink-0 self-start rounded-lg bg-ink-800 object-cover sm:w-20"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                        <div className="min-w-0">
                          <h2 className="truncate text-base font-bold tracking-tight text-white sm:text-lg">
                            {item.card.name}
                          </h2>
                          <p className="mt-0.5 text-xs text-ink-300 sm:text-sm">
                            {item.card.setName} · {numberText(item)} · {item.card.languageLabel}
                          </p>
                        </div>
                        <div className="text-left sm:text-right">
                          <p
                            className="num text-xl font-extrabold tracking-tight text-white sm:text-2xl"
                            data-testid="buying-list-final"
                          >
                            {formatEur(item.buyingPriceEur)}
                          </p>
                          <p className="num mt-0.5 text-[11px] text-ink-400">
                            {formatPercent(item.percentage)} of {formatEur(item.reference.amountEur)}
                          </p>
                        </div>
                      </div>

                      <div className="mt-3 flex flex-wrap gap-1.5">
                        <span className="chip">{item.card.variantLabel}</span>
                        <span className="chip">
                          {condition ? `${condition.label} (${item.condition})` : item.condition}
                        </span>
                        <span
                          className={`chip ${
                            item.reference.isExact
                              ? 'border-accent-500/30 bg-accent-500/10 text-accent-300'
                              : 'border-amber-400/30 bg-amber-400/10 text-amber-300'
                          }`}
                        >
                          {priceReferenceBadge(item.reference)}
                        </span>
                      </div>

                      <div className="mt-3 grid gap-x-6 gap-y-2 border-t border-ink-700/60 pt-3 text-xs text-ink-400 sm:grid-cols-2">
                        <p
                          className={`font-bold uppercase tracking-wide sm:col-span-2 ${
                            item.reference.isExact ? 'text-accent-300' : 'text-amber-300'
                          }`}
                          data-testid="buying-list-reference-label"
                        >
                          {priceReferenceLabel(item.reference)}
                        </p>
                        <p>
                          <span className="font-semibold uppercase tracking-wider text-ink-400">Reference price</span>
                          <span className="mt-0.5 block text-sm font-semibold text-ink-100">
                            {formatEur(item.reference.amountEur)}{' '}
                            <span className="font-normal text-ink-400">
                              · {item.reference.isExact ? 'manually verified by you' : 'Price Guide value, not Lowest Listing'}
                            </span>
                          </span>
                        </p>
                        <p>
                          <span className="font-semibold uppercase tracking-wider text-ink-400">Buying percentage</span>
                          <span className="num mt-0.5 block text-sm font-semibold text-ink-100">
                            {formatPercent(item.percentage)}
                          </span>
                        </p>
                        <p className="sm:col-span-2">
                          <span className="font-semibold uppercase tracking-wider text-ink-400">Price source</span>
                          <span className="mt-0.5 block text-sm font-semibold text-ink-100">
                            {item.reference.source}
                          </span>
                          {item.reference.updatedAt && (
                            <span className="mt-0.5 block">
                              {item.reference.kind === 'manual' ? 'Verified' : 'Guide updated'}{' '}
                              {formatDateTime(item.reference.updatedAt)}
                            </span>
                          )}
                        </p>
                      </div>

                      {!editing && (
                        <div className="mt-3 flex flex-wrap justify-end gap-2 border-t border-ink-700/60 pt-3">
                          <button
                            type="button"
                            className="btn-ghost px-2.5 py-1.5 text-xs text-ink-300 hover:text-white"
                            onClick={() => startEdit(item)}
                            aria-label={`Edit ${item.card.name}`}
                            data-testid="buying-list-edit"
                          >
                            <Pencil size={14} />
                            Edit
                          </button>
                          <button
                            type="button"
                            className="btn-ghost px-2.5 py-1.5 text-xs text-ink-400 hover:text-rose-200"
                            onClick={() => void handleRemove(item)}
                            disabled={busy}
                            aria-label={`Remove ${item.card.name} from the buying list`}
                            data-testid="buying-list-remove"
                          >
                            {busy ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
                            Remove
                          </button>
                        </div>
                      )}

                      {editing && editingItem && (
                        <form
                          onSubmit={handleSaveEdit}
                          className="mt-4 space-y-4 border-t border-ink-700/60 pt-4"
                          data-testid="buying-list-edit-form"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <p className="text-sm font-semibold text-white">Edit this card</p>
                            <button
                              type="button"
                              className="btn-ghost px-2 py-1 text-xs text-ink-400"
                              onClick={cancelEdit}
                              aria-label="Close edit form"
                            >
                              <X size={14} />
                              Close
                            </button>
                          </div>

                          <div className="grid gap-3 sm:grid-cols-3">
                            <div>
                              <label htmlFor={`edit-condition-${item.id}`} className="label">
                                Condition
                              </label>
                              <select
                                id={`edit-condition-${item.id}`}
                                className="field"
                                value={editCondition}
                                onChange={(event) => {
                                  const next = event.target.value as ConditionCode;
                                  setEditCondition(next);
                                  setEditError(null);
                                  // A manual listing is condition-specific. Never reuse an old condition price.
                                  if (editingItem && editKind === 'manual' && next !== editingItem.condition) {
                                    setEditAmount('');
                                  }
                                }}
                                data-testid="edit-condition"
                              >
                                {conditionOptionsFor(editCondition).map((option) => (
                                  <option key={option.code} value={option.code}>
                                    {option.code} · {option.label}
                                  </option>
                                ))}
                              </select>
                            </div>
                            <div>
                              <label htmlFor={`edit-kind-${item.id}`} className="label">
                                Reference source
                              </label>
                              <select
                                id={`edit-kind-${item.id}`}
                                className="field"
                                value={editKind}
                                onChange={(event) => {
                                  const next = event.target.value as 'guide' | 'manual';
                                  setEditKind(next);
                                  if (next === 'guide') {
                                    setEditAmount(savedGuideAmount(item) != null ? String(savedGuideAmount(item)) : '');
                                  } else {
                                    // Keep a current manual price only when the condition is unchanged.
                                    const keepCurrent =
                                      item.reference.kind === 'manual' && editCondition === item.condition;
                                    setEditAmount(keepCurrent ? String(item.reference.amountEur) : '');
                                  }
                                  setEditError(null);
                                }}
                                data-testid="edit-reference-kind"
                              >
                                <option value="guide" disabled={savedGuideAmount(item) == null}>
                                  {item.guideTrend != null
                                    ? `Cardmarket Price Guide trend (${formatEur(item.guideTrend)})`
                                    : item.guideLow != null
                                      ? `Cardmarket guide low — not Lowest Listing (${formatEur(item.guideLow)})`
                                      : 'Cardmarket Price Guide — not available'}
                                </option>
                                <option value="manual">{MANUAL_VERIFIED_LABEL} — entered by you</option>
                              </select>
                            </div>
                            <div>
                              <label htmlFor={`edit-amount-${item.id}`} className="label">
                                Reference price (EUR)
                              </label>
                              <div className="relative">
                                <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-ink-400">
                                  €
                                </span>
                                <input
                                  id={`edit-amount-${item.id}`}
                                  className="field pl-7 num disabled:cursor-not-allowed disabled:opacity-60"
                                  inputMode="decimal"
                                  value={
                                    editKind === 'guide'
                                      ? savedGuideAmount(item) != null
                                        ? String(savedGuideAmount(item))
                                        : ''
                                      : editAmount
                                  }
                                  onChange={(event) => setEditAmount(event.target.value)}
                                  disabled={editKind === 'guide'}
                                  placeholder="Verified listing, e.g. 124.99"
                                  autoComplete="off"
                                  data-testid="edit-reference-amount"
                                />
                              </div>
                            </div>
                          </div>

                          {editConditionChanged && editingItem && (
                            <p
                              role="note"
                              className={`rounded-lg border px-3 py-2 text-xs leading-relaxed ${
                                editKind === 'manual'
                                  ? 'border-amber-400/25 bg-amber-400/10 text-amber-200'
                                  : 'border-ink-700 bg-ink-950/40 text-ink-400'
                              }`}
                              data-testid="edit-condition-note"
                            >
                              {editKind === 'manual'
                                ? `Condition changed from ${editingItem.condition} to ${editCondition}. The old manually verified price was cleared. Enter the Cardmarket lowest listing for ${editCondition} again.`
                                : `Condition changed from ${editingItem.condition} to ${editCondition}. The Cardmarket Price Guide value has no condition filter; it is still not a Lowest Listing.`}
                            </p>
                          )}

                          <div>
                            <label htmlFor={`edit-percentage-${item.id}`} className="label">
                              Buying percentage
                            </label>
                            <div className="flex flex-wrap items-center gap-2">
                              {PRESETS.map((preset) => {
                                const active = editPercentValue === preset;
                                return (
                                  <button
                                    key={preset}
                                    type="button"
                                    aria-pressed={active}
                                    onClick={() => setEditPercentage(String(preset))}
                                    data-testid={`edit-percent-${preset}`}
                                    className={`num rounded-lg border px-3 py-2 text-xs font-bold transition-colors ${
                                      active
                                        ? 'border-accent-400 bg-accent-400 text-ink-950'
                                        : 'border-ink-600 bg-ink-900/60 text-ink-100 hover:border-ink-400 hover:bg-ink-700'
                                    }`}
                                  >
                                    {preset}%
                                  </button>
                                );
                              })}
                              <div className="relative w-28">
                                <input
                                  id={`edit-percentage-${item.id}`}
                                  className="field num py-2 pr-7"
                                  inputMode="decimal"
                                  value={editPercentage}
                                  onChange={(event) => {
                                    setEditPercentage(event.target.value);
                                    setEditError(null);
                                  }}
                                  autoComplete="off"
                                  data-testid="edit-percentage"
                                />
                                <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-sm text-ink-400">
                                  %
                                </span>
                              </div>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-ink-700 bg-ink-950/40 p-3">
                            <div>
                              <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-400">
                                Updated buying price
                              </p>
                              <p
                                className={`num mt-1 text-2xl font-extrabold tracking-tight ${
                                  editBuyingPreview != null ? 'text-white' : 'text-ink-500'
                                }`}
                                data-testid="edit-final-preview"
                              >
                                {editBuyingPreview != null ? formatEur(editBuyingPreview) : '—'}
                              </p>
                            </div>
                            <div className="flex flex-wrap gap-2">
                              <button type="button" className="btn-ghost" onClick={cancelEdit} data-testid="edit-cancel">
                                Cancel
                              </button>
                              <button type="submit" className="btn-primary" disabled={savingEdit} data-testid="edit-save">
                                {savingEdit ? <Loader2 size={16} className="animate-spin" /> : <Check size={16} />}
                                {savingEdit ? 'Saving…' : 'Save changes'}
                              </button>
                            </div>
                          </div>

                          {editError && (
                            <p
                              role="alert"
                              className="rounded-lg border border-amber-400/25 bg-amber-400/10 px-3 py-2 text-xs leading-relaxed text-amber-200"
                            >
                              {editError}
                            </p>
                          )}

                          <p className="flex items-start gap-2 text-[11px] leading-relaxed text-ink-400">
                            <AlertTriangle size={13} className="mt-0.5 shrink-0 text-ink-400" />
                            <span>
                              Cardmarket Price Guide values are never Lowest Listings. A manually verified listing is
                              used only because you checked it and entered it. PokeScan does not verify it live. If you
                              change the condition of a manual listing, enter the price for the new condition. If you
                              change condition on a Price Guide value, it still has no condition filter.
                            </span>
                          </p>
                        </form>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
          )}

          <div className="flex flex-col items-center gap-2 pt-2 text-center">
            <button type="button" className="btn-secondary" onClick={onScan}>
              <ScanLine size={16} />
              Scan Next Card
            </button>
            <p className="text-xs text-ink-400">Stored only in this browser with IndexedDB.</p>
          </div>
        </div>
      )}
    </div>
  );
}
