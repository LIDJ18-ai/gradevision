import type { IdentifiedCard, LanguageCode, MultiScanResult } from '@/types';
import { localIdMatches } from '@/lib/ocrParse';

/**
 * Private real-photo benchmark data and evaluation.
 *
 * This module is intentionally separate from the production scanner storage:
 * photos, labels and benchmark runs live in their own IndexedDB database
 * (`pokescan-real-benchmark`). Nothing here reads or writes scan history,
 * buying lists, bulk sessions or Cardmarket mappings.
 */

export const BENCHMARK_DB_NAME = 'pokescan-real-benchmark';
export const BENCHMARK_DB_VERSION = 1;
export const BENCHMARK_PHOTOS_STORE = 'photos';
export const BENCHMARK_LABELS_STORE = 'labels';
export const BENCHMARK_RUNS_STORE = 'runs';

export type BenchmarkPhotoKind = 'single' | 'multi';

export interface BenchmarkTruthCard {
  /** Exact catalogue key (`language:tcgdexId`) of the verified printing. */
  key: string;
  language: LanguageCode;
  id: string;
  name: string;
  setName: string;
  expansion: string;
  localId: string;
  collectorNumber: string;
  setOfficial: number | null;
  setTotal: number | null;
}

export interface BenchmarkLabel {
  photoId: string;
  kind: BenchmarkPhotoKind;
  expectedCount: number;
  cards: BenchmarkTruthCard[];
  verified: boolean;
  notes: string;
  updatedAt: string;
}

export interface BenchmarkPhotoRecord {
  id: string;
  fileName: string;
  mimeType: string;
  size: number;
  width: number;
  height: number;
  createdAt: string;
  /** Original uploaded image. Stored only in this browser's private benchmark DB. */
  blob: Blob;
}

export interface BenchmarkPhotoMeta {
  id: string;
  fileName: string;
  mimeType: string;
  size: number;
  width: number;
  height: number;
  createdAt: string;
}

export interface BenchmarkExpectedCardResult {
  expectedKey: string;
  expectedName: string;
  expectedSet: string;
  expectedNumber: string;
  detected: boolean;
  detectedIndex: number | null;
  top1Key: string | null;
  top1Name: string | null;
  top1SetName: string | null;
  top1LocalId: string | null;
  top3Keys: string[];
  top3: Array<{ key: string; name: string; setName: string; localId: string }>;
  correctPokemon: boolean;
  correctExpansion: boolean;
  correctCollectorNumber: boolean;
  exactTop1: boolean;
  exactTop3: boolean;
  confidence: string | null;
  status: string | null;
  detectionSource: string | null;
  detectionMs: number;
  enhanceMs: number;
  /** Visual matching + catalogue identification for this card. */
  visualMs: number;
  ocrMs: number;
  totalMs: number;
}

export interface BenchmarkRunResult {
  id: string;
  photoId: string;
  photoName: string;
  createdAt: string;
  label: BenchmarkLabel;
  expectedCount: number;
  detectedCount: number;
  matchedDetectedCount: number;
  missedCount: number;
  falseDetections: number;
  duplicateDetections: number;
  exactTop1: number;
  exactTop3: number;
  correctPokemon: number;
  correctExpansion: number;
  correctCollectorNumber: number;
  detectionMs: number;
  /** Maximum per-card visual matching/catalogue time in this photograph. */
  visualMs: number;
  /** Maximum per-card OCR time in this photograph. */
  ocrMs: number;
  totalMs: number;
  method: string;
  cards: BenchmarkExpectedCardResult[];
  extraDetections: Array<{
    detectedIndex: number;
    top1Key: string | null;
    top1Name: string | null;
    status: string;
  }>;
}

function normalizeText(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/[^a-z0-9\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/g, '');
}

export function namesMatch(observed: string | null | undefined, expected: string): boolean {
  if (!observed) return false;
  const a = normalizeText(observed);
  const b = normalizeText(expected);
  return a.length > 0 && a === b;
}

