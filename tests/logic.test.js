"use strict";
const assert = require("node:assert/strict");
const L = require("../logic.js");

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log("ok - " + name);
}

test("normalizeTarget adds https and validates", () => {
  assert.equal(L.normalizeTarget("example.com").url, "https://example.com/");
  assert.equal(L.normalizeTarget("https://example.com/app").host, "example.com");
  assert.equal(L.normalizeTarget("ftp://example.com").ok, false);
  assert.equal(L.normalizeTarget("https://user:pass@example.com").ok, false);
  assert.equal(L.normalizeTarget("").ok, false);
  assert.equal(L.normalizeTarget("not a url").ok, false);
});

test("shellQuote escapes dangerous input", () => {
  assert.equal(L.shellQuote("https://example.com/"), "https://example.com/");
  assert.equal(L.shellQuote("a; rm -rf /"), "'a; rm -rf /'");
  assert.equal(L.shellQuote("it's"), "'it'\\''s'");
});

test("buildCommand produces a sane dirsearch command", () => {
  const built = L.buildCommand({
    target: "example.com", extensions: ["php", "html"], threads: 20,
    maxRate: 50, excludeStatus: "404", outputFormat: "json", outputFile: "report.json"
  });
  assert.equal(built.ok, true);
  assert.match(built.command, /^dirsearch -u https:\/\/example\.com\/ -e php,html/);
  assert.match(built.command, /-t 20/);
  assert.match(built.command, /--max-rate=50/);
  assert.match(built.command, /-x 404/);
  assert.match(built.command, /-O json -o report\.json/);
});

test("buildCommand rejects bad status specs and warns on hammering", () => {
  const bad = L.buildCommand({ target: "https://example.com", includeStatus: "999" });
  assert.equal(bad.ok, false);
  const loud = L.buildCommand({ target: "https://example.com", threads: 150 });
  assert.ok(loud.warnings.some((w) => /Threads above 50/.test(w)));
  assert.ok(loud.warnings.some((w) => /rate cap/.test(w)));
});

test("buildCommand recursive + wordlist + categories", () => {
  const built = L.buildCommand({
    target: "https://example.com", recursive: true, depth: 3,
    wordlist: "my list.txt", followRedirects: true
  });
  assert.match(built.command, /-w 'my list\.txt'/);
  assert.match(built.command, /-r --max-recursion-depth=3/);
  assert.match(built.command, /-F/);
  const cats = L.buildCommand({ target: "https://example.com", wordlistCategories: "common,web" });
  assert.match(cats.command, /--wordlist-categories=common,web/);
});

test("estimateRequests grows with force-extensions and recursion", () => {
  const plain = L.estimateRequests(1000, 3, false, false, 1);
  const forced = L.estimateRequests(1000, 3, true, false, 1);
  const deep = L.estimateRequests(1000, 3, false, true, 3);
  assert.ok(forced > plain);
  assert.ok(deep > plain);
  assert.equal(L.estimateRequests(0, 0, false, false, 1), 0);
});

test("buildWordlist expands, dedupes, and caps", () => {
  const wl = L.buildWordlist({
    preset: "admin", baseText: "admin\ncustom-route\ncustom-route",
    prefixes: "api", extensions: ["php"], includeExtVariants: true, lowercase: true
  });
  assert.ok(wl.entries.includes("admin"));
  assert.ok(wl.entries.includes("api/admin"));
  assert.ok(wl.entries.includes("custom-route.php"));
  assert.equal(wl.entries.filter((e) => e === "custom-route").length, 1);
  const capped = L.buildWordlist({ preset: "common", extensions: ["php", "html", "js", "json"], includeExtVariants: true, cap: 100 });
  assert.equal(capped.count, 100);
  assert.equal(capped.truncated, true);
});

test("parseResults handles console output with redirects", () => {
  const parsed = L.parseResults([
    "[12:03:01] 200 - 1KB - /admin/",
    "[12:03:02] 301 - 123B - /login -> https://example.com/login/",
    "Target: https://example.com",
    "garbage line"
  ].join("\n"));
  assert.equal(parsed.format, "text");
  assert.equal(parsed.results.length, 2);
  assert.equal(parsed.results[0].status, 200);
  assert.equal(parsed.results[0].size, 1024);
  assert.equal(parsed.results[1].redirect, "https://example.com/login/");
  assert.ok(parsed.skipped >= 2);
});

test("parseResults handles JSON and CSV reports", () => {
  const json = L.parseResults(JSON.stringify({
    results: [{ url: "https://example.com/.env", status: 403, "content-length": 512 }]
  }));
  assert.equal(json.format, "json");
  assert.equal(json.results[0].path, "/.env");
  assert.equal(json.results[0].priority, "high");

  const csv = L.parseResults("url,status,size\nhttps://example.com/admin,200,2048\nhttps://example.com/old,301,0");
  assert.equal(csv.format, "csv");
  assert.equal(csv.results.length, 2);
  assert.equal(csv.results[0].size, 2048);
});

test("parseResults dedupes and handles bare URLs", () => {
  const parsed = L.parseResults("https://example.com/admin\nhttps://example.com/admin\n/login");
  assert.equal(parsed.results.length, 2);
});

test("summarize + filter + sort by priority", () => {
  const { results } = L.parseResults([
    "[12:00:00] 200 - 1KB - /about",
    "[12:00:01] 403 - 512B - /.env",
    "[12:00:02] 301 - 0B - /old -> https://example.com/new"
  ].join("\n"));
  const summary = L.summarizeResults(results);
  assert.equal(summary.total, 3);
  assert.equal(summary.byClass["2xx"], 1);
  assert.equal(summary.byPriority.high, 1);
  const filtered = L.filterResults(results, { status: "4xx" });
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].path, "/.env");
  const sorted = L.filterResults(results, { sort: "priority" });
  assert.equal(sorted[0].path, "/.env");
});

test("resultsToCsv escapes and includes header", () => {
  const { results } = L.parseResults("[12:00:00] 200 - 1KB - /admin/");
  const csv = L.resultsToCsv(results);
  assert.match(csv, /^status,url,path,size_bytes,redirect,priority\n/);
  assert.match(csv, /200,\/admin\/,\/admin\/,1024,,medium/);
});

test("formatBytes and parseSize round-trip roughly", () => {
  assert.equal(L.parseSize("1KB"), 1024);
  assert.equal(L.parseSize("2MB"), 2 * 1024 * 1024);
  assert.equal(L.formatBytes(512), "512 B");
  assert.equal(L.formatBytes(1536), "1.5 KB");
  assert.equal(L.formatBytes(null), "—");
});

console.log("\n" + passed + " tests passed");
