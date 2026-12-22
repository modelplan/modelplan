// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { createServer, connect } from "node:net";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { checkOutcome, NOTICE_INPUTS, NOTICE_GO_FAILURE, stepSkip, prBodyFile, prFormatReport, freePort, goPackageLines, importedPaths, runGrouped, selectChecks, CI_GO_TOOLCHAIN, goCheckEnv, teProtoDiffMode, withSnapshot, runBodyCheck } from "../preflight.mjs";
import { liveStateViolations } from "../test-live-state-lint.mjs";
import { routeContracts } from "../merge-gates/route-contracts.mjs";

const names = (c) => c.map((x) => x.name);

test("always runs source policy and changelog; Swift is only a note", () => {
  const c = selectChecks({ changed: ["README.md"] });
  assert.deepEqual(names(c), ["source policy", "changelog fragments", "swift"]);
  assert.equal(c.at(-1).kind, "note");
});

test("importedPaths resolves static, dynamic and URL references", () => {
  const p = "desktop/tests/cockpit/unit/x.test.mjs";
  const text = `import a from '../../../cockpit/src/a.ts';\nawait import("./b.mjs");\nnew URL('../../../cockpit/study/c.js',import.meta.url)\nimport t from 'node:test'`;
  assert.deepEqual(importedPaths(p, text), ["desktop/cockpit/src/a.ts", "desktop/tests/cockpit/unit/b.mjs", "desktop/cockpit/study/c.js"]);
});

test("scripts and workflows run the script tests that mention the changed file name", () => {
  const scriptTests = { "scripts/tests/a.test.mjs": "reads workflow-policy.mjs", "scripts/tests/b.test.mjs": "nothing" };
  const c = selectChecks({ changed: ["scripts/workflow-policy.mjs"], scriptTests });
  assert.deepEqual(c.find((x) => x.name.startsWith("script tests")).args, ["--test", "scripts/tests/a.test.mjs"]);
});

test("D913: Go changes select all shared CLI CI checks, even for module-only changes", () => {
  for (const path of ["cli/internal/quota/a.go", "cli/go.mod", "cli/go.sum"]) {
    const steps = selectChecks({ changed: [path], goAvailable: true });
    for (const key of ["routes", "go-tests", "canaries", "releaseguard", "app-contract"]) {
      assert.ok(steps.some(step => step.args?.[1] === key), key);
    }
    assert.ok(selectChecks({ changed: [path] }).some(step => step.name === "go vet and test (full suite)" && step.skipped));
  }
});

test("Go checks use CI's Go 1.24 whatever Go 1.21+ the session ships", () => {
  const ci = readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8");
  assert.ok(CI_GO_TOOLCHAIN.startsWith(`go${ci.match(/go-version: "([\d.]+)"/)[1]}.`));
  assert.deepEqual(goCheckEnv("go version go1.24.2 linux/amd64"), {});
  for (const local of ["1.22.0", "1.27.5"]) assert.deepEqual(goCheckEnv(`go version go${local} linux/amd64`), { GOTOOLCHAIN: CI_GO_TOOLCHAIN });
  for (const none of ["go version go1.20.14 linux/amd64", "", undefined]) assert.equal(goCheckEnv(none), null);
});

test("a toolchain that cannot be fetched is unavailable, a failing test on it is not", () => {
  const offline = `go: downloading ${CI_GO_TOOLCHAIN} (linux/amd64)\ngo: download ${CI_GO_TOOLCHAIN}: golang.org/toolchain@v0.0.1: Get "https://x": Forbidden`;
  assert.equal(checkOutcome({}, { status: 1, stderr: offline }), "unavailable");
  assert.equal(checkOutcome({}, { status: 1, stderr: `go: downloading ${CI_GO_TOOLCHAIN} (linux/amd64)\nvet: x.go:1: bad` }), "failed");
});

test("timing stress repeats Go and WebKit checks", () => {
  const steps = selectChecks({ changed: ["cli/internal/quota/a.go", "desktop/cockpit/src/a.ts"], goAvailable: true, stress: true });
  assert.ok(steps.some(step => step.args?.includes("go-stress")));
  assert.ok(steps.some(step => step.args?.includes("cockpit-stress")));
});

