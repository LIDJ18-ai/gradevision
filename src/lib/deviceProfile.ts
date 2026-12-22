/**
 * Small device profile used to pick a mobile-safe OCR and memory setup.
 * It does not identify the exact phone model and never blocks a browser.
 */
export type OcrModelProfile = 'mobile' | 'full';

function userAgent(): string {
  if (typeof navigator === 'undefined') return '';
  return navigator.userAgent || '';
}

/** True for iPhone, iPad and iPod, including iPadOS desktop-mode Safari. */
export function isAppleMobile(): boolean {
  const ua = userAgent();
  if (/iPhone|iPad|iPod/i.test(ua)) return true;
  if (typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || '') && navigator.maxTouchPoints > 1) {
    return true;
  }
  return false;
}

/** True for iOS and Android phones/tablets, or a browser reporting low memory. */
export function isMobileDevice(): boolean {
  const ua = userAgent();
  if (isAppleMobile() || /Android/i.test(ua)) return true;
  if (typeof navigator !== 'undefined') {
    const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
    if (typeof memory === 'number' && memory > 0 && memory <= 4) return true;
  }
  return false;
}

/**
 * Compact models and one OCR worker are used on phones. The `ocrProfile`
 * query value (mobile or full) is a local test override for Diagnostics and
 * desktop checking; the normal path uses the device profile only.
 */
export function getOcrModelProfile(): OcrModelProfile {
  if (typeof window !== 'undefined') {
    const override = new URLSearchParams(window.location.search).get('ocrProfile');
    if (override === 'mobile' || override === 'full') return override;
  }
  return isMobileDevice() ? 'mobile' : 'full';
}
