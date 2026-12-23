import { useEffect, useState } from 'react';
import { Download, RefreshCw, X } from 'lucide-react';
import {
  getPaddleOcr,
  getPaddleOcrStatus,
  refreshPaddleModelCacheStatus,
  retryPaddleOcr,
  subscribePaddleOcrStatus,
  type PaddleOcrStatus,
} from '@/lib/paddleOcr';
import { useCardmarketState } from '@/lib/cardmarketData';
import type { CardmarketConnectionStatus } from '@/lib/cardmarketConnection';
import { isMobileDevice } from '@/lib/deviceProfile';
import { browserProfileLabel, plainScanError } from '@/lib/diagnosticText';
import { queueOrder, summarizeQueue, type PhotoJob } from '@/lib/photoQueue';
import { cardNumberLabel } from '@/lib/format';

export interface PhotoDiagnosticsView {
  cameraMode: string;
  cameraReady: boolean;
  cameraError: string | null;
  cameraNotice: string | null;
  videoWidth: number;
  videoHeight: number;
  trackState: string;
  trackMuted: boolean;
  facingMode: string;
  trackLabel: string;
  frontFacing: boolean;
  pendingCaptured: boolean;
  lastCaptureAt: string | null;
  lastCaptureSource: string | null;
  lastCaptureSize: string | null;
  jobs: PhotoJob[];
  queueConcurrency: number;
  cardmarket: CardmarketConnectionStatus;
  storageMessage: string | null;
}

function timeText(value: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleTimeString();
}

function engineStateText(status: PaddleOcrStatus): string {
  if (status.state === 'loading') return 'Loading models';
  if (status.state === 'ready') return status.mode === 'worker' ? 'Ready (Web Worker)' : 'Ready (main thread fallback)';
  if (status.state === 'error') return 'Failed — free OCR fallback active';
  return 'Not started';
}

function modelStateText(status: PaddleOcrStatus): string {
  if (status.state === 'loading') return `Loading ${status.modelLabel}`;
  if (status.state === 'ready') return `${status.modelLabel} loaded`;
  if (status.state === 'error') return 'Model failed to load. Free OCR fallback is in use.';
  return `Selected: ${status.modelLabel}`;
}

function modelCacheText(status: PaddleOcrStatus): string {
  if (status.state !== 'ready') return 'Model not loaded yet';
  if (status.modelLoadedFromCache === true) return 'Yes — loaded from browser cache';
  if (status.modelLoadedFromCache === false) return 'No — downloaded over the network';
  return 'Not reported by this browser';
}

function memoryText(): string {
  if (typeof performance === 'undefined') return 'Not available in this browser';
  const perf = performance as Performance & {
    memory?: { usedJSHeapSize?: number; jsHeapSizeLimit?: number };
  };
  const used = perf.memory?.usedJSHeapSize;
  const limit = perf.memory?.jsHeapSizeLimit;
  if (!used || !limit) return 'Not available in this browser';
  return `${(used / (1024 * 1024)).toFixed(1)} MB used of ${(limit / (1024 * 1024)).toFixed(0)} MB limit`;
}

function browserText(): string {
  if (typeof navigator === 'undefined') return 'Unknown browser';
  return browserProfileLabel(navigator.userAgent, navigator.platform, navigator.maxTouchPoints ?? 0);
}

function Row({ label, value, testId }: { label: string; value: string; testId?: string }) {
  return (
    <div className="flex items-start justify-between gap-3 border-b border-ink-800/70 py-1.5 last:border-b-0">
      <span className="shrink-0 text-[11px] text-ink-400">{label}</span>
      <span className="min-w-0 break-words text-right text-[11px] font-medium text-ink-100" data-testid={testId}>
        {value}
      </span>
    </div>
  );
}

