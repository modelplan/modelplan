// SPDX-License-Identifier: MIT
// D507 amendment (owner 2026-12-04, row D563): route selector pins. Run: node --test scripts/tests/route-selectors.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkOffline, comparePin, extract, fetchRaw, findSymbol, formatReport, loadReferenceMap, loadRegistry, pins, upstreamReport, verifyPins, withPrimaries } from "../route-selectors.mjs";

const swift = `struct A: ProviderFetchStrategy {
    func shouldFallback(on error: Error) -> Bool {
        // a comment with a { brace
        let s = "a } string"
        return true
    }
}
struct B: ProviderFetchStrategy {
    func shouldFallback(on _: Error) -> Bool { false }
    func fetch(source: UsageSource = .automatic) async -> Int { 1 }
    func fetch(account: String) async -> Int { 2 }
}
enum D {
    static let descriptor = Descriptor(pipeline: Pipeline(resolveStrategies: { _ in [A(), B()] }))
    private static func resolveStrategies(context: Ctx) async -> [Any] {
        switch context.mode { case .auto: return [A()] }
    }
}
let x = """
func shouldFallback() { not code }
"""
`;

test("swift: a type-qualified method, Swift labels for overloads, and ambiguity is an error", () => {
  const a = extract(swift, "x.swift", "A.shouldFallback");
  assert.equal(a.lines, "2-6");
  assert.match(a.body, /a \} string/);
  assert.equal(extract(swift, "x.swift", "B.shouldFallback").lines, "9-9");
  assert.match(extract(swift, "x.swift", "shouldFallback").error, /ambiguous \(2 declarations\)/, "the one in the multi-line string does not count");
  assert.equal(extract(swift, "x.swift", "fetch(source:").lines, "10-10");
  assert.match(extract(swift, "x.swift", "fetch").error, /ambiguous/);
  assert.match(extract(swift, "x.swift", "nope").error, /not found/);
  assert.match(extract(swift, "x.swift", "Missing.shouldFallback").error, /type Missing not found/);
});

test("swift: a declared function wins over a closure argument of the same name; an inline closure is found when it is the only one", () => {
  assert.equal(extract(swift, "x.swift", "resolveStrategies").lines, "15-17");
  const inline = "let d = Descriptor(pipeline: Pipeline(resolveStrategies: { _ in [KiroCLIFetchStrategy()] }))\n";
  const e = extract(inline, "k.swift", "resolveStrategies");
  assert.equal(e.lines, "1-1");
  assert.match(e.body, /KiroCLIFetchStrategy/);
});

test("js: default {} parameters, arrow functions, methods, regex literals and template strings", () => {
  const js = [
    "async function fetchZaiLimits(options = {}, deps = {}) {",
    "  const re = /[{}]/g; const t = `${a} }`;",
    "  if (x) { return 1 }",
    "}",
    "const readOrRpc = async ({ a } = {}) => {",
    "  return a",
    "}",
    "class K {",
    "  fetch(x) {",
    "    return x",
    "  }",
    "}",
  ].join("\n");
  assert.equal(extract(js, "l.js", "fetchZaiLimits").lines, "1-4");
  assert.equal(extract(js, "l.js", "readOrRpc").lines, "5-7");
  assert.equal(extract(js, "l.js", "K.fetch").lines, "9-11");
});

test("go: functions and methods, an interface{} parameter is not the body", () => {
  const go = "package q\n\nfunc (r *R) pick(v interface{}) error {\n\treturn nil\n}\n\nfunc refresh(ctx context.Context) error {\n\tif x { return y }\n\treturn nil\n}\n";
  assert.equal(extract(go, "q.go", "pick").lines, "3-5");
  assert.equal(extract(go, "q.go", "refresh").lines, "7-10");
});

test("the hash ignores comments and layout, not code or strings", () => {
  const base = "func f() {\n  return \"a\"\n}\n";
  const h = (s) => extract(s, "f.go", "f").bodyHash;
  assert.equal(h(base), h("func f() {   // why\n\n\treturn \"a\" /* c */\n}\n"));
  assert.notEqual(h(base), h("func f() {\n  return \"b\"\n}\n"));
  assert.notEqual(h(base), h("func f() {\n  return \"a\" + x\n}\n"));
  assert.match(h(base), /^sha256:[0-9a-f]{64}$/);
});

