import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Camera, Check, ImagePlus, Loader2, RefreshCw, ShieldCheck, Trash2, Upload, X } from 'lucide-react';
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
import { listCollection, putCollectionEntry } from '@/lib/collection';
import {
  clearFinishedJobs,
  commitPendingPhoto,
  discardPendingPhoto,
  jobStatusFromDecisions,
  makePendingPhoto,
  listPhotoJobs,
  markJobFailed,
  markJobProcessing,
  photoQueueConcurrency,
  queueOrder,
  removeJob,
  replacePhotoJobs,
  resetInterruptedJobs,
  retryJob,
  summarizeQueue,
  updateJobProgress,
  type PendingPhoto,
  type PhotoJob,
} from '@/lib/photoQueue';
import { evaluatePhotoResult, resolvePhotoJobCard } from '@/lib/photoScanRules';
import PhotoQueueList from '@/components/PhotoQueueList';
import PhotoDiagnostics from '@/components/PhotoDiagnostics';
import PhotoDebugPanel from '@/components/PhotoDebugPanel';
import CardCropEditor from '@/components/CardCropEditor';

type CameraMode = 'idle' | 'starting' | 'camera';

interface TrackInfo {
  state: string;
  muted: boolean;
  facingMode: string;
  label: string;
  frontFacing: boolean;
}

const IDLE_TRACK: TrackInfo = { state: 'none', muted: false, facingMode: 'unknown', label: '', frontFacing: false };

