import type {
  IdentifiedCard,
  MultiScanCard,
  MultiScanPassLog,
  MultiScanProgress,
  MultiScanResult,
  OcrParse,
  OcrReading,
  PhotoInput,
} from '@/types';
import { detectCardsInCanvas, rotateCanvas180, warpCardToCanvas, type CardDetectionResult } from '@/lib/cardDetect';
import { dataUrlToCanvas, prepareCardCanvas, type PreparedPhoto } from '@/lib/image';
import { recognizeCardPhoto, recognizeCollectorNumberCrop, recognizeJapaneseCardPhoto, type OcrReadOptions } from '@/lib/ocr';
import { identifyCardFromReading, prefilterCardVisual, type VisualPrefilter } from '@/lib/identify';
import { hasCloseReprintCandidate, readCollectorNumber } from '@/lib/collectorNumber';
import { extractCardNumber } from '@/lib/ocrParse';
import { enrichCardsWithCardmarket } from '@/lib/cardmarketEnrich';

export interface VerificationOutcome {
  status: 'verified' | 'needs-review' | 'unidentified';
  selectedKey: string | null;
  autoKey: string | null;
  conflicts: string[];
  notes: string[];
}

function confidenceRank(confidence: IdentifiedCard['confidence'] | null | undefined): number {
  if (confidence === 'high') return 3;
  if (confidence === 'medium') return 2;
  if (confidence === 'low') return 1;
  return 0;
}

/**
 * Pass 6: independent verification of the strongest candidate against the
 * OCR evidence, artwork evidence and collector number. High confidence alone
 * is not enough when two passes disagree; conflicts downgrade the card to
 * "needs review" instead of showing an unverified price.
 */
export function verifyIdentification(candidates: IdentifiedCard[], parse: OcrParse | null): VerificationOutcome {
  const notes: string[] = [];
  const conflicts: string[] = [];
  if (candidates.length === 0) {
    return {
      status: 'unidentified',
      selectedKey: null,
      autoKey: null,
      conflicts,
      notes: ['No catalogue candidate matched the readable text and artwork.'],
    };
  }

  const top = candidates[0];
  const topName = top.matchNameScore ?? 0;
  const topNumber = top.matchNumberScore ?? 0;
  const topArtwork = top.visualScore ?? top.artworkScore;
  const visualCandidates = candidates.filter(
    (candidate) => candidate.visualScore != null || candidate.artworkScore != null
  );
  const visualOf = (candidate: IdentifiedCard) => candidate.visualScore ?? candidate.artworkScore ?? 0;
  const bestArtwork = [...visualCandidates].sort((a, b) => visualOf(b) - visualOf(a))[0] ?? null;

  notes.push(
    `Strongest candidate: ${top.name} · ${top.setName} ${top.localId} (score ${(top.matchScore * 100).toFixed(0)}%).`
  );
  notes.push(
    `Evidence — name ${(topName * 100).toFixed(0)}%, number ${(topNumber * 100).toFixed(0)}%, artwork ${
      topArtwork != null ? `${(topArtwork * 100).toFixed(0)}%` : 'not available'
    }.`
  );

  if (parse?.number && topNumber < 0.5) {
    conflicts.push(
      `Collector number ${parse.number.localId}${parse.number.total ? `/${parse.number.total}` : ''} does not agree with this printing (${top.localId}).`
    );
  }
  if (topArtwork != null && topArtwork < 0.32) {
    conflicts.push(`Visual similarity is low (${(topArtwork * 100).toFixed(0)}%), so the visual pass does not confirm this match.`);
  }
  if (
    bestArtwork &&
    bestArtwork.key !== top.key &&
    visualOf(bestArtwork) - visualOf(top) >= 0.1 &&
    topName < 0.78 &&
    topNumber < 0.9
  ) {
    conflicts.push(
      `Visual comparison points to ${bestArtwork.name} · ${bestArtwork.setName} (${(visualOf(bestArtwork) * 100).toFixed(0)}%), while OCR text is uncertain; the passes disagree.`
    );
  }
  if (top.confidence === 'high' && top.visualScore != null && top.visualScore < 0.5) {
    conflicts.push('The visual match is not strong enough for a verified automatic printing.');
  }
  if (
    top.confidence === 'high' &&
    topName < 0.8 &&
    !(topNumber >= 0.9 && top.matchTotalMatched && (topArtwork ?? 0) >= 0.78)
  ) {
    conflicts.push('The text and collector-number evidence is not strong enough for a verified automatic match.');
  }

  // A medium candidate whose strongest text/art evidence clearly points one
  // way is still shown for review, never auto-priced. Only high confidence
  // with zero conflicts becomes verified.
  if (top.confidence === 'high' && conflicts.length === 0) {
    notes.push('All passes agree. Match verified automatically.');
    return { status: 'verified', selectedKey: top.key, autoKey: top.key, conflicts, notes };
  }

  if (top.confidence === 'low' && top.matchScore < 0.62) {
    notes.push('Confidence is low. The card is marked unidentified and needs a manual choice.');
    return { status: 'unidentified', selectedKey: null, autoKey: null, conflicts, notes };
  }

  if (top.confidence === 'high' && conflicts.length > 0) {
    notes.push('The strongest candidate was downgraded because the passes disagree. Choose the match below.');
  } else {
    notes.push('Confidence is medium. Choose the correct printing below before using a Cardmarket price.');
  }
  return { status: 'needs-review', selectedKey: null, autoKey: top.key, conflicts, notes };
}