test("macrevb-1503-3: a literal's spacing and a meaningful line break change the hash; indentation and comments do not", () => {
  const h = (s, p = "f.js", sym = "f") => extract(s, p, sym).bodyHash;
  assert.notEqual(h('function f() {\n  return "a b"\n}\n'), h('function f() {\n  return "a  b"\n}\n'), "spacing inside a literal");
  assert.notEqual(h('func f() {\n  let u = "x y"\n}\n', "f.swift"), h('func f() {\n  let u = "x\ty"\n}\n', "f.swift"));
  // JavaScript: "return x" and "return" + newline + "x" behave differently (automatic semicolon).
  const one = "function f() {\n  return x\n}\n", two = "function f() {\n  return\n  x\n}\n";
  assert.notEqual(h(one), h(two));
  assert.equal(h(one), h("function f() {\n\n\t\treturn x   // why\n  /* note */\n}\n"), "re-indenting, blank lines and comments stay equal");
});

test("the registry and reference-map agree, and every pin is well formed", () => {
  const reg = loadRegistry();
  assert.deepEqual(checkOffline(reg, loadReferenceMap()), []);
  assert.ok(pins(reg).length >= 12);
  const providers = reg.selections.map((s) => s.provider).sort();
  for (const p of ["antigravity", "claude", "codex", "copilot", "cursor", "gemini", "grok", "kimi", "kiro", "minimax", "opencodego", "zai"]) assert.ok(providers.includes(p), p);
});

test("#3171: the registry takes each authority's app from the reference map", () => {
  const reg = loadRegistry(), map = loadReferenceMap();
  // Only the session-log route names its own app: the primary is declared once, in the map.
  const own = [...reg.routes, ...reg.selections].filter((x) => x.authority?.app).map((x) => x.id ?? x.provider);
  assert.deepEqual(own, ["codex.session_logs"]);
  const full = withPrimaries(reg, map);
  const app = (id) => full.routes.find((r) => r.id === id).authority.app;
  assert.equal(app("claude.saved_login"), "CodexBar");
  assert.equal(app("zcode.signin"), "Token Monitor", "the registry's spelling");
  assert.equal(app("antigravity.local_history"), "ccusage", "a local-history route takes the local primary");
  assert.equal(app("codex.session_logs"), "Tokei");
  assert.equal(full.selections.find((s) => s.provider === "zai").authority.repo, "Javis603/token-monitor");
  assert.equal(reg.routes.find((r) => r.id === "claude.saved_login").authority.app, undefined, "the source is not changed");
  // Another primary in the map is another app for the same pins.
  map.tools.find((t) => t.tool === "claude").aspects.quota.primary.app = "Pulse";
  assert.equal(withPrimaries(reg, map).routes.find((r) => r.id === "claude.saved_login").authority.repo, "qunqin24/Pulse");
});

test("offline check catches drift between the files and bad entries", () => {
  const reg = loadRegistry(), map = loadReferenceMap();
  const codex = reg.selections.find((s) => s.provider === "codex");
  map.tools.find((t) => t.tool === "codex").selection.symbol = "somethingElse";
  codex.order = [...codex.order, "codex.nope"];
  codex.fallbackOn = [...codex.fallbackOn, "rate_limited", "bogus"];
  codex.deviations = [...codex.deviations, { behaviour: "x", reason: "y", decision: "because" }];
  codex.ours = { path: "cli/internal/quota/codexaccount.go", symbol: "noSuchFunction" };
  const p = checkOffline(reg, map).join("\n");
  assert.match(p, /codex\.selection\.symbol is somethingElse/);
  assert.match(p, /order names codex\.nope/);
  assert.match(p, /unknown failure class bogus/);
  assert.match(p, /rate_limited is both a fallback and a stop/);
  assert.match(p, /needs behaviour, reason and the decision row/);
  assert.match(p, /noSuchFunction not found/);
});

test("#3166: the read rhythm is pinned, compared upstream and checked like a selection; each selection states its choice", () => {
  const reg = loadRegistry(), map = loadReferenceMap();
  const rhythm = pins(reg).filter((p) => p.provider === "rhythm");
  assert.ok(rhythm.some((p) => p.app === "Pulse" && p.path.endsWith("AdaptiveRefresh.swift") && p.symbol === "AdaptiveRefresh.interval"));
  reg.rhythm.ours = { ...reg.rhythm.ours, symbol: "noSuchInterval" };
  reg.rhythm.authority.functions[0].bodyHash = "sha256:short";
  delete reg.selections.find((s) => s.provider === "claude").choice;
  const p = checkOffline(reg, map).join("\n");
  assert.match(p, /rhythm: ours .*noSuchInterval not found/);
  assert.match(p, /rhythm: Pulse function .* needs path, symbol, lines and a sha256 bodyHash/);
  assert.match(p, /selection claude: no choice between two readings/);
  delete reg.rhythm;
  assert.match(checkOffline(reg, map).join("\n"), /has no rhythm/);
});

