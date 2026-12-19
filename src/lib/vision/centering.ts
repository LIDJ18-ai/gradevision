import type { RgbaImage } from './imageData';

export interface BorderWidths {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface CenteringMeasurement {
  status: 'measured' | 'not_measurable';
  /** Left+right border px as % of horizontal card width. */
  leftPct: number | null;
  rightPct: number | null;
  topPct: number | null;
  bottomPct: number | null;
  horizontalRatio: string | null;
  verticalRatio: string | null;
  confidence: number;
  reason?: string;
  /** Row/column scan positions used, for the overlay. */
  debug?: {
    innerBox: { x0: number; y0: number; x1: number; y1: number };
    scanRows: number[];
    scanCols: number[];
  };
}

interface EdgeRun {
  start: number;
  end: number;
}

/**
 * Find the printed-border -> artwork transition along one scanline.
 * The border is a near-uniform band starting at the card edge; the artwork
 * boundary is the first sustained luminance/color departure from it.
 */
function findInnerEdge(
  values: Uint8Array,
  from: number,
  to: number,
  step: 1 | -1,
  tolerance: number,
  minRun: number
): number | null {
  const reference = medianOfFirstN(values, from, to, step, 6);
  if (reference === null) return null;
  let runStart: number | null = null;
  let runLength = 0;
  for (let i = from; step > 0 ? i < to : i > to; i += step) {
    if (Math.abs(values[i] - reference) > tolerance) {
      if (runStart === null) runStart = i;
      runLength++;
      if (runLength >= minRun) {
        return runStart;
      }
    } else {
      runStart = null;
      runLength = 0;
    }
  }
  return null;
}

function medianOfFirstN(
  values: Uint8Array,
  from: number,
  to: number,
  step: 1 | -1,
  n: number
): number | null {
  const samples: number[] = [];
  for (let i = from; step > 0 ? i < to && samples.length < n : i > to && samples.length < n; i += step) {
    samples.push(values[i]);
  }
  if (samples.length === 0) return null;
  samples.sort((a, b) => a - b);
  return samples[(samples.length / 2) | 0];
}

/** Combined gradient: luminance gradient + chroma difference, robust to colored borders. */
function gradientAlong(values: Uint8Array, i: number, step: number): number {
  const a = values[i - step];
  const b = values[i + step];
  return Math.abs(b - a);
}

function findStrongestEdge(
  values: Uint8Array,
  from: number,
  to: number,
  step: 1 | -1,
  maxBorderPx: number
): number | null {
  // Only look for the artwork edge within a plausible border width.
  const limit = step > 0 ? Math.min(to, from + maxBorderPx) : Math.max(to, from - maxBorderPx);
  let best = -1;
  let bestGrad = -1;
  for (let i = from; step > 0 ? i < limit : i > limit; i += step) {
    const g = gradientAlong(values, i, step);
    if (g > bestGrad) {
      bestGrad = g;
      best = i;
    }
  }
  // A real edge needs meaningful contrast; below this it is noise or a borderless design.
  return bestGrad >= 24 ? best : null;
}

/**
 * Measure the printed borders of a straightened card image.
 * Strategy: scan multiple rows/columns, take the median inner-edge position
 * per side, and require scan agreement before reporting a measurement.
 */
export function measureCentering(
  warped: RgbaImage,
  options: { borderTolerance?: number; minEdgeStrength?: number } = {}
): CenteringMeasurement {
  const width = warped.width;
  const height = warped.height;
  const maxBorderPx = Math.round(Math.min(width, height) * 0.22);

  const lumValues = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < lumValues.length; i++, p += 4) {
    lumValues[i] = (0.2126 * warped.data[p] + 0.7152 * warped.data[p + 1] + 0.0722 * warped.data[p + 2]) | 0;
  }

  const scanCols: number[] = [];
  const scanRows: number[] = [];
  const leftEdges: number[] = [];
  const rightEdges: number[] = [];
  const topEdges: number[] = [];
  const bottomEdges: number[] = [];

  const rowBand = [0.3, 0.4, 0.5, 0.6, 0.7];
  for (const f of rowBand) {
    const y = Math.round(height * f);
    const row = y * width;
    // Extract this row's luminance so scans are 1-D.
    const line = new Uint8Array(width);
    for (let x = 0; x < width; x++) line[x] = lumValues[row + x];
    const left = findStrongestEdge(line, 0, width, 1, maxBorderPx);
    const right = findStrongestEdge(line, width - 1, 0, -1, maxBorderPx);
    if (left !== null) { leftEdges.push(left); scanCols.push(y); }
    if (right !== null) { rightEdges.push(right); }
    scanRows.push(y);
  }

