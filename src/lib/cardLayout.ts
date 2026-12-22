/**
 * Era-aware card layout profiles.
 *
 * Pokémon cards from different generations print the collector number, set
 * code and expansion symbol in different places:
 *   - classic, Diamond & Pearl, Platinum, HeartGold & SoulSilver, Black & White
 *     and XY cards: collector number bottom-right, symbol to the right of it.
 *   - Sun & Moon, Sword & Shield, Scarlet & Violet and Mega Evolution cards:
 *     expansion symbol at the far bottom-left, then the set code / regulation
 *     mark, then the collector number.
 *
 * The scanner detects the number position from the OCR line box first. These
 * profiles then choose the matching title, number and symbol regions.
 */

export type CardGeneration =
  | 'classic'
  | 'diamond-pearl'
  | 'platinum'
  | 'heartgold-soulsilver'
  | 'black-white'
  | 'xy'
  | 'sun-moon'
  | 'sword-shield'
  | 'scarlet-violet'
  | 'mega-evolution'
  | 'unknown';

export type NumberSide = 'left' | 'right';

export interface NormalizedBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface CardLayoutProfile {
  generation: CardGeneration;
  label: string;
  numberSide: NumberSide;
  /** Title band of the upright card. */
  titleRegion: NormalizedBox;
  /** Collector-number band on the detected side. */
  numberRegion: NormalizedBox;
  /** Expansion-symbol search window. */
  symbolRegion: NormalizedBox;
  /** True for modern cards that also print a set code or regulation mark. */
  printedSetCode: boolean;
}

const TITLE_REGION: NormalizedBox = { x0: 0.02, y0: 0.015, x1: 0.98, y1: 0.235 };

const RIGHT_LAYOUT = {
  numberRegion: { x0: 0.5, y0: 0.84, x1: 1, y1: 1 },
  // Symbol sits just to the right of the collector number.
  symbolRegion: { x0: 0.86, y0: 0.9, x1: 0.995, y1: 1 },
} satisfies Pick<CardLayoutProfile, 'numberRegion' | 'symbolRegion'>;

const LEFT_LAYOUT = {
  numberRegion: { x0: 0, y0: 0.84, x1: 0.5, y1: 1 },
  // Symbol sits at the far bottom-left, before the set code and number.
  symbolRegion: { x0: 0.015, y0: 0.9, x1: 0.16, y1: 1 },
} satisfies Pick<CardLayoutProfile, 'numberRegion' | 'symbolRegion'>;

const GENERATION_LABELS: Record<CardGeneration, string> = {
  classic: 'Classic / older card',
  'diamond-pearl': 'Diamond & Pearl',
  platinum: 'Platinum',
  'heartgold-soulsilver': 'HeartGold & SoulSilver',
  'black-white': 'Black & White',
  xy: 'XY',
  'sun-moon': 'Sun & Moon',
  'sword-shield': 'Sword & Shield',
  'scarlet-violet': 'Scarlet & Violet',
  'mega-evolution': 'Mega Evolution',
  unknown: 'Unknown layout',
};

/** Generations that print the collector number on the bottom-right. */
const RIGHT_SIDE_GENERATIONS = new Set<CardGeneration>([
  'classic',
  'diamond-pearl',
  'platinum',
  'heartgold-soulsilver',
  'black-white',
  'xy',
]);

/** Generations that print the collector number and symbol on the bottom-left. */
const LEFT_SIDE_GENERATIONS = new Set<CardGeneration>([
  'sun-moon',
  'sword-shield',
  'scarlet-violet',
  'mega-evolution',
]);

export function numberSideForGeneration(generation: CardGeneration): NumberSide {
  if (LEFT_SIDE_GENERATIONS.has(generation)) return 'left';
  if (RIGHT_SIDE_GENERATIONS.has(generation)) return 'right';
  return 'right';
}

/**
 * Map the TCGdex series name to a generation. The series name is printed on
 * the card era itself and is not changed by language.
 */
