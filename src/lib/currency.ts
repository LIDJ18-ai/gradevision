import type { ExchangeRate } from '@/types';

const STORAGE_KEY = 'pokescan:fx:eur-sek:v1';
const MAX_AGE_MS = 12 * 60 * 60 * 1000;
const SOURCE_URL = 'https://api.frankfurter.dev/v1/latest?base=EUR&symbols=SEK';
/** Same-origin Preview worker proxy. Keeps the deployed app off a cross-origin request. */
const PROXY_URL = '/api/fx/eur-sek';

export interface ExchangeRateResult {
  rate: ExchangeRate | null;
  stale: boolean;
  error: string | null;
}

function isExchangeRate(value: unknown): value is ExchangeRate {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<ExchangeRate>;
  return (
    candidate.base === 'EUR' &&
    candidate.quote === 'SEK' &&
    typeof candidate.rate === 'number' &&
    Number.isFinite(candidate.rate) &&
    candidate.rate > 0 &&
    typeof candidate.rateDate === 'string' &&
    typeof candidate.fetchedAt === 'string'
  );
}

export function readCachedRate(): ExchangeRate | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isExchangeRate(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function writeCachedRate(rate: ExchangeRate) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(rate));
  } catch {
    // Private browsing or full storage: the rate still works for this session.
  }
}

/**
 * Free EUR/SEK reference rate from Frankfurter (ECB data). No key.
 * A saved rate is reused for 12 hours; if the network fails, a stale saved rate
 * is shown with an explicit warning. No rate is ever invented.
 */
export async function loadExchangeRate(): Promise<ExchangeRateResult> {
  const cached = readCachedRate();
  const cachedAt = cached ? new Date(cached.fetchedAt).getTime() : 0;
  if (cached && Number.isFinite(cachedAt) && Date.now() - cachedAt < MAX_AGE_MS) {
    return { rate: cached, stale: false, error: null };
  }

  try {
    let lastError: unknown = new Error('The exchange-rate service could not be reached.');
    let payload: { date?: unknown; base?: unknown; quote?: unknown; rate?: unknown } | null = null;
    // Try the same-origin Preview proxy first. Local Vite dev has no proxy
    // route, so the direct free Frankfurter endpoint is the fallback.
    for (const url of [PROXY_URL, SOURCE_URL]) {
      try {
        const controller = new AbortController();
        const timer = window.setTimeout(() => controller.abort(), 8000);
        let response: Response;
        try {
          response = await fetch(url, { signal: controller.signal, headers: { Accept: 'application/json' } });
        } finally {
          window.clearTimeout(timer);
        }
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const parsed = (await response.json()) as {
          date?: unknown;
          base?: unknown;
          quote?: unknown;
          rate?: unknown;
          rates?: { SEK?: unknown };
        };
        const sekRate =
          typeof parsed.rate === 'number'
            ? parsed.rate
            : typeof parsed.rates?.SEK === 'number'
              ? parsed.rates.SEK
              : null;
        const quote = parsed.quote ?? (parsed.rates?.SEK != null ? 'SEK' : undefined);
        if (
          parsed.base !== 'EUR' ||
          quote !== 'SEK' ||
          typeof sekRate !== 'number' ||
          !Number.isFinite(sekRate) ||
          sekRate <= 0 ||
          typeof parsed.date !== 'string'
        ) {
          throw new Error('Unexpected exchange-rate response.');
        }
        payload = { base: 'EUR', quote: 'SEK', rate: sekRate, date: parsed.date };
        break;
      } catch (attemptError) {
        lastError = attemptError;
      }
    }
    if (!payload || typeof payload.rate !== 'number' || typeof payload.date !== 'string') {
      throw lastError;
    }
    const fresh: ExchangeRate = {
      base: 'EUR',
      quote: 'SEK',
      rate: payload.rate,
      rateDate: payload.date,
      fetchedAt: new Date().toISOString(),
      source: 'Frankfurter · ECB reference rate',
    };
    writeCachedRate(fresh);
    return { rate: fresh, stale: false, error: null };
  } catch {
    if (cached) {
      return {
        rate: cached,
        stale: true,
        error: 'The live exchange-rate service could not be reached. Showing the last saved rate.',
      };
    }
    return {
      rate: null,
      stale: false,
      error: 'The SEK exchange rate is unavailable right now. EUR prices are still correct.',
    };
  }
}
