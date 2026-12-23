// SPDX-License-Identifier: MIT
// A rate-limited merge-gates evaluation is retried after the budget reset (2026-12-05: queue head #1446 stayed pending for an hour).
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RateLimitError, QUEUE_WAKE_NOTICE, PR_HANDOFF_NOTICE, parseWakeNote, wakeNote } from "../merge-gates/budget.mjs";
import { WAKE_SLACK_MS, admitSource, main } from "../merge-gates-wake.mjs";
import { isWorkflowFile, parseWorkflowYaml, workflowProblems } from "../workflow-policy.mjs";

const SHA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const root = new URL("../../", import.meta.url);

test("wake note round trip; malformed notes are ignored", () => {
  const at = "2026-12-05T01:54:22.000Z";
  const text = "merge-gates: rate limit. [" + wakeNote(at, [{ group_sha: SHA }, { pr: "1446" }]) + "]";
  assert.deepEqual(parseWakeNote(text), { after: Date.parse(at), targets: [{ group_sha: SHA }, { pr: "1446" }], hop: 0 });
  assert.equal(parseWakeNote(wakeNote(undefined, [{ pr: "3" }])).after, null);
  assert.equal(parseWakeNote("wake-after=x wake=group_sha:abc,pr:0,pr:1x"), null);
  assert.equal(parseWakeNote("no note"), null);
});

const WR = { id: 9, path: ".github/workflows/merge-gates.yml", head_branch: "main", conclusion: "failure", run_attempt: 2, head_repository: { full_name: "modelplan/modelplan" } };
const fakeGh = (annotations, limits = 0) => { const posts = []; const urls = []; let left = limits; return { posts, urls, async get(p) {
  urls.push(p);
  if (left > 0) { left--; throw new RateLimitError("limit", "2026-12-05T02:00:00.000Z"); }
  if (p.includes("/jobs")) return { jobs: [{ id: 4, name: "gates (pr)", conclusion: "success" }, { id: 6, name: "other", conclusion: "failure" }, { id: 5, name: "gates (event)", conclusion: "failure" }] };
  return p.includes("/check-runs/5/") ? annotations : [{ message: "[wake-after=unknown wake=pr:99 hop=0]" }]; }, async post(p, body) { posts.push([p, body]); return null; } }; };
const env = { GITHUB_REPOSITORY: "modelplan/modelplan", RUN_ID: "9", GH_TOKEN: "x" };
const noteMsg = (targets, hop = 0) => "merge-gates: GitHub API rate limit exceeded. [" + wakeNote("2026-12-05T01:54:22.000Z", targets, hop) + "]";

test("a burst of failed runs shares one pending slot and dispatches at reset without cron", async () => {
  const workflow = readFileSync(new URL(".github/workflows/merge-gates-wake.yml", root), "utf8");
  // Actions retains at most one pending run per group, replacing it on arrival.
  const group = /^    concurrency:\n      group: \$\{\{ (.+) \}\}\n      cancel-in-progress: false$/m.exec(workflow)?.[1];
  assert.ok(group);
  const key = new Function("inputs", "startsWith", "format", `return (${group});`);
  const slot = (title, conclusion = "failure", run_id = "9") => key({ title, conclusion, run_id },
    (value, prefix) => value.startsWith(prefix), (pattern, value) => pattern.replace("{0}", value));
  assert.equal(slot("merge-gates batch"), slot(`merge-gates group ${SHA}`));
  assert.notEqual(slot(`merge-gates PR head ${SHA}`), slot(`merge-gates PR head ${SHA}`, "failure", "10"));
  const recovery = "merge-gates recovery 2026-12-05T01:54:22.000Z with PR batch";
  assert.notEqual(slot("merge-gates batch"), slot(recovery));
  assert.notEqual(slot(recovery, "success"), slot(recovery));
  assert.notEqual(slot(recovery, "success"), slot(recovery, "success", "10"));
  assert.match(workflow, /timeout-minutes: 90$/m);
  let now = Date.parse("2026-12-05T01:37:07Z");
  const resetAt = "2026-12-05T01:54:22.000Z";
  const gh = fakeGh([{ message: noteMsg([{ group_sha: SHA }]) }]);
  const get = gh.get;
  gh.get = (path) => path.includes("/runs?") && gh.posts.length ? { workflow_runs: [{ display_title: `merge-gates recovery ${resetAt}` }] } : get(path);
  const io = { gh, now: () => now, wait: async (delay) => {
    assert.equal(gh.posts.length, 0);
    assert.equal(delay, Date.parse(resetAt) + WAKE_SLACK_MS - now);
    now += delay;
  } };
  assert.deepEqual(await main(env, { ...io, event: WR }), [{ group_sha: SHA }]);
  assert.equal(now, Date.parse(resetAt) + WAKE_SLACK_MS);
  for (let id = 10; id < 30; id++) assert.deepEqual(await main({ ...env, RUN_ID: String(id) }, { ...io, event: { ...WR, id } }), []);
  assert.equal(gh.posts.length, 1);
});

