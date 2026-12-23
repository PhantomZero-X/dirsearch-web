@echo off
rem Start Dirsearch Web local backend: paste URL, click Run.
cd /d "%~dp0.."
if not exist .venv (
  echo Creating .venv and installing dirsearch ^(one time^)...
  py -m venv .venv || python -m venv .venv
  .venv\Scripts\pip install --upgrade pip
  .venv\Scripts\pip install -r backend\requirements.txt
)
echo Open http://127.0.0.1:8000/ and paste a URL you are authorized to test.
.venv\Scripts\python backend\server.py %*
