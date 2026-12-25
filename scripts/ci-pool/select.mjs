// SPDX-License-Identifier: MIT
// Dual-pool selector (owner 2026-12-02): a run uses the owner's Mac pool when it is known online and idle, else the
// GitHub-hosted pool, instead of queueing for one pool while the other is free. Used by desktop.yml (gui-pool,
// GUI-native legs), mac-compile.yml (plan, compile legs), and nongui-pool.yml. Non-GUI test legs use repository-wide occupancy.
//
//   node scripts/ci-pool/select.mjs
//   env: LABEL (runner label of the owner pool), OWNER_VALUE (output value for the owner pool), CAPACITY (runners
//   with that label; default 1 for GUI and non-GUI, 2 for compile), FORCE (owner value or hosted: a forced pool, e.g. MAC_CI_GUI_POOL), FALLBACK_MINUTES
//   (default 15), GITHUB_TOKEN (actions: read),
//   GITHUB_REPOSITORY, OWN_RUN_ID, GITHUB_OUTPUT. A pool discovery failure selects hosted.
//   WAIT_JOB, WAIT_AFTER: wait mode (#3250, awaitOwnerStart); it writes late=true|false and picks nothing.
//   RUNNER_INVENTORY (JSON from inventory.mjs through runner-inventory.yml: counts per pool from GitHub's live runner
//   list). Missing, failed, malformed or over 90 s old: the pool is unavailable and work goes hosted (#2430).
//   PREVIEW=true prints what every pool's selector would pick and writes no output.
import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const COMPILE_LABEL = "modelplan-compile";
const NONGUI_LABEL = "modelplan-mac-nongui";
const GUI_LABEL = "modelplan-mac-gui";
export const INVENTORY_MAX_AGE_MS = 90_000;
// GitHub runs at most five hosted macOS jobs at once for this account; more wait for a slot.
export const HOSTED_MAC_LIMIT = 5;
export const HOSTED_MISS_MS = 60 * 60_000;
const NOT_ACQUIRED = "The job was not acquired by Runner of type hosted even after multiple attempts";
const hostedMac = (j) => (j.labels ?? []).some((l) => /^macos-/i.test(l)) && !(j.labels ?? []).some((l) => /^self-hosted$/i.test(l));

// Non-GUI work runs on GitHub-hosted Macs first. Why they are short right now, or null: every hosted slot is running a job, or
// GitHub reported in the last hour that a job of an active run never got one. annotated(id): the job's annotation messages.
export async function hostedShortage({ jobs, now = Date.now(), annotated }) {
  const running = jobs.filter((j) => j.status === "in_progress" && hostedMac(j)).length;
  if (running >= HOSTED_MAC_LIMIT) return `all ${HOSTED_MAC_LIMIT} hosted Mac slots are in use`;
  const missed = jobs.filter((j) => hostedMac(j) && j.status === "completed" && ["cancelled", "failure"].includes(j.conclusion) && !j.runner_name && !(j.steps ?? []).length
    && now - Date.parse(j.completed_at) >= 0 && now - Date.parse(j.completed_at) <= HOSTED_MISS_MS).slice(0, 5);
  for (const j of missed) if ((await annotated(j.id)).includes(NOT_ACQUIRED)) return `GitHub did not assign a hosted Mac to job ${j.id}`;
  return null;
}
const count = (n) => Number.isSafeInteger(n) && n >= 0;

// Why the owner pool cannot take work, or null when GitHub just listed an online runner for it. A pool without jobs may
// simply be off, so job counts never stand in for this.
export function poolUnavailable({ label, inventory = null, now = Date.now() }) {
  if (!inventory) return "no live runner inventory for this run";
  if (inventory.error) return `the runner inventory is unavailable: ${String(inventory.error).slice(0, 120)}`;
  if (!count(inventory.at)) return "the runner inventory is malformed";
  const age = now - inventory.at;
  if (age < 0) return "the runner inventory is dated in the future";
  if (age > INVENTORY_MAX_AGE_MS) return `the runner inventory is ${Math.round(age / 1000)} s old (limit ${INVENTORY_MAX_AGE_MS / 1000} s)`;
  const pool = inventory.pools?.[label];
  if (!count(pool?.online) || !count(pool.idle) || pool.idle > pool.online) return `the runner inventory has no valid entry for ${label}`;
  return pool.online ? null : `no ${label} runner is online with every required label`;
}

