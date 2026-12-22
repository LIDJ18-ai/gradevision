import {
  collectorNumberCrops,
  decideCollectorNumber,
  parseCollectorNumberText,
  parseCompactSlashlessNumber,
  type CollectorNumberReading,
} from '@/lib/collectorNumber';
import { cleanTitleLine, extractCardNumber, extractNameQueries, normalizeLocalId } from '@/lib/ocrParse';
import { recognizeDetailed, type DetailedOcrResult } from '@/lib/ocr';
import { getPaddleOcrStatus, isPaddleOcrConfigured, isPaddleOcrUsable, recognizeWithPaddle } from '@/lib/paddleOcr';
import type { NormalizedBox, NumberSide } from '@/lib/cardLayout';
import type { ParsedNumber } from '@/types';

/** One parsed OCR reading of the collector number with its card position. */
interface NumberRead {
  label: string;
  text: string;
  confidence: number;
  parsed: ParsedNumber | null;
  side?: NumberSide | null;
  box?: NormalizedBox | null;
}

interface ReadingInfo {
  side: NumberSide | null;
  box: NormalizedBox | null;
}

/**
 * Reading-first card reader.
 *
 * The scanner reads printed information before artwork:
 *   1. read the card name from the title area;
 *   2. locate the collector number in the bottom information area;
 *   3. crop and re-read the located number at high resolution.
 *
 * Artwork matching does not steer this stage. It runs later as an independent
 * verification signal.
 */

export interface NameVariantDebug {
  label: string;
  text: string;
  confidence: number;
  queries: string[];
}

export interface NameReading {
  /** Cleaned title lines that are safe to send to the catalogue search. */
  text: string;
  lines: string[];
  queries: string[];
  accepted: boolean;
  confidence: number;
  debug: NameVariantDebug[];
}

export interface NumberVariantDebug {
  label: string;
  text: string;
  confidence: number;
  parsed: string | null;
}

export interface NumberReading {
  number: ParsedNumber | null;
  /** All OCR text fragments that looked like a collector number. */
  rawText: string;
  confidence: number;
  accepted: boolean;
  reason: string;
  debug: NumberVariantDebug[];
  /** Upright-card side of the accepted collector-number line (era-aware layout). */
  side: NumberSide | null;
  /** Normalised line box on the upright card. */
  box: NormalizedBox | null;
  /** Full bottom OCR text, including set codes and rarity marks next to the number. */
  contextText: string;
}

export interface CardTextReading {
  name: NameReading;
  number: NumberReading;
  topText: string;
  bottomText: string;
  bottomContext: string;
  numberSide: NumberSide | null;
  numberBox: NormalizedBox | null;
  numberOverride?: ParsedNumber;
  zoneDebug: string;
  confidence: number;
  log: string[];
}

type CropMode = 'gray' | 'invert' | 'adaptive' | 'raw' | 'dark';
type OcrProfile = 'latin' | 'japanese';

interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

function makeCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  return canvas;
}

function get2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('The browser could not create an image canvas.');
  return ctx;
}