function setMatches(
  candidate: { setName: string | null; setId?: string | null; setCode?: string | null },
  truth: BenchmarkTruthCard
): boolean {
  const observed = [candidate.setName, candidate.setId, candidate.setCode]
    .filter((value): value is string => Boolean(value))
    .map(normalizeText)
    .filter(Boolean);
  const expected = [truth.expansion, truth.setName, truth.id.split('-')[0]]
    .map(normalizeText)
    .filter(Boolean);
  return observed.some((value) => expected.includes(value));
}

function numberMatches(observedLocalId: string | null, truth: BenchmarkTruthCard): boolean {
  if (!observedLocalId) return false;
  const expected = (truth.collectorNumber || truth.localId || '').trim();
  if (!expected) return false;
  // Collector number can include the printed total ("004/130"); compare the local part.
  const expectedLocal = expected.includes('/') ? expected.split('/')[0] : expected;
  return localIdMatches(observedLocalId, expectedLocal);
}

function parseDetectionMs(debugLines: string[]): number {
  const line = debugLines.find((item) => item.startsWith('DETECT_MS='));
  if (!line) return 0;
  const value = Number(line.slice('DETECT_MS='.length));
  return Number.isFinite(value) ? Math.round(value) : 0;
}

interface DetectedSnapshot {
  index: number;
  top1Key: string | null;
  top1Name: string | null;
  top1SetName: string | null;
  top1LocalId: string | null;
  top1SetId: string | null;
  top1SetCode: string | null;
  top3: Array<{ key: string; name: string; setName: string; localId: string }>;
  status: string;
  confidence: string | null;
  detectionSource: string;
  detectionMs: number;
  enhanceMs: number;
  visualMs: number;
  ocrMs: number;
  totalMs: number;
}

function snapshotDetected(run: MultiScanResult): DetectedSnapshot[] {
  return run.cards.map((card) => {
    const top = card.candidates[0] ?? null;
    return {
      index: card.index,
      top1Key: top ? `${top.language}:${top.id}` : null,
      top1Name: top?.name ?? null,
      top1SetName: top?.setName ?? null,
      top1LocalId: top?.localId ?? null,
      top1SetId: top?.setId ?? null,
      top1SetCode: top?.setCode ?? null,
      top3: card.candidates.slice(0, 3).map((candidate) => ({
        key: `${candidate.language}:${candidate.id}`,
        name: candidate.name,
        setName: candidate.setName,
        localId: candidate.localId,
      })),
      status: card.status,
      confidence: card.confidence ?? top?.confidence ?? null,
      detectionSource: card.detectionSource,
      detectionMs: card.passTimingsMs.detect ?? 0,
      enhanceMs: card.passTimingsMs.enhance ?? 0,
      visualMs: card.passTimingsMs.catalogue ?? 0,
      ocrMs: card.passTimingsMs.ocr ?? 0,
      totalMs: card.processingMs,
    };
  });
}

function pairScore(detected: DetectedSnapshot, truth: BenchmarkTruthCard): number {
  const top = {
    key: detected.top1Key,
    name: detected.top1Name,
    setName: detected.top1SetName,
    localId: detected.top1LocalId,
    setId: detected.top1SetId,
    setCode: detected.top1SetCode,
  };
  const nameOk = namesMatch(top.name, truth.name);
  const setOk = setMatches(top, truth);
  const numberOk = numberMatches(top.localId, truth);
  if (top.key === truth.key) return 100;
  if (nameOk && setOk && numberOk) return 90;
  if (setOk && numberOk) return 80;
  if (nameOk && setOk) return 70;
  if (nameOk) return 60;
  return 0;
}

