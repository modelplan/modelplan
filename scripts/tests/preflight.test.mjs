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
import { ROUTE_CAP, localRouteContracts, GO_TEST_FLAGS, WEBKIT_CAP, NOTICE_INPUTS, NOTICE_GO_FAILURE, stepSkip, prBodyFile, prFormatReport, freePort, goAffectedDirs, goPackageLines, importedPaths, relatedWebkitSpecs, runGrouped, selectChecks, checkOutcome, webkitDownloadBlocked, CI_GO_TOOLCHAIN, CLOUD_COCKPIT_PATHS, goCheckEnv, teProtoDiffMode, withSnapshot, runBodyCheck } from "../preflight.mjs";
import { liveStateViolations } from "../test-live-state-lint.mjs";
import { routeContracts } from "../merge-gates/route-contracts.mjs";

const names = (c) => c.map((x) => x.name);
const A = "desktop/tests/cockpit/unit/host-strings.test.mjs";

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

test("cockpit changes add the language audit and tests that import or share a name with the changed file", () => {
  const cockpitTests = {
    [A]: [],
    "desktop/tests/cockpit/unit/calendar.test.mjs": ["desktop/cockpit/study/calendar.js"],
    "desktop/tests/cockpit/unit/other.test.mjs": ["desktop/cockpit/study/other.js"],
    "desktop/tests/cockpit/unit/credits-format.test.mjs": [],
  };
  const c = selectChecks({ changed: ["desktop/cockpit/study/calendar.js", "desktop/cockpit/study/credits-format.js"], cockpitTests });
  const audit = c.findIndex((x) => x.name === "cockpit language audit");
  assert.deepEqual(c[audit].args, ["--test", A]);
  assert.deepEqual(c[audit + 1].args, ["--test", "desktop/tests/cockpit/unit/calendar.test.mjs", "desktop/tests/cockpit/unit/credits-format.test.mjs"]);
  assert.ok(!names(selectChecks({ changed: ["README.md"], cockpitTests })).includes("cockpit language audit"));
});

test("a changed cockpit unit test runs itself", () => {
  const t = "desktop/tests/cockpit/unit/d1.test.mjs";
  const c = selectChecks({ changed: [t], cockpitTests: { [t]: [] } });
  assert.ok(c.some((x) => x.args?.includes(t)));
});

test("scripts and workflows run the script tests that mention the changed file name", () => {
  const scriptTests = { "scripts/tests/a.test.mjs": "reads workflow-policy.mjs", "scripts/tests/b.test.mjs": "nothing" };
  const c = selectChecks({ changed: ["scripts/workflow-policy.mjs"], scriptTests });
  assert.deepEqual(c.find((x) => x.name.startsWith("script tests")).args, ["--test", "scripts/tests/a.test.mjs"]);
});

test("Go changes: note without go, vet and test per changed package with go", () => {
  const changed = ["cli/internal/quota/a.go", "cli/internal/quota/b.go", "cli/cmd/modelplan/main.go"];
  assert.equal(selectChecks({ changed }).find((x) => x.name === "go").kind, "note");
  const c = selectChecks({ changed, goAvailable: true });
  assert.deepEqual(c.find((x) => x.name.startsWith("go vet")).args, ["vet", "./cmd/modelplan", "./internal/quota"]);
  assert.equal(c.find((x) => x.name.startsWith("go test")).cwd, "cli");
});

const U = "desktop/tests/cockpit/unit/";
const real = {
  [`${U}window-freshness.test.mjs`]: importedPaths(`${U}window-freshness.test.mjs`, "import {currentWindow} from '../../../cockpit/.tmp/compiled/src/prototype-data-adapter.js';"),
  [`${U}lcd-tap-no-trial.test.mjs`]: importedPaths(`${U}lcd-tap-no-trial.test.mjs`, "import '../../../cockpit/study/rocket-r1/strings/mfd.js';\nimport node from 'node:test';"),
  [`${U}unrelated.test.mjs`]: importedPaths(`${U}unrelated.test.mjs`, "import '../../../cockpit/.tmp/compiled/src/members.js';"),
};
const unitArgs = (c) => c.find((x) => x.name.startsWith("cockpit unit tests"))?.args.slice(1);

test("compiled imports map back to TypeScript and side-effect imports count", () => {
  assert.ok(real[`${U}window-freshness.test.mjs`].includes("desktop/cockpit/src/prototype-data-adapter.ts"));
  const b = selectChecks({ changed: ["desktop/cockpit/study/rocket-r1/strings/mfd.js"], cockpitTests: real });
  assert.deepEqual(unitArgs(b), [`${U}lcd-tap-no-trial.test.mjs`]);
});

