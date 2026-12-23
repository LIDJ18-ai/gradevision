import type { LanguageCode } from '@/types';
import { catalogueAssetUrl } from '@/lib/tcgdex';
import type { TcgdexLanguage } from '@/types';

/**
 * Independent visual recognition engine.
 *
 * It compares a detected card crop with reference card images and with a
 * compact pre-computed visual index of the whole catalogue. OCR is not needed
 * for retrieval: the index is searched by perceptual hashes and colour layout.
 * A second pass downloads the strongest reference images and compares the
 * artwork region and the full-card layout in detail.
 *
 * Crops are tested over a small grid of regions (different insets, asymmetric
 * trims and all four orientations). This tolerates case margins, slightly
 * wrong detection boxes, rotation and perspective without changing the card.
 */

export interface VisualSignature {
  /** 64-bit difference hash of the whole card (16 hex characters). */
  fullHash: string;
  /** 64-bit difference hash of the illustration window. */
  artHash: string;
  /** 3x3 RGB colour grid of the whole card (27 hex nibbles). */
  fullColor: string;
  /** 3x3 RGB colour grid of the illustration window. */
  artColor: string;
}

export interface VisualComparison {
  visualScore: number;
  layoutScore: number;
  artworkScore: number;
  hashScore: number;
  colorScore: number;
  /**
   * Similarity of the printed collector-number / set-symbol band at the bottom
   * of the card. This is a separate exact-printing signal: it should not change
   * the artwork score, and reprints with the same artwork differ mainly here.
   */
  printingScore: number;
  /** Separate bottom-corner similarity used as supporting set-symbol evidence. */
  setSymbolScore: number;
  /** Rotation (degrees) applied to the crop that gave this score: 0, 90, 180 or 270. */
  orientation: number;
}

export interface VisualIndexEntry {
  language: LanguageCode;
  tcgdexLanguage: TcgdexLanguage;
  id: string;
  imageBase: string | null;
  score: number;
}

interface GridFeatures {
  rgb: number[];
  gradient: number[];
  artRgb: number[];
  artGradient: number[];
}

interface BandFeatures {
  values: number[];
  left?: number[];
  right?: number[];
}

interface ReferenceVisual {
  signature: VisualSignature;
  features: GridFeatures;
  band: BandFeatures;
  mark: BandFeatures;
}

interface CropVariant {
  orientation: number;
  x: number;
  y: number;
  w: number;
  h: number;
  signature: VisualSignature;
  fullHash: [number, number];
  artHash: [number, number];
  fullColor: Uint8Array;
  artColor: Uint8Array;
  features?: GridFeatures;
  band?: BandFeatures;
  mark?: BandFeatures;
}

interface Roi {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

interface VariantContext {
  variants: CropVariant[];
  retrieval: CropVariant[];
  sources: Map<number, HTMLCanvasElement>;
}

const ART_X0 = 0.11;
const ART_Y0 = 0.145;
const ART_X1 = 0.89;
const ART_Y1 = 0.585;

function createCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  return canvas;
}

function context2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas 2D is not available.');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  return ctx;
}

function regionHash(source: CanvasImageSource, sx: number, sy: number, sw: number, sh: number): string {
  const canvas = createCanvas(9, 8);
  const ctx = context2d(canvas);
  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, 9, 8);
  const data = ctx.getImageData(0, 0, 9, 8).data;
  const gray: number[] = [];
  for (let i = 0; i < data.length; i += 4) {
    gray.push(0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]);
  }
  let hex = '';
  for (let y = 0; y < 8; y++) {
    let byte = 0;
    for (let x = 0; x < 8; x++) {
      byte = (byte << 1) | (gray[y * 9 + x] > gray[y * 9 + x + 1] ? 1 : 0);
    }
    hex += byte.toString(16).padStart(2, '0');
  }
  return hex;
}

