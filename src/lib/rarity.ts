import type { IdentifiedCard } from '@/types';

/**
 * Normalised rarity labels. Rarity describes how rare the printing is; it is
 * kept separate from the finish/variant (normal, holo, reverse holo).
 */
export interface RarityInfo {
  /** Full label, for example "Illustration Rare". */
  label: string;
  /** Short code, for example IR, SIR, UR, HR, SAR. Null when not standard. */
  code: string | null;
  raw: string | null;
}

const RARITY_RULES: Array<{ pattern: RegExp; label: string; code: string | null }> = [
  { pattern: /\bspecial illustration rare\b|\bspecial art rare\b|\bspecial arts?\b/, label: 'Special Illustration Rare', code: 'SIR' },
  { pattern: /\bshiny ultra rare\b/, label: 'Shiny Ultra Rare', code: 'SUR' },
  { pattern: /\bshiny rare\b/, label: 'Shiny Rare', code: 'SHR' },
  { pattern: /\bultra rare\b/, label: 'Ultra Rare', code: 'UR' },
  { pattern: /\bhyper rare\b/, label: 'Hyper Rare', code: 'HR' },
  { pattern: /\bsecret rare\b|\brare secret\b/, label: 'Secret Rare', code: 'SAR' },
  { pattern: /\billustration rare\b|\bart rare\b|\barts?\b/, label: 'Illustration Rare', code: 'IR' },
  { pattern: /\bdouble rare\b/, label: 'Double Rare', code: 'DR' },
  { pattern: /\bace spec\b/, label: 'ACE SPEC Rare', code: 'ACE' },
  { pattern: /\bradiant rare\b/, label: 'Radiant Rare', code: 'RAD' },
  { pattern: /\bamazing rare\b/, label: 'Amazing Rare', code: 'AM' },
  { pattern: /\btrainer gallery\b/, label: 'Trainer Gallery Rare', code: 'TG' },
  { pattern: /\brare holo\b|\bholo rare\b/, label: 'Rare Holo', code: 'RH' },
  { pattern: /\bpromo\b/, label: 'Promo', code: 'PROMO' },
  { pattern: /\buncommon\b/, label: 'Uncommon', code: 'UC' },
  { pattern: /\bcommon\b/, label: 'Common', code: 'C' },
  { pattern: /\brare\b/, label: 'Rare', code: 'R' },
];

function humanizeRaw(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return 'Rarity not listed';
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

export function rarityInfo(raw: string | null | undefined): RarityInfo {
  const value = raw?.trim() ?? '';
  if (!value) return { label: 'Rarity not listed', code: null, raw: raw ?? null };
  const folded = value.toLowerCase();
  for (const rule of RARITY_RULES) {
    if (rule.pattern.test(folded)) return { label: rule.label, code: rule.code, raw: value };
  }
  return { label: humanizeRaw(value), code: null, raw: value };
}

/** Short display form used on result cards, for example "Illustration Rare (IR)". */
export function rarityDisplay(
  card: Pick<IdentifiedCard, 'rarity' | 'rarityLabel' | 'rarityCode'> | null | undefined
): string {
  if (!card) return 'Rarity not listed';
  const label = card.rarityLabel?.trim() || rarityInfo(card.rarity).label;
  if (!label || label === 'Rarity not listed') return 'Rarity not listed';
  const code = card.rarityCode?.trim() || rarityInfo(card.rarity).code;
  return code && !label.includes(`(${code})`) ? `${label} (${code})` : label;
}
