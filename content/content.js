/**
 * content.js — Letterboxd Ratings for JustWatch
 *
 * Finds JustWatch poster tiles and puts a Letterboxd rating badge on each movie.
 *
 * Matching, most to least exact:
 *  1. Ask JustWatch's own GraphQL API (the one the site itself uses) what the
 *     tile's URL points to. It answers with the title type (Movie / Show), the
 *     title, original title, year and TMDB id. The background worker then only
 *     accepts a Letterboxd page whose TMDB id is the same film.
 *     Works for every locale (/us/movie/, /de/Film/ …).
 *  2. If that API is unavailable, fall back to the URL slug + poster title,
 *     verified by year instead.
 *
 * Placement: the badge goes inside the tile's `.title-poster` element, which is
 * the poster box itself (position: relative, overflow: hidden), so it can never
 * drift outside the poster whatever the surrounding layout does.
 */

// ── Global guard: suppress "Extension context invalidated" errors ──────────
window.addEventListener("unhandledrejection", (event) => {
  const msg = event.reason?.message ?? String(event.reason ?? "");
  if (
    msg.includes("Extension context invalidated") ||
    msg.includes("Could not establish connection") ||
    msg.includes("receiving end does not exist")
  ) {
    event.preventDefault();
  }
}, { capture: true });