function expectedResult(
  truth: BenchmarkTruthCard,
  detected: DetectedSnapshot | null
): BenchmarkExpectedCardResult {
  if (!detected) {
    return {
      expectedKey: truth.key,
      expectedName: truth.name,
      expectedSet: truth.expansion || truth.setName,
      expectedNumber: truth.collectorNumber || truth.localId,
      detected: false,
      detectedIndex: null,
      top1Key: null,
      top1Name: null,
      top1SetName: null,
      top1LocalId: null,
      top3Keys: [],
      top3: [],
      correctPokemon: false,
      correctExpansion: false,
      correctCollectorNumber: false,
      exactTop1: false,
      exactTop3: false,
      confidence: null,
      status: null,
      detectionSource: null,
      detectionMs: 0,
      enhanceMs: 0,
      visualMs: 0,
      ocrMs: 0,
      totalMs: 0,
    };
  }
  const top = {
    key: detected.top1Key,
    name: detected.top1Name,
    setName: detected.top1SetName,
    localId: detected.top1LocalId,
    setId: detected.top1SetId,
    setCode: detected.top1SetCode,
  };
  const exactTop1 = detected.top1Key === truth.key;
  const correctPokemon = namesMatch(top.name, truth.name);
  const correctExpansion = setMatches(top, truth);
  const correctCollectorNumber = numberMatches(top.localId, truth);
  const exactTop3 = detected.top3.some((candidate) => candidate.key === truth.key);
  return {
    expectedKey: truth.key,
    expectedName: truth.name,
    expectedSet: truth.expansion || truth.setName,
    expectedNumber: truth.collectorNumber || truth.localId,
    detected: true,
    detectedIndex: detected.index,
    top1Key: detected.top1Key,
    top1Name: detected.top1Name,
    top1SetName: detected.top1SetName,
    top1LocalId: detected.top1LocalId,
    top3Keys: detected.top3.map((candidate) => candidate.key),
    top3: detected.top3,
    correctPokemon,
    correctExpansion,
    correctCollectorNumber,
    exactTop1,
    exactTop3,
    confidence: detected.confidence,
    status: detected.status,
    detectionSource: detected.detectionSource,
    detectionMs: detected.detectionMs,
    enhanceMs: detected.enhanceMs,
    visualMs: detected.visualMs,
    ocrMs: detected.ocrMs,
    totalMs: detected.totalMs,
  };
}

/**
 * Compare one production scanner run with the verified ground-truth label.
 * Pure function: it does not change the scan result or any production store.
 */
export function evaluateRealPhotoRun(
  run: MultiScanResult,
  label: BenchmarkLabel,
  photoName: string
): BenchmarkRunResult {
  const detected = snapshotDetected(run);
  const expected = label.cards.slice(0, Math.max(1, label.expectedCount));
  const usedDetected = new Set<number>();
  const assigned = new Map<number, DetectedSnapshot>();

  expected.forEach((truth, expectedIndex) => {
    let best: DetectedSnapshot | null = null;
    let bestScore = 0;
    for (const item of detected) {
      if (usedDetected.has(item.index)) continue;
      const score = pairScore(item, truth);
      if (score > bestScore) {
        bestScore = score;
        best = item;
      }
    }
    // A single-card photograph always compares its one detection (if any)
    // against the one expected card, so a wrong match is reported as wrong
    // printing instead of "missed + false".
    if (!best && label.kind === 'single' && expected.length === 1 && expectedIndex === 0) {
      const unused = detected.find((item) => !usedDetected.has(item.index));
      if (unused) best = unused;
    }
    if (best) {
      usedDetected.add(best.index);
      assigned.set(expectedIndex, best);
    }
  });

  const cards = expected.map((truth, index) => expectedResult(truth, assigned.get(index) ?? null));
  const matchedDetectedCount = assigned.size;
  const extraDetections: BenchmarkRunResult['extraDetections'] = [];
  let duplicateDetections = 0;
  let falseDetections = 0;
  const matchedKeys = new Set(cards.filter((card) => card.detected).map((card) => card.top1Key).filter(Boolean));
  for (const item of detected) {
    if (usedDetected.has(item.index)) continue;
    const isDuplicate = item.top1Key != null && matchedKeys.has(item.top1Key);
    if (isDuplicate) duplicateDetections += 1;
    else falseDetections += 1;
    extraDetections.push({
      detectedIndex: item.index,
      top1Key: item.top1Key,
      top1Name: item.top1Name,
      status: item.status,
    });
  }

  return {
    id: typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `run-${Date.now()}`,
    photoId: label.photoId,
    photoName,
    createdAt: new Date().toISOString(),
    label: {
      ...label,
      cards: label.cards.map((card) => ({ ...card })),
    },
    expectedCount: expected.length,
    detectedCount: detected.length,
    matchedDetectedCount,
    missedCount: expected.length - matchedDetectedCount,
    falseDetections,
    duplicateDetections,
    exactTop1: cards.filter((card) => card.exactTop1).length,
    exactTop3: cards.filter((card) => card.exactTop3).length,
    correctPokemon: cards.filter((card) => card.correctPokemon).length,
    correctExpansion: cards.filter((card) => card.correctExpansion).length,
    correctCollectorNumber: cards.filter((card) => card.correctCollectorNumber).length,
    detectionMs: parseDetectionMs(run.debug),
    visualMs: cards.reduce((max, card) => Math.max(max, card.visualMs), 0),
    ocrMs: cards.reduce((max, card) => Math.max(max, card.ocrMs), 0),
    totalMs: run.totalMs,
    method: run.method,
    cards,
    extraDetections,
  };
}

