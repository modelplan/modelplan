// SPDX-License-Identifier: MIT
// Retry confirmed hosted Mac acquisition misses. GitHub owns ordinary CI verdicts.
import { RateLimitError, shouldWait } from "./merge-gates/budget.mjs";
import { client } from "./merge-gates/github.mjs";
import { selectRuns, RETRY_WORKFLOWS } from "./merge-gates/rules.mjs";
import { canHaveCapacityMiss, classifyHostedCapacity, familyName, familyRetries, hostedRetryDelay, hostedRetryStop, hostedIncident, hostedIncidentTitle } from "./merge-gates/hosted-retry.mjs";
import { readFileSync } from "node:fs";

// Known infrastructure signatures. First match wins, so the order is the precedence.
export const INFRA = Object.freeze([
  { kind: "runner-not-assigned", re: /(?:was not acquired by runner|no runner matching the specified labels|never assigned to a runner|runner (?:did not|failed to) (?:pick up|acquire))/i },
  { kind: "runner-lost", re: /(?:lost communication with the server|runner has received a shutdown signal|runner is shutting down|hosted runner[^\n]{0,60}lost)/i },
  // GitHub provenance is required (macrevc-1480-3): the status code must sit on the same line as a GitHub host, or be GitHub's own rate-limit text.
  { kind: "http-403", re: /(?:(?:api\.github\.com|github\.com|githubusercontent\.com)[^\n]{0,200}\b403\b|\b403\b[^\n]{0,120}(?:api\.github\.com|github\.com|githubusercontent\.com)|(?:api|secondary) rate limit exceeded[^\n]{0,200}github|github[^\n]{0,200}(?:api|secondary) rate limit)/i },
  { kind: "http-502", re: /(?:(?:api\.github\.com|github\.com|githubusercontent\.com)[^\n]{0,200}\b502\b|\b502\b[^\n]{0,120}(?:api\.github\.com|github\.com|githubusercontent\.com))/i },
]);

// The triggering workflow_run payload (GITHUB_EVENT_PATH), only when it is the run being processed. Null when unreadable.
export function eventRun(env, runId) {
  try {
    const wr = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8")).workflow_run;
    return wr && String(wr.id) === String(runId) ? wr : null;
  } catch { return null; }
}

const defaultSleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

const inPr = (run, number) => !run.pull_requests?.length || run.pull_requests.some((pr) => pr.number === number);
const branchDispatch = (run) => run.event === "workflow_dispatch" &&
  [".github/workflows/desktop.yml", ".github/workflows/u11-native.yml"].includes(run.path) &&
  run.head_branch && run.head_branch !== "main" && !run.head_branch.startsWith("release");

async function mayRerun(gh, run) {
  let prs = [];
  const mergeGroup = run.event === "merge_group";
  if (run.event === "pull_request") {
    const branch = encodeURIComponent(run.head_repository.owner.login + ":" + run.head_branch);
    prs = (await gh.all(`/pulls?state=open&head=${branch}`))
      .filter((pr) => !pr.draft && pr.head.sha === run.head_sha && inPr(run, pr.number));
    if (!prs.length) return false;
  } else if (!mergeGroup && !branchDispatch(run)) {
    return true; // The other producers use their own run ID as the concurrency scope.
  }
  const path = `/actions/workflows/${run.workflow_id}/runs`;
  const query = { branch: run.head_branch, event: run.event };
  const inScope = (r) => r.workflow_id === run.workflow_id &&
    r.event === run.event && r.head_branch === run.head_branch &&
    r.head_repository?.full_name === run.head_repository.full_name &&
    r.conclusion !== "action_required" && (!prs.length || prs.some((pr) => inPr(r, pr.number)));
  if (!mergeGroup) {
    const newerQuery = new URLSearchParams({ ...query, created: `>=${run.created_at}` });
    const newer = await gh.all(`${path}?${newerQuery}`, "workflow_runs");
    if (newer.some((r) => r.id > run.id && r.head_sha !== run.head_sha && inScope(r))) return false;
  }
  // Include older runs on this head: a completed cancellation may yield to one of them.
  const sameHeadQuery = new URLSearchParams({ ...query, head_sha: run.head_sha });
  const siblings = await gh.all(`${path}?${sameHeadQuery}`, "workflow_runs");
  const candidates = [run, ...siblings];
  const scope = (r) => r.head_sha === run.head_sha && inScope(r);
  const [selected] = await selectRuns(candidates, scope, async (candidate) => {
    await classifyHostedCapacity(gh, candidate, await gh.runJobs(candidate));
  });
  return selected?.id === run.id;
}