function logLine(cardIndex: number, message: string): string {
  return `Card ${cardIndex + 1}: ${message}`;
}

function fingerprintCanvas(canvas: HTMLCanvasElement): string {
  try {
    const small = document.createElement('canvas');
    small.width = 16;
    small.height = 16;
    const ctx = small.getContext('2d', { willReadFrequently: true });
    if (!ctx) return `${canvas.width}x${canvas.height}`;
    ctx.drawImage(canvas, 0, 0, 16, 16);
    const data = ctx.getImageData(0, 0, 16, 16).data;
    let hash = 2166136261;
    for (let i = 0; i < data.length; i += 4) {
      const luma = Math.round(0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]);
      hash ^= luma;
      hash = Math.imul(hash, 16777619);
    }
    return `${canvas.width}x${canvas.height}:${(hash >>> 0).toString(16)}`;
  } catch {
    return '';
  }
}

interface OcrAttempt {
  ok: boolean;
  profile: 'latin' | 'japanese';
  orientation: 0 | 180;
  reading?: OcrReading;
  result?: Awaited<ReturnType<typeof identifyCardFromReading>>;
  prepared?: PreparedPhoto;
  crop?: HTMLCanvasElement;
  error?: string;
  ms: number;
}

function topOf(attempt: OcrAttempt | null): IdentifiedCard | null {
  if (!attempt?.ok || !attempt.result) return null;
  return attempt.result.candidates[0] ?? null;
}

function attemptConfidence(attempt: OcrAttempt | null): IdentifiedCard['confidence'] | null {
  return topOf(attempt)?.confidence ?? (attempt?.ok ? 'low' : null);
}

function isHigh(attempt: OcrAttempt | null): boolean {
  return attemptConfidence(attempt) === 'high';
}

/** Clear name or number+artwork agreement means the card is already upright. */
function isClearlyUpright(attempt: OcrAttempt | null): boolean {
  const top = topOf(attempt);
  if (!top) return false;
  if ((top.matchNameScore ?? 0) >= 0.8) return true;
  return (top.matchNumberScore ?? 0) >= 0.9 && (top.artworkScore ?? 0) >= 0.6;
}

function betterAttempt(next: OcrAttempt | null, current: OcrAttempt | null): OcrAttempt | null {
  if (!next?.ok) return current;
  if (!current?.ok) return next;
  const nextTop = topOf(next);
  const currentTop = topOf(current);
  const nextRank = confidenceRank(nextTop?.confidence);
  const currentRank = confidenceRank(currentTop?.confidence);
  if (nextRank !== currentRank) return nextRank > currentRank ? next : current;
  const nextScore = nextTop?.matchScore ?? 0;
  const currentScore = currentTop?.matchScore ?? 0;
  if (Math.abs(nextScore - currentScore) > 0.015) return nextScore > currentScore ? next : current;
  // A Japanese-script parse is more specific than noise from the Latin profile.
  if (next.result?.parse?.script === 'japanese' && current.result?.parse?.script !== 'japanese') return next;
  return current;
}

function expandCornersForVisual(
  corners: CardDetectionResult['cards'][number]['corners'],
  factor: number,
  sourceWidth: number,
  sourceHeight: number
): CardDetectionResult['cards'][number]['corners'] {
  const cx = (corners[0].x + corners[1].x + corners[2].x + corners[3].x) / 4;
  const cy = (corners[0].y + corners[1].y + corners[2].y + corners[3].y) / 4;
  return corners.map((point) => ({
    x: Math.max(0, Math.min(sourceWidth, cx + (point.x - cx) * factor)),
    y: Math.max(0, Math.min(sourceHeight, cy + (point.y - cy) * factor)),
  })) as CardDetectionResult['cards'][number]['corners'];
}

