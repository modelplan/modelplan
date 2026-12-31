// SPDX-License-Identifier: MIT
// D489: the full-cockpit visual check in modelplan-gates (scripts/merge-gates/visual.mjs and its rules.mjs wiring).
import test from "node:test";
import assert from "node:assert/strict";
import * as V from "../merge-gates/visual.mjs";
import * as R from "../merge-gates/rules.mjs";
import { TRAIN_REQUIRED, SCOPE_DECISION } from "../merge-gates/queue-mac.mjs";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const H = "a".repeat(40), OLD = "b".repeat(40), BASE = "c".repeat(40);
const ME = { login: "guanbear", id: 11829005 };
const comment = (body, user = ME) => ({ user, body, created_at: "2026-11-28T00:00:00Z" });
const AREAS = { canopy: ["window"], grip: ["levers"], band: [], hull: [], mfd: ["big-screen"] };
const note = (title, message) => ({ title, annotation_level: "notice", message: typeof message === "string" ? message : JSON.stringify(message) });
const meta = (over = {}) => note(V.META_TITLE, { v: 1, base: BASE, subject: H, head: H, areas: AREAS, ...over });
const box = (x, y, w, h, cover) => [x, y, w, h, Object.values(cover).reduce((s, n) => s + n, 0), cover];
const scene = (name, boxes = []) => note(V.SCENE_TITLE, { v: 1, scene: name, size: [636, 951], pixels: boxes.reduce((s, b) => s + b[4], 0), boxes });
const record = (boxesByScene = {}) => [meta(), ...V.SCENES.map((s) => scene(s, boxesByScene[s] ?? []))];

test("Visual-change lines: names and aliases, commas or spaces, bold, several lines, none", () => {
  assert.deepEqual(V.parseVisualChange("Decision: D489\nVisual-change: grip, band\n"), { present: true, areas: ["grip", "band"] });
  assert.deepEqual(V.parseVisualChange("**Visual-change:** Levers  Canopy"), { present: true, areas: ["levers", "canopy"] });
  assert.deepEqual(V.parseVisualChange("Visual-change: grip\r\nvisual-change: `tape`"), { present: true, areas: ["grip", "tape"] });
  assert.deepEqual(V.parseVisualChange("Visual-change: none"), { present: true, areas: [] });
  assert.deepEqual(V.parseVisualChange("Visual change: grip\nsee Visual-change: grip in text"), { present: false, areas: [] }, "the key starts the line, hyphenated");
  assert.deepEqual(V.parseVisualChange(null), { present: false, areas: [] });
});

test("VISUAL-ACCEPT counts only from the trusted feed, on its own line, at the exact head", () => {
  const items = (body, user) => R.feed([comment(body, user)], []);
  assert.ok(V.visualAccepted(items(`ok\nVISUAL-ACCEPT @ ${H}\n`), H));
  assert.ok(!V.visualAccepted(items(`VISUAL-ACCEPT @ ${OLD}`), H), "another head");
  assert.ok(!V.visualAccepted(items(`VISUAL-ACCEPT @ ${H}`, { login: "someone", id: 2 }), H), "untrusted author");
  assert.ok(!V.visualAccepted(items(`please VISUAL-ACCEPT @ ${H}`), H), "not on its own line");
  assert.ok(!V.visualAccepted(items(`VISUAL-ACCEPT @ ${H.slice(0, 12)}`), H), "short sha");
});

test("records: exactly one meta, one valid record per scene; anything else is unreadable", () => {
  assert.ok(V.parseVisualRecord(record()).ok);
  assert.equal(V.parseVisualRecord(undefined).ok, false);
  assert.match(V.parseVisualRecord(record().slice(0, 4)).why, /no record for full-night-zh-CN/);
  assert.match(V.parseVisualRecord([meta(), ...record()]).why, /2 D489 cockpit visual records/);
  assert.match(V.parseVisualRecord([...record(), scene("full-day-en")]).why, /invalid scene record full-day-en/, "duplicate scene");
  assert.match(V.parseVisualRecord([meta({ base: "x" }), ...record().slice(1)]).why, /invalid meta/);
  const badSum = record(); badSum[1] = note(V.SCENE_TITLE, { v: 1, scene: "full-day-en", size: [636, 951], pixels: 9, boxes: [[1, 1, 2, 2, 9, { grip: 3 }]] });
  assert.match(V.parseVisualRecord(badSum).why, /invalid scene record/, "cover must sum to the box pixels");
  const warn = record(); warn[2] = { ...warn[2], annotation_level: "warning" };
  assert.equal(V.parseVisualRecord(warn).ok, false, "only notice annotations count");
});

test("box classification: every key of a box must share an area with the declaration", () => {
  const rec = V.parseVisualRecord(record({ "full-day-en": [box(50, 660, 20, 40, { grip: 300 })], "full-night-en": [box(50, 640, 20, 30, { grip: 100, "grip+hull": 4 })] }));
  const no = V.judgeVisual(rec, { declared: [], present: false });
  assert.equal(no.state, "failure");
  assert.match(no.why, /\(no Visual-change line\): full-day-en 50,660 20x40 \(300 px\) in grip; full-night-en 50,640 20x30 \(104 px\) in grip\+hull/);
  assert.equal(V.judgeVisual(rec, { declared: ["grip"], present: true }).state, "success");
  assert.equal(V.judgeVisual(rec, { declared: ["levers"], present: true }).state, "success", "alias");
  assert.equal(V.judgeVisual(rec, { declared: ["hull"], present: true }).outside.length, 2, "pixels only in grip stay outside");
  const none = V.judgeVisual(rec, { declared: [], present: true });
  assert.match(none.why, /\(none\)/);
  const outside = V.parseVisualRecord(record({ "full-day-zh-CN": [box(300, 900, 4, 4, { "": 10, band: 6 })] }));
  const r = V.judgeVisual(outside, { declared: ["band", "wing"], present: true });
  assert.equal(r.state, "failure", "the pixels in no area fail even with band declared");
  assert.match(r.why, /in band; unknown area wing \(known: canopy, grip, band, hull, mfd\)/);
  assert.equal(V.judgeVisual(V.parseVisualRecord(record()), {}).why, "visual: no pixel change");
});

test("VISUAL-ACCEPT passes any change at the head; an unreadable record never passes", () => {
  const rec = V.parseVisualRecord(record({ "full-day-en": [box(0, 0, 636, 951, { "": 5000 })] }));
  assert.equal(V.judgeVisual(rec, { accepted: true }).state, "success");
  assert.equal(V.judgeVisual(V.parseVisualRecord(undefined), { accepted: true }).state, "failure");
});