function regionColorGrid(source: CanvasImageSource, sx: number, sy: number, sw: number, sh: number): string {
  const canvas = createCanvas(3, 3);
  const ctx = context2d(canvas);
  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, 3, 3);
  const data = ctx.getImageData(0, 0, 3, 3).data;
  let hex = '';
  for (let i = 0; i < data.length; i += 4) {
    hex += (data[i] >> 4).toString(16);
    hex += (data[i + 1] >> 4).toString(16);
    hex += (data[i + 2] >> 4).toString(16);
  }
  return hex;
}

/** Descriptor of one card image, normalised to the card face. */
export function computeVisualSignature(canvas: HTMLCanvasElement): VisualSignature {
  return signatureForRegion(canvas, 0, 0, canvas.width, canvas.height);
}

function signatureForRegion(
  source: CanvasImageSource,
  x: number,
  y: number,
  width: number,
  height: number
): VisualSignature {
  const ax = x + width * ART_X0;
  const ay = y + height * ART_Y0;
  const aw = Math.max(1, width * (ART_X1 - ART_X0));
  const ah = Math.max(1, height * (ART_Y1 - ART_Y0));
  return {
    fullHash: regionHash(source, x, y, width, height),
    artHash: regionHash(source, ax, ay, aw, ah),
    fullColor: regionColorGrid(source, x, y, width, height),
    artColor: regionColorGrid(source, ax, ay, aw, ah),
  };
}

function gridFromRegion(
  source: CanvasImageSource,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  cols: number,
  rows: number
): { rgb: number[]; gradient: number[] } {
  const canvas = createCanvas(cols, rows);
  const ctx = context2d(canvas);
  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, cols, rows);
  const data = ctx.getImageData(0, 0, cols, rows).data;
  const rgb: number[] = [];
  const lum: number[] = [];
  for (let i = 0; i < data.length; i += 4) {
    rgb.push(data[i] / 255, data[i + 1] / 255, data[i + 2] / 255);
    lum.push((0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255);
  }
  const gradient: number[] = [];
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const i = y * cols + x;
      const right = x < cols - 1 ? lum[i + 1] : lum[i];
      const left = x > 0 ? lum[i - 1] : lum[i];
      const down = y < rows - 1 ? lum[i + cols] : lum[i];
      const up = y > 0 ? lum[i - cols] : lum[i];
      gradient.push(Math.hypot(right - left, down - up));
    }
  }
  return { rgb, gradient };
}

function regionFeatures(source: CanvasImageSource, x: number, y: number, w: number, h: number): GridFeatures {
  const full = gridFromRegion(source, x, y, w, h, 16, 22);
  const art = gridFromRegion(
    source,
    x + w * ART_X0,
    y + h * ART_Y0,
    Math.max(1, w * (ART_X1 - ART_X0)),
    Math.max(1, h * (ART_Y1 - ART_Y0)),
    12,
    12
  );
  return { rgb: full.rgb, gradient: full.gradient, artRgb: art.rgb, artGradient: art.gradient };
}

