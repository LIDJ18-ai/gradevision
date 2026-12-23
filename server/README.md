# Cardmarket actual listings proxy

PokeScan shows the official Cardmarket Price Guide today. That guide is **not** a Lowest Listing.

Actual seller listings need an approved Cardmarket API or approved data provider. The browser never holds credentials. It sends a query to the same-origin route:

```
POST /api/cardmarket/listings
Content-Type: application/json

{"query":{"cardId":"base1-4","cardName":"Charizard","setId":"base1","setName":"Base Set","localId":"4","productId":101,"language":"en","finish":"normal","condition":"NM"}}
```

The server proxy is `server/cardmarketListings.mjs`. `preview-worker.mjs` routes that path to it.

## Environment variables for later

Set these as **server-side secrets** on the hosting environment. Do not use a `VITE_` prefix. Do not put keys in source files, browser code, logs or public files.

| Variable | Required | Purpose |
|---|---|---|
| `CARDMARKET_LISTINGS_API_URL` | Yes for actual listings | Approved provider endpoint. The proxy sends a POST with the listing query JSON. |
| `CARDMARKET_LISTINGS_API_KEY` | Yes for actual listings | Secret key. The proxy sends it as `Authorization: Bearer <key>` to the approved provider. |
| `CARDMARKET_LISTINGS_PROVIDER` | No | Provider name shown in the price section, for example `PkmnPrices` or `ReefAPI`. |

The frontend has only one optional variable:

| Variable | Required | Purpose |
|---|---|---|
| `VITE_LISTING_PROXY_PATH` | No | Same-origin proxy path. Default: `/api/cardmarket/listings`. Never put a key here. |

## Approved provider response shape

The approved provider (or a thin adapter in the proxy) must return JSON. Each listing should use this shape. Extra fields are ignored; invalid rows, non-EUR rows and unknown languages/finishes/conditions are rejected.

```json
{
  "listings": [
    {
      "id": "listing-1",
      "productId": 101,
      "language": "en",
      "finish": "normal",
      "condition": "NM",
      "price": 22,
      "currency": "EUR",
      "quantity": 1,
      "available": true,
      "sellerName": "Seller",
      "sellerCountry": "DE",
      "listingUrl": "https://www.cardmarket.com/..."
    }
  ]
}
```

PokeScan filters the returned rows in this exact order before it sorts by price:

1. Exact Cardmarket product / printing (`productId` must match the verified printing).
2. Selected language.
3. Selected finish (Normal, Holo or Reverse Holo). Finishes are never mixed.
4. Selected condition.
5. Available, positive quantity and valid EUR price.
6. Sort by price, lowest first. Only then show **Lowest Listing**.

If a provider cannot distinguish a specific finish or condition, do not return rows that pretend to match. The Price Guide remains a clearly labelled fallback.

## Access rules

Use an approved API or an approved data provider. Do not add unauthorised scraping or bypass Cardmarket access restrictions. The provider adapter is replaceable; the interface is in `src/lib/priceProviders.ts`.

## Connection status (Diagnostics)

`GET /api/cardmarket/status` returns whether the listings provider is configured. It never returns a key, URL or other secret. The photo scanner shows **Not connected — Price Guide only** when no approved provider is configured.

## Without credentials

The proxy returns HTTP 501 with `status: "not-configured"`. PokeScan keeps working and shows:

- Cardmarket Price Guide – Trend
- Cardmarket Price Guide – Low
- Source and last update time

It does not label a Price Guide value as Lowest Listing.
