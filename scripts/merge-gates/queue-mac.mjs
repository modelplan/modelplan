// SPDX-License-Identifier: MIT
// D587 v3 WP1 (owner 2026-12-06, "d508 可以推翻"): defer the full macOS legs behind the repository variable QUEUE_MAC_MODE.
//
//   unset, unknown, "legacy" -> today's contract (D508: every macOS and GUI leg runs in the queue and gates the group).
//   "train"                  -> merge groups run the scoped hosted native smoke and Linux jobs without defer waiters
//                               (plus review, merge proof and the D489 visual report, unchanged). The full macOS
//                               legs and the GUI share run after the merge in the main train (train.yml); with MAIN_TRAIN
//                               off, the macOS legs run on every main push. post-merge-hosted.yml files post-merge-red.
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
import resultNames from "../ci-ok/results.json" with { type: "json" };
import { distributionTest } from "../ci-ok/mac-inputs.mjs";
import { quotaLockChanged } from "../ci-ok/queue-scope.mjs";
import { calledFamily, canHaveCapacityMiss, DESKTOP_FAMILY as DESKTOP, familyName as family, familyRetry, HOSTED_WAIT, hostedRetryFailure, isSharedRun, SHARED_SCOPE_JOB,
  SHARED_SCOPE_WORKFLOW } from "./hosted-retry.mjs";
import { HOSTED_MAC_LEGS, HOSTED_RUNNER_GROUP, HOSTED_WORKFLOWS, unassignedGroup } from "./hosted.mjs";

export const QUEUE_MAC_VARIABLE = "QUEUE_MAC_MODE";
export const TRAIN = "train";
export const LEGACY = "legacy";
export const queueMacMode = (value) => (typeof value === "string" && value.toLowerCase() === TRAIN ? TRAIN : LEGACY);

// desktop.yml queue-scope records this step when it took the macOS and GUI legs off a group in train mode. Keep the name:
// the legacy gate fails such a group (queueCommitState), so a rollback never merges one without its macOS legs.
export const TRAIN_MARKER_STEP = "macOS and GUI legs after merge (QUEUE_MAC_MODE=train)";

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
  ...["gui-scope", "gui-defer", "gui-pool", "gui-owner-deferral", "gui-deferral-alert"]
    .map((key) => ({ workflow: DESKTOP, key, name: new RegExp(`^${key}$`), kind: WAITER })),
  // The live runner inventory for gui-pool (#2430). It calls runner-inventory.yml, whose jobs skip merge groups.
  { workflow: DESKTOP, key: "gui-inventory", name: /^gui-inventory(?: \/ [^/]+)?$/, kind: WAITER },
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

