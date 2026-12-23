import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Check, Loader2, RefreshCw, RotateCcw, RotateCw, X } from 'lucide-react';
import type { MultiScanPoint, PhotoInput } from '@/types';
import { warpCardToCanvas } from '@/lib/cardDetect';
import { dataUrlToCanvas } from '@/lib/image';
import {
  manualQuadIsValid,
  orderManualQuad,
  rectToQuad,
  rotateCanvasBy,
  type CropRotation,
  type ManualQuad,
} from '@/lib/manualCrop';

interface CardCropEditorProps {
  photo: PhotoInput;
  existingCorners?: MultiScanPoint[][];
  /** Pre-fill the crop with the automatic detection when one exists. */
  initialQuad?: MultiScanPoint[];
  /** Photo Scan correction edits the whole job; Bulk Scan adds a missing card. */
  mode?: 'bulk' | 'photo';
  busy: boolean;
  progress?: string;
  error?: string | null;
  onClose: () => void;
  onConfirm: (quad: ManualQuad, rotation: CropRotation) => void;
  onCancelProcessing: () => void;
}

interface DragState {
  pointerId: number;
  kind: 'corner' | 'draw';
  index?: number;
  offsetX: number;
  offsetY: number;
  anchorX: number;
  anchorY: number;
}

function defaultQuad(width: number, height: number): ManualQuad {
  return rectToQuad(
    { x: width * 0.22, y: height * 0.1 },
    { x: width * 0.78, y: height * 0.9 },
    width,
    height
  );
}

function pointToSvg(svg: SVGSVGElement, clientX: number, clientY: number, width: number, height: number) {
  const rect = svg.getBoundingClientRect();
  const x = ((clientX - rect.left) / Math.max(1, rect.width)) * width;
  const y = ((clientY - rect.top) / Math.max(1, rect.height)) * height;
  return { x: Math.max(0, Math.min(width, x)), y: Math.max(0, Math.min(height, y)) };
}

