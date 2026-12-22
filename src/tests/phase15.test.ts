import { describe, expect, it } from 'vitest';
import { parseCollectorNumberText, parseCompactSlashlessNumber } from '@/lib/collectorNumber';
import { extractCardNumber, nameSimilarity } from '@/lib/ocrParse';
import { isStaleCameraResult, framesLookSame } from '@/lib/frameQuality';
import {
  bulkConfidenceExplanation,
  bulkFilterItems,
  type BulkBatchItem,
} from '@/lib/bulkBatch';
import {
  decideFairCardAddition,
  emptyFairDuplicateState,
  FAIR_DUPLICATE_WINDOW_MS,
} from '@/lib/fairScan';
import { verifyIdentification } from '@/lib/multiScan';
import { looksLikeTightNumberCandidate } from '@/lib/cardReader';
import type { IdentifiedCard, MultiScanCard, OcrParse } from '@/types';

function fakeCandidate(overrides: Partial<IdentifiedCard>): IdentifiedCard {
  return {
    key: 'ja:PMCG4-017',
    id: 'PMCG4-017',
    language: 'ja',
    tcgdexLanguage: 'ja',
    name: 'わるいリザードン',
    setName: 'ロケット団',
    localId: '017',
    setOfficial: null,
    setTotal: null,
    setCode: null,
    setId: 'PMCG4',
    imageBase: '',
    rarity: null,
    matchScore: 0.64,
    matchReasons: [],
    matchNameScore: 0.8,
    matchNumberScore: 0.5,
    matchTotalMatched: false,
    artworkScore: null,
    layoutScore: null,
    visualScore: null,
    printingScore: null,
    setSymbolScore: null,
    confidence: 'low',
    ...overrides,
  } as IdentifiedCard;
}

describe('Phase 15 Japanese collector numbers and title evidence', () => {
  it('reads full-width Japanese digits and slash without inventing digits', () => {
    const fraction = parseCollectorNumberText('０１５／０６５');
    expect(fraction?.localId).toBe('015');
    expect(fraction?.total).toBe('065');
    const other = parseCollectorNumberText('０１７／０６５');
    expect(other?.localId).toBe('017');
    const extracted = extractCardNumber('No. ０１５／０６５');
    expect(extracted?.localId).toBe('015');
    expect(extracted?.total).toBe('65');
  });

  it('still rejects meaningless full-width text', () => {
    expect(parseCollectorNumberText('ーーン')).toBeNull();
    expect(extractCardNumber('わるいリザー')).toBeNull();
  });

  it('keeps both Japanese printings tied when the partial title cannot separate them', () => {
    const shortPrinting = nameSimilarity(['わるいリザー'], 'わるいリザード');
    const longPrinting = nameSimilarity(['わるいリザー'], 'わるいリザードン');
    // Both are real prefix matches of similar strength. Neither may win alone.
    expect(shortPrinting).toBe(longPrinting);
    expect(shortPrinting).toBeGreaterThanOrEqual(0.8);
    const candidates = [
      fakeCandidate({ key: 'ja:PMCG4-015', id: 'PMCG4-015', localId: '015', name: 'わるいリザード', confidence: 'medium' }),
      fakeCandidate({}),
    ];
    const keys = candidates.map((candidate) => candidate.key);
    const parse: OcrParse = {
      rawTop: 'わるいリザー',
      rawBottom: '',
      cleanedLines: ['わるいリザー'],
      nameQueries: ['わるいリザー'],
      number: null,
      script: 'japanese',
      languageScores: {},
      explicitLanguage: null,
      suggestedLanguage: 'ja',
      setCodeCandidates: [],
      rarityHints: [],
      debug: [],
    };
    const outcome = verifyIdentification(candidates, parse);
    expect(outcome.status).not.toBe('verified');
    expect(['needs-review', 'unidentified']).toContain(outcome.status);
    // The ambiguous candidate list is preserved, not collapsed to one guess.
    expect(candidates.map((candidate) => candidate.key)).toEqual(keys);
  });
});

describe('Phase 15 mobile compact OCR recovery', () => {
  it('keeps the shorter local number alternative for a compact slash-less read', () => {
    const parsed = parseCompactSlashlessNumber('41130', 80);
    expect(parsed?.localId).toBe('41');
    expect(parsed?.total).toBe('130');
    expect(parsed?.alternatives).toContain('4');
  });

  it('rejects a low-confidence compact slash-less read', () => {
    expect(parseCompactSlashlessNumber('41130', 40)).toBeNull();
  });

  it('only retries tight number crops for number-shaped lines', () => {
    // Mobile reads that the tight retry fixed.
    expect(looksLikeTightNumberCandidate('*sV49/SV')).toBe(true);
    expect(looksLikeTightNumberCandidate('4WI30')).toBe(true);
    expect(looksLikeTightNumberCandidate('4130*')).toBe(true);
    expect(looksLikeTightNumberCandidate('41130')).toBe(true);
    // Attack/flavour lines from unreadable inner cards must not cost extra OCR.
    expect(looksLikeTightNumberCandidate('forest fires. LY. 76 06')).toBe(false);
    expect(looksLikeTightNumberCandidate('17AX0TA')).toBe(false);
    expect(looksLikeTightNumberCandidate('Fire Spin Discard 2 Energy')).toBe(false);
    // Corner lines keep the misread-slash check.
    expect(looksLikeTightNumberCandidate('SV49/SV', true)).toBe(true);
    expect(looksLikeTightNumberCandidate('Discard', true)).toBe(false);
  });
});

