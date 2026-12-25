// SPDX-License-Identifier: MIT
// D648 (2026-12-08): a train leg that GitHub never started is requeued on the same train run, not left to fail it.
// On 2026-12-08 every cancelled leg of every started main train was a GitHub-hosted macOS job that never got a machine:
// GitHub's job record has no runner and no step, and its check run carries the annotation "The job was not acquired by
// Runner of type hosted even after multiple attempts" (hosted macOS arm64 capacity). No newer train cancelled a running
// one: train.yml's former single-pending concurrency group only replaced a PENDING run, which has no jobs
// (train.mjs judges it void). #2199 retains pending trains up to GitHub's maximum queue size. Such a train fails although nothing in it ran and failed, so no train-green commit appears
// while GitHub's macOS capacity is short.
//
// The original D648 planner asked GitHub to rerun the failed jobs of the newest main train run only when:
//   - it is the newest train run on main and no train run is queued, waiting or running (a newer commit's train would be
//     better evidence, and a rerun would consume another slot in the serialized queue);
//   - it completed without success, below MAX_ATTEMPTS;
//   - every job of its current attempt that did not succeed (or skip) is a never-acquired job: cancelled, no runner,
//     no step, and its check run carries GitHub's not-acquired annotation. A product failure, a timeout, a job that ran,
//     or a cancel by a person is never requeued (rerun-failed-jobs would rerun them too).
// rerun-failed-jobs then reruns exactly those jobs (they used no runner minutes) at the same commit; GitHub carries the
// passed jobs into the new attempt, train-ok wakes again when it completes and judges that attempt as usual.
// The run is re-read just before the request: still the newest, same attempt, nothing waiting or running.
// Switch: vars.TRAIN_REQUEUE == 'off' skips the job (rollback); unset = on.
//   node scripts/train/requeue.mjs [--dry-run]   GITHUB_TOKEN (actions: write, checks: read), GITHUB_REPOSITORY
import { appendFileSync } from "node:fs";
import { onlyPublisherJobFailed, retryTrainAcquisition, withoutPublisherJob } from "../merge-gates/hosted-retry.mjs";
import { client } from "../merge-gates/github.mjs";
import { recentTrain } from "./cadence.mjs";
import { judgeTrain, POLICY, matchesRequestedSha, trainRepayable } from "./train.mjs";
import { FALLBACK_LEGS, fallbackName, NOT_ACQUIRED, unstarted } from "./fallback.mjs";

import { MAX_ATTEMPTS } from "./shared-mac.mjs";
export { MAX_ATTEMPTS };
export const NOTHING_TO_ADD = "a rerun can add nothing: only a train dispatched with owner_perf measures what the candidate still owes";
export const WORKFLOW_API = "/actions/workflows/" + POLICY.workflow.split("/").pop();
const OK = new Set(["success", "skipped", "neutral"]);
const file = (p) => String(p ?? "").split("@")[0];

// Main train runs (push or dispatch on main), newest first.
export function trainRuns(runs, policy = POLICY) {
  return (runs ?? []).filter((r) => file(r.path) === policy.workflow && r.head_branch === "main" && ["push", "workflow_dispatch"].includes(r.event)).sort((a, b) => b.id - a.id);
}

// runs: the train runs on main; jobs: the newest run's current-attempt jobs; notes: job id -> its check-run annotation
// messages (read only for the unstarted jobs). -> {run, attempt, jobs: [names]} to requeue, or {run: null, why}.
export function requeuePlan({ runs, jobs, notes = new Map(), policy = POLICY }) {
  const train = trainRuns(runs, policy);
  const newest = train[0];
  if (!newest) return { run: null, why: "no main train run" };
  const busy = train.filter((r) => r.status !== "completed");
  if (busy.length) return { run: null, why: "train " + busy.map((r) => r.id).join(", ") + " is " + busy.map((r) => r.status).join(", ") };
  if (newest.conclusion === "success") return { run: null, why: "the newest train run " + newest.id + " passed" };
  if (!(newest.run_attempt < MAX_ATTEMPTS)) return { run: null, why: "run " + newest.id + " is at attempt " + newest.run_attempt + " of " + MAX_ATTEMPTS };
  const mine = withoutPublisherJob(jobs).filter((j) => j.run_attempt === undefined || j.run_attempt === newest.run_attempt);
  const fallbackJobs = Object.values(FALLBACK_LEGS).map(fallbackName);
  if (mine.some((j) => fallbackJobs.includes(j.name) && j.conclusion !== "skipped"))
    return { run: null, why: "this attempt already used an owner fallback" };
  const bad = mine.filter((j) => !(j.status === "completed" && OK.has(j.conclusion)));
  if (!bad.length) return { run: null, why: "run " + newest.id + " has no failed job (coalesced, or nothing to requeue)" };
  const other = bad.filter((j) => !unstarted(j) || !(notes.get(j.id) ?? []).includes(NOT_ACQUIRED));
  if (other.length) return { run: null, why: "not only never-acquired jobs: " + other.slice(0, 3).map((j) => j.name + " " + (j.conclusion ?? j.status)).join(", ") };
  return { run: newest.id, attempt: newest.run_attempt, sha: newest.head_sha, jobs: bad.map((j) => j.name) };
}

