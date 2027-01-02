// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { reviewerCredentialProblems, TRAIN_MAC_CLAUSE, TRAIN_CONCURRENCY, TRAIN_ON, MERGE_GATES_PATH, mergeGatesProblems, ALLOWED_ROUTES, GUI_LEND_GUARD, MAC_COMPILE_IF, MAC_COMPILE_PATH, MAC_COMPILE_ROUTE, MAC_PR_PATH, MAC_PR_JOB_PATH, MAC_PR_PLAN_IF, macPrProblems, NONGUI_JOBS, RUNNER_SMOKE_IF, RUNNER_SMOKE_PATH, RUNNER_SMOKE_ROUTE, runnerSmokeProblems, TRUSTED_MAC_ROUTE, draftGuardProblems, guiGuardProblems, isWorkflowFile, macCompileProblems, macConcurrencyProblems, macPathGateProblems, nonPrFilterProblems, parseWorkflowYaml, prCancelProblems, runnerSmokeNameLeakProblems, workflowProblems, macCompileAppProblems } from "../workflow-policy.mjs";
import { stepRunHash, stepTimeoutProblems, stepsNeedingTimeout } from "../workflow-policy.mjs";
import { AUTO_MERGE_PATH, GATES_APP_SECRETS, jobIfText } from "../workflow-policy.mjs";
import { MACOS_RELEASE_PATH, PINNED_STEPS, RELEASE_ENVIRONMENTS, macosReleaseProblems, DESKTOP_PATH, desktopOwnerTestProblems } from "../workflow-policy.mjs";
import { trainOkProblems } from "../workflow-policy.mjs";
import { latestPerSha } from "../train/train.mjs";
import { NATIVE_HEADLESS_ROUTE, TRAIN_FALLBACK_IF, TRAIN_FALLBACK_ROUTE, TRUSTED_MAC_PATH, trainFallbackProblems, trustedMacCaptureProblems, trustedMacPinProblems } from "../workflow-policy.mjs";
import { compileResult } from "../mac-compile/result.mjs";
import { compileRunProblem, GATES_APP_BOT } from "../pr-review/sol.mjs";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { FALLBACK_LEGS } from "../train/fallback.mjs";
import { SHARED_MAC_LEGS } from "../train/shared-mac.mjs";
import { PUSH_SKIP } from "../merge-gates/hosted.mjs";
import { WEBKIT_SHARDS } from "../merge-gates/queue-mac.mjs";
import { prGuiState, SUCCESS } from "../merge-gates/rules.mjs";

// #3368: a test that reads product files. These run also when a pull request leaves the rest of this file out.
const product = { test: (title, ...rest) => test(`reads product files: ${title}`, ...rest) };

// PyYAML is optional locally and on hosted images; repo-checks installs it and sets MODELPLAN_REQUIRE_YAML=1, where an
// unavailable parser is itself a failure. The structural (parsed) assertions run only when it is present.
const HAVE_YAML = !parseWorkflowYaml("a: 1").unavailable;

function reportYaml(file) {
  const text = fs.readFileSync(new URL("../../.github/" + file, import.meta.url), "utf8");
  const parsed = parseWorkflowYaml(text);
  assert.ok(parsed.doc, parsed.error);
  return parsed.doc;
}

product.test("the feedback form accepts every field in the Swift feedback link", { skip: !HAVE_YAML }, () => {
  const swift = fs.readFileSync(new URL("../../desktop/native/ModelPlanSettings/Sources/ModelPlanSettings/FeedbackIssue.swift", import.meta.url), "utf8");
  const template = swift.match(/static let template = "([^"]+)"/)[1];
  assert.equal(template, "beta-feedback.yml");
  const form = reportYaml("ISSUE_TEMPLATE/" + template);
  const fields = Array.from(swift.matchAll(/Field\(name: "([^"]+)"/g), match => match[1]);
  assert.deepEqual(fields, ["title", "app", "cli", "macos", "readers", "what-happened", "diagnostics"]);
  for (const field of fields.slice(1)) {
    assert.ok(form.body.some(item => item.id === field), field);
  }
  assert.deepEqual(form.body.filter(item => item.validations?.required).map(item => item.id), ["area", "what-happened"]);
  assert.match(form.body.find(item => item.id === "agent").attributes.label, /Plugin or Skill and version .*插件.*版本/);
  assert.deepEqual(form.labels, ["user-report", "bug"]);
  assert.deepEqual(reportYaml("ISSUE_TEMPLATE/data-problem.yml").labels, ["user-report", "data", "area:data"]);
  assert.deepEqual(reportYaml("ISSUE_TEMPLATE/feature.yml").labels, ["user-report", "enhancement"]);
});

test("train perf retries a reset during npm ci once and fails closed otherwise", { skip: !HAVE_YAML }, (t) => {
  const workflow = parseWorkflowYaml(fs.readFileSync(new URL(TRUSTED_MAC_PATH, new URL("../../", import.meta.url)), "utf8"));
  const step = workflow.doc.jobs.perf.steps.find((item) => item.name === "Build the official cockpit and its pins");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "train-perf-install-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, "perf-isolated"));
  fs.writeFileSync(path.join(dir, "npm"), String.raw`#!/bin/bash
printf '%s\n' "$*" >> "$CALLS"
if [ "$1" = ci ] && [ ! -f "$CALLS.first" ]; then
  touch "$CALLS.first"
  echo "npm error code $FIRST_ERROR" >&2
  exit 1
fi
if [ "$1" = ci ] && [ -n "$SECOND_ERROR" ]; then
  echo "npm error code $SECOND_ERROR" >&2
  exit 17
fi
`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, "python3"), '#!/bin/bash\nprintf "%s\\n" "$*" >> "$CALLS"\n', { mode: 0o755 });
  const install = "ci --prefix desktop/cockpit --ignore-scripts";
  const build = ["run build --prefix desktop/cockpit", "run build:official --prefix desktop/cockpit",
    "desktop/native/ModelPlanCockpitWeb/check-bundle-pins.py"];
  for (const { first, second, status, expected } of [
    { first: "ECONNRESET", second: "", status: 0, expected: [install, install, ...build] },
    { first: "ECONNRESET", second: "ECONNRESET", status: 17, expected: [install, install] },
    { first: "EUSAGE", second: "", status: 1, expected: [install] },
  ]) {
    const calls = path.join(dir, `calls-${first}-${second}`);
    const result = spawnSync("bash", ["--noprofile", "--norc", "-e", "-o", "pipefail", "-c", step.run], {
      cwd: dir, encoding: "utf8",
      env: { PATH: `${dir}:${process.env.PATH}`, RUNNER_TEMP: dir, CALLS: calls, FIRST_ERROR: first, SECOND_ERROR: second },
    });
    assert.equal(result.status, status, result.stdout + result.stderr);
    assert.deepEqual(fs.readFileSync(calls, "utf8").trim().split("\n"), expected);
  }
});

test("trusted Mac route is confined to the reviewed reusable workflow path", () => {
  const text = `jobs:\n  check:\n    ${TRUSTED_MAC_ROUTE}\n`;
  assert.deepEqual(workflowProblems(text, ".github/workflows/trusted-mac.yml"), []);
  assert.ok(workflowProblems(text, ".github/workflows/attacker.yml").length > 0);
  assert.ok(workflowProblems(text.replace("github.actor_id == '11829005'", "true"), ".github/workflows/trusted-mac.yml").length > 0);
  assert.ok(workflowProblems(text.replace("github.event.pull_request.head.repo.full_name == github.repository", "true"), ".github/workflows/trusted-mac.yml").length > 0);
  assert.ok(workflowProblems(text.replace("inputs.os == 'macos-latest'", "true"), ".github/workflows/trusted-mac.yml").length > 0);
});

const GUARD = "vars.MAC_CI_RUNNER == 'self-hosted' && github.event_name != 'pull_request_target' && (github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository)";
const ROUTED = "jobs:\n" + [...ALLOWED_ROUTES].map((r, i) => `  j${i}:\n    ${r}\n`).join("");

test("accepts hosted runners and ordinary pull_request triggers", () => {
  assert.deepEqual(workflowProblems("on: pull_request\njobs:\n  a:\n    runs-on: macos-latest\n"), []);
  assert.deepEqual(workflowProblems("on:\n  push:\n  pull_request:\njobs:\n  a:\n    runs-on: ubuntu-latest\n"), []);
  assert.ok(workflowProblems(`runs-on: \${{ (${GUARD}) && fromJSON('["self-hosted","macOS","ARM64","modelplan-mac"]') || 'macos-latest' }}`).length > 0);
});

test("#2541: no workflow of this repository names pull_request_target, the lander included", () => {
  const rejected = "non-canonical self-hosted route or pull_request_target";
  const dir = new URL("../../.github/workflows/", import.meta.url);
  const files = fs.readdirSync(dir).filter((f) => isWorkflowFile(`.github/workflows/${f}`));
  assert.ok(files.includes("auto-merge-on-approval.yml"));
  for (const f of files) {
    const path = `.github/workflows/${f}`, text = fs.readFileSync(new URL(f, dir), "utf8");
    const on = parseWorkflowYaml(text).doc?.on;
    assert.ok(on, path);
    assert.ok(!(typeof on === "string" ? [on] : Array.isArray(on) ? on : Object.keys(on)).includes("pull_request_target"), path);
  }
  const lander = ".github/workflows/auto-merge-on-approval.yml", text = fs.readFileSync(new URL("auto-merge-on-approval.yml", dir), "utf8");
  const widened = text.replace("  schedule:\n", "  pull_request_target:\n    types: [ready_for_review, unlabeled]\n  schedule:\n");
  assert.notEqual(widened, text);
  assert.ok(workflowProblems(widened, lander).includes(rejected));
});

test("rejects pull_request_target in every YAML form", () => {
  for (const on of ["on: pull_request_target", "on:\n  pull_request_target:", "on: { pull_request_target: {} }",
    "on: [push, pull_request_target]", "on:\n  - pull_request_target"]) {
    assert.ok(workflowProblems(on + "\njobs:\n  a:\n    runs-on: ubuntu-latest\n").includes("non-canonical self-hosted route or pull_request_target"), on);
  }
});

test("rejects unguarded self-hosted selection even with guard strings in a comment", () => {
  const sneaky = `jobs:\n  a:\n    runs-on: [self-hosted, macOS, ARM64, modelplan-mac] # ${GUARD} github.event.pull_request.head.repo.full_name == github.repository\n`;
  assert.ok(workflowProblems(sneaky).includes("non-canonical self-hosted route or pull_request_target"));
});

test("rejects private labels, literal or dynamically constructed", () => {
  assert.ok(workflowProblems("jobs:\n  a:\n    runs-on: modelplans-publish\n").includes("private runner label"));
  assert.ok(workflowProblems("jobs:\n  a:\n    runs-on: ${{ format('{0}{1}', 'modelplans-', 'publish') }}\n").includes("dynamically constructed runner label"));
  assert.ok(workflowProblems("jobs:\n  a:\n    runs-on: ${{ join(fromJSON('[\"modelplans\",\"ci\"]'), '-') }}\n").includes("dynamically constructed runner label"));
});

test("rejects guard look-alikes: branch filters, OR-bypass, quoted keys", () => {
  const bad = [
    `on: { pull_request_target: { types: [opened], branches: [main, "github.event_name != 'pull_request_target'"] } }`,
    `on:\n  "pull_request_target":`,
    `jobs:\n  a:\n    runs-on: \${{ (${GUARD} || true) && fromJSON('["self-hosted","macOS","ARM64","modelplan-mac"]') || 'macos-latest' }}`,
  ];
  for (const t of bad) assert.ok(workflowProblems(t).includes("non-canonical self-hosted route or pull_request_target"), t);
});

test("rejects escaped spellings that a YAML parser decodes to the forbidden names", () => {
  for (const t of [
    'on:\n  "pull_request_tar\\u0067et":',
    'on:\n  "pull_request\\x5ftarget":',
    'on:\n  "pull_request_\\\n    target":',
    'jobs:\n  a:\n    runs-on: "self\\u002dhosted"',
    'jobs:\n  a:\n    runs-on: "modelplans\\u002dci"',
  ]) assert.ok(workflowProblems(t).length > 0, t);
});

test("ordinary shell and regex backslashes stay legal", () => {
  const run = 'jobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: |\n          go build -ldflags "-s -w" \\\n            ./cmd\n          python3 -c \'import re; re.findall(r"\\d+", "v1")\'\n';
  assert.deepEqual(workflowProblems(run), []);
});

test("both workflow extensions are checked", () => {
  assert.ok(isWorkflowFile(".github/workflows/ci.yml"));
  assert.ok(isWorkflowFile(".github/workflows/ci.yaml"));
  assert.ok(!isWorkflowFile(".github/workflows/nested/ci.yml"));
  assert.ok(!isWorkflowFile(".github/workflows/README.md"));
});

product.test("composite action run steps have a shell and use runner schema keys", { skip: !HAVE_YAML }, () => {
  // https://github.com/actions/runner/blob/main/src/Runner.Worker/action_yaml.json#L120-L138
  const runKeys = new Set(["name", "id", "if", "run", "env", "continue-on-error", "working-directory", "shell"]);
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const files = spawnSync("git", ["ls-files", "-z", "--", ":(glob)**/action.yml", ":(glob)**/action.yaml"], {
    cwd: root, encoding: "utf8",
  });
  assert.equal(files.status, 0, files.error?.message ?? files.stderr);
  const problems = [];
  for (const file of files.stdout.split("\0").filter(Boolean)) {
    const parsed = parseWorkflowYaml(fs.readFileSync(path.join(root, file), "utf8"));
    assert.ok(parsed.doc, `${file}: ${parsed.error ?? "expected action metadata"}`);
    const { runs } = parsed.doc;
    if (runs?.using?.toLowerCase() !== "composite") continue;
    assert.ok(Array.isArray(runs.steps), `${file}: expected composite steps`);
    for (const [index, step] of runs.steps.entries()) {
      if (!Object.hasOwn(step, "run")) continue;
      const label = `${file}: step ${index + 1}${step.name ? ` (${step.name})` : ""}`;
      if (typeof step.shell !== "string" || !step.shell.trim()) problems.push(`${label}: missing or empty shell`);
      for (const key of Object.keys(step)) {
        if (!runKeys.has(key)) problems.push(`${label}: unexpected key ${key}`);
      }
    }
  }
  assert.deepEqual(problems, []);
});

test("macOS workflows on pull_request/push cancel superseded PR heads but never main or release runs", () => {
  const group = "concurrency:\n  group: dist-${{ github.event.pull_request.number && format('pr-{0}', github.event.pull_request.number) || github.run_id }}\n";
  // compliant: PR heads share the pr-N group and cancel the superseded run
  assert.deepEqual(macConcurrencyProblems(`on:\n  pull_request:\n  push:\n${group}  cancel-in-progress: \${{ github.event_name == 'pull_request' }}\njobs:\n  a:\n    runs-on: macos-latest\n`), []);
  // matrix os and trusted-mac callers count as macOS starters
  assert.deepEqual(macConcurrencyProblems(`on: pull_request\n${group}  cancel-in-progress: \${{ github.event_name == 'pull_request' }}\njobs:\n  a:\n    runs-on: \${{ matrix.os }}\n    strategy:\n      matrix:\n        os: [ubuntu-latest, macos-latest]\n`), []);
  assert.deepEqual(macConcurrencyProblems(`on: pull_request\n${group}  cancel-in-progress: \${{ github.event_name == 'pull_request' }}\njobs:\n  a:\n    uses: modelplan/modelplan/.github/workflows/trusted-mac.yml@8a22050adc0cbcc85e4159e54cbd50647245b6c0\n`), []);
  // violations: no group at all, the queueing literal false, the cancelling literal true (either group
  // shape — a ref group cancels main runs; a sha group collides with a same-commit dispatch), and a
  // group without the unique run-id fallback
  for (const bad of ["on:\n  pull_request:\n  push:\njobs:\n  a:\n    runs-on: macos-latest\n",
                     `on:\n  pull_request:\n  push:\n${group}  cancel-in-progress: false\njobs:\n  a:\n    runs-on: macos-latest\n`,
                     `on:\n  pull_request:\n  push:\n${group}  cancel-in-progress: true\njobs:\n  a:\n    runs-on: macos-latest\n`,
                     "on:\n  pull_request:\n  push:\nconcurrency:\n  group: dist-${{ github.event.pull_request.number || github.sha }}\n  cancel-in-progress: true\njobs:\n  a:\n    runs-on: macos-latest\n",
                     "on:\n  pull_request:\n  push:\nconcurrency:\n  group: dist-${{ github.event.pull_request.number || github.ref }}\n  cancel-in-progress: \${{ github.event_name == 'pull_request' }}\njobs:\n  a:\n    runs-on: macos-latest\n"]) {
    assert.ok(macConcurrencyProblems(bad).length > 0, bad);
  }
});

test("a branch dispatch may dedupe per branch, but main, release and tag runs stay unique", () => {
  const D = "github.event_name == 'workflow_dispatch' && github.ref_type == 'branch' && github.ref != 'refs/heads/main' && !startsWith(github.ref, 'refs/heads/release')";
  const wf = (g, c) => `on:\n  pull_request:\n  push:\n  workflow_dispatch:\nconcurrency:\n  group: dist-\${{ ${g} }}\n  cancel-in-progress: \${{ ${c} }}\njobs:\n  a:\n    runs-on: macos-latest\n`;
  const pr = "github.event.pull_request.number && format('pr-{0}', github.event.pull_request.number)";
  assert.deepEqual(macConcurrencyProblems(wf(`${pr} || (${D} && format('dispatch-{0}', github.ref)) || github.run_id`, `github.event_name == 'pull_request' || (${D})`)), []);
  // a dedupe that would also cancel main/tag dispatches is rejected
  const loose = "github.event_name == 'workflow_dispatch'";
  assert.ok(macConcurrencyProblems(wf(`${pr} || (${D} && format('dispatch-{0}', github.ref)) || github.run_id`, `github.event_name == 'pull_request' || (${loose})`)).length > 0);
  assert.ok(macConcurrencyProblems(wf(`${pr} || (${loose} && format('dispatch-{0}', github.ref)) || github.run_id`, `github.event_name == 'pull_request' || (${D})`)).length > 0);
});

test("non-macOS and non-PR/push workflows are outside the concurrency rule", () => {
  assert.deepEqual(macConcurrencyProblems("on:\n  pull_request:\n  push:\njobs:\n  a:\n    runs-on: ubuntu-latest\n"), []);
  assert.deepEqual(macConcurrencyProblems("on:\n  workflow_dispatch:\njobs:\n  a:\n    runs-on: macos-latest\n"), []);
});

test("every macOS-running workflow in this repository carries the concurrency group", () => {
  const dir = new URL("../../.github/workflows/", import.meta.url);
  for (const f of fs.readdirSync(dir)) {
    if (!/\.(ya?ml)$/.test(f)) continue;
    const text = fs.readFileSync(new URL(f, dir), "utf8");
    assert.deepEqual(macConcurrencyProblems(text, `.github/workflows/${f}`), [], f);
  }
});

test("#2204: repo checks queues follow-up PR events without cancelling the pending notices skip", () => {
  const path = ".github/workflows/repo-checks.yml";
  const text = fs.readFileSync(new URL("../../" + path, import.meta.url), "utf8");
  assert.match(text, /^  queue: max$/m);
  assert.deepEqual(macConcurrencyProblems(text, path), []);
  // #2740: a later run reads the finished run of an earlier one, so every PR event stays subscribed and queued.
  assert.match(text, /^    types: \[opened, synchronize, reopened, ready_for_review, edited, labeled, unlabeled\]$/m);
  for (const changed of [
    text.replace("  queue: max\n", ""),
    text.replace("cancel-in-progress: false", "cancel-in-progress: ${{ github.event_name == 'pull_request' }}"),
    text.replace("|| github.run_id", "|| github.sha"),
    // #3368: a group per pull request makes a new commit wait behind the checks of its old ones.
    text.replace("format('pr-{0}-{1}', github.event.pull_request.number, github.event.pull_request.head.sha)", "format('pr-{0}', github.event.pull_request.number)"),
  ]) {
    assert.notEqual(changed, text);
    assert.ok(macConcurrencyProblems(changed, path).length > 0);
  }
  assert.ok(macConcurrencyProblems(text, ".github/workflows/other.yml").length > 0);
});

test("macOS jobs on pull_request are draft-guarded (or dispatch-only) and the workflow keeps workflow_dispatch", () => {
  const on = "on:\n  pull_request:\n  push:\n  workflow_dispatch:\n";
  const guarded = (job) => `on:\n  pull_request:\n  push:\n  workflow_dispatch:\njobs:\n${job}`;
  // compliant: the standard guard
  assert.deepEqual(draftGuardProblems(guarded("  a:\n    if: github.event_name != 'pull_request' || !github.event.pull_request.draft\n    runs-on: macos-latest\n")), []);
  // compliant: dispatch-only job, and a matrix that collapses to ubuntu on drafts
  assert.deepEqual(draftGuardProblems(guarded("  a:\n    if: github.event_name == 'workflow_dispatch'\n    runs-on: macos-latest\n")), []);
  assert.deepEqual(draftGuardProblems(guarded("  a:\n    strategy:\n      matrix:\n        os: ${{ fromJSON(github.event_name == 'pull_request' && github.event.pull_request.draft && '[\"ubuntu-latest\"]' || '[\"ubuntu-latest\",\"macos-latest\"]') }}\n    runs-on: ${{ matrix.os }}\n")), []);
  // violations: an unguarded macOS job, and a missing workflow_dispatch trigger
  assert.ok(draftGuardProblems(guarded("  a:\n    runs-on: macos-latest\n")).some((p) => p.includes("macOS job a")), "unguarded job");
  assert.ok(draftGuardProblems("on:\n  pull_request:\n  push:\njobs:\n  a:\n    if: github.event_name != 'pull_request' || !github.event.pull_request.draft\n    runs-on: macos-latest\n").some((p) => p.includes("workflow_dispatch missing")), "missing dispatch trigger");
  // ubuntu-only and workflow_call-only workflows are outside the rule
  assert.deepEqual(draftGuardProblems("on:\n  pull_request:\njobs:\n  a:\n    runs-on: ubuntu-latest\n"), []);
  assert.deepEqual(draftGuardProblems("on:\n  workflow_call:\njobs:\n  a:\n    runs-on: macos-latest\n"), []);
});

test("#3478: a job-level PR exclusion covers drafts only when it is required", () => {
  const check = (condition) => draftGuardProblems(
    `on:
  pull_request:
  workflow_dispatch:
jobs:
  mac:
    if: ${condition}
    runs-on: macos-latest
`);
  const exclude = "github.event_name != 'pull_request'";
  assert.deepEqual(check(exclude), []);
  assert.deepEqual(check(`\${{ !cancelled() && ${exclude} && inputs.gui }}`), []);
  assert.deepEqual(check(`(${exclude}) && inputs.gui`), []);
  assert.equal(check(`${exclude} || inputs.gui`).length, 1);
  assert.equal(check(`vars[github.ref_type == 'branch' && ${exclude} && 'SKIP_MAC'] != 'true'`).length, 1);
  assert.equal(check(`contains('${exclude.replaceAll("'", "''")}', github.ref)`).length, 1);
  assert.equal(check(`always() # ${exclude}`).length, 1);
});

test("#3478: the next job's PR exclusion cannot guard a Mac job, even with a header comment", () => {
  for (const comment of ["", " # manual only"]) {
    const workflow = `on:
  pull_request:
  workflow_dispatch:
jobs:
  mac:
    runs-on: macos-latest
  upload:${comment}
    if: github.event_name != 'pull_request'
    runs-on: ubuntu-latest
`;
    assert.ok(draftGuardProblems(workflow).some((problem) => problem.includes("macOS job mac")));
  }
});

product.test("#3478: the frozen Rocket report is no longer dispatchable", () => {
  assert.equal(fs.existsSync(new URL("rocket-widget-report.yml", WF_DIR)), false);
});

test("every macOS workflow in this repository draft-guards its jobs and keeps a dispatch trigger", () => {
  const dir = new URL("../../.github/workflows/", import.meta.url);
  for (const f of fs.readdirSync(dir)) {
    if (!/\.(ya?ml)$/.test(f)) continue;
    const text = fs.readFileSync(new URL(f, dir), "utf8");
    assert.deepEqual(draftGuardProblems(text, `.github/workflows/${f}`), [], f);
  }
});

// #3044: the plan job's own `if:` of the pull request Mac job, evaluated as GitHub evaluates it (#3032: the captures are
// its last steps). The run's concurrency group is evaluated in mac-pr-lanes.test.mjs.
function macStarts(doc, { action, label, draft = true, labels = [], head = "modelplan/modelplan", event = "pull_request" }) {
  const contains = (list, item) => (list ?? []).some((entry) => entry.toLowerCase() === item.toLowerCase());
  const expression = doc.jobs.plan.if.slice(3, -2)
    .replaceAll("labels.*.name", "labels.map((l) => l.name)").replace(/\.(?=[a-z_])/g, "?.")
    .replaceAll("labels?.map((l) => l?.name)", "labels?.map((l) => l.name)");
  const pull_request = event === "pull_request"
    ? { number: 3044, draft, labels: labels.map((name) => ({ name })), head: { repo: { full_name: head } } } : undefined;
  const github = { event_name: event, repository: "modelplan/modelplan", event: { action, label: label ? { name: label } : undefined, pull_request } };
  return Boolean(new Function("github", "contains", `return (${expression});`)(github, contains));
}

const macPrText = () => fs.readFileSync(new URL(`../../${MAC_PR_PATH}`, import.meta.url), "utf8");

product.test("the hosted capture step keeps its 40-minute budget", { skip: !HAVE_YAML }, () => {
  const { doc } = parseWorkflowYaml(fs.readFileSync(new URL("mac-compile-pr.yml", WF_DIR), "utf8"));
  const capture = doc.jobs.pictures.steps.find(step => step.id === "capture");
  assert.equal(capture["timeout-minutes"], 40);
});

test("#3044: a draft starts the capture only with the label pictures and a head of this repository", { skip: !HAVE_YAML }, () => {
  const doc = parseWorkflowYaml(macPrText()).doc;
  assert.deepEqual(doc.on.pull_request.types, ["opened", "synchronize", "reopened", "ready_for_review", "labeled"]);
  const starts = (context) => macStarts(doc, context);

  // Without the label: neither a push nor another label starts a Mac.
  assert.equal(starts({ action: "synchronize" }), false);
  assert.equal(starts({ action: "opened" }), false);
  assert.equal(starts({ action: "synchronize", labels: ["priority:P1"] }), false);
  assert.equal(starts({ action: "labeled", label: "priority:P1", labels: ["priority:P1"] }), false);

  // With the label: setting it, and every push after that.
  assert.equal(starts({ action: "labeled", label: "pictures", labels: ["pictures"] }), true);
  assert.equal(starts({ action: "synchronize", labels: ["priority:P1", "pictures"] }), true);
  // Another label on a labelled draft is not a second request.
  assert.equal(starts({ action: "labeled", label: "priority:P1", labels: ["priority:P1", "pictures"] }), false);
  // The label does not take fork code to a Mac, draft or ready.
  assert.equal(starts({ action: "labeled", label: "pictures", labels: ["pictures"], head: "someone/modelplan" }), false);
  assert.equal(starts({ action: "synchronize", labels: ["pictures"], head: "someone/modelplan" }), false);
  assert.equal(starts({ action: "synchronize", draft: false, head: "someone/modelplan" }), false);

  // A ready pull request starts as before, and another label adds no run.
  for (const action of ["opened", "reopened", "ready_for_review", "synchronize"]) assert.equal(starts({ action, draft: false }), true, action);
  assert.equal(starts({ action: "labeled", label: "priority:P1", draft: false, labels: ["priority:P1"] }), false);
  assert.equal(starts({ action: "labeled", label: "pictures", draft: false, labels: ["pictures"] }), true);
  assert.equal(starts({ action: "labeled", label: "priority:P1", draft: false, labels: ["priority:P1", "pictures"] }), false);
  assert.equal(starts({ action: "labeled", label: "pictures", draft: false, labels: ["pictures"], head: "someone/modelplan" }), false);
  assert.equal(starts({ event: "workflow_dispatch" }), true);
});

test("#3044: the policy accepts the pull request Mac job's conditions only as reviewed", () => {
  const text = macPrText();
  assert.deepEqual(macConcurrencyProblems(text, MAC_PR_PATH), []);
  assert.ok(macConcurrencyProblems(text.replace("cancel-in-progress: false", "cancel-in-progress: true"), MAC_PR_PATH).length);
  assert.ok(macConcurrencyProblems(text, ".github/workflows/other.yml").length);
  assert.deepEqual(draftGuardProblems(text, MAC_PR_PATH), []);
  assert.ok(draftGuardProblems(text.replace(MAC_PR_PLAN_IF, "if: true"), MAC_PR_PATH).length);
  assert.ok(draftGuardProblems(text, ".github/workflows/other.yml").length);
  assert.ok(text.includes("    " + MAC_PR_PLAN_IF + "\n"));
  assert.deepEqual(workflowProblems(text, MAC_PR_PATH), []);
  for (const [why, from, to] of [
    ["no label needed", MAC_PR_PLAN_IF, MAC_PR_PLAN_IF.replace("contains(github.event.pull_request.labels.*.name, 'pictures')", "true")],
    ["a fork's head", MAC_PR_PLAN_IF, MAC_PR_PLAN_IF.replace("github.event.pull_request.head.repo.full_name == github.repository && ", "")],
    ["any label starts it", MAC_PR_PLAN_IF, MAC_PR_PLAN_IF.replace(" && (github.event.action != 'labeled' || github.event.label.name == 'pictures')", "")],
    ["the Mac job without the plan", "    if: ${{ needs.plan.outputs.mac == 'true' }}\n", "    if: ${{ always() }}\n"],
    ["the Mac call without a lane", "    concurrency:\n", ""],
    ["another trigger", "on:\n  pull_request:\n", "on:\n  push:\n  pull_request:\n"],
    ["a secret", "          PR: ${{ github.event.pull_request.number || inputs.pr }}\n", "          PR: ${{ github.event.pull_request.number || inputs.pr }}\n          T: ${{ secrets.X }}\n"],
    ["a wider write", "      statuses: write\n", "      statuses: write\n      contents: write\n"],
    ["a writing plan job", "      actions: read\n    outputs:\n", "      actions: read\n      statuses: write\n    outputs:\n"],
    ["persisted credentials", "          filter: blob:none\n          persist-credentials: false\n", "          filter: blob:none\n"],
    ["pictures without a request", "    if: ${{ needs.plan.outputs.mac == 'true' && needs.plan.outputs.captures == 'true' }}\n", "    if: ${{ always() }}\n"],
    ["pictures after tests", "  pictures:\n    name: mac / pictures\n    needs: plan", "  pictures:\n    name: mac / pictures\n    needs: mac"],
    ["pictures on a self-hosted runner", "    runs-on: macos-15", "    runs-on: self-hosted"],
    ["a writing pictures job", "      pull-requests: read\n    env:\n", "      pull-requests: read\n      statuses: write\n    env:\n"],
    ["a captures job that can turn the run red", "    continue-on-error: true\n    runs-on: ubuntu-latest", "    runs-on: ubuntu-latest"],
    ["a captures job with a token", "    permissions: {}\n", "    permissions:\n      contents: read\n"],
    ["a captures job that runs an action", "      - env:\n          MADE:", "      - uses: actions/checkout@v4\n      - env:\n          MADE:"],
  ]) {
    assert.ok(text.includes(from), why);
    assert.ok(macPrProblems(text.replace(from, to), MAC_PR_PATH).length > 0, why);
  }
  assert.ok(workflowProblems("jobs:\n  a:\n    uses: ./.github/workflows/mac-compile-pr-job.yml\n", ".github/workflows/other.yml")
    .includes("only mac-compile-pr.yml may call mac-compile-pr-job.yml"), "no other workflow may call the Mac job");
});

test("#3032: the job that publishes the compile verdict runs no repository code, and only it may write", () => {
  const text = fs.readFileSync(new URL(`../../${MAC_PR_JOB_PATH}`, import.meta.url), "utf8");
  assert.deepEqual(workflowProblems(text, MAC_PR_JOB_PATH), []);
  for (const [why, from, to] of [
    ["the build job writes", "      pull-requests: read\n    env:\n", "      pull-requests: read\n      statuses: write\n    env:\n"],
    ["the verdict job checks out", "      - name: Publish the compile verdict\n", "      - uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683\n        with:\n          persist-credentials: false\n      - name: Publish the compile verdict\n"],
    ["persisted credentials", "          ref: ${{ inputs.sha }}\n          persist-credentials: false\n", "          ref: ${{ inputs.sha }}\n"],
    ["its own trigger", "on:\n  workflow_call:\n", "on:\n  pull_request:\n  workflow_call:\n"],
    ["a self-hosted runner", "    runs-on: macos-15\n", "    runs-on: [self-hosted, macOS]\n"],
  ]) {
    assert.ok(text.includes(from), why);
    assert.ok(workflowProblems(text.replace(from, to), MAC_PR_JOB_PATH).length > 0, why);
  }
});

test("macrev2-579-3 regressions: quoted on-keys, dynamic fromJSON matrices and reversed draft guards", () => {
  // a quoted "on" key must not escape the concurrency or draft checks
  const quoted = `"on":\n  pull_request:\n  push:\njobs:\n  a:\n    runs-on: macos-latest\n`;
  assert.ok(macConcurrencyProblems(quoted).length > 0, "quoted on key escaped the concurrency check");
  assert.ok(draftGuardProblems(quoted).length > 0, "quoted on key escaped the draft check");
  // a dynamic fromJSON matrix is a macOS starter even without a literal macos runs-on
  const dyn = `on:\n  pull_request:\n  push:\nconcurrency:\n  group: g-\${{ github.event.pull_request.number && format('pr-{0}', github.event.pull_request.number) || github.run_id }}\n  cancel-in-progress: \${{ github.event_name == 'pull_request' }}\njobs:\n  a:\n    strategy:\n      matrix:\n        os: \${{ fromJSON(github.event_name == 'pull_request' && github.event.pull_request.draft && '[\"ubuntu-latest\"]' || '[\"ubuntu-latest\",\"macos-latest\"]') }}\n    runs-on: \${{ matrix.os }}\n`;
  assert.deepEqual(macConcurrencyProblems(dyn), []);
  // reversed polarity: runs only on drafts, and the OR form is always true on pull_request events
  const rev1 = `on:\n  pull_request:\n  push:\n  workflow_dispatch:\njobs:\n  a:\n    if: github.event.pull_request.draft\n    runs-on: macos-latest\n`;
  const rev2 = `on:\n  pull_request:\n  push:\n  workflow_dispatch:\njobs:\n  a:\n    if: github.event_name == 'pull_request' || !github.event.pull_request.draft\n    runs-on: macos-latest\n`;
  for (const bad of [rev1, rev2]) {
    assert.ok(draftGuardProblems(bad).some((p) => p.includes("macOS job a")), bad);
  }
});

