import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import type { IdentifiedCard, OcrParse, VariantOption } from '@/types';
import {
  applyPrintedNumberOverride,
  PRINTED_NUMBER_OVERRIDES,
  printedLocalIdForBrief,
} from '@/lib/catalogueOverrides';
import { buildIdentifiedCard } from '@/lib/variants';
import { filterCardsByNumber } from '@/lib/catalogueIndex';
import {
  buildCustomCatalogueRecord,
  customRecordToIdentifiedCard,
  makeCustomCardId,
  sanitizeCustomRecord,
} from '@/lib/customCatalogue';
import {
  applyJobResult,
  markJobTimedOut,
  retryJob,
  timedOutJobIds,
  updateJobProgress,
  PHOTO_SCAN_TIMEOUT_MS,
  type PhotoJob,
} from '@/lib/photoQueue';
import { isPriceStale, STALE_PRICE_MS } from '@/lib/pricing';
import { resetCatalogueCacheForTests, loadCachedJson } from '@/lib/catalogueCache';
import { verifyIdentification } from '@/lib/multiScan';
import { calculateCartLine, makeCartItem } from '@/lib/cart';
import { collectionPriceFor } from '@/lib/collection';

function candidate(overrides: Partial<IdentifiedCard> = {}): IdentifiedCard {
  return {
    key: 'en:30th-c-001',
    id: '30th-c-001',
    name: 'Charizard',
    localId: '4',
    language: 'en',
    tcgdexLanguage: 'en',
    imageBase: null,
    setName: '30th Classic Collection',
    setId: '30th-c',
    setOfficial: 102,
    setTotal: 102,
    rarity: 'None',
    variants: [],
    matchScore: 0.96,
    matchReasons: [],
    confidence: 'high',
    matchNameScore: 1,
    matchNumberScore: 1,
    matchTotalMatched: true,
    artworkScore: null,
    visualScore: null,
    ...overrides,
  };
}

function parseFor30th(): OcrParse {
  return {
    rawTop: 'Charizard',
    rawBottom: '4/102',
    cleanedLines: ['Charizard'],
    nameQueries: ['Charizard'],
    number: { localId: '4', total: '102', raw: '4/102' },
    script: 'latin',
    languageScores: {},
    explicitLanguage: null,
    suggestedLanguage: null,
    setCodeCandidates: [],
    rarityHints: [],
    debug: [],
  };
}

function job(overrides: Partial<PhotoJob> = {}): PhotoJob {
  return {
    id: 'job-1',
    captureOrder: 1,
    capturedAt: '2026-12-23T10:00:00.000Z',
    photo: { dataUrl: 'data:image/jpeg;base64,AAAA', width: 900, height: 1200 },
    source: 'upload',
    fingerprint: 'fp-1',
    status: 'processing',
    progress: { percent: 40, message: 'Reading the card name…' },
    updatedAt: '2026-12-23T10:00:00.000Z',
    ...overrides,
  };
}

