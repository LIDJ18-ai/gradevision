/**
 * Expansion-symbol recognition.
 *
 * The scanner finds compact printed glyphs in the era-specific symbol area,
 * normalises each glyph to a small ink mask, and compares it with the local
 * library of verified TCGdex expansion symbols.
 *
 * Compared with raw sliding template matching, this version:
 *   - uses the era layout to look only near the printed symbol,
 *   - groups nearby ink parts into one glyph (multi-part symbols),
 *   - normalises scale and aspect before comparing shapes,
 *   - scores with mask overlap instead of raw pixel correlation,
 *   - compares only the candidate sets from the name and number search,
 *   - returns "unknown" when the evidence is weak or ambiguous.
 */
import { resolveSetSymbolEvidence, type SymbolEvidence, type SymbolObservation } from '@/lib/setSymbol';
import { symbolSearchRegion, type NormalizedBox, type NumberSide } from '@/lib/cardLayout';
import { getSymbolLibrary, SYMBOL_MASK_SIZE, type SymbolTemplate } from '@/lib/symbolLibrary';

export interface SymbolMask {
  setId: string;
  width: number;
  height: number;
  /** 1 = printed ink, 0 = background. Trimmed to the ink bounding box. */
  ink: Uint8Array;
}

export interface SymbolCandidate {
  setId: string;
  symbolUrl?: string;
}

export interface SetSymbolResult {
  observations: SymbolObservation[];
  evidence: SymbolEvidence;
  scores: Map<string, number>;
  region: NormalizedBox;
  /** Normalised box of the glyph group that was compared, when found. */
  glyphBox?: NormalizedBox | null;
}

const TEMPLATE_HEIGHTS = [12, 15, 18, 21, 25];
const N = SYMBOL_MASK_SIZE;

/** Trim a binary ink mask to its bounding box. */
export function trimInkMask(
  ink: Uint8Array,
  width: number,
  height: number
): { ink: Uint8Array; width: number; height: number } | null {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!ink[y * width + x]) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < minX || maxY < minY) return null;
  const outWidth = maxX - minX + 1;
  const outHeight = maxY - minY + 1;
  const out = new Uint8Array(outWidth * outHeight);
  for (let y = 0; y < outHeight; y++) {
    for (let x = 0; x < outWidth; x++) {
      out[y * outWidth + x] = ink[(y + minY) * width + (x + minX)] ? 1 : 0;
    }
  }
  return { ink: out, width: outWidth, height: outHeight };
}

/** Build a local-contrast field from an 0..1 grayscale image. */
export function buildInkField(
  gray: Float32Array,
  width: number,
  height: number
): { dark: Float32Array; light: Float32Array } {
  const radius = Math.max(2, Math.round(height * 0.14));
  const integral = new Float64Array((width + 1) * (height + 1));
  for (let y = 0; y < height; y++) {
    let row = 0;
    for (let x = 0; x < width; x++) {
      row += gray[y * width + x];
      integral[(y + 1) * (width + 1) + (x + 1)] = integral[y * (width + 1) + (x + 1)] + row;
    }
  }
  const dark = new Float32Array(width * height);
  const light = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(height - 1, y + radius);
    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(width - 1, x + radius);
      const area = (x1 - x0 + 1) * (y1 - y0 + 1);
      const sum =
        integral[(y1 + 1) * (width + 1) + (x1 + 1)] -
        integral[y0 * (width + 1) + (x1 + 1)] -
        integral[(y1 + 1) * (width + 1) + x0] +
        integral[y0 * (width + 1) + x0];
      const mean = sum / area;
      const difference = mean - gray[y * width + x];
      dark[y * width + x] = Math.max(0, difference);
      light[y * width + x] = Math.max(0, -difference);
    }
  }
  return { dark, light };
}

function resizeMaskNearest(mask: SymbolMask, width: number, height: number): Uint8Array {
  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const sy = Math.min(mask.height - 1, Math.floor((y / height) * mask.height));
    for (let x = 0; x < width; x++) {
      const sx = Math.min(mask.width - 1, Math.floor((x / width) * mask.width));
      out[y * width + x] = mask.ink[sy * mask.width + sx] ? 1 : 0;
    }
  }
  return out;
}

