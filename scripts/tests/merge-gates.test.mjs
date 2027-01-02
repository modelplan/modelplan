// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import * as R from "../merge-gates/rules.mjs";
import * as G from "../merge-gates/git.mjs";
import { generatedFiles } from "../merge-gates/generated.mjs";
import { recordConflicts } from "../record-wire-conflicts.mjs";
import * as C from "../merge-gates/codex.mjs";
import { client } from "../merge-gates/github.mjs";
import { comparePictures, designPictureReport, pictureReview, rowRevision, summarizePictures } from "../merge-gates/design-pictures.mjs";
import { readQueueJobs, TRAIN_REQUIRED, SCOPE_DECISION, SHARED_SCOPE_OUTPUTS, SHARED_SCOPE_JOB, SHARED_SCOPE_SHA, SHARED_SCOPE_DECISION, WEBKIT_SHARDS } from "../merge-gates/queue-mac.mjs";
import { META_TITLE, SCENE_TITLE, SCENES, VISUAL_JOB, VISUAL_WORKFLOW } from "../merge-gates/visual.mjs";
import { HOSTED_ATTEMPTS, NOT_ACQUIRED } from "../merge-gates/hosted-retry.mjs";
import { parseWakeNote, PR_HANDOFF_NOTICE, QUEUE_WAKE_NOTICE, RATE_WAKE_NOTICE, wakeNote } from "../merge-gates/budget.mjs";
import { parseWorkflowYaml, workflowProblems } from "../workflow-policy.mjs";

// #3368: a test that reads product files. These run also when a pull request leaves the rest of this file out.
const product = { test: (title, ...rest) => test(`reads product files: ${title}`, ...rest) };

const root = new URL("../..", import.meta.url).pathname;
const conf = R.parseDesignConf(readFileSync(join(root, "scripts/merge-gates/design-paths.conf"), "utf8"));
const H = "a".repeat(40), OLD = "b".repeat(40), OLDER = "c".repeat(40);
const ME = { login: "guanbear", id: 11829005 };
let clock = 0;
const at = () => new Date(Date.UTC(2026, 10, 4, 0, 0, clock++)).toISOString();
const comment = (body, user = ME) => ({ user, body, created_at: at() });
const review = (body, user = ME) => ({ user, body, submitted_at: at() });
const file = (filename, extra = {}) => ({ filename, ...extra });
// A run of PR #7 made in this repository; `qrun` is one of the merge queue's runs on a group commit.
const run = (path, conclusion = "success", id = 1, status = "completed", over = {}) => ({ id, workflow_id: path, path, name: path.split("/").pop(), status, conclusion,
  head_sha: H, head_repository: { full_name: "modelplan/modelplan" }, head_branch: "feature/x", event: "pull_request", pull_requests: [{ number: 7 }], ...over });
const qrun = (path, conclusion = "success", id = 1, status = "completed", over = {}) =>
  run(path, conclusion, id, status, { head_branch: `gh-readonly-queue/main/pr-7-${OLD}`, event: "merge_group", pull_requests: [], ...over });
const greenCi = [run(".github/workflows/ci.yml")];
const greenQueue = R.QUEUE_WORKFLOWS.map((path) => qrun(path));
// Opened before the size rule (R.SIZE_SINCE), which the size tests below set aside: other tests list any number of files.
const pr = (over = {}) => ({
  number: 7, state: "open", draft: false, user: ME, created_at: "2026-11-01T00:00:00Z",
  head: { sha: H, ref: "feature/x", repo: { full_name: "modelplan/modelplan" } },
  base: { ref: "main", repo: { full_name: "modelplan/modelplan" } },
  ...over,
});
// D374: a native head also needs the mac-compile success status; the default statuses carry it so unrelated tests stay green.
const compileOk = { context: "mac-compile", state: "success" };
// D507: a PR touching a reader area needs a port declaration; tests about something else get a passing one unless they declare
// their own Reference: line or pass rawPort.
const PORTED_BODY = "Reference: CodexBar@0827f30 Sources/a.swift\nPorted from:\n- CodexBar@0827f30 Sources/a.swift:f -> cli/internal/quota/kimi.go:g\nDeviations: none";
const PORTED_REFS = { "CodexBar@0827f30 Sources/a.swift": "ok" };
const evalPr = ({ comments = [], reviews = [], files = [file("scripts/tool.mjs")], p = pr(),
  runs = greenCi.map((r) => ({ ...r, head_sha: p.head.sha })), statuses = [compileOk], verified = () => false, prove, portRefs = null, rawPort = false, designMode = "shadow", designSource, filesComplete = true, notesMode } = {}) => {
  if (!rawPort && R.portTouch(R.prPaths(files)) && !R.parseReference(p.body).declared) { p = { ...p, body: `${p.body ?? ""}\n${PORTED_BODY}` }; portRefs ??= PORTED_REFS; }
  return R.evaluatePr({ pr: p, items: R.feed(comments, reviews), files, runs, statuses, verifiedEdge: verified, proveMainMerges: prove, conf, portRefs, designMode, designSource, filesComplete, notesMode });
};
const evalPrBase = (o) => evalPr(o);
// D243 (owner 2026-11-13): scenario evidence, Scenarios lines, trains, GLMREV and non-GPT verdict blocks are
// advisory. They never change the PR state; the status description names them after "info:". advisory() reads the
// evidence part back out of a result: PENDING when the description reports missing or unreadable evidence.
const advisory = (r) => /info: .*(evidence pending|Scenarios line|train Scenarios)/.test(r.why) ? R.PENDING : R.SUCCESS;
// The advisory GLMREV result the description reports: SUCCESS for ok/pass, FAILURE for issues/fail,
// PENDING when the marker is absent. The PR itself must pass regardless.
const marker = (r, kind) => {
  assert.equal(r.state, R.SUCCESS, `${kind} never decides the PR (D243)`);
  const m = new RegExp(`info: .*${kind} (ok|pass|issues|fail)`).exec(r.why);
  return !m ? R.PENDING : m[1] === "ok" || m[1] === "pass" ? R.SUCCESS : R.FAILURE;
};
const v = (verdict, sha = H, lane = "macrev") => `Review\n\nVERDICT: ${verdict} @ ${sha}${lane ? ` (${lane})` : ""}`;

test("trusted Mac pin changes wait for coordinator approval", () => {
  const caller = ".github/workflows/desktop.yml";
  const pin = (sha) => `    uses: modelplan/modelplan/.github/workflows/trusted-mac.yml@${sha}`;
  const moved = file(caller, { patch: `@@ -1 +1 @@\n-${pin(OLD)}\n+${pin(H)}` });
  const labelled = pr({ labels: [{ name: "mac-pin-allowed" }] });
  const approval = (sha, user = ME) => comment(`MAC-PIN-ALLOWED: ${sha}`, user);
  const verdict = (files, p = pr(), approvals = []) =>
    evalPr({ files, p, comments: [comment(v("merge", p.head.sha, "macrev2")), ...approvals] });
  const pending = verdict([moved]);
  assert.equal(pending.state, R.PENDING);
  assert.match(pending.why, new RegExp(H));
  assert.match(pending.why, /ask the coordinator.*mac-pin-allowed/i);
  assert.equal(verdict([moved], labelled).state, R.PENDING);
  assert.equal(verdict([moved], pr(), [approval(H)]).state, R.PENDING);
  assert.equal(verdict([moved], labelled, [approval(H, { ...ME, id: 1 })]).state, R.PENDING);
  assert.equal(verdict([moved], labelled, [approval(H)]).state, R.SUCCESS);
  const pushed = { ...labelled, head: { ...labelled.head, sha: OLDER } };
  const repinned = file(caller, { patch: `@@ -1 +1 @@\n-${pin(OLD)}\n+${pin(OLDER)}` });
  const stale = verdict([repinned], pushed, [approval(H)]);
  assert.equal(stale.state, R.PENDING);
  assert.match(stale.why, new RegExp(OLDER));
  assert.equal(verdict([repinned], pushed, [approval(OLDER)]).state, R.SUCCESS);
  assert.equal(verdict([moved], pushed, [approval(H)]).state, R.SUCCESS, "approval follows the workflow SHA");
  assert.equal(verdict([file(".github/workflows/trusted-mac.yml", { patch: "@@ -1 +1 @@\n-name: Old\n+name: New" })]).state, R.SUCCESS);
  const removed = file(caller, { patch: `@@ -1 +0,0 @@\n-${pin(OLD)}` });
  assert.equal(verdict([removed]).state, R.PENDING);
  assert.equal(verdict([removed], labelled).state, R.SUCCESS);
  const second = file(".github/workflows/ci.yml", { patch: `@@ -1 +1 @@\n-${pin(OLD)}\n+${pin(OLDER)}` });
  const both = verdict([moved, second]);
  assert.equal(both.state, R.PENDING);
  assert.match(both.why, new RegExp(H));
  assert.match(both.why, new RegExp(OLDER));
  const partial = verdict([moved, second], labelled, [approval(H)]);
  assert.equal(partial.state, R.PENDING);
  assert.match(partial.why, new RegExp(OLDER));
  assert.doesNotMatch(partial.why, new RegExp(H));
  assert.equal(verdict([moved, second], labelled, [approval(H), approval(OLDER)]).state, R.SUCCESS);
  assert.equal(R.bodyVerdict({}, [file(caller, { patch: `@@ -1 +1 @@\n-${pin(H)}\n+${pin(H)} # unchanged pin` })]).pending, null);
  assert.match(R.bodyVerdict({}, [moved]).pending, new RegExp(H));
});

test("trust needs the login and the numeric id; deleted authors and drafts never count", () => {
  assert.ok(R.isTrusted(ME));
  assert.ok(!R.isTrusted({ login: "guanbear", id: 1 }));
  assert.ok(!R.isTrusted({ login: "someone", id: 11829005 }));
  assert.ok(!R.isTrusted(null));
  const items = R.feed([comment("x", null), comment("y", { login: "x", id: 2 }), comment("z")], [{ user: ME, body: "draft" }]);
  assert.deepEqual(items.map((x) => x.body), ["z"]);
});

test("D395 stateless landing: a REVIEWER assignment never changes what lands; any counting block at the head blocks", () => {
  const t2 = [file("cli/internal/quota/kimi.go")];
  const rv = (lane) => `REVIEWER: ${lane}`;
  const mixed = [comment(v("block", H, "macrev2")), comment(v("block", H, "macrevb")), comment(v("merge", H, "macrevd"))];
  assert.equal(evalPr({ files: t2, comments: mixed }).state, R.FAILURE, "any block stops it");
  assert.equal(evalPr({ files: t2, comments: [comment(rv("macrevd")), ...mixed] }).state, R.FAILURE, "an assignment hides no block");
  assert.equal(evalPr({ files: t2, comments: [comment(rv("macrevd")), comment(v("merge", H, "macrev2"))] }).state, R.SUCCESS, "any Sol lane's merge lands, whoever is assigned");
  assert.equal(evalPr({ files: t2, comments: [comment(rv("nosuchlane")), comment(v("merge", H, "macrevd"))] }).state, R.SUCCESS, "an invalid assignment holds nothing");
  assert.equal(evalPr({ files: t2, comments: [comment(rv("macrevc")), comment(v("merge", H, "macrevc"))] }).state, R.PENDING, "Terra never admits tier 2");
  assert.equal(evalPr({ files: [file("docs/a.md")], comments: [comment(rv("sonnet")), comment(v("block", H, "macrev2"))] }).state, R.FAILURE, "a GPT block stops tier 0");
  assert.equal(evalPr({ files: [file("docs/a.md")], comments: [comment(rv("sonnet"))] }).state, R.SUCCESS, "tier 0 needs no verdict, whatever is assigned");
});


test("tier: path rules, test-only rule, override and gate self-protection", () => {
  assert.equal(R.pathTier(["docs/a.md", ".github/workflows/ci.yml", "x.png"]), 0);
  assert.equal(R.pathTier(["cli/main.go"]), 1);
  assert.equal(R.pathTier(["desktop/native/ModelPlanDock/KeychainStore.swift"]), 2, "tier-2 words are case-insensitive");
  assert.equal(R.pathTier(["cli/internal/consent/consent_test.go", "desktop/tests/a.test.mjs"]), 1, "test-only stays tier 1");
  assert.equal(R.pathTier(["cli/internal/consent/consent_test.go", "cli/internal/consent/consent.go"]), 2);
  assert.equal(R.pathTier([]), 1);
  assert.equal(R.pathTier([".github/workflows/merge-gates.yml"]), 2);
  assert.equal(R.pathTier(["scripts/merge-gates/rules.mjs"]), 2);
  assert.equal(R.pathTier([R.TIER_TABLE]), 2, "the tier table decides which scenarios need evidence");
  assert.equal(R.pathTier(["docs/a.md", R.TIER_TABLE]), 2);
  assert.equal(R.pathTier([".github/workflows/release.yml"]), 2);
  // D491 (owner 2026-11-28): cockpit web, the engine store and the cockpit bridge are ordinary code; seams and credentials stay tier 2.
  for (const p of ["desktop/native/ModelPlanCockpitWeb/Sources/ModelPlanCockpitWeb/CockpitWindowController.swift",
    "desktop/native/ModelPlanEngineStore/Sources/ModelPlanEngineStore/Store.swift", "desktop/cockpit/src/bridge/host.ts"]) assert.equal(R.pathTier([p]), 1, p);
  for (const p of ["desktop/native/ModelPlanEngineClient/Sources/ModelPlanEngineClient/Client.swift", "cli/internal/readers/transport.go",
    "cli/internal/quota/kimi.go", "cli/internal/connections/c.go", "schema/app-cli/a.json", "cli/internal/swiftwire/w.go", "clients/swift/a.swift"]) assert.equal(R.pathTier([p]), 2, p);
  // a renamed file contributes its old path (prPaths): the old path under schema/app-cli keeps tier 2, an ordinary rename is tier 1
  assert.equal(R.pathTier(R.prPaths([{ filename: "docs/moved.json", previous_filename: "schema/app-cli/a.json", status: "renamed" }])), 2);
  assert.equal(R.pathTier(R.prPaths([{ filename: "desktop/cockpit/src/bridge/b.ts", previous_filename: "desktop/cockpit/src/bridge/a.ts", status: "renamed" }])), 1);
  // a long list is not tier 2 by itself (the evaluator pages the full REST list)
  assert.equal(R.pathTier(Array.from({ length: 150 }, (_, k) => `cli/internal/render/f${k}.go`)), 1);
  assert.deepEqual(R.prPaths([file("docs/new.md", { previous_filename: "cli/old.go" })]), ["docs/new.md", "cli/old.go"]);
  const items = R.feed([comment("REVIEW-TIER: 2"), comment("note\nREVIEW-TIER: 0"), comment("REVIEW-TIER: 0", { login: "x", id: 3 })], [review("REVIEW-TIER: 1")]);
  assert.equal(R.tierOverride(items), 2, "override must start the comment; reviews and strangers do not count");
  assert.equal(R.tierOverride(R.feed([comment("REVIEW-TIER: 2"), comment("REVIEW-TIER: 0")])), 0, "latest wins");
});

test("verdicts: exact full head, case-insensitive, latest per lane, trusted only", () => {
  const items = R.feed([
    comment(v("merge", H, "macrev")),
    comment(v("BLOCK", H, "GLM")),
    comment(v("merge", H, "glm")),
    comment(v("block", H.slice(0, 39) + "f", "macrev2")),
    comment(`VERDICT: block @ ${H}0 (macrev2)`),
    comment(v("block", H, "macrev2"), { login: "spam", id: 9 }),
    comment(`prose VERDICT: block @ ${H} (x)`),
  ]);
  assert.deepEqual([...R.verdicts(items, H, [])], [["(macrev)", "merge"], ["(glm)", "merge"]]);
  assert.deepEqual([...R.verdicts(R.feed([comment(v("merge", H.toUpperCase(), ""))]), H, [])], [["(unnamed)", "merge"]]);
});

test("tier gates: tier 1 needs a GPT merge, tier 2 needs a Sol lane, macrev is advice on tier 2, GPT blocks stop every tier", () => {
  assert.equal(evalPr({ comments: [comment(v("merge"))] }).state, R.SUCCESS);
  assert.equal(evalPr().state, R.PENDING);
  const t2 = [file("clients/swift/Wire.swift")];
  const glm = comment(`GLMREV: OK @ ${H}`);
  assert.equal(evalPr({ files: t2, comments: [comment(v("merge", H, "macrev")), glm] }).state, R.PENDING);
  assert.equal(evalPr({ files: t2, comments: [comment(v("block", H, "macrev")), comment(v("merge", H, "macrev2")), glm] }).state, R.FAILURE, "D395 stateless: a Terra block blocks tier 2 too");
  // D243: one review gate. A GLM or (sonnet) block is reviewer input, shown in the description, never a FAILURE.
  const glmBlock = evalPr({ files: t2, comments: [comment(v("merge", H, "macrev2")), comment(v("block", H, "glm")), glm] });
  assert.equal(glmBlock.state, R.SUCCESS);
  assert.match(glmBlock.why, /info: .*\(glm\) block/);
  assert.equal(evalPr({ files: t2, comments: [comment(v("merge", H, "sonnet")), glm] }).state, R.PENDING, "tier 2: sonnet never counts");
  assert.equal(evalPr({ comments: [comment(v("merge", H, "sonnet"))] }).state, R.PENDING, "tier 1: sonnet never counts");
  assert.equal(evalPr({ files: t2, comments: [comment(v("block", H, "sonnet")), comment(v("merge", H, "macrev2")), glm] }).state, R.SUCCESS, "a sonnet block is input");
  assert.equal(evalPr({ files: t2, comments: [comment(v("block", H, "macrevb")), comment(v("merge", H, "macrev2"))] }).state, R.FAILURE, "a Sol block at the head stops it");
  assert.equal(evalPr({ comments: [comment(v("merge", H, "macrevc")), comment(v("block", H, ""))] }).state, R.FAILURE, "an unnamed block stops it");
  assert.equal(evalPr({ comments: [comment(v("merge", H, "macrevc")), comment(v("block", OLD, "macrev2"))] }).state, R.SUCCESS, "a block at another head is not outstanding");
  assert.equal(evalPr({ files: t2, comments: [comment(v("merge", H, "macrevd"))] }).state, R.SUCCESS, "tier 2 macrevd (third Sol lane); no GLMREV needed");
  // Owner D149: a GPT reviewer lane is required; sonnet never counts in the public gate
  assert.equal(evalPr({ files: t2, comments: [comment(v("merge", H, "macrevb")), glm] }).state, R.SUCCESS, "tier 2 macrevb");
  assert.equal(evalPr({ files: t2, comments: [comment(v("merge", H, "macrev2")), glm] }).state, R.SUCCESS, "tier 2 macrev2");
  assert.equal(evalPr({ files: t2, comments: [comment(v("merge", H, "macrevc")), glm] }).state, R.PENDING, "tier 2 macrevc is Terra");
  assert.equal(evalPr({ comments: [comment(v("merge", H, "glm"))] }).state, R.PENDING, "tier 1 GLM-only");
  assert.equal(evalPr({ comments: [comment(v("merge", H, "macrevc"))] }).state, R.SUCCESS, "tier 1 macrevc");
  assert.equal(evalPr({ comments: [comment(v("merge", H, "macrev2"))] }).state, R.SUCCESS, "tier 1 Sol");
});

test("R13/D482: a PR with a Ledger: G3-nn line is IMPORTANT (at least tier 1), so only a Sol lane lands it", () => {
  const body = "Ledger: G3-65\nScenarios: V-01";
  const ledger = pr({ body });
  assert.ok(R.ledgerPr(ledger));
  assert.ok(R.ledgerPr(pr({ body: "Summary\n\n- Ledger: G3-26, G3-27 (fix)\nScenarios: none" })));
  assert.ok(!R.ledgerPr(pr({ body: "Scenarios: none" })));
  assert.ok(!R.ledgerPr(pr({ body: "Ledger: none\nSee G3-65 elsewhere" })), "only the Ledger line counts");
  const glm = comment(`GLMREV: OK @ ${H}`);
  const av = comment(`AUTO-VERIFIED: V-01 @ ${H} gates=ci,gui,review`);
  const e = (comments, p) => evalPr({ p, files: [file("scripts/tool.mjs")], comments: [...comments, glm, av] });
  assert.equal(R.pathTier(["scripts/tool.mjs"]), 1, "the files alone are tier 1");
  assert.equal(e([comment(v("merge", H, "macrevc"))], ledger).state, R.PENDING, "Terra alone is not enough");
  assert.equal(e([comment(v("merge", H, "macrevc"))], ledger).tier, 1, "D482: no tier-2 floor; the class carries R13");
  assert.equal(e([comment(v("merge", H, "macrevc"))], ledger).review, R.IMPORTANT);
  assert.equal(e([comment(v("merge", H, "ghglm"))], ledger).state, R.PENDING, "D482: GLM alone is not enough either");
  assert.equal(R.evaluatePr({ pr: ledger, items: R.feed([comment(v("merge", H, "ghglm")), glm, av]), files: [file("scripts/tool.mjs")], runs: greenCi, statuses: [compileOk], verifiedEdge: () => false, conf, glmTiers: [1, 2] }).state, R.PENDING, "D482: REVIEW_GLM_TIERS does not widen it");
  const docsLedger = R.evaluatePr({ pr: ledger, items: R.feed([glm, av]), files: [file("docs/a.md")], runs: greenCi, statuses: [compileOk], verifiedEdge: () => false, conf });
  assert.equal(docsLedger.tier, 1, "a docs-only ledger PR is tier 1 (ledgerMinTier)"); assert.equal(docsLedger.state, R.PENDING);
  assert.equal(e([comment(v("merge", H, "macrev2"))], ledger).state, R.SUCCESS, "Sol lands it");
  assert.equal(e([comment(v("merge", H, "macrevb"))], ledger).state, R.SUCCESS);
  assert.equal(e([comment("REVIEW-TIER: 0"), comment(v("merge", H, "macrevc"))], ledger).state, R.PENDING, "an override cannot lower it below tier 1 or make it normal");
  assert.equal(e([comment(v("merge", H, "macrevc"))], pr({ body: "Scenarios: none" })).state, R.SUCCESS, "a non-ledger PR stays tier 1");
});

test("workflow reviewer (gh-terra pilot): a Terra lane; its shadow name and other hyphenated names count for nothing", () => {
  assert.ok(R.TERRA_LANES.includes("(gh-terra)"));
  assert.ok(!R.SOL_LANES.includes("(gh-terra)"));
  assert.deepEqual([...R.verdicts(R.feed([comment(v("merge", H, "gh-terra"))]), H, [])], [["(gh-terra)", "merge"]]);
  assert.deepEqual([...R.verdicts(R.feed([comment(v("block", H, "GH-Terra-Shadow"))]), H, [])], [["(gh-terra-shadow)", "block"]]);
  for (const odd of ["gh-", "-gh", "gh--terra", "gh_terra", "gh terra"])
    assert.deepEqual([...R.verdicts(R.feed([comment(v("merge", H, odd))]), H, [])], [["(unnamed)", "merge"]], odd);
  const t2 = [file("clients/swift/Wire.swift")];
  assert.equal(evalPr({ comments: [comment(v("merge", H, "gh-terra"))] }).state, R.SUCCESS, "tier 1 gh-terra");
  assert.equal(evalPr({ comments: [comment(v("block", H, "gh-terra")), comment(v("merge", H, "macrevc"))] }).state, R.FAILURE, "a gh-terra block stops tier 1");
  assert.equal(evalPr({ files: t2, comments: [comment(v("merge", H, "gh-terra"))] }).state, R.PENDING, "tier 2 needs Sol");
  const t2Block = evalPr({ files: t2, comments: [comment(v("block", H, "gh-terra")), comment(v("merge", H, "macrev2"))] });
  assert.equal(t2Block.state, R.FAILURE, "D395 stateless: any GPT block at the head blocks, Terra on tier 2 too");
  assert.equal(evalPr({ comments: [comment(v("merge", H, "gh-terra-shadow"))] }).state, R.PENDING, "shadow never counts");
  const shadow = evalPr({ comments: [comment(v("block", H, "gh-terra-shadow")), comment(v("merge", H, "macrevc"))] });
  assert.equal(shadow.state, R.SUCCESS, "a shadow block is input");
  assert.match(shadow.why, /info: .*\(gh-terra-shadow\) block/);
  assert.equal(evalPr({ comments: [comment(v("merge", H, "gh-terra"), { login: "github-actions[bot]", id: 41898282 })] }).state, R.PENDING, "only the trusted account posts verdicts");
  assert.equal(R.pathTier([".github/workflows/pr-review.yml"]), 2, "the reviewer workflow is gate-self");
  assert.equal(R.pathTier(["scripts/pr-review/brief.mjs"]), 2);
});

test("Sol workflow reviewer (ghsol, D352): a Sol lane for tiers 1 and 2 and a valid sticky REVIEWER; ghsolshadow counts for nothing", () => {
  assert.ok(R.SOL_LANES.includes("(ghsol)"));
  assert.ok(!R.TERRA_LANES.includes("(ghsol)"));
  assert.ok(!R.SOL_LANES.includes("(ghsolshadow)"));
  const t2 = [file("clients/swift/Wire.swift")];
  const rv = (lane) => comment(`REVIEWER: ${lane}`);
  // tier 1 here is an IMPORTANT path (D395: on a NORMAL PR an assignment pins nothing, see the D395-5 test)
  for (const files of [[file("scripts/refresh-tool.mjs")], t2]) {
    const tier = files === t2 ? 2 : 1;
    assert.equal(evalPr({ files, comments: [comment(v("merge", H, "ghsol"))] }).state, R.SUCCESS, `tier ${tier}: ghsol merge passes`);
    assert.equal(evalPr({ files, comments: [comment(v("block", H, "ghsol")), comment(v("merge", H, "macrev2"))] }).state, R.FAILURE, `tier ${tier}: a ghsol block stops it`);
    // D395 stateless: an assignment changes nothing; another lane's block blocks, another Sol lane's merge lands.
    const sticky = evalPr({ files, comments: [rv("ghsol"), comment(v("block", H, "macrevb")), comment(v("merge", H, "ghsol"))] });
    assert.equal(sticky.state, R.FAILURE, `tier ${tier}: another lane's block stops it whoever is assigned`);
    assert.match(sticky.why, /reviewer \(ghsol\)/);
    assert.equal(evalPr({ files, comments: [rv("(ghsol)"), comment(v("merge", H, "macrevb"))] }).state, R.SUCCESS, `tier ${tier}: any Sol lane's merge lands`);
    assert.equal(evalPr({ files, comments: [rv("ghsol"), comment(v("block", H, "ghsol")), comment(v("merge", H, "macrevb"))] }).state, R.FAILURE, `tier ${tier}: sticky ghsol block fails`);
    // Shadow: never counts, never assigns; its block is reported only.
    assert.equal(evalPr({ files, comments: [comment(v("merge", H, "ghsolshadow"))] }).state, R.PENDING, `tier ${tier}: shadow never counts`);
    const shadow = evalPr({ files, comments: [comment(v("block", H, "ghsolshadow")), comment(v("merge", H, "macrev2"))] });
    assert.equal(shadow.state, R.SUCCESS, `tier ${tier}: a shadow block is advice`);
    assert.match(shadow.why, /info: .*\(ghsolshadow\) block/);
    const badSticky = evalPr({ files, comments: [rv("ghsolshadow"), comment(v("merge", H, "ghsolshadow")), comment(v("merge", H, "macrev2"))] });
    assert.equal(badSticky.state, R.SUCCESS, `tier ${tier}: a shadow assignment holds nothing (D395 stateless); macrev2's merge lands`);
  }
  assert.equal(evalPr({ comments: [comment(v("merge", H, "ghsol"), { login: "github-actions[bot]", id: 41898282 })] }).state, R.PENDING, "only the trusted account posts verdicts");
  // The comment format the workflow posts: the record and quoted answer first, the VERDICT as the last line.
  const posted = `**Sol workflow review** (ghsol)\n\n> FOLLOW-UP F1: x\n> Record: ${H}\n> VERDICT: block\n\nVERDICT: merge @ ${H} (ghsol)`;
  assert.deepEqual([...R.verdicts(R.feed([comment(posted)]), H, [])], [["(ghsol)", "merge"]], "only the unquoted last line is read");
  // Data-sync admission honours a ghsol assignment on tier 1 and tier 2.
  assert.equal(evalSync({ comments: [comment("REVIEWER: ghsol"), comment(v("merge", H, "ghsol"))] }).state, R.SUCCESS);
  assert.equal(evalSync({ comments: [comment("REVIEW-TIER: 2"), comment("REVIEWER: ghsol"), comment(v("merge", H, "ghsol"))] }).state, R.SUCCESS);
  assert.equal(evalSync({ comments: [comment("REVIEWER: ghsol"), comment(v("merge", H, "macrev2"))] }).state, R.FAILURE, "another lane's merge does not admit");
  assert.equal(R.pathTier([".github/workflows/pr-review-sol.yml"]), 2, "the Sol reviewer workflow is gate-self");
  assert.equal(R.pathTier(["scripts/pr-review/sol.mjs"]), 2);
});

test("evidence: an exact-head trusted deferral to #470 clears a scenario, nothing looser does", () => {
  const ledger = pr({ title: "G3-20 fix", body: "Scenarios: D-01" });
  const later = `EVIDENCE-DEFERRED: D-01 @ ${H} issue=470`;
  assert.equal(R.evidenceState(ledger, R.feed([comment(later)]), H).state, R.SUCCESS);
  assert.equal(R.evidenceState(ledger, R.feed([comment(`EVIDENCE-DEFERRED: D-01 @ ${OLD} issue=470`)]), H).state, R.PENDING);
  assert.equal(R.evidenceState(ledger, R.feed([comment(`EVIDENCE-DEFERRED: D-01 @ ${H} issue=1`)]), H).state, R.PENDING);
  assert.equal(R.evidenceState(ledger, R.feed([comment(later, { login: "spam", id: 9 })]), H).state, R.PENDING);
  assert.equal(R.evidenceState(ledger, R.feed([comment(`EVIDENCE-DEFERRED: D-02 @ ${H} issue=470`)]), H).state, R.PENDING);
});

test("D97 AUTO-VERIFIED: trusted first line at the exact head clears the listed scenarios, ledger and G3 rows included", () => {
  const docs = [file("docs/evidence.md")];
  // R13: a ledger PR is tier 2, so every case below also carries the Sol verdict and the GLM review it now needs.
  const evalPr = (o) => evalPrBase({ ...o, comments: [...(o.comments ?? []), comment(v("merge", H, "macrev2")), comment(`GLMREV: OK @ ${H}`)] });
  const ledger = (body) => pr({ title: "Fix G3-07", body: `Ledger: G3-07\n${body}` });
  const av = (ids, sha = H, gates = "ci,gui,review") => `AUTO-VERIFIED: ${ids} @ ${sha} gates=${gates}`;
  assert.equal(evalPr({ p: ledger("Scenarios: V-01, V-02"), files: docs, comments: [comment(`${av("V-01, V-02")}\n\nchecked`)] }).state, R.SUCCESS);
  assert.equal(evalPr({ p: ledger("Scenarios: G3-07, V-01, V-02"), files: docs, comments: [comment(av("G3-07 V-01 V-02"))] }).state, R.SUCCESS, "G3 row and space-separated IDs");
  assert.equal(evalPr({ p: ledger("Scenarios: G3-107, V-01"), files: docs, comments: [comment(av("G3-107, V-01"))] }).state, R.SUCCESS, "three-digit G3 row");
  assert.equal(evalPr({ p: ledger("Scenarios: G3-107"), files: docs, comments: [comment(`VERIFIED: G3-107 @ ${H} evidence=/x/y`)] }).state, R.SUCCESS, "three-digit VERIFIED line");
  assert.equal(evalPr({ p: ledger("Scenarios: G3-107"), files: docs, comments: [comment(`EVIDENCE-DEFERRED: G3-107 @ ${H} issue=470`)] }).state, R.SUCCESS, "three-digit deferral");
  for (const gates of R.AUTO_VERIFIED_GATES)
    assert.equal(evalPr({ p: ledger("Scenarios: V-01"), files: docs, comments: [comment(av("V-01", H, gates))] }).state, R.SUCCESS, gates);
  // Mixed with a coordinator VERIFIED line and a #470 deferral.
  assert.equal(evalPr({ p: ledger("Scenarios: V-01, V-02, V-03"), files: docs, comments: [comment(av("V-01")), comment(`VERIFIED: V-02 @ ${H} evidence=/x/y`), comment(`EVIDENCE-DEFERRED: V-03 @ ${H} issue=470`)] }).state, R.SUCCESS);
  // A Scenarios line without a ledger row (real-Mac tier) is cleared the same way.
  assert.equal(evalPr({ p: pr({ title: "Ordinary", body: "Scenarios: C-10" }), files: docs, comments: [comment(av("C-10"))] }).state, R.SUCCESS);

  // D243: missing evidence is advisory; the PR passes and the description reports it.
  const pending = (comments, why, p = ledger("Scenarios: V-01, V-02")) => {
    const r = evalPr({ p, files: docs, comments });
    assert.equal(r.state, R.SUCCESS, why);
    assert.equal(advisory(r), R.PENDING, why);
    return r;
  };
  pending([comment(av("V-01, V-02", OLD))], "old head");
  assert.match(pending([comment(av("V-01, V-02"))], "a new head invalidates it", pr({ title: "Fix G3-07", body: "Scenarios: V-01, V-02", head: { sha: OLD, ref: "feature/x", repo: { full_name: "modelplan/modelplan" } } })).why, /V-01, V-02/);
  pending([comment(av("V-01, V-02"), { login: "mallory", id: 1 })], "untrusted login");
  pending([comment(av("V-01, V-02"), { login: "guanbear", id: 1 })], "recycled login");
  pending([comment(`notes first\n${av("V-01, V-02")}`)], "not the first line");
  assert.equal(advisory(evalPr({ p: ledger("Scenarios: V-01, V-02"), files: docs, reviews: [review(av("V-01, V-02"))] })), R.PENDING, "a review is not a comment");
  pending([comment(` ${av("V-01, V-02")}`)], "leading space");
  for (const gates of ["ci,review", "gui,review", "ci,gui", "review,gui,ci", "ci,gui,review,visual,design", "ci,gui,review,", "ci,gui,review,extra", "ci,gui,review,walkthrough", ""])
    pending([comment(av("V-01, V-02", H, gates))], `gates=${gates}`);
  pending([comment(av("V-01, V-02", H.slice(0, 12), "ci,gui,review,design,visual"))], "short sha");
  pending([comment(av("V-01, V-02", H.toUpperCase()))], "upper-case sha");
  pending([comment(`${av("V-01, V-02")} trailing`)], "trailing text");
  pending([comment(av("V-01, v-02"))], "malformed ID");
  assert.equal(advisory(evalPr({ p: ledger("Scenarios: V-01, V-02"), files: docs, comments: [comment(av("V-01, V-02", OLD)), comment(`VERDICT-CARRY: ${OLD} -> ${H}`)], verified: () => true })), R.PENDING, "never carried");
  assert.match(pending([comment(av("V-01"))], "only the listed ID").why, /evidence pending: V-02$/);

  // Design-touching PR: the line must name design (evidence-gate.sh NEED_D).
  const designFiles = [file("desktop/cockpit/src/field-page.ts")];
  assert.equal(R.designTouch(designFiles, conf).touching, true);
  const designEv = (gates) => R.evidenceState(ledger("Scenarios: V-01"), R.feed([comment(av("V-01", H, gates))]), H, new Map(), { designTouching: true }).state;
  assert.equal(designEv("ci,gui,review"), R.PENDING);
  assert.equal(designEv("ci,gui,review,visual"), R.PENDING);
  assert.equal(designEv("ci,gui,review,design"), R.SUCCESS);
  assert.equal(designEv("ci,gui,review,design,visual"), R.SUCCESS);
  assert.match(evalPr({ p: ledger("Scenarios: V-01"), files: designFiles, comments: [comment(av("V-01"))] }).why, /evidence pending: V-01/);
  assert.doesNotMatch(evalPr({ p: ledger("Scenarios: V-01"), files: designFiles, comments: [comment(av("V-01", H, "ci,gui,review,design"))] }).why, /evidence pending/);
});

test("PR admission: trusted same-repo PRs into main only; drafts wait", () => {
  assert.equal(evalPr({ p: pr({ user: { login: "x", id: 1 } }) }).state, R.FAILURE);
  assert.equal(evalPr({ p: pr({ head: { sha: H, repo: { full_name: "fork/modelplan" } } }) }).state, R.FAILURE);
  assert.equal(evalPr({ p: pr({ base: { ref: "next", repo: { full_name: "modelplan/modelplan" } } }) }).state, R.FAILURE);
  assert.equal(evalPr({ p: pr({ draft: true }), comments: [comment(v("merge"))] }).state, R.PENDING);
});

test("carry: verified edges only, followed back from the head, at most 6 hops", () => {
  const edges = R.carryEdges(R.feed([comment(`VERDICT-CARRY: ${OLD} -> ${H}`), comment(`VERDICT-CARRY: ${OLDER} -> ${OLD}`)]));
  assert.deepEqual(R.carryChain(edges, H, () => true), [OLD, OLDER]);
  assert.deepEqual(R.carryChain(edges, H, (o) => o !== OLDER), [OLD]);
  assert.deepEqual(R.carryChain(edges, H), []);
  const shas = Array.from({ length: 9 }, (_, i) => String(i).repeat(40));
  const long = shas.slice(1).map((s, i) => ({ old: s, new: shas[i] }));
  assert.equal(R.carryChain(long, shas[0], () => true).length, 6);
  const carried = { comments: [comment(v("merge", OLD)), comment(`VERDICT-CARRY: ${OLD} -> ${H}`)] };
  assert.equal(evalPr({ ...carried, verified: () => true }).state, R.SUCCESS);
  assert.equal(evalPr(carried).state, R.PENDING, "an unproven carry line does not carry");
  assert.equal(R.carryEdges(R.feed([], [review(`VERDICT-CARRY: ${OLD} -> ${H}`)])).length, 0, "edges come from comments only");
});

// D243 G6 (owner 2026-11-14): a merge VERDICT carries across main merges without a VERDICT-CARRY comment.
const MID = "d".repeat(40);
const proved = (between = [H]) => (o, n) => ({ ok: true, why: "main merges only, diff unchanged", between });
const unproved = () => ({ ok: false, why: "the PR's own diff changed", between: [] });

test("auto-carry: a merge VERDICT carries over a proven clean main merge and says so in the description", () => {
  const seen = [];
  const r = evalPr({ comments: [comment(v("merge", OLD, "macrevc"))], prove: (o, n) => { seen.push([o, n]); return proved()(o, n); } });
  assert.deepEqual(seen, [[OLD, H]], "the reviewed head is proved against the current head");
  assert.equal(r.state, R.SUCCESS);
  assert.match(r.why, /^tier 1: gates pass; verdict carried from bbbbbbbb \(main merges only, diff unchanged\)/);
  assert.equal(r.autoCarried, OLD);
  assert.ok(R.description(r.why).includes("verdict carried from bbbbbbbb (main merges only, diff unchanged)"));
  // Waiting for CI after a carry still names the carry.
  const waiting = evalPr({ comments: [comment(v("merge", OLD, "macrevc"))], prove: proved(), runs: [run(".github/workflows/desktop.yml", null, 1, "in_progress")] });
  assert.equal(waiting.state, R.PENDING);
  assert.match(waiting.why, /verdict carried from bbbbbbbb/);
  // Two main merges in a row carry the same way.
  assert.equal(evalPr({ comments: [comment(v("merge", OLD, "macrevc"))], prove: proved([H, MID]) }).state, R.SUCCESS);
});

test("auto-carry: no carry when the proof fails (own hunks changed, a non-merge commit, not on main)", () => {
  const r = evalPr({ comments: [comment(v("merge", OLD, "macrevc"))], prove: unproved });
  assert.equal(r.state, R.PENDING);
  assert.doesNotMatch(r.why, /carried/);
  assert.equal(evalPr({ comments: [comment(v("merge", OLD, "macrevc"))] }).state, R.PENDING, "no proof function, no carry");
});

test("auto-carry: no carry after a VERDICT at a later head, and a carried block still blocks", () => {
  // A review posted at a head after the reviewed one (here a block at MID) stops the carry from OLD.
  const later = [comment(v("merge", OLD, "macrevc")), comment(v("block", MID, "macrevc"))];
  assert.equal(evalPr({ comments: later, prove: proved([H, MID]) }).state, R.PENDING);
  // Only the newest reviewed head is a candidate: an older merge never skips over a newer review.
  const seen = [];
  evalPr({ comments: later, prove: (o, n) => { seen.push(o); return proved([H, MID])(o, n); } });
  assert.deepEqual(seen, [MID]);
  assert.equal(evalPr({ comments: later, prove: (o) => (o === MID ? unproved() : proved([H, MID])()) }).state, R.PENDING, "no fallback to OLD");
  // A block at the reviewed head carries with it.
  const blocked = evalPr({ comments: [comment(v("merge", OLD, "macrevc")), comment(v("block", OLD, "macrevc"))], prove: proved() });
  assert.equal(blocked.state, R.FAILURE);
  assert.match(blocked.why, /VERDICT block \(macrevc\)/);
  // A fresh verdict at the current head still counts alongside a carried one.
  assert.equal(evalPr({ comments: [comment(v("merge", OLD, "macrevc")), comment(v("block", H, "macrev2"))], prove: proved() }).state, R.FAILURE);
});

test("auto-carry: tier rules apply to the carried verdict; tier 2 needs a Sol lane", () => {
  const t2 = [file("clients/swift/Wire.swift")];
  assert.equal(evalPr({ files: t2, comments: [comment(v("merge", OLD, "macrevc"))], prove: proved() }).state, R.PENDING, "Terra is advice on tier 2");
  assert.equal(evalPr({ files: t2, comments: [comment(v("merge", OLD, "glm"))], prove: proved() }).state, R.PENDING, "GLM never counts");
  for (const lane of ["macrev2", "macrevb", "macrevd"]) {
    const r = evalPr({ files: t2, comments: [comment(v("merge", OLD, lane))], prove: proved() });
    assert.equal(r.state, R.SUCCESS, lane);
    assert.match(r.why, /^tier 2: gates pass; verdict carried from bbbbbbbb/);
  }
});

// Preserve the registered D243 test title. #2526 supersedes its design-only advisory assertions.
// The first lines of two real design comments, verbatim (comments 8008624009 and 8000906497 of this repository).
const REAL_DESIGN_PASS = ["## Design-conformance review", "", "DESIGN: pass @ 3b5a9e7aac890a102b2a33426c21729189a14e43", "", "EVIDENCE: 12 native macOS widget lamp captures of this head (design-captures run 51431052899), compared with the approved reference in both finishes. 29 Linux WebKit pictures of the older head 280f8e47 are background only; for Deck, Glance and Settings at this head the verdict rests on the diff. Independent cloud designer review from the material only."].join("\n");
const REAL_DESIGN_FAIL = ["## Design-conformance review", "", "DESIGN: fail @ bdea27ee50cc82630b89ebaf5986fb956c2e1dcb", "", "EVIDENCE: 20 WebKit (Linux) pictures of this head compared with the approved reference; independent cloud designer review from the material only. These are not macOS native captures."].join("\n");

test("#2526: a real designer comment counts, with and without the Markdown heading mark", () => {
  const files = [file("desktop/official-visuals/dock/a.svg")];
  for (const [body, decision, state] of [[REAL_DESIGN_PASS, "pass", R.SUCCESS], [REAL_DESIGN_FAIL, "fail", R.FAILURE]]) {
    const head = /^DESIGN: (?:pass|fail) @ ([0-9a-f]{40})$/m.exec(body)[1];
    for (const text of [body, body.replace(/^## /, ""), body.replaceAll("\n", "\r\n")]) {
      assert.equal(R.designVerdict(R.feed([comment(text)], []), head), decision, text);
      assert.equal(R.designVerdict(R.feed([comment(text)], []), OLD), "missing", "another head");
    }
    const p = pr({ head: { ...pr().head, sha: head } });
    const result = evalPr({ p, files, designMode: "enforce", comments: [comment(v("merge", head)), comment(body)] });
    assert.equal(result.designDecision, decision);
    assert.equal(result.state, state, result.why);
  }
  assert.equal(R.designVerdict(R.feed([comment(REAL_DESIGN_PASS.replace(/^## /, "### "))], []), OLD), "missing", "no other heading level");
});

test("#2526: an incomplete review of another head does not make the current one ambiguous", () => {
  const review = (...rest) => comment(["## Design-conformance review", "", ...rest].join("\n"));
  const current = review(`DESIGN: pass @ ${H}`, "EVIDENCE: capture/123");
  const decide = (...old) => R.designVerdict(R.feed([...old, current], []), H);
  assert.equal(decide(review(`DESIGN: fail @ ${OLD}`)), "pass", "no evidence line");
  assert.equal(decide(review(`DESIGN: pass @ ${OLD}`, "EVIDENCE: one", "EVIDENCE: two")), "pass", "two evidence lines");
  for (const [why, old] of [["no head named", review("DESIGN: fail")], ["no verdict line", review("EVIDENCE: capture/123")],
    ["conflicting heads", review(`DESIGN: pass @ ${OLD}`, `DESIGN: fail @ ${H}`, "EVIDENCE: capture/123")],
    ["this head without evidence", review(`DESIGN: fail @ ${H}`)]]) assert.equal(decide(old), "ambiguous", why);
});

const designPicture = "glance-face/glance-face-one-silver-en.png";
const designRow = "glance/rows-1";
const revision = "1".repeat(64), digest = "2".repeat(64);
const pictureLine = `PICTURE: ${designPicture} silver en ${designRow} ${revision} ${digest}`;
const picturePass = (line = pictureLine) => comment(`## Design-conformance review\nDESIGN: pass @ ${OLD}\nEVIDENCE: pictures 42\n${line}`);

test("#4099: only a trusted, picture-only pass can be compared, and an intervening fail stops reuse", () => {
  const candidate = (...comments) => pictureReview(R.feed(comments), H);
  const pass = picturePass();
  const fail = comment(`Design-conformance review\nDESIGN: fail @ ${OLDER}\nEVIDENCE: wrong state`);
  assert.deepEqual(candidate(pass).pictures.get(designPicture), { finish: "silver", language: "en", row: designRow, revision, digest });
  assert.equal(candidate(pass, fail), null);
  assert.equal(candidate({ ...pass, user: { login: "other", id: 2 } }), null);
  for (const line of ["", pictureLine + "\n" + pictureLine, pictureLine + "\nChecked behaviour",
    pictureLine.replace("silver en", "black en"), pictureLine.replace("silver en", "silver zh-CN"),
    pictureLine.replace(revision, "missing"), pictureLine.replace(digest, "missing")]) {
    assert.equal(candidate(picturePass(line)), null, line);
  }
  const behaviour = comment(`Design-conformance review\nDESIGN: pass @ ${OLD}\nEVIDENCE: keyboard navigation`);
  assert.equal(candidate(behaviour), null);
  const files = [file("desktop/official-visuals/dock/a.svg")];
  const gate = comments => evalPr({ files, designMode: "enforce", comments: [comment(v("merge", H)), ...comments] });
  assert.equal(gate([pass]).designDecision, "missing");
  assert.equal(gate([pass, fail]).state, R.FAILURE);
  const veto = comment(`Design-conformance review\nDESIGN: fail @ ${H}\nEVIDENCE: wrong state`);
  assert.equal(gate([pass, veto]).designDecision, "fail");
  assert.equal(gate([pass, comment(pass.body.replace(OLD, H))]).designDecision, "pass");
});

test("#4099: compare every picture and row, including changes to the request", () => {
  const judged = pictureReview(R.feed([picturePass()]), H);
  const capture = () => ({ scenes: new Map([["glance-face", "definition"]]),
    pictures: new Map([[designPicture, digest]]), rows: new Map([[designRow, revision]]) });
  const before = capture(), after = capture();
  const compare = () => comparePictures(judged, before, after);
  assert.deepEqual(compare(), { wouldSave: true, lookAgain: [] });
  const extra = designPicture.replace("silver", "black");
  after.pictures.set(extra, digest);
  assert.deepEqual(compare().lookAgain, [extra]);
  after.pictures.delete(extra);
  after.pictures.delete(designPicture);
  assert.deepEqual(compare().lookAgain, [designPicture]);
  after.pictures.set(designPicture, revision);
  assert.equal(compare().wouldSave, false);
  after.pictures.set(designPicture, digest);
  after.rows.set(designRow, digest);
  assert.equal(compare().wouldSave, false);
  after.rows.set(designRow, revision);
  after.scenes.set("glance-face", "changed");
  assert.equal(compare().wouldSave, false);
  after.scenes.delete("glance-face");
  assert.equal(compare().wouldSave, false);
  const row = { id: "rows-1", action: "open" };
  assert.equal(rowRevision([row], row.id), rowRevision([{ id: "other" }, row], row.id));
  assert.notEqual(rowRevision([row], row.id), rowRevision([{ ...row, action: "close" }], row.id));
  assert.equal(rowRevision([row, row], row.id), null);
});

test("design marker: paths, pin-only bundle updates, DESIGN lines only in design-conformance reviews (advisory, D243)", () => {
  assert.equal(R.designTouch([file("desktop/native/ModelPlanDock/Sources/View.swift")], conf).touching, true);
  assert.equal(R.designTouch([file("desktop/native/ModelPlanDock/Tests/ViewTests.swift")], conf).touching, false);
  assert.equal(R.designTouch([file("docs/x.md"), file("desktop/cockpit/src/ui.md")], conf).touching, false);
  assert.equal(R.designTouch([file("app/en.lproj/Localizable.strings")], conf).touching, true);
  const factory = "desktop/native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/CommunityCockpitApplicationFactory.swift";
  const pin = `@@ -1,2 +1,2 @@\n-    static let webSource = "${OLD}"\n+    static let webSource = "${H}"\n context`;
  assert.equal(R.designTouch([file(factory, { patch: pin })], conf).touching, false);
  assert.equal(R.designTouch([file(factory, { patch: pin + "\n+let other = 1" })], conf).touching, true);
  assert.equal(R.designTouch([file(factory)], conf).touching, true, "no patch from GitHub: not provably pin-only");
  assert.equal(R.designTouch([file("docs/a.md", { previous_filename: "desktop/native/ModelPlanSettings/A.swift" })], conf).touching, true);
  assert.equal(R.designTouch(Array.from({ length: R.FILE_LIST_LIMIT }, (_, i) => file(`docs/${i}.md`)), conf).touching, true);

  const files = [file("desktop/official-visuals/dock/a.svg")];
  const verdict = (decision, sha = H, user = ME) => comment(`Design-conformance review\nDESIGN: ${decision} @ ${sha}\nEVIDENCE: capture/123`, user);
  const pass = verdict("pass"), fail = verdict("fail");
  const evaluate = (options = {}) => evalPr({ files, designMode: "enforce", ...options });
  assert.equal(evaluate().state, R.FAILURE);
  assert.equal(evaluate({ comments: [pass] }).state, R.SUCCESS);
  assert.equal(evaluate({ comments: [pass, fail] }).state, R.FAILURE);
  assert.equal(evaluate({ comments: [verdict("pass", OLD)], verified: () => true, prove: proved() }).state, R.FAILURE);
  assert.equal(evaluate({ comments: [verdict("pass", H, { login: ME.login, id: 1 })] }).state, R.FAILURE);
  assert.equal(evaluate({ comments: [verdict("pass", H, { login: "other", id: ME.id })] }).state, R.FAILURE);
  assert.equal(evaluate({ reviews: [review(pass.body)] }).state, R.FAILURE);
  assert.equal(evaluate({ comments: [pass, comment(pass.body + `\nDESIGN: fail @ ${H}`)] }).state, R.FAILURE);
  assert.equal(evaluate({ comments: [comment(pass.body.replace("EVIDENCE: capture/123", ""))] }).state, R.FAILURE);
  assert.equal(evaluate({ comments: [comment(`DESIGN-ACCEPTED @ ${H}`)] }).state, R.FAILURE);
  assert.equal(evaluate({ comments: [comment(pass.body.replace("DESIGN:", "DESIGN (sonnet):"))] }).state, R.FAILURE);
  assert.equal(evaluate({ files: [file("docs/a.md")], filesComplete: false }).state, R.FAILURE);
  assert.equal(evaluate({ files: [file("docs/a.md", { previous_filename: files[0].filename })] }).state, R.FAILURE);
  const nonvisual = evaluate({ files: [file("docs/a.md")] });
  assert.equal(nonvisual.state, R.SUCCESS);
  assert.equal(nonvisual.designDecision, "not-required");
  const shadow = evaluate({ designMode: "shadow" });
  assert.equal(shadow.state, R.SUCCESS);
  assert.equal(shadow.designDecision, "missing");
  const queued = (prResult) => R.evaluateGroup({ steps: [{ pr: 7, prResult, mergeProof: { ok: true } }], queueRuns: greenQueue });
  assert.equal(queued(evaluate({ comments: [pass, fail] })).state, R.FAILURE);
  assert.equal(queued(evaluate({ comments: [] })).state, R.FAILURE);
  // Recorded final heads of #2377 and #2402, both visual PRs lacking a pass at the final head.
  for (const [number, head, comments] of [
    [2377, "cd89cdbc12764885b159264d8fc460d9ebc0dbb4", [verdict("pass", "055cb9b30916817a2d3a1ef341c0c2e1a7bc1f4d")]],
    [2402, "a042cb80bf09fbe077676d05f144c70304f11d93", []],
  ]) {
    const p = pr({ number, head: { ...pr().head, sha: head } });
    const result = evaluate({ p, comments, files: [file("desktop/official-visuals/te/deck.css")] });
    assert.equal(result.state, R.FAILURE, `#${number}`);
    assert.equal(result.designDecision, "missing");
  }
});

// Shipped files that draw or word what a user sees, found by content or kind and not by the patterns under test.
const SWIFT_UI = /^\s*(?:@\w+\s+)?import (?:SwiftUI|AppKit|Cocoa|WebKit|WidgetKit|SceneKit|MetalKit|QuartzCore|CoreGraphics|CoreText)\b|\bNS(?:View|Window|Panel|Image|Color|Font|Menu)\b|:\s*(?:some )?View\b|\bCG(?:Context|Color)\b/m;
// Not part of the app: tests, probes, verification and build or capture tools. Each entry must still exist.
const NOT_SHIPPED = [
  "desktop/native/AssemblyTests/", "desktop/native/CommunityHostTests/", "desktop/native/ContractChecks/", "desktop/native/FieldProbe/",
  "desktop/native/PrimitiveChecks/", "desktop/native/PrimitiveProbe/", "desktop/native/RunLoopChecks/", "desktop/native/ShellChecks/", "desktop/native/ShellTests/",
  "desktop/native/ModelPlanDock/InstrumentProof/", "desktop/native/ModelPlanDock/LogicChecks/", "desktop/native/ModelPlanDock/WindowInputProof/",
  "desktop/native/tools/", "desktop/native/verification/", "desktop/cockpit/tools/", "desktop/tests/", "tools/",
];
const shippedUi = (path) => {
  if (NOT_SHIPPED.some((dir) => path.startsWith(dir)) || /(^|\/)(Tests|WebTests|fidelity|[a-z-]*baselines|RegressionBaselines)\//.test(path) || /\.(test|spec)\.[cm]?[jt]s$|Tests?\.swift$/.test(path)) return false;
  if (/\.swift$/.test(path)) return SWIFT_UI.test(readFileSync(join(root, path), "utf8"));
  if (/^desktop\/cockpit\/(src|web|shared)\//.test(path)) return /\.(css|html|svg|[jt]s|mjs)$/.test(path);
  return /^(desktop|codex|claude-code|clients|reader|cli)\//.test(path) && /\.(css|html|svg|woff2?|ttf|otf|tsx|jsx)$/.test(path) && !/\/testdata\//.test(path);
};

product.test("#2526: every shipped view, skin, style, widget and glance file needs a designer verdict, and so does a new one beside it", () => {
  const picker = file("desktop/native/ModelPlanField/Sources/ModelPlanField/FieldFleetPickerView.swift",
    { patch: "@@ -31,3 +31,3 @@\n-            HStack(spacing: 8) {\n+            HStack(spacing: 12) {" });
  const result = evalPr({ files: [picker], designMode: "enforce" });
  assert.equal(result.designDecision, "missing", "the fleet picker layout is production UI");
  assert.equal(result.state, R.FAILURE);

  const covered = (path) => R.designTouch([file(path)], conf).touching;
  const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 64 << 20 }).split("\0").filter(Boolean);
  for (const dir of NOT_SHIPPED) assert.ok(tracked.some((path) => path.startsWith(dir)), `${dir} is gone: drop its exception`);
  const ui = tracked.filter(shippedUi);
  // The scan itself must see each kind, or an empty list would pass.
  for (const path of [picker.filename, "desktop/native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/TEGlanceFace.swift",
    "desktop/native/Sources/ModelPlanPrimitives/Controls.swift", "desktop/native/ModelPlanDock/Native/", "desktop/cockpit/src/skins/te/shell.ts",
    "desktop/cockpit/web/te-layout.css", "desktop/official-visuals/theme.css"]) {
    assert.ok(ui.some((found) => found.startsWith(path)), `the scan finds ${path}`);
  }
  assert.deepEqual(ui.filter((path) => !covered(path)), [], "shipped UI outside design-paths.conf");
  const beside = new Set(ui.map((path) => `${dirname(path)}/${/\.swift$/.test(path) ? "BrandNewView.swift" : "brand-new-view" + path.slice(path.lastIndexOf("."))}`));
  assert.deepEqual([...beside].filter((path) => !covered(path)), [], "a new view beside shipped UI");
  assert.equal(covered("desktop/native/ModelPlanBrandNew/Sources/ModelPlanBrandNew/NewView.swift"), true, "a new native module is covered by default");
  // Named exceptions: modules without anything a user sees.
  for (const path of ["desktop/native/Sources/ModelPlanCore/Wire.swift", "desktop/native/ModelPlanCredentialAgent/Helper/main.swift",
    "desktop/native/ModelPlanEngineStore/Sources/ModelPlanEngineStore/EngineStore.swift", "desktop/native/ModelPlanSelection/Sources/ModelPlanSelection/ModelSelection.swift",
    "desktop/native/ModelPlanTEShell/tools/compare.mjs", "desktop/native/tools/package-neutral.sh", "desktop/cockpit/package-lock.json", "desktop/cockpit/generated/wire.ts",
    "desktop/cockpit/tools/te-proto-diff.mjs", "desktop/tests/cockpit/unit/a.test.ts", "cli/internal/quota/kimi.go"]) assert.equal(covered(path), false, path);
});

test("design gate: only the pinned CLI identity file is excluded by name; other generated-looking files are reviewed", () => {
  const identity = "desktop/native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/CommunityConsentCLIIdentity.generated.swift";
  assert.equal(R.designTouch([file(identity)], conf).touching, false);
  for (const other of [identity.replace("CommunityConsentCLIIdentity", "DockFace"), identity.replace(".generated.swift", ".swift"), `${identity}.swift`, identity.replace("ModelPlanAppIntegration/Sources/ModelPlanAppIntegration", "ModelPlanDock/Native")])
    assert.equal(R.designTouch([file(other)], conf).touching, true, other);
});

test("GLMREV marker: seams only, exact head, comment must start with the line, latest wins (advisory, D243)", () => {
  const files = [file("cli/main.go")];
  const merge = comment(v("merge"));
  assert.equal(marker(evalPr({ files: [file("scripts/x.mjs")], comments: [merge, comment(`GLMREV: ISSUES @ ${H}`)] }), "GLMREV"), R.PENDING, "outside GLM scope");
  assert.equal(marker(evalPr({ files, comments: [merge] }), "GLMREV"), R.PENDING, "a seam PR no longer waits for GLM");
  assert.equal(marker(evalPr({ files, comments: [merge, comment(`note\nGLMREV: OK @ ${H}`)] }), "GLMREV"), R.PENDING);
  assert.equal(marker(evalPr({ files, comments: [merge, comment(`GLMREV: OK @ ${H}0`)] }), "GLMREV"), R.PENDING);
  assert.equal(marker(evalPr({ files, comments: [merge, comment(`GLMREV: OK @ ${H}`), comment(`GLMREV: ISSUES @ ${H}\n1. x`)] }), "GLMREV"), R.FAILURE);
  assert.equal(marker(evalPr({ files, comments: [merge, comment(`GLMREV: ISSUES @ ${H}`), comment(`GLMREV-ACCEPTED @ ${H}`)] }), "GLMREV"), R.SUCCESS);
  assert.equal(marker(evalPr({ files, comments: [merge, comment(`GLMREV: OK @ ${OLD}`), comment(`VERDICT-CARRY: ${OLD} -> ${H}`)], verified: () => true }), "GLMREV"), R.PENDING, "GLMREV never carries");
  assert.equal(evalPr({ files, comments: [comment(`GLMREV: OK @ ${H}`)] }).state, R.PENDING, "GLMREV OK is not a review verdict");
});

test("GLM-out fallback: (sonnet) GLMREV pass only inside the window, exact head, posted before expiry; fail/ISSUES always count", () => {
  const UNTIL = "2026-11-14T12:17:50Z", until = Date.parse(UNTIL);
  const inside = Date.parse("2026-11-09T12:00:00Z"), after = until + 1000;
  const evalFb = ({ comments, files, now = inside, u = until }) => {
    const r = R.evaluatePr({ pr: pr(), items: R.feed(comments), files, runs: greenCi, statuses: [compileOk], verifiedEdge: () => false, conf, glmFallbackUntil: u, now });
    return { ...r, state: marker(r, files === seam ? "GLMREV" : "DESIGN") };
  };
  // window parsing: strict UTC form, at most 8 days ahead
  assert.equal(R.parseFallbackUntil(UNTIL, inside), until);
  assert.equal(R.parseFallbackUntil("", inside), null);
  assert.equal(R.parseFallbackUntil("2026-11-14 12:17:50", inside), null);
  assert.equal(R.parseFallbackUntil("2026-12-30T00:00:00Z", inside), null, "too far ahead");

  const merge = comment(v("merge"));
  const seam = [file("cli/main.go")];
  const gOk = comment(`GLMREV (sonnet): OK @ ${H}\n\nSonnet review`);
  const r = evalFb({ comments: [merge, gOk], files: seam });
  assert.equal(r.state, R.SUCCESS);
  assert.deepEqual(r.glmFallback, ["GLMREV (sonnet)"]);
  assert.equal(evalFb({ comments: [merge, gOk], files: seam, now: after }).state, R.PENDING, "expired window");
  assert.equal(evalFb({ comments: [merge, gOk], files: seam, u: null }).state, R.PENDING, "no window");
  assert.equal(evalFb({ comments: [merge, comment(`GLMREV (sonnet): OK @ ${OLD}`)], files: seam }).state, R.PENDING, "other head");
  assert.equal(evalFb({ comments: [merge, comment(`GLMREV (sonnet): OK @ ${H.slice(0, 12)}`)], files: seam }).state, R.PENDING, "short sha");
  assert.equal(evalFb({ comments: [merge, comment(`note\nGLMREV (sonnet): OK @ ${H}`)], files: seam }).state, R.PENDING, "must start the comment");
  assert.equal(evalFb({ comments: [merge, comment(`GLMREV (sonnet): OK @ ${H}`, { login: "guanbear", id: 1 })], files: seam }).state, R.PENDING, "untrusted");
  assert.equal(evalFb({ comments: [merge, comment(`GLMREV (sonnet): ISSUES @ ${H}`)], files: seam, now: after }).state, R.FAILURE, "ISSUES always counts");
  assert.equal(evalFb({ comments: [merge, comment(`GLMREV: OK @ ${H}`)], files: seam, now: after }).state, R.SUCCESS, "GLM markers unchanged");
  // posted after the window closed (a window set in the past but still parsed): never counts
  const late = { user: ME, body: `GLMREV (sonnet): OK @ ${H}`, created_at: "2026-11-15T00:00:00Z" };
  assert.equal(evalFb({ comments: [merge, late], files: seam, now: inside, u: Date.parse("2026-11-14T00:00:00Z") }).state, R.PENDING);


});

test("GLM-out fallback mixing: a (sonnet) pass/OK only at the exact head and never over a fail/ISSUES; fail/ISSUES from either reviewer stays blocking", () => {
  const until = Date.parse("2026-11-14T12:17:50Z"), now = Date.parse("2026-11-09T12:00:00Z");
  const ui = [file("desktop/native/ModelPlanSettings/Pane.swift")], seam = [file("cli/main.go")];
  const evalFb = ({ comments, files, verified = () => false }) => {
    const r = R.evaluatePr({ pr: pr(), items: R.feed(comments), files, runs: greenCi, statuses: [compileOk], verifiedEdge: verified, conf, glmFallbackUntil: until, now });
    return { ...r, state: marker(r, files === seam ? "GLMREV" : "DESIGN") };
  };
  const merge = comment(v("merge")), glm = comment(`GLMREV: OK @ ${H}`);
  // GLMREV: same, with GLMREV-ACCEPTED as the only lift
  const g = (b) => comment(`${b} @ ${H}`);
  assert.equal(evalFb({ comments: [merge, g("GLMREV: ISSUES"), g("GLMREV (sonnet): OK")], files: seam }).state, R.FAILURE, "sonnet OK over GLM ISSUES");
  assert.equal(evalFb({ comments: [merge, g("GLMREV (sonnet): ISSUES"), g("GLMREV: OK")], files: seam }).state, R.FAILURE, "GLM OK over sonnet ISSUES");
  assert.equal(evalFb({ comments: [merge, g("GLMREV (sonnet): ISSUES"), g("GLMREV-ACCEPTED")], files: seam }).state, R.SUCCESS, "ACCEPTED lifts");
  assert.equal(evalFb({ comments: [merge, g("GLMREV: ISSUES"), g("GLMREV: OK")], files: seam }).state, R.SUCCESS, "GLM-only: latest wins");
  assert.equal(evalFb({ comments: [merge, g("GLMREV (sonnet): OK"), g("GLMREV: ISSUES")], files: seam }).state, R.FAILURE, "a later ISSUES wins");
});

test("CI at the head: newest run per workflow, parse-time failures, statuses, anchor workflow", () => {
  assert.equal(R.ciState([]).state, R.PENDING);
  assert.equal(R.ciState(greenCi).state, R.SUCCESS);
  assert.equal(R.ciState([run(".github/workflows/ci.yml", "failure", 1), run(".github/workflows/ci.yml", "success", 2)]).state, R.SUCCESS);
  assert.equal(R.ciState([...greenCi, run(".github/workflows/desktop.yml", "startup_failure", 5)]).state, R.FAILURE);
  assert.equal(R.ciState([...greenCi, run(".github/workflows/desktop.yml", "cancelled", 5)]).state, R.FAILURE);
  assert.equal(R.ciState([...greenCi, run(".github/workflows/desktop.yml", null, 5, "in_progress")]).state, R.PENDING);
  assert.equal(R.ciState([...greenCi, run(".github/workflows/merge-gates.yml", "failure", 9)]).state, R.SUCCESS, "own runs never count");
  assert.equal(R.ciState(greenCi, [{ context: "modelplan-gates", state: "failure" }]).state, R.SUCCESS);
  assert.equal(R.ciState(greenCi, [{ context: "other", state: "error" }]).state, R.FAILURE);
  assert.equal(evalPr({ comments: [comment(v("merge"))], runs: [] }).state, R.SUCCESS);
  assert.equal(evalPr({ comments: [], runs: [run(".github/workflows/desktop.yml", "failure")] }).state, R.FAILURE, "a red Mac workflow fails before reviews arrive");
});

test("#2541: a lander run is never gate evidence; any other workflow's startup failure still fails the gate", () => {
  const lander = run(".github/workflows/auto-merge-on-approval.yml", "startup_failure", 9);
  const evaluated = (runs) => evalPr({ comments: [comment(v("merge"))], runs }).state;
  assert.equal(R.ciState([...greenCi, lander]).state, R.SUCCESS);
  assert.equal(evaluated([...greenCi, lander]), R.SUCCESS);
  assert.equal(R.ciState([lander]).state, R.PENDING, "nor does it stand in for ci");
  for (const f of ["desktop.yml", "repo-checks.yml"]) {
    const other = run(`.github/workflows/${f}`, "startup_failure", 9);
    assert.equal(R.ciState([...greenCi, lander, other]).state, R.FAILURE, f);
    // A PR's repo-checks run is judged by its native required result instead (prPolicyRuns).
    if (f !== "repo-checks.yml") assert.equal(evaluated([...greenCi, lander, other]), R.FAILURE, f);
  }
});

test("native results replace ordinary PR run evidence while custom and transition evidence remains", () => {
  const run = (name, event = "pull_request") => ({ path: `.github/workflows/${name}.yml`, event });
  const runs = [run("ci"), run("u10-candidate"), run("desktop"), run("ci", "workflow_dispatch"), run("mac-compile-runner-smoke")];
  assert.deepEqual(R.prPolicyRuns(runs, ["cli/main.go"]), runs.slice(2));
  for (const path of [".github/workflows/ci.yml", ".github/workflows/u14-harness.yml", "scripts/ci-ok/final.mjs"]) {
    assert.equal(R.prPolicyRuns(runs, [path]), runs);
    const verdict = evalPr({ files: [file(path)], comments: [comment(v("merge", H, "macrevb"))] });
    assert.equal(verdict.hostedExempt, false, path + ": a queue group must independently validate workflow scope evidence");
  }
  assert.equal(R.prPolicyRuns(runs, ["data/published.json"], { dataSync: true }), runs);
  assert.equal(R.prPolicyRuns(runs, ["cli/main.go"], { base: "parent" }), runs);
});

test("2422: a draft family result cannot supply ready-only proof", () => {
  const path = ".github/workflows/u4-swift-wire.yml";
  const deferred = run(path, "success", 2, "completed", { display_title: R.DRAFT_DEFERRED_TITLE });
  const ready = run(path, "success", 3, "completed", { display_title: R.READY_PROOF_TITLE });
  const decide = (runs) => evalPr({ runs: [...greenCi, ...runs], comments: [comment(v("merge"))] });
  for (const prior of [deferred, { ...deferred, conclusion: "skipped" }]) {
    assert.equal(decide([prior]).state, R.PENDING);
    assert.match(decide([prior]).why, /waiting for ready-only CI: u4-swift-wire result/);
    assert.equal(decide([prior, ready]).state, R.SUCCESS);
    for (const other of [
      { ...ready, status: "queued", conclusion: null },
      { ...ready, conclusion: "cancelled" },
      { ...ready, conclusion: "skipped" },
      { ...ready, head_sha: OLD },
      { ...ready, event: "workflow_dispatch" },
      { ...ready, pull_requests: [{ number: 8 }] },
      { ...ready, display_title: "unmarked success" },
    ]) assert.equal(decide([prior, other]).state, R.PENDING);
  }
  assert.equal(decide([ready, { ...deferred, id: 4 }]).state, R.SUCCESS);
  assert.equal(decide([{ ...ready, conclusion: "skipped" }]).state, R.PENDING, "ready pushes also need a successful ready run");
});

test("#4022: the same-second draft deferral on #3990 cannot hide the newest ready run", () => {
  const path = ".github/workflows/u4-swift-wire.yml";
  const created_at = "2026-12-27T16:40:06Z";
  const ready = run(path, "success", 52139152354, "completed", { created_at, display_title: R.READY_PROOF_TITLE });
  const deferred = run(path, "skipped", 52139152991, "completed", { created_at, display_title: R.DRAFT_DEFERRED_TITLE });
  const decide = (runs) => evalPr({ runs: [...greenCi, ...runs], comments: [comment(v("merge"))] });
  assert.equal(decide([deferred, ready]).state, R.SUCCESS);
  const newer = { ...ready, id: ready.id + 1 };
  for (const latest of [
    { ...newer, conclusion: "failure" },
    { ...newer, status: "in_progress", conclusion: null },
  ]) {
    assert.match(decide([ready, latest, deferred]).why, /waiting for ready-only CI: u4-swift-wire result/);
  }
});

test("#2451: only active ready-only CI keeps a merge group pending", () => {
  const path = ".github/workflows/u4-swift-wire.yml";
  const deferred = run(path, "success", 2, "completed", { display_title: R.DRAFT_DEFERRED_TITLE });
  const ready = run(path, null, 3, "in_progress", { display_title: R.READY_PROOF_TITLE });
  const judge = (...runs) => R.evaluateGroup({ steps: [groupStep(groupHead([...greenCi, ...runs]), 7)], queueRuns: greenQueue }).state;
  assert.equal(judge(deferred, ready), R.PENDING);
  assert.equal(judge(deferred, { ...ready, status: "queued" }), R.PENDING);
  assert.equal(judge(deferred), R.FAILURE);
  assert.equal(judge(deferred, { ...ready, status: "completed", conclusion: "cancelled" }), R.FAILURE);
});

test("D709-3: a queued, failed or cancelled Rocket report changes neither linux-ok nor mac-ok", () => {
  const report = ".github/workflows/rocket-widget-report.yml";
  assert.ok(R.latestRuns([{ path: report, status: "completed", conclusion: "success" }]).length === 0);
  for (const conclusion of [null, "failure", "cancelled"]) {
    assert.deepEqual(R.latestRuns([{ path: report, status: conclusion ? "completed" : "queued", conclusion }]), []);
  }
});

test("D709: the frozen Rocket report is advisory in the legacy gate", () => {
  const report = ".github/workflows/rocket-widget-report.yml";
  for (const [status, conclusion] of [
    ["queued", null], ["completed", "failure"], ["completed", "cancelled"],
  ]) {
    assert.equal(R.ciState([...greenCi, run(report, conclusion, 5, status)]).state, R.SUCCESS);
  }
  assert.equal(R.ciState([run(report, "success", 5)]).state, R.PENDING);
  assert.equal(R.ciState([...greenCi, run(".github/workflows/desktop.yml", "failure", 6)]).state, R.FAILURE);
});

test("D709: sparse gate checkouts include the advisory workflow table", () => {
  const gates = readFileSync(join(root, ".github/workflows/merge-gates.yml"), "utf8");
  const desktop = readFileSync(join(root, ".github/workflows/desktop.yml"), "utf8");
  const deferJob = /^  gui-defer:\n([\s\S]+?)(?=^  [\w-]+:)/m.exec(desktop)?.[1] ?? "";
  for (const workflow of [gates, deferJob]) {
    const sparse = /sparse-checkout: \|\n((?: {12}\S+\n)+)/.exec(workflow)?.[1].trim().split(/\s+/) ?? [];
    assert.ok(sparse.includes("scripts/merge-gates"));
    assert.ok(sparse.includes("scripts/ci-ok"));
  }
});

test("design captures do not provide or block required PR CI", () => {
  const report = ".github/workflows/design-captures.yml";
  for (const [status, conclusion] of [
    ["queued", null], ["completed", "failure"], ["completed", "cancelled"],
  ]) {
    assert.equal(R.ciState([...greenCi, run(report, conclusion, 5, status)]).state, R.SUCCESS, conclusion ?? status);
  }
  const captured = run(report, "success", 5);
  assert.equal(R.ciState([captured]).state, R.PENDING);
  assert.equal(R.ciState([...greenCi, captured, run(".github/workflows/desktop.yml", "failure", 6)]).state, R.FAILURE);
});

test("PR admission stays green with queued, failed or cancelled design captures", () => {
  const report = ".github/workflows/design-captures.yml";
  const comments = [comment(v("merge", H, "macrevb"))];
  const decide = (runs) => evalPr({ files: [file(report)], comments, runs });
  assert.equal(decide(greenCi).state, R.SUCCESS, "baseline PR is green");
  for (const [status, conclusion] of [
    ["queued", null], ["completed", "failure"], ["completed", "cancelled"],
  ]) {
    const result = decide([...greenCi, run(report, conclusion, 5, status)]);
    assert.equal(result.state, R.SUCCESS, `${conclusion ?? status}: ${result.why}`);
  }
});

test("CI scope: a fork's newer passing run for the same head sha never masks our failing run", () => {
  const CI = ".github/workflows/ci.yml";
  const ours = run(CI, "failure", 1);
  const fork = run(CI, "success", 2, "completed", { head_repository: { full_name: "attacker/modelplan" }, pull_requests: [] });
  // Without a scope the newest run wins: this is the masking the scope closes.
  assert.equal(R.ciState([ours, fork]).state, R.SUCCESS);
  const masked = evalPr({ files: [file(".github/workflows/ci.yml")], comments: [comment(v("merge", H, "macrevb"))], runs: [ours, fork] });
  assert.equal(masked.state, R.FAILURE, "our own failing run still decides");
  assert.match(masked.why, /ci\.yml failure/);
  assert.equal(evalPr({ files: [file(".github/workflows/ci.yml")], comments: [comment(v("merge", H, "macrevb"))], runs: [fork] }).state, R.PENDING, "a fork's run alone never counts as CI");
  // Another PR of this repository with the same head (a train branch) does not speak for this PR either.
  const other = run(CI, "success", 3, "completed", { head_branch: "train/x", pull_requests: [{ number: 8 }] });
  assert.equal(evalPr({ files: [file(".github/workflows/ci.yml")], comments: [comment(v("merge", H, "macrevb"))], runs: [ours, other] }).state, R.FAILURE);
  // A same-repository run with no PR list (a manual run) counts only on the PR's branch.
  const manual = (branch) => run(CI, "success", 4, "completed", { event: "workflow_dispatch", head_branch: branch, pull_requests: [] });
  assert.equal(evalPr({ files: [file(".github/workflows/ci.yml")], comments: [comment(v("merge", H, "macrevb"))], runs: [ours, manual("feature/x")] }).state, R.SUCCESS);
  assert.equal(evalPr({ files: [file(".github/workflows/ci.yml")], comments: [comment(v("merge", H, "macrevb"))], runs: [ours, manual("elsewhere")] }).state, R.FAILURE);
  assert.equal(evalPr({ files: [file(".github/workflows/ci.yml")], comments: [comment(v("merge", H, "macrevb"))], runs: [run(CI, "success", 1, "completed", { head_repository: null })] }).state, R.PENDING, "no repository, no trust");
});

test("CI scope in the merge queue: only this repository's merge_group runs count for the group commit", () => {
  const ok = { pr: 7, prResult: { state: R.SUCCESS, why: "ok" }, mergeProof: { ok: true } };
  const failing = R.QUEUE_WORKFLOWS.map((path) => qrun(path, "failure", 1));
  const forkGreen = R.QUEUE_WORKFLOWS.map((path) => run(path, "success", 9, "completed", { head_repository: { full_name: "attacker/modelplan" }, pull_requests: [] }));
  const group = R.evaluateGroup({ steps: [ok], queueRuns: [...failing, ...forkGreen] });
  assert.equal(group.state, R.FAILURE, "a fork PR at the group commit cannot pass the group");
  assert.equal(R.evaluateGroup({ steps: [ok], queueRuns: forkGreen }).state, R.PENDING, "fork runs alone: the queue's CI has not run");
  // A pull_request run of ours at the group sha is not the queue's run either.
  assert.equal(R.evaluateGroup({ steps: [ok], queueRuns: R.QUEUE_WORKFLOWS.map((path) => run(path)) }).state, R.PENDING);
  assert.equal(R.evaluateGroup({ steps: [ok], queueRuns: greenQueue, repo: "other/repo" }).state, R.PENDING, "repo comes from the caller");
  // A single-PR group reuses the head's checks: the PR's own fork-masked failure fails that step first.
  const head = evalPr({ files: [file(".github/workflows/ci.yml")], comments: [comment(v("merge", H, "macrevb"))], runs: [run(".github/workflows/ci.yml", "failure", 1),
    run(".github/workflows/ci.yml", "success", 2, "completed", { head_repository: { full_name: "attacker/modelplan" }, pull_requests: [] })] });
  assert.equal(R.evaluateGroup({ steps: [{ pr: 7, prResult: head, mergeProof: { ok: true } }], queueRuns: greenQueue }).state, R.FAILURE);
});

test("CI cancelled upstream: an unmatched cancellation fails the head; a superseded head's cancel is skipped", () => {
  const CI = ".github/workflows/ci.yml";
  const timedOut = evalPr({ files: [file(".github/workflows/ci.yml")], comments: [comment(v("merge", H, "macrevb"))], runs: [run(CI, "cancelled", 2)] });
  assert.equal(timedOut.state, R.FAILURE, "a timed-out run never leaves the head pending");
  assert.match(timedOut.why, /cancelled upstream/);
  assert.equal(evalPr({ files: [file(".github/workflows/ci.yml")], comments: [comment(v("merge", H, "macrevb"))], runs: [run(CI, "cancelled", 1), run(CI, "success", 2)] }).state, R.SUCCESS, "a re-run replaces it");
  assert.equal(R.evaluateGroup({ steps: [{ pr: 7, prResult: { state: R.SUCCESS, why: "ok" }, mergeProof: { ok: true } }],
    queueRuns: [qrun(CI, "cancelled"), qrun(".github/workflows/desktop.yml")] }).state, R.FAILURE);
  assert.equal(evalPr({ files: [file(".github/workflows/ci.yml")], comments: [comment(v("merge", H, "macrevb"))],
    runs: [...greenCi, run(CI, "cancelled", 9, "completed", { head_sha: OLD })] }).state, R.SUCCESS, "an old head's cancel does not count");
});

test("CI duplicate cancellation #1965: replay the two repo checks runs from PR #1896", () => {
  const path = ".github/workflows/repo-checks.yml";
  const repo = "modelplan/modelplan";
  const head = { sha: "2e02977043305f9e0fbd71a5e21794d8201b53d3", ref: "claude/te-models-prototype", repo: { full_name: repo } };
  const shared = { workflow_id: 411182944, name: "repo checks", head_sha: head.sha, head_branch: head.ref,
    event: "pull_request", pull_requests: [{ number: 1896 }], run_attempt: 1, created_at: "2026-12-16T23:42:25Z" };
  const green = run(path, "success", 49934190257, "completed", { ...shared, updated_at: "2026-12-16T23:45:29Z" });
  const cancelled = run(path, "cancelled", 49934190258, "completed", { ...shared, updated_at: "2026-12-16T23:42:27Z" });
  const options = { required: [path], scope: R.prRunScope(pr({ number: 1896, head })) };
  for (const runs of [[cancelled, green], [green, cancelled]]) {
    assert.equal(R.ciState(runs, [], options).state, R.SUCCESS);
  }
});

test("CI duplicate cancellation #1965: a lone cancellation or timeout still fails", () => {
  const path = R.ANCHOR_WORKFLOW;
  const cancelled = run(path, "cancelled", 9, "completed", { run_attempt: 2 });
  const green = run(path, "success", 8);
  const scope = R.prRunScope(pr());
  for (const candidates of [[], [{ ...green, workflow_id: "other" }], [{ ...green, head_sha: OLD }],
    [{ ...green, event: "workflow_dispatch" }], [{ ...green, head_repository: { full_name: "fork/modelplan" } }],
    [{ ...green, conclusion: "action_required" }], [{ ...green, id: cancelled.id, run_attempt: 1 }]]) {
    const result = R.ciState([cancelled, ...candidates], [], { scope });
    assert.equal(result.state, R.FAILURE);
    assert.match(result.why, /cancelled upstream/);
  }
  assert.match(R.ciState([{ ...cancelled, conclusion: "timed_out" }]).why, /timed_out/);
});

test("CI duplicate cancellation #1965: a failed sibling still fails", () => {
  const path = R.ANCHOR_WORKFLOW;
  const failed = run(path, "failure", 2);
  const cancelled = run(path, "cancelled", 4);
  const manual = run(path, "success", 3, "completed", { event: "workflow_dispatch", pull_requests: [] });
  const scope = R.prRunScope(pr());
  for (const runs of [[run(path, "success", 1), failed, cancelled], [failed, manual, cancelled], [cancelled, manual, failed]]) {
    const result = R.ciState(runs, [], { scope });
    assert.equal(result.state, R.FAILURE);
    assert.match(result.why, /ci\.yml failure/);
  }
});

test("CI duplicate cancellation #1965: an in-progress sibling keeps the head pending", () => {
  const path = R.ANCHOR_WORKFLOW;
  const running = run(path, null, 1, "in_progress");
  const manual = run(path, "success", 2, "completed", { event: "workflow_dispatch", pull_requests: [] });
  const cancelled = run(path, "cancelled", 3);
  for (const runs of [[running, cancelled], [running, manual, cancelled]]) {
    const result = R.ciState(runs, [], { scope: R.prRunScope(pr()) });
    assert.equal(result.state, R.PENDING);
    assert.equal(result.checksInProgress, true);
  }
});

test("D243: evidence lines are read exactly as before but only reported; G3 mentions no longer force a Scenarios line", () => {
  const docs = [file("docs/evidence.md")];
  const ledger = (body, extra = {}) => pr({ title: "Fix G3-07", body, ...extra });
  const mark = (id, sha = H) => `VERIFIED: ${id} @ ${sha} evidence=artifacts/run-1`;
  const ev = (o) => { const r = evalPr(o); assert.equal(r.state, R.SUCCESS, "evidence never blocks"); return advisory(r); };
  assert.equal(ev({ p: ledger("Details"), files: docs }), R.SUCCESS, "G13 cut: a G3 mention needs no Scenarios line");
  assert.equal(ev({ p: ledger("Scenarios: D-01, V-03"), files: docs }), R.PENDING);
  assert.equal(ev({ p: ledger("Scenarios: D-01"), files: docs, comments: [comment(mark("D-01"), {login:"other", id:1})] }), R.PENDING);
  assert.equal(ev({ p: ledger("Scenarios: D-01"), files: docs, comments: [comment(mark("D-01", OLD))] }), R.PENDING);
  assert.equal(ev({ p: ledger("Scenarios: D-01"), files: docs, reviews: [review(mark("D-01"))] }), R.PENDING);
  assert.equal(ev({ p: ledger("Scenarios: D-01, V-03"), files: docs, comments: [comment(mark("D-01")), comment(mark("V-03"))] }), R.SUCCESS);
  assert.equal(ev({ p: pr({title:"Ordinary fix", body:""}), files: docs }), R.SUCCESS);
  assert.equal(ev({ p: pr({title:"Ordinary", body:"Scenarios: D-01", head:{sha:H, ref:"fix/g3-12", repo:{full_name:"modelplan/modelplan"}}}), files: docs }), R.PENDING);
  assert.equal(ev({ p: ledger("Scenarios: D-01"), files: docs, comments: [comment(`VERIFIED: D-01 @ ${H} evidence=`)] }), R.PENDING);
  assert.equal(ev({ p: ledger("Scenarios: D-01"), files: docs, comments: [comment(mark("D-01", OLD)), comment(`VERDICT-CARRY: ${OLD} -> ${H}`)], verified: () => true }), R.PENDING);
  assert.equal(ev({ p: ledger("**Scenarios:** D-01, D-01"), files: docs, comments: [comment(mark("D-01"))] }), R.SUCCESS);
  assert.equal(ev({ p: ledger("Scenarios: D-01, V-03"), files: docs, comments: [comment(mark("D-01")), comment(mark("V-03"), {login:"guanbear",id:1})] }), R.PENDING);
  assert.equal(ev({ p: ledger("Scenarios: D-01\nScenarios: V-03"), files: docs, comments: [comment(mark("D-01"))] }), R.SUCCESS, "only the first declaration counts");
  assert.equal(ev({ p: ledger("Scenarios: d-01"), files: docs }), R.PENDING, "a malformed line is reported, not failed");
  assert.equal(ev({ p: ledger("Scenarios: G3-12, V-03"), files: docs, comments: [comment(mark("V-03"))] }), R.PENDING, "ledger scenario needs its own evidence");
  assert.equal(ev({ p: ledger("Scenarios: G3-12, V-03"), files: docs, comments: [comment(mark("G3-12")), comment(mark("V-03"))] }), R.SUCCESS, "numeric scenario prefixes match verified evidence");
});

test("D243: a merge group no longer waits for each member's evidence; the member reports it", () => {
  const docs = [file("docs/evidence.md")];
  const first = evalPr({p:pr({title:"G3-01", body:"Scenarios: D-01"}), files:docs,
    comments:[comment(`VERIFIED: D-01 @ ${H} evidence=first`)]});
  const other = pr({title:"G3-02", body:"Scenarios: D-02", head:{sha:OLD, ref:"fix/g3-02", repo:{full_name:"modelplan/modelplan"}}});
  const absent = evalPr({p:other, files:docs, comments:[comment(`VERIFIED: D-02 @ ${H} evidence=wrong-head`)]});
  const valid = evalPr({p:other, files:docs, comments:[comment(`VERIFIED: D-02 @ ${OLD} evidence=second`)]});
  const step = (n, result) => ({pr:n, prResult:result, mergeProof:{ok:true}});
  const queueRuns = greenQueue;
  assert.equal(advisory(absent), R.PENDING);
  assert.equal(R.evaluateGroup({steps:[step(1, first), step(2, absent)], queueRuns}).state, R.SUCCESS);
  assert.equal(R.evaluateGroup({steps:[step(1, first), step(2, valid)], queueRuns}).state, R.SUCCESS);
});

test("D243: a malformed Scenarios line is reported, never a PR or merge-group failure", () => {
  const docs = [file("docs/evidence.md")];
  const receipt = comment(`VERIFIED: V-01 @ ${H} evidence=fixture`);
  for (const invalid of ["S6", "d-01", "V-1", "V-001"]) {
    const result = evalPr({ p: pr({title:"G3-07", body:`Scenarios: V-01, ${invalid}`}), files:docs, comments:[receipt] });
    assert.equal(result.state, R.SUCCESS, invalid);
    assert.match(result.why, /info: .*Scenarios line/, invalid);
    assert.equal(R.evaluateGroup({steps:[{pr:1, prResult:result, mergeProof:{ok:true}}], queueRuns:greenQueue}).state, R.SUCCESS, invalid);
  }
  const valid = evalPr({p:pr({title:"G3-07", body:"Scenarios: V-01 (normal entry), V-01"}), files:docs, comments:[receipt]});
  assert.equal(valid.state, R.SUCCESS);
  assert.doesNotMatch(valid.why, /info:/);
});

test("a Scenarios line reads exact-head evidence the same way; D243 reports a gap instead of holding the PR (#661)", () => {
  const docs = [file("docs/evidence.md")];
  const plain = (body) => pr({ title: "Cockpit publication", body: `Ledger: none\n${body}`, head: { sha: H, ref: "web/publication", repo: { full_name: "modelplan/modelplan" } } });
  const done = (id) => comment(`VERIFIED: ${id} @ ${H} evidence=fixture`);
  const pending = evalPr({ p: plain("Scenarios: C-09, C-10"), files: docs, comments: [done("C-09")] });
  assert.equal(pending.state, R.SUCCESS);
  assert.match(pending.why, /info: evidence pending: C-10/);
  const group = R.evaluateGroup({ steps: [{ pr: 661, prResult: pending, mergeProof: { ok: true } }], queueRuns: greenQueue });
  assert.equal(group.state, R.SUCCESS, "device evidence moved to the build gate");
  assert.equal(advisory(evalPr({ p: plain("Scenarios: C-09, C-10"), files: docs, comments: [done("C-09"), comment(`EVIDENCE-DEFERRED: C-10 @ ${H} issue=470`)] })), R.SUCCESS);
  assert.equal(advisory(evalPr({ p: plain("Scenarios: C-09"), files: docs, comments: [comment(`VERIFIED: C-09 @ ${OLD} evidence=fixture`)] })), R.PENDING, "another head proves nothing");
  assert.equal(evalPr({ p: plain("Scenarios: none"), files: docs }).state, R.SUCCESS);
  assert.equal(evalPr({ p: pr({ title: "Docs", body: "No declaration here." }), files: docs }).state, R.SUCCESS);
});

test("D21: a CI-tier scenario rides on green CI; real-Mac tiers and anything unknown are reported as missing (advisory, D243)", () => {
  const docs = [file("docs/evidence.md")];
  const tiers = R.parseTiers("# comment\nid\ttier\tneeds\nS-11\tT2\t-\nV-17\tT1P\t-\nR-01\tT0\tVF\nC-10\tT3\tCK\nD-02\tT4\tSYS\n");
  assert.deepEqual([...tiers], [["S-11", "T2"], ["V-17", "T1P"], ["R-01", "T0"], ["C-10", "T3"], ["D-02", "T4"]]);
  const plain = (line) => pr({ title: "Cockpit", body: `Ledger: none\nScenarios: ${line}` });
  const ev = (line, o = {}) => R.evaluatePr({ pr: plain(line), items: R.feed(o.comments ?? []), files: docs, runs: o.runs ?? greenCi, statuses: [], verifiedEdge: () => false, conf, tiers: o.tiers ?? tiers });

  assert.equal(advisory(ev("S-11, V-17, R-01")), R.SUCCESS, "T2 passes on green CI");
  assert.equal(ev("S-11", { runs: [run(".github/workflows/desktop.yml", "failure")] }).state, R.FAILURE, "red CI stops it");
  assert.equal(ev("S-11", { runs: [run(".github/workflows/desktop.yml", null, 1, "in_progress")] }).state, R.PENDING, "running CI is not green");
  const t3 = ev("S-11, C-10");
  assert.equal(t3.state, R.SUCCESS, "D243: missing evidence never holds the PR");
  assert.equal(advisory(t3), R.PENDING, "T3 still needs its line");
  assert.match(t3.why, /evidence pending: C-10$|evidence pending: C-10\b/);
  assert.doesNotMatch(t3.why, /S-11/);
  assert.equal(advisory(ev("D-02")), R.PENDING, "T4 too");
  assert.equal(advisory(ev("C-10", { comments: [comment(`EVIDENCE-DEFERRED: C-10 @ ${H} issue=470`)] })), R.SUCCESS);
  assert.equal(advisory(ev("C-10", { comments: [comment(`VERIFIED: C-10 @ ${H} evidence=fixture`)] })), R.SUCCESS);
  assert.equal(advisory(ev("Z-01")), R.PENDING, "a scenario missing from the table needs evidence");
  assert.equal(advisory(ev("G3-12")), R.PENDING, "a ledger row is not in the tier table");
  // D243 cut G13: a G3 mention in the title no longer makes every scenario need a line.
  const ledger = R.evaluatePr({ pr: pr({ title: "Fix G3-07", body: "Scenarios: S-11" }), items: [], files: docs, runs: greenCi, statuses: [], verifiedEdge: () => false, conf, tiers });
  assert.equal(ledger.state, R.SUCCESS);
  assert.equal(advisory(ledger), R.SUCCESS);

  // Fail closed: no readable table means every scenario needs evidence.
  const missing = R.tiersFrom(() => { throw new Error("ENOENT"); });
  assert.equal(missing.size, 0);
  assert.equal(advisory(ev("S-11", { tiers: missing })), R.PENDING);
  assert.equal(advisory(ev("S-11", { tiers: R.tiersFrom(() => "not a table\n") })), R.PENDING);

  // The shipped table, and the checkout that must bring it to the gate.
  const shipped = R.tiersFrom(() => readFileSync(join(root, R.TIER_TABLE), "utf8"));
  assert.equal(shipped.get("C-10"), "T3");
  assert.ok(shipped.size > 90);
  const sparse = /sparse-checkout: \|\n((?:\s+\S+\n)+)/.exec(readFileSync(join(root, ".github/workflows/merge-gates.yml"), "utf8"))?.[1].trim().split(/\s+/) ?? [];
  assert.ok(sparse.includes("scripts/merge-gates"), "the gate's own code");
  assert.ok(sparse.includes(dirname(R.TIER_TABLE)), "cone-mode sparse checkout takes directories, so the table's directory");
});

test("Scenarios lines: spec IDs or none; requirement IDs and free text are reported as unreadable, never failed (D243)", () => {
  const docs = [file("docs/evidence.md")];
  const plain = (line) => pr({ title: "Widget setting", body: `Ledger: none\n${line}` });
  for (const line of [
    "Scenarios: SET-9-09",
    "Scenarios: SET-9 Quota Widget controls (widget side)",
    "Scenarios: LBL-2.2-01, LBL-2.2-02",
    "Scenarios: DOCK-3.1-01, D-01",
    "Scenarios: owner test build opens the cockpit from the menu bar",
    "Scenarios: D-01 and a sentence",
    "Scenarios: G3-1007",
    "Scenarios: G3-007",
    "Scenarios: none listed",
    "Scenarios: none, D-03",
    "Scenarios:",
    "Scenarios were not changed",
  ]) {
    const result = evalPr({ p: plain(line), files: docs });
    assert.equal(result.state, R.SUCCESS, line);
    assert.match(result.why, /info: .*Scenarios line/, line);
  }
  const draft = evalPr({ p: pr({ draft: true, title: "x", body: "Scenarios: SET-9-12" }), files: docs });
  assert.equal(draft.state, R.PENDING, "a draft only waits");
  assert.match(draft.why, /^draft; info: .*Scenarios line/, "and sees the note at once");
  // Forms real PRs use: notes in brackets, semicolons, bold, none with a note.
  const shapes = {
    "Scenarios: R-08, R-09 (partial evidence); V-06, V-07": ["R-08", "R-09", "V-06", "V-07"],
    "**Scenarios:** C-13 (Effort and Breakdown slice), C-05 (live locale; web slice)": ["C-05", "C-13"],
    "Scenarios: D-12 and D-24": ["D-12", "D-24"],
    "Scenarios: G3-12, V-03": ["G3-12", "V-03"],
    "Scenarios: G3-107, C-01 (three-digit ledger row)": ["C-01", "G3-107"],
    "Scenarios: none": [],
    "**Scenarios:** None": [],
    "Scenarios: none (no new product behaviour)": [],
  };
  for (const [line, ids] of Object.entries(shapes)) {
    const parsed = R.parseScenarios(`Intro\n${line}\nScenarios: SET-9-09`);
    assert.equal(parsed.malformed, null, line);
    assert.deepEqual(parsed.ids, ids, line);
  }
  assert.equal(R.parseScenarios("no line").declared, false);
});

test("train: a member scenario missing from the train's own line is reported (#650 dropped seven; advisory since D243)", () => {
  const docs = [file("docs/evidence.md")];
  const ref = (name) => ({ sha: H, ref: name, repo: { full_name: "modelplan/modelplan" } });
  const train = pr({ title: "Quota Widget train", body: "Ledger: none\nScenarios: D-01, V-02", head: ref("b/widget-train") });
  const done = [comment(`VERIFIED: D-01 @ ${H} evidence=fixture`), comment(`VERIFIED: V-02 @ ${H} evidence=fixture`)];
  const trainPr = (members, p = train) => R.evaluatePr({ pr: p, items: R.feed(done), files: docs, runs: greenCi, statuses: [], verifiedEdge: () => false, conf, members });
  assert.equal(trainPr([{ number: 1, body: "Scenarios: D-01" }, { number: 2, body: "Scenarios: none" }, { number: 3, body: "no line" }]).state, R.SUCCESS);
  const short = trainPr([{ number: 519, body: "Scenarios: R-08, V-02" }, { number: 518, body: "Scenarios: S-01" }]);
  assert.equal(short.state, R.SUCCESS);
  assert.match(short.why, /#519: R-08/);
  assert.match(short.why, /#518: S-01/);
  const bad = trainPr([{ number: 626, body: "Scenarios: SET-9 Quota Widget controls" }]);
  assert.equal(bad.state, R.SUCCESS);
  assert.match(bad.why, /info: .*train Scenarios/, "an unreadable member line cannot be proved a subset");
  assert.match(bad.why, /#626/);
  const none = pr({ title: "Train", body: "Scenarios: none", head: ref("b/x") });
  assert.equal(advisory(trainPr([{ number: 7, body: "Scenarios: D-01" }], none)), R.PENDING);

  assert.ok(R.isTrain(train));
  assert.ok(R.isTrain(pr({ title: "Build 9 TRAIN", body: "" })));
  assert.ok(R.isTrain(pr({ title: "x", body: "", head: ref("b/widget") })));
  assert.ok(R.isTrain(pr({ title: "x", body: "## Supersedes\n\n#620" })));
  assert.ok(!R.isTrain(pr({ title: "Restrained change", body: "supersedes #1 in prose", head: ref("feature/b/x") })));
  assert.deepEqual(R.supersededPrs("Intro #1\n## Supersedes\n\n#620, #621. Also #518 (see #518).\n\n## Dependencies\n\n#646"), [518, 620, 621]);
  assert.deepEqual(R.supersededPrs("#1 only"), []);

  // Members: merged into the train branch, or an open PR whose exact head the train contains, or superseded by name.
  const inTrain = new Set(["1".repeat(40)]);
  const picked = R.trainMembers(train, {
    based: [{ number: 665, merged_at: "2026-11-07T00:00:00Z", head: { sha: "2".repeat(40) }, body: "a" }, { number: 666, merged_at: null, head: { sha: "1".repeat(40) }, body: "b" }, { number: 669, merged_at: null, head: { sha: "3".repeat(40) }, body: "c" }],
    open: [{ number: 519, head: { sha: "1".repeat(40) }, body: "d" }, { number: 700, head: { sha: "4".repeat(40) }, body: "e" }, { number: 665, head: { sha: "2".repeat(40) }, body: "a" }],
    superseded: [{ number: 620, head: { sha: "5".repeat(40) }, base: { ref: "main" }, body: "f" }, { number: 650, head: { sha: H }, body: "self" },
      { number: 523, merged_at: "2026-11-07T00:00:00Z", head: { sha: "6".repeat(40) }, base: { ref: "main" }, body: "landed under its own gate" }],
    commits: inTrain,
  });
  assert.deepEqual(picked.map((m) => m.number), [519, 620, 665, 666]);
});

const groupStep = (prResult, pr = 7) => ({ pr, prResult, mergeProof: { ok: true } });
const groupHead = (runs, options = {}) => evalPr({ runs, comments: [comment(v("merge"))], ...options });

test("2323: unreadable Git proofs leave the merge group pending", () => {
  const green = groupHead(greenCi);
  const unreadable = { ...green, state: R.PENDING, why: "carry proof temporarily unavailable", carryUnreadable: true };
  const outcome = (step) => R.evaluateGroup({ steps: [step], queueRuns: greenQueue });
  assert.equal(outcome(groupStep(unreadable)).state, R.PENDING);
  const missingTree = { ...groupStep(green), mergeProof: { ok: false, why: "merge tree unavailable", unreadable: true } };
  assert.equal(outcome(missingTree).state, R.PENDING);
  const conflict = { ...missingTree, mergeProof: { ok: false, why: "parents do not merge cleanly" } };
  assert.equal(outcome(conflict).state, R.FAILURE);
});

test("#1846: GitHub owns the re-run repo-checks result after a PR label change", () => {
  const path = ".github/workflows/repo-checks.yml";
  const older = [...greenCi, run(path, "success", 2)];
  const result = (current) => R.evaluateGroup({ steps: [groupStep(groupHead([...older, current]), 1846)], queueRuns: greenQueue });
  const running = run(path, null, 3, "in_progress", { name: "repo checks" });
  const waiting = result(running);
  assert.equal(waiting.state, R.SUCCESS);
  assert.equal(result({ ...running, status: "completed", conclusion: "success" }).state, R.SUCCESS);
  assert.equal(result({ ...running, status: "completed", conclusion: "failure", run_attempt: 2 }).state, R.SUCCESS);
});

test("#1738: a desktop dispatch on the PR head keeps the group pending while native is running", () => {
  const desktop = run(".github/workflows/desktop.yml", null, 2, "in_progress", {
    event: "workflow_dispatch", pull_requests: [], name: "desktop",
    jobs: [{ name: "cockpit-spi-tests", status: "in_progress", conclusion: null, labels: ["macos-latest"] },
      { name: "native (macos-latest) / native (macos-latest)", status: "in_progress", conclusion: null }],
  });
  const result = (r) => R.evaluateGroup({ steps: [groupStep(groupHead([...greenCi, r]), 1738)], queueRuns: greenQueue });
  const waiting = result(desktop);
  assert.equal(waiting.state, R.PENDING);
  assert.match(waiting.why, /^#1738: running: desktop: native\b/);
  const jobs = desktop.jobs.map((j) => ({ ...j, status: "completed", conclusion: "success" }));
  assert.equal(result({ ...desktop, status: "completed", conclusion: "success", jobs }).state, R.SUCCESS);
});

// A completed queue family run with its current local scope and required jobs.
function replayQueueJobs(path, extraSteps = []) {
  const entries = TRAIN_REQUIRED.filter((e) => e.workflow === path);
  const outputs = [...new Set(entries.filter((e) => e.gate !== "always").map((e) => e.gate.out))];
  return entries.map((e) => ({ name: e.label, status: "completed", conclusion: "success",
    steps: e.key === "queue-scope" || e.key === "queue-reuse" ? [...outputs.map((out) => ({ name: SCOPE_DECISION(out, true), conclusion: "success" })), ...extraSteps] : [] }));
}

async function gateReplay(check, { extraGroup = false, firstPaths = [], secondPaths = [], mainFiles = {} } = {}) {
  const { spawn } = await import("node:child_process");
  const { createServer } = await import("node:http");
  const dir = mkdtempSync(join(tmpdir(), "gate-pr-completion-"));
  const git = (...args) => G.git(dir, args).trim();
  const posts = new Map(), statuses = new Map(), requests = [], conditional = [];
  let statusId = 0;
  // #3032: heads whose change needs the Mac, with the pull request job's proof of their compile (setCompiled).
  const compiled = new Map(), proofRun = (id) => [...compiled].find(([, run]) => run === id)?.[0];
  let reply, failOnce, holdWrite, releases = () => ({ nodes: [], pageInfo: { hasPreviousPage: false } });
  // GitHub's answer about all open PRs and the subjects' heads (waiting.mjs readPulls). setPulls(null) refuses it, a function changes it.
  const state = {};
  let listed = [];
  const gateNode = (sha) => ({ oid: sha, status: statuses.has(sha) ? { context: { state: statuses.get(sha).state.toUpperCase() } } : null });
  const pullNode = (p) => p && ({ number: p.number, state: p.merged_at ? "MERGED" : p.state.toUpperCase(), isDraft: Boolean(p.draft), headRefOid: p.head.sha,
    updatedAt: "2026-11-04T10:00:05Z", isInMergeQueue: false, autoMergeRequest: p.auto_merge ? { enabledAt: "now" } : null,
    labels: { nodes: p.labels ?? [] }, commits: { nodes: [{ commit: gateNode(p.head.sha) }] } });
  const pullsReply = ({ query, variables }) => {
    const open = listed.filter((p) => p.state === "open").map(pullNode), from = Number(variables.cursor ?? 0), to = from + 100;
    return { data: { repository: { pullRequests: { totalCount: open.length, nodes: open.slice(from, to), pageInfo: { hasNextPage: open.length > to, endCursor: String(to) } },
      ...Object.fromEntries([...query.matchAll(/(h\d+): object\(oid: "([0-9a-f]{40})"\)/g)].map(([, alias, sha]) => [alias, gateNode(sha)])),
      ...Object.fromEntries([...query.matchAll(/(p\d+): pullRequest\(number: (\d+)\)/g)].map(([, alias, n]) => [alias, pullNode(listed.find((p) => p.number === Number(n)))])) } } };
  };
  // GitHub's counts for the pending heads (waiting.mjs lostPending): { sha: { runs, others } }, by default all finished. Unset: no answer.
  const checksReply = ({ query }) => ({ data: { repository: Object.fromEntries([...query.matchAll(/(c\d+): object\(oid: "([0-9a-f]{40})"\)/g)].map(([, alias, sha]) => {
    const { runs = { SUCCESS: 23, SKIPPED: 77 }, others = { SUCCESS: 1 } } = state.checks[sha] ?? {}, gate = statuses.get(sha);
    const all = { ...others, ...(gate && { [gate.state.toUpperCase()]: (others[gate.state.toUpperCase()] ?? 0) + 1 }) };
    const counts = (of) => Object.entries(of).map(([name, count]) => ({ state: name, count }));
    return [alias, { status: { context: gate ? { state: gate.state.toUpperCase(), createdAt: gate.created_at ?? new Date().toISOString() } : null },
      statusCheckRollup: { contexts: { checkRunCountsByState: counts(runs), statusContextCountsByState: counts(all) } } }];
  })) } });
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const path = url.pathname.replace(/^\/repos\/modelplan\/modelplan/, "");
    requests.push(path);
    if (req.method === "POST" && path.startsWith("/statuses/")) {
      let body = "";
      for await (const chunk of req) body += chunk;
      const sha = path.split("/").at(-1);
      const status = { ...JSON.parse(body), id: ++statusId, creator: { login: "modelplan-gates[bot]", id: 364911924 } };
      // A write that is never answered: "applied" takes effect all the same, "lost" does not.
      const unanswered = holdWrite?.(sha, status);
      if (unanswered === "lost") return;
      posts.set(sha, status.state);
      statuses.set(sha, status);
      if (unanswered) return;
    }
    let query = "";
    if (path === "/graphql") {
      for await (const chunk of req) query += chunk;
    }
    if (failOnce?.(path)) { res.writeHead(502); res.end(); return; }
    // The release history is answered here, so a test that replaces /graphql for review threads need not know it.
    let data = req.method === "POST" && path.startsWith("/statuses/") ? {}
      : path.endsWith("/statuses") ? [statuses.get(path.split("/")[2])].filter(Boolean)
      : query.includes("query Pulls") && !Object.hasOwn(state, "pulls") ? pullsReply(JSON.parse(query))
      : query.includes("query Pulls") ? state.pulls && { data: state.pulls(pullsReply(JSON.parse(query)).data) }
      : state.checks && query.includes("query PendingChecks") ? checksReply(JSON.parse(query))
      : query.includes("query Releases") ? { data: { repository: { pullRequest: { releases: releases() } } } }
        : await reply(path, url.searchParams, req);
    if (path.endsWith("/status") && Array.isArray(data?.statuses)) {
      data = { ...data, statuses: data.statuses.map(({ creator, ...status }) => status) };
    }
    const [, shaPath, plural] = /^\/commits\/([0-9a-f]{40})\/status(es)?$/.exec(path) ?? [];
    if (compiled.has(shaPath)) {
      const proof = { context: "mac-compile", state: "success" };
      if (!plural) data = { ...data, statuses: [...(data?.statuses ?? []), proof] };
      else data = [...data, { ...proof, creator: { login: "github-actions[bot]", id: 41898282 }, target_url: `https://github.com/modelplan/modelplan/actions/runs/${compiled.get(shaPath)}` }];
    }
    if (path === "/actions/workflows/mac-compile.yml/runs" && url.searchParams.has("status")) data = { workflow_runs: [] };
    const proven = proofRun(Number(/^\/actions\/runs\/(\d+)$/.exec(path)?.[1]));
    if (proven) data = run(R.MAC_PR_WORKFLOW, "success", compiled.get(proven), "completed", { head_sha: proven, repository: { full_name: "modelplan/modelplan" } });
    const etag = '"' + createHash("sha256").update(JSON.stringify(data ?? null)).digest("hex") + '"';
    const matched = data != null && data !== "rate limit" && req.headers["if-none-match"] === etag;
    if (req.headers["if-none-match"]) conditional.push({ path, matched });
    if (state.hasNextPage?.(path, url.searchParams)) {
      url.searchParams.set("page", Number(url.searchParams.get("page") ?? 1) + 1);
      res.setHeader("link", `<http://127.0.0.1:${server.address().port}${url.pathname}${url.search}>; rel="next"`);
    }
    res.writeHead(matched ? 304 : data === "rate limit" ? 429 : data == null ? 404 : 200,
      { "content-type": "application/json", etag });
    res.end(JSON.stringify(data ?? {}));
  });
  try {
    git("init", "-q", "-b", "main");
    git("config", "user.email", "test@example.test");
    git("config", "user.name", "Gate test");
    git("remote", "add", "origin", ".");
    for (const [path, content] of Object.entries(mainFiles)) {
      mkdirSync(join(dir, dirname(path)), { recursive: true });
      writeFileSync(join(dir, path), content);
      git("add", path);
    }
    const tree = git("write-tree");
    const commit = (name, ...parents) => git("commit-tree", tree, "-m", name, ...parents.flatMap((p) => ["-p", p]));
    const base = commit("main");
    git("update-ref", "refs/heads/main", base);
    git("update-ref", "refs/remotes/origin/main", base);
    const addPaths = (paths) => {
      for (const path of paths) {
        mkdirSync(join(dir, dirname(path)), { recursive: true });
        writeFileSync(join(dir, path), "scope evidence fixture\n");
        git("add", path);
      }
      return git("write-tree");
    };
    const firstTree = addPaths(firstPaths);
    const first = git("commit-tree", firstTree, "-m", "PR 7", "-p", base);
    git("read-tree", tree);
    const second = git("commit-tree", addPaths(secondPaths), "-m", "PR 8", "-p", base), other = commit("PR 9", base);
    const group = git("commit-tree", firstTree, "-m", "group 7", "-p", base, "-p", first);
    const descendant = git("commit-tree", addPaths(firstPaths), "-m", "group 8", "-p", group, "-p", second);
    const unrelated = commit("group 9", base, other);
    const branch = (n, parent) => `gh-readonly-queue/main/pr-${n}-${parent}`;
    const refs = [[7, group, base], [8, descendant, group], [9, unrelated, base]]
      .map(([n, sha, parent]) => ({ ref: "refs/heads/" + branch(n, parent), object: { sha } }));
    const pulls = [first, second, other].map((sha, i) => pr({ number: 7 + i,
      base: { ...pr().base, sha: base }, head: { ...pr().head, sha, ref: `feature/${7 + i}` } }));
    if (extraGroup) {
      const sha = commit("PR 10", base);
      refs.push({ ref: "refs/heads/" + branch(10, base), object: { sha: commit("group 10", base, sha) } });
      pulls.push(pr({ number: 10, base: { ...pr().base, sha: base }, head: { ...pr().head, sha, ref: "feature/10" } }));
    }
    listed = pulls;
    const queueRuns = new Map(refs.map(({ ref, object: { sha } }, i) => [
      sha, R.QUEUE_WORKFLOWS.map((path, j) => qrun(path, "success", 100 * (i + 1) + j, "completed", { head_sha: sha, head_branch: ref.slice(11) })),
    ]));
    let eventRun, active = refs, override;
    reply = async (path, query, req) => {
      const injected = await override?.(path, query, req);
      if (injected !== undefined) return injected;
      if (path === "/rate_limit") return { resources: { core: { remaining: 5000 } } };
      if (path === "/stacks") return [];
      if (path === "/actions/workflows/merge-gates.yml/runs") return { workflow_runs: [] };
      if (path === "/git/matching-refs/heads/gh-readonly-queue/main/") return active;
      if (path === "/actions/runs") {
        const sha = query.get("head_sha");
        const pull = pulls.find((p) => p.head.sha === sha);
        const mac = compiled.has(sha) && run(R.MAC_PR_WORKFLOW, "success", compiled.get(sha), "completed", {
          head_sha: sha, run_attempt: 1, display_title: `mac pr #${pull?.number} @ ${sha}`,
        });
        return { workflow_runs: queueRuns.get(sha) ?? (!pull ? [] : [
          run(R.ANCHOR_WORKFLOW, "success", pull.number, "completed", { head_sha: sha, pull_requests: [{ number: pull.number }] }),
          ...(sha === first && eventRun.event !== "merge_group" ? [eventRun] : []),
          ...(mac ? [mac] : []),
        ]) };
      }
      const compiledHead = proofRun(Number(/^\/actions\/runs\/(\d+)\/attempts\/1\/jobs$/.exec(path)?.[1]));
      if (compiledHead) return { total_count: 1, jobs: [{
        id: 1, run_id: compiled.get(compiledHead), head_sha: compiledHead, name: "mac / build",
        status: "completed", conclusion: "success", run_attempt: 1,
        steps: [{ name: `Mac comparison base main:${base}`, conclusion: "success" }],
      }] };
      if (/^\/actions\/runs\/\d+\/jobs$/.test(path)) {
        const id = Number(path.split("/")[3]);
        const queueRun = [...queueRuns.values()].flat().find((r) => r.id === id);
        if (queueRun) return { jobs: replayQueueJobs(queueRun.path, [{ name: R.GUI_NOT_NEEDED_STEP, conclusion: "success" }]) };
        const jobs = [eventRun.id === id
          ? { name: "native", conclusion: eventRun.conclusion }
          : { name: "native (macos-15) / native (macos-15)", conclusion: "success" }];
        return { jobs: jobs.map((job) => ({ ...job, status: "completed" })) };
      }
      const [, kind, key, suffix] = path.split("/");
      if (kind === "commits") {
        if (suffix === "status") return { statuses: [] };
        if (suffix === "check-runs") return { check_runs: [] };
        if (suffix === "pulls") return pulls.filter((p) => p.merged_at ? [p.head.sha, p.merge_commit_sha].includes(key) : p.state === "open" && p.head.sha === key);
        if (!suffix) return { commit: { verification: { verified: true } } };
      }
      if (kind === "pulls" && !key) return query.get("state") === "open" ? pulls.filter((p) => p.state === "open") : pulls;
      if (kind === "pulls" && !suffix) return pulls.find((p) => p.number === Number(key));
      if (kind === "issues" && suffix === "comments") {
        const pull = pulls.find((p) => p.number === Number(key));
        return [{ ...comment(v("merge", pull.head.sha)), created_at: "2026-11-04T00:00:00Z" }];
      }
      if (kind === "compare" && query.get("per_page") === "1" && pulls.some((p) => key === `${base}...${p.head.sha}`)) {
        return { files: [file("scripts/tool.mjs")] };
      }
      if (kind === "pulls" && ["reviews", "comments"].includes(suffix)) return [];
      if (path === "/graphql") return { data: { repository: { pullRequest: { reviewThreads: { totalCount: 0, nodes: [], pageInfo: { hasNextPage: false } } } } } };
    };
    await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
    const replay = async (wr = headRun, name = "workflow_run", inputs, evaluationFile, extraEnv, commentOn = 7) => {
      eventRun = wr;
      posts.clear();
      requests.length = 0;
      conditional.length = 0;
      const ev = join(dir, "event.json");
      writeFileSync(ev, JSON.stringify(name === "workflow_dispatch" ? { inputs }
        : { action: "completed", workflow_run: wr, issue: { pull_request: {}, number: commentOn }, ...(name === "issue_comment" ? inputs : {}) }));
      const result = await new Promise((ok, fail) => {
        const child = spawn(process.execPath, [join(root, "scripts/merge-gates/evaluate.mjs")], {
          cwd: dir, timeout: 20_000, env: { PATH: process.env.PATH, LOCAL_REVIEW_SCOPE: "sensitive", QUEUE_MAC_MODE: "legacy",
            GITHUB_EVENT_NAME: name, GITHUB_EVENT_PATH: ev, GITHUB_REPOSITORY: "modelplan/modelplan",
            GITHUB_TOKEN: "test-gate-token", GATE_TOKEN_SOURCE: "app", GITHUB_API_URL: "http://127.0.0.1:" + server.address().port,
            ...(evaluationFile && { GATE_PR_EVALUATIONS_FILE: evaluationFile, GITHUB_RUN_ID: "99", GITHUB_STEP_SUMMARY: join(dir, "summary.md") }),
            ...extraEnv },
        });
        let out = "";
        child.stdout.on("data", (d) => { out += d; });
        child.stderr.on("data", (d) => { out += d; });
        child.on("error", fail);
        child.on("close", (code) => ok({ code, out }));
      });
      return result;
    };
    const headRun = run(R.ANCHOR_WORKFLOW, "success", 20, "completed", { head_sha: first, head_branch: "feature/7" });
    const repoChecksRun = run(R.DATA_SYNC.repoChecks, "success", 21, "completed", { head_sha: first, head_branch: "feature/7" });
    await check({ replay, headRun, repoChecksRun, posts, statuses, requests, conditional, pulls, refs, group, descendant, unrelated, base, first, second, other, dir, commit, git,
      summary: join(dir, "summary.md"),
      evaluationFile: join(dir, "last-evaluated.json"),
      setRefs: (next) => { active = next; }, intercept: (next) => { override = next; },
      setCompiled: (...shas) => { for (const sha of shas) compiled.set(sha, 9000 + compiled.size); },
      setReleases: (next) => { releases = next; }, setFailOnce: (next) => { failOnce = next; },
      setHasNextPage: (next) => { state.hasNextPage = next; },
      setPulls: (next) => { state.pulls = next; }, setChecks: (next) => { state.checks = next; }, setHoldWrite: (next) => { holdWrite = next; } });
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

async function replayProducerScope(firstPaths, expected, { reason, skipLinux = false, fastPath = false, shared = false } = {}) {
  const fuzz = ".github/workflows/transport-fuzz.yml";
  const fuzzId = 100 + R.QUEUE_WORKFLOWS.indexOf(fuzz);
  await gateReplay(async ({ replay, statuses, posts, intercept, requests, setRefs, group, refs }) => {
    setRefs([refs[0]]);
    const runs = R.QUEUE_WORKFLOWS.map((path, i) => qrun(path, "success", 100 + i, "completed", {
      head_sha: group, head_branch: refs[0].ref.slice("refs/heads/".length), run_attempt: 1,
    }));
    const groupChecks = `/commits/${group}/check-runs`;
    intercept((path, query) => {
      if (path === "/actions/runs" && query.get("head_sha") === group) return { workflow_runs: runs };
      const id = Number(/^\/actions\/runs\/(\d+)\/attempts\/1\/jobs$/.exec(path)?.[1]);
      const workflow = R.QUEUE_WORKFLOWS[id - 100];
      if (!workflow) return;
      let jobs = replayQueueJobs(workflow);
      if (workflow === fuzz && skipLinux) {
        jobs.find((job) => job.name === "queue-scope").steps = [
          { name: SCOPE_DECISION("run", false), conclusion: "success" },
        ];
        jobs.find((job) => job.name === "linux").conclusion = "skipped";
        jobs.push({ name: "transport-fuzz result", status: "completed", conclusion: "success" });
      }
      if (shared) {
        jobs = jobs.filter((job) => !["queue-scope", "queue-reuse"].includes(job.name));
        if (!jobs.length) jobs.push({ name: "mac-tail", status: "completed", conclusion: "skipped" });
        if (workflow === R.ANCHOR_WORKFLOW) {
          const steps = [{ name: SHARED_SCOPE_SHA(group), conclusion: "success" }];
          for (const [family, outputs] of Object.entries(SHARED_SCOPE_OUTPUTS)) for (const out of outputs) {
            const inScope = out !== "gui" && (family !== fuzz || !skipLinux);
            steps.push({ name: SHARED_SCOPE_DECISION(family, out, inScope), conclusion: "success" });
          }
          jobs.push({ name: SHARED_SCOPE_JOB, steps, status: "completed", conclusion: "success", labels: ["ubuntu-latest"] });
        }
      }
      jobs = jobs.flatMap((job) => {
        if (job.name === "webkit-shard") return WEBKIT_SHARDS.map((n) => ({ ...job, name: `webkit-shard / ${n}` }));
        if (job.name === "transport (ubuntu-latest)") return [{ ...job, name: `${job.name} / transport` }];
        if (job.name === "sequences (ubuntu-latest)") return [{ ...job, name: `${job.name} / sequences` }];
        return [job];
      });
      return { jobs: jobs.map((job, i) => ({ ...job, id: id * 100 + i, run_id: id, head_sha: group, run_attempt: 1 })) };
    });
    const result = await replay(undefined, "workflow_dispatch", { group_sha: group }, undefined, { QUEUE_MAC_MODE: "train" });
    assert.equal(result.code, 0, result.out);
    assert.equal(posts.get(group), expected, result.out);
    assert.ok(requests.includes(`/actions/runs/${fuzzId}/attempts/1/jobs`), result.out);
    assert.equal(requests.includes(groupChecks), !fastPath, "the fast path skips the check-runs request");
    if (reason) assert.match(statuses.get(group).description, reason);
  }, { firstPaths });
}

test("a modified producer reporting false scope for a watched path is rejected", async (t) => {
  const watchedPath = "scripts/test-transport-fuzz.sh";
  const reason = /transport-fuzz.*run=false/;
  await t.test("a direct producer workflow change in the local layout", async () => {
    await replayProducerScope([".github/workflows/transport-fuzz.yml", watchedPath], R.FAILURE, { reason, skipLinux: true });
  });
  await t.test("a reusable workflow change in the shared layout cannot suppress producer work", async () => {
    await replayProducerScope([".github/workflows/mac-tail.yml", watchedPath], R.FAILURE, { reason, skipLinux: true, shared: true });
  });
});

async function replayNativeSmokeRetry({ stacked = false } = {}) {
  await gateReplay(async ({ replay, posts, statuses, intercept, group, descendant, refs, setRefs }) => {
    const target = stacked ? descendant : group;
    const ref = refs[stacked ? 1 : 0];
    setRefs([ref]);
    const now = new Date().toISOString();
    const runs = Object.keys(SHARED_SCOPE_OUTPUTS).map((path, i) => qrun(path, "success", 600 + i, "completed", {
      head_sha: target, head_branch: ref.ref.slice(11), created_at: now, updated_at: now, run_attempt: 1,
    }));
    const desktop = runs.find((run) => run.path === R.DESKTOP_WORKFLOW);
    desktop.conclusion = "cancelled";
    let annotations = [], linuxScope = "success";
    intercept((path, query) => {
      if (path === "/actions/runs" && query.get("head_sha") === target) return { workflow_runs: runs };
      const id = Number(/^\/actions\/runs\/(\d+)\/attempts\/\d+\/jobs$/.exec(path)?.[1]);
      const run = runs.find((run) => run.id === id);
      if (run) {
        const jobs = replayQueueJobs(run.path).flatMap((job) => {
          if (job.name === "webkit-shard") return WEBKIT_SHARDS.map((n) => ({ ...job, name: `webkit-shard / ${n}` }));
          if (job.name === "transport (ubuntu-latest)") return [{ ...job, name: `${job.name} / transport` }];
          if (job.name === "sequences (ubuntu-latest)") return [{ ...job, name: `${job.name} / sequences` }];
          return [job];
        });
        return { jobs: jobs.map((job, i) => ({
          ...job, id: run.id * 100 + i, run_id: run.id, run_attempt: run.run_attempt, head_sha: target,
          ...(job.name === "native-smoke" && { id: 1000 + run.run_attempt, conclusion: desktop.conclusion, labels: ["macos-15"] }),
          ...(run.path.endsWith("/u14-macos.yml") && job.name === "queue-scope" && { conclusion: linuxScope }),
        })) };
      }
      if (path === `/check-runs/${1000 + desktop.run_attempt}/annotations`) return annotations;
      if (path === "/issues") return [];
    });
    const check = async (state, reason) => {
      const result = await replay(undefined, "workflow_dispatch", { group_sha: target }, undefined, { QUEUE_MAC_MODE: "train" });
      assert.equal(result.code, 0, result.out);
      assert.equal(posts.get(target), state, result.out);
      assert.match(statuses.get(target).description, reason);
    };
    await check(R.FAILURE, /desktop run cancelled/);
    annotations = [{ message: NOT_ACQUIRED }];
    await check(R.PENDING, /waiting for a hosted Mac/);
    linuxScope = "failure";
    await check(R.FAILURE, /u14-macos/);
    linuxScope = "success";
    desktop.run_attempt = 2;
    await check(R.FAILURE, /attempt limit reached/);
    desktop.conclusion = "success";
    await check(R.SUCCESS, /gates pass/);
  }, stacked ? { firstPaths: ["scripts/ci-ok/final.mjs"], secondPaths: ["desktop/native/Sources/PulseAppServices/Presence.swift"] } : {});
}

test("#2451: a confirmed native smoke acquisition miss waits for one retry", () => replayNativeSmokeRetry());
test("#2451: a desktop change queued behind a gate producer waits for its native smoke retry", () => replayNativeSmokeRetry({ stacked: true }));

test("queue entry touching only scripts/ci-ok/final.mjs passes when all producers run", async () => {
  for (const shared of [false, true]) {
    await replayProducerScope(["scripts/ci-ok/final.mjs"], R.SUCCESS, { shared });
  }
});

test("each restored producer can release a pending gate by finishing last", async (t) => {
  const gates = readFileSync(join(root, ".github/workflows/merge-gates.yml"), "utf8");
  const listed = /^    workflows:\n((?:      - .+\n)+)/m.exec(gates)[1];
  const actions = /^    types: \[(.+)\]$/m.exec(gates.slice(gates.indexOf("  workflow_run:")))[1].split(/,\s*/);
  const condition = /^    if: >-\n((?:      .*\n)+)/m.exec(gates)[1].trim().slice(3, -2);
  const jobIf = new Function("github", "contains", "fromJSON", "startsWith", "needs = { decide: { outputs: {} } }", "cancelled = () => false", `return (${condition});`);
  const wakes = (action, workflow_run) => listed.includes(`      - ${workflow_run.name}\n`) && actions.includes(action)
    && jobIf({ event_name: "workflow_run", event: { action, workflow_run } },
      (values, value) => values.includes(value), JSON.parse, (str, prefix) => (str ?? "").startsWith(prefix));
  // Completion names and IDs recorded on PR #2429. Replay each as the last producer on a queue head.
  for (const [file, name, id] of [
    ["u11a-aggregate.yml", "U11a aggregation", 50583816309],
    ["u14-harness.yml", "U14 harness", 50583816259],
    ["transport-fuzz.yml", "Transport fuzz", 50583816262],
  ]) {
    await t.test(name, () => gateReplay(async ({ replay, posts, intercept, setRefs, group, refs }) => {
      setRefs([refs[0]]);
      const path = `.github/workflows/${file}`;
      const completed = qrun(path, "success", id, "completed", { name, head_sha: group, head_branch: refs[0].ref.slice(11) });
      const draft = { ...completed, event: "pull_request", conclusion: "skipped",
        display_title: "Ready-only CI deferred: draft PR (no ready proof)" };
      assert.equal(wakes("completed", draft), false);
      assert.equal(wakes("requested", completed), false);
      assert.equal(wakes("completed", { ...completed, event: "pull_request", display_title: "Ready-only CI: ready PR" }), true);

      const runs = R.QUEUE_WORKFLOWS.map((workflow, i) => qrun(workflow, "success", 100 + i, "completed",
        { head_sha: group, head_branch: completed.head_branch }));
      let last = { ...completed, status: "in_progress", conclusion: null };
      intercept((api, query) => {
        if (api === `/actions/runs/${id}/jobs`) return { jobs: last.status === "completed" ? replayQueueJobs(path) : [] };
        if (api === "/actions/runs" && query.get("head_sha") === group)
          return { workflow_runs: [...runs.filter(run => run.path !== path), last] };
      });
      const pending = await replay(runs.find(run => run.path !== path));
      assert.equal(pending.code, 0, pending.out);
      assert.equal(posts.get(group), R.PENDING, pending.out);

      last = completed;
      assert.equal(wakes("completed", last), true);
      const green = await replay(last);
      assert.equal(green.code, 0, green.out);
      assert.equal(posts.get(group), R.SUCCESS, green.out);
    }));
  }
});

test("#3884 an ordinary PR needs Linux even on the simplified native path", async () => {
  for (const shared of [false, true]) {
    await replayProducerScope(["docs/unwatched.md"], R.SUCCESS, { shared, fastPath: true });
    await replayProducerScope(["docs/unwatched.md"], R.FAILURE, { shared, fastPath: true, skipLinux: true });
  }
});

function apiReport(output) {
  return JSON.parse(output.trimEnd().split("\n").findLast((line) => line.startsWith('{"apiBudget":')));
}

test("2311: API counts include retries, pagination and conditional responses", async (t) => {
  const next = "https://api.github.com/repos/modelplan/modelplan/pulls/7/reviews?page=2";
  const responses = [
    new Response(null, { status: 429, headers: { "retry-after": "0" } }),
    Response.json([1], { headers: { link: `<${next}>; rel="next"` } }),
    Response.json([2]),
    new Response(null, { status: 304 }),
  ];
  const fetch = t.mock.method(globalThis, "fetch", async () => responses.shift());
  const requestCounts = new Map();
  const gh = client({ repo: "modelplan/modelplan", requestCounts });
  assert.deepEqual(await gh.all("/pulls/7/reviews"), [1, 2]);
  assert.deepEqual(await gh.revalidate("/issues/7/comments", '"prior"'), { unchanged: true });
  assert.equal(fetch.mock.callCount(), 4);
  assert.deepEqual(Object.fromEntries(requestCounts), { "pr-reviews": 3, "issue-comments": 1 });
});

test("CI duplicate cancellation #1965: the PR evaluator reads strict visual evidence from the selected run", async () => {
  await gateReplay(async ({ replay, posts, requests, statuses, pulls, intercept, first, group, base, setRefs }) => {
    setRefs([]);
    Object.assign(pulls[0], { labels: [{ name: "skin-split" }], merge_commit_sha: group });
    const anchor = run(R.ANCHOR_WORKFLOW, "success", 7, "completed", { head_sha: first });
    const green = run(VISUAL_WORKFLOW, "success", 21, "completed", { head_sha: first });
    const cancelled = { ...green, id: 22, conclusion: "cancelled" };
    const note = (title, value) => ({ title, message: JSON.stringify(value), annotation_level: "notice" });
    const report = [note(META_TITLE, { v: 1, base, head: first, subject: first, areas: {} }),
      ...SCENES.map((scene) => note(SCENE_TITLE, { v: 1, scene, size: [636, 951], pixels: 0, boxes: [] }))];
    let annotations = report.slice(0, 1), candidates = [green, cancelled];
    intercept((path, query) => {
      if (path === "/actions/runs" && query.get("head_sha") === first) return { workflow_runs: [anchor, ...candidates] };
      if (path === "/actions/runs/21/jobs") return { jobs: [{ id: 51, name: VISUAL_JOB, status: "completed", conclusion: "success" }] };
      if (path === "/check-runs/51/annotations") return annotations;
      if (path === `/commits/${group}`) return { parents: [{ sha: base }, { sha: first }] };
    });
    const check = async (state) => {
      const result = await replay();
      assert.equal(result.code, 0, result.out);
      assert.equal(posts.get(first), state, result.out);
    };
    await check(R.FAILURE);
    assert.ok(requests.includes("/check-runs/51/annotations"));
    assert.match(statuses.get(first).description, /visual/);
    annotations = report;
    await check(R.SUCCESS);
    annotations = [];   // #2524: the job records no comparison, so none is asked for
    await check(R.SUCCESS);
    candidates = [cancelled];
    await check(R.FAILURE);
  });
});

test("CI duplicate cancellation #1965: the legacy queue evaluator reads GUI evidence from the selected desktop run", async () => {
  await gateReplay(async ({ replay, posts, requests, intercept, group, refs, setRefs }) => {
    setRefs(refs.slice(0, 1));
    const runs = R.QUEUE_WORKFLOWS.map((path, i) => qrun(path, "success", 100 + i, "completed", {
      head_sha: group, head_branch: refs[0].ref.slice("refs/heads/".length),
    }));
    const green = runs.find((r) => r.path === R.DESKTOP_WORKFLOW);
    const cancelled = { ...green, id: 999, conclusion: "cancelled" };
    const jobsPath = `/actions/runs/${green.id}/jobs`;
    let steps = [{ name: R.GUI_NOT_NEEDED_STEP, conclusion: "success" }];
    intercept((path, query) => {
      if (path === "/actions/runs" && query.get("head_sha") === group) return { workflow_runs: [...runs, cancelled] };
      if (path === jobsPath) return { jobs: replayQueueJobs(R.DESKTOP_WORKFLOW, steps) };
    });
    const check = async (state) => {
      const result = await replay(undefined, "workflow_dispatch", { group_sha: group });
      assert.equal(result.code, 0, result.out);
      assert.equal(posts.get(group), state, result.out);
      assert.ok(requests.includes(jobsPath));
    };
    await check(R.SUCCESS);
    steps = [];
    await check(R.FAILURE);
  });
});

async function replaySharedQueue(firstPaths, verify) {
  await gateReplay(async ({ replay, posts, intercept, group, refs, setRefs, requests }) => {
    setRefs(refs.slice(0, 1));
    const ci = qrun(R.ANCHOR_WORKFLOW, "success", 100, "completed", {
      head_sha: group, head_branch: refs[0].ref.slice("refs/heads/".length), run_attempt: 1,
    });
    const steps = [{ name: SHARED_SCOPE_SHA(group), conclusion: "success" }];
    for (const [path, outputs] of Object.entries(SHARED_SCOPE_OUTPUTS)) for (const out of outputs) {
      steps.push({ name: SHARED_SCOPE_DECISION(path, out, !["gui", "train"].includes(out)), conclusion: "success" });
    }
    const jobs = R.QUEUE_WORKFLOWS.flatMap((path) => {
      const prefix = path === R.ANCHOR_WORKFLOW ? "" : `${path.slice(".github/workflows/".length, -4)} / `;
      const work = replayQueueJobs(path).filter((j) => !["queue-scope", "queue-reuse"].includes(j.name));
      if (!work.length) work.push({ name: "mac-tail / defer", status: "completed", conclusion: "success" });
      if (path === ".github/workflows/macos-distribution.yml") work.push({ name: "neutral-build", status: "completed", conclusion: "success", labels: ["macos-latest"] });
      return work.flatMap((j) => {
        const names = j.name === "webkit-shard" ? WEBKIT_SHARDS.map((n) => `webkit-shard / ${n}`)
          : j.name === "transport (ubuntu-latest)" ? [`${j.name} / transport`] : j.name === "sequences (ubuntu-latest)" ? [`${j.name} / sequences`] : [j.name];
        return names.map((name) => ({ ...j, name: prefix + name }));
      });
    });
    jobs.push({ name: SHARED_SCOPE_JOB, status: "completed", conclusion: "success", labels: ["ubuntu-latest"], runner_group_name: "GitHub Actions",
      head_sha: group, run_id: ci.id, run_attempt: 1, steps });
    // ci.yml publishes the result jobs alongside the reusable calls, without family prefixes.
    for (const name of Object.values(resultNames)) {
      jobs.push({ name, status: "completed", conclusion: "success" });
    }
    jobs.forEach((j, i) => Object.assign(j, { id: 1000 + i, run_id: ci.id, head_sha: group, run_attempt: 1 }));
    const endpoint = `/actions/runs/${ci.id}/attempts/1/jobs`;
    const later = { ...ci, id: 400, head_sha: refs[1].object.sha, head_branch: refs[1].ref.slice(11) };
    const coverJobs = structuredClone(jobs);
    for (const job of coverJobs) {
      job.run_id = later.id;
      job.head_sha = later.head_sha;
      if (job.name === SHARED_SCOPE_JOB) job.steps[0].name = SHARED_SCOPE_SHA(later.head_sha);
      if (job.name === "macos-distribution / mac-tail / defer") job.steps = [{ name: R.MAC_RAN_STEP, conclusion: "success" }];
    }
    const covers = [later];
    intercept((path, query) => {
      if (path === "/actions/runs" && query.get("head_sha") === group) return { workflow_runs: [ci] };
      if (path === "/actions/runs" && query.get("head_sha") === later.head_sha) return { workflow_runs: [later] };
      if (path === endpoint) return { jobs };
      if (path === "/actions/workflows/macos-distribution.yml/runs") return { workflow_runs: [] };
      if (path === "/actions/workflows/ci.yml/runs") return { workflow_runs: covers };
      if (path === `/actions/runs/${later.id}/attempts/1/jobs`) return { jobs: coverJobs };
    });
    const check = async (state, QUEUE_MAC_MODE) => {
      const result = await replay(undefined, "workflow_dispatch", { group_sha: group }, undefined, { QUEUE_MAC_MODE });
      assert.equal(result.code, 0, result.out);
      assert.equal(posts.get(group), state, result.out);
      assert.ok(requests.includes(endpoint));
    };
    await verify({ check, group, steps, jobs, requests, later, covers, coverJobs });
  }, { firstPaths });
}

test("#2296 the trusted evaluator reads one shared scope and reusable job records at the exact queue SHA", async () => {
  await replaySharedQueue([], async ({ check, group, steps, jobs, requests, later, coverJobs }) => {
    for (const mode of ["legacy", "train"]) {
      await check(R.SUCCESS, mode);
      steps[0].name = SHARED_SCOPE_SHA(OLD);
      await check(R.FAILURE, mode);
      steps[0].name = SHARED_SCOPE_SHA(group);
      const required = jobs.find((j) => j.name === "transport-fuzz / linux");
      required.conclusion = "skipped";
      await check(R.FAILURE, mode);
      required.conclusion = "success";
    }
    // #3658: the repository switched to train after this legacy group deferred its build.
    jobs.find((j) => j.name === "macos-distribution / neutral-build").conclusion = "skipped";
    jobs.find((j) => j.name === "macos-distribution / mac-tail / defer").steps = [{ name: R.MAC_COVERED_STEP, conclusion: "success" }];
    await check(R.SUCCESS, "train");
    assert.ok(requests.includes(`/actions/runs/${later.id}/attempts/1/jobs`));
    coverJobs.find((j) => j.name === "macos-distribution / neutral-build").conclusion = "failure";
    await check(R.FAILURE, "train");
  });
});

test("#3658 legacy producer changes require a verified distribution cover for a deferred build", async () => {
  await replaySharedQueue([".github/workflows/macos-distribution.yml"], async ({ check, jobs, covers, coverJobs }) => {
    jobs.find((j) => j.name === "macos-distribution / neutral-build").conclusion = "skipped";
    jobs.find((j) => j.name === "macos-distribution / mac-tail / defer").steps = [{ name: R.MAC_COVERED_STEP, conclusion: "success" }];
    await check(R.SUCCESS, "legacy");
    coverJobs.find((j) => j.name === "macos-distribution / neutral-build").conclusion = "failure";
    await check(R.FAILURE, "legacy");
    covers.length = 0;
    await check(R.FAILURE, "legacy");
  });
});

test("#2293: a duplicate cancellation cannot hide a hosted updater compile miss", async () => {
  await gateReplay(async ({ replay, posts, statuses, intercept, first, setRefs }) => {
    setRefs([]);
    const now = new Date().toISOString();
    const anchor = run(R.ANCHOR_WORKFLOW, "success", 7, "completed", { head_sha: first });
    const green = run(".github/workflows/macos-updater-compile.yml", "success", 21, "completed", { head_sha: first });
    const miss = { ...green, id: 22, conclusion: "cancelled", created_at: now, updated_at: now, run_attempt: 1 };
    const duplicate = { ...miss, id: 23 };
    let annotations = [{ message: NOT_ACQUIRED }];
    intercept((path, query) => {
      if (path === "/actions/runs" && query.get("head_sha") === first) return { workflow_runs: [anchor, duplicate, green, miss] };
      if (path === "/actions/runs/23/attempts/1/jobs") return { jobs: [] };
      if (path === `/actions/runs/22/attempts/${miss.run_attempt}/jobs`) return { jobs: [{
        id: 52, status: "completed", conclusion: "cancelled", labels: ["macos-latest"], steps: [], run_attempt: miss.run_attempt,
      }] };
      if (path === "/check-runs/52/annotations") return annotations;
      if (path === "/issues") return [];
    });
    const check = async (state, reason) => {
      const result = await replay();
      assert.equal(result.code, 0, result.out);
      assert.equal(posts.get(first), state, result.out);
      if (reason) assert.match(statuses.get(first).description, reason);
    };
    await check(R.PENDING, /waiting for a hosted Mac/);
    miss.run_attempt = HOSTED_ATTEMPTS;
    await check(R.FAILURE, /hosted Mac infrastructure.*attempt limit reached/);
    Object.assign(miss, { run_attempt: 2, status: "queued", conclusion: null });
    await check(R.PENDING, /running: macos-updater-compile/);
    Object.assign(miss, { status: "completed", conclusion: "cancelled" });
    annotations = [];
    await check(R.SUCCESS);
  });
});

test("#2293: selectRuns keeps an active retry behind a duplicate cancellation", async () => {
  const path = ".github/workflows/macos-updater-compile.yml";
  const green = run(path, "success", 21);
  const duplicate = run(path, "cancelled", 23);
  for (const status of ["queued", "in_progress", "pending", "requested", "waiting"]) {
    const retry = run(path, null, 22, status, { run_attempt: 2 });
    const select = (candidate) => R.selectRuns([green, candidate, duplicate], () => true, async () => {});
    assert.deepEqual(await select(retry), [retry], status);
    if (status !== "in_progress") assert.deepEqual(await select({ ...retry, run_attempt: 1 }), [green], status);
  }
});

test("a hosted Mac capacity miss waits and expires on the selected run beside a cancelled sibling", async () => {
  await gateReplay(async ({ replay, posts, requests, statuses, intercept, first, setRefs, summary }) => {
    setRefs([]);
    const now = new Date().toISOString();
    const anchor = run(R.ANCHOR_WORKFLOW, "success", 7, "completed", { head_sha: first });
    const miss = run(".github/workflows/mac-compile-runner-smoke.yml", "failure", 21, "completed", {
      head_sha: first, created_at: now, updated_at: now, run_attempt: 1,
    });
    const duplicate = { ...miss, id: 22, conclusion: "cancelled", run_attempt: HOSTED_ATTEMPTS };
    const incident = (id) => ({ title: `Hosted Mac retry exhausted for run ${id}`, user: { id: 41898282 } });
    let incidents = [incident(duplicate.id)];
    intercept((path, query, req) => {
      if (path === "/actions/runs" && query.get("head_sha") === first) return { workflow_runs: [anchor, miss, duplicate] };
      if (path === `/actions/runs/21/attempts/${miss.run_attempt}/jobs`) return { jobs: [{
        id: 51, status: "completed", conclusion: "cancelled", labels: ["macos-latest"], steps: [], run_attempt: miss.run_attempt,
      }] };
      if (path === `/actions/runs/22/attempts/${duplicate.run_attempt}/jobs`) return { jobs: [] };
      if (path === "/check-runs/51/annotations") return [{ message: NOT_ACQUIRED }];
      if (path === "/issues") {
        assert.equal(req.headers.authorization, "Bearer test-issues-token");
        return incidents;
      }
    });
    const check = async (state, reason) => {
      const result = await replay(undefined, undefined, undefined, undefined, {
        GATE_ISSUES_TOKEN: "test-issues-token", GITHUB_STEP_SUMMARY: summary,
      });
      assert.equal(result.code, 0, result.out);
      assert.equal(posts.get(first), state, result.out);
      assert.match(statuses.get(first).description, reason);
      assert.ok(requests.includes("/check-runs/51/annotations"));
      assert.ok(requests.includes(`/actions/runs/22/attempts/${duplicate.run_attempt}/jobs`));
      const { evaluator, hostedRetryIssues } = apiReport(result.out).apiRequests;
      assert.equal(evaluator.token, "GitHub App token");
      assert.equal(evaluator.requests.issues, undefined);
      assert.equal(evaluator.requests.checks, requests.filter((path) => /check-runs/.test(path)).length);
      const issues = requests.filter((path) => path === "/issues").length;
      assert.deepEqual(hostedRetryIssues, { token: "github.token", requests: issues ? { issues } : "unknown" });
      assert.doesNotMatch(readFileSync(summary, "utf8"), /test-(gate|issues)-token/);
    };
    await check(R.PENDING, /waiting for a hosted Mac/);
    incidents = [incident(miss.id)];
    await check(R.FAILURE, /hosted Mac infrastructure.*automatic retry stopped/);
    incidents = [];
    miss.run_attempt = HOSTED_ATTEMPTS;
    await check(R.FAILURE, /hosted Mac infrastructure.*attempt limit reached/);
  });
});

test("gate batch re-reads every PR head after a coalesced wake or partial failure", async () => {
  await gateReplay(async ({ replay, posts, base, first, second, other, headRun, intercept, setRefs }) => {
    setRefs([]);
    // The initial batch is interrupted by an unreadable PR. A later event identifies only the first head.
    intercept((path) => path === `/compare/${base}...${second}` ? null : undefined);
    const partial = await replay(headRun, "workflow_dispatch", { wake: "1" });
    assert.notEqual(partial.code, 0, partial.out);
    assert.ok(posts.has(other), "an independent head is still evaluated after the read failure");
    intercept(null);
    const result = await replay(headRun, "workflow_dispatch", { wake: "1" });
    assert.equal(result.code, 0, result.out);
    assert.deepEqual([...posts.keys()].sort(), [first, second, other].sort());
  });
});

test("2425: targeted producer and review wakes cut API reads; a lost wake is reconciled", async (t) => {
  await gateReplay(async ({ replay, posts, requests, headRun, first, second, other, setRefs }) => {
    setRefs([]);
    const batch = await replay(headRun, "workflow_dispatch", { wake: "1" });
    assert.equal(batch.code, 0, batch.out);
    const before = requests.length;
    assert.equal(posts.size, 3);
    const targeted = await replay(headRun);
    assert.equal(targeted.code, 0, targeted.out);
    const after = requests.length;
    assert.deepEqual([...posts.keys()], [first]);
    assert.ok(after < before, `${before} -> ${after}`);
    t.diagnostic(`API requests for three open PRs: batch ${before}, targeted ${after}`);
    // An untrusted event may supply a misleading PR list. Only live exact-head matches are evaluated.
    const review = await replay({ ...headRun, path: ".github/workflows/merge-gates-probe.yml", event: "pull_request_review",
      pull_requests: [{ number: 8 }] });
    assert.equal(review.code, 0, review.out);
    assert.deepEqual([...posts.keys()], [first]);
    const catchUp = await replay(headRun, "schedule", undefined, undefined, { GATE_SCHEDULE_MODE: "pr" });
    assert.equal(catchUp.code, 0, catchUp.out);
    assert.deepEqual([...posts.keys()].sort(), [first, second, other].sort());
  });
});

test("gate wake ignores a cancelled batch", async () => {
  const { main: wake } = await import("../merge-gates-wake.mjs");
  const event = { id: 9, path: ".github/workflows/merge-gates.yml", head_branch: "main", conclusion: "cancelled",
    display_title: "merge-gates batch", run_number: 10, run_attempt: 1, head_repository: { full_name: R.REPO } };
  const gh = {
    get: async () => assert.fail("cancelled batches require no API reads"),
    post: async () => assert.fail("cancelled batches do not trigger a retry"),
  };
  assert.deepEqual(await wake({ RUN_ID: "9", GITHUB_REPOSITORY: R.REPO }, { gh, event }), []);
});

// GitHub's answers for a group whose status a run wrote after the group's last CI completion (evaluate.mjs headGroupWaits).
const evaluatedGroup = (path, query, sha, status = { context: R.CONTEXT, state: R.PENDING, id: 1 }) => {
  const at = new Date().toISOString();
  if (path === `/commits/${sha}/status`) return { statuses: [{ ...status, created_at: at, target_url: "https://github.com/modelplan/modelplan/actions/runs/77" }] };
  if (path === "/actions/runs/77/jobs") return { jobs: [{ name: "gates (event)", started_at: at }] };
  if (path === "/actions/runs" && query.get("event") === "merge_group" && query.get("head_sha") === sha) return { workflow_runs: [] };
};

test("2323: scheduled recovery re-evaluates the exact green group after the budget resets", async () => {
  await gateReplay(async ({ replay, posts, statuses, intercept, setRefs, refs, group }) => {
    setRefs([refs[0]]);
    const inputs = { group_sha: group };
    const green = await replay(undefined, "workflow_dispatch", inputs);
    assert.equal(green.code, 0, green.out);
    assert.equal(posts.get(group), R.SUCCESS);

    let remaining = 0, swept = false;
    const reset = Math.ceil(Date.now() / 1000) + 600;
    intercept((path, query) => {
      const current = swept && evaluatedGroup(path, query, group, statuses.get(group));
      if (current) return current;
      if (path === "/rate_limit") return { resources: { core: { remaining, reset } } };
      if (path === `/commits/${group}/status`) return { statuses: [statuses.get(group)] };
      if (path === "/actions/runs" && query.get("head_sha") === group) {
        const head_branch = refs[0].ref.slice("refs/heads/".length);
        return { workflow_runs: R.QUEUE_WORKFLOWS.map((workflow, i) => i === 0
          ? qrun(workflow, null, 100, "in_progress", { head_sha: group, head_branch })
          : qrun(workflow, "success", 100 + i, "completed", { head_sha: group, head_branch })) };
      }
    });
    const limited = await replay(undefined, "workflow_dispatch", inputs);
    assert.equal(limited.code, 1, limited.out);
    const note = parseWakeNote(limited.out);
    assert.deepEqual(note.targets, [inputs]);
    assert.equal(note.after, reset * 1000);
    assert.equal(statuses.get(group).state, R.SUCCESS);

    const { main: wake } = await import("../merge-gates-wake.mjs");
    const run = { id: 9, path: ".github/workflows/merge-gates.yml", head_branch: "main", conclusion: "failure",
      run_attempt: 1, head_repository: { full_name: R.REPO } };
    let waited = false;
    await wake({ RUN_ID: "9", GITHUB_REPOSITORY: R.REPO }, { event: run, now: () => note.after - 1,
      wait: async () => { waited = true; },
      gh: { get: async (path) => path.includes("/jobs?") ? { jobs: [{ id: 10, name: "gates", conclusion: "failure" }] }
        : [{ message: limited.out.split("\n").find((line) => line.startsWith("::error")).split("::").at(-1) }],
      post: async () => assert.equal(waited, true, "the wake must wait for the reset") } });
    await replay(undefined, "schedule");
    assert.equal(posts.has(group), false, "the sweep respects the budget floor");

    remaining = 5000;
    const recovered = await replay(undefined, "schedule", undefined, undefined, { GATE_SCHEDULE_MODE: "sweep" });
    assert.equal(recovered.code, 0, recovered.out);
    assert.equal(posts.get(group), R.PENDING, recovered.out);
    assert.match(statuses.get(group).description, /running/);
    assert.deepEqual([...posts.keys()], [group], "the independent queue sweep never publishes PR statuses");
    swept = true;
    const prRecovery = await replay(undefined, "schedule", undefined, undefined, { GATE_SCHEDULE_MODE: "pr" });
    assert.equal(prRecovery.code, 0, prRecovery.out);
    assert.equal(posts.has(group), false, "the PR catch-up never publishes queue statuses");
    assert.ok(posts.size > 0);
  });
});

test("2331 item 5: the next sweep prioritizes a deferred group beyond the batch and preserves recovery on an unreadable queue", async () => {
  await gateReplay(async ({ replay, posts, statuses, intercept, refs }) => {
    const live = refs.map((ref) => ref.object.sha);
    const deferred = live.at(-1);
    const env = { GATE_SCHEDULE_MODE: "sweep", GATE_ISSUES_TOKEN: "workflow-token" };
    let reset = Math.floor(Date.now() / 1000), remaining = 0, unreadable = true;
    statuses.set(deferred, { state: R.PENDING, context: R.CONTEXT });
    intercept((path, query, req) => {
      if (path === "/rate_limit") return { resources: { core: { remaining, reset } } };
      if (path.startsWith("/git/matching-refs/") && unreadable) return "rate limit";
      if (path === "/actions/workflows/merge-gates.yml/runs") {
        assert.equal(req.headers.authorization, "Bearer workflow-token");
        assert.equal(query.get("status"), "failure");
        return { workflow_runs: [{ display_title: `merge-gates group ${"f".repeat(40)}` },
          { display_title: `merge-gates group ${deferred} (wake 1)` }] };
      }
      if (path === `/commits/${deferred}/status`) return { statuses: [statuses.get(deferred)] };
    });
    const limited = await replay(undefined, "workflow_dispatch", { group_sha: deferred });
    assert.equal(limited.code, 1, limited.out);
    assert.deepEqual(parseWakeNote(limited.out).targets, [{ group_sha: deferred }]);
    assert.equal(statuses.get(deferred).state, R.PENDING);

    remaining = 5000;
    reset += 3600;
    const unread = await replay(undefined, "workflow_dispatch", { queue_recovery: "start", group_sha: deferred, wake: "1" }, undefined, env);
    assert.equal(unread.code, 1, unread.out);
    assert.doesNotMatch(unread.out, /"heads":0/);
    assert.equal(posts.size, 0);
    assert.deepEqual(parseWakeNote(unread.out).targets, [{ recovery: "start" }]);

    unreadable = false;
    const recovered = await replay(undefined, "workflow_dispatch", { queue_recovery: "start", group_sha: deferred, wake: "2" }, undefined, env);
    assert.equal(recovered.code, 0, recovered.out);
    assert.deepEqual([...posts.keys()], [deferred, ...live.slice(0, -1)]);
    assert.equal(posts.get(deferred), R.SUCCESS, recovered.out);
  }, { extraGroup: true });
});

test("interrupted sweeps resume without cache and hand off PR work without publishing PR statuses", async () => {
  await gateReplay(async ({ replay, posts, intercept, refs, evaluationFile, first: prHead }) => {
    const [first, blocked, ...unvisited] = refs.map((ref) => ref.object.sha);
    const reset = Math.floor(Date.now() / 1000) + 3600;
    const env = { GATE_SCHEDULE_MODE: "sweep" };
    let failure = "rate limit";
    intercept((path, query) => {
      if (path === "/rate_limit") return { resources: { core: { remaining: 5000, reset } } };
      if (path === "/actions/workflows/merge-gates.yml/runs") return { workflow_runs: [first, blocked]
        .map((sha) => ({ display_title: `merge-gates group ${sha}` })) };
      if (path === "/actions/runs" && query.get("head_sha") === blocked && failure) {
        return failure === "rate limit" ? failure : null;
      }
    });
    const sweep = (order = "start") => {
      // A fresh runner after each failed save receives only the wake inputs.
      rmSync(evaluationFile, { force: true });
      return replay(undefined, "workflow_dispatch", { queue_recovery: order, recover_pr: true, wake: "1" }, evaluationFile, env);
    };
    const limited = await sweep();
    assert.equal(limited.code, 1, limited.out);
    assert.deepEqual([...posts.keys()], [first]);
    assert.ok(!limited.out.includes(PR_HANDOFF_NOTICE));
    const [next, batch] = parseWakeNote(limited.out).targets;
    assert.equal(next.recovery, [...unvisited, first, blocked].join("."));
    assert.deepEqual(batch, { batch: true });

    failure = "unreadable";
    const retry = await sweep(next.recovery);
    assert.equal(retry.code, 1, retry.out);
    assert.deepEqual([...posts.keys()], [...unvisited, first]);
    assert.match(retry.out, /queue recovery interrupted/);
    assert.ok(!retry.out.includes(PR_HANDOFF_NOTICE));

    failure = null;
    const recovered = await sweep(parseWakeNote(retry.out).targets[0].recovery);
    assert.equal(recovered.code, 0, recovered.out);
    assert.equal(posts.get(blocked), R.SUCCESS, recovered.out);
    assert.ok([...posts.keys()].every((sha) => refs.some((ref) => ref.object.sha === sha)), recovered.out);
    const handoff = recovered.out.split("\n").find((line) => line.includes(PR_HANDOFF_NOTICE));
    assert.deepEqual(parseWakeNote(handoff), { after: null, targets: [{ batch: true }], hop: 1 });

    const batchRun = await replay(undefined, "workflow_dispatch", { wake: "1" });
    assert.equal(batchRun.code, 0, batchRun.out);
    assert.ok(posts.has(prHead), batchRun.out);
  }, { extraGroup: true });
});

test("2331 item 5: consecutive scheduled cache misses stay within the ordinary sweep cap", async () => {
  await gateReplay(async ({ replay, posts, evaluationFile, dir, intercept }) => {
    const missingQueueCache = join(dir, "queue-recovery.json");
    intercept((path) => {
      if (path === "/rate_limit") return { resources: { core: { remaining: 5000, reset: 1 } } };
    });
    for (let tick = 0; tick < 2; tick++) {
      rmSync(evaluationFile, { force: true });
      rmSync(missingQueueCache, { force: true });
      const result = await replay(undefined, "schedule", undefined, evaluationFile,
        { GATE_SCHEDULE_MODE: "sweep", GATE_QUEUE_RECOVERY_FILE: missingQueueCache });
      assert.equal(result.code, 0, result.out);
      assert.equal(posts.size, 3, result.out);
    }
  }, { extraGroup: true });
});

test("gate batch never publishes PR evidence for a head that moved", async () => {
  await gateReplay(async ({ replay, posts, base, first, pulls, intercept, setRefs, commit }) => {
    setRefs([]);
    const movedHead = commit("Moved PR 7", base);
    let reads = 0;
    intercept((path) => {
      if (path === "/pulls/7" && ++reads === 2) pulls[0].head.sha = movedHead;
    });
    const result = await replay();
    assert.equal(result.code, 0, result.out);
    assert.equal(posts.has(first), false);
    assert.equal(posts.has(movedHead), false);
    const next = await replay(run(R.ANCHOR_WORKFLOW, "success", 123, "completed", { head_sha: movedHead, pull_requests: [{ number: 7 }] }));
    assert.equal(next.code, 0, next.out);
    assert.equal(posts.get(movedHead), "success");
    assert.equal(posts.has(first), false);
  });
});

test("macrev2-1941-1: an unlisted group keeps its pending evaluation when a PR wake is replaced", async () => {
  await gateReplay(async ({ replay, posts, headRun, setRefs, group }) => {
    // The group-creation probe can arrive before the REST ref listing reflects the new group.
    setRefs([]);
    const created = { ...headRun, id: 99, path: ".github/workflows/merge-gates-probe.yml", event: "merge_group",
      head_branch: "gh-readonly-queue/main/pr-7-fixture", head_sha: group, pull_requests: [] };
    // The two PR wakes share the drain key, the creation probe has its own, and all publishers share the queued job slot.
    const { concurrency, jobs } = gatesYaml();
    const keys = [created, headRun, { ...headRun, id: 100 }].map((wr) => gatesExpr(concurrency.group,
      { event_name: "workflow_run", run_id: wr.id, event: { workflow_run: wr } }));
    assert.deepEqual(keys, [`merge-gates-run-${created.id}`, "merge-gates-drain", "merge-gates-drain"]);
    assert.deepEqual(jobs.gates.concurrency, { group: "merge-gates-publish", queue: "max", "cancel-in-progress": false });
    const result = await replay(created);
    assert.equal(result.code, 0, result.out);
    assert.deepEqual([...posts], [[group, "success"]]);
  });
});

test("macrev2-1941-2: batches serve missing and oldest PR heads across limited budget windows", async () => {
  await gateReplay(async ({ replay, posts, statuses, headRun, intercept, setRefs, evaluationFile, first, second, other }) => {
    setRefs([]);
    writeFileSync(evaluationFile, JSON.stringify({ [first]: 200, [second]: 100 }));
    for (const [name, sha] of [["workflow_dispatch", other], ["workflow_dispatch", second], ["schedule", first], ["schedule", other]]) {
      let heads = 0;
      intercept((path) => {
        if (path.startsWith("/compare/") && ++heads > 1) return "rate limit";
        if (path === `/commits/${sha}/status` && statuses.has(sha)) return { statuses: [statuses.get(sha)] };
      });
      const before = JSON.parse(readFileSync(evaluationFile, "utf8"));
      const unchanged = statuses.has(sha);
      const result = await replay(headRun, name, { wake: "1" }, evaluationFile);
      assert.notEqual(result.code, 0, result.out);
      assert.match(result.out, /GitHub API rate limit exceeded/);
      assert.deepEqual([...posts.keys()], unchanged ? [] : [sha]);
      if (unchanged) assert.match(result.out, /"unchanged":true/);
      const times = JSON.parse(readFileSync(evaluationFile, "utf8"));
      assert.ok(times.entries[sha].at > (before.entries?.[sha]?.at ?? before[sha] ?? 0));
    }
  });
});

test("#2331 scheduled approval cannot overwrite a newer event blocking verdict on the same head", async () => {
  await gateReplay(async ({ replay, headRun, posts, statuses, pulls, first, setRefs, intercept }) => {
    setRefs([]);
    pulls.splice(1);
    let comments = [comment(v("merge", first))];
    let reads = 0;
    intercept(async (path) => {
      if (path === "/issues/7/comments") return comments;
      if (path === `/commits/${first}/status`) return { statuses: statuses.has(first) ? [statuses.get(first)] : [] };
      if (path === "/pulls/7" && ++reads === 2) {
        comments = [comment(v("block", first))];
        const event = await replay(headRun, "issue_comment");
        assert.equal(event.code, 0, event.out);
        assert.equal(posts.get(first), R.FAILURE);
      }
    });
    const scheduled = await replay(headRun, "schedule", undefined, undefined, { GATE_SCHEDULE_MODE: "pr" });
    assert.equal(scheduled.code, 0, scheduled.out);
    assert.equal(statuses.get(first).state, R.FAILURE, scheduled.out);
  });
});

test("#2331 changed or unreadable review evidence cannot publish success", async () => {
  await gateReplay(async ({ replay, headRun, posts, pulls, first, setRefs, intercept }) => {
    setRefs([]);
    pulls.splice(1);
    const approval = comment(v("merge", first));
    for (const unreadable of [false, true]) {
      let reads = 0;
      intercept((path) => {
        if (path === "/issues/7/comments") return ++reads === 1 ? [approval] : unreadable ? null : [comment(v("block", first))];
      });
      const result = await replay(headRun, "schedule");
      if (unreadable) assert.notEqual(result.code, 0, result.out);
      else assert.equal(posts.get(first), R.PENDING, result.out);
      assert.notEqual(posts.get(first), R.SUCCESS, result.out);
    }
  });
});

test("2338: five-minute event reuse yields to changed evidence and deferred work recovers", async () => {
  await gateReplay(async ({ replay, headRun, statuses, requests, conditional, pulls, base, first, setRefs, intercept, evaluationFile, summary, commit, setReleases }) => {
    setRefs([]);
    pulls.splice(1);
    let workflowRun = { ...headRun, run_attempt: 1 };
    let checkRuns = [], comments = [comment(v("merge", first))], failConditional = false, deferred = false;
    intercept((path, query, req) => {
      if (path === "/graphql") return { data: { repository: { pullRequest: { reviewThreads: {
        totalCount: 0, nodes: [], pageInfo: { hasNextPage: false },
      } } } } };
      if (path === "/pulls/7/comments") return [];
      if (path.startsWith("/contents/")) return { content: readFileSync(join(root, "desktop/native/tools/ci/gui-test-map.json")).toString("base64") };
      if (path === "/compare/" + pulls[0].base.sha + "..." + pulls[0].head.sha && deferred) return "rate limit";
      if (path === "/issues/7/comments") {
        if (failConditional && req.headers["if-none-match"]) return "rate limit";
        return comments;
      }
      if (path === "/actions/runs" && query.get("head_sha") === first) return { workflow_runs: [workflowRun] };
      if (path.endsWith("/check-runs")) return { check_runs: checkRuns };
      if (path.endsWith("/status")) return { statuses: statuses.has(pulls[0].head.sha) ? [statuses.get(pulls[0].head.sha)] : [] };
    });
    const batch = async (name = "workflow_run", wr = workflowRun, env) => {
      const result = await replay(wr, name, undefined, evaluationFile, env);
      assert.equal(result.code, 0, result.out);
      const { apiBudget, apiRequests } = apiReport(result.out);
      assert.equal(apiBudget.remaining, 5000);
      assert.equal(apiRequests.evaluator.token, "GitHub App token");
      assert.equal(Object.values(apiRequests.evaluator.requests).reduce((sum, count) => sum + count, 0), requests.length);
      assert.equal(apiRequests.evaluator.requests["issue-comments"] ?? 0, requests.filter((path) => path === "/issues/7/comments").length);
      assert.equal(apiRequests.evaluator.requests["rate-limit"], requests.filter((path) => path === "/rate_limit").length);
      assert.deepEqual(apiRequests.hostedRetryIssues, { token: "GitHub App token", requests: "unknown" });
      return result.out;
    };
    const skipped = /validated unchanged PR evidence inside event window/;
    assert.doesNotMatch(await batch(), skipped, "cold cache evaluates");
    for (let i = 0; i < 5; i++) {
      const output = await batch();
      assert.match(output, skipped, "burst reuses the first completed evaluation");
      assert.doesNotMatch(output, /"sha":.*"state":/, "no real evaluation or publication");
    }
    assert.ok(conditional.some((r) => r.path === "/issues/7/comments" && r.matched));
    const armed = await batch(undefined, undefined, { RELEASE_NOTES_MODE: "on" });
    assert.doesNotMatch(armed, skipped, "enabling release notes invalidates the cached verdict");
    assert.match(armed, /Release notes declaration missing or invalid/);
    assert.doesNotMatch(await batch(), skipped, "disabling release notes also invalidates the verdict");
    setReleases(() => releasedBy("REL_CACHE"));
    assert.doesNotMatch(await batch(), skipped, "a release with identical PR metadata invalidates cached evidence");
    assert.match(statuses.get(first).target_url, /#release-REL_CACHE$/);
    await batch(); // The run that revoked and republished a gate is not reusable.
    assert.match(await batch(), skipped, "fresh evidence for the new release may be reused");
    const saved = JSON.parse(readFileSync(evaluationFile, "utf8"));
    saved.entries[first].at = Date.now() - 4 * 60_000;
    writeFileSync(evaluationFile, JSON.stringify(saved));
    assert.match(await batch(), skipped, "an unchanged evaluation four minutes old is still reusable");
    assert.equal(JSON.parse(readFileSync(evaluationFile, "utf8")).entries[first].at, saved.entries[first].at);
    saved.entries[first].at -= 60_000;
    writeFileSync(evaluationFile, JSON.stringify(saved));
    assert.doesNotMatch(await batch(), skipped, "expired window evaluates");
    assert.match(readFileSync(summary, "utf8"), /"apiBudget":\{"remaining":5000/);

    const requiredCheck = { id: 10, name: "result", status: "completed", conclusion: "success" };
    for (const [change, checks] of [
      ["added", [requiredCheck]],
      ["changed result", [{ ...requiredCheck, conclusion: "failure" }]],
      ["removed", []],
    ]) {
      checkRuns = checks;
      assert.doesNotMatch(await batch(), skipped, `required check ${change} requires evaluation`);
      assert.ok(requests.some((path) => path.startsWith("/compare/")), "changed checks trigger a real evaluation");
      assert.match(await batch(), skipped, "the new check evidence is reusable");
    }
    workflowRun = { ...workflowRun, run_attempt: 2 };
    assert.doesNotMatch(await batch(), skipped, "a new attempt with the same result requires evaluation");
    assert.ok(requests.some((path) => path.startsWith("/compare/")));
    assert.match(await batch(), skipped, "the completed rerun can now be reused");

    const probe = { ...headRun, path: ".github/workflows/merge-gates-probe.yml" };
    pulls[0].labels = [{ name: "review:codex" }];
    assert.doesNotMatch(await batch("workflow_run", probe), skipped, "a decision label requires evaluation");
    assert.ok(requests.some((path) => path.startsWith("/compare/")));
    assert.equal(statuses.get(first).state, R.PENDING);
    assert.match(await batch("workflow_run", probe), skipped);
    pulls[0].labels = [{ name: "review:codex" }, { name: "hold" }];
    await batch("workflow_run", probe);
    assert.ok(!requests.some((path) => path.startsWith("/compare/")), "a held PR is ineligible");
    assert.equal(JSON.parse(readFileSync(evaluationFile, "utf8")).entries[first].reads, undefined);
    pulls[0].labels.pop();
    assert.doesNotMatch(await batch("workflow_run", probe), skipped, "releasing the hold requires evaluation");
    assert.ok(requests.some((path) => path.startsWith("/compare/")));
    assert.match(await batch(), skipped);
    pulls[0].labels = [];
    assert.doesNotMatch(await batch("workflow_run", probe), skipped, "removing a decision label requires evaluation");
    assert.equal(statuses.get(first).state, R.SUCCESS);
    assert.match(await batch(), skipped);

    const verdict = comments[0];
    comments = [{ ...verdict, body: v("block", first), updated_at: at() }];
    assert.doesNotMatch(await batch("issue_comment"), skipped, "editing a verdict requires evaluation");
    assert.equal(statuses.get(first).state, R.FAILURE);
    assert.match(await batch(), skipped);
    comments = [];
    assert.doesNotMatch(await batch("issue_comment"), skipped, "deleting a verdict requires evaluation");
    assert.equal(statuses.get(first).state, R.PENDING);
    assert.match(await batch(), skipped);
    failConditional = true;
    assert.doesNotMatch(await batch(), skipped, "failed validation requires evaluation");
    assert.ok(requests.filter((path) => path === "/issues/7/comments").length >= 2);
    failConditional = false;

    for (const [event, verdict, state] of [
      ["schedule", "merge", R.SUCCESS],
      ["workflow_dispatch", "block", R.FAILURE],
    ]) {
      comments = [comment(v(verdict, first))];
      deferred = true;
      const interrupted = await replay(headRun, "workflow_run", undefined, evaluationFile);
      assert.equal(interrupted.code, 1, interrupted.out);
      assert.equal(JSON.parse(readFileSync(evaluationFile, "utf8")).entries[first].reads, undefined);
      deferred = false;
      const recovered = await replay(headRun, event, { wake: "1" }, evaluationFile);
      assert.equal(recovered.code, 0, recovered.out);
      assert.doesNotMatch(recovered.out, skipped);
      assert.equal(statuses.get(first).state, state, `${event} evaluates the deferred verdict`);
    }

    pulls[0].head.sha = commit("New PR 7 head", base);
    assert.doesNotMatch(await batch("schedule"), skipped, "a new head cannot use an old entry");
    assert.ok(requests.some((path) => path.endsWith("..." + pulls[0].head.sha)));
  });
});

test("2311: 30 label completions in five minutes stay on their ten PR heads", async () => {
  const gates = readFileSync(join(root, ".github/workflows/merge-gates.yml"), "utf8");
  assert.match(gates, /^    concurrency:\n      group: merge-gates-publish\n      queue: max\n      cancel-in-progress: false\n    \S/m);
  await gateReplay(async ({ replay, pulls, base, requests, posts, setRefs, commit }) => {
    setRefs([]);
    for (let i = pulls.length; i < 10; i++) {
      const number = 7 + i;
      pulls.push(pr({ number, base: { ...pr().base, sha: base },
        head: { ...pr().head, sha: commit(`PR ${number}`, base), ref: `feature/${number}` } }));
    }
    for (let i = 0; i < 30; i++) {
      const { number, head } = pulls[i % pulls.length];
      const producer = i % 2 ? R.DATA_SYNC.repoChecks : ".github/workflows/merge-gates-probe.yml";
      const completion = run(producer, "success", 100 + i, "completed", {
        head_sha: head.sha, head_branch: head.ref, pull_requests: [{ number }],
        updated_at: new Date(Date.UTC(2026, 11, 19, 3, 15, i * 10)).toISOString(),
      });
      const result = await replay(completion);
      assert.equal(result.code, 0, result.out);
      const details = requests.filter((path) => /^\/pulls\/\d+$/.test(path));
      assert.deepEqual([...new Set(details)], [`/pulls/${number}`], "the ancestry inventory does not start a full batch");
      assert.deepEqual(requests.filter((path) => path.startsWith("/compare/")), [`/compare/${base}...${head.sha}`]);
      assert.deepEqual([...posts.keys()], [head.sha]);
    }
  });
});

test("2311: repo-checks metadata events still revalidate the current head", async () => {
  await gateReplay(async ({ replay, headRun, repoChecksRun, first, second, statuses, posts, requests, setRefs, intercept, evaluationFile }) => {
    setRefs([]);
    const comments = [comment(v("merge", first))];
    let repoChecks = repoChecksRun;
    let limit = false;
    intercept((path, query) => {
      if (limit && path === `/commits/${first}/pulls`) return "rate limit";
      if (path === "/actions/runs" && query.get("head_sha") === first) return { workflow_runs: [headRun, repoChecks] };
      if (path === "/issues/7/comments") return comments;
      if (path === "/graphql") return { data: { repository: { pullRequest: { reviewThreads: {
        totalCount: 0, nodes: [], pageInfo: { hasNextPage: false },
      } } } } };
      if (path === "/pulls/7/comments") return [];
      if (path.startsWith("/contents/")) return { content: readFileSync(join(root, "desktop/native/tools/ci/gui-test-map.json")).toString("base64") };
      if (path === `/commits/${first}/status`) return { statuses: statuses.has(first) ? [statuses.get(first)] : [] };
    });
    writeFileSync(evaluationFile, JSON.stringify({ [second]: 500 }));
    const wake = async () => {
      const result = await replay(repoChecks, "workflow_run", undefined, evaluationFile);
      assert.equal(result.code, 0, result.out);
      const details = requests.filter((path) => /^\/pulls\/\d+$/.test(path));
      assert.deepEqual([...new Set(details)], ["/pulls/7"], result.out);
      return result.out;
    };
    await wake();
    assert.equal(posts.get(first), R.SUCCESS);
    assert.match(await wake(), /validated unchanged PR evidence inside event window/);
    assert.equal(posts.size, 0);
    repoChecks = { ...repoChecksRun, id: 22, conclusion: "skipped" };
    assert.doesNotMatch(await wake(), /validated unchanged PR evidence inside event window/);
    assert.equal(posts.size, 0, "GitHub owns the repo-checks result");
    assert.equal(JSON.parse(readFileSync(evaluationFile, "utf8")).entries[second].at, 500);
    limit = true;
    const budgetLimited = await replay(repoChecks, "workflow_run", undefined, evaluationFile);
    assert.equal(budgetLimited.code, 1, budgetLimited.out);
    assert.match(budgetLimited.out, /GitHub API rate limit exceeded/);
    assert.doesNotMatch(budgetLimited.out, /wake=batch/);
  });
});

test("#2802: a rebuilt list of 300 files classifies CI files from their patches, as the request and prepare scripts do", async () => {
  await gateReplay(async ({ replay, headRun, posts, statuses, pulls, first, setRefs, intercept, setCompiled }) => {
    setRefs([]);
    setCompiled(first);
    pulls.splice(1);
    const review = { user: { ...R.REVIEWER_APP }, state: "APPROVED", commit_id: first, submitted_at: "2026-12-23T01:00:00Z", body: `REVIEWER-APP: merge @ ${first} (ghclaude)` };
    intercept((path) => {
      if (path === "/issues/7/comments") return [];
      if (path === "/pulls/7/reviews") return [review];
      if (path.startsWith("/compare/")) return { files: Array.from({ length: 300 }, (_, i) => file(`docs/${i}.md`)) };
    });
    const r = await replay(headRun, "workflow_run", undefined, undefined, { LOCAL_REVIEW_SCOPE: "off" });
    assert.equal(posts.get(first), R.SUCCESS, `${statuses.get(first)?.description}\n${r.out}`);
  }, { firstPaths: [".github/actions/x/action.yml", "scripts/mac-compile/tool.mjs", ...Array.from({ length: 300 }, (_, i) => `docs/${i}.md`)] });
});

test("#2966: a head that merged main is judged by its own files, not by the older base.sha", async () => {
  const gate = "scripts/mac-compile/tool.mjs";
  for (const [restored, state] of [[false, R.SUCCESS], [true, R.PENDING]]) await gateReplay(async ({ replay, git, dir, base, pulls, refs, setRefs, intercept, posts }) => {
    pulls.splice(1);
    const commit = (path, text, ...parents) => {
      mkdirSync(join(dir, dirname(path)), { recursive: true });
      writeFileSync(join(dir, path), text);
      git("add", path);
      return git("commit-tree", git("write-tree"), "-m", path, ...parents.flatMap((p) => ["-p", p]));
    };
    git("read-tree", base);
    const old = pulls[0].base.sha = commit(gate, "old", base);
    const main = commit(gate, "new", old);
    git("update-ref", "refs/heads/main", main);
    let head = commit("docs/a.md", "own", old, main);
    if (restored) head = commit(gate, "old", head);
    Object.assign(pulls[0], { changed_files: 136 });   // GitHub's count against the old base (#3674)
    pulls[0].head.sha = head;
    const group = git("commit-tree", `${head}^{tree}`, "-m", "group 7", "-p", main, "-p", head);
    setRefs([{ ...refs[0], object: { sha: group } }]);
    intercept((path, query) => {
      if (path === "/issues/7/comments") return [];
      if (path.startsWith("/compare/")) return { files: git("diff", "--name-only", path.slice(9)).split("\n").filter(Boolean).map((name) => file(name)) };
      if (path === "/actions/runs" && query.get("head_sha") === group) return { workflow_runs: R.QUEUE_WORKFLOWS.map((name, i) => qrun(name, "success", 100 + i, "completed", { head_sha: group, head_branch: refs[0].ref.slice(11) })) };
    });
    const enforce = { DESIGN_VERDICT_MODE: "enforce" };
    const r = await replay(undefined, "workflow_dispatch", { wake: "1" }, undefined, enforce);
    assert.equal(posts.get(head), state, r.out);
    const queued = await replay(undefined, "workflow_dispatch", { group_sha: group }, undefined, enforce);
    assert.equal(posts.get(group) === R.SUCCESS, !restored, queued.out);
  });
});

test("2311: an unreadable PR head cannot cache a green result that bypasses D493", async () => {
  await gateReplay(async ({ replay, headRun, statuses, posts, pulls, first, setRefs, intercept, evaluationFile, dir }) => {
    setRefs([]);
    pulls.splice(1);
    const comments = [comment(v("merge", first))];
    intercept((path) => {
      if (path === "/issues/7/comments") return comments;
      if (path === "/graphql") return { data: { repository: { pullRequest: { reviewThreads: {
        totalCount: 0, nodes: [], pageInfo: { hasNextPage: false },
      } } } } };
      if (path === "/pulls/7/comments") return [];
      if (path.startsWith("/contents/")) return { content: readFileSync(join(root, "desktop/native/tools/ci/gui-test-map.json")).toString("base64") };
      if (path.startsWith("/compare/")) return { files: [
        patchFile("scripts/tests/a.test.mjs", '@@ -1 +0,0 @@\n-test("D337 approved decision", () => {});'),
      ] };
      if (path === `/commits/${first}/status`) return { statuses: statuses.has(first) ? [statuses.get(first)] : [] };
    });
    const batch = () => replay(headRun, "workflow_run", undefined, evaluationFile);
    const object = join(dir, ".git", "objects", first.slice(0, 2), first.slice(2));
    const offline = join(dir, "offline-head");
    renameSync(object, offline);
    const initial = await batch();
    assert.equal(initial.code, 0, initial.out);
    assert.equal(posts.get(first), R.PENDING, initial.out);
    assert.match(statuses.get(first).description, /ancestry could not be established/);
    assert.equal(JSON.parse(readFileSync(evaluationFile, "utf8")).entries[first].reads, undefined);
    const unavailable = await batch();
    assert.equal(unavailable.code, 0, unavailable.out);
    assert.match(unavailable.out, /"unchanged":true/);
    renameSync(offline, object);
    const recovered = await batch();
    assert.equal(recovered.code, 0, recovered.out);
    assert.equal(posts.get(first), R.FAILURE, recovered.out);
    assert.match(statuses.get(first).description, /D493.*D337/);
  });
});

// The replay repository's history never added decision-tests.mjs, so nothing in it can date the rule.
test("#3389: D337 stays protected when GitHub leaves out a test file's patch, whatever main's history holds", async () => {
  const filename = "scripts/tests/protected.test.mjs";
  await gateReplay(async ({ replay, dir, base, git, pulls, setRefs, intercept, statuses }) => {
    setRefs([]);
    pulls.splice(1);
    const commit = (text, parent) => {
      git("read-tree", parent);
      mkdirSync(join(dir, dirname(filename)), { recursive: true });
      writeFileSync(join(dir, filename), text);
      git("add", filename);
      return git("commit-tree", git("write-tree"), "-m", "Change the test file", "-p", parent);
    };
    const decided = 'test("D337 approved decision", () => {});\n';
    const parent = commit(decided, base);
    git("update-ref", "refs/heads/main", parent);
    const removal = '@@ -1 +1 @@\n-test("D337 approved decision", () => {});\n+// gone';
    for (const [name, text, patch, state] of [
      ["removed, patch left out", "// gone\n", undefined, R.FAILURE],
      ["removed, patch given", "// gone too\n", removal, R.FAILURE],
      ["title kept, patch left out", `${decided}// more\n`, undefined, R.SUCCESS],
    ]) {
      const head = commit(text, parent);
      Object.assign(pulls[0], { head: { ...pulls[0].head, sha: head }, base: { ...pulls[0].base, sha: parent } });
      intercept((path) => {
        if (path === `/compare/${parent}...${head}`) return { files: [{ filename, status: "modified", ...(patch && { patch }) }] };
      });
      const r = await replay(undefined, "workflow_dispatch", { pr: "7" });
      assert.equal(r.code, 0, r.out);
      assert.equal(statuses.get(head)?.state, state, `${name}: ${r.out}`);
      if (state === R.FAILURE) assert.match(statuses.get(head).description, /D493.*D337/, name);
    }
  });
});

// The same head and group go green, then lose both the declaration that allowed it and the means to read one patch.
// 300 listed files: GitHub's list is capped, so the evaluator takes the list and every patch from the commits.
for (const [title, padding] of [["GitHub's file list", 0], ["a capped file list", 298]]) {
  test(`#3389: a patch that cannot be read withdraws both approvals as pending and names the file (${title})`, async () => {
    const decidedFile = "scripts/tests/protected.test.mjs", largeFile = "scripts/tests/large.test.mjs";
    await gateReplay(async ({ replay, headRun, dir, base, git, pulls, refs, setRefs, intercept, statuses }) => {
      pulls.splice(1);
      const commit = (files, parent) => {
        git("read-tree", parent);
        for (const [path, text] of Object.entries(files)) {
          mkdirSync(join(dir, dirname(path)), { recursive: true });
          writeFileSync(join(dir, path), text);
          git("add", path);
        }
        return git("commit-tree", git("write-tree"), "-m", "Change the test files", "-p", parent);
      };
      const parent = commit({ [decidedFile]: 'test("D337 approved decision", () => {});\n', [largeFile]: "// before\n" }, base);
      git("update-ref", "refs/heads/main", parent);
      const head = commit({ [decidedFile]: "// gone\n", [largeFile]: "// after\n" }, parent);
      const group = git("commit-tree", git("rev-parse", `${head}^{tree}`), "-m", "group 7", "-p", parent, "-p", head);
      const branch = refs[0].ref.slice("refs/heads/".length);
      setRefs([{ ref: refs[0].ref, object: { sha: group } }]);
      Object.assign(pulls[0], { body: "Scenarios: none\nSupersedes: D337 by D444",
        head: { ...pulls[0].head, sha: head }, base: { ...pulls[0].base, sha: parent } });
      intercept((path, query) => {
        if (path === `/compare/${parent}...${head}`) return { files: [
          { filename: decidedFile, status: "modified", patch: '@@ -1 +1 @@\n-test("D337 approved decision", () => {});\n+// gone' },
          { filename: largeFile, status: "modified" },
          ...Array.from({ length: padding }, (_, i) => file(`docs/${i}.md`)),
        ] };
        if (path === "/actions/runs" && query.get("head_sha") === group) return { workflow_runs:
          R.QUEUE_WORKFLOWS.map((workflow, i) => qrun(workflow, "success", 100 + i, "completed", { head_sha: group, head_branch: branch })) };
        const sha = /^\/commits\/([0-9a-f]{40})\/status$/.exec(path)?.[1];
        if (sha) return { statuses: statuses.has(sha) ? [statuses.get(sha)] : [] };
      });
      const state = () => [statuses.get(head)?.state, statuses.get(group)?.state];
      const edited = () => replay({ ...headRun, path: ".github/workflows/merge-gates-probe.yml", head_sha: head });
      const approved = await edited();
      assert.equal(approved.code, 0, approved.out);
      assert.deepEqual(state(), [R.SUCCESS, R.SUCCESS], approved.out);

      pulls[0].body = "Scenarios: none";
      const blob = git("rev-parse", `${head}:${largeFile}`);
      const object = join(dir, ".git", "objects", blob.slice(0, 2), blob.slice(2)), offline = join(dir, "offline-blob");
      renameSync(object, offline);
      const unread = await edited();
      assert.equal(unread.code, 0, unread.out);
      assert.deepEqual(state(), [R.PENDING, R.PENDING], unread.out);
      for (const sha of [head, group]) assert.ok(statuses.get(sha).description.includes(largeFile), statuses.get(sha).description);

      // No further event: the scheduled run reads again and judges.
      renameSync(offline, object);
      const recovered = await replay(undefined, "schedule");
      assert.equal(recovered.code, 0, recovered.out);
      assert.deepEqual(state(), [R.FAILURE, R.FAILURE], recovered.out);
      for (const sha of [head, group]) assert.match(statuses.get(sha).description, /D493.*D337/);
    });
  });
}

test("2323: an unreadable carry proof withdraws green and recovery counts the carried block", async () => {
  for (const explicit of [true, false]) {
    await gateReplay(async ({ replay, statuses, posts, pulls, setRefs, intercept, evaluationFile, dir, base }) => {
      setRefs([]);
      pulls.splice(1);
      const git = (...args) => G.git(dir, args).trim();
      writeFileSync(join(dir, "reviewed.txt"), "reviewed change\n");
      git("add", "reviewed.txt");
      const tree = git("write-tree");
      const old = git("commit-tree", tree, "-p", base, "-m", "reviewed");
      const main = git("commit-tree", git("rev-parse", `${base}^{tree}`), "-p", base, "-m", "advance main");
      git("update-ref", "refs/heads/main", main);
      const head = git("commit-tree", tree, "-p", old, "-p", main, "-m", "merge main into PR");
      pulls[0].head.sha = head;

      const anchor = run(R.ANCHOR_WORKFLOW, "success", 20, "completed", { head_sha: head, head_branch: "feature/7" });
      const comments = [comment(v("merge", head))];
      intercept((path) => {
        if (path === "/issues/7/comments") return comments;
        if (path === "/actions/runs") return { workflow_runs: [anchor] };
        if (path === `/compare/${main}...${head}`) return { files: [file("scripts/tool.mjs")] };
        if (path === "/pulls/7/comments") return [];
        if (path === "/graphql") return { data: { repository: { pullRequest: { reviewThreads: {
          totalCount: 0, nodes: [], pageInfo: { hasNextPage: false },
        } } } } };
        if (path.startsWith("/contents/")) return { content: readFileSync(join(root, "desktop/native/tools/ci/gui-test-map.json")).toString("base64") };
        if (path === `/commits/${head}/status`) return { statuses: statuses.has(head) ? [statuses.get(head)] : [] };
      });
      const batch = async () => {
        const result = await replay(anchor, "workflow_run", undefined, evaluationFile);
        assert.equal(result.code, 0, result.out);
        return result.out;
      };
      await batch();
      assert.equal(posts.get(head), R.SUCCESS);
      await batch();
      assert.match(await batch(), /validated unchanged PR evidence inside event window/, "the replay starts with reusable green evidence");

      // The commit graph stays readable for stack admission. The carry proof also needs its tree.
      const object = join(dir, ".git", "objects", tree.slice(0, 2), tree.slice(2));
      const offline = join(dir, "unavailable-tree");
      renameSync(object, offline);
      comments.push(comment(v("block", old, "macrevb")));
      if (explicit) comments.push(comment(`VERDICT-CARRY: ${old} -> ${head}`));
      const unavailable = await batch();
      assert.equal(posts.get(head), R.PENDING, unavailable);
      assert.match(statuses.get(head).description, /carry proof temporarily unavailable/);
      assert.equal(JSON.parse(readFileSync(evaluationFile, "utf8")).entries[head].reads, undefined);

      renameSync(offline, object);
      const recovered = await batch();
      assert.doesNotMatch(recovered, /validated unchanged PR evidence inside event window/);
      assert.equal(posts.get(head), R.FAILURE, recovered);
      assert.match(statuses.get(head).description, /VERDICT block \(macrevb\)/);
    });
  }
});

test("a failed queue ref read reports an incomplete stacked refresh", async () => {
  await gateReplay(async ({ replay, posts, intercept, setRefs, refs, group, descendant }) => {
    setRefs([refs[0], refs[1]]);
    intercept((path) => path === "/git/matching-refs/heads/gh-readonly-queue/main/" ? null : undefined);

    const failed = await replay(undefined, "workflow_dispatch", { group_sha: group });
    assert.notEqual(failed.code, 0, failed.out);
    assert.match(failed.out, /laterGroups.*unreadable/);
    assert.deepEqual([...posts], [[group, "success"]]);

    intercept(undefined);
    const restored = await replay(undefined, "workflow_dispatch", { group_sha: group });
    assert.equal(restored.code, 0, restored.out);
    assert.deepEqual([...posts], [[group, "success"], [descendant, "success"]]);
  });
});

test("#4002: idle drafts, holds and overlaps add no requests to a full pass", async (t) => {
  await gateReplay(async ({ replay, requests, pulls, setRefs }) => {
    setRefs([]);
    const count = async () => {
      const result = await replay(undefined, "schedule", undefined, undefined, { GATE_SCHEDULE_MODE: "pr" });
      assert.equal(result.code, 0, result.out);
      return requests.length;
    };
    pulls.length = 0;
    let baseline;
    for (let number = 1; number <= 90; number++) {
      const sha = number.toString(16).padStart(40, "0");
      pulls.push(pr({ number, head: { ...pr().head, sha }, draft: number <= 88,
        labels: number <= 88 ? [] : [{ name: number === 89 ? "hold" : "overlap" }] }));
      if (number === 1) baseline = await count();
    }
    assert.equal(await count(), baseline);
    t.diagnostic(`Requests for one idle draft and for 90 idle PRs: ${baseline} each`);
    assert.equal(requests.filter((path) => path === "/graphql").length, 1);
    assert.ok(!requests.some((path) => path.startsWith("/pulls/")));
  });
});

test("#4002: named PR and head wakes still handle an idle hold", async () => {
  await gateReplay(async ({ replay, posts, pulls, setRefs, headRun, first }) => {
    setRefs([]);
    pulls[0].labels = [{ name: "hold" }];
    for (const event of ["issue_comment", "workflow_run"]) {
      const result = await replay(headRun, event);
      assert.equal(result.code, 0, result.out);
      assert.equal(posts.get(first), R.PENDING);
    }
  });
});

test("#4002: withdraw before ready PRs, including a stacked member and an unreadable gate", async (t) => {
  await gateReplay(async ({ replay, posts, statuses, pulls, setRefs, refs, first, second, other, descendant,
    evaluationFile, setPulls, intercept, requests }) => {
    setRefs([refs[1]]);
    pulls[0].labels = [{ name: "hold" }];
    pulls[1].labels = [{ name: "overlap" }];
    const add = (number, change) => {
      const sha = String(number).padStart(40, "0");
      pulls.push(pr({ number, head: { ...pr().head, sha }, ...change }));
      return sha;
    };
    const auto = add(10, { draft: true, auto_merge: {}, node_id: "PR_10" });
    const unknown = add(11, { draft: true });
    statuses.set(unknown, { context: R.CONTEXT, state: R.SUCCESS });
    const oldest = add(12, {});
    const green = add(13, { draft: true });
    statuses.set(green, { context: R.CONTEXT, state: R.SUCCESS });
    writeFileSync(evaluationFile, JSON.stringify({ [other]: 200, [oldest]: 100 }));
    setPulls((data) => {
      data.repository.pullRequests.nodes.find((p) => p.number === 11).commits.nodes = [];
      return data;
    });
    let disabled = 0;
    intercept((path) => {
      if (path === "/graphql") {
        disabled++;
        return { data: { disablePullRequestAutoMerge: { pullRequest: { number: 10 } } } };
      }
      if (path.endsWith("/status")) return { statuses: [statuses.get(path.split("/")[2])].filter(Boolean) };
    });
    const result = await replay(undefined, "schedule", undefined, evaluationFile, { GATE_SCHEDULE_MODE: "pr" });
    assert.equal(result.code, 0, result.out);
    assert.equal(disabled, 1);
    t.diagnostic(`Requests for five withdrawals and two ready PRs: ${requests.length}`);
    for (const sha of [first, second, auto, unknown, green, descendant]) assert.equal(posts.get(sha), R.PENDING);
    // One ref listing for serveHeadGroup and one for the full PR pass before any withdrawals.
    const refsRead = (path) => path === "/git/matching-refs/heads/gh-readonly-queue/main/";
    assert.equal(requests.slice(0, requests.indexOf("/pulls/13")).filter(refsRead).length, 2);
    for (const sha of [green, unknown, auto, second, first]) {
      const write = requests.indexOf(`/statuses/${sha}`);
      assert.ok(write >= 0 && refsRead(requests[write + 1]), `fresh group lookup after withdrawing ${sha}`);
    }
    assert.equal(requests.filter(refsRead).length, 7);
    const order = [...new Set(requests.filter((path) => /^\/pulls\/\d+$/.test(path)))];
    assert.deepEqual(order, ["/pulls/13", "/pulls/11", "/pulls/10", "/pulls/8", "/pulls/7", "/pulls/12", "/pulls/9"]);
  });
});

test("#4002: a queued hold withdraws groups that return after the bulk scan", async () => {
  for (const state of [R.PENDING, R.SUCCESS]) {
    await gateReplay(async ({ replay, posts, statuses, pulls, setRefs, refs, first, other, group, descendant, setPulls, intercept }) => {
      setRefs([]);
      pulls[0].labels = [{ name: "hold" }];
      pulls[2].draft = true;
      pulls.splice(1, 1);
      statuses.set(first, { context: R.CONTEXT, state });
      for (const sha of [other, group, descendant]) statuses.set(sha, { context: R.CONTEXT, state: R.SUCCESS });
      setPulls((data) => {
        data.repository.pullRequests.nodes.find((p) => p.number === 7).isInMergeQueue = true;
        return data;
      });
      intercept((path) => {
        // The newer draft is withdrawn first, after the empty ref listing.
        if (path === "/pulls/9") setRefs(refs.slice(0, 2));
        if (path.endsWith("/status")) return { statuses: [statuses.get(path.split("/")[2])].filter(Boolean) };
      });
      const result = await replay(undefined, "schedule", undefined, undefined, { GATE_SCHEDULE_MODE: "pr" });
      assert.equal(result.code, 0, result.out);
      assert.equal(posts.get(other), R.PENDING);
      assert.equal(posts.get(first), R.PENDING);
      for (const sha of [group, descendant]) assert.equal(posts.get(sha), R.PENDING, state);
    });
  }
});

test("#4002: a queued hold withdraws a group missing only from the withdrawal listing", async () => {
  for (const state of [R.PENDING, R.SUCCESS]) {
    await gateReplay(async ({ replay, posts, statuses, requests, pulls, setRefs, refs, first, group, descendant, setPulls, intercept }) => {
      setRefs([]);
      pulls.splice(1);
      pulls[0].labels = [{ name: "hold" }];
      statuses.set(first, { context: R.CONTEXT, state });
      for (const sha of [group, descendant]) statuses.set(sha, { context: R.CONTEXT, state: R.SUCCESS });
      setPulls((data) => {
        data.repository.pullRequests.nodes[0].isInMergeQueue = true;
        return data;
      });
      intercept((path) => {
        // Both refs appear after head serving. Only the descendant remains visible at withdrawal.
        if (path === "/pulls") setRefs(refs.slice(0, 2));
        if (path === "/pulls/7") setRefs([refs[1]]);
        if (path.endsWith("/status")) return { statuses: [statuses.get(path.split("/")[2])].filter(Boolean) };
      });
      const result = await replay(undefined, "schedule", undefined, undefined, { GATE_SCHEDULE_MODE: "pr" });
      assert.equal(result.code, 0, result.out);
      for (const sha of [group, descendant]) {
        assert.equal(posts.get(sha), R.PENDING, state);
        assert.equal(requests.filter((path) => path === `/statuses/${sha}`).length, 1);
      }
    });
  }
});

test("#4002: a merge after the bulk scan preserves main and the remaining queued descendant", async () => {
  await gateReplay(async ({ replay, posts, statuses, pulls, setRefs, refs, first, other, group, descendant, git, intercept }) => {
    setRefs([]);
    pulls[0].labels = [{ name: "hold" }];
    pulls[2].draft = true;
    pulls.splice(1, 1);
    for (const sha of [first, other, group, descendant]) statuses.set(sha, { context: R.CONTEXT, state: R.SUCCESS });
    intercept((path) => {
      // The groups appear after head serving and are still live at the bulk scan.
      if (path === "/pulls") setRefs(refs.slice(0, 2));
      if (path === "/pulls/9" && !pulls[0].merged_at) {
        git("update-ref", "refs/heads/main", group);
        Object.assign(pulls[0], { state: "closed", merged_at: "2026-12-27T16:45:00Z", merge_commit_sha: group });
        setRefs([refs[1]]);
      }
      if (path.endsWith("/status")) return { statuses: [statuses.get(path.split("/")[2])].filter(Boolean) };
    });
    const result = await replay(undefined, "schedule", undefined, undefined, { GATE_SCHEDULE_MODE: "pr" });
    assert.equal(result.code, 0, result.out);
    assert.equal(posts.get(other), R.PENDING);
    assert.equal(posts.get(first), R.PENDING);
    for (const sha of [group, descendant]) {
      assert.equal(posts.has(sha), false);
      assert.equal(statuses.get(sha).state, R.SUCCESS);
    }
  });
});

test("gate batch voids drafts and held PRs until ready or unheld", async () => {
  await gateReplay(async ({ replay, posts, statuses, requests, pulls, headRun, setRefs, base, first, second, other }) => {
    setRefs([]);
    pulls[0].draft = true;
    pulls[1].labels = [{ name: "hold" }];
    for (const sha of [first, second]) statuses.set(sha, { context: R.CONTEXT, state: R.SUCCESS });
    const firstBatch = await replay(headRun, "workflow_dispatch", { wake: "1" });
    assert.equal(firstBatch.code, 0, firstBatch.out);
    assert.equal(posts.get(first), R.PENDING);
    assert.equal(posts.get(second), R.PENDING);
    assert.equal(posts.get(other), R.SUCCESS);
    assert.ok(!requests.some((path) => /^\/pulls\/[78]\//.test(path)), "no PR evidence was read");
    assert.deepEqual(requests.filter((path) => path.startsWith("/compare/")), [`/compare/${base}...${other}`]);
    pulls[0].draft = false;
    pulls[1].labels = [];
    const probe = readFileSync(join(root, ".github/workflows/merge-gates-probe.yml"), "utf8");
    assert.match(probe, /types: \[[^\]]*ready_for_review/);
    assert.equal(probeIf({ github: { event_name: "pull_request", event: { action: "unlabeled", label: { name: "hold" } } } }), true);
    const ready = await replay({ ...headRun, path: ".github/workflows/merge-gates-probe.yml" });
    assert.equal(ready.code, 0, ready.out);
    assert.deepEqual([...posts.keys()], [first]);
    const catchUp = await replay(headRun, "schedule");
    assert.equal(catchUp.code, 0, catchUp.out);
    assert.deepEqual([...posts.keys()].sort(), [first, second, other].sort());
  });
});

test("manual repo checks refresh the groups containing the exact PR head before the PR batch", async () => {
  await gateReplay(async ({ replay, repoChecksRun, posts, setRefs, refs, intercept, descendant, unrelated }) => {
    setRefs(refs.slice(1));
    intercept((path, query) => evaluatedGroup(path, query, unrelated));
    const manual = { ...repoChecksRun, event: "workflow_dispatch", pull_requests: [] };
    const gates = readFileSync(join(root, ".github/workflows/merge-gates.yml"), "utf8");
    const condition = /^    if: >-\n((?:      .*\n)+)/m.exec(gates)[1].trim().slice(3, -2);
    const admitted = new Function("github", "contains", "fromJSON", "startsWith", "needs = { decide: { outputs: {} } }", "cancelled = () => false", `return (${condition});`);
    const event = { action: "completed", workflow_run: manual, repository: { default_branch: "main" } };
    assert.ok(admitted({ event_name: "workflow_run", event, repository: R.REPO },
      (values, value) => values.includes(value), JSON.parse, (str, prefix) => (str ?? "").startsWith(prefix)));
    const result = await replay(manual);
    assert.equal(result.code, 0, result.out);
    assert.deepEqual([...posts][0], [descendant, "success"]);
    assert.equal(posts.has(unrelated), false);
  });
});

test("#1909: a cancelled PR repo checks run without linked PRs refreshes the groups containing its head", async () => {
  await gateReplay(async ({ replay, repoChecksRun, posts, setRefs, refs, intercept, group, descendant, unrelated }) => {
    setRefs(refs);
    let served;
    intercept((path, query) => (served ? evaluatedGroup(path, query, group) : undefined) ?? evaluatedGroup(path, query, unrelated));
    const cancelled = { ...repoChecksRun, name: "repo checks", conclusion: "cancelled", pull_requests: [] };
    const gates = readFileSync(join(root, ".github/workflows/merge-gates.yml"), "utf8");
    const condition = /^    if: >-\n((?:      .*\n)+)/m.exec(gates)[1].trim().slice(3, -2);
    const admitted = new Function("github", "contains", "fromJSON", "startsWith", "needs = { decide: { outputs: {} } }", "cancelled = () => false", `return (${condition});`);
    const event = { action: "completed", workflow_run: cancelled, repository: { default_branch: "main" } };
    assert.ok(admitted({ event_name: "workflow_run", event, repository: R.REPO },
      (values, value) => values.includes(value), JSON.parse, (str, prefix) => (str ?? "").startsWith(prefix)));
    const result = await replay(cancelled);
    assert.equal(result.code, 0, result.out);
    assert.equal(posts.get(group), "success", result.out);
    assert.equal(posts.get(descendant), "success", result.out);
    assert.equal(posts.has(unrelated), false);

    // A run of a superseded head matches no group and does not count against the current head.
    served = true;
    const superseded = await replay({ ...cancelled, head_sha: OLD });
    assert.equal(superseded.code, 0, superseded.out);
    assert.equal(posts.size, 0, superseded.out);
  });
});

test("#1916: a completed manual PR check wakes the merge group it left pending", async () => {
  await gateReplay(async ({ replay, repoChecksRun, posts, setRefs, refs, intercept, group, descendant, unrelated, first }) => {
    setRefs(refs);
    const manual = { ...repoChecksRun, name: "repo checks", event: "workflow_dispatch", pull_requests: [] };
    const gates = readFileSync(join(root, ".github/workflows/merge-gates.yml"), "utf8");
    const condition = /^    if: >-\n((?:      .*\n)+)/m.exec(gates)[1].trim().slice(3, -2);
    const admitted = new Function("github", "contains", "fromJSON", "startsWith", "needs = { decide: { outputs: {} } }", "cancelled = () => false", `return (${condition});`);

    let current = { ...manual, status: "in_progress", conclusion: null };
    intercept((path, query) => path === "/actions/runs" && query.get("head_sha") === first
      ? { workflow_runs: [run(R.ANCHOR_WORKFLOW, "success", 7, "completed", { head_sha: first, pull_requests: [{ number: 7 }] }), current] }
      : undefined);
    const waiting = await replay(current, "workflow_dispatch", { group_sha: group });
    assert.equal(waiting.code, 0, waiting.out);
    assert.equal(posts.get(group), "pending", waiting.out);
    assert.equal(posts.get(descendant), "pending", waiting.out);

    current = manual;
    const event = { action: "completed", workflow_run: current, repository: { default_branch: "main" } };
    assert.ok(admitted({ event_name: "workflow_run", event, repository: R.REPO },
      (values, value) => values.includes(value), JSON.parse, (str, prefix) => (str ?? "").startsWith(prefix)));
    const result = await replay(current);
    assert.equal(result.code, 0, result.out);
    assert.equal(posts.get(group), "success", result.out);
    assert.equal(posts.get(descendant), "success", result.out);
    assert.equal(posts.has(unrelated), false);
  });
});

test("#1916: every PR check that can be run by hand is able to wake a merge group", () => {
  const gates = readFileSync(join(root, ".github/workflows/merge-gates.yml"), "utf8");
  const listed = new Set(/workflows:\n((?:\s+- .+\n)+)/.exec(gates)[1].split("\n").map((l) => l.replace(/^\s+- /, "").trim()));
  const manual = readdirSync(join(root, ".github/workflows")).map((name) => `.github/workflows/${name}`).filter((path) => {
    const text = readFileSync(join(root, path), "utf8");
    return /^  pull_request:/m.test(text) && /^  workflow_dispatch:/m.test(text) && !R.REPORT_ONLY_WORKFLOWS.includes(path);
  });
  assert.ok(manual.includes(".github/workflows/repo-checks.yml"));
  for (const path of manual) {
    assert.ok(listed.has(/^name:\s*(.+)$/m.exec(readFileSync(join(root, path), "utf8"))[1].trim()), `${path}: its completion starts no evaluation`);
    assert.ok(R.RETRY_WORKFLOWS.includes(path), `${path}: its completion refreshes no merge group`);
  }
});

test("group admission keeps failures and missing evidence ahead of running checks", () => {
  const ci = ".github/workflows/desktop.yml", repoChecks = ".github/workflows/mac-compile-runner-smoke.yml";
  const running = run(repoChecks, null, 3, "in_progress");
  const failed = groupHead([run(ci, "failure", 2), running]);
  const ev = (head, queueRuns = greenQueue, ...more) => R.evaluateGroup({ steps: [groupStep(head), ...more], queueRuns });
  assert.match(ev(failed).why, /^#7: failed: desktop\.yml failure/);
  assert.equal(ev(failed).state, R.FAILURE);
  assert.equal(ev(groupHead([run(ci, "cancelled", 2), running])).state, R.FAILURE);
  const grace = groupHead([run(ci, "failure", 2, "completed", { run_attempt: 1, updated_at: new Date().toISOString() }), running]);
  assert.equal(grace.state, R.FAILURE, "the PR gate reports failure immediately");
  assert.equal(ev(grace).state, R.FAILURE, "a failed PR run still blocks the group");
  const missing = ev(groupHead([running, run(ci, null, 4, "in_progress", { head_sha: OLD })]));
  assert.equal(missing.state, R.PENDING, "the running Mac smoke still holds admission");
  assert.equal(ev(groupHead([...greenCi, running], { comments: [] })).state, R.FAILURE, "missing review");
  assert.equal(ev(groupHead([...greenCi, running], { comments: [comment(v("block"))] })).state, R.FAILURE);
  assert.equal(ev(groupHead([...greenCi, running], { files: [file("desktop/native/x.swift")], statuses: [] })).state, R.FAILURE, "missing mac-compile status");
  const pending = groupHead([...greenCi, running]);
  assert.equal(ev(pending, greenQueue, groupStep(failed, 8)).state, R.FAILURE);
  assert.equal(ev(pending, [...greenQueue, qrun(ci, "failure", 2)]).state, R.FAILURE);
  assert.equal(ev(groupHead([run(ci, "failure", 2, "completed", { run_attempt: 2 }),
    run(ci, null, 2, "in_progress", { run_attempt: 3 })])).state, R.PENDING, "current retry replaces the failed attempt");
  assert.equal(ev(groupHead([run(ci, "failure", 2), run(ci, null, 3, "in_progress", { head_sha: OLD })])).state, R.FAILURE);
});

test("nonrequired PR runs are ignored while the group's own running checks hold it pending", () => {
  const ci = R.ANCHOR_WORKFLOW;
  const optional = [
    run(".github/workflows/te-fidelity-report.yml", "failure", 2),
    run(".github/workflows/desktop.yml", null, 3, "in_progress", {
      event: "workflow_dispatch", display_title: `desktop PR GUI #7 @ ${H}`, pull_requests: [],
    }),
  ];
  const head = groupHead([...greenCi, ...optional]);
  const group = (queueRuns, queueCheckRuns) => R.evaluateGroup({ steps: [groupStep(head)], queueRuns, queueCheckRuns });
  assert.equal(group(greenQueue).state, R.SUCCESS);
  const running = [...greenQueue, qrun(ci, null, 3, "in_progress")];
  assert.equal(group(running).state, R.PENDING);
  const finished = qrun(".github/workflows/repo-checks.yml", "success", 2, "completed", { check_suite_id: 70 });
  const failedCheck = { name: "required job", status: "completed", conclusion: "failure", check_suite: { id: 70 } };
  assert.equal(group([...running, finished], [failedCheck]).state, R.FAILURE);
});

test("minimal local review keeps only credential and privacy policy source", () => {
  assert.equal(R.parseLocalScope("minimal", false), "minimal");
  for (const [scope, expected] of [
    ["product", ["both", "both", "legacy", "legacy", "both"]],
    ["sensitive", ["both", "both", "legacy", "legacy", "legacy"]],
    ["minimal", ["both", "connector", "connector", "connector", "connector"]],
    ["off", ["connector", "connector", "connector", "connector", "connector"]],
    [null, ["legacy", "legacy", "legacy", "legacy", "legacy"]],
  ]) {
    const cases = [
      { minimal: true, sensitive: true },
      { minimal: false, sensitive: true },
      { minimal: true, sensitive: true, exempt: true },
      { minimal: true, sensitive: true, needsReview: false },
      {},
    ];
    assert.deepEqual(cases.map((change) => R.reviewNeeds({ scope, ...change })), expected, scope);
  }

  const consent = file("cli/internal/appserver/unread.go"); // #1955 and #1864
  const gate = file("scripts/ci-ok/final.mjs");
  const route = (files, localScope, fallback = false) =>
    R.prReview({ paths: R.prPaths(files ?? []), files, localScope, fallback });
  for (const [kind, files] of [
    ["consent (#1955 and #1864)", [consent]],
    ["credentials (#1866)", [file("cli/internal/quota/manualkey.go")]],
    ["privacy filter", [file("cli/internal/appserver/wire/redact.go")]],
    ["reader allow-list", [file("cli/internal/consent/verify_readers.go")]],
    ["existing reader allow-list pattern", [file("cli/internal/readers/allowlist.go")]],
    ["existing token pattern", [file("cli/internal/speed/tokens.go")]],
    ["mixed change", [gate, consent]],
    ["policy moved out of area", [file("cli/internal/appserver/policy.go", { previous_filename: consent.filename })]],
  ]) {
    assert.equal(route(files, "minimal").localOnly, true, kind);
    assert.equal(route(files, "minimal", true).connectorWaived, true, kind);
    assert.equal(R.connectorReviewScope("minimal", files), false, kind);
  }

  for (const [kind, files, sensitive = true] of [
    ["gate (#1970)", [gate]],
    ["reviewer (#1922)", [file("scripts/pr-review/codex-request.mjs")]],
    ["workflow (#1903)", [file(".github/workflows/merge-gates.yml")]],
    ["runner workflow", [file(".github/workflows/trusted-mac.yml")]],
    ["reader transport", [file("cli/internal/readers/transport.go")]],
    ["wire seam (#1867)", [file("cli/internal/appserver/wire/cockpit.go")]],
    ["consent wire envelope", [file("cli/internal/appserver/wire/unread.go")]],
    ["pin", [file("desktop/native/credential-agent-artifact-pin.json")]],
    ["docs (#1955)", [file("changelog.d/opencode-linked-consent.md")]],
    ["copy", [file("desktop/cockpit/src/strings/te/consent.ts")]],
    ["styles", [file("desktop/cockpit/web/cockpit.css")], false],
    ["generated style tokens", [file("desktop/cockpit/src/ui-tokens.ts")]],
    ["token tests", [file("cli/internal/speed/tokens_test.go")], false],
    ["consent page layout", [file("desktop/cockpit/src/skins/te/overlays/consent.ts")]],
    ["native consent layout", [file("desktop/native/ModelPlanSettings/Sources/ModelPlanSettings/SettingsScopeConsentView.swift")]],
    ["tests (#1864)", [file("cli/internal/appserver/unread_test.go")], false],
    ["missing file list", null],
  ]) {
    assert.equal(R.sensitiveReview({ files: files ?? [] }).sensitive, sensitive, kind);
    assert.equal(R.connectorReviewScope("minimal", files), true, kind);
    for (const fallback of [false, true]) assert.deepEqual(route(files, "minimal", fallback), route(files, "off", fallback), kind);
  }
});

test("#2251: a file list at the API cap keeps the local review", () => {
  const consent = file("cli/internal/consent/verify_readers.go");
  const fill = (n, name) => Array.from({ length: n }, (_, i) => file(name(i)));
  const go = (i) => `cli/a${i}.go`, docs = (i) => `docs/f${i}.md`;
  const p = pr({
    body: "Reference: none (test fixture for review routing independent of port citations)",
    labels: [{ name: R.PORT_NONE_LABEL }],
  });
  const local = comment(v("merge", H, "macrevb")), hosted = comment(v("merge", H, "ghglm"));
  const fallback = comment(C.fallbackBody("timeout", H));
  const judge = (files, codex, comments = [], localScope = "minimal") => R.evaluatePr({
    pr: p, files, items: R.feed(comments), runs: greenCi, statuses: [compileOk], verifiedEdge: () => false, conf, codex, localScope,
  });
  const pass = { state: "pass" }, waiting = { state: "pending" };
  for (const [kind, files] of [
    ["consent file first", [consent, ...fill(R.FILE_LIST_LIMIT - 1, go)]],
    ["consent file last", [...fill(R.FILE_LIST_LIMIT - 1, go), consent]],
    ["no visible match", fill(R.FILE_LIST_LIMIT, go)],
    ["only exempt paths visible", fill(R.FILE_LIST_LIMIT, docs)],
  ]) {
    assert.equal(R.connectorReviewScope("minimal", files), false, kind);
    for (const scope of ["minimal", "sensitive", "product"]) {
      const route = R.prReview({ paths: R.prPaths(files), files, localScope: scope });
      assert.equal(route.localOnly, true, `${kind}: ${scope}`);
      assert.match(route.why, /file list may be truncated/, `${kind}: ${scope}`);
    }
    for (const [codex, comments, state] of [
      [pass, [], R.PENDING],
      [waiting, [local], R.PENDING],
      [waiting, [fallback, hosted], R.PENDING],
      [{ state: "block", why: "open finding" }, [local], R.FAILURE],
      [pass, [local], R.SUCCESS],
      [waiting, [fallback, local], R.SUCCESS],
    ]) {
      const result = judge(files, codex, comments);
      assert.equal(result.state, state, `${kind}: ${result.why}`);
    }
    assert.equal(judge(files, pass, [], "off").state, R.SUCCESS, `${kind}: scope off is unchanged`);
  }
  // One file below the cap the list is complete, so the paths decide as before.
  for (const name of [go, docs]) {
    const files = fill(R.FILE_LIST_LIMIT - 1, name);
    assert.equal(R.connectorReviewScope("minimal", files), true);
    assert.equal(R.prReview({ paths: R.prPaths(files), files, localScope: "minimal" }).connectorOnly, true);
  }
  assert.equal(R.connectorReviewScope("minimal", [consent, ...fill(R.FILE_LIST_LIMIT - 2, go)]), false);
});

test("minimal scope follows the existing area patterns at the merge gate", () => {
  const connector = { state: "pass" };
  const waiting = { state: "pending" };
  const local = comment(v("merge", H, "macrevb"));
  const staleHosted = comment(v("merge", H, "ghglm"));
  const fallback = comment(C.fallbackBody("timeout", H));
  const hosted = comment(v("merge", H, "ghglm"));
  const p = pr({
    body: "Reference: none (test fixture for review routing independent of port citations)",
    labels: [{ name: R.PORT_NONE_LABEL }],
  });
  const judge = (filename, codex, comments = [], localScope = "minimal") => R.evaluatePr({
    pr: p, files: [file(filename)], items: R.feed(comments),
    runs: greenCi, statuses: [compileOk], verifiedEdge: () => false, conf, codex, localScope,
  });
  for (const filename of [
    "cli/internal/consent/verify_readers.go",
    "cli/internal/appserver/wire/redact.go",
    "cli/internal/quota/manualkey.go",
    "cli/internal/speed/tokens.go",
  ]) {
    assert.equal(R.sensitiveReview({ files: [file(filename)] }).sensitive, true, filename);
    assert.equal(judge(filename, connector, [], "sensitive").state, R.PENDING, filename);
    assert.equal(judge(filename, connector).state, R.PENDING, filename);
    assert.equal(judge(filename, connector, [comment(v("merge", OLD, "macrevb"))]).state, R.PENDING, filename);
    assert.equal(judge(filename, connector, [local]).state, R.SUCCESS, filename);
    assert.equal(judge(filename, waiting, [fallback, hosted]).state, R.PENDING, filename);
    assert.equal(judge(filename, waiting, [fallback, local]).state, R.SUCCESS, filename);
  }
  for (const filename of [
    "scripts/merge-gates/rules.mjs",
    "cli/internal/readers/transport.go",
    "desktop/cockpit/src/ui-tokens.ts",
    "cli/internal/quota/copilot_state.go",
    "cli/internal/quota/antigravity_state.go",
    "cli/internal/quota/codexaccount.go",
    "cli/internal/quota/antigravity.go",
    "cli/internal/quota/antigravity_hub.go",
    "cli/internal/speed/admission.go",
  ]) {
    for (const [codex, comments, state] of [
      [connector, [], R.SUCCESS],
      [waiting, [fallback], R.PENDING],
      [waiting, [staleHosted, fallback], R.PENDING],
      [waiting, [fallback, hosted], R.SUCCESS],
    ]) {
      const result = judge(filename, codex, comments);
      assert.equal(result.state, state, `${filename}: ${result.why}`);
      assert.deepEqual(result, judge(filename, codex, comments, "off"), filename);
    }
  }
});

test("AUD-1942: an earlier attempt's check cannot fail a pending group", async () => {
  const ci = R.ANCHOR_WORKFLOW;
  const retried = qrun(".github/workflows/repo-checks.yml", "success", 31, "completed", { check_suite_id: 70, run_attempt: 2 });
  const runs = [...greenQueue, qrun(ci, null, 30, "in_progress"), retried];
  await readQueueJobs([retried], { queueMac: "legacy", runJobs: async () =>
    [{ id: 702, run_attempt: 2, name: "required job", status: "completed", conclusion: "success" }] });
  const check = (id, conclusion) => ({ id, name: "required job", status: "completed", conclusion, check_suite: { id: 70 } });
  const judge = (queueCheckRuns) => R.queueCommitState({ queueRuns: runs, queueCheckRuns });
  assert.equal(judge([check(701, "failure"), check(702, "success")]).state, R.PENDING);
  assert.equal(judge([check(702, "failure")]).state, R.FAILURE, "a check from the current attempt still fails early");
});

test("macrev2-1963-1: a green rerun needs readable current-attempt jobs", async () => {
  const retried = qrun(".github/workflows/repo-checks.yml", "success", 31, "completed", { check_suite_id: 70, run_attempt: 2 });
  const queueRuns = [...greenQueue, retried];
  const check = (id, conclusion) => ({ id, name: "required job", status: "completed", conclusion, check_suite: { id: 70 } });
  const judge = (queueCheckRuns) => R.queueCommitState({ queueRuns, queueCheckRuns });
  const read = (runJobs) => readQueueJobs([retried], { queueMac: "legacy", runJobs });
  const jobs = [{ ...check(702, "success"), run_attempt: 2 }];

  await read(async () => { throw new Error("HTTP 502"); });
  assert.equal(judge([check(702, "failure")]).state, R.PENDING);
  await read(async () => jobs);
  assert.equal(judge([check(702, "failure")]).state, R.FAILURE);
  assert.equal(judge([check(701, "failure"), check(702, "success")]).state, R.SUCCESS);
});

test("an old check cannot time out a completed rerun with unreadable jobs", () => {
  const now = Date.parse("2026-12-16T20:00:00Z");
  const run = qrun(".github/workflows/repo-checks.yml", "success", 31, "completed", { check_suite_id: 70, run_attempt: 2 });
  const check = { id: 701, name: "old job", status: "in_progress", started_at: "2026-12-16T12:00:00Z", check_suite: { id: 70 } };

  assert.equal(R.groupTimeout([run], [check], undefined, now), null);
  assert.equal(R.groupTimeout([{ ...run, jobs: [{ id: 702, status: "completed" }] }], [check], undefined, now), null);
});

test("train mode with workflow changes still waits for an unreadable job list", async () => {
  const run = qrun(".github/workflows/transport-fuzz.yml", "success", 31, "completed", { check_suite_id: 70, run_attempt: 1 });
  const queueRuns = [...greenQueue, run];
  const read = (runJobs) => readQueueJobs([run], { queueMac: "train", runJobs });
  const judge = () => R.queueCommitState({ queueRuns, queueMac: "train", macExempt: false });

  await read(async () => { throw new Error("HTTP 502"); });
  assert.equal(judge().state, R.PENDING);
  await read(async () => [{ id: 702, status: "completed", conclusion: "success" }]);
  assert.equal(judge().state, R.SUCCESS);
});

test("merge-group evaluation: the group's own CI replaces any stale-base rule", () => {
  const ok = { state: R.SUCCESS, why: "ok" };
  const step = (o = {}) => ({ pr: 7, prResult: ok, mergeProof: { ok: true }, ...o });
  const qci = greenQueue;
  assert.ok(R.QUEUE_WORKFLOWS.includes(".github/workflows/desktop.yml"), "the queue must test the Mac build class");
  // D508: every workflow that runs on a push to main is in the queue (scripts/tests/queue-parity.test.mjs enforces the parity).
  assert.deepEqual([...R.QUEUE_WORKFLOWS].sort(), [".github/workflows/ci.yml", ".github/workflows/desktop.yml", ".github/workflows/dock-host-port.yml",
    ".github/workflows/macos-distribution.yml", ".github/workflows/official-dock.yml", ".github/workflows/official-visuals.yml", ".github/workflows/repo-checks.yml",
    ".github/workflows/transport-fuzz.yml", ".github/workflows/u10-candidate.yml", ".github/workflows/u11-cockpit.yml", ".github/workflows/u11-native.yml",
    ".github/workflows/u11a-aggregate.yml", ".github/workflows/u14-engine-drive.yml", ".github/workflows/u14-harness.yml", ".github/workflows/u14-macos.yml",
    ".github/workflows/u4-swift-wire.yml", ".github/workflows/u4b-engine-client.yml", ".github/workflows/u6-engine-store-core.yml",
    ".github/workflows/u7-credential-agent.yml", ".github/workflows/u7-helper-producer.yml", ".github/workflows/verification-pointer-helper.yml"], "queue membership is pinned");
  assert.equal(R.evaluateGroup({ steps: [step()], queueRuns: qci }).state, R.SUCCESS);
  assert.equal(R.evaluateGroup({ steps: [], queueRuns: qci }).state, R.FAILURE);
  assert.equal(R.evaluateGroup({ steps: [step()], queueRuns: [] }).state, R.PENDING, "queue CI not started yet");
  assert.equal(R.evaluateGroup({ steps: [step(), step({ pr: 8, prResult: { state: R.PENDING, why: "x" } })], queueRuns: qci }).state, R.FAILURE, "an unready PR fails the group");
  assert.equal(R.evaluateGroup({ steps: [step()], queueRuns: [qrun(".github/workflows/ci.yml")] }).state, R.PENDING, "the Mac queue run has not started");
  assert.equal(R.evaluateGroup({ steps: [step()], queueRuns: [qrun(".github/workflows/ci.yml"), qrun(".github/workflows/desktop.yml", "failure")] }).state, R.FAILURE, "a failed Mac queue run fails the group");
  assert.equal(R.evaluateGroup({ steps: [step({ mergeProof: { ok: false, why: "x" } })], queueRuns: qci }).state, R.FAILURE);
  assert.equal(R.evaluateGroup({ steps: [step()], queueRuns: [qrun(".github/workflows/ci.yml", "failure"), qrun(".github/workflows/desktop.yml")] }).state, R.FAILURE);
  assert.ok(R.description("x".repeat(200)).length <= 140);
});

// ---- Git proofs against a real repository ----
function repo() {
  const dir = mkdtempSync(join(tmpdir(), "merge-gates-"));
  const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  const g = (...args) => execFileSync("git", args, { cwd: dir, env, encoding: "utf8" }).trim();
  const put = (path, text) => writeFileSync(join(dir, path), text);
  g("init", "-q", "-b", "main");
  g("config", "core.fileMode", "true");
  put("a.txt", "a\n"); put("b.txt", "b\n"); put("c.txt", "c\n");
  g("add", "."); g("commit", "-qm", "base");
  g("update-ref", "refs/remotes/origin/main", "HEAD");
  return { dir, g, put, sha: () => g("rev-parse", "HEAD"), done: () => rmSync(dir, { recursive: true, force: true }) };
}
const MAINREF = "refs/remotes/origin/main";

test("#4099: both complete Mac archives and the commit's actual state row must prove the picture pass", async t => {
  const r = repo();
  t.after(r.done);
  const scene = "desktop/native/tools/ci/design-captures.d/glance-face.json";
  const table = "desktop/tests/shared/states/glance.json";
  const row = { id: "rows-1", action: "open" };
  const name = designPicture.split("/")[1];
  for (const path of [scene, table]) mkdirSync(dirname(join(r.dir, path)), { recursive: true });
  r.put(scene, JSON.stringify({ id: "glance-face", default: true, surfaces: [], filter: "Test/testOne",
    harnessFiles: [], swiftFlags: [], npmBuild: false, outputs: [name], verifier: null }));
  r.put(table, JSON.stringify([row]));
  r.g("add", "."); r.g("commit", "-qm", "reviewed");
  const old = r.sha();
  r.g("commit", "--allow-empty", "-qm", "next");
  const head = r.sha();
  const zip = (...paths) => execFileSync("python3", ["-I", "-S", "-c", String.raw`
import io, sys, zipfile
buf = io.BytesIO()
with zipfile.ZipFile(buf, 'w') as archive:
    for name in sys.argv[1:]:
        archive.writestr(name, b'\x89PNG\r\n\x1a\nfixture')
sys.stdout.buffer.write(buf.getvalue())
`, ...paths]);
  const hash = bytes => createHash("sha256").update(bytes).digest("hex");
  const archive = zip(designPicture);
  let current = archive;
  const build = (sha, id) => ({
    run: run(R.MAC_PR_WORKFLOW, "success", id, "completed", { head_sha: sha, run_attempt: 1, display_title: `mac pr #7 @ ${sha}` }),
    job: { name: "mac / pictures", run_id: id, run_attempt: 1, head_sha: sha, status: "completed", conclusion: "success",
      steps: [{ name: "The captures are made and kept", conclusion: "success" },
        { name: `Mac comparison base main:${old}`, conclusion: "success" }] },
  });
  const previous = build(old, 42), macBuild = build(head, 43);
  const gh = {
    get: async path => { assert.equal(path, "/actions/runs/42"); return previous.run; },
    runJobs: async run => [run.id === 42 ? previous.job : macBuild.job],
    pages: async path => {
      const id = Number(path.split("/")[3]);
      const sha = id === 42 ? old : head;
      return { complete: true, items: [{ id, name: `design-captures-pr-7-${sha}`, expired: false,
        digest: `sha256:${hash(id === 42 ? archive : current)}` }] };
    },
    downloadArtifact: async id => id === 42 ? archive : current,
  };
  const p = pr({ head: { ...pr().head, sha: head }, body: "Design-captures: glance-face" });
  const line = pictureLine.replace(revision, rowRevision([row], row.id)).replace(digest, hash(Buffer.from("\x89PNG\r\n\x1a\nfixture", "latin1")));
  const pass = picturePass(line);
  const report = (...comments) => designPictureReport({ gh, cwd: r.dir, pr: p, files: [], items: R.feed([pass, ...comments]), macBuild, macBase: old });
  pass.body = pass.body.replace(OLD, old);
  assert.equal((await report()).wouldSave, true);
  macBuild.run.status = "in_progress";
  assert.equal((await report()).wouldSave, true, "the upload is readable while tests run");
  macBuild.run.status = "completed";
  const legacy = { ...macBuild.job, name: "mac / build" };
  const jobs = gh.runJobs;
  gh.runJobs = async run => run.id === 43 ? [legacy] : jobs(run);
  assert.equal((await report()).wouldSave, true, "B2: a completed legacy upload is readable");
  const pagesForLegacy = gh.pages;
  let requests = 0;
  gh.pages = async path => { requests++; return pagesForLegacy(path); };
  gh.runJobs = async () => [{ ...legacy, steps: [legacy.steps[1], { name: "Say what the captures gave", conclusion: "success" },
    { name: "Capture the declared scenarios", conclusion: "failure" }] }];
  assert.equal((await report()).wouldSave, false, "a failed capture is no archive");
  gh.runJobs = async () => [legacy, { ...macBuild.job, conclusion: "cancelled" }];
  assert.equal((await report()).wouldSave, false, "a cancelled pictures job bars fallback");
  assert.equal(requests, 0);
  gh.pages = pagesForLegacy;
  gh.runJobs = jobs;
  const fail = await report(comment(`Design-conformance review\nDESIGN: fail @ ${head}\nEVIDENCE: fault wrong state`));
  assert.equal(fail.fault, true);
  assert.equal(fail.wouldSave, false);
  assert.equal(fail.wouldPassFailure, true);
  const fault = comment(`Design-conformance review\nDESIGN: fail @ ${head}\nEVIDENCE: fault wrong state`);
  const pages = gh.pages;
  gh.pages = async path => {
    const list = await pages(path);
    list.items[0].expired = true;
    return list;
  };
  const expired = await report(fault);
  gh.pages = pages;
  const download = gh.downloadArtifact;
  gh.downloadArtifact = async () => { throw new Error("unreadable archive"); };
  const unreadable = await report(fault);
  gh.downloadArtifact = download;
  const start = Date.parse("2027-01-01T00:00:00Z");
  const record = (look, offset) => ({ pr: 7, head, at: new Date(start + offset).toISOString(), ...look });
  for (const missing of [expired, unreadable]) {
    assert.equal(missing.decision, "fail");
    assert.equal(missing.fault, true);
    assert.equal(missing.wouldSave, false);
    assert.deepEqual(summarizePictures([record(missing, 1)], start).confirmedFaults, [`7@${head}`]);
    const summary = summarizePictures([record(await report(), 0), record(missing, 1)], start);
    assert.deepEqual(summary.wouldPassFailure, [`7@${head}`]);
    assert.deepEqual(summary.confirmedFaults, [`7@${head}`]);
  }
  current = zip();
  assert.deepEqual((await report()).lookAgain, [designPicture]);
  current = zip(designPicture, "extra/added.png");
  assert.deepEqual((await report()).lookAgain, ["extra/added.png"]);
  current = archive;
  macBuild.job.run_attempt = 2;
  assert.equal((await report()).wouldSave, false);
  macBuild.job.run_attempt = 1;
  macBuild.job.steps[0].conclusion = "skipped";
  assert.equal((await report()).wouldSave, false);
});

test("#4099: artifact download preserves binary bytes and uses only a numeric artifact id", async t => {
  const bytes = Buffer.from([0, 255, 128, 10]);
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(bytes));
  const gh = client({ repo: "modelplan/modelplan" });
  assert.deepEqual(await gh.downloadArtifact(42), bytes);
  assert.equal(fetch.mock.calls[0].arguments[0], "https://api.github.com/repos/modelplan/modelplan/actions/artifacts/42/zip");
  await assert.rejects(gh.downloadArtifact("../other"), /invalid artifact id/);
  assert.equal(fetch.mock.callCount(), 1);
});

test("#4099: the two-week report counts heads once and keeps a later failure visible", () => {
  const start = Date.parse("2027-01-01T00:00:00Z");
  const look = { pr: 7, at: new Date(start).toISOString(), head: H, wouldSave: true, decision: "missing" };
  const records = [look, look, { ...look, decision: "pass" }, { ...look, head: OLD },
    { ...look, head: OLD, decision: "fail", wouldSave: false, wouldPassFailure: true, fault: true },
    { ...look, head: OLDER, at: new Date(start + 14 * 86400000).toISOString() }];
  assert.deepEqual(summarizePictures(records, start), { wouldSave: 1, confirmed: 1, awaitingReview: 0,
    wouldPassFailure: [`7@${OLD}`], confirmedFaults: [`7@${OLD}`] });
});

test("wire conflict recorder captures the unmerged index and distinguishes inherited overlap", () => {
  const generated = [
    "clients/swift/ModelPlanWire/Sources/ModelPlanWire/OfflineSurfaces.swift",
    "schema/app-cli/app-server.json",
  ];
  for (const mode of ["generated-only", "source-plus-generated", "inherited stack overlap"]) {
    const r = repo();
    try {
      for (const path of generated) {
        mkdirSync(dirname(join(r.dir, path)), { recursive: true });
        r.put(path, "base\n");
      }
      r.g("add", "."); r.g("commit", "-qm", "generated base");
      r.g("checkout", "-qb", "stack");
      for (const path of generated) r.put(path, "stack\n");
      if (mode === "source-plus-generated") r.put("a.txt", "stack\n");
      r.g("commit", "-qam", "stack changes");
      const stack = r.sha();
      r.g("checkout", "-qb", "pr");
      r.put("b.txt", "own change\n"); r.g("commit", "-qam", "own change");
      r.g("checkout", "-q", "main");
      for (const path of generated) r.put(path, "main\n");
      if (mode === "source-plus-generated") r.put("a.txt", "main\n");
      r.g("commit", "-qam", "main changes");
      r.g("update-ref", MAINREF, "HEAD");
      r.g("checkout", "-q", "pr");
      assert.throws(() => r.g("merge", "--no-edit", "main"));
      const record = recordConflicts(r.dir, mode === "inherited stack overlap" ? stack : undefined);
      assert.equal(record.category, mode);
      assert.deepEqual(record.conflicts, mode === "source-plus-generated" ? ["a.txt", ...generated] : generated);
      assert.deepEqual(JSON.parse(readFileSync(join(r.dir, ".git/wire-conflicts.jsonl"), "utf8")), record);
      r.g("add", ".");
      assert.throws(() => recordConflicts(r.dir), /before resolution/);
    } finally { r.done(); }
  }
});

test("wire conflict recorder gives source-only conflicts no wire classification, inherited or not (#2556)", () => {
  const r = repo();
  try {
    r.g("checkout", "-qb", "stack");
    r.put("a.txt", "stack\n"); r.g("commit", "-qam", "stack changes");
    const stack = r.sha();
    r.g("checkout", "-qb", "pr");
    r.put("b.txt", "own change\n"); r.g("commit", "-qam", "own change");
    r.g("checkout", "-q", "main");
    r.put("a.txt", "main\n"); r.g("commit", "-qam", "main changes");
    r.g("update-ref", MAINREF, "HEAD");
    r.g("checkout", "-q", "pr");
    assert.throws(() => r.g("merge", "--no-edit", "main"));
    for (const parent of [stack, undefined]) {
      const record = recordConflicts(r.dir, parent);
      assert.deepEqual(record.conflicts, ["a.txt"]);
      assert.deepEqual(record.inherited, parent ? ["a.txt"] : []);
      assert.equal(record.category, null);
    }
  } finally { r.done(); }
});

test("carry proof: object-identical contribution over a clean main merge, fail closed otherwise", () => {
  const r = repo();
  try {
    r.g("checkout", "-qb", "pr");
    r.put("a.txt", "a2\n"); r.g("commit", "-qam", "pr change");
    const reviewed = r.sha();
    r.g("checkout", "-q", "main");
    r.put("b.txt", "b2\n"); r.g("commit", "-qam", "main change");
    r.g("update-ref", MAINREF, "HEAD");
    r.g("checkout", "-q", "pr"); r.g("merge", "-q", "--no-edit", "main");
    const carried = r.sha();
    assert.deepEqual(G.verifyCarry(r.dir, reviewed, carried, MAINREF), { ok: true, why: "object-identical contribution" });
    assert.equal(G.verifyCarry(r.dir, carried, reviewed, MAINREF).ok, false);

    // Main touched the PR's own file: the contribution is no longer the reviewed one.
    r.g("checkout", "-q", "main");
    r.put("a.txt", "a2\n"); r.g("commit", "-qam", "main makes the same edit to a");
    r.g("update-ref", MAINREF, "HEAD");
    r.g("checkout", "-q", "pr"); r.g("merge", "-q", "--no-edit", "main");
    assert.equal(G.verifyCarry(r.dir, carried, r.sha(), MAINREF).ok, false);

    // An extra change hidden in the merge commit is caught.
    r.g("checkout", "-q", "-b", "pr2", reviewed);
    r.g("merge", "-q", "--no-commit", "main~1"); r.put("c.txt", "sneaky\n"); r.g("add", "c.txt"); r.g("commit", "-qm", "merge");
    assert.equal(G.verifyCarry(r.dir, reviewed, r.sha(), MAINREF).why, "contribution changed by the merge");

    // A mode-only change is part of the contribution.
    r.g("checkout", "-q", "-b", "pr3", reviewed);
    r.g("merge", "-q", "--no-commit", "main~1"); chmodSync(join(r.dir, "a.txt"), 0o755); r.g("add", "a.txt"); r.g("commit", "-qm", "merge");
    assert.equal(G.verifyCarry(r.dir, reviewed, r.sha(), MAINREF).ok, false);

    // Second parent must be on main.
    r.g("checkout", "-q", "-b", "side", "main~2"); r.put("c.txt", "side\n"); r.g("commit", "-qam", "side");
    r.g("checkout", "-q", "-b", "pr4", reviewed); r.g("merge", "-q", "--no-edit", "side");
    assert.equal(G.verifyCarry(r.dir, reviewed, r.sha(), MAINREF).why, "second parent is not on main");
  } finally { r.done(); }
});

test("auto-carry proof: main merges only and an identical own diff; own-hunk changes, extra commits and side merges fail", () => {
  const r = repo();
  try {
    const lines = (n, edit = {}) => Array.from({ length: n }, (_, i) => edit[i] ?? `line ${i}`).join("\n") + "\n";
    r.put("big.txt", lines(40)); r.g("add", "big.txt"); r.g("commit", "-qm", "big"); r.g("update-ref", MAINREF, "HEAD");
    r.g("checkout", "-qb", "pr");
    r.put("a.txt", "a2\n"); r.put("big.txt", lines(40, { 5: "pr edit" })); r.g("commit", "-qam", "pr change");
    const reviewed = r.sha();
    // Main moves: another file and a far-away hunk of a file the PR also edits.
    r.g("checkout", "-q", "main");
    r.put("b.txt", "b2\n"); r.put("big.txt", lines(40, { 35: "main edit" })); r.g("commit", "-qam", "main change"); r.g("update-ref", MAINREF, "HEAD");
    r.g("checkout", "-q", "pr"); r.g("merge", "-q", "--no-edit", "main");
    const m1 = r.sha();
    const ok = G.verifyMainMerges(r.dir, reviewed, m1, MAINREF);
    assert.deepEqual(ok, { ok: true, why: "main merges only, diff unchanged", between: [m1] });
    // A second main merge on top still carries from the reviewed head, listing both merges.
    r.g("checkout", "-q", "main"); r.put("c.txt", "c2\n"); r.g("commit", "-qam", "main again"); r.g("update-ref", MAINREF, "HEAD");
    r.g("checkout", "-q", "pr"); r.g("merge", "-q", "--no-edit", "main");
    const m2 = r.sha();
    assert.deepEqual(G.verifyMainMerges(r.dir, reviewed, m2, MAINREF).between, [m2, m1]);

    // The merge resolution changes the PR's own hunk: no carry.
    r.g("checkout", "-q", "-b", "pr2", reviewed);
    r.g("merge", "-q", "--no-commit", "main"); r.put("big.txt", lines(40, { 5: "pr edit, resolved differently", 35: "main edit" })); r.g("add", "big.txt"); r.g("commit", "-qm", "merge");
    assert.match(G.verifyMainMerges(r.dir, reviewed, r.sha(), MAINREF).why, /differs from a clean merge of its parents/);
    // A generated file regenerated in the merge counts as the PR's own diff too.
    r.g("checkout", "-q", "-b", "pr2b", reviewed);
    r.g("merge", "-q", "--no-commit", "main"); r.put("a.txt", "a2 regenerated\n"); r.g("add", "a.txt"); r.g("commit", "-qm", "merge");
    assert.equal(G.verifyMainMerges(r.dir, reviewed, r.sha(), MAINREF).ok, false);
    // A mode-only change hidden in the merge is caught.
    r.g("checkout", "-q", "-b", "pr2c", reviewed);
    r.g("merge", "-q", "--no-commit", "main"); chmodSync(join(r.dir, "a.txt"), 0o755); r.g("add", "a.txt"); r.g("commit", "-qm", "merge");
    assert.equal(G.verifyMainMerges(r.dir, reviewed, r.sha(), MAINREF).ok, false);

    // A non-merge commit after the reviewed head: no carry, even when it is followed by a clean main merge.
    r.g("checkout", "-q", "-b", "pr3", m1);
    r.put("d.txt", "new\n"); r.g("add", "d.txt"); r.g("commit", "-qm", "extra");
    assert.match(G.verifyMainMerges(r.dir, reviewed, r.sha(), MAINREF).why, /is not a merge of main/);
    r.g("merge", "-q", "--no-edit", "main");
    assert.equal(G.verifyMainMerges(r.dir, reviewed, r.sha(), MAINREF).ok, false);
    // An empty non-merge commit is still a non-merge commit.
    r.g("checkout", "-q", "-b", "pr3b", m1); r.g("commit", "-q", "--allow-empty", "-m", "empty");
    assert.equal(G.verifyMainMerges(r.dir, reviewed, r.sha(), MAINREF).ok, false);

    // A merge of a branch that is not on main: no carry.
    r.g("checkout", "-q", "-b", "side", "main~1"); r.put("e.txt", "side\n"); r.g("add", "e.txt"); r.g("commit", "-qm", "side");
    r.g("checkout", "-q", "-b", "pr4", reviewed); r.g("merge", "-q", "--no-edit", "side");
    assert.match(G.verifyMainMerges(r.dir, reviewed, r.sha(), MAINREF).why, /second parent is not on main/);

    // Not a descendant, the same commit, or an unknown commit: no carry.
    assert.equal(G.verifyMainMerges(r.dir, m1, reviewed, MAINREF).ok, false);
    assert.equal(G.verifyMainMerges(r.dir, reviewed, reviewed, MAINREF).ok, false);
    assert.equal(G.verifyMainMerges(r.dir, reviewed, "f".repeat(40), MAINREF).ok, false);
  } finally { r.done(); }
});

test("commitsOnlyIn: the head's commits that main does not have, fail closed on a missing object", () => {
  const r = repo();
  try {
    const base = r.sha();
    r.g("checkout", "-qb", "member"); r.put("a.txt", "m\n"); r.g("commit", "-qam", "member");
    const member = r.sha();
    r.g("checkout", "-qb", "train"); r.put("b.txt", "t\n"); r.g("commit", "-qam", "train");
    const train = r.sha();
    const only = G.commitsOnlyIn(r.dir, train, MAINREF);
    assert.ok(only.has(member) && only.has(train));
    assert.ok(!only.has(base));
    assert.throws(() => G.commitsOnlyIn(r.dir, "f".repeat(40), MAINREF), /not found/);
  } finally { r.done(); }
});

test("clean-merge proof: the group tree is exactly Git's merge of its parents", () => {
  const r = repo();
  try {
    r.g("checkout", "-qb", "pr");
    r.put("a.txt", "a2\n"); r.g("commit", "-qam", "pr");
    r.g("checkout", "-q", "main");
    r.put("b.txt", "b2\n"); r.g("commit", "-qam", "main");
    r.g("merge", "-q", "--no-ff", "--no-edit", "pr");
    assert.equal(G.verifyCleanMerge(r.dir, r.sha()).ok, true);
    r.put("c.txt", "extra\n"); r.g("commit", "-q", "--amend", "-a", "--no-edit");
    assert.equal(G.verifyCleanMerge(r.dir, r.sha()).ok, false);
    assert.equal(G.verifyCleanMerge(r.dir, r.g("rev-parse", "HEAD~1")).ok, false, "not a merge");
    assert.equal(G.verifyCleanMerge(r.dir, "0".repeat(40)).ok, false);
  } finally { r.done(); }
});

test("queue-scope sees every changed path, whatever Git would quote", () => {
  // Git quotes non-ASCII, quote and control characters in plain --name-only output, which would hide the
  // desktop/ prefix from the anchored match and let a group skip its Mac checks. Runs the shipped command.
  const desktop = readFileSync(join(root, ".github/workflows/desktop.yml"), "utf8");
  const paths = /^\s+QUEUE_PATHS: (.+)$/m.exec(desktop)[1];
  // The shipped comparison function (D508: fail closed), then a call to it.
  const command = /\n {10}paths_changed\(\) \{[\s\S]*?\n {10}\}/.exec(desktop)[0] + '\npaths_changed "$BASE" "$QUEUE_PATHS"';
  const scoped = (name) => {
    const dir = mkdtempSync(join(tmpdir(), "queue-scope-"));
    try {
      const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: dir, stdio: "pipe" });
      git("init", "-q");
      git("commit", "-q", "--allow-empty", "-m", "base");
      const base = git("rev-parse", "HEAD").toString().trim();
      mkdirSync(dirname(join(dir, name)), { recursive: true });
      writeFileSync(join(dir, name), "x");
      git("add", "-A");
      git("commit", "-q", "-m", "change");
      return spawnSync("bash", ["-c", command], { cwd: dir, env: { ...process.env, BASE: base, WINDOW_BASE: base, QUEUE_PATHS: paths, RUNNER_TEMP: dir } }).status === 0;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  for (const name of ["desktop/native/a.swift", "desktop/native/测试.swift", 'desktop/a"b.swift', "desktop/a\tb.swift", "desktop/a\nb.swift", "codex/cli-pin.json"]) {
    assert.equal(scoped(name), true, `queue-scope misses ${JSON.stringify(name)}`);
  }
  for (const name of ["docs/mac-ci.md", "docs/desktop/测试.md", "codex/cli-pin.json.bak"]) {
    assert.equal(scoped(name), false, `queue-scope wrongly selects ${JSON.stringify(name)}`);
  }
});

test("shipped files: design rules parse, gate workflows pass the workflow policy", () => {
  assert.ok(conf.include.some((r) => r.surface === "dock") && conf.exclude.length >= 4 && conf.pinonly.length === 1);
  for (const f of ["merge-gates.yml", "merge-gates-probe.yml", "ci.yml"]) {
    const path = `.github/workflows/${f}`;
    assert.deepEqual(workflowProblems(readFileSync(join(root, path), "utf8"), path), [], path);
  }
  const ciText = readFileSync(join(root, ".github/workflows/ci.yml"), "utf8");
  for (const path of R.QUEUE_WORKFLOWS) {
    const own = /^  merge_group:\s*$/m.test(readFileSync(join(root, path), "utf8"));
    // #2312: ci.yml calls every other queue workflow in a group. A trigger of its own too would mix the two layouts.
    const called = ciText.includes(`\n    uses: ./${path}\n    with:\n      queue_run: `);
    assert.equal(own !== called, true, `${path} must run for queue groups in exactly one way`);
    assert.equal(own, path.endsWith("/ci.yml"), path);
  }
  // #2425: the start of a group brings no evidence, so the probe has no run for it. The end of the group's own CI wakes the gate.
  assert.doesNotMatch(readFileSync(join(root, ".github/workflows/merge-gates-probe.yml"), "utf8"), /^  merge_group:/m);
  // merge_group has no paths filter: queue-scope must decide with the same list as pull_request, or a
  // group could skip a Mac check its PR run would have needed. native-headless must wait for that decision.
  const desktop = readFileSync(join(root, ".github/workflows/desktop.yml"), "utf8");
  const prPathList = JSON.parse(/^  push:\n    branches: \[main\]\n    paths: (\[.*\])$/m.exec(desktop)[1]).filter((p) => !p.startsWith("!"));
  const scope = new RegExp(/^\s+QUEUE_PATHS: (.+)$/m.exec(desktop)[1]);
  for (const p of prPathList) assert.match(p.replace(/\*\*$/, "x"), scope, `queue-scope misses ${p}`);
  assert.doesNotMatch("docs/mac-ci.md", scope);
  assert.match(/^  native-headless:\n(?:.*\n){1,3}/m.exec(desktop)[0], /needs: \[queue-scope, pr-scope, gui-defer, nongui-pool\]/);
  // D112: every other queue workflow is Linux-only and decides with its own pull_request path list.
  // D508: the workflows that gained a queue run for their hosted macOS legs may name a Mac; the D112 five stay Linux-only.
  // repo-checks has no path filter at all (it runs in full on every push, so in every group).
  const D112 = new Set(["official-visuals", "transport-fuzz", "u11-cockpit", "u11a-aggregate", "u14-harness"]);
  // #3336: these have no push trigger any more, so the lists their push runs watched are kept here.
  const WATCHED = {
    "u11-cockpit": ["desktop/cockpit/**", "desktop/tests/cockpit/**", "desktop/official-visuals/**", "desktop/shared/te/params/**",
      "desktop/third-party/fonts/**", "schema/app-cli/**", "source-policy.json", "scripts/check-source-policy.mjs", "scripts/check-visual-pack.mjs",
      "scripts/workflow-policy.mjs", "scripts/check-porthole-pack.mjs", "scripts/check-font-pack.mjs", "scripts/visual-pack-format.mjs",
      "scripts/merge-gates/visual.mjs", ".github/workflows/u11-cockpit.yml"],
    "official-visuals": ["desktop/official-visuals/**", "desktop/third-party/fonts/**", "source-policy.json", "scripts/check-visual-pack.mjs",
      "scripts/check-porthole-pack.mjs", "scripts/visual-pack-format.mjs", "scripts/check-font-pack.mjs",
      "scripts/check-source-policy.mjs", "scripts/tests/visual-pack.test.mjs", "scripts/tests/porthole-pack.test.mjs",
      "scripts/tests/font-pack.test.mjs", "scripts/workflow-policy.mjs", ".github/workflows/official-visuals.yml"],
    "transport-fuzz": ["cli/internal/appserver/**", "cli/internal/swiftwire/**", "clients/swift/ModelPlanEngineClient/**",
      "clients/swift/ModelPlanWire/**", "schema/app-cli/captures/**", "scripts/test-transport-fuzz.sh",
      "scripts/check-source-policy.mjs", "source-policy.json", "scripts/workflow-policy.mjs", "scripts/check-porthole-pack.mjs",
      "scripts/check-font-pack.mjs", "scripts/visual-pack-format.mjs", ".github/workflows/transport-fuzz.yml"],
    "u11a-aggregate": ["scripts/u11a-aggregate.py", "scripts/tests/test_u11a_aggregate.py", "scripts/testdata/u11a/**", "docs/u11a-aggregation.md",
      ".github/workflows/u11a-aggregate.yml"],
    "u14-harness": ["tools/u14/**", "cli/internal/u14fixture/**", "cli/internal/readers/**", "cli/internal/consent/**", "cli/internal/quota/**",
      "cli/internal/appserver/**", "cli/internal/rows/**", "cli/cmd/modelplan/**", "cli/go.mod", "cli/go.sum",
      "schema/app-cli/app-server.json", ".github/workflows/u14-harness.yml"],
  };
  for (const path of R.QUEUE_WORKFLOWS.filter((p) => !/\/(ci|desktop|repo-checks)\.yml$/.test(p))) {
    const text = readFileSync(join(root, path), "utf8");
    if (D112.has(/\/([^/]+)\.yml$/.exec(path)[1])) assert.doesNotMatch(text, /macos|trusted-mac\.yml/i, `${path}: no Mac time in the merge queue`);
    // The pull_request section (block or inline paths list; D508 added workflows that write either form, with types: first).
    // WP3.1: the D112 five have no pull_request paths: filter any more (queue-scope decides on every event); their list is above.
    const prSection = /^  pull_request:\n((?:    .*\n|\s*\n)+)/m.exec(text)?.[1] ?? "";
    const section = !/^    paths:/m.test(prSection) ? (/^  push:\n((?:    .*\n|\s*\n)+)/m.exec(text)?.[1] ?? "") : prSection;
    const block = /^    paths:\n((?:      - .*\n)+)/m.exec(section) ?? (/^    paths: \[(.*)\]$/m.exec(section) && [null, /^    paths: \[(.*)\]$/m.exec(section)[1].split(",").join("\n")]);
    const kept = WATCHED[/\/([^/]+)\.yml$/.exec(path)[1]];
    assert.ok(kept || block, `${path}: pull_request paths list`);
    const list = kept ?? block[1].trim().split("\n").map((l) => l.trim().replace(/^- /, "").replace(/^['"]|['"]$/g, "")).filter((p) => !p.startsWith("!"));
    const re = new RegExp(/^\s+QUEUE_PATHS: (.+)$/m.exec(text)[1]);
    for (const p of list) assert.match(p.replace(/\*\*$/, "x"), re, `${path}: queue-scope misses ${p}`);
    assert.doesNotMatch("docs/unrelated.md", re, `${path}: queue-scope is too wide`);
    const jobs = text.slice(text.indexOf("\njobs:\n"));
    const names = [...jobs.matchAll(/^  ([a-z0-9-]+):\n/gm)].map((m) => m[1]);
    assert.ok(names.includes("queue-scope") && names.length >= 2, `${path}: queue-scope plus the checked job(s)`);
    for (const job of names.filter((n) => n !== "queue-scope")) {
      const body = new RegExp(`^  ${job}:\\n((?:(?:    .*)?\\n)+)`, "m").exec(jobs)[1];
      if (job === "mac-tail") {
        // D547: the reusable tail decision, called with this workflow's own file and watched paths.
        assert.match(body, /uses: \.\/\.github\/workflows\/mac-tail\.yml\n/, `${path}: mac-tail calls the reusable workflow`);
        assert.ok(body.includes(`workflow: ${path}\n`), `${path}: mac-tail names this workflow`);
        assert.ok(body.includes(`paths: ${/^\s+QUEUE_PATHS: (.+)$/m.exec(text)[1]}\n`), `${path}: mac-tail watches the queue-scope paths`);
        assert.match(body, /needs: queue-scope\n/);
        continue;
      }
      assert.match(body, /needs: (queue-scope|\[queue-scope(?:, [\w-]+)+\])/, `${path}: ${job} must wait for queue-scope`);
      // D489 (macrevb-1320-3): U11's visual job follows queue-scope's own `visual` output, which never reuses the PR head's run.
      const gate = path.endsWith("/u11-cockpit.yml") && job === "visual" ? /needs\.queue-scope\.outputs\.visual == 'true'/ : /needs\.queue-scope\.outputs\.run == 'true'|needs\.mac-tail\.outputs\.mac == 'true'/;
      assert.match(body, gate, `${path}: ${job} must follow queue-scope`);
    }
  }
  const probe = readFileSync(join(root, ".github/workflows/merge-gates-probe.yml"), "utf8");
  assert.match(probe, /pull_request:\s*\n\s*types:\s*\[[^\]]*\bedited\b/, "PR title/body edits must re-evaluate evidence");
  const gates = readFileSync(join(root, ".github/workflows/merge-gates.yml"), "utf8");
  assert.match(gates, /actions\/checkout@[0-9a-f]{40} /, "the gate pins its action by commit");
  assert.doesNotMatch(gates, /^\s+(pull_request|merge_group|pull_request_review):/m, "the gate never runs PR code");
  // workflow_run names must match real workflow names, or the gate silently never re-evaluates.
  const dir = join(root, ".github/workflows");
  const names = new Set(readdirSync(dir).filter((f) => /\.ya?ml$/.test(f))
    .map((f) => /^name:\s*(.+)$/m.exec(readFileSync(join(dir, f), "utf8"))?.[1].trim()));
  const listed = /workflows:\n((?:\s+- .+\n)+)/.exec(gates)[1].split("\n").map((l) => l.replace(/^\s+- /, "").trim()).filter(Boolean);
  for (const n of listed) assert.ok(names.has(n), `workflow_run lists unknown workflow '${n}'`);
  // The probe skips new-head events, so the workflows that always run on them must re-evaluate the head.
  for (const [file, name] of [["ci.yml", "ci"], ["repo-checks.yml", "repo checks"]]) {
    const text = readFileSync(join(dir, file), "utf8");
    assert.ok(listed.includes(name), `merge-gates must re-evaluate when ${name} completes`);
    const types = /^  pull_request:\n(?:    #.*\n)*    types: \[(.*)\]$/m.exec(text)?.[1].split(/,\s*/) ?? [];
    for (const t of ["opened", "synchronize", "reopened", "ready_for_review"]) assert.ok(types.includes(t), `${file} must run on ${t}`);
    assert.doesNotMatch(/^  pull_request:\n(?:    .*\n)*/m.exec(text)[0], /paths:/, `${file} must run for every PR`);
  }
  // The workflow-level coalescer excludes skipped draft-only runs and probes,
  // while the publisher lock is still on the admitted job.
  assert.match(gates, /^concurrency:\n  group: >-/m);
  assert.match(gates, /!\(startsWith\(github\.event\.workflow_run\.path, '\.github\/workflows\/merge-gates-probe\.yml'\)/);
  assert.match(gates, /github\.event\.workflow_run\.conclusion == 'skipped'\n\s+&& github\.event\.workflow_run\.display_title == 'Ready-only CI deferred: draft PR \(no ready proof\)'\)/);
  assert.match(gates, /^    concurrency:\n      group: merge-gates-publish$/m);
  // A cancelled producer can supply the final outcome even when its event has no PR list.
  const jobIf = /^    if: >-\n((?:      .*\n)+)/m.exec(gates)[1];
  assert.doesNotMatch(jobIf, /conclusion != 'cancelled'/);
});

test("merge-gates: every awaited workflow triggers a gate evaluation", () => {
  const gates = readFileSync(join(root, ".github/workflows/merge-gates.yml"), "utf8");

  const dir = join(root, ".github/workflows");
  const nameOf = (p) => /^name:\s*(.+)$/m.exec(readFileSync(join(root, p), "utf8"))[1].trim();
  const listed = new Set(/workflows:\n((?:\s+- .+\n)+)/.exec(gates)[1].split("\n").map((l) => l.replace(/^\s+- /, "").trim()).filter(Boolean));
  for (const p of [R.ANCHOR_WORKFLOW, ...R.QUEUE_WORKFLOWS, ...R.MAC_TAIL_WORKFLOWS, R.DATA_SYNC.repoChecks, ".github/workflows/merge-gates-probe.yml"])
    assert.ok(listed.has(nameOf(p)), `merge-gates does not trigger on '${nameOf(p)}' (${p})`);
  assert.match(gates, /schedule:\n    - cron:/);
  assert.ok(readdirSync(dir).length > 0);
});

test("merge-gates: all status publishers share a queued slot", () => {
  const { concurrency, strategy } = gatesYaml().jobs.gates;
  // One constant key: every event, group, probe, recovery and scheduled job publishes in turn, and none replaces another.
  assert.deepEqual(concurrency, { group: "merge-gates-publish", queue: "max", "cancel-in-progress": false });
  const modes = (event_name, inputs) => gatesExpr(strategy.matrix.mode, { event_name }, inputs);
  assert.deepEqual(modes("schedule"), ["sweep", "pr"]);
  assert.deepEqual(modes("workflow_dispatch", { queue_recovery: "start", group_sha: H }), ["sweep"]);
  for (const event_name of ["issue_comment", "workflow_run", "workflow_dispatch"]) assert.deepEqual(modes(event_name), ["event"]);
  assert.doesNotMatch(readFileSync(join(root, ".github/workflows/merge-gates.yml"), "utf8"), /merge-gates-queue-recovery|GATE_QUEUE_RECOVERY_FILE/);
});

// ---- data-sync admission ----
const BOT = { login: "github-actions[bot]", id: 41898282, type: "Bot" };
const RUN_ID = 4242;
const syncPr = (over = {}) => pr({ user: BOT, created_at: "2026-11-08T01:00:05Z", head: { sha: H, ref: `data/sync-0.5.21-${RUN_ID}`, repo: { full_name: "modelplan/modelplan" } }, ...over });
const syncRun = (over = {}) => ({ id: RUN_ID, path: ".github/workflows/data-sync.yml", event: "schedule", head_branch: "main", head_sha: OLD, created_at: "2026-11-08T01:00:00Z", updated_at: "2026-11-08T01:02:00Z",
  repository: { full_name: "modelplan/modelplan" }, head_repository: { full_name: "modelplan/modelplan" }, ...over });
const syncCommit = (over = {}) => ({ sha: H, author: BOT, parents: [{ sha: OLD }], ...over });
// The dispatched checks data-sync.yml starts on the branch: same repository, no PR list, the PR's branch.
const syncChecks = (...paths) => (paths.length ? paths : [".github/workflows/ci.yml", ".github/workflows/repo-checks.yml"])
  .map((path, i) => run(path, "success", i + 1, "completed", { event: "workflow_dispatch", head_branch: `data/sync-0.5.21-${RUN_ID}`, pull_requests: [] }));
const evalSync = ({ p = syncPr(), files = [file("data/manifest.json"), file("data/plans.json")], comments = [comment(v("merge", H, ""))], run = syncRun(), commit = syncCommit(), runs = syncChecks(), codex = null, codexAutoReview = false, localScope = null } = {}) =>
  R.evaluatePr({ pr: p, items: R.feed(comments), files, runs, statuses: [], verifiedEdge: () => false, conf, sync: { run, commit }, codex, codexAutoReview, localScope });

test("data-sync: a bot PR from a data-sync.yml run with a trusted exact-head verdict passes without a ci.yml run", () => {
  const r = evalSync();
  assert.equal(r.state, R.SUCCESS, r.why);
  assert.equal(evalSync({ run: syncRun({ event: "workflow_dispatch" }) }).state, R.SUCCESS);
});

test("#3183: the evaluator itself compares a mirror's head with the published release, and asks nobody for a review", async () => {
  const { SOURCE, manifestOf, readme, sha256 } = await import("../merge-gates/open-data.mjs");
  const content = '{"price":20}\n', old = "# Data\n<!-- files:start -->\n<!-- files:end -->\n";
  const bundle = { schemaVersion: 1, version: "0.5.21", license: { id: "CC-BY-SA-4.0", url: "https://x" },
    files: [{ path: "data/plans.json", content, sha256: sha256(content), description: "Plans", license: "CC-BY-SA-4.0" }] };
  await gateReplay(async ({ replay, statuses, posts, intercept, pulls, setRefs, git, dir, headRun }) => {
    setRefs([]);
    const tree = (files) => {
      for (const [path, text] of Object.entries(files)) {
        mkdirSync(join(dir, dirname(path)), { recursive: true });
        writeFileSync(join(dir, path), text);
        git("add", path);
      }
      return git("write-tree");
    };
    git("read-tree", "--empty");
    const parent = git("commit-tree", tree({ "data/README.md": old, "data/LICENSE": "license\n" }), "-m", "main");
    git("update-ref", "refs/heads/main", parent);
    git("update-ref", "refs/remotes/origin/main", parent);
    const mirror = { "data/README.md": readme(old, bundle), "data/manifest.json": manifestOf(bundle), "data/plans.json": content };
    // The published site, as the evaluator's process sees it; every other request goes to the test server.
    const site = (answer) => ({ LOCAL_REVIEW_SCOPE: "off", NODE_OPTIONS: "--import=data:text/javascript," + encodeURIComponent(
      `const real = globalThis.fetch; globalThis.fetch = async (url, o) => String(url) === ${JSON.stringify(SOURCE)} ? ${answer} : real(url, o);`) });
    const live = site(`Response.json(${JSON.stringify(bundle)})`);
    for (const [name, files, env, state, why] of [
      ["equal", mirror, live, "success", /byte for byte release 0\.5\.21/],
      ["one changed byte", { ...mirror, "data/plans.json": content.replace("20", "21") }, live, "failure", /data\/plans\.json differs from release 0\.5\.21/],
      ["unreadable release", mirror, site("new Response('', { status: 503 })"), "pending", /release 0\.5\.21 cannot be read/],
    ]) {
      const head = git("commit-tree", tree(files), "-m", name, "-p", parent);
      pulls.splice(0, pulls.length, { ...syncPr({ number: 7, body: "" }), base: { ...pr().base, sha: parent }, head: { ...syncPr().head, sha: head } });
      intercept((path, query) => {
        if (path === `/actions/runs/${RUN_ID}`) return syncRun({ head_sha: parent });
        if (path === `/commits/${head}`) return syncCommit({ sha: head, parents: [{ sha: parent }] });
        if (path === "/actions/runs" && query.get("head_sha") === head) return { workflow_runs: syncChecks().map((r) => ({ ...r, head_sha: head })) };
        if (path === `/compare/${parent}...${head}`) return { files: Object.keys(files).map((f) => file(f)) };
        if (path === "/issues/7/comments") return [];
      });
      const result = await replay({ ...headRun, head_sha: head }, "workflow_dispatch", { pr: "7" }, undefined, env);
      assert.equal(posts.get(head), state, `${name}: ${result.out}`);
      assert.match(statuses.get(head).description, why, name);
    }
  });
});

test("macrevb-1837-1: labelled data-sync needs both exact-head reviews", () => {
  const p = syncPr({ labels: [{ name: "high-risk" }] });
  const mac = [comment(v("merge", H, "macrevb"))];
  const other = [comment(v("merge", H, "macrev2"))];
  const clean = { state: "pass" };
  const checked = (more) => evalSync({ p, codexAutoReview: true, ...more });
  assert.match(checked({ comments: mac }).why, /clean Codex review at the exact head/);
  assert.equal(checked({ comments: mac }).state, R.PENDING);
  assert.match(checked({ comments: other, codex: clean }).why, /macrevb VERDICT merge at the exact head/);
  assert.equal(checked({ comments: other, codex: clean }).state, R.PENDING);
  assert.equal(checked({ comments: mac, codex: { state: "block", why: "Codex P1" } }).state, R.FAILURE);
  assert.equal(checked({ comments: mac, codex: clean }).state, R.SUCCESS);
  assert.equal(evalSync({ p, comments: mac }).state, R.SUCCESS, "flag unset");
  assert.equal(evalSync({ codexAutoReview: true }).state, R.SUCCESS, "unlabelled data-sync still uses its usual review");
});

test("D901: connector-only data sync still needs provenance and both dispatched checks", () => {
  const checked = (over) => evalSync({ comments: [], localScope: "off", ...over });
  const clean = { state: "pass" };
  assert.equal(checked().state, R.PENDING);
  assert.equal(checked({ codex: clean }).state, R.SUCCESS);
  assert.equal(checked({ codex: clean, runs: syncChecks(".github/workflows/ci.yml") }).state, R.PENDING);
  assert.equal(checked({ codex: clean, commit: syncCommit({ parents: [{ sha: OLDER }] }) }).state, R.FAILURE);
  assert.equal(checked({ comments: [comment(C.fallbackBody("timeout", H)), comment(v("merge", H, "ghsol"))] }).state, R.SUCCESS);
});

test("data-sync: with a REVIEWER assignment only the assigned lane's merge admits the PR", () => {
  const rv = comment("REVIEWER: macrevd");
  assert.equal(evalSync({ comments: [rv, comment(v("merge", H, "macrev2"))] }).state, R.FAILURE, "unassigned lane's merge does not admit");
  assert.equal(evalSync({ comments: [rv, comment(v("merge", H, "macrevd"))] }).state, R.SUCCESS);
  assert.equal(evalSync({ comments: [rv, comment(v("merge", H, "macrevd")), comment(v("block", H, "macrevd"))] }).state, R.FAILURE, "assigned block fails");
  for (const bad of ["sonnet", "nosuchlane"]) {
    assert.equal(evalSync({ comments: [comment(`REVIEWER: ${bad}`), comment(v("merge", H, bad)), comment(v("merge", H, "macrev2"))] }).state, R.FAILURE, `assigned ${bad} does not admit`);
  }
  assert.equal(evalSync({ comments: [comment("REVIEWER: macrevc"), comment(v("merge", H, "macrevc"))] }).state, R.SUCCESS, "Terra is fine on tier 1");
  assert.equal(evalSync({ files: [file("cli/internal/quota/kimi.go")], comments: [comment("REVIEWER: macrevc"), comment(v("merge", H, "macrevc"))] }).state, R.FAILURE, "Terra cannot admit a tier 2 data-sync PR");
  assert.equal(evalSync({ comments: [comment(v("merge", H, "macrev2"))] }).state, R.SUCCESS, "no REVIEWER keeps old behaviour");
});

test("data-sync: ci.yml and repo-checks.yml stay required; dispatched runs on the branch count, a fork's or another branch's do not", () => {
  assert.equal(evalSync({ runs: [] }).state, R.PENDING, "no checks yet");
  assert.equal(evalSync({ runs: syncChecks(".github/workflows/ci.yml") }).state, R.PENDING, "repo-checks missing");
  assert.equal(evalSync({ runs: syncChecks(".github/workflows/repo-checks.yml") }).state, R.PENDING, "ci.yml missing");
  const [ci, rc] = syncChecks();
  assert.equal(evalSync({ runs: [{ ...ci, head_repository: { full_name: "evil/modelplan" } }, rc] }).state, R.PENDING, "fork run ignored");
  assert.equal(evalSync({ runs: [{ ...ci, head_branch: "main" }, rc] }).state, R.PENDING, "other branch ignored");
  assert.equal(evalSync({ runs: [{ ...ci, status: "in_progress", conclusion: null }, rc] }).state, R.PENDING);
  assert.equal(evalSync({ runs: [ci, { ...rc, conclusion: "failure" }] }).state, R.FAILURE);
});

test("data-sync: the run is bound to the PR (parent = run head, PR opened during the run) and the file list is not truncated", () => {
  assert.equal(evalSync({ commit: syncCommit({ parents: [{ sha: "d".repeat(40) }] }) }).state, R.FAILURE, "parent is not the run's checkout");
  assert.equal(evalSync({ run: syncRun({ head_sha: undefined }) }).state, R.FAILURE);
  assert.equal(evalSync({ run: syncRun({ updated_at: "2026-11-08T01:00:03Z" }) }).state, R.FAILURE, "PR opened after the run ended");
  assert.equal(evalSync({ run: syncRun({ created_at: "2026-11-08T01:00:10Z", updated_at: "2026-11-08T01:09:00Z" }) }).state, R.FAILURE, "PR opened before the run started");
  assert.equal(evalSync({ files: Array.from({ length: R.FILE_LIST_LIMIT }, (_, i) => file(`data/f${i}.json`)) }).state, R.FAILURE, "file list at the API cap");
  assert.equal(evalSync({ files: Array.from({ length: R.FILE_LIST_LIMIT - 1 }, (_, i) => file(`data/f${i}.json`)) }).state, R.SUCCESS);
});

test("data-sync: a failing run or status on the head still fails; a GPT block still blocks", () => {
  assert.equal(evalSync({ runs: [...syncChecks(), run(".github/workflows/u6-engine-store-core.yml", "failure", 9, "completed", { head_branch: `data/sync-0.5.21-${RUN_ID}`, pull_requests: [] })] }).state, R.FAILURE);
  assert.equal(evalSync({ comments: [comment(v("merge", H, "")), comment(v("block", H, "macrevc"))] }).state, R.FAILURE);
  assert.equal(evalSync({ comments: [comment(v("merge", H, "")), comment(v("block", H, "glm"))] }).state, R.SUCCESS, "D243: a GLM block is input");
});

test("data-sync: a file outside data/ fails, including a rename from outside", () => {
  assert.equal(evalSync({ files: [file("data/a.json"), file("scripts/data-sync.mjs")] }).state, R.FAILURE);
  assert.equal(evalSync({ files: [file("data/a.json", { previous_filename: "cli/main.go" })] }).state, R.FAILURE);
  assert.equal(evalSync({ files: [file("data/../cli/main.go")] }).state, R.FAILURE);
  assert.equal(evalSync({ files: [file("database/a.json")] }).state, R.FAILURE);
  assert.equal(evalSync({ files: [] }).state, R.FAILURE);
});

test("data-sync: a fork fails", () => {
  const fork = { sha: H, ref: `data/sync-0.5.21-${RUN_ID}`, repo: { full_name: "evil/modelplan" } };
  assert.equal(evalSync({ p: syncPr({ head: fork }) }).state, R.FAILURE);
  assert.equal(evalSync({ run: syncRun({ head_repository: { full_name: "evil/modelplan" } }) }).state, R.FAILURE);
  assert.equal(evalSync({ p: syncPr({ base: { ref: "main", repo: { full_name: "evil/modelplan" } } }) }).state, R.FAILURE);
});

test("data-sync: a wrong branch name or a run that is not this PR's data-sync run fails", () => {
  const branch = (ref) => ({ sha: H, ref, repo: { full_name: "modelplan/modelplan" } });
  for (const ref of ["data/other-0.5.21-4242", "feature/data/sync-0.5.21-4242", "data/sync-0.5.21", "data/sync-0.5.21-4242x", "claude/x"])
    assert.equal(evalSync({ p: syncPr({ head: branch(ref) }) }).state, R.FAILURE, ref);
  assert.equal(evalSync({ run: syncRun({ id: 1 }) }).state, R.FAILURE, "run id differs from the branch");
  assert.equal(evalSync({ run: syncRun({ path: ".github/workflows/ci.yml" }) }).state, R.FAILURE);
  assert.equal(evalSync({ run: syncRun({ event: "pull_request" }) }).state, R.FAILURE);
  assert.equal(evalSync({ run: syncRun({ head_branch: "feature/x" }) }).state, R.FAILURE);
  assert.equal(evalSync({ run: syncRun({ created_at: "2026-11-08T02:00:00Z" }) }).state, R.FAILURE, "run after the PR");
  assert.equal(evalSync({ run: null }).state, R.FAILURE);
});

test("data-sync: a missing, stale, foreign or non-merge VERDICT fails", () => {
  assert.equal(evalSync({ comments: [] }).state, R.FAILURE);
  assert.equal(evalSync({ comments: [comment(v("merge", OLD, ""))] }).state, R.FAILURE, "stale head");
  assert.equal(evalSync({ comments: [comment(v("merge", H, ""), { login: "someone", id: 5 })] }).state, R.FAILURE, "not trusted");
  assert.equal(evalSync({ comments: [comment(v("merge", H, ""), BOT)] }).state, R.FAILURE, "the bot cannot approve itself");
  assert.equal(evalSync({ comments: [comment(`REVIEW-TIER: 0`)] }).state, R.FAILURE, "tier override is not a verdict");
});

test("data-sync: an author other than the bot or guanbear fails, and a bot lookalike fails", () => {
  for (const user of [{ login: "someone", id: 5 }, { login: "github-actions[bot]", id: 1 }, { login: "github-actions", id: 41898282 }, { login: "dependabot[bot]", id: 49699333 }])
    assert.equal(evalSync({ p: syncPr({ user }) }).state, R.FAILURE, user.login);
  assert.equal(evalSync({ commit: syncCommit({ author: { login: "someone", id: 5 } }) }).state, R.FAILURE, "head commit author");
  assert.equal(evalSync({ commit: syncCommit({ author: ME }) }).state, R.FAILURE, "head commit by guanbear on a bot PR");
  assert.equal(evalSync({ commit: syncCommit({ sha: OLD }) }).state, R.FAILURE, "commit is not the head");
  assert.equal(evalSync({ commit: syncCommit({ parents: [{}, {}] }) }).state, R.FAILURE, "merge commit");
  assert.equal(evalSync({ commit: null }).state, R.FAILURE);
});

test("data-sync: guanbear's own PR and any other PR keep today's rules", () => {
  assert.equal(evalPr({ files: [file("data/a.json")], comments: [comment(v("merge"))], runs: [] }).state, R.SUCCESS, "GitHub requires native CI for an ordinary PR");
  const r = evalPr({ p: pr({ user: { login: "someone", id: 5 } }) });
  assert.equal(r.state, R.FAILURE);
  assert.match(r.why, /not a trusted same-repository PR/);
  assert.equal(R.dataSyncRunId(pr({ user: { login: "someone", id: 5 }, head: { sha: H, ref: "data/sync-1-2", repo: { full_name: "modelplan/modelplan" } } })), null);
});

test("an action_required run never ran: it is skipped when picking the latest run, so it cannot fail or pass a head", () => {
  const held = (path, id) => run(path, "action_required", id, "completed", { head_branch: `data/sync-0.5.21-${RUN_ID}` });
  const checks = syncChecks();
  // A data-sync PR: newer pull_request runs held for approval next to the executed dispatched runs.
  const r = evalSync({ runs: [...checks, held(".github/workflows/ci.yml", 50), held(".github/workflows/repo-checks.yml", 51)] });
  assert.equal(r.state, R.SUCCESS, r.why);
  // Only held runs: nothing executed, so pending, never success.
  const only = evalSync({ runs: [held(".github/workflows/ci.yml", 50), held(".github/workflows/repo-checks.yml", 51)] });
  assert.equal(only.state, R.PENDING, only.why);
  assert.equal(evalPr({ comments: [comment(v("merge"))], runs: [run(".github/workflows/ci.yml", "action_required", 5)] }).state, R.SUCCESS, "GitHub keeps the required check pending for an ordinary PR");
  // A held run newer than an executed failure does not hide the failure.
  const failed = evalSync({ runs: [{ ...checks[0], conclusion: "failure", id: 3 }, checks[1], held(".github/workflows/ci.yml", 60)] });
  assert.equal(failed.state, R.FAILURE, failed.why);
  assert.equal(R.ciState([run(".github/workflows/ci.yml", "failure", 3), run(".github/workflows/ci.yml", "action_required", 9)]).state, R.FAILURE);
  assert.equal(R.ciState([run(".github/workflows/ci.yml", "success", 3), run(".github/workflows/ci.yml", "action_required", 9)]).state, R.SUCCESS);
});

test("D239: reader, detection and metric PRs name the reference app they follow, or none with a reason (advisory, D243)", () => {
  const ok = (body, files, extra = {}) => evalPr({ p: pr({ body, ...extra }), files, rawPort: true, portRefs: new Proxy({}, { get: () => "ok" }), comments: [comment(v("merge", H, "macrev2")), comment(`GLMREV: OK @ ${H}`)], verified: () => true });
  // Scope: the reader packages and the reader-cause copy table; everything else is untouched by the rule.
  for (const p of ["cli/internal/quota/claude.go", "cli/internal/detect/catalogue.go", "cli/internal/localusage/codex.go",
    "cli/internal/speed/summary.go", "cli/internal/consent/consent.go", "cli/internal/quota/claude_test.go",
    "desktop/native/ModelPlanSettings/Sources/ModelPlanSettings/ReaderCauseTable.swift", "desktop/cockpit/src/reader-causes.ts"])
    assert.equal(R.referenceTouch([p]), true, p);
  for (const p of ["cli/internal/quotafix/a.go", "cli/internal/appserver/plugin.go", "docs/readers/integration-standard.md",
    "desktop/native/ModelPlanSettings/Sources/ModelPlanSettings/Catalogue.swift", "scripts/merge-gates/rules.mjs"])
    assert.equal(R.referenceTouch([p]), false, p);

  const reader = [file("cli/internal/quota/kimi.go")];
  // D507: the reader group is enforced, a missing or malformed line fails (the widget and shell groups stay advisory below).
  const missing = ok("Scenarios: none", reader);
  assert.equal(missing.state, R.FAILURE);
  assert.match(missing.why, /reader PR: no Reference: line \(D239\)/);
  const draft = evalPr({ p: pr({ draft: true, body: "Scenarios: none" }), files: reader, rawPort: true });
  assert.equal(draft.state, R.PENDING, "a draft only waits");
  assert.match(draft.why, /^draft/);
  assert.doesNotMatch(draft.why, /Reference/);
  // A renamed-away reader file counts too.
  const renamed = ok("Scenarios: none", [file("cli/internal/old/a.go", { previous_filename: "cli/internal/detect/a.go" })]);
  assert.equal(renamed.state, R.FAILURE);
  assert.match(renamed.why, /no Reference: line/);
  // Out of scope: no line needed.
  assert.equal(ok("Scenarios: none", [file("cli/internal/appserver/plugin.go")]).state, R.SUCCESS);
  assert.doesNotMatch(ok("Scenarios: none", [file("cli/internal/appserver/plugin.go")]).why, /Reference/);

  const good = {
    "Reference: CodexBar@0827f30 Sources/CodexBarCore/Providers/Claude/ClaudeUsageFetcher.swift": [["CodexBar", "0827f30"]],
    "Reference: Pulse@v1.12.4 Sources/Pulse/Providers/Kiro.swift; ccusage@e42e1b4 src/data-loader.ts": [["Pulse", "v1.12.4"], ["ccusage", "e42e1b4"]],
    "**Reference:** Token Monitor@0c7dd85 docs/providers/codex.md": [["TokenMonitor", "0c7dd85"]],
    "Reference: token-monitor@0c7dd85 src/providers/codex.js, src/providers/shared.js": [["TokenMonitor", "0c7dd85"]],
    "Reference: tokei@1.2.0 README.md": [["Tokei", "1.2.0"]],
    "Reference: none (process reasons here, long enough)": [],
    "Reference: None (test-only refactor; behaviour unchanged)": [],
  };
  for (const [line, refs] of Object.entries(good)) {
    const parsed = R.parseReference(`Intro\n${line}\nReference: nonsense`);
    assert.equal(parsed.malformed, null, line);
    assert.deepEqual(parsed.refs.map((r) => [r.app, r.ref]), refs, line);
    const body = `Scenarios: none\n${line}\nPorted from:\n- CodexBar@0827f30 Sources/a.swift:f -> cli/internal/quota/kimi.go:g\nDeviations: none`;
    const r = ok(body, reader, parsed.none ? { labels: [{ name: R.PORT_NONE_LABEL }] } : {});
    assert.equal(r.state, R.SUCCESS, `${line}: ${r.why}`);
    assert.doesNotMatch(r.why, /Reference/, line);
  }
  for (const line of [
    "Reference:",
    "Reference: none",
    "Reference: none ()",
    "Reference: none, CodexBar is close",
    "Reference: CodexBar",
    "Reference: CodexBar@0827f30",
    "Reference: CodexBar 0827f30 Sources/a.swift",
    "Reference: CodexBar@main Sources/a.swift",
    "Reference: Tokscale@abc1234 src/a.ts",
    "Reference: Bifrost@abc1234 src/a.ts",
    "Reference: CodexBar@0827f30 the Claude fetcher",
    "Reference: CodexBar@0827f30 Sources/a.swift; Pulse",
    "References: CodexBar@0827f30 Sources/a.swift",
  ]) {
    const r = ok(`Scenarios: none\n${line}`, reader, { labels: [{ name: R.PORT_NONE_LABEL }] });
    assert.equal(r.state, R.FAILURE, line);
    assert.match(r.why, /(Reference: line (malformed|none needs)|no Reference: line)/, line);
  }
  // none needs a reason of 20+ characters.
  for (const line of ["Reference: none (process)", "Reference: none (too short)"]) {
    const r = ok(`Scenarios: none\n${line}`, reader);
    assert.match(r.why, /Reference: line none needs a reason of at least 20 characters \(D239\)/, line);
  }
  assert.equal(R.parseReference("Reference: none (nineteen chars!!!)").malformed !== null, true);
  assert.equal(R.parseReference("Reference: none (exactly twenty chars)").malformed, null);
  assert.equal(R.parseReference("no line").declared, false);
  assert.equal(R.parseReference("References: #12").declared, false, "a References line is not the declaration");
});

product.test("D507 per tool: a mapped file needs its primary cited with the file as destination, the secondary needs a deviation, a new adapter fails", () => {
  const all = new Proxy({}, { get: () => "ok" });
  const ok = (body, paths, labels = []) => evalPr({ p: pr({ body, labels }), files: paths.map((p) => file(p)), rawPort: true, portRefs: all, comments: [comment(v("merge", H, "macrev2")), comment(`GLMREV: OK @ ${H}`)], verified: () => true });
  const KIMI = "cli/internal/quota/kimi.go";
  const body = (app, deviations = "none", dests = [KIMI]) => `Scenarios: none\nReference: ${app}@0827f30 a/b.swift\nPorted from:\n${dests.map((d) => `- ${app}@0827f30 a/b.swift:f -> ${d}:g`).join("\n")}\nDeviations: ${deviations}`;
  const kimi = [KIMI];
  // the primary (kimi quota: CodexBar) passes
  assert.equal(ok(body("CodexBar"), kimi).state, R.SUCCESS);
  // another panel app is not the primary: fails and names the primary
  const wrong = ok(body("ccusage"), kimi);
  assert.equal(wrong.state, R.FAILURE);
  assert.match(wrong.why, /per-tool reference \(D507\): cli\/internal\/quota\/kimi\.go \(kimi\/quota or kimi\/credential\) needs a Ported from line with it as destination, citing CodexBar Sources\/CodexBarCore\/Providers\/Kimi/);
  // codex quota: CodexBar is primary, Pulse the secondary (#3171); the secondary needs a deviation naming the primary
  const codex = ["cli/internal/quota/codexaccount.go"];
  assert.equal(ok(body("CodexBar", "none", codex), codex).state, R.SUCCESS);
  const second = ok(body("Pulse", "none", codex), codex);
  assert.equal(second.state, R.FAILURE);
  assert.match(second.why, /cites only the secondary: add a Deviations line naming CodexBar and why/);
  assert.equal(ok(body("Pulse", "not CodexBar's sign-in fallback because Pulse treats 403 like 401", codex), codex).state, R.SUCCESS);
  assert.equal(ok(body("Pulse", "we keep the old retry because the binary may move", codex), codex).state, R.FAILURE, "the deviation must name the primary");
  // Tokei is never a primary or secondary for code
  assert.equal(ok(body("Tokei"), kimi).state, R.FAILURE);
  // the vendor client is the primary for ZCode reset cards
  const reset = ["cli/internal/quota/zcode_reset.go"];
  assert.equal(ok(body("ZCode", "none", reset), reset).state, R.SUCCESS);
  assert.equal(ok(body("CodexBar", "none", reset), reset).state, R.FAILURE);
  // a path in two aspects passes (claude credential agent: credential and quota, both CodexBar)
  const agent = ["cli/internal/quota/claude_credential_agent.go"];
  assert.equal(ok(body("CodexBar", "none", agent), agent).state, R.SUCCESS);
  // 1410-8: evidence is per changed file: a citation naming another destination does not cover the file
  const other = ok(body("CodexBar"), [KIMI, "cli/internal/quota/minimax.go"]);
  assert.equal(other.state, R.FAILURE);
  assert.match(other.why, /minimax\.go .* needs a Ported from line with it as destination/);
  assert.equal(ok(body("CodexBar", "none", [KIMI, "cli/internal/quota/minimax.go"]), [KIMI, "cli/internal/quota/minimax.go"]).state, R.SUCCESS);
  assert.equal(ok(body("CodexBar", "none", ["cli/internal/quota/unrelated.go"]), kimi).state, R.FAILURE, "the primary cited for an unrelated destination fails");
  assert.equal(ok(body("CodexBar", "none", [KIMI, "cli/internal/quota/kiro.go"]), [KIMI, "cli/internal/quota/kiro.go"]).state, R.FAILURE, "kiro quota needs Pulse for its own file");
  // an unknown tool (a new adapter) fails with the fixed message, even with a valid port block
  const fresh = ok(body("CodexBar", "none", ["cli/internal/quota/newtool.go"]), ["cli/internal/quota/newtool.go"]);
  assert.equal(fresh.state, R.FAILURE);
  assert.match(fresh.why, /new adapter: add the tool's entry to reference-map\.json tools first \(see integration-standard\.md section 3a\): cli\/internal\/quota\/newtool\.go/);
  assert.match(ok(body("CodexBar"), ["cli/internal/localusage/newtool_history.go"]).why, /new adapter: add the tool's entry/);
  // 1410-7: a Tool: line never turns an unclassified path into a known one
  const newPath = ["cli/internal/quota/newtool.go"];
  const declared = ok(`${body("CodexBar", "none", newPath)}\nTool: kimi/quota`, newPath);
  assert.equal(declared.state, R.FAILURE);
  assert.match(declared.why, /new adapter: add the tool's entry/);
  assert.match(ok(`${body("CodexBar", "none", newPath)}\nTool: newtool/quota`, newPath).why, /new adapter: add the tool's entry/);
  // shared, test and Markdown files need no tool entry; a Tool: line binds a shared file to one tool and needs its destination line
  const shared = ["cli/internal/quota/quota.go"];
  assert.equal(ok(body("CodexBar"), [...shared, "cli/internal/quota/newtool_test.go", "cli/internal/quota/AGENTS.md"]).state, R.SUCCESS);
  assert.equal(ok(`${body("CodexBar", "none", shared)}\nTool: kimi/quota`, shared).state, R.SUCCESS);
  // two declared aspects with different primaries: either one passes
  assert.equal(ok(`${body("Pulse", "none", shared)}\nTool: kimi/quota, kiro/quota`, shared).state, R.SUCCESS);
  assert.equal(ok(`${body("Pulse", "none", shared)}\nTool: kimi/quota`, shared).state, R.FAILURE, "the declared tool's primary is required");
  assert.equal(ok(`${body("CodexBar")}\nTool: kimi/quota`, shared).state, R.FAILURE, "and the shared file needs its own destination line");
  assert.match(ok(`${body("CodexBar", "none", shared)}\nTool: newtool/quota`, shared).why, /new adapter: add the tool's entry.*names no entry/);
  // a Reference: none PR with the label still skips the per-tool rule (coordinator decision)
  assert.equal(ok("Scenarios: none\nReference: none (no reference covers this tool at all)", newPath, [{ name: R.PORT_NONE_LABEL }]).state, R.SUCCESS);
  // the map itself: every tool aspect names a primary the reference list knows, no Tokei, and every Go file of today is mapped or shared
  const map = JSON.parse(readFileSync(join(root, "scripts/merge-gates/reference-map.json"), "utf8"));
  for (const tl of map.tools) for (const [name, a] of Object.entries(tl.aspects)) {
    assert.ok(map.repos[a.primary.app] && a.primary.app !== "Tokei", `${tl.tool}/${name} primary`);
    if (a.secondary) assert.ok(map.repos[a.secondary.app] && a.secondary.app !== "Tokei", `${tl.tool}/${name} secondary`);
  }
  // #3171: one subscription, one primary and one fixed secondary for the whole chain. Only an aspect that states a
  // reason (another data source, or a red line) may follow another app.
  const CHAINS = { codex: ["CodexBar", "Pulse"], claude: ["CodexBar", "Pulse"], zcode: ["TokenMonitor", "Pulse"], antigravity: ["TokenMonitor", "Pulse"], copilot: ["CodexBar", "Pulse"], kiro: ["Pulse", "CodexBar"] };
  for (const [tool, [primary, secondary]] of Object.entries(CHAINS)) {
    const tl = map.tools.find((t) => t.tool === tool);
    assert.equal(tl.selection.app, primary, `${tool} selection`);
    assert.equal(tl.aspects.quota.reason, undefined, `${tool}/quota is never a split`);
    for (const [name, a] of Object.entries(tl.aspects)) {
      if (a.reason !== undefined) { assert.ok(a.reason.length >= map.noneReasonMinLength, `${tool}/${name} reason`); continue; }
      assert.equal(a.primary.app, primary, `${tool}/${name} primary`);
      assert.equal(a.secondary?.app, secondary, `${tool}/${name} secondary`);
    }
  }
  const tracked = execFileSync("git", ["ls-files", "cli/internal/quota", "cli/internal/detect", "cli/internal/localusage", "cli/internal/speed"], { cwd: root, encoding: "utf8" }).split("\n").filter(Boolean);
  for (const p of tracked.filter((f) => /\.go$/.test(f) && !/_test\.go$/.test(f))) {
    assert.doesNotMatch(ok(body("CodexBar"), [p]).why, /new adapter/, `${p} is mapped to no tool and not shared: add it to reference-map.json`);
  }
});


test("D507 original: a Ported from 'original' line exempts that destination file only", () => {
  const all = new Proxy({}, { get: () => "ok" });
  const ok = (body, paths) => evalPr({ p: pr({ body }), files: paths.map((p) => file(p)), rawPort: true, portRefs: all, comments: [comment(v("merge", H, "macrev2")), comment(`GLMREV: OK @ ${H}`)], verified: () => true });
  const KIMI = "cli/internal/quota/kimi.go";
  const LOCK = "cli/internal/quota/zaiconfig_state.go";   // tool-mapped (zai), so it needs a citation unless declared original
  const PORTED = `- CodexBar@0827f30 a/b.swift:f -> ${KIMI}:g`;
  const ORIG = `- original -> ${LOCK}: ModelPlan-original retry timing, no reference app has one`;
  const body = (...lines) => `Scenarios: none\nReference: CodexBar@0827f30 a/b.swift\nPorted from:\n${lines.join("\n")}\nDeviations: none`;
  // the original file passes with no port citation; the ported file beside it is still checked
  assert.equal(ok(body(PORTED, ORIG), [KIMI, LOCK]).state, R.SUCCESS);
  assert.equal(ok(body(ORIG), [LOCK]).state, R.SUCCESS);
  const unported = ok(body(ORIG), [KIMI, LOCK]);
  assert.equal(unported.state, R.FAILURE);
  assert.match(unported.why, /kimi\.go .* needs a Ported from line/);
  // without the line the original file still fails
  assert.equal(ok(body(PORTED), [KIMI, LOCK]).state, R.FAILURE);
  // a short or empty reason is malformed
  for (const bad of [`- original -> ${LOCK}: too short`, `- original -> ${LOCK}:`, `- original -> ${LOCK}: nineteen chars!!!!`]) {
    const r = ok(body(PORTED, bad), [KIMI, LOCK]);
    assert.equal(r.state, R.FAILURE, bad);
    assert.match(r.why, /Ported from: block has an 'original' line/, bad);
  }
  // a path not changed in the diff is rejected
  const stray = ok(body(PORTED, `- original -> cli/internal/detect/other.go: ModelPlan-original retry timing, no reference app`), [KIMI]);
  assert.equal(stray.state, R.FAILURE);
  assert.match(stray.why, /'original' names a path not changed in this PR: cli\/internal\/detect\/other\.go/);
  // macrevb-1474-1: an unmapped (new adapter) file stays a failure even when declared original
  const NEWAD = "cli/internal/quota/brandnewtool.go";
  const na = ok(body(PORTED, `- original -> ${NEWAD}: ModelPlan-original adapter with no reference app`), [KIMI, NEWAD]);
  assert.equal(na.state, R.FAILURE);
  assert.match(na.why, /new adapter/);
  // macrevb-1474-2: the reference-none-ok waiver still validates an original line it is given
  const waived = (...lines) => evalPr({ p: pr({ body: `Scenarios: none\nReference: none (no reference app does this at all)\nPorted from:\n${lines.join("\n")}\nDeviations: none`, labels: [{ name: R.PORT_NONE_LABEL }] }), files: [file(LOCK)], rawPort: true, portRefs: all, comments: [comment(v("merge", H, "macrev2")), comment(`GLMREV: OK @ ${H}`)], verified: () => true });
  assert.equal(waived(ORIG).state, R.SUCCESS, "valid original under the waiver");
  assert.equal(waived(`- original -> ${LOCK}: too short`).state, R.FAILURE);
  assert.equal(waived(`- original -> ${LOCK}:`).state, R.FAILURE);
  assert.equal(waived(`- original -> cli/internal/quota/elsewhere.go: ModelPlan-original retry timing, no reference app`).state, R.FAILURE);
  assert.equal(evalPr({ p: pr({ body: "Scenarios: none\nReference: none (no reference app does this at all)", labels: [{ name: R.PORT_NONE_LABEL }] }), files: [file(LOCK)], rawPort: true, portRefs: all, comments: [comment(v("merge", H, "macrev2")), comment(`GLMREV: OK @ ${H}`)], verified: () => true }).state, R.SUCCESS, "legacy waiver body unchanged");
  const p = R.parsePorted(body(PORTED, ORIG));
  assert.deepEqual(p.originals.map((o) => o.ours), [LOCK]);
  assert.equal(p.entries.length, 1);
});
test("D507: reader PRs need Ported from and Deviations blocks, existing citations, and the label for none", async () => {
  const reader = [file("cli/internal/quota/kimi.go")];
  const ok = (body, { refs = PORTED_REFS, labels } = {}) => evalPr({ p: pr({ body, ...(labels ? { labels } : {}) }), files: reader, rawPort: true, portRefs: refs, comments: [comment(v("merge", H, "macrev2")), comment(`GLMREV: OK @ ${H}`)], verified: () => true });
  const REF = "Reference: CodexBar@0827f30 Sources/a.swift";
  const PORT = "Ported from:\n- CodexBar@0827f30 Sources/a.swift:f -> cli/internal/quota/kimi.go:g";
  // all present: passes
  assert.equal(ok(`${REF}\n${PORT}\nDeviations: none`).state, R.SUCCESS);
  assert.equal(ok(`${REF}\n**Ported from:**\n* CodexBar@0827f30 Sources/a.swift:f -> cli/internal/quota/kimi.go:g\n\n**Deviations:**\n- no token refresh because we never renew credentials`).state, R.SUCCESS);
  // 1. missing or empty Ported from / Deviations fail with a clear message
  const miss = (body, re) => { const r = ok(body); assert.equal(r.state, R.FAILURE, body); assert.match(r.why, re, body); };
  miss(`${REF}\nDeviations: none`, /no Ported from: block \(D507\)/);
  miss(`${REF}\nPorted from:\n\nDeviations: none`, /Ported from: block is empty/);
  miss(`${REF}\nPorted from:\nDeviations: none`, /Ported from: block is empty/);
  miss(`${REF}\nPorted from:\n- CodexBar@0827f30 Sources/a.swift\nDeviations: none`, /Ported from: block has a malformed line/);
  miss(`${REF}\nPorted from:\n- Tokscale@0827f30 a.ts:f -> cli/internal/quota/kimi.go:g\nDeviations: none`, /malformed line/);
  miss(`${REF}\nPorted from:\n- CodexBar@main Sources/a.swift:f -> cli/internal/quota/kimi.go:g\nDeviations: none`, /malformed line/);
  miss(`${REF}\n${PORT}`, /no Deviations: block \(D507\)/);
  miss(`${REF}\n${PORT}\nDeviations:`, /Deviations: block is empty/);
  miss(`${REF}\n${PORT}\nDeviations:\n- we poll every 5s`, /Deviations: block needs a reason/);
  miss(`${REF}\n${PORT}\nDeviations:\n- none, but also a thing`, /Deviations: block needs a reason/);
  // the PR template's comments are not a declaration
  miss(`${REF}\n<!-- Ported from:\n- CodexBar@0827f30 Sources/a.swift:f -> cli/internal/quota/kimi.go:g -->\nDeviations: none`, /no Ported from: block/);
  // blocks stop at the next field
  const parsed = R.parsePorted(`${PORT}\nDeviations: none\nScenarios: none`);
  assert.deepEqual(parsed.entries.map((e) => [e.app, e.repo, e.sha, e.path, e.fn, e.ours, e.oursFn]), [["CodexBar", "steipete/CodexBar", "0827f30", "Sources/a.swift", "f", "cli/internal/quota/kimi.go", "g"]]);
  assert.equal(R.parseDeviations("Deviations: none").none, true);
  assert.equal(R.parseDeviations("Deviations: None.").none, true);
  // 2. citations: a missing file fails, an unreadable lookup waits, no lookup waits
  const missing = ok(`${REF}\n${PORT}\nDeviations: none`, { refs: { "CodexBar@0827f30 Sources/a.swift": "missing" } });
  assert.equal(missing.state, R.FAILURE);
  assert.match(missing.why, /cited reference not found: CodexBar@0827f30 Sources\/a\.swift/);
  for (const refs of [{ "CodexBar@0827f30 Sources/a.swift": "error" }, {}, null]) {
    const r = ok(`${REF}\n${PORT}\nDeviations: none`, { refs });
    assert.equal(r.state, R.PENDING, JSON.stringify(refs));
    assert.match(r.why, /citations not verified yet/);
  }
  assert.equal(ok(`${REF}\n${PORT}\nDeviations: none`, { refs: new Map([["CodexBar@0827f30 Sources/a.swift", "ok"]]) }).state, R.SUCCESS, "a Map works too");
  // a failure outranks an unreadable lookup elsewhere; a Sol block still blocks first
  assert.equal(ok(`${REF}\nDeviations: none`, { refs: null }).state, R.FAILURE);
  // 3. none passes only with the label
  const none = `Reference: none (no equivalent in any reference app)`;
  const bare = ok(none);
  assert.equal(bare.state, R.FAILURE);
  assert.match(bare.why, /needs the reference-none-ok label \(D507\)/);
  assert.equal(ok(none, { labels: [{ name: "reference-none-ok" }] }).state, R.SUCCESS);
  assert.equal(ok(none, { labels: [{ name: "priority:P1" }] }).state, R.FAILURE, "another label does not do it");
  assert.equal(ok("Reference: none (short)", { labels: [{ name: "reference-none-ok" }] }).state, R.FAILURE, "the label does not excuse a malformed line");
  // wrong app still fails
  assert.match(ok(`Reference: Stats@v2.11.0 a/b.swift\n${PORT}\nDeviations: none`).why, /reader PR must follow/);
  // out-of-scope paths are untouched, and the other groups stay advisory
  assert.equal(evalPr({ p: pr({ body: "Scenarios: none" }), files: [file("cli/internal/appserver/plugin.go")], rawPort: true, comments: [comment(v("merge", H, "macrev2")), comment(`GLMREV: OK @ ${H}`)], verified: () => true }).state, R.SUCCESS);
  const widget = evalPr({ p: pr({ body: "Scenarios: none" }), files: [file("desktop/native/ModelPlanDock/Native/DockCardView.swift")], rawPort: true, comments: [comment(v("merge", H, "macrev2")), comment(`GLMREV: OK @ ${H}`)], verified: () => true });
  assert.equal(widget.state, R.SUCCESS);
  assert.match(widget.why, /info: .*widget PR: no Reference: line/);

  // port-refs.mjs: contents API at the sha, errors are not cached, results are
  const { resolveCitations, clearPortCache } = await import("../merge-gates/port-refs.mjs");
  clearPortCache();
  const cite = R.portCitations(`${PORT}\n- Pulse@v1.12.4 Sources/Pulse/Kiro.swift:run -> cli/internal/quota/kiro.go:read`);
  assert.deepEqual(cite.map((c) => c.repo), ["steipete/CodexBar", "qunqin24/Pulse"]);
  const seen = [];
  let down = true;
  const get = async (url) => { seen.push(url); if (url.includes("Kiro")) { if (down) throw new Error("GET: HTTP 503 x"); return file64("func run() {}"); } if (url.includes("a.swift")) throw new Error("GET: HTTP 404 not found"); return {}; };
  const file64 = (s) => ({ encoding: "base64", content: Buffer.from(s).toString("base64") });
  const first = await resolveCitations(cite, get);
  assert.equal(first.get("CodexBar@0827f30 Sources/a.swift"), "missing");
  assert.equal(first.get("Pulse@v1.12.4 Sources/Pulse/Kiro.swift"), "error", "a 5xx is unreadable, not missing");
  assert.ok(seen.includes("https://api.github.com/repos/steipete/CodexBar/contents/Sources/a.swift?ref=0827f30"), seen.join());
  down = false;
  const again = await resolveCitations(cite, get);
  assert.equal(again.get("Pulse@v1.12.4 Sources/Pulse/Kiro.swift"), "ok", "an error is retried");
  const n = seen.length;
  await resolveCitations(cite, get);
  assert.equal(seen.length, n, "ok and missing are cached");
  clearPortCache();
});

test("D507 port gate: a cited symbol must appear in the cited file at the cited sha", async () => {
  const { resolveCitations, clearPortCache, symbolNames } = await import("../merge-gates/port-refs.mjs");
  const file64 = (s) => ({ encoding: "base64", content: Buffer.from(s).toString("base64") });
  const SRC = "final class Reader { func fetchQuota() {} static func parseReset() {} }";
  const run = async (line, get) => { clearPortCache(); const c = R.portCitations(`Ported from:\n- ${line} -> cli/internal/quota/kimi.go:g`); return (await resolveCitations(c, get)).get(c[0].key); };
  const get = async () => file64(SRC);
  assert.equal(await run("CodexBar@0827f30 Sources/a.swift:fetchQuota", get), "ok", "found");
  assert.equal(await run("CodexBar@0827f30 Sources/a.swift:fetchQuota()", get), "ok", "call parens stripped");
  assert.equal(await run("CodexBar@0827f30 Sources/a.swift:guessedName", get), "symbol-missing:guessedName", "a guessed name");
  assert.equal(await run("CodexBar@0827f30 Sources/a.swift:fetch", get), "symbol-missing:fetch", "whole word only");
  assert.equal(await run("CodexBar@0827f30 Sources/a.swift:Reader.parseReset", get), "ok", "method form checks the last segment");
  assert.equal(await run("CodexBar@0827f30 Sources/a.swift:fetchQuota,nope", get), "symbol-missing:nope", "several names, one absent");
  assert.equal(await run("CodexBar@0827f30 Sources/a.swift:fetchQuota/parseReset", get), "ok", "several names");
  // two lines naming one file merge their names
  clearPortCache();
  const two = R.portCitations("Ported from:\n- CodexBar@0827f30 Sources/a.swift:fetchQuota -> cli/internal/quota/kimi.go:g\n- CodexBar@0827f30 Sources/a.swift:missingOne -> cli/internal/quota/kimi.go:h");
  assert.equal(two.length, 1);
  assert.equal((await resolveCitations(two, get)).get(two[0].key), "symbol-missing:missingOne");
  // Reference: paths and a Ported line without a symbol keep today's behaviour (no content needed)
  clearPortCache();
  const plain = R.portCitations("Reference: CodexBar@0827f30 Sources/a.swift");
  assert.equal((await resolveCitations(plain, async () => ({}))).get(plain[0].key), "ok");
  // API failure and unreadable content are never a pass
  assert.equal(await run("CodexBar@0827f30 Sources/a.swift:fetchQuota", async () => { throw new Error("GET: HTTP 503 x"); }), "error");
  assert.equal(await run("CodexBar@0827f30 Sources/a.swift:fetchQuota", async () => ({})), "error", "no content, no blob sha");
  // a file too large for the contents API is read through its blob
  const seen = [];
  assert.equal(await run("CodexBar@0827f30 Sources/a.swift:fetchQuota", async (u) => { seen.push(u); return u.includes("/git/blobs/") ? file64(SRC) : { sha: "abc", encoding: "none", content: "" }; }), "ok");
  assert.ok(seen.some((u) => u.endsWith("/git/blobs/abc")));
  assert.deepEqual(symbolNames("A::b(x,y), c.d"), ["b", "d"]);
  clearPortCache();
  // the gate fails with the symbol named, and stays pending on an unreadable file
  const body = "Scenarios: none\nReference: CodexBar@0827f30 Sources/a.swift\nPorted from:\n- CodexBar@0827f30 Sources/a.swift:guess -> cli/internal/quota/kimi.go:g\nDeviations: none";
  const p = (refs) => R.portProblem({ body, labels: [] }, ["cli/internal/quota/kimi.go"], refs);
  assert.match(p({ "CodexBar@0827f30 Sources/a.swift": "symbol-missing:guess" }).fail, /cited symbol not found: CodexBar@0827f30 Sources\/a\.swift: guess/);
  assert.ok(p({ "CodexBar@0827f30 Sources/a.swift": "error" }).pending);
  assert.equal(p({ "CodexBar@0827f30 Sources/a.swift": "ok" }), null);
});

test("D507 port gate round 2 (macrevb-1454-1, -2, -4): empty symbols are malformed, spaced lists and calls parse, a blob 404 is pending", async () => {
  const { resolveCitations, clearPortCache } = await import("../merge-gates/port-refs.mjs");
  const file64 = (s) => ({ encoding: "base64", content: Buffer.from(s).toString("base64") });
  const SRC = "final class Reader { func fetchQuota() {} static func parseReset() {} }";
  const L = (fn) => `Ported from:\n- CodexBar@0827f30 Sources/a.swift:${fn} -> cli/internal/quota/kimi.go:g`;
  // 1: an empty token or list member is malformed, not silently dropped
  for (const fn of ["()", ".", "fetchQuota,", ",fetchQuota", "fetchQuota,,parseReset", "fetchQuota/()"])
    assert.match(R.parsePorted(L(fn)).malformed ?? "", /malformed line/, `empty symbol in '${fn}'`);
  assert.equal(R.parsePorted(L("fetchQuota,parseReset")).malformed, null);
  // 2: a space after the comma or inside call arguments is an ordinary citation
  assert.equal(R.parsePorted(L("fetchQuota, parseReset")).malformed, null);
  assert.equal(R.parsePorted(L("fetchQuota(a, b), parseReset")).malformed, null);
  assert.equal(R.parsePorted(L("fetchQuota(g(a, b), c)")).malformed, null);
  const run = async (fn, get) => { clearPortCache(); const c = R.portCitations(L(fn)); return (await resolveCitations(c, get)).get(c[0].key); };
  const get = async () => file64(SRC);
  assert.equal(await run("fetchQuota, parseReset", get), "ok");
  assert.equal(await run("fetchQuota(a, b), parseReset", get), "ok");
  assert.equal(await run("fetchQuota, nope", get), "symbol-missing:nope", "a missing second name still fails");
  // 4: contents metadata found, blob read 404: pending (error), not cached; a retry with a readable blob checks the symbol
  let readable = false;
  const flaky = async (u) => { if (u.includes("/git/blobs/")) { if (!readable) throw new Error("GET: HTTP 404 x"); return file64(SRC); } return { sha: "abc", encoding: "none", content: "" }; };
  assert.equal(await run("fetchQuota", flaky), "error");
  readable = true;
  const c = R.portCitations(L("fetchQuota"));
  assert.equal((await resolveCitations(c, flaky)).get(c[0].key), "ok", "not cached after the blob error");
  clearPortCache();
  assert.equal(await run("fetchQuota", async () => { throw new Error("GET: HTTP 404 x"); }), "missing", "a 404 on the path itself stays missing");
  clearPortCache();
});

test("D507 round 2: mixed paths keep the advisory advisory; Reference paths resolve; over 40 citations fail at once; empty reasons fail", () => {
  const good = new Proxy({}, { get: () => "ok" });
  const run = (body, paths, refs = good) => evalPr({ p: pr({ body }), files: paths.map((p) => file(p)), rawPort: true, portRefs: refs, comments: [comment(v("merge", H, "macrev2")), comment(`GLMREV: OK @ ${H}`)], verified: () => true });
  const KIMI = "cli/internal/quota/kimi.go";
  const full = (extra = "", ref = "CodexBar@0827f30 Sources/a.swift") => `Scenarios: none\nReference: ${ref}\nPorted from:\n- CodexBar@0827f30 Sources/a.swift:f -> ${KIMI}:g\nDeviations: none${extra}`;
  // 1410-2: valid reader evidence plus a widget file without the widget's reference: passes, the advisory stays a note
  const widget = "desktop/native/ModelPlanDock/Native/DockCardView.swift";
  const mixed = run(full(), [KIMI, widget]);
  assert.equal(mixed.state, R.SUCCESS);
  assert.match(mixed.why, /info: .*widget PR must follow one of Pulse/);
  assert.equal(run("Scenarios: none\nReference: CodexBar@0827f30 Sources/a.swift\nDeviations: none", [KIMI, widget]).state, R.FAILURE, "invalid reader evidence still fails");
  // 1410-3: the Reference line's own paths resolve, independent of Ported from
  const refs = { "CodexBar@0827f30 Sources/a.swift": "ok", "CodexBar@0827f30 Sources/other.swift": "missing" };
  const indep = full("", "CodexBar@0827f30 Sources/a.swift, Sources/other.swift:12-30");
  assert.equal(run(indep, [KIMI], refs).state, R.FAILURE);
  assert.match(run(indep, [KIMI], refs).why, /cited reference not found: CodexBar@0827f30 Sources\/other\.swift/);
  assert.equal(run(indep, [KIMI], { ...refs, "CodexBar@0827f30 Sources/other.swift": "error" }).state, R.PENDING);
  assert.equal(run(indep, [KIMI], { ...refs, "CodexBar@0827f30 Sources/other.swift": "ok" }).state, R.SUCCESS);
  // 1410-4: 41 distinct citations fail immediately with a clear message; 40 resolve
  const many = (n) => Array.from({ length: n }, (_, i) => `Sources/f${i}.swift`).join(", ");
  const over = run(full("", `CodexBar@0827f30 ${many(41)}`), [KIMI]);
  assert.equal(over.state, R.FAILURE);
  assert.match(over.why, /42 distinct citations .* at most 40/);
  assert.equal(run(full("", `CodexBar@0827f30 ${many(39)}`), [KIMI]).state, R.SUCCESS);
  // the resolver resolves every citation up to the limit and none above it
  const cites = (n) => R.portCitations(`Reference: CodexBar@0827f30 ${many(n)}`);
  return Promise.all([import("../merge-gates/port-refs.mjs")]).then(async ([{ resolveCitations, clearPortCache, PORT_CITATION_LIMIT }]) => {
    assert.equal(PORT_CITATION_LIMIT, 40);
    clearPortCache();
    const seen = [];
    const get = async (u) => { seen.push(u); return {}; };
    assert.equal((await resolveCitations(cites(40), get)).size, 40);
    assert.equal(seen.length, 40);
    seen.length = 0;
    assert.equal((await resolveCitations(cites(41), get)).size, 0);
    assert.equal(seen.length, 0, "above the limit nothing is queried; the gate has already failed");
    // 1410-5: an explanation marker needs an explanation, for every separator
    for (const bad of ["- no refresh because", "- no refresh because  ", "- no refresh reason:", "- no refresh reason: .", "- no refresh - ", "- no refresh — ", "- no refresh because -"]) {
      const r = run(`Scenarios: none\nReference: CodexBar@0827f30 Sources/a.swift\nPorted from:\n- CodexBar@0827f30 Sources/a.swift:f -> ${KIMI}:g\nDeviations:\n${bad}`, [KIMI]);
      assert.equal(r.state, R.FAILURE, bad);
      assert.match(r.why, /Deviations: block needs a reason/, bad);
    }
    for (const okReason of ["- no refresh because we never renew", "- no refresh reason: privacy", "- no refresh - privacy rule", "- no refresh — privacy rule", "- no refresh – privacy rule"]) {
      assert.equal(run(`Scenarios: none\nReference: CodexBar@0827f30 Sources/a.swift\nPorted from:\n- CodexBar@0827f30 Sources/a.swift:f -> ${KIMI}:g\nDeviations:\n${okReason}`, [KIMI]).state, R.SUCCESS, okReason);
    }
    assert.equal(R.parseDeviations("Deviations: none").none, true);
  });
});

test("D239: widget, menu-bar and native-shell PRs name an allowed reference (reference-map.json)", () => {
  const ok = (body, files) => evalPr({ p: pr({ body }), files, comments: [comment(v("merge", H, "macrev2")), comment(`GLMREV: OK @ ${H}`)], verified: () => true });
  const AI = "desktop/native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/";
  const widget = [file("desktop/native/ModelPlanDock/Native/DockCardView.swift")];
  const widgetHost = [file(`${AI}StaticDockPreviewHost.swift`)];
  const shell = [file(`${AI}AppLifecycleCoordinator.swift`)];
  const names = (p) => R.referenceGroups([p]).map((g) => g.name);
  for (const p of ["desktop/native/ModelPlanDock/Logic/DockEdgeGeometry.swift", `${AI}DockEdgeControllerBinding.swift`, `${AI}DockInteractionHostPort.swift`,
    `${AI}CommunityPlacementBinding.swift`, `${AI}StaticDockPreviewApplication.swift`,
    "desktop/native/Sources/ModelPlanShell/Pulse/PulseDockPanel.swift"]) assert.deepEqual(names(p), ["widget"], p);
  for (const p of [`${AI}CommunityMenuBar.swift`, `${AI}U6StatusItemFrameSampler.swift`, `${AI}HelpOverlayRouter.swift`, `${AI}DockHelpPresenter.swift`,
    "desktop/native/ModelPlanCockpitShell/Sources/ModelPlanCockpitShell/CockpitWindowState.swift",
    "desktop/native/ModelPlanCockpitWeb/Sources/ModelPlanCockpitWeb/CockpitWindowController.swift",
    "desktop/native/ModelPlanCockpitWeb/Sources/ModelPlanCockpitWeb/CockpitWindowController+Window.swift",
    "desktop/native/ModelPlanCockpitWeb/Sources/ModelPlanCockpitWeb/CockpitWindowController+LaunchRack.swift",
    "desktop/native/ModelPlanCockpitWeb/Sources/ModelPlanCockpitWeb/CockpitWindowTypes.swift",
    "desktop/native/Sources/ModelPlanShell/SystemEvents.swift", "desktop/native/Sources/ModelPlanShell/StatusItemPlacement.swift",
    "desktop/native/Sources/ModelPlanCommunityHost/CommunityDelegate.swift", "desktop/native/Sources/ModelPlanCommunityHost/CommunityMenuBarPresentation.swift"]) assert.deepEqual(names(p), ["menu-bar and native shell"], p);
  for (const p of [`${AI}CommunityCockpitFactory.swift`, "desktop/native/ModelPlanSelection/Sources/a.swift", "docs/readers/integration-standard.md"]) assert.deepEqual(names(p), [], p);

  for (const files of [widget, widgetHost, shell]) {
    // missing
    assert.match(ok("Scenarios: none", files).why, /PR: no Reference: line/);
    // none with and without a reason
    assert.doesNotMatch(ok("Scenarios: none\nReference: none (no Pulse equivalent exists)", files).why, /Reference/);
    assert.match(ok("Scenarios: none\nReference: none (n/a)", files).why, /at least 20 characters/);
    assert.match(ok("Scenarios: none\nReference: none", files).why, /needs a reason in brackets/);
  }
  // widget: Pulse only
  assert.doesNotMatch(ok("Scenarios: none\nReference: Pulse@v1.12.4 Sources/Pulse/Dock.swift", widget).why, /Reference/);
  assert.match(ok("Scenarios: none\nReference: CodexBar@0827f30 Sources/a.swift", widget).why, /widget PR must follow one of Pulse/);
  // shell: CodexBar, Stats, Maccy or Pulse; ccusage is not a shell reference
  for (const l of ["Stats@v2.11.0 Stats/Modules/a.swift", "Maccy@2.0.0 Maccy/Menu.swift", "CodexBar@0827f30 Sources/a.swift", "Pulse@v1.12.4 a/b.swift"])
    assert.doesNotMatch(ok(`Scenarios: none\nReference: ${l}`, shell).why, /Reference/, l);
  assert.match(ok("Scenarios: none\nReference: ccusage@e42e1b4 src/a.ts", shell).why, /menu-bar and native shell PR must follow one of CodexBar, Stats, Maccy, Pulse/);
  // reader group unchanged: Stats is not a reader reference
  assert.match(ok("Scenarios: none\nReference: Stats@v2.11.0 a/b.swift", [file("cli/internal/quota/kimi.go")]).why, /reader PR must follow/);
  // a PR across two groups needs an allowed app for each
  assert.match(ok("Scenarios: none\nReference: Stats@v2.11.0 a/b.swift", [...widget, ...shell]).why, /widget PR must follow/);
  assert.doesNotMatch(ok("Scenarios: none\nReference: Stats@v2.11.0 a/b.swift; Pulse@v1.12.4 c/d.swift", [...widget, ...shell]).why, /Reference/);
});

product.test("D239: every mapped area carries the generated AGENTS.md and CLAUDE.md for exactly the apps in reference-map.json", async () => {
  const { readFileSync, existsSync } = await import("node:fs");
  const { expectedFiles, mappedDirs } = await import("../merge-gates/reference-docs.mjs");
  const map = JSON.parse(readFileSync(new URL("../merge-gates/reference-map.json", import.meta.url), "utf8"));
  assert.ok(mappedDirs(map).size > 0);
  for (const g of map.groups) {
    assert.ok(g.dirs?.length && g.hint, `${g.name} needs dirs and hint`);
    for (const a of g.apps) assert.ok(map.repos[a], `${a} needs a repos entry`);
  }
  for (const [path, text] of expectedFiles(map)) {
    const full = new URL(`../../${path}`, import.meta.url);
    assert.ok(existsSync(full), `${path} is missing: run node scripts/merge-gates/reference-docs.mjs --write`);
    assert.equal(readFileSync(full, "utf8"), text, `${path} is stale: run node scripts/merge-gates/reference-docs.mjs --write`);
  }
  for (const g of map.groups) for (const d of g.dirs) {
    const text = readFileSync(new URL(`../../${d}/AGENTS.md`, import.meta.url), "utf8");
    for (const a of g.apps) assert.ok(text.includes(a), `${d}/AGENTS.md omits ${a}`);
  }
});

test("D239: check-reference.mjs runs the gate rule on a local diff", async () => {
  const { execFileSync, spawnSync } = await import("node:child_process");
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "refcheck-"));
  const git = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8" });
  git("init", "-q"); git("config", "user.email", "a@b.c"); git("config", "user.name", "t");
  writeFileSync(join(dir, "x"), "1"); git("add", "."); git("commit", "-qm", "base");
  git("checkout", "-qb", "work");
  execFileSync("mkdir", ["-p", join(dir, "desktop/native/ModelPlanDock/Native")]);
  writeFileSync(join(dir, "desktop/native/ModelPlanDock/Native/DockCardView.swift"), "x"); git("add", "."); git("commit", "-qm", "dock");
  const script = new URL("../merge-gates/check-reference.mjs", import.meta.url).pathname;
  const run = (body) => { const f = join(dir, "body.txt"); writeFileSync(f, body); return spawnSync(process.execPath, [script, "--diff", "HEAD~1", "--body", f], { cwd: dir, encoding: "utf8" }); };
  assert.equal(run("Reference: Pulse@v1.12.4 Sources/Dock.swift").status, 0);
  assert.equal(run("Reference: none (no Pulse equivalent for this)").status, 0);
  const bad = run("Reference: none (n/a)");
  assert.equal(bad.status, 1); assert.match(bad.stderr, /at least 20 characters/);
  assert.equal(run("nothing").status, 1);
  assert.equal(run("Reference: CodexBar@0827f30 a/b.swift").status, 1);
  // D507: a reader diff also needs the port blocks, and none needs the label
  execFileSync("mkdir", ["-p", join(dir, "cli/internal/quota")]);
  writeFileSync(join(dir, "cli/internal/quota/kimi.go"), "x"); git("add", "."); git("commit", "-qm", "reader");
  const reader = (body, ...more) => { const f = join(dir, "body.txt"); writeFileSync(f, body); return spawnSync(process.execPath, [script, "--diff", "HEAD~1", "--body", f, ...more], { cwd: dir, encoding: "utf8" }); };
  const PORT = "Reference: CodexBar@0827f30 a/b.swift\nPorted from:\n- CodexBar@0827f30 a/b.swift:f -> cli/internal/quota/kimi.go:g\nDeviations: none";
  assert.equal(reader(PORT).status, 0);
  assert.match(reader(PORT).stdout, /citations not resolved/);
  const noPort = reader("Reference: CodexBar@0827f30 a/b.swift");
  assert.equal(noPort.status, 1); assert.match(noPort.stderr, /no Ported from: block/);
  const none = reader("Reference: none (no reference app does this)");
  assert.equal(none.status, 1); assert.match(none.stderr, /reference-none-ok label/);
  assert.equal(reader("Reference: none (no reference app does this)", "--label", "reference-none-ok").status, 0);
});

test("merge-group gate waits for the group's GUI job, fails closed, times out", () => {
  const ok = { state: R.SUCCESS, why: "ok" };
  const steps = [{ pr: 7, prResult: ok, mergeProof: { ok: true } }];
  const runs = R.QUEUE_WORKFLOWS.map((path, i) => qrun(path, "success", 1, "completed", { check_suite_id: 100 + i, created_at: "2026-11-15T15:00:00Z" }));
  const desktopSuite = 100 + R.QUEUE_WORKFLOWS.indexOf(".github/workflows/desktop.yml");
  const gui = (status, conclusion = null) => ({ name: "native (macos-latest) / native (macos-latest)", status, conclusion, started_at: "2026-11-15T15:00:00Z", check_suite: { id: desktopSuite } });
  const now = Date.parse("2026-11-15T15:31:00Z");
  const ev = (checks, at = now) => R.evaluateGroup({ steps, queueRuns: runs, queueCheckRuns: checks, now: at });
  assert.equal(ev([gui("completed", "success")]).state, R.SUCCESS);
  assert.equal(ev([gui("completed", "skipped")]).state, R.SUCCESS, "skipped by design");
  assert.equal(ev([]).state, R.SUCCESS, "no GUI job when desktop.yml scoped it out");
  const queued = ev([gui("queued")]);
  assert.equal(queued.state, R.PENDING);
  assert.match(queued.why, /native \(macos-latest\)/);
  assert.equal(ev([gui("in_progress")]).state, R.PENDING);
  for (const c of ["failure", "cancelled", "timed_out"]) assert.equal(ev([gui("completed", c)]).state, R.FAILURE, c);
  const late = ev([gui("queued")], now + R.QUEUED_WAIT_MS + 60000);
  assert.equal(late.state, R.FAILURE);
  assert.match(late.why, /timed out/);
  assert.equal(ev([gui("queued")], now + R.GROUP_WAIT_MS + 60000).state, R.PENDING, "queued time is not running time");
  assert.equal(ev([{ ...gui("queued"), check_suite: { id: 9999 } }]).state, R.SUCCESS, "another suite's job is not the queue's");
});

// 2026-12-03: #1457 and #1392 were failed "after 85 min" while hosted macOS jobs were still waiting for a runner.
test("merge-group timeout: running time from the job's own start, a separate queued cap", () => {
  const ok = { state: R.SUCCESS, why: "ok" };
  const steps = [{ pr: 7, prResult: ok, mergeProof: { ok: true } }];
  const T0 = Date.parse("2026-12-03T10:47:00Z");
  const min = (m) => new Date(T0 + m * 60000).toISOString();
  const runs = R.QUEUE_WORKFLOWS.map((path, i) => qrun(path, "success", 1, "completed", { check_suite_id: 100 + i, created_at: min(0) }));
  const suite = 100 + R.QUEUE_WORKFLOWS.indexOf(".github/workflows/desktop.yml");
  const job = (status, started) => ({ name: "macos-skeleton", status, conclusion: null, started_at: started, check_suite: { id: suite } });
  const ev = (checks, at) => R.evaluateGroup({ steps, queueRuns: runs, queueCheckRuns: checks, now: T0 + at * 60000 });
  const a = ev([job("in_progress", min(120))], 130);
  assert.equal(a.state, R.PENDING, "queued 120 min, then running 10 min");
  const b = ev([job("in_progress", min(5))], 95);
  assert.equal(b.state, R.FAILURE, "running 90 min"); assert.match(b.why, /running cap/); assert.match(b.why, /macos-skeleton/);
  const c = ev([job("queued", min(0))], 175);
  assert.equal(c.state, R.FAILURE, "queued 175 min, never started"); assert.match(c.why, /queued cap/);
  assert.equal(ev([job("queued", min(0))], 165).state, R.PENDING, "queued 165 min is still within the cap");
  assert.equal(ev([job("queued", min(0))], 100).state, R.PENDING, "queued past 85 min is not a running timeout");
});

// macrevb-1468-1: a job's timers come from its own records, never from the workflow's age.
test("merge-group timeout: split Checks/Jobs snapshots and unknown job starts never turn workflow age into job time", () => {
  const T0 = Date.parse("2026-12-03T10:47:00Z");
  const min = (m) => new Date(T0 + m * 60000).toISOString();
  const queueRuns = R.QUEUE_WORKFLOWS.map((path, i) => qrun(path, "success", 1, "completed", { check_suite_id: 100 + i, created_at: min(0) }));
  const di = R.QUEUE_WORKFLOWS.indexOf(".github/workflows/desktop.yml");
  const desktop = { ...queueRuns[di], id: 777, status: "in_progress", conclusion: null, run_started_at: min(0) };
  queueRuns[di] = desktop;
  const suite = { id: 100 + di };
  const done = { name: "setup", status: "completed", conclusion: "success", started_at: min(1), check_suite: suite };
  const at = (m, over = {}) => R.groupTimeout(queueRuns, over.checks ?? [done], R.REPO ?? undefined, T0 + m * 60000, over.jobs ?? []);
  const q = (name, created) => ({ id: 1, run_id: 777, name, status: "queued", created_at: min(created), started_at: min(created) });
  // 114-minute-old workflow, completed setup checks, a dependent job queued 5 minutes ago in the newer Jobs response
  assert.equal(at(114, { jobs: [{ id: 2, run_id: 777, name: "setup", status: "completed", created_at: min(1) }, q("macos-skeleton", 109)] }), null);
  // a started run with no job evidence at all is not failed by workflow age
  assert.equal(at(114, { checks: [] }), null);
  // a running check without a start timestamp is not timed
  assert.equal(at(114, { checks: [{ name: "x", status: "in_progress", conclusion: null, check_suite: suite }] }), null);
  // a job with a known 90-minute running age still fails, in either source
  assert.match(at(114, { checks: [{ name: "x", status: "in_progress", started_at: min(24), check_suite: suite }] }), /running cap: x running 90 min/);
  assert.match(at(114, { jobs: [{ id: 3, run_id: 777, name: "y", status: "in_progress", started_at: min(24) }] }), /running cap: y/);
  // a queued job in the Jobs response is held to the queued cap from its own creation
  assert.match(at(300, { jobs: [q("macos-skeleton", 125)] }), /queued cap: macos-skeleton queued 175 min/);
  // end to end through queueCommitState
  const r = R.queueCommitState({ queueRuns, queueCheckRuns: [done], desktopJobs: [q("macos-skeleton", 109)], now: T0 + 114 * 60000 });
  assert.notEqual(r.state, R.FAILURE);
});

// AUD-05 (audit 2026-12-04): the Jobs API is read after the Checks API, so for one job id its record is the newer one.
test("AUD-05: a job the Checks snapshot still shows queued is judged by its newer Jobs record (running one minute is not a queued-cap failure)", () => {
  const T0 = Date.parse("2026-12-03T10:47:00Z");
  const min = (m) => new Date(T0 + m * 60000).toISOString();
  const queueRuns = R.QUEUE_WORKFLOWS.map((path, i) => qrun(path, "success", 1, "completed", { check_suite_id: 100 + i, created_at: min(0) }));
  const di = R.QUEUE_WORKFLOWS.indexOf(".github/workflows/desktop.yml");
  queueRuns[di] = { ...queueRuns[di], id: 777, status: "in_progress", conclusion: null, run_started_at: min(0) };
  const suite = { id: 100 + di };
  const at = (m, checks, jobs) => R.groupTimeout(queueRuns, checks, R.REPO ?? undefined, T0 + m * 60000, jobs);
  const staleQueued = { id: 55, name: "native", status: "queued", started_at: min(0), check_suite: suite };
  // 172 minutes in: the Checks record says queued since minute 0, the Jobs record says the same id started at minute 171
  assert.equal(at(172, [staleQueued], [{ id: 55, run_id: 777, name: "native", status: "in_progress", started_at: min(171) }]), null);
  // the same job completed in the newer record: nothing to time
  assert.equal(at(172, [staleQueued], [{ id: 55, run_id: 777, name: "native", status: "completed", conclusion: "success", started_at: min(171) }]), null);
  // the fresher record still enforces the running cap from ITS timestamp, with one message (not one per source)
  const late = at(300, [staleQueued], [{ id: 55, run_id: 777, name: "native", status: "in_progress", started_at: min(171) }]);
  assert.match(late, /running cap: native running 129 min/);
  assert.equal(late.split("; ").length, 1);
  // without a Jobs record of that id the Checks record still decides (a really stuck queued job still fails)
  assert.match(at(172, [staleQueued], []), /queued cap: native queued 172 min/);
  // the desktop run's own job list (readJobs, run.jobs) is the same newer source
  queueRuns[di].jobs = [{ id: 55, name: "native", status: "in_progress", started_at: min(171) }];
  assert.equal(at(172, [staleQueued], []), null);
});

test("merge-group GUI leg: skipped is ok only when desktop.yml declared the GUI share not needed", () => {
  const job = (name, conclusion, steps = []) => ({ name, conclusion, steps });
  const none = job("queue-scope", "success", [{ name: "GUI share not needed", conclusion: "success" }]);
  const gui = "native (macos-latest) / native (macos-latest)";
  assert.equal(R.guiLegState([none, job("gui-scope", "skipped"), job(gui, "skipped")]).state, R.SUCCESS, "declared not needed");
  assert.equal(R.guiLegState([job("queue-scope", "success", [{ name: "GUI share not needed", conclusion: "skipped" }]), job(gui, "skipped")]).state, R.FAILURE, "skipped without the declaration");
  assert.equal(R.guiLegState([job("queue-scope", "success"), job("gui-scope", "success"), job(gui, "skipped")]).state, R.FAILURE);
  assert.equal(R.guiLegState([job("queue-scope", "success")]).state, R.FAILURE, "no GUI job at all");
  assert.equal(R.guiLegState([job(gui, "success")]).state, R.SUCCESS);
  assert.equal(R.guiLegState([job(gui, "failure")]).state, R.FAILURE);
  assert.equal(R.guiLegState([job("native (${{ matrix.os }})", "skipped"), job("native-hosted (macos-15) / native-hosted-gui (macos-15)", "success"), job("native-owner-gui (macos-latest) / native-owner-gui (macos-latest)", "success")]).state, R.SUCCESS, "hosted pair green, native skipped whole");
  // macrevb-997-3: the live job list of merge-group run 43781966202 shape, GUI leg green, child jobs skipped by design.
  const live = [job("queue-scope", "success"), job("gui-scope", "success"), job("native-partition", "success"),
    job("native-headless (macos-latest) / native-headless (macos-latest)", "success"), job("native-headless (macos-latest) / probe", "skipped"),
    job(gui, "success"), job("native (macos-latest) / transport", "skipped"), job("native (macos-latest) / sequences", "skipped"), job("native (macos-latest) / probe", "skipped"),
    job("native (macos-latest) / native-headless (${{ inputs.os }})", "skipped"), job("native (macos-latest) / u11-native (${{ inputs.os }})", "skipped"), job("native (macos-latest) / gui-probe", "skipped"),
    job("native-hosted (${{ matrix.os }})", "skipped"), job("native-owner-gui (macos-latest)", "skipped")];
  assert.equal(R.guiLegState(live).state, R.SUCCESS, "child jobs skipped by design do not fail a green GUI leg");
  assert.equal(R.guiLegState(live.map((j) => j.name === gui ? { ...j, conclusion: "failure" } : j)).state, R.FAILURE);
  assert.equal(R.guiLegState(live.filter((j) => j.name !== gui)).state, R.FAILURE, "children alone are not a GUI leg");
  assert.equal(R.guiLegState([job(gui, "skipped"), job("native-hosted (macos-15) / native-hosted-gui (macos-15)", "success"), job("native-owner-gui (macos-latest) / native-owner-gui (macos-latest)", "skipped")]).state, R.FAILURE, "half the hosted pair skipped");
  const ok = { state: R.SUCCESS, why: "ok" };
  const runs = R.QUEUE_WORKFLOWS.map((path, i) => qrun(path, "success", 1, "completed", { check_suite_id: 100 + i }));
  const g = (desktopJobs) => R.evaluateGroup({ steps: [{ pr: 7, prResult: ok, mergeProof: { ok: true } }], queueRuns: runs, desktopJobs });
  assert.equal(g([job(gui, "skipped")]).state, R.FAILURE);
  assert.equal(g([none, job(gui, "skipped")]).state, R.SUCCESS);
});


test("auto-carry proof refuses a relocated-hunk merge: same own-diff text, different code (macrevd-946)", () => {
  const r = repo();
  try {
    const block = (n) => `// c1\n// c2\n// c3\n  return ${n};\n// d1\n// d2\n// d3\n`;
    const file = (a, b) => `head\nh2\nh3\nh4\n${block(a)}mid1\nmid2\nmid3\nmid4\nmid5\n${block(b)}tail\n`;
    r.put("policy.js", file("false", "false")); r.g("add", "."); r.g("commit", "-qm", "policy"); r.g("update-ref", MAINREF, "HEAD");
    r.g("checkout", "-qb", "pr");
    r.put("policy.js", file("true", "false")); r.g("commit", "-qam", "pr change");
    const reviewed = r.sha();
    r.g("checkout", "-q", "main"); r.put("b.txt", "b2\n"); r.g("commit", "-qam", "main change"); r.g("update-ref", MAINREF, "HEAD");
    // Evil merge: the first block goes back to false and the second becomes true; the patch text of the PR's own
    // change is identical because both hunks carry the same context.
    r.g("checkout", "-q", "-b", "evil", reviewed); r.g("merge", "-q", "--no-commit", "main");
    r.put("policy.js", file("false", "true")); r.g("add", "policy.js"); r.g("commit", "-qm", "merge");
    const evil = r.sha();
    assert.equal(G.ownPatch(r.dir, G.mergeBase ? G.mergeBase(r.dir, MAINREF, reviewed) : "main~1", reviewed).length > 0, true);
    const res = G.verifyMainMerges(r.dir, reviewed, evil, MAINREF);
    assert.equal(res.ok, false);
    assert.match(res.why, /differs from a clean merge of its parents/);
    // The same PR with an honest merge still carries.
    r.g("checkout", "-q", "-b", "honest", reviewed); r.g("merge", "-q", "--no-edit", "main");
    assert.equal(G.verifyMainMerges(r.dir, reviewed, r.sha(), MAINREF).ok, true);
    // No carried gate success from the refused proof.
    const out = evalPr({ comments: [comment(v("merge", reviewed, "macrev2"))], prove: (o, n) => G.verifyMainMerges(r.dir, o, evil, MAINREF) });
    assert.notEqual(out.state, R.SUCCESS);
  } finally { r.done(); }
});

test("a verdict on the current head beats a carried older-head verdict from the same lane, whatever the posting order (macrevc-946-1)", () => {
  const O = "b".repeat(40);
  const out = evalPr({ comments: [comment(v("block", H, "macrev2")), comment(v("merge", O, "macrev2"))],
    prove: () => ({ ok: true, between: [H] }) });
  assert.notEqual(out.state, R.SUCCESS, out.why);
  const sup = evalPr({ comments: [comment(v("merge", O, "macrev2")), comment(v("block", H, "macrev2")), comment(v("merge", H, "macrev2"))],
    prove: () => ({ ok: true, between: [H] }) });
  assert.equal(sup.state, R.SUCCESS, sup.why);
});

test("no carry without tree equality: hand-resolved conflicts, tree tweaks, octopus merges and replace refs (macrevd-946 class)", () => {
  const r = repo();
  try {
    r.g("checkout", "-qb", "pr");
    r.put("a.txt", "pr\n"); r.g("commit", "-qam", "pr change");
    const reviewed = r.sha();
    r.g("checkout", "-q", "main"); r.put("b.txt", "b2\n"); r.g("commit", "-qam", "main change"); r.g("update-ref", MAINREF, "HEAD");
    const main1 = r.sha();
    const both = (sha, re) => {
      for (const res of [G.verifyMainMerges(r.dir, reviewed, sha, MAINREF), G.verifyCarry(r.dir, reviewed, sha, MAINREF)]) {
        assert.equal(res.ok, false, res.why);
        if (re) assert.match(res.why, re);
      }
    };
    // Clean merge: both carry paths hold.
    r.g("checkout", "-q", "-b", "clean", reviewed); r.g("merge", "-q", "--no-edit", "main");
    const clean = r.sha();
    assert.equal(G.verifyMainMerges(r.dir, reviewed, clean, MAINREF).ok, true);
    assert.equal(G.verifyCarry(r.dir, reviewed, clean, MAINREF).ok, true);
    // The gate maps the synthetic head H to a real commit: a clean merge carries the verdict, a refused proof never does.
    const gate = (sha) => evalPr({ comments: [comment(v("merge", reviewed, "macrev2"))], prove: (o, n) => G.verifyMainMerges(r.dir, o, n === H ? sha : n, MAINREF) });
    assert.equal(gate(clean).state, R.SUCCESS, gate(clean).why);
    assert.match(gate(clean).why, /verdict carried from/);

    // Tree tweak inside the merge (main's own change reverted in the merge): no carry.
    r.g("checkout", "-q", "-b", "tweak", reviewed); r.g("merge", "-q", "--no-commit", "main");
    r.put("b.txt", "b\n"); r.g("add", "b.txt"); r.g("commit", "-qm", "merge");
    both(r.sha());
    assert.match(G.verifyMainMerges(r.dir, reviewed, r.sha(), MAINREF).why, /differs from a clean merge of its parents/);

    // Main conflicts with the PR; the merge is resolved by hand, even back to exactly the reviewed text: no carry.
    r.g("checkout", "-q", "main"); r.put("a.txt", "main\n"); r.g("commit", "-qam", "main edits a"); r.g("update-ref", MAINREF, "HEAD");
    r.g("checkout", "-q", "-b", "conflict", reviewed);
    assert.equal(spawnSync("git", ["merge", "-q", "--no-edit", "main"], { cwd: r.dir, env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } }).status !== 0, true, "merge conflicts");
    r.put("a.txt", "pr\n"); r.g("add", "a.txt"); r.g("commit", "-qm", "resolved");
    both(r.sha());
    assert.match(G.verifyMainMerges(r.dir, reviewed, r.sha(), MAINREF).why, /do not merge cleanly/);
    assert.notEqual(gate(r.sha()).state, R.SUCCESS);

    // Octopus merge of main commits: no carry.
    const octo = r.g("commit-tree", `${clean}^{tree}`, "-p", reviewed, "-p", main1, "-p", "main~2", "-m", "octopus");
    both(octo);

    // A replace ref that makes the evil merge look like the clean one is ignored.
    r.g("checkout", "-q", "-b", "evil", reviewed); r.g("merge", "-q", "--no-commit", main1);
    r.put("c.txt", "evil\n"); r.g("add", "c.txt"); r.g("commit", "-qm", "merge");
    const evil = r.sha();
    r.g("replace", evil, clean);
    both(evil);
    assert.notEqual(gate(evil).state, R.SUCCESS);
  } finally { r.done(); }
});

test("auto-carry: a shadow lane's verdict never changes the carry or the gate state (Sol SOL-6)", () => {
  const base = [comment(v("merge", OLD, "macrevc"))];
  const ref = evalPr({ comments: base, prove: proved() });
  assert.equal(ref.state, R.SUCCESS);
  assert.equal(ref.autoCarried, OLD);
  for (const lane of ["ghsolshadow", "ghglmshadow", "gh-terra-shadow"])
    for (const sha of [H, OLD])
      for (const verdict of ["merge", "block"]) {
        const r = evalPr({ comments: [...base, comment(v(verdict, sha, lane))], prove: proved() });
        assert.equal(r.state, ref.state, `${lane} ${verdict} @ ${sha.slice(0, 1)}`);
        assert.equal(r.autoCarried, ref.autoCarried, `${lane} ${verdict} @ ${sha.slice(0, 1)}`);
      }
  // Control: a counting or other named lane at the current head still stops the carry.
  assert.equal(evalPr({ comments: [...base, comment(v("merge", H, "glm"))], prove: proved() }).autoCarried, undefined);
});

test("auto-carry: the latest posted verdict head is the only candidate; when it is the current head nothing carries, whatever the lane (macrevb-946-1)", () => {
  const t2 = [file("scripts/merge-gates/rules.mjs")];
  const ok = () => ({ ok: true, between: [H] });
  const oldSol = comment(v("merge", OLD, "macrev2"));
  // An old Sol merge, then a current-head verdict from a lane that cannot pass tier 2: no carry, tier 2 stays unpassed.
  for (const lane of ["macrevc", "glm", "sonnet"]) {
    const items = R.feed([oldSol, comment(v("merge", H, lane))], []);
    assert.equal(R.autoCarry(items, H, ok), null, lane);
    const out = evalPr({ files: t2, comments: [oldSol, comment(v("merge", H, lane))], prove: ok });
    assert.notEqual(out.state, R.SUCCESS, `${lane}: ${out.why}`);
    assert.doesNotMatch(out.why, /carried/);
  }
  // The same with a sticky reviewer assignment, before or after the verdicts.
  for (const order of ["before", "after"]) {
    const rv = comment("REVIEWER: macrev2"), cur = comment(v("merge", H, "macrevc"));
    const comments = order === "before" ? [rv, oldSol, cur] : [oldSol, cur, rv];
    const out = evalPr({ files: t2, comments, prove: ok });
    assert.notEqual(out.state, R.SUCCESS, `${order}: ${out.why}`);
    assert.doesNotMatch(out.why, /carried/);
  }
  // A current-head verdict in a review counts as posted too.
  assert.notEqual(evalPr({ files: t2, comments: [oldSol], reviews: [review(v("merge", H, "macrevc"))], prove: ok }).state, R.SUCCESS);
  // Control: when the old head is the latest, the proven carry still applies, with or without the sticky reviewer.
  assert.equal(evalPr({ files: t2, comments: [oldSol], prove: ok }).state, R.SUCCESS);
  assert.equal(evalPr({ files: t2, comments: [comment("REVIEWER: macrev2"), oldSol], prove: ok }).state, R.SUCCESS);
  const cur = comment(v("merge", H, "macrevc")), later = comment(v("merge", OLD, "macrev2"));
  assert.equal(R.autoCarry(R.feed([cur, later], []), H, ok)?.from, OLD, "an old-head verdict posted after the current-head one is the candidate");
});

// macrevb-1108-4: a workflow shadow lane never admits a data-sync PR, and (ghglm) never decides tier 0 (or a tier outside REVIEW_GLM_TIERS).
test("gh lanes: shadow lanes never admit data-sync; ghglm counts only on its configured tiers, never tier 0", () => {
  for (const lane of ["ghsolshadow", "ghglmshadow", "gh-terra-shadow"])
    assert.equal(evalSync({ comments: [comment(v("merge", H, lane))] }).state, R.FAILURE, `${lane} merge does not admit a data-sync PR`);
  assert.equal(evalSync({ comments: [comment(v("merge", H, "ghsolshadow")), comment(v("merge", H, "macrev2"))] }).state, R.SUCCESS, "an eligible lane still admits beside a shadow");
  assert.equal(evalSync({ comments: [comment(v("merge", H, "ghsol"))] }).state, R.SUCCESS, "ghsol admits");
  assert.equal(evalSync({ comments: [comment(v("merge", H, "ghglm"))] }).state, R.FAILURE, "ghglm never admits by default (D358/D361: GLM is advisory)");
  assert.equal(evalSync({ files: [file("cli/internal/quota/kimi.go")], comments: [comment(v("merge", H, "ghglm"))] }).state, R.FAILURE, "ghglm does not admit tier 2 by default");
  assert.deepEqual(R.eligibleLanes(0), R.eligibleLanes(0, [1, 2]), "tier 0 has no GLM lane for any configuration");
  assert.ok(!R.eligibleLanes(0, [1, 2]).includes("(ghglm)") && !R.eligibleLanes(0).includes("(ghglm)"));
  assert.ok(!R.eligibleLanes(1).includes("(ghglm)") && R.eligibleLanes(1, [1]).includes("(ghglm)") && !R.eligibleLanes(2, [1]).includes("(ghglm)") && R.eligibleLanes(2, [2]).includes("(ghglm)"));
  const docs = [file("docs/a.md")];
  assert.equal(evalPr({ files: docs, comments: [comment(v("block", H, "ghglm"))] }).state, R.SUCCESS, "a tier-0 ghglm block is advice");
  // an IMPORTANT tier-1 PR (D482: a credentials/token path); on a NORMAL PR the GLM verdict counts (see the D395 tests)
  assert.equal(evalPr({ files: [file("cli/internal/setup/oauth_flow.go")], comments: [comment(v("block", H, "ghglm"))] }).state, R.PENDING, "a ghglm block never vetoes an important PR by default");
  assert.ok(R.isShadowLane("(ghsolshadow)") && R.isShadowLane("gh-terra-shadow") && !R.isShadowLane("(ghsol)"));
});

// owner D367 addendum: on a PR labelled review:gpt the GPT verdict decides; (ghglm) is advisory whatever REVIEW_GLM_TIERS says.
test("review:gpt: GLM is advisory and a REVIEWER: ghglm assignment pins nothing on a labelled PR", () => {
  const labelled = pr({ labels: [{ name: "review:gpt" }] });
  const files = [file("cli/internal/quota/kimi.go")];   // tier 2
  const glmTiers = [1, 2];
  const ev = (p, comments) => R.evaluatePr({ pr: { body: PORTED_BODY, ...p }, items: R.feed(comments), files, runs: greenCi, statuses: [], verifiedEdge: () => false, conf, glmTiers, portRefs: PORTED_REFS });
  // labelled: GLM block + GPT merge -> merge
  assert.equal(ev(labelled, [comment(v("block", H, "ghglm")), comment(v("merge", H, "ghsol"))]).state, R.SUCCESS);
  // labelled: GLM merge only -> pending (does not count for merge, even on a tier GLM may decide)
  assert.equal(ev(labelled, [comment(v("merge", H, "ghglm"))]).state, R.PENDING);
  // labelled: GLM block alone does not block either
  assert.equal(ev(labelled, [comment(v("block", H, "ghglm"))]).state, R.PENDING);
  // unlabelled: unchanged (GLM counts on its tiers: its block vetoes, its merge decides)
  assert.equal(ev(pr(), [comment(v("merge", H, "ghglm"))]).state, R.SUCCESS);
  assert.notEqual(ev(pr(), [comment(v("block", H, "ghglm")), comment(v("merge", H, "ghsol"))]).state, R.SUCCESS);
  // sticky: REVIEWER: ghglm pins an unlabelled PR, but not a labelled one, where ghsol's merge counts
  const pin = comment("REVIEWER: ghglm");
  assert.equal(R.reviewerLane(R.feed([pin])), "(ghglm)");
  assert.equal(R.reviewerLane(R.feed([pin]), true), null);
  assert.equal(ev(labelled, [pin, comment(v("merge", H, "ghsol"))]).state, R.SUCCESS);
  // D396: REVIEWER: ghglm / ghsol assigns the workflow reviewer pair, so ghsol's merge counts there too; another lane's does not
  assert.equal(ev(pr(), [pin, comment(v("merge", H, "ghsol"))]).state, R.SUCCESS);
  assert.equal(ev(pr(), [pin, comment(v("merge", H, "macrev2"))]).state, R.SUCCESS, "D395 stateless: any Sol lane's merge lands");
  // a REVIEWER: assignment to another lane still pins a labelled PR
  assert.equal(R.reviewerLane(R.feed([comment("REVIEWER: ghsol")]), true), "(ghsol)");
});

// macrev2-1254 (supersedes owner 2026-11-21): a GLM fallback verdict NEVER counts on an IMPORTANT PR; a review:gpt label makes a
// PR IMPORTANT. The workflow no longer writes the marker and the gate ignores it, marked or not, labelled or not.
test("review:gpt / IMPORTANT: a GLM fallback verdict (marked or not) is advisory; only an exact-head Sol merge lands the PR", () => {
  const labelled = pr({ labels: [{ name: "review:gpt" }] });
  const files = [file("cli/internal/keychain/x.go")];   // tier 2 and IMPORTANT (credentials)
  const ev = (p, comments) => R.evaluatePr({ pr: { body: PORTED_BODY, ...p }, items: R.feed(comments), files, runs: greenCi, statuses: [], verifiedEdge: () => false, conf, portRefs: PORTED_REFS });   // REVIEW_GLM_TIERS empty
  const M = R.GPT_FALLBACK_MARKER;
  assert.equal(R.gptFallbackVerdict(R.feed([comment(`x\n${M}\nVERDICT: merge @ ${H} (ghglm)`)]), H), null);
  const marked = (verdict, sha = H) => comment(`GLM review\n\n${M}\n\nVERDICT: ${verdict} @ ${sha} (ghglm)`);
  for (const p of [labelled, pr()]) {
    assert.equal(ev(p, [marked("merge")]).state, R.PENDING, "marked GLM merge does not count");
    assert.equal(ev(p, [comment(v("merge", H, "ghglm"))]).state, R.PENDING, "unmarked GLM merge does not count");
    assert.equal(ev(p, [marked("block")]).state, R.PENDING, "an advisory GLM block does not veto");
    assert.equal(ev(p, [marked("merge"), comment(v("merge", H, "ghsol"))]).state, R.SUCCESS, "an exact-head Sol merge satisfies it");
    assert.equal(ev(p, [marked("merge"), comment(v("block", H, "ghsol"))]).state, R.FAILURE, "a Sol block still blocks");
  }
  assert.equal(R.evaluatePr({ pr: pr(), items: R.feed([comment(v("merge", H, "ghglm"))]), files, runs: greenCi, statuses: [], verifiedEdge: () => false, conf, glmTiers: [2] }).state, R.PENDING, "D482: REVIEW_GLM_TIERS never widens an IMPORTANT PR");
  assert.equal(R.evaluatePr({ pr: pr({ body: PORTED_BODY }), items: R.feed([comment(v("merge", H, "ghglm"))]), files: [file("cli/internal/quota/kimi.go")], runs: greenCi, statuses: [], verifiedEdge: () => false, conf, portRefs: PORTED_REFS }).state, R.SUCCESS, "D482: a tier-2 NORMAL PR lands on the GLM verdict");
});

test("D374: a native head cannot merge without a mac-compile success status at its head", () => {
  const native = [file("desktop/native/ModelPlanSettings/Pane.swift")];
  const merge = [comment(v("merge"))];
  const r = (o) => evalPr({ files: native, comments: merge, ...o });
  assert.equal(r({ statuses: [compileOk] }).state, R.SUCCESS, "compile green: the gate passes");
  const missing = r({ statuses: [] });
  assert.equal(missing.state, R.PENDING);
  assert.match(missing.why, /^waiting for mac-compile at this head/);
  assert.equal(r({ statuses: [{ context: "mac-compile", state: "pending" }] }).state, R.PENDING, "a running compile holds it");
  assert.equal(r({ statuses: [{ context: "mac-compile", state: "failure" }] }).state, R.FAILURE, "a failed compile blocks it");
  assert.equal(r({ statuses: [{ context: "other", state: "success" }] }).state, R.PENDING, "only the mac-compile context counts");
  // A rename out of desktop/native is native too; a PR with no native file never waits for it.
  assert.equal(evalPr({ files: [file("cli/x.swift", { previous_filename: "desktop/native/x.swift" })], comments: merge, statuses: [] }).state, R.PENDING);
  assert.equal(evalPr({ files: [file("scripts/tool.mjs")], comments: merge, statuses: [] }).state, R.SUCCESS);
  // A truncated file list could hide a native file: it waits for the compile too.
  const many = Array.from({ length: R.FILE_LIST_LIMIT }, (_, i) => file(`docs/${i}.md`));
  assert.equal(evalPr({ files: many, comments: merge, statuses: [] }).state, R.PENDING);
});

// ---- D395/D396 review routing (owner 2026-11-24) ----
test("D482 routing: privacy/consent/credentials/security, gates/CI/release and ledger PRs are IMPORTANT; the rest is NORMAL", () => {
  const cls = (paths, extra = {}) => R.reviewClass({ paths, ...extra }).cls;
  for (const p of [
    "cli/cmd/modelplan/consent_scopes.go", "cli/internal/keychain/security.go", "cli/internal/diagnostics/bundle.go",
    "cli/internal/cliupdate/update.go", "claude-code/cli-pin.json", "desktop/native/credential-agent-artifact-pin.json",
    ".github/workflows/pr-review-sol.yml", ".github/workflows/trusted-mac.yml", ".github/workflows/merge-gates.yml", ".github/workflows/mac-compile.yml",
    ".github/workflows/cli-release.yml", ".github/actions/build/action.yml", "scripts/merge-gates/rules.mjs", "cli/go.sum",
    "desktop/native/ModelPlanApp/ModelPlan.entitlements", "cli/internal/setup/oauth_flow.go", "cli/internal/zai/api_key.go",
  ]) assert.equal(cls([p]), R.IMPORTANT, p);
  // D482: wire, the Swift<->Go seam, readers, timing/lifecycle and path tier 2 alone are NORMAL now
  for (const p of [
    "desktop/native/Sources/ModelPlanCore/Wire.swift", "desktop/native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/HostDeadlineFence.swift",
    "cli/internal/readers/transport.go", "cli/internal/appserver/server.go", "cli/internal/quota/kimi.go",
    "desktop/native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/AppLifecycleCoordinator.swift",
    "desktop/native/Sources/ModelPlanCore/CLITransport.swift", "cli/internal/speed/lock_unix.go", "cli/internal/localusage/codex.go",
    "desktop/native/ModelPlanShell/MainThreadHangWatchdog.swift", "desktop/cockpit/src/bridge/host.ts",
    "desktop/native/ModelPlanDock/Sources/ModelPlanDock/DockRevealMotion.swift", "cli/internal/render/quota.go",
    "desktop/cockpit/src/screens/today.ts", "scripts/tool.mjs", "cli/internal/advise/advise.go", "desktop/tests/cockpit/a.spec.mjs",
    "desktop/tests/cockpit/browser/deadline-refresh.spec.mjs", "desktop/official-visuals/cockpit/throttle/throttle.css",
    ".github/workflows/desktop.yml", ".github/workflows/dock-journeys.yml", ".github/workflows/u11-native.yml",
  ]) assert.equal(cls([p]), R.NORMAL, p);
  assert.equal(R.pathTier(["cli/internal/quota/kimi.go"]), 2, "a tier-2 path ...");
  assert.equal(cls(["cli/internal/quota/kimi.go"]), R.NORMAL, "... is no longer IMPORTANT by itself");
  // spanning native Swift and cockpit web is NORMAL
  assert.equal(cls(["desktop/native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/StatusItemAnchor.swift", "desktop/cockpit/src/screens/today.ts"]), R.NORMAL);
  // mixed: one important path makes the whole PR important
  assert.equal(cls(["scripts/tool.mjs", "desktop/cockpit/src/screens/today.ts", "cli/cmd/modelplan/consent_scopes.go"]), R.IMPORTANT);
  assert.match(R.reviewClass({ paths: ["scripts/tool.mjs", "cli/cmd/modelplan/consent_scopes.go"] }).why, /^consent: cli\/cmd\/modelplan\/consent_scopes\.go$/);
  // labels, the ledger line, a trusted REVIEW-TIER: 2, an empty or long file list
  assert.equal(cls(["scripts/tool.mjs"], { labels: [{ name: "review:codex" }] }), R.IMPORTANT);
  assert.equal(cls(["scripts/tool.mjs"], { labels: ["review:gpt"] }), R.IMPORTANT);
  assert.equal(cls(["scripts/tool.mjs"], { ledger: true }), R.IMPORTANT);
  assert.equal(cls(["scripts/tool.mjs"], { override: 2 }), R.IMPORTANT);
  assert.equal(cls(["scripts/tool.mjs"], { override: 1 }), R.NORMAL, "a lower override never makes a PR important");
  assert.equal(cls(["cli/cmd/modelplan/consent_scopes.go"], { override: 1 }), R.IMPORTANT, "... nor normal");
  assert.equal(cls([]), R.IMPORTANT);
  assert.equal(cls(["scripts/tool.mjs"], { fileCount: R.REVIEW_ROUTING.maxFiles }), R.IMPORTANT);
  // the table is valid for Python too (the coordinator reads it): no lookbehind, no named groups, no flags inside
  for (const a of R.REVIEW_ROUTING.areas) assert.doesNotMatch(a.re, /\(\?[<=!:P]/, a.area);
  assert.doesNotMatch(R.REVIEW_ROUTING.ledger, /\(\?[<=!:P]/);
});

test("macrevb-1311-1: an IMPORTANT PR is at least tier 1 (prReview); a NORMAL tier-0 PR needs no verdict", () => {
  assert.deepEqual(R.prReview({ paths: [".github/workflows/trusted-mac.yml"] }), { tier: 1, cls: R.IMPORTANT, why: "gates-ci: .github/workflows/trusted-mac.yml" });
  assert.deepEqual(R.prReview({ paths: [".github/workflows/ci.yml"] }), { tier: 1, cls: R.IMPORTANT, why: "gates-ci: .github/workflows/ci.yml" }, "ci is a required gate input");
  assert.equal(R.prReview({ paths: [".github/workflows/repo-checks.yml"] }).cls, R.IMPORTANT, "repo checks is a required gate input");
  assert.deepEqual(R.prReview({ paths: [".github/workflows/desktop.yml"] }), { tier: 0, cls: R.NORMAL, why: "no important path" }, "a desktop.yml test leg is NORMAL");
  assert.equal(R.prReview({ paths: ["docs/a.md"], labels: ["review:gpt"] }).tier, 1);
  assert.equal(R.prReview({ paths: ["docs/a.md"], renamed: true }).tier, 1);
  assert.equal(R.prReview({ paths: ["docs/a.md"], override: 0, ledger: true }).tier, 1);
  assert.deepEqual(R.prReview({ paths: ["docs/a.md"] }), { tier: 0, cls: R.NORMAL, why: "no important path" });
  // macrevb-1311-4: every workflow that triggers, labels, dispatches or posts reviews or gate inputs is IMPORTANT
  for (const w of R.prPaths([file(".github/workflows/review-label.yml"), file(".github/workflows/pr-review.yml"), file(".github/workflows/pr-review-sol.yml"),
    file(".github/workflows/merge-gates.yml"), file(".github/workflows/merge-gates-probe.yml"), file(".github/workflows/mac-compile.yml"),
    file(".github/workflows/mac-compile-pr.yml"), file(".github/workflows/mac-compile-sweep.yml"), file(".github/workflows/trusted-mac.yml"),
    file(".github/workflows/data-sync.yml"), file(".github/workflows/post-merge-hosted.yml"), file(".github/workflows/ci.yml"), file(".github/workflows/repo-checks.yml"), file(".github/workflows/release.yml"),
    file(".github/workflows/macos-distribution.yml"), file(".github/workflows/u10-candidate.yml")]))
    assert.equal(R.prReview({ paths: [w] }).cls, R.IMPORTANT, w);
  const rl = evalPr({ files: [file(".github/workflows/review-label.yml")], comments: [comment(v("merge", H, "ghglm"))] });
  assert.deepEqual([rl.state, rl.tier, rl.review], [R.PENDING, 1, R.IMPORTANT], "a review-label-only PR waits for Sol");
  assert.equal(evalPr({ files: [file(".github/workflows/review-label.yml")], comments: [comment(v("merge", H, "ghsol"))] }).state, R.SUCCESS);
  const wf = evalPr({ files: [file(".github/workflows/trusted-mac.yml")] });
  assert.deepEqual([wf.state, wf.tier, wf.review], [R.PENDING, 1, R.IMPORTANT], wf.why);
  assert.equal(evalPr({ files: [file(".github/workflows/trusted-mac.yml")], comments: [comment(v("merge", H, "macrevb"))] }).state, R.SUCCESS);
  assert.equal(evalPr({ files: [file(".github/workflows/desktop.yml"), file("desktop/native/ModelPlanDock/Sources/ModelPlanDock/DockRevealMotion.swift")], comments: [comment(v("merge", H, "ghglm"))] }).review, R.NORMAL, "a feature PR with a desktop.yml test leg is NORMAL");
  assert.equal(evalPr({ files: [file("docs/a.md")] }).state, R.SUCCESS, "normal tier 0: no review");
});

// The shared vectors: decide.py review_class (the coordinator) runs the same "examples" of review-routing.json.
test("D482 shared examples: reviewClass answers every example of review-routing.json", () => {
  assert.equal(R.REVIEW_ROUTING.version, 2);
  assert.ok(R.REVIEW_ROUTING.examples.length >= 20);
  for (const x of R.REVIEW_ROUTING.examples) {
    const r = R.reviewClass({ paths: x.paths, labels: x.labels ?? [], override: x.override ?? null, ledger: R.ledgerPr({ body: x.body ?? "" }), renamed: x.renamed ?? false });
    assert.equal(r.cls, x.cls, JSON.stringify(x));
    if (x.why) assert.ok(r.why.startsWith(x.why) || r.why.includes(x.why), `${JSON.stringify(x)} -> ${r.why}`);
  }
});

test("post-merge audits always cover gate policy and each required workflow", () => {
  assert.equal(R.auditGatePath?.("scripts/workflow-policy.mjs"), true);
  for (const path of R.QUEUE_WORKFLOWS) assert.equal(R.auditGatePath(path), true, path);
  assert.equal(R.auditGatePath("scripts/changelog.mjs"), true);
  assert.equal(R.auditGatePath(".github/workflows/te-fidelity-report.yml"), false);
  assert.equal(R.auditGatePath("cli/logic.go"), false);
});

// macrev2-1922-2: every script a required check runs is a gate input. repo-checks.yml is the required repo check: each script it calls must be
// classified. In the other required workflows only a script that decides nothing is sampled with product work; it
// is named here, so a new script in any required workflow fails until someone puts it on one side.
const SCRIPT_REF = /(?:scripts|desktop\/native\/tools|tools\/u10)\/[A-Za-z0-9_.\/-]*[A-Za-z0-9_]\.(?:mjs|py|sh)/g;
const scriptsOf = (workflow) => [...new Set(readFileSync(join(root, workflow), "utf8").match(SCRIPT_REF))].filter((p) => !/(^|\/)tests?\/|\.test\.m?[jt]s$/.test(p));
test("post-merge audits cover every script the required repo check runs", () => {
  const scripts = scriptsOf(".github/workflows/repo-checks.yml");
  for (const p of ["scripts/route-selectors.mjs", "scripts/check-source-policy.mjs", "scripts/changelog.mjs", "scripts/ci-ok/final.mjs", "scripts/third-party-notices.py"]) assert.ok(scripts.includes(p), `the scan found ${p}`);
  for (const p of scripts) assert.equal(R.auditGatePath(p), true, `${p} runs in repo-checks.yml but the audit classifier does not know it`);
});

product.test("every other required workflow's script is classified or named as sampled tooling", () => {
  const sampled = new Set(["scripts/u11a-aggregate.py"]); // reports statistics; nothing is admitted by its output
  for (const p of sampled) assert.equal(R.auditGatePath(p), false, p);
  // Called by another script or by the train only, so the scan of the workflows does not find them (macrev2-1922-4).
  for (const p of ["scripts/visual-pack-format.mjs", "scripts/test-consent-engine.py", "desktop/native/tools/perf/perf_report.py"]) assert.equal(R.auditGatePath(p), true, p);
  const required = new Set([...R.QUEUE_WORKFLOWS, ...R.RETRY_WORKFLOWS, ".github/workflows/review-label.yml", ".github/workflows/mac-compile-pr.yml", ".github/workflows/mac-compile-pr-job.yml"]);
  required.delete(".github/workflows/repo-checks.yml");
  assert.ok(required.has(".github/workflows/u10-candidate.yml"));
  assert.ok(scriptsOf(".github/workflows/u10-candidate.yml").includes("tools/u10/package_candidate.py"));
  for (const workflow of required) for (const p of scriptsOf(workflow)) {
    if (!existsSync(join(root, p))) continue;
    assert.ok(R.auditGatePath(p) || sampled.has(p), `${workflow} runs ${p}: classify it for the audit or name it as sampled tooling`);
  }
});

test("post-merge audits always cover the engine build and package checks", () => {
  for (const name of ["source_cli.py", "check_cli_pin_consistency.py", "test_cli_pin_consistency.py"]) {
    const path = `desktop/native/tools/distribution/${name}`;
    assert.equal(R.auditGatePath(path), true, path);
  }
});

test("a routine runner-smoke edit is tier 0 before merge and mandatory after merge", () => {
  const files = [file(".github/workflows/runner-smoke.yml", { patch: "@@ -1 +1 @@\n-timeout-minutes: 5\n+timeout-minutes: 10" })];
  const route = R.prReview({ paths: R.prPaths(files), files, codexDecides: true, localScope: "sensitive" });
  assert.deepEqual([route.cls, route.tier], [R.NORMAL, 0]);
  assert.equal(R.auditGatePath(files[0].filename), true);
});

test("D520 gate: an owner-reported UI-only PR lands on the GLM verdict; reader and CI owner PRs still need a Codex lane", () => {
  const led = pr({ body: "Summary\n\nLedger: G3-130\nScenarios: none" });
  const ui = [file("desktop/cockpit/study/rocket-r1/strings/calendar.js"), file("desktop/cockpit/web/cockpit.css")];
  const u = evalPr({ p: led, files: ui, comments: [comment(v("merge", H, "ghglm"))] });
  assert.equal(u.state, R.SUCCESS); assert.equal(u.review, R.NORMAL); assert.equal(u.tier >= 1, true, "still tier 1 or more: a verdict is needed");
  assert.equal(evalPr({ p: led, files: ui, comments: [] }).state, R.PENDING, "no verdict, no merge");
  assert.equal(evalPr({ p: led, files: ui, comments: [comment(v("block", H, "ghglm"))] }).state, R.FAILURE);
  for (const files of [[file("cli/internal/readers/transport.go")], [file(".github/workflows/ci.yml")], [file("desktop/cockpit/web/cockpit.css"), file("cli/internal/quota/kimi.go")]]) {
    const r = evalPr({ p: led, files, comments: [comment(v("merge", H, "ghglm"))] });
    assert.equal(r.state, R.PENDING, files[0].filename); assert.equal(r.review, R.IMPORTANT);
    assert.equal(evalPr({ p: led, files, comments: [comment(v("merge", H, "macrev2"))] }).state, R.SUCCESS, "Sol lands it");
  }
});

test("D520 macrevb-1367-1: owner PRs on bridge, validation, admission, clock and navigation files stay IMPORTANT, alone or mixed with UI", () => {
  const led = pr({ body: "Ledger: G3-130\nScenarios: none" });
  const hot = ["desktop/cockpit/src/main.ts", "desktop/cockpit/src/schema.ts", "desktop/cockpit/src/session-binding.ts", "desktop/cockpit/src/news-clock.ts", "desktop/native/ModelPlanCockpitWeb/Sources/ModelPlanCockpitWeb/CockpitWebView.swift", "desktop/cockpit/web/index.html", "desktop/cockpit/web/field.html", "desktop/cockpit/src/field-page.ts", "desktop/cockpit/src/calendar-page.ts", "desktop/native/ModelPlanSettings/Sources/ModelPlanSettings/SettingsProviderHostText.swift"];
  for (const f of hot) for (const files of [[file(f)], [file("desktop/cockpit/web/cockpit.css"), file(f)]]) {
    const r = evalPr({ p: led, files, comments: [comment(v("merge", H, "ghglm"))] });
    assert.equal(r.state, R.PENDING, f); assert.equal(r.review, R.IMPORTANT, f);
  }
  assert.equal(evalPr({ p: led, files: [file("desktop/cockpit/study/rocket-r1/strings/calendar.js")], comments: [comment(v("merge", H, "ghglm"))] }).state, R.SUCCESS, "strings positive control");
});

test("D520 macrevb-1367-2: a table missing or emptying either pattern keeps ledger PRs IMPORTANT", () => {
  const t = R.REVIEW_ROUTING, p = ["desktop/cockpit/web/cockpit.css"];
  assert.equal(R.ledgerUiOnlyWith(t, p), true);
  assert.equal(R.ledgerUiOnlyWith({ ...t, ledgerUiOnly: undefined }, ["scripts/unknown.mjs"]), false);
  assert.equal(R.ledgerUiOnlyWith({ ...t, ledgerUiOnly: "" }, ["scripts/unknown.mjs"]), false);
  assert.equal(R.ledgerUiOnlyWith({ ...t, ledgerHard: undefined }, p), false);
  assert.equal(R.ledgerUiOnlyWith({ ...t, ledgerHard: "" }, p), false);
  assert.equal(R.ledgerUiOnlyWith({}, p), false);
});

test("D395 gate: a NORMAL PR lands on the GLM verdict; an IMPORTANT one still needs a GPT lane", () => {
  const normal = [file("scripts/tool.mjs")], important = [file("cli/cmd/modelplan/consent_scopes.go")];
  const mixed = [file("scripts/tool.mjs"), file("cli/internal/setup/oauth_flow.go")];
  // normal: the exact-head (ghglm) merge is enough; its block blocks; a stale-head GLM verdict is not enough
  const n = evalPr({ files: normal, comments: [comment(v("merge", H, "ghglm"))] });
  assert.equal(n.state, R.SUCCESS); assert.equal(n.review, R.NORMAL); assert.match(n.why, /D482 normal/);
  assert.equal(evalPr({ files: normal, comments: [comment(v("block", H, "ghglm"))] }).state, R.FAILURE);
  assert.equal(evalPr({ files: normal, comments: [comment(v("merge", "b".repeat(40), "ghglm"))] }).state, R.PENDING);
  // important (tier 2 here) and mixed (tier 1 + one token path): GLM is advice, a GPT lane decides
  for (const files of [important, mixed]) {
    const r = evalPr({ files, comments: [comment(v("merge", H, "ghglm"))] });
    assert.equal(r.state, R.PENDING); assert.equal(r.review, R.IMPORTANT);
    assert.equal(evalPr({ files, comments: [comment(v("merge", H, "ghglm")), comment(v("merge", H, "macrev2"))] }).state, R.SUCCESS);
  }
  // review:codex makes a normal PR important
  assert.equal(evalPr({ files: normal, p: pr({ labels: [{ name: "review:codex" }] }), comments: [comment(v("merge", H, "ghglm"))] }).state, R.PENDING);
});

test("D395 fallback: a NORMAL PR also lands on a Codex verdict, and a GLM verdict counts again on the next head (no sticky state)", () => {
  const normal = [file("scripts/tool.mjs")], H2 = "c".repeat(40);
  // GLM out at head A: a Codex lane reviewed it and became the sticky reviewer; its merge counts
  const codexA = [comment("REVIEWER: macrevb"), comment(v("merge", H, "macrevb"))];
  assert.equal(evalPr({ files: normal, comments: codexA }).state, R.SUCCESS);
  // GLM back at head B: the GLM verdict counts although macrevb is still assigned; a GLM block still blocks
  const atB = (extra) => evalPr({ files: normal, p: pr({ head: { ...pr().head, sha: H2 } }), comments: [...codexA, ...extra] });
  assert.equal(atB([comment(v("merge", H2, "ghglm"))]).state, R.SUCCESS);
  assert.equal(atB([comment(v("block", H2, "ghglm")), comment(v("merge", H2, "macrevb"))]).state, R.FAILURE);
  assert.equal(atB([]).state, R.PENDING);
  // on an IMPORTANT PR any Sol lane lands it too (D395 stateless), but never Terra or GLM outside a D366 fallback
  const imp = [file("cli/cmd/modelplan/consent_scopes.go")];
  assert.equal(evalPr({ files: imp, comments: [comment("REVIEWER: macrevb"), comment(v("merge", H, "ghsol"))] }).state, R.SUCCESS);
  assert.equal(evalPr({ files: [file("cli/internal/setup/oauth_flow.go")], comments: [comment(v("merge", H, "macrevc"))] }).state, R.PENDING, "important tier 1: Terra does not admit");
  assert.equal(evalPr({ files: [file("cli/internal/quota/kimi.go")], comments: [comment(v("merge", H, "macrevc"))] }).state, R.PENDING, "D482: normal tier 2: Terra does not admit (D149)");
});

test("D396 sticky ghsol: the workflow pair accepts the GLM quota-fallback verdict wherever GLM may decide", () => {
  const pin = comment("REVIEWER: ghsol");
  // normal PR: counts
  assert.equal(evalPr({ files: [file("scripts/tool.mjs")], comments: [pin, comment(v("merge", H, "ghglm"))] }).state, R.SUCCESS);
  // D482: an important PR never lands on GLM, REVIEW_GLM_TIERS=1,2 (D366/D469) included
  const imp = [file("cli/cmd/modelplan/consent_scopes.go")];
  const ev = (glmTiers) => R.evaluatePr({ pr: pr(), items: R.feed([pin, comment(v("merge", H, "ghglm"))]), files: imp, runs: greenCi, statuses: [compileOk], verifiedEdge: () => false, conf, glmTiers });
  assert.equal(ev([1, 2]).state, R.PENDING);
  // important PR outside a fallback: GLM is advice
  assert.equal(ev([]).state, R.PENDING);
  assert.deepEqual(R.stickyLanes("(ghsol)", R.eligibleLanes(1, [], R.NORMAL)), ["(ghsol)", "(ghglm)"]);
  assert.deepEqual(R.stickyLanes("(ghsol)", R.eligibleLanes(1)), ["(ghsol)"]);
  assert.deepEqual(R.stickyLanes("(macrevb)", R.eligibleLanes(1, [], R.NORMAL)), ["(macrevb)"]);
});

test("D395-5/6: on a NORMAL PR no assignment pins a lane (a Codex verdict counts under a workflow sticky); any rename is IMPORTANT", () => {
  const normal = [file("scripts/tool.mjs")];
  assert.equal(evalPr({ files: normal, comments: [comment("REVIEWER: ghsol"), comment(v("merge", H, "macrevb"))] }).state, R.SUCCESS);
  assert.equal(evalPr({ files: normal, comments: [comment("REVIEWER: ghsol"), comment(v("block", H, "macrevb")), comment(v("merge", H, "ghglm"))] }).state, R.FAILURE, "any counting block blocks");
  // an important PR: no pin either (D395 stateless); any Sol lane's merge lands it
  assert.equal(evalPr({ files: [file("cli/cmd/modelplan/consent_scopes.go")], comments: [comment("REVIEWER: ghsol"), comment(v("merge", H, "macrevb"))] }).state, R.SUCCESS);
  // a rename out of an important area, or any rename at all, is important on both gates (the coordinator sees no old path)
  const mv = [file("cli/internal/metrics/frame.go", { status: "renamed", previous_filename: "cli/internal/appserver/frame.go" })];
  const r = evalPr({ files: mv, comments: [comment(v("merge", H, "ghglm"))] });
  assert.equal(r.review, R.IMPORTANT); assert.equal(r.state, R.PENDING);
  assert.equal(R.reviewClass({ paths: ["src/b.ts"], renamed: R.hasRename([{ filename: "src/b.ts", status: "renamed", previous_filename: "src/a.ts" }]) }).why, "renamed file");
});

// ---- D481: PR GUI leg ----
const GM = await import("../merge-gates/gui-map.mjs");
const guiMap = GM.parseMap(readFileSync(join(root, "desktop/native/tools/ci/gui-test-map.json"), "utf8"));
const RING = "desktop/native/ModelPlanDock/Native/DockInstrumentRenderer.swift";
const guiRun = (conclusion = "success", id = 50, status = "completed", over = {}) => run(".github/workflows/desktop.yml", conclusion, id, status, {
  event: "workflow_dispatch", pull_requests: [], display_title: `desktop PR GUI #7 @ ${H}`, actor: ME, triggering_actor: ME, ...over });
const gjob = (name, conclusion = "success") => ({ name, conclusion });
const guiJobs = [gjob("gui-scope"), gjob("native (macos-latest) / native (macos-latest)")];
// What a green run's gui-scope recorded (the notice evaluate.mjs reads back): by default exactly the ring PR's classes.
const ringRecord = R.requiredGuiClasses([RING], [guiMap]).join(",");
const evalGate = ({ files = [file(RING)], runs = greenCi, statuses = [compileOk], maps = [guiMap], p = pr(), comments = [comment(v("merge", H, "macrev2"))], ownerGui = null, guiMapError = null } = {}) =>
  R.evaluatePr({ pr: p, items: R.feed(comments, []), files, runs, statuses, verifiedEdge: () => false, conf, guiMaps: maps, guiMapError, ownerGui });

// D547: the detailed PR GUI run judgement (prGuiState) is informational now; these helpers test it directly.
const evalGui = ({ files = [file(RING)], runs = greenCi, maps = [guiMap], p = pr(), ownerGui = null } = {}) => {
  const guiClasses = R.requiredGuiClasses(files.map((f) => f.filename), maps, { truncated: files.length >= R.FILE_LIST_LIMIT });
  return guiClasses.length ? { ...R.prGuiState(runs, p, guiClasses, R.requiredGuiClasses([], maps, { truncated: true }), ownerGui), guiClasses } : { state: R.SUCCESS, why: "no class", guiClasses };
};

test("D547: a PR head is never held for a PR GUI run; a failed one is only an info note", () => {
  const ok = evalGate();
  assert.equal(ok.state, R.SUCCESS, "no PR GUI run exists: not pending");
  assert.ok(ok.guiClasses.includes("app-integration:D65ZeroQuotaTests"));
  for (const runs of [[guiRun(null, 50, "in_progress")], [guiRun("cancelled")], [guiRun("success")]]) assert.equal(evalGate({ runs: [...greenCi, ...runs] }).state, R.SUCCESS);
  const failed = evalGate({ runs: [...greenCi, guiRun("failure")] });
  assert.equal(failed.state, R.SUCCESS);
  assert.match(failed.why, /PR GUI run failure/);
});

test("D547 (macrevb-1451-1): an unreadable or malformed advisory GUI map never blocks the PR status; group evaluation stays strict", async () => {
  const bad = [["unreadable", async () => { throw new Error("HTTP 503"); }], ["malformed", async () => GM.parseMap("{not json", "head:map")]];
  for (const [why, read] of bad) {
    const { maps, error } = await GM.advisoryMaps(read);
    assert.deepEqual(maps, [], why);
    assert.equal(error, "PR GUI map unreadable (advisory, D547)", why);
    const r = evalGate({ maps, guiMapError: error });
    assert.equal(r.state, R.SUCCESS, why);
    assert.match(r.why, /GUI map unreadable/, why);
  }
  // macrevb-1451-3: a filesystem error with a path in its message yields only the fixed text.
  const fs = await GM.advisoryMaps(async () => { throw Object.assign(new Error("ENOENT: no such file or directory, open '/home/runner/work/secret-acct/map.json'"), { code: "ENOENT" }); });
  assert.equal(fs.error, "PR GUI map unreadable (advisory, D547)");
  assert.doesNotMatch(evalGate({ maps: fs.maps, guiMapError: fs.error }).why, /runner|ENOENT|secret/);
  // macrevb-1451-2: required text first, the GUI advisory leads the info, so a long earlier note cannot push it out.
  const long = evalGate({ runs: [...greenCi, guiRun("failure")], comments: [comment(v("merge", H, "macrev2"))] });
  assert.match(R.description(long.why), /info: PR GUI run failure/);
  assert.ok(long.why.indexOf("info:") < long.why.indexOf("PR GUI run failure"));
  const ok = await GM.advisoryMaps(async () => [guiMap]);
  assert.equal(ok.error, null);
  assert.match(evalGate({ maps: ok.maps, runs: [...greenCi, guiRun("failure")] }).why, /PR GUI run failure/, "a readable map still reports a failed run");
  await gateReplay(async ({ replay, posts, group, first, intercept, setRefs }) => {
    intercept((path) => path === `/contents/${GM.MAP_PATH}`
      ? { content: Buffer.from("{not json").toString("base64") } : undefined);
    const queue = await replay(undefined, "workflow_dispatch", { group_sha: group });
    assert.notEqual(queue.code, 0, queue.out);
    assert.match(queue.out, /JSON/);
    assert.equal(posts.has(group), false, "group members read the map strictly");
    // #2737: a comment also evaluates the groups with its PR. The PR gets its status, and the run fails for the group, so it is tried again.
    const queued = await replay(undefined, "issue_comment");
    assert.notEqual(queued.code, 0, queued.out);
    assert.equal(posts.get(first), R.SUCCESS, "a strict group does not hold the PR status");
    assert.equal(posts.has(group), false);
    posts.clear();
    setRefs([]);
    const result = await replay(undefined, "issue_comment");
    assert.equal(result.code, 0, result.out);
    assert.equal(posts.get(first), R.SUCCESS, "the PR-head path is advisory");
  });
});

test("gui-pool: a hosted PR GUI run may skip native-owner-gui only when its recorded classes include no ownerGui class", () => {
  const noOwner = [gjob("gui-scope"), gjob("native-hosted (macos-15) / native-hosted-gui (macos-15)"), gjob("native-owner-gui (${{ matrix.os }})", "skipped")];
  const run = (jobs) => [...greenCi, guiRun("success", 50, "completed", { jobs, guiRecord: ringRecord, guiAbsent: "none" })];
  assert.equal(evalGui({ runs: run(noOwner), ownerGui: ["SomeOtherOwnerTests"] }).state, R.SUCCESS, "no ownerGui class in the record");
  assert.equal(evalGui({ runs: run(noOwner), ownerGui: null }).state, R.FAILURE, "ownerGui unknown: the pair stays required");
  const first = ringRecord.split(",")[0].replace(/^.*:/, "");
  assert.equal(evalGui({ runs: run(noOwner), ownerGui: [first] }).state, R.FAILURE, "an ownerGui class is in the record: the owner leg must have run");
  assert.equal(R.guiPoolState(noOwner.slice(0, 2), { ownerSkipped: true }).state, R.SUCCESS);
  assert.equal(R.guiPoolState([gjob("gui-scope"), gjob("native-owner-gui (macos-latest) / native-owner-gui (macos-latest)")], { ownerSkipped: true }).state, R.FAILURE, "the owner leg alone is not the GUI leg");
});

test("hosted GUI leg disabled in an older manifest: the gate counts no class as skippable; the repository manifest names its owner classes (macrevb-1485-6, #3053)", () => {
  assert.equal(R.ownerGuiList({ hostedGuiLeg: "disabled", packages: { a: { ownerGui: ["X"] } } }), null, "unknown ownerGui: the pair stays required");
  assert.deepEqual(R.ownerGuiList({ packages: { a: { ownerGui: ["X"] }, b: {} } }), ["X"], "switch absent: the old list");
  const real = JSON.parse(readFileSync(new URL("../../desktop/native/tools/ci/native-test-partition.json", import.meta.url), "utf8"));
  assert.deepEqual(R.ownerGuiList(real), [], "#4336: every GUI class runs on a hosted Mac");
  const noOwner = [gjob("gui-scope"), gjob("native-hosted (macos-15) / native-hosted-gui (macos-15)"), gjob("native-owner-gui (${{ matrix.os }})", "skipped")];
  const runs = [...greenCi, guiRun("success", 50, "completed", { jobs: noOwner, guiRecord: ringRecord, guiAbsent: "none" })];
  assert.equal(evalGui({ runs, ownerGui: R.ownerGuiList({ ...real, hostedGuiLeg: "disabled" }) }).state, R.FAILURE, "a hosted leg that ran nothing covers no GUI class");
  assert.match(ringRecord, /DockAccessibilityFrameTests/, "this record names an owner class");
  assert.equal(evalGui({ runs, ownerGui: R.ownerGuiList(real) }).state, R.SUCCESS, "it is a hosted class now, so the hosted leg covers it");
  const again = { packages: { a: { ownerGui: ["DockAccessibilityFrameTests"] } } };
  assert.equal(evalGui({ runs, ownerGui: R.ownerGuiList(again) }).state, R.FAILURE, "an owner class again: a run without the owner leg, also a gui_pool=hosted-only one (#3053), does not cover it");
});

test("D481: a ready PR whose paths map to GUI classes waits for an exact-head PR GUI run of them", () => {
  const waiting = evalGui();
  assert.equal(waiting.state, R.PENDING);
  assert.match(waiting.why, /^waiting for PR GUI run \(classes: (?:\w+, ){2}\w+ \+\d+\)/);
  assert.ok(waiting.guiClasses.includes("app-integration:D65ZeroQuotaTests"), "the full list is in the logged result");
  assert.ok(R.description(waiting.why).length <= 140);
  assert.equal(evalGui({ runs: [...greenCi, guiRun("success", 50, "completed", { jobs: guiJobs, guiRecord: ringRecord, guiAbsent: "none" })] }).state, R.SUCCESS);
  assert.equal(evalGui({ runs: [...greenCi, guiRun(null, 50, "in_progress")] }).state, R.PENDING, "running");
  assert.match(evalGui({ runs: [...greenCi, guiRun(null, 50, "queued")] }).why, /^PR GUI run in progress/);
  const failed = evalGui({ runs: [...greenCi, guiRun("failure")] });
  assert.equal(failed.state, R.FAILURE);
  assert.match(failed.why, /^PR GUI run failure \(classes: /);
  assert.equal(evalGui({ runs: [...greenCi, guiRun("cancelled")] }).state, R.FAILURE, "a cancelled newest run is re-dispatched, not a pass");
  assert.equal(evalGui({ runs: [...greenCi, guiRun("success")] }).state, R.PENDING, "jobs not read yet: not a pass");
  // The run must actually have run a GUI leg: one pool green.
  // A GUI job skipped before it expanded keeps its matrix expression in the name (gui-scope said run=false).
  const skipped = evalGui({ runs: [...greenCi, guiRun("success", 50, "completed", { jobs: [gjob("gui-scope"), gjob("native (${{ matrix.os }})", "skipped")], guiRecord: ringRecord, guiAbsent: "none" })] });
  assert.equal(skipped.state, R.FAILURE, "its selection found no class: disagrees with the gate's map");
  assert.match(skipped.why, /^PR GUI run ran no GUI leg, but the map needs classes: /);
  assert.equal(evalGui({ runs: [...greenCi, guiRun("success", 50, "completed", { jobs: [gjob("gui-scope"), gjob("native (macos-latest) / native (macos-latest)", "skipped")], guiRecord: ringRecord, guiAbsent: "none" })] }).state, R.FAILURE, "an expanded GUI job skipped");
  assert.equal(evalGui({ runs: [...greenCi, guiRun("success", 50, "completed", { jobs: [gjob("native (macos-latest) / native (macos-latest)")] })] }).state, R.FAILURE, "no gui-scope");
  const hosted = [gjob("gui-scope"), gjob("native-hosted (macos-15) / native-hosted-gui (macos-15)"), gjob("native-owner-gui (macos-latest) / native-owner-gui (macos-latest)")];
  assert.equal(evalGui({ runs: [...greenCi, guiRun("success", 50, "completed", { jobs: hosted, guiRecord: ringRecord, guiAbsent: "none" })] }).state, R.SUCCESS, "hosted pool pair");
  assert.equal(evalGui({ runs: [...greenCi, guiRun("success", 50, "completed", { jobs: hosted.slice(0, 2), guiRecord: ringRecord, guiAbsent: "none" })] }).state, R.FAILURE, "half the pair");
  // The newest bound run decides.
  assert.equal(evalGui({ runs: [...greenCi, guiRun("success", 50, "completed", { jobs: guiJobs, guiRecord: ringRecord, guiAbsent: "none" }), guiRun("failure", 51)] }).state, R.FAILURE);
  assert.equal(evalGui({ runs: [...greenCi, guiRun("failure", 50), guiRun("success", 51, "completed", { jobs: guiJobs, guiRecord: ringRecord, guiAbsent: "none" })] }).state, R.SUCCESS);
});

test("D481 (macrev2-1310-1): a green run counts only when its recorded class set covers the classes required now", () => {
  const green = (guiRecord) => [...greenCi, guiRun("success", 50, "completed", { jobs: guiJobs, guiAbsent: "none", ...(guiRecord === undefined ? {} : { guiRecord }) })];
  assert.equal(evalGui({ runs: green(ringRecord) }).state, R.SUCCESS);
  assert.equal(evalGui({ runs: green(ringRecord + ",settings:SettingsB5GridTests") }).state, R.SUCCESS, "a larger record is fine");
  // Same PR, same sha: main's map grows by one class after the run. The old run no longer satisfies the gate.
  const grown = { ...guiMap, areas: guiMap.areas.map((a) => a.area !== "dock-ring-presentation" ? a
    : { ...a, classes: { ...a.classes, "app-integration": [...a.classes["app-integration"], "StatusItemAnchorTests"].sort() } }) };
  assert.equal(R.requiredGuiClasses([RING], [grown]).length, R.requiredGuiClasses([RING], [guiMap]).length + 1, "the requirement grew by one");
  const stale = evalGui({ runs: green(ringRecord), maps: [grown] });
  assert.equal(stale.state, R.PENDING);
  assert.match(stale.why, /^re-run needed: PR GUI run did not cover StatusItemAnchorTests/);
  // A re-run at the same head that records the grown set passes again.
  assert.equal(evalGui({ runs: [...green(ringRecord), guiRun("success", 51, "completed", { jobs: guiJobs, guiRecord: R.requiredGuiClasses([RING], [grown]).join(","), guiAbsent: "none" })], maps: [grown] }).state, R.SUCCESS);
  // No record, an unreadable one, or "none" while classes are required: never a pass.
  for (const [why, rec] of [["no record", undefined], ["none", "none"], ["unqualified", "D65ZeroQuotaTests"], ["empty", ""], ["junk", "a:b;c"]]) {
    const r = evalGui({ runs: green(rec) });
    assert.equal(r.state, R.PENDING, why);
    assert.match(r.why, /^re-run needed: /, why);
  }
});

test("D481 (macrev2-1310-3): the newest same-head GUI attempt decides and only completion wakes the gate", () => {
  const older = guiRun("success", 50, "completed", { jobs: guiJobs, guiRecord: ringRecord, guiAbsent: "none" });
  assert.equal(evalGui({ runs: [...greenCi, older] }).state, R.SUCCESS, "first run green");
  for (const status of ["requested", "queued", "waiting", "pending", "in_progress"]) {
    const r = evalGui({ runs: [...greenCi, older, guiRun(null, 51, status)] });
    assert.equal(r.state, R.PENDING, status);
    assert.match(r.why, /^PR GUI run in progress/, status);
  }
  assert.equal(evalGui({ runs: [...greenCi, older, guiRun("failure", 51)] }).state, R.FAILURE, "the second run's completed result");
  assert.equal(evalGui({ runs: [...greenCi, older, guiRun("success", 51, "completed", { jobs: guiJobs, guiRecord: ringRecord, guiAbsent: "none" })] }).state, R.SUCCESS);
  const gates = readFileSync(join(root, ".github/workflows/merge-gates.yml"), "utf8");
  assert.match(gates, /^    types: \[completed\]$/m, "GUI progress is advisory and reconciliation reads the current attempt");
  const jobIf = /^    if: >-\n((?:      .*\n)+)/m.exec(gates)[1];
  // A PR GUI completion uses the dispatch title; other producers use their event type.
  assert.match(jobIf, /\(github\.event_name == 'workflow_run' && github\.event\.action == 'completed'\n\s+&& \(contains\(fromJSON\('\["pull_request","pull_request_review","merge_group"\]'\)/);
  const guiClause = /\|\| github\.event\.workflow_run\.event == 'workflow_dispatch' &&.*\n.*\n/.exec(jobIf)?.[0] ?? "";
  assert.match(guiClause, /startsWith\(github\.event\.workflow_run\.display_title, 'desktop PR GUI #'\)/);
  assert.doesNotMatch(guiClause, /event\.action/, "the trigger itself requires completion");
  const evaluate = readFileSync(join(root, "scripts/merge-gates/evaluate.mjs"), "utf8");
  assert.match(evaluate, /\/check-runs\/\$\{scope\.id\}\/annotations/, "the record is read from gui-scope's annotations");
});

test("D481 (macrev2-1310-1 round 2): a required class undeclared at the head holds the PR with \"merge main first\"", () => {
  // main's map gained StatusItemAnchorTests for the ring after the PR branched; gui-scope found it undeclared at the head,
  // dropped it from the run and recorded it as absent. The other selected classes ran green: still not a pass.
  const grown = { ...guiMap, areas: guiMap.areas.map((a) => a.area !== "dock-ring-presentation" ? a
    : { ...a, classes: { ...a.classes, "app-integration": [...a.classes["app-integration"], "StatusItemAnchorTests"].sort() } }) };
  const run = (guiAbsent, jobs = guiJobs) => [...greenCi, guiRun("success", 50, "completed", { jobs, guiRecord: ringRecord, guiAbsent })];
  const r = evalGui({ runs: run("app-integration:StatusItemAnchorTests"), maps: [grown] });
  assert.equal(r.state, R.PENDING);
  assert.match(r.why, /^merge main first: class StatusItemAnchorTests does not exist at this head/);
  // Every selected class absent: the GUI legs were skipped; it is still "merge main first", not a failure.
  assert.match(evalGui({ runs: run("app-integration:StatusItemAnchorTests", [gjob("gui-scope"), gjob("native (${{ matrix.os }})", "skipped")]), maps: [grown] }).why, /^merge main first: /);
  assert.match(evalGui({ runs: run("many:40") }).why, /^merge main first: 40 mapped classes do not exist at this head/);
  // An absent class this gate does not require does not hold it; a missing or unreadable absent record does.
  assert.equal(evalGui({ runs: run("app-integration:SomeOtherTests") }).state, R.SUCCESS);
  for (const bad of [undefined, "", "Junk"]) assert.match(evalGui({ runs: run(bad) }).why, /^re-run needed: /, String(bad));
});

test("D481 (macrev2-1310-4): hashed records stay under the annotation limit and compare with the gate's own selection", () => {
  const M = GM;
  // The 3,000-file capped list: every class of the maps is required, and the run records "all@<hash>".
  const many = Array.from({ length: R.FILE_LIST_LIMIT }, (_, i) => file(`docs/${i}.md`));
  const full = R.requiredGuiClasses([], [guiMap], { truncated: true });
  const allRec = M.makeRecord(full, full);
  assert.match(allRec, /^all@[0-9a-f]{64}$/);
  assert.ok(full.join(",").length > 4096, "the plain list would be truncated by GitHub");
  const cap = (guiRecord) => evalGui({ files: many, runs: [...greenCi, guiRun("success", 50, "completed", { jobs: guiJobs, guiRecord, guiAbsent: "none" })] });
  assert.equal(cap(allRec).state, R.SUCCESS, "a complete capped run passes");
  assert.match(cap(full.join(",").slice(0, 4096)).why, /^re-run needed: /, "a truncated plain record holds");
  assert.match(cap(`all@${"0".repeat(64)}`).why, /^re-run needed: PR GUI run's hashed class set/, "another full set holds");
  assert.match(cap(M.makeRecord(full.slice(1), full)).why, /^re-run needed: /, "one class short holds");
  // A long selection that is not the full set: "sha256:<hash>:<count>" of exactly the required set.
  const big = Array.from({ length: 160 }, (_, i) => `ZzLongGeneratedClassNameNumber${String(i).padStart(3, "0")}Tests`);
  const extra = { ...guiMap, areas: [{ area: "cli-big", paths: ["cli/**"], classes: { "app-integration": big } }] };
  const req = R.requiredGuiClasses(["cli/x.go"], [guiMap, extra]);
  const hashRec = M.makeRecord(req, R.requiredGuiClasses([], [guiMap, extra], { truncated: true }));
  assert.match(hashRec, /^sha256:[0-9a-f]{64}:160$/);
  const ev = (guiRecord) => evalGui({ files: [file("cli/x.go")], maps: [guiMap, extra], runs: [...greenCi, guiRun("success", 50, "completed", { jobs: guiJobs, guiRecord, guiAbsent: "none" })] });
  assert.equal(ev(hashRec).state, R.SUCCESS);
  assert.match(ev(hashRec.replace(/:160$/, ":159")).why, /^re-run needed: /);
  assert.match(ev(M.makeRecord(req.slice(1), [])).why, /^re-run needed: /, "a different set's hash holds");
  for (const r of [allRec, hashRec, M.makeAbsent(big.map((c) => `app-integration:${c}`))]) assert.ok(r.length <= M.RECORD_MAX && r.length < 4096);
});

test("D481: only a run bound to this PR's exact head, branch and repository, dispatched by the trusted account, counts", () => {
  const ok = { jobs: guiJobs, guiRecord: ringRecord, guiAbsent: "none" };
  for (const [why, over] of [
    ["another PR in the title", { display_title: `desktop PR GUI #8 @ ${H}` }],
    ["another head in the title", { display_title: `desktop PR GUI #7 @ ${OLD}` }],
    ["run at another commit", { head_sha: OLD }],
    ["another branch", { head_branch: "feature/y" }],
    ["a fork's run", { head_repository: { full_name: "fork/modelplan" } }],
    ["untrusted actor", { actor: { login: "guanbear", id: 1 } }],
    ["untrusted triggering actor", { triggering_actor: { login: "x", id: 2 } }],
    ["not a dispatch", { event: "push" }],
    ["another workflow", { path: ".github/workflows/ci.yml", workflow_id: ".github/workflows/ci.yml" }],
    ["a D112 merge run", { display_title: "desktop PR #7 merged with main" }],
  ]) assert.equal(evalGui({ runs: [...greenCi, guiRun("success", 50, "completed", { ...ok, ...over })] }).state, R.PENDING, why);
  assert.equal(evalGui({ runs: [...greenCi, guiRun("success", 50, "completed", { ...ok, path: ".github/workflows/desktop.yml@refs/heads/feature/x" })] }).state, R.SUCCESS, "a path with @ref");
});

test("D481: PRs with no mapped class, drafts and maps-off are unaffected; a PR GUI run never stands in for the PR's own desktop run", () => {
  assert.equal(evalGui({ files: [file("scripts/tool.mjs")] }).state, R.SUCCESS, "no mapped path");
  assert.equal(evalGui({ files: [file("desktop/native/ModelPlanDock/README.md")] }).state, R.SUCCESS, "native but unmapped");
  assert.equal(evalGui({ maps: null }).state, R.SUCCESS, "no map given");
  assert.equal(evalGui({ maps: [] }).state, R.SUCCESS);
  assert.match(evalGate({ p: pr({ draft: true }) }).why, /^draft/);
  // mac-compile is reported first: the coordinator dispatches the PR GUI run only after it passed.
  assert.match(evalGate({ statuses: [] }).why, /^waiting for mac-compile at this head/);
  // The PR's pull_request desktop run failed: a newer green PR GUI run (same workflow) must not displace it in ciState.
  const prDesktopRed = run(".github/workflows/desktop.yml", "failure", 40);
  const r = evalGate({ runs: [...greenCi, prDesktopRed, guiRun("success", 50, "completed", { jobs: guiJobs, guiRecord: ringRecord, guiAbsent: "none" })] });
  assert.equal(r.state, R.FAILURE);
  assert.match(r.why, /desktop\.yml failure/);
  // ... and a failed PR GUI run is reported as such, not as a desktop CI failure; an unrequired one is ignored.
  assert.match(evalGate({ runs: [...greenCi, run(".github/workflows/desktop.yml", "success", 40), guiRun("failure", 50)] }).why, /PR GUI run failure/);
  assert.equal(evalGui({ files: [file("scripts/tool.mjs")], runs: [...greenCi, guiRun("failure", 50)] }).state, R.SUCCESS);
  // A cut-off file list could hide a mapped path: every mapped class is required.
  const many = Array.from({ length: R.FILE_LIST_LIMIT }, (_, i) => file(`docs/${i}.md`));
  const cut = evalGui({ files: many });
  assert.equal(cut.state, R.PENDING);
  assert.ok(cut.guiClasses.length > 50);
  // The head's own map (a PR adding an area) is unioned with main's.
  const extra = { ...guiMap, areas: [{ area: "cli-test", paths: ["cli/**"], classes: { settings: ["SettingsB5GridTests"] } }] };
  assert.match(evalGui({ files: [file("cli/main.go")], maps: [guiMap, extra] }).why, /^waiting for PR GUI run \(classes: SettingsB5GridTests\)/);
});

test("D481: desktop.yml's PR GUI title is what the gate binds, and merge-gates re-evaluates on it with the map checked out", async () => {
  const desktop = readFileSync(join(root, ".github/workflows/desktop.yml"), "utf8");
  const fmt = /^run-name: .*format\('(desktop PR GUI #\{0\} @ \{1\})', inputs\.pr, inputs\.sha\)/m.exec(desktop)?.[1];
  assert.ok(fmt, "run-name formats the PR GUI title from pr and sha");
  assert.match(fmt.replace("{0}", "7").replace("{1}", H), R.PR_GUI_TITLE);
  const gates = readFileSync(join(root, ".github/workflows/merge-gates.yml"), "utf8");
  const sparse = /sparse-checkout: \|\n((?:\s+\S+\n)+)/.exec(gates)[1].trim().split(/\s+/);
  assert.ok(sparse.includes("desktop/native/tools/ci"), "main's GUI test map reaches the gate");
  const jobIf = /^    if: >-\n((?:      .*\n)+)/m.exec(gates)[1];
  assert.match(jobIf, /\|\| github\.event\.workflow_run\.event == 'workflow_dispatch' && \(github\.event\.workflow_run\.path == '\.github\/workflows\/desktop\.yml'\n\s+&& startsWith\(github\.event\.workflow_run\.display_title, 'desktop PR GUI #'\)\n/);
  // desktop.yml sets run-name, so workflow_run.name is the run title, never "desktop": match by path.
  assert.doesNotMatch(jobIf, /workflow_run\.name == 'desktop'/, "the PR GUI clause must not match the workflow name");
  assert.match(jobIf, /workflow_run\.path == '\.github\/workflows\/desktop\.yml'/);
  await gateReplay(async ({ replay, headRun, first, posts, requests, setRefs }) => {
    setRefs([]);
    const gui = { ...headRun, path: ".github/workflows/desktop.yml", event: "workflow_dispatch",
      display_title: fmt.replace("{0}", "7").replace("{1}", first) };
    const result = await replay(gui);
    assert.equal(result.code, 0, result.out);
    assert.ok(requests.includes(`/contents/${GM.MAP_PATH}`), "the evaluator reads the GUI map");
    assert.equal(posts.get(first), R.SUCCESS, "a PR GUI run re-evaluates its PR");
  });
});

// ---- D488 (owner 2026-11-28): merge-queue GUI leg for the group tail only ----
const D = await import("../merge-gates/gui-defer.mjs");
const GUI_JOB = "native (macos-latest) / native (macos-latest)";
const SHA1 = "1".repeat(40), SHA2 = "2".repeat(40), SHA3 = "3".repeat(40);
const djob = (name, conclusion, steps = []) => ({ name, conclusion, steps });
const coverRun = (over = {}) => ({ id: 902, path: ".github/workflows/desktop.yml", event: "merge_group", head_sha: SHA3,
  head_branch: `gh-readonly-queue/main/pr-1306-${SHA2}`, head_repository: { full_name: "modelplan/modelplan" }, created_at: "2026-11-28T09:33:00Z", status: "completed", conclusion: "success", ...over });
const HL_JOB = "native-headless (macos-latest) / native-headless (macos-latest)";
const coverJobs = [djob("gui-scope", "success"), djob("gui-defer", "success"), djob(GUI_JOB, "success"), djob(HL_JOB, "success"), djob("cockpit-spi-tests", "success"), djob("app-smoke", "success")];
const deferred = [djob("queue-scope", "success"), djob("gui-scope", "success"),
  djob("gui-defer", "success", [{ name: "GUI covered by a later group", conclusion: "success" }]), djob("native (${{ matrix.os }})", "skipped")];

test("D524: native-headless waits for gui-defer and skips only on an explicit own=false in the queue", () => {
  const desktop = readFileSync(join(root, ".github/workflows/desktop.yml"), "utf8");
  const job = desktop.split("\n  native-headless:\n")[1].split("\n  runner-probe:\n")[0];
  assert.match(job, /needs: \[queue-scope, pr-scope, gui-defer, nongui-pool\]/);
  const cond = /if: \$\{\{ (.*) \}\}\n/.exec(job)[1];
  // Evaluate the queue clause for each gui-defer outcome: only result=success with own=false may skip.
  const clause = /\(github\.event_name != 'merge_group' \|\| \(needs\.gui-defer\.result != 'success' \|\| needs\.gui-defer\.outputs\.own != 'false'\)\)/;
  assert.match(cond, clause);
  const runs = (result, own) => result !== "success" || own !== "false";
  assert.equal(runs("success", "false"), false, "covered: defers");
  assert.equal(runs("failure", "false"), true, "own=false written but the job failed: runs");
  assert.equal(runs("skipped", ""), true, "gui-defer skipped: runs");
  assert.equal(runs("success", "true"), true);
  // D524 rollout: until main's rules.mjs carries this marker gui-defer answers own=true, so the skip cannot precede the verifier.
  assert.equal(R.GUI_COVER_MARKER, "D547-v1");
  assert.doesNotMatch(job, /github\.event_name != 'pull_request' &&[^\n]*gui-defer/, "PR and push runs do not depend on gui-defer");
});

test("D488 gate: a deferred GUI leg passes only with a verified covering run", () => {
  const cover = { record: { runId: 902, sha: SHA3 }, run: coverRun(), jobs: coverJobs, contains: true };
  const leg = (jobs, c, o = {}) => R.guiLegState(jobs, { cover: c, groupSha: SHA1, runId: 901, ...o });
  const ok = leg(deferred, cover);
  assert.equal(ok.state, R.SUCCESS);
  assert.equal(ok.why, "GUI leg covered by #1306 merge_group run 902");
  // Not covered: every unverifiable piece fails closed.
  assert.equal(leg(deferred, null).state, R.FAILURE, "cover not read");
  assert.equal(leg(deferred, { ...cover, contains: false }).state, R.FAILURE, "covering commit does not contain the group");
  assert.equal(leg(deferred, { ...cover, contains: undefined }).state, R.FAILURE, "containment not proven");
  assert.equal(leg(deferred, { ...cover, run: coverRun({ event: "workflow_dispatch" }) }).state, R.FAILURE, "not a merge_group run");
  assert.equal(leg(deferred, { ...cover, run: coverRun({ head_repository: { full_name: "fork/modelplan" } }) }).state, R.FAILURE, "another repository");
  assert.equal(leg(deferred, { ...cover, run: coverRun({ path: ".github/workflows/ci.yml" }) }).state, R.FAILURE, "another workflow");
  assert.equal(leg(deferred, { ...cover, run: coverRun({ head_branch: "feature/x" }) }).state, R.FAILURE, "not a queue branch");
  assert.equal(leg(deferred, { ...cover, run: coverRun({ id: 901 }) }, {}).state, R.FAILURE, "this group's own run");
  assert.equal(leg(deferred, { ...cover, run: coverRun({ head_sha: SHA1 }) }).state, R.FAILURE, "same commit");
  assert.equal(leg(deferred, { ...cover, record: { runId: 903, sha: SHA3 } }).state, R.FAILURE, "record names another run");
  assert.equal(leg(deferred, { ...cover, jobs: [djob("gui-scope", "success"), djob(GUI_JOB, "failure")] }).state, R.FAILURE, "covering GUI leg failed");
  assert.equal(leg(deferred, { ...cover, jobs: [djob("gui-scope", "success"), djob(GUI_JOB, "in_progress")] }).state, R.FAILURE, "covering GUI leg unfinished");
  assert.equal(leg(deferred, { ...cover, jobs: [djob("gui-scope", "success"), djob(GUI_JOB, "skipped")] }).state, R.FAILURE, "covering run skipped its GUI leg");
  assert.equal(leg(deferred, { ...cover, jobs: [djob("queue-scope", "success", [{ name: R.GUI_NOT_NEEDED_STEP, conclusion: "success" }]), djob(GUI_JOB, "skipped")] }).state, R.FAILURE, "'not needed' never covers");
  assert.equal(leg(deferred, { ...cover, jobs: [djob(GUI_JOB, "success")] }).state, R.FAILURE, "covering run without gui-scope");
  assert.equal(leg(deferred, { ...cover, jobs: null }).state, R.FAILURE, "covering jobs not read");
  // D524: the deferred group skipped native-headless; the head's must be green too.
  assert.equal(leg([...deferred, djob(HL_JOB, "skipped")], cover).state, R.SUCCESS, "non-head headless skipped, head's succeeded");
  assert.equal(leg([...deferred, djob(HL_JOB, "skipped")], { ...cover, jobs: coverJobs.map((j) => j.name === HL_JOB ? djob(HL_JOB, "failure") : j) }).state, R.FAILURE, "head's headless failed");
  assert.equal(leg([...deferred, djob(HL_JOB, "skipped")], { ...cover, jobs: coverJobs.map((j) => j.name === HL_JOB ? djob(HL_JOB, "skipped") : j) }).state, R.FAILURE, "head's headless skipped");
  assert.equal(leg([...deferred, djob(HL_JOB, "skipped")], { ...cover, jobs: coverJobs.filter((j) => j.name !== HL_JOB) }).state, R.FAILURE, "head's headless missing");
  // The claim is the step, not the job: a green gui-defer without the covered step (own=true) needs its own GUI leg.
  const noStep = deferred.map((j) => j.name === "gui-defer" ? djob("gui-defer", "success", [{ name: "GUI covered by a later group", conclusion: "skipped" }]) : j);
  assert.equal(leg(noStep, cover).state, R.FAILURE, "own=true but no GUI leg ran");
  assert.equal(leg(deferred.map((j) => j.name === "gui-defer" ? { ...j, conclusion: "failure" } : j), cover).state, R.FAILURE, "defer failed");
  // An own GUI leg still decides by itself; a cover cannot rescue a failed one.
  assert.equal(leg([...deferred.slice(0, 3), djob(GUI_JOB, "failure")], cover).state, R.FAILURE);
  assert.equal(leg([...deferred.slice(0, 3), djob(GUI_JOB, "success")], null).state, R.SUCCESS);
  // Through evaluateGroup.
  const runs = R.QUEUE_WORKFLOWS.map((path, i) => qrun(path, "success", 1, "completed", { check_suite_id: 100 + i, jobs: replayQueueJobs(path) }));
  const g = (c) => R.evaluateGroup({ steps: [{ pr: 7, prResult: { state: R.SUCCESS, why: "ok" }, mergeProof: { ok: true } }], queueRuns: runs, desktopJobs: deferred, guiCover: c, groupSha: SHA1, desktopRunId: 901 });
  assert.equal(g(cover).state, R.SUCCESS);
  assert.equal(g(null).state, R.FAILURE);
  assert.equal(R.parseCoverRecord(`run=902 sha=${SHA3}`).runId, 902);
  for (const bad of ["run=902", `run=0 sha=${SHA3}`, `run=902 sha=${SHA3} x`, null]) assert.equal(R.parseCoverRecord(bad), null, String(bad));
  assert.equal(R.queuePrOf(`refs/heads/gh-readonly-queue/main/pr-12-${SHA1}`), 12);
  assert.equal(R.queuePrOf("refs/heads/gh-readonly-queue/main/pr-12-x"), null);
});

// A stub GitHub: a scripted queue per poll (last one repeats), merge_group runs, jobs per run id, compare per head.
// mainRules: the text of main's scripts/merge-gates/rules.mjs the defer reads (default: this checkout's, which carries
// the D488 marker); a function gets the call count; null = unreadable.
const NEW_RULES = readFileSync(join(root, "scripts/merge-gates/rules.mjs"), "utf8");
function stubGh({ queues, runs = () => [], ciRuns = () => [], jobs = {}, compare = {}, graphqlFail = 0, mainRules = NEW_RULES }) {
  let rulesReads = 0;
  let poll = 0, gfails = 0;
  const calls = [];
  return {
    calls,
    graphql: async (q) => {
      calls.push("graphql");
      if (gfails++ < graphqlFail) throw new Error("graphql down");
      const nodes = queues[Math.min(poll++, queues.length - 1)];
      return { repository: { mergeQueue: { entries: { nodes } } } };
    },
    all: async (path) => {
      calls.push(path);
      if (/\/workflows\/desktop\.yml\/runs\?event=merge_group/.test(path)) return runs(poll);
      if (/\/workflows\/ci\.yml\/runs\?event=merge_group/.test(path)) return ciRuns(poll);
      const m = /\/runs\/(\d+)\/jobs/.exec(path);
      if (m) { const j = jobs[m[1]]; if (typeof j === "function") return j(poll); if (!j) throw new Error("404"); return j; }
      throw new Error(`unexpected ${path}`);
    },
    get: async (path) => {
      calls.push(path);
      if (path === "/contents/scripts/merge-gates/rules.mjs?ref=main") {
        const text = typeof mainRules === "function" ? mainRules(rulesReads++) : mainRules;
        if (text == null) throw new Error("HTTP 404");
        return { content: Buffer.from(text, "utf8").toString("base64"), encoding: "base64" };
      }
      const m = /\/compare\/([0-9a-f]{40})\.\.\.([0-9a-f]{40})$/.exec(path);
      if (m && compare[m[2]]) return compare[m[2]];
      throw new Error(`404 ${path}`);
    },
  };
}
const entry = (pr, position, state = "AWAITING_CHECKS", oid = null) => ({ pullRequest: { number: pr }, position, state, headCommit: oid ? { oid } : null });
const REF = `refs/heads/gh-readonly-queue/main/pr-1302-${SHA2}`;
async function runDefer(gh, over = {}) {
  let t = Date.parse("2026-11-28T09:33:30Z");
  const slept = [];
  const r = await D.defer({ gh, repo: "modelplan/modelplan", sha: SHA1, runId: 901, ref: REF, now: () => t, sleep: async (ms) => { slept.push(ms); t += ms; },
    deadlineMs: 10 * 60000, intervalMs: 60000, settleMs: 90000, ...over });
  return { ...r, polls: slept.length };
}

test("D488 defer: the tail runs its own GUI leg after the settle time; doubt runs it too", async () => {
  const tail = await runDefer(stubGh({ queues: [[entry(1234, 1, "MERGEABLE"), entry(1302, 2)]] }));
  assert.equal(tail.own, true, tail.why);
  assert.match(tail.why, /tail of the building window/);
  assert.equal(tail.polls, 2, "waits out the 90 s settle before deciding (later entries may still be joining)");
  // A QUEUED or UNMERGEABLE later entry is outside the build window or failing: still the tail.
  const outside = await runDefer(stubGh({ queues: [[entry(1302, 1), entry(1306, 2, "QUEUED"), entry(1307, 3, "UNMERGEABLE")]] }));
  assert.equal(outside.own, true);
  // The queue unreadable three times in a row: own GUI leg (today's behaviour), never a cover.
  const down = await runDefer(stubGh({ queues: [[entry(1302, 1), entry(1306, 2)]], graphqlFail: 3 }));
  assert.equal(down.own, true);
  assert.match(down.why, /unreadable/);
  // Not a queue branch.
  assert.equal((await runDefer(stubGh({ queues: [[]] }), { ref: "refs/heads/main" })).own, true);
  // Found by its group commit when the PR number does not match.
  assert.equal(D.queuePosition([entry(9, 1, "AWAITING_CHECKS", SHA1), entry(10, 2)], { pr: 1302, sha: SHA1 }).tail, false);
});

test("D488 defer: a non-tail entry is covered only by a later group containing it with a green GUI leg", async () => {
  const later = coverRun();
  const queue = [[entry(1302, 1), entry(1306, 2)]];
  // Covered at the third poll: the later group's GUI leg finishes then.
  const gh = stubGh({ queues: queue, runs: () => [later], compare: { [SHA3]: { status: "ahead", ahead_by: 1, behind_by: 0 } },
    jobs: { 902: (poll) => [djob("gui-scope", "success"), djob(GUI_JOB, poll >= 3 ? "success" : null), djob(HL_JOB, poll >= 3 ? "success" : null), djob("cockpit-spi-tests", "success"), djob("app-smoke", "success")] } });
  const covered = await runDefer(gh);
  assert.equal(covered.own, false, covered.why);
  assert.equal(covered.cover.id, 902);
  assert.equal(covered.why, "covered by #1306 merge_group run 902");
  assert.equal(gh.calls.filter((c) => c.startsWith("/compare/")).length, 1, "containment is asked once per commit");
  // Not covered: the later commit does not contain this group (e.g. a re-formed group on another base).
  const apart = await runDefer(stubGh({ queues: queue, runs: () => [later], compare: { [SHA3]: { status: "diverged", ahead_by: 1, behind_by: 1 } }, jobs: { 902: coverJobs } }));
  assert.equal(apart.fail, true, "never covered, never the tail: fails at the deadline");
  assert.match(apart.why, /no verified covering GUI run within 10 min/);
  // Not covered: the containing run's GUI leg failed, was skipped, or the jobs cannot be read.
  for (const jobs of [[djob("gui-scope", "success"), djob(GUI_JOB, "failure")], [djob("gui-scope", "success"), djob(GUI_JOB, "skipped")], undefined]) {
    const r = await runDefer(stubGh({ queues: queue, runs: () => [later], compare: { [SHA3]: { status: "ahead", ahead_by: 1, behind_by: 0 } }, jobs: jobs ? { 902: jobs } : {} }));
    assert.equal(r.own, undefined, JSON.stringify(jobs));
    assert.equal(r.fail, true);
  }
  // Not covered: this group's own run, another repository, an older run, a non-merge_group run.
  for (const run of [coverRun({ id: 901 }), coverRun({ head_repository: { full_name: "x/y" } }), coverRun({ created_at: "2026-11-28T08:00:00Z" }), coverRun({ event: "push" })]) {
    const r = await runDefer(stubGh({ queues: queue, runs: () => [run], compare: { [SHA3]: { status: "ahead", ahead_by: 1, behind_by: 0 } }, jobs: { 902: coverJobs, 901: coverJobs } }));
    assert.equal(r.fail, true, JSON.stringify(run));
  }
  // identical commit is not "later".
  const same = await runDefer(stubGh({ queues: queue, runs: () => [later], compare: { [SHA3]: { status: "identical", ahead_by: 0, behind_by: 0 } }, jobs: { 902: coverJobs } }));
  assert.equal(same.fail, true);
});

test("D488 defer: when the later entries leave, the entry becomes the tail and runs its own GUI leg", async () => {
  // Poll 1-2: #1306 behind us; then #1306 is removed (its GUI leg failed): we are the tail.
  const failedLater = coverRun();
  const gh = stubGh({ queues: [[entry(1302, 1), entry(1306, 2)], [entry(1302, 1), entry(1306, 2)], [entry(1302, 1), entry(1306, 2, "UNMERGEABLE")], [entry(1302, 1)]],
    runs: () => [failedLater], compare: { [SHA3]: { status: "ahead", ahead_by: 1, behind_by: 0 } }, jobs: { 902: [djob("gui-scope", "success"), djob(GUI_JOB, "failure")] } });
  const r = await runDefer(gh);
  assert.equal(r.own, true, r.why);
  assert.equal(r.polls, 2);
  // The entry itself left the queue (dequeued) without any cover: fail, never pass.
  const gone = await runDefer(stubGh({ queues: [[entry(1302, 1), entry(1306, 2)], [entry(1306, 1)]] }));
  assert.equal(gone.fail, true);
  assert.match(gone.why, /left the merge queue/);
  // ...but a verified cover found meanwhile still counts (HEADGREEN merged the whole group).
  const merged = await runDefer(stubGh({ queues: [[entry(1302, 1), entry(1306, 2)], []], runs: (poll) => (poll >= 2 ? [coverRun()] : []),
    compare: { [SHA3]: { status: "ahead", ahead_by: 1, behind_by: 0 } }, jobs: { 902: coverJobs } }));
  assert.equal(merged.own, false, merged.why);
});

// macrevb-1317-1: merge-gates.yml judges a group with main's evaluator. Before main's rules.mjs can verify a cover
// (rollout of D488 itself, or a revert), a group must keep its own GUI leg, even when a verified cover exists.
test("D488 rollout: no deferral until main's evaluator carries the cover marker", async () => {
  assert.ok(NEW_RULES.split("\n").includes(D.COVER_MARKER), "this rules.mjs carries the marker gui-defer looks for");
  assert.equal(typeof R.guiCoverState, "function", "and the verifier the marker promises");
  // Fixture: main before D488 has no cover marker, independently of the checkout's merge base.
  const preD488 = NEW_RULES.replace(D.COVER_MARKER, "");
  const covered = (mainRules) => stubGh({ queues: [[entry(1302, 1), entry(1306, 2)]], runs: () => [coverRun()],
    compare: { [SHA3]: { status: "ahead", ahead_by: 1, behind_by: 0 } }, jobs: { 902: coverJobs }, mainRules });
  // Mixed revision: new workflow and script, old main evaluator -> own GUI leg, decided at once (no wait).
  const old = await runDefer(covered(preD488));
  assert.equal(old.own, true, old.why);
  assert.match(old.why, /cannot verify a GUI cover yet/);
  assert.equal(old.polls, 0);
  // The old evaluator really would fail a deferred group: the reason this guard exists (the skip reads as missing).
  assert.equal(R.guiLegState(deferred, { cover: null }).state, R.FAILURE);
  // D524 mixed-revision replay: a main that only advertises D488-v1 cannot verify the head's native-headless, so no group defers.
  const d488 = await runDefer(covered(NEW_RULES.replace(D.COVER_MARKER, 'export const GUI_COVER_MARKER = "D488-v1";')));
  assert.equal(d488.own, true, d488.why);
  // Unreadable main rules: own GUI leg.
  assert.equal((await runDefer(covered(null))).own, true);
  // Both components active: the same group is covered, and the gate passes it only with the authenticated run.
  const both = await runDefer(covered(NEW_RULES));
  assert.equal(both.own, false, both.why);
  assert.equal(both.cover.id, 902);
  const cover = { record: { runId: 902, sha: SHA3 }, run: both.cover, jobs: coverJobs, contains: true };
  assert.equal(R.guiLegState(deferred, { cover, groupSha: SHA1, runId: 901 }).state, R.SUCCESS);
  assert.equal(R.guiLegState(deferred, { cover: { ...cover, contains: false }, groupSha: SHA1, runId: 901 }).state, R.FAILURE);
  // main loses the marker (revert) while the entry waits: re-checked before the cover is used -> own GUI leg.
  const reverted = await runDefer(covered((n) => (n === 0 ? NEW_RULES : preD488)));
  assert.equal(reverted.own, true, reverted.why);
  // A marker line with another value does not count.
  assert.equal((await runDefer(covered(NEW_RULES.replace(D.COVER_MARKER, 'export const GUI_COVER_MARKER = "D488-v0";')))).own, true);
});

// ---- D493: approved decisions are protected by tests ----
const patchFile = (filename, patch, extra = {}) => file(filename, { status: "modified", patch, ...extra });
const withBody = (body) => pr({ body });
const dt = (files, body = "Scenarios: none") => evalPr({ files, p: withBody(body) });

test("D493 rule 1: removing or retitling a test that names a decision fails unless Supersedes names it", () => {
  const removed = patchFile("scripts/tests/a.test.mjs", `@@ -1,3 +1,2 @@\n ctx\n-test("D337 small card shows the readout", () => {\n+test("other", () => {`);
  const r = dt([removed]);
  assert.equal(r.state, R.FAILURE);
  assert.match(r.why, /D337/);
  assert.match(r.why, /small card shows the readout/);
  assert.match(r.why, /a\.test\.mjs/);
  // retitled: the old title line is gone, a different one added
  const retitled = patchFile("a.spec.ts", `@@ -1 +1 @@\n-  test("D12 old title", async () => {\n+  test("D12 new title", async () => {`);
  assert.equal(dt([retitled]).state, R.FAILURE);
  // a moved or unchanged title line is fine
  const moved = patchFile("a.test.mjs", `@@ -1 +1 @@\n-test("D12 same", () => {\n+test("D12 same", () => {`);
  assert.notEqual(dt([moved]).state, R.FAILURE);
  // exception
  assert.notEqual(dt([removed], "Supersedes: D337 by D444").state, R.FAILURE);
  assert.equal(dt([removed], "Supersedes: D12 by D444").state, R.FAILURE, "must name the same decision");
  // #3389: no caller has to switch the rule on
  assert.equal(evalPr({ files: [removed], p: withBody("x") }).state, R.FAILURE);
});

test("D493 rule 1: a title moved unchanged to another test file is not removed, and not new", () => {
  const out = (f, n = 1) => patchFile(f, "@@ -1 +0,0 @@\n" + Array(n).fill('-test("D12 same", () => {').join("\n"));
  const into = (f, title = "D12 same") => patchFile(f, `@@ -0,0 +1 @@\n+test("${title}", async () => {`);
  assert.notEqual(dt([out("big.spec.mjs"), into("small.spec.mjs")]).state, R.FAILURE, "split");
  assert.notEqual(dt([into("a-small.spec.mjs"), out("big.spec.mjs")]).state, R.FAILURE, "in either order");
  assert.equal(dt([out("big.spec.mjs"), into("small.spec.mjs", "D12 other")]).state, R.FAILURE, "retitled on the way");
  assert.equal(dt([out("big.spec.mjs"), into("docs/notes.md")]).state, R.FAILURE, "not a test file");
  assert.equal(dt([out("big.spec.mjs", 2), into("small.spec.mjs")]).state, R.FAILURE, "one of two copies is gone");
  assert.equal(dt([out("big.spec.mjs"), into("small.spec.mjs")], "Decisions: D12").state, R.FAILURE, "a moved title proves no new decision");
});

test("D493: editing two of three identical titles still leaves one removal", () => {
  const old = '-test("D12 same", () => {});\n';
  const edited = '+test("D12 same", async () => {});\n';
  const files = [patchFile("a.spec.ts", old.repeat(3) + edited.repeat(2))];
  assert.match(dt(files).why, /D12 test removed/);
});

test("D493: moving one copy while editing another is neither a removal nor new evidence", () => {
  const out = '-test("D12 same", () => {});\n';
  const into = '+test("D12 same", () => {});\n';
  const edit = out + '+test("D12 same", async () => {});\n';
  for (const [a, b] of [[out, edit + into], [out + edit, into]]) {
    const files = [patchFile("a.spec.ts", a), patchFile("b.spec.ts", b)];
    assert.notEqual(dt(files).state, R.FAILURE);
    assert.match(dt(files, "Decisions: D12").why, /no added test title/);
  }
});

test("D493: a title moved into a block comment is a removal", () => {
  const out = patchFile("a.spec.ts", '@@ -1 +0,0 @@\n-test("D12 same", () => {});');
  const into = (...lines) => patchFile("b.spec.ts", "@@ -1,2 +1,4 @@\n" + lines.join("\n"));
  const title = 'test("D12 same", () => {});';
  for (const lines of [["+/* " + title + " */"], ["+/*", "+" + title, "+*/"], [" /* kept", "+" + title, " */"]])
    assert.equal(dt([out, into(...lines)]).state, R.FAILURE, lines.join(" | "));
  for (const lines of [["+/* moved */ " + title], ["+/*", "+ note", "+*/", "+" + title], ['+const all = "tests/**/*.ts";', "+" + title]])
    assert.notEqual(dt([out, into(...lines)]).state, R.FAILURE, lines.join(" | "));
});

test("D493: only a real declaration in another test file offsets a removal", () => {
  for (const [suffix, line] of [
    [".spec.ts", 'test("D12 same", () => {});'],
    ["_test.go", 't.Run("D12 same", func(t *testing.T) {})'],
    ["Tests.swift", "func testD12Same() {}"],
  ]) {
    const out = patchFile("a" + suffix, "-" + line);
    const move = (prefix) => dt([out, patchFile("b" + suffix, "+" + prefix + line)]);
    assert.notEqual(move("").state, R.FAILURE);
    if (suffix === ".spec.ts") assert.notEqual(move('setup("https://example.org"); ').state, R.FAILURE);
    assert.match(move("  // ").why, /D12 test removed/);
    assert.match(move("setup(); // ").why, /D12 test removed/);
  }
});

test("D493 rule 1: Go, Swift and comment titles; ordinary lines and non-test files are ignored", () => {
  const go = patchFile("cli/x_test.go", `@@ -1 +0,0 @@\n-func TestD177Overview(t *testing.T) {`);
  assert.match(dt([go]).why, /TestD177Overview/);
  const sw = patchFile("desktop/native/Tests/AppTests/A.swift", `@@ -1 +0,0 @@\n-    func testD464OverviewShowsChart() {`);
  assert.match(dt([sw]).why, /D464/);
  const cmt = patchFile("cli/x_test.go", `@@ -1,2 +1,1 @@\n-// D12 keeps the readout\n-func TestReadout(t *testing.T) {\n+func TestReadout(t *testing.T) {`);
  assert.match(dt([cmt]).why, /D12/);
  const prose = patchFile("scripts/tests/a.test.mjs", `@@ -1 +1 @@\n-  // see D12 for context\n+  // see D13`);
  assert.notEqual(dt([prose]).state, R.FAILURE);
  const notTest = patchFile("src/app.mjs", `@@ -1 +0,0 @@\n-test("D12 x", () => {`);
  assert.notEqual(dt([notTest]).state, R.FAILURE);
  assert.equal(dt([file("scripts/tests/gone.test.mjs", { status: "removed", patch: `@@ -1 +0,0 @@\n-test("D9 gone", () => {` })]).state, R.FAILURE);
});

test("D493 rule 2: a claimed decision needs an added test whose title names it", () => {
  const added = patchFile("scripts/tests/a.test.mjs", `@@ -1 +1,2 @@\n ctx\n+test("D493 guard", () => {`);
  assert.notEqual(dt([added], "Decisions: D493").state, R.FAILURE);
  const none = dt([patchFile("src/app.mjs", "@@ -1 +1 @@\n+x")], "Decisions: D493, D12");
  assert.equal(none.state, R.FAILURE);
  assert.match(none.why, /D493/);
  assert.match(none.why, /D12/);
  assert.match(dt([added], "Decisions: D49").why, /D49/, "D49 is not D493");
  assert.notEqual(dt([patchFile("src/app.mjs", "@@ -1 +1 @@\n+x")], "Decisions: D12 (no-build), D13 (no-build)").state, R.FAILURE);
  assert.notEqual(dt([patchFile("src/app.mjs", "@@ -1 +1 @@\n+x")], "Intro\n**Decisions:** none").state, R.FAILURE);
  assert.notEqual(dt([patchFile("src/app.mjs", "@@ -1 +1 @@\n+x")], "no declaration").state, R.FAILURE);
  assert.equal(dt([patchFile("src/app.mjs", "@@ -1 +1 @@\n+// D12 mention only")], "Decisions: D12").state, R.FAILURE, "a mention is not a test");
  assert.equal(dt([file("scripts/tests/a.test.mjs")], "Decisions: D12").state, R.FAILURE, "no patch: not provable");
});

test("D493 review: identity is the title or name, not the whole physical line", () => {
  const edit = (a, b, f = "a.test.mjs") => patchFile(f, `@@ -1 +1 @@\n-${a}\n+${b}`);
  assert.notEqual(dt([edit(`test("D12 title", () => {`, `test("D12 title", async () => {`)]).state, R.FAILURE, "async callback");
  assert.notEqual(dt([edit(`test("D12 title", () => assert.equal(f(), 1));`, `test("D12 title", () => assert.equal(f(), 2));`)]).state, R.FAILURE, "inline assertion");
  assert.notEqual(dt([edit(`func TestD12Title(t *testing.T) { // a`, `func TestD12Title(t *testing.T) { // b`, "x_test.go")]).state, R.FAILURE, "Go name unchanged");
  assert.equal(dt([edit(`test("D12 title", () => {`, `test("D12 renamed", () => {`)]).state, R.FAILURE, "real retitle");
  assert.notEqual(dt([edit(`test("D12 title", () => {`, `test("D12 title", () => {`)], "x").state, R.FAILURE);
  assert.notEqual(dt([edit(`test("D12 title", () => {`, `test("D12 renamed", () => {`)], "Supersedes: D12 by D13").state, R.FAILURE, "control");
  const inline = patchFile("a.test.mjs", `@@ -1 +1 @@\n+test("other title", () => assert.match(x, /D12/));`);
  assert.equal(dt([inline], "Decisions: D12").state, R.FAILURE, "an ID only in an assertion is not a title");
});

test("D493 review: multi-ID Decisions lines", () => {
  const go = patchFile("cli/x_test.go", `@@ -1 +1 @@\n-func TestCLID123Example(t *testing.T) {\n+func TestCLIExample(t *testing.T) {`);
  assert.notEqual(dt([go]).state, R.FAILURE, "TestCLID123Example is not a decision test by the convention");
  const t1 = (id) => `+test("${id} guard", () => {`;
  const add = (...ids) => patchFile("a.test.mjs", `@@ -1 +1 @@\n${ids.map(t1).join("\n")}`);
  const body = "Decisions: D1 and D2";
  assert.equal(dt([add()], body).state, R.FAILURE);
  assert.equal(dt([add("D1")], body).state, R.FAILURE);
  assert.notEqual(dt([add("D1", "D2")], body).state, R.FAILURE);
  assert.equal(dt([add("D1")], "Decisions: D1, D2 and D3").state, R.FAILURE);
  assert.equal(dt([add()], "Decisions: D1 (no-build) and D2").state, R.FAILURE, "the neighbour stays required");
  assert.notEqual(dt([add("D2")], "Decisions: D1 (no-build) and D2").state, R.FAILURE);
});

test("D493 round 3: naming convention for IDs; Rule 2 credits only new titles", () => {
  const rm = (f, line) => patchFile(f, `@@ -1 +0,0 @@\n-${line}`);
  assert.notEqual(dt([rm("a.test.mjs", `test("build A-D12B label", () => {`)]).state, R.FAILURE, "build label");
  assert.notEqual(dt([rm("a.test.mjs", `test("ID12 thing", () => {`)]).state, R.FAILURE);
  assert.notEqual(dt([rm("x_test.go", "func TestCLID123Example(t *testing.T) {")]).state, R.FAILURE);
  assert.match(dt([rm("x_test.go", "func TestFoo_D493_Bar(t *testing.T) {")]).why, /D493/);
  assert.match(dt([rm("x_test.go", "func TestD493Foo(t *testing.T) {")]).why, /D493/);
  assert.match(dt([rm("A.swift", "    func testFoo_D77()")].map((f) => ({ ...f, filename: "Tests/A.swift" }))).why, /D77/);
  assert.notEqual(dt([rm("Tests/A.swift", "    func testCLID77()")]).state, R.FAILURE);
  assert.match(dt([rm("a.test.mjs", `test("title (D12)", () => {`)]).why, /D12/);
  const asyncEdit = patchFile("a.test.mjs", `@@ -1 +1 @@\n-test("D12 title", () => {\n+test("D12 title", async () => {`);
  assert.equal(dt([asyncEdit], "Decisions: D12").state, R.FAILURE, "an unchanged title is not an addition");
  assert.notEqual(dt([asyncEdit], "x").state, R.FAILURE, "nor a removal");
});

// ---- #3355: a decision recorded in an issue has no number; Supersedes names it #<issue> ----
const decidedIn = (n, repo = "modelplan/modelplan") => `https://github.com/${repo}/issues/${n}#issuecomment-8076682573`;
const removed337 = patchFile("scripts/tests/a.test.mjs", `@@ -1 +0,0 @@\n-test("D337 small card shows the readout", () => {`);

test("#3355 Supersedes by #<issue>: accepted for the issue the PR closes or is part of", () => {
  for (const own of ["Closes #3292", "Part of #3292, left: #3292", "Fixes: modelplan/modelplan#3292", "Closes https://github.com/modelplan/modelplan/issues/3292"])
    assert.notEqual(dt([removed337], `${own}\nSupersedes: D337 by #3292`).state, R.FAILURE, own);
});

test("#3388 Supersedes by #<issue>: accepted for each of several issues the PR closes or is part of", () => {
  const own = "Closes #12\nPart of #3292, left: #3400";
  assert.notEqual(dt([removed337], `${own}\nSupersedes: D337 by #3292`).state, R.FAILURE, "the second own issue");
  assert.notEqual(dt([removed337], `${own}\nSupersedes: D337 by #12`).state, R.FAILURE, "the first own issue");
  assert.equal(dt([removed337], `${own}\nSupersedes: D337 by #3400`).state, R.FAILURE, "an issue only mentioned holds nothing");
});

test("#3355 Supersedes by #<issue>: accepted for another issue named with the address of its deciding comment", () => {
  for (const body of [`Closes #12\nThe decision: ${decidedIn(3292)}\n**Supersedes:** D337 by #3292`, `Supersedes: D337 by #3292\n[decided here](${decidedIn(3292)}).`])
    assert.notEqual(dt([removed337], body).state, R.FAILURE, body);
});

test("#3355 Supersedes by #<issue>: a wrong issue fails", () => {
  for (const body of ["Closes #3355", "Closes #32920", "Refs #3292", "Closes #12, fixes nothing in #3292", `Closes #3355\n${decidedIn(3355)}`, `${decidedIn(32920)}`]) {
    const r = dt([removed337], `${body}\nSupersedes: D337 by #3292`);
    assert.equal(r.state, R.FAILURE, body);
    assert.match(r.why, /D337 test removed.*#3292 needs Closes\/Part of or comment address/, body);
  }
  assert.equal(dt([removed337], "Closes #3292\nSupersedes: D12 by #3292").state, R.FAILURE, "must name the same decision");
  assert.equal(dt([removed337], `Supersedes: D337 by #3292 ${decidedIn(3292)}`).state, R.FAILURE, "the line ends at the issue");
});

test("#3355 Supersedes by #<issue>: a missing comment address fails", () => {
  const address = decidedIn(3292);
  for (const named of ["See #3292.", "https://github.com/modelplan/modelplan/issues/3292", "https://github.com/modelplan/modelplan/pull/3292#issuecomment-1",
    decidedIn(3292, "other/repo"), `<!-- ${address} -->`, "```\n" + address + "\n```"]) {
    const r = dt([removed337], `Closes #12\n${named}\nSupersedes: D337 by #3292`);
    assert.equal(r.state, R.FAILURE, named);
    assert.match(r.why, /#3292 needs Closes\/Part of or comment address/, named);
  }
});

test("#3355 the old form is unchanged, and the message names every form", () => {
  assert.notEqual(dt([removed337], "Supersedes: D337 by D444").state, R.FAILURE, "no issue is asked for");
  assert.equal(dt([removed337], "Closes #3292\nSupersedes: D337 by D337").state, R.FAILURE);
  assert.match(dt([removed337], "Closes #3292").why, /; add Supersedes: D337 by D<m>\|#<issue>/);
});

test("#3355 the hint is whole within the 140 characters of a status, however long the test's words are", () => {
  const long = patchFile("desktop/tests/cockpit/browser/b6-overview-alert-cap.spec.mjs",
    "@@ -1,2 +0,0 @@\n" + ["first", "second"].map((n) => `-test("D536: the totals row and the chart baseline do not move, ${n}", () => {`).join("\n"));
  for (const [body, hint] of [["x", "add Supersedes: D536 by D<m>|#<issue>"], ["Supersedes: D536 by #3292", "#3292 needs Closes/Part of or comment address"]]) {
    const { why } = dt([long], body);
    assert.ok(why.includes(hint) && why.indexOf(hint) + hint.length <= 139, why);
    assert.match(why, /D536 test removed\/retitled: D536: .*… in b6-overview-alert-cap\.spec\.mjs \+1; /);
  }
});

// A pending Mac result from a slow evaluator must not overwrite a newer green result.
test("merge-group gate: overlapping evaluations of one group commit settle on the newest evidence (macrevb-1445-2)", async () => {
  const ok = { state: R.SUCCESS, why: "ok" };
  const steps = [{ pr: 1394, prResult: ok, mergeProof: { ok: true } }, { pr: 1414, prResult: ok, mergeProof: { ok: true } }];
  const world = { macDone: false };
  const read = () => {
    const mac = world.macDone ? ok : { state: R.PENDING, why: "waiting for native smoke" };
    return R.evaluateGroup({ steps, groupSha: SHA3, mac });
  };
  const tick = () => new Promise((r) => setImmediate(r));
  const replay = async (settled) => {
    world.macDone = false;
    const writes = [];
    let release; const slow = new Promise((r) => { release = r; });
    const write = (who) => async (r) => { writes.push([who, r.state]); };
    // Writer A: the head's own event. Its first read sees the Mac check pending, then its response is delayed.
    let first = true;
    const evalA = async () => { const r = read(); if (first) { first = false; await slow; } return r; };
    const once = async (ev, w) => { const r = await ev(); await w(r); };
    const a = settled ? R.postSettled(evalA, write("A")) : once(evalA, write("A"));
    await tick();
    // The Mac job finishes; its completion event (writer B) re-evaluates the head and posts first.
    world.macDone = true;
    const evalB = async () => read();
    await (settled ? R.postSettled(evalB, write("B")) : once(evalB, write("B")));
    release();
    await a;
    return writes;
  };
  const naive = await replay(false);
  assert.deepEqual(naive, [["B", R.SUCCESS], ["A", R.PENDING]], "without settling the stale pending lands last (the reviewer's replay)");
  const writes = await replay(true);
  assert.deepEqual(writes.at(-1), ["A", R.SUCCESS], "the stale writer re-reads after its own write and corrects it");
  assert.deepEqual(writes, [["B", R.SUCCESS], ["A", R.PENDING], ["A", R.SUCCESS]]);
  // A writer whose re-read agrees writes once; a skipped evaluation writes nothing; a flapping read is bounded.
  const log = [];
  assert.equal((await R.postSettled(async () => ok, async (r) => log.push(r.state))).state, R.SUCCESS); assert.deepEqual(log, [R.SUCCESS]);
  assert.equal(await R.postSettled(async () => null, async () => assert.fail("nothing to post")), null);
  let n = 0; const flaps = [];
  await R.postSettled(async () => ({ state: n++ % 2 ? R.SUCCESS : R.PENDING }), async (r) => flaps.push(r.state));
  assert.equal(flaps.length, 1 + R.SETTLE_ROUNDS);
  // The evaluator posts group statuses only through group-pass.mjs settleStack (the same contract for a stack of commits).
  const src = readFileSync(join(root, "scripts/merge-gates/evaluate.mjs"), "utf8");
  assert.match(src, /await settleStack\(shas, \(sha, reads\) => groupResult\(sha, reads\), async \(sha, r\) => \{ Object\.assign\(r, await post\(sha, r\)\)/);
  assert.doesNotMatch(src, /post\(groupSha, \{/, "no direct group write bypasses the re-read");
});


// ---- WP4 (D552): a native review from the modelplan-reviewer GitHub App counts as that lane's VERDICT ----
// Invariant: only the App's bot user (login, numeric id and type), with a counting state bound to the exact head and a body
// that names the same verdict, commit and a workflow lane, counts; everything else is ignored and the VERDICT comment path
// keeps working unchanged.
const APP_BOT = { login: "modelplan-reviewer[bot]", id: 364608488, type: "Bot" };
const appRv = (state, verdict, { sha = H, commit = sha, lane = "ghsol", user = APP_BOT, extra = "" } = {}) =>
  ({ user, state, commit_id: commit, body: `${extra}REVIEWER-APP: ${verdict} @ ${sha} (${lane})\n\nReview record: https://github.com/modelplan/modelplan/pull/7#issuecomment-1`, submitted_at: at() });
const IMPORTANT_T2 = [file("cli/internal/quota/kimi.go")];

test("WP4: an App APPROVED review at the head admits like a (ghsol) merge; CHANGES_REQUESTED blocks like a (ghsol) block", () => {
  assert.deepEqual(R.feed([], [appRv("APPROVED", "merge")]).map((x) => [x.kind, x.body, x.app]), [["review", `VERDICT: merge @ ${H} (ghsol)`, true]]);
  assert.equal(evalPr({ files: IMPORTANT_T2 }).state, R.PENDING, "no review: pending");
  assert.equal(evalPr({ files: IMPORTANT_T2, reviews: [appRv("APPROVED", "merge")] }).state, R.SUCCESS);
  assert.equal(evalPr({ files: IMPORTANT_T2, reviews: [appRv("CHANGES_REQUESTED", "block")] }).state, R.FAILURE);
  // Same lane, latest wins, across the comment and the native review.
  assert.equal(evalPr({ files: IMPORTANT_T2, comments: [comment(v("merge", H, "ghsol"))], reviews: [appRv("CHANGES_REQUESTED", "block")] }).state, R.FAILURE);
  assert.equal(evalPr({ files: IMPORTANT_T2, reviews: [appRv("CHANGES_REQUESTED", "block")], comments: [comment(v("merge", H, "ghsol"))] }).state, R.SUCCESS);
  // The comment path alone is unchanged.
  assert.equal(evalPr({ files: IMPORTANT_T2, comments: [comment(v("merge", H, "ghsol"))] }).state, R.SUCCESS);
  // (ghglm) through the App follows the same tier rules as a (ghglm) comment: never on an IMPORTANT PR.
  assert.equal(evalPr({ files: IMPORTANT_T2, reviews: [appRv("APPROVED", "merge", { lane: "ghglm" })] }).state, evalPr({ files: IMPORTANT_T2, comments: [comment(v("merge", H, "ghglm"))] }).state);
});

test("WP4: App reviews that are stale, mismatched, non-counting or from anyone else are ignored", () => {
  const ignored = [
    ["bound to another commit", appRv("APPROVED", "merge", { commit: OLD })],
    ["state and body disagree", appRv("APPROVED", "block")],
    ["block body, approved state", appRv("CHANGES_REQUESTED", "merge")],
    ["commented", appRv("COMMENTED", "merge")],
    ["dismissed", appRv("DISMISSED", "merge")],
    ["pending", { ...appRv("PENDING", "merge"), submitted_at: undefined }],
    ["shadow lane", appRv("APPROVED", "merge", { lane: "ghsolshadow" })],
    ["interactive lane", appRv("APPROVED", "merge", { lane: "macrev2" })],
    ["marker not on the first line", appRv("APPROVED", "merge", { extra: "note\n" })],
    ["other id", appRv("APPROVED", "merge", { user: { ...APP_BOT, id: 1 } })],
    ["user type", appRv("APPROVED", "merge", { user: { ...APP_BOT, type: "User" } })],
    ["login without [bot]", appRv("APPROVED", "merge", { user: { ...APP_BOT, login: "modelplan-reviewer" } })],
    ["another app", appRv("APPROVED", "merge", { user: { login: "other[bot]", id: 364608488, type: "Bot" } })],
  ];
  for (const [what, r] of ignored) {
    assert.equal(R.appReviewVerdict(r), null, what);
    assert.deepEqual(R.feed([], [r]), [], what);
    assert.equal(evalPr({ files: IMPORTANT_T2, reviews: [r] }).state, R.PENDING, what);
  }
  // A valid App approval of an older head (a push came after it) is that head's verdict only: the new head stays pending.
  const stale = appRv("APPROVED", "merge", { sha: OLD });
  assert.deepEqual(R.appReviewVerdict(stale), { verdict: "merge", sha: OLD, lane: "(ghsol)" });
  assert.equal(evalPr({ files: IMPORTANT_T2, reviews: [stale] }).state, R.PENDING, "stale head after a push");
  // An untrusted user's approval with a VERDICT line never counts either (unchanged).
  const stranger = { user: { login: "x", id: 5, type: "User" }, state: "APPROVED", commit_id: H, body: v("merge", H, "ghsol"), submitted_at: at() };
  assert.equal(evalPr({ files: IMPORTANT_T2, reviews: [stranger] }).state, R.PENDING);
  // A stale App approval does not hide a newer exact-head block, and a stale App block does not hide a newer merge.
  assert.equal(evalPr({ files: IMPORTANT_T2, reviews: [appRv("APPROVED", "merge", { sha: OLD })], comments: [comment(v("block", H, "ghsol"))] }).state, R.FAILURE);
});

test("WP4: the probe re-evaluates on the App's review; the probe itself stays logic-free", () => {
  const probe = readFileSync(join(root, ".github/workflows/merge-gates-probe.yml"), "utf8");
  assert.match(probe, /^permissions: \{\}$/m);
  assert.deepEqual(workflowProblems(probe, ".github/workflows/merge-gates-probe.yml"), []);
  assert.deepEqual(R.REVIEWER_APP, { login: "modelplan-reviewer[bot]", id: 364608488, type: "Bot", appId: 6050054 });
});


// macrevb-1478-2: the probe's condition, evaluated as GitHub would, signals every App review event (submit, an edit that removes
// the marker, a dismissal), and the evaluator then drops a withdrawn approval.
function probeIf(ctx) {
  const probe = readFileSync(join(root, ".github/workflows/merge-gates-probe.yml"), "utf8");
  let expr = /^ {4}if: >-\n((?: {6}.*\n)+)/m.exec(probe)[1].split("\n").map((l) => l.trim()).join(" ").trim();
  expr = expr.replace(/^\$\{\{/, "").replace(/\}\}$/, "").replace(/!=/g, "!==").replace(/([^!=])==(?!=)/g, "$1===").replace(/\b(github|vars)\./g, "ctx.$1.");
  const contains = (a, b) => Array.isArray(a) ? a.includes(b) : String(a ?? "").toLowerCase().includes(String(b).toLowerCase());
  return new Function("ctx", "contains", "fromJSON", `return (${expr});`)({ vars: {}, ...ctx }, contains, JSON.parse);
}
test("#2545: an event that starts no probe job cannot cancel the run that carries a landing wake", () => {
  const doc = parseWorkflowYaml(readFileSync(join(root, ".github/workflows/merge-gates-probe.yml"), "utf8")).doc;
  const labelled = (action, name) => ({ github: { event_name: "pull_request", event: { action, ...(name && { label: { name } }), pull_request: { number: 7 }, review: { user: {} } } } });
  // GitHub applies a workflow's concurrency to every run, and a job's only after its condition held.
  const survivors = (events) => {
    let live = [];
    for (const [i, ev] of events.entries()) {
      const starts = probeIf(ev);
      if (doc.concurrency || (starts && doc.jobs.probe.concurrency?.["cancel-in-progress"])) live = [];
      if (starts) live.push(i);
    }
    return live;
  };
  for (const release of [labelled("unlabeled", "hold"), labelled("unlabeled", "overlap"), labelled("ready_for_review")]) {
    assert.deepEqual(survivors([release, labelled("labeled", "priority:P0"), labelled("unlabeled", "priority:P1")]), [0]);
    // Even another started event cannot erase a lifecycle wake.
    assert.deepEqual(survivors([release, labelled("edited")]), [0, 1]);
  }
  assert.match(doc.jobs.probe.concurrency.group, /github\.run_id/);
  assert.equal(doc.jobs.probe.concurrency["cancel-in-progress"], false);
  assert.equal(doc.jobs.invalidate.concurrency, undefined);
});
const releasedBy = (...ids) => ({ nodes: ids.map((id) => ({ __typename: "UnlabeledEvent", id, label: { name: "hold" } })), pageInfo: { hasPreviousPage: false } });
test("#2545: an unchanged green is published again, once, when the PR was released after its evaluation", async () => {
  await gateReplay(async ({ replay, posts, statuses, intercept, setRefs, setReleases, headRun, first }) => {
    setRefs([]);
    intercept((path) => {
      if (path === `/commits/${first}/status`) return { statuses: statuses.has(first) ? [statuses.get(first)] : [] };
    });
    const evaluate = async () => {
      const result = await replay(headRun, "workflow_run", undefined, undefined, { GITHUB_RUN_ID: "99" });
      assert.equal(result.code, 0, result.out);
      return posts.get(first);
    };
    assert.equal(await evaluate(), R.SUCCESS);
    assert.match(statuses.get(first).target_url, /\/runs\/99$/);
    assert.equal(await evaluate(), undefined, "no release: the identical status is not written again");
    setReleases(() => releasedBy("UE_1"));
    assert.equal(await evaluate(), R.SUCCESS, "released after the status");
    assert.match(statuses.get(first).target_url, /\/runs\/99#release-UE_1$/);
    assert.equal(await evaluate(), undefined, "once per release");
  });
});
test("#2545: a release during a retried status read is evaluated again; the green from before it is never published", async () => {
  for (const [name, previous] of [["an unchanged green", true], ["a first green", false]]) {
    await gateReplay(async ({ replay, statuses, intercept, setRefs, setReleases, setFailOnce, headRun, first }) => {
      setRefs([]);
      const comments = [{ ...comment(v("merge", first)), created_at: "2026-11-04T00:00:00Z" }];
      const published = [];
      let reads = 0, released = false;
      setReleases(() => releasedBy(...(released ? ["UE_1", "UE_2"] : ["UE_1"])));
      intercept((path) => {
        if (path === "/issues/7/comments") return comments;
        if (path === `/commits/${first}/status`) return { statuses: statuses.has(first) ? [statuses.get(first)] : [] };
      });
      const evaluate = async () => {
        const result = await replay(headRun, "workflow_run", undefined, undefined, { GITHUB_RUN_ID: "99" });
        assert.equal(result.code, 0, result.out);
        return result.out;
      };
      if (previous) {
        await evaluate();
        assert.equal(statuses.get(first).state, R.SUCCESS);
      }
      const set = statuses.set.bind(statuses);
      statuses.set = (sha, status) => { if (sha === first) published.push(status); return set(sha, status); };
      // The second status read is the evaluator's last evidence read. It fails once; during the client's retry delay the PR
      // is held, loses what made it green and is released, so its metadata looks as before.
      setFailOnce((path) => {
        if (path !== `/commits/${first}/status` || ++reads !== 2) return false;
        released = true;
        comments.push({ ...comment(v("block", first, "macrevb")), created_at: "2026-11-05T00:00:00Z" });
        return true;
      });
      const out = await evaluate();
      assert.ok(released && reads > 2, `${name}: the retry happened`);
      assert.deepEqual(published.map((s) => s.state), [R.FAILURE], `${name}: ${out}`);
    });
  }
});
test("#2545: a PR released again during every evaluation, or with an unreadable history, is published as pending", async () => {
  await gateReplay(async ({ replay, posts, statuses, setRefs, setReleases, headRun, first }) => {
    setRefs([]);
    let n = 0;
    for (const [releases, why] of [[() => releasedBy(`UE_${++n}`), /released during the evaluation/], [() => null, /release history unreadable/]]) {
      setReleases(releases);
      const result = await replay(headRun);
      assert.equal(result.code, 0, result.out);
      assert.equal(posts.get(first), R.PENDING, result.out);
      assert.match(statuses.get(first).description, why);
    }
    assert.equal(n, 6, "three evaluations, two reads each");
  });
});
test("#2499: a native approval of the current head signals the lander; any other review by the same account does not", () => {
  const ev = (over = {}, action = "submitted", repo = "modelplan/modelplan") => ({ github: { event_name: "pull_request_review", repository: "modelplan/modelplan",
    event: { action, changes: { body: { from: null } }, pull_request: { head: { sha: H, repo: { full_name: repo } } },
      review: { user: { login: "someone", id: 4 }, state: "approved", commit_id: H, body: "", ...over } } } });
  assert.equal(probeIf(ev()), true);
  assert.equal(probeIf(ev({ commit_id: OLD })), false, "an approval of an older head");
  assert.equal(probeIf(ev({ state: "commented" })), false);
  assert.equal(probeIf(ev({ state: "changes_requested" })), false);
  assert.equal(probeIf(ev({}, "edited")), false);
  assert.equal(probeIf(ev({}, "submitted", "someone/modelplan")), false, "a fork's PR");
});
test("macrevb-1478-2: submit, marker-removal edit and dismissal of an App review each reach the evaluator; the withdrawn review stops counting", () => {
  const ev = (review, changes = {}) => ({ github: { event_name: "pull_request_review", event: { review, changes: { body: { from: null }, ...changes } } } });
  const body = `REVIEWER-APP: merge @ ${H} (ghsol)\n\nReview record: x`;
  const submitted = { user: APP_BOT, state: "APPROVED", commit_id: H, body, submitted_at: at() };
  const edited = { ...submitted, body: "withdrawn" };
  const dismissed = { ...submitted, state: "DISMISSED" };
  assert.equal(probeIf(ev(submitted)), true, "submit");
  assert.equal(probeIf(ev(edited, { body: { from: body } })), true, "edit removing the marker");
  assert.equal(probeIf(ev(dismissed)), true, "dismissal");
  assert.equal(probeIf(ev({ ...edited, user: { login: "someone", id: 4 } })), false, "a stranger's review starts no job");
  assert.equal(probeIf({ github: { event_name: "pull_request", event: {} } }), true);
  assert.equal(evalPr({ files: IMPORTANT_T2, reviews: [submitted] }).state, R.SUCCESS);
  assert.equal(evalPr({ files: IMPORTANT_T2, reviews: [edited] }).state, R.PENDING, "the edited review no longer contributes a verdict");
  assert.equal(evalPr({ files: IMPORTANT_T2, reviews: [dismissed] }).state, R.PENDING);
});

// ---- WP4b: the official Codex review decides routine heads ----
// Invariant: a routine head passes on Codex only when the official Codex app (login, id, type) completed a review of THIS
// head and no P0/P1 finding of it is open; anything older, unreadable or silent is pending, and D520 (IMPORTANT) heads still
// need Sol.
const CODEX = { login: "chatgpt-codex-connector[bot]", id: 199175422, type: "Bot" };
const cxState = (sha = H, { status = "completed", unresolved = false, user = CODEX } = {}) => ({ user, created_at: at(), updated_at: at(),
  body: `<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 {"code_review":{"commit_sha":${sha === null ? "null" : `"${sha}"`},"has_any_findings":${unresolved},"has_unresolved_findings":${typeof unresolved === "boolean" ? unresolved : `"${unresolved}"`},"status":${status === null ? "null" : `"${status}"`}},"security_review":{"commit_sha":null}} -->\n\nCodex Review Summary` });
let cxId = 100;
const cxFinding = (sev, { user = CODEX, commit = H } = {}) => ({ id: ++cxId, user, commit_id: commit, original_commit_id: commit, body: sev ? `**<sub><sub>![${sev} Badge](https://img.shields.io/badge/${sev}-orange?style=flat)</sub></sub>  Something is wrong**\n\nDetail.` : "Something might be wrong." });
const NORMAL_T1 = [file("cli/main.go")];

test("WP4b codexReview: completion at the exact head, by the real app, with no open P0/P1", () => {
  const review = (o) => C.codexReview({ head: H, threads: [], ...o });
  assert.deepEqual(review({ comments: [cxState()] }).state, "pass");
  // The #1479 comment, verbatim shape.
  const real = { user: CODEX, created_at: "2026-12-04T00:51:41Z", updated_at: "2026-12-04T00:52:38Z", body: `<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 {"code_review":{"commit_sha":"${H}","has_any_findings":false,"has_unresolved_findings":false,"status":"completed"},"security_review":{"commit_sha":null,"has_any_findings":null,"has_unresolved_findings":null,"status":null}} -->\n\n<details>` };
  assert.equal(review({ comments: [real] }).state, "pass");
  assert.equal(review({ comments: [] }).state, "pending", "silence never passes");
  assert.match(review({ comments: [cxState(OLD)] }).why, /reviewed bbbbbbbb, not the head/, "a review at an older head");
  assert.equal(review({ comments: [cxState(OLD)] }).state, "pending");
  assert.equal(review({ comments: [cxState(H, { status: "in_progress" })] }).state, "pending");
  assert.equal(review({ comments: [cxState(null)] }).state, "pending");
  assert.equal(review({ comments: [cxState(H, { unresolved: "maybe" })] }).state, "pending", "unreadable unresolved flag");
  assert.equal(review({ comments: [{ ...cxState(), body: "<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 {not json} -->" }] }).state, "pending", "unreadable body");
  assert.equal(review({ comments: [{ ...cxState(), body: "<!-- codex-pull-request-review-summary -->\nno state" }] }).state, "pending");
  for (const user of [{ ...CODEX, id: 1 }, { ...CODEX, type: "User" }, { login: "chatgpt-codex-connector", id: 199175422, type: "Bot" }, ME])
    assert.equal(review({ comments: [cxState(H, { user })] }).state, "pending", JSON.stringify(user));
  // The newest summary wins: a later review of an older head (after a force-push back) is not this head's.
  assert.equal(review({ comments: [cxState(H), cxState(OLD)] }).state, "pending");
});

test("V3-4 switch: the qualified-resolver rule is armed only with the review loop (CODEX_LOOP_MODE on); unarmed is the legacy rule", async () => {
  for (const [v, want] of [[undefined, "any"], ["", "any"], ["off", "any"], ["shadow", "any"], ["On ", "qualified"], ["on", "qualified"], ["onn", "any"]]) assert.equal(C.resolverRule(v), want, String(v));
  const p1 = cxFinding("P1"), author = { login: R.TRUSTED.login, databaseId: 1 };
  const review = (rule, threads, reviewComments = [p1]) => C.codexReview({ head: H, comments: [cxState(H)], reviewComments, threads, rule }).state;
  // Unarmed: exactly the rule before H1 (an author-resolved thread counts; unreadable threads are pending; an open P1 blocks).
  assert.equal(review("any", [{ resolved: true, resolvedBy: author, firstCommentId: p1.id }]), "pass");
  assert.equal(review("any", [{ resolved: true, firstCommentId: p1.id }]), "pass");
  assert.equal(review("any", null), "pending");
  assert.equal(review("any", []), "block");
  // Armed (and the default): H1.
  assert.equal(review("qualified", [{ resolved: true, resolvedBy: author, firstCommentId: p1.id }]), "block");
  assert.equal(review(undefined, [{ resolved: true, resolvedBy: author, firstCommentId: p1.id }]), "block", "the default is the armed rule");
  // The evaluator reads the switch, and merge-gates.yml passes it.
  const ev = readFileSync(new URL("../merge-gates/evaluate.mjs", import.meta.url), "utf8");
  assert.match(readFileSync(new URL("../merge-gates/codex.mjs", import.meta.url), "utf8"), /readCodexForLoop = .*rule: resolverRule\(loopMode\)/);
  assert.match(ev, /readCodexForLoop\(\{ gh, repo, number, comments, head, requireReadable, loopMode: env\.CODEX_LOOP_MODE, log \}\)/);
  assert.match(readFileSync(new URL("../../.github/workflows/merge-gates.yml", import.meta.url), "utf8"), /^ {10}CODEX_LOOP_MODE: \$\{\{ vars\.CODEX_LOOP_MODE \}\}$/m);
  const gh = { pages: async () => ({ items: [p1], complete: true }), graphql: async () => ({ repository: { pullRequest: { reviewThreads: { totalCount: 1, nodes: [{ isResolved: true, resolvedBy: author, comments: { nodes: [{ databaseId: p1.id }] } }] } } } }) };
  assert.equal((await C.readCodex({ gh, repo: "o/r", number: 7, comments: [cxState(H)], head: H, rule: "any" })).state, "pass");
  assert.equal((await C.readCodex({ gh, repo: "o/r", number: 7, comments: [cxState(H)], head: H, rule: "qualified" })).state, "block");
});

test("V3-4 clearing path: the reviewer App's CODEX-CLEARED reply in the finding's own thread clears a P0/P1, nothing that looks like it does", () => {
  const APP = { login: "modelplan-reviewer[bot]", id: 364608488, type: "Bot" };
  const p1 = cxFinding("P1"), other = cxFinding("P1"), noSev = cxFinding(null);
  const reply = (f, user, body = C.clearedBody(f.id, "slot 2 answer cleared it"), extra = {}) => ({ id: ++cxId, user, in_reply_to_id: f.id, body, ...extra });
  const review = (findings, replies, threads = findings.map((f) => ({ resolved: false, resolvedBy: null, firstCommentId: f.id }))) =>
    C.codexReview({ head: H, comments: [cxState(H)], reviewComments: [...findings, ...replies], threads }).state;
  assert.equal(C.clearedBody(42, "x").split("\n")[0], "CODEX-CLEARED: 42");
  for (const k of ["login", "id", "type"]) assert.equal(C.REVIEWER_APP_BOT[k], R.REVIEWER_APP[k], "one pinned App identity: " + k);
  assert.equal(review([p1], [reply(p1, APP)]), "pass", "open thread, null resolver: the App's reply clears it");
  assert.equal(review([p1], [reply(p1, APP)], null), "pass", "thread state unreadable: the REST-read App reply still clears it");
  assert.equal(review([noSev], [reply(noSev, APP)]), "pass", "unreadable severity too");
  assert.equal(review([p1], [reply(p1, APP)], [{ resolved: true, resolvedBy: null, firstCommentId: p1.id }]), "pass", "resolved by the App with a null resolvedBy");
  // Fail closed: the author's copy, look-alikes, the wrong id, the wrong thread, a body that only mentions it.
  for (const [why, r] of [
    ["author", reply(p1, { login: R.TRUSTED.login, id: R.TRUSTED?.id ?? 1, type: "User" })],
    ["look-alike id", reply(p1, { ...APP, id: 1 })],
    ["look-alike type", reply(p1, { ...APP, type: "User" })],
    ["look-alike login", reply(p1, { ...APP, login: "modelplan-reviewer-x[bot]" })],
    ["names another finding", reply(p1, APP, C.clearedBody(other.id, "x"))],
    ["in another thread", reply(other, APP, C.clearedBody(p1.id, "x"))],
    ["not the first line", reply(p1, APP, "note\n" + C.clearedBody(p1.id, "x"))],
    ["a top-level App comment", { id: ++cxId, user: APP, body: C.clearedBody(p1.id, "x") }],
  ]) assert.equal(review([p1, other], [r, reply(other, APP)]), "block", why);
  // Clearing one finding leaves the others; under the unarmed rule the reply changes nothing (the App resolves the thread too).
  assert.equal(review([p1, other], [reply(p1, APP)]), "block");
  assert.equal(C.codexReview({ head: H, comments: [cxState(H)], reviewComments: [p1, reply(p1, APP)], threads: [{ resolved: false, firstCommentId: p1.id }], rule: "any" }).state, "block");
});

test("WP4b codexReview: an open P0/P1 finding blocks; resolved or P2/P3 ones do not; unreadable findings are pending", async () => {
  const review = (o) => C.codexReview({ head: H, comments: [cxState(H, { unresolved: true })], threads: [], ...o });
  const p1 = cxFinding("P1");
  assert.equal(review({ reviewComments: [p1] }).state, "block");
  assert.equal(review({ reviewComments: [cxFinding("P0")] }).state, "block");
  assert.equal(C.codexReview({ head: H, comments: [cxState(H)], reviewComments: [{ ...cxFinding(null), body: "[P1] input X gives Y" }], threads: [] }).state, "block", "the AGENTS.md [P1] form");
  assert.equal(review({ reviewComments: [p1], threads: [{ resolved: true, resolvedBy: { login: "chatgpt-codex-connector", __typename: "Bot", databaseId: 199175422 }, firstCommentId: p1.id }] }).state, "pending", "resolved, but the summary still says unresolved and nothing open explains it");
  assert.equal(C.codexReview({ head: H, comments: [cxState(H)], reviewComments: [p1], threads: [{ resolved: true, resolvedBy: { login: "chatgpt-codex-connector", __typename: "Bot", databaseId: 199175422 }, firstCommentId: p1.id }] }).state, "pass");
  // H1 (WP4 canary 3): the author (or any other account) resolving a P0/P1 thread does not clear it.
  const byAuthor = (f, who) => ({ resolved: true, resolvedBy: who, firstCommentId: f.id });
  const bot = (login, databaseId, __typename) => ({ login, databaseId, ...(__typename ? { __typename } : {}) });
  for (const who of [{ login: R.TRUSTED.login, __typename: "User", databaseId: 1 }, { login: "someone-else" }, null, undefined, { login: "chatgpt-codex-connector-fake" },
    { login: "chatgpt-codex-connector" }, bot("chatgpt-codex-connector", 1), bot("modelplan-reviewer", 199175422),
    bot("modelplan-reviewer", undefined), bot("modelplan-reviewer[bot]", 1), { login: "modelplan-reviewer", databaseId: null }]) {
    assert.equal(C.codexReview({ head: H, comments: [cxState(H)], reviewComments: [p1], threads: [byAuthor(p1, who)] }).state, "block", "unqualified resolver: " + JSON.stringify(who));
  }
  assert.equal(C.codexReview({ head: H, comments: [cxState(H)], reviewComments: [p1], threads: [{ resolved: true, firstCommentId: p1.id }] }).state, "block", "resolver unknown fails closed");
  for (const who of [bot("chatgpt-codex-connector", 199175422), bot("chatgpt-codex-connector[bot]", 199175422), bot("modelplan-reviewer", 364608488), bot("modelplan-reviewer[bot]", 364608488)]) {
    assert.equal(C.codexReview({ head: H, comments: [cxState(H)], reviewComments: [p1], threads: [byAuthor(p1, who)] }).state, "pass", "qualified: " + who.login);
  }
  // Round 3: the production query is valid against live GitHub (resolvedBy is a User: no Bot fragment) and a thread-query error fails closed.
  {
    const src = readFileSync(new URL("../merge-gates/codex.mjs", import.meta.url), "utf8");
    assert.match(src, /resolvedBy\{login databaseId\}/);
    assert.doesNotMatch(src, /\.\.\. on Bot|__typename/);
    const gh = (graphql) => ({ pages: async () => ({ items: [p1], complete: true }), graphql });
    const read = (g) => C.readCodex({ gh: gh(g), repo: "o/r", number: 7, comments: [cxState(H)], head: H });
    assert.equal((await read(async () => { throw new Error("boom"); })).state, "block", "a thread-query error does not fall through to pending");
    const node = (resolvedBy) => async () => ({ repository: { pullRequest: { reviewThreads: { totalCount: 1, nodes: [{ isResolved: true, resolvedBy, comments: { nodes: [{ databaseId: p1.id }] } }] } } } });
    assert.equal((await read(node({ login: R.TRUSTED.login, databaseId: 1 }))).state, "block");
    assert.equal((await read(node(null))).state, "block", "null resolvedBy");
    assert.equal((await read(node({ login: "modelplan-reviewer" }))).state, "block", "missing databaseId");
    assert.equal((await read(node({ login: "modelplan-reviewer", databaseId: 364608488 }))).state, "pass");
  }
  // macrevb-1545-2: an unreadable-severity finding resolved by an unqualified account blocks like a readable P1; a qualified resolution clears it.
  const noSev = cxFinding(null);
  assert.equal(C.codexReview({ head: H, comments: [cxState(H)], reviewComments: [noSev], threads: [byAuthor(noSev, { login: R.TRUSTED.login, __typename: "User", databaseId: 1 })] }).state, "block");
  assert.equal(C.codexReview({ head: H, comments: [cxState(H)], reviewComments: [noSev], threads: [byAuthor(noSev, bot("modelplan-reviewer", 364608488))] }).state, "pass");
  {
    const ev = (finding, who) => { const cr = C.codexReview({ head: H, comments: [cxState(H)], reviewComments: [finding], threads: [byAuthor(finding, who)] });
      return R.evaluatePr({ pr: pr(), items: R.feed([comment(v("merge", H, "ghglm"))]), files: NORMAL_T1, runs: greenCi, statuses: [compileOk], verifiedEdge: () => false, conf, codex: cr }).state; };
    const author = { login: R.TRUSTED.login, __typename: "User", databaseId: 1 };
    assert.equal(ev(cxFinding("P1"), author), R.FAILURE);
    assert.equal(ev(cxFinding(null), author), R.FAILURE, "unreadable severity, author-resolved, fallback GLM merge: still blocked");
    assert.equal(ev(cxFinding(null), bot("modelplan-reviewer", 364608488)), R.SUCCESS);
    assert.equal(ev(cxFinding("P1"), bot("modelplan-reviewer", 364608488)), R.SUCCESS);
    assert.equal(ev(cxFinding("P2"), author), R.SUCCESS);
  }
  // macrevb-1545-2 (round 4): a successful thread read where the unreadable-severity finding's thread is still OPEN with no resolver blocks too.
  {
    const open = (f) => ({ resolved: false, resolvedBy: null, firstCommentId: f.id });
    assert.equal(C.codexReview({ head: H, comments: [cxState(H)], reviewComments: [noSev], threads: [open(noSev)] }).state, "block", "open thread, null resolver, unreadable severity");
    const ev2 = R.evaluatePr({ pr: pr(), items: R.feed([comment(v("merge", H, "ghglm"))]), files: NORMAL_T1, runs: greenCi, statuses: [compileOk], verifiedEdge: () => false, conf,
      codex: C.codexReview({ head: H, comments: [cxState(H)], reviewComments: [noSev], threads: [open(noSev)] }) });
    assert.equal(ev2.state, R.FAILURE, "through the gate with a counting GLM merge");
    const gh = { pages: async () => ({ items: [noSev], complete: true }), graphql: async () => ({ repository: { pullRequest: { reviewThreads: { totalCount: 1, nodes: [{ isResolved: false, resolvedBy: null, comments: { nodes: [{ databaseId: noSev.id }] } }] } } } }) };
    assert.equal((await C.readCodex({ gh, repo: "o/r", number: 7, comments: [cxState(H)], head: H })).state, "block", "readCodex end to end");
    const p2 = cxFinding("P2");
    assert.equal(C.codexReview({ head: H, comments: [cxState(H)], reviewComments: [p2], threads: [open(p2)] }).state, "pass", "an open P2 still never blocks");
  }
  assert.equal(C.codexReview({ head: H, comments: [cxState(H)], reviewComments: [cxFinding("P2")], threads: [byAuthor({ id: cxId }, { login: R.TRUSTED.login })] }).state, "pass", "P2 may be resolved by anyone");
  const advisoryReview = (findings) => review({
    reviewComments: findings, threads: findings.map((c) => ({ resolved: false, firstCommentId: c.id })),
  });
  assert.equal(advisoryReview([cxFinding("P2")]).state, "pass", "a verified open P2 never blocks");
  assert.equal(advisoryReview([cxFinding("P3"), cxFinding("P2")]).state, "pass");
  assert.equal(review({ reviewComments: [cxFinding(null)] }).state, "pending", "a finding without a readable severity");
  assert.equal(review({ reviewComments: [] }).state, "pending", "unresolved findings reported but none readable");
  assert.equal(review({ reviewComments: [p1], threads: null }).state, "block", "thread state unreadable: a P1 stays open");
  assert.equal(review({ reviewComments: [cxFinding(null)], threads: null }).state, "block", "thread state unreadable: unreadable severity blocks too");
  // An old head's open P1 stays a blocker (known blockers are preserved until resolved).
  assert.equal(C.codexReview({ head: H, comments: [cxState(H)], reviewComments: [cxFinding("P1", { commit: OLD })], threads: [] }).state, "block");
  // Replies and other authors' comments are not findings.
  assert.equal(C.codexReview({ head: H, comments: [cxState(H)], reviewComments: [{ ...cxFinding("P1"), in_reply_to_id: 5 }, cxFinding("P1", { user: ME })], threads: [] }).state, "pass");
});

test("macrevb-1903-2: readCodex requires a verified advisory to explain an unresolved summary", async () => {
  const p2 = cxFinding("P2"), p1 = cxFinding("P1");
  const node = (f, isResolved) => ({ isResolved, comments: { nodes: [{ databaseId: f.id }] } });
  const read = (nodes, findings = [p2], rule = "qualified") => C.readCodex({
    gh: {
      pages: async () => ({ items: findings, complete: true }),
      graphql: async () => {
        if (nodes === null) throw new Error("thread read failed");
        return { repository: { pullRequest: { reviewThreads: { totalCount: nodes.length, nodes } } } };
      },
    },
    repo: "o/r", number: 7, head: H, comments: [cxState(H, { unresolved: true })], rule, strictSummary: true,
  });
  for (const rule of ["qualified", "any"]) {
    assert.equal((await read([node(p2, true)], [p2], rule)).state, "pass", `${rule}: #2575, a verified resolved advisory at the head`);
    assert.equal((await read(null, [p2], rule)).state, "pending", rule);
    assert.equal((await read([], [p2], rule)).state, "pending", rule);
    assert.equal((await read([node(p2, undefined)], [p2], rule)).state, "pending", rule);
    assert.equal((await read([node(p2, false)], [p2], rule)).state, "pass", rule);
    assert.equal((await read([node(p2, false), node(p1, false)], [p2, p1], rule)).state, "block", rule);
  }
});

// #2575: Codex keeps its summary flag set after someone else resolves a finding's thread.
const resolvedBy = (f, login = R.TRUSTED.login, databaseId = 1) => ({ resolved: true, resolvedBy: { login, databaseId }, firstCommentId: f.id });
const openThreadOf = (f) => ({ resolved: false, resolvedBy: null, firstCommentId: f.id });
const flagged = (reviewComments, threads, rule) => C.codexReview({ head: H, comments: [cxState(H, { unresolved: true })], reviewComments, threads, rule, strictSummary: true });

test("#2575 an author-resolved P2/P3 thread at the reviewed head does not leave the gate pending", async () => {
  for (const sev of ["P2", "P3"]) {
    const f = cxFinding(sev);
    for (const loopMode of ["off", "on"]) {
      const gh = { pages: async () => ({ items: [f], complete: true }), graphql: async () => ({ repository: { pullRequest: { reviewThreads: {
        totalCount: 1, nodes: [{ isResolved: true, resolvedBy: resolvedBy(f).resolvedBy, comments: { nodes: [{ databaseId: f.id }] } }] } } } }) };
      const codex = await C.readCodexForLoop({ gh, repo: "o/r", number: 7, comments: [cxState(H, { unresolved: true })], head: H, loopMode });
      assert.equal(codex.state, "pass", `${sev}, loop ${loopMode}: ${codex.why}`);
      assert.equal(R.evaluatePr({ pr: pr(), items: R.feed([]), files: NORMAL_T1, runs: greenCi, statuses: [compileOk], verifiedEdge: () => false, conf, codex }).state, R.SUCCESS);
    }
  }
  // The stuck shape (#2547, loop unarmed): P1 threads already count as resolved there, beside a resolved P2.
  const p1 = cxFinding("P1", { commit: OLD }), p2 = cxFinding("P2");
  assert.equal(flagged([p1, p2], [resolvedBy(p1), resolvedBy(p2)], "any").state, "pass");
});

test("#2575 a resolved P0 or P1 is judged as before, with a resolved P2 beside it", () => {
  const p2 = cxFinding("P2");
  for (const sev of ["P0", "P1", null]) {
    const hard = cxFinding(sev);
    // Armed: an author's resolution clears nothing, so it blocks.
    assert.equal(flagged([hard, p2], [resolvedBy(hard), resolvedBy(p2)], "qualified").state, "block", `${sev}`);
    // Unarmed: a resolved blocker never accounts for the summary flag on its own.
    assert.equal(flagged([hard], [resolvedBy(hard)], "any").state, "pending", `${sev}`);
  }
});

test("#2575 round 1: a blocker of the head without qualified clearance keeps a resolved P2/P3 from explaining the flag", async () => {
  for (const sev of ["P0", "P1", null]) for (const advisory of ["P2", "P3"]) {
    const hard = cxFinding(sev), soft = cxFinding(advisory);
    for (const loopMode of ["off", "on"]) {
      const node = (f) => ({ isResolved: true, resolvedBy: resolvedBy(f).resolvedBy, comments: { nodes: [{ databaseId: f.id }] } });
      const gh = { pages: async () => ({ items: [hard, soft], complete: true }),
        graphql: async () => ({ repository: { pullRequest: { reviewThreads: { totalCount: 2, nodes: [node(hard), node(soft)] } } } }) };
      const codex = await C.readCodexForLoop({ gh, repo: "o/r", number: 7, comments: [cxState(H, { unresolved: true })], head: H, loopMode });
      assert.equal(codex.state, loopMode === "off" ? "pending" : "block", `${sev}+${advisory}, loop ${loopMode}: ${codex.why}`);
      assert.notEqual(R.evaluatePr({ pr: pr(), items: R.feed([]), files: NORMAL_T1, runs: greenCi, statuses: [compileOk], verifiedEdge: () => false, conf, codex }).state, R.SUCCESS);
    }
  }
});

test("#2575 round 1: a qualified clearance, or a blocker of an older head, leaves the resolved P2 explaining the flag", () => {
  const APP = { login: "modelplan-reviewer[bot]", id: 364608488, type: "Bot" };
  const p2 = cxFinding("P2"), p1 = cxFinding("P1"), old = cxFinding("P1", { commit: OLD });
  const reply = { id: ++cxId, user: APP, in_reply_to_id: p1.id, body: C.clearedBody(p1.id, "cleared") };
  for (const rule of ["qualified", "any"]) {
    for (const [login, id] of [["chatgpt-codex-connector", 199175422], ["modelplan-reviewer", 364608488]]) {
      assert.equal(flagged([p1, p2], [resolvedBy(p1, login, id), resolvedBy(p2)], rule).state, "pass", `${rule}: resolved by ${login}`);
    }
    assert.equal(flagged([p1, p2, reply], [resolvedBy(p1), resolvedBy(p2)], rule).state, "pass", `${rule}: the reviewer App's clearance reply`);
  }
  assert.equal(flagged([old, p2], [resolvedBy(old), resolvedBy(p2)], "any").state, "pass");
});

test("#2575 only a resolved advisory the gate can read at the reviewed head accounts for the summary flag", () => {
  const old = cxFinding("P2", { commit: OLD }), p2 = cxFinding("P2"), noSev = cxFinding(null);
  for (const rule of ["qualified", "any"]) {
    assert.equal(flagged([old], [resolvedBy(old)], rule).state, "pending", `${rule}: an older head's finding cannot explain this review's flag`);
    assert.equal(flagged([], [resolvedBy(p2)], rule).state, "pending", `${rule}: the finding is not readable`);
    assert.equal(flagged([p2], null, rule).state, "pending", `${rule}: thread state unreadable`);
    assert.notEqual(flagged([noSev, p2], [openThreadOf(noSev), resolvedBy(p2)], rule).state, "pass", `${rule}: an open finding without severity`);
  }
});

test("WP4b gate: a Codex pass admits a NORMAL tier-1/2 head; a block blocks; IMPORTANT heads still need Sol", () => {
  const ev = (codex, files = NORMAL_T1, comments = []) => R.evaluatePr({ pr: pr(), items: R.feed(comments), files, runs: greenCi, statuses: [compileOk], verifiedEdge: () => false, conf, codex });
  const pass = { state: "pass", why: "x" }, block = { state: "block", why: "Codex P1 finding open (1)" }, wait = { state: "pending", why: "no Codex review" };
  assert.equal(ev(null).state, R.PENDING, "mode off: no verdict, no pass");
  assert.equal(ev(pass).state, R.SUCCESS);
  assert.equal(ev(block).state, R.FAILURE);
  assert.match(ev(block).why, /VERDICT block \(codex\)/);
  assert.equal(ev(wait).state, R.PENDING);
  assert.match(ev(wait).why, /codex: no Codex review/);
  assert.equal(ev(wait, NORMAL_T1, [comment(v("merge", H, "ghglm"))]).state, R.SUCCESS, "the GLM fallback verdict still lands a routine head");
  assert.equal(ev(pass, NORMAL_T1, [comment(v("block", H, "ghglm"))]).state, R.FAILURE, "any counting block still blocks");
  assert.equal(ev(block, NORMAL_T1, [comment(v("merge", H, "ghglm"))]).state, R.FAILURE, "an open Codex P1 blocks over a GLM merge");
  // D520 risk path (IMPORTANT): Codex alone never admits; its pass is advice, a Sol verdict decides.
  const risky = [file("cli/internal/setup/oauth_flow.go")];
  assert.equal(ev(pass, risky).state, R.PENDING);
  assert.match(ev(pass, risky).why, /codex pass \(advice\)/);
  assert.equal(ev(pass, risky, [comment(v("merge", H, "macrevb"))]).state, R.SUCCESS);
  assert.equal(ev(block, risky, [comment(v("merge", H, "macrevb"))]).state, R.SUCCESS, "on a risk path Codex is advice");
  // A comment line naming (codex) is never the Codex verdict.
  assert.equal(ev(null, NORMAL_T1, [comment(v("merge", H, "codex"))]).state, R.PENDING);
  assert.equal(ev(wait, NORMAL_T1, [comment(v("merge", H, "codex"))]).state, R.PENDING);
  // Tier 0 needs no verdict either way.
  assert.equal(ev(wait, [file("docs/a.md")]).state, R.SUCCESS);
});

test("D566 gate: Codex decides a non-sensitive IMPORTANT head; credentials, privacy/consent and CI-trust heads keep Sol", () => {
  const ev = (codex, files, comments = [], p = pr(), localScope = null) => R.evaluatePr({ pr: p, items: R.feed(comments), files, runs: greenCi, statuses: [compileOk], verifiedEdge: () => false, conf, codex, localScope, portRefs: PORTED_REFS });
  const pass = { state: "pass", why: "x" }, block = { state: "block", why: "Codex P1 finding open (1)" };
  const wf = (filename, patch) => file(filename, { status: "modified", changes: 2, patch });
  // IMPORTANT but not sensitive: a gate rule change and an ordinary workflow edit.
  const gateRule = [file(".github/workflows/macos-distribution.yml", { status: "modified", changes: 2, patch: "@@ -1 +1 @@\n-const a = 1;\n+const a = 2;" })];
  assert.equal(R.prReview({ paths: [".github/workflows/macos-distribution.yml"], files: gateRule }).cls, R.IMPORTANT, "codex off: unchanged");
  assert.equal(R.prReview({ paths: [".github/workflows/macos-distribution.yml"], files: gateRule, codexDecides: true }).codexDecided, true);
  assert.equal(R.prReview({ paths: [".github/workflows/macos-distribution.yml"], files: gateRule, codexDecides: true }).cls, R.IMPORTANT, "lanes stay Sol-only until the Codex fallback");
  assert.equal(R.prReview({ paths: [".github/workflows/macos-distribution.yml"], files: gateRule, codexDecides: true, fallback: true }).cls, R.NORMAL);
  assert.equal(R.prReview({ paths: [".github/workflows/macos-distribution.yml"], files: gateRule, codexDecides: true }).tier, R.prReview({ paths: [".github/workflows/macos-distribution.yml"], files: gateRule }).tier, "the tier is unchanged");
  assert.equal(ev(null, gateRule).state, R.PENDING, "mode off: still Sol only");
  assert.equal(ev(pass, gateRule).state, R.SUCCESS, "Codex pass admits a non-sensitive IMPORTANT head");
  assert.equal(ev(block, gateRule).state, R.FAILURE);
  // macrevb-1508-3: an advisory GLM verdict from before D566 is not promoted; only an actual Codex fallback makes GLM count.
  const wait = { state: "pending", why: "no Codex review" };
  assert.equal(ev(wait, gateRule, [comment(v("merge", H, "ghglm"))]).state, R.PENDING, "an old advisory GLM merge stays advisory until the fallback");
  assert.equal(ev(wait, gateRule, [comment(C.fallbackBody("timeout", H)), comment(v("merge", H, "ghglm"))]).state, R.SUCCESS, "after the CODEX-FALLBACK the GLM verdict lands it");
  assert.equal(ev(wait, gateRule, [comment(C.fallbackBody("quota", H)), comment(v("merge", H, "ghglm"))]).state, R.SUCCESS);
  // D567 (macrevb-1508-3): an advisory GLM verdict posted BEFORE the fallback never becomes binding; the fallback review is fresh.
  assert.equal(ev(wait, gateRule, [comment(v("merge", H, "ghglm")), comment(C.fallbackBody("timeout", H))]).state, R.PENDING, "stale advisory GLM merge at the fallback");
  assert.equal(ev(wait, gateRule, [comment(v("merge", H, "ghglm")), comment(C.fallbackBody("quota", H)), comment(v("merge", H, "ghglm"))]).state, R.SUCCESS, "the fresh fallback verdict counts");
  assert.equal(ev(wait, gateRule, [comment(v("merge", H, "ghsol")), comment(C.fallbackBody("timeout", H))]).state, R.SUCCESS, "a Sol verdict stays binding");
  assert.deepEqual([...R.withoutStaleGlm(R.feed([comment(v("block", H, "ghglm")), comment(C.fallbackBody("timeout", H))]), H)].length, 1);
  assert.equal(ev(wait, gateRule, [comment(C.fallbackBody("timeout", OLD)), comment(v("merge", H, "ghglm"))]).state, R.PENDING, "a fallback of another head does not count");
  assert.equal(ev(pass, gateRule, [comment(v("block", H, "ghsol"))]).state, R.FAILURE, "a Sol block still blocks");
  const harmlessWorkflow = [wf(".github/workflows/ci.yml", "@@ -1 +1 @@\n-      - run: npm test\n+      - run: npm run test")];
  assert.equal(ev(pass, harmlessWorkflow).state, R.SUCCESS);
  // Sensitive categories (each fails before D566 only in the sense that they must stay Sol-only now).
  const sensitive = {
    credentials: [file("cli/internal/setup/oauth_flow.go")],
    "credential helper pin": [file("desktop/native/credential-agent-artifact-pin.json")],
    "keychain code": [file("desktop/native/Sources/Keychain/KeychainStore.swift")],
    "token code": [file("server/refresh-token.ts")],
    privacy: [file("cli/internal/diagnostics/bundle.go")],
    consent: [file("cli/cmd/modelplan/consent_scopes.go")],
    "reader allow-list": [file("cli/internal/readers/allowlist.go")],
    "reader privacy doc": [file("docs/readers/privacy.md")],
    "trusted-mac pins": [wf(".github/workflows/trusted-mac.yml", "@@ -1 +1 @@\n-a\n+b")],
    "runner groups": [file("scripts/mac-ci/runner-groups.json")],
    "workflow permissions": [wf(".github/workflows/ci.yml", "@@ -1 +1,2 @@\n name: ci\n+permissions: write-all")],
    "workflow permissions removed": [wf(".github/workflows/ci.yml", "@@ -1,2 +1 @@\n name: ci\n-permissions:")],
    "workflow environment": [wf(".github/workflows/x.yml", "@@ -1 +1,2 @@\n a\n+    environment: pr-review")],
    "workflow secrets": [wf(".github/workflows/x.yml", "@@ -1 +1,2 @@\n a\n+        GH_TOKEN: ${{ secrets.T }}")],
    "runner group": [wf(".github/workflows/x.yml", "@@ -1 +1,2 @@\n a\n+    runs-on: { group: modelplan-mac }")],
    "self-hosted runner": [wf(".github/workflows/x.yml", "@@ -1 +1,2 @@\n a\n+    runs-on: [self-hosted, mac]")],
    "merge gate script": [file("scripts/merge-gates/rules.mjs", { status: "modified", changes: 2, patch: "@@ -1 +1 @@\n-const a = 1;\n+const a = 2;" })],
    "reviewer script": [file("scripts/pr-review/codex-request.mjs", { status: "modified", changes: 2, patch: "@@ -1 +1 @@\n-a\n+b" })],
    "gate workflow": [file(".github/workflows/merge-gates-probe.yml", { status: "modified", changes: 2, patch: "@@ -1 +1 @@\n-a\n+b" })],
    "codex review workflow": [file(".github/workflows/codex-review.yml", { status: "modified", changes: 2, patch: "@@ -1 +1 @@\n-a\n+b" })],
    "gate recovery helper": [file("scripts/merge-gates-wake.mjs", { status: "modified", changes: 2, patch: "@@ -1 +1 @@\n-a\n+b" })],
    "rerun helper": [file("scripts/rerun-once.mjs", { status: "modified", changes: 2, patch: "@@ -1 +1 @@\n-a\n+b" })],
    "auto-merge decision": [file("scripts/auto-merge/decide.mjs", { status: "modified", changes: 2, patch: "@@ -1 +1 @@\n-a\n+b" })],
    "required-check judge": [file("scripts/ci-ok/final.mjs", { status: "modified", changes: 2, patch: "@@ -1 +1 @@\n-a\n+b" })],
    "gate wake workflow": [file(".github/workflows/merge-gates-wake.yml", { status: "modified", changes: 2, patch: "@@ -1 +1 @@\n-a\n+b" })],
    "review loop workflow": [file(".github/workflows/codex-loop.yml", { status: "modified", changes: 2, patch: "@@ -1 +1 @@\n-a\n+b" })],
    "unread records under the consent stamp": [file("cli/internal/appserver/unread.go")],
    "unread wire records": [file("cli/internal/appserver/wire/unread.go")],
    "gate script secrets": [wf("scripts/pr-review/post.mjs", "@@ -1 +1,2 @@\n a\n+const t = process.env.GH_TOKEN;")],
    "workflow diff missing": [file(".github/workflows/ci.yml", { status: "modified", changes: 900 })],
    "renamed workflow": [file(".github/workflows/new.yml", { status: "renamed", previous_filename: ".github/workflows/old.yml", changes: 0 })],
  };
  for (const [name, files] of Object.entries(sensitive)) {
    assert.equal(R.sensitiveReview({ files }).sensitive, true, `${name}: sensitive`);
    // A path the D482 areas already treat as NORMAL (a reader allow-list, a docs file) was never Sol-only; the rest stays IMPORTANT.
    if (R.prReview({ paths: R.prPaths(files), files }).cls !== R.IMPORTANT) continue;
    assert.equal(R.prReview({ paths: R.prPaths(files), files, codexDecides: true }).cls, R.IMPORTANT, `${name}: stays IMPORTANT`);
    assert.equal(ev(pass, files).state, R.PENDING, `${name}: a Codex pass is advice`);
    assert.equal(ev(pass, files, [comment(v("merge", H, "macrevb"))]).state, R.SUCCESS, `${name}: Sol decides`);
    // D870: with the local scope on a sensitive head, hosted Sol never counts and the connector is also needed.
    if (!/\.md$/.test(files[0].filename)) for (const scope of ["sensitive", "product"]) {   // docs need no local review
      assert.equal(ev(pass, files, [comment(v("merge", H, "ghsol"))], pr(), scope).state, R.PENDING, `${name}: ${scope}: hosted Sol alone`);
      assert.equal(ev(pass, files, [], pr(), scope).state, R.PENDING, `${name}: ${scope}: connector alone`);
      assert.equal(ev(pass, files, [comment(v("merge", H, "macrevb"))], pr(), scope).state, R.SUCCESS, `${name}: ${scope}: both`);
    }
  }
  // macrevb-1508-1: a child of an existing permissions mapping (the header is context) at workflow and job level.
  const perm = (hunk) => [wf(".github/workflows/repo-checks.yml", hunk)];
  for (const hunk of [
    "@@ -3,4 +3,4 @@\n permissions:\n-  contents: read\n+  contents: none\n jobs:",
    "@@ -3,3 +3,4 @@\n permissions:\n   contents: read\n+  actions: write\n jobs:",
    "@@ -3,4 +3,3 @@\n permissions:\n   contents: read\n-  actions: read\n jobs:",
    "@@ -9,4 +9,4 @@\n     permissions:\n-      contents: read\n+      contents: write\n     steps:",
    "@@ -9,3 +9,4 @@\n     permissions:\n       contents: read\n+      pull-requests: write\n     steps:",
    // D567 (macrevb-1508-1): trailing YAML comments and quoted values
    "@@ -3,4 +3,4 @@\n permissions:\n-  contents: read # least privilege\n+  contents: write # needed for release\n jobs:",
    "@@ -3,3 +3,4 @@\n permissions:\n   contents: read\n+  actions: write   #x\n jobs:",
    "@@ -3,3 +3,4 @@\n permissions:\n   contents: read\n+  actions: 'write' # x\n jobs:",
    "@@ -3,3 +3,3 @@\n jobs:\n-  permissions: {} # none\n+  steps: []",
  ]) {
    assert.equal(R.sensitiveReview({ files: perm(hunk) }).sensitive, true, hunk);
    assert.equal(ev(pass, perm(hunk)).state, R.PENDING, "a Codex pass is advice on a permissions edit");
  }
  assert.equal(R.sensitiveReview({ files: perm("@@ -9,3 +9,3 @@\n     steps:\n-      - run: npm test\n+      - run: npm run test") }).sensitive, false, "test-command control");
  // macrevb-1508-2: a workflow D482 calls NORMAL (desktop.yml) with a recognised CI-trust edit becomes IMPORTANT with the Sol floor.
  const desk = (patch) => [wf(".github/workflows/desktop.yml", patch)];
  const deskPerm = desk("@@ -3,3 +3,3 @@\n permissions:\n-  contents: read\n+  contents: write");
  assert.equal(R.prReview({ paths: R.prPaths(deskPerm), files: deskPerm }).cls, R.NORMAL, "mode off: routed as before");
  const dr = R.prReview({ paths: R.prPaths(deskPerm), files: deskPerm, codexDecides: true });
  assert.equal(dr.cls, R.IMPORTANT);
  assert.ok(dr.tier >= 1);
  assert.equal(ev(pass, deskPerm).state, R.PENDING, "Codex alone never admits it");
  assert.equal(ev(pass, deskPerm, [comment(v("merge", H, "macrevb"))]).state, R.SUCCESS);
  const deskBenign = desk("@@ -9,3 +9,3 @@\n     steps:\n-      - run: npm test\n+      - run: npm run test");
  assert.equal(R.prReview({ paths: R.prPaths(deskBenign), files: deskBenign, codexDecides: true }).cls, R.NORMAL, "a benign desktop edit keeps its routing");
  // macrevb-1508-5: records without a diff fail closed, by either path of a rename.
  for (const rec of [
    file("docs/moved.yml", { status: "renamed", previous_filename: ".github/workflows/ci.yml", changes: 0 }),
    file(".github/workflows/ci.yml", { status: "modified", changes: 0 }),
    file(".github/workflows/ci.yml", { status: "renamed", previous_filename: ".github/workflows/old.yml", changes: 0 }),
  ]) {
    assert.equal(R.sensitiveReview({ files: [rec] }).sensitive, true, JSON.stringify(rec));
    assert.equal(R.prReview({ paths: R.prPaths([rec]), files: [rec], codexDecides: true, renamed: R.hasRename([rec]) }).cls, R.IMPORTANT, JSON.stringify(rec));
    assert.equal(ev(pass, [rec]).state, R.PENDING, JSON.stringify(rec));
  }
  // D663: at the Codex fallback GLM counts on EVERY IMPORTANT head; Sol still counts; without the marker nothing changes.
  const fbOf = (sha = H) => comment(C.fallbackBody("quota", sha));
  const glmMerge = () => comment(v("merge", H, "ghglm")), solMerge = () => comment(v("merge", H, "macrevb"));
  const gptPr = pr({ labels: [{ name: "review:gpt" }] }), codexPr = pr({ labels: [{ name: "review:codex" }] });
  const cases = [["sensitive credentials", pr(), [file("cli/internal/setup/oauth_flow.go")]], ["sensitive CI trust", pr(), perm("@@ -3,4 +3,4 @@\n permissions:\n-  contents: read\n+  contents: write\n jobs:")], ["review:gpt label", gptPr, gateRule], ["review:codex label", codexPr, gateRule], ["no file list", pr(), []]];
  for (const [name, p, files] of cases) {
    assert.equal(ev(wait, files, [glmMerge()], p).state, R.PENDING, `${name}: no fallback, GLM is advice`);
    assert.equal(ev(wait, files, [solMerge()], p).state, R.SUCCESS, `${name}: Sol counts`);
    if (!files.length) continue;
    assert.equal(ev(wait, files, [fbOf(), glmMerge()], p).state, R.SUCCESS, `${name}: fallback, GLM counts`);
    assert.equal(ev(wait, files, [fbOf(), solMerge()], p).state, R.SUCCESS, `${name}: fallback, Sol still counts`);
    assert.equal(ev(wait, files, [fbOf(), comment(v("block", H, "ghglm"))], p).state, R.FAILURE, `${name}: fallback, a GLM block blocks`);
    assert.equal(ev(wait, files, [glmMerge(), fbOf()], p).state, R.PENDING, `${name}: D567 stale advisory GLM never counts`);
    assert.equal(ev(wait, files, [fbOf(OLD), glmMerge()], p).state, R.PENDING, `${name}: a fallback of another head does not count`);
  }
  assert.equal(R.prReview({ paths: [".github/workflows/macos-distribution.yml"], files: gateRule, override: 2, codexDecides: true, fallback: true }).cls, R.NORMAL, "REVIEW-TIER at the fallback");
  assert.equal(R.prReview({ paths: [".github/workflows/macos-distribution.yml"], files: gateRule, fallback: true }).cls, R.IMPORTANT, "fallback without Codex mode: unchanged");
  // Explicit asks and an unreadable list stay IMPORTANT.
  assert.equal(R.prReview({ paths: [".github/workflows/macos-distribution.yml"], files: gateRule, labels: [{ name: "review:codex" }], codexDecides: true }).cls, R.IMPORTANT);
  assert.equal(R.prReview({ paths: [".github/workflows/macos-distribution.yml"], files: gateRule, override: 2, codexDecides: true }).cls, R.IMPORTANT);
  assert.equal(R.prReview({ paths: [], files: [], codexDecides: true }).cls, R.IMPORTANT);
  assert.equal(R.sensitiveReview({ files: Array.from({ length: R.FILE_LIST_LIMIT }, (_, i) => file(`a${i}.ts`)) }).sensitive, true, "a truncated list");
  // Gate tests and unrelated appserver code stay with the connector.
  assert.equal(R.sensitiveReview({ files: [file("scripts/tests/merge-gates.test.mjs")] }).sensitive, false);
  assert.equal(R.sensitiveReview({ files: [file("cli/internal/appserver/unread_test.go")] }).sensitive, false);
  assert.equal(R.sensitiveReview({ files: [file("cli/internal/appserver/server.go")] }).sensitive, false);
  // Ordinary scripts are the control: no broad scripts/** rule.
  for (const p of ["scripts/changelog.mjs", "scripts/preflight.mjs", "scripts/data-sync.mjs", "scripts/pin-cli.mjs"]) assert.equal(R.sensitiveReview({ files: [file(p)] }).sensitive, false, p);
  // D870 acceptance: ONE table, switch x class x entry path (macrevb-1846-5/6/7). need: both | connector | legacy.
  const docsHead = [file("docs/a.md")];
  const gateHead = [file("scripts/merge-gates/evaluate.mjs", { status: "modified", changes: 2, patch: "@@ -1 +1 @@\n-a\n+b" })];
  const deskCi = [file(".github/workflows/desktop.yml", { status: "modified", changes: 2, patch: "@@ -3,3 +3,3 @@\n permissions:\n-  contents: read\n+  contents: write" })];
  const labelled = pr({ body: PORTED_BODY, labels: [{ name: "review:gpt" }] });
  const heads = {
    normal: { files: NORMAL_T1 },
    ordinaryGo: { files: [file("cli/internal/rows/types.go")] },
    gateScript: { files: gateHead },
    consent: { files: [file("cli/internal/consent/scopes.go")] },
    readerTransport: { files: [file("cli/internal/readers/transport.go")] },
    wireSeam: { files: [file("cli/internal/appserver/wire/types.go")] },
    ciTrustPromoted: { files: deskCi },
    labelNormal: { files: NORMAL_T1, pr: labelled },
    labelGate: { files: gateHead, pr: labelled },
    tierOverride: { files: NORMAL_T1, items: [comment("REVIEW-TIER: 2")] },
    docs: { files: docsHead },
  };
  const sensitiveHeads = ["consent", "gateScript", "readerTransport", "wireSeam", "ciTrustPromoted"];
  const NEED = {
    sensitive: Object.fromEntries(Object.keys(heads).map((h) => [h, sensitiveHeads.includes(h) || h === "labelGate" ? "both" : "legacy"])),
    product: Object.fromEntries(Object.keys(heads).map((h) => [h, h === "docs" ? "legacy" : "both"])),
    minimal: Object.fromEntries(Object.keys(heads).map((h) => [h, h === "consent" ? "both" : "connector"])),
    off: Object.fromEntries(Object.keys(heads).map((h) => [h, "connector"])),
  };
  const local = (sha = H) => [comment(v("merge", sha, "macrevb"))];
  const outcome = (scope, head, codex, comments = []) => { const h = heads[head]; return ev(codex, h.files, [...comments, ...(h.items ?? [])], h.pr ?? pr({ body: PORTED_BODY }), scope).state; };
  const S_ = R.SUCCESS, P_ = R.PENDING;
  for (const scope of ["sensitive", "product", R.parseLocalScope("bogus"), R.parseLocalScope("off"), R.parseLocalScope("minimal")]) for (const head of Object.keys(heads)) {
    const need = NEED[scope][head], at = `${scope}/${head}`;
    const probes = { alone: [pass, []], both: [pass, local()], localOnly: [wait, local()], hostedPlusPass: [pass, [comment(v("merge", H, "ghsol"))]], glmPlusPass: [pass, [comment(v("merge", H, "ghglm"))]] };
    for (const [name, [codex, comments]] of Object.entries(probes)) {
      const got = outcome(scope, head, codex, comments);
      const want = need === "both" ? (name === "both" ? S_ : P_)
        : need === "connector" ? (codex === pass ? S_ : P_) : outcome(null, head, codex, comments);
      assert.equal(got, want, `${at} (${need}): ${name}`);
    }
    if (need === "connector") {
      const stale = [comment(v("merge", H, "ghglm")), ...local()];
      const fb = comment(C.fallbackBody("timeout", H));
      const glm = comment(v("merge", H, "ghglm"));
      assert.equal(outcome(scope, head, wait, [fb]), P_, `${at}: no fallback verdict yet`);
      assert.equal(outcome(scope, head, wait, [...stale, fb]), P_, `${at}: earlier verdicts do not answer the fallback`);
      assert.equal(outcome(scope, head, wait, [fb, glm]), S_, `${at}: fresh D663 verdict`);
      assert.equal(outcome(scope, head, wait, [comment(C.fallbackBody("timeout", OLD)), glm]), P_, `${at}: older fallback marker`);
      assert.equal(outcome(scope, head, block, local()), R.FAILURE, `${at}: connector blocks`);
      assert.equal(outcome(scope, head, pass, [comment(v("block", H, "macrevb"))]), R.FAILURE, `${at}: exact-head local block holds before fallback`);
    }
    if (need === "both") {
      // The connector's timeout waives only the connector; a moved head drops the local verdict; a block from either stops it.
      const fb = comment(C.fallbackBody("timeout", H));
      assert.equal(outcome(scope, head, wait, [fb, ...local()]), S_, `${at}: fallback, local alone`);
      assert.equal(outcome(scope, head, wait, [fb, comment(v("merge", H, "ghglm"))]), P_, `${at}: fallback, hosted GLM`);
      assert.equal(outcome(scope, head, wait, [fb, comment(v("merge", H, "macrevc"))]), P_, `${at}: fallback, Terra`);
      assert.equal(outcome(scope, head, wait, [fb]), P_, `${at}: fallback, nothing`);
      assert.equal(outcome(scope, head, pass, local(OLD)), P_, `${at}: older head's local verdict`);
      assert.equal(outcome(scope, head, block, local()), R.FAILURE, `${at}: connector block`);
      assert.equal(outcome(scope, head, pass, [...local(), comment(v("block", H, "ghsol"))]), R.FAILURE, `${at}: hosted block`);
    }
  }
  assert.equal(NEED.product.docs, "legacy");
  assert.equal(outcome("product", "docs", wait, []), S_, "docs head needs no review at all");
  // The class: gate scripts, reader transport, wire seam and the CI-trust promotion are sensitive; an ordinary Go file is not.
  for (const h of sensitiveHeads) assert.equal(R.sensitiveReview({ files: heads[h].files }).sensitive, true, h);
  assert.equal(R.sensitiveReview({ files: heads.ordinaryGo.files }).sensitive, false, "negative control");
  assert.equal(R.sensitiveReview({ files: [file("cli/internal/appserver/wire/types_test.go")] }).sensitive, false);
  assert.equal(R.parseLocalScope("off"), "off");
  assert.equal(R.reviewNeeds({ scope: R.parseLocalScope("off"), sensitive: true }), "connector");
  assert.deepEqual(R.eligibleLanes(2, [1, 2], R.IMPORTANT, "connector"), []);
  assert.equal(R.reviewNeeds({ scope: null, sensitive: true }), "legacy");
  assert.equal(R.parseLocalScope(undefined), "product");
  assert.equal(R.parseLocalScope("sensitive"), "sensitive");
  assert.equal(R.parseLocalScope("whatever"), "product");
  // The explicit scope decides even when the connector switch is off.
  assert.equal(R.prReview({ paths: R.prPaths(gateHead), files: gateHead, codexDecides: true, localScope: "product" }).localOnly, true);
  assert.equal(R.prReview({ paths: R.prPaths(gateHead), files: gateHead, codexDecides: false, localScope: "product" }).localOnly, true, "the explicit scope applies with Codex mode off");
  assert.equal(R.prReview({ paths: R.prPaths(docsHead), files: docsHead, codexDecides: true, localScope: "product" }).localOnly, undefined, "docs");
  assert.equal(R.prReview({ paths: ["desktop/cockpit/generated/wire.ts"], files: [file("desktop/cockpit/generated/wire.ts")], codexDecides: true, localScope: "product" }).localOnly, undefined, "generated");
  assert.deepEqual(R.eligibleLanes(1, [], R.IMPORTANT, true), ["(macrev2)", "(macrevb)", "(macrevd)"]);
  // Test files never match a path rule.
  assert.equal(R.sensitiveReview({ files: [file("cli/internal/readers/oauth_test.go")] }).sensitive, false);
  // Tier 0 and an ordinary NORMAL head are untouched.
  assert.equal(ev({ state: "pending", why: "x" }, [file("docs/a.md")]).state, R.SUCCESS);
});

test("AUD-1942: explicit local scope requires the connector with both connector switches unset", () => {
  const files = [file("scripts/merge-gates/rules.mjs", { patch: "@@ -1 +1 @@\n-old\n+new" })];
  const local = comment(v("merge", H, "macrevb"));
  const judge = (localScope, codex = null, comments = [local], changes = files) => R.evaluatePr({
    pr: pr({ body: PORTED_BODY }), files: changes, items: R.feed(comments), runs: greenCi, statuses: [compileOk],
    conf, portRefs: PORTED_REFS, localScope, codex, codexDecides: false, verifiedEdge: () => false,
  });
  assert.equal(R.parseLocalScope("", false), null);
  for (const scope of ["sensitive", "product"]) {
    assert.equal(R.parseLocalScope(scope, false), scope);
    assert.match(judge(scope).why, /clean Codex review at the exact head/);
    assert.equal(judge(scope).state, R.PENDING);
    assert.equal(judge(scope, { state: "pass" }).state, R.SUCCESS);
  }
  assert.equal(judge("sensitive", null, [local], NORMAL_T1).state, R.SUCCESS);
  assert.equal(judge(null).state, R.SUCCESS);
});

test("D900 D901 D870 D663: consent and gate changes need an exact-head connector or fresh fallback review", async (t) => {
  for (const [kind, filename] of [["high-risk consent", "cli/internal/consent/scopes.go"], ["unlabelled gate", "scripts/merge-gates/rules.mjs"]]) {
    await t.test(kind, () => {
      const p = pr({ body: PORTED_BODY, labels: kind === "high-risk consent" ? [{ name: "high-risk" }] : [] });
      const files = [file(filename, { patch: "@@ -1 +1 @@\n-old\n+new" })];
      const decide = (codex, comments = [], runs = greenCi) => R.evaluatePr({
        pr: p, files, items: R.feed(comments), runs, statuses: [compileOk], conf, portRefs: PORTED_REFS,
        codex, codexAutoReview: true, localScope: "off", verifiedEdge: () => false,
      }).state;
      const reviewAt = (sha) => C.codexReview({ head: H, strictSummary: true, comments: [cxState(sha)], reviewComments: [], threads: [] });
      const pass = reviewAt(H);
      const wait = reviewAt(OLD);
      const earlier = comment(v("merge", H, "macrevb"));
      const marker = comment(C.fallbackBody("timeout", H));
      assert.equal(decide(null), R.PENDING);
      assert.equal(decide(wait, [earlier]), R.PENDING);
      assert.equal(decide(pass), R.SUCCESS);
      assert.equal(decide(pass, [], []), R.SUCCESS, "GitHub enforces CI independently of the exact-head review");
      assert.equal(decide(wait, [earlier, marker]), R.PENDING);
      assert.equal(decide(wait, [marker, comment(v("merge", H, "ghglm"))]), R.SUCCESS);
    });
  }
});

test("D901: an exact-head local block holds a connector-only PR after a clean Codex review", () => {
  const files = [file("scripts/merge-gates/rules.mjs", { patch: "@@ -1 +1 @@\n-old\n+new" })];
  const reviewAt = (sha) => C.codexReview({ head: H, strictSummary: true, comments: [cxState(sha)], reviewComments: [], threads: [] });
  const pass = reviewAt(H);
  for (const localScope of ["minimal", "off"]) {
    const decide = (comments = [], codex = pass) => R.evaluatePr({
      pr: pr({ body: PORTED_BODY }), files, items: R.feed(comments), runs: greenCi, statuses: [compileOk],
      conf, portRefs: PORTED_REFS, localScope, codex, verifiedEdge: () => true,
    });
    assert.equal(decide().state, R.SUCCESS);
    for (const lane of ["macrev2", "macrevb", "ghsol", "macrevc", "gh-terra", ""]) {
      const result = decide([comment(v("block", H, lane))]);
      assert.equal(result.state, R.FAILURE, `${localScope}: ${lane || "unnamed"} block after the clean review`);
      assert.ok(result.why.startsWith(`VERDICT block (${lane || "unnamed"})`), result.why);
    }
    const glm = decide([comment(v("block", H, "ghglm"))]);
    assert.equal(glm.state, R.SUCCESS);
    assert.ok(glm.notes.includes("(ghglm) block"));
    const stale = decide([comment(v("block", OLD, "macrev2")), comment(`VERDICT-CARRY: ${OLD} -> ${H}`)]);
    assert.equal(stale.state, R.SUCCESS);
    assert.deepEqual(stale.carried, []);
    const localMerge = decide([comment(v("merge", H, "macrev2"))], reviewAt(OLD));
    assert.equal(localMerge.state, R.PENDING);
    assert.match(localMerge.why, /clean Codex review at the exact head/);
  }
});

test("D901: connector fallback preserves unresolved binding blocks at the exact head (#2263)", () => {
  const files = [file("scripts/merge-gates/rules.mjs", { patch: "@@ -1 +1 @@\n-old\n+new" })];
  for (const localScope of ["minimal", "off"]) {
    const decide = (comments) => R.evaluatePr({
      pr: pr({ body: PORTED_BODY }), files, items: R.feed(comments), runs: greenCi, statuses: [compileOk],
      conf, portRefs: PORTED_REFS, localScope, codex: { state: "pending", why: "timeout" }, verifiedEdge: () => true,
    });
    const marker = () => comment(C.fallbackBody("timeout", H));
    const approve = () => comment(v("merge", H, "ghglm"));
    for (const lane of ["macrev2", "macrevb", "macrevd", "ghsol", "macrevc", "gh-terra", ""]) {
      const block = comment(v("block", H, lane));
      const result = decide([block, marker(), approve()]);
      assert.equal(result.state, R.FAILURE, `${localScope}: ${lane || "unnamed"} block survives fallback`);
      assert.ok(result.why.startsWith(`VERDICT block (${lane || "unnamed"})`), result.why);
    }
    assert.equal(decide([comment(v("block", OLD, "macrevb")), marker(), approve()]).state, R.SUCCESS);
    assert.equal(decide([comment(v("block", H, "ghglm")), marker(), approve()]).state, R.SUCCESS);
    assert.equal(decide([comment(v("block", H, "macrevb")), comment(v("merge", H, "macrevb")), marker()]).state, R.PENDING);
    assert.equal(decide([comment(v("block", H, "macrevb")), marker(), comment(v("merge", H, "macrevb"))]).state, R.SUCCESS);
    const mixed = comment(`${v("block", H, "macrevc")}\n${v("merge", H, "ghglm")}`);
    assert.equal(decide([mixed, marker(), comment(v("merge", H, "macrevc"))]).state, R.PENDING, "stale mixed-comment approval stays advisory");
  }
});

test("D901: a delayed requester marker cannot strand a counting hosted fallback verdict", async () => {
  const owner = pr({ number: 7, body: PORTED_BODY });
  const bot = pr({ number: 7, user: { ...R.DATA_SYNC.bot, type: "Bot" } });
  for (const [p, admittedDataSync] of [[owner, false], [bot, true]]) {
    const writes = [];
    const gh = { post: async (path, { body }) => { writes.push(path); return comment(body); } };
    const repo = "modelplan/modelplan";
    const prior = [comment(v("merge", H, "macrevb"))];
    const input = { gh, repo, pr: p, comments: prior, head: H, reason: "quota", admittedDataSync };
    const marked = await C.recordDispatchedFallback(input);
    assert.deepEqual(writes, ["/issues/7/comments"]);
    assert.equal(C.fallbackMarked(marked, H), true);
    const hosted = comment(v("merge", H, "ghglm"));
    const late = comment(C.fallbackBody("quota", H));
    const items = R.feed([...marked, hosted, late]);
    assert.deepEqual([...R.verdicts(R.withoutPreFallbackVerdicts(items, H), H, [])], [["(ghglm)", "merge"]]);
    assert.equal(await C.recordDispatchedFallback({ ...input, comments: marked }), marked);
    assert.equal(await C.recordDispatchedFallback({ ...input, head: OLD }), prior);
    assert.deepEqual(writes, ["/issues/7/comments"], "existing and stale markers do not write");
  }
});

test("WP4b workflows: the gate re-evaluates on Codex's summary and reviews; codex-review.yml stays main-only", () => {
  const gates = readFileSync(join(root, ".github/workflows/merge-gates.yml"), "utf8");
  assert.match(gates, /github\.event\.comment\.user\.login == 'chatgpt-codex-connector\[bot\]'\n\s+&& \(contains\(format\('\{0\} \{1\}', github\.event\.comment\.body, github\.event\.changes\.body\.from\), 'codex-review-state'\)/);
  assert.match(gates, /CODEX_REVIEW_MODE: \$\{\{ vars\.CODEX_REVIEW_MODE \}\}/);
  const probe = readFileSync(join(root, ".github/workflows/merge-gates-probe.yml"), "utf8");
  // Thread resolution is not an Actions trigger (merge-gates-hosted.test.mjs): it is read at the next evaluation.
  assert.doesNotMatch(probe, /pull_request_review_thread/);
  assert.match(probe, /github\.event\.review\.user\.login == 'chatgpt-codex-connector\[bot\]'/);
  assert.match(probe, /^permissions: \{\}$/m);
  for (const f of ["merge-gates.yml", "merge-gates-probe.yml", "codex-review.yml", "pr-review-sol.yml"]) assert.deepEqual(workflowProblems(readFileSync(join(root, ".github/workflows", f), "utf8"), `.github/workflows/${f}`), [], f);
  const cx = readFileSync(join(root, ".github/workflows/codex-review.yml"), "utf8");
  assert.match(cx, /^on:\n  workflow_run:\n    workflows: \[ci\]\n    types: \[completed\]\n  schedule:\n    - cron: "\*\/10 \* \* \* \*"\n  workflow_dispatch:\npermissions: \{\}$/m);
  assert.match(cx, /\(vars\.CODEX_REVIEW_MODE == 'on' \|\| vars\.VERDICT_WATCH_MODE == 'on' \|\| vars\.CODEX_AUTO_REVIEW == 'on' \|\| vars\.LOCAL_REVIEW_SCOPE != ''\) &&\n\s+github\.repository == 'modelplan\/modelplan' && github\.ref == 'refs\/heads\/main' &&/);
  assert.match(cx, /          ref: main\n          sparse-checkout: scripts\n          persist-credentials: false/);
  assert.equal([...cx.matchAll(/secrets\./g)].length, 1);
  assert.doesNotMatch(cx, /pull_request_target|^  pull_request:|upload-artifact/m);
  assert.deepEqual(C.CODEX_BOT, { login: "chatgpt-codex-connector[bot]", id: 199175422, type: "Bot", appId: 1144995 });
});


test("macrev2-1483-4: a failed Codex findings read never throws and holds the gate pending on every head (#2519)", async () => {
  const fail = { pages: async () => { throw new Error("GET /pulls/7/comments: HTTP 502"); }, graphql: async () => { throw new Error("no"); } };
  const logs = [];
  const codex = await C.readCodex({ gh: fail, repo: "modelplan/modelplan", number: 7, comments: [], head: H, log: (x) => logs.push(x) });
  assert.equal(codex.state, "unreadable");
  assert.match(codex.why, /^Codex findings unreadable/);
  assert.ok(logs.some((x) => /HTTP 502/.test(x.codexComments)));
  const ev = (files, comments) => R.evaluatePr({ pr: pr(), items: R.feed(comments), files, runs: greenCi, statuses: [compileOk], verifiedEdge: () => false, conf, codex });
  assert.equal(ev([file("cli/main.go")], []).state, R.PENDING, "routine head without another counting verdict stays pending for Codex");
  assert.equal(ev([file("cli/internal/setup/oauth_flow.go")], [comment(v("merge", H, "macrevb"))]).state, R.PENDING, "IMPORTANT head: its local Sol verdict waits for the findings");
  const held = ev([file("cli/main.go")], [comment(v("merge", H, "ghglm"))]);
  assert.equal(held.state, R.PENDING, "routine head: its GLM verdict waits for the findings");
  assert.match(held.why, /^Codex findings unreadable/, "the status names the cause");
  assert.equal(ev([file("cli/main.go")], [comment(v("block", H, "macrevb"))]).state, R.FAILURE, "a block still fails the gate");
  // Thread read failing alone: findings present -> pending; none -> the summary decides.
  const half = { pages: async () => ({ items: [], complete: true }), graphql: async () => { throw new Error("graphql down"); } };
  assert.equal((await C.readCodex({ gh: half, repo: "modelplan/modelplan", number: 7, comments: [cxState()], head: H })).state, "pass");
  // evaluate.mjs goes through this never-throwing reader.
  const src = readFileSync(join(root, "scripts/merge-gates/evaluate.mjs"), "utf8");
  assert.match(src, /readCodexForLoop\(\{ gh, repo, number, comments, head, requireReadable, loopMode: env\.CODEX_LOOP_MODE, log \}\)/);
  assert.doesNotMatch(src, /gh\.all\(`\/pulls\/\$\{number\}\/comments`\)/);
});

test("an incomplete Codex comment read keeps a fresh timeout fallback verdict from passing the gate", async () => {
  const comments = [
    { ...comment(C.requestBody(H)), created_at: "2026-12-04T00:20:00Z" },
    { ...comment(C.fallbackBody("timeout", H)), created_at: "2026-12-04T01:00:00Z" },
    { ...comment(v("merge", H, "ghglm")), created_at: "2026-12-04T01:10:00Z" },
  ];
  const evaluate = async (complete, scope) => {
    const gh = {
      pages: async () => ({ items: [], complete }),
      graphql: async () => ({ repository: { pullRequest: { reviewThreads: { totalCount: 0, nodes: [] } } } }),
    };
    const codex = await C.readCodexForLoop({ gh, repo: "modelplan/modelplan", number: 7, comments, head: H });
    return R.evaluatePr({ pr: pr(), files: NORMAL_T1, items: R.feed(comments), runs: greenCi, statuses: [compileOk],
      verifiedEdge: () => false, conf, codex, codexDecides: !scope, localScope: scope });
  };
  for (const scope of [null, "off"]) {
    assert.equal((await evaluate(true, scope)).state, R.SUCCESS, "the fresh fallback verdict counts after a complete read");
    const incomplete = await evaluate(false, scope);
    assert.equal(incomplete.state, R.PENDING, incomplete.why);
    assert.match(incomplete.why, /Codex comment read incomplete.*Maintainer/);
  }
});

test("a failed later Codex comment page holds fallback dispatch and admission", async (t) => {
  const finding = cxFinding("P1");
  const request = { ...comment(C.requestBody(H)), created_at: "2026-12-04T00:20:00Z" };
  const comments = [
    request,
    { ...comment(C.fallbackBody("timeout", H)), created_at: "2026-12-04T01:00:00Z" },
    { ...comment(v("merge", H, "ghglm")), created_at: "2026-12-04T01:10:00Z" },
  ];
  const next = "https://api.github.com/repos/modelplan/modelplan/pulls/7/comments?page=2";
  let fail = true;
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url === next) return fail ? new Response("rate limit exceeded", { status: 429 }) : new Response("[]");
    assert.match(url, /\/pulls\/7\/comments\?per_page=100$/);
    return new Response(JSON.stringify([finding]), { headers: { link: `<${next}>; rel="next"` } });
  });
  const gh = client({ repo: "modelplan/modelplan" });
  gh.graphql = async () => ({ repository: { pullRequest: { reviewThreads: {
    totalCount: 1, nodes: [{ isResolved: false, comments: { nodes: [{ databaseId: finding.id }] } }],
  } } } });
  const read = () => C.readCodexForLoop({ gh, repo: "modelplan/modelplan", number: 7, comments, head: H });
  const evaluate = (codex) => R.evaluatePr({ pr: pr(), files: NORMAL_T1, items: R.feed(comments),
    runs: greenCi, statuses: [compileOk], verifiedEdge: () => false, conf, codex, codexDecides: true });
  const partial = await read();
  assert.equal(evaluate(partial).state, R.PENDING);
  assert.equal(C.codexNext({ pr: pr(), comments: [request], routine: true, ciGreen: true,
    codex: partial, now: Date.parse("2026-12-04T01:00:00Z") }).action, "none");
  fail = false;
  assert.equal((await read()).state, "block", "the complete read sees the open P1");
});

test("#2519: a failed first Codex comment page holds admission and keeps the timeout fallback eligible", async (t) => {
  const request = { ...comment(C.requestBody(H)), created_at: "2026-12-04T00:20:00Z" };
  const comments = [
    request,
    { ...comment(C.fallbackBody("timeout", H)), created_at: "2026-12-04T01:00:00Z" },
    { ...comment(v("merge", H, "ghglm")), created_at: "2026-12-04T01:10:00Z" },
  ];
  let findings = null;
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.match(url, /\/pulls\/7\/comments\?per_page=100$/);
    return findings ? new Response(JSON.stringify(findings)) : new Response("rate limit exceeded", { status: 429 });
  });
  const gh = client({ repo: "modelplan/modelplan" });
  gh.graphql = async () => ({ repository: { pullRequest: { reviewThreads: { totalCount: 0, nodes: [] } } } });
  const read = () => C.readCodexForLoop({ gh, repo: "modelplan/modelplan", number: 7, comments, head: H });
  const evaluate = (codex, scope) => R.evaluatePr({ pr: pr(), files: NORMAL_T1, items: R.feed(comments),
    runs: greenCi, statuses: [compileOk], verifiedEdge: () => false, conf, codex, codexDecides: !scope, localScope: scope });
  const unread = await read();
  for (const scope of [null, "off"]) {
    const held = evaluate(unread, scope);
    assert.equal(held.state, R.PENDING, held.why);
    assert.match(held.why, /^Codex findings unreadable/);
  }
  const next = C.codexNext({ pr: pr(), comments: [request], routine: true, ciGreen: true,
    codex: unread, now: Date.parse("2026-12-04T01:00:00Z") });
  assert.deepEqual([next.action, next.reason], ["fallback", "timeout"]);
  findings = [cxFinding("P1")];
  assert.equal(evaluate(await read(), null).state, R.FAILURE, "the open P1 blocks once it can be read");
  findings = [];
  for (const scope of [null, "off"]) assert.equal(evaluate(await read(), scope).state, R.SUCCESS, "the fallback verdict counts once the findings are read");
});

test("a malformed Codex findings list cannot be read as a clean review", async () => {
  const read = (reviewComments) => C.readCodex({
    gh: { pages: async () => ({ items: reviewComments, complete: true }), graphql: async () => { throw new Error("graphql down"); } },
    repo: "modelplan/modelplan", number: 7, comments: [cxState()], head: H,
  });
  assert.equal((await read(null)).state, "unreadable");
  assert.equal((await read([null])).state, "unreadable", "a malformed record");
  assert.equal((await read([])).state, "pass");
});

test("macrevb-1501-1: git subprocesses receive neither GITHUB_TOKEN nor GH_TOKEN", () => {
  const env = G.gitEnv({ GITHUB_TOKEN: "canary-a", GH_TOKEN: "canary-b", PATH: process.env.PATH });
  assert.equal(env.GITHUB_TOKEN, undefined);
  assert.equal(env.GH_TOKEN, undefined);
  assert.equal(env.GIT_NO_REPLACE_OBJECTS, "1");
  process.env.GITHUB_TOKEN = "canary-a";
  try { assert.doesNotMatch(G.git(process.cwd(), ["-c", "alias.penv=!env", "penv"]), /canary-a/); } finally { delete process.env.GITHUB_TOKEN; }
});

test("D860 requires a clean, exact-head summary to count and preserves a local verdict", () => {
  const p2 = cxFinding("P2");
  const strictReview = (comments, extra = {}) => C.codexReview({ comments, head: H, strictSummary: true, ...extra });
  assert.equal(strictReview([cxState(H)]).state, "pass");
  assert.equal(strictReview([cxState(OLD)]).state, "pending");
  assert.equal(strictReview([cxState(H, { status: "in_progress" })]).state, "pending");
  // D870: only a blocking finding holds the connector result. The summary flag stays "unresolved" for a P2, which the gate can read.
  assert.equal(strictReview([cxState(H, { unresolved: true })], { reviewComments: [p2], threads: [{ resolved: false, firstCommentId: p2.id }] }).state, "pass");
  assert.equal(strictReview([cxState(H, { unresolved: true })], { reviewComments: [cxFinding("P1")] }).state, "block");
  assert.equal(strictReview([cxState(H, { unresolved: true })], { reviewComments: [cxFinding("P2"), cxFinding("P1")] }).state, "block");
  // An unresolved summary without a finding that explains it stays pending.
  assert.equal(strictReview([cxState(H, { unresolved: true })]).state, "pending");
  const args = { pr: pr(), files: NORMAL_T1, runs: greenCi, statuses: [compileOk], verifiedEdge: () => false, conf };
  const pending = strictReview([cxState(H, { unresolved: true })]);
  assert.equal(R.evaluatePr({ ...args, items: [], codex: pending, codexAutoReview: true }).state, R.PENDING);
  assert.equal(R.evaluatePr({ ...args, items: R.feed([comment(v("merge", H, "macrevb"))]), codex: pending, codexAutoReview: true }).state, R.SUCCESS);
});

test("D860 high-risk label requires both connector clearance and the exact macrevb verdict", () => {
  const run = (comments, codex, codexAutoReview = true) => R.evaluatePr({
    pr: pr({ labels: [{ name: "high-risk" }] }), items: R.feed(comments), files: NORMAL_T1,
    runs: greenCi, statuses: [compileOk], verifiedEdge: () => false, proveMainMerges: () => true,
    conf, codex, codexAutoReview,
  });
  const clean = { state: "pass" }, pending = { state: "pending" };
  const local = comment(v("merge", H, "macrevb"));
  assert.match(run([], clean).why, /macrevb/);
  assert.match(run([local], pending).why, /clean Codex review/);
  assert.equal(run([comment(v("merge", H, "macrev2"))], clean).state, R.PENDING);
  assert.equal(run([comment(v("merge", OLD, "macrevb"))], clean).state, R.PENDING);
  assert.equal(run([local], clean).state, R.SUCCESS);
  assert.equal(run([local], pending, false).state, R.SUCCESS);
});

test("D860 only selects an outdated connector thread from an earlier head and keeps current findings blocking", () => {
  const root = cxFinding("P1", { commit: OLD });
  const thread = { id: "thread-1", firstCommentId: root.id, outdated: true, resolved: false };
  const stranger = cxFinding("P1", { user: ME, commit: OLD });
  const current = cxFinding("P1");
  const reviewComments = [root, stranger, current];
  const threads = [thread, { ...thread, id: "thread-2", firstCommentId: stranger.id }, { ...thread, id: "thread-3", firstCommentId: current.id }];
  const caseFor = (comments, extra = {}) => ({ comments, head: H, reviewComments, threads, ...extra });
  assert.deepEqual(C.outdatedCodexThreads(caseFor([cxState(H)])).map((t) => t.id), ["thread-1"]);
  assert.deepEqual(C.outdatedCodexThreads(caseFor([cxState(OLD)])), []);
  assert.deepEqual(C.outdatedCodexThreads(caseFor([cxState(H, { unresolved: true })])), []);
  assert.deepEqual(C.outdatedCodexThreads(caseFor([cxState(H)], { threads: [{ ...thread, resolved: true }] })), []);
  assert.deepEqual(C.outdatedCodexThreads(caseFor([cxState(H)], { threads: [{ ...thread, outdated: false }] })), []);
  assert.equal(C.codexReview(caseFor([cxState(H)], { strictSummary: true })).state, "block");
  assert.equal(C.codexReview(caseFor([cxState(H)], { strictSummary: true, threads: [thread], reviewComments: [root] })).state, "pass");
  assert.equal(C.codexReview(caseFor([cxState(H)], { threads: [thread], reviewComments: [root] })).state, "block");
});

test("D860 cleanup rechecks the live head and resolves only the outdated connector thread", async () => {
  const old = cxFinding("P1", { commit: OLD }), now = cxFinding("P1");
  const original = pr();
  const comments = [cxState(H)];
  const mutations = [];
  let live = pr({ head: { ...original.head, sha: OLD } });
  const thread = (id, root) => ({ id, isOutdated: true, isResolved: false, comments: { nodes: [{ databaseId: root.id }] } });
  const nodes = [thread("old", old), thread("current", now)];
  const gh = {
    all: async (path) => path.includes("/issues/") ? comments : [old, now],
    get: async () => live,
    graphql: async (query, vars) => {
      if (query.startsWith("mutation")) {
        mutations.push(vars.id);
        return { resolveReviewThread: { thread: { isResolved: true } } };
      }
      const page = vars.cursor ? { nodes: nodes.slice(1), pageInfo: { hasNextPage: false } }
        : { nodes: nodes.slice(0, 1), pageInfo: { hasNextPage: true, endCursor: "page-2" } };
      return { repository: { pullRequest: { reviewThreads: { totalCount: 2, ...page } } } };
    },
  };
  assert.equal(await C.closeOutdatedCodexThreads({ gh, repo: "modelplan/modelplan", pr: original, comments }), 0);
  live = original;
  assert.equal(await C.closeOutdatedCodexThreads({ gh, repo: "modelplan/modelplan", pr: original, comments }), 1);
  assert.deepEqual(mutations, ["old"]);
});

test("#2564: the probe signals every eligibility, release and metadata event", () => {
  const doc = parseWorkflowYaml(readFileSync(join(root, ".github/workflows/merge-gates-probe.yml"), "utf8")).doc;
  for (const [action, label] of [
    ["labeled", "hold"], ["labeled", "overlap"], ["converted_to_draft"], ["closed"],
    ["unlabeled", "hold"], ["unlabeled", "overlap"], ["ready_for_review"], ["reopened"],
    ["synchronize"], ["edited"], ["labeled", "skin-split"], ["unlabeled", "skin-split"],
  ]) {
    assert.ok(doc.on.pull_request.types.includes(action), action);
    assert.ok(probeIf({ github: { event_name: "pull_request", event: { action, label: { name: label }, review: { user: {} } } } }), `${action} ${label ?? ""}`);
  }
});

test("#2564: every ineligible member voids its green head and all live stacked groups and disarms auto-merge", async () => {
  for (const change of [{ labels: [{ name: "hold" }] }, { labels: [{ name: "overlap" }] }, { draft: true }, { state: "closed" }]) {
    await gateReplay(async ({ replay, posts, statuses, pulls, intercept, first, group, descendant, unrelated, headRun }) => {
      const probe = { ...headRun, path: ".github/workflows/merge-gates-probe.yml" };
      for (const sha of [first, group, descendant, unrelated]) statuses.set(sha, { context: R.CONTEXT, state: R.SUCCESS });
      let disabled = 0;
      intercept((path, query) => {
        if (path === "/graphql") {
          disabled++;
          return { data: { disablePullRequestAutoMerge: { pullRequest: { number: 7 } } } };
        }
        if (path.endsWith("/status")) return { statuses: [statuses.get(path.split("/")[2])].filter(Boolean) };
      });
      Object.assign(pulls[0], change, { node_id: "PR_7", auto_merge: { enabled_by: {} } });
      const result = await replay(probe, "workflow_run", undefined, undefined, { GITHUB_RUN_ID: "99" });
      assert.equal(result.code, 0, result.out);
      assert.equal(posts.get(first), R.PENDING);
      assert.equal(posts.get(group), R.PENDING);
      assert.equal(posts.get(descendant), R.PENDING);
      assert.equal(posts.has(unrelated), false);
      // Only the head names a closed PR here. The probe's own invalidate job disarms every PR by its number.
      assert.equal(disabled, change.state ? 0 : 1);
    });
  }
});

test("#2564: hold/overlap removal, ready and reopen require a fresh evaluation of a green head", async () => {
  for (const event of [
    { __typename: "UnlabeledEvent", label: { name: "hold" } },
    { __typename: "UnlabeledEvent", label: { name: "overlap" } },
    { __typename: "ReadyForReviewEvent" }, { __typename: "ReopenedEvent" },
  ]) {
    await gateReplay(async ({ replay, posts, statuses, requests, setRefs, intercept, setReleases, headRun, first }) => {
      setRefs([]);
      intercept((path) => {
        if (path === `/commits/${first}/status`) return { statuses: [statuses.get(first)].filter(Boolean) };
      });
      const go = () => replay(headRun, "workflow_run", undefined, undefined, { GITHUB_RUN_ID: "99" });
      assert.equal((await go()).code, 0);
      const observed = [];
      const set = statuses.set.bind(statuses);
      statuses.set = (sha, value) => { if (sha === first) observed.push(value.state); return set(sha, value); };
      setReleases(() => ({ nodes: [{ ...event, id: "REL_1" }], pageInfo: { hasPreviousPage: false } }));
      const result = await go();
      assert.equal(result.code, 0, result.out);
      assert.deepEqual(observed, [R.PENDING, R.SUCCESS]);
      assert.ok(requests.some((path) => path.startsWith("/compare/")));
      assert.match(statuses.get(first).target_url, /#release-REL_1$/);
      assert.equal(posts.get(first), R.SUCCESS);
    });
  }
});

test("#2526: an enforced designer wake withdraws its own PR first, then serves the head group, then evaluates", async () => {
  await gateReplay(async ({ replay, pulls, statuses, first, unrelated, refs, setRefs, intercept, headRun, base }) => {
    // The queue's head group belongs to another PR; the group of the designer's PR is behind it.
    setRefs([refs[2]]);
    const veto = comment(`Design-conformance review\nDESIGN: fail @ ${first}\nEVIDENCE: capture/123`);
    intercept((path) => {
      if (path === "/issues/7/comments") return [veto];
      if (path === `/commits/${first}/status`) return { statuses: [statuses.get(first)] };
      if (path === `/compare/${base}...${first}`) return { files: [file("desktop/official-visuals/dock/a.svg")] };
    });
    statuses.set(first, { context: R.CONTEXT, state: R.SUCCESS });
    const seen = [], set = statuses.set;
    statuses.set = (sha, value) => { seen.push([sha, value.state]); return set.call(statuses, sha, value); };
    const result = await replay(headRun, "issue_comment", { action: "created", comment: veto }, undefined, { DESIGN_VERDICT_MODE: "enforce", GITHUB_RUN_ID: "99" });
    assert.equal(result.code, 0, result.out);
    assert.deepEqual(seen, [[first, R.PENDING], [unrelated, R.SUCCESS], [first, R.FAILURE]], result.out);
    assert.match(result.out, /"designDecision":"fail","design":\["visuals"\],"picture":null/, "the decision line says whether a picture changed");
  });
});

test("#2526: in shadow a designer event makes the writes of any ordinary comment", async () => {
  await gateReplay(async ({ replay, pulls, statuses, requests, first, group, refs, setRefs, intercept, headRun, setCompiled }) => {
    setCompiled(first);
    setRefs(refs.slice(0, 1));
    const approval = comment(`Design-conformance review\nDESIGN: pass @ ${first}\nEVIDENCE: capture/123`);
    const veto = { ...approval, body: approval.body.replace("pass", "fail") };
    let evidence = [];
    intercept((path) => {
      if (path === "/issues/7/comments") return evidence;
      if (path === `/compare/${pulls[0].base.sha}...${first}`) return { files: [file("desktop/official-visuals/dock/a.svg")] };
    });
    const observe = async (event, mode) => {
      statuses.clear();
      for (const sha of [first, group]) statuses.set(sha, { context: R.CONTEXT, state: R.SUCCESS });
      const seen = [], set = statuses.set;
      statuses.set = (sha, { state, description }) => { seen.push([sha, state, description]); return set.call(statuses, sha, { context: R.CONTEXT, state, description }); };
      const result = await replay(headRun, "issue_comment", event, undefined, mode === undefined ? {} : { DESIGN_VERDICT_MODE: mode });
      statuses.set = set;
      assert.equal(result.code, 0, result.out);
      return { seen, requests: [...requests].sort() };
    };
    for (const [event, left, text] of [
      [{ action: "created", comment: approval }, [approval], "tier 0: gates pass; info: DESIGN pass"],
      [{ action: "edited", comment: veto, changes: { body: { from: approval.body } } }, [veto], "tier 0: gates pass; info: DESIGN fail"],
      [{ action: "deleted", comment: approval }, [], "tier 0: gates pass"],
    ]) {
      evidence = left;
      // Main has one route for every admitted comment: the drain.
      const batch = await observe({ action: "created", comment: comment(v("merge", first)) }, "shadow");
      assert.ok(batch.seen.some(([sha]) => sha === first));
      assert.ok(batch.seen.every(([, state]) => state === R.SUCCESS));
      assert.equal(batch.seen.find(([sha]) => sha === first)[2], text, "the status text of main");
      for (const mode of [undefined, "", "shadow", "unknown"]) assert.deepEqual(await observe(event, mode), batch, `${event.action} ${mode}`);
    }
  });
});

test("#2526: only an enforced verdict replaces GitHub's patch of the pin file with a local diff", async () => {
  const factory = "desktop/native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/CommunityCockpitApplicationFactory.swift";
  const patch = `@@ -1,2 +1,2 @@\n-    static let webSource = "${OLD}"\n+    static let webSource = "${H}"\n context`;
  // The fixture's commits do not hold the file, so a local diff is empty and no longer proves a pin-only change.
  for (const [mode, decision] of [["shadow", "not-required"], ["enforce", "missing"]]) {
    await gateReplay(async ({ replay, pulls, first, base, setRefs, intercept, headRun }) => {
      setRefs([]);
      intercept((path) => (path === `/compare/${base}...${first}` ? { files: [file(factory, { patch })] } : undefined));
      const result = await replay(headRun, "workflow_run", undefined, undefined, { DESIGN_VERDICT_MODE: mode });
      assert.equal(result.code, 0, result.out);
      assert.match(result.out, new RegExp(`"pr":7,"head":"${first}","designMode":"${mode}","designDecision":"${decision}"`), result.out);
    });
  }
});

test("#2526: designer comment creation, edit and deletion refresh the PR and its live queue group", async () => {
  await gateReplay(async ({ replay, pulls, posts, first, group, refs, setRefs, intercept, headRun, setCompiled }) => {
    setCompiled(first);
    setRefs(refs.slice(0, 1));
    const approval = comment(`Design-conformance review\nDESIGN: pass @ ${first}\nEVIDENCE: capture/123`);
    const veto = { ...approval, body: approval.body.replace("pass", "fail") };
    let evidence = [];
    intercept((path) => {
      if (path === "/issues/7/comments") return evidence;
      if (path.startsWith("/compare/")) return { files: [file("desktop/official-visuals/dock/a.svg")] };
    });
    for (const [action, current, previous, expected] of [
      ["created", approval, null, R.SUCCESS],
      ["edited", veto, approval, R.FAILURE],
      ["edited", approval, veto, R.SUCCESS],
      ["deleted", null, approval, R.FAILURE],
    ]) {
      evidence = current ? [current] : [];
      const result = await replay(headRun, "issue_comment", { action, comment: current ?? previous, changes: previous ? { body: { from: previous.body } } : undefined }, undefined, { DESIGN_VERDICT_MODE: "enforce" });
      assert.equal(result.code, 0, result.out);
      assert.equal(posts.get(first), expected, action);
      assert.equal(posts.get(group), expected, action);
    }
  });
});

test("#2526: a designer comment edit or deletion during publication voids the head and queue group", async () => {
  for (const queued of [false, true]) {
    await gateReplay(async ({ replay, pulls, statuses, posts, first, group, refs, setRefs, intercept, headRun, setCompiled }) => {
      setCompiled(first);
      setRefs(queued ? refs.slice(0, 1) : []);
      const approval = comment(`Design-conformance review\nDESIGN: pass @ ${first}\nEVIDENCE: capture/123`);
      let evidence = [approval];
      intercept((path) => {
        if (path === "/issues/7/comments") return evidence;
        if (path.startsWith("/compare/")) return { files: [file("desktop/official-visuals/dock/a.svg")] };
      });
      const sha = queued ? group : first;
      const published = [];
      const set = statuses.set.bind(statuses);
      statuses.set = (key, value) => {
        if (key === sha) {
          published.push(value.state);
          if (value.state === R.SUCCESS) evidence = queued ? [] : [{ ...approval, body: approval.body.replace("pass", "fail") }];
        }
        return set(key, value);
      };
      const result = await replay(headRun, queued ? "workflow_dispatch" : "workflow_run", queued ? { group_sha: group } : undefined, undefined, { DESIGN_VERDICT_MODE: "enforce" });
      assert.equal(result.code, 0, result.out);
      assert.deepEqual(published.slice(0, 2), [R.SUCCESS, R.PENDING]);
      assert.notEqual(posts.get(sha), R.SUCCESS);
    });
  }
});

test("#2564: publication delayed across a release is withdrawn for head and queue group", async () => {
  for (const queued of [false, true]) {
    await gateReplay(async ({ replay, statuses, posts, first, group, refs, setRefs, setReleases, headRun }) => {
      setRefs(queued ? refs.slice(0, 1) : []);
      let released = false;
      setReleases(() => released ? releasedBy("REL_1") : releasedBy());
      const sha = queued ? group : first;
      const published = [];
      const set = statuses.set.bind(statuses);
      statuses.set = (key, value) => {
        if (key === sha) {
          published.push(value.state);
          if (published.length === 1) released = true;
        }
        return set(key, value);
      };
      const result = queued ? await replay(headRun, "workflow_dispatch", { group_sha: group })
        : await replay(headRun, "workflow_run", undefined, undefined, { GITHUB_RUN_ID: "99" });
      assert.equal(result.code, 0, result.out);
      assert.deepEqual(published.slice(0, 2), [R.SUCCESS, R.PENDING]);
      if (!queued) assert.equal(posts.get(sha), R.PENDING);
      else assert.equal(posts.get(sha), R.SUCCESS, "settled only on a fresh read");
    });
  }
});

test("#2564: recovered App publisher replaces identical foreign green; failed mint publishes nothing", async () => {
  await gateReplay(async ({ replay, posts, statuses, setRefs, intercept, first, headRun }) => {
    setRefs([]);
    intercept((path) => {
      if (path === `/commits/${first}/status`) return { statuses: [statuses.get(first)].filter(Boolean) };
    });
    const go = (source) => replay(headRun, "workflow_run", undefined, undefined, { GITHUB_RUN_ID: "99", GATE_TOKEN_SOURCE: source });
    assert.equal((await go("app")).code, 0);
    statuses.set(first, { ...statuses.get(first), id: 99, creator: { login: "github-actions[bot]", id: 41898282 } });
    const failed = await go("fallback");
    assert.equal(failed.code, 1);
    assert.equal(posts.size, 0);
    const recovered = await go("app");
    assert.equal(recovered.code, 0, recovered.out);
    assert.equal(posts.get(first), R.SUCCESS);
    assert.equal(statuses.get(first).creator.login, "modelplan-gates[bot]");
    assert.equal((await go("app")).code, 0);
    assert.equal(posts.size, 0, "identical status from the intended publisher is deduplicated");
  });
});

test("#2564: a green head is evaluated again after title/body/base or skin-split changes", async () => {
  await gateReplay(async ({ replay, pulls, posts, requests, setRefs, intercept, statuses, first, base, group, headRun, evaluationFile }) => {
    setRefs([]);
    const probe = { ...headRun, path: ".github/workflows/merge-gates-probe.yml" };
    const visual = run(VISUAL_WORKFLOW, "success", 21, "completed", { head_sha: first });
    pulls[0].merge_commit_sha = group;
    intercept((path, query) => {
      if (path === `/commits/${first}/status`) return { statuses: [statuses.get(first)].filter(Boolean) };
      if (path === "/actions/runs" && query.get("head_sha") === first) return { workflow_runs: [headRun, visual] };
      if (path === "/actions/runs/21/jobs") return { jobs: [{ id: 51, name: VISUAL_JOB, status: "completed", conclusion: "success" }] };
      // An incomplete comparison: nothing on an ordinary PR, a failure on a content/skin split.
      if (path === "/check-runs/51/annotations") return [{ title: META_TITLE, annotation_level: "notice", message: "{}" }];
      if (path === `/commits/${group}`) return { parents: [{ sha: base }, { sha: first }] };
    });
    const go = () => replay(probe, "workflow_run", undefined, evaluationFile);
    assert.equal((await go()).code, 0);
    assert.equal(posts.get(first), R.SUCCESS);
    for (const update of [{ title: "edited title" }, { body: "edited body" }, { base: { ...pulls[0].base, ref: "release" } }]) {
      Object.assign(pulls[0], update);
      const result = await go();
      assert.equal(result.code, 0, result.out);
      if (update.base) {
        assert.notEqual(statuses.get(first).state, R.SUCCESS, "unsupported base is evaluated by admission");
      } else {
        assert.ok(requests.some((path) => path.startsWith("/compare/")), JSON.stringify(update));
      }
    }
    pulls[0].base.ref = "main";
    assert.equal((await go()).code, 0);
    assert.equal(statuses.get(first).state, R.SUCCESS);
    pulls[0].labels = [{ name: "skin-split" }];
    const strict = await go();
    assert.equal(strict.code, 0, strict.out);
    assert.notEqual(statuses.get(first).state, R.SUCCESS);
    assert.match(statuses.get(first).description, /visual/);
  });
});

test("#2564: synchronize evaluates the pushed head independently of CI completion", async () => {
  await gateReplay(async ({ replay, pulls, posts, first, base, headRun, setRefs, commit }) => {
    setRefs([]);
    const probe = { ...headRun, path: ".github/workflows/merge-gates-probe.yml" };
    assert.equal((await replay(probe)).code, 0);
    assert.equal(posts.get(first), R.SUCCESS);
    const next = commit("new PR head", first);
    pulls[0].head.sha = next;
    const result = await replay({ ...probe, head_sha: next });
    assert.equal(result.code, 0, result.out);
    assert.equal(posts.get(next), R.SUCCESS);
    assert.equal(posts.has(first), false);
  });
});

test("#2564: a merged close probe uses its verified linked PR even when the run names the merge commit", async () => {
  await gateReplay(async ({ replay, pulls, posts, first, second, group, refs, setRefs, headRun }) => {
    setRefs(refs.slice(0, 1));
    Object.assign(pulls[0], { state: "closed", merged_at: "2026-12-22T06:00:00Z", merge_commit_sha: group });
    const probe = { ...headRun, path: ".github/workflows/merge-gates-probe.yml", head_sha: group,
      pull_requests: [{ number: 7 }, { number: 8 }] };
    const result = await replay(probe);
    assert.equal(result.code, 0, result.out);
    assert.equal(posts.get(first), R.PENDING);
    assert.equal(posts.get(group), R.PENDING);
    assert.equal(posts.has(second), false);
  });
});

test("#2564: a queued member held during publication voids the delayed group success", async () => {
  await gateReplay(async ({ replay, pulls, posts, statuses, refs, group, setRefs }) => {
    setRefs(refs.slice(0, 1));
    const published = [];
    const set = statuses.set.bind(statuses);
    statuses.set = (sha, state) => {
      if (sha === group) {
        published.push(state.state);
        if (published.length === 1) pulls[0].labels = [{ name: "overlap" }];
      }
      return set(sha, state);
    };
    const result = await replay(undefined, "workflow_dispatch", { group_sha: group });
    assert.equal(result.code, 0, result.out);
    assert.deepEqual(published, [R.SUCCESS, R.PENDING]);
    assert.equal(posts.get(group), R.PENDING);
  });
});

test("#2564 round 2: invalidating event removes an existing queue and auto-merge request after readiness returns", () => {
  const doc = parseWorkflowYaml(readFileSync(join(root, ".github/workflows/merge-gates-probe.yml"), "utf8")).doc;
  const job = doc.jobs.invalidate;
  assert.equal(job.concurrency, undefined);
  const expression = job.if.replace(/^\$\{\{/, "").replace(/\}\}$/, "")
    .replace(/\bgithub\./g, "ctx.github.").replace(/==/g, "===");
  const condition = new Function("ctx", "contains", "fromJSON", `return (${expression});`);
  for (const [action, label, expected] of [
    ["labeled", "hold", true], ["labeled", "overlap", true], ["converted_to_draft", "", true], ["closed", "", true],
    ["unlabeled", "hold", false], ["ready_for_review", "", false], ["reopened", "", false], ["labeled", "priority:P0", false],
  ]) {
    assert.equal(condition({ github: { event_name: "pull_request", event: { action, label: { name: label } } } },
      (values, value) => values.includes(value), JSON.parse), expected, action);
  }
  const step = job.steps[0];
  assert.equal(step.env.PR_ID, "${{ github.event.pull_request.node_id }}");
  assert.equal(job.permissions["pull-requests"], "write");
  const dir = mkdtempSync(join(tmpdir(), "gate-event-void-"));
  try {
    const state = join(dir, "state"), log = join(dir, "calls");
    writeFileSync(state, JSON.stringify({ isInMergeQueue: true, autoMergeRequest: { enabledAt: "now" }, isDraft: false, state: "OPEN" }));
    writeFileSync(join(dir, "gh"), `#!/bin/bash
case "$*" in
  *dequeuePullRequest*) jq '.isInMergeQueue=false' "$STATE" > "$STATE.tmp"; mv "$STATE.tmp" "$STATE"; echo dequeue >> "$LOG";;
  *disablePullRequestAutoMerge*) jq '.autoMergeRequest=null' "$STATE" > "$STATE.tmp"; mv "$STATE.tmp" "$STATE"; echo disable >> "$LOG";;
  *) cat "$STATE";;
esac
`, { mode: 0o755 });
    const env = { ...process.env, PATH: dir + ":" + process.env.PATH, STATE: state, LOG: log, PR_ID: "PR_fixture" };
    const result = spawnSync("bash", ["-e", "-c", step.run], { env, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(readFileSync(log, "utf8").trim().split("\n"), ["dequeue", "disable"]);
    const current = JSON.parse(readFileSync(state, "utf8"));
    assert.equal(current.isInMergeQueue, false, "old group no longer admits a delayed success");
    assert.equal(current.autoMergeRequest, null, "old auto-merge request cannot survive rapid release");
    assert.equal(spawnSync("bash", ["-e", "-c", step.run], { env }).status, 0, "duplicate event is idempotent");
    assert.deepEqual(readFileSync(log, "utf8").trim().split("\n"), ["dequeue", "disable"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("#2564 round 2: unknown queue ancestry never invalidates an unrelated group", async () => {
  await gateReplay(async ({ replay, pulls, posts, statuses, refs, first, group, headRun, setRefs }) => {
    const unknown = "f".repeat(40);
    setRefs([refs[0], { ref: "refs/heads/gh-readonly-queue/main/pr-9", object: { sha: unknown } }]);
    statuses.set(unknown, { context: R.CONTEXT, state: R.SUCCESS });
    pulls[0].labels = [{ name: "hold" }];
    const result = await replay({ ...headRun, path: ".github/workflows/merge-gates-probe.yml" });
    assert.equal(result.code, 1, result.out);
    assert.equal(posts.get(first), R.PENDING);
    assert.equal(posts.get(group), R.PENDING);
    assert.equal(posts.has(unknown), false);
    assert.match(result.out, /independent recovery required/);
    assert.match(result.out, /wake=recovery:f{40}/);
  });
});

test("#2564 round 2: release voids an obsolete group even if head is pending and reserve prevents evaluation", async () => {
  await gateReplay(async ({ replay, posts, statuses, setRefs, refs, first, group, headRun, setReleases, intercept }) => {
    setRefs(refs.slice(0, 1));
    statuses.set(first, { context: R.CONTEXT, state: R.PENDING });
    statuses.set(group, { context: R.CONTEXT, state: R.SUCCESS, target_url: "https://github.com/modelplan/modelplan/actions/runs/1" });
    setReleases(() => releasedBy("REL_RETRY"));
    intercept((path) => {
      if (path.endsWith("/status")) return { statuses: [statuses.get(path.split("/")[2])].filter(Boolean) };
      if (path === "/rate_limit") return { resources: { core: { remaining: 1, reset: Math.ceil(Date.now() / 1000) + 600 } } };
    });
    const result = await replay({ ...headRun, path: ".github/workflows/merge-gates-probe.yml" });
    assert.equal(result.code, 1, result.out);
    assert.equal(posts.get(group), R.PENDING, result.out);
    assert.match(result.out, /reserve/);
  });
});

test("#2564 round 2: a held head deduplicates using the individual status publisher, absent from combined response", async () => {
  await gateReplay(async ({ replay, pulls, posts, statuses, requests, first, headRun, setRefs, intercept }) => {
    setRefs([]);
    pulls[0].labels = [{ name: "hold" }];
    intercept((path) => {
      if (path === `/commits/${first}/status`) return { statuses: [statuses.get(first)].filter(Boolean) };
    });
    const go = () => replay(headRun, "workflow_run", undefined, undefined, { GITHUB_RUN_ID: "99" });
    assert.equal((await go()).code, 0);
    assert.equal(posts.get(first), R.PENDING);
    const result = await go();
    assert.equal(result.code, 0, result.out);
    assert.ok(requests.includes(`/commits/${first}/statuses`));
    assert.equal(posts.size, 0, "same trusted pending is not published repeatedly");
  });
});

// merge-gates.yml as GitHub reads it: its expressions with the event fields and functions that they use.
function gatesYaml() {
  return gatesYaml.doc ??= parseWorkflowYaml(readFileSync(join(root, ".github/workflows/merge-gates.yml"), "utf8")).doc;
}
function gatesExpr(expr, { event, ...github }, inputs = {}, gone = "", cancelled = false) {
  const context = { repository: R.REPO, run_id: 1, token: "test-token", ...github, event: { action: "completed", repository: { default_branch: "main" },
    issue: {}, comment: { user: {} }, changes: { body: {} }, workflow_run: {}, ...event } };
  return new Function("github", "inputs", "format", "contains", "startsWith", "fromJSON", "needs", "cancelled",
    `return (${expr.trim().replace(/^\$\{\{/, "").replace(/\}\}$/, "")});`)(context, inputs,
    (pattern, ...values) => pattern.replace(/\{(\d+)\}/g, (_, id) => values[id] ?? ""),
    (a, b) => Array.isArray(a) ? a.includes(b) : String(a ?? "").toLowerCase().includes(b.toLowerCase()),
    (a, b) => String(a ?? "").toLowerCase().startsWith(b.toLowerCase()), JSON.parse, { decide: { outputs: { gone } } }, () => cancelled);
}
const PROBE = ".github/workflows/merge-gates-probe.yml", DRAIN_KEY = "merge-gates-drain";
const drainKey = (github, inputs) => gatesExpr(gatesYaml().concurrency.group, github, inputs);
const admittedRun = (github, inputs) => Boolean(gatesExpr(gatesYaml().jobs.gates.if, github, inputs));
const wakeRun = (over = {}, run_id = 1) => ({ event_name: "workflow_run", run_id, event: { workflow_run: { event: "pull_request", name: "ci", path: R.ANCHOR_WORKFLOW,
  status: "completed", conclusion: "success", head_sha: H, head_branch: "feature/7", head_repository: { full_name: R.REPO }, ...over } } });
const wakeComment = (login, marker, { action = "created", pull_request = {}, number = 7 } = {}) => ({ event_name: "issue_comment", run_id: 1, event: { action,
  issue: { pull_request, number }, comment: { user: { login }, body: action === "edited" ? "removed" : marker }, changes: { body: { from: action === "edited" ? marker : "" } } } });

test("#2598: redundant PR CI completions coalesce before entering the publisher queue", () => {
  const doc = gatesYaml();
  assert.equal(doc.concurrency["cancel-in-progress"], false);
  assert.notEqual(doc.concurrency.queue, "max", "one runs and only the newest waits");
  const targetedNames = new Set(R.RETRY_WORKFLOWS.map((path) => /^name:\s*(.+)$/m.exec(readFileSync(join(root, path), "utf8"))[1].trim()));
  for (const name of doc.on.workflow_run.workflows.filter((name) => name !== "merge-gates probe")) {
    assert.ok(targetedNames.has(name), `${name} must refresh the same exact head and its groups`);
    assert.equal(drainKey(wakeRun({ name })), DRAIN_KEY, name);
  }
  const running = new Set(), pending = new Map();
  for (let update = 1; update <= 8; update++) for (let j = 1; j <= 14; j++) {
    const id = update * 100 + j, key = drainKey(wakeRun({ head_sha: update.toString(16).repeat(40) }, id));
    if (running.has(key)) pending.set(key, id);
    else running.add(key);
  }
  assert.equal(running.size + pending.size, 2, "112 CI completions of eight heads need one running and one waiting publisher");
  assert.equal(doc.jobs.gates.concurrency.queue, "max", "publishers remain serialized with queued lifecycle events");
});

test("#2638, #2737: ordinary wakes share one key and never replace independent work", () => {
  const unique = (github, inputs, admitted = true) => {
    for (const run_id of [1, 2]) assert.equal(drainKey({ ...github, run_id }, inputs), `merge-gates-run-${run_id}`, JSON.stringify([github.event, inputs]));
    assert.equal(admittedRun(github, inputs), admitted, JSON.stringify([github.event, inputs]));
  };
  const shared = (github, why) => assert.deepEqual([drainKey(github), admittedRun(github)], [DRAIN_KEY, true], why);
  const group = { event: "merge_group", head_branch: "gh-readonly-queue/main/pr-7-fixture" };
  const probe = { path: PROBE, name: "merge-gates probe" };
  shared(wakeRun(), "PR CI");
  shared(wakeRun({ conclusion: "cancelled", head_sha: OLD }), "a cancelled producer of another head");
  shared(wakeRun({ head_repository: { full_name: "fork/modelplan" } }), "fork CI");
  shared(wakeRun(group), "group CI");
  shared(wakeRun({ ...probe, event: "pull_request_review" }), "review");
  shared(wakeRun({ event: "workflow_dispatch", path: R.DATA_SYNC.repoChecks }), "branch CI");
  shared(wakeRun({ event: "workflow_dispatch", path: ".github/workflows/desktop.yml", head_branch: "main", display_title: `desktop PR GUI #7 @ ${H}` }), "PR GUI");
  for (const path of [PROBE, `${PROBE}@refs/heads/main`]) {
    shared(wakeRun({ ...probe, path }), "a PR event (#2823)");
    // The creation of a group keeps a run of its own.
    unique(wakeRun({ ...probe, ...group, path }));
  }
  // These start no job, so they must not replace a waiting run either.
  for (const over of [{ ...probe, conclusion: "skipped" }, { ...probe, ...group, conclusion: "skipped" }, { ...probe, event: "pull_request_review", conclusion: "skipped" },
    { conclusion: "skipped", display_title: "Ready-only CI deferred: draft PR (no ready proof)" }, { event: "schedule" }, { event: "push" },
    { event: "workflow_dispatch", path: R.DATA_SYNC.repoChecks, head_branch: "main" }, { event: "workflow_dispatch", head_branch: "gh-readonly-queue/main/x" },
    { event: "workflow_dispatch", head_repository: { full_name: "fork/modelplan" } }]) unique(wakeRun(over), {}, false);
  // A dispatch re-reads every head, and the schedule is the safety net.
  const dispatch = { event_name: "workflow_dispatch" };
  for (const inputs of [{}, { pr: "7" }, { sha: H }, { queue_head: H }, { group_sha: H }, { queue_recovery: "start" }, { wake: "1" }]) unique(dispatch, inputs);
  unique({ event_name: "schedule" });
  const markers = ["VERDICT", "REVIEWER:", "GLMREV", "DESIGN:", "Design-conformance review", "DESIGN (sonnet):", "DESIGN-ACCEPTED", "REVIEW-TIER:",
    "VERIFIED:", "EVIDENCE-DEFERRED:", "VISUAL-ACCEPT", "MAC-PIN-ALLOWED:", "codex-review-state", "ordinary text"];
  for (const login of ["guanbear", "chatgpt-codex-connector[bot]", "someone-else"])
    for (const pull_request of [{}, null]) for (const marker of markers) for (const action of ["created", "edited", "deleted"]) {
      const github = wakeComment(login, marker, { action, pull_request });
      const expected = pull_request && (login === "guanbear" && !["codex-review-state", "ordinary text", "DESIGN (sonnet):", "DESIGN-ACCEPTED"].includes(marker)
        || login === "chatgpt-codex-connector[bot]" && marker === "codex-review-state");
      if (expected) shared(github, `${login} ${marker} ${action}`);
      else unique(github, {}, false);
    }
});

test("#2425: ten wakes at one budget reset leave at most one running and one waiting recovery", async () => {
  const { main: wake } = await import("../merge-gates-wake.mjs");
  const reset = Date.parse("2026-12-23T15:30:41Z");
  // Every wake reads the run list before one of the others has dispatched. Each gate run noted the reset by its own clock.
  const dispatches = async (targets, n = 10) => {
    const out = [];
    await Promise.all(Array.from({ length: n }, (_, i) => wake({ RUN_ID: String(i + 1), GITHUB_REPOSITORY: R.REPO }, {
      event: { id: i + 1, path: ".github/workflows/merge-gates.yml", head_branch: "main", conclusion: "failure", run_attempt: 1, head_repository: { full_name: R.REPO } },
      now: () => reset, wait: async () => {}, gh: {
        get: async (path) => path.includes("/jobs?") ? { jobs: [{ id: 1, name: "gates (event)", conclusion: "failure" }] }
          : path.includes("/annotations") ? [{ message: `${RATE_WAKE_NOTICE} [${wakeNote(new Date(reset + (i % 4) - 1).toISOString(), targets)}]` }] : { workflow_runs: [] },
        post: async (_, { inputs }) => { out.push(inputs); } } })));
    return out;
  };
  // GitHub runs one of a key, keeps the newest waiting one and cancels the others.
  const slots = new Map();
  let run_id = 0;
  const arrive = (inputs) => {
    const key = drainKey({ event_name: "workflow_dispatch", run_id: ++run_id }, inputs);
    slots.set(key, Math.min(2, (slots.get(key) ?? 0) + 1));
    return key;
  };
  const sweeps = await dispatches([{ group_sha: H }]);
  assert.equal(sweeps.length, 10, "the check for an existing recovery cannot see the others");
  const [key, ...others] = new Set(sweeps.map(arrive));
  assert.deepEqual([key, others], ["merge-gates-recovery-2026-12-23T15:30:41.000Z", []]);
  assert.deepEqual([...slots.values()], [2], "one runs and one waits");
  // Recoveries that hand on the PR batch cannot be replaced by one that does not.
  const batches = new Set((await dispatches([{ batch: true }])).map(arrive));
  assert.deepEqual([...batches], [`${key}-with-pr-batch`]);
  assert.deepEqual([...slots.values()], [2, 2]);
  // Another reset, a recovery by hand, and a continuation, which alone names the groups that its sweep still owes.
  const start = { queue_recovery: "start", queue_reset: "2026-12-23T16:30:41.000Z" };
  assert.notEqual(arrive(start), key);
  for (const inputs of [{ queue_recovery: "start" }, { ...start, queue_recovery: H }, { ...start, queue_recovery: H, recover_pr: true }])
    assert.equal(arrive(inputs), `merge-gates-run-${run_id}`, JSON.stringify(inputs));
});

test("#2425: a run for a merge group whose queue branch is gone never asks for the publisher slot", () => {
  const { jobs } = gatesYaml();
  const called = parseWorkflowYaml(readFileSync(join(root, ".github/workflows/merge-gates-decide.yml"), "utf8")).doc;
  assert.equal(jobs.gates.needs, "decide");
  assert.equal(jobs.gates.concurrency.group, "merge-gates-publish");
  assert.equal(jobs.decide.concurrency, undefined);
  assert.equal(jobs.decide.uses, "./.github/workflows/merge-gates-decide.yml");
  assert.deepEqual(jobs.decide.permissions, called.permissions);
  assert.ok(Object.values(called.permissions).every((access) => access === "read"));
  assert.ok(Object.values(called.jobs).every((job) => !job.concurrency));
  const decides = (github, inputs) => Boolean(gatesExpr(jobs.decide.if, github, inputs));
  const starts = (github, inputs, gone, cancelled) => Boolean(gatesExpr(jobs.gates.if, github, inputs, gone, cancelled));
  const group = wakeRun({ event: "merge_group", head_branch: "gh-readonly-queue/main/pr-7-fixture" }), dispatch = { event_name: "workflow_dispatch" };
  for (const [github, inputs] of [[group, {}], [dispatch, { group_sha: H }]]) {
    assert.equal(decides(github, inputs), true);
    assert.equal(starts(github, inputs, "true"), false);
    // A check that failed or knows nothing has no output; the evaluator runs.
    for (const gone of ["", undefined, "false"]) assert.equal(starts(github, inputs, gone), true, String(gone));
    assert.equal(starts(github, inputs, "", true), false, "a cancelled run starts nothing");
  }
  // No other run takes a runner for the check. A recovery can name a group, but it sweeps the queue.
  for (const [github, inputs] of [[wakeRun()], [wakeRun({ path: PROBE, event: "merge_group" })], [dispatch, {}], [dispatch, { group_sha: H, queue_recovery: "start" }],
    [{ event_name: "schedule" }], [wakeComment("guanbear", "VERDICT")]]) {
    assert.equal(decides(github, inputs), false);
    assert.equal(starts(github, inputs), true);
  }
});

test("#2737: the concurrency key and the gates job admit an ordinary wake by the same text", () => {
  // The event matrix above cannot know a marker that is added later to only one of the two.
  const doc = gatesYaml(), text = (expr) => expr.replace(/\s+/g, " ").trim();
  const predicate = text(doc.concurrency.group).split(" && 'merge-gates-drain' || ")[0].replace(/^\$\{\{ /, "");
  assert.ok(predicate.length > 1000);
  assert.ok(text(doc.jobs.gates.if).startsWith(`\${{ (${predicate.replace(/\)$/, "")}`), "the first part of the job's if");
});

test("#2696: draft, close and hold after a success still withdraw it through their own lifecycle run", async () => {
  for (const change of [{ draft: true }, { state: "closed" }, { labels: [{ name: "hold" }] }]) {
    await gateReplay(async ({ replay, pulls, posts, headRun, refs, setRefs, first, group }) => {
      setRefs(refs.slice(0, 1));
      const probe = { ...headRun, path: PROBE };
      assert.equal((await replay(probe)).code, 0);
      assert.equal(posts.get(first), R.SUCCESS);
      Object.assign(pulls[0], change);
      const result = await replay(probe);
      assert.equal(result.code, 0, result.out);
      assert.deepEqual([posts.get(first), posts.get(group)], [R.PENDING, R.PENDING], JSON.stringify(change));
    });
  }
});

test("#2719: a success is withdrawn by the evaluation that posts it when the PR changes meanwhile", async () => {
  for (const change of [{ draft: true }, { state: "closed" }]) await gateReplay(async ({ replay, pulls, statuses, headRun, setRefs, setHoldWrite, first }) => {
    setRefs([]);
    const written = [];
    setHoldWrite((sha, status) => { if (!written.length) Object.assign(pulls[0], change); written.push(status.state); });
    const result = await replay(headRun);
    assert.equal(result.code, 0, result.out);
    assert.deepEqual(written, [R.SUCCESS, R.PENDING], JSON.stringify(change));
    assert.equal(statuses.get(first).state, R.PENDING);
  });
});

test("#2719: a wake of a group that left the queue ends without a status", async () => {
  await gateReplay(async ({ replay, headRun, posts, group, refs, setRefs, intercept }) => {
    setRefs([]);
    const wr = { ...headRun, event: "merge_group", head_sha: group, head_branch: refs[0].ref.slice("refs/heads/".length) };
    const queue = mergeQueue({ state: "AWAITING_CHECKS", headCommit: { oid: OLD }, pullRequest: { number: 8 } });
    intercept((path) => (path === "/graphql" ? queue : undefined));
    const result = await replay(wr);
    assert.equal(result.code, 0, result.out);
    assert.match(result.out, /no longer in the merge queue/);
    assert.equal(posts.size, 0);
  });
});

for (const competingPublisher of [false, true, "success"]) {
  test(`#2598: blocking verdict during last release read (competing publisher: ${competingPublisher})`, async () => {
    await gateReplay(async ({ replay, statuses, first, headRun, intercept, setRefs, setReleases }) => {
      setRefs([]);
      const comments = [{ ...comment(v("merge", first)), created_at: "2026-11-04T00:00:00Z" }];
      const published = [];
      let releaseReads = 0;
      const set = statuses.set.bind(statuses);
      statuses.set = (sha, status) => { if (sha === first) published.push(status.state); return set(sha, status); };
      setReleases(() => {
        if (++releaseReads === 3) {
          comments.push({ ...comment(v("block", first, "macrevb")), created_at: "2026-11-05T00:00:00Z" });
          if (competingPublisher) statuses.set(first, { context: R.CONTEXT, state: competingPublisher === "success" ? R.SUCCESS : R.FAILURE, id: 999 });
        }
        return releasedBy();
      });
      intercept((path) => {
        if (path === "/issues/7/comments") return comments;
        if (path === `/commits/${first}/status`) return { statuses: [statuses.get(first)].filter(Boolean) };
      });
      const result = await replay({ ...headRun, path: ".github/workflows/merge-gates-probe.yml" });
      assert.equal(result.code, 0, result.out);
      assert.ok(releaseReads >= 3);
      assert.ok(!(competingPublisher === "success" ? published.slice(1) : published).includes(R.SUCCESS), JSON.stringify({ competingPublisher, published, out: result.out }));
      if (competingPublisher === true) assert.equal(statuses.get(first).state, R.FAILURE);
      else assert.equal(statuses.get(first).state, R.PENDING);
    });
  });
}

test("#2598: reopening a closed head after exhausted API budget evaluates its current reviews", async () => {
  await gateReplay(async ({ replay, pulls, statuses, first, headRun, intercept, setRefs, setReleases, evaluationFile }) => {
    setRefs([]);
    let limited = false, blocked = false;
    intercept((path) => {
      if (path === `/commits/${first}/pulls` && limited) return "rate limit";
      if (path === `/commits/${first}/status`) return { statuses: [statuses.get(first)].filter(Boolean) };
      if (path === "/issues/7/comments" && blocked) return [comment(v("block", first))];
    });
    const go = () => replay({ ...headRun, path: ".github/workflows/merge-gates-probe.yml" }, "workflow_run", undefined, evaluationFile);
    assert.equal((await go()).code, 0);
    assert.equal(statuses.get(first).state, R.SUCCESS);
    pulls[0].state = "closed";
    limited = true;
    assert.equal((await go()).code, 1);
    assert.equal(statuses.get(first).state, R.SUCCESS, "close could not invalidate during rate limit");
    limited = false;
    blocked = true;
    pulls[0].state = "open";
    setReleases(() => ({ nodes: [{ __typename: "ReopenedEvent", id: "REL_REOPEN" }], pageInfo: { hasPreviousPage: false } }));
    const reopened = await go();
    assert.equal(reopened.code, 0, reopened.out);
    assert.equal(statuses.get(first).state, R.FAILURE, reopened.out);
  });
});

const mergeQueue = (...nodes) => ({ data: { repository: { mergeQueue: { entries: { nodes } } } } });
const groupWakes = ({ headRun, refs, group }) => [
  [headRun, "workflow_dispatch", { group_sha: group }],
  [{ ...headRun, event: "merge_group", head_sha: group, head_branch: refs[0].ref.slice("refs/heads/".length) }, "workflow_run"],
];

test("#2641 audit: a group wake below the admission threshold spends no request", async () => {
  await gateReplay(async (fx) => {
    const { replay, posts, requests, intercept, setRefs, refs, group } = fx;
    let remaining = 199;
    const reset = Math.ceil(Date.now() / 1000) + 600;
    intercept((path) => (path === "/rate_limit" ? { resources: { core: { remaining, reset } } } : undefined));
    for (const listed of [refs, [refs[1]]]) {
      setRefs(listed);
      for (const wakeUp of groupWakes(fx)) {
        const result = await replay(...wakeUp);
        assert.deepEqual(requests.filter((path) => path !== "/graphql"), ["/rate_limit"], "GitHub does not count this read");
        assert.ok(requests.length <= 2, "the open PRs, from the GraphQL budget");
        assert.equal(result.code, 1, result.out);
        assert.match(result.out, new RegExp(`wake=[^\\s\\]]*${group}`), "the wake is handed on, not lost");
        assert.equal(posts.size, 0);
      }
    }
    remaining = 200;
    setRefs(refs);
    const admitted = await replay(...groupWakes(fx)[0]);
    assert.equal(admitted.code, 0, admitted.out);
    assert.equal(posts.get(group), R.SUCCESS);
  });
});

test("#2641 audit: a group whose queue ref is missing for a moment is left to the next run", async () => {
  await headGroupReplay(async (fx) => {
    const { state, go, posts, statuses, group, refs, setRefs } = fx;
    const own = { position: 1, state: "AWAITING_CHECKS", pullRequest: { number: R.queuePrOf(refs[0].ref) } };
    const other = { position: 2, state: "AWAITING_CHECKS", headCommit: { oid: "e".repeat(40) }, pullRequest: { number: 99 } };
    const answers = {
      "still queued": mergeQueue({ ...own, headCommit: { oid: group } }, other),
      "entry without a commit": mergeQueue({ ...own, headCommit: null }, other),
      "list possibly cut": mergeQueue(...Array(100).fill(other)),
      "queue not named": { data: { repository: { mergeQueue: null } } },
      "read refused": { errors: [{ message: "Resource not accessible by integration" }] },
    };
    let id = 2000;
    for (const [why, answer] of Object.entries(answers)) for (const wakeUp of groupWakes(fx)) {
      statuses.clear();
      statuses.set(group, { context: R.CONTEXT, state: R.PENDING, id: 1, description: "group waiting" });
      state.override = (path) => (path === "/graphql" ? answer : undefined);
      setRefs([]);
      const missing = await go(id++, 1, wakeUp);
      assert.equal(missing.code, 0, missing.out);
      assert.doesNotMatch(missing.out, /no longer in the merge queue/, why);
      assert.match(missing.out, /left to the next run/, why);
      assert.equal(posts.size, 0, `${why}: the gate stays pending`);
      state.override = null;
      setRefs(refs);
      const next = await go(id++, 2, uniqueKeyRuns(fx)["branch CI"]);
      assert.equal(next.code, 0, next.out);
      assert.equal(posts.get(group), R.SUCCESS, `${why}: ${next.out}`);
    }
  });
});

test("#2638: a wake of a merged or dequeued group ends without evaluating it", async () => {
  await gateReplay(async ({ replay, posts, requests, setRefs, refs, group, descendant, headRun, dir, intercept }) => {
    const queue = mergeQueue({ position: 1, state: "AWAITING_CHECKS", headCommit: { oid: descendant }, pullRequest: { number: 8 } },
      { position: 2, state: "QUEUED", headCommit: null, pullRequest: { number: 9 } });
    // The group's ref is gone; the group stacked on it is still queued and has wakes of its own.
    setRefs([refs[1]]);
    const refsPath = "/git/matching-refs/heads/gh-readonly-queue/main/", runsPath = "/actions/workflows/merge-gates.yml/runs";
    // The group's own wake is an ordinary one: it reads the list of waiting wakes and serves the head group first.
    intercept((path, query) => evaluatedGroup(path, query, descendant) ?? (path === "/graphql" ? queue : undefined));
    for (const [wr, name, inputs] of [
      [headRun, "workflow_dispatch", { group_sha: group }],
      [{ ...headRun, event: "merge_group", head_sha: group, head_branch: refs[0].ref.slice("refs/heads/".length) }, "workflow_run"],
    ]) {
      const result = await replay(wr, name, inputs);
      assert.equal(result.code, 0, result.out);
      assert.match(result.out, /no longer in the merge queue/);
      assert.deepEqual([...posts], []);
      const own = name === "workflow_run" ? requests.slice(requests.lastIndexOf(refsPath)) : requests.slice(1);
      assert.deepEqual(own, [refsPath, "/graphql"]);
      assert.equal(requests[0], "/rate_limit");
      if (name === "workflow_run") assert.deepEqual(requests.slice(1, 3), [runsPath, runsPath]);
    }
    // A creation probe that waited until its group had merged ends too (before the merge it must evaluate: macrev2-1941-1).
    G.git(dir, ["update-ref", "refs/heads/main", group]);
    const late = await replay({ ...headRun, event: "merge_group", head_sha: group, pull_requests: [],
      path: ".github/workflows/merge-gates-probe.yml", head_branch: refs[0].ref.slice("refs/heads/".length) });
    assert.equal(late.code, 0, late.out);
    assert.match(late.out, /no longer in the merge queue/);
    assert.deepEqual([...posts], []);
  });
});

test("#2638: the creation probe survives later wakes of a group the ref listing does not show yet", async () => {
  await gateReplay(async ({ replay, posts, headRun, setRefs, refs, group }) => {
    setRefs([]);
    const completion = { ...headRun, event: "merge_group", status: "completed", head_sha: group, pull_requests: [],
      head_repository: { full_name: R.REPO }, head_branch: refs[0].ref.slice("refs/heads/".length) };
    const probe = { ...completion, id: 99, name: "merge-gates probe", path: ".github/workflows/merge-gates-probe.yml" };
    // One run holds a key, one waits; a newer arrival replaces the waiting one.
    const slots = new Map();
    for (const wr of [completion, probe, { ...completion, id: 100 }]) {
      const slot = drainKey({ event_name: "workflow_run", run_id: wr.id, event: { workflow_run: wr } });
      const [running, waiting] = slots.get(slot) ?? [];
      slots.set(slot, running ? [running, wr] : [wr, waiting]);
    }
    const states = [];
    for (const wr of [...slots.values()].flat().filter(Boolean)) {
      const result = await replay(wr);
      assert.equal(result.code, 0, result.out);
      states.push(...posts);
    }
    assert.deepEqual(states, [[group, "success"]]);
  });
});

// GitHub as an evaluator sees it: commit statuses with their times, the gate jobs' start times, and the group's own CI runs.
// Unless a test sets state.pending, no pending wake is listed, as when GitHub rejects the wakes beyond 100 pending jobs.
const headGroupReplay = (check, options) => gateReplay(async (fx) => {
  const now = Date.now(), iso = (minutes) => new Date(now + minutes * 60_000).toISOString();
  const state = { evidenceAt: 0, started: new Map(), override: null, pending: [] };
  const statusAt = new Map();
  fx.intercept(async (path, query, req) => {
    const injected = await state.override?.(path, query, req);
    if (injected !== undefined) return injected;
    if (path === "/actions/workflows/merge-gates.yml/runs") return { workflow_runs: query.get("status") === "pending"
      ? state.pending.map((sha) => ({ display_title: `merge-gates group ${sha}`, status: "pending", created_at: iso(state.evidenceAt) })) : [] };
    if (path === "/actions/runs" && query.get("event") === "merge_group") return { workflow_runs: [
      { event: "merge_group", status: "completed", updated_at: iso(state.evidenceAt) }, { event: "merge_group", status: "in_progress", updated_at: iso(1e6) }] };
    const run = Number(/^\/actions\/runs\/(\d+)\/jobs$/.exec(path)?.[1]);
    if (state.started.has(run)) return { jobs: state.started.get(run).map((at) => ({ name: "gates (event)", started_at: iso(at) })) };
    const sha = /^\/commits\/([0-9a-f]{40})\/status$/.exec(path)?.[1];
    if (sha && fx.statuses.has(sha)) return { statuses: [{ created_at: statusAt.get(sha) ?? iso(0), ...fx.statuses.get(sha) }] };
  });
  // One queued run gets the publisher slot at a minute; its number identifies it in the statuses it writes.
  const go = async (id, at, [wr, name, inputs, extra]) => {
    state.started.set(id, [at]);
    const result = await fx.replay(wr, name, inputs, undefined, { GITHUB_RUN_ID: String(id), ...extra });
    for (const sha of fx.posts.keys()) statusAt.set(sha, iso(at));
    return result;
  };
  await check({ ...fx, state, go });
}, options);
const uniqueKeyRuns = ({ headRun, first }) => ({
  "manual dispatch": [headRun, "workflow_dispatch", { pr: "7" }],
  "wake handoff": [headRun, "workflow_dispatch", { wake: "1" }],
  "queue head dispatch": [headRun, "workflow_dispatch", { queue_head: first }],
  "scheduled sweep": [headRun, "schedule", undefined, { GATE_SCHEDULE_MODE: "sweep" }],
  "scheduled PR batch": [headRun, "schedule", undefined, { GATE_SCHEDULE_MODE: "pr" }],
  "lifecycle probe": [{ ...headRun, path: ".github/workflows/merge-gates-probe.yml" }, "workflow_run"],
  "branch CI": [{ ...headRun, event: "workflow_dispatch", pull_requests: [] }, "workflow_run"],
  "comment batch": [headRun, "issue_comment"],
});
const evaluations = (out, sha) => out.split(`{"queueCommit":"${sha}"`).length - 1;

test("#2652: the head group waits behind at most one batch, also when GitHub rejected its wakes", async () => {
  await headGroupReplay(async ({ go, headRun, first, pulls, unrelated, refs, setRefs, state, posts, requests }) => {
    setRefs([refs[2]]);
    const queued = Object.entries(uniqueKeyRuns({ headRun, first }));
    // Whichever kind is next after the run in progress, it evaluates the head group: before its own heads if it is a batch.
    let id = 1000;
    for (const [kind, event] of queued) {
      state.evidenceAt = id + 0.5; // while the previous run is in progress
      const result = await go(++id, id, event);
      assert.equal(result.code, 0, `${kind}: ${result.out}`);
      if (kind === "scheduled sweep") assert.equal(evaluations(result.out, unrelated), 2, "one evaluation and its settling read");
      else assert.equal(posts.get(unrelated), R.SUCCESS, `${kind} left the head group behind it: ${result.out}`);
      if (["lifecycle probe", "queue head dispatch"].includes(kind)) continue;
      const group = requests.indexOf(`/commits/${unrelated}/status`), head = requests.indexOf(`/commits/${pulls[0].head.sha}/status`);
      assert.ok(group >= 0 && (head < 0 || group < head), `${kind} serves the group before its own heads`);
    }
    // One completion with all of them queued ahead of its wake: the first run serves it, the others see that.
    state.evidenceAt = 2000;
    const served = [];
    for (const [i, [kind, event]] of queued.entries()) {
      const result = await go(2001 + i, 2001 + i, event);
      assert.equal(result.code, 0, `${kind}: ${result.out}`);
      if (/"headGroup"/.test(result.out)) served.push(kind);
    }
    assert.deepEqual(served, [queued[0][0]]);
    // The group's own wake is neither lost nor weakened: at its turn it evaluates the group again.
    const own = await go(3000, 3000, [{ ...headRun, event: "merge_group", head_sha: unrelated, head_branch: refs[2].ref.slice("refs/heads/".length) }]);
    assert.equal(own.code, 0, own.out);
    assert.match(own.out, new RegExp(`"sha":"${unrelated}","group":\\[9\\].*"state":"success"`));
  });
});

test("#2652: the head group is served again only for CI newer than the evaluation that served it", async () => {
  await headGroupReplay(async ({ go, headRun, first, unrelated, refs, setRefs, state, posts, statuses }) => {
    setRefs([refs[2]]);
    const batch = uniqueKeyRuns({ headRun, first })["manual dispatch"];
    const serves = async (id, at, expected, why) => {
      const result = await go(id, at, batch);
      assert.equal(result.code, 0, result.out);
      assert.equal(posts.has(unrelated), expected, why);
      if (expected) assert.match(statuses.get(unrelated).target_url, new RegExp(`/actions/runs/${id}(?:#|$)`));
    };
    state.evidenceAt = 1;
    await serves(1010, 2, true, "never evaluated");
    state.evidenceAt = 5;
    await serves(1011, 6, true, "the same result is written again, so later runs see that it was served");
    await serves(1012, 7, false, "already served");
    // A status by a run that started before the completion may rest on older reads; a schedule has two jobs.
    state.started.set(1011, [4]);
    await serves(1013, 8, true, "started too early");
    state.started.set(1013, [4, 9]);
    await serves(1014, 9, true, "either job may have written it");
    // Evidence that moved while the status was written leaves a pending that no evaluation decided.
    statuses.get(unrelated).description = "PR eligibility, release or review evidence changed during publication";
    await serves(1015, 10, true, "undecided");
  });
});

// #2737: GitHub's run list as the drain reads it. state.wakes: the runs that wait, each { id, title, at (minutes ago), ... }.
const W = await import("../merge-gates/waiting.mjs");
// Runs whose end is not set ended 10 s after their creation. Each go() is itself a run: it is listed with its result, and its notices
// are the annotations of its job. state.annotations replaces them.
const drainReplay = (check, options) => gateReplay(async (fx) => {
  const state = { wakes: [], drains: [], list: undefined, override: undefined, annotations: undefined, comments: {} };
  const iso = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
  const listed = ({ title, at = 1, ended = at - 1 / 6, status = "cancelled", event = "workflow_run", ...run }) => ({ event, display_title: title,
    run_attempt: 1, created_at: iso(at), updated_at: iso(ended), status: "completed", conclusion: status, ...run });
  fx.intercept((path, query, req) => {
    const injected = state.override?.(path, query, req);
    if (injected !== undefined) return injected;
    if (path === "/actions/workflows/merge-gates.yml/runs" && ["cancelled", "failure", "timed_out", "success"].includes(query.get("status"))) {
      if (state.list !== undefined && query.get("status") !== "success") return state.list;
      assert.equal(query.get("branch"), "main");
      const [from, to] = (query.get("created") ?? "").replace(/^>=/, "").split("..").map((time) => Date.parse(time));
      return { workflow_runs: [...state.wakes.map(listed), ...state.drains].filter((run) => run.conclusion === query.get("status")
        && !(Date.parse(run.created_at) < from) && !(Date.parse(run.created_at) > to)) };
    }
    const [, kind, id] = /^\/(actions\/runs|check-runs)\/(\d+)\/(?:attempts\/1\/jobs|annotations)$/.exec(path) ?? [];
    const drain = state.drains.find((run) => run.id === Number(id));
    if (drain && kind === "actions/runs") return { jobs: [{ id: drain.id, name: "gates (event)", run_attempt: 1, status: "completed", conclusion: drain.conclusion }] };
    if (drain) return state.annotations === undefined ? drain.notices : state.annotations;
    const number = /^\/issues\/(\d+)\/comments$/.exec(path)?.[1];
    if (number && state.comments[number]) return state.comments[number];
    const sha = /^\/commits\/([0-9a-f]{40})\/status$/.exec(path)?.[1];
    if (sha && fx.statuses.has(sha)) return { statuses: [fx.statuses.get(sha)] };
  });
  // One publisher run. By default a trusted comment on PR 7 wakes it. There is no cache, as in an event run.
  const go = async (id, { wr = fx.headRun, name = "issue_comment", env, number = 7 } = {}) => {
    const title = name === "issue_comment" ? `merge-gates PR #${number}` : wakeTitle(wakeRun(wr));
    const result = await fx.replay(wr, name, undefined, undefined, { GITHUB_RUN_ID: String(id), ...env }, number);
    const notices = [...result.out.matchAll(/^::notice title=([^:]*)::(.*)$/gm)].map(([, title, message]) => ({ title, message, annotation_level: "notice" }));
    state.drains.push({ ...listed({ id, title, at: 0, ended: 0, event: name }), conclusion: result.code ? "failure" : "success", notices });
    return { ...result, notice: notices.find((notice) => notice.title === W.PROGRESS_TITLE)?.message };
  };
  await check({ ...fx, state, go, iso });
}, options);
const wakeTitle = (github) => gatesExpr(gatesYaml()["run-name"], github);
const block = (sha) => [{ ...comment(v("block", sha)), created_at: "2026-11-05T00:00:00Z" }];

test("#2737: the run name of every ordinary wake holds the subject that the drain reads", () => {
  const branch = "gh-readonly-queue/main/pr-7-fixture";
  for (const [github, subject] of [
    [wakeComment("guanbear", "VERDICT", { number: 1234 }), { pr: 1234 }], [wakeRun(), { head: H }],
    [wakeRun({ path: R.DATA_SYNC.repoChecks }), { head: H }], [wakeRun({ event: "pull_request_review", path: PROBE }), { head: H }],
    [wakeRun({ event: "workflow_dispatch", path: R.DATA_SYNC.repoChecks }), { head: H }],
    [wakeRun({ event: "merge_group", head_branch: branch }), { group: H, branch }],
    [wakeRun({ event: "workflow_dispatch", path: ".github/workflows/desktop.yml", head_branch: "main", display_title: `desktop PR GUI #7 @ ${OLD}` }), { pr: 7 }],
  ]) {
    assert.equal(drainKey(github), DRAIN_KEY);
    assert.deepEqual(W.subjectOf(wakeTitle(github)), subject, wakeTitle(github));
  }
  assert.deepEqual(W.subjectOf(wakeTitle(wakeRun({ path: PROBE }))), { head: H, lifecycle: true });
  for (const title of ["merge-gates batch", "merge-gates", "merge-gates PR #0", "merge-gates PR #7x", `merge-gates PR head ${H.slice(1)}`, `x merge-gates group ${H}`, "", null, undefined])
    assert.equal(W.subjectOf(title), null, String(title));
});

test("#2737: a hostile title cannot make a replaced wake mean another subject than the run itself serves", async () => {
  const gui = `desktop PR GUI #8 @ ${OLD}`, desktop = ".github/workflows/desktop.yml";
  const dispatch = (over) => wakeRun({ event: "workflow_dispatch", ...over });
  const titles = [gui, `${gui} lifecycle`, `${gui}0`, ` ${gui}`, `desktop PR GUI #08 @ ${OLD}`, "desktop PR GUI #8", `desktop PR GUI #8 @ ${OLD.toUpperCase().replace(/^./, "A")}`,
    "lifecycle", `x lifecycle`, `merge-gates PR #8`, `merge-gates group ${OLD} gh-readonly-queue/main/pr-8-x`, ""];
  for (const display_title of titles) {
    for (const path of [desktop, `${desktop}@refs/heads/main`])
      assert.deepEqual(W.subjectOf(wakeTitle(dispatch({ path, display_title }))), display_title === gui ? { pr: 8 } : { head: H }, `${path} ${display_title}`);
    for (const [event, path] of [["workflow_dispatch", R.DATA_SYNC.repoChecks], ["workflow_dispatch", `${desktop}.yml`], ["pull_request", desktop], ["pull_request_review", PROBE]])
      assert.deepEqual(W.subjectOf(wakeTitle(dispatch({ event, path, display_title }))), { head: H }, `${event} ${path} ${display_title}`);
  }
  assert.deepEqual([dispatch({ path: desktop, display_title: `${gui} lifecycle` }), wakeRun({ path: PROBE })].map((run) => W.subjectOf(wakeTitle(run)).lifecycle), [undefined, true]);
  // The evaluator serves its own run by the same rule: a branch dispatch by its head, a PR GUI run by its PR.
  await drainReplay(async ({ go, state, posts, statuses, headRun, setRefs, first, second, other }) => {
    setRefs([]);
    for (const [path, title, sha] of [[R.DATA_SYNC.repoChecks, gui, first], [desktop, `${gui}0`, first], [desktop, gui, second]]) {
      const wr = { ...headRun, event: "workflow_dispatch", path, display_title: title, pull_requests: [], head_repository: { full_name: R.REPO } };
      state.wakes = [];
      const own = await go(200, { name: "workflow_run", wr });
      assert.equal(own.code, 0, own.out);
      assert.deepEqual([...posts.keys()], [sha], `${path} ${title}`);
      // The same run when a comment on PR 9 replaced it.
      statuses.clear();
      state.wakes = [{ id: 1, title: wakeTitle(dispatch(wr)) }];
      state.drains = [];
      const later = await go(201, { number: 9 });
      assert.equal(later.code, 0, later.out);
      assert.deepEqual([...posts.keys()], [sha, other], `${path} ${title}, replaced`);
      state.drains = [];
      statuses.clear();
    }
  });
});

// #2526, option A: the designer's comment is an ordinary pull request subject of the drain. A newer wake may replace its run,
// so the drain reads the designer's comments of every pull request it serves.
const designed = (sha, decision = "pass") => comment(`Design-conformance review\nDESIGN: ${decision} @ ${sha}\nEVIDENCE: capture/123`);
// PR 7 changes official art; it, its group and the group stacked on it are green, and their CI does not change after that.
const greenDesign = ({ state, statuses, pulls, setRefs, refs, base, first, second, group, descendant, setCompiled }) => {
  setCompiled(first);
  setRefs(refs.slice(0, 2));
  const at = new Date().toISOString();
  for (const sha of [first, second, group, descendant]) statuses.set(sha, { context: R.CONTEXT, state: R.SUCCESS, id: 1, created_at: at,
    target_url: "https://github.com/modelplan/modelplan/actions/runs/77" });
  state.override = (path, query) => path === `/compare/${base}...${first}` ? { files: [file("desktop/official-visuals/dock/a.svg")] }
    : path === "/actions/runs/77/jobs" ? { jobs: [{ name: "gates (event)", started_at: at }] }
      : path === "/actions/runs" && query.get("event") === "merge_group" ? { workflow_runs: [] } : undefined;
  const written = [], set = statuses.set;
  statuses.set = (sha, value) => { written.push([sha, value.state]); return set.call(statuses, sha, value); };
  return written;
};

test("#2526: a replaced designer wake is served by an unrelated one, which withdraws the PR and its groups first", async () => {
  for (const [why, left] of [["deleted", () => []], ["edited away", () => [comment("withdrawn")]], ["FAIL", (sha) => [designed(sha, "fail")]]]) {
    await drainReplay(async (fx) => {
      const { go, state, posts, headRun, first, second, group, descendant } = fx;
      const written = greenDesign(fx);
      state.comments[7] = left(first);
      state.wakes = [{ id: 1, title: "merge-gates PR #7", event: "issue_comment" }];
      const result = await go(99, { name: "workflow_run", wr: { ...headRun, head_sha: second }, env: { DESIGN_VERDICT_MODE: "enforce" } });
      assert.equal(result.code, 0, result.out);
      assert.deepEqual(written[0], [first, R.PENDING], `${why}: the head goes first\n${result.out}`);
      assert.deepEqual(written.slice(1, 3).sort(), [[group, R.PENDING], [descendant, R.PENDING]].sort(), `${why}: then its groups, before any evaluation`);
      assert.deepEqual([first, group, descendant].map((sha) => posts.get(sha)), [R.FAILURE, R.FAILURE, R.FAILURE], `${why}\n${result.out}`);
    });
  }
});

test("#2526: an unrelated wake leaves a pass that still stands, and shadow mode withdraws nothing", async () => {
  for (const [mode, comments] of [["enforce", (sha) => [designed(sha)]], ["shadow", () => []]]) {
    await drainReplay(async (fx) => {
      const { go, state, headRun, first, second, group } = fx;
      const written = greenDesign(fx);
      state.comments[7] = comments(first);
      state.wakes = [{ id: 1, title: "merge-gates PR #7", event: "issue_comment" }];
      const result = await go(99, { name: "workflow_run", wr: { ...headRun, head_sha: second }, env: { DESIGN_VERDICT_MODE: mode } });
      assert.equal(result.code, 0, result.out);
      assert.deepEqual(written.filter(([sha, to]) => [first, group].includes(sha) && to !== R.SUCCESS), [], `${mode}\n${result.out}`);
    });
  }
});

for (const [title, incomplete] of [
  ["#2526: below the request reserve a withdrawn designer pass still takes the PR and its groups", false],
  ["#2937: an incomplete comment list withdraws the visible design pass before evaluation", true],
]) {
  test(title, async () => {
    await drainReplay(async (fx) => {
      const { go, state, posts, requests, headRun, first, second, group, descendant } = fx;
      greenDesign(fx);
      const override = state.override;
      const page = (query) => Number(query.get("page") ?? 1);
      if (incomplete) fx.setHasNextPage((path, query) => path === "/issues/7/comments" && page(query) <= 30);
      state.override = (path, query) => {
        if (path === "/rate_limit") return { resources: { core: { remaining: 199, reset: Math.ceil(Date.now() / 1000) + 600 } } };
        if (path !== "/issues/7/comments") return override(path, query);
        if (!incomplete) return [];
        if (page(query) === 31) return [designed(first, "fail")];
        const comments = Array(100).fill(comment("discussion"));
        if (page(query) === 1) comments[0] = designed(first);
        return comments;
      };
      state.wakes = [{ id: 1, title: "merge-gates PR #7", event: "issue_comment" }];
      const result = await go(99, { name: "workflow_run", wr: { ...headRun, head_sha: second }, env: { DESIGN_VERDICT_MODE: "enforce" } });
      assert.notEqual(result.code, 0);
      assert.ok(!requests.includes("/actions/workflows/merge-gates.yml/runs"), "the waiting wakes are not listed below the reserve");
      assert.deepEqual([first, group, descendant].map((sha) => posts.get(sha)), [R.PENDING, R.PENDING, R.PENDING], result.out);
    });
  });
}

test("#2737: a verdict comment that blocks a queued PR withdraws the PR and its groups", async () => {
  for (const replaced of [false, true]) await drainReplay(async ({ go, state, statuses, posts, setRefs, refs, first, second, group, descendant, headRun }) => {
    setRefs(refs.slice(0, 2));
    // PR 7, its group and the group stacked on it are green. The groups' CI does not change after that.
    const at = new Date().toISOString();
    for (const sha of [first, second, group, descendant]) statuses.set(sha, { context: R.CONTEXT, state: R.SUCCESS, id: 1, created_at: at,
      target_url: "https://github.com/modelplan/modelplan/actions/runs/77" });
    state.override = (path, query) => path === "/actions/runs/77/jobs" ? { jobs: [{ name: "gates (event)", started_at: at }] }
      : path === "/actions/runs" && query.get("event") === "merge_group" ? { workflow_runs: [] } : undefined;
    state.comments[7] = block(first);
    if (replaced) state.wakes = [{ id: 1, title: "merge-gates PR #7", event: "issue_comment" }];
    const result = await go(99, replaced ? { name: "workflow_run", wr: { ...headRun, head_sha: second } } : {});
    assert.equal(result.code, 0, result.out);
    assert.doesNotMatch(result.out, /"headGroup":/, "nothing but the comment asks for the group");
    assert.deepEqual([first, group, descendant].map((sha) => posts.get(sha)), [R.FAILURE, R.FAILURE, R.FAILURE], result.out);
  });
});

test("#2737: a drain evaluates each group once, and again only after a cut serving or a withdrawal", async () => {
  // With an earlier release, every member evaluation also checks which release its groups' statuses cover.
  for (const earlier of [[], ["REL_1"]]) await drainReplay(async ({ go, state, statuses, posts, requests, headRun, setRefs, refs, first, second, group, descendant, setReleases }) => {
    setRefs(refs.slice(0, 2));
    setReleases(() => releasedBy(...earlier));
    const member = { name: "workflow_run", wr: headRun }, once = 2; // one evaluation and its settling read
    const branch = (i) => refs[i].ref.slice("refs/heads/".length);
    const fresh = () => { statuses.clear(); state.drains = []; };
    // Every evaluation of a group reads its own check runs once; the group stacked on it does not.
    const counts = () => [group, descendant].map((sha) => requests.filter((path) => path === `/commits/${sha}/check-runs`).length);
    // A stack in one evaluation shares its reads, and a green on shared reads is confirmed on its own (macrevb-1510-1).
    const confirmed = once + 1;
    for (const [wakes, stacked] of [[[], once], [[`merge-gates PR head ${second}`, "merge-gates PR #7"], once],
      [[`merge-gates group ${descendant} ${branch(1)}`, `merge-gates group ${group} ${branch(0)}`], confirmed]]) {
      fresh();
      state.wakes = wakes.map((title, i) => ({ id: i + 1, title, at: 9 - i }));
      const result = await go(99, member);
      assert.equal(result.code, 0, result.out);
      assert.deepEqual(counts(), [once, stacked], `${wakes}`);
      assert.deepEqual([posts.get(group), posts.get(descendant)], [R.SUCCESS, R.SUCCESS]);
      assert.equal(/#release-.*7-REL_1/.test(statuses.get(group).target_url), earlier.length > 0, "the status names the release");
    }
    // Serving that its limit cut is no evaluation: the member's own refresh follows.
    fresh();
    state.wakes = [];
    const cut = await go(100, { ...member, env: { GATE_SERVE_MS: "1" } });
    assert.match(cut.out, /head group serving stopped/);
    assert.equal(posts.get(group), R.SUCCESS, cut.out);
    // PR 7 is blocked after its groups were evaluated and before the PR itself is.
    fresh();
    let blocked = false;
    state.override = (path) => {
      if (path === `/commits/${first}/status` && counts()[1] === once && !blocked) { blocked = true; state.comments[7] = block(first); }
    };
    const withdrawn = await go(101, member);
    assert.ok(blocked);
    assert.deepEqual([first, group, descendant].map((sha) => statuses.get(sha)?.state), [R.FAILURE, R.FAILURE, R.FAILURE], withdrawn.out);
    assert.deepEqual(counts(), [2 * once, 2 * once]);
  });
});

test("#2737: one run serves every replaced wake, oldest first and each subject once", async () => {
  await drainReplay(async ({ go, state, posts, requests, setRefs, refs, group, unrelated, second, other, first, base }) => {
    setRefs([]);
    state.wakes = [
      { id: 1, title: `merge-gates PR head ${other}`, at: 30 }, { id: 2, title: "merge-gates PR #8", at: 40, event: "issue_comment" },
      { id: 3, title: `merge-gates PR head ${second}`, at: 5 }, { id: 4, title: "merge-gates PR #8", at: 4, status: "failure" },
      { id: 5, title: `merge-gates PR head ${second} lifecycle`, at: 35 },
      // Not ordinary wakes, or too old for the record (the schedule has served them).
      { id: 6, title: "merge-gates recovery x", event: "workflow_dispatch", at: 50 },
      { id: 7, title: "merge-gates batch", event: "schedule", at: 50, status: "failure" }, { id: 8, title: "merge-gates batch", at: 121 },
    ];
    const drained = await go(99);
    assert.equal(drained.code, 0, drained.out);
    assert.deepEqual([...posts], [[second, R.SUCCESS], [other, R.SUCCESS], [first, R.SUCCESS]]);
    for (const sha of [first, second, other]) assert.equal(requests.filter((path) => path === `/compare/${base}...${sha}`).length, 1, "one evaluation per subject");
    // The next run finds the same list and has only its own wake left; nothing makes it look at the other PRs.
    const next = await go(100);
    assert.equal(next.code, 0, next.out);
    assert.ok(!requests.some((path) => /^\/(?:pulls|issues)\/[89]\b/.test(path)), "no full evaluation");
    // Groups: the head of the queue goes first, whatever its age; a group that left ends without a status.
    setRefs([refs[0], refs[2]]);
    const gone = "e".repeat(40), title = (sha, ref) => `merge-gates group ${sha} ${ref.slice("refs/heads/".length)}`;
    state.wakes = [{ id: 11, title: "merge-gates PR #8", at: 9, ended: 0 }, { id: 12, title: title(unrelated, refs[2].ref), at: 8, ended: 0 },
      { id: 13, title: title(gone, "refs/heads/gh-readonly-queue/main/pr-55-x"), at: 7, ended: 0 }, { id: 14, title: title(group, refs[0].ref), at: 6, ended: 0 }];
    state.override = (path) => (path === "/graphql" && requests.at(-2)?.startsWith("/git/matching-refs") ? mergeQueue({ state: "AWAITING_CHECKS", headCommit: { oid: group }, pullRequest: { number: 7 } },
      { state: "AWAITING_CHECKS", headCommit: { oid: unrelated }, pullRequest: { number: 9 } }) : undefined);
    const groups = await go(101);
    assert.equal(groups.code, 0, groups.out);
    assert.deepEqual([posts.get(group), posts.get(unrelated), posts.has(gone)], [R.SUCCESS, R.SUCCESS, false], groups.out);
    const order = requests.filter((path) => [`/commits/${group}/status`, `/commits/${unrelated}/status`, `/commits/${second}/status`].includes(path));
    assert.equal(order[0], `/commits/${group}/status`);
    assert.match(groups.out, new RegExp(`"group":"${gone}","skipped":"no longer in the merge queue"`));
  });
});

test("#2737: an event that arrives after its PR was read is served, and a stale success is withdrawn", async () => {
  await drainReplay(async ({ go, state, statuses, setRefs, second }) => {
    setRefs([]);
    state.wakes = [{ id: 1, title: "merge-gates PR #8", at: 5 }];
    // A block arrives on PR 8 while the same run evaluates PR 7, after PR 8 got its success; a third wake replaces it at once.
    state.override = (path) => {
      if (path !== "/issues/7/comments" || state.wakes.length > 1) return;
      assert.equal(statuses.get(second).state, R.SUCCESS);
      state.comments[8] = block(second);
      state.wakes.push({ id: 2, title: "merge-gates PR #8", at: 0, ended: 0, event: "issue_comment" });
    };
    const during = await go(99);
    assert.equal(during.code, 0, during.out);
    assert.equal(statuses.get(second).state, R.SUCCESS, "not seen by the run that had read the PR");
    const next = await go(100);
    assert.equal(next.code, 0, next.out);
    assert.equal(statuses.get(second).state, R.FAILURE, next.out);
  });
});

test("#2823: without a cache, a drain starts where the one before it stopped, also one that hit its time limit", async () => {
  await drainReplay(async ({ go, state, posts, statuses, setRefs, first, second, other }) => {
    setRefs([]);
    const wakes = [{ id: 1, title: "merge-gates PR #8", at: 30 }, { id: 2, title: "merge-gates PR #9", at: 20 }];
    state.wakes = wakes;
    const short = await go(99, { env: { GATE_DRAIN_MS: "1" } });
    assert.notEqual(short.code, 0, "wakes left behind fail the run, so its own subject is recorded too");
    assert.match(short.out, /2 waiting wakes left to the next run/);
    assert.deepEqual([...posts.keys()], [second]);
    // The second run goes on with PR 9; the wakes of PR 8 that ended before the notice's time are served.
    const next = await go(100, { env: { GATE_DRAIN_MS: "1" } });
    assert.deepEqual([...posts.keys()], [other], next.out);
    // PR 7 waits as the subject of both runs; the third serves it, and the fourth has only its own wake left.
    const third = await go(101);
    assert.equal(third.code, 0, third.out);
    assert.deepEqual([...posts.keys()], [first], third.out);
    statuses.clear();
    const last = await go(102, { number: 9 });
    assert.deepEqual([...posts.keys()], [other], last.out);
    // A run that was still waiting when a drain listed, and is replaced later, counts from its end, however old it is.
    state.wakes = [...wakes, { id: 3, title: "merge-gates PR #8", at: 25, ended: 0 }];
    assert.equal((await go(103)).code, 0);
    assert.deepEqual([...posts.keys()], [second, first]);
  });
});

test("#2823: a wake whose run timed out is served by the next drain, once", async () => {
  await drainReplay(async ({ go, state, posts, statuses, setRefs, first, second }) => {
    setRefs([]);
    state.wakes = [{ id: 1, title: "merge-gates PR #8", at: 30, ended: 9, status: "timed_out" }];
    for (const [id, expected] of [[99, [second, first]], [100, [first]]]) {
      statuses.clear();
      const result = await go(id);
      assert.equal(result.code, 0, result.out);
      assert.deepEqual([...posts.keys()], expected, result.out);
    }
  });
});

test("#2889: a drain searches the earlier runs for the last notice, up to 50 job reads", async () => {
  const now = Date.parse("2026-12-23T07:00:00Z"), iso = (minutes) => new Date(now - minutes * 60_000).toISOString();
  // Run 9 left a notice; `lost` newer runs left none. `through`: minutes before now that the notice names, `ended`: run 9's end.
  const progress = async (lost, { through = 40, ended = 35, message } = {}) => {
    const run = (id, minutes) => ({ id, event: "workflow_run", conclusion: "failure", updated_at: iso(minutes) });
    const runs = [run(9, ended), ...Array.from({ length: lost }, (_, i) => run(10 + i, 30 - i / 10))], read = [], logs = [];
    const { progress } = await W.waitingRuns({
      pages: async (path) => ({ complete: true, items: path.includes("status=failure") ? runs : [] }),
      runJobs: async ({ id }) => { read.push(id); return [{ id, name: "gates (event)" }]; },
      all: async (path) => (path === "/check-runs/9/annotations" ? [{ title: W.PROGRESS_TITLE, message: message ?? `served through ${iso(through)}, tries: 5.1=1` }] : []),
    }, (line) => logs.push(line), now);
    assert.equal(logs.length, 1, "one line says how far the search went");
    assert.deepEqual([logs[0].jobReads, logs[0].listed], [read.length, lost + 1]);
    return { ...progress, read, unknown: logs[0].warning === "served wakes unknown" };
  };
  for (const lost of [0, 1, 2, 3, 4, 10, 33, 49]) {
    const { through, tries, read, unknown } = await progress(lost);
    assert.deepEqual([through, [...tries], read.length, unknown], [now - 40 * 60_000, [["5.1", 1]], lost + 1, false], `${lost} lost`);
  }
  // Past the limit nothing counts as served.
  for (const lost of [50, 60]) {
    const { through, tries, read, unknown } = await progress(lost);
    assert.deepEqual([through, tries.size, read.length, unknown], [0, 0, 50, true], `${lost} lost`);
  }
  // A notice that cannot be read means the same, however far back it is.
  const broken = await progress(5, { message: "served through now, tries:" });
  assert.deepEqual([broken.through, broken.tries.size, broken.read.length, broken.unknown], [0, 0, 6, true]);
  // A notice cannot know what was served after its run had ended.
  assert.equal((await progress(0, { through: 35 })).through, now - 35 * 60_000);
  const late = await progress(0, { through: 34.9 });
  assert.deepEqual([late.through, late.tries.size, late.unknown], [0, 0, true]);
});

test("#2823: the open PRs are read page by page, and an answer that lacks one is incomplete", async () => {
  const sha = (n) => n.toString(16).padStart(40, "0");
  const node = (number) => ({ number, state: "OPEN", isDraft: number !== 250, headRefOid: sha(number), updatedAt: "2026-12-23T06:00:00Z", isInMergeQueue: false,
    autoMergeRequest: null, labels: { nodes: [] }, commits: { nodes: [{ commit: { oid: sha(number), status: { context: { state: "SUCCESS" } } } }] } });
  const read = async (count, total = () => count) => {
    const cursors = [];
    const pulls = await W.readPulls({ graphql: async (query, { owner, name, cursor }) => {
      assert.deepEqual([owner, name], ["modelplan", "modelplan"]);
      const from = Number(cursor ?? 0);
      assert.equal(/h0: object/.test(query), !cursor, "the subjects are read once");
      cursors.push(cursor);
      return { repository: { ...(!cursor && { h0: { oid: H, status: null } }), pullRequests: { totalCount: total(cursors.length),
        nodes: Array.from({ length: Math.min(100, count - from) }, (_, i) => node(from + i + 1)), pageInfo: { hasNextPage: count > from + 100, endCursor: String(from + 100) } } } };
    } }, "modelplan/modelplan", [{ head: H }]);
    return { ...pulls, cursors };
  };
  for (const [count, cursors] of [[97, [null]], [100, [null]], [250, [null, "100", "200"]], [500, [null, "100", "200", "300", "400"]]]) {
    const pulls = await read(count);
    assert.deepEqual([pulls.open.length, pulls.complete, pulls.cursors], [count, true, cursors]);
    assert.deepEqual([pulls.gates.size, pulls.gates.get(sha(count)), pulls.gates.get(H)], [count + 1, "SUCCESS", "NONE"], "the gates of every page");
  }
  // A ready PR on the last page keeps its success; the drafts lose theirs.
  const pulls = await read(250);
  assert.deepEqual([249, 250].map((n) => W.judge(pulls, { head: sha(n), newest: 0 })), ["withdraw", null]);
  const long = await read(501);
  assert.deepEqual([long.cursors.length, long.open.length, long.complete], [5, 500, false]);
  assert.equal(W.judge(long, { head: H, newest: 0 }), null, "an incomplete answer passes no head over");
  assert.equal((await read(150, (request) => 148 + request)).complete, true, "the last page's count");
  assert.equal((await read(150, (request) => 149 + request)).complete, false, "a PR was opened between two pages");
});

test("#2737: no subject starves behind one that fails, which is tried again and then given up", async () => {
  await drainReplay(async ({ go, state, statuses, requests, setRefs, base, second, other, first }) => {
    setRefs([]);
    state.wakes = [{ id: 1, title: "merge-gates PR #8", at: 30 }, { id: 2, title: "merge-gates PR #9", at: 20 }];
    state.override = (path) => (path === `/compare/${base}...${second}` ? null : undefined);
    const tried = () => requests.includes(`/compare/${base}...${second}`);
    const failed = await go(99);
    assert.notEqual(failed.code, 0, "a failed subject fails the run");
    assert.deepEqual([statuses.get(other)?.state, statuses.get(first)?.state], [R.SUCCESS, R.SUCCESS], "the others are served");
    assert.match(failed.notice, /tries: 1\.1=1 99\.1=3$/);
    // A run without time left serves one subject: the untried one goes ahead of the older failure, and the rest stays recorded.
    state.wakes.push({ id: 3, title: "merge-gates PR #9", at: 1, ended: 0 });
    const short = await go(100, { env: { GATE_DRAIN_MS: "1" } });
    assert.match(short.out, /2 waiting wakes left to the next run/);
    assert.deepEqual([requests.includes(`/compare/${base}...${other}`), tried()], [true, false]);
    for (const id of [101, 102]) {
      assert.notEqual((await go(id)).code, 0);
      assert.ok(tried(), String(id));
    }
    // After three tries the schedule has it, and drains end green again. A new wake of the PR is served at once.
    assert.equal((await go(103)).code, 0);
    assert.ok(!tried());
    state.override = undefined;
    state.wakes.push({ id: 4, title: "merge-gates PR #8", at: 0, ended: 0 });
    assert.equal((await go(104)).code, 0);
    assert.equal(statuses.get(second).state, R.SUCCESS);
  });
  // Every run serves the head of the order: fewest tries, then oldest. The newest wake is the run's own, so it is the last.
  const runs = Array.from({ length: 5 }, (_, i) => ({ id: i + 1, display_title: `merge-gates PR #${i + 1}`, created_at: new Date(1e12 - i * 1000).toISOString() }));
  const { subjects } = W.waitingSubjects(runs, { through: 0, tries: new Map([["5.1", 1], ["4.1", 3]]) }, { id: 9, subject: { pr: 9 } });
  assert.deepEqual(subjects.map(({ pr }) => pr), [3, 2, 1, 9, 5]);
});

test("#2823: a drain notice never hides a run that is not finished, and stays inside the runner's limit", () => {
  const now = Date.parse("2026-12-23T07:00:00Z"), empty = () => ({ through: 0, tries: new Map() });
  const runs = Array.from({ length: 900 }, (_, i) => ({ id: 51252323401 + i, run_attempt: 1, updated_at: new Date(now - (900 - i) * 6000).toISOString() }));
  const read = (notice) => {
    const [, through, tries] = /^served through (\S+), tries:(.*)$/.exec(notice);
    return { through: Date.parse(through), tries: new Map(tries.trim().split(" ").filter(Boolean).map((x) => x.split("=")).map(([k, n]) => [k, Number(n)])) };
  };
  for (const [why, result] of [["all served", () => 3], ["all failed once", () => 1], ["every third left", (i) => (i % 3 ? 3 : 0)], ["the oldest left", (i) => (i ? 3 : 0)],
    ["mixed", (i) => [0, 1, 2, 3, W.NOTHING_TO_DO][i % 5]], ["none", () => 0]]) {
    const progress = empty();
    runs.forEach((run, i) => { if (result(i)) W.setTries(progress, run, result(i)); });
    const notice = W.progressNotice(progress, runs, runs.filter((_, i) => !result(i)), now);
    assert.ok(notice.length < 4096, `${why}: ${notice.length}`);
    const next = read(notice);
    runs.forEach((run, i) => assert.ok(W.triesOf(next, run) <= Math.min(3, result(i)), `${why}: run ${i} counts as ${W.triesOf(next, run)}, was ${result(i)}`));
    if (why !== "all served") continue;
    assert.ok(runs.every((run) => W.triesOf(next, run) === 3), "nothing is served twice");
    assert.equal(next.tries.size, 49, "the runs of the last five minutes are named, with the drain's own about 50");
  }
  // A run that ended less than five minutes before the list was read may be missing in it.
  assert.equal(read(W.progressNotice(empty(), [], [], now)).through, now - 5 * 60_000);
  // A rerun is another wake.
  assert.equal(W.triesOf({ through: now, tries: new Map() }, { ...runs[0], run_attempt: 2, updated_at: new Date(now + 1000).toISOString() }), 0);
});

test("#2823: a success that must go is withdrawn before any success, although its wake is between two ordinary ones", async () => {
  for (const [why, change, wake] of [
    ["hold", { labels: [{ name: "hold" }] }], ["overlap", { labels: [{ name: "overlap" }] }], ["draft", { draft: true }], ["closed", { state: "closed" }],
    ["merged", { state: "closed", merged_at: "2026-12-22T06:00:00Z", merge_commit_sha: "d".repeat(40) }], ["replaced", null],
    ["the wake is lost", { draft: true }, []], ["the open PRs are unreadable", { state: "closed" }],
  ]) await drainReplay(async ({ go, state, statuses, pulls, setPulls, refs, setRefs, setHoldWrite, commit, first, second, other, unrelated }) => {
    // PR 8 and its group are green; the head group (PR 9) and PRs 7 and 9 wait for their first success.
    const held = commit("group 8 alone", pulls[1].base.sha, second);
    setRefs([refs[2], { ref: `refs/heads/gh-readonly-queue/main/pr-8-${pulls[1].base.sha}`, object: { sha: held } }]);
    for (const sha of [second, held]) statuses.set(sha, { context: R.CONTEXT, state: R.SUCCESS, id: 1, target_url: "https://github.com/modelplan/modelplan/actions/runs/1" });
    if (change) Object.assign(pulls[1], change);
    else pulls[1].head = { ...pulls[1].head, sha: commit("pushed", second) };
    const written = [];
    setHoldWrite((sha, { state: posted }) => { written.push([sha, posted]); });
    if (why.includes("unreadable")) setPulls(null);
    state.wakes = [{ id: 1, title: "merge-gates PR #9", at: 9 }, ...(wake ?? [{ id: 2, title: `merge-gates PR head ${second} lifecycle`, at: 5 }])];
    const result = await go(99);
    assert.equal(result.code, 0, `${why}: ${result.out}`);
    assert.deepEqual(written.slice(0, 2), [[second, R.PENDING], [held, R.PENDING]], `${why}: ${result.out}`);
    assert.deepEqual([first, other, unrelated].map((sha) => statuses.get(sha)?.state), [R.SUCCESS, R.SUCCESS, R.SUCCESS], why);
    assert.notEqual(statuses.get(second).state, R.SUCCESS);
    assert.ok(written.findIndex(([sha]) => sha === unrelated) < written.findIndex(([sha]) => sha === other), `${why}: then the head group`);
  });
});

test("#2823: below the request reserve only withdrawals are served, and the wakes stay recorded", async () => {
  await drainReplay(async ({ go, state, statuses, posts, requests, pulls, setRefs, second }) => {
    setRefs([]);
    pulls[1].draft = true;
    statuses.set(second, { context: R.CONTEXT, state: R.SUCCESS, id: 1 });
    state.wakes = [{ id: 1, title: "merge-gates PR #9", at: 9 }, { id: 2, title: `merge-gates PR head ${second} lifecycle`, at: 5 }];
    state.override = (path) => (path === "/rate_limit" ? { resources: { core: { remaining: 199, reset: Math.ceil(Date.now() / 1000) + 600 } } } : undefined);
    const limited = await go(99);
    assert.notEqual(limited.code, 0);
    assert.deepEqual([...posts], [[second, R.PENDING]], limited.out);
    assert.ok(!requests.includes("/actions/workflows/merge-gates.yml/runs"));
    assert.equal(limited.notice, undefined, "no claim about wakes that it did not read");
  });
});

test("#2823: ready, draft and ready again is one evaluation, and heads without anything to change need none", async () => {
  await drainReplay(async ({ go, state, posts, requests, pulls, setRefs, base, commit, first, second, other }) => {
    setRefs([]);
    const lifecycle = (sha, id, at) => ({ id, title: `merge-gates PR head ${sha} lifecycle`, at });
    const old = commit("replaced", base), closed = commit("closed", base);
    pulls[2].draft = true;
    pulls.push({ ...pulls[0], number: 11, state: "closed", head: { ...pulls[0].head, sha: closed, ref: "feature/11" } });
    state.wakes = [lifecycle(second, 1, 9), lifecycle(second, 2, 8), lifecycle(second, 3, 7), { id: 4, title: "merge-gates PR #8", at: 6 },
      lifecycle(other, 5, 9), { id: 6, title: "merge-gates PR #9", at: 8 }, lifecycle(old, 7, 9), lifecycle(closed, 8, 9), { id: 9, title: "merge-gates PR #11", at: 8 }];
    const result = await go(99);
    assert.equal(result.code, 0, result.out);
    assert.deepEqual([...posts], [[second, R.SUCCESS], [first, R.SUCCESS]], result.out);
    assert.equal(requests.filter((path) => path === `/compare/${base}...${second}`).length, 1);
    for (const sha of [other, old, closed]) assert.ok(!requests.some((path) => path.includes(sha)), "no request for a draft, replaced or closed head");
    assert.ok(!requests.some((path) => /^\/pulls\/(?:9|11)\b/.test(path)));
  });
});

test("#2823: a head is passed over only on a complete answer that has seen the wake", () => {
  const at = Date.parse("2026-12-23T07:00:00Z"), old = at - 6 * 60_000, updatedAt = new Date(old).toISOString();
  const pull = (over) => ({ number: 7, state: "OPEN", isDraft: true, headRefOid: H, updatedAt, isInMergeQueue: false, autoMergeRequest: null, labels: { nodes: [] }, ...over });
  const answer = (gate, open, over) => ({ at, open, named: [], complete: true, gates: new Map([[H, gate]]), ...over });
  const lifecycle = { head: H, lifecycle: true, newest: old };
  const expect = (verdict, pulls, subject = lifecycle, why = "") => assert.equal(W.judge(pulls, subject), verdict, `${why} ${JSON.stringify([pulls, subject])}`);
  for (const gate of ["NONE", "PENDING", "FAILURE", "ERROR"]) {
    expect("idle", answer(gate, [pull()]));
    expect("idle", answer(gate, []), lifecycle, "closed or replaced");
    expect(null, answer(gate, [pull({ isDraft: false })]), lifecycle, "ready");
    expect(null, answer(gate, [pull(), pull({ number: 8, isDraft: false })]), lifecycle, "shared with a ready PR");
    expect(null, answer(gate, [pull({ isDraft: undefined })]), lifecycle, "no draft field");
    expect(null, answer(gate, [pull({ isInMergeQueue: true })]), lifecycle, "queued");
    expect(null, answer(gate, [pull({ autoMergeRequest: { enabledAt: updatedAt } })]), lifecycle, "auto-merge");
    expect(null, answer(gate, [], { complete: false }), lifecycle, "more than one page");
    // The PR may have become ready after what this answer has seen. Only a later update of the PR, or time, proves otherwise.
    for (const newest of [at - 5000, at - 4 * 60_000, NaN]) expect(null, answer(gate, [pull()]), { ...lifecycle, newest }, "fresh");
    expect("idle", answer(gate, [pull({ updatedAt: new Date(at - 1000).toISOString() })]), { ...lifecycle, newest: at - 5000 });
    expect(null, answer(gate, []), { ...lifecycle, newest: at - 5000 }, "fresh without a PR");
  }
  for (const gate of ["SUCCESS", "EXPECTED", undefined]) {
    expect("withdraw", answer(gate, [pull()]));
    expect("withdraw", answer(gate, []));
    expect(null, answer(gate, [pull({ isDraft: false })]));
    expect(null, answer(gate, [pull(), pull({ number: 8, isDraft: false })]), lifecycle, "a ready PR has the same head");
    expect("withdraw", answer(gate, [pull({ isDraft: false })]), { ...lifecycle, newest: at }, "a hold may be too new for the answer");
  }
  expect(null, answer("PENDING", [pull()]), { ...lifecycle, retried: true }, "the groups may still be owed");
  const named = { ...answer("NONE", []), named: [null, pull({ state: "CLOSED", isDraft: false })] };
  expect("idle", named, { pr: 7, newest: old });
  expect(null, named, { pr: 8, newest: old }, "unknown PR");
  expect(null, named, { group: H, newest: old });
  expect("withdraw", null);
  expect(null, null, { head: H, newest: old });
});

test("#2823: one head in two PRs is judged by the ready one, once", async () => {
  // Two open PRs with one head are an undeclared stack, so there the ready one fails (native-stacks.mjs).
  for (const [change, expected] of [[{ draft: true }, R.FAILURE], [{ state: "closed" }, R.SUCCESS]])
    await drainReplay(async ({ go, state, posts, statuses, pulls, setRefs, second }) => {
      setRefs([]);
      pulls[2].head = { ...pulls[2].head, sha: second };
      Object.assign(pulls[2], change);
      state.wakes = [{ id: 1, title: `merge-gates PR head ${second} lifecycle`, at: 5 }];
      for (const id of [99, 100]) {
        const result = await go(id);
        assert.equal(result.code, 0, result.out);
        assert.equal(posts.has(second), id === 99, "the next drain leaves it alone");
        assert.equal(statuses.get(second).state, expected, result.out);
      }
    });
});

test("#2737: a lost or unreadable record of the waiting wakes evaluates and never skips", async () => {
  await drainReplay(async ({ go, state, posts, statuses, setRefs, refs, iso, first, second, other, group }) => {
    setRefs([]);
    state.wakes = [{ id: 1, title: "merge-gates PR #8", at: 5 }];
    assert.equal((await go(99)).code, 0);
    assert.equal(statuses.get(second).state, R.SUCCESS);
    // The notice is gone, broken or refused: every wake of the last two hours is evaluated again, on the evidence of now.
    let id = 100;
    const notice = (message) => ({ title: W.PROGRESS_TITLE, message }), good = `served through ${iso(6)}, tries:`, late = `served through ${iso(-1)}, tries:`;
    for (const annotations of [[], null, {}, [notice("")], [notice("served through now, tries:")], [notice(`${good} 1=3`)], [notice(`${good} 1.1=4`)], [notice(good), notice(good)], [notice(late)]]) {
      statuses.set(second, { context: R.CONTEXT, state: R.SUCCESS, id: 5000 + id });
      state.comments[8] = block(second);
      state.annotations = annotations;
      const result = await go(id++);
      assert.equal(result.code, 0, result.out);
      assert.equal(statuses.get(second).state, R.FAILURE, JSON.stringify(annotations));
      assert.match(result.out, /served wakes unknown/);
    }
    state.annotations = undefined;
    // The list itself is unreadable, incomplete or names no subject: every open PR and every live group is evaluated.
    setRefs(refs.slice(0, 1));
    const wakes = state.wakes;
    const many = Array.from({ length: 1000 }, (_, i) => ({ id: 9000 + i, event: "workflow_run", display_title: "merge-gates PR #7", created_at: iso(0), updated_at: iso(0) }));
    for (const [why, list, extra] of [["refused", null], ["no list", {}], ["as long as GitHub lists", { workflow_runs: many }],
      ["no subject", undefined, { id: id + 500, title: "merge-gates batch", at: 1, ended: 0 }], ["no title", undefined, { id: id + 501, title: undefined, at: 1, ended: 0 }]]) {
      state.list = list;
      state.wakes = extra ? [...wakes, extra] : wakes;
      for (const sha of [second, other, group]) statuses.set(sha, { context: R.CONTEXT, state: R.PENDING, id: 6000 + id, description: "older" });
      const result = await go(id++);
      assert.equal(result.code, 0, `${why}: ${result.out}`);
      assert.match(result.out, /"everything":true/, why);
      assert.deepEqual([first, second, other, group].map((sha) => statuses.get(sha)?.state), [R.SUCCESS, R.FAILURE, R.SUCCESS, R.SUCCESS], `${why}: ${result.out}`);
      assert.ok([second, other, group].every((sha) => posts.has(sha)), why);
      if (!extra) { assert.equal(result.notice, undefined, "no claim about an unread list"); continue; }
      const next = await go(id++);
      assert.match(next.out, /"everything":false/, "once per unnamed wake, not once per event");
    }
  });
});

// #3267: PR 8 and PR 9 are ready and their checks have ended, but no list ever shows a wake for them. PR 7 brings the event.
const lostWake = (check) => drainReplay(async (fx) => {
  fx.setRefs([]);
  fx.setChecks({});
  const pending = (sha, minutes) => fx.statuses.set(sha, { context: R.CONTEXT, state: R.PENDING, id: 1000 + minutes, created_at: fx.iso(minutes),
    description: "waiting for mac-compile at this head", target_url: "https://github.com/modelplan/modelplan/actions/runs/1" });
  const picked = ({ out }) => [...out.matchAll(/"pendingPr":(\d+)/g)].map(([, n]) => Number(n));
  await check({ ...fx, pending, picked });
});

test("#3267 replay of #3231: a drain evaluates the ready PR whose last wake was never listed, after its own work", async (t) => {
  await lostWake(async ({ go, state, posts, statuses, pending, picked, requests, first, second }) => {
    // The drain before it had written "served through" past the lost wake.
    assert.equal((await go(98)).code, 0);
    const plain = requests.length;
    pending(second, 71);
    const result = await go(99);
    assert.equal(result.code, 0, result.out);
    assert.equal(statuses.get(second).state, R.SUCCESS, result.out);
    assert.deepEqual([...posts.keys()].at(-1), second, "after the drain's own subject");
    assert.deepEqual(picked(result), [8]);
    t.diagnostic(`requests of a drain: ${plain} without a candidate, ${requests.length} with the evaluation of one`);
    assert.ok(requests.length - plain <= 45, `${requests.length} requests, ${plain} without a candidate`);
    // Green now: the next drain has no candidate and asks nothing more than before.
    const next = await go(100);
    assert.deepEqual(picked(next), [], next.out);
    assert.ok(requests.length <= plain + 4, `${requests.length} requests, ${plain} in the first drain`);
    assert.equal(statuses.get(first).state, R.SUCCESS);
  });
});

test("#3267: a PR that waits for a real reason, or whose evaluation fails, does not keep a lost one from its turn", async () => {
  for (const why of ["no verdict", "evaluation fails"]) await lostWake(async ({ go, state, statuses, pending, picked, base, second, other }) => {
    pending(second, 90);
    pending(other, 30);
    if (why === "no verdict") state.comments[8] = [];
    else state.override = (path) => (path === `/compare/${base}...${second}` ? null : undefined);
    const drains = [await go(99), await go(100), await go(101)];
    assert.deepEqual(drains.map(picked), [[8], [9], []], `${why}: one per drain, the longest pending first, and no head twice in 15 minutes`);
    assert.deepEqual(drains.map(({ code }) => code), [0, 0, 0], "an extra evaluation never fails the run");
    assert.deepEqual([statuses.get(second).state, statuses.get(other).state], [R.PENDING, R.SUCCESS], why);
    // The memory is a notice of its own beside the one of the served wakes, handed on by a drain that picks nothing.
    const notices = state.drains.map((drain) => drain.notices.find(({ title }) => title === W.PICKS_TITLE).message);
    assert.ok(notices.every((message) => message.includes(`${second}=`)), notices.join("\n"));
    // Without that memory the longest pending is picked again; nothing is lost.
    state.annotations = state.drains.at(-1).notices.filter(({ title }) => title === W.PROGRESS_TITLE);
    const forgot = await go(102);
    assert.deepEqual(picked(forgot), [8], `${why}: ${forgot.out}`);
  });
});

test("#3267: no evaluation is added for a PR that is not ready, still runs a check, or when time or budget is short", async () => {
  for (const [why, change, env] of [
    ["draft", ({ pulls }) => { pulls[1].draft = true; }],
    ["hold", ({ pulls }) => { pulls[1].labels = [{ name: "hold" }]; }],
    ["overlap", ({ pulls }) => { pulls[1].labels = [{ name: "overlap" }]; }],
    ["a running check", ({ setChecks, second }) => setChecks({ [second]: { runs: { SUCCESS: 99, IN_PROGRESS: 1 } } })],
    ["a queued required run without a job", ({ state, second }) => {
      const open = run(R.ANCHOR_WORKFLOW, null, 8, "queued", { head_sha: second, event: "pull_request", head_repository: { full_name: R.REPO }, created_at: new Date().toISOString(), pull_requests: [{ number: 8 }] });
      state.override = (path, query) => path === "/actions/runs" && query.get("head_sha") === second ? { workflow_runs: [open] } : path === "/actions/runs/8" ? open : undefined;
    }],
    ["the budget is short", ({ state }) => { state.override = (path) => (path === "/rate_limit" ? { resources: { core: { remaining: 900 } } } : undefined); }],
    ["the counts are unreadable", ({ setChecks }) => setChecks(undefined)],
    ["the open PRs are unreadable", ({ setPulls }) => setPulls(null)],
    ["no time is left", ({ state, base, first }) => { state.override = async (path) => { if (path.startsWith(`/compare/${base}...${first}`)) await new Promise((ok) => setTimeout(ok, 50)); }; }, { GATE_DRAIN_MS: "1" }],
  ]) await lostWake(async (fx) => {
    fx.pending(fx.second, 71);
    change(fx);
    const result = await fx.go(99, { env });
    assert.equal(result.code, 0, `${why}: ${result.out}`);
    assert.equal(fx.posts.get(fx.first), R.SUCCESS, `${why}: the drain's own subject is served`);
    assert.ok(!fx.posts.has(fx.second) && !fx.requests.some((path) => path.endsWith(`...${fx.second}`)), `${why}: ${result.out}`);
  });
});

test("#3267: which pending PRs can be picked, and in which order", async () => {
  const sha = (n) => n.toString(16).padStart(40, "0"), now = Date.parse("2026-12-25T12:00:00Z"), minutes = (n) => now - n * 60_000;
  const pull = (number, over) => ({ number, state: "OPEN", isDraft: false, headRefOid: sha(number), isInMergeQueue: false, labels: { nodes: [] }, ...over });
  const can = (over, { gate = "PENDING", subjects = [], picks = new Map() } = {}) =>
    W.pendingPulls({ open: [pull(8, over)], gates: new Map([[sha(8), gate]]) }, subjects, picks, now).length === 1;
  assert.equal(can(), true);
  for (const over of [{ isDraft: true }, { state: "CLOSED" }, { isInMergeQueue: true }, { isInMergeQueue: undefined }, { labels: { nodes: [{ name: "hold" }] } }, { labels: { nodes: [{ name: "overlap" }] } }])
    assert.equal(can(over), false, JSON.stringify(over));
  for (const gate of ["SUCCESS", "FAILURE", "ERROR", "NONE"]) assert.equal(can({}, { gate }), false, gate);
  for (const subject of [{ pr: 8 }, { head: sha(8) }]) assert.equal(can({}, { subjects: [subject] }), false, "this drain serves it already");
  assert.equal(can({}, { subjects: [{ pr: 9 }, { head: sha(9) }, { group: sha(8) }] }), true);
  assert.deepEqual([14, 15].map((n) => can({}, { picks: new Map([[sha(8), minutes(n)]]) })), [false, true]);
  assert.deepEqual(W.pendingPulls(null, [], new Map()), []);

  const pick = (commits, picks = new Map()) => W.lostPending({ graphql: async () => ({ repository: Object.fromEntries(commits.map((commit, i) => [`c${i}`, commit])) }) },
    "modelplan/modelplan", commits.map((_, i) => pull(i + 1)), picks);
  const commit = (since, { gate = "PENDING", runs = { SUCCESS: 2, SKIPPED: 5, QUEUED: 0 }, statuses = { PENDING: 1, SUCCESS: 1 } } = {}) => {
    const counts = (of) => of && Object.entries(of).map(([state, count]) => ({ state, count }));
    return { status: { context: gate && { state: gate, createdAt: new Date(minutes(since)).toISOString() } },
      statusCheckRollup: { contexts: { checkRunCountsByState: counts(runs), statusContextCountsByState: counts(statuses) } } };
  };
  assert.equal((await pick([commit(5), commit(70), commit(20)])).number, 2, "longest pending first");
  assert.equal((await pick([commit(5, { runs: { FAILURE: 1, CANCELLED: 1, TIMED_OUT: 1 } })])).number, 1, "a failed check has finished too");
  for (const over of [...["QUEUED", "IN_PROGRESS", "PENDING", "WAITING", "NEW_STATE"].map((state) => ({ runs: { SUCCESS: 9, [state]: 1 } })), { runs: {} }, { runs: null },
    { statuses: { PENDING: 2 } }, { statuses: { PENDING: 1, EXPECTED: 1 } }, { statuses: null }, { gate: "SUCCESS", statuses: { SUCCESS: 2 } }, { gate: null }])
    assert.equal(await pick([commit(70, over)]), undefined, JSON.stringify(over));
  assert.equal(await pick([null]), undefined, "an unknown commit");
  // Never picked goes first, however young; then the one whose turn is longest ago.
  assert.equal((await pick([commit(300), commit(200), commit(1)], new Map([[sha(1), minutes(20)], [sha(2), minutes(40)]]))).number, 3);
  assert.equal((await pick([commit(300), commit(200)], new Map([[sha(1), minutes(20)], [sha(2), minutes(40)]]))).number, 2);

  // The notice: what the next drain reads, within the runner's limit, without heads that no open PR has any more.
  const read = async (message) => (await W.waitingRuns({ pages: async (path) => ({ complete: true, items: path.includes("status=success") ? [{ id: 9, event: "workflow_run", updated_at: new Date(now).toISOString() }] : [] }),
    runJobs: async () => [{ id: 9, name: "gates (event)" }],
    all: async () => [{ title: W.PROGRESS_TITLE, message: `served through ${new Date(minutes(6)).toISOString()}, tries:` }, ...(message === undefined ? [] : [{ title: W.PICKS_TITLE, message }])] }, () => {}, now)).progress;
  const picks = new Map(Array.from({ length: 500 }, (_, i) => [sha(i), minutes(i)])), open = [pull(3), pull(70)];
  const notice = W.picksNotice(picks, null);
  assert.ok(notice.length < 4096, String(notice.length));
  assert.deepEqual([...(await read(notice)).picks], [...picks].slice(0, 60));
  assert.deepEqual([...(await read(W.picksNotice(picks, { complete: true, open }))).picks.keys()], [sha(3), sha(70)]);
  assert.equal((await read(W.picksNotice(picks, { complete: false, open }))).picks.size, 60, "an incomplete list drops nothing");
  for (const message of [undefined, "", "picked: x", `picked: ${sha(1)}=now`]) {
    const { through, picks: none } = await read(message);
    assert.deepEqual([through, none.size], [minutes(6), 0], "an unreadable memory leaves the served wakes readable");
  }
});

test("#2737: drained and individual evaluations end in the same state for every head and group", async (t) => {
  // The events of a busy queue in order: what changes, and the wake that GitHub sends for it.
  const story = ({ state, first, second, other, group, unrelated, refs, pulls }) => [
    [() => {}, `merge-gates PR head ${first}`, { head_sha: first }],
    [() => { state.comments[8] = block(second); }, "merge-gates PR #8", { pr: 8 }],
    [() => {}, `merge-gates group ${group} ${refs[0].ref.slice(11)}`, { event: "merge_group", head_sha: group, head_branch: refs[0].ref.slice(11) }],
    [() => { pulls[2].labels = [{ name: "hold" }]; }, `merge-gates PR head ${other}`, { head_sha: other }],
    [() => { state.comments[7] = block(first); }, "merge-gates PR #7", { pr: 7 }],
    [() => { delete state.comments[8]; }, "merge-gates PR #8", { pr: 8 }],
    [() => { pulls[2].labels = []; }, `merge-gates group ${unrelated} ${refs[2].ref.slice(11)}`, { event: "merge_group", head_sha: unrelated, head_branch: refs[2].ref.slice(11) }],
    [() => {}, `merge-gates PR head ${other}`, { head_sha: other }],
  ];
  // turns: after which events the publisher is free. A run serves its own wake; the ones that it replaced are in the list.
  const outcome = async (turns) => {
    let states, reads = 0;
    await drainReplay(async (fx) => {
      const { go, state, headRun, setRefs, refs, statuses, requests, first, second, other, group, unrelated } = fx;
      setRefs([refs[0], refs[2]]);
      for (const [i, [change, title, { pr, ...wr }]] of story(fx).entries()) {
        change();
        if (!turns.includes(i + 1)) { state.wakes.push({ id: i + 1, title, at: 10 - i, ended: 0 }); continue; }
        // A comment on PR 7 is the fixture's own; another PR's comment waits in the list like a replaced one.
        if (pr) state.wakes.push({ id: i + 1, title, at: 10 - i, ended: 0 });
        const result = pr ? await go(100 + i) : await go(100 + i, { name: "workflow_run", wr: { ...headRun, ...wr } });
        assert.equal(result.code, 0, result.out);
        reads += requests.length;
      }
      states = [first, second, other, group, unrelated].map((sha) => statuses.get(sha)?.state);
    });
    return { states, reads };
  };
  const [each, ...drained] = await Promise.all([[1, 2, 3, 4, 5, 6, 7, 8], [8], [3, 8], [2, 5, 8]].map(outcome));
  assert.deepEqual(each.states, [R.FAILURE, R.SUCCESS, R.SUCCESS, R.FAILURE, R.SUCCESS]);
  for (const { states } of drained) assert.deepEqual(states, each.states);
  t.diagnostic(`API requests for eight events: one run each ${each.reads}, one drain ${drained[0].reads}`);
  assert.ok(drained[0].reads < each.reads);
});

test("#2652, #2823: only the head of the queue is served, from the refs, and before an ordinary lifecycle event", async () => {
  await headGroupReplay(async ({ go, dir, headRun, other, base, group, descendant, refs, setRefs, state, posts }) => {
    const probe = { ...headRun, head_sha: other, path: ".github/workflows/merge-gates-probe.yml" };
    state.evidenceAt = 1;
    // Listed out of order: the group on main is the head, not the one stacked on it.
    setRefs([refs[1], refs[0]]);
    assert.equal((await go(1010, 2, [probe])).code, 0);
    assert.deepEqual([...posts.keys()], [group, other]);
    // The head merged and its ref lingers: the next group is the head now.
    G.git(dir, ["update-ref", "refs/heads/main", group]);
    assert.equal((await go(1011, 3, [probe])).code, 0);
    assert.ok(posts.has(descendant) && !posts.has(group));
    G.git(dir, ["update-ref", "refs/heads/main", base]);
  });
});

test("#2652: one failed lookup does not stop the head group from being served", async () => {
  await headGroupReplay(async ({ go, headRun, first, unrelated, refs, setRefs, state, posts }) => {
    setRefs([refs[2]]);
    const batch = uniqueKeyRuns({ headRun, first })["manual dispatch"];
    state.evidenceAt = 1;
    assert.equal((await go(1010, 2, batch)).code, 0);
    for (const [i, broken] of ["/actions/runs/1010/jobs", "/actions/runs"].entries()) {
      state.override = (path, query) => path === broken && (broken !== "/actions/runs" || query.get("event") === "merge_group") ? null : undefined;
      const result = await go(1010, 3 + i, batch);
      assert.equal(result.code, 0, result.out);
      assert.equal(posts.get(unrelated), R.SUCCESS, `${broken}: ${result.out}`);
    }
  });
});

test("#2652: a slow, expensive or unreadable head group never keeps a batch from its own work", async (t) => {
  await headGroupReplay(async ({ go, headRun, first, second, other, base, commit, pulls, unrelated, refs, setRefs, state, posts, statuses }) => {
    const batch = uniqueKeyRuns({ headRun, first })["manual dispatch"];
    const own = [first, second, other].sort();
    const members = [];
    const ownWorkOnly = (result, group) => {
      assert.equal(result.code, 0, result.out);
      assert.match(result.out, /head group serving stopped/);
      const heads = [...own, ...members.map((p) => p.head.sha)].sort();
      assert.deepEqual([...posts.keys()].filter((sha) => sha !== group).sort(), heads, result.out);
      for (const sha of heads) assert.equal(posts.get(sha), R.SUCCESS);
    };
    await t.test("slow", async () => {
      setRefs([refs[2]]);
      state.pending = [unrelated];
      state.override = async (path, query) => {
        if (path === "/actions/runs" && query.get("head_sha") === unrelated && !query.get("event")) await new Promise((ok) => setTimeout(ok, 8000).unref());
      };
      const started = Date.now();
      ownWorkOnly(await go(1010, 2, [...batch.slice(0, 3), { GATE_SERVE_MS: "2000" }]));
      assert.ok(Date.now() - started < 7500, "the slow answer is not awaited");
    });
    await t.test("expensive", async () => {
      // A head group of nine PRs needs more requests than the limit.
      statuses.clear();
      let tip = base;
      for (let n = 20; n < 29; n++) {
        const sha = commit(`PR ${n}`, base);
        members.push({ ...pulls[0], number: n, head: { ...pulls[0].head, sha, ref: `feature/${n}` } });
        tip = commit(`group ${n}`, tip, sha);
      }
      const branch = `gh-readonly-queue/main/pr-28-${base}`;
      setRefs([{ ref: `refs/heads/${branch}`, object: { sha: tip } }]);
      state.pending = [tip];
      state.override = (path, query) => {
        const [, kind, key, suffix] = path.split("/");
        const member = members.find((p) => String(p.number) === key || p.head.sha === (query.get("head_sha") ?? key));
        if (path === "/pulls") return [...members, ...pulls];
        if (kind === "pulls" && member && !suffix) return member;
        if (kind === "commits" && member && suffix === "pulls") return [member];
        if (kind === "issues" && member) return [{ ...comment(v("merge", member.head.sha)), created_at: "2026-11-04T00:00:00Z" }];
        if (kind === "compare" && members.some((p) => key.endsWith(p.head.sha))) return { files: [file("scripts/tool.mjs")] };
        if (path === "/actions/runs" && member) return { workflow_runs: [run(R.ANCHOR_WORKFLOW, "success", member.number, "completed", { head_sha: member.head.sha, pull_requests: [{ number: member.number }] })] };
        if (path === "/actions/runs" && !own.includes(query.get("head_sha"))) return { workflow_runs: [] };
      };
      // Its first evaluation fits; the settling read after it does not.
      ownWorkOnly(await go(1011, 3, batch), tip);
      assert.equal(posts.get(tip), R.PENDING);
      statuses.clear();
      const again = await go(1012, 4, batch);
      ownWorkOnly(again, tip);
      assert.match(again.out, /"headGroupRequests":150\}/);
    });
    await t.test("unreadable", async () => {
      members.length = 0;
      statuses.clear();
      state.override = (path) => (path.startsWith("/git/matching-refs/") ? "rate limit" : undefined);
      ownWorkOnly(await go(1013, 5, batch));
    });
    await t.test("no budget beyond the own reserve", async () => {
      statuses.clear();
      setRefs([refs[2]]);
      state.override = (path) => (path === "/rate_limit" ? { resources: { core: { remaining: 929 } } } : undefined);
      ownWorkOnly(await go(1014, 6, batch));
    });
  });
});

test("#2652: a publication that starts within the limits finishes, or ends pending", async () => {
  await headGroupReplay(async ({ go, headRun, first, unrelated, refs, setRefs, state, statuses, posts }) => {
    setRefs([refs[2]]);
    const batch = uniqueKeyRuns({ headRun, first })["manual dispatch"];
    // GitHub stalls right after the green write: it is withdrawn, never left unconfirmed.
    let stalled = false;
    state.override = async (path) => {
      if (stalled || path !== "/pulls/9" || statuses.get(unrelated)?.state !== R.SUCCESS) return;
      stalled = true;
      await new Promise((ok) => setTimeout(ok, 5000).unref());
    };
    const result = await go(1010, 2, [...batch.slice(0, 3), { GATE_SERVE_MS: "3000" }]);
    assert.ok(stalled);
    assert.equal(statuses.get(unrelated).state, R.PENDING, result.out);
    assert.ok(posts.has(first), "the batch still does its own work");
  });
});

test("#2652: a status write that is never answered neither holds the run nor leaves a green standing", async (t) => {
  await headGroupReplay(async ({ go, headRun, first, second, other, unrelated, refs, setRefs, setHoldWrite, state, statuses, posts }) => {
    const batch = uniqueKeyRuns({ headRun, first })["manual dispatch"];
    const own = [first, second, other];
    // GitHub applies the green and never answers it. Of the withdrawals that follow, the first `lost` never arrive.
    const attempt = async (id, lost) => {
      setRefs([refs[2]]);
      statuses.clear();
      const writes = [];
      setHoldWrite((sha, status) => {
        if (sha !== unrelated) return void writes.push("own");
        writes.push(status.state);
        return status.state === R.SUCCESS ? "applied" : writes.filter((w) => w === R.PENDING).length <= lost ? "lost" : undefined;
      });
      const started = Date.now();
      const result = await go(id, 2, [...batch.slice(0, 3), { GATE_SERVE_MS: "20000" }]);
      setHoldWrite(null);
      assert.ok(Date.now() - started < 15_000, "bounded");
      for (const sha of own) assert.equal(posts.get(sha), R.SUCCESS, result.out);
      assert.match(result.out, /head group serving stopped/);
      return { result, writes };
    };
    const next = async (id) => {
      const served = await go(id, 3, batch);
      assert.equal(served.code, 0, served.out);
      assert.equal(posts.get(unrelated), R.SUCCESS, served.out);
    };
    await t.test("the withdrawal is repeated once while serving", async () => {
      const { result, writes } = await attempt(1010, 1);
      assert.equal(result.code, 0, result.out);
      assert.deepEqual(writes, [R.SUCCESS, R.PENDING, R.PENDING, "own", "own", "own"]);
      assert.equal(statuses.get(unrelated).state, R.PENDING);
      await next(1011);
    });
    await t.test("then again after the run's own work", async () => {
      const { result, writes } = await attempt(1012, 2);
      assert.equal(result.code, 0, result.out);
      assert.deepEqual(writes, [R.SUCCESS, R.PENDING, R.PENDING, "own", "own", "own", R.PENDING]);
      assert.match(result.out, /withdrawn after the run's own work/);
      assert.equal(statuses.get(unrelated).state, R.PENDING);
      await next(1013);
    });
    await t.test("and at last the run fails and hands the group on", async () => {
      const { result, writes } = await attempt(1014, 9);
      assert.equal(result.code, 1, result.out);
      assert.deepEqual(writes, [R.SUCCESS, R.PENDING, R.PENDING, "own", "own", "own", R.PENDING, R.PENDING]);
      const note = /::error title=merge-gates retry::(.*)/.exec(result.out)?.[1];
      assert.ok(note?.startsWith(QUEUE_WAKE_NOTICE), result.out);
      assert.deepEqual(parseWakeNote(note).targets, [{ group_sha: unrelated }]);
    });
  });
});

// The evaluator's clock jumps past every serving limit as soon as it has read this answer: the deadline falls right after the
// evaluator has learned something, however fast the machine is.
const deadlineAfter = (path, text) => ({ NODE_OPTIONS: `--import data:text/javascript,${encodeURIComponent(`
  const now = Date.now, real = globalThis.fetch;
  let ahead = 0;
  Date.now = () => now() + ahead;
  globalThis.fetch = async (url, options) => {
    const answer = await real(url, options);
    if (new URL(url).pathname.endsWith(${JSON.stringify(path)}) && (await answer.clone().text()).includes(${JSON.stringify(text)})) ahead = 80_000;
    return answer;
  };`)}` });

test("#2723: a withdrawal found right at the serving deadline still reaches the gate", async (t) => {
  // A run for one head serves the group last, so nothing after the serving can correct the gate. Each case makes the group
  // ineligible at one read; the deadline passes with its answer.
  const cases = {
    "hold seen by the settling evaluation": { writes: [R.SUCCESS, R.PENDING], expire: () => ["/pulls/9", '"hold"'],
      when: ({ path, other, writes }) => writes.length && path === `/commits/${other}/pulls` },
    "hold seen by the last check before a new green": { older: true, writes: [R.PENDING], expire: () => ["/pulls/9", '"hold"'],
      when: ({ path, reads }) => path === "/pulls/9" && reads === 3 },
    "failed CI, which must not remove the group from the queue": { fails: true, writes: [R.SUCCESS, R.PENDING],
      expire: ({ unrelated }) => [`/commits/${unrelated}/check-runs`, '"late"'],
      when: ({ path, other, writes }) => writes.length && path === `/commits/${other}/pulls` },
  };
  for (const [why, { older, fails, writes: expected, expire, when }] of Object.entries(cases)) await t.test(why, async () => {
    await headGroupReplay(async (fx) => {
      const { go, headRun, first, unrelated, other, pulls, refs, setRefs, state, statuses, posts, setHoldWrite } = fx;
      setRefs([refs[2]]);
      state.evidenceAt = 1;
      const writes = [];
      setHoldWrite((sha, status) => { if (sha === unrelated) writes.push(status.state); });
      if (older) statuses.set(unrelated, { context: R.CONTEXT, state: R.SUCCESS, id: 1, description: "older green" });
      const labels = pulls[2].labels;
      let reads = 0, found = false;
      state.override = (path, query) => {
        if (path === "/pulls/9") reads++;
        if (!found && when({ path, other, reads, writes })) {
          found = true;
          if (!fails) pulls[2].labels = [...(labels ?? []), { name: "hold" }];
        }
        if (!found || !fails) return;
        if (path === `/commits/${unrelated}/check-runs`) return { check_runs: [{ name: "late" }] };
        if (path === "/actions/runs" && query.get("head_sha") === unrelated && !query.get("event")) {
          return { workflow_runs: R.QUEUE_WORKFLOWS.map((workflow, i) => qrun(workflow, "failure", 300 + i, "completed",
            { head_sha: unrelated, head_branch: refs[2].ref.slice("refs/heads/".length) })) };
        }
      };
      const target = uniqueKeyRuns({ headRun, first })["lifecycle probe"];
      const result = await go(1010, 2, [...target, undefined, deadlineAfter(...expire(fx))]);
      assert.ok(found, result.out);
      assert.equal(result.code, 0, result.out);
      assert.equal(posts.get(first), R.SUCCESS, "the run's own head");
      assert.deepEqual(writes, expected, result.out);
      assert.equal(statuses.get(unrelated).state, R.PENDING);
      // The late result is not final: the next run evaluates the group again without newer CI.
      state.override = null;
      pulls[2].labels = labels;
      const next = await go(1011, 3, target);
      assert.equal(next.code, 0, next.out);
      assert.equal(posts.get(unrelated), R.SUCCESS, next.out);
    });
  });
});

test("#2723, #2737: a drain evaluates a group again without limits after serving it ended in a late withdrawal", async () => {
  await drainReplay(async ({ go, state, statuses, setRefs, refs, unrelated, other, headRun, setHoldWrite }) => {
    setRefs([refs[2]]);
    const writes = [];
    setHoldWrite((sha, status) => { if (sha === unrelated) writes.push([status.state, /^evaluation limit reached/.test(status.description)]); });
    let failed = false;
    state.override = (path, query) => {
      if (writes.length && path === `/commits/${other}/pulls`) failed = true;
      if (!failed) return;
      if (path === `/commits/${unrelated}/check-runs`) return { check_runs: [{ name: "late" }] };
      if (path === "/actions/runs" && query.get("head_sha") === unrelated && !query.get("event")) {
        return { workflow_runs: R.QUEUE_WORKFLOWS.map((workflow, i) => qrun(workflow, "failure", 300 + i, "completed",
          { head_sha: unrelated, head_branch: refs[2].ref.slice("refs/heads/".length) })) };
      }
    };
    const result = await go(99, { name: "workflow_run", wr: { ...headRun, head_sha: other }, env: deadlineAfter(`/commits/${unrelated}/check-runs`, '"late"') });
    assert.ok(failed, result.out);
    // Serving: green, then the late withdrawal. The wake of the member then publishes the real verdict in the same run.
    assert.deepEqual(writes, [[R.SUCCESS, false], [R.PENDING, true], [R.FAILURE, false]], result.out);
    assert.equal(statuses.get(unrelated).state, R.FAILURE);
  });
});

test("#2723: a failed read ends the serving without waiting for the reads beside it", async () => {
  await headGroupReplay(async ({ go, headRun, first, unrelated, refs, setRefs, state, posts }) => {
    setRefs([refs[2]]);
    state.evidenceAt = 1;
    let outstanding = false;
    state.override = (path, query) => {
      if (path === `/commits/${unrelated}/check-runs`) return null;
      if (path === "/actions/runs" && query.get("head_sha") === unrelated && !query.get("event")) {
        outstanding = true;
        return new Promise(() => {}); // never answered
      }
    };
    const result = await go(1010, 2, uniqueKeyRuns({ headRun, first })["lifecycle probe"]);
    assert.ok(outstanding);
    assert.equal(result.code, 0, `the run ends by itself: ${result.out}`);
    assert.match(result.out, /head group serving stopped/);
    assert.equal(posts.get(first), R.SUCCESS);
    assert.equal(posts.has(unrelated), false);
  });
});

test("#2652: a scheduled sweep evaluates every group once, the head group first", async () => {
  await headGroupReplay(async ({ go, headRun, group, descendant, refs, setRefs, state, posts }) => {
    setRefs([refs[1], refs[0]]);
    state.pending = [group];
    state.evidenceAt = 1;
    for (const [id, mode] of [[1010, "sweep"], [1011, undefined]]) {
      const result = await go(id, id, [headRun, "schedule", undefined, mode && { GATE_SCHEDULE_MODE: mode }]);
      assert.equal(result.code, 0, result.out);
      for (const sha of [group, descendant]) assert.equal(evaluations(result.out, sha) > 0, true);
      assert.equal(result.out.split('"groupReads":"first"').length - 1, 1, "one pass over one target set");
      assert.deepEqual(JSON.parse(/^\{"sweep":"queue".*$/m.exec(result.out)[0]).targets, [group, descendant]);
      if (mode) assert.deepEqual([...posts.keys()], [group, descendant]);
    }
  });
});

// #2425: the end of one workflow starts no evaluation while another required workflow of the same commit still runs.
const { groupRuns, headRuns, unfinishedRequired } = await import("../merge-gates/unfinished.mjs");
const resultNames = JSON.parse(readFileSync(join(root, "scripts/ci-ok/results.json"), "utf8"));
const resultWorkflows = Object.keys(resultNames);
const minutesAgo = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();

test("#2425: only a commit whose required workflows are all well, and not all finished, waits for the next completion", () => {
  const at = minutesAgo(10), own = groupRuns(R.REPO, H);
  const green = resultWorkflows.map((path, i) => qrun(path, "success", i + 1, "completed", { created_at: at }));
  const last = green.at(-1), open = { ...last, status: "in_progress", conclusion: null };
  const waits = (...changed) => unfinishedRequired([...green.filter((run) => !changed.some((other) => other.path === run.path)), ...changed], own)?.id ?? null;
  assert.equal(waits(), null, "everything ended: the last completion evaluates");
  for (const status of ["queued", "in_progress", "waiting", "pending", "requested"]) assert.equal(waits({ ...open, status }), last.id, status);
  // action_required: GitHub never executes such a run, and the rules leave it out too.
  assert.equal(waits(open, { ...green[0], conclusion: "action_required" }), last.id);
  for (const conclusion of ["failure", "cancelled", "timed_out", "startup_failure", "stale", null])
    assert.equal(waits(open, { ...green[0], conclusion }), null, `a run that ended ${conclusion} is evaluated at once`);
  for (const conclusion of ["skipped", "neutral"]) assert.equal(waits(open, { ...green[0], conclusion }), last.id, conclusion);
  assert.equal(waits({ ...open, created_at: minutesAgo(R.GROUP_WAIT_MS / 60_000 + 1) }), null, "the time limits of the rules are checked by an evaluation");
  assert.equal(waits({ ...open, created_at: undefined }), null, "an unknown age proves nothing");
  assert.equal(waits(last, { ...open, id: 99, path: ".github/workflows/other.yml", workflow_id: "other" }), null, "no result is required of this workflow");
  assert.equal(waits({ ...open, display_title: R.DRAFT_DEFERRED_TITLE }), null, "the end of a deferred draft run starts no gate job");
  // A run of another commit, another event or another repository says nothing about this one.
  for (const over of [{ head_sha: OLD }, { event: "pull_request", head_branch: "feature/x" }]) assert.equal(waits({ ...open, ...over }), null, JSON.stringify(over));
  const head = { ...open, event: "pull_request", head_branch: "feature/x" };
  // The gate of a group waits for every queue workflow, also for one without a result check; GitHub asks a PR only for the results.
  const extra = R.QUEUE_WORKFLOWS.filter((path) => !resultWorkflows.includes(path));
  assert.ok(extra.length);
  for (const path of extra) {
    assert.equal(waits({ ...open, id: 98, path, workflow_id: path }, last), 98, path);
    assert.equal(unfinishedRequired([{ ...head, path }], headRuns(R.REPO, H)), null, path);
  }
  assert.equal(unfinishedRequired([head], headRuns(R.REPO, H))?.id, last.id);
  assert.equal(unfinishedRequired([{ ...head, head_repository: { full_name: "someone/fork" } }], headRuns(R.REPO, H)), null);
  // A rerun of a finished workflow counts as unfinished again.
  assert.equal(waits({ ...open, id: 99 }), 99);
});

test("#2425: every workflow that the gate waits for wakes the gate when it ends", () => {
  const { on, jobs } = gatesYaml();
  const nameOf = (path) => /^name:\s*(.+)$/m.exec(readFileSync(join(root, path), "utf8"))[1].trim();
  assert.ok(resultWorkflows.length >= 13);
  assert.ok(on.workflow_run.types.includes("completed"));
  for (const path of new Set([...resultWorkflows, ...R.QUEUE_WORKFLOWS])) {
    assert.ok(on.workflow_run.workflows.includes(nameOf(path)), path);
    for (const conclusion of ["success", "failure", "cancelled", "timed_out", "skipped"]) for (const over of [{ event: "merge_group", head_branch: `gh-readonly-queue/main/pr-7-${OLD}` }, {}])
      assert.ok(gatesExpr(jobs.gates.if, wakeRun({ path, name: nameOf(path), conclusion, ...over })), `${path} ${conclusion} ${over.event ?? "pull_request"}`);
  }
});

// The queue with four (or size) groups, each built on the one before, and the CI of every commit. runs: commit -> its runs, which a test ends.
const stackReplay = (check, size = 4) => drainReplay(async (fx) => {
  const { pulls, base, commit, state } = fx;
  for (let number = pulls.length + 7; pulls.length < size; number++)
    pulls.push(pr({ number, base: { ...pr().base, sha: base }, head: { ...pr().head, sha: commit(`PR ${number}`, base), ref: `feature/${number}` } }));
  const heads = pulls.map((pull) => pull.head.sha), groups = [], runs = new Map(), gateRuns = new Map();
  for (const [i, head] of heads.entries()) groups.push(commit(`stacked ${i}`, groups.at(-1) ?? base, head));
  const branch = (i) => `gh-readonly-queue/main/pr-${pulls[i].number}-${groups[i - 1] ?? base}`;
  fx.setRefs(groups.map((sha, i) => ({ ref: `refs/heads/${branch(i)}`, object: { sha } })));
  // Every workflow of a commit runs since ten minutes.
  const start = (sha, n, over) => runs.set(sha, R.QUEUE_WORKFLOWS.map((path, i) => qrun(path, null, 1000 * n + i, "in_progress",
    { head_sha: sha, created_at: minutesAgo(10), run_started_at: minutesAgo(10), run_attempt: 1, ...over })));
  groups.forEach((sha, i) => start(sha, i + 1, { head_branch: branch(i) }));
  const find = (id) => [...runs.values()].flat().find((run) => run.id === id);
  const end = (sha, path, conclusion = "success") => Object.assign(runs.get(sha).find((run) => run.path === path), { status: "completed", conclusion, updated_at: new Date().toISOString() });
  const endAll = (sha, ...except) => { for (const run of runs.get(sha)) if (!except.includes(run.path)) end(sha, run.path); };
  state.override = (path, query) => {
    const injected = state.also?.(path, query);
    if (injected !== undefined) return injected;
    if (path === "/actions/runs" && runs.has(query.get("head_sha"))) return { workflow_runs: runs.get(query.get("head_sha")).filter((run) => !query.get("event") || run.event === query.get("event")) };
    const [, id, jobs] = /^\/actions\/runs\/(\d+)((?:\/attempts\/1)?\/jobs)?$/.exec(path) ?? [];
    // A gate run that wrote a status, for the question whether that status is older than the CI of the group.
    if (jobs && path === `/actions/runs/${id}/jobs` && gateRuns.has(id)) return { jobs: [{ name: "gates (event)", started_at: gateRuns.get(id) }] };
    const run = id && find(Number(id));
    if (!run) return;
    if (!jobs) return run;
    return { jobs: run.status === "completed" ? replayQueueJobs(run.path, [{ name: R.GUI_NOT_NEEDED_STEP, conclusion: "success" }])
      : [{ name: "work", status: "in_progress", conclusion: null, started_at: run.created_at, steps: [] }] };
  };
  // The completion of one run reaches the gate; the title is the subject of its wake.
  const wake = (sha, path) => ({ name: "workflow_run", wr: runs.get(sha).find((run) => run.path === path) });
  // What the run says itself: the requests that GitHub takes from the hourly budget (the apiBudget line). Before #2425 the line had
  // no such number; it is the same sum, because no request but GET /rate_limit was free.
  const charged = (out) => {
    const { apiRequests: { evaluator } } = JSON.parse(/^\{"apiBudget":.*$/m.exec(out)[0]);
    return evaluator.charged ?? Object.entries(evaluator.requests).reduce((n, [family, count]) => (["rate-limit", "graphql"].includes(family) ? n : n + count), 0);
  };
  // The report of the run is the job summary, and the apiBudget line stands only there.
  const go = async (id, options = {}) => {
    gateRuns.set(String(id), new Date().toISOString());
    const result = await fx.go(id, { ...options, env: { GITHUB_STEP_SUMMARY: fx.summary, ...options.env } });
    return { ...result, charged: charged(result.out) };
  };
  await check({ ...fx, go, heads, groups, runs, start, end, endAll, wake, branch });
}, { extraGroup: true });

test("#2425: a completed workflow of a group starts no evaluation until the last required one ends, and that one decides", async () => {
  await stackReplay(async ({ go, groups, end, endAll, wake, posts, statuses, requests }) => {
    const [ci, desktop] = [R.ANCHOR_WORKFLOW, ".github/workflows/desktop.yml"];
    endAll(groups[0], desktop);
    const early = await go(100, wake(groups[0], ci));
    assert.equal(early.code, 0, early.out);
    assert.equal(posts.size, 0, early.out);
    assert.match(early.out, /"skipped":"required workflow unfinished: desktop\.yml"/);
    assert.equal(evaluations(early.out, groups[0]), 0);
    assert.equal(requests.filter((path) => /\/jobs$|\/check-runs$/.test(path)).filter((path) => !/attempts\/1\/jobs$/.test(path)).length, 0, "no evidence of the group is read");
    // Successful, replaced (two hours), failed and timed-out gate runs: each list costs a request in every drain.
    assert.equal(requests.filter((path) => path === "/actions/workflows/merge-gates.yml/runs").length, 5);
    assert.ok(early.charged < 30, `${early.charged} charged requests`);
    // The last one ends: the same wake evaluates the group. The groups built on it still run and are left alone.
    end(groups[0], desktop);
    const last = await go(101, wake(groups[0], desktop));
    assert.equal(last.code, 0, last.out);
    assert.equal(statuses.get(groups[0])?.state, R.SUCCESS, last.out);
    assert.deepEqual([...posts.keys()], [groups[0]], last.out);
    // They finish in any order, and each result arrives although the earlier completions were answered without one.
    for (const i of [2, 1, 3]) endAll(groups[i]);
    for (const [n, i] of [[102, 2], [103, 1], [104, 3]]) {
      const result = await go(n, wake(groups[i], ci));
      assert.equal(result.code, 0, result.out);
    }
    assert.deepEqual(groups.map((sha) => statuses.get(sha)?.state), groups.map(() => R.SUCCESS));
  });
});

test("#2425: a group that finished before the one below it is evaluated again when that one finishes", async () => {
  await stackReplay(async ({ go, groups, endAll, wake, statuses }) => {
    const decided = (out, sha) => out.includes(`{"sha":"${sha}","group":`);
    // Group 2 is done first and gets its own evaluation. Group 1 still runs.
    endAll(groups[1]);
    const upper = await go(100, wake(groups[1], R.ANCHOR_WORKFLOW));
    assert.equal(upper.code, 0, upper.out);
    assert.deepEqual(groups.map((sha) => decided(upper.out, sha)), [false, true, false, false], upper.out);
    endAll(groups[0]);
    const lower = await go(101, wake(groups[0], R.ANCHOR_WORKFLOW));
    assert.equal(lower.code, 0, lower.out);
    assert.deepEqual(groups.map((sha) => decided(lower.out, sha)), [true, true, false, false], lower.out);
    assert.deepEqual(groups.map((sha) => statuses.get(sha)?.state), [R.SUCCESS, R.SUCCESS, undefined, undefined], lower.out);
  });
});

test("#2425: a failed workflow, an old list and an unreadable list still evaluate the group", async () => {
  const [ci, desktop] = [R.ANCHOR_WORKFLOW, ".github/workflows/desktop.yml"];
  await stackReplay(async ({ go, groups, end, wake, statuses }) => {
    end(groups[0], ci, "failure");
    const failed = await go(100, wake(groups[0], ci));
    assert.equal(failed.code, 0, failed.out);
    assert.ok(statuses.has(groups[0]), failed.out);
    assert.doesNotMatch(failed.out, new RegExp(`"sha":"${groups[0]}","skipped":"required`));
  });
  // The list still shows the last run as unfinished, although it ended: its own wake is the one served here.
  await stackReplay(async ({ go, groups, runs, endAll, wake, state, statuses }) => {
    endAll(groups[0]);
    let stale = 1;
    state.also = (path, query) => path === "/actions/runs" && query.get("head_sha") === groups[0] && stale-- > 0
      ? { workflow_runs: runs.get(groups[0]).map((run) => run.path === desktop ? { ...run, status: "in_progress", conclusion: null } : run) } : undefined;
    const result = await go(100, wake(groups[0], desktop));
    assert.equal(result.code, 0, result.out);
    assert.equal(statuses.get(groups[0])?.state, R.SUCCESS, result.out);
  });
  // The run cannot be read by its id.
  await stackReplay(async ({ go, groups, runs, endAll, wake, state, statuses }) => {
    endAll(groups[0], desktop);
    const open = runs.get(groups[0]).find((run) => run.path === desktop).id;
    state.also = (path) => path === `/actions/runs/${open}` ? null : undefined;
    const result = await go(100, wake(groups[0], ci));
    assert.equal(result.code, 0, result.out);
    assert.match(result.out, /"unfinishedLookup"/);
    assert.equal(statuses.get(groups[0])?.state, R.PENDING, result.out);
  });
});

test("#2425: the last completion decides although every run list of the evaluation is still old", async () => {
  const desktop = ".github/workflows/desktop.yml", repoChecks = R.DATA_SYNC.repoChecks;
  // The lists never catch up while the gate runs; a read by id knows the end. Two runs ended together, and this run serves both wakes.
  const old = (state, runs, sha, ...paths) => {
    let lists = 0;
    state.also = (path, query) => path === "/actions/runs" && query.get("head_sha") === sha && ++lists
      ? { workflow_runs: runs.get(sha).map((run) => paths.includes(run.path) ? { ...run, status: "in_progress", conclusion: null } : run) } : undefined;
    return () => lists;
  };
  await stackReplay(async ({ go, groups, runs, endAll, end, wake, state, statuses }) => {
    const sha = groups[0];
    endAll(sha, R.ANCHOR_WORKFLOW, desktop);
    end(sha, desktop, "failure");
    const lists = old(state, runs, sha, desktop);
    const result = await go(100, wake(sha, desktop));
    assert.equal(result.code, 0, result.out);
    assert.ok(lists() >= 2);
    assert.equal(statuses.get(sha)?.state, R.FAILURE, result.out);
    assert.match(statuses.get(sha).description, /desktop\.yml failure/);
  });
  await stackReplay(async ({ go, heads, runs, start, endAll, wake, state, statuses, conditional, setRefs }) => {
    setRefs([]);
    const head = heads[0];
    start(head, 9, { event: "pull_request", head_branch: "feature/7", pull_requests: [{ number: 7 }] });
    endAll(head);
    const lists = old(state, runs, head, repoChecks);
    const result = await go(100, wake(head, repoChecks));
    assert.equal(result.code, 0, result.out);
    assert.ok(lists() >= 2 && conditional.some(({ path, matched }) => matched && path === "/actions/runs"), "a second old list, answered with 304");
    assert.equal(statuses.get(head)?.state, R.SUCCESS, result.out);
  });
  await stackReplay(async ({ go, groups, runs, endAll, wake, state, statuses }) => {
    endAll(groups[0]);
    const lists = old(state, runs, groups[0], desktop, repoChecks);
    const result = await go(100, wake(groups[0], desktop));
    assert.equal(result.code, 0, result.out);
    assert.ok(lists() >= 2);
    assert.equal(statuses.get(groups[0])?.state, R.SUCCESS, result.out);
  });
  // The confirmed end is the end of that attempt only: a list that already shows a rerun is the fresher one.
  await stackReplay(async ({ go, groups, runs, endAll, wake, state, statuses }) => {
    endAll(groups[0]);
    let lists = 0;
    state.also = (path, query) => path === "/actions/runs" && query.get("head_sha") === groups[0]
      ? { workflow_runs: runs.get(groups[0]).map((run) => run.path !== desktop ? run : { ...run, status: "in_progress", conclusion: null, run_attempt: lists++ ? 2 : 1 }) } : undefined;
    const result = await go(100, wake(groups[0], desktop));
    assert.equal(result.code, 0, result.out);
    assert.ok(lists >= 2);
    assert.equal(statuses.get(groups[0])?.state, R.PENDING, result.out);
  });
});

test("#2425: a PR outside the queue gets its evaluation after the reset when the budget ended on its last completion", async () => {
  const { main: wakeMain } = await import("../merge-gates-wake.mjs");
  await stackReplay(async ({ replay, heads, start, endAll, wake, state, posts, statuses, setRefs }) => {
    setRefs([]);
    const head = heads[0], reset = Math.ceil(Date.now() / 1000) + 600;
    start(head, 9, { event: "pull_request", head_branch: "feature/7", pull_requests: [{ number: 7 }] });
    endAll(head);
    let remaining = 0;
    state.also = (path) => path === "/rate_limit" ? { resources: { core: { remaining, limit: 5000, reset } } } : undefined;
    const last = wake(head, R.ANCHOR_WORKFLOW);
    const limited = await replay(last.wr, last.name);
    assert.equal(limited.code, 1, limited.out);
    assert.deepEqual(parseWakeNote(limited.out).targets, [{ queue_head: head }]);
    assert.equal(posts.size, 0);
    remaining = 5000;
    // The wake workflow reads the annotation of the finished run and dispatches the next one.
    const dispatched = async (result, source, job, prefix) => {
      const out = [];
      const event = { id: 9, path: ".github/workflows/merge-gates.yml", head_branch: "main", run_attempt: 1, head_repository: { full_name: R.REPO }, ...source };
      await wakeMain({ RUN_ID: "9", GITHUB_REPOSITORY: R.REPO }, { event, now: () => (reset + 60) * 1000, wait: async () => {}, gh: {
        get: async (path) => path.includes("/jobs?") ? { jobs: [{ id: 10, name: job, conclusion: source.conclusion }] }
          : path.includes("/annotations") ? [{ message: result.out.split("\n").find((line) => line.startsWith(prefix)).split("::").at(-1) }] : { workflow_runs: [] },
        post: async (_, { inputs }) => { out.push(Object.fromEntries(Object.entries(inputs).map(([key, value]) => [key, String(value)]))); } } });
      assert.equal(out.length, 1);
      return out[0];
    };
    const recovery = await dispatched(limited, { conclusion: "failure" }, "gates (event)", "::error title=merge-gates retry");
    const swept = await replay(undefined, "workflow_dispatch", recovery);
    assert.equal(swept.code, 0, swept.out);
    assert.equal(posts.has(head), false, "the sweep covers only the queue");
    assert.equal(recovery.recover_pr, "true", "so the PR batch follows it");
    const batch = await dispatched(swept, { conclusion: "success", event: "workflow_dispatch", display_title: `merge-gates recovery ${recovery.queue_reset} with PR batch` },
      "gates (sweep)", "::notice title=merge-gates PR handoff");
    const done = await replay(undefined, "workflow_dispatch", batch);
    assert.equal(done.code, 0, done.out);
    assert.equal(statuses.get(head)?.state, R.SUCCESS, done.out);
  });
});

test("#2425: a success is never kept because a workflow runs again", async () => {
  await stackReplay(async ({ go, groups, endAll, runs, wake, statuses }) => {
    endAll(groups[0]);
    await go(100, wake(groups[0], R.ANCHOR_WORKFLOW));
    assert.equal(statuses.get(groups[0])?.state, R.SUCCESS);
    // The same workflow runs again, and another one of the group completes once more.
    Object.assign(runs.get(groups[0]).find((run) => run.path.endsWith("/desktop.yml")), { status: "in_progress", conclusion: null });
    const result = await go(101, wake(groups[0], R.ANCHOR_WORKFLOW));
    assert.equal(result.code, 0, result.out);
    assert.equal(statuses.get(groups[0])?.state, R.PENDING, result.out);
  });
});

test("#2425: a PR head waits for its last required workflow too, but a comment, a lifecycle event and a dispatch do not", async () => {
  await stackReplay(async ({ go, heads, start, endAll, end, wake, posts, statuses, setRefs, replay }) => {
    setRefs([]);
    const [ci, repoChecks] = [R.ANCHOR_WORKFLOW, R.DATA_SYNC.repoChecks], head = heads[0];
    start(head, 9, { event: "pull_request", head_branch: "feature/7", pull_requests: [{ number: 7 }] });
    endAll(head, repoChecks);
    const early = await go(100, wake(head, ci));
    assert.equal(early.code, 0, early.out);
    assert.equal(posts.size, 0, early.out);
    // What is not a completion brings evidence of its own.
    const comment = await go(101);
    assert.ok(posts.has(head), comment.out);
    statuses.clear();
    const lifecycle = await go(102, { name: "workflow_run", wr: { ...wake(head, ci).wr, path: PROBE, name: "merge-gates probe" } });
    assert.ok(posts.has(head), lifecycle.out);
    statuses.clear();
    const manual = await replay(undefined, "workflow_dispatch", { pr: "7" });
    assert.ok(posts.has(head), manual.out);
    statuses.clear();
    end(head, repoChecks);
    const last = await go(103, wake(head, repoChecks));
    assert.equal(last.code, 0, last.out);
    assert.ok(posts.has(head), last.out);
  });
});

test("#2425: recoveries for one budget reset sweep the queue once", async () => {
  await stackReplay(async ({ replay, state, endAll, groups, requests, statuses }) => {
    for (const sha of groups) endAll(sha);
    const reset = "2026-12-23T11:27:07.000Z", title = `merge-gates recovery ${reset}`;
    let done = [], refuse = false;
    state.also = (path, query) => {
      if (path !== "/actions/workflows/merge-gates.yml/runs" || query.get("event") !== "workflow_dispatch") return;
      assert.equal(query.get("status"), "success");
      assert.equal(query.get("created"), `>=${reset}`);
      return refuse ? null : { workflow_runs: done };
    };
    const go = async (id, inputs = {}) => {
      const result = await replay(undefined, "workflow_dispatch", { queue_recovery: "start", queue_reset: reset, wake: "1", ...inputs }, undefined, { GITHUB_RUN_ID: String(id) });
      assert.equal(result.code, 0, result.out);
      if (id === 1) assert.deepEqual(groups.map((sha) => statuses.get(sha)?.state), groups.map(() => R.SUCCESS));
      return { swept: /"sweep":"queue"/.test(result.out), reads: requests.length, out: result.out };
    };
    // Eight were dispatched in the same second. The publishers run one after the other.
    const swept = [];
    for (let id = 1; id <= 8; id++) {
      const result = await go(id);
      if (result.swept) swept.push(id);
      else assert.ok(result.reads <= 3, `${result.reads} requests: ${result.out}`);
      done.push({ id, display_title: title, conclusion: "success" });
    }
    assert.deepEqual(swept, [1]);
    // One that hands on the PR batch is not answered by one that does not, but the other way round it is.
    assert.equal((await go(9, { recover_pr: true })).swept, true);
    done = [{ id: 9, display_title: `${title} with PR batch`, conclusion: "success" }];
    assert.equal((await go(10, { recover_pr: true })).swept, false);
    assert.equal((await go(11)).swept, false);
    // The next reset, the run itself, and a list that cannot be read prove nothing.
    done = [{ id: 1, display_title: "merge-gates recovery 2026-12-23T12:27:07.000Z", conclusion: "success" }, { id: 12, display_title: title, conclusion: "success" }];
    assert.equal((await go(12)).swept, true);
    refuse = true;
    assert.equal((await go(13)).swept, true);
  });
});

test("#2425: an hour with 8 merges and four groups in the queue costs less than half the hourly budget", async (t) => {
  // Half an hour is replayed. Four groups, each built on the one before, are always in the queue; one merges every 7.5 minutes and
  // the next one enters. The queue workflows of a group end one after the other in its 30 minutes, and those of a PR head in the 15
  // minutes before its group enters. The gate runs one drain at a time; the hour measured on 2026-12-23 from 13:00 UTC had 44, so
  // here 22 share the completions. The number is the "charged" one of each apiBudget line.
  const DRAINS = 22, LIMIT = 5000, SLOT = 0.25, workflows = R.QUEUE_WORKFLOWS;
  await stackReplay(async ({ go, state, groups, heads, start, end, wake, statuses, setRefs, pulls, branch, git }) => {
    const enters = (i) => (i - 3) * SLOT, ends = [];
    const spread = (sha, from, to, title) => workflows.forEach((path, j) => ends.push({ at: from + (to - from) * (j + 1) / workflows.length, sha, path, title }));
    groups.forEach((sha, i) => spread(sha, enters(i), enters(i) + 4 * SLOT - 0.05, `merge-gates group ${sha} ${branch(i)}`));
    heads.forEach((sha, i) => {
      start(sha, 11 + i, { event: "pull_request", head_branch: `feature/${pulls[i].number}`, pull_requests: [{ number: pulls[i].number }] });
      spread(sha, enters(i) - 2 * SLOT, enters(i), `merge-gates PR head ${sha}`);
    });
    // What ended before the replay starts.
    for (const { at, sha, path } of ends) if (at <= 0) end(sha, path);
    let merged = 0, id = 100;
    const costs = [];
    for (let n = 1; n <= DRAINS; n++) {
      const time = n / DRAINS;
      setRefs(groups.map((sha, i) => ({ ref: `refs/heads/${branch(i)}`, object: { sha } })).filter((_, i) => i >= merged && enters(i) < time));
      const now = ends.filter(({ at }) => at > (n - 1) / DRAINS && at <= time).sort((a, b) => a.at - b.at);
      for (const { sha, path } of now) end(sha, path);
      const own = now.pop();
      state.wakes.push(...now.map(({ title }) => ({ id: ++id, title, at: 0.1, ended: 0.05 })));
      const result = await go(++id, wake(own.sha, own.path));
      assert.equal(result.code, 0, result.out);
      costs.push(result.charged);
      // GitHub merges a group as soon as its gate and its CI are green.
      while (enters(merged) + 4 * SLOT - 0.05 <= time && statuses.get(groups[merged])?.state === R.SUCCESS) {
        git("update-ref", "refs/heads/main", groups[merged]);
        Object.assign(pulls[merged], { state: "closed", merged_at: new Date().toISOString(), merge_commit_sha: groups[merged] });
        merged++;
      }
    }
    assert.equal(merged, 4, "no group waits for a result that an earlier completion should have brought");
    const total = costs.reduce((a, b) => a + b, 0);
    t.diagnostic(`half an hour: ${total} charged requests in ${costs.length} drains (${costs.join(", ")})`);
    assert.ok(2 * total < LIMIT / 2, `${2 * total} charged requests in an hour, half of the budget is ${LIMIT / 2}`);
  }, 8);
});

// ---- #2791: a native "changes requested" of the trusted account or the reviewer App holds the gate ----
const MAINTAINER = { ...R.TRUSTED, type: "User" };
// Nobody else counts, whatever role GitHub reports, and neither does an account that only looks like one of the two.
const NOT_COUNTED = [
  ...["OWNER", "MEMBER", "COLLABORATOR", "CONTRIBUTOR", "NONE"].map((role, i) => [{ login: `other-${i}`, id: 20 + i, type: "User" }, role]),
  [{ ...MAINTAINER, id: 30 }, "OWNER"],
  [{ ...APP_BOT, id: 31 }, "NONE"],
  [{ ...APP_BOT, type: "User" }, "COLLABORATOR"],
];
const nativeReview = (user, state, commit_id, day, author_association = "NONE") =>
  ({ user, state, author_association, body: "", commit_id, submitted_at: `2026-11-0${day}T00:00:00Z` });

test("#2791 replay: a change request of the trusted account fails head and group until approval or dismissal; the App's only at its head; nobody else's ever", async () => {
  await gateReplay(async ({ replay, posts, statuses, intercept, setRefs, refs, headRun, first, second, group, descendant }) => {
    setRefs([refs[0], refs[1]]);
    let reviews = [];
    intercept((path) => path === "/pulls/7/reviews" ? reviews
      : [first, group, descendant].some((sha) => path === `/commits/${sha}/status`)
        ? { statuses: statuses.has(path.split("/")[2]) ? [statuses.get(path.split("/")[2])] : [] } : undefined);
    const probe = { ...headRun, path: ".github/workflows/merge-gates-probe.yml", event: "pull_request_review" };
    const evaluate = async (...list) => {
      reviews = list;
      const result = await replay(probe);
      assert.equal(result.code, 0, result.out);
      return [first, group, descendant].map((sha) => posts.get(sha));
    };
    const passes = [R.SUCCESS, R.SUCCESS, R.SUCCESS], fails = [R.FAILURE, R.FAILURE, R.FAILURE];
    // Written for an older commit: it stands all the same.
    const request = nativeReview(MAINTAINER, "CHANGES_REQUESTED", OLD, 1);
    assert.deepEqual(await evaluate(), passes);
    assert.deepEqual(await evaluate(request), fails);
    assert.match(statuses.get(first).description, /^changes requested by guanbear/);
    for (const sha of [group, descendant]) assert.match(statuses.get(sha).description, /^#7: changes requested by guanbear/);
    assert.ok(!posts.has(second), "the other member's head is not judged by this review");
    assert.deepEqual(await evaluate({ ...request, state: "DISMISSED" }), passes, "dismissed");
    assert.deepEqual(await evaluate(request, nativeReview(MAINTAINER, "COMMENTED", first, 2)), fails, "a comment does not lift it");
    assert.deepEqual(await evaluate(request, nativeReview(MAINTAINER, "APPROVED", first, 2)), passes, "its approval");
    assert.deepEqual(await evaluate(request, nativeReview(APP_BOT, "APPROVED", first, 2)), fails, "another account's approval");

    assert.deepEqual(await evaluate(nativeReview(APP_BOT, "CHANGES_REQUESTED", first, 1)), fails, "the App at its head");
    assert.match(statuses.get(first).description, /^changes requested by modelplan-reviewer\[bot\]/);
    assert.deepEqual(await evaluate(nativeReview(APP_BOT, "CHANGES_REQUESTED", OLD, 1)), passes, "the App at another commit");

    for (const [user, role] of NOT_COUNTED)
      assert.deepEqual(await evaluate(nativeReview(user, "CHANGES_REQUESTED", first, 1, role)), passes, `${user.login} ${user.id} ${user.type} ${role}`);
  });
});

test("#2791 replay: across a push, the trusted account's change request stands and the reviewer App's counts no more", async () => {
  await gateReplay(async ({ replay, posts, intercept, setRefs, pulls, headRun, first, commit }) => {
    setRefs([]);
    let reviews = [];
    intercept((path) => path === "/pulls/7/reviews" ? reviews : undefined);
    const evaluate = async () => {
      const head = pulls[0].head.sha;
      const result = await replay({ ...headRun, head_sha: head });
      assert.equal(result.code, 0, result.out);
      return posts.get(head);
    };
    for (const [label, user, afterPush] of [["trusted", MAINTAINER, R.FAILURE], ["reviewer App", APP_BOT, R.SUCCESS]]) {
      pulls[0].head.sha = first;
      const request = nativeReview(user, "CHANGES_REQUESTED", first, 1);
      reviews = [request];
      assert.equal(await evaluate(), R.FAILURE, `${label}: at the reviewed head`);
      const pushed = commit(`pushed after ${label}`, first);
      pulls[0].head.sha = pushed;
      assert.equal(await evaluate(), afterPush, `${label}: after the push`);
      // The same account approves the new head, or the request is dismissed.
      reviews = [request, nativeReview(user, "APPROVED", pushed, 2)];
      assert.equal(await evaluate(), R.SUCCESS, `${label}: approved`);
      reviews = [{ ...request, state: "DISMISSED" }];
      assert.equal(await evaluate(), R.SUCCESS, `${label}: dismissed`);
    }
    // A request of the App for the new head counts, and a later review of an older head does not replace it.
    const pushed = pulls[0].head.sha;
    reviews = [nativeReview(APP_BOT, "CHANGES_REQUESTED", pushed, 1), nativeReview(APP_BOT, "APPROVED", first, 2)];
    assert.equal(await evaluate(), R.FAILURE);
  });
});

// #2425 lets a wake wait for the commit's last required workflow, but only while the commit has no success to lose.
test("#2791: a change request withdraws a success although a required workflow of the commit runs again", async () => {
  await stackReplay(async ({ go, heads, runs, start, endAll, wake, state, statuses, setRefs }) => {
    setRefs([]);
    const head = heads[0];
    start(head, 9, { event: "pull_request", head_branch: "feature/7", pull_requests: [{ number: 7 }] });
    endAll(head);
    const green = await go(100, wake(head, R.ANCHOR_WORKFLOW));
    assert.equal(statuses.get(head)?.state, R.SUCCESS, green.out);
    Object.assign(runs.get(head).find((run) => run.path === R.DATA_SYNC.repoChecks), { status: "in_progress", conclusion: null });
    state.also = (path) => path === "/pulls/7/reviews" ? [nativeReview(MAINTAINER, "CHANGES_REQUESTED", head, 1)] : undefined;
    // The wake of the review's probe: it names only the head, like the completion of a workflow.
    const probed = { ...wake(head, R.ANCHOR_WORKFLOW).wr, path: PROBE, name: "merge-gates probe", event: "pull_request_review" };
    const result = await go(101, { name: "workflow_run", wr: probed });
    assert.equal(result.code, 0, result.out);
    assert.equal(statuses.get(head)?.state, R.FAILURE, result.out);
    assert.match(statuses.get(head).description, /^changes requested by guanbear/);
  });
});

test("#2791: the trusted account's change request, approval and dismissal start the probe on any commit; others' requests do not", () => {
  const ev = (action, state, login, author_association) => ({ github: { event_name: "pull_request_review", repository: "modelplan/modelplan",
    event: { action, changes: { body: { from: null } }, pull_request: { head: { sha: H, repo: { full_name: "modelplan/modelplan" } } },
      review: { user: { login, id: 21 }, state, author_association, commit_id: OLD, body: "please change this" } } } });
  for (const [action, state] of [["submitted", "changes_requested"], ["submitted", "approved"], ["dismissed", "dismissed"]]) {
    assert.equal(probeIf(ev(action, state, R.TRUSTED.login, "NONE")), true, state);
    for (const role of ["OWNER", "MEMBER", "COLLABORATOR", "CONTRIBUTOR", "NONE"])
      assert.equal(probeIf(ev(action, state, "passer-by", role)), false, `${state} ${role}`);
    assert.equal(probeIf(ev(action, state, APP_BOT.login, "NONE")), true, `${state} by the App`);
  }
  assert.equal(probeIf(ev("submitted", "commented", R.TRUSTED.login, "OWNER")), false, "a comment changes nothing");
});

for (const change of ["retarget", "rewind"]) {
  test(`#3393: the gate requires a new build after a ${change} at the same head`, async () => {
    await gateReplay(async ({ replay, posts, statuses, intercept, setCompiled, first, base, pulls, git, commit }) => {
      const [upper, parent] = pulls;
      const earlier = commit("earlier parent", base);
      const current = commit("parent", earlier);
      // Preserve the PR number and head while changing only the live comparison.
      upper.head.sha = git("commit-tree", `${first}^{tree}`, "-m", "upper", "-p", current);
      const head = upper.head.sha;
      parent.head.sha = current;
      upper.base = { ...parent.head };
      upper.stack = parent.stack = { number: 1 };
      upper.merged_at = parent.merged_at = null;
      setCompiled(head);
      let builtAgainst = `parent:${current}`;
      const mac = run(R.MAC_PR_WORKFLOW, "success", 9000, "completed", {
        head_sha: head, run_attempt: 1, display_title: `mac pr #7 @ ${head}`,
      });
      intercept((path, query) => {
        if (path === "/stacks" && upper.stack) return [{
          id: 1, number: 1, open: true, base: parent.base, pull_requests: [parent, upper],
        }];
        if (path === "/actions/runs" && query.get("head_sha") === head)
          return { workflow_runs: [run(R.ANCHOR_WORKFLOW, "success", 20, "completed", { head_sha: head }), mac] };
        if (path === "/actions/runs/9000/attempts/1/jobs") return { total_count: 1, jobs: [{
          id: 1, run_id: 9000, head_sha: head, name: "mac / build", status: "completed", conclusion: "success", run_attempt: 1,
          steps: [{ name: `Mac comparison base ${builtAgainst}`, conclusion: "success" }],
        }] };
        if (path === "/issues/7/comments") return [{ ...comment(v("merge", head, "macrev2")), created_at: "2026-11-04T00:00:00Z" }];
        if (path === `/compare/${upper.base.sha}...${head}`) return { files: [
          file("desktop/native/Package.swift"), ...(upper.base.sha !== current ? [file("desktop/native/ModelPlanSettings/Package.swift")] : []),
        ] };
      });
      const judged = async () => {
        const result = await replay(mac);
        assert.equal(result.code, 0, result.out);
        return `${posts.get(head)} ${statuses.get(head)?.description}`;
      };
      assert.match(await judged(), /^success /);
      if (change === "retarget") {
        parent.state = "closed";
        delete upper.stack;
        upper.base = parent.base;
      } else {
        parent.head.sha = earlier;
        upper.base = { ...parent.head };
      }
      assert.match(await judged(), /^pending .*current comparison base/);
      builtAgainst = `${change === "retarget" ? "main" : "parent"}:${upper.base.sha}`;
      assert.match(await judged(), /^success /);
    });
  });
}

test("#3032: the gate script reads the mac pr build-and-test job and the reviewer App's approval of a changed proof file", async () => {
  const APP = { login: R.REVIEWER_APP.login, id: R.REVIEWER_APP.id, type: "Bot" };
  for (const proof of [false, true]) {
    await gateReplay(async ({ replay, posts, statuses, intercept, setCompiled, first, base }) => {
      setCompiled(first);
      let conclusion = "failure", reviews = [], builtAgainst = `main:${base}`;
      const mac = run(R.MAC_PR_WORKFLOW, "success", 9000, "completed", { head_sha: first, run_attempt: 1, display_title: `mac pr #7 @ ${first}` });
      intercept((path, query) => {
        if (path === "/actions/runs" && query.get("head_sha") === first) return { workflow_runs: [run(R.ANCHOR_WORKFLOW, "success", 20, "completed", { head_sha: first }), mac] };
        if (path === "/actions/runs/9000/attempts/1/jobs") return { total_count: 1, jobs: [{ id: 1, run_id: 9000, head_sha: first, name: "mac / build", status: "completed", conclusion, run_attempt: 1, steps: [
          { name: `Mac comparison base ${builtAgainst}`, conclusion: "success" }, { name: "Build", conclusion: "success" },
        ] }] };
        if (path === "/issues/7/comments") return [{ ...comment(v("merge", first, "macrev2")), created_at: "2026-11-04T00:00:00Z" }];
        if (path === "/pulls/7/reviews") return reviews;
        if (path.startsWith("/compare/") && path.endsWith(`...${first}`)) return { files: [file(proof ? "scripts/mac-compile/run.sh" : "desktop/native/Package.swift", { patch: "@@ -1 +1 @@\n-a\n+b" })] };
      });
      const judged = async () => {
        const result = await replay();
        assert.equal(result.code, 0, result.out);
        return `${posts.get(first)} ${statuses.get(first)?.description}`;
      };
      assert.match(await judged(), /^failure .*mac build and tests failure at this head/);
      conclusion = "success";
      builtAgainst = `main:${"b".repeat(40)}`;
      assert.match(await judged(), /^pending .*current comparison base/);
      builtAgainst = `main:${base}`;
      if (!proof) return assert.match(await judged(), /^success /);
      assert.match(await judged(), /^pending .*needs the reviewer App's approval of this head/);
      reviews = [{ id: 1, user: APP, state: "APPROVED", commit_id: first, submitted_at: "2026-11-04T01:00:00Z", body: `CODEX-TRANSLATOR: ${"f".repeat(64)}` }];
      assert.match(await judged(), /^success /);
    });
  }
});

test("#3594: a process change that reaches a gate path lands only on a merge of its independent review at the exact head", () => {
  const gated = [file("scripts/merge-gates/rules.mjs")], labelled = pr({ labels: [{ name: "process" }] });
  const own = (word, sha = H) => comment(`Independent review of ${sha}\n\n> a finding\n\nVERDICT: ${word}${word === "block" ? ` at ${sha}` : ""}`);
  const gate = (comments, { p = labelled, files = gated, filesComplete } = {}) => evalPr({ p, files, filesComplete, comments: [comment(v("merge", p.head.sha, "macrev2")), ...comments] });
  const asks = /independent review/i;
  assert.equal(gate([own("merge")]).state, R.SUCCESS, gate([own("merge")]).why);
  // #3571: queued before the verdict, and ready by hand, are the same head without one. The group fails on it too.
  const unreviewed = gate([]);
  assert.equal(unreviewed.state, R.PENDING);
  assert.match(unreviewed.why, asks);
  const fenced = comment(`Independent review of ${H}\n\n> - ~~~text\n> - ~~~\n\nVERDICT: merge`);
  assert.match(gate([fenced]).why, /review contains a code block; post it again without one/);
  assert.doesNotMatch(unreviewed.why, /code block/);
  assert.equal(gate([own("merge"), fenced]).state, R.SUCCESS);
  assert.equal(gate([fenced, own("merge")]).state, R.SUCCESS);
  assert.equal(R.evaluateGroup({ steps: [{ pr: 7, prResult: unreviewed, mergeProof: { ok: true } }], queueRuns: greenQueue }).state, R.FAILURE);
  for (const comments of [[own("block")], [own("block"), own("merge")], [own("merge"), own("block")]]) assert.equal(gate(comments).state, R.FAILURE, gate(comments).why);
  // A push after the merge verdict.
  assert.equal(gate([own("merge")], { p: { ...labelled, head: { ...labelled.head, sha: OLDER } } }).state, R.PENDING);
  for (const no of [comment(`Independent review of ${H}\n\n\`\`\`\nVERDICT: merge\n\`\`\``), comment(`Independent review of ${H}\n\n> VERDICT: merge`), comment(`A note\n\nVERDICT: merge`), { ...own("merge"), user: { login: "someone", id: 1 } }])
    assert.equal(gate([no]).state, R.PENDING, no.body);
  assert.equal(gate([], { p: pr({ body: "Process change: yes" }), files: [file("AGENTS.md")] }).state, R.PENDING);
  // A renamed or copied file counts by both of its paths; an incomplete list needs the review.
  const moved = (previous_filename, filename, status = "renamed") => [file(filename, { status, previous_filename })];
  for (const status of ["renamed", "copied"]) {
    const routine = gate([], { files: moved("docs/agents/lander.md", "docs/agents/landing.md", status) });
    assert.doesNotMatch(routine.why, asks);
    for (const [from, to] of [["scripts/merge-gates/rules.mjs", "docs/a.md"], ["docs/a.md", "scripts/merge-gates/new.mjs"], [undefined, "docs/a.md"]])
      assert.match(gate([], { files: moved(from, to, status) }).why, asks, `${status} ${from} -> ${to}`);
  }
  assert.match(gate([], { files: [file("docs/a.md")], filesComplete: false }).why, asks);
  // Silent for every other pull request: no process mark, a routine process change, a test file.
  for (const other of [{ p: pr() }, { p: pr({ body: "Process change: no" }) }, { files: [file("docs/agents/lander.md")] }, { files: [file("scripts/tests/x.test.mjs")] }]) {
    const result = gate([], other);
    assert.equal(result.state, R.SUCCESS, result.why);
    assert.doesNotMatch(result.why, asks);
  }
});

test("#3594: an independent block holds its head whatever the label or the description say afterwards", () => {
  const gated = [file("scripts/merge-gates/rules.mjs")], green = comment(v("merge", H, "macrev2"));
  const own = (word, sha = H) => comment(`Independent review of ${sha}\n\n> a finding\n\nVERDICT: ${word}${word === "block" ? ` at ${sha}` : ""}`);
  const both = (p, comments, files = gated) => {
    const prResult = evalPr({ p, files, comments: [green, ...comments] });
    return [prResult, R.evaluateGroup({ steps: [{ pr: 7, prResult, mergeProof: { ok: true } }], queueRuns: greenQueue })];
  };
  const process = [{ name: "process" }];
  const marks = { line: pr({ body: "Process change: yes" }), "line says no": pr({ body: "Process change: no" }), "line removed": pr({ body: "" }), label: pr({ labels: process }), "label removed": pr({ labels: [] }) };
  for (const [name, p] of Object.entries(marks)) for (const comments of [[own("block")], [own("block"), own("merge")]])
    for (const result of both(p, comments)) {
      assert.equal(result.state, R.FAILURE, `${name}: ${result.why}`);
      assert.match(result.why, /independent review says block/, name);
    }
  // Unrelated: no independent review, one of another head, one from an untrusted account. No merge is asked for either.
  for (const comments of [[], [own("block", OLDER)], [{ ...own("block"), user: { login: "someone", id: 1 } }]]) for (const files of [gated, [file("scripts/tool.mjs")]])
    for (const result of both(pr(), comments, files)) {
      assert.equal(result.state, R.SUCCESS, result.why);
      assert.doesNotMatch(result.why, /independent review/i);
    }
});

test("#3594 and #3973: any block holds the head and only a final bare merge can approve", () => {
  const said = (...bodies) => R.independentVerdict(R.feed(bodies.map((b) => comment(b)), []), H);
  const of = (...rest) => [`Independent review of ${H}`, "", ...rest].join("\n");
  const merge = "VERDICT: merge", block = `VERDICT: block at ${H}`;
  for (const [body, want] of [
    [of(merge), "merge"], [of(`${merge}  `, "", ""), "merge"], [of(merge).replaceAll("\n", "\r\n"), "merge"], [of(`${merge} at ${H}`), "merge"],
    [of(block), "block"], [of("VERDICT: block"), "block"],
    // Blocks anywhere win. Only the last non-empty line can approve.
    [of(merge, "Review incomplete."), null], [of("VERDICT: block", "is how a block looks.", merge), "block"], [of(merge, block), "block"],
    // Any fence line prevents approval, even when the example is closed.
    [of("```", block, "```", merge), "block"], [of("```", merge, "```", block), "block"], [of("```", merge, "```"), null], [of("```", block, "```"), "block"],
    [of("````", "```", block, "```", "````", merge), "block"], [of("~~~", "```", merge, "~~~", "Review incomplete."), null],
    [of("````", "```", merge), null], [of("```", "``` text", merge), null], [of("```inline``` code", merge), null],
    [of("```", merge, "```", "Review incomplete."), null], [of("```", merge, "```", merge), null],
    [of("```", `VERDICT: block at ${OLD}`, "```", merge), null], [of(merge, "```", "example", "```"), null],
    [of(`> ${merge}`), null], [of(`    ${merge}`), null], [of(`${merge} once the finding is repaired`), null],
    // The reviewed head: whole, the only one in the first line, and the one in the verdict.
    [`Independent review of ${H.slice(0, 12)}\n\n${merge}`, null], [`Independent review of ${H}0\n\n${merge}`, null],
    [`Independent review of ${OLD}, not ${H}\n\n${merge}`, null], [`Independent review\n\n${H}\n\n${merge}`, null],
    [`Independent review of ${OLD.slice(0, 9)}, not ${H}\n\n${merge}`, null], [`Independent review of ${H} is still open\n\n${merge}`, null],
    [of(`VERDICT: block at ${OLD}`), null], [of(`VERDICT: merge at ${H.slice(0, 12)}`), null],
  ]) assert.equal(said(body), want, body);
  // A block wins over a merge in either order, including in an example.
  assert.equal(said(of(merge), of(block)), "block");
  assert.equal(said(of(block), of(merge)), "block");
  assert.equal(said(of("```", block, "```", "Review incomplete."), of(merge)), "block");
  // Replay the outcomes through both gates.
  const gate = (...bodies) => {
    const prResult = evalPr({ p: pr({ labels: [{ name: "process" }] }), files: [file("scripts/merge-gates/rules.mjs")], comments: [comment(v("merge", H, "macrev2")), ...bodies.map((body) => comment(body))] });
    return [prResult.state, R.evaluateGroup({ steps: [{ pr: 7, prResult, mergeProof: { ok: true } }], queueRuns: greenQueue }).state];
  };
  assert.deepEqual(gate(of(merge, "Review incomplete.")), [R.PENDING, R.FAILURE]);
  const intro = "Review incomplete. Expected comment source:";
  const unfinished = [intro, "````markdown", "```text", merge];
  for (const body of [of(...unfinished), of(...unfinished, "```", "````", merge)]) {
    assert.equal(said(body), null);
    assert.deepEqual(gate(body), [R.PENDING, R.FAILURE]);
  }
  assert.deepEqual(gate(of(intro, merge)), [R.SUCCESS, R.SUCCESS]);
  for (const suffix of ["  ", "\t"]) {
    const refusal = `Independent review of ${H}${suffix}\n\n${block}`;
    assert.deepEqual(gate(of(merge), refusal), [R.FAILURE, R.FAILURE], JSON.stringify(suffix));
  }
  assert.deepEqual(gate(of(merge), of(`__${block}__`)), [R.FAILURE, R.FAILURE]);
  assert.equal(said(of(`__VERDICT: block at ${OLD}__`)), null);
  assert.deepEqual(gate(of("```", merge, "```", merge)), [R.PENDING, R.FAILURE]);
  assert.deepEqual(gate(of("```", block, "```", merge)), [R.FAILURE, R.FAILURE]);
  for (const review of [
    ["- Outer", "  - Inner", "    ```text", "    pending", "    ```"],
    ["1. Actual output:", "   - ```text", "     pending", "     ```"],
  ]) {
    const body = of(...review, "", "Expected output:", "```", merge, "```", "Review incomplete.");
    assert.equal(said(body), null);
    assert.deepEqual(gate(body), [R.PENDING, R.FAILURE]);
    assert.deepEqual(gate(body + "\n" + merge), [R.PENDING, R.FAILURE]);
  }
  for (const prefix of ["> ", "- ", "* ", "+ ", "1. ", "> 2. - **", "`", "__"]) {
    assert.equal(said(of(prefix + block, merge)), "block");
    assert.equal(said(of(prefix + `VERDICT: block at ${OLD}`, merge)), "merge");
    assert.equal(said(of(prefix + merge)), null);
    assert.equal(said(of(prefix + "~~~", merge)), null);
  }
  assert.deepEqual(gate(of(merge), of("> " + block)), [R.FAILURE, R.FAILURE]);
  // #3973: the second fence starts on a continuation of the numbered item.
  for (const indent of ["    ", "   "]) {
    const review = [
      "1. ```text", "   input", "   ```",
      "2. Actual output:", indent + "```text", "    pending", "   ```",
      "", "Expected output:", "```", merge, "```", "", "Review incomplete.",
    ];
    assert.equal(said(of(...review)), null, JSON.stringify(indent));
    assert.deepEqual(gate(of(...review)), [R.PENDING, R.FAILURE]);
    assert.equal(said(of(...review, "", merge)), null);
    assert.deepEqual(gate(of(...review, "", merge)), [R.PENDING, R.FAILURE]);
    assert.equal(said(of(...review, "", block)), "block");
    assert.deepEqual(gate(of(...review, "", block)), [R.FAILURE, R.FAILURE]);
  }
  // #3973: the second review blocks the same head after a fenced list item.
  const example = ["- ```text", "  example", "  ```"];
  assert.deepEqual(gate(of(merge), of(...example, "", block)), [R.FAILURE, R.FAILURE]);
  for (const [open, close] of [
    ["- ```text", "  ```"], ["10. ~~~", "    ~~~"], ["> ```", "> ```"], ["> - ~~~", ">   ~~~"],
  ]) {
    assert.equal(said(of(open, close.slice(0, -3) + block, close)), "block");
    assert.equal(said(of(open, close.slice(0, -3) + merge, close, block)), "block");
    assert.equal(said(of(merge), of(open, block, "more text")), "block");
  }
  assert.equal(said(of("```", block, "more text")), "block");
  assert.equal(said(of("- ```", block, "  ```", merge)), "block");
  assert.equal(said(of("> ```", block, "> ```", merge)), "block");
  assert.equal(said(of("- ```", "  example", "```", block, "```", merge)), "block");
  assert.equal(said(of("```", block, "> ```", merge)), "block");
  assert.equal(said(of("- ```", block, "```", merge)), "block");
  assert.equal(said(of("```", `VERDICT: block at ${OLD}`)), null);
});

test("release notes refusal is opt-in, recovers on a corrected body and yields to independent review", () => {
  const none = "Release notes: no visible change";
  const marker = `REVIEWED-NOTES: ${R.releaseNotesKey(pr({ body: none }), "on")}`;
  const check = (body, notesMode, extra = []) => evalPr({
    p: pr({ body }), notesMode, comments: [comment(`${marker}\n${v("merge", H, "macrev2")}`), ...extra],
  });
  for (const mode of [undefined, "", "off", "true", "ON"]) assert.equal(check("", mode).state, R.SUCCESS);
  assert.match(check("", "on").why, /Release notes declaration/);
  assert.equal(check(none, "on").state, R.SUCCESS);
  const block = comment(`Independent review of ${H}\n\nThe new menu is visible.\n\nVERDICT: block at ${H}`);
  assert.match(check(none, "on", [block]).why, /independent review says block/);
  assert.equal(check("Release notes (en): The menu now shows usage.\nRelease notes (zh): 菜单现在显示用量。", "on").state, R.PENDING);
});

test("#4497: a same-head review follows the normalized statement through edits and restoration", () => {
  const en = "Release notes (en): The menu now shows usage.";
  const zh = "Release notes (zh): 菜单现在显示用量。";
  const approved = `${en}\n${zh}`;
  const edited = "Release notes: no visible change";
  const merge = v("merge", H, "macrev2");
  const review = body => comment(`REVIEWED-NOTES: ${R.releaseNotesKey(pr({ body }), "on")}\n${merge}`);
  const check = (body, comments = [review(approved)]) => evalPr({ p: pr({ body }), comments, notesMode: "on" });
  assert.equal(check(approved).state, R.SUCCESS);
  assert.equal(check(edited).state, R.PENDING);
  assert.equal(check(approved).state, R.SUCCESS);
  assert.equal(check(`Other text\n${zh}  \r\n${en}\r\n`).state, R.SUCCESS);
  assert.equal(check(approved.replace("用量", "日期")).state, R.PENDING);
  assert.equal(check(approved, [comment(merge)]).state, R.PENDING);
  assert.equal(check(approved, [review(approved), comment(merge)]).state, R.SUCCESS);
  assert.equal(check(edited, [review(approved), comment(merge)]).state, R.PENDING);
  assert.equal(check(edited, [review(approved), review(edited)]).state, R.SUCCESS);
  assert.equal(check(edited, [review(edited), comment(v("block", H, "macrev2"))]).state, R.FAILURE);
});

test("#4554: the queue rejects a stale pass and a designer rejects the enlarged Deck snapshot", () => {
  const files = [file("desktop/official-visuals/dock/a.svg")];
  const designSource = "Design-source: " + "a".repeat(64);
  const review = (decision, evidence, source = designSource) => comment(
    `Design-conformance review\nDESIGN: ${decision} @ ${H}\nEVIDENCE: ${evidence}\n${source}`);
  const pass = review("pass", "the launch module matches the registered ignition");
  const fail = review("fail", "the enlarged Deck snapshot replaces the launch module");
  const evaluate = (comments, source = designSource) => evalPr({ files, designMode: "enforce", designSource: source, comments });
  assert.equal(evaluate([pass]).state, R.SUCCESS);
  assert.equal(evaluate([fail]).state, R.FAILURE);
  assert.equal(evaluate([pass, fail]).state, R.FAILURE);
  const changed = "Design-source: " + "b".repeat(64);
  assert.equal(evaluate([pass], changed).state, R.FAILURE);
  assert.equal(evaluate([pass, review("pass", "rechecked ignition", changed)], changed).state, R.SUCCESS);
  const legacy = review("pass", "old review", "");
  const removed = evaluate([pass], null);
  assert.equal(removed.state, R.FAILURE);
  assert.match(removed.why, /without a Design-source line/);
  assert.equal(evaluate([pass, legacy], null).state, R.SUCCESS);
  assert.equal(evaluate([legacy]).state, R.FAILURE);
  assert.equal(evalPr({ files, designMode: "enforce", comments: [legacy] }).state, R.SUCCESS);
});

test("#4554: a report-only issue read failure leaves the gate publishable", async () => {
  await gateReplay(async ({ replay, pulls, posts, first }) => {
    pulls[0].body = "Closes #4126";
    const result = await replay();
    assert.equal(result.code, 0, result.out);
    assert.match(result.out, /"designReport":"unavailable"/);
    assert.equal(posts.get(first), R.SUCCESS);
  });
});

test("#4554 B1: the evaluator resolves against the parent of each queued entry", async () => {
  const image = "desktop/official-visuals/cockpit-baselines/launch/ignition.png";
  const mainFiles = {
    "docs/design-reference.md": `| Look | models / ignition / silver \`${image}\` | own pull request |\n`,
    [image]: "first frame",
  };
  for (const selected of [true, false]) {
    await gateReplay(async ({ replay, pulls, posts, descendant, intercept }) => {
      pulls[1].body = "Closes #4126\nVisual-change: Models";
      intercept(path => path === "/issues/4126" ? { number: 4126, body: "Design: ignition.png" } : undefined);
      const result = await replay(undefined, "workflow_dispatch", { group_sha: descendant }, undefined, { DESIGN_SOURCE_CHECK: "on" });
      assert.equal(result.code, 0, result.out);
      assert.equal(posts.get(descendant), selected ? R.FAILURE : R.SUCCESS, result.out);
      if (selected) assert.match(result.out, /queued parent changes the selected design/);
    }, { mainFiles, firstPaths: [selected ? image : "docs/adr/unrelated.md"], secondPaths: ["scripts/tool.mjs"] });
  }
});

// ---- Size of a pull request ----
const SIZE_WHY = "Why together: the reader and its two surfaces only work as one change.";
const many = (n, name = (i) => `scripts/tool-${i}.mjs`) => Array.from({ length: n }, (_, i) => file(name(i)));
const sized = (files, over = {}, more = {}) => R.evaluatePr({ pr: pr({ created_at: R.SIZE_SINCE, ...over }), items: R.feed([comment(v("merge"))]), files, runs: greenCi,
  statuses: [compileOk], verifiedEdge: () => false, conf, ...more });
const largeOk = [{ name: "large-ok" }];
const refused = (r, re) => {
  assert.equal(r.state, R.FAILURE, r.why);
  assert.match(r.why, re);
  assert.ok(r.why.split("; info:")[0].length <= 140, `the status cuts this off: ${r.why}`);
};

test("size: over 10 handwritten files the body says why they are together", () => {
  assert.equal(sized(many(10)).state, R.SUCCESS, sized(many(10)).why);
  refused(sized(many(11)), /^11 handwritten files, over 10: add the line "Why together: <reason, at least 30 characters>"/);
  assert.equal(sized(many(11), { body: SIZE_WHY }).state, R.SUCCESS);
  assert.equal(sized(many(11), { body: `**Why together:** ${"x".repeat(30)}` }).state, R.SUCCESS);
  for (const body of [`Why together: ${"x".repeat(29)}`, "Why together: <reason, at least 30 characters>", "Why together: `<reason, at least 30 characters>`",
    "Why together: <reason, at least 30 characters>.", "Why together: reason, at least 30 characters", "Why together: &lt;reason, at least 30 characters&gt;",
     `    ${SIZE_WHY}`, `<!-- ${SIZE_WHY} -->`, `\`\`\`\n${SIZE_WHY}\n\`\`\``]) {
    refused(sized(many(11), { body }), /over 10/);
  }
});

test("size: over 30 needs the reason and the label large-ok", () => {
  refused(sized(many(31)), /^31 handwritten files, over 30: add label large-ok; add the line "Why together:/);
  refused(sized(many(31), { body: SIZE_WHY }), /^31 handwritten files, over 30: the coordinator adds the label large-ok/);
  refused(sized(many(31), { labels: largeOk }), /^31 handwritten files, over 30: add the line "Why together:/);
  assert.equal(sized(many(31), { body: SIZE_WHY, labels: largeOk }).state, R.SUCCESS);
  assert.equal(sized(many(30), { body: SIZE_WHY }).state, R.SUCCESS);
});

test("size: the one-text files of the catalogue count as one", () => {
  const texts = many(60, (i) => `cli/internal/catalogue/i18n/messages/quota/quota.t${i}.json`);
  assert.equal(R.sizeProblem({ body: "" }, [...texts, ...many(9)]), null);
  assert.match(R.sizeProblem({ body: "" }, [...texts, ...many(10)]), /^11 handwritten files, over 10/);
  assert.match(R.sizeProblem({ body: "" }, many(11, (i) => `cli/internal/catalogue/i18n/t${i}.go`)), /^11 handwritten files/);
});

test("size: a rename is one file, and generated only when both of its paths are", () => {
  const isGenerated = generatedFiles("gen/** linguist-generated=true");
  const renamed = (previous_filename, filename) => file(filename, { status: "renamed", previous_filename });
  for (const files of [[...many(9), renamed("scripts/old.mjs", "scripts/new.mjs")], [...many(10), renamed("gen/a", "gen/b")]]) {
    const r = sized(files, {}, { isGenerated });
    assert.doesNotMatch(r.why, /handwritten/);
    assert.notEqual(r.state, R.FAILURE, r.why);
  }
  for (const f of [renamed("scripts/old.mjs", "gen/old.mjs"), renamed("gen/old.mjs", "scripts/old.mjs")]) {
    refused(sized([...many(10), f], {}, { isGenerated }), /^11 handwritten files/);
  }
});

test("size: a cut-off file list counts as over 30", () => {
  const isGenerated = generatedFiles("gen/** linguist-generated=true");
  const capped = many(R.FILE_LIST_LIMIT, (i) => `gen/${i}`);
  for (const [files, more] of [[capped, { isGenerated }], [many(2), { filesComplete: false }]]) {
    refused(sized(files, {}, more), /^cut-off list of handwritten files counts as over 30: add label large-ok/);
    const passed = sized(files, { body: SIZE_WHY, labels: largeOk }, more);
    assert.doesNotMatch(passed.why, /large-ok|Why together/);
  }
});

test("size: a pull request opened before the rule is only told", () => {
  const old = sized(many(31), { created_at: "2027-01-02T11:59:59Z" });
  assert.equal(old.state, R.SUCCESS, old.why);
  assert.match(old.why, /info: .*31 handwritten files, over 30/);
  assert.equal(sized(many(31), { created_at: R.SIZE_SINCE }).state, R.FAILURE);
});

test("size: an admitted data mirror is exempt", () => {
  const files = many(40, (i) => `data/${i}.json`);
  const r = evalSync({ files, p: syncPr({ created_at: "2027-01-03T00:00:05Z" }),
    run: syncRun({ created_at: "2027-01-03T00:00:00Z", updated_at: "2027-01-03T00:02:00Z" }) });
  assert.equal(r.state, R.SUCCESS, r.why);
  assert.doesNotMatch(r.why, /handwritten/);
  assert.equal(R.bodyVerdict({ body: "" }, many(40)).fails.length, 1);
  assert.deepEqual(R.bodyVerdict({ body: "" }, many(40), { dataSync: true }).fails, []);
});

test("generated files: the last line that says wins, and only the root file's patterns are read", () => {
  const is = generatedFiles(["# c linguist-generated=true", "go.sum linguist-generated=true", "a/**  -whitespace linguist-generated",
    "a/keep.json -linguist-generated", "b/*.json linguist-generated=true", "b/no.json linguist-generated=false"].join("\n"));
  for (const path of ["go.sum", "cli/go.sum", "a/x/y.json", "b/x.json"]) assert.equal(is(path), true, path);
  for (const path of ["c", "gosum", "x/a/y.json", "a/keep.json", "b/no.json", "b/x/y.json", "x/b/x.json"]) assert.equal(is(path), false, path);
});

product.test("the generated files of .gitattributes are read as git reads them, and hold no handwritten test or migration", () => {
  const isGenerated = generatedFiles(readFileSync(join(root, ".gitattributes"), "utf8"));
  const paths = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 26 }).split("\0").filter(Boolean);
  const answers = execFileSync("git", ["check-attr", "-z", "--stdin", "linguist-generated"], { cwd: root, input: paths.join("\0"), encoding: "utf8", maxBuffer: 1 << 26 }).split("\0");
  const byGit = [];
  for (let i = 0; i + 2 < answers.length; i += 3) if (["set", "true"].includes(answers[i + 2])) byGit.push(answers[i]);
  const generated = paths.filter(isGenerated);
  assert.deepEqual(generated, byGit);
  assert.ok(generated.length > 100);
  assert.deepEqual(generated.filter((p) => /(_test\.go|\.test\.mjs|\.spec\.mjs|Tests\.swift)$|migrat/i.test(p) && !/\/Generated[^/]*$/.test(p)), []);
  for (const handwritten of ["schema/app-cli/captures/rows-subscribe-busy.json", "desktop/tests/shared/surface-figures.json",
    "desktop/tests/shared/states/quota.json", ".gitattributes"]) assert.equal(isGenerated(handwritten), false, handwritten);
});

product.test("size: the gate judges with main's .gitattributes, so a pull request does not exempt its own files", async () => {
  const captures = Array.from({ length: 12 }, (_, i) => file(`schema/app-cli/captures/Wire${i}.json`));
  for (const [files, fails] of [[[file(".gitattributes", { patch: "@@ -1 +1,2 @@\n+* linguist-generated=true" }), ...many(11)], true], [captures, false]]) {
    await gateReplay(async ({ replay, headRun, statuses, intercept, pulls, base, first }) => {
      pulls[0].created_at = R.SIZE_SINCE;
      intercept((path, query) => path === `/compare/${base}...${first}` && query.get("per_page") === "1" ? { files } : undefined);
      const result = await replay(headRun);
      assert.equal(result.code, 0, result.out);
      const why = statuses.get(pulls[0].head.sha).description;
      if (fails) assert.match(why, /^12 handwritten files, over 10/, result.out);
      else assert.doesNotMatch(why, /handwritten files/, result.out);
    });
  }
});
