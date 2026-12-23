"use strict";
const L = window.DirsearchLogic;
const $ = (id) => document.getElementById(id);
const ALL_EXTENSIONS = ["php", "html", "js", "json", "xml", "txt", "bak", "zip", "asp", "aspx", "jsp", "py"];
let selectedExtensions = new Set(["php", "html", "js", "json", "txt"]);
let currentWordlist = { entries: [], count: 0 };
let allResults = [];
let backend = { online: false, authRequired: false, dirsearchInstalled: false, version: null };
let currentJob = null;
let pollTimer = null;
let filteredResults = [];

const SAMPLE = [
  "[12:03:01] 200 - 1KB - /admin/",
  "[12:03:02] 301 - 123B - /login -> https://example.com/login/",
  "[12:03:03] 403 - 512B - /.env",
  "[12:03:04] 200 - 2KB - /api/docs",
  "[12:03:05] 200 - 845B - /robots.txt",
  "[12:03:06] 401 - 300B - /dashboard",
  "[12:03:07] 500 - 4KB - /debug",
  "[12:03:08] 302 - 0B - /private -> https://example.com/login",
  "[12:03:09] 200 - 12KB - /backup.zip",
  "[12:03:10] 403 - 512B - /.git/HEAD",
  "[12:03:11] 200 - 3KB - /swagger-ui/",
  "[12:03:12] 404 - 512B - /nope"
].join("\n");

function toast(message) {
  const el = $("toast");
  el.textContent = message;
  el.classList.add("show");
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => el.classList.remove("show"), 2200);
}

async function copyText(text, message) {
  try {
    await navigator.clipboard.writeText(text);
    toast(message);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
    toast(message);
  }
}

