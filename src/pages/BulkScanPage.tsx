import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  Check,
  Copy,
  Download,
  Layers,
  Loader2,
  Pause,
  Pencil,
  Play,
  Plus,
  Save,
  ScanLine,
  Trash2,
} from 'lucide-react';
import type {
  BulkScanEntry,
  BulkScanSession,
  ConditionCode,
  IdentifiedCard,
  LanguageCode,
  MultiScanResult,
  PhotoInput,
} from '@/types';
import { CONDITION_BY_CODE, LANGUAGES, conditionOptionsFor, languageLabel } from '@/data/languages';
import { parsePercentageInput } from '@/lib/calculator';
import { cardNumberLabel, formatDateTime, formatEur, formatPercent } from '@/lib/format';
import { priceReferenceBadge, priceReferenceLabel } from '@/lib/pricing';
import {
  bulkSessionCsvFilename,
  bulkSessionToCsv,
  deleteBulkSession,
  entryBuyingPrice,
  entryReference,
  listBulkSessions,
  makeBulkEntry,
  makeBulkSession,
  pickDefaultVariant,
  putBulkSession,
  sanitizeQuantity,
  summarizeBulkSession,
} from '@/lib/bulkScan';
import {
  loadLanguagePreference,
  loadPreferences,
  saveLanguagePreference,
  savePreferences,
} from '@/lib/preferences';
import { openCameraStream, stopCameraStream } from '@/lib/camera';
import { variantLabel } from '@/lib/variants';
import { analyzeManualCard, analyzeSinglePhoto } from '@/lib/multiScan';
import { dataUrlToCanvas } from '@/lib/image';
import type { CropRotation, ManualQuad } from '@/lib/manualCrop';
import {
  bulkAutoAddKey,
  bulkAutoCandidate,
  hashPhotoFingerprint,
  nextManualBatchIndex,
  type BulkBatchItem,
} from '@/lib/bulkBatch';
import ScanPage from '@/pages/ScanPage';
import BulkBatchResults from '@/components/BulkBatchResults';
import BulkEntryEditor from '@/components/BulkEntryEditor';
import CardCropEditor from '@/components/CardCropEditor';

const ACTIVE_SESSION_KEY = 'pokescan:bulk-active:v1';
const PERCENT_PRESETS = [70, 75, 80, 85, 90];

type BulkStage = 'library' | 'capture' | 'identify' | 'cards';

function rememberActiveSession(id: string | null): void {
  try {
    if (id) window.localStorage.setItem(ACTIVE_SESSION_KEY, id);
    else window.localStorage.removeItem(ACTIVE_SESSION_KEY);
  } catch {
    // Private browsing: keep the active session in memory only.
  }
}

function scrollTop(): void {
  window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
}

function QuantityField({
  value,
  onCommit,
  testId,
}: {
  value: number;
  onCommit: (next: number) => void;
  testId?: string;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => {
    setText(String(value));
  }, [value]);

  const commit = () => {
    const parsed = Number(text);
    if (Number.isInteger(parsed) && parsed >= 1) {
      onCommit(parsed);
    } else {
      setText(String(value));
    }
  };

  return (
    <input
      type="number"
      min={1}
      step={1}
      inputMode="numeric"
      aria-label="Quantity"
      className="field num h-9 w-20 py-1.5 text-center"
      value={text}
      onChange={(event) => setText(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          commit();
          (event.target as HTMLInputElement).blur();
        }
      }}
      data-testid={testId}
    />
  );
}

