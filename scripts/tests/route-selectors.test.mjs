// SPDX-License-Identifier: MIT
// D507 amendment (owner 2026-12-04, row D563): route selector pins. Run: node --test scripts/tests/route-selectors.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkOffline, comparePin, extract, findSymbol, formatReport, loadReferenceMap, loadRegistry, pins, upstreamReport } from "../route-selectors.mjs";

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

const fakeGet = (files) => async (url) => {
  const body = files[url.replace("https://raw.githubusercontent.com/", "")];
  return body === undefined ? { status: 404, ok: false, text: async () => "" } : { status: 200, ok: true, text: async () => body };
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
  const outage = await upstreamReport(reg, async () => ({ status: 503, ok: false, text: async () => "" }));
  assert.equal(outage.changed, false);
  assert.equal(outage.incomplete, true);
  const text = formatReport(moved);
  assert.match(text, /CHANGED/);
  assert.match(text, /- p: narrower \[D1\] privacy/);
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