// D587 WP1 (macrevb-1541-1): the required jobs a merge-group run of each queue workflow must show before a train-mode verdict judges
// it by its jobs. "always": the scope job itself, which runs in every group and must be present and green. {scope, out}: a job
// whose merge_group condition is `needs.<scope>.outputs.<out> == 'true'`. Every result family must record run=true (#3884).
// The visual and smoke_mac outputs still allow a skip under a recorded false. Missing decisions stay pending.
// A job of a reusable call matches with its children. scripts/tests/queue-mac.test.mjs checks this table against main's workflows: every job a
// merge group can start is either here or in TRAIN_LEGS.
const ALWAYS = "always";
const gated = (scope, out = "run") => ({ scope, out });
const exact = (name) => new RegExp(`^${name.replace(/[()]/g, (c) => `\\${c}`)}(?: \\/ .+)?$`);
const L = (workflow, entries) => entries.map(([key, gate, name = key]) => ({ workflow, key, gate, label: name, name: exact(name) }));
const DESKTOP_SCOPE = L(DESKTOP, [["queue-scope", ALWAYS], ["native-smoke", gated("queue-scope", "smoke_mac")]]);
export const TRAIN_REQUIRED = Object.freeze([
  ...L(".github/workflows/ci.yml", [["queue-reuse", ALWAYS], ["cli", gated("queue-reuse")], ["codex", gated("queue-reuse")],
    ["checks", gated("queue-reuse")], ["recovery", gated("queue-reuse", "quota_lock")]]),
  ...DESKTOP_SCOPE,
  ...L(DESKTOP, [["native-partition", gated("queue-scope")], ["cockpit-pins", gated("queue-scope")]]),
  ...L(".github/workflows/u11-cockpit.yml", [["queue-scope", ALWAYS], ["webkit-shard", gated("queue-scope")], ["webkit", gated("queue-scope")], ["visual", gated("queue-scope", "visual")]]),
  ...L(".github/workflows/official-visuals.yml", [["queue-scope", ALWAYS], ["integrity", gated("queue-scope")]]),
  ...L(".github/workflows/u11a-aggregate.yml", [["queue-scope", ALWAYS], ["synthetic-samples", gated("queue-scope")]]),
  ...L(".github/workflows/u14-harness.yml", [["queue-scope", ALWAYS], ["engine", gated("queue-scope")]]),
  ...L(".github/workflows/transport-fuzz.yml", [["queue-scope", ALWAYS], ["linux", gated("queue-scope")]]),
  ...L(".github/workflows/repo-checks.yml", [["checks", ALWAYS]]),
  ...L(".github/workflows/u10-candidate.yml", [["queue-scope", ALWAYS], ["contracts", gated("queue-scope")]]),
  ...L(".github/workflows/u14-engine-drive.yml", [["queue-scope", ALWAYS], ["engine-drive-linux", gated("queue-scope"), "engine-drive (ubuntu-latest)"]]),
  ...L(".github/workflows/u4-swift-wire.yml", [["queue-scope", ALWAYS], ["generated-contract", gated("queue-scope")]]),
  ...L(".github/workflows/u4b-engine-client.yml", [["queue-scope", ALWAYS], ["transport-linux", gated("queue-scope"), "transport (ubuntu-latest)"]]),
  ...L(".github/workflows/u6-engine-store-core.yml", [["queue-scope", ALWAYS], ["sequences-linux", gated("queue-scope"), "sequences (ubuntu-latest)"]]),
  ...[".github/workflows/dock-host-port.yml", ".github/workflows/macos-distribution.yml", ".github/workflows/official-dock.yml",
    ".github/workflows/u11-native.yml", ".github/workflows/u14-macos.yml", ".github/workflows/u7-credential-agent.yml",
    ".github/workflows/u7-helper-producer.yml", ".github/workflows/verification-pointer-helper.yml"].flatMap((w) => L(w, [["queue-scope", ALWAYS]])),
]);

// The step every scope job runs to record each output it decides (workflows: "Queue scope decision: run=true" and "...=false").
export const SCOPE_DECISION = (out, value) => `Queue scope decision: ${out}=${value}`;
// A scope job's recorded decision for one output: true, false, "conflict" or null (not recorded).
export function scopeDecision(scopeJobs, out) {
  if (scopeJobs.some((j) => j.steps != null && (!Array.isArray(j.steps) || j.steps.some((s) => typeof s?.name !== "string"))))
    return "conflict";
  const prefix = `Queue scope decision: ${out}=`;
  const seen = scopeJobs.flatMap((j) => j.steps ?? []).filter((s) => s.name.startsWith(prefix));
  const successful = seen.filter((s) => s.conclusion === "success");
  if (seen.some((s) => ![SCOPE_DECISION(out, true), SCOPE_DECISION(out, false)].includes(s.name) || !["success", "skipped"].includes(s.conclusion)) || new Set(seen.map((s) => s.name)).size !== seen.length || successful.length > 1) return "conflict";
  return successful.length ? successful[0].name === SCOPE_DECISION(out, true) : null;
}

// #2296 PR 1: the shared producer records one named decision per family and output in
// ci.yml's shared-queue-scope job (scripts/ci-ok/queue-scope.mjs decides them). Its run and SHA marker must both identify this exact group.
// The existing family workflow/job records still supply the test conclusions. No local
// scope job may coexist with the shared record on the same commit.
export { QUEUE_FAMILIES, SHARED_SCOPE_JOB } from "./hosted-retry.mjs";
const scopeEntries = TRAIN_REQUIRED.filter((e) => e.key === "queue-scope" || e.key === "queue-reuse");
const scopeKeys = new Set(scopeEntries.map((e) => e.key));
export const SHARED_SCOPE_OUTPUTS = Object.freeze(Object.fromEntries(
  [...new Set(TRAIN_REQUIRED.map((e) => e.workflow))].map((path) => [path, Object.freeze([...new Set([
    "run", ...TRAIN_REQUIRED.filter((e) => e.workflow === path && e.gate !== ALWAYS).map((e) => e.gate.out),
    ...(path === DESKTOP ? ["gui", "train"] : []),
  ])])]),
));
const SHARED_PREFIX = "Shared queue scope: ";
export const SHARED_SCOPE_SHA = (sha) => `${SHARED_PREFIX}sha=${sha}`;
// The gate on main rejects unknown family records. Use the existing job-level record for CI's quota decision.
export const SHARED_SCOPE_DECISION = (path, out, value) => path === SHARED_SCOPE_WORKFLOW && out === "quota_lock"
  ? SCOPE_DECISION(out, value) : `${SHARED_PREFIX}${family(path)}.${out}=${value}`;

