// SPDX-License-Identifier: MIT
// One source of truth for PR-body rules: the local checker and modelplan-gates (evaluatePr) accept and reject exactly the same bodies.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { readDecisionEvidence } from "../merge-gates/decision-tests.mjs";
import * as R from "../merge-gates/rules.mjs";
import { changedFiles, checkBody, fixFor, prLabels } from "../check-pr-body.mjs";
import { prBodyFile } from "../preflight.mjs";

const root = new URL("../..", import.meta.url).pathname;
const ME = { login: "guanbear", id: 11829005 };
const H = "a".repeat(40);
const conf = R.parseDesignConf(execFileSync("cat", [join(root, "scripts/merge-gates/design-paths.conf")], { encoding: "utf8" }));
const READER = "cli/internal/quota/kimi.go";
const REF = "Reference: CodexBar@0827f30 Sources/a.swift";
const PORTED = "Ported from:\n- CodexBar@0827f30 Sources/a.swift:f -> cli/internal/quota/kimi.go:g";
// The contents API answer of the stand-in server: a source file that names the cited symbol (the gate checks the symbol is in the file).
const SOURCE_JSON = JSON.stringify({ encoding: "base64", content: Buffer.from("func f() {}\n").toString("base64") });
const GOOD = `${REF}\n${PORTED}\nDeviations: none`;
const removedTest = { filename: "scripts/tests/x.test.mjs", status: "modified", patch: '@@ -1,2 +1,1 @@\n-test("D12 keeps the thing", () => {});\n+// gone' };
const addedTest = { filename: "scripts/tests/x.test.mjs", status: "modified", patch: '@@ -1,1 +1,2 @@\n+test("D12 keeps the thing", () => {});\n // x' };

// The gate's verdict for a body, through the real evaluatePr; only a FAILURE is a body verdict here (nothing else fails with green CI).
const OK = new Proxy({}, { get: () => "ok" });
const gate = (body, files, labels = [], { portRefs = OK, decisionEvidence } = {}) => {
  const pr = { number: 7, state: "open", draft: false, user: ME, body, labels,
    head: { sha: H, ref: "feature/x", repo: { full_name: "modelplan/modelplan" } }, base: { ref: "main", repo: { full_name: "modelplan/modelplan" } } };
  const runs = [{ id: 1, workflow_id: R.ANCHOR_WORKFLOW, path: R.ANCHOR_WORKFLOW, name: "ci.yml", status: "completed", conclusion: "success", head_sha: H,
    head_repository: { full_name: "modelplan/modelplan" }, head_branch: "feature/x", event: "pull_request", pull_requests: [{ number: 7 }] }];
  return R.evaluatePr({ pr, items: [], files, runs, statuses: [{ context: "mac-compile", state: "success" }], verifiedEdge: () => false, proveMainMerges: () => ({ ok: false }),
    conf, portRefs, decisionEvidence });
};

test("#3355 both partial forms require evidence and the same authority as a full supersession", () => {
  const path = "scripts/tests/kept.test.mjs";
  const issue = { number: 71, state: "open", milestone: { number: 4 } };
  const check = (body, text, left = issue) => {
    const decisionEvidence = { tests: new Map([[path, text]]), issues: new Map([[71, left]]) };
    const local = checkBody(body, [removedTest], { decisionEvidence });
    assert.equal(gate(body, [removedTest], [], { decisionEvidence }).state === R.FAILURE, !!local.errors.length, body);
    return local.errors.length;
  };
  const part = "Supersedes: D12 by D13 (part: old page)";
  const tests = `${part}, tests: ${path}`;
  const title = 'test("D12 keeps the list", () => {});';
  assert.equal(check(tests, title), 0);
  for (const text of ["", title.replace("D12", "D123"), "// " + title, "/*\n" + title + "\n*/", 'test("list", () => D12);'])
    assert.equal(check(tests, text), 1);
  const left = "Supersedes: D12 by #42 (part: old page), left: #71";
  assert.equal(check("Part of #42\n" + left), 0);
  assert.equal(check("Closes #42\n" + tests.replace("D13", "#42"), title), 0);
  assert.equal(check(part + ", left: #71"), 0);
  assert.equal(check("https://github.com/modelplan/modelplan/issues/42#issuecomment-8\n" + left), 0);
  for (const body of ["Closes #43", "Refs #42", "https://github.com/modelplan/modelplan/issues/42"])
    assert.equal(check(body + "\n" + left), 1);
  for (const bad of [{ ...issue, state: "closed" }, { ...issue, milestone: null }, { ...issue, pull_request: {} }, { ...issue, number: 72 }, null])
    assert.equal(check("Closes #42\n" + left, "", bad), 1);
  assert.equal(check(tests.replace(path, "scripts/kept.mjs"), title), 1);
  for (const line of [tests.replace("old page", " "), tests.replace("D13", "D12"), part, tests + ", left: #71", "~~~\n" + tests + "\n~~~"])
    assert.equal(check(line, title), 1);
});

