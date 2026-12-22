// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { dedupe, MAX_ATTEMPTS, MAX_IN_FLIGHT, reconcile, setKey } from "../design-capture-readiness.mjs";
import { parseWorkflowYaml } from "../workflow-policy.mjs";

const REPO = "modelplan/modelplan";
const registry = JSON.parse(fs.readFileSync(new URL("../../desktop/native/tools/ci/design-capture-registry.json", import.meta.url), "utf8"));
const OWNER = { login: "guanbear", id: 11829005 };
const BOT = { login: "github-actions[bot]", id: 41898282 };
const NOW = Date.parse("2026-12-21T20:00:00Z");
const sha = (c) => c.repeat(40);
const A = sha("a"), B = sha("b"), C = sha("c");
const NATIVE = "desktop/native/ModelPlanSettings/Sources/View.swift";
const COCKPIT = "desktop/cockpit/src/deck.ts";
const WORKFLOW = ".github/workflows/design-captures.yml";

// A replayable GitHub: the reads reconcile() makes, and a record of what it wrote.
function world({ prs = [], runs = [], issues = [] } = {}) {
  const w = { prs, runs: [...runs], issues: [...issues], dispatched: [], nextId: 1000 };
  const pr = (n) => w.prs.find((p) => p.number === Number(n));
  const shape = (p) => ({
    number: p.number, state: "open", draft: !!p.draft, user: OWNER, body: p.body,
    base: { ref: "main", repo: { full_name: REPO } }, head: { sha: p.sha, repo: { full_name: p.fork ?? REPO } },
  });
  const captureRuns = () => [...w.runs].filter((r) => r.path === WORKFLOW).sort((a, b) => b.id - a.id);
  const get = async (path) => {
    let m;
    if ((m = /^\/pulls\/(\d+)$/.exec(path))) return shape(pr(m[1]));
    if (path.startsWith("/actions/workflows/design-captures.yml/runs")) return { workflow_runs: captureRuns() };
    if ((m = /^\/actions\/workflows\/(u11-cockpit|ci)\.yml\/runs\?head_sha=([0-9a-f]{40})/.exec(path))) {
      const p = w.prs.find((x) => x.sha === m[2]);
      return { workflow_runs: p?.cockpit ? [{ status: "completed", conclusion: p.cockpit, event: "pull_request" }] : [] };
    }
    if ((m = /^\/actions\/runs\/(\d+)$/.exec(path))) return w.runs.find((r) => r.id === Number(m[1])) ?? compileRun(Number(m[1]));
    throw new Error(`unexpected GET ${path}`);
  };
  const compileRun = (id) => {
    const p = w.prs.find((x) => x.number === id);
    return {
      id, repository: { full_name: REPO }, path: ".github/workflows/mac-compile.yml", head_branch: "main", event: "workflow_run",
      display_title: `mac-compile ${p.sha}`, status: "completed", conclusion: "success", run_attempt: 1,
    };
  };
  const all = async (path, key) => {
    let m;
    if (path.startsWith("/pulls?")) return w.prs.map(shape);
    if ((m = /^\/pulls\/(\d+)\/files$/.exec(path))) return pr(m[1]).files.map((filename) => ({ filename }));
    if ((m = /^\/commits\/([0-9a-f]{40})\/statuses$/.exec(path))) {
      return w.prs.filter((p) => p.sha === m[1] && p.compiled).map((p) => ({
        context: "mac-compile", state: "success", creator: BOT, target_url: `https://github.com/${REPO}/actions/runs/${p.number}`,
      }));
    }
    if ((m = /^\/actions\/artifacts\?name=(.+)$/.exec(path))) {
      const name = decodeURIComponent(m[1]);
      return w.runs.flatMap((r) => (r.artifacts ?? []).filter((a) => a.name === name).map((a) => ({ ...a, workflow_run: { id: r.id } })));
    }
    if ((m = /^\/actions\/runs\/(\d+)\/artifacts$/.exec(path))) return w.runs.find((r) => r.id === Number(m[1])).artifacts ?? [];
    if ((m = /^\/actions\/runs\/(\d+)\/jobs/.exec(path))) return w.runs.find((r) => r.id === Number(m[1])).jobs ?? [];
    if (path.startsWith("/issues?")) return w.issues;
    throw new Error(`unexpected list ${path} ${key ?? ""}`);
  };
  const post = async (path, body) => {
    if (path === "/actions/workflows/design-captures.yml/dispatches") {
      assert.equal(body.ref, "main");
      w.dispatched.push(body.inputs);
      w.runs.push(run({ id: w.nextId++, pr: body.inputs.pr, sha: body.inputs.sha, status: "queued", conclusion: null }));
      return null;
    }
    if (path === "/issues") {
      w.issues.push({ ...body, state: "open", user: BOT, created_at: new Date(NOW).toISOString(), closed_at: null });
      return null;
    }
    throw new Error(`unexpected POST ${path}`);
  };
  w.gh = { get, all, post };
  w.tick = (opts = {}) => reconcile({ gh: w.gh, repo: REPO, registry, log: () => {}, ...opts });
  return w;
}

