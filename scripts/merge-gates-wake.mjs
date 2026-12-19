// SPDX-License-Identifier: MIT
import { appendFileSync, readFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { RateLimitError, RATE_WAKE_NOTICE, QUEUE_WAKE_NOTICE, WAKE_MAX_HOPS, isRateLimit, parseWakeNote, resetSeconds } from "./merge-gates/budget.mjs";

export const WAKE_SLACK_MS = 15_000;
export const GATES_PATH = ".github/workflows/merge-gates.yml";
const MAX_WAKE_WAIT_MS = 65 * 60_000;
const GATES_RUNS = "/actions/workflows/merge-gates.yml/runs";
const GATES_DISPATCH = "/actions/workflows/merge-gates.yml/dispatches";

export function admitSource(wr, repo) {
  return Boolean(wr) && String(wr.path ?? "").split("@")[0] === GATES_PATH && wr.head_branch === "main"
    && wr.conclusion === "failure" && wr.head_repository?.full_name === repo
    && Number.isInteger(wr.run_attempt) && wr.run_attempt >= 1;
}

// The shared gate client retries some rate limits and server errors with a delay.
// Every request here makes a single attempt. Waiting for the gates App's reset
// is separate from this client's workflow-token budget.
function wakeClient(env) {
  const base = `${env.GITHUB_API_URL ?? "https://api.github.com"}/repos/${env.GITHUB_REPOSITORY}`;
  const headers = {
    accept: "application/vnd.github+json",
    authorization: `Bearer ${env.GH_TOKEN}`,
    "content-type": "application/json",
    "x-github-api-version": "2022-11-28",
  };
  async function request(method, path, body) {
    const response = await fetch(base + path, { method, headers, body: JSON.stringify(body) });
    if (response.ok) return response.status === 204 ? null : response.json();
    const now = Date.now();
    if (isRateLimit(response.status, response.headers, await response.text())) {
      const seconds = resetSeconds(response.headers, now);
      const resetAt = seconds == null ? null : new Date(now + seconds * 1000).toISOString();
      throw new RateLimitError(`${method} ${path}: HTTP ${response.status}`, resetAt);
    }
    throw new Error(`${method} ${path}: HTTP ${response.status}`);
  }
  return { get: (path) => request("GET", path), post: (path, body) => request("POST", path, body) };
}

export async function main(env, io = {}) {
  const runId = env.RUN_ID;
  if (!/^\d+$/.test(runId ?? "")) throw new Error("merge-gates-wake: invalid run id");
  const wr = io.event ?? (() => {
    try { return JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8")).workflow_run; }
    catch { return null; }
  })();
  if (!wr || String(wr.id) !== runId || !admitSource(wr, env.GITHUB_REPOSITORY)) return [];
  const gh = io.gh ?? wakeClient(env);
  const defer = (resetAt) => {
    const message = `merge-gates-wake: run ${runId} deferred (API budget reset: ${resetAt ?? "unknown"}).`;
    console.log(message);
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, message + "\n");
    return [];
  };

  try {
    const { jobs = [] } = await gh.get(`/actions/runs/${runId}/attempts/${wr.run_attempt}/jobs?per_page=100`);
    for (const job of jobs.filter((j) => /^gates(?: \((?:event|sweep|pr)\))?$/.test(j.name) && j.conclusion === "failure")) {
      const annotations = (await gh.get(`/check-runs/${job.id}/annotations?per_page=50`)) ?? [];
      const note = annotations.filter((a) => [RATE_WAKE_NOTICE, QUEUE_WAKE_NOTICE].some((prefix) => a?.message?.startsWith(prefix)))
        .map((a) => parseWakeNote(a.message)).find(Boolean);
      if (!note || note.hop >= WAKE_MAX_HOPS) continue;
      if (note.after == null) return defer(null);
      const resetAt = new Date(note.after).toISOString();
      const delay = note.after + WAKE_SLACK_MS - (io.now ?? Date.now)();
      if (delay > MAX_WAKE_WAIT_MS) return defer(resetAt);
      if (delay > 0) {
        console.log(`merge-gates-wake: holding run ${runId} until the API budget resets at ${resetAt}`);
        await (io.wait ?? wait)(delay);
      }
      const recovery = note.targets.find((t) => t.recovery)?.recovery ?? "start";
      const group = note.targets.find((t) => t.group_sha);
      const recoverPr = note.targets.some((t) => t.batch || t.pr || t.sha);
      const inputs = { queue_recovery: recovery, queue_reset: resetAt, wake: String(note.hop + 1), ...group,
        ...(recoverPr && { recover_pr: true }) };
      // The wake workflow serializes dispatch. A second failed run from the
      // same window reuses the first queue wake; continuations carry their order.
      if (recovery === "start" && note.hop === 0) {
        const since = encodeURIComponent(new Date(note.after - 60_000).toISOString());
        const runs = await gh.get(`${GATES_RUNS}?branch=main&event=workflow_dispatch&created=>=${since}&per_page=100`);
        const existing = runs?.workflow_runs?.find((run) => run.display_title === `merge-gates recovery ${resetAt}`
          && (!run.conclusion || run.conclusion === "success"));
        if (existing) {
          if (recoverPr && existing.conclusion === "success") await gh.post(GATES_DISPATCH, { ref: "main", inputs: { wake: inputs.wake } });
          return [];
        }
      }
      await gh.post(GATES_DISPATCH, { ref: "main", inputs });
      return note.targets;
    }
    return [];
  } catch (error) {
    if (!(error instanceof RateLimitError)) throw error;
    return defer(error.resetAt);
  }
}
if (import.meta.url === `file://${process.argv[1]}`) await main(process.env);