type CardProgress = (fraction: number, stage: MultiScanProgress['stage'], message: string) => void;

async function analyzeDetectedCard(
  source: HTMLCanvasElement,
  detection: CardDetectionResult['cards'][number],
  cardIndex: number,
  cardCount: number,
  ocrCache: Map<string, OcrReading>,
  emit: CardProgress,
  skipCardmarket = false
): Promise<MultiScanCard> {
  const startedAt = performance.now();
  const passLog: MultiScanPassLog = {
    detection: [
      logLine(
        cardIndex,
        `Boundary found by ${detection.source} pass at angle ${detection.angleDeg}°; fill ${(detection.fillRatio * 100).toFixed(0)}%, detection score ${(detection.detectionScore * 100).toFixed(0)}%.`
      ),
      logLine(
        cardIndex,
        `Corners: (${detection.corners.map((point) => `${Math.round(point.x)},${Math.round(point.y)}`).join(' · ')}).`
      ),
    ],
    enhancement: [],
    ocr: [],
    artwork: [],
    catalogue: [],
    verification: [],
  };

  emit(0.08, 'enhance', `Card ${cardIndex + 1}: correcting perspective and rotation…`);
  const enhanceStart = performance.now();
  const warp = warpCardToCanvas(source, detection.corners, 900);
  // Save the upright crop once and run OCR/artwork on that exact rendered crop.
  // The light JPEG smoothing also removes bilinear-resampling artefacts that
  // otherwise lower Tesseract accuracy on small upscaled card crops.
  const cropDataUrl = warp.toDataURL('image/jpeg', 0.93);
  const cropCanvas = await dataUrlToCanvas(cropDataUrl);
  // The visual engine gets a slightly expanded crop too. Detected boundaries
  // can sit on the inner art frame of a cased card or miss a border margin; a
  // 16% expanded view plus inset alignment variants recovers the whole card
  // for visual comparison without changing the OCR crop.
  const visualCrop = warpCardToCanvas(
    source,
    expandCornersForVisual(detection.corners, 1.25, source.width, source.height),
    600
  );
  const prepared = prepareCardCanvas(cropCanvas);
  const enhanceMs = performance.now() - enhanceStart;
  // Visual identification first: retrieval + artwork/layout comparison does
  // not need OCR. When it is strong, OCR runs in a short guided mode that only
  // confirms the collector number instead of running every recovery pass.
  const prefilterStart = performance.now();
  const prefilter: VisualPrefilter | null = await prefilterCardVisual(cropCanvas, visualCrop).catch(() => null);
  const prefilterMs = performance.now() - prefilterStart;
  passLog.enhancement.push(
    logLine(
      cardIndex,
      `Perspective correction + ${detection.angleDeg}° rotation-normalisation into a ${cropCanvas.width}×${cropCanvas.height} upright card crop.`
    )
  );
  passLog.enhancement.push(...prepared.debug.map((line) => logLine(cardIndex, line)));
  passLog.enhancement.push(
    logLine(
      cardIndex,
      prepared.finishHint
        ? `Finish hint: ${prepared.finishHint.finish} (${prepared.finishHint.note})`
        : 'Finish hint: no reliable foil/glare signal; finish stays a user choice.'
    )
  );
  emit(0.16, 'enhance', `Card ${cardIndex + 1}: reading text on the enhanced crop…`);

  const fingerprint = fingerprintCanvas(cropCanvas);
  let ocrMs = 0;
  let matchMs = prefilterMs;
  passLog.artwork.push(
    logLine(
      cardIndex,
      prefilter
        ? `Visual prefilter ran in ${Math.round(prefilterMs)} ms: top visual match ${Math.round(prefilter.topVisual * 100)}% (${prefilter.topKey ?? 'none'}), rotation ${prefilter.orientation}°.`
        : `Visual prefilter failed after ${Math.round(prefilterMs)} ms; OCR and catalogue text search continue.`
    )
  );

  const attempt = async (
    profile: 'latin' | 'japanese',
    orientation: 0 | 180,
    crop: HTMLCanvasElement,
    attemptPrepared: PreparedPhoto,
    fastNumberRead: boolean,
    visualGuided = false
  ): Promise<OcrAttempt> => {
    const started = performance.now();
    const cacheKey = `${fingerprint}|${orientation}|${profile}|${fastNumberRead ? 'fast' : 'full'}|${visualGuided ? 'guided' : 'plain'}`;
    try {
      let reading = ocrCache.get(cacheKey);
      if (!reading) {
        const options: OcrReadOptions = {
          fastNumberRead,
          fullCard: attemptPrepared.crop,
          digitNumberZones: attemptPrepared.digitNumberZones,
          visualGuided,
          numberOnly: visualGuided,
        };
        const onProgress = (message: string, percent: number | null) => {
          const base = 0.2 + ((percent ?? 0) / 100) * 0.3;
          emit(base, 'ocr', `Card ${cardIndex + 1}: ${message}`);
        };
        reading =
          profile === 'latin'
            ? await recognizeCardPhoto(
                attemptPrepared.top,
                attemptPrepared.bottom,
                onProgress,
                attemptPrepared.numberZones,
                attemptPrepared.prepareTitleZones,
                attemptPrepared.prepareFallbackNumberZones,
                options
              )
            : await recognizeJapaneseCardPhoto(
                attemptPrepared.top,
                attemptPrepared.bottom,
                onProgress,
                attemptPrepared.numberZones,
                attemptPrepared.japaneseTitle,
                attemptPrepared.prepareFallbackNumberZones,
                options
              );
        ocrCache.set(cacheKey, reading);
      } else {
        passLog.ocr.push(logLine(cardIndex, `Reused identical ${profile} OCR result from this photo's cache.`));
      }
      // Exact-printing pass: when a same-artwork printing competes closely and
      // normal OCR did not get a number, read focused, enhanced number crops
      // and accept only a reliable, agreeing reading. The candidate catalogue
      // number is never used to guess a digit.
      const knownNumber =
        reading.numberOverride !== undefined ? reading.numberOverride : extractCardNumber(reading.bottomText);
      if (visualGuided && !knownNumber && hasCloseReprintCandidate(prefilter)) {
        emit(0.5, 'ocr', `Card ${cardIndex + 1}: checking the printed collector number to separate similar printings…`);
        const numberStart = performance.now();
        const numberReading = await readCollectorNumber(crop, recognizeCollectorNumberCrop);
        ocrMs += performance.now() - numberStart;
        passLog.artwork.push(
          logLine(
            cardIndex,
            `Collector-number pass (${numberReading.readings.length} focused crops): ${numberReading.reason}`
          )
        );
        if (numberReading.accepted && numberReading.number) {
          reading = {
            ...reading,
            numberOverride: numberReading.number,
            zoneDebug: `${reading.zoneDebug ? `${reading.zoneDebug} || ` : ''}cm:${numberReading.number.localId}${
              numberReading.number.total ? `/${numberReading.number.total}` : ''
            }`,
          };
        }
      }
      const ocrElapsed = performance.now() - started;
      ocrMs += ocrElapsed;
      emit(0.62, 'artwork', `Card ${cardIndex + 1}: comparing artwork and catalogue candidates…`);
      const identifyStart = performance.now();
      const result = await identifyCardFromReading(reading, crop, {
        finishHint: attemptPrepared.finishHint,
        language: null,
        preferArtwork: true,
        visualAlternative: visualCrop,
        prefilter,
      });
      matchMs += performance.now() - identifyStart;
      return {
        ok: true,
        profile,
        orientation,
        reading,
        result,
        prepared: attemptPrepared,
        crop,
        ms: ocrElapsed,
      };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        profile,
        orientation,
        error: detail,
        ms: performance.now() - started,
      };
    }
  };

  const attempts: OcrAttempt[] = [];
  const attemptWithNumberRecovery = async (
    profile: 'latin' | 'japanese',
    orientation: 0 | 180,
    crop: HTMLCanvasElement,
    attemptPrepared: PreparedPhoto
  ): Promise<OcrAttempt | null> => {
    const first = await attempt(profile, orientation, crop, attemptPrepared, true);
    attempts.push(first);
    let best: OcrAttempt | null = first.ok ? first : null;
    // The quick path skips focused number zones. If it did not verify the card,
    // redo the same OCR crop through the focused collector-number zones before
    // considering another language or orientation. Accuracy first, and only
    // cards that need it pay for the extra reads.
    if (first.ok && !isHigh(first) && first.reading?.fastNumberUsed) {
      emit(0.64, 'ocr', `Card ${cardIndex + 1}: double-checking the collector number with focused crops…`);
      const full = await attempt(profile, orientation, crop, attemptPrepared, false);
      attempts.push(full);
      const better = betterAttempt(full, best);
      if (better) best = better;
    }
    return best;
  };

  let chosen: OcrAttempt | null = null;
  let visualGuidedDone = false;

  // Strong visual result: the artwork/layout already identifies the card. OCR
  // now only confirms the title/number with one guided pass. Skip the Japanese
  // retry, the 180° retry and the title/number recovery chain in this case.
  if (prefilter && prefilter.topVisual >= 0.78) {
    const preferJapanese = (prefilter.topKey ?? '').startsWith('ja:');
    const turn = prefilter.orientation === 180;
    const guidedCrop = turn ? rotateCanvas180(cropCanvas) : cropCanvas;
    const guidedPrepared = turn ? prepareCardCanvas(guidedCrop) : prepared;
    const guidedProfile: 'latin' | 'japanese' = preferJapanese ? 'japanese' : 'latin';
    emit(0.26, 'ocr', `Card ${cardIndex + 1}: visual match is strong; reading the collector number to confirm the printing…`);
    const guided = await attempt(
      guidedProfile,
      turn ? 180 : 0,
      guidedCrop,
      guidedPrepared,
      true,
      true
    );
    attempts.push(guided);
    if (guided.ok) {
      chosen = guided;
      visualGuidedDone = true;
      // A Japanese-script parse from the Latin profile means the Japanese
      // profile is the better reader; run its guided pass instead of retrying
      // all title fallbacks.
      if (guidedProfile === 'latin' && guided.result?.parse?.script === 'japanese') {
        const jpGuided = await attempt('japanese', turn ? 180 : 0, guidedCrop, guidedPrepared, true, true);
        attempts.push(jpGuided);
        chosen = betterAttempt(jpGuided, guided);
      }
    }
  }

  if (!visualGuidedDone) {
    chosen = await attemptWithNumberRecovery('latin', 0, cropCanvas, prepared);

    // If the Latin OCR pass already read clear English card wording (for example
    // "Evolves from" or "weakness"), this is an English card. Do not let the
    // Japanese pass turn a hard-to-read English title into a Japanese match.
    const latinLooksEnglish =
      chosen?.ok === true &&
      chosen.result?.parse?.suggestedLanguage === 'en' &&
      (chosen.result.parse.languageScores.en ?? 0) >= 2;

    if (
      !latinLooksEnglish &&
      (!chosen ||
        (!isHigh(chosen) && !(isClearlyUpright(chosen) && attemptConfidence(chosen) === 'medium')))
    ) {
      const japanese0 = await attemptWithNumberRecovery('japanese', 0, cropCanvas, prepared);
      chosen = betterAttempt(japanese0, chosen);
    }

    // Orientation recovery: PCA cannot tell the card top from bottom. Retry the
    // same photo crop rotated 180° only when an upright pass found some usable
    // text or number evidence. A completely unreadable crop (no candidate and no
    // number) is not worth two more full OCR passes.
    const hasUprightEvidence = attempts.some(
      (item) => item.ok === true && ((item.result?.candidates[0]?.matchScore ?? 0) >= 0.45 || item.result?.parse?.number != null)
    );
    if (
      chosen &&
      !isHigh(chosen) &&
      !(isClearlyUpright(chosen) && attemptConfidence(chosen) === 'medium') &&
      hasUprightEvidence
    ) {
      emit(0.66, 'ocr', `Card ${cardIndex + 1}: checking the rotated orientation on the same photo…`);
      const rotated = rotateCanvas180(cropCanvas);
      const rotatedPrepared = prepareCardCanvas(rotated);
      const latin180 = await attemptWithNumberRecovery('latin', 180, rotated, rotatedPrepared);
      chosen = betterAttempt(latin180, chosen);
    }
  }

  // If every attempt failed outright and OCR produced no evidence, stop here
  // instead of spending more time on the same unreadable crop.

  for (const item of attempts) {
    if (item.ok && item.reading && item.result) {
      const top = item.result.candidates[0];
      const number = item.result.parse?.number;
      const titlePreview = (item.reading.topText ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
      passLog.ocr.push(
        logLine(
          cardIndex,
          `${item.profile === 'japanese' ? 'Japanese' : 'Latin'} OCR (${item.orientation}°): ${item.result.parse?.script ?? 'unknown'} script, ${
            item.result.parse?.nameQueries.length ?? 0
          } name read(s) [${item.result.parse?.nameQueries.slice(0, 3).join(' | ') || 'none'}], title "${titlePreview}", number ${
            number ? `${number.localId}${number.total ? `/${number.total}` : ''}` : 'not read'
          }, OCR confidence ${Math.round(item.reading.confidence)}%${top ? ` → top ${top.name} (${top.confidence})` : ' → no catalogue match'}.`
        )
      );
    } else if (!item.ok) {
      passLog.ocr.push(
        logLine(
          cardIndex,
          `${item.profile === 'japanese' ? 'Japanese' : 'Latin'} OCR at ${item.orientation}° failed: ${item.error ?? 'unknown error'}`
        )
      );
    }
  }

  if (!chosen || !chosen.ok || !chosen.reading || !chosen.result) {
    const errorMessage =
      attempts[attempts.length - 1]?.error ??
      attempts.find((item) => item.error)?.error ??
      'The card text could not be read.';
    passLog.verification.push(logLine(cardIndex, `No usable OCR/catalogue pass completed: ${errorMessage}`));
    emit(1, 'verify', `Card ${cardIndex + 1}: needs manual correction.`);
    return {
      id: detection.id,
      index: cardIndex,
      corners: detection.corners,
      box: detection.box,
      center: detection.center,
      angleDeg: detection.angleDeg,
      widthPx: detection.widthPx,
      heightPx: detection.heightPx,
      areaFraction: detection.areaFraction,
      detectionScore: detection.detectionScore,
      detectionSource: detection.source,
      cropDataUrl,
      passLog,
      status: 'error',
      reading: null,
      parse: null,
      candidates: [],
      selectedKey: null,
      autoKey: null,
      confidence: null,
      warnings: [
        'The text could not be read well enough to identify this card. Search the catalogue manually below, using the same photo.',
      ],
      conflicts: [],
      ocrError: errorMessage,
      finishHint: prepared.finishHint,
      processingMs: Math.round(performance.now() - startedAt),
      passTimingsMs: {
        detect: 0,
        enhance: Math.round(enhanceMs),
        ocr: Math.round(ocrMs),
        catalogue: Math.round(matchMs),
        verify: 0,
      },
    };
  }

  const result = chosen.result;
  const candidates = result.candidates.map((candidate) => ({ ...candidate }));
  const parse = result.parse;
  const verifyStart = performance.now();

  const outcome = verifyIdentification(candidates, parse);
  passLog.verification.push(...outcome.notes.map((note) => logLine(cardIndex, note)));
  passLog.verification.push(...outcome.conflicts.map((conflict) => logLine(cardIndex, `CONFLICT: ${conflict}`)));

  const sortedArtwork = candidates
    .filter((candidate) => candidate.artworkScore != null)
    .sort((a, b) => (b.artworkScore ?? 0) - (a.artworkScore ?? 0));
  passLog.artwork.push(
    logLine(
      cardIndex,
      sortedArtwork.length > 0
        ? `Artwork similarity compared against ${sortedArtwork.length} candidate illustration(s).`
        : 'Artwork similarity not available for the shortlisted candidates (catalogue image missing or offline).'
    )
  );
  for (const candidate of sortedArtwork.slice(0, 4)) {
    passLog.artwork.push(
      logLine(
        cardIndex,
        `${candidate.name} · ${candidate.setName} ${candidate.localId} — visual ${Math.round((candidate.visualScore ?? candidate.artworkScore ?? 0) * 100)}% (artwork ${Math.round((candidate.artworkScore ?? 0) * 100)}%, layout ${Math.round((candidate.layoutScore ?? 0) * 100)}%).`
      )
    );
  }
  passLog.catalogue.push(
    logLine(
      cardIndex,
      `${candidates.length} ranked catalogue candidate(s) from ${parse?.script === 'japanese' ? 'the Japanese' : 'the English'} TCGdex catalogue.`
    )
  );
  for (const candidate of candidates.slice(0, 3)) {
    passLog.catalogue.push(
      logLine(
        cardIndex,
        `${candidate.name} · ${candidate.setName} ${candidate.localId} — score ${(candidate.matchScore * 100).toFixed(0)}% (name ${(100 * (candidate.matchNameScore ?? 0)).toFixed(0)}%, number ${(100 * (candidate.matchNumberScore ?? 0)).toFixed(0)}%). ${candidate.matchReasons.slice(0, 2).join(' ')}`
      )
    );
  }

  const warnings = [...result.warnings];
  const conflicts = [...outcome.conflicts];
  let status: MultiScanCard['status'];
  if (outcome.status === 'verified') {
    status = 'verified';
  } else if (outcome.status === 'needs-review') {
    status = 'needs-review';
    warnings.push(
      conflicts.length > 0
        ? 'The analysis passes disagree or are not strong enough for an automatic match. Choose the correct printing below; no price is used until you confirm it.'
        : 'Confidence is medium. Choose the strongest candidates below to confirm the exact printing; no automatic price is shown before you choose.'
    );
  } else {
    status = 'unidentified';
    warnings.push(
      'Confidence is low, so PokeScan will not guess. Search or choose the card manually below; the same photo is reused.'
    );
  }
  if (detection.source === 'fallback') {
    warnings.push('No clear card boundary was found, so the whole photo was analyzed as one card. Correct the match below if needed.');
  }
  if (chosen.orientation === 180) {
    warnings.push('The card was rotated 180° in the photo; the upright orientation was recovered from the same image.');
  }

  // Price mapping is attached only after Pass 6. Verified cards get the top
  // candidate; review cards get their strongest candidates so a manual choice
  // can show a verified Cardmarket product immediately.
  const enrichTargets = outcome.status === 'verified' ? candidates.slice(0, 1) : candidates.slice(0, 5);
  const enriched = skipCardmarket ? enrichTargets : await enrichCardsWithCardmarket(enrichTargets).catch(() => enrichTargets);
  const byKey = new Map(enriched.map((candidate) => [candidate.key, candidate]));
  const pricedCandidates = candidates.map((candidate) => byKey.get(candidate.key) ?? candidate);
  const verifyMs = performance.now() - verifyStart;
  if (skipCardmarket) {
    passLog.verification.push(logLine(cardIndex, 'Benchmark mode: Cardmarket pricing and mapping skipped.'));
  }

  passLog.verification.push(
    logLine(
      cardIndex,
      status === 'verified'
        ? skipCardmarket
          ? 'Status: verified (scanner only; no Cardmarket price was looked up in benchmark mode).'
          : 'Status: verified. Cardmarket price mapping is now checked for the selected printing.'
        : status === 'needs-review'
          ? 'Status: needs review. Candidate list shown; user confirmation required.'
          : 'Status: unidentified. Manual choice required.'
    )
  );

  emit(1, 'verify', `Card ${cardIndex + 1}: ${status === 'verified' ? 'verified' : status === 'needs-review' ? 'needs review' : 'unidentified'}.`);

  return {
    id: detection.id,
    index: cardIndex,
    corners: detection.corners,
    box: detection.box,
    center: detection.center,
    angleDeg: detection.angleDeg,
    widthPx: detection.widthPx,
    heightPx: detection.heightPx,
    areaFraction: detection.areaFraction,
    detectionScore: detection.detectionScore,
    detectionSource: detection.source,
    cropDataUrl,
    passLog,
    status,
    reading: chosen.reading,
    parse,
    candidates: pricedCandidates,
    selectedKey: outcome.selectedKey,
    autoKey: outcome.autoKey,
    confidence: topOf(chosen)?.confidence ?? null,
    warnings,
    conflicts,
    ocrError: null,
    finishHint: chosen.prepared?.finishHint ?? prepared.finishHint,
    processingMs: Math.round(performance.now() - startedAt),
    passTimingsMs: {
      detect: 0,
      enhance: Math.round(enhanceMs),
      ocr: Math.round(ocrMs),
      catalogue: Math.round(matchMs),
      verify: Math.round(verifyMs),
    },
  };
}

