#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// D507 amendment (owner 2026-12-04, decision row D563): each shipped provider's SOURCE SELECTION (which sources are tried, in
// what order, and which failures move to the next one) is pinned to the reference app's selection function, not only to its
// transport or parser. The pins live in cli/internal/quota/routes.registry.json "selections"; reference-map.json "tools" names
// the same function as each tool's "selection" (outside "aspects": it pins a function, it maps no paths).
//
//   node scripts/route-selectors.mjs --check            offline: registry and reference-map agree, pins are well formed, every
//                                                       "ours" symbol exists in this repository, every order names known routes.
//   node scripts/route-selectors.mjs --check --online   also fetches each pinned file at its pinned commit and proves the stored
//                                                       bodyHash (pin integrity; fails on mismatch), then compares with upstream.
//                                                       Files are read through the GitHub API (GITHUB_TOKEN or GH_TOKEN optional),
//                                                       and from raw.githubusercontent.com when the API does not answer.
//   node scripts/route-selectors.mjs --upstream [--json] fetches each pinned function at the reference's default branch and reports
//                                                       unchanged / changed / moved / missing per provider, and lists our recorded
//                                                       deviations. Exit 10 when any selector changed upstream, 11 when
//                                                       some pinned file could not be fetched (retry), 0 otherwise.
//                                                       Run weekly (coordinator cron) and on any pin or privacy change (repo-checks).
//   node scripts/route-selectors.mjs --pin <provider>   after review: move that provider's pins to the default branch head
//                                                       (commit, lines, bodyHash), rewriting routes.registry.json.
//   node scripts/route-selectors.mjs --hash <file> <symbol>   print lines and bodyHash of a symbol in a local file.
//
// A function body is located by symbol (see findSymbol), cut at its matching brace with strings and comments skipped, then
// normalized (comments dropped, whitespace collapsed) before hashing, so reformatting does not count as a change.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const REGISTRY = join(ROOT, "cli/internal/quota/routes.registry.json");
export const REFERENCE_MAP = join(ROOT, "scripts/merge-gates/reference-map.json");
export const PANEL = { "CodexBar": "steipete/CodexBar", "Pulse": "qunqin24/Pulse", "Token Monitor": "Javis603/token-monitor", "ccusage": "ccusage/ccusage" };
// reference-map.json spells Token Monitor without the space.
const MAP_APP = { "Token Monitor": "TokenMonitor" };
export const FAILURE_CLASSES = ["missing_credential", "needs_refresh", "unauthorized", "forbidden", "not_found", "rate_limited", "server_error",
  "network", "timeout", "invalid_response", "unsupported", "no_figures", "runtime_missing", "runtime_error", "any"];
const SHA = /^[0-9a-f]{40}$/;
const HASH = /^sha256:[0-9a-f]{64}$/;
const JS_LINE_TERMINATOR = /\r\n|[\n\r\u2028\u2029]/;

// ---- body extraction ------------------------------------------------------------------------------------------------------

// Scans src from i and returns the index just past a literal or comment starting at i, or -1 when none starts there.
function skipLexeme(src, i, lang) {
  const c = src[i], n = src[i + 1];
  if (c === "/" && n === "/") {
    const end = src.slice(i + 2).search(lang === "js" ? JS_LINE_TERMINATOR : /\n/);
    return end < 0 ? src.length : i + 2 + end;
  }
  if (c === "/" && n === "*") {
    // Swift block comments nest.
    let depth = 0, j = i;
    while (j < src.length) {
      if (src[j] === "/" && src[j + 1] === "*") { depth++; j += 2; continue; }
      if (src[j] === "*" && src[j + 1] === "/") { depth--; j += 2; if (depth === 0 || lang !== "swift") return j; continue; }
      j++;
    }
    return src.length;
  }
  if (lang === "swift" && src.startsWith('"""', i)) { const e = src.indexOf('"""', i + 3); return e < 0 ? src.length : e + 3; }
  const quotes = lang === "swift" ? '"' : lang === "go" ? '"\x60' : '"\'\x60';
  if (quotes.includes(c) || (lang === "go" && c === "'")) {
    let j = i + 1;
    while (j < src.length && src[j] !== c) {
      if (src[j] === "\\" && c !== "\x60") j += lang === "js" && src.startsWith("\r\n", j + 1) ? 2 : 1;
      else if (c !== "\x60" && src[j] === "\n") break; // unterminated: stop at the line end
      j++;
    }
    return j + 1;
  }
  if (lang === "js" && c === "/") {
    // A regex literal follows an operator or an opening bracket, never a value.
    let k = i - 1;
    while (k >= 0 && /\s/.test(src[k])) k--;
    if (k < 0 || "(,=:[!&|?{};+-*%<>~^".includes(src[k]) || /\b(return|typeof|case|of|in)$/.test(src.slice(Math.max(0, k - 6), k + 1))) {
      let j = i + 1, cls = false;
      while (j < src.length && !JS_LINE_TERMINATOR.test(src[j])) {
        if (src[j] === "\\") { j += 2; continue; }
        if (src[j] === "[") cls = true; else if (src[j] === "]") cls = false;
        else if (src[j] === "/" && !cls) return j + 1;
        j++;
      }
    }
  }
  return -1;
}