function drawCrop(
  card: HTMLCanvasElement,
  region: Box,
  outWidth: number,
  mode: CropMode,
  padPercent = 0.12
): HTMLCanvasElement {
  const sx = Math.max(0, Math.round(card.width * region.x0));
  const sy = Math.max(0, Math.round(card.height * region.y0));
  const sw = Math.max(1, Math.round(card.width * (region.x1 - region.x0)));
  const sh = Math.max(1, Math.round(card.height * (region.y1 - region.y0)));
  const outW = Math.max(64, Math.round(outWidth));
  const outH = Math.max(32, Math.min(620, Math.round((outW * sh) / sw)));
  const crop = makeCanvas(outW, outH);
  const ctx = get2d(crop);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(card, sx, sy, sw, sh, 0, 0, outW, outH);
  if (mode === 'raw') return padCanvas(crop, outH, padPercent);

  const image = ctx.getImageData(0, 0, outW, outH);
  const data = image.data;
  const n = outW * outH;
  const gray = new Float32Array(n);
  let min = 255;
  let max = 0;
  for (let i = 0, j = 0; i < data.length; i += 4, j++) {
    const luma = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    gray[j] = luma;
    if (luma < min) min = luma;
    if (luma > max) max = luma;
  }
  const range = Math.max(20, max - min);
  const norm = new Float32Array(n);
  for (let i = 0; i < n; i++) norm[i] = Math.max(0, Math.min(255, ((gray[i] - min) / range) * 255));

  if (mode === 'dark') {
    // Binarise around a dark threshold. This keeps dark digits on strong
    // colour or foil backgrounds, where a percentile stretch loses them.
    let sum = 0;
    for (let i = 0; i < n; i++) sum += gray[i];
    const threshold = (sum / n) * 0.68;
    for (let i = 0, p = 0; i < n; i++, p += 4) {
      const value = gray[i] < threshold ? 0 : 255;
      data[p] = data[p + 1] = data[p + 2] = value;
      data[p + 3] = 255;
    }
  } else if (mode === 'gray' || mode === 'invert') {
    for (let i = 0, p = 0; i < n; i++, p += 4) {
      const value = mode === 'invert' ? 255 - norm[i] : norm[i];
      data[p] = data[p + 1] = data[p + 2] = Math.round(value);
      data[p + 3] = 255;
    }
  } else {
    // Local-mean threshold with automatic polarity. It preserves thin strokes
    // of small printed digits better than one global threshold.
    const radius = Math.max(4, Math.round(outH * 0.07));
    const integral = new Float64Array((outW + 1) * (outH + 1));
    for (let y = 0; y < outH; y++) {
      let row = 0;
      for (let x = 0; x < outW; x++) {
        row += norm[y * outW + x];
        integral[(y + 1) * (outW + 1) + (x + 1)] =
          integral[y * (outW + 1) + (x + 1)] + row;
      }
    }
    const offset = 4.5;
    const diff = new Float32Array(n);
    let dark = 0;
    let bright = 0;
    for (let y = 0; y < outH; y++) {
      for (let x = 0; x < outW; x++) {
        const xa = Math.max(0, x - radius);
        const ya = Math.max(0, y - radius);
        const xb = Math.min(outW - 1, x + radius);
        const yb = Math.min(outH - 1, y + radius);
        const area = (xb - xa + 1) * (yb - ya + 1);
        const sum =
          integral[(yb + 1) * (outW + 1) + (xb + 1)] -
          integral[ya * (outW + 1) + (xb + 1)] -
          integral[(yb + 1) * (outW + 1) + xa] +
          integral[ya * (outW + 1) + xa];
        const d = sum / area - norm[y * outW + x];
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
  return padCanvas(crop, outH, padPercent);
}

function padCanvas(crop: HTMLCanvasElement, outH: number, padPercent: number): HTMLCanvasElement {
  if (padPercent <= 0) return crop;
  const pad = Math.max(10, Math.round(outH * padPercent));
  const padded = makeCanvas(crop.width + pad * 2, crop.height + pad * 2);
  const ctx = get2d(padded);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, padded.width, padded.height);
  ctx.drawImage(crop, pad, pad);
  return padded;
}

const NON_NAME_LINE =
  /^(?:basic|stage\s*\d|evolves?\b|put\b|weakness|resistance|retreat|damage|energy|trainer|supporter|item|stadium|tool|pok[eé]mon\b.*\b(?:length|weight|power|attack|rule)\b|when\b|flip\b|discard\b|search\b|shuffle\b|as often\b)/i;

function letterCount(value: string): number {
  return (value.match(/\p{L}/gu) ?? []).length;
}

function isPlausibleNameLine(rawLine: string): boolean {
  const raw = rawLine.replace(/\s+/g, ' ').trim();
  if (!raw || raw.length < 3) return false;
  if (!/\p{L}{3,}/u.test(raw)) return false;
  if (NON_NAME_LINE.test(raw)) return false;
  const cleaned = cleanTitleLine(raw);
  if (!cleaned) return false;
  const words = cleaned.split(/\s+/).filter(Boolean);
  if (words.length === 0) return false;
  const longest = Math.max(...words.map((word) => letterCount(word)));
  const totalLetters = letterCount(cleaned);
  const isJapanese = /[\u3040-\u30ff\u3400-\u9fff]/u.test(cleaned);
  if (isJapanese) {
    // Require at least two real kana/kanji characters (not only long-vowel
    // marks). A Tesseract line such as "ーーン" is noise, not a title.
    const core = cleaned.replace(/[ー\s]/gu, '');
    if (core.length < 2 || new Set(core).size < 2) return false;
    // Mixed-script OCR noise often produces long runs of vowel marks and small
    // kana (for example "ーマーケッッヽートニーニーーー..."). Real titles have
    // at most one or two of these marks in a short name.
    const marks = (cleaned.match(/[ーッャュョァィゥェォヮ]/gu) ?? []).length;
    if (cleaned.length >= 4 && marks / cleaned.length > 0.32) return false;
    if (/([\u3040-\u30ff\u3400-\u9fff])\1{2,}/u.test(cleaned)) return false;
    return longest >= 2 && words.length <= 3;
  }
  const nonSpace = cleaned.replace(/\s+/g, '').length;
  // A card title is short (usually 1-3 words). Long OCR lines with stray
  // symbols or many one-letter tokens are instructions or noise.
  if (words.length > 5) return false;
  if (words.filter((word) => letterCount(word) === 0).length > 2) return false;
  if (words.filter((word) => letterCount(word) === 1).length > 1) return false;
  // Keep real titles such as "Pikachu 50 HP" but reject symbol-heavy noise.
  if (nonSpace === 0 || totalLetters / nonSpace < 0.75) return false;
  // OCR noise often repeats one character ("neesssse").
  if (/(\p{L})\1{2,}/u.test(cleaned)) return false;
  if (words.length > 1 && totalLetters < 5) return false;
  // Two- and three-letter OCR fragments such as "AE" or "ang" are noise,
  // not Pokémon names. Only known short names (Mew, Muk) survive.
  const firstWord = words[0].toLowerCase().replace(/[^a-z]/g, '');
  if (longest < 4) return firstWord === 'mew' || firstWord === 'muk';
  return true;
}

function nameLineScore(rawLine: string, confidence: number): number {
  const cleaned = cleanTitleLine(rawLine);
  if (!cleaned) return 0;
  const longest = Math.max(
    ...cleaned.split(/\s+/).map((word) => letterCount(word)),
    0
  );
  let score = longest * 2 + Math.min(cleaned.length, 24) + confidence * 0.08;
  // Prefer lines that look like a title followed by HP or a short form suffix.
  if (/\b(?:ex|gx|v|vmax|vstar|break|star)\b/i.test(cleaned)) score += 2;
  // Penalise long instruction sentences that slipped past the keyword filter.
  if (cleaned.split(/\s+/).length > 4) score -= 15;
  return score;
}

const TITLE_VARIANTS: Array<{ label: string; region: Box; mode: CropMode; psm: 'block' | 'line'; pad?: number }> = [
  { label: 'title-gray', region: { x0: 0.025, y0: 0.02, x1: 0.975, y1: 0.125 }, mode: 'gray', psm: 'block' },
  { label: 'title-invert', region: { x0: 0.025, y0: 0.02, x1: 0.975, y1: 0.125 }, mode: 'invert', psm: 'block' },
  // Vintage cards have a small "Stage / Evolves from" line above the big
  // title. This lower band skips that line so the title is read on its own.
  { label: 'title-lower', region: { x0: 0.025, y0: 0.105, x1: 0.975, y1: 0.235 }, mode: 'gray', psm: 'block' },
  { label: 'title-lower-invert', region: { x0: 0.025, y0: 0.105, x1: 0.975, y1: 0.235 }, mode: 'invert', psm: 'block' },
];

/**
 * Return cleaned title candidates from a raw OCR line. Japanese OCR sometimes
 * reads a Latin card title on an English card (or a mixed line). Extracting the
 * ASCII part recovers that title instead of discarding the whole line.
 */
export function normalizeJapaneseTitle(rawLine: string): string {
  // OCR inserts spaces between Japanese glyphs and can return half-width
  // katakana. Normalise width and join glyph gaps so catalogue name lookup
  // sees the printed name as one word.
  return rawLine
    .normalize('NFKC')
    .replace(/([\u3040-\u30ff\u3400-\u9fff])[ \t]+(?=[\u3040-\u30ff\u3400-\u9fff])/gu, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function titleCandidatesFromRaw(rawLine: string): string[] {
  const out: string[] = [];
  const japaneseRaw = normalizeJapaneseTitle(rawLine);
  if (/[\u3040-\u30ff\u3400-\u9fff]/u.test(japaneseRaw)) {
    const cleanedJapanese = cleanTitleLine(japaneseRaw);
    if (cleanedJapanese && isPlausibleNameLine(cleanedJapanese)) out.push(cleanedJapanese);
    // A Tesseract line can put a small stamp/noise glyph in front of the
    // kana title ("g浩わるいリザー"). Try the kana run as a second candidate;
    // catalogue validation rejects it when no real card name fits.
    const kanaRun = cleanedJapanese.match(/[\u3040-\u30ffー]{3,}.*$/u)?.[0]?.trim();
    if (kanaRun && kanaRun !== cleanedJapanese && isPlausibleNameLine(kanaRun) && !out.includes(kanaRun)) {
      out.push(kanaRun);
    }
  }
  const ascii = rawLine.replace(/[^\x20-\x7E]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (/[A-Za-z]{3,}/.test(ascii)) {
    const cleanedAscii = cleanTitleLine(ascii);
    if (cleanedAscii && isPlausibleNameLine(cleanedAscii)) out.push(cleanedAscii);
    // Tesseract often reads a leading capital B as the digit 3
    // ("3lastoise" -> "Blastoise"). Repair that common glyph confusion and
    // let catalogue validation decide; the repair never invents a card.
    const repaired = cleanedAscii.replace(/\b3(?=[A-Za-z]{4,})/g, 'B');
    if (repaired !== cleanedAscii) {
      const cleanedRepaired = cleanTitleLine(repaired);
      if (cleanedRepaired && isPlausibleNameLine(cleanedRepaired) && !out.includes(cleanedRepaired)) {
        out.push(cleanedRepaired);
      }
    }
  }
  const addGxRepair = (text: string) => {
    if (!/G\s*$/.test(text)) return;
    // PaddleOCR can drop the final X of a GX suffix: "CharizardG" or
    // "Charizard G". Add the full GX form as an extra query; catalogue
    // validation rejects it when no such card exists, so this never invents a
    // name that the catalogue does not contain.
    const repaired = cleanTitleLine(text.replace(/G\s*$/, ' GX'));
    if (repaired !== text && isPlausibleNameLine(repaired) && !out.includes(repaired)) {
      out.push(repaired);
    }
  };
  for (const base of [...out]) addGxRepair(base);
  const cleanedRaw = cleanTitleLine(rawLine);
  if (cleanedRaw && isPlausibleNameLine(cleanedRaw) && !out.includes(cleanedRaw)) out.push(cleanedRaw);
  addGxRepair(cleanedRaw);
  return out;
}

/** Dedicated name stage. It reads only the title area and validates line shapes. */
export async function readCardName(
  card: HTMLCanvasElement,
  profile: OcrProfile = 'latin'
): Promise<NameReading> {
  const japaneseProfile = profile === 'japanese';
  // Stage the title variants: the upper title bands are enough for most
  // cards. The lower bands exist to skip a vintage "Stage / Evolves from"
  // line, and Japanese tight bands exist for Japanese titles. They still run
  // when the first stage found no valid title (or only a very weak read), so
  // accuracy is kept while clear cards and mobile workers do less work.
  const primaryVariants: typeof TITLE_VARIANTS = japaneseProfile
    ? [
        { label: 'title-jp-tight-gray', region: { x0: 0.18, y0: 0.08, x1: 0.98, y1: 0.22 }, mode: 'gray', psm: 'block', pad: 0 },
        { label: 'title-jp-tight-invert', region: { x0: 0.18, y0: 0.08, x1: 0.98, y1: 0.22 }, mode: 'invert', psm: 'block', pad: 0 },
      ]
    : TITLE_VARIANTS.slice(0, 2);
  const fallbackVariants: typeof TITLE_VARIANTS = japaneseProfile ? TITLE_VARIANTS.slice(0, 2) : TITLE_VARIANTS.slice(2);
  const runVariants = async (variants: typeof TITLE_VARIANTS) =>
    Promise.all(
      variants.map(async (variant) => {
      const canvas = drawCrop(card, variant.region, variant.psm === 'line' ? 1500 : 1400, variant.mode, variant.pad);
      let ocr: DetailedOcrResult;
      try {
        ocr = await recognizeDetailed(canvas, {
          psm: variant.psm,
          profile,
          whitelist: null,
        });
      } catch {
        ocr = { text: '', confidence: 0, lines: [] };
      }
      const rawLines = ocr.lines.length > 0 ? ocr.lines.map((line) => line.text) : ocr.text.split(/\n+/);
      const debug: NameVariantDebug = {
        label: variant.label,
        text: ocr.text.replace(/\s+/g, ' ').trim().slice(0, 180),
        confidence: Math.round(ocr.confidence),
        queries: [],
      };
      const candidates: Array<{ text: string; score: number }> = [];
      for (const line of rawLines) {
        for (const cleaned of titleCandidatesFromRaw(line)) {
          const queries = extractNameQueries([cleaned]).filter((query) => {
            const length = letterCount(query);
            return /[\u3040-\u30ff\u3400-\u9fff]/u.test(query) ? length >= 2 : length >= 3;
          });
          if (queries.length === 0) continue;
          debug.queries.push(...queries.slice(0, 2));
          candidates.push({ text: cleaned, score: nameLineScore(cleaned, ocr.confidence) });
        }
      }
      candidates.sort((a, b) => b.score - a.score);
      return { debug, candidates };
      })
    );
  const results = await runVariants(primaryVariants);
  const primaryAccepted = results.some((result) => result.candidates.length > 0);
  const primaryConfidence = results.reduce((max, result) => Math.max(max, result.debug.confidence), 0);
  if (!primaryAccepted || primaryConfidence < 35) {
    const fallback = await runVariants(fallbackVariants);
    results.push(...fallback);
  }

  const bestByLine = new Map<string, number>();
  const debug: NameVariantDebug[] = [];
  for (const result of results) {
    debug.push(result.debug);
    for (const candidate of result.candidates) {
      const key = candidate.text.toLowerCase();
      bestByLine.set(key, Math.max(bestByLine.get(key) ?? 0, candidate.score));
    }
  }
  const tesseractLines = [...bestByLine.entries()]
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)
    .map(([line]) => line)
    .slice(0, 6);
  const tesseractQueries: string[] = [];
  for (const line of tesseractLines) {
    for (const query of extractNameQueries([line])) {
      const length = letterCount(query);
      const minimum = /[\u3040-\u30ff\u3400-\u9fff]/u.test(query) ? 2 : 3;
      if (length >= minimum && !tesseractQueries.includes(query)) tesseractQueries.push(query);
      if (tesseractQueries.length >= 10) break;
    }
    if (tesseractQueries.length >= 10) break;
  }
  const tesseractConfidence = Math.round(debug.reduce((max, item) => Math.max(max, item.confidence), 0));

  // Real photographed titles in sleeves, glare or rotation often defeat
  // Tesseract. PaddleOCR is already loaded for collector numbers, so use it as
  // a second title reader only when Tesseract's result is weak or noisy; clean
  // synthetic titles skip this extra pass.
  if (
    profile === 'latin' &&
    titleNeedsPaddleFallback({
      accepted: tesseractQueries.length > 0,
      confidence: tesseractConfidence,
      lines: tesseractLines,
    })
  ) {
    const paddle = await readPaddleTitle(card);
    if (paddle) {
      debug.push(paddle.debug);
      for (const candidate of paddle.candidates) {
        const key = candidate.text.toLowerCase();
        bestByLine.set(key, Math.max(bestByLine.get(key) ?? 0, candidate.score));
      }
    }
  }

  const lines = [...bestByLine.entries()]
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)
    .map(([line]) => line)
    .slice(0, 6);
  const queries: string[] = [];
  for (const line of lines) {
    for (const query of extractNameQueries([line])) {
      const length = letterCount(query);
      const minimum = /[\u3040-\u30ff\u3400-\u9fff]/u.test(query) ? 2 : 3;
      if (length >= minimum && !queries.includes(query)) queries.push(query);
      if (queries.length >= 10) break;
    }
    if (queries.length >= 10) break;
  }
  const accepted = queries.length > 0;
  return {
    text: lines.join('\n'),
    lines,
    queries,
    accepted,
    confidence: Math.round(debug.reduce((max, item) => Math.max(max, item.confidence), 0)),
    debug,
  };
}

interface CoarseRegion {
  label: string;
  region: Box;
  mode?: CropMode;
  outWidth?: number;
}

const BOTTOM_REGIONS: CoarseRegion[] = [
  { label: 'bottom-wide', region: { x0: 0.0, y0: 0.82, x1: 0.998, y1: 0.998 } },
  { label: 'bottom-right', region: { x0: 0.55, y0: 0.84, x1: 0.998, y1: 0.998 } },
  { label: 'bottom-left', region: { x0: 0.002, y0: 0.84, x1: 0.5, y1: 0.998 } },
  // Dark or foil cards need a local dark-threshold pass around the bottom-right
  // number band; a grayscale stretch alone can wash out the tiny digits.
  { label: 'bottom-dark', region: { x0: 0.52, y0: 0.835, x1: 0.998, y1: 0.94 }, mode: 'dark', outWidth: 1300 },
];

interface LocatedNumberRegion {
  label: string;
  region: Box;
  sourceText: string;
}

function clampBox(region: Box): Box | null {
  const x0 = Math.max(0, Math.min(1, region.x0));
  const y0 = Math.max(0, Math.min(1, region.y0));
  const x1 = Math.max(0, Math.min(1, region.x1));
  const y1 = Math.max(0, Math.min(1, region.y1));
  if (x1 - x0 < 0.01 || y1 - y0 < 0.006) return null;
  return { x0, y0, x1, y1 };
}

function fractionLike(text: string): boolean {
  const cleaned = text.replace(/\s+/g, '');
  if (!/[/%]/.test(cleaned)) return false;
  return /[0-9OoIl|]{1,4}[/%][0-9OoIl|]{1,4}/.test(cleaned);
}

/** Find small digit/slash clusters in coarse OCR lines and convert their boxes back to card coordinates. */
function extractLocatedRegions(
  result: DetailedOcrResult,
  canvasWidth: number,
  canvasHeight: number,
  region: Box,
  label: string
): LocatedNumberRegion[] {
  if (canvasWidth <= 0 || canvasHeight <= 0) return [];
  const out: LocatedNumberRegion[] = [];
  const toCard = (box: { x0: number; y0: number; x1: number; y1: number }): Box => ({
    x0: region.x0 + (box.x0 / canvasWidth) * (region.x1 - region.x0),
    y0: region.y0 + (box.y0 / canvasHeight) * (region.y1 - region.y0),
    x1: region.x0 + (box.x1 / canvasWidth) * (region.x1 - region.x0),
    y1: region.y0 + (box.y1 / canvasHeight) * (region.y1 - region.y0),
  });
  for (const line of result.lines) {
    const lineHasNumber = fractionLike(line.text) || /[/%]/.test(line.text);
    const digitWords = line.words.filter(
      (word) => /[0-9OoIl|]/.test(word.text) && (/[/%]/.test(word.text) || /^\W*[0-9OoIl|]+\W*$/.test(word.text))
    );
    if (!lineHasNumber && digitWords.length === 0) continue;
    // Prefer a word box that already contains a fraction; otherwise use the
    // line box so the number and slash stay together, then expand slightly.
    const fractionWord = line.words.find((word) => fractionLike(word.text));
    const base = fractionWord ? fractionWord.bbox : line.bbox;
    const height = Math.max(1, base.y1 - base.y0);
    const width = Math.max(1, base.x1 - base.x0);
    const marginX = Math.max(width * (fractionWord ? 0.4 : 0.08), height * 1.0);
    const marginY = Math.max(height * 0.55, 8);
    const cardBox = toCard({
      x0: Math.max(0, base.x0 - marginX),
      y0: Math.max(0, base.y0 - marginY),
      x1: Math.min(canvasWidth, base.x1 + marginX),
      y1: Math.min(canvasHeight, base.y1 + marginY),
    });
    const clamped = clampBox(cardBox);
    if (!clamped) continue;
    out.push({
      label: `${label}-line-${out.length + 1}`,
      region: clamped,
      sourceText: line.text.replace(/\s+/g, ' ').trim(),
    });
    if (out.length >= 4) break;
  }
  return out;
}

function addNumberReading(
  readings: NumberRead[],
  debug: NumberVariantDebug[],
  label: string,
  text: string,
  confidence: number,
  info?: ReadingInfo
): void {
  const clean = text.replace(/\s+/g, ' ').trim();
  let parsed = parseCollectorNumberText(clean) ?? extractCardNumber(clean);
  // Tiny vintage numbers often lose only the thin slash: "2/130" is read as
  // "2130"/"4130*", "70/111" as "70111" and "87/130" as "871130". Trailing
  // decoration such as "*" or "★" is stripped before the compact split so a
  // correct PaddleOCR read is not thrown away.
  if (!parsed || parsed.total == null) {
    parsed = parseCompactSlashlessNumber(clean, confidence) ?? parsed;
  }
  debug.push({
    label,
    text: clean.slice(0, 120),
    confidence: Math.round(confidence),
    parsed: parsed ? `${parsed.localId}${parsed.total ? `/${parsed.total}` : ''}` : null,
  });
  if (parsed) {
    // A bare pure-digit number without a set total is never accepted (it is
    // usually HP, level or flavour text) and would only conflict with a real
    // fraction from the same pass. Keep it in the debug list, not in readings.
    const uselessBare = parsed.total == null && /^\d+$/.test(parsed.localId);
    if (!uselessBare) {
      readings.push({
        label,
        text: clean,
        confidence: Math.round(confidence),
        parsed,
        side: info?.side ?? null,
        box: info?.box ?? null,
      });
    }
  }
}

/**
 * Build the plain-colour bottom information band (84% to 100% of card height)
 * at 2700 px wide. This is the input that won the OCR engine benchmark for
 * the PaddleOCR PP-OCRv6 reader: it keeps the tiny slash and set total.
 */
function makePaddleNumberBand(card: HTMLCanvasElement): HTMLCanvasElement {
  const sy = Math.round(card.height * 0.84);
  const sh = Math.max(1, card.height - sy);
  const outW = 2700;
  const outH = Math.max(32, Math.round((outW * sh) / Math.max(1, card.width)));
  const band = makeCanvas(outW, outH);
  const ctx = get2d(band);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(card, 0, sy, card.width, sh, 0, 0, outW, outH);
  return band;
}

/**
 * Wider bottom band for photos where the detected crop keeps a sleeve/hand
 * margin: the collector number can sit above 84% of the crop height (for
 * example Shiny Charizard GX SV49/SV94 in a toploader). PaddleOCR reads this
 * band at 2200 px, which keeps the small fraction sharp enough to recognise.
 */
function makePaddleWideBottomBand(card: HTMLCanvasElement): HTMLCanvasElement {
  const top = 0.75;
  const sy = Math.round(card.height * top);
  const sh = Math.max(1, card.height - sy);
  const outW = 2200;
  const outH = Math.max(32, Math.round((outW * sh) / Math.max(1, card.width)));
  const band = makeCanvas(outW, outH);
  const ctx = get2d(band);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(card, 0, sy, card.width, sh, 0, 0, outW, outH);
  return band;
}

/**
 * Tight high-resolution crop around a collector-number line found in the wide
 * bottom band. The compact mobile model often reads only part of the small
 * fraction at the full band width (for example "SV49/SV" instead of
 * "SV49/SV94"). Cropping to the line position and upscaling to 1400 px keeps
 * the same tiny model but gives the recogniser enough pixels for the tail.
 */
/** Card-relative bounds for the tight collector-number crop around one line. */
export function tightNumberCropBox(box: NormalizedBox): NormalizedBox {
  const padX = Math.max(0.04, (box.x1 - box.x0) * 0.28);
  const padY = Math.max(0.03, (box.y1 - box.y0) * 1.2);
  return {
    x0: Math.max(0, box.x0 - padX),
    x1: Math.min(1, box.x1 + padX),
    y0: Math.max(0, box.y0 - padY),
    y1: Math.min(1, box.y1 + padY),
  };
}

function makePaddleTightNumberCrop(card: HTMLCanvasElement, box: NormalizedBox): {
  canvas: HTMLCanvasElement;
  infoFor: (polygon: Array<{ x: number; y: number }>) => ReadingInfo | null;
} {
  const { x0, x1, y0, y1 } = tightNumberCropBox(box);
  const sx = Math.round(card.width * x0);
  const sy = Math.round(card.height * y0);
  const sw = Math.max(8, Math.round(card.width * (x1 - x0)));
  const sh = Math.max(8, Math.round(card.height * (y1 - y0)));
  const outW = 1400;
  const outH = Math.max(48, Math.round((outW * sh) / sw));
  const padPx = Math.round(outW * 0.08);
  const padPy = Math.round(outH * 0.08);
  const canvas = makeCanvas(outW + padPx * 2, outH + padPy * 2);
  const ctx = get2d(canvas);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(card, sx, sy, sw, sh, padPx, padPy, outW, outH);
  const infoFor = (polygon: Array<{ x: number; y: number }>): ReadingInfo | null => {
    if (polygon.length === 0) return null;
    let minX = 1;
    let minY = 1;
    let maxX = 0;
    let maxY = 0;
    let sumX = 0;
    for (const point of polygon) {
      const cx = Math.max(0, Math.min(1, x0 + ((point.x - padPx) / outW) * (x1 - x0)));
      const cy = Math.max(0, Math.min(1, y0 + ((point.y - padPy) / outH) * (y1 - y0)));
      minX = Math.min(minX, cx);
      maxX = Math.max(maxX, cx);
      minY = Math.min(minY, cy);
      maxY = Math.max(maxY, cy);
      sumX += cx;
    }
    const mapped = clampBox({ x0: minX, y0: minY, x1: maxX, y1: maxY });
    if (!mapped) return null;
    return { side: sumX / polygon.length < 0.5 ? 'left' : 'right', box: mapped };
  };
  return { canvas, infoFor };
}

/** Map a line from the wider bottom band (top 75%) back to card coordinates. */
function wideBottomBandInfo(polygon: Array<{ x: number; y: number }>, width: number, height: number): ReadingInfo | null {
  if (polygon.length === 0) return null;
  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  let sumX = 0;
  for (const point of polygon) {
    const x = point.x / width;
    const y = 0.75 + (point.y / height) * 0.25;
    const cx = Math.max(0, Math.min(1, x));
    const cy = Math.max(0, Math.min(1, y));
    minX = Math.min(minX, cx);
    maxX = Math.max(maxX, cx);
    minY = Math.min(minY, cy);
    maxY = Math.max(maxY, cy);
    sumX += cx;
  }
  const box = clampBox({ x0: minX, y0: minY, x1: maxX, y1: maxY });
  if (!box) return null;
  return { side: sumX / polygon.length < 0.5 ? 'left' : 'right', box };
}

/** PaddleOCR title strip: the top 30% of the upright crop at 1400 px wide. */
function makePaddleTitleStrip(card: HTMLCanvasElement): HTMLCanvasElement {
  const top = 0.3;
  const outW = 1400;
  const sourceH = Math.max(1, Math.round(card.height * top));
  const outH = Math.max(48, Math.round((outW * sourceH) / Math.max(1, card.width)));
  const canvas = makeCanvas(outW, outH);
  const ctx = get2d(canvas);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(card, 0, 0, card.width, sourceH, 0, 0, outW, outH);
  return canvas;
}

/** True when Tesseract's title result is weak or noisy enough to need a PaddleOCR second read. */
export function titleNeedsPaddleFallback(name: Pick<NameReading, 'accepted' | 'confidence' | 'lines'>): boolean {
  if (!name.accepted) return true;
  if (name.confidence < 75) return true;
  return name.lines.some(
    (line) => /[^A-Za-z0-9'’.&:\- ]/.test(line) || line.split(/\s+/).filter(Boolean).length > 4
  );
}

/**
 * Read the card title with PaddleOCR, which is already loaded for collector
 * numbers. It reads real photographed titles (sleeves, glare, rotation, glued
 * form suffixes) far more reliably than Tesseract; lines are filtered with the
 * same title rules and only the top title area is read.
 */
async function readPaddleTitle(card: HTMLCanvasElement): Promise<{
  debug: NameVariantDebug;
  candidates: Array<{ text: string; score: number }>;
} | null> {
  if (!isPaddleOcrConfigured() || !isPaddleOcrUsable()) return null;
  try {
    const strip = makePaddleTitleStrip(card);
    const read = await recognizeWithPaddle(strip);
    const debug: NameVariantDebug = {
      label: 'paddle-title',
      text: read.lines.map((line) => line.text).join(' | ').slice(0, 180),
      confidence: Math.round(Math.max(0, ...read.lines.map((line) => line.score * 100))),
      queries: [],
    };
    const candidates: Array<{ text: string; score: number }> = [];
    for (const line of read.lines) {
      const centerY = line.polygon.reduce((sum, point) => sum + point.y, 0) / Math.max(1, line.polygon.length);
      // Keep the top title band only; lower lines are attack text or flavour text.
      if (centerY > strip.height * 0.85) continue;
      for (const cleaned of titleCandidatesFromRaw(line.text)) {
        const queries = extractNameQueries([cleaned]).filter((query) => {
          const length = letterCount(query);
          return /[\u3040-\u30ff\u3400-\u9fff]/u.test(query) ? length >= 2 : length >= 3;
        });
        if (queries.length === 0) continue;
        debug.queries.push(...queries.slice(0, 2));
        candidates.push({ text: cleaned, score: nameLineScore(cleaned, line.score * 100) + 20 });
      }
    }
    return { debug, candidates };
  } catch {
    return null;
  }
}

/**
 * Decide whether an OCR line deserves a tight high-resolution retry. This
 * keeps only short, number-shaped lines (a fraction with a misread slash, a
 * compact slash-less digit run, or the slash-like letters W/I/U/O) so attack
 * sentences and flavour text do not trigger extra PaddleOCR calls.
 */
export function looksLikeTightNumberCandidate(text: string, fromCorner = false): boolean {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean || !/\d/.test(clean)) return false;
  const compact = clean.replace(/[^0-9A-Za-z/*%|.-]/g, '');
  if (fromCorner) {
    // Corner-band lines are single tokens. Accept a fraction-looking token with
    // a slash, percent sign or a slash-like letter.
    if (/\s/.test(clean)) return false;
    return compact.length >= 3 && compact.length <= 16 && /(?:\/|%|[WIUwiu])/.test(clean);
  }
  if (compact.length === 0 || compact.length > 14) return false;
  if (/[/%]/.test(compact)) return true;
  const trimmed = compact.replace(/[★*]+$/g, '');
  // Compact slash-less digits, for example the mobile read "41130" or "4130*".
  if (/^\d{4,6}$/.test(trimmed)) return true;
  // Slash-less compact read with digit-like/slash-like letters only ("4WI30").
  if (trimmed.length >= 4 && trimmed.length <= 8) {
    const letters = trimmed.replace(/[^A-Za-z]/g, '');
    if (letters.length > 0 && letters.length <= 2 && /^[WIUwiuOoIl]+$/.test(letters)) return true;
  }
  return false;
}

const CORNER_WIDTH = 640;
const CORNER_GAP = 36;
const CORNER_TOP = 0.85;

/**
 * Tight, contrast-stretched bottom-right corner for small vintage collector
 * numbers. It is a second fast pass before the expensive full bottom strip.
 * Returns null when the crop is too small.
 */
function makeDeepRightCorner(card: HTMLCanvasElement): {
  canvas: HTMLCanvasElement;
  infoFor: (polygon: Array<{ x: number; y: number }>) => ReadingInfo | null;
} | null {
  const left = Math.round(card.width * 0.72);
  const sy = Math.round(card.height * 0.925);
  const sw = card.width - left;
  const sh = card.height - sy;
  if (sw < 30 || sh < 12) return null;
  const W = 900;
  const H = Math.max(32, Math.round((W * sh) / sw));
  const src = makeCanvas(sw, sh);
  const sctx = get2d(src);
  sctx.drawImage(card, left, sy, sw, sh, 0, 0, sw, sh);
  const image = sctx.getImageData(0, 0, sw, sh);
  const data = image.data;
  const gray = new Float32Array(sw * sh);
  let min = 255;
  let max = 0;
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    const value = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
    gray[i] = value;
    if (value < min) min = value;
    if (value > max) max = value;
  }
  const range = Math.max(1, max - min);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    const value = Math.round(((gray[i] - min) / range) * 255);
    data[p] = value;
    data[p + 1] = value;
    data[p + 2] = value;
    data[p + 3] = 255;
  }
  sctx.putImageData(image, 0, 0);
  const canvas = makeCanvas(W, H);
  const ctx = get2d(canvas);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, W, H);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, sw, sh, 0, 0, W, H);
  const infoFor = (polygon: Array<{ x: number; y: number }>): ReadingInfo | null => {
    if (polygon.length === 0) return null;
    let minX = 1;
    let minY = 1;
    let maxX = 0;
    let maxY = 0;
    for (const point of polygon) {
      const cx = Math.max(0, Math.min(1, 0.72 + (point.x / W) * 0.28));
      const cy = Math.max(0, Math.min(1, 0.925 + (point.y / H) * 0.075));
      minX = Math.min(minX, cx);
      maxX = Math.max(maxX, cx);
      minY = Math.min(minY, cy);
      maxY = Math.max(maxY, cy);
    }
    const box = clampBox({ x0: minX, y0: minY, x1: maxX, y1: maxY });
    if (!box) return null;
    return { side: 'right', box };
  };
  return { canvas, infoFor };
}

/**
 * Fast era-agnostic number band: the bottom-left corner and the bottom-right
 * corner are placed side by side in one image. One PaddleOCR pass then reads
 * both the modern left-side layout and the classic right-side layout with far
 * fewer pixels and fewer text lines than the full 2700 px bottom strip.
 */
function makePaddleCornerBand(card: HTMLCanvasElement): {
  canvas: HTMLCanvasElement;
  infoFor: (polygon: Array<{ x: number; y: number }>) => ReadingInfo | null;
} {
  const sy = Math.round(card.height * CORNER_TOP);
  const sh = Math.max(1, card.height - sy);
  const outH = Math.max(32, Math.round((CORNER_WIDTH * sh) / Math.max(1, card.width * 0.4)));
  const canvas = makeCanvas(CORNER_WIDTH * 2 + CORNER_GAP, outH);
  const ctx = get2d(canvas);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const leftWidth = Math.round(card.width * 0.4);
  const rightX = Math.round(card.width * 0.6);
  ctx.drawImage(card, 0, sy, leftWidth, sh, 0, 0, CORNER_WIDTH, outH);
  ctx.drawImage(card, rightX, sy, card.width - rightX, sh, CORNER_WIDTH + CORNER_GAP, 0, CORNER_WIDTH, outH);

  const infoFor = (polygon: Array<{ x: number; y: number }>): ReadingInfo | null => {
    if (polygon.length === 0) return null;
    let minX = 1;
    let minY = 1;
    let maxX = 0;
    let maxY = 0;
    let sumX = 0;
    for (const point of polygon) {
      const inLeft = point.x < CORNER_WIDTH + CORNER_GAP / 2;
      const x = inLeft
        ? (point.x / CORNER_WIDTH) * 0.4
        : 0.6 + ((point.x - (CORNER_WIDTH + CORNER_GAP)) / CORNER_WIDTH) * 0.4;
      const y = CORNER_TOP + (point.y / outH) * (1 - CORNER_TOP);
      const cx = Math.max(0, Math.min(1, x));
      const cy = Math.max(0, Math.min(1, y));
      minX = Math.min(minX, cx);
      maxX = Math.max(maxX, cx);
      minY = Math.min(minY, cy);
      maxY = Math.max(maxY, cy);
      sumX += cx;
    }
    const centerX = sumX / polygon.length;
    const box = clampBox({ x0: minX, y0: minY, x1: maxX, y1: maxY });
    if (!box) return null;
    return { side: centerX < 0.5 ? 'left' : 'right', box };
  };
  return { canvas, infoFor };
}

/** Map a full bottom-band line polygon back to upright card coordinates. */
function bottomBandInfo(polygon: Array<{ x: number; y: number }>, width: number, height: number): ReadingInfo | null {
  if (polygon.length === 0) return null;
  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  let sumX = 0;
  for (const point of polygon) {
    const x = point.x / width;
    const y = 0.84 + (point.y / height) * 0.16;
    const cx = Math.max(0, Math.min(1, x));
    const cy = Math.max(0, Math.min(1, y));
    minX = Math.min(minX, cx);
    maxX = Math.max(maxX, cx);
    minY = Math.min(minY, cy);
    maxY = Math.max(maxY, cy);
    sumX += cx;
  }
  const box = clampBox({ x0: minX, y0: minY, x1: maxX, y1: maxY });
  if (!box) return null;
  return { side: sumX / polygon.length < 0.5 ? 'left' : 'right', box };
}

/**
 * Dedicated collector-number stage.
 *
 * Stage 0 reads the bottom information band with PaddleOCR.js (PP-OCRv6
 * small, on-device). It is the primary number reader because the benchmark on
 * physical photos showed it reads complete fractions far more often than
 * Tesseract.js. If it returns no accepted number, the Tesseract stages below
 * still run, so the scanner keeps working offline or on older devices.
 */
export async function readCardNumber(
  card: HTMLCanvasElement,
  options: {
    paddleCanvas?: HTMLCanvasElement;
    tightCanvas?: HTMLCanvasElement;
    /** Lazy alternative to tightCanvas: built only when a tight retry is needed. */
    getTightCanvas?: () => HTMLCanvasElement | undefined;
    allowBareNumber?: boolean;
  } = {}
): Promise<NumberReading> {
  let tightCanvasResolved: HTMLCanvasElement | undefined;
  const resolveTightCanvas = (fallback: HTMLCanvasElement): HTMLCanvasElement => {
    if (tightCanvasResolved) return tightCanvasResolved;
    tightCanvasResolved = options.getTightCanvas?.() ?? options.tightCanvas ?? fallback;
    return tightCanvasResolved;
  };
  const debug: NumberVariantDebug[] = [];
  const readings: NumberRead[] = [];
  let timingLast = performance.now();
  const markTiming = (label: string) => {
    const now = performance.now();
    debug.push({ label: `timing-${label}`, text: `${Math.round(now - timingLast)} ms`, confidence: 0, parsed: null });
    timingLast = now;
  };
  const contextParts: string[] = [];
  const contextSeen = new Set<string>();
  const addContext = (text: string) => {
    const clean = text.replace(/\s+/g, ' ').trim();
    if (clean && !contextSeen.has(clean)) {
      contextSeen.add(clean);
      contextParts.push(clean);
    }
  };
  const contextText = () => contextParts.join(' | ').slice(0, 700);
  const locateAccepted = (decision: CollectorNumberReading): ReadingInfo => {
    if (!decision.accepted || !decision.number) return { side: null, box: null };
    const targetLocal = normalizeLocalId(decision.number.localId);
    const targetTotal = decision.number.total ?? '';
    const matching = readings.filter(
      (item) =>
        item.parsed &&
        normalizeLocalId(item.parsed.localId) === targetLocal &&
        (item.parsed.total ?? '') === targetTotal
    );
    const withSide = matching.filter((item) => item.side);
    const pool = withSide.length > 0 ? withSide : matching;
    const picked = [...pool].sort((a, b) => b.confidence - a.confidence)[0];
    if (!picked) return { side: null, box: null };
    return { side: picked.side ?? null, box: picked.box ?? null };
  };

  const hasCompleteNumber = (decision: CollectorNumberReading): boolean =>
    decision.accepted && decision.number != null && decision.number.total != null;

  const acceptStrongGroup = (base: CollectorNumberReading): CollectorNumberReading | null => {
    const groups = new Map<string, { parsed: ParsedNumber; max: number; support: number }>();
    for (const reading of readings) {
      if (!reading.parsed) continue;
      const key = `${reading.parsed.localId}/${reading.parsed.total ?? ''}`;
      const current = groups.get(key);
      if (!current) groups.set(key, { parsed: reading.parsed, max: reading.confidence, support: 1 });
      else {
        current.max = Math.max(current.max, reading.confidence);
        current.support += 1;
      }
    }
    // A complete fraction (with a set total) outranks a bare number fragment.
    const ranked = [...groups.values()].sort((a, b) => {
      const totalDifference = Number(Boolean(b.parsed.total)) - Number(Boolean(a.parsed.total));
      if (totalDifference !== 0) return totalDifference;
      return b.support - a.support || b.max - a.max;
    });
    const best = ranked[0];
    const runnerUp = ranked[1];
    if (!best) return null;
    if (
      best.parsed.trimmed !== true &&
      runnerUp &&
      runnerUp.parsed.total != null &&
      runnerUp.support === best.support &&
      runnerUp.max >= 50 &&
      best.max - runnerUp.max < 12
    )
      return null;
    if (
      (best.support >= 2 && best.max >= 30) ||
      (best.max >= 68 && best.parsed.total != null) ||
      // A compact slash-less read ("2130" for 2/130) needs high OCR
      // confidence and a plausible 3-digit set total.
      (best.parsed.trimmed === true && best.max >= 55 && best.parsed.total != null)
    ) {
      return {
        accepted: true,
        number: best.parsed,
        confidence: best.max,
        readings: base.readings,
        reason: `Accepted ${best.parsed.localId}${best.parsed.total ? `/${best.parsed.total}` : ''} from ${best.support} crop(s).`,
      };
    }
    return null;
  };

  const finalize = (initial: CollectorNumberReading): NumberReading => {
    let decision = initial;
    // A bare number with no set total (for example "21" from HP, "#150" from
    // flavour text or "220" from a Pokédex line) is not a collector number on
    // a card printed as a fraction. Keep it in the raw debug text, but do not
    // present it as the read collector number. Letter-prefixed promo numbers
    // (SWSH001, GG01, TG01) still pass because they are not pure digits.
    if (
      decision.accepted &&
      decision.number &&
      decision.number.total == null &&
      /^\d+$/.test(decision.number.localId) &&
      !options.allowBareNumber
    ) {
      decision = {
        ...decision,
        accepted: false,
        number: null,
        reason: `Rejected bare number "${decision.number.localId}" without a set total.`,
      };
    }
    const parsedReadings = readings.filter((item) => item.parsed);
    const located = locateAccepted(decision);
    return {
      number: decision.accepted ? decision.number : null,
      rawText: parsedReadings
        .map((item) => item.text)
        .filter((value, index, list) => list.indexOf(value) === index)
        .join(' | ')
        .slice(0, 300),
      confidence: parsedReadings.length > 0 ? Math.max(...parsedReadings.map((item) => item.confidence)) : 0,
      accepted: decision.accepted,
      reason: decision.reason,
      debug,
      side: located.side,
      box: located.box,
      contextText: contextText(),
    };
  };

  // Stage 0: PaddleOCR (PP-OCRv6 small, on-device).
  //  0a: fast combined left+right number corners (handles every era layout).
  //  0b: full bottom band when the corners did not give a reliable number.
  // When the dedicated PaddleOCR reader completed at least one read, the old
  // fixed Tesseract layout-band and compact-corner retries are redundant after
  // the coarse Tesseract pass. They still run in full when PaddleOCR is not
  // usable (offline fallback or engine failure).
  let paddleReadCompleted = false;
  if (isPaddleOcrConfigured() && isPaddleOcrUsable()) {
    const paddleCard = options.paddleCanvas ?? card;
    const cornerLines: Array<{
      text: string;
      polygon: Array<{ x: number; y: number }>;
      info?: { side: 'left' | 'right' | null; box?: NormalizedBox | null };
    }> = [];
    try {
      const corners = makePaddleCornerBand(paddleCard);
      const paddle = await recognizeWithPaddle(corners.canvas);
      paddleReadCompleted = true;
      paddle.lines.forEach((line, index) => {
        addContext(line.text);
        const info = corners.infoFor(line.polygon) ?? undefined;
        cornerLines.push({ text: line.text, polygon: line.polygon, info });
        addNumberReading(
          readings,
          debug,
          `paddle-corner-${index + 1}`,
          line.text,
          line.score * 100,
          info
        );
      });
      if (paddle.lines.length === 0) {
        debug.push({ label: 'paddle-corner', text: '(no text)', confidence: 0, parsed: null });
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      debug.push({
        label: 'paddle-corner',
        text: `unavailable: ${detail}`.slice(0, 140),
        confidence: 0,
        parsed: null,
      });
    }
    let cornerDecision = decideCollectorNumber(readings);
    if (!cornerDecision.accepted) cornerDecision = acceptStrongGroup(cornerDecision) ?? cornerDecision;
    // A bare number without a set total is not a complete collector number.
    // Keep trying the cheaper follow-up crops instead of stopping early.
    if (hasCompleteNumber(cornerDecision)) return finalize(cornerDecision);

    // Stage 0a2: tight contrast-stretched bottom-right corner. Small vintage
    // collector numbers are often missed in the wide corner band but read
    // here in about half a second, before the expensive full bottom strip.
    try {
      const deep = makeDeepRightCorner(paddleCard);
      if (deep) {
        const paddle = await recognizeWithPaddle(deep.canvas);
        paddle.lines.forEach((line, index) => {
          addContext(line.text);
          addNumberReading(
            readings,
            debug,
            `paddle-deep-right-${index + 1}`,
            line.text,
            line.score * 100,
            deep.infoFor(line.polygon) ?? undefined
          );
        });
        if (paddle.lines.length === 0) {
          debug.push({ label: 'paddle-deep-right', text: '(no text)', confidence: 0, parsed: null });
        }
        let deepDecision = decideCollectorNumber(readings);
        if (!deepDecision.accepted) deepDecision = acceptStrongGroup(deepDecision) ?? deepDecision;
        if (hasCompleteNumber(deepDecision)) return finalize(deepDecision);
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      debug.push({
        label: 'paddle-deep-right',
        text: `unavailable: ${detail}`.slice(0, 140),
        confidence: 0,
        parsed: null,
      });
    }

    // Stage 0b: full bottom information band for margins and hard photos.
    try {
      const band = makePaddleNumberBand(paddleCard);
      const paddle = await recognizeWithPaddle(band);
      paddle.lines.forEach((line, index) => {
        addContext(line.text);
        addNumberReading(
          readings,
          debug,
          `paddle-bottom-${index + 1}`,
          line.text,
          line.score * 100,
          bottomBandInfo(line.polygon, band.width, band.height) ?? undefined
        );
      });
      if (paddle.lines.length === 0) {
        debug.push({ label: 'paddle-bottom', text: '(no text)', confidence: 0, parsed: null });
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      debug.push({
        label: 'paddle-bottom',
        text: `unavailable: ${detail}`.slice(0, 140),
        confidence: 0,
        parsed: null,
      });
    }
    let paddleDecision = decideCollectorNumber(readings);
    if (!paddleDecision.accepted) paddleDecision = acceptStrongGroup(paddleDecision) ?? paddleDecision;
    if (paddleDecision.accepted) {
      return finalize(paddleDecision);
    }

    // Stage 0c: wide bottom band (75% to 100%). A detected crop with a sleeve
    // or hand margin can put the collector number above the 84% band; for
    // example a Shiny Charizard GX in a toploader reads SV49/SV94 here.
    let wideLines: Array<{ text: string; polygon: Array<{ x: number; y: number }> }> = [];
    let wideSize = { width: 1, height: 1 };
    try {
      const wide = makePaddleWideBottomBand(paddleCard);
      wideSize = { width: wide.width, height: wide.height };
      const paddle = await recognizeWithPaddle(wide);
      wideLines = paddle.lines;
      paddle.lines.forEach((line, index) => {
        addContext(line.text);
        addNumberReading(
          readings,
          debug,
          `paddle-wide-${index + 1}`,
          line.text,
          line.score * 100,
          wideBottomBandInfo(line.polygon, wide.width, wide.height) ?? undefined
        );
      });
      if (paddle.lines.length === 0) {
        debug.push({ label: 'paddle-wide', text: '(no text)', confidence: 0, parsed: null });
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      debug.push({
        label: 'paddle-wide',
        text: `unavailable: ${detail}`.slice(0, 140),
        confidence: 0,
        parsed: null,
      });
    }
    let wideDecision = decideCollectorNumber(readings);
    if (!wideDecision.accepted) wideDecision = acceptStrongGroup(wideDecision) ?? wideDecision;
    if (wideDecision.accepted) {
      return finalize(wideDecision);
    }

    // Stage 0d: tight crop around a number-like line from the wide band or
    // number corners. This uses the same model (the compact one on phones)
    // and fixes reads where a band loses digits or reads "/" as "W"/"U".
    const tightCandidates: Array<{ text: string; box?: NormalizedBox }> = [];
    for (const line of wideLines) {
      if (!looksLikeTightNumberCandidate(line.text, false)) continue;
      tightCandidates.push({
        text: line.text,
        box: wideBottomBandInfo(line.polygon, wideSize.width, wideSize.height)?.box ?? undefined,
      });
    }
    for (const line of cornerLines) {
      if (!looksLikeTightNumberCandidate(line.text, true)) continue;
      tightCandidates.push({ text: line.text, box: line.info?.box ?? undefined });
    }
    let tightAttempts = 0;
    const triedTightBoxes = new Set<string>();
    for (const candidate of tightCandidates) {
      if (tightAttempts >= 3) break;
      const info = candidate;
      if (!info.box) continue;
      // The same line can be reported by more than one stage. Do not read the
      // same tight box twice.
      const boxKey = [info.box.x0, info.box.y0, info.box.x1, info.box.y1].map((v) => v.toFixed(3)).join(',');
      if (triedTightBoxes.has(boxKey)) continue;
      triedTightBoxes.add(boxKey);
      tightAttempts += 1;
      debug.push({
        label: `paddle-tight-${tightAttempts}-box`,
        text: `${info.box.x0.toFixed(3)},${info.box.y0.toFixed(3)}-${info.box.x1.toFixed(3)},${info.box.y1.toFixed(3)}`,
        confidence: 0,
        parsed: null,
      });
      try {
        const tight = makePaddleTightNumberCrop(resolveTightCanvas(paddleCard), info.box);
        const paddle = await recognizeWithPaddle(tight.canvas);
        paddle.lines.forEach((tightLine, index) => {
          addContext(tightLine.text);
          addNumberReading(
            readings,
            debug,
            `paddle-tight-${tightAttempts}-${index + 1}`,
            tightLine.text,
            tightLine.score * 100,
            tight.infoFor(tightLine.polygon) ?? undefined
          );
        });
        if (paddle.lines.length === 0) {
          debug.push({ label: `paddle-tight-${tightAttempts}`, text: '(no text)', confidence: 0, parsed: null });
        }
        let tightDecision = decideCollectorNumber(readings);
        if (!tightDecision.accepted) tightDecision = acceptStrongGroup(tightDecision) ?? tightDecision;
        if (tightDecision.accepted) return finalize(tightDecision);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        debug.push({
          label: `paddle-tight-${tightAttempts}`,
          text: `unavailable: ${detail}`.slice(0, 140),
          confidence: 0,
          parsed: null,
        });
      }
    }
  } else if (isPaddleOcrConfigured() && getPaddleOcrStatus().state === 'error') {
    const status = getPaddleOcrStatus();
    debug.push({
      label: 'paddle-stage-0',
      text: `unavailable until manual retry: ${status.error ?? 'engine failed'}`.slice(0, 180),
      confidence: 0,
      parsed: null,
    });
  }

  markTiming('paddle-stages');

  // Stage 1: coarse bottom-information localization.
  const coarse = await Promise.all(
    BOTTOM_REGIONS.map(async (item) => {
      const canvas = drawCrop(card, item.region, item.outWidth ?? 1600, item.mode ?? 'gray', 0.06);
      let ocr: DetailedOcrResult;
      try {
        ocr = await recognizeDetailed(canvas, { psm: 'block', whitelist: null });
      } catch {
        ocr = { text: '', confidence: 0, lines: [] };
      }
      return { item, canvas, ocr };
    })
  );

  const located: LocatedNumberRegion[] = [];
  const sideOfBox = (box: Box): NumberSide => (box.x0 + box.x1) / 2 < 0.5 ? 'left' : 'right';
  for (const { item, canvas, ocr } of coarse) {
    addContext(ocr.text);
    const coarseBox = clampBox(item.region);
    addNumberReading(readings, debug, `${item.label}-coarse`, ocr.text, ocr.confidence, {
      side: sideOfBox(item.region),
      box: coarseBox,
    });
    located.push(...extractLocatedRegions(ocr, canvas.width, canvas.height, item.region, item.label));
    // A coarse line can have no box from the worker; locate from the text.
    const direct = parseCollectorNumberText(ocr.text);
    if (direct && !ocr.lines.some((line) => fractionLike(line.text))) {
      const box = clampBox(item.region);
      if (box) located.push({ label: `${item.label}-direct`, region: box, sourceText: ocr.text });
    }
  }

  // Deduplicate located regions by rounded coordinates and try tight rereads.
  const seenRegions = new Set<string>();
  const uniqueLocated = located
    .filter((item) => {
      const key = [item.region.x0, item.region.y0, item.region.x1, item.region.y1]
        .map((value) => value.toFixed(3))
        .join(',');
      if (seenRegions.has(key)) return false;
      seenRegions.add(key);
      return true;
    })
    .slice(0, 3);

  await Promise.all(
    uniqueLocated.flatMap((item) => {
      const modes: CropMode[] = ['adaptive', 'gray'];
      return modes.map(async (mode) => {
        const canvas = drawCrop(card, item.region, 1400, mode, 0.14);
        try {
          const ocr = await recognizeDetailed(canvas, {
            psm: 'line',
            whitelist: '0123456789/ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-',
          });
          addContext(ocr.text);
          addNumberReading(readings, debug, `${item.label}-${mode}`, ocr.text, ocr.confidence, {
            side: sideOfBox(item.region),
            box: item.region,
          });
        } catch {
          // The next candidate or stage can still read the number.
        }
      });
    })
  );

  let decision = decideCollectorNumber(readings);
  // A single high-confidence complete fraction is useful on clear cards; a
  // low-confidence single read stays uncertain. Two agreeing crops are stronger.
  if (!decision.accepted) decision = acceptStrongGroup(decision) ?? decision;
  markTiming('coarse-stage');

  // Stage 2: predefined layout-band candidates only when stage 1 did not settle
  // and the dedicated PaddleOCR reads did not complete.
  if (!decision.accepted && !paddleReadCompleted) {
    const crops = collectorNumberCrops(card);
    await Promise.all(
      crops.map(async (crop) => {
        try {
          const ocr = await recognizeDetailed(crop.canvas, {
            psm: crop.mode === 'region' ? 'block' : 'line',
            whitelist: crop.mode === 'region' ? null : '0123456789/ABCDEFGHIJKLMNOPQRSTUVWXYZ-',
          });
          addContext(ocr.text);
          addNumberReading(readings, debug, crop.label, ocr.text, ocr.confidence, {
            side: crop.label.startsWith('left') ? 'left' : crop.label.startsWith('right') ? 'right' : null,
            box: null,
          });
        } catch {
          // Ignore one bad crop; other crops still count.
        }
      })
    );
    decision = decideCollectorNumber(readings);
    if (!decision.accepted) decision = acceptStrongGroup(decision) ?? decision;
  }
  markTiming('layout-band-stage');

  // Last compact-corner pass: a tight vintage bottom-right crop read in raw
  // colour and inverted, so a very small number keeps its original strokes.
  if (!decision.accepted && !paddleReadCompleted) {
    const compactRegion: Box = { x0: 0.87, y0: 0.955, x1: 0.997, y1: 0.999 };
    await Promise.all(
      (['raw', 'invert'] as CropMode[]).map(async (mode) => {
        const canvas = drawCrop(card, compactRegion, 1400, mode, 0.14);
        try {
          const ocr = await recognizeDetailed(canvas, {
            psm: 'line',
            whitelist: '0123456789/ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-',
          });
          addContext(ocr.text);
          addNumberReading(readings, debug, `compact-corner-${mode}`, ocr.text, ocr.confidence, {
            side: 'right',
            box: compactRegion,
          });
        } catch {
          // Ignore and keep the uncertain result.
        }
      })
    );
    decision = decideCollectorNumber(readings);
    if (!decision.accepted) decision = acceptStrongGroup(decision) ?? decision;
  }

  markTiming('compact-corner-stage');
  return finalize(decision);
}

/** Run both reading stages and return a scanner-compatible OCR reading. */
export async function readCardText(
  card: HTMLCanvasElement,
  options: {
    nameCanvas?: HTMLCanvasElement;
    /** Lazy alternative to nameCanvas: built only when the title fallback is needed. */
    getNameCanvas?: () => HTMLCanvasElement | undefined;
    numberCanvas?: HTMLCanvasElement;
    tightCanvas?: HTMLCanvasElement;
    /** Lazy alternative to tightCanvas: built only when a tight retry is needed. */
    getTightCanvas?: () => HTMLCanvasElement | undefined;
    profile?: OcrProfile;
    /** Reuse a collector-number reading already computed for the same card crop. */
    numberReading?: NumberReading;
  } = {}
): Promise<CardTextReading> {
  const profile = options.profile ?? 'latin';
  const numberStart = performance.now();
  // The title reader (Tesseract.js) and the collector-number reader (PaddleOCR
  // or Tesseract fallback) are independent, so they run at the same time.
  const numberPromise = options.numberReading
    ? Promise.resolve({ value: options.numberReading, ms: 0 })
    : readCardNumber(card, {
        paddleCanvas: options.numberCanvas,
        tightCanvas: options.tightCanvas,
        getTightCanvas: options.getTightCanvas,
        allowBareNumber: profile === 'japanese',
      }).then((value) => ({ value, ms: performance.now() - numberStart }));
  const nameStart = performance.now();
  let name = await readCardName(card, profile);
  const log: string[] = [];
  // A detected box can cut off the top of a tilted card or case. If no valid
  // name was found, try the slightly expanded card crop as a second frame.
  const expandedNameCanvas = !name.accepted ? options.getNameCanvas?.() ?? options.nameCanvas : undefined;
  if (!name.accepted && expandedNameCanvas && expandedNameCanvas !== card) {
    const expanded = await readCardName(expandedNameCanvas, profile);
    log.push(
      `Expanded title fallback: ${expanded.accepted ? `read ${expanded.lines.slice(0, 2).join(' / ')}` : 'no valid title line'}.`
    );
    if (expanded.accepted) {
      name = expanded;
      log.push(...expanded.debug.map((item) => `name expanded-${item.label}: "${item.text}" [${item.confidence}%]`));
    }
  }
  const nameMs = performance.now() - nameStart;
  const numberResult = await numberPromise;
  const number = numberResult.value;
  log.push(
    options.numberReading
      ? `Stage timing: title ${Math.round(nameMs)} ms, number reused from the first reading pass.`
      : `Stage timing: title ${Math.round(nameMs)} ms, number ${Math.round(numberResult.ms)} ms (run in parallel).`
  );
  log.push(...name.debug.map((item) => `name ${item.label}: "${item.text}" [${item.confidence}%]`));
  log.push(...number.debug.filter((item) => item.text).map((item) => `number ${item.label}: "${item.text}" [${item.confidence}%]`));

  const topText = name.accepted ? name.text : '';
  const bottomText = number.accepted && number.number
    ? `${number.number.localId}${number.number.total ? `/${number.number.total}` : ''}`
    : '';
  return {
    name,
    number,
    topText,
    bottomText,
    bottomContext: number.contextText || number.rawText,
    numberSide: number.side,
    numberBox: number.box,
    ...(number.accepted && number.number ? { numberOverride: number.number } : {}),
    zoneDebug: [
      `name:${name.queries.slice(0, 4).join('|') || 'none'}`,
      `number:${number.accepted && number.number ? `${number.number.localId}${number.number.total ? `/${number.number.total}` : ''}` : 'uncertain'}`,
      `numRaw:${number.rawText.slice(0, 180) || 'none'}`,
    ].join(' || '),
    confidence: Math.round((name.confidence + number.confidence) / 2),
    log,
  };
}
