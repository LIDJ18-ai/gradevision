import { localIdMatches, normalizeLocalId } from '@/lib/ocrParse';
import type { IdentifiedCard, ParsedNumber } from '@/types';

/**
 * Dedicated collector-number recognition.
 *
 * The recogniser reads small printed numbers from several geometry-derived
 * regions of the upright card and only returns a result when repeated readings
 * agree and have usable OCR confidence. It never uses a candidate's expected
 * number to "fill in" a digit. Catalogue metadata is used afterwards to
 * classify the observed number as matching, contradictory or unknown.
 */

export interface NumberCrop {
  canvas: HTMLCanvasElement;
  label: string;
}

export interface NumberOcrResult {
  text: string;
  confidence: number;
}

export type NumberCropReader = (canvas: HTMLCanvasElement) => Promise<NumberOcrResult>;

export interface CollectorNumberReading {
  /** Candidate was accepted as a reliable printed number. */
  accepted: boolean;
  /** Parsed number, preserving printed leading zeros in localId. */
  number: ParsedNumber | null;
  confidence: number;
  /** All readings and why they were accepted or rejected. */
  readings: Array<{ label: string; text: string; confidence: number; parsed: ParsedNumber | null }>;
  reason: string;
}

/** Normalise OCR digit confusions without inventing digits. */
function cleanNumberToken(raw: string): string {
  return raw
    .trim()
    .replace(/\s+/g, '')
    .replace(/[Oo]/g, '0')
    .replace(/[Il|]/g, '1');
}

function validTotal(total: string): boolean {
  if (!/^\d{2,3}$/.test(total)) return false;
  const value = Number(total);
  return value >= 10 && value <= 400;
}

function validLocalAgainstTotal(localId: string, total: number | null): boolean {
  const match = localId.match(/^([A-Z]{0,4})(\d{1,4})$/);
  if (!match) return false;
  const digits = match[2];
  const value = Number(digits);
  if (value < 1) return false;
  if (total == null) return digits.length >= 2 || Boolean(match[1]);
  const maxAllowed = Math.max(total + 60, Math.round(total * 1.35));
  return value <= maxAllowed;
}

/**
 * Parse one short OCR string from a collector-number crop. Leading zeros are
 * preserved in `localId`. Unrelated text (HP, level, damage, years) is rejected.
 */
