import type { Finish, PhotoInput } from '@/types';
import { catalogueAssetUrl } from '@/lib/tcgdex';

// Keep enough pixels for the tiny collector number and copyright text. Phone
// photos are often 4000+ px; 2400 px keeps a card about 1000 px wide, where
// OCR can read the small number reliably.
const MAX_PHOTO_SIDE = 2400;
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

export interface FinishHint {
  finish: Finish;
  note: string;
}

export interface PreparedPhoto {
  crop: HTMLCanvasElement;
  top: HTMLCanvasElement;
  /** Tighter title crop for the Japanese OCR pass, which needs less decoration around the title. */
  japaneseTitle: HTMLCanvasElement;
  bottom: HTMLCanvasElement;
  /** Enlarged primary collector-number zone (bottom-left, modern cards). */
  numberZones: HTMLCanvasElement[];
  /** Tight digit-only crops read with a digits+slash whitelist when normal number reads fail. */
  digitNumberZones: HTMLCanvasElement[];
  /** Tighter enhanced title crops, created only when the wide title read is weak. */
  prepareTitleZones: () => HTMLCanvasElement[];
  /** Wider fallback number zones, created only when the primary number read fails. */
  prepareFallbackNumberZones: () => HTMLCanvasElement[];
  finishHint: FinishHint | null;
  debug: string[];
}

function makeCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  return canvas;
}

function get2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Your browser could not create a canvas for image processing.');
  return ctx;
}

export function loadImage(src: string, crossOrigin = true): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    if (crossOrigin) image.crossOrigin = 'anonymous';
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('The image could not be loaded.'));
    image.src = src;
  });
}

export async function dataUrlToCanvas(dataUrl: string): Promise<HTMLCanvasElement> {
  const image = await loadImage(dataUrl, false);
  const canvas = makeCanvas(image.naturalWidth, image.naturalHeight);
  get2d(canvas).drawImage(image, 0, 0);
  return canvas;
}

