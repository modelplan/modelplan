// SPDX-License-Identifier: MIT
// #3032: what the one pull request Mac job builds and when it starts (scripts/mac-compile/pr.mjs, macAffected).
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { buildPlan, BUILD_JOB, CAPTURE_STEP, decide, doneBy, jobRows, SHARED_SCRATCH, takesNoLane } from "../mac-compile/pr.mjs";
import { macAffected, needsCompile } from "../merge-gates/rules.mjs";
import { parseWorkflowYaml } from "../workflow-policy.mjs";

const root = new URL("../..", import.meta.url).pathname;
const read = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
const registry = JSON.parse(read("desktop/native/tools/ci/design-capture-registry.json"));
const HAVE_YAML = !parseWorkflowYaml("a: 1").unavailable;
const SETTINGS = "desktop/native/ModelPlanSettings/Sources/ModelPlanSettings/SettingsGrid.swift";
const pull = (over = {}) => ({ draft: false, body: "", labels: [], ...over });
const ask = (paths, over = {}, event = "pull_request") => decide({ pr: pull(over), paths, registry, event });

test("#3032: no Mac only when every changed file is provably unaffected", () => {
  for (const paths of [["docs/mac-ci.md"], ["README.md", "changelog.d/1.md"], ["cli/cmd/modelplan/main.go"], ["reader/src/a.ts"], [".github/workflows/ci.yml"], ["scripts/tests/a.test.mjs"]]) {
    assert.equal(ask(paths).mac, false, paths.join());
    assert.equal(needsCompile(paths), false, paths.join());
  }
  // Dependencies, build settings, generators, fixtures and anything unknown count.
  for (const file of [
    "desktop/native/Package.swift", "desktop/native/Package.resolved", "desktop/package-lock.json", "desktop/cockpit/src/cockpit.css",
    "clients/swift/ModelPlanWire/Package.swift", "schema/app-cli/app-server.json", "testdata/contract-v1/a.json", "cli/go.mod",
    "cli/internal/snapshot/a.go", "cli/internal/quota/routes.registry.json", "codex/cli-pin.json", "scripts/gen-ui-tokens.mjs",
    "scripts/mac-compile/run.sh", ".github/workflows/mac-compile-pr-job.yml", ".github/workflows/trusted-mac.yml", "a-new-directory/file",
    "desktop/native/tools/ci/native-test-partition.json",
  ]) {
    assert.equal(macAffected(file), true, file);
    assert.equal(ask(["docs/a.md", file]).mac, true, file);
  }
});

test("#3032: a repository file that a Swift source reads is never listed as unaffected", () => {
  const tracked = execFileSync("git", ["-C", root, "ls-files", "-z"], { encoding: "utf8", maxBuffer: 64 << 20 }).split("\0").filter(Boolean);
  const files = new Set(tracked), named = new Set();
  // A string literal that is the path of a tracked file, as written from the root or climbing to it with "../".
  for (const source of tracked.filter((f) => f.endsWith(".swift"))) {
    for (const [, literal] of read(source).matchAll(/"([^"\\\n]+\/[^"\\\n]+)"/g)) {
      const file = literal.replace(/^(\.\.\/)+/, "");
      if (files.has(file) && !file.endsWith(".md")) named.add(file);
    }
  }
  assert.ok(named.has("cli/internal/quota/routes.registry.json") && named.size > 5, "the scan sees the reads");
  assert.deepEqual([...named].filter((file) => !macAffected(file)), [], "take these out of MAC_UNAFFECTED (scripts/merge-gates/rules.mjs)");
});

test("#3032: a draft gets the job only with the label pictures and a native change, or by hand", () => {
  const draft = { draft: true };
  assert.equal(ask([SETTINGS], draft).mac, false);
  assert.equal(ask([SETTINGS], { ...draft, labels: [{ name: "hold" }] }).mac, false);
  assert.equal(ask(["desktop/cockpit/src/cockpit.css"], { ...draft, labels: [{ name: "pictures" }] }).mac, false, "no native change");
  assert.deepEqual([ask([SETTINGS], { ...draft, labels: [{ name: "pictures" }] }).mac, ask([SETTINGS], { ...draft, labels: [{ name: "pictures" }] }).captures], [true, true]);
  assert.equal(ask([SETTINGS], draft, "workflow_dispatch").mac, true);
  assert.equal(ask(["docs/a.md"], draft, "workflow_dispatch").mac, false);
});