export default function BulkScanPage() {
  const [sessions, setSessions] = useState<BulkScanSession[]>([]);
  const [session, setSession] = useState<BulkScanSession | null>(null);
  const [stage, setStage] = useState<BulkStage>('library');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [photo, setPhoto] = useState<PhotoInput | null>(null);
  const [autoOpenCamera, setAutoOpenCamera] = useState(false);
  const [lastPhotoSource, setLastPhotoSource] = useState<'camera' | 'upload'>('upload');
  const [batchResult, setBatchResult] = useState<MultiScanResult | null>(null);
  const [batchItems, setBatchItems] = useState<BulkBatchItem[]>([]);
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchProgress, setBatchProgress] = useState({ message: '', percent: 0 });
  const [batchError, setBatchError] = useState<string | null>(null);
  const batchGenerationRef = useRef(0);
  const batchAbortRef = useRef<AbortController | null>(null);
  const batchFingerprintRef = useRef('');
  const autoAddedKeysRef = useRef<Set<string>>(new Set());
  const [manualOpen, setManualOpen] = useState(false);
  const [manualBusy, setManualBusy] = useState(false);
  const [manualProgress, setManualProgress] = useState('');
  const [manualError, setManualError] = useState<string | null>(null);
  const manualAbortRef = useRef<AbortController | null>(null);

  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [correctingId, setCorrectingId] = useState<string | null>(null);

  const sessionRef = useRef<BulkScanSession | null>(null);
  sessionRef.current = session;

  // Leaving the bulk scanner stops the kept-alive camera stream.
  useEffect(() => () => stopCameraStream(), []);

  useEffect(() => {
    let active = true;
    listBulkSessions()
      .then((records) => {
        if (!active) return;
        setSessions(records);
        let activeId: string | null = null;
        try {
          activeId = window.localStorage.getItem(ACTIVE_SESSION_KEY);
        } catch {
          activeId = null;
        }
        const found = activeId ? records.find((record) => record.id === activeId) ?? null : null;
        if (found) {
          setSession(found);
          setStage(found.paused ? 'cards' : 'capture');
        }
      })
      .catch((loadError: unknown) => {
        if (active) {
          setError(loadError instanceof Error ? loadError.message : 'Saved bulk sessions could not be loaded.');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const sortSessions = (records: BulkScanSession[]) =>
    [...records].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));

  const commitSession = useCallback((next: BulkScanSession, message?: string) => {
    const stamped = { ...next, updatedAt: new Date().toISOString() };
    setSession(stamped);
    setSessions((previous) => sortSessions([stamped, ...previous.filter((record) => record.id !== stamped.id)]));
    if (message) setNotice(message);
    putBulkSession(stamped).catch((saveError: unknown) => {
      setError(saveError instanceof Error ? saveError.message : 'The session could not be saved in this browser.');
    });
  }, []);

  const beginCamera = () => {
    // Start inside the click handler so mobile browsers treat it as a user gesture.
    void openCameraStream().catch(() => {
      // ScanPage shows the camera error with the upload fallback.
    });
  };

  const handleStartSession = async () => {
    setError(null);
    setNotice(null);
    beginCamera();
    const prefs = loadPreferences();
    const next = makeBulkSession({
      name: `Bulk scan ${sessions.length + 1}`,
      percentageInput: prefs.percentageInput,
      defaultCondition: prefs.condition ?? 'NM',
      language: loadLanguagePreference(),
    });
    try {
      await putBulkSession(next);
      setSessions((previous) => sortSessions([next, ...previous]));
      setSession(next);
      setStage('capture');
      setPhoto(null);
        // Step 1–2 of the bulk workflow: the camera is ready straight away.
      setAutoOpenCamera(true);
      setCorrectingId(null);
      setRenamingId(null);
      rememberActiveSession(next.id);
      scrollTop();
    } catch (startError) {
      stopCameraStream();
      setError(startError instanceof Error ? startError.message : 'The bulk session could not be created.');
    }
  };

  const handleOpenSession = (target: BulkScanSession, resume: boolean) => {
    setError(null);
    setNotice(null);
    setPhoto(null);
    setCorrectingId(null);
    setRenamingId(null);
    const next = resume && target.paused ? { ...target, paused: false } : target;
    const willScan = resume || !target.paused;
    if (willScan) beginCamera();
    rememberActiveSession(target.id);
    if (next !== target) commitSession(next, 'Session resumed.');
    else setSession(next);
    setStage(willScan ? 'capture' : 'cards');
    setAutoOpenCamera(willScan);
    scrollTop();
  };

  const handleOpenLibrary = () => {
    stopCameraStream();
    setError(null);
    setNotice(null);
    setPhoto(null);
    setCorrectingId(null);
    setRenamingId(null);
    setAutoOpenCamera(false);
    rememberActiveSession(null);
    setSession(null);
    setStage('library');
    scrollTop();
  };

  const handlePause = () => {
    if (!session) return;
    stopCameraStream();
    resetBatch();
    commitSession({ ...session, paused: true }, 'Session paused.');
    setPhoto(null);
    setAutoOpenCamera(false);
    setCorrectingId(null);
    setStage('cards');
    scrollTop();
  };

  const handleResumeScanning = () => {
    if (!session) return;
    beginCamera();
    commitSession({ ...session, paused: false }, 'Session resumed.');
    setPhoto(null);
    setCorrectingId(null);
    setAutoOpenCamera(true);
    setStage('capture');
    scrollTop();
  };

  const handleSaveSession = () => {
    if (!session) return;
    commitSession(session, 'Session saved in this browser.');
  };

  const handlePhoto = (nextPhoto: PhotoInput, source: 'camera' | 'upload') => {
    setError(null);
    setNotice(null);
    setManualOpen(false);
    setManualBusy(false);
    setManualError(null);
    manualAbortRef.current?.abort();
    manualAbortRef.current = null;
    setPhoto(nextPhoto);
    setBatchResult(null);
    setBatchItems([]);
    setBatchError(null);
    setBatchProgress({ message: 'Detecting cards in the photo…', percent: 2 });
    setLastPhotoSource(source);
    setAutoOpenCamera(false);
    setStage('identify');
    scrollTop();
  };

  const resetBatch = () => {
    batchGenerationRef.current += 1;
    batchAbortRef.current?.abort();
    batchAbortRef.current = null;
    manualAbortRef.current?.abort();
    manualAbortRef.current = null;
    setManualBusy(false);
    setManualOpen(false);
    setManualError(null);
    batchFingerprintRef.current = '';
    setBatchResult(null);
    setBatchItems([]);
    setBatchBusy(false);
    setBatchError(null);
    setBatchProgress({ message: '', percent: 0 });
  };

  // One photo -> detect every card separately -> identify each card on its own.
  // A generation number discards results from an older photo.
  useEffect(() => {
    if (stage !== 'identify' || !photo) return;
    const generation = ++batchGenerationRef.current;
    const controller = new AbortController();
    batchAbortRef.current = controller;
    const fingerprint = hashPhotoFingerprint(photo);
    batchFingerprintRef.current = fingerprint;
    setBatchBusy(true);
    setBatchResult(null);
    setBatchItems([]);
    setBatchError(null);
    setBatchProgress({ message: 'Detecting cards in the photo…', percent: 2 });
    let active = true;
    void (async () => {
      try {
        const result = await analyzeSinglePhoto(photo, {
          maxCards: 10,
          skipCardmarket: false,
          overlay: true,
          signal: controller.signal,
          onProgress: (progress) => {
            if (!active || batchGenerationRef.current !== generation) return;
            setBatchProgress({ message: progress.message, percent: progress.percent });
          },
        });
        if (!active || batchGenerationRef.current !== generation) return;
        const nextItems: BulkBatchItem[] = result.cards.map((card) => ({
          id: `${result.id}:${card.index}`,
          index: card.index,
          card,
          state: 'pending' as const,
        }));
        // Add only verified exact printings. Uncertain and review cards stay
        // visible below for a user decision.
        const current = sessionRef.current;
        if (current) {
          let working = current;
          let addedNow = 0;
          for (const item of nextItems) {
            const chosen = bulkAutoCandidate(item.card);
            if (!chosen) continue;
            const guardKey = bulkAutoAddKey(fingerprint, item.card, chosen.key);
            if (autoAddedKeysRef.current.has(guardKey)) continue;
            if (working.processedAutoKeys?.includes(guardKey)) continue;
            const variant = pickDefaultVariant(chosen, item.card.finishHint?.finish ?? null);
            if (!variant) continue;
            const entry = makeBulkEntry({
              imageDataUrl: item.card.cropDataUrl,
              card: chosen,
              variant,
              condition: working.defaultCondition,
              manual: null,
              quantity: 1,
            });
            working = {
              ...working,
              entries: [...working.entries, entry],
              processedAutoKeys: [...(working.processedAutoKeys ?? []), guardKey],
            };
            autoAddedKeysRef.current.add(guardKey);
            item.state = 'added';
            item.entryId = entry.id;
            item.uncertain = false;
            addedNow += 1;
          }
          if (addedNow > 0) {
            commitSession(working, `${addedNow} verified card${addedNow === 1 ? '' : 's'} added automatically.`);
          }
        }
        setBatchResult(result);
        setBatchItems(nextItems);
      } catch (batchFailure) {
        if (!active || batchGenerationRef.current !== generation) return;
        if (batchFailure instanceof DOMException && batchFailure.name === 'AbortError') return;
        setBatchError(
          batchFailure instanceof Error ? batchFailure.message : 'This photo could not be processed. Try another photo.'
        );
      } finally {
        if (batchAbortRef.current === controller) batchAbortRef.current = null;
        if (active && batchGenerationRef.current === generation) {
          setBatchBusy(false);
        }
      }
    })();
    return () => {
      active = false;
      controller.abort();
      batchGenerationRef.current += 1;
    };
    // commitSession is stable; photo and stage drive each batch run.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage, photo]);

  const handleRetake = () => {
    const fromCamera = lastPhotoSource === 'camera';
    if (fromCamera) beginCamera();
    resetBatch();
    setPhoto(null);
    setStage('capture');
    setAutoOpenCamera(fromCamera);
    scrollTop();
  };

  const addBatchCard = (item: BulkBatchItem, chosen: IdentifiedCard, uncertain: boolean) => {
    const current = sessionRef.current;
    if (!current) return;
    if (item.state === 'added') return;
    const variant = pickDefaultVariant(chosen, item.card.finishHint?.finish ?? null);
    if (!variant) {
      setError('This card has no selectable printing.');
      return;
    }
    const entry = makeBulkEntry({
      imageDataUrl: item.card.cropDataUrl,
      card: chosen,
      variant,
      condition: current.defaultCondition,
      manual: null,
      quantity: 1,
    });
    commitSession(
      { ...current, entries: [...current.entries, entry] },
      `${chosen.name} added${uncertain ? ' as Uncertain' : ''}.`
    );
    setError(null);
    setBatchItems((previous) =>
      previous.map((candidate) =>
        candidate.id === item.id
          ? { ...candidate, state: 'added', entryId: entry.id, uncertain }
          : candidate
      )
    );
  };

  const handleManualCropConfirm = async (quad: ManualQuad, rotation: CropRotation) => {
    if (!photo || manualBusy) return;
    setManualBusy(true);
    setManualError(null);
    setManualProgress('Preparing your crop…');
    const controller = new AbortController();
    manualAbortRef.current = controller;
    try {
      const source = await dataUrlToCanvas(photo.dataUrl);
      if (controller.signal.aborted) return;
      const nextIndex = nextManualBatchIndex(batchItems);
      const manualId = `manual-${Date.now()}-${nextIndex}`;
      const card = await analyzeManualCard(source, quad, {
        rotation,
        cardIndex: nextIndex,
        id: manualId,
        skipCardmarket: false,
        signal: controller.signal,
        onProgress: (_fraction, _stage, message) => {
          if (!controller.signal.aborted) setManualProgress(message);
        },
      });
      if (controller.signal.aborted) return;
      const nextCard = { ...card, index: nextIndex, id: `card-${nextIndex + 1}` };
      const itemId = `${batchResult?.id ?? 'manual-photo'}:${manualId}`;
      const nextItem: BulkBatchItem = { id: itemId, index: nextIndex, card: nextCard, state: 'pending' };
      setBatchItems((previous) => [...previous, nextItem]);
      setBatchResult((previous) =>
        previous
          ? { ...previous, cards: [...previous.cards, nextCard], totalFound: Math.max(previous.totalFound, nextIndex + 1) }
          : {
              id: 'manual-photo',
              createdAt: new Date().toISOString(),
              photo,
              overlayDataUrl: '',
              cards: [nextCard],
              totalFound: 1,
              method: 'manual',
              totalMs: 0,
              warnings: ['No automatic card boundary was found. Cards added by manual crop are listed below.'],
              debug: [],
            }
      );
      setManualOpen(false);
      setNotice(
        nextCard.status === 'card-back'
          ? 'Manual crop added as a card back. It was not sent to front-face identification.'
          : `Manual crop added as card ${nextIndex + 1}. Check its match below.`
      );
    } catch (manualFailure) {
      if (manualFailure instanceof DOMException && manualFailure.name === 'AbortError') {
        setManualError('Processing cancelled. Your crop is still here.');
      } else {
        setManualError(manualFailure instanceof Error ? manualFailure.message : 'This crop could not be processed. Try again.');
      }
    } finally {
      if (manualAbortRef.current === controller) {
        manualAbortRef.current = null;
        setManualBusy(false);
      }
    }
  };

  const cancelManualProcessing = () => {
    manualAbortRef.current?.abort();
    manualAbortRef.current = null;
    setManualBusy(false);
    setManualError('Processing cancelled. Your crop is still here.');
  };

  const dismissBatchCard = (item: BulkBatchItem) => {
    setBatchItems((previous) =>
      previous.map((candidate) => (candidate.id === item.id ? { ...candidate, state: 'dismissed' } : candidate))
    );
  };

  const removeAddedBatchCard = (item: BulkBatchItem) => {
    const current = sessionRef.current;
    if (!current || !item.entryId) return;
    const entryId = item.entryId;
    commitSession(
      { ...current, entries: current.entries.filter((entry) => entry.id !== entryId) },
      'Card removed from this session.'
    );
    setBatchItems((previous) =>
      previous.map((candidate) =>
        candidate.id === item.id ? { ...candidate, state: 'pending', entryId: undefined, uncertain: false } : candidate
      )
    );
  };

  const addAllVerifiedBatch = () => {
    const current = sessionRef.current;
    if (!current) return;
    let working = current;
    let addedNow = 0;
    setBatchItems((previous) =>
      previous.map((item) => {
        if (item.state !== 'pending') return item;
        const chosen = bulkAutoCandidate(item.card);
        if (!chosen) return item;
        const guardKey = bulkAutoAddKey(batchFingerprintRef.current, item.card, chosen.key);
        if (working.processedAutoKeys?.includes(guardKey)) return item;
        const variant = pickDefaultVariant(chosen, item.card.finishHint?.finish ?? null);
        if (!variant) return item;
        const entry = makeBulkEntry({
          imageDataUrl: item.card.cropDataUrl,
          card: chosen,
          variant,
          condition: working.defaultCondition,
          manual: null,
          quantity: 1,
        });
        working = {
          ...working,
          entries: [...working.entries, entry],
          processedAutoKeys: [...(working.processedAutoKeys ?? []), guardKey],
        };
        autoAddedKeysRef.current.add(guardKey);
        addedNow += 1;
        return { ...item, state: 'added' as const, entryId: entry.id, uncertain: false };
      })
    );
    if (addedNow > 0) {
      commitSession(working, `${addedNow} verified card${addedNow === 1 ? '' : 's'} added.`);
    }
  };

  const handlePercentageInput = (value: string) => {
    if (!session) return;
    commitSession({ ...session, percentageInput: value });
    if (parsePercentageInput(value) != null) {
      savePreferences({ ...loadPreferences(), percentageInput: value.trim() });
    }
  };

  const handleDefaultCondition = (next: ConditionCode) => {
    if (!session) return;
    commitSession({ ...session, defaultCondition: next });
    savePreferences({ ...loadPreferences(), condition: next });
  };

  const handleLanguageChange = (nextLanguage: LanguageCode) => {
    if (!session) return;
    commitSession({ ...session, language: nextLanguage });
    saveLanguagePreference(nextLanguage);
    // Card language is detected from the card itself. This preference is used for manual searches and new scans.
  };

  const startRename = (target: BulkScanSession) => {
    setRenamingId(target.id);
    setRenameDraft(target.name);
    setError(null);
  };

  const cancelRename = () => {
    setRenamingId(null);
    setRenameDraft('');
  };

  const saveRename = async (sessionId: string) => {
    const trimmed = renameDraft.trim();
    if (!trimmed) {
      setError('Enter a session name.');
      return;
    }
    const target =
      sessions.find((record) => record.id === sessionId) ??
      (session?.id === sessionId ? session : null);
    if (!target) return;
    const next = { ...target, name: trimmed, updatedAt: new Date().toISOString() };
    if (session?.id === sessionId) {
      commitSession(next, 'Session renamed.');
      setRenamingId(null);
      setRenameDraft('');
      return;
    }
    try {
      await putBulkSession(next);
      setSessions((previous) => sortSessions(previous.map((record) => (record.id === next.id ? next : record))));
      setRenamingId(null);
      setRenameDraft('');
      setNotice('Session renamed.');
      setError(null);
    } catch (renameError) {
      setError(renameError instanceof Error ? renameError.message : 'The session could not be renamed.');
    }
  };

  const handleDeleteSession = async (target: BulkScanSession) => {
    const count = summarizeBulkSession(target).scannedCards;
    if (
      !window.confirm(
        `Delete "${target.name}" and its ${count} ${count === 1 ? 'card' : 'cards'} from this browser? This cannot be undone.`
      )
    ) {
      return;
    }
    setError(null);
    try {
      await deleteBulkSession(target.id);
      setSessions((previous) => previous.filter((record) => record.id !== target.id));
      setNotice('Session deleted.');
      if (session?.id === target.id) {
        rememberActiveSession(null);
        setSession(null);
        setStage('library');
        setPhoto(null);
            setCorrectingId(null);
      }
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : 'The session could not be deleted.');
    }
  };

  const handleExport = (target: BulkScanSession) => {
    if (target.entries.length === 0) return;
    try {
      const csv = bulkSessionToCsv(target);
      const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = bulkSessionCsvFilename(target.name);
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice(`Exported ${target.entries.length} ${target.entries.length === 1 ? 'entry' : 'entries'} as CSV.`);
      setError(null);
    } catch (exportError) {
      setError(exportError instanceof Error ? exportError.message : 'The session could not be exported.');
    }
  };

  const updateEntry = (nextEntry: BulkScanEntry, message?: string) => {
    const current = sessionRef.current;
    if (!current) return;
    commitSession(
      {
        ...current,
        entries: current.entries.map((entry) => (entry.id === nextEntry.id ? nextEntry : entry)),
      },
      message
    );
  };

  const saveCorrection = (
    entry: BulkScanEntry,
    fields: Pick<BulkScanEntry, 'card' | 'variant' | 'condition' | 'manual'>
  ) => {
    updateEntry({ ...entry, ...fields, updatedAt: new Date().toISOString() }, 'Card updated.');
    setCorrectingId(null);
  };

  const duplicateEntry = (entry: BulkScanEntry) => {
    const current = sessionRef.current;
    if (!current) return;
    const copy = makeBulkEntry({
      imageDataUrl: entry.imageDataUrl,
      card: entry.card,
      variant: entry.variant,
      condition: entry.condition,
      manual: entry.manual,
      quantity: 1,
    });
    commitSession(
      { ...current, entries: [...current.entries, copy] },
      `Added another copy of ${entry.card.name}.`
    );
  };

  const removeEntry = (entry: BulkScanEntry) => {
    const quantity = sanitizeQuantity(entry.quantity);
    if (
      !window.confirm(
        `Remove ${entry.card.name}${quantity > 1 ? ` (${quantity} copies)` : ''} from this session?`
      )
    ) {
      return;
    }
    const current = sessionRef.current;
    if (!current) return;
    commitSession(
      { ...current, entries: current.entries.filter((item) => item.id !== entry.id) },
      'Card removed.'
    );
    if (correctingId === entry.id) setCorrectingId(null);
  };

  const summary = useMemo(
    () => (session ? summarizeBulkSession(session) : null),
    [session]
  );
  const percent = session ? parsePercentageInput(session.percentageInput) : null;
  const percentValid = percent != null;

  if (loading) {
    return (
      <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6">
        <div className="panel flex items-center justify-center gap-2 p-10 text-sm text-ink-300">
          <Loader2 size={17} className="animate-spin text-accent-400" />
          Loading bulk scan sessions…
        </div>
      </div>
    );
  }

  if (!session || !summary) {
    return (
      <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:py-10" data-testid="bulk-library">
        <div className="mb-6 flex flex-wrap items-end justify-between gap-5">
          <div className="max-w-2xl">
            <p className="eyebrow">Bulk scan</p>
            <h1 className="mt-1.5 text-2xl font-bold tracking-tight text-white sm:text-3xl">
              Scan many cards in one session
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-ink-300">
              Photograph a card, confirm it, and go straight to the next one. Every confirmed card goes into the
              session with live totals. Pause or leave the page at any time; sessions stay in this browser.
            </p>
          </div>
          <button
            type="button"
            className="btn-primary min-h-[52px] shrink-0 px-6 text-base"
            onClick={() => void handleStartSession()}
            data-testid="bulk-new-session"
          >
            <Camera size={20} />
            Start bulk scan
          </button>
        </div>

        {notice && (
          <p
            role="status"
            className="mb-4 rounded-xl border border-accent-500/25 bg-accent-500/[0.07] px-4 py-3 text-sm text-accent-200"
          >
            {notice}
          </p>
        )}
        {error && (
          <div role="alert" className="mb-4 rounded-xl border border-amber-400/25 bg-amber-400/10 px-4 py-3 text-sm text-amber-200">
            {error}
          </div>
        )}

        <section className="panel p-5 sm:p-6" aria-label="Saved bulk sessions">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-white">Saved sessions</h2>
              <p className="mt-1 text-xs text-ink-400">
                Resume, rename, export or delete a session. Nothing leaves this browser.
              </p>
            </div>
            <span className="chip">{sessions.length} {sessions.length === 1 ? 'session' : 'sessions'}</span>
          </div>

          {sessions.length === 0 ? (
            <div className="mt-5 flex flex-col items-center rounded-xl border border-ink-700 bg-ink-950/40 px-5 py-10 text-center">
              <span className="flex h-12 w-12 items-center justify-center rounded-2xl border border-ink-600 bg-ink-800 text-ink-300">
                <Layers size={22} />
              </span>
              <p className="mt-4 font-semibold text-white">No bulk sessions yet</p>
              <p className="mt-1 max-w-md text-sm text-ink-400">
                Start a session to scan cards quickly. Use the saved list to resume later.
              </p>
            </div>
          ) : (
            <ul className="mt-4 space-y-3">
              {sessions.map((item) => {
                const itemSummary = summarizeBulkSession(item);
                const editingName = renamingId === item.id;
                return (
                  <li
                    key={item.id}
                    className="rounded-xl border border-ink-700 bg-ink-950/40 p-4"
                    data-testid="bulk-session-row"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        {editingName ? (
                          <form
                            className="flex flex-wrap items-center gap-2"
                            onSubmit={(event) => {
                              event.preventDefault();
                              void saveRename(item.id);
                            }}
                          >
                            <input
                              className="field h-9 max-w-xs py-1.5"
                              value={renameDraft}
                              onChange={(event) => setRenameDraft(event.target.value)}
                              aria-label="Session name"
                              autoFocus
                              data-testid="bulk-rename-input"
                            />
                            <button type="submit" className="btn-primary h-9 px-3 py-1.5 text-xs" data-testid="bulk-rename-save">
                              <Check size={14} />
                              Save name
                            </button>
                            <button type="button" className="btn-ghost h-9 px-2 py-1.5 text-xs" onClick={cancelRename}>
                              Cancel
                            </button>
                          </form>
                        ) : (
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="truncate text-base font-bold text-white" data-testid="bulk-session-name">
                              {item.name}
                            </h3>
                            <span
                              className={`chip ${
                                item.paused
                                  ? 'border-amber-400/30 bg-amber-400/10 text-amber-300'
                                  : 'border-accent-500/25 bg-accent-500/10 text-accent-300'
                              }`}
                            >
                              {item.paused ? 'Paused' : 'In progress'}
                            </span>
                          </div>
                        )}
                        <p className="mt-1 text-xs text-ink-400">
                          Updated {formatDateTime(item.updatedAt)} ·{' '}
                          {itemSummary.scannedCards} {itemSummary.scannedCards === 1 ? 'card' : 'cards'}
                          {itemSummary.unpricedCards > 0 ? ` · ${itemSummary.unpricedCards} without price` : ''}
                        </p>
                        <p className="mt-2 text-sm text-ink-200">
                          Reference <span className="num font-semibold text-white">{formatEur(itemSummary.totalReferenceEur)}</span>
                          {' · '}Buying <span className="num font-semibold text-accent-300">{formatEur(itemSummary.totalBuyingEur)}</span>
                          {' · '}Average <span className="num font-semibold text-ink-100">{formatEur(itemSummary.averageBuyingEur)}</span>
                        </p>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          className="btn-primary h-9 px-3.5 py-1.5 text-xs"
                          onClick={() => handleOpenSession(item, true)}
                          data-testid="bulk-resume-session"
                        >
                          <Play size={14} />
                          Resume scan
                        </button>
                        <button
                          type="button"
                          className="btn-secondary h-9 px-3 py-1.5 text-xs"
                          onClick={() => startRename(item)}
                          data-testid="bulk-rename-session"
                        >
                          <Pencil size={14} />
                          Rename
                        </button>
                        <button
                          type="button"
                          className="btn-secondary h-9 px-3 py-1.5 text-xs"
                          onClick={() => handleExport(item)}
                          disabled={item.entries.length === 0}
                          data-testid="bulk-export-session"
                        >
                          <Download size={14} />
                          Export CSV
                        </button>
                        <button
                          type="button"
                          className="btn-ghost h-9 px-3 py-1.5 text-xs text-ink-400 hover:text-rose-200"
                          onClick={() => void handleDeleteSession(item)}
                          data-testid="bulk-delete-session"
                        >
                          <Trash2 size={14} />
                          Delete
                        </button>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    );
  }

  const sessionNameEditor = renamingId === session.id && (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void saveRename(session.id);
      }}
    >
      <input
        className="field h-9 max-w-xs py-1.5"
        value={renameDraft}
        onChange={(event) => setRenameDraft(event.target.value)}
        aria-label="Session name"
        autoFocus
        data-testid="bulk-active-rename-input"
      />
      <button type="submit" className="btn-primary h-9 px-3 py-1.5 text-xs" data-testid="bulk-active-rename-save">
        <Check size={14} />
        Save name
      </button>
      <button type="button" className="btn-ghost h-9 px-2 py-1.5 text-xs" onClick={cancelRename}>
        Cancel
      </button>
    </form>
  );

  return (
    <div data-testid="bulk-session">
      <div className="mx-auto max-w-7xl px-4 pt-6 sm:px-6 lg:px-8">
        <section className="panel p-4 sm:p-5" data-testid="bulk-session-header" aria-label="Bulk session totals">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0 flex-1">
              <p className="eyebrow">Bulk scan · {session.paused || stage === 'cards' ? 'Paused' : 'Scanning'}</p>
              {renamingId === session.id ? (
                sessionNameEditor
              ) : (
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  <h1 className="truncate text-xl font-bold tracking-tight text-white sm:text-2xl">
                    {session.name}
                  </h1>
                  <button
                    type="button"
                    className="btn-ghost h-8 px-2 py-1 text-xs text-ink-300"
                    onClick={() => startRename(session)}
                    aria-label="Rename session"
                    data-testid="bulk-rename-active"
                  >
                    <Pencil size={13} />
                    Rename
                  </button>
                </div>
              )}
              <p className="mt-1 text-xs text-ink-400">
                Saved locally · updated {formatDateTime(session.updatedAt)}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {stage === 'cards' ? (
                <button
                  type="button"
                  className="btn-primary min-h-[44px] px-4"
                  onClick={handleResumeScanning}
                  data-testid="bulk-resume"
                >
                  <Play size={17} />
                  Resume scanning
                </button>
              ) : (
                <button
                  type="button"
                  className="btn-primary min-h-[44px] px-4"
                  onClick={handlePause}
                  data-testid="bulk-pause"
                >
                  <Pause size={17} />
                  Pause &amp; review cards
                </button>
              )}
              <button type="button" className="btn-secondary min-h-[44px]" onClick={handleSaveSession} data-testid="bulk-save-session">
                <Save size={16} />
                Save session
              </button>
              <button
                type="button"
                className="btn-secondary min-h-[44px]"
                onClick={() => handleExport(session)}
                disabled={session.entries.length === 0}
                data-testid="bulk-export-active"
              >
                <Download size={16} />
                Export CSV
              </button>
              <button type="button" className="btn-ghost min-h-[44px]" onClick={handleOpenLibrary} data-testid="bulk-open-sessions">
                <Layers size={16} />
                Sessions
              </button>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-2 gap-3 border-t border-ink-700/60 pt-4 lg:grid-cols-4">
            <div className="rounded-xl border border-ink-700 bg-ink-950/40 px-3.5 py-3">
              <p className="label">Number of scanned cards</p>
              <p className="num mt-1 text-2xl font-extrabold tracking-tight text-white" data-testid="bulk-total-cards">
                {summary.scannedCards}
              </p>
              <p className="mt-0.5 text-[11px] text-ink-400">Includes every copy in quantities</p>
            </div>
            <div className="rounded-xl border border-ink-700 bg-ink-950/40 px-3.5 py-3">
              <p className="label">Total reference value</p>
              <p className="num mt-1 text-2xl font-extrabold tracking-tight text-white" data-testid="bulk-total-reference">
                {formatEur(summary.totalReferenceEur)}
              </p>
              <p className="mt-0.5 text-[11px] text-ink-400">Guide or manual references</p>
            </div>
            <div className="rounded-xl border border-ink-700 bg-ink-950/40 px-3.5 py-3">
              <p className="label">Total buying price</p>
              <p className="num mt-1 text-2xl font-extrabold tracking-tight text-accent-300" data-testid="bulk-total-buying">
                {formatEur(summary.totalBuyingEur)}
              </p>
              <p className="mt-0.5 text-[11px] text-ink-400">
                {percentValid ? `At ${formatPercent(percent)}` : 'Enter a valid percentage'}
              </p>
            </div>
            <div className="rounded-xl border border-ink-700 bg-ink-950/40 px-3.5 py-3">
              <p className="label">Average buying price per card</p>
              <p className="num mt-1 text-2xl font-extrabold tracking-tight text-accent-300" data-testid="bulk-total-average">
                {formatEur(summary.averageBuyingEur)}
              </p>
              <p className="mt-0.5 text-[11px] text-ink-400">Based on {summary.pricedCards} priced copies</p>
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-end gap-x-5 gap-y-3 border-t border-ink-700/60 pt-4">
            <div>
              <label htmlFor="bulk-percentage" className="label">
                Buying percentage
              </label>
              <div className="flex flex-wrap items-center gap-2">
                {PERCENT_PRESETS.map((preset) => {
                  const active = percent === preset;
                  return (
                    <button
                      key={preset}
                      type="button"
                      aria-pressed={active}
                      onClick={() => handlePercentageInput(String(preset))}
                      className={`num rounded-lg border px-2.5 py-1.5 text-xs font-bold transition-colors ${
                        active
                          ? 'border-accent-400 bg-accent-400 text-ink-950'
                          : 'border-ink-600 bg-ink-900/60 text-ink-100 hover:border-ink-400 hover:bg-ink-700'
                      }`}
                      data-testid={`bulk-percent-${preset}`}
                    >
                      {preset}%
                    </button>
                  );
                })}
                <div className="relative w-24">
                  <input
                    id="bulk-percentage"
                    className={`field num h-9 py-1.5 pr-7 ${percentValid ? '' : 'border-amber-400/70'}`}
                    inputMode="decimal"
                    value={session.percentageInput}
                    onChange={(event) => handlePercentageInput(event.target.value)}
                    autoComplete="off"
                    data-testid="bulk-percentage"
                  />
                  <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-xs text-ink-400">%</span>
                </div>
              </div>
              {!percentValid && (
                <p role="alert" className="mt-1.5 text-xs text-amber-200">
                  Enter a percentage from 1 to 100, for example 82.5.
                </p>
              )}
            </div>
            <div>
              <label htmlFor="bulk-default-condition" className="label">
                Default condition
              </label>
              <select
                id="bulk-default-condition"
                className="field h-9 w-44 py-1.5"
                value={session.defaultCondition}
                onChange={(event) => handleDefaultCondition(event.target.value as ConditionCode)}
                data-testid="bulk-default-condition"
              >
                {conditionOptionsFor(session.defaultCondition).map((option) => (
                  <option key={option.code} value={option.code}>
                    {option.code} · {option.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="bulk-language" className="label">
                Card language
              </label>
              <select
                id="bulk-language"
                className="field h-9 w-40 py-1.5"
                value={session.language}
                onChange={(event) => handleLanguageChange(event.target.value as LanguageCode)}
                data-testid="bulk-language"
              >
                {LANGUAGES.map((option) => (
                  <option key={option.code} value={option.code}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
            <p className="min-w-[220px] flex-1 text-[11px] leading-relaxed text-ink-400">
              Cardmarket Price Guide values are not Lowest Listings. Manual listings are entered by you and not checked live.
              {summary.unpricedCards > 0 && (
                <span className="block text-amber-200/90">
                  {summary.unpricedCards} {summary.unpricedCards === 1 ? 'copy has' : 'copies have'} no valid reference
                  price and {summary.unpricedCards === 1 ? 'is' : 'are'} excluded from all money totals. Average
                  buying price uses priced copies only.
                </span>
              )}
            </p>
          </div>

          {notice && (
            <p
              role="status"
              className="mt-3 rounded-lg border border-accent-500/25 bg-accent-500/[0.07] px-3 py-2 text-xs text-accent-200"
              data-testid="bulk-notice"
            >
              {notice}
            </p>
          )}
          {error && (
            <p
              role="alert"
              className="mt-3 rounded-lg border border-amber-400/25 bg-amber-400/10 px-3 py-2 text-xs text-amber-200"
            >
              {error}
            </p>
          )}
        </section>

      </div>

      {stage === 'capture' && (
        <div data-testid="bulk-capture-stage">
          <ScanPage
            onPhoto={handlePhoto}
            autoStartCamera={autoOpenCamera}
            onAutoStartHandled={() => setAutoOpenCamera(false)}
            keepCameraAlive
            autoIdentify
          />
        </div>
      )}

      {stage === 'identify' && photo && (
        <BulkBatchResults
          photo={photo}
          result={batchResult}
          items={batchItems}
          sessionCardCount={session.entries.length}
          defaultLanguage={session.language}
          busy={batchBusy}
          progress={batchProgress}
          error={batchError}
          onAdd={addBatchCard}
          onDismiss={dismissBatchCard}
          onRemoveAdded={removeAddedBatchCard}
          onAddAllVerified={addAllVerifiedBatch}
          onRetake={handleRetake}
          onOpenCards={() => {
            stopCameraStream();
            setStage('cards');
            scrollTop();
          }}
          onOpenManualCrop={() => {
            setManualError(null);
            setManualOpen(true);
          }}
        />
      )}

      {stage === 'identify' && photo && manualOpen && (
        <CardCropEditor
          photo={photo}
          existingCorners={batchItems.filter((item) => item.state !== 'dismissed').map((item) => item.card.corners)}
          busy={manualBusy}
          progress={manualProgress}
          error={manualError}
          onClose={() => {
            if (manualBusy) return;
            setManualOpen(false);
            setManualError(null);
          }}
          onConfirm={(quad, rotation) => void handleManualCropConfirm(quad, rotation)}
          onCancelProcessing={cancelManualProcessing}
        />
      )}

      {stage === 'cards' && (
        <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8" data-testid="bulk-cards-view">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-bold tracking-tight text-white">
                Session cards
              </h2>
              <p className="mt-1 text-xs text-ink-400">
                Correct the card, language, variant, condition, quantity or price. Totals update immediately.
              </p>
            </div>
            <button
              type="button"
              className="btn-primary min-h-[48px] px-5"
              onClick={handleResumeScanning}
              data-testid="bulk-resume-bottom"
            >
              <ScanLine size={18} />
              Resume scanning
            </button>
          </div>

          {session.entries.length === 0 ? (
            <div className="panel flex flex-col items-center rounded-xl px-6 py-12 text-center">
              <span className="flex h-12 w-12 items-center justify-center rounded-2xl border border-ink-600 bg-ink-800 text-ink-300">
                <Camera size={22} />
              </span>
              <p className="mt-4 font-semibold text-white">No cards in this session yet</p>
              <p className="mt-1 max-w-md text-sm text-ink-400">
                Press Resume scanning to photograph the first card. You can pause again at any time.
              </p>
              <button type="button" className="btn-primary mt-5 min-h-[48px] px-5" onClick={handleResumeScanning}>
                <Camera size={18} />
                Open camera
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              {session.entries.map((entry, index) => {
                const reference = entryReference(entry);
                const buying = entryBuyingPrice(entry, percent);
                const quantity = sanitizeQuantity(entry.quantity);
                const conditionDef = CONDITION_BY_CODE[entry.condition];
                const lineReference = reference ? Math.round(reference.amountEur * quantity * 100) / 100 : null;
                const lineBuying = buying != null ? Math.round(buying * quantity * 100) / 100 : null;
                const numberLabel = cardNumberLabel(
                  entry.card.localId,
                  entry.card.setOfficial,
                  entry.card.setTotal
                );
                const editing = correctingId === entry.id;
                return (
                  <article key={entry.id} className="panel p-4 sm:p-5" data-testid="bulk-entry">
                    <div className="flex gap-4">
                      <img
                        src={entry.imageDataUrl}
                        alt={`Photo of ${entry.card.name}`}
                        className="aspect-[63/88] w-16 shrink-0 self-start rounded-lg bg-ink-800 object-cover sm:w-20"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                          <div className="min-w-0">
                            <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-500">
                              Card {index + 1}
                            </p>
                            <h3 className="truncate text-base font-bold tracking-tight text-white sm:text-lg" data-testid="bulk-entry-name">
                              {entry.card.name}
                            </h3>
                            <p className="mt-0.5 text-xs text-ink-300 sm:text-sm">
                              {entry.card.setName} · {numberLabel} · {languageLabel(entry.card.language)}
                            </p>
                          </div>
                          <div className="text-left sm:text-right">
                            <p
                              className={`num text-xl font-extrabold tracking-tight sm:text-2xl ${
                                reference ? 'text-white' : 'text-rose-200'
                              }`}
                              data-testid="bulk-entry-line-buying"
                            >
                              {reference ? (lineBuying != null ? formatEur(lineBuying) : '—') : 'No price'}
                            </p>
                            <p className="num mt-0.5 text-[11px] text-ink-400">
                              {reference ? (
                                <>
                                  {formatEur(reference.amountEur)} ref × {formatPercent(percent ?? 0)} ={' '}
                                  {buying != null ? formatEur(buying) : '—'} per card
                                </>
                              ) : (
                                'Excluded from money totals'
                              )}
                            </p>
                          </div>
                        </div>

                        <div className="mt-3 flex flex-wrap items-center gap-1.5">
                          <span className="chip">{variantLabel(entry.variant)}</span>
                          <span className="chip">
                            {conditionDef ? `${conditionDef.label} (${entry.condition})` : entry.condition}
                          </span>
                          <span
                            className={`chip ${
                              reference?.isExact
                                ? 'border-accent-500/30 bg-accent-500/10 text-accent-300'
                                : reference
                                  ? 'border-amber-400/30 bg-amber-400/10 text-amber-300'
                                  : 'border-rose-400/30 bg-rose-400/10 text-rose-200'
                            }`}
                            data-testid="bulk-entry-source"
                          >
                            {reference ? priceReferenceBadge(reference) : 'No reference price'}
                          </span>
                        </div>

                        <div className="mt-3 flex flex-wrap items-end justify-between gap-3 border-t border-ink-700/60 pt-3">
                          <div className="flex flex-wrap items-end gap-4">
                            <div>
                              <p className="label">Quantity</p>
                              <div className="mt-1 flex items-center gap-1.5">
                                <QuantityField
                                  value={quantity}
                                  onCommit={(next) =>
                                    updateEntry(
                                      { ...entry, quantity: sanitizeQuantity(next), updatedAt: new Date().toISOString() }
                                    )
                                  }
                                  testId="bulk-entry-qty"
                                />
                                {quantity > 1 && lineReference != null && (
                                  <span className="num text-xs text-ink-300" data-testid="bulk-entry-line-reference">
                                    Ref {formatEur(lineReference)}
                                  </span>
                                )}
                              </div>
                            </div>
                            <div className="pb-1 text-xs text-ink-400">
                              {reference ? (
                                <>
                                  <span className="font-semibold uppercase tracking-wider text-ink-400">Reference</span>{' '}
                                  <span className="num font-semibold text-ink-100">{formatEur(reference.amountEur)}</span>
                                  <span className="block">
                                    {priceReferenceLabel(reference)}
                                  </span>
                                </>
                              ) : (
                                <span className="text-rose-200" data-testid="bulk-entry-missing">
                                  No valid reference price. This copy stays out of all money totals.
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="flex flex-wrap gap-1.5">
                            <button
                              type="button"
                              className="btn-secondary h-9 px-3 py-1.5 text-xs"
                              onClick={() => {
                                setCorrectingId(editing ? null : entry.id);
                                setError(null);
                              }}
                              aria-label={`Correct ${entry.card.name}`}
                              data-testid="bulk-entry-edit"
                            >
                              <Pencil size={14} />
                              {editing ? 'Close' : 'Correct card'}
                            </button>
                            <button
                              type="button"
                              className="btn-ghost h-9 px-2.5 py-1.5 text-xs text-ink-300"
                              onClick={() => duplicateEntry(entry)}
                              data-testid="bulk-entry-duplicate"
                            >
                              <Copy size={14} />
                              Add copy
                            </button>
                            <button
                              type="button"
                              className="btn-ghost h-9 px-2.5 py-1.5 text-xs text-ink-400 hover:text-rose-200"
                              onClick={() => removeEntry(entry)}
                              data-testid="bulk-entry-remove"
                            >
                              <Trash2 size={14} />
                              Remove
                            </button>
                          </div>
                        </div>

                        {editing && (
                          <BulkEntryEditor
                            key={`${entry.id}-${entry.updatedAt}`}
                            entry={entry}
                            percentageInput={session.percentageInput}
                            onCancel={() => setCorrectingId(null)}
                            onSave={(fields) => saveCorrection(entry, fields)}
                          />
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}

          {session.entries.length > 0 && (
            <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                className="btn-primary min-h-[48px] px-5"
                onClick={handleResumeScanning}
              >
                <Plus size={18} />
                Scan next card
              </button>
              <button type="button" className="btn-secondary min-h-[48px]" onClick={handleSaveSession}>
                <Save size={16} />
                Save session
              </button>
              <button
                type="button"
                className="btn-secondary min-h-[48px]"
                onClick={() => handleExport(session)}
                data-testid="bulk-export-bottom"
              >
                <Download size={16} />
                Export CSV
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
