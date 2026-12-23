/* Dirsearch Web — pure logic. No network requests. Works in browser + Node tests. */
(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.DirsearchLogic = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const STARTER_LISTS = {
    common: [
      "admin", "login", "dashboard", "api", "uploads", "images", "assets", "static",
      "css", "js", "backup", "backups", "config", "private", "test", "dev", "staging",
      "old", "new", "data", "files", "download", "downloads", "docs", "documentation",
      "robots.txt", "sitemap.xml", ".well-known/security.txt", "favicon.ico",
      "index", "home", "about", "contact", "search", "user", "users", "account",
      "profile", "settings", "panel", "portal", "cms", "blog", "news", "shop", "cart"
    ],
    admin: [
      "admin", "administrator", "admin/login", "admin/dashboard", "login", "signin",
      "wp-admin", "wp-login.php", "phpmyadmin", "adminer", "cpanel", "webmail",
      "manager", "management", "control", "console", "backend", "backoffice",
      "superadmin", "sysadmin", "moderator", "staff", "internal", "intranet"
    ],
    api: [
      "api", "api/v1", "api/v2", "api/docs", "api/openapi.json", "swagger", "swagger-ui",
      "openapi.json", "openapi.yaml", "docs", "redoc", "graphql", "rest", "rest/v1",
      "health", "healthz", "status", "metrics", "version", "debug", "actuator",
      "actuator/health", ".well-known/openid-configuration"
    ],
    sensitive: [
      ".env", ".env.example", ".git/HEAD", ".git/config", ".svn/entries",
      "config.php", "config.json", "settings.py", "web.config", "backup.zip",
      "backup.sql", "database.sql", "db.sql", "dump.sql", "site.zip", "www.zip",
      "phpinfo.php", "info.php", "server-status", "server-info", ".DS_Store",
      "composer.json", "package.json", "yarn.lock", "Dockerfile", "docker-compose.yml"
    ]
  };

  function cleanList(value) {
    const raw = Array.isArray(value) ? value : String(value || "").split(/[\s,]+/);
    const seen = new Set();
    const out = [];
    for (const item of raw) {
      const normalized = String(item || "").trim();
      if (!normalized) continue;
      const key = normalized.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(normalized);
    }
    return out;
  }

  function normalizeExtensions(value) {
    return cleanList(value)
      .map((e) => e.replace(/^\./, "").toLowerCase())
      .filter((e) => /^[a-z0-9][a-z0-9_-]*$/i.test(e) || e === "*");
  }

  function normalizeTarget(input) {
    const raw = String(input || "").trim();
    if (!raw) return { ok: false, error: "Enter a target URL you own or are authorized to test." };
    if (/\s/.test(raw)) return { ok: false, error: "Target URL cannot contain spaces." };
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : "https://" + raw;
    let url;
    try { url = new URL(withScheme); } catch { return { ok: false, error: "That target URL is not valid." }; }
    if (!["http:", "https:"].includes(url.protocol)) {
      return { ok: false, error: "Only http:// and https:// targets are supported." };
    }
    if (!url.hostname || (!url.hostname.includes(".") && url.hostname !== "localhost")) {
      return { ok: false, error: "Enter a full hostname, for example https://example.com" };
    }
    if (url.username || url.password) {
      return { ok: false, error: "Remove credentials from the URL. Never paste passwords into a website." };
    }
    url.hash = "";
    return { ok: true, url: url.toString(), host: url.hostname, protocol: url.protocol };
  }

  function shellQuote(value) {
    const s = String(value);
    if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(s)) return s;
    return "'" + s.replace(/'/g, "'\\''") + "'";
  }

  function validStatusSpec(spec) {
    if (!spec) return true;
    return String(spec).split(",").every((part) => {
      const p = part.trim();
      if (/^\d{3}$/.test(p)) return Number(p) >= 100 && Number(p) <= 599;
      const m = p.match(/^(\d{3})-(\d{3})$/);
      return !!m && Number(m[1]) >= 100 && Number(m[2]) <= 599 && Number(m[1]) <= Number(m[2]);
    });
  }

  function clampNumber(value, fallback, min, max) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  function buildCommand(config) {
    const c = config || {};
    const target = normalizeTarget(c.target);
    const errors = [];
    const warnings = [];
    if (!target.ok) errors.push(target.error);

    const extensions = normalizeExtensions([...(c.extensions || []), ...cleanList(c.customExtensions || "")]);
    const includeStatus = String(c.includeStatus || "").trim();
    const excludeStatus = String(c.excludeStatus || "").trim();
    if (!validStatusSpec(includeStatus)) errors.push("Include-status must look like 200,301,403 or 200-299.");
    if (!validStatusSpec(excludeStatus)) errors.push("Exclude-status must look like 404,500-599.");

    const threads = Math.round(clampNumber(c.threads, 20, 1, 200));
    const timeout = clampNumber(c.timeout, 10, 1, 120);
    const delay = clampNumber(c.delay, 0, 0, 60);
    const maxRate = Math.round(clampNumber(c.maxRate, 0, 0, 10000));
    const depth = Math.round(clampNumber(c.depth, 2, 1, 10));

    if (threads > 50) warnings.push("Threads above 50 can hammer a small server. Only do that on infrastructure you control.");
    if (threads > 20 && delay === 0 && maxRate === 0) warnings.push("No delay or rate cap set. Consider --max-rate to stay polite and avoid bans.");
    if (c.recursive && depth > 3) warnings.push("Deep recursion multiplies requests fast. Watch the estimate before running it.");
    if (c.findBackup) warnings.push("--find-backup adds extra requests for every discovered file.");

    const parts = ["dirsearch", "-u", shellQuote(target.ok ? target.url : String(c.target || "https://example.com"))];
    if (extensions.length) parts.push("-e", shellQuote(extensions.join(",")));
    if (c.forceExtensions && extensions.length) parts.push("-f");

    const wordlist = String(c.wordlist || "").trim();
    const categories = cleanList(c.wordlistCategories || "");
    if (wordlist) parts.push("-w", shellQuote(wordlist));
    else if (categories.length) parts.push("--wordlist-categories=" + shellQuote(categories.join(",")));

    parts.push("-t", String(threads));
    if (timeout !== 10) parts.push("--timeout=" + timeout);
    if (delay > 0) parts.push("--delay=" + delay);
    if (maxRate > 0) parts.push("--max-rate=" + maxRate);
    if (c.recursive) parts.push("-r", "--max-recursion-depth=" + depth);
    if (c.followRedirects) parts.push("-F");
    if (c.randomAgent) parts.push("--random-agent");
    if (includeStatus) parts.push("-i", shellQuote(includeStatus));
    if (excludeStatus) parts.push("-x", shellQuote(excludeStatus));
    if (c.crawl) parts.push("--crawl");
    if (c.findBackup) parts.push("--find-backup");

    const format = String(c.outputFormat || "").trim();
    const outputFile = String(c.outputFile || "").trim();
    if (format && format !== "none") {
      parts.push("-O", shellQuote(format));
      if (outputFile) parts.push("-o", shellQuote(outputFile));
      else warnings.push("Output format selected without a file. Add an output path or dirsearch will use its default report location.");
    }

    return {
      ok: errors.length === 0,
      command: parts.join(" "),
      errors,
      warnings,
      target,
      extensions,
      threads, timeout, delay, maxRate, depth
    };
  }

  function estimateRequests(wordlistCount, extensionCount, forceExtensions, recursive, depth) {
    const base = Math.max(0, Math.round(Number(wordlistCount) || 0));
    const ext = Math.max(0, Math.round(Number(extensionCount) || 0));
    // Without -f, dirsearch only expands %EXT% entries; a starter list has few,
    // so this is a rough planning number, not a promise.
    let perLevel = forceExtensions && ext ? base * (1 + ext) : base + Math.round(base * 0.15 * ext);
    if (!recursive) return perLevel;
    // Assume a handful of directories survive each level.
    let total = perLevel;
    let frontier = Math.min(12, Math.max(1, Math.round(base * 0.02)));
    for (let level = 1; level < Math.max(1, depth || 1); level++) {
      total += perLevel * frontier;
      frontier = Math.min(40, frontier * 2);
    }
    return total;
  }

  function buildWordlist(options) {
    const o = options || {};
    const cap = Math.min(200000, Math.max(100, Math.round(Number(o.cap) || 50000)));
    let base = [];
    if (o.preset && STARTER_LISTS[o.preset]) base.push(...STARTER_LISTS[o.preset]);
    base.push(...String(o.baseText || "").split(/\r?\n/));
    base = base.map((s) => String(s).trim().replace(/^\/+/, "")).filter(Boolean);
    if (o.lowercase) base = base.map((s) => s.toLowerCase());

    const prefixes = cleanList(o.prefixes || "");
    const suffixes = cleanList(o.suffixes || "");
    const extensions = normalizeExtensions(o.extensions || "");

    const seen = new Set();
    const entries = [];
    let truncated = false;
    function add(entry) {
      const e = String(entry).trim().replace(/^\/+/, "");
      if (!e || seen.has(e)) return true;
      if (entries.length >= cap) { truncated = true; return false; }
      seen.add(e);
      entries.push(e);
      return true;
    }

    outer:
    for (const word of base) {
      const variants = [word];
      for (const p of prefixes) variants.push(p.replace(/\/$/, "") + "/" + word);
      for (const s of suffixes) if (!word.includes(".")) variants.push(word + s);
      for (const variant of variants) {
        if (!add(variant)) break outer;
        if (o.includeExtVariants && extensions.length && !/\.[a-z0-9]+$/i.test(variant)) {
          for (const ext of extensions) {
            if (ext === "*") continue;
            if (!add(variant + "." + ext)) break outer;
          }
        }
        if (o.includeExtPlaceholder && !/\.[a-z0-9]+$/i.test(variant)) {
          if (!add(variant + ".%EXT%")) break outer;
        }
      }
    }
    return { entries, count: entries.length, truncated, cap, baseCount: new Set(base).size };
  }

  function parseSize(value) {
    if (value == null || value === "") return null;
    if (typeof value === "number") return value;
    const m = String(value).trim().match(/^([\d.]+)\s*(B|KB|MB|GB|K|M|G)?$/i);
    if (!m) return null;
    const mult = { B: 1, K: 1024, KB: 1024, M: 1024 ** 2, MB: 1024 ** 2, G: 1024 ** 3, GB: 1024 ** 3 };
    return Math.round(parseFloat(m[1]) * (mult[(m[2] || "B").toUpperCase()] || 1));
  }

  function formatBytes(bytes) {
    if (bytes == null || !Number.isFinite(bytes)) return "—";
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1024 ** 2) return (bytes / 1024).toFixed(1).replace(/\.0$/, "") + " KB";
    if (bytes < 1024 ** 3) return (bytes / 1024 ** 2).toFixed(1).replace(/\.0$/, "") + " MB";
    return (bytes / 1024 ** 3).toFixed(2) + " GB";
  }

  function priorityFor(result) {
    const path = String(result.path || result.url || "").toLowerCase();
    if (/(\.env|\.git|backup|\.sql|\.zip|config|phpinfo|server-status|database|dump)/.test(path) && result.status !== 404) return "high";
    if (/(admin|login|dashboard|panel|phpmyadmin|swagger|graphql|actuator|debug|internal|private)/.test(path) && [200, 301, 302, 401, 403].includes(result.status)) return "medium";
    if (result.status === 200) return "medium";
    if ([401, 403, 500].includes(result.status)) return "low";
    return "info";
  }

  function normalizeResult(raw) {
    const url = String(raw.url || raw.path || "").trim();
    if (!url) return null;
    let path = url;
    try { path = new URL(url).pathname; } catch { path = url.startsWith("/") ? url : "/" + url; }
    const status = raw.status == null || raw.status === "" ? null : Number(raw.status);
    const result = {
      url,
      path,
      status: Number.isFinite(status) ? status : null,
      size: parseSize(raw.size != null ? raw.size : raw["content-length"] != null ? raw["content-length"] : raw.length),
      redirect: String(raw.redirect || raw.location || "").trim(),
      contentType: String(raw.contentType || raw["content-type"] || raw.type || "").trim()
    };
    result.priority = priorityFor(result);
    return result;
  }

  function parseJsonResults(text) {
    const data = JSON.parse(text);
    const rows = Array.isArray(data) ? data
      : Array.isArray(data.results) ? data.results
      : Array.isArray(data.entries) ? data.entries
      : null;
    if (!rows) return null;
    return rows.map(normalizeResult).filter(Boolean);
  }

  function parseCsvResults(lines) {
    const header = lines[0].toLowerCase();
    if (!/(url|path)/.test(header) || !/(status|code)/.test(header)) return null;
    const cols = lines[0].split(",").map((s) => s.trim().toLowerCase());
    const idx = (names) => cols.findIndex((c) => names.includes(c));
    const ui = idx(["url", "path", "target"]);
    const si = idx(["status", "status_code", "code"]);
    const zi = idx(["size", "content-length", "length", "content_length"]);
    const ri = idx(["redirect", "location"]);
    const out = [];
    for (const line of lines.slice(1)) {
      if (!line.trim()) continue;
      // Simple CSV split; quoted commas in URLs are rare in dirsearch reports.
      const cells = line.split(",").map((s) => s.trim().replace(/^"|"$/g, ""));
      const r = normalizeResult({
        url: cells[ui], status: si >= 0 ? cells[si] : null,
        size: zi >= 0 ? cells[zi] : null, redirect: ri >= 0 ? cells[ri] : ""
      });
      if (r) out.push(r);
    }
    return out;
  }

  function parseResults(text) {
    const raw = String(text || "").trim();
    if (!raw) return { results: [], format: "empty", skipped: 0 };
    if (raw.startsWith("{") || raw.startsWith("[")) {
      try {
        const json = parseJsonResults(raw);
        if (json) return { results: dedupeResults(json), format: "json", skipped: 0 };
      } catch { /* fall through to line parsing */ }
    }
    const lines = raw.split(/\r?\n/).filter((l) => l.trim());
    const csv = parseCsvResults(lines);
    if (csv) return { results: dedupeResults(csv), format: "csv", skipped: 0 };

    const results = [];
    let skipped = 0;
    for (const line of lines) {
      const clean = line.replace(/\x1b\[[0-9;]*m/g, "").trim();
      if (/^(target|extensions|threads|wordlist|starting|task completed|output file|error log)/i.test(clean)) { skipped++; continue; }
      let m =
        // [12:03:04] 200 - 1KB - /admin/  OR  301 - 123B - /login -> https://...
        clean.match(/^(?:\[\d{1,2}:\d{2}:\d{2}\]\s*)?(\d{3})\s*-\s*([\d.]+\s*(?:B|KB|MB|GB)?)\s*-\s*(\S+)(?:\s*->\s*(\S+))?/i) ||
        // 200 https://example.com/admin 1234
        clean.match(/^(\d{3})\s+(\S+)(?:\s+([\d.]+\s*(?:B|KB|MB|GB)?))?/i);
      if (m && m[3] && (m[3].startsWith("/") || /^https?:\/\//i.test(m[3]))) {
        const r = normalizeResult({ status: m[1], size: m[2], url: m[3], redirect: m[4] || "" });
        if (r) { results.push(r); continue; }
      }
      if (m && /^https?:\/\//i.test(m[2] || "")) {
        const r = normalizeResult({ status: m[1], url: m[2], size: m[3] || null });
        if (r) { results.push(r); continue; }
      }
      // Bare URL / path lines (plain report)
      const bare = clean.match(/^(https?:\/\/\S+|\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*)$/);
      if (bare) {
        const r = normalizeResult({ url: bare[1], status: null });
        if (r) { results.push(r); continue; }
      }
      skipped++;
    }
    return { results: dedupeResults(results), format: "text", skipped };
  }

  function dedupeResults(results) {
    const seen = new Set();
    const out = [];
    for (const r of results) {
      const key = (r.status || "") + "|" + r.url;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(r);
    }
    return out;
  }

  function summarizeResults(results) {
    const byStatus = {};
    const byClass = { "2xx": 0, "3xx": 0, "4xx": 0, "5xx": 0, other: 0 };
    const byPriority = { high: 0, medium: 0, low: 0, info: 0 };
    for (const r of results) {
      const key = r.status == null ? "—" : String(r.status);
      byStatus[key] = (byStatus[key] || 0) + 1;
      if (r.status >= 200 && r.status < 300) byClass["2xx"]++;
      else if (r.status >= 300 && r.status < 400) byClass["3xx"]++;
      else if (r.status >= 400 && r.status < 500) byClass["4xx"]++;
      else if (r.status >= 500 && r.status < 600) byClass["5xx"]++;
      else byClass.other++;
      byPriority[r.priority || "info"]++;
    }
    return { total: results.length, byStatus, byClass, byPriority };
  }

  function filterResults(results, options) {
    const o = options || {};
    const q = String(o.query || "").toLowerCase();
    const status = String(o.status || "all");
    const priority = String(o.priority || "all");
    let out = results.filter((r) => {
      if (q && !(r.url + " " + r.path).toLowerCase().includes(q)) return false;
      if (status !== "all") {
        if (/^\dxx$/.test(status)) {
          const base = Number(status[0]) * 100;
          if (!(r.status >= base && r.status < base + 100)) return false;
        } else if (String(r.status) !== status) return false;
      }
      if (priority !== "all" && r.priority !== priority) return false;
      return true;
    });
    const sort = o.sort || "priority";
    const rank = { high: 0, medium: 1, low: 2, info: 3 };
    out = [...out].sort((a, b) => {
      if (sort === "status") return (a.status || 999) - (b.status || 999) || a.path.localeCompare(b.path);
      if (sort === "size") return (b.size || 0) - (a.size || 0);
      if (sort === "path") return a.path.localeCompare(b.path);
      return rank[a.priority] - rank[b.priority] || (a.status || 999) - (b.status || 999) || a.path.localeCompare(b.path);
    });
    return out;
  }

  function csvEscape(value) {
    const s = String(value == null ? "" : value);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function resultsToCsv(results) {
    const rows = [["status", "url", "path", "size_bytes", "redirect", "priority"]];
    for (const r of results) rows.push([r.status || "", r.url, r.path, r.size == null ? "" : r.size, r.redirect, r.priority]);
    return rows.map((row) => row.map(csvEscape).join(",")).join("\n") + "\n";
  }

  const PROFILES = {
    polite: { label: "Polite", threads: 10, delay: 0.2, maxRate: 20, recursive: false, depth: 1, extensions: ["php", "html", "js"], excludeStatus: "404" },
    standard: { label: "Standard", threads: 20, delay: 0, maxRate: 50, recursive: false, depth: 2, extensions: ["php", "html", "js", "json", "txt"], excludeStatus: "404" },
    deep: { label: "Deep", threads: 30, delay: 0, maxRate: 0, recursive: true, depth: 3, extensions: ["php", "html", "js", "json", "xml", "txt", "bak", "zip"], excludeStatus: "404" },
    api: { label: "API hunt", threads: 15, delay: 0, maxRate: 30, recursive: false, depth: 2, extensions: ["json", "yaml", "yml", "xml"], excludeStatus: "404", wordlistCategories: "common,web" }
  };

  return {
    STARTER_LISTS, PROFILES,
    cleanList, normalizeExtensions, normalizeTarget, shellQuote, validStatusSpec,
    buildCommand, estimateRequests, buildWordlist,
    parseSize, formatBytes, parseResults, summarizeResults, filterResults,
    resultsToCsv, priorityFor
  };
});