// failedAt: the step that failed. ids: the scenario set the run recorded (null: it stopped before recording one).
function run({ id, pr, sha: head, status = "completed", conclusion = "success", ids = null, failedAt = null, event = "workflow_dispatch", branch = "main", at = NOW - 60_000 }) {
  const artifacts = [];
  if (ids) artifacts.push({ name: `design-capture-set-pr-${pr}-${head}-${setKey(ids)}`, size_in_bytes: 100, expired: false });
  if (ids && conclusion === "success") artifacts.push({ name: `design-captures-pr-${pr}-${head}`, size_in_bytes: 70_000, expired: false });
  const step = (name, c) => ({ name, conclusion: c });
  const steps = [step("Verify the current PR head", failedAt === "head" ? "failure" : "success")];
  if (failedAt !== "head") steps.push(step("Capture the declared scenarios", failedAt === "capture" ? "failure" : "success"));
  return {
    id, path: WORKFLOW, event, head_branch: branch, head_repository: { full_name: REPO }, status, conclusion, run_attempt: 1,
    display_title: `design-captures PR #${pr} @ ${head}`, created_at: new Date(at).toISOString(), artifacts,
    jobs: [{ name: "design-captures", conclusion, steps }],
  };
}

const visual = (over = {}) => ({ number: 7, sha: A, body: "Design-captures: 2487-te-deck", files: [NATIVE], compiled: true, ...over });

test("a missed trigger: a compiled head with no capture run is dispatched once", async () => {
  const w = world({ prs: [visual()] });
  await w.tick();
  assert.deepEqual(w.dispatched, [{ pr: "7", sha: A }]);
});

test("nothing is dispatched before mac-compile succeeds at this head, for an undeclared PR, or for a fork", async () => {
  const w = world({ prs: [
    visual({ compiled: false }),
    visual({ number: 8, sha: B, body: "Visual-change: none", files: [NATIVE] }),
    visual({ number: 9, sha: C, fork: "someone/modelplan" }),
  ] });
  await w.tick();
  assert.deepEqual(w.dispatched, []);
});

test("an undeclared ready native PR with a visual change gets the default scenario; a draft needs a declaration", async () => {
  const body = "Visual-change: te-deck";
  const w = world({ prs: [visual({ body }), visual({ number: 8, sha: B, body, draft: true }), visual({ number: 9, sha: C, draft: true })] });
  await w.tick();
  assert.deepEqual(w.dispatched.map((d) => d.pr), ["7", "9"]);
});

test("a Visual-change line that says none, in any spelling, asks for nothing", async () => {
  for (const body of ["Visual-change: none", "**Visual-change:** none", "Visual-change: `none`; not drawn yet", "Visual-change:\n\nProse"]) {
    const w = world({ prs: [visual({ body })] });
    await w.tick();
    assert.deepEqual(w.dispatched, [], body);
  }
});

test("a cockpit-only change has no mac-compile: the U11 cockpit success at the head stands in for it", async () => {
  const waiting = world({ prs: [visual({ files: [COCKPIT], compiled: false, cockpit: "skipped" })] });
  await waiting.tick();
  assert.deepEqual(waiting.dispatched, []);
  const ready = world({ prs: [visual({ files: [COCKPIT], compiled: false, cockpit: "success" })] });
  await ready.tick();
  assert.deepEqual(ready.dispatched, [{ pr: "7", sha: A }]);
});

test("a superseded SHA: results for the old head do not count and only the new head is dispatched", async () => {
  const w = world({ prs: [visual({ sha: B })], runs: [run({ id: 1, pr: 7, sha: A, ids: ["2487-te-deck"] })] });
  await w.tick();
  assert.deepEqual(w.dispatched, [{ pr: "7", sha: B }]);
});