export default function PhotoScanPage() {
  const [pendingPhoto, setPendingPhoto] = useState<PendingPhoto | null>(null);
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
  modeRef.current = mode;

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
      const [storedJobs, entries] = await Promise.all([listPhotoJobs(), listCollection()]);
      if (cancelled) return;
      collectionFingerprintsRef.current = new Set(entries.map((entry) => entry.fingerprint));
      jobsRef.current = storedJobs;
      setJobs(storedJobs);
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
      const finalStatus = finalDecisions === evaluated.decisions ? evaluated.status : jobStatusFromDecisions(finalDecisions);
      let committed = false;
      commitJobs((current) => {
        const present = current.find((item) => item.id === jobId);
        if (!present) return current;
        if (mode === 'auto' && present.status !== 'processing') return current;
        committed = true;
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
    [commitJobs, defaultCondition]
  );

  const runJob = useCallback(
    async (jobId: string) => {
      if (activeIdsRef.current.has(jobId)) return;
      const job = jobsRef.current.find((item) => item.id === jobId);
      if (!job || job.status !== 'captured') return;
      activeIdsRef.current.add(jobId);
      const controller = new AbortController();
      controllersRef.current.set(jobId, controller);
      commitJobs((current) => markJobProcessing(current, jobId));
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
          },
        });
        if (controller.signal.aborted) return;
        await commitAnalyzedResult(jobId, result, 'auto');
      } catch (error) {
        if (controller.signal.aborted) return;
        const message =
          error instanceof Error && error.message
            ? error.message
            : 'The photograph could not be analyzed. Hold the card flat and sharp, then try again.';
        commitJobs((current) => markJobFailed(current, jobId, message));
      } finally {
        activeIdsRef.current.delete(jobId);
        if (controllersRef.current.get(jobId) === controller) controllersRef.current.delete(jobId);
      }
    },
    [commitAnalyzedResult, commitJobs, debugMode]
  );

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

  useEffect(() => {
    let cancelled = false;
    void fetchCardmarketConnectionStatus().then((status) => {
      if (!cancelled) setCardmarketStatus(status);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const capture = () => {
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
      setNotice(null);
      setPendingPhoto(makePendingPhoto(photo, 'camera'));
      setLastCaptureAt(new Date().toISOString());
      setLastCaptureSource('camera');
      setLastCaptureSize(`${canvas.width} x ${canvas.height}`);
      setFlash(true);
      window.setTimeout(() => setFlash(false), 220);
    } catch {
      setCameraError('The photo could not be captured. Press the shutter again.');
    }
  };

  const usePendingPhoto = () => {
    const pending = pendingPhoto;
    if (!pending) return;
    let jobId: string | null = null;
    commitJobs((current) => {
      const added = commitPendingPhoto(current, pending);
      jobId = added.job.id;
      return added.jobs;
    });
    setPendingPhoto(null);
    setActionError(null);
    setNotice(jobId ? 'Photo added to the queue. You can take the next photo now.' : null);
  };

  const retakePhoto = () => {
    discardPendingPhoto();
    setPendingPhoto(null);
    setActionError(null);
    setNotice(null);
    if (!isUsableCameraTrack(streamRef.current ?? getLiveCameraStream())) {
      void startCamera();
      return;
    }
    const video = videoRef.current;
    if (video) {
      const playResult = video.play();
      if (playResult) playResult.catch(() => setNeedsTap(true));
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

  const handleFile = async (file: File | null | undefined) => {
    if (!file) return;
    setBusyUpload(true);
    setActionError(null);
    try {
      const uploaded = await fileToPhoto(file);
      setPendingPhoto(makePendingPhoto(uploaded, 'upload'));
      setNotice(null);
      setLastCaptureAt(new Date().toISOString());
      setLastCaptureSource('upload');
      setLastCaptureSize(`${uploaded.width} x ${uploaded.height}`);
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
      confidence: 'confirmed' | 'uncertain'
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
      const resolved = resolvePhotoJobCard(currentJob, cardIndex, {
        candidate: chosen,
        confidence,
        condition: defaultCondition,
        existingFingerprints: collectionFingerprintsRef.current,
      });
      if (resolved.error) {
        if (resolved.duplicate) setNotice(resolved.error);
        else setActionError(resolved.error);
        return;
      }
      if (resolved.entry) {
        collectionFingerprintsRef.current.add(resolved.entry.fingerprint);
        try {
          await putCollectionEntry(resolved.entry);
        } catch (error) {
          collectionFingerprintsRef.current.delete(resolved.entry.fingerprint);
          setActionError(
            error instanceof Error ? error.message : 'The card could not be saved in this browser.'
          );
          return;
        }
      }
      commitJobs((current) => current.map((item) => (item.id === jobId ? resolved.job : item)));
      const name = resolved.job.decisions?.find((decision) => decision.cardIndex === cardIndex)?.candidateName;
      setNotice(
        confidence === 'confirmed'
          ? `Confirmed ${name ?? 'the printing'} and added it to your collection.`
          : 'Added as uncertain. No price is attached until you confirm the printing.'
      );
    },
    [commitJobs, defaultCondition]
  );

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
          Press the shutter once for each card. PokeScan reads that exact photograph in the background, adds reliable
          exact matches to your collection and keeps uncertain cards for review. You can take the next photo while the
          previous one is still processing.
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

      <section className="panel mt-4 overflow-hidden" data-testid="photo-camera-panel" aria-label="Photo camera">
        <div
          className="relative flex min-h-[300px] items-center justify-center overflow-hidden bg-black sm:min-h-[460px]"
          data-testid="photo-viewfinder"
        >
          {(mode === 'camera' || mode === 'starting') && (
            <video
              ref={bindVideo}
              playsInline
              muted
              autoPlay
              className={`max-h-[62vh] w-full object-contain sm:max-h-[560px] ${pendingPhoto ? 'opacity-0' : ''}`}
              data-testid="photo-camera-video"
            />
          )}

          {mode === 'idle' && !pendingPhoto && (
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

          {pendingPhoto && (
            <img
              src={pendingPhoto.photo.dataUrl}
              alt="Captured card photo preview"
              className="absolute inset-0 h-full w-full object-contain"
              data-testid="photo-preview-image"
            />
          )}

          {mode === 'camera' && !pendingPhoto && (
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

          {needsTap && mode === 'camera' && !pendingPhoto && (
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

          {pendingPhoto ? (
            <div data-testid="photo-preview">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="eyebrow text-accent-300">Photo captured</p>
                <span className="chip">Not in the queue yet</span>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-ink-300">
                Check that the card is sharp and fully in frame. Retake this photo, or use it to add it to the
                processing queue.
              </p>
              <div className="mt-3 grid grid-cols-2 gap-2">
                <button
                  type="button"
                  className="btn-secondary min-h-[56px] text-sm"
                  onClick={retakePhoto}
                  data-testid="photo-retake"
                >
                  <RefreshCw size={17} />
                  Retake
                </button>
                <button
                  type="button"
                  className="btn-primary min-h-[56px] text-sm"
                  onClick={usePendingPhoto}
                  data-testid="photo-use"
                >
                  <Check size={18} />
                  Use photo
                </button>
              </div>
            </div>
          ) : (
            <>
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
                    disabled={!cameraLive || trackMuted || Boolean(pendingPhoto)}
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
            </>
          )}
        </div>
      </section>

      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        data-testid="photo-upload"
        onChange={(event) => {
          const file = event.target.files?.[0];
          void handleFile(file);
          event.target.value = '';
        }}
      />

      {summary.added + summary.failed > 0 && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
          <p className="text-[11px] text-ink-500">
            Queue keeps photos in capture order. Added cards are saved in your collection.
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
            pendingCaptured: Boolean(pendingPhoto),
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
