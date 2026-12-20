/**
 * letterboxd.js — Find a film on Letterboxd and read its rating
 *
 * Letterboxd puts a Cloudflare challenge in front of /tmdb/{id}, /imdb/{id}
 * and /search/: from an extension those now answer 403 "Just a moment…".
 * Only film pages (letterboxd.com/film/{slug}/) are served. So:
 *
 *  1. Build the slugs Letterboxd would give this film: the title slug, the
 *     title slug with the year ("obsession-2026"), the JustWatch slug, and the
 *     same for the original title.
 *  2. Fetch them in order and accept a page only when it is verifiably the
 *     same film: its data-tmdb-id equals the TMDB id JustWatch gave us, or,
 *     when no id is known, its release year matches.
 *
 * Letterboxd marks duplicate titles with the year, the same way JustWatch
 * does, so the right page is almost always among the first two or three.
 * A film page without an average yet (too few ratings) is returned with
 * rating: null.
 */

const TMDB_API_KEY = "15d2ea6d0dc1d476efbca3eba2b9bbfb";

// Be gentle with Letterboxd: a grid can ask for 40+ films at once
const MAX_CONCURRENT = 4;
let active = 0;
const queue = [];

function limited(fn) {
  return new Promise((resolve, reject) => {
    queue.push({ fn, resolve, reject });
    pump();
  });
}

function pump() {
  if (active >= MAX_CONCURRENT || !queue.length) return;
  active++;
  const { fn, resolve, reject } = queue.shift();
  fn().then(resolve, reject).finally(() => { active--; pump(); });
}

