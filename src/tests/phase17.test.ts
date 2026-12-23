import { describe, expect, it, vi } from 'vitest';
import type {
  IdentifiedCard,
  MultiScanCard,
  MultiScanResult,
  PhotoInput,
  VariantOption,
} from '@/types';
import {
  applyJobResult,
  commitPendingPhoto,
  discardPendingPhoto,
  enqueuePhotoJob,
  jobStatusFromDecisions,
  makePendingPhoto,
  makePhotoJob,
  markJobFailed,
  markJobProcessing,
  nextCapturedJob,
  photoQueueConcurrency,
  queueOrder,
  removeJob,
  resetInterruptedJobs,
  retryJob,
  sanitizePhotoJobs,
  summarizeQueue,
  updateJobProgress,
} from '@/lib/photoQueue';
import { evaluatePhotoResult, resolvePhotoJobCard } from '@/lib/photoScanRules';
import {
  buildCollectionEntry,
  collectionFingerprint,
  collectionPriceFor,
  countCollection,
  sanitizeCollectionEntry,
} from '@/lib/collection';
import { verifyIdentification } from '@/lib/multiScan';
import { isUsableCameraTrack } from '@/lib/camera';
import {
  CARDMARKET_NOT_CONNECTED_MESSAGE,
  fetchCardmarketConnectionStatus,
  notConnectedCardmarketStatus,
} from '@/lib/cardmarketConnection';
import type { OcrParse } from '@/types';

function photo(index = 1): PhotoInput {
  // A distinct data URL per photo gives each capture its own fingerprint.
  return { dataUrl: `data:image/jpeg;base64,PHOTO-${index}`, width: 1200, height: 1600 };
}

function guideVariant(verified = true): VariantOption {
  return {
    id: 'normal',
    finish: 'normal',
    finishLabel: 'Normal',
    detail: '',
    ...(verified ? { cardmarketProductId: 101 } : {}),
    guideLow: verified ? 9 : 99,
    guideUpdated: '2026-01-01T00:00:00.000Z',
    cardmarketGuide: {
      productId: verified ? 101 : null,
      mappingStatus: verified ? 'verified' : 'unverified',
      mappingReason: verified ? 'Exact product match.' : 'Not verified.',
      priceColumn: 'regular',
      priceColumnReason: 'Regular column.',
      fields: verified ? { trend: 12, low: 9, avg: 11, avg1: 12, avg7: 11, avg30: 10 } : null,
      trend: verified ? 12 : null,
      low: verified ? 9 : null,
      priceUpdatedAt: '2026-01-01T00:00:00.000Z',
      source: 'cardmarket-official',
      note: '',
    },
  };
}

function card(overrides: Partial<IdentifiedCard> = {}): IdentifiedCard {
  const language = overrides.language ?? 'en';
  const id = overrides.id ?? 'base1-4';
  return {
    key: `${language}:${id}`,
    id,
    name: 'Charizard',
    localId: '4',
    language,
    tcgdexLanguage: language === 'ja' ? 'ja' : 'en',
    imageBase: null,
    setName: 'Base Set',
    setId: 'base1',
    setOfficial: 102,
    setTotal: 102,
    rarity: 'Rare Holo',
    rarityLabel: 'Rare Holo',
    rarityCode: 'R',
    category: 'Pokemon',
    variants: [guideVariant()],
    matchScore: 0.96,
    matchReasons: ['Name and number agree.'],
    confidence: 'high',
    matchNameScore: 0.96,
    matchNumberScore: 1,
    visualScore: 0.9,
    matchTotalMatched: true,
    ...overrides,
  };
}

function multiCard(overrides: Partial<MultiScanCard> = {}): MultiScanCard {
  return {
    id: 'card-1',
    index: 0,
    corners: [],
    box: { x: 0, y: 0, width: 100, height: 140 },
    center: { x: 50, y: 70 },
    angleDeg: 0,
    widthPx: 100,
    heightPx: 140,
    areaFraction: 0.5,
    detectionScore: 0.9,
    detectionSource: 'foreground',
    cardKind: 'face',
    cropDataUrl: 'data:image/jpeg;base64,CROP',
    passLog: { detection: [], enhancement: [], ocr: [], artwork: [], catalogue: [], verification: [] },
    status: 'verified',
    reading: null,
    parse: null,
    candidates: [card()],
    selectedKey: 'en:base1-4',
    autoKey: 'en:base1-4',
    confidence: 'high',
    warnings: [],
    conflicts: [],
    ocrError: null,
    finishHint: null,
    processingMs: 100,
    passTimingsMs: {},
    ...overrides,
  };
}

