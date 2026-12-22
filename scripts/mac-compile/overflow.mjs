// SPDX-License-Identifier: MIT
// D486/D736, #2430: hand a waiting owner compile to hosted macOS after two minutes of runnable queue age.
import { compileResult } from "./result.mjs";
import { client } from "../merge-gates/github.mjs";
import { COMPILE_CONTEXT, isTrusted } from "../merge-gates/rules.mjs";
import { compileRunHeads, compileRunIdentityProblem, isCompileBatch } from "../pr-review/sol.mjs";

export const OVERFLOW_MS = 2 * 60 * 1000;
export const POLL_MS = 30 * 1000;
// The plan job takes about a minute before `compile` exists; past this the watcher gives up (the run is not stuck on
// the owner pool, or the watcher itself is late).
export const WATCH_MS = 15 * 60 * 1000;
export const OWNER_LABEL = "modelplan-compile";
// How many recent mac-compile runs the once-per-head lookup reads (about two days of runs at the 11-27 rate).
export const RUNS_SCAN = 500;
const QUEUED = new Set(["queued", "waiting", "pending", "requested"]);
const SHA = /^[0-9a-f]{40}$/;
const POLL_CANCEL_MS = 2000;
const CANCEL_POLLS = 30;
const hasRunner = (job) => Boolean(job.runner_id || job.runner_name);
const pendingRequest = ({ run, jobs }) => QUEUED.has(run.status) && jobs.length === 0;
const ownerJob = (jobs) => jobs.find((job) => job.name === "compile");

// The one head a mac-compile run is for (compileRunHeads reads the title). Null for a seed run, a dispatch without sha and a
// batch (#2720), which never uses the owner pool.
export function titleHead(title) {
  const heads = compileRunHeads({ display_title: title });
  return heads.length === 1 ? heads[0] : null;
}

// One poll of the watched run. run: REST workflow run; jobs: its jobs. Returns { action: "wait" | "stop" | "overflow", why }.
export function watchStep({ run, jobs, now = Date.now() }) {
  const r = (action, why) => ({ action, why });
  if (run.status === "completed") return r("stop", `the run finished (${run.conclusion})`);
  if (!titleHead(run.display_title)) return r("stop", "not a single PR head run (seed, batch, or a dispatch without sha)");
  const c = ownerJob(jobs ?? []);
  if (!c) return r("wait", "the compile job is not created yet");
  if (c.status === "completed") return r("stop", `the owner compile job is ${c.conclusion}`); // skipped: hosted pool or nothing to compile
  if (!(c.labels ?? []).includes(OWNER_LABEL)) return r("stop", "the compile job is not on the owner pool");
  if (hasRunner(c) || !QUEUED.has(c.status)) return r("stop", `an owner compile Mac picked it up (${c.status})`);
  // The queue clock starts when the job could first be picked up: after its creation and after the plan job finished.
  const plan = (jobs ?? []).find((j) => j.name === "plan");
  if (plan && plan.status !== "completed") return r("wait", "the plan job is still running");
  const since = Math.max(Date.parse(c.created_at ?? c.started_at ?? ""), plan?.completed_at ? Date.parse(plan.completed_at) : -Infinity);
  if (!Number.isFinite(since)) return r("wait", "the compile job has no queue time yet");
  const waited = now - since;
  if (waited <= OVERFLOW_MS) return r("wait", `queued ${Math.round(waited / 1000)} s on the owner pool`);
  return r("overflow", `queued ${Math.round(waited / 60000)} min on the owner pool with no runner`);
}

