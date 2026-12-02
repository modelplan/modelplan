// SPDX-License-Identifier: MIT
// Dual-pool selector (owner 2026-12-02): a run uses the owner's Mac pool when it is online and idle, else the
// GitHub-hosted pool, instead of queueing for one pool while the other is free. Used by desktop.yml (gui-pool,
// GUI-native legs) and mac-compile.yml (plan, compile legs). Non-GUI test legs are hosted on purpose and do not use it.
//
//   node scripts/ci-pool/select.mjs
//   env: LABEL (runner label of the owner pool), OWNER_VALUE (output value for the owner pool), CAPACITY (runners
//   with that label, default 2), FORCE (owner value or hosted: a forced pool, e.g. MAC_CI_GUI_POOL), FALLBACK_MINUTES
//   (default 15), GITHUB_TOKEN (actions: read), RUNNERS_TOKEN (optional, Actions runners read: exact idle check),
//   GITHUB_REPOSITORY, OWN_RUN_ID, GITHUB_OUTPUT. Never fails the job: any doubt keeps the owner pool (the previous default).
import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// -> { pool, reason }. jobs: Actions jobs of queued/in-progress runs ({status, labels, created_at, run_id}); runners:
// null (no runner token or unreadable) or the repository's runners ({status, busy, labels: [{name}]}).
function pick({ label, ownerValue = "owner", capacity = 2, force = "", fallbackMinutes = 15, now = Date.now(), jobs = [], runners = null, ownRunId = "" }) {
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
// other job of the repository, so the GUI legs never take more than hostedCap of them at once.
export const hostedGuiActive = (jobs, ownRunId = "") => jobs.filter((j) => /native-hosted-gui/.test(j.name ?? "") && (j.status === "queued" || j.status === "in_progress") && String(j.run_id) !== String(ownRunId)).length;

export function decide(o) {
  const r = pick(o);
  const { hostedCap = 2, jobs = [], ownRunId = "", ownerValue = "owner", force = "" } = o;
  if (r.pool !== "hosted" || force === "hosted") return r;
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

async function api(path, token) {
  const r = await fetch(path, { headers: { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "modelplan-pool-select", authorization: `Bearer ${token}` } });
  if (!r.ok) throw new Error(`GET ${path}: HTTP ${r.status}`);
  return r.json();
}

export async function readJobs(repo, token) {
  const base = `https://api.github.com/repos/${repo}/actions`;
  const runs = [];
  for (const s of ["queued", "in_progress"]) runs.push(...(await api(`${base}/runs?status=${s}&per_page=50`, token)).workflow_runs);
  const jobs = [];
  for (const r of runs.slice(0, 80)) jobs.push(...(await api(`${base}/runs/${r.id}/jobs?filter=latest&per_page=100`, token)).jobs);
  return jobs;
}

async function main(env) {
  const label = env.LABEL, ownerValue = env.OWNER_VALUE || "owner";
  const opts = { label, ownerValue, capacity: Number(env.CAPACITY || 2), force: env.FORCE || "", fallbackMinutes: Number(env.FALLBACK_MINUTES || 15), ownRunId: env.OWN_RUN_ID || "", hostedCap: Number(env.HOSTED_CAP || 2) };
  let result, jobs = [], runners = null;
  try {
    const forced = opts.force === "hosted" || opts.force === ownerValue;
    if (forced && env.EVENT_NAME !== "merge_group") result = decide(opts);
    else {
      jobs = await readJobs(env.GITHUB_REPOSITORY, env.GITHUB_TOKEN);
      if (env.RUNNERS_TOKEN) { try { runners = (await api(`https://api.github.com/repos/${env.GITHUB_REPOSITORY}/actions/runners?per_page=100`, env.RUNNERS_TOKEN)).runners; } catch (e) { console.log(`runner list unreadable (${e.message}); using job counts`); } }
      result = decide({ ...opts, jobs, runners });
      if (forced) result = { ...result, pool: opts.force, reason: "forced by MAC_CI_GUI_POOL / the dispatch input", down: false };
    }
  } catch (e) { result = { pool: ownerValue, reason: `selector error, keeping the owner pool: ${String(e.message).slice(0, 160)}` }; }
  console.log(`pool=${result.pool} (${result.reason})`);
  const out = [`pool=${result.pool}`, `reason=${result.reason}`];
  const summary = [`GUI pool: ${result.pool} (${result.reason})`];
  if (env.GUI_CLASSES !== undefined) {
    let manifest = null;
    try { manifest = JSON.parse(readFileSync(env.PARTITION_MANIFEST || "desktop/native/tools/ci/native-test-partition.json", "utf8")); } catch { /* unreadable: owner leg needed */ }
    const needed = ownerGuiNeeded(env.GUI_CLASSES, manifest);
    out.push(`owner_gui=${needed}`);
    summary.push(needed ? "native-owner-gui runs: ownerGui classes are in scope (selection: " + env.GUI_CLASSES + "); they run only on a self-hosted GUI Mac." : "native-owner-gui skipped: no ownerGui class in the selection (" + env.GUI_CLASSES + ").");
    let deferred = false;
    if (needed && result.pool === "hosted" && env.EVENT_NAME === "merge_group" && opts.force !== ownerValue) {
      try {
        const d = ownerDeferral({ label, deferMinutes: Number(env.DEFER_MINUTES || 30), jobs, runners, ownRunId: opts.ownRunId });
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
