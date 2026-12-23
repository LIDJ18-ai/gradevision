import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Camera, Check, ImagePlus, Loader2, RefreshCw, ShieldCheck, ShoppingCart, Trash2, Undo2, Upload, X } from 'lucide-react';
import type { ConditionCode, IdentifiedCard, MultiScanPoint, MultiScanResult, PhotoInput } from '@/types';
import { captureVideoCanvas, dataUrlToCanvas, fileToPhoto } from '@/lib/image';
import { warmOcr } from '@/lib/ocr';
import { warmPaddleOcr } from '@/lib/paddleOcr';
import { warmVisualCatalogue } from '@/lib/visualEngine';
import {
  cameraErrorMessage,
  cameraSelectionNotice,
  cameraSupportError,
  describeCameraTrack,
  getLiveCameraStream,
  isLiveCameraTrack,
  isUsableCameraTrack,
  openCameraStream,
  stopCameraStream,
  subscribeCamera,
} from '@/lib/camera';
import { isMobileDevice } from '@/lib/deviceProfile';
import { analyzeManualCard, analyzeSinglePhoto } from '@/lib/multiScan';
import { buildPhotoTrace } from '@/lib/photoTrace';
import type { CropRotation, ManualQuad } from '@/lib/manualCrop';
import { enrichCardWithCardmarket } from '@/lib/cardmarketEnrich';
import { loadPreferences } from '@/lib/preferences';
import {
  fetchCardmarketConnectionStatus,
  notConnectedCardmarketStatus,
  type CardmarketConnectionStatus,
} from '@/lib/cardmarketConnection';
import { deleteCollectionEntry, listCollection, putCollectionEntry, type CollectionEntry } from '@/lib/collection';
import {
  addOrIncrementCartItem,
  buildAutoCartItemFromCollectionEntry,
  buildCartItemFromCollectionEntry,
  listCartItems,
  makeCartItem,
  normalizeCartCondition,
  replaceCartItems,
  undoCartAdditions,
  type CartItem,
} from '@/lib/cart';
import { allVerifiedCards, jobFullyVerified } from '@/lib/photoCart';
import {
  clearFinishedJobs,
  commitPendingPhoto,
  jobStatusFromDecisions,
  makePendingPhoto,
  photoFingerprint,
  listPhotoJobs,
  markJobFailed,
  markJobProcessing,
  markJobTimedOut,
  photoQueueConcurrency,
  queueOrder,
  removeJob,
  replacePhotoJobs,
  resetInterruptedJobs,
  retryJob,
  scanTimeoutForDevice,
  summarizeQueue,
  timedOutJobIds,
  updateJobProgress,
  type PhotoJob,
} from '@/lib/photoQueue';
import { collectionFingerprint } from '@/lib/collection';
import { pickDefaultVariant } from '@/lib/bulkScan';
import { evaluatePhotoResult, resolvePhotoJobCard } from '@/lib/photoScanRules';
import PhotoQueueList, { type CardConfirmationOptions, type OpenReviewRequest } from '@/components/PhotoQueueList';
import PhotoDiagnostics from '@/components/PhotoDiagnostics';
import PhotoDebugPanel from '@/components/PhotoDebugPanel';
import CardCropEditor from '@/components/CardCropEditor';
import RecentScans from '@/components/RecentScans';
import {
  clearRecentScans,
  deleteRecentScan,
  listRecentScans,
  normalizeRecentScans,
  putRecentScan,
  recentScanId,
  removeRecentScanFromList,
  sanitizeRecentScan,
  upsertRecentScanList,
  type RecentScanRecord,
  type RecentScanStatus,
} from '@/lib/recentScans';
import { defaultRarityLabel, finishChoiceLabelForVariant } from '@/lib/cardAttributes';
import { assessToploaderLighting } from '@/lib/toploader';
import type { PhotoJobDecision } from '@/lib/photoQueue';

type CameraMode = 'idle' | 'starting' | 'camera';

interface TrackInfo {
  state: string;
  muted: boolean;
  facingMode: string;
  label: string;
  frontFacing: boolean;
}

const IDLE_TRACK: TrackInfo = { state: 'none', muted: false, facingMode: 'unknown', label: '', frontFacing: false };

interface AutoUndoInfo {
  cartItemId: string;
  action: 'added' | 'incremented';
  previousQuantity: number;
  sourceFingerprint: string | null;
  name: string;
  collectionEntryId: string | null;
  collectionFingerprint: string | null;
  /** Recent Scans entry to remove when this automatic addition is undone. */
  recentId?: string | null;
}

interface AutoNotice {
  message: string;
  detail: string | null;
  undo: AutoUndoInfo[];
}

/** Build one Recent Scans record for a job card. Same fingerprint always maps to the same id. */
function buildRecentRecord(args: {
  job: PhotoJob;
  card: MultiScanCard;
  candidate: IdentifiedCard | null;
  decision?: PhotoJobDecision | null;
  entry?: CollectionEntry | null;
  cartItemId?: string | null;
  forceNeedsReview?: boolean;
  statusOverride?: RecentScanStatus;
  existing?: RecentScanRecord | null;
  condition: ConditionCode;
  message?: string | null;
}): RecentScanRecord {
  const { job, card, candidate, decision, entry, existing } = args;
  const now = new Date().toISOString();
  const addedWithEntry = Boolean(entry && decision?.status === 'added' && !decision.uncertain && !args.forceNeedsReview);
  const duplicateAdded = Boolean(
    !entry && candidate && decision?.status === 'added' && !decision.uncertain && decision.duplicate && !args.forceNeedsReview
  );
  let status: RecentScanStatus = args.statusOverride ?? 'needs-review';
  if (!args.statusOverride) {
    if (addedWithEntry || duplicateAdded) status = 'added';
    else status = 'needs-review';
  }
  let cardRecord: IdentifiedCard | null = candidate;
  let variantId = '';
  let variantLabel = 'Not selected';
  let rarityLabel: string | null = null;
  let confidence: RecentScanRecord['confidence'] = null;
  if (entry) {
    cardRecord = entry.card;
    variantId = entry.variantId;
    variantLabel = entry.variantLabel;
    rarityLabel = entry.rarityLabel ?? defaultRarityLabel(entry.card);
    confidence = entry.confidence;
  } else if (candidate && decision?.status === 'added' && !decision.uncertain) {
    const variant = pickDefaultVariant(candidate, card.finishHint?.finish ?? null) ?? candidate.variants[0] ?? null;
    variantId = variant?.id ?? '';
    variantLabel = variant ? finishChoiceLabelForVariant(variant) : 'Not selected';
    rarityLabel = defaultRarityLabel(candidate);
    confidence = 'verified';
  } else if (candidate) {
    const variant = pickDefaultVariant(candidate, card.finishHint?.finish ?? null) ?? candidate.variants[0] ?? null;
    variantId = variant?.id ?? '';
    variantLabel = variant ? finishChoiceLabelForVariant(variant) : 'Not selected';
    rarityLabel = defaultRarityLabel(candidate);
    confidence = decision?.uncertain ? 'uncertain' : null;
  }
  return {
    id: recentScanId(job.fingerprint, card.index),
    jobId: job.id,
    photoFingerprint: job.fingerprint,
    cardIndex: card.index,
    capturedAt: existing?.capturedAt ?? job.capturedAt,
    updatedAt: now,
    status,
    confidence,
    card: status === 'failed' || status === 'processing' ? null : cardRecord,
    cropDataUrl: entry?.imageDataUrl || card.cropDataUrl || job.photo.dataUrl,
    candidateKey: candidate?.key ?? decision?.candidateKey ?? null,
    variantId,
    variantLabel,
    rarityLabel,
    condition: args.condition,
    cartItemId: args.cartItemId ?? null,
    message: args.message ?? null,
  };
}


