// SPDX-License-Identifier: MIT
// Only the front of the Linux admission queue polls. The Mac job still owns
// the lane lock and checks the head again after any wait inside that lane.
import { appendFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { LANE_READ_MS, MAC_PR_LANES, readLanes } from "./lanes.mjs";

export const WAIT_MS = 60_000;
const POLL_MS = 10_000;

export async function admit({ number, sha, runNumber, repo, token, api = "https://api.github.com",
  fetch = globalThis.fetch, now = Date.now, pause = sleep, log = console.log }) {
  const deadline = now() + WAIT_MS;
  const timeout = () => Math.min(LANE_READ_MS, deadline - now());
  while (now() < deadline) {
    const response = await fetch(`${api}/repos/${repo}/pulls/${number}`, {
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(timeout()),
    });
    if (!response.ok) throw new Error(`PR read failed (HTTP ${response.status})`);
    const pr = await response.json();
    if (!pr.state || !pr.head?.sha || !pr.head.repo?.full_name) throw new Error("Incomplete PR response");
    if (pr.state !== "open" || pr.head.sha !== sha || pr.head.repo.full_name !== repo)
      return { stale: true, why: "PR closed, moved or superseded" };

    if (now() >= deadline) break;
    const counts = await readLanes({ api, repo, token, fetch, timeout: timeout() });
    const free = MAC_PR_LANES.filter((_, i) => counts[i] === 0);
    if (free.length) return { lane: free[Number(runNumber) % free.length], why: "free at admission" };
    const wait = Math.min(POLL_MS, deadline - now());
    if (wait <= 0) break;
    log(`All four lanes occupied. Checking again in ${wait / 1000}s.`);
    await pause(wait);
  }
  return { why: "no free lane within 60s" };
}

async function main() {
  const { PR, SHA, GITHUB_RUN_NUMBER, GITHUB_REPOSITORY, GITHUB_TOKEN, GITHUB_API_URL,
    GITHUB_OUTPUT, GITHUB_STEP_SUMMARY, FALLBACK } = process.env;
  const { lane, stale, why } = await admit({ number: PR, sha: SHA, runNumber: GITHUB_RUN_NUMBER,
    repo: GITHUB_REPOSITORY, token: GITHUB_TOKEN, api: GITHUB_API_URL });
  const message = stale ? why : `Lane ${lane || FALLBACK} (${why}${lane ? "" : ", using plan fallback"})`;
  console.log(message);
  if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY, message + "\n");
  appendFileSync(GITHUB_OUTPUT, `lane=${lane ?? ""}\nstale=${Boolean(stale)}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main().catch((error) => {
  console.log(`::warning::Admission failed, using plan fallback: ${error.message.replace(/[\r\n]+/g, " ")}`);
  process.exitCode = 1;
});
