// SPDX-License-Identifier: MIT
// WP3 phase 1 (shadow): the verdicts of the two fail-closed checks linux-ok and mac-ok. Pure functions, no I/O;
// run.mjs reads GitHub and feeds them, scripts/tests/ci-ok.test.mjs tests them.
//
// The CI half of modelplan-gates, split in two by workflow class (checks.json) and reported by GitHub Actions itself as
// check runs of .github/workflows/ci-ok.yml, which has no paths: filter, so both checks report on every pull_request and
// merge_group event, out-of-scope changes included. The primitives are the gate's own (rules.mjs ciState,
// queueCheckState, guiLegState, groupTimeout), imported from the default branch, so the shadow comparison measures the
// split and the reporting path, not two different readings of a run. Stricter than the gate:
//  - a required queue workflow whose whole run concluded "skipped" or "neutral" fails (no job ran: an unexpected skip);
// Every unknown is pending (run.mjs never waits: a later workflow_run event judges again): nothing here ever answers
// success for lack of evidence.
//
// WP3.1 (merge-pipeline-v2, Linux result): linux-ok no longer reads a run's conclusion or skipped jobs as green. Each
// Linux-producing workflow (checks.json producers) ends in an always-run final job "result" (final.mjs) that knows which of
// its jobs the in-workflow scope expected; linux-ok believes that job only, re-checks that no other Linux job of the run
// failed or was cancelled, and re-verifies every merge-group claim to reuse the PR head's result (same tree, base contained,
// and the PR head's own result green). A missing producer run, a result job that has not finished, and an unverified reuse
// are pending. The macOS legs of ci.yml and repo-checks.yml (checks.json producers.mac) are not in the result job's needs, but
// linux-ok still judges them directly, as it did before WP3.1, until WP3.2 gives them to mac-ok with the shared cover reader
// (AUD-03): mac-ok does not read those two workflows at all, so without this a failed leg would be seen by neither check.
import { readFileSync } from "node:fs";
import {
  ANCHOR_WORKFLOW, COMPILE_CONTEXT, CONTEXT, DATA_SYNC, FAILURE, FILE_LIST_LIMIT, PENDING, QUEUE_WORKFLOWS, QUEUED_WAIT_MS, REPO,
  SUCCESS, ciState, dataSyncRunId, groupTimeout, guiLegState, isPrGuiRun, latestRuns, needsCompile, prPaths, prRunScope, queueCheckState,
  queueRunScope, rerunPending,
} from "../merge-gates/rules.mjs";
import { touchesWorkflows } from "../merge-gates/hosted.mjs";

export { FAILURE, PENDING, SUCCESS };
export const CHECKS = Object.freeze({ "linux-ok": "linux", "mac-ok": "mac" });
export const SELF_WORKFLOW = ".github/workflows/ci-ok.yml";
// The annotation title run.mjs writes and compare.mjs reads back. Keep it.
export const VERDICT_TITLE = "ci-ok verdict";

export const TABLE = JSON.parse(readFileSync(new URL("./checks.json", import.meta.url), "utf8"));
// WP3.1: the final job every producing workflow ends in, and the scope step that records a merge-group reuse.
export const FINAL_JOB = "result";
export const REUSE_STEP = "scope: PR head results reused";
const BAD_JOB = new Set(["failure", "cancelled", "timed_out", "startup_failure", "action_required", "stale"]);

const wfPath = (r) => String(r?.path ?? r ?? "").split("@")[0];
// The class of a workflow path: "linux", "mac", or null for an ignored one. Unknown workflows are linux (fail closed).
export function classOf(path, table = TABLE) {
  const p = wfPath(path);
  if (Object.hasOwn(table.ignore ?? {}, p)) return null;
  return table.workflows?.[p] ?? "linux";
}
export const statusClass = (context, table = TABLE) => table.statuses?.[context] ?? "linux";
const ofClass = (cls, table) => (r) => classOf(r, table) === cls;
const statusesOf = (cls, statuses, table) => (statuses ?? []).filter((s) => s.context !== CONTEXT && statusClass(s.context, table) === cls);
export const requiredQueue = (cls, table = TABLE) => QUEUE_WORKFLOWS.filter((p) => classOf(p, table) === cls);