  const colBand = [0.3, 0.4, 0.5, 0.6, 0.7];
  for (const f of colBand) {
    const x = Math.round(width * f);
    const line = new Uint8Array(height);
    for (let y = 0; y < height; y++) line[y] = lumValues[y * width + x];
    const top = findStrongestEdge(line, 0, height, 1, maxBorderPx);
    const bottom = findStrongestEdge(line, height - 1, 0, -1, maxBorderPx);
    if (top !== null) { topEdges.push(top); }
    if (bottom !== null) { bottomEdges.push(bottom); }
    scanCols.push(x);
  }

  const innerBox = {
    x0: leftEdges.length ? median(leftEdges) : null,
    x1: rightEdges.length ? median(rightEdges) : null,
    y0: topEdges.length ? median(topEdges) : null,
    y1: bottomEdges.length ? median(bottomEdges) : null,
  };

  const need = 3; // at least 3 of 5 scans must agree per side
  const sidesOk =
    leftEdges.length >= need && rightEdges.length >= need && topEdges.length >= need && bottomEdges.length >= need;

  if (!sidesOk || innerBox.x0 === null || innerBox.x1 === null || innerBox.y0 === null || innerBox.y1 === null) {
    return {
      status: 'not_measurable',
      leftPct: null,
      rightPct: null,
      topPct: null,
      bottomPct: null,
      horizontalRatio: null,
      verticalRatio: null,
      confidence: 0,
      reason:
        'The printed border could not be identified confidently. Cards without a uniform border, or photos with heavy glare, often cannot be measured. This is not a grade — no estimate was produced.',
      debug: innerBoxDebug(innerBox, scanRows, scanCols),
    };
  }

  // Cross-check: inner box must be sane relative to card (border < 22% per side,
  // and artwork area plausible).
  const artW = innerBox.x1 - innerBox.x0;
  const artH = innerBox.y1 - innerBox.y0;
  if (artW < width * 0.5 || artH < height * 0.5) {
    return {
      status: 'not_measurable',
      leftPct: null,
      rightPct: null,
      topPct: null,
      bottomPct: null,
      horizontalRatio: null,
      verticalRatio: null,
      confidence: 0,
      reason: 'The detected artwork area looks wrong for this card. Measurement skipped rather than risk an invented number.',
      debug: innerBoxDebug(innerBox, scanRows, scanCols),
    };
  }

  const leftBorder = innerBox.x0;
  const rightBorder = width - 1 - innerBox.x1;
  const topBorder = innerBox.y0;
  const bottomBorder = height - 1 - innerBox.y1;

  const horizontalTotal = leftBorder + rightBorder;
  const verticalTotal = topBorder + bottomBorder;
  const leftPct = pct(leftBorder, horizontalTotal);
  const rightPct = pct(rightBorder, horizontalTotal);
  const topPct = pct(topBorder, verticalTotal);
  const bottomPct = pct(bottomBorder, verticalTotal);

  // Confidence from scan agreement: how tightly the per-scan edges cluster.
  const agreement = (arr: number[]) => {
    if (arr.length < need) return 0;
    const m = median(arr);
    const maxDev = Math.max(...arr.map((v) => Math.abs(v - m)));
    return Math.max(0, 1 - maxDev / (maxBorderPx / 2));
  };
  const confidence = Math.max(
    0,
    Math.min(
      1,
      (agreement(leftEdges) +
        agreement(rightEdges) +
        agreement(topEdges) +
        agreement(bottomEdges)) /
        4
    )
  );

  return {
    status: 'measured',
    leftPct,
    rightPct,
    topPct,
    bottomPct,
    horizontalRatio: `${Math.round(leftPct)}/${Math.round(rightPct)}`,
    verticalRatio: `${Math.round(topPct)}/${Math.round(bottomPct)}`,
    confidence,
    debug: {
      innerBox: { x0: innerBox.x0, y0: innerBox.y0, x1: innerBox.x1, y1: innerBox.y1 },
      scanRows,
      scanCols,
    },
  };
}

function innerBoxDebug(
  box: { x0: number | null; y0: number | null; x1: number | null; y1: number | null },
  scanRows: number[],
  scanCols: number[]
) {
  return {
    innerBox: { x0: box.x0 ?? -1, y0: box.y0 ?? -1, x1: box.x1 ?? -1, y1: box.y1 ?? -1 },
    scanRows,
    scanCols,
  };
}

function median(arr: number[]): number {
  const s = [...arr].sort((a, b) => a - b);
  return s[(s.length / 2) | 0];
}

function pct(part: number, total: number): number {
  if (total <= 0) return 50;
  return Math.round((part / total) * 1000) / 10;
}
