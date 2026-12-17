// SPDX-License-Identifier: MIT
// Recover interrupted PR batches and merge groups. Rate-limit notes supply the reset time and retry targets.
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
const BATCH = /^merge-gates batch(?: queue head ([0-9a-f]{40}))?(?: \(wake ([0-9]+)\))?$/;
const QUEUE_HEAD = /^merge-gates queue head ([0-9a-f]{40})(?: \(wake ([0-9]+)\))?$/;
const GROUP = /^merge-gates group ([0-9a-f]{40})(?: \(wake ([0-9]+)\))?$/;
const INTERRUPTED = new Set(["failure", "cancelled", "timed_out"]);

// The source run is the canonical gate: this repository's merge-gates.yml on main, a failed attempt. The receiving workflow always runs on
// main whatever ref the source ran on, so the source's own ref is checked here (and in the workflow's if:).
export function admitSource(wr, repo) {
  return Boolean(wr) && String(wr.path ?? "").split("@")[0] === GATES_PATH && wr.head_branch === "main"
    && (wr.conclusion === "failure" || ((BATCH.test(wr.display_title) || QUEUE_HEAD.test(wr.display_title) || GROUP.test(wr.display_title)) && INTERRUPTED.has(wr.conclusion)))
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
  const group = GROUP.exec(wr.display_title);
  const queue = QUEUE_HEAD.exec(wr.display_title);
  const head = batch?.[1] ?? queue?.[1];
  const named = batch || group || queue;
  const hop = Number(batch?.[2] ?? group?.[2] ?? queue?.[2] ?? 0);
  if (named && hop >= WAKE_MAX_HOPS) { console.log(`::warning::merge-gates run ${runId} has exhausted its immediate retries`); return []; }
  let fallback = [];
  if (head) fallback.push({ queue_head: head });
  if (batch) fallback.push({ batch: true });
  if (group) fallback.push({ group_sha: group[1] });
  if (named && wr.conclusion === "cancelled") {
    const path = "/actions/workflows/merge-gates.yml/runs?branch=main&per_page=100";
    const runs = (await patient(() => gh.get(path), io)).workflow_runs ?? [];
    const newer = runs.filter((r) => r.run_number > wr.run_number && (r.status === "pending" || r.conclusion === "success"));
    fallback = fallback.filter((target) => !newer.some(({ display_title: title }) => {
      if (target.batch) return BATCH.test(title);
      if (target.group_sha) return GROUP.exec(title)?.[1] === target.group_sha;
      return (BATCH.exec(title)?.[1] ?? QUEUE_HEAD.exec(title)?.[1]) === target.queue_head;
    }));
    if (!fallback.length) return [];
  }
  const jobs = (await patient(() => gh.get(`/actions/runs/${runId}/attempts/${wr.run_attempt}/jobs?per_page=100`), io)).jobs ?? [];
  let note = null;
  for (const job of jobs.filter((j) => j.name === "gates" && j.conclusion === "failure")) {
    const annotations = (await patient(() => gh.get(`/check-runs/${job.id}/annotations?per_page=50`), io)) ?? [];
    note = annotations.map((a) => parseWakeNote(a?.message)).find(Boolean) ?? null;
    if (note) break;
  }
  const targets = note?.targets ?? fallback;
  if (!targets.length) { console.log(`merge-gates-wake: run ${runId} has no retry target`); return []; }
  const previousHop = named ? hop : note.hop;
  if (previousHop >= WAKE_MAX_HOPS) { console.log(`::warning title=merge-gates-wake::run ${runId}: ${previousHop} wakes already; not waking again`); return []; }
  if (note) {
    const wait = wakeDelay(note.after, (io.now ?? Date.now)());
    console.log(`merge-gates-wake: run ${runId}: waiting ${Math.round(wait / 1000)}s for the API budget, then re-evaluating ${JSON.stringify(targets)}`);
    await (io.sleep ?? defaultSleep)(wait);
  }
  for (const { batch: _batch, ...target } of targets) {
    await patient(() => gh.post("/actions/workflows/merge-gates.yml/dispatches", { ref: "main", inputs: { ...target, wake: String(previousHop + 1) } }), io);
  }
  return targets;
}
if (import.meta.url === `file://${process.argv[1]}`) await main(process.env);
