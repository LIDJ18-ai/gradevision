/**
 * Shared camera stream manager.
 *
 * The stream is kept alive between scans so the next card can be captured
 * immediately. A new request reuses the live stream. Stopping the camera
 * increments a generation counter, so a late getUserMedia result can never
 * leave the camera on after the user leaves the scanner.
 */

const CAMERA_TIMEOUT_MS = 12000;

let activeStream: MediaStream | null = null;
let opening: Promise<MediaStream> | null = null;
let generation = 0;
const endedListeners = new Set<() => void>();

function stopTracks(stream: MediaStream): void {
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // The track may already be stopped.
    }
  }
}

function notifyEnded(): void {
  for (const listener of endedListeners) {
    try {
      listener();
    } catch {
      // A listener must not break camera cleanup.
    }
  }
}

function attachEndedListener(stream: MediaStream): void {
  const track = stream.getVideoTracks()[0];
  if (!track) return;
  track.addEventListener('ended', () => {
    if (activeStream !== stream) return;
    activeStream = null;
    opening = null;
    notifyEnded();
  });
}

function requestStreamWithTimeout(constraints: MediaStreamConstraints): Promise<MediaStream> {
  let timedOut = false;
  let timer = 0;
  const pending = navigator.mediaDevices.getUserMedia(constraints);
  // If the request finishes after the timeout, release its camera at once.
  pending
    .then((stream) => {
      if (timedOut) stopTracks(stream);
    })
    .catch(() => {
      // The rejection is handled by the race below.
    });
  const timeout = new Promise<MediaStream>((_, reject) => {
    timer = window.setTimeout(() => {
      timedOut = true;
      reject(new DOMException('The camera did not start in time.', 'TimeoutError'));
    }, CAMERA_TIMEOUT_MS);
  });
  return Promise.race([pending, timeout]).finally(() => window.clearTimeout(timer));
}

/**
 * Prefer the rear camera at a useful resolution, then step down gracefully.
 * Every attempt keeps the rear-camera preference until the final basic fallback.
 */