function normalisedPatchCorrelation(
  field: Float32Array,
  fieldWidth: number,
  fieldHeight: number,
  template: Float32Array,
  tw: number,
  th: number
): number {
  let best = 0;
  let tMean = 0;
  for (let i = 0; i < template.length; i++) tMean += template[i];
  tMean /= template.length;
  let tVar = 0;
  for (let i = 0; i < template.length; i++) {
    const value = template[i] - tMean;
    template[i] = value;
    tVar += value * value;
  }
  if (tVar <= 1e-6) return 0;
  const tNorm = Math.sqrt(tVar);
  for (let oy = 0; oy <= fieldHeight - th; oy++) {
    for (let ox = 0; ox <= fieldWidth - tw; ox++) {
      let sum = 0;
      let sumSq = 0;
      for (let y = 0; y < th; y++) {
        const row = (oy + y) * fieldWidth + ox;
        for (let x = 0; x < tw; x++) {
          const value = field[row + x];
          sum += value;
          sumSq += value * value;
        }
      }
      const count = tw * th;
      const mean = sum / count;
      const variance = sumSq - count * mean * mean;
      if (variance <= 1e-6) continue;
      let dot = 0;
      for (let y = 0; y < th; y++) {
        const row = (oy + y) * fieldWidth + ox;
        const trow = y * tw;
        for (let x = 0; x < tw; x++) {
          dot += (field[row + x] - mean) * template[trow + x];
        }
      }
      const score = dot / (Math.sqrt(variance) * tNorm);
      if (score > best) best = score;
    }
  }
  return best;
}

/**
 * Legacy sliding-window scorer, kept for the pure unit tests. The scanner uses
 * glyph-mask comparison below instead.
 */
export function scoreSymbolMask(
  field: { dark: Float32Array; light: Float32Array },
  fieldWidth: number,
  fieldHeight: number,
  template: SymbolMask
): number {
  let best = 0;
  for (const height of TEMPLATE_HEIGHTS) {
    if (height > fieldHeight - 2) continue;
    const width = Math.max(4, Math.min(fieldWidth - 2, Math.round((template.width / template.height) * height)));
    const ink = resizeMaskNearest(template, width, height);
    for (const polarity of [field.dark, field.light]) {
      const values = new Float32Array(width * height);
      for (let i = 0; i < values.length; i++) values[i] = ink[i] ? 1 : -0.35;
      const score = normalisedPatchCorrelation(polarity, fieldWidth, fieldHeight, values, width, height);
      if (score > best) best = score;
    }
  }
  return Math.max(0, Math.min(1, best));
}

export interface SymbolGlyph {
  /** Crop relative to the whole card, 0..1. */
  box: NormalizedBox;
  aspect: number;
  pixels: number;
  mask: Float32Array;
}

interface RawComponent {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  bw: number;
  bh: number;
  count: number;
}

function toSoftMask(
  bin: Uint8Array,
  regionWidth: number,
  x0: number,
  y0: number,
  width: number,
  height: number
): Float32Array {
  const out = new Float32Array(N * N);
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      const ya = Math.floor((r * height) / N);
      const yb = Math.max(ya + 1, Math.ceil(((r + 1) * height) / N));
      const xa = Math.floor((c * width) / N);
      const xb = Math.max(xa + 1, Math.ceil(((c + 1) * width) / N));
      let sum = 0;
      let count = 0;
      for (let y = ya; y < yb && y < height; y++) {
        for (let x = xa; x < xb && x < width; x++) {
          sum += bin[(y0 + y) * regionWidth + x0 + x];
          count++;
        }
      }
      out[r * N + c] = count > 0 ? sum / count : 0;
    }
  }
  return out;
}

/**
 * Find compact printed glyphs in the bottom symbol zone for the observed
 * layout. Ink is thresholded against a local box mean, grouped into connected
 * parts, then nearby parts are merged into one glyph.
 */
