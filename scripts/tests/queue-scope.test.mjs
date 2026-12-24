// SPDX-License-Identifier: MIT
// #2312: ci.yml's shared-queue-scope job decides once per merge group and calls every other queue workflow with its decision.
// The checks here run the real script in scratch repositories and replay the real workflow files as one merge-group run, so
// the gate judges the job names, conditions and result verdicts that these files produce.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as R from "../merge-gates/rules.mjs";
import * as Q from "../merge-gates/queue-mac.mjs";
import { classifyHostedCapacity, NOT_ACQUIRED, readHostedRetry } from "../merge-gates/hosted-retry.mjs";
import { main as rerunOnce } from "../rerun-once.mjs";
import * as Tail from "../merge-gates/mac-tail.mjs";
import * as Gui from "../merge-gates/gui-defer.mjs";
import { allJobs, collectDeferrals } from "../ci-pool/deferrals.mjs";
import { finalVerdict } from "../ci-ok/final.mjs";
import { JOBS, MAC, needsVerdict } from "../ci-ok/needs-verdict.mjs";
import { matches, pathList } from "../ci-ok/queue-scope.mjs";
import { parseWorkflowYaml } from "../workflow-policy.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));
const SCRIPT = join(root, "scripts/ci-ok/queue-scope.mjs");
const CI = ".github/workflows/ci.yml", CHECKS = ".github/workflows/checks.yml";
const REPO = "modelplan/modelplan";
const wfText = (path) => readFileSync(join(root, path), "utf8");
const familyOf = (path) => path.slice(".github/workflows/".length, -".yml".length);
const FAMILIES = R.QUEUE_WORKFLOWS.filter((path) => path !== CI);
const HAVE_YAML = !parseWorkflowYaml("a: 1").unavailable;

