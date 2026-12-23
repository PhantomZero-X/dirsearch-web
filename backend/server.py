#!/usr/bin/env python3
"""Dirsearch Web local backend.

Serves the static website and runs dirsearch on THIS machine when the user
pastes a URL and clicks Run. Standard library only; the only external
dependency is dirsearch itself (see requirements.txt).

Safety defaults:
- binds to 127.0.0.1 unless told otherwise
- refuses a non-loopback bind without DIRSEARCH_WEB_TOKEN set
- one scan at a time, hard caps on threads/rate/time/wordlist size
- arguments are validated and passed as an argv list (never a shell)
- cloud metadata endpoints are always blocked as targets
- the request must explicitly confirm authorization to test the target
"""
from __future__ import annotations

import argparse
import hmac
import ipaddress
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlparse

ROOT = Path(__file__).resolve().parent.parent
BACKEND_DIR = Path(__file__).resolve().parent
MAX_BODY = 2 * 1024 * 1024
MAX_WORDLIST_ENTRIES = 50_000
BLOCKED_HOSTS = {
    "metadata.google.internal",
    "metadata",
    "169.254.169.254",
    "169.254.170.2",
    "fd00:ec2::254",
}
STATIC_FILES = {
    "index.html", "styles.css", "app.js", "logic.js", "icon.svg",
    "manifest.webmanifest", "robots.txt", "sitemap.xml", "404.html",
}
MIME = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".svg": "image/svg+xml",
    ".txt": "text/plain; charset=utf-8",
    ".xml": "application/xml; charset=utf-8",
    ".webmanifest": "application/manifest+json",
}

FINDING_RE = re.compile(
    r"^(?:\[\d{1,2}:\d{2}:\d{2}\]\s*)?(\d{3})\s*-\s*([\d.]+\s*(?:B|KB|MB|GB)?)\s*-\s*(\S+)(?:\s*->\s*(\S+))?",
    re.IGNORECASE,
)
ANSI_RE = re.compile(r"\x1b\[[0-9;]*m")


class ValidationError(ValueError):
    pass


def parse_size(value):
    if value is None or value == "":
        return None
    if isinstance(value, (int, float)):
        return int(value)
    m = re.match(r"^([\d.]+)\s*(B|KB|MB|GB|K|M|G)?$", str(value).strip(), re.IGNORECASE)
    if not m:
        return None
    mult = {"B": 1, "K": 1024, "KB": 1024, "M": 1024**2, "MB": 1024**2,
            "G": 1024**3, "GB": 1024**3}
    return int(float(m.group(1)) * mult[(m.group(2) or "B").upper()])


def priority_for(path: str, status) -> str:
    p = (path or "").lower()
    if re.search(r"(\.env|\.git|backup|\.sql|\.zip|config|phpinfo|server-status|database|dump)", p) and status != 404:
        return "high"
    if re.search(r"(admin|login|dashboard|panel|phpmyadmin|swagger|graphql|actuator|debug|internal|private)", p) \
            and status in (200, 301, 302, 401, 403):
        return "medium"
    if status == 200:
        return "medium"
    if status in (401, 403, 500):
        return "low"
    return "info"


def normalize_finding(url: str, status, size=None, redirect: str = "") -> dict:
    path = url
    try:
        parsed = urlparse(url)
        if parsed.scheme in ("http", "https"):
            path = parsed.path or "/"
    except ValueError:
        pass
    if not path.startswith("/"):
        path = "/" + path
    status_int = int(status) if status is not None and str(status).isdigit() else None
    return {
        "url": url,
        "path": path,
        "status": status_int,
        "size": parse_size(size),
        "redirect": redirect or "",
        "priority": priority_for(path, status_int),
    }


def parse_finding_line(line: str):
    clean = ANSI_RE.sub("", line).strip()
    m = FINDING_RE.match(clean)
    if not m:
        return None
    target = m.group(3)
    if not (target.startswith("/") or target.lower().startswith(("http://", "https://"))):
        return None
    return normalize_finding(target, m.group(1), m.group(2), m.group(4) or "")


