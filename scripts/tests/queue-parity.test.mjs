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
import { HOSTED_MAC_LEGS, TRAIN_OWN_LEGS, TRAIN_OWN_SKIP } from "../merge-gates/hosted.mjs";

import { SHARED_MAC_LEGS, stem } from "../train/shared-mac.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

// "workflow-file:job" -> why it may run on a push to main and not in the queue. Keep this list short.
const TRAIN_WHY = "D587 WP2: the main train runs the Mac and GUI suites after the merge by design (merge-pipeline-v3.md); it is not a merge check, train-ok only moves the green ref and a red train is attributed and reverted (WP3)";
export const ALLOW = Object.freeze({
  "train.yml:plan": TRAIN_WHY,
  "train.yml:shadow-scope": "Observational scope logging for the post-merge train; no test or queue gate depends on this job",
  "train.yml:select-fallback": TRAIN_WHY,
  "train.yml:fallback": TRAIN_WHY,
  "train.yml:native": TRAIN_WHY,
  "train.yml:native-headless": TRAIN_WHY,
  "train.yml:perf": TRAIN_WHY,
  "train.yml:hosted-mac-checks": TRAIN_WHY,
  "train.yml:hosted-mac-evidence": TRAIN_WHY,
  "train.yml:hosted-ci": TRAIN_WHY,
  "train.yml:hosted-desktop": TRAIN_WHY,
  "train.yml:hosted-macos-distribution": TRAIN_WHY,
  "train.yml:hosted-official-dock": TRAIN_WHY,
  "train.yml:hosted-repo-checks": TRAIN_WHY,
  "train.yml:hosted-u10-candidate": TRAIN_WHY,
  "train.yml:hosted-u11-native": TRAIN_WHY,
  "train.yml:hosted-u14-engine-drive": TRAIN_WHY,
  "train.yml:hosted-u4-swift-wire": TRAIN_WHY,
  "u4b-engine-client.yml:nongui-pool": "#2130: selects the runner for standalone pushes; the queue still runs transport on hosted macOS",
  "u6-engine-store-core.yml:nongui-pool": "#2130: selects the runner for standalone pushes; the queue still runs sequences on hosted macOS",
  "dependency-wake.yml:wake": "posts an unblock comment on dependent PRs after a merge; it is not a check and cannot turn main red",
});

// D523 (owner 2026-11-30, narrows D508): in a merge group the hosted claude-code-macos job runs only when the group touches its
// mac-scope paths (the list that gates it on pull requests); after the merge the main train always runs it (#1477; the push run with the train off). Hosted macOS runners often never
// start inside the queue window (D314), and a cancelled job turns the group red. Every other queue check keeps the push filters.
export const D523 = Object.freeze({ "ci.yml:claude-code-macos": "group scoped to the mac-scope paths by queue-reuse's macscope step" });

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
    const br = sub.find((l) => /^ {4}branches:/.test(l));
    pushMain = br ? /\bmain\b/.test(br) : !sub.some((l) => /^ {4}tags:/.test(l));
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

// Returns the problems of one workflow text, for the file name (used by the allow-list).
export function parityProblems(file, text) {
  const t = triggers(text);
  if (!t.pushMain) return [];
  const all = jobs(text), problems = [];
  const runsOnPush = [...all.keys()].filter((k) => canRun(all, k, "push") !== false && !ALLOW[`${file}:${k}`]);
  if (!runsOnPush.length) return [];
  if (!t.events.includes("merge_group")) return [`${file}: runs on push to main (${runsOnPush.join(", ")}) but has no merge_group trigger`];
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
test("scope steps: watched diff runs, unwatched diff skips, an unreadable base fails the job (never a silent skip)", () => {
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".yml"))) {
    const text = readFileSync(join(dir, f), "utf8");
    const qp = queuePaths(text), paths = pushPaths(text);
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
      const env = { ...process.env, BASE: b, EVENT: event, GITHUB_OUTPUT: out, RUNNER_TEMP: repo, QUEUE_PATHS: qp,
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
});

