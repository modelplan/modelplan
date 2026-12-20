// SPDX-License-Identifier: MIT
// WP4 arming (D711): the reviewer App key may be named in exactly two places, pr-review-sol.yml and codex-loop.yml's
// worker-on job, and that job never runs unless vars.CODEX_LOOP_MODE == 'on'. The variable itself is not touched here.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { CODEX_LOOP_ON_JOB, CODEX_LOOP_PATH, PR_REVIEW_SOL_PATH, codexLoopProblems, reviewerCredentialProblems, workflowProblems } from "../workflow-policy.mjs";
import { armedClients } from "../pr-review/codex-loop-run.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const wf = readFileSync(join(root, CODEX_LOOP_PATH), "utf8");
const sol = readFileSync(join(root, PR_REVIEW_SOL_PATH), "utf8");
const all = (text, path = CODEX_LOOP_PATH) => [...codexLoopProblems(text), ...reviewerCredentialProblems(text, path), ...workflowProblems(text, path)];

test("the shipped codex-loop.yml and pr-review-sol.yml pass; the on job is named worker-on", () => {
  assert.equal(CODEX_LOOP_ON_JOB, "worker-on");
  assert.deepEqual(all(wf), []);
  assert.deepEqual(reviewerCredentialProblems(sol, PR_REVIEW_SOL_PATH), []);
  assert.match(wf, /^ {2}worker-on:$/m);
});

test("the App key is allowed in exactly pr-review-sol.yml and the codex-loop worker-on job", () => {
  // Same text under any other workflow path: refused.
  for (const p of [".github/workflows/other.yml", ".github/workflows/codex-loop-copy.yml", ".github/workflows/pr-review.yml"]) {
    assert.ok(reviewerCredentialProblems(wf, p).length > 0, p);
  }
  // The Sol workflow's own text is allowed only at its own path.
  assert.ok(reviewerCredentialProblems(sol, CODEX_LOOP_PATH).length > 0, "sol text at the loop path");
  assert.ok(reviewerCredentialProblems(sol, ".github/workflows/other.yml").length > 0);
});

const job = (name) => {
  const lines = wf.split("\n");
  const i = lines.indexOf("  " + name + ":");
  const j = lines.findIndex((l, k) => k > i && /^ {2}\S/.test(l));
  return { i, j: j < 0 ? lines.length : j, lines };
};
const inJob = (name, fn) => { const { i, j, lines } = job(name); return [...lines.slice(0, i + 1), ...fn(lines.slice(i + 1, j)), ...lines.slice(j)].join("\n"); };
const MINT = ["      - name: Mint the reviewer App token (App key only here)", "        id: reviewer-app", "        uses: actions/create-github-app-token@f418cff399f7aef4c2f0ad47e25ca7a6abbdd6fc # v3.4.0", "        with:", "          app-id: ${{ vars.REVIEWER_APP_ID }}", "          private-key: ${{ secrets.REVIEWER_APP_PRIVATE_KEY }}", "          owner: modelplan", "          repositories: modelplan", "          permission-pull-requests: write"];
const onJobText = () => { const { i, j, lines } = job("worker-on"); return lines.slice(i + 1, j).join("\n"); };

test("the worker-on job never runs unless CODEX_LOOP_MODE is 'on', in main, in this repository", () => {
  const cond = (s) => wf.replace("vars.CODEX_LOOP_MODE == 'on' &&", s);
  assert.notEqual(cond("x"), wf);
  assert.ok(codexLoopProblems(cond("vars.CODEX_LOOP_MODE == 'shadow' &&")).length > 0, "shadow");
  assert.ok(codexLoopProblems(cond("vars.CODEX_LOOP_MODE != 'off' &&")).length > 0, "not off");
  assert.ok(codexLoopProblems(cond("")).length > 0, "no mode term");
  assert.ok(codexLoopProblems(cond("(vars.CODEX_LOOP_MODE == 'on' || true) &&")).length > 0, "or");
  assert.ok(all(wf.replace(/(worker-on:[\s\S]*?) github\.ref == 'refs\/heads\/main' &&/, "$1")).length > 0, "no main gate");
  assert.ok(all(wf.replace(/(worker-on:[\s\S]*?)    environment: pr-review\n/, "$1")).length > 0, "no environment");
  // The shadow worker and the plan job stay credential-free, and the worker never runs in 'on'.
  assert.ok(codexLoopProblems(wf.replace(/(  worker:\n    needs: plan\n    if: )[^\n]*\n/, "$1needs.plan.outputs.prs != ''\n")).length > 0, "shadow worker without its mode term");
});

