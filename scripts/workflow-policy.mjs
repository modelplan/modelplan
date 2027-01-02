import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
// D587 WP2: the main train (train.yml on main, push or dispatch) reaches the owner Macs through this first clause only:
// non-GUI legs on modelplan-mac-nongui, the GUI share and the cockpit measurement on the GUI Mac while MAC_CI_GUI is on.
// Main's own reviewed code is all it runs; no pull request or merge group matches github.workflow_ref below.
export const TRAIN_MAC_CLAUSE = "(github.repository == 'modelplan/modelplan' && github.workflow_ref == 'modelplan/modelplan/.github/workflows/train.yml@refs/heads/main' && github.ref == 'refs/heads/main' && github.ref_protected && (github.event_name == 'push' || github.event_name == 'workflow_dispatch') && vars.MAC_CI_RUNNER_V2 == 'self-hosted' && inputs.os == 'macos-latest' && (inputs.task == 'native-headless' || inputs.task == 'u11-native' || ((inputs.task == 'native' || inputs.task == 'perf') && vars.MAC_CI_GUI == 'enabled'))) && fromJSON((inputs.task == 'native' || inputs.task == 'perf') && '[\"self-hosted\",\"macOS\",\"ARM64\",\"modelplan-mac\",\"modelplan-mac-gui\"]' || '[\"self-hosted\",\"macOS\",\"ARM64\",\"modelplan-mac-nongui\"]')";
const TRAIN_MAIN_SCOPE = "github.repository == 'modelplan/modelplan' && github.workflow_ref == 'modelplan/modelplan/.github/workflows/train.yml@refs/heads/main' && github.ref == 'refs/heads/main' && github.ref_protected && (github.event_name == 'push' || github.event_name == 'workflow_dispatch')";
const TRAIN_FALLBACK_SCOPE = TRAIN_MAIN_SCOPE + " && vars.MAC_CI_RUNNER_V2 == 'self-hosted' && inputs.fallback_attempt == github.run_attempt";
export const TRAIN_FALLBACK_ROUTE = "runs-on: [\"self-hosted\",\"macOS\",\"ARM64\",\"modelplan-mac-nongui\"]";
export const TRAIN_FALLBACK_IF = "inputs.task == 'train-fallback' && " + TRAIN_FALLBACK_SCOPE + " && ("
  + ["claude-code-macos", "dock-contracts", "geometry", "notices-macos", "u14-engine-drive", "swift-decoder", "fake-contract", "pointer-helper"].map((leg) => "inputs.fallback_leg == '" + leg + "'").join(" || ") + ")";
export const TRAIN_U11_IF = "inputs.task == 'u11-native' && (github.event_name != 'pull_request' || !github.event.pull_request.draft) && ((inputs.fallback_leg == '' && !(github.workflow_ref == 'modelplan/modelplan/.github/workflows/train.yml@refs/heads/main' && inputs.os == 'macos-latest')) || (" + TRAIN_FALLBACK_SCOPE + " && inputs.fallback_leg == 'u11-native' && inputs.os == 'macos-latest'))";
export const TRUSTED_MAC_ROUTE = "runs-on: ${{ (github.repository == 'modelplan/modelplan' && github.workflow_ref == 'modelplan/modelplan/.github/workflows/train.yml@refs/heads/main' && github.ref == 'refs/heads/main' && github.ref_protected && (github.event_name == 'push' || github.event_name == 'workflow_dispatch') && vars.MAC_CI_RUNNER_V2 == 'self-hosted' && inputs.os == 'macos-latest' && (inputs.task == 'native-headless' || inputs.task == 'u11-native' || ((inputs.task == 'native' || inputs.task == 'perf') && vars.MAC_CI_GUI == 'enabled'))) && fromJSON((inputs.task == 'native' || inputs.task == 'perf') && '[\"self-hosted\",\"macOS\",\"ARM64\",\"modelplan-mac\",\"modelplan-mac-gui\"]' || '[\"self-hosted\",\"macOS\",\"ARM64\",\"modelplan-mac-nongui\"]') || (inputs.task == 'u11-native' && inputs.os == 'macos-15' && github.workflow_ref != 'modelplan/modelplan/.github/workflows/train.yml@refs/heads/main' && vars.MAC_CI_NONGUI == 'enabled' && (github.repository == 'modelplan/modelplan' && github.actor_id == '11829005' && github.actor == 'guanbear' && github.triggering_actor == 'guanbear') && (((github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name == github.repository && github.event.pull_request.user.id == 11829005 && !github.event.pull_request.draft) || ((github.event_name == 'push' || github.event_name == 'workflow_dispatch') && startsWith(github.ref, 'refs/heads/'))))) && fromJSON('[\"self-hosted\",\"macOS\",\"ARM64\",\"modelplan-mac-nongui\"]') || (((inputs.task != 'native' && inputs.task != 'native-owner-gui') || vars.MAC_CI_GUI == 'enabled') && inputs.os == 'macos-latest' && inputs.task != 'native-hosted-gui' && (inputs.task != 'native-headless' || (github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main')) && ((github.repository == 'modelplan/modelplan' && github.actor_id == '11829005' && github.actor == 'guanbear' && github.triggering_actor == 'guanbear') || (github.repository == 'modelplan/modelplan' && github.event_name == 'schedule' && github.ref == 'refs/heads/main' && github.workflow_ref == 'modelplan/modelplan/.github/workflows/desktop.yml@refs/heads/main' && github.event.schedule == '23 9 * * *' && (inputs.task == 'native' || inputs.task == 'native-owner-gui'))) && (((github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name == github.repository && github.event.pull_request.user.id == 11829005 && !github.event.pull_request.draft) || ((github.event_name == 'push' || github.event_name == 'workflow_dispatch') && startsWith(github.ref, 'refs/heads/')) || ((inputs.task == 'native' || inputs.task == 'native-owner-gui') && github.event_name == 'merge_group' && startsWith(github.ref, 'refs/heads/gh-readonly-queue/main/')) || ((inputs.task == 'native' || inputs.task == 'native-owner-gui') && github.event_name == 'schedule' && github.ref == 'refs/heads/main'))) && (vars.MAC_CI_RUNNER_V2 == 'self-hosted' || ((inputs.task == 'probe' || inputs.task == 'gui-probe') && github.event_name == 'workflow_dispatch'))) && fromJSON((inputs.task == 'native' || inputs.task == 'native-owner-gui' || inputs.task == 'gui-probe') && '[\"self-hosted\",\"macOS\",\"ARM64\",\"modelplan-mac\",\"modelplan-mac-gui\"]' || '[\"self-hosted\",\"macOS\",\"ARM64\",\"modelplan-mac-nongui\"]') || (inputs.os == 'ubuntu-latest' && 'ubuntu-24.04' || inputs.os == 'macos-14' && 'macos-14' || inputs.os == 'macos-15' && 'macos-15' || 'macos-latest') }}";
// The selector's owner result is valid only for the attempt that measured pool occupancy.
const HEADLESS_OWNER_ATTEMPT = "inputs.fallback_attempt != '' && inputs.fallback_attempt == github.run_attempt";
export const NATIVE_HEADLESS_ROUTE = TRUSTED_MAC_ROUTE
  .replace(TRAIN_MAC_CLAUSE, TRAIN_MAC_CLAUSE.replace("inputs.task == 'native-headless'", "(inputs.task == 'native-headless' && " + HEADLESS_OWNER_ATTEMPT + ")"))
  .replace(
    "(inputs.task != 'native-headless' || (github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main'))",
    "(inputs.task != 'native-headless' || (github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main' && " + HEADLESS_OWNER_ATTEMPT + ") || (inputs.task == 'native-headless' && github.event_name == 'pull_request' && startsWith(github.workflow_ref, 'modelplan/modelplan/.github/workflows/desktop.yml@') && " + HEADLESS_OWNER_ATTEMPT + "))",
  );
// SPDX-License-Identifier: MIT
// Runner and trigger rules for public workflows. Defence in depth only: the enforced boundaries
// are the immutable reusable workflow selected by the runner group and the owner-only pre-job gate.
//
// Exact routing allow-list, scoped to the trusted reusable workflow. Callers cannot
// select these runners directly. Other triggers, OR bypasses and constructed
// selectors fail; escaped YAML spellings are checked too.
export const ALLOWED_ROUTES = new Set();

// The workflow reviewer (owner 2026-11-15 pilot). Only pr-review.yml may name the review runner, with exactly
// this line, and it may start only from workflow_run or workflow_dispatch: both run main's definition, so a PR
// cannot change what runs next to the owner's Codex login. The enforced boundary is the runner group, which admits
// only modelplan/modelplan/.github/workflows/pr-review.yml@refs/heads/main, and the runner's job-started hook.
export const PR_REVIEW_PATH = ".github/workflows/pr-review.yml";
export const PR_REVIEW_ROUTE = "runs-on: [self-hosted, Linux, ARM64, modelplan-review]";
// The merge gate runs on GitHub-hosted runners only (D934). No workflow, merge-gates.yml included, may name the retired gates runner.
export const MERGE_GATES_PATH = ".github/workflows/merge-gates.yml";
export const MERGE_GATES_TRIGGERS = Object.freeze(["issue_comment", "workflow_run", "workflow_dispatch", "schedule"]);

// The one place merge-gates.yml may read secrets: the pinned App-token action's two inputs (environment merge-gates, main only).
export const GATES_APP_ACTION = /^actions\/create-github-app-token@[0-9a-f]{40}$/;
export const GATES_APP_SECRETS = Object.freeze({ "app-id": "${{ secrets.GATES_APP_ID }}", "private-key": "${{ secrets.GATES_APP_PRIVATE_KEY }}" });
const GATES_APP_SECRET_LINES = /^\s+(?:app-id: \$\{\{ secrets\.GATES_APP_ID \}\}|private-key: \$\{\{ secrets\.GATES_APP_PRIVATE_KEY \}\})\s*$/;