function bandFeatures(source: CanvasImageSource, x: number, y: number, w: number, h: number): { band: BandFeatures; mark: BandFeatures } {
  const read = (rx: number, ry: number, rw: number, rh: number, outW: number, outH: number): BandFeatures => {
    const canvas = createCanvas(outW, outH);
    const ctx = context2d(canvas);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(source, x + w * rx, y + h * ry, Math.max(1, w * rw), Math.max(1, h * rh), 0, 0, outW, outH);
    const data = ctx.getImageData(0, 0, outW, outH).data;
    const raw = new Array<number>(outW * outH * 3);
    for (let i = 0, p = 0; i < outW * outH; i++, p += 4) {
      raw[i * 3] = data[p];
      raw[i * 3 + 1] = data[p + 1];
      raw[i * 3 + 2] = data[p + 2];
    }
    // Remove slow brightness/colour shifts and add edge contrast so a small
    // printed number or symbol carries more weight than a flat border.
    const gray = new Array<number>(outW * outH);
    for (let i = 0; i < outW * outH; i++) {
      gray[i] = (raw[i * 3] * 0.299 + raw[i * 3 + 1] * 0.587 + raw[i * 3 + 2] * 0.114) / 255;
    }
    const values: number[] = [];
    for (let iy = 0; iy < outH; iy++) {
      for (let ix = 0; ix < outW; ix++) {
        const i = iy * outW + ix;
        const gx = ix > 0 && ix < outW - 1 ? gray[i + 1] - gray[i - 1] : 0;
        const gy = iy > 0 && iy < outH - 1 ? gray[i + outW] - gray[i - outW] : 0;
        values.push(raw[i * 3] / 255, raw[i * 3 + 1] / 255, raw[i * 3 + 2] / 255, Math.abs(gx) + Math.abs(gy));
      }
    }
    return { values };
  };
  const band = read(0.005, 0.925, 0.99, 0.072, 128, 14);
  const mark = read(0.74, 0.932, 0.255, 0.066, 80, 20);
  return {
    // Bottom strip: collector number, set symbol, rarity mark and footer layout.
    band: {
      ...band,
      // Bottom corners where set symbols appear on vintage and modern cards.
      left: read(0.005, 0.885, 0.26, 0.11, 56, 24).values,
      right: read(0.74, 0.885, 0.255, 0.11, 56, 24).values,
    },
    mark,
  };
}

function pearson(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let meanA = 0;
  let meanB = 0;
  for (let i = 0; i < a.length; i++) {
    meanA += a[i];
    meanB += b[i];
  }
  meanA /= a.length;
  meanB /= b.length;
  let cov = 0;
  let varA = 0;
  let varB = 0;
  for (let i = 0; i < a.length; i++) {
    const da = a[i] - meanA;
    const db = b[i] - meanB;
    cov += da * db;
    varA += da * da;
    varB += db * db;
  }
  if (varA === 0 || varB === 0) return 0;
  return cov / Math.sqrt(varA * varB);
}

/**
 * Per-channel Pearson correlation over a col/row grid. Each RGB channel is
 * normalised on its own, so a dark photo, blue display light or warm lamp that
 * shifts all channels by a constant/gain does not destroy the structure match.
 * Raw pooled-colour correlation is still kept as a smaller tie-breaker.
 */
function channelPearson(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0 || a.length % 3 !== 0) return 0;
  let total = 0;
  let count = 0;
  for (let channel = 0; channel < 3; channel++) {
    let meanA = 0;
    let meanB = 0;
    let n = 0;
    for (let i = channel; i < a.length; i += 3) {
      meanA += a[i];
      meanB += b[i];
      n++;
    }
    if (n === 0) continue;
    meanA /= n;
    meanB /= n;
    let cov = 0;
    let varA = 0;
    let varB = 0;
    for (let i = channel; i < a.length; i += 3) {
      const da = a[i] - meanA;
      const db = b[i] - meanB;
      cov += da * db;
      varA += da * da;
      varB += db * db;
    }
    if (varA > 0 && varB > 0) {
      total += cov / Math.sqrt(varA * varB);
      count++;
    }
  }
  return count > 0 ? total / count : 0;
}

function bandSimilarity(a: BandFeatures, b: BandFeatures): number {
  if (a.values.length !== b.values.length || a.values.length === 0) return 0;
  let meanA = 0;
  let meanB = 0;
  for (let i = 0; i < a.values.length; i++) {
    meanA += a.values[i];
    meanB += b.values[i];
  }
  meanA /= a.values.length;
  meanB /= b.values.length;
  let cov = 0;
  let va = 0;
  let vb = 0;
  let diff = 0;
  for (let i = 0; i < a.values.length; i++) {
    const da = a.values[i] - meanA;
    const db = b.values[i] - meanB;
    cov += da * db;
    va += da * da;
    vb += db * db;
    diff += Math.abs(a.values[i] - b.values[i]);
  }
  // Gradient channels dominate the variance; scale the mean absolute error
  // into a similarity so flat, matching borders do not get a free perfect score.
  const ncc = va > 0 && vb > 0 ? cov / Math.sqrt(va * vb) : 0;
  const mae = 1 - Math.min(1, diff / (a.values.length * 0.55));
  return clamp01(0.65 * clamp01(ncc) + 0.35 * mae);
}