test("the App key and the comment token are reachable only through the worker-on job's two steps", () => {
  const bad = {
    "App key in the shadow worker": wf.replace("      - name: Report what the review loop would do", MINT.join("\n") + "\n      - name: Report what the review loop would do"),
    "App key in the plan job": inJob("plan", (l) => [...l, ...MINT]),
    "second mint in worker-on": inJob("worker-on", (l) => [...l, ...MINT.map((x) => x.replace("id: reviewer-app", "id: other"))]),
    "App key env in the loop step": wf.replace("          REVIEWER_APP_TOKEN: ${{ steps.reviewer-app.outputs.token }}", "          REVIEWER_APP_TOKEN: ${{ steps.reviewer-app.outputs.token }}\n          K: ${{ secrets.REVIEWER_APP_PRIVATE_KEY }}"),
    "unpinned action": wf.replace(/create-github-app-token@[0-9a-f]{40} # v3\.4\.0/, "create-github-app-token@v3"),
    "wider permission": wf.replace("          permission-pull-requests: write", "          permission-pull-requests: write\n          permission-contents: write"),
    "other repository": wf.replace("          repositories: modelplan", "          repositories: modelplan,other"),
    "token kept alive": wf.replace("          permission-pull-requests: write", "          permission-pull-requests: write\n          skip-token-revoke: true"),
    "token read by another step": wf.replace("      - name: Report what the review loop would do for this PR (shadow)", "      - name: peek\n        env:\n          T: ${{ steps.reviewer-app.outputs.token }}\n        run: echo hi\n      - name: Report what the review loop would do for this PR (shadow)"),
    "token as a job output": wf.replace("    runs-on: ubuntu-24.04\n    timeout-minutes: 5\n    permissions:\n      contents: read\n      pull-requests: read\n      issues: read\n      actions: read\n    steps:\n      - uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683 # v4.2.2\n        with:\n          ref: main\n          sparse-checkout: scripts\n          persist-credentials: false\n      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4.4.0\n        with:\n          node-version: '24'\n      - name: Report", "    outputs:\n      t: ${{ steps.reviewer-app.outputs.token }}\n    runs-on: ubuntu-24.04\n    timeout-minutes: 5\n    permissions:\n      contents: read\n      pull-requests: read\n      issues: read\n      actions: read\n    steps:\n      - uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683 # v4.2.2\n        with:\n          ref: main\n          sparse-checkout: scripts\n          persist-credentials: false\n      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4.4.0\n        with:\n          node-version: '24'\n      - name: Report"),
    "comment token in the shadow worker": wf.replace("          GH_TOKEN: ${{ github.token }}\n          GITHUB_REPOSITORY: ${{ github.repository }}\n          PR_INPUT: ${{ matrix.pr }}", "          GH_TOKEN: ${{ secrets.PR_REVIEW_COMMENT_TOKEN }}\n          GITHUB_REPOSITORY: ${{ github.repository }}\n          PR_INPUT: ${{ matrix.pr }}"),
    "another secret in worker-on": wf.replace("          REVIEWER_APP_TOKEN:", "          O: ${{ secrets.OPENAI_API_KEY }}\n          REVIEWER_APP_TOKEN:"),
    "worker-on runs another script": wf.replace(/(worker-on:[\s\S]*?run: node scripts\/pr-review\/codex-loop-run\.mjs)/, "$1 && node other.mjs"),
    "all secrets dumped": wf.replace("          REVIEWER_APP_TOKEN:", "          S: ${{ toJSON(secrets) }}\n          REVIEWER_APP_TOKEN:"),
    "indexed token read": wf.replace("steps.reviewer-app.outputs.token", "steps['reviewer-app'].outputs.token"),
    "artifact upload": wf + "      - uses: actions/upload-artifact@v4\n",
    "write permission": wf.replace("      actions: read\n    steps:\n      - uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683 # v4.2.2\n        with:\n          ref: main\n          sparse-checkout: scripts\n          persist-credentials: false\n      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4.4.0\n        with:\n          node-version: '24'\n      - name: Mint", "      actions: read\n      contents: write\n    steps:\n      - uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683 # v4.2.2\n        with:\n          ref: main\n          sparse-checkout: scripts\n          persist-credentials: false\n      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4.4.0\n        with:\n          node-version: '24'\n      - name: Mint"),
    "PR checkout": wf.replace(/(worker-on:[\s\S]*?ref: )main/, "$1${{ github.event.pull_request.head.sha }}"),
    "pull_request trigger": wf.replace("on:\n  workflow_run:", "on:\n  pull_request:\n  workflow_run:"),
  };
  for (const [what, text] of Object.entries(bad)) {
    assert.notEqual(text, wf, what + ": the variant must change the text");
    assert.ok(all(text).length > 0, what);
  }
  assert.match(onJobText(), /REVIEWER_APP_PRIVATE_KEY/);
});

test("armedClients: comment token writes the records, App token only the reviewer App client; fails closed without either", () => {
  const made = [];
  const client = (o) => { made.push(o.token); return { token: o.token }; };
  const ok = armedClients({ GH_TOKEN: "comment-t", REVIEWER_APP_TOKEN: "app-t", GITHUB_REPOSITORY: "modelplan/modelplan" }, client);
  assert.deepEqual(made, ["comment-t", "app-t"]);
  assert.equal(ok.gh.token, "comment-t");
  assert.equal(typeof ok.reviewerApp.resolve, "function");
  assert.equal(typeof ok.reviewerApp.approve, "function");
  assert.throws(() => armedClients({ GH_TOKEN: "c", GITHUB_REPOSITORY: "a/b" }, client), /REVIEWER_APP_TOKEN/);
  assert.throws(() => armedClients({ REVIEWER_APP_TOKEN: "a", GITHUB_REPOSITORY: "a/b" }, client), /GH_TOKEN/);
  assert.throws(() => armedClients({ GH_TOKEN: "same", REVIEWER_APP_TOKEN: "same", GITHUB_REPOSITORY: "a/b" }, client), /distinct/);
});

test("the CLI in 'on' mode stops before any request when a token is missing", () => {
  const run = (env) => spawnSync(process.execPath, [join(root, "scripts/pr-review/codex-loop-run.mjs"), ], { env: { PATH: process.env.PATH, CODEX_LOOP_MODE: "on", GITHUB_REPOSITORY: "modelplan/modelplan", PR_INPUT: "1", GITHUB_API_URL: "http://127.0.0.1:9", ...env }, encoding: "utf8" });
  const a = run({ GH_TOKEN: "c" });
  assert.equal(a.status, 1);
  assert.match(a.stdout + a.stderr, /REVIEWER_APP_TOKEN/);
  const b = run({});
  assert.equal(b.status, 1);
});
