import type { MultiScanResult, PhotoInput } from '@/types';
import { hashPhotoFingerprint } from '@/lib/bulkBatch';
import {
  PHOTO_QUEUE_STORE,
  openDatabase,
  requestToPromise,
  transactionToPromise,
} from '@/lib/localDb';

/**
 * Asynchronous photograph queue for the photo-first scanner.
 *
 * Each photograph is one job with its own id, image and result. A result is
 * applied only to the job that is still in the processing state, so a slow
 * result can never attach to a newer photograph or to a removed job.
 */
export type PhotoJobStatus = 'captured' | 'processing' | 'identified' | 'added' | 'needs-review' | 'failed';

export interface PhotoJobDecision {
  cardIndex: number;
  status: 'added' | 'identified' | 'needs-review';
  candidateKey: string | null;
  candidateName: string | null;
  /** True when the card was added with a visible uncertainty marker. */
  uncertain: boolean;
  condition: 'NM' | 'EX' | 'GD' | 'LP' | 'MP' | 'PO' | 'PL';
  reason: string | null;
  collectionEntryId: string | null;
  /** True when the user chose the exact printing after an uncertain result. */
  confirmedByUser?: boolean;
  /** True when the same photo was already added and duplicate adding was blocked. */
  duplicate?: boolean;
}

export interface PhotoJob {
  id: string;
  /** Monotonic capture order. The queue is always shown and saved in this order. */
  captureOrder: number;
  capturedAt: string;
  photo: PhotoInput;
  source: 'camera' | 'upload';
  fingerprint: string;
  status: PhotoJobStatus;
  progress?: { percent: number; message: string };
  result?: MultiScanResult | null;
  decisions?: PhotoJobDecision[];
  error?: string | null;
  processingMs?: number | null;
  updatedAt: string;
}

export const PHOTO_QUEUE_LIMIT = 30;

/** A captured photograph that is shown for Retake / Use photo before it enters the queue. */
export interface PendingPhoto {
  /** One id per capture; the queue job keeps this id so trace and preview match. */
  id: string;
  photo: PhotoInput;
  source: 'camera' | 'upload';
  capturedAt: string;
}

export function makePendingPhoto(
  photo: PhotoInput,
  source: PendingPhoto['source'] = 'camera',
  now: string = new Date().toISOString(),
  id: string = makePhotoJobId()
): PendingPhoto {
  return { id, photo, source, capturedAt: now };
}

/** Retake discards the pending photo. It is not in the queue yet. */
export function discardPendingPhoto(): null {
  return null;
}

/** Use photo commits the pending photo to the queue in capture order. */
export function commitPendingPhoto(
  jobs: PhotoJob[],
  pending: PendingPhoto
): { jobs: PhotoJob[]; job: PhotoJob } {
  return enqueuePhotoJob(jobs, pending.photo, pending.source, { now: pending.capturedAt, id: pending.id });
}

