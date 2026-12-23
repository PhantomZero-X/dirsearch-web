# Dirsearch Web — browser-only MVP

Unofficial companion website for [maurosoria/dirsearch](https://github.com/maurosoria/dirsearch)
(the Python web path brute-forcer, GPLv2). Live site:
https://phantomzero-x.github.io/dirsearch-web/

## What it does

- **Command builder** — profiles (Polite / Standard / Deep / API hunt), extensions,
  wordlist file or bundled categories, threads, rate cap, delay, timeout, recursion,
  status filters, report format. Generates a shell-quoted `dirsearch` command with
  warnings when the settings would hammer a server, plus a rough request estimate.
- **Wordlist builder** — small starter lists (common / admin / API / sensitive files),
  your own words, prefixes, suffixes, extension variants and `.%EXT%` entries.
  Deduped, capped at 50,000 entries, downloadable as `wordlist.txt`.
- **Results parser** — paste dirsearch console output, a plain URL list, CSV, or a
  JSON report (or open a report file). Filter by status/priority/search, sort,
  see status-class stats, export filtered findings as CSV/JSON.

## What it deliberately does not do

- **No scanning in the browser.** The site sends zero requests to any target.
  GitHub Pages is static hosting; a real scanner needs a server, login,
  domain-ownership verification, and rate limits. That is a later, self-hosted phase.
- No accounts, no uploads, no analytics. Config is saved only in your browser's
  `localStorage`; report files are parsed locally.
- Not affiliated with or endorsed by the dirsearch authors.

## Authorized use only

Only scan systems you own or have explicit permission to test.

## Run locally

```bash
python3 -m http.server 8000
# open http://localhost:8000
```

## Tests

```bash
node tests/logic.test.js
```

Zero dependencies. Plain HTML/CSS/JS (`index.html`, `styles.css`, `logic.js`, `app.js`).