export function langOf(path) {
  if (path.endsWith(".swift")) return "swift";
  if (path.endsWith(".go")) return "go";
  if (/\.(m?js|cjs|ts|tsx)$/.test(path)) return "js";
  throw new Error("unsupported language: " + path);
}

// The index of the brace that closes the one at open, or -1.
function matchBrace(src, open, lang) {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const e = skipLexeme(src, i, lang);
    if (e >= 0) { i = e - 1; continue; }
    if (src[i] === "{") depth++;
    else if (src[i] === "}" && --depth === 0) return i;
  }
  return -1;
}

// The first "{" at or after from that is code (not in a string or comment) and outside parentheses and brackets, so a
// parameter default such as "options = {}" or a Go "interface{}" parameter is not taken for the body.
function nextBrace(src, from, lang) {
  let depth = 0;
  for (let i = from; i < src.length; i++) {
    const e = skipLexeme(src, i, lang);
    if (e >= 0) { i = e - 1; continue; }
    if (src[i] === "(" || src[i] === "[") depth++;
    else if ((src[i] === ")" || src[i] === "]") && depth > 0) depth--;
    else if (src[i] === "{" && depth === 0) return i;
  }
  return -1;
}

const esc = (s) => s.replace(/[.*+?^$()|[\]\\{}]/g, "\\$&");

// Every code position (outside strings and comments) where re matches within [from, to).
function codeMatches(src, re, from, to, lang) {
  const out = [];
  const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g");
  g.lastIndex = from;
  const masked = maskLexemes(src, lang);
  let m;
  while ((m = g.exec(masked)) && m.index < to) {
    out.push(m.index);
    if (m[0].length === 0) g.lastIndex++;
  }
  return out;
}

// src with literals and comments masked (same length and line boundaries), so patterns only see code.
const maskCache = new Map();
function maskLexemes(src, lang) {
  const key = lang + "\0" + src;
  if (maskCache.has(key)) return maskCache.get(key);
  let out = "";
  for (let i = 0; i < src.length; i++) {
    const e = skipLexeme(src, i, lang);
    if (e >= 0) {
      out += src.slice(i, e).replace(lang === "js" ? /[^\n\r\u2028\u2029]/g : /[^\n]/g, " ");
      i = e - 1;
      continue;
    }
    out += src[i];
  }
  maskCache.set(key, out);
  return out;
}

