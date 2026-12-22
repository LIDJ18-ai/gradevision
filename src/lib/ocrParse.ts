import type {
  LanguageCode,
  OcrParse,
  OcrReading,
  ParsedNumber,
  ScriptGroup,
} from '@/types';
import { rarityInfo } from '@/lib/rarity';

const EXPLICIT_LANGUAGE_CODES: Record<string, LanguageCode> = {
  EN: 'en',
  DE: 'de',
  FR: 'fr',
  ES: 'es',
  IT: 'it',
  PT: 'pt',
  JP: 'ja',
  KR: 'ko',
  RU: 'ru',
  NL: 'nl',
  PL: 'pl',
  SE: 'sv',
  SV: 'sv',
  ZH: 'zh-cn',
};

/**
 * Lowercase, remove Latin diacritics and collapse whitespace.
 * Kana, Han and Hangul are left intact.
 */
export function foldText(value: string): string {
  return value
    .normalize('NFD')
    // Strip diacritics only from Latin letters. Japanese voiced kana use the
    // same combining-mark mechanism after NFD (ザ -> サ + dakuten); removing
    // those marks would turn リザード into リサート and create false matches.
    .replace(/(\p{Script=Latin})\p{M}+/gu, '$1')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[’‘`´]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

/** Normalized string used for fuzzy name comparison. */
export function compactName(value: string): string {
  return foldText(value).replace(/[^\p{L}\p{N}]+/gu, '');
}

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
    }
    previous = current;
  }
  return previous[b.length];
}

/** Local IDs are compared without leading zeros: "058", "58" and "0058" are the same number. */
export function normalizeLocalId(value: string): string {
  const upper = value.normalize('NFC').trim().toUpperCase().replace(/\s+/g, '');
  if (/^\d+$/.test(upper)) return String(Number(upper));
  return upper.replace(/^([A-Z-]*?)0+(\d)/, '$1$2');
}

/** All plausible local collector numbers for a reading (primary first). */
export function numberLocalIds(number: ParsedNumber | null | undefined): string[] {
  if (!number) return [];
  const values = [number.localId, ...(number.alternatives ?? [])].filter(
    (value): value is string => typeof value === 'string' && value.length > 0
  );
  return values.filter((value, index) => values.indexOf(value) === index);
}

export function localIdMatches(a: string, b: string): boolean {
  return normalizeLocalId(a) === normalizeLocalId(b);
}

/** Values sent to the TCGdex `localId` filter, because cards may store "058" or "58". */
export function localIdSearchVariants(localId: string): string[] {
  const raw = localId.trim();
  const out = new Set<string>();
  if (!raw) return [];
  if (/^\d+$/.test(raw)) {
    const plain = String(Number(raw));
    out.add(raw);
    out.add(plain);
    out.add(plain.padStart(3, '0'));
  } else {
    out.add(raw.toUpperCase());
  }
  return [...out].filter(Boolean);
}

function hasLetters(value: string): boolean {
  return /\p{L}/u.test(value);
}

function countMatches(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let index = 0;
  while ((index = haystack.indexOf(needle, index)) !== -1) {
    count++;
    index += needle.length;
  }
  return count;
}

/**
 * Clean one OCR title line. Removes card-type prefixes, HP values and OCR
 * noise, while keeping real name parts such as "ex", "V", "Mr." and "δ".
 */
export function cleanTitleLine(line: string): string {
  let s = line
    .normalize('NFC')
    .replace(/[©®™]/g, ' ')
    .replace(/[|]/g, ' ')
    // OCR often reads the stylised "-ex" suffix as "@X" (e.g. Glurak@X)
    // or glues it to the name as eX (e.g. CharizardeX).
    .replace(/([A-Za-z])@([xX])\b/g, '$1-ex')
    .replace(/\b([A-Za-z]{2,})(eX|EX)\b/g, '$1 ex')
    // OCR often joins the form suffix with a hyphen: "Arcanine-ex" -> "Arcanine ex".
    .replace(/\b([A-Za-z]{2,})[-–—](ex|EX|GX|V|VMAX|VSTAR|BREAK|Star)\b/g, '$1 $2')
    // PaddleOCR often glues an uppercase form suffix to the name: "CharizardV"
    // or "PikachuVMAX". Split only known uppercase suffixes so ordinary names
    // are not changed.
    .replace(/\b([A-Z][a-z]{2,})(VMAX|VSTAR|V-UNION|V|GX)\b/g, '$1 $2')
    .replace(/\b([A-Z][a-z]{2,})(ex)\b/g, '$1 $2')
    .replace(/\b\d{2,3}\s*(?:HP|PS|KP|PK)\b/gi, ' ')
    .replace(/\b(?:HP|PS|KP|PK)\s*\d{2,3}\b/gi, ' ')
    .replace(/(?:#|No\.?|N[º°])\s*[A-Z]{0,4}\d{0,4}\s*$/i, ' ');

  // Leading OCR symbols must not hide the cut below: "= Charizard(s" should
  // still cut at "(" and become "Charizard".
  s = s.replace(/^[\p{P}\p{S}\s]+/u, '');
  // Drop one or two lowercase OCR noise letters before a capitalised title,
  // for example "ll Pikachu" -> "Pikachu" (and the existing "ie Charizard ex").
  s = s.replace(/^[a-z]{1,2}\s+(?=[A-Z])/, '');

  // OCR often puts the stage badge in front of the name with a closing bracket:
  // "srce1) Arcanine". Drop that leading noise instead of cutting the name away.
  const leadingClose = s.search(/[)\]]/);
  if (leadingClose >= 0 && leadingClose <= 12) {
    const afterClose = s.slice(leadingClose + 1).replace(/^[\p{P}\p{S}\s]+/u, '').trim();
    if ((afterClose.match(/\p{L}/gu) ?? []).length >= 3) s = afterClose;
  }

  // Cut away obvious OCR garbage after the name, e.g. "Charizard €X" or
  // full-art logo noise like "Charizard(s EL".
  const cut = s.search(/[€$@#|=_+~^<>()]/);
  if (cut > 2) s = s.slice(0, cut);

  for (let i = 0; i < 4; i++) {
    const next = s
      .replace(
        /^(?:basic|stage\s*[12]|stages?|pok[eé]mon|trainer|supporter|item|stadium|tool|energy|evolution|evolves from|basis|de base|b[aá]sico|livello(?:\s+base)?|base)\b[\s:.,;\-–—]*/iu,
        ''
      )
      .replace(/^(?:たねポケモン|1進化|2進化|グッズ|サポート|スタジアム|トレーナーズ)\s*/u, '');
    if (next === s) break;
    s = next;
  }

  // Remove trailing HP noise, a trailing standalone number, and stray symbols.
  s = s
    .replace(/\b(?:HP|PS|KP|PK)\b[\s\d]*$/i, ' ')
    .replace(/\s+\d{1,4}[\s.:]*$/u, ' ')
    // Drop a short lowercase OCR tail after the name ("Pikachu ai"), but keep
    // real form suffixes such as "ex" and "VSTAR".
    .replace(/\s+(?!(?:ex|gx|v|vmax|vstar|break|star)$)[a-z]{1,2}$/u, '')
    .replace(/\s+/g, ' ')
    .replace(/^[\p{P}\p{S}\s]+|[\p{P}\p{S}\s]+$/gu, '')
    .trim();

  return s;
}

function stripFormSuffix(line: string): string {
  // Japanese names often have the form glued on: "リザードンex".
  if (/[\u3040-\u30ff\u3400-\u9fff]/u.test(line)) {
    const withoutAsciiSuffix = line.replace(/[\sA-Za-z0-9]+$/u, '').trim();
    return withoutAsciiSuffix.length >= 2 ? withoutAsciiSuffix : line;
  }
  const withoutSuffix = line
    .replace(
      /\s+(?:ex|EX|GX|V|VMAX|VSTAR|V-UNION|BREAK|Prime|LV\.?X|LEGEND|Star|δ)\b.*$/u,
      ''
    )
    .trim();
  return withoutSuffix.length >= 2 ? withoutSuffix : line;
}

/** Growing substrings of a Japanese title, so one misread kana does not stop the search. */
function japaneseTitleFragments(line: string): string[] {
  let letters = line.replace(/[^\p{L}]+/gu, '');
  if (letters.length >= 2 && letters[0] === letters[1]) letters = letters.slice(1);
  const fragments: string[] = [];
  const addFragment = (value: string) => {
    if (value.length >= 3 && !fragments.includes(value)) fragments.push(value);
  };
  for (const length of [4, 3]) {
    for (let i = 0; i + length <= letters.length; i++) addFragment(letters.slice(i, i + length));
    if (fragments.length >= 6) break;
  }
  return fragments.slice(0, 6);
}

/** Build up to ten catalogue search strings from the cleaned title lines. */
export function extractNameQueries(cleanedLines: string[]): string[] {
  const queries: string[] = [];
  const add = (value: string) => {
    const q = value.trim();
    if (q.length < 2 || !hasLetters(q) || queries.includes(q)) return;
    queries.push(q);
  };

  // Recovery title zones can put a clean single-word card name (for example
  // "Pikachu") after several noisy OCR lines. Try clean single-word lines
  // first, then the remaining lines in their original order, so the reliable
  // name is not cut off by the query cap.
  const lines = cleanedLines.slice(0, 8);
  const singleWordLines = lines.filter((line) => line.split(/\s+/).filter(Boolean).length === 1);
  const multiWordLines = lines.filter((line) => line.split(/\s+/).filter(Boolean).length > 1);
  const orderedLines = [...singleWordLines, ...multiWordLines];

  // First pass: the core query for every line. Do this before any character
  // fragments so a noisy first OCR line cannot use all ten query slots and
  // hide the real title on a later line (observed on a Japanese card where
  // line 1 was stamp noise and lines 2-3 contained the real partial title).
  for (const line of orderedLines) {
    const rawWords = line.split(/\s+/).filter(Boolean);
    // Start at the longest word. This drops leading OCR noise such as the
    // "ie" in "ie Charizard ex", while keeping the form suffix for a specific
    // query like "Charizard ex".
    let longestIndex = 0;
    let longestLength = 0;
    rawWords.forEach((word, index) => {
      const length = (word.match(/\p{L}/gu) ?? []).length;
      if (length > longestLength) {
        longestLength = length;
        longestIndex = index;
      }
    });
    const longestWord = rawWords[longestIndex] ?? '';
    const fromLongestWords = rawWords.slice(longestIndex);
    const fromLongest = fromLongestWords.join(' ');
    // Prefer a short, specific name first when OCR adds trailing HP or noise,
    // for example "Charizard ex 330 HP" -> "Charizard ex".
    if (fromLongestWords.length > 2) add(fromLongestWords.slice(0, 2).join(' '));
    add(fromLongest);
    // Add the longest word on its own early: OCR noise after the name
    // (e.g. "Glurak-ex A") leaves a specific, searchable name here.
    if ((longestWord.match(/\p{L}/gu) ?? []).length >= 4) add(longestWord);

    const base = stripFormSuffix(line);
    add(base);

    const baseWords = base.split(/\s+/).filter(Boolean);
    if (baseWords.length > 1) add(baseWords.slice(0, 2).join(' '));

    // Japanese title with a small leading stamp/noise glyph: also add the
    // kana run on its own. Partial titles such as "わるいリザー" are then
    // matched against the Japanese catalogue as prefixes, never guessed.
    if (/[\u3040-\u30ff\u3400-\u9fff]/u.test(line)) {
      const kanaRun = line.match(/[\u3040-\u30ffー]{3,}.*$/u)?.[0]?.trim();
      if (kanaRun && kanaRun !== line) add(kanaRun);
    }
    if (queries.length >= 10) break;
  }

  // Second pass: only if there is still room, add growing Japanese fragments
  // for a partly misread title.
  for (const line of orderedLines) {
    if (queries.length >= 10) break;
    if (!/[\u3040-\u30ff\u3400-\u9fff]/u.test(line)) continue;
    for (const fragment of japaneseTitleFragments(line)) {
      if (queries.length >= 10) break;
      add(fragment);
    }
  }
  return queries.slice(0, 10);
}

function digitsFromToken(token: string): string {
  return token
    .replace(/[Oo]/g, '0')
    .replace(/[Il|]/g, '1')
    .replace(/[Ss]/g, '5')
    .replace(/[Zz]/g, '2')
    .replace(/[^0-9]/g, '');
}

/**
 * Read collector numbers from the bottom strip. Supports "058/165", "58/102",
 * "TG01/TG30" and "#25". Promo numbers without a slash can be typed manually.
 */
export function extractCardNumber(text: string): ParsedNumber | null {
  // Japanese OCR can output full-width digits and slashes. NFKC converts them
  // to ASCII before matching; it never invents digits.
  text = text.normalize('NFKC');
  // A letter prefix must be attached to its number (TG01/TG30, H1/H32).
  // An ordinary word before the fraction ("retreat cost 58/102") is not a prefix.
  const slashPattern =
    /\b([A-Za-z]{0,4})-?([0-9OoIl|]{1,4})[ \t]?[,;]?[ \t]?[/%][ \t]?[,;]?[ \t]?([A-Za-z]{0,4})-?([0-9OoIl|]{1,4})(?![0-9OoIl|])/g;
  const fractions: ParsedNumber[] = [];
  for (const match of text.matchAll(slashPattern)) {
    // Copyright lines ("© 1995, 96, 98, 99") can look like "9%, 98" when OCR
    // turns a comma into a percent sign. A real collector number never sits
    // inside a copyright/year run.
    const context = text.slice(Math.max(0, (match.index ?? 0) - 24), (match.index ?? 0) + match[0].length);
    if (match[0].includes('%') && (/©|\(c\)|copyright/i.test(context) || /\b(?:19|20)\d{2}\b/.test(context))) {
      continue;
    }
    const prefix = (match[1] ?? '').toUpperCase();
    if (prefix && ['HP', 'PS', 'KP', 'PK', 'NO'].includes(prefix)) continue;
    let digits = digitsFromToken(match[2]);
    let totalDigits = digitsFromToken(match[4]);
    if (!digits || !totalDigits) continue;
    let trimmed = false;
    // OCR often adds a noise digit and punctuation around tiny fractions
    // ("4125/,197" or "25/7197"); trim the extra leading digit when valid.
    if (totalDigits.length === 4 && Number(totalDigits) > 400 && Number(totalDigits.slice(1)) <= 400) {
      totalDigits = totalDigits.slice(1);
      trimmed = true;
    }
    const total = Number(totalDigits);
    // Secret rares can have a collector number above the set total (223/197),
    // so do not cut a plausible three-digit number down to fit the total.
    // Only strip clear OCR noise such as 4125/197 -> 125/197.
    const maxAllowed = Math.max(total + 60, Math.round(total * 1.35));
    while (digits.length > 1 && Number(digits) > maxAllowed) {
      const dropLeading = digits.slice(1);
      const dropTrailing = digits.slice(0, -1);
      const leadingOk = Number(dropLeading) <= maxAllowed;
      // A trailing zero is usually a real digit (200/100 must stay invalid), not noise.
      const trailingOk = digits[digits.length - 1] !== '0' && Number(dropTrailing) <= maxAllowed;
      // Extra OCR noise can appear before or after the digits: "4125/197"
      // needs the leading 4 removed, while "1927/182" needs the trailing 7 removed.
      digits = trailingOk && (!leadingOk || Number(dropTrailing) > Number(dropLeading)) ? dropTrailing : dropLeading;
      trimmed = true;
    }
    const num = Number(digits);
    // Printed set totals are two or three digits. A tiny "5/5" from two nearby
    // numbers (or a split line) is OCR noise, not a collector number.
    if (total < 10 || num < 1 || num > maxAllowed || total > 400) continue;
    fractions.push({
      localId: prefix ? `${prefix}${digits}` : digits,
      total: String(total),
      raw: match[0].trim(),
      ...(trimmed ? { trimmed: true } : {}),
    });
  }

  // The wide bottom strip can contain OCR noise fractions before the real
  // collector number (for example "7/4 ... 125/197 FR"). Prefer the fraction
  // with the largest printed set total, then the longer collector number.
  if (fractions.length > 0) {
    fractions.sort((a, b) => Number(b.total) - Number(a.total) || b.localId.length - a.localId.length);
    return fractions[0];
  }

  const hashPattern = /(?:#|N[oº°]\.?|No\.?)\s*([A-Za-z]{0,4})\s*[- ]?([0-9OoIl|]{1,4})\b/g;
  for (const match of text.matchAll(hashPattern)) {
    const prefix = (match[1] ?? '').toUpperCase();
    const digits = digitsFromToken(match[2]);
    const num = Number(digits);
    if (!digits || !Number.isFinite(num) || num < 1) continue;
    // "LV. 76 #6" in flavour text is a level and a hit-point style number, not
    // a collector number. A real "#" collector number has at least two digits.
    if (match[0].startsWith('#') && digits.length < 2) continue;
    if (prefix && ['HP', 'PS', 'KP', 'PK', 'NO'].includes(prefix)) continue;
    return { localId: prefix ? `${prefix}${digits}` : digits, total: null, raw: match[0].trim() };
  }
  return null;
}

/** Normalise a printed set code for comparison: "OBF" and "obf" are the same; "5v2a" is read as "SV2A". */
export function normalizeSetCode(value: string): string {
  let code = value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (code.startsWith('5V')) code = `SV${code.slice(2)}`;
  return code;
}

const SET_CODE_STOP_WORDS = new Set([
  'EN', 'DE', 'FR', 'ES', 'IT', 'PT', 'HP', 'PS', 'KP', 'PK', 'EX', 'GX', 'V', 'VMAX', 'VSTAR',
  'RR', 'AR', 'SR', 'SAR', 'UR', 'CSR', 'CHR', 'ACE', 'GAME', 'FREAK', 'PRIZE', 'CARD', 'CARDS',
  'THE', 'AND', 'OUT', 'YOUR', 'WHEN', 'THIS', 'THAT', 'POKEMON', 'NINTENDO', 'CREATURES',
  'ILLUS', 'ILLUSTRATION', 'ILLUSTRATOR', 'TRAINER', 'ENERGY', 'STAGE', 'BASIC', 'ABILITY',
  'ATTACK', 'WEAKNESS', 'RESISTANCE', 'RETREAT', 'RULE', 'RULES', 'COPYRIGHT', 'KNOCKED',
]);

/**
 * Find set codes printed next to the collector number, for example "OBF EN
 * 125/197", "OBFot 25 1197" or the Japanese "sv2a 006/165". These codes help
 * separate reprints with the same name and artwork.
 */
export function extractSetCodeCandidates(text: string): string[] {
  text = text.normalize('NFKC');
  const out = new Set<string>();
  const add = (raw: string) => {
    const cleaned = raw.trim().replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '');
    if (!cleaned) return;
    const code = normalizeSetCode(cleaned);
    if (code.length < 2 || code.length > 8) return;
    if (/^\d+$/.test(code) || SET_CODE_STOP_WORDS.has(code)) return;
    out.add(code);
  };

  // "OBF EN" / "UBF EN" and similar explicit language markers.
  for (const match of text.matchAll(/\b([A-Za-z0-9]{2,6})\s+(?:EN|DE|FR|ES|IT|PT)\b/gi)) add(match[1]);

  // A code glued to the language marker by OCR, for example "OBFenl" or "OBFDE".
  for (const match of text.matchAll(/\b([A-Z]{2,5})(?:EN|DE|FR|ES|IT|PT)[a-z0-9]{0,2}\b/g)) add(match[1]);
  for (const match of text.matchAll(/\b([A-Z]{2,5})(?:en|de|fr|es|it|pt)[a-z0-9]{0,2}\b/g)) add(match[1]);

  // A set id immediately before the fraction: "OBF 125/197", "sv2a 006/165".
  for (const match of text.matchAll(/\b([A-Za-z0-9.]{2,7})\s+\d{1,4}\s*[/|]\s*\d{1,4}\b/g)) {
    add(match[1]);
  }

  return [...out].slice(0, 12);
}

/**
 * Choose one collector number from several zone readings. When two readings
 * share the set total and one is a digit suffix of the other ("25/197" and
 * "125/197"), prefer the longer number: tiny leading digits are often dropped.
 */
export function pickBestNumber(
  readings: Array<ParsedNumber | null | undefined>
): ParsedNumber | null {
  const valid = readings.filter((item): item is ParsedNumber => Boolean(item));
  if (valid.length === 0) return null;
  let best = valid[0];
  for (const candidate of valid.slice(1)) {
    if (!best.total && candidate.total) {
      best = candidate;
      continue;
    }
    // Prefer a clean reading over one that needed leading-noise removal
    // ("513 | 125" -> 13/108 is suspicious next to a clean 125/108).
    if (best.trimmed && !candidate.trimmed) {
      best = candidate;
      continue;
    }
    if (!best.trimmed && candidate.trimmed) continue;
    if (candidate.total && best.total && candidate.total !== best.total) {
      // Different fractions read in different zones: the real collector number
      // usually has the larger printed set total (for example 245/182 vs 7/53).
      if (Number(candidate.total) > Number(best.total)) best = candidate;
      continue;
    }
    if (!candidate.total && best.total) continue;
    const a = normalizeLocalId(best.localId);
    const b = normalizeLocalId(candidate.localId);
    if (/^\d+$/.test(a) && /^\d+$/.test(b) && b.length > a.length && b.endsWith(a)) {
      best = candidate;
    }
  }
  return best;
}

/** Rarity codes visible on some cards, for example IR, SIR, UR, HR or SAR. */
export function extractRarityHints(text: string): string[] {
  const out = new Set<string>();
  for (const match of text.matchAll(/\b(IR|SIR|UR|HR|SAR|SR|RR|ACE|DR)\b/gi)) {
    out.add(match[1].toUpperCase());
  }
  return [...out].slice(0, 4);
}

export function detectScript(text: string): ScriptGroup {
  const kana = (text.match(/[\u3040-\u30ff]/g) ?? []).length;
  const han = (text.match(/[\u3400-\u9fff]/g) ?? []).length;
  const hangul = (text.match(/[\uac00-\ud7af]/g) ?? []).length;
  const cyrillic = (text.match(/[\u0400-\u04ff]/g) ?? []).length;
  const latin = (text.match(/[A-Za-z\u00c0-\u024f]/g) ?? []).length;

  if (kana >= 1) return 'japanese';
  if (hangul >= 2) return 'korean';
  if (cyrillic >= 2) return 'cyrillic';
  if (han >= 2 && han >= latin) return 'han';
  if (latin >= 1) return 'latin';
  return 'unknown';
}

/** Folded keywords that are common on cards in each language. */
const LANGUAGE_KEYWORDS: Partial<Record<LanguageCode, string[]>> = {
  en: [
    'basic pokemon',
    'stage 1',
    'stage 2',
    'weakness',
    'retreat',
    'ability',
    'flip a coin',
    'evolves from',
    'put this card',
    'knocked out',
    'discard',
    'when your',
    'prize',
  ],
  de: [
    'basis',
    'phase 1',
    'phase 2',
    'schwache',
    'ruckzug',
    'fahigkeit',
    'entwickelt sich aus',
    'wirf eine munze',
    'kampfpokemon',
    'karte',
  ],
  fr: [
    'de base',
    'niveau 1',
    'niveau 2',
    'faiblesse',
    'retraite',
    'talent',
    'evolue de',
    'lancez une piece',
    'pokemon actif',
    'defaussez',
  ],
  es: [
    'basico',
    'fase 1',
    'fase 2',
    'debilidad',
    'retirada',
    'habilidad',
    'evoluciona de',
    'lanza una moneda',
    'pokemon activo',
    'descarta',
  ],
  it: [
    'livello base',
    'livello 1',
    'livello 2',
    'debolezza',
    'ritirata',
    'abilita',
    'si evolve da',
    'lancia una moneta',
    'pokemon attivo',
    'scarta',
  ],
  pt: [
    'basico',
    'estagio 1',
    'estagio 2',
    'fraqueza',
    'recuo',
    'habilidade',
    'evolui de',
    'jogue uma moeda',
    'pokemon ativo',
    'descarte',
  ],
  ja: ['たねポケモン', '1進化', '2進化', '弱点', '抵抗力', 'にげる', '特性', 'グッズ', 'サポート', 'スタジアム'],
  ko: ['기본 포켓몬', '1진화', '2진화', '약점', '저항력', '후퇴', '특성', '아이템'],
  ru: ['базовый покемон', 'стадия 1', 'стадия 2', 'слабость', 'сопротивление', 'отступление', 'способность'],
  nl: ['basis', 'fase 1', 'fase 2', 'zwakte', 'terugtrekken', 'vermogen'],
  pl: ['podstawowy', 'faza 1', 'faza 2', 'slabosc', 'wycofanie', 'zdolnosc'],
};

/**
 * Estimate the card language from script, localised rules text and an explicit
 * set/language code such as "OBF EN 125".
 */
export function scoreLanguageHints(
  topText: string,
  bottomText: string,
  script: ScriptGroup
): {
  scores: Partial<Record<LanguageCode, number>>;
  explicitLanguage: LanguageCode | null;
  suggestedLanguage: LanguageCode | null;
} {
  const scores: Partial<Record<LanguageCode, number>> = {};
  const add = (code: LanguageCode, amount: number) => {
    scores[code] = (scores[code] ?? 0) + amount;
  };

  const foldedTop = foldText(topText);
  const foldedBottom = foldText(bottomText);
  const haystack = `${foldedTop} ${foldedBottom}`;

  // Explicit language code in modern set codes: "OBF EN 125", "SVI DE 001".
  const codePattern = /\b[A-Z0-9]{2,5}\s+(EN|DE|FR|ES|IT|PT)\s+\d{2,3}\b/g;
  let explicitLanguage: LanguageCode | null = null;
  for (const match of bottomText.toUpperCase().matchAll(codePattern)) {
    const code = EXPLICIT_LANGUAGE_CODES[match[1]];
    if (code) {
      explicitLanguage = code;
      add(code, 6);
    }
  }

  for (const [code, keywords] of Object.entries(LANGUAGE_KEYWORDS) as [LanguageCode, string[]][]) {
    let hits = 0;
    for (const keyword of keywords) hits += countMatches(haystack, keyword);
    if (hits > 0) add(code, Math.min(hits, 5));
  }

  if (script === 'japanese') add('ja', 4);
  if (script === 'korean') add('ko', 4);
  if (script === 'cyrillic') add('ru', 4);
  if (script === 'han') {
    add('zh-tw', 3);
    add('zh-cn', 3);
    add('ja', 1);
  }

  const ranked = Object.entries(scores).sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0));
  let suggestedLanguage: LanguageCode | null = null;
  if (ranked.length > 0 && (ranked[0][1] ?? 0) >= 2) {
    const top = ranked[0][1] ?? 0;
    const runnerUp = ranked[1]?.[1] ?? 0;
    if (top - runnerUp >= 1) suggestedLanguage = ranked[0][0] as LanguageCode;
  }

  return { scores, explicitLanguage, suggestedLanguage };
}

/** Parse the two OCR text strips into catalogue search inputs. Pure and testable. */
export function parseOcr(reading: OcrReading): OcrParse {
  const topRawLines = reading.topText.split(/\r?\n/).map((line) => line.trim());
  const cleanedLines: string[] = [];
  for (const rawLine of topRawLines) {
    const line = rawLine.trim();
    if (!line) continue;
    let titleSource = line;
    const evolvesIndex = line.search(/\bevolves\s+from\b/i);
    if (evolvesIndex >= 0) {
      // Recovery can put the title and "Evolves from …" on one line.
      titleSource = line.slice(0, evolvesIndex).trim();
    } else if (/\bput\b[^\n]*?\bon the stage\b/i.test(line)) {
      continue;
    }
    // Vintage cards print "Evolves from …" and "Put … on the Stage 1 card"
    // above the real card name. Those instruction lines contain another
    // Pokémon name and must not become title search queries.
    if (!titleSource || /\bevolves\s+from\b/i.test(titleSource) || /\bput\b[^\n]*\bon the stage\b/i.test(titleSource)) continue;
    const cleaned = cleanTitleLine(titleSource);
    const letters = cleaned.match(/\p{L}/gu) ?? [];
    const hasCjk = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/u.test(cleaned);
    // Two-letter Latin OCR fragments such as "ae" are noise, not card names.
    const minimumLetters = hasCjk ? 2 : 3;
    if (letters.length >= minimumLetters && hasLetters(cleaned) && !cleanedLines.includes(cleaned)) {
      cleanedLines.push(cleaned);
    }
    if (cleanedLines.length >= 8) break;
  }

  const nameQueries = extractNameQueries(cleanedLines);
  const number =
    reading.numberOverride !== undefined ? reading.numberOverride : extractCardNumber(reading.bottomText);
  // Printed set codes (for example MEG, OBF, SVI) sit next to the collector
  // number on modern cards. They are extracted from the full bottom line
  // context, not only from the accepted number token.
  const bottomContext = reading.bottomContext ?? reading.bottomText;
  const setCodeCandidates = extractSetCodeCandidates(bottomContext);
  const rarityHints = extractRarityHints(bottomContext);
  // Use the title strip for script detection. The multi-language OCR model can
  // emit stray kana from noisy rules text on an English card; the title is the
  // reliable signal for Japanese, Korean, Chinese and Cyrillic cards.
  const topScript = detectScript(reading.topText);
  const script = topScript === 'unknown' ? detectScript(reading.bottomText) : topScript;
  const hintResult = scoreLanguageHints(reading.topText, reading.bottomText, script);

  const ranked = Object.entries(hintResult.scores).sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0));
  let suggestedLanguage = hintResult.suggestedLanguage;
  if (!suggestedLanguage && ranked.length > 0 && (ranked[0][1] ?? 0) >= 2) {
    if ((ranked[0][1] ?? 0) - (ranked[1]?.[1] ?? 0) >= 1) {
      suggestedLanguage = ranked[0][0] as LanguageCode;
    }
  }
  // A script-only signal is not enough to pick a Latin language.
  if (script === 'latin' && !hintResult.explicitLanguage && (scoresMax(hintResult.scores) ?? 0) < 2) {
    suggestedLanguage = null;
  }

  const debug = [
    `SCRIPT=${script}`,
    `LINES=${cleanedLines.join(' | ') || '(none)'}`,
    `NAME_QUERIES=${nameQueries.join(' | ') || '(none)'}`,
    `NUMBER=${number ? number.raw : '(none)'}`,
    `ZONE_OCR=${reading.zoneDebug ?? '(zones not run)'}`,
    `SET_CODES=${setCodeCandidates.join(' | ') || '(none)'}`,
    ...(rarityHints.length > 0 ? [`RARITY_HINTS=${rarityHints.join(' | ')}`] : []),
    `LANG_SCORES=${ranked.map(([code, score]) => `${code}:${score}`).join(' ') || '(none)'}`,
  ];

  return {
    rawTop: reading.topText,
    rawBottom: reading.bottomText,
    cleanedLines,
    nameQueries,
    number,
    script,
    languageScores: hintResult.scores,
    explicitLanguage: hintResult.explicitLanguage,
    suggestedLanguage,
    setCodeCandidates,
    rarityHints,
    debug,
  };
}

function scoresMax(scores: Partial<Record<LanguageCode, number>>): number | null {
  const values = Object.values(scores).filter((v): v is number => typeof v === 'number');
  return values.length ? Math.max(...values) : null;
}

function nameTokens(value: string): string[] {
  return foldText(value)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

function pairNameSimilarity(hypothesis: string, candidateName: string): number {
  const a = compactName(hypothesis);
  const b = compactName(candidateName);
  if (!a || !b) return 0;
  if (a === b) return 1;

  // All real words of the candidate name appear as complete words in the OCR
  // title. This accepts extra OCR noise ("Pikachu 50 HP") without letting a
  // four-letter fragment inside another name ("Re Db", "ASIN") look like a
  // strong match just because it is a substring of the compact name.
  const hypTokens = nameTokens(hypothesis);
  const candTokens = nameTokens(candidateName);
  if (candTokens.length > 0 && hypTokens.length > 0) {
    let from = 0;
    let allCandidateWords = true;
    for (const token of candTokens) {
      let found = -1;
      for (let i = from; i < hypTokens.length; i++) {
        if (hypTokens[i] === token) {
          found = i;
          break;
        }
      }
      if (found < 0) {
        allCandidateWords = false;
        break;
      }
      from = found + 1;
    }
    if (allCandidateWords) return candTokens.length === 1 ? 0.96 : 0.95;
  }

  const shorter = Math.min(a.length, b.length);
  const longer = Math.max(a.length, b.length);
  // One name is a prefix of the other ("Pikachu" vs "Pikachu ex", or
  // "Charizard" vs "Charizard ex"). Require a real prefix of reasonable length
  // and overlap so a random 4-letter fragment cannot get a near-perfect score.
  if (shorter >= 5 && shorter / longer >= 0.62 && (b.startsWith(a) || a.startsWith(b))) return 0.92;

  // Japanese kana titles cut off by another card, or with a misread tail, share
  // a real leading run with the catalogue name. Give that partial evidence the
  // same score to every name with the shared prefix so a subtype (リザード vs
  // わるいリザードン) cannot win by shorter length alone; the collector number
  // or artwork must separate those candidates.
  if (/[\u3040-\u30ff\u3400-\u9fff]/u.test(a) && /[\u3040-\u30ff\u3400-\u9fff]/u.test(b)) {
    const ac = [...a];
    const bc = [...b];
    let common = 0;
    while (common < ac.length && common < bc.length && ac[common] === bc[common]) common += 1;
    if (common >= 4) return 0.8;
  }
  // A shorter title fragment is allowed only when it equals a whole word of
  // the candidate (for example "Erika" for "Erika's Invitation").
  if (hypTokens.length === 1 && hypTokens[0].length >= 4 && candTokens.includes(hypTokens[0])) return 0.9;

  const distance = levenshtein(a, b);
  const ratio = 1 - distance / Math.max(a.length, b.length);
  // Short strings produce accidental high edit ratios ("ASIN" is a small edit
  // from many names). Require a meaningful length before typo matching.
  if (shorter < 4 || shorter / longer < 0.7) return 0;
  return Math.max(0, Math.min(0.84, ratio * 0.9));
}

/** Best fuzzy match between OCR name hypotheses and a catalogue card name. */
export function nameSimilarity(hypotheses: string[], candidateName: string): number {
  let best = 0;
  for (const hypothesis of hypotheses) {
    best = Math.max(best, pairNameSimilarity(hypothesis, candidateName));
  }
  return best;
}

/**
 * Score one catalogue card against the OCR parse.
 * Without artwork the weights are: name 55%, number 25%, language 12%, set 8%.
 * With artwork they are: name 50%, number 24%, language 11%, set 8%, artwork 7%.
 */
export function scoreCandidate(
  parse: OcrParse,
  candidate: {
    name: string;
    localId: string;
    language: LanguageCode;
    setOfficial: number | null;
    setTotal: number | null;
    setCode?: string | null;
    setId?: string | null;
    setName?: string | null;
    rarity?: string | null;
  },
  visualScore?: number,
  preferredLanguage?: LanguageCode | null
): {
  score: number;
  reasons: string[];
  nameScore: number;
  numberScore: number;
  totalMatched: boolean;
} {
  // Use the cleaned title lines and the most specific queries.
  const hypotheses = [...parse.cleanedLines, ...parse.nameQueries.slice(0, 6)];
  let nameScore = nameSimilarity(hypotheses, candidate.name);
  // An explicit form suffix (V, VMAX, VSTAR, GX, ex, BREAK, …) changes the card.
  // If the leading OCR title has one, a candidate without that exact suffix must
  // not win through a generic single-word fallback query (for example
  // "Charizard V" must not rank a plain "Charizard" above "Charizard V").
  const formSuffix = (value: string): string | null => {
    const compact = foldText(value).replace(/[^a-z]/g, '');
    for (const suffix of ['vmax', 'vstar', 'vunion', 'break', 'prime', 'legend', 'gx', 'ex', 'star', 'v']) {
      if (compact.length > suffix.length + 1 && compact.endsWith(suffix)) return suffix;
    }
    return null;
  };
  const requiredSuffix = parse.cleanedLines.map(formSuffix).find((suffix) => suffix != null) ?? null;
  if (requiredSuffix && formSuffix(candidate.name) !== requiredSuffix) {
    nameScore = Math.min(nameScore, 0.6);
  }

  const totalRead = parse.number?.total != null ? Number(parse.number.total) : null;
  const totalMatches =
    totalRead != null &&
    Number.isFinite(totalRead) &&
    (Number(candidate.setOfficial) === totalRead || Number(candidate.setTotal) === totalRead);
  let numberScore = 0.5;
  let numberReason: string | null = null;
  let exactNumberAndTotal = false;
  let numberDiffersHard = false;
  let partialNumber = false;
  let localIdMatchesCard = false;
  if (parse.number) {
    localIdMatchesCard = numberLocalIds(parse.number).some((localId) =>
      localIdMatches(localId, candidate.localId)
    );
    if (localIdMatchesCard) {
      if (totalRead != null && !totalMatches) {
        // Same collector number in a different set with another printed total:
        // the set total is a strong set signal and must lower confidence.
        numberScore = 0.4;
        numberReason = `number ${candidate.localId} matches but printed total ${parse.number.total} is not this set's total — check the set`;
      } else {
        numberScore = 1;
        exactNumberAndTotal = totalMatches;
        numberReason = totalMatches
          ? `number ${candidate.localId} matches and total matches the set`
          : `number ${candidate.localId} matches`;
      }
    } else if (totalMatches) {
      // OCR often drops a leading digit or reads one digit wrong in a tiny
      // collector number (125/197 -> 25/197, 028/192 -> 128/192). The printed
      // set total plus the name can recover the match, but it is never a strong
      // number match until the user checks it.
      const read = normalizeLocalId(parse.number.localId);
      const card = normalizeLocalId(candidate.localId);
      const bothDigits = /^\d+$/.test(read) && /^\d+$/.test(card);
      const suffix = bothDigits && (card.endsWith(read) || read.endsWith(card));
      const close = bothDigits && read.length === card.length && levenshtein(read, card) <= 1;
      partialNumber = true;
      if (suffix) {
        numberScore = 0.75;
        numberReason = `number read as ${parse.number.localId}/${parse.number.total}; card is ${candidate.localId} (same set total — check the digits)`;
      } else if (close) {
        numberScore = 0.62;
        numberReason = `number read as ${parse.number.localId}; card is ${candidate.localId} (one digit may be misread, same set total — check the number)`;
      } else {
        numberScore = 0.5;
        numberReason = `number read as ${parse.number.localId}; card is ${candidate.localId} (same set total — check the number)`;
      }
    } else {
      numberScore = 0.08;
      numberReason = `number differs (read ${parse.number.localId}, card is ${candidate.localId})`;
      numberDiffersHard = true;
    }
  }

  const langValues = Object.values(parse.languageScores).filter(
    (v): v is number => typeof v === 'number'
  );
  const maxLang = langValues.length ? Math.max(...langValues) : 0;
  const candidateLang = parse.languageScores[candidate.language] ?? 0;
  const langScore = preferredLanguage
    ? candidate.language === preferredLanguage
      ? 1
      : 0
    : maxLang > 0
      ? Math.max(0, Math.min(1, candidateLang / maxLang))
      : 0.5;

  // Compare the printed set code and, when readable, the set name.
  const parsedCodes = parse.setCodeCandidates.map(normalizeSetCode).filter(Boolean);
  const candidateCodes = [candidate.setCode, candidate.setId]
    .filter((value): value is string => Boolean(value))
    .map(normalizeSetCode)
    .filter(Boolean);
  // Exact match first, then allow one OCR letter slip (UBF -> OBF) for codes of 3+ characters.
  let matchedCandidate: string | null = null;
  let matchedParsed: string | null = null;
  for (const parsedCode of parsedCodes) {
    const exact = candidateCodes.find((code) => code === parsedCode);
    if (exact) {
      matchedCandidate = exact;
      matchedParsed = parsedCode;
      break;
    }
    const fuzzy = candidateCodes.find(
      (code) => code.length >= 3 && parsedCode.length >= 3 && levenshtein(parsedCode, code) <= 1
    );
    if (fuzzy) {
      matchedCandidate = fuzzy;
      matchedParsed = parsedCode;
    }
  }
  const foldedOcr = foldText(`${parse.rawTop} ${parse.rawBottom}`);
  const foldedSetName = candidate.setName ? foldText(candidate.setName) : '';
  const setNameMatch = foldedSetName.length >= 5 && foldedOcr.includes(foldedSetName);
  let setScore = 0.5;
  let setReason: string | null = null;
  if (matchedCandidate) {
    setScore = 1;
    setReason =
      matchedParsed === matchedCandidate
        ? `set code ${matchedCandidate} matches`
        : `set code ${matchedCandidate} matches (read as ${matchedParsed})`;
  } else if (setNameMatch) {
    setScore = 0.9;
    setReason = `set name “${candidate.setName}” appears on the card`;
  } else if (parsedCodes.length > 0) {
    setScore = 0.15;
  }

  // Rarity is a small tie-breaker; only apply it when the OCR saw an explicit
  // rarity code. Finish (normal/holo/reverse) is never treated as rarity.
  const rarityHints = parse.rarityHints ?? [];
  let rarityScore = 0.5;
  let rarityReason: string | null = null;
  if (rarityHints.length > 0 && candidate.rarity) {
    const info = rarityInfo(candidate.rarity);
    if (info.code) {
      if (rarityHints.includes(info.code)) {
        rarityScore = 1;
        rarityReason = `rarity ${info.code} matches`;
      } else {
        rarityScore = 0.15;
        rarityReason = `rarity hints point to ${rarityHints.join('/')}; this card is ${info.code}`;
      }
    }
  }

  // Use the same weights whether or not an artwork score exists. Missing
  // artwork (for example a card with no catalogue image) gets a neutral 0.5,
  // so a candidate with no visual comparison cannot outrank a candidate whose
  // artwork actually matched the photo. Using different weights when a visual
  // score existed made text-only cards score higher than visually compared
  // cards (for example a no-artwork reprint beating Base Set 2 Charizard).
  const hasVisual = typeof visualScore === 'number' && Number.isFinite(visualScore);
  const visual = hasVisual ? Math.max(0, Math.min(1, visualScore as number)) : 0.5;
  let score =
    0.42 * nameScore +
    0.36 * numberScore +
    0.03 * langScore +
    0.05 * setScore +
    0.02 * rarityScore +
    0.12 * visual;
  if (exactNumberAndTotal) score += 0.05;
  if (hasVisual && visual >= 0.78 && nameScore >= 0.75) score += 0.03;
  // A different collector number or set code must not win on name or artwork alone.
  if (numberDiffersHard) score = Math.min(score, 0.5);
  if (partialNumber) score = Math.min(score, 0.78);
  // A visually similar card with no real name or number agreement must not
  // become the strongest candidate. Artwork alone is not an identification.
  if (hasVisual && visual >= 0.55 && nameScore < 0.45 && !(numberScore >= 0.9 && !numberDiffersHard)) {
    score = Math.min(score, 0.62);
  }
  if (parse.number && localIdMatchesCard && totalRead != null && !totalMatches) score = Math.min(score, 0.8);
  if (parsedCodes.length > 0 && !matchedCandidate && !setNameMatch && candidateCodes.length > 0) {
    score = Math.min(score, 0.68);
  }
  score = Math.max(0, Math.min(1, score));

  const reasons: string[] = [];
  if (nameScore >= 0.99) reasons.push(`name matches “${candidate.name}”`);
  else if (nameScore >= 0.8) reasons.push(`name is close to “${candidate.name}”`);
  else reasons.push(`name similarity ${Math.round(nameScore * 100)}%`);
  if (numberReason) reasons.push(numberReason);
  else reasons.push('no card number read');
  if (setReason) reasons.push(setReason);
  if (rarityReason) reasons.push(rarityReason);
  if (!preferredLanguage) {
    if (langScore >= 0.75 && maxLang > 0) reasons.push('language hints agree');
    else if (maxLang > 0) reasons.push('language hints are weak');
  }
  if (typeof visualScore === 'number' && visualScore > 0.6) reasons.push('artwork looks similar to your photo');

  return { score, reasons, nameScore, numberScore, totalMatched: exactNumberAndTotal };
}

