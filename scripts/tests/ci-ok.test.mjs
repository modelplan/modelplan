// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import resultNames from "../ci-ok/results.json" with { type: "json" };
import { finalVerdict } from "../ci-ok/final.mjs";
import { FAILURE, PENDING, SUCCESS, prPolicyRuns, queueNativeSmoke, latestRuns } from "../merge-gates/rules.mjs";

const root = new URL("../..", import.meta.url).pathname;
const wfDir = join(root, ".github/workflows");
const onBlock = (text) => /^on:\n((?:[ #].*\n|\n)+)/m.exec(text)?.[1] ?? "";
const wfText = (f) => readFileSync(join(wfDir, f), "utf8");
// A job block of a workflow: from "  <id>:" to the next job.
const jobBlock = (text, id) => new RegExp("^  " + id.replace(/[-]/g, "\\-") + ":\\n((?: {4}.*\\n|\\s*\\n|#.*\\n| {2}#.*\\n)+?)(?=^  [a-z][\\w-]*:|(?![\\s\\S]))", "m").exec(text)?.[1] ?? null;
const needsOf = (block) => (/^ {4}needs: \[([^\]]*)\]/m.exec(block)?.[1] ?? /^ {4}needs: (\S+)/m.exec(block)?.[1] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const expectOf = (block) => { const m = /EXPECT: >-\n((?: {12}.*\n)+)/.exec(block); return m ? m[1].split("\n").map((l) => l.trim()).join(" ").trim() : null; };
// The GitHub expression subset the EXPECT values use (==, !=, &&, ||, parentheses, strings, needs.<job>.outputs.<o>, github.event_name),
// evaluated with the language's value semantics (&& and || return an operand).
function ghExpr(src, ctx) {
  const js = src.replace(/'((?:[^']|'')*)'|(needs\.[\w-]+\.outputs\.[\w-]+|github\.event_name|github\.event\.pull_request\.draft)|(==|!=)/g, (m, s, id, op) =>
    s !== undefined ? JSON.stringify(s.replace(/''/g, "'")) : id ? "ctx(" + JSON.stringify(id) + ")" : op + "=");
  return new Function("ctx", "return (" + js + ");")((k) => ctx[k] ?? "");
}
// The EXPECT JSON of a workflow's result job, for an event and the scope job's outputs.
function expectFor(text, event, outputs = {}) {
  const raw = expectOf(jobBlock(text, "result"));
  const ctx = { "github.event_name": event };
  for (const [k, v] of Object.entries(outputs)) ctx[k] = v;
  return JSON.parse(raw.replace(/\$\{\{([\s\S]*?)\}\}/g, (_, e) => String(ghExpr(e, ctx))));
}

test("final.mjs is red on a failed, cancelled, unexpectedly skipped or omitted job, green when all ended as expected", () => {
  const ok = (r) => ({ result: r });
  assert.equal(finalVerdict({ s: ok("success"), t: ok("success") }, { s: "success", t: "success" }).ok, true);
  assert.equal(finalVerdict({ s: ok("success"), t: ok("skipped") }, { s: "success", t: "skipped" }).ok, true, "out of scope: skipped as expected");
  const cases = [
    [{ s: ok("success"), t: ok("failure") }, { s: "success", t: "success" }, /t: failure/],
    [{ s: ok("success"), t: ok("cancelled") }, { s: "success", t: "success" }, /t: cancelled/],
    [{ s: ok("success"), t: ok("skipped") }, { s: "success", t: "success" }, /unexpected skip/],
    [{ s: ok("success"), t: ok("cancelled") }, { s: "success", t: "skipped" }, /t: cancelled/],
    [{ s: ok("success"), t: ok("success") }, { s: "success", t: "skipped" }, /ran although/],
    [{ s: ok("success") }, { s: "success", t: "success" }, /expected but not needed/],
    [{ s: ok("success"), t: ok("success") }, { s: "success" }, /needed but has no expectation/],
    [{ s: ok("success"), t: ok("skipped") }, { s: "success", t: "unreadable" }, /expectation unreadable/],
    [{}, {}, /judges nothing/],
    [null, { s: "success" }, /NEEDS/],
  ];
  for (const [needs, expect, why] of cases) {
    const v = finalVerdict(needs, expect);
    assert.equal(v.ok, false, JSON.stringify([needs, expect]));
    assert.match(v.problems.join("; "), why);
  }
  // The script itself: exit code and annotation, no input echoed but job names.
  const run = (env) => spawnSync(process.execPath, [join(root, "scripts/ci-ok/final.mjs")], { encoding: "utf8", env: { PATH: process.env.PATH, ...env } });
  assert.equal(run({ NEEDS: JSON.stringify({ a: ok("success") }), EXPECT: '{"a": "success"}' }).status, 0);
  const red = run({ NEEDS: JSON.stringify({ a: ok("skipped") }), EXPECT: '{"a": "success"}' });
  assert.equal(red.status, 1);
  assert.match(red.stdout, /::error title=workflow result::a: skipped although it had to run/);
  assert.equal(run({ NEEDS: "not json", EXPECT: "{}" }).status, 1);
});

