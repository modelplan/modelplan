// SPDX-License-Identifier: MIT
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { localPackageDependencies, ROOT } from "./plan.mjs";

const DAY = 24 * 60 * 60 * 1000;
const WEEK = 7 * DAY;
const POLL_MS = 45_000;
const COMPILE = "/actions/workflows/mac-compile.yml/runs";
const TRAIN = "/actions/workflows/train.yml/runs";
const ACTIVE = ["queued", "in_progress", "pending", "waiting", "requested"];
const SEED_TITLE = "mac-compile seed";
const SHA = /^[0-9a-f]{40}$/;
// Each eligible compile runner carries exactly one of these labels; mac-compile.yml's seed matrix lists the same ones.
export const SEED_SLOTS = ["modelplan-compile-slot-1", "modelplan-compile-slot-2"];
// Older runs have legs that succeeded without building (their slot was current), so only this step proves a renewal.
export const SEED_STEP = "Renew this runner's seed";

export function renewalDue({ now, last, changed }) {
  // Renew before the next nightly opportunity would pass the weekly deadline.
  return !last || now + DAY > last.finished + WEEK || changed(last.sha);
}

export function manifestsChanged(base, head, cwd = process.cwd()) {
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" });
  // Use first-parent history so a manifest changed and then reverted on main still triggers renewal.
  const changed = (...paths) => Boolean(git("log", "-1", "--full-history", "--first-parent", "--format=%H",
    `${base}..${head}`, "--", ...paths).trim());
  if (changed(`:(glob)${ROOT}/**/Package.swift`, `:(glob)${ROOT}/**/Package.resolved`)) return true;

  const native = (dir) => dir === ROOT || dir.startsWith(ROOT + "/");
  const packages = git("ls-tree", "-r", "-z", "--name-only", head).split("\0")
    .filter((file) => posix.basename(file) === "Package.swift").map((file) => posix.dirname(file));
  const tracked = new Set(packages);
  const inputs = new Set(packages.filter(native));
  // A Set visits newly added dependencies without walking the same package twice in a cycle.
  for (const dir of inputs) {
    if (!tracked.has(dir)) continue;
    for (const dependency of localPackageDependencies(dir, git("show", `${head}:${posix.join(dir, "Package.swift")}`))) {
      inputs.add(dependency);
    }
  }
  const externalPaths = [...inputs].filter((dir) => !native(dir)).flatMap((dir) =>
    ["Package.swift", "Package.resolved"].map((file) => `:(literal)${posix.join(dir, file)}`));
  return externalPaths.length > 0 && changed(...externalPaths);
}

function nightlyWindow(now) {
  const hour = new Date(now).getUTCHours();
  return hour >= 8 && hour < 13;
}