// For notices: "offline" only when a fresh, readable inventory lists no online runner; "unknown" when nothing proves either.
export function poolState({ label, inventory = null, now = Date.now() }) {
  if (!poolUnavailable({ label, inventory, now })) return "online";
  const age = now - inventory?.at;
  return !inventory?.error && age >= 0 && age <= INVENTORY_MAX_AGE_MS && inventory.pools?.[label]?.online === 0 ? "offline" : "unknown";
}

export function parseInventory(text) {
  if (!text) return null;
  try { return JSON.parse(text) ?? null; } catch { return { error: "malformed output" }; }
}
const QUEUE_STATUSES = ["queued", "pending", "waiting", "requested"];

// -> { pool, reason }. jobs: Actions jobs of active runs ({status, labels, created_at, started_at, run_id});
// inventory: { at, pools: { label: { online, idle } } } or { at, error }. Work needs an idle runner in the inventory and a
// slot under the configured capacity; queued jobs reserve both.
function pick({ label, ownerValue = "owner", capacity = label === "modelplan-mac-gui" || label === NONGUI_LABEL ? 1 : 2, force = "", fallbackMinutes = 15, now = Date.now(), jobs = [], inventory = null, shortage = null, ownRunId = "" }) {
  if (force === "hosted" || force === ownerValue) return { pool: force, reason: "forced by the maintenance dispatch input or MAC_CI_GUI_POOL=hosted" };
  const unavailable = poolUnavailable({ label, inventory, now });
  if (unavailable) return { pool: "hosted", down: true, reason: unavailable };
  // A per-runner seed renewal stops for owner PR work (seed-renew.mjs), so queued or running it takes no capacity:
  // counting it would send the PR to hosted, and no owner compile would then exist for the seed to yield to.
  const mine = jobs.filter((j) => (j.labels ?? []).includes(label) && String(j.run_id) !== String(ownRunId) &&
    !(j.labels ?? []).some((l) => l.startsWith("modelplan-compile-slot-")));
  const reserveWaiting = label === COMPILE_LABEL || label === NONGUI_LABEL;
  // Compile and non-GUI jobs reserve capacity while waiting for a runner.
  const queued = mine.filter((j) => reserveWaiting ? QUEUE_STATUSES.includes(j.status) : j.status === "queued");
  const running = mine.filter((j) => j.status === "in_progress");
  const stale = queued.filter((j) => now - Date.parse(reserveWaiting ? (j.created_at ?? j.started_at) : j.created_at) > fallbackMinutes * 60000);
  const { online, idle } = inventory.pools[label];
  if (stale.length) {
    // Busy is not offline (#2751): the inventory just listed an online runner. The queue is old because every runner has work,
    // or, with an idle runner and no running job, because the pool does not take its jobs. Only the second needs maintenance.
    const stalled = idle > 0 && !running.length;
    return { pool: "hosted", down: stalled, reason: `${stale.length} job(s) waited over ${fallbackMinutes} min for ${label}: ` + (stalled
      ? `the pool takes no work although ${idle} of ${online} online runner(s) are idle` : `the pool is occupied, not offline (${idle} of ${online} online runner(s) idle, ${running.length} running jobs)`) };
  }
  const free = Math.min(idle - queued.length, capacity - running.length - queued.length);
  if (free > 0 && label === NONGUI_LABEL && !shortage) return { pool: "hosted", reason: "GitHub-hosted first: no confirmed shortage of hosted Macs" };
  return free > 0 ? { pool: ownerValue, reason: `${free} ${label} slot(s) free (${idle} of ${online} online runner(s) idle)${shortage ? "; " + shortage : ""}` }
    : { pool: "hosted", reason: `${label} is occupied: ${idle} of ${online} online runner(s) idle, ${running.length} running + ${queued.length} queued jobs, capacity ${capacity}` };
}

// An online but busy owner Mac is never selected, whatever the hosted load or the GUI partition (#2430): the work waits hosted.
export const decide = pick;

