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
 * photographs are reported separately. Exact printing means the TCGdex card id.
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
  const manifest = await (await fetch(new URL('benchmark/manifest.json', baseUrl).href)).json();
  const results = [];
  for (const entry of manifest.entries) {
    const scored = entry.scored !== false;
    const url = new URL('benchmark/' + entry.file, baseUrl).href;
    const blob = await (await fetch(url)).blob();
    const photo = await image.fileToPhoto(new File([blob], entry.file, { type: blob.type || 'image/jpeg' }));
    let run;
    try {
      run = await multiScan.analyzeSinglePhoto(photo, {});
    } catch (error) {
      results.push({ id: entry.id, kind: entry.kind, scored, error: String(error) });
      continue;
    }
    const expectedIds = (entry.cards || []).map((card) => `${card.language}:${card.id}`);
    const expectedSet = new Set(expectedIds);
    const cards = run.cards.map((card) => {
      const top = card.candidates[0] ?? null;
      const topKey = top ? `${top.language}:${top.id}` : null;
      return {
        status: card.status,
        topKey,
        topName: top?.name ?? null,
        exact: topKey != null && expectedSet.has(topKey),
        top3Exact: card.candidates.slice(0, 3).some((candidate) => expectedSet.has(`${candidate.language}:${candidate.id}`)),
        visualScore: top?.visualScore ?? null,
        ms: card.processingMs,
      };
    });
    const detected = cards.length;
    const exactCount = cards.filter((card) => card.exact).length;
    const top3Count = cards.filter((card) => card.top3Exact).length;
    const verifiedExact = cards.filter((card) => card.exact && card.status === 'verified').length;
    const verifiedWrong = cards.filter((card) => card.status === 'verified' && !card.exact).length;
    const incorrect = cards.filter((card) => card.topKey != null && !card.exact).length;
    const unidentified = cards.filter((card) => card.status === 'unidentified' || card.topKey == null).length;
    const expectedCount = expectedIds.length;
    const matchedCount = cards.filter((card) => card.exact).length;
    results.push({
      id: entry.id,
      kind: entry.kind,
      scored,
      sameArt: entry.sameArt === true,
      expectedCount,
      expectedIds,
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
      top3PrintingAccuracy: expectedCount > 0 ? cards.filter((card) => card.top3Exact).length / expectedCount : null,
      timeMs: Math.round(run.totalMs),
      averageMsPerCard: detected > 0 ? Math.round(run.totalMs / detected) : null,
      cards,
    });
  }
  const summarize = (kind) => {
    const rows = results.filter((row) => row.kind === kind && row.scored && !row.error);
    const totals = rows.reduce(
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
        return acc;
      },
      { entries: 0, expected: 0, detected: 0, exact: 0, top3: 0, verifiedExact: 0, verifiedWrong: 0, incorrect: 0, unidentified: 0, falseDetections: 0, timeMs: 0 }
    );
    return {
      ...totals,
      detectionRecall: totals.expected ? Math.min(1, totals.detected / totals.expected) : null,
      detectionPrecision: totals.detected ? Math.min(1, totals.exact / totals.detected) : null,
      exactPrintingAccuracy: totals.expected ? totals.exact / totals.expected : null,
      top3PrintingAccuracy: totals.expected ? totals.top3 / totals.expected : null,
      incorrectAutomaticVerifications: totals.verifiedWrong,
      averageMsPerImage: totals.entries ? Math.round(totals.timeMs / totals.entries) : null,
      averageMsPerCard: totals.detected ? Math.round(totals.timeMs / totals.detected) : null,
    };
  };
  return {
    generatedAt: new Date().toISOString(),
    totals: {
      'real-photo': summarize('real-photo'),
      'catalogue-composite': summarize('catalogue-composite'),
    },
    results,
  };
}, { baseUrl });

await browser.close();
const text = JSON.stringify(report, null, 2);
if (outFile) await writeFile(outFile, text + '\n');
console.log(JSON.stringify(report.totals, null, 2));
if (!outFile) console.log('Pass --out <file> to save full per-image results.');