test("#2425: a later queue-only wake does not replace the pending wake that hands on the PR batch", async () => {
  const { group, "cancel-in-progress": cancel } = parseWorkflowYaml(readFileSync(new URL(".github/workflows/merge-gates-wake.yml", root), "utf8")).doc.jobs.wake.concurrency;
  assert.equal(cancel, false);
  const key = new Function("inputs", "startsWith", "format", `return (${group.replace(/^\$\{\{/, "").replace(/\}\}$/, "")});`);
  const slot = (wake) => key({ conclusion: "failure", ...wake }, (value, prefix) => value.startsWith(prefix), (pattern, value) => pattern.replace("{0}", value));
  const at = (hour) => `2026-12-05T0${hour}:54:22.000Z`;
  const wakes = [
    { run_id: "20", title: `merge-gates recovery ${at(1)}`, targets: [{ group_sha: SHA }] },
    { run_id: "21", title: `merge-gates recovery ${at(1)} with PR batch`, targets: [{ group_sha: SHA }, { batch: true }] },
    { run_id: "22", title: `merge-gates recovery ${at(2)}`, targets: [{ group_sha: SHA }] },
  ];
  // GitHub: one run of a concurrency group runs, one waits, and a newer one replaces the waiting one.
  const running = new Map(), pending = new Map();
  for (const wake of wakes) (running.has(slot(wake)) ? pending : running).set(slot(wake), wake);
  const posts = [];
  for (const wake of [...running.values(), ...pending.values()]) {
    const gh = fakeGh([{ message: noteMsg(wake.targets) }]);
    await main({ ...env, RUN_ID: wake.run_id }, { gh, now: () => Date.parse(at(1)) + WAKE_SLACK_MS, wait: async () => {},
      event: { ...WR, id: Number(wake.run_id), event: "workflow_dispatch", display_title: wake.title } });
    posts.push(...gh.posts.map(([, body]) => ({ from: wake.run_id, recover_pr: body.inputs.recover_pr === true })));
  }
  assert.ok(posts.some(({ from, recover_pr }) => from === "21" && recover_pr), "the PR batch recovery is still dispatched");
  assert.equal(posts.length, 3, JSON.stringify(posts));
});

test("main: after reset, dispatches one queue recovery with optional PR work one hop deeper", async () => {
  const gh = fakeGh([{ message: "unrelated" }, { message: noteMsg([{ group_sha: SHA }, { pr: "1446" }, { sha: SHA }, { queue_head: SHA }], 1) }]);
  const done = await main(env, { gh, event: WR, now: () => Date.parse("2026-12-05T01:54:22Z") + WAKE_SLACK_MS });
  assert.deepEqual(gh.posts.map(([, body]) => body), [
    { ref: "main", inputs: { queue_recovery: "start", queue_reset: "2026-12-05T01:54:22.000Z", group_sha: SHA, wake: "2", recover_pr: true } },
  ]);
  assert.match(gh.urls[0], /\/attempts\/2\/jobs/);
  assert.equal(done.length, 4);
});

test("main: combines the failed sweep and PR matrix annotations before dispatching", async () => {
  const resetAt = "2026-12-05T01:54:22.000Z";
  const gh = fakeGh([{ message: noteMsg([{ recovery: SHA }]) }]);
  const get = gh.get;
  gh.get = (path) => {
    if (path.includes("/jobs")) return { jobs: [{ id: 5, name: "gates (sweep)", conclusion: "failure" },
      { id: 4, name: "gates (pr)", conclusion: "failure" }] };
    if (path.includes("/check-runs/4/")) return [{ message: noteMsg([{ batch: true }]) }];
    return get(path);
  };
  assert.deepEqual(await main(env, { gh, event: WR, now: () => Date.parse(resetAt) + WAKE_SLACK_MS }), [{ recovery: SHA }, { batch: true }]);
  assert.deepEqual(gh.posts.map(([, body]) => body), [
    { ref: "main", inputs: { queue_recovery: SHA, queue_reset: resetAt, wake: "1", recover_pr: true } },
  ]);
});

test("main: a PR batch waits for group-only recovery and survives its failure or timeout", async () => {
  const resetAt = "2026-12-05T01:54:22.000Z";
  for (const conclusion of ["success", "failure", null]) {
    const gh = fakeGh([{ message: noteMsg([{ batch: true }]) }]);
    const get = gh.get;
    let polls = 0;
    gh.get = (path) => {
      if (path.includes("/runs?")) return { workflow_runs: [{ id: 22, display_title: `merge-gates recovery ${resetAt}`, conclusion: null }] };
      if (path === "/actions/runs/22") {
        polls++;
        assert.equal(gh.posts.length, 0);
        return { conclusion };
      }
      return get(path);
    };
    await main(env, { gh, event: WR, now: () => Date.parse(resetAt) + WAKE_SLACK_MS, wait: async () => {} });
    assert.equal(polls, conclusion ? 1 : 30);
    assert.deepEqual(gh.posts.map(([, body]) => body), [{ ref: "main", inputs: conclusion === "success"
      ? { wake: "1" } : { queue_recovery: "start", queue_reset: resetAt, wake: "1", recover_pr: true } }]);
  }
});

