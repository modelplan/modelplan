// SPDX-License-Identifier: MIT
// #2425: the completion of one workflow run says nothing about the gate while another required workflow of the same commit still
// runs. GitHub merges a group, and queues a PR, only after every required result, so the gate can wait for the last of them. That
// completion wakes the gate again and gets the full evaluation. Pure; evaluate.mjs waitsForRequired reads the evidence.
import results from "../ci-ok/results.json" with { type: "json" };
import { DRAFT_DEFERRED_TITLE, GROUP_WAIT_MS, QUEUE_WORKFLOWS, latestRuns, queueRunScope } from "./rules.mjs";

const OK = new Set(["success", "skipped", "neutral"]);
export const endedRed = (run) => run?.status === "completed" && !OK.has(run.conclusion);
// GitHub requires a result of the workflows in results.json; the gate of a group also waits for every other queue workflow.
const REQUIRED = new Set(Object.keys(results)), GROUP_REQUIRED = new Set([...REQUIRED, ...QUEUE_WORKFLOWS]);
export const groupRuns = (repo, sha) => (run) => run.head_sha === sha && queueRunScope(repo)(run);
export const headRuns = (repo, sha) => (run) => run.head_sha === sha && run.event === "pull_request" && run.head_repository?.full_name === repo;

// One unfinished required run of the commit, or null when it needs an evaluation now: a workflow did not end green, nothing
// required is unfinished, or the commit is old enough for the rules' own time limits, which no completion announces.
export function unfinishedRequired(runs, scope, now = Date.now()) {
  const latest = latestRuns(runs, scope, { keepCancelled: true });
  if (latest.some(endedRed)) return null;
  if (!latest.every((run) => now - Date.parse(run.created_at) < GROUP_WAIT_MS)) return null;
  // The end of a run deferred for a draft starts no gate job (merge-gates.yml), so nothing may wait for it.
  return latest.find((run) => run.status !== "completed" && run.display_title !== DRAFT_DEFERRED_TITLE
    && (run.event === "merge_group" ? GROUP_REQUIRED : REQUIRED).has(String(run.path).split("@")[0])) ?? null;
}