function multiResult(cards: MultiScanCard[], index = 1): MultiScanResult {
  return {
    id: `result-${index}`,
    createdAt: '2026-01-01T00:00:00.000Z',
    photo: photo(index),
    overlayDataUrl: '',
    cards,
    totalFound: cards.length,
    discardedCandidates: 0,
    method: 'foreground',
    totalMs: 1234,
    warnings: [],
    debug: [],
  };
}

function parseWithNumber(localId: string, total: string | null = '102'): OcrParse {
  return {
    rawTop: 'Charizard',
    rawBottom: `${localId}/${total ?? ''}`,
    cleanedLines: ['Charizard'],
    nameQueries: ['Charizard'],
    number: { localId, total, raw: `${localId}/${total ?? ''}` },
    script: 'latin',
    languageScores: { en: 1 },
    explicitLanguage: null,
    suggestedLanguage: 'en',
    setCodeCandidates: [],
    debug: [],
  };
}

describe('Phase 17 photo queue', () => {
  it('keeps every photo captured quickly, in capture order, while the first is processing', () => {
    const first = makePhotoJob(photo(1), 1, 'camera', { now: '2026-01-01T00:00:01.000Z', id: 'job-1' });
    let jobs = [first];
    jobs = markJobProcessing(jobs, 'job-1', '2026-01-01T00:00:02.000Z');
    jobs = enqueuePhotoJob(jobs, photo(2), 'camera', { now: '2026-01-01T00:00:03.000Z', id: 'job-2' }).jobs;
    jobs = enqueuePhotoJob(jobs, photo(3), 'camera', { now: '2026-01-01T00:00:04.000Z', id: 'job-3' }).jobs;

    expect(queueOrder(jobs).map((job) => job.captureOrder)).toEqual([1, 2, 3]);
    expect(jobs.find((job) => job.id === 'job-1')?.status).toBe('processing');
    expect(jobs.find((job) => job.id === 'job-2')?.status).toBe('captured');
    expect(jobs.find((job) => job.id === 'job-3')?.status).toBe('captured');
    expect(nextCapturedJob(jobs)?.id).toBe('job-2');
    // The shutter does not block: photos 2 and 3 were queued while photo 1 processed.
    expect(summarizeQueue(jobs)).toMatchObject({ total: 3, processing: 1, captured: 2 });
  });

  it('runs asynchronously with device-based concurrency and no uncontrolled parallel OCR', () => {
    expect(photoQueueConcurrency(true, 8)).toBe(1);
    expect(photoQueueConcurrency(false, 8)).toBe(2);
    expect(photoQueueConcurrency(false, 2)).toBe(1);

    // A desktop-like queue can process two photos, then picks the oldest waiting one.
    let jobs = [
      makePhotoJob(photo(1), 1, 'camera', { id: 'a' }),
      makePhotoJob(photo(2), 2, 'camera', { id: 'b' }),
      makePhotoJob(photo(3), 3, 'camera', { id: 'c' }),
    ];
    jobs = markJobProcessing(jobs, 'a');
    jobs = markJobProcessing(jobs, 'b');
    expect(summarizeQueue(jobs).processing).toBe(2);
    expect(nextCapturedJob(jobs)?.id).toBe('c');
  });

  it('attaches each result only to its own job and never to a removed or newer photo', () => {
    let jobs = [
      makePhotoJob(photo(1), 1, 'camera', { id: 'job-a' }),
      makePhotoJob(photo(2), 2, 'camera', { id: 'job-b' }),
    ];
    jobs = markJobProcessing(jobs, 'job-a');
    jobs = markJobProcessing(jobs, 'job-b');
    const resultA = multiResult([multiCard()], 1);
    const resultB = multiResult([multiCard({ id: 'card-b', candidates: [card({ id: 'base1-2', name: 'Blastoise', localId: '2' })], selectedKey: 'en:base1-2' })], 2);

    // Even if job B finishes first, the result stays on job B.
    let updated = applyJobResult(jobs, 'job-b', { result: resultB, decisions: [], status: 'added', processingMs: 500 });
    expect(updated.find((job) => job.id === 'job-b')?.result?.id).toBe('result-2');
    expect(updated.find((job) => job.id === 'job-a')?.result).toBeUndefined();

    updated = applyJobResult(updated, 'job-a', { result: resultA, decisions: [], status: 'added', processingMs: 700 });
    expect(updated.find((job) => job.id === 'job-a')?.result?.id).toBe('result-1');

    // A result for a removed job changes nothing, and a stale result cannot overwrite a non-processing job.
    const removed = removeJob(updated, 'job-a');
    const afterRemoved = applyJobResult(removed, 'job-a', { result: resultA, decisions: [], status: 'added', processingMs: 900 });
    expect(afterRemoved.map((job) => job.id)).toEqual(['job-b']);
    const stale = applyJobResult(updated, 'job-b', { result: resultA, decisions: [], status: 'added', processingMs: 999 });
    expect(stale.find((job) => job.id === 'job-b')?.result?.id).toBe('result-2');
  });

  it('removes one queued photograph without touching the others', () => {
    let jobs = [
      makePhotoJob(photo(1), 1, 'camera', { id: 'a' }),
      makePhotoJob(photo(2), 2, 'camera', { id: 'b' }),
      makePhotoJob(photo(3), 3, 'camera', { id: 'c' }),
    ];
    jobs = removeJob(jobs, 'b');
    expect(jobs.map((job) => job.id)).toEqual(['a', 'c']);
    expect(queueOrder(jobs).map((job) => job.captureOrder)).toEqual([1, 3]);
  });

  it('retakes a photograph before it enters the queue', () => {
    const pending = makePendingPhoto(photo(7), 'camera', '2026-01-01T00:00:07.000Z');
    expect(pending.source).toBe('camera');
    // Retake discards the preview and leaves the queue unchanged.
    const afterRetake = discardPendingPhoto();
    expect(afterRetake).toBeNull();
    const jobsBefore: ReturnType<typeof makePhotoJob>[] = [];
    expect(jobsBefore).toHaveLength(0);
    // Only "Use photo" commits it.
    const committed = commitPendingPhoto(jobsBefore, pending);
    expect(committed.jobs).toHaveLength(1);
    expect(committed.job.capturedAt).toBe('2026-01-01T00:00:07.000Z');
    expect(committed.job.status).toBe('captured');
  });

  it('recovers a failed OCR job without losing the photo and moves to the next job', () => {
    let jobs = [
      makePhotoJob(photo(1), 1, 'camera', { id: 'fail' }),
      makePhotoJob(photo(2), 2, 'camera', { id: 'next' }),
    ];
    jobs = markJobProcessing(jobs, 'fail');
    jobs = updateJobProgress(jobs, 'fail', 42, 'Reading the card name…');
    jobs = markJobFailed(jobs, 'fail', 'RuntimeError: out of memory');
    const failed = jobs.find((job) => job.id === 'fail');
    expect(failed?.status).toBe('failed');
    expect(failed?.error).toContain('out of memory');
    expect(failed?.photo.dataUrl).toBe(photo(1).dataUrl);
    // The next photo still gets analyzed.
    expect(nextCapturedJob(jobs)?.id).toBe('next');
    jobs = retryJob(jobs, 'fail');
    expect(jobs.find((job) => job.id === 'fail')).toMatchObject({ status: 'captured', error: null, result: null });
    expect(jobs.find((job) => job.id === 'fail')?.photo.dataUrl).toBe(photo(1).dataUrl);
  });

  it('survives a refresh: stored jobs validate, interrupted processing returns to Captured, and results stay on their own photo', () => {
    const done = { ...makePhotoJob(photo(1), 1, 'camera', { id: 'done' }), status: 'added' as const, result: multiResult([multiCard()], 1), decisions: [], processingMs: 800 };
    const interrupted = { ...makePhotoJob(photo(2), 2, 'camera', { id: 'interrupted' }), status: 'processing' as const, progress: { percent: 50, message: 'OCR' } };
    const stored = JSON.parse(JSON.stringify([done, interrupted])) as unknown[];
    const restored = sanitizePhotoJobs(stored);
    expect(restored.map((job) => job.id)).toEqual(['done', 'interrupted']);
    expect(restored.find((job) => job.id === 'done')?.result?.photo.dataUrl).toBe(photo(1).dataUrl);
    expect(restored.find((job) => job.id === 'interrupted')?.status).toBe('captured');
    expect(restored.find((job) => job.id === 'interrupted')?.progress).toBeUndefined();
    // A finished status without its own result is queued again, never trusted blind.
    const broken = sanitizePhotoJobs([{ ...done, result: null }]);
    expect(broken[0].status).toBe('captured');
    expect(resetInterruptedJobs([interrupted])[0].status).toBe('captured');
  });

  it('recovers camera state helpers: muted, ended and live tracks', () => {
    const stream = (state: string, muted: boolean) =>
      ({ getVideoTracks: () => [{ readyState: state, muted }] }) as unknown as MediaStream;
    expect(isUsableCameraTrack(stream('live', false))).toBe(true);
    expect(isUsableCameraTrack(stream('live', true))).toBe(false);
    expect(isUsableCameraTrack(stream('ended', false))).toBe(false);
    expect(isUsableCameraTrack(null)).toBe(false);
  });
});