const CAMERA_ATTEMPTS: MediaStreamConstraints[] = [
  // Request the rear camera explicitly first. On iPhone this prevents Safari
  // from picking the front camera when a rear lens is available. If the
  // device has no rear camera (desktop), the exact request fails quickly and
  // the later attempts fall back without opening a front camera silently.
  {
    audio: false,
    video: { facingMode: { exact: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
  },
  {
    audio: false,
    video: { facingMode: { exact: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
  },
  {
    audio: false,
    video: { facingMode: { exact: 'environment' } },
  },
  {
    audio: false,
    video: {
      facingMode: { ideal: 'environment' },
      width: { ideal: 1920 },
      height: { ideal: 1080 },
    },
  },
  {
    audio: false,
    video: {
      facingMode: { ideal: 'environment' },
      width: { ideal: 1280 },
      height: { ideal: 720 },
    },
  },
  {
    audio: false,
    video: { facingMode: { ideal: 'environment' } },
  },
];

/** What the browser reports about the selected camera track. */
export interface CameraTrackSummary {
  facingMode: string;
  label: string;
  frontFacing: boolean;
}

export function describeCameraTrack(stream: MediaStream | null | undefined): CameraTrackSummary {
  const track = stream?.getVideoTracks?.()[0];
  const settings = (track?.getSettings?.() ?? {}) as Record<string, unknown>;
  const facingMode = typeof settings.facingMode === 'string' ? settings.facingMode : 'unknown';
  const label = track?.label ?? '';
  const frontFacing = facingMode === 'user' || /front|facetime|face time/i.test(label);
  return { facingMode, label, frontFacing };
}

/**
 * Warn when the browser gave a front camera. We never silently pretend it is
 * the rear camera; the user can see the warning and decide what to do.
 */
export function cameraSelectionNotice(stream: MediaStream | null | undefined): string | null {
  const info = describeCameraTrack(stream);
  if (!info.frontFacing) return null;
  return 'The front camera is in use because no rear camera was found. Turn the phone around to show the card, or use a browser with rear-camera access.';
}

function errorName(error: unknown): string {
  if (error instanceof DOMException) return error.name;
  if (error && typeof error === 'object' && 'name' in error) return String((error as { name?: unknown }).name ?? '');
  return '';
}

/** Ask the camera for continuous autofocus and auto exposure when the device exposes them. */
async function configureCameraTrack(stream: MediaStream): Promise<void> {
  const track = stream.getVideoTracks()[0];
  if (!track || typeof track.applyConstraints !== 'function') return;
  try {
    const capabilities = (
      typeof track.getCapabilities === 'function' ? track.getCapabilities() : {}
    ) as Record<string, unknown>;
    const advanced: Record<string, string> = {};
    const focusModes = capabilities.focusMode as string[] | undefined;
    const exposureModes = capabilities.exposureMode as string[] | undefined;
    const whiteBalanceModes = capabilities.whiteBalanceMode as string[] | undefined;
    if (focusModes?.includes('continuous')) advanced.focusMode = 'continuous';
    if (exposureModes?.includes('continuous')) advanced.exposureMode = 'continuous';
    if (whiteBalanceModes?.includes('continuous')) advanced.whiteBalanceMode = 'continuous';
    if (Object.keys(advanced).length === 0) return;
    await track.applyConstraints({ advanced: [advanced] } as MediaTrackConstraints);
  } catch {
    // Autofocus control is optional; the stream still works without it.
  }
}

async function tryRearCameraUpgrade(current: MediaStream): Promise<MediaStream> {
  const track = current.getVideoTracks()[0];
  const settings = track?.getSettings?.() ?? {};
  if (settings.facingMode === 'environment') return current;
  if (!navigator.mediaDevices.enumerateDevices) return current;

  try {
    const devices = (await navigator.mediaDevices.enumerateDevices()).filter(
      (device) => device.kind === 'videoinput' && device.deviceId
    );
    if (devices.length < 2) return current;
    const currentId = typeof settings.deviceId === 'string' ? settings.deviceId : '';
    const rear = devices.find(
      (device) =>
        device.deviceId !== currentId &&
        /(back|rear|environment|arri[eè]re|trasera|hinten|baksida|\bbak\b)/i.test(device.label)
    );
    if (!rear) return current;

    let upgraded: MediaStream;
    try {
      upgraded = await requestStreamWithTimeout({
        audio: false,
        video: {
          deviceId: { exact: rear.deviceId },
          width: { ideal: 2560 },
          height: { ideal: 1440 },
        },
      });
    } catch {
      try {
        upgraded = await requestStreamWithTimeout({
          audio: false,
          video: { deviceId: { exact: rear.deviceId } },
        });
      } catch {
        return current;
      }
    }

    if (activeStream !== current) {
      stopTracks(upgraded);
      return current;
    }
    activeStream = upgraded;
    attachEndedListener(upgraded);
    await configureCameraTrack(upgraded);
    stopTracks(current);
    return upgraded;
  } catch {
    return current;
  }
}

/** True only when the camera track is live and not muted (delivering frames). */
export function isUsableCameraTrack(stream: MediaStream | null | undefined): boolean {
  const track = stream?.getVideoTracks?.()[0];
  return Boolean(track && track.readyState === 'live' && !track.muted);
}

/**
 * A live track that is temporarily muted (iOS interruption, Control Center,
 * returning from background) is still the camera stream. Do not kill it and
 * show "Camera is off" while iOS can resume it on its own.
 */
export function isLiveCameraTrack(stream: MediaStream | null | undefined): boolean {
  const track = stream?.getVideoTracks?.()[0];
  return Boolean(track && track.readyState === 'live');
}

export function getLiveCameraStream(): MediaStream | null {
  if (!activeStream) return null;
  if (isLiveCameraTrack(activeStream)) return activeStream;
  const stale = activeStream;
  activeStream = null;
  stopTracks(stale);
  return null;
}

/** Subscribe to the camera stopping outside the app (for example unplugged or taken by another app). */
export function subscribeCamera(listener: () => void): () => void {
  endedListeners.add(listener);
  return () => endedListeners.delete(listener);
}

/** Stop the camera and cancel any pending start request. */
export function stopCameraStream(): void {
  generation += 1;
  opening = null;
  const stream = activeStream;
  activeStream = null;
  if (stream) stopTracks(stream);
}

/** Explain why camera capture cannot run in this browser context, or return null when it can. */
export function cameraSupportError(): string | null {
  if (typeof window === 'undefined') return null;
  const localhost = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
  if (!window.isSecureContext && !localhost) {
    return 'Camera access needs HTTPS. Open this page over a secure connection, or upload a photo instead.';
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    return 'Cameras are not available in this browser. Try Safari or Chrome over HTTPS, or upload a photo instead.';
  }
  return null;
}

export function cameraErrorMessage(error: unknown): string {
  const name = errorName(error);
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'Camera permission was denied. Allow camera access in your browser settings, then try again, or upload a photo instead.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No camera was found on this device. Upload a photo instead.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'The camera is busy in another app. Close that app and try again, or upload a photo instead.';
  }
  if (name === 'OverconstrainedError') {
    return 'This camera does not support a usable video mode. Upload a photo instead.';
  }
  if (name === 'NotSupportedError' || error instanceof TypeError) {
    return 'This browser does not support camera capture here. Upload a photo instead.';
  }
  if (name === 'TimeoutError') {
    return 'The camera did not start in time. Check camera permission, or upload a photo instead.';
  }
  if (name === 'AbortError') {
    return 'The camera did not open. Try again, or upload a photo instead.';
  }
  return 'The camera could not be opened. Check camera permission, or upload a photo instead.';
}

/**
 * Open the rear camera, or return the already running stream.
 * This is safe to call from a click handler before React mounts the video element.
 */
export function openCameraStream(): Promise<MediaStream> {
  const live = getLiveCameraStream();
  if (live) return Promise.resolve(live);
  if (opening) return opening;

  const supportError = cameraSupportError();
  if (supportError) {
    return Promise.reject(new DOMException(supportError, 'NotSupportedError'));
  }

  const requestGeneration = generation;
  const run = (async (): Promise<MediaStream> => {
    let stream: MediaStream | null = null;
    let firstError: unknown = null;
    for (let index = 0; index < CAMERA_ATTEMPTS.length; index++) {
      try {
        stream = await requestStreamWithTimeout(CAMERA_ATTEMPTS[index]);
        break;
      } catch (error) {
        if (!firstError) firstError = error;
        const name = errorName(error);
        const stopRetrying =
          name === 'TimeoutError' ||
          name === 'NotAllowedError' ||
          name === 'SecurityError' ||
          name === 'NotFoundError' ||
          name === 'AbortError';
        if (stopRetrying || index === CAMERA_ATTEMPTS.length - 1) throw error;
      }
    }
    if (!stream) throw firstError ?? new DOMException('The camera could not be opened.', 'NotFoundError');

    if (requestGeneration !== generation) {
      stopTracks(stream);
      throw new DOMException('Camera request cancelled.', 'AbortError');
    }

    const videoTrack = stream.getVideoTracks()[0];
    if (!videoTrack || videoTrack.readyState !== 'live') {
      stopTracks(stream);
      throw new DOMException('No working camera video track was found.', 'NotReadableError');
    }

    activeStream = stream;
    attachEndedListener(stream);
    await configureCameraTrack(stream);
    return tryRearCameraUpgrade(stream);
  })();

  const promise = run.finally(() => {
    if (opening === promise) opening = null;
  });
  opening = promise;
  return promise;
}
