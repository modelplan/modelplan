// SPDX-License-Identifier: MIT
// Only the front of the Linux admission queue polls. The Mac job owns the
// lane lock and checks the head again after any wait inside that lane.
import { appendFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { group, LANE_READ_MS, MAC_PR_LANES, pickLane, readLanes } from "./lanes.mjs";

export const WAIT_MS = 75 * 60_000;
export const POLL_MS = 30_000;
export const HANDOFF_MS = 15_000;
const HANDOFF_POLL_MS = 3_000;
const ADMISSION = "Wait for a free Mac lane (Linux)";

async function get({ api, repo, token, fetch, timeout }, path) {
  const response = await fetch(`${api}/repos/${repo}/${path}`, {
    headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json" },
    signal: AbortSignal.timeout(timeout),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} reading ${path}`);
  return response.json();
}

async function stale(options) {
  const pr = await get(options, `pulls/${options.number}`);
  if (pr.state === "closed") return true;
  if (pr.state !== "open" || !pr.head?.sha || !pr.head.repo?.full_name) throw new Error("Incomplete PR response");
  return pr.head.sha !== options.sha || pr.head.repo.full_name !== options.repo;
}

const stopped = { stale: true, why: "PR closed, moved or superseded" };

// A completed admission can precede registration of mac / build. Look for
// that run in any lane, since Actions does not expose another job's outputs.
// Skip queued admissions and visible builds. Keep the lookup bounded even
// when many runs are active. No reservation survives a cancellation.
async function pendingHandoff(options, lanes, now) {
  const [active, queue] = await Promise.all([
    get(options, "actions/workflows/mac-compile-pr.yml/runs?status=in_progress&per_page=100"),
    group("mac-pr-admission", options),
  ]);
  const seen = new Set([Number(options.runId), ...[queue, ...lanes].flatMap(g => g.group_members.map(m => m.run_id))]);
  const candidates = active.workflow_runs.filter(run => !seen.has(run.id));
  if (active.total_count > 100 || candidates.length > 8) throw new Error("Incomplete handoff inventory");
  const pending = await Promise.all(candidates.map(async run => {
    const { jobs } = await get(options, `actions/runs/${run.id}/attempts/${run.run_attempt}/jobs`);
    return jobs.some(j => j.name === ADMISSION && j.conclusion === "success" &&
      Date.parse(j.completed_at) >= now - HANDOFF_MS) ? run.id : null;
  }));
  return pending.filter(Boolean);
}

async function fallback(options, why) {
  // Recheck even after a failed poll. Only a positive stale result stops
  // the call. The build has its own mandatory live check on API failure.
  try {
    if (await stale(options)) return stopped;
  } catch (error) {
    why += `; head unreadable: ${error.message}`;
  }
  const choice = await pickLane(options);
  return { lane: choice.lane, why: `${why}; fallback ${choice.why}` };
}

export async function admit({ api = "https://api.github.com", fetch = globalThis.fetch,
  now = Date.now, pause = sleep, log = console.log, ...input }) {
  const options = { ...input, api, fetch, timeout: LANE_READ_MS };
  const start = now();
  const deadline = start + WAIT_MS;
  let pending;
  try {
    while (now() < deadline) {
      const poll = now();
      const read = { ...options, timeout: Math.min(LANE_READ_MS, deadline - poll) };
      if (await stale(read)) return stopped;
      if (now() >= deadline) break;
      const lanes = await readLanes({ ...read, timeout: Math.min(LANE_READ_MS, deadline - now()) });
      if (now() >= deadline) break;
      if (pending === undefined) {
        try {
          pending = await pendingHandoff(read, lanes, now());
        } catch (error) {
          log(`Handoff unreadable: ${error.message}. Allowing time for registration.`);
          pending = [null];
        }
      }
      const remaining = start + HANDOFF_MS - now();
      if (pending.length && remaining > 0) {
        const registered = lanes.flatMap(g => g.group_members ?? []).map(m => m.run_id);
        pending = pending.filter(id => !registered.includes(id));
        if (pending.length) {
          log("Waiting for the preceding Mac job to register.");
          await pause(Math.min(HANDOFF_POLL_MS, remaining));
          continue;
        }
      }
      const free = MAC_PR_LANES.filter((_, i) => lanes[i].total_count === 0);
      if (free.length) return { lane: free[Number(options.runNumber) % free.length], why: "free at admission" };
      const wait = Math.min(deadline, poll + POLL_MS) - now();
      log(`All four lanes occupied. Checking again in ${Math.max(0, wait) / 1000}s.`);
      if (wait > 0) await pause(wait);
    }
  } catch (error) {
    return fallback(options, `Admission unreadable: ${error.message}`);
  }
  return fallback(options, "75-minute budget reached");
}

async function main() {
  const { PR, SHA, GITHUB_RUN_NUMBER, GITHUB_RUN_ID, GITHUB_REPOSITORY, GITHUB_TOKEN, GITHUB_API_URL,
    GITHUB_OUTPUT, GITHUB_STEP_SUMMARY } = process.env;
  const options = { number: PR, sha: SHA, runNumber: GITHUB_RUN_NUMBER, runId: GITHUB_RUN_ID,
    repo: GITHUB_REPOSITORY, token: GITHUB_TOKEN, api: GITHUB_API_URL, timeout: LANE_READ_MS };
  const { lane, stale, why } = process.argv[2] === "--fallback"
    ? await fallback(options, "Admission stopped") : await admit(options);
  const message = stale ? why : `Lane ${lane} (${why})`;
  console.log(message);
  if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY, message + "\n");
  appendFileSync(GITHUB_OUTPUT, `lane=${lane ?? ""}\nstale=${Boolean(stale)}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main().catch((error) => {
  console.log(`::warning::Admission failed: ${error.message.replace(/[\r\n]+/g, " ")}`);
  process.exitCode = 1;
});
