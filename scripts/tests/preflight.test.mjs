// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { createServer, connect } from "node:net";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runStep, watchTestProgress, readerResults, READER_TESTS, ROUTE_CAP, localRouteContracts, GO_TEST_FLAGS, WEBKIT_CAP, NOTICE_INPUTS, NOTICE_GO_FAILURE, stepSkip, prBodyFile, prFormatReport, freePort, goAffectedDirs, goPackageLines, importedPaths, relatedWebkitSpecs, runGrouped, selectChecks, teProtoDiffMode, withSnapshot, runBodyCheck } from "../preflight.mjs";
import { liveStateViolations } from "../test-live-state-lint.mjs";
import { routeContracts } from "../merge-gates/route-contracts.mjs";
import { copyTest, roots } from "../desktop-surface-copy.mjs";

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

test("cockpit changes run the language audit and then every other unit test once", () => {
  const cockpitTests = [A, "desktop/tests/cockpit/unit/other.test.mjs", "desktop/tests/cockpit/unit/calendar.test.mjs"];
  const c = selectChecks({ changed: ["desktop/cockpit/study/calendar.js"], cockpitTests });
  const audit = c.findIndex((x) => x.name === "cockpit language audit");
  assert.deepEqual(c[audit].args, ["--test", A]);
  assert.deepEqual(c[audit + 1].args, ["--test", cockpitTests[2], cockpitTests[1]]);
  assert.ok(!names(selectChecks({ changed: ["README.md"], cockpitTests })).includes("cockpit language audit"));
});

