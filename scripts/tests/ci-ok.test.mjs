// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { finalVerdict } from "../ci-ok/final.mjs";
import resultNames from "../ci-ok/results.json" with { type: "json" };
import { changeScope, checksVerdict, DRAFT_TITLE, FAMILIES, newestRuns, NO_MARKDOWN, readCommit, shardsOf, testedCommit } from "../ci-ok/checks.mjs";
import { compare, oldResults } from "../ci-ok/checks-compare.mjs";
import { requiredJobNames, SHARED_SCOPE_DECISION, SHARED_SCOPE_OUTPUTS, SHARED_SCOPE_SHA, TRAIN_REQUIRED, WEBKIT_SHARDS } from "../merge-gates/queue-mac.mjs";
import { DRAFT_DEFERRED_TITLE } from "../merge-gates/rules.mjs";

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
  const run = (env) => spawnSync(process.execPath, [fileURLToPath(new URL("../ci-ok/final.mjs", import.meta.url))], { encoding: "utf8", env: { PATH: process.env.PATH, ...env } });
  assert.equal(run({ NEEDS: JSON.stringify({ a: ok("success") }), EXPECT: '{"a": "success"}' }).status, 0);
  const red = run({ NEEDS: JSON.stringify({ a: ok("skipped") }), EXPECT: '{"a": "success"}' });
  assert.equal(red.status, 1);
  assert.match(red.stdout, /::error title=workflow result::a: skipped although it had to run/);
  assert.equal(run({ NEEDS: "not json", EXPECT: "{}" }).status, 1);
});

// ---- #3034: the one result "checks" (preparation) ----
const root = new URL("../../", import.meta.url), CI = ".github/workflows/ci.yml", COCKPIT = ".github/workflows/u11-cockpit.yml";
const file = (path) => readFileSync(new URL(path, root), "utf8");
const HEAD = "a".repeat(40);
const family = (path) => path.split("/").pop().replace(".yml", "");
const code = (event, on = true) => new Map([[`${CI}:run`, true], [".github/workflows/repo-checks.yml:run", true],
  ...FAMILIES.slice(2).map((path) => [`${path}:run`, on]), [`${COCKPIT}:visual`, on]]);

// Every workflow's jobs as GitHub lists them on a ready pull request (or, before #2312, in a merge group).
function commit({ event = "pull_request", on = true } = {}) {
  const runs = FAMILIES.map((path, i) => {
    const run = { id: 100 + i, path, event, head_sha: HEAD, status: "completed", conclusion: "success", run_number: 9, run_attempt: 1, display_title: "Ready-only CI: ready PR" };
    const jobs = TRAIN_REQUIRED.filter((e) => e.workflow === path && !["native-smoke", "queue-reuse"].includes(e.key)).flatMap((e) =>
      e.key === "queue-scope" ? [{ name: "queue-scope", conclusion: "success", steps: ["run", "visual"].map((out) => ({ name: `Queue scope decision: ${out}=${on}`, conclusion: "success" })) }]
        : (on || path === CI || typeof e.gate === "string" ? requiredJobNames(e) : [e.label]).map((name) => ({ name, conclusion: on || path === CI || typeof e.gate === "string" ? "success" : "skipped" })));
    if (path === CI) jobs.push({ name: "draft-proof", conclusion: "skipped" });
    return { ...run, jobs: jobs.map((job) => ({ status: "completed", run_id: run.id, head_sha: HEAD, run_attempt: 1, ...job })) };
  });
  return { event, sha: HEAD, runs, scope: code(event, on) };
}
const jobIn = (input, path, name) => input.runs.find((run) => run.path === path).jobs.find((job) => job.name === name);
const allJobs = (input) => input.runs.flatMap((run) => run.jobs.filter((job) => job.name !== "draft-proof").map((job) => [run.path, job.name]));

