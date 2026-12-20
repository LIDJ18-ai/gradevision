import { describe, expect, it } from 'vitest';
import type { BulkScanEntry, IdentifiedCard, VariantOption } from '@/types';
import {
  bulkSessionCsvFilename,
  bulkSessionToCsv,
  makeBulkEntry,
  makeBulkSession,
  pickDefaultVariant,
  sanitizeQuantity,
  summarizeBulkSession,
} from '@/lib/bulkScan';

const pricedVariant: VariantOption = {
  id: 'v0-holo-12345-low',
  finish: 'holo',
  finishLabel: 'Holo',
  detail: 'Standard',
  cardmarketProductId: 12345,
  guideLow: 2,
  guideUpdated: '2026-12-19T09:00:00.000Z',
  priceField: 'low',
};

const unpricedVariant: VariantOption = {
  id: 'v0-other-none-low',
  finish: 'other',
  finishLabel: 'Standard',
  detail: '',
  guideLow: null,
  guideUpdated: null,
};

function makeCard(name: string, variants: VariantOption[] = [pricedVariant]): IdentifiedCard {
  return {
    key: `en:${name}`,
    id: name.toLowerCase().replace(/\s+/g, '-'),
    name,
    localId: '125',
    language: 'en',
    tcgdexLanguage: 'en',
    imageBase: null,
    setName: 'Obsidian Flames',
    setId: 'sv03',
    setOfficial: 197,
    setTotal: 197,
    rarity: 'Double rare',
    category: 'Pokemon',
    variants,
    matchScore: 0.95,
    matchReasons: ['name matches'],
    confidence: 'high',
  };
}

function entry(
  input: Partial<BulkScanEntry> & Pick<BulkScanEntry, 'card' | 'variant'>,
  id: string
): BulkScanEntry {
  return makeBulkEntry(
    {
      imageDataUrl: 'data:image/jpeg;base64,AAAA',
      card: input.card,
      variant: input.variant,
      condition: input.condition ?? 'NM',
      manual: input.manual ?? null,
      quantity: input.quantity ?? 1,
    },
    { id, createdAt: input.createdAt ?? '2026-12-20T10:00:00.000Z' }
  );
}

function makeSession(entries: BulkScanEntry[], percentageInput = '80') {
  return {
    ...makeBulkSession({ name: 'Bulk scan 1', percentageInput, defaultCondition: 'NM', entries }),
    id: 'session-1',
  };
}

describe('bulk session totals', () => {
  it('counts quantities, duplicate cards, conditions and manual prices', () => {
    const charizard = makeCard('Charizard ex');
    const pikachu = makeCard('Pikachu', [unpricedVariant]);
    const entries = [
      entry({ card: charizard, variant: pricedVariant, quantity: 3 }, 'entry-1'),
      entry(
        {
          card: charizard,
          variant: pricedVariant,
          condition: 'LP',
          manual: { amountEur: 10, checkedAt: '2026-12-20T10:05:00.000Z' },
          quantity: 2,
        },
        'entry-2'
      ),
      entry({ card: pikachu, variant: unpricedVariant }, 'entry-3'),
    ];
    const session = makeSession(entries);

    expect(summarizeBulkSession(session)).toEqual({
      scannedCards: 6,
      pricedCards: 5,
      unpricedCards: 1,
      totalReferenceEur: 26,
      totalBuyingEur: 20.8,
      averageBuyingEur: 4.16,
    });
  });

  it('uses the selected buying percentage for every entry', () => {
    const charizard = makeCard('Charizard ex');
    const session = makeSession(
      [
        entry({ card: charizard, variant: pricedVariant, quantity: 3 }, 'entry-1'),
        entry(
          {
            card: charizard,
            variant: pricedVariant,
            condition: 'LP',
            manual: { amountEur: 10, checkedAt: '2026-12-20T10:05:00.000Z' },
            quantity: 2,
          },
          'entry-2'
        ),
      ],
      '75'
    );
    expect(summarizeBulkSession(session)).toMatchObject({
      scannedCards: 5,
      totalReferenceEur: 26,
      totalBuyingEur: 19.5,
      averageBuyingEur: 3.9,
    });
  });

  it('never adds cards without a reference price to money totals', () => {
    const pikachu = makeCard('Pikachu', [unpricedVariant]);
    const summary = summarizeBulkSession(
      makeSession([entry({ card: pikachu, variant: unpricedVariant, quantity: 4 }, 'entry-1')])
    );
    expect(summary).toEqual({
      scannedCards: 4,
      pricedCards: 0,
      unpricedCards: 4,
      totalReferenceEur: 0,
      totalBuyingEur: 0,
      averageBuyingEur: 0,
    });
  });

  it('returns zero money totals when there are no entries or the percentage is invalid', () => {
    expect(summarizeBulkSession(makeSession([]))).toEqual({
      scannedCards: 0,
      pricedCards: 0,
      unpricedCards: 0,
      totalReferenceEur: 0,
      totalBuyingEur: 0,
      averageBuyingEur: 0,
    });
    const charizard = makeCard('Charizard ex');
    const summary = summarizeBulkSession(
      makeSession([entry({ card: charizard, variant: pricedVariant }, 'entry-1')], 'abc')
    );
    expect(summary.totalReferenceEur).toBe(2);
    expect(summary.totalBuyingEur).toBe(0);
    expect(summary.averageBuyingEur).toBe(0);
  });
});