// ---- The decision script ----
function scratch(t) {
  const repo = mkdtempSync(join(tmpdir(), "queue-scope-"));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const git = (...args) => {
    const r = spawnSync("git", args, { cwd: repo, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" } });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  const write = (file, text = String(Math.random())) => { mkdirSync(join(repo, file, ".."), { recursive: true }); writeFileSync(join(repo, file), text); };
  const commit = (...files) => { for (const file of files) write(file); git("add", "-A"); git("commit", "-qm", files.join(" ") || "x"); return git("rev-parse", "HEAD"); };
  git("init", "-q");
  // The real path lists, as the group checkout holds them.
  for (const path of R.QUEUE_WORKFLOWS) write(path, wfText(path));
  const main = commit("README.txt");
  git("update-ref", "refs/remotes/origin/main", main);
  const run = (over = {}) => {
    const out = join(repo, ".git", "outputs");
    writeFileSync(out, "");
    const head = git("rev-parse", "HEAD");
    const r = spawnSync(process.execPath, [SCRIPT], { cwd: repo, encoding: "utf8", env: { ...process.env, EVENT: "merge_group", GROUP_SHA: head, GITHUB_SHA: head, BASE: main, QUEUE_MAC_MODE: "train", GITHUB_OUTPUT: out, ...over } });
    const text = readFileSync(out, "utf8");
    return { status: r.status, log: r.stdout + r.stderr, text, outputs: Object.fromEntries(text.trim().split("\n").filter(Boolean).map((line) => line.split("="))) };
  };
  return { repo, git, write, commit, main, run };
}

// The keys of every decision the gate requires, as the script names them.
const DECISIONS = Object.entries(Q.SHARED_SCOPE_OUTPUTS).flatMap(([path, outs]) => outs.map((out) => `${familyOf(path)}-${out}`));
const trueOf = (outputs) => DECISIONS.filter((key) => outputs[key] === "true").sort();
const LINUX = ["official-visuals", "transport-fuzz", "u10-candidate", "u11-cockpit", "u11a-aggregate", "u14-engine-drive", "u14-harness",
  "u4-swift-wire", "u4b-engine-client", "u6-engine-store-core"];
const ALWAYS = ["ci-run", "desktop-train", "repo-checks-run"];

test("#2312 an unrelated change scopes every family out but ci and repo-checks", (t) => {
  const s = scratch(t);
  s.commit("docs/notes.txt");
  const r = s.run();
  assert.equal(r.status, 0, r.log);
  assert.deepEqual(trueOf(r.outputs), ALWAYS);
  for (const key of DECISIONS) assert.match(r.outputs[key], /^(true|false)$/, key);
  const legacy = s.run({ QUEUE_MAC_MODE: "" });
  assert.deepEqual(trueOf(legacy.outputs), ["ci-run", "repo-checks-run"]);
});

test("#2312 a desktop change runs the desktop family and its native smoke, and the GUI share only outside train mode", (t) => {
  const s = scratch(t);
  s.commit("desktop/native/Sources/Example.swift");
  const train = s.run();
  assert.equal(train.status, 0, train.log);
  for (const key of ["desktop-run", "desktop-smoke_mac", "desktop-train"]) assert.equal(train.outputs[key], "true", key);
  for (const key of ["desktop-gui", "desktop-hosted", "desktop-headless", "transport-fuzz-run", "u11-cockpit-visual"]) assert.equal(train.outputs[key], "false", key);
  const legacy = s.run({ QUEUE_MAC_MODE: "legacy" });
  for (const key of ["desktop-run", "desktop-smoke_mac", "desktop-gui", "desktop-hosted", "desktop-headless"]) assert.equal(legacy.outputs[key], "true", key);
  assert.equal(legacy.outputs["desktop-train"], "false");
  // Only the candidate's own diff decides the smoke; the window decides the legacy macOS legs.
  const base = s.git("rev-parse", "HEAD");
  s.commit("docs/tail.txt");
  const tail = s.run({ BASE: base, QUEUE_MAC_MODE: "legacy" });
  assert.deepEqual([tail.outputs["desktop-run"], tail.outputs["desktop-smoke_mac"], tail.outputs["desktop-gui"]], ["false", "false", "true"]);
  s.commit("desktop/native/README.md");
  assert.equal(s.run({ BASE: s.git("rev-parse", "HEAD^") }).outputs["desktop-smoke_mac"], "false", "documentation needs no smoke");
});

test("#2312 a producer-policy change runs every Linux family, also when an earlier entry of the window made it", (t) => {
  const want = [...ALWAYS, "desktop-run", "u11-cockpit-visual", ...LINUX.map((family) => `${family}-run`)].sort();
  for (const file of ["scripts/ci-ok/final.mjs", "scripts/ci-pool/select.mjs", "scripts/merge-gates/rules.mjs", ".github/workflows/merge-gates.yml"]) {
    const s = scratch(t);
    const earlier = s.commit(file);
    assert.deepEqual(trueOf(s.run().outputs), want, file);
    s.commit("docs/later.txt");
    assert.deepEqual(trueOf(s.run({ BASE: earlier }).outputs), want, `${file} earlier in the window`);
  }
});

test("#2312 a wrong commit, event or base and a missing or repeated path list fail without any decision", (t) => {
  const s = scratch(t);
  s.commit("desktop/native/a.swift");
  const fails = (label, over) => { const r = s.run(over); assert.notEqual(r.status, 0, label); assert.equal(r.text, "", label); assert.match(r.log, /::error title=shared queue scope::/, label); };
  assert.equal(s.run().status, 0, "control");
  const stale = s.main;
  fails("stale group commit in the event", { GROUP_SHA: stale });
  fails("another commit in the run", { GITHUB_SHA: stale });
  fails("another checkout", { GROUP_SHA: stale, GITHUB_SHA: stale });
  fails("no group commit", { GROUP_SHA: "" });
  fails("unreadable base", { BASE: "deadbeef".repeat(5) });
  fails("no base", { BASE: "" });
  fails("another event", { EVENT: "pull_request" });
  const path = ".github/workflows/transport-fuzz.yml", text = wfText(path);
  for (const [label, changed] of [["missing", text.replace("QUEUE_PATHS: ", "OTHER_PATHS: ")], ["repeated", text.replace(/^( +QUEUE_PATHS: .*)$/m, "$1\n$1")], ["invalid", text.replace(/QUEUE_PATHS: .*/, "QUEUE_PATHS: ^(a[)")]]) {
    assert.notEqual(changed, text, label);
    s.write(path, changed);
    fails(`${label} path list`, {});
  }
  s.write(path, text);
  s.git("update-ref", "-d", "refs/remotes/origin/main");
  fails("no main ref", {});
});

test("#2312 path lists come from the families and are matched as they match them", () => {
  assert.throws(() => pathList("env:\n", "QUEUE_PATHS"), /found 0/);
  assert.equal(matches("^(a/)", Buffer.from("b\0a/ö\nx\0")), true);
  assert.equal(matches("^(x)", Buffer.from("a\nx\0")), false, "a newline inside a name starts no new path");
  assert.throws(() => matches("^(", Buffer.from("a\0")), /path match failed/);
});

// Each family's own shell step, still used on pull requests, must decide the same for the same group.
test("#2312 the shared decision equals each family's own scope step", async (t) => {
  const s = scratch(t);
  const files = [["docs/a.txt"], ["scripts/merge-gates/rules.mjs"], ["desktop/native/a.swift", "docs/ü.txt"], ["desktop/native/README.md"], ["schema/app-cli/x.json"],
    ["cli/internal/quota/x.go"], ["cli/internal/appserver/x.go"], ["desktop/official-visuals/dock/x/y.png"], ["clients/swift/ModelPlanWire/x.swift"], ["tools/u14/x.py"], ["desktop/cockpit/x.ts"], ["scripts/test-transport-fuzz.sh"]];
  const steps = R.QUEUE_WORKFLOWS.filter((path) => ![CI, ".github/workflows/repo-checks.yml"].includes(path)).map((path) => {
    const text = wfText(path), step = text.slice(text.indexOf("\n  queue-scope:\n")).split("\n      - id: scope\n")[1], lines = step.split("\n");
    const body = [];
    for (const line of lines.slice(lines.findIndex((l) => /^ {8}run: \|$/.test(l)) + 1)) { if (line.trim() && !line.startsWith("          ")) break; body.push(line.slice(10)); }
    const env = Object.fromEntries(["QUEUE_PATHS", "VISUAL_PATHS", "MAC_PATHS"].map((key) => [key, new RegExp(`^ +${key}: (.+)$`, "m").exec(text)?.[1] ?? ""]));
    return { family: familyOf(path), body: body.join("\n"), env };
  });
  assert.equal(steps.length, 19);
  let base = s.main;
  for (const [n, group] of files.entries()) {
    s.commit(...group);
    // The first three groups form one window; the others start on main.
    if (n >= 3) { base = s.git("rev-parse", "HEAD^"); s.git("update-ref", "refs/remotes/origin/main", base); }
    for (const mode of n % 2 ? ["train"] : ["legacy", "TRAIN"]) {
      const shared = s.run({ BASE: base, QUEUE_MAC_MODE: mode });
      assert.equal(shared.status, 0, shared.log);
      for (const { family, body, env } of steps) {
        const out = join(s.repo, ".git", "family");
        writeFileSync(out, "");
        const r = spawnSync("bash", ["-e", "-c", body], { cwd: s.repo, encoding: "utf8", env: { ...process.env, ...env, BASE: base, EVENT: "merge_group", GITHUB_WORKSPACE: root, GITHUB_OUTPUT: out, RUNNER_TEMP: join(s.repo, ".git"), QUEUE_MAC_MODE: mode } });
        assert.equal(r.status, 0, `${family}: ${r.stderr}`);
        const own = Object.fromEntries(readFileSync(out, "utf8").trim().split("\n").map((line) => line.split("=")));
        if (family === "desktop") own.train ??= "false";
        for (const [key, value] of Object.entries(own)) assert.equal(shared.outputs[`${family}-${key}`], value, `${group[0]} ${mode}: ${family}.${key}`);
        assert.ok(own.run, family);
      }
    }
    base = s.git("rev-parse", "HEAD");
  }
});

// ---- The workflow files as one merge-group run ----
const docs = new Map();
const docOf = (path) => { if (!docs.has(path)) docs.set(path, parseWorkflowYaml(wfText(path)).doc); return docs.get(path); };
const G = "c".repeat(40), QUEUE_BASE = "b".repeat(40);
const T0 = Date.parse("2026-12-22T12:00:00Z");
// Missing properties read as '' in expressions.
const context = (value) => new Proxy(value ?? {}, { get: (o, key) => { const v = o[key]; return v && typeof v === "object" ? context(v) : v ?? ""; } });
function evaluate(source, scope) {
  const js = source.split(/('(?:[^']|'')*')/).map((part, i) => i % 2 ? JSON.stringify(part.slice(1, -1).replace(/''/g, "'")) : part
    .replace(/\.([A-Za-z_][\w]*(?:-[\w-]+))/g, '["$1"]')).join("");
  return new Function(...Object.keys(scope), `return (${js});`)(...Object.values(scope));
}
const whole = (text) => /^\$\{\{((?:(?!\}\})[^])*)\}\}$/.exec(String(text).trim())?.[1].trim();
const expand = (text, scope) => { const e = whole(text); return e ? evaluate(e, scope) : String(text).replace(/\$\{\{([^]*?)\}\}/g, (_, x) => String(evaluate(x, scope))); };
const PINNED = /^modelplan\/modelplan\/(\.github\/workflows\/[\w-]+\.yml)@[0-9a-f]{40}$/;