test("main: an active recovery that already carries the PR batch covers a duplicate wake", async () => {
  const resetAt = "2026-12-05T01:54:22.000Z";
  const gh = fakeGh([{ message: noteMsg([{ batch: true }]) }]);
  const get = gh.get;
  gh.get = (path) => path.includes("/runs?")
    ? { workflow_runs: [{ id: 22, display_title: `merge-gates recovery ${resetAt} with PR batch`, conclusion: null }] } : get(path);
  await main(env, { gh, event: WR, now: () => Date.parse(resetAt) + WAKE_SLACK_MS, wait: async () => assert.fail("the active wake already covers the PR batch") });
  assert.deepEqual(gh.posts, []);
});

test("main: a recovery continuation dispatches the checkpoint from a matrix job annotation", async () => {
  const recovery = `${SHA}.${"b".repeat(40)}`;
  const resetAt = "2026-12-05T01:54:22.000Z";
  const gh = fakeGh([{ message: `${QUEUE_WAKE_NOTICE} [${wakeNote(resetAt, [{ recovery }, { batch: true }], 1)}]` }]);
  const get = gh.get;
  gh.get = (path) => path.includes("/jobs") ? { jobs: [{ id: 5, name: "gates (sweep)", conclusion: "failure" }] } : get(path);
  await main(env, { gh, event: WR, now: () => Date.parse(resetAt) + WAKE_SLACK_MS });
  assert.deepEqual(gh.posts.map(([, body]) => body), [{ ref: "main", inputs: { queue_recovery: recovery, queue_reset: resetAt, recover_pr: true, wake: "2" } }]);
  assert.ok(!gh.urls.some((url) => url.includes("/runs?")));
});

test("main: a successful recovery sweep dispatches a PR-only wake at the same hop", async () => {
  const event = { ...WR, event: "workflow_dispatch", conclusion: "success",
    display_title: "merge-gates recovery 2026-12-05T01:54:22.000Z with PR batch" };
  const handoff = { message: `${PR_HANDOFF_NOTICE} [${wakeNote(undefined, [{ batch: true }], 3)}]` };
  for (const [name, conclusion, annotations, expected] of [
    ["gates (sweep)", "success", [handoff], [{ batch: true }]],
    ["gates (sweep)", "success", [], []],
    ["gates (sweep)", "failure", [handoff], []],
    ["gates (pr)", "success", [handoff], []],
  ]) {
    const gh = fakeGh(annotations);
    const get = gh.get;
    gh.get = (path) => path.includes("/jobs") ? { jobs: [{ id: 5, name, conclusion }] } : get(path);
    assert.deepEqual(await main(env, { gh, event }), expected);
    assert.deepEqual(gh.posts, expected.length
      ? [["/actions/workflows/merge-gates.yml/dispatches", { ref: "main", inputs: { wake: "3" } }]] : []);
  }
  assert.equal(admitSource({ ...event, event: "schedule" }, env.GITHUB_REPOSITORY), false);
  assert.equal(admitSource({ ...event, display_title: event.display_title.replace(" with PR batch", "") }, env.GITHUB_REPOSITORY), false);
});

test("main: a rate-limited jobs read exits after the first request", async () => {
  const gh = fakeGh([{ message: noteMsg([{ group_sha: SHA }]) }], 1);
  assert.deepEqual(await main(env, { gh, event: WR }), []);
  assert.equal(gh.urls.length, 1);
  assert.deepEqual(gh.posts, []);
});

test("main: a failure that is not a rate limit dispatches nothing; the hop limit stops a persistent limit", async () => {
  let gh = fakeGh([{ message: "Process completed with exit code 1." }]);
  assert.deepEqual(await main(env, { gh, event: WR }), []);
  assert.deepEqual(gh.posts, []);
  gh = fakeGh([{ message: noteMsg([{ pr: "3" }], 3) }]);
  assert.deepEqual(await main(env, { gh, event: WR }), []);
  assert.deepEqual(gh.posts, []);
});

test("admitSource: only the canonical main gate's failed attempt (macrevc-1509-3)", () => {
  const ok = (o) => admitSource({ ...WR, ...o }, "modelplan/modelplan");
  assert.equal(ok({}), true);
  assert.equal(ok({ head_branch: "feature" }), false, "off-main source");
  assert.equal(ok({ path: ".github/workflows/ci.yml" }), false, "different workflow");
  assert.equal(ok({ path: ".github/workflows/merge-gates.yml@refs/heads/feature" }), true, "the path suffix is the ref of the definition, branch is checked separately");
  assert.equal(ok({ conclusion: "success" }), false);
  assert.equal(ok({ head_repository: { full_name: "fork/modelplan" } }), false);
  assert.equal(ok({ run_attempt: undefined }), false);
});