test("duplicate dispatch: an active run, a manual success and a second tick all suppress it", async () => {
  const twice = world({ prs: [visual()] });
  await twice.tick();
  await twice.tick();
  assert.equal(twice.dispatched.length, 1);
  for (const r of [
    run({ id: 1, pr: 7, sha: A, status: "in_progress", conclusion: null, event: "pull_request" }),
    run({ id: 1, pr: 7, sha: A, ids: ["2487-te-deck"] }),
  ]) {
    const w = world({ prs: [visual()], runs: [r] });
    await w.tick();
    assert.deepEqual(w.dispatched, [], r.status);
  }
});

test("a success covers only its scenario set, and only when it came from main's workflow definition", async () => {
  const otherSet = world({ prs: [visual()], runs: [run({ id: 1, pr: 7, sha: A, ids: ["settings-general"] })] });
  await otherSet.tick();
  assert.equal(otherSet.dispatched.length, 1);
  const otherBranch = world({ prs: [visual()], runs: [run({ id: 1, pr: 7, sha: A, ids: ["2487-te-deck"], branch: "claude/x" })] });
  await otherBranch.tick();
  assert.equal(otherBranch.dispatched.length, 1);
  const editedWorkflow = world({ prs: [visual({ files: [NATIVE, WORKFLOW] })], runs: [run({ id: 1, pr: 7, sha: A, ids: ["2487-te-deck"], event: "pull_request" })] });
  await editedWorkflow.tick();
  assert.equal(editedWorkflow.dispatched.length, 1);
});

test("the retry cap: a failing head is retried up to the cap and no further", async () => {
  const w = world({ prs: [visual()] });
  for (let i = 0; i < 5; i++) {
    await w.tick();
    const r = w.runs.at(-1);
    if (r && r.status !== "completed") Object.assign(r, run({ id: r.id, pr: 7, sha: A, conclusion: "failure", ids: ["2487-te-deck"], failedAt: "capture" }));
  }
  assert.equal(w.dispatched.length, MAX_ATTEMPTS);
  assert.equal(w.issues.length, 0, "one PR failing is not a shared fault");
});

test("a head that moved before the run started is not a failed attempt or a harness fault", async () => {
  const stale = (id, pr) => run({ id, pr, sha: A, conclusion: "failure", failedAt: "head" });
  const w = world({ prs: [visual()], runs: [stale(1, 7), stale(2, 7), stale(3, 8)] });
  await w.tick();
  assert.equal(w.dispatched.length, 1);
  assert.equal(w.issues.length, 0);
});

test("a shared harness failure suspends dispatch and reports once; closing the issue resumes", async () => {
  const failed = (id, pr, head) => run({ id, pr, sha: head, conclusion: "failure", ids: ["2487-te-deck"], failedAt: "capture" });
  const w = world({ prs: [visual({ number: 9, sha: C })], runs: [failed(1, 7, A), failed(2, 8, B)] });
  const first = await w.tick();
  const second = await w.tick();
  assert.deepEqual(w.dispatched, []);
  assert.equal(w.issues.length, 1);
  assert.match(w.issues[0].body, /actions\/runs\/2\b/);
  assert.equal(first.newFault, true);
  assert.equal(second.newFault, false);
  Object.assign(w.issues[0], { state: "closed", closed_at: new Date(NOW).toISOString() });
  await w.tick();
  assert.equal(w.dispatched.length, 1, "failures from before the close no longer count");
});

test("only trusted capture runs are evidence: forks and edited workflows neither suspend nor clear a fault", async () => {
  const failed = (id, pr, over = {}) => run({ id, pr, sha: A, conclusion: "failure", failedAt: "capture", event: "pull_request", ...over });
  const fork = (r) => ({ ...r, head_repository: { full_name: "someone/modelplan" } });
  const prs = [visual({ number: 9, sha: C }), visual({ number: 5, sha: B, body: "", files: [WORKFLOW] }), visual({ number: 6, sha: sha("d"), body: "", files: [WORKFLOW] })];
  for (const runs of [[fork(failed(1, 7)), fork(failed(2, 8))], [failed(1, 5), failed(2, 6)], [failed(1, 7, { event: "workflow_dispatch", branch: "claude/x" }), failed(2, 8, { event: "workflow_dispatch", branch: "claude/y" })]]) {
    const w = world({ prs, runs });
    assert.equal((await w.tick()).suspended, false);
    assert.equal(w.issues.length, 0);
  }
  const masked = world({ prs, runs: [failed(1, 7, { event: "workflow_dispatch" }), failed(2, 8, { event: "workflow_dispatch" }), fork(run({ id: 3, pr: 4, sha: B, ids: ["settings-general"], event: "pull_request" }))] });
  assert.equal((await masked.tick()).suspended, true);
});

