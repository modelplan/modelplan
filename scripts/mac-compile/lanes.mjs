// SPDX-License-Identifier: MIT
// #3163: the lane of each last digit of a pull request number (docs/mac-ci.md), and the four lanes themselves. The digit
// decides only when GitHub cannot say which lane is free.
const DIGIT_LANES = ["0-3", "0-3", "2-3", "2-3", "4-6", "4-6", "4-6", "7-9", "7-9", "7-9"].map((range) => `mac-pr-lane-${range}`);
export const MAC_PR_LANES = Object.freeze([...new Set(DIGIT_LANES)]);
export const LANE_READ_MS = 5000;

// How many runs and jobs hold or wait for a lane. GitHub answers 404 for a group that nothing holds or waits for.
export async function group(lane, { api, repo, token, fetch, timeout }) {
  const r = await fetch(`${api}/repos/${repo}/actions/concurrency_groups/${lane}`, {
    headers: { accept: "application/vnd.github+json", authorization: `Bearer ${token}`, "x-github-api-version": "2022-11-28", "user-agent": "modelplan-merge-gates" },
    signal: AbortSignal.timeout(timeout),
  });
  if (r.status === 404) return { total_count: 0, group_members: [] };
  if (!r.ok) throw new Error(`${lane}: HTTP ${r.status}`);
  const data = await r.json();
  const count = data?.total_count;
  if (!Number.isSafeInteger(count) || count < 0) throw new Error(`${lane}: no total_count`);
  return data;
}

export async function readLanes({ api = "https://api.github.com", repo, token, fetch = globalThis.fetch, timeout = LANE_READ_MS }) {
  return Promise.all(MAC_PR_LANES.map((lane) => group(lane, { api, repo, token, fetch, timeout })));
}

// The lane this run waits in: of the lanes with the fewest entries, the run number picks one. When any lane cannot be
// read, the lane of the last digit. It never throws. -> { lane, why }
export async function pickLane({ number, runNumber, api = "https://api.github.com", repo, token, fetch = globalThis.fetch, timeout = LANE_READ_MS }) {
  try {
    const counts = (await readLanes({ api, repo, token, fetch, timeout })).map(g => g.total_count);
    const least = Math.min(...counts);
    const tied = MAC_PR_LANES.filter((_, i) => counts[i] === least);
    return { lane: tied[(Number(runNumber) || 0) % tied.length], why: `entries: ${MAC_PR_LANES.map((lane, i) => `${lane} ${counts[i]}`).join(", ")}` };
  } catch (error) {
    return { lane: DIGIT_LANES[Number(number) % 10], why: `by the last digit, a lane could not be read: ${String(error?.message).replace(/[\r\n]+/g, " ")}` };
  }
}
