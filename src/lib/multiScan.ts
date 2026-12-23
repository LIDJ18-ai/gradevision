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
import { detectCardsInCanvas, rotateCanvas180, warpCardToCanvas, type CardDetectionResult, type DetectedCard, type Point } from '@/lib/cardDetect';
import {
  assessToploaderLighting,
  buildEnhancedScanCopy,
  isEnhancedDetectionBetter,
  type EnhancedScanCopy,
  type ToploaderLighting,
} from '@/lib/toploader';
import { dataUrlToCanvas, finishHintForCard } from '@/lib/image';
import { isMobileDevice } from '@/lib/deviceProfile';
import { identifyCardFromReading, prefilterCardVisual, type VisualPrefilter } from '@/lib/identify';
import { readCardText, type CardTextReading } from '@/lib/cardReader';
import { enrichCardsWithCardmarket } from '@/lib/cardmarketEnrich';
import { profileForNumberSide } from '@/lib/cardLayout';
import { classifyCardKindFromCanvas } from '@/lib/cardKind';
import { manualCropToDetection, rotateCanvasBy, type CropRotation, type ManualQuad } from '@/lib/manualCrop';
import { buildPhotoTrace } from '@/lib/photoTrace';

function japaneseLetterCount(text: string): number {
  return (text.match(/[\u3040-\u30ff\u3400-\u9fff]/gu) ?? []).length;
}

/** True when Japanese OCR must run for a Latin-profile reading. */
export function shouldRunJapaneseReader(reading: Pick<CardTextReading, 'topText' | 'name' | 'number'>): boolean {
  if (japaneseLetterCount(`${reading.topText} ${reading.name.lines.join(' ')}`) > 0) return true;
  return !reading.name.accepted && !reading.number.accepted;
}

export interface VerificationOutcome {
  status: 'verified' | 'uncertain' | 'needs-review' | 'unidentified';
  selectedKey: string | null;
  autoKey: string | null;
  conflicts: string[];
  notes: string[];
}

