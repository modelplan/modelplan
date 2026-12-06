// SPDX-License-Identifier: MIT
// WP3.2 (AUD-03): paired fixtures for the shared macOS/GUI cover reader (scripts/merge-gates/mac-cover.mjs). Each case is one
// combined queue commit G: every queue workflow has a run at G; the cases make ci.yml (and repo-checks.yml) defer their macOS
// legs to a later group C (D547), or make desktop.yml defer or skip its GUI leg (D488). Both evaluators must reach the same
// verdict on G: modelplan-gates (rules.mjs queueCommitState) and ci-ok mac-ok (scripts/ci-ok/judge.mjs judgeCommit "mac"), each
// over the evidence the shared reader returns.
import { DESKTOP_WORKFLOW, GUI_COVERED_STEP, GUI_COVER_TITLE, GUI_DEFER_JOB, GUI_NOT_NEEDED_STEP, MAC_COVERED_STEP, MAC_RAN_STEP, MAC_TAIL_JOB, QUEUE_WORKFLOWS, COVER_DEADLINE_MS } from "../../merge-gates/rules.mjs";

export const REPO = "modelplan/modelplan";
export const G = "1".repeat(40), C = "c".repeat(40), M = "2".repeat(40);
export const T0 = Date.parse("2026-12-06T09:00:00Z");
export const NOW = T0 + 10 * 60000;
const CI = ".github/workflows/ci.yml", RC = ".github/workflows/repo-checks.yml";
const LEG = { [CI]: "claude-code-macos", [RC]: "notices-macos" };
let id = 1000;
const job = (name, conclusion = "success", steps = []) => ({ id: id++, name, status: conclusion ? "completed" : "in_progress", conclusion, steps: steps.map((s) => ({ name: s, conclusion: "success" })) });
const run = (path, sha, pr, over = {}) => ({ id: id++, workflow_id: path, path, name: path.split("/").pop(), event: "merge_group", status: "completed", conclusion: "success", run_attempt: 2,
  head_sha: sha, head_branch: "gh-readonly-queue/main/pr-" + pr + "-" + M, head_repository: { full_name: REPO }, check_suite_id: id++, created_at: new Date(T0).toISOString(), run_started_at: new Date(T0).toISOString(), ...over });
// G's deferred run: green, its macOS leg skipped, the defer job recording "covered by a later group".
const deferred = (path) => ({ run: run(path, G, 7), jobs: [job("checks"), job(MAC_TAIL_JOB, "success", [MAC_COVERED_STEP]), job(LEG[path], "skipped")] });
// C's covering run: its macOS legs selected and run (leg conclusion as given; null = still running).
const covering = (path, leg = "success", over = {}) => {
  const r = run(path, C, 8, over);
  if (leg === null) Object.assign(r, { status: "in_progress", conclusion: null });
  return { run: r, jobs: [job("checks"), job(MAC_TAIL_JOB, "success", [MAC_RAN_STEP]), job(LEG[path], leg)] };
};
// desktop.yml at G: GUI not needed (the default), skipped without a deferral, or deferred to C's desktop run.
const GUI = "native (macos-latest) / native (macos-latest)", HL = "native-headless (macos-latest) / native-headless (macos-latest)";
const desk = {
  notNeeded: () => [job("queue-scope", "success", [GUI_NOT_NEEDED_STEP]), job("native (${{ matrix.os }})", "skipped")],
  skipped: () => [job("queue-scope"), job("gui-scope"), job(GUI_DEFER_JOB), job("native (${{ matrix.os }})", "skipped"), job("native-hosted (${{ matrix.os }})", "skipped")],
  deferred: () => [job("queue-scope"), job("gui-scope"), job(GUI_DEFER_JOB, "success", [GUI_COVERED_STEP]), job("native (${{ matrix.os }})", "skipped")],
};
const guiCoverRun = (leg = "success", over = {}) => {
  const r = run(DESKTOP_WORKFLOW, C, 8, over);
  if (leg === null) Object.assign(r, { status: "in_progress", conclusion: null });
  return { run: r, jobs: [job("gui-scope"), job(GUI, leg), job(HL), job("cockpit-spi-tests"), job("app-smoke")] };
};