test("a change under desktop/cockpit/src runs the whole unit suite, not only the tests that import it", () => {
  const c = selectChecks({ changed: ["desktop/cockpit/src/prototype-data-adapter.ts"], cockpitTests: { ...real, [A]: [] } });
  // bundle.test.mjs-style guards read every source file and import nothing: only the whole suite sees them.
  assert.deepEqual(unitArgs(c), [`${U}lcd-tap-no-trial.test.mjs`, `${U}unrelated.test.mjs`, `${U}window-freshness.test.mjs`]);
  assert.ok(!unitArgs(c).includes(A), "the language audit already has its own step");
});

test("selected cockpit tests are preceded by a clean rebuild from this commit's TypeScript", () => {
  const c = selectChecks({ changed: ["desktop/cockpit/src/x.ts"], cockpitTests: real });
  const i = c.findIndex((x) => x.name === "cockpit compile");
  assert.ok(i >= 0 && i < c.findIndex((x) => x.name === "cockpit language audit"));
  assert.equal(c[i].clean, "desktop/cockpit/.tmp/compiled");
  assert.equal(c[i].cwd, "desktop/cockpit");
  assert.ok(!names(c).includes("cockpit dependencies"));
  assert.equal(selectChecks({ changed: ["desktop/cockpit/src/x.ts"], cockpitDepsInstalled: false })[2].name, "cockpit dependencies");
});

test("a deleted Go package is skipped; surviving importers of it are checked", () => {
  const changed = ["cli/internal/old/a.go", "cli/internal/user/u.go", "cli/internal/other/o.go"];
  const goExistingDirs = new Set(["internal/user", "internal/other", "internal/dep"]);
  const goImporters = { "internal/user": ["internal/old"], "internal/dep": ["internal/old"], "internal/other": [] };
  const c = selectChecks({ changed, goAvailable: true, goExistingDirs, goImporters });
  assert.deepEqual(c.find((x) => x.name.startsWith("go vet")).args, ["vet", "./internal/dep", "./internal/other", "./internal/user"]);
  assert.deepEqual(c.find((x) => x.name.startsWith("go test")).args.slice(4), ["./internal/other", "./internal/user"]);
  const only = selectChecks({ changed: ["cli/internal/old/a.go"], goAvailable: true, goExistingDirs: new Set(), goImporters: {} });
  assert.equal(only.find((x) => x.name === "go").kind, "note");
});

test("go test runs -short with a per-package timeout and a long step cap", () => {
  const c = selectChecks({ changed: ["cli/internal/quota/a.go"], goAvailable: true });
  const t = c.find((x) => x.name.startsWith("go test"));
  assert.deepEqual(t.args, ["test", ...GO_TEST_FLAGS, "./internal/quota"]);
  assert.ok(GO_TEST_FLAGS.includes("-short") && GO_TEST_FLAGS.includes("-timeout"));
  assert.ok(t.timeoutMs > 600000 && t.perPackage);
});

test("D891: vet keeps transitive importers while short tests run only in changed Go packages", () => {
  const goImporters = { "internal/a": ["internal/b"], "internal/b": ["internal/c"], "internal/c": [], "internal/d": ["internal/c"], "cmd/x": ["internal/d"], "internal/z": [] };
  assert.deepEqual(goAffectedDirs(["internal/c"], goImporters).sort(), ["cmd/x", "internal/a", "internal/b", "internal/c", "internal/d"]);
  assert.deepEqual(goAffectedDirs(["internal/z"], goImporters), ["internal/z"]);
  const goExistingDirs = new Set(Object.keys(goImporters));
  const c = selectChecks({ changed: ["cli/internal/c/c.go"], goAvailable: true, goExistingDirs, goImporters });
  assert.deepEqual(c.find((x) => x.name.startsWith("go vet")).args.slice(1), ["./cmd/x", "./internal/a", "./internal/b", "./internal/c", "./internal/d"]);
  assert.deepEqual(c.find((x) => x.name.startsWith("go test")).args.slice(4), ["./internal/c"]);
});

