const eurFormatter = new Intl.NumberFormat('en-IE', {
  style: 'currency',
  currency: 'EUR',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const sekFormatter = new Intl.NumberFormat('sv-SE', {
  style: 'currency',
  currency: 'SEK',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function formatEur(amount: number): string {
  if (!Number.isFinite(amount)) return '—';
  return eurFormatter.format(amount);
}

export function formatSek(amount: number): string {
  if (!Number.isFinite(amount)) return '—';
  return sekFormatter.format(amount);
}

export function parseDateSafe(value: string | null | undefined): Date | null {
  if (!value) return null;
  const normalized = value.replace(/([+-]\d{2})(\d{2})$/, '$1:$2');
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatDateTime(value: string | null | undefined): string {
  const date = parseDateSafe(value);
  if (!date) return 'Unknown';
  return new Intl.DateTimeFormat('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZoneName: 'short',
  }).format(date);
}

export function formatDate(value: string | null | undefined): string {
  const date = parseDateSafe(value);
  if (!date) return 'Unknown';
  return new Intl.DateTimeFormat('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(date);
}

export function formatPercent(value: number): string {
  if (!Number.isFinite(value)) return '—';
  return `${Number.isInteger(value) ? value : value.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')}%`;
}

export function cardNumberLabel(localId: string, official: number | null, total: number | null): string {
  // Some promo sets (P-A, MEP) publish official: 0 with a real total. Zero is
  // missing metadata, not a denominator of zero.
  if (official != null && official > 0) return `${localId}/${official}`;
  if (total != null && total > 0) return `${localId}/${total}`;
  return localId;
}