function sourceToCanvas(
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  targetWidth?: number,
  targetHeight?: number
): HTMLCanvasElement {
  const width = targetWidth ?? sourceWidth;
  const height = targetHeight ?? sourceHeight;
  const canvas = makeCanvas(width, height);
  const ctx = get2d(canvas);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, sourceWidth, sourceHeight, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/** Read an uploaded image, honour EXIF orientation and cap the long side at 1600 px. */
export async function fileToPhoto(file: File): Promise<PhotoInput> {
  if (!file.type.startsWith('image/')) {
    throw new Error('That file is not an image. Choose a JPG, PNG, WebP or HEIC photo.');
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new Error('That image is larger than 25 MB. Choose a smaller photo.');
  }

  try {
    if ('createImageBitmap' in window) {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      const originalWidth = bitmap.width;
      const originalHeight = bitmap.height;
      const scale = Math.min(1, MAX_PHOTO_SIDE / Math.max(originalWidth, originalHeight));
      const width = Math.round(originalWidth * scale);
      const height = Math.round(originalHeight * scale);
      const canvas = makeCanvas(width, height);
      get2d(canvas).drawImage(bitmap, 0, 0, width, height);
      bitmap.close();
      // Keep uploads lossless: JPEG conversion adds artefacts that can change
      // a collector number (006 -> 206) before OCR reads it.
      return {
        dataUrl: canvas.toDataURL('image/png'),
        width,
        height,
        originalWidth,
        originalHeight,
        orientation: width > height ? 'landscape' : height > width ? 'portrait' : 'square',
        captureMethod: 'file-bitmap',
      };
    }
  } catch {
    // Fall through to the <img> loader below.
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const image = await loadImage(objectUrl, false);
    const originalWidth = image.naturalWidth;
    const originalHeight = image.naturalHeight;
    const scale = Math.min(1, MAX_PHOTO_SIDE / Math.max(originalWidth, originalHeight));
    const width = Math.round(originalWidth * scale);
    const height = Math.round(originalHeight * scale);
    const canvas = makeCanvas(width, height);
    get2d(canvas).drawImage(image, 0, 0, width, height);
    return {
      dataUrl: canvas.toDataURL('image/png'),
      width,
      height,
      originalWidth,
      originalHeight,
      orientation: width > height ? 'landscape' : height > width ? 'portrait' : 'square',
      captureMethod: 'file-img',
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/** Capture one video frame into a downscaled canvas (no JPEG encode/decode round trip). */
export function captureVideoCanvas(video: HTMLVideoElement, maxSide: number = MAX_PHOTO_SIDE): HTMLCanvasElement {
  if (!video.videoWidth || !video.videoHeight) throw new Error('The camera has not produced a frame yet.');
  const scale = Math.min(1, maxSide / Math.max(video.videoWidth, video.videoHeight));
  const width = Math.round(video.videoWidth * scale);
  const height = Math.round(video.videoHeight * scale);
  const canvas = makeCanvas(width, height);
  get2d(canvas).drawImage(video, 0, 0, width, height);
  return canvas;
}

/** Capture one video frame into a downscaled JPEG data URL. */
export function captureVideoFrame(video: HTMLVideoElement): PhotoInput {
  const canvas = captureVideoCanvas(video);
  return { dataUrl: canvas.toDataURL('image/jpeg', 0.9), width: canvas.width, height: canvas.height };
}

interface CropBox {
  x: number;
  y: number;
  width: number;
  height: number;
  detected: boolean;
}

function fallbackCrop(width: number, height: number): CropBox {
  const aspect = width / height;
  if (aspect >= 0.58 && aspect <= 0.84) {
    return { x: 0, y: 0, width, height, detected: false };
  }
  const cropHeight = Math.round(height * 0.84);
  const cropWidth = Math.round(cropHeight * 0.716);
  return {
    x: Math.round((width - cropWidth) / 2),
    y: Math.round((height - cropHeight) / 2),
    width: cropWidth,
    height: cropHeight,
    detected: false,
  };
}

/**
 * Find the card in a photo by separating the largest card-like object from the
 * plain background. If that is not reliable, fall back to a centred 63:88 crop.
 */
function locateCard(canvas: HTMLCanvasElement): CropBox {
  const fullWidth = canvas.width;
  const fullHeight = canvas.height;
  const workScale = Math.min(1, 220 / Math.max(fullWidth, fullHeight));
  const w = Math.max(20, Math.round(fullWidth * workScale));
  const h = Math.max(20, Math.round(fullHeight * workScale));
  const work = sourceToCanvas(canvas, fullWidth, fullHeight, w, h);
  const data = get2d(work).getImageData(0, 0, w, h).data;

  // Background colour = median of pixels on the outer border.
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];
  const border = (x: number, y: number) => {
    const i = (y * w + x) * 4;
    rs.push(data[i]);
    gs.push(data[i + 1]);
    bs.push(data[i + 2]);
  };
  for (let x = 0; x < w; x++) {
    border(x, 0);
    border(x, h - 1);
  }
  for (let y = 1; y < h - 1; y++) {
    border(0, y);
    border(w - 1, y);
  }
  const median = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)] ?? 0;
  };
  const bgR = median(rs);
  const bgG = median(gs);
  const bgB = median(bs);

  const mask = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < w * h; i++, p += 4) {
    const dr = data[p] - bgR;
    const dg = data[p + 1] - bgG;
    const db = data[p + 2] - bgB;
    // Colour distance, not just brightness: works on wood, cloth and dark desks.
    if (Math.sqrt(dr * dr + dg * dg + db * db) > 68) mask[i] = 1;
  }

  const labels = new Int32Array(w * h);
  let nextLabel = 0;
  let best: { pixels: number; minX: number; maxX: number; minY: number; maxY: number } | null = null;
  const stack = new Int32Array(w * h);

  for (let start = 0; start < w * h; start++) {
    if (!mask[start] || labels[start]) continue;
    nextLabel++;
    let sp = 0;
    stack[sp++] = start;
    labels[start] = nextLabel;
    let pixels = 0;
    let minX = w;
    let maxX = -1;
    let minY = h;
    let maxY = -1;
    while (sp > 0) {
      const idx = stack[--sp];
      const x = idx % w;
      const y = (idx / w) | 0;
      pixels++;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (x > 0 && mask[idx - 1] && !labels[idx - 1]) {
        labels[idx - 1] = nextLabel;
        stack[sp++] = idx - 1;
      }
      if (x < w - 1 && mask[idx + 1] && !labels[idx + 1]) {
        labels[idx + 1] = nextLabel;
        stack[sp++] = idx + 1;
      }
      if (y > 0 && mask[idx - w] && !labels[idx - w]) {
        labels[idx - w] = nextLabel;
        stack[sp++] = idx - w;
      }
      if (y < h - 1 && mask[idx + w] && !labels[idx + w]) {
        labels[idx + w] = nextLabel;
        stack[sp++] = idx + w;
      }
    }
    if (!best || pixels > best.pixels) best = { pixels, minX, maxX, minY, maxY };
  }

  if (best) {
    const bw = best.maxX - best.minX + 1;
    const bh = best.maxY - best.minY + 1;
    const areaFraction = (bw * bh) / (w * h);
    const aspect = bw / bh;
    const borderTouches =
      (best.minX <= 1 ? 1 : 0) +
      (best.minY <= 1 ? 1 : 0) +
      (best.maxX >= w - 2 ? 1 : 0) +
      (best.maxY >= h - 2 ? 1 : 0);
    // A card that fills the photo (or a scan) can break into a component that
    // touches three sides and cuts off a strip of the card. Do not trust it;
    // the centred fallback keeps the whole card, including the number line.
    if (borderTouches <= 2 && areaFraction >= 0.14 && areaFraction <= 0.9 && aspect >= 0.48 && aspect <= 0.98) {
      const scaleX = fullWidth / w;
      const scaleY = fullHeight / h;
      const pad = 0.012;
      const x = Math.max(0, Math.floor((best.minX - bw * pad) * scaleX));
      const y = Math.max(0, Math.floor((best.minY - bh * pad) * scaleY));
      const x2 = Math.min(fullWidth, Math.ceil((best.maxX + 1 + bw * pad) * scaleX));
      const y2 = Math.min(fullHeight, Math.ceil((best.maxY + 1 + bh * pad) * scaleY));
      return { x, y, width: x2 - x, height: y2 - y, detected: true };
    }
  }

  return fallbackCrop(fullWidth, fullHeight);
}