test("cli/go.mod or go.sum changes vet every package and test only changed Go packages", () => {
  for (const f of ["cli/go.mod", "cli/go.sum"]) {
    const c = selectChecks({ changed: [f, "cli/internal/a/a.go"], goAvailable: true });
    assert.deepEqual(c.find((x) => x.name.startsWith("go test")).args, ["test", ...GO_TEST_FLAGS, "./internal/a"]);
    assert.deepEqual(c.find((x) => x.name.startsWith("go vet")).args, ["vet", "./..."]);
    assert.ok(!names(selectChecks({ changed: [f], goAvailable: true })).some((n) => n.startsWith("go test")));
    assert.equal(selectChecks({ changed: [f] }).find((x) => x.name === "go").kind, "note");
  }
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

const B = "desktop/tests/cockpit/browser/";
const specs = {
  [`${B}c-hud.spec.mjs`]: "import {shortLabel} from '../../../cockpit/study/rocket-r1/short-label.js';",
  [`${B}c-forecast.spec.mjs`]: "await page.locator('.x'); // styles in cockpit.css",
  [`${B}c-other.spec.mjs`]: "import '../../../cockpit/.tmp/compiled/src/members.js';",
  [`${B}calendar-plugin.spec.mjs`]: "nothing",
};
const webkitArgs = (c) => c.filter((x) => x.name === "webkit spec").map((x) => x.args.at(-1));

test("cockpit changes run the related WebKit specs one file at a time after an official build", () => {
  const c = selectChecks({ changed: ["desktop/cockpit/study/rocket-r1/short-label.js", "desktop/cockpit/web/cockpit.css", "desktop/cockpit/src/calendar-plugin.ts"], browserSpecs: specs });
  assert.deepEqual(webkitArgs(c), ["browser/c-hud\\.spec\\.mjs$"]);
  assert.match(c.find((x) => x.name === "webkit").note, /CI will run.*c-forecast\.spec\.mjs, calendar-plugin\.spec\.mjs/);
  assert.ok(c.findIndex((x) => x.name === "cockpit official build") < c.findIndex((x) => x.name === "webkit spec"));
  assert.ok(c.filter((x) => x.name === "webkit spec").every((x) => x.cwd === "desktop/cockpit" && x.args.length === 5));
  assert.ok(!names(selectChecks({ changed: ["README.md"], browserSpecs: specs })).includes("webkit spec"));
});

test("--all-webkit asks for every non-frozen browser spec, unrelated ones included", () => {
  const c = selectChecks({ changed: ["README.md"], browserSpecs: specs, rocketSpecs: ["c-hud.spec.mjs"], allWebkit: true });
  assert.deepEqual(webkitArgs(c), ["browser/c-forecast\\.spec\\.mjs$", "browser/c-other\\.spec\\.mjs$", "browser/calendar-plugin\\.spec\\.mjs$"]);
  assert.ok(!c.some((x) => x.name === "webkit" && x.kind === "note"));
});

test("D700: frozen rocket specs never gate local preflight", () => {
  const c = selectChecks({
    changed: [`${B}c-hud.spec.mjs`, "desktop/cockpit/web/cockpit.css"],
    browserSpecs: specs,
    rocketSpecs: ["c-hud.spec.mjs"],
  });
  assert.deepEqual(webkitArgs(c), []);
  assert.ok(!names(c).includes("cockpit official build"));
});

test("a changed browser spec always runs and ranks first; unrelated specs are left out", () => {
  const c = selectChecks({ changed: [`${B}c-other.spec.mjs`], browserSpecs: specs });
  assert.deepEqual(webkitArgs(c), ["browser/c-other\\.spec\\.mjs$"]);
  assert.deepEqual(relatedWebkitSpecs(["desktop/cockpit/web/cockpit.css", `${B}c-hud.spec.mjs`], specs).map((r) => [r.spec.slice(B.length), r.score]), [["c-hud.spec.mjs", 3], ["c-forecast.spec.mjs", 1]]);
});

test("D891: WebKit runs three changed or importing specs and names the rest for CI", () => {
  const many = Object.fromEntries(["a", "b", "c"].map((n) => [`${B}${n}.spec.mjs`, "import '../../../cockpit/web/cockpit.css';"]));
  many[`${B}mention.spec.mjs`] = "uses cockpit.css";
  many[`${B}zz.spec.mjs`] = "";
  const c = selectChecks({ changed: ["desktop/cockpit/web/cockpit.css", `${B}zz.spec.mjs`], browserSpecs: many });
  assert.equal(WEBKIT_CAP, 3);
  assert.deepEqual(webkitArgs(c), ["browser/zz\\.spec\\.mjs$", "browser/a\\.spec\\.mjs$", "browser/b\\.spec\\.mjs$"]);
  const note = c.find((x) => x.name === "webkit" && x.kind === "note");
  assert.equal(note.note, "CI will run 2 more related spec(s): c.spec.mjs, mention.spec.mjs");
});

test("without Playwright WebKit the specs are a recorded SKIP, not a silent pass", () => {
  const c = selectChecks({ changed: [`${B}c-other.spec.mjs`, "desktop/cockpit/web/cockpit.css"], browserSpecs: specs, webkitAvailable: false });
  const n = c.find((x) => x.name === "webkit");
  assert.equal(n.skipped, true);
  assert.match(n.note, /not installed/);
  assert.ok(!names(c).includes("webkit spec") && !names(c).includes("cockpit official build"));
  assert.equal(selectChecks({ changed: ["desktop/cockpit/web/cockpit.css"], browserSpecs: specs, webkitAvailable: false }).find((x) => x.name === "webkit").skipped, undefined);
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

const routeSteps = (changed, goAvailable = true) => selectChecks({ changed, goAvailable }).filter((c) => c.name.startsWith("reader route contract"));

test("one changed route file runs that route's contract only", () => {
  for (const path of ["cli/internal/quota/grok.go", "cli/internal/quota/grok_test.go"]) {
    const steps = routeSteps([path]);
    assert.deepEqual(steps.map(({ name, kind, mustPass }) => [name, kind, mustPass]),
      [["reader route contract grok.saved_login", "run", "TestGrokSingleReadIncludedWalletAndReadOnlyCredential"]]);
    assert.deepEqual(steps[0].args, ["test", "-json", "-count=1", "-run", "^TestGrokSingleReadIncludedWalletAndReadOnlyCredential$", "./internal/quota"]);
  }
  // A replay fixture selects its own subtest; a ZCode route adds the differential replay.
  const zcode = routeSteps(["cli/internal/quota/testdata/replay/zcode.signin/b8-owner-6-zcode-flap.json"]);
  assert.deepEqual(zcode.map(({ mustPass }) => mustPass), ["TestD507RouteReplays/zcode.signin", "TestD702ZCodeDifferential/zcode.signin"]);
  assert.equal(zcode[0].args[4], "^TestD507RouteReplays$/^zcode\\.signin$");
  assert.equal(routeSteps(["cli/internal/quota/grok.go"], false)[0].skipped, true);
});

test("a changed shared file leaves its route contracts to CI with their number", () => {
  const all = routeContracts.length;
  for (const path of ["cli/internal/rows/build.go", "cli/internal/quota/production.go", "cli/go.mod"]) {
    const steps = routeSteps([path]);
    assert.deepEqual(steps.map(({ kind, skipped }) => [kind, skipped]), [["note", undefined]], path);
    assert.match(steps[0].note, new RegExp(`CI will run ${all} affected route contract`));
  }
  // The route that also changed its own file still runs here.
  const mixed = routeSteps(["cli/internal/rows/build.go", "cli/internal/quota/grok.go"]);
  assert.deepEqual(mixed.map(({ kind }) => kind), ["run", "note"]);
  assert.match(mixed[1].note, new RegExp(`CI will run ${all - 1} affected`));
});

test("more than three changed routes run three here and count the rest for CI", () => {
  const changed = ["grok", "kiro", "copilot", "gemini", "cursor"].map((n) => `cli/internal/quota/${n}.go`);
  const { run, ci } = localRouteContracts(changed);
  assert.equal(run.length, ROUTE_CAP);
  assert.equal(ci, 2);
  const steps = routeSteps(changed);
  assert.deepEqual(steps.map(({ kind }) => kind), ["run", "run", "run", "note"]);
  assert.match(steps[3].note, /CI will run 2 affected/);
  assert.deepEqual(routeSteps(["docs/readers/zai.md"]), []);
});

// ---- shared Linux CI commands (#2297) ----
const linuxKeys = (checks) => checks.flatMap((c) => c.args?.join(" ").match(/linux-ci\.sh ([\w-]+)(.*)/)?.slice(1).map((v) => v.trim()).join(" ").trim() ?? []);
const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");

// The plans main's selectChecks produces for these changes. Without --cloud nothing may be added to or taken from them.
const step = (c) => (c.kind === "note" ? `note: ${c.name}` : [c.cmd, ...c.args].join(" "));
const INPUTS = `node scripts/merge-gates/route-contracts.mjs --inputs-only --base ${"0".repeat(40)}`;
const ALWAYS = ["node scripts/check-source-policy.mjs", "node scripts/changelog.mjs --check"];
const MAIN_PLANS = {
  "cli/internal/demo/a.go": [...ALWAYS, "python3 scripts/third-party-notices.py", INPUTS, "go vet ./internal/demo", "go test -short -timeout 600s ./internal/demo", "note: swift"],
  "desktop/cockpit/web/cockpit.css": [...ALWAYS, "node generate-wire.mjs --check", "node sync-livery.mjs --check", "node node_modules/typescript/bin/tsc",
    "node --test desktop/tests/cockpit/unit/host-strings.test.mjs", "python3 scripts/third-party-notices.py", "note: webkit", INPUTS, "note: swift"],
  ".github/workflows/ci.yml": [...ALWAYS, INPUTS, "note: reader route contracts", "note: swift"],
  "docs/x.md": [...ALWAYS, INPUTS, "note: swift"],
};

test("D891: without --cloud the plan is main's, for a Go, a cockpit, a workflow and a docs change", () => {
  for (const [path, plan] of Object.entries(MAIN_PLANS)) {
    for (const stress of [false, true]) {
      const steps = selectChecks({ changed: [path], goAvailable: true, base: "0".repeat(40), stress, goEnv: { GOTOOLCHAIN: CI_GO_TOOLCHAIN } });
      assert.deepEqual(steps.map(step), plan, path);
      assert.ok(steps.every((c) => !c.env?.GOTOOLCHAIN), path);
    }
  }
});

test("Go timing stress gives five repetitions more than Go's default 10-minute package limit", () => {
  const minutes = read("../ci-ok/linux-ci.sh").match(/^  go-stress\)\n[\s\S]*?go test -count=5 -timeout (\d+)m /m)?.[1];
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
  assert.equal(checkOutcome({ mustPass: "TestX" }, { status: 0, stdout: "" }), "failed");
});

test("Go checks use CI's Go 1.24 under another Go 1.21 or newer", () => {
  assert.ok(CI_GO_TOOLCHAIN.startsWith(`go${read("../../.github/workflows/ci.yml").match(/go-version: "([\d.]+)"/)[1]}.`));
  for (const local of ["1.22.0", "1.27.5"]) assert.deepEqual(goCheckEnv(`go version go${local} linux/amd64`), { GOTOOLCHAIN: CI_GO_TOOLCHAIN });
  for (const asIs of ["go version go1.24.2 linux/amd64", "go version go1.20.14 linux/amd64", "", undefined]) assert.deepEqual(goCheckEnv(asIs), {});
});

// ---- D913: the cloud preflight (--cloud) runs the full Linux CI commands; local runs keep D891 ----
test("D913: Go changes select all shared CLI CI checks, even for module-only changes", () => {
  for (const path of ["cli/internal/quota/a.go", "cli/go.mod", "cli/go.sum"]) {
    const steps = selectChecks({ changed: [path], goAvailable: true, cloud: true });
    for (const key of ["routes", "go-tests", "canaries", "releaseguard", "app-contract"]) {
      assert.ok(steps.some(step => step.args?.[1] === key), key);
    }
    assert.ok(!steps.some(step => step.cmd === "go"), "no narrow local Go step in the cloud");
    assert.ok(selectChecks({ changed: [path], cloud: true }).some(step => step.name === "go vet and test (full suite)" && step.skipped));
  }
});

test("D913: cloud cockpit changes select types, unit tests and the full behaviour WebKit suite", () => {
  for (const path of ["desktop/cockpit/src/a.ts", "desktop/tests/cockpit/browser/a.spec.mjs", "desktop/cockpit/package-lock.json"]) {
    const steps = selectChecks({ changed: [path], cloud: true });
    assert.deepEqual(linuxKeys(steps).filter((key) => key.startsWith("cockpit")), ["cockpit", "cockpit-webkit"], path);
    assert.ok(!steps.some((step) => step.name === "webkit spec" || step.name.startsWith("cockpit unit tests")), path);
  }
});

// The ci-linux.sh sub-commands a file runs, in order.
const cockpitSteps = (text) => [...text.matchAll(/bash desktop\/cockpit\/ci-linux\.sh ([\w-]+)/g)].map((m) => m[1]);

test("D913: preflight and u11-cockpit.yml run the same cockpit command sequence from one script", () => {
  const workflow = read("../../.github/workflows/u11-cockpit.yml");
  const shard = workflow.slice(workflow.indexOf("\n  webkit-shard:\n"), workflow.indexOf("\n  webkit:\n"));
  const linux = read("../ci-ok/linux-ci.sh");
  const keyed = (key) => linux.match(new RegExp(`^  ${key}\\)\\n([\\s\\S]*?)^    ;;`, "m"))[1];
  const sequence = ["deps", "check", "unit", "browser", "webkit"];
  assert.deepEqual(cockpitSteps(shard), sequence);
  assert.deepEqual(cockpitSteps(keyed("cockpit") + keyed("cockpit-webkit")), sequence);
  assert.deepEqual(cockpitSteps(keyed("cockpit-stress")), ["webkit"]);
  // Neither caller repeats a command the script holds.
  const repeated = /npm ci --prefix desktop\/cockpit|npm run check --prefix|npm test --prefix desktop\/cockpit|npm run test:webkit|playwright install|fonts-noto-cjk/;
  assert.doesNotMatch(workflow, repeated);
  assert.doesNotMatch(linux, repeated);
  const script = read("../../desktop/cockpit/ci-linux.sh");
  for (const command of ["npm ci --prefix desktop/cockpit --ignore-scripts", "npm run check --prefix desktop/cockpit",
    "npm test --prefix desktop/cockpit", "npx playwright install --with-deps webkit", "fonts-noto-cjk", "npm run test:webkit --prefix desktop/cockpit"]) {
    assert.ok(script.includes(command), command);
  }
  assert.doesNotMatch(script, /test:rocket|--project=rocket/); // D700: frozen rocket specs never gate preflight
});

test("D913: the cloud cockpit suite applies wherever u11-cockpit.yml runs it", () => {
  const watched = read("../../.github/workflows/u11-cockpit.yml").match(/^ *QUEUE_PATHS: (.+)$/m)[1];
  const samples = watched.replace(/^\^\(|\)$/g, "").split("|").map((p) => p.replace(/\\/g, "").replace(/\$$/, "").replace(/\/$/, "/x"));
  assert.ok(samples.length > 10, watched);
  for (const path of samples) {
    assert.match(path, new RegExp(watched));
    assert.match(path, CLOUD_COCKPIT_PATHS);
  }
  assert.doesNotMatch("docs/x.md", CLOUD_COCKPIT_PATHS);
});

test("D913: a ci.yml change in the cloud runs every command ci.yml calls, plugin and workflow matrices included", () => {
  const called = [...new Set([...read("../../.github/workflows/ci.yml").matchAll(/run: bash scripts\/ci-ok\/linux-ci\.sh ([\w-]+)/g)].map((m) => m[1]))];
  const selected = linuxKeys(selectChecks({ changed: [".github/workflows/ci.yml"], goAvailable: true, cloud: true }))
    .flatMap((key) => (key === "codex-matrix" ? ["codex-tests", "codex-drift"] : [key]));
  assert.deepEqual(called.filter((key) => !selected.includes(key)), []);
});

test("D913: data-only and skill-only changes select their hosted checks in the cloud", () => {
  const keys = (path) => linuxKeys(selectChecks({ changed: [path], goAvailable: true, cloud: true }));
  assert.deepEqual(keys("data/model-identities.json"), ["data"]);
  assert.deepEqual(keys("skills/model-plan/SKILL.md"), ["skill-package", "skill-evals"]);
  assert.deepEqual(keys("skills/model-plan/evals/test_quota.py"), ["skill-package", "skill-evals"]);
  assert.deepEqual(keys("skills/model-plan/cli-pin.json"), ["pin-cli", "skill-package", "skill-evals"]);
  assert.deepEqual(keys("docs/x.md"), []);
});

test("D913: cloud timing stress runs the full Go and WebKit suites with room for five repetitions", () => {
  const steps = selectChecks({ changed: ["cli/internal/quota/a.go", "desktop/cockpit/src/a.ts"], goAvailable: true, stress: true, cloud: true });
  assert.ok(linuxKeys(steps).includes("go-stress ./..."));
  const once = steps.find((c) => c.name === "cockpit full WebKit suite");
  const five = steps.find((c) => c.name === "WebKit timing stress (5 repetitions)");
  assert.ok(five.timeoutMs >= 5 * once.timeoutMs);
});

test("D913: the full scope needs cloud mode; a local run keeps the D891 selection", () => {
  const local = selectChecks({ changed: ["cli/internal/quota/a.go", "desktop/cockpit/web/cockpit.css"], goAvailable: true });
  assert.ok(!linuxKeys(local).some((key) => /^(routes|go-tests|cockpit)/.test(key)));
  assert.ok(local.some((c) => c.name === "go test (changed packages)"));
});

test("D913: only a finally blocked WebKit download counts as the WebKit suite not run", () => {
  const blocked = "Error: Download failed: server returned code 403 body 'request blocked'. URL: https://cdn.playwright.dev/webkit.zip\nFailed to install browsers\nError: Failed to download Webkit 26.0 (playwright build v2203), caused by\n";
  assert.equal(webkitDownloadBlocked({ status: 1, stderr: blocked }), true);
  assert.equal(checkOutcome({}, { status: 1, stderr: blocked }), "unavailable");
  // A first mirror refused and a later one served: what failed afterwards is not the download.
  const mirror = "Error: Download failed: server returned code 403 body 'x'\nWebkit 26.0 downloaded\n";
  assert.equal(webkitDownloadBlocked({ status: 1, stderr: `${mirror}E: Unable to locate package fonts-noto-cjk\n` }), false);
  assert.equal(webkitDownloadBlocked({ status: 1, stderr: "Host system is missing dependencies to run browsers" }), false);
  assert.equal(webkitDownloadBlocked({ status: 1, stderr: blocked, stdout: "  1 failed\n" }), false);
  assert.equal(checkOutcome({}, { status: 1, stdout: "Error: connect ECONNREFUSED 127.0.0.1:4173\n  1 failed\n" }), "failed");
});

// A throwaway repository holding preflight, its gates, the registry and every registered input. `go` is a stand-in that
// passes whichever test is asked for, as the real replay does while another case of the route is left.
function routeRepo(t) {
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
if (a[0] === "test") console.log(JSON.stringify({ Action: "pass", Test: a[a.indexOf("-run") + 1].replace(/[\\\\^$]/g, "") }));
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
  const preflight = (...args) => spawnSync(process.execPath, ["scripts/preflight.mjs", ...args], { cwd: dir, env, encoding: "utf8" });
  return { dir, bin, env, git, preflight };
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

// The route repository plus one changed Go package, with a `go` newer than CI's that logs the toolchain of each call.
function newerGoRepo(t, { fetchFails = false } = {}) {
  const repo = routeRepo(t);
  const { dir, bin, git } = repo;
  const write = (path, text) => { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), text); };
  cpSync(fileURLToPath(new URL("../ci-ok", import.meta.url)), join(dir, "scripts/ci-ok"), { recursive: true });
  write("Makefile", "app-cli-contract-check:\n\tgo run ./contract\n");
  write("cli/internal/demo/a.go", "package demo\n");
  git("add", "-A");
  git("commit", "-qm", "package");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  write("cli/internal/demo/a.go", "package demo\n\nconst A = 1\n");
  git("commit", "-qam", "edit");
  writeFileSync(join(bin, "go"), `#!/usr/bin/env node
const a = process.argv.slice(2);
if (a[0] === "version") { console.log("go version go1.27.5 linux/amd64"); process.exit(0); }
require("node:fs").appendFileSync(${JSON.stringify(join(dir, "go-calls.log"))}, process.env.GOTOOLCHAIN + " " + a.join(" ") + "\\n");
if (${fetchFails}) { console.error("go: download go1.24.13: golang.org/toolchain@v0.0.1: Forbidden"); process.exit(1); }
`);
  return repo;
}

test("preflight --cloud on a newer Go runs its Go checks with CI's toolchain", (t) => {
  const { dir, preflight } = newerGoRepo(t);
  const r = preflight("--cloud");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const calls = readFileSync(join(dir, "go-calls.log"), "utf8").trim().split("\n").map((l) => l.split(" "));
  assert.ok(["run", "test", "vet"].every((command) => calls.some(([, c]) => c === command)), calls.join("\n"));
  assert.deepEqual([...new Set(calls.map(([toolchain]) => toolchain))], [CI_GO_TOOLCHAIN]);
});

test("preflight --cloud writes no stamp when CI's Go cannot be fetched", (t) => {
  const { dir, git, preflight } = newerGoRepo(t, { fetchFails: true });
  const r = preflight("--cloud");
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /UNAVAILABLE  go vet and test \(full suite\)/);
  assert.equal(existsSync(join(dir, ".git/preflight", `${git("rev-parse", "HEAD").trim()}.ok`)), false);
});

test("D913: preflight --cloud runs the full Go suite that a local run leaves to CI", (t) => {
  const { dir, preflight } = newerGoRepo(t);
  const commands = (...args) => {
    rmSync(join(dir, "go-calls.log"), { force: true });
    const r = preflight(...args);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    return readFileSync(join(dir, "go-calls.log"), "utf8").trim().split("\n").map((l) => l.split(" ").slice(1).join(" "));
  };
  const local = commands();
  assert.ok(local.includes("vet ./internal/demo"), local.join("\n"));
  assert.ok(!local.includes("test ./..."));
  const cloud = commands("--cloud");
  assert.ok(cloud.includes("vet ./...") && cloud.includes("test ./..."), cloud.join("\n"));
});

// A cockpit edit under --cloud with stand-ins: `npm exec ... -- cmd` runs cmd, and linux-ci.sh is the given case body.
function cloudCockpitRepo(t, cases) {
  const repo = routeRepo(t);
  const { dir, bin, git } = repo;
  const write = (path, text, mode) => { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), text, { mode }); };
  writeFileSync(join(bin, "npm"), `#!/usr/bin/env node
const a = process.argv.slice(2), i = a.indexOf("--");
process.exit(require("node:child_process").spawnSync(a[i + 1], a.slice(i + 2), { stdio: "inherit" }).status);
`, { mode: 0o755 });
  write("scripts/ci-ok/linux-ci.sh", `case $1 in\n${cases}\nesac\n`);
  write(".gitignore", "node_modules/\n");
  write("desktop/cockpit/web/a.css", "a {}\n");
  git("add", "-A");
  git("commit", "-qm", "cockpit");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  write("desktop/cockpit/web/a.css", "b {}\n");
  git("commit", "-qam", "edit");
  const stamp = () => join(dir, ".git/preflight", `${git("rev-parse", "HEAD").trim()}.ok`);
  return { ...repo, write, stamp };
}