describe('bulk session CSV and helpers', () => {
  it('exports one row per entry with quantities, line totals and missing prices', () => {
    const charizard = makeCard('Charizard ex');
    const pikachu = makeCard('Pikachu', [unpricedVariant]);
    const session = makeSession(
      [
        entry({ card: charizard, variant: pricedVariant, quantity: 3 }, 'entry-1'),
        entry(
          {
            card: charizard,
            variant: pricedVariant,
            condition: 'LP',
            manual: { amountEur: 10, checkedAt: '2026-12-20T10:05:00Z' },
            quantity: 2,
          },
          'entry-2'
        ),
        entry({ card: pikachu, variant: unpricedVariant, quantity: 1 }, 'entry-3'),
      ],
      '80'
    );
    const csv = bulkSessionToCsv(session);
    const rows = csv.split('\r\n');
    expect(rows[0]).toContain('Quantity');
    expect(rows[0]).toContain('Buying total (EUR)');
    expect(rows).toHaveLength(4);
    expect(rows[1]).toContain('Charizard ex,Obsidian Flames,125/197,English,Holo,NM,3,2.00');
    expect(rows[1]).toContain(',1.60,6.00,4.80,12345,https://www.cardmarket.com/en/Pokemon/Products?idProduct=12345');
    expect(rows[2]).toContain('MANUALLY VERIFIED CARDMARKET LISTING');
    expect(rows[2]).toContain(',10.00,');
    expect(rows[2]).toContain(',20.00,16.00,');
    expect(rows[3]).toContain('Pikachu');
    expect(rows[3]).toContain('No reference price');
    expect(rows[3]).toContain('No valid reference price');
  });

  it('quotes CSV cells that contain commas or quotes', () => {
    const odd = makeCard('Mr. Mime, "Special"');
    const session = makeSession([entry({ card: odd, variant: pricedVariant }, 'entry-1')]);
    expect(bulkSessionToCsv(session)).toContain('"Mr. Mime, ""Special"""');
  });

  it('creates a safe CSV filename from the session name', () => {
    expect(bulkSessionCsvFilename('  My Shop / Batch #2  ', new Date('2026-12-20T12:00:00Z'))).toBe(
      'pokescan-bulk-my-shop-batch-2-2026-12-20.csv'
    );
    expect(bulkSessionCsvFilename('***', new Date('2026-12-20T12:00:00Z'))).toBe(
      'pokescan-bulk-session-2026-12-20.csv'
    );
  });

  it('sanitizes quantity values to whole copies of at least one', () => {
    expect(sanitizeQuantity(0)).toBe(1);
    expect(sanitizeQuantity(-2)).toBe(1);
    expect(sanitizeQuantity(2.9)).toBe(2);
    expect(sanitizeQuantity(Number.NaN)).toBe(1);
    expect(sanitizeQuantity(5)).toBe(5);
  });
});

describe('bulk default printing', () => {
  it('uses the photo finish hint, then the first guide-priced printing, then the first printing', () => {
    const unpriced = { ...unpricedVariant, id: 'unpriced' };
    const reverse = { ...pricedVariant, id: 'reverse', finish: 'reverse' as const, finishLabel: 'Reverse Holo', guideLow: 5 };
    const holo = { ...pricedVariant, id: 'holo', guideLow: 2 };

    const card = makeCard('Charizard ex', [unpriced, reverse, holo]);
    expect(pickDefaultVariant(card, 'reverse')?.id).toBe('reverse');
    expect(pickDefaultVariant(card, null)?.id).toBe('reverse');
    expect(pickDefaultVariant(card, 'normal')?.id).toBe('reverse');
    expect(pickDefaultVariant(makeCard('Only unpriced', [unpriced]), 'holo')?.id).toBe('unpriced');
    expect(pickDefaultVariant(makeCard('No printings', []))).toBeNull();
  });
});
