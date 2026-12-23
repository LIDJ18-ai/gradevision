/**
 * Same-origin proxy for the free Frankfurter EUR/SEK reference rate.
 *
 * No key is needed and no secret is stored. The browser calls
 * /api/fx/eur-sek so the deployed Preview does not depend on a cross-origin
 * request. The response is validated before it is returned; failures are
 * explicit and never invent a rate.
 *
 * Frankfurter v1 is used because it is the stable official endpoint and it
 * returns the latest ECB reference date in its `date` field.
 */

const FRANKFURTER_URL = 'https://api.frankfurter.dev/v1/latest?base=EUR&symbols=SEK';
const TIMEOUT_MS = 8000;

function jsonResponse(body, status, cacheControl = 'no-store') {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': cacheControl,
    },
  });
}

export async function handleFxRequest(request, fetcher = fetch) {
  if (request.method !== 'GET') {
    return jsonResponse({ status: 'error', reason: 'Use GET for the EUR/SEK rate.' }, 405);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const upstream = await fetcher(FRANKFURTER_URL, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!upstream.ok) {
      return jsonResponse(
        { status: 'error', reason: `The exchange-rate service returned HTTP ${upstream.status}.` },
        502
      );
    }
    let payload;
    try {
      payload = await upstream.json();
    } catch {
      return jsonResponse({ status: 'error', reason: 'The exchange-rate service sent invalid JSON.' }, 502);
    }
    const rate =
      payload && typeof payload === 'object' && payload.rates && typeof payload.rates === 'object'
        ? payload.rates.SEK
        : payload && typeof payload === 'object'
          ? payload.rate
          : null;
    if (
      !payload ||
      typeof payload !== 'object' ||
      payload.base !== 'EUR' ||
      typeof rate !== 'number' ||
      !Number.isFinite(rate) ||
      rate <= 0 ||
      typeof payload.date !== 'string'
    ) {
      return jsonResponse({ status: 'error', reason: 'The exchange-rate response was not usable.' }, 502);
    }
    return jsonResponse(
      { base: 'EUR', quote: 'SEK', rate, date: payload.date },
      200,
      'public, max-age=1800'
    );
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      return jsonResponse({ status: 'error', reason: 'The exchange-rate request timed out.' }, 504);
    }
    return jsonResponse({ status: 'error', reason: 'The exchange-rate service could not be reached.' }, 502);
  } finally {
    clearTimeout(timer);
  }
}
