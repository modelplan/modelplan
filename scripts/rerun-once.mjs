// SPDX-License-Identifier: MIT
// The existing retry worker gives a required workflow one real-failure retry.
// Confirmed hosted Mac acquisition misses use a bounded backoff before that retry is needed.
import { client } from "./merge-gates/github.mjs";
import { latestRuns, RETRY_WORKFLOWS, RERUN_GRACE_MS } from "./merge-gates/rules.mjs";
import { canHaveCapacityMiss, readCapacityOnly, firstRealAttempt, hostedRetryDelay, hostedRetryStop, hostedIncident, hostedIncidentTitle } from "./merge-gates/hosted-retry.mjs";
import { appendFileSync, readFileSync } from "node:fs";

// Only the tail of a job log is read (the failure is at the end).
export const LOG_TAIL = 200_000;
const FAILED = new Set(["failure", "timed_out"]);

// Known infrastructure signatures. First match wins, so the order is the precedence.
export const INFRA = Object.freeze([
  { kind: "runner-not-assigned", re: /(?:was not acquired by runner|no runner matching the specified labels|never assigned to a runner|runner (?:did not|failed to) (?:pick up|acquire))/i },
  { kind: "runner-lost", re: /(?:lost communication with the server|runner has received a shutdown signal|runner is shutting down|hosted runner[^\n]{0,60}lost)/i },
  // GitHub provenance is required (macrevc-1480-3): the status code must sit on the same line as a GitHub host, or be GitHub's own rate-limit text.
  { kind: "http-403", re: /(?:(?:api\.github\.com|github\.com|githubusercontent\.com)[^\n]{0,200}\b403\b|\b403\b[^\n]{0,120}(?:api\.github\.com|github\.com|githubusercontent\.com)|(?:api|secondary) rate limit exceeded[^\n]{0,200}github|github[^\n]{0,200}(?:api|secondary) rate limit)/i },
  { kind: "http-502", re: /(?:(?:api\.github\.com|github\.com|githubusercontent\.com)[^\n]{0,200}\b502\b|\b502\b[^\n]{0,120}(?:api\.github\.com|github\.com|githubusercontent\.com))/i },
]);

// One failed job. job: REST job; annotations: its check-run annotations (messages); log: the log tail ("" when unread).
// Returns "infra:<kind>" or "test".
export function classifyJob({ job, annotations = [], log = "" }) {
  const text = [...annotations.map((a) => a?.message ?? String(a)), String(log ?? "")].join("\n");
  // A job that never got a runner has no runner and no started step (queued past the runner timeout, then failed).
  const started = (job?.steps ?? []).some((s) => s.status !== "pending" && s.conclusion !== "skipped" && s.conclusion !== null);
  if (!job?.runner_id && !job?.runner_name && !started && FAILED.has(job?.conclusion)) return "infra:runner-not-assigned";
  for (const { kind, re } of INFRA) if (re.test(text)) return "infra:" + kind;
  return "test";
}

// run: REST workflow run; jobs: [{ job, annotations, log }] for its failed jobs. Returns { rerun, why, classes }.
export function planRerun({ run, jobs }) {
  const no = (why, classes = {}) => ({ rerun: false, why, classes });
  if (!RETRY_WORKFLOWS.includes(run?.path)) return no("not an automatic retry workflow");
  if (run.status !== "completed" || run.conclusion !== "failure") return no(`the run is ${run.status}/${run.conclusion}`);
  if (run.run_attempt !== 1 && run.firstRealAttempt !== true) return no(`attempt ${run.run_attempt}: a run is retried once`);
  const classes = {};
  for (const j of jobs ?? []) { const c = classifyJob(j); classes[c] = (classes[c] ?? 0) + 1; }
  if (!Object.keys(classes).length) return no("no failed job found", classes);
  return { rerun: true, why: "first real failure: rerun the failed jobs once", classes };
}

export const countLine = (run, classes) => `rerun-once: ${run.path} run ${run.id} @ ${String(run.head_sha).slice(0, 8)}: ` + Object.entries(classes).map(([k, n]) => `${k}=${n}`).join(" ");