function cornerSimilarity(a: number[] | undefined, b: number[] | undefined): number {
  if (!a || !b || a.length !== b.length || a.length === 0) return 0;
  let meanA = 0;
  let meanB = 0;
  for (let i = 0; i < a.length; i++) {
    meanA += a[i];
    meanB += b[i];
  }
  meanA /= a.length;
  meanB /= b.length;
  let cov = 0;
  let va = 0;
  let vb = 0;
  for (let i = 0; i < a.length; i++) {
    const da = a[i] - meanA;
    const db = b[i] - meanB;
    cov += da * db;
    va += da * da;
    vb += db * db;
  }
  return va > 0 && vb > 0 ? clamp01(cov / Math.sqrt(va * vb)) : 0;
}

const POPCOUNT = (() => {
  const table = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    let value = i;
    let count = 0;
    while (value) {
      value &= value - 1;
      count++;
    }
    table[i] = count;
  }
  return table;
})();

function parseHash(hex: string): [number, number] {
  return [parseInt(hex.slice(0, 8), 16) >>> 0, parseInt(hex.slice(8, 16), 16) >>> 0];
}

function hashPairSimilarity(a: [number, number], b: [number, number]): number {
  let x0 = (a[0] ^ b[0]) >>> 0;
  let x1 = (a[1] ^ b[1]) >>> 0;
  let distance = 0;
  for (let i = 0; i < 4; i++) {
    distance += POPCOUNT[x0 & 0xff] + POPCOUNT[x1 & 0xff];
    x0 >>>= 8;
    x1 >>>= 8;
  }
  return 1 - distance / 64;
}

function colorHexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length);
  for (let i = 0; i < hex.length; i++) out[i] = parseInt(hex[i], 16) || 0;
  return out;
}

function colorBytesSimilarity(a: Uint8Array, b: Uint8Array): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let total = 0;
  for (let i = 0; i < a.length; i++) total += Math.abs(a[i] - b[i]);
  return Math.max(0, 1 - total / (a.length * 15));
}

interface SignatureComparison {
  layout: number;
  artwork: number;
  hash: number;
  color: number;
}

function compareVariantSignatures(variant: CropVariant, reference: VisualSignature): SignatureComparison {
  const fullHash = hashPairSimilarity(variant.fullHash, parseHash(reference.fullHash));
  const artHash = hashPairSimilarity(variant.artHash, parseHash(reference.artHash));
  const fullColor = colorBytesSimilarity(variant.fullColor, colorHexToBytes(reference.fullColor));
  const artColor = colorBytesSimilarity(variant.artColor, colorHexToBytes(reference.artColor));
  return {
    layout: 0.6 * fullHash + 0.4 * fullColor,
    artwork: 0.55 * artHash + 0.45 * artColor,
    hash: (fullHash + artHash) / 2,
    color: (fullColor + artColor) / 2,
  };
}

/**
 * Alignment boxes used for detailed comparison. The card can sit inside the
 * crop with a case margin or a cut edge, so these cover full, centred insets
 * and corner-anchored trims. Keeping this list small is important: every box
 * costs canvas draws and pixel reads on the main thread.
 */