describe('Phase 22 catalogue overrides and missing cards', () => {
  it('keeps the 30th Classic Collection Charizard printed number 4 while keeping its TCGdex identity', () => {
    expect(PRINTED_NUMBER_OVERRIDES['30th-c-001']?.localId).toBe('4');
    expect(printedLocalIdForBrief({ id: '30th-c-001', localId: '001' })).toBe('4');
    expect(printedLocalIdForBrief({ id: 'base1-4', localId: '4' })).toBe('4');
    expect(printedLocalIdForBrief({ id: 'base1-58', localId: '58' })).toBe('58');

    const card = applyPrintedNumberOverride(candidate({ localId: '001', setOfficial: 30, setTotal: 30 }));
    expect(card.id).toBe('30th-c-001');
    expect(card.key).toBe('en:30th-c-001');
    expect(card.localId).toBe('4');
    expect(card.catalogueLocalId).toBe('001');
    expect(card.setOfficial).toBe(102);
    expect(card.setTotal).toBe(102);
    expect(card.collectorNumberNote).toMatch(/original Base Set collector number 4\/102/i);
  });

  it('applies the printed-number override when the TCGdex detail is built', () => {
    const card = buildIdentifiedCard(
      {
        id: '30th-c-001',
        localId: '001',
        name: 'Charizard',
        image: undefined,
        rarity: 'None',
        set: { id: '30th-c', name: '30th Classic Collection', cardCount: { official: 30, total: 30 } },
        variants_detailed: [
          {
            type: 'holo',
            subtype: 'standard',
            stamp: ['30th-anniversary'],
            variantId: 'printing-1',
            thirdParty: { cardmarket: 907940 },
            pricing: {
              cardmarket: {
                idProduct: 907940,
                trend: 162.12,
                low: 130,
                updated: '2026-12-22T20:22:35.258Z',
              },
            },
          },
        ],
      },
      { language: 'en', tcgdexLanguage: 'en' }
    );
    expect(card.localId).toBe('4');
    expect(card.catalogueLocalId).toBe('001');
    expect(card.name).toBe('Charizard');
    expect(card.setName).toBe('30th Classic Collection');
    expect(card.variants[0].finish).toBe('holo');
    expect(card.variants[0].cardmarketProductId).toBe(907940);
  });

  it('finds the 30th Charizard by its printed number 4 in number filtering and exact verification', () => {
    const briefs = [
      { id: 'base1-4', localId: '4', name: 'Charizard' },
      { id: '30th-c-001', localId: '001', name: 'Charizard' },
      { id: 'sv3-125', localId: '125', name: 'Charizard ex' },
    ];
    expect(filterCardsByNumber(briefs, '4').map((brief) => brief.id)).toEqual(['base1-4', '30th-c-001']);
    expect(filterCardsByNumber(briefs, '004').map((brief) => brief.id)).toEqual(['base1-4', '30th-c-001']);

    const outcome = verifyIdentification([candidate()], parseFor30th());
    expect(outcome.status).toBe('verified');
    expect(outcome.autoKey).toBe('en:30th-c-001');
    expect(outcome.conflicts).toEqual([]);
  });

  it('does not auto-verify a same-name reprint when the collector number is missing', () => {
    const parse = { ...parseFor30th(), number: null };
    const baseSet = candidate({
      key: 'en:base1-4',
      id: 'base1-4',
      setName: 'Base Set',
      setOfficial: 102,
      setTotal: 102,
      matchNumberScore: 0,
      matchTotalMatched: false,
      artworkScore: 0.91,
      visualScore: 0.91,
    });
    const reprint = candidate({
      matchNumberScore: 0,
      matchTotalMatched: false,
      artworkScore: 0.9,
      visualScore: 0.9,
    });
    const outcome = verifyIdentification([baseSet, reprint], parse);
    expect(outcome.status).not.toBe('verified');
    expect(outcome.status).toBe('needs-review');
    expect(outcome.conflicts.join(' ')).toMatch(/another printing/i);
  });

  it('creates one deterministic missing-card record and reuses the same id for leading-zero numbers', () => {
    const input = {
      name: 'Charizard',
      localId: '004',
      setOfficial: '102',
      setTotal: '102',
      setId: '30CBS',
      setName: '30th Classic Collection',
      setCode: '30CBS',
      language: 'en' as const,
      rarity: 'R · Rare',
      finish: 'holo' as const,
    };
    const first = buildCustomCatalogueRecord(input, '2026-12-23T10:00:00.000Z');
    const second = buildCustomCatalogueRecord({ ...input, localId: '4', name: '  charizard ' }, '2026-12-23T11:00:00.000Z');
    expect(first.id).toBe(second.id);
    expect(first.id).toBe(makeCustomCardId({ language: 'en', setId: '30CBS', localId: '4', name: 'Charizard' }));
    expect(sanitizeCustomRecord(first)?.setTotal).toBe(102);
    expect(sanitizeCustomRecord({ ...first, id: 'not-custom' })).toBeNull();
  });

  it('converts a missing-card record to a card with no invented artwork or price', () => {
    const record = buildCustomCatalogueRecord({
      name: 'Missing Card',
      localId: '7',
      setTotal: '30',
      setName: 'Test Collection',
      language: 'en',
      finish: 'reverse',
      rarity: 'R · Rare',
    });
    const card = customRecordToIdentifiedCard(record);
    expect(card.id).toBe(record.id);
    expect(card.imageBase).toBeNull();
    expect(card.variants).toHaveLength(1);
    expect(card.variants[0].finish).toBe('reverse');
    expect(card.variants[0].guideLow).toBeNull();
    expect(card.variants[0].cardmarketGuide?.mappingStatus).toBe('unavailable');
    expect(collectionPriceFor(card, card.variants[0], 'NM')).toBeNull();
  });
});

describe('Phase 22 scan timeout and stale result safety', () => {
  it('marks an old processing job as failed with a retryable message', () => {
    const now = Date.parse('2026-12-23T10:02:00.000Z');
    const processing = job();
    expect(timedOutJobIds([processing], now, PHOTO_SCAN_TIMEOUT_MS)).toEqual(['job-1']);
    const fresh = updateJobProgress([processing], 'job-1', 60, 'Matching the catalogue…', '2026-12-23T10:01:50.000Z')[0];
    expect(timedOutJobIds([fresh], now, PHOTO_SCAN_TIMEOUT_MS)).toEqual([]);
    const failed = markJobTimedOut([processing], 'job-1', PHOTO_SCAN_TIMEOUT_MS, '2026-12-23T10:02:00.000Z')[0];
    expect(failed.status).toBe('failed');
    expect(failed.error).toMatch(/timed out after 60 seconds/i);
    expect(failed.photo.dataUrl).toBe(processing.photo.dataUrl);
    expect(failed.progress).toBeUndefined();
    expect(retryJob([failed], 'job-1')[0].status).toBe('captured');
  });

  it('never attaches a late result to a job that already timed out', () => {
    const failed = markJobTimedOut([job()], 'job-1', PHOTO_SCAN_TIMEOUT_MS)[0];
    const next = applyJobResult([failed], 'job-1', {
      result: {
        id: 'late-result',
        createdAt: '2026-12-23T10:02:01.000Z',
        photo: failed.photo,
        overlayDataUrl: '',
        cards: [],
        totalFound: 0,
        method: 'test',
        totalMs: 100,
        warnings: [],
        debug: [],
      },
      decisions: [],
      status: 'needs-review',
      processingMs: 100,
    });
    expect(next[0].status).toBe('failed');
    expect(next[0].result).toBeUndefined();
  });
});

