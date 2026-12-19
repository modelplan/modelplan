// SPDX-License-Identifier: MIT
import { appendFileSync, readFileSync } from "node:fs";
import { RateLimitError, WAKE_MAX_HOPS, isRateLimit, parseWakeNote, resetSeconds } from "./merge-gates/budget.mjs";

export const WAKE_SLACK_MS = 15_000;
export const GATES_PATH = ".github/workflows/merge-gates.yml";
const LIMIT_NOTE = "merge-gates: GitHub API rate limit exceeded.";

export function admitSource(wr, repo) {
  return Boolean(wr) && String(wr.path ?? "").split("@")[0] === GATES_PATH && wr.head_branch === "main"
    && wr.conclusion === "failure" && wr.head_repository?.full_name === repo
    && Number.isInteger(wr.run_attempt) && wr.run_attempt >= 1;
}

// The shared gate client retries some rate limits and server errors with a delay.
// Every request here makes a single attempt so recovery never waits on a runner.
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
    const message = `merge-gates-wake: run ${runId} deferred (API budget reset: ${resetAt ?? "unknown"}). The merge-gates schedule revisits live queue SHAs even if they already have a green status.`;
    console.log(message);
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, message + "\n");
    return [];
  };

  try {
    const { jobs = [] } = await gh.get(`/actions/runs/${runId}/attempts/${wr.run_attempt}/jobs?per_page=100`);
    for (const job of jobs.filter((j) => j.name === "gates" && j.conclusion === "failure")) {
      const annotations = (await gh.get(`/check-runs/${job.id}/annotations?per_page=50`)) ?? [];
      const note = annotations.filter((a) => a?.message?.startsWith(LIMIT_NOTE))
        .map((a) => parseWakeNote(a.message)).find(Boolean);
      if (!note) continue;
      if (note.hop >= WAKE_MAX_HOPS) return [];
      if (note.after == null || note.after + WAKE_SLACK_MS > (io.now ?? Date.now)()) {
        return defer(note.after == null ? null : new Date(note.after).toISOString());
      }
      for (const { batch: _batch, ...target } of note.targets) {
        await gh.post("/actions/workflows/merge-gates.yml/dispatches", { ref: "main", inputs: { ...target, wake: String(note.hop + 1) } });
      }
      return note.targets;
    }
    return [];
  } catch (error) {
    if (!(error instanceof RateLimitError)) throw error;
    return defer(error.resetAt);
  }
}
if (import.meta.url === `file://${process.argv[1]}`) await main(process.env);