test("#3034: one result is green only when every expected job of all thirteen workflows ran", () => {
  for (const on of [true, false]) {
    const verdict = checksVerdict(commit({ on }));
    assert.deepEqual([verdict.problems, verdict.pending, verdict.state], [[], [], "success"], String(on));
  }
  // Every single job, one at a time: missing, cancelled, failed, timed out, skipped, unfinished, listed twice.
  for (const [path, name] of allJobs(commit())) {
    const judge = (change) => { const input = commit(); change(input, input.runs.find((run) => run.path === path)); return checksVerdict(input); };
    const red = (change, why, label) => {
      const verdict = judge(change);
      assert.equal(verdict.state, "failure", `${path} ${name} ${label}`);
      assert.ok(verdict.problems.some((text) => text.startsWith(`${family(path)}: `) && why.test(text)), `${name} ${label}: ${verdict.problems}`);
    };
    red((_, run) => { run.jobs = run.jobs.filter((job) => job.name !== name); }, /missing/, "missing");
    for (const conclusion of ["cancelled", "failure", "timed_out", "neutral"]) red((input) => { jobIn(input, path, name).conclusion = conclusion; }, new RegExp(conclusion), conclusion);
    red((input) => { jobIn(input, path, name).conclusion = "skipped"; }, /skipped although/, "skipped");
    red((input, run) => { run.jobs.push({ ...jobIn(input, path, name) }); }, /listed 2 times/, "twice");
    assert.equal(judge((input) => Object.assign(jobIn(input, path, name), { status: "in_progress", conclusion: null })).state, "pending", `${name} unfinished`);
  }
  // A whole workflow: no run, no readable jobs, another commit's run, another run's job.
  for (const path of FAMILIES) {
    const without = commit(); without.runs = without.runs.filter((run) => run.path !== path);
    assert.match(checksVerdict(without).problems.join(), new RegExp(`${family(path)}: missing, no run`));
    for (const change of [(run) => { run.jobs = null; }, (run) => { run.head_sha = "b".repeat(40); }, (run) => { run.jobs[0].run_id = 1; }, (run) => { run.jobs[0].head_sha = "b".repeat(40); }]) {
      const input = commit(); change(input.runs.find((run) => run.path === path));
      assert.equal(checksVerdict(input).state, "failure", path);
    }
  }
});

test("#3034: a wrong, missing or unreadable scope never reads as nothing to run", () => {
  // The workflow recorded "nothing to run" and skipped, but the change needs it.
  for (const path of FAMILIES.slice(2)) {
    const input = commit({ on: false }); input.scope.set(`${path}:run`, true);
    assert.match(checksVerdict(input).problems.join(), new RegExp(`${family(path)}: .*wrong scope, run=false was recorded`), path);
  }
  const visual = commit({ on: false }); visual.scope.set(`${COCKPIT}:visual`, true);
  assert.match(checksVerdict(visual).problems.join(), /u11-cockpit: visual: wrong scope/);
  const ran = commit({ on: false }); jobIn(ran, ".github/workflows/u14-harness.yml", "engine").conclusion = "success";
  assert.match(checksVerdict(ran).problems.join(), /engine ran although run=false was recorded/);
  // A group whose window changes a producer runs more than its own change needs. That is safe.
  const wider = commit(); wider.scope = code("pull_request", false);
  assert.equal(checksVerdict(wider).state, "success");

  for (const scope of [null, undefined, {}, new Map()]) assert.equal(checksVerdict({ ...commit(), scope }).state, "failure");
  const scopeSteps = (steps) => { const input = commit({ on: false }); jobIn(input, ".github/workflows/u14-harness.yml", "queue-scope").steps = steps; return checksVerdict(input); };
  const step = (value) => ({ name: `Queue scope decision: run=${value}`, conclusion: "success" });
  for (const steps of [[], [step(true), step(false)], [step("maybe")]]) assert.match(scopeSteps(steps).problems.join(), /no clear run decision/);
  assert.equal(checksVerdict({ ...commit(), event: "push" }).state, "failure");
  assert.equal(checksVerdict({ ...commit(), sha: "abc" }).state, "failure");
});

test("#3034: drafts stay pending, and a ready run may reuse only a draft run that passed", () => {
  const draft = commit();
  for (const run of draft.runs.slice(2)) Object.assign(run, { conclusion: "skipped", display_title: DRAFT_TITLE });
  assert.equal(DRAFT_TITLE, DRAFT_DEFERRED_TITLE);
  assert.equal(checksVerdict(draft).state, "pending");
  jobIn(draft, CI, "cli").conclusion = "failure";
  assert.equal(checksVerdict(draft).state, "failure");

  const old = { ...commit().runs[0], id: 7 };
  old.jobs = [...old.jobs.map((job) => ({ ...job, run_id: 7 })), { name: "ci result", status: "completed", conclusion: "success", steps: [{ name: "Draft CI evidence", conclusion: "success" }] }];
  const reuse = (earlierCi, proof = "success") => {
    const input = commit();
    for (const name of ["cli", "codex", "checks"]) jobIn(input, CI, name).conclusion = "skipped";
    jobIn(input, CI, "draft-proof").conclusion = proof;
    return checksVerdict({ ...input, earlierCi }).state;
  };
  assert.equal(reuse([old]), "success");
  assert.equal(reuse([]), "failure");
  assert.equal(reuse([old], "skipped"), "failure");
  assert.equal(reuse([{ ...old, head_sha: "b".repeat(40) }]), "failure");
  assert.equal(reuse([{ ...old, conclusion: "failure" }]), "failure");
  assert.equal(reuse([{ ...old, jobs: old.jobs.filter((job) => job.name !== "codex") }]), "failure");
});

