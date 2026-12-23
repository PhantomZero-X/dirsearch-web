# Dirsearch Web — paste URL, click Run

Unofficial companion website for [maurosoria/dirsearch](https://github.com/maurosoria/dirsearch)
(the Python web path brute-forcer, GPLv2). Live site:
https://phantomzero-x.github.io/dirsearch-web/

## Run a scan from the website (local backend)

```bash
git clone https://github.com/PhantomZero-X/dirsearch-web.git
cd dirsearch-web
bash backend/run.sh
# open http://127.0.0.1:8000/ , paste a URL, click Run
```

Windows: `backend\run.bat`. Docker: see [backend/README.md](backend/README.md).

The scan executes on **your machine**. The public GitHub Pages copy cannot
scan anything by itself — GitHub Pages is static hosting, and a public
scan-anyone service would be an abuse magnet. The backend binds loopback by
default, refuses non-loopback binds without a token, caps
threads/rate/depth/wordlist/runtime, blocks cloud metadata targets, and
requires an explicit authorized-target confirmation per scan.

## Browser tools (no backend needed)

- **Command builder** — profiles, extensions, wordlist/categories, threads,
  rate cap, recursion, status filters, shell-quoted `dirsearch` command.
- **Wordlist builder** — starter lists + your words, prefixes/suffixes,
  extension variants, dedupe, download. The Run panel can scan with it.
- **Results parser** — paste console output, plain URLs, CSV, or JSON;
  filter, sort, triage by priority, export CSV/JSON.

Config lives in `localStorage`; report files parse locally. The only network
calls the page makes are to the same-origin local backend API (`/api/...`)
when you run it yourself.

## Authorized use only

Only scan systems you own or have explicit permission to test.

## Tests

```bash
node tests/logic.test.js
python3 -m unittest discover -s backend/tests -v
```

Frontend is zero-dependency HTML/CSS/JS; the backend is Python 3.11+
standard library only, with dirsearch as its single dependency.