// findSymbol(src, lang, symbol): "name", "Type.name" (inside struct/class/enum/extension/actor Type), or a Swift labelled
// name such as "fetch(source:" for an overload. Declarations tried in order: func/function (also Go methods), const/let/var
// assigned a function, a JS method, then a closure argument "name: {" (CodexBar's inline resolveStrategies). Exactly one
// match is required at the first kind that matches anything; more is an error, so a pin is never silently ambiguous.
export function findSymbol(src, lang, symbol) {
  let from = 0, to = src.length, name = symbol;
  const dot = symbol.indexOf(".");
  if (dot > 0 && !symbol.slice(0, dot).includes("(")) {
    const type = symbol.slice(0, dot);
    name = symbol.slice(dot + 1);
    const decl = codeMatches(src, new RegExp("\\b(?:struct|class|enum|extension|actor|protocol|type)\\s+" + esc(type) + "\\b"), 0, src.length, lang);
    if (decl.length === 0) return { error: "type " + type + " not found" };
    // A type may be extended several times: search every body.
    const bodies = [];
    for (const d of decl) {
      const open = nextBrace(src, d, lang), close = open < 0 ? -1 : matchBrace(src, open, lang);
      if (close > 0) bodies.push([open, close]);
    }
    const hits = bodies.flatMap(([a, b]) => findIn(src, lang, name, a, b).map((h) => h));
    return pick(hits, symbol);
  }
  return pick(findIn(src, lang, name, from, to), symbol);
}

function declPatterns(name, lang) {
  const labelled = name.includes("(");
  const n = labelled ? esc(name) : esc(name) + "\\s*(?:<[^>{]*>)?\\s*\\(";
  const kinds = [new RegExp("\\bfunc\\s+(?:\\([^)]*\\)\\s*)?" + n)];
  if (lang === "js") {
    kinds.push(new RegExp("\\bfunction\\s*\\*?\\s*" + n));
    kinds.push(new RegExp("\\b(?:const|let|var)\\s+" + esc(name) + "\\s*=\\s*(?:async\\s*)?(?:function\\b|\\([^)]*\\)\\s*=>|[A-Za-z_$][\\w$]*\\s*=>)"));
    kinds.push(new RegExp("^[ \\t]*(?:static\\s+)?(?:async\\s+)?" + esc(name) + "\\s*\\([^)]*\\)\\s*\\{", "m"));
  }
  if (lang === "swift") kinds.push(new RegExp("\\b" + esc(name) + "\\s*:\\s*\\{"));
  return kinds;
}

function findIn(src, lang, name, from, to) {
  for (const re of declPatterns(name, lang)) {
    const hits = codeMatches(src, re, from, to, lang);
    if (hits.length) return hits;
  }
  return [];
}

function pick(hits, symbol) {
  if (hits.length === 0) return { error: "symbol " + symbol + " not found" };
  if (hits.length > 1) return { error: "symbol " + symbol + " is ambiguous (" + hits.length + " declarations); qualify it with its type or Swift labels" };
  return { at: hits[0] };
}

// Keep literals verbatim and collapse each run of whitespace to one newline or one space.
// In JavaScript a line terminator in a block comment also counts for automatic semicolon insertion.
export function normalize(text, lang) {
  const parts = [];
  let code = "";
  const flush = () => {
    if (lang === "js") code = code.replace(/\r\n|[\r\u2028\u2029]/g, "\n");
    if (code) parts.push(code.replace(/[^\S\n]*\n\s*/g, "\n").replace(/[^\S\n]+/g, " "));
    code = "";
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i], n = text[i + 1];
    const e = skipLexeme(text, i, lang);
    if (e >= 0) {
      if (c === "/" && (n === "/" || n === "*")) {
        code += lang === "js" && n === "*" && JS_LINE_TERMINATOR.test(text.slice(i, e)) ? "\n" : " ";
      }
      else { flush(); parts.push(text.slice(i, e)); }
      i = e - 1;
      continue;
    }
    code += c;
  }
  flush();
  return parts.join("").trim();
}

// extract(src, path, symbol) -> {lines: "a-b", body, bodyHash} or {error}.
export function extract(src, path, symbol) {
  const lang = langOf(path);
  const f = findSymbol(src, lang, symbol);
  if (f.error) return { error: f.error };
  const open = nextBrace(src, f.at, lang);
  const close = open < 0 ? -1 : matchBrace(src, open, lang);
  if (close < 0) return { error: "symbol " + symbol + " has no balanced body" };
  // From the start of the declaration's line (so attributes and modifiers on that line count).
  const newline = lang === "js" ? JS_LINE_TERMINATOR : /\n/;
  const beforeSymbol = src.slice(0, f.at).split(newline);
  const start = f.at - beforeSymbol.at(-1).length;
  const body = src.slice(start, close + 1);
  const hash = "sha256:" + createHash("sha256").update(normalize(body, lang)).digest("hex");
  return { lines: beforeSymbol.length + "-" + (beforeSymbol.length - 1 + body.split(newline).length), body, bodyHash: hash };
}

