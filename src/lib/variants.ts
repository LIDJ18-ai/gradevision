import type { Finish, IdentifiedCard, LanguageCode, TcgdexLanguage, VariantOption } from '@/types';
import { foldText } from '@/lib/ocrParse';
import { rarityInfo } from '@/lib/rarity';
import type { TcgCardDetail, TcgPrice, TcgVariant } from '@/lib/tcgdex';
import { applyPrintedNumberOverride } from '@/lib/catalogueOverrides';

const FINISH_LABEL: Record<Finish, string> = {
  normal: 'Normal',
  holo: 'Holo',
  reverse: 'Reverse Holo',
  other: 'Special',
};

const FINISH_ORDER: Record<Finish, number> = { normal: 0, holo: 1, reverse: 2, other: 3 };

function positivePrice(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

/** Map a localised variant type (English, German, Spanish, ...) to our finish group. */
export function finishFromRaw(raw: string | null | undefined): Finish {
  const value = foldText(raw ?? '');
  if (!value) return 'other';
  if (/(reverse|revers|invers|ruckseite|dos|verso)/.test(value)) return 'reverse';
  if (/(holo|foil|brillant|brilhant|scintill|glitzer|glitter)/.test(value)) return 'holo';
  if (/(normal|normale|basico|basis|base|comum|comun|comune|standard|gewohnlich|ordinari)/.test(value)) {
    return 'normal';
  }
  return 'other';
}

const STAMP_LABELS: Record<string, string> = {
  '1st-edition': '1st Edition',
  '1st_edition': '1st Edition',
  '1. auflage': '1st Edition',
  '1re edition': '1st Edition',
  '1ère édition': '1st Edition',
  '1a edicion': '1st Edition',
  '1ª edición': '1st Edition',
  '1a edizione': '1st Edition',
  '1ª edição': '1st Edition',
  'shadowless': 'Shadowless',
  'shadowless-red-cheek': 'Shadowless · Red Cheeks',
  'unlimited': 'Unlimited',
  'player-rewards-program': 'Player Rewards Program',
  'prerelease': 'Prerelease',
  'prerelease-staff': 'Prerelease Staff',
  'staff': 'Staff',
  'jumbo': 'Jumbo',
  '1999-2000-copyright': '1999–2000 Copyright',
  'world-championship': 'World Championship',
  'world-championships': 'World Championships',
  'deck-exclusive': 'Deck Exclusive',
  'cosmos-holo': 'Cosmos Holo',
  'league-promo': 'League Promo',
  'prize-pack': 'Prize Pack',
  'promo': 'Promo',
  'reverse-holo': 'Reverse Holo',
};

function humanize(value: string): string {
  const key = foldText(value);
  if (STAMP_LABELS[key]) return STAMP_LABELS[key];
  if (STAMP_LABELS[value]) return STAMP_LABELS[value];
  return value
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (letter) => letter.toUpperCase())
    .trim();
}

function translateSubtype(raw: string): string {
  const value = foldText(raw);
  if (!value) return '';
  if (['standard', 'estandar', 'padrao', 'standard-size', 'normal'].includes(value)) return '';
  if (['unlimited', 'unbegrenzt', 'illimite', 'ilimitado', 'illimitato'].includes(value)) return 'Unlimited';
  if (['shadowless', 'schattenlos', 'sans ombre', 'sin sombra', 'senza ombra', 'sem sombra'].includes(value)) {
    return 'Shadowless';
  }
  if (['jumbo', 'oversized', 'overgroot', 'jumbo-size'].includes(value)) return 'Jumbo';
  if (/(1st|1\.|1re|1a|1ª|first|erste|erste|premiere|premier)/.test(value)) return '1st Edition';
  return humanize(raw);
}

function translateSize(raw: string | null | undefined): string {
  const value = foldText(raw ?? '');
  if (!value || ['standard', 'estandar', 'padrao', 'normal'].includes(value)) return '';
  return humanize(raw ?? '');
}

/**
 * Which Cardmarket guide field applies to each finish.
 * - normal and holo printings use "low"
 * - reverse holo uses "low-holo"
 * Missing, null and zero values stay missing. They never become €0.
 */
export function pickGuideLow(
  price: TcgPrice | null | undefined,
  finish: Finish
): { guideLow: number | null; priceField: 'low' | 'low-holo'; updated: string | null } {
  const field: 'low' | 'low-holo' = finish === 'reverse' ? 'low-holo' : 'low';
  if (!price) return { guideLow: null, priceField: field, updated: null };
  if (finish === 'reverse') {
    return { guideLow: positivePrice(price['low-holo']), priceField: 'low-holo', updated: price.updated ?? null };
  }
  if (finish === 'other') {
    const low = positivePrice(price.low);
    if (low != null) return { guideLow: low, priceField: 'low', updated: price.updated ?? null };
    return { guideLow: positivePrice(price['low-holo']), priceField: 'low-holo', updated: price.updated ?? null };
  }
  return { guideLow: positivePrice(price.low), priceField: 'low', updated: price.updated ?? null };
}