test("visualState: only a green run with a visual job is judged", () => {
  const run = (over = {}) => ({ id: 3, path: V.VISUAL_WORKFLOW, status: "completed", conclusion: "success", ...over });
  const job = { name: V.VISUAL_JOB, conclusion: "success" };
  assert.equal(V.visualState(null), null, "no cockpit run: no cockpit change");
  assert.equal(V.visualState({ run: run({ status: "in_progress" }) }), null, "ciState holds it");
  assert.equal(V.visualState({ run: run({ conclusion: "failure" }) }), null, "ciState fails it");
  assert.equal(V.visualState({ run: run(), job: null }), null, "a run made before D489 landed");
  assert.equal(V.visualState({ run: run(), job: { ...job, conclusion: "skipped" } }), null, "queue-scope skipped it");
  const bind = V.bindPr(H, { declared: [], present: false, accepted: false }, BASE);
  assert.equal(V.visualState({ run: run({ head_sha: H }), job, annotations: undefined }, bind).state, "failure");
  assert.equal(V.visualState({ run: run({ head_sha: H }), job, annotations: record() }, bind).state, "success");
});

// ---- rules.mjs wiring ----
const conf = R.parseDesignConf("");
function scopeJobs(path) {
  const expected = TRAIN_REQUIRED.filter((e) => e.workflow === path);
  const outputs = [...new Set(expected.filter((e) => e.gate !== "always").map((e) => e.gate.out))];
  return expected.map((e) => ({ name: e.label, status: "completed", conclusion: "success",
    steps: e.key === "queue-scope" || e.key === "queue-reuse" ? outputs.map((out) => ({ name: SCOPE_DECISION(out, true), conclusion: "success" })) : [] }));
}
const runOf = (path, id = 1, over = {}) => ({ id, workflow_id: path, path, name: path.split("/").pop(), status: "completed", conclusion: "success",
  head_sha: H, head_repository: { full_name: "modelplan/modelplan" }, head_branch: "feature/x", event: "pull_request", pull_requests: [{ number: 7 }],
  ...(over.event === "merge_group" ? { jobs: scopeJobs(path) } : {}), ...over });
const pr = (body = "") => ({ number: 7, state: "open", draft: false, user: ME, body, labels: [],
  head: { sha: H, ref: "feature/x", repo: { full_name: "modelplan/modelplan" } }, base: { ref: "main", repo: { full_name: "modelplan/modelplan" } } });
const runs = [runOf(".github/workflows/ci.yml"), runOf(V.VISUAL_WORKFLOW, 2)];
// #3032: cockpit sources are Mac inputs, so a passing head also carries its compile proof.
const compileOk = { context: "mac-compile", state: "success" };
const gripChange = record({ "full-day-en": [box(50, 660, 20, 40, { grip: 300 })] });
const evalPr = ({ body = "", comments = [], annotations = gripChange } = {}) => R.evaluatePr({ pr: pr(body), items: R.feed(comments, []), files: [{ filename: "desktop/cockpit/src/cockpit.css" }],
  runs, statuses: [compileOk], verifiedEdge: () => false, conf, visual: { run: runs[1], job: { name: "visual", conclusion: "success" }, annotations, expectedBase: BASE } });

// D681: the declared-area judging (judgeVisual) still names scene, box and area, now as a report on an ordinary PR; only a
// content/skin split PR (the skin-split label) blocks, on any changed pixel.
const splitPr = (over = {}) => ({ ...pr(""), labels: [{ name: V.SPLIT_LABEL }], ...over });
const evalWith = (prObj, { annotations = gripChange, comments = [] } = {}) => R.evaluatePr({ pr: prObj, items: R.feed([...comments, comment(`VERDICT: merge @ ${H} (ghglm)`)], []),
  files: [{ filename: "desktop/cockpit/src/cockpit.css" }], runs, statuses: [compileOk], verifiedEdge: () => false, conf,
  visual: { run: runs[1], job: { name: "visual", conclusion: "success" }, annotations, expectedBase: BASE } });

test("evaluatePr: an undeclared change is reported naming scene, box and area; only a skin-split PR fails on it", () => {
  const r = evalWith(pr(""));
  assert.equal(r.state, R.SUCCESS, "ordinary PR: report-only (D681)");
  assert.match(r.why, /visual report-only \(D681\): visual change outside declared areas \(no Visual-change line\): full-day-en 50,660 20x40 \(300 px\) in grip/);
  assert.deepEqual(r.visual, { declared: [], present: false, accepted: false, strict: false });
  const strict = (o = {}) => evalWith(splitPr(), { annotations: gripChange, ...o });
  assert.equal(strict().state, R.FAILURE);
  assert.equal(strict({ comments: [comment(`VISUAL-ACCEPT @ ${H}`)] }).state, R.FAILURE, "accept does not apply to a split");
  assert.equal(evalWith({ ...splitPr(), body: "Visual-change: grip" }).state, R.FAILURE, "declaration does not apply to a split");
  assert.equal(strict({ annotations: undefined }).state, R.FAILURE, "unreadable report");
  assert.notEqual(strict({ annotations: record() }).state, R.FAILURE, "no change passes");
});

test("evaluateGroup: the group diff may change the union of its PRs' declared areas, or anything if one accepted", () => {
  const qrun = (path, id = 1) => runOf(path, id, { head_branch: `gh-readonly-queue/main/pr-7-${BASE}`, event: "merge_group", pull_requests: [] });
  const queueRuns = R.QUEUE_WORKFLOWS.map((p, i) => qrun(p, i + 1));
  const visualRun = queueRuns.find((r) => r.path === V.VISUAL_WORKFLOW);
  const twoAreas = record({ "full-day-en": [box(50, 660, 20, 40, { grip: 300 })], "full-night-en": [box(30, 300, 10, 10, { band: 50 })] });
  const step = (pr, visual, base) => ({ pr, prResult: { state: R.SUCCESS, why: "ok", hostedExempt: true, visual }, mergeProof: { ok: true }, base });
  const group = (a, b) => R.evaluateGroup({ steps: [step(1, a, BASE), step(2, b, OLD)], queueRuns, groupSha: H, visual: { run: visualRun, job: { name: "visual", conclusion: "success" }, annotations: twoAreas } });
  const decl = (...declared) => ({ declared, present: true, accepted: false });
  assert.equal(group(decl("grip"), decl("band")).state, R.SUCCESS);
  assert.equal(group(decl("grip"), decl()).state, R.SUCCESS, "D681: outside the union is only reported for ordinary PRs");
  const one = group({ ...decl("grip"), strict: true }, decl());
  assert.equal(one.state, R.FAILURE, "a skin-split PR in the group makes any pixel change fail");
  assert.match(one.why, /^group visual change on a content\/skin split PR \(D681\): zero pixel change required; full-day-en 50,660 20x40 \(300 px\) in grip; full-night-en 30,300 10x10 \(50 px\) in band/);
  assert.equal(group({ ...decl("grip"), strict: true }, { ...decl("band"), accepted: true }).state, R.FAILURE, "declarations and accepts do not cover a split");
  assert.equal(group(decl("grip"), { ...decl(), accepted: true }).state, R.SUCCESS);
  assert.equal(R.evaluateGroup({ steps: [step(1, decl())], queueRuns }).state, R.SUCCESS, "no visual data: no cockpit change in the group");
});