function signature(value: number): Uint8Array {
  return new Uint8Array(Array.from({ length: 64 }, () => value));
}

describe('Phase 15 continuous scanning guards', () => {
  it('discards a result when the live camera view changed during OCR', () => {
    const captured = signature(100);
    const liveNewCard = signature(180);
    expect(isStaleCameraResult(captured, liveNewCard)).toBe(true);
    expect(isStaleCameraResult(captured, signature(102))).toBe(false);
    // Missing signatures keep the captured-frame flow instead of blocking it.
    expect(isStaleCameraResult(new Uint8Array(0), liveNewCard)).toBe(false);
    expect(framesLookSame(captured, signature(102))).toBe(true);
  });

  it('blocks the same card while it stays visible and scans a different card at once', () => {
    let state = emptyFairDuplicateState();
    const first = decideFairCardAddition('camera', state, 'en:base4-4', 1000);
    expect(first.blocked).toBe(false);
    state = first.state;
    // The same card remains in view.
    expect(decideFairCardAddition('camera', state, 'en:base4-4', 2500).blocked).toBe(true);
    // A different card replaces it quickly and must be scanned.
    const second = decideFairCardAddition('camera', state, 'en:base4-2', 2600);
    expect(second.blocked).toBe(false);
    state = second.state;
    // The first card can be scanned again after the window when it is back.
    expect(decideFairCardAddition('camera', state, 'en:base4-4', 2600 + FAIR_DUPLICATE_WINDOW_MS + 1).blocked).toBe(false);
  });

  it('lets a manual upload run without changing camera duplicate state', () => {
    const state = emptyFairDuplicateState();
    const upload = decideFairCardAddition('upload', state, 'en:base4-4', 1000);
    expect(upload.blocked).toBe(false);
    expect(upload.state).toBe(state);
  });
});

function fakeCard(overrides: Partial<MultiScanCard> = {}): MultiScanCard {
  return {
    id: 'card-1',
    index: 0,
    corners: [],
    box: { x: 0, y: 0, width: 10, height: 10 },
    center: { x: 5, y: 5 },
    angleDeg: 0,
    widthPx: 10,
    heightPx: 10,
    areaFraction: 0.1,
    detectionScore: 0.9,
    detectionSource: 'foreground',
    cardKind: 'face',
    partial: false,
    cropDataUrl: '',
    passLog: { detection: [], enhancement: [], ocr: [], artwork: [], catalogue: [], verification: [] },
    status: 'needs-review',
    reading: null,
    parse: null,
    candidates: [],
    selectedKey: null,
    autoKey: null,
    confidence: null,
    warnings: [],
    conflicts: [],
    ocrError: null,
    finishHint: null,
    processingMs: 0,
    passTimingsMs: {},
    ...overrides,
  } as MultiScanCard;
}

function batchItem(id: string, card: MultiScanCard, state: BulkBatchItem['state'] = 'pending'): BulkBatchItem {
  return { id, index: 0, card, state };
}

describe('Phase 15 Bulk Scan confidence and review grouping', () => {
  it('never hides an unconfirmed or tied printing behind a verified label', () => {
    const candidate = fakeCandidate({
      language: 'en',
      key: 'en:base4-4',
      name: 'Charizard',
      setName: 'Base Set 2',
      matchScore: 0.98,
      matchNameScore: 1,
      matchNumberScore: 1,
      visualScore: 0.8,
    });
    const verified = fakeCard({ status: 'verified', candidates: [candidate], selectedKey: candidate.key });
    expect(bulkConfidenceExplanation(verified)).toMatch(/^Printing confirmed\./);

    const uncertain = fakeCard({ status: 'uncertain', candidates: [candidate] });
    expect(bulkConfidenceExplanation(uncertain)).toMatch(/^Printing not confirmed\./);

    const tie = fakeCard({
      status: 'needs-review',
      candidates: [
        fakeCandidate({ key: 'ja:PMCG4-015', name: 'わるいリザード', setName: 'ロケット団', matchScore: 0.69 }),
        fakeCandidate({ key: 'ja:PMCG4-017', name: 'わるいリザードン', setName: 'ロケット団', matchScore: 0.69 }),
      ],
    });
    const text = bulkConfidenceExplanation(tie);
    expect(text).toMatch(/^Printing not confirmed\./);
    expect(text).toContain('わるいリザード');
    expect(text).toContain('わるいリザードン');
    expect(text).toMatch(/same visible title evidence/);
  });

  it('groups uncertain cards for review and hides dismissed false detections', () => {
    const verified = fakeCard({ status: 'verified' });
    const review = fakeCard({ status: 'needs-review' });
    const uncertain = fakeCard({ status: 'uncertain' });
    const items = [
      batchItem('a', verified),
      batchItem('b', review),
      batchItem('c', uncertain),
      batchItem('d', fakeCard({ status: 'unidentified' }), 'dismissed'),
    ];
    expect(bulkFilterItems(items, 'all').map((item) => item.id)).toEqual(['a', 'b', 'c']);
    expect(bulkFilterItems(items, 'verified').map((item) => item.id)).toEqual(['a']);
    expect(bulkFilterItems(items, 'review').map((item) => item.id)).toEqual(['b', 'c']);
  });
});