function makeVariant(
  index: number,
  finish: Finish,
  finishLabel: string,
  detailParts: string[],
  productId: number | undefined,
  price: TcgPrice | null | undefined,
  priceAvailable: boolean,
  finishMatch: 'verified' | 'unverified'
): VariantOption {
  const picked = priceAvailable ? pickGuideLow(price, finish) : { guideLow: null, priceField: 'low' as const, updated: null };
  const detail = detailParts.filter(Boolean).join(' · ');
  return {
    id: `v${index}-${finish}-${productId ?? 'none'}-${picked.priceField}`,
    finish,
    finishLabel,
    detail,
    cardmarketProductId: productId,
    guideLow: picked.guideLow,
    guideUpdated: picked.guideLow != null ? picked.updated : null,
    priceField: priceAvailable ? picked.priceField : undefined,
    finishMatch,
  };
}

function variantFromDetailed(
  raw: TcgVariant,
  index: number,
  topPrice: TcgPrice | null | undefined,
  topProductId: number | undefined,
  onlyDetailedVariant: boolean
): VariantOption {
  const finish = finishFromRaw(raw.type);
  const finishLabel = finish === 'other' && raw.type ? humanize(raw.type) : FINISH_LABEL[finish];

  const ownedPrice = raw.pricing?.cardmarket ?? null;
  const ownedProduct = raw.thirdParty?.cardmarket ?? ownedPrice?.idProduct ?? undefined;

  // Use the top-level price only when TCGdex generated the variant, or when the
  // variant explicitly points at the same Cardmarket product. A real printing
  // with no product link (for example "1999–2000 Copyright") must stay unpriced
  // instead of borrowing the price of a different printing.
  const generated = raw.variantId === 'generated';
  const sameProduct = ownedProduct != null && topProductId != null && ownedProduct === topProductId;
  // A card with one detailed printing can safely use the card-level TCGdex product
  // link when that printing has no separate link. Cards with several printings stay strict.
  const canUseTop = Boolean(topPrice) && (generated || sameProduct || (onlyDetailedVariant && ownedProduct == null));
  const price = ownedPrice ?? (canUseTop ? topPrice : null);
  const productId = ownedProduct ?? (canUseTop ? topProductId : undefined);

  const detailParts: string[] = [];
  const subtype = raw.subtype ? translateSubtype(raw.subtype) : '';
  if (subtype) detailParts.push(subtype);
  for (const stamp of raw.stamp ?? []) detailParts.push(humanize(stamp));
  const size = translateSize(raw.size);
  if (size) detailParts.push(size);
  if (finish === 'other' && raw.type) detailParts.push(humanize(raw.type));

  // Only an explicit TCGdex printing with its own product link is confident enough
  // to use a separate holo price column. Generated variants are not.
  const finishMatch: 'verified' | 'unverified' =
    finish !== 'other' && productId != null && !generated ? 'verified' : 'unverified';

  return makeVariant(index, finish, finishLabel, detailParts, productId, price, Boolean(price), finishMatch);
}

function variantsFromSummary(
  detail: TcgCardDetail,
  topPrice: TcgPrice | null | undefined,
  topProductId: number | undefined
): VariantOption[] {
  const summary = detail.variants;
  if (!summary) return [];
  const out: VariantOption[] = [];
  const priceReady = Boolean(topPrice);
  if (summary.normal) {
    out.push(
      makeVariant(
        out.length,
        'normal',
        'Normal',
        ['Standard'],
        topProductId,
        topPrice,
        priceReady,
        topProductId != null ? 'verified' : 'unverified'
      )
    );
  }
  if (summary.holo) {
    out.push(makeVariant(out.length, 'holo', 'Holo', ['Standard'], topProductId, topPrice, priceReady, 'unverified'));
  }
  if (summary.reverse) {
    out.push(
      makeVariant(out.length, 'reverse', 'Reverse Holo', ['Standard'], topProductId, topPrice, priceReady, 'unverified')
    );
  }
  if (summary.firstEdition && !summary.normal && !summary.holo && !summary.reverse) {
    out.push(
      makeVariant(out.length, 'other', '1st Edition', ['Standard'], topProductId, topPrice, priceReady, 'unverified')
    );
  }
  return out;
}

