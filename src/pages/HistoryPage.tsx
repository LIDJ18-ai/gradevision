import { useEffect, useState } from 'react';
import { History, Loader2, ScanLine, Trash2 } from 'lucide-react';
import type { ScanRecord } from '@/types';
import { CONDITION_BY_CODE } from '@/data/languages';
import { formatDateTime, formatEur, formatPercent, formatSek } from '@/lib/format';
import { clearScans, deleteScan, listScans } from '@/lib/history';
import {
  priceReferenceBadge,
  priceReferenceLabel,
} from '@/lib/pricing';

interface HistoryPageProps {
  onScan: () => void;
}

export default function HistoryPage({ onScan }: HistoryPageProps) {
  const [records, setRecords] = useState<ScanRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      setRecords(await listScans());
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

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:py-10">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="eyebrow">Personal history</p>
          <h1 className="mt-1.5 text-2xl font-bold tracking-tight text-white sm:text-3xl">Scan history</h1>
          <p className="mt-2 max-w-2xl text-sm text-ink-300">
            Saved only in this browser with IndexedDB. No account, no cloud sync. Deleting a scan here does not
            affect Cardmarket.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="chip">{records.length} {records.length === 1 ? 'scan' : 'scans'}</span>
          <button
            type="button"
            className="btn-secondary px-3.5 py-2 text-xs"
            onClick={() => void handleClear()}
            disabled={records.length === 0 || clearing || loading}
          >
            {clearing ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
            Clear history
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="mb-4 rounded-xl border border-amber-400/25 bg-amber-400/10 px-4 py-3 text-sm text-amber-200">
          {error}
        </div>
      )}

      {loading ? (
        <div className="panel flex items-center justify-center gap-2 p-10 text-sm text-ink-300">
          <Loader2 size={17} className="animate-spin text-accent-400" />
          Loading local history…
        </div>
      ) : records.length === 0 ? (
        <div className="panel flex flex-col items-center px-6 py-14 text-center">
          <span className="flex h-14 w-14 items-center justify-center rounded-2xl border border-ink-600 bg-ink-800 text-ink-300">
            <History size={24} />
          </span>
          <h2 className="mt-5 text-lg font-semibold text-white">No saved scans yet</h2>
          <p className="mt-2 max-w-md text-sm leading-relaxed text-ink-400">
            When you scan a card and get a valid reference price, PokeScan saves it here with the card image, price
            source and your chosen percentage.
          </p>
          <button type="button" className="btn-primary mt-6" onClick={onScan}>
            <ScanLine size={17} />
            Scan a card
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          {records.map((record) => {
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
                        <h2 className="truncate text-base font-bold tracking-tight text-white sm:text-lg">
                          {record.card.name}
                        </h2>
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
    </div>
  );
}
