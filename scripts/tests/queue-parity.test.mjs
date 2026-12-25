// SPDX-License-Identifier: MIT
// D508 (owner 2026-11-30): no post-merge-only checks. Main went red six times from jobs that ran only after the merge.
// This test parses every workflow: a job that can run on a push to main must also be able to run in the merge queue
// (event merge_group), unless it is on the allow-list below with a reason. The job's `if:` is evaluated for the two
// events (unknown terms such as inputs, vars, needs outputs count as "may be true"), and a workflow that has a push
// trigger on main needs a merge_group trigger and an entry in QUEUE_WORKFLOWS, so the queue gate waits for its run.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { QUEUE_WORKFLOWS, ciState, FAILURE } from "../merge-gates/rules.mjs";
import resultNames from "../ci-ok/results.json" with { type: "json" };
import { HOSTED_MAC_LEGS, TRAIN_OWN_LEGS, TRAIN_OWN_SKIP } from "../merge-gates/hosted.mjs";
import { ATTEMPTS, LABEL, MAX_COMMITS, run as reportArrivals } from "../merge-gates/main-arrivals.mjs";

import { SHARED_MAC_LEGS, stem } from "../train/shared-mac.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

// "workflow-file:job" -> why it may run on a push to main and not in the queue. Keep this list short.
const TRAIN_WHY = "D587 WP2: the main train runs the Mac and GUI suites after the merge by design (merge-pipeline-v3.md); it is not a merge check, train-ok only moves the green ref and a red train is attributed and reverted (WP3)";
export const ALLOW = Object.freeze({
  "train.yml:plan": TRAIN_WHY,
  "train.yml:fallback-inventory": "Reads the live runner list before a post-merge owner fallback; no merge-queue gate depends on it",
  "train.yml:select-fallback": TRAIN_WHY,
  "train.yml:fallback": TRAIN_WHY,
  "train.yml:native": TRAIN_WHY,
  "train.yml:native-headless": TRAIN_WHY,
  "train.yml:nongui-pool": "Selects the non-GUI runner for the post-merge train; the merge queue stays hosted",
  "train.yml:perf": TRAIN_WHY,
  "train.yml:perf-hosted": TRAIN_WHY,
  "train.yml:hosted-mac-checks-v2": TRAIN_WHY,
  "train.yml:hosted-mac-evidence-v3": TRAIN_WHY,
  "train.yml:hosted-ci": TRAIN_WHY,
  "train.yml:hosted-desktop": TRAIN_WHY,
  "train.yml:hosted-repo-checks": TRAIN_WHY,
  "train.yml:hosted-u10-candidate": TRAIN_WHY,
  "train.yml:hosted-u11-native": TRAIN_WHY,
  "train.yml:hosted-u14-engine-drive": TRAIN_WHY,
  "train.yml:hosted-u4-swift-wire": TRAIN_WHY,
  "u4b-engine-client.yml:nongui-pool": "#2130: selects the runner for standalone pushes; the queue still runs transport on hosted macOS",
  "u6-engine-store-core.yml:nongui-pool": "#2130: selects the runner for standalone pushes; the queue still runs sequences on hosted macOS",
  "lander-main-push.yml:arrival": "#3336: reports a commit that arrived without a merge group, so it can only run after the landing; it is an alarm, not a check",
});

// D523 (owner 2026-11-30, narrows D508): in a merge group the hosted claude-code-macos job runs only when the group touches its
// mac-scope paths (the list that gates it on pull requests); after the merge the main train always runs it (#1477; the push run with the train off). Hosted macOS runners often never
// start inside the queue window (D314), and a cancelled job turns the group red. Every other queue check keeps the push filters.
export const D523 = Object.freeze({ "ci.yml:claude-code-macos": "group scoped to the mac-scope paths by the mac-tail job" });

// ---- A three-valued evaluator for the subset of the expression language our `if:` lines use ----
// Returns true, false or null (unknown) for the given github.event_name.
export function evalIf(expr, eventName) {
  const src = expr.trim().replace(/^\$\{\{\s*/, "").replace(/\s*\}\}$/, "");
  let i = 0;
  const ws = () => { while (/\s/.test(src[i] ?? "")) i++; };
  const eat = (s) => { ws(); if (src.startsWith(s, i)) { i += s.length; return true; } return false; };
  const tri = { and: (a, b) => (a === false || b === false ? false : a === true && b === true ? true : null), or: (a, b) => (a === true || b === true ? true : a === false && b === false ? false : null), not: (a) => (a === null ? null : !a) };
  const skipArgs = () => { let d = 1; while (i < src.length && d) { const c = src[i++]; if (c === "'") { while (i < src.length && !(src[i] === "'" && src[i + 1] !== "'")) i += src[i] === "'" ? 2 : 1; i++; } else if (c === "(") d++; else if (c === ")") d--; } };
  const str = () => { i++; let s = ""; while (i < src.length) { if (src[i] === "'") { if (src[i + 1] === "'") { s += "'"; i += 2; continue; } i++; break; } s += src[i++]; } return s; };
  function value() { // a string, an array, a boolean or UNKNOWN
    ws();
    if (src[i] === "'") return str();
    if (eat("(")) { const v = or(); eat(")"); return v; }
    const m = /^[A-Za-z_][\w.\-]*/.exec(src.slice(i));
    if (!m) { i = src.length; return undefined; }
    i += m[0].length;
    if (m[0] === "github.event_name") return eventName;
    // The ref differs by event (Actions docs, merge_group): a push to main runs on refs/heads/main, a group on its queue branch.
    if (m[0] === "github.ref") return eventName === "push" ? "refs/heads/main" : eventName === "merge_group" ? "refs/heads/gh-readonly-queue/main/pr-1-0000" : undefined;
    if (m[0] === "github.ref_name") return eventName === "push" ? "main" : eventName === "merge_group" ? "gh-readonly-queue/main/pr-1-0000" : undefined;
    if (src[i] === "(") {
      i++;
      if (m[0] === "fromJSON") { ws(); const lit = src[i] === "'" ? str() : null; eat(")"); try { return lit === null ? undefined : JSON.parse(lit); } catch { return undefined; } }
      if (m[0] === "contains") { const a = value(); eat(","); const b = value(); eat(")"); return Array.isArray(a) && typeof b === "string" ? a.includes(b) : null; }
      if (m[0] === "startsWith" || m[0] === "endsWith") { const a = value(); eat(","); const b = value(); eat(")"); return typeof a === "string" && typeof b === "string" ? (m[0] === "startsWith" ? a.startsWith(b) : a.endsWith(b)) : null; }
      skipArgs(); return undefined;
    }
    if (m[0] === "true") return true;
    if (m[0] === "false") return false;
    return undefined;
  }
  function cmp() {
    ws();
    if (src[i] === "!" && src[i + 1] !== "=") { i++; return tri.not(cmp()); }
    const a = value();
    ws();
    const op = src.startsWith("==", i) ? "==" : src.startsWith("!=", i) ? "!=" : null;
    if (!op) return typeof a === "boolean" ? a : null;
    i += 2;
    const b = value();
    if (typeof a !== "string" || typeof b !== "string") return null;
    return op === "==" ? a === b : a !== b;
  }
  function and() { let v = cmp(); while (eat("&&")) v = tri.and(v, cmp()); return v; }
  function or() { let v = and(); while (eat("||")) v = tri.or(v, and()); return v; }
  const r = or();
  return typeof r === "boolean" ? r : null;
}

