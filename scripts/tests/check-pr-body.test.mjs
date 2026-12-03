// SPDX-License-Identifier: MIT
// One source of truth for PR-body rules: the local checker and modelplan-gates (evaluatePr) accept and reject exactly the same bodies.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import * as R from "../merge-gates/rules.mjs";
import { checkBody, fixFor } from "../check-pr-body.mjs";
import { prBodyFile } from "../preflight.mjs";

const root = new URL("../..", import.meta.url).pathname;
const ME = { login: "guanbear", id: 11829005 };
const H = "a".repeat(40);
const conf = R.parseDesignConf(execFileSync("cat", [join(root, "scripts/merge-gates/design-paths.conf")], { encoding: "utf8" }));
const READER = "cli/internal/quota/kimi.go";
const REF = "Reference: CodexBar@0827f30 Sources/a.swift";
const PORTED = "Ported from:\n- CodexBar@0827f30 Sources/a.swift:f -> cli/internal/quota/kimi.go:g";
const GOOD = `${REF}\n${PORTED}\nDeviations: none`;
const removedTest = { filename: "scripts/tests/x.test.mjs", status: "modified", patch: '@@ -1,2 +1,1 @@\n-test("D12 keeps the thing", () => {});\n+// gone' };
const addedTest = { filename: "scripts/tests/x.test.mjs", status: "modified", patch: '@@ -1,1 +1,2 @@\n+test("D12 keeps the thing", () => {});\n // x' };

// The gate's verdict for a body, through the real evaluatePr; only a FAILURE is a body verdict here (nothing else fails with green CI).
const gate = (body, files, labels = []) => {
  const pr = { number: 7, state: "open", draft: false, user: ME, body, labels,
    head: { sha: H, ref: "feature/x", repo: { full_name: "modelplan/modelplan" } }, base: { ref: "main", repo: { full_name: "modelplan/modelplan" } } };
  const runs = [{ id: 1, workflow_id: R.ANCHOR_WORKFLOW, path: R.ANCHOR_WORKFLOW, name: "ci.yml", status: "completed", conclusion: "success", head_sha: H,
    head_repository: { full_name: "modelplan/modelplan" }, head_branch: "feature/x", event: "pull_request", pull_requests: [{ number: 7 }] }];
  return R.evaluatePr({ pr, items: [], files, runs, statuses: [{ context: "mac-compile", state: "success" }], verifiedEdge: () => false, proveMainMerges: () => ({ ok: false }),
    conf, decisionTests: true, portRefs: new Proxy({}, { get: () => "ok" }) });
};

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
];

for (const [name, body, files, labels, fails, fix] of TABLE) {
  test(`gate and checker agree: ${name}`, () => {
    const g = gate(body, files, labels);
    const c = checkBody(body, files, { labels });
    assert.equal(g.state === R.FAILURE, fails, `gate: ${g.state} ${g.why}`);
    assert.equal(c.errors.length > 0, fails, `checker: ${JSON.stringify(c.errors)}`);
    if (fails) {
      assert.ok(g.why.startsWith(c.errors[0].problem.slice(0, 100)), `gate says '${g.why}', checker '${c.errors[0].problem}'`);
      assert.ok(c.errors[0].fix.includes(fix), `fix '${c.errors[0].fix}' lacks '${fix}'`);
    }
  });
}

test("every problem the rules can print has a specific fix, not the fallback", () => {
  for (const [name, body, files, labels, fails] of TABLE) if (fails) {
    const c = checkBody(body, files, { labels });
    assert.notEqual(c.errors[0].fix, fixFor("zzz unknown"), name);
  }
});

test("the gate's advisory notes come out of the same function", () => {
  const c = checkBody("Scenarios: nonsense words", [{ filename: "scripts/x.mjs" }]);
  assert.deepEqual(c.errors, []);
  assert.ok(c.advisory.some((a) => /Scenarios line/.test(a)));
});

test("prBodyFile: PR_BODY_FILE wins, then .pr-body.md in the root, else null", () => {
  assert.equal(prBodyFile("/w", { PR_BODY_FILE: "/x/b.md" }, () => true), "/x/b.md");
  assert.equal(prBodyFile("/w", {}, (p) => p === "/w/.pr-body.md"), "/w/.pr-body.md");
  assert.equal(prBodyFile("/w", {}, () => false), null);
});

test("CLI: exit 1 with the exact fix for a bad body, 0 for a good one, against a real diff", () => {
  const dir = mkdtempSync(join(tmpdir(), "prbody-"));
  try {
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
    const run = (body) => {
      writeFileSync(join(dir, "body.md"), body);
      return spawnSync("node", [join(root, "scripts/check-pr-body.mjs"), "--body-file", join(dir, "body.md"), "--base", "main"], { cwd: dir, encoding: "utf8" });
    };
    const bad = run(`${REF}\n${PORTED}\nDeviations: none`);
    assert.equal(bad.status, 1, bad.stdout + bad.stderr);
    assert.match(bad.stderr, /D493: D12 test removed/);
    assert.match(bad.stderr, /Fix: Add 'Supersedes: D<n> by D<m>'/);
    const good = run(`${GOOD}\nSupersedes: D12 by D13`);
    assert.equal(good.status, 0, good.stdout + good.stderr);
    assert.match(good.stdout, /PR body check: ok/);
    assert.equal(spawnSync("node", [join(root, "scripts/check-pr-body.mjs")], { cwd: dir, encoding: "utf8" }).status, 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
