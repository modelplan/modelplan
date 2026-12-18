// SPDX-License-Identifier: MIT
import { onHostedMac } from "./hosted.mjs";

export const NOT_ACQUIRED = "The job was not acquired by Runner of type hosted even after multiple attempts";
export const HOSTED_RETRY_WORKFLOWS = [".github/workflows/mac-compile-runner-smoke.yml", ".github/workflows/macos-updater-compile.yml"];
export const HOSTED_WAIT = "waiting for a hosted Mac";
export const HOSTED_ATTEMPTS = 6;
export const HOSTED_BUDGET_MS = 4 * 60 * 60 * 1000;
const OK = new Set(["success", "skipped", "neutral"]);

export const unstarted = (job) => job?.status === "completed" && job.conclusion === "cancelled"
  && !job.runner_id && !job.runner_name && Array.isArray(job.steps) && job.steps.length === 0 && onHostedMac(job);

export async function capacityNotes(gh, jobs) {
  const candidates = new Set(jobs.filter(unstarted).map((job) => job.id));
  const confirmed = await Promise.all([...candidates].map(async (id) => {
    const notes = await gh.get("/check-runs/" + id + "/annotations");
    return (notes ?? []).some((a) => a.message === NOT_ACQUIRED) ? id : null;
  }));
  return new Set(confirmed.filter((id) => id !== null));
}

export const isCapacityMiss = (job, notes) => !job?.invalid && unstarted(job) && notes.has(job.id);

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