// The shared merge-group run (#2312): one ci.yml run holds every family.
function group(on = true) {
  const input = commit({ event: "merge_group", on }), ci = input.runs[0];
  const steps = [SHARED_SCOPE_SHA(HEAD), ...Object.entries(SHARED_SCOPE_OUTPUTS).flatMap(([path, outs]) => outs.map((out) =>
    SHARED_SCOPE_DECISION(path, out, family(path) === "ci" || family(path) === "repo-checks" || (on && !["gui", "train"].includes(out)))))];
  const jobs = input.runs.flatMap((run) => run.jobs.filter((job) => !["queue-scope", "draft-proof"].includes(job.name)).map((job) => ({ ...job, run_id: ci.id, name: run === ci ? job.name : `${family(run.path)} / ${job.name}` })));
  // The Mac-only families are called too; their jobs are not judged here.
  const others = Object.keys(SHARED_SCOPE_OUTPUTS).filter((path) => !FAMILIES.includes(path)).map((path) => ({ name: `${family(path)} / mac-tail`, status: "completed", conclusion: "skipped", run_id: ci.id, head_sha: HEAD, run_attempt: 1 }));
  ci.jobs = [{ name: "shared-queue-scope", status: "completed", conclusion: "success", labels: ["ubuntu-latest"], runner_group_name: "GitHub Actions", run_id: ci.id, head_sha: HEAD, run_attempt: 1, steps: steps.map((name) => ({ name, conclusion: "success" })) }, ...jobs, ...others];
  return { ...input, runs: [ci] };
}

test("#3034: a merge group is judged on its shared scope record, family by family", () => {
  for (const on of [true, false]) assert.deepEqual(checksVerdict(group(on)).problems, [], String(on));
  assert.equal(checksVerdict(group()).state, "success");
  for (const name of group().runs[0].jobs.map((job) => job.name).filter((name) => !name.endsWith("mac-tail"))) for (const change of [
    (run) => { run.jobs = run.jobs.filter((job) => job.name !== name); },
    (run) => { run.jobs.find((job) => job.name === name).conclusion = "cancelled"; },
    (run) => { run.jobs.find((job) => job.name === name).conclusion = "skipped"; },
  ]) {
    const input = group(); change(input.runs[0]);
    assert.equal(checksVerdict(input).state, "failure", name);
  }
  const wrong = group(false); wrong.scope = code("merge_group");
  assert.match(checksVerdict(wrong).problems.join(), /desktop: native-partition: wrong scope/);
  // The smoke belongs to modelplan-gates, which can wait for a hosted Mac: shown, not judged.
  const smoke = group(); smoke.runs[0].jobs.push({ name: "desktop / native-smoke", status: "completed", conclusion: "cancelled", run_id: 100, head_sha: HEAD, run_attempt: 1 });
  const verdict = checksVerdict(smoke);
  assert.deepEqual([verdict.state, verdict.unjudged], ["success", ["desktop: native-smoke cancelled"]]);
});

test("#3034: the scope is computed from the change with the workflows' own path lists", () => {
  const scope = (event, paths) => changeScope({ event, paths, workflowText: file });
  const on = (map) => [...map].filter(([, value]) => value).map(([key]) => `${family(key.split(":")[0])}.${key.split(":")[1]}`).sort();
  assert.deepEqual(on(scope("pull_request", ["README.md"])), ["ci.run", "repo-checks.run"]);
  assert.ok(on(scope("pull_request", ["tools/u14/x.py"])).includes("u14-harness.run"));
  assert.ok(on(scope("pull_request", ["desktop/cockpit/web/x.ts"])).includes("u11-cockpit.visual"));
  assert.ok(!on(scope("pull_request", ["desktop/README.md"])).includes("desktop.run"), "pull requests leave Markdown out");
  assert.ok(on(scope("merge_group", ["desktop/README.md"])).includes("desktop.run"), "a group does not");
  // A group that changes a producer runs every family; so does this file's own directory.
  assert.equal(on(scope("merge_group", ["scripts/ci-ok/checks.mjs"])).length, scope("merge_group", ["scripts/ci-ok/checks.mjs"]).size);
  for (const paths of [[], null]) assert.throws(() => scope("pull_request", paths), /not known/);
  assert.throws(() => changeScope({ event: "pull_request", paths: ["a"], workflowText: () => "" }), /expected one QUEUE_PATHS/);
  // The Markdown rule and the shard list are read from the same places the workflows use.
  const excludes = FAMILIES.filter((path) => /QUEUE_PATHS/.test(file(path)) && /exclude,glob\)\*\*\/\*\.md/.test(file(path))).map(family);
  assert.deepEqual(excludes.sort(), [...NO_MARKDOWN].sort());
  assert.deepEqual(shardsOf(file(COCKPIT)), [...WEBKIT_SHARDS]);
  assert.equal(shardsOf("none"), null);
});