test("D913: a blocked WebKit download still stamps, named as not run, and the user's modules survive", (t) => {
  const { dir, write, stamp, preflight } = cloudCockpitRepo(t, `  cockpit) rm -rf desktop/cockpit/node_modules/typescript ;;
  cockpit-webkit) echo "Error: Download failed: server returned code 403 body 'request blocked'" >&2; echo "Error: Failed to download Webkit 26.0" >&2; exit 1 ;;`);
  write("desktop/cockpit/node_modules/typescript/keep", "mine\n");
  const r = preflight("--cloud", "--stress");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /UNAVAILABLE  cockpit full WebKit suite: .*WebKit not run, hosted CI runs it/);
  assert.match(r.stdout, /UNAVAILABLE  WebKit timing stress \(5 repetitions\): WebKit not run, hosted CI runs it/);
  assert.match(r.stdout.trim().split("\n").at(-1), /WebKit not run, hosted CI runs it/);
  assert.doesNotMatch(r.stdout, /PASS  cockpit full WebKit suite:|all \d+ check\(s\) passed/);
  assert.match(readFileSync(stamp(), "utf8"), /^unavailable: WebKit not run, hosted CI runs it$/m);
  assert.equal(existsSync(join(dir, "desktop/cockpit/node_modules/typescript/keep")), true);
});

