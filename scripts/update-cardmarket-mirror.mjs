#!/usr/bin/env node
/**
 * Download the official Cardmarket Pokémon files (game 6), validate their JSON
 * structure, and write a small gzipped static mirror for PokeScan.
 *
 * The S3 files do not send CORS headers, so the browser cannot read them directly.
 * This script runs from the repository or a daily GitHub Actions job and publishes
 * static files under public/cardmarket/.
 *
 * Safety: both official files are downloaded and fully validated before any file is
 * written. New gzipped files use content-based names. They are verified on disk, and
 * only then is manifest.json replaced atomically. A failed download or validation
 * leaves the old manifest and its old files untouched.
 */
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';

const GAME_ID = 6;
const GUIDE_URL = `https://downloads.s3.cardmarket.com/productCatalog/priceGuide/price_guide_${GAME_ID}.json`;
const PRODUCTS_URL = `https://downloads.s3.cardmarket.com/productCatalog/productList/products_singles_${GAME_ID}.json`;
const MIRROR_VERSION = 2;
const MIN_PRICE_ROWS = 10000;
const MIN_PRODUCTS = 10000;
const PRICE_FIELDS = [
  'avg',
  'low',
  'trend',
  'avg1',
  'avg7',
  'avg30',
  'avg-holo',
  'low-holo',
  'trend-holo',
  'avg1-holo',
  'avg7-holo',
  'avg30-holo',
];

const scriptDir = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(scriptDir, '..');
const outArg = process.argv.indexOf('--out-dir');
const outDir = resolve(rootDir, outArg >= 0 ? process.argv[outArg + 1] : 'public/cardmarket');

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function validatePriceGuide(value) {
  if (!isObject(value) || !Array.isArray(value.priceGuides)) {
    throw new Error('price_guide_6.json: priceGuides array is missing.');
  }
  if (typeof value.createdAt !== 'string' || !value.createdAt) {
    throw new Error('price_guide_6.json: createdAt is missing.');
  }
  if (value.priceGuides.length < MIN_PRICE_ROWS) {
    throw new Error(`price_guide_6.json: only ${value.priceGuides.length} price rows; expected at least ${MIN_PRICE_ROWS}.`);
  }
  const seen = new Set();
  for (const [index, row] of value.priceGuides.entries()) {
    if (!isObject(row)) throw new Error(`price_guide_6.json: row ${index} is not an object.`);
    if (!Number.isInteger(row.idProduct) || row.idProduct <= 0) {
      throw new Error(`price_guide_6.json: row ${index} has no valid idProduct.`);
    }
    if (seen.has(row.idProduct)) {
      throw new Error(`price_guide_6.json: duplicate idProduct ${row.idProduct}.`);
    }
    seen.add(row.idProduct);
    for (const field of PRICE_FIELDS) {
      const price = row[field];
      if (price === null || price === undefined) continue;
      if (typeof price !== 'number' || !Number.isFinite(price) || price < 0) {
        throw new Error(`price_guide_6.json: product ${row.idProduct} has an invalid ${field} value.`);
      }
    }
  }
  return value.priceGuides.length;
}

function validateProducts(value) {
  if (!isObject(value) || !Array.isArray(value.products)) {
    throw new Error('products_singles_6.json: products array is missing.');
  }
  if (typeof value.createdAt !== 'string' || !value.createdAt) {
    throw new Error('products_singles_6.json: createdAt is missing.');
  }
  if (value.products.length < MIN_PRODUCTS) {
    throw new Error(`products_singles_6.json: only ${value.products.length} products; expected at least ${MIN_PRODUCTS}.`);
  }
  const seen = new Set();
  for (const [index, row] of value.products.entries()) {
    if (!isObject(row)) throw new Error(`products_singles_6.json: row ${index} is not an object.`);
    if (!Number.isInteger(row.idProduct) || row.idProduct <= 0) {
      throw new Error(`products_singles_6.json: row ${index} has no valid idProduct.`);
    }
    if (typeof row.name !== 'string' || !row.name.trim()) {
      throw new Error(`products_singles_6.json: product ${row.idProduct} has no name.`);
    }
    if (seen.has(row.idProduct)) {
      throw new Error(`products_singles_6.json: duplicate idProduct ${row.idProduct}.`);
    }
    seen.add(row.idProduct);
  }
  return value.products.length;
}

function parseJson(buffer, label) {
  try {
    return JSON.parse(buffer.toString('utf8'));
  } catch {
    throw new Error(`${label} is not valid JSON.`);
  }
}

function readVerifiedCount(filePath, kind) {
  let value;
  try {
    value = JSON.parse(gunzipSync(readFileSync(filePath)).toString('utf8'));
  } catch {
    throw new Error(`${filePath} is not a valid gzipped JSON mirror file.`);
  }
  return kind === 'guide' ? validatePriceGuide(value) : validateProducts(value);
}

