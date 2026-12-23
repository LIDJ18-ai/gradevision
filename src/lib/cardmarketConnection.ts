/**
 * Read-only connection state for the server-side Cardmarket listings adapter.
 * It never contains or requests credentials. Without approved provider secrets
 * the listings side stays visibly "not connected" and PokeScan shows only the
 * clearly labelled Cardmarket Price Guide.
 */
export const CARDMARKET_STATUS_ENDPOINT = '/api/cardmarket/status';

export interface CardmarketConnectionStatus {
  listingsConfigured: boolean;
  provider: string | null;
  mode: 'listings+price-guide' | 'price-guide-only';
  message: string;
  checked: boolean;
}

export const CARDMARKET_NOT_CONNECTED_MESSAGE =
  'Actual Cardmarket listings are not connected. No approved listings provider credentials are configured. PokeScan shows only the clearly labelled Cardmarket Price Guide, which is not a Lowest Listing.';

export function notConnectedCardmarketStatus(): CardmarketConnectionStatus {
  return {
    listingsConfigured: false,
    provider: null,
    mode: 'price-guide-only',
    message: CARDMARKET_NOT_CONNECTED_MESSAGE,
    checked: false,
  };
}

export async function fetchCardmarketConnectionStatus(
  fetcher: typeof fetch | null = typeof fetch === 'function' ? fetch : null
): Promise<CardmarketConnectionStatus> {
  if (!fetcher) return notConnectedCardmarketStatus();
  try {
    const response = await fetcher(CARDMARKET_STATUS_ENDPOINT, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      credentials: 'same-origin',
    });
    if (!response.ok) return notConnectedCardmarketStatus();
    const contentType = response.headers.get('content-type') ?? '';
    if (!contentType.toLowerCase().includes('json')) return notConnectedCardmarketStatus();
    const body = (await response.json()) as Record<string, unknown>;
    const listingsConfigured = body.listingsConfigured === true;
    if (!listingsConfigured) {
      return { ...notConnectedCardmarketStatus(), checked: true };
    }
    const provider = typeof body.provider === 'string' && body.provider ? body.provider : 'Approved listings provider';
    return {
      listingsConfigured: true,
      provider,
      mode: 'listings+price-guide',
      message: `Actual Cardmarket listings are connected through ${provider}. Price Guide values stay separate from live listings.`,
      checked: true,
    };
  } catch {
    return notConnectedCardmarketStatus();
  }
}
