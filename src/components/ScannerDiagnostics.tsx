import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { getPaddleOcrStatus, subscribePaddleOcrStatus, type PaddleOcrStatus } from '@/lib/paddleOcr';

export interface ScannerDiagnosticsView {
  cameraMode: string;
  cameraReady: boolean;
  paused: boolean;
  cameraError: string | null;
  videoWidth: number;
  videoHeight: number;
  trackState: string;
  facingMode: string;
  trackLabel: string;
  stageKind: string;
  stageMessage: string;
  stageDetail: string;
  lastScanMs: number | null;
  lastScanAt: string | null;
  lastScanOutcome: string | null;
  lastScanSource: string | null;
  lastDuplicateSkipAt: string | null;
  lastDuplicateSkipName: string | null;
  frameSkipCount: number;
  lastFrameSkipAt: string | null;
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
  if (status.state === 'loading') return 'Loading';
  if (status.state === 'ready') return 'Ready';
  if (status.state === 'error') return 'Failed';
  return 'Not started';
}

function modelStateText(status: PaddleOcrStatus): string {
  if (status.state === 'loading') return 'Loading PP-OCRv6 small models (about 31 MB on first use)';
  if (status.state === 'ready') return 'PP-OCRv6 small detector and recogniser loaded';
  if (status.state === 'error') return `Model loading failed: ${status.error ?? 'unknown error'}`;
  return 'Not started';
}

function ocrModeText(status: PaddleOcrStatus): string {
  if (status.state !== 'ready') return '—';
  if (status.mode === 'main') {
    return status.fallbackReason
      ? `Main thread fallback (worker failed: ${status.fallbackReason})`
      : 'Main thread fallback';
  }
  return 'Web Worker';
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
  useEffect(() => subscribePaddleOcrStatus(() => setEngine(getPaddleOcrStatus())), []);

  const workerSupported = typeof Worker === 'function';
  const wasmSupported = typeof WebAssembly === 'object' && typeof WebAssembly !== 'undefined';
  const sharedMemory = typeof SharedArrayBuffer !== 'undefined';
  const cameraText = view.cameraError
    ? `${view.cameraMode} · ${view.cameraError}`
    : view.cameraMode === 'camera'
      ? `${view.cameraMode} · ${view.cameraReady ? 'video ready' : 'starting video'} · ${view.paused ? 'scanning paused' : 'scanning'}`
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
          className="btn-secondary h-8 px-2 text-xs"
          onClick={onClose}
          data-testid="diag-close"
          aria-label="Close diagnostics"
        >
          <X size={14} />
          Close
        </button>
      </div>

      <div className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
        <div>
          <p className="mb-1 text-[10px] font-bold uppercase tracking-[0.14em] text-ink-400">Camera</p>
          <Row label="Camera status" value={cameraText} testId="diag-camera-status" />
          <Row label="Resolution" value={resolutionText} testId="diag-camera-resolution" />
          <Row label="Facing / track" value={`${view.facingMode} · ${view.trackState}`} testId="diag-camera-facing" />
          <Row label="Camera device" value={view.trackLabel || 'Not available'} testId="diag-camera-device" />
          <Row label="Secure page" value={window.isSecureContext ? 'Yes' : 'No'} />
        </div>

        <div>
          <p className="mb-1 text-[10px] font-bold uppercase tracking-[0.14em] text-ink-400">OCR</p>
          <Row label="OCR worker status" value={engineStateText(engine)} testId="diag-ocr-status" />
          <Row label="Runtime used" value={ocrModeText(engine)} testId="diag-ocr-mode" />
          <Row label="Model loading" value={modelStateText(engine)} testId="diag-model-status" />
          <Row
            label="Browser support"
            value={`Worker ${workerSupported ? 'yes' : 'no'} · WebAssembly ${wasmSupported ? 'yes' : 'no'} · threads ${sharedMemory ? 'yes' : 'no'}`}
            testId="diag-browser-support"
          />
          <Row label="Memory (heap)" value={memoryText()} testId="diag-memory" />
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
