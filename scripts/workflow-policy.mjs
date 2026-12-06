import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
export const TRUSTED_MAC_ROUTE = "runs-on: ${{ (inputs.task == 'u11-native' && inputs.os == 'macos-15' && vars.MAC_CI_NONGUI == 'enabled' && (github.repository == 'modelplan/modelplan' && github.actor_id == '11829005' && github.actor == 'guanbear' && github.triggering_actor == 'guanbear') && (((github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name == github.repository && github.event.pull_request.user.id == 11829005 && !github.event.pull_request.draft) || ((github.event_name == 'push' || github.event_name == 'workflow_dispatch') && startsWith(github.ref, 'refs/heads/'))))) && fromJSON('[\"self-hosted\",\"macOS\",\"ARM64\",\"modelplan-mac-nongui\"]') || (((inputs.task != 'native' && inputs.task != 'native-owner-gui') || vars.MAC_CI_GUI == 'enabled') && inputs.os == 'macos-latest' && inputs.task != 'native-hosted-gui' && (inputs.task != 'native-headless' || (github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main')) && ((github.repository == 'modelplan/modelplan' && github.actor_id == '11829005' && github.actor == 'guanbear' && github.triggering_actor == 'guanbear') || (github.repository == 'modelplan/modelplan' && github.event_name == 'schedule' && github.ref == 'refs/heads/main' && github.workflow_ref == 'modelplan/modelplan/.github/workflows/desktop.yml@refs/heads/main' && github.event.schedule == '23 9 * * *' && (inputs.task == 'native' || inputs.task == 'native-owner-gui'))) && (((github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name == github.repository && github.event.pull_request.user.id == 11829005 && !github.event.pull_request.draft) || ((github.event_name == 'push' || github.event_name == 'workflow_dispatch') && startsWith(github.ref, 'refs/heads/')) || ((inputs.task == 'native' || inputs.task == 'native-owner-gui') && github.event_name == 'merge_group' && startsWith(github.ref, 'refs/heads/gh-readonly-queue/main/')) || ((inputs.task == 'native' || inputs.task == 'native-owner-gui') && github.event_name == 'schedule' && github.ref == 'refs/heads/main'))) && (vars.MAC_CI_RUNNER_V2 == 'self-hosted' || ((inputs.task == 'probe' || inputs.task == 'gui-probe') && github.event_name == 'workflow_dispatch'))) && fromJSON((inputs.task == 'native' || inputs.task == 'native-owner-gui' || inputs.task == 'gui-probe') && '[\"self-hosted\",\"macOS\",\"ARM64\",\"modelplan-mac\",\"modelplan-mac-gui\"]' || '[\"self-hosted\",\"macOS\",\"ARM64\",\"modelplan-mac-nongui\"]') || (inputs.os == 'ubuntu-latest' && 'ubuntu-24.04' || inputs.os == 'macos-14' && 'macos-14' || inputs.os == 'macos-15' && 'macos-15' || 'macos-latest') }}";