// R11 ruling (#1320 round 3, macrev2-1320-3 / macrevb-1320-2): a report counts only when its base is exactly the base the gate
// computes now and its head is the evaluated head. PR: otherwise PENDING "re-run U11"; group: otherwise FAILURE.
const zeroWith = (over) => [meta(over), ...record().slice(1)];
const greenRun = (over = {}) => ({ id: 4, path: V.VISUAL_WORKFLOW, status: "completed", conclusion: "success", head_sha: H, ...over });
const job = { name: "visual", conclusion: "success" };

test("bindPr: a report for another head or another head's run is pending; another base is judged with a note", () => {
  const decl = { declared: [], present: false, accepted: false };
  const st = (annotations, expectedBase = BASE, run = greenRun()) => V.visualState({ run, job, annotations, expectedBase }, V.bindPr(H, decl, expectedBase));
  assert.equal(st(record()).state, "success", "report for the current base");
  assert.equal(st(record()).why, "visual: no pixel change", "no note at the current base");
  for (const [why, r] of [
    ["missing head", st(zeroWith({ head: undefined }))],
    ["other head", st(zeroWith({ head: OLD }))],
    ["another head's run", st(record(), BASE, greenRun({ head_sha: OLD }))],
  ]) { assert.equal(r.state, "pending", why); assert.match(r.why, /^visual report is for another base — re-run U11 \(report base/, why); }
  for (const [why, r] of [["other base", st(zeroWith({ base: OLD }))], ["merge ref unreadable", st(record(), null)]]) {
    assert.equal(r.state, "success", why);
    assert.match(r.why, /; report base (bbbbbbbb|cccccccc) ≠ current base (cccccccc|none); the merge queue re-checks against the exact base$/, why);
  }
});

test("reviewer case macrevb-1320-2: at PR level the earlier-base report is judged with a note; the merge group fails it", () => {
  // main moved from A to B; the PR head H is unchanged. The run carries a self-consistent report for the earlier merge
  // (base A, same head) with an undeclared MFD change.
  const A = "1".repeat(40), B = "2".repeat(40);
  const mfd = record({ "full-night-en": [box(398, 598, 4, 4, { mfd: 16 })] }).slice(1);
  const earlier = [meta({ base: A }), ...mfd], earlierZero = [meta({ base: A }), ...record().slice(1)];
  const prRuns = [runOf(".github/workflows/ci.yml"), runOf(V.VISUAL_WORKFLOW, 2)];
  const ev = (annotations, { comments = [], body = "" } = {}) => R.evaluatePr({ pr: splitPr({ body }), items: R.feed([...comments, comment(`VERDICT: merge @ ${H} (ghglm)`)], []), files: [{ filename: "desktop/cockpit/src/cockpit.css" }],
    runs: prRuns, statuses: [compileOk], verifiedEdge: () => false, conf, visual: { run: prRuns[1], job, annotations, expectedBase: B } });
  const undeclared = ev(earlier);
  assert.equal(undeclared.state, R.FAILURE, "judged normally: the undeclared change fails");
  assert.match(undeclared.why, /full-night-en 398,598 4x4 \(16 px\) in mfd.*report base 11111111 ≠ current base 22222222; the merge queue re-checks against the exact base/);
  assert.equal(ev(earlier, { body: "Visual-change: mfd" }).state, R.FAILURE, "D681: a declaration does not cover a content/skin split");
  assert.equal(ev(earlier, { comments: [comment(`VISUAL-ACCEPT @ ${H}`)] }).state, R.FAILURE, "D681: neither does an accept");
  assert.equal(R.evaluatePr({ pr: pr(""), items: R.feed([comment(`VERDICT: merge @ ${H} (ghglm)`)], []), files: [{ filename: "desktop/cockpit/src/cockpit.css" }], runs: prRuns, statuses: [compileOk], verifiedEdge: () => false, conf,
    visual: { run: prRuns[1], job, annotations: earlier, expectedBase: B } }).state, R.SUCCESS, "an ordinary PR only reports it");
  assert.match(ev(earlierZero).why, /report base 11111111 ≠ current base 22222222/, "zero change passes at PR level, with the note");
  // the same earlier-base report in the merge group (base_sha B) fails: the binding check before main
  const qr = (path, id) => runOf(path, id, { head_branch: `gh-readonly-queue/main/pr-7-${B}`, event: "merge_group", pull_requests: [] });
  const queueRuns = R.QUEUE_WORKFLOWS.map((p, i) => qr(p, i + 1)), vrun = queueRuns.find((r) => r.path === V.VISUAL_WORKFLOW);
  const step = { pr: 7, mergeProof: { ok: true }, prResult: { state: R.SUCCESS, why: "ok", hostedExempt: true, visual: { declared: [], present: false, accepted: true, strict: true } } };
  const g = R.evaluateGroup({ steps: [step], queueRuns, groupSha: H, visual: { run: vrun, job, annotations: earlierZero } });
  assert.equal(R.evaluateGroup({ steps: [{ ...step, prResult: { ...step.prResult, visual: { ...step.prResult.visual, strict: false } } }], queueRuns, groupSha: H, visual: { run: vrun, job, annotations: earlierZero } }).state, R.SUCCESS, "ordinary PR: report-only");
  assert.equal(g.state, R.FAILURE, "even zero change and an accept do not bind another base in the group");
  assert.match(g.why, /^group visual report is for another comparison \(report base 11111111 head aaaaaaaa; expected base 22222222 head aaaaaaaa\)/);
});

test("bindGroup: report head is the group commit and base the queue branch's merge_group.base_sha, else failure", () => {
  const run = greenRun({ head_branch: `gh-readonly-queue/main/pr-7-${BASE}`, event: "merge_group" });
  const grip = record({ "full-day-en": [box(50, 660, 20, 40, { grip: 300 })] });
  const steps = [{ decl: { declared: ["grip"], present: true, accepted: false } }, { decl: { declared: [], present: true, accepted: false } }];
  const st = (annotations, groupSha = H, r = run) => V.visualState({ run: r, job, annotations }, V.bindGroup(groupSha, steps));
  assert.equal(V.queueBase(run), BASE);
  assert.equal(st(grip).state, "success", "union of the group's declarations");
  for (const [why, r] of [
    ["other base", st([meta({ base: OLD }), ...grip.slice(1)])],
    ["other head", st([meta({ head: OLD }), ...grip.slice(1)])],
    ["another commit's run", st(grip, H, { ...run, head_sha: OLD })],
    ["no group sha", st(grip, null)],
    ["queue branch without a base", st(grip, H, { ...run, head_branch: "feature/x" })],
  ]) { assert.equal(r.state, "failure", why); assert.match(r.why, /^visual report is for another comparison/, why); }
});

// #2524: the Rocket scenes are gone and the visual job records no comparison. A run without one asks for none, also on a
// content/skin split; a comparison that is there, in part or unreadable, is judged as before, and so is every other check.
test("#2524: a content/skin split PR and its merge group pass when the visual job recorded no comparison", () => {
  const skipped = note("TE captures skipped", "TE captures skipped: PR head is from before #2442");
  for (const none of [[], [skipped]]) {
    const r = evalWith(splitPr(), { annotations: none });
    assert.equal(r.state, R.SUCCESS, r.why);
    assert.equal(r.visual.strict, true, "the PR still counts as a split");
    assert.equal(r.picture, null, "no comparison: whether a picture changed is unknown");
  }
  for (const [why, annotations] of [["unreadable list", undefined], ["meta record only", [meta()]], ["one scene missing", record().slice(0, 4)], ["changed pixels", gripChange]])
    assert.equal(evalWith(splitPr(), { annotations }).state, R.FAILURE, why);
  const failedRun = R.evaluatePr({ pr: splitPr(), items: R.feed([], []), files: [{ filename: "desktop/cockpit/src/cockpit.css" }],
    runs: [runs[0], { ...runs[1], conclusion: "failure" }], statuses: [compileOk], verifiedEdge: () => false, conf,
    visual: { run: { ...runs[1], conclusion: "failure" } } });
  assert.equal(failedRun.state, R.FAILURE, "a split still needs its U11 cockpit run green");

  const M = "d".repeat(40), split = { declared: [], present: false, accepted: false, strict: true };
  const qr = (path, id, head_sha, base) => runOf(path, id, { head_sha, head_branch: `gh-readonly-queue/main/pr-${id}-${base}`, event: "merge_group", pull_requests: [] });
  const headRuns = R.QUEUE_WORKFLOWS.map((p, i) => qr(p, i + 1, H, M)), memberRun = qr(V.VISUAL_WORKFLOW, 101, M, BASE);
  const step = (n, sha) => ({ pr: n, sha, prResult: { state: R.SUCCESS, why: "ok", hostedExempt: true, visual: split }, mergeProof: { ok: true } });
  const headRun = headRuns.find((r) => r.path === V.VISUAL_WORKFLOW);
  const group = ({ own = [], earlier = [], ownJob = job, queueRuns = headRuns } = {}) => R.evaluateGroup({ steps: [step(1, M), step(2, H)], queueRuns, groupSha: H,
    visual: { run: headRun, job: ownJob, annotations: own }, visualRequired: true,
    members: [{ pr: 1, sha: M, visual: { run: memberRun, job, annotations: earlier }, visualRequired: true }] });
  assert.equal(group().state, R.SUCCESS, group().why);
  assert.equal(group({ own: [meta()] }).state, R.FAILURE, "an incomplete comparison of the group");
  assert.equal(group({ earlier: [meta()] }).state, R.FAILURE, "an incomplete comparison of an earlier entry");
  assert.equal(group({ ownJob: { name: "visual", conclusion: "skipped" } }).state, R.FAILURE, "a required visual job that did not run");
  assert.notEqual(group({ queueRuns: headRuns.filter((r) => r !== headRun) }).state, R.SUCCESS, "the group's own U11 cockpit run is still required");
});

// macrevb-1320-3: a merge group never reuses a PR visual report. Replay: the PR passed against base A; main moved to B (an
// ancestor of the head H) and changed the cockpit; H reverts that change, so the group commit's tree equals H's tree,
// yet B -> group changes pixels.
const workflow = readFileSync(new URL("../../.github/workflows/u11-cockpit.yml", import.meta.url), "utf8");
// The shell of the first `run: |` block after the step that starts with this line.
function stepScript(first) {
  const lines = workflow.split("\n"), at = lines.findIndex((l) => l.trim() === first);
  assert.ok(at >= 0, `no step ${first}`);
  const run = lines.findIndex((l, i) => i > at && l.trim() === "run: |");
  const out = [];
  for (let i = run + 1; i < lines.length && (lines[i].startsWith("          ") || !lines[i].trim()); i++) out.push(lines[i].slice(10));
  return out.join("\n");
}
const scopeScript = () => stepScript("- id: scope");

test("queue-scope: the visual path list is the gate's; the visual job runs on the group's own watched changes", () => {
  // WP3.1: the visual job's own scope list (VISUAL_PATHS) mirrors the gate's; QUEUE_PATHS (the other checks) may add the shared
  // scripts they import, so it must cover every visual path too.
  const visualPaths = /VISUAL_PATHS: (.*)$/m.exec(workflow)[1];
  assert.equal(visualPaths, V.VISUAL_PATHS, "VISUAL_PATHS mirrors u11-cockpit.yml's visual scope");
  const queuePaths = /QUEUE_PATHS: (.*)$/m.exec(workflow)[1];
  for (const part of V.VISUAL_PATHS.slice(2, -1).split("|")) assert.ok(queuePaths.includes(part), part + " is in QUEUE_PATHS too");
  const visualJob = workflow.slice(workflow.indexOf("\n  visual:\n"));
  assert.match(visualJob, /if: \$\{\{ !cancelled\(\) && \(needs\.queue-scope\.outputs\.visual == 'true' \|\| inputs\.queue_visual == 'true'\) \}\}/);
  assert.doesNotMatch(visualJob.split("\n").slice(0, 6).join("\n"), /outputs\.run/, "the visual job never follows the tree-equal reuse");
});

test("queue-scope replay: tree-equal group whose head reverts a cockpit change main made since -> visual and tests run", () => {
  const dir = mkdtempSync(join(tmpdir(), "queue-scope-"));
  const g = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" } }).trim();
  const scope = (base) => {
    const out = join(dir, ".out");
    writeFileSync(out, "");
    execFileSync("bash", ["-c", scopeScript()], { cwd: dir, env: { ...process.env, BASE: base, EVENT: "merge_group", GITHUB_WORKSPACE: fileURLToPath(new URL("../..", import.meta.url)), GITHUB_OUTPUT: out, QUEUE_PATHS: /QUEUE_PATHS: (.*)$/m.exec(workflow)[1], VISUAL_PATHS: V.VISUAL_PATHS, RUNNER_TEMP: dir }, stdio: ["ignore", "ignore", "inherit"] });
    return Object.fromEntries(readFileSync(out, "utf8").trim().split("\n").map((l) => l.split("=")));
  };
  try {
    g("init", "-q", "-b", "main");
    mkdirSync(join(dir, "desktop/cockpit/web"), { recursive: true });
    writeFileSync(join(dir, "desktop/cockpit/web/cockpit.css"), ".grip{color:#fff}\n"); writeFileSync(join(dir, "README.md"), "a\n");
    g("add", "-A"); g("commit", "-qm", "A");
    writeFileSync(join(dir, "desktop/cockpit/web/cockpit.css"), ".grip{color:#f00}\n");
    g("commit", "-qam", "B: main changes the grip"); const B = g("rev-parse", "HEAD");
    g("update-ref", "refs/remotes/origin/main", B);
    g("checkout", "-qb", "pr");
    writeFileSync(join(dir, "desktop/cockpit/web/cockpit.css"), ".grip{color:#fff}\n");
    g("commit", "-qam", "H: PR reverts the grip"); const H = g("rev-parse", "HEAD");
    g("checkout", "-q", "--detach", B); g("merge", "-q", "--no-ff", "--no-edit", H);
    assert.equal(g("rev-parse", "HEAD^{tree}"), g("rev-parse", `${H}^{tree}`), "tree-equal group");
    assert.deepEqual(scope(B), { visual: "true", run: "true" }, "both checks run against the queue base");
    // a group whose head changes no watched path against its base skips the visual job
    g("checkout", "-q", "--detach", B); writeFileSync(join(dir, "README.md"), "b\n"); g("commit", "-qam", "docs"); const D = g("rev-parse", "HEAD");
    g("checkout", "-q", "--detach", B); g("merge", "-q", "--no-ff", "--no-edit", D);
    assert.equal(scope(B).visual, "false");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// #2503: the TE step runs at the exact PR head, and a head from before #2442 has no capture tests to run. The step's own
// shell runs here as in the job: a shallow checkout that must learn whether the captures commit is an ancestor of the
// head. `node` and `npx` are stubs, and the npx stub fails as Playwright does when --grep matches no test.
const SPEC = "desktop/tests/cockpit/browser/te-models.spec.mjs", U11 = ".github/workflows/u11-cockpit.yml";
const captureSpec = "test(`TE display visual evidence: ${finish} ${locale}`, async () => {});\n";
const plainSpec = "test('TE pages', async () => {});\n";
const oldWorkflow = "name: U11 cockpit web\n";

// main: one commit before the captures, then the merge that brought them (standing in for #2442's merge commit). The head
// branches from `from` and changes `files` there (null removes one); two more commits keep that merge out of reach of a
// shallow fetch. since: what the step is told the captures commit is, if not that merge.
function runTeStep({ from, files = {}, since }) {
  const dir = mkdtempSync(join(tmpdir(), "te-step-"));
  const origin = join(dir, "origin"), ws = join(dir, "ws"), bin = join(dir, "bin"), temp = join(dir, "runner-temp");
  const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" };
  const g = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"] }).trim();
  const put = (root, path, text, mode) => { mkdirSync(join(root, path, ".."), { recursive: true }); writeFileSync(join(root, path), text, { mode }); };
  const commit = (tree, message) => {
    for (const [path, text] of Object.entries(tree)) text === null ? rmSync(join(origin, path)) : put(origin, path, text);
    g(origin, "add", "-A"); g(origin, "commit", "-q", "--allow-empty", "-m", message);
    return g(origin, "rev-parse", "HEAD");
  };
  try {
    mkdirSync(origin); g(origin, "init", "-q", "-b", "main");
    for (const key of ["uploadpack.allowFilter", "uploadpack.allowAnySHA1InWant"]) g(origin, "config", key, "true");
    const main = { before: commit({ "desktop/cockpit/build.mjs": "\n", [SPEC]: plainSpec, [U11]: oldWorkflow }, "before the captures") };
    g(origin, "checkout", "-qb", "captures"); commit({ [SPEC]: captureSpec, [U11]: workflow }, "capture the TE pages");
    g(origin, "checkout", "-q", "main"); g(origin, "merge", "-q", "--no-ff", "--no-edit", "captures");
    main.after = g(origin, "rev-parse", "HEAD");
    g(origin, "checkout", "-qb", "head", main[from]);
    commit(files, "the PR"); commit({}, "more"); const head = commit({}, "and more");
    // The job's checkout: depth 2 of main, without the head's commit.
    execFileSync("git", ["clone", "-q", "--depth=2", "--single-branch", "--branch=main", `file://${origin}`, ws], { env, stdio: "ignore" });
    mkdirSync(join(ws, ".tmp/visual"), { recursive: true }); mkdirSync(temp);
    put(bin, "node", "#!/bin/sh\n", 0o755);
    put(bin, "npx", `#!/bin/sh
echo "$@" >> "$NPX_LOG"
grep -q 'TE display visual evidence' ../tests/cockpit/browser/te-models.spec.mjs || { echo 'Error: No tests found' >&2; exit 1; }
mkdir -p "$COCKPIT_TE_VISUAL_OUT"
`, 0o755);
    const output = join(dir, "output"), summary = join(dir, "summary"), npxLog = join(dir, "npx.log"), captures = join(ws, ".tmp/visual/te");
    for (const f of [output, summary, npxLog]) writeFileSync(f, "");
    const run = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", stepScript("- name: Render TE pages at the exact PR head")], { cwd: ws, encoding: "utf8",
      env: { ...env, PATH: `${bin}:${process.env.PATH}`, HEAD_SHA: head, TE_CAPTURES_SINCE: since ?? main.after, RUNNER_TEMP: temp, GITHUB_WORKSPACE: ws,
        COCKPIT_TE_VISUAL_OUT: captures, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary, NPX_LOG: npxLog } });
    const headSha = join(captures, "head-sha.txt");
    return { head, status: run.status, log: run.stdout + run.stderr, output: readFileSync(output, "utf8"), summary: readFileSync(summary, "utf8"),
      npx: readFileSync(npxLog, "utf8"), headSha: existsSync(headSha) ? readFileSync(headSha, "utf8") : null };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test("#2503 TE captures: a head from before #2442 is skipped with a recorded reason, not failed", () => {
  const r = runTeStep({ from: "before" });
  assert.equal(r.status, 0, r.log);
  const reason = `TE captures skipped: PR head ${r.head} is from before #2442 and has no capture tests. Merge main into the branch to get them.`;
  assert.ok(r.log.includes(`::notice title=TE captures skipped::${reason}\n`), r.log);
  assert.equal(r.summary, `${reason}\n`);
  assert.equal(r.output, "captures=skipped\n");
  assert.equal(r.npx, "", "nothing rendered");
  assert.equal(r.headSha, null);
});

test("#2503 TE captures: a head from #2442 on renders them as before", () => {
  const r = runTeStep({ from: "after" });
  assert.equal(r.status, 0, r.log);
  assert.match(r.npx, /^playwright test .* te-models\.spec\.mjs --grep TE display visual evidence\n$/);
  assert.equal(r.headSha, `${r.head}\n`);
  assert.equal(r.output, "");
  assert.equal(r.summary, "");
});

test("#2503 TE captures: a head from #2442 on that removes or renames the capture tests fails, never skips", () => {
  for (const [why, files] of [["renamed", { [SPEC]: plainSpec }], ["spec file removed", { [SPEC]: null }],
    ["tests and their workflow part removed", { [SPEC]: plainSpec, [U11]: oldWorkflow }]]) {
    const r = runTeStep({ from: "after", files });
    assert.equal(r.status, 1, `${why}: ${r.log}`);
    assert.match(r.log, /No tests found/, why);
    assert.equal(r.output, "", why);
    assert.equal(r.summary, "", why);
  }
});

test("#2503 TE captures: ancestry that cannot be determined renders as for a new head", () => {
  // An old head and a captures commit the remote does not have: a failed lookup must not read as "not an ancestor".
  const r = runTeStep({ from: "before", since: "0".repeat(39) + "1" });
  assert.equal(r.status, 1, r.log);
  assert.match(r.log, /::warning::cannot tell whether PR head [0-9a-f]{40} is from before #2442; rendering it/);
  assert.match(r.log, /No tests found/);
  assert.equal(r.output, "");
  assert.equal(r.summary, "");
});

test("#2503 TE captures: the pivot is #2442's merge commit on main", () => {
  assert.match(workflow, /^          TE_CAPTURES_SINCE: 6e8ff1f77d07f901da6067265e9b0e4da48d3998$/m);
});

test("#2503 TE captures: only a recorded skip drops the upload; a missing capture stays a hard failure", () => {
  const upload = workflow.slice(workflow.indexOf("- name: Preserve the TE captures"), workflow.indexOf("\n  # Native required check"));
  assert.match(upload, /^        if: github\.event_name == 'pull_request' && steps\.te\.outputs\.captures != 'skipped'$/m);
  assert.match(upload, /if-no-files-found: error/);
  assert.match(workflow, /- name: Render TE pages at the exact PR head\n        id: te\n/);
});

test("gate replay: a group that changes cockpit paths since its base needs a report bound to that base", () => {
  const A = "1".repeat(40), B = "2".repeat(40);
  const qr = (path, id, over = {}) => runOf(path, id, { head_branch: `gh-readonly-queue/main/pr-7-${B}`, event: "merge_group", pull_requests: [], ...over });
  const queueRuns = R.QUEUE_WORKFLOWS.map((p, i) => qr(p, i + 1)), vrun = queueRuns.find((r) => r.path === V.VISUAL_WORKFLOW);
  // the PR passed at PR level on its stale base A (zero change, base note)
  const prRuns = [runOf(".github/workflows/ci.yml"), runOf(V.VISUAL_WORKFLOW, 2)];
  const prRes = R.evaluatePr({ pr: splitPr(), items: R.feed([comment(`VERDICT: merge @ ${H} (ghglm)`)], []), files: [{ filename: "desktop/cockpit/web/cockpit.css" }],
    runs: prRuns, statuses: [compileOk], verifiedEdge: () => false, conf, visual: { run: prRuns[1], job, annotations: [meta({ base: A }), ...record().slice(1)], expectedBase: B } });
  assert.equal(prRes.state, R.SUCCESS, prRes.why);
  const step = { pr: 7, mergeProof: { ok: true }, prResult: prRes };
  const group = (visual, visualRequired = true) => R.evaluateGroup({ steps: [step], queueRuns, groupSha: H, visual, visualRequired });
  for (const [why, visual] of [["visual job skipped (old tree-equal reuse)", { run: vrun, job: { name: "visual", conclusion: "skipped" } }],
    ["no visual job", { run: vrun, job: null }], ["no run read", { run: null }]]) {
    const r = group(visual);
    assert.equal(r.state, R.FAILURE, why);
    assert.match(r.why, /^group changes cockpit paths since its base but .*; no visual comparison against the queue base$/, why);
  }
  assert.equal(group({ run: vrun, job: { name: "visual", conclusion: "skipped" } }, false).state, R.SUCCESS, "no watched change since the base: nothing to compare");
  const pixels = [meta({ base: B }), ...record({ "full-day-en": [box(50, 660, 20, 40, { grip: 300 })] }).slice(1)];
  const ran = group({ run: vrun, job, annotations: pixels });
  assert.equal(ran.state, R.FAILURE, "the job ran against B: the reverted grip shows and a split allows no pixel change");
  assert.match(ran.why, /full-day-en 50,660 20x40 \(300 px\) in grip/);
  assert.equal(group({ run: vrun, job, annotations: [meta({ base: A }), ...pixels.slice(1)] }).state, R.FAILURE, "a report for A never binds the group");
  assert.ok(V.visualPathsChanged(["desktop/cockpit/web/cockpit.css"]) && !V.visualPathsChanged(["README.md"]) && V.visualPathsChanged(null));
});

test("macrevb-1320-4: the gate's base..group diff is NUL-delimited; a non-ASCII watched name counts; a git error fails closed", () => {
  const dir = mkdtempSync(join(tmpdir(), "visual-diff-names-"));
  const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" };
  const g = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8", env }).trim();
  const git = (args) => { try { return execFileSync("git", args, { cwd: dir, encoding: "utf8", env, stdio: ["ignore", "pipe", "ignore"] }); } catch { return null; } };
  try {
    g("init", "-q", "-b", "main");
    writeFileSync(join(dir, "README.md"), "a\n"); g("add", "-A"); g("commit", "-qm", "base"); const base = g("rev-parse", "HEAD");
    mkdirSync(join(dir, "desktop/cockpit/web"), { recursive: true });
    writeFileSync(join(dir, "desktop/cockpit/web/thème-é.css"), ".grip{color:#f00}\n"); g("add", "-A"); g("commit", "-qm", "non-ASCII cockpit file");
    const head = g("rev-parse", "HEAD");
    assert.match(g("diff", "--name-only", base, head), /^"desktop\/cockpit\/web\/th\\303/, "newline output quotes the name, which the path list misses");
    assert.equal(V.visualRequiredFromDiff(git, base, head), true, "NUL output keeps the name verbatim");
    writeFileSync(join(dir, "README.md"), "b\n"); g("commit", "-qam", "docs"); const docs = g("rev-parse", "HEAD");
    assert.equal(V.visualRequiredFromDiff(git, head, docs), false, "docs only");
    assert.equal(V.visualRequiredFromDiff(git, "f".repeat(40), docs), true, "unknown base: git errors, fail closed");
    assert.equal(V.visualRequiredFromDiff(() => null, base, head), true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// macrevb-1445-1: HEADGREEN merges the group on the head's status, and the head's own comparison is scoped against the
// entry below it, so pixels that entry moved never show in the head's report. Each earlier entry's own D489 comparison
// (its commit against its own merge_group.base_sha, judged against the PRs up to it) must therefore block the head.
test("evaluateGroup: an earlier entry's own visual comparison failing blocks the head; its green report lets it pass (macrevb-1445-1)", () => {
  const M = "d".repeat(40);  // the earlier entry's queue commit, built on BASE; the head H is built on M
  const qr = (path, id, head_sha, base) => runOf(path, id, { head_sha, head_branch: `gh-readonly-queue/main/pr-${id}-${base}`, event: "merge_group", pull_requests: [] });
  const headRuns = R.QUEUE_WORKFLOWS.map((p, i) => qr(p, i + 1, H, M)), memberRuns = R.QUEUE_WORKFLOWS.map((p, i) => qr(p, i + 101, M, BASE));
  const vrun = (rs) => rs.find((r) => r.path === V.VISUAL_WORKFLOW);
  const decl = (...declared) => ({ declared, present: true, accepted: false, strict: true });   // D681: split PRs, the only ones that block
  const step = (pr, visual, sha) => ({ pr, sha, prResult: { state: R.SUCCESS, why: "ok", hostedExempt: true, visual }, mergeProof: { ok: true } });
  const mfd = record({ "full-night-en": [box(398, 598, 4, 4, { mfd: 16 })] }).slice(1);
  const memberReport = (over = {}) => [meta({ base: BASE, subject: M, head: M, ...over }), ...mfd];
  const headZero = [meta({ base: M, subject: H, head: H }), ...record().slice(1)];
  const member = (o = {}) => ({ pr: 1, sha: M, queueRuns: memberRuns, visual: { run: vrun(memberRuns), job, annotations: memberReport() }, visualRequired: true, ...o });
  const group = (members, d1 = decl(), d2 = decl()) => R.evaluateGroup({ steps: [step(1, d1, M), step(2, d2, H)], queueRuns: headRuns, groupSha: H,
    visual: { run: vrun(headRuns), job, annotations: headZero }, visualRequired: true, members });
  // The reviewer's replay: the earlier commit alone fails, the head alone passes.
  const alone = R.evaluateGroup({ steps: [step(1, decl(), M)], queueRuns: memberRuns, groupSha: M, visual: member().visual, visualRequired: true });
  assert.equal(alone.state, R.FAILURE); assert.match(alone.why, /^group visual change on a content\/skin split PR \(D681\)/);
  assert.equal(group([]).state, R.SUCCESS, "head evidence only: the hole");
  const blocked = group([member()]);
  assert.equal(blocked.state, R.FAILURE, "the earlier entry's undeclared change blocks the head");
  assert.match(blocked.why, /^group member #1 visual change on a content\/skin split PR \(D681\): zero pixel change required; full-night-en 398,598 4x4 \(16 px\) in mfd/);
  assert.equal(group([member()], decl("mfd")).state, R.FAILURE, "a split's own declaration does not cover its change");
  assert.equal(group([member()], decl(), { ...decl(), accepted: true }).state, R.FAILURE, "a later PR's accept does not cover an earlier entry's comparison");
  const plain = { declared: [], present: true, accepted: false };
  assert.equal(group([member()], plain, plain).state, R.SUCCESS, "D681: no split in the group, so the earlier entry's change is only reported");
  // The entry's report counts only for its own base and commit.
  for (const [why, over] of [["the head's base", { base: M }], ["another commit", { head: H }]]) {
    const r = group([member({ visual: { run: vrun(memberRuns), job, annotations: memberReport(over) } })], decl("mfd"));
    assert.equal(r.state, R.FAILURE, why); assert.match(r.why, /^group member #1 visual report is for another comparison/, why);
  }
  // A watched change since its base needs a report; none is a failure, not a pass.
  const noRun = group([member({ visual: { run: null } })], decl());
  assert.equal(noRun.state, R.FAILURE); assert.match(noRun.why, /^group member #1 changes cockpit paths since its base but has no U11 cockpit run/);
  assert.equal(group([member({ visual: { run: null }, visualRequired: false })], decl(), decl()).state, R.SUCCESS, "no watched change in the entry: nothing to compare");
  // The entry's visual failure outranks a head still running.
  assert.equal(R.evaluateGroup({ steps: [step(1, decl(), M), step(2, decl(), H)], queueRuns: headRuns.slice(1), groupSha: H, members: [member()] }).state, R.FAILURE);
});

test("evaluate.mjs reads every earlier entry's own visual report and base", () => {
  const src = readFileSync(new URL("../merge-gates/evaluate.mjs", import.meta.url), "utf8");
  assert.match(src, /readQueueVisual\(groupSha, own\.queueRuns\)/);
  assert.match(src, /const runs = await memberRuns\(step\.sha, await gh\.all\(/);
  assert.match(src, /memberVisualRuns\(runs, \{ latest, workflow: VISUAL_WORKFLOW, /);
  assert.match(src, /readQueueVisual\(step\.sha, runs\)/);
  assert.doesNotMatch(src, /readQueueCommit\(step\.sha/);
});

test("D681 skinSplit: the label or a content/skin split title marks the PR, nothing else does", () => {
  assert.equal(V.skinSplit({ labels: [{ name: "skin-split" }] }), true);
  assert.equal(V.skinSplit({ labels: ["skin-split"] }), true);
  assert.equal(V.skinSplit({ title: "Content/skin split: move the rocket views into skins/rocket", labels: [] }), true);
  assert.equal(V.skinSplit({ title: "Skin-split step 5: WindowHost", labels: [] }), true);
  assert.equal(V.skinSplit({ title: "Fix the skin color of the tape", labels: [{ name: "priority:P1" }] }), false);
  assert.equal(V.skinSplit({}), false);
  assert.equal(V.skinSplit(null), false);
});

test("D681 judgeVisual strict: any changed pixel fails, declaration and VISUAL-ACCEPT do not apply", () => {
  const rec = V.parseVisualRecord(gripChange);
  for (const o of [{}, { declared: ["grip"], present: true }, { accepted: true }, { declared: ["grip"], present: true, accepted: true }]) {
    const r = V.judgeVisual(rec, { ...o, strict: true });
    assert.equal(r.state, "failure", JSON.stringify(o));
    assert.match(r.why, /^visual change on a content\/skin split PR \(D681\): zero pixel change required; full-day-en 50,660 20x40 \(300 px\) in grip/);
  }
  assert.equal(V.judgeVisual(V.parseVisualRecord(record()), { strict: true }).state, "success", "zero change passes");
});

test("D681 evaluatePr: a rocket scene change on an ordinary PR is reported, never blocks", () => {
  const r = evalWith(pr(""));
  assert.equal(r.state, R.SUCCESS, r.why);
  assert.match(r.why, /visual report-only \(D681\): visual change outside declared areas/);
  assert.equal(evalWith(pr(""), { annotations: undefined }).state, R.SUCCESS, "an unreadable report is reported too");
  assert.equal(evalWith(pr(""), { annotations: record() }).state, R.SUCCESS);
});

test("D681 evaluatePr: a content/skin split PR needs zero pixel change; its Visual-change line and VISUAL-ACCEPT do not help", () => {
  for (const prObj of [splitPr(), { ...pr(""), title: "Content/skin split: deck-model" }]) {
    const r = evalWith(prObj);
    assert.equal(r.state, R.FAILURE);
    assert.match(r.why, /^visual change on a content\/skin split PR \(D681\): zero pixel change required; full-day-en 50,660 20x40 \(300 px\) in grip/);
    assert.equal(evalWith({ ...prObj, body: "Visual-change: grip" }).state, R.FAILURE);
    assert.equal(evalWith(prObj, { comments: [comment(`VISUAL-ACCEPT @ ${H}`)] }).state, R.FAILURE);
    assert.equal(evalWith(prObj, { annotations: undefined }).state, R.FAILURE, "unreadable report: a split PR has no proof");
    assert.notEqual(evalWith(prObj, { annotations: record() }).state, R.FAILURE, "the pure-refactor proof: zero change");
    assert.equal(R.evaluatePr({ ...{ pr: prObj, items: R.feed([], []), files: [{ filename: "desktop/cockpit/src/cockpit.css" }], runs, statuses: [compileOk], verifiedEdge: () => false, conf,
      visual: { run: runs[1], job: { name: "visual", conclusion: "success" }, annotations: gripChange, expectedBase: BASE } } }).visual.strict, true, "the merge group learns the PR is a split");
  }
});

test("D681 evaluateGroup: report-only for ordinary PRs, zero pixels when one PR of the group is a split", () => {
  const qrun = (path, id = 1) => runOf(path, id, { head_branch: `gh-readonly-queue/main/pr-7-${BASE}`, event: "merge_group", pull_requests: [] });
  const queueRuns = R.QUEUE_WORKFLOWS.map((p, i) => qrun(p, i + 1));
  const visualRun = queueRuns.find((r) => r.path === V.VISUAL_WORKFLOW);
  const step = (n, visual) => ({ pr: n, prResult: { state: R.SUCCESS, why: "ok", hostedExempt: true, visual }, mergeProof: { ok: true } });
  const decl = (over = {}) => ({ declared: [], present: false, accepted: false, ...over });
  const group = (steps, annotations, extra = {}) => R.evaluateGroup({ steps, queueRuns, groupSha: H, visual: { run: visualRun, job: { name: "visual", conclusion: "success" }, annotations, ...extra } });
  assert.equal(group([step(1, decl())], gripChange).state, R.SUCCESS, "ordinary: undeclared change is only reported");
  assert.equal(group([step(1, decl())], [meta({ base: OLD }), ...gripChange.slice(1)]).state, R.SUCCESS, "ordinary: another base is only reported");
  assert.equal(group([step(1, decl())], undefined).state, R.SUCCESS, "ordinary: an unreadable report is only reported");
  const split = group([step(1, decl()), step(2, decl({ strict: true, declared: ["grip"], present: true, accepted: true }))], gripChange);
  assert.equal(split.state, R.FAILURE);
  assert.match(split.why, /^group visual change on a content\/skin split PR \(D681\)/);
  assert.equal(group([step(1, decl({ strict: true }))], record()).state, R.SUCCESS, "split with zero change");
  assert.equal(group([step(1, decl({ strict: true }))], [meta({ base: OLD }), ...record().slice(1)]).state, R.FAILURE, "split: a report for another comparison never binds");
});

test("#2526: whether a picture changed comes from the head's own readable report, else it is unknown", () => {
  const visual = (annotations, over = {}) => ({ run: { head_sha: H }, job: { conclusion: "success" }, annotations, ...over });
  assert.equal(V.pictureChanged(visual(record({ "full-night-en": [box(0, 0, 4, 4, { grip: 3 })] })), H), true);
  assert.equal(V.pictureChanged(visual(record()), H), false);
  for (const [why, unknown] of [["no run", null], ["another head's run", visual(record(), { run: { head_sha: OLD } })],
    ["skipped job", visual(record(), { job: { conclusion: "skipped" } })], ["unreadable", visual(undefined)],
    ["another head's report", visual([meta({ head: OLD }), ...record().slice(1)])]]) assert.equal(V.pictureChanged(unknown, H), null, why);
});