test("main: a source that is not admitted, or whose event is another run, reads and dispatches nothing", async () => {
  for (const event of [{ ...WR, head_branch: "feature" }, { ...WR, id: 10 }, null]) {
    const gh = fakeGh([{ message: noteMsg([{ pr: "3" }]) }]);
    assert.deepEqual(await main({ ...env, SOURCE_RUN: "/nonexistent" }, { gh, event }), []);
    assert.deepEqual([gh.urls, gh.posts], [[], []]);
  }
});

test("evaluate.mjs: a rate-limited merge group names its own SHA and reset", async () => {
  const reset = Math.floor(Date.now() / 1000) + 3000;
  const server = createServer((req, res) => {
    res.writeHead(403, { "content-type": "application/json", "x-ratelimit-remaining": "0", "x-ratelimit-limit": "5000", "x-ratelimit-reset": String(reset) });
    res.end(JSON.stringify({ message: "API rate limit exceeded" }));
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const dir = mkdtempSync(join(tmpdir(), "wake-"));
  try {
    const ev = join(dir, "event.json");
    writeFileSync(ev, JSON.stringify({ workflow_run: { event: "merge_group", head_branch: "gh-readonly-queue/main/pr-1-x",
      head_repository: { full_name: env.GITHUB_REPOSITORY }, head_sha: SHA, id: 1 } }));
    const r = await new Promise((ok) => {
      const p = spawn(process.execPath, [new URL("../merge-gates/evaluate.mjs", import.meta.url).pathname], { env: { PATH: process.env.PATH, GITHUB_EVENT_NAME: "workflow_run", GITHUB_EVENT_PATH: ev, GITHUB_REPOSITORY: "modelplan/modelplan", GITHUB_TOKEN: "x", RELEASE_FREEZE: "", GITHUB_API_URL: "http://127.0.0.1:" + server.address().port }, timeout: 60_000 });
      let out = ""; p.stdout.on("data", (d) => { out += d; }); p.stderr.on("data", (d) => { out += d; });
      p.on("close", (status) => ok({ status, out }));
    });
    const out = r.out;
    assert.notEqual(r.status, 0);
    const note = parseWakeNote(out);
    assert.ok(note, out);
    assert.deepEqual(note.targets, [{ group_sha: SHA }]);
    assert.equal(note.after, reset * 1000);
  } finally { server.close(); rmSync(dir, { recursive: true, force: true }); }
});

test("#2638, #2737: replaced ordinary runs cannot start a wake retry", async () => {
  const gate = parseWorkflowYaml(readFileSync(new URL(".github/workflows/merge-gates.yml", root), "utf8")).doc;
  const format = (pattern, ...values) => pattern.replace(/\{(\d+)\}/g, (_, id) => values[id]);
  const startsWith = (value, prefix) => String(value ?? "").startsWith(prefix);
  const name = new Function("github", "inputs", "format", "startsWith", `return (${gate["run-name"].replace(/^\$\{\{/, "").replace(/\}\}$/, "")});`);
  const branch = "gh-readonly-queue/main/pr-7-fixture", probe = ".github/workflows/merge-gates-probe.yml";
  // The next publisher run finds these in the run list and serves them; a rerun would only wait in line again.
  for (const [event, workflow_run, title] of [
    ["issue_comment", {}, "merge-gates PR #7"],
    ["workflow_run", { event: "merge_group", head_sha: SHA, head_branch: branch }, `merge-gates group ${SHA} ${branch}`],
    ["workflow_run", { event: "pull_request", path: ".github/workflows/ci.yml", head_sha: SHA }, `merge-gates PR head ${SHA}`],
    ["workflow_run", { event: "pull_request_review", path: probe, head_sha: SHA }, `merge-gates PR head ${SHA}`],
    ["workflow_run", { event: "pull_request", path: probe, head_sha: SHA }, `merge-gates PR head ${SHA} lifecycle`],
    ["workflow_run", { event: "workflow_dispatch", path: ".github/workflows/desktop.yml", head_sha: SHA, display_title: `desktop PR GUI #7 @ ${SHA}` }, `merge-gates desktop ${SHA} desktop PR GUI #7 @ ${SHA}`],
  ]) {
    const issue = event === "issue_comment" ? { pull_request: {}, number: 7 } : {};
    const display_title = name({ event_name: event, event: { issue, workflow_run } }, {}, format, startsWith);
    assert.equal(display_title, title);
    const wr = { ...WR, event, display_title, conclusion: "cancelled", run_attempt: 1 };
    for (const result of ["cancelled", "skipped"]) assert.equal(recovers(result), false, display_title);
    assert.equal(admitSource(wr, env.GITHUB_REPOSITORY), false, display_title);
    const gh = fakeGh([]);
    assert.deepEqual(await main(env, { event: wr, gh, wait: async () => assert.fail("replaced wake must not retry") }), []);
    assert.deepEqual([gh.urls, gh.posts], [[], []]);
  }
});

test("cancelled and timed-out groups do not trigger wake API calls", async () => {
  for (const conclusion of ["cancelled", "timed_out"]) {
    const event = { ...WR, conclusion, display_title: `merge-gates group ${SHA} (wake 1)` };
    const gh = fakeGh([{ message: noteMsg([{ group_sha: SHA }]) }]);
    assert.deepEqual(await main(env, { gh, event }), []);
    assert.deepEqual([gh.urls, gh.posts], [[], []]);
  }
});

// The condition under which a merge-gates run starts its wake.
function recovers(result, inputs = {}, github = {}, cancelled = false) {
  const { recover } = parseWorkflowYaml(readFileSync(new URL(".github/workflows/merge-gates.yml", root), "utf8")).doc.jobs;
  return Boolean(new Function("needs", "inputs", "github", "cancelled", `return (${recover.if.trim().replace(/^\$\{\{/, "").replace(/\}\}$/, "")});`)(
    { gates: { result } }, { queue_recovery: "", recover_pr: false, ...inputs }, { repository: env.GITHUB_REPOSITORY, ref: "refs/heads/main", ...github }, () => cancelled));
}

test("#2425: only a gate run that needs a retry starts a wake run, and the wake never holds the caller's slot", () => {
  const doc = (file) => parseWorkflowYaml(readFileSync(new URL(`.github/workflows/${file}`, root), "utf8")).doc;
  const gates = doc("merge-gates.yml"), wake = doc("merge-gates-wake.yml");
  assert.deepEqual(Object.keys(wake.on), ["workflow_call", "workflow_dispatch"], "a workflow_run trigger creates a run for every gate run");
  assert.equal(recovers("failure"), true);
  assert.equal(recovers("success"), false);
  assert.equal(recovers("success", { queue_recovery: "start", recover_pr: true }), true, "the PR batch is handed on");
  assert.equal(recovers("success", { queue_recovery: "start" }), false);
  assert.equal(recovers("failure", {}, { ref: "refs/heads/feature" }), false);
  assert.equal(recovers("failure", {}, { repository: "fork/modelplan" }), false);
  assert.equal(recovers("failure", {}, {}, true), false);
  const { recover } = gates.jobs;
  assert.deepEqual([recover.needs, recover.uses, recover.with], ["gates", "./.github/workflows/merge-gates-wake.yml", { run_id: "${{ github.run_id }}" }]);
  // GitHub refuses the whole run when a called workflow asks for more than its caller grants. The evaluator's job gains nothing.
  assert.deepEqual(recover.permissions, wake.permissions);
  assert.equal(gates.jobs.gates.permissions, undefined);
  assert.equal(gates.permissions.actions, "read");
  // The call runs only the short hand-over; the job that waits for the reset runs in the dispatched run.
  const runs = (job, inputs, event_name) => Boolean(new Function("inputs", "github", `return (${wake.jobs[job].if.replace(/^\$\{\{/, "").replace(/\}\}$/, "")});`)(
    inputs, { event_name, repository: env.GITHUB_REPOSITORY, ref: "refs/heads/main" }));
  const called = [{ run_id: "9" }, "workflow_run"], dispatched = [{ run_id: "9", title: "merge-gates batch", conclusion: "failure" }, "workflow_dispatch"];
  assert.deepEqual(["hand-over", "wake"].map((job) => runs(job, ...called)), [true, false]);
  assert.deepEqual(["hand-over", "wake"].map((job) => runs(job, ...dispatched)), [false, true]);
  assert.ok(wake.jobs["hand-over"]["timeout-minutes"] <= 5);
});

test("#2425: the hand-over names the source run, and the wake waits until that run has ended", () => {
  if (spawnSync("jq", ["--version"]).status !== 0) return;
  const { jobs } = parseWorkflowYaml(readFileSync(new URL(".github/workflows/merge-gates-wake.yml", root), "utf8")).doc;
  const dir = mkdtempSync(join(tmpdir(), "gate-hand-over-"));
  try {
    const log = join(dir, "gh.log"), output = join(dir, "output"), source = join(dir, "source.json"), count = join(dir, "count");
    writeFileSync(join(dir, "gh"), `#!/bin/bash
case "$*" in
  *dispatches*) printf '%s\\n' "$@" >> "$LOG" ;;
  */jobs*) echo "$JOBS" ;;
  *display_title*) echo "$TITLE" ;;
  *) echo x >> "$COUNT"; [ "$(wc -l < "$COUNT")" -ge 3 ] && echo "$RUN" || echo '{"status":"in_progress"}' ;;
esac
`, { mode: 0o755 });
    const bash = (step, extra) => spawnSync("bash", ["-e", "-c", step.run], { encoding: "utf8", env: { ...process.env, PATH: `${dir}:${process.env.PATH}`,
      GH_REPO: env.GITHUB_REPOSITORY, RUN_ID: "123", LOG: log, COUNT: count, GITHUB_OUTPUT: output, SOURCE_RUN: source, POLL_SECONDS: "0", ...extra } });
    const handOver = jobs["hand-over"].steps[0];
    const title = `merge-gates desktop ${SHA} a "quoted" $(title)`;
    for (const conclusion of ["failure", "success"]) {
      writeFileSync(log, "");
      const result = bash(handOver, { TITLE: title, JOBS: JSON.stringify({ jobs: [{ name: "gates (event)", conclusion }, { name: "recover / hand-over", conclusion: null }] }) });
      assert.equal(result.status, 0, result.stderr);
      const sent = readFileSync(log, "utf8").split("\n");
      for (const input of ["inputs[run_id]=123", `inputs[title]=${title}`, `inputs[conclusion]=${conclusion}`]) assert.ok(sent.includes(input), input);
    }
    writeFileSync(log, "");
    assert.notEqual(bash(handOver, { TITLE: "", JOBS: '{"jobs":[]}' }).status, 0, "no title, no endless hand-over");
    assert.equal(readFileSync(log, "utf8"), "");
    const ended = { ...WR, id: 123, status: "completed" };
    const read = bash(jobs.wake.steps.find((step) => step.id === "source"), { RUN: JSON.stringify(ended) });
    assert.equal(read.status, 0, read.stderr);
    assert.equal(readFileSync(count, "utf8").split("\n").length - 1, 3, "it asks again while the run is not finished");
    assert.deepEqual(JSON.parse(readFileSync(source, "utf8")), ended);
    assert.equal(readFileSync(output, "utf8"), `conclusion=failure\nattempt=2\npath=${WR.path}\n`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("#2425: main reads the source run that the workflow stored", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gate-source-"));
  try {
    const SOURCE_RUN = join(dir, "run.json");
    writeFileSync(SOURCE_RUN, JSON.stringify(WR));
    const gh = fakeGh([{ message: noteMsg([{ group_sha: SHA }]) }]);
    assert.deepEqual(await main({ ...env, SOURCE_RUN }, { gh, now: () => Date.parse("2026-12-05T02:00:00Z") }), [{ group_sha: SHA }]);
    assert.equal(gh.posts.length, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

async function replay(name, event, handler, repoDir) {
  const server = createServer(handler);
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const dir = mkdtempSync(join(tmpdir(), "wake-"));
  try {
    const ev = join(dir, "event.json");
    writeFileSync(ev, JSON.stringify(event));
    return await new Promise((ok) => {
      const p = spawn(process.execPath, [new URL("../merge-gates/evaluate.mjs", import.meta.url).pathname, ...(repoDir ? ["--repo-dir", repoDir] : [])], { env: { PATH: process.env.PATH, GITHUB_EVENT_NAME: name, GITHUB_EVENT_PATH: ev, GITHUB_REPOSITORY: "modelplan/modelplan", GITHUB_TOKEN: "x", RELEASE_FREEZE: "", GITHUB_API_URL: "http://127.0.0.1:" + server.address().port }, timeout: 60_000 });
      let out = ""; p.stdout.on("data", (d) => { out += d; }); p.stderr.on("data", (d) => { out += d; });
      p.on("close", (status) => ok({ status, out }));
    });
  } finally { server.close(); rmSync(dir, { recursive: true, force: true }); }
}
test("1946: a rate-limited manual repo-check completion still refreshes the group for its exact head", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gate-group-"));
  const git = (...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  try {
    git("init", "-b", "main");
    git("config", "user.name", "CI fixture");
    git("config", "user.email", "fixture@example.test");
    git("commit", "--allow-empty", "-m", "main");
    git("checkout", "-b", "feature");
    git("commit", "--allow-empty", "-m", "head waiting on manual checks");
    const head = git("rev-parse", "HEAD");
    git("checkout", "-b", "group", "main");
    git("merge", "--no-ff", "--no-edit", "feature");
    const group = git("rev-parse", "HEAD");
    git("remote", "add", "origin", dir);
    git("update-ref", "refs/remotes/origin/main", "main");

    const gates = readFileSync(new URL(".github/workflows/merge-gates.yml", root), "utf8");
    assert.match(gates, /github\.event\.workflow_run\.head_sha && format\('merge-gates PR head \{0\}/);
    const gh = fakeGh([{ message: noteMsg([{ queue_head: head }]) }]);
    assert.deepEqual(await main(env, { gh, event: WR, now: () => Date.parse("2026-12-05T02:00:00Z") }), [{ queue_head: head }]);
    const [[, dispatch]] = gh.posts;
    assert.deepEqual(dispatch, { ref: "main", inputs: { queue_recovery: "start", queue_reset: "2026-12-05T01:54:22.000Z", wake: "1", recover_pr: true } }, "the PR of the head need not be queued");

    const requests = [];
    const wake = await replay("workflow_dispatch", dispatch, (req, res) => {
      const path = new URL(req.url, "http://localhost").pathname.replace("/repos/modelplan/modelplan", "");
      requests.push(path);
      res.setHeader("content-type", "application/json");
      const body = path === "/rate_limit" ? { resources: { core: { remaining: 5000 } } }
        : path.startsWith("/git/matching-refs/") ? [{ object: { sha: group } }]
        : path === `/commits/${group}` ? { commit: { verification: { verified: true } } }
        : path === `/commits/${head}/pulls` ? [] : path === `/commits/${group}/status` ? { statuses: [] } : path === "/actions/workflows/merge-gates.yml/runs" ? { workflow_runs: [] } : null;
      res.end(JSON.stringify(body));
    }, dir);
    assert.equal(wake.status, 0, wake.out);
    assert.ok(requests.includes(`/commits/${group}`), wake.out);
    assert.ok(requests.includes(`/commits/${head}/pulls`), wake.out);
    assert.ok(requests.includes(`/statuses/${group}`), wake.out);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("1946: a non-rate-limit group failure does not dispatch a retry", async () => {
  const event = { ...WR, display_title: `merge-gates group ${SHA} (wake 2)` };
  const gh = fakeGh([{ message: "Process completed with exit code 1." }]);
  assert.deepEqual(await main(env, { gh, event }), []);
  assert.deepEqual(gh.posts, []);
});

test("macrev2-1941-3: policy files stay bound to the first head during an ABA move", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "gate-files-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git("init", "-b", "main");
  git("config", "user.name", "CI fixture");
  git("config", "user.email", "fixture@example.test");
  git("commit", "--allow-empty", "-m", "main");
  const base = git("rev-parse", "HEAD");
  git("branch", "feature");
  git("switch", "feature");
  git("commit", "--allow-empty", "-m", "head");
  const original = git("rev-parse", "HEAD");
  git("remote", "add", "origin", dir);
  const interim = "c".repeat(40);
  const tracked = [];
  let current = original;
  const result = await replay("workflow_dispatch", { inputs: {} }, (req, res) => {
    const path = new URL(req.url, "http://localhost").pathname.replace("/repos/modelplan/modelplan", "");
    tracked.push(path);
    res.setHeader("content-type", "application/json");
    const head = (sha) => ({ sha, repo: { full_name: "modelplan/modelplan" } });
    const pr = { number: 7, state: "open", draft: false, user: { id: 11829005, login: "guanbear" },
      head: { ...head(current), ref: "feature" }, base: { ...head(base), ref: "main" }, body: "" };
    let body;
    if (path === "/rate_limit") body = { resources: { core: { remaining: 5000 } } };
    else if (path === "/pulls") body = [pr];
    else if (path === "/pulls/7") body = pr;
    else if (path === `/commits/${original}/status`) body = { statuses: [] };
    else if (path === `/compare/${base}...${original}` || path === "/pulls/7/files") {
      current = interim;
      const filesAt = (head) => [{ filename: head === interim ? ".github/workflows/ci.yml" : "README.md" }];
      body = path === "/pulls/7/files" ? filesAt(current) : { files: filesAt(original) };
      current = original;
    } else if (path === "/actions/runs") body = { workflow_runs: [] };
    else if (path.startsWith("/contents/")) { res.statusCode = 404; body = {}; }
    else body = [];
    res.end(JSON.stringify(body));
  }, dir);
  assert.equal(result.status, 0, `${result.out}\n${tracked.join("\n")}`);
  assert.ok(tracked.includes(`/compare/${base}...${original}`), result.out);
  assert.ok(!tracked.includes("/pulls/7/files"));
  assert.ok(tracked.includes(`/statuses/${original}`), result.out);
  assert.doesNotMatch(result.out, /workflow change: hosted legs gate/);
});

const reset = () => Math.floor(Date.now() / 1000) + 3000;

test("evaluate.mjs: an empty PR list still wakes the full batch", async () => {
  const at = reset();
  const r = await replay("workflow_run", { workflow_run: { event: "pull_request", conclusion: "success", head_sha: SHA, id: 1, pull_requests: [] } }, (req, res) => {
    res.writeHead(403, { "content-type": "application/json", "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(at) });
    res.end(JSON.stringify({ message: "API rate limit exceeded" }));
  });
  assert.deepEqual(parseWakeNote(r.out)?.targets, [{ batch: true }], r.out);
});

test("workflow: main-only gate failures and successful recovery handoffs use a hosted runner with minimal permissions", () => {
  const p = ".github/workflows/merge-gates-wake.yml";
  const text = readFileSync(new URL(p, root), "utf8");
  assert.ok(isWorkflowFile(p));
  assert.deepEqual(workflowProblems(text, p), []);
  // Which source run counts is decided by admitSource, and which one starts a wake by the recover job (both tested above).
  assert.match(text, /github\.ref == 'refs\/heads\/main'/);
  assert.match(text, /runs-on: ubuntu-24\.04/);
  assert.match(text, /ref: main/);
  assert.match(text, /persist-credentials: false/);
  assert.doesNotMatch(text, /secrets\./);
  assert.doesNotMatch(text, /pull_request/);
});

test("evaluate.mjs: rate-limited manual CI completion retries its targeted group refresh and PR batch", async () => {
  const event = { action: "completed", workflow_run: {
    event: "workflow_dispatch", path: ".github/workflows/repo-checks.yml", head_branch: "feature/x",
    head_repository: { full_name: "modelplan/modelplan" }, head_sha: SHA, status: "completed", conclusion: "success",
  } };
  const limit = (req, res) => {
    res.writeHead(403, { "content-type": "application/json", "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(reset()) });
    res.end(JSON.stringify({ message: "API rate limit exceeded" }));
  };
  const result = await replay("workflow_run", event, limit);
  assert.deepEqual(parseWakeNote(result.out)?.targets, [{ batch: true }, { queue_head: SHA }], result.out);

  const seen = [];
  const wake = await replay("workflow_dispatch", { inputs: { queue_head: SHA, wake: "1" } }, (req, res) => {
    seen.push(new URL(req.url, "http://localhost").pathname);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(req.url === "/rate_limit" ? { resources: { core: { remaining: 5000 } } } : []));
  });
  assert.equal(wake.status, 0, wake.out);
  // Its own refresh, then the head of the queue (#2652), which is empty.
  const refs = "/repos/modelplan/modelplan/git/matching-refs/heads/gh-readonly-queue/main/";
  assert.deepEqual(seen, ["/rate_limit", refs, refs]);
});

// 2026-12-16 (#1903): " #" starts a YAML comment in an unquoted one-line value, so GitHub read a cut expression and refused the whole file.
test("no workflow value is cut inside an expression by a YAML comment", async () => {
  const { readdirSync } = await import("node:fs");
  const dir = new URL(".github/workflows/", root);
  const cut = (line) => {
    const value = /^\s*(?:- )?[\w-]+:\s+([^'"|>\s].*)$/.exec(line)?.[1].split(/\s#/)[0] ?? "";
    return value.split("${{").length !== value.split("}}").length;
  };
  assert.ok(cut("  group: g-${{ startsWith(x, 'GUI #') }}"));
  assert.ok(!cut("  group: g-${{ x }} # note"));
  const bad = [];
  for (const f of readdirSync(dir).filter((n) => /\.ya?ml$/.test(n)))
    readFileSync(new URL(f, dir), "utf8").split("\n").forEach((line, i) => { if (cut(line)) bad.push(`${f}:${i + 1}`); });
  assert.deepEqual(bad, []);
});

test("#2564: only a failed App mint retries the original run, with a bounded attempt count", () => {
  const text = readFileSync(new URL(".github/workflows/merge-gates-wake.yml", root), "utf8");
  const step = parseWorkflowYaml(text).doc.jobs.wake.steps.find((s) => s.id === "app_retry");
  assert.match(step.if, /source\.outputs\.attempt < 3/);
  assert.match(step.if, /source\.outputs\.conclusion == 'failure'/);
  assert.match(step.if, /merge-gates\.yml/);
  if (spawnSync("jq", ["--version"]).status !== 0) return;
  const dir = mkdtempSync(join(tmpdir(), "gate-app-retry-"));
  try {
    const log = join(dir, "gh.log"), output = join(dir, "output");
    writeFileSync(join(dir, "gh"), '#!/bin/bash\nif [ "$1" = api ]; then echo "$JOBS"; else echo "$*" >> "$LOG"; fi\n', { mode: 0o755 });
    for (const [job, retry] of [
      [{ conclusion: "failure", steps: [{ name: "Report token source (unavailable)", conclusion: "success" }] }, true],
      [{ conclusion: "failure", steps: [{ name: "Report token source (App)", conclusion: "success" }] }, false],
      [{ conclusion: "success", steps: [{ name: "Report token source (unavailable)", conclusion: "success" }] }, false],
    ]) {
      writeFileSync(log, "");
      writeFileSync(output, "");
      execFileSync("bash", ["-e", "-c", step.run], { env: { ...process.env, PATH: dir + ":" + process.env.PATH,
        JOBS: JSON.stringify({ jobs: [job] }), LOG: log, GITHUB_OUTPUT: output, GH_REPO: "modelplan/modelplan", RUN_ID: "123", ATTEMPT: "1" } });
      assert.equal(readFileSync(log, "utf8"), retry ? "run rerun 123 --failed\n" : "");
      assert.equal(readFileSync(output, "utf8"), retry ? "retried=true\n" : "");
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
