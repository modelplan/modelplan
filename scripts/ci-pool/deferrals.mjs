// SPDX-License-Identifier: MIT
// Owner 2026-12-02: merge-queue runs may defer native-owner-gui (job gui-owner-deferral, see desktop.yml gui-pool) to the nightly
// main GUI run. When that nightly fails, name the PRs deferred since the last green nightly so they get fixed or reverted.
//   node scripts/ci-pool/deferrals.mjs   (env: GITHUB_TOKEN, GITHUB_REPOSITORY, OWN_RUN_ID, GITHUB_STEP_SUMMARY)
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// A merge group's desktop jobs are in its desktop.yml run, or in the ci.yml run that calls desktop.yml (#2312).
export const DEFER_JOB = "gui-owner-deferral";
const DEFER_JOBS = [DEFER_JOB, `desktop / ${DEFER_JOB}`];
export const prOfQueueBranch = (b) => Number(/^gh-readonly-queue\/main\/pr-([1-9][0-9]*)-/.exec(String(b ?? ""))?.[1]) || null;

// runs: desktop.yml and ci.yml merge_group runs (newest first or not), jobsOf(run) -> its jobs. Returns [{pr, sha, run}] created after sinceMs.
export async function collectDeferrals({ runs, jobsOf, sinceMs = 0 }) {
  const out = [];
  for (const r of runs) {
    if (r.event !== "merge_group" || !(Date.parse(r.created_at) > sinceMs)) continue;
    const pr = prOfQueueBranch(r.head_branch);
    if (!pr) continue;
    const jobs = await jobsOf(r);
    if (jobs.some((j) => DEFER_JOBS.includes(j.name) && j.conclusion === "success")) out.push({ pr, sha: r.head_sha, run: r.id });
  }
  return out;
}

export async function lastGreenNightly(runs, ownRunId, jobsOf) {
  const successful = runs.filter((r) => r.event === "schedule" && r.conclusion === "success" && String(r.id) !== String(ownRunId))
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  for (const run of successful) {
    const jobs = await jobsOf(run);
    const ownerGuiPassed = jobs.some((job) => job.conclusion === "success" &&
      (job.labels ?? []).includes("modelplan-mac-gui") && /\/ native(?:-owner-gui)? \(macos-latest\)$/.test(job.name));
    if (ownerGuiPassed) return Date.parse(run.created_at);
  }
  return 0;
}

export const alertText = (list) => list.length
  ? `Nightly main GUI run failed while owner GUI legs were deferred for ${list.map((d) => `#${d.pr} (${d.sha.slice(0, 8)}, run ${d.run})`).join(", ")}. Fix or revert them.`
  : "Nightly main GUI run failed; no merge-queue owner GUI leg was deferred since the last green nightly.";

// Every job of a run: a ci.yml group run lists more than one page.
export async function allJobs(get, id) {
  const jobs = [];
  for (let page = 1; ; page++) {
    const data = await get(`/actions/runs/${id}/jobs?filter=latest&per_page=100&page=${page}`);
    jobs.push(...data.jobs);
    if (data.jobs.length < 100 || jobs.length >= data.total_count) return jobs;
  }
}

async function main(env) {
  const base = `https://api.github.com/repos/${env.GITHUB_REPOSITORY}`;
  const get = async (path) => { const r = await fetch(path.startsWith("http") ? path : base + path, { headers: { accept: "application/vnd.github+json", authorization: `Bearer ${env.GITHUB_TOKEN}`, "user-agent": "modelplan-deferrals" } }); if (!r.ok) throw new Error(`GET ${path}: HTTP ${r.status}`); return r.json(); };
  const wf = "/actions/workflows/desktop.yml/runs";
  const nightly = (await get(`${wf}?event=schedule&per_page=50`)).workflow_runs;
  const queue = [];
  for (const path of [wf, "/actions/workflows/ci.yml/runs"]) queue.push(...(await get(`${path}?event=merge_group&per_page=100`)).workflow_runs);
  const jobsOf = (run) => allJobs(get, run.id);
  const since = await lastGreenNightly(nightly, env.OWN_RUN_ID, jobsOf);
  const list = await collectDeferrals({ runs: queue, jobsOf, sinceMs: since });
  const text = alertText(list);
  console.log(`::error title=Nightly GUI failed::${text}`);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, text + "\n");
  if (list.length) {
    const r = await fetch(base + "/issues", { method: "POST", headers: { accept: "application/vnd.github+json", authorization: `Bearer ${env.GITHUB_TOKEN}` }, body: JSON.stringify({ title: `Nightly GUI failed with deferred owner GUI legs: ${list.map((d) => "#" + d.pr).join(", ")}`, body: text + `\n\nNightly run ${env.OWN_RUN_ID}.` }) });
    if (!r.ok) console.log(`::warning::could not open the alert issue (HTTP ${r.status})`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main(process.env);