// A shared CI run can call the family workflows as reusable workflows. GitHub reports
// their jobs as "family / job" in the caller's jobs list. Project those real records onto
// the existing family paths for the validators; IDs, attempt and SHA still identify the
// single actual Actions run. Keep unrelated caller jobs in the CI family.
// Every view, ci.yml's own included, is judged by its own jobs: the run's conclusion, cancellation and capacity
// evidence cover all families at once. Only a cancellation that missing Macs do not explain ends every family.
export function queueFamilyRuns(runs) {
  const root = runs.find((r) => isSharedRun(r));
  if (!root) return { runs };
  const byFamily = new Map(), own = [];
  for (const job of root.jobs) {
    const path = calledFamily(job.name);
    if (!path) { own.push(job); continue; }
    if (!byFamily.has(path)) byFamily.set(path, []);
    byFamily.get(path).push({ ...job, name: job.name.slice(job.name.indexOf(" / ") + 3) });
  }
  if (!byFamily.size) return { runs };
  if (runs.some((r) => r !== root && Object.hasOwn(SHARED_SCOPE_OUTPUTS, r.path))) return { runs, problem: "mixed reusable and separate family runs" };
  const judged = root.status === "completed" && root.conclusion !== "startup_failure" && (root.conclusion !== "cancelled" || root.hostedCapacityOnly === true);
  const view = (path, jobs) => ({ ...(root.hostedFamilies ? familyRetry(root, path) : root), jobs, sharedRun: true,
    conclusion: !judged ? root.conclusion : jobs.every((j) => j.status === "completed" && OK.has(j.conclusion)) ? "success" : "failure" });
  return { runs: [...runs.filter((r) => r !== root), view(SHARED_SCOPE_WORKFLOW, own),
    ...[...byFamily].map(([path, jobs]) => ({ ...view(path, jobs), path, workflow_id: path, name: family(path), sharedFamily: true }))] };
}

// One family's evidence in a queue run: the run itself for the old layout, or the family's jobs of a shared CI run once its
// scope record is proven for that run's own commit. Null when the run cannot prove anything about this family.
export function queueFamilyRun(run, jobs, workflow) {
  const layout = queueFamilyRuns([{ ...run, jobs }]);
  if (layout.problem) return null;
  const proof = sharedQueueScope(layout.runs, run.head_sha);
  if (proof && proof.state !== "success") return null;
  return layout.runs.find((r) => String(r.path).split("@")[0] === workflow) ?? null;
}
// The workflows whose merge_group runs can hold a family's jobs: its own (old layout) and ci.yml (#2312).
export const queueRunSources = (workflow) => [...new Set([workflow, SHARED_SCOPE_WORKFLOW])];
// The run whose jobs hold the native smoke: ci.yml's in the shared layout, else desktop.yml's.
export const smokeRun = (runs) => runs.find((run) => isSharedRun(run))
  ?? runs.find((run) => String(run.path).split("@")[0] === DESKTOP);

// An earlier entry's run list with its cockpit evidence in view, wherever that ran. `latest`: its current queue runs. An unproven
// shared run adds no cockpit run, and evidence in both layouts on one commit counts in neither: a required visual report then
// stays missing. An unfinished shared run stands for an unfinished cockpit run.
export async function memberVisualRuns(runs, { latest, workflow, runJobs }) {
  const pathOf = (run) => String(run.path).split("@")[0];
  const ci = latest.find((run) => pathOf(run) === SHARED_SCOPE_WORKFLOW);
  if (!ci) return runs;
  const jobs = await runJobs(ci);
  if (!jobs.some((job) => job.name === SHARED_SCOPE_JOB)) return runs;
  const visual = latest.some((run) => pathOf(run) === workflow) ? null
    : ci.status !== "completed" ? { ...ci, path: workflow } : queueFamilyRun(ci, jobs, workflow);
  return [...runs.filter((run) => pathOf(run) !== workflow), ...(visual ? [visual] : [])];
}