export interface BenchmarkErrorCount {
  label: string;
  count: number;
}

export interface BenchmarkSummaryGroup {
  runs: number;
  expected: number;
  detected: number;
  matched: number;
  exactTop1: number;
  exactTop3: number;
  correctPokemon: number;
  correctExpansion: number;
  correctCollectorNumber: number;
  missed: number;
  falseDetections: number;
  duplicateDetections: number;
  wrongTop1: number;
  detectionRecall: number | null;
  detectionPrecision: number | null;
  exactPrintingAccuracy: number | null;
  top3Accuracy: number | null;
  collectorNumberAccuracy: number | null;
  setRecognitionAccuracy: number | null;
  averageTotalMs: number | null;
  averagePerCardMs: number | null;
  fastestMs: number | null;
  slowestMs: number | null;
  commonErrors: BenchmarkErrorCount[];
}

export interface BenchmarkSummary {
  latestPerPhoto: number;
  allRuns: number;
  single: BenchmarkSummaryGroup;
  multi: BenchmarkSummaryGroup;
  total: BenchmarkSummaryGroup;
}

const EMPTY_GROUP: BenchmarkSummaryGroup = {
  runs: 0,
  expected: 0,
  detected: 0,
  matched: 0,
  exactTop1: 0,
  exactTop3: 0,
  correctPokemon: 0,
  correctExpansion: 0,
  correctCollectorNumber: 0,
  missed: 0,
  falseDetections: 0,
  duplicateDetections: 0,
  wrongTop1: 0,
  detectionRecall: null,
  detectionPrecision: null,
  exactPrintingAccuracy: null,
  top3Accuracy: null,
  collectorNumberAccuracy: null,
  setRecognitionAccuracy: null,
  averageTotalMs: null,
  averagePerCardMs: null,
  fastestMs: null,
  slowestMs: null,
  commonErrors: [],
};

