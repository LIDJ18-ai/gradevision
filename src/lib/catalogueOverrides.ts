import type { IdentifiedCard } from '@/types';

/**
 * Verified printed collector-number overrides.
 *
 * A few special reprint subsets keep the original printed collector number
 * while TCGdex stores the card's position inside the subset. The card identity
 * (TCGdex id, set, artwork, product link) is unchanged. Only the displayed and
 * matched collector number is corrected when reliable sources prove it.
 *
 * Never add a guess here. Every entry must name the sources used.
 */
export interface PrintedNumberOverride {
  localId: string;
  /** Printed set total from the original printing, used for matching 4/102 etc. */
  printedTotal: number;
  /** Original expansion printed beside the reprint number. */
  originalSet: string;
  note: string;
  source: string;
  verificationStatus: 'cross-checked' | 'official';
}

const CLASSIC_SOURCE =
  'Bulbapedia Classic Collection (TCG) card list, Pokémon TCG API v2 set me55c, and official card images (checked December 2026).';

function classic(
  pos: string,
  localId: string,
  printedTotal: number,
  originalSet: string
): [string, PrintedNumberOverride] {
  const id = `30th-c-${pos}`;
  return [
    id,
    {
      localId,
      printedTotal,
      originalSet,
      note: `30th Classic Collection reprints keep the original ${originalSet} collector number ${localId}/${printedTotal}. TCGdex stores the subset position ${pos}.`,
      source: CLASSIC_SOURCE,
      verificationStatus: 'cross-checked',
    },
  ];
}

export const PRINTED_NUMBER_OVERRIDES: Record<string, PrintedNumberOverride> = Object.fromEntries([
  classic('001', '4', 102, 'Base Set'), // Charizard
  classic('002', '5', 109, 'EX Ruby & Sapphire'), // Delcatty
  classic('003', '11', 113, 'EX Delta Species'), // Metagross
  classic('004', '11', 101, 'Plasma Blast'), // Genesect EX
  classic('005', '18', 132, 'Gym Heroes'), // Misty
  classic('006', '19', 109, 'EX Team Rocket Returns'), // Dark Tyranitar
  classic('007', '25', 111, 'Neo Genesis'), // Sneasel
  classic('008', '33', 181, 'Team Up'), // Pikachu & Zekrom GX
  classic('009', '41', 122, 'BREAKpoint'), // Greninja BREAK
  classic('010', '43', 146, 'Legends Awakened'), // Uxie
  classic('011', '47', 127, 'Platinum'), // Crobat G
  classic('012', '50', 185, 'Vivid Voltage'), // Raikou
  classic('013', '57', 111, 'Crimson Invasion'), // Buzzwole GX
  classic('014', '58', 102, 'Base Set'), // Pikachu
  classic('015', '69', 132, 'Gym Challenge'), // Erika's Jigglypuff
  classic('016', '85', 124, 'Dragons Exalted'), // Rayquaza EX
  classic('017', '89', 149, 'Sun & Moon'), // Solgaleo GX
  classic('018', '94', 102, 'HS Triumphant'), // Gengar
  classic('019', '99', 102, 'HS Triumphant'), // Darkrai & Cresselia LEGEND (top half)
  classic('020', '100', 102, 'HS Triumphant'), // Darkrai & Cresselia LEGEND (bottom half)
  classic('021', '101', 101, 'Noble Victories'), // N
  classic('022', '106', 106, 'Great Encounters'), // Palkia LV.X
  classic('023', '106', 160, 'Primal Clash'), // M Gardevoir EX
  classic('024', '106', 105, 'Neo Destiny'), // Shining Celebi
  classic('025', '108', 115, 'EX Unseen Forces'), // Scizor ex
  classic('026', '114', 264, 'Fusion Strike'), // Mew VMAX
  classic('027', '123', 172, 'Brilliant Stars'), // Arceus VSTAR
  classic('028', '138', 202, 'Sword & Shield'), // Zacian V
  classic('029', '149', 147, 'Aquapolis'), // Lugia
  classic('030', '203', 193, 'Paldea Evolved'), // Magikarp
]);

export function printedNumberOverride(id: string): PrintedNumberOverride | null {
  return PRINTED_NUMBER_OVERRIDES[id] ?? null;
}

/** Printed collector number for a TCGdex brief, including verified overrides. */
export function printedLocalIdForBrief(brief: { id: string; localId?: string | null }): string {
  const override = printedNumberOverride(brief.id);
  if (override) return override.localId;
  return String(brief.localId ?? '');
}

/**
 * Apply a verified printed-number override to a built card. The catalogue id,
 * set id, set name and language stay unchanged. The printed number and printed
 * total (for example 4/102) are used for display and matching. The original set
 * and alternate numbering stay in the explanatory note.
 */
export function applyPrintedNumberOverride(card: IdentifiedCard): IdentifiedCard {
  const override = printedNumberOverride(card.id);
  if (!override) return card;
  return {
    ...card,
    catalogueLocalId: card.catalogueLocalId ?? card.localId,
    localId: override.localId,
    setOfficial: override.printedTotal,
    setTotal: override.printedTotal,
    collectorNumberNote: override.note,
    matchReasons: [...card.matchReasons, `Printed number override: ${override.note}`],
  };
}
