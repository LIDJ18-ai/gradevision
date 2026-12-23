import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  History,
  Loader2,
  Pencil,
  ScanLine,
  Search,
  ShoppingCart,
  Trash2,
  X,
} from 'lucide-react';
import type { IdentifiedCard, LanguageCode, ScanRecord } from '@/types';
import type { CollectionEntry } from '@/lib/collection';
import { CONDITION_BY_CODE, LANGUAGES, languageLabel } from '@/data/languages';
import { cardNumberLabel, formatDateTime, formatEur, formatPercent, formatSek } from '@/lib/format';
import { clearScans, deleteScan, listScans } from '@/lib/history';
import { priceReferenceBadge, priceReferenceLabel } from '@/lib/pricing';
import {
  buildCollectionEntry,
  clearCollection,
  countCollection,
  deleteCollectionEntry,
  listCollection,
  putCollectionEntry,
} from '@/lib/collection';
import { pickDefaultVariant } from '@/lib/bulkScan';
import {
  defaultRarityLabel,
  finishChoiceForCard,
  finishDisplayLabel,
  finishOptionsForCard,
  matchingVariantForCorrection,
  normalizeRarityLabel,
  rarityOptionsForCard,
} from '@/lib/cardAttributes';
import { enrichCardWithCardmarket } from '@/lib/cardmarketEnrich';
import { searchCatalogueManual } from '@/lib/identify';
import { listPhotoJobs, summarizeQueue } from '@/lib/photoQueue';
import {
  cartDraftFromCollectionEntry,
  correctCartItemCard,
  listCartItems,
  replaceCartItems,
  setCartItemRarity,
  setCartItemVariant,
} from '@/lib/cart';
import { exactCardImageBase } from '@/lib/cardImage';
import CardImage from '@/components/CardImage';
import AddToCartDialog from '@/components/AddToCartDialog';

interface HistoryPageProps {
  onScan: () => void;
}

const SEARCHABLE_LANGUAGES = LANGUAGES.filter((language) => language.tcgdex != null);

function confidenceChip(entry: CollectionEntry) {
  if (entry.confidence === 'verified') {
    return (
      <span className="chip border-accent-500/40 bg-accent-500/10 text-accent-300" data-testid="collection-confidence">
        <CheckCircle2 size={12} /> Verified exact printing
      </span>
    );
  }
  if (entry.confidence === 'confirmed') {
    return (
      <span className="chip border-sky-400/40 bg-sky-400/10 text-sky-200" data-testid="collection-confidence">
        <CheckCircle2 size={12} /> Confirmed by you
      </span>
    );
  }
  return (
    <span className="chip border-amber-400/45 bg-amber-400/10 text-amber-200" data-testid="collection-confidence">
      <AlertTriangle size={12} /> Uncertain · check the number
    </span>
  );
}