async function logTail(gh, id) {
  try {
    const r = await fetch(`https://api.github.com/repos/${gh.repo}/actions/jobs/${id}/logs`, { headers: gh.headers, redirect: "follow" });
    if (!r.ok) return "";
    const t = await r.text();
    return t.slice(-LOG_TAIL);
  } catch { return ""; }
}

// The triggering workflow_run payload (GITHUB_EVENT_PATH), only when it is the run being processed. Null when unreadable.
export function eventRun(env, runId) {
  try {
    const wr = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8")).workflow_run;
    return wr && String(wr.id) === String(runId) ? wr : null;
  } catch { return null; }
}

const defaultSleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

// macrev2-1480-5: while the retry window is open the gate publishes pending (rules.mjs rerunPending), and only a completing retry wakes it. When no
// retry starts (the planner declined, or the rerun request failed) nothing would wake it at the deadline, so this worker waits out the window and
// dispatches ONE re-evaluation of the merge group (or PR), which then finds the failure terminal.
export async function expireWake(gh, run, io = {}) {
  const wait = Date.parse(run.updated_at ?? "") + RERUN_GRACE_MS + 5000 - (io.now ?? Date.now)();
  if (wait > 0) await (io.sleep ?? defaultSleep)(wait);
  const pr = run.pull_requests?.[0]?.number;
  const inputs = run.event === "merge_group" ? { group_sha: run.head_sha } : pr ? { pr: String(pr) } : null;
  if (!inputs) { console.log(`rerun-once: run ${run.id}: no merge group or PR to re-evaluate`); return false; }
  // AUD-03: both evaluators hold a first-attempt failure pending for the window (rules.mjs ciState, which ci-ok's judge shares), so both get the
  // wake. merge-gates (the required status) re-evaluates this group and every queue group stacked on it (evaluate.mjs); ci-ok (shadow, may be
  // disabled) is best effort and never blocks the merge-gates wake.
  await gh.post("/actions/workflows/merge-gates.yml/dispatches", { ref: "main", inputs });
  console.log(`rerun-once: run ${run.id}: no retry started; one gate re-evaluation dispatched after the retry window`);
  try { await gh.post("/actions/workflows/ci-ok.yml/dispatches", { ref: "main", inputs }); console.log(`rerun-once: run ${run.id}: ci-ok re-evaluation dispatched too`); }
  catch (e) { console.log(`::warning title=rerun-once::ci-ok wake not dispatched: ${String(e?.message ?? e).slice(0, 120)}`); }
  return true;
}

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
  const [newest] = latestRuns(candidates, scope, { keepCancelled: true });
  if (newest?.status === "completed" && newest.conclusion === "cancelled" && newest.hostedCapacityOnly === undefined) {
    newest.hostedCapacityOnly = await readCapacityOnly(gh, await gh.runJobs(newest));
  }
  const [selected] = latestRuns(candidates, scope);
  return selected?.id === run.id;
}

async function retryHostedMac(gh, run, io) {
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
      await gh.post(path + "/rerun-failed-jobs", {});
      return;
    }
  } catch (error) {
    const status = /HTTP (\d{3})\b/.exec(error.message)?.[1];
    stop = `GitHub's retry request or safety checks failed${status ? ` (HTTP ${status})` : ""}`;
  }

  await gh.post("/issues", {
    title: hostedIncidentTitle(run),
    body: `GitHub did not assign a hosted Mac for ${run.path} ([run ${run.id}](${run.html_url})). Automatic retry stopped at attempt ${run.run_attempt}: ${stop}.`,
  }, { retry: false });
  console.log(`rerun-once: hosted Mac infrastructure for run ${run.id}: ${stop}; coordinator issue opened`);
}