// ---- Text parsing (the workflows are plain block YAML; no parser dependency) ----
export function triggers(text) {
  const lines = text.split("\n"), at = lines.findIndex((l) => /^on:/.test(l));
  const inline = /^on:\s*(.+)$/.exec(lines[at] ?? "");
  if (inline) return { events: inline[1].replace(/[\[\]{}]/g, "").split(",").map((s) => s.trim().split(":")[0]).filter(Boolean), pushMain: true };
  const body = [];
  for (const l of lines.slice(at + 1)) { if (/^\S/.test(l)) break; body.push(l); }
  const events = body.filter((l) => /^ {2}[a-z_]+:/.test(l)).map((l) => /^ {2}([a-z_]+):/.exec(l)[1]);
  const pi = body.findIndex((l) => /^ {2}push:/.test(l));
  let pushMain = false;
  if (pi >= 0) {
    const sub = [];
    for (const l of body.slice(pi + 1)) { if (/^ {2}\S/.test(l)) break; sub.push(l); }
    const at = sub.findIndex((l) => /^ {4}branches:/.test(l));
    // The list may be inline or one item per line; a wildcard counts as main.
    const rest = at < 0 ? [] : sub.slice(at + 1), end = rest.findIndex((l) => /^ {0,4}[^ #-]/.test(l));
    const br = at < 0 ? null : [sub[at], ...rest.slice(0, end < 0 ? rest.length : end)].join("\n");
    pushMain = br ? /\bmain\b|\*/.test(br) : !sub.some((l) => /^ {4}tags:/.test(l));
  }
  return { events, pushMain };
}
export function jobs(text) {
  const lines = text.split("\n"), start = lines.findIndex((l) => /^jobs:/.test(l)), out = new Map();
  let cur = null;
  for (const line of lines.slice(start + 1)) {
    if (/^[A-Za-z_"'-]+:/.test(line)) break;
    const m = /^ {2}([A-Za-z][\w-]*):\s*$/.exec(line);
    if (m) { cur = []; out.set(m[1], cur); continue; }
    if (cur) cur.push(line);
  }
  return new Map([...out].map(([k, ls]) => {
    const i = ls.findIndex((l) => /^ {4}if:/.test(l));
    let ifExpr = null;
    if (i >= 0) {
      const v = ls[i].replace(/^ {4}if:\s*/, "");
      if (/^[>|][-+]?$/.test(v.trim())) { const buf = []; for (const l of ls.slice(i + 1)) { if (!/^ {5,}|^$/.test(l)) break; buf.push(l.trim()); } ifExpr = buf.join(" "); } else ifExpr = v;
    }
    const n = ls.find((l) => /^ {4}needs:/.test(l));
    const needs = n ? n.replace(/^ {4}needs:\s*/, "").replace(/[\[\]]/g, "").split(",").map((s) => s.trim()).filter(Boolean) : [];
    return [k, { ifExpr, needs, text: ls.join("\n") }];
  }));
}

// Whether a job can run for an event: its own if, and a needed job that cannot run skips it unless its if says otherwise.
export function canRun(all, name, event, seen = new Set()) {
  const j = all.get(name);
  if (!j || seen.has(name)) return null;
  seen.add(name);
  const own = j.ifExpr === null ? true : evalIf(j.ifExpr, event);
  if (own === false) return false;
  if (j.ifExpr === null || !/(cancelled|always|failure)\(\)/.test(j.ifExpr))
    for (const n of j.needs) if (canRun(all, n, event, new Set(seen)) === false) return false;
  return own;
}

// The push trigger's path list (block or inline form), and the queue-scope step's QUEUE_PATHS regex.
export function pushPaths(text) {
  const m = /^ {2}push:\n((?: {4}.*\n| {0}\n)+)/m.exec(text)?.[1] ?? "";
  const inline = /^ {4}paths: \[(.*)\]\s*$/m.exec(m);
  const raw = inline ? inline[1].split(",") : (/^ {4}paths:\n((?: {6}- .*\n)+)/m.exec(m)?.[1] ?? "").split("\n").map((l) => l.replace(/^ {6}- /, ""));
  return raw.map((s) => s.trim().replace(/^['"]|['"]$/g, "")).filter((s) => s && !s.startsWith("!"));
}
export const queuePaths = (text) => /^\s+QUEUE_PATHS: (.+)$/m.exec(text)?.[1] ?? null;
// A recursive glob is probed at several depths (direct child and nested), so a queue regex that covers only direct children is caught.
const samples = (glob) => ["x", "x/y/z"].map((d) => glob.replace(/\*\*/g, d).replace(/\*/g, "x"));
const sample = (glob) => samples(glob)[0];

// #2312: ci.yml calls the other queue workflows on the group commit, so they need no merge_group trigger.
const ciJobs = () => jobs(readFileSync(join(root, ".github/workflows/ci.yml"), "utf8"));
export function calledInGroups(file, all = ciJobs()) {
  const call = all.get(file.replace(/\.yml$/, ""));
  return !!call && call.text.split("\n").includes(`    uses: ./.github/workflows/${file}`) && canRun(all, file.replace(/\.yml$/, ""), "merge_group") === true;
}

// Returns the problems of one workflow text, for the file name (used by the allow-list).
export function parityProblems(file, text) {
  const t = triggers(text);
  if (!t.pushMain) return [];
  const all = jobs(text), problems = [];
  const runsOnPush = [...all.keys()].filter((k) => canRun(all, k, "push") !== false && !ALLOW[`${file}:${k}`]);
  if (!runsOnPush.length) return [];
  if (!t.events.includes("merge_group") && !calledInGroups(file)) return [`${file}: runs on push to main (${runsOnPush.join(", ")}) but has no merge_group trigger`];
  for (const k of runsOnPush) {
    if (canRun(all, k, "merge_group") === false) problems.push(`${file}:${k} runs on push to main but never in merge_group`);
    if (/!contains\(fromJSON\('\[[^\]]*"merge_group"[^\]]*\]'\), github\.event_name\)/.test(all.get(k).text)) problems.push(`${file}:${k} excludes merge_group by name`);
  }
  // Same paths: every push path must be selected by the queue-scope expression, or a group could skip a check main runs.
  const paths = pushPaths(text);
  if (paths.length) {
    const qp = queuePaths(text);
    if (!qp) problems.push(`${file}: push is path-filtered but the queue has no QUEUE_PATHS scope`);
    else {
      const re = new RegExp(qp);
      for (const p of paths) for (const s of samples(p)) if (!re.test(s)) problems.push(`${file}: push path ${p} (e.g. ${s}) is missing from QUEUE_PATHS`);
    }
  }
  if (!QUEUE_WORKFLOWS.includes(`.github/workflows/${file}`)) problems.push(`${file}: has a merge_group trigger but is not in QUEUE_WORKFLOWS, so the queue gate would not wait for it`);
  return problems;
}

const dir = join(root, ".github/workflows");
test("#2130: omitting standalone pool selection keeps both merge queue checks eligible", () => {
  for (const [file, task] of [["u4b-engine-client.yml", "transport"], ["u6-engine-store-core.yml", "sequences"]]) {
    const all = jobs(readFileSync(join(root, ".github/workflows", file), "utf8"));
    assert.equal(canRun(all, "nongui-pool", "merge_group"), false);
    assert.notEqual(canRun(all, task, "merge_group"), false, `${task} can still run when its queue tail owns it`);
    assert.match(all.get(task).text, /outputs\.attempt == github\.run_attempt && 'macos-latest' \|\| 'macos-15'/);
  }
});

test("every job that runs on a push to main also runs in the merge queue (D508)", () => {
  const problems = readdirSync(dir).filter((f) => f.endsWith(".yml")).flatMap((f) => parityProblems(f, readFileSync(join(dir, f), "utf8")));
  assert.deepEqual(problems, []);
});

test("the allow-list names real jobs and gives a reason", () => {
  for (const [key, why] of Object.entries(ALLOW)) {
    const [file, job] = key.split(":");
    assert.ok(jobs(readFileSync(join(dir, file), "utf8")).has(job), `${key} is a job`);
    assert.ok(why.length > 20, `${key} has a reason`);
  }
});

test("#2312: every queue workflow but ci.yml joins a group only through ci.yml's call", () => {
  for (const path of QUEUE_WORKFLOWS) {
    const file = path.split("/").pop(), own = triggers(readFileSync(join(root, path), "utf8")).events.includes("merge_group");
    assert.equal(own, file === "ci.yml", file);
    assert.equal(calledInGroups(file), file !== "ci.yml", file);
  }
  // Negative control: a call that a group never starts is no queue path.
  const all = ciJobs();
  all.get("desktop").ifExpr = "${{ github.event_name == 'push' }}";
  assert.equal(calledInGroups("desktop.yml", all), false);
  assert.equal(calledInGroups("train.yml"), false);
});

test("the evaluator and the check catch a post-merge-only job (negative controls)", () => {
  assert.equal(evalIf("${{ github.event_name != 'pull_request' }}", "merge_group"), true);
  assert.equal(evalIf("${{ !contains(fromJSON('[\"pull_request\",\"merge_group\"]'), github.event_name) }}", "merge_group"), false);
  assert.equal(evalIf("${{ !contains(fromJSON('[\"pull_request\",\"merge_group\"]'), github.event_name) }}", "push"), true);
  assert.equal(evalIf("${{ github.event_name == 'push' && needs.x.outputs.run == 'true' }}", "merge_group"), false);
  assert.equal(evalIf("${{ !cancelled() && (github.event_name != 'merge_group' || needs.q.outputs.run == 'true') }}", "merge_group"), null);
  const wf = (on, ifLine) => `name: x\non:\n  push:\n    branches: [main]\n${on}jobs:\n  leg:\n${ifLine}    runs-on: ubuntu-latest\n`;
  const mg = "  merge_group:\n    types: [checks_requested]\n";
  assert.match(parityProblems("x.yml", wf("", ""))[0], /no merge_group trigger/);
  assert.match(parityProblems("x.yml", wf(mg, "    if: ${{ github.event_name != 'merge_group' }}\n"))[0], /never in merge_group/);
  assert.match(parityProblems("x.yml", wf(mg, "    if: ${{ !contains(fromJSON('[\"pull_request\",\"merge_group\"]'), github.event_name) }}\n"))[0], /never in merge_group/);
  const needy = "name: x\non:\n  push:\n    branches: [main]\n" + mg + "jobs:\n  scope:\n    if: ${{ github.event_name == 'merge_group' }}\n    runs-on: ubuntu-latest\n  leg:\n    needs: scope\n    runs-on: ubuntu-latest\n";
  assert.deepEqual(parityProblems("x.yml", needy), [], "a leg that needs a merge_group-only job never runs on push, so it is not in scope");
  assert.deepEqual(parityProblems("y.yml", "name: y\non:\n  pull_request:\njobs:\n  leg:\n    runs-on: ubuntu-latest\n"), [], "no push trigger, nothing to compare");
});

// ---- D508 review fixes (macrevb-1357-1, -2) ----
const official = readFileSync(join(dir, "official-dock.yml"), "utf8");

test("a main-ref-only check or a push path missing from the queue scope fails the guard", () => {
  assert.deepEqual(parityProblems("official-dock.yml", official), [], "control: the real workflow is green");
  const refOnly = official.replace("    needs: [queue-scope, mac-tail]\n    if: ${{ !cancelled() && !failure() &&", "    needs: [queue-scope, mac-tail]\n    if: ${{ github.ref == 'refs/heads/main' && !cancelled() && !failure() &&");
  assert.notEqual(refOnly, official, "mutation applied");
  assert.match(parityProblems("official-dock.yml", refOnly).join("\n"), /never in merge_group/);
  assert.equal(evalIf("${{ github.ref == 'refs/heads/main' }}", "merge_group"), false);
  assert.equal(evalIf("${{ github.ref == 'refs/heads/main' }}", "push"), true);
  assert.equal(evalIf("${{ startsWith(github.ref, 'refs/heads/gh-readonly-queue/') }}", "merge_group"), true);
  const dropped = official.replace("^(desktop/official-visuals/dock/", "^(desktop/official-visuals/never-matches/");
  assert.notEqual(dropped, official, "mutation applied");
  assert.match(parityProblems("official-dock.yml", dropped).join("\n"), /missing from QUEUE_PATHS/);
  const narrowed = official.replace("desktop/official-visuals/dock/.*$", "desktop/official-visuals/dock/[^/]+$");
  assert.notEqual(narrowed, official, "mutation applied");
  assert.match(parityProblems("official-dock.yml", narrowed).join("\n"), /dock\/\*\* \(e\.g\. desktop\/official-visuals\/dock\/x\/y\/z\) is missing/);
  const unknown = official.replace("    if: ${{ !cancelled() && !failure() &&", "    if: ${{ inputs.anything == 'x' && !cancelled() && !failure() &&");
  assert.deepEqual(parityProblems("official-dock.yml", unknown), [], "control: an unknown input stays green");
});

// The real scope steps, run with bash against a scratch repository.
function scopeScript(text) {
  const lines = text.split("\n"), q = lines.findIndex((l) => /^\s+QUEUE_PATHS: /.test(l));
  const r = lines.findIndex((l, i) => i > q && /^ {8}run: \|$/.test(l));
  const body = [];
  for (const l of lines.slice(r + 1)) { if (l.trim() && !l.startsWith("          ")) break; body.push(l.slice(10)); }
  return body.join("\n");
}
const sh = (cwd, ...args) => spawnSync(args[0], args.slice(1), { cwd, encoding: "utf8" });
const NO_PUSH_SAMPLE = {
  "official-visuals.yml": "desktop/official-visuals/**",
  "transport-fuzz.yml": "cli/internal/appserver/**",
  "u11-cockpit.yml": "desktop/cockpit/**",
  "u11a-aggregate.yml": "scripts/testdata/u11a/**",
  "u14-harness.yml": "tools/u14/**",
};
test("scope steps: watched and producer policy diffs run, unwatched diffs skip, and an unreadable base fails", () => {
  const scopedProducers = new Set(Object.keys(resultNames).filter((path) => ![".github/workflows/ci.yml", ".github/workflows/repo-checks.yml"].includes(path)));
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".yml"))) {
    const text = readFileSync(join(dir, f), "utf8");
    // #3336: these have no push list; one of their watched paths stands in, so their scope step is still run.
    const qp = queuePaths(text), paths = NO_PUSH_SAMPLE[f] ? [NO_PUSH_SAMPLE[f]] : pushPaths(text);
    if (!qp || !paths.length) continue;
    const repo = mkdtempSync(join(tmpdir(), "scope-"));
    sh(repo, "git", "init", "-q"); sh(repo, "git", "config", "user.email", "t@example.com"); sh(repo, "git", "config", "user.name", "t");
    writeFileSync(join(repo, "base.txt"), "a");
    sh(repo, "git", "add", "-A"); sh(repo, "git", "commit", "-qm", "base");
    const base = sh(repo, "git", "rev-parse", "HEAD").stdout.trim();
    sh(repo, "git", "update-ref", "refs/remotes/origin/main", base);   // D547: desktop.yml judges the window from the merge base with main
    const script = scopeScript(text);
    // WP3.1: the Linux scope jobs read EVENT (merge_group here; the pull_request cases follow below). Other scope steps ignore it.
    const run = (b, event = "merge_group") => {
      const out = join(repo, "out.txt");
      writeFileSync(out, "");
      const env = { ...process.env, BASE: b, EVENT: event, GITHUB_WORKSPACE: root, GITHUB_OUTPUT: out, RUNNER_TEMP: repo, QUEUE_PATHS: qp,
        MAC_PATHS: /^  MAC_PATHS: (.+)$/m.exec(text)?.[1], VISUAL_PATHS: /^\s+VISUAL_PATHS: (.+)$/m.exec(text)?.[1] ?? qp };
      const r = spawnSync("bash", ["-e", "-c", script], { cwd: repo, encoding: "utf8", env });
      return { status: r.status, out: readFileSync(out, "utf8") };
    };
    const commit = (file) => { mkdirSync(join(repo, file, ".."), { recursive: true }); writeFileSync(join(repo, file), String(Math.random())); sh(repo, "git", "add", "-A"); sh(repo, "git", "commit", "-qm", file); };
    commit("docs/unwatched-note.txt");
    const unwatched = run(base);
    assert.equal(unwatched.status, 0, `${f}: unwatched diff succeeds`);
    assert.match(unwatched.out, /(run|hosted)=false/, `${f}: unwatched diff skips`);
    assert.doesNotMatch(unwatched.out, /(run|hosted)=true/, `${f}: unwatched diff does not run`);
    commit(sample(paths[0]));
    const watched = run(base);
    assert.equal(watched.status, 0, `${f}: watched diff succeeds`);
    assert.match(watched.out, /run=true/, `${f}: watched diff runs`);
    const bad = run("deadbeef".repeat(5));
    assert.notEqual(bad.status, 0, `${f}: an unreadable base fails the step`);
    assert.doesNotMatch(bad.out, /=false/, `${f}: an unreadable base never reports false`);
    if (scopedProducers.delete(`.github/workflows/${f}`)) {
      sh(repo, "git", "reset", "--hard", base);
      commit("scripts/merge-gates/rules.mjs");
      const policy = sh(repo, "git", "rev-parse", "HEAD").stdout.trim();
      const onlyPolicy = run(base);
      commit("docs/unwatched-tail.txt");
      for (const scoped of [onlyPolicy, run(policy)]) {
        assert.equal(scoped.status, 0, `${f}: policy change succeeds`);
        assert.match(scoped.out, /run=true/, `${f}: policy change forces work`);
        if (f === "u11-cockpit.yml") assert.match(scoped.out, /visual=true/, "policy change forces visual work");
      }
    }
    if (!/case "\$\{EVENT:-\}" in/.test(script)) continue;
    // WP3.1: the same scope on a pull request (the checkout is the merge commit; its first parent is the base). A PR that touches
    // only a shared script the workflow imports runs it; an unrelated PR skips it; an unknown event fails closed.
    const pr = (file) => {
      sh(repo, "git", "checkout", "-q", "-B", "base", base); sh(repo, "git", "checkout", "-q", "-B", "head", base);
      commit(file);
      sh(repo, "git", "checkout", "-q", "base");
      sh(repo, "git", "merge", "-q", "--no-ff", "-m", "merge", "head");
      return run("", "pull_request");
    };
    const prOut = pr("docs/another-unwatched-note.txt");
    assert.equal(prOut.status, 0, `${f}: unwatched PR succeeds`);
    assert.match(prOut.out, /run=false/, `${f}: unwatched PR skips`);
    assert.doesNotMatch(prOut.out, /run=true|reuse=/, `${f}: unwatched PR neither runs nor claims reuse`);
    const prIn = pr(sample(paths[0]));
    assert.equal(prIn.status, 0);
    assert.match(prIn.out, /run=true/, `${f}: watched PR runs`);
    if (["u11-cockpit.yml", "official-visuals.yml", "transport-fuzz.yml"].includes(f)) {
      const shared = pr("scripts/workflow-policy.mjs");
      assert.match(shared.out, /run=true/, `${f}: a scripts-only change to scripts/workflow-policy.mjs (imported by check-source-policy.mjs) runs it`);
    }
    assert.notEqual(run(base, "").status, 0, `${f}: no event fails the step`);
    assert.notEqual(run(base, "schedule").status, 0, `${f}: an unexpected event fails the step`);
    assert.match(run(base, "push").out, /run=true/, `${f}: push (path-filtered by its trigger) runs`);
  }
  assert.deepEqual([...scopedProducers], [], "every scoped producer was exercised");
});

test("watched paths run on the group commit even when its tree matches the PR head", () => {
  const text = readFileSync(join(dir, "u14-harness.yml"), "utf8");
  const script = scopeScript(text), qp = queuePaths(text);
  const repo = mkdtempSync(join(tmpdir(), "reuse-"));
  sh(repo, "git", "init", "-q"); sh(repo, "git", "config", "user.email", "t@example.com"); sh(repo, "git", "config", "user.name", "t");
  writeFileSync(join(repo, "a.txt"), "a"); sh(repo, "git", "add", "-A"); sh(repo, "git", "commit", "-qm", "main");
  const main = sh(repo, "git", "rev-parse", "HEAD").stdout.trim();
  sh(repo, "git", "update-ref", "refs/remotes/origin/main", main);
  sh(repo, "git", "checkout", "-q", "-b", "pr");
  mkdirSync(join(repo, "tools/u14"), { recursive: true }); writeFileSync(join(repo, "tools/u14/x.py"), "x"); sh(repo, "git", "add", "-A"); sh(repo, "git", "commit", "-qm", "pr");
  const head = sh(repo, "git", "rev-parse", "HEAD").stdout.trim();
  // the queue's group commit: main + the PR head, same tree as the head
  const group = sh(repo, "git", "commit-tree", head + "^{tree}", "-p", main, "-p", head, "-m", "group").stdout.trim();
  sh(repo, "git", "checkout", "-q", group);
  const out = join(repo, "out.txt");
  const go = () => { writeFileSync(out, ""); const r = spawnSync("bash", ["-e", "-c", script], { cwd: repo, encoding: "utf8", env: { ...process.env, BASE: main, EVENT: "merge_group", GITHUB_WORKSPACE: root, GITHUB_OUTPUT: out, QUEUE_PATHS: qp, RUNNER_TEMP: repo } }); return { status: r.status, out: readFileSync(out, "utf8") }; };
  const r = go();
  assert.equal(r.status, 0);
  assert.match(r.out, /run=true/);
  assert.doesNotMatch(r.out, /reuse=/);
  // A group whose tree differs from the head also runs.
  sh(repo, "git", "checkout", "-q", "pr"); writeFileSync(join(repo, "b.txt"), "main moved"); sh(repo, "git", "add", "-A"); sh(repo, "git", "commit", "-qm", "moved");
  const other = sh(repo, "git", "commit-tree", "HEAD^{tree}", "-p", main, "-p", head, "-m", "group2").stdout.trim();
  sh(repo, "git", "checkout", "-q", other);
  const r2 = go();
  assert.match(r2.out, /run=true/);
  assert.doesNotMatch(r2.out, /reuse=/);
});

test("gate replay: a failed scope job fails the run, so the queue gate cannot pass it", () => {
  const path = ".github/workflows/official-dock.yml";
  const run = (conclusion) => ({ id: 1, workflow_id: 7, path, name: "Official Dock geometry", status: "completed", conclusion, event: "merge_group" });
  assert.equal(ciState([run("failure")], [], { required: [path] }).state, FAILURE);
  assert.notEqual(ciState([run("success")], [], { required: [path] }).state, FAILURE);
});

// ---- #1477: a push to main leaves the macOS legs to the train ----
// Evaluates the real `if:` with the two values GitHub would supply. In a workflow the train calls, event_name and workflow_ref
// are the train's: event push, caller train.yml.
const TRAIN_REF = "modelplan/modelplan/.github/workflows/train.yml@refs/heads/main";
function legRuns(leg, event, { train = "on", ref = `modelplan/modelplan/${leg.workflow}@refs/heads/main` } = {}) {
  const all = jobs(readFileSync(join(root, leg.workflow), "utf8"));
  const expr = all.get(leg.key).ifExpr.replaceAll("vars.MAIN_TRAIN", `'${train}'`).replaceAll("github.workflow_ref", `'${ref}'`);
  return evalIf(expr, event) !== false;
}
const table = HOSTED_MAC_LEGS.filter((l) => !l.keepsPush);
test("#2540, #3250: a normal main train requests six hosted Macs with no headless owner slot, an owner_gui train four", () => {
  const train = jobs(readFileSync(join(dir, "train.yml"), "utf8"));
  const count = (inventory, ownerGui = false) => {
  const starts = [];
  const visit = (graph, prefix = "") => {
    for (const [key, job] of graph) {
      const name = prefix + key;
      if (key === "fallback") continue; // only after a confirmed acquisition miss
      const condition = (job.ifExpr ?? "true").replaceAll("vars.MAIN_TRAIN", "'on'").replaceAll("vars.MAC_POOL_INVENTORY", `'${inventory}'`).replaceAll("github.workflow_ref", `'${TRAIN_REF}'`).replaceAll("inputs.owner_gui", `'${ownerGui ? "yes" : ""}' == 'yes'`);
      if (evalIf(condition, "push") === false) continue;
      if (/^    runs-on: macos-/m.test(job.text)) starts.push(name);
      const called = /^    uses: \.\/(\.github\/workflows\/[^\n]+)$/m.exec(job.text);
      if (called) visit(jobs(readFileSync(join(root, called[1]), "utf8")), name + " / ");
      // The pinned trusted Mac selector uses hosted macos-15 for U11 and hosted
      // macos-latest for native-headless when its owner reservation is absent.
      if (/^    uses: modelplan\/modelplan\/\.github\/workflows\/trusted-mac\.yml@/m.test(job.text) &&
          /^      task: (?:native-headless|u11-native)$/m.test(job.text)) starts.push(name);
      // #3250: the native leg takes a hosted Mac unless the run was dispatched with owner_gui.
      if (/ 'native' \|\| 'native-hosted-gui' \}\}$/m.test(job.text)) {
        assert.match(job.text, /^      os: \$\{\{ inputs\.owner_gui && 'macos-latest' \|\| 'macos-15' \}\}$/m);
        if (!ownerGui) starts.push(name);
      }
    }
  };
  visit(train);
  return starts.sort();
  };
  const four = ["hosted-mac-checks-v2", "hosted-mac-evidence-v3",
    "hosted-u11-native / native", "native-headless"].sort();
  for (const inventory of ["", "off", "on"]) {
    assert.deepEqual(count(inventory), [...four, "native", "perf-hosted"].sort(), "a normal train never asks for the owner GUI Mac: " + inventory);
    assert.deepEqual(count(inventory, true), four, "owner_gui: the owner GUI Mac runs native and perf: " + inventory);
  }
});

test("#1477: the legs that keep their push are named, and only the helper producer does", () => {
  assert.deepEqual(HOSTED_MAC_LEGS.filter((l) => l.keepsPush).map((l) => l.key), ["universal-helper"]);
  const leg = HOSTED_MAC_LEGS.find((l) => l.key === "universal-helper");
  assert.ok(legRuns(leg, "push"));
  assert.ok(legRuns(leg, "push", { ref: TRAIN_REF }));
  // The reason holds while the pin requires the producing run as a whole to have succeeded on main.
  assert.match(readFileSync(join(root, "desktop/native/tools/distribution/fetch_credential_artifact.py"), "utf8"), /run\.get\('head_branch'\) != 'main'[^\n]*\n\s+or run\.get\('status'\) != 'completed' or run\.get\('conclusion'\) != 'success'/);
});
test("#1477: every macOS leg a push skips runs in the train, and comes back to the push when the train is off", () => {
  const train = readFileSync(join(dir, "train.yml"), "utf8");
  for (const leg of table) {
    const id = `${leg.workflow}:${leg.key}`;
    assert.equal(legRuns(leg, "push"), false, `${id}: the workflow's own push run skips it`);
    const shared = SHARED_MAC_LEGS[stem(leg.workflow) + ":" + leg.key];
    if (shared) {
      assert.ok(jobs(train).get(shared.job).text.includes(`- name: ${shared.step}\n`), id);
      if (leg.trainLinux) {
        for (const event of ["push", "workflow_dispatch"]) assert.equal(legRuns(leg, event, { ref: TRAIN_REF }), false, id);
        assert.ok(train.includes(`    uses: ./${leg.workflow}\n`), `${id}: the train calls its Linux jobs`);
      } else assert.ok(!train.includes(`    uses: ./${leg.workflow}\n`), `${id}: the shared job runs its only check`);
      continue;
    }
    assert.ok(legRuns(leg, "push", { ref: TRAIN_REF }), `${id}: the train (event push) runs it`);
    assert.ok(legRuns(leg, "workflow_dispatch", { ref: TRAIN_REF }), `${id}: a dispatched train runs it`);
    assert.ok(train.includes(`    uses: ./${leg.workflow}\n`), `${id}: the train calls its workflow`);
  }
  for (const leg of TRAIN_OWN_LEGS) {
    const id = `${leg.workflow}:${leg.key}`;
    assert.equal(legRuns(leg, "push"), false, `${id}: the workflow's own push run skips it`);
    assert.ok(jobs(readFileSync(join(root, leg.workflow), "utf8")).get(leg.key).ifExpr.endsWith(` && ${TRAIN_OWN_SKIP} }}`), `${id}: guard`);
    const shared = SHARED_MAC_LEGS[leg.key];
    if (shared) assert.ok(jobs(train).get(shared.job).text.includes(`- name: ${shared.step}\n`), id);
    else assert.match(train, new RegExp(`\\n  ${leg.key}:\\n    name: ${leg.job.split(" / ")[0]}\\n(?:    .*\\n)*?      task: ${leg.key}\\n`), `${id}: the train runs the same task`);
  }
  // D890: transport and sequences skip a pull_request, and run in a merge group and on dispatch as before.
  for (const leg of TRAIN_OWN_LEGS.filter((l) => SHARED_MAC_LEGS[l.key])) {
    assert.equal(legRuns(leg, "pull_request"), false, `${leg.key}: a pull request never starts the macOS leg`);
    for (const ev of ["merge_group", "workflow_dispatch"]) assert.ok(legRuns(leg, ev), `${leg.key}: ${ev} still runs it`);
  }
  for (const leg of [...table, ...TRAIN_OWN_LEGS]) {
    for (const off of ["", "off"]) assert.ok(legRuns(leg, "push", { train: off }), `${leg.key}: MAIN_TRAIN '${off}' gives the leg back to the push`);
    assert.ok(legRuns(leg, "workflow_dispatch"), `${leg.key}: dispatch unchanged`);
    assert.ok(legRuns(leg, "merge_group"), `${leg.key}: merge group unchanged`);
  }
});
test("#1477: no other hosted or owner macOS job is left on a push to main", () => {
  const known = new Set([...HOSTED_MAC_LEGS, ...TRAIN_OWN_LEGS].map((l) => `${l.workflow.split("/").pop()}:${l.key}`));
  const left = readdirSync(dir).filter((f) => f.endsWith(".yml") && f !== "train.yml").flatMap((f) => {
    const text = readFileSync(join(dir, f), "utf8");
    if (!triggers(text).pushMain) return [];
    const all = jobs(text);
    return [...all].filter(([k, j]) => /^    runs-on:.*(macos|self-hosted)|^ +os:.*(macos|matrix)/m.test(j.text) && !known.has(`${f}:${k}`) && canRun(all, k, "push") !== false).map(([k]) => `${f}:${k}`);
  });
  assert.deepEqual(left.filter((x) => !/^desktop\.yml:native(-hosted|-owner-gui)?$/.test(x)), [], "a new macOS job on a push belongs in the train");
});

// ---- D523: claude-code-macos in a group follows the mac-scope paths; after the merge it always runs ----
test("D523: a group without mac-scope paths does not schedule claude-code-macos, a push does (while the train is off)", () => {
  const ci = readFileSync(join(dir, "ci.yml"), "utf8"), all = jobs(ci);
  assert.ok(all.has("claude-code-macos") && D523["ci.yml:claude-code-macos"]);
  const cond = all.get("claude-code-macos").ifExpr;
  assert.ok(all.get("claude-code-macos").needs.includes("queue-reuse"));
  const withMac = (v, ev) => evalIf(cond.replaceAll("needs.mac-tail.outputs.mac == 'true'", v ? "true" : "false").replaceAll("needs.checks.outputs.mac == 'true'", "true"), ev);
  assert.notEqual(withMac(false, "push"), false, "with the train off the push runs it");
  assert.notEqual(withMac(true, "push"), false);
  assert.equal(withMac(false, "merge_group"), false, "a group without mac-scope paths skips it");
  assert.notEqual(withMac(true, "merge_group"), false, "a group with mac-scope paths runs it");
  assert.equal(withMac(true, "pull_request"), false, "pull requests never run it");
  // The real macscope step, against a scratch repository.
  const lines = ci.split("\n"), at = lines.findIndex((l) => /^      - id: macscope$/.test(l));
  const scope = /MAC_SCOPE: (.+)$/m.exec(lines.slice(at).join("\n"))[1];
  const r = lines.findIndex((l, i) => i > at && /^        run: \|$/.test(l));
  const body = [];
  for (const l of lines.slice(r + 1)) { if (l.trim() && !l.startsWith("          ")) break; body.push(l.slice(10)); }
  const repo = mkdtempSync(join(tmpdir(), "macscope-"));
  sh(repo, "git", "init", "-q"); sh(repo, "git", "config", "user.email", "t@example.com"); sh(repo, "git", "config", "user.name", "t");
  writeFileSync(join(repo, "base.txt"), "a"); sh(repo, "git", "add", "-A"); sh(repo, "git", "commit", "-qm", "base");
  const base = sh(repo, "git", "rev-parse", "HEAD").stdout.trim();
  const run = (b) => { const out = join(repo, "out.txt"); writeFileSync(out, ""); const x = spawnSync("bash", ["-e", "-c", body.join("\n")], { cwd: repo, encoding: "utf8", env: { ...process.env, BASE: b, GITHUB_OUTPUT: out, MAC_SCOPE: scope, RUNNER_TEMP: repo } }); return { status: x.status, out: readFileSync(out, "utf8") }; };
  const commit = (f) => { mkdirSync(join(repo, f, ".."), { recursive: true }); writeFileSync(join(repo, f), String(Math.random())); sh(repo, "git", "add", "-A"); sh(repo, "git", "commit", "-qm", f); };
  commit("docs/note.txt");
  let x = run(base); assert.equal(x.status, 0); assert.match(x.out, /mac=false/);
  commit("claude-code/tests/a.test.mjs");
  x = run(base); assert.equal(x.status, 0); assert.match(x.out, /mac=true/);
  x = run("deadbeef".repeat(5)); assert.notEqual(x.status, 0); assert.doesNotMatch(x.out, /mac=/, "an unreadable base fails closed");
  // The queue scope must match the list that gates the PR run.
  const prScope = /grep -qzE '(\^\(claude-code\/[^']*)'/.exec(ci)[1];
  assert.equal(scope.replace(/^\^/, "").replace(/\$\)$/, ")"), prScope.replace(/^\^/, "").replace(/\$\)$/, ")"));
});