test("D2357: each required result has its own context and runs with explicit needs on both admission events", () => {
  const names = Object.values(resultNames);
  assert.equal(names.length, new Set(names).size);
  for (const [path, name] of Object.entries(resultNames)) {
    const file = path.split("/").pop();
    const text = wfText(file);
    const on = onBlock(text);
    assert.match(on, /^ {2}pull_request:\n(?: {4}.*\n)*/m, file);
    assert.match(on, /^ {2}merge_group:\n    types: \[checks_requested\]/m, file);
    for (const event of ["pull_request", "merge_group"]) {
      const eventBlock = new RegExp(`^  ${event}:\\n((?: {4}.*\\n)*)`, "m").exec(on)?.[1] ?? "";
      assert.doesNotMatch(eventBlock, /paths(?:-ignore)?:/, `${file} ${event}`);
    }
    const result = jobBlock(text, "result");
    assert.ok(result, file);
    assert.ok(result.includes(`    name: ${name}\n`), file);
    assert.match(result, /^ {4}if: \$\{\{ always\(\) && \(github\.event_name == 'pull_request' \|\| github\.event_name == 'merge_group'\) \}\}$/m, file);
    assert.doesNotMatch(result, /^ {8}if:/m, file);
    assert.match(result, /NEEDS: \$\{\{ toJSON\(needs\) \}\}/, file);
    assert.match(result, /run: node scripts\/ci-ok\/final\.mjs/, file);
    for (const event of ["pull_request", "merge_group"]) {
      const outs = (value) => ({
        "needs.queue-scope.outputs.run": value,
        "needs.queue-scope.outputs.visual": value,
        "needs.queue-reuse.outputs.run": value,
      });
      const inScope = expectFor(text, event, outs("true"));
      assert.deepEqual(Object.keys(inScope).sort(), needsOf(result).sort(), file);
      const good = Object.fromEntries(Object.entries(inScope).map(([job, result]) => [job, { result }]));
      assert.ok(finalVerdict(good, inScope).ok, `${file} ${event}`);
      for (const [job, wanted] of Object.entries(inScope)) {
        for (const result of ["failure", "cancelled", ...(wanted === "success" ? ["skipped"] : [])]) {
          assert.equal(finalVerdict({ ...good, [job]: { result } }, inScope).ok, false, `${file} ${event} ${job} ${result}`);
        }
      }
      if ("queue-scope" in inScope) {
        const out = expectFor(text, event, outs("false"));
        const noTests = Object.fromEntries(Object.keys(out).map((job) => [job, { result: job === "queue-scope" ? "success" : "skipped" }]));
        assert.ok(finalVerdict(noTests, out).ok, `${file} ${event} out of scope`);
        assert.equal(finalVerdict(noTests, expectFor(text, event)).ok, false, `${file} ${event} missing scope`);
      }
    }
    assert.doesNotMatch(text, /head_result_green|scope: PR head results reused/, file);
  }
});

test("native results replace ordinary PR run evidence while custom and transition evidence remains", () => {
  const run = (name, event = "pull_request") => ({ path: `.github/workflows/${name}.yml`, event });
  const runs = [run("ci"), run("u10-candidate"), run("desktop"), run("ci", "workflow_dispatch"), run("mac-compile-runner-smoke")];
  assert.deepEqual(prPolicyRuns(runs, ["cli/main.go"]), runs.slice(2));
  assert.equal(prPolicyRuns(runs, [".github/workflows/ci.yml"]), runs);
  assert.equal(prPolicyRuns(runs, ["data/published.json"], { dataSync: true }), runs);
  assert.equal(prPolicyRuns(runs, ["cli/main.go"], { base: "parent" }), runs);
});

test("native smoke still requires exact-group scope and a successful Mac job when applicable", () => {
  const groupSha = "1".repeat(40);
  const repo = "modelplan/modelplan";
  const desktop = {
    id: 7, head_sha: groupSha, path: ".github/workflows/desktop.yml",
    head_repository: { full_name: repo }, head_branch: "gh-readonly-queue/main/pr-7-base", event: "merge_group",
    status: "completed", conclusion: "success",
  };
  const scope = (required) => ({ name: "queue-scope", status: "completed", conclusion: "success",
    steps: [{ name: `Queue scope decision: smoke_mac=${required}`, conclusion: "success" }] });
  const smoke = (conclusion) => ({ name: "native-smoke", status: "completed", conclusion });
  const judge = (desktopJobs, queueRuns = [desktop], queueStatuses = []) => queueNativeSmoke({ groupSha, desktopJobs, queueRuns, queueStatuses }).state;
  assert.equal(judge([scope(true), smoke("success")]), SUCCESS);
  assert.equal(judge([scope(false), smoke("skipped")]), SUCCESS);
  assert.equal(judge([scope(true), smoke("skipped")]), FAILURE);
  assert.equal(judge([scope(true), smoke("cancelled")]), FAILURE);
  assert.equal(judge([scope(true)]), PENDING);
  assert.equal(judge([scope(true), smoke("success")], [{ ...desktop, head_sha: "2".repeat(40) }]), PENDING);
  assert.equal(judge([scope(true), smoke("success")], [desktop], [{ context: "mac-compile", state: "failure" }]), FAILURE);
});

test("D709-3: a queued, failed or cancelled Rocket report changes neither linux-ok nor mac-ok", () => {
  const report = ".github/workflows/rocket-widget-report.yml";
  assert.ok(!Object.hasOwn(resultNames, report));
  for (const conclusion of [null, "failure", "cancelled"]) {
    assert.deepEqual(latestRuns([{ path: report, status: conclusion ? "completed" : "queued", conclusion }]), []);
  }
});
