import { localIdMatches, normalizeLocalId, numberLocalIds } from '@/lib/ocrParse';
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
  /** 'region' reads a whole line/block with no whitelist; 'line' reads one tight number line. */
  mode?: 'line' | 'region';
}

export interface NumberOcrResult {
  text: string;
  confidence: number;
}

export type NumberCropReader = (canvas: HTMLCanvasElement, mode?: 'line' | 'region') => Promise<NumberOcrResult>;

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
/**
 * Interpret a slash-less compact collector-number read. PaddleOCR sometimes
 * omits the slash ("4130" for 4/130, "20130" for 20/130) or reads it as "1"
 * ("101130" for 10/130), and adds trailing decoration such as "*".
 *
 * The digits are only split at the printed set total; no digit is invented.
 * When two local numbers are both plausible, the shorter one is primary and
 * the other is kept in `alternatives` so catalogue and artwork evidence must
 * resolve the ambiguity. Low-confidence reads are rejected.
 */
export function parseCompactSlashlessNumber(rawText: string, confidence: number): ParsedNumber | null {
  // NFKC turns full-width digits and slashes (common in Japanese OCR output)
  // into ASCII before the compact split. No digit is invented.
  const cleaned = rawText.normalize('NFKC').replace(/\s+/g, ' ').trim();
  if (!cleaned) return null;
  const token = cleaned.replace(/^[^0-9A-Za-z]+/, '').replace(/[^0-9A-Za-z]+$/, '');
  const compact = token.match(/(?:^|\D)(\d{4,6})$/);
  if (!compact) return null;
  const digits = compact[1];
  const totalDigits = digits.slice(-3);
  const localDigits = digits.slice(0, -3);
  const total = Number(totalDigits);
  if (!Number.isInteger(total) || total < 50 || total > 400) return null;
  const neededConfidence = digits.length >= 6 ? 65 : 55;
  if (confidence < neededConfidence) return null;
  const maxLocal = Math.max(total + 60, Math.round(total * 1.35));
  const plausible = (value: string): boolean => {
    if (!/^\d{1,3}$/.test(value)) return false;
    const valueNumber = Number(value);
    return valueNumber >= 1 && valueNumber <= maxLocal;
  };
  let primary = localDigits;
  const alternatives: string[] = [];
  if (localDigits.length >= 2) {
    // PaddleOCR can turn the thin slash into "0" or "1": "2/130" becomes
    // "20130*", "10/130" becomes "101130*". Keep the direct split as primary
    // and add the shorter local as an alternative when both are plausible.
    const last = localDigits[localDigits.length - 1];
    const shorter = localDigits.slice(0, -1);
    if ((last === '0' || last === '1') && plausible(shorter)) {
      if (plausible(localDigits)) {
        alternatives.push(shorter);
      } else {
        // "871130" cannot be 871/130; the last digit was the slash.
        primary = shorter;
      }
    }
  }
  if (!plausible(primary)) return null;
  return {
    localId: primary,
    total: totalDigits,
    raw: cleaned,
    trimmed: true,
    slashless: true,
    ...(alternatives.length > 0 ? { alternatives } : {}),
  };
}

