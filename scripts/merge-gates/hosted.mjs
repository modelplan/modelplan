// SPDX-License-Identifier: MIT
// D508 (owner 2026-11-30) supersedes this for merge groups: the legs below now run in the merge queue and gate it (a leg that
// can turn main red must run before the merge). A pull request still never starts them and still sets them aside.
// D314 item 2 (owner 2026-11-19): GitHub-hosted macOS legs no longer gate a merge. They waited 15-47 min for a runner,
// were cancelled and flaked on wall-clock timing (process review 11-19), stopping whole merge groups. They now run in the
// main train and report through post-merge-hosted.yml (one `post-merge-red` issue), which never stops the line.
// Self-hosted legs (mac-compile, the native GUI leg, native-headless) and every Linux job stay required.
//
// Pure functions, no I/O; rules.mjs (ciState, queueCheckState) and post-merge.mjs use them.
//
// Why PR code cannot widen the exemption (a renamed or relabelled job stays required):
//  1. The table below is read from the default branch (merge-gates.yml checks out main), never from the PR.
//  2. A job is exempt only when ALL of these hold: its workflow path and job name are in the table, AND GitHub's own
//     job record says it ran (or is queued) on a GitHub-hosted macOS runner: runner group "GitHub Actions" and a
//     macos-* label, never a self-hosted label. So a table job that the owner's variables route to a self-hosted Mac
//     is required again, and a self-hosted job renamed to a table name is still on a self-hosted runner.
//  3. A PR (or any PR in a merge group) that changes a file under .github/workflows/ gets no exemption at all: the
//     job names, runner labels and needs: edges GitHub reports then come from main's workflow definitions. Without
//     this rule a PR could move native-headless into a table slot (rename + relabel to macos-latest) and pass.
//  4. No job may depend on a table job (tests/merge-gates-hosted.test.mjs reads main's workflows): a required job
//     that waited for a hosted leg could otherwise be not yet created when its run is judged.

export const HOSTED_RUNNER_GROUP = "GitHub Actions";

// Every GitHub-hosted macOS job that PRs or merge groups start, by workflow and display name (as the jobs and
// check-runs APIs name it; a reusable-workflow job is "<caller> / <called>"). `key` is the YAML job id, for the tests.
// Not here, so required whatever runner they get: desktop.yml native / native-hosted / native-owner-gui (the GUI leg),
// native-headless, and mac-compile.yml (a self-hosted check that reports as a commit status).
export const HOSTED_MAC_LEGS = Object.freeze([
  { workflow: ".github/workflows/ci.yml", key: "claude-code-macos", name: /^claude-code-macos$/ },
  { workflow: ".github/workflows/desktop.yml", key: "app-smoke", name: /^app-smoke$/ },
  { workflow: ".github/workflows/desktop.yml", key: "cockpit-spi-tests", name: /^cockpit-spi-tests$/ },
  { workflow: ".github/workflows/dock-host-port.yml", key: "contracts", name: /^contracts$/ },
  { workflow: ".github/workflows/macos-distribution.yml", key: "neutral-build", name: /^neutral-build$/ },
  { workflow: ".github/workflows/official-dock.yml", key: "geometry", name: /^geometry$/ },
  { workflow: ".github/workflows/repo-checks.yml", key: "notices-macos", name: /^notices-macos$/ },
  { workflow: ".github/workflows/u10-candidate.yml", key: "candidate", name: /^candidate$/ },
  { workflow: ".github/workflows/u11-native.yml", key: "native", name: /^native \/ u11-native \(macos-15\)$/ },
  { workflow: ".github/workflows/u14-engine-drive.yml", key: "engine-drive", name: /^engine-drive \(macos-latest\)$/ },
  { workflow: ".github/workflows/u14-macos.yml", key: "macos-skeleton", name: /^macos-skeleton$/ },
  { workflow: ".github/workflows/u4-swift-wire.yml", key: "swift-decoder", name: /^swift-decoder$/ },
  { workflow: ".github/workflows/u7-credential-agent.yml", key: "fake-contract", name: /^fake-contract$/ },
  { workflow: ".github/workflows/u7-helper-producer.yml", key: "universal-helper", name: /^universal-helper$/,
    keepsPush: "supplies the pinned credential helper, and the pin needs a wholly green run: any other red train leg would spoil it" },
  { workflow: ".github/workflows/verification-pointer-helper.yml", key: "pointer-helper", name: /^pointer-helper$/ },
]);

export const HOSTED_WORKFLOWS = Object.freeze([...new Set(HOSTED_MAC_LEGS.map((l) => l.workflow))]);