/** Make a small light-on-dark collector number easier for OCR: grayscale and contrast stretch. */
function enhanceNumberZone(canvas: HTMLCanvasElement): HTMLCanvasElement {
  const ctx = get2d(canvas);
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const data = image.data;
  const pixels = canvas.width * canvas.height;
  // Clip a small share of extreme pixels so foil glare or a dark card edge
  // does not flatten the contrast of the tiny number (important in low light).
  const histogram = new Uint32Array(256);
  for (let i = 0; i < data.length; i += 4) {
    const luma = Math.round(0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]);
    histogram[Math.max(0, Math.min(255, luma))]++;
  }
  const percentile = (fraction: number) => {
    const target = pixels * fraction;
    let seen = 0;
    for (let value = 0; value < 256; value++) {
      seen += histogram[value];
      if (seen >= target) return value;
    }
    return 255;
  };
  const min = percentile(0.02);
  const max = percentile(0.98);
  const range = max - min;
  if (range >= 16) {
    for (let i = 0; i < data.length; i += 4) {
      const luma = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
      const normalized = (luma - min) / range;
      // Keep light text light; Tesseract reads light-on-dark collector numbers
      // better without inversion when the card has dark foil around them.
      const value = Math.round(Math.max(0, Math.min(1, normalized)) * 255);
      data[i] = value;
      data[i + 1] = value;
      data[i + 2] = value;
    }
    ctx.putImageData(image, 0, 0);
  }
  return canvas;
}

/**
 * Binarise a small zone around its dark text. Vintage bottom-right numbers sit
 * on coloured (red/blue) backgrounds where grayscale contrast is weak; a dark
 * cut-off keeps the digits while removing the background tint.
 */