export function parseCollectorNumberText(text: string): ParsedNumber | null {
  if (!text) return null;
  const raw = text.replace(/[ \t]+/g, ' ').trim();
  if (!raw) return null;
  if (/©|copyright|\b(?:19|20)\d{2}\b/i.test(raw)) return null;
  if (/\b(?:HP|LV\.?|LEVEL)\b/i.test(raw)) return null;

  // Fraction form with optional letter prefix: 004/130, 87/130, TG05/TG30.
  const fraction = raw.match(/\b([A-Za-z]{0,4})-?\s*([0-9OoIl|]{1,4})\s*[/%]\s*([A-Za-z]{0,4})-?\s*([0-9OoIl|]{1,4})\b/);
  if (fraction) {
    const prefix = (fraction[1] ?? '').toUpperCase();
    if (['HP', 'PS', 'KP', 'PK', 'NO'].includes(prefix)) return null;
    const localDigits = cleanNumberToken(fraction[2]);
    const totalRaw = cleanNumberToken(fraction[4]);
    if (!/^\d{1,4}$/.test(localDigits) || !/^\d+$/.test(totalRaw)) return null;
    // Printed set totals are two or three digits. A 4-digit total is only a
    // common OCR noise suffix ("1300" -> "130"); reject ambiguous fixes.
    if (totalRaw.length > 3) return null;
    if (!validTotal(totalRaw)) return null;
    const totalPrefix = (fraction[3] ?? '').toUpperCase();
    // TG05/TG30 style totals carry the same prefix as the numerator.
    if (totalPrefix && prefix && totalPrefix !== prefix) return null;
    const localId = `${prefix}${localDigits}`;
    if (!validLocalAgainstTotal(localId, Number(totalRaw))) return null;
    return { localId, total: totalRaw, raw: fraction[0].trim() };
  }

  // Promo / subset numbers without a slash: SWSH001, XY01, TG05.
  const promo = raw.match(/\b(SWSH|SM|XY|BW|DP|HGSS|TG|GG|RC)\s*-?\s*([0-9OoIl|]{2,4})\b/);
  if (promo) {
    const prefix = promo[1].toUpperCase();
    const digits = cleanNumberToken(promo[2]);
    if (!/^\d{2,4}$/.test(digits)) return null;
    return { localId: `${prefix}${digits}`, total: null, raw: promo[0].trim() };
  }

  // Plain number with no slash is only accepted with an explicit label (#12)
  // or a multi-digit standalone value, never from a random short crop.
  const labelled = raw.match(/(?:#|N[oº°]\.?|No\.?)\s*([A-Za-z]{0,4})\s*-?\s*([0-9OoIl|]{2,4})\b/);
  if (labelled) {
    const prefix = (labelled[1] ?? '').toUpperCase();
    const digits = cleanNumberToken(labelled[2]);
    if (!prefix && !/^\d{2,4}$/.test(digits)) return null;
    const localId = `${prefix}${digits}`;
    if (!validLocalAgainstTotal(localId, null)) return null;
    return { localId, total: null, raw: labelled[0].trim() };
  }

  const bare = cleanNumberToken(raw);
  if (/^\d{2,4}$/.test(bare) && Number(bare) >= 1) {
    return { localId: bare, total: null, raw };
  }
  return null;
}

/** Build focused, enhanced number crops from the upright card geometry. */
export function collectorNumberCrops(card: HTMLCanvasElement): NumberCrop[] {
  const crops: NumberCrop[] = [];
  const make = (label: string, x: number, y: number, w: number, h: number, thresholded: boolean) => {
    const outW = 640;
    const outH = Math.max(48, Math.min(180, Math.round((outW * h * card.height) / Math.max(1, w * card.width))));
    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(card, card.width * x, card.height * y, card.width * w, card.height * h, 0, 0, outW, outH);
    const image = ctx.getImageData(0, 0, outW, outH);
    const data = image.data;
    // Stretch grayscale contrast and optionally binarize. Dark printed digits
    // on coloured/foil backgrounds become clear black text on white.
    let min = 255;
    let max = 0;
    const gray = new Uint8Array(outW * outH);
    for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
      const g = Math.round(0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2]);
      gray[i] = g;
      if (g < min) min = g;
      if (g > max) max = g;
    }
    const span = Math.max(24, max - min);
    let threshold = 128;
    if (thresholded) {
      // Otsu threshold over the stretched luminance histogram.
      const hist = new Array<number>(256).fill(0);
      for (let i = 0; i < gray.length; i++) hist[Math.round(((gray[i] - min) / span) * 255)]++;
      let sum = 0;
      for (let i = 0; i < 256; i++) sum += i * hist[i];
      let sumB = 0;
      let wB = 0;
      let best = -1;
      for (let i = 0; i < 256; i++) {
        wB += hist[i];
        if (wB === 0) continue;
        const wF = gray.length - wB;
        if (wF === 0) break;
        sumB += i * hist[i];
        const mB = sumB / wB;
        const mF = (sum - sumB) / wF;
        const between = wB * wF * (mB - mF) * (mB - mF);
        if (between > best) {
          best = between;
          threshold = i;
        }
      }
    }
    for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
      const stretched = Math.max(0, Math.min(255, ((gray[i] - min) / span) * 255));
      const value = thresholded ? (stretched < threshold ? 0 : 255) : stretched;
      data[p] = data[p + 1] = data[p + 2] = value;
    }
    ctx.putImageData(image, 0, 0);
    crops.push({ canvas, label });
  };

  // Vintage / English cards print the number at bottom-right; many modern
  // cards print it at bottom-left. Try tight and wide regions for both.
  make('right-tight', 0.75, 0.935, 0.24, 0.058, true);
  make('right-tight-plain', 0.75, 0.935, 0.24, 0.058, false);
  make('right-wide', 0.69, 0.9, 0.305, 0.092, true);
  make('left-tight', 0.01, 0.935, 0.26, 0.058, true);
  make('left-tight-plain', 0.01, 0.935, 0.26, 0.058, false);
  make('left-wide', 0.005, 0.9, 0.31, 0.092, true);
  return crops;
}

/**
 * Read the collector number from focused crops and accept it only when
 * readings agree with usable confidence. Low-confidence or conflicting reads
 * return `accepted: false` with `number: null`.
 */
export async function readCollectorNumber(
  card: HTMLCanvasElement,
  reader: NumberCropReader
): Promise<CollectorNumberReading> {
  const crops = collectorNumberCrops(card);
  const results = await Promise.all(
    crops.map(async (crop) => {
      try {
        const result = await reader(crop.canvas);
        return { label: crop.label, text: result.text.replace(/\s+/g, ' ').trim(), confidence: result.confidence };
      } catch {
        return { label: crop.label, text: '', confidence: 0 };
      }
    })
  );
  const readings = results.map((item) => ({
    ...item,
    parsed: parseCollectorNumberText(item.text),
  }));
  return decideCollectorNumber(readings);
}