// D575 (owner 2026-12-06, Astra design): in the merge queue only, the u11-native leg may use the owner non-GUI pool. Its job
// "needs: u11-route", a hosted Linux job that reads the coordinator's MAC_NONGUI_POOL_STATE ("<epoch>:<online count>",
// published every 5 minutes by mac-pool-state.sh) and outputs pool=owner only when it is younger than 10 minutes with
// count >= 1. The owner label is chosen only for a merge_group run of u11-native.yml on a queue branch of main, in this
// repository, under the owner identity gate and MAC_CI_RUNNER_V2 == 'self-hosted'; anything else falls through to the
// shared route (MAC_CI_NONGUI keeps its meaning for the other events). Only u11-native carries this route.
export const U11_QUEUE_GATE = "inputs.task == 'u11-native' && inputs.os == 'macos-15' && github.event_name == 'merge_group' && startsWith(github.ref, 'refs/heads/gh-readonly-queue/main/') && startsWith(github.workflow_ref, 'modelplan/modelplan/.github/workflows/u11-native.yml@refs/heads/gh-readonly-queue/main/') && github.repository == 'modelplan/modelplan' && github.actor_id == '11829005' && github.actor == 'guanbear' && github.triggering_actor == 'guanbear' && vars.MAC_CI_RUNNER_V2 == 'self-hosted' && needs.u11-route.result == 'success' && needs.u11-route.outputs.pool == 'owner'";
// owner 05:25Z (Astra): 60 minutes only when the owner pool is selected, by the same predicate; hosted and PR legs keep 30.
export const TRUSTED_MAC_U11_TIMEOUT = "timeout-minutes: ${{ (" + U11_QUEUE_GATE + ") && 60 || 30 }}";
export const TRUSTED_MAC_U11_ROUTE = "runs-on: ${{ (" + U11_QUEUE_GATE + ") && fromJSON('[\"self-hosted\",\"macOS\",\"ARM64\",\"modelplan-mac-nongui\"]') || " + TRUSTED_MAC_ROUTE.slice("runs-on: ${{ ".length);
export const U11_CALLER_CHECK = [
  "        if [ \"${GITHUB_REPOSITORY-}\" = \"modelplan/modelplan\" ] && [ \"${GITHUB_EVENT_NAME-}\" = \"merge_group\" ] && [ \"${GITHUB_ACTOR_ID-}\" = \"11829005\" ] \\",
  "          && [[ \"${GITHUB_REF-}\" =~ ^refs/heads/gh-readonly-queue/main/pr-[0-9]+-[0-9a-f]{40}$ ]] \\",
  "          && [ \"${GITHUB_WORKFLOW_REF-}\" = \"modelplan/modelplan/.github/workflows/u11-native.yml@${GITHUB_REF-}\" ]; then"
];
const U11_ROUTE_IF = "    if: ${{ inputs.task == 'u11-native' && github.event_name == 'merge_group' }}";
const U11_POOL_ENV = "        POOL_STATE: ${{ vars.MAC_NONGUI_POOL_STATE }}";