// A null return selects the existing scope format. Once the new job is listed, any
// absent, conflicting, stale or unreadable evidence blocks the group; there is no fallback.
export function sharedQueueScope(runs, sha) {
  const result = (state, why) => ({ state, why: `shared queue scope: ${why}` });
  const producers = runs.flatMap((run) => (Array.isArray(run.jobs) ? run.jobs : []).filter((j) => j.name === SHARED_SCOPE_JOB).map((job) => ({ run, job })));
  if (!producers.length) return null;
  if (producers.length !== 1) return result("failure", "multiple scope jobs");
  const [{ run, job }] = producers;
  if (run.path !== SHARED_SCOPE_WORKFLOW || !/^[0-9a-f]{40}$/.test(sha ?? "") || run.head_sha !== sha)
    return result("failure", "producer is not the exact group CI run");
  if (job.status !== "completed") return result("pending", "producer unfinished");
  if (job.conclusion !== "success" || !onHostedLinux(job)) return result("failure", "producer did not succeed on hosted Linux");
  if (!Number.isSafeInteger(run.run_attempt) || run.run_attempt < 1 || job.run_attempt !== run.run_attempt || job.run_id !== run.id || job.head_sha !== sha) return result("failure", "producer job identity or attempt does not match the group run");
  if (!Array.isArray(job.steps) || job.steps.some((step) => typeof step?.name !== "string"))
    return result("pending", "producer steps not read");
  const expected = new Map([[SHARED_SCOPE_SHA(sha), { sha: true }]]);
  for (const [path, outputs] of Object.entries(SHARED_SCOPE_OUTPUTS)) {
    for (const out of outputs) for (const value of [true, false]) {
      expected.set(SHARED_SCOPE_DECISION(path, out, value), { path, out, value });
    }
  }
  const decisions = new Map(), seen = new Set();
  let bound = false;
  for (const step of job.steps) {
    if (!step.name.startsWith(SHARED_PREFIX) && !step.name.startsWith("Queue scope decision: quota_lock=")) continue;
    const record = expected.get(step.name);
    if (!record || seen.has(step.name)) return result("failure", `invalid or duplicate record ${step.name}`);
    seen.add(step.name);
    if (step.conclusion === "skipped" && !record.sha) continue;
    if (step.conclusion !== "success") return result("failure", `record ${step.name} did not succeed`);
    if (record.sha) { bound = true; continue; }
    const key = `${record.path}:${record.out}`;
    if (decisions.has(key)) return result("failure", `conflicting decisions for ${key}`);
    if (record.out === "run" && !record.value && Object.hasOwn(resultNames, record.path))
      return result("failure", `${family(record.path)}.run=false: every result family must run`);
    decisions.set(key, record.value);
  }
  if (!bound) return result("pending", "exact group SHA record missing");
  for (const [path, outputs] of Object.entries(SHARED_SCOPE_OUTPUTS)) {
    for (const out of outputs) if (!decisions.has(`${path}:${out}`)) return result("pending", `${family(path)}.${out} missing`);
  }
  if (decisions.get(`${DESKTOP}:train`) && decisions.get(`${DESKTOP}:gui`)) return result("failure", "desktop GUI cannot be in scope in train mode");
  for (const familyRun of runs) {
    if (!Object.hasOwn(SHARED_SCOPE_OUTPUTS, familyRun.path)) continue;
    if (familyRun.head_sha !== sha) return result("failure", `${family(familyRun.path)} belongs to another group`);
    if (!Array.isArray(familyRun.jobs) || !familyRun.jobs.length) return result("pending", `${family(familyRun.path)} jobs not read`);
    if (familyRun.jobs.some((j) => scopeKeys.has(j.name))) return result("failure", "mixed local and shared scope jobs");
  }
  return { state: "success", decisions };
}

// u11-cockpit.yml's webkit-shard matrix: the merge gate holds only scripts/ of main and cannot read the workflow, so
// scripts/tests/workflow-policy.test.mjs keeps the two equal. A group that lists fewer shards than main names here fails.
export const WEBKIT_SHARDS = Object.freeze([1, 2, 3, 4, 5, 6, 7, 8]);