// ---- WP3.1: Linux producers ----
export function producerSpec(path, table = TABLE) {
  const p = wfPath(path);
  return p.startsWith(".github/") && Object.hasOwn(table.producers ?? {}, p) ? table.producers[p] : null;
}
export const producers = (table = TABLE) => Object.keys(table.producers ?? {}).filter((p) => p.startsWith(".github/"));
// A macOS leg (or its tail plumbing) of a producing workflow. Outside the result job's needs; WP3.2 moves it to mac-ok. Until
// then linux-ok judges it like any other job of the run (a failure fails, a running leg keeps it pending), and says so.
export const isMacJob = (spec, name) => (spec?.mac ?? []).some((m) => name === m || String(name ?? "").startsWith(m + " / "));
// Whether the run's scope job recorded a merge-group reuse of the PR head's result (a claim linux-ok re-verifies).
export function claimsReuse(jobs, spec) {
  if (!spec?.scope || !Array.isArray(jobs)) return false;
  return jobs.some((j) => j.name === spec.scope && (j.steps ?? []).some((s) => s.name === REUSE_STEP && s.conclusion === "success"));
}

// One producing workflow's run (the newest for its workflow) and its jobs (GET /actions/runs/{id}/jobs?filter=latest; null =
// not read). -> {state, why, reuse}. The final job decides; any other job of the run that ended failed or cancelled also fails
// it (a job left out of the final job's needs cannot hide, the macOS legs included until WP3.2); a job still running after the
// final job keeps it pending.
// A first-attempt failure stays pending while rerun-once may still retry it (WP7), as in the gate's ciState.
export function judgeProducerRun(run, jobs, spec, { now = Date.now() } = {}) {
  const name = run?.name ?? wfPath(run);
  if (run.status === "completed" && ["skipped", "neutral", "startup_failure", "action_required"].includes(run.conclusion))
    return { state: FAILURE, why: name + ": run " + run.conclusion + " (no result job ran)" };
  if (!Array.isArray(jobs)) return { state: PENDING, why: name + ": jobs not read" };
  const retry = () => run.run_attempt === 1 && (run.status !== "completed" || rerunPending(run, now));
  const finals = jobs.filter((j) => j.name === FINAL_JOB);
  if (finals.length > 1) return { state: FAILURE, why: name + ": more than one " + FINAL_JOB + " job" };
  const others = jobs.filter((j) => j.name !== FINAL_JOB);
  const label = (j) => j.name + " " + j.conclusion + (isMacJob(spec, j.name) ? " (macOS leg)" : "");
  const bad = others.filter((j) => j.status === "completed" && BAD_JOB.has(j.conclusion));
  const final = finals[0];
  if (bad.length) {
    if (!bad.some((j) => j.conclusion === "cancelled") && retry()) return { state: PENDING, why: name + ": " + bad.map(label).join(", ") + " (first attempt; one automatic retry may follow)" };
    return { state: FAILURE, why: name + ": " + bad.map(label).join(", ") };
  }
  if (!final) return run.status === "completed" ? { state: FAILURE, why: name + ": the run ended without its " + FINAL_JOB + " job" } : { state: PENDING, why: name + ": " + FINAL_JOB + " job not started" };
  if (final.status !== "completed") return { state: PENDING, why: "running: " + name };
  if (final.conclusion !== "success") {
    if (final.conclusion === "failure" && retry()) return { state: PENDING, why: name + ": " + FINAL_JOB + " failure (first attempt; one automatic retry may follow)" };
    return { state: FAILURE, why: name + ": " + FINAL_JOB + " " + final.conclusion };
  }
  const unfinished = others.filter((j) => j.status !== "completed");
  if (unfinished.length) return { state: PENDING, why: name + ": " + unfinished.map((j) => j.name).join(", ") + " still running" };
  return { state: SUCCESS, why: name + " result green", reuse: claimsReuse(jobs, spec) };
}

// A merge-group run that claims reuse: v = {treeEqual, baseContained, headSha, prRun, prJobs} read by run.mjs (null = not read).
export function judgeReuse(name, v, spec, { now = Date.now() } = {}) {
  if (!v) return { state: PENDING, why: name + ": reuse claim not verified yet" };
  if (!v.treeEqual || !v.baseContained) return { state: FAILURE, why: name + ": claims to reuse the PR head's result, but the group commit's tree is not the head's or the head lacks the base" };
  // Astra r1 finding 4: the scope job claims reuse only after it found this run green, so a completed read without it refutes the
  // claim (a dispatch-only head, e.g. a data-sync PR): waiting would wait for evidence that never arrives.
  if (!v.prRun) return { state: FAILURE, why: name + ": claims to reuse PR head " + String(v.headSha ?? "").slice(0, 8) + ", which has no pull_request run of this workflow" };
  const r = judgeProducerRun(v.prRun, v.prJobs, spec, { now });
  if (r.state === SUCCESS && r.reuse) return { state: FAILURE, why: name + ": the reused PR head run itself claims reuse" };
  return r.state === SUCCESS ? { state: SUCCESS, why: name + " reused PR head " + String(v.headSha).slice(0, 8) + " (verified)" } : { ...r, why: "PR head " + String(v.headSha ?? "").slice(0, 8) + " " + r.why };
}