const reply = (status, body = "") => ({ status, ok: status >= 200 && status < 300, text: async () => body });
// Files are keyed "owner/repo/ref/path", whichever of the two hosts is asked.
const fakeGet = (files) => async (url) => {
  const api = url.match(/^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/contents\/([^?]+)\?ref=(.+)$/);
  const body = files[api ? `${api[1]}/${api[3]}/${api[2]}` : url.replace("https://raw.githubusercontent.com/", "")];
  return body === undefined ? reply(404) : reply(200, body);
};

test("upstream JS comparison detects regex spacing and line terminators", async () => {
  const src = "function f() {\n  return /a[ ]  b/;\n}\n";
  const hash = (source) => extract(source, "f.js", "f").bodyHash;
  const pin = { repo: "o/r", path: "f.js", symbol: "f", bodyHash: hash(src) };
  const compare = async (source) => (await comparePin(pin, "HEAD", fakeGet({ "o/r/HEAD/f.js": source }))).state;
  assert.equal(await compare(src.replace("  b", " b")), "changed", "spaces in the pattern");
  assert.equal(await compare(src.replace("  b", "\tb")), "changed", "a tab in the pattern");
  assert.equal(await compare(src.replace("  return", "\treturn   ")), "unchanged", "horizontal layout outside the pattern");

  const sameLine = "function f() { return /* note */ x; }";
  assert.equal(hash(sameLine), hash("function f() { return x; }"));
  for (const newline of ["\n", "\r\n", "\r", "\u2028", "\u2029"]) {
    const label = JSON.stringify(newline);
    const broken = `function f() { return${newline}x; }`;
    assert.notEqual(hash(sameLine), hash(broken), `line terminator ${label} after return`);
    assert.equal(hash(`function f() { return /* note${newline}still a comment */ x; }`), hash(broken));
    assert.equal(hash(`function f() { return // note } ignored${newline}x; }`), hash(broken));
    const moved = extract(`// above${newline}${src.replaceAll("\n", newline)}`, "f.js", "f");
    assert.equal(moved.bodyHash, pin.bodyHash, `line ending ${label} preserves the hash`);
    assert.equal(moved.lines, "2-4");
  }
});

test("a Unicode line separator does not end a line comment outside JavaScript", () => {
  const hash = (source) => extract(source, "x.go", "f").bodyHash;
  const plain = hash("func f() {\n  return\n}\n");
  assert.equal(hash("func f() {\n  return // a\u{2028}b }\n}\n"), plain);
});

test("upstream comparison: unchanged, changed, moved and missing, and the report lists deviations", async () => {
  const src = "func f() {\n  return 1\n}\n";
  const pin = { provider: "p", role: "authority", app: "CodexBar", repo: "o/r", commit: "a".repeat(40), path: "x.go", symbol: "f", ...(({ lines, bodyHash }) => ({ lines, bodyHash }))(extract(src, "x.go", "f")) };
  assert.equal((await comparePin(pin, "HEAD", fakeGet({ "o/r/HEAD/x.go": "// moved down\n" + src }))).state, "unchanged");
  assert.equal((await comparePin(pin, "HEAD", fakeGet({ "o/r/HEAD/x.go": src.replace("1", "2") }))).state, "changed");
  assert.equal((await comparePin(pin, "HEAD", fakeGet({ "o/r/HEAD/x.go": "func g() {}\n" }))).state, "moved");
  assert.equal((await comparePin(pin, "HEAD", fakeGet({}))).state, "missing");
  const reg = { selections: [{ provider: "p", authority: { app: "CodexBar", repo: "o/r", commit: pin.commit, functions: [{ path: "x.go", symbol: "f", lines: pin.lines, bodyHash: pin.bodyHash }] }, deviations: [{ behaviour: "narrower", reason: "privacy", decision: "D1" }] }] };
  const same = await upstreamReport(reg, fakeGet({ "o/r/HEAD/x.go": src }));
  assert.equal(same.changed, false);
  const moved = await upstreamReport(reg, fakeGet({ "o/r/HEAD/x.go": src.replace("1", "2") }));
  assert.equal(moved.changed, true);
  assert.equal(moved.incomplete, false);
  // macrevb-1503-4: a fetch failure makes the comparison incomplete, not drift.
  const outage = await upstreamReport(reg, async () => reply(503), { env: {}, sleep: async () => {} });
  assert.equal(outage.changed, false);
  assert.equal(outage.incomplete, true);
  const text = formatReport(moved);
  assert.match(text, /CHANGED/);
  assert.match(text, /- p: narrower \[D1\] privacy/);
});

