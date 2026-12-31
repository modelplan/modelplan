// SPDX-License-Identifier: MIT
// Hosted macOS capacity while main trains wait (owner-approved train rule, 2026-12-21).
//   busy:      a scheduled macOS job that is not train evidence waits for another day while a main train is queued
//              or running. Called by the workflow itself.
// Unreadable status fails open for unrelated Mac work.
//   admit:     #4333: may this pull request run ask GitHub for a hosted Mac now? Red ("deferred") while a higher class waits
//              for one. The three workflows of PR_MAC_EXCEPTIONS ask on Linux, with main's copy of this file.
//   sweep:     #4333: starts the deferred runs again and reports the long waits (mac-compile-sweep.yml).
// The repository variable MAC_ADMISSION=off switches admission off: nothing is asked, and the sweep starts what still waits.
import { appendFileSync, readdirSync, readFileSync } from "node:fs";
import { ownIssues } from "../approved-target.mjs";
import { client } from "../merge-gates/github.mjs";
import { classifyHostedCapacity } from "../merge-gates/hosted-retry.mjs";
import { MAC_PR_WORKFLOW, onHostedMac, PR_MAC_EXCEPTIONS, unassignedGroup } from "../merge-gates/hosted.mjs";
import { selectRuns } from "../merge-gates/rules.mjs";

export const ACTIVE = Object.freeze(["queued", "pending", "waiting", "requested", "in_progress"]);
const TRAIN = ".github/workflows/train.yml";
const isTrain = (r) => String(r.path ?? "").split("@")[0] === TRAIN && r.head_branch === "main" && ["push", "workflow_dispatch"].includes(r.event);

// runs: main train runs in an active status. -> { busy, reason }
export function trainBusy(runs) {
  const active = runs.filter((r) => isTrain(r) && ACTIVE.includes(r.status)).sort((a, b) => a.id - b.id);
  return active.length
    ? { busy: true, reason: `${active.length} main train run(s) queued or running (oldest ${active[0].id}): hosted Macs go to the train first` }
    : { busy: false, reason: "no main train is queued or running" };
}

async function activeTrains(gh) {
  const runs = new Map();
  for (const status of ACTIVE) for (const r of await gh.all(`/actions/workflows/train.yml/runs?branch=main&status=${status}`, "workflow_runs", 300)) runs.set(r.id, r);
  return [...runs.values()];
}

// ---- #4333: the order in which hosted Macs are asked for ----

// 1: a main repair, a candidate, a merge group; 2: a ready pull request; 3: a draft or work for a later version.
export const RECOVERY = 1, READY = 2, LATER = 3;
export const CLEAR_MS = 5 * 60_000; // between the two clear readings
export const REPORT_MS = 30 * 60_000;
export const SWEEP_MS = 25 * 60_000; // then a sweep hands over to a new one
export const READ_MS = 120_000; // a reading that takes longer is a missing one
export const MAX_ATTEMPTS = 10; // of one run; the sweep then only reports it
// Anyone can write a pull request's text, so what it names never sets how much is asked of GitHub.
export const PULL_ISSUES = 10; // issues read for one pull request; one that names more is no later work
export const READING_ISSUES = 100; // and for all pull requests of one reading
export const WIDTH = 8; // requests at the same moment
const REPORT_LINES = 100;
// The step (in "plan") and the job (elsewhere) that ask. Failed, for whatever reason, means: no Mac was asked for.
export const ADMISSION_STEP = "Ask for a hosted Mac (#4333)";
const ADMISSION_JOB = /(^|\/ )admission$/;
const SWEEP = "/actions/workflows/mac-compile-sweep.yml";
const LABEL = "mac-admission";
const TITLE = "MAC-ADMISSION: pull request heads wait for a hosted Mac";
export const FAILED_TITLE = "MAC-ADMISSION: the sweep failed"; // opened by the sweep's last job in the workflow
const BOT = "github-actions[bot]", BOT_ID = 41898282;
const CLASSES = { [RECOVERY]: "main repair, candidate or merge group", [READY]: "ready pull request", [LATER]: "draft or work for a later version" };
const fileOf = (path) => String(path ?? "").split("@")[0];
const line = (text) => String(text).replace(/[\r\n]+/g, " ").slice(0, 300);
const labelled = (pr, ...names) => (pr.labels ?? []).some((l) => names.includes(l.name));
const isMainRef = (ref) => /^(main|release([-/].*)?|v\d.*)$/.test(ref ?? "");

