// SPDX-License-Identifier: MIT
// merge-gates-wake.yml: a merge-gates evaluation that ran out of GitHub API budget (HTTP 403 rate limit) posted nothing, and nothing else
// re-evaluates a head whose last required workflow already finished (the 2026-12-05 queue head #1446 stayed "pending: group running" for an
// hour: its final evaluation was rate limited, and GitHub never fired the scheduled sweep). The failed run's annotation carries a wake note
// (budget.mjs wakeNote: when the budget is back and which group or PR it was evaluating); this waits for that time and dispatches the same
// evaluation once. A wake that is rate limited again fails the same way and wakes again after the next reset.
//
// Trust boundary: main's scripts only; the failed run and its annotations are read through the API as data; the only write is a
// merge-gates.yml workflow_dispatch on main with a validated group sha or PR number.
import { client } from "./merge-gates/github.mjs";
import { parseWakeNote } from "./merge-gates/budget.mjs";

export const WAKE_SLACK_MS = 15_000;
export const WAKE_DEFAULT_MS = 5 * 60_000;
export const WAKE_MAX_MS = 65 * 60_000;
const defaultSleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

// How long to wait from `now`: until the budget reset plus slack, a default when the reset is unknown, never beyond the hourly window.
export function wakeDelay(after, now) {
  const ms = after == null ? WAKE_DEFAULT_MS : after + WAKE_SLACK_MS - now;
  return Math.min(Math.max(ms, WAKE_SLACK_MS), WAKE_MAX_MS);
}

export async function main(env, io = {}) {
  const runId = env.RUN_ID;
  if (!/^\d+$/.test(runId ?? "")) { console.log(`::error::merge-gates-wake: bad run id '${runId}'`); process.exit(1); }
  const gh = io.gh ?? client({ token: env.GH_TOKEN, repo: env.GITHUB_REPOSITORY, ...(env.GITHUB_API_URL ? { api: env.GITHUB_API_URL } : {}) });
  const jobs = (await gh.get(`/actions/runs/${runId}/jobs?per_page=100`)).jobs ?? [];
  let note = null;
  for (const job of jobs.filter((j) => j.conclusion === "failure")) {
    const annotations = (await gh.get(`/check-runs/${job.id}/annotations?per_page=50`)) ?? [];
    note = annotations.map((a) => parseWakeNote(a?.message)).find(Boolean) ?? null;
    if (note) break;
  }
  if (!note) { console.log(`merge-gates-wake: run ${runId} has no wake note (not a rate-limited evaluation): nothing to do`); return []; }
  const wait = wakeDelay(note.after, (io.now ?? Date.now)());
  console.log(`merge-gates-wake: run ${runId}: waiting ${Math.round(wait / 1000)}s for the API budget, then re-evaluating ${JSON.stringify(note.targets)}`);
  await (io.sleep ?? defaultSleep)(wait);
  for (const inputs of note.targets) await gh.post("/actions/workflows/merge-gates.yml/dispatches", { ref: "main", inputs });
  return note.targets;
}
if (import.meta.url === `file://${process.argv[1]}`) await main(process.env);