function summarizeGroup(rows: BenchmarkRunResult[]): BenchmarkSummaryGroup {
  if (rows.length === 0) return { ...EMPTY_GROUP, commonErrors: [] };
  const errors = new Map<string, number>();
  const addError = (label: string) => errors.set(label, (errors.get(label) ?? 0) + 1);
  let expected = 0;
  let detected = 0;
  let matched = 0;
  let exactTop1 = 0;
  let exactTop3 = 0;
  let correctPokemon = 0;
  let correctExpansion = 0;
  let correctCollectorNumber = 0;
  let missed = 0;
  let falseDetections = 0;
  let duplicateDetections = 0;
  let totalMs = 0;
  let fastestMs = Infinity;
  let slowestMs = 0;
  for (const run of rows) {
    expected += run.expectedCount;
    detected += run.detectedCount;
    matched += run.matchedDetectedCount;
    exactTop1 += run.exactTop1;
    exactTop3 += run.exactTop3;
    correctPokemon += run.correctPokemon;
    correctExpansion += run.correctExpansion;
    correctCollectorNumber += run.correctCollectorNumber;
    missed += run.missedCount;
    falseDetections += run.falseDetections;
    duplicateDetections += run.duplicateDetections;
    totalMs += run.totalMs;
    fastestMs = Math.min(fastestMs, run.totalMs);
    slowestMs = Math.max(slowestMs, run.totalMs);
    for (const card of run.cards) {
      if (card.exactTop1) continue;
      if (!card.detected) {
        addError('Card not detected');
      } else if (!card.correctPokemon) {
        addError(`Wrong Pokémon: ${card.top1Name ?? 'no candidate'}`);
      } else if (!card.correctExpansion) {
        addError(`Wrong expansion: ${card.top1SetName ?? 'unknown'}`);
      } else if (!card.correctCollectorNumber) {
        addError(`Wrong collector number: ${card.top1LocalId ?? 'unknown'}`);
      } else {
        addError(`Wrong printing: ${card.top1Name ?? ''} ${card.top1SetName ?? ''} ${card.top1LocalId ?? ''}`.trim());
      }
    }
    const matchedTopKeys = new Set(
      run.cards.filter((card) => card.detected && card.top1Key).map((card) => card.top1Key as string)
    );
    for (const extra of run.extraDetections) {
      const label = extra.top1Name ?? extra.top1Key ?? 'Unknown card';
      if (extra.top1Key && matchedTopKeys.has(extra.top1Key)) addError(`Duplicate detection: ${label}`);
      else addError(`False detection: ${label}`);
    }
  }
  const ratio = (value: number, total: number) => (total > 0 ? value / total : null);
  const commonErrors = [...errors.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
    .slice(0, 6);
  return {
    runs: rows.length,
    expected,
    detected,
    matched,
    exactTop1,
    exactTop3,
    correctPokemon,
    correctExpansion,
    correctCollectorNumber,
    missed,
    falseDetections,
    duplicateDetections,
    wrongTop1: expected - exactTop1,
    detectionRecall: ratio(matched, expected),
    detectionPrecision: ratio(matched, detected),
    exactPrintingAccuracy: ratio(exactTop1, expected),
    top3Accuracy: ratio(exactTop3, expected),
    collectorNumberAccuracy: ratio(correctCollectorNumber, expected),
    setRecognitionAccuracy: ratio(correctExpansion, expected),
    averageTotalMs: rows.length > 0 ? Math.round(totalMs / rows.length) : null,
    averagePerCardMs: detected > 0 ? Math.round(totalMs / detected) : null,
    fastestMs: Number.isFinite(fastestMs) ? Math.round(fastestMs) : null,
    slowestMs: Math.round(slowestMs),
    commonErrors,
  };
}

/** Use the latest run for each photo so repeated runs do not double-count. */
export function latestRunPerPhoto(runs: BenchmarkRunResult[]): BenchmarkRunResult[] {
  const latest = new Map<string, BenchmarkRunResult>();
  for (const run of runs) {
    const existing = latest.get(run.photoId);
    if (!existing || existing.createdAt <= run.createdAt) latest.set(run.photoId, run);
  }
  return [...latest.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export function summarizeRealBenchmark(runs: BenchmarkRunResult[]): BenchmarkSummary {
  const latest = latestRunPerPhoto(runs);
  const single = latest.filter((run) => run.label.kind === 'single');
  const multi = latest.filter((run) => run.label.kind === 'multi');
  return {
    latestPerPhoto: latest.length,
    allRuns: runs.length,
    single: summarizeGroup(single),
    multi: summarizeGroup(multi),
    total: summarizeGroup(latest),
  };
}

export function benchmarkPhotoMeta(record: BenchmarkPhotoRecord): BenchmarkPhotoMeta {
  return {
    id: record.id,
    fileName: record.fileName,
    mimeType: record.mimeType,
    size: record.size,
    width: record.width,
    height: record.height,
    createdAt: record.createdAt,
  };
}

/** JSON export contains metadata, labels and results only. Photos never leave the browser. */
export function buildBenchmarkExportText(
  photos: BenchmarkPhotoMeta[],
  labels: BenchmarkLabel[],
  runs: BenchmarkRunResult[]
): string {
  const latest = latestRunPerPhoto(runs);
  return JSON.stringify(
    {
      schema: 'pokescan-real-photo-benchmark-v1',
      exportedAt: new Date().toISOString(),
      notice: 'Private local benchmark export. Contains labels and result records only, no photo blobs.',
      photos,
      labels,
      latestRuns: latest,
      summary: summarizeRealBenchmark(runs),
    },
    null,
    2
  );
}

/** Snapshot a catalogue candidate into an editable ground-truth card. */
export function truthCardFromCandidate(candidate: IdentifiedCard): BenchmarkTruthCard {
  const collector = candidate.localId;
  return {
    key: candidate.key,
    language: candidate.language,
    id: candidate.id,
    name: candidate.name,
    setName: candidate.setName,
    expansion: candidate.setName,
    localId: candidate.localId,
    collectorNumber: collector,
    setOfficial: candidate.setOfficial,
    setTotal: candidate.setTotal,
  };
}

/* ------------------------------------------------------------------ */
/* Separate private IndexedDB storage                                  */
/* ------------------------------------------------------------------ */

function openBenchmarkDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('This browser does not support local benchmark storage (IndexedDB).'));
      return;
    }
    const request = indexedDB.open(BENCHMARK_DB_NAME, BENCHMARK_DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(BENCHMARK_PHOTOS_STORE)) {
        db.createObjectStore(BENCHMARK_PHOTOS_STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(BENCHMARK_LABELS_STORE)) {
        db.createObjectStore(BENCHMARK_LABELS_STORE, { keyPath: 'photoId' });
      }
      if (!db.objectStoreNames.contains(BENCHMARK_RUNS_STORE)) {
        const store = db.createObjectStore(BENCHMARK_RUNS_STORE, { keyPath: 'id' });
        store.createIndex('photoId', 'photoId', { unique: false });
        store.createIndex('createdAt', 'createdAt', { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error('Private benchmark storage could not be opened.'));
    request.onblocked = () => reject(new Error('Private benchmark storage is blocked by another tab.'));
  });
}

function idbRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Benchmark storage request failed.'));
  });
}