// Promise.all(items.map(fn)) with at most WIDTH at the same moment.
async function each(items, fn) {
  const list = [...items], out = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(WIDTH, list.length) }, async () => {
    while (next < list.length) { const at = next++; out[at] = await fn(list[at]); }
  }));
  return out;
}

export function pullClass(pr, laterVersion = false) {
  if (labelled(pr, "priority:P0", "queue-unblock")) return RECOVERY;
  return pr.draft || laterVersion || labelled(pr, "later", "parked", "v1.1") ? LATER : READY;
}

// The version a milestone stands for; null when its title names none.
const version = (title) => /^later$/i.test(title ?? "") ? Infinity : Number(/^beta\.(\d+)$/.exec(title ?? "")?.[1] ?? NaN);

// Work is for a later version when its milestone, or that of every issue it names, comes after the first open one with open
// issues. What is not read, or cannot be, makes no work later. The answers are kept for one reading.
function classifier(gh, repo) {
  let current;
  const issues = new Map();
  const issue = (n) => {
    if (!issues.has(n) && issues.size >= READING_ISSUES) throw new Error("too many issues in one reading");
    return issues.get(n) ?? issues.set(n, gh.get("/issues/" + n)).get(n);
  };
  return async (pr) => {
    if (pullClass(pr) !== READY) return pullClass(pr);
    try {
      const named = ownIssues(pr.body, repo);
      if (named.length > PULL_ISSUES) return READY;
      current ??= gh.all("/milestones?state=open").then((all) => Math.min(...all.filter((m) => m.open_issues > 0).map((m) => version(m.title)).filter((v) => v > 0)));
      let later = false;
      // One after the other: the first that is not later decides.
      for (const read of [() => pr, ...named.map((n) => () => issue(n))]) {
        const at = version((await read()).milestone?.title);
        if (Number.isNaN(at)) continue;
        if (at <= await current) return READY;
        later = true;
      }
      return pullClass(pr, later);
    } catch { return READY; }
  };
}

const whole = async (gh, path, key, max = 1000) => {
  const { items, complete } = await gh.pages(path, key, max);
  if (!complete) throw new Error(path + ": more than " + max + " entries");
  return items;
};

