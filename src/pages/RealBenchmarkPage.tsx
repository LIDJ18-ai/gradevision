import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Image as ImageIcon,
  Loader2,
  Play,
  RefreshCw,
  Save,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { IdentifiedCard, LanguageCode } from '@/types';
import { searchCatalogueManual } from '@/lib/identify';
import { analyzeSinglePhoto } from '@/lib/multiScan';
import {
  benchmarkPhotoMeta,
  benchmarkPhotoToInput,
  buildBenchmarkExportText,
  clearBenchmarkData,
  deleteBenchmarkPhoto,
  evaluateRealPhotoRun,
  latestRunPerPhoto,
  listBenchmarkLabels,
  listBenchmarkPhotos,
  listBenchmarkRuns,
  saveBenchmarkLabel,
  saveBenchmarkPhoto,
  saveBenchmarkRun,
  summarizeRealBenchmark,
  truthCardFromCandidate,
  type BenchmarkLabel,
  type BenchmarkPhotoKind,
  type BenchmarkPhotoRecord,
  type BenchmarkRunResult,
  type BenchmarkSummaryGroup,
  type BenchmarkTruthCard,
} from '@/lib/realBenchmark';

interface DraftCard {
  truth: BenchmarkTruthCard | null;
}

interface LabelDraft {
  photoId: string;
  kind: BenchmarkPhotoKind;
  expectedCount: number;
  cards: DraftCard[];
  verified: boolean;
  notes: string;
}

function newId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `photo-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function formatMs(ms: number | null): string {
  if (ms == null) return '—';
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${Math.round(ms)} ms`;
}

function formatPercent(value: number | null): string {
  return value == null ? '—' : `${Math.round(value * 1000) / 10}%`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function loadImageSize(blob: Blob): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const image = new Image();
    image.onload = () => {
      const width = image.naturalWidth || 0;
      const height = image.naturalHeight || 0;
      URL.revokeObjectURL(url);
      resolve({ width, height });
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('The photograph could not be opened.'));
    };
    image.src = url;
  });
}

function PhotoThumb({ blob, alt }: { blob: Blob; alt: string }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const next = URL.createObjectURL(blob);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [blob]);
  return (
    <div className="flex h-28 w-24 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-ink-700 bg-ink-950">
      {url ? <img src={url} alt={alt} className="h-full w-full object-cover" /> : <ImageIcon size={20} className="text-ink-500" />}
    </div>
  );
}