// An explicitly reserved release candidate may be older than the newest train. The normal
// automatic retry rules remain separate. Claim the next pending slot behind an active
// train, but never replace an existing waiting run.
export function reservationPlan({ runs, sha, verdict, policy = POLICY }) {
  const train = trainRuns(runs, policy);
  if (!/^[0-9a-f]{40}$/.test(sha ?? "")) return { run: null, why: "a full candidate SHA is required" };
  const candidate = train.find((r) => matchesRequestedSha(r) && r.head_sha === sha);
  if (!candidate) return { run: null, dispatch: true, sha };
  if (candidate.status !== "completed") return { run: null, why: "candidate train is already active" };
  // #3053: a release candidate owes the owner evidence that a hosted Mac cannot give, so a pass that owes any may run again.
  if (verdict?.state === "pass" && !verdict.deferred?.length) return { run: null, why: "candidate already has full proof" };
  // #3250: the budgets stay owed until the owner dispatches a train with owner_perf; no rerun here sets it.
  if (verdict?.state === "pass" && !trainRepayable(verdict.deferred, policy).length) return { run: null, why: NOTHING_TO_ADD };
  return { run: candidate.id, attempt: candidate.run_attempt, sha };
}

export async function reserveCandidate({ gh, sha, dryRun = false, say = () => {}, now = Date.now() }) {
  if (!/^[0-9a-f]{40}$/.test(sha ?? "")) throw new Error("a full candidate SHA is required");
  const read = async () => {
    const queries = ["head_sha=" + sha, ...["queued", "in_progress", "waiting", "pending", "requested"].map((status) => "status=" + status)];
    const runs = new Map();
    for (const query of queries) {
      const page = await gh.pages(WORKFLOW_API + "/runs?branch=main&" + query, "workflow_runs", 1000);
      if (!page.complete) throw new Error("incomplete main train listing");
      for (const run of page.items) runs.set(run.id, run);
    }
    return [...runs.values()];
  };
  const runs = await read();
  const candidate = trainRuns(runs).find((r) => matchesRequestedSha(r) && r.head_sha === sha);
  let verdict;
  if (candidate?.status === "completed") {
    const page = await gh.pages("/actions/runs/" + candidate.id + "/jobs?filter=all", "jobs", 1000);
    if (!page.complete) throw new Error("incomplete candidate train job listing");
    const jobs = page.items.filter((job) => job.run_attempt === candidate.run_attempt);
    const carried = page.items.filter((job) => job.run_attempt < candidate.run_attempt);
    if (candidate.conclusion === "success" || onlyPublisherJobFailed(jobs)) verdict = await judgeTrain(gh, { run: candidate, jobs, sha, carried });
  }
  const plan = reservationPlan({ runs, sha, verdict });
  say({ reservation: plan });
  if (!plan.run && !plan.dispatch) return plan;
  if (plan.dispatch && (await gh.get("/git/ref/heads/main"))?.object?.sha !== sha)
    return { run: null, why: "candidate without an original train must be current main" };
  if (dryRun) return plan;
  const fresh = reservationPlan({ runs: await read(), sha, verdict });
  if (fresh.run !== plan.run || fresh.attempt !== plan.attempt || fresh.dispatch !== plan.dispatch) return { run: null, why: "train window changed" };
  // #2804: a reservation asks for a full train, so cadence's admission rule holds it too.
  const last = await recentTrain(gh, now);
  if (last) return { run: null, why: "train " + last.id + " was requested within the last three hours" };
  if (plan.dispatch) {
    if ((await gh.get("/git/ref/heads/main"))?.object?.sha !== sha) return { run: null, why: "candidate without an original train must be current main" };
    await gh.post(WORKFLOW_API + "/dispatches", { ref: "main", inputs: { expected_sha: sha } }, { retry: false });
    return plan;
  }
  // Rerun all jobs from the original main event at its exact SHA. A fresh plan on
  // a later attempt selects full coverage; rerunning only failed jobs can carry scope.
  await gh.post("/actions/runs/" + plan.run + "/rerun", {});
  return plan;
}

