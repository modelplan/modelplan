// SPDX-License-Identifier: MIT
// On a hosted nightly failure, list outstanding merge-queue deferrals.
// Historical owner nightlies cover their ancestors. A main train proves its exact commit.
//   node scripts/ci-pool/deferrals.mjs   (env: GITHUB_TOKEN, GITHUB_REPOSITORY, OWN_RUN_ID, GITHUB_STEP_SUMMARY)
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// A merge group's desktop jobs are in its desktop.yml run, or in the ci.yml run that calls desktop.yml (#2312).
export const DEFER_JOB = "gui-owner-deferral";
const DEFER_JOBS = [DEFER_JOB, `desktop / ${DEFER_JOB}`];
const RUN_PAGES = 8; // 100 runs each, per workflow.
const JOB_REQUESTS = 800; // One or more per run read, against the token's hourly limit.
export const prOfQueueBranch = (b) => Number(/^gh-readonly-queue\/main\/pr-([1-9][0-9]*)-/.exec(String(b ?? ""))?.[1]) || null;

// runs: desktop.yml and ci.yml merge_group runs (newest first or not), jobsOf(run) -> its jobs. Returns [{pr, sha, run}] created at or after sinceMs.
export async function collectDeferrals({ runs, jobsOf, sinceMs = 0 }) {
  const out = [];
  for (const r of runs) {
    if (r.event !== "merge_group" || !(Date.parse(r.created_at) >= sinceMs)) continue;
    const pr = prOfQueueBranch(r.head_branch);
    if (!pr) continue;
    const jobs = await jobsOf(r);
    if (jobs.some((j) => DEFER_JOBS.includes(j.name) && j.conclusion === "success")) out.push({ pr, sha: r.head_sha, run: r.id });
  }
  return out;
}

// The newest nightly whose owner GUI job passed, whatever the run concluded: the independent Linux job can fail beside it.
export async function lastGreenNightly(runs, ownRunId, jobsOf) {
  const nightlies = runs.filter((r) => r.event === "schedule" && String(r.id) !== String(ownRunId))
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  for (const run of nightlies) {
    const jobs = await jobsOf(run);
    const ownerGuiPassed = jobs.some((job) => job.conclusion === "success" &&
      (job.labels ?? []).includes("modelplan-mac-gui") && /\/ native(?:-owner-gui)? \(macos-latest\)$/.test(job.name));
    if (ownerGuiPassed) return run;
  }
  return null;
}

// A group built before the verified commit was made is either inside it or never lands, so older runs need no reading.
// The nightly's own start time is too late a bound: a group built before it can land after the commit it checked out.
const sinceOf = (nightly) => Date.parse(nightly?.head_commit?.timestamp) || 0;

// A queue group lands on main as built, so the nightly verified a deferred leg exactly when its commit contains it.
async function unverified(list, nightly, contains) {
  const out = [];
  for (const d of list) if (!nightly || !(await contains(nightly.head_sha, d.sha))) out.push(d);
  return out;
}

// The alert checks the native GUI leg only. A green hosted train or a performance report
// cannot clear the owner classes. A partial retry carries the last native result forward.
function ownerTrainPassed(run, jobs) {
  const [job] = jobs.filter((j) => j.name === "train-native / native (macos-latest)")
    .sort((a, b) => b.run_attempt - a.run_attempt);
  return job?.conclusion === "success" && job.head_sha === run.head_sha &&
    Number.isSafeInteger(job.run_attempt) && job.run_attempt > 0 && job.run_attempt <= run.run_attempt &&
    job.labels?.includes("self-hosted") && job.labels.includes("modelplan-mac-gui") &&
    job.runner_name && job.runner_group_name && job.runner_group_name !== "GitHub Actions";
}

export const alertText = (list, lookupFailed = false) => list.length
  ? `Nightly hosted GUI run failed. ${lookupFailed ? "Unverified" : "Outstanding"} owner GUI deferrals include ${list.map((d) => `#${d.pr} (${d.sha.slice(0, 8)}, run ${d.run})`).join(", ")}.`
  : "Nightly hosted GUI run failed; no merge-queue owner GUI leg was deferred without later owner GUI evidence.";

// GitHub refuses a title over 256 characters; the body always holds the whole list.
const issueTitle = (list, lookupFailed) => {
  const status = lookupFailed ? "unverified" : "owed";
  const title = `Nightly hosted GUI failed. Owner GUI evidence ${status} for ${list.map((d) => "#" + d.pr).join(", ")}`;
  return title.length > 256 ? `${title.slice(0, 253)}...` : title;
};

export function alertIssue(list, text, runId, lookupFailed = false) {
  return {
    title: issueTitle(list, lookupFailed),
    body: text + `\n\nNightly run ${runId}.`
      + "\n\n## Done when\nThe affected changes are fixed or reverted and the hosted nightly GUI job passes on main.",
  };
}