test("#3032: captures run when the pull request declares them, changes what it shows, or forgot to say", () => {
  const captures = (paths, body) => ask(paths, { body }).captures;
  assert.equal(captures([SETTINGS], "Design-captures: settings-general"), true);
  assert.equal(captures([SETTINGS], "Visual-change: grip"), true);
  assert.equal(captures([SETTINGS], ""), true, "a captured surface without a declaration: the capture steps fail and say so");
  assert.equal(captures([SETTINGS], "Visual-change: none"), false);
  assert.equal(captures(["desktop/cockpit/src/cockpit.css"], "Visual-change: grip"), false, "no native change and no declaration");
  assert.equal(captures(["desktop/cockpit/src/cockpit.css"], "Design-captures: settings-general"), true);
});

test("#3032: only the label priority:P0 leaves the lanes", () => {
  assert.equal(takesNoLane(pull({ labels: [{ name: "priority:P0" }] })), true);
  assert.equal(takesNoLane(pull({ labels: [{ name: "priority:P1" }, { name: "pictures" }] })), false);
  assert.equal(takesNoLane(pull()), false);
});

test("#3032: one build: desktop/native and the app share a scratch, the app last, both always present", () => {
  const rows = jobRows([
    { dir: "clients/swift/X", scratch: "x", mode: "filter", filter: "A", skip: "s" },
    { dir: "desktop/native/ModelPlanAppIntegration", scratch: "app", mode: "filter", filter: "B", skip: "s" },
    { dir: "desktop/native/ModelPlanAppIntegration", scratch: "app_spi", mode: "build-tests", filter: "", skip: "s", flags: "-DX" },
  ]);
  assert.deepEqual(rows.map((r) => [r.dir, r.scratch, r.filter]), [
    ["desktop/native", SHARED_SCRATCH, ""], ["desktop/native/ModelPlanAppIntegration", SHARED_SCRATCH, "B"],
    ["clients/swift/X", "x", "A"], ["desktop/native/ModelPlanAppIntegration", "app_spi", ""],
  ]);
  const tsv = buildPlan({ changed: ["desktop/cockpit/src/cockpit.css"], files: [], read: () => "", rocket: {} });
  assert.deepEqual(tsv.split("\n").map((row) => row.split("\t").slice(0, 3)), [
    ["desktop/native", SHARED_SCRATCH, "build-tests"], ["desktop/native/ModelPlanAppIntegration", SHARED_SCRATCH, "build-tests"],
  ], "a change outside every package still builds the two the headless leg needs");
});

test("#3032: a fixture or manifest change compiles the package that holds it", () => {
  const files = ["desktop/native/ModelPlanSettings/Package.swift", "desktop/native/ModelPlanSettings/Tests/T/Fixtures/a.json"];
  const tsv = buildPlan({ changed: [files[1]], files, read: () => "", rocket: {} });
  assert.match(tsv, /^desktop\/native\/ModelPlanSettings\t/m);
});

test("#3032: an earlier run at the same head counts only when its build, and the captures it owes, passed", async () => {
  const sha = "a".repeat(40), repo = "modelplan/modelplan";
  const run = (over = {}) => ({ id: 5, head_sha: sha, head_repository: { full_name: repo }, ...over });
  const build = (over = {}) => ({ name: "mac / build", conclusion: "success", steps: [], ...over });
  const gh = (runs, jobs) => ({ get: async () => ({ workflow_runs: runs }), all: async () => jobs });
  const done = (runs, jobs, captures = false) => doneBy(gh(runs, jobs), repo, sha, "9", captures);
  assert.equal(await done([run()], [build()]), 5);
  assert.equal(await done([run({ id: 9 })], [build()]), null, "not itself");
  assert.equal(await done([run({ head_sha: "b".repeat(40) })], [build()]), null);
  assert.equal(await done([run({ head_repository: { full_name: "fork/x" } })], [build()]), null);
  assert.equal(await done([run()], [build({ conclusion: "failure" })]), null);
  assert.equal(await done([run()], [{ name: "plan", conclusion: "success" }]), null, "a run that built nothing");
  assert.equal(await done([run()], [build()], true), null, "it made no captures");
  assert.equal(await done([run()], [build({ steps: [{ name: CAPTURE_STEP, conclusion: "success" }] })], true), 5);
  assert.ok(BUILD_JOB.test("mac / build") && !BUILD_JOB.test("mac / verdict"));
});