// Replays every job of ci.yml for a merge group: decisions are the shared script's outputs, `results` maps a listed job name to
// a conclusion other than success. Returns the jobs as the Actions jobs API lists them.
// top, event and pull (#3034): the same replay of checks.yml, for a merge group or for a pull request.
function replay(decisions, { mode = "train", results = {}, stepsOf = (steps) => steps, top = CI, event = "merge_group", pull = null, docFor = docOf } = {}) {
  const shared = top === CI ? Q.SHARED_SCOPE_JOB : "scope";
  const listed = [];
  const github = { event_name: event, event: { ...(pull ? { action: "synchronize", pull_request: pull } : { merge_group: { head_sha: G, base_sha: QUEUE_BASE } }), repository: { default_branch: "main" } }, sha: G,
    repository: REPO, ref: `refs/heads/gh-readonly-queue/main/pr-7-${QUEUE_BASE}`, run_id: 1, run_attempt: 1, workflow_ref: `${REPO}/${CI}@refs/heads/gh-readonly-queue/main/pr-7-${QUEUE_BASE}` };
  const add = (name, conclusion, labels = [], extra = {}) => { listed.push({ id: 1000 + listed.length, name, status: "completed", conclusion, labels, runner_group_name: "GitHub Actions",
    steps: [], run_id: 1, run_attempt: 1, head_sha: G, created_at: new Date(T0 - 60000).toISOString(), started_at: new Date(T0 - 60000).toISOString(), ...extra }); return conclusion; };
  const call = (path, prefix, inputs) => {
    const { jobs } = docFor(path), done = {};
    const needsOf = (job) => [job.needs ?? []].flat();
    const ancestors = (id, seen = new Set()) => { for (const n of needsOf(jobs[id])) if (!seen.has(n)) { seen.add(n); ancestors(n, seen); } return seen; };
    const visit = (id) => {
      if (done[id]) return;
      const job = jobs[id];
      needsOf(job).forEach(visit);
      const up = [...ancestors(id)].map((n) => done[n].result);
      const scope = { github: context(github), inputs: context(inputs), vars: context({ QUEUE_MAC_MODE: mode, MAIN_TRAIN: "on" }), needs: context(Object.fromEntries(needsOf(job).map((n) => [n, done[n]]))),
        cancelled: () => false, always: () => true, failure: () => up.includes("failure"), success: () => up.every((r) => r === "success"),
        fromJSON: JSON.parse, toJSON: (v) => JSON.stringify(v), startsWith: (a, b) => String(a).startsWith(b), contains: (a, b) => a.includes(b), format: (f, ...a) => f.replace(/\{(\d)\}/g, (_, i) => a[i]) };
      const cond = String(job.if ?? "success()");
      const condition = whole(cond) ?? cond;
      const runs = !!evaluate(condition, scope) && (/\b(?:cancelled|always|failure|success)\(\)/.test(condition) || scope.success());
      const raw = String(job.name ?? id);
      if (!runs) { add(prefix + (whole(raw) ?? raw), "skipped"); done[id] = { result: "skipped", outputs: {} }; return; }
      const matrix = Object.entries(job.strategy?.matrix ?? {}).reduce((rows, [key, values]) => {
        const list = typeof values === "string" ? evaluate(whole(values), scope) : values;
        return rows.flatMap((row) => list.map((value) => ({ ...row, [key]: value })));
      }, [{}]);
      const all = matrix.map((row) => {
        const at = { ...scope, matrix: context(row) };
        const name = prefix + (job.name ? expand(raw, at) : id + (Object.keys(row).length ? ` (${Object.values(row).join(", ")})` : ""));
        if (job.uses) {
          const target = PINNED.exec(job.uses)?.[1] ?? job.uses.replace(/^\.\//, "");
          const nested = call(target, `${name} / `, Object.fromEntries(Object.entries(job.with ?? {}).map(([key, value]) => [key, typeof value === "string" ? expand(value, at) : value])));
          return nested;
        }
        let conclusion = results[name] ?? "success", steps = [];
        if (id === shared && !prefix) {
          at.steps = context({ scope: { outputs: decisions } });
          steps = stepsOf((job.steps ?? []).filter((s) => s.name).map((s) => ({ name: expand(s.name, at), status: "completed", conclusion: !s.if || evaluate(whole(s.if), at) ? "success" : "skipped" })));
        }
        const judge = (job.steps ?? []).find((s) => s.run === "node scripts/ci-ok/final.mjs");
        if (judge && !results[name]) conclusion = finalVerdict(JSON.parse(judge.env.NEEDS.includes("toJSON") ? JSON.stringify(Object.fromEntries(needsOf(job).map((n) => [n, { result: done[n].result }]))) : expand(judge.env.NEEDS, at)), JSON.parse(expand(judge.env.EXPECT, at))).ok ? "success" : "failure";
        if ((job.steps ?? []).some((s) => s.run === "node scripts/ci-ok/needs-verdict.mjs"))
          conclusion = needsVerdict({ event, needs: Object.fromEntries(needsOf(job).map((n) => [n, done[n]])) }).ok ? "success" : "failure";
        add(name, conclusion, [expand(job["runs-on"], at)].flat(), { steps });
        // On a pull request desktop.yml still decides for itself.
        const local = id === "queue-scope" && conclusion === "success" ? { run: decisions[`${familyOf(path)}-run`] } : {};
        return { result: conclusion, outputs: id === shared && conclusion === "success" ? decisions : local };
      });
      const result = all.every((r) => r.result === "skipped") ? "skipped" : all.find((r) => !["success", "skipped"].includes(r.result))?.result ?? "success";
      done[id] = { result, outputs: all[0].outputs };
    };
    Object.keys(jobs).forEach(visit);
    const values = Object.values(done).map((d) => d.result);
    const outputs = Object.fromEntries(Object.entries((docFor(path).on ?? docFor(path).true)?.workflow_call?.outputs ?? {}).map(([key, o]) => [key, evaluate(whole(o.value), { jobs: context(done), github: context(github), inputs: context(inputs) })]));
    return { result: values.find((r) => !["success", "skipped"].includes(r)) ?? "success", outputs };
  };
  call(top, "", {});
  return listed;
}
const groupRun = (jobs, over = {}) => ({ id: 1, workflow_id: 1, path: CI, name: "ci", event: "merge_group", status: "completed",
  conclusion: jobs.every((j) => ["success", "skipped"].includes(j.conclusion)) ? "success" : "failure", head_sha: G, run_attempt: 1, check_suite_id: 9,
  head_repository: { full_name: REPO }, head_branch: `gh-readonly-queue/main/pr-7-${QUEUE_BASE}`, created_at: new Date(T0 - 120000).toISOString(), updated_at: new Date(T0).toISOString(), jobs, ...over });
const scopeOf = (on, { train = true } = {}) => ({ ...Object.fromEntries(DECISIONS.map((key) => [key, String(["ci-run", "repo-checks-run", ...on, ...(train ? ["desktop-train"] : [])].includes(key))])),
  "desktop-hosted": String(on.includes("desktop-gui")), "desktop-headless": String(on.includes("desktop-gui")), "u11-cockpit-rocket_frozen_base": "a".repeat(40) });
const UNRELATED = scopeOf([]);
const DESKTOP_CHANGE = scopeOf(["desktop-run", "desktop-smoke_mac"]);
const PRODUCER = scopeOf(["desktop-run", "u11-cockpit-visual", ...LINUX.map((family) => `${family}-run`)]);
const smoke = (run) => R.queueNativeSmoke({ queueRuns: [run], queueStatuses: [], groupSha: G, now: T0 });
const producer = (run, candidatePaths = ["scripts/ci-ok/final.mjs"]) => Q.producerJobsState([run], G, { candidatePaths });
const full = (run, queueMac = "train", macExempt = true) => R.queueCommitState({ queueRuns: [run], queueCheckRuns: run.jobs.map((j) => ({ ...j, check_suite: { id: 9 } })), groupSha: G, now: T0, queueMac, macExempt });
const RESULTS = Object.values(JSON.parse(readFileSync(join(root, "scripts/ci-ok/results.json"), "utf8")));

test("#2312 the replayed merge group is green for an unrelated, a desktop and a producer change, with every required name", { skip: !HAVE_YAML }, () => {
  for (const [label, scope, ran, idle] of [
    ["unrelated", UNRELATED, ["repo-checks / checks"], ["desktop / native-partition", "desktop / native-smoke", "transport-fuzz / linux", "u11-cockpit / visual"]],
    ["desktop", DESKTOP_CHANGE, ["desktop / native-partition", "desktop / cockpit-pins", "desktop / native-smoke"], ["transport-fuzz / linux"]],
    ["producer", PRODUCER, ["desktop / native-partition", "transport-fuzz / linux", "u11-cockpit / webkit-shard / 1", `u11-cockpit / webkit-shard / ${Q.WEBKIT_SHARDS.at(-1)}`, "u11-cockpit / visual", "u4b-engine-client / transport (ubuntu-latest) / transport"], ["desktop / native-smoke"]],
  ]) {
    const run = groupRun(replay(scope));
    const at = (name) => run.jobs.filter((j) => j.name === name);
    assert.deepEqual(run.jobs.filter((j) => j.conclusion === "failure").map((j) => j.name), [], label);
    assert.equal(smoke(run).state, R.SUCCESS, `${label}: ${smoke(run).why}`);
    assert.equal(full(run).state, R.SUCCESS, `${label}: ${full(run).why}`);
    // The independent producer check ignores the recorded scope, so only a group that ran everything passes it.
    assert.equal(producer(run).state, label === "producer" ? R.SUCCESS : R.FAILURE, label);
    for (const name of RESULTS) assert.deepEqual(at(name).map((j) => j.conclusion), ["success"], `${label}: ${name}`);
    for (const name of ran) assert.deepEqual(at(name).map((j) => j.conclusion), ["success"], `${label}: ${name}`);
    for (const name of idle) assert.ok(!run.jobs.some((j) => (j.name === name) && j.conclusion !== "skipped"), `${label}: ${name}`);
    // One scope runner, and no job name that the gate reads as an old local scope record.
    assert.ok(!run.jobs.some((j) => /(?:^| \/ )queue-(?:scope|reuse)$/.test(j.name)), label);
    assert.equal(run.jobs.filter((j) => /scope|draft-proof/.test(j.name) && j.conclusion !== "skipped" && !/result/.test(j.name)).length, 1, label);
    if (label !== "desktop") assert.ok(!run.jobs.some((j) => j.conclusion !== "skipped" && Q.onMacRunner(j)), `${label}: no Mac`);
    else assert.deepEqual(run.jobs.filter((j) => j.conclusion !== "skipped" && Q.onMacRunner(j)).map((j) => j.name), ["desktop / native-smoke"]);
  }
});

test("#2312 legacy mode keeps the macOS tail and an unrelated group green", { skip: !HAVE_YAML }, () => {
  const run = groupRun(replay(scopeOf([], { train: false }), { mode: "legacy" }));
  assert.ok(run.jobs.some((j) => j.name === "u14-macos / mac-tail / defer" && j.conclusion === "success"));
  assert.equal(full(run, "legacy", false).state, R.SUCCESS, full(run, "legacy", false).why);
  const flipped = groupRun(replay(UNRELATED));
  assert.equal(full(flipped, "legacy", false).state, R.FAILURE, "a group built in train mode needs a rebuild after a rollback of the variable");
});

test("#2312 a missing, failed or skipped required job blocks the replayed group and its native check", { skip: !HAVE_YAML }, () => {
  for (const [job, result] of [["transport-fuzz / linux", "transport-fuzz result"], ["u11-cockpit / webkit-shard / 3", "u11-cockpit result"], ["u11-cockpit / visual", "u11-cockpit result"],
    ["desktop / cockpit-pins", "desktop result"], ["repo-checks / checks", "repo-checks result"], ["u6-engine-store-core / sequences (ubuntu-latest) / sequences", "u6-engine-store-core result"], ["cli", "ci result"]]) {
    for (const conclusion of ["failure", "cancelled", "skipped"]) {
      const run = groupRun(replay(PRODUCER, { results: { [job]: conclusion } }));
      for (const state of [smoke(run), producer(run), full(run)]) assert.notEqual(state.state, R.SUCCESS, `${job} ${conclusion}`);
      if (conclusion !== "skipped" || !/\d$| \/ .* \/ /.test(job)) assert.equal(run.jobs.find((j) => j.name === result).conclusion, "failure", `${job} ${conclusion}`);
    }
    const gone = replay(PRODUCER).filter((j) => j.name !== job);
    for (const state of [smoke(groupRun(gone)), producer(groupRun(gone))]) assert.notEqual(state.state, R.SUCCESS, `${job} not listed`);
  }
  const noSmoke = groupRun(replay(DESKTOP_CHANGE, { results: { "desktop / native-smoke": "failure" } }));
  assert.notEqual(smoke(noSmoke).state, R.SUCCESS, "the native smoke still decides");
  // The smoke is judged by modelplan-gates, as before; the desktop result covers the Linux jobs.
  assert.equal(noSmoke.jobs.find((j) => j.name === "desktop result").conclusion, "success");
});

test("#2312 stale, wrong-commit, incomplete and conflicting scope records never admit", { skip: !HAVE_YAML }, () => {
  const other = "e".repeat(40);
  const cases = {
    "another SHA": (steps) => steps.map((s) => ({ ...s, name: s.name.replace(G, other) })),
    "no SHA": (steps) => steps.filter((s) => !s.name.includes("sha=")),
    "a missing decision": (steps) => steps.filter((s) => !s.name.startsWith("Shared queue scope: u14-macos.run=")),
    "both decisions": (steps) => steps.map((s) => s.name.startsWith("Shared queue scope: u14-macos.run=") ? { ...s, conclusion: "success" } : s),
    "a repeated record": (steps) => [...steps, steps.at(-1)],
    "a failed record": (steps) => steps.map((s) => s.name.endsWith("u14-macos.run=false") ? { ...s, conclusion: "failure" } : s),
  };
  for (const [label, stepsOf] of Object.entries(cases)) {
    const run = groupRun(replay(UNRELATED, { stepsOf }));
    for (const state of [smoke(run), full(run), producer(run)]) assert.notEqual(state.state, R.SUCCESS, label);
  }
  const jobs = replay(UNRELATED);
  assert.notEqual(smoke(groupRun(jobs, { head_sha: other })).state, R.SUCCESS, "run of another commit");
  assert.notEqual(smoke(groupRun(jobs, { run_attempt: 2 })).state, R.SUCCESS, "jobs of an older attempt");
  assert.notEqual(smoke(groupRun(jobs.map((j) => j.name === Q.SHARED_SCOPE_JOB ? { ...j, head_sha: other } : j))).state, R.SUCCESS, "scope job of another commit");
  // A failed scope job starts no family and fails every required result.
  const failed = groupRun(replay({}, { results: { [Q.SHARED_SCOPE_JOB]: "failure" } }));
  assert.ok(FAMILIES.every((path) => failed.jobs.some((j) => j.name === familyOf(path) && j.conclusion === "skipped")));
  for (const name of RESULTS) assert.equal(failed.jobs.find((j) => j.name === name).conclusion, "failure", name);
  assert.notEqual(smoke(failed).state, R.SUCCESS);
  // An undecided output is neither "run" nor "skip".
  const undecided = groupRun(replay({ ...UNRELATED, "transport-fuzz-run": "" }));
  assert.equal(undecided.jobs.find((j) => j.name === "transport-fuzz result").conclusion, "failure");
  assert.notEqual(smoke(undecided).state, R.SUCCESS);
});

test("#2312 pull requests and main pushes start none of the group jobs", { skip: !HAVE_YAML }, () => {
  const { jobs } = docOf(CI);
  assert.deepEqual(Object.keys(jobs).filter((id) => jobs[id].uses && id !== "mac-tail").sort(), FAMILIES.map(familyOf).sort());
  for (const [id, job] of Object.entries(jobs)) {
    if (id === Q.SHARED_SCOPE_JOB || FAMILIES.some((path) => familyOf(path) === id)) assert.equal(job.if, "${{ github.event_name == 'merge_group' }}", id);
  }
  assert.equal(jobs["queue-reuse"].name, "draft-proof");
  assert.doesNotMatch(jobs["queue-reuse"].if, /merge_group/);
  assert.deepEqual(jobs[Q.SHARED_SCOPE_JOB].permissions, { contents: "read" });
  assert.equal(jobs[Q.SHARED_SCOPE_JOB]["runs-on"], "ubuntu-latest");
});

// GitHub refuses to start a run when a nested job asks for more than its caller grants, even a job that would be skipped.
test("#2312 every nested call is covered by its caller's token permissions", { skip: !HAVE_YAML }, () => {
  const RANK = { none: 0, read: 1, write: 2 };
  let checked = 0, deepest = 0;
  const unique = new Set();
  const walk = (path, granted, trail) => {
    const doc = docOf(path);
    deepest = Math.max(deepest, trail.length);
    for (const [id, job] of Object.entries(doc.jobs)) {
      const asked = job.permissions ?? doc.permissions;
      const at = [...trail, `${path}:${id}`];
      if (granted) for (const [scope, level] of Object.entries(asked ?? {})) { checked++; assert.ok(RANK[level] <= RANK[granted[scope] ?? "none"], `${at.join(" > ")} asks for ${scope}: ${level}`); }
      if (!job.uses) continue;
      const target = PINNED.exec(job.uses)?.[1] ?? job.uses.replace(/^\.\//, "");
      unique.add(job.uses);
      // The pinned file is another revision of trusted-mac.yml; its callers are unchanged here.
      if (job.uses.startsWith("./")) walk(target, asked ?? granted, at);
    }
  };
  for (const top of [CI, CHECKS, ".github/workflows/train.yml"]) {
    unique.clear();
    walk(top, null, []);
    // GitHub's limits for one run: 50 reusable workflows, ten levels.
    assert.ok(unique.size <= 50 && deepest <= 9, `${top}: ${unique.size} reusable workflows, ${deepest} levels`);
  }
  assert.ok(checked > 50);
});

test("#2312 the called workflows share no concurrency group, so none cancels another in the one run", { skip: !HAVE_YAML }, () => {
  const groups = [...R.QUEUE_WORKFLOWS, CHECKS].map((path) => docOf(path).concurrency.group.split("${{")[0]);
  assert.ok(groups.every(Boolean));
  assert.equal(new Set(groups).size, groups.length);
});

// ---- Readers of single families keep working on the shared run ----
test("#2312 only a missing Mac for the called native smoke gets the retry budget", { skip: !HAVE_YAML }, async () => {
  const make = (names) => {
    const jobs = replay(DESKTOP_CHANGE).map((j) => names.includes(j.name) ? { ...j, conclusion: "cancelled", steps: [], runner_id: 0, runner_name: "" } : j);
    return groupRun(jobs);
  };
  const gh = { get: async () => [{ message: NOT_ACQUIRED }] };
  const run = make(["desktop / native-smoke"]);
  assert.equal(Q.smokeRun([run]), run);
  await classifyHostedCapacity(gh, run, run.jobs);
  assert.deepEqual([run.hostedCapacityOnly, run.hostedFamilies[".github/workflows/desktop.yml"].smoke], [true, true]);
  const waiting = smoke(run);
  assert.equal(waiting.state, R.PENDING, waiting.why);
  assert.match(waiting.why, /native-smoke/);
  const one = attemptOf(DESKTOP_CHANGE, 1, { mac: [SMOKE] }), second = capacityWorld([one, attemptOf(DESKTOP_CHANGE, 2, { mac: [SMOKE], from: one })]);
  await readHostedRetry(second.gh, second.run, T0, second.gh);
  assert.equal(smoke(second.run).state, R.FAILURE, "one retry only");
  assert.match(smoke(second.run).why, /attempt limit reached/);
  const unknown = make(["desktop / native-smoke"]);
  await classifyHostedCapacity({ get: async () => [] }, unknown, unknown.jobs);
  assert.ok(!unknown.hostedFamilies[".github/workflows/desktop.yml"].smoke);
  assert.equal(smoke(unknown).state, R.FAILURE);
  const old = { path: ".github/workflows/desktop.yml", jobs: [] };
  assert.equal(Q.smokeRun([{ path: CI, jobs: [{ name: "cli" }] }, old]), old, "an older group keeps its own desktop run");
});

// ---- One run, many families: a family's verdict and retry budget are its own (architecture review of #2844) ----
const LEGACY_MACS = scopeOf(["desktop-run", "desktop-smoke_mac", "official-dock-run"], { train: false });
const SMOKE = "desktop / native-smoke", DOCK = "official-dock / geometry";
const missed = (job) => ({ ...job, conclusion: "cancelled", labels: ["macos-15"], steps: [], runner_id: 0, runner_name: "" });
// One attempt of the shared run. GitHub copies the jobs a partial rerun leaves alone into the new attempt: new ids, the old times.
function attemptOf(decisions, n, { mac = [], failed = [], from = null, mode = "train" } = {}) {
  const at = (k) => new Date(T0 - 600000 + k * 60000).toISOString();
  return replay(decisions, { mode }).map((job, i) => {
    const before = from?.find((j) => j.name === job.name);
    const reran = !from || mac.includes(job.name) || failed.includes(job.name) || !["success", "skipped"].includes(before.conclusion) && from.reran?.includes(job.name);
    const base = reran ? { ...job, started_at: at(n), completed_at: at(n) } : before;
    const now = mac.includes(job.name) ? missed(base) : failed.includes(job.name) ? { ...base, conclusion: "failure" } : base;
    return { ...now, id: n * 10000 + i, run_attempt: n };
  });
}
// The API as the evaluator and the retry worker read it. Only a job's own first record carries GitHub's annotation, not its copies.
function capacityWorld(attempts, over = {}) {
  const run = groupRun(attempts.at(-1), { run_attempt: attempts.length, conclusion: "failure", html_url: "https://example.invalid", ...over });
  const originals = new Map();
  for (const job of attempts.flat()) if (job.runner_id === 0) { const key = job.name + job.started_at; if (!originals.has(key)) originals.set(key, job.id); }
  const annotated = new Set(originals.values()), posts = [], issues = [];
  const gh = {
    async get(path) {
      const note = /^\/check-runs\/(\d+)\/annotations$/.exec(path);
      if (note) return annotated.has(Number(note[1])) ? [{ message: NOT_ACQUIRED }] : [];
      return structuredClone({ ...run, jobs: undefined });
    },
    async all(path) { return path.startsWith("/issues") ? issues : [structuredClone({ ...run, jobs: undefined })]; },
    async runJobs(r) { return structuredClone(attempts[r.run_attempt - 1]); },
    async post(path, body) { posts.push(path === "/issues" ? body.title : path); if (path === "/issues") issues.push({ ...body, user: { id: 41898282 } }); },
  };
  const work = () => rerunOnce({ GITHUB_REPOSITORY: REPO, RUN_ID: "1" }, { gh, now: () => T0, sleep: async () => {}, event: null });
  return { run, gh, posts, issues, work, id: (name) => attempts.at(-1).find((j) => j.name === name).id };
}

test("#2844 a missed native smoke keeps its one retry when another family fails", { skip: !HAVE_YAML }, async () => {
  const first = attemptOf(DESKTOP_CHANGE, 1, { mac: [SMOKE], failed: ["repo-checks / checks"] });
  const w = capacityWorld([first]);
  await w.work();
  assert.deepEqual(w.posts, [`/actions/jobs/${w.id(SMOKE)}/rerun`], "only the smoke runs again");
  assert.equal(smoke(w.run).state, R.FAILURE, "the other family's failure stays its own");
  const again = capacityWorld([first, attemptOf(DESKTOP_CHANGE, 2, { mac: [SMOKE], failed: ["repo-checks / checks"], from: first })]);
  await again.work();
  assert.deepEqual(again.posts, ["Hosted Mac retry exhausted for run 1 (desktop)"], "two smoke misses end its budget");
});

test("#2844 two families without a Mac keep separate budgets, and the smoke never gets a third attempt", { skip: !HAVE_YAML }, async () => {
  const at = { mode: "legacy" }, both = [SMOKE, DOCK];
  const one = attemptOf(LEGACY_MACS, 1, { ...at, mac: both });
  const start = capacityWorld([one]);
  await start.work();
  assert.deepEqual(start.posts, ["/actions/runs/1/rerun-failed-jobs"], "every failed job is a miss with budget left");
  const two = attemptOf(LEGACY_MACS, 2, { ...at, mac: both, from: one });
  const w = capacityWorld([one, two]);
  await w.work();
  assert.deepEqual(w.posts, ["Hosted Mac retry exhausted for run 1 (desktop)", `/actions/jobs/${w.id(DOCK)}/rerun`]);
  // The Dock job runs again alone. The smoke's record is copied, so its count stays at two and the Dock's own count goes on.
  const copy = (jobs, n) => jobs.map((job, i) => job.name === DOCK ? { ...job, id: n * 10000 + i, run_attempt: n, started_at: `2026-12-17T0${n}:00:00Z`, completed_at: `2026-12-17T0${n}:00:00Z` } : { ...job, id: n * 10000 + i, run_attempt: n });
  const three = copy(two, 3), later = capacityWorld([one, two, three]);
  await readHostedRetry(later.gh, later.run, T0, later.gh);
  assert.deepEqual(Object.fromEntries(Object.entries(later.run.hostedFamilies).map(([path, f]) => [familyOf(path), f.misses.map((m) => [m.count, m.limit])])),
    { desktop: [[2, 2]], "official-dock": [[3, 6]] });
});

test("#2844 a missing Mac in one family leaves every other family's verdict alone", { skip: !HAVE_YAML }, async () => {
  for (const conclusion of ["failure", "cancelled"]) {
    const jobs = attemptOf(LEGACY_MACS, 1, { mode: "legacy", mac: [DOCK] });
    const w = capacityWorld([jobs], { conclusion });
    await readHostedRetry(w.gh, w.run, T0, w.gh);
    const views = Q.queueFamilyRuns([w.run]).runs;
    assert.deepEqual(views.filter((r) => r.conclusion !== "success").map((r) => familyOf(r.path)), ["official-dock"], `run ${conclusion}`);
    const verdict = full(w.run, "legacy");
    assert.equal(verdict.state, R.PENDING, verdict.why);
    assert.match(verdict.why, /^waiting for a hosted Mac: official-dock$/);
  }
  // Without the annotation it is an ordinary cancellation, and a superseded run counts for no family.
  const jobs = attemptOf(LEGACY_MACS, 1, { mode: "legacy", mac: [DOCK] });
  const plain = capacityWorld([jobs], { conclusion: "cancelled" });
  await readHostedRetry({ ...plain.gh, get: async () => [] }, plain.run, T0, plain.gh);
  assert.ok(Q.queueFamilyRuns([plain.run]).runs.every((r) => r.conclusion === "cancelled"));
  assert.notEqual(full(plain.run, "legacy").state, R.SUCCESS);
});

test("#2844 while one family's job runs again, no other missing Mac fails the group", { skip: !HAVE_YAML }, async () => {
  const one = attemptOf(LEGACY_MACS, 1, { mode: "legacy", mac: [SMOKE, DOCK] });
  const rerun = one.map((job, i) => ({ ...job, id: 20000 + i, run_attempt: 2, ...(job.name === DOCK ? { status: "queued", conclusion: null, started_at: null, completed_at: null } : {}) }));
  const w = capacityWorld([one, rerun], { status: "in_progress", conclusion: null });
  await readHostedRetry(w.gh, w.run, T0, w.gh);
  const verdict = full(w.run, "legacy");
  assert.equal(verdict.state, R.PENDING, verdict.why);
});

test("#2844 the families of a shared run are the queue workflows", () => {
  assert.deepEqual([...Q.QUEUE_FAMILIES].sort(), [...FAMILIES].sort());
});

test("#2312 an earlier entry's visual evidence is found in its shared run, and never in an unproven or mixed one", { skip: !HAVE_YAML }, async () => {
  const workflow = ".github/workflows/u11-cockpit.yml";
  const read = (run, more = []) => Q.memberVisualRuns([run, ...more], { latest: [run, ...more], workflow, runJobs: async (r) => r.jobs });
  const cockpit = (runs) => runs.filter((r) => r.path === workflow);
  const run = groupRun(replay(PRODUCER));
  const [found, ...rest] = cockpit(await read(run));
  assert.equal(rest.length, 0);
  assert.equal(found.id, run.id);
  assert.equal(found.jobs.find((j) => j.name === "visual").conclusion, "success");
  const stale = { ...run, jobs: run.jobs.map((j) => j.name === Q.SHARED_SCOPE_JOB ? { ...j, steps: j.steps.slice(1) } : j) };
  assert.deepEqual(cockpit(await read(stale)), [], "no SHA record");
  const own = { ...run, id: 2, path: workflow, jobs: [] };
  assert.deepEqual(cockpit(await read(run, [own])), [], "both layouts on one commit");
  assert.equal(cockpit(await read({ ...run, status: "in_progress", conclusion: null }))[0].status, "in_progress", "unfinished is not missing");
  const old = { ...run, jobs: [{ name: "cli" }] };
  assert.deepEqual(await read(old, [own]), [old, own], "an older group is read as before");
  await assert.rejects(Q.memberVisualRuns([run], { latest: [run], workflow, runJobs: async () => { throw new Error("unreadable"); } }));
});

const later = "f".repeat(40);
const laterRun = (jobs) => groupRun(jobs.map((j) => ({ ...j, head_sha: later, run_id: 2 })), { id: 2, head_sha: later, head_branch: `gh-readonly-queue/main/pr-8-${QUEUE_BASE}` });
const coverApi = (run) => ({
  all: async (path) => path.includes("/workflows/ci.yml/runs") ? [run] : /\/workflows\/[\w-]+\.yml\/runs/.test(path) ? [] : /\/runs\/2\/jobs/.test(path) ? run.jobs : assert.fail(path),
  get: async () => ({ status: "ahead", ahead_by: 1, behind_by: 0 }),
});

test("#2312 the legacy waiters find a cover in a later shared run, with a proven scope only", { skip: !HAVE_YAML }, async () => {
  const sha = later;
  const stepsOf = (steps) => steps.map((s) => ({ ...s, name: s.name.replace(G, sha) }));
  const decisions = scopeOf(["desktop-run", "desktop-smoke_mac", "desktop-gui", "u14-macos-run"], { train: false });
  const jobs = replay(decisions, { mode: "legacy", stepsOf });
  // The outputs of the waiter and pool jobs are no part of the replay: set the legs that they start.
  const put = (name, over) => { const j = jobs.find((x) => x.name === name); if (j) Object.assign(j, over); else jobs.push({ ...jobs[0], id: 5000 + jobs.length, name, steps: [], ...over }); };
  put("u14-macos / mac-tail / defer", { steps: [{ name: R.MAC_RAN_STEP, conclusion: "success" }] });
  put("u14-macos / macos-skeleton", { conclusion: "success", labels: ["macos-latest"] });
  for (const name of ["gui-scope", "native (macos-latest) / native (macos-latest)", "native-headless (macos-latest) / native-headless (macos-latest)", "cockpit-spi-tests", "app-smoke"]) put(`desktop / ${name}`, { conclusion: "success", labels: ["macos-latest"] });
  const run = laterRun(jobs);
  const opts = { repo: REPO, sha: G, runId: 1, sinceMs: 0 };
  const macos = { ...opts, workflow: ".github/workflows/u14-macos.yml" };
  assert.equal((await Tail.findCover({ ...macos, gh: coverApi(run) })).run?.id, 2);
  assert.equal((await Gui.findCover({ ...opts, gh: coverApi(run) }))?.id, 2);
  // The same legs under a scope record for another commit cover nothing.
  const stale = { ...run, jobs: run.jobs.map((j) => j.name === Q.SHARED_SCOPE_JOB ? { ...j, steps: j.steps.map((s) => ({ ...s, name: s.name.replace(sha, G) })) } : j) };
  assert.equal((await Tail.findCover({ ...macos, gh: coverApi(stale) })).run, null);
  assert.equal(await Gui.findCover({ ...opts, gh: coverApi(stale) }), null);
  // A red leg covers nothing either.
  const red = { ...run, conclusion: "failure", jobs: run.jobs.map((j) => /macos-skeleton$/.test(j.name) ? { ...j, conclusion: "failure" } : j) };
  assert.equal((await Tail.findCover({ ...macos, gh: coverApi(red) })).run, null);
});

test("#2312 the nightly alert finds owner GUI deferrals on every page of a shared run", async () => {
  const pages = [Array.from({ length: 100 }, (_, i) => ({ name: `job ${i}` })), [{ name: "desktop / gui-owner-deferral", conclusion: "success" }]];
  const get = async (path) => ({ total_count: 101, jobs: pages[Number(/&page=(\d+)/.exec(path)[1]) - 1] });
  const run = { id: 5, event: "merge_group", created_at: "2026-12-22T00:00:00Z", head_branch: `gh-readonly-queue/main/pr-8-${QUEUE_BASE}`, head_sha: later };
  assert.deepEqual(await collectDeferrals({ runs: [run], jobsOf: (r) => allJobs(get, r.id) }), [{ pr: 8, sha: later, run: 5 }]);
});

// ---- #3034, preparation: checks.yml calls every workflow and its last job reads `needs` ----
// ci.yml as the switch leaves it: cli, codex, checks, their draft reuse, their macOS leg and their result. Everything a merge
// group shares moves to checks.yml. docs/one-checks-result.md lists this edit.
const switchedCi = (() => {
  const GROUP = "(github.event_name != 'merge_group' || needs.shared-queue-scope.outputs.ci-run == 'true')";
  const kept = ["queue-reuse", "cli", "codex", "checks", "mac-tail", "claude-code-macos", "result"];
  const text = wfText(CI).replaceAll(GROUP, "true").replace(/"shared-queue-scope": "[^"]*",\s*/, "").replaceAll("needs.shared-queue-scope.outputs.ci-run", "'true'");
  const doc = parseWorkflowYaml(text).doc;
  if (!doc) return null;
  doc.jobs = Object.fromEntries(kept.map((id) => [id, { ...doc.jobs[id], needs: [doc.jobs[id].needs ?? []].flat().filter((n) => n !== Q.SHARED_SCOPE_JOB) }]));
  return doc;
})();
const RESULT = "checks result", ONE = { top: CHECKS, docFor: (path) => (path === CI ? switchedCi : docOf(path)) };
const PULL = { ...ONE, event: "pull_request", pull: { number: 7, draft: false, head: { sha: "d".repeat(40), repo: { full_name: REPO } } } };
const verdictOf = (jobs, name = RESULT) => { const found = jobs.filter((j) => j.name === name); assert.equal(found.length, 1, name); return found[0].conclusion; };

test("#3034 checks.yml is not live, calls every queue workflow and judges exactly the jobs the merge gate requires", { skip: !HAVE_YAML }, () => {
  const doc = docOf(CHECKS), { jobs } = doc;
  assert.deepEqual(Object.keys(doc.on ?? doc.true), ["workflow_call"]);
  assert.ok(!readdirSync(join(root, ".github/workflows")).some((f) => wfText(`.github/workflows/${f}`).includes("uses: ./" + CHECKS)), "nothing calls it");
  const called = Object.keys(jobs).filter((id) => jobs[id].uses);
  assert.deepEqual([...called].sort(), R.QUEUE_WORKFLOWS.map(familyOf).sort());
  assert.deepEqual([...called].sort(), [...Object.keys(JOBS), ...MAC].sort());
  for (const id of called) { assert.equal(jobs[id].uses, `./.github/workflows/${id}.yml`); assert.equal(jobs[id].needs, "scope", id); }
  assert.deepEqual([...jobs.result.needs].sort(), ["scope", ...called].sort(), "no call is left out of the verdict");
  assert.match(jobs.result.if, /^\$\{\{ always\(\) && /);
  const at = jobs.result.steps.find((s) => s.uses).with;
  assert.equal(at.ref, "${{ github.event.repository.default_branch }}");
  assert.doesNotMatch(JSON.stringify(jobs.result), /token|gh api|curl/i, "it asks GitHub for nothing");
  // The gate's table without the scope jobs and without the native smoke, which desktop.yml does not report yet.
  const required = Q.TRAIN_REQUIRED.filter((e) => !["queue-scope", "queue-reuse", "native-smoke"].includes(e.key) && e.workflow !== CI)
    .map((e) => `${familyOf(e.workflow)} ${e.key} ${e.gate.out ?? "run"}`);
  assert.deepEqual(Object.entries(JOBS).flatMap(([name, list]) => Object.entries(list).map(([job, out]) => `${name} ${job} ${out}`)).sort(), required.sort());
  // Every job it judges is an output of the called workflow, and every decision it hands on is one of its scope job.
  for (const [name, list] of Object.entries(JOBS)) for (const job of Object.keys(list)) assert.ok((docOf(jobs[name].uses.slice(2)).on ?? docOf(jobs[name].uses.slice(2)).true).workflow_call.outputs[job], `${name} ${job}`);
  for (const m of wfText(CHECKS).matchAll(/needs\.scope\.outputs\.([\w-]+)/g)) assert.ok(Object.hasOwn(jobs.scope.outputs, m[1]), m[1]);
  // What ci.yml hands each family in a merge group today, unchanged.
  for (const id of called.filter((id) => id !== "ci")) assert.deepEqual(Object.keys(jobs[id].with).sort(), Object.keys(docOf(CI).jobs[id].with).sort(), id);
});

test("#3034 the one result is green when all ran as decided, on pull requests and in merge groups", { skip: !HAVE_YAML }, () => {
  for (const base of [ONE, PULL]) for (const scope of [UNRELATED, DESKTOP_CHANGE, PRODUCER]) {
    const jobs = replay(scope, base);
    assert.equal(verdictOf(jobs), "success");
    // Every family's own jobs ran under "<family> / <job>", and none of the thirteen names is reported at the top level.
    assert.equal(jobs.find((j) => j.name === "u14-harness / engine").conclusion, scope === PRODUCER ? "success" : "skipped");
    assert.ok(!jobs.some((j) => RESULTS.includes(j.name)));
    // No job runs twice.
    const ran = jobs.filter((j) => j.conclusion !== "skipped").map((j) => j.name);
    assert.equal(new Set(ran).size, ran.length);
  }
});

test("#3034 every judged job turns the one result red when it fails, is cancelled or is skipped", { skip: !HAVE_YAML }, () => {
  for (const base of [ONE, PULL]) {
    const ran = replay(PRODUCER, base).filter((j) => j.conclusion === "success" && j.name !== RESULT).map((j) => j.name);
    for (const name of ["scope", "ci / cli", "ci / codex", "ci / checks", "repo-checks / checks", "desktop / cockpit-pins", "u11-cockpit / visual", "u14-engine-drive / engine-drive (ubuntu-latest)"]) assert.ok(ran.includes(name), name);
    const optional = new Set(ran.filter((name) => /^(?:draft-proof|ci \/ draft-proof)$/.test(name)));
    for (const name of ran.filter((n) => !optional.has(n))) for (const conclusion of ["failure", "cancelled"])
      assert.equal(verdictOf(replay(PRODUCER, { ...base, results: { [name]: conclusion } })), "failure", `${name} ${conclusion}`);
  }
});

const good = (event = "merge_group") => ({ scope: { result: "success", outputs: { ...PRODUCER } },
  ...Object.fromEntries(Object.entries(JOBS).map(([name, list]) => [name, { result: "success", outputs: Object.fromEntries(Object.keys(list).map((job) => [job, "success"])) }])),
  ...Object.fromEntries(MAC.map((name) => [name, { result: event === "merge_group" ? "success" : "skipped", outputs: {} }])) });

test("#3034 job missing, cancelled, skipped, wrong scope: each blocks the one result", () => {
  const judge = (change, event = "merge_group") => { const needs = good(event); change(needs); return needsVerdict({ event, needs }); };
  const red = (change, text, event) => { const v = judge(change, event); assert.equal(v.ok, false, text); assert.ok(v.problems.some((p) => p.includes(text)), `${text}: ${v.problems}`); };
  for (const event of ["merge_group", "pull_request"]) assert.deepEqual(judge(() => {}, event).problems, [], event);
  for (const [name, list] of Object.entries(JOBS)) {
    red((n) => { delete n[name]; }, `${name}: missing`);
    for (const result of ["failure", "cancelled"]) red((n) => { n[name].result = result; }, `${name}: ${result}`);
    red((n) => { n[name].result = "skipped"; }, `${name}: skipped although it had to run`);
    for (const job of Object.keys(list)) {
      red((n) => { delete n[name].outputs[job]; }, `${name} / ${job}: expected but not needed`);
      red((n) => { n[name].outputs[job] = ""; }, `${name} / ${job}: expected but not needed`);
      // The called workflow itself reports success here: only the job's own result shows the skip.
      red((n) => { n[name].outputs[job] = "skipped"; }, `${name} / ${job}: skipped although it had to run`);
      red((n) => { n[name].outputs[job] = "cancelled"; }, `${name} / ${job}: cancelled`);
    }
    red((n) => { delete n.scope.outputs[`${name}-run`]; }, `${name}: scope decision unreadable`);
  }
  red((n) => { n.scope.outputs["u14-harness-run"] = "false"; }, "ran although the scope says skip");
  red((n) => { n.scope.outputs["ci-run"] = "false"; }, "ci: wrong scope");
  red((n) => { delete n.scope.outputs["u11-cockpit-visual"]; }, "u11-cockpit / visual: expectation unreadable");
  for (const result of ["failure", "cancelled", "skipped"]) red((n) => { n.scope.result = result; }, `scope: ${result}`);
  red((n) => { delete n.scope; }, "scope: missing");
  red((n) => { n.extra = { result: "success" }; }, "extra: called but not judged");
  red((n) => { n["u11-native"].result = "failure"; }, "u11-native: failure");
  red((n) => { n["u11-native"].result = "cancelled"; }, "u11-native: cancelled", "pull_request");
  assert.equal(needsVerdict({ event: "push", needs: good() }).ok, false);
  for (const needs of [null, undefined, [], "x"]) assert.equal(needsVerdict({ event: "merge_group", needs }).ok, false);
  // An unneeded family counts whether GitHub calls the empty call success or skipped.
  for (const result of ["success", "skipped"]) assert.equal(judge((n) => { n.scope.outputs["u14-harness-run"] = "false"; n["u14-harness"] = { result, outputs: { engine: "skipped" } }; }).ok, true, result);
});

test("#3034 a draft reports under another name, so it never fills the required one", { skip: !HAVE_YAML }, () => {
  const jobs = replay(UNRELATED, { ...PULL, pull: { ...PULL.pull, draft: true } });
  assert.equal(verdictOf(jobs, `${RESULT} (draft)`), "success");
  assert.ok(!jobs.some((j) => j.name === RESULT));
  assert.equal(jobs.filter((j) => /^desktop \//.test(j.name) && j.conclusion !== "skipped").length, 0);
});

test("#3034 a pull request is scoped as each family scopes it, on the exact merge commit only", (t) => {
  const s = scratch(t);
  const families = Object.keys(JOBS).filter((name) => !["ci", "repo-checks"].includes(name));
  const bodyOf = (name) => {
    const text = wfText(`.github/workflows/${name}.yml`), lines = text.slice(text.indexOf("\n  queue-scope:\n")).split("\n      - id: scope\n")[1].split("\n"), body = [];
    for (const line of lines.slice(lines.findIndex((l) => /^ {8}run: \|$/.test(l)) + 1)) { if (line.trim() && !line.startsWith("          ")) break; body.push(line.slice(10)); }
    return { body: body.join("\n"), env: Object.fromEntries(["QUEUE_PATHS", "VISUAL_PATHS", "MAC_PATHS"].map((key) => [key, new RegExp(`^ +${key}: (.+)$`, "m").exec(text)?.[1] ?? ""])) };
  };
  const steps = families.map((name) => [name, bodyOf(name)]);
  let last;
  for (const files of [["docs/a.txt"], ["scripts/merge-gates/rules.mjs"], ["desktop/native/a.swift", "docs/ü.txt"], ["desktop/native/README.md"], ["cli/internal/quota/x.go"], ["desktop/cockpit/x.ts"], ["clients/swift/ModelPlanWire/x.swift"]]) {
    s.git("checkout", "-qB", "topic", s.main);
    const head = s.commit(...files);
    s.git("checkout", "-qB", "merge", s.main);
    s.git("merge", "-q", "--no-ff", "-m", "merge", head);
    last = { EVENT: "pull_request", PR_HEAD: head, DRAFT: "false", GROUP_SHA: "", BASE: "" };
    const r = s.run(last);
    assert.equal(r.status, 0, r.log);
    for (const [name, { body, env }] of steps) {
      const out = join(s.repo, ".git", "family");
      writeFileSync(out, "");
      const own = spawnSync("bash", ["-e", "-c", body], { cwd: s.repo, encoding: "utf8", env: { ...process.env, ...env, BASE: "HEAD^1", EVENT: "pull_request", GITHUB_WORKSPACE: root, GITHUB_OUTPUT: out, RUNNER_TEMP: join(s.repo, ".git"), QUEUE_MAC_MODE: "train" } });
      assert.equal(own.status, 0, `${name}: ${own.stderr}`);
      const said = Object.fromEntries(readFileSync(out, "utf8").trim().split("\n").map((line) => line.split("=")));
      for (const key of ["run", ...(name === "u11-cockpit" ? ["visual"] : [])]) assert.equal(r.outputs[`${name}-${key}`], said[key], `${files[0]}: ${name}.${key}`);
    }
    const draft = s.run({ ...last, DRAFT: "true" }).outputs;
    assert.deepEqual(Object.keys(draft).filter((key) => draft[key] === "true").sort(), ["ci-run", "repo-checks-run"]);
  }
  for (const [label, over] of [["stale head", { PR_HEAD: s.main }], ["another commit in the run", { GITHUB_SHA: s.main }], ["no draft state", { DRAFT: "" }], ["unreadable head", { PR_HEAD: "x" }]]) {
    const r = s.run({ ...last, ...over });
    assert.notEqual(r.status, 0, label);
    assert.equal(r.text, "", label);
  }
  s.git("checkout", "-q", "topic");
  assert.notEqual(s.run(last).status, 0, "the head itself instead of its merge");
});
