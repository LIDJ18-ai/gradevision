import { AlertTriangle, CheckCircle2, ChevronRight, ImageOff, Loader2, RefreshCw } from 'lucide-react';
import type { RecentScanRecord } from '@/lib/recentScans';
import { recentScanStatusLabel } from '@/lib/recentScans';
import { RECENT_VISIBLE_LIMIT } from '@/lib/recentScans';
import { exactCardImageBase } from '@/lib/cardImage';
import { cardNumberLabel } from '@/lib/format';
import { languageLabel } from '@/data/languages';
import { finishDisplayLabel } from '@/lib/cardAttributes';
import CardImage from '@/components/CardImage';

function StatusChip({ status }: { status: RecentScanRecord['status'] }) {
  if (status === 'added') {
    return (
      <span className="chip border-accent-500/40 bg-accent-500/10 text-accent-300">
        <CheckCircle2 size={12} /> {recentScanStatusLabel(status)}
      </span>
    );
  }
  if (status === 'needs-review') {
    return (
      <span className="chip border-amber-400/45 bg-amber-400/10 text-amber-200">
        <AlertTriangle size={12} /> {recentScanStatusLabel(status)}
      </span>
    );
  }
  if (status === 'processing') {
    return (
      <span className="chip border-sky-400/40 bg-sky-400/10 text-sky-200">
        <Loader2 size={12} className="animate-spin" /> {recentScanStatusLabel(status)}
      </span>
    );
  }
  return (
    <span className="chip border-rose-400/45 bg-rose-400/10 text-rose-200">
      <AlertTriangle size={12} /> {recentScanStatusLabel(status)}
    </span>
  );
}

function actionLabel(record: RecentScanRecord): string {
  if (record.status === 'added') return 'Open in Cart';
  if (record.status === 'needs-review') return 'Review';
  if (record.status === 'failed') return 'View photo';
  return 'View progress';
}

/**
 * Recent Scans sits directly under the camera. Each photograph fingerprint
 * has at most one entry, and entries stay after they are added to Cart.
 */
export default function RecentScans({
  records,
  onOpen,
  onClear,
}: {
  records: RecentScanRecord[];
  onOpen: (record: RecentScanRecord) => void;
  onClear?: () => void;
}) {
  const visible = records.slice(0, RECENT_VISIBLE_LIMIT);
  const hidden = Math.max(0, records.length - visible.length);
  return (
    <section className="panel mt-4 p-3.5 sm:p-4" aria-label="Recent Scans" data-testid="recent-scans">
      <div className="mb-2.5 flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="eyebrow">Recent Scans</p>
          <h2 className="mt-0.5 text-base font-bold tracking-tight text-white">Scanned cards</h2>
        </div>
        <div className="flex items-center gap-1.5">
          <span className="chip" data-testid="recent-scans-count">
            {records.length} {records.length === 1 ? 'scan' : 'scans'}
          </span>
          {onClear && records.length > 0 && (
            <button
              type="button"
              className="btn-ghost min-h-[36px] px-2 text-[11px] text-ink-400"
              onClick={onClear}
              data-testid="recent-scans-clear"
            >
              Clear
            </button>
          )}
        </div>
      </div>

      {visible.length === 0 ? (
        <p className="rounded-xl border border-dashed border-ink-700 px-3 py-4 text-center text-xs text-ink-400" data-testid="recent-scans-empty">
          Your scanned cards will appear here, directly below the camera. Full history stays on the History page.
        </p>
      ) : (
        <div className="space-y-2" data-testid="recent-scans-list">
          {visible.map((record) => {
            const exactImage = record.card ? exactCardImageBase(record.card) : null;
            const title =
              record.card?.name ??
              (record.status === 'processing'
                ? record.message || 'Reading card…'
                : record.status === 'failed'
                  ? 'Photo could not be analyzed'
                  : 'Card not identified');
            const number = record.card
              ? cardNumberLabel(record.card.localId, record.card.setOfficial, record.card.setTotal)
              : null;
            return (
              <article
                key={record.id}
                className="flex items-center gap-3 rounded-xl border border-ink-700/80 bg-ink-950/50 p-2"
                data-testid={`recent-scan-${record.id}`}
                data-status={record.status}
              >
                <div className="w-12 shrink-0 overflow-hidden rounded-md border border-ink-700 bg-ink-800">
                  {exactImage && record.card ? (
                    <CardImage imageBase={exactImage} alt={record.card.name} size="low" />
                  ) : record.cropDataUrl ? (
                    <img
                      src={record.cropDataUrl}
                      alt={record.card?.name ?? 'Scanned photo'}
                      className="aspect-[63/88] w-full object-cover"
                    />
                  ) : (
                    <span className="flex aspect-[63/88] items-center justify-center text-ink-500">
                      <ImageOff size={16} />
                    </span>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-bold leading-tight text-white" data-testid="recent-scan-name">
                    {title}
                  </p>
                  {record.card && (
                    <p className="mt-0.5 truncate text-[11px] text-ink-300">
                      {record.card.setName} · {number} · {languageLabel(record.card.language)}
                    </p>
                  )}
                  <div className="mt-1 flex flex-wrap items-center gap-1">
                    <StatusChip status={record.status} />
                    <span
                      className="chip border-ink-600 bg-ink-800/70 text-[10px] text-ink-200"
                      data-testid="recent-scan-finish"
                    >
                      {record.variantId || record.card ? finishDisplayLabel(record.variantLabel) : 'Finish not selected'}
                    </span>
                    {record.rarityLabel && (
                      <span
                        className="chip border-ink-600 bg-ink-800/70 text-[10px] text-ink-200"
                        data-testid="recent-scan-rarity"
                      >
                        {record.rarityLabel}
                      </span>
                    )}
                  </div>
                  {record.message && (
                    <p className="mt-1 line-clamp-2 text-[10px] leading-relaxed text-ink-400">{record.message}</p>
                  )}
                </div>
                <button
                  type="button"
                  className="btn-secondary flex min-h-[44px] shrink-0 items-center gap-1 px-2.5 text-[11px]"
                  onClick={() => onOpen(record)}
                  data-testid="recent-scan-open"
                  aria-label={`${actionLabel(record)}: ${title}`}
                >
                  {record.status === 'failed' && <RefreshCw size={13} />}
                  <span className="hidden sm:inline">{actionLabel(record)}</span>
                  <ChevronRight size={14} />
                </button>
              </article>
            );
          })}
        </div>
      )}
      {hidden > 0 && (
        <p className="mt-2 text-[10px] text-ink-500">
          Showing the newest {visible.length} of {records.length} recent scans. Older scans stay in History.
        </p>
      )}
    </section>
  );
}
