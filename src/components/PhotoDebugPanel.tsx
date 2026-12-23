import { useMemo, useState } from 'react';
import type { PhotoJob } from '@/lib/photoQueue';
import { queueOrder } from '@/lib/photoQueue';

function ms(value: number | undefined): string {
  return value != null ? `${Math.round(value)} ms` : '—';
}

function xy(points: Array<{ x: number; y: number }> | undefined): string {
  if (!points || points.length === 0) return '—';
  return points.map((point) => `(${Math.round(point.x)}, ${Math.round(point.y)})`).join(' → ');
}

/**
 * Developer-only view enabled with ?debug=photo. It makes an image-path
 * mistake visible immediately: original photo, detected polygon, card crop,
 * exact OCR input and OCR text sit next to each other for the same job.
 */
export default function PhotoDebugPanel({ jobs }: { jobs: PhotoJob[] }) {
  const ordered = useMemo(() => [...queueOrder(jobs)].reverse(), [jobs]);
  const [selectedId, setSelectedId] = useState<string>('');
  const selected = ordered.find((job) => job.id === selectedId) ?? ordered.find((job) => job.result?.trace) ?? ordered[0] ?? null;
  const trace = selected?.result?.trace ?? null;
  const card = selected?.result?.cards[0] ?? null;
  const decision = selected?.decisions?.[0] ?? null;

  return (
    <section className="panel mt-4 border-sky-400/30 p-3" data-testid="photo-debug-panel" aria-label="Photo debug view">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="eyebrow text-sky-300">Developer debug · local only</p>
          <h2 className="mt-0.5 text-base font-bold text-white">Photo pipeline trace</h2>
          <p className="text-[11px] text-ink-400">Enabled by the URL parameter <span className="font-mono">?debug=photo</span>. Nothing is uploaded.</p>
        </div>
        <select
          className="field h-9 max-w-[16rem] text-xs"
          value={selected?.id ?? ''}
          onChange={(event) => setSelectedId(event.target.value)}
          data-testid="photo-debug-select"
          aria-label="Select photo job"
        >
          {ordered.length === 0 && <option value="">No photo yet</option>}
          {ordered.map((job) => (
            <option key={job.id} value={job.id}>
              #{job.captureOrder} · {job.status} · {job.id.slice(0, 8)}
            </option>
          ))}
        </select>
      </div>

      {!selected ? (
        <p className="mt-3 text-xs text-ink-400">Take or upload a photo. Its trace appears here.</p>
      ) : (
        <div className="mt-3 space-y-3">
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            <figure data-testid="photo-debug-a-original">
              <figcaption className="mb-1 text-[11px] font-semibold text-ink-200">A. Original captured photograph</figcaption>
              <img src={selected.photo.dataUrl} alt="Original captured photograph" className="max-h-64 w-full rounded-lg border border-ink-700 bg-black object-contain" />
              <p className="mt-1 text-[10px] text-ink-500">{selected.photo.width} × {selected.photo.height} px</p>
            </figure>
            <figure data-testid="photo-debug-b-boundary">
              <figcaption className="mb-1 text-[11px] font-semibold text-ink-200">B. Detected boundary over original</figcaption>
              {selected.result?.overlayDataUrl ? (
                <img src={selected.result.overlayDataUrl} alt="Detected card boundary over original" className="max-h-64 w-full rounded-lg border border-ink-700 bg-black object-contain" />
              ) : (
                <p className="rounded-lg border border-dashed border-ink-700 p-3 text-[11px] text-ink-400">No boundary overlay yet.</p>
              )}
            </figure>
            <figure data-testid="photo-debug-c-crop">
              <figcaption className="mb-1 text-[11px] font-semibold text-ink-200">C. Perspective-corrected card</figcaption>
              {card?.cropDataUrl ? (
                <img src={card.cropDataUrl} alt="Perspective-corrected card crop" className="max-h-64 w-full rounded-lg border border-ink-700 bg-black object-contain" />
              ) : (
                <p className="rounded-lg border border-dashed border-ink-700 p-3 text-[11px] text-amber-200">No crop created. OCR was skipped.</p>
              )}
            </figure>
            <figure data-testid="photo-debug-d-ocr-input">
              <figcaption className="mb-1 text-[11px] font-semibold text-ink-200">D. Exact OCR input image</figcaption>
              {trace?.ocrInput.dataUrl || card?.cropDataUrl ? (
                <img src={trace?.ocrInput.dataUrl || card?.cropDataUrl} alt="Exact image passed to OCR" className="max-h-64 w-full rounded-lg border border-ink-700 bg-black object-contain" />
              ) : (
                <p className="rounded-lg border border-dashed border-ink-700 p-3 text-[11px] text-amber-200">OCR did not run on this photograph.</p>
              )}
              <p className="mt-1 text-[10px] text-ink-500">{trace ? `${trace.ocrInput.source} · ${trace.ocrInput.width} × ${trace.ocrInput.height} px` : 'No trace stored (older scan).'}</p>
            </figure>
          </div>

          {!trace && (
            <p className="rounded-lg border border-amber-400/35 bg-amber-400/10 px-3 py-2 text-[11px] text-amber-100">
              This job was saved before Phase 18, so it has no pipeline trace. Retake or re-upload the photo to record one.
            </p>
          )}

          {trace && (
            <div className="grid gap-3 text-[11px] sm:grid-cols-2" data-testid="photo-debug-trace">
              <div className="rounded-xl border border-ink-700 bg-ink-950/50 p-2.5">
                <p className="mb-1 text-[10px] font-bold uppercase tracking-[0.14em] text-ink-400">Image path · I</p>
                <p><span className="text-ink-400">Capture ID:</span> <span className="font-mono" data-testid="photo-debug-capture-id">{trace.captureId ?? '—'}</span></p>
                <p><span className="text-ink-400">Photo size:</span> {trace.photoWidth} × {trace.photoHeight} px</p>
                <p><span className="text-ink-400">Original size:</span> {trace.originalWidth} × {trace.originalHeight} px</p>
                <p><span className="text-ink-400">Orientation:</span> {trace.orientation}</p>
                <p><span className="text-ink-400">Capture method:</span> {trace.captureMethod ?? '—'}</p>
                <p className="break-all"><span className="text-ink-400">Fingerprint:</span> <span className="font-mono">{trace.fingerprint ?? '—'}</span></p>
                <p><span className="text-ink-400">Detection:</span> {trace.detection.method} / {trace.detection.source} · score {trace.detection.score.toFixed(2)} · {trace.detection.confidence}</p>
                <p><span className="text-ink-400">Detected polygon:</span> {xy(trace.detection.polygon)}</p>
                <p><span className="text-ink-400">Crop box:</span> x {Math.round(trace.crop.x)}, y {Math.round(trace.crop.y)}, {Math.round(trace.crop.width)} × {Math.round(trace.crop.height)} px</p>
                <p><span className="text-ink-400">Perspective correction:</span> {trace.perspective.succeeded ? `yes · ${trace.perspective.outputWidth} × ${trace.perspective.outputHeight} px` : 'no'}</p>
                <p><span className="text-ink-400">OCR input:</span> {trace.ocrInput.source} · {trace.ocrInput.width} × {trace.ocrInput.height} px</p>
              </div>

              <div className="rounded-xl border border-ink-700 bg-ink-950/50 p-2.5">
                <p className="mb-1 text-[10px] font-bold uppercase tracking-[0.14em] text-ink-400">OCR, matches and decision · E–H</p>
                <p><span className="text-ink-400">Engine:</span> {trace.ocr.engine} · {trace.ocr.model}</p>
                <div className="mt-1 rounded-lg bg-black/40 p-2 font-mono text-[10px] leading-relaxed" data-testid="photo-debug-ocr-output">
                  <p>TOP: {trace.ocr.topText || '—'}</p>
                  <p>BOTTOM: {trace.ocr.bottomText || '—'}</p>
                </div>
                <p className="mt-1"><span className="text-ink-400">OCR confidence:</span> {trace.ocr.confidence != null ? `${Math.round(trace.ocr.confidence)}%` : '—'}</p>
                <div className="mt-1" data-testid="photo-debug-candidates">
                  <p className="text-ink-400">Candidates:</p>
                  {trace.candidates.length === 0 ? (
                    <p>No catalogue candidate.</p>
                  ) : (
                    <ul className="list-disc pl-4">
                      {trace.candidates.map((candidate) => (
                        <li key={`${candidate.language}:${candidate.id}`}>
                          {candidate.name} · {candidate.setName} {candidate.number} · score {Math.round(candidate.score * 100)}% (name {candidate.nameScore != null ? Math.round(candidate.nameScore * 100) : '—'}%, number {candidate.numberScore != null ? Math.round(candidate.numberScore * 100) : '—'}%{candidate.visualScore != null ? `, artwork ${Math.round(candidate.visualScore * 100)}%` : ''})
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                <p className="mt-1" data-testid="photo-debug-outcome"><span className="text-ink-400">Final outcome:</span> {trace.outcome.status}{decision ? ` · queue: ${decision.status}` : ''}</p>
                <p><span className="text-ink-400">Reason:</span> {decision?.reason ?? trace.outcome.reason ?? '—'}</p>
                <p className="mt-1" data-testid="photo-debug-timings">
                  <span className="text-ink-400">Durations:</span> detect {ms(trace.timingsMs.detect)} · crop {ms(trace.timingsMs.enhance)} · OCR {ms(trace.timingsMs.ocr)} · catalogue {ms(trace.timingsMs.catalogue)} · verify {ms(trace.timingsMs.verify)} · total {ms(trace.timingsMs.total)}
                </p>
              </div>
            </div>
          )}

          {trace && trace.detection.debug.length > 0 && (
            <details className="rounded-xl border border-ink-700 bg-ink-950/50 p-2.5 text-[10px] text-ink-300" data-testid="photo-debug-detector-log">
              <summary className="cursor-pointer font-semibold">Detector log</summary>
              <pre className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap font-mono">{trace.detection.debug.join('\n')}</pre>
            </details>
          )}
        </div>
      )}
    </section>
  );
}
