/**
 * background.js — Service Worker (Chrome MV3)
 *
 * Handles all Letterboxd/TMDB network requests for the content script.
 *
 * Messages:
 *   { type: "GET_CACHED", cacheKey }
 *     → { hit: boolean, data: RatingResult|null }
 *   { type: "GET_RATING", cacheKey, tmdbId, imdbId, title, originalTitle, year, yearFromUrl, jwSlug }
 *     → { success: true, data: RatingResult|null } | { success: false, error }
 *
 * RatingResult: { rating: number|null, ratingCount, title, year, tmdbId, slug, url }
 */

import { fetchLetterboxdRating } from "./letterboxd.js";
import { getCached, setCached, purgeLegacyCache } from "./cache.js";

const SETTINGS_KEY = "lbjw_settings";

chrome.runtime.onInstalled.addListener(() => {
  purgeLegacyCache().catch(() => {});
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "GET_CACHED") {
    cacheTtlMs()
      .then((ttl) => getCached(message.cacheKey, ttl))
      .then(sendResponse, () => sendResponse({ hit: false, data: null }));
    return true;
  }

  if (message?.type === "GET_RATING") {
    handleGetRating(message)
      .then((data) => sendResponse({ success: true, data }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  return false;
});

async function cacheTtlMs() {
  const result = await chrome.storage.local.get(SETTINGS_KEY);
  const days = result[SETTINGS_KEY]?.cacheDurationDays ?? 7;
  return days * 24 * 60 * 60 * 1000;
}

// Several tiles for the same film may ask at once: share one lookup
const inFlight = new Map();

async function handleGetRating(req) {
  const { cacheKey } = req;
  if (!cacheKey) throw new Error("missing cacheKey");

  const cached = await getCached(cacheKey, await cacheTtlMs());
  if (cached.hit) return cached.data;

  if (!inFlight.has(cacheKey)) {
    const p = (async () => {
      console.log(`[LB-JW] Fetching "${req.title}" (tmdb=${req.tmdbId}, imdb=${req.imdbId}, slug=${req.jwSlug}, year=${req.year})`);
      // Throws on network errors / rate limiting → nothing is cached, retried later
      const result = await fetchLetterboxdRating(req);
      await setCached(cacheKey, result);
      return result;
    })().finally(() => inFlight.delete(cacheKey));
    inFlight.set(cacheKey, p);
  }
  return inFlight.get(cacheKey);
}