function newMultiScanId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `multi-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function toProgressMessage(cardIndex: number, raw: string): string {
  if (raw.startsWith(`Card ${cardIndex + 1}:`)) return raw;
  return `Card ${cardIndex + 1}: ${raw}`;
}

/**
 * The complete one-photo workflow:
 *   1. detect every card boundary in the photo (up to 10),
 *   2. perspective-crop and enhance each card,
 *   3. OCR each card (Latin + Japanese + orientation retry when needed),
 *   4. compare artwork against the catalogue,
 *   5. match against TCGdex,
 *   6. independently verify and reject conflicting matches, then attach
 *      Cardmarket mapping to the verified match (or review candidates).
 *
 * Independent cards run in parallel using the warm OCR worker pool; every
 * analysis pass uses the same original photo. No new photo is requested.
 */
export async function analyzeSinglePhoto(
  photo: PhotoInput,
  options: {
    maxCards?: number;
    onProgress?: (progress: MultiScanProgress) => void;
    /**
     * Benchmark/testing mode: run the same detection, OCR and identification
     * passes but do not read or store Cardmarket mappings or prices.
     */
    skipCardmarket?: boolean;
  } = {}
): Promise<MultiScanResult> {
  const startedAt = performance.now();
  const onProgress = options.onProgress ?? (() => {});
  const source = await dataUrlToCanvas(photo.dataUrl);
  const warnings: string[] = [];

  onProgress({ stage: 'detect', cardIndex: -1, cardCount: 0, message: 'Finding every card in the photo…', percent: 3 });
  const detectStart = performance.now();
  const detection = detectCardsInCanvas(source, { maxCards: options.maxCards ?? 10 });
  const detectMs = performance.now() - detectStart;
  const cardCount = detection.cards.length;

  if (detection.method === 'fallback') {
    warnings.push(
      'No clear card boundary was found. PokeScan analyzed the whole photo as one card so you can still correct it without taking another photo.'
    );
  }
  if (detection.totalFound > cardCount) {
    warnings.push(`Found ${detection.totalFound} card-like objects; analyzed the first ${cardCount} (the 10-card limit).`);
  }
  onProgress({
    stage: 'detect',
    cardIndex: -1,
    cardCount,
    message: `Found ${cardCount} ${cardCount === 1 ? 'card' : 'cards'}. Running analysis passes…`,
    percent: 8,
  });

  const fractions = new Float64Array(cardCount);
  const messages = new Map<number, string>();
  let completed = 0;
  const emitProgress = (cardIndex: number, fraction: number, stage: MultiScanProgress['stage'], message: string) => {
    fractions[cardIndex] = Math.max(fractions[cardIndex], Math.min(1, fraction));
    messages.set(cardIndex, message);
    const average = cardCount > 0 ? fractions.reduce((sum, value) => sum + value, 0) / cardCount : 1;
    let latest = message;
    let latestAt = -1;
    for (const [index, text] of messages) {
      if (index >= latestAt) {
        latestAt = index;
        latest = text;
      }
    }
    void latest;
    onProgress({
      stage,
      cardIndex,
      cardCount,
      message,
      percent: Math.min(96, Math.round(8 + average * 88)),
    });
  };

  const ocrCache = new Map<string, OcrReading>();
  const results: MultiScanCard[] = new Array(cardCount);
  const concurrency = cardCount <= 1 ? 1 : Math.min(4, cardCount);
  let nextIndex = 0;

  const worker = async () => {
    for (;;) {
      const current = nextIndex++;
      if (current >= cardCount) return;
      results[current] = await analyzeDetectedCard(
        source,
        detection.cards[current],
        current,
        cardCount,
        ocrCache,
        (fraction, stage, message) => emitProgress(current, fraction, stage, message),
        options.skipCardmarket === true
      );
      completed++;
    }
  };
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  void completed;

  for (let i = 0; i < results.length; i++) {
    if (!results[i]) {
      // Defensive: a thrown worker should not leave holes in the result grid.
      const fallbackDetection = detection.cards[i];
      results[i] = {
        id: fallbackDetection.id,
        index: i,
        corners: fallbackDetection.corners,
        box: fallbackDetection.box,
        center: fallbackDetection.center,
        angleDeg: fallbackDetection.angleDeg,
        widthPx: fallbackDetection.widthPx,
        heightPx: fallbackDetection.heightPx,
        areaFraction: fallbackDetection.areaFraction,
        detectionScore: fallbackDetection.detectionScore,
        detectionSource: fallbackDetection.source,
        cropDataUrl: warpCardToCanvas(source, fallbackDetection.corners, 900).toDataURL('image/jpeg', 0.9),
        passLog: { detection: [], enhancement: [], ocr: [], artwork: [], catalogue: [], verification: [] },
        status: 'error',
        reading: null,
        parse: null,
        candidates: [],
        selectedKey: null,
        autoKey: null,
        confidence: null,
        warnings: ['This card could not be analyzed. Search the catalogue manually below.'],
        conflicts: [],
        ocrError: 'Analysis failed.',
        finishHint: null,
        processingMs: 0,
        passTimingsMs: {},
      };
    }
  }

  const totalMs = performance.now() - startedAt;
  onProgress({
    stage: 'complete',
    cardIndex: -1,
    cardCount,
    message: `Analyzed ${cardCount} ${cardCount === 1 ? 'card' : 'cards'} in ${(totalMs / 1000).toFixed(1)} s.`,
    percent: 100,
  });

  return {
    id: newMultiScanId(),
    createdAt: new Date().toISOString(),
    photo,
    overlayDataUrl: detection.overlayDataUrl,
    cards: results,
    totalFound: detection.totalFound,
    method: detection.method,
    totalMs: Math.round(totalMs),
    warnings,
    debug: [...detection.debug, `DETECT_MS=${Math.round(detectMs)}`, `TOTAL_MS=${Math.round(totalMs)}`],
  };
}

export { toProgressMessage };