function CardSlotEditor({
  index,
  truth,
  onChange,
  onRemove,
  canRemove,
}: {
  index: number;
  truth: BenchmarkTruthCard | null;
  onChange: (next: BenchmarkTruthCard | null) => void;
  onRemove?: () => void;
  canRemove: boolean;
}) {
  const [query, setQuery] = useState('');
  const [number, setNumber] = useState('');
  const [language, setLanguage] = useState<'' | LanguageCode>('');
  const [results, setResults] = useState<IdentifiedCard[]>([]);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState('');
  const [showManual, setShowManual] = useState(false);
  const [manualLanguage, setManualLanguage] = useState<'en' | 'ja'>('en');
  const [manualId, setManualId] = useState('');
  const [manualName, setManualName] = useState('');
  const [manualExpansion, setManualExpansion] = useState('');
  const [manualNumber, setManualNumber] = useState('');

  const useManualCard = () => {
    if (!manualId.trim() || !manualName.trim() || !manualExpansion.trim() || !manualNumber.trim()) {
      setError('Fill in catalogue ID, name, expansion and collector number for manual entry.');
      return;
    }
    setError('');
    onChange({
      key: `${manualLanguage}:${manualId.trim()}`,
      language: manualLanguage,
      id: manualId.trim(),
      name: manualName.trim(),
      setName: manualExpansion.trim(),
      expansion: manualExpansion.trim(),
      localId: manualNumber.trim(),
      collectorNumber: manualNumber.trim(),
      setOfficial: null,
      setTotal: null,
    });
  };

  const runSearch = async () => {
    if (!query.trim() && !number.trim()) {
      setError('Type a card name or collector number first.');
      return;
    }
    setSearching(true);
    setError('');
    try {
      const found = await searchCatalogueManual(query, number, language || null);
      setResults(found);
      if (found.length === 0) setError('No catalogue card matched. Check the name, number and language.');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Catalogue search failed.');
    } finally {
      setSearching(false);
    }
  };

  const updateTruth = (patch: Partial<BenchmarkTruthCard>) => {
    if (!truth) return;
    onChange({ ...truth, ...patch });
  };

  return (
    <div className="rounded-xl border border-ink-700 bg-ink-950/60 p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <p className="text-sm font-semibold text-white">Card {index + 1} ground truth</p>
        {canRemove && onRemove && (
          <button type="button" onClick={onRemove} className="btn-ghost px-2 py-1 text-xs text-ink-300">
            <X size={13} /> Remove
          </button>
        )}
      </div>

      {truth ? (
        <div className="space-y-3">
          <div className="rounded-lg border border-emerald-400/30 bg-emerald-400/10 p-3 text-xs text-emerald-100">
            <p className="flex items-center gap-2 font-semibold text-emerald-200">
              <CheckCircle2 size={14} /> Exact catalogue printing selected
            </p>
            <p className="mt-1 break-all font-mono text-[11px] text-emerald-100/80">{truth.key}</p>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="block text-xs text-ink-300">
              Pokémon name
              <input
                className="input mt-1 w-full"
                value={truth.name}
                onChange={(event) => updateTruth({ name: event.target.value })}
              />
            </label>
            <label className="block text-xs text-ink-300">
              Expansion
              <input
                className="input mt-1 w-full"
                value={truth.expansion}
                onChange={(event) => updateTruth({ expansion: event.target.value })}
              />
            </label>
            <label className="block text-xs text-ink-300">
              Collector number
              <input
                className="input mt-1 w-full"
                value={truth.collectorNumber}
                onChange={(event) => updateTruth({ collectorNumber: event.target.value, localId: event.target.value })}
              />
            </label>
          </div>
          <p className="text-xs text-ink-400">
            Language: {truth.language.toUpperCase()} · Set: {truth.setName}
            {truth.setOfficial ? ` · Printed total ${truth.setOfficial}` : ''}. Exact-printing scoring uses the selected
            catalogue key. Edit name, expansion or number only to record what is printed on your physical card.
          </p>
          <button type="button" className="btn-secondary px-3 py-1.5 text-xs" onClick={() => onChange(null)}>
            Change card
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="grid gap-2 sm:grid-cols-[1fr_140px_110px_auto]">
            <input
              className="input w-full"
              placeholder="Card name, e.g. Charizard"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void runSearch();
              }}
            />
            <input
              className="input w-full"
              placeholder="Number e.g. 4"
              value={number}
              onChange={(event) => setNumber(event.target.value)}
            />
            <select
              className="input w-full"
              value={language}
              onChange={(event) => setLanguage(event.target.value as '' | LanguageCode)}
              aria-label="Catalogue language"
            >
              <option value="">Auto</option>
              <option value="en">English</option>
              <option value="ja">Japanese</option>
            </select>
            <button type="button" className="btn-primary px-4 py-2 text-sm" onClick={() => void runSearch()} disabled={searching}>
              {searching ? <Loader2 size={15} className="animate-spin" /> : <Search size={15} />}
              Search
            </button>
          </div>
          {error && <p className="text-xs text-amber-300">{error}</p>}
          {results.length > 0 && (
            <div className="max-h-64 space-y-2 overflow-auto pr-1">
              {results.map((candidate) => (
                <div
                  key={candidate.key}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-ink-700 bg-ink-900/70 p-3"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-white">
                      {candidate.name}{' '}
                      <span className="font-normal text-ink-400">· {candidate.setName}</span>
                    </p>
                    <p className="mt-0.5 text-xs text-ink-400">
                      {candidate.language.toUpperCase()} · #{candidate.localId}
                      {candidate.setOfficial ? `/${candidate.setOfficial}` : ''} · {candidate.id}
                    </p>
                  </div>
                  <button
                    type="button"
                    className="btn-secondary shrink-0 px-3 py-1.5 text-xs"
                    onClick={() => onChange(truthCardFromCandidate(candidate))}
                  >
                    Select exact printing
                  </button>
                </div>
              ))}
            </div>
          )}
          <div className="border-t border-ink-800 pt-3">
            <button
              type="button"
              className="text-xs font-semibold text-ink-300 underline decoration-ink-600 underline-offset-2 hover:text-white"
              onClick={() => setShowManual((value) => !value)}
            >
              {showManual ? 'Hide manual entry' : 'Enter catalogue ID manually (if search finds nothing)'}
            </button>
            {showManual && (
              <div className="mt-3 space-y-2 rounded-lg border border-ink-700 bg-ink-900/50 p-3">
                <div className="grid gap-2 sm:grid-cols-4">
                  <select
                    className="input w-full"
                    value={manualLanguage}
                    onChange={(event) => setManualLanguage(event.target.value as 'en' | 'ja')}
                    aria-label="Manual language"
                  >
                    <option value="en">English</option>
                    <option value="ja">Japanese</option>
                  </select>
                  <input className="input w-full" placeholder="Catalogue ID e.g. neo1-70" value={manualId} onChange={(event) => setManualId(event.target.value)} />
                  <input className="input w-full" placeholder="Pokémon name" value={manualName} onChange={(event) => setManualName(event.target.value)} />
                  <input className="input w-full" placeholder="Collector no. e.g. 70" value={manualNumber} onChange={(event) => setManualNumber(event.target.value)} />
                </div>
                <div className="grid gap-2 sm:grid-cols-[1fr_auto]">
                  <input className="input w-full" placeholder="Expansion / set name" value={manualExpansion} onChange={(event) => setManualExpansion(event.target.value)} />
                  <button type="button" className="btn-secondary px-3 py-1.5 text-xs" onClick={useManualCard}>
                    Use manual ground truth
                  </button>
                </div>
                <p className="text-xs text-ink-400">
                  The catalogue ID must match PokeScan's card key, for example <span className="font-mono">neo1-70</span>. Exact-printing scoring compares this key.
                </p>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function MetricCard({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-xl border border-ink-800 bg-ink-900/50 p-4">
      <p className="text-xs font-semibold uppercase tracking-wide text-ink-400">{label}</p>
      <p className="mt-1 text-2xl font-bold text-white">{value}</p>
      {hint && <p className="mt-1 text-xs text-ink-400">{hint}</p>}
    </div>
  );
}

function SummaryPanel({ group, title }: { group: BenchmarkSummaryGroup; title: string }) {
  return (
    <div className="panel p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-base font-semibold text-white">{title}</h3>
        <p className="text-xs text-ink-400">
          {group.runs} photo(s) · {group.expected} expected card(s)
        </p>
      </div>
      {group.runs === 0 ? (
        <p className="mt-3 text-sm text-ink-400">No verified benchmark runs in this group yet.</p>
      ) : (
        <>
          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
            <MetricCard label="Exact top-1" value={formatPercent(group.exactPrintingAccuracy)} hint={`${group.exactTop1}/${group.expected} cards`} />
            <MetricCard label="Exact top-3" value={formatPercent(group.top3Accuracy)} hint={`${group.exactTop3}/${group.expected} cards`} />
            <MetricCard label="Detection recall" value={formatPercent(group.detectionRecall)} hint={`${group.matched}/${group.expected} expected`} />
            <MetricCard label="Detection precision" value={formatPercent(group.detectionPrecision)} hint={`${group.matched}/${group.detected} detected`} />
            <MetricCard label="Collector number" value={formatPercent(group.collectorNumberAccuracy)} hint={`${group.correctCollectorNumber}/${group.expected} correct`} />
            <MetricCard label="Expansion/set" value={formatPercent(group.setRecognitionAccuracy)} hint={`${group.correctExpansion}/${group.expected} correct`} />
          </div>
          <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <MetricCard label="Avg per photo" value={formatMs(group.averageTotalMs)} />
            <MetricCard label="Avg per card" value={formatMs(group.averagePerCardMs)} />
            <MetricCard label="Fastest" value={formatMs(group.fastestMs)} />
            <MetricCard label="Slowest" value={formatMs(group.slowestMs)} />
          </div>
          <p className="mt-3 text-xs text-ink-400">
            Missed: {group.missed} · False detections: {group.falseDetections} · Duplicate detections: {group.duplicateDetections} · Wrong top-1: {group.wrongTop1}
          </p>
          {group.commonErrors.length > 0 && (
            <div className="mt-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-ink-400">Most common errors</p>
              <ul className="mt-2 space-y-1.5 text-sm text-ink-200">
                {group.commonErrors.map((item) => (
                  <li key={item.label} className="flex items-center justify-between gap-3 rounded-lg bg-ink-900/60 px-3 py-1.5">
                    <span className="min-w-0 truncate">{item.label}</span>
                    <span className="num shrink-0 font-semibold text-amber-300">{item.count}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function RunDetails({ run }: { run: BenchmarkRunResult }) {
  return (
    <div className="mt-3 rounded-xl border border-ink-700 bg-ink-950/70 p-4 text-sm">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-300">
        <span className="font-semibold text-white">Run {new Date(run.createdAt).toLocaleString()}</span>
        <span>Total {formatMs(run.totalMs)}</span>
        <span>Detection {formatMs(run.detectionMs)}</span>
        <span>Visual match {formatMs(run.visualMs)}</span>
        <span>OCR {formatMs(run.ocrMs)}</span>
        <span>
          Expected {run.expectedCount} · Detected {run.detectedCount} · Missed {run.missedCount} · False {run.falseDetections} · Duplicate {run.duplicateDetections}
        </span>
      </div>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[720px] text-left text-xs">
          <thead className="text-ink-400">
            <tr>
              <th className="py-1.5 pr-3">Expected</th>
              <th className="py-1.5 pr-3">Scanner top-1</th>
              <th className="py-1.5 pr-3">Exact</th>
              <th className="py-1.5 pr-3">Name / set / number</th>
              <th className="py-1.5 pr-3">Status</th>
              <th className="py-1.5">Card time</th>
            </tr>
          </thead>
          <tbody className="text-ink-200">
            {run.cards.map((card) => (
              <tr key={card.expectedKey} className="border-t border-ink-800">
                <td className="py-2 pr-3">
                  {card.expectedName} · {card.expectedSet} · #{card.expectedNumber}
                </td>
                <td className="py-2 pr-3">
                  {card.detected ? (
                    <>
                      {card.top1Name ?? 'No candidate'} · {card.top1SetName ?? '—'} · #{card.top1LocalId ?? '—'}
                    </>
                  ) : (
                    <span className="text-rose-300">Not detected</span>
                  )}
                </td>
                <td className="py-2 pr-3 font-semibold">
                  {card.exactTop1 ? <span className="text-emerald-300">Yes (top-1)</span> : card.exactTop3 ? <span className="text-amber-300">Top-3 only</span> : <span className="text-rose-300">No</span>}
                </td>
                <td className="py-2 pr-3">
                  {card.correctPokemon ? '✓' : '✗'} name · {card.correctExpansion ? '✓' : '✗'} set · {card.correctCollectorNumber ? '✓' : '✗'} no.
                </td>
                <td className="py-2 pr-3">
                  {card.status ?? '—'} ({card.confidence ?? '—'})
                </td>
                <td className="py-2">{formatMs(card.totalMs)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {run.extraDetections.length > 0 && (
        <p className="mt-2 text-xs text-amber-300">
          Extra detections: {run.extraDetections.map((item) => `${item.top1Name ?? 'Unknown'} (${item.status})`).join(', ')}
        </p>
      )}
    </div>
  );
}

export default function RealBenchmarkPage() {
  const [photos, setPhotos] = useState<BenchmarkPhotoRecord[]>([]);
  const [labels, setLabels] = useState<Record<string, BenchmarkLabel>>({});
  const [runs, setRuns] = useState<BenchmarkRunResult[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [uploading, setUploading] = useState(false);
  const [draft, setDraft] = useState<LabelDraft | null>(null);
  const [runningPhotoId, setRunningPhotoId] = useState<string | null>(null);
  const [runMessage, setRunMessage] = useState('');
  const [expandedResult, setExpandedResult] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState('');
  const uploadRef = useRef<HTMLInputElement>(null);

  const refresh = async () => {
    try {
      const [nextPhotos, nextLabels, nextRuns] = await Promise.all([
        listBenchmarkPhotos(),
        listBenchmarkLabels(),
        listBenchmarkRuns(),
      ]);
      setPhotos(nextPhotos);
      setLabels(Object.fromEntries(nextLabels.map((label) => [label.photoId, label])));
      setRuns(nextRuns);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Benchmark data could not be loaded.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void refresh();
  }, []);

  const latestByPhoto = useMemo(() => {
    const map = new Map<string, BenchmarkRunResult>();
    for (const run of latestRunPerPhoto(runs)) map.set(run.photoId, run);
    return map;
  }, [runs]);
  const summary = useMemo(() => summarizeRealBenchmark(runs), [runs]);

  const handleUpload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploading(true);
    setError('');
    try {
      for (const file of Array.from(files)) {
        if (!file.type.startsWith('image/')) {
          setError(`${file.name}: not an image. Skipped.`);
          continue;
        }
        if (file.size > 25 * 1024 * 1024) {
          setError(`${file.name}: larger than 25 MB. Skipped.`);
          continue;
        }
        const size = await loadImageSize(file);
        const record: BenchmarkPhotoRecord = {
          id: newId(),
          fileName: file.name,
          mimeType: file.type,
          size: file.size,
          width: size.width,
          height: size.height,
          createdAt: new Date().toISOString(),
          blob: file,
        };
        await saveBenchmarkPhoto(record);
      }
      await refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'The photo could not be saved.');
    } finally {
      setUploading(false);
      if (uploadRef.current) uploadRef.current.value = '';
    }
  };

  const openLabelEditor = (photo: BenchmarkPhotoRecord) => {
    const existing = labels[photo.id];
    if (existing) {
      setDraft({
        photoId: existing.photoId,
        kind: existing.kind,
        expectedCount: existing.expectedCount,
        cards: existing.cards.map((truth) => ({ truth: { ...truth } })),
        verified: existing.verified,
        notes: existing.notes,
      });
    } else {
      setDraft({ photoId: photo.id, kind: 'single', expectedCount: 1, cards: [{ truth: null }], verified: false, notes: '' });
    }
    setError('');
    setExpandedResult(null);
  };

  const changeDraftKind = (kind: BenchmarkPhotoKind) => {
    if (!draft) return;
    const count = kind === 'single' ? 1 : Math.max(2, draft.expectedCount);
    const cards = Array.from({ length: count }, (_, index) => draft.cards[index] ?? { truth: null });
    setDraft({ ...draft, kind, expectedCount: count, cards });
  };

  const changeDraftCount = (count: number) => {
    if (!draft) return;
    const safe = Math.max(1, Math.min(10, count));
    const cards = Array.from({ length: safe }, (_, index) => draft.cards[index] ?? { truth: null });
    setDraft({ ...draft, expectedCount: safe, cards });
  };

  const saveDraft = async () => {
    if (!draft) return;
    setError('');
    if (draft.cards.length !== draft.expectedCount) {
      setError('The number of labeled cards must match the expected card count.');
      return;
    }
    for (let i = 0; i < draft.cards.length; i++) {
      const truth = draft.cards[i].truth;
      if (!truth) {
        setError(`Select the exact catalogue card for card ${i + 1}.`);
        return;
      }
      if (!truth.name.trim() || !truth.expansion.trim() || !truth.collectorNumber.trim()) {
        setError(`Fill in name, expansion and collector number for card ${i + 1}.`);
        return;
      }
    }
    const label: BenchmarkLabel = {
      photoId: draft.photoId,
      kind: draft.kind,
      expectedCount: draft.expectedCount,
      cards: draft.cards.map((card) => card.truth!),
      verified: draft.verified,
      notes: draft.notes.trim(),
      updatedAt: new Date().toISOString(),
    };
    try {
      await saveBenchmarkLabel(label);
      setLabels((current) => ({ ...current, [label.photoId]: label }));
      setDraft(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'The label could not be saved.');
    }
  };

  const runPhoto = async (photo: BenchmarkPhotoRecord, label: BenchmarkLabel) => {
    setRunningPhotoId(photo.id);
    setRunMessage(`Preparing ${photo.fileName}…`);
    setError('');
    try {
      const input = await benchmarkPhotoToInput(photo);
      setRunMessage(`Scanning ${photo.fileName}…`);
      const result = await analyzeSinglePhoto(input, {
        maxCards: Math.max(10, label.expectedCount),
        skipCardmarket: true,
        onProgress: (progress) => setRunMessage(progress.message),
      });
      const evaluated = evaluateRealPhotoRun(result, label, photo.fileName);
      await saveBenchmarkRun(evaluated);
      setRuns((current) => [evaluated, ...current]);
      setExpandedResult(photo.id);
      setRunMessage('');
    } catch (caught) {
      setError(`Benchmark scan failed for ${photo.fileName}: ${caught instanceof Error ? caught.message : String(caught)}`);
      setRunMessage('');
    } finally {
      setRunningPhotoId(null);
    }
  };

  const runAllLabelled = async () => {
    setBusyAction('run-all');
    setError('');
    try {
      for (const photo of photos) {
        const label = labels[photo.id];
        if (!label || !label.verified) continue;
        await runPhoto(photo, label);
      }
    } finally {
      setBusyAction('');
    }
  };

  const removePhoto = async (photo: BenchmarkPhotoRecord) => {
    if (!window.confirm(`Delete ${photo.fileName} and its benchmark labels and results from this browser?`)) return;
    try {
      await deleteBenchmarkPhoto(photo.id);
      if (draft?.photoId === photo.id) setDraft(null);
      await refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'The photo could not be deleted.');
    }
  };

  const exportResults = () => {
    const text = buildBenchmarkExportText(photos.map(benchmarkPhotoMeta), Object.values(labels), runs);
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `pokescan-real-benchmark-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  };

  const clearEverything = async () => {
    if (!window.confirm('Delete all private benchmark photos, labels and results from this browser? Normal PokeScan history is not touched.')) return;
    setBusyAction('clear');
    try {
      await clearBenchmarkData();
      setDraft(null);
      setExpandedResult(null);
      await refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Benchmark data could not be cleared.');
    } finally {
      setBusyAction('');
    }
  };

  const labelledCount = Object.values(labels).filter((label) => label.verified).length;

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:py-10">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="eyebrow">Private real-photo benchmark</p>
          <h1 className="mt-1.5 text-2xl font-bold tracking-tight text-white sm:text-3xl">Test the real scanner</h1>
          <p className="mt-2 max-w-3xl text-sm leading-relaxed text-ink-300">
            Upload your own photographs of physical Pokémon cards, label the exact printing, and run PokeScan against
            them. This page uses the same scanner code but keeps its own local storage separate from history, buying
            lists and Cardmarket data.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn-secondary px-3 py-2 text-sm" onClick={() => void refresh()}>
            <RefreshCw size={15} /> Refresh
          </button>
          <button type="button" className="btn-secondary px-3 py-2 text-sm" onClick={exportResults} disabled={photos.length === 0}>
            <Download size={15} /> Export JSON
          </button>
          <button
            type="button"
            className="btn-secondary px-3 py-2 text-sm text-rose-200"
            onClick={() => void clearEverything()}
            disabled={busyAction === 'clear' || photos.length === 0}
          >
            <Trash2 size={15} /> Clear benchmark data
          </button>
        </div>
      </div>

      <div className="mb-6 flex items-start gap-3 rounded-2xl border border-sky-400/30 bg-sky-400/[0.08] p-4 text-sm leading-relaxed text-sky-50/85">
        <AlertTriangle size={18} className="mt-0.5 shrink-0 text-sky-300" />
        <div>
          <p className="font-semibold text-sky-100">Private and local only</p>
          <p className="mt-1">
            Photos are stored only in this browser in a separate IndexedDB database named{' '}
            <span className="font-mono text-xs">pokescan-real-benchmark</span>. They are not published to the website or
            uploaded to any server. Benchmark runs skip Cardmarket pricing and never write normal scan history, buying
            lists, bulk sessions or Cardmarket mappings. The exported JSON contains labels and results, not photo
            files. Catalogue composites are not used here.
          </p>
        </div>
      </div>

      {error && (
        <div className="mb-5 rounded-xl border border-rose-400/40 bg-rose-400/10 p-3 text-sm text-rose-100">{error}</div>
      )}

      <div className="panel mb-6 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-white">1. Add real photographs</h2>
            <p className="mt-1 text-sm text-ink-400">
              Use photographs of physical cards with your phone or camera. One photo can contain 1–10 cards. Files stay
              in this browser.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <input
              ref={uploadRef}
              type="file"
              accept="image/*"
              multiple
              className="hidden"
              onChange={(event) => void handleUpload(event.target.files)}
            />
            <button type="button" className="btn-primary px-4 py-2 text-sm" onClick={() => uploadRef.current?.click()} disabled={uploading}>
              {uploading ? <Loader2 size={15} className="animate-spin" /> : <Upload size={15} />}
              Add photos
            </button>
          </div>
        </div>
        <p className="mt-2 text-xs text-ink-500">
          Stored: {photos.length} photo(s) · Verified labels: {labelledCount} · Benchmark runs: {runs.length}
        </p>
      </div>

      {draft && (
        <div className="panel mb-6 p-5">
          <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-white">
                2. Label {photos.find((photo) => photo.id === draft.photoId)?.fileName ?? 'photograph'}
              </h2>
              <p className="mt-1 text-sm text-ink-400">
                Pick the exact catalogue printing for every card that should be in the photo. Search by name and
                collector number, then select the correct expansion and printing.
              </p>
            </div>
            <button type="button" className="btn-ghost px-2 py-1 text-xs text-ink-300" onClick={() => setDraft(null)}>
              <X size={14} /> Close
            </button>
          </div>

          <div className="mb-4 flex flex-wrap items-end gap-4">
            <div>
              <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-ink-400">Photograph type</p>
              <div className="inline-flex rounded-lg border border-ink-700 bg-ink-950 p-1">
                {(['single', 'multi'] as const).map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    className={`rounded-md px-3 py-1.5 text-sm font-semibold ${
                      draft.kind === kind ? 'bg-accent-500/20 text-accent-200' : 'text-ink-300 hover:text-white'
                    }`}
                    onClick={() => changeDraftKind(kind)}
                  >
                    {kind === 'single' ? 'Single card' : 'Multiple cards'}
                  </button>
                ))}
              </div>
            </div>
            {draft.kind === 'multi' && (
              <label className="block text-xs font-semibold uppercase tracking-wide text-ink-400">
                Expected number of cards (2–10)
                <input
                  type="number"
                  min={2}
                  max={10}
                  className="input mt-1.5 block w-28"
                  value={draft.expectedCount}
                  onChange={(event) => changeDraftCount(Number(event.target.value) || 2)}
                />
              </label>
            )}
          </div>

          <div className="space-y-3">
            {draft.cards.map((card, index) => (
              <CardSlotEditor
                key={index}
                index={index}
                truth={card.truth}
                canRemove={draft.kind === 'multi' && draft.cards.length > 2}
                onRemove={() => {
                  const cards = draft.cards.filter((_, i) => i !== index);
                  setDraft({ ...draft, cards, expectedCount: cards.length });
                }}
                onChange={(truth) => {
                  const cards = draft.cards.map((item, i) => (i === index ? { truth } : item));
                  setDraft({ ...draft, cards });
                }}
              />
            ))}
          </div>

          <div className="mt-4 space-y-3">
            <label className="block text-xs text-ink-300">
              Private notes (optional)
              <textarea
                className="input mt-1 min-h-[64px] w-full"
                value={draft.notes}
                onChange={(event) => setDraft({ ...draft, notes: event.target.value })}
                placeholder="Lighting, sleeve, toploader, angle, language, overlapping cards…"
              />
            </label>
            <label className="flex items-start gap-2 text-sm text-ink-200">
              <input
                type="checkbox"
                className="mt-1"
                checked={draft.verified}
                onChange={(event) => setDraft({ ...draft, verified: event.target.checked })}
              />
              <span>
                I verified that every selected catalogue card is the exact physical printing in this photograph. Only
                verified labels are scored in the benchmark.
              </span>
            </label>
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn-primary px-4 py-2 text-sm" onClick={() => void saveDraft()}>
                <Save size={15} /> Save ground truth
              </button>
              <button type="button" className="btn-secondary px-4 py-2 text-sm" onClick={() => setDraft(null)}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="panel mb-6 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-white">Benchmark photographs</h2>
            <p className="mt-1 text-sm text-ink-400">
              Label each photo, then run the scanner. Each run compares the scanner result with the saved ground truth.
            </p>
          </div>
          <button
            type="button"
            className="btn-secondary px-3 py-2 text-sm"
            onClick={() => void runAllLabelled()}
            disabled={runningPhotoId != null || busyAction === 'run-all' || labelledCount === 0}
          >
            {busyAction === 'run-all' ? <Loader2 size={15} className="animate-spin" /> : <Play size={15} />}
            Run all labelled photos ({labelledCount})
          </button>
        </div>
        {runMessage && (
          <p className="mt-3 flex items-center gap-2 text-sm text-accent-200">
            <Loader2 size={14} className="animate-spin" /> {runMessage}
          </p>
        )}

        {loading ? (
          <p className="mt-5 text-sm text-ink-400">Loading private benchmark data…</p>
        ) : photos.length === 0 ? (
          <div className="mt-5 rounded-xl border border-dashed border-ink-700 p-6 text-center text-sm text-ink-400">
            No benchmark photographs yet. Use “Add photos” above to upload real photographs of physical cards.
          </div>
        ) : (
          <div className="mt-4 space-y-3">
            {photos.map((photo) => {
              const label = labels[photo.id];
              const latest = latestByPhoto.get(photo.id);
              const running = runningPhotoId === photo.id;
              return (
                <div key={photo.id} className="rounded-xl border border-ink-800 bg-ink-900/40 p-4">
                  <div className="flex flex-wrap items-start gap-4">
                    <PhotoThumb blob={photo.blob} alt={photo.fileName} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold text-white">{photo.fileName}</p>
                      <p className="mt-0.5 text-xs text-ink-400">
                        {photo.width}×{photo.height} · {formatBytes(photo.size)} · added{' '}
                        {new Date(photo.createdAt).toLocaleDateString()}
                      </p>
                      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                        {label ? (
                          <span
                            className={`rounded-full border px-2 py-0.5 font-semibold ${
                              label.verified
                                ? 'border-emerald-400/40 bg-emerald-400/10 text-emerald-200'
                                : 'border-amber-400/40 bg-amber-400/10 text-amber-200'
                            }`}
                          >
                            {label.verified ? 'Verified label' : 'Draft label'} · {label.kind === 'single' ? '1 card' : `${label.expectedCount} cards`}
                          </span>
                        ) : (
                          <span className="rounded-full border border-ink-600 px-2 py-0.5 text-ink-400">Unlabelled</span>
                        )}
                        {latest && (
                          <span
                            className={`rounded-full border px-2 py-0.5 font-semibold ${
                              latest.exactTop1 === latest.expectedCount
                                ? 'border-emerald-400/40 bg-emerald-400/10 text-emerald-200'
                                : 'border-amber-400/40 bg-amber-400/10 text-amber-200'
                            }`}
                          >
                            Latest: {latest.exactTop1}/{latest.expectedCount} exact · {formatMs(latest.totalMs)}
                          </span>
                        )}
                      </div>
                      {label && (
                        <p className="mt-2 text-xs text-ink-300">
                          Ground truth: {label.cards.map((card) => `${card.name} · ${card.expansion} · #${card.collectorNumber}`).join(' | ')}
                        </p>
                      )}
                      {latest && latest.missedCount + latest.falseDetections + latest.duplicateDetections > 0 && (
                        <p className="mt-1 text-xs text-amber-300">
                          Expected {latest.expectedCount}, detected {latest.detectedCount} · missed {latest.missedCount} · false {latest.falseDetections} · duplicate {latest.duplicateDetections}
                        </p>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button type="button" className="btn-secondary px-3 py-1.5 text-xs" onClick={() => openLabelEditor(photo)} disabled={running}>
                        {label ? 'Edit label' : 'Label photo'}
                      </button>
                      <button
                        type="button"
                        className="btn-primary px-3 py-1.5 text-xs"
                        onClick={() => label && void runPhoto(photo, label)}
                        disabled={running || runningPhotoId != null || !label?.verified}
                        title={!label ? 'Save a verified label first' : !label.verified ? 'Tick the verified ground-truth box first' : 'Run the scanner'}
                      >
                        {running ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} />}
                        {running ? 'Scanning…' : 'Run benchmark'}
                      </button>
                      {latest && (
                        <button
                          type="button"
                          className="btn-ghost px-3 py-1.5 text-xs text-ink-300"
                          onClick={() => setExpandedResult(expandedResult === photo.id ? null : photo.id)}
                        >
                          {expandedResult === photo.id ? 'Hide result' : 'View result'}
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn-ghost px-2 py-1.5 text-xs text-rose-200"
                        onClick={() => void removePhoto(photo)}
                        disabled={running}
                        aria-label={`Delete ${photo.fileName}`}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                  {expandedResult === photo.id && latest && <RunDetails run={latest} />}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="mb-4">
        <h2 className="text-lg font-semibold text-white">Report</h2>
        <p className="mt-1 text-sm text-ink-400">
          Uses the latest run for each photograph. Real photographs only; catalogue composites are reported separately
          in the project benchmark. Timing values are measured in this browser on this device.
        </p>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <SummaryPanel group={summary.single} title="Single-card photographs" />
        <SummaryPanel group={summary.multi} title="Multi-card photographs" />
      </div>
      <div className="mt-4">
        <SummaryPanel group={summary.total} title="All real photographs" />
      </div>
    </div>
  );
}
