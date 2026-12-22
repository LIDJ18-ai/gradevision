/**
 * Build the local expansion-symbol reference library from verified TCGdex
 * symbol images.
 *
 * Output: public/symbol-library-en.json
 * Each entry stores:
 *   - setId, name, abbreviation, serie (from public/set-index-en.json)
 *   - sourceUrl (TCGdex symbol image used)
 *   - aspect (ink bounding-box width / height)
 *   - mask16: base64 of 32 bytes (16x16 bits, 1 = ink)
 *   - inkRatio: ink pixels inside the 16x16 mask
 *
 * Run: node scripts/build-symbol-library.mjs
 */
import fs from 'node:fs/promises';
import zlib from 'node:zlib';

const INDEX_PATH = 'public/set-index-en.json';
const OUTPUT_PATH = 'public/symbol-library-en.json';
const MASK_SIZE = 16;

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/** Decode an 8-bit non-interlaced PNG to RGBA bytes. */
function decodePng(buffer) {
  const signature = buffer.subarray(0, 8);
  if (signature.toString('hex') !== '89504e470d0a1a0a') throw new Error('Not a PNG file.');
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let palette = null;
  let transparency = null;
  const idat = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'PLTE') {
      palette = data;
    } else if (type === 'tRNS') {
      transparency = data;
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
  }
  if (interlace !== 0) throw new Error(`Unsupported PNG (interlace ${interlace}).`);
  if (![1, 2, 4, 8].includes(bitDepth)) throw new Error(`Unsupported PNG depth ${bitDepth}.`);
  const channels = colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 3 ? 1 : colorType === 4 ? 2 : colorType === 6 ? 4 : 0;
  if (!channels) throw new Error(`Unsupported PNG color type ${colorType}.`);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const bitsPerPixel = channels * bitDepth;
  const stride = Math.ceil((width * bitsPerPixel) / 8);
  const filterBytes = Math.max(1, Math.ceil(bitsPerPixel / 8));
  const pixels = new Uint8Array(height * stride);
  let pos = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[pos++];
    const outRow = y * stride;
    for (let x = 0; x < stride; x++) {
      const rawByte = raw[pos++];
      const left = x >= filterBytes ? pixels[outRow + x - filterBytes] : 0;
      const up = y > 0 ? pixels[outRow - stride + x] : 0;
      const upLeft = y > 0 && x >= filterBytes ? pixels[outRow - stride + x - filterBytes] : 0;
      let value;
      if (filter === 0) value = rawByte;
      else if (filter === 1) value = rawByte + left;
      else if (filter === 2) value = rawByte + up;
      else if (filter === 3) value = rawByte + ((left + up) >> 1);
      else if (filter === 4) value = rawByte + paeth(left, up, upLeft);
      else throw new Error(`Unknown PNG filter ${filter}.`);
      pixels[outRow + x] = value & 0xff;
    }
  }
  const sample = (pixelIndex, channel) => {
    const bitIndex = pixelIndex * bitsPerPixel + channel * bitDepth;
    if (bitDepth === 8) return pixels[bitIndex >> 3];
    const byte = pixels[bitIndex >> 3];
    const shift = 8 - bitDepth - (bitIndex & 7);
    return (byte >> shift) & ((1 << bitDepth) - 1);
  };
  const scale = (value) => Math.round((value * 255) / ((1 << bitDepth) - 1));
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    let r;
    let g;
    let b;
    let a = 255;
    if (colorType === 6) {
      r = sample(i, 0);
      g = sample(i, 1);
      b = sample(i, 2);
      a = sample(i, 3);
    } else if (colorType === 2) {
      r = scale(sample(i, 0));
      g = scale(sample(i, 1));
      b = scale(sample(i, 2));
    } else if (colorType === 0) {
      r = g = b = scale(sample(i, 0));
    } else if (colorType === 4) {
      r = g = b = scale(sample(i, 0));
      a = scale(sample(i, 1));
    } else if (colorType === 3) {
      const index = sample(i, 0);
      r = palette?.[index * 3] ?? 0;
      g = palette?.[index * 3 + 1] ?? 0;
      b = palette?.[index * 3 + 2] ?? 0;
      if (transparency && index < transparency.length) a = transparency[index];
    }
    rgba[i * 4] = r;
    rgba[i * 4 + 1] = g;
    rgba[i * 4 + 2] = b;
    rgba[i * 4 + 3] = a;
  }
  return { width, height, rgba };
}