function enhanceDarkNumberZone(canvas: HTMLCanvasElement): HTMLCanvasElement {
  const ctx = get2d(canvas);
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const data = image.data;
  let sum = 0;
  for (let i = 0; i < data.length; i += 4) {
    sum += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
  }
  const threshold = (sum / (data.length / 4)) * 0.68;
  for (let i = 0; i < data.length; i += 4) {
    const luma = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    const value = luma < threshold ? 0 : 255;
    data[i] = value;
    data[i + 1] = value;
    data[i + 2] = value;
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

/** Stretch contrast on a small zone. Invert when the card uses light text on a dark or busy background. */
function enhanceContrastZone(canvas: HTMLCanvasElement, invert: boolean): HTMLCanvasElement {
  const ctx = get2d(canvas);
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const data = image.data;
  let min = 255;
  let max = 0;
  for (let i = 0; i < data.length; i += 4) {
    const luma = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    if (luma < min) min = luma;
    if (luma > max) max = luma;
  }
  const range = max - min;
  if (range >= 12) {
    for (let i = 0; i < data.length; i += 4) {
      const luma = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
      let value = Math.round(((luma - min) / range) * 255);
      if (invert) value = 255 - value;
      data[i] = value;
      data[i + 1] = value;
      data[i + 2] = value;
    }
    ctx.putImageData(image, 0, 0);
  }
  return canvas;
}

function cropRegion(
  card: HTMLCanvasElement,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  targetWidth: number
): HTMLCanvasElement {
  const sx = Math.round(card.width * x0);
  const sy = Math.round(card.height * y0);
  const sw = Math.max(1, Math.round(card.width * (x1 - x0)));
  const sh = Math.max(1, Math.round(card.height * (y1 - y0)));
  const outW = Math.min(2000, Math.max(targetWidth, Math.round(sw * 1.15)));
  const outH = Math.round((outW * sh) / sw);
  const canvas = makeCanvas(outW, outH);
  const ctx = get2d(canvas);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(card, sx, sy, sw, sh, 0, 0, outW, outH);
  return canvas;
}

/**
 * Rough visual hint for foil finish. Lighting can fake or hide foil, so the UI
 * shows this as a hint only and never auto-selects a finish from it.
 */
function analyseFinishHint(card: HTMLCanvasElement): FinishHint | null {
  const w = 180;
  const h = Math.round((w * card.height) / card.width);
  const small = sourceToCanvas(card, card.width, card.height, w, h);
  const data = get2d(small).getImageData(0, 0, w, h).data;

  const isSheen = (r: number, g: number, b: number) => {
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    return max >= 242 && max - min <= 48;
  };

  let artTotal = 0;
  let artSheen = 0;
  let frameTotal = 0;
  let frameSheen = 0;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const nx = x / w;
      const ny = y / h;
      const i = (y * w + x) * 4;
      const sheen = isSheen(data[i], data[i + 1], data[i + 2]);
      const inArt = nx >= 0.16 && nx <= 0.84 && ny >= 0.17 && ny <= 0.54;
      const inFrame =
        ((nx >= 0.035 && nx <= 0.095) || (nx >= 0.905 && nx <= 0.965)) && ny >= 0.15 && ny <= 0.9;
      if (inArt) {
        artTotal++;
        if (sheen) artSheen++;
      } else if (inFrame) {
        frameTotal++;
        if (sheen) frameSheen++;
      }
    }
  }

  const artFraction = artTotal ? artSheen / artTotal : 0;
  const frameFraction = frameTotal ? frameSheen / frameTotal : 0;

  if (frameFraction >= 0.075 && frameFraction > artFraction * 1.8) {
    return {
      finish: 'reverse',
      note: 'The photo shows more bright glare on the border than on the artwork. That can mean Reverse Holo, but lighting can mislead. Check it.',
    };
  }
  if (artFraction >= 0.075 && artFraction > frameFraction * 1.8) {
    return {
      finish: 'holo',
      note: 'The photo shows more bright glare on the artwork than on the border. That can mean Holo, but lighting can mislead. Check it.',
    };
  }
  return null;
}

/** Lightweight finish hint for multi-card crops that do not need PreparedPhoto zones. */
export function finishHintForCard(card: HTMLCanvasElement): FinishHint | null {
  return analyseFinishHint(card);
}

/**
 * Crop the card and the two OCR strips once, so OCR and matching use the same
 * pixels. Extra title and number fallback zones are prepared lazily: a normal
 * scan never pays for image processing it does not need.
 */