// #3126: the two ways to read a pinned file. `answers` lists, per host, what each successive request gets: a status, a body
// (200) or an Error that is thrown. No network and no timer: every request and every wait is only recorded.
const API = "api.github.com", RAW = "raw.githubusercontent.com";
function hosts(answers, env = {}) {
  const calls = [], waits = [];
  const get = async (url, init) => {
    const host = new URL(url).host;
    calls.push({ host, url, headers: init.headers });
    const next = answers[host]?.shift();
    assert.notEqual(next, undefined, "unexpected request to " + url);
    if (next instanceof Error) throw next;
    return typeof next === "number" ? reply(next) : reply(200, next);
  };
  const options = { env, sleep: async (ms) => { waits.push(ms); } };
  return { calls, waits, get, options, read: () => fetchRaw("o/r", "a".repeat(40), "dir/a b.go", get, options) };
}
const asked = (h) => h.calls.map((c) => c.host);

test("#3126: the GitHub API answers and the raw host is not asked", async () => {
  const h = hosts({ [API]: ["body"] });
  assert.equal(await h.read(), "body");
  assert.deepEqual(h.calls.map((c) => c.url), [`https://api.github.com/repos/o/r/contents/dir/a%20b.go?ref=${"a".repeat(40)}`]);
  assert.equal(h.calls[0].headers.accept, "application/vnd.github.raw+json");
  assert.equal("authorization" in h.calls[0].headers, false, "no token in the environment, no authorization header");
  assert.deepEqual(h.waits, []);
});

test("#3126: GITHUB_TOKEN or GH_TOKEN goes to api.github.com and never to the raw host", async () => {
  for (const [env, want] of [[{ GITHUB_TOKEN: "t-one" }, "t-one"], [{ GH_TOKEN: "t-two\n" }, "t-two"], [{ GITHUB_TOKEN: "t-one", GH_TOKEN: "t-two" }, "t-one"]]) {
    const h = hosts({ [API]: [403], [RAW]: [503, "body"] }, env);
    assert.equal(await h.read(), "body");
    assert.deepEqual(asked(h), [API, RAW, RAW]);
    assert.equal(h.calls[0].headers.authorization, "Bearer " + want);
    for (const c of h.calls.slice(1)) assert.doesNotMatch(JSON.stringify(c), /authorization|t-one|t-two/);
  }
});

test("#3126: when the API does not answer, the raw URL does; only a 5xx is retried, once, after a wait", async () => {
  for (const status of [401, 403, 429]) {
    const h = hosts({ [API]: [status], [RAW]: ["body"] });
    assert.equal(await h.read(), "body", "HTTP " + status);
    assert.deepEqual(asked(h), [API, RAW]);
    assert.deepEqual(h.waits, []);
  }
  const down = hosts({ [API]: [new Error("socket hang up")], [RAW]: ["body"] });
  assert.equal(await down.read(), "body");
  assert.deepEqual(asked(down), [API, RAW]);

  const api5xx = hosts({ [API]: [502, "body"] });
  assert.equal(await api5xx.read(), "body");
  assert.deepEqual(asked(api5xx), [API, API]);
  assert.equal(api5xx.waits.length, 1);
  assert.ok(api5xx.waits[0] >= 1000, "a few seconds");

  const both5xx = hosts({ [API]: [503, 503], [RAW]: [503, "body"] });
  assert.equal(await both5xx.read(), "body");
  assert.deepEqual(asked(both5xx), [API, API, RAW, RAW]);
  assert.equal(both5xx.waits.length, 2);
});