export function mergeGatesProblems(text) {
  const problems = [];
  const parsed = parseWorkflowYaml(text);
  if (parsed.error) return ["merge-gates.yml requires a valid parsed YAML document"];
  if (parsed.unavailable) {
    // Non-authoritative local checks retain the existing text guards; repo-checks requires PyYAML.
    const keys = onKeys(text);
    if (!keys.length || keys.some((k) => !MERGE_GATES_TRIGGERS.includes(k))) problems.push("merge-gates.yml may start only from issue_comment, workflow_run, workflow_dispatch or schedule");
    if (text.split("\n").some((l) => /^\s*runs-on:/.test(l) && l.trim() !== "runs-on: ubuntu-latest")) problems.push("merge-gates.yml runs only on ubuntu-latest");
    const checkouts = (text.match(/uses: actions\/checkout@/g) ?? []).length;
    if (checkouts !== (text.match(/^\s+persist-credentials: false$/gm) ?? []).length) problems.push("every merge-gates.yml checkout must set persist-credentials: false");
    if (text.split("\n").some((l) => !/^\s*#/.test(l) && !GATES_APP_SECRET_LINES.test(l) && /\bsecrets(?:\.|\s*\[)|^\s*secrets:\s*inherit\b/.test(l))) problems.push("merge-gates.yml may not use secrets");
    if (!/^    environment: merge-gates$/m.test(text)) problems.push("merge-gates.yml runs in the merge-gates environment");
    const appUses = text.split("\n").filter((l) => /^\s*(?:-\s+)?uses:\s*actions\/create-github-app-token@/.test(l));
    if (appUses.some((l) => !/uses:\s*actions\/create-github-app-token@[0-9a-f]{40}(?:\s+#.*)?\s*$/.test(l))) problems.push("merge-gates.yml must pin actions/create-github-app-token to a full commit SHA");
    if (text.split("\n").some((l) => GATES_APP_SECRET_LINES.test(l)) && !appUses.length) problems.push("merge-gates.yml may read the gates App secrets only in the pinned actions/create-github-app-token step");
    if (text.split("\n").some((l) => !/^\s*#/.test(l) && /gates_app\.outputs/.test(l) && l.trim() !== "GITHUB_TOKEN: ${{ steps.gates_app.outputs.token || github.token }}")) problems.push("the minted gates App token may be read only as the evaluator's GITHUB_TOKEN");
    return problems;
  }
  const doc = parsed.doc;
  const on = doc?.on;
  const events = typeof on === "string" ? [on] : Array.isArray(on) ? on : on && typeof on === "object" ? Object.keys(on) : [];
  if (!events.length || events.some((k) => !MERGE_GATES_TRIGGERS.includes(k))) problems.push("merge-gates.yml may start only from issue_comment, workflow_run, workflow_dispatch or schedule");
  const jobs = doc?.jobs && typeof doc.jobs === "object" && !Array.isArray(doc.jobs) ? Object.values(doc.jobs) : [];
  const routes = jobs.filter((job) => job && typeof job === "object" && Object.hasOwn(job, "runs-on"));
  if (routes.length !== 1 || routes[0]["runs-on"] !== "ubuntu-latest") problems.push("merge-gates.yml has exactly one publisher job on ubuntu-latest and no other runs-on");
  for (const job of jobs) for (const step of Array.isArray(job?.steps) ? job.steps : []) {
    if (typeof step?.uses === "string" && /^actions\/checkout@/i.test(step.uses) && step.with?.["persist-credentials"] !== false)
      problems.push("every merge-gates.yml checkout must set persist-credentials: false on that checkout");
  }
  // Examine decoded YAML values, including bracket and property expression forms. The job's github.token is not a secret context.
  // Scan everything after each "${{" (braces can appear inside quoted format strings), so no brace parse can hide a secret.
  const stepsOf = (job) => (Array.isArray(job?.steps) ? job.steps : []);
  const mintJobs = jobs.filter((job) => stepsOf(job).some((s) => typeof s?.uses === "string" && /^actions\/create-github-app-token@/i.test(s.uses)));
  if (!mintJobs.length || mintJobs.some((job) => job.environment !== "merge-gates")) problems.push("merge-gates.yml runs in the merge-gates environment");
  if (mintJobs.some((job) => stepsOf(job).some((s) => typeof s?.uses === "string" && /^actions\/create-github-app-token@/i.test(s.uses) && !GATES_APP_ACTION.test(s.uses)))) problems.push("merge-gates.yml must pin actions/create-github-app-token to a full commit SHA");
  // The minted token (steps.gates_app.outputs) is consumed only as the evaluator step's GITHUB_TOKEN, never in a script or another step.
  for (const job of jobs) for (const s of stepsOf(job)) {
    const hits = strings(s).filter((v) => /gates_app\.outputs/.test(v));
    const ok = s.run === "node scripts/merge-gates/evaluate.mjs" && s.env?.GITHUB_TOKEN === "${{ steps.gates_app.outputs.token || github.token }}" && hits.length === 1;
    if (hits.length && !ok) problems.push("the minted gates App token may be read only as the evaluator's GITHUB_TOKEN");
  }
  // The App-token step's two inputs are exempt only when the step is the pinned action and the values are exactly the two secrets.
  const exempt = new Set();
  for (const job of jobs) for (const step of Array.isArray(job?.steps) ? job.steps : []) {
    if (typeof step?.uses === "string" && GATES_APP_ACTION.test(step.uses) && step.with && typeof step.with === "object") {
      for (const [k, v] of Object.entries(step.with)) if (GATES_APP_SECRETS[k] === v) exempt.add(step.with);
    }
  }
  const strings2 = (v) => (v && typeof v === "object" && !Array.isArray(v) && exempt.has(v) ? Object.entries(v).filter(([k, x]) => GATES_APP_SECRETS[k] !== x).flatMap(([, x]) => strings(x)) : typeof v === "string" ? [v] : Array.isArray(v) ? v.flatMap(strings2) : v && typeof v === "object" ? Object.values(v).flatMap(strings2) : []);
  const usesSecrets = strings2(doc).some((value) => { const i = value.indexOf("${{"); return i !== -1 && /\bsecrets\b/i.test(value.slice(i)); });
  const inherits = jobs.some((job) => job && typeof job === "object" && Object.hasOwn(job, "secrets") && (typeof job.secrets === "string" || job.secrets !== null && typeof job.secrets === "object"));
  if (usesSecrets || inherits) problems.push("merge-gates.yml may not use secrets");
  return problems;
}

// WP5 auto-merge on approval (process review 2026-12-03). It writes merge state with the owner's token, so: it starts
// only from gate status changes, PR CI and probe completions, schedule or workflow_dispatch on main, on a
// GitHub-hosted runner, with top-level permissions: {}, a credential-less checkout of main, and the author token named
// once, only in the step that runs scripts/auto-merge/arm.mjs.
// Text-only reader of a job's own `if:` (no YAML parser): the key line at 4-space indent plus every deeper-indented
// continuation line. Strip YAML comments from plain scalars and preserve folded or literal block content.
export function jobIfText(lines) {
  const withoutComment = (line) => line.replace(/[ \t]+#.*$/, "");
  const headers = lines.flatMap((line, i) => /^ {4}(?:if|"if"|'if')\s*:(?:\s|$)/.test(line) ? [i] : []);
  if (!headers.length) return "";
  if (headers.length !== 1 || !lines[headers[0]].startsWith("    if:")) return null;
  const start = headers[0];
  const header = withoutComment(lines[start]);
  const value = header.slice(7).trim();
  const block = /^[>|](?:[1-9][+-]?|[+-][1-9]?)?$/.test(value);
  if (!block && (!value || /^[-?:,\[\]{}#&*!|>'"%@`]/.test(value))) return null;
  const out = [header];
  const explicit = block && /[1-9]/.exec(value);
  let indent = explicit ? 4 + Number(explicit[0]) : null;
  for (const line of lines.slice(start + 1)) {
    if (line.trim() === "") {
      if (block) out.push(line);
      continue;
    }
    const width = /^ */.exec(line)[0].length;
    if (!block && /^\s*#/.test(line)) continue;
    if (width <= 4) break;
    if (line[width] === "\t") return null;
    if (block) {
      indent ??= width;
      if (width < indent) {
        if (line[width] === "#") break;
        return null;
      }
    }
    out.push(block ? line : withoutComment(line));
  }
  return out.join("\n");
}
export const AUTO_MERGE_PATH = ".github/workflows/auto-merge-on-approval.yml";
export const AUTO_MERGE_TRIGGERS = Object.freeze(["status", "workflow_run", "schedule", "workflow_dispatch"]);
export const AUTO_MERGE_RUN = "run: node scripts/auto-merge/arm.mjs";
const AUTO_MERGE_STATUS_GUARD = "(github.event_name != 'status' || github.event.context == 'modelplan-gates')";
const AUTO_MERGE_CI_GUARD = "(github.event_name != 'workflow_run' || (github.event.workflow_run.head_repository.full_name == github.repository && github.event.workflow_run.head_branch != 'main' && ((github.event.workflow_run.name != 'merge-gates probe' && github.event.workflow_run.event == 'pull_request') || (github.event.workflow_run.name == 'merge-gates probe' && github.event.workflow_run.conclusion == 'success' && contains(fromJSON('[\"pull_request\",\"pull_request_review\"]'), github.event.workflow_run.event)))))";
// #2553: at most one automatic run and one waiting, manual runs apart, and one writer. The workflow-level group repeats the job
// condition, or an event that starts no job could replace the waiting run.
const AUTO_MERGE_COALESCE = (conjuncts) => `\${{ ${[...conjuncts, "github.event_name != 'workflow_dispatch'", "'auto-merge-on-approval-wake'"].join(" && ")} || format('auto-merge-on-approval-run-{0}', github.run_id) }}`;
const AUTO_MERGE_WRITER_LOCK = "    concurrency:\n      group: auto-merge-on-approval\n      queue: max\n      cancel-in-progress: false\n";
export function autoMergeProblems(text) {
  const problems = [];
  if (onKeys(text).join(",") !== AUTO_MERGE_TRIGGERS.join(",")) problems.push("auto-merge-on-approval.yml may start only from status, workflow_run, schedule and workflow_dispatch");
  const trigger = (key) => significant(topLevelBlock(text, "on")).match(new RegExp(`^ {2}${key}:[^\\n]*(?:\\n {3,}[^\\n]*)*`, "m"))?.[0];
  if (trigger("workflow_run") !== "  workflow_run:\n    workflows: [ci, repo checks, merge-gates probe]\n    types: [completed]")
    problems.push("auto-merge-on-approval.yml's workflow_run follows only ci, repo checks and merge-gates probe completions");
  const steps = text.slice(text.search(/^ {4}steps:/m));
  if (steps.split("\n").some((l) => /\bgithub\s*(?:\.\s*(?:event\b|head_ref\b)|\[)|toJSON\(\s*github\b/i.test(l)))
    problems.push("auto-merge-on-approval.yml's steps read no event field: every automatic run reconciles live state");
  if (!/^permissions: \{\}$/m.test(text)) problems.push("auto-merge-on-approval.yml needs top-level permissions: {}");
  if (/self-hosted|^\s+[a-z-]+:\s*write\b/m.test(text)) problems.push("auto-merge-on-approval.yml runs on a hosted runner and asks for no write permission (the author token arms)");
  // The job condition is the main-ref guard: only main's definition, in this repository, with the switch set, and a manual run only by the owner account.
  // Read the parsed job-level if: of the token-bearing job, never the job text (a comment or step name could hold the needles).
  let cond = "";
  const parsed = parseWorkflowYaml(text);
  if (parsed.error) problems.push("auto-merge-on-approval.yml requires a valid parsed YAML document");
  else if (parsed.unavailable) {
    // Same scope as the parsed branch: only the token-bearing job's own job-level if:, never another job's condition.
    const bearing = jobBlocks(text).filter((j) => j.lines.some((l) => !/^\s*#/.test(l) && l.includes("secrets.")));
    if (bearing.length !== 1) problems.push("auto-merge-on-approval.yml has exactly one token-bearing job");
    cond = bearing.length === 1 ? jobIfText(bearing[0].lines) : "";
    if (cond === null) {
      problems.push("auto-merge-on-approval.yml cannot read the job condition without PyYAML");
      cond = "";
    }
  }
  else {
    const jobs = parsed.doc?.jobs && typeof parsed.doc.jobs === "object" && !Array.isArray(parsed.doc.jobs) ? Object.values(parsed.doc.jobs) : [];
    const bearing = jobs.filter((job) => job && typeof job === "object" && strings(job).some((s) => s.includes("secrets.")));
    if (bearing.length !== 1) problems.push("auto-merge-on-approval.yml has exactly one token-bearing job");
    cond = bearing.length === 1 && typeof bearing[0].if === "string" ? bearing[0].if : "";
  }
  for (const needle of ["github.repository == 'modelplan/modelplan'", "github.ref == 'refs/heads/main'", "vars.AUTO_MERGE_ON_APPROVAL != 'off'",
    "github.actor_id == '11829005'"])
    if (!cond.includes(needle)) problems.push(`auto-merge-on-approval.yml's job condition must keep ${needle}`);
  const conjuncts = topConjuncts(cond);
  for (const guard of [AUTO_MERGE_STATUS_GUARD, AUTO_MERGE_CI_GUARD])
    if (!conjuncts?.includes(guard)) problems.push(`auto-merge-on-approval.yml's job condition must keep ${guard}`);
  const coalesce = significant(topLevelBlock(text, "concurrency") ?? "").replace(/\s+/g, " ").trim();
  if (!conjuncts || coalesce !== `concurrency: group: >- ${AUTO_MERGE_COALESCE(conjuncts)} cancel-in-progress: false`)
    problems.push("auto-merge-on-approval.yml's workflow concurrency coalesces exactly the automatic events that its job condition admits");
  if (text.split(AUTO_MERGE_WRITER_LOCK).length !== 2) problems.push("auto-merge-on-approval.yml's job keeps the shared writer lock (queue: max, no cancellation)");
  const checkouts = (text.match(/uses: actions\/checkout@/g) ?? []).length;
  if (!checkouts || checkouts !== (text.match(/^\s+persist-credentials: false$/gm) ?? []).length || checkouts !== (text.match(/^\s+ref: main$/gm) ?? []).length || /^\s+ref: (?!main$)/m.test(text))
    problems.push("auto-merge-on-approval.yml checks out main only, without credentials");
  const named = [...text.matchAll(/\bsecrets\.([A-Za-z0-9_]+)/g)].map((m) => m[1]);
  if (named.join(",") !== "PR_REVIEW_COMMENT_TOKEN") problems.push("auto-merge-on-approval.yml names only secrets.PR_REVIEW_COMMENT_TOKEN, once");
  const holders = jobBlocks(text).flatMap((j) => stepBlocks(j.lines)).filter((s) => s.some((l) => l.includes("secrets.")));
  if (holders.length !== 1 || holders[0].filter((l) => /^\s+run:/.test(l)).map((l) => l.trim()).join("\n") !== AUTO_MERGE_RUN)
    problems.push("the author token may be used only by the step that runs scripts/auto-merge/arm.mjs");
  return problems;
}

// D587 WP2/WP3: train-ok.yml judges the main train and may open one revert PR. It starts only from events that run main's
// definition, checks out the default branch without credentials, and names exactly one secret, TRAIN_REVERT_TOKEN, once,
// in the one step that runs scripts/train/revert.mjs, in a job bound to the train-revert environment.
export const TRAIN_OK_PATH = ".github/workflows/train-ok.yml";
export const TRAIN_REVERT_RUN = "run: node scripts/train/revert.mjs";
export const TRAIN_REQUEUE_RUN = "run: node scripts/train/requeue.mjs";
export function trainOkProblems(text) {
  const problems = [];
  const keys = onKeys(text);
  if (!keys.length || keys.some((k) => !["workflow_run", "workflow_dispatch"].includes(k))) problems.push("train-ok.yml may start only from workflow_run or workflow_dispatch");
  if (/self-hosted|pull_request_target/.test(text)) problems.push("train-ok.yml runs only on GitHub-hosted runners");
  const checkouts = (text.match(/uses: actions\/checkout@/g) ?? []).length;
  if (!checkouts || checkouts !== (text.match(/^\s+persist-credentials: false$/gm) ?? []).length || checkouts !== (text.match(/^\s+ref: \$\{\{ github\.event\.repository\.default_branch \}\}$/gm) ?? []).length || /^\s+ref: (?!\$\{\{ github\.event\.repository\.default_branch \}\}$)/m.test(text))
    problems.push("every train-ok.yml checkout is the default branch, without credentials");
  // The gates App's two secrets belong to the publisher (trainOkAppProblems); every other secret is the author token, once.
  const named = [...text.matchAll(/\bsecrets\.([A-Za-z0-9_]+)/g)].map((m) => m[1]).filter((n) => !["GATES_APP_ID", "GATES_APP_PRIVATE_KEY"].includes(n));
  if (named.join(",") !== "TRAIN_REVERT_TOKEN") problems.push("train-ok.yml names only secrets.TRAIN_REVERT_TOKEN besides the gates App's, once");
  const jobs = jobBlocks(text);
  const holders = jobs.flatMap((j) => stepBlocks(j.lines).map((s) => ({ job: j, s }))).filter(({ s }) => s.some((l) => /secrets\.(?!GATES_APP_)/.test(l)));
  if (holders.length !== 1 || holders[0].s.filter((l) => /^\s+run:/.test(l)).map((l) => l.trim()).join("\n") !== TRAIN_REVERT_RUN)
    problems.push("the revert token may be used only by the step that runs scripts/train/revert.mjs");
  else if (!holders[0].job.lines.includes("    environment: train-revert") || !holders[0].job.lines.some((l) => l.includes("vars.TRAIN_REVERT == 'on'")))
    problems.push("the revert job is bound to the train-revert environment and the TRAIN_REVERT switch");
  // D648: the workflow token may rerun train jobs (actions: write) only in red (WP3, behind TRAIN_RED_INCIDENT) and requeue
  // (never-acquired hosted legs, scripts/train/requeue.mjs); requeue holds no secret and no environment.
  const writers = jobs.filter((j) => j.lines.some((l) => /^\s+actions: write\s*$/.test(l))).map((j) => j.name);
  if (writers.some((n) => !["red", "requeue"].includes(n))) problems.push("only the red and requeue jobs of train-ok.yml may hold actions: write");
  const requeue = jobs.find((j) => j.name === "requeue");
  if (requeue) {
    const body = requeue.lines.join("\n");
    if (/secrets\.|^\s+environment:/m.test(body)) problems.push("the requeue job holds no secret and no environment");
    if (requeue.lines.filter((l) => /^\s+run:/.test(l)).map((l) => l.trim()).join("\n") !== TRAIN_REQUEUE_RUN) problems.push("the requeue job only runs scripts/train/requeue.mjs");
  }
  // SOL-1628-1: the same rules on the parsed document (inherited and shorthand permissions, the real job condition; a comment
  // counts for nothing). Without PyYAML the text rules above and below still apply.
  const parsed = parseWorkflowYaml(text);
  if (parsed.error) problems.push("train-ok.yml must parse: " + parsed.error);
  else if (parsed.doc) {
    for (const [name, job] of Object.entries(parsed.doc.jobs ?? {})) {
      const perms = job?.permissions ?? parsed.doc.permissions;
      // An unset permissions key at both levels is the repository default token, which may write Actions.
      const actionsWrite = perms === undefined || perms === "write-all" || (perms && typeof perms === "object" && perms.actions === "write");
      if (actionsWrite && !["red", "requeue"].includes(name)) problems.push("only the red and requeue jobs of train-ok.yml may hold actions: write (effective permissions of " + name + ")");
    }
    // SOL-1628-2: the two Actions-write jobs run exactly their one approved command: every run: step, count and text.
    for (const [name, cmd] of [["red", "node scripts/train/red.mjs"], ["requeue", "node scripts/train/requeue.mjs"]]) {
      const job = parsed.doc.jobs?.[name];
      if (!job) continue;
      const runs = (Array.isArray(job.steps) ? job.steps : []).filter((s) => s && typeof s === "object" && "run" in s).map((s) => String(s.run).trim());
      if (runs.length !== 1 || runs[0] !== cmd) problems.push("the " + name + " job of train-ok.yml runs exactly one shell step: " + cmd);
    }
    const cond = parsed.doc.jobs?.requeue?.if;
    if (parsed.doc.jobs?.requeue && !(typeof cond === "string" && (topConjuncts(cond) ?? []).includes("vars.TRAIN_REQUEUE != 'off'"))) problems.push("the requeue job is behind the TRAIN_REQUEUE switch");
  } else if (requeue && !requeue.lines.some((l) => !/^\s*#/.test(l) && l.includes("vars.TRAIN_REQUEUE != 'off'"))) problems.push("the requeue job is behind the TRAIN_REQUEUE switch");
  return problems;
}

export const PR_REVIEW_TRIGGERS = Object.freeze(["workflow_run", "workflow_dispatch"]);

export function prReviewProblems(text) {
  const problems = [];
  const on = topLevelBlock(text, "on");
  const keys = on ? [...on.matchAll(/^ {2}([A-Za-z_]+):/gm)].map((m) => m[1]) : [];
  if (!keys.length || keys.some((k) => !PR_REVIEW_TRIGGERS.includes(k))) problems.push("pr-review.yml may start only from workflow_run or workflow_dispatch");
  if (!/^permissions: \{\}$/m.test(text)) problems.push("pr-review.yml needs top-level permissions: {}");
  if (!/^\s+persist-credentials: false$/m.test(text)) problems.push("pr-review.yml checkout must not persist credentials");
  if (text.split("\n").filter((l) => l.trim() === PR_REVIEW_ROUTE).length !== 1) problems.push("pr-review.yml has exactly one review-runner job");
  return problems;
}

// The Sol workflow reviewer (owner D352). Hosted runners only; it may start only from events that run main's
// definition (workflow_run, workflow_dispatch). Every checkout is main's, without credentials. The model
// credentials (OpenAI key, GLM key and base URL) appear once each, only in the review step, and the comment token only
// in the post step; each step runs exactly the expected script and no other secret is named.
export const PR_REVIEW_SOL_PATH = ".github/workflows/pr-review-sol.yml";
export const PR_REVIEW_SOL_TRIGGERS = Object.freeze(["workflow_run", "workflow_dispatch"]);
// WP4 (D552): the reviewer App's mint step, pinned by commit SHA (a moved tag cannot swap the code that reads the key).
export const APP_TOKEN_USES = "uses: actions/create-github-app-token@f418cff399f7aef4c2f0ad47e25ca7a6abbdd6fc # v3.4.0";
export const APP_REVIEW_RUN = "run: node scripts/pr-review/app-review.mjs";
export const APP_REVIEW_IF = "if: steps.post.outputs.app_review == 'true'";
// The mint step's inputs, exactly: the App ID from the environment's variable, the key from its secret, one repository,
// and one permission. Nothing else (no skip-token-revoke, no wider permission, no other owner or repository).
export const APP_TOKEN_WITH = Object.freeze([
  "app-id: ${{ vars.REVIEWER_APP_ID }}",
  "private-key: ${{ secrets.REVIEWER_APP_PRIVATE_KEY }}",
  "owner: modelplan",
  "repositories: modelplan",
  "permission-pull-requests: write",
]);
const SOL_SECRET_STEPS = Object.freeze({
  OPENAI_API_KEY: "run: node scripts/pr-review/sol-call.mjs",
  GLM_API_KEY: "run: node scripts/pr-review/sol-call.mjs",
  GLM_BASE_URL: "run: node scripts/pr-review/sol-call.mjs",
  PR_REVIEW_COMMENT_TOKEN: "run: node scripts/pr-review/sol-post.mjs",
  REVIEWER_APP_PRIVATE_KEY: APP_TOKEN_USES,
});
// The pr-review environment (model keys, the owner's comment token, the reviewer App key; GitHub limits it to main) may
// be named only by a job that runs main's own scripts: the workflow starts only from events that run the default branch's
// definition (workflow_run, workflow_dispatch, schedule, and filtered status for the lander), the job (or the job it needs) is gated on refs/heads/main in this
// repository, and every checkout in the file is main's, without persisted credentials. So no job holding these secrets
// ever runs or checks out PR-branch code. The reviewer App's key, ID and mint action may appear only in pr-review-sol.yml.
export const PR_REVIEW_ENV_TRIGGERS = Object.freeze(["workflow_run", "workflow_dispatch", "schedule"]);
const MAIN_GATE = "github.repository == 'modelplan/modelplan' && github.ref == 'refs/heads/main'";
const PR_REVIEW_ENV_LINE = /^\s*(?:-\s*)?environment\s*:\s*["']?pr-review["']?\s*(?:#.*)?$|^\s*(?:-\s*)?name\s*:\s*["']?pr-review["']?\s*(?:#.*)?$/im;
// The top-level && conjuncts of a job condition ("if: ..." text, a folded block joined), or null when it has a top-level ||
// or cannot be split (unbalanced parentheses, brackets or quotes): such a condition never counts as requiring anything.
export function topConjuncts(cond) {
  let s = String(cond ?? "").trim().replace(/^if:\s*/, "").replace(/^[>|](?:[1-9][+-]?|[+-][1-9]?)?\s+/, "").trim();
  const wrapped = /^\$\{\{([\s\S]*)\}\}$/.exec(s);
  if (wrapped) s = wrapped[1].trim();
  if (s.includes("${{")) return null;
  const out = [];
  let depth = 0, quote = false, start = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) { if (ch === "'") { if (s[i + 1] === "'") i++; else quote = false; } continue; }
    if (ch === "'") quote = true;
    else if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") { if (--depth < 0) return null; }
    else if (depth === 0 && s.startsWith("||", i)) return null;
    else if (depth === 0 && s.startsWith("&&", i)) { out.push(s.slice(start, i).trim()); start = i + 2; i++; }
  }
  if (quote || depth !== 0) return null;
  out.push(s.slice(start).trim());
  return out.map((c) => c.replace(/\s+/g, " "));
}
export function requiresMainGate(cond) {
  const c = topConjuncts(cond);
  if (!c) return false;
  if (c.length === 1 && c[0] === "false") return true;
  return MAIN_GATE.split(" && ").every((part) => c.includes(part));
}
// D587 WP2: the train publisher's one App token. Every create-github-app-token use is the pinned action with exactly the
// gates App's two secrets, in a job bound to the merge-gates environment (main only), and no other secret is named.
export const TRAIN_OK_WORKFLOW_PATH = ".github/workflows/train-ok.yml";
export function trainOkAppProblems(text) {
  const problems = [];
  const named = [...text.matchAll(/\bsecrets\.([A-Za-z0-9_]+)/g)].map((m) => m[1]);
  // WP3: the revert job's author token is the one other secret (its own rules: trainOkProblems).
  if (named.slice().sort().join(",") !== "GATES_APP_ID,GATES_APP_PRIVATE_KEY,TRAIN_REVERT_TOKEN") problems.push("train-ok.yml may name only the gates App's two secrets and TRAIN_REVERT_TOKEN, once each");
  const uses = [...text.matchAll(/uses:\s*(\S*create-github-app-token\S*)/gi)].map((m) => m[1]);
  if (uses.length !== 1 || !GATES_APP_ACTION.test(uses[0])) problems.push("train-ok.yml mints one gates App token with the pinned create-github-app-token");
  const jobs = jobBlocks(text).filter((j) => j.lines.some((l) => /create-github-app-token|secrets\.GATES_/i.test(l)));
  if (jobs.some((j) => !j.lines.includes("    environment: merge-gates"))) problems.push("train-ok.yml mints the gates App token only in the merge-gates environment");
  return problems;
}
// WP4 arming (D711): codex-loop.yml's worker-on job is the only place besides pr-review-sol.yml that may name the reviewer App's
// key. It runs only when vars.CODEX_LOOP_MODE is exactly "on" (and main-only, pr-review environment); plan and the shadow worker
// hold no secret, no App and no environment. Inside worker-on: one SHA-pinned mint step (the same inputs as pr-review-sol.yml),
// its token read once by the loop step, which also holds the comment token and runs only codex-loop-run.mjs.
export const CODEX_LOOP_PATH = ".github/workflows/codex-loop.yml";
export const CODEX_LOOP_ON_JOB = "worker-on";
export const CODEX_LOOP_RUN = "run: node scripts/pr-review/codex-loop-run.mjs";
function withoutJob(text, name) {
  const lines = text.split("\n");
  const i = lines.indexOf("  " + name + ":");
  if (i < 0) return text;
  let j = lines.findIndex((l, k) => k > i && /^\S|^ {2}\S/.test(l));
  if (j < 0) j = lines.length;
  return [...lines.slice(0, i), ...lines.slice(j)].join("\n");
}
export function codexLoopProblems(text) {
  const problems = [];
  const jobs = jobBlocks(text);
  const on = jobs.filter((j) => j.name === CODEX_LOOP_ON_JOB);
  if (on.length !== 1) return [`codex-loop.yml has exactly one ${CODEX_LOOP_ON_JOB} job`];
  const j = on[0];
  const has = (job, term) => (topConjuncts(jobIfText(job.lines)) ?? []).includes(term);
  if (!has(j, "vars.CODEX_LOOP_MODE == 'on'")) problems.push(`the ${CODEX_LOOP_ON_JOB} job runs only when vars.CODEX_LOOP_MODE == 'on' (a top-level conjunct)`);
  if (!requiresMainGate(jobIfText(j.lines))) problems.push(`the ${CODEX_LOOP_ON_JOB} job requires the main-only gate (${MAIN_GATE})`);
  if (!j.lines.includes("    environment: pr-review")) problems.push(`the ${CODEX_LOOP_ON_JOB} job uses the pr-review environment`);
  const worker = jobs.find((x) => x.name === "worker");
  if (!worker || !has(worker, "vars.CODEX_LOOP_MODE == 'shadow'")) problems.push("the shadow worker runs only when vars.CODEX_LOOP_MODE == 'shadow'");
  // Everything outside worker-on is credential-free.
  const rest = withoutJob(text, CODEX_LOOP_ON_JOB);
  if ([rest, decodedVariant(rest)].some((t) => /\bsecrets(?:\.|\s*\[)|REVIEWER_APP_|create-github-app-token|environment\s*:|steps\.reviewer-app|REVIEWER_APP_TOKEN/i.test(t.split("\n").filter((l) => !/^\s*#/.test(l)).join("\n"))))
    problems.push(`the reviewer App, secrets and environments appear only in the ${CODEX_LOOP_ON_JOB} job`);
  const body = j.lines.join("\n");
  const named = [...body.matchAll(/\bsecrets\.([A-Za-z0-9_]+)/g)].map((m) => m[1]).sort().join(",");
  if (named !== "PR_REVIEW_COMMENT_TOKEN,REVIEWER_APP_PRIVATE_KEY") problems.push(`${CODEX_LOOP_ON_JOB} names exactly PR_REVIEW_COMMENT_TOKEN and REVIEWER_APP_PRIVATE_KEY, once each`);
  const steps = stepBlocks(j.lines);
  const mintAt = steps.findIndex((s2) => s2.some((l) => l.includes("create-github-app-token")));
  if ((body.match(/create-github-app-token/g) ?? []).length !== 1 || mintAt < 0) return [...problems, `${CODEX_LOOP_ON_JOB} has exactly one reviewer App mint step`];
  const mint = steps[mintAt];
  const line = (st, re) => st.map((l) => l.trim().replace(/^-\s+/, "")).filter((l) => re.test(l));
  if (line(mint, /^uses:/).join("\n") !== APP_TOKEN_USES) problems.push("the reviewer App mint step uses the pinned create-github-app-token");
  if (line(mint, /^id:/).join("\n") !== "id: reviewer-app") problems.push("the reviewer App mint step has id reviewer-app");
  if (line(mint, /^if:/).length) problems.push("the reviewer App mint step has no condition of its own (the job's gate decides)");
  const withLines = mint.slice(mint.findIndex((l) => /^\s+with:\s*$/.test(l)) + 1).map((l) => l.trim()).filter(Boolean);
  if (withLines.join("\n") !== APP_TOKEN_WITH.join("\n")) problems.push("the reviewer App mint step's inputs are exactly the App ID, key, one repository and pull_requests: write");
  if ((body.match(/vars\.REVIEWER_APP_ID/g) ?? []).length !== 1) problems.push("vars.REVIEWER_APP_ID only in the mint step");
  if (mint.filter((l) => /secrets\./.test(l)).join("\n").trim() !== "private-key: ${{ secrets.REVIEWER_APP_PRIVATE_KEY }}") problems.push("secrets.REVIEWER_APP_PRIVATE_KEY only as the mint step's private-key");
  const use = steps[mintAt + 1] ?? [];
  const refs = (body.match(/steps\.reviewer-app\.outputs/g) ?? []).length;
  if (refs !== 1 || !use.some((l) => l.trim() === "REVIEWER_APP_TOKEN: ${{ steps.reviewer-app.outputs.token }}")) problems.push("the reviewer App token is read once, by the step after the mint step");
  if (line(use, /^(run|uses):/).join("\n") !== CODEX_LOOP_RUN) problems.push(`the reviewer App token step runs only ${CODEX_LOOP_RUN.slice(5)}`);
  if (line(use, /^if:/).length) problems.push("the loop step has no condition of its own");
  const holders = steps.filter((st) => st.some((l) => l.includes("secrets.PR_REVIEW_COMMENT_TOKEN")));
  if (holders.length !== 1 || holders[0] !== use || !use.some((l) => l.trim() === "GH_TOKEN: ${{ secrets.PR_REVIEW_COMMENT_TOKEN }}")) problems.push("secrets.PR_REVIEW_COMMENT_TOKEN only as GH_TOKEN of the loop step");
  if (/^ {4}outputs:/m.test(body)) problems.push(`${CODEX_LOOP_ON_JOB} exposes no job output`);
  if (/upload-artifact|ACTIONS_STEP_DEBUG|ACTIONS_RUNNER_DEBUG|set -x|skip-token-revoke/i.test(text)) problems.push("codex-loop.yml uploads nothing and turns on no tracing or token keep-alive");
  if (/\bsteps\s*\[|\bsecrets\s*\[|tojson\(\s*(?:steps|secrets)\b/i.test(text)) problems.push("codex-loop.yml reads steps and secrets only by name");
  // The App mint input permission-pull-requests is the App token's scope; no job token gets any write.
  if (/^\s+(?!permission-pull-requests:)[a-z-]+:\s*write\b/m.test(text)) problems.push("codex-loop.yml asks for no write permission (the comment token and the App token write)");
  if (/self-hosted|pull_request_target/.test(text)) problems.push("codex-loop.yml runs only on GitHub-hosted runners");
  return problems;
}

// The translator has one main-only job, one scoped App mint and one credential consumer.
// Pin the complete executable workflow shape, including its serialization and App token boundary.
const TRANSLATOR_PATH = ".github/workflows/review-translator.yml";
const TRANSLATOR_WORKFLOW = [
  "name: review translator",
  "on:",
  "  issue_comment:",
  "    types: [created, edited, deleted]",
  "  workflow_run:",
  "    workflows: [merge-gates probe]",
  "    types: [requested, completed]",
  "  schedule:",
  "    - cron: '*/10 * * * *'",
  "  workflow_dispatch:",
  "permissions: {}",
  "jobs:",
  "  translate:",
  "    if: github.repository == 'modelplan/modelplan' && github.ref == 'refs/heads/main' && vars.CODEX_TRANSLATOR_PRS != '' && vars.CODEX_TRANSLATOR_PRS != 'off' && (github.event_name == 'schedule' || github.event_name == 'workflow_dispatch' || (github.event_name == 'issue_comment' && github.event.issue.pull_request && github.event.comment.user.login == 'chatgpt-codex-connector[bot]' && github.event.comment.user.id == 199175422 && github.event.comment.user.type == 'Bot') || (github.event_name == 'workflow_run' && ((github.event.action == 'requested' || github.event.action == 'completed') && (github.event.workflow_run.event == 'pull_request_review' || github.event.workflow_run.event == 'pull_request_review_comment') || (github.event.action == 'completed' && github.event.workflow_run.conclusion == 'success'))))",
  "    concurrency:",
  "      group: review-translator",
  "      cancel-in-progress: false",
  "    runs-on: ubuntu-24.04",
  "    timeout-minutes: 15",
  "    environment: pr-review",
  "    permissions:",
  "      contents: read",
  "    steps:",
  "      - uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683 # v4.2.2",
  "        with:",
  "          ref: main",
  "          persist-credentials: false",
  "      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4.4.0",
  "        with:",
  "          node-version: '24'",
  "      - uses: actions/create-github-app-token@f418cff399f7aef4c2f0ad47e25ca7a6abbdd6fc # v3.4.0",
  "        id: reviewer-app",
  "        with:",
  "          app-id: ${{ vars.REVIEWER_APP_ID }}",
  "          private-key: ${{ secrets.REVIEWER_APP_PRIVATE_KEY }}",
  "          owner: modelplan",
  "          repositories: modelplan",
  "          permission-pull-requests: write",
  "      - run: node scripts/pr-review/app-review.mjs",
  "        env:",
  "          TRANSLATE_CONNECTOR: 'true'",
  "          CODEX_LOOP_MODE: ${{ vars.CODEX_LOOP_MODE }}",
  "          CODEX_TRANSLATOR_PRS: ${{ vars.CODEX_TRANSLATOR_PRS }}",
  "          GH_TOKEN: ${{ steps.reviewer-app.outputs.token }}",
].join("\n");
function translatorProblems(text) {
  const executable = text.split("\n").filter((line) => !line.startsWith("#")).join("\n").trim();
  return executable === TRANSLATOR_WORKFLOW ? [] : ["review-translator.yml must retain its main-only serialized credential boundary"];
}

export function reviewerCredentialProblems(text, path = "") {
  if (path === TRANSLATOR_PATH) return translatorProblems(text);
  const problems = new Set();
  const dec = decodedVariant(text);
  // merge-gates.yml mints its own gates App token (pinned and constrained by gatesWorkflowProblems); only the reviewer App is barred.
  // train-ok.yml (D587 WP2) mints the same gates App token to write the publisher-only branch green, under trainOkAppProblems.
  // mac-compile.yml's report job mints the same gates App token (1507; pinned and constrained by macCompileAppProblems).
  const credRe = path === MERGE_GATES_PATH || path === TRAIN_OK_WORKFLOW_PATH || path === MAC_COMPILE_PATH ? /REVIEWER_APP_/i : /REVIEWER_APP_|create-github-app-token/i;
  if (path === TRAIN_OK_WORKFLOW_PATH) for (const p of trainOkAppProblems(text)) problems.add(p);
  if (path === CODEX_LOOP_PATH) for (const p of codexLoopProblems(text)) problems.add(p);
  // pr-review-sol.yml and codex-loop.yml's worker-on job (checked above) are the only places the reviewer App is named.
  const scan = path === CODEX_LOOP_PATH ? withoutJob(text, CODEX_LOOP_ON_JOB) : text;
  if (path !== PR_REVIEW_SOL_PATH && [scan, decodedVariant(scan)].some((t) => credRe.test(t)))
    problems.add(path === CODEX_LOOP_PATH ? "the reviewer App credentials outside the codex-loop worker-on job" : "the reviewer App credentials outside pr-review-sol.yml");
  let names = [text, dec].some((t) => PR_REVIEW_ENV_LINE.test(t));
  const parsed = /environment/i.test(dec) ? parseWorkflowYaml(text) : null;
  if (parsed?.doc?.jobs && typeof parsed.doc.jobs === "object") for (const job of Object.values(parsed.doc.jobs)) {
    const e = job?.environment;
    const name = typeof e === "string" ? e : e && typeof e === "object" ? e.name : null;
    if (typeof name === "string" && /pr-review/i.test(name)) names = true;
    else if (typeof name === "string" && /\$\{\{/.test(name)) problems.add("an environment chosen at run time");
  }
  if (!names) return [...problems];
  const keys = onKeys(text);
  if (!keys.length || keys.some((k) => !PR_REVIEW_ENV_TRIGGERS.includes(k) && !(path === AUTO_MERGE_PATH && k === "status")))
    problems.add("a workflow naming the pr-review environment may start only from workflow_run, workflow_dispatch or schedule (status is reserved for auto-merge-on-approval.yml)");
  const envJobs = jobBlocks(text).filter((j) => j.lines.some((l) => /^ {4}environment: pr-review$/.test(l)));
  // macrevb-1478-1: EVERY job naming the environment uses the plain form (so the gate checks below see it): no object form
  // ({name: pr-review} or a name: line), no quoted spelling, in any job, beside a plain one or not.
  const plain = "the pr-review environment is named only as a job's plain 'environment: pr-review'";
  if (!envJobs.length) problems.add(plain);
  for (const t of [text, dec]) if (/^\s*(?:-\s*)?environment\s*:\s*(?:\{|["'])|^\s*(?:-\s*)?environment\s*:\s*(?:#.*)?$|^\s*(?:-\s*)?name\s*:\s*["']?pr-review["']?\s*(?:#.*)?$/m.test(t)
    && /pr-review/i.test(t)) {
    // An environment written in any other form, in a file that names pr-review: refused unless the YAML view proves it is not pr-review.
    const other = [...t.matchAll(/^ {4}environment:(.*)$/gm)].filter((m) => m[1].trim() !== "pr-review");
    if (other.length || /^\s*(?:-\s*)?name\s*:\s*["']?pr-review["']?\s*(?:#.*)?$/m.test(t)) problems.add(plain);
  }
  if (parsed?.doc?.jobs && typeof parsed.doc.jobs === "object") {
    const want = Object.entries(parsed.doc.jobs).filter(([, job]) => {
      const e = job?.environment;
      const n = typeof e === "string" ? e : e && typeof e === "object" ? e.name : null;
      return typeof n === "string" && /pr-review/i.test(n);
    }).map(([k]) => k).sort().join(",");
    if (want !== envJobs.map((j) => j.name).sort().join(",")) problems.add(plain);
  }
  // macrevb-1478-1: the gate must be REQUIRED, not merely mentioned: both of its comparisons are top-level conjuncts of the job's
  // condition (no top-level ||), or the job is disabled (${{ false }}). A job that inherits the gate from the job it needs must not
  // run when that job was skipped: no status function (always(), failure(), cancelled(), success() widening) in its own condition.
  // GitHub matches status-function names case-insensitively (always(), Always(), ALWAYS()), so this does too.
  const STATUS_FN = /\b(?:always|failure|cancelled|success)\s*\(/i;
  for (const j of envJobs) {
    const need = /^ {4}needs: ([\w-]+)\s*$/.exec(j.lines.find((l) => /^ {4}needs:/.test(l)) ?? "")?.[1];
    const parent = need ? jobBlocks(text).find((x) => x.name === need) : null;
    const condition = jobIfText(j.lines);
    const inheritsGate = parent && condition !== null && requiresMainGate(jobIfText(parent.lines)) && !STATUS_FN.test(condition);
    if (!requiresMainGate(condition) && !inheritsGate) problems.add(`job ${j.name} uses the pr-review environment without requiring the main-only gate (${MAIN_GATE})`);
  }
  const checkouts = (text.match(/uses: actions\/checkout@/g) ?? []).length;
  if (checkouts !== (text.match(/^\s+ref: main$/gm) ?? []).length || /^\s+ref: (?!main$)/m.test(text)) problems.add("a workflow naming the pr-review environment checks out main only");
  if (checkouts !== (text.match(/^\s+persist-credentials: false$/gm) ?? []).length) problems.add("a workflow naming the pr-review environment persists no checkout credentials");
  return [...problems];
}

// Steps as blocks of lines, split at "- " list items at one indentation inside each job's steps.
function stepBlocks(jobLines) {
  const steps = [];
  let cur = null, indent = null, inSteps = false;
  for (const l of jobLines) {
    if (/^ {4}steps:\s*$/.test(l)) { inSteps = true; continue; }
    if (/^ {4}[A-Za-z_-]+:/.test(l)) { inSteps = false; cur = null; continue; }
    if (!inSteps) continue;
    const m = /^(\s*)- /.exec(l);
    if (m && (indent === null || m[1].length === indent)) { indent = m[1].length; cur = [l]; steps.push(cur); continue; }
    if (cur) cur.push(l);
  }
  return steps;
}

// Claude (#2802): three jobs of pr-review-sol.yml with their own rules, below. Every other rule of the file
// is applied to the text without them, unchanged, so the deciding lane may still name no other secret, write or upload.
export const CLAUDE_JOBS = Object.freeze(["claude-prepare", "claude-review", "claude-post"]);
const CLAUDE_USES = Object.freeze({
  "claude-prepare": ["actions/checkout", "actions/setup-node", "actions/upload-artifact"],
  "claude-review": ["actions/download-artifact", "actions/upload-artifact"],
  "claude-post": ["actions/checkout", "actions/setup-node", "actions/download-artifact", "actions/create-github-app-token"],
});
const CLAUDE_CALL_RUN = 'run: node "$RUNNER_TEMP/claude/bundle/claude-call.mjs"';
const CLAUDE_POST_RUN = "run: node scripts/pr-review/claude-post.mjs";
const CLAUDE_RUNS = Object.freeze({
  "claude-prepare": ["run: node scripts/pr-review/sol-prepare.mjs"],
  "claude-review": ["run: |", CLAUDE_CALL_RUN],
  "claude-post": [CLAUDE_POST_RUN, APP_REVIEW_RUN, `${CLAUDE_POST_RUN} failed`],
});
const CLAUDE_PERMISSIONS = Object.freeze({
  "claude-prepare": "contents: read|pull-requests: read|issues: read|actions: read|checks: read|statuses: read",
  "claude-review": "",
  "claude-post": "contents: read|pull-requests: write",
});
const CLAUDE_INSTALL = ["set -euo pipefail", 'cd "$RUNNER_TEMP/claude/bundle"', 'cat claude-call.mjs providers.mjs meta.json request.md | sha256sum | grep -qx "$BUNDLE  -"', "node claude-call.mjs install"].join("\n");
const CLAUDE_CONCURRENCY = `concurrency:
  group: >-
    pr-review-sol-\${{ vars.AUTO_REVIEW_PROVIDER == 'claude'
    && (inputs.claude_head && format('claude-{0}-{1}', inputs.pr, inputs.claude_head)
    || github.event.workflow_run.name == 'ci' && github.event.workflow_run.conclusion == 'success' && github.event.workflow_run.pull_requests[0].number
    && format('claude-{0}-{1}', github.event.workflow_run.pull_requests[0].number, github.event.workflow_run.head_sha))
    || github.run_id }}
  queue: max
  cancel-in-progress: false
`;
export function claudeJobProblems(text) {
  const problems = [];
  if (topLevelBlock(text, "concurrency")?.trimEnd() !== CLAUDE_CONCURRENCY.trimEnd()) problems.push("pr-review-sol.yml runs one Claude attempt per head at a time, from prepare to post, and cancels none");
  const all = jobBlocks(text);
  for (const m of text.matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)/gm)) if (!/@[0-9a-f]{40}$/.test(m[1])) problems.push("pr-review-sol.yml pins every action by commit SHA");
  for (const name of CLAUDE_JOBS) {
    const found = all.filter((j) => j.name === name);
    if (found.length !== 1) { problems.push(`pr-review-sol.yml has exactly one ${name} job`); continue; }
    const lines = found[0].lines, body = lines.join("\n"), trimmed = lines.map((l) => l.trim().replace(/^-\s+/, ""));
    const bad = (why) => problems.push(`the ${name} job ${why}`);
    const at = lines.findIndex((l) => /^ {4}permissions:/.test(l));
    const perms = [];
    for (let i = at + 1; at >= 0 && /^ {6}\S/.test(lines[i] ?? ""); i++) perms.push(lines[i].trim());
    if (at < 0 || perms.join("|") !== CLAUDE_PERMISSIONS[name] || lines[at] !== (perms.length ? "    permissions:" : "    permissions: {}")) bad("has other token permissions than its fixed ones");
    if (!lines.includes("    runs-on: ubuntu-24.04")) bad("runs only on ubuntu-24.04");
    if (!lines.includes("    continue-on-error: true")) bad("must not decide the run's result");
    if (trimmed.filter((l) => /^uses:/.test(l)).some((l) => !CLAUDE_USES[name].includes(/^uses: ([^@]+)@/.exec(l)?.[1]))) bad("uses another action");
    if (trimmed.filter((l) => /^run:/.test(l)).join("\n") !== CLAUDE_RUNS[name].join("\n")) bad("runs another command");
    if (/ACTIONS_STEP_DEBUG|ACTIONS_RUNNER_DEBUG|set -x|\bsecrets\s*\[|\bsteps\s*\[|tojson\(|secrets:\s*inherit/i.test(body)) bad("traces, or reads secrets indirectly");
    const uploads = stepBlocks(lines).filter((s) => s.some((l) => l.includes("actions/upload-artifact@"))).map((s) => s.map((l) => l.trim()).filter((l) => /^(name|path|retention-days):/.test(l)).join("|"));
    const want = { "claude-prepare": "name: claude-packet|path: ${{ runner.temp }}/pr-review-sol/claude|retention-days: 1", "claude-review": "name: claude-answer|path: ${{ runner.temp }}/claude/answer/result.json|retention-days: 1" }[name];
    if (uploads.join("\n") !== (want ?? "")) bad("uploads anything but its one artifact");
    const conjuncts = topConjuncts(jobIfText(lines)) ?? [];
    if (name === "claude-prepare" && !(requiresMainGate(jobIfText(lines)) && conjuncts.includes("vars.AUTO_REVIEW_PROVIDER == 'claude'"))) bad("runs only on main while the provider is claude");
    if (name === "claude-review" && !["needs.claude-prepare.outputs.review == 'true'", "needs.claude-prepare.outputs.attempt == github.run_attempt"].every((c) => conjuncts.includes(c))) bad("runs only for a packet prepared in the same run attempt");
    if (/cancel-in-progress: (?!false$)/m.test(body)) bad("never cancels a running review");
    if (name === "claude-prepare") {
      if (/\bsecrets\b/i.test(body) || /^ {4}environment:/m.test(body)) bad("names a secret or an environment");
      continue;
    }
    if (name === "claude-post") {
      if (!requiresMainGate(jobIfText(lines)) || !conjuncts.includes("(needs.claude-prepare.outputs.review == 'true' || needs.claude-prepare.outputs.code != '')")) bad("runs only on main, for a prepared packet or a failure code");
      if (!lines.includes("    needs: [claude-prepare, claude-review]") || !lines.includes("    environment: pr-review")) bad("follows both other jobs in the pr-review environment");
      problems.push(...claudeAppProblems(body, stepBlocks(lines)).map((why) => `the claude-post job ${why}`));
      continue;
    }
    if (!lines.includes("    needs: claude-prepare") || !lines.includes("    environment: pr-review")) bad("follows claude-prepare in the pr-review environment");
    if (/github\s*\.\s*token|GITHUB_TOKEN|GH_TOKEN|github-token|\$\{\{\s*github\b/i.test(body)) bad("gets no GitHub credential");
    const steps = stepBlocks(lines);
    const holders = steps.filter((s) => s.some((l) => /\bsecrets\b/i.test(l)));
    if ((body.match(/\bsecrets\b/gi) ?? []).length !== 1 || holders.length !== 1 || !holders[0].some((l) => l.trim() === "CLAUDE_CODE_OAUTH_TOKEN: ${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}") || !holders[0].some((l) => l.trim() === CLAUDE_CALL_RUN)) bad("names CLAUDE_CODE_OAUTH_TOKEN once, in the call step");
    const install = steps.find((s) => s.some((l) => l.trim() === "run: |"));
    if ((install ?? []).slice(install?.findIndex((l) => l.trim() === "run: |") + 1).map((l) => l.trim()).filter(Boolean).join("\n") !== CLAUDE_INSTALL) bad("checks the bundle digest before it runs the bundle");
  }
  return [...new Set(problems)];
}

// The App key and token in claude-post: the same pinned mint step as the deciding lane, the key only there, the token read once by
// the step after it, and both only after the post step selected the App.
function claudeAppProblems(body, steps) {
  const trim = (s) => (s ?? []).map((l) => l.trim().replace(/^-\s+/, "")).filter(Boolean);
  const at = steps.findIndex((s) => s.some((l) => l.includes("create-github-app-token")));
  const mint = trim(steps[at]), use = trim(steps[at + 1]), problems = [];
  if ((body.match(/create-github-app-token@/g) ?? []).length !== 1 || (body.match(/\bsecrets\b/gi) ?? []).length !== 1 || (body.match(/\bvars\.REVIEWER_APP_ID\b/g) ?? []).length !== 1 ||
    !mint.includes(APP_TOKEN_USES) || !mint.includes("id: reviewer-app") || !mint.includes(APP_REVIEW_IF) || mint.slice(mint.indexOf("with:") + 1).join("\n") !== APP_TOKEN_WITH.join("\n")) problems.push("names one secret, the App key, in the pinned mint step with its fixed inputs");
  if ((body.match(/steps\.reviewer-app\b/g) ?? []).length !== 1 || !use.includes("GH_TOKEN: ${{ steps.reviewer-app.outputs.token }}") || !use.includes(APP_REVIEW_RUN) || !use.includes(APP_REVIEW_IF)) problems.push("reads the App token once, in the step that submits the review");
  const post = trim(steps[at - 1]);
  if (!post.includes("id: post") || !post.includes(CLAUDE_POST_RUN)) problems.push("mints the App token right after the post step");
  return problems;
}

export function prReviewSolProblems(whole) {
  const problems = claudeJobProblems(whole);
  const text = CLAUDE_JOBS.reduce(withoutJob, whole);
  const keys = onKeys(text);
  if (!/^ {4}workflows: \[ci, mac-compile, review-label\]$/m.test(topLevelBlock(text, "on") ?? "")) problems.push("pr-review-sol.yml's workflow_run follows only ci, mac-compile and review-label");
  if (keys.join(",") !== PR_REVIEW_SOL_TRIGGERS.join(",")) problems.push("pr-review-sol.yml may start only from workflow_run and workflow_dispatch");
  if (!/^permissions: \{\}$/m.test(text)) problems.push("pr-review-sol.yml needs top-level permissions: {}");
  if (/self-hosted|pull_request_target/.test(text)) problems.push("pr-review-sol.yml runs only on GitHub-hosted runners");
  // The App mint step's permission-pull-requests input is the App token's scope, not the job token's (checked below).
  if (/^\s+(?!permission-pull-requests:)[a-z-]+:\s*write\b/m.test(text)) problems.push("pr-review-sol.yml asks for no write permission (the comment token posts)");
  const checkouts = (text.match(/uses: actions\/checkout@/g) ?? []).length;
  if (!checkouts || checkouts !== (text.match(/^\s+persist-credentials: false$/gm) ?? []).length) problems.push("every pr-review-sol.yml checkout must set persist-credentials: false");
  if (checkouts !== (text.match(/^\s+ref: main$/gm) ?? []).length || /^\s+ref: (?!main$)/m.test(text)) problems.push("pr-review-sol.yml checks out main only");
  const named = [...text.matchAll(/\bsecrets\.([A-Za-z0-9_]+)/g)].map((m) => m[1]);
  if (named.length !== Object.keys(SOL_SECRET_STEPS).length || Object.keys(SOL_SECRET_STEPS).some((s) => named.filter((x) => x === s).length !== 1)) problems.push(`pr-review-sol.yml names exactly ${Object.keys(SOL_SECRET_STEPS).join(", ")}, once each`);
  const steps = jobBlocks(text).flatMap((j) => stepBlocks(j.lines));
  for (const [secret, run] of Object.entries(SOL_SECRET_STEPS)) {
    const holders = steps.filter((s) => s.some((l) => l.includes(`secrets.${secret}`)));
    if (holders.length !== 1 || holders[0].filter((l) => /^\s*(?:-\s+)?(?:run|uses):/.test(l)).map((l) => l.trim().replace(/^-\s+/, "")).join("\n") !== run)
      problems.push(`secrets.${secret} must be used only by the step that runs ${run.replace(/^(run|uses): /, "")}`);
  }
  problems.push(...reviewerAppProblems(text, steps));
  return problems;
}

// WP4 (D552): the reviewer App token's path through pr-review-sol.yml. One mint step (APP_TOKEN_USES, id reviewer-app,
// exactly APP_TOKEN_WITH) after the model call and the post step; its token read exactly once, by the next step, which runs
// only app-review.mjs; both behind the post step's app_review output (the vars.REVIEWER_APP_PRS switch). No job exposes
// it as an output, nothing is uploaded and no step turns on shell tracing or step debug.
function reviewerAppProblems(text, steps) {
  const problems = [];
  const at = (pred) => steps.findIndex((s) => s.some(pred));
  const line = (s, re) => s.map((l) => l.trim().replace(/^-\s+/, "")).filter((l) => re.test(l));
  const mintAt = at((l) => l.includes("create-github-app-token"));
  const tokenRefs = [...text.matchAll(/steps\.reviewer-app\.outputs/g)].length;
  if ((text.match(/create-github-app-token/g) ?? []).length !== 1 || mintAt < 0) return ["pr-review-sol.yml has exactly one reviewer App mint step"];
  const mint = steps[mintAt];
  if (line(mint, /^uses:/).join("\n") !== APP_TOKEN_USES) problems.push("the reviewer App mint step uses the pinned create-github-app-token");
  if (line(mint, /^id:/).join("\n") !== "id: reviewer-app") problems.push("the reviewer App mint step has id reviewer-app");
  if (line(mint, /^if:/).join("\n") !== APP_REVIEW_IF) problems.push("the reviewer App mint step runs only when the post step selected the App");
  const withLines = mint.slice(mint.findIndex((l) => /^\s+with:\s*$/.test(l)) + 1).map((l) => l.trim()).filter(Boolean);
  if (withLines.join("\n") !== APP_TOKEN_WITH.join("\n")) problems.push("the reviewer App mint step's inputs are exactly the App ID, key, one repository and pull_requests: write");
  if ((text.match(/vars\.REVIEWER_APP_ID/g) ?? []).length !== 1) problems.push("vars.REVIEWER_APP_ID only in the mint step");
  const callAt = at((l) => l.trim() === "run: node scripts/pr-review/sol-call.mjs");
  const postAt = at((l) => l.trim() === "run: node scripts/pr-review/sol-post.mjs");
  if (callAt < 0 || postAt < 0 || !(mintAt > callAt && mintAt > postAt)) problems.push("the reviewer App token is minted only after the model call and the VERDICT post");
  if (!steps[postAt]?.some((l) => l.trim() === "id: post")) problems.push("the post step has id post");
  const use = steps[mintAt + 1] ?? [];
  if (tokenRefs !== 1 || !use.some((l) => l.trim() === "GH_TOKEN: ${{ steps.reviewer-app.outputs.token }}")) problems.push("the reviewer App token is read once, by the step after the mint step");
  if (line(use, /^(run|uses):/).join("\n") !== APP_REVIEW_RUN) problems.push(`the reviewer App token step runs only ${APP_REVIEW_RUN.slice(5)}`);
  if (line(use, /^if:/).join("\n") !== APP_REVIEW_IF) problems.push("the reviewer App review step runs only when the post step selected the App");
  if (use.some((l) => /secrets\./.test(l))) problems.push("the reviewer App review step names no secret");
  if (/upload-artifact|ACTIONS_STEP_DEBUG|ACTIONS_RUNNER_DEBUG|set -x|skip-token-revoke/i.test(text)) problems.push("pr-review-sol.yml uploads nothing and turns on no tracing or token keep-alive");
  // Indirect reads would escape the counts above: steps['reviewer-app'], toJSON(steps), secrets['X'], toJSON(secrets).
  if (/\bsteps\s*\[|\bsecrets\s*\[|tojson\(\s*(?:steps|secrets)\b/i.test(text)) problems.push("pr-review-sol.yml reads steps and secrets only by name");
  if (!text.includes("github.repository == 'modelplan/modelplan' && github.ref == 'refs/heads/main' &&")) problems.push("pr-review-sol.yml's resolve job runs only main's definition in this repository");
  const envJobs = jobBlocks(text).filter((j) => j.lines.some((l) => /^ {4}environment: pr-review$/.test(l)));
  if (envJobs.length !== 1 || !envJobs[0].lines.some((l) => l.trim() === "needs: resolve")) problems.push("only the review job, after resolve, uses the pr-review environment");
  return problems;
}

// The Mac compile check (owner 2026-11-15). Only mac-compile.yml may name the compile runners, with exactly this line,
// in one job whose condition is exactly MAC_COMPILE_IF. Owner dispatch on main and the main nightly use the trusted
// workflow: a pull_request run would execute the PR's own copy, so a fork could drop the condition. Read-only token
// except one statuses: write job that checks nothing out, no secrets, no persisted checkout credentials. The enforced
// boundary is the modelplan-compile runner group, restricted to mac-compile.yml@refs/heads/main. Pull requests compile
// on a hosted Mac in mac-compile-pr.yml (#3032), pinned by macPrProblems.
export const MAC_COMPILE_PATH = ".github/workflows/mac-compile.yml";
export const REVIEW_LABEL_PATH = ".github/workflows/review-label.yml";
export const MAC_COMPILE_ROUTE = "runs-on: [self-hosted, macOS, ARM64, modelplan-compile]";
const MAC_COMPILE_MAIN = "github.repository == 'modelplan/modelplan' && github.ref == 'refs/heads/main'";
const MAC_COMPILE_DISPATCH = "(github.event_name == 'workflow_dispatch' && github.actor_id == '11829005')";
const MAC_COMPILE_NIGHTLY = "(github.event_name == 'schedule' && github.workflow_ref == 'modelplan/modelplan/.github/workflows/mac-compile.yml@refs/heads/main' && github.event.schedule == '17 8 * * *')";
// The status function is required: plan follows the inventory job, which is skipped on most runs, and GitHub skips every
// later job without one behind a skipped ancestor (#2430).
export const MAC_COMPILE_IF = `if: \${{ !cancelled() && needs.plan.result == 'success' && needs.plan.outputs.run == 'true' && needs.plan.outputs.pool == 'owner' && ${MAC_COMPILE_MAIN} && (${MAC_COMPILE_DISPATCH} || ${MAC_COMPILE_NIGHTLY}) }}`;
// Per-runner seed renewal: one more job on the compile runners, pinned to a literal matrix of slot labels, started only
// by the nightly schedule or an owner dispatch (never by a PR event). The plan's output may only exclude labels (#2260).
export const MAC_COMPILE_SEED_ROUTE = 'runs-on: [self-hosted, macOS, ARM64, modelplan-compile, "${{ matrix.slot }}"]';
export const MAC_COMPILE_SEED_MATRIX = "slot: [modelplan-compile-slot-1, modelplan-compile-slot-2]";
export const MAC_COMPILE_SEED_STRATEGY = ["    strategy:", "      fail-fast: false", "      matrix:", "        " + MAC_COMPILE_SEED_MATRIX, "        exclude:",
  ...["modelplan-compile-slot-1", "modelplan-compile-slot-2"].map((slot) => `          - slot: \${{ !contains(fromJSON(needs.plan.outputs.seed_slots), '${slot}') && '${slot}' || 'none' }}`)].join("\n");
export const MAC_COMPILE_SEED_IF = `if: \${{ !cancelled() && needs.plan.result == 'success' && needs.plan.outputs.seed_slots != '' && needs.plan.outputs.seed_slots != '[]' && needs.plan.outputs.plan != '' && ${MAC_COMPILE_MAIN} && ((github.event_name == 'workflow_dispatch' && github.actor_id == '11829005') || ${MAC_COMPILE_NIGHTLY}) }}`;
// #3032 and #4098: mac-compile-pr.yml decides (its plan job's condition is pinned line
// for line: only this repository's branches, a draft only with the label "pictures"), and calls mac-compile-pr-job.yml:
// a read-only "build" and a "verdict" job inside the build lane, and an independent "pictures" job in the caller. Only verdict has statuses:
// write, which runs no repository code. No other workflow may call it, and neither file may name a secret.
export const MAC_PR_PATH = ".github/workflows/mac-compile-pr.yml";
export const MAC_PR_JOB_PATH = ".github/workflows/mac-compile-pr-job.yml";
export const MAC_PR_PLAN_IF = "if: ${{ github.repository == 'modelplan/modelplan' && (github.event_name == 'workflow_dispatch' || (github.event.pull_request.head.repo.full_name == github.repository && ((!github.event.pull_request.draft && github.event.action != 'labeled') || (contains(github.event.pull_request.labels.*.name, 'pictures') && (github.event.action != 'labeled' || github.event.label.name == 'pictures'))))) }}";
export const MAC_PR_MAC_IF = "if: ${{ needs.plan.outputs.mac == 'true' }}";
const MAC_PR_PICTURES_IF = "if: ${{ needs.plan.outputs.mac == 'true' && needs.plan.outputs.captures == 'true' }}";
const MAC_PR_CONCURRENCY = "concurrency:\n  group: mac-pr-${{ (github.event_name == 'workflow_dispatch' || (!github.event.pull_request.draft && github.event.action != 'labeled') || (contains(github.event.pull_request.labels.*.name, 'pictures') && (github.event.action != 'labeled' || github.event.label.name == 'pictures'))) && format('pr-{0}', github.event.pull_request.number || inputs.pr) || format('none-{0}', github.run_id) }}\n  cancel-in-progress: false";
const MAC_PR_CALL = "uses: ./.github/workflows/mac-compile-pr-job.yml";

// Runner acceptance smoke (owner D353, 2026-11-20). Only runner-smoke.yml may take a runner by its temporary smoke
// label, with exactly this line, in one job gated to the owner on main's definition. It starts only from
// workflow_dispatch, and the label choice may list only smoke-arm64-N names, so it can never name a production label.
export const RUNNER_SMOKE_PATH = ".github/workflows/runner-smoke.yml";
export const RUNNER_SMOKE_ROUTE = 'runs-on: [self-hosted, macOS, ARM64, "${{ inputs.label }}"]';
export const RUNNER_SMOKE_GATE = "github.repository == 'modelplan/modelplan' && github.actor_id == '11829005' && github.actor == 'guanbear' && github.triggering_actor == 'guanbear' && github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main' && (inputs.ref == 'main' || startsWith(inputs.ref, 'refs/tags/'))";
export const RUNNER_SMOKE_IF = `if: \${{ ${RUNNER_SMOKE_GATE} }}`;

export const RUNNER_SMOKE_CHECKOUT_REF = "        ref: ${{ startsWith(inputs.ref, 'refs/tags/') && inputs.ref || github.sha }}";
export const RUNNER_SMOKE_ON = [
  "on:", "  workflow_dispatch:", "    inputs:", "      label:",
  '        description: "Temporary unique smoke label of the runner under test"',
  "        type: choice", "        required: true", "        options:", "<choice>",
  "      ref:", '        description: "What to build: main (default) or a tag as refs/tags/<name>"',
  "        type: string", "        required: false", "        default: main",
].join("\n");

// First step of the smoke job (macrevc-1107-3, ruling R11): refuse any runner whose registered name is not the opaque
// smoke-arm64-N. A host-identifying default name therefore never reaches a build, and after this step the name is safe to
// print. This also keeps the V1 host and the GUI Macs out. The refusal message never repeats the name. (GitHub's own job metadata shows the name before any step runs, which
// is why the owner registers the runner under this opaque name; see docs/mac-ci.md.)
export const RUNNER_SMOKE_NAME_STEP = Object.freeze({
  name: "Refuse a runner without an opaque name",
  id: "guard",
  shell: "bash",
  run: [
    "# The runner must be registered as smoke-arm64-N: any other name may identify the host, so it is refused unprinted.",
    "case \"${RUNNER_NAME:-}\" in",
    "  smoke-arm64-[0-9]|smoke-arm64-[0-9][0-9]) ;;",
    "  *) echo \"::error::the runner must be registered under the opaque name smoke-arm64-N; refusing to run\"; exit 1;;",
    "esac",
    "echo \"HEADLESS_SCRATCH=$RUNNER_TEMP/headless-build\" >> \"$GITHUB_ENV\"",
    "",
  ].join("\n"),
});

const onKeys = (text) => {
  const on = topLevelBlock(text, "on");
  return on ? [...on.matchAll(/^ {2}([A-Za-z_]+):/gm)].map((m) => m[1]) : [];
};
const significant = (block) => (block ?? "").split("\n").filter((l) => l.trim() && !/^\s*#/.test(l)).join("\n");

const hasSecretExpression = (value) => {
  const start = value.indexOf("${{");
  return start !== -1 && /\bsecrets\b/i.test(value.slice(start));
};

// Step-ownership rules on the parsed document (reviewer 1507-2; same approach as mergeGatesProblems): the App token is minted by
// exactly one pinned step of the report job with exactly the two secrets, consumed only as that job's status step GH_TOKEN, and no
// other step, job or string reads a secret, the minted token or an environment.
export function macCompileAppProblems(doc) {
  const problems = [];
  const jobsObj = doc?.jobs && typeof doc.jobs === "object" && !Array.isArray(doc.jobs) ? doc.jobs : {};
  const stepsOf = (job) => (Array.isArray(job?.steps) ? job.steps : []);
  const isMint = (st) => typeof st?.uses === "string" && /^actions\/create-github-app-token@/i.test(st.uses);
  const TOKEN = "${{ steps.gates_app.outputs.token || github.token }}";
  const mints = [];
  let secretScan = doc;
  for (const [name, job] of Object.entries(jobsObj)) for (const st of stepsOf(job)) if (isMint(st)) mints.push([name, job, st]);
  if (mints.length !== 1 || mints[0][0] !== "report") problems.push("mac-compile.yml mints the gates App token only in the report job, the statuses: write job");
  else {
    const [, job, st] = mints[0];
    if (job.environment !== "merge-gates") problems.push("the mac-compile report job runs in the merge-gates environment");
    if (!GATES_APP_ACTION.test(st.uses)) problems.push("mac-compile.yml must pin actions/create-github-app-token to a full commit SHA");
    const w = st.with ?? {};
    if (st.id !== "gates_app" || Object.keys(w).length !== 2 || Object.entries(GATES_APP_SECRETS).some(([k, v]) => w[k] !== v)) problems.push("the mac-compile App-token step must be id gates_app with exactly the two gates App secrets");
    if (GATES_APP_ACTION.test(st.uses)) {
      const withInputs = Object.fromEntries(Object.entries(w).filter(([key, value]) => GATES_APP_SECRETS[key] !== value));
      const steps = job.steps.map((step) => step === st ? { ...step, with: withInputs } : step);
      secretScan = { ...doc, jobs: { ...jobsObj, report: { ...job, steps } } };
    }
  }
  for (const [name, job] of Object.entries(jobsObj)) if (name !== "report" && job && typeof job === "object" && Object.hasOwn(job, "environment")) problems.push("only the mac-compile report job may use an environment");
  for (const [name, job] of Object.entries(jobsObj)) {
    if (job && typeof job === "object" && Object.hasOwn(job, "secrets")) problems.push("mac-compile.yml may not use secrets");
    for (const st of stepsOf(job)) {
      const hits = strings(st).filter((v) => /gates_app\.outputs/.test(v));
      const ok = name === "report" && typeof st.run === "string" && st.env?.GH_TOKEN === TOKEN && hits.length === 1 && !/\$\{\{/.test(st.run);
      if (hits.length && !ok) problems.push("the minted gates App token may be read only as the report step's GH_TOKEN");
    }
  }
  if (strings(secretScan).some(hasSecretExpression)) problems.push("mac-compile.yml may not use secrets");
  return [...new Set(problems)];
}

export function macCompileProblems(text) {
  const problems = [];
  const keys = onKeys(text);
  if (keys.join(",") !== "schedule,workflow_dispatch") problems.push("mac-compile.yml may start only from the nightly schedule and workflow_dispatch");
  if (!/^  schedule:\n    - cron: "17 8 \* \* \*"\n  workflow_dispatch:$/m.test(topLevelBlock(text, "on") ?? "")) problems.push("mac-compile.yml must use its canonical nightly cron");
  if (significant(topLevelBlock(text, "permissions")) !== "permissions:\n  contents: read") problems.push("mac-compile.yml needs top-level permissions: contents: read");
  // The only secrets: the report job's pinned App-token action inputs (environment merge-gates, main only). With a parsed
  // document the rules follow step ownership (macCompileAppProblems); the line rules are the fallback without PyYAML.
  const parsed = parseWorkflowYaml(text);
  const useParsed = !parsed.error && !parsed.unavailable && parsed.doc;
  if (parsed.error) problems.push("mac-compile.yml requires a valid parsed YAML document");
  if (useParsed) problems.push(...macCompileAppProblems(parsed.doc));
  const checkouts = (text.match(/uses: actions\/checkout@/g) ?? []).length;
  if (checkouts !== (text.match(/^\s+persist-credentials: false$/gm) ?? []).length) problems.push("every mac-compile.yml checkout must set persist-credentials: false");
  const jobs = jobBlocks(text);
  const writes = text.split("\n").filter((l) => !/^\s*#/.test(l) && /:\s*write\b/.test(l));
  const writer = jobs.filter((j) => j.lines.some((l) => /:\s*write\b/.test(l)));
  const appUseLine = /^\s*(?:-\s+)?uses:\s*actions\/create-github-app-token@/;
  if (parsed.unavailable) {
    // Local fallback accepts only the canonical input block, under the pinned report step.
    const report = jobs.find((job) => job.name === "report");
    const steps = stepBlocks(report?.lines ?? []);
    const mint = steps.find((step) => step[0] === "      - id: gates_app" && step.some((l) =>
      /^ {8}uses: actions\/create-github-app-token@[0-9a-f]{40}(?:\s+#.*)?\s*$/.test(l)));
    const withLine = mint?.indexOf("        with:") ?? -1;
    const allowedInputs = Object.entries(GATES_APP_SECRETS).map(([key, value]) => `          ${key}: ${value}`);
    const inputs = [];
    if (withLine >= 0) for (const line of mint.slice(withLine + 1)) {
      if (!line.trim() || /^\s*#/.test(line)) continue;
      if (!/^ {9,}\S/.test(line)) break;
      inputs.push(line);
    }
    const canonicalInputs = inputs.length === allowedInputs.length && allowedInputs.every((input, i) => inputs[i] === input);
    const mintSource = mint ? "\n" + mint.join("\n") : "";
    let secretScan = text;
    const mintOffset = text.indexOf(mintSource);
    if (canonicalInputs && mintOffset >= 0 && mintOffset === text.lastIndexOf(mintSource)) {
      secretScan = text.replace(mintSource, () => "\n" + mint.map((line) => allowedInputs.includes(line) ? "" : line).join("\n"));
    } else {
      problems.push("mac-compile.yml cannot verify the pinned App-token inputs without PyYAML");
    }
    // Scan through line boundaries. Keep the whole suffix after the first expression opener:
    // a closing brace in a quoted expression or an indented comment in scalar content is ambiguous here.
    const live = decodedVariant(secretScan.replace(/^#.*$/gm, ""));
    if (/\$\{\{[\s\S]*secrets/i.test(live) || /(?:^|[\s{,])["']?secrets["']?\s*:/i.test(live))
      problems.push("mac-compile.yml may not use secrets");
    const appJobs = jobs.filter((j) => j.lines.some((l) => appUseLine.test(l)));
    if (appJobs.length !== 1 || appJobs[0].name !== "report" || writer.length !== 1 || writer[0] !== appJobs[0]) problems.push("mac-compile.yml mints the gates App token only in the report job, the statuses: write job");
    else {
      const r = appJobs[0].lines;
      if (!r.some((l) => l === "    environment: merge-gates")) problems.push("the mac-compile report job runs in the merge-gates environment");
      if (r.some((l) => appUseLine.test(l) && !/uses:\s*actions\/create-github-app-token@[0-9a-f]{40}(?:\s+#.*)?\s*$/.test(l))) problems.push("mac-compile.yml must pin actions/create-github-app-token to a full commit SHA");
    }
    if (jobs.some((j) => j.name !== "report" && j.lines.some((l) => /^    environment:/.test(l)))) problems.push("only the mac-compile report job may use an environment");
    if (text.split("\n").some((l) => !/^\s*#/.test(l) && /gates_app\.outputs/.test(l) && l.trim() !== "GH_TOKEN: ${{ steps.gates_app.outputs.token || github.token }}")) problems.push("the minted gates App token may be read only as the report step's GH_TOKEN");
  }
  if (writes.some((l) => l !== "      statuses: write") || writes.length > 1) problems.push("mac-compile.yml may ask only for statuses: write, in one job");
  else if (writer.length === 1 && writer[0].lines.some((l) => l.trim() === MAC_COMPILE_ROUTE || (/^\s*(?:-\s*)?(?:uses|working-directory):/.test(l) && !/^\s*(?:-\s+)?uses:\s*actions\/create-github-app-token@[0-9a-f]{40}(?:\s+#.*)?\s*$/.test(l))))
    problems.push("the statuses: write job may not check out or run repository code, nor run on the compile runners");
  const routed = jobs.filter((j) => j.lines.some((l) => l.trim() === MAC_COMPILE_ROUTE));
  if (routed.length !== 1 || text.split("\n").filter((l) => l.trim() === MAC_COMPILE_ROUTE).length !== 1) problems.push("mac-compile.yml has exactly one compile-runner job");
  else if (routed[0].lines.filter((l) => /^    if:/.test(l)).join("\n") !== "    " + MAC_COMPILE_IF) problems.push("the compile-runner job's condition must be exactly MAC_COMPILE_IF");
  const seed = jobs.find((j) => j.name === "seed");
  if (seed) {
    const at = seed.lines.indexOf("    strategy:");
    const end = seed.lines.findIndex((l, i) => i > at && /^ {4}\S/.test(l));
    const strategy = at < 0 ? "" : significant(seed.lines.slice(at, end < 0 ? undefined : end).join("\n"));
    if (seed.lines.filter((l) => /^    runs-on:/.test(l)).map((l) => l.trim()).join("\n") !== MAC_COMPILE_SEED_ROUTE || strategy !== MAC_COMPILE_SEED_STRATEGY)
      problems.push("the seed job runs exactly on its literal slot matrix, less the current slots");
    if (seed.lines.filter((l) => /^    if:/.test(l)).join("\n") !== "    " + MAC_COMPILE_SEED_IF) problems.push("the seed job's condition must be exactly MAC_COMPILE_SEED_IF");
  }
  const otherMac = jobs.filter((j) => j.name !== "seed" && j.lines.some((l) => /^    runs-on:.*macos/i.test(l) && l.trim() !== MAC_COMPILE_ROUTE));
  if (otherMac.length) problems.push("mac-compile.yml runs on the compile Macs only; pull requests compile in mac-compile-pr.yml");
  return problems;
}

const jobLine = (job, pattern) => job.lines.filter((l) => pattern.test(l)).map((l) => l.trim()).join("\n");
const writesOf = (job) => job.lines.filter((l) => !/^\s*#/.test(l) && /:\s*write\b/.test(l)).map((l) => l.trim());

export function macPrProblems(text, path) {
  const problems = [];
  const file = path.split("/").pop();
  const live = text.split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");
  const jobs = jobBlocks(text), job = (name) => jobs.find((j) => j.name === name) ?? { lines: [] };
  if (significant(topLevelBlock(text, "permissions")) !== "permissions:\n  contents: read") problems.push(`${file} needs top-level permissions: contents: read`);
  if (/\bsecrets\b|^\s*environment:/m.test(live)) problems.push(`${file} may not use secrets or an environment`);
  if ((live.match(/uses: actions\/checkout@/g) ?? []).length !== (live.match(/^\s+persist-credentials: false$/gm) ?? []).length) problems.push(`every ${file} checkout must set persist-credentials: false`);
  const writer = path === MAC_PR_PATH ? "mac" : "verdict";
  if (jobs.some((j) => writesOf(j).length && (j.name !== writer || writesOf(j).join() !== "statuses: write")) || /permissions:\s*write-all/.test(live)) problems.push(`${file} may ask only for statuses: write, in the ${writer} job`);
  if (path === MAC_PR_PATH) {
    if (onKeys(text).join(",") !== "pull_request,workflow_dispatch") problems.push("mac-compile-pr.yml may start only from pull_request and workflow_dispatch");
    if (jobs.map((j) => j.name).join(",") !== "plan,mac,pictures,captures,result") problems.push("mac-compile-pr.yml has exactly the jobs plan, mac, pictures, captures and result");
    if (jobLine(job("plan"), /^    if:/) !== MAC_PR_PLAN_IF) problems.push("the plan job's condition must be exactly MAC_PR_PLAN_IF: this repository's branches only, a draft only with the label pictures");
    if (jobLine(job("mac"), /^    if:/) !== MAC_PR_MAC_IF || jobLine(job("mac"), /^    needs:/) !== "needs: plan" || jobLine(job("mac"), /^    uses:/) !== MAC_PR_CALL) problems.push("the mac job calls mac-compile-pr-job.yml only when the plan asks for it");
    if (jobLine(job("mac"), /^    concurrency:/) !== "concurrency:") problems.push("the mac call takes the build lane before the verdict starts");
    const pictures = job("pictures");
    if (jobLine(pictures, /^    needs:/) !== "needs: plan" || jobLine(pictures, /^    runs-on:/) !== "runs-on: macos-15" ||
        jobLine(pictures, /^    if:/) !== MAC_PR_PICTURES_IF ||
        jobLine(pictures, /^    continue-on-error:/) !== "continue-on-error: true")
      problems.push("pictures runs only for captures and reports its result independently");
    const report = job("captures");
    if (jobLine(report, /^    continue-on-error:/) !== "continue-on-error: true" || jobLine(report, /^    permissions:/) !== "permissions: {}" || report.lines.some((l) => /^\s*(?:-\s*)?(?:uses|working-directory):/.test(l))) problems.push("the captures job is a report: continue-on-error, no permissions, no repository code");
    for (const name of ["plan", "captures", "result"]) if (jobLine(job(name), /^    runs-on:/) !== "runs-on: ubuntu-latest") problems.push(`the ${name} job runs on ubuntu-latest`);
  } else {
    if (onKeys(text).join(",") !== "workflow_call") problems.push("mac-compile-pr-job.yml may start only from workflow_call");
    if (jobs.map((j) => j.name).join(",") !== "build,verdict") problems.push("mac-compile-pr-job.yml has exactly the jobs build and verdict");
    if (jobLine(job("build"), /^    runs-on:/) !== "runs-on: macos-15") problems.push("the build job runs on a hosted macos-15 runner");
    if (jobs.some(j => jobLine(j, /^    (needs|concurrency):/))) problems.push("build and verdict start together inside the caller's lane");
    if (jobLine(job("verdict"), /^    runs-on:/) !== "runs-on: ubuntu-24.04" || job("verdict").lines.some((l) => /^\s*(?:-\s*)?(?:uses|working-directory):/.test(l))) problems.push("the verdict job, which holds statuses: write, may not check out or run repository code");
  }
  return problems;
}

export function runnerSmokeProblems(text) {
  const problems = [];
  if (onKeys(text).join(",") !== "workflow_dispatch") problems.push("runner-smoke.yml may start only from workflow_dispatch");
  if (significant(topLevelBlock(text, "permissions")) !== "permissions:\n  contents: read") problems.push("runner-smoke.yml needs top-level permissions: contents: read");
  // Effective (non-comment) lines only: no secrets context in any spelling (dot, index or bare), no write permission in
  // any form (block, flow or write-all), and no job-level or step-level permissions block at all.
  const effective = text.split("\n").filter((l) => !/^\s*#/.test(l));
  if (effective.some((l) => /\bsecrets\b/i.test(l) || /:\s*write(?:-all)?\b/.test(l) || /\bwrite-all\b/.test(l))) problems.push("runner-smoke.yml may not use secrets or write permissions");
  if (effective.filter((l) => /^\s*["']?permissions["']?\s*:/.test(l)).length !== 1) problems.push("runner-smoke.yml may have only the top-level permissions block, none in a job");
  // Public logs and the job summary must not carry the runner's host name or the file owner: the runner name is only
  // compared inside the refusal guard, never printed, and no long directory listing (owner and group columns) is run.
  if (effective.some((l) => /\brunner\.name\b/.test(l) || /\bls\s+-\w*l/.test(l))) problems.push("runner-smoke.yml may not print the runner name or a long directory listing");
  const checkouts = (text.match(/uses: actions\/checkout@/g) ?? []).length;
  if (checkouts !== (text.match(/^\s+persist-credentials: false$/gm) ?? []).length) problems.push("every runner-smoke.yml checkout must set persist-credentials: false");
  // The whole on: block must equal the reviewed shape, with only the smoke choices free (`- smoke-arm64-N`, optionally
  // followed by a comment). Any other line, including a multi-line or quoted list item, is a problem.
  // Plain ASCII only (a non-breaking space would silently become part of a YAML scalar, e.g. the runner label).
  if (/[^\x20-\x7e\n]/.test(text)) problems.push("runner-smoke.yml must be plain ASCII without tabs");
  const onLines = significant(topLevelBlock(text, "on")).split("\n").map((l) => (/^ {10}- smoke-arm64-\d+(?: #[ -~]*)?$/.test(l) ? "<choice>" : l));
  const choices = onLines.filter((l) => l === "<choice>").length;
  const expectedOn = RUNNER_SMOKE_ON.replace("<choice>", Array(choices).fill("<choice>").join("\n"));
  if (!choices || onLines.join("\n") !== expectedOn) problems.push("runner-smoke.yml's on: block must be the reviewed shape with only smoke-arm64-N label choices");
  // The only checkout ref is the tag-or-own-commit expression, as an effective (non-comment) line of the checkout's with: block.
  const refLines = text.split("\n").filter((l) => !/^\s*#/.test(l) && /^ {8}ref:/.test(l));
  if (refLines.length !== 1 || refLines[0] !== RUNNER_SMOKE_CHECKOUT_REF) problems.push("runner-smoke.yml must check out a tag or its own commit, never a free-form branch (expressions compare case-insensitively)");
  else {
    const lines = text.split("\n");
    const at = lines.indexOf(refLines[0]);
    const before = lines.slice(0, at).filter((l) => !/^\s*#/.test(l));
    const after = lines.slice(at + 1).find((l) => !/^\s*#/.test(l));
    if (after === undefined || !/^ {0,8}\S/.test(after)) problems.push("the checkout ref must be a single-line value");
    if (before.slice(-3).join("\n") !== "    - uses: actions/checkout@v4\n      with:\n        persist-credentials: false") problems.push("the checkout ref must belong to the actions/checkout step");
  }
  const parsed = parseWorkflowYaml(text);
  if (parsed.error) problems.push(`runner-smoke.yml must parse as YAML: ${parsed.error}`);
  else if (!parsed.unavailable) for (const p of runnerSmokeYamlProblems(parsed.doc)) if (!problems.includes(p)) problems.push(p);
  // The runner name appears only after the opaque-name guard has opened the job, so the report may name the runner.
  const smokeSteps = (parsed.doc?.jobs && Object.values(parsed.doc.jobs)[0]?.steps) || [];
  if (!parsed.unavailable && JSON.stringify(smokeSteps[0] ?? null) !== JSON.stringify(RUNNER_SMOKE_NAME_STEP)) problems.push("runner-smoke.yml must open with the exact opaque-runner-name guard step (smoke-arm64-N only)");
  problems.push(...runnerSmokeNameLeakProblems(text));
  const jobs = jobBlocks(text);
  const routed = jobs.filter((j) => j.lines.some((l) => l.trim() === RUNNER_SMOKE_ROUTE));
  if (jobs.length !== 1 || routed.length !== 1) problems.push("runner-smoke.yml has exactly one job, on the smoke route");
  else {
    if (routed[0].lines.filter((l) => /^    if:/.test(l)).join("\n") !== "    " + RUNNER_SMOKE_IF) problems.push("the smoke job's condition must be exactly RUNNER_SMOKE_IF");
    if (!routed[0].lines.some((l) => l === "    timeout-minutes: 40")) problems.push("the smoke job needs timeout-minutes: 40");
  }
  return problems;
}

// macrevc-1107-3: a rejected runner name never reaches a log or summary. After the guard fails no later step may run, so
// the only step allowed to run on failure is the timing report, and only when the guard step succeeded; the runner name
// is read nowhere but in the guard and that report. Text based, so it does not depend on a YAML parser.
export const RUNNER_SMOKE_REPORT_IF = "      if: ${{ always() && steps.guard.outcome == 'success' }}";
export function runnerSmokeNameLeakProblems(text) {
  const problems = [];
  const lines = text.split("\n");
  const starts = lines.map((l, i) => (/^ {4}- /.test(l) ? i : -1)).filter((i) => i >= 0);
  const steps = starts.map((s, k) => lines.slice(s, starts[k + 1] ?? lines.length).filter((l) => !/^\s*#/.test(l)));
  steps.forEach((step, i) => {
    const body = step.join("\n");
    const isReport = step[0] === "    - name: Timings, runner name and smoke label";
    if (i > 0 && /\b(?:always|failure|cancelled)\s*\(|\bsteps\.guard\b/.test(body)) {
      const conds = step.filter((l) => /^ {6}if:/.test(l));
      if (!(isReport && conds.length === 1 && conds[0] === RUNNER_SMOKE_REPORT_IF)) problems.push("runner-smoke.yml: only the timing report may run after the opaque-name guard failed, and only on steps.guard.outcome == 'success'");
    }
    if (i > 0 && !isReport && /RUNNER_NAME|runner\.name/.test(body)) problems.push("runner-smoke.yml: the runner name may be read only by the guard and the timing report");
  });
  if (!steps[0]?.includes("      id: guard")) problems.push("runner-smoke.yml: the opaque-name guard must be the first step and carry id: guard");
  const report = steps.find((s) => s[0] === "    - name: Timings, runner name and smoke label");
  if (!report || !report.includes(RUNNER_SMOKE_REPORT_IF)) problems.push("runner-smoke.yml: the timing report must run only when the opaque-name guard succeeded (if: always() && steps.guard.outcome == 'success')");
  return problems;
}

// Structural YAML view (macrevc-1107-1/-2): text matching cannot see quoted keys, flow maps or matrix indirection, so the
// runner and permission rules below read the parsed document. PyYAML is optional (see parseWorkflowYaml). A
// duplicate key is an error (the last one would silently win), and anything that fails to parse is a policy problem.
const YAML_TO_JSON = [
  "import sys, json",
  "try: import yaml",
  "except ImportError: sys.exit(3)",
  "class L(yaml.SafeLoader): pass",
  "def mapping(loader, node):",
  "    seen = set()",
  "    for k, _ in node.value:",
  "        key = loader.construct_object(k)",
  "        if key in seen: raise yaml.YAMLError('duplicate key %r' % (key,))",
  "        seen.add(key)",
  "    return loader.construct_mapping(node)",
  "L.add_constructor(yaml.resolver.BaseResolver.DEFAULT_MAPPING_TAG, mapping)",
  "doc = yaml.load(sys.stdin.read(), Loader=L)",
  "def norm(v):",
  "    if isinstance(v, dict): return {('on' if k is True else str(k)): norm(x) for k, x in v.items()}",
  "    if isinstance(v, list): return [norm(x) for x in v]",
  "    return v if isinstance(v, (str, int, float, bool)) or v is None else str(v)",
  "print(json.dumps(norm(doc)))",
].join("\n");

export function parseWorkflowYaml(text) {
  const r = spawnSync("python3", ["-I", "-c", YAML_TO_JSON], { input: text, encoding: "utf8" });
  // PyYAML is not installed on every runner (hosted images lack it). Without it the structural view is unavailable; the
  // text rules still apply, and repo-checks installs PyYAML and sets MODELPLAN_REQUIRE_YAML=1 so the structural rules run there.
  if (r.status === 3) return process.env.MODELPLAN_REQUIRE_YAML === "1" ? { error: "PyYAML is required here (MODELPLAN_REQUIRE_YAML=1) but not installed" } : { unavailable: true };
  if (r.status !== 0) return { error: (r.stderr || r.error?.message || "python3 yaml unavailable").trim().split("\n").pop() };
  try { return { doc: JSON.parse(r.stdout) }; } catch { return { error: "unreadable parser output" }; }
}

// Depth-first walk of every key/value pair of the parsed document.
function walkYaml(node, visit, path = []) {
  if (Array.isArray(node)) node.forEach((x, i) => walkYaml(x, visit, [...path, i]));
  else if (node && typeof node === "object") for (const [k, v] of Object.entries(node)) { visit(k, v, path); walkYaml(v, visit, [...path, k]); }
}

const strings = (v) => (typeof v === "string" ? [v] : Array.isArray(v) ? v.flatMap(strings) : v && typeof v === "object" ? Object.values(v).flatMap(strings) : []);
// A matrix value written as an expression is static when its only context is github.event_name and everything else is
// string literals and the plain operators: then every label it can yield is one of the literals (the u14 pattern that
// picks between two literal arrays by event). Returns those labels, or null when anything else appears.
function staticExpressionLabels(value) {
  const m = /^\$\{\{([^]*)\}\}$/.exec(value.trim());
  if (!m) return null;
  const literals = [];
  const skeleton = m[1].replace(/'((?:[^']|'')*)'/g, (_, lit) => { literals.push(lit.replace(/''/g, "'")); return "L"; });
  if (!/^(?:\s|L|!=|==|!|&&|\|\||\(|\)|,|fromJSON|contains|github\.event_name)*$/.test(skeleton)) return null;
  const out = [];
  for (const lit of literals) {
    try {
      const parsed = JSON.parse(lit);
      out.push(...(Array.isArray(parsed) ? parsed : [parsed]));
    } catch { out.push(lit); }
  }
  return out;
}
const SAFE_LABEL = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

// Every runner label that a job can resolve to must be statically known. A plain literal is checked by the line rules;
// an expression is accepted only as `${{ matrix.<key> }}` over a strategy.matrix whose values are all literals (no
// `${{`, no fromJSON): anything else (inputs, vars, fromJSON matrices, ternaries, needs/steps) fails closed.
export function runsOnProblems(doc, path) {
  const problems = [];
  const jobs = doc && typeof doc.jobs === "object" && doc.jobs ? doc.jobs : {};
  for (const [name, job] of Object.entries(jobs)) {
    if (!job || typeof job !== "object" || !("runs-on" in job)) continue;
    const labels = strings(job["runs-on"]);
    for (const label of labels) {
      if (/^modelplan-gates$/i.test(label.trim())) problems.push(`job ${name}: retired gates runner label`);
      if (!label.includes("${{")) continue;
      if (path === RUNNER_SMOKE_PATH && label === "${{ inputs.label }}") continue;   // the smoke route itself
      const m = /^\$\{\{\s*matrix\.([A-Za-z_][\w-]*)\s*\}\}$/.exec(label);
      const matrix = job.strategy && typeof job.strategy === "object" ? job.strategy.matrix : undefined;
      let values = null;
      if (m && matrix && typeof matrix === "object" && !Array.isArray(matrix)) {
        const key = m[1];
        const raw = matrix[key];
        const exprLabels = typeof raw === "string" && raw.includes("${{") ? staticExpressionLabels(raw) : undefined;
        const listed = exprLabels !== undefined ? (exprLabels ?? [{}]) : Array.isArray(raw) ? raw : raw === undefined ? [] : [raw];
        const included = Array.isArray(matrix.include) ? matrix.include.filter((e) => e && typeof e === "object" && key in e).map((e) => e[key]) : [];
        values = [...listed, ...included];
        const flat = values.flatMap(strings);
        if (flat.some((v) => /^modelplan-gates$/i.test(v.trim()))) problems.push(`job ${name}: retired gates runner label`);
        if (!values.length || flat.length !== values.length || flat.some((v) => !SAFE_LABEL.test(v)) || typeof matrix.include === "string" || typeof matrix.exclude === "string") values = null;
      }
      if (!values) problems.push(`job ${name}: runner label expression ${label} cannot be resolved statically (only a literal strategy.matrix key is allowed)`);
    }
  }
  return problems;
}

// The smoke workflow must keep a read-only token in every YAML spelling: exactly one permissions mapping (top level,
// equal to {contents: read}), none inside a job or step, and no write level or write-all anywhere in the document.
export function runnerSmokeYamlProblems(doc) {
  const problems = [];
  if (!doc || typeof doc !== "object") return ["runner-smoke.yml is not a YAML mapping"];
  if (JSON.stringify(doc.permissions) !== JSON.stringify({ contents: "read" })) problems.push("runner-smoke.yml needs top-level permissions: contents: read");
  walkYaml(doc, (k, v, path) => {
    if (k === "permissions" && path.length) problems.push("runner-smoke.yml may have only the top-level permissions block, none in a job or step");
  });
  walkYaml({ permissions: doc.permissions, jobs: doc.jobs }, (k, v) => {
    if (k === "permissions") for (const x of strings(v)) if (/write/i.test(x)) problems.push("runner-smoke.yml may not use write permissions");
  });
  if (JSON.stringify(doc).toLowerCase().includes("secrets")) problems.push("runner-smoke.yml may not use secrets");
  return problems;
}

// review-label.yml: the no-op trigger of pr-review-sol.yml for the review:gpt label (no permissions, no actions, no checkout).
export function reviewLabelProblems(text) {
  const problems = [];
  if (onKeys(text).join(",") !== "pull_request") problems.push("review-label.yml may start only from pull_request");
  if (!/^permissions: \{\}$/m.test(text)) problems.push("review-label.yml needs top-level permissions: {}");
  if (/^\s*(?:-\s*)?(?:uses|permissions):/m.test(text.replace(/^permissions: \{\}$/m, ""))) problems.push("review-label.yml may not use actions or ask for permissions");
  if (/\bsecrets\./.test(text)) problems.push("review-label.yml may not use secrets");
  return problems;
}

// D594: the macos-release environment holds the Developer ID certificate and the notary key; D531: the macos-update
// environment holds the Sparkle EdDSA key (feed job). Only the listed jobs of
// macos-release.yml may request them, that workflow starts only from workflow_dispatch, and the protected keys are read only
// in step-level env bindings of that job (never job-wide, never in `with`, never as a whole secrets object). The enforced
// boundary is the environment itself (owner as required reviewer, deployment ref main). macrevb-1550-2: these rules read
// the parsed YAML (scalar, block-object and inline-object `environment` forms alike); the text rules stay as a fallback.
export const MACOS_RELEASE_PATH = ".github/workflows/macos-release.yml";
// #4505 and #4460: GitHub writes are separate from storage keys. Pin the entire workflow,
// including the trigger, checkout, permission scope, step order and secret bindings.
export const MACOS_PUBLISH_PATH = ".github/workflows/macos-update-publish.yml";
const MACOS_PUBLISH_SHA256 = "7dabb75ac8b473a090f5a2b6e44728ffe65fffcd8899555b97abb4b4397aa38d";
export const RELEASE_ENVIRONMENTS = {
  // D665, #4337: OWNER_TEST_RELEASE_TOKEN writes the owner test package and the signed release candidate to drafts in the
  // private repository; only the two delivery steps of the sign job read it (ownerTestHandoffProblems, signedFileProblems).
  "macos-release": { jobs: ["sign"], secrets: ["MACOS_CERTIFICATE_P12_BASE64", "MACOS_CERTIFICATE_PASSWORD", "MACOS_TEAM_ID", "APPLE_NOTARY_KEY_P8_BASE64", "APPLE_NOTARY_KEY_ID", "APPLE_NOTARY_ISSUER_ID", "OWNER_TEST_RELEASE_TOKEN"] },
  // D531: the feed job signs the appcast entry with the Sparkle key only. #4337: one step of it takes the signed candidate
  // from the private draft with that repository's token.
  "macos-update": { jobs: ["feed"], secrets: ["SPARKLE_ED25519_PRIVATE_KEY", "OWNER_TEST_RELEASE_TOKEN"] },
};
// R1393-1: GitHub matches environment names case-insensitively, so every check here does too.
const RELEASE_ENV_WORD = () => new RegExp(`(?<![\\w.-])(?:macos-delivery|macos-publish|${Object.keys(RELEASE_ENVIRONMENTS).join("|")})(?![\\w-]|\\.ya?ml)`, "i");
// #1393 pre-review P1-3: a reusable workflow outside this gate can request a release environment itself, so other
// workflows may neither hand a called workflow inherited secrets nor name a release secret (secrets match case-insensitively).
const RELEASE_SECRET_WORD = () => new RegExp(`\\b(?:${Object.values(RELEASE_ENVIRONMENTS).flatMap((r) => r.secrets).join("|")}|R2_UPDATES_ACCESS_KEY_ID|R2_UPDATES_SECRET_ACCESS_KEY|R2_UPDATES_ACCOUNT_ID)\\b`, "i");
const INHERIT_SECRETS = /(?:^|[\s{,"'])secrets["']?\s*:\s*["']?inherit\b/im;
const SECRET_REF = /\bsecrets\b/;
const SECRET_NAMES = /\bsecrets\s*(?:\.\s*([A-Za-z0-9_]+)|\[\s*'([^']+)'\s*\])/g;
const environmentName = (env) => (typeof env === "string" ? env : env && typeof env === "object" && typeof env.name === "string" ? env.name : env == null ? null : String(JSON.stringify(env)));
function secretUses(node, path = [], out = []) {
  if (typeof node === "string") { if (SECRET_REF.test(node)) out.push({ path, value: node }); }
  else if (Array.isArray(node)) node.forEach((x, i) => secretUses(x, [...path, i], out));
  else if (node && typeof node === "object") for (const [k, v] of Object.entries(node)) { if (SECRET_REF.test(k)) out.push({ path: [...path, k], value: k }); secretUses(v, [...path, k], out); }
  return out;
}
export function macosReleaseProblems(text, path = "") {
  if (path === MACOS_PUBLISH_PATH) {
    return createHash("sha256").update(text).digest("hex") === MACOS_PUBLISH_SHA256
      ? [] : ["macos-update-publish.yml changed the pinned publication workflow (#4505)"];
  }
  const problems = [];
  // P2-6: NFKC folds compatibility spellings (U+017F long s and the like) before the case-insensitive match.
  const live = [text, decodedVariant(text)].flatMap((t) => [t, t.normalize("NFKC")]).flatMap((t) => t.split("\n")).filter((l) => !/^\s*#/.test(l)).join("\n");
  const mentioned = RELEASE_ENV_WORD().test(live);
  if (path !== MACOS_RELEASE_PATH) {
    // Any other workflow that so much as names a release environment is refused, whatever YAML form it uses.
    if (mentioned) problems.push("only macos-release.yml may use the release environments");
    if (INHERIT_SECRETS.test(live)) problems.push("secrets: inherit is refused (a called workflow could request a release environment)");
    if (RELEASE_SECRET_WORD().test(live)) problems.push("only macos-release.yml may name a release secret");
    return problems;
  }
  if (onKeys(text).join(",") !== "workflow_dispatch") problems.push("macos-release.yml may start only from workflow_dispatch");
  if (topLevelBlock(text, "concurrency")?.trimEnd() !== "concurrency:\n  group: ${{ inputs.daily_proof != '' && 'macos-release-daily' || 'macos-release' }}\n  queue: max\n  cancel-in-progress: false")
    problems.push("macos-release.yml must retain pending manual releases with queue: max");
  if (/self-hosted/.test(text)) problems.push("macos-release.yml runs on GitHub-hosted runners only");
  const parsed = parseWorkflowYaml(text);
  if (parsed.error) { problems.push(`macos-release.yml must parse as YAML: ${parsed.error}`); return problems; }
  if (parsed.doc) {
    const doc = parsed.doc, jobs = doc.jobs && typeof doc.jobs === "object" ? doc.jobs : {};
    for (const [key, value] of Object.entries(doc)) if (key !== "jobs" && secretUses(value).length) problems.push(`macos-release.yml reads secrets outside a job (${key})`);
    const holders = {};
    for (const [id, job] of Object.entries(jobs)) {
      const env = environmentName(job?.environment);
      const key = env === null ? null : env.normalize("NFKC").toLowerCase();
      const rule = key !== null && Object.hasOwn(RELEASE_ENVIRONMENTS, key) ? RELEASE_ENVIRONMENTS[key] : null;
      if (env !== null) {
        if (!rule?.jobs.includes(id)) problems.push(`macos-release.yml: job ${id} may not use environment ${env}`);
        else (holders[key] ??= []).push(id);
      }
      const allowed = rule?.jobs.includes(id) ? new Set(rule.secrets) : new Set();
      for (const use of secretUses(job)) {
        const stepEnv = use.path.length === 4 && use.path[0] === "steps" && typeof use.path[1] === "number" && use.path[2] === "env";
        const names = [...use.value.matchAll(SECRET_NAMES)].map((m) => m[1] ?? m[2]);
        const whole = use.value.replace(SECRET_NAMES, "").match(SECRET_REF);
        if (!stepEnv || whole || !names.length) problems.push(`macos-release.yml: job ${id} reads secrets outside a step env binding`);
        for (const n of names) if (!allowed.has(n)) problems.push(`macos-release.yml: job ${id} may not read secret ${n}`);
      }
    }
    for (const [env, rule] of Object.entries(RELEASE_ENVIRONMENTS))
      if (JSON.stringify(holders[env] ?? []) !== JSON.stringify(rule.jobs)) problems.push(`macos-release.yml: environment ${env} must be used by exactly ${rule.jobs.join(", ")}`);
    problems.push(...ownerTestHandoffProblems(doc, jobs), ...releaseCommitProblems(jobs), ...signedFileProblems(jobs));
    return [...new Set(problems)];
  }
  // Text fallback (no PyYAML): the release environment on exactly its job's own line, and secrets only inside it.
  const jobs = jobBlocks(text);
  for (const [env, rule] of Object.entries(RELEASE_ENVIRONMENTS)) {
    const envJobs = jobs.filter((j) => j.lines.some((l) => new RegExp(`^ {4}environment: ${env}$`, "i").test(l)));
    if (envJobs.length !== rule.jobs.length) problems.push(`macos-release.yml: environment ${env} must be used by exactly ${rule.jobs.join(", ")}`);
  }
  const envJobs = jobs.filter((j) => j.lines.some((l) => /^ {4}environment: /.test(l)));
  const holders = jobs.filter((j) => j.lines.some((l) => !/^\s*#/.test(l) && SECRET_REF.test(l)));
  if (holders.some((j) => !envJobs.includes(j))) problems.push("macos-release.yml reads secrets only in its release environment jobs");
  return problems;
}

// #3059: the release commit may lie behind the dispatched head. Only the candidate job, which holds no environment and no
// secret, runs the head's code (its one checkout, at github.sha) and reads the dispatched SHA; it hands on the one commit it
// accepted and the train run and attempt that proved it. Every other job checks out exactly that commit, once, and names no
// other. An absent ref would check out the head. A job with an environment may have waited for its approval, so the step
// right before its first secret compares the accepted train with the newest one, and no secret step runs after a failure.
// Signing also checks the accepted walkthrough attempt for owner tests. Pin both scripts to the letter.
export const RELEASE_COMMIT = "${{ needs.candidate.outputs.sha }}";
export const RELEASE_TRAIN = "${{ needs.candidate.outputs.train }}";
export const RELEASE_RECHECK_RUN = String.raw`set -euo pipefail
newest=$(gh api "repos/$GITHUB_REPOSITORY/actions/workflows/train.yml/runs?branch=main&head_sha=$SOURCE_COMMIT&per_page=100" --jq '
  [.workflow_runs[] | select(.head_sha == env.SOURCE_COMMIT and .head_branch == "main"
    and (.path | split("@")[0]) == ".github/workflows/train.yml" and (.event == "push" or .event == "workflow_dispatch")
    and ((.display_title // "" | startswith("main train ") | not) or .display_title == "main train " + .head_sha))]
  | max_by(.id) // empty | "\(.id)/\(.run_attempt) \(.status)"')
[ "$newest" = "$ACCEPTED_TRAIN completed" ] || { echo "::error::the train proof of $SOURCE_COMMIT changed after it was accepted: run/attempt $ACCEPTED_TRAIN was accepted, the newest is now ${"${newest:-none}"}; nothing was signed; dispatch the release again with the newest proven commit"; exit 1; }
`;
const SIGN_RECHECK_RUN = RELEASE_RECHECK_RUN + String.raw`if [ "$OWNER_TEST" = true ] || [ -n "$DAILY_PROOF" ]; then
  [[ "$ACCEPTED_WALKTHROUGH" =~ ^[1-9][0-9]*/[1-9][0-9]*$ ]] || { echo "::error::missing or invalid accepted walkthrough proof"; exit 1; }
  current=$(gh api "repos/$GITHUB_REPOSITORY/actions/runs/${"${ACCEPTED_WALKTHROUGH%/*}"}" --jq '"\(.id)/\(.run_attempt) \(.status) \(.conclusion)"')
  [ "$current" = "$ACCEPTED_WALKTHROUGH completed success" ] || { echo "::error::walkthrough proof changed after approval was requested; nothing was signed"; exit 1; }
  if [ -n "$DAILY_PROOF" ]; then
    [[ "$DAILY_PROOF" = "${"${ACCEPTED_TRAIN/\\//-}"}.${"${ACCEPTED_WALKTHROUGH/\\//-}"}" ]] || exit 1
  fi
fi
`;
const checkoutSteps = (job) => stepList(job).filter((s) => typeof s.uses === "string" && /^actions\/checkout@/i.test(s.uses));
function releaseCommitProblems(jobs) {
  const problems = [];
  const { candidate } = jobs;
  const say = (id, why) => problems.push(`macos-release.yml: job ${id} ${why} (#3059)`);
  if (!candidate || candidate.environment != null || secretUses(candidate).length) say("candidate", "must exist without an environment or a secret");
  const accept = stepList(candidate).at(-1);
  const outputs = { sha: "${{ steps.accept.outputs.sha }}", train: "${{ steps.proof.outputs.train }}", walkthrough: "${{ steps.proof.outputs.walkthrough }}" };
  if (JSON.stringify(candidate?.outputs) !== JSON.stringify(outputs) || accept?.id !== "accept") say("candidate", "must output only the commit its last step accepted and the train that proved it, plus the accepted owner-test walkthrough");
  if (!stepList(candidate).some((s) => s.id === "proof" && /scripts\/train\/train\.mjs verify --sha "\$EXPECTED_SHA"/.test(s.run ?? ""))) say("candidate", "must take the accepted train from the step that verifies it");
  const own = checkoutSteps(candidate);
  if (own.length !== 1 || own[0].with?.ref !== "${{ github.sha }}" || own[0].with?.repository != null) say("candidate", "must check out github.sha, once");
  if (candidate && [candidate, ...stepList(candidate)].some((x) => x["continue-on-error"] != null) || stepList(candidate).some((s) => s.if != null)) say("candidate", "must run every check and fail on each");
  for (const [id, job] of Object.entries(jobs)) {
    if (id === "candidate") continue;
    if (![job?.needs].flat().includes("candidate")) say(id, "must need the candidate job");
    if (typeof job?.uses === "string") say(id, "may not call another workflow");
    const checkouts = checkoutSteps(job);
    if (checkouts.length !== 1 || checkouts[0].with?.ref !== RELEASE_COMMIT || checkouts[0].with?.repository != null) say(id, "must check out exactly the accepted commit, once");
    if (job?.environment != null) {
      const steps = stepList(job), secret = (s) => secretUses(s).length > 0;
      const again = steps[steps.findIndex(secret) - 1];
      const recheck = id === "sign" ? SIGN_RECHECK_RUN : RELEASE_RECHECK_RUN;
      if (again?.env?.ACCEPTED_TRAIN !== RELEASE_TRAIN || again.env.SOURCE_COMMIT !== RELEASE_COMMIT || again.if != null || again["continue-on-error"] != null || again.run !== recheck)
        say(id, "must check the train proof again right before its first secret");
      if (id === "sign" && (again?.env?.DAILY_PROOF !== "${{ inputs.daily_proof }}" || again?.env?.OWNER_TEST !== "${{ inputs.owner_test }}" || again?.env?.ACCEPTED_WALKTHROUGH !== "${{ needs.candidate.outputs.walkthrough }}"))
        say(id, "must recheck the accepted walkthrough for owner tests before its first secret");
      if (steps.some((s) => secret(s) && /\b(?:always|failure|cancelled)\s*\(/i.test(String(s.if ?? "")))) say(id, "may read no secret after a failed step");
    }
    if (/\bgithub\s*(?:\.\s*(?:workflow_)?sha\b|\[)|\bGITHUB_(?:WORKFLOW_)?SHA\b|\bexpected_sha\b/i.test(JSON.stringify(job))) say(id, "may name no commit but the accepted one");
  }
  return problems;
}

// D665 (R1393-6b, SOL-1393-12, sealed-owner-test), on the parsed macos-release.yml (repo-checks requires PyYAML; the
// Python WorkflowShape tests check the same shape as text):
// (1) dependency installs and app builds (npm ci and the lockfile's code, SwiftPM, pip, go) run only in a job with no
//     environment, no secret and no write permission;
// (2) every Actions artifact (readable by any signed-in reader of this public repository) is release-only (owner_test
//     off), except the owner test PARTS: exactly `modelplan-macos-owner-test-parts`, uploaded only when owner_test is on, by
//     a job with no environment and no secret, after an owner_test step of that job ran owner_test_parts.py check-parts
//     (a closed app plus its page, never a runnable owner test app);
// (3) the runnable owner test app is never packaged in this workflow (package-neutral.sh --owner-test); it is assembled
//     (owner_test_parts.py assemble) only in the macos-release environment job, which runs no dependency code;
// (4) OWNER_TEST_RELEASE_TOKEN is read only in the step env of one owner_test step of that job that creates a --draft
//     release in "$OWNER_TEST_RELEASE_REPO", and that step reads no other secret; #4337 adds the pinned release candidate
//     steps (PINNED_STEPS);
// (5) the feed job never runs for owner_test and downloads no artifact (#4337), so an owner test receipt cannot reach it.
const DEPENDENCY_RUN = /\b(?:npm|pnpm|yarn|bun)\s+(?:ci|install|i|add|exec|run|x|dlx)\b|\bnpx\b|\bpnpx\b|\bcorepack\b|package-neutral\.sh|\bswift\s+(?:build|test|run|package)\b|\bxcodebuild\s+(?!-version\b)\S|\bpip3?\s+install\b|-m\s+pip\b|\bgo\s+(?:run|build|get|install|generate|mod)\b|\bbrew\s+install\b|\bgem\s+install\b/;
const DEPENDENCY_USES = /^(?:actions\/(?:setup-node|setup-go|cache)|pnpm\/action-setup|oven-sh\/setup-bun)@/;
// A conjunction (no ||) that requires owner_test off.
const OWNER_TEST_OFF = /^\$\{\{\s*(?:[^|]*&&\s*)?!\s*inputs\.owner_test(?![\w-])\s*(?:&&[^|]*)?\}\}$/;
// Exactly owner_test on.
const OWNER_TEST_ON = /^\$\{\{\s*inputs\.owner_test\s*\}\}$/;
const OWNER_TEST_PARTS = "modelplan-macos-owner-test-parts";
const OWNER_TEST_TOKEN = "OWNER_TEST_RELEASE_TOKEN";
const ownerTestOff = (cond) => typeof cond === "string" && !cond.includes("||") && OWNER_TEST_OFF.test(cond.trim());
const ownerTestOn = (cond) => typeof cond === "string" && OWNER_TEST_ON.test(cond.trim());
const stepList = (job) => (Array.isArray(job?.steps) ? job.steps.filter((s) => s && typeof s === "object") : []);
function ownerTestHandoffProblems(doc, jobs) {
  const problems = [];
  const writes = (p) => (p === "write-all" ? true : p && typeof p === "object" ? Object.values(p).some((v) => v === "write") : false);
  const tokenWord = new RegExp(`\\b${OWNER_TEST_TOKEN}\\b`, "i");
  for (const [id, job] of Object.entries(jobs)) {
    const steps = stepList(job);
    const env = environmentName(job?.environment);
    const releaseEnv = env !== null && env.normalize("NFKC").toLowerCase() === "macos-release";
    const installs = steps.filter((s) => (typeof s.uses === "string" && DEPENDENCY_USES.test(s.uses)) || (typeof s.run === "string" && DEPENDENCY_RUN.test(s.run)));
    if (installs.length && (job?.environment != null || secretUses(job).length || writes(job?.permissions) || (job?.permissions === undefined && writes(doc.permissions))))
      problems.push(`macos-release.yml: job ${id} installs or builds dependencies, so it may hold no environment, secret or write permission (D665)`);
    steps.forEach((s, i) => {
      const run = typeof s.run === "string" ? s.run : "";
      if (/package-neutral\.sh/.test(run) && /--owner-test(?![\w-])/.test(run))
        problems.push(`macos-release.yml: job ${id} packages the runnable owner test app; package only its parts (--owner-test-parts, D665)`);
      if (/owner_test_parts\.py\s+assemble\b/.test(run) && !(releaseEnv && ownerTestOn(s.if)))
        problems.push(`macos-release.yml: job ${id} assembles the owner test app outside the macos-release job's owner_test steps (D665)`);
      if (typeof s.uses !== "string" || !/^actions\/upload-artifact@/.test(s.uses)) return;
      if (ownerTestOff(s.if) || ownerTestOff(job?.if)) return;
      const checked = steps.slice(0, i).some((p) => ownerTestOn(p.if) && p["continue-on-error"] == null && typeof p.run === "string" && /owner_test_parts\.py\s+check-parts\b/.test(p.run));
      const parts = s.with?.name === OWNER_TEST_PARTS && ownerTestOn(s.if) && job?.environment == null && !secretUses(job).length && checked;
      if (!parts) problems.push(`macos-release.yml: job ${id} uploads an artifact during an owner test run other than the checked owner test parts (D665)`);
    });
    // (4) The private repository's token: one owner_test delivery step's env, nothing else in the job.
    for (const use of secretUses(job)) {
      if (!tokenWord.test(use.value)) continue;
      const step = use.path[0] === "steps" && typeof use.path[1] === "number" ? job.steps[use.path[1]] : null;
      if (use.path[2] === "env" && isPinnedStep(id, step)) continue;
      const others = step ? secretUses(step).filter((u) => !tokenWord.test(u.value) || u.value.replace(new RegExp(tokenWord.source, "gi"), "").match(/\bsecrets\s*\.\s*\w/)) : [];
      const run = typeof step?.run === "string" ? step.run : "";
      const ok = releaseEnv && step && use.path.length === 4 && use.path[2] === "env" && ownerTestOn(step.if) && !others.length
        && /\bgh\s+release\s+create\b/.test(run) && /\s--draft\b/.test(run) && /-R\s+"\$OWNER_TEST_RELEASE_REPO"/.test(run) && !/--draft=false/.test(run);
      if (!ok) problems.push(`macos-release.yml: job ${id} may read ${OWNER_TEST_TOKEN} only in the env of the owner_test step that creates the private draft release (D665), or of a pinned candidate step (#4337)`);
    }
  }
  for (const [id, job] of Object.entries(jobs)) {
    const env = environmentName(job?.environment);
    if (env === null || env.normalize("NFKC").toLowerCase() !== "macos-update") continue;
    if (!ownerTestOff(job?.if)) problems.push(`macos-release.yml: the feed job ${id} must not run for owner_test (D665)`);
    if (!job?.if?.includes("&& inputs.daily_proof == '' }}")) problems.push("macos-release.yml: daily candidates must stop at the private draft");
    if (stepList(job).some((s) => /download-artifact/i.test(String(s.uses ?? "")))) problems.push(`macos-release.yml: the feed job ${id} may download no artifact; the signed file comes from the private draft (D665, #4337)`);
  }
  return problems;
}

// #4337: a signed file never becomes an artifact of this public repository, which every signed-in user can download.
// (1) The workflow uploads exactly the artifacts below: two made in the build job, before any signature, and the feeds with
//     their digests. No action other than those named runs, so none can store a file elsewhere.
// (2) In the jobs that hold a signed file, only the pinned steps send anything out or bring the candidate in: the two private
//     drafts of the sign job, and in the feed job the proven file and the draft of this repository. Each is pinned whole
//     (guard, env and script), so its private-repository check and its digest comparison cannot be edited out unnoticed.
// (3) The feed job refuses an unfinished milestone (pinned too) before its first secret, and takes the digests from the sign
//     job's own outputs.
// A reviewed change of a pinned step puts the new hash here; the error prints it.
const RELEASE_UPLOADS = {
  "modelplan-macos-owner-test-parts": ["build", "${{ runner.temp }}/unsigned/ModelPlan-owner-test-parts.zip"],
  "modelplan-macos-release-unsigned": ["build", "${{ runner.temp }}/unsigned/ModelPlan-arm64-unsigned.zip"],
};
const RELEASE_ACTIONS = /^actions\/(?:checkout|setup-(?:python|node|go)|(?:up|down)load-artifact)@/;
export const PINNED_STEPS = {
  "deliver-candidate": ["sign", "7b5afb6971ff2212"],
  "deliver-owner-test": ["sign", "032147b1ecac01ed"],
  milestone: ["feed", "e5919537c23a5270"],
  proven: ["feed", "6db66354c6477323"],
  draft: ["feed", "49aeac1e8f209f7a"],
};
const SIGN_OUTPUTS = Object.fromEntries(["tag", "archive_sha256", "receipt_sha256"].map((k) => [k, "${{ steps.deliver-candidate.outputs." + k + " }}"]));
// Anything that could carry a file off the runner. Reading with `gh api` stays allowed; a write needs a method or a body.
const SENDS = /\bgh\s+(?:release|gist|repo|run|workflow|issue|pr)\b|\bgh\s+api\b[^\n]*\s(?:-X|--method|-f|-F|--field|--raw-field|--input)\b|uploads\.github\.com|ACTIONS_(?:RUNTIME|RESULTS)|\b(?:curl|wget|scp|sftp|rsync|rclone|wrangler|aws|gsutil|nc)\b|\bgit\s+push\b/;
const isPinnedStep = (job, step) => Object.hasOwn(PINNED_STEPS, step?.id ?? "") && PINNED_STEPS[step.id][0] === job && PINNED_STEPS[step.id][1] === stepRunHash(JSON.stringify(step));
function signedFileProblems(jobs) {
  const problems = [];
  const say = (id, why) => problems.push(`macos-release.yml: job ${id} ${why} (#4337)`);
  for (const [id, job] of Object.entries(jobs)) {
    const signed = job?.environment != null;
    for (const step of stepList(job)) {
      const label = step.name ?? step.id ?? step.uses;
      if (step.uses != null && !RELEASE_ACTIONS.test(String(step.uses))) say(id, `may not run the action ${step.uses}`);
      if (/upload-artifact/i.test(String(step.uses ?? ""))) {
        if (id === "feed" && step.with?.name === "modelplan-macos-update-signed") continue;
        const [owner, path] = Object.hasOwn(RELEASE_UPLOADS, step.with?.name ?? "") ? RELEASE_UPLOADS[step.with.name] : [];
        if (owner !== id || path !== step.with?.path) say(id, `uploads an artifact that is not listed ("${step.with?.name}"); a signed file goes only to the private draft`);
      }
      if (signed && SENDS.test(joinContinuations(step.run ?? "")) && !isPinnedStep(id, step)) say(id, `may send or fetch a file only in a pinned step, not in "${label}"`);
    }
  }
  for (const [stepId, [id, hash]] of Object.entries(PINNED_STEPS)) {
    const found = stepList(jobs[id]).filter((s) => s.id === stepId);
    if (found.length !== 1) say(id, `must have the step ${stepId}, once`);
    else if (!isPinnedStep(id, found[0])) say(id, `changed the pinned step ${stepId}: ${stepRunHash(JSON.stringify(found[0]))} is not ${hash}`);
  }
  if (JSON.stringify(jobs.sign?.outputs) !== JSON.stringify(SIGN_OUTPUTS)) say("sign", "must hand on exactly the private draft and the digests of the file it signed");
  const feed = stepList(jobs.feed), at = (id) => feed.findIndex((s) => s.id === id);
  // #4460: pin both upload guards and their paths, together with the only metadata writer.
  const uploads = feed.filter((s) => s.with?.name === "modelplan-macos-update-signed");
  const metadata = feed.filter((s) => s.name === "Record only the candidate identity and hashes for review");
  if (metadata.length !== 1 || uploads.length !== 2 || feed.indexOf(metadata[0]) >= feed.indexOf(uploads[0])
      || [metadata[0], ...uploads].map((s) => stepRunHash(JSON.stringify(s))).join(" ") !== "37e311206ec8c76d 19dd7497e11ed87b 570e74a4a006c7a7")
    say("feed", "uploads an artifact that is not listed for the switch or changed the metadata writer");
  if (!(at("milestone") >= 0 && at("milestone") < at("proven") && at("proven") === feed.findIndex((s) => secretUses(s).length) && at("proven") < at("draft")))
    say("feed", "must check the milestone, then take the proven file, before any other key or draft");
  if (![jobs.feed?.needs].flat().includes("sign")) say("feed", "must need the sign job");
  return problems;
}

// #1594 / D665: desktop.yml's owner test package (cockpit entry open, unsigned) is never an Actions artifact of this
// public repository: every upload of a packaged native app there is guarded off for owner_test.
export const DESKTOP_PATH = ".github/workflows/desktop.yml";
export function desktopOwnerTestProblems(text) {
  const parsed = parseWorkflowYaml(text);
  if (parsed.error || !parsed.doc) return parsed.error ? [`desktop.yml must parse as YAML: ${parsed.error}`] : [];
  const problems = [];
  const jobs = parsed.doc.jobs && typeof parsed.doc.jobs === "object" ? parsed.doc.jobs : {};
  for (const [id, job] of Object.entries(jobs)) {
    const steps = stepList(job);
    if (!steps.some((s) => typeof s.run === "string" && /package-neutral\.sh/.test(s.run) || Object.values(s.env ?? {}).some((v) => /--owner-test/.test(String(v))))) continue;
    for (const s of steps) {
      if (typeof s.uses !== "string" || !/^actions\/upload-artifact@/.test(s.uses)) continue;
      const name = String(s.with?.name ?? ""), path = String(s.with?.path ?? "");
      if (!/native-app|\.app\b|ModelPlan/i.test(name + " " + path)) continue;
      if (!ownerTestOff(s.if) && !ownerTestOff(job?.if)) problems.push(`desktop.yml: job ${id} uploads the packaged app during an owner_test run (#1594, D665)`);
    }
  }
  return problems;
}

// D715: the pinned trusted-mac.yml archives the Dock visual probes for every task (owner-gui included) and fetches origin/main
// before the partition reads rocket-frozen.json, so the train and merge queue read exclusions from main, never from the PR.
export const TRUSTED_MAC_PATH = ".github/workflows/trusted-mac.yml";
export function trustedMacCaptureProblems(text) {
  const parsed = parseWorkflowYaml(text);
  if (parsed.error) return [`trusted-mac.yml must parse as YAML: ${parsed.error}`];
  if (!parsed.doc) return [];
  const problems = [];
  const jobs = parsed.doc.jobs && typeof parsed.doc.jobs === "object" ? parsed.doc.jobs : {};
  const native = jobs.native;
  const probe = stepList(native).find((s) => s.uses && /^actions\/upload-artifact@/.test(s.uses) && /^dock-visual-/.test(String(s.with?.name ?? "")));
  if (!probe) problems.push("trusted-mac.yml: the native job has no dock-visual upload");
  else {
    const cond = String(probe.if ?? "");
    if (/native-owner-gui/.test(cond) || !/\balways\(\)/.test(cond)) problems.push("trusted-mac.yml: the dock-visual upload must run always(), owner-gui task included");
    if (!/dock-instrument-checks\/dock-visual\//.test(String(probe.with?.path ?? ""))) problems.push("trusted-mac.yml: the dock-visual upload must read dock-instrument-checks/dock-visual/");
    if (String(probe.with?.["retention-days"]) !== "3") problems.push("trusted-mac.yml: the dock-visual upload keeps 3 days");
  }
  for (const [id, job] of Object.entries(jobs)) {
    const steps = stepList(job);
    const first = steps.findIndex((s) => typeof s.run === "string" && /native_test_partition\.py/.test(s.run));
    if (first === -1) continue;
    const fetched = steps.findIndex((s) => typeof s.run === "string" && /git[^\n]*\bfetch\b[^\n]*--no-tags[^\n]*--depth=1[^\n]*\borigin main\b/.test(s.run));
    if (fetched === -1 || fetched > first) problems.push(`trusted-mac.yml: job ${id} must fetch origin main before it runs native_test_partition.py`);
  }
  return problems;
}

// Every caller pins trusted-mac.yml to one and the same full commit SHA. files: { path: text } of the workflows.
export function trustedMacPinProblems(files) {
  const pins = new Map();
  for (const [p, text] of Object.entries(files)) {
    if (p === TRUSTED_MAC_PATH) continue;
    for (const m of text.matchAll(/uses:\s*modelplan\/modelplan\/\.github\/workflows\/trusted-mac\.yml@(\S+)/g)) {
      if (!pins.has(m[1])) pins.set(m[1], []);
      pins.get(m[1]).push(p);
    }
  }
  const problems = [];
  for (const [ref, paths] of pins) if (!/^[0-9a-f]{40}$/.test(ref)) problems.push(`trusted-mac.yml is pinned to ${ref} (not a full commit SHA) in ${[...new Set(paths)].join(", ")}`);
  if (pins.size > 1) problems.push(`callers pin trusted-mac.yml to ${pins.size} different refs: ${[...pins.keys()].join(", ")}`);
  return problems;
}

// GitHub runs top-level .yml and .yaml files under .github/workflows/.
export function isWorkflowFile(path) {
  return /^\.github\/workflows\/[^/]+\.ya?ml$/.test(path);
}

// YAML double-quoted scalars may spell a key with escapes ("pull_request_tar\u0067et") or split it
// over an escaped line break. Checking the decoded text as well closes that gap without a YAML
// parser; decoding only ever adds lines to check, so ordinary shell and regex backslashes stay legal.
function decodedVariant(text) {
  return text
    .replace(/\\\r?\n[ \t]*/g, "")
    .replace(/\\(?:x([0-9a-fA-F]{2})|u([0-9a-fA-F]{4})|U([0-9a-fA-F]{8}))/g,
      (_, x, u, U) => String.fromCodePoint(parseInt(x || u || U, 16)));
}

function lineProblems(raw, problems, path = "") {
  const line = raw.trim();
  if (/modelplans-(publish|ci)/i.test(line)) problems.add("private runner label");
  if (path !== PR_REVIEW_PATH && /modelplan-review(?!er\b)/i.test(line)) problems.add("review runner label outside pr-review.yml");
  // Runner labels match case-insensitively on GitHub, so every label guard does too.
  if (path !== RUNNER_SMOKE_PATH && /\bsmoke-arm64-\d+\b/i.test(line)) problems.add("smoke runner label outside runner-smoke.yml");
  if (path !== MAC_COMPILE_PATH && /modelplan-compile\b/i.test(line)) problems.add("compile runner label outside mac-compile.yml");
  if (!/^#/.test(line) && /^(?:runs-on:|-)\s*.*\bmodelplan-gates\b/i.test(line)) problems.add("retired gates runner label");
  if (/^runs-on:.*\b(format|join)\(/.test(line)) problems.add("dynamically constructed runner label");
  if ((line.includes("self-hosted") || line.includes("pull_request_target")) && !ALLOWED_ROUTES.has(line))
    problems.add("non-canonical self-hosted route or pull_request_target");
}

// Every runs-on key with its continuation lines (a flow list or a block list), joined into one string.
function runsOnBlocks(text) {
  const lines = text.split("\n"), out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)runs-on:/.exec(lines[i]);
    if (!m || /^\s*#/.test(lines[i])) continue;
    let block = lines[i].trim();
    for (let j = i + 1; j < lines.length && (lines[j].trim() === "" || lines[j].search(/\S/) > m[1].length); j++) block += "\n" + lines[j].trim();
    out.push(block.trim());
  }
  return out;
}

// #4149: GitHub supplies the environment secret only when every call declares and passes it.
export const RUNNER_INVENTORY_PATH = ".github/workflows/runner-inventory.yml";
const NONGUI_POOL_PATH = ".github/workflows/nongui-pool.yml";
const INVENTORY_CALLS = new Map([
  [".github/workflows/train.yml", ["nongui-pool", NONGUI_POOL_PATH]],
  [NONGUI_POOL_PATH, ["inventory", RUNNER_INVENTORY_PATH]],
  [".github/workflows/runner-inventory-proof.yml", ["read", RUNNER_INVENTORY_PATH]],
]);
const INVENTORY_VALUE = "${{ secrets.RUNNER_INVENTORY_TOKEN }}";
const INVENTORY_BINDING = "RUNNER_INVENTORY_TOKEN: " + INVENTORY_VALUE;

export function runnerInventoryProblems(text, path) {
  const live = [text, decodedVariant(text)].map((t) => t.split("\n").filter((l) => !/^\s*#/.test(l)).join("\n"));
  const reader = path === RUNNER_INVENTORY_PATH;
  const declares = reader || path === NONGUI_POOL_PATH;
  const call = INVENTORY_CALLS.get(path);
  const problems = [];
  if (!reader && live.some((t) => /environment\s*:[^\n]*runner-inventory|^\s*name\s*:\s*["']?runner-inventory\b/im.test(t)))
    problems.push("the runner inventory environment belongs to runner-inventory.yml only");

  const jobs = jobBlocks(text);
  if (declares) {
    const declaration = "  workflow_call:\n    secrets:\n      RUNNER_INVENTORY_TOKEN:\n        required: false\n";
    if (!topLevelBlock(text, "on")?.includes("\n" + declaration))
      problems.push("workflow_call must declare only the optional RUNNER_INVENTORY_TOKEN");
  }
  if (call) {
    const [name, target] = call;
    const lines = jobs.find((j) => j.name === name)?.lines ?? [];
    const pass = ["    uses: ./" + target, "    secrets:", "      " + INVENTORY_BINDING];
    if (!("\n" + lines.join("\n") + "\n").includes("\n" + pass.join("\n") + "\n"))
      problems.push(name + " must pass RUNNER_INVENTORY_TOKEN by name to " + target);
  }

  // Count both the binding key and its expression, including case variants and escaped spellings.
  const mentions = Number(declares) + (reader || call ? 2 : 0);
  if (live.some((t) => (t.match(/RUNNER_INVENTORY_TOKEN/gi) ?? []).length !== mentions))
    problems.push("RUNNER_INVENTORY_TOKEN is allowed only in the inventory declaration, approved calls and read step");
  if (live.some((t) => INHERIT_SECRETS.test(t))) problems.push("secrets: inherit is refused");
  if (!reader && !call) return problems;

  const secretWords = Number(declares) + (call ? 2 : 1);
  if (live.some((t) => (t.match(/\bsecrets\b/gi) ?? []).length !== secretWords))
    problems.push("only the inventory credential may be declared, passed or read here");
  // Check the YAML paths too, so a block scalar or a nested mapping cannot impersonate an approved binding.
  const { doc, error } = parseWorkflowYaml(text);
  if (error) problems.push("invalid inventory workflow YAML");
  if (doc) {
    const declaration = doc.on?.workflow_call?.secrets;
    if (declares && (Object.keys(declaration ?? {}).length !== 1 || declaration?.RUNNER_INVENTORY_TOKEN?.required !== false))
      problems.push("only RUNNER_INVENTORY_TOKEN may be declared under workflow_call.secrets");
    if (call) {
      const job = doc.jobs?.[call[0]];
      if (job?.uses !== "./" + call[1] || Object.keys(job?.secrets ?? {}).length !== 1 || job?.secrets?.RUNNER_INVENTORY_TOKEN !== INVENTORY_VALUE)
        problems.push("only the approved call may pass RUNNER_INVENTORY_TOKEN");
    }
    if (reader) {
      const step = doc.jobs?.read?.steps?.[1];
      if (step?.run !== "node scripts/ci-pool/inventory.mjs" || step?.env?.RUNNER_INVENTORY_TOKEN !== INVENTORY_VALUE)
        problems.push("the inventory credential belongs in the read step's env");
    }
  }
  if (!reader) return problems;

  const holders = jobs.filter((j) => j.lines.some((l) => l.includes("secrets.") || /^    environment:/.test(l)));
  if (live.some((t) => /\b(?:pull_request|merge_group)\b|\bwrite\b/.test(t))) problems.push("runner-inventory.yml has no pull request or merge group path and no write permission");
  const body = holders[0]?.lines ?? [], gate = body.find((l) => /^    if:/.test(l)) ?? "";
  if (holders.length !== 1 || !body.includes("    environment: runner-inventory")
    || !gate.startsWith("    if: ${{ github.repository == 'modelplan/modelplan' && github.ref == 'refs/heads/main' && github.ref_protected && (")) problems.push("one main-only job reads the runner inventory in its environment");
  const steps = stepBlocks(body), commands = steps.flat().filter((l) => /^\s*(?:-\s+)?(?:run|uses):/.test(l)).map((l) => l.trim().replace(/^-\s+/, ""));
  if (commands.length !== 2 || !/^uses: actions\/checkout@[0-9a-f]{40}\b/.test(commands[0]) || commands[1] !== "run: node scripts/ci-pool/inventory.mjs") problems.push("the token's job only checks out and runs scripts/ci-pool/inventory.mjs");
  const read = steps.find((step) => step.includes("        run: node scripts/ci-pool/inventory.mjs"));
  if (holders[0]?.name !== "read" || !read?.includes("          " + INVENTORY_BINDING) || !read.includes("        env:"))
    problems.push("only the inventory.mjs step may bind RUNNER_INVENTORY_TOKEN");
  const checkouts = (text.match(/uses: actions\/checkout@/g) ?? []).length;
  if (checkouts !== (text.match(/^\s+ref: main$/gm) ?? []).length || checkouts !== (text.match(/^\s+persist-credentials: false$/gm) ?? []).length) problems.push("runner-inventory.yml checks out main only, without credentials");
  return problems;
}

// Pin the dispatch, monitor and notification jobs, including their inputs and dependencies.
const DAILY_WRITERS = {
  ".github/workflows/daily-candidate.yml": { plan: "be9229dc1e11dc92", request: "4f52278a132646c0", dispatch: "389993e76ca12ce4", verify: "5f414c8e431a8c7d", delivery: "e8c7f910a632bbb5", record: "20864a0cc5ab3519" },
  ".github/workflows/candidate-alarm.yml": { monitor: "6fa2d3d776bb5d59" },
  ".github/workflows/candidate-watchdog.yml": { watchdog: "58555e53206d7cba" },
};
// U10 contracts runs without PyYAML. Accept only the reviewed workflow text there,
// including the schedule gate, permissions and job bodies. Parse errors still fail.
const DAILY_WORKFLOW_HASHES = {
  ".github/workflows/daily-candidate.yml": "3a6ec510cc491cf0",
  ".github/workflows/candidate-alarm.yml": "53bcead534bb1ee1",
  ".github/workflows/candidate-watchdog.yml": "f6a4132ac5753ac7",
};
function dailyProblems(text, path) {
  const { doc, unavailable } = parseWorkflowYaml(text);
  if (unavailable) return stepRunHash(text) === DAILY_WORKFLOW_HASHES[path] ? [] :
    [path + ": changed the reviewed workflow without PyYAML"];
  const writers = DAILY_WRITERS[path];
  const gate = "${{ github.repository == 'modelplan/modelplan' && (github.event_name == 'schedule' || github.event_name == 'workflow_dispatch') && github.ref == 'refs/heads/main' && github.ref_protected && vars.DAILY_CANDIDATE == 'enabled' && github.run_attempt == 1 }}";
  const triggers = writers.delivery ? "schedule,workflow_dispatch" : "schedule";
  if (!doc || Object.keys(doc.on ?? {}).join() !== triggers || !doc.permissions || Object.keys(doc.permissions).length ||
    secretUses(doc).length || (writers.delivery && doc.jobs?.plan?.if !== gate))
    return ["daily candidate workflows require a gated schedule, empty default permissions and no secrets"];
  const problems = [];
  if (writers.delivery && stepRunHash(text) !== DAILY_WORKFLOW_HASHES[path])
    problems.push(path + ": changed the reviewed daily workflow");
  if (doc["run-name"] !== doc.name + " ${{ vars.DAILY_CANDIDATE == 'enabled' && 'enabled' || 'disabled' }}")
    problems.push(path + ": record whether the alarm was enabled");
  for (const [id, job] of Object.entries(doc.jobs ?? {})) {
    if (job.environment || job.uses || job["runs-on"] !== "ubuntu-latest" ||
      (!Object.hasOwn(writers, id) && Object.values(job.permissions ?? {}).some(v => v !== "read")))
      problems.push(path + ": unexpected privilege in " + id);
  }
  for (const [id, hash] of Object.entries(writers))
    if (stepRunHash(JSON.stringify(doc.jobs?.[id])) !== hash) problems.push(path + ": changed the pinned writer " + id);
  return problems;
}

export function workflowProblems(text, path = "") {
  const problems = new Set();
  const check = (raw) => {
    if (path === TRUSTED_MAC_PATH && [TRUSTED_MAC_ROUTE, NATIVE_HEADLESS_ROUTE, TRAIN_FALLBACK_ROUTE,
      "if: ${{ " + TRAIN_FALLBACK_IF + " }}", "if: ${{ " + TRAIN_U11_IF + " }}"].includes(raw.trim())) return;
    if (path === PR_REVIEW_PATH && raw.trim() === PR_REVIEW_ROUTE) return;
    if (path === MAC_COMPILE_PATH && [MAC_COMPILE_ROUTE, MAC_COMPILE_SEED_ROUTE].includes(raw.trim())) return;
    if (path === RUNNER_SMOKE_PATH && raw.trim() === RUNNER_SMOKE_ROUTE) return;
    lineProblems(raw, problems, path);
  };
  if (Object.hasOwn(DAILY_WRITERS, path)) for (const p of dailyProblems(text, path)) problems.add(p);
  if (path === PR_REVIEW_PATH) for (const p of prReviewProblems(text)) problems.add(p);
  if (path === MERGE_GATES_PATH) for (const p of mergeGatesProblems(text)) problems.add(p);
  if (path === PR_REVIEW_SOL_PATH) for (const p of prReviewSolProblems(text)) problems.add(p);
  for (const p of reviewerCredentialProblems(text, path)) problems.add(p);
  for (const p of runnerInventoryProblems(text, path)) problems.add(p);
  if (path === MAC_COMPILE_PATH) for (const p of macCompileProblems(text)) problems.add(p);
  if (path === RUNNER_SMOKE_PATH) for (const p of runnerSmokeProblems(text)) problems.add(p);
  if (path === REVIEW_LABEL_PATH) for (const p of reviewLabelProblems(text)) problems.add(p);
  if (path === MAC_PR_PATH || path === MAC_PR_JOB_PATH) for (const p of macPrProblems(text, path)) problems.add(p);
  // A call, not a mention: repo-checks names the file for actionlint.
  else if (text.split("\n").some((l) => !/^\s*#/.test(l) && /\buses["']?\s*:.*mac-compile-pr-job\.yml/.test(l))) problems.add("only mac-compile-pr.yml may call mac-compile-pr-job.yml");
  if (path === AUTO_MERGE_PATH) for (const p of autoMergeProblems(text)) problems.add(p);
  if (path === DESKTOP_PATH) for (const p of desktopOwnerTestProblems(text)) problems.add(p);  for (const p of macosReleaseProblems(text, path)) problems.add(p);
  if (path !== ".github/workflows/trusted-mac.yml" && text.includes("MAC_GUI_LEND")) problems.add("GUI lending switch outside trusted-mac.yml");
  for (const raw of text.split("\n")) check(raw);
  // A runner label chosen at run time from an input or variable could name the smoke label from any workflow.
  if (path !== ".github/workflows/trusted-mac.yml") for (const route of runsOnBlocks(text)) {
    if (path === RUNNER_SMOKE_PATH && route === RUNNER_SMOKE_ROUTE) continue;
    if (/\$\{\{[^}]*\b(?:inputs|github\.event\.inputs|vars|secrets|env|needs|steps)\b/.test(route)) problems.add("runner label chosen from an input or variable outside runner-smoke.yml");
  }
  // Structural check (macrevc-1107-1): the runner label of every job must resolve statically, whatever the YAML spelling.
  if (path !== ".github/workflows/trusted-mac.yml" && (text.includes("runs-on") || decodedVariant(text).includes("runs-on"))) {
    const parsed = parseWorkflowYaml(text);
    if (parsed.error) problems.add(`workflow does not parse as YAML: ${parsed.error}`);
    else if (!parsed.unavailable) for (const p of runsOnProblems(parsed.doc, path)) problems.add(p);
  }
  if (text.includes("\\")) for (const raw of decodedVariant(text).split("\n")) check(raw);
  return [...problems];
}

// D857: the fixed fallback runner may be named only by its guarded job in the pinned workflow.
export function trainFallbackProblems(text) {
  const jobs = jobBlocks(text);
  const checks = [["train-fallback", TRAIN_FALLBACK_IF], ["u11-native", TRAIN_U11_IF]];
  const problems = [];
  for (const [name, expr] of checks) {
    const lines = jobs.find((job) => job.name === name)?.lines ?? [];
    if (!lines.includes("    if: ${{ " + expr + " }}")) problems.push(name + " requires the canonical train fallback admission");
  }
  const routed = jobs.filter((job) => job.lines.includes("    " + TRAIN_FALLBACK_ROUTE));
  if (routed.length !== 1 || routed[0].name !== "train-fallback") problems.push("the fixed train fallback runner is allowed only in its admitted job");
  return problems;
}

// GUI lending (owner D94, 2026-11-09). Every non-GUI job of trusted-mac.yml starts with exactly this
// step. It refuses any runner whose name contains "gui", with one exception: the runner named exactly
// modelplan-mac-gui-2 while the repository variable MAC_GUI_LEND is "enabled" (the coordinator also adds
// modelplan-mac-nongui to it only then). The V1 verification host modelplan-mac-arm64-1 is refused by
// name, whatever the switch says. The step is compared line for line, so a looser pattern (a wildcard
// exception, a default value, a missing V1 refusal, a switch read from anywhere but vars) fails.
export const NONGUI_JOBS = ["native-headless", "transport", "sequences", "u11-native", "probe", "train-fallback"];
export const GUI_LEND_GUARD = [
  "    - name: Refuse the GUI Mac",
  "      shell: bash",
  "      env:",
  "        MAC_GUI_LEND: ${{ vars.MAC_GUI_LEND }}",
  "      run: |",
  "        # D94: a GUI runner is refused, except modelplan-mac-gui-2 while MAC_GUI_LEND is enabled; the V1 host never.",
  '        case "${RUNNER_NAME:-}" in',
  '          modelplan-mac-arm64-1) echo "::error::this job must not run on the V1 host ($RUNNER_NAME)"; exit 1;;',
  '          modelplan-mac-gui-2) if [ "${MAC_GUI_LEND:-}" != enabled ]; then echo "::error::this job must not run on the GUI Mac ($RUNNER_NAME)"; exit 1; fi; echo "GUI Mac lent to a non-GUI job (D94)";;',
  '          *gui*) echo "::error::this job must not run on the GUI Mac ($RUNNER_NAME)"; exit 1;;',
  "        esac",
].join("\n");

// Problems with the GUI guard of trusted-mac.yml: each non-GUI job must open with GUI_LEND_GUARD
// (followed only by its own non-control lines up to the next step), no GUI job may read the lending
// switch, and the switch appears nowhere else in the file.
export function guiGuardProblems(text) {
  const problems = [];
  const jobs = new Map(jobBlocks(text).map((j) => [j.name, j.lines]));
  for (const name of NONGUI_JOBS) {
    const lines = jobs.get(name);
    if (!lines) { problems.push(`non-GUI job ${name} is missing`); continue; }
    const steps = lines.findIndex((l) => l === "    steps:");
    const want = GUI_LEND_GUARD.split("\n");
    const got = steps === -1 ? [] : lines.slice(steps + 1, steps + 1 + want.length);
    if (got.join("\n") !== GUI_LEND_GUARD) { problems.push(`non-GUI job ${name} must open with the exact D94 GUI guard step`); continue; }
    const rest = lines.slice(steps + 1 + want.length);
    const next = rest.findIndex((l) => /^    - /.test(l));
    const tail = next === -1 ? rest : rest.slice(0, next);
    if (tail.some((l) => !/^        echo "runner: /.test(l)))
      problems.push(`non-GUI job ${name}: only the runner echo may follow the GUI guard in its step`);
  }
  const uses = text.split("\n").filter((l) => l.includes("MAC_GUI_LEND")).length;
  if (uses !== NONGUI_JOBS.length * 3)
    problems.push("MAC_GUI_LEND may appear only in the non-GUI jobs' GUI guard");
  return problems;
}

// macOS hosted-runner capacity (11-05, R6a/R8a; shape fixed per MACREV2 review of #579 at 0a3a4594,
// findings macrev2-579-1/2): every workflow that starts macOS jobs on pull_request/push must key its
// concurrency group on the workflow + PR number and cancel only pull_request heads. A non-PR run
// (main push, tag, candidate/manual dispatch) gets the run's own id in the group, so protected runs
// are alone in their group: GitHub can neither cancel them nor silently replace a queued one. The
// per-commit `github.sha` fallback is NOT accepted: a workflow_dispatch on the same commit shares
// the push run's group, and a ref-keyed group with cancel-in-progress:false still drops queued
// protected runs (GitHub keeps a single pending invocation). Workflows triggered only by
// workflow_dispatch or workflow_call are out of scope.
// A branch dispatch may also dedupe per branch (a newer dispatch cancels the older one), but never a
// dispatch on main, a release branch or a tag: those keep the run_id group and cannot be cancelled.
const BRANCH_DISPATCH = "github.event_name == 'workflow_dispatch' && github.ref_type == 'branch' && github.ref != 'refs/heads/main' && !startsWith(github.ref, 'refs/heads/release')";
const CANCEL_PR_ONLY = new RegExp("^\\s*cancel-in-progress:\\s*\\$\\{\\{\\s*github\\.event_name\\s*==\\s*'pull_request'\\s*(?:\\|\\|\\s*\\(" + BRANCH_DISPATCH.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\)\\s*)?\\}\\}\\s*$");
const PR_GROUP = "github.event.pull_request.number && format('pr-{0}', github.event.pull_request.number) || github.run_id";
const PR_GROUP_DISPATCH = `github.event.pull_request.number && format('pr-{0}', github.event.pull_request.number) || (${BRANCH_DISPATCH} && format('dispatch-{0}', github.ref)) || github.run_id`;

function topLevelBlock(text, key) {
  const lines = text.split("\n");
  const start = lines.findIndex((l) => new RegExp(`^["']?${key}["']?:`).test(l));
  if (start === -1) return null;
  const end = lines.findIndex((l, i) => i > start && /^[A-Za-z_"'-]+:/.test(l));
  return lines.slice(start, end === -1 ? lines.length : end).join("\n");
}

// Every form a macOS job's runner selection takes in .github/workflows (macrevb-579-3):
// 1. a literal `runs-on: macos-*` (or any runs-on line naming macOS);
// 2. an inline os list naming macOS (`os: [ubuntu-latest, macos-latest]`);
// 3. block-sequence matrix entries naming macOS (`os:` followed by `- macos-latest`, desktop.yml);
// 4. a dynamic os/matrix expression of ANY shape — `fromJSON(` at the start of the expression
//    (notices/u4b/u6 collapse), leading conditions before it (`ci.yml`:
//    `os: ${{ (github.event_name == ...) && fromJSON('["ubuntu-latest"]') || fromJSON(..., "macos-latest") }}`),
//    either spelling (fromJSON/fromJson), or a matrix forwarded from a job output
//    (`matrix: ${{ needs.x.outputs.matrix }}`);
// 5. the reusable macOS lane (`uses: .../trusted-mac.yml`).
// The last line is fail-closed: a workflow that merely mentions macOS (even in a comment)
// requires the concurrency shape, so no future expression form can escape the policy.
function runsMacos(text) {
  if (/^\s*runs-on:[^\n]*macos/im.test(text)) return true;
  if (/^\s*(?:os|platform):[^\n]*macos/im.test(text)) return true;
  if (/^\s*-\s*[^\n]*macos/im.test(text) && /^\s*(?:os|platform|matrix):\s*$/im.test(text)) return true;
  if (/^\s*(?:os|platform|matrix):\s*\$\{/im.test(text)) return true;
  if (/matrix:\s*\$\{/im.test(text)) return true;
  if (/uses:[^\n]*workflows\/trusted-mac\.yml/.test(text)) return true;
  return /macos/i.test(text);
}

// D587 WP2: serialize main trains in one group; #2199 retains pending runs up to GitHub's maximum queue size.
// Allowed only in exactly this form and only for a workflow started by a push to main or a dispatch.
// Only main's own (protected) ref joins the group: a dispatch from any other ref, or a case variant of main,
// gets a group of its own and its plan job refuses it (macrevb-1543-5).
export const TRAIN_CONCURRENCY = "concurrency:\n  group: ${{ github.ref == 'refs/heads/main' && github.ref_protected && 'main-train' || format('main-train-other-{0}', github.run_id) }}\n  queue: max\n  cancel-in-progress: false";
export const TRAIN_ON = "on:\n  workflow_dispatch:\n    inputs:\n      expected_sha:\n        description: Exact main SHA requested by cadence or candidate reservation\n        type: string\n        required: false\n      owner_gui:\n        description: Also run the performance measurement, on a hosted Mac like the GUI tests. For a commit that is to be released (CLI or app)\n        type: boolean\n        default: false\n        required: false";
const TRAIN_ROLLBACK_ON = TRAIN_ON.replace("on:\n", "on:\n  push:\n    branches: [main]\n");
const REPO_CHECKS_PATH = ".github/workflows/repo-checks.yml";
const REPO_CHECKS_CONCURRENCY = "concurrency:\n  group: repo-checks-${{ github.event.pull_request.number && format('pr-{0}-{1}', github.event.pull_request.number, github.event.pull_request.head.sha) || github.run_id }}\n  queue: max\n  cancel-in-progress: false";

export function macConcurrencyProblems(text, path = "") {
  const problems = [];
  const conc = topLevelBlock(text, "concurrency");
  // #3032: only a waiting run of the same PR can be replaced. A draft without
  // pictures or an unrelated label gets its own group.
  if (path === MAC_PR_PATH && conc?.trimEnd() === MAC_PR_CONCURRENCY) return [];
  // #2204: even pending PR runs must be allowed to record the queue-only notices skip. #3368: only the runs of one head queue
  // behind each other, so an older commit never holds a newer one.
  if (path === REPO_CHECKS_PATH) {
    return conc?.trimEnd() === REPO_CHECKS_CONCURRENCY ? [] : ["repo checks must queue the runs of one PR head without cancellation and give each other head and each non-PR run its own group"];
  }
  const on = topLevelBlock(text, "on");
  if (conc?.trimEnd() === TRAIN_CONCURRENCY || /main-train/.test(conc ?? "")) {
    if (conc.trimEnd() !== TRAIN_CONCURRENCY || ![TRAIN_ON, TRAIN_ROLLBACK_ON].includes(on?.trimEnd())) problems.push("the main-train concurrency group is only for a workflow started by a push to main or a dispatch, in exactly that form");
    return problems;
  }
  if (!on || !/\b(pull_request|push)\b/.test(on) || !runsMacos(text)) return problems;
  if (!conc || !/^\s+group:/m.test(conc)) {
    problems.push('macOS workflow has no concurrency group (group: <workflow>-${{ github.event.pull_request.number && format(\'pr-{0}\', github.event.pull_request.number) || github.run_id }})');
    return problems;
  }
  const groupLine = conc.split("\n").find((l) => /^\s+group:/.test(l)) ?? "";
  const cancelLine = conc.split("\n").find((l) => /^\s+cancel-in-progress:/.test(l)) ?? "";
  if (!groupLine.includes(PR_GROUP) && !groupLine.includes(PR_GROUP_DISPATCH)) {
    problems.push('concurrency group must be "<workflow>-${{ github.event.pull_request.number && format(\'pr-{0}\', github.event.pull_request.number) || github.run_id }}": only PR heads share a group and every protected (main/tag/dispatch) run is unique, so it can neither be cancelled nor queued away');
  }
  if (!CANCEL_PR_ONLY.test(cancelLine)) {
    problems.push("cancel-in-progress must be exactly the pull_request-only expression (main and release runs are never cancelled and never queued behind each other)");
  }
  return problems;
}

// Draft PRs iterate locally (queue rule, 11-05 round 8): a workflow with a pull_request
// trigger must not start macOS jobs for a draft head. Every job that starts macOS jobs
// carries a draft guard (the standard `if: github.event_name != 'pull_request' ||
// !github.event.pull_request.draft`, an exclusion of every PR, a dispatch-only if, or a matrix that collapses to
// ubuntu on drafts — the u6-engine-store-core pattern), and the workflow keeps a
// `workflow_dispatch:` trigger so a lane can still request Mac CI for a draft head
// (a lane can still request Mac CI for a draft head through the workflow_dispatch trigger).
function jobBlocks(text) {
  const lines = text.split("\n");
  const start = lines.findIndex((l) => /^jobs:/.test(l));
  if (start === -1) return [];
  const jobs = [];
  let cur = null;
  for (const line of lines.slice(start + 1)) {
    if (/^[A-Za-z_"'-]+:/.test(line)) break;               // next top-level key: jobs section ended
    const job = /^  ([A-Za-z][\w-]*):(?:\s+#.*)?\s*$/.exec(line);      // exactly 2-space indent: a job name
    if (job) { cur = { name: job[1], lines: [] }; jobs.push(cur); continue; }
    if (cur) cur.lines.push(line);
  }
  return jobs;
}

const STANDARD_GUARD = "github.event_name != 'pull_request' || !github.event.pull_request.draft";
const DISPATCH_OR_NOT_DRAFT = "github.event_name == 'workflow_dispatch' || !github.event.pull_request.draft";
const DISPATCH_ONLY_IF = /^\s*if:.*github\.event_name\s*==\s*'workflow_dispatch'/;  // a dispatch-only gate (extra owner conditions after it are fine)

function jobRunsMacos(lines) {
  // Same forms as runsMacos() above, scoped to one job's lines (macrevb-579-3); a
  // block-sequence matrix entry is recognised at the file level, and a trusted-mac
  // caller is always a macOS job regardless of its own runner lines.
  return lines.some((l) => /^\s*runs-on:[^\n]*macos/i.test(l))
    || lines.some((l) => /^\s*(?:os|platform):[^\n]*macos/i.test(l))
    || lines.some((l) => /^\s*(?:os|platform|matrix):\s*\$\{/i.test(l))
    || (lines.some((l) => /uses:[^\n]*workflows\/trusted-mac\.yml/.test(l))
      // D547: a caller whose only runner input is the literal ubuntu-latest (the Linux half of a split job) never reaches a Mac;
      // any other form, expression or matrix value stays a macOS job.
      && !lines.some((l) => /^\s+os: ubuntu-latest\s*$/.test(l)));
}

function jobDraftGuarded(lines) {
  // Meaning, not the presence of "draft" text: `github.event_name == 'pull_request' ||
  // !github.event.pull_request.draft` is always true on pull_request events (it would run drafts),
  // and a bare `if: github.event.pull_request.draft` runs ONLY drafts — both are rejections.
  const terms = topConjuncts(jobIfText(lines)) ?? [];
  return terms.some((term) => /^github\.event_name\s*!=\s*'pull_request'$/i.test(term.replace(/^\((.*)\)$/, "$1").trim()))
    || lines.some((l) => l.includes(STANDARD_GUARD))                              // the standard guard, also inside a larger conjunction
    || lines.some((l) => l.includes(DISPATCH_OR_NOT_DRAFT))                         // dispatch-or-ready (u14-macos shape)
    // a matrix collapse is a draft guard only when the DRAFT branch is ubuntu-only
    // (macrevb-579-3: a collapse whose both branches contain macOS runs macOS on drafts)
    || lines.some((l) => /^\s*os:[^\n]*github\.event\.pull_request\.draft[^\n]*&&\s*(?:fromJSON\(\s*)?'\["ubuntu-latest"\]'/i.test(l))
    || lines.some((l) => DISPATCH_ONLY_IF.test(l));                                  // dispatch-only job
}

export function draftGuardProblems(text, path = "") {
  const problems = [];
  const on = topLevelBlock(text, "on");
  if (!on || !/\bpull_request\b/.test(on) || !runsMacos(text)) return problems;
  if (!/\bworkflow_dispatch:/.test(on)) {
    problems.push("workflow_dispatch missing: without the manual trigger a lane cannot request Mac CI for a draft head");
  }
  const jobs = jobBlocks(text);
  for (const job of jobs) {
    if (!jobRunsMacos(job.lines)) continue;
    // #3044: the plan admits drafts only for pictures or a manual dispatch.
    if (path === MAC_PR_PATH && job.name === "pictures" && jobLine(job, /^    needs:/) === "needs: plan" &&
        jobLine(job, /^    if:/) === MAC_PR_PICTURES_IF &&
        jobLine(jobs.find(j => j.name === "plan") ?? { lines: [] }, /^    if:/) === MAC_PR_PLAN_IF) continue;
    if (!jobDraftGuarded(job.lines)) {
      problems.push(`macOS job ${job.name} runs on draft PRs; add "if: github.event_name != 'pull_request' || !github.event.pull_request.draft" (or collapse the matrix to ubuntu on drafts)`);
    }
  }
  return problems;
}

// D254 (2026-11-14): hosted macOS gives 5 concurrent jobs, so a pull_request must start macOS jobs only when it
// changes something they test, and a newer push must cancel the older run of the same PR. Nothing else is ever
// filtered or cancelled: merge_group, push, schedule and workflow_dispatch keep the full suite. Required checks
// need no stub: merge-gates counts only the newest run per workflow that exists, plus ci.yml as the anchor, and
// a skipped job is green (OK_CONCLUSIONS), so a workflow or job a PR does not trigger never blocks it.
function onEvent(text, event) {
  const on = topLevelBlock(text, "on");
  if (!on) return null;
  const lines = on.split("\n");
  const start = lines.findIndex((l) => new RegExp(`^  ["']?${event}["']?:`).test(l));
  if (start === -1) return null;
  const end = lines.findIndex((l, i) => i > start && /^  \S/.test(l));
  return lines.slice(start, end === -1 ? lines.length : end).join("\n");
}

// A job-level scope gate: the job's own `if:` reads a scope job's output (mac / run / notices-mac style),
// is dispatch-only, or is opt-in by label.
const JOB_SCOPE_GATE = /needs\.[\w-]+\.outputs\.[\w-]*(?:mac|run)\b|github\.event_name\s*==\s*'workflow_dispatch'|labels\.\*\.name,\s*'gui-ci'/;

function jobIf(lines) {
  const i = lines.findIndex((l) => /^    if:/.test(l));
  return i === -1 ? "" : lines[i];
}

export function macPathGateProblems(text, path = "") {
  const problems = [];
  if (path.endsWith("/trusted-mac.yml")) return problems;
  const pr = onEvent(text, "pull_request");
  if (pr === null || !runsMacos(text)) return problems;
  const wfFilter = /^    paths:/m.test(pr) && /!\*\*\/\*\.md/.test(pr);
  const macJobs = jobBlocks(text).filter((j) => jobRunsMacos(j.lines));
  if (!wfFilter) {
    for (const job of macJobs) {
      if (!JOB_SCOPE_GATE.test(jobIf(job.lines)))
        problems.push(`macOS job ${job.name} has no path gate on pull_request (a workflow-level pull_request paths list excluding !**/*.md, or an if: reading a scope job's output)`);
    }
  } else if (/^  pull_request:/m.test(text) && macJobs.some((j) => /needs\.pr-scope\./.test(jobIf(j.lines)) === false && /workflows\/desktop\.yml/.test(path))) {
    // desktop.yml keeps a broad workflow-level list for its Linux jobs; its Mac jobs narrow it with pr-scope.
    for (const job of macJobs) {
      if (!JOB_SCOPE_GATE.test(jobIf(job.lines)))
        problems.push(`macOS job ${job.name} has no path gate on pull_request (needs pr-scope)`);
    }
  }
  return problems;
}

// merge_group, schedule and workflow_dispatch are never path-filtered; the markdown exclusion belongs to
// pull_request only (push keeps whatever list it had); a PR cancel is pull_request-only wherever a
// workflow can run for a PR.
export function nonPrFilterProblems(text) {
  const problems = [];
  for (const ev of ["merge_group", "schedule", "workflow_dispatch"]) {
    const b = onEvent(text, ev);
    if (b !== null && /^    (paths|paths-ignore|branches|branches-ignore):/m.test(b) && ev !== "schedule")
      problems.push(`${ev} must not be path- or branch-filtered`);
  }
  const push = onEvent(text, "push");
  if (push !== null && /!\*\*\/\*\.md/.test(push)) problems.push("the markdown exclusion is for pull_request only, never push");
  return problems;
}

export function prCancelProblems(text) {
  const problems = [];
  const on = topLevelBlock(text, "on");
  if (!on || onEvent(text, "pull_request") === null) return problems;
  // A workflow whose only event is pull_request has no other run to cancel.
  if (on.split("\n").filter((l) => /^  \S/.test(l)).length === 1) return problems;
  const conc = topLevelBlock(text, "concurrency");
  if (!conc) return problems;
  const groupLine = conc.split("\n").find((l) => /^\s+group:/.test(l)) ?? "";
  const cancelLine = conc.split("\n").find((l) => /^\s+cancel-in-progress:/.test(l)) ?? "";
  if (/cancel-in-progress:\s*true\s*$/.test(cancelLine)) problems.push("cancel-in-progress: true would also cancel merge_group, push and schedule runs");
  if (/cancel-in-progress/.test(cancelLine) && !/github\.event_name\s*==\s*'pull_request'/.test(cancelLine) && !/cancel-in-progress:\s*false/.test(cancelLine))
    problems.push("cancel-in-progress must be pull_request-only");
  if (/cancel-in-progress:\s*\$\{\{/.test(cancelLine) && /github\.sha/.test(groupLine) )
    problems.push("a non-PR run must not share a group by commit sha (a merge_group and the push to main carry the same sha)");
  return problems;
}

// Step timeouts (CI hang review 2026-12-04: the hosted GUI leg hung 15 to 66 min with no step limit). In a macOS job
// every step that runs `swift test` or `xcodebuild ... test` carries its own `timeout-minutes`, so a hung XCTest run
// fails fast and the retry-once path can take it. The rule applies to new or changed steps only: a step without a
// timeout is accepted while its run text still hashes to the entry in scripts/step-timeout-baseline.json, keyed by
// "<workflow path>::<job>::<step name>" (a second step of one name in the same job gets "#2", "#3"), so an exact copy in a
// new job, or a second copy in the same job, is a new step and needs its own timeout. Shell line continuations are
// joined before matching, so `xcodebuild ... \\\n test` is seen.
const TEST_RUN = /\bswift\s+test\b(?!\s+list\b)|\bxcodebuild\b[^\n]*\btest\b/;
const MACOS_JOB = /macos|ARM64|modelplan-mac/i;
export function stepRunHash(run) {
  return createHash("sha256").update(String(run).trim()).digest("hex").slice(0, 16);
}
const joinContinuations = (run) => String(run).replace(/\\\r?\n\s*/g, " ");
export function stepsNeedingTimeout(doc, path) {
  const found = [];
  for (const [jobName, job] of Object.entries(doc?.jobs ?? {})) {
    if (!job || typeof job !== "object" || !MACOS_JOB.test(JSON.stringify([job["runs-on"], job.strategy]))) continue;
    const seen = new Map();
    for (const [i, step] of (Array.isArray(job.steps) ? job.steps : []).entries()) {
      const name = step?.name ?? `#${i + 1}`;
      const nth = (seen.get(name) ?? 0) + 1;
      seen.set(name, nth);
      const run = typeof step?.run === "string" ? step.run : "";
      if (!TEST_RUN.test(joinContinuations(run)) || step["timeout-minutes"] !== undefined) continue;
      found.push({ key: `${path}::${jobName}::${name}${nth > 1 ? `#${nth}` : ""}`, job: jobName, name, hash: stepRunHash(run) });
    }
  }
  return found;
}
export function stepTimeoutProblems(doc, path, baseline = {}) {
  return stepsNeedingTimeout(doc, path)
    .filter((s) => baseline[s.key] !== s.hash)
    .map((s) => `${path} job ${s.job}: step "${s.name}" runs swift test / xcodebuild test in a macOS job without timeout-minutes`);
}
