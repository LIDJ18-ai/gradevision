/**
 * Set-symbol evidence helpers. A symbol comparison is supporting evidence only:
 * it can separate printings when the artwork and number are already close, but
 * it never proves an exact printing by itself and never invents a set.
 */

export interface SymbolObservation {
  setId: string;
  score: number;
}

export interface SymbolEvidence {
  setId: string | null;
  score: number;
  strength: 'none' | 'weak' | 'supporting';
  reason: string;
}

/**
 * Resolve symbol similarity observations into conservative evidence. A clear
 * winner above the threshold with a real margin over the runner-up gives
 * "supporting" evidence. Everything else returns no set.
 */
export function resolveSetSymbolEvidence(observations: SymbolObservation[]): SymbolEvidence {
  const valid = observations
    .filter((item) => item.setId && Number.isFinite(item.score))
    .map((item) => ({ setId: item.setId, score: Math.max(0, Math.min(1, item.score)) }))
    .sort((a, b) => b.score - a.score);
  if (valid.length === 0) {
    return { setId: null, score: 0, strength: 'none', reason: 'No set symbol was compared.' };
  }
  const top = valid[0];
  const runnerUp = valid[1];
  const margin = runnerUp ? top.score - runnerUp.score : 1;
  if (top.score < 0.45) {
    return { setId: null, score: top.score, strength: 'none', reason: 'Set symbol similarity is too low; the symbol stays unknown.' };
  }
  if (runnerUp && margin < 0.08) {
    return { setId: null, score: top.score, strength: 'weak', reason: 'Set symbol matches several sets almost equally; the symbol stays unknown.' };
  }
  return {
    setId: top.setId,
    score: top.score,
    strength: 'supporting',
    reason: `Set symbol supports ${top.setId} (${Math.round(top.score * 100)}%, margin ${Math.round(margin * 100)}%).`,
  };
}

export type PrintingClass =
  | 'exact-printing'
  | 'correct-pokemon-wrong-printing'
  | 'correct-artwork-wrong-set'
  | 'correct-set-wrong-number'
  | 'insufficient-evidence';

export interface PrintingEvidence {
  visualScore: number;
  artworkScore: number;
  numberMatch: boolean | null;
  candidateSetId: string | null;
  candidateLocalId: string | null;
  topSetId: string | null;
  topLocalId: string | null;
  topArtworkScore: number;
  topVisualScore: number;
}

/**
 * Classify why a candidate is or is not the exact printing. Each signal stays
 * separate so the UI can explain "correct Pokemon, wrong printing" instead of
 * only a total score.
 */
export function classifyPrintingEvidence(evidence: PrintingEvidence): PrintingClass {
  const { visualScore, artworkScore, numberMatch } = evidence;
  const sameSet = evidence.candidateSetId != null && evidence.candidateSetId === evidence.topSetId;
  const sameNumber =
    evidence.candidateLocalId != null &&
    evidence.topLocalId != null &&
    evidence.candidateLocalId.replace(/^([A-Z-]*?)0+(\d)/i, '$1$2') === evidence.topLocalId.replace(/^([A-Z-]*?)0+(\d)/i, '$1$2');
  const artworkClose = artworkScore >= evidence.topArtworkScore - 0.06;
  const visualClose = visualScore >= evidence.topVisualScore - 0.06;
  if (numberMatch === false) {
    if (sameSet && !sameNumber) return 'correct-set-wrong-number';
    if (artworkClose) return 'correct-artwork-wrong-set';
    if (visualClose) return 'correct-pokemon-wrong-printing';
    return 'insufficient-evidence';
  }
  if (numberMatch === true && artworkClose && visualClose) return 'exact-printing';
  if (visualClose && artworkClose && !sameSet) return 'correct-artwork-wrong-set';
  if (visualClose && numberMatch == null) return 'insufficient-evidence';
  return 'insufficient-evidence';
}
