// SPDX-License-Identifier: MIT
// D587 v3 WP1 (owner 2026-12-06, "d508 可以推翻"): the Linux-only merge queue behind the repository variable QUEUE_MAC_MODE.
//
//   unset, unknown, "legacy" -> today's contract (D508: every macOS and GUI leg runs in the queue and gates the group).
//   "train"                  -> merge groups run no macOS or GUI leg and start no defer waiter; the gate judges a group by
//                               its Linux jobs (plus review, merge proof and the D489 visual report, unchanged). The macOS
//                               legs keep running on every main push (post-merge-hosted.yml files post-merge-red) and the
//                               GUI share in the nightly main run, until the v3 main train (WP2) replaces both.
// Rollback: QUEUE_MAC_MODE=legacy. A group built in train mode is then failed by the legacy gate (TRAIN_MARKER_STEP), so it
// is rebuilt with fresh legacy evidence instead of merging without its macOS legs.
//
// Only "train" activates. GitHub's expression == ignores case, so the workflows read "TRAIN" as "train"; this reader does the
// same, so a group's producers and its gate never disagree about the mode. Whitespace or any other value is legacy on both sides.
//
// Pure functions and tables, no I/O. Read from the default branch only (merge-gates.yml checks out main), never from the PR.
//
// Why a train-mode group cannot pass on a red Linux job (and why the classification below cannot be widened by PR code):
//  1. Jobs are classified one by one, not by workflow: ci.yml, repo-checks.yml, desktop.yml and others mix Linux jobs
//     with macOS legs. A job is set aside only when its workflow path AND display name are in TRAIN_LEGS, AND GitHub's own
//     job record places it where that kind runs: a macOS leg on a macOS runner (hosted macos-* or a self-hosted "macOS"
//     label), a defer waiter on a GitHub-hosted ubuntu runner. Every other job, a new or unknown one included, is required.
//  2. A group that contains a PR changing anything under .github/workflows/ gets no set-aside at all (hosted.mjs rule 3):
//     job names, labels and needs: edges then come from the candidate's workflow files.
//  3. No job outside the table may depend on a job in it (scripts/tests/queue-mac.test.mjs reads main's workflows), so a
//     skipped or unfinished macOS prerequisite never hides a Linux job that has not been created yet.
//  4. A run whose job list cannot be read is pending, never green; a required workflow whose whole run was skipped fails.
import { HOSTED_MAC_LEGS, HOSTED_RUNNER_GROUP, unassignedGroup } from "./hosted.mjs";

export const QUEUE_MAC_VARIABLE = "QUEUE_MAC_MODE";
export const TRAIN = "train";
export const LEGACY = "legacy";
export const queueMacMode = (value) => (typeof value === "string" && value.toLowerCase() === TRAIN ? TRAIN : LEGACY);

// desktop.yml queue-scope records this step when it took the macOS and GUI legs off a group in train mode. Keep the name:
// the legacy gate fails such a group (queueCommitState), so a rollback never merges one without its macOS legs.
export const TRAIN_MARKER_STEP = "macOS and GUI legs after merge (QUEUE_MAC_MODE=train)";

const DESKTOP = ".github/workflows/desktop.yml";
const MAC = "mac", WAITER = "waiter";
const MAC_TAIL_CALLERS = [
  ".github/workflows/ci.yml", ".github/workflows/repo-checks.yml", ".github/workflows/dock-host-port.yml",
  ".github/workflows/macos-distribution.yml", ".github/workflows/official-dock.yml", ".github/workflows/u10-candidate.yml",
  ".github/workflows/u11-native.yml", ".github/workflows/u14-engine-drive.yml", ".github/workflows/u14-macos.yml",
  ".github/workflows/u4-swift-wire.yml", ".github/workflows/u4b-engine-client.yml", ".github/workflows/u6-engine-store-core.yml",
  ".github/workflows/u7-credential-agent.yml", ".github/workflows/u7-helper-producer.yml",
  ".github/workflows/verification-pointer-helper.yml",
];
// Every job a merge group no longer runs in train mode: workflow path, YAML job id (for the tests), display-name pattern as the
// jobs API reports it (a reusable call is "<caller> / <called>"; a caller skipped before it expanded keeps its bare name), kind.
export const TRAIN_LEGS = Object.freeze([
  // The D314 table: GitHub-hosted macOS legs (here on any macOS runner: u11-native may run on the owner's non-GUI Mac).
  ...HOSTED_MAC_LEGS.map((l) => ({ workflow: l.workflow, key: l.key, name: l.name, kind: MAC })),
  // u11-native through trusted-mac.yml: every child of the caller (u11-native, probe, ...) is a macOS job or skipped.
  { workflow: ".github/workflows/u11-native.yml", key: "native", name: /^native \/ [^/]+$/, kind: MAC },
  // transport and sequences: the macOS callers of trusted-mac.yml (their Linux twins are transport-linux, sequences-linux).
  { workflow: ".github/workflows/u4b-engine-client.yml", key: "transport", name: /^transport(?: \/ [^/]+)?$/, kind: MAC },
  { workflow: ".github/workflows/u6-engine-store-core.yml", key: "sequences", name: /^sequences(?: \/ [^/]+)?$/, kind: MAC },
  // desktop.yml: the GUI leg (both pools), native-headless and their trusted-mac.yml children.
  { workflow: DESKTOP, key: "native", name: /^native \([^)/]*\)(?: \/ [^/]+)?$/, kind: MAC },
  { workflow: DESKTOP, key: "native-hosted", name: /^native-hosted \([^)/]*\)(?: \/ [^/]+)?$/, kind: MAC },
  { workflow: DESKTOP, key: "native-owner-gui", name: /^native-owner-gui \([^)/]*\)(?: \/ [^/]+)?$/, kind: MAC },
  { workflow: DESKTOP, key: "native-headless", name: /^native-headless \([^)/]*\)(?: \/ [^/]+)?$/, kind: MAC },
  // desktop.yml GUI plumbing on Linux runners: selection, the D488 waiter, pool choice, owner deferral and alerts.
  ...["gui-scope", "gui-defer", "gui-pool", "gui-owner-deferral", "gui-owner-unavailable", "gui-deferral-alert"]
    .map((key) => ({ workflow: DESKTOP, key, name: new RegExp(`^${key}$`), kind: WAITER })),
  // The D547 macOS tail waiter of every caller (the skipped caller reports as "mac-tail").
  ...MAC_TAIL_CALLERS.map((workflow) => ({ workflow, key: "mac-tail", name: /^mac-tail(?: \/ defer)?$/, kind: WAITER })),
]);
export const TRAIN_WORKFLOWS = Object.freeze([...new Set(TRAIN_LEGS.map((l) => l.workflow))]);

