import type { ConditionDef, LanguageCode, LanguageDef } from '@/types';

/**
 * Languages offered in the app. TCGdex has no Swedish cards, so Swedish is a
 * manual label: the app uses English catalogue metadata for the card identity.
 */
export const LANGUAGES: LanguageDef[] = [
  { code: 'en', label: 'English', short: 'EN', tcgdex: 'en', ocr: true },
  { code: 'ja', label: 'Japanese', short: 'JP', tcgdex: 'ja', ocr: true },
  { code: 'de', label: 'German', short: 'DE', tcgdex: 'de', ocr: true },
  { code: 'fr', label: 'French', short: 'FR', tcgdex: 'fr', ocr: true },
  { code: 'es', label: 'Spanish', short: 'ES', tcgdex: 'es', ocr: true },
  { code: 'it', label: 'Italian', short: 'IT', tcgdex: 'it', ocr: true },
  { code: 'pt', label: 'Portuguese', short: 'PT', tcgdex: 'pt', ocr: true },
  { code: 'sv', label: 'Swedish', short: 'SV', tcgdex: null, ocr: false },
  { code: 'nl', label: 'Dutch', short: 'NL', tcgdex: 'nl', ocr: false },
  { code: 'pl', label: 'Polish', short: 'PL', tcgdex: 'pl', ocr: false },
  { code: 'ru', label: 'Russian', short: 'RU', tcgdex: 'ru', ocr: false },
  { code: 'ko', label: 'Korean', short: 'KR', tcgdex: 'ko', ocr: false },
  { code: 'zh-tw', label: 'Chinese (Traditional)', short: 'ZH-TW', tcgdex: 'zh-tw', ocr: false },
  { code: 'zh-cn', label: 'Chinese (Simplified)', short: 'ZH-CN', tcgdex: 'zh-cn', ocr: false },
  { code: 'es-mx', label: 'Spanish (Mexico)', short: 'ES-MX', tcgdex: 'es-mx', ocr: false },
];

export const LANGUAGE_BY_CODE: Record<LanguageCode, LanguageDef> = Object.fromEntries(
  LANGUAGES.map((language) => [language.code, language])
) as Record<LanguageCode, LanguageDef>;

/** Languages used for automatic OCR matching. */
export const OCR_SEARCH_LANGUAGES: LanguageCode[] = ['en', 'de', 'fr', 'es', 'it', 'pt', 'ja'];

/** Languages tried for Latin-script OCR when no language is selected. */
export const LATIN_AUTO_LANGUAGES: LanguageCode[] = ['en', 'de', 'fr', 'es', 'it', 'pt'];

/**
 * Tesseract traineddata codes, loaded once and then cached by the browser.
 * Latin cards use the compact English model: it reads Latin-script titles and
 * numbers in every supported language, and is much faster than loading seven
 * language models for every pass. The card language is still identified from
 * scripts, set codes, rules-text keywords and the multilingual catalogue.
 * Japanese uses its own worker so Latin reads never contain stray kana.
 */
export const TESSERACT_LATIN_LANGUAGES = 'eng';
export const TESSERACT_JAPANESE_LANGUAGES = ['jpn', 'eng'].join('+');

export function languageLabel(code: LanguageCode): string {
  return LANGUAGE_BY_CODE[code]?.label ?? code;
}

export function tcgdexLanguageFor(code: LanguageCode): 'en' | NonNullable<LanguageDef['tcgdex']> {
  return LANGUAGE_BY_CODE[code]?.tcgdex ?? 'en';
}

/** Conditions the user can select for a card. */
export const CONDITIONS: ConditionDef[] = [
  { code: 'NM', label: 'Near Mint', name: 'NM', description: 'Almost no visible wear. Clean edges and surface.' },
  { code: 'EX', label: 'Excellent', name: 'EX', description: 'Minor wear. Small edge or corner marks.' },
  { code: 'GD', label: 'Good', name: 'GD', description: 'Light edge wear or light surface marks.' },
  { code: 'LP', label: 'Light Played', name: 'LP', description: 'Noticeable edge wear, scratches or whitening.' },
  { code: 'MP', label: 'Played', name: 'MP', description: 'Heavy wear, creases or strong edge damage.' },
  { code: 'PO', label: 'Poor', name: 'PO', description: 'Major damage, tears, heavy creasing or missing pieces.' },
];

/** Old saved cards used PL for the played condition. Show them as Played. */
export const LEGACY_CONDITION_CODE: ConditionDef = {
  code: 'PL',
  label: 'Played',
  name: 'MP',
  description: 'Old label for Played.',
};

export const CONDITION_BY_CODE = {
  ...(Object.fromEntries(CONDITIONS.map((c) => [c.code, c])) as Record<string, ConditionDef>),
  PL: LEGACY_CONDITION_CODE,
} as Record<ConditionDef['code'], ConditionDef>;

/** Selectable conditions, plus the old PL entry when an old saved card uses it. */
export function conditionOptionsFor(value: string | null | undefined): ConditionDef[] {
  return value === 'PL' ? [...CONDITIONS, LEGACY_CONDITION_CODE] : CONDITIONS;
}