// Every table leg's `if:` (or its matrix `os:` list) carries this guard, so it never starts on pull_request or
// merge_group: a PR or group run then finishes without waiting for a hosted runner and its workflow_run re-evaluates
// the gate (merge-gates.yml has no job-level trigger: workflow_job is a webhook, not an Actions event). After the merge the
// main train (train.yml) runs them; they also run by workflow_dispatch on any branch. post-merge-hosted.yml reports them.
// Exceptions, all callers of the pinned trusted-mac.yml, which alone decides the runner (workflow-policy.mjs forbids
// any other workflow line that names the self-hosted route or its variable value):
//  - u11-native: D587 WP5 made it a plain table leg (no pull_request run, whatever MAC_CI_NONGUI says), so no PR head
//    reaches an owner Mac; merge groups and main keep it.
//  - transport and sequences (u4b, u6): D512 routes their macOS leg to hosted macos-15 on every event (the caller passes
//    os: macos-15, so the pinned trusted-mac.yml never picks the owner Macs). They are TRAIN_OWN_LEGS, not table rows: the main
//    train runs them as its own jobs (train-transport, train-sequences), not through these workflows. D890 (owner 2026-12-15):
//    like the table legs they no longer start on a pull_request (PR_SKIP on the caller's if:), because the hosted queue made them
//    wait 70 to 106 min (p90) and in 556 PR runs since 12-03 no Mac failure came from the tests themselves: transport-linux and
//    sequences-linux run the same task on every PR and stay required. Merge groups still run the macOS leg (D508, mac-tail).
// Checked against main's workflows by tests/merge-gates-hosted.test.mjs.
// D508 (owner 2026-11-30): the guard no longer names merge_group. A group runs the legs (each workflow has a merge_group
// trigger and a queue-scope job), and rules.mjs evaluateGroup no longer sets them aside; only a pull_request skips them.
// #1477 (12-15): a push to main ran every leg a second time beside the train, on the same few hosted Macs. While
// vars.MAIN_TRAIN is on, a workflow's own push run skips them. A workflow the train CALLS sees the train's own event, which is
// push too, so the guard must let that caller through (a bare event_name != 'push' would empty the train of its legs). With
// the train off, nothing else runs after a merge, so the push runs carry the legs again: no switch leaves main unproven.
export const TRAIN_CALLER = "startsWith(github.workflow_ref, 'modelplan/modelplan/.github/workflows/train.yml@')";
export const PUSH_SKIP = `(github.event_name != 'push' || vars.MAIN_TRAIN != 'on' || ${TRAIN_CALLER})`;
export const PR_SKIP = "github.event_name != 'pull_request'";
export const PRE_MERGE_SKIP = `${PR_SKIP} && ${PUSH_SKIP}`;
// The guard a table leg ends with. keepsPush (a reason): the train does not replace its push run.
export const legSkip = (leg) => (leg.keepsPush ? PR_SKIP : PRE_MERGE_SKIP);
// Three more macOS legs outside the table skip the push the same way; the train runs each as its own job (never through the
// workflow that holds it), so their guard needs no caller exception. job: the name in the train run (train/policy.json).
export const TRAIN_OWN_SKIP = "(github.event_name != 'push' || vars.MAIN_TRAIN != 'on')";
// pr + linux (D890): the leg also never starts on a pull_request. pr = its job name there (a skipped job, or an older run's queued
// one, is set aside by the PR gate like a table leg); linux = the Linux twin that proves the same task and must have run green.
export const TRAIN_OWN_LEGS = Object.freeze([
  { workflow: ".github/workflows/desktop.yml", key: "native-headless", job: "train-native-headless / native-headless (macos-latest)" },
  { workflow: ".github/workflows/u4b-engine-client.yml", key: "transport", job: "train-transport / transport",
    pr: /^transport \/ transport \(macos-15\)$/, linux: /^transport \(ubuntu-latest\)(?: \/ .+)?$/ },
  { workflow: ".github/workflows/u6-engine-store-core.yml", key: "sequences", job: "train-sequences / sequences",
    pr: /^sequences \/ sequences \(macos-15\)$/, linux: /^sequences \(ubuntu-latest\)(?: \/ .+)?$/ },
]);
const prLegs = (workflowPath) => TRAIN_OWN_LEGS.filter((l) => l.pr && l.workflow === String(workflowPath ?? "").split("@")[0]);
// A TRAIN_OWN_LEGS macOS job a pull_request does not start: set aside by the PR gate (hosted legs only; merge groups never read this).
export function isPrAsideLeg(workflowPath, job) {
  return !!job && prLegs(workflowPath).some((l) => l.pr.test(String(job.name ?? ""))) && onHostedMac(job);
}

// Every job that can start on a macOS runner for a pull_request skips it (PR_SKIP: the table above and TRAIN_OWN_LEGS) or is in
// this closed list, each with the reason neither Linux nor the main train can prove it before the merge. A new Mac job on a
// pull_request that is in neither fails tests/merge-gates-hosted.test.mjs; add it to the table (or TRAIN_OWN_LEGS) first.
export const PR_MAC_EXCEPTIONS = Object.freeze([
  { workflow: ".github/workflows/desktop.yml", key: "native-headless",
    why: "runs the app-integration tests against AppKit in a PR that changes Mac code (pr-scope); Linux has no AppKit and the train runs it only after the merge" },
  { workflow: ".github/workflows/mac-compile-runner-smoke.yml", key: "smoke",
    why: "exercises the PR's own copy of scripts/mac-compile/run.sh; the compile Macs run main's trusted copy, so neither Linux nor the train sees an edit of it" },
  { workflow: ".github/workflows/macos-updater-compile.yml", key: "compile",
    why: "compiles the MODELPLAN_SPARKLE=1 updater path that no other workflow builds; only a PR touching those files starts it" },
]);