// A shared run retries family by family: each has its own budget and incident. GitHub takes one rerun per finished attempt, so
// the least retried missing Mac runs again alone, and the next attempt's end brings the next one. Only when every failed job
// of the run is such a job do they all run again together.
async function retryFamilies(gh, run, io) {
  const now = io.now ?? Date.now;
  const due = [];
  for (const own of familyRetries(run)) {
    if (await hostedIncident(gh, own)) continue;
    const stop = hostedRetryStop(own, now());
    if (stop) await openIncident(gh, own, stop);
    else due.push(own);
  }
  if (!due.length) return;
  const misses = due.flatMap((own) => own.hostedMisses.map((miss) => ({ ...miss, own }))).sort((a, b) => a.count - b.count);
  const together = run.hostedCapacityOnly && due.length === Object.keys(run.hostedFamilies).length;
  await retryHostedMac(gh, misses[0].own, io, together ? undefined : `/actions/jobs/${misses[0].id}/rerun`);
}

export function hostedIssue(run, stop) {
  return {
    title: hostedIncidentTitle(run),
    body: `GitHub did not assign a hosted Mac for ${run.hostedFamily ? `${familyName(run.hostedFamily)} in ` : ""}${run.path} ([run ${run.id}](${run.html_url})). Automatic retry stopped at attempt ${run.run_attempt}: ${stop}.`
      + "\n\n## Done when\nThe affected jobs run on a hosted Mac and report their results.",
  };
}

async function openIncident(gh, run, stop) {
  await gh.post("/issues", hostedIssue(run, stop), { retry: false });
  console.log(`rerun-once: hosted Mac infrastructure for run ${run.id}: ${stop}; coordinator issue opened`);
}

async function retryHostedMac(gh, run, io, rerun = `/actions/runs/${run.id}/rerun-failed-jobs`) {
  const now = io.now ?? Date.now;
  if (!hostedRetryStop(run, now())) {
    const wait = Date.parse(run.updated_at) + hostedRetryDelay(run) - now();
    if (wait > 0) await (io.sleep ?? defaultSleep)(wait);
  }
  const path = `/actions/runs/${run.id}`;
  // The workflow serializes by source run. A closed incident still records that automatic retries stopped.
  if (await hostedIncident(gh, run)) return;
  let stop = hostedRetryStop(run, now());
  try {
    if (!(await mayRerun(gh, run))) return;
    const fresh = await gh.get(path);
    if (!canHaveCapacityMiss(fresh) || fresh.run_attempt !== run.run_attempt) return;
    stop ??= hostedRetryStop(run, now());
    if (!stop) {
      // A delayed HTTP replay could start a merge-group retry after the acquisition cutoff.
      await gh.post(rerun, {}, { retry: run.event !== "merge_group" });
      return;
    }
  } catch (error) {
    // The incident uses the same token. Wait out a short throttle once, without replaying the rerun.
    if (run.event === "merge_group" && error instanceof RateLimitError) {
      const seconds = (Date.parse(error.resetAt) - Date.now()) / 1000;
      if (seconds > 0 && shouldWait(seconds)) await (io.sleep ?? defaultSleep)((seconds + 1) * 1000);
    }
    const status = /HTTP (\d{3})\b/.exec(error.message)?.[1];
    stop = `GitHub's retry request or safety checks failed${status ? ` (HTTP ${status})` : ""}`;
  }

  await openIncident(gh, run, stop);
}

export async function main(env, io = {}) {
  const repo = env.GITHUB_REPOSITORY, runId = env.RUN_ID;
  if (!/^\d+$/.test(runId ?? "")) { console.log(`::error::rerun-once: bad run id '${runId}'`); process.exit(1); }
  const gh = io.gh ?? client({ token: env.GH_TOKEN, repo, ...(env.GITHUB_API_URL ? { api: env.GITHUB_API_URL } : {}) });
  const trigger = io.event ?? eventRun(env, runId);
  if (trigger?.name === "merge-gates" || String(trigger?.path).split("@")[0] === ".github/workflows/merge-gates.yml") return;
  const run = await gh.get(`/actions/runs/${runId}`);
  if (!RETRY_WORKFLOWS.includes(run.path) || !canHaveCapacityMiss(run)
      || (trigger && trigger.run_attempt !== run.run_attempt)) return;
  // Positive acquisition evidence distinguishes an infrastructure miss from an
  // ordinary failed test or a cancelled superseded run.
  await classifyHostedCapacity(gh, run, await gh.runJobs(run));
  if (run.hostedFamilies) return retryFamilies(gh, run, io);
  if (run.hostedCapacityOnly) return retryHostedMac(gh, run, io);
}
if (import.meta.url === `file://${process.argv[1]}`) await main(process.env);
