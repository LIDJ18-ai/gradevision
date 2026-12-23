import { handleCardmarketStatusRequest, handleListingsRequest } from './server/cardmarketListings.mjs';
import { handleFxRequest } from './server/exchangeRate.mjs';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api/cardmarket/listings') {
      return handleListingsRequest(request, env);
    }
    if (url.pathname === '/api/cardmarket/status') {
      return handleCardmarketStatusRequest(request, env);
    }
    if (url.pathname === '/api/fx/eur-sek') {
      return handleFxRequest(request);
    }
    return env.ASSETS.fetch(request);
  },
};