// linux-ok over one commit's runs. runs: every workflow run at the commit; jobsByRun: {runId: jobs}; reused: {path: reuse
// read} for runs that claim reuse; required: the producer workflows that must have a run here.
export function judgeLinux({ runs = [], jobsByRun = {}, statuses = [], required = [], scope, reused = {}, now = Date.now(), table = TABLE }) {
  const latest = latestRuns((runs ?? []).filter(ofClass("linux", table)), scope);
  const failed = [], waiting = [];
  for (const r of latest) {
    const spec = producerSpec(r, table);
    if (!spec) {
      // A Linux-class workflow that is not a producer (review-label.yml, an unknown one): its run conclusion, as the gate reads it.
      const c = ciState([r], [], { required: [], scope: () => true, now });
      if (c.state === FAILURE) failed.push(c.why.replace(/^failed: /, ""));
      else if (c.state === PENDING) waiting.push(r.name);
      continue;
    }
    let v = judgeProducerRun(r, jobsByRun[r.id] ?? null, spec, { now });
    if (v.state === SUCCESS && v.reuse) v = judgeReuse(r.name, reused[wfPath(r)] ?? null, spec, { now });
    if (v.state === FAILURE) failed.push(v.why);
    else if (v.state === PENDING) waiting.push(v.why);
  }
  for (const s of statusesOf("linux", statuses, table)) {
    if (s.state === "pending") waiting.push(s.context);
    else if (s.state !== "success") failed.push(s.context + " " + s.state);
  }
  if (failed.length) return { state: FAILURE, why: "failed: " + failed.join("; ") };
  const missing = required.filter((p) => !latest.some((r) => wfPath(r) === p));
  if (missing.length) return { state: PENDING, why: "waiting for " + missing.join(", ") + " to start" };
  if (waiting.length) return { state: PENDING, why: waiting.join("; ") };
  return { state: SUCCESS, why: "linux results green" };
}
// The producer runs at a commit whose jobs linux-ok must read (the newest run per workflow, in scope).
export const producerRuns = (runs, scope, table = TABLE) => latestRuns((runs ?? []).filter(ofClass("linux", table)), scope).filter((r) => producerSpec(r, table));
// Astra r1 finding 2: the jobs linux-ok read for each producer run (GET .../jobs, read after the Checks API, so the fresher record),
// each carrying its run id, for the timeout rule (rules.mjs groupTimeout matches them to their run by run_id).
export const jobsWithRun = (jobsByRun) => Object.entries(jobsByRun ?? {}).flatMap(([id, jobs]) => (Array.isArray(jobs) ? jobs : []).map((j) => ({ ...j, run_id: j.run_id ?? Number(id) })));

// ---- Pull request head ----
// pr: the pull request (number, user, head {sha, ref}, base {repo}); runs: every workflow run at the head; statuses: the
// head's commit statuses; files: the PR's changed files (null = not read yet).
export function judgePr({ cls, pr, runs, statuses = [], files = null, jobsByRun = {}, now = Date.now(), table = TABLE }) {
  const dataSync = dataSyncRunId(pr) != null;
  // WP3.1: every producer runs on every pull request (scope inside the workflow), so all are required; a data-sync PR (opened by
  // the Actions bot, which starts no pull_request workflow) keeps the gate's admission pair. No file list: scope is the workflows'.
  if (cls === "linux")
    return judgeLinux({ runs: (runs ?? []).filter((r) => !isPrGuiRun(r)), jobsByRun, statuses, scope: prRunScope(pr), now, table,
      required: dataSync ? [ANCHOR_WORKFLOW, DATA_SYNC.repoChecks] : producers(table) });
  const paths = files ? prPaths(files) : [];
  // D314 as in the gate: hosted macOS legs never start on a pull request, so they are set aside unless the PR changes a
  // workflow (or its file list was cut off). Unknown files: not exempt.
  const hosted = !!files && !touchesWorkflows(paths) && files.length < FILE_LIST_LIMIT;
  const required = [];
  const own = statusesOf(cls, statuses, table);
  const ci = ciState((runs ?? []).filter((r) => !isPrGuiRun(r)).filter(ofClass(cls, table)), own, { required, scope: prRunScope(pr), hosted });
  if (ci.state !== SUCCESS) return ci;
  if (!files) return { state: PENDING, why: "changed files not read" };
  // Owner D374 as in the gate: a native head needs a green mac-compile status at this head.
  if (cls === "mac" && !dataSync && (needsCompile(paths) || files.length >= FILE_LIST_LIMIT) && !own.some((s) => s.context === COMPILE_CONTEXT && s.state === "success"))
    return { state: PENDING, why: "waiting for mac-compile at this head" };
  return ci;
}

