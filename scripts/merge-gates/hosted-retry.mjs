// SPDX-License-Identifier: MIT
import { appendFileSync } from "node:fs";
import { client } from "./github.mjs";
import { onHostedMac } from "./hosted.mjs";

export const NOT_ACQUIRED = "The job was not acquired by Runner of type hosted even after multiple attempts";
export const HOSTED_RETRY_WORKFLOWS = [".github/workflows/mac-compile-runner-smoke.yml", ".github/workflows/macos-updater-compile.yml"];
export const HOSTED_WAIT = "waiting for a hosted Mac";
export const HOSTED_ATTEMPTS = 6;
export const HOSTED_BUDGET_MS = 4 * 60 * 60 * 1000;
const OK = new Set(["success", "skipped", "neutral"]);

const unassigned = (job) => job?.status === "completed"
  && !job.runner_id && !job.runner_name && Array.isArray(job.steps) && job.steps.length === 0 && onHostedMac(job);

export const unstarted = (job) => unassigned(job) && job.conclusion === "cancelled";
const trainUnstarted = (job) => unassigned(job) && ["cancelled", "failure"].includes(job.conclusion);

export async function capacityNotes(gh, jobs, eligible = unstarted) {
  const candidates = new Set(jobs.filter(eligible).map((job) => job.id));
  const confirmed = await Promise.all([...candidates].map(async (id) => {
    const notes = await gh.get("/check-runs/" + id + "/annotations");
    return (notes ?? []).some((a) => a.message === NOT_ACQUIRED) ? id : null;
  }));
  return new Set(confirmed.filter((id) => id !== null));
}

export const isCapacityMiss = (job, notes, eligible = unstarted) => !job?.invalid && eligible(job) && notes.has(job.id);

// The failed-jobs endpoint retries the entire failed set. Only use the capacity budget
// when every job it would retry is a confirmed acquisition miss.
export async function readCapacityOnly(gh, jobs) {
  const failed = jobs.filter((job) => job.status !== "completed" || !OK.has(job.conclusion));
  if (!failed.length || !failed.every(unstarted)) return false;
  const notes = await capacityNotes(gh, failed);
  return failed.every((job) => isCapacityMiss(job, notes));
}

export const canHaveCapacityMiss = (run) => run.status === "completed" && ["failure", "cancelled"].includes(run.conclusion);

// A real retry is still available if all earlier attempts exhausted only hosted capacity.
// Run attempts are immutable. The worker and the status reader use the same GitHub evidence.
export async function firstRealAttempt(gh, run) {
  for (let attempt = run.run_attempt - 1; attempt >= 1; attempt--) {
    const jobs = await gh.runJobs({ ...run, run_attempt: attempt }, 500, { historical: true });
    if (!(await readCapacityOnly(gh, jobs))) return false;
  }
  return true;
}

export function hostedRetryDeadline(run) {
  return Date.parse(run.created_at) + HOSTED_BUDGET_MS;
}

export function hostedRetryDelay(run) {
  return 60_000 * 2 ** run.run_attempt;
}

export function hostedRetryStop(run, now) {
  if (run.hostedRetryStopped) return "automatic retry stopped (see coordinator issue)";
  if (run.run_attempt >= HOSTED_ATTEMPTS) return "attempt limit reached";
  if (now >= hostedRetryDeadline(run)) return "time limit reached";
  if (!Number.isSafeInteger(run.run_attempt) || run.run_attempt < 1 ||
      !Number.isFinite(hostedRetryDeadline(run)) || !Number.isFinite(Date.parse(run.updated_at)))
    return "automatic retry unavailable (missing run timing or attempt)";
  if (Date.parse(run.updated_at) + hostedRetryDelay(run) >= hostedRetryDeadline(run))
    return "next retry falls outside the time limit";
  return null;
}

export const hostedIncidentTitle = (run) => `Hosted Mac retry exhausted for run ${run.id}`;

export async function hostedIncident(gh, run) {
  const since = Number.isFinite(Date.parse(run.created_at)) ? `&since=${encodeURIComponent(run.created_at)}` : "";
  const issues = await gh.all(`/issues?state=all&creator=github-actions%5Bbot%5D${since}`);
  return issues.some((issue) => issue.user?.id === 41898282 && !issue.pull_request && issue.title === hostedIncidentTitle(run));
}