// A path that can change job names, runner labels or needs: edges. Any workflow, not only the table's: reusable
// workflows (trusted-mac.yml) name the called jobs.
const WORKFLOW_RE = /^\.github\/workflows\//;
export const touchesWorkflows = (paths) => paths.some((p) => WORKFLOW_RE.test(p));

// GitHub's record of where a job runs. A started job carries its runner group; a job that never got a runner (queued,
// or cancelled while waiting: run 44387199596) carries only the requested labels, and GitHub then reports the group as
// null, missing or "" (with runner_group_id 0, runner_name ""). Every such "no runner assigned" form counts as unassigned
// and is decided by the labels; any named group other than GitHub's hosted one, and any self-hosted label, is required.
export const unassignedGroup = (g) => g === null || g === undefined || g === "";
export function onHostedMac(job) {
  const labels = (job?.labels ?? []).map(String);
  if (!labels.length || labels.some((l) => /^self-hosted$/i.test(l))) return false;
  if (!unassignedGroup(job.runner_group_name) && job.runner_group_name !== HOSTED_RUNNER_GROUP) return false;
  return labels.some((l) => /^macos-/i.test(l));
}

// workflowPath: the run's `path` (a reusable call reports its caller's path); job: one jobs-API record.
export function isHostedMacLeg(workflowPath, job) {
  const path = String(workflowPath ?? "").split("@")[0];
  return !!job && HOSTED_MAC_LEGS.some((l) => l.workflow === path && l.name.test(String(job.name ?? ""))) && onHostedMac(job);
}

const OK = new Set(["success", "skipped", "neutral"]);

// The run's state with its hosted macOS legs set aside, or null when the jobs cannot decide it (no jobs read, an empty
// list, a startup failure, or no hosted leg involved at all): the caller then judges the whole run as before.
// Returns {state: "success"|"pending"|"failure", failed: [job names], waiting: [job names], hosted: [{name, state}]}.
export function runWithoutHostedLegs(run) {
  const jobs = run?.jobs;
  if (!Array.isArray(jobs) || !jobs.length || run.conclusion === "startup_failure") return null;
  const failed = [], waiting = [], hosted = [];
  for (const j of jobs) {
    if (isHostedMacLeg(run.path, j) || isPrAsideLeg(run.path, j)) {
      const s = j.status !== "completed" ? "pending" : OK.has(j.conclusion) ? null : j.conclusion;
      if (s) hosted.push({ name: j.name, state: s });
      continue;
    }
    if (j.status !== "completed") waiting.push(j.name);
    else if (!OK.has(j.conclusion)) failed.push(`${j.name} ${j.conclusion}`);
  }
  // D890: a run of u4b or u6 is judged by its Linux twin even when its macOS leg was skipped: that leg must have run and passed.
  const twins = prLegs(run.path).filter((l) => !jobs.some((j) => l.linux.test(String(j.name ?? "")) && j.status === "completed" && j.conclusion === "success"));
  for (const l of twins) {
    const seen = jobs.filter((j) => l.linux.test(String(j.name ?? "")));
    if (!seen.length) (run.status === "completed" ? failed : waiting).push(`${l.key} Linux leg missing`);
    else if (seen.some((j) => j.status === "completed" && j.conclusion === "skipped") && !seen.some((j) => j.status !== "completed"))
      failed.push(`${seen[0].name} skipped (the Linux leg is required)`);
  }
  if (!hosted.length && !twins.length) return null;
  // An unfinished run whose hosted leg has already finished is still running something else: wait for it.
  if (run.status !== "completed" && !hosted.some((h) => h.state === "pending")) return null;
  return { state: failed.length ? "failure" : waiting.length ? "pending" : "success", failed, waiting, hosted };
}

// The short "info:" phrase for set-aside legs (the status description holds 140 characters).
export function hostedInfo(hosted) {
  if (!hosted.length) return null;
  const shown = hosted.slice(0, 2).map((h) => `${h.name.split(" / ").pop()} ${h.state}`);
  return `post-merge only: ${shown.join(", ")}${hosted.length > 2 ? ` +${hosted.length - 2}` : ""}`;
}

// Check-run ids (= job ids) of the hosted legs among runs whose jobs were read; queueCheckState skips them.
export function hostedJobIds(runs) {
  const ids = new Set();
  for (const r of runs) for (const j of r.jobs ?? []) if (isHostedMacLeg(r.path, j) || isPrAsideLeg(r.path, j)) ids.add(j.id);
  return ids;
}