// ---- One merge-queue commit ----
// The gate's queueCommitState for one class: its required queue workflows, their runs and check runs, and (mac-ok) the GUI leg
// of desktop.yml with its verified cover. desktopJobs: the desktop run's jobs (null only when there is no desktop run).
export function judgeCommit({ cls, sha, queueRuns = [], queueStatuses = [], queueCheckRuns = [], desktopJobs = null, guiCover = null, desktopRunId = null, jobsByRun = {}, reused = {}, repo = REPO, now = Date.now(), table = TABLE }) {
  const runs = queueRuns.filter(ofClass(cls, table));
  const required = requiredQueue(cls, table);
  const scope = queueRunScope(repo);
  if (cls === "linux") {
    const ci = judgeLinux({ runs, jobsByRun, statuses: queueStatuses, required, scope, reused, now, table });
    if (ci.state !== PENDING) return ci;
    // All check runs and the fresh Jobs records of every producer run, macOS legs included: linux-ok waits for those legs until
    // WP3.2 (finding 1), so their caps apply here too; a stale queued Checks record of a picked-up job never fires (finding 2).
    const fired = groupTimeout(runs, queueCheckRuns, repo, now, jobsWithRun(jobsByRun));
    if (fired) return { state: FAILURE, why: "timed out (" + fired + "); " + ci.why };
    const starts = runs.filter(scope).map((r) => Date.parse(r.created_at)).filter(Number.isFinite);
    if (/^waiting for /.test(ci.why) && starts.length && now - Math.min(...starts) > QUEUED_WAIT_MS)
      return { state: FAILURE, why: "timed out (queued cap: " + ci.why + ")" };
    return ci;
  }
  // Stricter: a required workflow's run that ran no job at all is an unexpected skip, not a pass.
  const skipped = latestRuns(runs, scope).filter((r) => required.includes(wfPath(r)) && r.status === "completed" && ["skipped", "neutral"].includes(r.conclusion));
  if (skipped.length) return { state: FAILURE, why: "required run skipped: " + skipped.map((r) => r.name).join(", ") };
  let ci = ciState(runs, statusesOf(cls, queueStatuses, table), { required, scope, hosted: false });
  if (ci.state === SUCCESS) ci = queueCheckState(runs, queueCheckRuns, repo, { hosted: false });
  if (ci.state === SUCCESS && cls === "mac") {
    const desktop = latestRuns(runs, scope).find((r) => wfPath(r) === ".github/workflows/desktop.yml");
    // guiLegState reads "not read" as success; here a desktop run without its job list is pending, never green.
    if (desktop && !Array.isArray(desktopJobs)) return { state: PENDING, why: "desktop jobs not read" };
    ci = guiLegState(desktopJobs, { cover: guiCover, groupSha: sha, runId: desktopRunId, repo });
  }
  if (ci.state === PENDING) {
    const fired = groupTimeout(runs, queueCheckRuns, repo, now, cls === "mac" ? (desktopJobs ?? []) : []);
    if (fired) return { state: FAILURE, why: "timed out (" + fired + "); " + ci.why };
    const starts = runs.filter(scope).map((r) => Date.parse(r.created_at)).filter(Number.isFinite);
    if (/^waiting for /.test(ci.why) && starts.length && now - Math.min(...starts) > QUEUED_WAIT_MS)
      return { state: FAILURE, why: "timed out (queued cap: " + ci.why + ")" };
  }
  return ci;
}

// ---- The group: the head commit and every earlier entry below it (HEADGREEN merges them all on the head's checks) ----
// head, members: judgeCommit results; members carry {sha}. Failure first, then pending, as the gate's evaluateGroup.
export function judgeGroup(head, members = []) {
  const legs = [{ name: "group", ...head }, ...members.map((m) => ({ name: "group member " + String(m.sha ?? "").slice(0, 8), ...m }))];
  const bad = legs.find((l) => l.state === FAILURE) ?? legs.find((l) => l.state !== SUCCESS);
  if (bad) return { state: bad.state === FAILURE ? FAILURE : PENDING, why: bad.name + " " + bad.why };
  return { state: SUCCESS, why: members.length ? "group and " + members.length + " earlier entries green" : "group green" };
}

// The annotation line run.mjs writes; compare.mjs parses it back.
export const verdictLine = ({ check, state, sha, mode, why }) => check + " " + state + " sha=" + sha + " mode=" + mode + ": " + String(why ?? "").replace(/[\r\n]+/g, " ").slice(0, 1500);
export function parseVerdict(message) {
  const m = /^(linux-ok|mac-ok) (success|failure|pending) sha=([0-9a-f]{40}) mode=(shadow|enforce): ([\s\S]*)$/.exec(String(message ?? ""));
  return m ? { check: m[1], state: m[2], sha: m[3], mode: m[4], why: m[5] } : null;
}
