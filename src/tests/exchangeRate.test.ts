import { describe, expect, it } from 'vitest';
import { handleFxRequest } from '../../server/exchangeRate.mjs';

const jsonFetcher = (payload: unknown, status = 200) =>
  (async () =>
    new Response(JSON.stringify(payload), {
      status,
      headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch;

describe('EUR/SEK Preview worker proxy', () => {
  it('returns a validated Frankfurter rate without any secret', async () => {
    const response = await handleFxRequest(
      new Request('https://example.test/api/fx/eur-sek'),
      jsonFetcher({ amount: 1.0, base: 'EUR', date: '2026-12-22', rates: { SEK: 11.2555 } })
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ base: 'EUR', quote: 'SEK', rate: 11.2555, date: '2026-12-22' });
  });

  it('rejects a bad upstream response instead of inventing a rate', async () => {
    const bad = await handleFxRequest(
      new Request('https://example.test/api/fx/eur-sek'),
      jsonFetcher({ base: 'EUR', date: '2026-12-22', rates: { SEK: 0 } })
    );
    expect(bad.status).toBe(502);
    expect((await bad.json()).status).toBe('error');

    const upstreamError = await handleFxRequest(
      new Request('https://example.test/api/fx/eur-sek'),
      jsonFetcher({ error: 'down' }, 503)
    );
    expect(upstreamError.status).toBe(502);

    const notJson = await handleFxRequest(
      new Request('https://example.test/api/fx/eur-sek'),
      (async () => new Response('<html>not json</html>', { status: 200 })) as typeof fetch
    );
    expect(notJson.status).toBe(502);
  });

  it('rejects non-GET methods and network failures clearly', async () => {
    const post = await handleFxRequest(
      new Request('https://example.test/api/fx/eur-sek', { method: 'POST' }),
      jsonFetcher({})
    );
    expect(post.status).toBe(405);

    const failed = await handleFxRequest(
      new Request('https://example.test/api/fx/eur-sek'),
      (async () => {
        throw new Error('network down');
      }) as typeof fetch
    );
    expect(failed.status).toBe(502);
    expect((await failed.json()).status).toBe('error');
  });
});