test("goPackageLines keeps per-package results and timeouts only", () => {
  const out = "ok  \tx/internal/a\t1.2s\nnoise\npanic: test timed out after 10m0s\nFAIL\tx/internal/b\t600.0s\n--- FAIL: TestX (0.00s)\n?   \tx/cmd\t[no test files]";
  assert.deepEqual(goPackageLines(out).map((l) => l.split(/\s/)[0]), ["ok", "panic:", "FAIL", "---", "?"]);
});

test("skill source or packaged copy changes run the skill copy check; other changes do not", () => {
  for (const f of ["skills/model-plan/SKILL.md", "claude-code/skills/model-plan/reference.md", "codex/skills/setup/SKILL.md", "scripts/package-skill.mjs"]) {
    const c = selectChecks({ changed: [f] }).find((x) => x.name === "skill copies");
    assert.deepEqual(c.args, ["scripts/package-skill.mjs", "--check"], f);
  }
  assert.ok(!names(selectChecks({ changed: ["codex/src/a.ts", "README.md"] })).includes("skill copies"));
});

test("cockpit changes and --all-webkit select the complete CI behaviour suite", () => {
  for (const path of ["desktop/cockpit/src/a.ts", "desktop/tests/cockpit/browser/a.spec.mjs", "desktop/cockpit/package-lock.json"]) {
    assert.ok(selectChecks({ changed: [path] }).some(step => step.args?.includes("cockpit")));
  }
  assert.ok(selectChecks({ changed: ["README.md"], allWebkit: true }).some(step => step.args?.includes("cockpit")));
  assert.ok(!selectChecks({ changed: ["README.md"] }).some(step => step.args?.includes("cockpit")));
});

test("D700: frozen rocket specs never gate local preflight", () => {
  // The full WebKit check delegates discovery to the existing behaviour project;
  // the cockpit unit suite verifies its partition of frozen and required specs.
  const script = readFileSync(new URL("../ci-ok/linux-ci.sh", import.meta.url), "utf8");
  const cockpit = JSON.parse(readFileSync(new URL("../../desktop/cockpit/package.json", import.meta.url), "utf8"));
  for (const key of ["cockpit", "cockpit-stress"]) {
    const command = script.match(new RegExp(`^  ${key}\\)\\n([\\s\\S]*?)^    ;;`, "m"))[1];
    assert.match(command, /npm run test:webkit --prefix desktop\/cockpit/);
    assert.doesNotMatch(command, /test:rocket|--project=rocket/);
  }
  assert.match(cockpit.scripts["test:webkit"], /--project=behaviour\b/);
});

test("plugin and workflow changes select both Codex node versions and Linux checks", () => {
  for (const path of ["codex/package-lock.json", ".github/workflows/ci.yml", "scripts/ci-ok/linux-ci.sh"]) {
    const steps = selectChecks({ changed: [path] });
    for (const version of [22, 24]) assert.ok(steps.some(step => step.name === `Codex plugin Node ${version}`));
    assert.ok(steps.some(step => step.name === "claude-tests"));
  }
});

test("a workflow change makes preflight run every shared check that ci.yml calls", () => {
  const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
  const called = [...new Set([...read("../../.github/workflows/ci.yml").matchAll(/run: bash scripts\/ci-ok\/linux-ci\.sh ([\w-]+)/g)].map((m) => m[1]))];
  assert.ok(called.length > 10, called.join());
  const selected = selectChecks({ changed: [".github/workflows/ci.yml"], goAvailable: true })
    .flatMap((c) => (c.args?.join(" ").match(/linux-ci\.sh ([\w-]+)/)?.[1] ?? []))
    .flatMap((key) => (key === "codex-matrix" ? ["codex-tests", "codex-drift"] : [key]));
  assert.deepEqual(called.filter((key) => !selected.includes(key)), []);
});

