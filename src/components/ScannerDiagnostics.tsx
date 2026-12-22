import { useEffect, useState } from 'react';
import { RefreshCw, X } from 'lucide-react';
import {
  getPaddleOcrStatus,
  subscribePaddleOcrStatus,
  retryPaddleOcr,
  refreshPaddleModelCacheStatus,
  type PaddleOcrStatus,
} from '@/lib/paddleOcr';
import { getPaddleOcr } from '@/lib/paddleOcr';
import { isMobileDevice } from '@/lib/deviceProfile';
import { browserProfileLabel, plainScanError } from '@/lib/diagnosticText';

export interface ScannerDiagnosticsView {
  cameraMode: string;
  cameraReady: boolean;
  paused: boolean;
  cameraError: string | null;
  cameraNotice?: string | null;
  videoWidth: number;
  videoHeight: number;
  trackState: string;
  trackMuted?: boolean;
  facingMode: string;
  trackLabel: string;
  stageKind: string;
  stageMessage: string;
  stageDetail: string;
  lastScanMs: number | null;
  lastScanAt: string | null;
  lastScanOutcome: string | null;
  lastScanSource: string | null;
  lastScanId: string | null;
  lastFrameId: number | null;
  lastDuplicateSkipAt: string | null;
  lastDuplicateSkipName: string | null;
  frameSkipCount: number;
  lastFrameSkipAt: string | null;
  /** Timestamp of the last result thrown away because the live view changed. */
  lastStaleDiscardAt?: string | null;
  /** Last card-analysis or OCR error message shown in the summary. */
  lastScanError: string | null;
  sessionCards: number;
  sessionReviews: number;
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

function ocrModeText(status: PaddleOcrStatus): string {
  const profile = `${status.profile === 'mobile' ? 'phone profile' : 'desktop profile'} · model ${status.profile === 'mobile' ? 'tiny' : 'small'}`;
  if (status.state === 'error') return `wasm requested · worker ${status.workerState} · ${profile}`;
  if (status.state !== 'ready') return `wasm requested · worker ${status.workerState} · ${profile}`;
  if (status.mode === 'main') {
    return status.fallbackReason
      ? `Main thread fallback after worker error · ${profile}`
      : `Main thread fallback · ${profile}`;
  }
  return `Web Worker · wasm · ${profile}`;
}

function workerStateText(status: PaddleOcrStatus): string {
  if (status.workerState === 'ready') return 'Worker ready';
  if (status.workerState === 'loading') return 'Starting worker';
  if (status.workerState === 'failed') {
    return `Worker failed: ${status.workerError ?? 'unknown error'}`;
  }
  return 'Not started';
}

function recoveryText(status: PaddleOcrStatus): string {
  if (status.attempts.length === 0) return 'No attempt yet';
  return status.attempts.join(' → ');
}

function predictText(status: PaddleOcrStatus): string {
  if (status.predictCount === 0 && status.predictFailures === 0) return 'No number OCR read yet';
  const parts: string[] = [];
  if (status.predictCount > 0) {
    parts.push(`${status.predictCount} ${status.predictCount === 1 ? 'read' : 'reads'}${status.lastReadMs != null ? ` · last ${status.lastReadMs} ms` : ''}`);
  }
  if (status.predictFailures > 0) parts.push(`${status.predictFailures} failed`);
  if (status.lastBackend) parts.push(status.lastBackend);
  return parts.join(' · ');
}

function memoryText(): string {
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

/**
 * Small local diagnostics panel for camera and OCR checks on a real device.
 * Everything stays in this browser tab. Nothing is uploaded or saved.
 */
export default function ScannerDiagnostics({
  view,
  onClose,
}: {
  view: ScannerDiagnosticsView;
  onClose: () => void;
}) {
  const [engine, setEngine] = useState<PaddleOcrStatus>(() => getPaddleOcrStatus());
  const [idbAvailable] = useState<boolean>(() => typeof indexedDB !== 'undefined');
  useEffect(() => subscribePaddleOcrStatus(() => setEngine(getPaddleOcrStatus())), []);
  useEffect(() => {
    refreshPaddleModelCacheStatus();
  }, [engine.state, engine.loadedAt]);

  const workerSupported = typeof Worker === 'function';
  const wasmSupported = typeof WebAssembly === 'object' && typeof WebAssembly !== 'undefined';
  const sharedMemory = typeof SharedArrayBuffer !== 'undefined';
  const cameraText = view.cameraError
    ? `${view.cameraMode} · ${view.cameraError}`
    : view.cameraMode === 'camera'
      ? `${view.cameraMode} · ${view.cameraReady ? 'video ready' : 'starting video'} · ${view.paused ? 'scanning paused' : 'scanning'}${view.trackMuted ? ' · track muted' : ''}`
      : view.cameraMode;
  const resolutionText =
    view.videoWidth > 0 && view.videoHeight > 0 ? `${view.videoWidth} x ${view.videoHeight}` : 'Not available yet';
  const lastScanText = view.lastScanMs == null
    ? 'No scan yet'
    : `${(view.lastScanMs / 1000).toFixed(2)} s · ${view.lastScanSource ?? '—'} · ${view.lastScanOutcome ?? '—'} · ${timeText(view.lastScanAt)}`;
  const duplicateSkipText = view.lastDuplicateSkipAt
    ? `Yes · ${view.lastDuplicateSkipName ?? 'card'} · ${timeText(view.lastDuplicateSkipAt)}`
    : 'No';
  const frameSkipText =
    view.frameSkipCount > 0
      ? `Yes · ${view.frameSkipCount} unchanged ${view.frameSkipCount === 1 ? 'frame' : 'frames'} skipped · last ${timeText(view.lastFrameSkipAt)}`
      : 'No';
  const staleText = view.lastStaleDiscardAt
    ? `Yes · last at ${timeText(view.lastStaleDiscardAt)}`
    : 'No';
  // Concise one-glance summary for iPhone testing. It uses the same local
  // values as the full rows below and never uploads anything.
  const summaryProfile = `${engine.profile === 'mobile' ? 'Compact mobile' : 'Desktop full'} · model ${engine.profile === 'mobile' ? 'tiny' : 'small'} · ${isMobileDevice() ? 'phone device' : 'desktop device'}`;
  const facingText =
    view.facingMode === 'environment'
      ? 'Rear camera'
      : view.facingMode === 'user'
        ? 'Front camera'
        : 'Camera facing unknown';
  const summaryCamera = view.cameraError
    ? `Problem: ${view.cameraError}`
    : view.cameraMode === 'camera'
      ? `${view.cameraReady ? 'Live' : 'Starting'} · ${facingText}${view.trackMuted ? ' · interrupted' : ''}${view.paused ? ' · paused' : ''}`
      : view.cameraMode === 'starting'
        ? 'Starting camera'
        : view.cameraMode === 'error'
          ? 'Camera problem'
          : 'Off';
  const summaryWorker = engineStateText(engine);
  const summaryModel = modelStateText(engine);
  const summaryModelCache = modelCacheText(engine);
  const summaryDuration =
    view.lastScanMs == null ? 'No scan yet' : `${(view.lastScanMs / 1000).toFixed(2)} s · ${view.lastScanOutcome ?? '—'}`;
  const summaryError = plainScanError(view.lastScanError || engine.error);

  return (
    <section className="panel mt-3 p-3" data-testid="scanner-diagnostics" aria-label="Scanner diagnostics">
      <div className="mb-2 flex items-start justify-between gap-2">
        <div>
          <p className="eyebrow">Local diagnostics</p>
          <p className="mt-0.5 text-[11px] text-ink-400">
            This data stays in this browser tab. Nothing is uploaded or saved.
          </p>
        </div>
        <button
          type="button"
          className="btn-secondary min-h-[44px] min-w-[44px] px-2 text-xs"
          onClick={onClose}
          data-testid="diag-close"
          aria-label="Close diagnostics"
        >
          <X size={14} />
          Close
        </button>
      </div>

      <div className="mb-3 rounded-xl border border-ink-700/70 bg-ink-950/50 p-2.5" data-testid="diag-summary">
        <p className="mb-1 text-[10px] font-bold uppercase tracking-[0.14em] text-accent-300">Summary</p>
        <div className="grid gap-x-6 gap-y-0.5 sm:grid-cols-2">
          <Row label="Camera status" value={summaryCamera} testId="diag-summary-camera" />
          <Row label="Device / browser" value={browserText()} testId="diag-summary-browser" />
          <Row label="Active OCR profile" value={summaryProfile} testId="diag-summary-profile" />
          <Row label="Worker status" value={summaryWorker} testId="diag-summary-worker" />
          <Row label="Model status" value={summaryModel} testId="diag-summary-model" />
          <Row label="Model from cache" value={summaryModelCache} testId="diag-summary-model-cache" />
          <Row label="Last scan duration" value={summaryDuration} testId="diag-summary-duration" />
          <Row label="Last OCR error" value={summaryError} testId="diag-summary-error" />
          <Row
            label="Successful identifications"
            value={`${view.sessionCards} ${view.sessionCards === 1 ? 'card' : 'cards'} in this session`}
            testId="diag-summary-identified"
          />
          <Row
            label="Needs Review results"
            value={`${view.sessionReviews} waiting in review`}
            testId="diag-summary-review"
          />
          <Row label="Last result discarded as stale" value={staleText} testId="diag-summary-stale" />
        </div>
      </div>

      <div className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
        <div>
          <p className="mb-1 text-[10px] font-bold uppercase tracking-[0.14em] text-ink-400">Camera</p>
          <Row label="Camera status" value={cameraText} testId="diag-camera-status" />
          <Row label="Resolution" value={resolutionText} testId="diag-camera-resolution" />
          <Row label="Selected camera" value={`${facingText} · ${view.trackLabel || 'device name hidden'}`} testId="diag-camera-device" />
          <Row label="Facing / track" value={`${view.facingMode} · ${view.trackState}${view.trackMuted ? ' · muted' : ''}`} testId="diag-camera-facing" />
          {view.cameraNotice && <Row label="Camera notice" value={view.cameraNotice} testId="diag-camera-notice" />}
          <Row label="Secure page" value={window.isSecureContext ? 'Yes' : 'No'} />
        </div>

        <div>
          <p className="mb-1 text-[10px] font-bold uppercase tracking-[0.14em] text-ink-400">OCR</p>
          <Row label="Device / browser" value={browserText()} testId="diag-browser-profile" />
          <Row label="Device profile" value={`${isMobileDevice() ? 'Phone / low memory' : 'Desktop'} · ${engine.profile} model profile`} testId="diag-device-profile" />
          <Row label="OCR worker status" value={engineStateText(engine)} testId="diag-ocr-status" />
          <Row label="Worker attempt" value={workerStateText(engine)} testId="diag-worker-status" />
          <Row label="Runtime / backend" value={ocrModeText(engine)} testId="diag-ocr-mode" />
          <Row label="Model loading" value={modelStateText(engine)} testId="diag-model-status" />
          <Row label="Model from cache" value={modelCacheText(engine)} testId="diag-model-cache" />
          <Row label="Recovery attempts" value={recoveryText(engine)} testId="diag-ocr-recovery" />
          <Row label="Memory failure detected" value={engine.memoryFailure ? 'Yes — see OCR error' : 'No'} testId="diag-ocr-memory-failure" />
          <Row label="Number OCR reads" value={predictText(engine)} testId="diag-ocr-reads" />
          {engine.error && (
            <Row label="OCR error details" value={engine.error} testId="diag-ocr-error" />
          )}
          <Row
            label="Browser support"
            value={`Worker ${workerSupported ? 'yes' : 'no'} · WebAssembly ${wasmSupported ? 'yes' : 'no'} · threads ${sharedMemory ? 'yes' : 'no'}`}
            testId="diag-browser-support"
          />
          <Row
            label="Local storage (IndexedDB)"
            value={idbAvailable ? 'Available — History, Buying List and Bulk sessions' : 'Not available in this browser'}
            testId="diag-local-storage"
          />
          <Row label="Memory (heap)" value={memoryText()} testId="diag-memory" />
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
              data-testid="diag-retry-ocr"
            >
              <RefreshCw size={14} />
              {engine.state === 'loading' ? 'Loading…' : 'Retry OCR engine'}
            </button>
            <span className="text-[10px] text-ink-500">
              Name OCR and number OCR fall back to Tesseract.js when Paddle fails. A failed engine is not reloaded on each frame.
            </span>
          </div>
        </div>
      </div>

      <div className="mt-2 border-t border-ink-800/70 pt-2">
        <p className="mb-1 text-[10px] font-bold uppercase tracking-[0.14em] text-ink-400">Scanning</p>
        <Row
          label="Current stage"
          value={`${view.stageKind} · ${view.stageMessage}${view.stageDetail ? ` · ${view.stageDetail}` : ''}`}
          testId="diag-stage"
        />
        <Row label="Last scan duration" value={lastScanText} testId="diag-last-scan" />
        <Row label="Last scan error" value={plainScanError(view.lastScanError)} testId="diag-last-scan-error" />
        <Row label="Last scan / frame ID" value={`${view.lastScanId ?? '—'} · frame ${view.lastFrameId ?? '—'}`} testId="diag-scan-frame-id" />
        <Row label="Last result discarded as stale" value={staleText} testId="diag-stale-discard" />
        <Row label="Frame skipped as duplicate" value={duplicateSkipText} testId="diag-duplicate-skip" />
        <Row label="Frame skipped (unchanged view)" value={frameSkipText} testId="diag-frame-skip" />
        <Row
          label="Session"
          value={`${view.sessionCards} ${view.sessionCards === 1 ? 'card' : 'cards'} · ${view.sessionReviews} waiting in review`}
        />
      </div>
    </section>
  );
}
