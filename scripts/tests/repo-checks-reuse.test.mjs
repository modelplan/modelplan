// SPDX-License-Identifier: MIT
// #2740: repo-checks runs its expensive steps once per head and base. These tests run the shipped inline steps against a
// scratch merge commit and a local API, and read the step conditions of the shipped workflow.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { finalVerdict } from "../ci-ok/final.mjs";
import { requiredNotGreen } from "../auto-merge/decide.mjs";
import { SUCCESS, ciState, prRunScope } from "../merge-gates/rules.mjs";

const PATH = ".github/workflows/repo-checks.yml", REPO = "modelplan/modelplan";
const PROOF = "Look for finished full checks of this head and base", REUSED = "Full checks reused";
const METADATA = "Read the current PR metadata";
const text = readFileSync(new URL(`../../${PATH}`, import.meta.url), "utf8");
// The steps of the checks job in order; no YAML parser, so the file runs everywhere.
const checksJob = text.slice(text.indexOf("\n  checks:\n"), text.indexOf("\n  mac-tail:\n"));
const steps = checksJob.split(/^ {6}- /m).slice(1).map((block) => {
  const field = (key) => new RegExp(`^(?: {8})?${key}: (.*)$`, "m").exec(block)?.[1];
  const lines = /^ {8}run: \|\n((?: {10}.*\n|\n)+)/m.exec(block)?.[1];
  return { name: (field("name") ?? field("uses"))?.replace(/^"(.*)"$/, "$1"), if: field("if") ?? "", id: field("id"),
    run: lines ? lines.replace(/^ {10}/gm, "") : field("run") ?? "" };
});
const at = (name) => steps.findIndex((s) => s.name === name);
const step = (name) => steps[at(name)] ?? assert.fail(`repo-checks.yml has no step "${name}"`);
const markerStep = () => steps.find((s) => s.name.startsWith("Full checks finished:")) ?? assert.fail("no completion marker");
const markerFor = (number, head, base) => markerStep().name.replace("${{ github.event.pull_request.number }}", number)
  .replace("${{ github.event.pull_request.head.sha }}", head).replace("${{ steps.proof.outputs.base }}", base);

