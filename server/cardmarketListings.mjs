/**
 * Server-side proxy for an approved Cardmarket listings provider.
 *
 * Secrets stay in Worker environment variables. The browser calls only
 * /api/cardmarket/listings and never receives an API key.
 *
 * Required environment variables (later, when a provider is chosen):
 *   CARDMARKET_LISTINGS_API_URL   Approved provider endpoint that returns JSON.
 *   CARDMARKET_LISTINGS_API_KEY   Secret API key. Save it as a server secret only.
 * Optional:
 *   CARDMARKET_LISTINGS_PROVIDER  Display name, for example "PkmnPrices" or "ReefAPI".
 *
 * Without the URL and key this handler returns HTTP 501 with status
 * "not-configured". PokeScan then falls back to the Cardmarket Price Guide.
 */

const TIMEOUT_MS = 3500;

function jsonResponse(body, status) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function validQuery(value) {
  if (!value || typeof value !== 'object') return false;
  return (
    typeof value.cardId === 'string' &&
    typeof value.cardName === 'string' &&
    typeof value.language === 'string' &&
    typeof value.finish === 'string' &&
    typeof value.condition === 'string'
  );
}

/**
 * Read-only connection state for Diagnostics. It never returns a key, URL or
 * any other secret; only whether the listings provider is configured.
 */
export function handleCardmarketStatusRequest(request, env = {}) {
  if (request.method !== 'GET') {
    return jsonResponse({ status: 'error', reason: 'Use GET for the Cardmarket connection status.' }, 405);
  }
  const apiKey = typeof env.CARDMARKET_LISTINGS_API_KEY === 'string' ? env.CARDMARKET_LISTINGS_API_KEY.trim() : '';
  const apiUrl = typeof env.CARDMARKET_LISTINGS_API_URL === 'string' ? env.CARDMARKET_LISTINGS_API_URL.trim() : '';
  const configured = Boolean(apiKey && apiUrl);
  const provider = typeof env.CARDMARKET_LISTINGS_PROVIDER === 'string' && env.CARDMARKET_LISTINGS_PROVIDER.trim()
    ? env.CARDMARKET_LISTINGS_PROVIDER.trim()
    : null;
  return jsonResponse(
    {
      status: 'ok',
      listingsConfigured: configured,
      provider: configured ? provider || 'Approved listings provider' : null,
      mode: configured ? 'listings+price-guide' : 'price-guide-only',
      priceGuideSource: 'Cardmarket official public Price Guide',
    },
    200
  );
}

export async function handleListingsRequest(request, env = {}, fetcher = fetch) {
  if (request.method !== 'POST') {
    return jsonResponse({ status: 'error', reason: 'Use POST with a listing query.' }, 405);
  }
  const apiKey = typeof env.CARDMARKET_LISTINGS_API_KEY === 'string' ? env.CARDMARKET_LISTINGS_API_KEY.trim() : '';
  const apiUrl = typeof env.CARDMARKET_LISTINGS_API_URL === 'string' ? env.CARDMARKET_LISTINGS_API_URL.trim() : '';
  if (!apiKey || !apiUrl) {
    return jsonResponse(
      {
        status: 'not-configured',
        reason:
          'Actual Cardmarket listings are not configured. Add CARDMARKET_LISTINGS_API_URL and CARDMARKET_LISTINGS_API_KEY as server secrets.',
      },
      501
    );
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ status: 'error', reason: 'The request body is not valid JSON.' }, 400);
  }
  if (!body || !validQuery(body.query)) {
    return jsonResponse({ status: 'error', reason: 'The listing query is incomplete.' }, 400);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const upstream = await fetcher(apiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ query: body.query }),
      signal: controller.signal,
    });
    if (!upstream.ok) {
      return jsonResponse(
        {
          status: upstream.status === 429 ? 'error' : 'unavailable',
          reason:
            upstream.status === 429
              ? 'The listings provider is rate limited.'
              : `The listings provider returned HTTP ${upstream.status}.`,
        },
        upstream.status === 429 ? 429 : 502
      );
    }
    let payload;
    try {
      payload = await upstream.json();
    } catch {
      return jsonResponse({ status: 'error', reason: 'The listings provider sent invalid JSON.' }, 502);
    }
    if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
      if (payload.status === 'not-configured') {
        return jsonResponse({ status: 'not-configured', reason: 'The listings provider is not configured.' }, 501);
      }
      const raw = Array.isArray(payload.listings)
        ? payload.listings
        : Array.isArray(payload.data)
          ? payload.data
          : null;
      if (raw == null) {
        return jsonResponse({ status: 'error', reason: 'The listings provider response did not contain listings.' }, 502);
      }
      return jsonResponse(
        {
          status: raw.length === 0 ? 'no-listings' : 'ready',
          provider: env.CARDMARKET_LISTINGS_PROVIDER || 'Approved listings provider',
          listings: raw,
        },
        200
      );
    }
    if (Array.isArray(payload)) {
      return jsonResponse(
        {
          status: payload.length === 0 ? 'no-listings' : 'ready',
          provider: env.CARDMARKET_LISTINGS_PROVIDER || 'Approved listings provider',
          listings: payload,
        },
        200
      );
    }
    return jsonResponse({ status: 'error', reason: 'The listings provider response was not usable.' }, 502);
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      return jsonResponse({ status: 'error', reason: 'The listings request timed out.' }, 504);
    }
    return jsonResponse({ status: 'unavailable', reason: 'The listings provider could not be reached.' }, 502);
  } finally {
    clearTimeout(timer);
  }
}