export function parseCollectorNumberText(text: string): ParsedNumber | null {
  if (!text) return null;
  // Full-width Japanese digits/slashes (０１５／０６５) become ASCII first.
  const raw = text.normalize('NFKC').replace(/[ \t]+/g, ' ').trim();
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

/**
 * Build focused number crops from the upright card geometry.
 *
 * Fixed normalized boxes failed on real photos: a detected crop often keeps a
 * plastic-case or hand margin, so the printed collector number can sit from
 * about 85% to 98% of the crop height and anywhere in the bottom corners.
 * These crops scan overlapping vertical bands on both sides. They use local
 * contrast (not a global Otsu cut, which erased faint digits next to a bright
 * border) and add white padding so Tesseract sees complete glyphs.
 */
export function collectorNumberCrops(card: HTMLCanvasElement): NumberCrop[] {
  const crops: NumberCrop[] = [];

  const make = (
    label: string,
    x: number,
    y: number,
    w: number,
    h: number,
    outW: number,
    mode: 'adaptive' | 'plain',
    readMode: 'line' | 'region' = 'line'
  ) => {
    const sourceW = Math.max(1, Math.round(card.width * w));
    const sourceH = Math.max(1, Math.round(card.height * h));
    const outH = Math.max(48, Math.min(readMode === 'region' ? 680 : 360, Math.round((outW * sourceH) / sourceW)));
    const inner = document.createElement('canvas');
    inner.width = outW;
    inner.height = outH;
    const ctx = inner.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(card, card.width * x, card.height * y, sourceW, sourceH, 0, 0, outW, outH);
    const image = ctx.getImageData(0, 0, outW, outH);
    const data = image.data;
    const n = outW * outH;
    const gray = new Float32Array(n);
    const hist = new Uint32Array(256);
    for (let i = 0, p = 0; i < n; i++, p += 4) {
      const g = Math.round(0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2]);
      gray[i] = g;
      hist[g]++;
    }
    // Robust contrast stretch before local thresholding.
    let acc = 0;
    let lo = 0;
    let hi = 255;
    for (let v = 0; v < 256; v++) {
      acc += hist[v];
      if (acc >= n * 0.02) {
        lo = v;
        break;
      }
    }
    acc = 0;
    for (let v = 255; v >= 0; v--) {
      acc += hist[v];
      if (acc >= n * 0.02) {
        hi = v;
        break;
      }
    }
    const span = Math.max(24, hi - lo);
    const norm = new Float32Array(n);
    for (let i = 0; i < n; i++) norm[i] = Math.max(0, Math.min(255, ((gray[i] - lo) / span) * 255));

    if (mode === 'plain') {
      for (let i = 0, p = 0; i < n; i++, p += 4) {
        const v = norm[i];
        data[p] = data[p + 1] = data[p + 2] = v;
        data[p + 3] = 255;
      }
    } else {
      // Local-mean threshold with automatic polarity. This keeps tiny dark
      // digits on a coloured/glossy border and light digits on dark full-art
      // artwork, and removes slow glare/brightness gradients.
      // Window radius is a little larger than a digit stroke, not a large
      // fraction of the image. A huge radius follows border/banner gradients
      // and turns them into solid black blobs that hide the digits.
      const radius = Math.max(5, Math.round(outH * 0.07));
      const integral = new Float64Array((outW + 1) * (outH + 1));
      for (let y = 0; y < outH; y++) {
        let row = 0;
        for (let x = 0; x < outW; x++) {
          row += norm[y * outW + x];
          integral[(y + 1) * (outW + 1) + (x + 1)] = integral[y * (outW + 1) + (x + 1)] + row;
        }
      }
      const offset = 4.5;
      const diff = new Float32Array(n);
      let dark = 0;
      let bright = 0;
      for (let y = 0; y < outH; y++) {
        for (let x = 0; x < outW; x++) {
          const x0 = Math.max(0, x - radius);
          const y0 = Math.max(0, y - radius);
          const x1 = Math.min(outW - 1, x + radius);
          const y1 = Math.min(outH - 1, y + radius);
          const area = (x1 - x0 + 1) * (y1 - y0 + 1);
          const sum =
            integral[(y1 + 1) * (outW + 1) + (x1 + 1)] -
            integral[y0 * (outW + 1) + (x1 + 1)] -
            integral[(y1 + 1) * (outW + 1) + x0] +
            integral[y0 * (outW + 1) + x0];
          const mean = sum / area;
          const d = mean - norm[y * outW + x];
          diff[y * outW + x] = d;
          if (d > offset) dark++;
          else if (d < -offset) bright++;
        }
      }
      const invert = bright > dark * 1.5;
      for (let i = 0, p = 0; i < n; i++, p += 4) {
        const isText = invert ? diff[i] < -offset : diff[i] > offset;
        const value = isText ? 0 : 255;
        data[p] = data[p + 1] = data[p + 2] = value;
        data[p + 3] = 255;
      }
    }
    ctx.putImageData(image, 0, 0);

    // Add a white quiet zone around the crop. Tesseract often drops a line
    // whose glyphs touch the image border (common in tight corner crops).
    const pad = Math.max(18, Math.round(outH * 0.16));
    const canvas = document.createElement('canvas');
    canvas.width = outW + pad * 2;
    canvas.height = outH + pad * 2;
    const octx = canvas.getContext('2d');
    if (!octx) return;
    octx.fillStyle = '#ffffff';
    octx.fillRect(0, 0, canvas.width, canvas.height);
    octx.drawImage(inner, pad, pad);
    crops.push({ canvas, label, mode: readMode });
  };

  // Fast stage: both bottom corners as plain contrast-stretched line regions.
  // This mirrors the wide OCR strip that already reads larger, clear numbers
  // (for example "2/130" on dark photos), and handles two-line footer layouts.
  make('right-wide-region', 0.54, 0.875, 0.455, 0.12, 1400, 'plain', 'region');
  make('left-wide-region', 0.005, 0.875, 0.455, 0.12, 1400, 'plain', 'region');

  // Narrow overlapping bands cover margin-shifted crops on both sides. Each
  // band is only one text line high: mixing the collector number with the
  // copyright or level line above makes single-line OCR fail on both lines.
  // Right is used by vintage English cards; left by many modern cards.
  const bandStarts = [0.862, 0.892, 0.922, 0.952];
  const bandHeight = 0.032;
  for (let i = 0; i < bandStarts.length; i++) {
    make(`right-band-${i + 1}`, 0.815, bandStarts[i], 0.145, bandHeight, 900, 'adaptive');
    make(`left-band-${i + 1}`, 0.015, bandStarts[i], 0.145, bandHeight, 900, 'adaptive');
  }
  // Plain contrast-stretch versions of the main vintage/modern line are a
  // second chance when thresholding removes a very thin slash or digit.
  make('right-line-plain', 0.815, 0.892, 0.145, bandHeight, 900, 'plain');
  make('left-line-plain', 0.015, 0.892, 0.145, bandHeight, 900, 'plain');
  return crops;
}