function buildExportPayload(view: PhotoDiagnosticsView, engine: PaddleOcrStatus, priceGuideStatus: string, priceGuideError: string | null) {
  const queue = summarizeQueue(view.jobs);
  const lastJob =
    [...queueOrder(view.jobs)].reverse().find((job) => job.result || job.error || job.decisions) ?? null;
  const lastCards = lastJob?.result?.cards.map((card) => ({
    index: card.index,
    status: card.status,
    kind: card.cardKind ?? null,
    extractedName: card.parse?.cleanedLines?.[0] ?? card.candidates[0]?.name ?? null,
    extractedNumber: card.parse?.number
      ? `${card.parse.number.localId}${card.parse.number.total ? `/${card.parse.number.total}` : ''}`
      : null,
    ocrOutput: {
      topText: card.reading?.topText ?? '',
      bottomText: card.reading?.bottomText ?? '',
      confidence: card.reading?.confidence ?? null,
    },
    candidates: card.candidates.slice(0, 5).map((candidate) => ({
      name: candidate.name,
      setName: candidate.setName,
      number: cardNumberLabel(candidate.localId, candidate.setOfficial, candidate.setTotal),
      language: candidate.language,
      matchScore: candidate.matchScore,
      nameScore: candidate.matchNameScore ?? null,
      numberScore: candidate.matchNumberScore ?? null,
      visualScore: candidate.visualScore ?? candidate.artworkScore ?? null,
    })),
    confidence: card.confidence,
    warnings: card.warnings,
    conflicts: card.conflicts,
    passTimingsMs: card.passTimingsMs,
  })) ?? [];
  return {
    tool: 'PokeScan',
    diagnosticsVersion: 1,
    generatedAt: new Date().toISOString(),
    camera: {
      status: view.cameraMode,
      ready: view.cameraReady,
      selectedCamera: `${view.facingMode === 'environment' ? 'Rear' : view.facingMode === 'user' ? 'Front' : 'Facing unknown'} · ${view.trackLabel || 'device name hidden'}`,
      frontFacing: view.frontFacing,
      trackState: view.trackState,
      trackMuted: view.trackMuted,
      notice: view.cameraNotice,
      error: plainScanError(view.cameraError),
      resolution: view.videoWidth > 0 && view.videoHeight > 0 ? `${view.videoWidth} x ${view.videoHeight}` : null,
    },
    device: {
      browser: browserText(),
      mobileDevice: isMobileDevice(),
      ocrProfile: engine.profile,
      hardwareConcurrency: typeof navigator !== 'undefined' ? navigator.hardwareConcurrency ?? null : null,
    },
    capture: {
      pendingPreview: view.pendingCaptured,
      lastCaptureAt: view.lastCaptureAt,
      lastCaptureSource: view.lastCaptureSource,
      lastCaptureSize: view.lastCaptureSize,
    },
    queue: {
      ...queue,
      concurrency: view.queueConcurrency,
      jobs: queueOrder(view.jobs).map((job) => ({
        id: job.id,
        captureOrder: job.captureOrder,
        status: job.status,
        capturedAt: job.capturedAt,
        source: job.source,
        processedInMs: job.processingMs ?? null,
        error: job.error ? plainScanError(job.error) : null,
        decisions: job.decisions ?? [],
      })),
    },
    ocr: {
      engine: engineStateText(engine),
      mode: engine.mode,
      workerState: engine.workerState,
      workerError: engine.workerError,
      model: modelStateText(engine),
      modelFromCache: modelCacheText(engine),
      memoryFailure: engine.memoryFailure,
      predictCount: engine.predictCount,
      predictFailures: engine.predictFailures,
      lastReadMs: engine.lastReadMs,
      error: engine.error ? plainScanError(engine.error) : null,
    },
    lastJob: lastJob
      ? {
          id: lastJob.id,
          status: lastJob.status,
          durationMs: lastJob.processingMs ?? null,
          error: lastJob.error ? plainScanError(lastJob.error) : null,
          method: lastJob.result?.method ?? null,
          cardCount: lastJob.result?.cards.length ?? 0,
          cards: lastCards,
          rejectionReasons: (lastJob.decisions ?? []).map((decision) => ({
            cardIndex: decision.cardIndex,
            status: decision.status,
            reason: decision.reason,
          })),
        }
      : null,
    catalogue: {
      lookup: lastJob?.result
        ? `${lastJob.result.cards.length} detected card(s); ${lastJob.result.cards.reduce((sum, card) => sum + card.candidates.length, 0)} candidate(s) from TCGdex`
        : 'No lookup yet',
      source: 'TCGdex (state of OCR text + local catalogue index)',
    },
    cardmarket: {
      priceGuide: { state: priceGuideStatus, error: priceGuideError ? plainScanError(priceGuideError) : null },
      listings: {
        configured: view.cardmarket.listingsConfigured,
        provider: view.cardmarket.provider,
        mode: view.cardmarket.mode,
        message: view.cardmarket.message,
      },
    },
    memory: memoryText(),
    lastError: plainScanError(
      view.storageMessage ?? view.cameraError ?? lastJob?.error ?? engine.error ?? null
    ),
  };
}

