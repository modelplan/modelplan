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
//  - a pending result past the job's deadline fails (run.mjs), so a missing workflow never leaves the check pending.
// Every unknown is pending and every pending ends as a failure at the deadline: nothing here ever answers success for
// lack of evidence.
import { readFileSync } from "node:fs";
import {
  ANCHOR_WORKFLOW, COMPILE_CONTEXT, CONTEXT, DATA_SYNC, FAILURE, FILE_LIST_LIMIT, PENDING, QUEUE_WORKFLOWS, QUEUED_WAIT_MS, REPO,
  SUCCESS, ciState, dataSyncRunId, groupTimeout, guiLegState, isPrGuiRun, latestRuns, needsCompile, prPaths, prRunScope, queueCheckState,
  queueRunScope,
} from "../merge-gates/rules.mjs";
import { touchesWorkflows } from "../merge-gates/hosted.mjs";

export { FAILURE, PENDING, SUCCESS };
export const CHECKS = Object.freeze({ "linux-ok": "linux", "mac-ok": "mac" });
export const SELF_WORKFLOW = ".github/workflows/ci-ok.yml";
// The annotation title run.mjs writes and compare.mjs reads back. Keep it.
export const VERDICT_TITLE = "ci-ok verdict";

export const TABLE = JSON.parse(readFileSync(new URL("./checks.json", import.meta.url), "utf8"));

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

// ---- Pull request head ----
// pr: the pull request (number, user, head {sha, ref}, base {repo}); runs: every workflow run at the head; statuses: the
// head's commit statuses; files: the PR's changed files (null = not read yet).
export function judgePr({ cls, pr, runs, statuses = [], files = null, table = TABLE }) {
  const dataSync = dataSyncRunId(pr) != null;
  const paths = files ? prPaths(files) : [];
  // D314 as in the gate: hosted macOS legs never start on a pull request, so they are set aside unless the PR changes a
  // workflow (or its file list was cut off). Unknown files: not exempt.
  const hosted = !!files && !touchesWorkflows(paths) && files.length < FILE_LIST_LIMIT;
  const required = cls === "linux" ? (dataSync ? [ANCHOR_WORKFLOW, DATA_SYNC.repoChecks] : [ANCHOR_WORKFLOW]) : [];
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
export function judgeCommit({ cls, sha, queueRuns = [], queueStatuses = [], queueCheckRuns = [], desktopJobs = null, guiCover = null, desktopRunId = null, repo = REPO, now = Date.now(), table = TABLE }) {
  const runs = queueRuns.filter(ofClass(cls, table));
  const required = requiredQueue(cls, table);
  const scope = queueRunScope(repo);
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

// A pending result at the job's deadline is a failure: a check that cannot decide never reports success.
export function settle(result, { now = Date.now(), deadline = Infinity } = {}) {
  if (result.state === PENDING && now >= deadline) return { state: FAILURE, why: "no decision before the deadline: " + result.why };
  return result;
}

// The annotation line run.mjs writes; compare.mjs parses it back.
export const verdictLine = ({ check, state, sha, mode, why }) => check + " " + state + " sha=" + sha + " mode=" + mode + ": " + String(why ?? "").replace(/[\r\n]+/g, " ").slice(0, 1500);
export function parseVerdict(message) {
  const m = /^(linux-ok|mac-ok) (success|failure|pending) sha=([0-9a-f]{40}) mode=(shadow|enforce): ([\s\S]*)$/.exec(String(message ?? ""));
  return m ? { check: m[1], state: m[2], sha: m[3], mode: m[4], why: m[5] } : null;
}