// Owner 2026-12-02: the merge-queue native-owner-gui leg may be deferred to the nightly main GUI run when the owner GUI
// Macs have started no GUI job for deferMinutes while GUI work waits (a queued GUI job older than that, or a
// fresh live inventory without an online runner). A running GUI job, or one started inside the window, means the Macs work: the leg waits.
export function ownerDeferral({ label, deferMinutes = 30, now = Date.now(), jobs = [], inventory = null, ownRunId = "" }) {
  const win = deferMinutes * 60000;
  const mine = jobs.filter((j) => (j.labels ?? []).includes(label) && String(j.run_id) !== String(ownRunId));
  const busy = mine.filter((j) => j.status === "in_progress" || (j.started_at && now - Date.parse(j.started_at) < win));
  if (busy.length) return { defer: false, reason: `a ${label} job started within ${deferMinutes} min: the Macs work, the leg waits` };
  const stale = mine.filter((j) => j.status === "queued" && now - Date.parse(j.created_at) >= win);
  if (stale.length) return { defer: true, reason: `${stale.length} ${label} job(s) queued for ${deferMinutes}+ min and none started in that time` };
  // Only a readable, fresh inventory proves an outage; a failed read says nothing about the Macs.
  const fresh = !inventory?.error && now - inventory?.at >= 0 && now - inventory?.at <= INVENTORY_MAX_AGE_MS;
  if (fresh && inventory.pools?.[label]?.online === 0) return { defer: true, reason: `every ${label} runner is offline and no job started for ${deferMinutes} min` };
  return { defer: false, reason: "no evidence that the GUI Macs are down: the leg waits" };
}

// Main's gate must be able to verify a deferral before any run defers (the D488 rollout rule).
export const OWNER_DEFER_MARKER = 'export const GUI_OWNER_DEFER_MARKER = "D530-v1";';
export async function mainSupportsDeferral(repo, token) {
  const blob = await api(`https://api.github.com/repos/${repo}/contents/scripts/merge-gates/rules.mjs?ref=main`, token);
  return Buffer.from(String(blob?.content ?? ""), "base64").toString("utf8").split("\n").includes(OWNER_DEFER_MARKER);
}

// Whether native-owner-gui has work: gui-scope's class selection ("full", "none" or comma-separated class names)
// against the ownerGui classes of native-test-partition.json (the classes that cannot finish on a hosted Mac). A full
// selection (merge queue, nightly, main) always has; an unreadable manifest or selection counts as needed.
// hostedGuiLeg "disabled" stands only in manifests older than #3053, whose hosted leg ran nothing. A branch may still carry one.
export function hostedGuiDisabled(manifest) { return manifest?.hostedGuiLeg === "disabled"; }
export function ownerGuiNeeded(classes, manifest) {
  const sel = String(classes ?? "full");
  if (sel === "none") return false;
  if (!manifest?.packages || typeof manifest.packages !== "object") return true;
  // Hosted GUI leg disabled (an older manifest): the owner leg carries every GUI class, so any selection needs it.
  if (hostedGuiDisabled(manifest)) return true;
  const owner = Object.values(manifest.packages).flatMap((p) => p?.ownerGui ?? []);
  if (sel === "full" || !/^[A-Za-z_][A-Za-z0-9_]*(,[A-Za-z_][A-Za-z0-9_]*)*$/.test(sel)) return true;
  return sel.split(",").some((c) => owner.includes(c));
}

async function api(path, token) {
  const r = await fetch(path, { headers: { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "modelplan-pool-select", authorization: `Bearer ${token}` } });
  if (!r.ok) throw new Error(`GET ${path}: HTTP ${r.status}`);
  return r.json();
}

class SearchLimit extends Error {}

async function readAll(url, key, token) {
  const records = [];
  for (let page = 1; page <= 10; page++) {
    const data = await api(`${url}&per_page=100&page=${page}`, token);
    if (!Array.isArray(data[key])) throw new Error(`invalid ${key} response`);
    records.push(...data[key]);
    // Filtered Actions searches cap results at 1,000 even when total_count is greater.
    if (data.total_count >= 1000 || records.length >= 1000) throw new SearchLimit(`incomplete ${key} evidence (search limit)`);
    if (records.length >= data.total_count || (data.total_count == null && data[key].length < 100)) return records;
  }
  throw new Error(`incomplete ${key} evidence`);
}