/**
 * Local diagnostics for the photo scanner. Everything stays in this browser
 * tab except the explicit "Export diagnostics" file the user downloads.
 */
export default function PhotoDiagnostics({
  view,
  onClose,
}: {
  view: PhotoDiagnosticsView;
  onClose: () => void;
}) {
  const [engine, setEngine] = useState<PaddleOcrStatus>(() => getPaddleOcrStatus());
  const cardmarket = useCardmarketState();

  useEffect(() => subscribePaddleOcrStatus(() => setEngine(getPaddleOcrStatus())), []);
  useEffect(() => {
    refreshPaddleModelCacheStatus();
  }, [engine.state, engine.loadedAt]);

  const queue = summarizeQueue(view.jobs);
  const lastJob = [...queueOrder(view.jobs)].reverse().find((job) => job.result || job.error || job.decisions) ?? null;
  const lastCard = lastJob?.result?.cards[0] ?? null;
  const lastDecision = lastJob?.decisions?.[0] ?? null;
  const lastDuration =
    lastJob?.processingMs != null
      ? `${(lastJob.processingMs / 1000).toFixed(2)} s · ${lastJob.status}`
      : lastJob?.status === 'processing'
        ? `Processing · ${lastJob.progress?.percent ?? 0}%`
        : 'No finished photo yet';
  const extractedName = lastCard?.parse?.cleanedLines?.[0] ?? lastCard?.candidates[0]?.name ?? null;
  const extractedNumber = lastCard?.parse?.number
    ? `${lastCard.parse.number.localId}${lastCard.parse.number.total ? `/${lastCard.parse.number.total}` : ''}`
    : null;
  const candidateText = lastCard
    ? lastCard.candidates.length === 0
      ? 'No catalogue candidate'
      : `${lastCard.candidates
          .slice(0, 3)
          .map((candidate) => `${candidate.name} · ${candidate.setName} ${candidate.localId}`)
          .join(' | ')}${lastCard.candidates.length > 3 ? ` (+${lastCard.candidates.length - 3} more)` : ''}`
    : '—';
  const ocrOutput = lastCard?.reading
    ? [lastCard.reading.topText, lastCard.reading.bottomText].filter(Boolean).join(' / ').slice(0, 220)
    : 'No OCR output yet';
  const catalogueText = lastJob?.result
    ? `${lastJob.result.cards.length} detected card(s), ${lastJob.result.cards.reduce((sum, card) => sum + card.candidates.length, 0)} candidate(s) from TCGdex`
    : 'No lookup yet';
  const guideText =
    cardmarket.status === 'ready' && cardmarket.data
      ? `Ready · ${cardmarket.data.meta.productCount.toLocaleString()} products · ${cardmarket.data.meta.priceCount.toLocaleString()} guide rows · checked ${timeText(cardmarket.data.meta.lastCheckedAt)}`
      : cardmarket.status === 'loading'
        ? 'Loading the official Cardmarket Price Guide…'
        : cardmarket.status === 'error'
          ? `Failed: ${plainScanError(cardmarket.error)}`
          : 'Not loaded yet';
  const cameraStatus = view.cameraError
    ? `Problem: ${plainScanError(view.cameraError)}`
    : view.cameraMode === 'camera'
      ? `${view.cameraReady ? 'Live' : 'Starting'} · ${view.trackMuted ? 'interrupted (muted)' : 'streaming'}`
      : view.cameraMode === 'starting'
        ? 'Starting camera'
        : 'Off';
  const selectedCamera = `${view.facingMode === 'environment' ? 'Rear camera' : view.facingMode === 'user' ? 'Front camera' : 'Facing unknown'} · ${view.trackLabel || 'device name hidden'}`;

  const exportDiagnostics = () => {
    const payload = buildExportPayload(
      view,
      engine,
      cardmarket.status === 'ready' ? 'ready' : cardmarket.status,
      cardmarket.error
    );
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `pokescan-diagnostics-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <section className="panel mt-3 p-3" data-testid="photo-diagnostics" aria-label="Photo scanner diagnostics">
      <div className="mb-2 flex items-start justify-between gap-2">
        <div>
          <p className="eyebrow">Local diagnostics</p>
          <p className="mt-0.5 text-[11px] text-ink-400">
            This data stays in this browser tab. Nothing is uploaded. Export only when you choose to save a file.
          </p>
        </div>
        <button
          type="button"
          className="btn-secondary min-h-[44px] min-w-[44px] px-2 text-xs"
          onClick={onClose}
          data-testid="photo-diag-close"
          aria-label="Close diagnostics"
        >
          <X size={14} />
          Close
        </button>
      </div>

      <div className="mb-3 rounded-xl border border-ink-700/70 bg-ink-950/50 p-2.5">
        <p className="mb-1 text-[10px] font-bold uppercase tracking-[0.14em] text-accent-300">Summary</p>
        <div className="grid gap-x-6 gap-y-0.5 sm:grid-cols-2">
          <Row label="Camera status" value={cameraStatus} testId="photo-diag-summary-camera" />
          <Row label="Selected camera" value={selectedCamera} testId="photo-diag-summary-selected-camera" />
          <Row label="Device / browser" value={browserText()} testId="photo-diag-summary-browser" />
          <Row label="Photo capture status" value={view.pendingCaptured ? 'Photo captured — waiting for Retake or Use photo' : view.cameraReady ? 'Ready to capture' : 'Not ready'} testId="photo-diag-summary-capture" />
          <Row label="Queue length" value={`${queue.total} photo(s) · ${queue.processing} processing · ${queue.captured} waiting`} testId="photo-diag-summary-queue" />
          <Row label="Processing status" value={`Added ${queue.cardsAdded} · Uncertain ${queue.cardsUncertain} · Needs review ${queue.cardsNeedsReview} · Failed photos ${queue.failed} · concurrency ${view.queueConcurrency}`} testId="photo-diag-summary-processing" />
          <Row label="OCR worker status" value={engineStateText(engine)} testId="photo-diag-summary-ocr" />
          <Row label="Model status" value={modelStateText(engine)} testId="photo-diag-summary-model" />
          <Row label="Model from cache" value={modelCacheText(engine)} testId="photo-diag-summary-model-cache" />
          <Row label="Last photo duration" value={lastDuration} testId="photo-diag-summary-duration" />
          <Row label="Last error" value={plainScanError(view.storageMessage ?? view.cameraError ?? lastJob?.error ?? engine.error ?? null)} testId="photo-diag-summary-error" />
        </div>
      </div>

      <div className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
        <div>
          <p className="mb-1 text-[10px] font-bold uppercase tracking-[0.14em] text-ink-400">Camera &amp; capture</p>
          <Row label="Camera status" value={cameraStatus} testId="photo-diag-camera-status" />
          <Row label="Selected camera" value={`${selectedCamera}${view.frontFacing ? ' · front camera warning' : ''}`} testId="photo-diag-selected-camera" />
          <Row label="Facing / track" value={`${view.facingMode} · ${view.trackState}${view.trackMuted ? ' · muted' : ''}`} testId="photo-diag-track" />
          <Row label="Resolution" value={view.videoWidth > 0 ? `${view.videoWidth} x ${view.videoHeight}` : 'Not available yet'} testId="photo-diag-resolution" />
          {view.cameraNotice && <Row label="Camera notice" value={view.cameraNotice} testId="photo-diag-camera-notice" />}
          <Row label="Capture status" value={view.pendingCaptured ? 'Captured photo in preview (not yet queued)' : 'Waiting for shutter'} testId="photo-diag-capture-status" />
          <Row label="Last capture" value={view.lastCaptureAt ? `${timeText(view.lastCaptureAt)} · ${view.lastCaptureSource ?? '—'} · ${view.lastCaptureSize ?? '—'}` : 'No capture yet'} testId="photo-diag-last-capture" />
          <Row label="Queue engine" value={`${view.queueConcurrency} worker(s) · one OCR engine shared`} testId="photo-diag-queue-concurrency" />
          <Row label="Device / browser" value={browserText()} testId="photo-diag-browser" />
        </div>

        <div>
          <p className="mb-1 text-[10px] font-bold uppercase tracking-[0.14em] text-ink-400">OCR &amp; catalogue</p>
          <Row label="Device profile" value={`${isMobileDevice() ? 'Phone / low memory' : 'Desktop'} · ${engine.profile} model profile`} testId="photo-diag-device-profile" />
          <Row label="OCR engine" value={engineStateText(engine)} testId="photo-diag-ocr-status" />
          <Row label="Worker attempt" value={engine.workerState} testId="photo-diag-worker-status" />
          <Row label="Model" value={modelStateText(engine)} testId="photo-diag-model-status" />
          <Row label="Memory failure detected" value={engine.memoryFailure ? 'Yes — see OCR error' : 'No'} testId="photo-diag-memory-failure" />
          <Row label="OCR reads" value={`${engine.predictCount} read(s) · ${engine.predictFailures} failed${engine.lastReadMs != null ? ` · last ${engine.lastReadMs} ms` : ''}`} testId="photo-diag-ocr-reads" />
          {engine.error && <Row label="OCR error" value={plainScanError(engine.error)} testId="photo-diag-ocr-error" />}
          <Row label="Catalogue lookup" value={catalogueText} testId="photo-diag-catalogue" />
          <Row label="Heap memory" value={memoryText()} testId="photo-diag-memory" />
          <Row label="IndexedDB" value={typeof indexedDB !== 'undefined' ? 'Available — queue and collection persist locally' : 'Not available in this browser'} testId="photo-diag-storage" />
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="btn-secondary min-h-[44px] px-3 text-xs"
              disabled={engine.state === 'loading'}
              onClick={() => {
                retryPaddleOcr();
                void getPaddleOcr().catch(() => {
                  // The diagnostics rows show the failure details.
                });
              }}
              data-testid="photo-diag-retry-ocr"
            >
              <RefreshCw size={14} />
              {engine.state === 'loading' ? 'Loading…' : 'Retry OCR engine'}
            </button>
          </div>
        </div>
      </div>

      <div className="mt-2 border-t border-ink-800/70 pt-2">
        <p className="mb-1 text-[10px] font-bold uppercase tracking-[0.14em] text-ink-400">Last photo analysis</p>
        <Row label="Photo status" value={lastJob ? `${lastJob.status} · photo #${lastJob.captureOrder}${lastJob.error ? ` · ${plainScanError(lastJob.error)}` : ''}` : 'No photo analyzed yet'} testId="photo-diag-last-job" />
        <Row label="Extracted name" value={extractedName ?? 'Not extracted'} testId="photo-diag-extracted-name" />
        <Row label="Extracted collector number" value={extractedNumber ?? 'Not extracted'} testId="photo-diag-extracted-number" />
        <Row label="Candidate matches" value={candidateText} testId="photo-diag-candidates" />
        <Row label="Confidence / rejection reason" value={lastDecision?.reason ?? (lastCard ? `${lastCard.status}${lastCard.confidence ? ` · ${lastCard.confidence} confidence` : ''}` : '—')} testId="photo-diag-rejection-reason" />
        <Row label="OCR output" value={ocrOutput} testId="photo-diag-ocr-output" />
        <Row label="Processing duration" value={lastDuration} testId="photo-diag-duration" />
        <Row label="Last error" value={plainScanError(view.storageMessage ?? view.cameraError ?? lastJob?.error ?? engine.error ?? null)} testId="photo-diag-last-error" />
      </div>

      <div className="mt-2 border-t border-ink-800/70 pt-2">
        <p className="mb-1 text-[10px] font-bold uppercase tracking-[0.14em] text-ink-400">Cardmarket</p>
        <Row label="Price Guide status" value={guideText} testId="photo-diag-cardmarket-guide" />
        <Row label="Listings provider" value={view.cardmarket.listingsConfigured ? `Connected · ${view.cardmarket.provider ?? 'Approved provider'}` : 'Not connected — Price Guide only'} testId="photo-diag-cardmarket-listings" />
        <Row label="Connection detail" value={view.cardmarket.message} testId="photo-diag-cardmarket-message" />
        <Row label="Live lowest listings" value={view.cardmarket.listingsConfigured ? 'Available when a provider response passes exact filters' : 'Unavailable — no listing price is shown or invented'} testId="photo-diag-cardmarket-lowest" />
        {view.storageMessage && <Row label="Queue storage note" value={view.storageMessage} testId="photo-diag-storage-message" />}
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button type="button" className="btn-primary min-h-[44px] px-4 text-xs" onClick={exportDiagnostics} data-testid="photo-diag-export">
          <Download size={14} />
          Export diagnostics
        </button>
        <span className="text-[10px] text-ink-500">
          Downloads a JSON file with the values on this panel. It contains no Cardmarket secrets.
        </span>
      </div>
    </section>
  );
}