// Problems with the D575 wiring in trusted-mac.yml: the queue route sits on u11-native alone, u11-native needs u11-route,
// and u11-route runs on hosted Linux, only for the queue leg, reading the pool state only through env.
export function u11QueueRouteProblems(text) {
  const problems = [];
  const jobs = new Map(jobBlocks(text).map((j) => [j.name, j.lines]));
  const routeLines = text.split("\n").filter((l) => l.trim() === TRUSTED_MAC_U11_ROUTE);
  const u11 = jobs.get("u11-native") ?? [];
  const route = jobs.get("u11-route");
  if (routeLines.length !== 1 || !u11.some((l) => l.trim() === TRUSTED_MAC_U11_ROUTE)) problems.push("the D575 queue route belongs to u11-native alone");
  if (!u11.includes("    needs: u11-route")) problems.push("u11-native needs u11-route");
  // macrev2-1534-1: the route job's outputs are read only in the route line, which also requires its success.
  if (text.split("\n").filter((l) => l.includes("needs.u11-route.")).some((l) => l.trim() !== TRUSTED_MAC_U11_ROUTE && l.trim() !== TRUSTED_MAC_U11_TIMEOUT)) problems.push("u11-route outputs are read only by the D575 route and its timeout, with result == 'success'");
  if (!u11.includes("    " + TRUSTED_MAC_U11_TIMEOUT)) problems.push("u11-native's timeout uses the D575 owner predicate (60 owner, 30 otherwise)");
  if (!route) return [...problems, "u11-route job is missing"];
  if (!route.includes(U11_ROUTE_IF)) problems.push("u11-route runs only for the merge-queue u11-native leg");
  if (route.filter((l) => /^    runs-on:/.test(l)).join("\n") !== "    runs-on: ubuntu-24.04") problems.push("u11-route runs on hosted ubuntu-24.04");
  if (!route.includes(U11_POOL_ENV)) problems.push("u11-route reads MAC_NONGUI_POOL_STATE through env");
  // The caller check: exact (case-sensitive) repository, event, actor id, queue ref shape and full caller ref.
  for (const l of U11_CALLER_CHECK) if (!route.includes(l)) problems.push("u11-route verifies the full caller ref case-sensitively: " + l.trim());
  const exprs = route.filter((l) => l.includes("${{"));
  const allowed = new Set([U11_ROUTE_IF, U11_POOL_ENV, "        D575_CANARY: ${{ vars.D575_CANARY }}", "      pool: ${{ steps.pool.outputs.pool }}"]);
  if (exprs.some((l) => !allowed.has(l))) problems.push("u11-route interpolates no other expression");
  if (text.split("\n").filter((l) => l.includes("MAC_NONGUI_POOL_STATE") && !/^\s*#/.test(l)).length !== 1) problems.push("MAC_NONGUI_POOL_STATE is read only by u11-route");
  return problems;
}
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
// The merge gate (owner 2026-12-02). Only merge-gates.yml may name the gates runner, with exactly this line: the owner's
// Linux ARM64 runner by default, GitHub-hosted when vars.MERGE_GATES_RUNNER is "hosted" or the run is not on main's
// definition; a workflow_dispatch with runner_probe=true (D547) takes the owner runner whatever the variable says. issue_comment and workflow_run use the default branch's definition; workflow_dispatch uses its selected ref.
// The evaluator checks out the default branch. The enforced boundary is the runner group, which admits only
// modelplan/modelplan/.github/workflows/merge-gates.yml@refs/heads/main.
export const MERGE_GATES_PATH = ".github/workflows/merge-gates.yml";
export const MERGE_GATES_EXPR = "${{ github.ref == 'refs/heads/main' && (inputs.runner_probe == true || vars.MERGE_GATES_RUNNER != 'hosted') && fromJSON('[\"self-hosted\",\"Linux\",\"ARM64\",\"modelplan-gates\"]') || 'ubuntu-latest' }}";
export const MERGE_GATES_ROUTE = "runs-on: " + MERGE_GATES_EXPR;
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
    if (text.split("\n").filter((l) => l.trim() === MERGE_GATES_ROUTE).length !== 1) problems.push("merge-gates.yml has exactly one gates-runner job");
    if (text.split("\n").filter((l) => /^\s*runs-on:/.test(l)).length !== 1) problems.push("merge-gates.yml has no other runs-on");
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
  if (routes.length !== 1 || routes[0]["runs-on"] !== MERGE_GATES_EXPR) problems.push("merge-gates.yml has exactly one gates-runner job and no other runs-on");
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
// only from events that run main's definition (workflow_run after merge-gates, schedule, workflow_dispatch), on a
// GitHub-hosted runner, with top-level permissions: {}, a credential-less checkout of main, and the author token named
// once, only in the step that runs scripts/auto-merge/arm.mjs.
// Text-only reader of a job's own `if:` (no YAML parser): the key line at 4-space indent plus every deeper-indented
// continuation line, so a folded or literal block (`if: >-`) or a plain multi-line scalar is read whole. Comments, steps
// and other keys end the value; a blank line stays inside a block scalar.
export function jobIfText(lines) {
  const out = [];
  let on = false;
  for (const l of lines) {
    if (/^ {4}if:/.test(l)) { on = true; out.push(l); continue; }
    if (!on) continue;
    if (l.trim() === "" || /^ {5,}\S/.test(l)) { if (!/^\s*#/.test(l)) out.push(l); continue; }
    on = false;
  }
  return out.join("\n");
}
export const AUTO_MERGE_PATH = ".github/workflows/auto-merge-on-approval.yml";
export const AUTO_MERGE_TRIGGERS = Object.freeze(["workflow_run", "schedule", "workflow_dispatch"]);
export const AUTO_MERGE_RUN = "run: node scripts/auto-merge/arm.mjs";
export function autoMergeProblems(text) {
  const problems = [];
  if (onKeys(text).join(",") !== AUTO_MERGE_TRIGGERS.join(",")) problems.push("auto-merge-on-approval.yml may start only from workflow_run, schedule and workflow_dispatch");
  if (!/^ {4}workflows: \[merge-gates\]$/m.test(topLevelBlock(text, "on") ?? "")) problems.push("auto-merge-on-approval.yml's workflow_run follows only merge-gates");
  if (!/^permissions: \{\}$/m.test(text)) problems.push("auto-merge-on-approval.yml needs top-level permissions: {}");
  if (/self-hosted|pull_request_target|^\s+[a-z-]+:\s*write\b/m.test(text)) problems.push("auto-merge-on-approval.yml runs on a hosted runner and asks for no write permission (the author token arms)");
  // The job condition is the main-ref guard: only main's definition, in this repository, with the switch set, after a
  // successful non-queue gate run, and a manual run only by the owner account.
  // Read the parsed job-level if: of the token-bearing job, never the job text (a comment or step name could hold the needles).
  let cond;
  const parsed = parseWorkflowYaml(text);
  if (parsed.error) problems.push("auto-merge-on-approval.yml requires a valid parsed YAML document");
  if (parsed.unavailable || parsed.error) {
    // Same scope as the parsed branch: only the token-bearing job's own job-level if:, never another job's condition.
    const bearing = jobBlocks(text).filter((j) => j.lines.some((l) => !/^\s*#/.test(l) && l.includes("secrets.")));
    if (bearing.length !== 1) problems.push("auto-merge-on-approval.yml has exactly one token-bearing job");
    cond = bearing.length === 1 ? jobIfText(bearing[0].lines) : "";
  }
  else {
    const jobs = parsed.doc?.jobs && typeof parsed.doc.jobs === "object" && !Array.isArray(parsed.doc.jobs) ? Object.values(parsed.doc.jobs) : [];
    const bearing = jobs.filter((job) => job && typeof job === "object" && strings(job).some((s) => s.includes("secrets.")));
    if (bearing.length !== 1) problems.push("auto-merge-on-approval.yml has exactly one token-bearing job");
    cond = bearing.length === 1 && typeof bearing[0].if === "string" ? bearing[0].if : "";
  }
  for (const needle of ["github.repository == 'modelplan/modelplan'", "github.ref == 'refs/heads/main'", "vars.AUTO_MERGE_ON_APPROVAL != 'off'",
    "github.event.workflow_run.conclusion == 'success'", "github.event.workflow_run.event != 'merge_group'", "github.actor_id == '11829005'"])
    if (!cond.includes(needle)) problems.push(`auto-merge-on-approval.yml's job condition must keep ${needle}`);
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
const SOL_SECRET_STEPS = Object.freeze({
  OPENAI_API_KEY: "run: node scripts/pr-review/sol-call.mjs",
  GLM_API_KEY: "run: node scripts/pr-review/sol-call.mjs",
  GLM_BASE_URL: "run: node scripts/pr-review/sol-call.mjs",
  PR_REVIEW_COMMENT_TOKEN: "run: node scripts/pr-review/sol-post.mjs",
});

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

export function prReviewSolProblems(text) {
  const problems = [];
  const keys = onKeys(text);
  if (!/^ {4}workflows: \[ci, mac-compile, review-label\]$/m.test(topLevelBlock(text, "on") ?? "")) problems.push("pr-review-sol.yml's workflow_run follows only ci, mac-compile and review-label");
  if (keys.join(",") !== PR_REVIEW_SOL_TRIGGERS.join(",")) problems.push("pr-review-sol.yml may start only from workflow_run and workflow_dispatch");
  if (!/^permissions: \{\}$/m.test(text)) problems.push("pr-review-sol.yml needs top-level permissions: {}");
  if (/self-hosted|pull_request_target/.test(text)) problems.push("pr-review-sol.yml runs only on GitHub-hosted runners");
  if (/^\s+[a-z-]+:\s*write\b/m.test(text)) problems.push("pr-review-sol.yml asks for no write permission (the comment token posts)");
  const checkouts = (text.match(/uses: actions\/checkout@/g) ?? []).length;
  if (!checkouts || checkouts !== (text.match(/^\s+persist-credentials: false$/gm) ?? []).length) problems.push("every pr-review-sol.yml checkout must set persist-credentials: false");
  if (checkouts !== (text.match(/^\s+ref: main$/gm) ?? []).length || /^\s+ref: (?!main$)/m.test(text)) problems.push("pr-review-sol.yml checks out main only");
  const named = [...text.matchAll(/\bsecrets\.([A-Za-z0-9_]+)/g)].map((m) => m[1]);
  if (named.length !== Object.keys(SOL_SECRET_STEPS).length || Object.keys(SOL_SECRET_STEPS).some((s) => named.filter((x) => x === s).length !== 1)) problems.push(`pr-review-sol.yml names exactly ${Object.keys(SOL_SECRET_STEPS).join(", ")}, once each`);
  const steps = jobBlocks(text).flatMap((j) => stepBlocks(j.lines));
  for (const [secret, run] of Object.entries(SOL_SECRET_STEPS)) {
    const holders = steps.filter((s) => s.some((l) => l.includes(`secrets.${secret}`)));
    if (holders.length !== 1 || holders[0].filter((l) => /^\s+run:/.test(l)).map((l) => l.trim()).join("\n") !== run)
      problems.push(`secrets.${secret} must be used only by the step that runs ${run.slice(5)}`);
  }
  return problems;
}

// The Mac compile check (owner 2026-11-15). Only mac-compile.yml may name the compile runners, with exactly this line,
// in one job whose condition is exactly MAC_COMPILE_IF. It may start only from workflow_run (after the trigger
// workflow) or workflow_dispatch, which both run main's definition: a pull_request run would execute the PR's own
// copy, so a fork could drop the condition. Read-only token except one statuses: write job that checks nothing
// out, no secrets, no persisted checkout credentials. The trigger workflow runs on pull_request with no permissions,
// no checkout and no actions. The enforced boundary is the modelplan-compile runner group, restricted to
// mac-compile.yml@refs/heads/main.
export const MAC_COMPILE_PATH = ".github/workflows/mac-compile.yml";
export const REVIEW_LABEL_PATH = ".github/workflows/review-label.yml";
export const MAC_COMPILE_TRIGGER_PATH = ".github/workflows/mac-compile-trigger.yml";
export const MAC_COMPILE_ROUTE = "runs-on: [self-hosted, macOS, ARM64, modelplan-compile]";
export const MAC_COMPILE_GATE = "github.repository == 'modelplan/modelplan' && github.ref == 'refs/heads/main' && ((github.event_name == 'workflow_run' && github.event.workflow_run.event == 'pull_request' && github.event.workflow_run.conclusion == 'success' && github.event.workflow_run.head_repository.full_name == github.repository && github.event.workflow_run.pull_requests[0].number) || (github.event_name == 'workflow_dispatch' && github.actor_id == '11829005'))";
export const MAC_COMPILE_IF = `if: \${{ needs.plan.outputs.run == 'true' && needs.plan.outputs.pool == 'owner' && ${MAC_COMPILE_GATE} }}`;
// D486 (owner 2026-11-28): the hosted overflow pool. One job, compile-hosted, on exactly this GitHub-hosted route, under
// the same gate with pool hosted, read-only like the owner job. The plan job sets pool (owner for every workflow_run).
export const MAC_COMPILE_HOSTED_ROUTE = "runs-on: macos-15";
export const MAC_COMPILE_HOSTED_IF = `if: \${{ needs.plan.outputs.run == 'true' && needs.plan.outputs.pool == 'hosted' && ${MAC_COMPILE_GATE} }}`;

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

export function macCompileProblems(text) {
  const problems = [];
  const keys = onKeys(text);
  if (keys.join(",") !== "workflow_run,workflow_dispatch") problems.push("mac-compile.yml may start only from workflow_run and workflow_dispatch");
  if (!/^ {4}workflows: \[mac-compile trigger\]$/m.test(topLevelBlock(text, "on") ?? "")) problems.push("mac-compile.yml's workflow_run must follow only the mac-compile trigger workflow");
  if (significant(topLevelBlock(text, "permissions")) !== "permissions:\n  contents: read") problems.push("mac-compile.yml needs top-level permissions: contents: read");
  if (/\bsecrets\./.test(text)) problems.push("mac-compile.yml may not use secrets");
  const checkouts = (text.match(/uses: actions\/checkout@/g) ?? []).length;
  if (checkouts !== (text.match(/^\s+persist-credentials: false$/gm) ?? []).length) problems.push("every mac-compile.yml checkout must set persist-credentials: false");
  const jobs = jobBlocks(text);
  const writes = text.split("\n").filter((l) => !/^\s*#/.test(l) && /:\s*write\b/.test(l));
  const writer = jobs.filter((j) => j.lines.some((l) => /:\s*write\b/.test(l)));
  if (writes.some((l) => l !== "      statuses: write") || writes.length > 1) problems.push("mac-compile.yml may ask only for statuses: write, in one job");
  else if (writer.length === 1 && writer[0].lines.some((l) => l.trim() === MAC_COMPILE_ROUTE || /^\s*(?:-\s*)?(?:uses|working-directory):/.test(l)))
    problems.push("the statuses: write job may not check out or run repository code, nor run on the compile runners");
  const routed = jobs.filter((j) => j.lines.some((l) => l.trim() === MAC_COMPILE_ROUTE));
  if (routed.length !== 1 || text.split("\n").filter((l) => l.trim() === MAC_COMPILE_ROUTE).length !== 1) problems.push("mac-compile.yml has exactly one compile-runner job");
  else if (routed[0].lines.filter((l) => /^    if:/.test(l)).join("\n") !== "    " + MAC_COMPILE_IF) problems.push("the compile-runner job's condition must be exactly MAC_COMPILE_IF");
  const hosted = jobs.filter((j) => j.name === "compile-hosted");
  const otherMac = jobs.filter((j) => j.name !== "compile-hosted" && j.lines.some((l) => /^    runs-on:.*macos/i.test(l) && l.trim() !== MAC_COMPILE_ROUTE));
  if (hosted.length !== 1 || otherMac.length) problems.push("mac-compile.yml has exactly one hosted compile job, compile-hosted");
  else {
    const h = hosted[0].lines;
    if (h.filter((l) => /^    runs-on:/.test(l)).map((l) => l.trim()).join("\n") !== MAC_COMPILE_HOSTED_ROUTE) problems.push("compile-hosted runs exactly on " + MAC_COMPILE_HOSTED_ROUTE);
    if (h.filter((l) => /^    if:/.test(l)).join("\n") !== "    " + MAC_COMPILE_HOSTED_IF) problems.push("compile-hosted's condition must be exactly MAC_COMPILE_HOSTED_IF");
    if (!h.some((l) => l === "    permissions:") || !h.some((l) => l === "      contents: read")) problems.push("compile-hosted needs job permissions: contents: read");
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
      if (path !== MERGE_GATES_PATH && /^modelplan-gates$/i.test(label.trim())) problems.push(`job ${name}: gates runner label outside merge-gates.yml`);
      if (!label.includes("${{")) continue;
      if (path === RUNNER_SMOKE_PATH && label === "${{ inputs.label }}") continue;   // the smoke route itself
      if (path === MERGE_GATES_PATH && label === MERGE_GATES_EXPR) continue;          // the gates route itself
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
        if (path !== MERGE_GATES_PATH && flat.some((v) => /^modelplan-gates$/i.test(v.trim()))) problems.push(`job ${name}: gates runner label outside merge-gates.yml`);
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

export function macCompileTriggerProblems(text) {
  const problems = [];
  if (onKeys(text).join(",") !== "pull_request") problems.push("mac-compile-trigger.yml may start only from pull_request");
  if (!/^permissions: \{\}$/m.test(text)) problems.push("mac-compile-trigger.yml needs top-level permissions: {}");
  if (/^\s*(?:-\s*)?(?:uses|permissions):/m.test(text.replace(/^permissions: \{\}$/m, ""))) problems.push("mac-compile-trigger.yml may not use actions or ask for permissions");
  if (/\bsecrets\./.test(text)) problems.push("mac-compile-trigger.yml may not use secrets");
  return problems;
}

// review-label.yml: the no-op trigger of pr-review-sol.yml for the review:gpt label (same shape as the compile trigger).
export function reviewLabelProblems(text) {
  const problems = [];
  if (onKeys(text).join(",") !== "pull_request") problems.push("review-label.yml may start only from pull_request");
  if (!/^permissions: \{\}$/m.test(text)) problems.push("review-label.yml needs top-level permissions: {}");
  if (/^\s*(?:-\s*)?(?:uses|permissions):/m.test(text.replace(/^permissions: \{\}$/m, ""))) problems.push("review-label.yml may not use actions or ask for permissions");
  if (/\bsecrets\./.test(text)) problems.push("review-label.yml may not use secrets");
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
  if (path !== PR_REVIEW_PATH && /modelplan-review/i.test(line)) problems.add("review runner label outside pr-review.yml");
  // Runner labels match case-insensitively on GitHub, so every label guard does too.
  if (path !== RUNNER_SMOKE_PATH && /\bsmoke-arm64-\d+\b/i.test(line)) problems.add("smoke runner label outside runner-smoke.yml");
  if (path !== MAC_COMPILE_PATH && /modelplan-compile\b/i.test(line)) problems.add("compile runner label outside mac-compile.yml");
  if (path !== MERGE_GATES_PATH && !/^#/.test(line) && /^(?:runs-on:|-)\s*.*\bmodelplan-gates\b/i.test(line)) problems.add("gates runner label outside merge-gates.yml");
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

export function workflowProblems(text, path = "") {
  const problems = new Set();
  const check = (raw) => {
    if (path === ".github/workflows/trusted-mac.yml" && raw.trim() === TRUSTED_MAC_ROUTE) return;
    if (path === ".github/workflows/trusted-mac.yml" && raw.trim() === TRUSTED_MAC_U11_ROUTE) return;
    if (path === ".github/workflows/trusted-mac.yml" && raw.trim() === TRUSTED_MAC_U11_TIMEOUT) return;
    if (path === PR_REVIEW_PATH && raw.trim() === PR_REVIEW_ROUTE) return;
    if (path === MERGE_GATES_PATH && raw.trim() === MERGE_GATES_ROUTE) return;
    if (path === MAC_COMPILE_PATH && raw.trim() === MAC_COMPILE_ROUTE) return;
    if (path === RUNNER_SMOKE_PATH && raw.trim() === RUNNER_SMOKE_ROUTE) return;
    lineProblems(raw, problems, path);
  };
  if (path === PR_REVIEW_PATH) for (const p of prReviewProblems(text)) problems.add(p);
  if (path === MERGE_GATES_PATH) for (const p of mergeGatesProblems(text)) problems.add(p);
  if (path === PR_REVIEW_SOL_PATH) for (const p of prReviewSolProblems(text)) problems.add(p);
  if (path === MAC_COMPILE_PATH) for (const p of macCompileProblems(text)) problems.add(p);
  if (path === RUNNER_SMOKE_PATH) for (const p of runnerSmokeProblems(text)) problems.add(p);
  if (path === REVIEW_LABEL_PATH) for (const p of reviewLabelProblems(text)) problems.add(p);
  if (path === MAC_COMPILE_TRIGGER_PATH) for (const p of macCompileTriggerProblems(text)) problems.add(p);
  if (path === AUTO_MERGE_PATH) for (const p of autoMergeProblems(text)) problems.add(p);
  // The D575 wiring is checked wherever trusted-mac.yml has a u11-native job or names the queue route or the pool state.
  if (path === ".github/workflows/trusted-mac.yml" && (/^  u11-native:\s*$/m.test(text) || text.includes(TRUSTED_MAC_U11_ROUTE) || text.includes("MAC_NONGUI_POOL_STATE")))
    for (const p of u11QueueRouteProblems(text)) problems.add(p);
  if (path !== ".github/workflows/trusted-mac.yml" && text.includes("MAC_GUI_LEND")) problems.add("GUI lending switch outside trusted-mac.yml");
  for (const raw of text.split("\n")) check(raw);
  // A runner label chosen at run time from an input or variable could name the smoke label from any workflow.
  if (path !== ".github/workflows/trusted-mac.yml") for (const route of runsOnBlocks(text)) {
    if (path === RUNNER_SMOKE_PATH && route === RUNNER_SMOKE_ROUTE) continue;
    if (path === MERGE_GATES_PATH && route === MERGE_GATES_ROUTE) continue;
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

// GUI lending (owner D94, 2026-11-09). Every non-GUI job of trusted-mac.yml starts with exactly this
// step. It refuses any runner whose name contains "gui", with one exception: the runner named exactly
// modelplan-mac-gui-2 while the repository variable MAC_GUI_LEND is "enabled" (the coordinator also adds
// modelplan-mac-nongui to it only then). The V1 verification host modelplan-mac-arm64-1 is refused by
// name, whatever the switch says. The step is compared line for line, so a looser pattern (a wildcard
// exception, a default value, a missing V1 refusal, a switch read from anywhere but vars) fails.
export const NONGUI_JOBS = ["native-headless", "transport", "sequences", "u11-native", "probe"];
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

export function macConcurrencyProblems(text) {
  const problems = [];
  const on = topLevelBlock(text, "on");
  if (!on || !/\b(pull_request|push)\b/.test(on) || !runsMacos(text)) return problems;
  const conc = topLevelBlock(text, "concurrency");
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
// !github.event.pull_request.draft`, a dispatch-only if, or a matrix that collapses to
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
    const job = /^  ([A-Za-z][\w-]*):\s*$/.exec(line);      // exactly 2-space indent: a job name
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
  return lines.some((l) => l.includes(STANDARD_GUARD))                              // the standard guard, also inside a larger conjunction
    || lines.some((l) => l.includes(DISPATCH_OR_NOT_DRAFT))                         // dispatch-or-ready (u14-macos shape)
    // a matrix collapse is a draft guard only when the DRAFT branch is ubuntu-only
    // (macrevb-579-3: a collapse whose both branches contain macOS runs macOS on drafts)
    || lines.some((l) => /^\s*os:[^\n]*github\.event\.pull_request\.draft[^\n]*&&\s*(?:fromJSON\(\s*)?'\["ubuntu-latest"\]'/i.test(l))
    || lines.some((l) => DISPATCH_ONLY_IF.test(l));                                  // dispatch-only job
}

export function draftGuardProblems(text) {
  const problems = [];
  const on = topLevelBlock(text, "on");
  if (!on || !/\bpull_request\b/.test(on) || !runsMacos(text)) return problems;
  if (!/\bworkflow_dispatch:/.test(on)) {
    problems.push("workflow_dispatch missing: without the manual trigger a lane cannot request Mac CI for a draft head");
  }
  for (const job of jobBlocks(text)) {
    if (!jobRunsMacos(job.lines)) continue;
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