// ---- #3336: a merge group tests exactly the commit that lands, so a push run of the same workflow repeats it ----
// Every workflow the group runs (ci.yml and what it calls) that still starts on a push to main, with why. The push trigger of
// all but the helper producer starts no job while MAIN_TRAIN is on (checked below); with it off, that run is the only one
// after the merge (hosted.mjs PUSH_SKIP).
const TRAIN_OFF = "no job while MAIN_TRAIN is on; with it off this push run is the Mac leg after the merge, read by post-merge.mjs";
const OWN_OFF = "no job while MAIN_TRAIN is on; with it off this push run is the Mac leg after the merge (hosted.mjs TRAIN_OWN_LEGS)";
export const PUSH_KEPT = Object.freeze({
  "ci.yml": "train-cadence.yml starts a main train from this run (#2804); no job while MAIN_TRAIN is on",
  "desktop.yml": TRAIN_OFF,
  "dock-host-port.yml": TRAIN_OFF,
  "macos-distribution.yml": TRAIN_OFF,
  "official-dock.yml": TRAIN_OFF,
  "repo-checks.yml": "to be decided in #3336",
  "u10-candidate.yml": TRAIN_OFF,
  "u11-native.yml": TRAIN_OFF,
  "u14-engine-drive.yml": TRAIN_OFF,
  "u14-macos.yml": TRAIN_OFF,
  "u4-swift-wire.yml": TRAIN_OFF,
  "u4b-engine-client.yml": OWN_OFF,
  "u6-engine-store-core.yml": OWN_OFF,
  "u7-credential-agent.yml": TRAIN_OFF,
  "u7-helper-producer.yml": "supplies the pinned credential helper, and the pin needs a wholly green run (hosted.mjs keepsPush)",
  "verification-pointer-helper.yml": TRAIN_OFF,
});
// The two entries whose push run still does work with the train on.
const RUNS_WITH_TRAIN = new Set(["repo-checks.yml", "u7-helper-producer.yml"]);

