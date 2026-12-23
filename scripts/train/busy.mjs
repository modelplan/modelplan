// SPDX-License-Identifier: MIT
// Hosted macOS capacity while main trains wait (owner-approved train rule, 2026-12-21).
//   busy:      a scheduled macOS job that is not train evidence waits for another day while a main train is queued
//              or running. Called by the workflow itself.
// Unreadable status fails open for unrelated Mac work.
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

async function activeTrains(gh) {
  const runs = new Map();
  for (const status of ACTIVE) for (const r of await gh.all(`/actions/workflows/train.yml/runs?branch=main&status=${status}`, "workflow_runs", 300)) runs.set(r.id, r);
  return [...runs.values()];
}

export async function main(mode, env, { gh = client({ token: env.GITHUB_TOKEN, repo: env.GITHUB_REPOSITORY }), say = console.log } = {}) {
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
  throw new Error("usage: busy.mjs busy");
}

if (import.meta.url === "file://" + process.argv[1]) await main(process.argv[2], process.env);