// One case: { name, expect, why, deferred, covers, contains, unreadable, desktop, guiCover, now }.
export function cases() {
  const mac = (name, expect, o = {}) => ({ name, expect, why: o.why ?? null, deferred: o.deferred ?? [deferred(CI)], covers: "covers" in o ? o.covers : [covering(CI)],
    contains: o.contains ?? [C], unreadable: o.unreadable ?? null, desktop: desk.notNeeded(), guiCover: null, now: o.now ?? NOW, oneLegSet: o.oneLegSet ?? null });
  const gui = (name, expect, desktop, cover, o = {}) => ({ name, expect, why: o.why ?? null, deferred: [], covers: [], contains: o.contains ?? [C], unreadable: o.unreadable ?? null,
    desktop, guiCover: cover, now: o.now ?? NOW });
  return [
    // D547 macOS covers
    mac("valid tail coverage", "success"),
    mac("missing cover (no later merge_group run)", "failure", { covers: [], why: /no covering run/ }),
    mac("unreadable cover list", "failure", { unreadable: "covers", why: /no covering run/ }),
    mac("unreadable jobs of the deferred run", "pending", { unreadable: "deferred-jobs", why: /jobs not read/ }),
    mac("discarded cover (its commit does not contain G)", "failure", { contains: [], why: /no covering run/ }),
    mac("failed cover (its macOS leg failed)", "failure", { covers: [covering(CI, "failure")], why: /no covering run/ }),
    mac("unexpectedly skipped leg in the cover", "failure", { covers: [covering(CI, "skipped")], why: /no covering run/ }),
    mac("stale green attempt followed by a red one", "failure", { covers: [covering(CI, "failure", { run_attempt: 3, conclusion: "failure" })], why: /no covering run/ }),
    mac("cover from another repository", "failure", { covers: [covering(CI, "success", { head_repository: { full_name: "someone/fork" } })], why: /no covering run/ }),
    mac("pending deferral: the covering run is still going", "pending", { covers: [covering(CI, null)], why: /covering run \d+ has not finished/ }),
    mac("pending deferral past the cover deadline", "failure", { covers: [covering(CI, null)], now: T0 + COVER_DEADLINE_MS() + 60000, why: /still unfinished after/ }),
    mac("one Mac leg set covers both deferred workflows", "success", { deferred: [deferred(CI), deferred(RC)], covers: [covering(CI), covering(RC)], oneLegSet: C }),
    // D488 desktop GUI leg, judged last
    gui("GUI share not needed", "success", desk.notNeeded(), null),
    gui("unexpectedly skipped tail GUI leg (no deferral)", "failure", desk.skipped(), null, { why: /GUI leg skipped or missing/ }),
    gui("GUI deferred with a valid cover", "success", desk.deferred(), guiCoverRun()),
    gui("GUI deferred, cover still going", "pending", desk.deferred(), guiCoverRun(null), { why: /GUI leg deferred: covering run \d+ has not finished/ }),
    gui("GUI deferred, cover red", "failure", desk.deferred(), guiCoverRun("failure", { conclusion: "failure" }), { why: /GUI leg deferred/ }),
    gui("GUI deferred, cover discarded (does not contain G)", "failure", desk.deferred(), guiCoverRun(), { contains: [], why: /does not contain this group commit/ }),
    gui("GUI deferred, cover record unreadable", "failure", desk.deferred(), guiCoverRun(), { unreadable: "gui-record", why: /could not be read/ }),
  ];
}

// G's queue runs (every queue workflow; the deferred ones from the case), the desktop run, and the injected I/O of the shared reader.
export function world(c) {
  const desktopRun = run(DESKTOP_WORKFLOW, G, 7);
  const deferredPaths = new Set(c.deferred.map((d) => d.run.path));
  const queueRuns = QUEUE_WORKFLOWS.map((p) => p === DESKTOP_WORKFLOW ? desktopRun : deferredPaths.has(p) ? { ...c.deferred.find((d) => d.run.path === p).run } : run(p, G, 7));
  const jobsOf = new Map([...c.deferred, ...c.covers].map((x) => [x.run.id, x.jobs]));
  jobsOf.set(desktopRun.id, c.desktop);
  if (c.guiCover) jobsOf.set(c.guiCover.run.id, c.guiCover.jobs);
  const deferJob = c.desktop.find((j) => j.name === GUI_DEFER_JOB);
  const deps = {
    repo: REPO,
    runJobs: async (r) => {
      if (c.unreadable === "deferred-jobs" && c.deferred.some((d) => d.run.id === r.id)) throw new Error("HTTP 502");
      return jobsOf.get(r.id) ?? [];
    },
    mergeGroupRuns: async (file) => {
      if (c.unreadable === "covers") throw new Error("HTTP 502");
      return c.covers.map((x) => x.run).filter((r) => r.path.endsWith("/" + file));
    },
    contains: async (groupSha, coverSha) => groupSha === G && c.contains.includes(coverSha),
    annotations: async (jobId) => {
      if (c.unreadable === "gui-record") throw new Error("HTTP 502");
      return c.guiCover && deferJob && jobId === deferJob.id ? [{ title: GUI_COVER_TITLE, annotation_level: "notice", message: "run=" + c.guiCover.run.id + " sha=" + C }] : [];
    },
    getRun: async (runId) => { if (c.guiCover?.run.id === runId) return c.guiCover.run; throw new Error("HTTP 404"); },
  };
  return { queueRuns, desktopRun, desktopJobs: c.desktop, deps };
}