function requiredJobNames(entry) {
  const task = { "transport-linux": "transport", "sequences-linux": "sequences" }[entry.key];
  if (task) return [`${entry.label} / ${task}`];
  if (entry.key === "webkit-shard") return WEBKIT_SHARDS.map((n) => `${entry.label} / ${n}`);
  return [entry.label];
}

export { touchesProducerScope } from "../ci-ok/producer-scope.mjs";

// Both admission paths use the same layout and reject unreadable evidence before
// deciding a missing shared producer means the group has the local layout.
export function queueScopeLayout(runs, sha) {
  if (!/^[0-9a-f]{40}$/.test(sha ?? "")) return { state: "failure", why: "missing exact group SHA" };
  if (runs.some((run) => Array.isArray(run.jobs) && run.jobs.some((job) => typeof job?.name !== "string"))) {
    return { state: "pending", why: "unreadable queue job records" };
  }
  const layout = queueFamilyRuns(runs);
  if (layout.problem) return { state: "failure", why: `shared queue scope: ${layout.problem}` };
  const shared = sharedQueueScope(layout.runs, sha);
  if (shared && shared.state !== "success") return shared;
  for (const path of Object.keys(SHARED_SCOPE_OUTPUTS)) {
    const matches = layout.runs.filter((run) => run.path === path);
    if (matches.length > 1) return { state: "failure", why: `multiple runs for ${family(path)}` };
    const [run] = matches;
    if (!Array.isArray(run?.jobs) || !run.jobs.length) return { state: "pending", why: `waiting for ${family(path)} jobs` };
    if (run.head_sha !== sha || !Number.isSafeInteger(run.run_attempt) || run.run_attempt < 1
        || run.jobs.some((job) => job.head_sha !== sha || job.run_attempt !== run.run_attempt || job.run_id !== run.id)) {
      return { state: "failure", why: `${family(path)} job evidence does not match the group SHA and attempt` };
    }
    if (run.status === "completed" && ["cancelled", "skipped", "startup_failure"].includes(run.conclusion)) {
      return { state: "failure", why: `${family(path)} run ${run.conclusion}` };
    }
  }
  return { state: "success", runs: layout.runs, decisions: shared?.decisions ?? null };
}

export function queueSmokeLayout(runs, sha, now = Date.now()) {
  const shared = runs.find((run) => run.hostedFamilies?.[DESKTOP]?.smoke);
  const retry = shared ?? runs.find((run) => run.path === DESKTOP && run.nativeSmokeCapacity);
  if (!retry) return queueScopeLayout(runs, sha);
  const name = shared ? "desktop / native-smoke" : "native-smoke";
  // Use a successful smoke placeholder only to validate exact-attempt scope and
  // the other jobs. Both callers must use smokeRetry before returning green.
  const layout = queueScopeLayout(runs.map((run) => run === retry ? {
    ...run, conclusion: null, jobs: run.jobs.map((job) => job.name === name
      ? { ...job, conclusion: "success" } : job),
  } : run), sha);
  const stop = hostedRetryFailure(shared ? familyRetry(shared, DESKTOP) : retry, now);
  return { ...layout, smokeRetry: stop ? { state: "failure", ...stop, why: `native-smoke hosted Mac infrastructure: ${stop.why}` }
    : { state: "pending", why: `${HOSTED_WAIT}: native-smoke` } };
}

// desktop.yml's MAC_PATHS (a test keeps them equal): a change here needs the native smoke in its merge group. The evaluator
// and the lander hold only scripts/ of main, so neither reads the workflow.
export const MAC_PATHS = /^(desktop\/(native|cockpit|official-visuals|third-party)\/|desktop\/package(-lock)?\.json$|clients\/swift\/|codex\/cli-pin\.json$|schema\/app-cli\/|testdata\/contract-v1\/|cli\/go\.(mod|sum)$|cli\/internal\/(snapshot|digest|desktopcontract|contracttest)\/|(^|\/)Package\.(swift|resolved)$|\.github\/workflows\/(desktop|trusted-mac)\.yml$)/;
export const touchesSmokeScope = (paths) => paths.some((path) => !path.endsWith(".md") && !distributionTest(path) && MAC_PATHS.test(path));

