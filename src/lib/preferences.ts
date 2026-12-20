import type { ConditionCode, IdentifiedCard, LanguageCode, ScanPreferences } from '@/types';
import { CONDITIONS, LANGUAGE_BY_CODE } from '@/data/languages';
import { parsePercentageInput } from '@/lib/calculator';

export const PREFERENCES_KEY = 'pokescan:preferences:v1';
export const LANGUAGE_PREFERENCE_KEY = 'pokescan:scan-language:v1';
export const DEFAULT_PREFERENCES: ScanPreferences = { condition: null, percentageInput: '80' };
export const DEFAULT_SCAN_LANGUAGE: LanguageCode = 'en';

/** The card language chosen for scanning. English is the default. */
export function loadLanguagePreference(): LanguageCode {
  try {
    const raw = window.localStorage.getItem(LANGUAGE_PREFERENCE_KEY);
    if (raw && typeof raw === 'string' && raw in LANGUAGE_BY_CODE) return raw as LanguageCode;
  } catch {
    // Private browsing: fall back to English for this session.
  }
  return DEFAULT_SCAN_LANGUAGE;
}

export function saveLanguagePreference(language: LanguageCode): void {
  if (!(language in LANGUAGE_BY_CODE)) return;
  try {
    window.localStorage.setItem(LANGUAGE_PREFERENCE_KEY, language);
  } catch {
    // Private browsing or full storage: the selection still works for this session.
  }
}

/**
 * Keep only valid saved values. A missing condition stays null, and an invalid
 * percentage falls back to 80 so a broken save can never create a bad price.
 */
export function sanitisePreferences(value: unknown): ScanPreferences {
  if (!value || typeof value !== 'object') return { ...DEFAULT_PREFERENCES };
  const raw = value as Partial<ScanPreferences>;
  const validCodes = new Set(CONDITIONS.map((condition) => condition.code));
  const condition =
    typeof raw.condition === 'string' && validCodes.has(raw.condition as ConditionCode)
      ? (raw.condition as ConditionCode)
      : null;
  const percentageInput =
    typeof raw.percentageInput === 'string' && parsePercentageInput(raw.percentageInput) != null
      ? raw.percentageInput.trim()
      : DEFAULT_PREFERENCES.percentageInput;
  return { condition, percentageInput };
}

export function loadPreferences(): ScanPreferences {
  try {
    const raw = window.localStorage.getItem(PREFERENCES_KEY);
    if (!raw) return { ...DEFAULT_PREFERENCES };
    return sanitisePreferences(JSON.parse(raw) as unknown);
  } catch {
    return { ...DEFAULT_PREFERENCES };
  }
}

export function savePreferences(next: ScanPreferences): void {
  try {
    window.localStorage.setItem(PREFERENCES_KEY, JSON.stringify(sanitisePreferences(next)));
  } catch {
    // Private browsing or full storage: preferences still work for this session.
  }
}

/**
 * Skip the Options screen only when the card has one printing and a preferred
 * condition is saved. The card identity itself was already confirmed.
 */
export function shouldSkipOptions(
  card: Pick<IdentifiedCard, 'variants'>,
  preferences: ScanPreferences
): boolean {
  return card.variants.length === 1 && preferences.condition != null;
}