function buildRoiGrid(): Roi[] {
  const rois: Roi[] = [{ x0: 0, y0: 0, x1: 1, y1: 1 }];
  const add = (x0: number, y0: number, w: number, h: number) => {
    if (x0 < -0.001 || y0 < -0.001 || x0 + w > 1.001 || y0 + h > 1.001) return;
    if (rois.some((roi) => Math.abs(roi.x0 - x0) < 0.005 && Math.abs(roi.y0 - y0) < 0.005 && Math.abs(roi.x1 - x0 - w) < 0.005 && Math.abs(roi.y1 - y0 - h) < 0.005)) return;
    rois.push({ x0, y0, x1: x0 + w, y1: y0 + h });
  };
  for (const size of [0.92, 0.86, 0.8, 0.74]) {
    const start = (1 - size) / 2;
    add(start, start, size, size);
  }
  // Asymmetric trims: card shifted to a corner of the crop (case margin, cut edge).
  for (const x0 of [0, 0.14]) {
    for (const y0 of [0, 0.16]) add(x0, y0, 0.86, 0.84);
  }
  for (const x0 of [0, 0.22]) {
    for (const y0 of [0, 0.22]) add(x0, y0, 0.78, 0.78);
  }
  // Small centred shifts for one- or two-pixel boundary errors.
  add(0.03, 0.03, 0.9, 0.88);
  add(0.07, 0.07, 0.9, 0.88);
  return rois;
}

const ROI_GRID = buildRoiGrid();
const SIDE_ROIS: Roi[] = [
  { x0: 0, y0: 0, x1: 1, y1: 1 },
  { x0: 0.08, y0: 0.08, x1: 0.92, y1: 0.92 },
];
const RETRIEVAL_ROIS: Roi[] = [
  { x0: 0, y0: 0, x1: 1, y1: 1 },
  { x0: 0.1, y0: 0.1, x1: 0.9, y1: 0.9 },
  { x0: 0, y0: 0, x1: 0.86, y1: 0.86 },
  { x0: 0.14, y0: 0, x1: 1, y1: 0.86 },
  { x0: 0, y0: 0.14, x1: 0.86, y1: 1 },
  { x0: 0.07, y0: 0.07, x1: 0.93, y1: 0.93 },
  { x0: 0, y0: 0, x1: 0.78, y1: 0.78 },
  { x0: 0.22, y0: 0, x1: 1, y1: 0.78 },
  { x0: 0, y0: 0.22, x1: 0.78, y1: 1 },
  { x0: 0.05, y0: 0.05, x1: 0.9, y1: 0.9 },
];

function rotateCanvas(source: HTMLCanvasElement, degrees: number): HTMLCanvasElement {
  const swap = degrees === 90 || degrees === 270;
  const out = createCanvas(swap ? source.height : source.width, swap ? source.width : source.height);
  const ctx = context2d(out);
  ctx.translate(out.width / 2, out.height / 2);
  ctx.rotate((degrees * Math.PI) / 180);
  ctx.drawImage(source, -source.width / 2, -source.height / 2);
  return out;
}

const variantCache = new WeakMap<HTMLCanvasElement, VariantContext>();

function getVariantContext(crop: HTMLCanvasElement): VariantContext {
  const cached = variantCache.get(crop);
  if (cached) return cached;
  const sources = new Map<number, HTMLCanvasElement>();
  sources.set(0, crop);
  sources.set(180, rotateCanvas(crop, 180));
  sources.set(90, rotateCanvas(crop, 90));
  sources.set(270, rotateCanvas(crop, 270));
  const make = (orientation: number, source: HTMLCanvasElement, roi: Roi): CropVariant => {
    const x = roi.x0 * source.width;
    const y = roi.y0 * source.height;
    const w = (roi.x1 - roi.x0) * source.width;
    const h = (roi.y1 - roi.y0) * source.height;
    const signature = signatureForRegion(source, x, y, w, h);
    return {
      orientation,
      x,
      y,
      w,
      h,
      signature,
      fullHash: parseHash(signature.fullHash),
      artHash: parseHash(signature.artHash),
      fullColor: colorHexToBytes(signature.fullColor),
      artColor: colorHexToBytes(signature.artColor),
    };
  };
  const variants: CropVariant[] = [];
  const retrieval: CropVariant[] = [];
  for (const orientation of [0, 180, 90, 270]) {
    const source = sources.get(orientation)!;
    const rois = orientation === 0 || orientation === 180 ? ROI_GRID : SIDE_ROIS;
    for (const roi of rois) {
      const w = (roi.x1 - roi.x0) * source.width;
      const h = (roi.y1 - roi.y0) * source.height;
      if (w < source.width * 0.45 || h < source.height * 0.45) continue;
      variants.push(make(orientation, source, roi));
    }
    const fastRois = orientation === 0 || orientation === 180 ? RETRIEVAL_ROIS : SIDE_ROIS;
    for (const roi of fastRois) retrieval.push(make(orientation, source, roi));
  }
  const context: VariantContext = { variants, retrieval, sources };
  variantCache.set(crop, context);
  return context;
}

