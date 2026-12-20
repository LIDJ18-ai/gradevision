import type { IdentifiedCard, LanguageCode } from '@/types';
import { LANGUAGE_BY_CODE } from '@/data/languages';
import { CatalogueError, getCardDetail } from '@/lib/tcgdex';
import { buildIdentifiedCard } from '@/lib/variants';

/**
 * Change the language metadata of an identified card, keeping the card identity
 * and match information. Used by the single-card and bulk correction flows.
 */
export async function changeCardLanguage(
  card: IdentifiedCard,
  nextLanguage: LanguageCode
): Promise<IdentifiedCard> {
  if (nextLanguage === card.language) return card;
  const def = LANGUAGE_BY_CODE[nextLanguage];
  const fetchLanguage = def.tcgdex ?? 'en';

  let updated: IdentifiedCard;
  try {
    const detail = await getCardDetail(fetchLanguage, card.id);
    updated = buildIdentifiedCard(detail, {
      language: nextLanguage,
      tcgdexLanguage: fetchLanguage,
      fallbackImageBase: card.imageBase,
    });
  } catch (error) {
    if (!def.tcgdex) {
      // No TCGdex catalogue for this language (e.g. Swedish): keep the current metadata.
      updated = {
        ...card,
        language: nextLanguage,
        key: `${nextLanguage}:${card.id}`,
      };
    } else if (error instanceof CatalogueError && error.status === 404) {
      throw new Error(`This card is not in the free TCGdex catalogue in ${def.label}. Choose another language.`);
    } else {
      throw error;
    }
  }

  updated.matchScore = card.matchScore;
  updated.matchReasons = card.matchReasons;
  updated.confidence = card.confidence;
  return updated;
}