function idbTransactionDone(transaction: IDBTransaction, message: string): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error(message));
    transaction.onabort = () => reject(transaction.error ?? new Error(message));
  });
}

export async function listBenchmarkPhotos(): Promise<BenchmarkPhotoRecord[]> {
  const db = await openBenchmarkDb();
  try {
    const tx = db.transaction(BENCHMARK_PHOTOS_STORE, 'readonly');
    const rows = await idbRequest(tx.objectStore(BENCHMARK_PHOTOS_STORE).getAll() as IDBRequest<BenchmarkPhotoRecord[]>);
    return rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } finally {
    db.close();
  }
}

export async function saveBenchmarkPhoto(record: BenchmarkPhotoRecord): Promise<void> {
  const db = await openBenchmarkDb();
  try {
    const tx = db.transaction(BENCHMARK_PHOTOS_STORE, 'readwrite');
    tx.objectStore(BENCHMARK_PHOTOS_STORE).put(record);
    await idbTransactionDone(tx, 'The photo could not be saved.');
  } finally {
    db.close();
  }
}

export async function deleteBenchmarkPhoto(photoId: string): Promise<void> {
  const db = await openBenchmarkDb();
  try {
    const tx = db.transaction([BENCHMARK_PHOTOS_STORE, BENCHMARK_LABELS_STORE, BENCHMARK_RUNS_STORE], 'readwrite');
    tx.objectStore(BENCHMARK_PHOTOS_STORE).delete(photoId);
    tx.objectStore(BENCHMARK_LABELS_STORE).delete(photoId);
    const runsStore = tx.objectStore(BENCHMARK_RUNS_STORE);
    const keys = await idbRequest(runsStore.index('photoId').getAllKeys(photoId));
    for (const key of keys) runsStore.delete(key);
    await idbTransactionDone(tx, 'The benchmark photo could not be deleted.');
  } finally {
    db.close();
  }
}