function download(filename, text, type) {
  const blob = new Blob([text], { type: type || "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function renderExtensionChips() {
  const wrap = $("ext-chips");
  wrap.innerHTML = "";
  for (const ext of ALL_EXTENSIONS) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "chip" + (selectedExtensions.has(ext) ? " is-active" : "");
    btn.textContent = "." + ext;
    btn.setAttribute("aria-pressed", selectedExtensions.has(ext) ? "true" : "false");
    btn.addEventListener("click", () => {
      if (selectedExtensions.has(ext)) selectedExtensions.delete(ext);
      else selectedExtensions.add(ext);
      renderExtensionChips();
      updateCommand();
      updateWordlist();
    });
    wrap.appendChild(btn);
  }
}

function readConfig() {
  return {
    target: $("target").value,
    extensions: [...selectedExtensions],
    customExtensions: $("custom-ext").value,
    wordlist: $("wordlist-path").value,
    wordlistCategories: $("wordlist-categories").value,
    threads: $("threads").value,
    maxRate: $("max-rate").value,
    delay: $("delay").value,
    timeout: $("timeout").value,
    includeStatus: $("include-status").value,
    excludeStatus: $("exclude-status").value,
    outputFormat: $("output-format").value,
    outputFile: $("output-file").value,
    recursive: $("recursive").checked,
    depth: $("depth").value,
    followRedirects: $("follow").checked,
    forceExtensions: $("force-ext").checked,
    randomAgent: $("random-agent").checked,
    crawl: $("crawl").checked,
    findBackup: $("find-backup").checked
  };
}

function saveConfig() {
  try { localStorage.setItem("dirsearch-web-config", JSON.stringify(readConfig())); } catch { /* private mode */ }
}

function updateCommand() {
  const config = readConfig();
  const built = L.buildCommand(config);
  $("command-output").textContent = built.command;

  const msg = $("target-msg");
  if (!built.target.ok) {
    msg.textContent = built.target.error;
    msg.className = "field-msg error";
  } else {
    msg.textContent = "Target locked: " + built.target.host + " — scanned only from your machine, only when you click Run.";
    msg.className = "field-msg ok";
  }

  const list = $("command-warnings");
  list.innerHTML = "";
  for (const problem of [...built.errors, ...built.warnings]) {
    const li = document.createElement("li");
    li.textContent = problem;
    list.appendChild(li);
  }

  // Estimate must match what the command actually uses: the generated list only
  // counts when the command points at it; otherwise dirsearch uses its bundled
  // dictionary (size unknown here, so use a rough 4,000-entry planning number).
  const usesGenerated = String(config.wordlist || "").trim() === "wordlist.txt";
  const baseCount = usesGenerated ? currentWordlist.count : 4000;
  const estimate = L.estimateRequests(
    baseCount,
    usesGenerated && !config.forceExtensions ? 0 : built.extensions.length,
    config.forceExtensions, config.recursive, built.depth
  );
  const basis = usesGenerated
    ? "your generated wordlist"
    : config.wordlist
      ? "your wordlist file size is unknown; bundled-size guess"
      : "dirsearch bundled list, ~4,000 entries";
  $("estimate").textContent = "≈ " + estimate.toLocaleString() + " requests (" + basis + ", rough)";
  saveConfig();
  if (document.getElementById('run-settings')) updateRunSettings();
  return built;
}

function applyProfile(name) {
  const profile = L.PROFILES[name];
  if (!profile) return;
  document.querySelectorAll(".profile").forEach((b) => b.classList.toggle("is-active", b.dataset.profile === name));
  $("threads").value = profile.threads;
  $("delay").value = profile.delay;
  $("max-rate").value = profile.maxRate;
  $("recursive").checked = profile.recursive;
  $("depth").value = profile.depth;
  $("exclude-status").value = profile.excludeStatus || "404";
  if (profile.wordlistCategories) $("wordlist-categories").value = profile.wordlistCategories;
  selectedExtensions = new Set(profile.extensions);
  renderExtensionChips();
  updateWordlist();
  updateCommand();
  toast(profile.label + " profile loaded");
}

function updateWordlist() {
  currentWordlist = L.buildWordlist({
    preset: $("preset").value,
    baseText: $("base-words").value,
    prefixes: $("prefixes").value,
    suffixes: $("suffixes").value,
    extensions: [...selectedExtensions, ...L.cleanList($("custom-ext").value)],
    includeExtVariants: $("wl-ext-variants").checked,
    includeExtPlaceholder: $("wl-ext-placeholder").checked,
    lowercase: $("wl-lowercase").checked
  });
  $("wordlist-count").textContent = currentWordlist.count.toLocaleString() + " entries";
  $("wordlist-note").textContent = currentWordlist.truncated
    ? "capped at " + currentWordlist.cap.toLocaleString() + " — narrow it down"
    : currentWordlist.baseCount + " base words, deduped";
  const preview = currentWordlist.entries.slice(0, 120).join("\n");
  $("wordlist-preview").textContent = preview + (currentWordlist.count > 120 ? "\n… +" + (currentWordlist.count - 120).toLocaleString() + " more" : "");
}

function statusPill(status) {
  if (status == null) return '<span class="pill">—</span>';
  const cls = status < 300 ? "s2" : status < 400 ? "s3" : status < 500 ? "s4" : "s5";
  return '<span class="pill ' + cls + '">' + status + "</span>";
}

function escapeHtml(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function renderResults() {
  const report = $("results-report");
  if (!allResults.length) { report.hidden = true; return; }
  report.hidden = false;
  const summary = L.summarizeResults(allResults);
  $("result-stats").innerHTML = [
    ["", summary.total, "total findings"],
    ["ok", summary.byClass["2xx"], "2xx success"],
    ["info", summary.byClass["3xx"], "3xx redirects"],
    ["high", summary.byPriority.high, "high priority"],
    ["medium", summary.byPriority.medium, "medium priority"]
  ].map(([cls, value, label]) =>
    '<div class="stat ' + cls + '"><strong>' + value + "</strong><span>" + label + "</span></div>"
  ).join("");

  const max = Math.max(1, ...Object.values(summary.byClass));
  $("status-bars").innerHTML = Object.entries(summary.byClass).map(([label, value]) => {
    const cls = label === "3xx" ? "c3" : label === "4xx" ? "c4" : label === "5xx" ? "c5" : "";
    return '<div class="bar-row"><span>' + label + '</span><div class="bar-track"><div class="bar-fill ' + cls +
      '" style="width:' + Math.round((value / max) * 100) + '%"></div></div><span>' + value + "</span></div>";
  }).join("");

  filteredResults = L.filterResults(allResults, {
    query: $("filter-query").value,
    status: $("filter-status").value,
    priority: $("filter-priority").value,
    sort: $("sort-results").value
  });
  const shown = filteredResults.slice(0, 500);
  $("showing-count").textContent = "Showing " + shown.length.toLocaleString() + " of " +
    filteredResults.length.toLocaleString() + " filtered findings" +
    (filteredResults.length > 500 ? " (first 500 rendered; export for the full set)" : "") + ".";

  $("results-body").innerHTML = shown.map((r) => {
    const href = /^https?:\/\//i.test(r.url) ? r.url : null;
    const pathCell = href
      ? '<a href="' + escapeHtml(href) + '" rel="noopener noreferrer" target="_blank">' + escapeHtml(r.path) + "</a>"
      : escapeHtml(r.path);
    return "<tr><td>" + statusPill(r.status) + '</td><td class="path">' + pathCell + "</td><td>" +
      L.formatBytes(r.size) + "</td><td class=\"path\">" + escapeHtml(r.redirect || "—") +
      '</td><td><span class="pill ' + r.priority + '">' + r.priority + "</span></td></tr>";
  }).join("") || '<tr><td colspan="5">No findings match those filters. Loosen up.</td></tr>';
}

function parseAndRender() {
  const parsed = L.parseResults($("results-input").value);
  allResults = parsed.results;
  const msg = $("results-msg");
  if (!allResults.length) {
    msg.textContent = "No findings parsed. Paste dirsearch console output, a plain URL list, CSV, or a JSON report.";
    msg.className = "field-msg error";
  } else {
    msg.textContent = "Parsed " + allResults.length.toLocaleString() + " findings from " + parsed.format +
      " input" + (parsed.skipped ? " (" + parsed.skipped + " non-result lines skipped)" : "") + ".";
    msg.className = "field-msg ok";
  }
  renderResults();
}

function restoreConfig() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem("dirsearch-web-config") || "null"); } catch { saved = null; }
  if (!saved) return;
  const set = (id, value) => { if (value != null && $(id)) $(id).value = value; };
  const check = (id, value) => { if (value != null && $(id)) $(id).checked = !!value; };
  set("target", saved.target); set("custom-ext", saved.customExtensions);
  set("wordlist-path", saved.wordlist); set("wordlist-categories", saved.wordlistCategories);
  set("threads", saved.threads); set("max-rate", saved.maxRate); set("delay", saved.delay);
  set("timeout", saved.timeout); set("include-status", saved.includeStatus);
  set("exclude-status", saved.excludeStatus); set("output-format", saved.outputFormat);
  set("output-file", saved.outputFile); set("depth", saved.depth);
  check("recursive", saved.recursive); check("follow", saved.followRedirects);
  check("force-ext", saved.forceExtensions); check("random-agent", saved.randomAgent);
  check("crawl", saved.crawl); check("find-backup", saved.findBackup);
  if (Array.isArray(saved.extensions)) selectedExtensions = new Set(saved.extensions);
}