export async function runRequeue({ gh, dryRun = false, say = () => {}, policy = POLICY }) {
  const read = async () => trainRuns(await gh.all(WORKFLOW_API + "/runs?branch=main", "workflow_runs", 100), policy);
  const runs = await read();
  const newest = runs[0];
  let jobs = [];
  if (newest && newest.status === "completed" && newest.conclusion !== "success" && newest.run_attempt < MAX_ATTEMPTS)
    jobs = await gh.all("/actions/runs/" + newest.id + "/attempts/" + newest.run_attempt + "/jobs", "jobs", 1000);
  const notes = new Map();
  for (const j of jobs.filter(unstarted)) notes.set(j.id, ((await gh.get("/check-runs/" + j.id + "/annotations")) ?? []).map((a) => a?.message ?? ""));
  const p = requeuePlan({ runs, jobs, notes, policy });
  say({ requeue: p.run, attempt: p.attempt ?? null, jobs: p.jobs ?? [], why: p.why ?? null });
  if (!p.run || dryRun) return p;
  // The last read before the request: still the newest train run, at the judged attempt, and nothing waiting or running.
  const fresh = await read();
  const busy = fresh.filter((r) => r.status !== "completed");
  if (fresh[0]?.id !== p.run || fresh[0].run_attempt !== p.attempt || busy.length) {
    say({ deferred: p.run, why: "the train runs changed since they were read" });
    return { ...p, run: null, why: "changed since read" };
  }
  await gh.post("/actions/runs/" + p.run + "/rerun-failed-jobs", {});
  say({ requeued: p.run, attempt: p.attempt + 1 });
  return p;
}

// The train-ok workflow has a single Actions-write entry point. Candidate
// dispatches reserve full proof at the exact SHA; ordinary events retry only
// confirmed acquisition misses before the publisher evaluates the train.
export async function runTrainRequeue({ gh, env, dryRun = false, say = () => {} }) {
  if (env.TRAIN_CANDIDATE_SHA) {
    if (env.GITHUB_EVENT_NAME !== "workflow_dispatch" || env.GITHUB_REF !== "refs/heads/main" || env.GITHUB_ACTOR_ID !== "11829005" || env.GITHUB_ACTOR !== "guanbear" || env.GITHUB_TRIGGERING_ACTOR !== "guanbear") throw new Error("candidate reservation is owner-only on main");
    const result = await reserveCandidate({ gh, sha: env.TRAIN_CANDIDATE_SHA, dryRun, say });
    if (!result.run && !result.dispatch && result.why !== "candidate train is already active" && result.why !== "candidate already has full proof" && result.why !== NOTHING_TO_ADD) throw new Error(result.why);
    return result;
  }
  if (!dryRun && (env.GITHUB_REPOSITORY !== "modelplan/modelplan" || env.GITHUB_REF !== "refs/heads/main"
      || env.GITHUB_WORKFLOW_REF !== "modelplan/modelplan/.github/workflows/train-ok.yml@refs/heads/main")) throw new Error("main train publisher only");
  return retryTrainAcquisition({ gh, dryRun, switchOn: env.INVENTORY_SWITCH?.toLowerCase() === "on", say });
}

async function main() {
  const env = process.env;
  const gh = client({ token: env.GITHUB_TOKEN, repo: env.GITHUB_REPOSITORY || "modelplan/modelplan" });
  const result = await runTrainRequeue({ gh, env, dryRun: process.argv.includes("--dry-run"), say: (o) => console.log(JSON.stringify(o)) });
  if (!env.TRAIN_CANDIDATE_SHA && env.GITHUB_OUTPUT) {
    appendFileSync(env.GITHUB_OUTPUT, `pending=${result.pending}\n`);
  }
}

if (import.meta.url === "file://" + process.argv[1]) {
  try { await main(); } catch (e) { console.error(String(e?.stack || e)); process.exitCode = 1; }
}
