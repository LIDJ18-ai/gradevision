import type {
  ConditionCode,
  IdentifiedCard,
  MultiScanCard,
  MultiScanResult,
} from '@/types';
import { pickDefaultVariant } from '@/lib/bulkScan';
import {
  defaultRarityLabel,
  finishChoiceForCard,
  finishChoiceLabelForVariant,
} from '@/lib/cardAttributes';
import {
  buildCollectionEntry,
  collectionFingerprint,
  makeCollectionId,
  type CollectionEntry,
} from '@/lib/collection';
import {
  jobStatusFromDecisions,
  type PhotoJob,
  type PhotoJobDecision,
  type PhotoJobStatus,
} from '@/lib/photoQueue';

export interface EvaluatePhotoOptions {
  condition: ConditionCode;
  now?: string;
  /** Fingerprints already in the collection, for duplicate prevention. */
  existingFingerprints?: ReadonlySet<string>;
  createId?: () => string;
}

function cardImage(card: MultiScanCard, job: PhotoJob): string {
  return card.cropDataUrl || job.photo.dataUrl;
}

function reviewReason(card: MultiScanCard): string | null {
  if (card.detectionFailed || card.detectionSource === 'none' || card.status === 'card-back' || card.cardKind === 'back') {
    if (card.status === 'card-back' || card.cardKind === 'back') {
      return 'This is the back of a Pokémon card. It is not sent to front-face identification, and no card is guessed.';
    }
    return 'No card boundary was found. OCR was skipped so a carpet-only crop is never analyzed. Draw a crop around the card to identify it.';
  }
  if (card.conflicts.length > 0) return card.conflicts[0];
  if (card.ocrError) return `The card text could not be read: ${card.ocrError}`;
  const warning = card.warnings.find((line) => !/choose|search|confidence/i.test(line));
  if (card.candidates.length === 0) return warning ?? 'No catalogue card matched the photo.';
  const top = card.candidates[0];
  const name = top.matchNameScore != null ? `Name ${Math.round(top.matchNameScore * 100)}%.` : '';
  const number = top.matchNumberScore != null ? `Number ${Math.round(top.matchNumberScore * 100)}%.` : '';
  return `${warning ?? 'The identification is not strong enough for an automatic exact match.'} ${name} ${number}`.trim();
}

function chosenCandidate(card: MultiScanCard): IdentifiedCard | null {
  if (card.candidates.length === 0) return null;
  return card.candidates.find((candidate) => candidate.key === card.selectedKey) ?? card.candidates[0] ?? null;
}

/**
 * Turn one finished photo analysis into queue decisions and collection entries.
 *
 * Only a VERIFIED exact printing is added automatically. An UNCERTAIN result
 * stays in the queue as Identified and never gets a price. A NEEDS REVIEW
 * result stays for the user. A duplicate of the same photograph is never added
 * twice.
 */