/**
 * Read the collector number from focused crops and accept it only when
 * readings agree with usable confidence. Low-confidence or conflicting reads
 * return `accepted: false` with `number: null`.
 */
export async function readCollectorNumber(
  card: HTMLCanvasElement,
  reader: NumberCropReader,
  options: { focused?: boolean } = {}
): Promise<CollectorNumberReading> {
  const crops = collectorNumberCrops(card);
  const run = async (list: NumberCrop[]) => {
    const results = await Promise.all(
      list.map(async (crop) => {
        try {
          const result = await reader(crop.canvas, crop.mode);
          return { label: crop.label, text: result.text.replace(/\s+/g, ' ').trim(), confidence: result.confidence };
        } catch {
          return { label: crop.label, text: '', confidence: 0 };
        }
      })
    );
    return results.map((item) => ({ ...item, parsed: parseCollectorNumberText(item.text) }));
  };

  // Stage 1: broad plain-contrast regions in parallel. Most readable cards finish
  // here with only two OCR jobs. Stage 2: tight adaptive bands only when the
  // broad regions produced no reliable fraction.
  const broad = crops.filter((crop) => crop.mode === 'region');
  const focused = crops.filter((crop) => crop.mode !== 'region');
  const first = await run(broad);
  const firstDecision = decideCollectorNumber(first);
  if (firstDecision.accepted || options.focused === false) return firstDecision;
  const second = await run(focused);
  return decideCollectorNumber([...first, ...second]);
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
  const localMatch = numberLocalIds(observed).some((localId) => localIdMatches(localId, candidate.localId));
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
