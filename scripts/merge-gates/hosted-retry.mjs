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
    const jobs = await gh.runJobs({ ...run, run_attempt: attempt });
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