/* ---- Local backend: paste URL, click Run ---- */

function backendHeaders() {
  const headers = { "Content-Type": "application/json" };
  const token = $("run-token").value.trim();
  if (token) headers["X-Dirsearch-Token"] = token;
  return headers;
}

function setRunMessage(text, kind) {
  const msg = $("run-msg");
  msg.textContent = text || "";
  msg.className = "field-msg" + (kind ? " " + kind : "");
}

function updateRunSettings() {
  const config = readConfig();
  const ext = [...selectedExtensions, ...L.cleanList(config.customExtensions)].join(",") || "none";
  $("run-settings").textContent =
    "Uses step 02 settings: extensions " + ext +
    " · threads " + config.threads +
    " · max rate " + (Number(config.maxRate) > 0 ? config.maxRate + "/s" : "unlimited") +
    " · delay " + config.delay + "s" +
    " · recursion " + (config.recursive ? "depth " + config.depth : "off") +
    " · exclude " + (config.excludeStatus || "nothing");
}

async function checkBackend() {
  const status = $("backend-status");
  const badge = $("backend-badge");
  try {
    if (!/^https?:$/.test(window.location.protocol)) throw new Error("not served over http");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    const response = await fetch("api/health", { signal: controller.signal, cache: "no-store" });
    clearTimeout(timer);
    if (!response.ok) throw new Error("health " + response.status);
    const data = await response.json();
    if (!data.ok || data.service !== "dirsearch-web-backend") throw new Error("not our backend");
    backend = {
      online: true,
      authRequired: !!data.authRequired,
      dirsearchInstalled: !!data.dirsearchInstalled,
      version: data.dirsearchVersion || null
    };
    $("run-token-wrap").hidden = !backend.authRequired;
    $("backend-note").hidden = true;
    if (backend.dirsearchInstalled) {
      status.textContent = "Backend online · " + (backend.version || "dirsearch ready");
      status.className = "pill ok";
      badge.textContent = "Local backend · Paste URL, Run";
      $("run-scan").disabled = false;
      setRunMessage("Backend ready. Paste a URL you are authorized to test and hit Run.", "ok");
    } else {
      status.textContent = "Backend online · dirsearch missing";
      status.className = "pill bad";
      badge.textContent = "Backend online · dirsearch missing";
      $("run-scan").disabled = true;
      setRunMessage("Backend is up but dirsearch is not installed. Install backend/requirements.txt, then restart it.", "error");
    }
    loadHistory();
  } catch {
    backend = { online: false, authRequired: false, dirsearchInstalled: false, version: null };
    status.textContent = "Backend offline";
    status.className = "pill bad";
    badge.textContent = "Browser tools · Backend offline";
    $("backend-note").hidden = false;
    $("run-scan").disabled = true;
    setRunMessage("No local backend detected on this origin. Start it and open the local site to scan from here.", "");
  }
  updateRunSettings();
}