test("Go timing stress gives five repetitions more than Go's default 10-minute package limit", () => {
  const script = readFileSync(new URL("../ci-ok/linux-ci.sh", import.meta.url), "utf8");
  const minutes = script.match(/^  go-stress\)\n[\s\S]*?go test -count=5 -timeout (\d+)m /m)?.[1];
  assert.ok(Number(minutes) >= 30, `go-stress timeout: ${minutes}`);
});

test("preflight reports success, real failures and unavailable infrastructure distinctly", async () => {
  assert.equal(checkOutcome({}, await runGrouped(process.execPath, ["-e", "process.exit(0)"])), "passed");
  assert.equal(checkOutcome({}, await runGrouped(process.execPath, ["-e", "process.exit(1)"])), "failed");
  assert.equal(checkOutcome({}, await runGrouped("nonexistent-modelplan-tool", [])), "unavailable");
  assert.equal(checkOutcome({}, { status: 1, stderr: "go: module lookup disabled by GOPROXY=off" }), "unavailable");
  assert.equal(checkOutcome({}, { status: 1, stderr: "Get https://proxy.golang.org/x: 403 Forbidden" }), "unavailable");
  assert.equal(checkOutcome({}, { status: 1, stderr: "--- FAIL: TestFoo\nGet https://proxy.golang.org/x: 403 Forbidden" }), "failed");
  assert.equal(checkOutcome({}, { status: null, timedOut: true }), "failed");
});

test("Swift, GUI map or merge-gate changes run the GUI map test and every script test that reads the map", () => {
  const scriptTests = {
    "scripts/tests/gui-test-map.test.mjs": "x",
    "scripts/tests/merge-gates.test.mjs": "reads gui-test-map.json",
    "scripts/tests/other.test.mjs": "nothing",
  };
  const want = ["--test", "scripts/tests/gui-test-map.test.mjs", "scripts/tests/merge-gates.test.mjs"];
  for (const f of ["desktop/native/Sources/A/b.swift", "desktop/native/tools/ci/gui-test-map.json"]) {
    assert.deepEqual(selectChecks({ changed: [f], scriptTests }).find((x) => x.name === "GUI map tests").args, want, f);
  }
  assert.ok(!names(selectChecks({ changed: ["desktop/native/README.md", "desktop/native/tools/ci/other.json"], scriptTests })).includes("GUI map tests"));
  // scripts/merge-gates/** already selects merge-gates.test.mjs by name; it is not run twice.
  const g = selectChecks({ changed: ["scripts/merge-gates/rules.mjs"], scriptTests: { ...scriptTests, "scripts/tests/merge-gates.test.mjs": "reads gui-test-map.json and rules.mjs" } });
  assert.deepEqual(g.find((x) => x.name === "script tests for changed files").args, ["--test", "scripts/tests/merge-gates.test.mjs"]);
  assert.deepEqual(g.find((x) => x.name === "GUI map tests").args, ["--test", "scripts/tests/gui-test-map.test.mjs"]);
});

function tmpRepo() {
  const dir = mkdtempSync(join(tmpdir(), "preflight-snap-"));
  const g = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { cwd: dir, encoding: "utf8" }).trim();
  g("init", "-q", "-b", "main");
  const commit = (v) => { writeFileSync(join(dir, "v.txt"), v); g("add", "."); g("commit", "-qm", v); return g("rev-parse", "HEAD"); };
  return { dir, g, commit };
}