export async function main(env, io = {}) {
  const repo = env.GITHUB_REPOSITORY, runId = env.RUN_ID;
  if (!/^\d+$/.test(runId ?? "")) { console.log(`::error::rerun-once: bad run id '${runId}'`); process.exit(1); }
  const gh = io.gh ?? client({ token: env.GH_TOKEN, repo, ...(env.GITHUB_API_URL ? { api: env.GITHUB_API_URL } : {}) });
  // AUD-08: the first lookup is also an API call that can run out of retries. The workflow_run event this job was triggered by is trusted
  // data from GitHub (main's definition, same run id) and carries what the expiry wake needs, so a failed lookup still schedules it.
  const trigger = io.event ?? eventRun(env, runId);
  if (trigger?.name === "merge-gates" || String(trigger?.path).split("@")[0] === ".github/workflows/merge-gates.yml") return;
  let run;
  try { run = await gh.get(`/actions/runs/${runId}`); }
  catch (e) {
    console.log(`::warning title=rerun-once::run lookup failed: ${e.message}; re-evaluating the gate after the retry window`);
    const wr = trigger;
    if (wr && RETRY_WORKFLOWS.includes(wr.path) && wr.run_attempt === 1 && wr.conclusion === "failure") await expireWake(gh, wr, io);
    throw e;
  }
  if (!RETRY_WORKFLOWS.includes(run.path) || !canHaveCapacityMiss(run)
      || (trigger && trigger.run_attempt !== run.run_attempt)) {
    console.log(`rerun-once: run ${runId}: ${run.path} ${run.status}/${run.conclusion} attempt ${run.run_attempt}: nothing to do`);
    return;
  }
  // Keep the expiry wake for any ordinary retry that could not be started.
  // A completed hosted capacity miss stays pending for its separate budget.
  let expire = false, realRetry = run.run_attempt === 1 && run.conclusion === "failure";
  try {
    // Bind the jobs to the attempt that triggered this worker.
    const all = await gh.runJobs(run);
    // A cancelled run is eligible only with positive acquisition evidence. Concurrency
    // cancellations lack that annotation, and a superseded run cannot enter the backoff.
    run.hostedCapacityOnly = await readCapacityOnly(gh, all);
    if (run.hostedCapacityOnly) {
      if (run.conclusion === "cancelled" && !(await mayRerun(gh, run))) return;
      realRetry = false;
      return await retryHostedMac(gh, run, io);
    }
    if (run.conclusion !== "failure") return;
    if (run.run_attempt > 1) realRetry = await firstRealAttempt(gh, run);
    if (!realRetry) return;
    const failed = all.filter((j) => FAILED.has(j.conclusion));
    const jobs = [];
    for (const job of failed) {
      let annotations = [];
      try { annotations = (await gh.get(`/check-runs/${job.id}/annotations?per_page=50`)) ?? []; } catch { /* the log may still say it */ }
      const headers = { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "modelplan-rerun-once", authorization: `Bearer ${env.GH_TOKEN}` };
      jobs.push({ job, annotations, log: io.readLog ? await io.readLog(job.id) : await logTail({ repo, headers }, job.id) });
    }
    const d = planRerun({ run: { ...run, firstRealAttempt: realRetry }, jobs });
    const line = countLine(run, d.classes);
    console.log(`${line}: ${d.rerun ? "rerun failed jobs" : "none"} (${d.why})`);
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${line}\n`);
    if (!d.rerun) expire = true;
    else {
      const infra = Object.entries(d.classes).filter(([k]) => k.startsWith("infra:")).map(([k, n]) => `${k}=${n}`);
      if (infra.length) console.log(`::notice title=rerun-once infra error::${run.path} run ${run.id}: ${infra.join(" ")} (infrastructure, not a test failure)`);
      if (!(await mayRerun(gh, run))) return;
      // Bind the write to the same completed failure after the evidence reads.
      const again = await gh.get(`/actions/runs/${runId}`);
      if (again.status !== "completed" || again.run_attempt !== run.run_attempt || again.conclusion !== "failure") {
        console.log(`rerun-once: run ${runId} is now ${again.status}/${again.conclusion} attempt ${again.run_attempt}: no rerun sent`);
        return;
      }
      await gh.post(`/actions/runs/${runId}/rerun-failed-jobs`, {});
    }
  } catch (e) {
    console.log(`::warning title=rerun-once::${e.message}${realRetry ? "; re-evaluating the gate after the retry window" : ""}`);
    if (realRetry) await expireWake(gh, run, io);
    throw e;
  }
  if (expire) return expireWake(gh, run, io);
}
if (import.meta.url === `file://${process.argv[1]}`) await main(process.env);