test("a changed cockpit unit test runs itself", () => {
  const t = "desktop/tests/cockpit/unit/d1.test.mjs";
  const c = selectChecks({ changed: [t], cockpitTests: [t] });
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

test("compiled imports map back to TypeScript and side-effect imports count", () => {
  const p = "desktop/tests/cockpit/unit/x.test.mjs";
  const found = importedPaths(p, "import {currentWindow} from '../../../cockpit/.tmp/compiled/src/prototype-data-adapter.js';\nimport '../../../cockpit/study/rocket-r1/strings/mfd.js';");
  assert.ok(found.includes("desktop/cockpit/src/prototype-data-adapter.ts"));
  assert.ok(found.includes("desktop/cockpit/study/rocket-r1/strings/mfd.js"));
});

test("a change under desktop/cockpit/src runs the whole unit suite, not only the tests that import it", () => {
  const U = "desktop/tests/cockpit/unit/";
  const cockpitTests = [`${U}window-freshness.test.mjs`, `${U}unrelated.test.mjs`, `${U}lcd-tap-no-trial.test.mjs`, A];
  const c = selectChecks({ changed: ["desktop/cockpit/src/prototype-data-adapter.ts"], cockpitTests });
  // bundle.test.mjs-style guards read every source file and import nothing: only the whole suite sees them.
  const args = c.find((x) => x.name.startsWith("cockpit unit tests")).args.slice(1);
  assert.deepEqual(args, [`${U}lcd-tap-no-trial.test.mjs`, `${U}unrelated.test.mjs`, `${U}window-freshness.test.mjs`]);
  assert.ok(!args.includes(A), "the language audit already has its own step");
});

test("selected cockpit tests are preceded by a clean rebuild from this commit's TypeScript", () => {
  const c = selectChecks({ changed: ["desktop/cockpit/src/x.ts"] });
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
  assert.deepEqual(c.filter((x) => x.name.startsWith("go test")).map((x) => x.args.at(-1)), ["./internal/other", "./internal/user"]);
  const only = selectChecks({ changed: ["cli/internal/old/a.go"], goAvailable: true, goExistingDirs: new Set(), goImporters: {} });
  assert.equal(only.find((x) => x.name === "go").kind, "note");
});

test("go test runs -short with a per-package timeout and a long step cap", () => {
  const c = selectChecks({ changed: ["cli/internal/quota/a.go"], goAvailable: true });
  const t = c.find((x) => x.name.startsWith("go test"));
  assert.deepEqual(t.args, ["test", ...GO_TEST_FLAGS, "-json", "./internal/quota"]);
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

test("the quota package reports named failures even before the JSON log tail", () => {
  const out = [
    { Action: "fail", Test: "TestReadAgainKimiKey/the_network_returns" },
    { Action: "fail", Test: "TestReadAgainKimiKey" },
    ...Array(45).fill({ Action: "pass", Test: "TestOther" }),
    { Action: "fail", Package: "quota" },
  ].map((event) => JSON.stringify(event)).join("\n");
  assert.deepEqual(goPackageLines(out, true), [
    "--- FAIL: TestReadAgainKimiKey/the_network_returns",
    "--- FAIL: TestReadAgainKimiKey",
  ]);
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

const scriptRuns = (changed, scriptTests, repoChecks) => selectChecks({ changed, scriptTests, repoChecks })
  .filter((c) => c.name === "script tests for changed files" || c.name === "GUI map tests").flatMap((c) => c.args.slice(1));

test("#4011: each copy root selects the test in preflight and in the PR checks step", () => {
  const workflow = workflowText("repo-checks.yml");
  const step = workflow.match(/- name: "source-policy: desktop surface copy \(#4011\)"\n(.*?)(?=\n      - name:)/s)[1];
  assert.match(step, /if: \$\{\{ !cancelled\(\) && steps.proof.outputs.reuse != 'true' \}\}/);
  const run = step.split("run: |\n")[1];
  const scripts = { [copyTest]: readFileSync(copyTest, "utf8") };
  for (const root of roots) {
    assert.deepEqual(scriptRuns([root + "/nested/新 file.txt"], scripts, workflow), [copyTest], root);
  }
  for (const [file, expected] of [
    ["cli/internal/surfaces/surfaces.go", [copyTest]],
    ["desktop/tests/shared/states/glance.json", [copyTest]],
    ["cli-old/internal/surfaces/words.go", []],
  ]) {
    assert.deepEqual(scriptRuns([file], scripts, workflow), expected, file);
    // Supply a single-path Git diff to the shipped shell step and trace its test command.
    const result = spawnSync("bash", ["-x", "-c", 'git() { printf "%s\\0" "$changed"; }\n' + run], {
      env: { ...process.env, GITHUB_EVENT_NAME: "pull_request", changed: file }, encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr.includes("node --test " + copyTest), expected.length === 1, file);
  }
});

test("#3450: a script test the checks job runs in full is left out, an uncovered one stays, and a removed one comes back", () => {
  const M = "scripts/tests/merge-gates.test.mjs", G = "scripts/tests/gui-test-map.test.mjs", R = "scripts/tests/route-contracts.test.mjs";
  const scriptTests = { [M]: "rules.mjs gui-test-map", [G]: "rules.mjs", [R]: "rules.mjs" };
  const real = readFileSync(new URL("../../.github/workflows/repo-checks.yml", import.meta.url), "utf8");
  const changed = ["scripts/merge-gates/rules.mjs"];
  assert.deepEqual(scriptRuns(changed, scriptTests, real), [R]);
  const removed = real.replace(`run: node --test ${M}\n`, "run: true\n");
  assert.notEqual(removed, real);
  assert.deepEqual(scriptRuns(changed, scriptTests, removed), [M, R]);
  // No process file changed: the steps that ask for one do not run, so their tests stay; the other covered one is left out.
  assert.deepEqual(scriptRuns(["desktop/native/Sources/A/b.swift"], scriptTests, real), [M]);
});

test("#3450: conditional, partial or unreadable coverage keeps the script test here", () => {
  const A1 = "scripts/tests/a.test.mjs", scriptTests = { [A1]: "x.mjs" };
  const job = (step) => `jobs:\n  checks:\n    steps:\n      - name: a\n${step}\n  other:\n    steps:\n      - run: node --test ${A1}\n`;
  const runs = (step) => scriptRuns(["scripts/x.mjs"], scriptTests, job(step));
  assert.deepEqual(runs(`        run: node --test ${A1}`), []);
  assert.deepEqual(runs(`        run: |\n          set -eu\n          node --test ${A1}`), []);
  for (const step of [
    "        run: true",
    `        if: \${{ !cancelled() && github.event_name == 'pull_request' }}\n        run: node --test ${A1}`,
    `        if: \${{ steps.scope.outputs.process-tests != 'false' }}\n        run: node --test ${A1}`, // no scope pattern to read
    `        continue-on-error: true\n        run: node --test ${A1}`,
    `        run: "node --test --test-name-pattern='^a' ${A1}"`,
    `        run: node --test ${A1} || true`,
    `        run: |\n          if false; then\n            node --test ${A1}\n          fi`,
  ]) assert.deepEqual(runs(step), [A1], step);
});

// #2872: the cheap repository checks. Each must run the command the named workflow runs, picked by its inputs alone.
const workflowText = (name) => readFileSync(new URL(`../../.github/workflows/${name}`, import.meta.url), "utf8");
const step = (name, changed, options = {}) => selectChecks({ changed: [changed], goAvailable: true, ...options }).find((x) => x.name === name);
const selectsOnly = (name, inputs, others) => {
  for (const f of inputs) assert.equal(step(name, f)?.kind, "run", `${f} selects ${name}`);
  for (const f of others) assert.equal(step(name, f), undefined, `${f} does not select ${name}`);
};
const skipped = (name, changed, options, why) => {
  const c = step(name, changed, options);
  assert.deepEqual([c.kind, c.skipped], ["note", true], `${name} is a recorded SKIP`);
  assert.match(c.note, why);
};

test("#3476: provider literals run once against the merge base, including for Go-only changes", () => {
  const name = "provider literal inventory";
  const provider = "desktop/tests/cockpit/unit/provider-literal-baseline.test.mjs";
  selectsOnly(name, ["desktop/cockpit/src/members.ts", "desktop/native/Sources/A/b.swift", "cli/internal/quota/a.go", "cli/cmd/provider-inventory/main.go",
    "cli/go.mod", provider, "desktop/tests/cockpit/unit/provider-id-inventory.json", ".github/workflows/repo-checks.yml"],
  ["README.md", "cli/cmd/modelplan/main.go", "cli/internal/quota/testdata/replay/a.json", "desktop/cockpit/web/cockpit.css", "desktop/native/README.md"]);
  const c = step(name, "cli/internal/quota/a.go", { base: "abc123" });
  assert.deepEqual([c.cmd, ...c.args], ["node", provider, "--check-inventory"]);
  assert.deepEqual(c.env, { PROVIDER_LITERAL_BASE: "abc123" });
  const workflow = workflowText("repo-checks.yml");
  assert.doesNotMatch(workflow, /provider-literal-baseline|--check-inventory/);
  const suite = workflow.split(/^ {6}- /m).find((part) => part.includes("npm test --prefix desktop/cockpit"));
  assert.match(suite, /PROVIDER_LITERAL_BASE: .*HEAD\^1/);
  assert.match(suite, /PROVIDER_LITERAL_CHECK_INVENTORY: '1'/);
  for (const file of [provider, "desktop/native/Sources/A/b.swift", "schema/example.json"]) {
    const checks = selectChecks({ changed: [file], cockpitTests: [A, provider], goAvailable: true, base: "abc123" });
    const runs = checks.filter((check) => check.args?.includes(provider));
    assert.deepEqual(names(runs), ["cockpit unit tests (whole suite)"]);
    assert.deepEqual(runs[0].env, { TZ: "UTC", PROVIDER_LITERAL_BASE: "abc123", PROVIDER_LITERAL_CHECK_INVENTORY: "1" });
  }
  skipped(name, "cli/internal/quota/a.go", { goAvailable: false }, /go, which is not on PATH/);
});

test("#3314: Swift sources run the Swift-chosen texts check against the merge base, with the body draft", () => {
  const name = "Swift-chosen texts";
  selectsOnly(name, ["desktop/native/Sources/A/b.swift", "scripts/swift-texts.mjs", ".github/workflows/repo-checks.yml"],
    ["README.md", "desktop/native/README.md", "desktop/cockpit/src/members.ts", "cli/internal/quota/a.go"]);
  const c = step(name, "desktop/native/Sources/A/b.swift", { base: "abc123", bodyFile: "/tmp/body.md", goAvailable: false });
  assert.deepEqual([c.cmd, ...c.args], ["node", "scripts/swift-texts.mjs"]);
  assert.deepEqual(c.env, { SWIFT_TEXTS_BASE: "abc123", SWIFT_TEXTS_BODY_FILE: "/tmp/body.md" });
  assert.deepEqual(step(name, "desktop/native/Sources/A/b.swift", { base: "abc123" }).env, { SWIFT_TEXTS_BASE: "abc123" });
  assert.ok(workflowText("repo-checks.yml").includes(`${c.args.join(" ")} "$event"`), "repo-checks.yml runs the same script");
});

test("#2872: native test sources and the partition manifest run the partition check", () => {
  const name = "native test partition";
  selectsOnly(name, ["desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/XTests.swift",
    "desktop/native/tools/ci/gui-left-out.json", "desktop/native/tools/ci/gui-unstable.json",
    "desktop/native/tools/ci/native-test-partition.json", "desktop/native/tools/ci/native_test_partition.py", "desktop/tests/cockpit/rocket-frozen.json"],
  ["README.md", "desktop/native/README.md", "desktop/native/tools/ci/gui-test-map.json", "desktop/cockpit/src/members.ts"]);
  const c = step(name, "desktop/native/tools/ci/native-test-partition.json");
  assert.ok(workflowText("desktop.yml").includes([c.cmd, ...c.args].join(" ")), "desktop.yml runs the same command");
  skipped(name, "desktop/native/tools/ci/native-test-partition.json", { pythonAvailable: false }, /needs python3/);
});

test("#3670: changing only the beta install guide runs the workflow policy tests", () => {
  selectsOnly("workflow policy tests", ["docs/install-beta.md"], ["docs/install-beta.md.bak"]);
});

test("#2872: workflow and policy changes run the workflow policy tests; without PyYAML they are a recorded skip", () => {
  const name = "workflow policy tests";
  selectsOnly(name, [".github/workflows/ci.yml", ".github/actions/train-mac/x/action.yml", "scripts/workflow-policy.mjs", "scripts/step-timeout-baseline.json", "scripts/train/train.mjs"],
    ["README.md", ".github/PULL_REQUEST_TEMPLATE.md", "scripts/changelog.mjs"]);
  const c = step(name, ".github/workflows/ci.yml");
  assert.deepEqual(c.env, { MODELPLAN_REQUIRE_YAML: "1" });
  assert.ok(workflowText("repo-checks.yml").includes([c.cmd, ...c.args].join(" ")), "repo-checks.yml runs the same command");
  skipped(name, ".github/workflows/ci.yml", { yamlAvailable: false }, /PyYAML/);
});

test("#2872: native and cockpit source strings run the label rules", () => {
  const name = "label rules";
  selectsOnly(name, ["desktop/native/Sources/A/b.swift", "desktop/cockpit/src/strings/te/common.ts", "scripts/tests/lbl-coverage.test.mjs"],
    ["README.md", "desktop/cockpit/web/cockpit.css", "cli/internal/quota/a.go"]);
  const c = step(name, "desktop/native/Sources/A/b.swift");
  assert.ok(workflowText("ci.yml").includes([c.cmd, ...c.args].join(" ")), "ci.yml runs the same command");
});

test("#2872: a script test with its own step runs once, and never through another selection without its tool", () => {
  const W = "scripts/tests/workflow-policy.test.mjs", L = "scripts/tests/lbl-coverage.test.mjs";
  const scriptTests = { [W]: "reads gui-test-map.json and x.mjs", [L]: "reads x.mjs", "scripts/tests/a.test.mjs": "reads x.mjs" };
  const runs = (c, file) => c.filter((x) => x.args?.includes(file)).map((x) => x.name);
  for (const changed of [["scripts/x.mjs"], ["desktop/native/Sources/A/b.swift"], ["scripts/x.mjs", ".github/workflows/ci.yml", "desktop/native/Sources/A/b.swift"]]) {
    assert.deepEqual(runs(selectChecks({ changed, scriptTests }), W), ["workflow policy tests"], changed.join());
    assert.deepEqual(runs(selectChecks({ changed, scriptTests }), L), ["label rules"], changed.join());
    assert.deepEqual(runs(selectChecks({ changed, scriptTests, yamlAvailable: false }), W), [], changed.join());
  }
});

test("#2933: repo checks runs the whole cockpit unit suite, once, and preflight runs it for any desktop/, schema/ or testdata/ change", () => {
  assert.match(workflowText("repo-checks.yml"), /npm test --prefix desktop\/cockpit$/m);
  assert.doesNotMatch(workflowText("u11-cockpit.yml"), /npm test --prefix desktop\/cockpit/);
  const cockpitTests = [A, "desktop/tests/cockpit/unit/d516-glossary.test.mjs", "desktop/tests/cockpit/unit/calendar.test.mjs"];
  for (const f of ["desktop/native/Sources/A/b.swift", "desktop/shared/te/params/params.json", "schema/app-cli/x.json", "testdata/x/y.json"]) {
    const c = selectChecks({ changed: [f], cockpitTests, cockpitDepsInstalled: false, base: "abc123" });
    assert.deepEqual(names(c).filter((n) => n.startsWith("cockpit")),
      ["cockpit dependencies", "cockpit wire check", "cockpit livery check", "cockpit compile", "cockpit language audit", "cockpit unit tests (whole suite)"], f);
    assert.deepEqual(c.find((x) => x.name === "cockpit unit tests (whole suite)").args, ["--test", cockpitTests[2], cockpitTests[1]], f);
    assert.equal(c.find((x) => x.name === "cockpit unit tests (whole suite)").env.PROVIDER_LITERAL_BASE, "abc123");
  }
  for (const f of ["cli/cmd/modelplan/main.go", "cli/internal/rows/testdata/x.json", "docs/desktop/x.md"]) {
    assert.ok(!names(selectChecks({ changed: [f], cockpitTests })).includes("cockpit compile"), f);
  }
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

test("the watchdog extends only for completed Node test results, including split TAP lines", () => {
  let refreshes = 0;
  const progress = watchTestProgress({ refresh: () => refreshes++ });
  progress("TAP version 13\n# Subtest: first\no");
  assert.equal(refreshes, 0);
  progress("k 1 - first\n# Subtest: second\n");
  assert.equal(refreshes, 1);
  progress("not ok 2 - second\n");
  assert.equal(refreshes, 2);
  progress("# pass 1\n# fail 1\n");
  assert.equal(refreshes, 2);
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

test("pr-format: a captured native surface needs a Design-captures line, or Visual-change: none", () => {
  const paths = ["desktop/native/ModelPlanTEShell/Sources/ModelPlanTEShell/TEShellView.swift"];
  assert.match(prFormatReport("## What\nrestyle", paths).fails.join("\n"), /Design-captures: <id>.*2487-te-deck/);
  assert.deepEqual(prFormatReport("Design-captures: 2487-te-deck", paths).fails, []);
  assert.deepEqual(prFormatReport("Visual-change: none", paths).fails, []);
  const draftless = prFormatReport(null, paths);
  assert.deepEqual(draftless.fails, []);
  assert.match(draftless.needs.join("\n"), /Design-captures:/);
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

// A throwaway repository holding preflight, its gates, the registry and every registered input. `go` is a stand-in that
// passes whichever test is asked for, as the real replay does while another case of the route is left.
function routeRepo(t) {
  const dir = mkdtempSync(join(tmpdir(), "preflight-inputs-"));
  const bin = mkdtempSync(join(tmpdir(), "fakego-"));
  t.after(() => { for (const d of [dir, bin]) rmSync(d, { recursive: true, force: true }); });
  const source = fileURLToPath(new URL("../../", import.meta.url));
  const copy = (path) => { mkdirSync(dirname(join(dir, path)), { recursive: true }); cpSync(join(source, path), join(dir, path), { recursive: true }); };
  copy("scripts/controller-size.mjs");
  for (const path of ["scripts/preflight.mjs", "scripts/desktop-surface-copy.mjs", "scripts/approved-target.mjs", "scripts/design-captures-plan.mjs", "desktop/native/tools/ci/design-captures.d", "scripts/merge-gates", "scripts/ci-ok", "cli/internal/quota/routes.registry.json", "cli/go.mod",
    ...new Set(routeContracts.flatMap(({ inputs }) => inputs))]) copy(path);
  for (const stub of ["scripts/check-source-policy.mjs", "scripts/changelog.mjs", "scripts/third-party-notices.py"]) writeFileSync(join(dir, stub), "");
  writeFileSync(join(bin, "go"), `#!/usr/bin/env node
const a = process.argv.slice(2);
if (a[0] === "test") console.log(JSON.stringify({ Action: "pass", Test: a[a.indexOf("-run") + 1].replace(/[\\\\^$]/g, "") }));
`);
  chmodSync(join(bin, "go"), 0o755);
  const env = { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}` };
  delete env.PR_BODY_FILE;
  delete env.NODE_TEST_CONTEXT;
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
  git("init", "-q");
  git("add", "-A");
  git("commit", "-qm", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  const preflight = (overrides = {}) => spawnSync(process.execPath, ["scripts/preflight.mjs"], { cwd: dir, env: { ...env, ...overrides }, encoding: "utf8" });
  return { dir, git, preflight, bin };
}

function draftRepo(t) {
  const { dir, git, preflight } = routeRepo(t);
  writeFileSync(join(dir, "scripts/check-pr-body.mjs"), "");
  git("add", "scripts/check-pr-body.mjs");
  git("commit", "-qm", "body gate");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  const body = join(dir, ".git/PR_BODY.md");
  return { body, git, preflight };
}

test("#4216: preflight rejects an unknown capture in the actual draft even without a surface change", (t) => {
  const { body, git, preflight } = draftRepo(t);
  writeFileSync(body, "Visual-change: none\nDesign-captures: 2487-te-deck, unknown-scene");
  const result = preflight({ PR_BODY_FILE: body });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /FAIL  pr-format: Unknown design-capture scenario "unknown-scene"/);
  assert.ok(!existsSync(join(dirname(body), "preflight", git("rev-parse", "HEAD").trim() + ".ok")));
  writeFileSync(body, "Design-captures: 2487-te-deck\nDesign-captures: ");
  const empty = preflight({ PR_BODY_FILE: body });
  assert.equal(empty.status, 1, empty.stdout + empty.stderr);
  assert.match(empty.stdout, /FAIL  pr-format: The Design-captures line lists no scenario/);
});

test("a PR body on main gets a separate snapshot of the same commit", (t) => {
  const { body, git, preflight } = draftRepo(t);
  writeFileSync(body, "Part of #3397, left: historical replays");
  const result = preflight({ PR_BODY_FILE: body });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /PASS  pr body:/);
  assert.ok(!git("worktree", "list").includes("/preflight/snap-"));
});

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

test("changed Deck pages select their browser state specs without direct imports", () => {
  const spec = `${B}te-glance-states.spec.mjs`;
  const c = selectChecks({ changed: ["desktop/cockpit/src/skins/te/glance.ts"], browserSpecs: { [spec]: "renders Glance" } });
  assert.deepEqual(webkitArgs(c), ["browser/te-glance-states\\.spec\\.mjs$"]);
});

test("a quota change selects the state table among changed specs and builds once", () => {
  const state = `${B}quota-states.spec.mjs`;
  const changed = ["desktop/cockpit/src/strings/te/quota.ts", ...Object.keys(specs)];
  const c = selectChecks({ changed, browserSpecs: { ...specs, [state]: "renders the Deck" } });
  assert.ok(webkitArgs(c).includes("browser/quota-states\\.spec\\.mjs$"));
  assert.equal(webkitArgs(c).length, WEBKIT_CAP);
  assert.equal(names(c).filter((n) => n === "cockpit official build").length, 1);
  assert.ok(!names(c).includes("cockpit compile") && !names(c).includes("cockpit wire check"));
  assert.ok(names(c).indexOf("cockpit official build") < names(c).indexOf("cockpit language audit"));
});

test("reader changes verify both files in one quota package run", () => {
  for (const dir of ["quota", "readers"]) {
    const checks = selectChecks({ changed: [`cli/internal/${dir}/reader.go`], goAvailable: true });
    const runs = checks.filter((c) => c.args?.at(-1) === "./internal/quota" && c.args[0] === "test");
    assert.equal(runs.length, 1);
    assert.ok(runs[0].reader && runs[0].args.includes("-json"));
    assert.equal(runs[0].env.GOFLAGS, "");
  }
  const sources = {
    [READER_TESTS[0]]: "func TestTable(t *testing.T) {}",
    [READER_TESTS[1]]: "func TestRule(t *testing.T) {}",
  };
  const event = (Test, Action = "pass") => JSON.stringify({ Test, Action });
  const output = [event("TestTable"), event("TestRule", "skip")].join("\n");
  assert.deepEqual(readerResults(output, sources).map((r) => r.passed), [true, false]);
  assert.ok(readerResults(output + "\n" + event("TestRule"), sources).every((r) => r.passed));
  assert.ok(!readerResults(output, {})[0].passed);
});

for (const mode of ["incomplete", "timeout", "missing tool"]) {
  test(`a previously passing head loses its stamp on ${mode}`, (t) => {
    const { dir, git, preflight, bin } = routeRepo(t);
    const path = join(dir, "scripts/preflight.mjs");
    if (mode === "incomplete") {
      writeFileSync(join(dir, "scripts", "passing.test.mjs"), "import test from 'node:test'; test('passes', () => {});");
      writeFileSync(join(dir, "scripts", "probe.test.mjs"), "import test from 'node:test'; test.skip('probe', () => {});");
    }
    // Shorten the existing per-process timeout only in the disposable checkout.
    if (mode === "timeout") writeFileSync(path, readFileSync(path, "utf8").replace("cmd: \"go\", args: [\"vet\"", "cmd: \"go\", timeoutMs: 1000, args: [\"vet\""));
    writeFileSync(join(dir, "cli", "probe.go"), "package probe\n");
    git("add", "-A");
    git("commit", "-qm", "probe");
    const stamp = join(dir, ".git", "preflight", git("rev-parse", "HEAD").trim() + ".ok");
    if (mode === "incomplete") {
      // An earlier successful run of the same HEAD must not survive an empty result.
      mkdirSync(dirname(stamp), { recursive: true });
      writeFileSync(stamp, "preflight v1\n");
    } else {
      const first = preflight();
      assert.equal(first.status, 0, first.stdout + first.stderr);
      assert.ok(existsSync(stamp));
    }
    if (mode === "missing tool") {
      writeFileSync(join(bin, "go"), "#!/usr/bin/env node\nprocess.exit(1);\n");
    } else if (mode === "timeout") {
      writeFileSync(join(bin, "go"), "#!/usr/bin/env node\nif (process.argv[2] === 'vet') setInterval(() => {}, 1000);\n");
    }
    const result = preflight();
    assert.notEqual(result.status, 0);
    assert.match(result.stdout + result.stderr, /timed out|go is not on PATH|no passing tests reported/);
    assert.ok(!existsSync(stamp));
  });
}

test("a malformed registry invalidates the stamp before gate imports", (t) => {
  const { dir, git, preflight } = routeRepo(t);
  const stamp = join(dir, ".git", "preflight", git("rev-parse", "HEAD").trim() + ".ok");
  const first = preflight();
  assert.equal(first.status, 0, first.stdout + first.stderr);
  assert.ok(existsSync(stamp));
  writeFileSync(join(dir, "cli/internal/quota/routes.registry.json"), "{");
  const result = preflight();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /routes.registry.json/);
  assert.ok(!existsSync(stamp));
});

test("a missing jq refuses the stamp even when the capture file has passing tests", (t) => {
  const { dir, git, preflight, bin } = routeRepo(t);
  const file = "scripts/tests/design-captures-plan.test.mjs";
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  // Exercise the shipped test and its actual integration skips in a disposable checkout.
  symlinkSync(fileURLToPath(new URL("./design-captures-plan.test.mjs", import.meta.url)), join(dir, file));
  git("add", file);
  git("commit", "-qm", "capture checks");
  const stamp = join(dir, ".git", "preflight", git("rev-parse", "HEAD").trim() + ".ok");
  writeFileSync(join(bin, "jq"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const result = preflight();
  assert.notEqual(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /design-captures-plan\.test\.mjs: skipped tests/);
  assert.match(result.stdout, /# pass [1-9]/);
  assert.match(result.stdout, /# skipped [1-9]/);
  assert.ok(!existsSync(stamp));
});

test("the quota reader step runs nested cases despite an inherited Go skip filter", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "reader-filter-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const quota = join(dir, "cli/internal/quota");
  mkdirSync(quota, { recursive: true });
  writeFileSync(join(dir, "cli/go.mod"), "module example.test/fixture\n\ngo 1.20\n");
  writeFileSync(join(quota, "reader.go"), "package quota\n");
  writeFileSync(join(quota, READER_TESTS[0]), `package quota
import "testing"
func TestTable(t *testing.T) {}
`);
  writeFileSync(join(quota, READER_TESTS[1]), `package quota
import "testing"
func TestReadAgainKimiKey(t *testing.T) {
  t.Run("refresh", func(t *testing.T) {})
}
`);
  const checks = selectChecks({ changed: ["cli/internal/quota/reader.go"], goAvailable: true });
  const step = checks.find((c) => c.reader);
  const result = await runStep(dir, step, { ...process.env, GOWORK: "off", GOFLAGS: "-skip=^TestReadAgainKimiKey$/.*" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /"Action":"pass".*"Test":"TestReadAgainKimiKey\/refresh"/);
});

const quotaRenderer = "desktop/cockpit/src/skins/te/quota-home-usage.ts";
function quotaStep() {
  const spec = `${B}quota-states.spec.mjs`;
  const checks = selectChecks({ changed: [quotaRenderer], browserSpecs: { [spec]: "clicks the Usage button" } });
  assert.deepEqual(webkitArgs(checks), ["browser/quota-states\\.spec\\.mjs$"]);
  return checks.find((c) => c.name === "webkit spec");
}

test("a renderer-only change selects the quota state spec and serves the snapshot bundle", async (t) => {
  const step = quotaStep();
  const dir = mkdtempSync(join(tmpdir(), "preflight-browser-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const old = join(dir, "old");
  const official = join(dir, "desktop/cockpit/.tmp/official");
  for (const root of [old, official]) mkdirSync(root, { recursive: true });
  writeFileSync(join(old, "index.html"), '<button data-act="page1">Usage</button>');
  writeFileSync(join(official, "index.html"), '<button disabled data-act="page1">Usage</button>');
  const cli = join(dir, step.cwd, step.args[0]);
  mkdirSync(dirname(cli), { recursive: true });
  writeFileSync(cli, `
    const { spawn } = require("node:child_process");
    const server = spawn(process.execPath, [${JSON.stringify(SERVE)}], { stdio: "inherit" });
    (async () => {
      try {
        const url = "http://127.0.0.1:" + process.env.COCKPIT_TEST_PORT;
        for (let i = 0; i < 100; i++) {
          const response = await fetch(url).catch(() => null);
          if (!response) { await new Promise(r => setTimeout(r, 25)); continue; }
          const text = await response.text();
          if (text.includes("disabled")) throw Error("Usage button disabled");
          return;
        }
        throw Error("server unavailable");
      } finally { server.kill(); }
    })().catch(e => { console.error(e.message); process.exitCode = 1; });
  `);
  const result = await runStep(dir, step, { ...process.env, COCKPIT_TEST_ROOT: old });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Usage button disabled/);
});

test("the Playwright watchdog follows completed tests and kills a stalled group", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "preflight-playwright-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const step = quotaStep();
  const cli = join(dir, step.cwd, step.args[0]);
  mkdirSync(dirname(cli), { recursive: true });
  writeFileSync(cli, `
    let count = 0;
    const timer = setInterval(() => {
      if (count === 5) {
        if (!process.env.STALL) clearInterval(timer);
        else console.log("  6 running");
        return;
      }
      console.log("  ✓  " + (++count) + " [behaviour] › fixture (400ms)");
    }, 400);
  `);
  step.timeoutMs = 1800;
  const pass = await runStep(dir, step);
  assert.equal(pass.status, 0, pass.stdout + pass.stderr);
  assert.match(pass.stdout, /✓  5/);
  const stalled = await runStep(dir, step, { ...process.env, STALL: "1" });
  assert.equal(stalled.timedOut, true);
  assert.match(stalled.stdout, /✓  5/);
  assert.equal(stalled.status, null);
});

// Exercise the real CLI and stamp in a small checkout, without a compiler or browser.
function cockpitRepo(t) {
  const repo = routeRepo(t);
  const { dir, git, bin } = repo;
  const write = (file, text) => {
    const path = join(dir, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  };
  writeFileSync(join(bin, "npm"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  for (const file of ["generate-wire.mjs", "sync-livery.mjs", "node_modules/typescript/bin/tsc"]) write("desktop/cockpit/" + file, "");
  write("desktop/tests/cockpit/unit/host-strings.test.mjs", "import test from 'node:test'; test('audit', () => {});");
  git("add", "-f", "desktop");
  git("commit", "-qm", "cockpit fixture");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  return { ...repo, write };
}

test("#4504: preflight refuses both faults before a push and records an offline issue check", (t) => {
  const { dir, git, write, preflight } = cockpitRepo(t);
  const folder = "desktop/native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration";
  const host = folder + "/StaticDockPreviewHost.swift";
  const engine = folder + "/EngineDockMenuApplication.swift";
  const table = "desktop/tests/shared/states/quota.json";
  const commit = (message) => {
    git("add", "-f", "desktop", "scripts");
    git("commit", "-qm", message);
  };
  for (const file of ["scripts/check-i18n-pairs.mjs", "scripts/swift-texts.mjs", "desktop/tests/cockpit/unit/provider-literal-baseline.test.mjs"]) write(file, "");
  write("scripts/tests/lbl-coverage.test.mjs", "import test from 'node:test'; test('labels', () => {});");
  const size = "scripts/tests/controller-size.test.mjs";
  write("desktop/native/tools/ci/native_test_partition.py", "");
  write(size, readFileSync(new URL("../../" + size, import.meta.url)));
  write(host, "one\n");
  write(engine, "one\n");
  write(table, '[{"id":"row","code_differs":"old"}]');
  commit("base");
  write("scripts/check-pr-body.mjs", "");
  commit("body check fixture");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  const base = git("rev-parse", "HEAD").trim();
  for (const path of [host, engine]) {
    const check = selectChecks({ changed: [path], base }).find((c) => c.name === "controller size");
    assert.equal(check.env.CONTROLLER_SIZE_BASE, base);
  }
  write(host, "one\ntwo\n");
  write(table, '[{"id":"row","code_differs":null}]');
  commit("both faults");
  const red = preflight({ CONTROLLER_SIZE_BASE: "HEAD" });
  assert.equal(red.status, 1, red.stdout + red.stderr);
  assert.match(red.stdout, /StaticDockPreviewHost.swift grew from 1 to 2 lines/);
  assert.match(red.stdout, /code_differs is null\. Remove the key\./);
  write(host, "one\n");
  write(table, '[{"id":"row"}]');
  commit("remove the key");
  const body = join(dir, ".git/PR_BODY.md");
  writeFileSync(body, "Closes #4504\n\nVisual-change: none\n");
  const offline = preflight({ PR_BODY_FILE: body, GITHUB_TOKEN: "", GH_TOKEN: "" });
  assert.equal(offline.status, 1, offline.stdout + offline.stderr);
  assert.match(offline.stdout, /SKIP  approved target.*no GITHUB_TOKEN/);
  assert.doesNotMatch(offline.stdout, /PASS  approved target/);
  assert.match(offline.stderr, /0 check\(s\) failed, 1 skipped/);
  assert.ok(!existsSync(join(dir, ".git/preflight", git("rev-parse", "HEAD").trim() + ".ok")));

  // The parent grew the host. Only the child diff counts against that parent.
  git("branch", "-M", "main");
  git("switch", "-qc", "parent", base);
  write(host, "one\ntwo\n");
  commit("parent");
  git("switch", "-qc", "child");
  write(engine, "changed\n");
  commit("child");
  git("remote", "add", "origin", ".");
  write(".git/github.mjs", `
    globalThis.fetch = async () => Response.json([{ head: { ref: "child" }, base: { ref: "parent" } }]);
  `);
  const stacked = preflight({ NODE_OPTIONS: "--import=" + join(dir, ".git/github.mjs") });
  assert.equal(stacked.status, 0, stacked.stdout + stacked.stderr);
  assert.match(stacked.stdout, /PASS  controller size/);
});

test("#4216: a stack child checks merged sources under fresh main policy, with the #4123 skip", (t) => {
  const { dir, git, write, preflight } = cockpitRepo(t);
  const tools = "desktop/native/tools/ci";
  const frozen = "desktop/tests/cockpit/rocket-frozen.json";
  const testSources = "desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests";
  const swift = testSources + "/G1WidgetSettingsJourneysB.swift";
  const name = "app-integration:G1WidgetSettingsJourneysB";
  const commit = (message) => {
    git("add", "-f", "desktop", "scripts");
    git("commit", "-qm", message);
  };
  for (const file of ["scripts/check-i18n-pairs.mjs", "scripts/swift-texts.mjs", "desktop/tests/cockpit/unit/provider-literal-baseline.test.mjs"]) write(file, "");
  write("scripts/tests/lbl-coverage.test.mjs", "import test from 'node:test'; test('labels', () => {});");
  const partition = tools + "/native_test_partition.py";
  write(partition, readFileSync(new URL("../../" + partition, import.meta.url)));
  write(tools + "/native-test-partition.json", JSON.stringify({
    schemaVersion: 1, packages: { "app-integration": { testSources, testModule: "ModelPlanAppIntegrationTests", headless: [] } },
  }));
  // The skipping test on 84d34732c, exempt on 4fab7748. On eed11d91 main
  // removed both the exemption and the source. Exercise each change separately.
  write(swift, `@MainActor final class G1WidgetSettingsJourneysB: XCTestCase {
    func testG1_DOCK_3_1_04() async throws {
        guard !NSScreen.screens.isEmpty else { throw XCTSkip("No native display available") }
    }
}`);
  write(frozen, JSON.stringify({ browserSpecs: [], nativeGuiClasses: [name], nativeGuiReasons: { [name]: "legacy widget journeys" } }));
  commit("base");
  const base = git("rev-parse", "HEAD").trim();
  git("branch", "-M", "main");
  git("remote", "add", "origin", ".");
  git("update-ref", "refs/remotes/origin/main", base);
  git("switch", "-qc", "parent");
  write("desktop/native/Parent.swift", "// parent");
  commit("parent");
  git("switch", "-qc", "child");
  write(tools + "/gui-left-out.json", JSON.stringify({ schemaVersion: 1, skips: {}, buildFlags: {} }));
  commit("list only");
  assert.equal(git("diff", "--name-only", "parent", "child").trim(), tools + "/gui-left-out.json");
  const repo = { full_name: "modelplan/modelplan" };
  const pull = (number, ref, baseRef) => ({
    number, state: "open",
    head: { ref, repo, sha: git("rev-parse", ref).trim() },
    base: { ref: baseRef },
  });
  const child = pull(2, "child", "parent");
  write(".git/github.mjs", `
    globalThis.fetch = async (url) => {
      if (process.env.OFFLINE) throw new Error("offline");
      const { pathname, searchParams } = new URL(url);
      const pr = JSON.parse(process.env.PULL);
      if (!pathname.endsWith("/pulls") || searchParams.get("state") !== "open" ||
          searchParams.get("head") !== "modelplan:" + pr.head.ref) throw new Error("unexpected GitHub request");
      return Response.json([pr]);
    };
  `);
  const check = (pr, extra = {}) => preflight({
    GITHUB_REPOSITORY: repo.full_name, NODE_OPTIONS: "--import=" + join(dir, ".git/github.mjs"),
    PULL: JSON.stringify(pr), ...extra,
  });
  const before = check(child);
  assert.equal(before.status, 0, before.stdout + before.stderr);
  git("switch", "-q", "main");
  write(frozen, JSON.stringify({ browserSpecs: [] }));
  commit("remove exemption");
  const policy = git("rev-parse", "HEAD").trim();
  git("switch", "-q", "child");
  const stale = check(child, { ROCKET_FROZEN_BASE_REF: base });
  assert.equal(stale.status, 1, stale.stdout + stale.stderr);
  assert.ok(stale.stdout.includes("native test partition: trusted main " + policy));
  assert.match(stale.stdout, /G1WidgetSettingsJourneysB\/testG1_DOCK_3_1_04 can skip on the gui leg/);
  assert.match(stale.stdout, new RegExp("2 changed file.* vs " + base.slice(0, 9)));
  assert.ok(!existsSync(join(dir, ".git/preflight", git("rev-parse", "HEAD").trim() + ".ok")));
  git("switch", "-q", "main");
  git("rm", "-q", swift);
  commit("remove the obsolete test");
  git("switch", "-q", "child");
  const stamp = join(dir, ".git/preflight", child.head.sha + ".ok");
  const stacked = check(child);
  assert.equal(stacked.status, 1, stacked.stdout + stacked.stderr);
  assert.match(stacked.stdout, /G1WidgetSettingsJourneysB\/testG1_DOCK_3_1_04 can skip on the gui leg/);
  assert.ok(!existsSync(stamp));
  const merged = check(pull(2, "child", "main"));
  assert.equal(merged.status, 0, merged.stdout + merged.stderr);
  assert.match(merged.stdout, /PASS  native test partition/);
  assert.ok(existsSync(stamp));
  const offline = check(child, { OFFLINE: "1" });
  assert.equal(offline.status, 1, offline.stdout + offline.stderr);
  assert.match(offline.stdout, /Cannot determine the pull request base or parent from GitHub/);
  assert.ok(!existsSync(stamp));
  assert.ok(existsSync(join(dir, swift)));
  assert.equal(git("status", "--porcelain"), "");

  // The PR still reports the previous push throughout the local repair.
  git("switch", "-q", "parent");
  git("merge", "--no-edit", "main");
  git("switch", "-q", "child");
  const behind = check(child);
  assert.equal(behind.status, 1, behind.stdout + behind.stderr);
  assert.match(behind.stdout, /local head does not contain the current parent 'parent'; update the stack/);
  git("merge", "--no-edit", "parent");
  const local = git("rev-parse", "HEAD").trim();
  assert.notEqual(local, child.head.sha);
  const repaired = check(child);
  assert.equal(repaired.status, 0, repaired.stdout + repaired.stderr);
  assert.match(repaired.stdout, /PASS  native test partition/);
  const repairedStamp = join(dir, ".git/preflight", local + ".ok");
  assert.ok(existsSync(repairedStamp));
  const missing = check({ ...child, base: { ref: "missing-parent" } });
  assert.equal(missing.status, 1, missing.stdout + missing.stderr);
  assert.match(missing.stdout, /Check the connection and stack, then rerun preflight/);
  assert.ok(!existsSync(repairedStamp));

  git("switch", "-qc", "proposal", "main");
  write(swift, git("show", child.head.sha + ":" + swift));
  write(frozen, JSON.stringify({ browserSpecs: [], nativeGuiClasses: [name], nativeGuiReasons: { [name]: "proposed exclusion" } }));
  commit("propose a new exclusion");
  const proposal = check(pull(3, "proposal", "main"));
  assert.equal(proposal.status, 1, proposal.stdout + proposal.stderr);
  assert.match(proposal.stdout, /G1WidgetSettingsJourneysB\/testG1_DOCK_3_1_04 can skip on the gui leg/);
});

test("te-params permits only the three prototype skips without TE_PROTO_DIR", async (t) => {
  const { dir, write } = cockpitRepo(t);
  const file = "desktop/tests/cockpit/unit/te-params.test.mjs";
  const step = { cmd: "node", args: ["--test", file] };
  const env = { ...process.env, NODE_TEST_CONTEXT: undefined, TE_PROTO_DIR: undefined };
  // Script-only snapshots have no cockpit dependencies. Mirror the three declared TAP skips.
  const fixture = `import test from "node:test";
    test("local", () => {});
    const skip = "no prototype (set TE_PROTO_DIR)";
    test("first", { skip }, () => {});
    test("second", { skip }, () => {});
    test("third", { skip }, () => {});`;
  write(file, fixture);
  const result = await runStep(dir, step, env);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.notEqual((await runStep(dir, step, { ...env, TE_PROTO_DIR: dir })).status, 0);

  // A missing tool must still fail even when the total skip count is the same.
  write(file, fixture.replace('"third", { skip }', '"tool", { skip: "missing tool" }'));
  const missing = await runStep(dir, step, env);
  assert.notEqual(missing.status, 0);
  assert.match(missing.stdout, /skipped tests/);
});

test("a schema change runs the real Deck scenes and shader without invoking Swift and refuses incomplete checks", (t) => {
  const { dir, git, bin, write, preflight } = cockpitRepo(t);
  const file = "desktop/tests/cockpit/unit/deck-light.test.mjs";
  const scenes = "desktop/official-visuals/te-shell/Sources/ModelPlanTEShellVisuals";
  for (const path of [file, "desktop/native/ModelPlanTEShell/Sources/ModelPlanTEShell/TEDeckLight.swift",
    `${scenes}/TEShellVisuals.swift`, `${scenes}/Scenes/silver.scene.json`, `${scenes}/Scenes/black.scene.json`]) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    cpSync(fileURLToPath(new URL("../../" + path, import.meta.url)), join(dir, path));
  }
  const unit = dirname(file);
  const probe = (name, body) => write(join(unit, name + ".test.mjs"), `
    import test from "node:test";
    test("ready", () => {});
    if (process.env.DECK_NEGATIVE) { ${body} }
  `);
  probe("skipped", 'test.skip("skipped", () => {});');
  probe("failing", 'test("failing", () => { throw new Error("mismatch"); });');
  probe("incomplete", 'test("unfinished", { timeout: 50 }, () => new Promise(() => {}));');
  write(join(unit, "missing.test.mjs"), `
    import test from "node:test";
    test("ready", { skip: !!process.env.DECK_NEGATIVE }, () => {});
  `);
  git("add", "desktop");
  git("commit", "-qm", "Deck test");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  write("schema/fixture.json", "{}");
  git("add", "schema");
  git("commit", "-qm", "schema only");
  const stamp = join(dir, ".git/preflight", git("rev-parse", "HEAD").trim() + ".ok");
  const swift = join(bin, "swift-called");
  writeFileSync(join(bin, "swift"), '#!/bin/sh\necho called > "$SWIFT_TRACE"\nexit 1\n', { mode: 0o755 });
  const preload = join(bin, "platform.mjs");
  writeFileSync(preload, 'Object.defineProperty(process, "platform", { value: "linux" });');
  const env = { NODE_OPTIONS: `--import=${pathToFileURL(preload)}`, SWIFT_TRACE: swift };
  assert.ok(!existsSync(stamp));
  const linux = preflight(env);
  assert.equal(linux.status, 0, linux.stdout + linux.stderr);
  assert.ok(!existsSync(swift));
  assert.ok(existsSync(stamp));
  assert.ok(readFileSync(stamp, "utf8").includes(file));
  writeFileSync(preload, `
    import test from "node:test";
    Object.defineProperty(process, "platform", { value: "darwin" });
    if (process.argv[1]?.endsWith("/deck-light.test.mjs")) {
      test("replay on Linux", { skip: "no Swift compiler on this Linux machine; the hosted Mac runs the class" }, () => {});
    }
  `);
  // Keep the same schema-only head and exercise the exact retired skip on Darwin.
  const negative = preflight({ ...env, DECK_NEGATIVE: "1" });
  assert.notEqual(negative.status, 0);
  assert.match(negative.stdout, /deck-light\.test\.mjs: skipped tests/);
  assert.match(negative.stdout, /skipped\.test\.mjs: skipped tests/);
  assert.match(negative.stdout, /missing\.test\.mjs: no passing tests reported/);
  assert.match(negative.stdout, /not ok \d+ - failing[\s\S]*?mismatch/);
  // Node can cancel the unfinished test when the event loop empties before its timeout.
  assert.match(negative.stdout, /not ok \d+ - unfinished\n(?:(?!not ok )[^\n]*\n)*?\s*failureType: '(?:testTimeoutFailure|cancelledByParent)'/);
  assert.ok(!existsSync(stamp));
});

test("a timed-out cockpit unit batch restores the official bundle before WebKit and withholds the stamp", (t) => {
  const { dir, git, bin, write, preflight } = cockpitRepo(t);
  const script = join(dir, "scripts/preflight.mjs");
  writeFileSync(script, readFileSync(script, "utf8").replace("STEP_TIMEOUT_MS = 600000", "STEP_TIMEOUT_MS = 1500"));
  write("desktop/cockpit/build.mjs", `
    import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
    mkdirSync(".tmp/official", { recursive: true });
    writeFileSync(".tmp/official/bundle-manifest.json", "{}");
    appendFileSync(process.env.TRACE, "build\\n");
  `);
  write("desktop/tests/cockpit/unit/bundle.test.mjs", `
    import test from "node:test";
    import { rmSync } from "node:fs";
    test("interrupted build", () => {
      rmSync("desktop/cockpit/.tmp/official", { recursive: true });
      setInterval(() => {}, 1000);
      return new Promise(() => {});
    });
  `);
  write("desktop/cockpit/node_modules/@playwright/test/cli.js", `
    const fs = require("node:fs");
    fs.readFileSync(".tmp/official/bundle-manifest.json");
    fs.appendFileSync(process.env.TRACE, "webkit\\n");
  `);
  write("desktop/tests/cockpit/browser/probe.spec.mjs", "");
  git("add", "-f", "desktop", "scripts/preflight.mjs");
  git("commit", "-qm", "interrupted bundle");
  mkdirSync(join(bin, "webkit-1"));
  const trace = join(bin, "steps");
  const result = preflight({ PLAYWRIGHT_BROWSERS_PATH: bin, TRACE: trace });
  assert.notEqual(result.status, 0);
  assert.match(result.stdout, /FAIL  cockpit unit tests .*timed out/);
  assert.equal(readFileSync(trace, "utf8"), "build\nbuild\nwebkit\n");
  assert.ok(!existsSync(join(dir, ".git/preflight", git("rev-parse", "HEAD").trim() + ".ok")));
});
