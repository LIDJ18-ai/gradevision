import type { IdentifiedCard } from '@/types';

/**
 * Return the catalogue image base for one exact card record only.
 *
 * The image must belong to the same language, card id, set and collector
 * number. A missing or inconsistent record returns null so the UI shows the
 * "Image unavailable" placeholder. We never borrow artwork from a similar card.
 */
export function exactCardImageBase(card: Partial<IdentifiedCard> | null | undefined): string | null {
  if (!card || typeof card !== 'object') return null;
  const { imageBase, key, id, setId, localId, language, setName } = card;
  if (typeof imageBase !== 'string' || !imageBase.trim()) return null;
  if (typeof id !== 'string' || !id || typeof localId !== 'string' || !localId) return null;
  if (typeof setId !== 'string' || !setId || typeof setName !== 'string' || !setName) return null;
  if (typeof language !== 'string' || !language) return null;
  if (typeof key !== 'string' || key !== `${language}:${id}`) return null;
  if (!/^https?:\/\//i.test(imageBase)) return null;
  return imageBase;
}
