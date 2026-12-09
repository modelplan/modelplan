// SPDX-License-Identifier: MIT
// D655 step 1 (proposal: /mnt/dev-data/exchange/own-mac-legs-1209/proposal-en.md, section 4.2): the router job at the start of
// the main train decides where nine short macOS legs run. The answer is one string, passed to each leg's workflow as
// `mac_route`:
//   hosted     GitHub-hosted macOS (what every leg did before; the answer whenever there is any doubt)
//   own        run on the owner's non-GUI train Mac (label modelplan-mac-train, which D94 lending never adds) because it is online and its backlog is short
//   (D490 ruling on #1635: no retry-own in this change; a never-started requeue moves to our Mac in a follow-up after #1628)
// The switch is the repository variable MODELPLAN_TRAIN_OWN_MAC: off (default, also unset or unknown), fallback (reserved:
// every leg stays hosted for now) or prefer (own when the expected wait is short, else hosted). The runs-on expression of every leg repeats the
// switch, so setting it to off also stops reruns of a train that already routed (workflow-policy.mjs ownMacRunsOn).
//
//   node scripts/train/own-mac-route.mjs
//   env: MODE (the switch), POOL_STATE (vars.MAC_NONGUI_POOL_STATE, "<epoch seconds>:<online runners>"), MAX_WAIT_MIN (15),
//   RUN_MIN (10: median own run of one job), RESERVE_MIN (10: the train's own native-headless leg queues first), CAPACITY (1),
//   GITHUB_TOKEN (actions: read), GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_OUTPUT, GITHUB_STEP_SUMMARY.
// Never fails the job: a read error routes hosted.
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const LABEL = "modelplan-mac-nongui";
export const TRAIN_LABEL = "modelplan-mac-train";
export const POOL_FRESH_SECONDS = 600;

export const normalizeMode = (v) => { const m = String(v ?? "").trim().toLowerCase(); return m === "fallback" || m === "prefer" ? m : "off"; };

// vars.MAC_NONGUI_POOL_STATE (mac-pool-state.sh): alive = at least one runner seen within the last ten minutes. A timestamp from the
// future (a clock or a typo) is not evidence.
export function parsePoolState(value, now = Date.now()) {
  const m = /^(\d{9,11}):(\d{1,3})$/.exec(String(value ?? "").trim());
  if (!m) return { alive: false, reason: "no pool state" };
  const age = Math.floor(now / 1000) - Number(m[1]);
  if (age < -60) return { alive: false, reason: "pool state is from the future" };
  if (Number(m[2]) < 1) return { alive: false, reason: "no non-GUI Mac online" };
  if (age > POOL_FRESH_SECONDS) return { alive: false, reason: "pool state is " + Math.round(age / 60) + " min old" };
  return { alive: true, runners: Number(m[2]), reason: m[2] + " non-GUI Mac online" };
}

// Jobs of queued or running workflow runs that carry the non-GUI label, other than this train run's own.
export function backlogCounts(jobs, ownRunId = "") {
  const mine = (jobs ?? []).filter((j) => ((j.labels ?? []).includes(LABEL) || (j.labels ?? []).includes(TRAIN_LABEL)) && String(j.run_id) !== String(ownRunId));
  return { queued: mine.filter((j) => j.status === "queued").length, running: mine.filter((j) => j.status === "in_progress").length };
}

// -> { route, own, alive, waitMin, reason }
// lending: D94 GUI lending is active (routeDecision callers that know it). The legs enforce it themselves (their runs-on and guard read
// MAC_GUI_LEND, which workflow-policy allows only there), so the train router does not read the variable.
export function routeDecision({ mode, alive, lending = false, queued = 0, running = 0, capacity = 1, runMin = 10, reserveMin = 10, maxWaitMin = 15, error = "" }) {
  const m = normalizeMode(mode);
  const done = (route, extra) => ({ route, own: route === "own", alive: !!alive, ...extra });
  if (m === "off") return done("hosted", { reason: "MODELPLAN_TRAIN_OWN_MAC is off" });
  if (lending) return done("hosted", { reason: "D94 GUI lending is active: the non-GUI label may sit on a GUI Mac" });
  if (error) return done("hosted", { reason: "could not read the own-Mac backlog: " + error });
  if (!alive) return done("hosted", { reason: "own Mac not online" });
  // D490 ruling on #1635: no retry-own here. fallback is reserved for the follow-up that moves a never-started requeued leg (per-leg marker, after #1628); until then it keeps every leg hosted.
  if (m === "fallback") return done("hosted", { reason: "fallback: reserved for never-started requeues (follow-up); legs stay hosted" });
  const waitMin = (reserveMin + queued * runMin + running * runMin / 2) / Math.max(1, capacity);
  if (waitMin <= maxWaitMin) return done("own", { waitMin, reason: "expected wait " + waitMin + " min <= " + maxWaitMin });
  return done("hosted", { waitMin, reason: "expected wait " + waitMin + " min > " + maxWaitMin + ": hosted" });
}

export async function main(env) {
  const mode = normalizeMode(env.MODE);
  const pool = parsePoolState(env.POOL_STATE);
  const num = (v, d) => (Number.isFinite(Number(v)) && String(v ?? "").trim() !== "" && Number(v) >= 0 ? Number(v) : d);
  const opts = { mode, alive: pool.alive, capacity: num(env.CAPACITY, 1) || 1, runMin: num(env.RUN_MIN, 10), reserveMin: num(env.RESERVE_MIN, 10), maxWaitMin: num(env.MAX_WAIT_MIN, 15) };
  let backlog = { queued: 0, running: 0 }, error = "";
  if (mode === "prefer" && pool.alive) {
    try {
      const { readJobs } = await import("../ci-pool/select.mjs");
      const jobs = [];
      for (const workflow of ["train.yml", "desktop.yml"]) jobs.push(...await readJobs(env.GITHUB_REPOSITORY, env.GITHUB_TOKEN, { workflow }));
      backlog = backlogCounts(jobs, env.GITHUB_RUN_ID);
    } catch (e) { error = String(e?.message ?? e).slice(0, 160); }
  }
  const r = routeDecision({ ...opts, ...backlog, error });
  const line = "own-Mac route: " + r.route + " (" + r.reason + "; mode " + mode + ", " + pool.reason + (mode === "prefer" ? ", backlog " + backlog.queued + " queued, " + backlog.running + " running" : "") + ")";
  console.log(line);
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, "mac_route=" + r.route + "\nown=" + r.own + "\nalive=" + r.alive + "\n");
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, line + "\n");
  return r;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try { await main(process.env); } catch (e) { console.log("own-Mac route: hosted (router error: " + String(e?.message ?? e).slice(0, 160) + ")"); if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, "mac_route=hosted\nown=false\nalive=false\n"); }
}