// Whether to dispatch the hosted run. pr: REST pull request (current); sha: the watched head; statuses: full status history at
// the head; others: [{ run, jobs }] of the other mac-compile runs titled for this head. Returns { dispatch, why }.
export function overflowPlan({ pr, sha, statuses, others }) {
  const no = (why) => ({ dispatch: false, why });
  if (!pr || pr.state !== "open" || pr.merged === true) return no("the PR is not open");
  if (pr.draft !== false) return no("the PR is a draft or its draft state is unreadable");
  if (pr.base?.ref !== "main") return no(`the PR targets ${pr.base?.ref}`);
  if (!isTrusted(pr.user) || pr.head?.repo?.full_name !== pr.base?.repo?.full_name) return no("not a trusted same-repository PR");
  if (!SHA.test(sha) || pr.head?.sha !== sha) return no("the PR moved on: the newer head has its own run");
  if (statuses.some((s) => s.context === COMPILE_CONTEXT && ["success", "failure", "error"].includes(s.state))) {
    return no("mac-compile already has a result at this head");
  }
  // A batch (#2720) blocks while it is active, a waiting one included: it is no redundant request to cancel. A finished
  // batch is no attempt at this head; its success is a status above, and without one the head needs its single run.
  if (others.some(({ run, jobs }) => isCompileBatch(run) ? run.status !== "completed" :
    (run.status !== "completed" && !pendingRequest({ run, jobs })) || jobs.some((job) =>
      (job.name === "compile-hosted" && job.conclusion !== "skipped") ||
      (job.name === "compile" && (hasRunner(job) || ["success", "failure", "timed_out"].includes(job.conclusion)))))) {
    return no("another Mac compile is active or has attempted this head");
  }
  return { dispatch: true, why: "overflow to the hosted pool" };
}

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

async function prFor(gh, head) {
  if (head.pr) return gh.get(`/pulls/${head.pr}`);
  // A workflow_run run names only the sha: the open PR into main whose head it is.
  const prs = (await gh.get(`/commits/${head.sha}/pulls`)) ?? [];
  const open = prs.filter((p) => p.state === "open" && p.base?.ref === "main" && p.head?.sha === head.sha);
  return open.length === 1 ? gh.get(`/pulls/${open[0].number}`) : null;
}

const workflow = "/actions/workflows/mac-compile.yml";
const runPath = (id) => `/actions/runs/${id}`;

async function readRun(gh, id) {
  const path = runPath(id);
  return { run: await gh.get(path), jobs: await gh.all(`${path}/jobs`, "jobs") };
}

async function eligibility(gh, pr, head, id) {
  const eligibility = { pr, sha: head.sha, statuses: [], others: [] };
  const precheck = overflowPlan(eligibility);
  if (!precheck.dispatch) return precheck;

  const proof = await compileResult(gh, pr.base.repo.full_name, head.sha, pr.number, { ignoreActive: true });
  if (proof) eligibility.statuses.push(proof);
  const result = overflowPlan(eligibility);
  if (!result.dispatch) return result;

  const runs = await gh.all(`${workflow}/runs`, "workflow_runs", RUNS_SCAN);
  for (const run of runs) {
    if (run.id === id || compileRunIdentityProblem(run, pr.base.repo.full_name, head.sha, pr.number)) continue;
    const jobs = await gh.runJobs(run);
    eligibility.others.push({ run, jobs });
    const decision = overflowPlan(eligibility);
    if (!decision.dispatch) return decision;
  }
  return { ...result, pending: eligibility.others.filter(pendingRequest).map(({ run }) => run) };
}