// The jobs a push to main can start. canRun lets a `!cancelled()` job outlive a need that cannot run; one whose condition
// also asks for that need's success (desktop.yml's jobs behind gui-scope) cannot start either.
export function pushJobs(file, text, train) {
  const all = jobs(text);
  for (const j of all.values()) if (j.ifExpr) j.ifExpr = j.ifExpr.replaceAll("vars.MAIN_TRAIN", `'${train}'`)
    .replaceAll("github.workflow_ref", `'modelplan/modelplan/.github/workflows/${file}@refs/heads/main'`);
  const can = new Map([...all.keys()].map((k) => [k, canRun(all, k, "push") !== false]));
  for (let changed = true; changed;) {
    changed = false;
    for (const [k, j] of all) if (can.get(k) && j.needs.some((n) => can.get(n) === false && new RegExp(`needs\\.${n}\\.result == 'success'`).test(j.ifExpr ?? ""))) {
      can.set(k, false); changed = true;
    }
  }
  return [...can].filter(([, v]) => v).map(([k]) => k);
}

test("#3336: a kept push trigger starts no job while the main train is on, and its jobs come back with it off", () => {
  for (const file of Object.keys(PUSH_KEPT)) {
    const text = readFileSync(join(dir, file), "utf8");
    assert.notDeepEqual(pushJobs(file, text, "off"), [], `${file}: with the train off the push runs something`);
    if (!RUNS_WITH_TRAIN.has(file)) assert.deepEqual(pushJobs(file, text, "on"), [], `${file}: a push repeats a job of the merge group`);
  }
});