async function completedRuns(list, event, fromSecond, toSecond, token) {
  const from = new Date(fromSecond * 1000).toISOString();
  const to = new Date(toSecond * 1000).toISOString();
  try {
    return await readAll(`${list}?status=completed&event=${event}&created=${encodeURIComponent(from + ".." + to)}`, "workflow_runs", token);
  } catch (error) {
    if (!(error instanceof SearchLimit) || fromSecond >= toSecond) throw error;
    const middle = Math.floor((fromSecond + toSecond) / 2);
    const newer = await completedRuns(list, event, middle + 1, toSecond, token);
    const older = await completedRuns(list, event, fromSecond, middle, token);
    return [...newer, ...older];
  }
}

// queueWorkflow: a workflow whose merge_group runs also hold these jobs (ci.yml calls desktop.yml there, #2312).
export async function readJobs(repo, token, { workflow, queueWorkflow, completedSince = null } = {}) {
  const base = `https://api.github.com/repos/${repo}/actions`;
  const runs = new Map();
  const list = workflow ? `${base}/workflows/${workflow}/runs` : `${base}/runs`;
  const queueList = queueWorkflow && `${base}/workflows/${queueWorkflow}/runs`;
  // One read per status is not a snapshot (#2264). in_progress is read on both sides of the waiting states, so a run that
  // starts, or goes back to waiting, between two reads is still listed. The map keeps one entry per run.
  for (const status of ["in_progress", ...QUEUE_STATUSES, "in_progress"]) {
    const active = await readAll(`${list}?status=${status}`, "workflow_runs", token);
    for (const run of active) runs.set(run.id, run);
    if (queueList) for (const run of await readAll(`${queueList}?status=${status}&event=merge_group`, "workflow_runs", token)) runs.set(run.id, run);
  }
  if (completedSince !== null) {
    // Runs may have queued before the outage window. Bound creation by the
    // Actions workflow lifetime, then check updated_at before loading jobs.
    const earliest = Math.floor(completedSince / 1000) - 35 * 86400;
    const latest = Math.ceil(Date.now() / 1000);
    const sources = ["merge_group", "workflow_dispatch", "schedule", "push"].map((event) => [list, event]);
    if (queueList) sources.push([queueList, "merge_group"]);
    for (const [source, event] of sources) {
      const completed = await completedRuns(source, event, earliest, latest, token);
      for (const run of completed) {
        const updated = Date.parse(run.updated_at);
        if (!Number.isFinite(updated)) throw new Error("completed run has no update timestamp");
        if (updated >= completedSince) runs.set(run.id, run);
      }
    }
  }
  const jobs = [];
  for (const run of runs.values()) {
    const records = await readAll(`${base}/runs/${run.id}/jobs?filter=latest`, "jobs", token);
    jobs.push(...records);
  }
  return jobs;
}

export function hostedSlot(runId, forced, cap = 2) {
  if (forced) return `forced-${runId}`;
  const slots = cap === 1 ? 1n : 2n;
  return String(BigInt(/^\d+$/.test(runId) ? runId : "0") % slots);
}

// #3250: the choice is made once, so the chosen owner leg has a limit after it too. Waits until the leg's job has started,
// or until LATE_MINUTES after the picking job ended. late only when the job is then listed and no runner has it: a job
// that was not read is never taken back.
export const LATE_MINUTES = 10;
export async function awaitOwnerStart({ read, picker, job, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), pollMs = 30_000 }) {
  let chosen = now(), unread = 0;
  for (;;) {
    let found = null;
    try {
      const jobs = await read();
      const ended = Date.parse(jobs.find((j) => j.name === picker)?.completed_at);
      if (Number.isFinite(ended)) chosen = ended;
      found = jobs.find((j) => j.name === job) ?? null;
    } catch (e) { console.log(`jobs unreadable: ${String(e.message).slice(0, 160)}`); }
    if (found && !QUEUE_STATUSES.includes(found.status)) return { late: false, reason: `${job} is ${found.status}` };
    if (now() - chosen >= LATE_MINUTES * 60_000) {
      if (found) return { late: true, reason: `no runner took ${job} within ${LATE_MINUTES} min of the pool choice` };
      if (++unread >= 4) return { late: false, reason: `${job} could not be read: it keeps waiting` };
    }
    await sleep(pollMs);
  }
}