test("checks read an immutable snapshot of the tested commit even if the checkout moves away and back", () => {
  const { dir, g, commit } = tmpRepo();
  try {
    const a = commit("A"), b = commit("B");
    let snapDir;
    const seen = withSnapshot(dir, a, (snap) => {
      snapDir = snap;
      g("checkout", "-q", b); // the user switches to another clean commit mid-run
      const during = readFileSync(join(snap, "v.txt"), "utf8");
      g("checkout", "-q", a); // ...and back (ABA): the old end-of-run check would pass here
      g("checkout", "-q", b);
      return [during, readFileSync(join(snap, "v.txt"), "utf8"), g("-C", snap, "rev-parse", "HEAD")];
    });
    assert.deepEqual(seen, ["A", "A", a]);
    assert.equal(existsSync(snapDir), false);
    assert.ok(!g("worktree", "list").includes("/preflight/snap-"));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the snapshot is removed when a check throws", () => {
  const { dir, g, commit } = tmpRepo();
  try {
    const a = commit("A");
    let snapDir;
    assert.throws(() => withSnapshot(dir, a, (snap) => { snapDir = snap; throw new Error("boom"); }), /boom/);
    assert.equal(existsSync(snapDir), false);
    assert.ok(!g("worktree", "list").includes("/preflight/snap-"));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the PR-body gate runs main's copy of its code and tables, not the branch's own", async () => {
  const { dir, g } = tmpRepo();
  try {
    const gate = (who) => { mkdirSync(join(dir, "scripts"), { recursive: true }); writeFileSync(join(dir, "scripts/check-pr-body.mjs"), `console.log("${who} " + process.argv.slice(2).join(" "));\n`); g("add", "."); g("commit", "-qm", who); };
    gate("main"); gate("branch"); // the branch edits the gate (as a PR adding its own reference-map entry would)
    const r = await runBodyCheck(dir, "HEAD~1", ["scripts/check-pr-body.mjs", "--body-file", "b.md"], process.env);
    assert.equal(r.status, 0);
    assert.equal(r.stdout.trim(), "main --body-file b.md");
    assert.ok(!g("worktree", "list").includes("/preflight/snap-"));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

const SERVE = fileURLToPath(new URL("../../desktop/tests/cockpit/serve.mjs", import.meta.url));
const listening = (port) => new Promise((ok) => { const s = connect(port, "127.0.0.1"); s.once("connect", () => { s.destroy(); ok(true); }); s.once("error", () => ok(false)); });
const until = async (fn, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 50)); } return false; };

test("freePort hands parallel runs distinct bindable ports", async () => {
  const ports = await Promise.all([freePort(), freePort(), freePort()]);
  assert.equal(new Set(ports).size, 3);
  for (const p of ports) await new Promise((ok, no) => { const s = createServer().once("error", no).listen(p, "127.0.0.1", () => s.close(ok)); });
});

test("two cockpit servers start in parallel on their own ports", async () => {
  const root = mkdtempSync(join(tmpdir(), "serve-root-"));
  writeFileSync(join(root, "index.html"), "ok");
  const [a, b] = await Promise.all([freePort(), freePort()]);
  const kids = [a, b].map((p) => spawn(process.execPath, [SERVE], { env: { ...process.env, COCKPIT_TEST_PORT: String(p), COCKPIT_TEST_ROOT: root }, stdio: "ignore" }));
  try {
    assert.ok(await until(async () => (await listening(a)) && (await listening(b))), "both servers listen");
  } finally {
    kids.forEach((k) => k.kill("SIGKILL"));
    rmSync(root, { recursive: true, force: true });
  }
});

test("a timed-out grouped run leaves no listener behind", async () => {
  const root = mkdtempSync(join(tmpdir(), "serve-root-"));
  writeFileSync(join(root, "index.html"), "ok");
  const port = await freePort();
  // The shell child starts the server as a grandchild, like playwright's webServer, then outlives the timeout.
  const script = `require("node:child_process").spawn(process.execPath,[${JSON.stringify(SERVE)}],{stdio:"ignore"});setInterval(()=>{},1000)`;
  const r = await runGrouped(process.execPath, ["-e", script], { env: { ...process.env, COCKPIT_TEST_PORT: String(port), COCKPIT_TEST_ROOT: root }, timeoutMs: 1500 });
  assert.equal(r.timedOut, true);
  assert.ok(await until(async () => !(await listening(port))), "no listener after the timeout");
  rmSync(root, { recursive: true, force: true });
});

test("runGrouped reports status and output of a normal run", async () => {
  const r = await runGrouped(process.execPath, ["-e", "console.log('hi');process.exit(3)"], { timeoutMs: 10000 });
  assert.equal(r.status, 3);
  assert.equal(r.timedOut, false);
  assert.match(r.stdout, /hi/);
});

// ---- pr-format (D664 item 1) ----
test("pr-format: a visual path change without a Visual-change line fails; with it (or none) it passes", () => {
  const paths = ["desktop/cockpit/src/cockpit.css"];
  assert.equal(prFormatReport("## What\nrestyle", paths).fails.length, 1);
  assert.match(prFormatReport("## What\nrestyle", paths).fails[0], /Visual-change/);
  assert.deepEqual(prFormatReport("Visual-change: header", paths).fails, []);
  assert.deepEqual(prFormatReport("**Visual-change:** none", paths).fails, []);
  assert.deepEqual(prFormatReport("no line at all", ["docs/readme.md"]).fails, []);
});

test("pr-format: reader paths list Reference, Ported from and Deviations in what the body must contain", () => {
  const needs = prFormatReport(null, ["cli/internal/quota/codex.go"]).needs.join("\n");
  assert.match(needs, /Reference:/);
  assert.match(needs, /Ported from:/);
  assert.match(needs, /Deviations:/);
  assert.doesNotMatch(prFormatReport(null, ["docs/x.md"]).needs.join("\n"), /Reference:|Visual-change/);
  assert.match(prFormatReport(null, ["docs/x.md"]).needs.join("\n"), /D<n>/);
});

test("pr-format: no draft never fails; it only lists what the body must contain", () => {
  const r = prFormatReport(null, ["desktop/cockpit/src/cockpit.css"]);
  assert.deepEqual(r.fails, []);
  assert.match(r.needs.join("\n"), /Visual-change:/);
});

test("pr-format: the body draft is found by flag, env, .pr-body.md, then .git/PR_BODY.md", () => {
  const has = (...ps) => (p) => ps.includes(p);
  assert.equal(prBodyFile("/r", {}, has(), [], "/r/.git"), null);
  assert.equal(prBodyFile("/r", {}, has("/r/.git/PR_BODY.md"), [], "/r/.git"), "/r/.git/PR_BODY.md");
  assert.equal(prBodyFile("/r", {}, has("/r/.pr-body.md", "/r/.git/PR_BODY.md"), [], "/r/.git"), "/r/.pr-body.md");
  assert.equal(prBodyFile("/r", { PR_BODY_FILE: "b.md" }, has("/r/.pr-body.md"), [], "/r/.git"), "/r/b.md");
  assert.equal(prBodyFile("/r", { PR_BODY_FILE: "b.md" }, has(), ["--pr-body", "x.md"], "/r/.git"), "/r/x.md");
});

test("pr-format: third-party notices run when their inputs change and go is available, else a recorded skip", () => {
  assert.ok(NOTICE_INPUTS.test("cli/go.mod") && NOTICE_INPUTS.test("LICENSES/x") && !NOTICE_INPUTS.test("docs/x.md"));
  const ran = selectChecks({ changed: ["cli/go.mod"], goAvailable: true }).find((c) => c.name === "pr-format: third-party notices");
  assert.deepEqual([ran.kind, ran.cmd, ran.args], ["run", "python3", ["scripts/third-party-notices.py"]]);
  const skip = selectChecks({ changed: ["cli/go.mod"], goAvailable: false }).find((c) => c.name === "pr-format: third-party notices");
  assert.deepEqual([skip.kind, skip.skipped], ["note", true]);
  assert.equal(selectChecks({ changed: ["docs/x.md"], goAvailable: true }).some((c) => c.name === "pr-format: third-party notices"), false);
});

test("pr-format: the notices step never downloads modules and a failing go list is a recorded SKIP", async () => {
  const step = selectChecks({ changed: ["desktop/x.swift"], goAvailable: true }).find((c) => c.name === "pr-format: third-party notices");
  assert.equal(step.env.GOPROXY, "off");
  // Fake go that always fails, as with an empty module cache and GOPROXY=off: the real script reports it as a failed go command.
  const bin = mkdtempSync(join(tmpdir(), "fakego-"));
  writeFileSync(join(bin, "go"), "#!/bin/sh\necho 'module lookup disabled by GOPROXY=off' >&2\nexit 1\n", { mode: 0o755 });
  const r = await runGrouped("python3", [...step.args], { cwd: join(fileURLToPath(import.meta.url), "..", "..", ".."), env: { ...process.env, ...step.env, PATH: `${bin}:${process.env.PATH}` } });
  assert.notEqual(r.status, 0);
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  assert.match(out, NOTICE_GO_FAILURE);
  assert.match(stepSkip(step, out), /Go module cache missing; CI runs this check/);
  // A real notice problem (catalog out of date) is not skipped.
  assert.equal(stepSkip(step, "notice check failed: notice catalog out of date"), null);
  assert.equal(stepSkip({ name: "x" }, out), null);
});

test("D766: the TE prototype diff is an opt-in step: absent by default, report or strict when asked, a missing prototype is a skip", () => {
  assert.ok(!names(selectChecks({ changed: ["desktop/cockpit/src/skins/te/quota.ts"] })).includes("te-proto-diff"));
  const report = selectChecks({ changed: ["README.md"], teProtoDiff: "report", teProtoDiffOut: "/x/out" }).find((x) => x.name === "te-proto-diff");
  assert.equal(report.cmd, "node");
  assert.deepEqual(report.args, ["desktop/cockpit/tools/te-proto-diff.mjs", "--out", "/x/out"]);
  const strict = selectChecks({ changed: ["README.md"], teProtoDiff: "strict" }).find((x) => x.name === "te-proto-diff");
  assert.ok(strict.args.includes("--strict"));
  assert.match(stepSkip(strict, "te-proto-diff: SKIP prototype page not found: /x"), /prototype/);
  assert.equal(stepSkip(strict, "te-proto-diff: DIFFERENT - 3 unexplained"), null);
  const noDeps = names(selectChecks({ changed: ["README.md"], teProtoDiff: "report", cockpitDepsInstalled: false }));
  assert.ok(noDeps.indexOf("cockpit dependencies") < noDeps.indexOf("te-proto-diff"));
});

test("the TE prototype diff mode comes from a flag or TE_PROTO_DIFF", () => {
  assert.equal(teProtoDiffMode([], {}), false);
  assert.equal(teProtoDiffMode(["--te-proto-diff"], {}), "report");
  assert.equal(teProtoDiffMode(["--te-proto-diff=strict"], {}), "strict");
  assert.equal(teProtoDiffMode([], { TE_PROTO_DIFF: "1" }), "report");
  assert.equal(teProtoDiffMode([], { TE_PROTO_DIFF: "strict" }), "strict");
  assert.equal(teProtoDiffMode([], { TE_PROTO_DIFF: "0" }), false);
});

// A throwaway repository holding preflight, its gates, the registry and every registered input. `go` is a stand-in that
// passes whichever test is asked for, as the real replay does while another case of the route is left. With `version`, it
// also answers `go version` and logs each other call with its GOTOOLCHAIN.
function routeRepo(t, version = null) {
  const dir = mkdtempSync(join(tmpdir(), "preflight-inputs-"));
  const bin = mkdtempSync(join(tmpdir(), "fakego-"));
  t.after(() => { for (const d of [dir, bin]) rmSync(d, { recursive: true, force: true }); });
  const source = fileURLToPath(new URL("../../", import.meta.url));
  const copy = (path) => { mkdirSync(dirname(join(dir, path)), { recursive: true }); cpSync(join(source, path), join(dir, path), { recursive: true }); };
  for (const path of ["scripts/preflight.mjs", "scripts/merge-gates", "scripts/ci-ok", "cli/internal/quota/routes.registry.json", "cli/go.mod",
    ...new Set(routeContracts.flatMap(({ inputs }) => inputs))]) copy(path);
  for (const stub of ["scripts/check-source-policy.mjs", "scripts/changelog.mjs", "scripts/third-party-notices.py"]) writeFileSync(join(dir, stub), "");
  writeFileSync(join(bin, "go"), `#!/usr/bin/env node
const a = process.argv.slice(2);
const version = ${JSON.stringify(version)};
if (version && a[0] === "version") { console.log("go version go" + version + " linux/amd64"); process.exit(0); }
if (version) require("node:fs").appendFileSync(${JSON.stringify(join(dir, "go-calls.log"))}, process.env.GOTOOLCHAIN + " " + a[0] + "\\n");
if (a[0] === "test" && a.includes("-json")) console.log(JSON.stringify({ Action: "pass", Test: a[a.indexOf("-run") + 1].replace(/[\\\\^$]/g, "") }));
`);
  chmodSync(join(bin, "go"), 0o755);
  const env = { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}` };
  delete env.PR_BODY_FILE;
  delete env.GOTOOLCHAIN;
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
  git("init", "-q");
  git("add", "-A");
  git("commit", "-qm", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  const preflight = () => spawnSync(process.execPath, ["scripts/preflight.mjs"], { cwd: dir, env, encoding: "utf8" });
  return { dir, git, preflight };
}

const replayFixture = (route) => route.inputs.find((path) => path.includes("/testdata/replay/"));
const replayRoute = routeContracts.find((route) => route.inputs.filter((path) => path.includes("/testdata/replay/")).length > 1);

for (const [how, change] of [
  ["deleted", (git, path) => git("rm", "-q", path)],
  ["renamed", (git, path) => git("mv", path, `${path}.moved`)],
]) {
  test(`preflight fails when a registered route fixture is ${how}, though the replay still passes`, (t) => {
    const { git, preflight } = routeRepo(t);
    const path = replayFixture(replayRoute);
    change(git, path);
    git("commit", "-qm", how);
    const r = preflight();
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /FAIL  reader route inputs:/);
    assert.ok(r.stdout.includes(`${replayRoute.id}: missing replay input ${path}`), r.stdout);
  });
}

test("preflight passes a changed registered route fixture", (t) => {
  const { dir, git, preflight } = routeRepo(t);
  writeFileSync(join(dir, replayFixture(replayRoute)), "\n", { flag: "a" });
  git("commit", "-qam", "edit");
  const r = preflight();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /PASS  reader route inputs:/);
});

test("preflight on a newer Go runs every Go check with CI's toolchain instead of skipping it", (t) => {
  const { dir, git, preflight } = routeRepo(t, "1.27.5");
  writeFileSync(join(dir, "Makefile"), "app-cli-contract-check:\n\tgo run ./contract\n");
  git("add", "Makefile");
  git("commit", "-qm", "contract target");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  writeFileSync(join(dir, replayFixture(replayRoute)), "\n", { flag: "a" });
  git("commit", "-qam", "edit");
  const r = preflight();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const calls = readFileSync(join(dir, "go-calls.log"), "utf8").trim().split("\n").map((l) => l.split(" "));
  for (const command of ["vet", "test", "run"]) assert.ok(calls.some(([, c]) => c === command), command);
  assert.deepEqual([...new Set(calls.map(([toolchain]) => toolchain))], [CI_GO_TOOLCHAIN]);
});

test("unit tests use fixtures for GitHub and merge queue state (#2341)", () => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);
  const violations = [...new Set(files)].filter((file) => /\.test\.[cm]?[jt]sx?$|_test\.go$|(?:^|\/)test_[^/]+\.py$/.test(file))
    .filter((file) => existsSync(join(root, file)))
    .flatMap((file) => liveStateViolations(file, readFileSync(join(root, file), "utf8")));
  assert.deepEqual(violations, [], "Use synthetic fixtures for GitHub and merge queue reads");
});

test("live-state lint rejects seeded network and remote-ref reads, accepts fixture data", () => {
  const fixture = (name) => readFileSync(new URL(`fixtures/live-state-${name}.txt`, import.meta.url), "utf8");
  const violations = liveStateViolations("seed.test.mjs", fixture("violation"));
  assert.equal(violations.length, 5, violations.join("\n"));
  assert.ok(violations.every((message) => /^seed\.test\.mjs:\d+:/.test(message)));
  assert.deepEqual(liveStateViolations("seed.test.mjs", fixture("valid")), []);
});