// read: file name -> workflow text.
export function pushInGroup(read) {
  const called = [...read("ci.yml").matchAll(/^ {4}uses: \.\/\.github\/workflows\/([\w-]+\.yml)\s*$/gm)].map((m) => m[1]);
  return ["ci.yml", ...new Set(called)].filter((f) => triggers(read(f)).pushMain).sort();
}

test("a workflow the merge group runs through ci.yml has no push trigger to main without a listed reason (#3336)", () => {
  const found = pushInGroup((f) => readFileSync(join(dir, f), "utf8"));
  assert.deepEqual(found, Object.keys(PUSH_KEPT).sort(), "add the reason to PUSH_KEPT, or drop the trigger or the stale entry");
  for (const [file, why] of Object.entries(PUSH_KEPT)) assert.ok(why.trim() && !why.includes("\n"), `${file}: one line of reason`);
});

test("the push guard sees every spelling of a push to main in a called workflow", () => {
  const ci = "name: ci\non:\n  merge_group:\njobs:\n  x:\n    uses: ./.github/workflows/x.yml\n";
  const found = (on) => pushInGroup((f) => (f === "ci.yml" ? ci : `name: x\n${on}jobs:\n`));
  for (const on of ["on: push\n", "on: [push, workflow_call]\n", "on:\n  push:\n", "on:\n  push:\n    branches: [main]\n",
    "on:\n  push:\n    branches:\n      - main\n", "on:\n  push:\n    branches:\n    - release\n    - main\n",
    "on:\n  push:\n    branches: ['**']\n", "on:\n  push:\n    paths: [a]\n"]) assert.deepEqual(found(on), ["x.yml"], on);
  for (const on of ["on:\n  workflow_call:\n", "on:\n  push:\n    tags: [v1]\n", "on:\n  push:\n    branches:\n      - release\n"])
    assert.deepEqual(found(on), [], on);
});