export async function preparePhoto(dataUrl: string): Promise<PreparedPhoto> {
  const source = await dataUrlToCanvas(dataUrl);
  const box = locateCard(source);

  const cropWidth = Math.max(320, Math.min(1000, Math.round(box.width)));
  const cropHeight = Math.round((cropWidth * box.height) / box.width);
  const crop = makeCanvas(cropWidth, cropHeight);
  get2d(crop).drawImage(source, box.x, box.y, box.width, box.height, 0, 0, cropWidth, cropHeight);
  return prepareCardCanvas(crop, source, [
    `CROP=${box.detected ? 'detected' : 'fallback'}`,
    `CROP_BOX=${box.x},${box.y},${box.width}x${box.height}`,
  ]);
}

/**
 * Dark or strongly tinted photos (a card in a dim display, blue shelf light)
 * lose text contrast in OCR. Stretch luma to the full range on a copy used
 * only for OCR when the crop is dark or flat; the artwork/similarity pass and
 * the finish hint still use the original pixels.
 */
function normaliseOcrLighting(crop: HTMLCanvasElement): HTMLCanvasElement {
  const ctx = get2d(crop);
  const image = ctx.getImageData(0, 0, crop.width, crop.height);
  const data = image.data;
  const pixelCount = data.length / 4;
  const histogram = new Uint32Array(256);
  let sum = 0;
  for (let i = 0; i < data.length; i += 4) {
    const luma = Math.round(0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]);
    histogram[luma]++;
    sum += luma;
  }
  const mean = sum / pixelCount;
  const percentile = (fraction: number) => {
    const target = pixelCount * fraction;
    let acc = 0;
    for (let value = 0; value < 256; value++) {
      acc += histogram[value];
      if (acc >= target) return value;
    }
    return 255;
  };
  const low = percentile(0.02);
  const high = percentile(0.98);
  // Normal lighting or strong contrast: nothing to correct.
  if (mean >= 105 && high - low >= 140) return crop;
  const range = Math.max(24, high - low);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = Math.max(0, Math.min(255, ((data[i] - low) / range) * 255));
    data[i + 1] = Math.max(0, Math.min(255, ((data[i + 1] - low) / range) * 255));
    data[i + 2] = Math.max(0, Math.min(255, ((data[i + 2] - low) / range) * 255));
  }
  ctx.putImageData(image, 0, 0);
  return crop;
}

/**
 * Pass 2: build every OCR zone and enhancement from one already-cropped,
 * upright card. Used by the single-photo multi-card engine after perspective
 * correction, and by the existing single-card scanner.
 */
