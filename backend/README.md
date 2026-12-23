# Dirsearch Web — local backend

Paste a URL, click **Run**, watch dirsearch findings live. The scan executes
on **your machine**, not on GitHub Pages and not on some public server.

## Quick start (Linux / macOS)

```bash
git clone https://github.com/PhantomZero-X/dirsearch-web.git
cd dirsearch-web
bash backend/run.sh
# open http://127.0.0.1:8000/
```

First run creates `.venv` and installs dirsearch from upstream
([maurosoria/dirsearch](https://github.com/maurosoria/dirsearch), GPLv2).
The backend itself is Python 3.11+ standard library only.

Windows: `backend\run.bat` (needs Python 3.11+ from python.org).

## Docker

```bash
# edit docker-compose.yml first: set DIRSEARCH_WEB_TOKEN to a long random value
docker compose up --build
# open http://127.0.0.1:8000/ and paste the token into the Run panel
```

The compose file maps the port to host loopback only. Keep it that way.

## How it works

- `backend/server.py` serves the website and a small JSON API:
  `GET /api/health`, `POST /api/scans`, `GET /api/scans/:id`,
  `POST /api/scans/:id/stop`, `GET /api/scans`.
- A scan spawns dirsearch as a subprocess with a validated argv list
  (never a shell), parses findings live, and merges the JSON report at the end.
- Jobs and reports persist under `backend/data/<job-id>/`.
- The Run panel reuses your command-builder settings (extensions, threads,
  rate cap, recursion, status filters) and can scan with the wordlist you
  generated in step 02, or dirsearch's bundled dictionary.

## Safety rails (do not remove them)

- Binds `127.0.0.1` by default; a non-loopback bind **refuses to start**
  without `DIRSEARCH_WEB_TOKEN`.
- One scan at a time; caps: threads ≤ 50, rate ≤ 200/s, depth ≤ 5,
  wordlist ≤ 50,000 entries, runtime ≤ 30 min.
- Target must be http/https, no embedded credentials, cloud metadata and
  link-local addresses are always blocked.
- The API requires an explicit `authorized: true` confirmation.
- Localhost/private targets are allowed in local mode so you can test your
  own lab — that is exactly why this must never be exposed publicly as-is.

Only scan systems you own or have explicit permission to test.

## Options

```bash
.venv/bin/python backend/server.py --host 127.0.0.1 --port 8000
DIRSEARCH_WEB_TOKEN='long-random-token' .venv/bin/python backend/server.py
DIRSEARCH_CMD=/path/to/dirsearch .venv/bin/python backend/server.py
```

## Tests

```bash
python3 -m unittest discover -s backend/tests -v
```