/**
 * Verify a text-led identification.
 *
 * Exact printing auto-verification requires the printed collector number to
 * agree with the candidate, plus a matching name (or, only when the name is
 * unreadable, an exact number + set total + strong unique artwork). Artwork is
 * an additional check; it cannot replace readable text or create a verified
 * card on its own.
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
      notes: ['No catalogue candidate matched the readable card name or collector number.'],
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
  const closeReprint =
    topArtwork != null &&
    topArtwork >= 0.72 &&
    candidates.some((candidate) => {
      if (candidate.key === top.key) return false;
      if (candidate.name !== top.name) return false;
      return visualOf(candidate) >= topArtwork - 0.06;
    });

  const totalRead = parse?.number?.total != null;
  const numberConfirmed = topNumber >= 0.9 && (!totalRead || top.matchTotalMatched === true);
  const nameConfirmed = topName >= 0.8;
  // PaddleOCR can return one noisy title line that contains both the real
  // name and a similar Pokémon name (for example "charmeleon charizard
  // charmeleon ..." on a Charizard card). Whole-line similarity then scores
  // low even though the exact printed name token is present. Treat that token
  // as name evidence only when every word of the candidate name appears as a
  // complete word in the raw title strip. A strip that says only "Charmeleon"
  // on a Charizard never passes this check.
  const foldRaw = (value: string) =>
    value
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9\u3040-\u30ff\u3400-\u9fff]+/g, ' ')
      .trim();
  const rawTitle = parse?.rawTop ?? '';
  const rawTitleTokens = foldRaw(rawTitle).split(/\s+/).filter(Boolean);
  const rawNameTokenConfirmed =
    ((parse?.cleanedLines?.length ?? 0) > 0 || (parse?.nameQueries?.length ?? 0) > 0) &&
    !nameConfirmed &&
    !/[\u3040-\u30ff\u3400-\u9fff]/u.test(top.name) &&
    foldRaw(top.name)
      .split(/\s+/)
      .filter(Boolean)
      .every((token) => rawTitleTokens.includes(token));
  const effectiveNameConfirmed = nameConfirmed || rawNameTokenConfirmed;

  notes.push(
    `Strongest candidate: ${top.name} · ${top.setName} ${top.localId} (score ${(top.matchScore * 100).toFixed(0)}%).`
  );
  notes.push(
    `Evidence — name ${(topName * 100).toFixed(0)}%, number ${(topNumber * 100).toFixed(0)}%, artwork ${
      topArtwork != null ? `${(topArtwork * 100).toFixed(0)}%` : 'not available'
    }.`
  );

  const nameWasRead =
    (parse?.cleanedLines?.length ?? 0) > 0 || (parse?.nameQueries?.length ?? 0) > 0;
  if (nameWasRead && topName < 0.6) {
    conflicts.push(
      `The card name read does not agree with this printing (${top.name}). It is not auto-verified; check the match in Needs Review.`
    );
  }
  if (parse?.number && topNumber < 0.5) {
    conflicts.push(
      `Collector number ${parse.number.localId}${parse.number.total ? `/${parse.number.total}` : ''} does not agree with this printing (${top.localId}).`
    );
  }
  if (topArtwork != null && topArtwork < 0.32) {
    conflicts.push(`Visual similarity is low (${(topArtwork * 100).toFixed(0)}%), so the visual pass does not confirm this match.`);
  } else if (topArtwork != null && topArtwork < 0.55 && nameConfirmed && numberConfirmed) {
    conflicts.push('Artwork similarity is not strong enough to confirm this printing.');
  }
  if (
    bestArtwork &&
    bestArtwork.key !== top.key &&
    visualOf(bestArtwork) - visualOf(top) >= 0.1 &&
    topName < 0.78 &&
    !numberConfirmed
  ) {
    conflicts.push(
      `Visual comparison points to ${bestArtwork.name} · ${bestArtwork.setName} (${(visualOf(bestArtwork) * 100).toFixed(0)}%), while OCR text is uncertain; the passes disagree.`
    );
  }
  if (top.confidence === 'high' && top.visualScore != null && top.visualScore < 0.5) {
    conflicts.push('The visual match is not strong enough for a verified automatic printing.');
  }
  if (!numberConfirmed) {
    conflicts.push(
      parse?.number
        ? 'The collector number was not confirmed for this printing, so the card is not auto-verified.'
        : 'The collector number was not read reliably, so the card is not auto-verified.'
    );
  }
  if (!effectiveNameConfirmed) {
    if (nameWasRead) {
      // A name that was actually read and disagrees is never overridden by
      // number + artwork. Example: OCR reads only "Charmeleon" on a Charizard;
      // the exact 4/130 match and similar artwork must not auto-verify it.
      conflicts.push(
        'The card name read does not clearly agree with this printing. It is not auto-verified; check the match in Needs Review.'
      );
    } else if (!(numberConfirmed && top.matchTotalMatched && (topArtwork ?? 0) >= 0.78)) {
      conflicts.push('The card name did not match clearly enough for an automatic exact-printing match.');
    }
  }
  if (top.confidence !== 'high') {
    conflicts.push('The text evidence fell below high confidence.');
  }
  if (top.confidence === 'high' && closeReprint && !numberConfirmed) {
    conflicts.push(
      `Another printing of ${top.name} has almost the same artwork, and the collector number was not confirmed. Check the set and number before using a price.`
    );
  }
  // Reprints can share the exact printed name, collector number and printed
  // total (for example Base Set Charizard 4/102 and 30th Classic Collection
  // Charizard, which is also 4/102). When another such printing has similar
  // artwork, the number cannot separate them. Leave both in Needs Review
  // instead of auto-verifying the wrong printing.
  const normalizePrintedNumber = (value: string | number | null | undefined) =>
    String(value ?? '').trim().toLowerCase().replace(/^0+(?=\d)/, '');
  const ambiguousSameNumber = candidates.some((candidate) => {
    if (candidate.key === top.key) return false;
    if (candidate.name !== top.name) return false;
    if (normalizePrintedNumber(candidate.localId) !== normalizePrintedNumber(top.localId)) return false;
    if ((candidate.setOfficial ?? null) !== (top.setOfficial ?? null)) return false;
    if ((candidate.setTotal ?? null) !== (top.setTotal ?? null)) return false;
    // With no visual evidence at all, the text still cannot tell two identical
    // number printings apart. With visual evidence, a much weaker rival is
    // allowed to lose; a close rival must stay in review.
    if (!visualCandidates.length) return true;
    return visualOf(candidate) >= (topArtwork ?? 0) - 0.12;
  });
  if (ambiguousSameNumber) {
    conflicts.push(
      `Another printing of ${top.name} shares this collector number and closely similar artwork. Check the set before using a price.`
    );
  }

    if (
    top.confidence === 'high' &&
    conflicts.length === 0 &&
    numberConfirmed &&
    (effectiveNameConfirmed || (!nameWasRead && top.matchTotalMatched && (topArtwork ?? 0) >= 0.78))
  ) {
    if (rawNameTokenConfirmed && !nameConfirmed) {
      notes.push(`The exact card name ${top.name} appears in the OCR title strip together with noisy text.`);
    }
    notes.push('Name, collector number and artwork agree. Match verified automatically.');
    return { status: 'verified', selectedKey: top.key, autoKey: top.key, conflicts, notes };
  }

  if (top.confidence === 'low' && top.matchScore < 0.62) {
    notes.push('Confidence is low. The card is marked unidentified and needs a manual choice.');
    return { status: 'unidentified', selectedKey: null, autoKey: null, conflicts, notes };
  }

  // Medium-confidence automatic match. The best printing is clear, the name
  // or an exact printed number supports it, the artwork agrees, and no hard
  // printed information contradicts it. The card is added automatically with
  // a visible uncertainty marker so the user can check it later. A missing or
  // unreadable collector number is never invented here.
  const softReasonPatterns = [
    /collector number was not read reliably/i,
    /collector number was not confirmed/i,
    /card name did not match clearly/i,
    /text evidence fell below high confidence/i,
  ];
  const hardConflicts = conflicts.filter(
    (line) => !softReasonPatterns.some((pattern) => pattern.test(line))
  );
  const topNameValue = top.matchNameScore ?? 0;
  const topNumberValue = top.matchNumberScore ?? 0;
  const topArtworkValue = top.visualScore ?? top.artworkScore ?? null;
  const readableName = topNameValue >= 0.8;
  const exactNumberFound = topNumberValue >= 0.9 && top.matchTotalMatched === true;
  const numberAbsent = parse?.number == null;
  const artworkAgrees = topArtworkValue != null && topArtworkValue >= 0.55;
  // If no collector number was read, do not auto-add one printing when another
  // printing of the same card has nearly the same artwork. Several sets share
  // the same illustration, so without the printed number the exact printing is
  // left for review instead of guessed from artwork.
  const closeSameNameRival =
    numberAbsent &&
    topArtworkValue != null &&
    candidates.some(
      (candidate) =>
        candidate.key !== top.key &&
        candidate.name === top.name &&
        visualOf(candidate) >= topArtworkValue - 0.06 &&
        visualOf(candidate) >= 0.4
    );
  if (closeSameNameRival) {
    conflicts.push(
      `Another printing of ${top.name} has almost the same artwork, and no collector number was read. Check the set and number before using a price.`
    );
  }
  // If a card name was read, it must agree with the candidate for automatic
  // addition. A different Pokémon's exact-number match cannot override the
  // name that is printed on the card.
  const nameAgreesOrNoName = readableName || (!nameWasRead && exactNumberFound);
  if (
    (top.confidence === 'high' || top.confidence === 'medium') &&
    hardConflicts.length === 0 &&
    nameAgreesOrNoName &&
    (numberAbsent || numberConfirmed) &&
    artworkAgrees &&
    !closeSameNameRival
  ) {
    notes.push(
      'The best printing is clear, but not all printed evidence was complete. Added automatically as uncertain: check the collector number before using the price.'
    );
    return { status: 'uncertain', selectedKey: top.key, autoKey: top.key, conflicts, notes };
  }

  if (top.confidence === 'high' && conflicts.length > 0) {
    notes.push('The strongest candidate was downgraded because the printed evidence is not complete. Choose the match below.');
  } else {
    notes.push('Confidence is not high enough for automatic exact printing. Choose the correct printing below before using a price.');
  }
  return { status: 'needs-review', selectedKey: null, autoKey: top.key, conflicts, notes };
}

function logLine(cardIndex: number, message: string): string {
  return `Card ${cardIndex + 1}: ${message}`;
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

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException('Bulk scan cancelled.', 'AbortError');
}

/** Cards processed at the same time. Phones use one to protect memory. */
export function cardProcessingConcurrency(cardCount: number, mobile: boolean): number {
  if (cardCount <= 1) return 1;
  return mobile ? 1 : Math.min(3, cardCount);
}