// Attach the same retry evidence for PR and merge-group judgments.
export async function readHostedRetry(gh, run, now = Date.now(), issuesGh = gh) {
  run.hostedCapacityOnly = await readCapacityOnly(gh, run.jobs);
  if (run.hostedCapacityOnly) {
    run.hostedRetryStopped = false;
    if (!hostedRetryStop(run, now)) run.hostedRetryStopped = await hostedIncident(issuesGh, run);
  } else if (run.conclusion === "failure" && run.run_attempt > 1) {
    run.firstRealAttempt = await firstRealAttempt(gh, run);
  }
}

// The publisher runs this before judging a train. Restrict retries to the latest
// main train and never occupy its concurrency slot ahead of a newer push.
const trainRuns = async (gh) => (await gh.all("/actions/workflows/train.yml/runs?branch=main", "workflow_runs", 100))
  .filter((r) => r.path?.split("@")[0] === ".github/workflows/train.yml" && r.head_branch === "main"
    && ["push", "workflow_dispatch"].includes(r.event)).sort((a, b) => b.id - a.id);

export async function retryTrainAcquisition({ gh, say = () => {} }) {
  const done = { pending: false, capacityCancelled: false };
  const runs = await trainRuns(gh);
  const run = runs[0];
  if (!run || !canHaveCapacityMiss(run) || runs.some((r) => r.status !== "completed")
      || !Number.isSafeInteger(run.run_attempt) || run.run_attempt < 1) return done;

  const attempts = [];
  for (let n = 1; n <= run.run_attempt; n++) {
    attempts.push(await gh.runJobs({ ...run, run_attempt: n }, 1000, { historical: true }));
  }
  // Partial reruns leave the untouched jobs in earlier attempts. Group by the
  // full job name (including reusable workflow and matrix names), across IDs.
  const byName = new Map();
  for (const job of attempts.flat()) {
    if (job.run_id !== run.id || job.head_sha !== run.head_sha || !job.name || !Number.isSafeInteger(job.id)) throw new Error("invalid train job history");
    const history = byName.get(job.name) ?? new Map();
    history.set(job.id, job);
    byName.set(job.name, history);
  }
  const latest = [...byName.values()].map((history) => [...history.values()].at(-1));
  const notes = await capacityNotes(gh, attempts.flat(), trainUnstarted);
  const misses = latest.filter((j) => isCapacityMiss(j, notes, trainUnstarted));
  // Suppress the ordinary cancelled-train full rerun after a capacity miss.
  // The publisher still reports the final attempt using its normal verdict.
  done.capacityCancelled = run.conclusion === "cancelled" && notes.size > 0;
  const eligible = misses.filter((j) => byName.get(j.name).size === 1);
  if (!eligible.length) return done;

  const current = attempts.at(-1);
  const bad = current.filter((j) => j.status !== "completed" || !OK.has(j.conclusion));
  const ids = new Set(eligible.map((j) => j.id));
  // A single failed-jobs request is safe only if its entire failed set consists
  // of eligible misses. Otherwise request one specific job and let the next
  // completed event reconsider the other jobs against the new attempt history.
  const batch = bad.length === eligible.length && bad.every((j) => ids.has(j.id));
  const jobs = batch ? bad : eligible.slice(0, 1);
  const fresh = await trainRuns(gh);
  if (fresh[0]?.id !== run.id || fresh[0].run_attempt !== run.run_attempt || fresh.some((r) => r.status !== "completed")
      || (await gh.get("/git/ref/heads/main"))?.object?.sha !== run.head_sha) return done;
  const path = batch ? `/actions/runs/${run.id}/rerun-failed-jobs` : `/actions/jobs/${jobs[0].id}/rerun`;
  await gh.post(path, {}, { retry: false });
  say({ autoRetry: "train acquisition miss", run: run.id, attempt: run.run_attempt, jobs: jobs.map((j) => j.id) });
  return { ...done, pending: true };
}

if (import.meta.url === "file://" + process.argv[1]) {
  const env = process.env;
  if (env.GITHUB_REPOSITORY !== "modelplan/modelplan" || env.GITHUB_REF !== "refs/heads/main"
      || env.GITHUB_WORKFLOW_REF !== "modelplan/modelplan/.github/workflows/train-ok.yml@refs/heads/main") throw new Error("main train publisher only");
  const gh = client({ token: env.GITHUB_TOKEN, repo: env.GITHUB_REPOSITORY });
  const result = await retryTrainAcquisition({ gh, say: (record) => console.log(JSON.stringify(record)) });
  appendFileSync(env.GITHUB_OUTPUT, `pending=${result.pending}\ncapacity-cancelled=${result.capacityCancelled}\n`);
}