function actionsReader(env) {
  const cache = new Map();
  const root = `${env.GITHUB_API_URL}/repos/${env.GITHUB_REPOSITORY}`;
  async function get(path, signal) {
    const previous = cache.get(path);
    const response = await fetch(root + path, {
      signal, redirect: "error",
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${env.GH_TOKEN}`,
        "x-github-api-version": "2022-11-28",
        ...(previous ? { "if-none-match": previous.etag } : {}),
      },
    });
    if (response.status === 304 && previous) return previous.body;
    if (!response.ok) throw new Error(`Actions read failed (HTTP ${response.status})`);
    const body = await response.json();
    const etag = response.headers.get("etag");
    if (etag) cache.set(path, { etag, body }); else cache.delete(path);
    return body;
  }
  return async (path, key, signal) => {
    const items = [];
    for (let page = 1; page <= 10; page++) {
      const body = await get(`${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`, signal);
      if (!Array.isArray(body[key]) || !Number.isInteger(body.total_count) || body.total_count < 0 || body.total_count >= 1000) {
        throw new Error("Incomplete Actions listing");
      }
      items.push(...body[key]);
      if (items.length >= body.total_count) return items;
      if (body[key].length < 100) break;
    }
    throw new Error("Incomplete Actions listing");
  };
}

const jobsFor = (read, run, signal) => read(`/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs`, "jobs", signal);

export async function busyReason(read, ownRun, signal) {
  const active = async (workflow) => (await Promise.all(ACTIVE.map((status) =>
    read(`${workflow}?branch=main&status=${status}`, "workflow_runs", signal)))).flat();
  const [trains, compiles] = await Promise.all([active(TRAIN), active(COMPILE)]);
  if (trains.length) return "the main train is active";
  const others = new Map(compiles.filter((run) => String(run.id) !== String(ownRun)).map((run) => [run.id, run]));
  for (const run of others.values()) {
    // A second seed (including one queued in our concurrency group) is never a competing PR.
    if (run.display_title === SEED_TITLE) continue;
    const jobs = await jobsFor(read, run, signal);
    const owner = jobs.find((job) => job.name === "compile");
    if (owner ? owner.status !== "completed" : jobs.find((job) => job.name === "plan")?.conclusion !== "skipped") {
      return "an owner compile is active or its routing is pending";
    }
  }
  return null;
}

// The runner IDs that hold each slot label now, from runner-inventory.yml ({ slot: [id] }), or null when this run has no
// usable list. Then the slot labels alone decide, and the next nightly run with a list catches a replaced runner.
export function slotRunners(text) {
  let held;
  try { held = JSON.parse(text || "null")?.seed_slots; } catch { return null; }
  if (!held || typeof held !== "object") return null;
  const runners = Object.fromEntries(SEED_SLOTS.map((slot) => [slot, held[slot] ?? []]));
  return Object.values(runners).every((ids) => Array.isArray(ids) && ids.every(Number.isSafeInteger)) ? runners : null;
}

// The newest renewal per slot. A seed lives on one Mac, so with runners (slotRunners) only renewals by the runners that hold
// the slot now count; of several holders the stalest decides, and one without a renewal leaves the slot without.
// Without slots the pool has one record, under null: the single seed job named compile.
// Per slot, unsuccessful and unfinished runs are read too: one slot's success stands while the other slot's job is pending
// or failed. One listing per status keeps each under the reader's 1,000-run limit (PR dispatches share these events).
export async function lastSuccesses(read, now, ownRun, slots = [null], runners = null) {
  // A successful seed job may have started before the weekly window (the job itself can take three hours).
  const created = encodeURIComponent(`>=${new Date(now - 8 * DAY).toISOString()}`);
  const signal = AbortSignal.timeout(60_000);
  const statuses = slots[0] === null ? ["success"] : ["success", "failure", "cancelled", "timed_out", ...ACTIVE];
  const lists = await Promise.all(["schedule", "workflow_dispatch"].flatMap((event) => statuses.map((status) =>
    read(`${COMPILE}?branch=main&status=${status}&event=${event}&created=${created}`, "workflow_runs", signal))));
  const newest = new Map(slots.map((slot) => [slot, new Map()])); // slot -> runner ID -> its newest renewal
  // A run that changes status between two listings can appear in both.
  for (const run of new Map(lists.flat().map((run) => [run.id, run])).values()) {
    if (run.display_title !== SEED_TITLE || String(run.id) === String(ownRun) || !SHA.test(run.head_sha)) continue;
    // Retrying one failed leg starts a new attempt; the other slot's success may then be listed only under an older one.
    const jobs = slots[0] === null ? await jobsFor(read, run, signal)
      : await read(`/actions/runs/${run.id}/jobs?filter=all`, "jobs", signal);
    for (const slot of slots) {
      for (const job of jobs) {
        const renewed = slot === null ? job.name === "compile"
          : job.labels?.includes(slot) && job.steps?.some((step) => step.name === SEED_STEP && step.conclusion === "success");
        const finished = Date.parse(job.completed_at);
        if (!renewed || job.conclusion !== "success" || !Number.isFinite(finished)) continue;
        const renewals = newest.get(slot), holder = runners ? job.runner_id : null;
        if (!renewals.has(holder) || finished > renewals.get(holder).finished) renewals.set(holder, { sha: run.head_sha, finished });
      }
    }
  }
  const last = new Map();
  for (const slot of slots) {
    const renewals = (runners ? runners[slot] : [null]).map((holder) => newest.get(slot).get(holder));
    if (renewals.length && renewals.every(Boolean)) last.set(slot, renewals.reduce((a, b) => a.finished <= b.finished ? a : b));
  }
  return last;
}

// -> { reason, due }: why nothing may be renewed (or null), and the slots to renew.
export async function admission({ read, env, now = Date.now(), changed = (base) => manifestsChanged(base, env.GITHUB_SHA) }) {
  let due = env.SEED_SLOTS === "true" ? SEED_SLOTS : [null];
  if (env.GITHUB_EVENT_NAME === "schedule") {
    if (!nightlyWindow(now)) return { reason: "outside the 08:00–13:00 UTC window", due: [] };
    const runners = env.SEED_SLOTS === "true" ? slotRunners(env.RUNNER_INVENTORY) : null;
    if (runners) {
      due = due.filter((slot) => runners[slot].length); // a leg no registered runner can take would only wait
      if (!due.length) return { reason: "no registered runner holds a seed slot", due };
    } else if (env.SEED_SLOTS === "true") {
      console.log("::warning::No live runner list: a replaced compile runner cannot be told from the one that last renewed its slot.");
    }
    const last = await lastSuccesses(read, now, env.GITHUB_RUN_ID, due, runners);
    due = due.filter((slot) => renewalDue({ now, last: last.get(slot), changed }));
    if (!due.length) return { reason: "the seed is current", due };
  }
  const reason = await busyReason(read, env.GITHUB_RUN_ID, AbortSignal.timeout(15_000));
  return { reason, due: reason ? [] : due };
}

// The runner owns this foreground process. A separate process group lets us stop the whole build, including SwiftPM
// children and the package timer, when higher-priority work arrives or GitHub cancels the step.
export async function guardedBuild(command, args, env, check, pollMs = POLL_MS) {
  const reason = await check();
  if (reason) throw new Error(reason);
  const childEnv = { ...env };
  delete childEnv.GH_TOKEN;
  const child = spawn(command, args, { detached: true, stdio: "inherit", env: childEnv });
  const result = new Promise((done, fail) => {
    child.once("error", fail);
    child.once("exit", (code) => done(code ?? 1));
  });
  let stopping;
  let notice;
  function stop(reason) {
    if (stopping) return;
    notice = reason;
    console.log(`::notice::Seed stopped: ${reason}`);
    const signal = (name) => {
      if (!child.pid) return;
      try { process.kill(-child.pid, name); } catch (error) { if (error.code !== "ESRCH") throw error; }
    };
    signal("SIGTERM");
    // The group may contain surviving children even after the shell exits.
    stopping = new Promise((done) => setTimeout(() => { signal("SIGKILL"); done(); }, 3000));
  }
  const interrupted = () => stop("the runner cancelled the step");
  process.on("SIGINT", interrupted);
  process.on("SIGTERM", interrupted);
  const timer = setInterval(async () => {
    try {
      const busy = await check();
      if (busy && child.exitCode === null && child.signalCode === null) stop(busy);
    } catch {
      if (child.exitCode === null && child.signalCode === null) stop("could not verify that the Mac is idle");
    }
  }, pollMs);
  try {
    const code = await result;
    if (stopping) await stopping;
    return notice ? 1 : code;
  } finally {
    clearInterval(timer);
    process.off("SIGINT", interrupted);
    process.off("SIGTERM", interrupted);
  }
}

async function main([mode, ...args], env) {
  const read = actionsReader(env);
  if (mode === "plan") {
    const { reason, due } = await admission({ read, env })
      .catch((error) => ({ reason: `could not verify seed admission: ${error.message}`, due: [] }));
    if (reason) console.log(`Seed skipped: ${reason}`);
    // An empty slots output means the single pool-wide seed job; "[]" means no slot job runs.
    const slots = env.SEED_SLOTS === "true" ? JSON.stringify(due) : "";
    if (slots && !reason) console.log(`Seed slots to renew: ${due.join(", ")}`);
    appendFileSync(env.GITHUB_OUTPUT, `run=${!reason}\nslots=${slots}\n`);
    return 0;
  }
  if (mode !== "build" || !args.length) throw new Error("usage: seed-renew.mjs plan | build <command> [args]");
  if (env.GITHUB_EVENT_NAME === "schedule" && !nightlyWindow(Date.now())) {
    throw new Error("the runner was assigned outside the nightly window");
  }
  const main = execFileSync("git", ["ls-remote", "origin", "refs/heads/main"], { encoding: "utf8", timeout: 15_000 });
  if (main.trim() !== `${env.GITHUB_SHA}\trefs/heads/main`) throw new Error("main moved after the seed was planned");
  return guardedBuild(args[0], args.slice(1), env, () => busyReason(read, env.GITHUB_RUN_ID, AbortSignal.timeout(15_000)));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = await main(process.argv.slice(2), process.env); }
  catch (error) { console.error(`::error::Seed deferred or failed: ${error.message}`); process.exitCode = 1; }
}