// ---- #3336: the alarm for a commit that reaches main without a merge group (lander-main-push.yml) ----
const oid = (c) => c.repeat(40);
const OLD = oid("0"), GROUPED = oid("a"), DIRECT = oid("b");
const groupRun = (sha, over = {}) => ({ head_sha: sha, event: "merge_group", status: "completed", conclusion: "success", head_branch: `gh-readonly-queue/main/pr-1-${OLD}`, ...over });

// main: OLD <- the first of `line` <- ... <- the last. runs(sha, read) answers the run list of one commit.
function mainWith(line, runs, { issues = [], unread = [] } = {}) {
  const posts = [], reads = new Map();
  return { posts, reads, sleeps: [], gh: {
    get: async (path) => {
      const commit = /^\/git\/commits\/(\w{40})$/.exec(path)?.[1];
      if (commit) {
        const at = line.indexOf(commit);
        return { parents: [{ sha: at > 0 ? line[at - 1] : at === 0 ? OLD : oid("f") }, { sha: oid("e") }] };
      }
      const sha = /^\/actions\/workflows\/ci\.yml\/runs\?head_sha=(\w{40})&event=merge_group&/.exec(path)?.[1];
      assert.ok(sha, path);
      if (unread.includes(sha)) throw new Error("HTTP 500");
      reads.set(sha, (reads.get(sha) ?? 0) + 1);
      return { workflow_runs: runs(sha, reads.get(sha)) };
    },
    all: async () => issues,
    post: async (path, body) => { posts.push([path, body]); return { number: 7 }; },
  } };
}
const push = (world, after, before = OLD) => reportArrivals({ BEFORE: before, AFTER: after, GITHUB_REPOSITORY: "modelplan/modelplan" },
  { gh: world.gh, sleep: async (ms) => { world.sleeps.push(ms); }, out: () => {} });
