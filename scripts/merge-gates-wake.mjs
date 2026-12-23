// SPDX-License-Identifier: MIT
import { appendFileSync, readFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { RateLimitError, RATE_WAKE_NOTICE, QUEUE_WAKE_NOTICE, PR_HANDOFF_NOTICE, WAKE_MAX_HOPS, isRateLimit, parseWakeNote, resetSeconds } from "./merge-gates/budget.mjs";

export const WAKE_SLACK_MS = 15_000;
export const GATES_PATH = ".github/workflows/merge-gates.yml";
const MAX_WAKE_WAIT_MS = 65 * 60_000;
const RECOVERY_POLL_MS = 30_000;
const MAX_RECOVERY_POLL_MS = 15 * 60_000;
const GATES_RUNS = "/actions/workflows/merge-gates.yml/runs";
const GATES_DISPATCH = "/actions/workflows/merge-gates.yml/dispatches";

// The trusted gate workflow gives lifecycle probes a distinct run name. A rerun
// keeps the original workflow_run payload, including a closed PR's linked number.
const cancelledLifecycle = (wr) => wr.conclusion === "cancelled" && wr.event === "workflow_run"
  && /^merge-gates PR head [0-9a-f]{40} lifecycle$/.test(wr.display_title ?? "") && wr.run_attempt < 3;

export function admitSource(wr, repo) {
  return Boolean(wr) && String(wr.path ?? "").split("@")[0] === GATES_PATH && wr.head_branch === "main"
    && wr.head_repository?.full_name === repo
    && (wr.conclusion === "failure" || cancelledLifecycle(wr) || (wr.conclusion === "success" && wr.event === "workflow_dispatch"
      && /^merge-gates recovery .* with PR batch$/.test(wr.display_title ?? "")))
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
    if (response.ok) {
      const text = await response.text();
      return text ? JSON.parse(text) : null;
    }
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

async function recoverySucceeded(gh, run, pause) {
  if (run.conclusion === "success") return true;
  if (!Number.isSafeInteger(run.id) || run.id < 1) return false;
  for (let elapsed = 0; elapsed < MAX_RECOVERY_POLL_MS; elapsed += RECOVERY_POLL_MS) {
    await pause(RECOVERY_POLL_MS);
    const current = await gh.get(`/actions/runs/${run.id}`);
    if (current?.conclusion) return current.conclusion === "success";
  }
  return false;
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
    if (cancelledLifecycle(wr)) {
      // Give a saturated publisher queue time to drain. Re-read the run so a
      // delayed or duplicate wake cannot consume another attempt.
      await (io.wait ?? wait)(60_000 * wr.run_attempt);
      const current = await gh.get(`/actions/runs/${runId}`);
      if (current?.id === wr.id && current.run_attempt === wr.run_attempt && admitSource(current, env.GITHUB_REPOSITORY) && cancelledLifecycle(current)) {
        await gh.post(`/actions/runs/${runId}/rerun`);
      }
      return [];
    }
    const { jobs = [] } = await gh.get(`/actions/runs/${runId}/attempts/${wr.run_attempt}/jobs?per_page=100`);
    if (wr.conclusion === "success") {
      const sweep = jobs.find((job) => job.name === "gates (sweep)" && job.conclusion === "success");
      if (!sweep) return [];
      const annotations = (await gh.get(`/check-runs/${sweep.id}/annotations?per_page=50`)) ?? [];
      const handoff = annotations.filter((a) => a?.message?.startsWith(PR_HANDOFF_NOTICE))
        .map((a) => parseWakeNote(a.message)).find((note) => note?.targets.some((target) => target.batch));
      if (!handoff) return [];
      await gh.post(GATES_DISPATCH, { ref: "main", inputs: { wake: String(handoff.hop) } });
      return handoff.targets;
    }
    const notes = [];
    for (const job of jobs.filter((j) => /^gates(?: \((?:event|sweep|pr)\))?$/.test(j.name) && j.conclusion === "failure")) {
      const annotations = (await gh.get(`/check-runs/${job.id}/annotations?per_page=50`)) ?? [];
      const note = annotations.filter((a) => [RATE_WAKE_NOTICE, QUEUE_WAKE_NOTICE].some((prefix) => a?.message?.startsWith(prefix)))
        .map((a) => parseWakeNote(a.message)).find(Boolean);
      if (note && note.hop < WAKE_MAX_HOPS) notes.push(note);
    }
    if (!notes.length) return [];
    const after = Math.max(...notes.map((note) => note.after ?? -Infinity));
    if (!Number.isFinite(after)) return defer(null);
    const resetAt = new Date(after).toISOString();
    const delay = after + WAKE_SLACK_MS - (io.now ?? Date.now)();
    if (delay > MAX_WAKE_WAIT_MS) return defer(resetAt);
    const pause = io.wait ?? wait;
    if (delay > 0) {
      console.log(`merge-gates-wake: holding run ${runId} until the API budget resets at ${resetAt}`);
      await pause(delay);
    }
    const hop = Math.max(...notes.map((note) => note.hop));
    const targets = notes.flatMap((note) => note.targets);
    const recovery = targets.find((t) => t.recovery && t.recovery !== "start")?.recovery ?? "start";
    const group = targets.find((t) => t.group_sha);
    const recoverPr = targets.some((t) => t.batch || t.pr || t.sha);
    const inputs = { queue_recovery: recovery, queue_reset: resetAt, wake: String(hop + 1), ...group,
      ...(recoverPr && { recover_pr: true }) };
    if (recovery === "start" && hop === 0) {
      const since = encodeURIComponent(new Date(after - 60_000).toISOString());
      const runs = await gh.get(`${GATES_RUNS}?branch=main&event=workflow_dispatch&created=>=${since}&per_page=100`);
      const title = `merge-gates recovery ${resetAt}`;
      const viable = (runs?.workflow_runs ?? []).filter((run) => !run.conclusion || run.conclusion === "success");
      if (viable.some((run) => run.display_title === `${title} with PR batch`)) return [];
      const existing = viable.find((run) => run.display_title === title);
      if (existing && !recoverPr) return [];
      if (existing && await recoverySucceeded(gh, existing, pause).catch(() => false)) {
        await gh.post(GATES_DISPATCH, { ref: "main", inputs: { wake: inputs.wake } });
        return targets;
      }
    }
    await gh.post(GATES_DISPATCH, { ref: "main", inputs });
    return targets;
  } catch (error) {
    if (!(error instanceof RateLimitError)) throw error;
    return defer(error.resetAt);
  }
}
if (import.meta.url === `file://${process.argv[1]}`) await main(process.env);