export function confidenceFor(
  topScore: number,
  secondScore: number,
  topNameScore: number,
  topNumberScore: number,
  visualScore?: number | null,
  totalMatched?: boolean
): 'high' | 'medium' | 'low' {
  if (
    topScore >= 0.86 &&
    topScore - secondScore >= 0.08 &&
    topNameScore >= 0.8 &&
    topNumberScore >= 0.9
  ) {
    return 'high';
  }
  // Full-art titles are hard to read. An exact collector number + set total
  // plus a clearly matching artwork is still a strong, specific match.
  if (
    visualScore != null &&
    visualScore >= 0.78 &&
    topNumberScore >= 0.9 &&
    totalMatched &&
    topScore - secondScore >= 0.1
  ) {
    return 'high';
  }
  // A strongly matching unique artwork plus a clearly read name can identify
  // an ordinary card even when the tiny collector number is unreadable. The
  // verifier still downgrades this if a same-artwork reprint is close behind,
  // or if any number/name/visual evidence conflicts.
  if (
    visualScore != null &&
    visualScore >= 0.8 &&
    topNameScore >= 0.8 &&
    topNumberScore >= 0.45 &&
    topScore >= 0.82 &&
    topScore - secondScore >= 0.08
  ) {
    return 'high';
  }
  if (topScore >= 0.62 && (topNameScore >= 0.55 || topNumberScore >= 0.9)) return 'medium';
  // A strong visual candidate can be shown for review when OCR text is
  // unreadable. It is never verified and never auto-added from artwork alone:
  // the multi-scan verifier requires name or exact-number support for that.
  if (visualScore != null && visualScore >= 0.72 && (topNameScore >= 0.45 || topNumberScore >= 0.9 || visualScore >= 0.78)) {
    return 'medium';
  }
  return 'low';
}
