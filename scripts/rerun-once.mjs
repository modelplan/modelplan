// SPDX-License-Identifier: MIT
// rerun-once.yml (process review 2026-12-03, WP7; Impact in the PR body). When a required workflow run (the merge-queue
// set, QUEUE_WORKFLOWS) ends in failure on its FIRST attempt, rerun its failed jobs once. Failed jobs are classified
// from their annotations and logs: a known infrastructure error (HTTP 403/502 from the GitHub API, a lost runner, a
// runner that was never assigned) is counted as "infra:<kind>" and never reported as a test failure; everything else
// is a "test" failure that still gets the one free retry (a flake that passes on retry is then data for the flake
// workflow, not a coordinator wake). A second failure stays failed: there is no third attempt.
//
// Trust boundary: main's scripts only (the workflow checks out main, no PR code); the run, its jobs, annotations and
// logs are read through the API as data. Pure decisions live in classifyJob and planRerun; main() does the API calls.
import { client } from "./merge-gates/github.mjs";
import { QUEUE_WORKFLOWS, RERUN_GRACE_MS } from "./merge-gates/rules.mjs";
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
  if (!QUEUE_WORKFLOWS.includes(run?.path)) return no("not a required workflow");
  if (run.status !== "completed" || run.conclusion !== "failure") return no(`the run is ${run.status}/${run.conclusion}`);
  if (run.run_attempt !== 1) return no(`attempt ${run.run_attempt}: a run is retried once`);
  const classes = {};
  for (const j of jobs ?? []) { const c = classifyJob(j); classes[c] = (classes[c] ?? 0) + 1; }
  if (!Object.keys(classes).length) return no("no failed job found", classes);
  return { rerun: true, why: "first attempt failed: rerun the failed jobs once", classes };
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

export async function main(env, io = {}) {
  const repo = env.GITHUB_REPOSITORY, runId = env.RUN_ID;
  if (!/^\d+$/.test(runId ?? "")) { console.log(`::error::rerun-once: bad run id '${runId}'`); process.exit(1); }
  const gh = io.gh ?? client({ token: env.GH_TOKEN, repo, ...(env.GITHUB_API_URL ? { api: env.GITHUB_API_URL } : {}) });
  // AUD-08: the first lookup is also an API call that can run out of retries. The workflow_run event this job was triggered by is trusted
  // data from GitHub (main's definition, same run id) and carries what the expiry wake needs, so a failed lookup still schedules it.
  let run;
  try { run = await gh.get(`/actions/runs/${runId}`); }
  catch (e) {
    console.log(`::warning title=rerun-once::run lookup failed: ${e.message}; re-evaluating the gate after the retry window`);
    const wr = io.event ?? eventRun(env, runId);
    if (wr && QUEUE_WORKFLOWS.includes(wr.path) && wr.run_attempt === 1 && wr.conclusion === "failure") await expireWake(gh, wr, io);
    throw e;
  }
  if (!QUEUE_WORKFLOWS.includes(run.path) || run.run_attempt !== 1 || run.conclusion !== "failure") {
    console.log(`rerun-once: run ${runId}: ${run.path} ${run.status}/${run.conclusion} attempt ${run.run_attempt}: nothing to do`);
    return;
  }
  // macrev2-1480-5: ANY error before a retry is confirmed started (jobs lookup, annotations, plan, the rerun request itself) still schedules the single
  // expiry re-evaluation; only a started retry (its completion wakes the gate) or a run that already moved on needs none.
  let expire = false;
  try {
    attempt: {
    const all = (await gh.get(`/actions/runs/${runId}/jobs?per_page=100`)).jobs ?? [];
    const failed = all.filter((j) => FAILED.has(j.conclusion));
    const jobs = [];
    for (const job of failed) {
      let annotations = [];
      try { annotations = (await gh.get(`/check-runs/${job.id}/annotations?per_page=50`)) ?? []; } catch { /* the log may still say it */ }
      const headers = { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "modelplan-rerun-once", authorization: `Bearer ${env.GH_TOKEN}` };
      jobs.push({ job, annotations, log: io.readLog ? await io.readLog(job.id) : await logTail({ repo, headers }, job.id) });
    }
    const d = planRerun({ run, jobs });
    const line = countLine(run, d.classes);
    console.log(`${line}: ${d.rerun ? "rerun failed jobs" : "none"} (${d.why})`);
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${line}\n`);
    if (!d.rerun) { expire = true; break attempt; }
    const infra = Object.entries(d.classes).filter(([k]) => k.startsWith("infra:")).map(([k, n]) => `${k}=${n}`);
    if (infra.length) console.log(`::notice title=rerun-once infra error::${run.path} run ${run.id}: ${infra.join(" ")} (infrastructure, not a test failure)`);
    // macrevc-1480-2: the reads above take a while; re-read the run right before the write and send nothing unless it is still the failed first attempt
    const again = await gh.get(`/actions/runs/${runId}`);
    if (again.run_attempt !== 1 || again.status !== "completed" || again.conclusion !== "failure") {
      console.log(`rerun-once: run ${runId} is now ${again.status}/${again.conclusion} attempt ${again.run_attempt}: no rerun sent`);
      break attempt;
    }
    await gh.post(`/actions/runs/${runId}/rerun-failed-jobs`, {});
    }
  } catch (e) {
    console.log(`::warning title=rerun-once::${e.message}; re-evaluating the gate after the retry window`);
    await expireWake(gh, run, io);
    throw e;
  }
  if (expire) return expireWake(gh, run, io);
}
if (import.meta.url === `file://${process.argv[1]}`) await main(process.env);