export function extractSymbolGlyphs(card: HTMLCanvasElement, side: NumberSide | null | undefined): SymbolGlyph[] {
  const w = card.width;
  const h = card.height;
  if (w < 120 || h < 160) return [];
  const ctx = card.getContext('2d', { willReadFrequently: true });
  if (!ctx) return [];
  const left = side === 'left';
  const rx0 = Math.round(w * (left ? 0.025 : 0.72));
  const rx1 = Math.round(w * (left ? 0.34 : 0.99));
  const ry0 = Math.round(h * 0.88);
  const ry1 = Math.round(h * 0.997);
  const rw = rx1 - rx0;
  const rh = ry1 - ry0;
  if (rw < 20 || rh < 10) return [];

  const data = ctx.getImageData(rx0, ry0, rw, rh).data;
  const gray = new Float32Array(rw * rh);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    gray[i] = (0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2]) / 255;
  }
  // Integral image for the local box mean.
  const integral = new Float64Array((rw + 1) * (rh + 1));
  for (let y = 0; y < rh; y++) {
    let row = 0;
    for (let x = 0; x < rw; x++) {
      row += gray[y * rw + x];
      integral[(y + 1) * (rw + 1) + (x + 1)] = integral[y * (rw + 1) + (x + 1)] + row;
    }
  }
  const boxMean = (x: number, y: number, radius: number): number => {
    const x0 = Math.max(0, x - radius);
    const y0 = Math.max(0, y - radius);
    const x1 = Math.min(rw - 1, x + radius);
    const y1 = Math.min(rh - 1, y + radius);
    const area = (x1 - x0 + 1) * (y1 - y0 + 1);
    const sum =
      integral[(y1 + 1) * (rw + 1) + (x1 + 1)] -
      integral[y0 * (rw + 1) + (x1 + 1)] -
      integral[(y1 + 1) * (rw + 1) + x0] +
      integral[y0 * (rw + 1) + x0];
    return sum / area;
  };
  const radius = Math.max(3, Math.round(h * 0.012));
  const bin = new Uint8Array(rw * rh);
  for (let y = 0; y < rh; y++) {
    for (let x = 0; x < rw; x++) {
      const g = gray[y * rw + x];
      bin[y * rw + x] = g < boxMean(x, y, radius) - 0.09 ? 1 : 0;
    }
  }

  // Connected components (8-neighbour).
  const seen = new Uint8Array(rw * rh);
  const comps: RawComponent[] = [];
  const minHeight = Math.max(4, Math.round(h * 0.011));
  const maxHeight = Math.round(h * 0.06);
  const stack: number[] = [];
  for (let i = 0; i < rw * rh; i++) {
    if (!bin[i] || seen[i]) continue;
    stack.length = 0;
    stack.push(i);
    seen[i] = 1;
    let minX = rw;
    let maxX = 0;
    let minY = rh;
    let maxY = 0;
    let count = 0;
    while (stack.length > 0) {
      const p = stack.pop() as number;
      const x = p % rw;
      const y = (p / rw) | 0;
      count++;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || nx >= rw || ny < 0 || ny >= rh) continue;
          const q = ny * rw + nx;
          if (bin[q] && !seen[q]) {
            seen[q] = 1;
            stack.push(q);
          }
        }
      }
    }
    const bw = maxX - minX + 1;
    const bh = maxY - minY + 1;
    if (bh < minHeight || bh > maxHeight) continue;
    if (bw < 4 || bw / bh < 0.3 || bw / bh > 3.0) continue;
    if (count < 12) continue;
    // A component that touches the crop edge is usually the card border.
    if (minX <= 1 || maxX >= rw - 2) continue;
    comps.push({ minX, minY, maxX, maxY, bw, bh, count });
  }

  // Merge nearby parts of the same glyph.
  comps.sort((a, b) => a.minX - b.minX);
  const groups: RawComponent[] = [];
  for (const comp of comps) {
    let merged = false;
    for (const group of groups) {
      const verticalOverlap = Math.min(group.maxY, comp.maxY) - Math.max(group.minY, comp.minY) + 1;
      const horizontalGap = comp.minX - group.maxX;
      if (
        verticalOverlap >= 0.45 * Math.min(group.bh, comp.bh) &&
        horizontalGap <= Math.max(2, 0.45 * Math.max(group.bh, comp.bh))
      ) {
        group.minX = Math.min(group.minX, comp.minX);
        group.maxX = Math.max(group.maxX, comp.maxX);
        group.minY = Math.min(group.minY, comp.minY);
        group.maxY = Math.max(group.maxY, comp.maxY);
        group.bw = group.maxX - group.minX + 1;
        group.bh = group.maxY - group.minY + 1;
        group.count += comp.count;
        merged = true;
        break;
      }
    }
    if (!merged) groups.push({ ...comp });
  }

  const glyphs: SymbolGlyph[] = [];
  for (const group of groups) {
    const aspect = group.bw / group.bh;
    if (aspect < 0.5 || aspect > 2.7) continue;
    const box: NormalizedBox = {
      x0: (rx0 + group.minX) / w,
      y0: (ry0 + group.minY) / h,
      x1: (rx0 + group.maxX + 1) / w,
      y1: (ry0 + group.maxY + 1) / h,
    };
    glyphs.push({
      box,
      aspect,
      pixels: group.count,
      mask: toSoftMask(bin, rw, group.minX, group.minY, group.bw, group.bh),
    });
  }
  return glyphs;
}