/** Combine parsed reads from independent crops into one conservative decision. */
export function decideCollectorNumber(
  readings: Array<{ label: string; text: string; confidence: number; parsed: ParsedNumber | null }>
): CollectorNumberReading {
  const groups = new Map<
    string,
    { number: ParsedNumber; support: number; confidence: number; labels: string[] }
  >();
  for (const item of readings) {
    if (!item.parsed) continue;
    const key = `${normalizeLocalId(item.parsed.localId)}/${item.parsed.total ?? ''}`;
    const existing = groups.get(key);
    if (existing) {
      existing.support += 1;
      existing.confidence = Math.max(existing.confidence, item.confidence);
      existing.labels.push(`${item.label}:${item.confidence}`);
    } else {
      groups.set(key, {
        number: item.parsed,
        support: 1,
        confidence: item.confidence,
        labels: [`${item.label}:${item.confidence}`],
      });
    }
  }
  const sorted = [...groups.values()].sort((a, b) => b.support - a.support || b.confidence - a.confidence);
  if (sorted.length === 0) {
    return {
      accepted: false,
      number: null,
      confidence: 0,
      readings,
      reason: 'No usable collector-number reading from any number region.',
    };
  }
  const best = sorted[0];
  const runnerUp = sorted[1];
  // A single low-confidence read is rejected. Accept either a confident read
  // or two independent regions that agree on the same number, and reject
  // conflicting reads with similar confidence.
  const reliable = best.confidence >= 58 || best.support >= 2;
  const ambiguous = runnerUp != null && runnerUp.confidence >= 45 && best.support === runnerUp.support;
  if (!reliable) {
    return {
      accepted: false,
      number: null,
      confidence: best.confidence,
      readings,
      reason: `Rejected low-confidence collector number (${Math.round(best.confidence)}%).`,
    };
  }
  if (ambiguous) {
    return {
      accepted: false,
      number: null,
      confidence: best.confidence,
      readings,
      reason: 'Rejected conflicting collector-number readings.',
    };
  }
  return {
    accepted: true,
    number: best.number,
    confidence: best.confidence,
    readings,
    reason: `Accepted ${best.number.localId}${best.number.total ? `/${best.number.total}` : ''} from ${best.support} region(s).`,
  };
}

export type NumberVerdict = 'match' | 'conflict' | 'unknown';

export interface NumberValidation {
  verdict: NumberVerdict;
  localIdMatches: boolean | null;
  totalMatches: boolean | null;
  reason: string;
}

/**
 * Compare an observed collector number with catalogue metadata for one
 * candidate. Leading zeros are ignored for equality but kept in display text.
 * The observed number is never changed to fit the candidate.
 */
export function validateCollectorNumberForCandidate(
  observed: ParsedNumber | null,
  candidate: Pick<IdentifiedCard, 'localId' | 'setOfficial' | 'setTotal'>
): NumberValidation {
  if (!observed) {
    return { verdict: 'unknown', localIdMatches: null, totalMatches: null, reason: 'No reliable collector number.' };
  }
  const localMatch = localIdMatches(observed.localId, candidate.localId);
  let totalMatch: boolean | null = null;
  if (observed.total != null) {
    const observedTotal = Number(observed.total);
    totalMatch =
      Number(candidate.setOfficial) === observedTotal || Number(candidate.setTotal) === observedTotal;
  }
  if (!localMatch) {
    return {
      verdict: 'conflict',
      localIdMatches: false,
      totalMatches: totalMatch,
      reason: `Printed number ${observed.localId} does not match catalogue number ${candidate.localId}.`,
    };
  }
  if (totalMatch === false) {
    return {
      verdict: 'conflict',
      localIdMatches: true,
      totalMatches: false,
      reason: `Printed total ${observed.total} does not match this set's total ${candidate.setOfficial ?? candidate.setTotal ?? '?'}.`,
    };
  }
  return {
    verdict: 'match',
    localIdMatches: true,
    totalMatches: totalMatch,
    reason: `Printed number ${observed.localId}${observed.total ? `/${observed.total}` : ''} matches this printing.`,
  };
}

/** True when the top visual candidate competes with a same-artwork printing. */
export function hasCloseReprintCandidate(prefilter: {
  topKey: string | null;
  topVisual: number;
  candidates: IdentifiedCard[];
  comparisons: Map<string, { visualScore: number; artworkScore: number } | null>;
} | null): boolean {
  if (!prefilter || !prefilter.topKey || prefilter.topVisual < 0.75) return false;
  const top = prefilter.comparisons.get(prefilter.topKey);
  if (!top) return false;
  const topCandidate = prefilter.candidates.find((candidate) => candidate.key === prefilter.topKey);
  for (const candidate of prefilter.candidates) {
    if (candidate.key === prefilter.topKey) continue;
    const comparison = prefilter.comparisons.get(candidate.key);
    if (!comparison) continue;
    // Different printing: another set, or a different collector number in a
    // similar set family. Same artwork with a close visual score is ambiguous.
    const sameSet = topCandidate && candidate.setId === topCandidate.setId;
    const sameNumber = topCandidate && localIdMatches(candidate.localId, topCandidate.localId);
    if (sameSet && sameNumber) continue;
    if (comparison.artworkScore >= top.artworkScore - 0.08 && comparison.visualScore >= prefilter.topVisual - 0.08) {
      return true;
    }
  }
  return false;
}