def is_blocked_host(hostname: str) -> bool:
    host = (hostname or "").strip().lower().rstrip(".")
    if host in BLOCKED_HOSTS:
        return True
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return False
    # Link-local includes cloud metadata ranges; never a legitimate scan target.
    return ip.is_link_local or ip.is_multicast or ip.is_unspecified


def valid_status_spec(spec: str) -> bool:
    if not spec:
        return True
    for part in spec.split(","):
        p = part.strip()
        if re.fullmatch(r"\d{3}", p):
            if not 100 <= int(p) <= 599:
                return False
        else:
            m = re.fullmatch(r"(\d{3})-(\d{3})", p)
            if not m or not (100 <= int(m.group(1)) <= int(m.group(2)) <= 599):
                return False
    return True


def clamp(value, fallback, low, high):
    try:
        n = float(value)
    except (TypeError, ValueError):
        return fallback
    return max(low, min(high, n))


def validate_scan_request(data: dict) -> dict:
    if not isinstance(data, dict):
        raise ValidationError("Request body must be a JSON object.")
    if data.get("authorized") is not True:
        raise ValidationError(
            "Confirm you own this target or are authorized to test it. No confirmation, no scan."
        )
    raw_target = str(data.get("target") or "").strip()
    if not raw_target or any(ch.isspace() for ch in raw_target):
        raise ValidationError("Enter a target URL without spaces.")
    if not re.match(r"^[a-z][a-z0-9+.-]*://", raw_target, re.IGNORECASE):
        raw_target = "https://" + raw_target
    parsed = urlparse(raw_target)
    if parsed.scheme not in ("http", "https"):
        raise ValidationError("Only http:// and https:// targets are supported.")
    if not parsed.hostname or ("." not in parsed.hostname and parsed.hostname != "localhost"):
        raise ValidationError("Enter a full hostname, for example https://example.com")
    if parsed.username or parsed.password:
        raise ValidationError("Remove credentials from the URL.")
    if is_blocked_host(parsed.hostname):
        raise ValidationError("That target is a blocked metadata/link-local address.")
    try:
        _ = parsed.port
    except ValueError:
        raise ValidationError("Target port is invalid.")
    target = parsed._replace(fragment="").geturl()

    extensions = []
    for ext in data.get("extensions") or []:
        e = str(ext).strip().lstrip(".").lower()
        if e and e not in extensions:
            if not re.fullmatch(r"[a-z0-9][a-z0-9_-]*", e):
                raise ValidationError(f"Invalid extension: {ext!r}")
            extensions.append(e)
    if len(extensions) > 20:
        raise ValidationError("Too many extensions (max 20).")

    include_status = str(data.get("includeStatus") or "").strip()
    exclude_status = str(data.get("excludeStatus") or "").strip()
    if not valid_status_spec(include_status):
        raise ValidationError("Include-status must look like 200,301,403 or 200-299.")
    if not valid_status_spec(exclude_status):
        raise ValidationError("Exclude-status must look like 404,500-599.")

    categories = []
    for cat in re.split(r"[\s,]+", str(data.get("wordlistCategories") or "")):
        c = cat.strip().lower()
        if c and c not in categories:
            if not re.fullmatch(r"[a-z0-9_-]+", c):
                raise ValidationError(f"Invalid wordlist category: {cat!r}")
            categories.append(c)
    if len(categories) > 5:
        raise ValidationError("Too many wordlist categories (max 5).")

    wordlist_entries = None
    if data.get("wordlistText") is not None:
        text = str(data.get("wordlistText") or "")
        if len(text) > 1_500_000:
            raise ValidationError("Wordlist text is too large.")
        entries, seen = [], set()
        for line in text.splitlines():
            entry = line.strip().lstrip("/")
            if not entry:
                continue
            if len(entry) > 512 or any(ch.isspace() or ord(ch) < 32 for ch in entry):
                raise ValidationError(f"Invalid wordlist entry: {entry[:60]!r}")
            if entry not in seen:
                seen.add(entry)
                entries.append(entry)
        if not entries:
            raise ValidationError("Generated wordlist is empty.")
        if len(entries) > MAX_WORDLIST_ENTRIES:
            raise ValidationError(f"Wordlist too large (max {MAX_WORDLIST_ENTRIES:,} entries).")
        wordlist_entries = entries

    return {
        "target": target,
        "host": parsed.hostname,
        "extensions": extensions,
        "threads": int(clamp(data.get("threads"), 20, 1, 50)),
        "maxRate": int(clamp(data.get("maxRate"), 50, 0, 200)),
        "delay": clamp(data.get("delay"), 0, 0, 5),
        "timeout": clamp(data.get("timeout"), 10, 1, 60),
        "recursive": bool(data.get("recursive")),
        "depth": int(clamp(data.get("depth"), 2, 1, 5)),
        "followRedirects": bool(data.get("followRedirects")),
        "forceExtensions": bool(data.get("forceExtensions")),
        "randomAgent": bool(data.get("randomAgent")),
        "crawl": bool(data.get("crawl")),
        "findBackup": bool(data.get("findBackup")),
        "includeStatus": include_status,
        "excludeStatus": exclude_status,
        "wordlistCategories": categories,
        "wordlistEntries": wordlist_entries,
        "maxRuntime": int(clamp(data.get("maxRuntime"), 900, 60, 1800)),
    }