/** Mask overlap (IoU) between a 16x16 soft glyph and a binary reference symbol. */
export function symbolMaskOverlap(glyph: Float32Array, templateBits: Uint8Array, aspect: number, templateAspect: number): number {
  const aspectRatio = Math.min(aspect / templateAspect, templateAspect / aspect);
  if (!Number.isFinite(aspectRatio) || aspectRatio < 0.6) return 0;
  let intersection = 0;
  let union = 0;
  for (let i = 0; i < glyph.length; i++) {
    const a = glyph[i] >= 0.42 ? 1 : 0;
    const b = templateBits[i];
    if (a && b) intersection++;
    if (a || b) union++;
  }
  const iou = union > 0 ? intersection / union : 0;
  return iou * (aspectRatio < 0.85 ? 0.85 : 1);
}

function inSymbolZone(glyph: SymbolGlyph, side: NumberSide | null | undefined): boolean {
  if (side === 'left') return glyph.box.x0 >= 0.025 && glyph.box.x0 < 0.11 && glyph.box.y0 >= 0.92;
  return glyph.box.x0 > 0.86 && glyph.box.y0 >= 0.9;
}

/**
 * Compare the printed expansion symbol with the reference symbols of the given
 * candidate sets from the local library. Returns per-set scores and conservative
 * evidence. A weak or ambiguous match stays unknown.
 */
export async function recogniseSetSymbol(
  card: HTMLCanvasElement,
  options: {
    side?: NumberSide | null;
    numberBox?: NormalizedBox | null;
    sets: SymbolCandidate[];
  }
): Promise<SetSymbolResult> {
  const region = symbolSearchRegion(options.side, options.numberBox);
  const empty = (reason: string, glyphBox: NormalizedBox | null = null): SetSymbolResult => ({
    observations: [],
    evidence: { setId: null, score: 0, strength: 'none', reason },
    scores: new Map(),
    region,
    glyphBox,
  });
  const library = await getSymbolLibrary();
  if (!library || library.size === 0) return empty('The local expansion-symbol library is not available.');
  const candidateIds = [...new Set(options.sets.map((set) => set.setId).filter(Boolean))];
  const templates: SymbolTemplate[] = [];
  for (const setId of candidateIds) {
    const template = library.get(setId);
    if (template) templates.push(template);
  }
  if (templates.length === 0) return empty('No reference symbol is available for the candidate sets.');
  const glyphs = extractSymbolGlyphs(card, options.side).filter((glyph) => inSymbolZone(glyph, options.side));
  if (glyphs.length === 0) return empty('No printed expansion symbol was found in the symbol area.');

  let best: { glyph: SymbolGlyph; setId: string; score: number; scores: SymbolObservation[] } | null = null;
  for (const glyph of glyphs) {
    const scores: SymbolObservation[] = [];
    for (const template of templates) {
      const score = symbolMaskOverlap(glyph.mask, template.bits, glyph.aspect, template.aspect);
      scores.push({ setId: template.setId, score });
    }
    scores.sort((a, b) => b.score - a.score);
    if (scores.length > 0 && (!best || scores[0].score > best.score)) {
      best = { glyph, setId: scores[0].setId, score: scores[0].score, scores };
    }
  }
  if (!best) return empty('No printed expansion symbol was found in the symbol area.');
  const evidence = resolveSetSymbolEvidence(best.scores);
  return {
    observations: best.scores,
    evidence,
    scores: new Map(best.scores.map((item) => [item.setId, item.score])),
    region,
    glyphBox: best.glyph.box,
  };
}

/** Test hook kept for older tests. */
export function resetSetSymbolCacheForTests(): void {
  // Templates now come from the local library, which has its own reset hook.
}
