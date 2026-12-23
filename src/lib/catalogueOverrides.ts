import type { IdentifiedCard } from '@/types';

/**
 * Verified printed collector-number overrides.
 *
 * A few special reprint subsets keep the original printed collector number
 * while TCGdex stores the card's position inside the subset. The card identity
 * (TCGdex id, set, artwork, product link) is unchanged. Only the displayed and
 * matched collector number is corrected when an official source proves it.
 *
 * Never add a guess here. Every entry must name the official source used.
 */
export interface PrintedNumberOverride {
  localId: string;
  setOfficial?: number | null;
  setTotal?: number | null;
  note: string;
  source: string;
}

export const PRINTED_NUMBER_OVERRIDES: Record<string, PrintedNumberOverride> = {
  '30th-c-001': {
    localId: '4',
    setOfficial: 30,
    setTotal: 30,
    note:
      '30th Classic Collection reprints keep the original Base Set collector number 4/30. TCGdex stores the subset position 001.',
    source: 'https://www.pokemon.com/us/pokemon-tcg/pokemon-cards/series/30th-c/1',
  },
};

export function printedNumberOverride(id: string): PrintedNumberOverride | null {
  return PRINTED_NUMBER_OVERRIDES[id] ?? null;
}

/** Printed collector number for a TCGdex brief, including verified overrides. */
export function printedLocalIdForBrief(brief: { id: string; localId?: string | null }): string {
  const override = printedNumberOverride(brief.id);
  if (override) return override.localId;
  return String(brief.localId ?? '');
}

/** Apply a verified printed-number override to a built card. Identity stays unchanged. */
export function applyPrintedNumberOverride(card: IdentifiedCard): IdentifiedCard {
  const override = printedNumberOverride(card.id);
  if (!override) return card;
  return {
    ...card,
    catalogueLocalId: card.catalogueLocalId ?? card.localId,
    localId: override.localId,
    setOfficial: override.setOfficial !== undefined ? override.setOfficial : card.setOfficial,
    setTotal: override.setTotal !== undefined ? override.setTotal : card.setTotal,
    collectorNumberNote: override.note,
    matchReasons: [...card.matchReasons, `Printed number override: ${override.note}`],
  };
}
