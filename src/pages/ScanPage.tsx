import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  Check,
  Cpu,
  ImagePlus,
  Lock,
  RefreshCw,
  ScanLine,
  ShieldCheck,
  Upload,
  X,
} from 'lucide-react';
import type { PhotoInput } from '@/types';
import { captureVideoFrame, fileToPhoto } from '@/lib/image';
import { warmOcr } from '@/lib/ocr';
import { warmPaddleOcr } from '@/lib/paddleOcr';
import { warmVisualCatalogue } from '@/lib/visualEngine';
import {
  cameraErrorMessage,
  cameraSelectionNotice,
  cameraSupportError,
  getLiveCameraStream,
  openCameraStream,
  stopCameraStream,
  subscribeCamera,
} from '@/lib/camera';

interface ScanPageProps {
  onPhoto: (photo: PhotoInput, source: 'camera' | 'upload') => void;
  /** True after "Scan Next Card": open the camera without an extra click. */
  autoStartCamera?: boolean;
  onAutoStartHandled?: () => void;
  /** Keep the camera stream alive while this page is unmounted between scans. */
  keepCameraAlive?: boolean;
  /** Send a captured or uploaded photo straight to identification. */
  autoIdentify?: boolean;
}

type Mode = 'idle' | 'starting' | 'camera' | 'preview';