// Scope decisions cannot exempt result jobs when the trusted queue diff includes producer changes. The native smoke
// follows this candidate's own diff, so the trusted path policy judges candidatePaths: the paths changed since the
// group's own base, null when they could not be read.
export function producerJobsState(runs, sha, { allowSmokeRetry = false, candidatePaths = null, hasMacCover } = {}) {
  if (!Array.isArray(candidatePaths)) return { state: "pending", why: "candidate diff unavailable for the native smoke policy" };
  const layout = allowSmokeRetry ? queueSmokeLayout(runs, sha) : queueScopeLayout(runs, sha);
  if (layout.state !== "success") return layout;
  const evidence = queueRequiredEvidence(layout.runs, layout.decisions, { train: true, exactJobs: true, hasMacCover });
  if (evidence.unexpected.length) return { state: "failure", why: evidence.unexpected.join(", ") };
  if (evidence.missing.length) return { state: "pending", why: evidence.missing.join(", ") };
  const byPath = new Map(layout.runs.map((run) => [run.path, run]));
  for (const entry of TRAIN_REQUIRED) {
    if (!Object.hasOwn(resultNames, entry.workflow) || entry.key === "native-smoke" || (layout.decisions && scopeKeys.has(entry.key))) continue;
    if (entry.key === "recovery" && !quotaLockChanged(candidatePaths.join("\0"))) continue;
    for (const name of requiredJobNames(entry)) {
      const jobs = byPath.get(entry.workflow).jobs.filter((job) => job.name === name);
      if (jobs.length !== 1 || jobs[0].status !== "completed" || jobs[0].conclusion !== "success") {
        return { state: "failure", why: `${family(entry.workflow)}: ${name} must succeed when producer scope changes` };
      }
    }
  }
  if (touchesSmokeScope(candidatePaths)) {
    const smoke = byPath.get(DESKTOP).jobs.filter((job) => job.name === "native-smoke");
    if (smoke.length !== 1 || smoke[0].status !== "completed" || smoke[0].conclusion !== "success") {
      return { state: "failure", why: "desktop: native-smoke must succeed when producer scope changes and the candidate touches a Mac path" };
    }
  }
  return layout.smokeRetry ?? { state: "success" };
}

// Evidence problems of jobs that are required: {missing: [...] (pending), unexpected: [...] (failure)}.
function requiredEvidence(entries, jobs, shared = null, exactJobs = false) {
  const missing = [], unexpected = [];
  const found = new Map();
  for (const e of entries) {
    if (shared && scopeKeys.has(e.key)) continue;
    const names = exactJobs ? requiredJobNames(e) : [];
    const matches = exactJobs && names.length === 1 && names[0] === e.label
      ? (j) => j.name === e.label : (j) => e.name.test(String(j.name ?? ""));
    const J = jobs.filter((j) => matches(j) && !isTrainLeg(e.workflow, j));
    if (!J.length) { missing.push(`${e.key} not listed`); continue; }
    const ran = J.some((j) => !(j.status === "completed" && j.conclusion === "skipped"));
    if (exactJobs && new Set(J.map((j) => j.name)).size !== J.length) unexpected.push(`${e.key} has duplicate jobs`);
    if (exactJobs && J.some((j) => j.status === "completed" && !["success", "skipped"].includes(j.conclusion)))
      unexpected.push(`${e.key} has a job that did not succeed or skip`);
    found.set(e.key, { jobs: J, ran, ok: J.every((j) => j.status === "completed" && OK.has(j.conclusion)) });
    if (J.some((j) => j.status !== "completed")) missing.push(`${e.key} unfinished`);
    if (e.gate === ALWAYS && !ran) unexpected.push(`${e.key} skipped`);
    if (e.gate === ALWAYS && J.some((j) => j.status === "completed" && j.conclusion !== "success")) unexpected.push(`${e.key} must succeed`);
    if (!shared && scopeKeys.has(e.key) && (J.length !== 1 || J.some((j) => j.status === "completed" && j.conclusion !== "success")))
      unexpected.push(`${e.key} must have one successful scope job`);
    if (exactJobs && scopeKeys.has(e.key) && J.some((j) => !Array.isArray(j.steps) || j.steps.some((step) => typeof step?.name !== "string")))
      missing.push(`${e.key} steps not read`);
  }
  for (const e of entries) {
    const f = found.get(e.key);
    if (e.gate === ALWAYS) continue;
    if (shared) {
      if (!f) continue;
      const inScope = e.gate.out === "run" || shared.get(`${e.workflow}:${e.gate.out}`);
      const complete = f.jobs.every((j) => j.status === "completed");
      // Reusable calls list their other, intentionally skipped children too.
      // The applicable task and every matrix shard must succeed.
      if (inScope && complete) {
        for (const name of requiredJobNames(e)) {
          if (f.jobs.filter((j) => j.name === name && j.conclusion === "success").length !== 1)
            unexpected.push(`${name} must succeed under shared ${e.gate.out}=true`);
        }
      } else if (!inScope && f.jobs.some((j) => j.status === "completed" && j.conclusion !== "skipped")) {
        unexpected.push(`${e.key} did not match shared ${e.gate.out} decision (expected skipped)`);
      }
      continue;
    }
    const scope = found.get(e.gate.scope);
    if (!scope) continue; // the scope job itself is reported missing above
    const d = scopeDecision(scope.jobs, e.gate.out);
    if (e.gate.out === "run" && d === false) {
      unexpected.push(`${e.key}: ${e.gate.scope} decided run=false for ${family(e.workflow)}`);
      continue;
    }
    if (!f) continue;
    if (!scope.ok) { if (!f.ran) unexpected.push(`${e.key} skipped without a green ${e.gate.scope}`); continue; }
    if (!f.ran && d === true) unexpected.push(`${e.key} skipped although ${e.gate.scope} decided ${e.gate.out}=true`);
    else if (d === "conflict") unexpected.push(`${e.key} has malformed or conflicting ${e.gate.scope} ${e.gate.out} decisions`);
    else if (d === null) missing.push(`${e.key}${f.ran ? "" : " skipped"} and ${e.gate.scope} recorded no ${e.gate.out} decision`);
    else if (f.ran && d === false) unexpected.push(`${e.key} ran although ${e.gate.scope} decided ${e.gate.out}=false`);
    else if (d === true && f.jobs.every((j) => j.status === "completed")) {
      const names = exactJobs ? requiredJobNames(e) : [];
      if (names.some((name) => !f.jobs.some((j) => j.name === name && j.conclusion === "success"))
          || !f.jobs.some((j) => j.conclusion === "success")) unexpected.push(`${e.key} must succeed with every required job`);
    }
  }
  return { missing, unexpected };
}