test("#3355 unreadable issue evidence is pending until the next read succeeds", async () => {
  const body = "Supersedes: D12 by D13 (part: old page), left: #71";
  const files = [removedTest];
  const issue = { number: 71, state: "open", milestone: { number: 4 } };
  const check = async (get) => {
    const decisionEvidence = await readDecisionEvidence(body, files, { get });
    const local = checkBody(body, files, { decisionEvidence });
    const result = gate(body, files, [], { decisionEvidence });
    assert.deepEqual(local.errors, []);
    return { local, result };
  };
  for (const get of [async () => { throw new Error("HTTP 503"); }, async () => JSON.parse("{"), async () => null]) {
    const { local, result } = await check(get);
    assert.match(local.pending[0]?.problem ?? "", /D493.*#71/);
    assert.equal(result.state, R.PENDING);
    assert.match(result.why, /D493.*#71/);
  }
  for (const invalid of [{ ...issue, state: "closed" }, { ...issue, milestone: null }]) {
    const decisionEvidence = await readDecisionEvidence(body, files, { get: async () => invalid });
    assert.equal(gate(body, files, [], { decisionEvidence }).state, R.FAILURE);
  }
  const { local, result } = await check(async () => issue);
  assert.equal(local.pending.length, 0);
  assert.doesNotMatch(result.why, /D493/);
  const invalid = body.replace("D13", "#42");
  const decisionEvidence = await readDecisionEvidence(invalid, files, { get: async () => JSON.parse("{") });
  assert.equal(gate(invalid, files, [], { decisionEvidence }).state, R.FAILURE);
  const other = { ...removedTest, patch: removedTest.patch.replace("D12", "D14") };
  assert.equal(gate(body, [removedTest, other], [], { decisionEvidence }).state, R.FAILURE);
});

test("#3355 quoted examples in a test file cannot prove a surviving title", async () => {
  const path = "scripts/tests/check-pr-body.test.mjs";
  const body = "Supersedes: D12 by D13 (part: old page), tests: " + path;
  const files = [removedTest];
  const decisionEvidence = await readDecisionEvidence(body, files, { cwd: root, head: "HEAD" });
  assert.ok(decisionEvidence.tests.get(path));
  assert.equal(gate(body, files, [], { decisionEvidence }).state, R.FAILURE);
  const title = 'test("D12 list", () => {});';
  for (const example of ["const sample = '" + title + "';", "const sample = `\n" + title + "\n`;", "const sample = \"it('D12 list', fn)\";"]) {
    decisionEvidence.tests.set(path, example);
    assert.equal(checkBody(body, files, { decisionEvidence }).errors.length, 1, example);
    decisionEvidence.tests.set(path, example + " " + title);
    assert.equal(checkBody(body, files, { decisionEvidence }).errors.length, 0, example);
  }
  const go = "list_test.go";
  decisionEvidence.tests.set(go, "// D12 list\nfunc helper() {}");
  assert.equal(checkBody(body.replace(path, go), files, { decisionEvidence }).errors.length, 1);
  for (const [file, text] of [
    ["tests/list.spec.ts", 'test.skip(`D12 list`, fn);'],
    ["list_test.go", 'func TestD12List(t *testing.T) {}'],
    ["list_test.go", 't.Run("D12 list", fn)'],
    ["list_test.go", '// D12 list\nfunc TestList(t *testing.T) {}'],
    ["ListTests.swift", 'func testD12List() {}'],
  ]) {
    decisionEvidence.tests.set(file, text);
    assert.equal(checkBody(body.replace(path, file), files, { decisionEvidence }).errors.length, 0, file);
    decisionEvidence.tests.set(file, 'const sample = `\n' + text + '\n`;');
    assert.equal(checkBody(body.replace(path, file), files, { decisionEvidence }).errors.length, 1, file);
  }
});

// [name, body, files, labels, whether the gate must fail it, text of the fix]
const TABLE = [
  ["no body, no mapped area", "", [{ filename: "scripts/x.mjs" }], [], false],
  ["reader PR, complete port declaration", GOOD, [{ filename: READER }], [], false],
  ["reader PR, no Reference line", "Just words.", [{ filename: READER }], [], true, "Reference: <app>@"],
  ["#1386 reader PR without Ported from:", `${REF}\nDeviations: none`, [{ filename: READER }], [], true, "Ported from:"],
  ["#1439 Reference with a parenthesised note", `${REF} (quota path)\n${PORTED}\nDeviations: none`, [{ filename: READER }], [], true, "no parenthesised notes"],
  ["#1424 Ported from line without the path form", `${REF}\nPorted from:\n- CodexBar@0827f30 Sources/a.swift -> cli/internal/quota/kimi.go\nDeviations: none`, [{ filename: READER }], [], true, "path form"],
  ["Ported from with free text", `${REF}\nPorted from: the codexbar fetch\nDeviations: none`, [{ filename: READER }], [], true, "Ported from:"],
  ["no Deviations block", `${REF}\n${PORTED}`, [{ filename: READER }], [], true, "Deviations: none"],
  ["Deviations line without a reason", `${REF}\n${PORTED}\nDeviations:\n- skipped the refresh`, [{ filename: READER }], [], true, "needs a reason"],
  ["Deviations line with a reason", `${REF}\n${PORTED}\nDeviations:\n- no refresh because the app never renews credentials`, [{ filename: READER }], [], false],
  ["Reference: none without the label", "Reference: none (nothing covers this vendor, searched four apps)\nDeviations: none", [{ filename: READER }], [], true, "reference-none-ok"],
  ["Reference: none with the label", "Reference: none (nothing covers this vendor, searched four apps)\nDeviations: none", [{ filename: READER }], [{ name: "reference-none-ok" }], false],
  ["Reference: none with a short reason", "Reference: none (n/a)", [{ filename: READER }], [], true, "20 characters"],
  ["unknown app in Reference", "Reference: Foo@1.0 a/b.swift\nDeviations: none", [{ filename: READER }], [], true, "Reference: <app>@"],
  ["D493 removed decision test", "Docs.", [removedTest], [], true, "Supersedes: D<n> by D<m>"],
  ["D493 removed decision test, superseded", "Supersedes: D12 by D13", [removedTest], [], false],
  ["D493 claimed decision with a test", "Decisions: D12", [addedTest], [], false],
  ["D493 claimed decision without a test", "Decisions: D77", [addedTest], [], true, "(no-build)"],
  ["#3355 removed decision test: the fix names the issue form", "Docs.", [removedTest], [], true, "Supersedes: D<n> by #<issue>"],
  ["#3355 superseded by the issue the PR closes", "Closes #3355\nSupersedes: D12 by #3355", [removedTest], [], false],
  ["#3355 superseded by another issue without its comment address", "Closes #1\nSupersedes: D12 by #3355", [removedTest], [], true, "address of the comment"],
];

for (const [name, body, files, labels, fails, fix] of TABLE) {
  test(`gate and checker agree: ${name}`, () => {
    const g = gate(body, files, labels);
    const c = checkBody(body, files, { labels, portRefs: OK });
    assert.equal(g.state === R.FAILURE, fails, `gate: ${g.state} ${g.why}`);
    assert.equal(c.errors.length > 0, fails, `checker: ${JSON.stringify(c.errors)}`);
    if (fails) {
      assert.ok(g.why.startsWith(c.errors[0].problem.slice(0, 100)), `gate says '${g.why}', checker '${c.errors[0].problem}'`);
      assert.ok(c.errors[0].fix.includes(fix), `fix '${c.errors[0].fix}' lacks '${fix}'`);
    }
  });
}

test("local PR-body checker reads workflow pin diffs and SHA-bound approval", () => {
  const path = ".github/workflows/ci.yml";
  const before = "b".repeat(40);
  const patch = `@@ -1 +1 @@\n-uses: modelplan/modelplan/.github/workflows/trusted-mac.yml@${before}\n+uses: modelplan/modelplan/.github/workflows/trusted-mac.yml@${H}`;
  const files = changedFiles("main", (args) => args.includes("--name-status") ? `M\0${path}\0` : `diff --git a/${path} b/${path}\n${patch}`);
  assert.equal(files[0].patch, patch);
  const pending = checkBody("", files);
  assert.equal(pending.pending.length, 1);
  assert.match(pending.pending[0].problem, new RegExp(H));
  assert.match(pending.pending[0].fix, /coordinator/);
  const labels = ["mac-pin-allowed"];
  assert.equal(checkBody("", files, { labels }).pending.length, 1);
  const items = [{ kind: "comment", user: ME, body: `MAC-PIN-ALLOWED: ${H}` }];
  assert.equal(checkBody("", files, { labels, items }).pending.length, 0);
});

test("all body problems are reported in one run, the gate still stops on the first", () => {
  const files = [{ filename: READER }, addedTest];
  const body = `${REF}\nDeviations: none\nDecisions: D519`;   // no Ported from:, and D519 has no test
  const c = checkBody(body, files, { portRefs: OK });
  assert.equal(c.errors.length, 2, JSON.stringify(c.errors));
  assert.match(c.errors[0].problem, /no Ported from: block/);
  assert.match(c.errors[1].problem, /Decisions claims D519/);
  assert.ok(c.errors.every((e) => e.fix && e.fix !== fixFor("zzz unknown")));
  const g = gate(body, files);
  assert.equal(g.state, R.FAILURE);
  assert.ok(g.why.startsWith(c.errors[0].problem.slice(0, 100)));
});

test("every problem the rules can print has a specific fix, not the fallback", () => {
  for (const [name, body, files, labels, fails] of TABLE) if (fails) {
    const c = checkBody(body, files, { labels, portRefs: OK });
    assert.notEqual(c.errors[0].fix, fixFor("zzz unknown"), name);
  }
});

// macrevb-1449-3: the gate's description carries the shared advisory output, and the checker pairs each note with a fix.
test("advisory notes: the gate reports exactly what the checker lists, each with a specific fix", () => {
  for (const [body, files, re] of [
    ["Scenarios: nonsense words", [{ filename: "scripts/x.mjs" }], /Scenarios line must be/],
    ["No reference here.", [{ filename: "desktop/native/ModelPlanDock/Sources/a.swift" }], /no Reference: line/],
  ]) {
    const c = checkBody(body, files, { portRefs: OK });
    const g = gate(body, files);
    assert.deepEqual(c.errors, []);
    assert.equal(c.advisory.length, 1);
    assert.match(c.advisory[0].problem, re);
    assert.notEqual(c.advisory[0].fix, fixFor("zzz unknown"));
    assert.equal(g.notes.filter((n) => n === c.advisory[0].problem).length, 1, `gate notes: ${JSON.stringify(g.notes)}`);
    assert.notEqual(g.state, R.FAILURE, "advisory never fails");
  }
});

// macrevb-1449-1: citations are verified, never assumed; an absent one fails, an unresolved one is pending (unverified) in both.
test("citations: missing fails, unresolved is pending, resolved passes, in the gate and the checker alike", () => {
  const files = [{ filename: READER }];
  const key = "CodexBar@0827f30 Sources/a.swift";
  for (const [state, verdict] of [["ok", "ok"], ["missing", "fail"], ["error", "pending"], [undefined, "pending"]]) {
    const refs = state ? { [key]: state } : {};
    const c = checkBody(GOOD, files, { portRefs: refs });
    const g = gate(GOOD, files, [], { portRefs: refs });
    const got = c.errors.length ? "fail" : c.pending.length ? "pending" : "ok";
    assert.equal(got, verdict, state);
    assert.equal(g.state === R.FAILURE ? "fail" : /not verified yet/.test(g.why) ? "pending" : "ok", verdict, `gate: ${g.state} ${g.why}`);
  }
  assert.equal(checkBody(GOOD, files).pending.length, 1, "no resolution at all is unverified, not ok");
});

// macrevb-1449-2: the same context gives the same verdict.
test("#3389: D493 has no off switch in the gate or the checker; a label counts in both", () => {
  const files = [removedTest];
  assert.equal(gate("Docs.", files).state, R.FAILURE);
  assert.match(checkBody("Docs.", files).errors[0]?.problem ?? "", /D493/);
  const none = "Reference: none (nothing covers this vendor, searched four apps)\nDeviations: none";
  for (const labels of [[], [{ name: "reference-none-ok" }]]) {
    assert.equal(gate(none, [{ filename: READER }], labels).state === R.FAILURE, labels.length === 0);
    assert.equal(checkBody(none, [{ filename: READER }], { labels }).errors.length > 0, labels.length === 0);
  }
});

test("prLabels: --label, then PR_LABELS, then the branch's PR", () => {
  const gh = () => ["from-gh"];
  assert.deepEqual(prLabels(["--label", "a", "--label", "b"], { PR_LABELS: "z" }, gh), ["a", "b"]);
  assert.deepEqual(prLabels([], { PR_LABELS: "x, y" }, gh), ["x", "y"]);
  assert.deepEqual(prLabels([], { PR_LABELS: "" }, gh), []);
  assert.deepEqual(prLabels([], {}, gh), ["from-gh"]);
});

test("prBodyFile: PR_BODY_FILE wins, then .pr-body.md in the root, else null", () => {
  assert.equal(prBodyFile("/w", { PR_BODY_FILE: "/x/b.md" }, () => true), "/x/b.md");
  assert.equal(prBodyFile("/w", {}, (p) => p === "/w/.pr-body.md"), "/w/.pr-body.md");
  assert.equal(prBodyFile("/w", {}, () => false), null);
});

// The real CLI against a temporary repository and a local stand-in for the GitHub contents API.
const run = (cwd, args, env) => new Promise((ok) => {
  const c = spawn("node", [join(root, "scripts/check-pr-body.mjs"), ...args], { cwd, env: { ...process.env, PR_LABELS: "", ...env } });
  let out = "", err = "";
  c.stdout.on("data", (d) => { out += d; }); c.stderr.on("data", (d) => { err += d; });
  c.on("close", (status) => ok({ status, out, err }));
});
const repo = () => {
  const dir = mkdtempSync(join(tmpdir(), "prbody-"));
  const g = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir, encoding: "utf8" });
  g("init", "-q", "-b", "main");
  mkdirSync(join(dir, "cli/internal/quota"), { recursive: true });
  mkdirSync(join(dir, "scripts/tests"), { recursive: true });
  writeFileSync(join(dir, "scripts/tests/x.test.mjs"), 'test("D12 keeps the thing", () => {});\n');
  writeFileSync(join(dir, READER), "package quota\n");
  g("add", "."); g("commit", "-qm", "base");
  g("checkout", "-qb", "feature");
  writeFileSync(join(dir, READER), "package quota\n// change\n");
  writeFileSync(join(dir, "scripts/tests/x.test.mjs"), "// removed\n");
  g("add", "."); g("commit", "-qm", "change");
  return dir;
};
const serve = (status) => new Promise((ok) => {
  const s = createServer((req, res) => {
    res.statusCode = status;
    if (req.url === "/issues/72") { res.statusCode = 503; return res.end("{}"); }
    if (req.url === "/issues/73") return res.end("{");
    if (req.url === "/issues/71") return res.end(JSON.stringify({ number: 71, state: "open", milestone: { number: 4 } }));
    res.end(status === 200 ? SOURCE_JSON : "{}");
  });
  s.listen(0, "127.0.0.1", () => ok({ api: `http://127.0.0.1:${s.address().port}`, close: () => s.close() }));
});