test("macrevb-579-3 regressions: every matrix/runs-on expression form is recognised as macOS", () => {
  const group = "concurrency:\n  group: g-\${{ github.event.pull_request.number && format('pr-{0}', github.event.pull_request.number) || github.run_id }}\n  cancel-in-progress: \${{ github.event_name == 'pull_request' }}\n";
  const compliant = (jobs) => macConcurrencyProblems(`on:\n  pull_request:\n  push:\n${group}jobs:\n${jobs}`);
  // form 3: block-sequence matrix entries (desktop.yml's native caller)
  assert.deepEqual(compliant("  a:\n    strategy:\n      fail-fast: false\n      matrix:\n        os:\n        - macos-latest\n    uses: modelplan/modelplan/.github/workflows/trusted-mac.yml@8a22050adc0cbcc85e4159e54cbd50647245b6c0\n    with:\n      task: native\n      os: ${{ matrix.os }}\n"), []);
  // form 4a: a dynamic os expression with leading conditions BEFORE fromJSON (ci.yml's collapse) is
  // recognised — with the correct group it is compliant, and without any group it is flagged
  const ciCollapse = "  a:\n    strategy:\n      matrix:\n        os: ${{ (github.event_name == 'merge_group' || (github.event_name == 'pull_request' && github.event.pull_request.draft)) && fromJSON('[\"ubuntu-latest\"]') || fromJSON('[\"ubuntu-latest\",\"macos-latest\"]') }}\n    runs-on: ${{ matrix.os }}\n";
  assert.deepEqual(compliant(ciCollapse), []);
  assert.ok(macConcurrencyProblems(`on:\n  pull_request:\n  push:\njobs:\n${ciCollapse}`).length > 0, "ci.yml's collapse form escaped the concurrency policy");
  // form 4b: a matrix forwarded from a job output, and the lowercase fromJson spelling
  assert.deepEqual(compliant("  a:\n    strategy:\n      matrix: ${{ needs.wf.outputs.matrix }}\n    runs-on: ${{ matrix.os }}\n"), []);
  assert.deepEqual(compliant("  a:\n    strategy:\n      matrix:\n        os: ${{ fromJson(needs.wf.outputs.matrix) }}\n    runs-on: ${{ matrix.os }}\n"), []);
  // fail-closed backstop: a macOS mention anywhere (even only in a comment) requires the group
  assert.ok(macConcurrencyProblems("on:\n  pull_request:\n  push:\njobs:\n  a:\n    runs-on: ubuntu-latest # macOS runners are scarce\n").length > 0, "a macOS mention escaped the policy");
  // workflow_call-only and workflow_dispatch-only files stay outside the rule even when they mention macOS
  assert.deepEqual(macConcurrencyProblems("on:\n  workflow_call:\njobs:\n  a:\n    runs-on: macos-latest\n"), []);
  assert.deepEqual(macConcurrencyProblems("on:\n  workflow_dispatch:\njobs:\n  a:\n    runs-on: macos-latest\n"), []);
  // a collapse whose both branches contain macOS is NOT a draft guard (macrevb-579-3's draft
  // control flips the Linux branch to Mac); only an ubuntu-only draft branch counts, and a
  // collapse without any draft clause (e.g. merge_group-only ubuntu) still runs macOS on drafts
  // and is flagged
  const allMac = "on:\n  pull_request:\n  push:\n  workflow_dispatch:\njobs:\n  a:\n    strategy:\n      matrix:\n        os: ${{ github.event.pull_request.draft && fromJSON('[\"macos-latest\"]') || fromJSON('[\"macos-latest\"]') }}\n    runs-on: ${{ matrix.os }}\n";
  assert.ok(draftGuardProblems(allMac).length > 0, "an all-Mac collapse escaped the draft guard");
  assert.deepEqual(draftGuardProblems("on:\n  pull_request:\n  push:\n  workflow_dispatch:\njobs:\n  a:\n    strategy:\n      matrix:\n        os: ${{ github.event.pull_request.draft && fromJSON('[\"ubuntu-latest\"]') || fromJSON('[\"ubuntu-latest\",\"macos-latest\"]') }}\n    runs-on: ${{ matrix.os }}\n"), []);
  assert.ok(draftGuardProblems("on:\n  pull_request:\n  push:\n  workflow_dispatch:\njobs:\n  a:\n    strategy:\n      matrix:\n        os: ${{ (github.event_name == 'merge_group') && fromJSON('[\"ubuntu-latest\"]') || fromJSON('[\"macos-latest\"]') }}\n    runs-on: ${{ matrix.os }}\n").length > 0, "a merge_group-only ubuntu branch still runs macOS on drafts");
});
product.test("v1 install guide matches the supported package and update policy", async () => {
  const { readFile } = await import("node:fs/promises");
  const guide = await readFile(new URL("../../docs/install-beta.md", import.meta.url), "utf8");
  const obsolete = /\buniversal\b|\bmacOS\s*14\b|\bSparkle\b|\bappcast\b|unnotarized|ad-hoc|Open Anyway|no automatic updates|no update feed/i;
  for (const stale of ["universal", "macOS 14", "Sparkle", "appcast", "unnotarized", "ad-hoc",
    "Open Anyway", "no automatic updates", "no update feed"]) {
    assert.match(stale, obsolete);
  }
  assert.doesNotMatch(guide, obsolete);
  assert.match(guide, /Apple silicon only/i);
  assert.match(guide, /macOS 15 or later/i);
  assert.match(guide, /^# Install the notarized ModelPlan Mac beta$/m);
  assert.match(guide, /signed with a Developer ID Application certificate and notarized by Apple/i);
  assert.match(guide, /notarization ticket is stapled to the app/i);
  assert.match(guide, /double-click \*\*ModelPlan\.app\*\*/i);
  assert.match(guide, /checks the beta update feed automatically and offers available updates/i);
  assert.match(guide, /You choose whether to install each update/i);
  assert.doesNotMatch(guide, /installs? updates automatically|automatically installs? updates/i);
});

test("U11 may use the ordinary owner Macs, never the GUI Mac, with the same owner gate and a hosted macos-15 fallback (D62)", () => {
  const route = TRUSTED_MAC_ROUTE;
  const branch = /\(inputs\.task == 'u11-native' && inputs\.os == 'macos-15' && (.*?) && vars\.MAC_CI_NONGUI == 'enabled' && (.*?)\) && fromJSON\('(\[[^\]]*\])'\)/.exec(route);
  assert.ok(branch, "the non-GUI branch is selected by the MAC_CI_NONGUI variable");
  assert.deepEqual(JSON.parse(branch[3]), ["self-hosted", "macOS", "ARM64", "modelplan-mac-nongui"], "only the non-GUI label, which the GUI Mac does not carry");
  for (const gate of ["github.actor_id == '11829005'", "github.triggering_actor == 'guanbear'", "github.event.pull_request.head.repo.full_name == github.repository",
    "!github.event.pull_request.draft", "startsWith(github.ref, 'refs/heads/')"]) assert.ok(branch[2].includes(gate), gate);
  assert.equal(branch[1], "github.workflow_ref != 'modelplan/modelplan/.github/workflows/train.yml@refs/heads/main'");
  assert.ok(route.includes("inputs.os == 'macos-15' && 'macos-15'"), "hosted fallback keeps macos-15, the oldest supported macOS");
  // The GUI branch still needs inputs.os == 'macos-latest', which the U11 caller never passes.
  const caller = fs.readFileSync(new URL("../../.github/workflows/u11-native.yml", import.meta.url), "utf8");
  assert.match(caller, /uses: modelplan\/modelplan\/\.github\/workflows\/trusted-mac\.yml@[0-9a-f]{40}\n/);
  assert.match(caller, /task: u11-native\n/);
  assert.match(caller, /os: macos-15\n/);
  // The caller names no runner of its own; the only runs-on is the Linux queue-scope job (D508), never a Mac.
  assert.deepEqual([...caller.matchAll(/runs-on:\s*(.*)/g)].map((m) => m[1].trim()), ["ubuntu-latest"]);
  const reusable = fs.readFileSync(new URL("../../.github/workflows/trusted-mac.yml", import.meta.url), "utf8");
  const job = reusable.split("\n  u11-native:\n")[1].split("\n  probe:\n")[0];
  assert.match(job, /\*gui\*\) echo "::error::/, "the job refuses a GUI runner even if a label is misassigned");
  assert.match(job, /persist-credentials: false/);
  assert.match(job, /echo "HOME=\$base\/home"/, "home and caches live in the job's runner temp");
  assert.match(job, /if: always\(\)\n\s+shell: bash\n\s+run: \|\n(?:\s+#.*\n)?\s+chmod -R u\+w -- "\$RUNNER_TEMP\/u11-isolated".*\n\s+rm -rf -- \.tmp /, "Go's read-only module cache is made writable before removal");
});

test("every owner-Mac route that is not a GUI task needs modelplan-mac-nongui, so the GUI Mac only runs GUI jobs", () => {
  const arrays = [...TRUSTED_MAC_ROUTE.matchAll(/'(\["self-hosted"[^\]]*\])'/g)].map((m) => JSON.parse(m[1]));
  assert.ok(arrays.length >= 3);
  for (const labels of arrays) {
    const gui = labels.includes("modelplan-mac-gui");
    assert.ok(gui || labels.includes("modelplan-mac-nongui"), JSON.stringify(labels));
    if (gui) assert.ok(!labels.includes("modelplan-mac-nongui"));
  }
  const gui = /\(inputs\.task == 'native' \|\| inputs\.task == 'native-owner-gui' \|\| inputs\.task == 'gui-probe'\) && '(\[[^\]]*\])'/.exec(TRUSTED_MAC_ROUTE);
  assert.ok(gui && JSON.parse(gui[1]).includes("modelplan-mac-gui"), "only native, native-owner-gui and gui-probe take the GUI label");
  // The hosted GUI split never reaches an owner Mac: it is excluded from the owner branch, and its caller passes macos-15.
  assert.ok(TRUSTED_MAC_ROUTE.includes("inputs.os == 'macos-latest' && inputs.task != 'native-hosted-gui' && (inputs.task != 'native-headless' || (github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main')) &&"));
  // D198 for every event but the main-dispatch seed publish; D246 (merge queue on the owner Macs) was reverted.

  // The D587 train clause (its own test below) is set aside: it admits only train.yml on main.
  const headless = TRUSTED_MAC_ROUTE.replace(TRAIN_MAC_CLAUSE, "").split("|| (inputs.os == 'ubuntu-latest'")[0].split("native-headless").length - 1;
  assert.equal(headless, 1, "native-headless appears only in the main-dispatch exception");
  assert.ok(TRUSTED_MAC_ROUTE.includes("(inputs.task != 'native-headless' || (github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main'))"));
  assert.ok(TRUSTED_MAC_ROUTE.includes("((inputs.task != 'native' && inputs.task != 'native-owner-gui') || vars.MAC_CI_GUI == 'enabled')"), "owner GUI tasks still need MAC_CI_GUI");
  const reusable = fs.readFileSync(new URL("../../.github/workflows/trusted-mac.yml", import.meta.url), "utf8");
  assert.deepEqual(guiGuardProblems(reusable), [], "every non-GUI job opens with the D94 GUI guard");
  // Every caller uses one pin, the one that carries this route.
  const dir = new URL("../../.github/workflows/", import.meta.url);
  const pins = new Set();
  for (const f of fs.readdirSync(dir)) for (const m of fs.readFileSync(new URL(f, dir), "utf8").matchAll(/trusted-mac\.yml@([0-9a-f]{40})/g)) pins.add(m[1]);
  assert.equal(pins.size, 1, [...pins].join(" "));
});

test("#3053: the hosted GUI leg has no way to end as a success without its tests", { skip: !HAVE_YAML }, () => {
  const { steps } = parseWorkflowYaml(fs.readFileSync(new URL("../../.github/workflows/trusted-mac.yml", import.meta.url), "utf8")).doc.jobs.native;
  const at = (re) => steps.findIndex((s) => re.test(s.name ?? ""));
  const step = steps[at(/^App integration tests, GUI leg/)], proof = steps[at(/^Hosted GUI leg: every mapped class ran and passed$/)];
  assert.equal([...step.run.matchAll(/HOSTED_GUI_PROVEN/g)].length, 1, "one line records the proof");
  assert.ok(step.run.indexOf("HOSTED_GUI_PROVEN") > step.run.indexOf('"$partition" verify'), "after the share check");
  assert.ok(steps.indexOf(proof) > at(/^Infrastructure: GUI leg hang/), "a hang is reported as one, not as a missing proof");
  assert.equal(proof.if, "${{ inputs.task == 'native-hosted-gui' && env.GUI_ONLY == 'full' }}");
  assert.equal(proof["continue-on-error"], undefined);
  const run = (value) => spawnSync("bash", ["-e", "-c", proof.run], { env: { PATH: process.env.PATH, ...(value === undefined ? {} : { HOSTED_GUI_PROVEN: value }) } }).status;
  assert.deepEqual([run("full"), run(undefined), run(""), run("none")], [0, 1, 1, 1]);
  const room = steps[at(/^Hide the system Dock/)];
  assert.ok(steps.indexOf(room) < steps.indexOf(step));
  assert.equal(room.if, "${{ inputs.task == 'native-hosted-gui' && runner.environment == 'github-hosted' }}", "never on an owner Mac");
});

test("#3053: a hosted-only dispatch starts no owner Mac", { skip: !HAVE_YAML }, () => {
  const { on, jobs } = parseWorkflowYaml(fs.readFileSync(new URL("../../.github/workflows/desktop.yml", import.meta.url), "utf8")).doc;
  assert.deepEqual(on.workflow_dispatch.inputs.gui_pool.options, ["default", "hosted", "hosted-only", "owner-mac"]);
  const force = jobs["gui-pool"].steps.find((s) => s.id === "pick").env.FORCE;
  const value = (gui_pool, mode = "") => new Function("inputs", "vars", "return " + force.replace(/^\$\{\{|\}\}$/g, ""))({ gui_pool }, { MAC_CI_GUI_POOL: mode });
  assert.deepEqual(["default", "hosted", "hosted-only", "owner-mac"].map((v) => value(v)), ["", "hosted", "hosted", "owner-mac"]);
  assert.equal(jobs["gui-pool"].steps.find((s) => s.id === "pick").env.HOSTED_ONLY, "${{ inputs.gui_pool == 'hosted-only' }}");
  assert.match(jobs["native-owner-gui"].if, /outputs\.owner_gui == 'true'/, "select.mjs reports owner_gui=false then (pool-select.test.mjs)");
  assert.match(jobs.native.if, /outputs\.pool == 'owner-mac'/, "forced hosted never selects it");
});

test("native GUI gets 70 minutes, native-headless a temporary 90, and other trusted Mac jobs retain their limits", () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/trusted-mac.yml", import.meta.url), "utf8");
  const jobs = [...text.matchAll(/^  ([a-z][a-z0-9-]*):\n([\s\S]*?)(?=^  [a-z][a-z0-9-]*:\n|$(?![\s\S]))/gm)];
  const limits = Object.fromEntries(jobs.filter(([, name]) => name !== "train-fallback").map(([, name, body]) => [name, Number(/^    timeout-minutes: (\d+)$/m.exec(body)?.[1])]));
  assert.deepEqual(limits, { native: 70, "native-headless": 90, transport: 30, sequences: 30, "u11-native": 30, perf: 45, probe: 5, "gui-probe": 5 });
  const xcodeSteps = text.match(/Select Xcode \(26\.6 17F113 on our Macs/g) || [];
  assert.equal(xcodeSteps.length, 3, "the Swift-building jobs (native, native-headless, perf) pin Xcode 26.6");
  assert.match(text, /version == \(26, 6\) and build == "17F113"/);
  assert.match(text, /xcodebuild -version/);
  // The 90 is a stopgap with a recorded way back to 60.
  const headless = text.split("\n  native-headless:\n")[1].split("\n  transport:\n")[0];
  assert.match(headless, /temporary until the seed and the Mini concurrency fixes land; revert to 60/i);
  assert.match(headless, /TODO\(headless-cap\): set back to 60/);
});

test("D94: non-GUI jobs refuse GUI runners unless gui-2 is lent; the V1 host is never lent", () => {
  const reusable = fs.readFileSync(new URL("../../.github/workflows/trusted-mac.yml", import.meta.url), "utf8");
  assert.deepEqual(guiGuardProblems(reusable), []);
  assert.deepEqual(NONGUI_JOBS.slice().sort(), ["native-headless", "probe", "sequences", "train-fallback", "transport", "u11-native"]);
  // The guard as shell: run the step's script for each runner and switch value.
  const script = GUI_LEND_GUARD.split("run: |\n")[1].split("\n").map((l) => l.replace(/^ {8}/, "")).join("\n");
  const run = (name, lend) => spawnSync("bash", ["-c", script], { env: { PATH: process.env.PATH, RUNNER_NAME: name, ...(lend === undefined ? {} : { MAC_GUI_LEND: lend }) } }).status;
  for (const lend of [undefined, "", "disabled", "Enabled", "enabled "]) assert.equal(run("modelplan-mac-gui-2", lend), 1, `gui-2 refused with MAC_GUI_LEND=${JSON.stringify(lend)}`);
  assert.equal(run("modelplan-mac-gui-2", "enabled"), 0, "gui-2 accepted while lent");
  for (const name of ["modelplan-mac-arm64-1", "modelplan-mac-gui-3", "modelplan-mac-gui-2x", "x-modelplan-mac-gui-2", "modelplan-mac-gui"])
    assert.equal(run(name, "enabled"), 1, `${name} refused even while lending`);
  for (const name of ["modelplan-mac-arm64-2", "modelplan-mac-arm64-3", "GitHub Actions 12"]) assert.equal(run(name, undefined), 0, `${name} accepted`);

  // Looser or moved guards fail the policy.
  const loose = [
    ["modelplan-mac-gui-2) if", "*gui-2*) if"],                                    // wildcard exception
    ['"${MAC_GUI_LEND:-}" != enabled', '"${MAC_GUI_LEND:-enabled}" != enabled'],   // default-on switch
    ['"${MAC_GUI_LEND:-}" != enabled', '"${MAC_GUI_LEND:-}" = disabled'],          // anything but disabled lends
    ["MAC_GUI_LEND: ${{ vars.MAC_GUI_LEND }}", "MAC_GUI_LEND: ${{ inputs.lend }}"], // switch from the caller
    ['          modelplan-mac-arm64-1) echo "::error::this job must not run on the V1 host ($RUNNER_NAME)"; exit 1;;\n', ""], // V1 refusal dropped
    ['          *gui*) echo "::error::this job must not run on the GUI Mac ($RUNNER_NAME)"; exit 1;;\n', ""],                 // no general refusal
  ];
  for (const [from, to] of loose) {
    assert.ok(reusable.includes(from), from);
    assert.ok(guiGuardProblems(reusable.replace(from, to)).length > 0, `accepted a looser guard: ${from} -> ${to}`);
  }
  // A guard that is not the first step, or a step that keeps going after it, fails.
  const job = reusable.split("\n  probe:\n")[1].split(/\n  [a-z0-9-]+:\n/)[0];
  const moved = job.replace(GUI_LEND_GUARD + "\n", "").replace("    - name: Validate native runner execution", GUI_LEND_GUARD + "\n    - name: Validate native runner execution");
  assert.ok(guiGuardProblems(reusable.replace(job, moved)).length > 0, "guard after another step");
  const extended = reusable.replace(GUI_LEND_GUARD + "\n", GUI_LEND_GUARD + "\n        export MAC_GUI_LEND=enabled\n");
  assert.ok(guiGuardProblems(extended).length > 0, "extra commands in the guard step");
  // The switch is only read by the non-GUI guards: not by the GUI job, not by another workflow.
  assert.ok(guiGuardProblems(reusable.replace("  gui-probe:\n", "  gui-probe:\n    env:\n      MAC_GUI_LEND: ${{ vars.MAC_GUI_LEND }}\n")).length > 0);
  assert.ok(workflowProblems("on: push\njobs:\n  a:\n    runs-on: ubuntu-latest\n    env:\n      X: ${{ vars.MAC_GUI_LEND }}\n", ".github/workflows/other.yml").includes("GUI lending switch outside trusted-mac.yml"));
  assert.deepEqual(workflowProblems(reusable, ".github/workflows/trusted-mac.yml"), []);
});

test("desktop.yml pr=<N> dispatch builds refs/pull/<N>/merge in every job it owns (D112)", () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/desktop.yml", import.meta.url), "utf8");
  assert.match(text, /^      pr:\n        description: .*\n        type: string\n        default: ""$/m, "workflow_dispatch input pr");
  assert.match(text, /^run-name: "\$\{\{ .* \|\| inputs\.pr && inputs\.sha && format\('desktop PR GUI #\{0\} @ \{1\}', inputs\.pr, inputs\.sha\) \|\| inputs\.pr && format\('desktop PR #\{0\} merged with main', inputs\.pr\) \|\| '' \}\}"$/m,
    "the coordinator finds a pr dispatch by its title (D481: a PR GUI run by 'desktop PR GUI #<n> @ <sha>'); other non-PR runs keep GitHub's default title");
  const job = (name) => new RegExp(`^  ${name}:\\n((?:(?:    .*)?\\n)+)`, "m").exec(text)?.[1] ?? "";
  const resolver = job("pr-ref");
  assert.match(resolver, /if: \$\{\{ github\.event_name == 'workflow_dispatch' && inputs\.pr != '' && inputs\.sha == '' /, "a PR GUI run (D481) resolves no merge");
  assert.match(resolver, /refs\/pull\/\$PR\/merge/);
  assert.match(resolver, /\.base\.ref <<<"\$j"\)" = main/, "a PR whose base is not main must be rejected");
  {
    // Execute the real resolver against a stubbed gh/git: non-main base fails with no SHA; main base succeeds.
    const sh = /run: \|\n((?:          .*\n)+)/.exec(resolver)[1].replace(/^          /gm, "");
    const dir = fs.mkdtempSync(new URL("file:///tmp/pr-ref-").pathname);
    const head = "a".repeat(40), merge = "b".repeat(40);
    fs.writeFileSync(`${dir}/gh`, `#!/bin/bash\ncase "$2" in\n repos/*/commits/*) echo ${head};;\n *) echo "{\\"state\\":\\"open\\",\\"mergeable\\":true,\\"base\\":{\\"ref\\":\\"$BASE\\"},\\"head\\":{\\"sha\\":\\"${head}\\"}}";;\nesac\n`, { mode: 0o755 });
    fs.writeFileSync(`${dir}/git`, `#!/bin/bash\nprintf '${merge}\\trefs/pull/9/merge\\n'\n`, { mode: 0o755 });
    const go = (base) => { const out = `${dir}/out-${base}`; fs.writeFileSync(out, "");
      const r = spawnSync("bash", ["-c", sh], { env: { PATH: `${dir}:${process.env.PATH}`, BASE: base, GH_TOKEN: "x", REPO: "o/r", PR: "9", DISPATCHED: merge, GITHUB_OUTPUT: out, GITHUB_STEP_SUMMARY: `${dir}/sum` } });
      return { status: r.status, out: fs.readFileSync(out, "utf8") }; };
    const bad = go("qa-feature"), good = go("main");
    fs.rmSync(dir, { recursive: true, force: true });
    assert.notEqual(bad.status, 0); assert.equal(bad.out, "", "no SHA for a non-main PR");
    assert.equal(good.status, 0); assert.match(good.out, new RegExp(`sha=${merge}`));
  }
  assert.match(resolver, /grep -qx "\$head"/, "the merge must contain the PR's current head");
  for (const name of ["native-partition", "cockpit-pins", "app-smoke"]) {
    const body = job(name);
    assert.match(body, /needs: \[queue-scope, pr-ref(?:, pr-scope)?(?:, gui-defer)?\]/, `${name} needs pr-ref`);
    assert.match(body, /if: \$\{\{ !cancelled\(\) && \(!inputs\.pr \|\| needs\.pr-ref\.result == 'success'\) && /, `${name} never falls back to the dispatched ref`);
    assert.match(body, /- uses: actions\/checkout@v4\n        with:\n(?:          .*\n)*?          ref: \$\{\{ inputs\.pr && needs\.pr-ref\.outputs\.sha \|\| /, `${name} checks out the merge`);
  }
  // trusted-mac.yml is SHA-pinned and takes no ref: its callers stay unchanged and test the dispatched commit.
  // The lane group of #3032 reads inputs.pr to pick a queue; it hands the job nothing to test.
  const lane = /^    concurrency:\n      group: .*\n      queue: max\n      cancel-in-progress: false\n/m;
  for (const name of ["native", "native-hosted", "native-owner-gui", "native-headless"]) assert.doesNotMatch(job(name).replace(lane, ""), /pr-ref|inputs\.pr/, name);
});

// D169 (owner 2026-11-11): a branch dispatch runs only the GUI classes related to its change; the merge queue and the
// nightly main run always run the whole GUI share, and pull_request events never start a GUI leg.
const stepScript = (block, name) => {
  const at = block.indexOf(`- name: ${name}`);
  assert.ok(at >= 0, name);
  const m = /\n(\s+)run: \|\n((?:\1  .*\n|\n)+)/.exec(block.slice(at));
  return m[2].replace(new RegExp(`^${m[1]}  `, "gm"), "");
};

test("D169: trusted-mac.yml narrows the GUI share only on an ordinary branch dispatch, with a validated class list", () => {
  const reusable = fs.readFileSync(new URL("../../.github/workflows/trusted-mac.yml", import.meta.url), "utf8");
  assert.match(reusable, /\n      gui_classes:\n(?:        #.*\n)*        required: false\n        type: string\n        default: full\n/);
  const job = reusable.split("\n  native:\n")[1].split("\n  native-headless:\n")[0];
  const sh = stepScript(job, "GUI test selection (D169; full except on a branch dispatch)");
  assert.match(job, /GUI_CLASSES_INPUT: \$\{\{ inputs\.gui_classes \}\}/, "the input reaches the shell only through env");
  assert.doesNotMatch(sh, /\$\{\{/, "no expression is interpolated into the script");
  const dir = fs.mkdtempSync("/tmp/d169-select-");
  const run = (event, ref, input) => {
    const env = `${dir}/env`; fs.writeFileSync(env, "");
    const r = spawnSync("bash", ["-c", sh], { env: { PATH: process.env.PATH, GITHUB_EVENT_NAME: event, GITHUB_REF: ref,
      GITHUB_ENV: env, GITHUB_STEP_SUMMARY: `${dir}/summary`, ...(input === undefined ? {} : { GUI_CLASSES_INPUT: input }) } });
    return r.status === 0 ? fs.readFileSync(env, "utf8").trim() : `exit ${r.status}`;
  };
  try {
    assert.equal(run("workflow_dispatch", "refs/heads/claude/x", "WidgetTests,DockTests"), "GUI_ONLY=WidgetTests,DockTests");
    assert.equal(run("workflow_dispatch", "refs/heads/claude/x", "none"), "GUI_ONLY=none");
    assert.equal(run("workflow_dispatch", "refs/heads/claude/x", ""), "GUI_ONLY=full");
    assert.equal(run("workflow_dispatch", "refs/heads/claude/x", undefined), "GUI_ONLY=full");
    // Whatever the caller passes, every other run gets the whole share.
    for (const [event, ref] of [["merge_group", "refs/heads/gh-readonly-queue/main/pr-1-abc"], ["schedule", "refs/heads/main"],
      ["push", "refs/heads/main"], ["pull_request", "refs/pull/1/merge"], ["workflow_dispatch", "refs/heads/main"],
      ["workflow_dispatch", "refs/heads/release/v1"], ["workflow_dispatch", "refs/tags/v1.0.0"]])
      assert.equal(run(event, ref, "WidgetTests"), "GUI_ONLY=full", `${event} ${ref}`);
    for (const bad of ["A;touch /tmp/d169-x", "A\nGUI_ONLY=none", "A,", "^Mod\\.", "A|B", "$(id)", "A B"])
      assert.equal(run("workflow_dispatch", "refs/heads/claude/x", bad), "exit 1", JSON.stringify(bad));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  // The narrowed share is planned and verified with the same selection; an empty plan is legal only when narrowed.
  const tests = stepScript(job, "App integration tests, GUI leg (window-server classes; the rest run in native-headless)");
  assert.match(tests, /plan --package app-integration --leg "\$LEG" --only "\$GUI_ONLY" /);
  assert.match(tests, /verify --package app-integration --leg "\$LEG" --only "\$GUI_ONLY" /);
  assert.match(tests, /\[ "\$GUI_ONLY" != full \] \|\| \{ echo "::error::the full GUI share planned no tests"; exit 1; \}/);
});

test("D169/D246 reverted: the owner Macs admit the merge queue for the GUI tasks only (native-headless is hosted there), the nightly for the GUI tasks only", () => {
  const extra = "((inputs.task == 'native' || inputs.task == 'native-owner-gui') && github.event_name == 'merge_group' && startsWith(github.ref, 'refs/heads/gh-readonly-queue/main/')) || ((inputs.task == 'native' || inputs.task == 'native-owner-gui') && github.event_name == 'schedule' && github.ref == 'refs/heads/main')";
  assert.equal(TRUSTED_MAC_ROUTE.split(extra).length, 2, "exactly one merge_group/schedule clause");
  // merge_group: only the queue clause; native-headless is hosted in the queue.
  assert.equal(TRUSTED_MAC_ROUTE.split("merge_group").length, 2);
  assert.equal(TRUSTED_MAC_ROUTE.split("'schedule'").length, 3, "the schedule-on-main bypass of the actor gate and the GUI-task clause");
  // It sits behind the owner identity gate (or the schedule-on-main bypass), next to the push/dispatch clause.
  const owner = "|| (github.repository == 'modelplan/modelplan' && github.event_name == 'schedule' && github.ref == 'refs/heads/main' && github.workflow_ref == 'modelplan/modelplan/.github/workflows/desktop.yml@refs/heads/main' && github.event.schedule == '23 9 * * *' && (inputs.task == 'native' || inputs.task == 'native-owner-gui'))) && (((github.event_name == 'pull_request'";
  const second = TRUSTED_MAC_ROUTE.lastIndexOf(owner);
  assert.ok(second > 0 && TRUSTED_MAC_ROUTE.indexOf(extra) > second);
});

test("D169: desktop.yml starts GUI legs only on dispatch, in the merge queue and on the nightly, and passes the selection", () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/desktop.yml", import.meta.url), "utf8");
  const job = (name) => new RegExp(`^  ${name}:\\n((?:(?:    .*)?\\n)+)`, "m").exec(text)?.[1] ?? "";
  assert.match(text, /^  schedule:\n    - cron: "[0-9]+ [0-9]+ \* \* \*"\n/m, "a nightly schedule");
  assert.doesNotMatch(text, /gui-ci/, "no label starts a GUI leg on pull_request");
  const scope = job("gui-scope");
  assert.match(scope, /if: \$\{\{ !cancelled\(\) && !inputs\.mac_ci_probe && !inputs\.perf && \(\(github\.event_name == 'workflow_dispatch' && \(inputs\.gui \|\| inputs\.sha != ''\)\) \|\| \(github\.event_name == 'merge_group' && \(needs\.queue-scope\.outputs\.gui == 'true' \|\| inputs\.queue_gui == 'true'\)\) \|\| github\.event_name == 'schedule'\) \}\}/);
  for (const name of ["native", "native-hosted", "native-owner-gui"]) {
    const body = job(name);
    assert.match(body, /needs: \[gui-scope, gui-defer, gui-pool\]\n/, name);
    // D488: in the merge queue a GUI leg runs only when gui-defer said this run owns it (the tail, or any doubt).
    assert.ok(body.includes(" && (github.event_name != 'merge_group' || (needs.gui-defer.result == 'success' && needs.gui-defer.outputs.own == 'true')) && "), name);
    assert.match(body, /if: \$\{\{ !cancelled\(\) && github\.event_name != 'pull_request' && .*needs\.gui-scope\.result == 'success' && needs\.gui-scope\.outputs\.run == 'true'/, name);
    assert.doesNotMatch(body, /github\.event\.pull_request\.draft/, name);
    assert.match(body, /\n      gui_classes: \$\{\{ needs\.gui-scope\.outputs\.classes \}\}\n/, name);
  }
  // The queue's GUI flag is computed before, and independently of, the tree-reuse shortcut.
  const queue = job("queue-scope");
  assert.ok(queue.indexOf('echo "gui=true"') > 0 && queue.indexOf('echo "gui=true"') < queue.indexOf("rev-list --parents"));
  assert.match(queue, /gui: \$\{\{ steps\.scope\.outputs\.gui \}\}/);
  // The nightly also runs the WP-17 budget check in the hosted Linux partition job.
  const partition = job("native-partition");
  assert.doesNotMatch(partition, /github\.event_name != 'schedule'/);
  assert.match(partition, /runs-on: ubuntu-latest/);
  assert.match(partition, /Check the Linux reader and engine budgets\n        if: github\.event_name == 'schedule'/);
  const macReader = fs.readFileSync(new URL("../../.github/workflows/reader-perf-macos.yml", import.meta.url), "utf8");
  // #4046: the daily run is paused, so the only trigger is a manual one.
  const macReaderOn = /^on:\n((?:(?: .*)?\n)+)/m.exec(macReader)[1];
  assert.deepEqual([...macReaderOn.matchAll(/^  ([a-z_]+):/gm)].map((m) => m[1]), ["workflow_dispatch"]);
  assert.match(macReader, /runs-on: macos-15/);
  assert.match(macReader, /timeout-minutes: 50/);
  assert.match(macReader, /persist-credentials: false/);
  assert.match(macReader, /reader_perf\.py --dir/);
  assert.doesNotMatch(macReader, /--report-only|secrets\./);
  // #4046: one packaged app on the same read-only runners, judged against its budgets.
  assert.match(macReader, /^permissions:\n  contents: read\nconcurrency:/m);
  assert.deepEqual([...new Set(macReader.match(/runs-on: .*/g))].sort(), ["runs-on: macos-15", "runs-on: ubuntu-latest"]);
  assert.equal(macReader.match(/permissions:/g).length, 2, "only train-idle has its own permissions");
  assert.deepEqual([...macReaderOn.matchAll(/^      ([a-z_]+):/gm)].map((m) => m[1]), ["sha"]);
  assert.doesNotMatch(macReader, /matrix:|matrix\.|before_sha|BEFORE_SHA|baseline|--packaged-collect/);
  assert.equal(macReader.match(/SUBJECT_SHA: \$\{\{ inputs\.sha \|\| github\.sha \}\}/g).length, 2);
  assert.match(macReader, /"\$SUBJECT_SHA" =~ \^\[0-9a-f\]\{40\}\$/);
  assert.match(macReader, /packaged_perf\.py measure/);
  assert.match(macReader, /--out "\$RUNNER_TEMP\/packaged-values\/current\.json" --sha "\$SUBJECT_SHA"/);
  assert.match(macReader, /reader_perf\.py --dir "\$RUNNER_TEMP\/packaged-table" --packaged-hosted/);
  assert.match(macReader, /--packaged "\$values\/current\.json"/);
  for (const name of ["cockpit-pins", "cockpit-spi-tests", "app-smoke", "native-headless"])
    assert.match(job(name), /github\.event_name != 'schedule'/, name);

  // Execute the selection step against stubs.
  const sh = /run: \|\n((?:          .*\n|\n)+)/.exec(scope)[1].replace(/^          /gm, "");
  const dir = fs.mkdtempSync("/tmp/d169-scope-");
  fs.mkdirSync(`${dir}/desktop/native/tools/ci`, { recursive: true });
  const manifestPath = "desktop/native/tools/ci/native-test-partition.json";
  fs.copyFileSync(manifestPath, `${dir}/${manifestPath}`);
  // gh answers the runs query with $RUNS and a run's jobs query with $JOBS_<id>, filtered by the step's own --jq
  // expression (real jq).
  fs.writeFileSync(`${dir}/gh`, '#!/bin/bash\n[ -n "${GH_FAIL:-}" ] && exit 1\nurl="$2"\nwhile [ $# -gt 0 ]; do [ "$1" = --jq ] && f="$2"; shift; done\n' +
    'if [[ $url =~ /runs/([0-9]+)/jobs ]]; then [ -n "${JOBS_FAIL:-}" ] && exit 1; v="JOBS_${BASH_REMATCH[1]}"; d="${!v:-null}"; else d="${RUNS:-null}"; fi\n' +
    'printf "%s" "$d" | jq -r "$f"\n', { mode: 0o755 });
  fs.writeFileSync(`${dir}/git`, '#!/bin/bash\ncase "$1" in fetch) [ -z "${NO_BASE:-}" ];; merge-base) echo base;; diff) printf %s desktop/native/x.swift; printf "\\\\0";; esac\n', { mode: 0o755 });
  fs.writeFileSync(`${dir}/python3`, '#!/bin/bash\n[ -n "${SEL_FAIL:-}" ] && exit 1\nprintf "%s\\n" "${SELECTED:-WidgetTests}"\n', { mode: 0o755 });
  const go = (env) => {
    const out = `${dir}/out`; fs.writeFileSync(out, "");
    const r = spawnSync("bash", ["-c", sh], { cwd: dir, env: { PATH: `${dir}:${process.env.PATH}`, RUNNER_TEMP: dir, GITHUB_OUTPUT: out,
      GITHUB_STEP_SUMMARY: `${dir}/summary`, GITHUB_SHA: "a".repeat(40), REPO: "o/r", GH_TOKEN: "x", GUI_FULL: "false", ...env } });
    assert.equal(r.status, 0, r.stderr.toString());
    return fs.readFileSync(out, "utf8").trim().split("\n").join(" ");
  };
  const branch = { EVENT: "workflow_dispatch", REF: "refs/heads/claude/x" };
  try {
    assert.equal(go(branch), "run=true classes=WidgetTests");
    assert.equal(go({ ...branch, SELECTED: "none" }), "run=true classes=none");
    assert.equal(go({ ...branch, SEL_FAIL: "1" }), "run=true classes=full", "selector failure -> full");
    assert.equal(go({ ...branch, SELECTED: "A;B" }), "run=true classes=full", "malformed output -> full");
    assert.equal(go({ ...branch, NO_BASE: "1" }), "run=true classes=full", "no merge base -> full");
    assert.equal(go({ ...branch, GUI_FULL: "true" }), "run=true classes=full");
    for (const REF of ["refs/heads/main", "refs/heads/release/v1", "refs/tags/v1"]) assert.equal(go({ ...branch, REF }), "run=true classes=full", REF);
    assert.equal(go({ EVENT: "merge_group", REF: "refs/heads/gh-readonly-queue/main/pr-1-a" }), "run=true classes=full");
    assert.equal(go({ EVENT: "schedule", REF: "refs/heads/main" }), "run=true classes=full");
    const ownerClasses = Object.values(JSON.parse(fs.readFileSync(manifestPath)).packages).flatMap((pkg) => pkg.ownerGui ?? []);
    const summary = fs.readFileSync(`${dir}/summary`, "utf8").split("\n");
    assert.ok(summary.includes("Owner GUI classes owed before a public release (not run tonight)"));
    assert.deepEqual(summary.filter((line) => line.startsWith("- ")), ownerClasses.map((name) => "- " + name));
    const runs = (...r) => JSON.stringify({ workflow_runs: r });
    const self = { id: 7, status: "in_progress", conclusion: null };
    const night = (RUNS, jobs = {}) => go({ EVENT: "schedule", REF: "refs/heads/main", GITHUB_RUN_ID: "7", RUNS, ...jobs });
    const jobs = (...j) => JSON.stringify({ jobs: j.map(([name, conclusion]) => ({ name, conclusion })) });
    const guiPassed = jobs(["gui-scope", "success"], ["native-hosted (macos-15) / native-hosted-gui (macos-15)", "success"]);
    const guiSkipped = jobs(["gui-scope", "success"], ["native-hosted (macos-15) / native-hosted-gui (macos-15)", "skipped"]);
    assert.equal(night(runs(self)), "run=true classes=full", "only this run at the head");
    const ok5 = { id: 5, status: "completed", conclusion: "success" };
    assert.equal(night(runs(self, ok5), { JOBS_5: guiPassed }), "run=false classes=full", "same main head already passed its GUI leg");
    // macrevb-866-1 / glm-866-3: a successful nightly whose GUI legs were skipped (it saw another nightly running) is
    // not a GUI pass. A active -> B skipped (success) -> A failed: C must run.
    const a = { id: 4, status: "completed", conclusion: "failure" };
    assert.equal(night(runs(self, a, ok5), { JOBS_5: guiSkipped }), "run=true classes=full", "a skipped-GUI success does not count");
    assert.equal(night(runs(self, ok5)), "run=true classes=full", "unreadable jobs -> run");
    assert.equal(night(runs(self, ok5), { JOBS_5: guiPassed, JOBS_FAIL: "1" }), "run=true classes=full", "jobs query fails -> run");
    assert.equal(night(runs(self, ok5), { JOBS_5: jobs(["native (macos-latest) / native (macos-latest)", "success"]) }), "run=true classes=full", "an owner job cannot substitute for hosted");
    assert.equal(night(runs(self, ok5), { JOBS_5: jobs(["native-hosted (macos-15) / native-hosted-gui (macos-15)", "failure"]) }), "run=true classes=full", "retry a hosted failure");
    assert.equal(night(runs(self, ok5), { JOBS_5: jobs(["native (macos-latest) / native-headless (macos-latest)", "success"]) }), "run=true classes=full", "a non-GUI task is not a GUI pass");
    // An older GUI pass still counts when a newer skipped success sits next to it.
    assert.equal(night(runs(self, ok5, { id: 6, status: "completed", conclusion: "success" }), { JOBS_5: guiSkipped, JOBS_6: guiPassed }), "run=false classes=full");
    assert.equal(night(runs(self, a), { JOBS_4: guiPassed }), "run=false classes=full", "a Linux budget failure does not invalidate a passed GUI leg");
    assert.equal(night(runs(self, a), { JOBS_4: guiSkipped }), "run=true classes=full", "an unsuccessful GUI leg is retried");
    // glm-866-2: an earlier nightly still queued or running at the same head already covers the hosted share.
    for (const status of ["queued", "in_progress", "waiting"])
      assert.equal(night(runs(self, { id: 5, status, conclusion: null })), "run=false classes=full", status);
    assert.equal(go({ EVENT: "schedule", REF: "refs/heads/main", GH_FAIL: "1" }), "run=true classes=full", "unreadable -> run");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// D481 (owner 2026-11-27): a PR whose paths map to GUI classes needs an exact-head PR GUI run of those classes before
// modelplan-gates passes. The run is a desktop dispatch of the PR's own head branch with pr=<n> and sha=<head>.
product.test("D481: a pr+sha dispatch is the PR GUI leg: exact head on its own branch, mapped classes only, nothing else runs", () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/desktop.yml", import.meta.url), "utf8");
  const job = (name) => new RegExp(`^  ${name}:\\n((?:(?:    .*)?\\n)+)`, "m").exec(text)?.[1] ?? "";
  assert.match(text, /^      sha:\n        description: .*\n        type: string\n        default: ""$/m, "workflow_dispatch input sha");
  // Only gui-scope and the GUI legs run: pr-ref resolves no merge, so every job that needs it skips; native-headless skips.
  for (const name of ["native-partition", "cockpit-pins", "cockpit-spi-tests", "app-smoke"])
    assert.match(job(name), /\(!inputs\.pr \|\| needs\.pr-ref\.result == 'success'\)/, name);
  assert.match(job("native-headless"), /if: \$\{\{ !cancelled\(\) && !startsWith\(github\.workflow_ref, 'modelplan\/modelplan\/\.github\/workflows\/train\.yml@'\) && !inputs\.mac_ci_probe && !inputs\.perf && !inputs\.sha && /);
  for (const name of ["native", "native-hosted", "native-owner-gui"])
    assert.match(job(name), /\n      gui_classes: \$\{\{ needs\.gui-scope\.outputs\.classes \}\}\n/, name);
  const scope = job("gui-scope");
  assert.match(scope, /\n      pull-requests: read\n/);
  assert.match(scope, /\n          PR: \$\{\{ inputs\.pr \}\}\n          PR_SHA: \$\{\{ inputs\.sha \}\}\n          GUI_MAP: desktop\/native\/tools\/ci\/gui-test-map\.json\n/);
  const sh = /run: \|\n((?:          .*\n|\n)+)/.exec(scope)[1].replace(/^          /gm, "");
  assert.doesNotMatch(sh, /\$\{\{/, "no expression is interpolated into the script");
  const dir = fs.mkdtempSync("/tmp/d481-scope-");
  const head = "a".repeat(40), other = "b".repeat(40);
  // gh: the PR (or $PRJSON) and its file rows ($FILES, already in the --jq shape); git: fetch, cat-file and show of main's map.
  fs.writeFileSync(`${dir}/gh`, '#!/bin/bash\ncase "$*" in\n *pulls/*/files*) printf "%s" "$FILES";;\n *pulls/*) printf "%s" "$PRJSON";;\n *) exit 1;;\nesac\n', { mode: 0o755 });
  fs.writeFileSync(`${dir}/git`, '#!/bin/bash\ncase "$1" in fetch) [ -z "${NO_FETCH:-}" ];; cat-file) [ -n "${MAIN_MAP:-}" ];; show) cat "$MAIN_MAP";; *) exit 1;; esac\n', { mode: 0o755 });
  const prJson = (over = {}) => JSON.stringify({ state: "open", draft: false, base: { ref: "main" }, head: { sha: head, ref: "claude/x", repo: { full_name: "o/r" } }, ...over });
  const rows = (...names) => names.map((n) => JSON.stringify({ filename: n, previous_filename: null })).join("\n") + "\n";
  const go = (env = {}) => {
    const out = `${dir}/out`; fs.writeFileSync(out, "");
    const r = spawnSync("bash", ["-c", sh], { cwd: new URL("../..", import.meta.url).pathname, env: { PATH: `${dir}:${process.env.PATH}`, RUNNER_TEMP: dir,
      GITHUB_OUTPUT: out, GITHUB_STEP_SUMMARY: `${dir}/summary`, GITHUB_SHA: head, REPO: "o/r", GH_TOKEN: "x", GUI_FULL: "false",
      EVENT: "workflow_dispatch", REF: "refs/heads/claude/x", PR: "9", PR_SHA: head, GUI_MAP: "desktop/native/tools/ci/gui-test-map.json",
      PRJSON: prJson(), FILES: rows("desktop/native/ModelPlanDock/Native/DockInstrumentRenderer.swift"), ...env } });
    return { status: r.status, out: fs.readFileSync(out, "utf8").trim().split("\n").join(" "), err: r.stderr.toString() + r.stdout.toString() };
  };
  try {
    const ring = go();
    assert.equal(ring.status, 0, `exit ${ring.status}: ${ring.err}`);
    assert.match(ring.out, /^run=true classes=[A-Za-z0-9_,]*\bD65ZeroQuotaTests\b/, "#1208's ring renderer runs D65ZeroQuotaTests");
    assert.doesNotMatch(ring.out, /full/, "never the full share");
    // macrev2-1310-1: the selected set is recorded for the gate as a notice annotation, exactly as gui-map.mjs reads it.
    const rec = /^::notice title=D481 PR GUI classes::(.+)$/m.exec(ring.err)?.[1] ?? "";
    assert.match(rec, /^app-integration:[A-Za-z0-9_]+(,[a-z-]+:[A-Za-z0-9_]+)*$/);
    assert.ok(rec.split(",").includes("app-integration:D65ZeroQuotaTests"));
    assert.match(ring.err, /^::notice title=D481 PR GUI absent classes::none$/m, "every selected class is declared at this head");
    assert.match(go({ FILES: rows("docs/mac-ci.md") }).err, /^::notice title=D481 PR GUI classes::none$/m, "no class: recorded as none");
    assert.equal(go({ FILES: rows("docs/mac-ci.md", "cli/main.go") }).out, "run=false classes=none", "no mapped class: nothing runs");
    // main's map is unioned in; classes of a whole-run package only (settings) still run the leg, narrowed to none.
    fs.writeFileSync(`${dir}/main-map.json`, JSON.stringify({ schemaVersion: 1, packages: { "app-integration": "x", settings: "y" },
      areas: [{ area: "cli", paths: ["cli/**"], classes: { settings: ["SettingsB5GridTests"] } }] }));
    assert.equal(go({ FILES: rows("cli/main.go"), MAIN_MAP: `${dir}/main-map.json` }).out, "run=true classes=none");
    fs.writeFileSync(`${dir}/bad-map.json`, "{}");
    const draft = { PRJSON: prJson({ draft: true }) };
    for (const env of [draft, { ...draft, PR_SHA: "" }]) {
      const skipped = go(env);
      assert.equal(skipped.status, 0, skipped.err);
      assert.equal(skipped.out, "run=false classes=none");
      assert.doesNotMatch(skipped.err, /::notice title=D481 PR GUI/);
    }
    // A successful dispatch with skipped legs cannot prove the same head after ready_for_review.
    const actor = { login: "guanbear", id: 11829005 };
    const ready = { ...JSON.parse(prJson()), number: 9, base: { repo: { full_name: "o/r" } } };
    const run = {
      id: 1, path: DESKTOP_PATH, event: "workflow_dispatch", display_title: `desktop PR GUI #9 @ ${head}`,
      head_sha: head, head_branch: ready.head.ref, head_repository: ready.head.repo, actor, triggering_actor: actor,
      status: "completed", conclusion: "success", guiRecord: rec, guiAbsent: "none",
      jobs: [{ name: "gui-scope", conclusion: "success" }, { name: "native (macos-latest) / native (macos-latest)", conclusion: "skipped" }],
    };
    assert.notEqual(prGuiState([run], ready, rec.split(",")).state, SUCCESS);
    run.jobs[1].conclusion = "success";
    assert.equal(prGuiState([run], ready, rec.split(",")).state, SUCCESS);

    // Every mismatch fails the run (no output, nonzero).
    for (const [why, env] of [
      ["the branch moved", { GITHUB_SHA: other }],
      ["the PR moved", { PRJSON: prJson({ head: { sha: other, ref: "claude/x", repo: { full_name: "o/r" } } }) }],
      ["another branch", { PRJSON: prJson({ head: { sha: head, ref: "claude/y", repo: { full_name: "o/r" } } }) }],
      ["a fork", { PRJSON: prJson({ head: { sha: head, ref: "claude/x", repo: { full_name: "fork/r" } } }) }],
      ["unknown draft status", { PRJSON: prJson({ draft: null }) }],
      ["a draft at the wrong SHA", { ...draft, GITHUB_SHA: other }],
      ["a draft from a fork", { PRJSON: prJson({ draft: true, head: { sha: head, ref: "claude/x", repo: { full_name: "fork/r" } } }) }],
      ["closed", { PRJSON: prJson({ state: "closed" }) }],
      ["not on main", { PRJSON: prJson({ base: { ref: "release" } }) }],
      ["main dispatch", { REF: "refs/heads/main" }],
      ["release dispatch", { REF: "refs/heads/release/v1" }],
      ["tag dispatch", { REF: "refs/tags/v1" }],
      ["short sha", { PR_SHA: "abc", GITHUB_SHA: "abc" }],
      ["bad pr", { PR: "9;id" }],
      ["main unreadable", { NO_FETCH: "1" }],
      ["invalid main map", { MAIN_MAP: `${dir}/bad-map.json` }],
      ["unreadable PR", { PRJSON: "" }],
    ]) {
      const r = go(env);
      assert.notEqual(r.status, 0, why);
      assert.equal(r.out, "", `${why}: no outputs`);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("the compile runner is confined to main's mac-compile.yml dispatch and nightly", () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/mac-compile.yml", import.meta.url), "utf8");
  assert.deepEqual(workflowProblems(text, MAC_COMPILE_PATH), []);
  // the gate names the checks that keep fork, stale and non-owner runs off the Macs
  for (const part of ["github.ref == 'refs/heads/main'", "github.actor_id == '11829005'", "needs.plan.outputs.run == 'true'"]) assert.ok(MAC_COMPILE_IF.includes(part), part);
  // the route elsewhere, or the label in any other form, fails
  assert.ok(workflowProblems(text, ".github/workflows/other.yml").length > 0);
  assert.ok(workflowProblems("jobs:\n  a:\n    runs-on: modelplan-compile\n", ".github/workflows/other.yml").includes("compile runner label outside mac-compile.yml"));
  const bad = [
    [MAC_COMPILE_IF, MAC_COMPILE_IF.replace(" && github.actor_id == '11829005'", "")],                                          // anyone's dispatch
    [MAC_COMPILE_IF, MAC_COMPILE_IF.replace(" && github.ref == 'refs/heads/main'", "")],                                         // a branch's copy
    ["on:\n  schedule:\n", "on:\n  pull_request:\n  schedule:\n"],                                                               // the PR's own copy
    ["on:\n  schedule:\n", "on:\n  workflow_run:\n    workflows: [ci]\n    types: [completed]\n  schedule:\n"],                     // another trigger
    ['    - cron: "17 8 * * *"', '    - cron: "17 18 * * *"'], // a different schedule
    [MAC_COMPILE_IF, MAC_COMPILE_IF.replace(" && github.event.schedule == '17 8 * * *'", "")], // any schedule
    ["permissions:\n  contents: read\n#", "permissions:\n  contents: write\n#"],                                                 // write token
    ["      statuses: write\n", "      statuses: write\n      pull-requests: write\n"],                                         // more write scopes
    ["      statuses: write\n    steps:\n", "      statuses: write\n    steps:\n      - uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683\n        with:\n          persist-credentials: false\n"], // writer runs code
    ["      actions: read\n    steps:\n      - uses: actions/setup-node@", "      actions: read\n      statuses: write\n    steps:\n      - uses: actions/setup-node@"], // Mac job writes
    ["          path: pr\n          persist-credentials: false\n", "          path: pr\n"],                                         // persisted credentials
    ["          SHA: ${{ needs.plan.outputs.sha }}\n", "          SHA: ${{ needs.plan.outputs.sha }}\n          T: ${{ secrets.X }}\n"], // a secret
    ["slot: [modelplan-compile-slot-1, modelplan-compile-slot-2]", "slot: [modelplan-mac-gui]"],                                    // another runner
    ["'modelplan-compile-slot-2') && 'modelplan-compile-slot-2'", "'modelplan-compile-slot-2') && 'none'"],                       // #2260: a current slot queues a job
    ["        exclude:\n", "        include:\n"],                                                                                    // more legs
    ["slot: [modelplan-compile-slot-1, modelplan-compile-slot-2]", "slot: ${{ fromJSON(needs.plan.outputs.seed_slots) }}"],
    ['modelplan-compile, "${{ matrix.slot }}"]', '"${{ matrix.slot }}"]'],                                                        // outside the compile pool
    ["needs.plan.outputs.plan != '' && github.repository", "true && github.repository"],                                          // seed gate changed
    ["  compile:\n", "  compile2:\n    needs: plan\n    " + MAC_COMPILE_IF + "\n    " + MAC_COMPILE_ROUTE + "\n    steps: []\n  compile:\n"], // a second Mac job
  ];
  for (const [from, to] of bad) {
    assert.ok(text.includes(from), from);
    assert.ok(workflowProblems(text.replace(from, to), MAC_COMPILE_PATH).length > 0, `accepted: ${from} -> ${to}`);
  }
  assert.ok(macCompileProblems(text.replace("    if: ${{ !cancelled() && needs.plan.result == 'success' && needs.plan.outputs.run == 'true' && needs.plan.outputs.pool == 'owner' && github.repository", "    if: ${{ true || github.repository")).length > 0);
});

// compile-report-403: the report job reads and posts with the modelplan-gates App token (pattern of merge-gates.yml, #1501).
test("compile-report-403: the report job mints the gates App token in the merge-gates environment and nothing else may", () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/mac-compile.yml", import.meta.url), "utf8");
  assert.deepEqual(workflowProblems(text, MAC_COMPILE_PATH), []);
  const report = new RegExp("^  report:\\n((?:(?:    .*)?\\n)+)", "m").exec(text)[1];
  assert.match(report, /\n    environment: merge-gates\n/);
  assert.match(report, /uses: actions\/create-github-app-token@[0-9a-f]{40}/);
  assert.match(report, /GH_TOKEN: \$\{\{ steps\.gates_app\.outputs\.token \|\| github\.token \}\}/, "falls back to github.token");
  assert.doesNotMatch(text.replace(report, ""), /secrets\.|create-github-app-token|environment:/, "no other job touches the App, secrets or an environment");
  const mutations = [
    text.replace("    environment: merge-gates\n", ""),
    text.replace("secrets.GATES_APP_PRIVATE_KEY", "secrets.OTHER_KEY"),
    text.replace("actions/create-github-app-token@f418cff399f7aef4c2f0ad47e25ca7a6abbdd6fc", "actions/create-github-app-token@v3"),
    text.replace("GH_TOKEN: ${{ steps.gates_app.outputs.token || github.token }}", "GH_TOKEN: ${{ secrets.X }}"),
    text.replace(`run: 'echo "mac-compile report token source - modelplan-gates App"'`, 'run: echo "${{ steps.gates_app.outputs.token }}"'),
    text.replace("  compile:\n    needs: plan\n", "  compile:\n    environment: merge-gates\n    needs: plan\n"),
    text.replace("  compile:\n    needs: plan\n", "  compile:\n    needs: plan\n    # x\n").replace("      - name: Check out main's runner script\n", "      - uses: actions/create-github-app-token@f418cff399f7aef4c2f0ad47e25ca7a6abbdd6fc\n        with:\n          app-id: ${{ secrets.GATES_APP_ID }}\n      - name: Check out main's runner script\n"),
  ];
  for (const v of mutations) assert.ok(workflowProblems(v, MAC_COMPILE_PATH).length > 0, v.slice(0, 60));
  // 1507-2: step ownership on the parsed document, not line text. Each variant defeats a line match.
  const tok = "GH_TOKEN: ${{ steps.gates_app.outputs.token || github.token }}";
  const byOwnership = [
    text.replace("  compile:\n    needs: plan\n", "  compile:\n    needs: plan\n    env: { T: ${{steps.gates_app.outputs.token}} }\n"),
    text.replace("          SHA: ${{ needs.plan.outputs.sha }}\n", "          SHA: ${{ needs.plan.outputs.sha }}\n          K: ${{secrets.GATES_APP_PRIVATE_KEY}}\n"),
    text.replace("          private-key: ${{ secrets.GATES_APP_PRIVATE_KEY }}\n", "          private-key: ${{ secrets.GATES_APP_PRIVATE_KEY }}\n          owner: x\n"),
    text.replace("      - id: gates_app\n", "      - id: other\n"),
    text.replace("          SHA: ${{ needs.plan.outputs.sha }}\n", "          SHA: ${{ needs.plan.outputs.sha }}\n          K: ${{ secrets['GATES_APP_PRIVATE_KEY'] }}\n"),
  ];
  for (const v of byOwnership) assert.ok(macCompileProblems(v).length > 0 && workflowProblems(v, MAC_COMPILE_PATH).length > 0, v.slice(0, 60));
  if (HAVE_YAML) assert.deepEqual(macCompileAppProblems(parseWorkflowYaml(text).doc), []);
});

test("#1525: the gates App input exemption belongs to the parsed step with mapping", () => {
  const report = {
    environment: "merge-gates",
    steps: [{ id: "gates_app", uses: `actions/create-github-app-token@${"a".repeat(40)}`, with: GATES_APP_SECRETS }],
  };
  assert.deepEqual(macCompileAppProblems({ jobs: { report } }), []);
  const displayName = { ...report, name: GATES_APP_SECRETS["app-id"] };
  assert.ok(macCompileAppProblems({ jobs: { report: displayName } }).includes("mac-compile.yml may not use secrets"));
});

test("macrevb-1904-1: source policy checks multiline secret expressions outside the pinned step", () => {
  const canonical = fs.readFileSync(new URL("../../" + MAC_COMPILE_PATH, import.meta.url), "utf8");
  assert.deepEqual(workflowProblems(canonical, MAC_COMPILE_PATH), []);
  const fixture = canonical.replace(
    /actions\/create-github-app-token@[0-9a-f]{40}/,
    "actions/create-github-app-token@" + "a".repeat(40),
  );
  const slot = "  compile:\n";
  for (const value of [
    "${{\n        secrets.SYNTHETIC_TEST }}",
    ">-\n      ${{\n      secrets [ 'SYNTHETIC_TEST' ]\n      }}",
    "|-\n      ${{\n      SECRETS.SYNTHETIC_TEST\n      }}",
    '"${{\n      secrets.SYNTHETIC_TEST }}"',
  ]) {
    const candidate = fixture.replace(slot, "  compile:\n    name: " + value + "\n");
    if (HAVE_YAML) assert.ok(parseWorkflowYaml(candidate).doc);
    assert.ok(workflowProblems(candidate, MAC_COMPILE_PATH).includes("mac-compile.yml may not use secrets"), value);
  }
});

test("macrevb-1904-2: source policy excludes a block-scalar header comment from the job guard", () => {
  const canonical = fs.readFileSync(new URL("../../" + AUTO_MERGE_PATH, import.meta.url), "utf8");
  const harmless = canonical.replace("    if: >-\n", "    if: >- # synthetic note\n");
  assert.notEqual(harmless, canonical);
  assert.deepEqual(workflowProblems(harmless, AUTO_MERGE_PATH), []);
  const required = canonical.match(/github\.actor_id == '[^']+'/)[0];
  const candidate = canonical.replaceAll(required, "true").replace("    if: >-\n", "    if: >- # " + required + "\n");
  if (HAVE_YAML) assert.ok(parseWorkflowYaml(candidate).doc);
  assert.ok(workflowProblems(candidate, AUTO_MERGE_PATH).some((p) => p.includes("job condition must keep " + required)));
});

test("#1519: the job if text fallback ignores plain scalar comments and keeps block content", () => {
  const followingKey = "    steps:";
  assert.equal(jobIfText(["    if: inputs.ready && # note", "      inputs.enabled # another note", followingKey]),
    "    if: inputs.ready &&\n      inputs.enabled");
  const block = ["    if: >- # folded", "      inputs.ready &&", "      # block content", "", "      inputs.enabled # also content"];
  assert.equal(jobIfText([...block, followingKey]), ["    if: >-", ...block.slice(1)].join("\n"));
  assert.equal(jobIfText(["    if: inputs.ref == 'topic#1' # note", followingKey]), "    if: inputs.ref == 'topic#1'");
});

// D578: a cold seed build outruns the 70 minute PR cap, so only seed runs of the owner job get 180.
test("D578: the owner compile job caps seed runs at 180 minutes and PR compiles at 70", () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/mac-compile.yml", import.meta.url), "utf8");
  const limits = [...text.matchAll(/^    timeout-minutes: (.+)$/gm)].map((m) => m[1]);
  assert.ok(limits.includes("${{ needs.plan.outputs.seed == 'true' && 180 || 70 }}"), limits.join(" | "));
});

// D486: the hosted compile pool left mac-compile.yml for mac-compile-pr.yml (#3032); the owner job keeps its bounds.
test("D486: the owner job compiles with the seed, and one status job reports it", () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/mac-compile.yml", import.meta.url), "utf8");
  const job = (name) => new RegExp(`^  ${name}:\\n((?:(?:    .*)?\\n)+)`, "m").exec(text)?.[1] ?? "";
  const owner = job("compile");
  assert.ok(owner.includes("    " + MAC_COMPILE_IF + "\n"));
  assert.match(owner, /\n    runs-on: \[self-hosted, macOS, ARM64, modelplan-compile\]\n(?:    #.*\n)*    timeout-minutes: \$\{\{ needs\.plan\.outputs\.seed == 'true' && 180 \|\| 70 \}\}\n/, "owner cap 70 for PR compiles (above the 49.5-minute #1289 compile), 180 for a cold seed build (D578)");
  assert.match(owner, /swift --version/);
  assert.match(owner, /run\.sh" "\$RUNNER_TEMP\/mac-compile-plan\.tsv" "\$root" "\$SHA"/);
  assert.match(owner, /git rev-parse HEAD\)" = "\$SHA"/);
  assert.match(owner, /seed-renew\.mjs" build bash/);
  assert.match(owner, /export SEED_ROOT=\$HOME\/mac-compile-seed/);
  // The pool input, validated in the plan job: a seed or a compile on the compile Macs, nothing routed automatically.
  assert.match(text, /\n      pool:\n        description: .*\n        type: choice\n        options: \[none, owner\]\n        default: none\n/);
  assert.match(text, /\n          POOL: \$\{\{ github\.event_name == 'workflow_dispatch' && inputs\.pool \|\| 'none' \}\}\n/);
  const group = /^  group: mac-compile-.*$/m.exec(text)[0];
  // Per-slot seeds take a unique run group (their jobs serialise by slot); the single seed job keeps the 'seed' group.
  assert.match(group, /inputs\.seed && \(vars\.MAC_CI_SEED_SLOTS == 'on' && github\.run_id \|\| 'seed'\) \|\| .*format\('head-\{0\}', inputs\.sha\)/);
  assert.doesNotMatch(group, /inputs\.pool/);
  assert.match(text, /^  cancel-in-progress: false$/m);
  assert.doesNotMatch(/^run-name: .*$/m.exec(text)[0], /pool/);
  const report = job("report");
  assert.match(report, /^    needs: \[plan, compile\]\n    if: \$\{\{ !cancelled\(\) && /);
  assert.match(report, /RESULT: \$\{\{ needs\.compile\.result \}\}/);
  // mutations the policy refuses
  for (const [from, to] of [
    ["needs.plan.outputs.pool == 'owner' && github.repository", "github.repository"],               // any pool on the owner Macs
    ["  report:\n", "  hosted:\n    runs-on: macos-15\n    steps: []\n  report:\n"],                    // a hosted Mac job beside it
  ]) {
    assert.ok(text.includes(from), from);
    assert.ok(workflowProblems(text.replace(from, to), MAC_COMPILE_PATH).length > 0, `accepted: ${from} -> ${to}`);
  }
});

test("D486: report posts every success; a failure only with no success and no other unfinished or passed run for the head", () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/mac-compile.yml", import.meta.url), "utf8");
  const sh = /^  report:\n(?:    .*\n)*?        run: \|\n((?:          .*\n|\n)+)/m.exec(text)[1].replace(/^          /gm, "");
  assert.doesNotMatch(sh, /\$\{\{/);
  const dir = fs.mkdtempSync("/tmp/mac-compile-report-");
  fs.writeFileSync(`${dir}/gh`, `#!/bin/bash
case "$*" in
  *"/commits/"*"/statuses?"*)
    case "$CURRENT" in
      "") ;;
      unread) echo 'status API unavailable' >&2; exit 1;;
      partial) echo "https://github.com/o/r/actions/runs/11"; echo 'status API unavailable' >&2; exit 1;;
      403-then-success) printf '%s\\n' "https://github.com/o/r/actions/runs/"{10,11};;
      *) echo "https://github.com/o/r/actions/runs/10";;
    esac
    ;;
  *"/actions/runs/10"|*"/actions/runs/11")
    event=workflow_dispatch
    title=$CURRENT
    case "$CURRENT:$*" in
      *"/11") title="mac-compile PR #9 @ $SHA";;
      404:*) echo 'gh: Not Found (HTTP 404)' >&2; exit 1;;
      403:*|403-then-success:*) echo 'gh: Forbidden (HTTP 403)' >&2; exit 1;;
      malformed:*) echo '<invalid>'; exit 0;;
      pr-job:*) jq -n --arg sha "$SHA" '{repository:{full_name:"o/r"},path:".github/workflows/mac-compile-pr.yml",head_sha:$sha,status:"in_progress",event:"pull_request"}'; exit 0;;
      pr-job-other-head:*) jq -n '{repository:{full_name:"o/r"},path:".github/workflows/mac-compile-pr.yml",head_sha:("e" * 40),event:"pull_request"}'; exit 0;;
    esac
    jq -n --arg event "$event" --arg title "$title" '{repository:{full_name:"o/r"},path:".github/workflows/mac-compile.yml",head_branch:"main",
      status:"completed",conclusion:"success",event:$event,display_title:$title}';;
  *"/statuses/"*) printf '%s\\n' "$@" > "$POST";;
  *) exit 1;;
esac
`, { mode: 0o755 });
  try {
    const statusWarning = /::warning::Could not list prior mac-compile statuses/;
    const runWarning = /::warning::Could not verify prior mac-compile run 10/;
    for (const [result, current, state, warning] of [
      ["success", "", "success"], ["skipped", "", ""], ["failure", "", "failure"],
      ["cancelled", "", "failure"], ["failure", "mac-compile PR #9", "failure"],
      ["failure", `mac-compile PR #9 @ ${"d".repeat(40)}`, ""],
      ["failure", "unread", "failure", statusWarning], ["failure", "partial", "", statusWarning],
      // macrev2-1947-6: a deleted earlier run cannot prevent reporting a new failure.
      ["failure", "404", "failure", runWarning], ["failure", "403", "failure", runWarning],
      ["failure", "malformed", "failure", runWarning], ["failure", "403-then-success", "", runWarning],
      // #3032: a success the pull request job published for this head stands; one of another head does not.
      ["failure", "pr-job", ""], ["failure", "pr-job-other-head", "failure"],
    ]) {
      const post = `${dir}/post`; fs.rmSync(post, { force: true });
      const r = spawnSync("bash", ["-c", sh], { encoding: "utf8",
        env: { PATH: `${dir}:${process.env.PATH}`, REPO: "o/r", SHA: "d".repeat(40),
          URL: "run-hosted", PR: "9", POOL: "hosted", RESULT: result, CURRENT: current, POST: post } });
      assert.equal(r.status, 0, `result ${result}, previous run ${current}: ${r.stderr}`);
      const args = fs.existsSync(post) ? fs.readFileSync(post, "utf8") : "";
      assert.equal(/^state=(.*)$/m.exec(args)?.[1] ?? "", state, `result ${result}, previous run ${current}`);
      if (warning) assert.match(r.stderr, warning);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("D486: concurrent reports of the two pools never leave a failure over the other pool's success", () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/mac-compile.yml", import.meta.url), "utf8");
  // For runs identified by SHA, the same workflow lock now covers plan, compile and report in both pools.
  const group = /^  group: mac-compile-.*$/m.exec(text)[0];
  assert.match(group, /format\('head-\{0\}', inputs\.sha\)/);
  assert.doesNotMatch(group, /inputs\.pool/);
  assert.match(text, /^  cancel-in-progress: false$/m);
  assert.match(text, /needs\.plan\.outputs\.already_done != 'true'/);
});

test("1947: only a dispatch naming the head can compile and give Sol proof", async () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/mac-compile.yml", import.meta.url), "utf8");
  const sh = /      - id: pr\n(?:        .*\n)*?        run: \|\n((?:          .*\n|\n)+)/.exec(text)[1].replace(/^          /gm, "");
  const dir = fs.mkdtempSync("/tmp/mac-compile-proof-");
  const sha = "c".repeat(40);
  fs.writeFileSync(`${dir}/gh`, `#!/bin/bash
case "$*" in
  *pulls/9) echo '{"state":"open","base":{"ref":"main"},"head":{"sha":"${sha}","repo":{"full_name":"o/r"}},"user":{"id":11829005},"draft":false}';;
  *statuses*) echo '[]';;
  *) exit 1;;
esac
`, { mode: 0o755 });
  try {
    for (const routes of [["workflow_dispatch", "workflow_run"], ["workflow_run", "workflow_dispatch"]]) {
      const admitted = [];
      for (const event of routes) {
        const out = `${dir}/out`; fs.writeFileSync(out, "");
        const result = spawnSync("bash", ["-c", sh], { env: { PATH: `${dir}:${process.env.PATH}`,
          GITHUB_OUTPUT: out, REPO: "o/r", EVENT: event, PR: "9", SEED: "false", POOL: "owner",
          SHA_INPUT: "", RUN_HEAD: sha, ATTEMPT: "1", OVERFLOW: "false" } });
        if (result.status === 0 && /^sha=/m.test(fs.readFileSync(out, "utf8"))) admitted.push(event);
      }
      assert.deepEqual(admitted, ["workflow_run"], routes.join(" then "));
    }
    const base = { repository: { full_name: "o/r" }, path: ".github/workflows/mac-compile.yml",
      head_branch: "main", status: "completed", conclusion: "success", run_attempt: 1 };
    const runs = {
      10: { ...base, event: "workflow_dispatch", display_title: "mac-compile PR #9" },
      11: { ...base, event: "workflow_run", display_title: `mac-compile ${sha}` },
    };
    const status = (id, state = "success") => ({ context: "mac-compile", state, creator: GATES_APP_BOT,
      target_url: `https://github.com/o/r/actions/runs/${id}` });
    const result = (history, options) => compileResult({
      all: async (path) => {
        if (path === "/actions/runs/11/attempts/1/jobs") return [{
          id: 21, name: "compile", status: "completed", conclusion: "failure", runner_id: 1,
        }];
        if (path === "/check-runs/21/annotations") return [];
        assert.equal(path, `/commits/${sha}/statuses`);
        return history;
      },
      get: async (path) => path.endsWith("/attempts/1") ? { ...base, event: "workflow_run",
        display_title: `mac-compile ${sha}` } : runs[path.split("/").at(-1)],
    }, "o/r", sha, 9, options);
    assert.equal(await result([status(10)]), null, "old SHA-less success cannot suppress the exact run");
    assert.deepEqual(await result([status(10), status(11)]), status(11), "older exact success still counts");
    assert.equal(compileRunProblem(runs[11], "o/r", sha, 9), null, "Sol accepts the exact run");
    assert.notEqual(compileRunProblem(runs[10], "o/r", sha, 9), null);
    assert.deepEqual(await result([status(11, "failure")]), status(11, "failure"));
    assert.equal(await result([status(11, "failure")], { retryFailure: true }), null);
    runs[11] = { ...runs[11], status: "in_progress", conclusion: null, run_attempt: 2 };
    assert.deepEqual(await result([status(11)], { retryFailure: true, ignoreActive: true }), status(11),
      "a fresh attempt of the same run cannot erase its previous success");
    assert.equal((await result([status(11)])).state, "pending", "Sol waits for a genuinely active attempt");
    runs[11] = { ...runs[11], status: "completed", conclusion: "failure" };
    assert.deepEqual(await result([status(11, "failure"), status(11)]), status(11), "the completed older attempt still proves success");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("D486: the plan job compiles a named head on the compile Macs only, and builds a seed there", () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/mac-compile.yml", import.meta.url), "utf8");
  const sh = /      - id: pr\n(?:        .*\n)*?        run: \|\n((?:          .*\n|\n)+)/.exec(text)[1].replace(/^          /gm, "");
  const dir = fs.mkdtempSync("/tmp/mac-compile-plan-");
  const sha = "c".repeat(40);
  fs.writeFileSync(`${dir}/gh`, `#!/bin/bash
case "$*" in
  *pulls/9) printf '{"state":"open","base":{"ref":"main"},"head":{"sha":"${sha}","repo":{"full_name":"o/r"}},"user":{"id":11829005},"draft":%s}\\n' "\${DRAFT:-false}";;
  *) exit 1;;
esac
`, { mode: 0o755 });
  const go = (env) => {
    const out = `${dir}/out`; fs.writeFileSync(out, "");
    const r = spawnSync("bash", ["-c", sh], { encoding: "utf8", env: { PATH: `${dir}:${process.env.PATH}`, GITHUB_OUTPUT: out,
      REPO: "o/r", EVENT: "workflow_dispatch", PR: "9", SEED: "false", GITHUB_SHA: sha, SHA_INPUT: sha, POOL: "owner", ...env } });
    return { status: r.status, out: fs.readFileSync(out, "utf8"), log: r.stdout };
  };
  try {
    assert.match(go({}).out, /^pool=owner$/m);
    assert.equal(go({ DRAFT: "true" }).status, 0, "explicit owner dispatch can still compile a draft");
    for (const POOL of ["none", "auto", "hosted", "elsewhere"]) {
      const r = go({ POOL });
      assert.notEqual(r.status, 0, POOL);
      assert.match(r.log, /hosted compiles are mac-compile-pr\.yml/, POOL);
    }
    assert.notEqual(go({ SHA_INPUT: "" }).status, 0, "a compile names the head");
    assert.match(go({ SEED: "true", PR: "", POOL: "none" }).out, /^pool=owner\npr=0\nsha=.*\nseed=true$/m, "a seed stays on the compile Macs");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("the smoke label is confined to runner-smoke.yml: dispatch-only, owner on main, read-only, 40 minutes", () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/runner-smoke.yml", import.meta.url), "utf8");
  assert.deepEqual(workflowProblems(text, RUNNER_SMOKE_PATH), []);
  assert.ok(text.includes(RUNNER_SMOKE_ROUTE) && text.includes(RUNNER_SMOKE_IF));
  for (const part of ["github.actor_id == '11829005'", "github.actor == 'guanbear'", "github.triggering_actor == 'guanbear'", "github.ref == 'refs/heads/main'", "startsWith(inputs.ref, 'refs/tags/')"]) assert.ok(RUNNER_SMOKE_IF.includes(part), part);
  assert.ok(text.startsWith("# SPDX-License-Identifier: MIT\n"));
  const mutations = [
    ["  workflow_dispatch:\n", "  pull_request:\n  workflow_dispatch:\n"],
    ["  contents: read\n", "  contents: write\n"],
    ["persist-credentials: false", "persist-credentials: true"],
    ["          - smoke-arm64-5\n", "          - smoke-arm64-5\n          - modelplan-mac\n"],
    ["          - smoke-arm64-5\n", "          - smoke-arm64-5\n          - modelplan-mac-nongui # standby\n"],
    ["          - smoke-arm64-5\n", "          - smoke-arm64-5\n          - 'modelplan-mac-nongui'\n"],
    ["        ref: ${{ startsWith(inputs.ref, 'refs/tags/') && inputs.ref || github.sha }}", "        # ref: ${{ startsWith(inputs.ref, 'refs/tags/') && inputs.ref || github.sha }}\n        ref: refs/heads/main"],
    ["        ref: ${{ startsWith(inputs.ref, 'refs/tags/') && inputs.ref || github.sha }}", "        ref: ${{ inputs.ref }}"],
    ["          - smoke-arm64-5\n", "          - smoke-arm64-5\n          -\n            fixture-label\n"],
    ["          - smoke-arm64-5\n", "          - smoke-arm64-5\u00a0# note\n"],
    ["        default: main\n", "        default: main\n          - smoke-arm64-6\n"],
    ["        ref: ${{ startsWith(inputs.ref, 'refs/tags/') && inputs.ref || github.sha }}\n", "        ref: ${{ startsWith(inputs.ref, 'refs/tags/') && inputs.ref || github.sha }}\n          fixture suffix\n"],
    ["        # GitHub compares", "        #\u00a0GitHub compares"],
    [" && github.actor == 'guanbear'", ""],
    [" && github.ref == 'refs/heads/main'", ""],
    ["timeout-minutes: 40", "timeout-minutes: 400"],
    ["      MACOSX_DEPLOYMENT_TARGET: '14.0'\n", "      MACOSX_DEPLOYMENT_TARGET: '14.0'\n      T: ${{ secrets['EXAMPLE'] }}\n"],
    ["      MACOSX_DEPLOYMENT_TARGET: '14.0'\n", "      MACOSX_DEPLOYMENT_TARGET: '14.0'\n      T: ${{ toJSON(secrets) }}\n"],
    ["    timeout-minutes: 40\n", "    timeout-minutes: 40\n    permissions:\n      contents: write\n"],
    ["    timeout-minutes: 40\n", "    timeout-minutes: 40\n    permissions: { contents: write }\n"],
    ["    timeout-minutes: 40\n", "    timeout-minutes: 40\n    permissions: write-all\n"],
    ["    timeout-minutes: 40\n", "    timeout-minutes: 40\n    permissions:\n      contents: read\n"],
    ["          smoke-arm64-[0-9]|smoke-arm64-[0-9][0-9]) ;;", "          smoke-arm64-[0-9]*|*) ;;"],
    ["          smoke-arm64-[0-9]|smoke-arm64-[0-9][0-9]) ;;", "          smoke-arm64-[0-9]|smoke-arm64-[0-9][0-9]|modelplan-mac-*) ;;"],
    ["    - name: Refuse a runner without an opaque name\n", "    - name: Refuse a runner without an opaque name\n      if: ${{ always() && false }}\n"],
    ["    timeout-minutes: 40\n", "    timeout-minutes: 40\n    \"permissions\": {contents: \"write\"}\n"],
    ["    timeout-minutes: 40\n", "    timeout-minutes: 40\n    'permissions': {contents: 'write'}\n"],
    ["    timeout-minutes: 40\n", "    timeout-minutes: 40\n    ? permissions\n    : {contents: write}\n"],
    ["permissions:\n  contents: read\n", "permissions:\n  contents: read\npermissions:\n  contents: write\n"],
    ["    steps:\n    - name: Refuse", "    steps:\n    - permissions: {contents: write}\n      run: echo x\n    - name: Refuse"],
    ["        echo \"ModelPlanCommunityApp linked\"", "        ls -l \"$bin/ModelPlanCommunityApp\""],
    ["          echo \"runner: $RUNNER_NAME, label", "          echo \"${{ runner.name }}\"\n          echo \"runner: label"],
    ["jobs:\n", "jobs:\n  extra:\n    runs-on: [self-hosted, macOS, ARM64, modelplan-mac-nongui]\n    steps: []\n"],
  ];
  for (const [from, to] of mutations) {
    assert.ok(text.includes(from), from);
    assert.ok(HAVE_YAML ? workflowProblems(text.replace(from, to), RUNNER_SMOKE_PATH).length > 0 : true, `accepted: ${from} -> ${to}`);
  }
  assert.deepEqual(runnerSmokeProblems(text.replace("          - smoke-arm64-5\n", "          - smoke-arm64-5 # first\n          - smoke-arm64-6\n")), []);
  assert.ok(runnerSmokeProblems(text.replace("      MACOSX_DEPLOYMENT_TARGET: '14.0'\n", "      MACOSX_DEPLOYMENT_TARGET: '14.0'\n      T: ${{ secrets.X }}\n")).some((p) => p.includes("secrets")));
  // The smoke label and route are refused in any other workflow.
  assert.ok(workflowProblems(text, ".github/workflows/other.yml").length > 0);
  assert.ok(workflowProblems("runs-on: [self-hosted, macOS, ARM64, smoke-arm64-5]\n", ".github/workflows/other.yml").length > 0);
  // Case variants and input-driven routes cannot reach the label from another workflow (labels match case-insensitively).
  for (const route of ["runs-on: [self-hosted, macOS, ARM64, SMOKE-ARM64-5]", "runs-on: ubuntu-latest\n    env:\n      L: Smoke-Arm64-5", "runs-on: ${{ inputs.runner }}", "runs-on: ${{ github.event.inputs.runner }}",
    "runs-on: [${{ vars.R }}]", "runs-on:\n      - ${{ inputs.runner }}", "runs-on:\n      - macOS\n      - ${{ inputs.label }}", "runs-on: [ubuntu-latest, \"${{ inputs.label }}\"]"])
    assert.ok(workflowProblems(`jobs:\n  a:\n    ${route}\n`, ".github/workflows/other.yml").length > 0, route);
  // Safe hosted routes stay legal, including a static matrix (the existing u14 workflow) and the smoke route in its own file.
  for (const route of ["runs-on: ubuntu-24.04", "runs-on: [ubuntu-latest]"]) assert.deepEqual(workflowProblems(`jobs:\n  a:\n    ${route}\n`, ".github/workflows/other.yml"), [], route);
  const staticMatrix = "jobs:\n  a:\n    strategy:\n      matrix:\n        os: [ubuntu-latest, macos-15]\n    runs-on: ${{ matrix.os }}\n";
  assert.deepEqual(workflowProblems(staticMatrix, ".github/workflows/other.yml"), []);
  assert.deepEqual(workflowProblems("jobs:\n  a:\n    strategy:\n      matrix:\n        include:\n          - os: ubuntu-latest\n    runs-on: ${{ matrix.os }}\n", ".github/workflows/other.yml"), []);
  const evMatrix = (e) => `jobs:\n  a:\n    strategy:\n      matrix:\n        os: ${e}\n    runs-on: \${{ matrix.os }}\n`;
  assert.deepEqual(workflowProblems(evMatrix("${{ fromJSON(!contains(fromJSON('[\"pull_request\"]'), github.event_name) && '[\"ubuntu-latest\",\"macos-latest\"]' || '[\"ubuntu-latest\"]') }}"), ".github/workflows/other.yml"), []);
  for (const e of ["${{ fromJSON(github.event_name == 'push' && '[\"a\"]' || inputs.rows) }}", "${{ fromJSON(github.event_name == 'push' && '[\"smoke-arm64-5\"]' || '[\"b\"]') }}", "${{ fromJSON(github.event_name == 'push' && '[\"a b\"]' || '[\"b\"]') }}", "${{ github.ref_name }}"])
    assert.ok(workflowProblems(evMatrix(e), ".github/workflows/other.yml").length > 0 || !HAVE_YAML, e);
  // macrevc-1107-1: a matrix that comes from an input or any expression, or a key it does not define, cannot be resolved statically.
  for (const bad of [
    "on:\n  workflow_dispatch:\n    inputs:\n      matrix:\n        type: string\njobs:\n  a:\n    strategy:\n      matrix: ${{ fromJSON(inputs.matrix) }}\n    runs-on: ${{ matrix.os }}\n",
    "jobs:\n  a:\n    strategy:\n      matrix:\n        os: ${{ fromJSON(inputs.os) }}\n    runs-on: ${{ matrix.os }}\n",
    "jobs:\n  a:\n    strategy:\n      matrix:\n        include: ${{ fromJSON(inputs.rows) }}\n    runs-on: ${{ matrix.os }}\n",
    "jobs:\n  a:\n    strategy:\n      matrix:\n        os: [\"${{ inputs.os }}\"]\n    runs-on: ${{ matrix.os }}\n",
    "jobs:\n  a:\n    runs-on: ${{ matrix.os }}\n",
    "jobs:\n  a:\n    strategy:\n      matrix:\n        os: [ubuntu-latest]\n    runs-on: ${{ matrix.other }}\n",
    "jobs:\n  a:\n    runs-on: ${{ github.event_name == 'push' && 'ubuntu-latest' || 'macos-15' }}\n",
    "jobs:\n  a:\n    \"runs-on\": ${{ fromJSON(inputs.r) }}\n",
    "jobs:\n  a:\n    runs-on: { group: g, labels: \"${{ inputs.l }}\" }\n",
    "jobs:\n  a:\n    runs-on: [self-hosted, \"${{ needs.p.outputs.l }}\"]\n",
  ]) assert.ok(workflowProblems(bad, ".github/workflows/other.yml").length > 0 || !HAVE_YAML, bad);
  // macrevc-1107-2: quoted keys, YAML complex keys and duplicate keys are read as the parser reads them.
  const ruleSmoke = (extra) => workflowProblems(text.replace("    timeout-minutes: 40\n", `    timeout-minutes: 40\n${extra}`), RUNNER_SMOKE_PATH);
  for (const extra of ['    "permissions": {contents: "write"}\n', "    'permissions': { 'contents': 'write' }\n", '    "permissions": "write-all"\n', '    "permissions": {"contents": "read"}\n']) assert.ok(ruleSmoke(extra).length > 0, extra);
  // macrevc-1107-3: only an opaque smoke-arm64-N runner name is accepted, and it is refused unprinted.
  const guard = text.slice(text.indexOf("        case \"${RUNNER_NAME:-}\""), text.indexOf("        echo \"HEADLESS_SCRATCH"));
  const sh = (name) => spawnSync("bash", ["-c", guard.replace(/^ {8}/gm, "")], { env: { RUNNER_NAME: name, PATH: process.env.PATH }, encoding: "utf8" });
  for (const ok of ["smoke-arm64-5", "smoke-arm64-12"]) assert.equal(sh(ok).status, 0, ok);
  for (const bad of ["", "Guans-Mac-mini", "guan-macbook.local", "modelplan-mac-arm64-1", "smoke-arm64-5x", "SMOKE-ARM64-5", "smoke-arm64-", "smoke-arm64-123", "x-smoke-arm64-5"]) {
    const r = sh(bad);
    assert.equal(r.status, 1, bad);
    assert.ok(!bad || bad === "smoke-arm64-" || !(r.stdout + r.stderr).includes(bad), `printed ${bad}`);
  }
  assert.ok(text.includes('echo "runner: $RUNNER_NAME, label $SMOKE_LABEL'));
});

test("macrevc-1107-3: after a rejected runner name no step runs, so the name never reaches a log, summary or artifact (parser independent)", () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/runner-smoke.yml", import.meta.url), "utf8");
  assert.deepEqual(runnerSmokeNameLeakProblems(text), []);
  const reportIf = "      if: ${{ always() && steps.guard.outcome == 'success' }}\n";
  for (const [from, to] of [
    [reportIf, "      if: ${{ always() }}\n"],                                              // the original leak
    [reportIf, "      if: ${{ always() && steps.guard.outcome != 'cancelled' }}\n"],       // runs after a failed guard
    [reportIf, "      if: ${{ steps.guard.outcome == 'success' }}\n"],                      // not the reviewed condition
    [reportIf, ""],
    ["      id: guard\n", "      id: other\n"],
    ["    - name: Start the clock", "    - if: ${{ failure() }}\n      run: echo \"$RUNNER_NAME\"\n    - name: Start the clock"],
    ["    - name: Start the clock", "    - if: ${{ always() }}\n      run: echo hi\n    - name: Start the clock"],
    ["    - name: Start the clock", "    - run: echo \"${{ runner.name }}\"\n    - name: Start the clock"],
    ["        echo \"ModelPlanCommunityApp linked\"", "        echo \"$RUNNER_NAME\""],
  ]) {
    assert.ok(text.includes(from), from);
    assert.ok(runnerSmokeNameLeakProblems(text.replace(from, to)).length > 0, `accepted: ${from} -> ${to}`);
    if (HAVE_YAML) assert.ok(workflowProblems(text.replace(from, to), RUNNER_SMOKE_PATH).length > 0, `workflowProblems accepted: ${from}`);
  }
  // Behaviour on a synthetic host-like name: the guard is the only step that can run, and it does not print the name.
  const guardOut = spawnSync("bash", ["-c", text.slice(text.indexOf("        case \"${RUNNER_NAME:-}\""), text.indexOf("        echo \"HEADLESS_SCRATCH")).replace(/^ {8}/gm, "")], { env: { RUNNER_NAME: "Synthetic-Host-Mini", PATH: process.env.PATH }, encoding: "utf8" });
  assert.equal(guardOut.status, 1);
  assert.ok(!(guardOut.stdout + guardOut.stderr).includes("Synthetic-Host"));
});

test("desktop.yml queue-scope declares 'GUI share not needed' for the merge gate, as valid YAML", () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/desktop.yml", import.meta.url), "utf8");
  const m = /^      - name: GUI share not needed\n        if: \$\{\{ steps\.scope\.outputs\.gui != 'true' \}\}\n        run: (.*)\n/m.exec(text);
  assert.ok(m, "the step rules.mjs guiLegState relies on must exist in queue-scope, gated on gui != 'true'");
  assert.ok(text.indexOf(m[0]) > text.indexOf("\n  queue-scope:") && text.indexOf(m[0]) < text.indexOf("\n  gui-scope:"), "inside queue-scope");
  assert.ok(!/: /.test(m[1]) && !/ #/.test(m[1]), "a plain scalar with ': ' is a YAML error (this broke desktop.yml at 7df3cedc)");
});

test("native-headless warms from a seed script read from main, and only a main dispatch publishes", () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/trusted-mac.yml", import.meta.url), "utf8");
  const job = text.split("\n  native-headless:\n")[1].split("\n  transport:\n")[0];
  // The script never comes from the workspace (the merge-queue commit): it is a separate sparse checkout of main.
  assert.match(job, /uses: actions\/checkout@[0-9a-f]{40}[^\n]*\n {6}with:\n {8}ref: main\n {8}path: \.trusted-main\n {8}sparse-checkout: scripts\/mac-compile\n {8}persist-credentials: false/);
  const calls = [...job.matchAll(/run: bash "([^"]+)" (\w+)/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(calls, [["$GITHUB_WORKSPACE/.trusted-main/scripts/mac-compile/headless-seed.sh", "restore"], ["$GITHUB_WORKSPACE/.trusted-main/scripts/mac-compile/headless-seed.sh", "publish"]]);
  assert.ok(!/bash scripts\//.test(job) && !/bash "?\$GITHUB_WORKSPACE\/scripts/.test(job), "no seed script from the workspace");
  const publish = job.split("name: Publish the build seed")[1].split("run:")[0];
  assert.ok(publish.includes("github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main'") && publish.includes("success()"));
  // restore comes before the first build; publish right after the last build and before any test runs, so a later
  // cap or cancel cannot lose the seed.
  const at = (needle) => { const i = job.indexOf(needle); assert.ok(i >= 0, needle); return i; };
  const publishAt = at("headless-seed.sh\" publish");
  assert.ok(at("headless-seed.sh\" restore") < at("swift build --package-path desktop/native --scratch-path \"$HEADLESS_SCRATCH\""));
  assert.ok(publishAt > at("--scratch-path \"$HEADLESS_SCRATCH\" --jobs 2 --build-tests"));
  for (const later of ["swift test --package-path", "swift run --package-path", "Synthetic fixture integrity"]) assert.ok(publishAt < at(later), later);
  assert.equal((job.replace(/^\s*#.*$/gm, "").match(/--build-tests/g) ?? []).length, 1);
});

test("native-headless builds once into one scratch path and starts SwiftPM only where it must", () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/trusted-mac.yml", import.meta.url), "utf8");
  // Commands only: comment lines may name what the job no longer does.
  const job = text.split("\n  native-headless:\n")[1].split("\n  transport:\n")[0].replace(/^\s*#.*$/gm, "");
  const seed = fs.readFileSync(new URL("../mac-compile/headless-seed.sh", import.meta.url), "utf8");
  // One scratch path, the one the seed script restores and publishes.
  assert.match(job, /echo "HEADLESS_SCRATCH=\$RUNNER_TEMP\/headless-build" >> "\$GITHUB_ENV"/);
  assert.match(seed, /\|headless_build\|\$RUNNER_TEMP\/headless-build"/);
  const swift = [...job.matchAll(/swift (build|run|test)( list)? [^\n]*/g)].map((m) => m[0]);
  for (const call of swift) assert.ok(call.includes('--scratch-path "$HEADLESS_SCRATCH"'), call);
  assert.doesNotMatch(job, /app-integration-tests|swift test list|--product ModelPlanCommunityApp/);
  // Builds: the native package once, the app integration package (tests and every product) once.
  assert.equal(swift.filter((c) => c.startsWith("swift build") && !c.includes("--show-bin-path")).length, 2);
  // The headless share comes from the sources and is verified against what actually ran.
  assert.match(job, /"\$partition" static-list --package app-integration > /);
  assert.match(job, /"\$partition" plan --static --package app-integration --leg headless/);
  assert.match(job, /"\$partition" verify --static --package app-integration --leg headless/);
  // The GUI leg (job native) keeps its own build and `swift test list`: its share is "everything else".
  const gui = text.split("\n  native:\n")[1].split("\n  native-headless:\n")[0];
  assert.match(gui, /swift test list --package-path "\$pkg" --scratch-path "\$scratch" --skip-build/);
});

const WF_DIR = new URL("../../.github/workflows/", import.meta.url);
const workflows = () => fs.readdirSync(WF_DIR).filter((f) => /\.ya?ml$/.test(f)).map((f) => [f, fs.readFileSync(new URL(f, WF_DIR), "utf8")]);

test("D254: every macOS PR leg has a path gate (workflow-level list excluding markdown, or a scope-output if)", () => {
  for (const [f, text] of workflows()) assert.deepEqual(macPathGateProblems(text, `.github/workflows/${f}`), [], f);
  const pr = "on:\n  pull_request:\n  push:\n  workflow_dispatch:\n";
  const job = (iff) => `jobs:\n  a:\n${iff}    runs-on: macos-latest\n`;
  assert.ok(macPathGateProblems(pr + job("")).some((p) => p.includes("macOS job a")), "ungated job");
  assert.ok(macPathGateProblems(pr + job("    if: github.event_name != 'pull_request' || !github.event.pull_request.draft\n")).length > 0, "draft guard is not a path gate");
  assert.deepEqual(macPathGateProblems(pr + job("    if: ${{ github.event_name != 'pull_request' || needs.checks.outputs.mac == 'true' }}\n")), []);
  assert.deepEqual(macPathGateProblems("on:\n  pull_request:\n    paths:\n      - 'a/**'\n      - '!**/*.md'\n  push:\n" + job("")), []);
  assert.ok(macPathGateProblems("on:\n  pull_request:\n    paths:\n      - 'a/**'\n  push:\n" + job("")).length > 0, "paths list without the markdown exclusion");
  assert.deepEqual(macPathGateProblems("on:\n  workflow_dispatch:\n" + job("")), []);
});

test("D254: desktop.yml Mac jobs are narrowed by pr-scope; the GUI leg stays label/dispatch only", () => {
  const text = fs.readFileSync(new URL("desktop.yml", WF_DIR), "utf8");
  for (const name of ["cockpit-spi-tests", "app-smoke", "native-headless"]) {
    const block = text.slice(text.indexOf(`\n  ${name}:\n`)).split(/\n  [a-z][\w-]*:\n/)[1] ?? "";
    assert.match(block, /needs\.pr-scope\.outputs\.mac == 'true'/, name);
    assert.match(block, /github\.event_name != 'pull_request' \|\|/, `${name} keeps merge_group, push and dispatch unfiltered`);
  }
});

test("D254: merge_group, push, schedule and dispatch are never path-filtered or cancelled", () => {
  for (const [f, text] of workflows()) {
    assert.deepEqual(nonPrFilterProblems(text), [], f);
    assert.deepEqual(prCancelProblems(text), [], f);
    const conc = text.match(/^concurrency:\n(?:[ \t]+.*\n)+/m)?.[0] ?? "";
    if (/^\s+cancel-in-progress:\s*\$\{\{.*pull_request/m.test(conc)) assert.doesNotMatch(conc, /github\.sha/, f);
  }
  assert.deepEqual(prCancelProblems("on:\n  pull_request:\nconcurrency:\n  group: g-${{ github.event.pull_request.number }}\n  cancel-in-progress: true\n"), [], "pull_request-only workflow");
  assert.ok(prCancelProblems("on:\n  pull_request:\n  push:\nconcurrency:\n  group: g-${{ github.event.pull_request.number || github.sha }}\n  cancel-in-progress: true\n").length > 0);
  assert.ok(nonPrFilterProblems("on:\n  merge_group:\n    paths: [a]\n").length > 0);
  assert.ok(nonPrFilterProblems("on:\n  push:\n    paths: ['a', '!**/*.md']\n").length > 0);
});

test("2422: required heavy families skip draft scope and rerun on ready (U10 runs once, U11 defers WebKit), and retain path scope", { skip: !HAVE_YAML }, () => {
  const required = ["desktop", "official-visuals", "transport-fuzz", "u10-candidate", "u11-cockpit",
    "u11a-aggregate", "u14-engine-drive", "u14-harness", "u4-swift-wire", "u4b-engine-client", "u6-engine-store-core"];
  for (const family of required) {
    const { doc } = parseWorkflowYaml(fs.readFileSync(new URL(family + ".yml", WF_DIR), "utf8"));
    const title = doc["run-name"].replace(/^\$\{\{\s*|\s*\}\}$/g, "");
    const runTitle = (event_name, draft) => new Function("github", "inputs", "return " + title)({
      event_name, event: { pull_request: { draft } },
    }, {});
    // U11 still decides visual scope and reports its result on drafts.
    const onDrafts = ["u10-candidate", "u11-cockpit"].includes(family);
    assert.equal(runTitle("pull_request", true), family === "u10-candidate" ? "Ready-only CI: ready PR" : "Ready-only CI deferred: draft PR (no ready proof)", family);
    assert.equal(runTitle("pull_request", false), "Ready-only CI: ready PR", family);
    assert.equal(runTitle("merge_group", false), "", family);
    const scope = doc.jobs["queue-scope"];
    const condition = scope.if.replace(/^\$\{\{\s*|\s*\}\}$/g, "");
    const enabled = (event_name, draft, inputs = {}, head = "o/r") => new Function("github", "inputs", "return " + condition)({
      event_name, repository: "o/r", event: { pull_request: { draft, head: { repo: { full_name: head } } } },
    }, inputs);
    assert.equal(enabled("pull_request", true), onDrafts, family);
    assert.equal(enabled("pull_request", true, {}, "fork/r"), onDrafts, `${family}: fork draft`);
    assert.equal(enabled("pull_request", false, {}, "fork/r"), true, `${family}: ready fork PR`);
    assert.equal(enabled("pull_request", false), true, family);
    if (onDrafts) {
      // A skipped required check would pass GitHub, so the draft run reports the result too.
      const result = new Function("github", "inputs", "always", "return " + doc.jobs.result.if.replace(/^\$\{\{\s*|\s*\}\}$/g, ""));
      const reports = (draft) => result({ event_name: "pull_request", event: { pull_request: { draft } } }, {}, () => true);
      assert.deepEqual([reports(true), reports(false)], [true, true], `${family}: result`);
    }
    assert.equal(enabled("merge_group", false), true, family);
    for (const queue_run of ["true", "false"]) assert.equal(enabled("merge_group", false, { queue_run }), false, `${family}: the shared decision replaces the local one`);
    assert.equal(doc.on.pull_request.types.includes("ready_for_review"), family !== "u10-candidate", family);
    assert.ok(doc.on.pull_request.types.includes("synchronize"), family);
    const paths = scope.steps.find((step) => step.id === "scope").env.QUEUE_PATHS;
    const matches = new RegExp(paths);
    assert.equal(matches.test("scripts/unrelated-test.mjs"), false, family);
    if (["desktop", "u10-candidate"].includes(family)) {
      assert.equal(matches.test("desktop/native/Sources/ModelPlanShell/Example.swift"), true, family);
    }
    // #3336: these have no push run; QUEUE_PATHS alone is their path scope (merge-gates.test.mjs holds the watched lists).
    const noPush = { "official-visuals": "desktop/official-visuals/x.svg", "transport-fuzz": "cli/internal/appserver/x.go",
      "u11-cockpit": "desktop/cockpit/src/example.ts", "u11a-aggregate": "scripts/u11a-aggregate.py", "u14-harness": "tools/u14/x.py" }[family];
    if (noPush) {
      assert.equal(doc.on.push, undefined, family);
      assert.equal(matches.test(noPush), true, family);
    } else assert.ok(doc.on.push.paths.length, family);
    assert.equal(doc.on.merge_group, undefined, family);
    assert.equal(doc.on.workflow_call.inputs.queue_run.type, "string", family);
  }
});

test("2422: PR-triggered workflows can cancel superseded work, except queued repo checks", { skip: !HAVE_YAML }, () => {
  for (const [file, text] of workflows()) {
    const { doc } = parseWorkflowYaml(text);
    if (!doc?.on || !Object.hasOwn(doc.on, "pull_request")) continue;
    // #2564: lifecycle wakes are independent so an intervening release cannot cancel invalidation.
    const probe = file === "merge-gates-probe.yml";
    if (probe) {
      assert.deepEqual([doc.concurrency, Object.keys(doc.jobs)], [undefined, ["probe", "invalidate"]], file);
      assert.match(doc.jobs.probe.concurrency.group, /github\.run_id/);
      assert.equal(doc.jobs.probe.concurrency["cancel-in-progress"], false);
      assert.equal(doc.jobs.invalidate.concurrency, undefined);
      // #2570: owner-approved write permissions belong only to this inline,
      // checkout-free invalidator. Pin the execution surface and reviewed script.
      assert.deepEqual(Object.keys(doc).sort(), ["jobs", "name", "on", "permissions"]);
      assert.deepEqual(doc.permissions, {});
      assert.equal(doc.jobs.probe.permissions, undefined);
      const invalidate = doc.jobs.invalidate;
      assert.deepEqual(invalidate.permissions, { "pull-requests": "write", contents: "write" });
      assert.deepEqual(Object.keys(invalidate).sort(), ["if", "permissions", "runs-on", "steps", "timeout-minutes"]);
      assert.equal(invalidate["runs-on"], "ubuntu-latest");
      assert.equal(invalidate["timeout-minutes"], 2);
      assert.equal(invalidate.steps.length, 1);
      const step = invalidate.steps[0];
      assert.deepEqual(Object.keys(step).sort(), ["env", "name", "run"]);
      assert.equal(step.name, "Remove queue admission and disable auto-merge");
      assert.deepEqual(step.env, {
        GH_TOKEN: "${{ github.token }}",
        PR_ID: "${{ github.event.pull_request.node_id }}",
      });
      assert.equal(stepRunHash(step.run), "d6999f50283367f3", "only the reviewed inline GraphQL script may run");
      continue;
    }
    const concurrency = probe ? doc.jobs.probe.concurrency : doc.concurrency;
    assert.ok(concurrency, file);
    assert.match(concurrency.group, /github\.event\.pull_request\.number/, file);
    if (file === "repo-checks.yml") {
      assert.equal(concurrency.queue, "max");
      // #2740: the evidence lookup is read-only and answers pull_request alone; without its answer every step runs.
      assert.deepEqual(doc.permissions, { contents: "read", "pull-requests": "read", issues: "read", actions: "read" });
      const { checks } = doc.jobs, proof = checks.steps.filter((step) => step.id === "proof");
      assert.deepEqual([checks.permissions, checks.if, proof.length], [undefined, "${{ " + PUSH_SKIP + " }}", 1]);
      assert.equal(proof[0].if, "${{ github.event_name == 'pull_request' }}");
      assert.deepEqual(proof[0].env, { GITHUB_TOKEN: "${{ github.token }}" });
      assert.equal(checks.steps[1], proof[0], "it runs before repository code");
      for (const step of checks.steps) assert.ok(!/proof/.test(step.if ?? "") || step.if.includes("steps.proof.outputs.reuse != 'true'") || step.name === "Full checks reused", step.name);
      continue;
    }
    if (file === "mac-compile-pr.yml") {
      // #3032: a running Mac job is never cancelled; only the waiting run of the same pull request is replaced.
      assert.equal(concurrency["cancel-in-progress"], false);
      assert.equal(concurrency.queue, undefined);
      continue;
    }
    assert.ok(concurrency["cancel-in-progress"] === true ||
      concurrency["cancel-in-progress"].includes("github.event_name == 'pull_request'"), file);
  }
});

product.test("#3535: U11 defers WebKit on a draft push and runs all shards on ready at the same head", { skip: !HAVE_YAML }, (t) => {
  const { doc } = parseWorkflowYaml(fs.readFileSync(new URL("u11-cockpit.yml", WF_DIR), "utf8"));
  const step = doc.jobs["queue-scope"].steps.find(({ id }) => id === "scope");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "u11-scope-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const script = 'git() { echo desktop/cockpit/src/example.ts; }\n' + step.run;
  assert.equal(step.env.DRAFT, "${{ github.event.pull_request.draft }}");
  for (const [action, draft] of [["synchronize", true], ["ready_for_review", false]]) {
    assert.ok(doc.on.pull_request.types.includes(action));
    const output = path.join(dir, action);
    const result = spawnSync("bash", ["-c", script], {
      encoding: "utf8",
      env: {
        ...process.env, ...step.env, EVENT: "pull_request", DRAFT: String(draft),
        GITHUB_WORKSPACE: fileURLToPath(new URL("../../", import.meta.url)),
        RUNNER_TEMP: dir, GITHUB_OUTPUT: output,
      },
    });
    assert.equal(result.status, 0, result.stderr);
    const decisions = fs.readFileSync(output, "utf8").trim().split("\n");
    assert.deepEqual(decisions.sort(), [`run=${!draft}`, "visual=true"]);
    const condition = doc.jobs["webkit-shard"].if.replace(/^\$\{\{\s*|\s*\}\}$/g, "");
    const enabled = new Function("needs", "inputs", "cancelled", "return " + condition.replace("needs.queue-scope", "needs.scope"))(
      { scope: { outputs: { run: decisions[0].split("=")[1] } } }, {}, () => false);
    assert.deepEqual(enabled ? doc.jobs["webkit-shard"].strategy.matrix.shard : [], draft ? [] : [...WEBKIT_SHARDS]);
  }
});

test("U11 cockpit webkit: the suite is sharded and one aggregate job named webkit keeps the gate's single result", () => {
  const text = fs.readFileSync(new URL("u11-cockpit.yml", WF_DIR), "utf8");
  const jobs = text.slice(text.indexOf("\njobs:\n"));
  const block = (name) => new RegExp(`^  ${name}:\\n((?:(?:    .*)?\\n)+)`, "m").exec(jobs)?.[1] ?? "";
  const shard = block("webkit-shard"), agg = block("webkit");
  assert.ok(shard, "a webkit-shard job runs the Playwright shards");
  const list = /^\s+shard: \[([\d, ]+)\]$/m.exec(shard)?.[1].split(",").map((n) => Number(n.trim()));
  assert.ok(list && list.length >= 4 && list.every((n, i) => n === i + 1), "matrix shard: [1..N] with N >= 4");
  assert.match(shard, /fail-fast: false/);
  assert.deepEqual(list, [...WEBKIT_SHARDS], "the matrix and the merge gate (queue-mac.mjs WEBKIT_SHARDS) name the same shards");
  // The test run splits by the matrix's own size: a copied number could differ from it.
  const split = `--shard=${"$"}{{ matrix.shard }}/${"$"}{{ strategy.job-total }}`;
  assert.equal(shard.split(split).length - 1, 1, "the run passes --shard=<i>/<matrix size>");
  assert.equal(shard.split("--shard=").length - 1, 1, "no other --shard split");
  assert.ok(shard.includes(`timeout-minutes: 25
        run: npm run test:webkit --prefix desktop/cockpit -- ${split} --reporter=dot,../tests/cockpit/shard-reporter.mjs`),
    "the timed run adds the reporter alongside Playwright's CI output");
  assert.match(shard, /^      matrix:\n        shard: \[[\d, ]+\]\n {4}steps:$/m, "one matrix key, so strategy.job-total is the shard count");
  assert.match(shard, /^    name: webkit-shard \/ \$\{\{ matrix\.shard \}\}$/m, "shard jobs are named so the gate table matches them");
  assert.match(shard, /^    timeout-minutes: \d+$/m);
  assert.match(shard, /needs\.queue-scope\.outputs\.run == 'true'/);
  assert.ok(agg, "the aggregate keeps the job name webkit");
  assert.match(agg, /needs: \[queue-scope, webkit-shard\]/);
  assert.match(agg, /needs\.queue-scope\.outputs\.run == 'true'/);
  assert.match(agg, /needs\.webkit-shard\.result/);
  assert.match(agg, /^    timeout-minutes: \d+$/m);
  assert.doesNotMatch(agg, /playwright/, "the aggregate runs no tests");
  assert.match(shard, /npm run test:webkit --prefix desktop\/cockpit -- --shard=/);
  assert.match(agg, /\[ "\$SHARDS" = success \]/);
  assert.match(text, /--project=behaviour te-models\.spec\.mjs --grep 'TE display visual evidence'/);
});

test("D254: the PR-triggered Mac workflows carry the PR-only cancel and the shared-Mac legs call the pinned trusted-mac", () => {
  for (const f of ["desktop.yml", "u6-engine-store-core.yml", "u11-cockpit.yml", "official-visuals.yml", "transport-fuzz.yml", "u11a-aggregate.yml", "u14-harness.yml"]) {
    const text = fs.readFileSync(new URL(f, WF_DIR), "utf8");
    assert.match(text, /cancel-in-progress: \$\{\{ github\.event_name == 'pull_request'/, f);
  }
});

product.test("D254: trusted-mac.yml changes only together with a pin to exactly that content (callers and the runner group pin its SHA)", () => {
  const pin = /workflows\/trusted-mac\.yml@([0-9a-f]{40})/g;
  const callers = workflows().filter(([, text]) => /uses: .*workflows\/trusted-mac\.yml@/.test(text));
  const pins = callers.flatMap(([, text]) => [...text.matchAll(pin)].map((m) => m[1])).sort();
  assert.ok(pins.length > 0 && new Set(pins).size === 1, "every caller uses the same immutable SHA");

  const git = (...args) => spawnSync("git", args, { encoding: "utf8" });
  const previous = git("show", "origin/main:" + TRUSTED_MAC_PATH);
  if (previous.status !== 0) return; // No origin/main in a source archive or shallow checkout.
  const findPins = git("grep", "-h", "-o", "-E", "workflows/trusted-mac[.]yml@[0-9a-f]{40}", "origin/main", "--", ".github/workflows");
  assert.equal(findPins.status, 0, "origin/main has immutable caller pins");
  const basePins = [...findPins.stdout.matchAll(pin)].map((m) => m[1]).sort();
  const current = fs.readFileSync(TRUSTED_MAC_PATH, "utf8");
  const samePins = JSON.stringify(pins) === JSON.stringify(basePins);
  if (previous.stdout === current && samePins) return;

  const sha = pins[0];
  const pinned = git("show", `${sha}:${TRUSTED_MAC_PATH}`);
  assert.equal(pinned.status, 0, `pinned commit ${sha} is not in this checkout`);
  if (samePins && previous.stdout === pinned.stdout && callers.every(([, text]) =>
    text.includes("# Issue #2459 pin placeholder: replace every trusted-mac SHA below after the new callee lands and is approved."))) {
    // The #2459 staging PR changes only the inactive callee definition. The follow-up changes every pin
    // together, and this test then requires the new pin to contain exactly the landed definition.
    return;
  }
  assert.equal(pinned.stdout, current, `pin ${sha} must carry the current trusted-mac.yml`);
});

test("D254 pr-scope reads NUL-separated paths: tab, quote, newline and unicode names under desktop/native still run the Macs; failures fail closed", () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/desktop.yml", import.meta.url), "utf8");
  const block = text.slice(text.indexOf("\n  pr-scope:\n"));
  const sh = /run: \|\n((?:          .*\n|\n)+)/.exec(block.slice(block.indexOf("- id: scope")))[1].replace(/^          /gm, "");
  const macPaths = /MAC_PATHS: (.*)\n/.exec(text)[1];
  assert.doesNotMatch(text, /tr '\\0' '\\n'/, "no NUL-to-newline conversion of a path list");
  assert.match(text, /gui_test_selection\.py select --nul --changed/, "the GUI selector splits the NUL list itself");
  assert.doesNotMatch(sh, /name-only(?![^\n]*-z)/, "every name-only list is NUL-separated");
  const dir = fs.mkdtempSync("/tmp/d254-scope-"), tmp = fs.mkdtempSync("/tmp/d254-tmp-");
  const git = (...a) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...a], { cwd: dir, encoding: "utf8" });
  try {
    git("init", "-q", "-b", "main");
    fs.writeFileSync(`${dir}/README.md`, "x\n"); git("add", "-A"); git("commit", "-qm", "base");
    const scope = (files, extraEnv = {}) => {
      git("checkout", "-q", "-B", "pr", "main");
      for (const f of files) { fs.mkdirSync(`${dir}/${f.split("/").slice(0, -1).join("/")}`, { recursive: true }); fs.writeFileSync(`${dir}/${f}`, "y\n"); }
      git("add", "-A"); git("commit", "-qm", "pr");
      git("checkout", "-q", "-B", "merge", "main"); git("merge", "-q", "--no-ff", "-m", "m", "pr");
      const out = `${dir}.out`; fs.writeFileSync(out, "");
      const r = spawnSync("bash", ["-c", sh], { cwd: dir, env: { PATH: process.env.PATH, GITHUB_WORKSPACE: process.cwd(), MAC_PATHS: macPaths, RUNNER_TEMP: tmp, GITHUB_OUTPUT: out, ...extraEnv }, encoding: "utf8" });
      return { status: r.status, out: fs.readFileSync(out, "utf8").trim() };
    };
    for (const name of ["desktop/native/with\ttab.swift", 'desktop/native/with"quote.swift', "desktop/native/with\nnewline.swift", "desktop/native/\u00fcn\u00efcode-\u4e2d.swift"])
      assert.deepEqual(scope([name]), { status: 0, out: "mac=true" }, JSON.stringify(name));
    assert.deepEqual(scope(["docs/a.txt", "desktop/native/only.md"]), { status: 0, out: "mac=false" }, "no Mac path, markdown only");
    assert.deepEqual(scope(["docs/with\ttab.txt"]), { status: 0, out: "mac=false" });
    const distribution = "desktop/native/tools/distribution/test_developer_id.py";
    assert.deepEqual(scope([distribution]), { status: 0, out: "mac=false" });
    assert.deepEqual(scope([distribution, "desktop/native/a.swift"]), { status: 0, out: "mac=true" });
    // A failing diff stops the step instead of emitting mac=false.
    const bad = scope(["desktop/native/a.swift"], { GIT_DIR: `${dir}/nowhere` });
    assert.notEqual(bad.status, 0);
    assert.doesNotMatch(bad.out, /mac=false/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(`${dir}.out`, { force: true }); fs.rmSync(tmp, { recursive: true, force: true }); }
});

test("no workflow step asserts with a bare '! command' (bash exempts it from set -e, so a failure stays green)", () => {
  const dir = new URL("../../.github/workflows/", import.meta.url);
  for (const f of fs.readdirSync(dir)) {
    if (!/\.(ya?ml)$/.test(f)) continue;
    const lines = fs.readFileSync(new URL(f, dir), "utf8").split("\n");
    lines.forEach((l, i) => assert.doesNotMatch(l, /^\s+!\s+(grep|test|\[)/, `${f}:${i + 1} use an explicit if ...; then exit 1; fi`));
  }
});

test("Xcode selector: self-hosted needs 26.6 build 17F113, hosted keeps the image's newest", () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/trusted-mac.yml", import.meta.url), "utf8");
  const scripts = [...text.matchAll(/python3 - <<'PYCODE'\n([\s\S]*?)\n *PYCODE/g)].map((m) => m[1].replace(/^ {8}/gm, ""));
  assert.equal(scripts.length, 3);
  const run = (apps, runnerEnv) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xcode-"));
    for (const [name, version, build] of apps) {
      fs.mkdirSync(path.join(dir, name, "Contents"), { recursive: true });
      const plist = (k, v) => `<?xml version="1.0"?><plist version="1.0"><dict><key>${k}</key><string>${v}</string></dict></plist>`;
      fs.writeFileSync(path.join(dir, name, "Contents/Info.plist"), plist("CFBundleShortVersionString", version));
      if (build) fs.writeFileSync(path.join(dir, name, "Contents/version.plist"), plist("ProductBuildVersion", build));
    }
    const out = path.join(dir, "env");
    return { r: scripts.map((code) => spawnSync("python3", ["-I", "-c", code], { encoding: "utf8", env: { PATH: process.env.PATH, XCODE_APPS_DIR: dir, GITHUB_ENV: out, RUNNER_ENVIRONMENT: runnerEnv } })), out, dir };
  };
  const good = run([["Xcode_26.6.app", "26.6", "17F113"], ["Xcode_26.3.app", "26.3", "17C529"]], "self-hosted");
  for (const r of good.r) assert.equal(r.status, 0, r.stderr);
  assert.match(fs.readFileSync(good.out, "utf8"), /Xcode_26\.6\.app\/Contents\/Developer/);
  for (const r of run([["Xcode_26.6.app", "26.6", "17F999"]], "self-hosted").r) assert.match(r.stderr, /Xcode 26\.6 \(17F113\) is not installed/);
  for (const r of run([["Xcode_26.6.app", "26.6", ""]], "self-hosted").r) assert.notEqual(r.status, 0);
  for (const r of run([["Xcode_26.3.app", "26.3", "17C529"]], "self-hosted").r) assert.notEqual(r.status, 0);
  const hosted = run([["Xcode_26.3.app", "26.3", "17C529"]], "github-hosted");
  for (const r of hosted.r) assert.equal(r.status, 0, r.stderr);
  assert.match(fs.readFileSync(hosted.out, "utf8"), /Xcode_26\.3\.app/);
});

test("packaging workflows pin Xcode 26.6 (17F113) instead of selecting the newest installed Xcode", () => {
  const dir = new URL("../../.github/workflows/", import.meta.url);
  for (const f of ["desktop.yml", "u10-candidate.yml", "macos-distribution.yml"]) {
    const text = fs.readFileSync(new URL(f, dir), "utf8");
    assert.doesNotMatch(text, /Select (the )?newest installed Xcode/i, `${f} selects the newest Xcode`);
    assert.doesNotMatch(text, /max\(candidates\)/, `${f} picks the max Xcode version`);
    assert.match(text, /WANT_VERSION, WANT_BUILD = '26\.6', '17F113'/, `${f} must pin Xcode 26.6 (17F113)`);
    assert.match(text, /is not installed on this runner/, `${f} must fail when the pinned Xcode is absent`);
    assert.match(text, /'xcodebuild', '-version'/, `${f} must log xcodebuild -version`);
  }
});

test("the merge-queue native-headless leg is hosted and a hosted merge-queue run requires Xcode 26.6 (17F113)", () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/trusted-mac.yml", import.meta.url), "utf8");
  const job = text.slice(text.indexOf("\n  native-headless:\n"));
  const guard = job.slice(job.indexOf("- name: Require Xcode 26.6 (17F113) on a hosted merge-queue run"));
  assert.ok(guard.length < job.length, "the guard step exists in native-headless");
  assert.match(guard, /if: \$\{\{ github\.event_name == 'merge_group' && runner\.environment == 'github-hosted' \}\}/);
  assert.match(guard, /Xcode 26\\\.6\$/);
  assert.match(guard, /17F113/);
  assert.doesNotMatch(TRUSTED_MAC_ROUTE, /native-headless'\) && github\.event_name == 'merge_group'/);
});

test("the nightly schedule reaches the GUI Mac without the actor gate only from desktop.yml on main with the nightly cron, for the GUI tasks (D169, D193)", () => {
  // A scheduled run's actor is whoever last changed the cron (the merge-queue bot), so the owner-actor gate would
  // send the nightly to hosted macOS. github.workflow_ref is the caller's identity, github.event.schedule the cron.
  const bypass = "(github.repository == 'modelplan/modelplan' && github.event_name == 'schedule' && github.ref == 'refs/heads/main' && github.workflow_ref == 'modelplan/modelplan/.github/workflows/desktop.yml@refs/heads/main' && github.event.schedule == '23 9 * * *' && (inputs.task == 'native' || inputs.task == 'native-owner-gui'))";
  const ownerGate = "(github.repository == 'modelplan/modelplan' && github.actor_id == '11829005' && github.actor == 'guanbear' && github.triggering_actor == 'guanbear')";
  const gui = TRUSTED_MAC_ROUTE.split("|| (inputs.os == 'ubuntu-latest'")[0].split("&& (inputs.task != 'native-headless'")[1];
  assert.ok(gui.includes(`(${ownerGate} || ${bypass}) && (((github.event_name == 'pull_request'`), "owner gate OR the narrow nightly bypass, then the event list");
  assert.equal(TRUSTED_MAC_ROUTE.split(bypass).length - 1, 1, "one bypass only");
  assert.ok(gui.includes("((inputs.task == 'native' || inputs.task == 'native-owner-gui') && github.event_name == 'schedule' && github.ref == 'refs/heads/main')"));
  assert.equal(gui.split("github.event_name == 'schedule'").length - 1, 2, "schedule appears in the bypass and the GUI-task clause only");
  // The cron the route names is exactly the one desktop.yml declares, and desktop.yml declares only that one.
  const desktop = fs.readFileSync(new URL("../../.github/workflows/desktop.yml", import.meta.url), "utf8");
  assert.deepEqual([...desktop.matchAll(/^\s+- cron: "([^"]+)"/gm)].map((m) => m[1]), ["23 9 * * *"]);
  assert.equal(workflows().filter(([, t]) => /^\s+- cron:/m.test(t) && /trusted-mac\.yml@/.test(t)).length, 1, "desktop.yml is the only scheduled caller of trusted-mac.yml");
  // Evaluate the bypass for synthetic events: only the nightly passes.
  const base = { repo: "modelplan/modelplan", event: "schedule", ref: "refs/heads/main", wf: "modelplan/modelplan/.github/workflows/desktop.yml@refs/heads/main", cron: "23 9 * * *", task: "native" };
  const pass = (e) => e.repo === "modelplan/modelplan" && e.event === "schedule" && e.ref === "refs/heads/main" && e.wf === "modelplan/modelplan/.github/workflows/desktop.yml@refs/heads/main" && e.cron === "23 9 * * *" && (e.task === "native" || e.task === "native-owner-gui");
  assert.ok(pass(base) && pass({ ...base, task: "native-owner-gui" }));
  for (const bad of [{ cron: "0 3 * * *" }, { wf: "modelplan/modelplan/.github/workflows/other.yml@refs/heads/main" }, { wf: "modelplan/modelplan/.github/workflows/desktop.yml@refs/heads/x" }, { event: "workflow_dispatch" }, { event: "push" }, { event: "pull_request" }, { repo: "fork/modelplan" }, { ref: "refs/heads/x" }, { task: "native-headless" }, { task: "probe" }, { task: "u11-native" }]) assert.ok(!pass({ ...base, ...bad }), JSON.stringify(bad));
  for (const part of ["github.event_name == 'schedule'", "github.workflow_ref == 'modelplan/modelplan/.github/workflows/desktop.yml@refs/heads/main'", "github.event.schedule == '23 9 * * *'", "github.ref == 'refs/heads/main'", "github.repository == 'modelplan/modelplan'", "inputs.task == 'native-owner-gui'"]) assert.ok(bypass.includes(part), part);
});

// D488 (owner 2026-11-28): merge-queue GUI legs only for the group tail. gui-defer runs only in merge_group runs whose
// GUI share is needed, before the GUI jobs; its covered step is the one rules.mjs guiLegState reads; the pinned
// trusted-mac.yml is untouched.
test("D488: desktop.yml gui-defer gates the queue's GUI legs and declares the covered step", async () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/desktop.yml", import.meta.url), "utf8");
  const job = (name) => new RegExp(`^  ${name}:\\n((?:(?:    .*)?\\n)+)`, "m").exec(text)?.[1] ?? "";
  const R = await import("../merge-gates/rules.mjs");
  const defer = job(R.GUI_DEFER_JOB);
  assert.ok(defer, "gui-defer job");
  assert.match(defer, /^    needs: gui-scope\n    if: \$\{\{ !cancelled\(\) && github\.event_name == 'merge_group' && needs\.gui-scope\.result == 'success' && needs\.gui-scope\.outputs\.run == 'true' \}\}\n    runs-on: ubuntu-latest\n/m);
  // Under the merge queue's 90 min check timeout and the gate's 85 min group wait; the script's own deadline is 70 min.
  const timeout = Number(/\n    timeout-minutes: (\d+)\n/.exec(defer)?.[1]);
  assert.ok(timeout > 70 && timeout < 85, String(timeout));
  assert.match(defer, /\n    outputs:\n      own: \$\{\{ steps\.defer\.outputs\.own \}\}\n/);
  assert.match(defer, /\n      - id: defer\n        env:\n          GITHUB_TOKEN: \$\{\{ github\.token \}\}\n        run: node scripts\/merge-gates\/gui-defer\.mjs\n/);
  const step = new RegExp(`\\n      - name: ${R.GUI_COVERED_STEP}\\n        if: \\$\\{\\{ steps\\.defer\\.outputs\\.own == 'false' \\}\\}\\n        run: (.*)\\n`).exec(defer);
  assert.ok(step, "the covered step rules.mjs guiLegState relies on, gated on own == 'false'");
  assert.ok(!/: /.test(step[1]) && !/ #/.test(step[1]), "plain YAML scalar");
  assert.doesNotMatch(defer, /secrets\./, "only the run's own token");
  assert.ok(text.indexOf("\n  gui-defer:") > text.indexOf("\n  gui-scope:") && text.indexOf("\n  gui-defer:") < text.indexOf("\n  native:"));
  // The pinned reusable workflow is still the only GUI route.
  const pins = new Set([...text.matchAll(/uses: modelplan\/modelplan\/\.github\/workflows\/trusted-mac\.yml@([0-9a-f]{40})/g)].map((m) => m[1]));
  assert.deepEqual([...pins], ["166ab3a817fcfd373c8c3564893a8f7fdfac1d98"]);
  // Evaluate the GUI jobs' `if` for the queue's cases with a tiny evaluator over the expression's own terms.
  const cond = /\n    if: \$\{\{ (.*) \}\}\n/.exec(job("native"))[1];
  const queueTerm = "(github.event_name != 'merge_group' || (needs.gui-defer.result == 'success' && needs.gui-defer.outputs.own == 'true'))";
  assert.ok(cond.includes(queueTerm));
  const evalTerm = (event, result, own) => event !== "merge_group" || (result === "success" && own === "true");
  assert.equal(evalTerm("merge_group", "success", "true"), true, "tail or doubt: own GUI leg");
  assert.equal(evalTerm("merge_group", "success", "false"), false, "covered: no GUI leg");
  assert.equal(evalTerm("merge_group", "failure", ""), false, "defer failed: no GUI leg (the gate fails the group)");
  assert.equal(evalTerm("merge_group", "skipped", ""), false);
  assert.equal(evalTerm("workflow_dispatch", "skipped", ""), true, "dispatch, PR GUI leg (D481) and nightly unchanged");
  assert.equal(evalTerm("schedule", "skipped", ""), true);
});

test("#3389: the merge gate's workflow token cannot write statuses; only the App publishes them", () => {
  const text = fs.readFileSync(new URL("../../" + MERGE_GATES_PATH, import.meta.url), "utf8");
  assert.doesNotMatch(text, /statuses:\s*write|write-all/);
});

test("workflow policy: merge-gates.yml runs on GitHub-hosted runners only (#2737)", () => {
  const text = fs.readFileSync(new URL("../../" + MERGE_GATES_PATH, import.meta.url), "utf8");
  assert.deepEqual(workflowProblems(text, MERGE_GATES_PATH), []);
  assert.deepEqual(mergeGatesProblems(text), []);
  assert.doesNotMatch(text, /self-hosted|MERGE_GATES_RUNNER|runner_probe/);
  const evaluator = parseWorkflowYaml(text).doc.jobs;
  const step = Object.values(evaluator).flatMap(job => job.steps).find(s => s.run === "node scripts/merge-gates/evaluate.mjs");
  assert.equal(step.env.RELEASE_NOTES_MODE, "${{ vars.RELEASE_NOTES_MODE }}");
  const RETIRED = `runs-on: \${{ github.ref == 'refs/heads/main' && vars.MERGE_GATES_RUNNER != 'hosted' && fromJSON('["self-hosted","Linux","ARM64","modelplan-gates"]') || 'ubuntu-latest' }}`;
  const variants = [
    text.replace("on:\n  issue_comment:", "on:\n  pull_request:\n  issue_comment:"),
    text.replace("  workflow_dispatch:\n", "  workflow_dispatch:\n  push:\n"),
    text.replace("runs-on: ubuntu-latest", RETIRED),
    text.replace("runs-on: ubuntu-latest", "runs-on: [self-hosted, Linux, ARM64, modelplan-gates]"),
    text.replace("runs-on: ubuntu-latest", "runs-on: modelplan-gates"),
    text.replace("persist-credentials: false", "persist-credentials: true"),
    text + "  second:\n    " + RETIRED + "\n",
    text.replace("GITHUB_TOKEN: ${{ steps.gates_app.outputs.token || github.token }}", "GITHUB_TOKEN: ${{ secrets.X }}"),
    text.replace("    environment: merge-gates\n", ""),
    text.replace("secrets.GATES_APP_PRIVATE_KEY", "secrets.OTHER_KEY"),
    text.replace("actions/create-github-app-token@f418cff399f7aef4c2f0ad47e25ca7a6abbdd6fc", "actions/create-github-app-token@v3"),
    // macrevb-1501-1: the minted token must not be rendered into a script or read by any other step
    text.replace(`run: 'echo "merge-gates token source - modelplan-gates App"'`, 'run: echo "${{ steps.gates_app.outputs.token }}"'),
    text.replace("if: ${{ steps.gates_app.outcome == 'success' }}", "if: ${{ steps.gates_app.outputs.token != '' }}"),
  ];
  for (const v of variants) assert.ok(workflowProblems(v, MERGE_GATES_PATH).length > 0, v.slice(0, 60));
  assert.match(text, /actions\/create-github-app-token@[0-9a-f]{40}/);
  assert.match(text, /GITHUB_TOKEN: \$\{\{ steps\.gates_app\.outputs\.token \|\| github\.token \}\}/, "falls back to github.token");
});


test("merge gate runner policy rejects reserved labels and structural bypasses", { skip: !HAVE_YAML }, () => {
  const other = ".github/workflows/other.yml";
  for (const route of ["modelplan-gates", "[self-hosted, Linux, modelplan-gates]", "\n      - self-hosted\n      - modelplan-gates", "MODELPLAN-GATES", '"modelplan-gat\\u0065s"']) {
    const text = `name: probe\non: push\njobs:\n  test:\n    runs-on: ${route}\n    steps:\n      - run: echo ok\n`;
    assert.ok(workflowProblems(text, other).some((x) => /gates runner label|self-hosted/.test(x)), route);
  }
  const escapedKey = 'on: push\njobs:\n  test:\n    "runs\\u002don": modelplan-gates\n';
  assert.ok(workflowProblems(escapedKey, other).some((x) => x.includes("gates runner label")));
  const matrix = `on: push\njobs:\n  test:\n    runs-on: \${{ matrix.runner }}\n    strategy:\n      matrix:\n        runner: [ubuntu-latest, modelplan-gates]\n    steps:\n      - run: echo ok\n`;
  assert.ok(workflowProblems(matrix, other).some((x) => x.includes("gates runner label")));
  const text = fs.readFileSync(new URL("../../" + MERGE_GATES_PATH, import.meta.url), "utf8");
  assert.deepEqual(workflowProblems(text, MERGE_GATES_PATH), []);
  const cases = [
    [text.replace("\njobs:\n", "\njobs:\n  extra:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ok\n"), "publisher job"],
    [text.replace("    runs-on: ubuntu-latest\n", "    runs-on: macos-15\n"), "publisher job"],
    [text.replace("  issue_comment:", "  'push':\n  issue_comment:"), "may start only"],
    [text.replace("GITHUB_TOKEN: \${{ steps.gates_app.outputs.token || github.token }}", "GITHUB_TOKEN: \${{ secrets['EXAMPLE'] }}"), "may not use secrets"],
    [text.replace("GITHUB_TOKEN: \${{ steps.gates_app.outputs.token || github.token }}", "GITHUB_TOKEN: \${{ format('{0}{1}', 'x', secrets.EXAMPLE) }}"), "may not use secrets"],
    [text.replace("GITHUB_TOKEN: \${{ steps.gates_app.outputs.token || github.token }}", "GITHUB_TOKEN: \${{ format('}}', secrets.EXAMPLE) }}"), "may not use secrets"],
    [text.replace("\njobs:\n", "\njobs:\n  reuse:\n    uses: ./.github/workflows/other.yml\n    secrets: inherit\n"), "may not use secrets"],
    [text.replace("          persist-credentials: false\n", "").replace("      - run: node scripts/merge-gates/evaluate.mjs", "      - name: unrelated\n        run: echo ok\n        with:\n          persist-credentials: false\n      - run: node scripts/merge-gates/evaluate.mjs"), "on that checkout"],
    [text.replace("persist-credentials: false", "persist-credentials: true"), "on that checkout"],
  ];
  for (const [fixture, expected] of cases) assert.ok(workflowProblems(fixture, MERGE_GATES_PATH).some((x) => x.includes(expected)), expected);
});

test("D547: a trusted-mac caller with the literal ubuntu-latest is Linux-only; an output or expression can never supply the runner (macrev2-1467-5)", async () => {
  const { draftGuardProblems, runsOnProblems } = await import("../workflow-policy.mjs");
  const caller = (os) => `name: x\non:\n  pull_request:\n  workflow_dispatch:\njobs:\n  j:\n    uses: modelplan/modelplan/.github/workflows/trusted-mac.yml@4deed09e82cbd57cdf864ff917735b237cfa6822\n    with:\n      task: t\n      os: ${os}\n`;
  assert.deepEqual(draftGuardProblems(caller("ubuntu-latest")), [], "literal Linux caller");
  assert.equal(draftGuardProblems(caller("macos-15")).length, 1, "macOS caller needs the draft guard");
  assert.equal(draftGuardProblems(caller("${{ matrix.os }}")).length, 1, "a matrix value stays a macOS job");
  assert.equal(draftGuardProblems(caller("${{ needs.mac-tail.outputs.os }}")).length, 1, "an output stays a macOS job");
  // A job output can never become the runner label: only literal arrays selected by github.event_name resolve statically.
  const doc = (os) => ({ jobs: { j: { "runs-on": "${{ matrix.os }}", strategy: { matrix: { os } } } } });
  assert.deepEqual(runsOnProblems(doc("${{ fromJSON(github.event_name != 'pull_request' && '[\"ubuntu-latest\",\"macos-latest\"]' || '[\"ubuntu-latest\"]') }}"), "x.yml"), [], "literal two-array selector");
  for (const bad of ["${{ needs.mac-tail.outputs.os }}", "${{ fromJSON(needs.mac-tail.outputs.mac == 'true' && needs.mac-tail.outputs.os || 'ubuntu-latest') }}",
    "${{ needs.mac-tail.outputs.mac == 'true' && '[\"macos-15\"]' || '[\"ubuntu-latest\"]' }}"])
    assert.notEqual(runsOnProblems(doc(bad), "x.yml").length, 0, bad);
});

// CI hang review 2026-12-04: swift test / xcodebuild test steps in macOS jobs need their own timeout-minutes.
const stepsDoc = (extra, runsOn = "macos-15") => ({ jobs: { a: { "runs-on": runsOn, steps: [{ name: "Tests", run: "swift test --package-path x", ...extra }] } } });

test("a swift test step in a macOS job needs timeout-minutes", () => {
  assert.equal(stepTimeoutProblems(stepsDoc({}), "w.yml").length, 1);
  assert.deepEqual(stepTimeoutProblems(stepsDoc({ "timeout-minutes": 15 }), "w.yml"), []);
  assert.equal(stepTimeoutProblems({ jobs: { a: { "runs-on": "self-hosted", strategy: { matrix: { os: ["macos-latest"] } }, steps: [{ name: "T", run: "xcodebuild -scheme X test" }] } } }, "w.yml").length, 1);
});

test("a continued xcodebuild or swift test command is seen (macrevc-1485-2)", () => {
  const doc = (run, extra = {}) => ({ jobs: { a: { "runs-on": "macos-15", steps: [{ name: "T", run, ...extra }] } } });
  const continued = "xcodebuild -scheme X \\\n  -destination 'platform=macOS' \\\n  test";
  assert.equal(stepTimeoutProblems(doc(continued), "w.yml").length, 1, "multiline xcodebuild test without a timeout is rejected");
  assert.deepEqual(stepTimeoutProblems(doc(continued, { "timeout-minutes": 10 }), "w.yml"), [], "the same step with a timeout passes");
  assert.equal(stepTimeoutProblems(doc("swift \\\n  test --jobs 2"), "w.yml").length, 1);
  assert.deepEqual(stepTimeoutProblems(doc("xcodebuild -scheme X \\\n  build"), "w.yml"), [], "build-only stays green");
  assert.deepEqual(stepTimeoutProblems(doc("xcodebuild -scheme X build-for-testing"), "w.yml"), [], "build-for-testing is a build");
  // through the real YAML parser
  const parsed = parseWorkflowYaml("jobs:\n  a:\n    runs-on: macos-15\n    steps:\n      - name: T\n        run: |\n          xcodebuild -scheme X \\\n            test\n");
  if (parsed.doc) assert.equal(stepTimeoutProblems(parsed.doc, "w.yml").length, 1);
});

test("swift test list, build-only steps and non-macOS jobs are not flagged", () => {
  const doc = { jobs: { a: { "runs-on": "macos-15", steps: [{ run: "swift test list --skip-build" }, { run: "swift build --build-tests" }] }, b: { "runs-on": "ubuntu-24.04", steps: [{ run: "swift test" }] } } };
  assert.deepEqual(stepTimeoutProblems(doc, "w.yml"), []);
});

test("the baseline spares only the unchanged step of its own job; copies and edits need a timeout (macrevc-1485-3)", () => {
  const baseline = { "w.yml::a::Tests": stepRunHash("swift test --package-path x") };
  assert.deepEqual(stepTimeoutProblems(stepsDoc({}), "w.yml", baseline), [], "the original passes");
  assert.equal(stepTimeoutProblems(stepsDoc({ run: "swift test --package-path x --jobs 2" }), "w.yml", baseline).length, 1, "edited run text");
  assert.equal(stepTimeoutProblems(stepsDoc({ name: "New tests" }), "w.yml", baseline).length, 1, "new name");
  const step = { name: "Tests", run: "swift test --package-path x" };
  const copiedJob = { jobs: { a: { "runs-on": "macos-15", steps: [step] }, b: { "runs-on": "macos-15", steps: [{ ...step }] } } };
  const jobProblems = stepTimeoutProblems(copiedJob, "w.yml", baseline);
  assert.equal(jobProblems.length, 1, "an exact copy in a new job needs its own timeout");
  assert.match(jobProblems[0], /job b/);
  const twice = { jobs: { a: { "runs-on": "macos-15", steps: [step, { ...step }] } } };
  assert.equal(stepTimeoutProblems(twice, "w.yml", baseline).length, 1, "a second copy in the same job too");
});

test("the repository baseline matches the workflows: every listed step still exists unchanged", () => {
  const baseline = JSON.parse(fs.readFileSync(new URL("../step-timeout-baseline.json", import.meta.url), "utf8"));
  const found = new Map();
  for (const f of fs.readdirSync(new URL("../../.github/workflows/", import.meta.url)).filter((x) => /\.ya?ml$/.test(x))) {
    const parsed = parseWorkflowYaml(fs.readFileSync(new URL(`../../.github/workflows/${f}`, import.meta.url), "utf8"));
    if (!parsed.doc) return;
    for (const s of stepsNeedingTimeout(parsed.doc, `.github/workflows/${f}`)) found.set(s.key, s.hash);
  }
  assert.deepEqual(Object.fromEntries(found), baseline, "no stale entries, no unlisted step without a timeout");
});

test("the trusted-mac GUI leg step is budgeted, watchdogged, logged and reports a hang as infrastructure", () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/trusted-mac.yml", import.meta.url), "utf8");
  const parsed = parseWorkflowYaml(text);
  if (!parsed.doc) return;
  const steps = parsed.doc.jobs.native.steps;
  const step = steps.find((s) => /^App integration tests, GUI leg/.test(s.name));
  assert.equal(step["timeout-minutes"], "${{ inputs.task == 'native' && 45 || 30 }}");
  assert.equal(step.env.GUI_STEP_BUDGET_S, "${{ inputs.task == 'native' && 2700 || 1800 }}");
  assert.match(step.run, /deadline=\$\(\(GUI_STEP_BUDGET_S - 90 - SECONDS\)\)/, "derived from the budget");
  assert.doesNotMatch(step.run, /deadline=120/, "no fixed floor that can outlast the Actions budget");
  assert.match(step.run, /gui-watchdog\.pl "\$deadline" "\$@"/, "the watchdog stops the whole process group");
  for (const cmd of ['guarded "build"', 'guarded "test listing"', 'guarded "test run"']) assert.ok(step.run.includes(cmd), `${cmd} runs under the watchdog`);
  assert.doesNotMatch(step.run.replace(/guarded\(\)[\s\S]*?\n        }\n/, ""), /^\s*swift (build|test)/m, "no swift command of the step runs outside the watchdog");
  assert.match(step.run, /GUI_LEG_HANG=the \$LEG GUI leg hung in its \$label and was stopped after/);
  assert.match(step.run, /GUI_LEG_HANG=the \$LEG GUI leg hung before its \$label started/, "a spent budget is reported before a command that cannot finish");
  assert.doesNotMatch(step.run.slice(step.run.indexOf("guarded() {"), step.run.indexOf('guarded "build"')), /::error|exit 1/, "the GUI step itself never fails for a hang: the log upload and the report step follow");
  const report = steps.find((s) => /^Infrastructure: GUI leg hang/.test(s.name));
  assert.ok(steps.indexOf(report) > steps.indexOf(step) + 1, "the report comes after the log upload");
  assert.match(report.if, /!cancelled\(\)/);
  assert.match(report.run, /::error title=infrastructure: GUI leg hang::infrastructure: \$GUI_LEG_HANG/);
  assert.match(report.run, /exit 1/);
  assert.deepEqual(stepTimeoutProblems(parsed.doc, ".github/workflows/trusted-mac.yml", {}).filter((p) => /GUI leg/.test(p)), []);
  const upload = steps[steps.indexOf(step) + 1];
  assert.equal(upload.uses, "actions/upload-artifact@v4");
  assert.match(upload.if, /!cancelled\(\)/);
  assert.match(upload.with.path, /app-integration-\*\.log/, "the GUI test log is uploaded even after a failure");
});

// Replay of the real step script with stub swift/python3 (macrevc-1485-1/-4): the hang paths end cleanly with GUI_LEG_HANG
// recorded (the next steps upload the log and report the infrastructure failure), a real test failure keeps its own status.
function replayGuiStep({ budget, swiftTest = "exit 0", swiftBuild = "exit 0", swiftList = "exit 0", minRun, leg = "owner-gui", only = "full", verify = 0 }) {
  const parsed = parseWorkflowYaml(fs.readFileSync(new URL("../../.github/workflows/trusted-mac.yml", import.meta.url), "utf8"));
  if (!parsed.doc) return null;
  const step = parsed.doc.jobs.native.steps.find((s) => /^App integration tests, GUI leg/.test(s.name));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gui-step-"));
  try {
    const bin = path.join(dir, "bin");
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, "swift"), `#!/bin/bash\nif [ "$1" = build ]; then echo "Compiling"; ${swiftBuild}; fi\nif [ "$1" = test ] && [ "$2" = list ]; then echo "Mod.Cls/testA"; ${swiftList}; fi\nif [ "$1" = test ] && [ "$2" != list ]; then echo "Test Case started"; ${swiftTest}; fi\nexit 0\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, "python3"), `#!/bin/bash\nif [ "$2" = plan ]; then for a in "$@"; do [ "$prev" = --args ] && echo --skip > "$a"; prev=$a; done; fi\nif [ "$2" = verify ]; then echo verified >> ${dir}/calls; exit ${verify}; fi\nexit 0\n`, { mode: 0o755 });
    const script = path.join(dir, "step.sh");
    fs.writeFileSync(script, step.run);
    fs.writeFileSync(path.join(dir, "env"), "");
    const root = new URL("../../", import.meta.url).pathname;
    const started = Date.now();
    const r = spawnSync("bash", ["--noprofile", "--norc", "-e", "-o", "pipefail", script], {
      cwd: root, encoding: "utf8", timeout: 60000,
      env: { PATH: `${bin}:${process.env.PATH}`, RUNNER_TEMP: dir, GITHUB_ENV: path.join(dir, "env"), GITHUB_STEP_SUMMARY: path.join(dir, "summary"), LEG: leg, GUI_ONLY: only, GUI_STEP_BUDGET_S: String(budget), ...(minRun ? { GUI_MIN_RUN_S: String(minRun) } : {}) },
    });
    const calls = fs.existsSync(path.join(dir, "calls")) ? fs.readFileSync(path.join(dir, "calls"), "utf8") : "";
    return { status: r.status, out: r.stdout + r.stderr, env: fs.readFileSync(path.join(dir, "env"), "utf8"), calls, seconds: (Date.now() - started) / 1000,
      log: fs.existsSync(path.join(dir, "app-integration-owner-gui.log")) ? fs.readFileSync(path.join(dir, "app-integration-owner-gui.log"), "utf8") : "",
      prep: fs.existsSync(path.join(dir, "app-integration-owner-gui.prep.log")) ? fs.readFileSync(path.join(dir, "app-integration-owner-gui.prep.log"), "utf8") : "" };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test("#3053 replay: the hosted leg records its proof only after its whole share ran and was checked", () => {
  const hosted = (over = {}) => { const r = replayGuiStep({ budget: 900, leg: "hosted-gui", ...over }); return r && [r.status, /^HOSTED_GUI_PROVEN=full$/m.test(r.env), r.calls]; };
  if (!hosted()) return;
  assert.deepEqual(hosted(), [0, true, "verified\n"]);
  assert.deepEqual(hosted({ verify: 1 }), [1, false, "verified\n"], "a class that did not run, or a failed or skipped one");
  assert.deepEqual(hosted({ swiftTest: "exit 7" }), [7, false, ""], "a failed test");
  assert.deepEqual(hosted({ swiftBuild: "exit 3" }), [3, false, ""]);
  assert.deepEqual(hosted({ only: "SomeTests" }), [0, false, "verified\n"], "a narrowed selection is no full proof");
  assert.deepEqual(hosted({ leg: "owner-gui" }), [0, false, "verified\n"]);
  assert.deepEqual(hosted({ budget: 100, swiftTest: "sleep 300", minRun: 1 }), [0, false, ""], "a hang");
});

test("replay: a hung test run ends the step cleanly with the hang recorded and the log kept, long before the Actions budget", () => {
  const r = replayGuiStep({ budget: 100, swiftTest: "sleep 300", minRun: 1 });
  if (!r) return;
  assert.equal(r.status, 0, r.out);
  assert.match(r.env, /^GUI_LEG_HANG=the owner-gui GUI leg hung in its test run and was stopped after \d+s/m);
  assert.match(r.log, /Test Case started/, "the log up to the hang is kept");
  assert.equal(r.calls, "", "the share check is not run on a hung leg");
  assert.ok(r.seconds < 30, `stopped at the derived deadline, took ${r.seconds}s`);
});

test("replay: a late start with almost no budget left is reported up front instead of running a test that cannot finish", () => {
  const r = replayGuiStep({ budget: 95, swiftTest: "sleep 300" });
  if (!r) return;
  assert.equal(r.status, 0, r.out);
  assert.match(r.env, /^GUI_LEG_HANG=the owner-gui GUI leg hung before its build started/m);
  assert.doesNotMatch(r.log, /Test Case started/);
});

test("replay controls: a real test failure keeps its status and records no hang; a pass runs the share check", () => {
  const failed = replayGuiStep({ budget: 600, swiftTest: "exit 1" });
  if (!failed) return;
  assert.equal(failed.status, 1, failed.out);
  assert.equal(failed.env, "");
  const passed = replayGuiStep({ budget: 600, swiftTest: "exit 0" });
  assert.equal(passed.status, 0, passed.out);
  assert.equal(passed.env, "");
  assert.match(passed.calls, /verified/);
});

test("replay: a hung build or a hung test listing is stopped at the derived deadline with its output kept (macrevc-1485-1)", () => {
  const build = replayGuiStep({ budget: 100, swiftBuild: "sleep 300", minRun: 1 });
  if (!build) return;
  assert.equal(build.status, 0, build.out);
  assert.match(build.env, /^GUI_LEG_HANG=the owner-gui GUI leg hung in its build and was stopped after \d+s/m);
  assert.match(build.prep, /Compiling/, "the build output up to the hang is kept for the artifact");
  assert.equal(build.log, "", "no tests started");
  assert.ok(build.seconds < 30, `took ${build.seconds}s`);
  const list = replayGuiStep({ budget: 100, swiftList: "sleep 300", minRun: 1 });
  assert.equal(list.status, 0, list.out);
  assert.match(list.env, /^GUI_LEG_HANG=the owner-gui GUI leg hung in its test listing and was stopped after \d+s/m);
  assert.equal(list.calls, "");
  assert.ok(list.seconds < 30, `took ${list.seconds}s`);
});

test("replay controls: a failing build keeps its status, no hang is recorded", () => {
  const r = replayGuiStep({ budget: 600, swiftBuild: "exit 2" });
  if (!r) return;
  assert.equal(r.status, 2, r.out);
  assert.equal(r.env, "");
});

test("D587 WP2: the train clause admits only main's train.yml, and every train leg refuses a hosted runner", () => {
  const route = TRUSTED_MAC_ROUTE;
  assert.ok(route.startsWith("runs-on: ${{ " + TRAIN_MAC_CLAUSE + " || (inputs.task == 'u11-native'"), "the train clause comes first and leaves the rest unchanged");
  assert.equal(TRAIN_MAC_CLAUSE.split("train.yml").length, 2, "only main train can match the train clause");
  for (const gate of ["github.repository == 'modelplan/modelplan'", "github.workflow_ref == 'modelplan/modelplan/.github/workflows/train.yml@refs/heads/main'",
    "github.ref == 'refs/heads/main' && github.ref_protected", "(github.event_name == 'push' || github.event_name == 'workflow_dispatch')", "vars.MAC_CI_RUNNER_V2 == 'self-hosted'",
    "inputs.os == 'macos-latest'", "((inputs.task == 'native' || inputs.task == 'perf') && vars.MAC_CI_GUI == 'enabled')"])
    assert.ok(TRAIN_MAC_CLAUSE.includes(gate), gate);
  assert.doesNotMatch(TRAIN_MAC_CLAUSE, /pull_request|merge_group|schedule/, "no PR, queue or schedule event reaches the train clause");
  // GUI work (native, perf) takes the GUI label; every other train task the non-GUI one.
  const labels = /&& fromJSON\(\(inputs\.task == 'native' \|\| inputs\.task == 'perf'\) && '(\[[^\]]*\])' \|\| '(\[[^\]]*\])'\) \|\| \(inputs\.task == 'u11-native'/.exec(route);
  assert.ok(labels, "train labels");
  assert.ok(JSON.parse(labels[1]).includes("modelplan-mac-gui"));
  assert.deepEqual(JSON.parse(labels[2]), ["self-hosted", "macOS", "ARM64", "modelplan-mac-nongui"]);
  const reusable = fs.readFileSync(new URL("../../.github/workflows/trusted-mac.yml", import.meta.url), "utf8");
  const guardStep = reusable.slice(reusable.indexOf("    - name: Train legs run on the owner Macs only, for main's train.yml only (D587)"), reusable.indexOf("        fi\n", reusable.indexOf("RUNNER_ENVIRONMENT\" = github-hosted")) + 11).replace(/^    /, "");
  for (const job of ["native", "u11-native", "perf"]) {
    const body = reusable.split(`\n  ${job}:\n`)[1].split(/\n  [a-z][a-z0-9-]*:\n/)[0];
    const guard = body.indexOf("- name: Train legs run on the owner Macs only, for main's train.yml only (D587)");
    assert.ok(guard > 0, job);
    assert.ok(guard < body.indexOf("- uses: actions/checkout@v4"), `${job}: the exact caller check precedes the checkout`);
    assert.ok(body.slice(guard).startsWith(guardStep), `${job}: the same guard step everywhere`);
  }
  // macrevc-1543-2: expression == ignores case, the guard compares exactly. Run its script for each identity.
  const script = guardStep.split("run: |\n")[1].split("\n").map((l) => l.replace(/^ {8}/, "")).join("\n");
  const exact = { GITHUB_REPOSITORY: "modelplan/modelplan", GITHUB_WORKFLOW_REF: "modelplan/modelplan/.github/workflows/train.yml@refs/heads/main", GITHUB_REF: "refs/heads/main", RUNNER_ENVIRONMENT: "self-hosted", TASK: "native", OS: "macos-latest" };
  const runGuard = (over) => spawnSync("bash", ["-c", script], { env: { PATH: process.env.PATH, ...exact, ...over } }).status;
  assert.equal(runGuard({}), 0, "main's own train on an owner Mac");
  assert.equal(runGuard({ RUNNER_ENVIRONMENT: "github-hosted", OS: "macos-15", TASK: "u11-native" }), 0, "a called hosted workflow's macos-15 leg stays hosted");
  assert.equal(runGuard({ RUNNER_ENVIRONMENT: "github-hosted", OS: "macos-15", TASK: "perf" }), 0, "the train's measurement runs on a hosted Mac");
  assert.equal(runGuard({ RUNNER_ENVIRONMENT: "github-hosted", TASK: "perf" }), 1, "the owner Mac's route never measures on a hosted one");
  for (const over of [{ GITHUB_REF: "refs/heads/MAIN" }, { GITHUB_REF: "refs/heads/Main" }, { GITHUB_WORKFLOW_REF: "modelplan/modelplan/.github/workflows/Train.yml@refs/heads/main" },
    { GITHUB_WORKFLOW_REF: "modelplan/modelplan/.github/workflows/train.yml@refs/heads/MAIN" }, { GITHUB_WORKFLOW_REF: "Modelplan/modelplan/.github/workflows/train.yml@refs/heads/main" },
    { GITHUB_REPOSITORY: "ModelPlan/modelplan" }, { RUNNER_ENVIRONMENT: "github-hosted" }])
    assert.equal(runGuard(over), 1, JSON.stringify(over));
  const headless = jobBlock(reusable, "native-headless");
  const headlessGuard = headless.indexOf("- name: Verify the exact main train caller before checkout");
  const headlessCheckout = headless.indexOf("- uses: actions/checkout@v4");
  assert.ok(headlessGuard > 0 && headlessGuard < headlessCheckout);
  const headlessScript = headless.slice(headlessGuard).split("run: |\n")[1].split("\n    - name:")[0];
  const runHeadlessGuard = (over) => spawnSync("bash", ["-c", headlessScript], { env: { PATH: process.env.PATH, ...exact, ...over } }).status;
  assert.equal(runHeadlessGuard({ RUNNER_ENVIRONMENT: "github-hosted" }), 0);
  assert.equal(runHeadlessGuard({ GITHUB_REF: "refs/heads/MAIN" }), 1);
  // The measurement job is the desktop.yml perf commands, from main's own commit.
  const perf = reusable.split("\n  perf:\n")[1].split("\n  probe:\n")[0];
  assert.match(perf, /if: \$\{\{ inputs\.task == 'perf' && github\.event_name != 'pull_request' && github\.event_name != 'merge_group' \}\}/);
  assert.match(perf, /--filter 'CommunityCockpitEntryTests\/testWP17CockpitMeasurement'/);
  assert.match(perf, /ref: \$\{\{ github\.sha \}\}/);
  assert.match(perf, /persist-credentials: false/);
  assert.doesNotMatch(perf, /MAC_GUI_LEND/);
});

test("test-build-walkthrough notch job runs the Shell geometry tests from the root manifest (1298-2)", () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/test-build-walkthrough.yml", import.meta.url), "utf8");
  const lines = text.replace(/\\\r?\n\s*/g, " ").split("\n").filter((l) => /\bswift test\b/.test(l));
  assert.ok(lines.some((l) => /--package-path desktop\/native\s/.test(l) && /CockpitGeometryTests/.test(l)), "root-manifest CockpitGeometryTests step");
  assert.deepEqual(lines.filter((l) => /--package-path desktop\/native\/ModelPlanCockpitShell\b/.test(l)), [], "the lane-local manifest collides with the root one");
});

// sol-1298-1: test-build-walkthrough.yml runs candidate code (its packager, Swift packages and tests, the walked app).
// The workflow token is step env on the few steps that only call gh; a job or workflow env would hand it to every step.
const TOKEN_REF = /github\.token|secrets\.|\bGH_TOKEN\b|\bGITHUB_TOKEN\b/;
const RUNS_CODE = /\b(swift|swiftc|xcodebuild|python3?|node|npm|npx|bash|sh|zsh|make|ditto|open|osascript)\b|\$\{?APP\b|\bsubject\b|GITHUB_ENV|GITHUB_PATH/;
function walkthroughTokenProblems(doc) {
  const problems = [];
  const holds = (env) => Object.entries(env ?? {}).some(([k, v]) => TOKEN_REF.test(k) || TOKEN_REF.test(String(v)));
  if (holds(doc.env)) problems.push("workflow env holds a token");
  const carriers = [];
  for (const [jobName, job] of Object.entries(doc.jobs ?? {})) {
    if (holds(job.env)) problems.push(`job ${jobName}: job env holds a token`);
    for (const step of job.steps ?? []) {
      if (step.uses?.startsWith("actions/checkout@") && step.with?.["persist-credentials"] !== false) problems.push(`job ${jobName}: a checkout persists credentials`);
      if (step.with && Object.entries(step.with).some(([k, v]) => k === "token" || TOKEN_REF.test(String(v)))) problems.push(`job ${jobName}: step "${step.name ?? step.uses}" is given a token`);
      if (!holds(step.env)) continue;
      carriers.push(`${jobName}/${step.name}`);
      const run = String(step.run ?? "").replace(/\\\r?\n\s*/g, " ").split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");
      if (step.uses || step["working-directory"] || !step.run || RUNS_CODE.test(run)) problems.push(`job ${jobName}: step "${step.name}" holds a token and runs more than gh`);
    }
  }
  return { problems, carriers };
}

test("test-build-walkthrough: the workflow token never reaches a step that runs candidate code (sol-1298-1)", { skip: !HAVE_YAML && "PyYAML unavailable" }, () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/test-build-walkthrough.yml", import.meta.url), "utf8");
  const parse = (t) => { const p = parseWorkflowYaml(t); assert.ok(p.doc, p.error ?? "no parsed document"); return p.doc; };
  const ok = walkthroughTokenProblems(parse(text));
  assert.deepEqual(ok.problems, []);
  assert.deepEqual(ok.carriers.sort(), ["resolve/Find the subject commit", "walkthrough/Check whether the original parts are still available"]);
  assert.equal((text.match(/\$\{\{ github\.token \}\}/g) ?? []).length, 2, "only the two gh queries name the token");
  assert.equal(parse(text).jobs.walkthrough.steps[0].id, "inventory", "the token is gone before checkout");
  for (const [why, bad] of [
    ["a job env token in the geometry job", text.replace("    needs: resolve\n    runs-on: macos-15\n    timeout-minutes: 30\n", "    needs: resolve\n    runs-on: macos-15\n    timeout-minutes: 30\n    env:\n      GH_TOKEN: ${{ github.token }}\n")],
    ["a job env token in the walk job", text.replace("    timeout-minutes: 45\n", "    timeout-minutes: 45\n    env:\n      GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}\n")],
    ["a workflow env token", text.replace("\njobs:\n", "\nenv:\n  GH_TOKEN: ${{ github.token }}\njobs:\n")],
    ["the token on the swift test step", text.replace("          DEVELOPER_DIR: /Applications/Xcode.app/Contents/Developer\n        run: |\n          swift test", "          DEVELOPER_DIR: /Applications/Xcode.app/Contents/Developer\n          GH_TOKEN: ${{ github.token }}\n        run: |\n          swift test")],
    ["the token on the walk", text.replace("          LANGUAGE: ${{ matrix.language }}\n", "          LANGUAGE: ${{ matrix.language }}\n          GH_TOKEN: ${{ github.token }}\n")],
    ["the token on the packager", text.replace("          MODELPLAN_EDITION: official\n", "          MODELPLAN_EDITION: official\n          GH_TOKEN: ${{ github.token }}\n")],
    ["a gh step that also runs code", text.replace('echo "sha=$sha"', 'python3 check.py && echo "sha=$sha"')],
    ["persisted checkout credentials", text.replace("          ref: ${{ needs.resolve.outputs.sha }}\n          persist-credentials: false", "          ref: ${{ needs.resolve.outputs.sha }}\n          persist-credentials: true")],
  ]) {
    assert.notEqual(bad, text, `mutation applies: ${why}`);
    assert.ok(walkthroughTokenProblems(parse(bad)).problems.length > 0, why);
  }
});

test("test-build-walkthrough resolves its subject once to a full sha before any checkout (1298 follow-up)", () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/test-build-walkthrough.yml", import.meta.url), "utf8");
  const resolve = text.split("\n  resolve:\n")[1].split("\n  package:\n")[0];
  assert.match(resolve, /set -euo pipefail/);
  assert.match(resolve, /\[\[ "\$sha" =~ \^\[0-9a-f\]\{40\}\$ \]\]/, "a non-empty full sha or the run stops");
  assert.match(resolve, /SUBJECT_REF: \$\{\{ inputs\.ref \|\| github\.sha \}\}/, "a scheduled run walks the commit it was triggered at");
  assert.equal((text.match(/gh api "repos\/\$GITHUB_REPOSITORY\/commits\//g) ?? []).length, 1, "resolved once");
  for (const job of ["package", "notch-geometry"]) assert.match(text.split(`\n  ${job}:\n`)[1], /^(?:    #.*\n)*    needs: resolve\n/, job);
  assert.doesNotMatch(text.split("\n  package:\n")[1], /steps\.find\.outputs/, "the jobs read the resolved outputs, not their own");
});

product.test("#4229: all walkthrough legs require the one verified package of the resolved commit", { skip: !HAVE_YAML }, () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/test-build-walkthrough.yml", import.meta.url), "utf8");
  const { package: build, walkthrough: walk, "notch-geometry": geometry } = parseWorkflowYaml(text).doc.jobs;
  const sha = "${{ needs.resolve.outputs.sha }}";
  assert.equal(build.strategy, undefined);
  assert.equal(build.if, geometry.if);
  assert.equal(build.if, undefined);
  assert.deepEqual(walk.needs, ["resolve", "package"]);
  assert.equal(walk.if, "${{ needs.package.result == 'success' }}");
  assert.equal(walk.name, "walkthrough (${{ matrix.leg }})");
  assert.equal(walk.strategy.matrix.include.length, 6);
  const script = fs.readFileSync(new URL("../../desktop/native/verification/walkthrough/build-parts.sh", import.meta.url), "utf8");
  assert.equal(((text + script).match(/package-neutral\.sh/g) ?? []).length, 1);
  assert.doesNotMatch(text + script, /--owner-test(?![\w-])|app\.tar/);
  assert.match(script, /--owner-test-parts[\s\S]*owner_test_parts\.py" check-parts[\s\S]*codesign --verify --deep --strict/);
  for (const job of [build, walk]) {
    assert.equal(job.steps.find(s => s.with?.path === "subject").with.ref, sha);
    assert.ok(job.steps.some(s => s.uses?.startsWith("actions/setup-go@") && s.with["go-version-file"] === "subject/cli/go.mod"));
  }
  const archive = build.steps.find(s => s.id === "archive");
  assert.match(archive.run, /build-parts\.sh"[\s\S]*ditto -c -k[\s\S]*check-archive[\s\S]*shasum -a 256[\s\S]*checksum=\$checksum" >> "\$GITHUB_OUTPUT"/);
  const upload = build.steps.find(s => s.id === "upload");
  assert.equal(upload.with.path, "${{ runner.temp }}/parts.zip");
  assert.equal(upload.with["if-no-files-found"], "error");
  assert.deepEqual(build.outputs, { checksum: "${{ steps.archive.outputs.checksum }}", modes: "${{ steps.archive.outputs.modes }}", artifact: "${{ steps.upload.outputs.artifact-id }}" });
  const download = walk.steps.find(s => s.uses?.startsWith("actions/download-artifact@"));
  assert.equal(download.with["artifact-ids"], "${{ needs.package.outputs.artifact }}");
  const verify = walk.steps.find(s => s.name === "Verify the transferred parts");
  const rebuild = walk.steps.find(s => s.name === "Rebuild expired parts for this leg only");
  const assemble = walk.steps.find(s => s.name === "Assemble and verify the local app");
  assert.equal(walk.steps[0].if, "${{ github.run_attempt > 1 }}");
  assert.equal(download.if, "${{ steps.inventory.outputs.rebuild != 'true' }}");
  assert.equal(verify.if, download.if);
  assert.equal(rebuild.if, "${{ steps.inventory.outputs.rebuild == 'true' }}");
  assert.equal(rebuild.env.SHA, sha);
  assert.ok(archive.run.includes(rebuild.run.trim()));
  assert.equal(assemble.if, undefined);
  assert.equal(assemble.env.SHA, sha);
  assert.equal(verify.env.CHECKSUM, "${{ needs.package.outputs.checksum }}");
  assert.match(verify.run, /^set -euo pipefail/);
  assert.match(verify.run, /shasum -a 256 -c -[\s\S]*check-archive[\s\S]*ditto -x -k[\s\S]*shasum -a 256 -c -[\s\S]*codesign --verify --deep --strict/);
  assert.match(assemble.run, /assemble --parts[\s\S]*one-app\.sh[\s\S]*test -x "\$app\/Contents\/MacOS\/ModelPlan"[\s\S]*test -x "\$app\/Contents\/Helpers\/modelplan"/);
  assert.match(assemble.run, /codesign --force --sign[\s\S]*codesign --verify --deep --strict "\$app"[\s\S]*check_cli_pin_consistency\.py"[\s\S]*--source-sha "\$SHA"[\s\S]*APP=\$app/);
  assert.ok(walk.steps.indexOf(download) < walk.steps.indexOf(verify));
  assert.ok(walk.steps.indexOf(verify) < walk.steps.indexOf(assemble) && walk.steps.indexOf(rebuild) < walk.steps.indexOf(assemble));
  assert.ok(walk.steps.indexOf(assemble) < walk.steps.findIndex(s => s.name === "Walk the app"));
  const uploads = Object.values(parseWorkflowYaml(text).doc.jobs).flatMap(j => j.steps.filter(s => s.uses?.startsWith("actions/upload-artifact@")));
  assert.equal(uploads.length, 2);
  const evidence = uploads[1];
  assert.equal(evidence.if, "always()");
  assert.equal(evidence.with["retention-days"], 7);
  assert.ok(!("overwrite" in evidence.with));
  assert.deepEqual(evidence.with.path.trim().split("\n"), ["*.png", "*.json", "*.jsonl", "*.log", "SUMMARY.md", "crash-reports/*.redacted.json"]
    .map(file => "${{ runner.temp }}/walkthrough/" + file));

  // Model two uploads within the retention window, with a fresh evidence directory on retry.
  const base = "${{ matrix.prefix }}-${{ needs.resolve.outputs.sha }}";
  const suffix = "github.run_attempt > 1 && format('-attempt-{0}', github.run_attempt) || ''";
  assert.equal(evidence.with.name, base + "${{ " + suffix + " }}");
  const attemptSuffix = new Function("github", "format", "return " + suffix);
  const resolved = "a".repeat(40);
  const patterns = evidence.with.path.trim().split("\n").map(p => p.replace("${{ runner.temp }}/walkthrough/", ""));
  for (const { prefix } of walk.strategy.matrix.include) {
    const artifacts = new Map();
    const publish = (run_attempt, files) => {
      const name = evidence.with.name.replace("${{ matrix.prefix }}", prefix)
        .replace("${{ needs.resolve.outputs.sha }}", resolved)
        .replace("${{ " + suffix + " }}", attemptSuffix({ run_attempt }, (fmt, n) => fmt.replace("{0}", n)));
      assert.ok(!artifacts.has(name), name);
      artifacts.set(name, Object.fromEntries(Object.entries(files).filter(([file]) => patterns.some(p => path.matchesGlob(file, p)))));
    };
    const failure = { "manifest.json": "failure", "launch.png": "before crash", "restart.png": "after crash",
      "crash-reports/ModelPlan.redacted.json": "original report" };
    const success = { "manifest.json": "success", "launch.png": "retry" };
    publish("1", failure);
    publish("2", success);
    const first = prefix + "-" + resolved;
    assert.deepEqual(artifacts.get(first), failure);
    assert.deepEqual(artifacts.get(first + "-attempt-2"), success);
  }
});

product.test("#4229: only a missing or expired artifact on retry triggers a local rebuild", { skip: !HAVE_YAML }, (t) => {
  const text = fs.readFileSync(new URL("../../.github/workflows/test-build-walkthrough.yml", import.meta.url), "utf8");
  const inventory = parseWorkflowYaml(text).doc.jobs.walkthrough.steps[0];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "walk-expired-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [reply, expected] of [["false", "false"], ["true", "true"], ["", "true"], ["invalid", null], ["error", null]]) {
    const out = path.join(dir, "out");
    fs.writeFileSync(out, "");
    const result = spawnSync("bash", ["-c", `gh() {
      [[ "$*" == *"actions/runs/77/artifacts"* && "$*" == *"select(.id == 123)"* ]] || return 1
      [[ "$REPLY" != error ]] || return 1
      echo "$REPLY"
    }
    ${inventory.run}`], { env: { ...process.env, GITHUB_REPOSITORY: "modelplan/modelplan", GITHUB_RUN_ID: "77",
      ARTIFACT: "123", GITHUB_OUTPUT: out, REPLY: reply } });
    assert.equal(result.status, expected === null ? 1 : 0, reply);
    assert.equal(fs.readFileSync(out, "utf8").trim(), expected === null ? "" : "rebuild=" + expected);
  }
});

product.test("#4229: scheduled and dispatched walks launch six locally assembled apps and retry only the failed leg", { skip: !HAVE_YAML }, (t) => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const jobs = parseWorkflowYaml(fs.readFileSync(path.join(root, ".github/workflows/test-build-walkthrough.yml"), "utf8")).doc.jobs;
  const steps = jobs.walkthrough.steps;
  const command = name => steps.find(s => s.name === name).run;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "walk-parts-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sha = "a".repeat(40);
  // Substitute the Mac builder, signing service, ditto and GUI. Use real parts, pin, finder,
  // archive and assembly checks, including the executable's version and the walked bundle.
  const doubles = `set -euo pipefail
    gh() { if [[ "$*" == *status=* ]]; then echo 0; else echo "$SHA"; fi; }
    git() { echo "$SHA"; }
    codesign() { echo "$*" >> "$RUNNER_TEMP/signatures"; }
    find() {
      if [[ "$*" != *"stat -f"* ]]; then command find "$@"; return; fi
      command find "$1" "$2" -exec python3 -c 'import os,sys; [print(os.lstat(p).st_mode, p) for p in sys.argv[1:]]' {} +
    }
    ditto() {
      case "$1" in
        -c) (cd "$4" && python3 -m zipfile -c "$5" ModelPlan.app Cockpit) ;;
        -x) python3 -m zipfile -e "$3" "$4"
            chmod +x "$4/ModelPlan.app/Contents/"{MacOS/ModelPlan,Helpers/modelplan} ;;
        *) cp -R "$1" "$2" ;;
      esac
    }
    bash() {
      if [[ "$1" != *package-neutral.sh ]]; then command bash "$@"; return; fi
      [[ "$4" == --owner-test-parts ]]
      echo "$SHA" >> "$TRACE"
      python3 - "$3" <<'PY'
import hashlib, json, os, plistlib, sys
from pathlib import Path
from test_owner_test_parts import make_parts
from source_cli import PIN, owner_version
parts, _ = make_parts(Path(sys.argv[1]).parent)
app = parts / "ModelPlan.app/Contents"
sha = os.environ["SHA"]
version = owner_version(json.loads(Path(PIN).read_text())["version"], sha)
helper = app / "Helpers/modelplan"
helper.parent.mkdir()
helper.write_text("#!/bin/sh\\necho modelplan " + version + "\\n")
helper.chmod(0o755)
(app / "MacOS/ModelPlan").chmod(0o755)
digest = hashlib.sha256(helper.read_bytes()).hexdigest()
(app / "Resources/modelplan.sha256").write_text(digest)
info = app / "Info.plist"
info.write_bytes(plistlib.dumps(dict(plistlib.loads(info.read_bytes()), CFBundleExecutable="ModelPlan",
    ModelPlanPublicSource=sha, ModelPlanBundledHelperSHA256=digest)))
parts.rename(sys.argv[1])
PY
      if [[ -n "$FIXTURE" ]]; then cp -R "$FIXTURE/$FILE" "$3/ModelPlan.app/Contents/Resources/"; fi
    }
    python3() {
      case "$1" in
        *source_cli.py) [[ "$5" == "$SHA" ]] ;;
        *walkthrough.py)
          command python3 - "$@" <<'PY'
import os, sys
from walkthrough import read_bundle, check_bundle
args = sys.argv[1:]
info = read_bundle(args[args.index("--app")+1])
assert info["ModelPlanOwnerTestBuild"] and not check_bundle(info, args[args.index("--source-sha")+1])
assert info["ModelPlanPublicSource"] == os.environ["SHA"]
PY
          echo "$LEG" >> "$TRACE"
          [[ "$FAIL" != "$LEG" ]] ;;
        *) command python3 "$@" ;;
      esac
    }
    export -f gh git codesign find ditto bash python3
  `;
  const run = (temp, script, extra = {}, status = 0) => {
    const env = { ...process.env, PYTHONDONTWRITEBYTECODE: "1", GITHUB_WORKSPACE: root, RUNNER_TEMP: temp,
      GITHUB_ENV: path.join(temp, "env"), GITHUB_OUTPUT: path.join(temp, "out"), GITHUB_STEP_SUMMARY: path.join(temp, "sum"),
      PYTHONPATH: [path.join(root, "desktop/native/tools/distribution"), path.join(root, "desktop/native/verification/walkthrough")].join(":"),
      SHA: sha, TRACE: path.join(dir, "trace"), FAIL: "", FIXTURE: "", ...extra };
    const result = spawnSync("bash", ["-c", doubles + script], { cwd: root, env, encoding: "utf8" });
    assert.equal(result.status, status, result.stderr + result.stdout);
  };
  const read = file => fs.readFileSync(file, "utf8").trim().split("\n");
  const matrix = jobs.walkthrough.strategy.matrix.include;
  for (const event of ["schedule", "workflow_dispatch"]) {
    const producer = fs.mkdtempSync(path.join(dir, "producer-"));
    fs.writeFileSync(path.join(dir, "trace"), "");
    run(producer, jobs.resolve.steps[0].run, { GITHUB_EVENT_NAME: event, GITHUB_REPOSITORY: "modelplan/modelplan",
      GITHUB_SHA: event === "schedule" ? sha : "b".repeat(40), SUBJECT_REF: event === "schedule" ? sha : "candidate" });
    assert.ok(read(path.join(producer, "out")).includes("sha=" + sha));
    run(producer, jobs.package.steps.find(s => s.id === "archive").run);
    const zip = path.join(producer, "parts.zip");
    const outputs = Object.fromEntries(read(path.join(producer, "out")).map(line => line.split("=")));
    // Recreate the rejected upload, including its modes file, from a real assembled fixture.
    const fixture = fs.mkdtempSync(path.join(dir, "runnable-"));
    run(fixture, `tool=desktop/native/tools/distribution/owner_test_parts.py
      python3 "$tool" assemble --parts "$PARTS" --output "$RUNNER_TEMP/app"
      cd "$RUNNER_TEMP/app"
      find ModelPlan.app -print > modes
      tar -cf "$RUNNER_TEMP/app.tar" ModelPlan.app modes
      cp -R "$PARTS/Cockpit" .
      rm modes
      python3 "$GITHUB_WORKSPACE/$tool" check-parts --parts .`, { PARTS: path.join(producer, "parts") }, 1);
    assert.ok(fs.existsSync(path.join(fixture, "app.tar")));
    const verify = command("Verify the transferred parts");
    const rejected = fs.mkdtempSync(path.join(dir, "reject-"));
    const archive = path.join(rejected, "parts.zip");
    fs.copyFileSync(path.join(fixture, "app.tar"), archive);
    const checksum = spawnSync("shasum", ["-a", "256", archive], { encoding: "utf8" }).stdout.split(" ")[0];
    run(rejected, verify, { CHECKSUM: checksum, MODES: outputs.modes, DOWNLOAD_START: "0" }, 1);
    assert.equal(fs.existsSync(path.join(rejected, "parts")), false);
    for (const file of ["app.tar", "ModelPlan.app"]) {
      const nested = fs.mkdtempSync(path.join(dir, "nested-"));
      const build = jobs.package.steps.find(s => s.id === "archive").run;
      run(nested, build, { FIXTURE: path.join(fixture, file === "app.tar" ? "" : "app"), FILE: file }, 1);
      assert.ok(fs.existsSync(path.join(nested, "parts/ModelPlan.app/Contents/Resources", file)));
      assert.equal(fs.existsSync(path.join(nested, "parts.zip")), false);
    }
    assert.deepEqual(read(path.join(dir, "trace")), [sha, sha, sha]);
    fs.writeFileSync(path.join(dir, "trace"), sha + "\n");
    const leg = (m, retry, fail) => {
      const temp = fs.mkdtempSync(path.join(dir, "leg-"));
      if (retry) run(temp, command("Rebuild expired parts for this leg only"));
      else {
        fs.copyFileSync(zip, path.join(temp, "parts.zip"));
        run(temp, command("Verify the transferred parts"), { CHECKSUM: outputs.checksum, MODES: outputs.modes, DOWNLOAD_START: "0" });
      }
      run(temp, command("Assemble and verify the local app"));
      assert.match(read(path.join(temp, "signatures")).at(-1), /--verify --deep --strict .*local-app\/ModelPlan.app$/);
      run(temp, command("Walk the app"), { APP: read(path.join(temp, "env"))[0].slice(4), LEG: m.leg, PROFILE: m.profile,
        LANGUAGE: m.language, FINISH: m.finish ?? "", FAIL: fail ? m.leg : "" }, fail ? 1 : 0);
    };
    for (const m of matrix) leg(m, false, m.leg === "synthetic");
    fs.unlinkSync(zip);
    leg(matrix[0], true, false);
    assert.deepEqual(read(path.join(dir, "trace")), [sha, ...matrix.map(m => m.leg), sha, "synthetic"]);
  }
});

product.test("#4229: a corrupt walkthrough archive stops before extraction", { skip: !HAVE_YAML }, (t) => {
  const text = fs.readFileSync(new URL("../../.github/workflows/test-build-walkthrough.yml", import.meta.url), "utf8");
  const { steps } = parseWorkflowYaml(text).doc.jobs.walkthrough;
  const verify = steps.find(s => s.name === "Verify the transferred parts");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "walk-package-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "parts.zip"), "corrupted");
  const result = spawnSync("bash", ["-c", verify.run], {
    env: { PATH: process.env.PATH, RUNNER_TEMP: dir, GITHUB_STEP_SUMMARY: path.join(dir, "summary"),
      DOWNLOAD_START: "0", CHECKSUM: "0".repeat(64) },
    encoding: "utf8",
  });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /parts\.zip: FAILED/);
  assert.equal(fs.existsSync(path.join(dir, "parts")), false);
});

product.test("D112 smoke dispatch identifies the PR merge in the helper, plist and artifact", { skip: !HAVE_YAML }, t => {
  const job = reportYaml("workflows/desktop.yml").jobs["app-smoke"];
  const checkout = job.steps.find(s => s.uses?.startsWith("actions/checkout@"));
  const artifact = job.steps.find(s => s.with?.name?.startsWith("native-app-unverified-"));
  const ref = "${{ inputs.pr && needs.pr-ref.outputs.sha || github.event.pull_request.head.sha || github.sha }}";
  assert.equal(checkout.with.ref, ref);
  assert.equal(job.env.SOURCE_SHA, ref);
  assert.equal(artifact.with.name, "native-app-unverified-" + ref);

  const main = "a".repeat(40), merge = "b".repeat(40);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "smoke-merge-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { ...process.env, GITHUB_SHA: main, SOURCE_SHA: merge, RUNNER_TEMP: dir };
  const run = script => {
    const result = spawnSync("bash", ["-ec", script], { env, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  // Simulate checkout and cross-compilation. The real builder checks HEAD and supplies the version.
  const build = job.steps.find(s => s.run?.includes("source_cli.py"));
  run(`export PATH="$RUNNER_TEMP:$PATH"
cat > "$RUNNER_TEMP/git" <<'EOF'
#!/bin/sh
case "$1" in
  rev-parse) echo "$SOURCE_SHA" ;;
  status) exit 0 ;;
  *) exit 1 ;;
esac
EOF
cat > "$RUNNER_TEMP/go" <<'EOF'
#!/bin/sh
set -eu
version=$(printf '%s' "$4" | cut -d= -f2)
printf '#!/bin/sh\\nprintf "modelplan %s\\\\n"\\n' "$version" > "$6"
chmod +x "$6"
EOF
chmod +x "$RUNNER_TEMP/git" "$RUNNER_TEMP/go"
${build.run}`);
  const check = job.steps.find(s => s.run?.includes("check_cli_pin_consistency.py"));
  const output = run(`python3 - <<'PY'
import hashlib, os, plistlib, shutil
from pathlib import Path
root = Path(os.environ["RUNNER_TEMP"])
contents = root / "smoke-neutral-build/ModelPlan.app/Contents"
helper = contents / "Helpers/modelplan"
helper.parent.mkdir(parents=True)
shutil.copy2(root / "smoke-cli-archives/modelplan_darwin_arm64/modelplan", helper)
digest = hashlib.sha256(helper.read_bytes()).hexdigest()
(contents / "Resources").mkdir()
(contents / "Resources/modelplan.sha256").write_text(digest)
(contents / "Info.plist").write_bytes(plistlib.dumps({
    "ModelPlanPublicSource": os.environ["SOURCE_SHA"], "ModelPlanBundledHelperSHA256": digest
}))
PY
${check.run}`);
  assert.ok(output.includes("+owner." + merge.slice(0, 12)));
  assert.equal(artifact.with.name.replace(ref, merge), "native-app-unverified-" + merge);
});

test("owner builds and walkthroughs verify the engine built from the selected commit (#3541)", { skip: !HAVE_YAML && "PyYAML unavailable" }, () => {
  const pin = "actions/setup-go@40f1582b2485089dde7abd97c1529aa768e1baff";
  const read = name => {
    const text = fs.readFileSync(new URL(`../../.github/workflows/${name}.yml`, import.meta.url), "utf8");
    const steps = Object.values(parseWorkflowYaml(text).doc.jobs).flatMap(job => job.steps ?? []);
    for (const step of steps.filter(s => s.uses?.startsWith("actions/setup-go@"))) assert.equal(step.uses, pin);
    return steps;
  };
  for (const name of ["macos-release", "desktop"]) {
    const steps = read(name);
    const source = steps.find(step => step.run?.includes("source_cli.py"));
    const release = steps.find(step => step.run?.includes("release.py fetch-cli"));
    assert.equal(source.if, undefined);
    assert.equal(release, undefined);
    const pack = steps.find(step => step.run?.includes('package-neutral.sh "$RUNNER_TEMP/'));
    assert.ok(pack, name);
    const check = steps.find(step => step.run?.includes("check_cli_pin_consistency.py --app") && step.run.includes("--source-sha"));
    assert.ok(steps.indexOf(source) < steps.indexOf(pack) && steps.indexOf(pack) < steps.indexOf(check));
    assert.equal(check["continue-on-error"], undefined);
    if (name === "macos-release") {
      const inputs = steps.find(step => step.run?.includes("--check-sparkle-key"));
      assert.ok(inputs && steps.indexOf(inputs) < steps.indexOf(source));
      assert.match(inputs.run, /if \[ "\$UPDATER" = true \]; then[\s\S]*package-neutral.sh --check-sparkle-key/);
      assert.equal(source.env.SOURCE_COMMIT, "${{ needs.candidate.outputs.sha }}");
      assert.equal(check.env.SOURCE_COMMIT, source.env.SOURCE_COMMIT);
      assert.match(check.run, /--require-release-identity[\s\S]*--source-sha "\$SOURCE_COMMIT"/);
    } else {
      assert.equal(check.if, source.if);
      assert.match(source.run, /--sha "\$SOURCE_SHA"/);
      assert.match(check.run, /--source-sha "\$SOURCE_SHA"/);
      assert.ok(!steps.some(s => s.run?.includes("--pin codex/cli-pin.json")));
    }
  }
  const steps = read("test-build-walkthrough");
  assert.ok(!steps.some(step => step.run?.includes("gh run download") || step.run?.includes("native-app-test-")));
  const pack = steps.find(step => step.id === "archive");
  assert.equal(pack.env.SHA, "${{ needs.resolve.outputs.sha }}");
  assert.equal(pack["working-directory"], "subject");
  assert.equal(pack.if, undefined);
  assert.match(pack.run, /build-parts\.sh"/);
  const script = fs.readFileSync(new URL("../../desktop/native/verification/walkthrough/build-parts.sh", import.meta.url), "utf8");
  assert.match(script, /source_cli.py"[\s\S]*--sha "\$SHA"[\s\S]*--owner-test-parts[\s\S]*--source-sha "\$SHA"/);
  assert.ok(steps.findIndex(s => s.uses === pin) < steps.indexOf(pack));
});

product.test("CLI release records the upgrade check before building", { skip: !HAVE_YAML && "PyYAML unavailable" }, (t) => {
  const root = new URL("../../", import.meta.url);
  const text = fs.readFileSync(new URL(".github/workflows/release.yml", root), "utf8");
  const steps = parseWorkflowYaml(text).doc.jobs.build.steps;
  const checkout = steps.findIndex(s => s.run === 'git checkout -q --detach "$SHA"');
  const upgrade = steps.findIndex(s => s.name === "Record CLI upgrade check");
  const suite = steps.findIndex(s => s.run === "go test ./...");
  const build = steps.findIndex(s => s.name === "Build");
  assert.ok(checkout >= 0 && checkout < upgrade && upgrade < suite && suite < build);
  const step = steps[upgrade];
  assert.equal(step["working-directory"], "cli");
  assert.equal(step.shell, "bash");
  assert.equal(step.if, undefined);
  assert.equal(step["continue-on-error"], undefined);
  const sha = "a".repeat(40);
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "cli-upgrade-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const version = JSON.parse(fs.readFileSync(new URL("claude-code/cli-pin.json", root))).version;
  const cases = [
    "TestUpgradeFixtureMatchesPinnedRelease",
    "TestUpgradeReadsStateOfTheLastRelease",
    "TestUpgradeKeepsStateOfTheLastReleaseWhenWriting",
  ];
  const run = (status, results) => {
    const stub = `go() {
      test "$*" = 'test -count=1 -v -run ^(${cases.join("|")})$ ./cmd/modelplan' || return 2
      echo '    Upgrade fixture v${version}'
      printf '%s\n' ${results.map(name => `'--- PASS: ${name} (0.00s)'`).join(" ")}
      return ${status}
    }`;
    return spawnSync("bash", ["-e", "-o", "pipefail", "-c", stub + "\n" + step.run], {
      encoding: "utf8", env: { ...process.env, SHA: sha, RUNNER_TEMP: temp },
    });
  };
  const result = run(0, cases);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.includes(sha));
  assert.ok(result.stdout.includes(`Upgrade fixture v${version}`));
  for (const name of cases) {
    assert.ok(result.stdout.includes(`--- PASS: ${name}`));
    assert.notEqual(run(0, cases.filter(c => c !== name)).status, 0);
  }
  assert.notEqual(run(1, cases).status, 0);
});

// The accepted checkout must support the requested build mode.
test("macos-release requires source tools for both package modes (#4449)", { skip: !HAVE_YAML && "PyYAML unavailable" }, () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/macos-release.yml", import.meta.url), "utf8");
  const steps = parseWorkflowYaml(text).doc.jobs.build.steps;
  const at = name => steps.findIndex(step => step.name === name);
  const source = at("Build CLI archives from the accepted commit");
  const pack = at("Build the Apple silicon release app (ad-hoc, signed later)");
  const verify = at("Verify the bundled helper against the accepted source");
  assert.ok(source >= 0 && source < pack && pack < verify);
  assert.equal(steps[source].if, undefined);
  assert.deepEqual(steps[source].env, { SOURCE_COMMIT: "${{ needs.candidate.outputs.sha }}", OWNER_TEST: "${{ inputs.owner_test }}" });
  assert.deepEqual(steps[verify].env, { SOURCE_COMMIT: "${{ needs.candidate.outputs.sha }}", OWNER_TEST: "${{ inputs.owner_test }}" });
  for (const step of [steps[source], steps[verify]]) assert.equal(step["continue-on-error"], undefined);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "release-cli-"));
  const bin = path.join(root, "bin"), log = path.join(root, "calls"), sha = "a".repeat(40);
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "python3"), '#!/bin/sh\n[ -f "$1" ] || { echo "no such script: $1" >&2; exit 2; }\n'
    + 'for flag in "$@"; do case "$flag" in --*) grep -qF -- "$flag" "$1" || { echo "unknown $flag" >&2; exit 2; } ;; esac; done\n'
    + 'echo "$*" >> "$CALLS"\n', { mode: 0o755 });
  const tools = "desktop/native/tools/distribution/";
  const checkout = (name, source) => {
    const dir = path.join(root, name);
    fs.mkdirSync(path.join(dir, tools), { recursive: true });
    fs.writeFileSync(path.join(dir, tools, "check_cli_pin_consistency.py"),
      "--app --require-release-identity" + (source ? " --source-sha" : "") + "\n");
    if (source) fs.writeFileSync(path.join(dir, tools, "source_cli.py"), "--subject --sha --out --app\n");
    return dir;
  };
  const before = checkout("before", false), after = checkout("after", true);
  const built = `${tools}source_cli.py --subject . --sha ${sha} --out /tmp/r/cli-archives`;
  const app = `${tools}check_cli_pin_consistency.py --app /tmp/r/release-build/ModelPlan.app --source-sha ${sha}`;
  for (const [cwd, owner, expected] of [
    [before, "true", []], [before, "false", []],
    [after, "true", [built, app]], [after, "false", [built + " --app", app + " --require-release-identity"]],
  ]) {
    fs.writeFileSync(log, "");
    for (const step of [steps[source], steps[verify]]) {
      const run = spawnSync("bash", ["-e", "-c", step.run], { cwd, encoding: "utf8",
        env: { PATH: bin + ":" + process.env.PATH, CALLS: log, RUNNER_TEMP: "/tmp/r", OWNER_TEST: owner, SOURCE_COMMIT: sha } });
      if (cwd === before) {
        assert.equal(run.status, 2);
        break;
      }
      assert.equal(run.status, 0, `${cwd} owner=${owner}: ${run.stderr}`);
    }
    assert.deepEqual(fs.readFileSync(log, "utf8").trim().split("\n").filter(Boolean), expected, `${cwd} owner=${owner}`);
  }
  fs.rmSync(root, { recursive: true, force: true });
});

// #3091: the daily run walks one leg at a time, so it holds two hosted Macs at most (geometry runs beside it). A
// dispatch on main is release evidence somebody waits for and is not limited. One from another branch walks two (#3163).
test("test-build-walkthrough: the daily dispatch and a branch's dispatch are throttled, main's dispatch is not (#3091, #3163)", { skip: !HAVE_YAML && "PyYAML unavailable" }, () => {
  const parsed = parseWorkflowYaml(fs.readFileSync(new URL("../../.github/workflows/test-build-walkthrough.yml", import.meta.url), "utf8"));
  assert.ok(parsed.doc, parsed.error ?? "no parsed document");
  const limit = parsed.doc.jobs.walkthrough.strategy["max-parallel"];
  assert.equal(limit, "${{ inputs.daily && 1 || github.ref == 'refs/heads/main' && 256 || 2 }}");
  // ==, && and || on these strings and numbers mean the same in a workflow expression and in JavaScript.
  const legs = new Function("github", "inputs", `return ${limit.slice(3, -2)}`);
  for (const [event_name, ref, most, daily] of [["workflow_dispatch", "refs/heads/main", 1, true], ["workflow_dispatch", "refs/heads/main", 256],
    ["workflow_dispatch", "refs/heads/claude/a-branch", 2], ["workflow_dispatch", "refs/heads/main-2", 2]])
    assert.equal(legs({ event_name, ref }, { daily }), most, `${event_name} on ${ref}; 256 is the most legs a matrix can have`);
  assert.equal(parsed.doc.jobs["notch-geometry"].needs, "resolve", "geometry runs beside the legs");
});

// #3362: only the synthetic leg decided, and four red dogfood legs stayed unseen in a green run.
function walkthroughLegProblems(doc) {
  const problems = [], { walkthrough } = doc.jobs, legs = walkthrough.strategy.matrix.include.map((m) => m.leg);
  for (const leg of ["synthetic", "dogfood-zh", "dogfood-en", "dogfood-zh-black", "dogfood-en-black", "keychain"])
    if (!legs.includes(leg)) problems.push(`${leg} is not walked`);
  for (const [name, job] of Object.entries(doc.jobs)) for (const part of [job, ...(job.steps ?? [])])
    if (part["continue-on-error"] !== undefined) problems.push(`${name}: ${part === job ? "the job" : part.name ?? part.uses} may fail unseen`);
  if (walkthrough.strategy["fail-fast"] !== false) problems.push("one red leg stops the others");
  return problems;
}

test("test-build-walkthrough: every leg decides the result and none stops the others (#3362)", { skip: !HAVE_YAML && "PyYAML unavailable" }, () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/test-build-walkthrough.yml", import.meta.url), "utf8");
  const parse = (t) => { const p = parseWorkflowYaml(t); assert.ok(p.doc, p.error ?? "no parsed document"); return p.doc; };
  assert.deepEqual(walkthroughLegProblems(parse(text)), []);
  for (const [why, bad] of [
    ["only the synthetic leg decides", text.replace("    timeout-minutes: 45\n", "    timeout-minutes: 45\n    continue-on-error: ${{ matrix.leg != 'synthetic' }}\n")],
    ["a walk that may fail", text.replace("      - name: Walk the app\n", "      - name: Walk the app\n        continue-on-error: true\n")],
    ["a red leg cancels the rest", text.replace("fail-fast: false", "fail-fast: true")],
    ["the default cancels the rest", text.replace(/      fail-fast: false.*\n/, "")],
    ["a dropped leg", text.replace("- leg: keychain\n", "- leg: other\n")],
  ]) {
    assert.notEqual(bad, text, `mutation applies: ${why}`);
    assert.equal(walkthroughLegProblems(parse(bad)).length, 1, why);
  }
});

test("D587 WP2: only a push-to-main/dispatch workflow may use the coalescing main-train group", () => {
  const jobs = "jobs:\n  a:\n    uses: modelplan/modelplan/.github/workflows/trusted-mac.yml@8a22050adc0cbcc85e4159e54cbd50647245b6c0\n";
  const wf = (on, conc) => `name: t\n${on}\npermissions:\n  contents: read\n${conc}\n${jobs}`;
  assert.deepEqual(macConcurrencyProblems(wf(TRAIN_ON, TRAIN_CONCURRENCY)), []);
  assert.ok(macConcurrencyProblems(wf(TRAIN_ON, TRAIN_CONCURRENCY.replace("  queue: max\n", ""))).length, "a pending train must not be replaced by a newer push");
  assert.ok(macConcurrencyProblems(wf("on:\n  push:\n    branches: [main]\n  pull_request:\n  workflow_dispatch:", TRAIN_CONCURRENCY)).length, "no pull_request with the train group");
  assert.ok(macConcurrencyProblems(wf("on:\n  push:\n  workflow_dispatch:", TRAIN_CONCURRENCY)).length, "push to every branch is refused");
  assert.ok(macConcurrencyProblems(wf(TRAIN_ON, "concurrency:\n  group: main-train\n  cancel-in-progress: true")).length, "a running train is never cancelled");
  assert.ok(macConcurrencyProblems(wf(TRAIN_ON, "concurrency:\n  group: main-train-${{ github.ref }}\n  cancel-in-progress: false")).length);
  const train = fs.readFileSync(new URL("../../.github/workflows/train.yml", import.meta.url), "utf8");
  assert.ok(train.includes("\n" + TRAIN_ON + "\n") && train.includes("\n" + TRAIN_CONCURRENCY + "\n"));
});

test("train-ok.yml may mint only the pinned gates App token (merge-gates environment); reviewer App credentials stay barred", () => {
  const path = ".github/workflows/train-ok.yml";
  const text = fs.readFileSync(new URL("../../" + path, import.meta.url), "utf8");
  assert.deepEqual(reviewerCredentialProblems(text, path), []);
  assert.ok(workflowProblems(text, path).every((p) => !/reviewer App/.test(p)));
  const bad = [
    ["the reviewer App key", text.replace("private-key: ${{ secrets.GATES_APP_PRIVATE_KEY }}", "private-key: ${{ secrets.REVIEWER_APP_PRIVATE_KEY }}")],
    ["the reviewer App id", text.replace("app-id: ${{ secrets.GATES_APP_ID }}", "app-id: ${{ secrets.REVIEWER_APP_ID }}")],
    ["an unpinned mint action", text.replace(/create-github-app-token@[0-9a-f]{40}/, "create-github-app-token@v3")],
    ["another secret", text.replace("GITHUB_TOKEN: ${{ github.token }}", "GITHUB_TOKEN: ${{ secrets.OTHER }}")],
    ["outside the merge-gates environment", text.replace("    environment: merge-gates\n", "")],
    ["the gates key in the revert job", text.replace("GH_TOKEN: ${{ secrets.TRAIN_REVERT_TOKEN }}", "GH_TOKEN: ${{ secrets.TRAIN_REVERT_TOKEN }}\n          K: ${{ secrets.GATES_APP_PRIVATE_KEY }}")],
    ["the revert token dropped from the policy's list", text.replace("secrets.TRAIN_REVERT_TOKEN", "secrets.GATES_APP_ID")],
  ];
  for (const [why, b] of bad) { assert.notEqual(b, text, why); assert.ok(reviewerCredentialProblems(b, path).length > 0, why); }
  // Any other workflow still may not mint an App token at all.
  assert.ok(reviewerCredentialProblems(text, ".github/workflows/other.yml").length > 0);
});

// #3059: main as merges of pull requests, each with a commit of its own on the second parent; the newest merge is the head.
function releaseWorld(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "release-candidate-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" };
  const git = (...a) => { const r = spawnSync("git", a, { cwd: dir, env, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  const script = path.join(dir, "desktop/native/tools/distribution/developer_id.py");
  git("init", "-q", "-b", "main");
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.writeFileSync(script, "'sourceCommit': env.get('GITHUB_SHA')\n");
  git("add", "."); git("commit", "-qm", "old");
  // The files never decide where the boundary lies: this older script already spells the argument, the boundary's does not
  // spell it that way.
  fs.writeFileSync(script, "parser.add_argument('--source-commit')\n");
  git("commit", "-qam", "older than the boundary");
  const old = git("rev-parse", "HEAD");
  fs.writeFileSync(script, 'parser.add_argument("--source-commit")\n');
  git("commit", "-qam", "release boundary");
  const boundary = git("rev-parse", "HEAD");
  const pr = (n) => {
    git("checkout", "-qb", "pr" + n); git("commit", "-q", "--allow-empty", "-m", "change " + n);
    const own = git("rev-parse", "HEAD");
    git("checkout", "-q", "main"); git("merge", "-q", "--no-ff", "-m", "merge " + n, "pr" + n);
    return { own, merge: git("rev-parse", "HEAD") };
  };
  const [one, two, three] = [pr(1), pr(2), pr(3)];
  git("checkout", "-qb", "open"); git("commit", "-q", "--allow-empty", "-m", "never merged");
  const open = git("rev-parse", "HEAD");
  git("checkout", "-q", "main");
  // node and python3 stand in for train.mjs verify and build-check (tested in train-gui-fallback and train) and update_publish.py check-build
  // (tested in test_update_publish.py): they record their arguments and answer as told.
  const bin = path.join(dir, "bin"), log = path.join(dir, "calls"), out = path.join(dir, "out");
  fs.mkdirSync(bin);
  for (const tool of ["node", "python3"]) fs.writeFileSync(path.join(bin, tool), `#!/bin/sh\necho "${tool} $*" >> "${log}"\ncase "$1" in scripts/train/candidate-routes.mjs) exit "$ROUTES_STATUS";; esac\nexit "$${tool.toUpperCase()}_STATUS"\n`, { mode: 0o755 });
  const { doc } = parseWorkflowYaml(fs.readFileSync(MACOS_RELEASE_PATH, "utf8"));
  // The candidate job's run steps in order, with their own env bindings, until one fails, as the runner does.
  const candidate = (sha, { head = three.merge, proof = 0, routes = 0, higher = 0, ownerTest = false, walkthrough = "77", channel = "beta" } = {}) => {
    // The workflow pins the boundary on this repository's main; the synthetic history has its own.
    const value = { "7c612a8089397e0e79dd4187a0d972b497943f4d": boundary, "${{ inputs.expected_sha }}": sha, "${{ inputs.version }}": "1.2.3-beta.6", "${{ inputs.channel }}": channel, "${{ inputs.owner_test }}": String(ownerTest), "${{ github.token }}": "synthetic", "${{ vars.MAC_POOL_INVENTORY }}": "on" };
    value["${{ inputs.daily_proof }}"] = "";
    value["${{ inputs.walkthrough_run }}"] = walkthrough;
    fs.writeFileSync(log, ""); fs.writeFileSync(out, "");
    let result = null, text = "";
    for (const step of doc.jobs.candidate.steps.filter((s) => s.run)) {
      const bound = Object.fromEntries(Object.entries(step.env ?? {}).map(([k, v]) => { assert.ok(v in value, v); return [k, value[v]]; }));
      result = spawnSync("bash", ["-e", "-c", step.run], { cwd: dir, encoding: "utf8", env: { ...env, PATH: bin + ":" + env.PATH, NODE_STATUS: String(proof), ROUTES_STATUS: String(routes), PYTHON3_STATUS: String(higher), GITHUB_SHA: head, GITHUB_OUTPUT: out, GITHUB_STEP_SUMMARY: path.join(dir, "summary"), ...bound } });
      text += result.stdout + result.stderr;
      if (result.status !== 0) break;
    }
    return { ok: result.status === 0, text, calls: fs.readFileSync(log, "utf8").split("\n").filter(Boolean), output: fs.readFileSync(out, "utf8") };
  };
  return { candidate, git, old, boundary, one, two, three, open, doc };
}

test("#3059: a proven main commit behind the head is accepted and handed on; so is the head", { skip: !HAVE_YAML }, (t) => {
  const { candidate, git, one, three, doc } = releaseWorld(t);
  assert.equal(doc.on.workflow_dispatch.inputs.expected_sha.required, true);
  assert.equal(doc.jobs.candidate["runs-on"], "ubuntu-latest");
  assert.equal(doc.jobs.candidate.if, doc.jobs.build.if);
  for (const { merge } of [one, three]) {
    const r = candidate(merge);
    assert.ok(r.ok, r.text);
    assert.equal(r.output, `sha=${merge}\n`);
    // The proof and the build number are those of the accepted commit, not of the head.
    assert.deepEqual(r.calls, [`node scripts/train/train.mjs verify --sha ${merge}`,
      `node scripts/train/candidate-routes.mjs --sha ${merge} --version 1.2.3-beta.6`,
      `python3 desktop/native/tools/distribution/update_publish.py check-build --build ${git("rev-list", "--count", merge)} --channel beta`]);
  }
  assert.ok(Number(git("rev-list", "--count", one.merge)) < Number(git("rev-list", "--count", three.merge)));
});

test("#3059: a short, malformed or missing SHA is refused before anything else", { skip: !HAVE_YAML }, (t) => {
  const { candidate, one } = releaseWorld(t);
  for (const sha of [one.merge.slice(0, 12), one.merge.slice(0, 39), one.merge + "0", "F".repeat(40), "main", "", `${one.merge}\n${one.merge}`]) {
    const r = candidate(sha);
    assert.ok(!r.ok, JSON.stringify(sha));
    assert.match(r.text, /::error::expected_sha must be the full 40-character lowercase commit SHA/);
    assert.deepEqual([r.calls, r.output], [[], ""]);
  }
});

test("#3059: a commit that is not on main's first-parent history is refused, merged pull request commits included", { skip: !HAVE_YAML }, (t) => {
  const { candidate, open, one, two, three } = releaseWorld(t);
  // An open branch, a merged pull request's own commit (an ancestor of main), an unknown commit, and one newer than the head.
  for (const [sha, head] of [[open], [one.own], ["0".repeat(40)], [three.merge, two.merge]]) {
    const r = candidate(sha, { head });
    assert.ok(!r.ok, sha);
    assert.match(r.text, /::error::[0-9a-f]{40} is not on main's first-parent history/);
    assert.deepEqual([r.calls, r.output], [[], ""]);
  }
});

test("#3059: a main commit without full train proof is refused", { skip: !HAVE_YAML }, (t) => {
  const { candidate, one, three } = releaseWorld(t);
  for (const { merge } of [one, three]) {
    const r = candidate(merge, { proof: 1 });
    assert.ok(!r.ok);
    assert.match(r.text, new RegExp(`::error::${merge} has no full train proof`));
    assert.deepEqual([r.calls.length, r.output], [1, ""]);
  }
});

test("#3147: an unproven required route refuses a candidate on either channel, never an owner test build", { skip: !HAVE_YAML }, (t) => {
  const { candidate, one, doc } = releaseWorld(t);
  for (const channel of ["beta", "stable"]) {
    const r = candidate(one.merge, { routes: 1, channel });
    assert.ok(!r.ok, channel);
    assert.match(r.text, new RegExp(`::error::${one.merge} is no release candidate: a required subscription route has no proof \\(named above\\)`));
    assert.deepEqual([r.calls.at(-1), r.output], [`node scripts/train/candidate-routes.mjs --sha ${one.merge} --version 1.2.3-beta.6`, ""]);
  }
  // The milestone and what is open in it are read with the workflow token.
  assert.deepEqual([doc.jobs.candidate.permissions.issues, doc.jobs.candidate.permissions["pull-requests"]], ["read", "read"]);
  for (const routes of [0, 1]) {
    const owner = candidate(one.merge, { routes, ownerTest: true });
    assert.ok(owner.ok, owner.text);
    assert.equal(owner.output, `sha=${one.merge}\n`);
  }
});

test("#3059: a publishable build must be higher than the published one; an owner test build has no such order", { skip: !HAVE_YAML }, (t) => {
  const { candidate, one } = releaseWorld(t);
  for (const channel of ["beta", "stable"]) {
    const r = candidate(one.merge, { higher: 1, channel });
    assert.ok(!r.ok);
    assert.match(r.text, new RegExp(`::error::build [0-9]+ of ${one.merge} may not be published on the ${channel} channel`));
    assert.match(r.calls.at(-1), new RegExp(`--channel ${channel}$`));
    assert.equal(r.output, "");
  }
  const owner = candidate(one.merge, { higher: 1, ownerTest: true });
  assert.ok(owner.ok, owner.text);
  assert.deepEqual([owner.calls.length, owner.output], [1, `sha=${one.merge}\n`]);
  // #3053: only the private owner build may owe the owner hardware evidence; a public release may not.
  assert.deepEqual(owner.calls, [`node scripts/train/train.mjs build-check --sha ${one.merge} --walkthrough-run 77 --allow-owed`]);
  assert.equal(candidate(one.merge).calls[0], `node scripts/train/train.mjs verify --sha ${one.merge}`);
});

product.test("#2584: missing or failed walkthrough proof stops an owner test before candidate acceptance", { skip: !HAVE_YAML }, (t) => {
  const { candidate, one } = releaseWorld(t);
  for (const walkthrough of ["", "82"]) {
    const r = candidate(one.merge, { ownerTest: true, walkthrough, proof: 1 });
    assert.equal(r.ok, false);
    assert.match(r.text, /needs a passing train and a successful walkthrough/);
    assert.deepEqual(r.calls, [`node scripts/train/train.mjs build-check --sha ${one.merge} --walkthrough-run ${walkthrough} --allow-owed`]);
    assert.equal(r.output, "");
  }
});

product.test("#3059: a main commit older than the release boundary is refused, whatever its files say", { skip: !HAVE_YAML }, (t) => {
  const { candidate, old, boundary } = releaseWorld(t);
  const r = candidate(old);
  assert.ok(!r.ok);
  assert.match(r.text, new RegExp(`::error::${old} is older than the release boundary ${boundary}`));
  assert.deepEqual([r.calls, r.output], [[], ""]);
  const first = candidate(boundary);
  assert.ok(first.ok, first.text);
  assert.equal(first.output, `sha=${boundary}\n`);
  // What the boundary stands for: the sign job hands the accepted commit to the signing script.
  assert.ok(fs.readFileSync("desktop/native/tools/distribution/developer_id.py", "utf8").includes("'--source-commit'"));
});

// #3059: the step right before the first key of sign and feed, run as written. The gh stand-in answers with the given runs
// through the step's own --jq filter.
function trainRecheck(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "release-recheck-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "gh"), `#!/bin/sh
echo "$1 $2 $3" >> "${dir}/calls"
[ -z "$GH_FAILS" ] || { echo "HTTP 502" >&2; exit 1; }
case "$2" in
  repos/modelplan/modelplan/actions/runs/77) exec jq -r "$4" "${dir}/walk.json";;
esac
exec jq -r "$4" "${dir}/runs.json"
`, { mode: 0o755 });
  const { jobs } = parseWorkflowYaml(fs.readFileSync(MACOS_RELEASE_PATH, "utf8")).doc;
  return (id, runs, { accepted = "7/1", fails = false, ownerTest = false, walkthrough = "77/1", walk = {} } = {}) => {
    const steps = jobs[id].steps, at = steps.findIndex((s) => s.env?.ACCEPTED_TRAIN);
    assert.ok(at >= 0, id + " checks the train proof again");
    const step = steps[at];
    assert.match(JSON.stringify(steps[at + 1].env), /secrets\./, id + ": right before the first key");
    assert.doesNotMatch(JSON.stringify(steps.slice(0, at)), /secrets\./, id);
    const value = { "${{ github.token }}": "synthetic", "${{ needs.candidate.outputs.sha }}": "a".repeat(40), "${{ needs.candidate.outputs.train }}": accepted };
    value["${{ inputs.owner_test }}"] = String(ownerTest);
    value["${{ inputs.daily_proof }}"] = "";
    value["${{ needs.candidate.outputs.walkthrough }}"] = walkthrough;
    fs.writeFileSync(path.join(dir, "walk.json"), JSON.stringify({ id: 77, run_attempt: 1, status: "completed", conclusion: "success", ...walk }));
    const bound = Object.fromEntries(Object.entries(step.env).map(([k, v]) => { assert.ok(v in value, v); return [k, value[v]]; }));
    fs.writeFileSync(path.join(dir, "runs.json"), JSON.stringify({ workflow_runs: runs }));
    fs.writeFileSync(path.join(dir, "calls"), "");
    const r = spawnSync("bash", ["-e", "-c", step.run], { cwd: dir, encoding: "utf8", env: { PATH: dir + ":" + process.env.PATH, GITHUB_REPOSITORY: "modelplan/modelplan", ...(fails ? { GH_FAILS: "1" } : {}), ...bound } });
    const calls = fs.readFileSync(path.join(dir, "calls"), "utf8");
    const trainCall = `api repos/modelplan/modelplan/actions/workflows/train.yml/runs?branch=main&head_sha=${"a".repeat(40)}&per_page=100 --jq\n`;
    assert.equal(calls, trainCall + (ownerTest && walkthrough ? "api repos/modelplan/modelplan/actions/runs/77 --jq\n" : ""));
    return { ok: r.status === 0, text: r.stdout + r.stderr };
  };
}
const trainAt = (id, over = {}) => ({ id, run_attempt: 1, status: "completed", conclusion: "success", head_sha: "a".repeat(40), head_branch: "main", event: "workflow_dispatch",
  path: ".github/workflows/train.yml", display_title: "main train " + "a".repeat(40), ...over });

test("#3059: sign and feed refuse to use a key once the accepted train is no longer the newest at that commit", { skip: !HAVE_YAML }, (t) => {
  const run = trainRecheck(t);
  for (const id of ["sign", "feed"]) {
    for (const runs of [[trainAt(7)], [trainAt(5, { conclusion: "failure" }), trainAt(7)], [trainAt(7, { display_title: undefined, event: "push", path: ".github/workflows/train.yml@refs/heads/main" })]]) {
      const r = run(id, runs);
      assert.ok(r.ok, id + " " + r.text);
    }
    for (const [why, runs, over, newest] of [
      ["a newer train failed during the approval wait", [trainAt(9, { conclusion: "failure" }), trainAt(7)], {}, "9/1 completed"],
      ["a newer train is still running", [trainAt(7), trainAt(9, { status: "in_progress", conclusion: null })], {}, "9/1 in_progress"],
      ["the accepted run was started again", [trainAt(7, { run_attempt: 2, status: "queued" })], {}, "7/2 queued"],
      ["a rerun of the accepted run has ended", [trainAt(7, { run_attempt: 2, conclusion: "failure" })], {}, "7/2 completed"],
      ["no train is listed", [], {}, "none"],
      ["no accepted train was handed on", [trainAt(7)], { accepted: "" }, "7/1 completed"],
    ]) {
      const r = run(id, runs, over);
      assert.ok(!r.ok, id + ": " + why);
      assert.ok(r.text.includes(`::error::the train proof of ${"a".repeat(40)} changed after it was accepted`), r.text);
      assert.ok(r.text.includes(`the newest is now ${newest};`), why + ": " + r.text);
      assert.ok(r.text.includes("nothing was signed; dispatch the release again with the newest proven commit"), r.text);
    }
    const unreadable = run(id, [trainAt(7)], { fails: true });
    assert.ok(!unreadable.ok, id);
    assert.match(unreadable.text, /HTTP 502/);
  }
});

product.test("#2584: signing rechecks the accepted walkthrough after approval before importing Developer ID", { skip: !HAVE_YAML }, (t) => {
  const run = trainRecheck(t);
  const sign = (options) => run("sign", [trainAt(7)], { ownerTest: true, ...options });
  assert.ok(sign({}).ok, "unchanged successful attempt");
  for (const walk of [
    { run_attempt: 2, status: "queued", conclusion: null },
    { run_attempt: 2, conclusion: "failure" },
    { run_attempt: 2 },
    { conclusion: "failure" },
  ]) {
    const r = sign({ walk });
    assert.equal(r.ok, false, JSON.stringify(walk));
    assert.match(r.text, /walkthrough proof/);
  }
  assert.equal(sign({ walkthrough: "" }).ok, false);
  assert.ok(sign({ ownerTest: false, walkthrough: "", walk: { conclusion: "failure" } }).ok);
  const { jobs } = parseWorkflowYaml(fs.readFileSync(MACOS_RELEASE_PATH, "utf8")).doc;
  const recheck = jobs.sign.steps.find((s) => s.env?.ACCEPTED_TRAIN);
  for (const key of ["OWNER_TEST", "ACCEPTED_WALKTHROUGH"]) {
    const altered = structuredClone(jobs);
    delete altered.sign.steps.find((s) => s.env?.ACCEPTED_TRAIN).env[key];
    assert.ok(macosReleaseProblems(JSON.stringify({ jobs: altered }), MACOS_RELEASE_PATH).some((p) => p.includes("recheck the accepted walkthrough")), key);
  }
  assert.equal(recheck.env.ACCEPTED_WALKTHROUGH, "${{ needs.candidate.outputs.walkthrough }}");
});

test("#3059: the recheck counts the same runs as train.mjs", { skip: !HAVE_YAML }, (t) => {
  const run = trainRecheck(t);
  for (const [why, over] of [
    ["a dispatch that asked for another commit", { display_title: "main train " + "b".repeat(40) }],
    ["another workflow", { path: ".github/workflows/desktop.yml" }],
    ["another branch", { head_branch: "topic" }],
    ["another event", { event: "pull_request" }],
    ["a newer train of this commit", {}],
  ]) {
    const runs = [trainAt(9, { conclusion: "failure", ...over }), trainAt(7)];
    const picked = latestPerSha(runs).get("a".repeat(40)).id;
    assert.equal(picked, why === "a newer train of this commit" ? 9 : 7, why);
    assert.equal(run("sign", runs).ok, picked === 7, why);
  }
});

test("#3059: the candidate job checks out github.sha and every later job the accepted commit, each exactly once", { skip: !HAVE_YAML }, () => {
  const real = fs.readFileSync(MACOS_RELEASE_PATH, "utf8");
  // JSON is YAML: a changed document goes through the same parser as the real one, which alone gives no such finding.
  const found = (doc) => macosReleaseProblems(JSON.stringify(doc), MACOS_RELEASE_PATH).filter((p) => p.endsWith("(#3059)"));
  assert.deepEqual(found(parseWorkflowYaml(real).doc), []);
  const refused = (change, want, why) => {
    const doc = parseWorkflowYaml(real).doc;
    change(doc.jobs);
    assert.ok(found(doc).some((p) => want.test(p)), why);
  };
  const checkout = (job) => job.steps.findIndex((s) => /^actions\/checkout@/.test(s.uses ?? ""));
  const own = /job candidate must check out github\.sha, once/;
  for (const [why, change] of [
    ["the raw input", (s) => { s.with.ref = "${{ inputs.expected_sha }}"; }],
    ["no ref", (s) => { delete s.with.ref; }],
    ["a branch", (s) => { s.with.ref = "main"; }],
    ["another repository", (s) => { s.with.repository = "example/other"; }],
  ]) refused((jobs) => change(jobs.candidate.steps[checkout(jobs.candidate)]), own, "candidate: " + why);
  refused((jobs) => jobs.candidate.steps.splice(checkout(jobs.candidate), 1), own, "candidate: no checkout");
  refused((jobs) => jobs.candidate.steps.splice(-1, 0, { uses: "actions/checkout@v4", with: { ref: "${{ inputs.expected_sha }}" } }), own, "candidate: a second checkout");
  for (const id of ["build", "sign", "feed"]) {
    const want = new RegExp(`job ${id} must check out exactly the accepted commit, once`);
    refused((jobs) => jobs[id].steps.splice(checkout(jobs[id]), 1), want, id + ": no checkout");
    refused((jobs) => jobs[id].steps.push(structuredClone(jobs[id].steps[checkout(jobs[id])])), want, id + ": a second checkout");
  }
});

test("#3059: the policy keeps the second look at the train proof in front of every key", { skip: !HAVE_YAML }, () => {
  const real = fs.readFileSync(MACOS_RELEASE_PATH, "utf8");
  const before = /must check the train proof again right before its first secret/;
  for (const id of ["sign", "feed"]) {
    for (const [why, change, want = before] of [
      ["removed", (steps, at) => steps.splice(at, 1)],
      ["moved behind the first key", (steps, at) => steps.splice(at + 1, 0, ...steps.splice(at, 1))],
      ["a step between it and the key", (steps, at) => steps.splice(at + 1, 0, { run: "sleep 3600" })],
      ["may fail", (steps, at) => { steps[at]["continue-on-error"] = true; }],
      ["may be skipped", (steps, at) => { steps[at].if = "${{ !inputs.owner_test }}"; }],
      ["another run than the accepted one", (steps, at) => { steps[at].env.ACCEPTED_TRAIN = "7/1"; }],
      ["another commit", (steps, at) => { steps[at].env.SOURCE_COMMIT = "${{ inputs.expected_sha }}"; }],
      ["a script that always succeeds", (steps, at) => { steps[at].run = "true\n"; }],
      ["a refusal that succeeds", (steps, at) => { const run = steps[at].run; steps[at].run = run.replace("exit 1;", "exit 0;"); assert.notEqual(steps[at].run, run); }],
      ["a line ahead of the script", (steps, at) => { steps[at].run = "exit 0\n" + steps[at].run; }],
      ["a key used after it failed", (steps, at) => { steps[at + 1].if = "${{ always() }}"; }, /may read no secret after a failed step/],
    ]) {
      const doc = parseWorkflowYaml(real).doc, steps = doc.jobs[id].steps;
      change(steps, steps.findIndex((s) => s.env?.ACCEPTED_TRAIN));
      assert.ok(macosReleaseProblems(JSON.stringify(doc), MACOS_RELEASE_PATH).some((p) => want.test(p)), id + ": " + why);
    }
  }
  const unnamed = real.replace("        id: proof\n", "");
  assert.notEqual(unnamed, real);
  assert.ok(macosReleaseProblems(unnamed, MACOS_RELEASE_PATH).some((p) => /accepted train from the step that verifies it/.test(p)));
});

test("#3059: only the candidate job may run or name another commit than the accepted one", { skip: !HAVE_YAML }, () => {
  const real = fs.readFileSync(MACOS_RELEASE_PATH, "utf8");
  assert.deepEqual(macosReleaseProblems(real, MACOS_RELEASE_PATH), []);
  const { jobs } = parseWorkflowYaml(real).doc;
  for (const id of ["build", "sign", "feed"]) assert.equal(jobs[id].steps[0].with.ref, "${{ needs.candidate.outputs.sha }}", id);
  const job = (id, from, to) => {
    const at = real.indexOf(`\n  ${id}:\n`), text = real.slice(at);
    assert.ok(at > 0 && text.includes(from), id + ": " + from);
    return real.slice(0, at) + text.replace(from, () => to);
  };
  const ref = "          ref: ${{ needs.candidate.outputs.sha }}\n";
  for (const [why, text, want] of [
    ...["build", "sign", "feed"].flatMap((id) => [
      ["no ref in " + id, job(id, ref, ""), /must check out exactly the accepted commit/],
      ["the head in " + id, job(id, ref, "          ref: ${{ github.sha }}\n"), /must check out exactly the accepted commit/],
      ["the raw input in " + id, job(id, ref, "          ref: ${{ inputs.expected_sha }}\n"), /must check out exactly the accepted commit/],
      ["another repository in " + id, job(id, ref, ref + "          repository: example/other\n"), /must check out exactly the accepted commit/],
    ]),
    ["the draft tag at the head", real.replace('--target "$SOURCE_COMMIT"', '--target "$GITHUB_SHA"'), /may name no commit but the accepted one/],
    ["the workflow commit in the draft notes", real.replace("modelplan/modelplan $SOURCE_COMMIT, run", "modelplan/modelplan $GITHUB_WORKFLOW_SHA, run"), /may name no commit but the accepted one/],
    ["sign without the candidate", real.replace("needs: [candidate, build]\n", "needs: build\n"), /must need the candidate job/],
    ["the raw input as the output", real.replace("sha: ${{ steps.accept.outputs.sha }}", "sha: ${{ inputs.expected_sha }}"), /only the commit its last step accepted/],
    ["no train in the output", real.replace("      train: ${{ steps.proof.outputs.train }}\n", ""), /and the train that proved it/],
    ["a check that may fail", real.replace("      - name: Require full train proof at the release commit\n", "      - name: Require full train proof at the release commit\n        continue-on-error: true\n"), /run every check and fail on each/],
    ["a check that may be skipped", real.replace("      - name: Require full train proof at the release commit\n", "      - name: Require full train proof at the release commit\n        if: ${{ !inputs.owner_test }}\n"), /run every check and fail on each/],
  ]) { assert.notEqual(text, real, why); assert.ok(macosReleaseProblems(text, MACOS_RELEASE_PATH).some((p) => want.test(p)), why); }
});

test("D594: only the sign job of macos-release.yml names the macos-release environment or a secret", () => {
  const real = fs.readFileSync(MACOS_RELEASE_PATH, "utf8");
  assert.deepEqual(macosReleaseProblems(real, MACOS_RELEASE_PATH), []);
  assert.deepEqual(workflowProblems(real, MACOS_RELEASE_PATH), []);
  // macrevb-1550-2: every YAML spelling of the environment in another workflow is refused. R1393-1: GitHub matches
  // environment names case-insensitively, so every capitalization is the same credential-bearing environment.
  for (const name of Object.keys(RELEASE_ENVIRONMENTS)) {
    const variants = [name, name.toUpperCase(), name[0].toUpperCase() + name.slice(1), name.replace(/-(\w)/, (_, c) => "-" + c.toUpperCase()), name.replace("macos", "MacOS")];
    for (const env of variants) for (const other of [
      `on: pull_request\njobs:\n  steal:\n    runs-on: macos-latest\n    environment: ${env}\n`,
      `jobs:\n  steal:\n    environment:\n      name: "${env}"\n`,
      `jobs:\n  steal:\n    environment: {name: ${env}, url: "https://x"}\n`,
      `jobs:\n  steal:\n    environment: { "name" : '${env}' }\n`,
      `jobs:\n  steal: {runs-on: macos-latest, environment: ${env}}\n`,
    ]) assert.ok(workflowProblems(other, ".github/workflows/other.yml").includes("only macos-release.yml may use the release environments"), other);
    // R1393-1: inside macos-release.yml a job other than the approved one may not request it in any capitalization either.
    for (const env of variants) for (const form of [`    environment: ${env}\n`, `    environment:\n      name: ${env}\n`, `    environment: {name: "${env}"}\n`]) {
      const b = real.replace("  build:\n", "  build:\n" + form);
      assert.notEqual(b, real);
      assert.ok(workflowProblems(b, MACOS_RELEASE_PATH).some((p) => /may not use environment|must be used by exactly|release environment jobs/.test(p)), form);
    }
  }
  // #1393 pre-review P1-3: a reusable workflow elsewhere can request the environment itself, so no other workflow may
  // hand it inherited secrets or name a release secret; P2-6: compatibility spellings (U+017F for s) fold too.
  const other = ".github/workflows/other.yml";
  for (const caller of [
    "jobs:\n  x:\n    uses: someone/repo/.github/workflows/w.yml@0123456789abcdef0123456789abcdef01234567\n    secrets: inherit\n",
    "jobs:\n  x: {uses: someone/repo/.github/workflows/w.yml@main, secrets: inherit}\n",
    "jobs:\n  x:\n    uses: ./.github/workflows/w.yml\n    \"secrets\": 'inherit'\n",
    "jobs:\n  x:\n    uses: someone/repo/.github/workflows/w.yml@main\n    secrets:\n      K: ${{ secrets.MACOS_CERTIFICATE_P12_BASE64 }}\n",
    "jobs:\n  x:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo\n        env:\n          K: ${{ secrets.sparkle_ed25519_private_key }}\n",
    "jobs:\n  x:\n    environment: macoſ-releaſe\n",
  ]) assert.ok(workflowProblems(caller, other).some((p) => /release environments|release secret|secrets: inherit/.test(p)), caller);
  const bad = [
    real.replace("on:\n  workflow_dispatch:", "on:\n  workflow_dispatch:\n  pull_request:"),
    real.replace("  build:\n", "  build:\n    env:\n      LEAK: ${{ secrets.MACOS_TEAM_ID }}\n"),
    real.replace("    environment: macos-release\n", ""),
    real.replace("    environment: macos-release\n", "    environment: {name: macos-release}\n    env:\n      MACOS_TEAM_ID: ${{ secrets.MACOS_TEAM_ID }}\n"),
    real.replace("    environment: macos-release\n", "    environment: macos-release\n    env:\n      ALL: ${{ toJSON(secrets) }}\n"),
    real.replace("  build:\n", "  build:\n    environment: macos-release\n"),
    real.replace("MACOS_TEAM_ID: ${{ secrets.MACOS_TEAM_ID }}", "MACOS_TEAM_ID: ${{ secrets.GITHUB_TOKEN_OTHER }}"),
  ];
  for (const b of bad) { assert.notEqual(b, real); assert.ok(macosReleaseProblems(b, MACOS_RELEASE_PATH).length > 0 || !HAVE_YAML); }
  // The inline object form, or another capitalization, is accepted for the right job (it is the same request).
  assert.deepEqual(macosReleaseProblems(real.replace("    environment: macos-release\n", "    environment: {name: macos-release}\n"), MACOS_RELEASE_PATH), []);
  assert.deepEqual(macosReleaseProblems(real.replace("    environment: macos-release\n", "    environment: MacOS-Release\n"), MACOS_RELEASE_PATH), []);
  for (const f of fs.readdirSync(".github/workflows").filter((n) => /\.ya?ml$/.test(n)))
    assert.deepEqual(macosReleaseProblems(fs.readFileSync(path.join(".github/workflows", f), "utf8"), ".github/workflows/" + f), [], f);
});

test("D648: in train-ok.yml only red and requeue hold actions: write; requeue holds no secret, runs only requeue.mjs, behind TRAIN_REQUEUE", () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/train-ok.yml", import.meta.url), "utf8");
  assert.deepEqual(trainOkProblems(text), []);
  const requeueCommand = "        run: node scripts/train/requeue.mjs\n";
  const appendRequeueStep = (step) => text.replace(requeueCommand, requeueCommand + step);
  const bad = [
    ["publish gains actions: write", text.replace("      checks: write\n      actions: read\n", "      checks: write\n      actions: write\n")],
    ["requeue names a secret", text.replace("          GITHUB_TOKEN: ${{ github.token }}\n        run: node scripts/train/requeue.mjs", "          GITHUB_TOKEN: ${{ secrets.TRAIN_REVERT_TOKEN }}\n        run: node scripts/train/requeue.mjs")],
    ["requeue runs something else", text.replace("run: node scripts/train/requeue.mjs", "run: node scripts/train/requeue.mjs --anything")],
    ["requeue without its switch", text.replace(" && vars.TRAIN_REQUEUE != 'off'", "")],
    ["SOL-1628-1: publish gets write-all", text.replace("    environment: merge-gates\n    permissions:\n      contents: read\n      checks: write\n      actions: read\n", "    environment: merge-gates\n    permissions: write-all\n")],
    ["SOL-1628-1: publish inherits workflow-level actions: write", text.replace("    permissions:\n      contents: read\n      checks: write\n      actions: read\n", "").replace("permissions:\n  contents: read\nconcurrency", "permissions:\n  contents: read\n  actions: write\nconcurrency")],
    ["SOL-1628-1: revert inherits workflow-level write-all", text.replace("permissions:\n  contents: read\nconcurrency", "permissions: write-all\nconcurrency").replace("    permissions:\n      contents: read\n      actions: read\n      issues: read\n      pull-requests: read\n", "")],
    ["SOL-1628-1: requeue switch only in a comment", text.replace(" && vars.TRAIN_REQUEUE != 'off'", "").replace("    runs-on: ubuntu-latest\n    timeout-minutes: 5\n", "    # vars.TRAIN_REQUEUE != 'off'\n    runs-on: ubuntu-latest\n    timeout-minutes: 5\n")],
    ["SOL-1628-2: requeue gains a second shell step ('- run:')", appendRequeueStep("      - run: node scripts/train/red.mjs\n")],
    ["SOL-1628-2: requeue gains a second shell step ('name:' then 'run:')", appendRequeueStep("      - name: Extra\n        run: node scripts/train/red.mjs\n")],
    ["SOL-1628-2: red gains a second shell step", text.replace("      - name: Rerun once, attribute, keep the incident\n", "      - run: echo extra\n      - name: Rerun once, attribute, keep the incident\n")],
    ["requeue in an environment", text.replace("  requeue:\n", "  requeue:\n    environment: merge-gates\n")],
  ];
  // The SOL-1628 fixtures need the structural (parsed YAML) view: skipped when PyYAML is missing (repo-checks sets MODELPLAN_REQUIRE_YAML=1).
  const structural = parseWorkflowYaml("a: 1").doc !== undefined;
  for (const [why, b] of bad) {
    if (!structural && why.startsWith("SOL-1628")) continue;
    assert.notEqual(b, text, why);
    assert.ok(trainOkProblems(b).length > 0, why);
  }
});

test("#4505: only the pinned publisher may use the storage keys", () => {
  const path = ".github/workflows/macos-update-publish.yml";
  const real = fs.readFileSync(path, "utf8");
  assert.deepEqual(workflowProblems(real, path), []);
  for (const changed of [
    real.replace("contents: read", "contents: write"),
    real.replace("refs/heads/main", "refs/heads/feature"),
    real.replace("workflow_dispatch:", "pull_request:"),
    real.replace("persist-credentials: false", "persist-credentials: true"),
    real.replace("Check publication", "Check publication\n        env: { EXTRA: ${{ secrets.R2_UPDATES_SECRET_ACCESS_KEY }} }"),
  ]) {
    assert.notEqual(changed, real);
    assert.ok(macosReleaseProblems(changed, path).length);
  }
  for (const key of ["R2_UPDATES_ACCESS_KEY_ID", "R2_UPDATES_SECRET_ACCESS_KEY", "R2_UPDATES_ACCOUNT_ID"]) {
    assert.ok(macosReleaseProblems("env: { KEY: ${{ secrets." + key + " }} }", ".github/workflows/other.yml").length);
  }
  for (const name of ["macos-delivery", "macos-publish"]) {
    assert.ok(macosReleaseProblems("environment: " + name, ".github/workflows/other.yml").length);
  }
});

test("D531: only the feed job of macos-release.yml names the macos-update environment or the Sparkle key", () => {
  const real = fs.readFileSync(MACOS_RELEASE_PATH, "utf8");
  for (const b of [
    real.replace("SPARKLE_ED25519_PRIVATE_KEY: ${{ secrets.SPARKLE_ED25519_PRIVATE_KEY }}", "SPARKLE_ED25519_PRIVATE_KEY: ${{ secrets.MACOS_CERTIFICATE_P12_BASE64 }}"),
    real.replace("MACOS_TEAM_ID: ${{ secrets.MACOS_TEAM_ID }}", "MACOS_TEAM_ID: ${{ secrets.SPARKLE_ED25519_PRIVATE_KEY }}"),
    real.replace("    environment: macos-update\n", ""),
    real.replace("  build:\n", "  build:\n    environment: {name: macos-update}\n"),
    real.replace("  build:\n", "  build:\n    environment: {name: MACOS-UPDATE}\n"),
  ]) { assert.notEqual(b, real); assert.ok(macosReleaseProblems(b, MACOS_RELEASE_PATH).length > 0 || !HAVE_YAML); }
});

// D655 step 0: the main train runs native-headless once. train.yml calls the pinned trusted-mac.yml native-headless leg
// itself (train-native-headless, the train judge's evidence) and also calls desktop.yml, whose own native-headless job
// calls the same task on the same commit; that second copy only queued behind the first on the one non-GUI Mac.
// desktop.yml's native-headless must therefore refuse a run whose caller workflow is train.yml.
const TRAIN_CALLER_REF = "modelplan/modelplan/.github/workflows/train.yml@";
function jobBlock(text, id) {
  const m = new RegExp("^  " + id + ":\\n((?:    .*\\n|\\s*\\n|  #.*\\n)*)", "m").exec(text);
  return m ? m[1] : null;
}
export function trainNativeHeadlessRuns(trainText, desktopText) {
  const direct = [...trainText.matchAll(/^  ([\w-]+):\n((?:    .*\n|\s*\n)*)/gm)].filter(([, , body]) => /\n?\s+uses: modelplan\/modelplan\/\.github\/workflows\/trusted-mac\.yml@\w+/.test(body) && /\btask: native-headless\b/.test(body)).length;
  const callsDesktop = /^\s+uses: \.\/\.github\/workflows\/desktop\.yml$/m.test(trainText);
  const job = jobBlock(desktopText, "native-headless");
  assert.ok(job, "desktop.yml has a native-headless job");
  const ifLine = /^    if: (.*)$/m.exec(job)?.[1] ?? "";
  const refusesTrain = ifLine.includes("!startsWith(github.workflow_ref, '" + TRAIN_CALLER_REF + "')");
  return direct + (callsDesktop && !refusesTrain ? 1 : 0);
}

test("D655 step 0: a main train runs native-headless once, not again through desktop.yml", () => {
  const train = fs.readFileSync(new URL("../../.github/workflows/train.yml", import.meta.url), "utf8");
  const desktop = fs.readFileSync(new URL("../../.github/workflows/desktop.yml", import.meta.url), "utf8");
  assert.equal(trainNativeHeadlessRuns(train, desktop), 1);
  // Dropping the exclusion brings the duplicate back, and so does a second direct leg.
  const headless = jobBlock(desktop, "native-headless");
  assert.equal(trainNativeHeadlessRuns(train, desktop.replace(headless, headless.replace("!startsWith(github.workflow_ref, '" + TRAIN_CALLER_REF + "') && ", ""))), 2);
  assert.equal(trainNativeHeadlessRuns(train + "\n  again:\n    uses: modelplan/modelplan/.github/workflows/trusted-mac.yml@4357b4ddf0352ebaf9caceb47a7a7c570e63a2ff\n    with:\n      task: native-headless\n", desktop), 2);
  // PR, merge group and dispatch keep their native-headless job. #1477: a push leaves it to the train, only while the train is on.
  assert.ok(/^    if: (.*)$/m.exec(jobBlock(desktop, "native-headless"))[1].endsWith(" && (github.event_name != 'push' || vars.MAIN_TRAIN != 'on') }}"));
});

test("D617: owner-test signing runs only through the main-only macos-release sign job; the release path is unchanged", () => {
  const real = fs.readFileSync(MACOS_RELEASE_PATH, "utf8");
  assert.match(real, /\n      owner_test:\n/);
  assert.deepEqual(macosReleaseProblems(real, MACOS_RELEASE_PATH), []);
  // Every job is gated to main; no job without the environment reads a key, whichever package it builds.
  for (const line of real.split("\n").filter((l) => /^    if: /.test(l))) {
    assert.ok(line.includes("github.ref == 'refs/heads/main'"), line);
    assert.ok(!/refs\/tags|startsWith\(github\.ref/.test(line), line);
  }
  const ownerJob = "\n  owner-sign:\n    runs-on: macos-latest\n    steps:\n      - name: sign\n        env:\n          MACOS_TEAM_ID: ${{ secrets.MACOS_TEAM_ID }}\n        run: python3 desktop/native/tools/distribution/developer_id.py sign --owner-test\n";
  assert.ok(macosReleaseProblems(real.trimEnd() + "\n" + ownerJob, MACOS_RELEASE_PATH).length > 0);
  assert.ok(macosReleaseProblems(real.trimEnd() + "\n" + ownerJob.replace("    steps:", "    environment: macos-release\n    steps:"), MACOS_RELEASE_PATH).length > 0 || !HAVE_YAML);
  assert.ok(workflowProblems("on: workflow_dispatch\njobs:\n  owner:\n    environment: macos-release\n    runs-on: macos-latest\n", ".github/workflows/owner-test-sign.yml").length > 0);
});

test("D665 (sealed-owner-test): no dependency install beside a secret, owner test runs upload only the checked parts, the app is assembled and delivered only in the sign job", () => {
  const real = fs.readFileSync(MACOS_RELEASE_PATH, "utf8");
  assert.deepEqual(macosReleaseProblems(real, MACOS_RELEASE_PATH), []);
  // The owner test package carries the updater (gear lamp, D625) when updater is on; the feed job still never runs for it.
  assert.match(real, /\n {10}MODELPLAN_SPARKLE: \$\{\{ inputs\.updater && '1' \|\| '0' \}\}\n/);
  assert.match(real, /\n  feed:\n[^]*?\n    if: \$\{\{[^\n]*&& inputs\.updater && !inputs\.owner_test && inputs\.daily_proof == '' \}\}\n/);
  // Every upload is release-only except the one owner test parts upload, which follows the parts check in the build job.
  const uploads = real.split("\n").filter((l) => /^\s+- uses: actions\/upload-artifact@/.test(l));
  const releaseOnlyUploads = real.match(/- uses: actions\/upload-artifact@[^\n]*\n(?: {8}#[^\n]*\n)* {8}if: \$\{\{ !inputs\.owner_test \}\}\n/g) ?? [];
  const partsUploads = real.match(/- uses: actions\/upload-artifact@[^\n]*\n(?: {8}#[^\n]*\n)* {8}if: \$\{\{ inputs\.owner_test \}\}\n {8}with:\n {10}name: modelplan-macos-owner-test-parts\n/g) ?? [];
  assert.equal(partsUploads.length, 1);
  // The feed job's mutually exclusive uploads are guarded by the job's own if (never for owner_test).
  assert.equal(uploads.length, releaseOnlyUploads.length + partsUploads.length + 2);
  assert.doesNotMatch(real.split("\n").filter((l) => !/^\s*#/.test(l)).join("\n"), /handoff\.py|\.sealed|MACOS_OWNER_TEST_HANDOFF|Refuse an owner test run|Stop an owner test run/);
  if (!HAVE_YAML) return;
  const has = (b, re) => macosReleaseProblems(b, MACOS_RELEASE_PATH).some((p) => re.test(p));
  const signStart = "    environment: macos-release\n    timeout-minutes: 75\n    steps:\n";
  const feedStart = "    environment: macos-update\n    timeout-minutes: 30\n    steps:\n";
  assert.ok(real.includes(signStart) && real.includes(feedStart));
  // (1) npm ci / pnpm install / an app build in a job with a release secret, an environment or a write token is refused.
  for (const step of [
    "      - run: npm ci --prefix desktop/cockpit --ignore-scripts\n",
    "      - run: pnpm install --frozen-lockfile\n",
    "      - run: bash desktop/native/tools/package-neutral.sh a b --owner-test-parts\n",
    "      - run: swift build --package-path desktop/native\n",
    "      - run: python3 -m pip install cryptography\n",
    "      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4\n",
  ]) {
    assert.ok(has(real.replace(signStart, signStart + step), /installs or builds dependencies/), step);
    assert.ok(has(real.replace(feedStart, feedStart + step), /installs or builds dependencies/), step);
  }
  // The build job (it runs npm ci) may not gain a secret or a write token either.
  const buildPerms = "    permissions:\n      contents: read\n      actions: read\n    runs-on: macos-latest\n    timeout-minutes: 30\n";
  assert.ok(real.includes(buildPerms));
  assert.ok(has(real.replace(buildPerms, buildPerms.replace("contents: read", "contents: write")), /installs or builds dependencies/));
  assert.ok(has(real.replace(buildPerms, buildPerms.replace("    permissions:\n      contents: read\n      actions: read\n", "")).replace("permissions:\n  contents: read\n", "permissions: write-all\n"), /installs or builds dependencies/));
  const pubKey = "      - name: Archive the unsigned app for the signing job\n";
  assert.ok(real.includes(pubKey));
  assert.ok(has(real.replace(pubKey, "      - name: Read a key\n        env:\n          K: ${{ secrets.OWNER_TEST_RELEASE_TOKEN }}\n        run: true\n" + pubKey), /installs or builds dependencies/));
  // (2) Owner test runs upload only the checked parts: any other artifact, a parts upload without its check (or with a
  // check that may fail open), under another name or guard, or from the environment job is refused.
  const plainGuard = "        if: ${{ !inputs.owner_test }}\n        with:\n          name: modelplan-macos-release-unsigned\n";
  const partsGuard = "        if: ${{ inputs.owner_test }}\n        with:\n          name: modelplan-macos-owner-test-parts\n";
  assert.ok(real.includes(plainGuard) && real.includes(partsGuard));
  const partsStep = real.match(/\n      - name: Check and archive the owner test parts[^\n]*\n[^]*?\n      - uses: /)[0];
  const sealedUpload = "      - uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02 # v4\n        if: ${{ inputs.owner_test }}\n        with:\n          name: modelplan-macos-owner-test-sealed\n          path: ${{ runner.temp }}/sealed/x.sealed\n";
  const signedPartsUpload = "      - uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02 # v4\n        if: ${{ inputs.owner_test }}\n        with:\n          name: modelplan-macos-owner-test-parts\n          path: ${{ runner.temp }}/signed-artifact/\n";
  const deleteKeychain = "      - name: Delete the temporary keychain\n";
  for (const b of [
    real.replace("\n  sign:\n", "\n" + sealedUpload + "\n  sign:\n"),
    real.replace(deleteKeychain, signedPartsUpload + deleteKeychain),
    real.replace(partsStep, "\n      - uses: "),
    real.replace(partsStep, partsStep.replace("owner_test_parts.py check-parts", "owner_test_parts.py check-archive")),
    real.replace(partsStep, partsStep.replace("        if: ${{ inputs.owner_test }}\n", "        if: ${{ inputs.owner_test }}\n        continue-on-error: true\n")),
    real.replace(partsStep, partsStep.replace("        if: ${{ inputs.owner_test }}\n", "        if: ${{ inputs.owner_test || inputs.updater }}\n")),
    real.replace(partsGuard, partsGuard.replace("modelplan-macos-owner-test-parts", "modelplan-macos-owner-test")),
    real.replace(partsGuard, partsGuard.replace("if: ${{ inputs.owner_test }}", "if: ${{ always() }}")),
    real.replace(partsGuard, partsGuard.replace("if: ${{ inputs.owner_test }}", "if: ${{ inputs.owner_test || inputs.updater }}")),
    real.replace(plainGuard, plainGuard.replace("        if: ${{ !inputs.owner_test }}\n", "")),
    real.replace(plainGuard, plainGuard.replace("!inputs.owner_test", "!inputs.owner_test || inputs.updater")),
    real.replace(plainGuard, plainGuard.replace("!inputs.owner_test", "inputs.owner_test")),
    real.replace(plainGuard, plainGuard.replace("!inputs.owner_test", "!inputs.owner_tests")),
  ]) { assert.notEqual(b, real); assert.ok(has(b, /during an owner test run/), b.length); }
  // A guard written as a longer conjunction still counts as release-only.
  assert.ok(!has(real.replace(plainGuard, plainGuard.replace("!inputs.owner_test", "!inputs.owner_test && inputs.updater")), /during an owner test run/));
  // (3) The runnable owner test app: never packaged here, assembled only in the sign job's owner_test step.
  const partsBuild = 'package-neutral.sh "$RUNNER_TEMP/cli-archives" "$RUNNER_TEMP/release-build" --owner-test-parts\n';
  assert.ok(real.includes(partsBuild));
  assert.ok(has(real.replace(partsBuild, partsBuild.replace("--owner-test-parts", "--owner-test")), /packages the runnable owner test app/));
  const assemble = real.match(/\n      - name: Assemble the owner test app[^\n]*\n[^]*?\n      - name: /)[0];
  assert.ok(has(real.replace(assemble, assemble.replace("        if: ${{ inputs.owner_test }}\n", "")), /assembles the owner test app/));
  assert.ok(has(real.replace(partsStep, partsStep.replace("owner_test_parts.py check-parts", "owner_test_parts.py assemble --output x && owner_test_parts.py check-parts")), /assembles the owner test app/));
  // (4) The private repository's token: one owner_test step's env, a --draft release in OWNER_TEST_RELEASE_REPO, no other secret.
  const deliver = real.match(/\n      - name: Deliver the owner test package to the private draft release[^\n]*\n[^]*?\n      - name: /)[0];
  const tokenLine = "          GH_TOKEN: ${{ secrets.OWNER_TEST_RELEASE_TOKEN }}\n";
  assert.ok(deliver.includes(tokenLine));
  for (const b of [
    real.replace(deliver, deliver.replace("        if: ${{ inputs.owner_test }}\n", "")),
    real.replace(deliver, deliver.replace(" --draft", "")),
    real.replace(deliver, deliver.replace('-R "$OWNER_TEST_RELEASE_REPO"', '-R "$GITHUB_REPOSITORY"')),
    real.replace(deliver, deliver.replace(tokenLine, tokenLine + "          MACOS_TEAM_ID: ${{ secrets.MACOS_TEAM_ID }}\n")),
    real.replace(signStart, signStart + "      - name: early\n        if: ${{ inputs.owner_test }}\n        env:\n          T: ${{ secrets.OWNER_TEST_RELEASE_TOKEN }}\n        run: true\n"),
  ]) { assert.notEqual(b, real); assert.ok(has(b, /OWNER_TEST_RELEASE_TOKEN only in the env/), b.length); }
  // (5) An owner test receipt cannot reach the feed job: it must not run for owner_test, and it may download no artifact.
  const feedIf = "&& inputs.updater && !inputs.owner_test && inputs.daily_proof == '' }}\n";
  assert.ok(real.includes(feedIf));
  for (const b of [
    real.replace(feedIf, "&& inputs.updater }}\n"),
    real.replace(feedIf, "&& (inputs.updater || !inputs.owner_test) }}\n"),
    ...["modelplan-macos-owner-test-parts", "modelplan-macos-release-unsigned"].map((name) =>
      real.replace(feedStart, feedStart + `      - uses: actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093 # v4\n        with:\n          name: ${name}\n`)),
  ]) { assert.notEqual(b, real); assert.ok(has(b, /the feed job/), b.length); }
});

test("#4337: a signed file leaves the runner only by the pinned steps; any other upload is refused", { skip: !HAVE_YAML }, () => {
  const real = fs.readFileSync(MACOS_RELEASE_PATH, "utf8");
  const found = (doc) => macosReleaseProblems(JSON.stringify(doc), MACOS_RELEASE_PATH).filter((p) => p.endsWith("(#4337)"));
  assert.deepEqual(found(parseWorkflowYaml(real).doc), []);
  const refused = (why, change, want) => {
    const doc = parseWorkflowYaml(real).doc;
    change(doc.jobs);
    assert.ok(found(doc).some((p) => want.test(p)), why + ": " + found(doc).join("\n"));
  };
  const upload = (name, path, action = "actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02") => ({ if: "${{ !inputs.owner_test }}", uses: action, with: { name, path } });
  const signed = "${{ runner.temp }}/signed-artifact/", listed = /uploads an artifact that is not listed/;
  refused("the artifact of before", (j) => j.sign.steps.push(upload("modelplan-macos-developer-id", signed)), listed);
  refused("no name", (j) => j.sign.steps.push(upload(undefined, signed)), listed);
  refused("a listed name in the sign job", (j) => j.sign.steps.push(upload("modelplan-macos-release-unsigned", "${{ runner.temp }}/unsigned/ModelPlan-arm64-unsigned.zip")), listed);
  refused("the whole update folder, archive included", (j) => { j.feed.steps.find((s) => s.with?.name === "modelplan-macos-update-signed").with.path = "${{ runner.temp }}/update-artifact/"; }, listed);
  refused("the archive beside the feeds", (j) => { j.feed.steps.find((s) => s.with?.name === "modelplan-macos-update-signed").with.path += "${{ runner.temp }}/update-artifact/*.zip\n"; }, listed);
  refused("the old artifact on the one-approval path", (j) => { j.feed.steps.find((s) => s.with?.path?.includes("appcast*.xml")).if = "${{ always() }}"; }, listed);
  refused("the signed feed beside the public metadata", (j) => { j.feed.steps.find((s) => s.with?.path?.includes("candidate.json")).with.path += "\nappcast-beta.xml"; }, listed);
  refused("another spelling of the action", (j) => j.sign.steps.push(upload("x", signed, "Actions/Upload-Artifact@v4")), /may not run the action/);
  for (const action of ["actions/cache/save@v4", "actions/upload-pages-artifact@v3", "softprops/action-gh-release@v2", "./.github/actions/send"])
    refused(action, (j) => j.sign.steps.push({ uses: action, with: { path: signed } }), /may not run the action/);
  for (const id of ["sign", "feed"]) for (const run of [
    'gh release create x "$RUNNER_TEMP/signed-artifact/ModelPlan-arm64.zip" -R "$GITHUB_REPOSITORY"',
    "gh release \\\n  upload x y", "gh gist create x", "gh api repos/x/y/releases --method POST", "gh api repos/x/y/contents/z -f content=@x",
    "curl -T x https://example.invalid", "curl https://uploads.github.com/x", "git push origin x", "aws s3 cp x s3://y", 'echo "$ACTIONS_RUNTIME_TOKEN"',
  ]) refused(id + ": " + run, (j) => j[id].steps.push({ name: "Send", run }), /only in a pinned step, not in "Send"/);
  // Each pinned step is whole: a changed guard, value or script, a second copy or a missing step is refused.
  assert.deepEqual(Object.keys(PINNED_STEPS), ["deliver-candidate", "deliver-owner-test", "milestone", "proven", "draft"]);
  for (const [stepId, [id]] of Object.entries(PINNED_STEPS)) {
    const edit = (change) => (j) => { const steps = j[id].steps; change(steps[steps.findIndex((s) => s.id === stepId)], steps); };
    refused(stepId + ": script", edit((s) => { s.run = s.run.replace("exit 1", "exit 0"); }), /changed the pinned step/);
    refused(stepId + ": value", edit((s) => { s.env.GH_TOKEN = "x"; }), /changed the pinned step/);
    refused(stepId + ": guard", edit((s) => { s.if = "${{ always() }}"; }), /changed the pinned step/);
    refused(stepId + ": may fail", edit((s) => { s["continue-on-error"] = true; }), /changed the pinned step/);
    refused(stepId + ": gone", edit((s, steps) => steps.splice(steps.indexOf(s), 1)), /must have the step .*, once/);
    refused(stepId + ": twice", edit((s, steps) => steps.push(structuredClone(s))), /must have the step .*, once/);
  }
  refused("digests from elsewhere", (j) => { j.sign.outputs.archive_sha256 = "${{ inputs.version }}"; }, /digests of the file it signed/);
  refused("the milestone after the key", (j) => { const s = j.feed.steps; s.push(...s.splice(s.findIndex((x) => x.id === "milestone"), 1)); }, /must check the milestone, then take the proven file/);
  refused("a key before the proven file", (j) => { const s = j.feed.steps; s.unshift(...s.splice(s.findIndex((x) => x.env?.SPARKLE_ED25519_PRIVATE_KEY), 1)); }, /must check the milestone, then take the proven file/);
});

// #4337: the pinned steps, run as written. gh answers from files, through the step's own --jq filter, and records its calls.
function releaseStep(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "release-step-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "gh"), `#!/bin/bash
echo "$*" >> "${dir}/calls"
case "$*" in
  "api --paginate "*/milestones?*) [ -z "$FAIL_MILESTONES" ] || exit 1; exec jq -r "$5" "${dir}/milestones.json";;
  "api --paginate "*/issues?*) [ -z "$FAIL_ISSUES" ] || exit 1; exec jq -r "$5" "${dir}/issues.json";;
  "api repos/example/private -q .private") echo "$PRIVATE";;
  "release download "*) mkdir -p "$7"; cp "${dir}/private/"* "$7";;
  "release create "*) ;;
  *) echo "unexpected: $*" >&2; exit 9;;
esac
`, { mode: 0o755 });
  const { jobs } = parseWorkflowYaml(fs.readFileSync(MACOS_RELEASE_PATH, "utf8")).doc;
  return { dir, run: (id, env) => {
    const step = jobs[PINNED_STEPS[id][0]].steps.find((s) => s.id === id);
    for (const f of ["calls", "out", "summary"]) fs.writeFileSync(path.join(dir, f), "");
    for (const key of Object.keys(step.env)) assert.ok(key in env, id + " binds " + key);
    const r = spawnSync("bash", ["-e", "-c", step.run], { cwd: dir, encoding: "utf8", env: { PATH: bin + ":" + process.env.PATH, RUNNER_TEMP: dir, GITHUB_REPOSITORY: "modelplan/modelplan",
      GITHUB_RUN_ID: "7", GITHUB_RUN_ATTEMPT: "1", GITHUB_WORKSPACE: dir, GITHUB_OUTPUT: path.join(dir, "out"), GITHUB_STEP_SUMMARY: path.join(dir, "summary"), ...env } });
    const read = (f) => fs.readFileSync(path.join(dir, f), "utf8");
    return { ok: r.status === 0, text: r.stdout + r.stderr, calls: read("calls").split("\n").filter(Boolean), output: read("out") };
  } };
}
const digestOf = (data) => createHash("sha256").update(data).digest("hex");
const PRIVATE_ENV = { GH_TOKEN: "synthetic", OWNER_TEST_RELEASE_REPO: "example/private", PRIVATE: "true" };

test("#4337: the commit of a private candidate is refused for publication while an issue of its milestone is open", { skip: !HAVE_YAML }, (t) => {
  const { dir, run } = releaseStep(t);
  const at = (milestones, open, over = {}) => {
    fs.writeFileSync(path.join(dir, "milestones.json"), JSON.stringify(milestones));
    fs.writeFileSync(path.join(dir, "issues.json"), JSON.stringify(open));
    return run("milestone", { GH_TOKEN: "synthetic", SOURCE_COMMIT: "a".repeat(40), VERSION: "1.0.0-beta.7", RELEASE_STOP: "", ...over });
  };
  const m = (over) => ({ number: 3, title: "beta.7", open_issues: 0, closed_issues: 4, ...over });
  const pull = { number: 13, pull_request: {} };
  const done = at([m({ title: "beta.6", open_issues: 9 }), m()], []);
  assert.ok(done.ok, done.text);
  assert.match(done.calls[1], /issues\?state=open&milestone=3&/);
  const prepare = at([m({ open_issues: 1 })], [{ number: 7 }], { RELEASE_STOP: "on" });
  assert.ok(prepare.ok);
  assert.deepEqual(prepare.calls, []);
  assert.ok(!at([m()], [], { RELEASE_STOP: "typo" }).ok);
  assert.ok(at([m({ open_issues: 1 })], [pull]).ok, "an open pull request is no open issue");
  assert.ok(at([m({ title: "1.0.0" })], [], { VERSION: "1.0.0" }).ok);
  for (const [why, milestones, open, says, over] of [
    ["open issues", [m({ open_issues: 3 })], [{ number: 12 }, pull, { number: 14 }], "has open issues: #12, #14"],
    ["one open issue the counter missed", [m()], [{ number: 12 }], "has open issues: #12"],
    ["no milestone", [m({ title: "beta.6" })], [], "does not exist"],
    ["an empty milestone", [m({ closed_issues: 0 })], [], "is empty"],
    ["a milestone without counts", [{ number: 3, title: "beta.7" }], [], "cannot be read"],
    ["a list that is too short", [m({ open_issues: 2 })], [pull], "was not read completely: 1 of 2 open items"],
    ["unreadable milestones", [m()], [], "cannot be read", { FAIL_MILESTONES: "1" }],
    ["an unreadable list", [m()], [], "cannot be read", { FAIL_ISSUES: "1" }],
  ]) {
    const r = at(milestones, open, over);
    assert.ok(!r.ok, why);
    assert.ok(r.text.includes(`::error::${"a".repeat(40)} may not be published yet: milestone beta.7 ${says};`), why + ": " + r.text);
  }
});

test("#4337: the signed candidate goes to the private repository only, with the digests of the notarized files", { skip: !HAVE_YAML }, (t) => {
  const { dir, run } = releaseStep(t);
  fs.mkdirSync(path.join(dir, "signed-artifact"));
  for (const [name, data] of [["ModelPlan-arm64.zip", "signed"], ["build-receipt.json", "{}"], ["SHA256SUMS", "x"]]) fs.writeFileSync(path.join(dir, "signed-artifact", name), data);
  const env = { ...PRIVATE_ENV, SOURCE_COMMIT: "a".repeat(40), VERSION: "1.0.0-beta.7", CHANNEL: "beta", BUILD: "10" };
  const sent = run("deliver-candidate", env);
  assert.ok(sent.ok, sent.text);
  assert.equal(sent.output, `tag=release-candidate-7-1\narchive_sha256=${digestOf("signed")}\nreceipt_sha256=${digestOf("{}")}\n`);
  assert.match(sent.calls.at(-1), /^release create release-candidate-7-1 ModelPlan-arm64\.zip build-receipt\.json SHA256SUMS -R example\/private --draft /);
  for (const over of [{ PRIVATE: "false" }, { PRIVATE: "" }, { OWNER_TEST_RELEASE_REPO: "modelplan/modelplan" }, { OWNER_TEST_RELEASE_REPO: "" }, { GH_TOKEN: "" }]) {
    const r = run("deliver-candidate", { ...env, ...over });
    assert.ok(!r.ok && !r.calls.some((c) => c.startsWith("release ")) && r.output === "", JSON.stringify(over));
  }
});

test("#4337: publishing takes exactly the proven file; one changed byte is refused", { skip: !HAVE_YAML }, (t) => {
  const { dir, run } = releaseStep(t);
  const proven = { "ModelPlan-arm64.zip": "signed archive", "build-receipt.json": "{}" };
  const env = { ...PRIVATE_ENV, CANDIDATE_TAG: "release-candidate-7-1", PROVEN_ARCHIVE_SHA256: digestOf(proven["ModelPlan-arm64.zip"]), PROVEN_RECEIPT_SHA256: digestOf("{}") };
  const take = (files, over = {}) => {
    for (const d of ["private", "signed-artifact"]) fs.rmSync(path.join(dir, d), { recursive: true, force: true });
    fs.mkdirSync(path.join(dir, "private"));
    for (const [name, data] of Object.entries({ ...proven, ...files })) if (data !== null) fs.writeFileSync(path.join(dir, "private", name), data);
    return run("proven", { ...env, ...over });
  };
  const same = take({});
  assert.ok(same.ok, same.text);
  assert.match(same.calls[0], /^release download release-candidate-7-1 -R example\/private /);
  for (const [name, data] of [["ModelPlan-arm64.zip", "signed archivf"], ["build-receipt.json", "[]"]]) {
    const r = take({ [name]: data });
    assert.ok(!r.ok);
    assert.ok(r.text.includes(`::error::${name} of release-candidate-7-1 is not the proven file: its SHA-256 is ${digestOf(data)}`), r.text);
  }
  assert.ok(!take({ "ModelPlan-arm64.zip": null }).ok, "a missing archive");
  assert.ok(!take({}, { PROVEN_ARCHIVE_SHA256: "" }).ok, "no digest handed on");
  // The last step compares once more what it puts into the draft of this repository.
  fs.mkdirSync(path.join(dir, "update-artifact"), { recursive: true });
  const archive = "ModelPlan-1.0.0-beta.7-10-arm64.zip";
  const draft = (data) => {
    fs.writeFileSync(path.join(dir, "update-artifact", archive), data);
    return run("draft", { GH_TOKEN: "synthetic", PROVEN_ARCHIVE_SHA256: env.PROVEN_ARCHIVE_SHA256, VERSION: "1.0.0-beta.7", CHANNEL: "beta", ARCHIVE: archive, BUILD: "10", SOURCE_COMMIT: "a".repeat(40) });
  };
  const made = draft("signed archive");
  assert.ok(made.ok, made.text);
  assert.match(made.calls[0], /^release create macos-v1\.0\.0-beta\.7-b10 .* -R modelplan\/modelplan --draft /);
  const changed = draft("signed archivf");
  assert.ok(!changed.ok);
  assert.deepEqual(changed.calls, []);
});

test("#1594 / D665: desktop.yml never uploads its packaged app during an owner test run", () => {
  const real = fs.readFileSync(DESKTOP_PATH, "utf8");
  assert.deepEqual(desktopOwnerTestProblems(real), []);
  assert.deepEqual(workflowProblems(real, DESKTOP_PATH).filter((p) => /#1594/.test(p)), []);
  if (!HAVE_YAML) return;
  const guard = "        if: ${{ always() && !inputs.owner_test }}\n        with:\n          name: native-app-unverified-";
  assert.ok(real.includes(guard));
  for (const b of [
    real.replace(guard, guard.replace("${{ always() && !inputs.owner_test }}", "always()")),
    real.replace(guard, guard.replace("!inputs.owner_test", "!inputs.owner_test || inputs.gui")),
    real.replace(guard, guard.replace("native-app-unverified-", "native-app-${{ inputs.owner_test && 'test' || 'unverified' }}-").replace("${{ always() && !inputs.owner_test }}", "always()")),
  ]) { assert.notEqual(b, real); assert.ok(desktopOwnerTestProblems(b).some((p) => /#1594/.test(p)), b.length); }
});

test("#2346: workflow fetches into origin/main use a forced refspec", () => {
  const dir = new URL("../../.github/workflows/", import.meta.url);
  const unforcedFetch = /\bgit\s+fetch\b[^\n]*\s["']?(?:refs\/heads\/)?main:refs\/remotes\/origin\/main\b/;
  const offenders = fs.readdirSync(dir).filter((file) => /\.ya?ml$/.test(file))
    .filter((file) => unforcedFetch.test(fs.readFileSync(new URL(file, dir), "utf8")));
  assert.deepEqual(offenders, [], "force the origin/main refspec so shallow fetches survive main advancing");
});

test("D715: pinned trusted-mac uploads dock-visual for owner-gui and fetches origin/main before the partition; every caller pins one SHA", { skip: HAVE_YAML ? false : "needs PyYAML" }, () => {
  const root = new URL("../../", import.meta.url);
  const text = fs.readFileSync(new URL(TRUSTED_MAC_PATH, root), "utf8");
  assert.deepEqual(trustedMacCaptureProblems(text), []);
  // the old exclusion and a missing fetch both fail
  assert.ok(trustedMacCaptureProblems(text.replace("if: ${{ always() }}\n      id: evidence", "if: ${{ always() && inputs.task != 'native-owner-gui' }}\n      id: evidence")).length > 0);
  assert.ok(trustedMacCaptureProblems(text.replaceAll("fetch --no-tags --depth=1 origin main", "fetch --no-tags --depth=1 origin other")).length > 0);
  const files = {};
  for (const f of fs.readdirSync(new URL(".github/workflows/", root))) if (/\.ya?ml$/.test(f)) files[".github/workflows/" + f] = fs.readFileSync(new URL(".github/workflows/" + f, root), "utf8");
  assert.deepEqual(trustedMacPinProblems(files), []);
  const caller = ".github/workflows/train.yml";
  const bad = { ...files, [caller]: files[caller].replace(/trusted-mac\.yml@[0-9a-f]{40}/, "trusted-mac.yml@" + "0".repeat(40)) };
  assert.ok(trustedMacPinProblems(bad).length > 0);
  assert.ok(trustedMacPinProblems({ ...files, [caller]: files[caller].replace(/trusted-mac\.yml@[0-9a-f]{40}/, "trusted-mac.yml@main") }).length > 0);
});

test("D857: only the pinned, protected-main fallback job can select the non-GUI runner", () => {
  const text = fs.readFileSync(new URL("../../" + TRUSTED_MAC_PATH, import.meta.url), "utf8");
  assert.deepEqual(trainFallbackProblems(text), []);
  assert.deepEqual(workflowProblems(text, TRUSTED_MAC_PATH), []);
  for (const gate of [" && github.ref_protected", " && inputs.fallback_attempt == github.run_attempt",
    " && (github.event_name == 'push' || github.event_name == 'workflow_dispatch')"]) {
    const widened = text.replace(TRAIN_FALLBACK_IF, TRAIN_FALLBACK_IF.replace(gate, ""));
    assert.notEqual(widened, text);
    assert.ok(trainFallbackProblems(widened).length);
  }
  assert.ok(trainFallbackProblems(text + "\n  other:\n    " + TRAIN_FALLBACK_ROUTE + "\n").length);
  assert.ok(workflowProblems("jobs:\n  other:\n    " + TRAIN_FALLBACK_ROUTE + "\n", ".github/workflows/other.yml").length);
  assert.doesNotMatch(TRAIN_FALLBACK_IF, /pull_request|merge_group|schedule/);
  assert.deepEqual([...TRAIN_FALLBACK_IF.matchAll(/inputs.fallback_leg == '([^']+)'/g)].map((m) => m[1]).sort(),
    Object.values(FALLBACK_LEGS).filter((leg) => leg !== "u11-native").sort());
});

test("main train checks fallback evidence for any non-successful hosted dependency", { skip: !HAVE_YAML }, () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/train.yml", import.meta.url), "utf8");
  const selector = parseWorkflowYaml(text).doc.jobs["select-fallback"];
  assert.ok(selector.needs.includes("plan"));
  assert.ok(selector.needs.includes("release-inputs"));
  const hostedResults = selector.needs.filter((job) => !["plan", "release-inputs", "fallback-inventory"].includes(job))
    .map((job) => `needs.${job}.result != 'success'`).join(" || ");
  assert.equal(selector.if.replace(/\s+/g, " "),
    "${{ always() && github.ref_protected && needs.plan.result == 'success' && needs.release-inputs.result == 'success' && (" + hostedResults + ") }}");
});

test("D857: the pinned fallback preserves each hosted workload and admits its source before checkout", { skip: !HAVE_YAML }, () => {
  const read = (path) => parseWorkflowYaml(fs.readFileSync(new URL("../../.github/workflows/" + path, import.meta.url), "utf8")).doc;
  const trusted = read("trusted-mac.yml");
  const steps = trusted.jobs["train-fallback"].steps;
  const admit = steps[1];
  assert.equal(admit.id, "admit");
  assert.deepEqual(steps[2].with, { ref: "${{ github.sha }}", "persist-credentials": false });
  const exact = { GITHUB_REPOSITORY: "modelplan/modelplan", GITHUB_WORKFLOW_REF: "modelplan/modelplan/.github/workflows/train.yml@refs/heads/main",
    GITHUB_REF: "refs/heads/main", GITHUB_REF_PROTECTED: "true", GITHUB_EVENT_NAME: "push", RUNNER_ENVIRONMENT: "self-hosted" };
  const run = (over) => spawnSync("bash", ["-c", admit.run], { env: { ...exact, ...over } }).status;
  assert.equal(run({}), 0);
  assert.equal(run({ GITHUB_EVENT_NAME: "workflow_dispatch" }), 0);
  for (const over of [{ GITHUB_REF: "refs/heads/Main" }, { GITHUB_REF_PROTECTED: "false" },
    { GITHUB_WORKFLOW_REF: "modelplan/modelplan/.github/workflows/Desktop.yml@refs/heads/main" },
    { GITHUB_EVENT_NAME: "pull_request" }, { GITHUB_EVENT_NAME: "merge_group" },
    { GITHUB_REPOSITORY: "fork/modelplan" }, { RUNNER_ENVIRONMENT: "github-hosted" }]) assert.equal(run(over), 1);

  const plan = read("train.yml").jobs;
  const caller = plan.fallback;
  assert.equal(caller.with.fallback_attempt, "${{ needs.select-fallback.outputs.attempt }}");
  assert.equal(caller.with.fallback_leg, "${{ matrix.leg }}");
  assert.deepEqual(caller.needs, "select-fallback");
  for (const [key, task] of Object.entries(FALLBACK_LEGS)) {
    const [workflow, job] = key.split(":");
    assert.ok(plan["select-fallback"].needs.includes(SHARED_MAC_LEGS[key]?.job ?? "hosted-" + workflow));
    const hosted = read(workflow + ".yml").jobs[job];
    if (task === "u11-native") {
      assert.equal(hosted.with.os, "macos-15");
      assert.match(caller.with.task, /matrix\.leg == 'u11-native' && 'u11-native'/);
      continue;
    }
    const originals = hosted.steps.filter((step) => !step.uses?.startsWith("actions/checkout@"));
    const copies = steps.filter((step) => step.if?.includes("inputs.fallback_leg == '" + task + "'"));
    const workload = ({ if: condition, "timeout-minutes": limit, ...step }) => {
      if (step.uses?.startsWith("actions/setup-go@")) {
        const { "cache-dependency-path": dependencyPath, cache, ...withArgs } = step.with;
        return { ...step, with: withArgs };
      }
      return step;
    };
    assert.deepEqual(copies.map(workload), originals.map(workload), key);
  }
});

test("#2459: only the trusted native-headless route admits a current-attempt owner selection", () => {
  const text = fs.readFileSync(TRUSTED_MAC_PATH, "utf8");
  const headless = jobBlock(text, "native-headless");
  assert.ok(headless.includes(NATIVE_HEADLESS_ROUTE));
  assert.doesNotMatch(headless, /secrets\.|environment:|owner Macs only/);
  assert.deepEqual(workflowProblems(text, TRUSTED_MAC_PATH), []);
  assert.ok(workflowProblems(headless, ".github/workflows/desktop.yml").length);

  const checks = headless.split("inputs.fallback_attempt == github.run_attempt");
  assert.equal(checks.length, 4, "train, PR, and main dispatch each require the current attempt");
  for (let index = 1; index < checks.length; index++) {
    const altered = checks.slice(0, index).join("inputs.fallback_attempt == github.run_attempt") +
      "true" + checks.slice(index).join("inputs.fallback_attempt == github.run_attempt");
    assert.ok(workflowProblems(text.replace(headless, altered), TRUSTED_MAC_PATH).length);
  }
});