// GitHub has no status-conditional cancel. Recheck the job immediately before requesting cancellation,
// then require a terminal cancellation with no runner assignment before dispatching.
export async function moveToHosted(gh, watched, { now = Date.now, pause = sleep } = {}) {
  const no = (why) => ({ dispatch: false, why });
  const { run, jobs } = watched;
  const original = ownerJob(jobs);
  const head = titleHead(run.display_title);
  if (watchStep({ run, jobs, now: now() }).action !== "overflow") return no("the owner job is no longer eligible");

  const pr = await prFor(gh, head);
  const before = await eligibility(gh, pr, head, run.id);
  if (!before.dispatch) return before;
  if (compileRunIdentityProblem(run, pr.base.repo.full_name, head.sha, pr.number)) {
    return no("the watched run is outside this PR's Mac compile scope");
  }
  // Clear redundant requests while the watched run still owns the head's concurrency group.
  for (const duplicate of before.pending) {
    const current = await readRun(gh, duplicate.id);
    if (current.run.status === "completed") continue;
    if (current.run.run_attempt !== duplicate.run_attempt || !pendingRequest(current)) {
      return no("a duplicate request started during the handoff");
    }
    await gh.post(`${runPath(duplicate.id)}/cancel`, undefined, { retry: false });
    let stopped;
    for (let poll = 0; poll < CANCEL_POLLS; poll++) {
      stopped = await gh.get(runPath(duplicate.id));
      if (stopped.status === "completed" || stopped.run_attempt !== duplicate.run_attempt) break;
      await pause(POLL_CANCEL_MS);
    }
    if (stopped?.status !== "completed" || stopped.conclusion !== "cancelled" || stopped.run_attempt !== duplicate.run_attempt) {
      return no("GitHub did not cancel the pending duplicate");
    }
  }
  const freshPr = await gh.get(`/pulls/${pr.number}`);
  const state = overflowPlan({ pr: freshPr, sha: head.sha, statuses: [], others: [] });
  if (!state.dispatch) return state;

  const fresh = await readRun(gh, run.id);
  const job = ownerJob(fresh.jobs);
  if (fresh.run.run_attempt !== run.run_attempt || fresh.run.display_title !== run.display_title ||
      !job?.id || job.id !== original.id || watchStep({ ...fresh, now: now() }).action !== "overflow") {
    return no("the queued owner job changed or was picked up");
  }
  await gh.post(`${runPath(run.id)}/cancel`, undefined, { retry: false });

  for (let poll = 0; poll < CANCEL_POLLS; poll++) {
    const current = await readRun(gh, run.id);
    const cancelled = ownerJob(current.jobs);
    if (current.run.run_attempt !== run.run_attempt || cancelled?.id !== job.id || hasRunner(cancelled)) {
      return no("the owner job changed or acquired a runner during cancellation");
    }
    if (current.run.status === "completed") {
      if (current.run.conclusion !== "cancelled" || cancelled.status !== "completed" || cancelled.conclusion !== "cancelled" || ![0, null].includes(cancelled.runner_id)) {
        return no("the owner job finished without a queued cancellation");
      }
      const latestPr = await gh.get(`/pulls/${pr.number}`);
      const after = await eligibility(gh, latestPr, head, run.id);
      if (!after.dispatch) return after;
      await gh.post(`${workflow}/dispatches`, { ref: "main", inputs: { pr: String(pr.number), sha: head.sha, pool: "hosted", overflow: "true" } }, { retry: false });
      return after;
    }
    await pause(POLL_CANCEL_MS);
  }
  return no("GitHub did not confirm the owner cancellation");
}

async function main(env) {
  const repo = env.GITHUB_REPOSITORY;
  const runId = env.RUN_ID;
  if (!/^\d+$/.test(runId ?? "")) { console.log(`::error::mac-compile-overflow: bad run id '${runId}'`); process.exit(1); }
  const gh = client({ token: env.GH_TOKEN, repo, ...(env.GITHUB_API_URL ? { api: env.GITHUB_API_URL } : {}) });
  const deadline = Date.now() + WATCH_MS;
  while (Date.now() < deadline) {
    let watched, step;
    try {
      watched = await readRun(gh, runId);
      step = watchStep(watched);
    } catch (e) { step = { action: "wait", why: `read failed: ${e.message}` }; }
    console.log(`mac-compile-overflow: run ${runId}: ${step.action} (${step.why})`);
    if (step.action === "stop") return;
    if (step.action === "overflow") {
      const result = await moveToHosted(gh, watched);
      console.log(`mac-compile-overflow: run ${runId}: ${result.dispatch ? "dispatched hosted" : "kept"} (${result.why})`);
      return;
    }
    await sleep(POLL_MS);
  }
}
if (import.meta.url === `file://${process.argv[1]}`) await main(process.env);