def find_dirsearch(explicit: str | None = None):
    """Return argv prefix for dirsearch, or None if it is not installed."""
    candidates = []
    if explicit:
        candidates.append([explicit])
    env_cmd = os.environ.get("DIRSEARCH_CMD")
    if env_cmd:
        candidates.append([env_cmd])
    found = shutil.which("dirsearch")
    if found:
        candidates.append([found])
    # Same-environment module install (pip install dirsearch).
    candidates.append([sys.executable, "-m", "dirsearch"])
    for argv in candidates:
        try:
            result = subprocess.run(
                argv + ["--version"], capture_output=True, text=True, timeout=10,
            )
        except (OSError, subprocess.TimeoutExpired):
            continue
        if result.returncode == 0:
            version = (result.stdout or result.stderr).strip().splitlines()[0] if (result.stdout or result.stderr).strip() else "dirsearch"
            return argv, version
    return None, None


def build_argv(prefix: list, config: dict, wordlist_path: Path | None, report_path: Path) -> list:
    argv = list(prefix) + [
        "-u", config["target"],
        "--no-color",
        "--full-url",
        "-t", str(config["threads"]),
        "--timeout=" + str(config["timeout"]),
        "-O", "json",
        "-o", str(report_path),
    ]
    if config["extensions"]:
        argv += ["-e", ",".join(config["extensions"])]
        if config["forceExtensions"]:
            argv.append("-f")
    if wordlist_path is not None:
        argv += ["-w", str(wordlist_path)]
    elif config["wordlistCategories"]:
        argv.append("--wordlist-categories=" + ",".join(config["wordlistCategories"]))
    if config["delay"] > 0:
        argv.append("--delay=" + str(config["delay"]))
    if config["maxRate"] > 0:
        argv.append("--max-rate=" + str(config["maxRate"]))
    if config["recursive"]:
        argv += ["-r", "--max-recursion-depth=" + str(config["depth"])]
    if config["followRedirects"]:
        argv.append("-F")
    if config["randomAgent"]:
        argv.append("--random-agent")
    if config["includeStatus"]:
        argv += ["-i", config["includeStatus"]]
    if config["excludeStatus"]:
        argv += ["-x", config["excludeStatus"]]
    if config["crawl"]:
        argv.append("--crawl")
    if config["findBackup"]:
        argv.append("--find-backup")
    return argv