function encodeMask(rgba, width, height) {
  const ink = new Uint8Array(width * height);
  for (let i = 0; i < width * height; i++) {
    const a = rgba[i * 4 + 3] / 255;
    const luma = (0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2]) / 255;
    // Reference symbols are dark ink on transparent background. Some sets
    // use a white symbol with a dark outline, so keep any clearly opaque pixel
    // that differs from a fully transparent background.
    ink[i] = a >= 0.45 && luma < 0.82 ? 1 : 0;
  }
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
  const bw = maxX - minX + 1;
  const bh = maxY - minY + 1;
  const bytes = new Uint8Array((MASK_SIZE * MASK_SIZE) / 8);
  let inkCount = 0;
  for (let r = 0; r < MASK_SIZE; r++) {
    for (let c = 0; c < MASK_SIZE; c++) {
      const x0 = minX + Math.floor((c * bw) / MASK_SIZE);
      const x1 = minX + Math.max(Math.floor((c * bw) / MASK_SIZE) + 1, Math.ceil(((c + 1) * bw) / MASK_SIZE));
      const y0 = minY + Math.floor((r * bh) / MASK_SIZE);
      const y1 = minY + Math.max(Math.floor((r * bh) / MASK_SIZE) + 1, Math.ceil(((r + 1) * bh) / MASK_SIZE));
      let sum = 0;
      let count = 0;
      for (let y = y0; y < Math.min(y1, maxY + 1); y++) {
        for (let x = x0; x < Math.min(x1, maxX + 1); x++) {
          sum += ink[y * width + x];
          count++;
        }
      }
      const on = count > 0 && sum / count >= 0.42;
      if (on) {
        const bit = r * MASK_SIZE + c;
        bytes[bit >> 3] |= 1 << (bit & 7);
        inkCount++;
      }
    }
  }
  return {
    aspect: Number((bw / bh).toFixed(3)),
    inkRatio: Number((inkCount / (MASK_SIZE * MASK_SIZE)).toFixed(3)),
    mask16: Buffer.from(bytes).toString('base64'),
  };
}

async function fetchBuffer(url, tries = 3) {
  let lastError;
  for (let attempt = 0; attempt < tries; attempt++) {
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return Buffer.from(await response.arrayBuffer());
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 300 * (attempt + 1)));
    }
  }
  throw lastError;
}

const index = JSON.parse(await fs.readFile(INDEX_PATH, 'utf8'));
const sets = index.sets ?? [];
const entries = [];
const failed = [];
let done = 0;
for (const set of sets) {
  if (!set.symbol) {
    failed.push({ setId: set.id, reason: 'no symbol URL in TCGdex index' });
    continue;
  }
  const url = set.symbol.endsWith('.png') ? set.symbol : `${set.symbol}.png`;
  try {
    const buffer = await fetchBuffer(url);
    const png = decodePng(buffer);
    const mask = encodeMask(png.rgba, png.width, png.height);
    if (!mask) throw new Error('symbol image has no ink');
    entries.push({
      setId: set.id,
      name: set.name,
      abbreviation: set.abbreviation ?? null,
      serie: set.serie ?? null,
      sourceUrl: url,
      sourceWidth: png.width,
      sourceHeight: png.height,
      ...mask,
    });
  } catch (error) {
    failed.push({ setId: set.id, reason: error instanceof Error ? error.message : String(error) });
  }
  done++;
  if (done % 25 === 0) console.log(`processed ${done}/${sets.length}, ok ${entries.length}, failed ${failed.length}`);
}

await fs.writeFile(
  OUTPUT_PATH,
  JSON.stringify({
    version: 1,
    maskSize: MASK_SIZE,
    source: 'TCGdex symbol images (verified set index)',
    builtAt: new Date().toISOString(),
    count: entries.length,
    entries,
    failed,
  })
);
console.log(`wrote ${OUTPUT_PATH}: ${entries.length} symbols, ${failed.length} unavailable`);
if (failed.length > 0) console.log('unavailable:', failed.map((item) => `${item.setId} (${item.reason})`).join('; '));
