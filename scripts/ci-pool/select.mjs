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
export function decide({ label, ownerValue = "owner", capacity = 2, force = "", fallbackMinutes = 15, now = Date.now(), jobs = [], runners = null, ownRunId = "" }) {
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
  const opts = { label, ownerValue, capacity: Number(env.CAPACITY || 2), force: env.FORCE || "", fallbackMinutes: Number(env.FALLBACK_MINUTES || 15), ownRunId: env.OWN_RUN_ID || "" };
  let result;
  try {
    if (opts.force === "hosted" || opts.force === ownerValue) result = decide(opts);
    else {
      const jobs = await readJobs(env.GITHUB_REPOSITORY, env.GITHUB_TOKEN);
      let runners = null;
      if (env.RUNNERS_TOKEN) { try { runners = (await api(`https://api.github.com/repos/${env.GITHUB_REPOSITORY}/actions/runners?per_page=100`, env.RUNNERS_TOKEN)).runners; } catch (e) { console.log(`runner list unreadable (${e.message}); using job counts`); } }
      result = decide({ ...opts, jobs, runners });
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
    if (needed && result.pool === "hosted" && result.down) {
      const w = "ownerGui classes are in scope but the self-hosted GUI Macs look down or saturated: native-owner-gui keeps waiting for one (no silent skip). " + result.reason;
      console.log("::warning::" + w); summary.push("**WARNING** " + w);
    }
  }
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, out.join("\n") + "\n");
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, summary.join("\n\n") + "\n");
  return result;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main(process.env);