export function evaluatePhotoResult(
  job: PhotoJob,
  result: MultiScanResult,
  options: EvaluatePhotoOptions
): { decisions: PhotoJobDecision[]; entries: CollectionEntry[]; status: PhotoJobStatus } {
  const now = options.now ?? new Date().toISOString();
  const createId = options.createId ?? makeCollectionId;
  const existing = options.existingFingerprints ?? new Set<string>();
  const seenInThisResult = new Set<string>();
  const decisions: PhotoJobDecision[] = [];
  const entries: CollectionEntry[] = [];

  for (const card of result.cards) {
    const candidate = chosenCandidate(card);
    const decisionBase = {
      cardIndex: card.index,
      condition: options.condition,
      candidateKey: candidate?.key ?? null,
      candidateName: candidate?.name ?? null,
      collectionEntryId: null as string | null,
    };

    if ((card.status === 'verified' || card.status === 'confirmed') && candidate) {
      const variant = pickDefaultVariant(candidate, card.finishHint?.finish ?? null);
      const fingerprint = collectionFingerprint(job.fingerprint, card.index, candidate.key);
      if (existing.has(fingerprint) || seenInThisResult.has(fingerprint)) {
        decisions.push({
          ...decisionBase,
          status: 'added',
          uncertain: false,
          duplicate: true,
          reason: 'This photograph was already added. Duplicate add blocked.',
        });
        continue;
      }
      seenInThisResult.add(fingerprint);
      const entry = buildCollectionEntry({
        id: createId(),
        photoJobId: job.id,
        cardIndex: card.index,
        fingerprint,
        capturedAt: job.capturedAt,
        createdAt: now,
        source: 'photo',
        confidence: card.status === 'confirmed' ? 'confirmed' : 'verified',
        card: candidate,
        variant,
        variantId: variant?.id ?? '',
        variantLabel: variant ? finishChoiceLabelForVariant(variant) : 'Printing not confirmed',
        rarityLabel: defaultRarityLabel(candidate),
        condition: options.condition,
        imageDataUrl: cardImage(card, job),
        note: card.status === 'confirmed' ? 'Confirmed by you from this photograph.' : 'Identified as an exact printing from this photograph.',
      });
      entries.push(entry);
      decisions.push({
        ...decisionBase,
        status: 'added',
        uncertain: false,
        reason: null,
        collectionEntryId: entry.id,
      });
      continue;
    }

    if (card.status === 'uncertain' && candidate) {
      decisions.push({
        ...decisionBase,
        status: 'identified',
        uncertain: true,
        reason:
          card.conflicts[0] ??
          'The best printing is plausible, but the exact printing is not fully established. Check the collector number before using a price.',
      });
      continue;
    }

    decisions.push({
      ...decisionBase,
      status: 'needs-review',
      uncertain: false,
      reason: reviewReason(card),
    });
  }

  return { decisions, entries, status: jobStatusFromDecisions(decisions) };
}

/**
 * Apply a manual choice to one card in a finished job. The user can confirm a
 * printing (price allowed) or add an uncertain card without a price.
 */