/** Build finish/variant choices for one card. Every choice carries its own price-guide match. */
export function buildVariantOptions(detail: TcgCardDetail): VariantOption[] {
  const topPrice = detail.pricing?.cardmarket ?? null;
  const topProductId = topPrice?.idProduct ?? detail.thirdParty?.cardmarket ?? undefined;
  const detailed = detail.variants_detailed ?? [];

  let options: VariantOption[] = detailed.map((raw, index) =>
    variantFromDetailed(raw, index, topPrice, topProductId, detailed.length === 1)
  );
  if (options.length === 0) options = variantsFromSummary(detail, topPrice, topProductId);

  // When Holo and Reverse Holo share one Cardmarket product, the holo price fields
  // cannot be assigned to the Holo printing with confidence. Keep that clear.
  const reverseProducts = new Set(
    options
      .filter((option) => option.finish === 'reverse' && option.cardmarketProductId != null)
      .map((option) => option.cardmarketProductId as number)
  );
  options = options.map((option) =>
    option.finish === 'holo' &&
    option.finishMatch === 'verified' &&
    option.cardmarketProductId != null &&
    reverseProducts.has(option.cardmarketProductId)
      ? { ...option, finishMatch: 'unverified' as const }
      : option
  );

  const seen = new Set<string>();
  const deduped: VariantOption[] = [];
  for (const option of options) {
    const signature = `${option.finish}|${option.detail}|${option.cardmarketProductId ?? 'none'}|${option.guideLow ?? 'none'}|${option.priceField ?? ''}|${option.finishMatch ?? ''}`;
    if (seen.has(signature)) continue;
    seen.add(signature);
    deduped.push(option);
  }

  // Identical finish labels with different products need a visible product reference.
  const labelCounts = new Map<string, number>();
  for (const option of deduped) {
    const key = `${option.finishLabel}|${option.detail}`;
    labelCounts.set(key, (labelCounts.get(key) ?? 0) + 1);
  }
  const labelled = deduped.map((option) => {
    const key = `${option.finishLabel}|${option.detail}`;
    if ((labelCounts.get(key) ?? 0) <= 1) return option;
    const parts: string[] = [];
    if (option.detail && option.detail !== 'Standard') parts.push(option.detail);
    parts.push(
      option.cardmarketProductId
        ? `Cardmarket product #${option.cardmarketProductId}`
        : 'Cardmarket product not linked'
    );
    return { ...option, detail: parts.join(' · ') };
  });

  if (labelled.length === 0) {
    return [
      {
        id: 'standard',
        finish: 'other',
        finishLabel: 'Standard',
        detail: '',
        guideLow: null,
        guideUpdated: null,
        finishMatch: 'unverified',
      },
    ];
  }

  return labelled
    .map((option, index) => ({ option, index }))
    .sort((a, b) => FINISH_ORDER[a.option.finish] - FINISH_ORDER[b.option.finish] || a.index - b.index)
    .map(({ option }) => option);
}

export function variantLabel(option: VariantOption): string {
  if (!option.detail || option.detail === 'Standard') return option.finishLabel;
  return `${option.finishLabel} · ${option.detail}`;
}

export interface BuildCardOptions {
  language: LanguageCode;
  tcgdexLanguage: TcgdexLanguage;
  /** Used when TCGdex has no image for this localised card. */
  fallbackImageBase?: string | null;
}

/** Convert a raw TCGdex detail into the app's card model. */
export function buildIdentifiedCard(detail: TcgCardDetail, options: BuildCardOptions): IdentifiedCard {
  const rawSetOfficial = detail.set?.cardCount?.official ?? null;
  const rawSetTotal = detail.set?.cardCount?.total ?? null;
  // TCGdex stores official: 0 for P-A and MEP promos even though total is known.
  // Keep the denominator usable (100 / 119) and do not present 0 as a count.
  const setOfficial = rawSetOfficial != null && rawSetOfficial > 0 ? rawSetOfficial : null;
  const setTotal = rawSetTotal != null && rawSetTotal > 0 ? rawSetTotal : null;
  const rarity = rarityInfo(detail.rarity);
  return applyPrintedNumberOverride({
    key: `${options.language}:${detail.id}`,
    id: detail.id,
    name: detail.name,
    localId: String(detail.localId),
    language: options.language,
    tcgdexLanguage: options.tcgdexLanguage,
    imageBase: detail.image ?? options.fallbackImageBase ?? null,
    setName: detail.set?.name ?? 'Unknown set',
    setId: detail.set?.id ?? '',
    setOfficial,
    setTotal,
    rarity: detail.rarity ?? null,
    rarityLabel: detail.rarity ? rarity.label : null,
    rarityCode: rarity.code,
    category: detail.category ?? null,
    variants: buildVariantOptions(detail),
    matchScore: 0,
    matchReasons: [],
    confidence: 'low',
  });
}
