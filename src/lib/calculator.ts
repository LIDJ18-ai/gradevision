/**
 * Buying price = reference price x selected percentage / 100.
 * The multiplication is rounded to whole cents, so 0.1 x 70 gives 0.07,
 * not 7.000000000000001.
 */
export function calculateBuyingPrice(referenceEur: number, percent: number): number | null {
  if (!Number.isFinite(referenceEur) || referenceEur <= 0) return null;
  if (!Number.isFinite(percent) || percent <= 0 || percent > 100) return null;
  return Math.round(referenceEur * percent) / 100;
}

/** Accepts a dot or comma decimal separator. Returns null for anything outside 1–100. */
export function parsePercentageInput(input: string): number | null {
  const trimmed = input.trim().replace(',', '.');
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(trimmed)) return null;
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value <= 0 || value > 100) return null;
  return value;
}

/** Parse a user-entered EUR listing. Missing, zero, negative and non-numeric values are rejected. */
export function parsePriceInput(input: string): number | null {
  const trimmed = input.trim().replace(',', '.');
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(trimmed)) return null;
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value <= 0) return null;
  return Math.round(value * 100) / 100;
}

export function convertEurToSek(amountEur: number, rate: number): number | null {
  if (!Number.isFinite(amountEur) || amountEur < 0) return null;
  if (!Number.isFinite(rate) || rate <= 0) return null;
  return Math.round(amountEur * rate * 100) / 100;
}
