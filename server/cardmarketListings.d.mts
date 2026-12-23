export function handleCardmarketStatusRequest(
  request: Request,
  env?: Record<string, string | undefined>
): Response;

export function handleListingsRequest(
  request: Request,
  env?: Record<string, string | undefined>,
  fetcher?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
): Promise<Response>;