describe('Phase 17 exact-printing protection and outcomes', () => {
  it('does not accept an incorrect OCR collector number as a verified match', () => {
    const candidate = card({ matchNumberScore: 0.2, matchTotalMatched: false, matchNameScore: 0.95 });
    const outcome = verifyIdentification([candidate], parseWithNumber('99'));
    expect(outcome.status).not.toBe('verified');
    expect(outcome.conflicts.join(' ')).toMatch(/collector number|does not agree/i);
  });

  it('does not auto-verify a similar-looking reprint when the collector number is missing', () => {
    const first = card({ key: 'en:base1-4', id: 'base1-4', visualScore: 0.9, matchNumberScore: 0 });
    const second = card({ key: 'en:base2-4', id: 'base2-4', setName: 'Base Set 2', visualScore: 0.88, matchNumberScore: 0 });
    const parse: OcrParse = {
      ...parseWithNumber('4'),
      number: null,
    };
    const outcome = verifyIdentification([first, second], parse);
    expect(outcome.status).toBe('needs-review');
    expect(outcome.status).not.toBe('verified');
    expect(outcome.autoKey).toBe('en:base1-4');
    expect(outcome.conflicts.join(' ')).toMatch(/almost the same artwork/i);
  });

  it('keeps Japanese and English cards as separate printings', () => {
    const en = card();
    const ja = card({ id: 'PMCG4-015', localId: '015', name: 'リザードン', language: 'ja', key: 'ja:PMCG4-015', setName: 'PMCG4', setId: 'PMCG4', variants: [guideVariant(false)] });
    const job = makePhotoJob(photo(1), 1, 'camera', { id: 'job-ja' });
    const result = multiResult([
      multiCard({ id: 'en-card', index: 0, candidates: [en], selectedKey: en.key }),
      multiCard({ id: 'ja-card', index: 1, candidates: [ja], selectedKey: ja.key, status: 'uncertain', parse: parseWithNumber('015', null) }),
    ]);
    const evaluated = evaluatePhotoResult(job, result, { condition: 'NM' });
    expect(evaluated.decisions[0].status).toBe('added');
    expect(evaluated.entries[0].language).toBe('en');
    expect(evaluated.decisions[1].status).toBe('identified');
    expect(evaluated.decisions[1].uncertain).toBe(true);
    expect(evaluated.entries).toHaveLength(1);
    expect(evaluated.status).toBe('identified');
  });

  it('never adds a card back as a guessed card face', () => {
    const job = makePhotoJob(photo(1), 1, 'camera', { id: 'job-back' });
    const back = multiCard({ status: 'card-back', cardKind: 'back', candidates: [], selectedKey: null, autoKey: null });
    const evaluated = evaluatePhotoResult(job, multiResult([back]), { condition: 'NM' });
    expect(evaluated.entries).toHaveLength(0);
    expect(evaluated.decisions[0].status).toBe('needs-review');
    expect(evaluated.decisions[0].reason).toMatch(/back of a Pokémon card/i);
    const resolved = resolvePhotoJobCard({ ...job, result: multiResult([back]), status: 'needs-review', decisions: evaluated.decisions }, 0, {
      candidate: card(),
      confidence: 'confirmed',
      condition: 'NM',
    });
    expect(resolved.entry).toBeNull();
    expect(resolved.error).toMatch(/card back/i);
  });

  it('handles multiple cards in one photograph independently and keeps them in capture order', () => {
    const verified = card();
    const reviewCandidate = card({ key: 'en:base1-2', id: 'base1-2', name: 'Blastoise', localId: '2', matchNumberScore: 0.4 });
    const job = makePhotoJob(photo(1), 1, 'camera', { id: 'job-multi' });
    const result = multiResult([
      multiCard({ id: 'a', index: 0, candidates: [verified], selectedKey: verified.key }),
      multiCard({ id: 'b', index: 1, candidates: [reviewCandidate], selectedKey: null, status: 'needs-review', conflicts: ['Collector number does not agree.'] }),
    ]);
    const evaluated = evaluatePhotoResult(job, result, { condition: 'NM' });
    expect(evaluated.decisions.map((decision) => decision.status)).toEqual(['added', 'needs-review']);
    expect(evaluated.entries).toHaveLength(1);
    expect(evaluated.entries[0].cardIndex).toBe(0);
    expect(evaluated.status).toBe('needs-review');
    expect(jobStatusFromDecisions(evaluated.decisions)).toBe('needs-review');
  });

  it('auto-adds only verified cards and never attaches a price to an uncertain card', () => {
    const job = makePhotoJob(photo(1), 1, 'camera', { id: 'job-uncertain' });
    const verifiedCard = card();
    const uncertainCard = card({ key: 'en:base2-4', id: 'base2-4', name: 'Charizard', setName: 'Base Set 2', matchNumberScore: 0, matchTotalMatched: false, confidence: 'medium' });
    const result = multiResult([
      multiCard({ id: 'v', index: 0, candidates: [verifiedCard], selectedKey: verifiedCard.key }),
      multiCard({ id: 'u', index: 1, candidates: [uncertainCard], selectedKey: uncertainCard.key, status: 'uncertain', confidence: 'medium', conflicts: ['The collector number was not confirmed.'] }),
    ]);
    const evaluated = evaluatePhotoResult(job, result, { condition: 'NM' });
    expect(evaluated.decisions[0].status).toBe('added');
    expect(evaluated.entries).toHaveLength(1);
    expect(evaluated.entries[0].price?.amountEur).toBe(12);
    expect(evaluated.entries[0].price?.label).toMatch(/Price Guide/i);

    const uncertainEntry = buildCollectionEntry({
      id: 'uncertain-entry',
      photoJobId: job.id,
      cardIndex: 1,
      fingerprint: collectionFingerprint(job.fingerprint, 1, uncertainCard.key),
      capturedAt: job.capturedAt,
      source: 'photo',
      confidence: 'uncertain',
      card: uncertainCard,
      variant: guideVariant(),
      condition: 'NM',
      imageDataUrl: 'data:image/jpeg;base64,CROP',
    });
    expect(uncertainEntry.price).toBeNull();
    expect(uncertainEntry.confidence).toBe('uncertain');
  });

  it('prevents accidental duplicate adds from the same photograph', () => {
    const job = makePhotoJob(photo(1), 1, 'camera', { id: 'job-dup' });
    const result = multiResult([multiCard()]);
    const first = evaluatePhotoResult(job, result, { condition: 'NM', createId: () => 'entry-1' });
    expect(first.entries).toHaveLength(1);
    const fingerprint = first.entries[0].fingerprint;
    const second = evaluatePhotoResult(job, result, {
      condition: 'NM',
      existingFingerprints: new Set([fingerprint]),
      createId: () => 'entry-2',
    });
    expect(second.entries).toHaveLength(0);
    expect(second.decisions[0]).toMatchObject({ status: 'added', duplicate: true });
    expect(second.status).toBe('added');
    expect(countCollection([first.entries[0]])).toEqual({ total: 1, verified: 1, uncertain: 0, confirmed: 0 });
  });

  it('manual confirmation can upgrade an uncertain card, while "add as uncertain" still has no price', () => {
    const uncertainCard = card();
    const job = makePhotoJob(photo(1), 1, 'camera', { id: 'job-manual' });
    const result = multiResult([multiCard({ candidates: [uncertainCard], selectedKey: null, status: 'uncertain', confidence: 'medium' })]);
    const baseJob = { ...job, status: 'identified' as const, result, decisions: [{ cardIndex: 0, status: 'identified' as const, candidateKey: uncertainCard.key, candidateName: uncertainCard.name, uncertain: true, condition: 'NM' as const, reason: 'Check the number.', collectionEntryId: null }] };

    const asUncertain = resolvePhotoJobCard(baseJob, 0, {
      candidate: null,
      confidence: 'uncertain',
      condition: 'NM',
      createId: () => 'u-1',
    });
    expect(asUncertain.entry?.confidence).toBe('uncertain');
    expect(asUncertain.entry?.price).toBeNull();
    expect(asUncertain.job.status).toBe('added');
    expect(asUncertain.job.decisions?.[0]).toMatchObject({ status: 'added', uncertain: true });

    const confirmed = resolvePhotoJobCard(baseJob, 0, {
      candidate: uncertainCard,
      confidence: 'confirmed',
      condition: 'NM',
      createId: () => 'c-1',
    });
    expect(confirmed.entry?.confidence).toBe('confirmed');
    expect(confirmed.entry?.price?.amountEur).toBe(12);
    expect(confirmed.job.result?.cards[0].status).toBe('confirmed');
    expect(confirmed.job.decisions?.[0]).toMatchObject({ status: 'added', confirmedByUser: true, uncertain: false });
    expect(confirmed.job.status).toBe('added');
  });

  it('does not fabricate prices or product IDs when Cardmarket mapping is unavailable or unverified', () => {
    const unverified = card({ variants: [guideVariant(false)] });
    expect(collectionPriceFor(unverified, unverified.variants[0], 'NM')).toBeNull();
    const noVariant = card({ variants: [] });
    expect(collectionPriceFor(noVariant, null, 'NM')).toBeNull();
    expect(collectionPriceFor(noVariant, noVariant.variants[0], 'NM')).toBeNull();

    // Stored uncertain entries lose any lingering price on load.
    const sanitized = sanitizeCollectionEntry({
      id: 'stored',
      card: card(),
      confidence: 'uncertain',
      price: { kind: 'guide', amountEur: 12, label: 'Guide', source: 'Cardmarket', updatedAt: null, caveat: '' },
    });
    expect(sanitized?.price).toBeNull();
  });

  it('shows a clear Cardmarket unavailable state and never leaks server secrets', async () => {
    const notConfigured = notConnectedCardmarketStatus();
    expect(notConfigured.listingsConfigured).toBe(false);
    expect(notConfigured.mode).toBe('price-guide-only');
    expect(notConfigured.message).toBe(CARDMARKET_NOT_CONNECTED_MESSAGE);

    const fetcher = vi.fn(async () =>
      new Response(JSON.stringify({ status: 'not-configured', reason: 'Add server secrets.' }), {
        status: 501,
        headers: { 'Content-Type': 'application/json' },
      })
    ) as unknown as typeof fetch;
    const status = await fetchCardmarketConnectionStatus(fetcher);
    expect(status.listingsConfigured).toBe(false);
    expect(status.provider).toBeNull();
    expect(status.message).toMatch(/not connected/i);

    const { handleCardmarketStatusRequest } = await import('../../server/cardmarketListings.mjs');
    const response = handleCardmarketStatusRequest(
      new Request('https://example.test/api/cardmarket/status', { method: 'GET' }),
      { CARDMARKET_LISTINGS_API_KEY: 'super-secret-key', CARDMARKET_LISTINGS_API_URL: 'https://provider.test/api' }
    );
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.listingsConfigured).toBe(true);
    expect(JSON.stringify(body)).not.toContain('super-secret-key');
    expect(JSON.stringify(body)).not.toContain('provider.test');

    const off = handleCardmarketStatusRequest(new Request('https://example.test/api/cardmarket/status'), {});
    const offBody = await off.json();
    expect(offBody.listingsConfigured).toBe(false);
    expect(offBody.mode).toBe('price-guide-only');
  });
});