function renderJob(job) {
  currentJob = job;
  const running = ["queued", "running", "stopping"].includes(job.status);
  $("run-progress").hidden = false;
  $("run-results").hidden = false;
  $("stop-scan").disabled = !running;
  $("run-scan").disabled = running || !backend.online || !backend.dirsearchInstalled;
  $("send-to-parser").disabled = !(job.findings && job.findings.length);
  const labels = {
    queued: "Queued", running: "Scanning…", stopping: "Stopping…",
    completed: "Scan complete", stopped: "Scan stopped",
    timeout: "Scan timed out", failed: "Scan failed", interrupted: "Scan interrupted"
  };
  $("run-status").textContent = (labels[job.status] || job.status) + " — " + job.target;
  $("run-meta").textContent =
    (job.findingCount != null ? job.findingCount : (job.findings || []).length) + " findings" +
    (job.elapsedSeconds != null ? " · " + job.elapsedSeconds + "s" : "") +
    (job.wordlistCount ? " · wordlist " + job.wordlistCount.toLocaleString() : " · bundled wordlist");
  const bar = $("run-bar");
  bar.className = "bar-fill progress-fill" + (running ? " running" : " done");
  if (job.error) setRunMessage(job.error, job.status === "completed" ? "ok" : "error");
  else if (job.status === "completed") {
    setRunMessage("Done. " + (job.findings || []).length + " findings. Triage them below or send them to the parser.", "ok");
  }
  const findings = [...(job.findings || [])].sort((a, b) => {
    const rank = { high: 0, medium: 1, low: 2, info: 3 };
    return rank[a.priority] - rank[b.priority] || (a.status || 999) - (b.status || 999);
  });
  $("run-results-body").innerHTML = findings.slice(0, 500).map((r) => {
    const href = /^https?:\/\//i.test(r.url) ? r.url : null;
    const pathCell = href
      ? '<a href="' + escapeHtml(href) + '" rel="noopener noreferrer" target="_blank">' + escapeHtml(r.path) + "</a>"
      : escapeHtml(r.path);
    return "<tr><td>" + statusPill(r.status) + '</td><td class="path">' + pathCell + "</td><td>" +
      L.formatBytes(r.size) + "</td><td class=\"path\">" + escapeHtml(r.redirect || "—") +
      '</td><td><span class="pill ' + r.priority + '">' + r.priority + "</span></td></tr>";
  }).join("") || '<tr><td colspan="5">' + (running ? "Scanning… findings will land here live." : "No findings. Either clean, or your wordlist missed. Both happen.") + "</td></tr>";
  $("run-log").textContent = (job.log || []).join("\n");
}