const issuesMade = (world) => world.posts.filter(([path]) => path === "/issues").map(([, body]) => body);

test("#3336: a commit with a merge group is silent, a commit without one is reported as an issue", async () => {
  const queued = mainWith([GROUPED], (sha) => [groupRun(sha)]);
  assert.deepEqual(await push(queued, GROUPED), { found: [], issue: null });
  assert.deepEqual(queued.posts, []);
  assert.deepEqual(queued.sleeps, [], "a queue landing is answered at once");

  // One push, one commit of each kind: only the one without a group is named.
  const mixed = mainWith([GROUPED, DIRECT], (sha) => (sha === GROUPED ? [groupRun(sha)] : []));
  const { found, issue } = await push(mixed, DIRECT);
  assert.deepEqual(found.map((f) => f.sha), [DIRECT]);
  assert.equal(issue, 7);
  const [made] = issuesMade(mixed);
  assert.deepEqual(made.labels, [LABEL]);
  assert.match(made.body, new RegExp(`/commit/${DIRECT}\\)`));
  assert.ok(!made.body.includes(`/commit/${GROUPED}`), "the grouped commit is not reported");
  assert.equal(mixed.reads.get(DIRECT), ATTEMPTS);
  // Inside the fifteen minutes the report has, and inside the job's own limit.
  const job = readFileSync(join(dir, "lander-main-push.yml"), "utf8");
  const minutes = Number(/timeout-minutes: (\d+)/.exec(job)[1]);
  assert.ok(mixed.sleeps.reduce((a, b) => a + b, 0) < (minutes - 1) * 60_000 && minutes < 15);
});