test("#3126: when neither way reads the file it is an error, never missing or unchanged", async () => {
  const h = hosts({ [API]: [429], [RAW]: [503, 503] });
  await assert.rejects(h.read(), /raw\.githubusercontent\.com\/o\/r\/.*: HTTP 503 \(GitHub API first: HTTP 429\)/);
  assert.deepEqual(asked(h), [API, RAW, RAW]);
  const silent = hosts({ [API]: [new Error("x")], [RAW]: [new Error("socket hang up")] });
  await assert.rejects(silent.read(), /socket hang up \(GitHub API first: no response\)/);

  const src = "func f() {\n  return 1\n}\n";
  const { lines, bodyHash } = extract(src, "x.go", "f");
  const reg = { selections: [{ provider: "p", authority: { app: "CodexBar", repo: "o/r", commit: "a".repeat(40), functions: [{ path: "x.go", symbol: "f", lines, bodyHash }] } }] };
  const outage = () => hosts({ [API]: [503, 503], [RAW]: [503, 503] });
  const check = outage();
  assert.match((await verifyPins(reg, check.get, check.options)).join("\n"), /could not fetch the pinned file/);
  const weekly = outage();
  const rep = await upstreamReport(reg, weekly.get, weekly.options);
  assert.equal(rep.rows[0].result.state, "error");
  assert.equal(rep.incomplete, true);

  const differs = hosts({ [API]: [src.replace("1", "2")] });
  assert.match((await verifyPins(reg, differs.get, differs.options)).join("\n"), /the pin does not match.*\(changed\)/, "a differing body from the API stays an error");
});

test("#3126: 404 is missing, from the API or from the raw URL", async () => {
  const api = hosts({ [API]: [404] });
  assert.equal(await api.read(), null);
  assert.deepEqual(asked(api), [API], "the API's 404 is an answer");
  const raw = hosts({ [API]: [403], [RAW]: [404] });
  assert.equal(await raw.read(), null);
  const pin = { repo: "o/r", path: "x.go", symbol: "f", bodyHash: "" };
  const gone = hosts({ [API]: [404] });
  assert.equal((await comparePin(pin, "HEAD", gone.get, gone.options)).state, "missing");
});

test("#3126: the token is in no error, result or report", async () => {
  const token = "ghs_secretSECRET0123";
  // fetch quotes a rejected header value in its error, so the API request's error text must not be passed on.
  const quoting = new TypeError(`Headers.append: "Bearer ${token}" is an invalid header value.`);
  const h = hosts({ [API]: [quoting], [RAW]: [403] }, { GITHUB_TOKEN: token });
  const pin = { provider: "p", role: "authority", app: "CodexBar", repo: "o/r", commit: "a".repeat(40), path: "x.go", symbol: "f", lines: "1-1", bodyHash: "" };
  const result = await comparePin(pin, "HEAD", h.get, h.options);
  assert.equal(result.state, "error");
  assert.match(result.detail, /GitHub API first: no response/);
  assert.doesNotMatch(result.detail, new RegExp(token));
  const report = formatReport({ rows: [{ ...pin, result }], deviations: [], changed: false });
  assert.doesNotMatch(report, new RegExp(token));
});

test("D653 item 4: the weekly selector check runs --upstream and lands its findings in a routine issue", () => {
  const wf = readFileSync(new URL("../../.github/workflows/route-selectors-weekly.yml", import.meta.url), "utf8");
  assert.match(wf, /schedule:\s*\n\s*- cron:/);
  assert.match(wf, /workflow_dispatch:/);
  assert.match(wf, /node scripts\/route-selectors\.mjs --upstream/);
  assert.match(wf, /issues: write/);
  assert.match(wf, /gh issue create[^\n]*--label routine/);
  assert.match(wf, /gh issue comment/);
  assert.match(wf, /gh issue close/);
});

test("D653 item 4: a clean run with no open routine issue still leaves a record", () => {
  const wf = readFileSync(new URL("../../.github/workflows/route-selectors-weekly.yml", import.meta.url), "utf8");
  const clean = wf.slice(wf.indexOf('if [ "$CODE" = 0 ]'), wf.indexOf("exit 0", wf.indexOf('if [ "$CODE" = 0 ]')));
  assert.match(clean, /--state closed/, "falls back to the latest closed routine issue");
  assert.match(clean, /gh issue create[^\n]*--label routine/, "first clean run creates the issue");
  assert.match(clean, /gh issue close/);
  assert.ok((clean.match(/gh issue (comment|create)/g) ?? []).length >= 2);
});