describe('Phase 22 pricing and condition estimate', () => {
  it('labels a stored price as stale only after the stale budget', () => {
    const now = Date.parse('2026-12-23T12:00:00.000Z');
    expect(isPriceStale(new Date(now - 60_000).toISOString(), now)).toBe(false);
    expect(isPriceStale(new Date(now - STALE_PRICE_MS - 1).toISOString(), now)).toBe(true);
    expect(isPriceStale('not-a-date', now)).toBe(true);
    expect(isPriceStale(null, now)).toBe(false);
  });

  it('keeps the official market reference separate from a manual condition estimate', () => {
    const card = candidate({
      variants: [
        {
          id: 'v1-holo',
          finish: 'holo',
          finishLabel: 'Holo',
          detail: '',
          cardmarketProductId: 907940,
          guideLow: 130,
          guideUpdated: '2026-12-22T20:22:35.258Z',
          guideTrend: 162.12,
          cardmarketGuide: {
            productId: 907940,
            mappingStatus: 'verified',
            mappingReason: 'Verified.',
            priceColumn: 'regular',
            priceColumnReason: 'Regular column.',
            fields: null,
            trend: 162.12,
            low: 130,
            priceUpdatedAt: '2026-12-21T02:46:58+0100',
            source: 'cardmarket-official',
            note: '',
          },
        } satisfies VariantOption,
      ],
    });
    const item = makeCartItem({
      card,
      variant: card.variants[0],
      confidence: 'confirmed',
      condition: 'LP',
      source: 'collection',
    });
    expect(item.price?.amountEur).toBe(162.12);
    const line = calculateCartLine({ ...item, conditionValuePct: 80 }, 100);
    expect(line.marketUnitEur).toBe(162.12);
    expect(line.conditionValuePct).toBe(80);
    expect(line.conditionValueEur).toBeCloseTo(129.7, 2);
    expect(line.finalUnitEur).toBeCloseTo(129.7, 2);
  });
});

describe('Phase 22 catalogue cache and coverage report', () => {
  it('reuses a cached response and falls back to stale data when the loader fails', async () => {
    resetCatalogueCacheForTests();
    const key = `test-cache-${Date.now()}-${Math.random()}`;
    let calls = 0;
    const first = await loadCachedJson(key, {
      maxAgeMs: 60_000,
      loader: async () => {
        calls += 1;
        return { value: 1 };
      },
    });
    const second = await loadCachedJson(key, {
      maxAgeMs: 60_000,
      loader: async () => {
        calls += 1;
        return { value: 2 };
      },
    });
    expect(first.value).toEqual({ value: 1 });
    expect(second.value).toEqual({ value: 1 });
    expect(second.fromCache).toBe(true);
    expect(calls).toBe(1);
    const stale = await loadCachedJson(key, {
      maxAgeMs: -1,
      loader: async () => {
        throw new Error('network down');
      },
    });
    expect(stale.value).toEqual({ value: 1 });
    expect(stale.stale).toBe(true);
  });

  it('ships a catalogue coverage report with set, card, language and Cardmarket counts', () => {
    const report = JSON.parse(readFileSync('public/catalogue-coverage.json', 'utf8')) as {
      tcgdex: {
        totals: {
          setsInEnglish: number;
          cardsInEnglish: number;
          languagesWithCards: number;
          cardsWithMissingNumberInEnglish: number;
          cardsWithMissingArtworkInEnglish: number;
        };
        languages: Array<{ code: string; cards: number }>;
      };
      cardmarket: { products: number; priceGuideRows: number };
      limitations: string[];
    };
    expect(report.tcgdex.totals.setsInEnglish).toBeGreaterThanOrEqual(220);
    expect(report.tcgdex.totals.cardsInEnglish).toBeGreaterThan(23000);
    expect(report.tcgdex.totals.languagesWithCards).toBeGreaterThanOrEqual(10);
    expect(report.tcgdex.languages.find((item) => item.code === 'ja')?.cards).toBeGreaterThan(10000);
    expect(report.tcgdex.languages.find((item) => item.code === 'sv')?.cards ?? 0).toBe(0);
    expect(report.tcgdex.totals.cardsWithMissingNumberInEnglish).toBe(0);
    expect(report.tcgdex.totals.cardsWithMissingArtworkInEnglish).toBeGreaterThan(0);
    expect(report.cardmarket.products).toBeGreaterThan(70000);
    expect(report.cardmarket.priceGuideRows).toBeGreaterThan(70000);
    expect(report.limitations.join(' ')).toMatch(/collector numbers/i);
  });
});