test("D913: a WebKit suite that could not run for another reason leaves no stamp", (t) => {
  const { stamp, preflight } = cloudCockpitRepo(t, `  cockpit-webkit) echo "Host system is missing dependencies to run browsers" >&2; exit 1 ;;`);
  const r = preflight("--cloud");
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /UNAVAILABLE  cockpit full WebKit suite:/);
  assert.equal(existsSync(stamp()), false);
});

test("D913: a required cloud suite that did not run leaves no stamp", (t) => {
  // No Go toolchain at all.
  const go = newerGoRepo(t);
  writeFileSync(join(go.bin, "go"), "#!/usr/bin/env node\nprocess.exit(127);\n");
  const r = go.preflight("--cloud");
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /UNAVAILABLE  go vet and test \(full suite\): go is not on PATH/);
  assert.doesNotMatch(r.stdout, /all \d+ check\(s\) passed/);
  assert.equal(existsSync(join(go.dir, ".git/preflight", `${go.git("rev-parse", "HEAD").trim()}.ok`)), false);
  // A plugin matrix or a data check whose download fails blocks too.
  const { write, git, stamp, preflight } = cloudCockpitRepo(t, `  data) echo "npm error code E403" >&2; exit 1 ;;`);
  write("data/x.json", "{}\n");
  git("add", "-A");
  git("commit", "-qm", "data");
  const blocked = preflight("--cloud");
  assert.equal(blocked.status, 1, blocked.stdout + blocked.stderr);
  assert.match(blocked.stdout, /UNAVAILABLE  data:/);
  assert.equal(existsSync(stamp()), false);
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
