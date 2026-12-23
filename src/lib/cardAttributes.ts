import type { Finish, IdentifiedCard, VariantOption } from '@/types';

/**
 * Finish and rarity are separate card properties.
 * - Finish describes the physical printing (Non-Holo, Holo, Reverse Holo, ...).
 * - Rarity describes the catalogue rarity symbol (C, U, R, RR, AR, SR, UR, ...).
 * Changing one never changes the other.
 */
export const NOT_SELECTED_FINISH = '';
export const NOT_SELECTED_RARITY = 'Not selected';

export interface FinishChoice {
  value: string;
  label: string;
  finish: Finish | null;
  /** True when this choice points at a real catalogue printing with its own price link. */
  exact: boolean;
}

export interface RarityChoice {
  code: string;
  label: string;
  aliases: string[];
}

export const RARITY_CHOICES: RarityChoice[] = [
  { code: 'C', label: 'C · Common', aliases: ['c', 'common'] },
  { code: 'U', label: 'U · Uncommon', aliases: ['u', 'uncommon'] },
  { code: 'R', label: 'R · Rare', aliases: ['r', 'rare'] },
  { code: 'RR', label: 'RR · Double Rare', aliases: ['rr', 'double rare', 'two rare'] },
  { code: 'AR', label: 'AR · Art Rare', aliases: ['ar', 'art rare', 'illustration rare', 'ir'] },
  { code: 'SR', label: 'SR · Super Rare', aliases: ['sr', 'super rare'] },
  { code: 'UR', label: 'UR · Ultra Rare', aliases: ['ur', 'ultra rare'] },
  { code: 'ACE', label: 'ACE SPEC', aliases: ['ace', 'ace spec', 'ace spec rare'] },
  {
    code: 'SAR',
    label: 'SAR · Special Illustration Rare',
    aliases: ['sar', 'sir', 'special illustration rare', 'special art rare'],
  },
  { code: 'HR', label: 'HR · Hyper Rare', aliases: ['hr', 'hyper rare', 'secret rare', 'gold rare'] },
  { code: 'PROMO', label: 'Promo', aliases: ['promo', 'promotional'] },
];

/** Display a finish label with the clearer name for Normal. */
export function finishDisplayLabel(label: string | null | undefined): string {
  const value = (label ?? '').trim();
  if (!value) return 'Not selected';
  if (/^(normal|standard|non[-\s]?holo)$/i.test(value)) return 'Non-Holo / Normal';
  return value;
}

export function finishChoiceLabelForVariant(variant: VariantOption): string {
  const base = finishDisplayLabel(variant.finishLabel);
  if (!variant.detail || variant.detail === 'Standard') return base;
  return `${base} · ${variant.detail}`;
}

/** Standard finish choices that do not need a matching catalogue product link. */
export const STANDARD_FINISH_CHOICES: FinishChoice[] = [
  { value: 'std:normal', label: 'Non-Holo / Normal', finish: 'normal', exact: false },
  { value: 'std:holo', label: 'Holo', finish: 'holo', exact: false },
  { value: 'std:reverse', label: 'Reverse Holo', finish: 'reverse', exact: false },
  { value: 'std:cosmos', label: 'Cosmos Holo', finish: 'other', exact: false },
  { value: 'std:cracked-ice', label: 'Cracked Ice Holo', finish: 'other', exact: false },
  { value: 'std:special', label: 'Other special finish', finish: 'other', exact: false },
];

function normalizedLabel(label: string): string {
  return label.toLowerCase().replace(/\s+/g, ' ').trim();
}

/** All finish choices for one card: exact catalogue printings plus standard choices. */
export function finishOptionsForCard(card: IdentifiedCard): FinishChoice[] {
  const options: FinishChoice[] = [{ value: NOT_SELECTED_FINISH, label: 'Not selected', finish: null, exact: false }];
  const seen = new Set<string>(['not selected']);
  for (const variant of card.variants ?? []) {
    const label = finishChoiceLabelForVariant(variant);
    const key = normalizedLabel(label);
    if (seen.has(key)) continue;
    seen.add(key);
    options.push({ value: variant.id, label, finish: variant.finish, exact: true });
  }
  for (const choice of STANDARD_FINISH_CHOICES) {
    const key = normalizedLabel(choice.label);
    if (seen.has(key)) continue;
    // A catalogue printing explicitly called "Normal" already covers Non-Holo / Normal.
    if (choice.finish === 'normal' && options.some((option) => option.finish === 'normal')) continue;
    if (choice.finish === 'holo' && options.some((option) => option.finish === 'holo' && normalizedLabel(option.label) === 'holo')) continue;
    if (choice.finish === 'reverse' && options.some((option) => option.finish === 'reverse')) continue;
    seen.add(key);
    options.push(choice);
  }
  return options;
}

/** Resolve a selected finish value against a card. Never guesses an exact printing. */
export function finishChoiceForCard(
  card: IdentifiedCard,
  value: string,
  fallbackLabel?: string | null
): FinishChoice {
  if (!value) return { value: NOT_SELECTED_FINISH, label: 'Not selected', finish: null, exact: false };
  const exact = (card.variants ?? []).find((variant) => variant.id === value);
  if (exact) {
    return { value: exact.id, label: finishChoiceLabelForVariant(exact), finish: exact.finish, exact: true };
  }
  const standard = STANDARD_FINISH_CHOICES.find((choice) => choice.value === value);
  if (standard) return standard;
  return {
    value,
    label: finishDisplayLabel(fallbackLabel),
    finish: finishCategory(fallbackLabel ?? ''),
    exact: false,
  };
}

