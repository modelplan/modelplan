// SPDX-License-Identifier: MIT
// Hosted macOS capacity while main trains wait (owner-approved train rule, 2026-12-21).
//   busy:      a scheduled macOS job that is not train evidence waits for another day while a main train is queued
//              or running. Called by the workflow itself.
//   supersede: a pushed main train that is about to start cancels its own run when a newer train, already queued or
//              running, contains its commit. Called by a step of train.yml's plan job, never by hand.
// Any failed read fails open: the job or the train runs as before.
//   node scripts/train/busy.mjs busy|supersede   GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT,
//   GITHUB_SHA, GITHUB_EVENT_NAME, GITHUB_OUTPUT
import { appendFileSync } from "node:fs";
import { client } from "../merge-gates/github.mjs";

export const ACTIVE = Object.freeze(["queued", "pending", "waiting", "requested", "in_progress"]);
const TRAIN = ".github/workflows/train.yml";
const isTrain = (r) => String(r.path ?? "").split("@")[0] === TRAIN && r.head_branch === "main" && ["push", "workflow_dispatch"].includes(r.event);

// runs: main train runs in an active status. -> { busy, reason }
export function trainBusy(runs) {
  const active = runs.filter((r) => isTrain(r) && ACTIVE.includes(r.status)).sort((a, b) => a.id - b.id);
  return active.length
    ? { busy: true, reason: `${active.length} main train run(s) queued or running (oldest ${active[0].id}): hosted Macs go to the train first` }
    : { busy: false, reason: "no main train is queued or running" };
}

// own: this train run. runs: main train runs in an active status. contains(sha): whether that commit contains own.head_sha.
// Only a first-attempt push is ever skipped: a dispatch, a rerun and a reserved release candidate keep exact-commit proof.
export async function supersededBy({ own, runs, contains }) {
  if (own.event !== "push" || own.run_attempt !== 1) return null;
  for (const r of runs.filter((x) => isTrain(x) && ACTIVE.includes(x.status) && x.id > own.id && x.head_sha !== own.head_sha).sort((a, b) => b.id - a.id)) {
    if (await contains(r.head_sha)) return r;
  }
  return null;
}

async function activeTrains(gh) {
  const runs = new Map();
  for (const status of ACTIVE) for (const r of await gh.all(`/actions/workflows/train.yml/runs?branch=main&status=${status}`, "workflow_runs", 300)) runs.set(r.id, r);
  return [...runs.values()];
}

export const CANCEL_WAIT_MS = 90_000;
export async function main(mode, env, { pause = (ms) => new Promise((ok) => setTimeout(ok, ms)), gh = client({ token: env.GITHUB_TOKEN, repo: env.GITHUB_REPOSITORY }), say = console.log } = {}) {
  const out = (lines) => env.GITHUB_OUTPUT && appendFileSync(env.GITHUB_OUTPUT, lines.join("\n") + "\n");
  if (mode === "busy") {
    let result;
    try { result = trainBusy(await activeTrains(gh)); }
    catch (e) { result = { busy: false, reason: "train status unreadable, running as usual: " + String(e.message).slice(0, 120) }; }
    say((result.busy ? "Skipping the hosted macOS job: " : "Running: ") + result.reason);
    out([`busy=${result.busy}`, `reason=${result.reason}`]);
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, (result.busy ? "Skipped: " : "Ran: ") + result.reason + "\n");
    return result;
  }
  if (mode !== "supersede") throw new Error("usage: busy.mjs busy|supersede");
  let newer = null;
  try {
    const own = await gh.get(`/actions/runs/${env.GITHUB_RUN_ID}`);
    if (own.head_sha !== env.GITHUB_SHA || String(own.run_attempt) !== String(env.GITHUB_RUN_ATTEMPT)) throw new Error("own run changed");
    newer = await supersededBy({ own, runs: await activeTrains(gh), contains: async (sha) => {
      const c = await gh.get(`/compare/${own.head_sha}...${sha}`);
      return c?.status === "ahead" || c?.status === "identical";
    } });
  } catch (e) {
    say("Superseded check unreadable, running the train: " + String(e.message).slice(0, 120));
    return { cancelled: false };
  }
  if (!newer) { say("Running: no newer train contains this commit"); return { cancelled: false }; }
  say(`Cancelling this train: run ${newer.id} at ${newer.head_sha} is ${newer.status} and contains ${env.GITHUB_SHA}. That train's result covers this commit, and green moves only to a commit with its own passing train.`);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `Superseded by run ${newer.id} (${newer.head_sha}); cancelled before any leg started.\n`);
  await gh.post(`/actions/runs/${env.GITHUB_RUN_ID}/cancel`, undefined, { retry: false });
  // Hold the plan job until GitHub stops it, so that no leg starts. If GitHub does not, the train runs.
  await pause(CANCEL_WAIT_MS);
  return { cancelled: true, by: newer.id };
}

if (import.meta.url === "file://" + process.argv[1]) await main(process.argv[2], process.env);