/** "Spider-Man: No Way Home" → "spider-man-no-way-home" (Letterboxd's slug style) */
export function titleToSlug(title) {
  return (title ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/['’`]/g, "")
    .replace(/&/g, " ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

const yearDiff = (a, b) => Math.abs(parseInt(a, 10) - parseInt(b, 10));

/**
 * @param {{tmdbId?: string|null, imdbId?: string|null, title: string,
 *          originalTitle?: string|null, year?: string|null,
 *          yearFromUrl?: boolean, jwSlug?: string|null}} req
 * @returns {Promise<object|null>}
 */
export async function fetchLetterboxdRating(req) {
  let { tmdbId = null, title, originalTitle = null, year = null, yearFromUrl = false, jwSlug = null } = req;

  // Without JustWatch's ids (its API was unreachable), ask TMDB for them
  if (!tmdbId && title) {
    const t = await searchTmdb(title, year, yearFromUrl);
    if (t) {
      tmdbId = String(t.id);
      originalTitle ??= t.original_title;
      year ??= t.release_date?.slice(0, 4) || null;
    }
  }

  const candidates = slugCandidates({ title, originalTitle, year, jwSlug });
  let unverified = null;

  for (const slug of candidates) {
    const film = await fetchFilm(slug);
    if (!film) continue;

    if (tmdbId && film.tmdbId) {
      if (film.tmdbId === String(tmdbId)) return film;
      continue; // a different film with the same name
    }
    // No id to compare: fall back to the year
    if (year && film.year && yearDiff(film.year, year) <= (yearFromUrl ? 0 : 1)) {
      if (!tmdbId) return film;
      unverified ??= film; // page has no tmdb id at all: keep as last resort
    }
  }

  if (unverified) return unverified;
  console.log(`[LB-JW] Not found on Letterboxd: "${title}" (${year ?? "?"}, tmdb=${tmdbId}) tried ${candidates.join(", ")}`);
  return null;
}

/** Likely Letterboxd slugs, most probable first, de-duplicated. */
function slugCandidates({ title, originalTitle, year, jwSlug }) {
  const out = [];
  const add = (s) => { if (s && /^[a-z0-9-]+$/.test(s) && !out.includes(s)) out.push(s); };

  const jwHasYear = jwSlug && /-(19|20)\d{2}$/.test(jwSlug);
  const y = year ? parseInt(year, 10) : null;
  const bases = [...new Set([title, originalTitle].map(titleToSlug).filter(Boolean))];

  for (const base of bases) {
    // JustWatch adds the year exactly when the name is taken, like Letterboxd
    if (jwHasYear && y) { add(`${base}-${y}`); add(base); }
    else { add(base); if (y) add(`${base}-${y}`); }
  }
  if (jwSlug) { add(jwSlug); add(jwSlug.replace(/-\d{4}$/, "")); }
  // Letterboxd dates films by first release (often a festival the year
  // before), so its year can be one off from JustWatch's
  if (y) for (const base of bases) { add(`${base}-${y - 1}`); add(`${base}-${y + 1}`); }
  return out.slice(0, 7);
}

/** TMDB movie search → best result, or null. Only used when JustWatch's ids are missing. */
async function searchTmdb(title, year, strictYear) {
  try {
    const params = new URLSearchParams({ api_key: TMDB_API_KEY, query: title, include_adult: "false" });
    const res = await fetch(`https://api.themoviedb.org/3/search/movie?${params}`);
    if (!res.ok) return null;
    const { results = [] } = await res.json();

    const norm = (s) => (s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
    const want = norm(title);
    let pool = results.filter((m) => norm(m.title) === want || norm(m.original_title) === want);
    if (year) {
      const tol = strictYear ? 0 : 1;
      pool = pool.filter((m) => m.release_date && yearDiff(m.release_date.slice(0, 4), year) <= tol);
    }
    if (!pool.length) return null; // not confident: rely on year checks instead
    pool.sort((a, b) => (b.vote_count || 0) - (a.vote_count || 0));
    return pool[0];
  } catch (err) {
    console.warn("[LB-JW] TMDB lookup failed:", err.message);
    return null;
  }
}

/**
 * Fetches letterboxd.com/film/{slug}/.
 * → parsed film, or null if there's no such page.
 * Throws when Letterboxd refuses (rate limit / challenge), so nothing is cached.
 */
function fetchFilm(slug) {
  return limited(async () => {
    const res = await fetch(`https://letterboxd.com/film/${slug}/`, { credentials: "omit" });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Letterboxd HTTP ${res.status}`);

    const finalSlug = res.url.match(/letterboxd\.com\/film\/([^/?#]+)/)?.[1];
    if (!finalSlug) return null;
    return parseFilmPage(await res.text(), finalSlug);
  });
}

function parseFilmPage(html, slug) {
  let rating = null;
  let ratingCount = null;
  let name = null;

  for (const m of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const json = JSON.parse(
        m[1].trim().replace(/^\/\*\s*<!\[CDATA\[\s*\*\//, "").replace(/\/\*\s*\]\]>\s*\*\/$/, "").trim()
      );
      for (const entry of Array.isArray(json) ? json : [json]) {
        name ??= entry.name ?? null;
        if (entry.aggregateRating) {
          const v = parseFloat(entry.aggregateRating.ratingValue);
          const c = parseInt(entry.aggregateRating.ratingCount, 10);
          if (!isNaN(v)) rating = v;
          if (!isNaN(c)) ratingCount = c;
        }
      }
    } catch { /* malformed JSON-LD */ }
  }

  if (rating == null) {
    const meta = html.match(/<meta[^>]+name=["']twitter:data2["'][^>]+content=["']([\d.]+)\s+out\s+of\s+5["']/i);
    if (meta) rating = parseFloat(meta[1]);
  }

  const og = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']*)["']/i)?.[1];
  const year =
    og?.match(/\((\d{4})\)\s*$/)?.[1] ??
    html.match(/class=["'](?:releaseyear|releasedate)["'][^>]*>\s*<a[^>]*>(\d{4})</i)?.[1] ??
    html.match(/href=["']\/films\/year\/(\d{4})\//)?.[1] ??
    null;

  const tmdbId = html.match(/data-tmdb-id=["'](\d+)["']/)?.[1] ?? null;
  const title = decodeEntities(name ?? og?.replace(/\s*\(\d{4}\)\s*$/, "") ?? slug);

  return {
    rating: rating == null || isNaN(rating) ? null : Math.round(rating * 100) / 100,
    ratingCount,
    title,
    year,
    tmdbId,
    slug,
    url: `https://letterboxd.com/film/${slug}/`,
  };
}

function decodeEntities(s) {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}