test("#3032: the verdict comes right after the one build, whatever follows it", { skip: !HAVE_YAML }, () => {
  const { jobs } = parseWorkflowYaml(read(".github/workflows/mac-compile-pr-job.yml")).doc;
  const steps = jobs.build.steps;
  assert.equal(steps.filter((s) => s.uses?.startsWith("actions/checkout@")).length, 1, "one checkout");
  const at = steps.findIndex((s) => s.name === "Build");
  assert.equal(steps[at].id, "build");
  assert.equal(steps[at].env.PHASE, "build");
  for (const step of steps.slice(at + 1)) {
    assert.match(String(step.if), /!cancelled\(\)/, `${step.name ?? step.uses}: runs after an earlier failure`);
    assert.match(String(step.if), /steps\.(build|captures|capture)\.outcome/, step.name ?? step.uses);
  }
  assert.ok(steps.some((s) => s.name === CAPTURE_STEP));
  assert.equal(jobs.verdict.needs, undefined, "it starts beside the build, not after the job");
  const [publish] = jobs.verdict.steps;
  assert.match(publish.run, /select\(\.name == "Build" and \.status == "completed"\)/);
  assert.match(publish.run, /context=mac-compile/);
});

test("#3032: back in draft or closed cancels only this pull request's older runs that have not started", { skip: !HAVE_YAML }, () => {
  const doc = parseWorkflowYaml(read(".github/workflows/mac-compile-pr-withdraw.yml")).doc;
  assert.deepEqual(doc.permissions, {});
  assert.deepEqual(Object.keys(doc.jobs), ["cancel"]);
  assert.deepEqual(doc.jobs.cancel.permissions, { actions: "write" });
  assert.equal(doc.jobs.cancel.steps.length, 1);
  assert.equal(doc.jobs.cancel.steps[0].uses, undefined, "no repository code beside the token that may cancel");
  assert.match(doc.jobs.cancel.if, /!github\.event\.pull_request\.merged/);

  const dir = mkdtempSync(path.join(tmpdir(), "withdraw-"));
  // gh: "api <path> --jq <expr>" reads the fixture of that path; a POST is recorded.
  writeFileSync(path.join(dir, "gh"), `#!/bin/bash
if [ "$2" = -X ]; then echo "$4" >> "${dir}/posts"; exit 0; fi
case $2 in */pulls/*) f=pull;; */workflows/*) f=runs;; */jobs) f=jobs-$(basename "$(dirname "$2")");; esac
jq -r "$4" "${dir}/$f.json"
`, { mode: 0o755 });
  const put = (name, value) => writeFileSync(path.join(dir, `${name}.json`), JSON.stringify(value));
  const at = "2026-12-24T14:00:00Z";
  const run = (id, over = {}) => ({ id, status: "queued", created_at: "2026-12-24T13:00:00Z", display_title: `mac pr #7 @ ${"a".repeat(40)}`, ...over });
  put("runs", { workflow_runs: [run(1), run(2, { status: "in_progress" }), run(3, { status: "in_progress" }), run(4, { status: "completed" }),
    run(5, { created_at: "2026-12-24T14:00:01Z" }), run(6, { display_title: `mac pr #70 @ ${"a".repeat(40)}` })] });
  put("jobs-1", { jobs: [{ name: "plan", status: "completed" }] });
  put("jobs-2", { jobs: [{ name: "plan", status: "completed" }, { name: "mac / build", status: "queued" }, { name: "mac / verdict", status: "in_progress" }] });
  put("jobs-3", { jobs: [{ name: "mac / build", status: "in_progress" }] });
  const cancelled = (pull) => {
    put("pull", pull);
    rmSync(path.join(dir, "posts"), { force: true });
    const r = spawnSync("bash", ["-c", doc.jobs.cancel.steps[0].run], { encoding: "utf8", env: { PATH: `${dir}:${process.env.PATH}`, GITHUB_REPOSITORY: "o/r", PR: "7", SHA: "a".repeat(40), AT: at } });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    return existsSync(path.join(dir, "posts")) ? readFileSync(path.join(dir, "posts"), "utf8").trim().split("\n").map((p) => Number(p.split("/").at(-2))) : [];
  };
  assert.deepEqual(cancelled({ state: "open", draft: true, labels: [] }), [1, 2], "not started: in the lane, or waiting for a runner");
  assert.deepEqual(cancelled({ state: "closed", draft: false, labels: [{ name: "pictures" }] }), [1, 2]);
  assert.deepEqual(cancelled({ state: "open", draft: false, labels: [] }), [], "ready again keeps its runs");
  assert.deepEqual(cancelled({ state: "open", draft: true, labels: [{ name: "pictures" }] }), [], "pictures asked for on purpose stay");
  rmSync(dir, { recursive: true, force: true });
});
