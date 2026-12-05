// SPDX-License-Identifier: MIT
// Dual-pool selector (owner 2026-12-02): a run uses the owner's Mac pool when it is online and idle, else the
// GitHub-hosted pool, instead of queueing for one pool while the other is free. Used by desktop.yml (gui-pool,
// GUI-native legs) and mac-compile.yml (plan, compile legs). Non-GUI test legs are hosted on purpose and do not use it.
//
//   node scripts/ci-pool/select.mjs
//   env: LABEL (runner label of the owner pool), OWNER_VALUE (output value for the owner pool), CAPACITY (runners
//   with that label; default 1 for GUI, 2 for compile), FORCE (owner value or hosted: a forced pool, e.g. MAC_CI_GUI_POOL), FALLBACK_MINUTES
//   (default 15), GITHUB_TOKEN (actions: read),
//   GITHUB_REPOSITORY, OWN_RUN_ID, GITHUB_OUTPUT. Never fails the job: any doubt keeps the owner pool (the previous default).
import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// -> { pool, reason }. jobs: Actions jobs of queued/in-progress runs ({status, labels, created_at, run_id}); runners:
// null (no runner token or unreadable) or the repository's runners ({status, busy, labels: [{name}]}).
function pick({ label, ownerValue = "owner", capacity = label === "modelplan-mac-gui" ? 1 : 2, force = "", fallbackMinutes = 15, now = Date.now(), jobs = [], runners = null, ownRunId = "" }) {
  if (force === "hosted" || force === ownerValue) return { pool: force, reason: "forced by MAC_CI_GUI_POOL / the dispatch input" };
  const mine = jobs.filter((j) => (j.labels ?? []).includes(label) && String(j.run_id) !== String(ownRunId));
  const queued = mine.filter((j) => j.status === "queued");
  const running = mine.filter((j) => j.status === "in_progress");
  const stale = queued.filter((j) => now - Date.parse(j.created_at) > fallbackMinutes * 60000);
  if (stale.length) return { pool: "hosted", down: true, reason: `${stale.length} job(s) waited over ${fallbackMinutes} min for ${label}: the pool is saturated or offline` };
  const known = (runners ?? []).filter((r) => (r.labels ?? []).some((l) => l.name === label));
  if (known.length) {
    const online = known.filter((r) => r.status === "online");
    if (!online.length) return { pool: "hosted", down: true, reason: `every ${label} runner is offline` };
    const idle = online.filter((r) => !r.busy).length - queued.length;
    return idle > 0 ? { pool: ownerValue, reason: `${idle} idle ${label} runner(s)` } : { pool: "hosted", reason: `no idle ${label} runner (${online.length} online)` };
  }
  const free = capacity - running.length - queued.length;
  return free > 0 ? { pool: ownerValue, reason: `${free} of ${capacity} ${label} slot(s) free by job count (no runner token)` } : { pool: "hosted", reason: `${running.length} running + ${queued.length} queued jobs fill ${capacity} ${label} slot(s)` };
}

// Hosted macOS GUI jobs (native-hosted-gui) of other runs that are running or queued: hosted Macs are shared with every
// other job of the repository. This count steers routing; workflow concurrency enforces the hard ceiling.
export const hostedGuiActive = (jobs, ownRunId = "") => jobs.filter((j) => /native-hosted-gui/.test(j.name ?? "") && (j.status === "queued" || j.status === "in_progress") && String(j.run_id) !== String(ownRunId)).length;

export function decide(o) {
  const r = pick(o);
  const { jobs = [], ownRunId = "", ownerValue = "owner", force = "" } = o;
  const hostedCap = o.hostedCap === 1 ? 1 : 2;
  if (o.label !== "modelplan-mac-gui" || r.pool !== "hosted" || force === "hosted") return r;
  const active = hostedGuiActive(jobs, ownRunId);
  if (active >= hostedCap) return { pool: ownerValue, capped: true, reason: `${active} hosted GUI job(s) already running or queued (cap ${hostedCap}); preferring the owner pool and waiting there (${r.reason})` };
  return r;
}

