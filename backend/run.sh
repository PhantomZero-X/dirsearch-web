#!/usr/bin/env bash
# Start Dirsearch Web local backend: paste URL, click Run.
set -euo pipefail
cd "$(dirname "$0")/.."

if [ ! -d .venv ]; then
  echo "Creating .venv and installing dirsearch (one time)..."
  python3 -m venv .venv
  .venv/bin/pip install --upgrade pip
  .venv/bin/pip install -r backend/requirements.txt
fi

echo "Open http://127.0.0.1:8000/ and paste a URL you are authorized to test."
exec .venv/bin/python backend/server.py "$@"