export function resolvePhotoJobCard(
  job: PhotoJob,
  cardIndex: number,
  choice: {
    candidate: IdentifiedCard | null;
    confidence: 'confirmed' | 'uncertain';
    condition: ConditionCode;
    now?: string;
    createId?: () => string;
    existingFingerprints?: ReadonlySet<string>;
    /** Update an existing uncertain entry at the same fingerprint instead of refusing it. */
    replaceExisting?: boolean;
    existingEntryId?: string | null;
    /** Finish selected by the user. Empty string means Not selected. */
    variantId?: string | null;
    variantLabel?: string | null;
    /** Rarity selected by the user. Null means not selected. */
    rarityLabel?: string | null;
  }
): { job: PhotoJob; entry: CollectionEntry | null; duplicate: boolean; error: string | null } {
  const result = job.result;
  if (!result) return { job, entry: null, duplicate: false, error: 'This photograph has no analysis result yet.' };
  const card = result.cards.find((item) => item.index === cardIndex);
  if (!card) return { job, entry: null, duplicate: false, error: 'That card is not part of this photograph.' };
  if (card.status === 'card-back' || card.cardKind === 'back') {
    return { job, entry: null, duplicate: false, error: 'A card back cannot be added as a card face.' };
  }
  if (card.detectionFailed || card.detectionSource === 'none') {
    return { job, entry: null, duplicate: false, error: 'Draw a crop around the card first. No OCR result exists for this photograph yet.' };
  }
  const candidate = choice.candidate ?? chosenCandidate(card);
  if (!candidate) return { job, entry: null, duplicate: false, error: 'Choose a catalogue card first.' };
  const fingerprint = collectionFingerprint(job.fingerprint, card.index, candidate.key);
  if (choice.existingFingerprints?.has(fingerprint) && !choice.replaceExisting) {
    return { job, entry: null, duplicate: true, error: 'This printing from this photograph is already in your collection.' };
  }
  const now = choice.now ?? new Date().toISOString();
  const createId = choice.createId ?? makeCollectionId;
  const defaultVariant = pickDefaultVariant(candidate, card.finishHint?.finish ?? null) ?? candidate.variants[0] ?? null;
  const selectedVariantId = choice.variantId !== undefined ? choice.variantId ?? '' : defaultVariant?.id ?? '';
  const selectedChoice = finishChoiceForCard(candidate, selectedVariantId, choice.variantLabel ?? undefined);
  const exactVariant = selectedChoice.exact
    ? candidate.variants.find((variant) => variant.id === selectedChoice.value) ?? null
    : null;
  const variant = exactVariant ?? (selectedChoice.value === '' ? null : defaultVariant);
  const entry = buildCollectionEntry({
    id: choice.existingEntryId ?? createId(),
    photoJobId: job.id,
    cardIndex: card.index,
    fingerprint,
    capturedAt: job.capturedAt,
    createdAt: now,
    source: 'photo',
    confidence: choice.confidence,
    card: candidate,
    variant,
    variantId: selectedChoice.value,
    variantLabel: selectedChoice.label,
    rarityLabel:
      choice.rarityLabel !== undefined
        ? choice.rarityLabel
        : defaultRarityLabel(candidate),
    condition: choice.condition,
    imageDataUrl: cardImage(card, job),
    note:
      choice.confidence === 'confirmed'
        ? 'Printing confirmed by you from this photograph.'
        : 'Added as uncertain. Check the collector number before using the price.',
  });
  const updatedCard: MultiScanCard = {
    ...card,
    status: choice.confidence === 'confirmed' ? 'confirmed' : 'uncertain',
    selectedKey: candidate.key,
    candidates: card.candidates.some((item) => item.key === candidate.key)
      ? card.candidates.map((item) => (item.key === candidate.key ? candidate : item))
      : [candidate, ...card.candidates].slice(0, 8),
  };
  const decisions = (job.decisions ?? []).map((decision) =>
    decision.cardIndex === cardIndex
      ? {
          ...decision,
          status: 'added' as const,
          candidateKey: candidate.key,
          candidateName: candidate.name,
          uncertain: choice.confidence === 'uncertain',
          confirmedByUser: choice.confidence === 'confirmed',
          condition: choice.condition,
          reason:
            choice.confidence === 'uncertain'
              ? 'Added as uncertain. No price is attached until the printing is confirmed.'
              : 'Printing confirmed by you.',
          collectionEntryId: entry.id,
        }
      : decision
  );
  // A job without saved decisions yet: build the missing list from the cards.
  if (decisions.length === 0) {
    for (const item of result.cards) {
      if (item.index === cardIndex) continue;
      decisions.push({
        cardIndex: item.index,
        status: 'needs-review',
        candidateKey: item.candidates[0]?.key ?? null,
        candidateName: item.candidates[0]?.name ?? null,
        uncertain: false,
        condition: choice.condition,
        reason: reviewReason(item),
        collectionEntryId: null,
      });
    }
    decisions.push({
      cardIndex,
      status: 'added',
      candidateKey: candidate.key,
      candidateName: candidate.name,
      uncertain: choice.confidence === 'uncertain',
      confirmedByUser: choice.confidence === 'confirmed',
      condition: choice.condition,
      reason:
        choice.confidence === 'uncertain'
          ? 'Added as uncertain. No price is attached until the printing is confirmed.'
          : 'Printing confirmed by you.',
      collectionEntryId: entry.id,
    });
    decisions.sort((a, b) => a.cardIndex - b.cardIndex);
  }
  const status = jobStatusFromDecisions(decisions);
  const nextJob: PhotoJob = {
    ...job,
    status,
    result: {
      ...result,
      cards: result.cards.map((item) => (item.index === cardIndex ? updatedCard : item)),
    },
    decisions,
    updatedAt: now,
  };
  return { job: nextJob, entry, duplicate: false, error: null };
}