// Owner 2026-12-02: the merge-queue native-owner-gui leg may be deferred to the nightly main GUI run when the owner GUI
// Macs have started no GUI job for deferMinutes while GUI work waits (a queued GUI job older than that, or every runner
// offline with a runner token). A running GUI job, or one started inside the window, means the Macs work: the leg waits.
export function ownerDeferral({ label, deferMinutes = 30, now = Date.now(), jobs = [], runners = null, ownRunId = "" }) {
  const win = deferMinutes * 60000;
  const mine = jobs.filter((j) => (j.labels ?? []).includes(label) && String(j.run_id) !== String(ownRunId));
  const busy = mine.filter((j) => j.status === "in_progress" || (j.started_at && now - Date.parse(j.started_at) < win));
  if (busy.length) return { defer: false, reason: `a ${label} job started within ${deferMinutes} min: the Macs work, the leg waits` };
  const stale = mine.filter((j) => j.status === "queued" && now - Date.parse(j.created_at) >= win);
  if (stale.length) return { defer: true, reason: `${stale.length} ${label} job(s) queued for ${deferMinutes}+ min and none started in that time` };
  const known = (runners ?? []).filter((r) => (r.labels ?? []).some((l) => l.name === label));
  if (known.length && !known.some((r) => r.status === "online")) return { defer: true, reason: `every ${label} runner is offline and no job started for ${deferMinutes} min` };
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
export function ownerGuiNeeded(classes, manifest) {
  const sel = String(classes ?? "full");
  if (sel === "none") return false;
  if (!manifest?.packages || typeof manifest.packages !== "object") return true;
  const owner = Object.values(manifest.packages).flatMap((p) => p?.ownerGui ?? []);
  if (sel === "full" || !/^[A-Za-z_][A-Za-z0-9_]*(,[A-Za-z_][A-Za-z0-9_]*)*$/.test(sel)) return true;
  return sel.split(",").some((c) => owner.includes(c));
}

// #1436 (macrevc-1436-2, AUD-05): the Actions token cannot list org runners and job history cannot tell that a pool has
// gone offline since its last job. The non-GUI pool is therefore owner-first only on a fresh runner count that the
// coordinator publishes in the repository variable MAC_NONGUI_POOL_STATE ("<epoch seconds>:<online runner count>", written
// every few minutes by the same org-token script that lends the GUI Mac). Missing, malformed, stale (older than
// maxAgeMinutes) or zero means hosted. The count replaces the configured capacity, so job counts then decide what is free.
export function poolState({ value = "", now = Date.now(), maxAgeMinutes = 10 }) {
  const m = /^(\d{9,11}):(\d{1,3})$/.exec(String(value).trim());
  if (!m) return { online: 0, reason: "no MAC_NONGUI_POOL_STATE: the owner pool's runner availability is unknown" };
  const ageMin = (now - Number(m[1]) * 1000) / 60000;
  if (ageMin > maxAgeMinutes || ageMin < -2) return { online: 0, reason: `MAC_NONGUI_POOL_STATE is ${Math.round(ageMin)} min old (limit ${maxAgeMinutes}): availability unverified` };
  const online = Number(m[2]);
  return online > 0 ? { online, reason: `${online} owner runner(s) online ${Math.max(0, Math.round(ageMin))} min ago` } : { online: 0, reason: "the owner pool has no online runner" };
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

export async function readJobs(repo, token, { workflow, completedSince = null, lookbackDays = 35 } = {}) {
  const base = `https://api.github.com/repos/${repo}/actions`;
  const runs = new Map();
  const list = workflow ? `${base}/workflows/${workflow}/runs` : `${base}/runs`;
  for (const status of ["queued", "in_progress", "pending", "waiting", "requested"]) {
    const active = await readAll(`${list}?status=${status}`, "workflow_runs", token);
    for (const run of active) runs.set(run.id, run);
  }
  if (completedSince !== null) {
    // Runs may have queued before the outage window. Bound creation by the
    // Actions workflow lifetime, then check updated_at before loading jobs.
    const earliest = Math.floor(completedSince / 1000) - lookbackDays * 86400;
    const latest = Math.ceil(Date.now() / 1000);
    for (const event of ["merge_group", "workflow_dispatch", "schedule", "push"]) {
      const completed = await completedRuns(list, event, earliest, latest, token);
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

export async function main(env) {
  const label = env.LABEL, ownerValue = env.OWNER_VALUE || "owner";
  const opts = { label, ownerValue, capacity: Number(env.CAPACITY || (label === "modelplan-mac-gui" ? 1 : 2)), force: env.FORCE || "", fallbackMinutes: Number(env.FALLBACK_MINUTES || 15), ownRunId: env.OWN_RUN_ID || "", hostedCap: Number(env.HOSTED_CAP || 2), now: Date.now() };
  const forced = opts.force === "hosted" || opts.force === ownerValue;
  // #1436: the non-GUI pool (merge-queue transport, sequences, native-headless) is owner-first only when the caller says the
  // pinned route admits it (OWNER_ELIGIBLE) and the owner runner mode is on; any doubt, including a selector error, is hosted
  // there, because an owner job that no runner takes would sit in the queue. The older pools keep their owner default.
  const nonGui = label === "modelplan-mac-nongui";
  const canUseOwner = nonGui
    ? env.OWNER_ELIGIBLE === "true" && env.OWNER_RUNNER_MODE?.toLowerCase() === "self-hosted"
    : label !== "modelplan-mac-gui" || (env.OWNER_GUI_ELIGIBLE === "true" && env.OWNER_GUI_RUNNER_MODE?.toLowerCase() === "self-hosted");
  let result;
  try {
    if (forced) result = decide(opts);
    else if (!canUseOwner) result = { pool: "hosted", reason: "owner GUI admission is unavailable" };
    else {
      const state = nonGui ? poolState({ value: env.POOL_STATE, now: opts.now, maxAgeMinutes: Number(env.STATE_MAX_MINUTES || 10) }) : null;
      if (state && !state.online) result = { pool: "hosted", down: true, reason: state.reason };
      else {
        const jobs = await readJobs(env.GITHUB_REPOSITORY, env.GITHUB_TOKEN, nonGui ? {} : { workflow: label === "modelplan-compile" ? "mac-compile.yml" : "desktop.yml" });
        result = decide({ ...opts, ...(state ? { capacity: Math.min(opts.capacity, state.online) } : {}), jobs });
      }
    }
  } catch (e) {
    result = nonGui ? { pool: "hosted", reason: `selector error, using hosted: ${String(e.message).slice(0, 160)}` } : { pool: ownerValue, reason: `selector error, keeping the owner pool: ${String(e.message).slice(0, 160)}` };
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
      if (!partitionAligned && canUseOwner && !forced) {
        result = { pool: ownerValue, reason: "selected GUI partition differs from main or could not be verified" };
      }
    }
  }
  console.log(`pool=${result.pool} (${result.reason})`);
  const out = [`pool=${result.pool}`, `reason=${result.reason}`];
  const summary = [`GUI pool: ${result.pool} (${result.reason})`];
  if (env.GUI_CLASSES !== undefined) {
    out.push(`owner_admitted=${canUseOwner}`, `partition_aligned=${partitionAligned}`);
    const needed = ownerGuiNeeded(env.GUI_CLASSES, manifest);
    out.push(`owner_gui=${needed}`);
    summary.push(needed ? "native-owner-gui runs: ownerGui classes are in scope (selection: " + env.GUI_CLASSES + "); they run only on a self-hosted GUI Mac." : "native-owner-gui skipped: no ownerGui class in the selection (" + env.GUI_CLASSES + ").");
    out.push(`hosted_slot=${hostedSlot(opts.ownRunId, opts.force === "hosted", opts.hostedCap)}`);
    let deferred = false;
    if (needed && result.pool === "hosted" && env.EVENT_NAME === "merge_group" && opts.force !== ownerValue) {
      try {
        const deferMinutes = Number(env.DEFER_MINUTES || 30);
        const jobs = await readJobs(env.GITHUB_REPOSITORY, env.GITHUB_TOKEN, { workflow: "desktop.yml", completedSince: opts.now - deferMinutes * 60000 });
        const d = ownerDeferral({ label, deferMinutes, jobs, ownRunId: opts.ownRunId, now: opts.now });
        if (d.defer && await mainSupportsDeferral(env.GITHUB_REPOSITORY, env.GITHUB_TOKEN)) { deferred = true; summary.push("**DEFERRED** native-owner-gui: " + d.reason + ". The nightly main GUI run runs the ownerGui classes; a nightly failure alerts with the deferred PRs."); }
        else summary.push("owner leg not deferred: " + (d.defer ? "main's gate cannot verify a deferral yet" : d.reason));
      } catch (e) { summary.push("owner leg not deferred (" + String(e.message).slice(0, 100) + ")"); }
    }
    out.push(`deferred=${deferred}`);
    if (needed && result.pool === "hosted" && result.down && !deferred) {
      const w = "ownerGui classes are in scope but the self-hosted GUI Macs look down or saturated: native-owner-gui keeps waiting for one (no silent skip). " + result.reason;
      console.log("::warning::" + w); summary.push("**WARNING** " + w);
    }
  }
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, out.join("\n") + "\n");
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, summary.join("\n\n") + "\n");
  return result;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main(process.env);
