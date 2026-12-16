// SPDX-License-Identifier: MIT
// Recover a failed or cancelled batch with a fresh snapshot. Rate limits supply a reset time.
// Older evaluations can still leave a target-specific wake note during rollout.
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
const BATCH = /^merge-gates batch(?: \(wake ([0-9]+)\))?$/;
const INTERRUPTED = new Set(["failure", "cancelled", "timed_out"]);

// The source run is the canonical gate: this repository's merge-gates.yml on main, a failed attempt. The receiving workflow always runs on
// main whatever ref the source ran on, so the source's own ref is checked here (and in the workflow's if:).
export function admitSource(wr, repo) {
  return Boolean(wr) && String(wr.path ?? "").split("@")[0] === GATES_PATH && wr.head_branch === "main"
    && (wr.conclusion === "failure" || (BATCH.test(wr.display_title) && INTERRUPTED.has(wr.conclusion)))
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
  if (!wr || String(wr.id) !== String(runId) || !admitSource(wr, repo)) { console.log(`merge-gates-wake: run ${runId} did not interrupt a main gate evaluation`); return []; }
  const gh = io.gh ?? client({ token: env.GH_TOKEN, repo, ...(env.GITHUB_API_URL ? { api: env.GITHUB_API_URL } : {}) });
  const batch = BATCH.exec(wr.display_title);
  const hop = Number(batch?.[1] ?? 0);
  if (batch && hop >= WAKE_MAX_HOPS) { console.log(`::warning::merge-gates batch ${runId} has exhausted its immediate retries`); return []; }
  if (batch && wr.conclusion === "cancelled") {
    // A cancelled pending job usually has a replacement. A newer pending batch or a finished
    // successful one covers this wake. Skipped workflow runs do not.
    const path = "/actions/workflows/merge-gates.yml/runs?branch=main&per_page=100";
    const runs = (await patient(() => gh.get(path), io)).workflow_runs ?? [];
    if (runs.some((r) => r.run_number > wr.run_number && BATCH.test(r.display_title)
      && (r.status === "pending" || r.conclusion === "success"))) return [];
  }
  const jobs = (await patient(() => gh.get(`/actions/runs/${runId}/attempts/${wr.run_attempt}/jobs?per_page=100`), io)).jobs ?? [];
  let note = null;
  for (const job of jobs.filter((j) => j.name === "gates" && j.conclusion === "failure")) {
    const annotations = (await patient(() => gh.get(`/check-runs/${job.id}/annotations?per_page=50`), io)) ?? [];
    note = annotations.map((a) => parseWakeNote(a?.message)).find(Boolean) ?? null;
    if (note) break;
  }
  if (batch) {
    if (note?.targets.some((target) => target.batch)) await (io.sleep ?? defaultSleep)(wakeDelay(note.after, (io.now ?? Date.now)()));
    await patient(() => gh.post("/actions/workflows/merge-gates.yml/dispatches", { ref: "main", inputs: { wake: String(hop + 1) } }), io);
    return [{ batch: true }];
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