// Whole-workflow verdicts already catch red jobs. Check the smoke's scope evidence too whenever the new producer is visible.
export function nativeSmokeEvidence(jobs = [], shared = null) {
  if (shared) return requiredEvidence(DESKTOP_SCOPE, jobs, shared);
  const scope = jobs.filter((j) => j.name === "queue-scope");
  if (!jobs.some((j) => j.name === "native-smoke") && scopeDecision(scope, "smoke_mac") === null) return null;
  return requiredEvidence(DESKTOP_SCOPE, jobs);
}
// One queue run judged by its jobs with the train legs set aside. Same shape as hosted.mjs runWithoutHostedLegs:
// {state, failed, waiting, hosted (the set-aside legs that are not green)} or null = judge the whole run as before.
export function runWithoutTrainLegs(run, shared = null) {
  if (!run || run.conclusion === "startup_failure") return null;
  const jobs = run.jobs;
  // Every run is decided by its jobs, a green one too (an unexpectedly skipped required job can leave the run green,
  // macrevb-1541-1): readQueueJobs loads them all, and a list that could not be read keeps the commit pending.
  if (!Array.isArray(jobs)) return { state: "pending", failed: [], waiting: [`${run.name ?? run.path}: jobs not read`], hosted: [] };
  if (!jobs.length) {
    // A cancelled or failed run with no jobs is judged by its run conclusion.
    if (run.status === "completed" && !OK.has(run.conclusion)) return null;
    return { state: "pending", failed: [], waiting: [`${run.name ?? run.path}: no jobs listed`], hosted: [] };
  }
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
  // macrevb-1541-1: every required job of the workflow is listed, and a skip is a consistent scope decision.
  const path = String(run.path ?? "").split("@")[0];
  const ev = requiredEvidence(TRAIN_REQUIRED.filter((e) => e.workflow === path), jobs, shared);
  failed.push(...ev.unexpected.map((x) => `${x} (unexpected skip)`));
  waiting.push(...ev.missing);
  return { state: failed.length ? "failure" : waiting.length ? "pending" : "success", failed, waiting, hosted };
}

