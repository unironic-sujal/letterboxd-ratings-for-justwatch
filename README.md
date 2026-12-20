# Letterboxd Ratings for JustWatch

A Chrome extension that overlays **Letterboxd community ratings** on every movie tile as you browse [JustWatch](https://www.justwatch.com) — no clicking, no searching, no account needed.

[![Chrome Web Store](https://img.shields.io/chrome-web-store/v/pfmbnbkcoeajoappobofiemogcekmgfl?label=Chrome%20Web%20Store&logo=google-chrome&logoColor=white&color=00e054)](https://chromewebstore.google.com/detail/pfmbnbkcoeajoappobofiemogcekmgfl)
[![Microsoft Edge](https://img.shields.io/badge/Microsoft%20Edge-Add--on-blue?logo=microsoft-edge&logoColor=white&color=0078d4)](https://microsoftedge.microsoft.com/addons/detail/letterboxd-ratings-for-ju/pldpijhajcdofgghmhkdiogggdiccgdi)
![License](https://img.shields.io/badge/license-MIT-00e054)

---

## Features

- **Instant badges** — Color-coded rating pills in the top-right corner of every movie poster (click one to open the film on Letterboxd)
  - 🟢 **Green** — 4.0 and above
  - 🟠 **Orange** — 3.0–3.9
  - 🟡 **Amber** — 2.0–2.9
  - 🔴 **Red** — below 2.0

- **Hover detail card** — Hover any badge to see title, year, star rating, rating count, and a direct Letterboxd link

- **Exact matching** — Each tile is identified through JustWatch's own title data (TMDB ID), and a Letterboxd page is only used when its TMDB ID is the same film. Common names like "Race", "Titanic" or "Obsession" get the right film's rating, or no badge, never a wrong one

- **Every JustWatch locale** — Works on /us/, /uk/, /in/, /de/Film/ and other country sites; TV shows are skipped automatically

- **Min. rating filter** — Slider in the popup to hide badges below a score you set (e.g. only show ≥ 3.5)

- **Smart caching** — Ratings cached locally for 1, 7, or 30 days (your choice). Repeat visits are instant

- **Privacy first** — No account, no tracking, no personal data collected

---

## Screenshots

![Full JustWatch browse grid with rating badges](screenshots/browse-grid.png)

![JustWatch browse page with Letterboxd rating badges on every movie tile](screenshots/browse-with-badges.png)

![Rating badges visible across the JustWatch movie grid](screenshots/justwatch-tiles.png)

---

## Installation

### From Chrome Web Store
[➤ Install from the Chrome Web Store](https://chromewebstore.google.com/detail/pfmbnbkcoeajoappobofiemogcekmgfl)

### From Microsoft Edge Add-ons
[➤ Install from the Microsoft Edge Add-ons Store](https://microsoftedge.microsoft.com/addons/detail/letterboxd-ratings-for-ju/pldpijhajcdofgghmhkdiogggdiccgdi)

### Manual install (developer mode)
1. Download or clone this repo
2. Open Chrome and go to `chrome://extensions`
3. Enable **Developer mode** (top-right toggle)
4. Click **Load unpacked** and select the repo folder

---

## How it works

```
JustWatch page loads
        ↓
Content script finds poster tiles (.title-poster) as they near the viewport
        ↓
Background worker checks local cache
        ↓ (cache miss)
JustWatch's own API: tile URL → Movie/Show, title, year, TMDB ID
        ↓
Candidate Letterboxd slugs: title, title-year, JW slug, title-year±1
        ↓
letterboxd.com/film/{slug}/ accepted only if its TMDB ID matches
        ↓
Result cached locally + badge placed in the poster's top-right corner
```

---

## Project structure

```
letterboxd ratings for JustWatch/
├── manifest.json
├── background/
│   ├── background.js     # Service worker — handles messages, cache TTL
│   ├── letterboxd.js     # Letterboxd film lookup (TMDB-verified) + page parser
│   └── cache.js          # chrome.storage.local TTL wrapper
├── content/
│   └── content.js        # Tile detection, JustWatch title lookup, badge + hover card
├── ui/
│   └── styles.css        # Badge + hover card styles
├── popup/
│   ├── popup.html
│   ├── popup.js
│   └── popup.css
└── icons/
    ├── icon16.png
    ├── icon48.png
    └── icon128.png
```

---

## Settings

| Setting | Description | Default |
|---|---|---|
| Enable extension | Master toggle | On |
| Badge on posters | Show rating pill on tiles | On |
| Hover detail card | Show expanded card on hover | On |
| Cache duration | 1 / 7 / 30 days | 7 days |
| Min. rating filter | Hide badges below this score | Off |

---

## Privacy

This extension does not collect any personal data. It only requests public pages: JustWatch's title API (to identify the movie on each tile), Letterboxd film pages, and, as a fallback, TMDB search. See the full [Privacy Policy](https://gist.github.com/unironic-sujal/6b6e92b7237a58f62cdf75ab24108c2a).

---

## Contributing

Issues and pull requests are welcome! If a movie is showing the wrong rating, please open an issue with:
- The movie name
- The JustWatch URL
- What rating was shown vs. what it should be

---

## License

MIT