def sanitize_proxy_env(env: dict) -> dict:
    """Drop NO_PROXY entries httpx cannot parse (IPv6 literals).

    dirsearch builds httpx mounts from proxy env vars; a NO_PROXY like
    "localhost,[::1]" crashes it with InvalidURL before any request.
    Keep hostname/IPv4/domain entries, drop IPv6 literals.
    """
    cleaned = dict(env)
    for key in ("NO_PROXY", "no_proxy"):
        if key not in cleaned:
            continue
        kept = []
        for entry in cleaned[key].split(","):
            item = entry.strip()
            if not item or "[" in item or "]" in item or item.count(":") > 1:
                continue
            kept.append(item)
        cleaned[key] = ",".join(kept)
    return cleaned

class JobManager:
    def __init__(self, data_dir: Path, dirsearch_prefix, dirsearch_version):
        self.data_dir = data_dir
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.prefix = dirsearch_prefix
        self.version = dirsearch_version
        self.lock = threading.Lock()
        self.jobs: dict[str, dict] = {}
        self.processes: dict[str, subprocess.Popen] = {}
        self._load_history()

    def _load_history(self):
        for job_file in sorted(self.data_dir.glob("*/job.json")):
            try:
                job = json.loads(job_file.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                continue
            if job.get("status") in ("queued", "running", "stopping"):
                job["status"] = "interrupted"
                job["error"] = "Backend restarted while this scan was running."
            self.jobs[job["id"]] = job

    def _persist(self, job: dict):
        job_dir = self.data_dir / job["id"]
        job_dir.mkdir(parents=True, exist_ok=True)
        tmp = job_dir / "job.json.tmp"
        tmp.write_text(json.dumps(job, indent=2), encoding="utf-8")
        tmp.replace(job_dir / "job.json")

    def public(self, job: dict) -> dict:
        elapsed = None
        if job.get("startedAt"):
            end = job.get("finishedAt") or time.time()
            elapsed = round(end - job["startedAt"], 1)
        return {**job, "elapsedSeconds": elapsed, "findingCount": len(job.get("findings", []))}

    def list_jobs(self):
        with self.lock:
            jobs = sorted(self.jobs.values(), key=lambda j: j.get("createdAt", 0), reverse=True)
            return [self.public(j) for j in jobs[:20]]

    def get(self, job_id: str):
        with self.lock:
            job = self.jobs.get(job_id)
            return self.public(job) if job else None

    def start(self, config: dict) -> dict:
        if not self.prefix:
            raise ValidationError(
                "dirsearch is not installed on this machine. Run the installer "
                "(backend/run.sh or pip install -r backend/requirements.txt), then restart the backend."
            )
        with self.lock:
            if any(j["status"] in ("queued", "running", "stopping") for j in self.jobs.values()):
                raise ValidationError("A scan is already running. Stop it or wait for it to finish.")
            job_id = uuid.uuid4().hex[:12]
            job = {
                "id": job_id,
                "status": "queued",
                "target": config["target"],
                "host": config["host"],
                "config": {k: v for k, v in config.items() if k != "wordlistEntries"},
                "wordlistCount": len(config["wordlistEntries"]) if config["wordlistEntries"] else None,
                "findings": [],
                "log": [],
                "error": None,
                "exitCode": None,
                "createdAt": time.time(),
                "startedAt": None,
                "finishedAt": None,
            }
            self.jobs[job_id] = job
            self._persist(job)
        thread = threading.Thread(target=self._run, args=(job_id, config), daemon=True)
        thread.start()
        return self.get(job_id)

    def stop(self, job_id: str) -> bool:
        with self.lock:
            job = self.jobs.get(job_id)
            proc = self.processes.get(job_id)
            if not job or job["status"] not in ("queued", "running"):
                return False
            job["status"] = "stopping"
        if proc and proc.poll() is None:
            self._kill(proc)
        return True

    @staticmethod
    def _kill(proc: subprocess.Popen):
        try:
            if os.name == "posix":
                os.killpg(os.getpgid(proc.pid), signal.SIGTERM)
            else:
                proc.terminate()
        except (ProcessLookupError, PermissionError, OSError):
            pass
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            try:
                if os.name == "posix":
                    os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
                else:
                    proc.kill()
            except (ProcessLookupError, PermissionError, OSError):
                pass

    def _append_log(self, job: dict, line: str):
        clean = ANSI_RE.sub("", line).rstrip()
        if not clean:
            return
        job["log"].append(clean[:500])
        del job["log"][:-200]

    def _merge_report(self, job: dict, report_path: Path):
        try:
            data = json.loads(report_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return
        rows = data if isinstance(data, list) else data.get("results") or data.get("entries") or []
        seen = {(f["status"], f["url"]) for f in job["findings"]}
        for row in rows:
            if not isinstance(row, dict):
                continue
            url = str(row.get("url") or row.get("path") or "")
            if not url:
                continue
            finding = normalize_finding(
                url, row.get("status"),
                row.get("content-length", row.get("size", row.get("length"))),
                str(row.get("redirect") or row.get("location") or ""),
            )
            key = (finding["status"], finding["url"])
            if key not in seen:
                seen.add(key)
                job["findings"].append(finding)

    def _run(self, job_id: str, config: dict):
        with self.lock:
            job = self.jobs[job_id]
        job_dir = self.data_dir / job_id
        job_dir.mkdir(parents=True, exist_ok=True)
        wordlist_path = None
        if config["wordlistEntries"]:
            wordlist_path = job_dir / "wordlist.txt"
            wordlist_path.write_text("\n".join(config["wordlistEntries"]) + "\n", encoding="utf-8")
        report_path = job_dir / "report.json"
        argv = build_argv(self.prefix, config, wordlist_path, report_path)
        job["command"] = argv
        job["status"] = "running"
        job["startedAt"] = time.time()
        self._persist(job)

        env = sanitize_proxy_env({**os.environ, "PYTHONUNBUFFERED": "1", "NO_COLOR": "1"})
        try:
            proc = subprocess.Popen(
                argv, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                text=True, errors="replace", env=env,
                start_new_session=(os.name == "posix"),
            )
        except OSError as exc:
            job["status"] = "failed"
            job["error"] = f"Could not start dirsearch: {exc}"
            job["finishedAt"] = time.time()
            self._persist(job)
            return
        with self.lock:
            self.processes[job_id] = proc

        def reader():
            assert proc.stdout is not None
            for line in proc.stdout:
                finding = parse_finding_line(line)
                if finding:
                    key = (finding["status"], finding["url"])
                    if key not in {(f["status"], f["url"]) for f in job["findings"]}:
                        job["findings"].append(finding)
                self._append_log(job, line)

        reader_thread = threading.Thread(target=reader, daemon=True)
        reader_thread.start()
        timed_out = False
        try:
            exit_code = proc.wait(timeout=config["maxRuntime"])
        except subprocess.TimeoutExpired:
            timed_out = True
            self._kill(proc)
            exit_code = proc.wait()
        reader_thread.join(timeout=5)
        with self.lock:
            self.processes.pop(job_id, None)
        self._merge_report(job, report_path)
        job["exitCode"] = exit_code
        job["finishedAt"] = time.time()
        if job["status"] == "stopping":
            job["status"] = "stopped"
        elif timed_out:
            job["status"] = "timeout"
            job["error"] = f"Scan stopped at the {config['maxRuntime']}s runtime cap."
        elif exit_code == 0:
            job["status"] = "completed"
        else:
            job["status"] = "failed"
            job["error"] = f"dirsearch exited with code {exit_code}. Check the log tail."
        self._persist(job)


class Handler(BaseHTTPRequestHandler):
    server_version = "DirsearchWeb/1.0"
    manager: JobManager = None  # set in main
    token: str | None = None

    def log_message(self, fmt, *args):  # keep terminal clean, audit via job log
        sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))

    def _send_json(self, status: int, payload: dict):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(body)

    def _authorized(self) -> bool:
        if not self.token:
            return True
        supplied = self.headers.get("X-Dirsearch-Token") or ""
        auth = self.headers.get("Authorization") or ""
        if auth.lower().startswith("bearer "):
            supplied = auth[7:].strip()
        return bool(supplied) and hmac.compare_digest(supplied, self.token)

    def _require_auth(self) -> bool:
        if self._authorized():
            return True
        self._send_json(401, {"error": "Backend token required. Paste the token you set in DIRSEARCH_WEB_TOKEN."})
        return False

    def do_GET(self):
        path = unquote(urlparse(self.path).path)
        if path == "/api/health":
            self._send_json(200, {
                "ok": True,
                "service": "dirsearch-web-backend",
                "dirsearchInstalled": bool(self.manager.prefix),
                "dirsearchVersion": self.manager.version,
                "authRequired": bool(self.token),
            })
            return
        if path == "/api/scans":
            if not self._require_auth():
                return
            self._send_json(200, {"scans": self.manager.list_jobs()})
            return
        m = re.fullmatch(r"/api/scans/([a-f0-9]{12})", path)
        if m:
            if not self._require_auth():
                return
            job = self.manager.get(m.group(1))
            if not job:
                self._send_json(404, {"error": "Scan not found."})
                return
            self._send_json(200, {"scan": job})
            return
        if path.startswith("/api/"):
            self._send_json(404, {"error": "Unknown API route."})
            return
        self._serve_static(path)

    def _serve_static(self, path: str):
        name = "index.html" if path in ("/", "") else path.lstrip("/")
        if name not in STATIC_FILES:
            name = "404.html"
            status = 404
        else:
            status = 200
        file_path = ROOT / name
        try:
            body = file_path.read_bytes()
        except OSError:
            self._send_json(404, {"error": "Not found."})
            return
        self.send_response(status)
        self.send_header("Content-Type", MIME.get(file_path.suffix, "application/octet-stream"))
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        path = unquote(urlparse(self.path).path)
        if path == "/api/scans":
            if not self._require_auth():
                return
            length = int(self.headers.get("Content-Length") or 0)
            if length <= 0 or length > MAX_BODY:
                self._send_json(413, {"error": "Request body too large or empty."})
                return
            try:
                data = json.loads(self.rfile.read(length).decode("utf-8"))
                config = validate_scan_request(data)
                job = self.manager.start(config)
            except ValidationError as exc:
                self._send_json(400, {"error": str(exc)})
                return
            except (json.JSONDecodeError, UnicodeDecodeError):
                self._send_json(400, {"error": "Request body must be valid JSON."})
                return
            self._send_json(202, {"scan": job})
            return
        m = re.fullmatch(r"/api/scans/([a-f0-9]{12})/stop", path)
        if m:
            if not self._require_auth():
                return
            if not self.manager.stop(m.group(1)):
                self._send_json(409, {"error": "Scan is not running."})
                return
            self._send_json(200, {"ok": True})
            return
        self._send_json(404, {"error": "Unknown API route."})