const referenceCache = new Map<string, Promise<ReferenceVisual | null>>();

const REFERENCE_IMAGE_CACHE = 'pokescan-card-images-v1';

function loadImageElement(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('load failed'));
    image.src = url;
  });
}

/** Load a reference image through the browser Cache API when possible. */
async function loadCachedImage(url: string): Promise<HTMLImageElement | null> {
  let cache: Cache | null = null;
  try {
    if (typeof caches !== 'undefined') cache = await caches.open(REFERENCE_IMAGE_CACHE);
  } catch {
    cache = null;
  }
  if (cache) {
    try {
      const hit = await cache.match(url);
      if (hit) {
        const blob = await hit.blob();
        const objectUrl = URL.createObjectURL(blob);
        try {
          return await loadImageElement(objectUrl);
        } finally {
          URL.revokeObjectURL(objectUrl);
        }
      }
    } catch {
      // Fall through to a network request.
    }
  }
  try {
    const response = await fetch(url, { mode: 'cors' });
    if (!response.ok) return null;
    if (cache) {
      try {
        await cache.put(url, response.clone());
      } catch {
        // A full cache is harmless; the image still loads below.
      }
    }
    const blob = await response.blob();
    const objectUrl = URL.createObjectURL(blob);
    try {
      return await loadImageElement(objectUrl);
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  } catch {
    // Some hosts or strict browsers block fetch/Cache; try a plain image load.
    try {
      return await loadImageElement(url);
    } catch {
      return null;
    }
  }
}

async function loadReferenceImage(imageBase: string): Promise<HTMLImageElement | null> {
  for (const size of ['low', 'high'] as const) {
    const url = catalogueAssetUrl(imageBase, size);
    if (!url) continue;
    try {
      const image = await loadCachedImage(url);
      if (image) return image;
    } catch {
      // Try the next size.
    }
  }
  return null;
}

/** Exposed so a build script can hash any loaded card image with the runtime algorithm. */
export function signatureFromImage(source: CanvasImageSource, width: number, height: number): VisualSignature {
  const canvas = createCanvas(width, height);
  context2d(canvas).drawImage(source, 0, 0, width, height);
  return computeVisualSignature(canvas);
}

function getReference(imageBase: string): Promise<ReferenceVisual | null> {
  const cached = referenceCache.get(imageBase);
  if (cached) return cached;
  const promise = (async () => {
    const image = await loadReferenceImage(imageBase);
    if (!image) return null;
    const width = image.naturalWidth;
    const height = image.naturalHeight;
    if (!width || !height) return null;
    const canvas = createCanvas(width, height);
    context2d(canvas).drawImage(image, 0, 0);
    const marks = bandFeatures(canvas, 0, 0, width, height);
    return {
      signature: computeVisualSignature(canvas),
      features: regionFeatures(canvas, 0, 0, width, height),
      band: marks.band,
      mark: marks.mark,
    };
  })();
  referenceCache.set(imageBase, promise);
  return promise;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function compareVariantFeatures(
  context: VariantContext,
  variant: CropVariant,
  signature: SignatureComparison,
  reference: ReferenceVisual
): VisualComparison {
  if (!variant.features) {
    const source = context.sources.get(variant.orientation)!;
    variant.features = regionFeatures(source, variant.x, variant.y, variant.w, variant.h);
  }
  // Light/white-balance invariant channel structure carries most of the
  // feature comparison on dark or tinted photos. Raw pooled colour and edge
  // gradients keep some colour identity and printed-detail sensitivity.
  const fullRaw = pearson(variant.features.rgb, reference.features.rgb);
  const fullChannels = channelPearson(variant.features.rgb, reference.features.rgb);
  const fullGradient = pearson(variant.features.gradient, reference.features.gradient);
  const fullFeature = 0.42 * fullChannels + 0.18 * fullRaw + 0.4 * fullGradient;
  const artRaw = pearson(variant.features.artRgb, reference.features.artRgb);
  const artChannels = channelPearson(variant.features.artRgb, reference.features.artRgb);
  const artGradient = pearson(variant.features.artGradient, reference.features.artGradient);
  const artFeature = 0.46 * artChannels + 0.24 * artRaw + 0.3 * artGradient;
  const layoutScore = clamp01(0.35 * signature.layout + 0.65 * clamp01(fullFeature));
  const artworkScore = clamp01(0.45 * signature.artwork + 0.55 * clamp01(artFeature));
  if (!variant.band && !variant.mark) {
    const source = context.sources.get(variant.orientation)!;
    const marks = bandFeatures(source, variant.x, variant.y, variant.w, variant.h);
    variant.band = marks.band;
    variant.mark = marks.mark;
  }
  const bandScore = bandSimilarity(variant.band!, reference.band);
  const markScore = bandSimilarity(variant.mark!, reference.mark);
  const printingScore = clamp01(0.55 * bandScore + 0.45 * markScore);
  // Set-symbol evidence is the best bottom-corner match. It is supporting only.
  const setSymbolScore = Math.max(
    cornerSimilarity(variant.band!.left, reference.band.left),
    cornerSimilarity(variant.band!.right, reference.band.right)
  );
  return {
    visualScore: clamp01(0.5 * layoutScore + 0.5 * artworkScore),
    layoutScore,
    artworkScore,
    hashScore: signature.hash,
    colorScore: signature.color,
    printingScore,
    setSymbolScore,
    orientation: variant.orientation,
  };
}

/**
 * Compare one card crop with one catalogue reference image. Returns separate
 * artwork, full-card layout, hash and colour scores, best over alignment and
 * orientation variants.
 */
export async function compareCardVisual(
  crop: HTMLCanvasElement,
  imageBase: string | null
): Promise<VisualComparison | null> {
  if (!imageBase) return null;
  try {
    const reference = await getReference(imageBase);
    if (!reference) return null;
    const context = getVariantContext(crop);
    // Stage 1: cheap signature triage across all alignment/orientation boxes.
    const scored = context.variants.map((variant) => {
      const signature = compareVariantSignatures(variant, reference.signature);
      const quick = 0.5 * signature.layout + 0.5 * signature.artwork;
      return { variant, signature, quick };
    });
    scored.sort((a, b) => b.quick - a.quick);
    // Stage 2: detailed artwork + layout comparison for the strongest boxes.
    let best: VisualComparison | null = null;
    for (const item of scored.slice(0, 8)) {
      const comparison = compareVariantFeatures(context, item.variant, item.signature, reference);
      if (!best || comparison.visualScore > best.visualScore) best = comparison;
    }
    return best;
  } catch {
    return null;
  }
}

/** Backwards-compatible numeric wrapper used by the existing ranking code. */
export async function visualSimilarity(crop: HTMLCanvasElement, imageBase: string | null): Promise<number | null> {
  const comparison = await compareCardVisual(crop, imageBase);
  return comparison ? comparison.visualScore : null;
}

interface CompactIndex {
  ids: string[];
  fullHashes: Array<[number, number]>;
  artHashes: Array<[number, number]>;
  fullColors: Uint8Array[];
  artColors: Uint8Array[];
}

const visualIndexCache = new Map<string, Promise<CompactIndex | null>>();

function parseIndex(payload: { items?: string[] }): CompactIndex {
  const ids: string[] = [];
  const fullHashes: Array<[number, number]> = [];
  const artHashes: Array<[number, number]> = [];
  const fullColors: Uint8Array[] = [];
  const artColors: Uint8Array[] = [];
  for (const line of payload.items ?? []) {
    const [id, fullHash, artHash, fullColor, artColor] = line.split('|');
    if (!id || !fullHash || !artHash || !fullColor || !artColor) continue;
    ids.push(id);
    fullHashes.push(parseHash(fullHash));
    artHashes.push(parseHash(artHash));
    fullColors.push(colorHexToBytes(fullColor));
    artColors.push(colorHexToBytes(artColor));
  }
  return { ids, fullHashes, artHashes, fullColors, artColors };
}

/** Start loading the compact visual indexes while the camera opens. */
export function warmVisualCatalogue(languages: TcgdexLanguage[] = ['en', 'ja']): void {
  for (const language of languages) void loadVisualIndex(language);
}

function loadVisualIndex(language: string): Promise<CompactIndex | null> {
  const cached = visualIndexCache.get(language);
  if (cached) return cached;
  const promise = (async () => {
    try {
      const base = import.meta.env.BASE_URL ?? '/';
      const response = await fetch(`${base}visual-index-${language}.json`);
      if (!response.ok) return null;
      const payload = (await response.json()) as { items?: string[] };
      return parseIndex(payload);
    } catch {
      return null;
    }
  })();
  visualIndexCache.set(language, promise);
  return promise;
}

/**
 * Search the compact visual index of a whole language catalogue. No OCR text
 * is used. Returns the strongest visual candidates; the caller can then fetch
 * full details and re-rank with artwork and layout features.
 */
export async function searchVisualCatalogue(
  crop: HTMLCanvasElement,
  languages: Array<{ language: LanguageCode; tcgdexLanguage: TcgdexLanguage }>,
  topK = 30
): Promise<VisualIndexEntry[]> {
  const context = getVariantContext(crop);
  const selected = context.retrieval;

  const indexes = await Promise.all(
    languages.map(async ({ language, tcgdexLanguage }) => ({
      language,
      tcgdexLanguage,
      index: await loadVisualIndex(tcgdexLanguage),
    }))
  );
  const results: VisualIndexEntry[] = [];
  for (const { language, tcgdexLanguage, index } of indexes) {
    if (!index) continue;
    const scored: Array<{ i: number; score: number }> = new Array(index.ids.length);
    for (let i = 0; i < index.ids.length; i++) {
      const refFull = index.fullHashes[i];
      const refArt = index.artHashes[i];
      const refFullColor = index.fullColors[i];
      const refArtColor = index.artColors[i];
      let best = -1;
      for (let v = 0; v < selected.length; v++) {
        const variant = selected[v];
        const fullHash = hashPairSimilarity(variant.fullHash, refFull);
        const artHash = hashPairSimilarity(variant.artHash, refArt);
        const fullColor = colorBytesSimilarity(variant.fullColor, refFullColor);
        const artColor = colorBytesSimilarity(variant.artColor, refArtColor);
        const score = 0.32 * fullHash + 0.38 * artHash + 0.12 * fullColor + 0.18 * artColor;
        if (score > best) best = score;
      }
      scored[i] = { i, score: best };
    }
    scored.sort((a, b) => b.score - a.score);
    for (const item of scored.slice(0, topK)) {
      results.push({
        language,
        tcgdexLanguage,
        id: index.ids[item.i],
        imageBase: null,
        score: item.score,
      });
    }
  }
  return results.sort((a, b) => b.score - a.score).slice(0, topK);
}