function readingToOcrReading(reading: CardTextReading): OcrReading {
  return {
    topText: reading.topText,
    bottomText: reading.bottomText,
    confidence: reading.confidence,
    ...(reading.numberOverride ? { numberOverride: reading.numberOverride } : {}),
    zoneDebug: reading.zoneDebug,
    bottomContext: reading.bottomContext,
    numberSide: reading.numberSide,
    numberBox: reading.numberBox,
  };
}

async function analyzeDetectedCard(
  source: HTMLCanvasElement,
  detection: CardDetectionResult['cards'][number],
  cardIndex: number,
  cardCount: number,
  ocrCache: Map<string, OcrReading>,
  emit: CardProgress,
  skipCardmarket = false,
  signal?: AbortSignal,
  enhancedCopy?: EnhancedScanCopy | null,
  lighting?: ToploaderLighting | null
): Promise<MultiScanCard> {
  throwIfAborted(signal);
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
  throwIfAborted(signal);
  const enhanceStart = performance.now();
  const rotation: CropRotation = detection.rotation ?? 0;
  // Original photo crop for display, artwork checks and finish hint. The
  // original photograph is never overwritten.
  const cropCanvas = rotateCanvasBy(warpCardToCanvas(source, detection.corners, 900), rotation);
  // The collector-number reader needs more pixels than the display crop:
  // tiny vintage fractions are about 10 px tall in a 900 px warp.
  const numberCanvas = rotateCanvasBy(warpCardToCanvas(source, detection.corners, 1400), rotation);
  // OCR reads a separate enhanced copy when one was built for a plastic holder,
  // glare or low contrast. The enhanced copy keeps the same card geometry.
  const enhancedCorners = enhancedCopy
    ? (detection.corners.map((point) => ({
        x: point.x * enhancedCopy.scaleX,
        y: point.y * enhancedCopy.scaleY,
      })) as [Point, Point, Point, Point])
    : null;
  const ocrSource = enhancedCopy ? enhancedCopy.canvas : source;
  const ocrCorners = enhancedCorners ?? detection.corners;
  const ocrCropCanvas = enhancedCopy
    ? rotateCanvasBy(warpCardToCanvas(ocrSource, ocrCorners, 900), rotation)
    : cropCanvas;
  const ocrNumberCanvas = enhancedCopy
    ? rotateCanvasBy(warpCardToCanvas(ocrSource, ocrCorners, 1400), rotation)
    : numberCanvas;
  // The high-resolution tight number warp and the expanded title warp are
  // built only when OCR actually needs them. Most cards never use them, so
  // this saves memory (about 20 MB per 2000 px warp) and prepare time on
  // phones and on multi-card photos.
  let numberTightCanvasCache: HTMLCanvasElement | null = null;
  const getNumberTightCanvas = (): HTMLCanvasElement => {
    if (!numberTightCanvasCache) {
      numberTightCanvasCache = rotateCanvasBy(warpCardToCanvas(ocrSource, ocrCorners, 2000), rotation);
    }
    return numberTightCanvasCache;
  };
  let expandedWarpCache: HTMLCanvasElement | null = null;
  const getExpandedWarp = (): HTMLCanvasElement => {
    if (!expandedWarpCache) {
      const expandedOriginal = expandCornersForVisual(detection.corners, 1.15, source.width, source.height);
      const expandedCorners = enhancedCopy
        ? (expandedOriginal.map((point) => ({
            x: point.x * enhancedCopy.scaleX,
            y: point.y * enhancedCopy.scaleY,
          })) as [Point, Point, Point, Point])
        : expandedOriginal;
      expandedWarpCache = rotateCanvasBy(
        warpCardToCanvas(ocrSource, expandedCorners, 900),
        rotation
      );
    }
    return expandedWarpCache;
  };
  const cropDataUrl = cropCanvas.toDataURL('image/jpeg', 0.93);
  const visualCrop = rotateCanvasBy(
    warpCardToCanvas(
      source,
      expandCornersForVisual(detection.corners, 1.25, source.width, source.height),
      600
    ),
    rotation
  );
  const finishHint = finishHintForCard(cropCanvas);
  const enhanceMs = performance.now() - enhanceStart;
  passLog.enhancement.push(
    logLine(cardIndex, `Perspective correction into a ${cropCanvas.width}×${cropCanvas.height} upright card crop.`)
  );
  if (enhancedCopy) {
    passLog.enhancement.push(
      logLine(cardIndex, 'Separate enhanced copy used for OCR: local contrast, highlight rolloff and mild sharpening. The original photograph and its crop are kept unchanged.')
    );
  }
  passLog.enhancement.push(
    logLine(
      cardIndex,
      `Crops prepared: display ${cropCanvas.width}×${cropCanvas.height}, number ${numberCanvas.width}×${numberCanvas.height}, visual ${visualCrop.width}×${visualCrop.height}. High-resolution tight-number and expanded-title warps are built only when OCR needs them; unused single-card scan zones were not built.`
    )
  );
  throwIfAborted(signal);

  // Card back: do not send it to front-face OCR or catalogue matching. A back
  // must never produce a guessed Pokémon card.
  const imageKind = classifyCardKindFromCanvas(cropCanvas);
  if (imageKind === 'back') {
    passLog.detection.push(logLine(cardIndex, 'Card back classification: blue back with warm logo field detected.'));
    passLog.enhancement.push(logLine(cardIndex, 'Card back is not sent to front-face identification.'));
    emit(1, 'verify', `Card ${cardIndex + 1}: card back detected. No card guessed.`);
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
      cardKind: 'back',
      partial: detection.partial,
      cropDataUrl,
      cropRotation: rotation,
      passLog,
      status: 'card-back',
      reading: null,
      parse: null,
      candidates: [],
      selectedKey: null,
      autoKey: null,
      confidence: null,
      warnings: [
        'This is the back of a Pokémon card. It is not sent to front-face identification, and no card is guessed.',
      ],
      conflicts: [],
      ocrError: null,
      finishHint: null,
      processingMs: Math.round(performance.now() - startedAt),
      passTimingsMs: {
        detect: 0,
        enhance: Math.round(enhanceMs),
        ocr: 0,
        catalogue: 0,
        verify: 0,
      },
    };
  }

  // Reading-first stages: name and collector number are read before matching.
  // Artwork retrieval starts in parallel only as a later verification signal.
  throwIfAborted(signal);
  emit(0.16, 'ocr', `Card ${cardIndex + 1}: reading the card name and collector number…`);
  const readingStart = performance.now();
  const prefilterPromise: Promise<VisualPrefilter | null> = prefilterCardVisual(cropCanvas, visualCrop).catch(() => null);

  // Every detected card has its own OCR cache entry. A shared key made card 2..N
  // reuse card 1's text inside the same multi-card photo.
  const cacheKey = `reading-v3:${cardIndex}:${detection.id}`;
  let textReading: CardTextReading;
  let activeCrop = cropCanvas;
  let orientation: 0 | 180 = 0;
  let profile: 'latin' | 'japanese' = 'latin';
  const cached = ocrCache.get(cacheKey);
  if (cached) {
    textReading = {
      name: {
        text: cached.topText,
        lines: cached.topText.split('\n').filter(Boolean),
        queries: [],
        accepted: Boolean(cached.topText.trim()),
        confidence: cached.confidence,
        debug: [],
      },
      number: {
        number: cached.numberOverride ?? null,
        rawText: cached.bottomText,
        confidence: cached.confidence,
        accepted: Boolean(cached.numberOverride),
        reason: cached.numberOverride ? 'Reused reading.' : 'No number read.',
        debug: [],
        side: cached.numberSide ?? null,
        box: cached.numberBox ?? null,
        contextText: cached.bottomContext ?? cached.bottomText,
      },
      topText: cached.topText,
      bottomText: cached.bottomText,
      bottomContext: cached.bottomContext ?? cached.bottomText,
      numberSide: cached.numberSide ?? null,
      numberBox: cached.numberBox ?? null,
      ...(cached.numberOverride ? { numberOverride: cached.numberOverride } : {}),
      zoneDebug: cached.zoneDebug ?? '',
      confidence: cached.confidence,
      log: ['Reused the OCR reading from this photo.'],
    };
  } else {
    textReading = await readCardText(ocrCropCanvas, {
      getNameCanvas: getExpandedWarp,
      numberCanvas: ocrNumberCanvas,
      getTightCanvas: getNumberTightCanvas,
      profile,
    });
    const latinHasJapanese = japaneseLetterCount(`${textReading.topText} ${textReading.name.lines.join(' ')}`) > 0;
    // A Japanese card can produce a Latin-profile line with Japanese glyphs
    // (or no accepted text at all). Run the Japanese reader for both cases so
    // Japanese script is never matched through the Latin reading path.
    if (shouldRunJapaneseReader(textReading)) {
      emit(0.3, 'ocr', `Card ${cardIndex + 1}: trying the Japanese reader…`);
      // A clean Latin title line (for example "charizard") is stronger evidence
      // than a mixed Japanese pass that also contains stray kana. Keep the
      // clean Latin reading even though the Japanese reader ran independently.
      const cleanLatinTitle =
        textReading.name.accepted &&
        textReading.name.confidence >= 55 &&
        textReading.name.lines.some((line) => /^[A-Za-z][A-Za-z0-9 .'\-:]{2,}$/.test(line.trim()));
      // The collector-number stages are the expensive part and use the same
      // crop and engine in both passes. Reuse that work unless the first pass
      // rejected a bare number, which Japanese title/number format may accept.
      const numberRejectedBare = /bare number/i.test(textReading.number.reason);
      const japanese = await readCardText(ocrCropCanvas, {
        getNameCanvas: getExpandedWarp,
        numberCanvas: ocrNumberCanvas,
        getTightCanvas: getNumberTightCanvas,
        profile: 'japanese',
        numberReading: numberRejectedBare ? undefined : textReading.number,
      });
      if (latinHasJapanese) {
        profile = 'japanese';
        if (
          !cleanLatinTitle &&
          (japanese.name.accepted || japanese.number.accepted) &&
          (japanese.number.accepted ||
            japaneseLetterCount(japanese.topText) > japaneseLetterCount(textReading.topText) ||
            japanese.name.confidence > textReading.name.confidence + 15)
        ) {
          textReading = japanese;
        } else if (cleanLatinTitle) {
          profile = 'latin';
        }
      } else if (japanese.name.accepted || japanese.number.accepted) {
        textReading = japanese;
        profile = 'japanese';
      }
    }
    if (!textReading.name.accepted && !textReading.number.accepted) {
      emit(0.42, 'ocr', `Card ${cardIndex + 1}: checking the opposite card orientation…`);
      const rotated = rotateCanvas180(ocrCropCanvas);
      let rotatedExpandedCache: HTMLCanvasElement | null = null;
      let rotatedTightCache: HTMLCanvasElement | null = null;
      const rotatedReading = await readCardText(rotated, {
        getNameCanvas: () => {
          if (!rotatedExpandedCache) rotatedExpandedCache = rotateCanvas180(getExpandedWarp());
          return rotatedExpandedCache;
        },
        numberCanvas: rotateCanvas180(ocrNumberCanvas),
        getTightCanvas: () => {
          if (!rotatedTightCache) rotatedTightCache = rotateCanvas180(getNumberTightCanvas());
          return rotatedTightCache;
        },
        profile: 'latin',
      });
      if (rotatedReading.name.accepted || rotatedReading.number.accepted) {
        textReading = rotatedReading;
        activeCrop = rotateCanvas180(cropCanvas);
        orientation = 180;
      }
    }
    ocrCache.set(cacheKey, readingToOcrReading(textReading));
  }
  throwIfAborted(signal);
  const ocrMs = performance.now() - readingStart;
  const reading = readingToOcrReading(textReading);
  const layout = profileForNumberSide(textReading.numberSide ?? null);
  passLog.ocr.push(...textReading.log.map((line) => logLine(cardIndex, line)));
  passLog.ocr.push(
    logLine(
      cardIndex,
      `Era layout: ${layout.label}; collector number side: ${textReading.numberSide ?? 'not located'}; symbol window: ${layout.symbolRegion.x0.toFixed(2)}-${layout.symbolRegion.x1.toFixed(2)} x ${layout.symbolRegion.y0.toFixed(2)}-${layout.symbolRegion.y1.toFixed(2)}.`
    )
  );
  passLog.ocr.push(
    logLine(
      cardIndex,
      `Name stage (${profile} OCR): ${
        textReading.name.accepted
          ? textReading.name.lines.slice(0, 3).join(' | ')
          : 'no valid catalogue name line read'
      }. Number stage: ${
        textReading.number.accepted && textReading.number.number
          ? `${textReading.number.number.localId}${textReading.number.number.total ? `/${textReading.number.number.total}` : ''} (${textReading.number.reason})`
          : `not confirmed${textReading.number.rawText ? ` — raw reads: ${textReading.number.rawText.slice(0, 120)}` : ''}`
      }.`
    )
  );

  // Text-first safety gate: if neither the name nor the collector number was
  // read, do not identify the card from artwork alone.
  if (!textReading.name.accepted && !textReading.number.accepted) {
    const prefilter = await prefilterPromise;
    passLog.artwork.push(
      logLine(
        cardIndex,
        `Artwork retrieval ran (top visual ${Math.round((prefilter?.topVisual ?? 0) * 100)}%${
          prefilter?.topKey ? `, ${prefilter.topKey}` : ''
        }) but is not used to identify a card without readable text.`
      )
    );
    passLog.verification.push(
      logLine(cardIndex, 'No card name or collector number could be read. Artwork alone is not used to identify the card.')
    );
    emit(1, 'verify', `Card ${cardIndex + 1}: needs a clearer image.`);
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
      cardKind: 'unknown',
      partial: detection.partial,
      cropDataUrl,
      cropRotation: rotation,
      passLog,
      status: 'unidentified',
      reading,
      parse: null,
      candidates: [],
      selectedKey: null,
      autoKey: null,
      confidence: 'low',
      warnings: [
        'PokeScan could not read the card name or collector number from this image. Hold the card flat, sharp and evenly lit, or search the catalogue manually below.',
        ...(lighting?.guidance ?? []),
      ],
      conflicts: [],
      ocrError: null,
      finishHint,
      processingMs: Math.round(performance.now() - startedAt),
      passTimingsMs: {
        detect: 0,
        enhance: Math.round(enhanceMs),
        ocr: Math.round(ocrMs),
        catalogue: 0,
        verify: 0,
      },
    };
  }

  const prefilter = await prefilterPromise;
  const prefilterMs = performance.now() - readingStart - ocrMs;
  passLog.artwork.push(
    logLine(
      cardIndex,
      prefilter
        ? `Artwork verification candidate: visual ${Math.round(prefilter.topVisual * 100)}%${
            prefilter.topKey ? ` (${prefilter.topKey})` : ''
          }. Artwork is a supporting check, not the primary reader.`
        : 'Artwork verification is not available for this photo.'
    )
  );

  throwIfAborted(signal);
  emit(0.62, 'artwork', `Card ${cardIndex + 1}: searching the catalogue with the name and number…`);
  const matchStart = performance.now();
  const result = await identifyCardFromReading(reading, activeCrop, {
    finishHint,
    language: null,
    preferArtwork: false,
    visualAlternative: visualCrop,
    prefilter,
    symbolCanvas: numberCanvas,
  });
  throwIfAborted(signal);
  const matchMs = performance.now() - matchStart + prefilterMs;

  const candidates = result.candidates.map((candidate) => ({ ...candidate }));
  const parse = result.parse;
  const verifyStart = performance.now();
  const outcome = verifyIdentification(candidates, parse);
  if (result.symbolEvidence) {
    passLog.verification.push(logLine(cardIndex, `Expansion symbol: ${result.symbolEvidence.reason}`));
  }
  passLog.verification.push(...outcome.notes.map((note) => logLine(cardIndex, note)));
  passLog.verification.push(...outcome.conflicts.map((conflict) => logLine(cardIndex, `CONFLICT: ${conflict}`)));

  const sortedArtwork = candidates
    .filter((candidate) => candidate.artworkScore != null)
    .sort((a, b) => (b.artworkScore ?? 0) - (a.artworkScore ?? 0));
  passLog.artwork.push(
    logLine(
      cardIndex,
      sortedArtwork.length > 0
        ? `Artwork compared against ${sortedArtwork.length} candidate illustration(s).`
        : 'Artwork similarity not available for the candidate(s).'
    )
  );
  for (const candidate of sortedArtwork.slice(0, 4)) {
    passLog.artwork.push(
      logLine(
        cardIndex,
        `${candidate.name} · ${candidate.setName} ${candidate.localId} — visual ${Math.round(
          (candidate.visualScore ?? candidate.artworkScore ?? 0) * 100
        )}% (artwork ${Math.round((candidate.artworkScore ?? 0) * 100)}%).`
      )
    );
  }
  passLog.catalogue.push(
    logLine(
      cardIndex,
      `${candidates.length} ranked catalogue candidate(s) from the ${parse?.script === 'japanese' ? 'Japanese' : 'English'} TCGdex catalogue.`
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
  if (outcome.status === 'verified') status = 'verified';
  else if (outcome.status === 'uncertain') {
    status = 'uncertain';
    warnings.push(
      'This card was added automatically as uncertain because not all printed evidence was complete. Check the collector number and printing before using the price.'
    );
  } else if (outcome.status === 'needs-review') {
    status = 'needs-review';
    warnings.push(
      conflicts.length > 0
        ? 'The printed name, collector number and artwork do not give a complete automatic match. Choose the correct printing below; no price is used until you confirm it.'
        : 'The match is not strong enough for automatic exact printing. Choose the strongest candidate below before using a price.'
    );
  } else {
    status = 'unidentified';
    warnings.push('PokeScan will not guess. Search or choose the card manually below; the same photo is reused.');
  }
  if (detection.source === 'fallback') {
    warnings.push('No clear card boundary was found, so the whole photo was analyzed as one card. Correct the match below if needed.');
  }
  if (orientation === 180) {
    warnings.push('The card was rotated 180° in the photo; the upright orientation was recovered from the same image.');
  }
  if (status !== 'verified' && lighting?.guidance.length) {
    for (const tip of lighting.guidance) warnings.push(tip);
  }

  throwIfAborted(signal);
  const enrichTargets = outcome.status === 'verified' || outcome.status === 'uncertain' ? candidates.slice(0, 1) : candidates.slice(0, 5);
  const enriched = skipCardmarket
    ? enrichTargets
    : await enrichCardsWithCardmarket(enrichTargets, { timeoutMs: 12000 }).catch(() => enrichTargets);
  throwIfAborted(signal);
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
        : status === 'uncertain'
          ? 'Status: uncertain. Added automatically with an uncertainty marker; user check recommended.'
        : status === 'needs-review'
          ? 'Status: needs review. Candidate list shown; user confirmation required.'
          : 'Status: unidentified. Manual choice required.'
    )
  );
  emit(
    1,
    'verify',
    `Card ${cardIndex + 1}: ${status === 'verified' ? 'verified' : status === 'uncertain' ? 'uncertain, check the collector number' : status === 'needs-review' ? 'needs review' : 'unidentified'}.`
  );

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
    ...(typeof detection.borderContrast === 'number' ? { borderContrast: detection.borderContrast } : {}),
    detectionSource: detection.source,
    cardKind: 'face',
    partial: detection.partial,
    cropDataUrl,
    cropRotation: rotation,
    passLog,
    status,
    reading,
    parse,
    candidates: pricedCandidates,
    selectedKey: outcome.selectedKey,
    autoKey: outcome.autoKey,
    confidence: candidates[0]?.confidence ?? null,
    warnings,
    conflicts,
    ocrError: null,
    finishHint,
    symbolEvidence: result.symbolEvidence ?? null,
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

/** Run one user-drawn crop through the normal OCR and identification pipeline. */
export async function analyzeManualCard(
  source: HTMLCanvasElement,
  quad: ManualQuad,
  options: {
    rotation?: CropRotation;
    cardIndex?: number;
    id?: string;
    skipCardmarket?: boolean;
    signal?: AbortSignal;
    onProgress?: (fraction: number, stage: MultiScanProgress['stage'], message: string) => void;
  } = {}
): Promise<MultiScanCard> {
  throwIfAborted(options.signal);
  const cardIndex = options.cardIndex ?? 0;
  const detection = manualCropToDetection(quad, {
    id: options.id ?? `manual-${Date.now()}`,
    rotation: options.rotation ?? 0,
    imageWidth: source.width,
    imageHeight: source.height,
    index: cardIndex,
  });
  const emit = options.onProgress ?? (() => {});
  emit(0.05, 'detect', `Card ${cardIndex + 1}: manual crop ready. Correcting perspective and rotation…`);
  return analyzeDetectedCard(
    source,
    detection,
    cardIndex,
    1,
    new Map(),
    emit,
    options.skipCardmarket ?? false,
    options.signal
  );
}

function newMultiScanId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `multi-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function toProgressMessage(cardIndex: number, raw: string): string {
  if (raw.startsWith(`Card ${cardIndex + 1}:`)) return raw;
  return `Card ${cardIndex + 1}: ${raw}`;
}

export async function analyzeSinglePhoto(
  photo: PhotoInput,
  options: {
    maxCards?: number;
    onProgress?: (progress: MultiScanProgress) => void;
    skipCardmarket?: boolean;
    sourceCanvas?: HTMLCanvasElement;
    overlay?: boolean;
    signal?: AbortSignal;
    /** Links the local trace to the queue job that owns this photograph. */
    captureId?: string;
    fingerprint?: string;
    /** Keep an OCR-input thumbnail in the trace for the local ?debug=photo view. */
    debugTrace?: boolean;
  } = {}
): Promise<MultiScanResult> {
  throwIfAborted(options.signal);
  const startedAt = performance.now();
  const onProgress = options.onProgress ?? (() => {});
  const source = options.sourceCanvas ?? (await dataUrlToCanvas(photo.dataUrl));
  const warnings: string[] = [];

  onProgress({ stage: 'detect', cardIndex: -1, cardCount: 0, message: 'Finding every card in the photo…', percent: 3 });
  const detectStart = performance.now();
  const lighting = assessToploaderLighting(source);
  const originalDetection = detectCardsInCanvas(source, {
    maxCards: options.maxCards ?? 10,
    overlay: options.overlay !== false,
  });
  let detection = originalDetection;
  let enhancedCopy: EnhancedScanCopy | null = null;
  // Plastic holders, glare and low contrast can hide the printed card edge.
  // Build a separate enhanced copy and use it when it finds a clearly better
  // card boundary. The original photo remains unchanged for display.
  if (lighting.needsEnhanced || originalDetection.cards.length === 0) {
    const candidateCopy = buildEnhancedScanCopy(source);
    const enhancedDetection = detectCardsInCanvas(candidateCopy.canvas, {
      maxCards: options.maxCards ?? 10,
      overlay: false,
    });
    if (isEnhancedDetectionBetter(originalDetection.cards, enhancedDetection.cards)) {
      const scaleX = candidateCopy.scaleX || 1;
      const scaleY = candidateCopy.scaleY || 1;
      const mappedCards: DetectedCard[] = enhancedDetection.cards.map((card) => ({
        ...card,
        corners: card.corners.map((point) => ({ x: point.x / scaleX, y: point.y / scaleY })) as [Point, Point, Point, Point],
        box: { x: card.box.x / scaleX, y: card.box.y / scaleY, width: card.box.width / scaleX, height: card.box.height / scaleY },
        center: { x: card.center.x / scaleX, y: card.center.y / scaleY },
        widthPx: card.widthPx / scaleX,
        heightPx: card.heightPx / scaleY,
      }));
      detection = {
        ...originalDetection,
        cards: mappedCards,
        totalFound: enhancedDetection.totalFound,
        discardedCandidates: enhancedDetection.discardedCandidates ?? originalDetection.discardedCandidates,
        debug: [
          ...originalDetection.debug,
          ...enhancedDetection.debug.map((line) => `ENHANCED ${line}`),
          `TOP_LOADER_PASS: enhanced boundary chosen; bright border ${(lighting.brightBorder * 100).toFixed(0)}%, glare ${(lighting.glare * 100).toFixed(1)}%.`,
        ],
      };
    }
    // Keep the enhanced copy for OCR when glare or a holder was detected, even
    // if the original boundary was kept.
    if (lighting.needsEnhanced || lighting.glare > 0.04 || lighting.suspectedToploader) {
      enhancedCopy = candidateCopy;
    } else if (detection === originalDetection) {
      enhancedCopy = null;
    }
  }
  const detectMs = performance.now() - detectStart;
  const cardCount = detection.cards.length;

  // Never send a centred fallback crop or a carpet-only image to OCR. Show
  // the original photograph and let the user draw the card boundary.
  if (cardCount === 0) {
    const totalMs = Math.round(performance.now() - startedAt);
    const now = new Date().toISOString();
    const warning =
      'No card boundary was found in this photograph. OCR was skipped so a carpet-only crop is never analyzed. Draw a crop around the card to identify it.';
    const extraGuidance = lighting.guidance.length
      ? lighting.guidance
      : lighting.suspectedToploader || lighting.glare > 0.03
        ? ['If the card is inside a toploader, tilt it slightly to move glare off the edges and fill most of the frame.']
        : ['Keep all four card corners inside the frame, hold the phone steady and avoid shadows across the card.'];
    const placeholder: MultiScanCard = {
      id: 'no-card-boundary',
      index: 0,
      corners: [],
      box: { x: 0, y: 0, width: 0, height: 0 },
      center: { x: 0, y: 0 },
      angleDeg: 0,
      widthPx: 0,
      heightPx: 0,
      areaFraction: 0,
      detectionScore: 0,
      detectionSource: 'none',
      partial: false,
      detectionFailed: true,
      cropDataUrl: '',
      passLog: {
        detection: ['No reliable card outline was found. OCR was not run on the full photo.'],
        enhancement: [],
        ocr: [],
        artwork: [],
        catalogue: [],
        verification: [],
      },
      status: 'unidentified',
      reading: null,
      parse: null,
      candidates: [],
      selectedKey: null,
      autoKey: null,
      confidence: 'low',
      warnings: [warning, ...extraGuidance],
      conflicts: [],
      ocrError: null,
      finishHint: null,
      processingMs: totalMs,
      passTimingsMs: { detect: Math.round(detectMs), enhance: 0, ocr: 0, catalogue: 0, verify: 0 },
    };
    const result: MultiScanResult = {
      id: newMultiScanId(),
      createdAt: now,
      photo,
      overlayDataUrl: originalDetection.overlayDataUrl,
      cards: [placeholder],
      totalFound: 0,
      discardedCandidates: 0,
      method: 'none',
      totalMs,
      warnings: [warning, ...extraGuidance],
      debug: [
        ...detection.debug,
        `LIGHTING: bright border ${(lighting.brightBorder * 100).toFixed(0)}%, glare ${(lighting.glare * 100).toFixed(1)}%, contrast ${lighting.contrast}, suspectedToploader=${lighting.suspectedToploader}`,
        `DETECT_MS=${Math.round(detectMs)}`,
        `TOTAL_MS=${totalMs}`,
        'OCR_SKIPPED=no_card_boundary',
      ],
    };
    result.trace = buildPhotoTrace({
      captureId: options.captureId,
      fingerprint: options.fingerprint,
      photo,
      result,
      debug: options.debugTrace,
      reason: warning,
    });
    onProgress({ stage: 'complete', cardIndex: -1, cardCount: 0, message: 'Card boundary not found. Draw a crop around the card.', percent: 100 });
    return result;
  }
  if (detection.totalFound > cardCount) {
    warnings.push(`Found ${detection.totalFound} card-like objects; analyzed the first ${cardCount} (the 10-card limit).`);
  }
  if ((detection.discardedCandidates ?? 0) > 0) {
    warnings.push(
      `${detection.discardedCandidates} overlapping or unclear card region${detection.discardedCandidates === 1 ? '' : 's'} could not be separated reliably and ${detection.discardedCandidates === 1 ? 'was' : 'were'} left out. Cards that were detected are kept. If a card is missing, retake the photo from above with the cards spread apart.`
    );
  }
  onProgress({
    stage: 'detect',
    cardIndex: -1,
    cardCount,
    message: `Found ${cardCount} ${cardCount === 1 ? 'card' : 'cards'}. Reading card text…`,
    percent: 8,
  });

  const fractions = new Float64Array(cardCount);
  const emitProgress = (cardIndex: number, fraction: number, stage: MultiScanProgress['stage'], message: string) => {
    fractions[cardIndex] = Math.max(fractions[cardIndex], Math.min(1, fraction));
    const average = cardCount > 0 ? fractions.reduce((sum, value) => sum + value, 0) / cardCount : 1;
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
  const concurrency = cardProcessingConcurrency(cardCount, isMobileDevice());
  let nextIndex = 0;
  const worker = async () => {
    for (;;) {
      throwIfAborted(options.signal);
      const current = nextIndex++;
      if (current >= cardCount) return;
      results[current] = await analyzeDetectedCard(
        source,
        detection.cards[current],
        current,
        cardCount,
        ocrCache,
        (fraction, stage, message) => emitProgress(current, fraction, stage, message),
        options.skipCardmarket === true,
        options.signal,
        enhancedCopy,
        lighting
      );
    }
  };
  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  for (let i = 0; i < results.length; i++) {
    if (!results[i]) {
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
        partial: fallbackDetection.partial,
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

  const result: MultiScanResult = {
    id: newMultiScanId(),
    createdAt: new Date().toISOString(),
    photo,
    overlayDataUrl: detection.overlayDataUrl,
    cards: results,
    totalFound: detection.totalFound,
    discardedCandidates: detection.discardedCandidates ?? 0,
    method: detection.method,
    totalMs: Math.round(totalMs),
    warnings,
    debug: [
      ...detection.debug,
      `LIGHTING: bright border ${(lighting.brightBorder * 100).toFixed(0)}%, glare ${(lighting.glare * 100).toFixed(1)}%, contrast ${lighting.contrast}, suspectedToploader=${lighting.suspectedToploader}`,
      ...(enhancedCopy ? ['ENHANCED_COPY: used for OCR; original photo preserved.'] : []),
      `DETECT_MS=${Math.round(detectMs)}`,
      `TOTAL_MS=${Math.round(totalMs)}`,
    ],
  };
  result.trace = buildPhotoTrace({
    captureId: options.captureId,
    fingerprint: options.fingerprint,
    photo,
    result,
    debug: options.debugTrace,
  });
  return result;
}

export { toProgressMessage };