export async function waitMain(env) {
  const url = `https://api.github.com/repos/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}/attempts/${env.GITHUB_RUN_ATTEMPT}/jobs?filter=latest`;
  const r = await awaitOwnerStart({ read: () => readAll(url, "jobs", env.GITHUB_TOKEN), picker: env.WAIT_AFTER, job: env.WAIT_JOB });
  console.log(`late=${r.late} (${r.reason})`);
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `late=${r.late}\n`);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `Owner job: ${r.reason}.\n`);
  return r;
}

export async function main(env) {
  const label = env.LABEL, ownerValue = env.OWNER_VALUE || "owner";
  const opts = { label, ownerValue, capacity: Number(env.CAPACITY || (label === "modelplan-mac-gui" || label === NONGUI_LABEL ? 1 : 2)), force: env.FORCE || "", fallbackMinutes: Number(env.FALLBACK_MINUTES || 15), ownRunId: env.OWN_RUN_ID || "", inventory: parseInventory(env.RUNNER_INVENTORY), now: Date.now() };
  const forced = opts.force === "hosted" || opts.force === ownerValue;
  const canUseOwner = label !== "modelplan-mac-gui" ||
    (env.OWNER_GUI_ELIGIBLE === "true" && env.OWNER_GUI_RUNNER_MODE?.toLowerCase() === "self-hosted");
  let result;
  try {
    if (forced) result = decide(opts);
    else if (!canUseOwner) result = { pool: "hosted", reason: "owner GUI admission is unavailable" };
    else if (label === NONGUI_LABEL && env.OWNER_NONGUI_RUNNER_MODE !== undefined &&
             env.OWNER_NONGUI_RUNNER_MODE.toLowerCase() !== "self-hosted") {
      result = { pool: "hosted", reason: "owner non-GUI admission is unavailable" };
    } else if (poolUnavailable(opts)) {
      result = decide(opts); // hosted whatever the occupancy: no Actions read
    } else {
      const jobs = await readJobs(env.GITHUB_REPOSITORY, env.GITHUB_TOKEN, label === NONGUI_LABEL ? {} : label === COMPILE_LABEL ? { workflow: "mac-compile.yml" } : { workflow: "desktop.yml", queueWorkflow: "ci.yml" });
      const shortage = label !== NONGUI_LABEL ? null : await hostedShortage({ jobs, annotated: async (id) =>
        (await api(`https://api.github.com/repos/${env.GITHUB_REPOSITORY}/check-runs/${id}/annotations`, env.GITHUB_TOKEN)).map((a) => a?.message ?? "") });
      result = decide({ ...opts, jobs, shortage, now: Date.now() }); // the inventory can expire during the reads
    }
  } catch (e) {
    result = { pool: "hosted", reason: `pool discovery failed, selecting hosted: ${String(e.message).slice(0, 160)}` };
  }
  let manifest = null, partitionAligned = true;
  if (env.GUI_CLASSES !== undefined) {
    try { manifest = JSON.parse(readFileSync(env.PARTITION_MANIFEST || "desktop/native/tools/ci/native-test-partition.json", "utf8")); } catch { /* unreadable: owner leg needed */ }
    if (result.pool === "hosted" && env.EVENT_NAME === "workflow_dispatch" && /^[A-Za-z_][A-Za-z0-9_]*(,[A-Za-z_][A-Za-z0-9_]*)*$/.test(env.GUI_CLASSES) && !["full", "none"].includes(env.GUI_CLASSES)) {
      try {
        const blob = await api(`https://api.github.com/repos/${env.GITHUB_REPOSITORY}/contents/desktop/native/tools/ci/native-test-partition.json?ref=main`, env.GITHUB_TOKEN);
        const baseline = JSON.parse(Buffer.from(blob.content, "base64").toString("utf8"));
        partitionAligned = !!manifest?.packages && !!baseline?.packages &&
          env.GUI_CLASSES.split(",").every((name) => ownerGuiNeeded(name, manifest) === ownerGuiNeeded(name, baseline));
      } catch { partitionAligned = false; }
      // A mismatch never moves the run to an owner Mac that is not idle: gui-owner-unavailable then fails it with the reason.
    }
  }
  console.log(`pool=${result.pool} (${result.reason})`);
  const out = [`pool=${result.pool}`, `reason=${result.reason}`];
  const summary = [`${label === NONGUI_LABEL ? "Non-GUI" : label === COMPILE_LABEL ? "Compile" : "GUI"} pool: ${result.pool} (${result.reason})`];
  if (env.GUI_CLASSES !== undefined) {
    out.push(`owner_admitted=${canUseOwner}`, `partition_aligned=${partitionAligned}`);
    // #3053: a gui_pool=hosted-only dispatch runs the hosted share alone and starts no owner Mac. The merge gate still asks such
    // a run for the owner leg whenever its record names an ownerGui class (rules.mjs prGuiState), so it proves none of them.
    const hostedOnly = env.HOSTED_ONLY === "true" && env.EVENT_NAME === "workflow_dispatch" && opts.force === "hosted";
    const needed = !hostedOnly && ownerGuiNeeded(env.GUI_CLASSES, manifest);
    out.push(`owner_gui=${needed}`);
    summary.push(hostedOnly ? "native-owner-gui NOT RUN: a hosted-only dispatch starts no owner Mac, so this run proves no ownerGui class." : needed ? "native-owner-gui runs: ownerGui classes are in scope (selection: " + env.GUI_CLASSES + "); they run only on a self-hosted GUI Mac." : "native-owner-gui skipped: no ownerGui class in the selection (" + env.GUI_CLASSES + ").");
    out.push(`hosted_slot=${hostedSlot(opts.ownRunId, opts.force === "hosted", Number(env.HOSTED_CAP || 2))}`);
    let deferred = false;
    // Hosted GUI leg disabled (an older manifest): the owner leg is the only GUI coverage, so it is never deferred to the nightly run.
    if (needed && result.pool === "hosted" && env.EVENT_NAME === "merge_group" && opts.force !== ownerValue && !hostedGuiDisabled(manifest)) {
      try {
        const deferMinutes = Number(env.DEFER_MINUTES || 30);
        const jobs = await readJobs(env.GITHUB_REPOSITORY, env.GITHUB_TOKEN, { workflow: "desktop.yml", queueWorkflow: "ci.yml", completedSince: opts.now - deferMinutes * 60000 });
        const d = ownerDeferral({ label, deferMinutes, jobs, inventory: opts.inventory, ownRunId: opts.ownRunId, now: Date.now() });
        if (d.defer && await mainSupportsDeferral(env.GITHUB_REPOSITORY, env.GITHUB_TOKEN)) { deferred = true; summary.push("**DEFERRED** native-owner-gui: " + d.reason + ". The nightly main GUI run runs the ownerGui classes; a nightly failure alerts with the deferred PRs."); }
        else summary.push("owner leg not deferred: " + (d.defer ? "main's gate cannot verify a deferral yet" : d.reason));
      } catch (e) { summary.push("owner leg not deferred (" + String(e.message).slice(0, 100) + ")"); }
    }
    out.push(`deferred=${deferred}`);
    // #2507: a required owner leg must not queue without a limit on Macs that the live inventory shows to be gone. The
    // nightly run also needs that proof while the switch is on: no inventory at all means not measured. With the switch off,
    // and in the merge queue, no inventory is read and the leg waits as before.
    const gone = needed && !deferred && result.pool === "hosted" && (opts.inventory || (env.EVENT_NAME === "schedule" && env.INVENTORY_SWITCH?.toLowerCase() === "on")) ? poolUnavailable({ ...opts, now: Date.now() }) : null;
    out.push(`owner_gone=${!!gone}`);
    if (gone) summary.push("**NOT MEASURED ON OWNER HARDWARE** " + gone + ". native-owner-gui is not queued; gui-owner-unavailable fails this run.");
    if (needed && result.pool === "hosted" && result.down && !deferred && !gone) {
      const w = "ownerGui classes are in scope but the self-hosted GUI Macs look down: native-owner-gui keeps waiting for one (no silent skip). " + result.reason;
      console.log("::warning::" + w); summary.push("**WARNING** " + w);
    }
  }
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, out.join("\n") + "\n");
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, summary.join("\n\n") + "\n");
  return result;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  if (process.env.WAIT_JOB) await waitMain(process.env);
  else if (process.env.PREVIEW !== "true") await main(process.env);
  else for (const LABEL of [GUI_LABEL, NONGUI_LABEL, COMPILE_LABEL]) {
    const { GITHUB_OUTPUT, ...env } = process.env;
    process.stdout.write(LABEL + ": ");
    await main({ ...env, LABEL });
  }
}
