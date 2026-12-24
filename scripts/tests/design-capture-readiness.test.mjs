// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { dedupe, MAX_ATTEMPTS, MAX_IN_FLIGHT, reconcile, setKey } from "../design-capture-readiness.mjs";
import { client } from "../merge-gates/github.mjs";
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
    number: p.number, state: p.state ?? "open", draft: !!p.draft, user: OWNER, body: p.body,
    base: { ref: "main", repo: { full_name: REPO } }, head: { sha: p.sha, repo: { full_name: p.fork ?? REPO } },
  });
  const captureRuns = () => [...w.runs].filter((r) => r.path === WORKFLOW).sort((a, b) => b.id - a.id);
  const get = async (path) => {
    let m;
    if ((m = /^\/pulls\/(\d+)$/.exec(path))) return shape(pr(m[1]));
    if (path.startsWith("/actions/workflows/design-captures.yml/runs")) return { workflow_runs: captureRuns().slice(0, 100) };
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
    if ((m = /^\/actions\/workflows\/design-captures\.yml\/runs\?status=(\w+)$/.exec(path))) return captureRuns().filter((r) => r.status === m[1] || r.conclusion === m[1]);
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

const proof = (pr, head, ids, attempt) =>
  ({ name: `design-capture-done-pr-${pr}-${head}-${setKey(ids)}-attempt-${attempt}`, size_in_bytes: 100, expired: false });

// failedAt: the step that failed. ids: the scenario set the run recorded (null: it stopped before recording one).
function run({ id, pr, sha: head, status = "completed", conclusion = "success", ids = null, failedAt = null, event = "workflow_dispatch", branch = "main", at = NOW - 60_000, done = at }) {
  const artifacts = [];
  if (ids) artifacts.push({ name: `design-capture-set-pr-${pr}-${head}-${setKey(ids)}`, size_in_bytes: 100, expired: false });
  if (ids && conclusion === "success") artifacts.push({ name: `design-captures-pr-${pr}-${head}`, size_in_bytes: 70_000, expired: false });
  if (ids && conclusion === "success") artifacts.push(proof(pr, head, ids, 1));
  const step = (name, c) => ({ name, conclusion: c });
  const steps = [step("Verify the current PR head", failedAt === "head" ? "failure" : "success")];
  if (failedAt !== "head") steps.push(step("Capture the declared scenarios", failedAt === "capture" ? "failure" : "success"));
  return {
    id, path: WORKFLOW, event, head_branch: branch, head_repository: { full_name: REPO }, status, conclusion, run_attempt: 1,
    display_title: `design-captures PR #${pr} @ ${head}`, created_at: new Date(at).toISOString(), updated_at: new Date(done).toISOString(), artifacts,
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

test("an undeclared ready native PR with a visual change gets the default scenario; a draft is never captured, declared or not", async () => {
  const body = "Visual-change: te-deck";
  const files = ["desktop/native/ModelPlanDock/Sources/View.swift"]; // no registered surface
  const w = world({ prs: [visual({ body, files }), visual({ number: 8, sha: B, body, files, draft: true }), visual({ number: 9, sha: C, draft: true })] });
  await w.tick();
  await w.tick({ only: { pr: 9 } });
  assert.deepEqual(w.dispatched.map((d) => d.pr), ["7"]);
});

test("a ready PR that changes a captured surface without declaring scenarios is reported, not captured", async () => {
  const w = world({ prs: [visual({ body: "Visual-change: te-deck" })] });
  const lines = [];
  await w.tick({ log: (l) => lines.push(l) });
  assert.deepEqual(w.dispatched, []);
  assert.match(lines.join("\n"), /::warning::#7: .*no Design-captures line.*settings-general/);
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

test("a rerun for another set does not make the set of the failed attempt captured", async () => {
  // Attempt 1 recorded set A and failed; after a body edit, attempt 2 of the same run captured set B.
  const rerun = run({ id: 1, pr: 7, sha: A, ids: ["settings-general"] });
  rerun.run_attempt = 2;
  rerun.artifacts = [
    ...run({ id: 1, pr: 7, sha: A, ids: ["2487-te-deck"], conclusion: "failure" }).artifacts,
    ...rerun.artifacts.filter((a) => !a.name.startsWith("design-capture-done-")),
    proof(7, A, ["settings-general"], 2),
  ];
  const w = world({ prs: [visual()], runs: [rerun] });
  const same = (ids) => dedupe({ gh: w.gh, repo: REPO, pr: 7, sha: A, ids, runId: 99 });
  assert.equal(await same(["2487-te-deck"]), false);
  assert.equal(await same(["settings-general"]), true);
  await w.tick();
  assert.deepEqual(w.dispatched, [{ pr: "7", sha: A }]);
});

// Runs design-captures.yml's own steps up to the head verification against a stub gh, and returns their conclusions.
function headSteps(doc, gh) {
  const all = doc.jobs["design-captures"].steps;
  const steps = all.slice(0, all.findIndex((s) => s.name === "Verify the current PR head") + 1);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "design-capture-head-"));
  try {
    fs.writeFileSync(path.join(dir, "gh"), `#!/bin/sh\n${gh}\n`, { mode: 0o755 });
    let failed = false;
    return steps.map((s) => {
      const env = {
        PATH: `${dir}${path.delimiter}${process.env.PATH}`, RUNNER_TEMP: dir, GITHUB_OUTPUT: path.join(dir, "output"),
        GITHUB_REPOSITORY: REPO, GITHUB_EVENT_NAME: "workflow_dispatch", PR: "7", HEAD_SHA: A,
      };
      const conclusion = failed ? "skipped" : spawnSync("bash", ["-eo", "pipefail", "-c", s.run], { env }).status === 0 ? "success" : "failure";
      failed ||= conclusion === "failure";
      return { name: s.name, conclusion };
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("a failed head read uses up the retry allowance; only a head that was read and differs is superseded", { skip: process.platform === "win32" }, async () => {
  const { doc, unavailable } = parseWorkflowYaml(fs.readFileSync(new URL(`../../${WORKFLOW}`, import.meta.url), "utf8"));
  if (unavailable) return;
  const answer = (head) => `echo '${JSON.stringify({ state: "open", head: { sha: head, repo: { full_name: REPO } } })}'`;
  assert.ok(headSteps(doc, answer(A)).every((s) => s.conclusion === "success"));
  for (const [gh, dispatches] of [["exit 1", MAX_ATTEMPTS], [answer(B), 5]]) {
    const steps = headSteps(doc, gh);
    const w = world({ prs: [visual()] });
    for (let i = 0; i < 5; i++) {
      await w.tick();
      const r = w.runs.at(-1);
      if (r && r.status !== "completed") Object.assign(r, { status: "completed", conclusion: "failure", jobs: [{ steps }] });
    }
    assert.equal(w.dispatched.length, dispatches, gh);
  }
});

test("the retry cap: a head whose runs fail outside the capture step is retried up to the cap and no further", async () => {
  const w = world({ prs: [visual()] });
  for (let i = 0; i < 5; i++) {
    await w.tick();
    const r = w.runs.at(-1);
    if (r && r.status !== "completed") Object.assign(r, run({ id: r.id, pr: 7, sha: A, conclusion: "failure", ids: ["2487-te-deck"] }));
  }
  assert.equal(w.dispatched.length, MAX_ATTEMPTS);
  assert.equal(w.issues.length, 0, "one PR failing is not a shared fault");
});

test("a scenario that failed is not retried at that head; the next head and other sets are captured", async () => {
  const failed = run({ id: 1, pr: 7, sha: A, conclusion: "failure", ids: ["2487-te-deck"], failedAt: "capture" });
  const same = world({ prs: [visual()], runs: [failed] });
  await same.tick();
  assert.deepEqual(same.dispatched, []);
  assert.equal(same.issues.length, 0, "one PR failing is not a shared fault");
  for (const over of [{ sha: B }, { body: "Design-captures: 2487-te-usage" }]) {
    const w = world({ prs: [visual(over)], runs: [failed] });
    await w.tick();
    assert.equal(w.dispatched.length, 1, JSON.stringify(over));
  }
});

test("a scenario that failed before a shared harness fault was closed gets its retry", async () => {
  const closed = { state: "closed", user: BOT, body: "<!-- design-capture-suspended -->", closed_at: new Date(NOW).toISOString() };
  const failed = run({ id: 1, pr: 7, sha: A, conclusion: "failure", ids: ["2487-te-deck"], failedAt: "capture" });
  const w = world({ prs: [visual()], runs: [failed], issues: [closed] });
  await w.tick();
  assert.equal(w.dispatched.length, 1);
  Object.assign(w.runs.at(-1), { ...failed, id: w.runs.at(-1).id, created_at: new Date(NOW + 1000).toISOString() });
  await w.tick();
  assert.equal(w.dispatched.length, 1);
});

test("only trusted capture runs use up retries: a fork or another branch cannot exhaust a PR's allowance", async () => {
  const fork = { head_repository: { full_name: "someone/modelplan" } };
  // With the scenario-set artifact, and with only the run title.
  for (const [ids, over] of [[["2487-te-deck"], fork], [null, fork], [["2487-te-deck"], { head_branch: "claude/x" }], [null, { head_branch: "claude/x" }]]) {
    const runs = [1, 2].map((id) => ({ ...run({ id, pr: 7, sha: A, conclusion: "failure", ids, failedAt: "capture" }), ...over }));
    const w = world({ prs: [visual()], runs });
    await w.tick();
    assert.equal(w.dispatched.length, 1, JSON.stringify([ids, over]));
  }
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

test("harness-fault evidence is ordered by when the latest attempt finished, not by run id", async () => {
  const at = (s) => NOW + s * 1000;
  const failed = (id, pr, over) => run({ id, pr, sha: A, conclusion: "failure", failedAt: "capture", ...over });
  const passed = (over) => run({ id: 1, pr: 6, sha: B, ids: ["settings-general"], ...over });
  // Run 2 fails, then the older run 1 succeeds (overlap or rerun), then run 3 fails for another PR.
  const runs = [passed({ at: at(1), done: at(3) }), failed(2, 7, { at: at(2), done: at(2) }), failed(3, 8, { at: at(4), done: at(4) })];
  const w = world({ prs: [visual({ number: 9, sha: C })], runs });
  assert.equal((await w.tick()).suspended, false);
  assert.equal(w.issues.length, 0);
  // The same when run 1 was created before the last suspension issue closed and finished after it.
  const closed = { state: "closed", user: BOT, body: "<!-- design-capture-suspended -->", closed_at: new Date(at(0)).toISOString() };
  const reopened = world({ prs: w.prs, runs: [passed({ at: at(-1), done: at(3) }), ...runs.slice(1)], issues: [closed] });
  assert.equal((await reopened.tick()).suspended, false);
});

test("a head's failures before the set was recorded still count after more than 100 newer runs", async () => {
  // Newer runs of another PR: a draft's skipped pull_request runs and successful captures.
  const later = () => Array.from({ length: 101 }, (_, i) => run({ id: 10 + i, pr: 6, sha: B, ...(i % 2 ? { ids: ["settings-general"] } : { conclusion: "skipped" }) }));
  // No runner, a hang or a broken workflow: the run stops before any step records the set.
  const early = (id, conclusion) => ({ ...run({ id, pr: 7, sha: A, conclusion }), jobs: [] });
  for (const conclusion of ["failure", "timed_out", "startup_failure"]) {
    const spent = world({ prs: [visual()], runs: [early(1, conclusion), early(2, conclusion), ...later()] });
    await spent.tick();
    assert.deepEqual(spent.dispatched, [], conclusion);
  }
  const once = world({ prs: [visual()], runs: [early(1, "failure"), ...later()] });
  await once.tick();
  assert.equal(once.dispatched.length, 1);
  Object.assign(once.runs.at(-1), { status: "completed", conclusion: "failure", jobs: [] });
  once.runs.push(...later().map((r) => ({ ...r, id: r.id + 2000 })));
  await once.tick();
  assert.equal(once.dispatched.length, 1, "the allowance is not renewed by newer runs");
});

test("Mac runners are scarce: captures in flight are capped", async () => {
  const prs = [1, 2, 3, 4].map((n) => visual({ number: n, sha: sha(String(n)) }));
  const w = world({ prs });
  await w.tick();
  await w.tick();
  assert.equal(w.dispatched.length, MAX_IN_FLIGHT);
});

test("an older active capture is found however many runs came after it", async () => {
  const later = () => Array.from({ length: 100 }, (_, i) => run({ id: 10 + i, pr: 6, sha: B, ids: ["settings-general"] }));
  const busy = (id, pr, head, status) => run({ id, pr, sha: head, status, conclusion: null });
  for (const status of ["queued", "in_progress", "requested", "waiting", "pending"]) {
    const w = world({ prs: [visual()], runs: [busy(1, 7, A, status), ...later()] });
    await w.tick();
    assert.deepEqual(w.dispatched, [], status);
  }
  const capped = world({ prs: [visual()], runs: [busy(1, 3, B, "in_progress"), busy(2, 4, C, "queued"), ...later()] });
  await capped.tick();
  assert.deepEqual(capped.dispatched, [], "older captures of other PRs still count against the cap");
});

test("a head that moved, closed or became a draft while the PR was checked is not dispatched", async () => {
  for (const change of [{ sha: B }, { state: "closed" }, { draft: true }]) {
    const w = world({ prs: [visual()] });
    const all = w.gh.all;
    w.gh.all = async (path, key) => {
      const out = await all(path, key);
      if (path.startsWith("/actions/artifacts?")) Object.assign(w.prs[0], change);
      return out;
    };
    const result = await w.tick();
    assert.deepEqual(w.dispatched, [], JSON.stringify(change));
    assert.equal(result.failed, 0);
  }
});

// The real client's POST against a gateway that fails after GitHub did, or did not, accept it. sent: the PR of each
// dispatch, or the path of any other POST.
function gatewayFailure(t, w, { accepted }) {
  const sent = [];
  t.mock.method(globalThis, "fetch", async (url, { body }) => {
    const path = new URL(url).pathname.replace(`/repos/${REPO}`, "");
    sent.push(JSON.parse(body).inputs?.pr ?? path);
    if (accepted) await w.gh.post(path, JSON.parse(body));
    return new Response("bad gateway", { status: 502 });
  });
  const gh = { ...w.gh, post: client({ token: "t", repo: REPO }).post };
  return { sent, tick: () => reconcile({ gh, repo: REPO, registry, log: () => {} }) };
}

test("an accepted dispatch answered by a gateway failure is not sent again: the run at that head is found", async (t) => {
  const w = world({ prs: [visual()] });
  const gateway = gatewayFailure(t, w, { accepted: true });
  const result = await gateway.tick();
  assert.deepEqual(gateway.sent, ["7"]);
  assert.deepEqual(result.dispatched.map((d) => d.pr), [7]);
  assert.equal(result.failed, 0);
});

test("an uncertain dispatch with no run at its head stops the sweep: nothing else is sent", async (t) => {
  const w = world({ prs: [visual(), visual({ number: 8, sha: B })] });
  const gateway = gatewayFailure(t, w, { accepted: false });
  const result = await gateway.tick();
  assert.deepEqual(gateway.sent, ["7"]);
  assert.deepEqual(result.dispatched, []);
  assert.equal(result.failed, 1);
});

test("a gateway failure on the suspension issue does not send it again, and at most one open issue results", async (t) => {
  const failed = (id, pr, head) => run({ id, pr, sha: head, conclusion: "failure", ids: ["2487-te-deck"], failedAt: "capture" });
  const w = world({ prs: [visual({ number: 9, sha: C })], runs: [failed(1, 7, A), failed(2, 8, B)] });
  const gateway = gatewayFailure(t, w, { accepted: true });
  await assert.rejects(gateway.tick(), /POST \/issues: HTTP 502/);
  assert.deepEqual(gateway.sent, ["/issues"]);
  // The next sweep finds the accepted issue and opens no other.
  assert.equal((await gateway.tick()).suspended, true);
  assert.deepEqual(gateway.sent, ["/issues"]);
  assert.equal(w.issues.filter((i) => i.state === "open").length, 1);
  assert.deepEqual(w.dispatched, []);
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
  // Ready native PRs start their own capture, so a finished mac-compile wakes nothing here.
  assert.deepEqual(ready.doc.on.workflow_run.workflows, ["U11 cockpit web", "design-captures"]);
  const captures = load("design-captures.yml").doc;
  assert.equal(captures.permissions.actions, "read");
  const steps = captures.jobs["design-captures"].steps;
  const names = steps.map((s) => s.name ?? s.uses);
  assert.ok(names.indexOf("Record the scenario set") < names.indexOf("Capture the declared scenarios"));
  assert.match(steps.find((s) => s.name === "Capture the declared scenarios").if, /skip != 'true'/);
  const done = steps.findIndex((s) => s.name === "Record the captured set");
  assert.ok(done > names.indexOf("Capture the declared scenarios"), "the proof is stored only after the capture");
  assert.match(steps[done].with.name, /^design-capture-done-.*\.set \}\}-attempt-\$\{\{ github\.run_attempt \}\}$/);
});

test("a rerun uploads its pictures and marker, and readiness reads both as that attempt's", async (t) => {
  const parsed = parseWorkflowYaml(fs.readFileSync(new URL(`../../${WORKFLOW}`, import.meta.url), "utf8"));
  if (parsed.unavailable) return t.skip("no YAML parser");
  const uploads = parsed.doc.jobs["design-captures"].steps
    .filter((s) => s.uses?.startsWith("actions/upload-artifact@") && s.if !== "failure()");
  const stored = new Map();
  for (const attempt of [1, 2]) {
    const values = {
      "steps.head.outputs.pr": "7", "steps.head.outputs.sha": A, "steps.dedupe.outputs.set": "2487-te-deck",
      "github.run_attempt": String(attempt),
    };
    for (const step of uploads) {
      const name = step.with.name.replace(/\$\{\{ *(.*?) *\}\}/g, (_, key) => values[key] ?? assert.fail(`unknown expression ${key}`));
      // upload-artifact@v4 refuses a name the run already holds unless it may overwrite it.
      assert.ok(!stored.has(name) || String(step.with.overwrite) === "true", `attempt ${attempt} cannot upload ${name} again`);
      stored.set(name, { name, size_in_bytes: 100, expired: false, attempt });
    }
    const rerun = run({ id: 1, pr: 7, sha: A, ids: ["2487-te-deck"] });
    rerun.run_attempt = attempt;
    rerun.artifacts = [...stored.values()];
    const w = world({ prs: [visual()], runs: [rerun] });
    assert.equal(await dedupe({ gh: w.gh, repo: REPO, pr: 7, sha: A, ids: ["2487-te-deck"], runId: 99 }), true,
      `attempt ${attempt} is read as captured`);
    assert.equal(stored.get(`design-captures-pr-7-${A}`)?.attempt, attempt, "the pictures are this attempt's");
  }
});