export default function PhotoScanPage() {
  const [jobs, setJobs] = useState<PhotoJob[]>([]);
  const [queueLoaded, setQueueLoaded] = useState(false);
  const [defaultCondition] = useState<ConditionCode>(() => loadPreferences().condition ?? 'NM');
  const [mode, setMode] = useState<CameraMode>('idle');
  const [cameraReady, setCameraReady] = useState(false);
  const [needsTap, setNeedsTap] = useState(false);
  const [cameraNotice, setCameraNotice] = useState<string | null>(null);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [trackMuted, setTrackMuted] = useState(false);
  const [trackInfo, setTrackInfo] = useState<TrackInfo>(IDLE_TRACK);
  const [videoSize, setVideoSize] = useState({ width: 0, height: 0 });
  const [flash, setFlash] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [storageMessage, setStorageMessage] = useState<string | null>(null);
  const [autoNotice, setAutoNotice] = useState<AutoNotice | null>(null);
  const [recentScans, setRecentScans] = useState<RecentScanRecord[]>([]);
  const [openReviewRequest, setOpenReviewRequest] = useState<OpenReviewRequest | null>(null);
  const [liveGuidance, setLiveGuidance] = useState<string | null>(null);
  const [busyUpload, setBusyUpload] = useState(false);
  const [lastCaptureAt, setLastCaptureAt] = useState<string | null>(null);
  const [lastCaptureSource, setLastCaptureSource] = useState<string | null>(null);
  const [lastCaptureSize, setLastCaptureSize] = useState<string | null>(null);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [cardmarketStatus, setCardmarketStatus] = useState<CardmarketConnectionStatus>(() =>
    notConnectedCardmarketStatus()
  );
  const [cropJobId, setCropJobId] = useState<string | null>(null);
  const [cropBusy, setCropBusy] = useState(false);
  const [cropProgress, setCropProgress] = useState('');
  const [cropError, setCropError] = useState<string | null>(null);
  const cropControllerRef = useRef<AbortController | null>(null);
  const debugMode = useMemo(
    () => typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('debug') === 'photo',
    []
  );

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const cleanupVideoRef = useRef<(() => void) | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cameraRequestRef = useRef(0);
  const modeRef = useRef<CameraMode>(mode);
  const autoStartedRef = useRef(false);
  const jobsRef = useRef<PhotoJob[]>([]);
  const activeIdsRef = useRef<Set<string>>(new Set());
  const controllersRef = useRef<Map<string, AbortController>>(new Map());
  const collectionFingerprintsRef = useRef<Set<string>>(new Set());
  const saveTimerRef = useRef<number | null>(null);
  const autoNoticeTimerRef = useRef<number | null>(null);
  const lastCaptureMsRef = useRef(0);
  const progressRecentRef = useRef<Map<string, number>>(new Map());
  const cartSyncRef = useRef<Promise<void>>(Promise.resolve());
  const recentRef = useRef<RecentScanRecord[]>([]);
  const recentSyncRef = useRef<Promise<void>>(Promise.resolve());
  modeRef.current = mode;

  const writeRecent = useCallback((record: RecentScanRecord) => {
    const id = record.id;
    const existing = recentRef.current.find((entry) => entry.id === id);
    const nextRecord = sanitizeRecentScan({
      ...record,
      capturedAt: existing?.capturedAt ?? record.capturedAt,
    });
    if (!nextRecord) return;
    recentRef.current = upsertRecentScanList(recentRef.current, nextRecord);
    setRecentScans(recentRef.current);
    recentSyncRef.current = recentSyncRef.current
      .then(() => putRecentScan(nextRecord))
      .catch(() => {
        // Recent Scans is a convenience view; failures never block the Cart or History.
      });
  }, []);

  const removeRecent = useCallback((id: string | null | undefined) => {
    if (!id) return;
    recentRef.current = removeRecentScanFromList(recentRef.current, id);
    setRecentScans(recentRef.current);
    recentSyncRef.current = recentSyncRef.current
      .then(() => deleteRecentScan(id))
      .catch(() => {
        // The Cart and History state remain correct even if Recent Scans cleanup fails.
      });
  }, []);

  const clearRecentList = useCallback(() => {
    recentRef.current = [];
    setRecentScans([]);
    recentSyncRef.current = recentSyncRef.current.then(() => clearRecentScans()).catch(() => {});
  }, []);

  const queueCartTask = useCallback(<T,>(task: () => Promise<T>): Promise<T> => {
    const next = cartSyncRef.current.then(task, task);
    cartSyncRef.current = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }, []);

  const showAutoNotice = useCallback((notice: AutoNotice) => {
    setAutoNotice(notice);
    if (autoNoticeTimerRef.current != null) window.clearTimeout(autoNoticeTimerRef.current);
    autoNoticeTimerRef.current = window.setTimeout(() => {
      autoNoticeTimerRef.current = null;
      setAutoNotice(null);
    }, 15000);
  }, []);

  const commitJobs = useCallback((updater: (current: PhotoJob[]) => PhotoJob[]) => {
    const next = updater(jobsRef.current);
    if (next === jobsRef.current) return;
    jobsRef.current = next;
    setJobs(next);
  }, []);

  const refreshTrackInfo = useCallback((stream?: MediaStream | null) => {
    const active = stream ?? streamRef.current ?? getLiveCameraStream();
    const track = active?.getVideoTracks?.()[0];
    const summary = describeCameraTrack(active);
    setTrackInfo({
      state: track?.readyState ?? 'none',
      muted: track?.muted ?? false,
      facingMode: summary.facingMode,
      label: summary.label,
      frontFacing: summary.frontFacing,
    });
    setTrackMuted(Boolean(track?.muted));
  }, []);

  // Load the saved photo queue and collection fingerprints after a refresh.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [storedJobs, entries, storedRecent] = await Promise.all([
        listPhotoJobs(),
        listCollection(),
        listRecentScans(),
      ]);
      if (cancelled) return;
      collectionFingerprintsRef.current = new Set(entries.map((entry) => entry.fingerprint));
      jobsRef.current = storedJobs;
      setJobs(storedJobs);
      // Rebuild missing Recent Scans entries for photos already in the queue
      // (for example data saved before this version). Existing records win.
      const extras: RecentScanRecord[] = [];
      const existingIds = new Set(storedRecent.map((record) => record.id));
      const condition = loadPreferences().condition ?? 'NM';
      for (const job of storedJobs) {
        const now = new Date().toISOString();
        if (job.status === 'failed') {
          const id = recentScanId(job.fingerprint, 0);
          if (!existingIds.has(id)) {
            extras.push({
              id,
              jobId: job.id,
              photoFingerprint: job.fingerprint,
              cardIndex: 0,
              capturedAt: job.capturedAt,
              updatedAt: now,
              status: 'failed',
              confidence: null,
              card: null,
              cropDataUrl: job.photo.dataUrl,
              candidateKey: null,
              variantId: '',
              variantLabel: 'Not selected',
              rarityLabel: null,
              condition,
              cartItemId: null,
              message: job.error ?? 'The photograph could not be analyzed.',
            });
            existingIds.add(id);
          }
          continue;
        }
        if (job.status === 'captured' || job.status === 'processing') {
          const id = recentScanId(job.fingerprint, 0);
          if (!existingIds.has(id)) {
            extras.push({
              id,
              jobId: job.id,
              photoFingerprint: job.fingerprint,
              cardIndex: 0,
              capturedAt: job.capturedAt,
              updatedAt: now,
              status: 'processing',
              confidence: null,
              card: null,
              cropDataUrl: job.photo.dataUrl,
              candidateKey: null,
              variantId: '',
              variantLabel: 'Not selected',
              rarityLabel: null,
              condition,
              cartItemId: null,
              message: 'Reading card…',
            });
            existingIds.add(id);
          }
          continue;
        }
        const cards = job.result?.cards ?? [];
        for (const card of cards) {
          const decision = job.decisions?.find((item) => item.cardIndex === card.index) ?? null;
          if (decision?.status === 'added' && !decision.uncertain) continue;
          const id = recentScanId(job.fingerprint, card.index);
          if (existingIds.has(id)) continue;
          const candidate =
            card.candidates.find((item) => item.key === (decision?.candidateKey ?? card.selectedKey)) ?? card.candidates[0] ?? null;
          extras.push(
            buildRecentRecord({
              job,
              card,
              candidate,
              decision,
              existing: null,
              condition,
              message: decision?.reason ?? card.warnings[0] ?? 'Needs Review',
            })
          );
          existingIds.add(id);
        }
      }
      const merged = extras.length > 0 ? normalizeRecentScans([...storedRecent, ...extras]) : storedRecent;
      recentRef.current = merged;
      setRecentScans(merged);
      if (extras.length > 0) {
        for (const record of extras) void putRecentScan(record).catch(() => {});
      }
      setQueueLoaded(true);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Save the queue shortly after every change. Progress updates are stripped.
  useEffect(() => {
    if (!queueLoaded) return;
    if (saveTimerRef.current != null) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      void replacePhotoJobs(jobsRef.current).catch((error) => {
        setStorageMessage(
          error instanceof Error
            ? `The photo queue could not be saved in this browser: ${error.message}`
            : 'The photo queue could not be saved in this browser.'
        );
      });
    }, 500);
    return () => {
      if (saveTimerRef.current != null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
    };
  }, [jobs, queueLoaded]);

  // On unmount, stop in-flight OCR and keep the photos as Captured so they resume later.
  useEffect(() => {
    const controllers = controllersRef.current;
    const activeIds = activeIdsRef.current;
    return () => {
      if (saveTimerRef.current != null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      for (const controller of controllers.values()) controller.abort();
      controllers.clear();
      activeIds.clear();
      const reset = resetInterruptedJobs(jobsRef.current);
      if (reset.length > 0) {
        jobsRef.current = reset;
        void replacePhotoJobs(reset).catch(() => {
          // Next load sanitises an older "processing" job back to Captured.
        });
      }
    };
  }, []);

  const autoAddVerifiedEntries = useCallback(
    async (entries: CollectionEntry[], jobId: string, jobFingerprint: string) => {
      return queueCartTask(async () => {
        const current = await listCartItems();
        let next = current;
        const outcomes: Array<{
          status: 'added' | 'incremented' | 'duplicate-source';
          cartItemId: string;
          quantity: number;
          previousQuantity: number;
                    name: string;
            collectionEntryId: string;
            fingerprint: string;
            cardIndex: number;
        }> = [];
        for (const entry of entries) {
          const fingerprint = entry.fingerprint || collectionFingerprint(jobFingerprint, entry.cardIndex, entry.card.key);
          const item = buildAutoCartItemFromCollectionEntry(entry, jobId, fingerprint);
          if (!item) continue;
          const result = addOrIncrementCartItem(next, item);
          if (result.status !== 'duplicate-source') next = result.items;
          outcomes.push({
            status: result.status,
            cartItemId: result.cartItemId,
            quantity: result.quantity,
            previousQuantity: result.previousQuantity,
            name: entry.card.name,
            collectionEntryId: entry.id,
            fingerprint,
            cardIndex: entry.cardIndex,
          });
        }
        if (next !== current) await replaceCartItems(next);
        return outcomes;
      });
    },
    [queueCartTask]
  );

  const commitAnalyzedResult = useCallback(
    async (jobId: string, result: MultiScanResult, mode: 'auto' | 'manual'): Promise<boolean> => {
      const job = jobsRef.current.find((item) => item.id === jobId);
      if (!job) return false;
      if (mode === 'auto' && job.status !== 'processing') return false;
      const evaluated = evaluatePhotoResult(job, result, {
        condition: defaultCondition,
        existingFingerprints: collectionFingerprintsRef.current,
      });
      // Reserve fingerprints synchronously before any storage await, so two
      // workers cannot add the same photograph at the same time.
      for (const entry of evaluated.entries) collectionFingerprintsRef.current.add(entry.fingerprint);
      let finalDecisions = evaluated.decisions;
      for (const entry of evaluated.entries) {
        try {
          await putCollectionEntry(entry);
        } catch {
          collectionFingerprintsRef.current.delete(entry.fingerprint);
          finalDecisions = finalDecisions.map((decision) =>
            decision.collectionEntryId === entry.id
              ? {
                  ...decision,
                  status: 'needs-review' as const,
                  collectionEntryId: null,
                  reason: 'The card could not be saved in this browser. Review it and try again.',
                }
              : decision
          );
          setStorageMessage('A card could not be saved in this browser. Check local storage space.');
        }
      }

      // Verified cards enter the Cart immediately, with no edit form and no
      // extra button. The returned fingerprints block repeated processing of
      // this same photograph.
      let cartOk = true;
      let cartOutcomes: Awaited<ReturnType<typeof autoAddVerifiedEntries>> = [];
      const verifiedEntries = evaluated.entries;
      if (verifiedEntries.length > 0) {
        try {
          cartOutcomes = await autoAddVerifiedEntries(verifiedEntries, jobId, job.fingerprint);
        } catch (error) {
          cartOk = false;
          setStorageMessage(
            error instanceof Error
              ? `The card was saved in History, but the Cart could not be updated: ${error.message}`
              : 'The card was saved in History, but the Cart could not be updated.'
          );
          finalDecisions = finalDecisions.map((decision) =>
            decision.status === 'added' && !decision.uncertain
              ? {
                  ...decision,
                  status: 'needs-review' as const,
                  reason: 'Saved in History, but the Cart update failed. Confirm it to add it to the Cart.',
                }
              : decision
          );
        }
      }

      const finalStatus =
        finalDecisions === evaluated.decisions ? evaluated.status : jobStatusFromDecisions(finalDecisions);
      const autoRemoveJob =
        cartOk && finalStatus === 'added' && finalDecisions.length > 0 && finalDecisions.every((decision) => !decision.uncertain);

      if (cartOutcomes.length > 0) {
        const undo: AutoUndoInfo[] = cartOutcomes
          .filter((outcome) => outcome.status !== 'duplicate-source')
          .map((outcome) => ({
            cartItemId: outcome.cartItemId,
            action: outcome.status === 'incremented' ? 'incremented' : 'added',
            previousQuantity: outcome.previousQuantity,
            sourceFingerprint: outcome.fingerprint,
            name: outcome.name,
            collectionEntryId: outcome.collectionEntryId,
            collectionFingerprint: outcome.fingerprint,
            recentId: recentScanId(job.fingerprint, outcome.cardIndex),
          }));
        const messages = cartOutcomes.map((outcome) =>
          outcome.status === 'added'
            ? `Added ${outcome.name} to Cart.`
            : outcome.status === 'incremented'
              ? `Added another copy of ${outcome.name} to Cart. Quantity is now ${outcome.quantity}.`
              : `${outcome.name} from this photo is already in Cart. Not added again.`
        );
        showAutoNotice({
          message: messages.join(' '),
          detail: 'Saved in History. Ready for the next photo.',
          undo,
        });
      } else if (verifiedEntries.length === 0 && finalStatus === 'added') {
        showAutoNotice({
          message: 'This photo was already processed. It was not added to the Cart again.',
          detail: 'Saved in History.',
          undo: [],
        });
      }

      // Keep one Recent Scans entry per photograph fingerprint and card index.
      // Added cards stay visible; uncertain/needs-review cards stay listed too.
      for (const card of result.cards) {
        const decision = finalDecisions.find((item) => item.cardIndex === card.index) ?? null;
        const candidate =
          card.candidates.find((item) => item.key === (card.selectedKey ?? decision?.candidateKey)) ?? card.candidates[0] ?? null;
        const entry = evaluated.entries.find((item) => item.cardIndex === card.index) ?? null;
        const outcome = entry ? cartOutcomes.find((item) => item.collectionEntryId === entry.id) ?? null : null;
        const id = recentScanId(job.fingerprint, card.index);
        const existing = recentRef.current.find((item) => item.id === id) ?? null;
        if (!entry && decision?.status === 'added' && !decision.uncertain && decision.duplicate) {
          if (existing?.status === 'added') continue;
          writeRecent(
            buildRecentRecord({
              job,
              card,
              candidate,
              decision,
              existing: null,
              condition: defaultCondition,
              message: 'This photo was already processed. It was not added again.',
            })
          );
          continue;
        }
        const addedDirectly = Boolean(entry && decision?.status === 'added' && !decision.uncertain);
        writeRecent(
          buildRecentRecord({
            job,
            card,
            candidate,
            decision,
            entry,
            cartItemId: addedDirectly ? outcome?.cartItemId ?? null : null,
            existing,
            condition: defaultCondition,
            message: addedDirectly
              ? outcome?.status === 'incremented'
                ? 'Added another copy to Cart.'
                : 'Added to Cart and saved in History.'
              : decision?.reason ?? card.warnings[0] ?? 'Needs Review',
          })
        );
      }

      let committed = false;
      commitJobs((current) => {
        const present = current.find((item) => item.id === jobId);
        if (!present) return current;
        if (mode === 'auto' && present.status !== 'processing') return current;
        committed = true;
        // A fully verified card is no longer pending. It is in Cart and History.
        if (autoRemoveJob) return removeJob(current, jobId);
        return current.map((item) =>
          item.id === jobId
            ? {
                ...item,
                status: finalStatus,
                result,
                decisions: finalDecisions,
                error: null,
                progress: undefined,
                processingMs: result.totalMs,
                updatedAt: new Date().toISOString(),
              }
            : item
        );
      });
      return committed;
    },
    [autoAddVerifiedEntries, commitJobs, defaultCondition, showAutoNotice, writeRecent]
  );

  const runJob = useCallback(
    async (jobId: string) => {
      if (controllersRef.current.has(jobId)) return;
      const job = jobsRef.current.find((item) => item.id === jobId);
      if (!job || job.status !== 'captured') return;
      activeIdsRef.current.add(jobId);
      const controller = new AbortController();
      controllersRef.current.set(jobId, controller);
      commitJobs((current) => markJobProcessing(current, jobId));
      const timeoutMs = scanTimeoutForDevice(isMobileDevice());
      let timedOut = false;
      const failJob = (message: string) => {
        commitJobs((current) => markJobFailed(current, jobId, message));
        const id = recentScanId(job.fingerprint, 0);
        const existing = recentRef.current.find((item) => item.id === id) ?? null;
        if (!existing || (existing.status !== 'added' && existing.status !== 'needs-review')) {
          writeRecent({
            id,
            jobId: job.id,
            photoFingerprint: job.fingerprint,
            cardIndex: 0,
            capturedAt: existing?.capturedAt ?? job.capturedAt,
            updatedAt: new Date().toISOString(),
            status: 'failed',
            confidence: null,
            card: null,
            cropDataUrl: existing?.cropDataUrl || job.photo.dataUrl,
            candidateKey: null,
            variantId: '',
            variantLabel: 'Not selected',
            rarityLabel: null,
            condition: defaultCondition,
            cartItemId: null,
            message,
          });
        }
      };
      // A hard stop guarantees one slow OCR, image or network call can never
      // leave Reading Card spinning forever. The job becomes a Failed photo
      // that the user can retry or remove. The late result is ignored because
      // commitAnalyzedResult accepts only a job that is still processing.
      const timeoutTimer = window.setTimeout(() => {
        if (controllersRef.current.get(jobId) !== controller) return;
        timedOut = true;
        controller.abort();
        controllersRef.current.delete(jobId);
        activeIdsRef.current.delete(jobId);
        failJob(`The scan timed out after ${Math.round(timeoutMs / 1000)} seconds. The photo is still saved. Tap Retry or remove it.`);
      }, timeoutMs);
      try {
        const result = await analyzeSinglePhoto(job.photo, {
          // Photo Scan is one card per photograph. maxCards: 1 selects the
          // best central card-shaped target and never returns another
          // carpet patch as "card 1 of N". Multi-card work lives in Bulk Scan.
          maxCards: 1,
          signal: controller.signal,
          captureId: job.id,
          fingerprint: job.fingerprint,
          debugTrace: debugMode,
          onProgress: (progress) => {
            if (controller.signal.aborted) return;
            commitJobs((current) => updateJobProgress(current, jobId, progress.percent, progress.message));
            const lastPercent = progressRecentRef.current.get(jobId) ?? -1;
            if (progress.percent >= lastPercent + 10) {
              progressRecentRef.current.set(jobId, progress.percent);
              const id = recentScanId(job.fingerprint, 0);
              const existing = recentRef.current.find((item) => item.id === id) ?? null;
              if (existing?.status === 'processing') {
                writeRecent({
                  ...existing,
                  message: progress.message,
                  updatedAt: new Date().toISOString(),
                });
              }
            }
          },
        });
        if (controller.signal.aborted) return;
        await commitAnalyzedResult(jobId, result, 'auto');
      } catch (error) {
        if (controller.signal.aborted) {
          if (timedOut) return;
          return;
        }
        const message =
          error instanceof Error && error.message
            ? error.message
            : 'The photograph could not be analyzed. Hold the card flat and sharp, then try again.';
        failJob(message);
      } finally {
        window.clearTimeout(timeoutTimer);
        progressRecentRef.current.delete(jobId);
        if (controllersRef.current.get(jobId) === controller) {
          controllersRef.current.delete(jobId);
          activeIdsRef.current.delete(jobId);
        }
      }
    },
    [commitAnalyzedResult, commitJobs, debugMode, defaultCondition, writeRecent]
  );

  // Watchdog for suspended or backgrounded timers: any processing job whose
  // last progress update is older than the timeout budget becomes Failed.
  useEffect(() => {
    if (!queueLoaded) return;
    const timer = window.setInterval(() => {
      const timeoutMs = scanTimeoutForDevice(isMobileDevice());
      for (const jobId of timedOutJobIds(jobsRef.current, Date.now(), timeoutMs)) {
        const controller = controllersRef.current.get(jobId);
        controllersRef.current.delete(jobId);
        activeIdsRef.current.delete(jobId);
        controller?.abort();
        const job = jobsRef.current.find((item) => item.id === jobId);
        if (!job) continue;
        const message = `The scan timed out after ${Math.round(timeoutMs / 1000)} seconds. The photo is still saved. Tap Retry or remove it.`;
        commitJobs((current) => markJobTimedOut(current, jobId, timeoutMs));
        const id = recentScanId(job.fingerprint, 0);
        const existing = recentRef.current.find((item) => item.id === id) ?? null;
        if (existing?.status === 'processing') {
          writeRecent({ ...existing, status: 'failed', message, updatedAt: new Date().toISOString(), card: null, confidence: null });
        }
      }
    }, 2000);
    return () => window.clearInterval(timer);
  }, [commitJobs, queueLoaded, writeRecent]);

  // Queue runner: work on the oldest Captured photo when a worker slot is free.
  useEffect(() => {
    if (!queueLoaded) return;
    const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 4 : 4;
    const concurrency = photoQueueConcurrency(isMobileDevice(), cores);
    const processing = jobs.filter((job) => job.status === 'processing').length;
    const free = Math.max(0, concurrency - processing);
    if (free === 0) return;
    const waiting = queueOrder(jobs)
      .filter((job) => job.status === 'captured')
      .slice(0, free);
    for (const job of waiting) void runJob(job.id);
  }, [jobs, queueLoaded, runJob]);

  const attachStream = useCallback(
    (video: HTMLVideoElement, stream: MediaStream) => {
      cleanupVideoRef.current?.();
      video.muted = true;
      video.playsInline = true;
      video.setAttribute('playsinline', '');
      video.setAttribute('webkit-playsinline', '');
      video.srcObject = stream;

      const markReady = () => {
        if (video.videoWidth > 0 && video.videoHeight > 0) {
          setCameraReady(true);
          setNeedsTap(false);
          setCameraError(null);
          setVideoSize({ width: video.videoWidth, height: video.videoHeight });
        }
      };
      video.addEventListener('loadedmetadata', markReady);
      video.addEventListener('loadeddata', markReady);
      video.addEventListener('playing', markReady);
      video.addEventListener('resize', markReady);
      markReady();

      const playResult = video.play();
      if (playResult) {
        playResult.catch(() => {
          if (video.srcObject === stream) setNeedsTap(true);
        });
      }

      const track = stream.getVideoTracks()[0];
      const onMute = () => {
        setTrackMuted(true);
        refreshTrackInfo(stream);
      };
      const onUnmute = () => {
        setTrackMuted(false);
        refreshTrackInfo(stream);
        // iOS can resolve play() only after the track unmutes. Attach the
        // stream again if Safari dropped the video source during interruption.
        if (video.srcObject !== stream) video.srcObject = stream;
        const retry = video.play();
        if (retry) {
          retry
            .then(() => {
              setNeedsTap(false);
              setCameraError(null);
              markReady();
            })
            .catch(() => setNeedsTap(true));
        }
      };
      track?.addEventListener('mute', onMute);
      track?.addEventListener('unmute', onUnmute);
      refreshTrackInfo(stream);

      cleanupVideoRef.current = () => {
        video.removeEventListener('loadedmetadata', markReady);
        video.removeEventListener('loadeddata', markReady);
        video.removeEventListener('playing', markReady);
        video.removeEventListener('resize', markReady);
        track?.removeEventListener('mute', onMute);
        track?.removeEventListener('unmute', onUnmute);
        try {
          video.pause();
        } catch {
          // Ignore pause errors on a detached video element.
        }
        if (video.srcObject === stream) video.srcObject = null;
      };
    },
    [refreshTrackInfo]
  );

  const bindVideo = useCallback(
    (node: HTMLVideoElement | null) => {
      cleanupVideoRef.current?.();
      cleanupVideoRef.current = null;
      videoRef.current = node;
      if (!node) return;
      const stream = streamRef.current ?? getLiveCameraStream();
      if (stream) attachStream(node, stream);
    },
    [attachStream]
  );

  const startCamera = useCallback(async () => {
    setCameraError(null);
    const supportError = cameraSupportError();
    if (supportError) {
      setCameraError(supportError);
      setMode('idle');
      return;
    }
    const requestId = ++cameraRequestRef.current;
    setCameraReady(false);
    setNeedsTap(false);

    const live = getLiveCameraStream();
    if (live) {
      streamRef.current = live;
      setCameraNotice(cameraSelectionNotice(live));
      setMode('camera');
      refreshTrackInfo(live);
      warmOcr();
      warmPaddleOcr();
      warmVisualCatalogue(['en', 'ja']);
      return;
    }

    setMode('starting');
    try {
      const stream = await openCameraStream();
      if (requestId !== cameraRequestRef.current) return;
      streamRef.current = stream;
      setCameraNotice(cameraSelectionNotice(stream));
      setMode('camera');
      refreshTrackInfo(stream);
      warmOcr();
      warmPaddleOcr();
      warmVisualCatalogue(['en', 'ja']);
    } catch (error) {
      if (requestId !== cameraRequestRef.current) return;
      if (error instanceof DOMException && error.name === 'AbortError') return;
      stopCameraStream();
      streamRef.current = null;
      setCameraNotice(null);
      setTrackInfo(IDLE_TRACK);
      setMode('idle');
      setCameraReady(false);
      setCameraError(cameraErrorMessage(error));
    }
  }, [refreshTrackInfo]);

  // Open the camera once when PokeScan opens, like a dedicated scanning tool.
  useEffect(() => {
    if (autoStartedRef.current) return;
    autoStartedRef.current = true;
    void startCamera();
  }, [startCamera]);

  // The camera track ended outside the app (another app took it, or it was unplugged).
  useEffect(
    () =>
      subscribeCamera(() => {
        if (modeRef.current === 'camera' || modeRef.current === 'starting') {
          streamRef.current = null;
          setCameraReady(false);
          setTrackMuted(false);
          setTrackInfo(IDLE_TRACK);
          setMode('idle');
          setCameraError(
            'The camera stopped. Check camera permission or close other camera apps, then tap Start camera.'
          );
        }
      }),
    []
  );

  // Re-attach and play the live stream after an iOS interruption. A muted
  // track is still the camera stream: keep it and wait for iOS to release the
  // camera instead of killing it and falsely showing "Camera is off".
  const resumeCamera = useCallback(async (): Promise<boolean> => {
    const stream = streamRef.current ?? getLiveCameraStream();
    if (!stream || !isLiveCameraTrack(stream)) return false;
    const video = videoRef.current;
    if (!video) return false;
    if (video.srcObject !== stream) {
      attachStream(video, stream);
    } else {
      try {
        await video.play();
      } catch {
        setNeedsTap(true);
        return false;
      }
    }
    setNeedsTap(false);
    setCameraError(null);
    refreshTrackInfo(stream);
    setCameraNotice(cameraSelectionNotice(stream));
    if (video.videoWidth > 0 && video.videoHeight > 0) {
      setCameraReady(true);
      setVideoSize({ width: video.videoWidth, height: video.videoHeight });
    }
    return true;
  }, [attachStream, refreshTrackInfo]);

  // Returning from the background or locking the screen: reuse a healthy
  // stream, or show a clear recovery action instead of a frozen preview.
  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden || modeRef.current !== 'camera') return;
      const stream = streamRef.current ?? getLiveCameraStream();
      if (!stream || !isLiveCameraTrack(stream)) {
        stopCameraStream();
        streamRef.current = null;
        setCameraReady(false);
        setCameraNotice(null);
        setTrackMuted(false);
        setTrackInfo(IDLE_TRACK);
        setMode('idle');
        setCameraError('The camera stopped while the app was away. Tap Open camera to scan again.');
        return;
      }
      void resumeCamera();
      // iOS can take a moment to unmute the track after the app returns.
      // Retry play once without closing the stream.
      window.setTimeout(() => {
        if (document.hidden || modeRef.current !== 'camera') return;
        const current = streamRef.current ?? getLiveCameraStream();
        if (!isLiveCameraTrack(current)) return;
        void resumeCamera();
      }, 700);
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pageshow', onVisibility);
    window.addEventListener('focus', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pageshow', onVisibility);
      window.removeEventListener('focus', onVisibility);
    };
  }, [resumeCamera]);

  // Simple live camera guidance. It samples a tiny frame without stopping or
  // restarting the camera, and never blocks the shutter.
  useEffect(() => {
    if (mode !== 'camera' || !cameraReady || trackMuted) {
      setLiveGuidance(null);
      return;
    }
    const sample = () => {
      if (document.hidden) return;
      const video = videoRef.current;
      if (!video || video.readyState < 2 || !video.videoWidth) return;
      try {
        const lighting = assessToploaderLighting(video);
        setLiveGuidance(lighting.guidance[0] ?? null);
      } catch {
        setLiveGuidance(null);
      }
    };
    sample();
    const timer = window.setInterval(sample, 1400);
    return () => window.clearInterval(timer);
  }, [mode, cameraReady, trackMuted]);

  useEffect(() => {
    let cancelled = false;
    void fetchCardmarketConnectionStatus().then((status) => {
      if (!cancelled) setCardmarketStatus(status);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const enqueuePhoto = useCallback(
    (photo: PhotoInput, source: 'camera' | 'upload') => {
      const pending = makePendingPhoto(photo, source);
      commitJobs((current) => commitPendingPhoto(current, pending).jobs);
      setActionError(null);
      const pendingFingerprint = photoFingerprint(photo);
      const id = recentScanId(pendingFingerprint, 0);
      const existing = recentRef.current.find((item) => item.id === id) ?? null;
      // A repeated photograph of a card already added or waiting for review
      // keeps its existing Recent Scans entry. No duplicate row is created.
      if (!existing || (existing.status !== 'added' && existing.status !== 'needs-review')) {
        writeRecent({
          id,
          jobId: pending.id,
          photoFingerprint: pendingFingerprint,
          cardIndex: 0,
          capturedAt: existing?.capturedAt ?? pending.capturedAt,
          updatedAt: new Date().toISOString(),
          status: 'processing',
          confidence: null,
          card: null,
          cropDataUrl: photo.dataUrl,
          candidateKey: null,
          variantId: '',
          variantLabel: 'Not selected',
          rarityLabel: null,
          condition: defaultCondition,
          cartItemId: null,
          message: 'Reading card…',
        });
      }
      return pending.id;
    },
    [commitJobs, defaultCondition, writeRecent]
  );

  const capture = () => {
    const nowMs = Date.now();
    // A quick double tap or repeated frame must not enqueue the same shot twice.
    if (nowMs - lastCaptureMsRef.current < 450) return;
    const video = videoRef.current;
    const stream = streamRef.current ?? getLiveCameraStream();
    if (!video || !cameraReady || !video.videoWidth || !video.videoHeight) {
      setCameraError('The camera preview is not ready yet. Wait for the preview to appear and press the shutter again.');
      return;
    }
    if (!isUsableCameraTrack(stream)) {
      setCameraError('The camera is interrupted. Wait for the preview to resume, or tap Resume camera, then press the shutter again.');
      return;
    }
    if (video.readyState < 2) {
      setCameraError('The camera has not produced a current frame yet. Press the shutter again.');
      return;
    }
    try {
      // Capture the exact visible video frame. Keep enough pixels for the
      // collector number, without a 4K canvas on phones.
      const videoWidth = video.videoWidth;
      const videoHeight = video.videoHeight;
      const canvas = captureVideoCanvas(video, isMobileDevice() ? 1920 : 2400);
      const photo: PhotoInput = {
        dataUrl: canvas.toDataURL('image/jpeg', 0.92),
        width: canvas.width,
        height: canvas.height,
        originalWidth: videoWidth,
        originalHeight: videoHeight,
        orientation: canvas.height > canvas.width ? 'portrait' : canvas.width > canvas.height ? 'landscape' : 'square',
        captureMethod: 'camera-canvas',
      };
      setCameraError(null);
      setActionError(null);
      lastCaptureMsRef.current = nowMs;
      enqueuePhoto(photo, 'camera');
      setNotice('Photo queued. The camera is ready for the next card.');
      setLastCaptureAt(new Date().toISOString());
      setLastCaptureSource('camera');
      setLastCaptureSize(`${canvas.width} x ${canvas.height}`);
      setFlash(true);
      window.setTimeout(() => setFlash(false), 220);
    } catch {
      setCameraError('The photo could not be captured. Press the shutter again.');
    }
  };

  const resumePreview = () => {
    const video = videoRef.current;
    if (!video) return;
    void resumeCamera().then((ok) => {
      if (!ok) {
        const playResult = video.play();
        if (playResult) {
          playResult
            .then(() => {
              setNeedsTap(false);
              setCameraError(null);
            })
            .catch(() => setNeedsTap(true));
        }
      }
    });
  };

  const resumeCameraNow = () => {
    void resumeCamera().then((ok) => {
      if (!ok) {
        const stream = streamRef.current ?? getLiveCameraStream();
        if (!isLiveCameraTrack(stream)) {
          stopCameraStream();
          streamRef.current = null;
          setCameraReady(false);
          setTrackMuted(false);
          setTrackInfo(IDLE_TRACK);
          setMode('idle');
          setCameraError('The camera stopped. Check camera permission or close other camera apps, then tap Open camera.');
        }
      }
    });
  };

  const stopCamera = () => {
    cameraRequestRef.current += 1;
    streamRef.current = null;
    stopCameraStream();
    cleanupVideoRef.current?.();
    cleanupVideoRef.current = null;
    setCameraReady(false);
    setNeedsTap(false);
    setCameraNotice(null);
    setTrackMuted(false);
    setTrackInfo(IDLE_TRACK);
    setMode('idle');
  };

  const handleFiles = async (files: File[]) => {
    if (files.length === 0) return;
    setBusyUpload(true);
    setActionError(null);
    try {
      let queued = 0;
      for (const file of files) {
        const uploaded = await fileToPhoto(file);
        enqueuePhoto(uploaded, 'upload');
        queued += 1;
      }
      setNotice(`${queued} photo${queued === 1 ? '' : 's'} queued. You can add the next photo now.`);
      setLastCaptureAt(new Date().toISOString());
      setLastCaptureSource('upload');
      setLastCaptureSize(`${files.length} file${files.length === 1 ? '' : 's'}`);
    } catch (uploadError) {
      setActionError(uploadError instanceof Error ? uploadError.message : 'The image could not be opened.');
    } finally {
      setBusyUpload(false);
    }
  };

  const confirmCard = useCallback(
    async (
      jobId: string,
      cardIndex: number,
      candidate: IdentifiedCard | null,
      confidence: 'confirmed' | 'uncertain',
      options?: CardConfirmationOptions
    ) => {
      const job = jobsRef.current.find((item) => item.id === jobId);
      if (!job || !job.result) return;
      setActionError(null);
      let chosen = candidate;
      if (confidence === 'confirmed' && chosen && !chosen.variants.some((variant) => variant.cardmarketGuide)) {
        try {
          chosen = await enrichCardWithCardmarket(chosen);
        } catch {
          // The card can still be added without a Cardmarket price.
        }
      }
      const currentJob = jobsRef.current.find((item) => item.id === jobId);
      if (!currentJob) return;
      const fingerprint =
        chosen != null ? collectionFingerprint(currentJob.fingerprint, cardIndex, chosen.key) : null;
      let replaceExisting = false;
      let existingEntryId: string | null = null;
      if (confidence === 'confirmed' && fingerprint && collectionFingerprintsRef.current.has(fingerprint)) {
        // An uncertain result can already have a History entry. Confirming it
        // updates that entry in place rather than refusing it as a duplicate.
        const entries = await listCollection();
        const existing = entries.find((entry) => entry.fingerprint === fingerprint);
        if (existing) {
          replaceExisting = true;
          existingEntryId = existing.id;
        }
      }
      const resolved = resolvePhotoJobCard(currentJob, cardIndex, {
        candidate: chosen,
        confidence,
        condition: defaultCondition,
        existingFingerprints: collectionFingerprintsRef.current,
        replaceExisting,
        existingEntryId,
        ...(options?.variantId !== undefined
          ? { variantId: options.variantId, variantLabel: options.variantLabel ?? undefined }
          : {}),
        ...(options?.rarityLabel !== undefined ? { rarityLabel: options.rarityLabel } : {}),
      });
      if (resolved.error) {
        if (resolved.duplicate) setNotice(resolved.error);
        else setActionError(resolved.error);
        return;
      }
      const savedEntry = resolved.entry;
      if (savedEntry) {
        collectionFingerprintsRef.current.add(savedEntry.fingerprint);
        try {
          await putCollectionEntry(savedEntry);
        } catch (error) {
          collectionFingerprintsRef.current.delete(savedEntry.fingerprint);
          setActionError(
            error instanceof Error ? error.message : 'The card could not be saved in this browser.'
          );
          return;
        }
      }
      const name = savedEntry?.card.name ?? chosen?.name ?? 'the printing';
      if (confidence === 'confirmed' && savedEntry) {
        try {
          const added = await queueCartTask(async () => {
            const current = await listCartItems();
            const item = buildAutoCartItemFromCollectionEntry(savedEntry, jobId, savedEntry.fingerprint);
            if (!item) throw new Error('The confirmed card could not be prepared for the Cart.');
            const result = addOrIncrementCartItem(current, item);
            if (result.status !== 'duplicate-source') await replaceCartItems(result.items);
            return result;
          });
          const undo: AutoUndoInfo[] =
            added.status === 'duplicate-source'
              ? []
              : [
                  {
                    cartItemId: added.cartItemId,
                    action: added.status === 'incremented' ? 'incremented' : 'added',
                    previousQuantity: added.previousQuantity,
                    sourceFingerprint: savedEntry.fingerprint,
                    name,
                    collectionEntryId: replaceExisting ? null : savedEntry.id,
                    collectionFingerprint: replaceExisting ? null : savedEntry.fingerprint,
                    recentId: recentScanId(currentJob.fingerprint, cardIndex),
                  },
                ];
          const recentCard = currentJob.result?.cards.find((item) => item.index === cardIndex);
          if (recentCard) {
            const recentId = recentScanId(currentJob.fingerprint, cardIndex);
            const recentDecision = resolved.job.decisions?.find((item) => item.cardIndex === cardIndex) ?? null;
            writeRecent(
              buildRecentRecord({
                job: currentJob,
                card: recentCard,
                candidate: chosen ?? savedEntry.card,
                decision: recentDecision,
                entry: savedEntry,
                cartItemId: added.cartItemId,
                existing: recentRef.current.find((item) => item.id === recentId) ?? null,
                condition: savedEntry.condition,
                message:
                  added.status === 'duplicate-source'
                    ? 'Already in Cart. Not added again.'
                    : added.status === 'incremented'
                      ? 'Confirmed. Added another copy to Cart.'
                      : 'Confirmed and added to Cart.',
              })
            );
          }
          showAutoNotice({
            message:
              added.status === 'added'
                ? `Added ${name} to Cart.`
                : added.status === 'incremented'
                  ? `Added another copy of ${name} to Cart. Quantity is now ${added.quantity}.`
                  : `${name} from this photo is already in Cart. Not added again.`,
            detail: 'Printing confirmed. Saved in History.',
            undo,
          });
          const allHandled =
            resolved.job.decisions != null &&
            resolved.job.decisions.length > 0 &&
            resolved.job.decisions.every((decision) => decision.status === 'added' && !decision.uncertain);
          commitJobs((current) => {
            if (!current.some((item) => item.id === jobId)) return current;
            if (allHandled) return removeJob(current, jobId);
            return current.map((item) => (item.id === jobId ? resolved.job : item));
          });
        } catch (error) {
          commitJobs((current) => current.map((item) => (item.id === jobId ? resolved.job : item)));
          setActionError(
            error instanceof Error
              ? `The card was confirmed in History, but the Cart could not be updated: ${error.message}`
              : 'The card was confirmed in History, but the Cart could not be updated.'
          );
        }
      } else {
        commitJobs((current) => current.map((item) => (item.id === jobId ? resolved.job : item)));
        const recentCard = currentJob.result?.cards.find((item) => item.index === cardIndex);
        if (recentCard) {
          const recentId = recentScanId(currentJob.fingerprint, cardIndex);
          const recentDecision = resolved.job.decisions?.find((item) => item.cardIndex === cardIndex) ?? null;
          writeRecent(
            buildRecentRecord({
              job: currentJob,
              card: recentCard,
              candidate: chosen ?? resolved.entry?.card ?? recentCard.candidates[0] ?? null,
              decision: recentDecision,
              entry: resolved.entry,
              existing: recentRef.current.find((item) => item.id === recentId) ?? null,
              condition: defaultCondition,
              message: 'Added as uncertain. No price until the printing is confirmed.',
            })
          );
        }
        setNotice('Added as uncertain. No price is attached until you confirm the printing.');
      }
    },
    [commitJobs, defaultCondition, queueCartTask, showAutoNotice, writeRecent]
  );

  const undoAutoCart = useCallback(async () => {
    const currentNotice = autoNotice;
    if (!currentNotice || currentNotice.undo.length === 0) return;
    if (autoNoticeTimerRef.current != null) {
      window.clearTimeout(autoNoticeTimerRef.current);
      autoNoticeTimerRef.current = null;
    }
    setAutoNotice(null);
    try {
      await queueCartTask(async () => {
        const current = await listCartItems();
        const next = undoCartAdditions(
          current,
          currentNotice.undo.map((entry) => ({
            cartItemId: entry.cartItemId,
            action: entry.action,
            previousQuantity: entry.previousQuantity,
            sourceFingerprint: entry.sourceFingerprint,
          }))
        );
        await replaceCartItems(next);
      });
      for (const entry of currentNotice.undo) {
        if (entry.collectionEntryId && entry.collectionFingerprint) {
          try {
            await deleteCollectionEntry(entry.collectionEntryId);
            collectionFingerprintsRef.current.delete(entry.collectionFingerprint);
          } catch {
            // The Cart item is already removed. History stays intact if deletion fails.
          }
        }
        removeRecent(entry.recentId);
      }
      const names = Array.from(new Set(currentNotice.undo.map((entry) => entry.name))).join(', ');
      setNotice(`Undone. Removed ${names || 'the card'} from the Cart.`);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'The last Cart addition could not be undone.');
    }
  }, [autoNotice, queueCartTask, removeRecent]);

  const addAllVerifiedToCart = useCallback(async () => {
    const eligible = allVerifiedCards(jobsRef.current);
    if (eligible.length === 0) return;
    setActionError(null);
    try {
      const outcomes = await queueCartTask(async () => {
        const [current, entries] = await Promise.all([listCartItems(), listCollection()]);
        const byId = new Map(entries.map((entry) => [entry.id, entry]));
        const byFingerprint = new Map(entries.map((entry) => [entry.fingerprint, entry]));
        let next = current;
        const results: Array<{
          status: 'added' | 'incremented' | 'duplicate-source';
          cartItemId: string;
          quantity: number;
          previousQuantity: number;
          name: string;
          fingerprint: string;
        }> = [];
        for (const verified of eligible) {
          const entry =
            (verified.decision.collectionEntryId ? byId.get(verified.decision.collectionEntryId) : undefined) ??
            byFingerprint.get(verified.fingerprint);
          let item: CartItem | null = null;
          if (entry) {
            item = buildCartItemFromCollectionEntry(entry, {
              source: 'photo',
              sourceId: verified.job.id,
              sourceFingerprint: verified.fingerprint,
            });
          } else {
            const variant =
              pickDefaultVariant(verified.candidate, verified.card.finishHint?.finish ?? null) ??
              verified.candidate.variants[0] ??
              null;
            if (variant) {
              item = makeCartItem({
                card: verified.candidate,
                variant,
                confidence: verified.confirmedByUser ? 'confirmed' : 'verified',
                condition: normalizeCartCondition(verified.decision.condition),
                source: 'photo',
                sourceId: verified.job.id,
                sourceFingerprint: verified.fingerprint,
              });
            }
          }
          if (!item) continue;
          const result = addOrIncrementCartItem(next, item);
          if (result.status !== 'duplicate-source') next = result.items;
          results.push({
            status: result.status,
            cartItemId: result.cartItemId,
            quantity: result.quantity,
            previousQuantity: result.previousQuantity,
            name: verified.candidate.name,
            fingerprint: verified.fingerprint,
          });
        }
        await replaceCartItems(next);
        return results;
      });
      const addedCount = outcomes.filter((outcome) => outcome.status !== 'duplicate-source').length;
      const processedJobs = new Set(eligible.map((verified) => verified.job.id));
      const removable = new Set(
        jobsRef.current.filter((job) => processedJobs.has(job.id) && jobFullyVerified(job)).map((job) => job.id)
      );
      commitJobs((current) => current.filter((job) => !removable.has(job.id)));
      const undo: AutoUndoInfo[] = outcomes
        .filter((outcome) => outcome.status !== 'duplicate-source')
        .map((outcome) => ({
          cartItemId: outcome.cartItemId,
          action: outcome.status === 'incremented' ? 'incremented' : 'added',
          previousQuantity: outcome.previousQuantity,
          sourceFingerprint: outcome.fingerprint,
          name: outcome.name,
          collectionEntryId: null,
          collectionFingerprint: null,
        }));
      showAutoNotice({
        message:
          addedCount > 0
            ? `Added ${addedCount} verified card${addedCount === 1 ? '' : 's'} to Cart.`
            : 'All verified cards are already in Cart.',
        detail: 'Uncertain cards stay in Needs Review.',
        undo,
      });
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'The verified cards could not be added to the Cart.');
    }
  }, [commitJobs, queueCartTask, showAutoNotice]);

  const openRecentScan = useCallback((record: RecentScanRecord) => {
    setActionError(null);
    if (record.status === 'added') {
      if (record.cartItemId) {
        try {
          sessionStorage.setItem('pokescan:cart:correct', record.cartItemId);
        } catch {
          // Storage can be blocked in private mode; Cart still opens.
        }
      }
      window.location.hash = '#/cart';
      return;
    }
    if (record.status === 'needs-review') {
      const job = jobsRef.current.find((item) => item.id === record.jobId);
      const hasCard = Boolean(job?.result?.cards.some((card) => card.index === record.cardIndex));
      if (job && hasCard) {
        setOpenReviewRequest({ jobId: record.jobId, cardIndex: record.cardIndex, nonce: Date.now() });
        window.setTimeout(() => {
          document
            .querySelector(`[data-testid="photo-card-${record.jobId}-${record.cardIndex}"]`)
            ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }, 80);
        return;
      }
      if (record.card) {
        setNotice('This card is no longer in Needs Review. Opening History so you can correct it.');
        window.location.hash = '#/history';
      } else {
        setNotice('This photo is no longer in the queue. Take a new photo or upload it again.');
      }
      return;
    }
    const job = jobsRef.current.find((item) => item.id === record.jobId);
    if (job) {
      document
        .querySelector(`[data-testid="photo-job-${record.jobId}"]`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else {
      setNotice(
        record.status === 'failed'
          ? 'This failed photo is no longer in the queue. Upload it again to retry.'
          : 'This photo is no longer in the queue.'
      );
    }
  }, []);

  const closeCropEditor = useCallback(() => {
    cropControllerRef.current?.abort();
    cropControllerRef.current = null;
    setCropBusy(false);
    setCropProgress('');
    setCropError(null);
    setCropJobId(null);
  }, []);

  const removeJobById = useCallback(
    (jobId: string) => {
      const controller = controllersRef.current.get(jobId);
      if (controller) {
        controller.abort();
        controllersRef.current.delete(jobId);
      }
      if (cropJobId === jobId) closeCropEditor();
      activeIdsRef.current.delete(jobId);
      commitJobs((current) => removeJob(current, jobId));
      setNotice('Photo removed from the queue.');
    },
    [closeCropEditor, commitJobs, cropJobId]
  );

  const retryJobById = useCallback(
    (jobId: string) => {
      setActionError(null);
      commitJobs((current) => retryJob(current, jobId));
    },
    [commitJobs]
  );

  const openCropEditor = useCallback((jobId: string) => {
    setCropJobId(jobId);
    setCropBusy(false);
    setCropProgress('');
    setCropError(null);
  }, []);

  const confirmManualCrop = useCallback(
    async (quad: ManualQuad, rotation: CropRotation) => {
      const jobId = cropJobId;
      if (!jobId) return;
      const job = jobsRef.current.find((item) => item.id === jobId);
      if (!job) {
        closeCropEditor();
        return;
      }
      setCropBusy(true);
      setCropError(null);
      setCropProgress('Preparing the confirmed crop…');
      const controller = new AbortController();
      cropControllerRef.current = controller;
      try {
        const source = await dataUrlToCanvas(job.photo.dataUrl);
        const card = await analyzeManualCard(source, quad, {
          rotation,
          cardIndex: 0,
          id: `${job.id}-manual`,
          signal: controller.signal,
          onProgress: (fraction, _stage, message) => {
            if (!controller.signal.aborted) setCropProgress(`${Math.round(fraction * 100)}% · ${message}`);
          },
        });
        if (controller.signal.aborted) return;
        const previous = job.result;
        const result: MultiScanResult = {
          id: `${job.id}-manual-${Date.now()}`,
          createdAt: new Date().toISOString(),
          photo: job.photo,
          overlayDataUrl: previous?.overlayDataUrl ?? '',
          cards: [card],
          totalFound: 1,
          discardedCandidates: 0,
          method: 'manual',
          totalMs: card.processingMs,
          warnings: card.warnings,
          debug: ['MANUAL_CROP=user confirmed quad; OCR ran only on this crop'],
        };
        result.trace = buildPhotoTrace({
          captureId: job.id,
          fingerprint: job.fingerprint,
          photo: job.photo,
          result,
          debug: debugMode,
        });
        await commitAnalyzedResult(jobId, result, 'manual');
        if (!controller.signal.aborted) {
          closeCropEditor();
          setNotice('Crop confirmed and identified from the same original photograph.');
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        setCropError(error instanceof Error && error.message ? error.message : 'The crop could not be analyzed. Try again.');
      } finally {
        if (cropControllerRef.current === controller) cropControllerRef.current = null;
        if (!controller.signal.aborted) setCropBusy(false);
      }
    },
    [closeCropEditor, commitAnalyzedResult, cropJobId, debugMode]
  );

  const clearCompleted = () => {
    commitJobs((current) => clearFinishedJobs(current));
    setNotice('Cleared added and failed photos from the queue. Your collection is unchanged.');
  };

  const summary = useMemo(() => summarizeQueue(jobs), [jobs]);
  const orderedJobs = useMemo(() => queueOrder(jobs), [jobs]);
  const verifiedCount = useMemo(() => allVerifiedCards(jobs).length, [jobs]);
  const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 4 : 4;
  const concurrency = photoQueueConcurrency(isMobileDevice(), cores);
  const cameraLive = mode === 'camera' && cameraReady;
  const cropJob = cropJobId ? jobs.find((job) => job.id === cropJobId) ?? null : null;
  const cropExistingCorners: MultiScanPoint[][] = (cropJob?.result?.cards ?? [])
    .filter((card) => card.corners.length === 4)
    .map((card) => card.corners);
  const cropInitialQuad: MultiScanPoint[] | undefined = cropJob?.result?.cards.find((card) => card.corners.length === 4)?.corners;

  return (
    <div className="mx-auto max-w-3xl px-4 py-6 sm:px-6 lg:py-8" data-testid="photo-scan-page">
      <div>
        <p className="eyebrow">Photo scan</p>
        <h1 className="mt-1.5 text-2xl font-extrabold tracking-tight text-white sm:text-3xl">
          Photograph one card at a time
        </h1>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-ink-300">
          Press the shutter for each card. Verified cards enter the Cart and History automatically. Uncertain cards go
          to Needs Review and never enter the Cart. The camera stays ready while earlier photos process.
        </p>
      </div>

      <div className="mt-3 flex flex-wrap gap-1.5" data-testid="photo-session-stats">
        <span className="chip">{summary.total} {summary.total === 1 ? 'photo' : 'photos'}</span>
        <span className="chip border-accent-500/35 bg-accent-500/10 text-accent-300">Added {summary.cardsAdded}</span>
        <span className="chip border-amber-400/35 bg-amber-400/10 text-amber-200">Uncertain {summary.cardsUncertain}</span>
        <span className="chip border-rose-400/35 bg-rose-400/10 text-rose-200">Needs review {summary.cardsNeedsReview}</span>
      </div>

      {(notice || actionError) && (
        <div className="mt-3 space-y-2">
          {notice && (
            <p
              role="status"
              className="rounded-xl border border-accent-500/25 bg-accent-500/[0.08] px-3.5 py-2.5 text-xs leading-relaxed text-accent-100"
              data-testid="photo-notice"
            >
              {notice}
            </p>
          )}
          {actionError && (
            <div
              role="alert"
              className="flex items-start justify-between gap-3 rounded-xl border border-rose-400/30 bg-rose-400/10 px-3.5 py-2.5 text-xs leading-relaxed text-rose-100"
              data-testid="photo-action-error"
            >
              <p>{actionError}</p>
              <button type="button" className="shrink-0 text-rose-200" onClick={() => setActionError(null)} aria-label="Dismiss error">
                <X size={14} />
              </button>
            </div>
          )}
        </div>
      )}

      {autoNotice && (
        <div
          role="status"
          className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-accent-500/35 bg-accent-500/10 px-3.5 py-3 text-sm text-accent-50"
          data-testid="auto-cart-notice"
        >
          <div className="flex min-w-0 items-start gap-2">
            <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-accent-500/20 text-accent-300">
              <Check size={15} />
            </span>
            <div className="min-w-0">
              <p className="font-semibold leading-snug" data-testid="auto-cart-message">{autoNotice.message}</p>
              {autoNotice.detail && <p className="mt-0.5 text-xs text-accent-100/80">{autoNotice.detail}</p>}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {autoNotice.undo.length > 0 && (
              <button
                type="button"
                className="btn-secondary min-h-[44px] px-3 text-xs"
                onClick={() => void undoAutoCart()}
                data-testid="auto-cart-undo"
              >
                <Undo2 size={15} /> Undo
              </button>
            )}
            <button
              type="button"
              className="btn-primary min-h-[44px] px-3 text-xs"
              onClick={() => {
                window.location.hash = '#/cart';
              }}
              data-testid="auto-cart-view"
            >
              <ShoppingCart size={15} /> Cart
            </button>
          </div>
        </div>
      )}

      <section className="panel mt-4 overflow-hidden" data-testid="photo-camera-panel" aria-label="Photo camera">
        <div
          className="relative flex min-h-[300px] items-center justify-center overflow-hidden bg-black sm:min-h-[460px]"
          data-testid="photo-viewfinder"
        >
          {mode === 'camera' && (
            <video
              ref={bindVideo}
              playsInline
              muted
              autoPlay
              className="max-h-[62vh] w-full object-contain sm:max-h-[560px]"
              data-testid="photo-camera-video"
            />
          )}

          {mode === 'idle' && (
            <div className="flex min-h-[300px] flex-col items-center justify-center gap-3 px-5 py-10 text-center sm:min-h-[460px]">
              <span className="flex h-14 w-14 items-center justify-center rounded-2xl border border-ink-700 bg-ink-900 text-ink-300">
                <Camera size={24} />
              </span>
              <div>
                <p className="text-sm font-semibold text-white">Camera is off</p>
                <p className="mt-1 max-w-xs text-xs leading-relaxed text-ink-400">
                  {cameraError ?? 'Tap Open camera to photograph the next card. You can also upload a photo.'}
                </p>
              </div>
              <button
                type="button"
                className="btn-primary min-h-[52px] px-6"
                onClick={() => void startCamera()}
                data-testid="photo-start-camera"
              >
                <Camera size={18} />
                Open camera
              </button>
            </div>
          )}

          {mode === 'camera' && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <div className="relative aspect-[63/88] h-[86%] max-w-[82%] rounded-xl border-2 border-dashed border-white/55 shadow-[0_0_0_9999px_rgba(0,0,0,0.22)]">
                <span className="absolute -left-0.5 -top-0.5 h-7 w-7 rounded-tl-xl border-l-4 border-t-4 border-accent-400" />
                <span className="absolute -right-0.5 -top-0.5 h-7 w-7 rounded-tr-xl border-r-4 border-t-4 border-accent-400" />
                <span className="absolute -bottom-0.5 -left-0.5 h-7 w-7 rounded-bl-xl border-b-4 border-l-4 border-accent-400" />
                <span className="absolute -bottom-0.5 -right-0.5 h-7 w-7 rounded-br-xl border-b-4 border-r-4 border-accent-400" />
                <span className="absolute inset-x-0 bottom-3 mx-auto w-fit rounded-full border border-ink-600 bg-ink-950/80 px-3 py-1 text-[11px] font-semibold text-ink-100">
                  Fit one card inside the frame
                </span>
              </div>
            </div>
          )}

          {flash && <div className="pointer-events-none absolute inset-0 bg-white/80" data-testid="photo-flash" aria-hidden="true" />}

          {needsTap && mode === 'camera' && (
            <button
              type="button"
              onClick={resumePreview}
              className="absolute inset-x-4 top-1/2 mx-auto w-fit -translate-y-1/2 rounded-xl border border-accent-400/60 bg-ink-950/90 px-5 py-3 text-sm font-semibold text-white shadow-xl"
              data-testid="photo-tap-start"
            >
              Tap to start the camera preview
            </button>
          )}
          {mode === 'starting' && (
            <p
              className="absolute inset-x-0 bottom-3 mx-auto flex w-fit items-center gap-2 rounded-full border border-ink-600 bg-ink-950/85 px-4 py-2 text-xs font-semibold text-ink-100"
              role="status"
              data-testid="photo-camera-starting"
            >
              <Loader2 size={13} className="animate-spin" />
              Opening camera…
            </p>
          )}
          {trackMuted && mode === 'camera' && (
            <div
              className="absolute inset-x-3 top-3 flex flex-wrap items-center justify-center gap-2 rounded-lg border border-amber-400/40 bg-ink-950/90 px-3 py-2 text-center text-xs font-semibold text-amber-100"
              role="status"
              data-testid="photo-camera-interrupted"
            >
              <span>Camera interrupted. Waiting for the camera to resume.</span>
              <button
                type="button"
                className="btn-secondary min-h-[40px] px-3 text-xs"
                onClick={resumeCameraNow}
                data-testid="photo-resume-camera"
              >
                <RefreshCw size={14} /> Resume camera
              </button>
            </div>
          )}
        </div>

        <div className="p-3 sm:p-4" style={{ paddingBottom: 'calc(0.75rem + env(safe-area-inset-bottom))' }}>
          {cameraNotice && (
            <p
              className="mb-3 rounded-lg border border-amber-400/35 bg-amber-400/10 px-3 py-2 text-xs leading-relaxed text-amber-100"
              role="status"
              data-testid="photo-camera-notice"
            >
              {cameraNotice}
            </p>
          )}
          {cameraError && mode !== 'idle' && (
            <div
              role="alert"
              className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-400/35 bg-amber-400/10 px-3 py-2 text-xs text-amber-100"
              data-testid="photo-camera-error"
            >
              <span>{cameraError}</span>
              <button type="button" className="btn-secondary min-h-[44px] px-3 text-xs" onClick={() => void startCamera()}>
                <RefreshCw size={14} />
                Start camera again
              </button>
            </div>
          )}

          <div className="grid grid-cols-3 items-center gap-2">
                <div className="flex justify-start">
                  <button
                    type="button"
                    className="btn-secondary min-h-[48px] px-3 text-xs"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={busyUpload}
                    data-testid="photo-upload-button"
                  >
                    {busyUpload ? <Loader2 size={16} className="animate-spin" /> : <Upload size={16} />}
                    <span className="hidden sm:inline">{busyUpload ? 'Opening…' : 'Upload'}</span>
                  </button>
                </div>
                <div className="flex justify-center">
                  <button
                    type="button"
                    className="flex h-[88px] w-[88px] items-center justify-center rounded-full border-2 border-white/80 bg-ink-900/40 transition-transform active:scale-95 disabled:cursor-not-allowed disabled:opacity-40"
                    onClick={capture}
                    disabled={!cameraLive || trackMuted}
                    data-testid="photo-shutter"
                    aria-label="Capture photo"
                  >
                    <span className="block h-[70px] w-[70px] rounded-full bg-white shadow-[0_0_0_4px_rgba(0,0,0,0.35)]" />
                  </button>
                </div>
                <div className="flex justify-end">
                  {mode === 'camera' || mode === 'starting' ? (
                    <button
                      type="button"
                      className="btn-ghost min-h-[48px] px-2.5 text-xs text-ink-400"
                      onClick={stopCamera}
                      data-testid="photo-stop-camera"
                    >
                      <X size={16} />
                      <span className="hidden sm:inline">Stop</span>
                    </button>
                  ) : (
                    <span className="text-[10px] text-ink-500">Camera off</span>
                  )}
                </div>
              </div>
              <div className="mt-2 text-center">
                {trackMuted && mode === 'camera' ? (
                  <p className="flex items-center justify-center gap-1.5 text-[11px] text-amber-200" data-testid="photo-camera-status">
                    <RefreshCw size={13} />
                    Camera interrupted. Tap Resume camera if the preview does not return.
                  </p>
                ) : cameraLive ? (
                  <p className="flex items-center justify-center gap-1.5 text-[11px] text-ink-400" data-testid="photo-camera-status">
                    <ShieldCheck size={13} className="text-accent-400" />
                    {summary.processing > 0
                      ? `Camera ready · ${summary.processing} photo${summary.processing === 1 ? '' : 's'} processing in background`
                      : 'Camera ready. Press the shutter for one card.'}
                  </p>
                ) : mode === 'camera' ? (
                  <p className="flex items-center justify-center gap-1.5 text-[11px] text-ink-400" data-testid="photo-camera-status">
                    <Loader2 size={13} className="animate-spin" />
                    Starting the camera preview…
                  </p>
                ) : (
                  <p className="text-[11px] text-ink-400" data-testid="photo-camera-status">
                    {mode === 'starting' ? 'Starting the rear camera…' : 'Camera is off. Open the camera to photograph a card, or upload a photo.'}
                  </p>
                )}
              </div>
              {mode === 'camera' && liveGuidance && (
                <p
                  className="mx-auto mt-2 w-fit max-w-full rounded-lg border border-amber-400/35 bg-amber-400/10 px-3 py-1.5 text-center text-[11px] leading-relaxed text-amber-100"
                  role="status"
                  data-testid="photo-camera-guidance"
                >
                  {liveGuidance}
                </p>
              )}
              <p className="mt-2 text-center text-[11px] text-ink-500" data-testid="photo-auto-note">
                Each photo is queued automatically. No edit form or extra button is needed.
              </p>
        </div>
      </section>

      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        data-testid="photo-upload"
        multiple
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = '';
          void handleFiles(files);
        }}
      />

      <RecentScans records={recentScans} onOpen={openRecentScan} onClear={clearRecentList} />

      {verifiedCount > 0 && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-accent-500/25 bg-accent-500/[0.06] px-3.5 py-3">
          <div>
            <p className="text-sm font-semibold text-white">
              {verifiedCount} verified card{verifiedCount === 1 ? '' : 's'} not in Cart yet
            </p>
            <p className="text-[11px] text-ink-400">Uncertain cards stay in Needs Review.</p>
          </div>
          <button
            type="button"
            className="btn-primary min-h-[44px] px-4 text-xs"
            onClick={() => void addAllVerifiedToCart()}
            data-testid="photo-add-all-verified"
          >
            <ShoppingCart size={15} /> Add all verified cards
          </button>
        </div>
      )}

      {summary.added + summary.failed > 0 && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
          <p className="text-[11px] text-ink-500">
            Queue keeps photos in capture order. Verified cards leave the pending list and stay in Cart and History.
          </p>
          <button
            type="button"
            className="btn-secondary min-h-[44px] px-3 text-xs"
            onClick={clearCompleted}
            data-testid="photo-clear-completed"
          >
            <Trash2 size={14} />
            Clear completed
          </button>
        </div>
      )}

      <PhotoQueueList
        jobs={orderedJobs}
        defaultLanguage="en"
        onRemove={removeJobById}
        onRetry={retryJobById}
        onConfirmCard={confirmCard}
        onOpenCrop={openCropEditor}
        openReviewRequest={openReviewRequest}
      />

      {debugMode && <PhotoDebugPanel jobs={jobs} />}

      {cropJob && (
        <CardCropEditor
          photo={cropJob.photo}
          existingCorners={cropExistingCorners}
          initialQuad={cropInitialQuad}
          mode="photo"
          busy={cropBusy}
          progress={cropProgress}
          error={cropError}
          onClose={closeCropEditor}
          onConfirm={(quad, rotation) => void confirmManualCrop(quad, rotation)}
          onCancelProcessing={closeCropEditor}
        />
      )}

      <div className="mt-6 flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          className="btn-secondary min-h-[44px] px-3 text-xs"
          onClick={() => setShowDiagnostics((value) => !value)}
          data-testid="photo-diagnostics-toggle"
        >
          {showDiagnostics ? 'Hide diagnostics' : 'Local diagnostics'}
        </button>
        <p className="text-[11px] text-ink-500" data-testid="photo-cardmarket-state">
          {cardmarketStatus.listingsConfigured
            ? `Cardmarket listings connected · ${cardmarketStatus.provider ?? 'approved provider'}`
            : 'Cardmarket listings: not connected · Price Guide only, not a lowest listing'}
        </p>
      </div>

      {showDiagnostics && (
        <PhotoDiagnostics
          view={{
            cameraMode: mode,
            cameraReady,
            cameraError,
            cameraNotice,
            videoWidth: videoSize.width,
            videoHeight: videoSize.height,
            trackState: trackInfo.state,
            trackMuted: trackMuted || trackInfo.muted,
            facingMode: trackInfo.facingMode,
            trackLabel: trackInfo.label,
            frontFacing: trackInfo.frontFacing,
            pendingCaptured: false,
            lastCaptureAt,
            lastCaptureSource,
            lastCaptureSize,
            jobs,
            queueConcurrency: concurrency,
            cardmarket: cardmarketStatus,
            storageMessage,
          }}
          onClose={() => setShowDiagnostics(false)}
        />
      )}

      <p className="mt-4 flex items-start gap-1.5 text-[11px] leading-relaxed text-ink-500">
        <ImagePlus size={13} className="mt-0.5 shrink-0" />
        Photos, the queue and your collection stay in this browser with IndexedDB. Nothing is uploaded to a server.
      </p>
    </div>
  );
}
