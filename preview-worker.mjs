import { handleListingsRequest } from './server/cardmarketListings.mjs';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api/cardmarket/listings') {
      return handleListingsRequest(request, env);
    }
    return env.ASSETS.fetch(request);
  },
};