// Every job of a run: a ci.yml group run lists more than one page.
export async function allJobs(get, id, filter = "latest") {
  const jobs = [];
  for (let page = 1; ; page++) {
    const data = await get(`/actions/runs/${id}/jobs?filter=${filter}&per_page=100&page=${page}`);
    jobs.push(...data.jobs);
    if (data.jobs.length < 100 || jobs.length >= data.total_count) return jobs;
  }
}

async function main(env) {
  const base = `https://api.github.com/repos/${env.GITHUB_REPOSITORY}`;
  const get = async (path) => { const r = await fetch(path.startsWith("http") ? path : base + path, { headers: { accept: "application/vnd.github+json", authorization: `Bearer ${env.GITHUB_TOKEN}`, "user-agent": "modelplan-deferrals" } }); if (!r.ok) throw new Error(`GET ${path}: HTTP ${r.status}`); return r.json(); };
  const wf = "/actions/workflows/desktop.yml/runs";
  const nightly = (await get(`${wf}?event=schedule&per_page=50`)).workflow_runs;
  const jobsOf = (run) => allJobs(get, run.id);
  const green = await lastGreenNightly(nightly, env.OWN_RUN_ID, jobsOf);
  const sinceMs = sinceOf(green);
  let truncated = false;
  const queueRuns = async (path) => {
    const runs = new Map(); // by id: runs that arrive while paging shift older ones onto the next page
    for (let page = 1; ; page++) {
      const batch = (await get(`${path}?event=merge_group&per_page=100&page=${page}`)).workflow_runs;
      for (const run of batch) runs.set(run.id, run);
      if (batch.length < 100 || Date.parse(batch.at(-1).created_at) < sinceMs) break;
      if (page === RUN_PAGES) { truncated = true; break; }
    }
    return [...runs.values()];
  };
  const own = await queueRuns(wf);
  // A group with its own desktop.yml run has no desktop jobs in its ci.yml run: do not spend requests on that one.
  const ownHeads = new Set(own.map((r) => r.head_sha));
  const shared = (await queueRuns("/actions/workflows/ci.yml/runs")).filter((r) => !ownHeads.has(r.head_sha));
  let requests = 0, read = 0;
  const counted = (path) => { requests++; return get(path); };
  const queueJobs = async (run) => {
    if (requests >= JOB_REQUESTS) { truncated = true; return []; }
    read++;
    return allJobs(counted, run.id);
  };
  const runs = [...own, ...shared].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  // An unreadable comparison (a discarded group's commit can be gone) keeps the PR named.
  const contains = async (head, sha) => head === sha || get(`/compare/${sha}...${head}?per_page=1`)
    .then((c) => c.status === "ahead" || c.status === "identical", () => false);
  // Check candidate commits before the queue's job pages can exhaust the shared budget.
  const owed = new Set(runs.filter((r) => Date.parse(r.created_at) >= sinceMs && prOfQueueBranch(r.head_branch))
    .map((r) => r.head_sha));
  const trains = "/actions/workflows/train.yml/runs?branch=main&status=success&per_page=100";
  let incompleteEvidence = false;
  let lookupFailed = false;
  try {
    for (let page = 1; owed.size && page <= RUN_PAGES; page++) {
      const batch = (await get(trains + "&page=" + page)).workflow_runs;
      for (const run of batch) {
        if (!owed.has(run.head_sha) || run.head_branch !== "main" || run.conclusion !== "success" ||
            !["push", "workflow_dispatch"].includes(run.event)) continue;
        if (requests >= JOB_REQUESTS) { incompleteEvidence = true; break; }
        const jobs = await allJobs(counted, run.id, "all");
        if (ownerTrainPassed(run, jobs)) owed.delete(run.head_sha);
      }
      if (batch.length < 100 || !owed.size) break;
      if (page === RUN_PAGES || requests >= JOB_REQUESTS) { incompleteEvidence = true; break; }
    }
  } catch (error) {
    lookupFailed = true;
    console.warn("::warning::" + error.message);
  }
  const outstanding = await unverified(await collectDeferrals({ runs, jobsOf: queueJobs, sinceMs }), green, contains);
  const list = outstanding.filter((d) => owed.has(d.sha));
  const text = alertText(list, lookupFailed)
    + (truncated ? ` Only the newest ${read} merge-queue runs were read; older deferred PRs may be missing.` : "")
    + (lookupFailed ? " The train evidence lookup is incomplete." : "")
    + (incompleteEvidence ? " The train lookup reached its limit. Some listed commits may already have owner evidence." : "");
  console.log(`::error title=Nightly hosted GUI failed::${text}`);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, text + "\n");
  if (list.length) {
    const r = await fetch(base + "/issues", { method: "POST", headers: { accept: "application/vnd.github+json", authorization: `Bearer ${env.GITHUB_TOKEN}` }, body: JSON.stringify(alertIssue(list, text, env.OWN_RUN_ID, lookupFailed)) });
    if (!r.ok) console.log(`::warning::could not open the alert issue (HTTP ${r.status})`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main(process.env);