test("CLI: exact fix for a bad body, exit 0 for a good one, verified citations, D493 on any history", async () => {
  const dir = repo();
  const api = await serve(200);
  try {
    const body = join(dir, "body.md");
    const go = (text, env = {}) => { writeFileSync(body, text); return run(dir, ["--body-file", body, "--base", "main"], { MODELPLAN_CHECK_API: api.api, ...env }); };
    const bad = await go(GOOD);
    assert.equal(bad.status, 1, bad.out + bad.err);
    assert.match(bad.err, /D493: D12 test removed/);
    assert.match(bad.err, /Fix: Add 'Supersedes: D<n> by D<m>'/);
    assert.match(bad.err, /\(part: .*tests: .*left: /);
    const path = "scripts/tests/kept.test.mjs";
    const partial = `${GOOD}\nSupersedes: D12 by D13 (part: old page), tests: ${path}`;
    writeFileSync(join(dir, path), 'test("D12 list", () => {});');
    assert.equal((await go(partial)).status, 1, "untracked file");
    execFileSync("git", ["add", path], { cwd: dir });
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "keep"], { cwd: dir });
    writeFileSync(join(dir, path), "// working tree only");
    const kept = await go(partial);
    assert.equal(kept.status, 0, kept.err);
    const left = partial.replace("tests: " + path, "left: #71");
    assert.equal((await go(left)).status, 0);
    for (const number of [72, 73]) {
      const unreadable = await go(left.replace("#71", "#" + number));
      assert.equal(unreadable.status, 3, unreadable.err);
      assert.match(unreadable.err, /UNVERIFIED.*D493/);
    }
    writeFileSync(body, left);
    assert.equal((await run(dir, ["--body-file", body, "--base", "main", "--offline"], {})).status, 3);
    const good = await go(`${GOOD}\nSupersedes: D12 by D13`);
    assert.equal(good.status, 0, good.out + good.err);
    assert.match(good.out, /PR body check: ok/);
    assert.equal((await run(dir, [], {})).status, 2);
  } finally { api.close(); rmSync(dir, { recursive: true, force: true }); }
});