export function makePhotoJobId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `photo-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function photoFingerprint(photo: PhotoInput): string {
  return hashPhotoFingerprint(photo);
}

export function nextCaptureOrder(jobs: Array<Pick<PhotoJob, 'captureOrder'>>): number {
  return jobs.reduce((highest, job) => Math.max(highest, job.captureOrder), 0) + 1;
}

export function queueOrder(jobs: PhotoJob[]): PhotoJob[] {
  return [...jobs].sort((a, b) => a.captureOrder - b.captureOrder);
}

export function makePhotoJob(
  photo: PhotoInput,
  captureOrder: number,
  source: PhotoJob['source'] = 'camera',
  options: { now?: string; id?: string } = {}
): PhotoJob {
  const now = options.now ?? new Date().toISOString();
  return {
    id: options.id ?? makePhotoJobId(),
    captureOrder,
    capturedAt: now,
    photo,
    source,
    fingerprint: photoFingerprint(photo),
    status: 'captured',
    updatedAt: now,
  };
}

/**
 * Add one photograph to the queue. The new job starts in the Captured state.
 * Old finished jobs are trimmed, but unfinished and review jobs are kept.
 */
export function enqueuePhotoJob(
  jobs: PhotoJob[],
  photo: PhotoInput,
  source: PhotoJob['source'] = 'camera',
  options: { now?: string; id?: string } = {}
): { jobs: PhotoJob[]; job: PhotoJob } {
  const job = makePhotoJob(photo, nextCaptureOrder(jobs), source, options);
  return { jobs: trimQueue([...jobs, job]), job };
}

export function trimQueue(jobs: PhotoJob[], limit: number = PHOTO_QUEUE_LIMIT): PhotoJob[] {
  if (jobs.length <= limit) return jobs;
  const ordered = queueOrder(jobs);
  const finished = new Set<PhotoJobStatus>(['added']);
  const removable = ordered.filter((job) => finished.has(job.status));
  const removeIds = new Set<string>();
  for (const job of removable) {
    if (ordered.length - removeIds.size <= limit) break;
    removeIds.add(job.id);
  }
  return ordered.filter((job) => !removeIds.has(job.id));
}

/** Next photograph that is waiting for analysis. Oldest capture goes first. */
export function nextCapturedJob(jobs: PhotoJob[]): PhotoJob | null {
  return queueOrder(jobs).find((job) => job.status === 'captured') ?? null;
}

function patchJob(jobs: PhotoJob[], id: string, patch: (job: PhotoJob) => PhotoJob): PhotoJob[] {
  return jobs.map((job) => (job.id === id ? patch(job) : job));
}

export function markJobProcessing(jobs: PhotoJob[], id: string, now: string = new Date().toISOString()): PhotoJob[] {
  return patchJob(jobs, id, (job) =>
    job.status === 'captured'
      ? { ...job, status: 'processing', error: null, progress: { percent: 0, message: 'Starting analysis…' }, updatedAt: now }
      : job
  );
}

export function updateJobProgress(
  jobs: PhotoJob[],
  id: string,
  percent: number,
  message: string,
  now: string = new Date().toISOString()
): PhotoJob[] {
  return patchJob(jobs, id, (job) =>
    job.status === 'processing' ? { ...job, progress: { percent, message }, updatedAt: now } : job
  );
}

/** Hard scan budget. A timed-out photo becomes a clear Failed job that can be retried or removed. */
export const PHOTO_SCAN_TIMEOUT_MS = 60000;

export function scanTimeoutForDevice(mobile: boolean): number {
  return mobile ? PHOTO_SCAN_TIMEOUT_MS : PHOTO_SCAN_TIMEOUT_MS;
}

/** Processing jobs whose last progress update is older than the timeout budget. */
export function timedOutJobIds(
  jobs: PhotoJob[],
  nowMs: number = Date.now(),
  timeoutMs: number = PHOTO_SCAN_TIMEOUT_MS
): string[] {
  const cutOff = nowMs - timeoutMs;
  return jobs
    .filter((job) => {
      if (job.status !== 'processing') return false;
      const updated = Date.parse(job.updatedAt);
      return Number.isFinite(updated) && updated < cutOff;
    })
    .map((job) => job.id);
}

export function markJobTimedOut(
  jobs: PhotoJob[],
  id: string,
  timeoutMs: number = PHOTO_SCAN_TIMEOUT_MS,
  now: string = new Date().toISOString()
): PhotoJob[] {
  const seconds = Math.max(1, Math.round(timeoutMs / 1000));
  return patchJob(jobs, id, (job) =>
    job.status === 'processing'
      ? {
          ...job,
          status: 'failed',
          error: `The scan timed out after ${seconds} seconds. The photo is still saved. Tap Retry or remove it.`,
          progress: undefined,
          updatedAt: now,
        }
      : job
  );
}

export function markJobFailed(
  jobs: PhotoJob[],
  id: string,
  error: string,
  now: string = new Date().toISOString()
): PhotoJob[] {
  return patchJob(jobs, id, (job) =>
    job.status === 'processing' ? { ...job, status: 'failed', error, progress: undefined, updatedAt: now } : job
  );
}

/** Put a failed or processing job back into the queue without losing its photo. */
export function retryJob(jobs: PhotoJob[], id: string, now: string = new Date().toISOString()): PhotoJob[] {
  return patchJob(jobs, id, (job) =>
    job.status === 'failed'
      ? { ...job, status: 'captured', error: null, progress: undefined, result: null, decisions: undefined, updatedAt: now }
      : job
  );
}

/** Reset in-flight jobs after an app interruption. The photographs are kept. */
export function resetInterruptedJobs(jobs: PhotoJob[]): PhotoJob[] {
  return jobs.map((job) =>
    job.status === 'processing'
      ? { ...job, status: 'captured', progress: undefined, error: null }
      : job
  );
}

export function jobStatusFromDecisions(decisions: PhotoJobDecision[]): PhotoJobStatus {
  if (decisions.length === 0) return 'needs-review';
  if (decisions.every((decision) => decision.status === 'added')) return 'added';
  if (decisions.some((decision) => decision.status === 'needs-review')) return 'needs-review';
  return 'identified';
}

/**
 * Attach a completed analysis to the exact job that started it. If the job was
 * removed or is no longer processing, nothing changes: an old result can never
 * attach to another photograph.
 */
export function applyJobResult(
  jobs: PhotoJob[],
  id: string,
  input: {
    result: MultiScanResult;
    decisions: PhotoJobDecision[];
    status: PhotoJobStatus;
    processingMs: number;
    now?: string;
  }
): PhotoJob[] {
  const now = input.now ?? new Date().toISOString();
  return patchJob(jobs, id, (job) => {
    if (job.status !== 'processing' || job.id !== id) return job;
    return {
      ...job,
      status: input.status,
      result: input.result,
      decisions: input.decisions,
      error: null,
      progress: undefined,
      processingMs: input.processingMs,
      updatedAt: now,
    };
  });
}

export function removeJob(jobs: PhotoJob[], id: string): PhotoJob[] {
  return jobs.filter((job) => job.id !== id);
}

export function clearFinishedJobs(jobs: PhotoJob[]): PhotoJob[] {
  return jobs.filter((job) => job.status === 'processing' || job.status === 'captured' || job.status === 'needs-review' || job.status === 'identified');
}

export function summarizeQueue(jobs: PhotoJob[]): {
  total: number;
  captured: number;
  processing: number;
  identified: number;
  added: number;
  needsReview: number;
  failed: number;
  cardsAdded: number;
  cardsUncertain: number;
  cardsNeedsReview: number;
} {
  const counts = { total: jobs.length, captured: 0, processing: 0, identified: 0, added: 0, needsReview: 0, failed: 0, cardsAdded: 0, cardsUncertain: 0, cardsNeedsReview: 0 };
  for (const job of jobs) {
    if (job.status === 'captured') counts.captured += 1;
    else if (job.status === 'processing') counts.processing += 1;
    else if (job.status === 'identified') counts.identified += 1;
    else if (job.status === 'added') counts.added += 1;
    else if (job.status === 'needs-review') counts.needsReview += 1;
    else if (job.status === 'failed') counts.failed += 1;
    for (const decision of job.decisions ?? []) {
      if (decision.status === 'added') {
        if (!decision.duplicate) counts.cardsAdded += 1;
        if (decision.uncertain) counts.cardsUncertain += 1;
      } else if (decision.status === 'identified') counts.cardsUncertain += 1;
      else counts.cardsNeedsReview += 1;
    }
  }
  return counts;
}

/**
 * Processing concurrency: one job at a time on phones (memory safety), up to
 * two on desktop machines with enough cores. The OCR engine serialises actual
 * recognition calls itself, so this only overlaps image detection/CPU work.
 */
export function photoQueueConcurrency(mobile: boolean, hardwareConcurrency: number = 4): number {
  if (mobile) return 1;
  return hardwareConcurrency >= 4 ? 2 : 1;
}

const VALID_STATUSES = new Set<PhotoJobStatus>(['captured', 'processing', 'identified', 'added', 'needs-review', 'failed']);

/**
 * Validate a stored job and recover safely after a refresh. Any job that was
 * processing when the app closed returns to Captured so it runs again. A saved
 * result is accepted only when its own job id and status match the stored job.
 */
export function sanitizePhotoJob(raw: unknown): PhotoJob | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Partial<PhotoJob>;
  if (typeof value.id !== 'string' || !value.id) return null;
  if (!value.photo || typeof value.photo !== 'object') return null;
  if (typeof value.photo.dataUrl !== 'string' || !value.photo.dataUrl) return null;
  if (typeof value.photo.width !== 'number' || typeof value.photo.height !== 'number') return null;
  const captureOrder = typeof value.captureOrder === 'number' && Number.isFinite(value.captureOrder) ? value.captureOrder : 0;
  let status: PhotoJobStatus = VALID_STATUSES.has(value.status as PhotoJobStatus) ? (value.status as PhotoJobStatus) : 'captured';
  let progress = value.progress && typeof value.progress.percent === 'number' && typeof value.progress.message === 'string' ? value.progress : undefined;
  let error = typeof value.error === 'string' ? value.error : null;
  // Interrupted while processing: keep the photo and queue it again.
  if (status === 'processing') {
    status = 'captured';
    progress = undefined;
    error = null;
  }
  // A finished job without its own result cannot be trusted; queue it again.
  if ((status === 'added' || status === 'identified' || status === 'needs-review') && (!value.result || !value.result.id)) {
    status = 'captured';
    progress = undefined;
  }
  const result = value.result && typeof value.result === 'object' && Array.isArray(value.result.cards) ? value.result : null;
  const decisions = Array.isArray(value.decisions)
    ? value.decisions.filter((decision): decision is PhotoJobDecision => Boolean(decision && typeof decision === 'object' && typeof (decision as PhotoJobDecision).cardIndex === 'number'))
    : undefined;
  return {
    id: value.id,
    captureOrder,
    capturedAt: typeof value.capturedAt === 'string' ? value.capturedAt : new Date().toISOString(),
    photo: {
      dataUrl: value.photo.dataUrl,
      width: value.photo.width,
      height: value.photo.height,
      ...(typeof value.photo.originalWidth === 'number' && Number.isFinite(value.photo.originalWidth) ? { originalWidth: value.photo.originalWidth } : {}),
      ...(typeof value.photo.originalHeight === 'number' && Number.isFinite(value.photo.originalHeight) ? { originalHeight: value.photo.originalHeight } : {}),
      ...(value.photo.orientation === 'portrait' || value.photo.orientation === 'landscape' || value.photo.orientation === 'square'
        ? { orientation: value.photo.orientation }
        : {}),
      ...(typeof value.photo.captureMethod === 'string' ? { captureMethod: value.photo.captureMethod as PhotoInput['captureMethod'] } : {}),
    },
    source: value.source === 'upload' ? 'upload' : 'camera',
    fingerprint: typeof value.fingerprint === 'string' ? value.fingerprint : photoFingerprint(value.photo as PhotoInput),
    status,
    ...(progress ? { progress } : {}),
    result,
    ...(decisions ? { decisions } : {}),
    error,
    processingMs: typeof value.processingMs === 'number' ? value.processingMs : null,
    updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : new Date().toISOString(),
  };
}

export function sanitizePhotoJobs(raw: unknown[], limit: number = PHOTO_QUEUE_LIMIT): PhotoJob[] {
  const jobs: PhotoJob[] = [];
  for (const item of raw) {
    const job = sanitizePhotoJob(item);
    if (job) jobs.push(job);
  }
  // Keep the newest captures when an old store is too large.
  const ordered = queueOrder(jobs);
  const kept = ordered.length > limit ? ordered.slice(ordered.length - limit) : ordered;
  return resetInterruptedJobs(kept);
}

function stripForStorage(job: PhotoJob): PhotoJob {
  const copy = { ...job };
  delete copy.progress;
  return copy;
}

export async function listPhotoJobs(): Promise<PhotoJob[]> {
  try {
    const db = await openDatabase();
    try {
      const transaction = db.transaction(PHOTO_QUEUE_STORE, 'readonly');
      const records = await requestToPromise(
        transaction.objectStore(PHOTO_QUEUE_STORE).getAll() as IDBRequest<unknown[]>
      );
      return sanitizePhotoJobs(records);
    } finally {
      db.close();
    }
  } catch {
    return [];
  }
}

/** Save the complete queue in one transaction so it always matches the screen. */
export async function replacePhotoJobs(jobs: PhotoJob[]): Promise<void> {
  const db = await openDatabase();
  try {
    const transaction = db.transaction(PHOTO_QUEUE_STORE, 'readwrite');
    const store = transaction.objectStore(PHOTO_QUEUE_STORE);
    await requestToPromise(store.clear());
    for (const job of queueOrder(jobs)) {
      await requestToPromise(store.put(stripForStorage(job)));
    }
    await transactionToPromise(transaction, 'Could not save the photo queue.');
  } finally {
    db.close();
  }
}