function ScanIllustration() {
  return (
    <div className="relative mx-auto w-full max-w-[370px]">
      <div
        className="absolute -inset-8 rounded-full bg-accent-500/10 blur-3xl"
        aria-hidden="true"
      />
      <div className="panel relative overflow-hidden p-5 sm:p-6">
        <div className="mb-5 flex items-center justify-between">
          <span className="eyebrow">Scanner preview</span>
          <span className="chip border-accent-500/25 bg-accent-500/10 text-accent-300">
            <span className="h-1.5 w-1.5 rounded-full bg-accent-400" />
            One photo
          </span>
        </div>

        <div className="relative mx-auto aspect-[63/88] w-[78%] max-w-[250px]">
          <div className="absolute inset-0 overflow-hidden rounded-[14px] border border-ink-500 bg-gradient-to-br from-ink-700 via-ink-800 to-ink-900 shadow-2xl">
            <div className="flex h-full flex-col">
              <div className="flex items-center justify-between px-4 pt-4">
                <div className="space-y-1.5">
                  <div className="h-2 w-20 rounded-full bg-ink-200/70" />
                  <div className="h-1.5 w-12 rounded-full bg-ink-400/60" />
                </div>
                <div className="h-4 w-9 rounded-full border border-ink-500 bg-ink-900/70" />
              </div>

              <div className="relative mx-4 mt-3 flex-1 overflow-hidden rounded-lg border border-ink-600/80 bg-gradient-to-b from-accent-500/10 via-ink-850 to-ink-900">
                <div className="absolute inset-0 opacity-40 [background-image:radial-gradient(circle_at_30%_25%,rgba(86,231,134,0.45),transparent_38%),radial-gradient(circle_at_75%_70%,rgba(255,255,255,0.14),transparent_35%)]" />
                <svg viewBox="0 0 120 120" className="absolute inset-0 m-auto h-[62%] w-[62%] text-ink-500/50" aria-hidden="true">
                  <circle cx="60" cy="60" r="42" fill="none" stroke="currentColor" strokeWidth="7" />
                  <path d="M18 60h84" stroke="currentColor" strokeWidth="7" />
                  <circle cx="60" cy="60" r="15" fill="#121512" stroke="currentColor" strokeWidth="7" />
                  <circle cx="60" cy="60" r="5" fill="currentColor" />
                </svg>
                <div className="absolute left-0 right-0 top-1/2 h-px bg-accent-400 shadow-[0_0_18px_2px_rgba(86,231,134,0.65)]" />
                <div className="absolute left-3 top-3 h-5 w-5 border-l-2 border-t-2 border-accent-400" />
                <div className="absolute right-3 top-3 h-5 w-5 border-r-2 border-t-2 border-accent-400" />
                <div className="absolute bottom-3 left-3 h-5 w-5 border-b-2 border-l-2 border-accent-400" />
                <div className="absolute bottom-3 right-3 h-5 w-5 border-b-2 border-r-2 border-accent-400" />
              </div>

              <div className="flex items-end justify-between px-4 pb-4 pt-3">
                <div className="space-y-1.5">
                  <div className="h-1.5 w-24 rounded-full bg-ink-500/70" />
                  <div className="h-1.5 w-16 rounded-full bg-ink-600" />
                </div>
                <div className="h-5 w-10 rounded border border-ink-600 bg-ink-900/70" />
              </div>
            </div>
          </div>

          <div className="absolute -right-4 top-10 rounded-lg border border-ink-600 bg-ink-900/95 px-3 py-2 shadow-xl sm:-right-8">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-ink-400">Read locally</p>
            <p className="mt-0.5 text-xs font-bold text-white">Name · number · language</p>
          </div>
          <div className="absolute -left-3 bottom-12 rounded-lg border border-accent-500/25 bg-ink-900/95 px-3 py-2 shadow-xl sm:-left-7">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-accent-400">Next</p>
            <p className="mt-0.5 text-xs font-bold text-white">Finish · condition · price</p>
          </div>
        </div>

        <div className="mt-6 grid grid-cols-3 gap-2 border-t border-ink-700/70 pt-4 text-center">
          {['Front photo', 'Confirm card', 'Know your max'].map((label, index) => (
            <div key={label}>
              <p className="num text-sm font-semibold text-accent-400">0{index + 1}</p>
              <p className="mt-1 text-[11px] font-medium text-ink-300">{label}</p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export default function ScanPage({
  onPhoto,
  autoStartCamera = false,
  onAutoStartHandled,
  keepCameraAlive = false,
  autoIdentify = false,
}: ScanPageProps) {
  const [mode, setMode] = useState<Mode>('idle');
  const [photo, setPhoto] = useState<PhotoInput | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyUpload, setBusyUpload] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);
  const [needsTap, setNeedsTap] = useState(false);
  const [cameraNotice, setCameraNotice] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cameraRequestRef = useRef(0);
  const photoSourceRef = useRef<'camera' | 'upload'>('upload');
  const autoStartedRef = useRef(false);
  const keepAliveRef = useRef(keepCameraAlive);
  const modeRef = useRef(mode);
  const cleanupVideoRef = useRef<(() => void) | null>(null);
  keepAliveRef.current = keepCameraAlive;
  modeRef.current = mode;

  const attachStream = useCallback((video: HTMLVideoElement, stream: MediaStream) => {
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
        // Some mobile browsers block autoplay outside a tap. Show a clear tap
        // target instead of leaving the user on a disabled Capture button.
        if (video.srcObject === stream) setNeedsTap(true);
      });
    }

    cleanupVideoRef.current = () => {
      video.removeEventListener('loadedmetadata', markReady);
      video.removeEventListener('loadeddata', markReady);
      video.removeEventListener('playing', markReady);
      video.removeEventListener('resize', markReady);
      try {
        video.pause();
      } catch {
        // Ignore pause errors on a detached video element.
      }
      if (video.srcObject === stream) video.srcObject = null;
    };
  }, []);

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

  const releaseCamera = useCallback(() => {
    cameraRequestRef.current += 1;
    streamRef.current = null;
    stopCameraStream();
    setCameraReady(false);
    setCameraNotice(null);
  }, []);

  useEffect(() => {
    // Stop the camera when the page closes. If this scanner keeps the stream
    // for the next card, only detach the video element; the stream stays live.
    // Do not bump the request id here: React StrictMode simulates an unmount
    // right after mount and would otherwise cancel the first camera start.
    return () => {
      cleanupVideoRef.current?.();
      cleanupVideoRef.current = null;
      if (!keepAliveRef.current) stopCameraStream();
    };
  }, []);

  useEffect(
    () =>
      subscribeCamera(() => {
        // The track ended outside the app (camera taken by another app or unplugged).
        if (modeRef.current === 'camera' || modeRef.current === 'starting') {
          streamRef.current = null;
          setCameraReady(false);
          setMode('idle');
          setError('The camera stopped. Check camera permission or close other camera apps, then try again.');
        }
      }),
    []
  );

  const startCamera = useCallback(async () => {
    setError(null);
    const supportError = cameraSupportError();
    if (supportError) {
      setError(supportError);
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
      if (videoRef.current) attachStream(videoRef.current, live);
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
      if (videoRef.current) attachStream(videoRef.current, stream);
      warmOcr();
      warmPaddleOcr();
      warmVisualCatalogue(['en', 'ja']);
    } catch (cameraError) {
      if (requestId !== cameraRequestRef.current) return;
      if (cameraError instanceof DOMException && cameraError.name === 'AbortError') return;
      stopCameraStream();
      streamRef.current = null;
      setCameraNotice(null);
      setMode('idle');
      setCameraReady(false);
      setError(cameraErrorMessage(cameraError));
    }
  }, [attachStream]);

  // If the tab returns from the background with a dead or muted track, show a
  // clear recovery message instead of a frozen preview. A healthy stream just
  // resumes playback.
  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden || modeRef.current !== 'camera') return;
      const stream = streamRef.current ?? getLiveCameraStream();
      const track = stream?.getVideoTracks()[0];
      if (!stream || !track || track.readyState !== 'live' || track.muted) {
        streamRef.current = null;
        setCameraReady(false);
        setCameraNotice(null);
        setMode('idle');
        setError('The camera stopped while the tab was away. Tap Start camera to scan again.');
        return;
      }
      const video = videoRef.current;
      if (video) {
        if (video.srcObject !== stream) attachStream(video, stream);
        else {
          const playResult = video.play();
          if (playResult) playResult.catch(() => setNeedsTap(true));
        }
      }
      setCameraNotice(cameraSelectionNotice(stream));
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pageshow', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pageshow', onVisibility);
    };
  }, [attachStream]);

  // After "Scan Next Card" or "Start bulk scan", open or reuse the camera once.
  // If the camera is blocked or missing, the normal idle screen shows the error
  // and the upload option.
  useEffect(() => {
    if (!autoStartCamera) {
      autoStartedRef.current = false;
      return;
    }
    if (autoStartedRef.current) return;
    autoStartedRef.current = true;
    onAutoStartHandled?.();
    void startCamera();
  }, [autoStartCamera, onAutoStartHandled, startCamera]);

  const cancelCamera = () => {
    releaseCamera();
    setMode('idle');
  };

  const resumePreview = () => {
    const video = videoRef.current;
    if (!video) return;
    const playResult = video.play();
    if (playResult) {
      playResult
        .then(() => setNeedsTap(false))
        .catch(() => setNeedsTap(true));
    }
  };

  const capture = () => {
    const video = videoRef.current;
    if (!video) return;
    if (!cameraReady || !video.videoWidth || !video.videoHeight) {
      setError('The camera is still starting. Wait a moment and try again.');
      const retry = video.play();
      if (retry) retry.catch(() => {});
      return;
    }
    try {
      const frame = captureVideoFrame(video);
      setError(null);
      photoSourceRef.current = 'camera';
      if (!keepAliveRef.current) {
        cameraRequestRef.current += 1;
        streamRef.current = null;
        stopCameraStream();
        setCameraReady(false);
      }
      if (autoIdentify) {
        // Bulk scanning: go straight to identification; the parent swaps the
        // stage and the live stream stays ready for the next card.
        onPhoto(frame, 'camera');
        return;
      }
      setPhoto(frame);
      setMode('preview');
    } catch (captureError) {
      setError(captureError instanceof Error ? captureError.message : 'The photo could not be captured. Try again.');
    }
  };

  const handleFile = async (file: File | null | undefined) => {
    if (!file) return;
    setBusyUpload(true);
    setError(null);
    try {
      const uploaded = await fileToPhoto(file);
      releaseCamera();
      photoSourceRef.current = 'upload';
      if (autoIdentify) {
        onPhoto(uploaded, 'upload');
        return;
      }
      setPhoto(uploaded);
      setMode('preview');
    } catch (uploadError) {
      setError(uploadError instanceof Error ? uploadError.message : 'The image could not be opened.');
    } finally {
      setBusyUpload(false);
    }
  };

  const openUpload = () => fileInputRef.current?.click();

  const errorPanel = error ? (
    <div
      role="alert"
      className="flex items-start gap-3 rounded-xl border border-amber-400/25 bg-amber-400/10 px-4 py-3 text-sm text-amber-200"
    >
      <X size={17} className="mt-0.5 shrink-0" />
      <p>{error}</p>
    </div>
  ) : null;

  const hiddenFileInput = (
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
  );

  if (mode === 'camera' || mode === 'starting') {
    const waiting = mode === 'starting' || !cameraReady;
    return (
      <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6 lg:py-10">
        {hiddenFileInput}
        <div className="mb-5 flex items-end justify-between gap-4">
          <div>
            <p className="eyebrow">Camera</p>
            <h1 className="mt-1.5 text-2xl font-bold tracking-tight text-white sm:text-3xl">Place the cards in the frame</h1>
            <p className="mt-2 text-sm text-ink-300">One photo can contain 1–10 cards. Keep them flat, sharp and as evenly lit as you can; PokeScan finds each card.</p>
          </div>
          <button type="button" className="btn-ghost min-h-[44px] shrink-0" onClick={cancelCamera} data-testid="camera-cancel">
            <X size={16} />
            Cancel
          </button>
        </div>

        <div className="panel overflow-hidden p-3 sm:p-4">
          <div className="relative mx-auto flex min-h-[320px] w-full items-center justify-center overflow-hidden rounded-xl bg-black sm:min-h-[460px]">
            <video
              ref={bindVideo}
              playsInline
              muted
              autoPlay
              className="max-h-[62vh] w-full object-contain sm:max-h-[560px]"
              data-testid="camera-video"
            />
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <div className="relative h-[82%] w-[88%] rounded-xl border-2 border-dashed border-white/55 shadow-[0_0_0_9999px_rgba(0,0,0,0.22)]">
                <span className="absolute -left-0.5 -top-0.5 h-7 w-7 rounded-tl-xl border-l-4 border-t-4 border-accent-400" />
                <span className="absolute -right-0.5 -top-0.5 h-7 w-7 rounded-tr-xl border-r-4 border-t-4 border-accent-400" />
                <span className="absolute -bottom-0.5 -left-0.5 h-7 w-7 rounded-bl-xl border-b-4 border-l-4 border-accent-400" />
                <span className="absolute -bottom-0.5 -right-0.5 h-7 w-7 rounded-br-xl border-b-4 border-r-4 border-accent-400" />
                <span className="absolute inset-x-0 bottom-3 mx-auto w-fit rounded-full border border-ink-600 bg-ink-950/80 px-3 py-1 text-[11px] font-semibold text-ink-100">
                  Fit 1–10 cards inside this frame
                </span>
              </div>
            </div>
            {needsTap && mode === 'camera' ? (
              <button
                type="button"
                onClick={resumePreview}
                className="absolute inset-x-4 top-1/2 mx-auto w-fit -translate-y-1/2 rounded-xl border border-accent-400/60 bg-ink-950/90 px-5 py-3 text-sm font-semibold text-white shadow-xl"
                data-testid="camera-tap-start"
              >
                Tap to start the camera preview
              </button>
            ) : waiting ? (
              <p
                className="absolute inset-x-0 bottom-3 mx-auto w-fit rounded-full border border-ink-600 bg-ink-950/85 px-4 py-2 text-xs font-semibold text-ink-100"
                role="status"
                data-testid="camera-starting"
              >
                {mode === 'starting' ? 'Opening camera…' : 'Starting camera preview…'}
              </p>
            ) : null}
          </div>

          {cameraNotice && (
            <p className="mt-3 rounded-lg border border-amber-400/35 bg-amber-400/10 px-3 py-2 text-xs leading-relaxed text-amber-100" role="status" data-testid="camera-notice">
              {cameraNotice}
            </p>
          )}

          <div className="mt-4 flex flex-col items-center justify-between gap-3 sm:flex-row">
            <p className="text-xs text-ink-400">
              {keepCameraAlive
                ? 'The camera stays ready for the next photo. Nothing leaves this device.'
                : 'The photo stays on this device. Nothing is uploaded to a server.'}
            </p>
            <div className="flex w-full gap-2 sm:w-auto">
              <button type="button" className="btn-secondary min-h-[44px] flex-1 sm:flex-none" onClick={openUpload}>
                <Upload size={16} />
                Upload instead
              </button>
              <button
                type="button"
                className="btn-primary min-h-[44px] flex-1 sm:flex-none"
                onClick={capture}
                disabled={mode !== 'camera' || !cameraReady}
                data-testid="camera-capture"
              >
                <Camera size={17} />
                {cameraReady ? 'Capture photo' : 'Starting camera…'}
              </button>
            </div>
          </div>
        </div>

        <div className="mt-4">{errorPanel}</div>
      </div>
    );
  }

  if (mode === 'preview' && photo) {
    return (
      <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6 lg:py-10" data-testid="camera-preview">
        {hiddenFileInput}
        <div className="mb-5">
          <p className="eyebrow">Photo ready</p>
          <h1 className="mt-1.5 text-2xl font-bold tracking-tight text-white sm:text-3xl">Check your photo</h1>
          <p className="mt-2 text-sm text-ink-300">
            The card name and the number at the bottom should be sharp. One photo of the front is enough.
          </p>
        </div>

        <div className="grid gap-5 lg:grid-cols-[1fr_300px]">
          <div className="panel flex items-center justify-center overflow-hidden p-3 sm:p-5">
            <img
              src={photo.dataUrl}
              alt="Captured card photo"
              className="max-h-[64vh] w-auto max-w-full rounded-xl object-contain shadow-2xl"
            />
          </div>

          <div className="panel flex flex-col gap-3 p-5">
            <p className="text-sm font-semibold text-white">Use this photo</p>
            <p className="text-sm leading-relaxed text-ink-300">
              PokeScan will read the title and card number on this device, then search the free card catalogue.
            </p>
            <button
              type="button"
              className="btn-primary mt-1 w-full py-3.5"
              onClick={() => onPhoto(photo, photoSourceRef.current)}
              data-testid="identify-photo"
            >
              <ScanLine size={18} />
              Identify card
            </button>
            <button type="button" className="btn-secondary w-full" onClick={() => void startCamera()} data-testid="retake-photo">
              <RefreshCw size={16} />
              Retake photo
            </button>
            <button type="button" className="btn-ghost w-full" onClick={openUpload} disabled={busyUpload}>
              <ImagePlus size={16} />
              {busyUpload ? 'Opening image…' : 'Upload different image'}
            </button>
            {keepCameraAlive && (
              <p
                className="rounded-lg border border-accent-500/20 bg-accent-500/[0.06] px-3 py-2 text-xs leading-relaxed text-accent-200"
                data-testid="camera-kept-alive"
              >
                The camera stays ready. Retake or the next scan opens quickly.
              </p>
            )}
            <div className="mt-auto border-t border-ink-700/70 pt-4 text-xs leading-relaxed text-ink-400">
              <p className="flex items-center gap-1.5 font-medium text-ink-300">
                <Lock size={13} className="text-accent-400" />
                Private by design
              </p>
              <p className="mt-1.5">Card text is read in your browser. History is saved only in this browser.</p>
            </div>
          </div>
        </div>

        <div className="mt-4">{errorPanel}</div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-7xl px-4 py-10 sm:px-6 lg:py-16">
      {hiddenFileInput}
      <div className="grid items-center gap-12 lg:grid-cols-[1.08fr_0.92fr]">
        <div>
          <p className="eyebrow">Private Pokémon card scanner</p>
          <h1 className="mt-4 max-w-2xl text-balance text-4xl font-extrabold leading-[1.05] tracking-[-0.035em] text-white sm:text-5xl lg:text-[64px]">
            One photo.
            <span className="block text-accent-400">Every card. Know what to pay.</span>
          </h1>
          <p className="mt-6 max-w-xl text-base leading-relaxed text-ink-300 sm:text-lg">
            Photograph one or up to ten Pokémon cards in a single photo. PokeScan identifies each card and turns
            Cardmarket prices into your buying price.
          </p>

          <div className="mt-8 flex flex-col gap-3 sm:flex-row">
            <button
              type="button"
              className="btn-primary min-h-[58px] w-full px-8 text-base shadow-glow sm:w-auto"
              onClick={() => void startCamera()}
              data-testid="scan-card"
            >
              <Camera size={21} strokeWidth={2.4} />
              SCAN POKÉMON CARD
            </button>
            <button
              type="button"
              className="btn-secondary min-h-[58px] w-full px-6 text-base sm:w-auto"
              onClick={openUpload}
              disabled={busyUpload}
            >
              <Upload size={18} />
              {busyUpload ? 'Opening image…' : 'Upload image'}
            </button>
          </div>

          <div className="mt-7 flex flex-wrap gap-x-6 gap-y-2.5 text-sm text-ink-300">
            <span className="inline-flex items-center gap-2">
              <Check size={15} className="text-accent-400" />
              One front photo · 1–10 cards
            </span>
            <span className="inline-flex items-center gap-2">
              <Cpu size={15} className="text-accent-400" />
              Fast camera loop for piles
            </span>
            <span className="inline-flex items-center gap-2">
              <ShieldCheck size={15} className="text-accent-400" />
              No account. No API key.
            </span>
          </div>

          <div className="mt-8 max-w-xl border-l-2 border-amber-400/50 pl-4 text-sm leading-relaxed text-ink-300">
            <span className="font-semibold text-amber-300">Price honesty:</span> free Cardmarket data is a daily
            Price Guide Trend across all conditions and languages, not an exact live listing. Low is shown separately
            in the details. PokeScan labels it as a guide, and you can enter an exact listing you checked yourself.
          </div>

          <div className="mt-6">{errorPanel}</div>
        </div>

        <ScanIllustration />
      </div>
    </div>
  );
}