test("CLI: an absent citation fails, an unreachable or skipped verification is UNVERIFIED (exit 3), a label admits Reference: none", async () => {
  const dir = repo();
  const body = join(dir, "body.md");
  const ok = `${GOOD}\nSupersedes: D12 by D13`;
  const go = (text, api, extra = [], env = {}) => { writeFileSync(body, text); return run(dir, ["--body-file", body, "--base", "main", ...extra], { MODELPLAN_CHECK_API: api, ...env }); };
  const found = await serve(200), gone = await serve(404);
  try {
    assert.equal((await go(ok, found.api)).status, 0);
    const missing = await go(ok, gone.api);
    assert.equal(missing.status, 1);
    assert.match(missing.err, /cited reference not found/);
    const down = await go(ok, "http://127.0.0.1:9");
    assert.equal(down.status, 3, down.out + down.err);
    assert.match(down.err, /UNVERIFIED/);
    assert.equal((await go(ok, found.api, ["--offline"])).status, 3);
    const none = "Reference: none (nothing covers this vendor, searched four apps)\nDeviations: none\nSupersedes: D12 by D13";
    assert.equal((await go(none, found.api)).status, 1);
    assert.equal((await go(none, found.api, [], { PR_LABELS: "reference-none-ok" })).status, 0);
    assert.equal((await go(none, found.api, ["--label", "reference-none-ok"])).status, 0);
  } finally { found.close(); gone.close(); rmSync(dir, { recursive: true, force: true }); }
});

test("CLI: the GitHub token is never sent to an alternate API origin (macrevb-1449-5)", async () => {
  const dir = repo();
  const seen = [];
  const s = createServer((req, res) => { seen.push(req.headers.authorization ?? null); res.end(SOURCE_JSON); });
  await new Promise((ok) => s.listen(0, "127.0.0.1", ok));
  try {
    writeFileSync(join(dir, "body.md"), `${GOOD}\nSupersedes: D12 by D13`);
    const r = await run(dir, ["--body-file", join(dir, "body.md"), "--base", "main"], { MODELPLAN_CHECK_API: `http://127.0.0.1:${s.address().port}`, GITHUB_TOKEN: "canary-token", GH_TOKEN: "canary-token" });
    assert.equal(r.status, 0, r.out + r.err);
    assert.ok(seen.length > 0);
    assert.deepEqual(seen.filter(Boolean), []);
  } finally { s.close(); rmSync(dir, { recursive: true, force: true }); }
});