export function prepareCardCanvas(
  crop: HTMLCanvasElement,
  source: HTMLCanvasElement = crop,
  debugExtra: string[] = []
): PreparedPhoto {
  // OCR strips read a contrast-normalised copy of the crop. Artwork and finish
  // still use the original crop pixels.
  const ocrCrop = normaliseOcrLighting(crop);
  // Real photos of cards in a hand or a plastic case often include a margin
  // around the card face. The title can sit anywhere in the top quarter, so the
  // band is wide instead of a thin strip that cuts the letters in half.
  const top = cropRegion(ocrCrop, 0.02, 0.012, 0.98, 0.235, 1200);
  // Japanese titles sit in the left-centre of the top band. A tighter crop around
  // the name reads far better than the full top band, and is rendered at a size
  // Tesseract's Japanese model handles. It still leaves room for a photo margin.
  const japaneseTitle = cropRegion(ocrCrop, 0.06, 0.03, 0.88, 0.2, 1000);
  const bottom = cropRegion(ocrCrop, 0.01, 0.75, 0.99, 0.995, 1400);
  // Collector numbers appear bottom-left on modern cards and bottom-right on
  // vintage cards. On a photographed card the number line can sit anywhere from
  // about 82% to 99% of the crop height, depending on the case or photo margin.
  // Wider fallback zones are only built and read when these primary reads fail.
  const NUMBER_ZONE_WIDTH = 1600;
  const numberZones = [
    // Modern bottom-left zone, including a possible bottom margin.
    enhanceNumberZone(cropRegion(ocrCrop, 0.0, 0.88, 0.55, 0.995, NUMBER_ZONE_WIDTH)),
    // Bottom-right zone (vintage or margin-shifted cards).
    enhanceNumberZone(cropRegion(ocrCrop, 0.5, 0.8, 0.995, 0.995, NUMBER_ZONE_WIDTH)),
  ];
  const digitNumberZones = [
    enhanceNumberZone(cropRegion(ocrCrop, 0.0, 0.86, 0.55, 0.995, 1600)),
    enhanceNumberZone(cropRegion(ocrCrop, 0.5, 0.8, 0.995, 0.995, 1600)),
  ];

  let titleZonesCache: HTMLCanvasElement[] | null = null;
  const prepareTitleZones = () => {
    if (titleZonesCache) return titleZonesCache;
    // Full-art titles are outlined text over busy artwork. A tight raw-colour
    // crop reads best; grayscale and inverted copies give OCR a second chance
    // when glare or a dark photo hides the title.
    titleZonesCache = [
      cropRegion(ocrCrop, 0.04, 0.025, 0.92, 0.11, 1500),
      enhanceContrastZone(cropRegion(ocrCrop, 0.04, 0.025, 0.92, 0.11, 1500), false),
    ];
    return titleZonesCache;
  };

  let fallbackNumberZonesCache: HTMLCanvasElement[] | null = null;
  const prepareFallbackNumberZones = () => {
    if (fallbackNumberZonesCache) return fallbackNumberZonesCache;
    // Collector numbers live in the bottom-left (modern) or bottom-right (vintage) corner.
    fallbackNumberZonesCache = [
      // Tightened left zone inside the lower band.
      enhanceNumberZone(cropRegion(ocrCrop, 0.04, 0.92, 0.45, 0.995, NUMBER_ZONE_WIDTH)),
      // Binarised dark text for vintage numbers on strong colours.
      enhanceDarkNumberZone(cropRegion(ocrCrop, 0.55, 0.835, 0.995, 0.93, 1200)),
      enhanceNumberZone(cropRegion(ocrCrop, 0.55, 0.9, 0.995, 0.995, NUMBER_ZONE_WIDTH)),
      // Last resort: read the bottom of the original photo. For a flat upload
      // whose detected crop ends a few pixels above the border, this still
      // contains the full collector number line.
      enhanceNumberZone(cropRegion(source, 0.08, 0.9, 0.45, 1, NUMBER_ZONE_WIDTH)),
    ];
    return fallbackNumberZonesCache;
  };

  return {
    crop,
    top,
    japaneseTitle,
    bottom,
    numberZones,
    digitNumberZones,
    prepareTitleZones,
    prepareFallbackNumberZones,
    finishHint: analyseFinishHint(crop),
    debug: [
      ...debugExtra,
      `PREPARED=${crop.width}x${crop.height}`,
      `ZONES=top:${top.width}x${top.height},bottom:${bottom.width}x${bottom.height},number:${numberZones[0]?.width ?? 0}x${numberZones[0]?.height ?? 0}`,
    ],
  };
}

