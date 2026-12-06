// SPDX-License-Identifier: MIT
// mac-compile-seed-schedule.yml (owner decision D579, 12-06). The owner pool's build seed is rebuilt by a seed run of
// mac-compile.yml (workflow_dispatch with seed=true: main only, owner pool only, never PR code). Once a day this decides
// whether a seed run is worth starting, and dispatches the existing one only if
//   1. a seed input changed since the last successful seed run: any file under desktop/native/ or scripts/mac-compile/
//      (the packages the seed builds and the scripts that build and publish it) between that run's commit and main, and
//   2. the owner compile pool has no running or queued mac-compile run (a seed must not queue behind, or ahead of, a PR).
// Otherwise it logs why and does nothing. No merge-count trigger. Any doubt about the inputs counts as "changed"; any
// doubt about the pool counts as "busy" (the next day retries).
//
// Trust boundary: main's scripts only. mac-compile.yml accepts a dispatch only from the owner account, so the dispatch
// uses the owner's comment token (secret PR_REVIEW_COMMENT_TOKEN of the pr-review environment, as mac-compile-sweep.yml
// does); mac-compile.yml's plan job itself refuses a seed on the hosted pool or with a PR. Pure decisions live in
// seedDecision; main() does the reads and the dispatch.
import { client } from "../merge-gates/github.mjs";

export const SEED_INPUTS = [/^desktop\/native\//, /^scripts\/mac-compile\//];
export const SEED_TITLE = "mac-compile"; // run-name of a seed dispatch: empty, so GitHub shows the workflow name
export const COMPARE_FILE_LIMIT = 300; // the compare API lists at most 300 files: a full page may hide more
const SHA = /^[0-9a-f]{40}$/;
const ACTIVE = ["queued", "in_progress", "waiting", "pending", "requested"];

export const isSeedRun = (run) => run?.event === "workflow_dispatch" && run?.display_title === SEED_TITLE;
export const lastSeed = (runs) => (runs ?? []).filter((r) => isSeedRun(r) && r.conclusion === "success" && SHA.test(r.head_sha ?? "")).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0] ?? null;

// Whether an active mac-compile run holds (or is about to hold) an owner compile Mac. jobs: its jobs, or null when unread.
// Only a run whose plan finished and whose owner "compile" job is over (a hosted-pool run, or nothing to compile) is free.
export function holdsOwnerPool(run, jobs) {
  if (run.status === "completed") return false;
  if (!Array.isArray(jobs)) return true;
  const plan = jobs.find((j) => j.name === "plan");
  const compile = jobs.find((j) => j.name === "compile");
  if (!plan || plan.status !== "completed" || !compile) return true;
  return compile.status !== "completed";
}

// runs: recent mac-compile.yml runs (successful dispatches and every active run); jobs: { [runId]: jobs of that run };
// mainSha: main's head; changed: paths changed between the last seed's commit and mainSha, or null when unknown.
// Returns { seed, why, inputsChanged, busy }.
export function seedDecision({ runs, jobs = {}, mainSha, changed }) {
  const last = lastSeed(runs);
  let inputsChanged, inputsWhy;
  if (!last) { inputsChanged = true; inputsWhy = "no successful seed run on record"; }
  else if (last.head_sha === mainSha) { inputsChanged = false; inputsWhy = `last seed (run ${last.id}) is at main ${mainSha.slice(0, 12)}`; }
  else if (!Array.isArray(changed)) { inputsChanged = true; inputsWhy = `cannot tell what changed since seed ${last.head_sha.slice(0, 12)}`; }
  else {
    const hit = changed.filter((p) => SEED_INPUTS.some((re) => re.test(p)));
    inputsChanged = hit.length > 0;
    inputsWhy = hit.length ? `${hit.length} seed input file(s) changed since seed ${last.head_sha.slice(0, 12)} (e.g. ${hit[0]})` : `no seed input changed since seed ${last.head_sha.slice(0, 12)}`;
  }
  const held = (runs ?? []).filter((r) => r.status !== "completed" && holdsOwnerPool(r, jobs[r.id]));
  const busy = held.length > 0;
  const busyWhy = busy ? `owner compile pool busy: ${held.length} mac-compile run(s) queued or running (${held.slice(0, 3).map((r) => r.display_title || r.id).join("; ")})` : "owner compile pool idle";
  if (!inputsChanged) return { seed: false, why: `skip: ${inputsWhy}`, inputsChanged, busy };
  if (busy) return { seed: false, why: `skip: ${busyWhy} (${inputsWhy})`, inputsChanged, busy };
  return { seed: true, why: `seed: ${inputsWhy}; ${busyWhy}`, inputsChanged, busy };
}

async function main(env) {
  const repo = env.GITHUB_REPOSITORY;
  const gh = client({ token: env.GH_TOKEN, repo, ...(env.GITHUB_API_URL ? { api: env.GITHUB_API_URL } : {}) });
  const wf = "/actions/workflows/mac-compile.yml/runs";
  const runs = new Map();
  const ok = (await gh.get(`${wf}?event=workflow_dispatch&status=success&per_page=100`)).workflow_runs ?? [];
  for (const r of ok) runs.set(r.id, r);
  for (const s of ACTIVE) for (const r of (await gh.get(`${wf}?status=${s}&per_page=100`)).workflow_runs ?? []) runs.set(r.id, r);
  const all = [...runs.values()];
  const jobs = {};
  for (const r of all.filter((x) => x.status !== "completed")) {
    try { jobs[r.id] = (await gh.get(`/actions/runs/${r.id}/jobs?filter=latest&per_page=100`)).jobs ?? null; } catch { jobs[r.id] = null; }
  }
  const mainSha = (await gh.get("/commits/main")).sha;
  if (!SHA.test(mainSha ?? "")) throw new Error("no sha for main");
  const last = lastSeed(all);
  let changed = null;
  if (last && last.head_sha !== mainSha) {
    try {
      const c = await gh.get(`/compare/${last.head_sha}...${mainSha}`);
      const files = c.files ?? [];
      if (files.length < COMPARE_FILE_LIMIT) changed = files.flatMap((f) => [f.filename, f.previous_filename].filter(Boolean));
    } catch (e) { console.log(`mac-compile-seed-schedule: compare failed (${e.message.slice(0, 120)}); treating the inputs as changed`); }
  }
  const d = seedDecision({ runs: all, jobs, mainSha, changed });
  console.log(`mac-compile-seed-schedule: ${d.why}`);
  if (!d.seed) return;
  if (env.DRY_RUN === "true") { console.log("mac-compile-seed-schedule: dry run, not dispatching"); return; }
  await gh.post("/actions/workflows/mac-compile.yml/dispatches", { ref: "main", inputs: { seed: "true" } });
  console.log("mac-compile-seed-schedule: dispatched mac-compile.yml seed=true");
}
if (import.meta.url === `file://${process.argv[1]}`) await main(process.env);