test("a success between failures, or an issue opened by someone else, does not suspend", async () => {
  const failed = (id, pr) => run({ id, pr, sha: A, conclusion: "failure", failedAt: "capture" });
  const w = world({
    prs: [visual({ number: 9, sha: C })],
    runs: [failed(1, 7), run({ id: 2, pr: 6, sha: B, ids: ["settings-general"] }), failed(3, 8)],
    issues: [{ state: "open", user: OWNER, body: "<!-- design-capture-suspended -->", closed_at: null }],
  });
  await w.tick();
  assert.equal(w.dispatched.length, 1);
  assert.equal(w.issues.length, 1);
});

test("Mac runners are scarce: captures in flight are capped", async () => {
  const prs = [1, 2, 3, 4].map((n) => visual({ number: n, sha: sha(String(n)) }));
  const w = world({ prs });
  await w.tick();
  await w.tick();
  assert.equal(w.dispatched.length, MAX_IN_FLIGHT);
});

test("an event narrows the sweep to its PR or head, and a dry run writes nothing", async () => {
  const prs = [visual(), visual({ number: 8, sha: B })];
  const one = world({ prs });
  await one.tick({ only: { sha: B } });
  assert.deepEqual(one.dispatched.map((d) => d.pr), ["8"]);
  const dry = world({ prs });
  const result = await dry.tick({ dryRun: true });
  assert.deepEqual(dry.dispatched, []);
  assert.equal(result.dispatched.length, 2);
});

test("the workflow's own dedupe skips a set another trusted run already captured", async () => {
  const w = world({ prs: [visual()], runs: [run({ id: 1, pr: 7, sha: A, ids: ["2487-te-deck"] })] });
  const same = (ids, runId) => dedupe({ gh: w.gh, repo: REPO, pr: 7, sha: A, ids, runId });
  assert.equal(await same(["2487-te-deck"], 99), true);
  assert.equal(await same(["2487-te-deck"], 1), false, "a rerun of the capturing run captures again");
  assert.equal(await same(["2487-te-where"], 99), false);
});

test("the workflow's own dedupe defers to an earlier run that is still capturing the same set", async () => {
  const busy = run({ id: 5, pr: 7, sha: A, status: "in_progress", conclusion: null, ids: ["2487-te-deck"] });
  const w = world({ prs: [visual()], runs: [busy] });
  const same = (runId) => dedupe({ gh: w.gh, repo: REPO, pr: 7, sha: A, ids: ["2487-te-deck"], runId });
  assert.equal(await same(9), true);
  assert.equal(await same(3), false, "of two runs only the later one steps back");
});

test("the workflows: hosted Linux readiness with main's code, and design-captures records and dedupes its set", () => {
  const load = (name) => parseWorkflowYaml(fs.readFileSync(new URL(`../../.github/workflows/${name}`, import.meta.url), "utf8"));
  const ready = load("design-capture-readiness.yml");
  if (ready.unavailable) return;
  const job = ready.doc.jobs.ready;
  assert.equal(job["runs-on"], "ubuntu-24.04");
  assert.match(job.if, /github\.ref == 'refs\/heads\/main'/);
  assert.equal(job.steps.find((s) => s.uses?.startsWith("actions/checkout@")).with.ref, "main");
  assert.ok(!JSON.stringify(ready.doc).includes("secrets."));
  assert.deepEqual(Object.keys(ready.doc.on), ["workflow_run", "schedule", "workflow_dispatch"]);
  const captures = load("design-captures.yml").doc;
  assert.equal(captures.permissions.actions, "read");
  const steps = captures.jobs["design-captures"].steps;
  const names = steps.map((s) => s.name ?? s.uses);
  assert.ok(names.indexOf("Record the scenario set") < names.indexOf("Capture the declared scenarios"));
  assert.match(steps.find((s) => s.name === "Capture the declared scenarios").if, /skip != 'true'/);
});
