// SPDX-License-Identifier: MIT
import { appendFileSync } from "node:fs";
import { client } from "../merge-gates/github.mjs";
import { HOSTED_MAC_LEGS, onHostedMac, TRAIN_OWN_LEGS } from "../merge-gates/hosted.mjs";
import { HOSTED_RETRY, MAX_ATTEMPTS, retriedName, sharedMacJobs, stem } from "./shared-mac.mjs";
import { affectedFamilies, selectedScope } from "./scope-policy.mjs";
export { stem };

import { capacityNotes as readNotes, isCapacityMiss as confirmedMiss, trainUnstarted as unstarted } from "../merge-gates/hosted-retry.mjs";
export { NOT_ACQUIRED } from "../merge-gates/hosted-retry.mjs";
export { unstarted };

// GUI and distribution/artifact producer jobs stay hosted. U11 already has an isolated non-GUI task.
export const FALLBACK_LEGS = Object.freeze({
  "ci:claude-code-macos": "claude-code-macos",
  "dock-host-port:contracts": "dock-contracts",
  "official-dock:geometry": "geometry",
  "repo-checks:notices-macos": "notices-macos",
  "u11-native:native": "u11-native",
  "u14-engine-drive:engine-drive": "u14-engine-drive",
  "u4-swift-wire:swift-decoder": "swift-decoder",
  "u7-credential-agent:fake-contract": "fake-contract",
  "verification-pointer-helper:pointer-helper": "pointer-helper",
});

export const hostedMatch = (job, caller, name) => String(job.name ?? "").startsWith(caller + " / ")
  && name.test(job.name.slice(caller.length + 3));
export const fallbackName = (leg) => "train-fallback (" + leg + ") / "
  + (leg === "u11-native" ? "u11-native (macos-latest)" : leg);

const hosted = [
  ...HOSTED_MAC_LEGS.map(({ workflow, key, name }) => ({
    key: stem(workflow) + ":" + key,
    match: (job) => hostedMatch(job, "hosted-" + stem(workflow), name),
    task: FALLBACK_LEGS[stem(workflow) + ":" + key],
  })),
  ...TRAIN_OWN_LEGS.filter(({ key }) => key === "transport" || key === "sequences")
    .map(({ job }) => ({ match: (j) => j.shared && j.name === job })),
];

// The fallback task of a hosted train job, by its jobs-API name; undefined when that job has none.
export const fallbackTask = (name) => hosted.find((leg) => leg.match({ name }))?.task;
// The job that already ran a never-started hosted job's work in this train run: its second hosted start or its owner task,
// in the attempt of the miss or any later one. jobs: raw job records of every attempt read so far. null: nothing ran it.
export function replacementFor(jobs, missed) {
  if (!unstarted(missed)) return null;
  const task = fallbackTask(missed.name);
  return jobs.find((x) => x.status === "completed" && x.conclusion !== "skipped" && x.runner_name && x.run_id === missed.run_id && x.head_sha === missed.head_sha
    && (retriedName(x.name) === missed.name || (task && x.name === fallbackName(task)))) ?? null;
}
const matching = (jobs, leg) => jobs.filter(leg.match);
export const capacityNotes = (gh, jobs) => readNotes(gh, jobs, unstarted);
export const isCapacityMiss = (job, notes) => confirmedMiss(job, notes, unstarted);

// One confirmed miss is enough (#2507; D857 waited for two). A leg gets one owner attempt per commit. The named steps of a
// shared Mac wait for the last hosted attempt: some of them have no owner task, so the job must run hosted anyway.
export function fallbackPlan({ run, jobs, history, notes }) {
  const prior = sharedMacJobs(history).filter((job) => job.head_sha === run.head_sha);
  const current = sharedMacJobs(jobs).filter((job) => job.head_sha === run.head_sha && job.run_attempt === run.run_attempt);
  return hosted.filter((leg) => {
    if (!leg.task) return false;
    const mine = matching(current, leg);
    return mine.length === 1 && isCapacityMiss(mine[0], notes)
      && !(mine[0].shared && run.run_attempt < MAX_ATTEMPTS)
      && !prior.some((job) => job.name === fallbackName(leg.task) && job.conclusion !== "skipped");
  }).map((leg) => leg.task);
}

// Legs whose artifact or signing rules keep them on GitHub-hosted Macs: one confirmed miss starts them once more, hosted.
export function retryPlan({ run, jobs, notes, history = [] }) {
  const current = sharedMacJobs(jobs).filter((job) => job.head_sha === run.head_sha && job.run_attempt === run.run_attempt);
  return hosted.filter((leg) => HOSTED_RETRY[leg.key]).filter((leg) => {
    const mine = matching(current, leg);
    return mine.length === 1 && isCapacityMiss(mine[0], notes) && !replacementFor(history, mine[0]);
  }).map((leg) => leg.key);
}

const workflow = ".github/workflows/train.yml";
const trainFor = (run, sha) => run?.path?.split("@")[0] === workflow && run.head_branch === "main"
  && run.head_sha === sha && ["push", "workflow_dispatch"].includes(run.event);

