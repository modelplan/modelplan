// SPDX-License-Identifier: MIT
// #2430: the live state of the owner Mac pools, from GitHub's own runner inventory. The only code that ever holds
// RUNNER_INVENTORY_TOKEN (fine-grained, "Self-hosted runners: read"): runner-inventory.yml runs main's copy of this file in
// the main-only environment runner-inventory. The output carries counts per pool, never a runner name or token. For the
// compile seed slots it also carries the numeric runner IDs, which GitHub already shows on every job (#2259).
//   node scripts/ci-pool/inventory.mjs
//   env: RUNNER_INVENTORY_TOKEN, CREDENTIAL (invalid: prove the credential-failure fallback), GITHUB_OUTPUT,
//   WAIT_LABEL (#2507: while this pool is online but busy, read again for up to five minutes, then return the last read)
// Any failure is recorded as {at, error} and exits 0: the selector then treats every pool as unavailable.
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const API = "https://api.github.com/orgs/modelplan/actions/runner-groups/";
const MAC = ["self-hosted", "macOS", "ARM64"];
// The runner group that serves each pool and every label its jobs ask for (runs-on of trusted-mac.yml and mac-compile.yml).
export const POOLS = Object.freeze({
  "modelplan-mac-gui": { group: 3, labels: [...MAC, "modelplan-mac", "modelplan-mac-gui"] },
  "modelplan-mac-nongui": { group: 3, labels: [...MAC, "modelplan-mac-nongui"] },
  "modelplan-compile": { group: 5, labels: [...MAC, "modelplan-compile"] },
});

const SEED_SLOT = /^modelplan-compile-slot-\d+$/;

// -> { slot label: [runner ID] }: who would take that slot's seed job. A replaced runner can stay registered offline, so
// offline runners count only while no runner of the slot is online.
function seedSlots(runners) {
  const slots = {};
  for (const slot of new Set(runners.flatMap((r) => (r.labels ?? []).map((l) => l.name)).filter((name) => SEED_SLOT.test(name)))) {
    const holders = runners.filter((r) => r.labels?.some((l) => l.name === slot));
    const online = holders.filter((r) => r.status === "online");
    slots[slot] = (online.length ? online : holders).map((r) => r.id);
  }
  return slots;
}

async function groupRunners(group, { token, fetch }) {
  const runners = [];
  for (let page = 1; page <= 20; page++) {
    const r = await fetch(`${API}${group}/runners?per_page=100&page=${page}`, { signal: AbortSignal.timeout(20_000),
      headers: { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "modelplan-runner-inventory", authorization: `Bearer ${token}` } });
    if (!r.ok) throw new Error(`runner group ${group}: HTTP ${r.status}`);
    const data = await r.json();
    if (!Array.isArray(data?.runners) || !Number.isSafeInteger(data.total_count)) throw new Error(`runner group ${group}: invalid response`);
    runners.push(...data.runners);
    if (runners.length >= data.total_count) return runners;
    if (!data.runners.length) break;
  }
  throw new Error(`runner group ${group}: incomplete list`);
}

export async function readInventory({ token, fetch = globalThis.fetch, now = Date.now }) {
  const at = now(); // the start of the read, so its age is never understated
  if (!token) return { at, error: "no runner inventory credential" };
  try {
    const groups = new Map();
    for (const { group } of Object.values(POOLS)) if (!groups.has(group)) groups.set(group, await groupRunners(group, { token, fetch }));
    const pools = {};
    const members = ({ group, labels }) => groups.get(group).filter((r) => labels.every((want) => (r.labels ?? []).some((l) => l.name === want)));
    for (const [label, pool] of Object.entries(POOLS)) {
      const online = members(pool).filter((r) => r.status === "online");
      pools[label] = { online: online.length, idle: online.filter((r) => r.busy === false).length };
    }
    return { at, pools, seed_slots: seedSlots(members(POOLS["modelplan-compile"])) };
  } catch (e) {
    // Only this file's own messages are shown; a transport error could quote the request.
    return { at, error: /^runner group \d+: [\w ]+$/.test(e?.message) ? e.message : "runner inventory request failed" };
  }
}

export const WAIT_MS = 5 * 60_000;
export const POLL_MS = 30_000;
// Waits only for a pool that is online with every runner busy. An unavailable pool or a failed read returns at once.
export async function waitForIdle(label, { read, now = Date.now, pause = (ms) => new Promise((ok) => setTimeout(ok, ms)) }) {
  const start = now();
  while (true) {
    const inventory = await read(), pool = inventory.pools?.[label], left = WAIT_MS - (now() - start);
    if (!(pool?.online > 0 && pool.idle === 0) || left <= 0) return inventory;
    await pause(Math.min(POLL_MS, left));
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const env = process.env;
  const read = () => readInventory({ token: env.CREDENTIAL === "invalid" ? "invalid" : env.RUNNER_INVENTORY_TOKEN });
  const inventory = JSON.stringify(await (env.WAIT_LABEL ? waitForIdle(env.WAIT_LABEL, { read }) : read()));
  console.log(inventory);
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `inventory=${inventory}\n`);
}