test("#3336: a red, foreign or unfinished group does not cover a commit, and a late one does", async () => {
  for (const over of [{ conclusion: "failure" }, { conclusion: "cancelled" }, { event: "push" }, { head_branch: "topic" }, { head_sha: GROUPED }, { status: "in_progress", conclusion: null }]) {
    const world = mainWith([DIRECT], (sha) => [groupRun(sha, over)]);
    assert.deepEqual((await push(world, DIRECT)).found.map((f) => f.sha), [DIRECT], JSON.stringify(over));
  }
  const late = mainWith([GROUPED], (sha, read) => (read < 3 ? [groupRun(sha, { status: "in_progress", conclusion: null })] : [groupRun(sha)]));
  assert.deepEqual(await push(late, GROUPED), { found: [], issue: null });
  assert.equal(late.sleeps.length, 2);
});

test("#3336: what cannot be read or followed is reported, never passed, and a re-run adds no second issue", async () => {
  const unread = mainWith([GROUPED], (sha) => [groupRun(sha)], { unread: [GROUPED] });
  assert.match((await push(unread, GROUPED)).found[0].why, /could not be read/);
  // A rewind: the old head is not on the new head's first-parent line.
  const rewound = mainWith([GROUPED], (sha) => [groupRun(sha)]);
  const { found } = await push(rewound, GROUPED, oid("9"));
  assert.ok(found.some((f) => f.why.includes("not followed back")));
  assert.ok(rewound.reads.size <= MAX_COMMITS);
  const again = mainWith([DIRECT], () => [], { issues: [{ number: 3, body: `<!-- ${LABEL} ${DIRECT} -->` }] });
  assert.equal((await push(again, DIRECT)).issue, 3);
  assert.deepEqual(again.posts, []);
  await assert.rejects(push(mainWith([], () => []), "main"), /commit ids/);
});

test("#3336: the alarm runs on every push to main with the rights to read runs and open an issue, and runs no test", () => {
  const text = readFileSync(join(dir, "lander-main-push.yml"), "utf8");
  assert.deepEqual(triggers(text), { events: ["push"], pushMain: true });
  assert.doesNotMatch(text, /^    paths/m);
  const all = jobs(text);
  assert.deepEqual([...all.keys()], ["arrival"]);
  assert.notEqual(canRun(all, "arrival", "push"), false);
  for (const line of ["      contents: read", "      actions: read", "      issues: write"]) assert.ok(all.get("arrival").text.includes(line), line);
  assert.deepEqual([...all.get("arrival").text.matchAll(/^      - (?:run|uses): (.*)$/gm)].map((m) => m[1].split("@")[0]),
    ["actions/checkout", "node scripts/merge-gates/main-arrivals.mjs"]);
});