export default function CardCropEditor({
  photo,
  existingCorners = [],
  initialQuad,
  mode = 'bulk',
  busy,
  progress,
  error,
  onClose,
  onConfirm,
  onCancelProcessing,
}: CardCropEditorProps) {
  const width = Math.max(1, Math.round(photo.width));
  const height = Math.max(1, Math.round(photo.height));
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const [sourceCanvas, setSourceCanvas] = useState<HTMLCanvasElement | null>(null);
  const [quad, setQuad] = useState<ManualQuad>(() => {
    if (initialQuad && initialQuad.length === 4 && manualQuadIsValid(initialQuad, width, height)) {
      return orderManualQuad(initialQuad) ?? defaultQuad(width, height);
    }
    return defaultQuad(width, height);
  });
  const [rotation, setRotation] = useState<CropRotation>(0);
  const [selectedCorner, setSelectedCorner] = useState(0);
  const [previewUrl, setPreviewUrl] = useState('');

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  useEffect(() => {
    let active = true;
    dataUrlToCanvas(photo.dataUrl)
      .then((canvas) => {
        if (active) setSourceCanvas(canvas);
      })
      .catch(() => {
        if (active) setSourceCanvas(null);
      });
    return () => {
      active = false;
    };
  }, [photo.dataUrl]);

  const valid = useMemo(() => manualQuadIsValid(quad, width, height), [quad, width, height]);

  useEffect(() => {
    if (!sourceCanvas || !valid) {
      setPreviewUrl('');
      return;
    }
    try {
      const base = warpCardToCanvas(sourceCanvas, quad, 320);
      const rotated = rotateCanvasBy(base, rotation);
      setPreviewUrl(rotated.toDataURL('image/jpeg', 0.9));
    } catch {
      setPreviewUrl('');
    }
  }, [sourceCanvas, quad, rotation, valid]);

  const updateCorner = useCallback((index: number, x: number, y: number) => {
    setQuad((previous) => {
      const next = previous.map((point, pointIndex) =>
        pointIndex === index
          ? { x: Math.max(0, Math.min(width, x)), y: Math.max(0, Math.min(height, y)) }
          : point
      );
      const ordered = orderManualQuad(next);
      return ordered ?? previous;
    });
  }, [height, width]);

  const handlePointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (busy) return;
    event.preventDefault();
    const svg = svgRef.current;
    if (!svg) return;
    const point = pointToSvg(svg, event.clientX, event.clientY, width, height);
    const handleElement = (event.target as Element).closest?.('[data-handle]');
    const handleIndex = handleElement ? Number(handleElement.getAttribute('data-handle')) : NaN;
    if (Number.isInteger(handleIndex) && handleIndex >= 0 && handleIndex < 4) {
      setSelectedCorner(handleIndex);
      dragRef.current = {
        pointerId: event.pointerId,
        kind: 'corner',
        index: handleIndex,
        offsetX: quad[handleIndex].x - point.x,
        offsetY: quad[handleIndex].y - point.y,
        anchorX: point.x,
        anchorY: point.y,
      };
    } else {
      dragRef.current = {
        pointerId: event.pointerId,
        kind: 'draw',
        offsetX: 0,
        offsetY: 0,
        anchorX: point.x,
        anchorY: point.y,
      };
      setQuad(rectToQuad(point, point, width, height));
    }
    try {
      svg.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture can fail on some browsers; pointer events still bubble.
    }
  };

  const handlePointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    const drag = dragRef.current;
    const svg = svgRef.current;
    if (!drag || !svg || drag.pointerId !== event.pointerId || busy) return;
    event.preventDefault();
    const point = pointToSvg(svg, event.clientX, event.clientY, width, height);
    if (drag.kind === 'corner' && drag.index != null) {
      updateCorner(drag.index, point.x + drag.offsetX, point.y + drag.offsetY);
    } else {
      setQuad(rectToQuad({ x: drag.anchorX, y: drag.anchorY }, point, width, height));
    }
  };

  const endDrag = (event: ReactPointerEvent<SVGSVGElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    try {
      svgRef.current?.releasePointerCapture(event.pointerId);
    } catch {
      // Ignore release errors.
    }
    if (drag.kind === 'draw') {
      setQuad((previous) => {
        if (manualQuadIsValid(previous, width, height)) return orderManualQuad(previous) ?? previous;
        return defaultQuad(width, height);
      });
    }
  };

  const nudgeSelected = (dx: number, dy: number) => {
    if (busy) return;
    const step = Math.max(width, height) * 0.008;
    const point = quad[selectedCorner];
    updateCorner(selectedCorner, point.x + dx * step, point.y + dy * step);
  };

  const rotate = (direction: -1 | 1) => {
    if (busy) return;
    setRotation((previous) => (((previous + direction * 90 + 360) % 360) as CropRotation));
  };

  const rotateLabels: Record<CropRotation, string> = {
    0: '0°',
    90: '90° right',
    180: '180°',
    270: '90° left',
  };

  const polygonPoints = (points: MultiScanPoint[]) => points.map((point) => `${point.x},${point.y}`).join(' ');

  return (
    <div
      className="fixed inset-0 z-50 overflow-y-auto bg-black/85 p-2 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Crop a missing card"
      data-testid="manual-crop-editor"
    >
      <div className="mx-auto w-full max-w-3xl rounded-2xl border border-ink-600 bg-ink-950 p-3 shadow-2xl sm:p-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="eyebrow text-accent-300">Manual crop</p>
            <h2 className="mt-0.5 text-lg font-extrabold text-white">{mode === 'photo' ? 'Crop the card in this photo' : 'Crop a missing card'}</h2>
            <p className="mt-1 text-xs leading-relaxed text-ink-300">
              Drag on the photo to draw a rectangle. Then drag the four round corners to fit the card. You can rotate the crop and check the preview before identification.
            </p>
          </div>
          <button
            type="button"
            className="btn-secondary h-11 min-w-11 shrink-0 px-3"
            onClick={busy ? onCancelProcessing : onClose}
            data-testid="manual-crop-close"
            aria-label={busy ? 'Cancel processing' : 'Close manual crop editor'}
          >
            {busy ? <X size={18} /> : <X size={18} />}
            <span className="sr-only">{busy ? 'Cancel processing' : 'Close'}</span>
          </button>
        </div>

        <div className="mt-3 grid gap-3 md:grid-cols-[minmax(0,1fr)_190px]">
          <div>
            <div className="relative w-full select-none overflow-hidden rounded-xl border border-ink-700 bg-ink-900">
              <img
                src={photo.dataUrl}
                alt="Original photo for manual cropping"
                className="pointer-events-none block h-auto w-full"
                draggable={false}
              />
              <svg
                ref={svgRef}
                viewBox={`0 0 ${width} ${height}`}
                preserveAspectRatio="none"
                className="absolute inset-0 h-full w-full"
                style={{ touchAction: 'none' }}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
                data-testid="manual-crop-svg"
              >
                {existingCorners.map((corners, index) => (
                  <polygon
                    key={`existing-${index}`}
                    data-existing-card={index}
                    points={polygonPoints(corners)}
                    fill="rgba(86, 231, 134, 0.06)"
                    stroke="rgba(86, 231, 134, 0.55)"
                    strokeWidth={Math.max(2, width * 0.004)}
                    strokeDasharray={`${width * 0.012} ${width * 0.01}`}
                    pointerEvents="none"
                  />
                ))}
                {quad && (
                  <polygon
                    points={polygonPoints(quad)}
                    fill="rgba(250, 204, 21, 0.12)"
                    stroke="#facc15"
                    strokeWidth={Math.max(3, width * 0.006)}
                    pointerEvents="none"
                  />
                )}
                {quad?.map((point, index) => (
                  <g key={`handle-${index}`}>
                    <circle
                      cx={point.x}
                      cy={point.y}
                      r={Math.max(width, height) * 0.075}
                      fill="transparent"
                      data-handle={index}
                      data-testid={`manual-crop-handle-${index}`}
                      style={{ cursor: 'grab' }}
                    />
                    <circle
                      cx={point.x}
                      cy={point.y}
                      r={Math.max(width, height) * 0.03}
                      fill={selectedCorner === index ? '#fde047' : '#ffffff'}
                      stroke="#0b1220"
                      strokeWidth={Math.max(3, width * 0.005)}
                      pointerEvents="none"
                    />
                    <text
                      x={point.x}
                      y={point.y + Math.max(width, height) * 0.012}
                      textAnchor="middle"
                      fontSize={Math.max(width, height) * 0.034}
                      fontWeight="700"
                      fill="#0b1220"
                      pointerEvents="none"
                    >
                      {index + 1}
                    </text>
                  </g>
                ))}
              </svg>
            </div>

            <div className="mt-2 flex flex-wrap items-center gap-2">
              <span className="rounded-full border border-ink-700 bg-ink-900 px-2.5 py-1 text-[11px] text-ink-300">
                Corner {selectedCorner + 1} selected
              </span>
              <button
                type="button"
                className="btn-secondary h-11 min-w-11 px-3 text-xs"
                onClick={() => rotate(-1)}
                disabled={busy}
                data-testid="manual-crop-rotate-left"
              >
                <RotateCcw size={15} /> Rotate left
              </button>
              <button
                type="button"
                className="btn-secondary h-11 min-w-11 px-3 text-xs"
                onClick={() => rotate(1)}
                disabled={busy}
                data-testid="manual-crop-rotate-right"
              >
                <RotateCw size={15} /> Rotate right
              </button>
              <span className="text-[11px] text-ink-400" data-testid="manual-crop-rotation">
                Rotation {rotateLabels[rotation]}
              </span>
              <button
                type="button"
                className="btn-ghost h-11 px-3 text-xs"
                onClick={() => {
                  setQuad(defaultQuad(width, height));
                  setRotation(0);
                }}
                disabled={busy}
                data-testid="manual-crop-reset"
              >
                <RefreshCw size={14} /> Reset
              </button>
            </div>

            <div className="mt-2 rounded-xl border border-ink-700 bg-ink-900/60 p-2">
              <p className="text-[11px] font-semibold text-ink-300">Fine adjust corner {selectedCorner + 1}</p>
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                <button type="button" className="btn-secondary h-11 w-11 justify-center p-0" onClick={() => nudgeSelected(0, -1)} disabled={busy} data-testid="manual-crop-nudge-up" aria-label="Move corner up">
                  <ArrowUp size={17} />
                </button>
                <button type="button" className="btn-secondary h-11 w-11 justify-center p-0" onClick={() => nudgeSelected(-1, 0)} disabled={busy} data-testid="manual-crop-nudge-left" aria-label="Move corner left">
                  <ArrowLeft size={17} />
                </button>
                <button type="button" className="btn-secondary h-11 w-11 justify-center p-0" onClick={() => nudgeSelected(1, 0)} disabled={busy} data-testid="manual-crop-nudge-right" aria-label="Move corner right">
                  <ArrowRight size={17} />
                </button>
                <button type="button" className="btn-secondary h-11 w-11 justify-center p-0" onClick={() => nudgeSelected(0, 1)} disabled={busy} data-testid="manual-crop-nudge-down" aria-label="Move corner down">
                  <ArrowDown size={17} />
                </button>
                <span className="ml-1 text-[10px] text-ink-500">Tap corner 1–4, then nudge it one small step at a time.</span>
              </div>
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <p className="text-xs font-semibold text-white">Card preview</p>
            <div className="w-32 shrink-0 self-center sm:w-40 md:w-full">
              {previewUrl ? (
                <img
                  src={previewUrl}
                  alt="Crop preview"
                  className="block aspect-[63/88] w-full rounded-xl border border-ink-700 bg-ink-900 object-cover shadow-lg"
                  data-testid="manual-crop-preview"
                />
              ) : (
                <div className="flex aspect-[63/88] w-full items-center justify-center rounded-xl border border-dashed border-ink-700 bg-ink-900 p-2 text-center text-[11px] text-ink-500" data-testid="manual-crop-preview-empty">
                  Draw or adjust the crop on the photo.
                </div>
              )}
            </div>
            {!valid && (
              <p className="text-[11px] text-amber-200" data-testid="manual-crop-invalid">
                The crop is too small. Drag the corners to make a larger card shape.
              </p>
            )}
            {error && (
              <p role="alert" className="rounded-lg border border-rose-400/30 bg-rose-400/10 px-2.5 py-2 text-[11px] text-rose-100" data-testid="manual-crop-error">
                {error}
              </p>
            )}
            {busy && (
              <div className="rounded-lg border border-accent-500/30 bg-accent-500/10 px-2.5 py-2 text-[11px] text-accent-100" role="status" data-testid="manual-crop-processing">
                <p className="flex items-center gap-1.5 font-semibold">
                  <Loader2 size={13} className="animate-spin" /> Identifying this crop…
                </p>
                <p className="mt-1 text-ink-300">{progress || 'Reading card text…'}</p>
              </div>
            )}
            <div className="mt-auto flex flex-col gap-2">
              {busy ? (
                <button
                  type="button"
                  className="btn-secondary min-h-[48px] w-full border-rose-400/40 px-3 text-xs text-rose-200"
                  onClick={onCancelProcessing}
                  data-testid="manual-crop-cancel-processing"
                >
                  Cancel processing
                </button>
              ) : (
                <button
                  type="button"
                  className="btn-primary min-h-[48px] w-full px-4 text-sm"
                  onClick={() => onConfirm(quad, rotation)}
                  disabled={!valid || !sourceCanvas}
                  data-testid="manual-crop-confirm"
                >
                  <Check size={16} /> Identify this crop
                </button>
              )}
              <button
                type="button"
                className="btn-secondary min-h-[44px] w-full px-3 text-xs"
                onClick={busy ? onCancelProcessing : onClose}
                data-testid="manual-crop-cancel"
              >
                {busy ? 'Cancel processing' : 'Cancel'}
              </button>
              <p className="text-[10px] leading-relaxed text-ink-500">
                {mode === 'photo'
                ? 'This exact crop goes through the normal identification pipeline. The original photograph is kept.'
                : 'Other detected cards are kept. This crop is added as a new card and goes through OCR and catalogue matching on its own.'}
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
