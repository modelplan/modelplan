// SPDX-License-Identifier: MIT
// Historical train records can include a replacement after a verified hosted acquisition miss.
import { HOSTED_MAC_LEGS, onHostedMac, TRAIN_OWN_LEGS } from "../merge-gates/hosted.mjs";
import { MAX_ATTEMPTS, sharedMacJobs, stem } from "./shared-mac.mjs";
export { stem };

import { admissionRefused, capacityNotes as readNotes, isCapacityMiss as confirmedMiss, trainUnstarted as unstarted } from "../merge-gates/hosted-retry.mjs";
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
    match: (job) => hostedMatch(job, "hosted-" + stem(workflow), name),
    task: FALLBACK_LEGS[stem(workflow) + ":" + key],
  })),
  ...TRAIN_OWN_LEGS.filter(({ key }) => key === "transport" || key === "sequences")
    .map(({ job }) => ({ match: (j) => j.shared && j.name === job })),
];

// The fallback task of a hosted train job, by its jobs-API name; undefined when that job has none.
export const fallbackTask = (name) => hosted.find((leg) => leg.match({ name }))?.task;
// The job that already ran a never-started hosted job's work in this train run: its owner task,
// in the attempt of the miss or any later one. jobs: raw job records of every attempt read so far. null: nothing ran it.
// An owner Mac that refused the task at admission did not run it (#2751).
export function replacementFor(jobs, missed) {
  if (!unstarted(missed)) return null;
  const task = fallbackTask(missed.name);
  return (task && jobs.find((x) => x.status === "completed" && x.conclusion !== "skipped" && x.runner_name && x.run_id === missed.run_id && x.head_sha === missed.head_sha
    && x.name === fallbackName(task) && !admissionRefused(x))) || null;
}
const matching = (jobs, leg) => jobs.filter(leg.match);
export const capacityNotes = (gh, jobs) => readNotes(gh, jobs, unstarted);
export const isCapacityMiss = (job, notes) => confirmedMiss(job, notes, unstarted);

const sharedMissWaits = (run, current, notes) => run.run_attempt < MAX_ATTEMPTS && current.some((job) => job.shared && isCapacityMiss(job, notes));

// One confirmed miss is enough (#2507; D857 waited for two). A leg gets one owner attempt per commit. The named steps of a
// shared Mac wait for the last hosted attempt: some of them have no owner task, so the job must run hosted anyway.
// twoMisses: MAC_POOL_INVENTORY is not on. Then the D857 rule from before #2507 applies unchanged.
export function fallbackPlan({ run, jobs, history, notes, twoMisses = false }) {
  const prior = sharedMacJobs(history).filter((job) => job.head_sha === run.head_sha);
  const current = sharedMacJobs(jobs).filter((job) => job.head_sha === run.head_sha && job.run_attempt === run.run_attempt);
  // The requeue planner stops once a fallback runs. Keep the third hosted
  // attempt available when a shared job with hosted-only steps missed.
  if (twoMisses && sharedMissWaits(run, current, notes)) return [];
  return hosted.filter((leg) => {
    if (!leg.task) return false;
    const mine = matching(current, leg);
    return mine.length === 1 && isCapacityMiss(mine[0], notes)
      && (!twoMisses || matching(prior, leg).some((job) => job.id !== mine[0].id && isCapacityMiss(job, notes)))
      && !(mine[0].shared && run.run_attempt < MAX_ATTEMPTS)
      && !prior.some((job) => job.name === fallbackName(leg.task) && job.conclusion !== "skipped");
  }).map((leg) => leg.task);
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

export async function readCapacity(gh, run, jobs, { selecting = false, twoMisses = false } = {}) {
  const current = sharedMacJobs(jobs).filter((job) => job.head_sha === run.head_sha && job.run_attempt === run.run_attempt && onHostedMac(job));
  const candidates = hosted.filter((leg) => matching(current, leg).some(unstarted));
  const notes = await capacityNotes(gh, current);
  if (twoMisses && sharedMissWaits(run, current, notes)) return { notes, tasks: new Set() };
  const relevant = candidates.filter((leg) => leg.task && matching(current, leg).some((job) => notes.has(job.id))
    && (selecting || jobs.some((job) => job.name === fallbackName(leg.task) && job.conclusion !== "skipped")));
  if (!relevant.length) return { notes, tasks: new Set() };
  const history = await historyAt(gh, run);
  const priorNotes = twoMisses ? await capacityNotes(gh, sharedMacJobs(history).filter((job) => job.head_sha === run.head_sha && onHostedMac(job)
    && relevant.some((leg) => leg.match(job)))) : [];
  return { notes, tasks: new Set(fallbackPlan({ run, jobs, history, notes: new Set([...notes, ...priorNotes]), twoMisses })) };
}
