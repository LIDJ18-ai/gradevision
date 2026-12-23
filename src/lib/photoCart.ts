import type { IdentifiedCard, MultiScanCard } from '@/types';
import type { PhotoJob, PhotoJobDecision } from '@/lib/photoQueue';

export interface VerifiedJobCard {
  job: PhotoJob;
  card: MultiScanCard;
  decision: PhotoJobDecision;
  candidate: IdentifiedCard;
  /** One fingerprint per photograph, card index and printing. */
  fingerprint: string;
  confirmedByUser: boolean;
}

/**
 * Stable fingerprint for the automatic Cart addition. If the same photograph
 * is retried or processed twice, this fingerprint blocks a second addition.
 * A new photograph of the same physical card has a different fingerprint and
 * increases quantity on purpose.
 */
export function autoSourceFingerprint(job: Pick<PhotoJob, 'fingerprint'>, cardIndex: number, candidateKey: string): string {
  return `${job.fingerprint}:${cardIndex}:${candidateKey}`;
}

function decisionFor(job: PhotoJob, cardIndex: number): PhotoJobDecision | undefined {
  return job.decisions?.find((decision) => decision.cardIndex === cardIndex);
}

function candidateFor(job: PhotoJob, card: MultiScanCard, decision: PhotoJobDecision): IdentifiedCard | null {
  if (!job.result) return null;
  if (card.status === 'card-back' || card.cardKind === 'back') return null;
  if (card.detectionFailed || card.detectionSource === 'none') return null;
  if (decision.status !== 'added' || decision.uncertain || decision.duplicate) return null;
  const verified = card.status === 'verified' || card.status === 'confirmed' || decision.confirmedByUser === true;
  if (!verified) return null;
  const key = decision.candidateKey ?? card.selectedKey;
  if (key) {
    const exact = card.candidates.find((candidate) => candidate.key === key);
    if (exact) return exact;
  }
  if (card.status === 'confirmed' || decision.confirmedByUser) return null;
  return card.candidates.find((candidate) => candidate.key === card.selectedKey) ?? null;
}

/** Verified or user-confirmed cards that are safe to add to the Cart automatically. */
export function eligibleVerifiedCards(job: PhotoJob): VerifiedJobCard[] {
  if (!job.result) return [];
  const results: VerifiedJobCard[] = [];
  for (const card of job.result.cards) {
    const decision = decisionFor(job, card.index);
    if (!decision) continue;
    const candidate = candidateFor(job, card, decision);
    if (!candidate) continue;
    results.push({
      job,
      card,
      decision,
      candidate,
      fingerprint: autoSourceFingerprint(job, card.index, candidate.key),
      confirmedByUser: decision.confirmedByUser === true || card.status === 'confirmed',
    });
  }
  return results;
}

export function allVerifiedCards(jobs: PhotoJob[]): VerifiedJobCard[] {
  return jobs.flatMap((job) => eligibleVerifiedCards(job));
}

/** True when this job still has a card that a person must review or correct. */
export function jobNeedsReview(job: PhotoJob): boolean {
  if (!job.result || job.result.cards.length === 0) {
    return job.status === 'needs-review' || job.status === 'identified';
  }
  if (!job.decisions || job.decisions.length === 0) {
    return job.status === 'needs-review' || job.status === 'identified';
  }
  return job.result.cards.some((card) => {
    if (
      card.status === 'card-back' ||
      card.cardKind === 'back' ||
      card.detectionFailed ||
      card.detectionSource === 'none'
    ) {
      return true;
    }
    const decision = decisionFor(job, card.index);
    if (!decision) return true;
    if (decision.status === 'needs-review' || decision.status === 'identified' || decision.uncertain) return true;
    if (card.status === 'uncertain') return true;
    if (card.status === 'needs-review' || card.status === 'unidentified') return true;
    return false;
  });
}

/** True when every card in the job is a verified card and no review is left. */
export function jobFullyVerified(job: PhotoJob): boolean {
  if (!job.result || job.result.cards.length === 0) return false;
  if (jobNeedsReview(job)) return false;
  return job.result.cards.every((card) => {
    const decision = decisionFor(job, card.index);
    return Boolean(decision && candidateFor(job, card, decision));
  });
}

/** Pending photos that are queued, processing or failed. */
export function isPendingJob(job: PhotoJob): boolean {
  return job.status === 'captured' || job.status === 'processing' || job.status === 'failed';
}