/** Exact catalogue variant for a finish value, or null when it is not linked. */
export function variantForFinishChoice(card: IdentifiedCard, value: string): VariantOption | null {
  if (!value) return null;
  return (card.variants ?? []).find((variant) => variant.id === value) ?? null;
}

/** Broad finish group used when a corrected card must keep the same kind of finish. */
export function finishCategory(labelOrFinish: string | null | undefined): Finish {
  const value = (labelOrFinish ?? '').toLowerCase();
  if (!value) return 'other';
  if (value === 'normal' || value === 'holo' || value === 'reverse' || value === 'other') return value as Finish;
  if (/reverse/.test(value)) return 'reverse';
  if (/cosmos|cracked|special|other|promo|stamp|edition/.test(value)) return 'other';
  if (/holo|foil/.test(value)) return 'holo';
  if (/normal|non[-\s]?holo|standard/.test(value)) return 'normal';
  return 'other';
}

/** Keep the old finish on a corrected card when the new card has the same kind of finish. */
export function matchingVariantForCorrection(
  oldVariantId: string,
  oldVariantLabel: string | null | undefined,
  candidate: IdentifiedCard
): { variantId: string; label: string } {
  const variants = candidate.variants ?? [];
  if (!oldVariantId) {
    return { variantId: NOT_SELECTED_FINISH, label: 'Not selected' };
  }
  const exact = variants.find((variant) => variant.id === oldVariantId);
  if (exact) return { variantId: exact.id, label: finishChoiceLabelForVariant(exact) };
  const oldLabel = finishDisplayLabel(oldVariantLabel);
  if (/^not selected$/i.test(oldLabel)) {
    return { variantId: NOT_SELECTED_FINISH, label: 'Not selected' };
  }
  const byLabel = variants.find((variant) => normalizedLabel(finishChoiceLabelForVariant(variant)) === normalizedLabel(oldLabel));
  if (byLabel) return { variantId: byLabel.id, label: finishChoiceLabelForVariant(byLabel) };
  const oldCategory = finishCategory(oldVariantLabel ?? '');
  const oldStandard = STANDARD_FINISH_CHOICES.find((choice) => normalizedLabel(choice.label) === normalizedLabel(oldLabel));
  const byCategory = variants.find((variant) => {
    if (variant.finish !== oldCategory) return false;
    if (oldCategory === 'other' && oldStandard) {
      const label = finishChoiceLabelForVariant(variant).toLowerCase();
      if (oldStandard.value === 'std:cosmos') return /cosmos/.test(label);
      if (oldStandard.value === 'std:cracked-ice') return /cracked/.test(label);
    }
    return true;
  });
  if (byCategory) return { variantId: byCategory.id, label: finishChoiceLabelForVariant(byCategory) };
  if (oldStandard) {
    return { variantId: oldStandard.value, label: oldStandard.label };
  }
  // The new identity does not support this finish. Use its default printing.
  const fallback = variants[0];
  if (fallback) return { variantId: fallback.id, label: finishChoiceLabelForVariant(fallback) };
  return { variantId: NOT_SELECTED_FINISH, label: 'Not selected' };
}

/** Normalise a stored rarity label. */
export function normalizeRarityLabel(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed === NOT_SELECTED_RARITY) return null;
  return trimmed;
}

function findRarityChoice(raw: string | null | undefined, code: string | null | undefined): RarityChoice | null {
  const foldedCode = (code ?? '').toLowerCase().trim();
  if (foldedCode) {
    const byCode = RARITY_CHOICES.find((choice) => choice.code.toLowerCase() === foldedCode || choice.aliases.includes(foldedCode));
    if (byCode) return byCode;
  }
  const folded = (raw ?? '').toLowerCase().trim();
  if (!folded) return null;
  return RARITY_CHOICES.find((choice) => choice.aliases.includes(folded) || choice.label.toLowerCase() === folded) ?? null;
}

/** Rarity label from the catalogue record. Rarity is never inferred from finish. */
export function defaultRarityLabel(card: IdentifiedCard): string | null {
  const raw = card.rarityLabel ?? card.rarity ?? null;
  const choice = findRarityChoice(raw, card.rarityCode);
  if (choice) return choice.label;
  if (raw && raw.trim()) return raw.trim();
  if (card.rarityCode && card.rarityCode.trim()) return card.rarityCode.trim();
  return null;
}

/** Rarity choices for editing. Includes the card's own catalogue rarity when it is unusual. */
export function rarityOptionsForCard(card: IdentifiedCard): string[] {
  const options: string[] = [NOT_SELECTED_RARITY, ...RARITY_CHOICES.map((choice) => choice.label)];
  const catalogue = defaultRarityLabel(card);
  const raw = (card.rarityLabel ?? card.rarity ?? '').trim();
  const extras: string[] = [];
  if (raw && raw.toLowerCase() !== 'common' && raw.toLowerCase() !== 'uncommon' && raw.toLowerCase() !== 'rare') {
    const rawOption = /^other/i.test(raw) ? raw : `Other · ${raw}`;
    if (!options.includes(rawOption) && rawOption !== catalogue) extras.push(rawOption);
  }
  if (catalogue && !options.includes(catalogue)) {
    extras.push(/^other/i.test(catalogue) ? catalogue : `Other · ${catalogue}`);
  }
  for (const extra of extras.reverse()) options.splice(1, 0, extra);
  return options;
}

export function rarityLabelForChoice(value: string | null | undefined): string | null {
  const normalized = normalizeRarityLabel(value);
  if (!normalized || normalized === NOT_SELECTED_RARITY) return null;
  const choice = RARITY_CHOICES.find((item) => item.label === normalized || item.code === normalized);
  return choice ? choice.label : normalized;
}