async function historyAt(gh, run) {
  // Read all attempts, including earlier runs of the same commit. This also prevents a new dispatch or a
  // partial rerun from issuing a second owner job. An incomplete listing must never grant an owner run.
  const runs = await gh.pages("/actions/workflows/train.yml/runs?branch=main&head_sha=" + run.head_sha, "workflow_runs", 1000);
  if (!runs.complete) throw new Error("incomplete train run history");
  const ids = new Set([run.id, ...runs.items.filter((r) => r.status === "completed" && trainFor(r, run.head_sha)).map((r) => r.id)]);
  const history = [];
  for (const id of ids) {
    const page = await gh.pages("/actions/runs/" + id + "/jobs?filter=all", "jobs", 10000);
    if (!page.complete) throw new Error("incomplete train job history");
    history.push(...page.items.filter((j) => id !== run.id || j.run_attempt < run.run_attempt));
  }
  return history;
}

export async function readCapacity(gh, run, jobs, { selecting = false } = {}) {
  const current = sharedMacJobs(jobs).filter((job) => job.head_sha === run.head_sha && job.run_attempt === run.run_attempt && onHostedMac(job));
  const candidates = hosted.filter((leg) => matching(current, leg).some(unstarted));
  const notes = await capacityNotes(gh, current);
  const relevant = candidates.filter((leg) => leg.task && matching(current, leg).some((job) => notes.has(job.id))
    && (selecting || jobs.some((job) => job.name === fallbackName(leg.task) && job.conclusion !== "skipped")));
  if (!relevant.length) return { notes, tasks: new Set() };
  const history = await historyAt(gh, run);
  return { notes, tasks: new Set(fallbackPlan({ run, jobs, history, notes })) };
}

async function main() {
  const env = process.env;
  const id = Number(env.GITHUB_RUN_ID), attempt = Number(env.GITHUB_RUN_ATTEMPT);
  if (env.GITHUB_REPOSITORY !== "modelplan/modelplan" || env.GITHUB_REF !== "refs/heads/main"
    || env.GITHUB_WORKFLOW_REF !== "modelplan/modelplan/" + workflow + "@refs/heads/main"
    || !Number.isSafeInteger(id) || id < 1 || !Number.isSafeInteger(attempt) || attempt < 1) throw new Error("main train only");
  const gh = client({ token: env.GITHUB_TOKEN, repo: env.GITHUB_REPOSITORY });
  const run = await gh.get("/actions/runs/" + id);
  if (!trainFor(run, env.GITHUB_SHA) || run.run_attempt !== attempt) throw new Error("train commit or attempt changed");
  const jobs = await gh.pages("/actions/runs/" + id + "/attempts/" + attempt + "/jobs", "jobs", 1000);
  if (!jobs.complete) throw new Error("incomplete current train jobs");
  const { tasks, notes } = await readCapacity(gh, run, jobs.items, { selecting: true });
  const selection = selectedScope(jobs.items.find((job) => job.name === "plan"), run.head_sha);
  const scope = selection?.scope ?? env.TRAIN_EXECUTION_SCOPE;
  // A never-acquired shared runner projects onto every shared step, even intentionally skipped ones.
  const families = selection?.families ?? affectedFamilies(env.TRAIN_EXECUTION_FAMILIES) ?? [];
  const allowed = scope === "affected" ? families.map((key) => FALLBACK_LEGS[key]) : [];
  const wanted = !scope || scope === "full" ? [...tasks] : [...tasks].filter((task) => allowed.includes(task));
  // #2430: an owner Mac takes a leg only while it is idle, one leg per idle Mac. Other misses stay with the hosted retry.
  // Imported here: other readers of this module check out scripts/train and scripts/merge-gates only.
  const { parseInventory, poolUnavailable } = await import("../ci-pool/select.mjs");
  const label = "modelplan-mac-nongui", inventory = parseInventory(env.RUNNER_INVENTORY);
  const unavailable = poolUnavailable({ label, inventory }), idle = unavailable ? 0 : inventory.pools[label].idle;
  const selected = wanted.slice(0, idle), kept = wanted.slice(idle);
  const history = attempt > 1 ? await gh.pages("/actions/runs/" + id + "/jobs?filter=all", "jobs", 10000) : { items: [], complete: true };
  if (!history.complete) throw new Error("incomplete train job history");
  const retries = retryPlan({ run, jobs: jobs.items, notes, history: history.items }).filter((key) => !scope || scope === "full" || families.includes(key));
  console.log(JSON.stringify({ run: id, attempt, fallback: selected, retries, ...(kept.length ? { kept, why: unavailable ?? `${idle} idle non-GUI owner Mac(s)` } : {}) }));
  appendFileSync(env.GITHUB_OUTPUT, "legs=" + JSON.stringify(selected) + "\nretries=" + JSON.stringify(retries) + "\nattempt=" + attempt + "\n");
}

if (import.meta.url === "file://" + process.argv[1]) await main();