// The open pull request whose current head this run is for; a replaced head has none.
export const pullOf = (run, pulls) => {
  const own = pulls.filter((p) => p.head.sha === run.head_sha && p.head.ref === run.head_branch && p.head.repo?.full_name === run.head_repository?.full_name);
  const titled = Number(/#(\d+) @/.exec(run.display_title ?? "")?.[1]);
  return own.find((p) => p.number === titled) ?? own[0];
};

async function runClass(run, pulls, classOf) {
  if (run.event === "schedule") return null; // measurements hold nobody back
  if (run.event === "merge_group") return RECOVERY;
  const pr = pullOf(run, pulls);
  if (pr) return classOf(pr);
  if (run.event === "pull_request") return null; // closed, or a replaced head
  return isMainRef(run.head_branch) ? RECOVERY : LATER;
}

// The workflows that can start a hosted Mac, themselves or through a workflow they call. files: file name -> text.
export function macWorkflows(files) {
  const mac = new Set([...files].filter(([, text]) => /^(?!\s*#).*(\bmacos-(latest|\d)|\/trusted-mac\.yml@)/m.test(text)).map(([name]) => name));
  for (let size = -1; size !== mac.size;) {
    size = mac.size;
    for (const [name, text] of files) for (const [, called] of text.matchAll(/^(?!\s*#).*uses:\s*\.\/\.github\/workflows\/([\w.-]+)/gm)) if (mac.has(called)) mac.add(name);
  }
  return mac;
}

export function workflowFiles(dir = new URL("../../.github/workflows/", import.meta.url)) {
  try { return new Map(readdirSync(dir).filter((n) => n.endsWith(".yml")).map((n) => [n, readFileSync(new URL(n, dir), "utf8")])); }
  catch { return new Map(); } // then every run is read
}

// Queued and not assigned. A job behind a lane is "pending" and one behind an approval "waiting"; a deferred run has no Mac job.
export const waitsForMac = (job) => job.status === "queued" && onHostedMac(job) && unassignedGroup(job.runner_group_name) && !job.runner_id && !job.runner_name;

// Which hosted Mac jobs of a class above `below` wait. -> { complete, waiting: [{ class, run, path, job }], why }
export async function readPressure({ gh, repo, below = LATER, files = workflowFiles(), timeout = READ_MS }) {
  const mac = macWorkflows(files);
  let timer;
  const read = async () => {
    const runs = new Map();
    // In this order a run that moves on between two lists is in the later one; the pull requests come last, so that a
    // run of a head that was replaced meanwhile drops out.
    for (const status of ACTIVE) for (const r of await whole(gh, "/actions/runs?status=" + status, "workflow_runs")) runs.set(r.id, r);
    const pulls = await whole(gh, "/pulls?state=open");
    const classOf = classifier(gh, repo);
    const found = await each(runs.values(), async (run) => {
      const name = fileOf(run.path).split("/").pop();
      if (files.has(name) && !mac.has(name)) return [];
      const cls = await runClass(run, pulls, classOf);
      if (!cls || cls >= below) return [];
      const jobs = await whole(gh, `/actions/runs/${run.id}/jobs?filter=latest`, "jobs");
      return jobs.filter((j) => waitsForMac(j) && (j.run_attempt ?? 1) >= (run.run_attempt ?? 1)).map((j) => ({ class: cls, run: run.id, path: fileOf(run.path), job: j.name }));
    });
    return { complete: true, waiting: found.flat() };
  };
  const late = new Promise((_, no) => { timer = setTimeout(no, timeout, new Error("no answer within " + timeout / 1000 + " s")); });
  try { return await Promise.race([read(), late]); }
  catch (e) { return { complete: false, waiting: [], why: line(e.message) }; }
  finally { clearTimeout(timer); }
}

// Why a class has to wait on this reading; null when it may go on.
export function holds(cls, reading) {
  if (cls === RECOVERY) return null;
  if (!reading.complete) return "which hosted Mac jobs wait could not be read (" + reading.why + ")";
  const above = reading.waiting.filter((w) => w.class < cls);
  return above.length ? `${above.length} hosted Mac job(s) of a higher class wait (first: ${above[0].job}, run ${above[0].run}, ${CLASSES[above[0].class]})` : null;
}

// Since when a run is deferred: the start of the last attempts in a row that asked and got no Mac. null: it is not.
// jobs: those of all its attempts. The names alone prove nothing: an attempt that asked for any Mac was not deferred.
const askedForMac = (job) => job.conclusion !== "skipped" && (job.labels ?? []).some((l) => /^macos(-|$)/i.test(l));
export function deferredSince(jobs) {
  let since = null;
  for (const n of [...new Set(jobs.map((j) => j.run_attempt ?? 1))].sort((a, b) => b - a)) {
    const own = jobs.filter((j) => (j.run_attempt ?? 1) === n);
    const refused = (j) => (ADMISSION_JOB.test(j.name) && j.conclusion === "failure")
      || (j.steps ?? []).some((s) => s.name === ADMISSION_STEP && s.status === "completed" && !["success", "skipped"].includes(s.conclusion));
    if (!own.some(refused) || own.some(askedForMac)) break;
    since = Math.min(...own.map((j) => Date.parse(j.created_at)).filter(Number.isFinite));
  }
  return since;
}
const allJobs = (gh, id) => whole(gh, `/actions/runs/${id}/jobs?filter=all`, "jobs");
const runsAt = (gh, path, sha) => whole(gh, `/actions/workflows/${path.split("/").pop()}/runs?head_sha=${sha}`, "workflow_runs");

// The class of the run that asks. event: the payload of its event.
async function requestClass({ gh, repo, event, ref, commit }) {
  const number = event.pull_request?.number ?? event.inputs?.pr;
  if (!number && isMainRef(ref)) return { cls: RECOVERY };
  try {
    const pr = number ? await gh.get("/pulls/" + number)
      : (await gh.all(`/pulls?state=open&head=${encodeURIComponent(repo.split("/")[0] + ":" + ref)}`))[0];
    return { cls: pr ? await classifier(gh, repo)(pr) : LATER, sha: pr?.head.sha ?? commit, from: pr ? pr.head.repo?.full_name : repo };
  } catch (e) {
    // The event still names the labels of its time. Without any, this can be a main repair, which is never held.
    if (event.pull_request) return { cls: pullClass(event.pull_request), sha: event.pull_request.head?.sha, from: event.pull_request.head?.repo?.full_name };
    return { cls: RECOVERY, why: "its class could not be read: " + line(e.message) };
  }
}

// -> { go, why }. asked: set for the second question, which holds the lane and so never waits: the attempt of the first one.
export async function admit({ gh, repo, event, ref, commit, path, runId, attempt, actor, asked = 0, files, sleep, say = () => {} }) {
  const { cls, sha, from, why } = await requestClass({ gh, repo, event, ref, commit });
  say(`Class ${cls}: ${CLASSES[cls]}${why ? " (" + why + ")" : ""}`);
  if (cls === RECOVERY) return { go: true, why: "this class never waits" };
  // "Re-run failed jobs" repeats the second question without the first.
  if (asked && asked !== attempt) return { go: false, why: "the plan did not ask in this attempt" };
  const ask = async () => holds(cls, await readPressure({ gh, repo, below: cls, files }));
  // A deferred head goes on after two clear readings. The sweep has made them for a run that it starts; a start by hand
  // makes them here.
  let deferred = false;
  if (!asked && !(attempt > 1 && actor === BOT)) {
    try {
      if (attempt > 1) deferred = deferredSince((await allJobs(gh, runId)).filter((j) => j.run_attempt < attempt)) !== null;
      else if (sha) for (const r of await runsAt(gh, path, sha)) {
        if (r.id !== runId && r.head_repository?.full_name === from && r.conclusion === "failure" && deferredSince(await allJobs(gh, r.id)) !== null) deferred = true;
      }
    } catch (e) { return { go: false, why: "whether this head was deferred before could not be read (" + line(e.message) + ")" }; }
  }
  const first = await ask();
  if (first) return { go: false, why: first };
  if (!deferred) return { go: true, why: "no higher class waits for a hosted Mac" };
  say("This head was deferred before: a second reading follows in five minutes.");
  await sleep(CLEAR_MS);
  const second = await ask();
  return second ? { go: false, why: second } : { go: true, why: "two clear readings five minutes apart" };
}

// The deferred run of each current head and workflow, oldest wait first.
export async function deferredRuns({ gh, repo, known = new Map() }) {
  const lists = await Promise.all(PR_MAC_EXCEPTIONS.map(({ workflow }) =>
    gh.pages(`/actions/workflows/${workflow.split("/").pop()}/runs?status=failure`, "workflow_runs", 300)));
  const pulls = await whole(gh, "/pulls?state=open");
  const classOf = classifier(gh, repo);
  const out = [];
  await each(lists.flatMap(({ items }) => items), async (run) => {
    const path = fileOf(run.path), pr = pullOf(run, pulls);
    if (!pr && run.event !== "workflow_dispatch") return;
    // Back in draft: its event asks for no Mac any more (mac-compile-pr.yml, and the others' own condition).
    if (pr?.draft && run.event === "pull_request" && !(path === MAC_PR_WORKFLOW && labelled(pr, "pictures"))) return;
    const key = run.id + "/" + run.run_attempt;
    if (!known.has(key)) known.set(key, deferredSince(await allJobs(gh, run.id)));
    const since = known.get(key);
    if (since === null) return;
    if (!pr && !isMainRef(run.head_branch)) {
      // Of all matching branches, so that a deleted one is an empty answer and no failed read.
      const refs = await gh.all("/git/matching-refs/heads/" + run.head_branch);
      if (!refs.some((r) => r.ref === "refs/heads/" + run.head_branch && r.object?.sha === run.head_sha)) return;
    }
    const atHead = await runsAt(gh, path, run.head_sha);
    const scope = (r) => r.head_sha === run.head_sha && r.head_branch === run.head_branch && r.head_repository?.full_name === run.head_repository?.full_name
      && r.conclusion !== "skipped" && (!pr || pullOf(r, pulls)?.number === pr.number);
    // The run that the merge gate judges decides about a head, by the gate's own choice: the newest, but a cancelled one
    // yields to an earlier one of the same event unless it was cancelled for want of a Mac, which rerun-once.mjs repeats.
    const [judged] = await selectRuns([run, ...atHead], scope, async (r) =>
      classifyHostedCapacity(gh, r, await whole(gh, `/actions/runs/${r.id}/jobs?filter=latest`, "jobs")));
    const cancelled = judged.id !== run.id && judged.conclusion === "cancelled" && !judged.hostedCapacityOnly;
    if (judged.id !== run.id && !cancelled) return;
    const others = atHead.filter((r) => r.id !== run.id && scope(r));
    // What the sweep must not or cannot start is reported at once. A fork writes its own workflow files, so no name in its
    // run proves a deferral, and this token does not start it.
    const hand = run.head_repository?.full_name !== repo ? "from a fork, so the sweep does not start it: look at its workflow files, then re-run all jobs by hand"
      : cancelled ? `run ${judged.id} of this head was cancelled and is the one the merge gate reads: re-run all its jobs by hand` : undefined;
    out.push({ hand, run: run.id, attempt: run.run_attempt, path, since, sha: run.head_sha, branch: run.head_branch, number: pr?.number,
      class: pr ? await classOf(pr) : isMainRef(run.head_branch) ? RECOVERY : LATER, busy: others.some((r) => r.status !== "completed") });
  });
  return out.sort((a, b) => a.since - b.since || a.run - b.run);
}

// Reads everything again directly before the start: a new head, a start by hand or a second sweep makes it unneeded.
async function startAgain(gh, item) {
  const same = (r) => r.status === "completed" && r.conclusion === "failure" && r.run_attempt === item.attempt;
  if (item.number) {
    const pr = await gh.get("/pulls/" + item.number);
    if (pr.state !== "open" || pr.head.sha !== item.sha) return false;
  }
  if (!same(await gh.get("/actions/runs/" + item.run))) return false;
  try { await gh.post(`/actions/runs/${item.run}/rerun`, {}, { retry: false }); }
  catch (e) {
    if (same(await gh.get("/actions/runs/" + item.run))) throw e;
    return false; // somebody else was faster
  }
  return true;
}

export function render(items, repo) {
  // Own heads first: runs from forks cannot push them out of the list.
  const listed = [...items.filter((i) => !i.hand), ...items.filter((i) => i.hand)].slice(0, REPORT_LINES);
  return [
    "These pull request runs asked for a hosted Mac, were deferred because a higher class waited for one or because that could not be read, and still wait after 30 minutes or need a start by hand. No Mac has judged these heads: a deferral is no result.",
    "",
    "Unless its line says otherwise, the Mac sweep starts each again after two clear readings five minutes apart. To start one yourself, re-run all jobs of its run. To let every request go straight to GitHub, set the repository variable `MAC_ADMISSION` to `off` and start `mac-compile-sweep.yml`.",
    "",
    ...listed.map((i) => `- ${i.number ? "#" + i.number : "branch `" + i.branch + "`"}, ${i.path.split("/").pop()} [run ${i.run}](https://github.com/${repo}/actions/runs/${i.run}) at ${i.sha.slice(0, 12)}: ${CLASSES[i.class]}, waits since ${new Date(i.since).toISOString()}`
      + (i.hand ? `; **${i.hand}**` : i.attempt >= MAX_ATTEMPTS ? `; **the sweep stopped after ${i.attempt} attempts, start it by hand**` : i.error ? `; **the sweep could not start it (${i.error}), start it by hand**` : "")),
    ...(items.length > listed.length ? [`- and ${items.length - listed.length} more`] : []),
    "",
    "## Done when",
    "No deferred run waits longer than 30 minutes. The sweep then closes this issue.",
  ].join("\n");
}

async function tell({ gh, repo, items, now, say }) {
  // One pass early, because the next one comes after the 30 minutes.
  const due = items.filter((i) => now - i.since > REPORT_MS - CLEAR_MS || i.hand || i.error || i.attempt >= MAX_ATTEMPTS);
  const open = (await gh.all("/issues?state=open&labels=" + LABEL)).filter((i) => !i.pull_request && i.user?.id === BOT_ID && i.title === TITLE).sort((a, b) => a.number - b.number)[0];
  if (due.length) {
    const body = render(due, repo);
    if (open?.body === body) return;
    say({ report: open?.number ?? "new", runs: due.map((i) => i.run) });
    if (open) return void await gh.patch("/issues/" + open.number, { body });
    try { await gh.post("/labels", { name: LABEL, color: "fbca04", description: "Deferred requests for a hosted Mac need a look (#4333)" }); } catch { /* exists */ }
    await gh.post("/issues", { title: TITLE, body, labels: [LABEL] });
  } else if (open) {
    say({ close: open.number });
    await gh.patch("/issues/" + open.number, { state: "closed", state_reason: "completed" });
  }
}

export async function sweep({ gh, repo, off = false, files, now = Date.now, sleep, say = () => {} }) {
  const began = now(), known = new Map(), errors = new Map(), started = [];
  const clearSince = new Map(); // class -> its first clear reading; none since then held it
  for (;;) {
    let items = (await deferredRuns({ gh, repo, known })).map((i) => ({ ...i, error: errors.get(i.run) }));
    await tell({ gh, repo, items, now: now(), say });
    const startable = (i) => !i.hand && !i.error && i.attempt < MAX_ATTEMPTS;
    if (!off && items.some((i) => startable(i) && i.class !== RECOVERY)) {
      const reading = await readPressure({ gh, repo, files });
      for (const cls of [READY, LATER]) {
        const why = holds(cls, reading);
        if (why) clearSince.delete(cls); else if (!clearSince.has(cls)) clearSince.set(cls, now());
        say({ class: cls, waits: why ?? false });
      }
    }
    const may = (i) => off || i.class === RECOVERY || now() - (clearSince.get(i.class) ?? Infinity) >= CLEAR_MS;
    // A higher class first; within one the oldest.
    for (const item of items.filter((i) => startable(i) && !i.busy && may(i)).sort((a, b) => a.class - b.class)) {
      try {
        const done = await startAgain(gh, item);
        if (done) started.push(item.run);
        say({ run: item.run, started: done });
        items = items.filter((i) => i !== item);
      } catch (e) {
        errors.set(item.run, line(e.message));
        item.error = errors.get(item.run);
        say({ run: item.run, error: item.error });
      }
    }
    await tell({ gh, repo, items, now: now(), say });
    // What only a hand can start keeps no sweep running; it stays in the report.
    if (!items.some(startable)) break;
    if (now() - began + CLEAR_MS > SWEEP_MS) {
      await gh.post(SWEEP + "/dispatches", { ref: "main", inputs: { admission_only: "true" } }, { retry: false });
      say({ next: "a new sweep goes on" });
      break;
    }
    await sleep(CLEAR_MS);
  }
  for (const i of await gh.all("/issues?state=open&labels=" + LABEL)) {
    if (i.user?.id === BOT_ID && i.title === FAILED_TITLE) await gh.patch("/issues/" + i.number, { state: "closed", state_reason: "completed" });
  }
  return { started };
}

const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));

export async function main(mode, env, { gh = client({ token: env.GITHUB_TOKEN, repo: env.GITHUB_REPOSITORY }), say = console.log, sleep = pause, now = Date.now, files } = {}) {
  const out = (lines) => env.GITHUB_OUTPUT && appendFileSync(env.GITHUB_OUTPUT, lines.join("\n") + "\n");
  if (mode === "busy") {
    let result;
    try { result = trainBusy(await activeTrains(gh)); }
    catch (e) { result = { busy: false, reason: "train status unreadable, running as usual: " + String(e.message).slice(0, 120) }; }
    say((result.busy ? "Skipping the hosted macOS job: " : "Running: ") + result.reason);
    out([`busy=${result.busy}`, `reason=${result.reason}`]);
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, (result.busy ? "Skipped: " : "Ran: ") + result.reason + "\n");
    return result;
  }
  const repo = env.GITHUB_REPOSITORY, off = env.MAC_ADMISSION === "off";
  if (mode === "admit") {
    const event = off ? {} : JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
    const fork = event.pull_request && event.pull_request.head?.repo?.full_name !== repo;
    const result = off ? { go: true, why: "MAC_ADMISSION is off" } : await admit({ gh, repo, files, sleep, say, event, ref: env.GITHUB_REF_NAME, commit: env.GITHUB_SHA, path: fileOf(env.GITHUB_WORKFLOW_REF).split("/").slice(2).join("/"),
      runId: Number(env.GITHUB_RUN_ID), attempt: Number(env.GITHUB_RUN_ATTEMPT), actor: env.GITHUB_TRIGGERING_ACTOR, asked: Number(env.AFTER_LANE ?? 0) });
    say(result.go ? "A hosted Mac is asked for: " + result.why
      : "::error title=Deferred, no Mac asked for (#4333)::" + line(result.why) + ". This is no result. " + (fork ? "The Mac sweep reports this run but starts none from a fork: a maintainer re-runs all its jobs."
        : "The Mac sweep starts this run again after two clear readings five minutes apart and reports it after 30 minutes. If it does not, re-run all jobs of this run."));
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, (result.go ? "Hosted Mac asked for: " : "Deferred, no Mac asked for: ") + line(result.why) + "\n");
    return result;
  }
  if (mode === "sweep") return sweep({ gh, repo, off, files, sleep, now, say: (o) => say(JSON.stringify(o)) });
  throw new Error("usage: busy.mjs busy | admit | sweep");
}

if (import.meta.url === "file://" + process.argv[1]) {
  const result = await main(process.argv[2], process.env);
  // A reading that was given up can still hold the process.
  process.exit(result.go === false ? 1 : 0);
}