test("WP3.1: a group whose tree is the PR head's claims reuse (which linux-ok verifies); any other group does not", () => {
  const text = readFileSync(join(dir, "u14-harness.yml"), "utf8");
  const stub = ghStub();
  const script = scopeScript(text), qp = queuePaths(text);
  const repo = mkdtempSync(join(tmpdir(), "reuse-"));
  sh(repo, "git", "init", "-q"); sh(repo, "git", "config", "user.email", "t@example.com"); sh(repo, "git", "config", "user.name", "t");
  writeFileSync(join(repo, "a.txt"), "a"); sh(repo, "git", "add", "-A"); sh(repo, "git", "commit", "-qm", "main");
  const main = sh(repo, "git", "rev-parse", "HEAD").stdout.trim();
  sh(repo, "git", "checkout", "-q", "-b", "pr");
  mkdirSync(join(repo, "tools/u14"), { recursive: true }); writeFileSync(join(repo, "tools/u14/x.py"), "x"); sh(repo, "git", "add", "-A"); sh(repo, "git", "commit", "-qm", "pr");
  const head = sh(repo, "git", "rev-parse", "HEAD").stdout.trim();
  // the queue's group commit: main + the PR head, same tree as the head
  const group = sh(repo, "git", "commit-tree", head + "^{tree}", "-p", main, "-p", head, "-m", "group").stdout.trim();
  sh(repo, "git", "checkout", "-q", group);
  const out = join(repo, "out.txt");
  stub.evidence(".github/workflows/u14-harness.yml", head, "pull_request", "success");
  const go = () => { writeFileSync(out, ""); const r = spawnSync("bash", ["-e", "-c", script], { cwd: repo, encoding: "utf8", env: { ...process.env, ...stub.env, WORKFLOW_PATH: ".github/workflows/u14-harness.yml", BASE: main, EVENT: "merge_group", GITHUB_OUTPUT: out, QUEUE_PATHS: qp, RUNNER_TEMP: repo } }); return { status: r.status, out: readFileSync(out, "utf8") }; };
  const r = go();
  assert.equal(r.status, 0);
  assert.match(r.out, /run=false/);
  assert.match(r.out, /reuse=true/);
  // a group whose tree differs from the head (main moved): runs, no reuse claim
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
  const withMac = (v, ev) => evalIf(cond.replaceAll("needs.mac-tail.outputs.mac == 'true'", v ? "true" : "false").replaceAll("needs.queue-reuse.outputs.mac == 'true'", "true"), ev);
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


// ---- Astra r1 finding 4: tree-equal reuse only with usable evidence ----
// A stand-in for gh on PATH: "gh api <url> --jq <expr>" answers from fixture files with the real jq, filtering the runs list by the
// URL's event and head_sha as the REST API does. GH_STUB_FAIL makes every call fail (an unreadable answer).
function ghStub() {
  const d = mkdtempSync(join(tmpdir(), "gh-stub-"));
  const runs = join(d, "runs.json"), jobsFile = join(d, "jobs.json"), log = join(d, "calls.log");
  writeFileSync(join(d, "gh"), [
    "#!/usr/bin/env bash", "set -eu", '[ -z "${GH_STUB_FAIL:-}" ] || exit 1', '[ "$1" = api ] || exit 3', "shift", 'url=""; jqx="."',
    'while [ $# -gt 0 ]; do case "$1" in --jq) jqx="$2"; shift 2;; *) url="$1"; shift;; esac; done',
    'echo "$url" >> "$GH_STUB_LOG"',
    'case "$url" in',
    '  */actions/runs/*/jobs*) json=$(cat "$GH_STUB_JOBS") ;;',
    '  */actions/runs\\?*) q="${url#*\\?}"; ev=""; hs=""',
    '    for kv in ${q//&/ }; do case "$kv" in event=*) ev="${kv#event=}";; head_sha=*) hs="${kv#head_sha=}";; esac; done',
    '    json=$(jq --arg ev "$ev" --arg hs "$hs" \'{workflow_runs: [.workflow_runs[] | select(($ev == "" or .event == $ev) and ($hs == "" or .head_sha == $hs))]}\' "$GH_STUB_RUNS") ;;',
    '  *) exit 4 ;;', "esac", 'jq -r "$jqx" <<<"$json"', ""].join("\n"), { mode: 0o755 });
  writeFileSync(runs, JSON.stringify({ workflow_runs: [] })); writeFileSync(jobsFile, JSON.stringify({ jobs: [] })); writeFileSync(log, "");
  return {
    env: { PATH: d + ":" + process.env.PATH, GH_STUB_RUNS: runs, GH_STUB_JOBS: jobsFile, GH_STUB_LOG: log, GITHUB_REPOSITORY: "modelplan/modelplan", GH_TOKEN: "x" },
    calls: () => readFileSync(log, "utf8"),
    // One run of path at sha for event, with a result job of the given conclusion (status "in_progress" when conclusion is null).
    evidence(path, sha, event, conclusion, { repo = "modelplan/modelplan", base = "main" } = {}) {
      writeFileSync(runs, JSON.stringify({ workflow_runs: [{ id: 5, path, event, head_sha: sha, head_repository: { full_name: repo }, pull_requests: event === "pull_request" ? [{ number: 7, base: { ref: base } }] : [] }] }));
      writeFileSync(jobsFile, JSON.stringify({ jobs: [{ id: 6, name: "result", status: conclusion ? "completed" : "in_progress", conclusion }] }));
    },
  };
}
// The run block and the literal env of the step that decides reuse: ci.yml's "reuse" step, every other workflow's "scope" step.
function reuseStep(text) {
  const lines = text.split("\n");
  const at = lines.findIndex((l, i) => /^ {6}- id: (reuse|scope)$/.test(l) && /reuse=true/.test(lines.slice(i + 1).join("\n").split(/\n {6}- /)[0]));
  const r = lines.findIndex((l, i) => i > at && /^ {8}run: \|$/.test(l));
  const env = {};
  for (const l of lines.slice(at + 1, r)) { const m = /^ {10}([A-Z_]+): (.+)$/.exec(l); if (m && !m[2].includes("$" + "{{")) env[m[1]] = m[2]; }
  const body = [];
  for (const l of lines.slice(r + 1)) { if (l.trim() && !l.startsWith("          ")) break; body.push(l.slice(10)); }
  return { script: body.join("\n"), env };
}
const REUSE_FILES = ["ci.yml", "u11-cockpit.yml", "official-visuals.yml", "u11a-aggregate.yml", "u14-harness.yml", "transport-fuzz.yml"];

test("Astra r1 finding 4: a tree-equal group reuses only a green pull_request result; a dispatch-only head runs its jobs on the group commit", () => {
  for (const f of REUSE_FILES) {
    const text = readFileSync(join(dir, f), "utf8"), path = ".github/workflows/" + f;
    const { script, env } = reuseStep(text);
    assert.equal(env.WORKFLOW_PATH, path, f + ": the step names its own workflow");
    assert.match(text, /^ {4}permissions:\n {6}contents: read\n {6}actions: read\n/m, f + ": the scope job may read Actions runs");
    // main; a PR head that changes a watched path and contains main; the group commit = main + head with the head's tree
    const repo = mkdtempSync(join(tmpdir(), "reuse4-"));
    sh(repo, "git", "init", "-q"); sh(repo, "git", "config", "user.email", "t@example.com"); sh(repo, "git", "config", "user.name", "t");
    writeFileSync(join(repo, "a.txt"), "a"); sh(repo, "git", "add", "-A"); sh(repo, "git", "commit", "-qm", "main");
    const main = sh(repo, "git", "rev-parse", "HEAD").stdout.trim();
    sh(repo, "git", "checkout", "-q", "-b", "pr");
    const watched = pushPaths(text)[0] ? sample(pushPaths(text)[0]) : "claude-code/x.mjs";
    mkdirSync(join(repo, watched, ".."), { recursive: true }); writeFileSync(join(repo, watched), "x"); sh(repo, "git", "add", "-A"); sh(repo, "git", "commit", "-qm", "pr");
    const head = sh(repo, "git", "rev-parse", "HEAD").stdout.trim();
    const group = sh(repo, "git", "commit-tree", head + "^{tree}", "-p", main, "-p", head, "-m", "group").stdout.trim();
    sh(repo, "git", "checkout", "-q", group);
    const go = (stub, extra = {}) => {
      const out = join(repo, "out.txt"); writeFileSync(out, "");
      const r = spawnSync("bash", ["-e", "-c", script], { cwd: repo, encoding: "utf8", env: { ...process.env, ...stub.env, ...env, BASE: main, EVENT: "merge_group", GITHUB_OUTPUT: out, RUNNER_TEMP: repo, ...extra } });
      return { status: r.status, out: readFileSync(out, "utf8"), log: r.stdout + r.stderr };
    };
    // control: a green result of this workflow's pull_request run at the head is usable evidence: reuse
    const green = ghStub(); green.evidence(path, head, "pull_request", "success");
    const ok = go(green);
    assert.equal(ok.status, 0, f + ": " + ok.log);
    assert.match(ok.out, /reuse=true/, f + ": green PR evidence is reused " + ok.log);
    assert.match(ok.out, /run=false/);
    assert.match(green.calls(), new RegExp("actions/runs\\?event=pull_request&head_sha=" + head), f + ": it asked for this head's pull_request runs");
    // canary: a dispatch-only head (a data-sync PR: its CI ran by workflow_dispatch, no pull_request run) cannot be reused
    const cases = {
      "dispatch-only head": (s) => s.evidence(path, head, "workflow_dispatch", "success"),
      "red PR result": (s) => s.evidence(path, head, "pull_request", "failure"),
      "PR result still running": (s) => s.evidence(path, head, "pull_request", null),
      "another workflow's run": (s) => s.evidence(".github/workflows/other.yml", head, "pull_request", "success"),
      "a fork's run": (s) => s.evidence(path, head, "pull_request", "success", { repo: "someone/fork" }),
      "a PR into another branch": (s) => s.evidence(path, head, "pull_request", "success", { base: "release" }),
      "no runs at all": () => {},
    };
    for (const [why, arrange] of Object.entries(cases)) {
      const s = ghStub(); arrange(s);
      const r = go(s);
      assert.equal(r.status, 0, f + " " + why + ": " + r.log);
      assert.doesNotMatch(r.out, /reuse=/, f + " " + why + ": no reuse claim");
      assert.match(r.out, /run=true/, f + " " + why + ": the jobs run on the group commit");
    }
    // an unreadable answer is not evidence either: run, never claim and never fail the step
    const down = ghStub(); down.evidence(path, head, "pull_request", "success");
    const r = go(down, { GH_STUB_FAIL: "1" });
    assert.equal(r.status, 0, f + " unreadable: " + r.log);
    assert.doesNotMatch(r.out, /reuse=/);
    assert.match(r.out, /run=true/);
  }
});