interface ImageFeatures {
  rgb: number[];
  gradient: number[];
  /** Artwork-only region: less sensitive to border colour and set layout. */
  artRgb: number[];
  artGradient: number[];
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
  const canvas = makeCanvas(cols, rows);
  const ctx = get2d(canvas);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, cols, rows);
  const data = ctx.getImageData(0, 0, cols, rows).data;
  const rgb: number[] = [];
  const lum: number[] = [];
  for (let i = 0; i < data.length; i += 4) {
    rgb.push(data[i] / 255, data[i + 1] / 255, data[i + 2] / 255);
    lum.push((0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255);
  }
  // Edge structure helps separate cards with a similar colour palette.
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

function gridFeatures(source: CanvasImageSource, width: number, height: number): ImageFeatures {
  const full = gridFromRegion(source, 0, 0, width, height, 16, 22);
  // Compare the illustration window as well as the whole card. Two cards with
  // similar names, or full-art reprints, differ mostly in this region.
  const artX = Math.round(width * 0.11);
  const artY = Math.round(height * 0.145);
  const artW = Math.max(1, Math.round(width * (0.89 - 0.11)));
  const artH = Math.max(1, Math.round(height * (0.585 - 0.145)));
  const art = gridFromRegion(source, artX, artY, artW, artH, 12, 12);
  return { ...full, artRgb: art.rgb, artGradient: art.gradient };
}

function pearson(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  const n = a.length;
  let meanA = 0;
  let meanB = 0;
  for (let i = 0; i < n; i++) {
    meanA += a[i];
    meanB += b[i];
  }
  meanA /= n;
  meanB /= n;
  let cov = 0;
  let varA = 0;
  let varB = 0;
  for (let i = 0; i < n; i++) {
    const da = a[i] - meanA;
    const db = b[i] - meanB;
    cov += da * db;
    varA += da * da;
    varB += db * db;
  }
  if (varA === 0 || varB === 0) return 0;
  return cov / Math.sqrt(varA * varB);
}

const cropFeatureCache = new WeakMap<HTMLCanvasElement, ImageFeatures[]>();
const referenceFeatureCache = new Map<string, Promise<ImageFeatures | null>>();

/**
 * Features of many inset boxes of the photo crop. A photographed card often has
 * a margin of hand, case or table around the card face inside the detected
 * crop; comparing several inset copies of the card area finds the alignment
 * that matches the catalogue card, so artwork ranking still works on real photos.
 */
function cropFeatures(crop: HTMLCanvasElement): ImageFeatures[] {
  const cached = cropFeatureCache.get(crop);
  if (cached) return cached;
  const variants: ImageFeatures[] = [];
  const insets = [0, 0.035, 0.07, 0.105, 0.14];
  const shifts = [0, -0.025, 0.025];
  for (const inset of insets) {
    for (const shiftX of inset === 0 ? [0] : shifts) {
      for (const shiftY of inset === 0 ? [0] : shifts) {
        const x0 = (inset + shiftX) * crop.width;
        const y0 = (inset + shiftY) * crop.height;
        const bw = crop.width * (1 - 2 * inset);
        const bh = crop.height * (1 - 2 * inset);
        if (bw < crop.width * 0.6 || bh < crop.height * 0.6) continue;
        const full = gridFromRegion(crop, x0, y0, bw, bh, 16, 22);
        const artX = x0 + bw * 0.11;
        const artY = y0 + bh * 0.145;
        const artW = Math.max(1, bw * (0.89 - 0.11));
        const artH = Math.max(1, bh * (0.585 - 0.145));
        const art = gridFromRegion(crop, artX, artY, artW, artH, 12, 12);
        variants.push({ ...full, artRgb: art.rgb, artGradient: art.gradient });
      }
    }
  }
  cropFeatureCache.set(crop, variants);
  return variants;
}

function referenceFeatures(imageBase: string): Promise<ImageFeatures | null> {
  const cached = referenceFeatureCache.get(imageBase);
  if (cached) return cached;
  const low = catalogueAssetUrl(imageBase, 'low');
  const high = catalogueAssetUrl(imageBase, 'high');
  const promise = (async () => {
    // Some newer cards have no low.webp asset. Fall back to high.webp instead
    // of throwing away the artwork signal for those cards.
    for (const url of [low, high]) {
      if (!url) continue;
      try {
        const image = await loadImage(url, true);
        return gridFeatures(image, image.naturalWidth, image.naturalHeight);
      } catch {
        // Try the next size.
      }
    }
    return null;
  })();
  referenceFeatureCache.set(imageBase, promise);
  return promise;
}

/**
 * Artwork similarity (0..1): colour correlation plus edge-structure correlation.
 * Colour alone can confuse full-art cards with a similar palette; the gradient
 * term rewards the same layout of bright and dark shapes. Crop features are
 * computed once per photo and catalogue artwork is cached across candidates.
 */
export async function imageSimilarity(crop: HTMLCanvasElement, imageBase: string | null): Promise<number | null> {
  if (!imageBase) return null;
  try {
    const variants = cropFeatures(crop);
    const b = await referenceFeatures(imageBase);
    if (!b) return null;
    let best = 0;
    for (const a of variants) {
      const color = pearson(a.rgb, b.rgb);
      const edges = pearson(a.gradient, b.gradient);
      const fullScore = 0.65 * color + 0.35 * edges;
      const artColor = pearson(a.artRgb, b.artRgb);
      const artEdges = pearson(a.artGradient, b.artGradient);
      const artScore = 0.7 * artColor + 0.3 * artEdges;
      // Artwork region carries most of the visual identity; the full-card layout
      // resolves full-art / border variants that reuse the same illustration.
      best = Math.max(best, 0.45 * fullScore + 0.55 * artScore);
    }
    return Math.max(0, Math.min(1, best));
  } catch {
    return null;
  }
}