async function pollJob(jobId) {
  try {
    const response = await fetch("api/scans/" + jobId, { headers: backendHeaders(), cache: "no-store" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || ("HTTP " + response.status));
    renderJob(data.scan);
    if (["queued", "running", "stopping"].includes(data.scan.status)) {
      pollTimer = setTimeout(() => pollJob(jobId), 1000);
    } else {
      loadHistory();
    }
  } catch (error) {
    setRunMessage("Lost contact with the backend: " + error.message, "error");
    $("stop-scan").disabled = true;
  }
}

async function loadHistory() {
  if (!backend.online) return;
  try {
    const response = await fetch("api/scans", { headers: backendHeaders(), cache: "no-store" });
    if (!response.ok) return;
    const data = await response.json();
    const scans = data.scans || [];
    $("run-history-wrap").hidden = !scans.length;
    const wrap = $("run-history");
    wrap.innerHTML = "";
    for (const scan of scans.slice(0, 8)) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "chip";
      btn.textContent = scan.host + " · " + scan.status + " · " + scan.findingCount;
      btn.addEventListener("click", () => renderJob(scan));
      wrap.appendChild(btn);
    }
  } catch { /* history is optional */ }
}

async function startScan() {
  if (!backend.online) { setRunMessage("Backend offline. Start it first, genius.", "error"); return; }
  if (!$("run-authorized").checked) {
    setRunMessage("Tick the authorization box first. No confirmation, no scan.", "error");
    return;
  }
  const config = readConfig();
  const source = $("run-wordlist-source").value;
  const payload = {
    target: $("run-target").value,
    authorized: true,
    extensions: [...selectedExtensions, ...L.cleanList(config.customExtensions)],
    threads: Number(config.threads),
    maxRate: Number(config.maxRate),
    delay: Number(config.delay),
    timeout: Number(config.timeout),
    recursive: config.recursive,
    depth: Number(config.depth),
    followRedirects: config.followRedirects,
    forceExtensions: config.forceExtensions,
    randomAgent: config.randomAgent,
    crawl: config.crawl,
    findBackup: config.findBackup,
    includeStatus: config.includeStatus,
    excludeStatus: config.excludeStatus,
    wordlistCategories: source === "categories" ? config.wordlistCategories : "",
    wordlistText: source === "generated" ? currentWordlist.entries.join("\n") : null
  };
  $("run-scan").disabled = true;
  setRunMessage("Starting scan…", "");
  try {
    const response = await fetch("api/scans", {
      method: "POST",
      headers: backendHeaders(),
      body: JSON.stringify(payload)
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || ("HTTP " + response.status));
    try { sessionStorage.setItem("dirsearch-web-token", $("run-token").value); } catch { /* ignore */ }
    renderJob(data.scan);
    clearTimeout(pollTimer);
    pollTimer = setTimeout(() => pollJob(data.scan.id), 600);
  } catch (error) {
    setRunMessage(error.message, "error");
    $("run-scan").disabled = false;
  }
}

async function stopScan() {
  if (!currentJob) return;
  try {
    const response = await fetch("api/scans/" + currentJob.id + "/stop", {
      method: "POST", headers: backendHeaders()
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || ("HTTP " + response.status));
    setRunMessage("Stopping scan…", "");
  } catch (error) {
    setRunMessage(error.message, "error");
  }
}

function init() {
  restoreConfig();
  renderExtensionChips();
  updateWordlist();
  updateCommand();

  document.querySelectorAll(".profile").forEach((btn) =>
    btn.addEventListener("click", () => applyProfile(btn.dataset.profile)));

  const commandInputs = ["target", "custom-ext", "wordlist-path", "wordlist-categories", "threads",
    "max-rate", "delay", "timeout", "include-status", "exclude-status", "output-format",
    "output-file", "recursive", "depth", "follow", "force-ext", "random-agent", "crawl", "find-backup"];
  for (const id of commandInputs) {
    $(id).addEventListener("input", () => { updateWordlist(); updateCommand(); });
    $(id).addEventListener("change", () => { updateWordlist(); updateCommand(); });
  }
  for (const id of ["preset", "prefixes", "suffixes", "base-words", "wl-ext-variants", "wl-ext-placeholder", "wl-lowercase"]) {
    $(id).addEventListener("input", () => { updateWordlist(); updateCommand(); });
    $(id).addEventListener("change", () => { updateWordlist(); updateCommand(); });
  }

  $("copy-command").addEventListener("click", () =>
    copyText($("command-output").textContent, "Command copied. Run it only on authorized targets."));
  $("download-script").addEventListener("click", () => {
    const script = "#!/usr/bin/env bash\nset -euo pipefail\n# Generated by Dirsearch Web. Only scan targets you own or are authorized to test.\n" +
      $("command-output").textContent + "\n";
    download("run-dirsearch.sh", script, "text/x-shellscript;charset=utf-8");
    toast("Script downloaded");
  });
  $("reset-command").addEventListener("click", () => {
    try { localStorage.removeItem("dirsearch-web-config"); } catch { /* ignore */ }
    $("target").value = "https://example.com";
    $("custom-ext").value = ""; $("wordlist-path").value = ""; $("wordlist-categories").value = "";
    $("include-status").value = ""; $("output-format").value = "json"; $("output-file").value = "report.json";
    for (const id of ["recursive", "follow", "force-ext", "random-agent", "crawl", "find-backup"]) $(id).checked = false;
    applyProfile("standard");
  });

  $("download-wordlist").addEventListener("click", () => {
    download("wordlist.txt", currentWordlist.entries.join("\n") + "\n");
    toast("Wordlist downloaded (" + currentWordlist.count.toLocaleString() + " entries)");
  });
  $("copy-wordlist").addEventListener("click", () =>
    copyText(currentWordlist.entries.join("\n"), "Wordlist copied"));
  $("use-wordlist").addEventListener("click", () => {
    $("wordlist-path").value = "wordlist.txt";
    updateCommand();
    document.getElementById("command").scrollIntoView({ behavior: "smooth" });
    toast("Command now uses -w wordlist.txt");
  });

  $("parse-results").addEventListener("click", parseAndRender);
  $("load-sample").addEventListener("click", () => {
    $("results-input").value = SAMPLE;
    parseAndRender();
    toast("Sample loaded — fake example.com data");
  });
  $("clear-results").addEventListener("click", () => {
    $("results-input").value = "";
    allResults = [];
    $("results-msg").textContent = "";
    renderResults();
  });
  $("results-file").addEventListener("change", async (event) => {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) { toast("File too large (10 MB max)"); return; }
    $("results-input").value = await file.text();
    parseAndRender();
  });
  for (const id of ["filter-query", "filter-status", "filter-priority", "sort-results"]) {
    $(id).addEventListener("input", renderResults);
    $(id).addEventListener("change", renderResults);
  }
  $("export-csv").addEventListener("click", () => {
    download("dirsearch-findings.csv", L.resultsToCsv(filteredResults), "text/csv;charset=utf-8");
    toast("CSV exported");
  });
  $("export-json").addEventListener("click", () => {
    download("dirsearch-findings.json", JSON.stringify(filteredResults, null, 2) + "\n", "application/json;charset=utf-8");
    toast("JSON exported");
  });
  $("copy-urls").addEventListener("click", () => {
    const base = L.normalizeTarget($("target").value);
    const urls = filteredResults.map((r) =>
      /^https?:\/\//i.test(r.url) ? r.url : (base.ok ? new URL(r.path, base.url).toString() : r.path));
    copyText(urls.join("\n"), urls.length + " URLs copied");
  });

  /* Run panel wiring */
  try { $("run-token").value = sessionStorage.getItem("dirsearch-web-token") || ""; } catch { /* ignore */ }
  $("run-target").value = $("target").value;
  $("run-target").addEventListener("input", () => { $("target").value = $("run-target").value; updateCommand(); });
  $("target").addEventListener("input", () => { $("run-target").value = $("target").value; });
  $("run-profile").addEventListener("change", () => applyProfile($("run-profile").value));
  document.querySelectorAll(".profile").forEach((btn) =>
    btn.addEventListener("click", () => { $("run-profile").value = btn.dataset.profile; }));
  $("run-scan").addEventListener("click", startScan);
  $("stop-scan").addEventListener("click", stopScan);
  $("send-to-parser").addEventListener("click", () => {
    if (!currentJob || !currentJob.findings.length) return;
    $("results-input").value = currentJob.findings.map((f) =>
      f.status + " - " + (f.size == null ? "0B" : f.size + "B") + " - " + f.url +
      (f.redirect ? " -> " + f.redirect : "")).join("\n");
    parseAndRender();
    document.getElementById("results").scrollIntoView({ behavior: "smooth" });
    toast("Findings sent to parser");
  });
  checkBackend();
}

document.addEventListener("DOMContentLoaded", init);