// ---- registry ---------------------------------------------------------------------------------------------------------------

export function loadRegistry(path = REGISTRY) { return JSON.parse(readFileSync(path, "utf8")); }
export function loadReferenceMap(path = REFERENCE_MAP) { return JSON.parse(readFileSync(path, "utf8")); }

// The selections and the one read rhythm (#3166), which is pinned and compared the same way under the name "rhythm".
// The rhythm belongs to no one tool, so its authorities name their own app.
const pinned = (registry) => [...(registry.selections ?? []), ...(registry.rhythm ? [{ ...registry.rhythm, provider: "rhythm" }] : [])];

// A copy of the registry with each authority's app and repo filled in. The primary is declared once, in reference-map.json:
// the tool's quota primary (its local primary for a local-history route). An authority that states its own app keeps it.
export function withPrimaries(registry, referenceMap = loadReferenceMap()) {
  const full = structuredClone(registry);
  const tools = new Map((referenceMap.tools ?? []).map((t) => [t.tool, t]));
  const fill = (authority, tool, aspect) => {
    const app = tools.get(tool)?.aspects?.[aspect]?.primary?.app;
    if (!authority || authority.app || !app) return;
    authority.app = Object.keys(MAP_APP).find((name) => MAP_APP[name] === app) ?? app;
    authority.repo = referenceMap.repos?.[app]?.replace("https://github.com/", "");
  };
  const toolOf = (provider) => (full.selections ?? []).find((s) => s.provider === provider)?.mapTool ?? provider;
  for (const r of full.routes ?? []) fill(r.authority, toolOf(r.reader), r.status === "local" ? "local" : "quota");
  for (const s of full.selections ?? []) fill(s.authority, s.mapTool ?? s.provider, "quota");
  return full;
}

// Every pinned reference function, as {provider, role, app, repo, commit, path, symbol, lines, bodyHash}.
export function pins(registry) {
  const out = [];
  for (const s of pinned(withPrimaries(registry))) {
    const refs = [];
    if (s.authority) refs.push(["authority", s.authority]);
    for (const a of s.alsoCovered ?? []) refs.push(["alsoCovered", a]);
    for (const [role, a] of refs) for (const f of a.functions ?? []) out.push({ provider: s.provider, role, app: a.app, repo: a.repo, commit: a.commit, ...f });
  }
  return out;
}