async function download(url) {
  const response = await fetch(url, {
    headers: { Accept: 'application/json', 'User-Agent': 'PokeScan-static-mirror/2.0' },
  });
  if (!response.ok) throw new Error(`${url} returned HTTP ${response.status}.`);
  const buffer = Buffer.from(await response.arrayBuffer());
  return {
    buffer,
    lastModified: response.headers.get('last-modified'),
    etag: response.headers.get('etag'),
  };
}

function writeAtomic(target, data) {
  mkdirSync(dirname(target), { recursive: true });
  const temporary = `${target}.tmp-${process.pid}`;
  writeFileSync(temporary, data);
  renameSync(temporary, target);
}

function pruneOldMirrorFiles(keepNames) {
  const keep = new Set(keepNames);
  for (const name of readdirSync(outDir)) {
    if (!/^(price_guide_6|products_singles_6)(\.[a-f0-9]+)?\.json\.gz$/.test(name)) continue;
    if (keep.has(name)) continue;
    try {
      unlinkSync(join(outDir, name));
    } catch {
      // An old file that cannot be removed is harmless. The manifest no longer points to it.
    }
  }
}

async function main() {
  console.log('Downloading official Cardmarket files…');
  const [guideDownload, productsDownload] = await Promise.all([download(GUIDE_URL), download(PRODUCTS_URL)]);

  // Validate both downloads in memory before touching the existing mirror.
  const guide = parseJson(guideDownload.buffer, 'price_guide_6.json');
  const products = parseJson(productsDownload.buffer, 'products_singles_6.json');
  const priceCount = validatePriceGuide(guide);
  const productCount = validateProducts(products);

  const guideHash = sha256(guideDownload.buffer);
  const productsHash = sha256(productsDownload.buffer);
  const sourceKey = `${guideHash.slice(0, 24)}-${productsHash.slice(0, 24)}`;

  const manifestPath = join(outDir, 'manifest.json');
  const guideName = `price_guide_${GAME_ID}.${guideHash.slice(0, 16)}.json.gz`;
  const productsName = `products_singles_${GAME_ID}.${productsHash.slice(0, 16)}.json.gz`;
  const guidePath = join(outDir, guideName);
  const productsPath = join(outDir, productsName);

  if (existsSync(manifestPath) && existsSync(guidePath) && existsSync(productsPath)) {
    try {
      const previous = JSON.parse(readFileSync(manifestPath, 'utf8'));
      if (
        previous.mirrorVersion === MIRROR_VERSION &&
        previous.sourceKey === sourceKey &&
        previous.priceGuide?.file === guideName &&
        previous.products?.file === productsName &&
        readVerifiedCount(guidePath, 'guide') === priceCount &&
        readVerifiedCount(productsPath, 'products') === productCount
      ) {
        console.log(`Mirror is already up to date and verified (${sourceKey}).`);
        return;
      }
    } catch {
      // An incomplete or corrupt mirror is rebuilt below.
    }
  }

  const guideGzip = gzipSync(guideDownload.buffer, { level: 9 });
  const productsGzip = gzipSync(productsDownload.buffer, { level: 9 });

  // Write new content-addressed files first. The old manifest still points to the old files.
  writeAtomic(guidePath, guideGzip);
  writeAtomic(productsPath, productsGzip);

  // Verify the new files on disk before switching the manifest.
  if (readVerifiedCount(guidePath, 'guide') !== priceCount) {
    throw new Error('The written price guide mirror failed verification.');
  }
  if (readVerifiedCount(productsPath, 'products') !== productCount) {
    throw new Error('The written product catalogue mirror failed verification.');
  }

  const now = new Date().toISOString();
  const manifest = {
    mirrorVersion: MIRROR_VERSION,
    gameId: GAME_ID,
    sourceKey,
    generatedAt: now,
    priceGuide: {
      file: guideName,
      bytes: guideGzip.length,
      sha256: guideHash,
      createdAt: guide.createdAt,
      lastModified: guideDownload.lastModified,
      entries: priceCount,
    },
    products: {
      file: productsName,
      bytes: productsGzip.length,
      sha256: productsHash,
      createdAt: products.createdAt,
      lastModified: productsDownload.lastModified,
      entries: productCount,
    },
  };

  // Manifest.json is replaced last, so readers see either the old snapshot or the new one.
  writeAtomic(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  pruneOldMirrorFiles([guideName, productsName]);

  console.log(
    `Mirror written to ${outDir}: ${priceCount} price rows, ${productCount} products, ${(
      (guideGzip.length + productsGzip.length) /
      1024 /
      1024
    ).toFixed(2)} MB gzipped.`
  );
  console.log(`Official price guide createdAt: ${guide.createdAt}`);
  console.log(`Official product list createdAt: ${products.createdAt}`);
  console.log(`Source key: ${sourceKey}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
