/**
 * Small pure text helpers for the local Diagnostics panel. They turn raw
 * engine errors into plain words and describe the browser/device profile
 * without exposing any private data or making network requests.
 */

function clean(value: string | null | undefined): string {
  return (value ?? '').replace(/\s+/g, ' ').trim();
}

/** User-friendly summary for a raw camera or OCR error. */
export function plainScanError(raw: string | null | undefined): string {
  const text = clean(raw);
  if (!text) return 'None';
  const lower = text.toLowerCase();
  if (
    /out of memory|rangeerror|cannot enlarge memory|aborted\(|allocat|no available backend/.test(lower)
  ) {
    return 'The OCR engine ran out of memory. Close other apps and try again, or tap Retry OCR engine.';
  }
  if (/timeout|timed out|took too long|did not start in time/.test(lower)) {
    return 'The scan took too long. Hold the card still and try again.';
  }
  if (/notallowed|permission.*denied|permission was denied/.test(lower)) {
    return 'Camera permission is blocked. Allow camera access in browser settings, then tap Start camera.';
  }
  if (/notfound|no camera was found|devicesnotfound/.test(lower)) {
    return 'No camera was found. Upload a photo instead.';
  }
  if (/trackstarterror|notreadable|camera is busy/.test(lower)) {
    return 'The camera is busy in another app. Close that app and try again, or upload a photo instead.';
  }
  if (/camera stopped|camera did not open|abort/.test(lower)) {
    return 'The camera stopped. Close other camera apps and tap Start camera.';
  }
  if (/networkerror|failed to fetch|load failed|importscripts|traineddata|fetch|ocr files/.test(lower)) {
    return 'The OCR files could not load. Check your internet connection and try again.';
  }
  if (/ocr engine could not start|paddle.*unavailable|number ocr is unavailable/.test(lower)) {
    return 'The number OCR engine could not start. Free OCR is used instead. Tap Retry OCR engine in Diagnostics.';
  }
  return 'The scan failed. Try again, or upload a photo instead.';
}

/** Short description of the device and browser for Diagnostics. */
export function browserProfileLabel(
  userAgent: string | null | undefined,
  platform: string | null | undefined = '',
  maxTouchPoints: number = 0
): string {
  const ua = clean(userAgent);
  const plat = clean(platform);
  const isIPadDesktop = /Mac/i.test(plat) && maxTouchPoints > 1;
  const iosVersion = ua.match(/OS (\d+(?:_\d+)*) like Mac OS X/);
  const safariVersion = ua.match(/Version\/(\d+(?:\.\d+)*).*Safari\//);
  if (/iPhone|iPad|iPod/i.test(ua) || isIPadDesktop) {
    const device = /iPad/i.test(ua) || isIPadDesktop ? 'iPad' : /iPod/i.test(ua) ? 'iPod' : 'iPhone';
    const parts = [device];
    if (iosVersion) parts.push(`iOS ${iosVersion[1].replace(/_/g, '.')}`);
    if (safariVersion) parts.push(`Safari ${safariVersion[1]}`);
    else if (/CriOS\//.test(ua)) parts.push('Chrome iOS');
    else if (/FxiOS\//.test(ua)) parts.push('Firefox iOS');
    return parts.join(' · ');
  }
  const androidVersion = ua.match(/Android (\d+(?:\.\d+)*)/);
  if (/Android/i.test(ua)) {
    const parts = ['Android'];
    if (androidVersion) parts.push(`Android ${androidVersion[1]}`);
    const chrome = ua.match(/Chrome\/(\d+(?:\.\d+)*)/);
    if (chrome) parts.push(`Chrome ${chrome[1]}`);
    else if (/SamsungBrowser\/(\d+(?:\.\d+)*)/.test(ua)) parts.push(`Samsung Internet ${ua.match(/SamsungBrowser\/(\d+(?:\.\d+)*)/)?.[1] ?? ''}`.trim());
    else if (/Firefox\/(\d+(?:\.\d+)*)/.test(ua)) parts.push(`Firefox ${ua.match(/Firefox\/(\d+(?:\.\d+)*)/)?.[1] ?? ''}`.trim());
    return parts.join(' · ');
  }
  const os = /Windows/i.test(ua) ? 'Windows' : /Mac OS X/i.test(ua) ? 'macOS' : /CrOS/i.test(ua) ? 'ChromeOS' : /Linux/i.test(ua) ? 'Linux' : '';
  let browser = '';
  if (/Edg\//.test(ua)) browser = `Edge ${ua.match(/Edg\/(\d+(?:\.\d+)*)/)?.[1] ?? ''}`.trim();
  else if (/Firefox\//.test(ua)) browser = `Firefox ${ua.match(/Firefox\/(\d+(?:\.\d+)*)/)?.[1] ?? ''}`.trim();
  else if (/Chrome\//.test(ua) && !/Chromium\//.test(ua)) browser = `Chrome ${ua.match(/Chrome\/(\d+(?:\.\d+)*)/)?.[1] ?? ''}`.trim();
  else if (safariVersion) browser = `Safari ${safariVersion[1]}`;
  else if (/Chrome\//.test(ua)) browser = 'Chromium browser';
  const parts = [os, browser].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : 'Desktop browser';
}

/** Interpret resource timing entries for the PaddleOCR model archives. */
export function modelCacheFromEntries(
  entries: ReadonlyArray<{ name?: string; transferSize?: number; encodedBodySize?: number; decodedBodySize?: number }>
): boolean | null {
  const models = entries.filter((entry) => /\/ocr-models\/[^?#]+\.tar(?:[?#]|$)/.test(entry.name ?? ''));
  if (models.length === 0) return null;
  if (models.some((entry) => (entry.transferSize ?? 0) > 0)) return false;
  const hasCacheEvidence = models.some(
    (entry) => (entry.encodedBodySize ?? 0) > 0 || (entry.decodedBodySize ?? 0) > 0
  );
  return hasCacheEvidence ? true : null;
}