const labelsOf = (job) => (job?.labels ?? []).map(String);
// A macOS leg: GitHub's record places it on a macOS runner (hosted macos-*, or self-hosted with the "macOS" label).
export const onMacRunner = (job) => labelsOf(job).some((l) => /^macos/i.test(l));
// A waiter: GitHub-hosted Linux (ubuntu-* label, no self-hosted label, GitHub's hosted group or none assigned yet).
export function onHostedLinux(job) {
  const labels = labelsOf(job);
  if (!labels.length || labels.some((l) => /^self-hosted$/i.test(l))) return false;
  if (!unassignedGroup(job.runner_group_name) && job.runner_group_name !== HOSTED_RUNNER_GROUP) return false;
  return labels.some((l) => /^ubuntu-/i.test(l));
}

// workflowPath: the run's path (a reusable call reports its caller's path); job: one jobs-API record.
export function isTrainLeg(workflowPath, job) {
  if (!job) return false;
  const path = String(workflowPath ?? "").split("@")[0];
  const name = String(job.name ?? "");
  // A skipped job ran nowhere and decides nothing either way; any other state needs its placement proven.
  const skipped = job.status === "completed" && job.conclusion === "skipped";
  return TRAIN_LEGS.some((l) => l.workflow === path && l.name.test(name)
    && (skipped || (l.kind === MAC ? onMacRunner(job) : onHostedLinux(job))));
}

const OK = new Set(["success", "skipped", "neutral"]);
// One queue run judged by its jobs with the train legs set aside. Same shape as hosted.mjs runWithoutHostedLegs:
// {state, failed, waiting, hosted (the set-aside legs that are not green)} or null = judge the whole run as before.
export function runWithoutTrainLegs(run) {
  if (!run || run.conclusion === "startup_failure") return null;
  const green = run.status === "completed" && OK.has(run.conclusion);
  const jobs = run.jobs;
  if (!Array.isArray(jobs)) {
    // A green run needs no jobs (nothing in it failed); any other run is decided only by its jobs: unread = pending.
    if (green) return null;
    return { state: "pending", failed: [], waiting: [`${run.name ?? run.path}: jobs not read`], hosted: [] };
  }
  if (!jobs.length) return null; // no job at all (cancelled before any started): judged whole, so it fails
  const failed = [], waiting = [], hosted = [];
  let asidePending = false;
  for (const j of jobs) {
    if (isTrainLeg(run.path, j)) {
      const s = j.status !== "completed" ? "pending" : OK.has(j.conclusion) ? null : j.conclusion;
      if (s === "pending") asidePending = true;
      if (s) hosted.push({ name: j.name, state: s });
      continue;
    }
    if (j.status !== "completed") waiting.push(j.name);
    else if (!OK.has(j.conclusion)) failed.push(`${j.name} ${j.conclusion}`);
  }
  // An unfinished run with no unfinished set-aside leg is still running something not yet listed: wait for it.
  if (run.status !== "completed" && !asidePending) return null;
  return { state: failed.length ? "failure" : waiting.length ? "pending" : "success", failed, waiting, hosted };
}

// Check-run ids (= job ids) of the set-aside legs among runs whose jobs were read: queueCheckState and groupTimeout skip them.
export function trainJobIds(runs) {
  const ids = new Set();
  for (const r of runs) for (const j of r.jobs ?? []) if (isTrainLeg(r.path, j)) ids.add(j.id);
  return ids;
}

// The legacy gate's check that a queue commit was not built in train mode (desktop.yml queue-scope recorded the marker step).
export const builtInTrainMode = (desktopJobs) => (Array.isArray(desktopJobs) ? desktopJobs : []).some((j) => j.name === "queue-scope"
  && (j.steps ?? []).some((s) => s.name === TRAIN_MARKER_STEP && s.conclusion === "success"));