// In legacy mode the workflow verdict still judges all jobs. Independently validate the
// explicit required jobs and their scope decisions, including the native smoke.
export function queueRequiredEvidence(runs, shared = null, { hasMacCover = () => false, train = false, exactJobs = false } = {}) {
  const missing = [], unexpected = [];
  const waiveBuild = train && shared?.get(`${DESKTOP}:train`) === true;
  for (const run of runs) {
    if (!Object.hasOwn(SHARED_SCOPE_OUTPUTS, run.path)) continue;
    if (!Array.isArray(run.jobs) || !run.jobs.length) { missing.push(`${family(run.path)} jobs not read`); continue; }
    if (!waiveBuild && run.path === ".github/workflows/macos-distribution.yml" && shared?.get(`${run.path}:run`) === true && !hasMacCover(run.jobs, run)) {
      const builds = run.jobs.filter((j) => j.name === "neutral-build");
      const [build] = builds;
      const valid = builds.length === 1 && onMacRunner(build);
      if (valid && ["queued", "in_progress"].includes(build.status) && build.conclusion == null) {
        missing.push("macos-distribution: neutral-build unfinished");
      } else if (!valid || build.status !== "completed" || build.conclusion !== "success") {
        unexpected.push("macos-distribution: neutral-build must succeed under shared run=true or have verified macOS cover");
      }
    }
    const evidence = requiredEvidence(TRAIN_REQUIRED.filter((e) => e.workflow === run.path), run.jobs, shared, exactJobs);
    missing.push(...evidence.missing.map((reason) => `${family(run.path)}: ${reason}`));
    unexpected.push(...evidence.unexpected.map((reason) => `${family(run.path)}: ${reason}`));
  }
  return { missing, unexpected };
}

// The production reader of one queue commit's job lists (evaluate.mjs readQueueCommit, for the current candidate; desktop's
// run is read there separately). Legacy reads the D314 hosted workflows and completed reruns (a suite id spans attempts). Train reads every queue run, green ones
// too, so every scope decision record is read (macrevb-1541-1). runJobs(run) -> jobs (gh.runJobs); rethrow(e): errors that stop
// the evaluation (rate limit); any other read error is recorded as missing evidence for the queue judge.
export async function readQueueJobs(runs, { queueMac, runJobs, rethrow = () => false, log = () => {} }) {
  const want = runs.filter((r) => !Array.isArray(r.jobs)
    && (queueMac === TRAIN || Object.hasOwn(SHARED_SCOPE_OUTPUTS, r.path) || canHaveCapacityMiss(r) || (r.run_attempt > 1 && r.status === "completed") || HOSTED_WORKFLOWS.includes(String(r.path ?? "").split("@")[0])));
  await Promise.all(want.map(async (r) => {
    try {
      const jobs = await runJobs(r);
      if (!Array.isArray(jobs)) throw new Error("missing jobs list");
      r.jobs = jobs;
      delete r.jobsUnreadable;
    } catch (e) {
      if (rethrow(e)) throw e;
      r.jobsUnreadable = true;
      log(r, e);
    }
  }));
  return want.length;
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

// macrevb-1541-2: each workflow's own record of train mode, because a mode flip can land between one group's workflow runs (desktop
// started under legacy, repo-checks under train). In a merge group the legacy mac-tail job always runs unless an earlier job failed
// or the run was cancelled; so a mac-tail job skipped in a run where nothing failed or was cancelled was skipped by the train guard.
// runs: the commit's latest queue runs with their jobs (rules.mjs reads them). Returns the run names built in train mode.
const MAC_TAIL_RECORD = /^mac-tail(?: \/ .+)?$/;
export function trainBuiltRuns(runs) {
  const out = [];
  for (const r of runs) {
    const path = String(r.path ?? "").split("@")[0];
    if (!MAC_TAIL_CALLERS.includes(path) || !Array.isArray(r.jobs)) continue;
    const tail = r.jobs.filter((j) => MAC_TAIL_RECORD.test(String(j.name ?? "")));
    if (!tail.length || !tail.every((j) => j.status === "completed" && j.conclusion === "skipped")) continue;
    if (r.jobs.some((j) => j.status === "completed" && ["failure", "cancelled", "timed_out", "startup_failure"].includes(j.conclusion))) continue;
    if (r.status === "completed" && r.conclusion !== "success") continue;
    out.push(r.name ?? path);
  }
  return out;
}