// What a selection and the rhythm share: our function, the tests, the pinned reference bodies and the deviations.
function checkPinned(problems, where, s, readOurs) {
  if (!s.ours?.path || !s.ours?.symbol) problems.push(where + ": ours needs a path and a symbol");
  else {
    let src = null;
    try { src = readOurs(s.ours.path); } catch { problems.push(where + ": ours " + s.ours.path + " is not in this repository"); }
    if (src !== null) { const e = extract(src, s.ours.path, s.ours.symbol); if (e.error) problems.push(where + ": ours " + s.ours.path + ": " + e.error); }
  }
  if (!Array.isArray(s.guards) || s.guards.length === 0) problems.push(where + ": guards must name the tests that exercise this order");
  if (!s.authority && !(s.noAuthority && s.noAuthority.length >= 20)) problems.push(where + ": no authority and no searched-apps reason (noAuthority)");
  const refs = [s.authority, ...(s.alsoCovered ?? [])].filter(Boolean);
  for (const a of refs) {
    if (PANEL[a.app] !== a.repo) problems.push(where + ": " + a.app + " (" + a.repo + ") is not a reference-panel app and repo");
    if (!SHA.test(a.commit ?? "")) problems.push(where + ": " + a.app + " pin " + a.commit + " is not a full commit");
    if (!a.licence) problems.push(where + ": " + a.app + " has no licence at the pin");
    if (!Array.isArray(a.functions) || a.functions.length === 0) problems.push(where + ": " + a.app + " pins no function");
    for (const f of a.functions ?? []) {
      if (!f.path || !f.symbol || !/^\d+-\d+$/.test(f.lines ?? "") || !HASH.test(f.bodyHash ?? "")) problems.push(where + ": " + a.app + " function " + JSON.stringify(f) + " needs path, symbol, lines and a sha256 bodyHash");
    }
  }
  for (const d of s.deviations ?? []) {
    if (!d.behaviour || !d.reason || !/^(D\d+|b\d+-owner-\d+|#\d+)/.test(d.decision ?? "")) problems.push(where + ": deviation " + JSON.stringify(d) + " needs behaviour, reason and the decision row (Dnnn) that allows it");
  }
}

// Offline consistency problems (strings); empty means consistent.
export function checkOffline(registry, referenceMap, readOurs = (p) => readFileSync(join(ROOT, p), "utf8")) {
  const problems = [];
  const routeIds = new Set((registry.routes ?? []).map((r) => r.id));
  const seen = new Set();
  const sels = withPrimaries(registry, referenceMap).selections ?? [];
  if (sels.length === 0) problems.push("routes.registry.json has no selections");
  if (!registry.rhythm) problems.push("routes.registry.json has no rhythm");
  else checkPinned(problems, "rhythm", registry.rhythm, readOurs);
  for (const s of sels) {
    const where = "selection " + s.provider;
    if (!(s.choice && s.choice.length >= 20)) problems.push(where + ": no choice between two readings");
    if (!s.provider || seen.has(s.provider)) problems.push(where + ": provider missing or listed twice");
    seen.add(s.provider);
    if (!Array.isArray(s.order) || s.order.length === 0) problems.push(where + ": no order");
    for (const id of s.order ?? []) if (!routeIds.has(id)) problems.push(where + ": order names " + id + ", which is not a route in the registry");
    for (const k of ["fallbackOn", "stopOn"]) {
      if (!Array.isArray(s[k])) { problems.push(where + ": " + k + " must be a list"); continue; }
      for (const c of s[k]) if (!FAILURE_CLASSES.includes(c)) problems.push(where + ": " + k + " has unknown failure class " + c);
    }
    for (const c of s.fallbackOn ?? []) if ((s.stopOn ?? []).includes(c)) problems.push(where + ": " + c + " is both a fallback and a stop");
    checkPinned(problems, where, s, readOurs);
  }
  // reference-map.json: each tool's "selection" names the authority's first pinned function.
  const tools = new Map((referenceMap.tools ?? []).map((t) => [t.tool, t]));
  for (const s of sels) {
    const tool = tools.get(s.mapTool ?? s.provider);
    const asp = tool?.selection;
    if (!s.authority) { if (asp) problems.push("reference-map " + (s.mapTool ?? s.provider) + ": a selection but the registry names no authority"); continue; }
    if (!tool) { problems.push("reference-map has no tool " + (s.mapTool ?? s.provider) + " for selection " + s.provider + " (set mapTool)"); continue; }
    if (!asp) { problems.push("reference-map " + tool.tool + ": no selection for the registry's pinned selector"); continue; }
    const first = s.authority.functions[0];
    const want = { app: MAP_APP[s.authority.app] ?? s.authority.app, sha: s.authority.commit.slice(0, 8), file: first.path, symbol: first.symbol };
    for (const k of Object.keys(want)) if (asp[k] !== want[k]) problems.push("reference-map " + tool.tool + ".selection." + k + " is " + asp[k] + ", the registry pins " + want[k]);
  }
  return problems;
}

// ---- online -----------------------------------------------------------------------------------------------------------------

const RETRY_MS = 3000, TIMEOUT_MS = 20_000;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// One GET, asked again once after a few seconds when the host answers 5xx.
async function ask(url, headers, get, sleep) {
  const once = () => get(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  const r = await once();
  if (r.status < 500) return r;
  await sleep(RETRY_MS);
  return await once();
}

// The file's text, or null when it is not there (404). The GitHub API is asked first, the raw download host only when the API
// does not answer (any other status, such as a 403 or 429 rate limit, or no response). Throws when neither way reads the file.
// The optional token (GITHUB_TOKEN or GH_TOKEN) goes to api.github.com only.
export async function fetchRaw(repo, ref, path, get = globalThis.fetch, { env = process.env, sleep = pause } = {}) {
  const file = path.split("/").map(encodeURIComponent).join("/");
  const agent = { "user-agent": "modelplan-route-selectors" };
  const token = (env.GITHUB_TOKEN || env.GH_TOKEN || "").trim();
  const api = "https://api.github.com/repos/" + repo + "/contents/" + file + "?ref=" + encodeURIComponent(ref);
  let apiFailure;
  try {
    const r = await ask(api, { ...agent, accept: "application/vnd.github.raw+json", ...(token && { authorization: "Bearer " + token }) }, get, sleep);
    if (r.status === 404) return null;
    if (r.ok) return await r.text();
    apiFailure = "HTTP " + r.status;
  } catch {
    // The error's own text is dropped: fetch quotes a header value it rejects, which here would be the token.
    apiFailure = "no response";
  }
  const url = "https://raw.githubusercontent.com/" + repo + "/" + ref + "/" + file;
  try {
    const r = await ask(url, agent, get, sleep);
    if (r.status === 404) return null;
    if (!r.ok) throw new Error("HTTP " + r.status);
    return await r.text();
  } catch (e) {
    throw new Error("GET " + url + ": " + (e.message ?? e) + " (GitHub API first: " + apiFailure + ")");
  }
}

// Compares one pin with a ref: {state: unchanged|changed|moved|missing|error, lines?, bodyHash?, detail?}.
export async function comparePin(pin, ref, get, options) {
  let src;
  try { src = await fetchRaw(pin.repo, ref, pin.path, get, options); } catch (e) { return { state: "error", detail: String(e.message ?? e) }; }
  if (src === null) return { state: "missing", detail: pin.path + " is not in " + pin.repo + "@" + ref };
  const e = extract(src, pin.path, pin.symbol);
  if (e.error) return { state: "moved", detail: e.error + " in " + pin.path };
  return { state: e.bodyHash === pin.bodyHash ? "unchanged" : "changed", lines: e.lines, bodyHash: e.bodyHash };
}

export async function verifyPins(registry, get, options) {
  const problems = [];
  await Promise.all(pins(registry).map(async (p) => {
    const r = await comparePin(p, p.commit, get, options);
    if (r.state === "error") problems.push(p.provider + " " + p.app + " " + p.symbol + ": could not fetch the pinned file (" + r.detail + ")");
    else if (r.state !== "unchanged") problems.push(p.provider + " " + p.app + " " + p.symbol + ": the pin does not match " + p.app + "@" + p.commit.slice(0, 8) + " (" + r.state + (r.detail ? ": " + r.detail : "") + ")");
    else if (r.lines !== p.lines) problems.push(p.provider + " " + p.app + " " + p.symbol + ": lines are " + r.lines + " at the pin, the registry says " + p.lines);
  }));
  return problems.sort();
}

export async function upstreamReport(registry, get, options) {
  const rows = await Promise.all(pins(registry).map(async (p) => ({ ...p, result: await comparePin(p, "HEAD", get, options) })));
  const deviations = pinned(registry).flatMap((s) => (s.deviations ?? []).map((d) => ({ provider: s.provider, ...d })));
  // incomplete: some pinned file could not be fetched (network, rate limit, 5xx); not drift, retry later (macrevb-1503-4).
  return { rows, deviations, changed: rows.some((r) => r.result.state !== "unchanged" && r.result.state !== "error"), incomplete: rows.some((r) => r.result.state === "error") };
}

export function formatReport(rep) {
  const out = ["Route selectors vs reference default branches (D507 amendment)", ""];
  for (const r of rep.rows) {
    const s = r.result;
    out.push([r.provider.padEnd(12), r.role.padEnd(11), (r.app + "@" + r.commit.slice(0, 8)).padEnd(22), (r.path.split("/").pop() + " " + r.symbol).padEnd(70), s.state.toUpperCase() + (s.detail ? " (" + s.detail + ")" : s.state === "changed" ? " (now lines " + s.lines + ")" : "")].join(" "));
  }
  out.push("", "Recorded deviations (where ours differs from the reference, with the decision that allows it; they never fail CI):");
  for (const d of rep.deviations) out.push("- " + d.provider + ": " + d.behaviour + " [" + d.decision + "] " + d.reason);
  if (rep.changed) out.push("", "A changed selector: review the upstream diff against ours, then port, record a deviation, or re-pin with --pin <provider>.");
  return out.join("\n");
}

async function repin(registry, provider, get) {
  const s = provider === "rhythm" ? registry.rhythm : (registry.selections ?? []).find((x) => x.provider === provider);
  if (!s) throw new Error("no selection " + provider);
  // Repositories come from the filled copy; only commits, lines and hashes are written back to the registry.
  const full = provider === "rhythm" ? s : withPrimaries(registry).selections.find((x) => x.provider === provider);
  const refs = (x) => [x.authority, ...(x.alsoCovered ?? [])].filter(Boolean);
  for (const [i, a] of refs(s).entries()) {
    const { repo, app } = refs(full)[i];
    const r = await get("https://api.github.com/repos/" + repo + "/commits/HEAD", { headers: { accept: "application/vnd.github.sha", "user-agent": "modelplan-route-selectors" } });
    if (!r.ok) throw new Error(repo + " HEAD: HTTP " + r.status);
    const head = (await r.text()).trim();
    for (const f of a.functions) {
      const c = await comparePin({ ...f, repo }, head, get);
      if (c.state !== "unchanged" && c.state !== "changed") throw new Error(app + " " + f.symbol + ": " + c.state + " " + (c.detail ?? ""));
      f.lines = c.lines; f.bodyHash = c.bodyHash;
    }
    a.commit = head;
  }
}

async function main(argv) {
  const has = (f) => argv.includes(f);
  const arg = (f) => { const i = argv.indexOf(f); return i < 0 ? null : argv[i + 1] ?? null; };
  if (has("--hash")) {
    const [file, symbol] = [arg("--hash"), argv[argv.indexOf("--hash") + 2]];
    const e = extract(readFileSync(file, "utf8"), file, symbol);
    console.log(JSON.stringify(e.error ? e : { lines: e.lines, bodyHash: e.bodyHash }));
    return e.error ? 1 : 0;
  }
  const registry = loadRegistry();
  if (has("--check")) {
    const problems = checkOffline(registry, loadReferenceMap());
    if (has("--online")) problems.push(...await verifyPins(registry));
    for (const p of problems) console.log("::error title=route selector pins::" + p);
    if (problems.length === 0) console.log("route selector pins consistent (" + pins(registry).length + " pinned functions, " + (registry.selections ?? []).length + " providers)");
    if (has("--online") && problems.length === 0) {
      const rep = await upstreamReport(registry);
      console.log(formatReport(rep));
      // On a pin or privacy change upstream drift is reported, not a failure: the weekly run turns it into work.
      for (const r of rep.rows.filter((x) => x.result.state !== "unchanged")) console.log("::warning title=reference selector " + r.result.state + "::" + r.provider + " " + r.app + " " + r.symbol);
    }
    return problems.length ? 1 : 0;
  }
  if (has("--upstream")) {
    const rep = await upstreamReport(registry);
    console.log(has("--json") ? JSON.stringify(rep, null, 2) : formatReport(rep));
    // 10: a selector changed (work); 11: the comparison is incomplete (fetch failures; retry); 0: all unchanged.
    return rep.changed ? 10 : rep.incomplete ? 11 : 0;
  }
  if (has("--pin")) {
    await repin(registry, arg("--pin"), globalThis.fetch);
    writeFileSync(REGISTRY, JSON.stringify(registry, null, 2) + "\n");
    console.log("re-pinned " + arg("--pin") + "; update reference-map.json's selection aspect if the authority sha changed (--check says so)");
    return 0;
  }
  console.error("usage: route-selectors.mjs --check [--online] | --upstream [--json] | --pin <provider> | --hash <file> <symbol>");
  return 2;
}

if (import.meta.url === "file://" + process.argv[1]) process.exit(await main(process.argv.slice(2)));