// A pull_request checkout: a merge commit whose parents are the base and the head.
function fixture(t, { pinned = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "repo-checks-reuse-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: dir, encoding: "utf8", stdio: "pipe" }).trim();
  git("init", "-q", "-b", "main");
  if (pinned) {
    const minimum = join(dir, "desktop/native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/EngineRowsEntry.swift");
    mkdirSync(dirname(minimum), { recursive: true });
    writeFileSync(minimum, 'let minimumAppServerVersion = "1.0.0"');
    writeFileSync(join(dir, "desktop/native/consent-cli-pin.json"), '{"version":"1.0.0"}');
    mkdirSync(join(dir, "cli"));
    writeFileSync(join(dir, "cli/main.go"), "package main");
    git("add", ".");
  }
  git("commit", "-q", "--allow-empty", "-m", "base");
  const base = git("rev-parse", "HEAD");
  git("checkout", "-q", "-b", "pr");
  if (pinned) {
    git("tag", "v1.0.0", base);
    writeFileSync(join(dir, "cli/main.go"), "package main\nfunc main() {}");
    git("add", "cli/main.go");
  }
  git("commit", "-q", "--allow-empty", "-m", "head");
  const head = git("rev-parse", "HEAD");
  git("checkout", "-q", "main");
  git("merge", "-q", "--no-ff", "--no-edit", "pr");
  const pr = (over = {}) => ({ number: 7, title: "t", body: "b", labels: [], head: { sha: head, ref: "pr" }, base: { sha: base, ref: "main" }, ...over });
  // Main moves on and GitHub merges the same head into it: the new first parent.
  const advance = () => {
    git("checkout", "-q", "--detach", "HEAD^1");
    git("commit", "-q", "--allow-empty", "-m", "main moved");
    const moved = git("rev-parse", "HEAD");
    git("merge", "-q", "--no-ff", "--no-edit", "pr");
    return moved;
  };
  return { dir, git, base, head, pr, advance };
}

// Runs one shipped step. `routes` maps an API path to its answer; an unlisted path is a 404.
async function runStep(f, name, { event = { action: "labeled", pull_request: f.pr() }, routes = {}, env = {} } = {}) {
  const requests = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    const route = url.pathname.replace(`/repos/${REPO}`, "");
    requests.push(route + url.search);
    const answer = routes[route];
    res.writeHead(req.method === "GET" && answer ? 200 : 404, { "content-type": "application/json" });
    res.end(typeof answer === "string" ? answer : JSON.stringify(answer ?? {}));
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const output = join(f.dir, "output"), eventPath = join(f.dir, "event.json");
  writeFileSync(output, "");
  writeFileSync(eventPath, JSON.stringify(event));
  try {
    const child = spawn("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", step(name).run], { cwd: f.dir, env: {
      PATH: process.env.PATH, HOME: f.dir, RUNNER_TEMP: f.dir, GITHUB_OUTPUT: output, GITHUB_EVENT_PATH: eventPath, GITHUB_REPOSITORY: REPO,
      GITHUB_TOKEN: "t", GITHUB_RUN_ID: "100", GITHUB_RUN_ATTEMPT: "1", GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`, ...env } });
    let log = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (d) => { log += d; });
    const status = await new Promise((done) => child.on("close", done));
    return { status, log, requests, outputs: Object.fromEntries(readFileSync(output, "utf8").trim().split("\n").filter(Boolean).map((l) => l.split("="))) };
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

const LIST = "/actions/workflows/repo-checks.yml/runs";
const START = Date.parse("2026-12-22T22:00:00Z");
// Run records as the API answers them. A higher id started later unless `minute` says otherwise.
function history(f, entries) {
  const routes = {};
  const runs = [{ id: 100, status: "in_progress", conclusion: null }, ...entries].map(({ minute, steps: names, job, jobs, ...over }) => {
    const run = { workflow_id: 5, path: PATH, event: "pull_request", head_sha: f.head, run_attempt: 1, status: "completed", conclusion: "success",
      repository: { full_name: REPO }, head_repository: { full_name: REPO }, pull_requests: [{ number: 7 }],
      run_started_at: new Date(START + (minute ?? over.id) * 60_000).toISOString(), ...over };
    const list = jobs ?? [{ name: "checks", status: "completed", conclusion: "success", run_attempt: run.run_attempt, head_sha: f.head,
      steps: (names ?? [markerFor(7, f.head, f.base)]).map((n) => ({ name: n, status: "completed", conclusion: "success" })), ...job }, { name: "repo-checks result", conclusion: "success" }];
    routes[`/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs`] = { total_count: list.length, jobs: list };
    return run;
  });
  routes[LIST] = { total_count: runs.length, workflow_runs: runs };
  return routes;
}
const judge = async (f, entries, over = {}) => {
  const { edit, ...options } = over;
  const routes = history(f, entries);
  edit?.(routes);
  const result = await runStep(f, PROOF, { routes, ...options });
  assert.equal(result.status, 0, result.log);
  return result;
};
const full = (result, why) => assert.equal(result.outputs.reuse, "false", `${why}: ${result.log}`);

test("#2740: a finished full run of the same PR, head and base is reused, also through reused runs", async (t) => {
  const f = fixture(t);
  const direct = await judge(f, [{ id: 10 }]);
  assert.deepEqual(direct.outputs, { exact: "true", base: f.base, reuse: "true" }, direct.log);
  assert.ok(direct.requests[0].includes(`head_sha=${f.head}`) && direct.requests[0].includes("event=pull_request"));
  // Five label and body events: reused runs are passed over, whatever their own metadata checks said.
  const burst = [11, 12, 13, 14].map((id) => ({ id, steps: [REUSED], conclusion: id === 13 ? "failure" : "success" }));
  assert.equal((await judge(f, [{ id: 10 }, ...burst, { id: 101, status: "pending", conclusion: null }])).outputs.reuse, "true");
});

test("#2740: evidence of another base, head, PR, repository, event or workflow never counts", async (t) => {
  const f = fixture(t);
  const other = "a".repeat(40);
  for (const [why, entry] of [
    ["changed base", { steps: [markerFor(7, f.head, other)] }],
    ["changed head in the marker", { steps: [markerFor(7, other, f.base)] }],
    ["changed head", { head_sha: other }],
    ["head of the job", { job: { head_sha: other } }],
    ["another PR in the marker", { steps: [markerFor(8, f.head, f.base)] }],
    ["another PR", { pull_requests: [{ number: 8 }] }],
    ["no PR", { pull_requests: [] }],
    ["another repository", { repository: { full_name: "x/y" } }],
    ["a fork's head", { head_repository: { full_name: "x/y" } }],
    ["no head repository", { head_repository: null }],
    ["another event", { event: "merge_group" }],
    ["another workflow", { workflow_id: 6 }],
    ["another path", { path: ".github/workflows/ci.yml" }],
  ]) full(await judge(f, [{ id: 10, ...entry }]), why);
});

test("#2740: missing, failed, cancelled or incomplete evidence runs the full checks", async (t) => {
  const f = fixture(t);
  const marker = markerFor(7, f.head, f.base);
  const marked = (conclusion) => ({ name: marker, status: "completed", conclusion });
  const good = { name: "checks", conclusion: "success", run_attempt: 1, head_sha: f.head, steps: [marked("success")] };
  for (const [why, entries] of [
    ["no earlier run", []],
    ["missing marker", [{ id: 10, steps: ["source-policy: reader tests"] }]],
    ["reused-only success", [{ id: 10, steps: [REUSED] }, { id: 11, steps: [REUSED] }]],
    ["marker skipped", [{ id: 10, job: { steps: [marked("skipped")] } }]],
    ["marker twice", [{ id: 10, steps: [marker, marker] }]],
    ["failed run", [{ id: 10, conclusion: "failure" }]],
    ["cancelled run", [{ id: 10, conclusion: "cancelled" }]],
    ["failed job", [{ id: 10, job: { conclusion: "failure" } }]],
    ["no checks job", [{ id: 10, jobs: [] }]],
    ["two checks jobs", [{ id: 10, jobs: [good, good] }]],
    ["steps not returned", [{ id: 10, job: { steps: undefined } }]],
    ["concurrent first events", [{ id: 99, status: "in_progress", conclusion: null }, { id: 101, status: "queued", conclusion: null }]],
  ]) full(await judge(f, entries), why);
});

test("#2740: a failed rerun or newer full failure withdraws the older success", async (t) => {
  const f = fixture(t);
  const failed = { conclusion: "failure", steps: [], job: { conclusion: "failure" } };
  full(await judge(f, [{ id: 10, run_attempt: 2, ...failed, minute: 40 }]), "failed rerun of the only proof");
  full(await judge(f, [{ id: 11 }, { id: 10, run_attempt: 2, ...failed, minute: 40 }]), "failed rerun of an older run");
  full(await judge(f, [{ id: 10 }, { id: 11, ...failed }]), "newer full failure");
  full(await judge(f, [{ id: 10 }, { id: 11, ...failed }, { id: 12, steps: [REUSED] }]), "a reused run does not hide the failure");
  assert.equal((await judge(f, [{ id: 10, ...failed }, { id: 11 }])).outputs.reuse, "true", "an older failure was followed by a full success");
  // The jobs of the latest attempt decide, not those of an earlier one.
  full(await judge(f, [{ id: 10, run_attempt: 2, job: { run_attempt: 1 } }]), "jobs of an earlier attempt");
});

test("#2740: an unavailable, partial or malformed API answer runs the full checks", async (t) => {
  const f = fixture(t);
  const jobs = "/actions/runs/10/attempts/1/jobs";
  for (const [why, edit] of [
    ["no run list", (r) => { delete r[LIST]; }],
    ["run list not JSON", (r) => { r[LIST] = "<html>"; }],
    ["empty answer", (r) => { r[LIST] = {}; }],
    ["more runs than the page", (r) => { r[LIST].total_count = 101; }],
    ["this run is not listed", (r) => { r[LIST].workflow_runs.shift(); r[LIST].total_count -= 1; }],
    ["no start time", (r) => { delete r[LIST].workflow_runs[1].run_started_at; }],
    ["no job list", (r) => { delete r[jobs]; }],
    ["more jobs than the page", (r) => { r[jobs].total_count = 101; }],
  ]) full(await judge(f, [{ id: 10 }], { edit }), why);
  full(await judge(f, [{ id: 10 }], { env: { GITHUB_API_URL: "http://127.0.0.1:1" } }), "API unreachable");
  // A long history is not walked without end.
  full(await judge(f, [{ id: 10 }, ...Array.from({ length: 30 }, (_, i) => ({ id: 20 + i, steps: [REUSED] }))]), "too many reused runs");
});

test("#2740: a manual rerun stays full, and a checkout of other parents neither reuses nor proves", async (t) => {
  const f = fixture(t);
  const rerun = await judge(f, [{ id: 10 }], { env: { GITHUB_RUN_ATTEMPT: "2" } });
  assert.deepEqual(rerun.outputs, { exact: "true", base: f.base, reuse: "false" });
  assert.deepEqual(rerun.requests, []);
  const other = "b".repeat(40);
  const wrongHead = await judge(f, [{ id: 10 }], { event: { pull_request: f.pr({ head: { sha: other, ref: "pr" } }) } });
  assert.deepEqual(wrongHead.outputs, { exact: "false", base: "", reuse: "false" });
  f.git("checkout", "-q", "pr");
  assert.deepEqual((await judge(f, [{ id: 10 }])).outputs, { exact: "false", base: "", reuse: "false" }, "not a merge commit");
});

test("#2740: main advances during a full run: the run passes and proves the tested base only", async (t) => {
  const f = fixture(t);
  const tested = f.base, moved = "d".repeat(40); // the new main commit is not in this checkout
  const live = f.pr({ base: { sha: moved, ref: "main" }, labels: [{ name: "x" }] });
  const metadata = await runStep(f, METADATA, { routes: { "/pulls/7": live } });
  assert.equal(metadata.status, 0, metadata.log);
  // The candidate checker compares against the event's base commit, which this checkout has.
  assert.deepEqual(JSON.parse(readFileSync(join(f.dir, "pr-event.json"), "utf8")).pull_request, { ...live, base: f.pr().base });
  const proof = [{ id: 10, steps: [markerFor(7, f.head, tested)] }];
  // The event's own base value may lag behind or run ahead; the checked-out merge decides.
  for (const pull_request of [f.pr(), live]) {
    assert.deepEqual((await judge(f, proof, { event: { pull_request } })).outputs, { exact: "true", base: tested, reuse: "true" });
  }
  const next = f.advance();
  for (const pull_request of [f.pr(), f.pr({ base: { sha: next, ref: "main" } })]) {
    assert.deepEqual((await judge(f, proof, { event: { pull_request } })).outputs, { exact: "true", base: next, reuse: "false" });
  }
});

test("#3368: a new commit waits for no older one, and the proof and the notices-macos skip stay with their own head", async (t) => {
  const expression = /^  group: repo-checks-\$\{\{ (.*) \}\}$/m.exec(text)[1];
  const format = (pattern, ...values) => pattern.replace(/\{(\d)\}/g, (_, i) => values[i]);
  const group = (event, run_id) => String(new Function("github", "format", `return ${expression}`)({ event: { pull_request: {}, ...event }, run_id }, format));
  const f = fixture(t);
  const scopeOf = async () => (await runStep(f, "Scope (which inputs changed)", { env: { GITHUB_EVENT_NAME: "pull_request" } })).outputs["notices-mac"];
  // Two heads of PR 7: only the older one changes a Swift manifest.
  f.git("checkout", "-q", "pr");
  writeFileSync(join(f.dir, "Package.swift"), "");
  f.git("add", "Package.swift");
  f.git("commit", "-q", "-m", "manifest");
  const older = { ...f, head: f.git("rev-parse", "HEAD") };
  f.git("rm", "-q", "Package.swift");
  f.git("commit", "-q", "-m", "manifest removed");
  const newer = { ...f, head: f.git("rev-parse", "HEAD") };
  const event = (h) => ({ pull_request: f.pr({ head: { sha: h.head, ref: "pr" } }) });
  const checkout = (h) => { f.git("checkout", "-q", "--detach", f.base); f.git("merge", "-q", "--no-ff", "--no-edit", h.head); };

  assert.notEqual(group(event(older), 1), group(event(newer), 2), "another head has another group");
  assert.equal(group(event(newer), 1), group(event(newer), 2), "the events of one head queue, so a later one finds the proof");
  assert.notEqual(group(event(newer), 1), group({ pull_request: { ...event(newer).pull_request, number: 8 } }, 1), "another pull request at the same head");
  assert.notEqual(group({}, 1), group({}, 2), "every other event has a group of its own");

  // Both runs end in any order; each head finds only its own.
  const runOf = (h, id) => ({ id, head_sha: h.head, steps: [markerFor(7, h.head, f.base)], job: { head_sha: h.head } });
  for (const [mine, other] of [[older, newer], [newer, older]]) {
    checkout(mine);
    const ask = async (entries) => (await judge(mine, entries, { event: event(mine) })).outputs;
    assert.deepEqual(await ask([runOf(other, 10)]), { exact: "true", base: f.base, reuse: "false" }, "the other head proves nothing");
    assert.equal((await ask([runOf(mine, 10), runOf(other, 11)])).reuse, "true");
    assert.equal((await ask([runOf(mine, 10), { ...runOf(other, 11), conclusion: "failure" }])).reuse, "true", "nor does it disprove anything");
    assert.equal(await scopeOf(), String(mine === older), "the notices scope is the run's own");
  }
  // The skip is decided from the run's own event and its own checks job.
  const notices = text.slice(text.indexOf("\n  notices-macos:\n"), text.indexOf("\n  # Native required check."));
  assert.match(notices, /^    needs: \[checks, mac-tail\]$/m);
  assert.match(notices, /^    if: .*needs\.checks\.outputs\.notices-mac == 'true'\) && github\.event_name != 'pull_request' && /m);
  // The gate reads that skip from the runs of the head it judges: the older head's green does not stand in for the newer one.
  const record = (h, id) => ({ id, workflow_id: 5, path: PATH, name: "repo checks", event: "pull_request", status: "completed", conclusion: "success", run_attempt: 1,
    head_sha: h.head, head_branch: "pr", head_repository: { full_name: REPO }, pull_requests: [{ number: 7 }] });
  const scope = prRunScope({ number: 7, head: { sha: newer.head, ref: "pr", repo: { full_name: REPO } }, base: { ref: "main", repo: { full_name: REPO } } });
  assert.notEqual(ciState([record(older, 1)], [], { required: [PATH], scope }).state, SUCCESS);
  assert.equal(ciState([record(older, 1), record(newer, 2)], [], { required: [PATH], scope }).state, SUCCESS);
});

const GUARD = "steps.proof.outputs.reuse != 'true'";
// #3368: a step a product change leaves out, and the one that then runs instead.
const [LEFT_OUT, INSTEAD] = ["!=", "=="].map((is) => `\${{ !cancelled() && ${GUARD} && steps.scope.outputs.process-tests ${is} 'false' }}`);
const CURRENT = "steps.metadata.outputs.current == 'true'";
const CURRENT_OR_GROUP = "${{ !cancelled() && (steps.metadata.outputs.current == 'true' || github.event_name == 'merge_group') }}";
const EVERY_EVENT = "${{ !cancelled() && github.event_name == 'pull_request' }}";
test("#2740: only the expensive steps carry the guard; everything else runs on every PR event", () => {
  assert.ok(steps.every(s => !s.name.includes("missing design IDs") && !s.run.includes("unlisted staging")));
  const unguarded = steps.filter((s) => !s.if.includes(GUARD)).map((s) => [s.name, s.if]);
  assert.deepEqual(unguarded, [
    ["actions/checkout@v4", ""],
    [PROOF, "${{ github.event_name == 'pull_request' }}"],
    [REUSED, "${{ steps.proof.outputs.reuse == 'true' }}"],
    ["Scope (which inputs changed)", ""],
    ["actions/setup-node@v4", ""],
    ["Verify PR stack and undeclared dependencies", EVERY_EVENT],
    ["actions/setup-python@v5", ""],
    // #3052: an issue can change while the head does not.
    ["approved target, and the issue a pull request belongs to (#3052)", "${{ !cancelled() && (github.event_name == 'pull_request' || github.event_name == 'merge_group') }}"],
    ["CLI candidate pin: check out the PR head", EVERY_EVENT],
    [METADATA, EVERY_EVENT],
    ["CLI candidate pin: compare candidate or changed native pin to its release tag", "${{ !cancelled() && steps.metadata.outputs.current == 'true' }}"],
    // #3314: judges the current body, and the merge group.
    ["source-policy: Swift-chosen texts do not grow (#3314)", CURRENT_OR_GROUP],
    // #3094: judges the current body, and the merge group.
    ["repair marks: none names this pull request (#3094)", CURRENT_OR_GROUP],
  ]);
  // The guard is only ever false when a pull_request step said so: every other event has no proof output and runs in full.
  const notices = "steps.scope.outputs.notices == 'true'", pr = "github.event_name == 'pull_request'";
  const allowed = [GUARD, `!cancelled() && ${GUARD}`, `!cancelled() && ${notices} && ${GUARD}`, `!cancelled() && ${pr} && ${GUARD}`].map((c) => `\${{ ${c} }}`);
  allowed.push(LEFT_OUT, INSTEAD);
  const guarded = steps.filter((s) => s.if.includes(GUARD) && s !== markerStep());
  for (const s of guarded) assert.ok(allowed.includes(s.if), `${s.name}: ${s.if}`);
  assert.ok(guarded.length > 40);
  assert.deepEqual(guarded.filter((s) => s.if.includes(notices)).map((s) => s.name.split(":")[0]), ["third-party notices", "third-party notices"]);
  assert.equal(step(PROOF).id, "proof");
  assert.equal(steps.filter((s) => s.id === "proof").length, 1);
});

test("#3368: only a pull request whose change was read and names no process file leaves the process tests out", async (t) => {
  const SCOPE = "Scope (which inputs changed)";
  // The merge commit of a change to `paths`; a pair moves a file.
  const change = (...paths) => {
    const f = fixture(t);
    const put = (path) => { mkdirSync(dirname(join(f.dir, path)), { recursive: true }); writeFileSync(join(f.dir, path), "x\n".repeat(40)); };
    f.git("checkout", "-q", "--detach", f.base);
    for (const [from] of paths.filter(Array.isArray)) put(from);
    f.git("add", "-A");
    f.git("commit", "-q", "--allow-empty", "-m", "files");
    const base = f.git("rev-parse", "HEAD");
    for (const path of paths) {
      if (Array.isArray(path)) { mkdirSync(dirname(join(f.dir, path[1])), { recursive: true }); f.git("mv", ...path); } else put(path);
    }
    f.git("add", "-A");
    f.git("commit", "-q", "--allow-empty", "-m", "change");
    const head = f.git("rev-parse", "HEAD");
    f.git("checkout", "-q", "--detach", base);
    f.git("merge", "-q", "--no-ff", "--no-edit", head);
    return f;
  };
  const answer = async (f, env = {}) => {
    const result = await runStep(f, SCOPE, { env: { GITHUB_EVENT_NAME: "pull_request", ...env } });
    assert.equal(result.status, 0, result.log);
    return result.outputs["process-tests"];
  };
  const app = change("desktop/a.swift", "cli/main.go", "desktop/scripts/x.mjs", "scripts-old/x.mjs", "desktop/native/tools/other/x.py", "docs/a.md");
  assert.equal(await answer(app), "false");
  for (const path of ["scripts/x.mjs", "scripts/tests/fixtures/a.json", ".github/workflows/ci.yml", ".github/\u00fc.yml", "desktop/native/tools/ci/new.pl", "desktop/native/verification/a/b.tsv",
    ["scripts/moved.mjs", "desktop/moved.mjs"]]) assert.equal(await answer(change("desktop/a.swift", path)), "true", String(path));
  assert.equal(await answer(change()), "true", "a change that names no file");
  // The same product change with a tool that fails: no clean answer, so everything runs.
  const bin = mkdtempSync(join(tmpdir(), "repo-checks-bin-"));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  for (const [tool, body] of [["git", "echo desktop/a.swift; exit 128"], ["git", "exit 0"], ["grep", "exit 2"]]) {
    writeFileSync(join(bin, tool), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
    assert.equal(await answer(app, { PATH: `${bin}:${process.env.PATH}` }), "true", `${tool}: ${body}`);
    rmSync(join(bin, tool));
  }
  // A called workflow sees the event of its caller: the train's push, dispatch or schedule. No answer runs every step.
  for (const event of ["merge_group", "push", "workflow_dispatch", "schedule"]) assert.equal(await answer(app, { GITHUB_EVENT_NAME: event }), undefined, event);
});

test("#3368: only self-tests are left out, and the tests in them that read product files run instead", () => {
  const files = (s) => s.run.match(/scripts\/tests\/[\w.-]+\.test\.mjs/g) ?? [];
  const out = steps.filter((s) => s.if === LEFT_OUT), instead = steps.filter((s) => s.if === INSTEAD);
  assert.ok(out.length > 15);
  for (const s of out) assert.match(s.run, /^node --test(?: scripts\/tests\/[\w.-]+\.test\.mjs)+$/, s.name);
  assert.equal(instead.length, 1);
  assert.match(instead[0].run, /^"node --test --test-name-pattern='\^reads product files: '(?: scripts\/tests\/[\w.-]+\.test\.mjs)+"$/);
  const source = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
  const marked = out.flatMap(files).filter((path) => /^product\.test\(/m.test(source(path)));
  assert.deepEqual(files(instead[0]).sort(), marked.sort());
  assert.ok(marked.length > 0);
  for (const path of marked) assert.ok(source(path).includes("const product = { test: (title, ...rest) => test(`reads product files: ${title}`, ...rest) };"), path);
});

test("#2740: the marker follows all expensive work, names PR, head and base, and needs a full success", () => {
  const marker = markerStep(), index = steps.indexOf(marker);
  assert.equal(marker.if, `\${{ success() && ${CURRENT} && steps.proof.outputs.exact == 'true' && ${GUARD} }}`);
  for (const ref of ["github.event.pull_request.number", "github.event.pull_request.head.sha", "steps.proof.outputs.base"]) assert.ok(marker.name.includes(`\${{ ${ref} }}`), ref);
  assert.equal(steps.findLastIndex((s) => s.if.includes(GUARD)), index);
  assert.equal(at(PROOF), 1, "the evidence is read before repository code runs");
  assert.ok(at("CLI candidate pin: check out the PR head") < at("CLI candidate pin: test the candidate gate"));
  assert.ok(at(METADATA) + 1 === index && index + 1 === at("CLI candidate pin: compare candidate or changed native pin to its release tag"));
});

test("#3477: an overtaken run succeeds without a refreshed event, proof or downstream checks", async (t) => {
  const f = fixture(t);
  const newer = f.pr({ head: { sha: "c".repeat(40), ref: "pr" } });
  const result = await runStep(f, METADATA, { routes: { "/pulls/7": newer } });
  assert.equal(result.status, 0, result.log);
  assert.deepEqual(result.outputs, { overtaken: "true" });
  assert.equal(existsSync(join(f.dir, "pr-event.json")), false);
  assert.equal(step(METADATA).id, "metadata");
  for (const next of steps.slice(at(METADATA) + 1)) {
    const expression = next.if.slice(3, -2);
    const enabled = new Function("steps", "github", "success", "cancelled", "return " + expression);
    const outputs = { metadata: { outputs: result.outputs }, proof: { outputs: { exact: "true", reuse: "false" } } };
    assert.equal(enabled(outputs, { event_name: "pull_request" }, () => true, () => false), false, next.name);
  }
  full(await judge(f, [{ id: 10, steps: [METADATA] }]), "an overtaken run has no proof even if the old head returns");
});

test("#3477: a superseded rerun on a shared head cannot clear another PR's failed candidate check", async (t) => {
  const f = fixture(t);
  const old = f.pr({ number: 8 });
  const newer = { ...old, head: { ...old.head, sha: "c".repeat(40) } };
  const stale = await runStep(f, METADATA, { event: { pull_request: old }, routes: { "/pulls/8": newer } });
  assert.equal(stale.status, 0, stale.log);
  assert.match(checksJob, /^      current: \$\{\{ steps\.metadata\.outputs\.current \}\}$/m);
  assert.match(checksJob, /^      overtaken: \$\{\{ steps\.metadata\.outputs\.overtaken \}\}$/m);

  const expression = /^  result:\n    name: \$\{\{ (.*) \}\}/m.exec(text)[1];
  const resultName = new Function("github", "needs", "return " + expression);
  const expect = /EXPECT: >-\n +([^\n]+)/.exec(text.slice(text.indexOf("\n  result:\n")))[1];
  const report = (startedAt, result, outputs) => {
    const github = { event_name: "pull_request" };
    const needs = { checks: { result, outputs } };
    const expected = JSON.parse(expect.replace(/\$\{\{(.*?)\}\}/g, (_, expr) =>
      new Function("github", "needs", "return " + expr)(github, needs)));
    return {
      __typename: "CheckRun", status: "COMPLETED", startedAt,
      conclusion: finalVerdict(needs, expected).ok ? "SUCCESS" : "FAILURE",
      name: resultName(github, needs),
    };
  };
  const required = ["repo-checks result"];
  const failed = report("2026-12-26T10:00:00Z", "failure", {});
  const rerun = report("2026-12-26T11:00:00Z", "success", stale.outputs);
  assert.equal(requiredNotGreen([failed, rerun], required), "repo-checks result is failure");
  // Actions can suppress a masked job output even though the metadata step succeeded.
  for (const outputs of [{}, { current: "", overtaken: "" }]) {
    const masked = report("2026-12-26T11:30:00Z", "success", outputs);
    assert.equal(masked.name, required[0]);
    assert.equal(requiredNotGreen([failed, masked], required), "repo-checks result is failure");
    assert.equal(masked.conclusion, "FAILURE");
  }
  const passed = report("2026-12-26T12:00:00Z", "success", { current: "true" });
  assert.equal(requiredNotGreen([failed, rerun, passed], required), null);
  assert.equal(rerun.name, "repo-checks result (non-admission)");
  assert.equal(report("2026-12-26T13:00:00Z", "failure", stale.outputs).name, required[0]);
});

test("#3477: missing labels fail the read before proof for a candidate with an unpinned CLI change", async (t) => {
  const f = fixture(t, { pinned: true });
  const candidate = f.pr({ labels: [{ name: "release-candidate" }] });
  const event = { pull_request: candidate };
  const read = current => runStep(f, METADATA, { event, routes: { "/pulls/7": current } });
  const merge = f.git("rev-parse", "HEAD");
  f.git("checkout", "-q", "--detach", f.head);
  const complete = await read(candidate);
  assert.equal(complete.status, 0, complete.log);
  const checker = new URL("../../desktop/native/tools/distribution/check_cli_pin_consistency.py", import.meta.url).pathname;
  const refreshed = join(f.dir, "pr-event.json");
  assert.throws(() => execFileSync("python3", [checker, "--repo", f.dir, "--merge", merge, "--event", refreshed], { stdio: "pipe" }),
    error => error.status === 1 && error.stderr.toString().includes("differs from pinned CLI tag"));

  const partial = await read({ ...candidate, labels: undefined });
  assert.notEqual(partial.status, 0, partial.log);
  assert.deepEqual(partial.outputs, {});
  assert.equal(existsSync(refreshed), false);
  const expression = markerStep().if.slice(3, -2);
  const enabled = new Function("steps", "success", "return " + expression);
  assert.equal(enabled({ metadata: { outputs: partial.outputs }, proof: { outputs: { exact: "true", reuse: "false" } } }, () => true), false);
});

test("#2740: metadata checks judge the current PR and unreadable metadata fails closed", async (t) => {
  const f = fixture(t);
  const written = join(f.dir, "pr-event.json");
  const read = async (event, current) => {
    rmSync(written, { force: true });
    const result = await runStep(f, METADATA, { event: { action: "x", pull_request: event }, routes: current ? { "/pulls/7": current } : {} });
    return { ...result, event: existsSync(written) ? JSON.parse(readFileSync(written, "utf8")) : null };
  };
  const candidate = f.pr({ labels: [{ name: "release-candidate" }], body: "new" });
  // An older removal event that runs late still sees the label that is on the PR now, and the reverse.
  const late = await read(f.pr(), candidate);
  assert.equal(late.status, 0, late.log);
  assert.deepEqual(late.outputs, { current: "true" });
  assert.deepEqual(late.event, { action: "x", pull_request: candidate });
  assert.deepEqual((await read(candidate, f.pr())).event.pull_request.labels, []);
  assert.equal((await read(candidate, f.pr({ body: null }))).status, 0);
  const other = "c".repeat(40);
  for (const [why, current] of [
    ["missing head", f.pr({ head: null })],
    ["invalid head", f.pr({ head: { sha: "unknown" } })],
    ["another PR with another head", f.pr({ number: 8, head: { sha: other } })],
    ["malformed JSON", "{"],
    ["missing title", f.pr({ title: undefined })],
    ["missing body", f.pr({ body: undefined })],
    ["missing branch", f.pr({ head: { sha: f.head } })],
    ["invalid labels", f.pr({ labels: null })],
    ["missing label name", f.pr({ labels: [{}] })],
    ["retargeted", f.pr({ base: { sha: f.base, ref: "next" } })],
    ["no base", f.pr({ base: null })],
    ["another PR", f.pr({ number: 8 })],
    ["empty answer", {}],
    ["unavailable", null],
  ]) {
    const stale = await read(f.pr(), current);
    assert.notEqual(stale.status, 0, why);
    assert.equal(stale.event, null, why);
  }
  // The candidate check reads the refreshed event.
  assert.match(step("CLI candidate pin: compare candidate or changed native pin to its release tag").run, /--event "\$RUNNER_TEMP\/pr-event\.json"$/);
});

test("#2740: the candidate check follows label addition and removal through the refreshed event", async (t) => {
  const f = fixture(t);
  const checker = new URL("../../desktop/native/tools/distribution/check_cli_pin_consistency.py", import.meta.url).pathname;
  const merge = f.git("rev-parse", "HEAD");
  f.git("checkout", "-q", "--detach", f.head); // the checker's repository is the PR head, as in the workflow
  const verdict = async (event, current) => {
    const result = await runStep(f, METADATA, { event: { pull_request: event }, routes: { "/pulls/7": current } });
    assert.equal(result.status, 0, result.log);
    try { return execFileSync("python3", [checker, "--repo", f.dir, "--merge", merge, "--event", join(f.dir, "pr-event.json")], { encoding: "utf8", stdio: "pipe" }); }
    catch (error) { return error.status; }
  };
  const labelled = f.pr({ labels: [{ name: "release-candidate" }] });
  // The scratch repository has no pin, so a candidate fails and anything else is not judged.
  assert.equal(await verdict(f.pr(), labelled), 1, "a stale removal cannot turn the candidate failure green");
  assert.match(await verdict(labelled, f.pr()), /not a release candidate/);
});

test("#2740: a stack failure after a metadata edit still fails the job", () => {
  const stack = step("Verify PR stack and undeclared dependencies");
  assert.doesNotMatch(stack.if, /event\.action|proof/);
  assert.match(stack.run, /set -euo pipefail[\s\S]*native-stacks\.mjs" "\$PR_NUMBER" "\$PR_HEAD"$/m);
  assert.doesNotMatch(checksJob, /continue-on-error/);
});