export async function listBenchmarkLabels(): Promise<BenchmarkLabel[]> {
  const db = await openBenchmarkDb();
  try {
    const tx = db.transaction(BENCHMARK_LABELS_STORE, 'readonly');
    return await idbRequest(tx.objectStore(BENCHMARK_LABELS_STORE).getAll() as IDBRequest<BenchmarkLabel[]>);
  } finally {
    db.close();
  }
}

export async function saveBenchmarkLabel(label: BenchmarkLabel): Promise<void> {
  const db = await openBenchmarkDb();
  try {
    const tx = db.transaction(BENCHMARK_LABELS_STORE, 'readwrite');
    tx.objectStore(BENCHMARK_LABELS_STORE).put(label);
    await idbTransactionDone(tx, 'The ground-truth label could not be saved.');
  } finally {
    db.close();
  }
}

export async function listBenchmarkRuns(): Promise<BenchmarkRunResult[]> {
  const db = await openBenchmarkDb();
  try {
    const tx = db.transaction(BENCHMARK_RUNS_STORE, 'readonly');
    const rows = await idbRequest(tx.objectStore(BENCHMARK_RUNS_STORE).getAll() as IDBRequest<BenchmarkRunResult[]>);
    return rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } finally {
    db.close();
  }
}

export async function saveBenchmarkRun(run: BenchmarkRunResult): Promise<void> {
  const db = await openBenchmarkDb();
  try {
    const tx = db.transaction(BENCHMARK_RUNS_STORE, 'readwrite');
    tx.objectStore(BENCHMARK_RUNS_STORE).put(run);
    await idbTransactionDone(tx, 'The benchmark result could not be saved.');
  } finally {
    db.close();
  }
}

/** Delete every photo, label and run from the private benchmark database only. */
export async function clearBenchmarkData(): Promise<void> {
  const db = await openBenchmarkDb();
  try {
    const tx = db.transaction([BENCHMARK_PHOTOS_STORE, BENCHMARK_LABELS_STORE, BENCHMARK_RUNS_STORE], 'readwrite');
    tx.objectStore(BENCHMARK_PHOTOS_STORE).clear();
    tx.objectStore(BENCHMARK_LABELS_STORE).clear();
    tx.objectStore(BENCHMARK_RUNS_STORE).clear();
    await idbTransactionDone(tx, 'Benchmark data could not be cleared.');
  } finally {
    db.close();
  }
}

/**
 * Build a production-compatible PhotoInput from a private benchmark photo.
 * Uses the same upload preprocessing as the normal scanner.
 */
export async function benchmarkPhotoToInput(
  record: BenchmarkPhotoRecord
): Promise<{ dataUrl: string; width: number; height: number }> {
  const { fileToPhoto } = await import('@/lib/image');
  const file = new File([record.blob], record.fileName, { type: record.mimeType || record.blob.type || 'image/jpeg' });
  return fileToPhoto(file);
}
