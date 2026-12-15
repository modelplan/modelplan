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
import { RateLimitError, WAKE_MAX_HOPS, parseWakeNote } from "./merge-gates/budget.mjs";
import { readFileSync } from "node:fs";

export const WAKE_SLACK_MS = 15_000;
export const WAKE_DEFAULT_MS = 5 * 60_000;
export const WAKE_MAX_MS = 65 * 60_000;
const defaultSleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

// How long to wait from `now`: until the budget reset plus slack, a default when the reset is unknown, never beyond the hourly window.
export function wakeDelay(after, now) {
  const ms = after == null ? WAKE_DEFAULT_MS : after + WAKE_SLACK_MS - now;
  return Math.min(Math.max(ms, WAKE_SLACK_MS), WAKE_MAX_MS);
}

export const GATES_PATH = ".github/workflows/merge-gates.yml";
const READ_TRIES = 3;

// The source run is the canonical gate: this repository's merge-gates.yml on main, a failed attempt. The receiving workflow always runs on
// main whatever ref the source ran on, so the source's own ref is checked here (and in the workflow's if:).
export function admitSource(wr, repo) {
  return Boolean(wr) && String(wr.path ?? "").split("@")[0] === GATES_PATH && wr.head_branch === "main" && wr.conclusion === "failure"
    && wr.head_repository?.full_name === repo && Number.isInteger(wr.run_attempt) && wr.run_attempt >= 1;
}

// A read that hits the rate limit waits for the reset and tries again (the wake can share the exhausted budget of the gate it serves).
async function patient(fn, io) {
  for (let i = 1; ; i++) {
    try { return await fn(); }
    catch (e) {
      if (!(e instanceof RateLimitError) || i >= READ_TRIES) throw e;
      const at = Date.parse(e.resetAt ?? "");
      await (io.sleep ?? defaultSleep)(wakeDelay(Number.isFinite(at) ? at : null, (io.now ?? Date.now)()));
    }
  }
}

export async function main(env, io = {}) {
  const runId = env.RUN_ID;
  if (!/^\d+$/.test(runId ?? "")) { console.log(`::error::merge-gates-wake: bad run id '${runId}'`); process.exit(1); }
  const repo = env.GITHUB_REPOSITORY;
  const wr = io.event ?? (() => { try { return JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8")).workflow_run; } catch { return null; } })();
  if (!wr || String(wr.id) !== String(runId) || !admitSource(wr, repo)) { console.log(`merge-gates-wake: run ${runId} is not a failed main merge-gates attempt: nothing to do`); return []; }
  const gh = io.gh ?? client({ token: env.GH_TOKEN, repo, ...(env.GITHUB_API_URL ? { api: env.GITHUB_API_URL } : {}) });
  const jobs = (await patient(() => gh.get(`/actions/runs/${runId}/attempts/${wr.run_attempt}/jobs?per_page=100`), io)).jobs ?? [];
  let note = null;
  for (const job of jobs.filter((j) => j.name === "gates" && j.conclusion === "failure")) {
    const annotations = (await patient(() => gh.get(`/check-runs/${job.id}/annotations?per_page=50`), io)) ?? [];
    note = annotations.map((a) => parseWakeNote(a?.message)).find(Boolean) ?? null;
    if (note) break;
  }
  if (!note) { console.log(`merge-gates-wake: run ${runId} has no wake note (not a rate-limited evaluation): nothing to do`); return []; }
  if (note.hop >= WAKE_MAX_HOPS) { console.log(`::warning title=merge-gates-wake::run ${runId}: ${note.hop} wakes already; not waking again`); return []; }
  const wait = wakeDelay(note.after, (io.now ?? Date.now)());
  console.log(`merge-gates-wake: run ${runId}: waiting ${Math.round(wait / 1000)}s for the API budget, then re-evaluating ${JSON.stringify(note.targets)}`);
  await (io.sleep ?? defaultSleep)(wait);
  for (const t of note.targets) await patient(() => gh.post("/actions/workflows/merge-gates.yml/dispatches", { ref: "main", inputs: { ...t, wake: String(note.hop + 1) } }), io);
  return note.targets;
}
if (import.meta.url === `file://${process.argv[1]}`) await main(process.env);
