#!/usr/bin/env node
/**
 * PokeScan benchmark runner.
 *
 * Usage:
 *   BENCHMARK_URL=http://localhost:3001/ node scripts/run-benchmark.mjs [--out benchmark-results.json]
 *
 * Requires the Vite dev server (`npm run dev`) because this runner imports the
 * app's TypeScript modules through the browser dev server, and Playwright
 * (`npx playwright install chromium` if needed).
 *
 * The manifest is public/benchmark/manifest.json. Catalogue composites and real
 * photographs are reported separately, and single-card photos are separated
 * from multi-card photos. Exact printing means the TCGdex card id. Pricing is
 * skipped here because it loads in the background and must never block
 * recognition.
 */
import { writeFile } from 'node:fs/promises';

const baseUrl = process.env.BENCHMARK_URL || 'http://localhost:3001/';
const outIndex = process.argv.indexOf('--out');
const outFile = outIndex >= 0 ? process.argv[outIndex + 1] : null;

const { chromium } = await import('playwright');
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });

const report = await page.evaluate(async ({ baseUrl }) => {
  const image = await import('/src/lib/image.ts');
  const multiScan = await import('/src/lib/multiScan.ts');
  const visualEngine = await import('/src/lib/visualEngine.ts');
  const manifest = await (await fetch(new URL('benchmark/manifest.json', baseUrl).href)).json();
  const photos = new Map();
  for (const entry of manifest.entries) {
    const url = new URL('benchmark/' + entry.file, baseUrl).href;
    const blob = await (await fetch(url)).blob();
    photos.set(
      entry.id,
      await image.fileToPhoto(new File([blob], entry.file, { type: blob.type || 'image/jpeg' }))
    );
  }

  const normalize = (value) =>
    String(value || '')
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[^a-z0-9\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/g, '');
  const localPart = (value) => String(value || '').trim().split('/')[0].replace(/^0+(?=\d)/, '').toUpperCase();
  const normalizedLocal = (value) => localPart(value).replace(/^([A-Z]+)0+(?=\d)/, '$1');

  // Warm the visual catalogue index and OCR workers once. The first scan time is
  // still recorded separately as the cold-start measurement.
  const firstReal = manifest.entries.find((entry) => entry.kind === 'real-photo');
  await visualEngine.warmVisualCatalogue(['en', 'ja']);
  let coldFirstMs = null;
  if (firstReal) {
    const cold = await multiScan.analyzeSinglePhoto(photos.get(firstReal.id), {
      skipCardmarket: true,
      overlay: false,
    });
    coldFirstMs = Math.round(cold.totalMs);
  }

  const results = [];
  for (const entry of manifest.entries) {
    const scored = entry.scored !== false;
    const url = new URL('benchmark/' + entry.file, baseUrl).href;
    void url;
    const photo = photos.get(entry.id);
    let run;
    try {
      run = await multiScan.analyzeSinglePhoto(photo, { skipCardmarket: true, overlay: false });
    } catch (error) {
      results.push({ id: entry.id, kind: entry.kind, scored, error: String(error) });
      continue;
    }
    const expectedCards = (entry.cards || []).map((card) => ({
      ...card,
      key: `${card.language}:${card.id}`,
    }));
    const expectedSet = new Set(expectedCards.map((card) => card.key));
    const cards = run.cards.map((card) => {
      const top = card.candidates[0] ?? null;
      const topKey = top ? `${top.language}:${top.id}` : null;
      return {
        status: card.status,
        confidence: card.confidence ?? top?.confidence ?? null,
        topKey,
        topName: top?.name ?? null,
        topSetName: top?.setName ?? null,
        topSetId: top?.setId ?? null,
        topLocalId: top?.localId ?? null,
        topLanguage: top?.language ?? null,
        topScore: top?.matchScore ?? null,
        visualScore: top?.visualScore ?? null,
        nameScore: top?.matchNameScore ?? null,
        numberScore: top?.matchNumberScore ?? null,
        readNumber: card.parse?.number ?? card.reading?.numberOverride ?? null,
        exact: topKey != null && expectedSet.has(topKey),
        top3Exact: card.candidates.slice(0, 3).some((candidate) => expectedSet.has(`${candidate.language}:${candidate.id}`)),
        ms: Math.round(card.processingMs),
        timings: card.passTimingsMs,
      };
    });

    const detected = cards.length;
    const exactCount = cards.filter((card) => card.exact).length;
    const top3Count = cards.filter((card) => card.top3Exact).length;
    const verifiedExact = cards.filter((card) => card.exact && card.status === 'verified').length;
    const verifiedWrong = cards.filter((card) => card.status === 'verified' && !card.exact).length;
    const incorrect = cards.filter((card) => card.topKey != null && !card.exact).length;
    const unidentified = cards.filter((card) => card.status === 'unidentified' || card.topKey == null).length;
    const expectedCount = expectedCards.length;
    const matchedCount = cards.filter((card) => card.exact).length;

    // Detailed labels for scored real photos (single-card photographs have one
    // expected card and one keep best-aligned detection).
    let detailed = null;
    if (entry.kind === 'real-photo' && expectedCards.length === 1 && cards.length > 0) {
      const truth = expectedCards[0];
      const aligned = cards.find((card) => card.topKey === truth.key) ?? cards[0];
      const top = aligned;
      const nameOk = top.topName != null && normalize(top.topName) === normalize(truth.name || '');
      const setOk =
        truth.setName != null &&
        (normalize(top.topSetName) === normalize(truth.setName) ||
          normalize(top.topSetId) === normalize(truth.id.split('-')[0]));
      const numberOk =
        truth.collectorNumber != null &&
        top.topLocalId != null &&
        normalizedLocal(top.topLocalId) === normalizedLocal(truth.collectorNumber);
      const languageOk = truth.language != null && top.topLanguage === truth.language;
      const expectedTotal = truth.collectorNumber?.includes('/') ? truth.collectorNumber.split('/')[1] : null;
      const read = top.readNumber;
      const numberReadPresent = Boolean(read && read.localId);
      const numberReadCorrect = Boolean(
        numberReadPresent &&
          normalizedLocal(read.localId) === normalizedLocal(truth.collectorNumber || truth.localId) &&
          (!expectedTotal || !read.total || read.total === expectedTotal)
      );
      const numberReadWrong = numberReadPresent && !numberReadCorrect;
      const autoVerified = top.status === 'verified';
      detailed = {
        expectedKey: truth.key,
        expectedName: truth.name ?? null,
        expectedSet: truth.setName ?? null,
        expectedNumber: truth.collectorNumber ?? null,
        expectedRarity: truth.rarity ?? null,
        expectedFinish: truth.finish ?? null,
        expectedLanguage: truth.language ?? null,
        scenarios: truth.scenarios ?? [],
        detected: true,
        topKey: top.topKey,
        topName: top.topName,
        topSetName: top.topSetName,
        topLocalId: top.topLocalId,
        topLanguage: top.topLanguage,
        exactTop1: top.topKey === truth.key,
        exactTop3: top.top3Exact,
        correctPokemon: nameOk,
        correctSet: setOk,
        correctCollectorNumber: numberOk,
        correctLanguage: languageOk,
        numberReadPresent,
        numberReadCorrect,
        numberReadWrong,
        readNumber: read,
        status: top.status,
        confidence: top.confidence,
        autoVerified,
        autoVerifiedCorrect: autoVerified && top.topKey === truth.key,
        autoVerifiedWrong: autoVerified && top.topKey !== truth.key,
        topScore: top.topScore,
        visualScore: top.visualScore,
        ms: top.ms,
      };
    }

    results.push({
      id: entry.id,
      kind: entry.kind,
      split: entry.split || (expectedCount > 1 ? 'multi' : 'single'),
      scored,
      sameArt: entry.sameArt === true,
      notes: entry.notes ?? '',
      expectedCount,
      expectedIds: expectedCards.map((card) => card.key),
      detected,
      exactCount,
      top3Count,
      verifiedExact,
      verifiedWrong,
      incorrect,
      unidentified,
      falseDetections: expectedCount > 0 ? Math.max(0, detected - expectedCount) : Math.max(0, detected),
      recall: expectedCount > 0 ? Math.min(1, detected / expectedCount) : null,
      precision: detected > 0 && expectedCount > 0 ? Math.min(1, matchedCount / detected) : null,
      exactPrintingAccuracy: expectedCount > 0 ? matchedCount / expectedCount : null,
      top3PrintingAccuracy: expectedCount > 0 ? top3Count / expectedCount : null,
      timeMs: Math.round(run.totalMs),
      averageMsPerCard: detected > 0 ? Math.round(run.totalMs / detected) : null,
      cards,
      detailed,
    });
  }

  const median = (values) => {
    if (values.length === 0) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return Math.round(sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2);
  };
  const ratio = (value, total) => (total > 0 ? value / total : null);

  const summarize = (rows) => {
    const valid = rows.filter((row) => row.scored && !row.error);
    const truth = valid.map((row) => row.detailed).filter(Boolean);
    const totals = valid.reduce(
      (acc, row) => {
        acc.entries += 1;
        acc.expected += row.expectedCount;
        acc.detected += row.detected;
        acc.exact += row.exactCount;
        acc.top3 += row.top3Count;
        acc.verifiedExact += row.verifiedExact;
        acc.verifiedWrong += row.verifiedWrong;
        acc.incorrect += row.incorrect;
        acc.unidentified += row.unidentified;
        acc.falseDetections += row.falseDetections;
        acc.timeMs += row.timeMs;
        acc.times.push(row.timeMs);
        return acc;
      },
      {
        entries: 0,
        expected: 0,
        detected: 0,
        exact: 0,
        top3: 0,
        verifiedExact: 0,
        verifiedWrong: 0,
        incorrect: 0,
        unidentified: 0,
        falseDetections: 0,
        timeMs: 0,
        times: [],
      }
    );
    const nameCorrect = truth.filter((item) => item.correctPokemon).length;
    const setCorrect = truth.filter((item) => item.correctSet).length;
    const numberCorrect = truth.filter((item) => item.correctCollectorNumber).length;
    const languageCorrect = truth.filter((item) => item.correctLanguage).length;
    const numberReadPresent = truth.filter((item) => item.numberReadPresent).length;
    const numberReadCorrect = truth.filter((item) => item.numberReadCorrect).length;
    const numberReadWrong = truth.filter((item) => item.numberReadWrong).length;
    const autoVerified = truth.filter((item) => item.autoVerified).length;
    const autoVerifiedCorrect = truth.filter((item) => item.autoVerifiedCorrect).length;
    const autoVerifiedWrong = truth.filter((item) => item.autoVerifiedWrong).length;
    const needsReview = truth.filter((item) => item.status === 'needs-review').length;
    const autoCount = totals.verifiedExact + totals.verifiedWrong;
    return {
      ...totals,
      times: undefined,
      detailedCards: truth.length,
      detectionRecall: ratio(totals.detected, totals.expected),
      detectionPrecision: ratio(totals.exact, totals.detected),
      exactPrintingAccuracy: ratio(totals.exact, totals.expected),
      top3PrintingAccuracy: ratio(totals.top3, totals.expected),
      pokemonNameAccuracy: truth.length ? nameCorrect / truth.length : null,
      setNameAccuracy: truth.length ? setCorrect / truth.length : null,
      collectorNumberAccuracy: truth.length ? numberCorrect / truth.length : null,
      languageAccuracy: truth.length ? languageCorrect / truth.length : null,
      collectorNumberReadCoverage: truth.length ? numberReadPresent / truth.length : null,
      collectorNumberReadAccuracy: numberReadPresent ? numberReadCorrect / numberReadPresent : null,
      collectorNumberReadWrongCount: numberReadWrong,
      autoVerifiedCount: autoCount,
      autoVerifiedCorrectCount: autoVerifiedCorrect,
      autoVerifiedWrongCount: autoVerifiedWrong,
      autoVerificationPrecision: autoCount ? autoVerifiedCorrect / autoCount : null,
      falseAutoAcceptRateAmongAutoVerified: autoCount ? autoVerifiedWrong / autoCount : null,
      falseAutoAcceptRatePerCard: truth.length ? autoVerifiedWrong / truth.length : null,
      needsReviewCount: needsReview,
      incorrectAutomaticVerifications: totals.verifiedWrong,
      averageMsPerImage: totals.entries ? Math.round(totals.timeMs / totals.entries) : null,
      medianMsPerImage: median(totals.times),
      averageMsPerCard: totals.detected ? Math.round(totals.timeMs / totals.detected) : null,
    };
  };

  const realPhotos = results.filter((row) => row.kind === 'real-photo');
  const composites = results.filter((row) => row.kind === 'catalogue-composite');
  return {
    generatedAt: new Date().toISOString(),
    environment: {
      note: 'Browser benchmark in the local dev server. Pricing skipped (background only in the app). Real photos and catalogue composites are scored separately.',
      coldFirstRealPhotoMs: coldFirstMs,
    },
    realPhotoBenchmark: {
      split: {
        single: summarize(realPhotos.filter((row) => row.split === 'single')),
        multi: summarize(realPhotos.filter((row) => row.split === 'multi')),
        total: summarize(realPhotos),
      },
      coverage: {
        labelledRealSingle: realPhotos.filter((row) => row.scored && row.split === 'single').length,
        labelledRealMulti: realPhotos.filter((row) => row.scored && row.split === 'multi').length,
        unscoredStressPhotos: results.filter((row) => row.kind === 'real-photo-stress').length,
      },
    },
    catalogueCompositeBenchmark: {
      split: {
        single: summarize(composites.filter((row) => row.split === 'single')),
        multi: summarize(composites.filter((row) => row.split === 'multi')),
        total: summarize(composites),
      },
    },
    totals: {
      'real-photo': summarize(realPhotos),
      'catalogue-composite': summarize(composites),
    },
    results,
  };
}, { baseUrl });

await browser.close();
const text = JSON.stringify(report, null, 2);
if (outFile) await writeFile(outFile, text + '\n');
console.log(JSON.stringify(report.realPhotoBenchmark, null, 2));
if (!outFile) console.log('Pass --out <file> to save full per-image results.');