export function generationFromSerie(serie: string | null | undefined): CardGeneration {
  const value = (serie ?? '').trim().toLowerCase();
  if (!value) return 'unknown';
  if (/mega evolution/.test(value)) return 'mega-evolution';
  if (/scarlet\s*&\s*violet/.test(value)) return 'scarlet-violet';
  if (/sword\s*&\s*shield/.test(value)) return 'sword-shield';
  if (/sun\s*&\s*moon/.test(value)) return 'sun-moon';
  if (/\bxy\b/.test(value)) return 'xy';
  if (/black\s*&\s*white/.test(value)) return 'black-white';
  if (/heartgold|soulsilver/.test(value)) return 'heartgold-soulsilver';
  if (/platinum/.test(value)) return 'platinum';
  if (/diamond\s*&\s*pearl/.test(value)) return 'diamond-pearl';
  if (/base|neo|gym|e-card|ecard|\bex\b|legend|classic|promo/.test(value)) return 'classic';
  return 'unknown';
}

/** Fallback classification from the TCGdex set id when the series name is not loaded. */
export function generationFromSetId(setId: string | null | undefined): CardGeneration {
  const id = (setId ?? '').trim().toLowerCase();
  if (!id) return 'unknown';
  if (/^me\d|^mee|^mep|^B[12]/.test(id)) return 'mega-evolution';
  if (/^sv/.test(id)) return 'scarlet-violet';
  if (/^swsh|^pgo|^cel|^cg/.test(id)) return 'sword-shield';
  if (/^sm|^det|^A[1-4]/.test(id)) return 'sun-moon';
  if (/^xy|^g1/.test(id)) return 'xy';
  if (/^bw|^dv|^mc/.test(id)) return 'black-white';
  if (/^hgss/.test(id)) return 'heartgold-soulsilver';
  if (/^pl/.test(id)) return 'platinum';
  if (/^dp|^dpp/.test(id)) return 'diamond-pearl';
  if (/^base|^neo|^gym|^ecard|^ex|^lc|^si|^pop|^np/.test(id)) return 'classic';
  return 'unknown';
}

export function profileForGeneration(generation: CardGeneration): CardLayoutProfile {
  const side = numberSideForGeneration(generation);
  const regions = side === 'left' ? LEFT_LAYOUT : RIGHT_LAYOUT;
  const printedSetCode =
    generation === 'sun-moon' ||
    generation === 'sword-shield' ||
    generation === 'scarlet-violet' ||
    generation === 'mega-evolution';
  return {
    generation,
    label: GENERATION_LABELS[generation],
    numberSide: side,
    titleRegion: { ...TITLE_REGION },
    numberRegion: { ...regions.numberRegion },
    symbolRegion: { ...regions.symbolRegion },
    printedSetCode,
  };
}

/** Layout profile from the observed collector-number side. */
export function profileForNumberSide(side: NumberSide | null | undefined): CardLayoutProfile {
  if (side === 'left') return profileForGeneration('sun-moon');
  if (side === 'right') return profileForGeneration('classic');
  return { ...profileForGeneration('unknown'), label: GENERATION_LABELS.unknown };
}

/**
 * Determine the symbol search box from the actual number line box when it is
 * known. This handles margins and slightly shifted crops better than a fixed
 * corner box.
 */
export function symbolSearchRegion(
  side: NumberSide | null | undefined,
  numberBox: NormalizedBox | null | undefined
): NormalizedBox {
  const clampBox = (box: NormalizedBox): NormalizedBox => ({
    x0: Math.max(0, Math.min(0.995, box.x0)),
    y0: Math.max(0, Math.min(0.995, box.y0)),
    x1: Math.max(0.005, Math.min(1, box.x1)),
    y1: Math.max(0.005, Math.min(1, box.y1)),
  });
  if (!numberBox) {
    return side === 'left' ? { ...LEFT_LAYOUT.symbolRegion } : { ...RIGHT_LAYOUT.symbolRegion };
  }
  const height = Math.max(0.03, numberBox.y1 - numberBox.y0);
  const padY = Math.max(0.012, height * 0.45);
  const y0 = numberBox.y0 - padY;
  const y1 = numberBox.y1 + padY;
  if (side === 'left') {
    // Left of the number (includes the regulation mark and set-code box on
    // modern cards; the symbol is the leftmost mark).
    const x1 = Math.min(0.2, Math.max(0.075, numberBox.x0 - 0.005));
    return clampBox({ x0: 0.012, y0, x1, y1 });
  }
  const x0 = Math.min(0.94, numberBox.x1 + 0.004);
  return clampBox({ x0, y0, x1: Math.min(0.995, x0 + 0.12), y1 });
}