test("#3034: the newest run decides, and an unreadable read is never green", async () => {
  const run = (over) => ({ id: 1, path: CI, event: "pull_request", head_sha: HEAD, run_number: 1, head_repository: { full_name: "o/r" }, ...over });
  const pick = (runs, event = "pull_request") => newestRuns(runs, { event, sha: HEAD, repo: "o/r" }).map((r) => r.id);
  assert.deepEqual(pick([run({ id: 1, conclusion: "success" }), run({ id: 2, run_number: 2, conclusion: "cancelled" })]), [2]);
  assert.deepEqual(pick([run({ head_repository: { full_name: "fork/r" } }), run({ event: "push" }), run({ head_sha: "b".repeat(40) }), run({ path: "x.yml" })]), []);
  assert.deepEqual(pick([run({ event: "merge_group", head_branch: "someone/else" })], "merge_group"), []);
  const input = commit();
  const listed = input.runs.map((r) => ({ ...r, head_repository: { full_name: "o/r" }, jobs: undefined }));
  const jobs = new Map(input.runs.map((r) => [r.id, r.jobs]));
  const read = (readJobs, scopeOf = async () => ({ scope: input.scope })) => readCommit({ all: async () => listed }, { event: "pull_request", sha: HEAD, repo: "o/r", readJobs, scopeOf }).then(checksVerdict);
  assert.equal((await read(async (_, r) => jobs.get(r.id))).state, "success");
  assert.equal((await read(async (_, r) => { if (r.path === CI) throw new Error("no"); return jobs.get(r.id); })).state, "failure");
  assert.equal((await read(async (_, r) => jobs.get(r.id), async () => { throw new Error("no diff"); })).state, "failure");
  const merge = { ref: "refs/pull/5/merge", sha: "c".repeat(40) };
  assert.equal(testedCommit("pull_request", HEAD, [run({ referenced_workflows: [merge, merge] })]), merge.sha);
  assert.throws(() => testedCommit("pull_request", HEAD, [run({})]), /no single tested merge/);
});

test("#3034: nothing is live: the draft workflow starts by hand only and reports under a name no rule asks for", () => {
  const text = file(".github/workflows/checks-draft.yml");
  assert.deepEqual([.../^on:\n((?: {2}.*\n)+)/m.exec(text)[1].matchAll(/^ {2}(\w+):/gm)].map((m) => m[1]), ["workflow_dispatch"]);
  assert.match(text, /^permissions:\n {2}contents: read\n {2}actions: read\njobs:/m);
  const name = /^ {4}name: (.*)$/m.exec(text)[1];
  assert.ok(!["checks", ...Object.values(resultNames)].includes(name));
  for (const path of FAMILIES) assert.doesNotMatch(file(path), /checks\.mjs/, path);
  // Why the name matters: today two jobs already report "checks", so the final name needs them renamed first.
  for (const path of [CI, ".github/workflows/repo-checks.yml"]) assert.match(file(path), /^ {2}checks:\n(?! {4}name:)/m, path);
});

test("#3034: the comparison names what each side called red", () => {
  const withResults = (input, result = "success") => { for (const run of input.runs) run.jobs.push({ name: resultNames[run.path], status: "completed", conclusion: result, run_id: run.id, head_sha: HEAD }); return input; };
  const green = compare(withResults(commit()));
  assert.deepEqual([green.oldState, green.newState, green.same, green.sameFamilies], ["success", "success", true, true]);
  const input = withResults(commit());
  jobIn(input, CI, "cli").conclusion = "failure";
  assert.deepEqual([compare(input).same, compare(input).newRed], [false, ["ci"]], "only the new side sees it");
  jobIn(input, CI, "ci result").conclusion = "failure";
  assert.deepEqual([compare(input).same, compare(input).sameFamilies], [true, true]);
  assert.equal(oldResults(commit().runs).get(CI), "absent", "a missing old result is not green");
});