(() => {
  const KEY_ATTR = "lbjwKey";            // host.dataset.lbjwKey = title path being shown
  const JW_GRAPHQL = "https://apis.justwatch.com/graphql";
  const TV_SEGMENTS = new Set(["tv-show", "tv-shows", "serie", "series", "serien", "séries", "show"]);

  let dead = false;

  // ── Settings ────────────────────────────────────────────────────────────

  let settings = {
    enabled:       true,
    showBadge:     true,
    showHoverCard: true,
    minRating:     0,
  };

  chrome.storage.local.get("lbjw_settings", (result) => {
    settings = { ...settings, ...(result?.lbjw_settings ?? {}) };
    applyAllSettings();
    scan();
  });

  chrome.storage.onChanged.addListener((changes) => {
    if (!changes["lbjw_settings"]) return;
    const wasEnabled = settings.enabled;
    settings = { ...settings, ...(changes["lbjw_settings"].newValue ?? {}) };
    applyAllSettings();
    if (settings.enabled && !wasEnabled) scan();
  });

  function badgeVisible(rating) {
    if (!settings.enabled || !settings.showBadge) return false;
    return !(settings.minRating > 0 && rating < settings.minRating);
  }

  function applyAllSettings() {
    document.querySelectorAll(".kym-badge").forEach((badge) => {
      badge.style.display = badgeVisible(parseFloat(badge.dataset.rating ?? "0")) ? "" : "none";
    });
    if (!settings.enabled || !settings.showHoverCard) removeHoverCard();
  }

  // ── Messaging ───────────────────────────────────────────────────────────

  async function msg(payload) {
    if (dead) return null;
    if (!chrome?.runtime?.id) { dead = true; return null; }
    try {
      return await chrome.runtime.sendMessage(payload);
    } catch (err) {
      if (String(err?.message).includes("context invalidated")) dead = true;
      return null;
    }
  }

  // ── Utilities ───────────────────────────────────────────────────────────

  const fmtCount = (n) => {
    if (!n || isNaN(n)) return "";
    if (n >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, "") + "M";
    if (n >= 1e3) return Math.round(n / 1e3) + "K";
    return String(n);
  };
  const fmtR = (r) => Number(r).toFixed(2);
  const tierOf = (r) => (r >= 4 ? "green" : r >= 3 ? "orange" : r >= 2 ? "amber" : "red");
  const esc  = (s) => String(s ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;");

  function starBar(rating) {
    let h = "";
    for (let i = 1; i <= 5; i++) {
      const f = Math.min(1, Math.max(0, rating - (i - 1)));
      const cls = f >= 0.75 ? "full" : f >= 0.25 ? "half" : "empty";
      h += `<span class="kym-star kym-star-${cls}">★</span>`;
    }
    return h;
  }

  /** Runs at most `max` async tasks at once. */
  function limiter(max) {
    let active = 0;
    const queue = [];
    const next = () => {
      if (active >= max || !queue.length) return;
      active++;
      const { fn, resolve, reject } = queue.shift();
      fn().then(resolve, reject).finally(() => { active--; next(); });
    };
    return (fn) => new Promise((resolve, reject) => { queue.push({ fn, resolve, reject }); next(); });
  }

  // ── Title path parsing ──────────────────────────────────────────────────

  /**
   * Parses a JustWatch title link.
   * "/in/movie/race-2007" → { path, segment: "movie", slug: "race-2007" }
   * Only title pages (exactly locale/type/slug) qualify; seasons, providers,
   * lists etc. return null.
   */
  function parseTitlePath(anchor) {
    let url;
    try { url = new URL(anchor.href, location.href); } catch { return null; }
    if (url.hostname !== location.hostname) return null;
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts.length !== 3) return null;
    const [, segment, slug] = parts;
    if (TV_SEGMENTS.has(segment.toLowerCase())) return null;
    return { path: `/${parts.join("/")}`, segment, slug };
  }

  function extractYearFromSlug(slug) {
    const m = slug?.match(/-(\d{4})$/);
    if (m) {
      const yr = parseInt(m[1], 10);
      if (yr >= 1900 && yr <= new Date().getFullYear() + 3) return { year: String(yr), yearFromUrl: true };
    }
    return { year: null, yearFromUrl: false };
  }

  function slugToTitle(slug) {
    return slug
      .replace(/-\d{4}$/, "")
      .split("-")
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(" ");
  }

  function posterTitle(anchor) {
    const alt = anchor.querySelector("img[alt]")?.alt?.trim();
    return alt && alt.length > 1 && alt.length < 200 ? alt : null;
  }

  // ── JustWatch title lookup (exact IDs) ──────────────────────────────────

  const JW_QUERY = `query LbjwTitle($path: String!) {
    urlV2(fullPath: $path) {
      node {
        __typename
        ... on Movie {
          content(country: US, language: "en") {
            title
            originalTitle
            originalReleaseYear
            externalIds { tmdbId imdbId }
          }
        }
      }
    }
  }`;

  const jwLimit = limiter(4);

  /**
   * → { type: "Movie", tmdbId, imdbId, title, originalTitle, year }
   * → { type: "Show" | other }    (not a movie: skip it)
   * → null                        (API failed / unknown URL: use the fallback)
   */
  function resolveJwTitle(path) {
    return jwLimit(async () => {
      try {
        const res = await fetch(JW_GRAPHQL, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ operationName: "LbjwTitle", query: JW_QUERY, variables: { path } }),
          credentials: "omit",
        });
        if (!res.ok) return null;
        const json = await res.json();
        const node = json?.data?.urlV2?.node;
        if (!node) return null;
        if (node.__typename !== "Movie") return { type: node.__typename };
        const c = node.content ?? {};
        return {
          type:   "Movie",
          tmdbId: c.externalIds?.tmdbId ?? null,
          imdbId: c.externalIds?.imdbId ?? null,
          title:  c.title ?? null,
          originalTitle: c.originalTitle ?? null,
          year:   c.originalReleaseYear ? String(c.originalReleaseYear) : null,
        };
      } catch {
        return null;
      }
    });
  }

  // ── Rating lookup (deduplicated per title path) ─────────────────────────

  const ratingByPath = new Map(); // path → Promise<data|null|undefined>
  const failedAt = new Map();     // path → time of the last transient failure
  const RETRY_AFTER_MS = 60_000;

  // Resolves to the rating data, null (no rating to show), or undefined
  // (transient failure, e.g. Letterboxd rate limiting: retried later).
  function getRating(info, anchor) {
    if (!ratingByPath.has(info.path)) {
      const p = lookupRating(info, anchor).catch(() => undefined);
      ratingByPath.set(info.path, p);
      p.then((data) => { if (data === undefined) failedAt.set(info.path, Date.now()); });
    }
    return ratingByPath.get(info.path);
  }

  function retryDue(path) {
    const t = failedAt.get(path);
    if (t === undefined) return true;              // another tile already restarted it
    if (Date.now() - t < RETRY_AFTER_MS) return false;
    failedAt.delete(path);
    ratingByPath.delete(path);
    return true;
  }

  async function lookupRating(info, anchor) {
    const cacheKey = `path:${info.path}`;

    const cached = await msg({ type: "GET_CACHED", cacheKey });
    if (cached?.hit) return cached.data;
    if (dead) return undefined;

    const jw = await resolveJwTitle(info.path);
    if (jw && jw.type !== "Movie") return null; // a show / something else

    // Without the API's answer, only trust links whose path says "movie"
    if (!jw && info.segment.toLowerCase() !== "movie") return undefined;

    const { year: slugYear, yearFromUrl } = extractYearFromSlug(info.slug);
    const res = await msg({
      type:   "GET_RATING",
      cacheKey,
      tmdbId: jw?.tmdbId ?? null,
      imdbId: jw?.imdbId ?? null,
      title:  jw?.title || posterTitle(anchor) || slugToTitle(info.slug),
      originalTitle: jw?.originalTitle ?? null,
      year:   jw?.year ?? slugYear,
      yearFromUrl: jw?.year ? true : yearFromUrl,
      jwSlug: info.slug,
    });
    if (!res?.success) return undefined; // network / rate-limit: retry later
    return res.data;
  }

  // ── Tile discovery ──────────────────────────────────────────────────────

  /** Returns the poster box of a tile link, or null if the link isn't a poster tile. */
  function posterHostOf(anchor) {
    const tp = anchor.querySelector(".title-poster");
    if (tp) return tp;
    // Fallback for layouts without .title-poster: the element wrapping the image
    const pic = anchor.querySelector("picture") ?? anchor.querySelector("img");
    return pic?.parentElement && pic.parentElement !== anchor ? pic.parentElement : null;
  }

  function candidateAnchors() {
    const anchors = new Set();
    document.querySelectorAll(".title-poster").forEach((tp) => {
      const a = tp.closest("a[href]");
      if (a) anchors.add(a);
    });
    document.querySelectorAll('a[href*="/movie/"] img').forEach((img) => {
      const a = img.closest("a[href]");
      if (a) anchors.add(a);
    });
    return anchors;
  }

  function scan() {
    if (!settings.enabled || dead) return;

    for (const anchor of candidateAnchors()) {
      const host = posterHostOf(anchor);
      if (!host) continue;
      const info = parseTitlePath(anchor);
      const current = host.dataset[KEY_ATTR];

      if (!info) {
        // Tile now shows something we don't rate (e.g. reused for a TV show)
        if (current) clearHost(host);
        continue;
      }

      if (current === info.path && host.dataset.lbjwState === "failed") {
        if (!retryDue(info.path)) continue;
      } else if (current === info.path) {
        // Already handled. JustWatch may have re-rendered the poster and
        // dropped our badge: put it back from the in-memory result.
        if (host.dataset.lbjwState === "done" && !host.querySelector(":scope > .kym-badge")) {
          ratingByPath.get(info.path)?.then((data) => {
            if (host.dataset[KEY_ATTR] === info.path) renderBadge(host, data);
          });
        }
        continue;
      }

      // New tile, or a tile JustWatch re-used for a different title
      clearHost(host);
      host.dataset[KEY_ATTR] = info.path;
      host.dataset.lbjwState = "pending";
      io.observe(host);
    }
  }

  function clearHost(host) {
    io.unobserve(host);
    host.querySelector(":scope > .kym-badge")?.remove();
    delete host.dataset[KEY_ATTR];
    delete host.dataset.lbjwState;
  }

  async function processHost(host) {
    const anchor = host.closest("a[href]");
    const info = anchor && parseTitlePath(anchor);
    if (!info || host.dataset[KEY_ATTR] !== info.path) return;

    host.dataset.lbjwState = "loading";
    const data = await getRating(info, anchor);
    if (host.dataset[KEY_ATTR] !== info.path) return; // tile changed meanwhile

    if (data === undefined) {
      host.dataset.lbjwState = "failed"; // scan() retries after RETRY_AFTER_MS
      setTimeout(scheduleScan, RETRY_AFTER_MS + 1000);
      return;
    }
    host.dataset.lbjwState = "done";
    renderBadge(host, data);
  }

  // Process tiles as they approach the viewport
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      io.unobserve(e.target);
      if (settings.enabled) processHost(e.target);
      else { delete e.target.dataset[KEY_ATTR]; delete e.target.dataset.lbjwState; }
    }
  }, { rootMargin: "400px 400px" });

  // ── Badge + hover card ──────────────────────────────────────────────────

  function renderBadge(host, data) {
    host.querySelector(":scope > .kym-badge")?.remove();
    if (!data || data.rating == null || isNaN(data.rating)) return;

    if (getComputedStyle(host).position === "static") host.style.position = "relative";

    const badge = document.createElement("div");
    badge.className = `kym-badge kym-badge-${tierOf(data.rating)}`;
    badge.textContent = fmtR(data.rating);
    badge.dataset.rating = String(data.rating);
    badge.title = "Letterboxd rating: open on Letterboxd";
    badge.setAttribute("role", "link");
    if (!badgeVisible(data.rating)) badge.style.display = "none";

    // The badge sits inside JustWatch's link: keep clicks from navigating JW
    const swallow = (e) => { e.preventDefault(); e.stopPropagation(); };
    badge.addEventListener("pointerdown", (e) => e.stopPropagation());
    badge.addEventListener("click", (e) => {
      swallow(e);
      if (data.url) window.open(data.url, "_blank", "noopener,noreferrer");
    });

    badge.addEventListener("mouseenter", () => showHoverCard(badge, data));
    badge.addEventListener("mouseleave", scheduleHoverCardRemoval);

    host.appendChild(badge);
  }

  let hoverCard = null;
  let hoverTimer = null;

  function removeHoverCard() {
    clearTimeout(hoverTimer);
    hoverCard?.remove();
    hoverCard = null;
  }

  function scheduleHoverCardRemoval() {
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => {
      if (hoverCard && !hoverCard.matches(":hover")) removeHoverCard();
    }, 200);
  }

  function showHoverCard(badge, data) {
    if (!settings.enabled || !settings.showHoverCard) return;
    removeHoverCard();

    const count = fmtCount(data.ratingCount);
    const tier  = tierOf(data.rating);

    const hc = document.createElement("div");
    hc.className = "kym-hover-card";
    hc.innerHTML = `
      <a class="kym-hc-inner" href="${esc(data.url)}" target="_blank" rel="noopener noreferrer">
        <div class="kym-hc-header">
          <span class="kym-hc-title">${esc(data.title ?? "")}</span>
          ${data.year ? `<span class="kym-hc-year">${esc(data.year)}</span>` : ""}
        </div>
        <div class="kym-hc-stats-row">
          <div class="kym-hc-stars">${starBar(data.rating)}</div>
          <span class="kym-hc-score kym-text-${tier}">${fmtR(data.rating)}</span>
          ${count ? `<span class="kym-hc-count">${count} ratings</span>` : ""}
        </div>
        <div class="kym-hc-footer">View on Letterboxd ↗</div>
      </a>`;
    document.body.appendChild(hc);
    hoverCard = hc;

    // Above the badge, or below it when there's no room (e.g. under the header)
    const b = badge.getBoundingClientRect();
    const r = hc.getBoundingClientRect();
    const gap = 8;
    let top = b.top - r.height - gap;
    if (top < gap) top = b.bottom + gap;
    let left = b.right - r.width;
    left = Math.min(Math.max(gap, left), window.innerWidth - r.width - gap);
    hc.style.top  = `${top}px`;
    hc.style.left = `${left}px`;
    requestAnimationFrame(() => hc.classList.add("kym-hover-card-visible"));

    hc.addEventListener("mouseleave", scheduleHoverCardRemoval);
  }

  window.addEventListener("scroll", removeHoverCard, { passive: true, capture: true });

  // ── Observe the SPA ─────────────────────────────────────────────────────

  let scanTimer = null;
  const scheduleScan = () => {
    clearTimeout(scanTimer);
    scanTimer = setTimeout(scan, 250);
  };

  new MutationObserver((mutations) => {
    // Ignore mutations caused only by our own badges
    for (const m of mutations) {
      if (m.type === "attributes") { scheduleScan(); return; }
      for (const n of m.addedNodes) {
        if (!(n instanceof Element) || !n.classList.contains("kym-badge")) { scheduleScan(); return; }
      }
      for (const n of m.removedNodes) {
        if (!(n instanceof Element) || !n.classList.contains("kym-badge")) { scheduleScan(); return; }
      }
    }
  }).observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["href"], // JustWatch re-uses tiles and just swaps the link
  });

  scan();
})();