def is_loopback(host: str) -> bool:
    if host in ("localhost",):
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def main(argv=None):
    parser = argparse.ArgumentParser(description="Dirsearch Web local backend")
    parser.add_argument("--host", default=os.environ.get("DIRSEARCH_WEB_HOST", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=int(os.environ.get("DIRSEARCH_WEB_PORT", "8000")))
    parser.add_argument("--data-dir", default=os.environ.get("DIRSEARCH_WEB_DATA", str(BACKEND_DIR / "data")))
    parser.add_argument("--dirsearch-cmd", default=None, help="Path to dirsearch executable")
    args = parser.parse_args(argv)

    token = os.environ.get("DIRSEARCH_WEB_TOKEN") or None
    if not is_loopback(args.host) and not token:
        parser.error(
            "Refusing to bind a non-loopback address without DIRSEARCH_WEB_TOKEN. "
            "Set a long random token first; this server can launch scans."
        )
    prefix, version = find_dirsearch(args.dirsearch_cmd)
    Handler.manager = JobManager(Path(args.data_dir), prefix, version)
    Handler.token = token
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    print(f"Dirsearch Web backend: http://{args.host}:{args.port}/")
    print(f"dirsearch: {version if prefix else 'NOT INSTALLED - install backend/requirements.txt'}")
    print(f"auth: {'token required' if token else 'no token (loopback only)'}")
    print("Only scan targets you own or are authorized to test. Ctrl+C to stop.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