function CollectionEntryCard({
  entry,
  busy,
  correcting,
  onToggleCorrect,
  onDelete,
  onCorrect,
  onAttributesChange,
}: {
  entry: CollectionEntry;
  busy: boolean;
  correcting: boolean;
  onToggleCorrect: () => void;
  onDelete: () => void;
  onCorrect: (candidate: IdentifiedCard) => Promise<void>;
  onAttributesChange: (variantId: string, rarityLabel: string | null) => Promise<void>;
}) {
  const finishOptions = finishOptionsForCard(entry.card);
  if (!finishOptions.some((option) => option.value === entry.variantId)) {
    finishOptions.splice(1, 0, {
      value: entry.variantId,
      label: finishDisplayLabel(entry.variantLabel),
      finish: null,
      exact: false,
    });
  }
  const rarityOptions = rarityOptionsForCard(entry.card);
  const rarityValue = entry.rarityLabel ?? 'Not selected';
  if (!rarityOptions.includes(rarityValue)) rarityOptions.splice(1, 0, rarityValue);
  const [attrBusy, setAttrBusy] = useState(false);
  const [query, setQuery] = useState('');
  const [number, setNumber] = useState('');
  const [language, setLanguage] = useState<LanguageCode>(entry.language ?? 'en');
  const [results, setResults] = useState<IdentifiedCard[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [correctingBusy, setCorrectingBusy] = useState(false);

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
    setCorrectingBusy(true);
    try {
      await onCorrect(candidate);
      setResults([]);
    } finally {
      setCorrectingBusy(false);
    }
  };

  return (
    <article className="panel p-4 sm:p-5" data-testid="collection-row">
      <div className="flex gap-4">
        <div className="w-16 shrink-0 self-start sm:w-20">
          <CardImage imageBase={exactCardImageBase(entry.card)} alt={entry.card.name} size="low" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
            <div className="min-w-0">
              <h3 className="truncate text-base font-bold tracking-tight text-white" data-testid="collection-name">
                {entry.card.name}
              </h3>
              <p className="mt-0.5 text-xs text-ink-300 sm:text-sm">
                {entry.card.setName} · {cardNumberLabel(entry.card.localId, entry.card.setOfficial, entry.card.setTotal)} ·{' '}
                {languageLabel(entry.language)}
              </p>
            </div>
            <div className="text-left sm:text-right">
              {entry.price ? (
                <>
                  <p className="num text-xl font-extrabold tracking-tight text-white" data-testid="collection-price">
                    {formatEur(entry.price.amountEur)}
                  </p>
                  <p className="text-[10px] text-ink-400">{entry.price.label} · not Lowest Listing</p>
                </>
              ) : (
                <p className="text-[11px] text-amber-200" data-testid="collection-no-price">
                  {entry.confidence === 'uncertain'
                    ? 'No price until the printing is confirmed'
                    : 'No verified price available'}
                </p>
              )}
            </div>
          </div>

          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            {confidenceChip(entry)}
            <span className="chip" data-testid="collection-finish-label">{finishDisplayLabel(entry.variantLabel)}</span>
            <span className="chip" data-testid="collection-rarity-label">{entry.rarityLabel ?? 'Rarity not selected'}</span>
            <span className="chip">{CONDITION_BY_CODE[entry.condition]?.label ?? entry.condition}</span>
          </div>

          {entry.price && (
            <p className="mt-2 text-[10px] leading-relaxed text-ink-500" data-testid="collection-price-source">
              {entry.price.source}
              {entry.price.updatedAt ? ` · updated ${formatDateTime(entry.price.updatedAt)}` : ''}. The free guide does
              not separate language or condition.
            </p>
          )}
          {entry.note && <p className="mt-1.5 text-[11px] leading-relaxed text-ink-400">{entry.note}</p>}

          <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-ink-700/60 pt-3">
            <p className="mr-auto text-[10px] text-ink-500">Captured {formatDateTime(entry.capturedAt)}</p>
            {cartDraftFromCollectionEntry(entry) && (
              <AddToCartDialog
                draft={cartDraftFromCollectionEntry(entry)!}
                label="Add to cart"
                className="btn-primary min-h-[44px] px-3 text-xs"
                testId={`collection-add-to-cart-${entry.id}`}
              />
            )}
            <button
              type="button"
              className="btn-secondary min-h-[44px] px-3 text-xs"
              onClick={onToggleCorrect}
              data-testid="collection-correct"
            >
              {correcting ? <X size={14} /> : <Pencil size={14} />}
              {correcting ? 'Close' : 'Correct card'}
            </button>
            <button
              type="button"
              className="btn-ghost min-h-[44px] px-3 text-xs text-ink-400 hover:text-rose-200"
              onClick={onDelete}
              disabled={busy}
              data-testid="collection-delete"
              aria-label={`Remove ${entry.card.name} from your collection`}
            >
              {busy ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
              Remove
            </button>
          </div>

          {correcting && (
            <div className="mt-3 rounded-xl border border-ink-700 bg-ink-950/60 p-3" data-testid="collection-correct-panel">
              <p className="text-xs font-semibold text-white">Finish and rarity (separate)</p>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                <label className="block text-[10px] font-semibold uppercase tracking-wide text-ink-400">
                  Finish / Variant
                  <select
                    className="field mt-1 h-11 w-full text-xs"
                    value={entry.variantId}
                    onChange={(event) => {
                      const value = event.target.value;
                      setAttrBusy(true);
                      void onAttributesChange(value, entry.rarityLabel ?? null).finally(() => setAttrBusy(false));
                    }}
                    disabled={attrBusy || correctingBusy}
                    data-testid="collection-finish-select"
                  >
                    {finishOptions.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block text-[10px] font-semibold uppercase tracking-wide text-ink-400">
                  Rarity
                  <select
                    className="field mt-1 h-11 w-full text-xs"
                    value={rarityValue}
                    onChange={(event) => {
                      const value = event.target.value === 'Not selected' ? null : event.target.value;
                      setAttrBusy(true);
                      void onAttributesChange(entry.variantId, value).finally(() => setAttrBusy(false));
                    }}
                    disabled={attrBusy || correctingBusy}
                    data-testid="collection-rarity-select"
                  >
                    {rarityOptions.map((option) => (
                      <option key={option} value={option}>
                        {option}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <p className="mt-3 text-xs font-semibold text-white">Find the correct printing</p>
              <div className="mt-2 grid gap-2 sm:grid-cols-[1fr_6rem_7.5rem_auto]">
                <input
                  className="field h-9 text-xs"
                  placeholder="Card name"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  data-testid="collection-search-name"
                />
                <input
                  className="field h-9 text-xs"
                  placeholder="Number"
                  value={number}
                  onChange={(event) => setNumber(event.target.value)}
                  data-testid="collection-search-number"
                />
                <select
                  className="field h-9 text-xs"
                  value={language}
                  onChange={(event) => setLanguage(event.target.value as LanguageCode)}
                  aria-label="Catalogue language"
                >
                  {SEARCHABLE_LANGUAGES.map((item) => (
                    <option key={item.code} value={item.code}>
                      {item.label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn-secondary h-9 px-3 text-xs"
                  onClick={() => void runSearch()}
                  disabled={searching}
                  data-testid="collection-search-run"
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
                      disabled={correctingBusy}
                      data-testid={`collection-search-result-${result.id}`}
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
                      {correctingBusy && <Loader2 size={14} className="animate-spin text-accent-300" />}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </article>
  );
}

export default function HistoryPage({ onScan }: HistoryPageProps) {
  const [records, setRecords] = useState<ScanRecord[]>([]);
  const [collection, setCollection] = useState<CollectionEntry[]>([]);
  const [needsReviewCount, setNeedsReviewCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);
  const [clearingCollection, setClearingCollection] = useState(false);
  const [collectionSearch, setCollectionSearch] = useState('');
  const [historySearch, setHistorySearch] = useState('');
  const [correctingId, setCorrectingId] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const [scans, entries, jobs] = await Promise.all([listScans(), listCollection(), listPhotoJobs()]);
      setRecords(scans);
      setCollection(entries);
      setNeedsReviewCount(summarizeQueue(jobs).cardsNeedsReview);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Scan history could not be loaded.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const handleDelete = async (record: ScanRecord) => {
    if (!window.confirm(`Delete ${record.card.name} from your history?`)) return;
    setBusyId(record.id);
    setError(null);
    try {
      await deleteScan(record.id);
      setRecords((previous) => previous.filter((item) => item.id !== record.id));
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : 'The scan could not be deleted.');
    } finally {
      setBusyId(null);
    }
  };

  const handleClear = async () => {
    if (records.length === 0) return;
    if (!window.confirm(`Clear all ${records.length} saved ${records.length === 1 ? 'scan' : 'scans'}? This cannot be undone.`)) {
      return;
    }
    setClearing(true);
    setError(null);
    try {
      await clearScans();
      setRecords([]);
    } catch (clearError) {
      setError(clearError instanceof Error ? clearError.message : 'The history could not be cleared.');
    } finally {
      setClearing(false);
    }
  };

  const handleDeleteCollection = async (entry: CollectionEntry) => {
    if (!window.confirm(`Remove ${entry.card.name} from your collection?`)) return;
    setBusyId(entry.id);
    setError(null);
    try {
      await deleteCollectionEntry(entry.id);
      setCollection((previous) => previous.filter((item) => item.id !== entry.id));
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : 'The card could not be removed.');
    } finally {
      setBusyId(null);
    }
  };

  const handleClearCollection = async () => {
    if (collection.length === 0) return;
    if (!window.confirm(`Remove all ${collection.length} cards from your collection? This cannot be undone.`)) return;
    setClearingCollection(true);
    setError(null);
    try {
      await clearCollection();
      setCollection([]);
    } catch (clearError) {
      setError(clearError instanceof Error ? clearError.message : 'The collection could not be cleared.');
    } finally {
      setClearingCollection(false);
    }
  };

  const handleCorrectCollection = async (entry: CollectionEntry, candidate: IdentifiedCard) => {
    setError(null);
    try {
      let enriched = candidate;
      if (!candidate.variants.some((variant) => variant.cardmarketGuide)) {
        try {
          enriched = await enrichCardWithCardmarket(candidate);
        } catch {
          // Correction works without a price.
        }
      }
      const previousKeySuffix = entry.card.key;
      const fingerprint =
        previousKeySuffix && entry.fingerprint.endsWith(previousKeySuffix)
          ? `${entry.fingerprint.slice(0, entry.fingerprint.length - previousKeySuffix.length)}${enriched.key}`
          : entry.fingerprint;
      const keptFinish = matchingVariantForCorrection(entry.variantId, entry.variantLabel, enriched);
      const updated: CollectionEntry = buildCollectionEntry({
        id: entry.id,
        createdAt: entry.createdAt,
        capturedAt: entry.capturedAt,
        source: entry.source,
        photoJobId: entry.photoJobId,
        cardIndex: entry.cardIndex,
        fingerprint,
        confidence: 'confirmed',
        card: enriched,
        variant: pickDefaultVariant(enriched, null) ?? enriched.variants[0] ?? null,
        variantId: keptFinish.variantId,
        variantLabel: keptFinish.label,
        rarityLabel: defaultRarityLabel(enriched),
        condition: entry.condition,
        imageDataUrl: entry.imageDataUrl,
        note: 'Corrected by you in History.',
      });
      await putCollectionEntry(updated);
      setCollection((previous) => previous.map((item) => (item.id === entry.id ? updated : item)));
      // Keep matching Cart lines consistent with this correction.
      try {
        const cartItems = await listCartItems();
        let changed = false;
        const nextCart = cartItems.map((item) => {
          const matches =
            item.sourceId === entry.id ||
            (entry.photoJobId != null && item.sourceId === entry.photoJobId && item.card.key === entry.card.key);
          if (!matches) return item;
          changed = true;
          return correctCartItemCard(item, enriched);
        });
        if (changed) await replaceCartItems(nextCart);
      } catch {
        // The History correction is saved. A Cart sync failure must not hide it.
      }
      setCorrectingId(null);
    } catch (correctError) {
      setError(correctError instanceof Error ? correctError.message : 'The card could not be corrected.');
    }
  };

  const handleCollectionAttributes = async (
    entry: CollectionEntry,
    variantId: string,
    rarityLabel: string | null
  ) => {
    setError(null);
    try {
      const updated = buildCollectionEntry({
        id: entry.id,
        createdAt: entry.createdAt,
        capturedAt: entry.capturedAt,
        source: entry.source,
        photoJobId: entry.photoJobId,
        cardIndex: entry.cardIndex,
        fingerprint: entry.fingerprint,
        confidence: entry.confidence,
        card: entry.card,
        variant: entry.card.variants[0] ?? null,
        variantId,
        variantLabel: finishChoiceForCard(entry.card, variantId, entry.variantLabel).label,
        rarityLabel: normalizeRarityLabel(rarityLabel),
        condition: entry.condition,
        imageDataUrl: entry.imageDataUrl,
        note: 'Finish or rarity updated by you in History.',
      });
      await putCollectionEntry(updated);
      setCollection((previous) => previous.map((item) => (item.id === entry.id ? updated : item)));
      // Keep matching Cart lines consistent without touching quantity or condition.
      try {
        const cartItems = await listCartItems();
        let next = cartItems;
        let changed = false;
        for (const item of cartItems) {
          const matches =
            item.sourceId === entry.id ||
            (entry.photoJobId != null && item.sourceId === entry.photoJobId && item.card.key === entry.card.key);
          if (!matches) continue;
          changed = true;
          if (variantId !== entry.variantId) next = setCartItemVariant(next, item.id, variantId);
          if (updated.rarityLabel !== entry.rarityLabel) next = setCartItemRarity(next, item.id, updated.rarityLabel);
        }
        if (changed && next !== cartItems) await replaceCartItems(next);
      } catch {
        // The History change is saved even if the Cart sync fails.
      }
    } catch (attributeError) {
      setError(attributeError instanceof Error ? attributeError.message : 'Finish or rarity could not be saved.');
    }
  };

  const collectionCounts = useMemo(() => countCollection(collection), [collection]);

  const visibleCollection = useMemo(() => {
    const query = collectionSearch.trim().toLowerCase();
    if (!query) return collection;
    return collection.filter((entry) =>
      `${entry.card.name} ${entry.card.setName} ${entry.card.localId} ${entry.language} ${entry.variantLabel}`
        .toLowerCase()
        .includes(query)
    );
  }, [collection, collectionSearch]);

  const visibleRecords = useMemo(() => {
    const query = historySearch.trim().toLowerCase();
    if (!query) return records;
    return records.filter((record) =>
      `${record.card.name} ${record.card.setName} ${record.card.localId} ${record.card.languageLabel} ${record.card.variantLabel}`
        .toLowerCase()
        .includes(query)
    );
  }, [records, historySearch]);

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:py-10">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="eyebrow">Personal collection</p>
          <h1 className="mt-1.5 text-2xl font-bold tracking-tight text-white sm:text-3xl">Collection and history</h1>
          <p className="mt-2 max-w-2xl text-sm text-ink-300">
            Saved only in this browser with IndexedDB. No account, no cloud sync. Removing a card here does not affect
            Cardmarket.
          </p>
        </div>
        <button type="button" className="btn-primary min-h-[48px] px-5" onClick={onScan} data-testid="history-scan-next">
          <ScanLine size={17} />
          Photograph a card
        </button>
      </div>

      {error && (
        <div role="alert" className="mb-4 rounded-xl border border-amber-400/25 bg-amber-400/10 px-4 py-3 text-sm text-amber-200">
          {error}
        </div>
      )}

      <section aria-label="My collection" data-testid="collection-section">
        <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold tracking-tight text-white">My collection</h2>
            <p className="mt-0.5 text-xs text-ink-400">
              Cards added by the photo scanner. Search, correct a wrong printing, or remove an incorrect entry.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <a href="#/cart" className="btn-primary min-h-[44px] px-3 text-xs" data-testid="collection-open-cart">
              <ShoppingCart size={14} /> Open cart
            </a>
            <span className="chip" data-testid="collection-count-total">{collectionCounts.total} cards</span>
            <span className="chip border-accent-500/35 bg-accent-500/10 text-accent-300">Verified {collectionCounts.verified}</span>
            <span className="chip border-amber-400/35 bg-amber-400/10 text-amber-200">Uncertain {collectionCounts.uncertain}</span>
            {collectionCounts.confirmed > 0 && <span className="chip">Confirmed {collectionCounts.confirmed}</span>}
            <span className="chip border-rose-400/35 bg-rose-400/10 text-rose-200">Needs review {needsReviewCount}</span>
          </div>
        </div>

        <div className="mb-3 flex flex-wrap items-center gap-2">
          <div className="relative min-w-[200px] flex-1">
            <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-400" />
            <input
              className="field h-11 pl-9 text-sm"
              placeholder="Search your scanned cards by name, set or number"
              value={collectionSearch}
              onChange={(event) => setCollectionSearch(event.target.value)}
              data-testid="collection-search"
            />
          </div>
          <button
            type="button"
            className="btn-secondary min-h-[44px] px-3.5 py-2 text-xs"
            onClick={() => void handleClearCollection()}
            disabled={collection.length === 0 || clearingCollection || loading}
            data-testid="collection-clear"
          >
            {clearingCollection ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
            Clear collection
          </button>
        </div>

        {loading ? (
          <div className="panel flex items-center justify-center gap-2 p-10 text-sm text-ink-300">
            <Loader2 size={17} className="animate-spin text-accent-400" />
            Loading your local collection…
          </div>
        ) : collection.length === 0 ? (
          <div className="panel flex flex-col items-center px-6 py-10 text-center" data-testid="collection-empty">
            <span className="flex h-14 w-14 items-center justify-center rounded-2xl border border-ink-600 bg-ink-800 text-ink-300">
              <History size={24} />
            </span>
            <h3 className="mt-4 text-base font-semibold text-white">No cards in your collection yet</h3>
            <p className="mt-2 max-w-md text-sm leading-relaxed text-ink-400">
              Photograph a card on the Photo scan page. A verified exact printing is added here automatically. Uncertain
              cards stay in the photo queue until you confirm them.
            </p>
            <button type="button" className="btn-primary mt-5" onClick={onScan}>
              <ScanLine size={17} />
              Photograph a card
            </button>
          </div>
        ) : visibleCollection.length === 0 ? (
          <div className="panel p-8 text-center text-sm text-ink-300">
            No scanned card matches “{collectionSearch}”.
          </div>
        ) : (
          <div className="space-y-3">
            {visibleCollection.map((entry) => (
              <CollectionEntryCard
                key={entry.id}
                entry={entry}
                busy={busyId === entry.id}
                correcting={correctingId === entry.id}
                onToggleCorrect={() => setCorrectingId((current) => (current === entry.id ? null : entry.id))}
                onDelete={() => void handleDeleteCollection(entry)}
                onCorrect={(candidate) => handleCorrectCollection(entry, candidate)}
                onAttributesChange={(variantId, rarityLabel) => handleCollectionAttributes(entry, variantId, rarityLabel)}
              />
            ))}
          </div>
        )}
      </section>

      <section className="mt-10 border-t border-ink-800/70 pt-8" aria-label="Saved scan history" data-testid="scan-history-section">
        <div className="mb-4 flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="eyebrow">Price calculator history</p>
            <h2 className="mt-1 text-lg font-bold tracking-tight text-white sm:text-xl">Saved scans</h2>
            <p className="mt-1 max-w-2xl text-xs text-ink-400">
              Saved with a Cardmarket reference value and your buying percentage.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="chip">{records.length} {records.length === 1 ? 'scan' : 'scans'}</span>
            <button
              type="button"
              className="btn-secondary px-3.5 py-2 text-xs"
              onClick={() => void handleClear()}
              disabled={records.length === 0 || clearing || loading}
              data-testid="history-clear"
            >
              {clearing ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
              Clear history
            </button>
          </div>
        </div>

        <div className="relative mb-3 max-w-md">
          <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-400" />
          <input
            className="field h-11 pl-9 text-sm"
            placeholder="Search saved scans"
            value={historySearch}
            onChange={(event) => setHistorySearch(event.target.value)}
            data-testid="history-search"
          />
        </div>

        {loading ? (
          <div className="panel flex items-center justify-center gap-2 p-10 text-sm text-ink-300">
            <Loader2 size={17} className="animate-spin text-accent-400" />
            Loading local history…
          </div>
        ) : records.length === 0 ? (
          <div className="panel flex flex-col items-center px-6 py-10 text-center" data-testid="history-empty">
            <span className="flex h-14 w-14 items-center justify-center rounded-2xl border border-ink-600 bg-ink-800 text-ink-300">
              <History size={24} />
            </span>
            <h3 className="mt-4 text-base font-semibold text-white">No saved scans yet</h3>
            <p className="mt-2 max-w-md text-sm leading-relaxed text-ink-400">
              When you scan a card and save it with a valid reference price, PokeScan saves it here with the card image,
              price source and your chosen percentage.
            </p>
            <button type="button" className="btn-primary mt-5" onClick={onScan}>
              <ScanLine size={17} />
              Photograph a card
            </button>
          </div>
        ) : visibleRecords.length === 0 ? (
          <div className="panel p-8 text-center text-sm text-ink-300">No saved scan matches “{historySearch}”.</div>
        ) : (
          <div className="space-y-3">
            {visibleRecords.map((record) => {
              const condition = CONDITION_BY_CODE[record.condition];
              const busy = busyId === record.id;
              return (
                <article key={record.id} className="panel p-4 sm:p-5" data-testid="history-row">
                  <div className="flex gap-4">
                    <img
                      src={record.imageDataUrl}
                      alt={`Photo of ${record.card.name}`}
                      className="aspect-[63/88] w-16 shrink-0 self-start rounded-lg bg-ink-800 object-cover sm:w-20"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                        <div className="min-w-0">
                          <h3 className="truncate text-base font-bold tracking-tight text-white sm:text-lg">
                            {record.card.name}
                          </h3>
                          <p className="mt-0.5 truncate text-xs text-ink-300 sm:text-sm">
                            {record.card.setName} · {record.card.localId}
                            {record.card.setOfficial != null ? `/${record.card.setOfficial}` : ''} ·{' '}
                            {record.card.languageLabel}
                          </p>
                        </div>
                        <div className="text-left sm:text-right">
                          <p className="num text-xl font-extrabold tracking-tight text-white sm:text-2xl" data-testid="history-buying-price">
                            {formatEur(record.buyingPriceEur)}
                          </p>
                          <p className="num mt-0.5 text-[11px] text-ink-400">
                            {formatPercent(record.percentage)} of {formatEur(record.reference.amountEur)}
                          </p>
                          {record.sek && (
                            <p className="num mt-0.5 text-[11px] text-ink-400">≈ {formatSek(record.sek.buyingPriceSek)}</p>
                          )}
                        </div>
                      </div>

                      <div className="mt-3 flex flex-wrap gap-1.5">
                        <span className="chip">{record.card.variantLabel}</span>
                        <span className={`chip ${condition ? '' : 'text-amber-300'}`}>
                          {condition ? `${condition.label} (${record.condition})` : record.condition}
                        </span>
                        <span
                          className={`chip ${
                            record.reference.isExact
                              ? 'border-accent-500/30 bg-accent-500/10 text-accent-300'
                              : 'border-amber-400/30 bg-amber-400/10 text-amber-300'
                          }`}
                        >
                          {priceReferenceBadge(record.reference)}
                        </span>
                      </div>

                      <div className="mt-3 flex flex-wrap items-end justify-between gap-3 border-t border-ink-700/60 pt-3">
                        <p className="min-w-0 text-[11px] leading-relaxed text-ink-400">
                          <span
                            className={`mb-1 block text-[11px] font-bold uppercase tracking-wide ${
                              record.reference.isExact ? 'text-accent-300' : 'text-amber-300'
                            }`}
                          >
                            {priceReferenceLabel(record.reference)}
                          </span>
                          {record.reference.source}
                          {record.reference.updatedAt
                            ? ` · ${record.reference.isExact ? 'verified' : 'guide updated'} ${formatDateTime(record.reference.updatedAt)}`
                            : ''}
                          <span className="block">Saved {formatDateTime(record.savedAt)}</span>
                        </p>
                        <button
                          type="button"
                          className="btn-ghost shrink-0 px-2.5 py-1.5 text-xs text-ink-400 hover:text-rose-200"
                          onClick={() => void handleDelete(record)}
                          disabled={busy || clearing}
                          aria-label={`Delete ${record.card.name} from history`}
                          data-testid="history-delete"
                        >
                          {busy ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
                          Delete
                        </button>
                      </div>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
