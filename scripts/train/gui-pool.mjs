// SPDX-License-Identifier: MIT
// #2507: choose the runner of the train's two GUI legs (train-native, train-perf) before either is scheduled. GitHub keeps
// a self-hosted job queued for up to 24 hours, so a job sent to a dead Mac blocks the train; a job timeout cannot help.
//   - offline, unknown or stale health (over 90 s, scripts/ci-pool/select.mjs): hosted at once;
//   - healthy but occupied: wait up to five minutes, then hosted;
//   - hosted capacity full: still hosted, the job waits there.
// The snapshot is an Actions variable, fixed when this job starts, so it expires during the wait. A Mac that frees up later
// is chosen only on evidence at most 90 s old: the snapshot itself, or the GUI job that just succeeded on it.
//   node scripts/train/gui-pool.mjs
//   env: POOL_STATE, OWNER_GUI (MAC_CI_GUI), OWNER_GUI_RUNNER_MODE (MAC_CI_RUNNER_V2), CAPACITY, OWN_RUN_ID,
//   GITHUB_TOKEN (actions: read), GITHUB_REPOSITORY, GITHUB_OUTPUT. Any error selects hosted.
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { client } from "../merge-gates/github.mjs";
import { decide, poolUnavailable, readJobs } from "../ci-pool/select.mjs";

export const GUI_LABEL = "modelplan-mac-gui";
export const WAIT_MS = 5 * 60_000;
export const POLL_MS = 20_000;
const ACTIVE = new Set(["queued", "in_progress"]);

// readActive(): the jobs of active runs that can hold a GUI Mac; readJob(id): one job's current record.
export async function selectGuiPool({ admitted, health, capacity = 1, ownRunId = "", readActive, readJob, now = Date.now, pause = (ms) => new Promise((ok) => setTimeout(ok, ms)) }) {
  const hosted = (reason) => ({ pool: "hosted", reason });
  if (!admitted) return hosted("the owner GUI Macs are not admitted");
  const start = now();
  const unavailable = poolUnavailable({ label: GUI_LABEL, health, now: start });
  if (unavailable) return hosted(unavailable);
  const occupancy = async (state) => {
    const jobs = await readActive();
    const r = decide({ label: GUI_LABEL, ownerValue: "owner", capacity, health: state, jobs, ownRunId, now: now() });
    // "capped" prefers a busy owner pool over full hosted capacity. The train waits for a hosted Mac instead.
    const holders = jobs.filter((j) => (j.labels ?? []).includes(GUI_LABEL) && ACTIVE.has(j.status) && String(j.run_id) !== String(ownRunId));
    return { free: r.pool === "owner" && !r.capped, down: !!r.down, reason: r.reason, holders };
  };
  let seen = await occupancy(health);
  while (true) {
    if (seen.free) return { pool: "owner", reason: seen.reason };
    if (seen.down) return hosted(seen.reason);
    const left = WAIT_MS - (now() - start);
    if (left <= 0) return hosted("the GUI Macs stayed occupied for five minutes");
    await pause(Math.min(POLL_MS, left));
    const jobs = await Promise.all(seen.holders.map((j) => readJob(j.id)));
    if (jobs.filter((j) => ACTIVE.has(j.status)).length >= capacity) continue;
    const alive = jobs.filter((j) => j.conclusion === "success" && j.runner_name).map((j) => Math.floor(Date.parse(j.completed_at) / 1000) + ":1");
    const fresh = [health, ...alive].find((state) => !poolUnavailable({ label: GUI_LABEL, health: state, now: now() }));
    if (!fresh) return hosted("a GUI Mac may be free, but nothing from the last 90 seconds shows that it is online");
    seen = await occupancy(fresh);
  }
}

async function main(env) {
  const repo = env.GITHUB_REPOSITORY, gh = client({ token: env.GITHUB_TOKEN, repo });
  let result;
  try {
    result = await selectGuiPool({
      admitted: env.OWNER_GUI === "enabled" && env.OWNER_GUI_RUNNER_MODE === "self-hosted",
      health: env.POOL_STATE, capacity: Number(env.CAPACITY || 1), ownRunId: env.OWN_RUN_ID,
      // desktop.yml is the only other workflow that takes a GUI Mac; trains run one at a time.
      readActive: () => readJobs(repo, env.GITHUB_TOKEN, { workflow: "desktop.yml" }),
      readJob: (id) => gh.get("/actions/jobs/" + id),
    });
  } catch (e) {
    result = { pool: "hosted", reason: "pool discovery failed: " + String(e.message).slice(0, 160) };
  }
  const line = `Train GUI legs: ${result.pool} (${result.reason})`;
  console.log(line);
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `pool=${result.pool}\n`);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, line + "\n");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main(process.env);
