// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { parseWorkflowYaml } from "../workflow-policy.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { forHosted, plan, toTsv } from "../mac-compile/plan.mjs";

const runSh = new URL("../mac-compile/run.sh", import.meta.url).pathname;

function setup(version = "Swift 6.0") {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "mcrun-"));
  fs.mkdirSync(path.join(d, "bin"));
  fs.writeFileSync(path.join(d, "bin", "swift"), `#!/bin/bash\nif [ "$1" = --version ]; then echo "${version}"; exit 0; fi\nfor a in "$@"; do case $a in --scratch-path) n=1;; *) [ "\${n:-}" = 1 ] && { mkdir -p "$a"; echo built > "$a/product"; n=0; };; esac; done\nexit 0\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(d, "plan.tsv"), "desktop/native/Pkg\tdesktop_native_Pkg\tbuild-tests\t-\tNone\n");
  return d;
}
const env = (d, extra) => ({ ...process.env, PATH: `${path.join(d, "bin")}:${process.env.PATH}`, RUNNER_TEMP: d, GITHUB_STEP_SUMMARY: path.join(d, "sum"), ...extra });
const run = (d, extra, script = runSh) => spawnSync("bash", [script, path.join(d, "plan.tsv"), path.join(d, "scratch"), "abcdef0123"], { cwd: d, encoding: "utf8", env: env(d, extra) });
const seedDir = (d) => path.join(d, "seed");
const pkgSeed = (d) => path.join(seedDir(d), "desktop_native_Pkg");

function setupTests(mode, out) {
  const d = setup();
  fs.writeFileSync(path.join(d, "bin", "swift"), `#!/bin/bash\nif [ "$1" = --version ]; then echo "Swift 6.0"; exit 0; fi\nfor a in "$@"; do case $a in --scratch-path) n=1;; *) [ "\${n:-}" = 1 ] && { mkdir -p "$a"; n=0; };; esac; done\n${out}\nexit 0\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(d, "plan.tsv"), `desktop/native/Pkg\tdesktop_native_Pkg\t${mode}\tSomeTests\tNone\n`);
  return d;
}

function replayGuard(guard, log, flags, hosted, wholePackage = false) {
  const pkg = "desktop/native/ModelPlanCockpitWeb";
  const file = `${pkg}/Tests/ModelPlanCockpitWebTests/PluginDeliveryTests.swift`;
  const sibling = `${pkg}/Tests/ModelPlanCockpitWebTests/V2BridgeContractTests.swift`;
  const inputs = {
    [`${pkg}/Package.swift`]: "",
    [sibling]: "final class V2BridgeContractTests: XCTestCase { func testSibling() {} }",
  };
  if (wholePackage) {
    inputs[sibling] += Array.from({ length: 70 }, (_, i) => `\nclass LongSiblingName${i}: XCTestCase {}`).join("");
  }
  inputs[file] = `#if ${guard}\nfinal class PluginDeliveryTests: XCTestCase { func testPlugin() {} }\n#endif`;
  const rows = plan([file], Object.keys(inputs), (f) => inputs[f], {}, undefined, {}, flags);
  assert.equal(rows[0].mode, wholePackage ? "skip" : "filter");
  const d = setupTests(rows[0].mode, `if [ "$1" = test ]; then\ncat <<'RESULTS'\n${log}\nRESULTS\nfi`);
  fs.writeFileSync(path.join(d, "plan.tsv"), toTsv(hosted ? forHosted(rows) : rows) + "\n");
  return run(d, { PHASE: hosted ? "test" : "all" });
}

for (const hosted of [false, true]) {
  test(`#4079: ${hosted ? "hosted" : "owner"} requires a trusted exclusion or a result from the changed file`, () => {
    const passed = (name, method) => `Test Case '-[ModelPlanCockpitWebTests.${name} ${method}]' passed (0.001 seconds).`;
    const siblingLog = passed("V2BridgeContractTests", "testSibling");
    const ownLog = passed("PluginDeliveryTests", "testPlugin");
    const disabled = "MODELPLAN_TEST_ONLY_SPI || MODELPLAN_U6_DRIVE";
    const trusted = { MODELPLAN_TEST_ONLY_SPI: "SPI leg", MODELPLAN_U6_DRIVE: "manual" };
    const excluded = replayGuard(disabled, siblingLog, trusted, hosted);
    assert.equal(excluded.status, 0, excluded.stdout);
    assert.match(excluded.stdout, /PluginDeliveryTests\.swift.*MODELPLAN_TEST_ONLY_SPI.*MODELPLAN_U6_DRIVE/);
    const unknown = replayGuard(disabled, siblingLog, { MODELPLAN_TEST_ONLY_SPI: "SPI leg" }, hosted);
    assert.notEqual(unknown.status, 0, unknown.stdout);
    assert.match(unknown.stdout, /PluginDeliveryTests\.swift/);
    const active = "DEBUG && os(macOS)";
    for (const log of [siblingLog, siblingLog + "\n" + passed("OtherPluginDeliveryTests", "testPlugin")]) {
      const missing = replayGuard(active, log, {}, hosted);
      assert.notEqual(missing.status, 0, missing.stdout);
      assert.match(missing.stdout, /PluginDeliveryTests\.swift/);
    }
    assert.equal(replayGuard(active, siblingLog + "\n" + ownLog, {}, hosted).status, 0);
    assert.notEqual(replayGuard(active, siblingLog, {}, hosted, true).status, 0);
    assert.equal(replayGuard(active, siblingLog + "\n" + ownLog, {}, hosted, true).status, 0);
  });
}

test("#4079: an unscannable extension without a selected owner warns with its path", () => {
  const pkg = "desktop/native/Sub";
  const file = `${pkg}/Tests/UnknownTests.swift`;
  const inputs = {
    [`${pkg}/Package.swift`]: "",
    [file]: 'extension UnknownTests { func testValue() { let value = """\ntext\n""" } }',
    [`${pkg}/Tests/Suite.swift`]: "final class Suite: XCTestCase { func testOriginal() {} }",
  };
  const rows = forHosted(plan([file], Object.keys(inputs), (f) => inputs[f]));
  const d = setupTests("filter", `echo "Test Case '-[SubTests.Suite testOriginal]' passed (0.1 seconds)."`);
  fs.writeFileSync(path.join(d, "plan.tsv"), toTsv(rows) + "\n");
  const result = run(d, { PHASE: "test" });
  assert.equal(result.status, 0, result.stdout);
  assert.match(result.stdout, /::warning::.*UnknownTests\.swift.*could not be scanned/);
});

test("#4079: an extension needs its own result even when another method of the class passed", () => {
  const pkg = "desktop/native/Sub";
  const file = `${pkg}/Tests/AdditionalTests.swift`;
  const inputs = {
    [`${pkg}/Package.swift`]: "",
    [file]: "extension Suite { func testAdditional() {} }",
    [`${pkg}/Tests/Suite.swift`]: "final class Suite: XCTestCase { func testOriginal() {} }",
  };
  const rows = plan([file], Object.keys(inputs), (f) => inputs[f]);
  const d = setupTests("filter", `echo "Test Case '-[SubTests.Suite testOriginal]' passed (0.1 seconds)."
  if [ "\${ADDITIONAL:-0}" = 1 ]; then echo "Test Case '-[SubTests.Suite testAdditional]' passed (0.1 seconds)."; fi`);
  fs.writeFileSync(path.join(d, "plan.tsv"), toTsv(rows) + "\n");
  const missing = run(d);
  assert.notEqual(missing.status, 0);
  assert.match(missing.stdout, /AdditionalTests.swift/);
  assert.equal(run(d, { ADDITIONAL: "1" }).status, 0);
});

test("#3970: a display-dependent failure in the owner plan fails the compile check", () => {
  const pkg = "desktop/native/ModelPlanAppIntegration";
  const file = `${pkg}/Tests/ModelPlanAppIntegrationTests/NativeShellBatchTests.swift`;
  const source = "final class NativeShellBatchTests: XCTestCase { func testAWidgetCarryKeepsTheAttachedCockpitOpen() {} }";
  const rows = plan([file], [`${pkg}/Package.swift`, file], () => source, {}, undefined, {});
  const d = setupTests("filter", `if [ "$1" = test ]; then
  [[ " $* " == *" --filter NativeShellBatchTests "* ]] || exit 2
  echo "Test Case '-[ModelPlanAppIntegrationTests.NativeShellBatchTests testAWidgetCarryKeepsTheAttachedCockpitOpen]' failed (0.1 seconds)."
  exit 1
fi`);
  fs.writeFileSync(path.join(d, "plan.tsv"), toTsv(rows) + "\n");
  const result = run(d);
  assert.match(result.stdout, /COMPILE fail/);
  assert.match(result.stdout, /pass 0 \/ fail 1/);
  assert.notEqual(result.status, 0);
  assert.deepEqual([rows[0].mode, rows[0].filter], ["filter", "NativeShellBatchTests"]);
});

// Model the trusted runner checkout and the separate PR working directory.
function runWithSkips(log, allowed, { mode = "filter", exit = 0, filter = "Suite", replacePartition = false, olderJob = false, snapshot, evidence } = {}) {
  const pkg = "desktop/native/ModelPlanAppIntegration";
  const partition = "desktop/native/tools/ci/native-test-partition.json";
  const d = setupTests(mode, `if [ "$1" = test ]; then
  ${replacePartition ? `cp "${partition}" "trusted/${partition}" || exit 2` : ""}
  cat <<'RESULTS'
${log}
RESULTS
  exit ${exit}
fi`);
  const trusted = path.join(d, "trusted");
  const scripts = path.join(trusted, "scripts/mac-compile");
  fs.mkdirSync(scripts, { recursive: true });
  for (const name of ["run.sh", "seedlib.sh"]) {
    fs.copyFileSync(path.join(path.dirname(runSh), name), path.join(scripts, name));
  }
  for (const [root, ids] of [[trusted, allowed], [d, ["Suite/testUnlisted"]]]) {
    const file = path.join(root, partition);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const allowedSkips = Object.fromEntries(ids.map(id => [id, { leg: "headless", reason: "fixture" }]));
    const app = { packagePath: pkg, testModule: "ModelPlanAppIntegrationTests", allowedSkips };
    fs.writeFileSync(file, JSON.stringify({ packages: { "app-integration": app } }));
  }
  const fields = [pkg, "app", mode, filter, "None", "-"];
  if (evidence) fields.push(JSON.stringify(evidence));
  fs.writeFileSync(path.join(d, "plan.tsv"), fields.join("\t") + "\n");
  const script = path.join(scripts, "run.sh");
  if (!olderJob) return run(d, {}, script);
  // Its definition lays only the scripts down and runs two phases; between them PR code writes its own list there.
  fs.rmSync(path.join(trusted, partition));
  const built = run(d, { PHASE: "build" }, script);
  assert.equal(built.status, 0, built.stdout + built.stderr);
  fs.copyFileSync(path.join(d, partition), path.join(trusted, partition));
  return run(d, { PHASE: "test", ...(snapshot ? { MAC_COMPILE_PARTITION: snapshot } : {}) }, script);
}

const skippedCase = "Test Case '-[ModelPlanAppIntegrationTests.Suite testListed]' skipped (0.001 seconds).";

test("#4079: ActualClientTests reports its own skip beside a passing sibling", () => {
  const pkg = "desktop/native/ModelPlanCockpitWeb";
  const file = `${pkg}/Tests/ModelPlanCockpitWebTests/ActualClientTests.swift`;
  const sibling = file.replace("ActualClientTests", "V2BridgeContractTests");
  const files = [`${pkg}/Package.swift`, file, sibling];
  const read = (f) => fs.readFileSync(new URL(`../../${f}`, import.meta.url), "utf8");
  const rows = forHosted(plan([file], files, read));
  const passed = "Test Case '-[ModelPlanCockpitWebTests.V2BridgeContractTests testFrozenLoadIncludesInitialClosedShellAndNativeTier]' passed (0.001 seconds).";
  const skipped = "Test Case '-[ModelPlanCockpitWebTests.ActualClientTests testPublishedCLIQueryAndClearThroughActualClientConstructor]' skipped (0.001 seconds).";
  const replay = (log) => {
    const d = setupTests("filter", `cat <<'RESULTS'\n${log}\nRESULTS`);
    fs.writeFileSync(path.join(d, "plan.tsv"), toTsv(rows) + "\n");
    return run(d, { PHASE: "test" });
  };
  const missing = replay(passed);
  assert.notEqual(missing.status, 0);
  assert.match(missing.stdout, /No test result for .*ActualClientTests\.swift/);
  const result = replay(passed + "\n" + skipped);
  assert.equal(result.status, 0, result.stdout);
  assert.match(result.stdout, /::warning::.*ActualClientTests\.swift/);
  const ownPass = replay(passed + "\n" + skipped.replace("skipped", "passed"));
  assert.equal(ownPass.status, 0, ownPass.stdout);
  assert.doesNotMatch(ownPass.stdout, /::warning::.*ActualClientTests\.swift/);
  const onlySkip = replay(skipped);
  assert.notEqual(onlySkip.status, 0);
  assert.match(onlySkip.stdout, /no tests ran/);
});

test("#4079: a skipped case accounts for a changed file beside a passing sibling regardless of the partition", () => {
  const sibling = "Test Case '-[ModelPlanAppIntegrationTests.Other testSibling]' passed (0.001 seconds).";
  const evidence = [{ file: "Tests/Suite.swift", classes: ["Suite"] }];
  const log = sibling + "\n" + skippedCase;
  for (const allowed of [["Suite/testListed"], []]) {
    const result = runWithSkips(log, allowed, { evidence });
    assert.equal(result.status, 0, result.stdout);
    assert.match(result.stdout, /::warning::.*Tests\/Suite.swift/);
  }
  const mixed = runWithSkips(log + "\n" + skippedCase.replace("skipped", "passed"), [], { evidence });
  assert.equal(mixed.status, 0, mixed.stdout);
  assert.doesNotMatch(mixed.stdout, /::warning::.*Tests\/Suite.swift/);
  const onlySkip = runWithSkips(skippedCase, [], { evidence, replacePartition: true });
  assert.notEqual(onlySkip.status, 0);
  assert.match(onlySkip.stdout, /no tests ran/);
});

const deckPasses = [
  "testADisplayLeftOfAndBelowTheMainOneCountsFromItsOwnCorner",
  "testADisplayWithNoRoomOrTheDecksOwnSizeKeepsTheRestLampOnThatAxis",
  "testADragDuringTheWayKeepsItSmooth",
  "testAReplayOfADragDrawsAtMostSixtyTimesASecondInStepsOfTwoAndEndsExactly",
  "testAtRestNothingIsAskedFor",
  "testBlackNeverGoesBelowItsAngleAndTheMappingHasNoJump",
  "testCancelChangeOfDisplayAndSwitchingTake300Milliseconds",
  "testMovesOfLessThanAStepAreNotDrawnUntilTheRelease",
  "testTheBendOfBlackIsSmooth",
  "testTheLampStopsAtTheEndOfTheWayAndSoftly",
  "testTheMappingIsTheApprovedOne",
  "testTheOpeningPlaceIsTheRestLampOnEveryDisplay",
].map(name => `Test Case '-[ModelPlanTEShellTests.TEDeckLightTests ${name}]' passed (0.000 seconds)`);

test("#4129: the hosted test step uses the original selection and requires every Deck light outcome", t => {
  const workflow = fs.readFileSync(new URL("../../.github/workflows/mac-compile-pr-job.yml", import.meta.url), "utf8");
  const steps = parseWorkflowYaml(workflow).doc.jobs.build.steps;
  const step = steps.find(s => s.env?.PHASE === "test");
  const pkg = "desktop/native/ModelPlanTEShell";
  const file = `${pkg}/Tests/ModelPlanTEShellTests/TEDeckLightTests.swift`;
  const d = setupTests("filter", `if [ "$1" = test ]; then
  if [[ " $* " == *" --package-path desktop/native/Pkg "* ]]; then
    cat <&4 > consumed 2>/dev/null || :
    cat >> consumed
    printf '%s' "$MAC_PR_PLAN" >> consumed
    echo "Test Case '-[PkgTests.OtherTests testFirst]' passed (0.000 seconds)"
  else
    cat results
  fi
fi`);
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.org", ...args],
    { cwd: d, encoding: "utf8" }).trim();
  git("init", "-q");
  git("commit", "--allow-empty", "-qm", "base");
  const base = git("rev-parse", "HEAD");
  fs.mkdirSync(path.dirname(path.join(d, file)), { recursive: true });
  const declarations = deckPasses.map(line => `  func ${line.match(/ (test\w+)\]/)[1]}() {}`);
  declarations.push(String.raw`  func testPattern() throws { _ = try NSRegularExpression(pattern: #"P\[(\d+)\]"#) }`);
  fs.writeFileSync(path.join(d, file), ["import Foundation", "import XCTest", "final class TEDeckLightTests: XCTestCase {", ...declarations, "}"].join("\n"));
  git("add", file);
  git("commit", "-qm", "tests");
  const inputs = { sha: git("rev-parse", "HEAD"), base: `main:${base}` };
  const row = (mode, filter) => `${pkg}\tdeck\t${mode}\t${filter}\tNone\t-`;
  const filtered = row("filter", "ExtraTests|TEDeckLightTests");
  const other = row("filter", "ExtraTests");
  const check = (plan, lines, expected, intermediate = plan) => {
    inputs.plan = plan;
    const values = Object.fromEntries(Object.entries(step.env).map(([key, value]) =>
      [key, inputs[value.match(/inputs\.(\w+)/)?.[1]] ?? value]));
    if (intermediate === null) fs.rmSync(path.join(d, "mac-pr-plan.tsv"), { force: true });
    else fs.writeFileSync(path.join(d, "mac-pr-plan.tsv"), intermediate);
    fs.writeFileSync(path.join(d, "results"), lines.join("\n") + "\n");
    const result = spawnSync("bash", ["-eo", "pipefail", "-c", step.run], {
      cwd: d, encoding: "utf8", env: env(d, { TRUSTED: path.resolve(path.dirname(runSh), "../.."), SHA: inputs.sha, ...values }),
    });
    assert.equal(result.status === 0, expected, result.stdout + result.stderr || result.error?.message);
    return result.stdout;
  };
  const [first, ...rest] = deckPasses;
  const all = [...deckPasses, first, skippedCase, first.replace("testADisplayLeftOfAndBelowTheMainOneCountsFromItsOwnCorner", "testExtra")];
  const multi = "desktop/native/Pkg\tfirst\tfilter\tOtherTests\tNone\t-\n" + filtered;
  assert.match(check(multi, all, true), /ModelPlanTEShell: tests \(filter\)/);
  assert.equal(fs.readFileSync(path.join(d, "consumed"), "utf8"), "");
  check(multi, rest, false);
  for (const selection of [filtered, row("skip", "-")]) {
    check(selection, all, true, null);
    check(selection, all, true, "");
    check(selection, all, true, other);
    for (const lines of [[], [skippedCase], [...rest, rest[0]], [first.split(" (")[0], ...rest],
      [first.replace("ModelPlanTEShellTests", "Other"), ...rest],
      [first.replace("TEDeckLightTests", "Other"), ...rest], ...["failed", "skipped"].map(word => [...all, first.replace("passed", word)])]) {
      check(selection, lines, false);
    }
  }
  for (const invalid of ["", other, row("build-tests", "-"), row("filter", "-")]) check(invalid, all, false);
  const comparison = inputs.base;
  inputs.base = `main:${"f".repeat(40)}`;
  check(filtered, all, false);
  inputs.base = comparison;
  inputs.sha = base;
  check(filtered, all, false);
  inputs.sha = git("rev-parse", "HEAD");
  fs.writeFileSync(path.join(d, file), fs.readFileSync(path.join(d, file), "utf8").replace("testAtRestNothingIsAskedFor", "testReplacement"));
  check(filtered, all, false);
  git("restore", file);
  check(filtered, all, true);
  assert.equal(step.name, "Tests of the touched packages (Deck light v1)");
  for (const key of ["plan", "sha", "base"]) assert.ok(Object.values(step.env).includes("$"+"{{ inputs."+key+" }}"));
});

test("#3970: only a filter with exclusively trusted skipped IDs can pass without a pass", () => {
  const allowed = ["Suite/testListed"];
  const ok = runWithSkips(skippedCase, allowed);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /all 1 skipped by rule/);
  const unlisted = skippedCase.replace("testListed", "testUnlisted");
  for (const log of ["", skippedCase + "\n" + unlisted, skippedCase.replace("Suite", "Other"),
    skippedCase.replace("ModelPlanAppIntegrationTests", "OtherModule"), skippedCase + "\nTest Case 'bad' skipped"]) {
    const result = runWithSkips(log, allowed);
    assert.notEqual(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /no tests ran/);
  }
  for (const options of [{ mode: "skip" }, { exit: 1 }]) {
    assert.notEqual(runWithSkips(skippedCase, allowed, options).status, 0);
  }
});

test("#3970: a test replacing the trusted partition cannot authorize its own skip", () => {
  const log = skippedCase.replace("testListed", "testUnlisted");
  const result = runWithSkips(log, ["Suite/testListed"], { replacePartition: true });
  assert.notEqual(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /no tests ran/);
});

test("a job definition older than run.sh runs its tests and allows no skip, also not the pull request's own", () => {
  const passed = "Test Case '-[ModelPlanAppIntegrationTests.Suite testOrdinary]' passed (0.001 seconds).";
  const ok = runWithSkips(passed, [], { olderJob: true });
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  for (const id of ["testListed", "testUnlisted"]) {  // the pull request's own list allows testUnlisted
    const result = runWithSkips(skippedCase.replace("testListed", id), ["Suite/testListed"], { olderJob: true });
    assert.notEqual(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /no tests ran/);
  }
  const app = { packagePath: "desktop/native/ModelPlanAppIntegration", testModule: "ModelPlanAppIntegrationTests", allowedSkips: { "Suite/testListed": {} } };
  const present = runWithSkips(skippedCase, [], { olderJob: true, snapshot: JSON.stringify({ packages: { "app-integration": app } }) });
  assert.equal(present.status, 0, present.stdout + present.stderr);  // a job that passes its snapshot keeps the skips
});

test("#3970: one pass plus a skip still passes", () => {
  const passed = "Test Case '-[ModelPlanAppIntegrationTests.Suite testOrdinary]' passed (0.001 seconds).";
  const result = runWithSkips(skippedCase + "\n" + passed, []);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /pass 1 \/ fail 0/);
});

test("#3970: frozen #3911 results at 06de7c6b pass with three allowed skips", () => {
  const log = `Test Case '-[ModelPlanAppIntegrationTests.DockCodexRuntimeRealServerTests testR01ExplicitLocalGrantShowsFourThenThreePercentWithSourceTime]' skipped (0.001 seconds).
Test Case '-[ModelPlanAppIntegrationTests.DockCodexRuntimeRealServerTests testR06LocalHistoryChangeReachesTheSameSubscribedMember]' skipped (0.001 seconds).
Test Case '-[ModelPlanAppIntegrationTests.DockCodexRuntimeRealServerTests testSameRuntimeMemberUpdatesTheOpenCard]' skipped (0.001 seconds).`;
  const allowed = [
    "DockCodexRuntimeRealServerTests/testR01ExplicitLocalGrantShowsFourThenThreePercentWithSourceTime",
    "DockCodexRuntimeRealServerTests/testR06LocalHistoryChangeReachesTheSameSubscribedMember",
    "DockCodexRuntimeRealServerTests/testSameRuntimeMemberUpdatesTheOpenCard",
  ];
  const result = runWithSkips(log, allowed, { filter: "DockCodexRuntimeRealServerTests" });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /all 3 skipped by rule/);
});

test("mac-compile prints every executed test result beyond the log tail", () => {
  const early = "Test Case '-[Pkg.SomeTests testEarly]' passed (0.1 seconds).";
  const late = "Test Case '-[Pkg.SomeTests testLate]' passed (0.2 seconds).";
  for (const mode of ["filter", "skip"]) {
    const d = setupTests(mode, `if [ "$1" = test ]; then
  echo "${early}"
  for ((i=1; i<=61; i++)); do echo "diagnostic $i"; done
  echo "${late}"
fi`);
    const r = run(d, { PHASE: "test" });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const lines = r.stdout.split("\n");
    assert.deepEqual(lines.filter(line => line.startsWith("Test Case ")), [early, late]);
    assert.ok(lines.includes("diagnostic 61"));
    assert.ok(!lines.includes("diagnostic 1"));
    assert.match(r.stdout, /pass 2 \/ fail 0/);
  }
});

test("mac-compile distinguishes skipped tests from passes", () => {
  const skipped = "Test Case '-[Pkg.SomeTests testSkipped]' skipped (0.1 seconds).";
  const passed = "Test Case '-[Pkg.SomeTests testPassed]' passed (0.2 seconds).";
  const failed = "Test Case '-[Pkg.SomeTests testFailed]' failed (0.3 seconds).";
  for (const mode of ["filter", "skip"]) {
    const d = setupTests(mode, `if [ "$1" = test ]; then
  echo "${skipped}"
  echo "${passed}"
  echo "${failed}"
  exit 1
fi`);
    const r = run(d);
    assert.notEqual(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(r.stdout.split("\n").filter(line => line.startsWith("Test Case ")), [skipped, passed, failed]);
    assert.match(r.stdout, /pass 1 \/ fail 1/);
    assert.match(r.stdout, /Failing tests.*\n- `-\[Pkg.SomeTests testFailed\]`/);

    const onlySkipped = run(setupTests(mode, `[ "$1" = test ] && echo "${skipped}"`));
    assert.notEqual(onlySkipped.status, 0, onlySkipped.stdout + onlySkipped.stderr);
    assert.ok(onlySkipped.stdout.split("\n").includes(skipped));
    assert.match(onlySkipped.stdout, /pass 0 \/ fail 0 \(no tests ran\)/);
  }
});

test("a filter or skip row that ran no test is COMPILE fail; one that ran a test passes", () => {
  for (const mode of ["filter", "skip"]) {
    let r = run(setupTests(mode, "true"));
    assert.notEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /COMPILE fail/);
    assert.match(r.stdout, /pass 0 \/ fail 0 \(no tests ran\)/);
    r = run(setupTests(mode, "[ \"$1\" = test ] && echo \"Test Case 'A.b' passed (0.1 seconds)\""));
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /COMPILE ok/);
  }
});

test("build-tests mode with no tests stays ok", () => {
  const r = run(setup());
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /COMPILE ok/);
});

test("a trusted run publishes the seed; a PR run clones it and never writes it", () => {
  const d = setup();
  let r = run(d, { SEED_ROOT: seedDir(d), SEED_WRITE: "1" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const [key] = fs.readdirSync(pkgSeed(d)).filter((n) => !n.endsWith(".manifest"));
  assert.ok(fs.existsSync(path.join(pkgSeed(d), key, "product")));
  const before = fs.readdirSync(pkgSeed(d)).join();
  r = run(d, { SEED_ROOT: seedDir(d) });
  assert.match(r.stdout, /seed hit/);
  assert.doesNotMatch(r.stdout, /cold build [\d.]+ min/);
  assert.ok(fs.existsSync(path.join(d, "scratch", "desktop_native_Pkg", "product")));
  assert.equal(fs.readdirSync(pkgSeed(d)).join(), before);
  assert.ok(!fs.existsSync(seedDir(d) + ".lock"));
});

test("a tampered seed fails its manifest and falls back to a cold build", () => {
  const d = setup();
  run(d, { SEED_ROOT: seedDir(d), SEED_WRITE: "1" });
  const [key] = fs.readdirSync(pkgSeed(d)).filter((n) => !n.endsWith(".manifest"));
  fs.chmodSync(path.join(pkgSeed(d), key), 0o755); fs.chmodSync(path.join(pkgSeed(d), key, "product"), 0o644);
  fs.writeFileSync(path.join(pkgSeed(d), key, "product"), "poisoned and longer");
  const r = run(d, { SEED_ROOT: seedDir(d) });
  assert.match(r.stdout, /no usable seed/);
  assert.equal(fs.readFileSync(path.join(d, "scratch", "desktop_native_Pkg", "product"), "utf8"), "built\n");
});

test("a new toolchain removes the old seed completely, hidden entries included", () => {
  const d = setup("Swift 6.0");
  run(d, { SEED_ROOT: seedDir(d), SEED_WRITE: "1" });
  fs.chmodSync(pkgSeed(d), 0o755); fs.writeFileSync(path.join(pkgSeed(d), ".hidden-marker"), "old");
  const d2 = setup("Swift 6.1");
  const r = spawnSync("bash", [runSh, path.join(d, "plan.tsv"), path.join(d, "scratch"), "abcdef0123"], { cwd: d, encoding: "utf8", env: env(d2, { RUNNER_TEMP: d, SEED_ROOT: seedDir(d), SEED_WRITE: "1" }) });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(!fs.existsSync(path.join(pkgSeed(d), ".hidden-marker")));
  assert.equal(fs.readdirSync(pkgSeed(d)).filter((n) => !n.endsWith(".manifest")).length, 1);
});

const publish = (d) => {
  const r = run(d, { SEED_ROOT: seedDir(d), SEED_WRITE: "1" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const [key] = fs.readdirSync(pkgSeed(d)).filter((n) => !n.includes("."));
  return path.join(pkgSeed(d), key);
};
const coldAfterTamper = (tamper) => {
  const d = setup();
  const seed = publish(d);
  fs.chmodSync(seed, 0o755);
  tamper(seed);
  const r = run(d, { SEED_ROOT: seedDir(d) });
  assert.match(r.stdout, /no usable seed/);
  assert.equal(fs.readFileSync(path.join(d, "scratch", "desktop_native_Pkg", "product"), "utf8"), "built\n");
};

test("the published seed is read-only", () => {
  const seed = publish(setup());
  assert.throws(() => fs.writeFileSync(path.join(seed, "new"), "x"), process.getuid?.() === 0 ? /never/ : /EACCES/);
});

test("manifest probe: a same-size edit with a sub-second mtime change is detected", () => {
  coldAfterTamper((seed) => {
    const f = path.join(seed, "product");
    fs.chmodSync(f, 0o644);
    const st = fs.statSync(f);
    fs.writeFileSync(f, "BUILT\n"); // same size
    fs.utimesSync(f, st.atimeMs / 1000, st.mtimeMs / 1000 + 0.25);
  });
});

test("manifest probe: an added symlink is detected", () => {
  coldAfterTamper((seed) => fs.symlinkSync("/etc/passwd", path.join(seed, "link")));
});

test("lock probe: an existing directory in the lock's place is reclaimed when old", () => {
  const d = setup();
  fs.mkdirSync(seedDir(d) + ".lock", { recursive: true });
  const old = Date.now() / 1000 - 600;
  fs.utimesSync(seedDir(d) + ".lock", old, old);
  const r = run(d, { SEED_ROOT: seedDir(d), SEED_WRITE: "1" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(!fs.existsSync(seedDir(d) + ".lock"));
});

test("lock probe: a dead owner's pid file is reclaimed", () => {
  const d = setup();
  fs.mkdirSync(seedDir(d) + ".lock", { recursive: true });
  fs.writeFileSync(path.join(seedDir(d) + ".lock", "pid"), "999999");
  const r = run(d, { SEED_ROOT: seedDir(d), SEED_WRITE: "1" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test("clone probe: a failed first copy leaves no nested seed and still reuses the seed", () => {
  const d = setup();
  publish(d);
  const real = spawnSync("which", ["cp"], { encoding: "utf8" }).stdout.trim();
  fs.writeFileSync(path.join(d, "bin", "cp"), `#!/bin/bash\nif [ ! -e "${d}/cp-failed" ]; then touch "${d}/cp-failed"; for last; do :; done; mkdir -p "$last/partial"; exit 1; fi\nexec ${real} "$@"\n`, { mode: 0o755 });
  const r = run(d, { SEED_ROOT: seedDir(d) });
  assert.ok(fs.existsSync(path.join(d, "cp-failed")));
  assert.match(r.stdout, /seed hit/); assert.doesNotMatch(r.stdout, /clone failed/);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const sp = path.join(d, "scratch", "desktop_native_Pkg");
  assert.ok(fs.existsSync(path.join(sp, "product")));
  assert.ok(!fs.existsSync(path.join(sp, "partial")) && !fs.existsSync(path.join(sp, path.basename(sp))));
});

test("clone probe: a partial copy whose wipe fails is never reused or nested; the job builds cold", () => {
  const d = setup();
  publish(d);
  const real = spawnSync("which", ["cp"], { encoding: "utf8" }).stdout.trim();
  const realRm = spawnSync("which", ["rm"], { encoding: "utf8" }).stdout.trim();
  fs.writeFileSync(path.join(d, "bin", "cp"), `#!/bin/bash\nif [ ! -e "${d}/cp-failed" ]; then touch "${d}/cp-failed"; for last; do :; done; mkdir -p "$last/partial"; exit 1; fi\nexec ${real} "$@"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(d, "bin", "rm"), `#!/bin/bash\ncase "$*" in *.tmp.*) exit 1;; esac\nexec ${realRm} "$@"\n`, { mode: 0o755 });
  const r = run(d, { SEED_ROOT: seedDir(d) });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /seed clone failed/);
  const sp = path.join(d, "scratch", "desktop_native_Pkg");
  assert.equal(fs.readFileSync(path.join(sp, "product"), "utf8"), "built\n");
  assert.ok(!fs.existsSync(path.join(sp, "c")) && !fs.existsSync(path.join(sp, "partial")) && !fs.existsSync(path.join(sp, "desktop_native_Pkg")));
});

test("seed publish is per package: a failing package does not block another, and scratches are separate", () => {
  const d = setup();
  fs.writeFileSync(path.join(d, "plan.tsv"), "desktop/native/Bad\tdesktop_native_Bad\tbuild-tests\t-\tNone\ndesktop/native/Good\tdesktop_native_Good\tbuild-tests\t-\tNone\n");
  fs.writeFileSync(path.join(d, "bin", "swift"), `#!/bin/bash\nif [ "$1" = --version ]; then echo s; exit 0; fi\ncase "$*" in *Bad*) echo "error: boom"; exit 1;; esac\nfor a in "$@"; do case $a in --scratch-path) n=1;; *) [ "\${n:-}" = 1 ] && { mkdir -p "$a"; echo "$a" > "$a/product"; n=0; };; esac; done\nexit 0\n`, { mode: 0o755 });
  const r = run(d, { SEED_ROOT: seedDir(d), SEED_WRITE: "1" });
  assert.notEqual(r.status, 0);
  assert.match(fs.readFileSync(path.join(d, "sum"), "utf8"), /Bad`: build fail[\s\S]*Good`: build ok/);
  assert.match(fs.readFileSync(path.join(d, "sum"), "utf8"), /Good`: build ok \d+s; test .*; row \d+s/);
  assert.ok(!fs.existsSync(path.join(seedDir(d), "desktop_native_Bad")));
  const [key] = fs.readdirSync(path.join(seedDir(d), "desktop_native_Good")).filter((n) => !n.includes("."));
  const product = fs.readFileSync(path.join(seedDir(d), "desktop_native_Good", key, "product"), "utf8");
  assert.match(product, /scratch\/desktop_native_Good$/m);
  assert.doesNotMatch(product, /Bad/);
});

test("an interrupted run releases its lock", async () => {
  const d = setup();
  fs.writeFileSync(path.join(d, "bin", "swift"), `#!/bin/bash\nif [ "$1" = --version ]; then echo s; exit 0; fi\nsleep 3\n`, { mode: 0o755 });
  const p = spawn("bash", [runSh, path.join(d, "plan.tsv"), path.join(d, "scratch"), "abcdef0123"], { cwd: d, stdio: "ignore", env: env(d, { SEED_ROOT: seedDir(d), SEED_WRITE: "1" }) });
  for (let i = 0; i < 50 && !fs.existsSync(seedDir(d) + ".lock"); i++) await new Promise((r) => setTimeout(r, 100));
  assert.ok(fs.existsSync(seedDir(d) + ".lock"));
  p.kill("SIGTERM");
  await new Promise((r) => p.on("exit", r));
  assert.ok(!fs.existsSync(seedDir(d) + ".lock"), "lock released after TERM");
});

const leftover = (root) => {
  fs.mkdirSync(path.join(root, "a", "b"), { recursive: true });
  fs.writeFileSync(path.join(root, "a", "b", "f"), "x");
  fs.chmodSync(path.join(root, "a", "b", "f"), 0o444);
  for (const p of [path.join(root, "a", "b"), path.join(root, "a"), root]) fs.chmodSync(p, 0o555);
};
const unlock = (root) => spawnSync("chmod", ["-R", "u+rwx", root]);

test("a read-only leftover scratch from an earlier job is cleaned before the build", () => {
  const d = setup();
  const sp = path.join(d, "scratch", "desktop_native_Pkg");
  fs.mkdirSync(sp, { recursive: true }); leftover(sp);
  const r = run(d);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(!fs.existsSync(path.join(sp, "a")));
  assert.equal(fs.readFileSync(path.join(sp, "product"), "utf8"), "built\n");
});

test("a read-only leftover in the temp logs directory is cleaned", () => {
  const d = setup();
  const logs = path.join(d, "mac-compile-logs");
  fs.mkdirSync(logs); leftover(logs);
  const r = run(d);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(!fs.existsSync(path.join(logs, "a")));
});

test("a read-only seed clone from a previous job is cleaned by the next job", () => {
  const d = setup();
  publish(d);
  run(d, { SEED_ROOT: seedDir(d) });
  const sp = path.join(d, "scratch", "desktop_native_Pkg");
  leftover(sp);
  const r = run(d, { SEED_ROOT: seedDir(d) });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(!fs.existsSync(path.join(sp, "a")));
});

test("when the scratch cannot be deleted it is moved aside and the job builds cold without failing", () => {
  const d = setup();
  const sp = path.join(d, "scratch", "desktop_native_Pkg");
  fs.mkdirSync(sp, { recursive: true }); fs.writeFileSync(path.join(sp, "stale"), "x");
  const realRm = spawnSync("which", ["rm"], { encoding: "utf8" }).stdout.trim();
  fs.writeFileSync(path.join(d, "bin", "rm"), `#!/bin/bash\ncase "$*" in *desktop_native_Pkg) exit 1;; esac\nexec ${realRm} "$@"\n`, { mode: 0o755 });
  const r = run(d);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /moved aside/);
  assert.ok(!fs.existsSync(path.join(sp, "stale")));
  assert.equal(fs.readFileSync(path.join(sp, "product"), "utf8"), "built\n");
  unlock(path.join(d, "scratch"));
});

test("one build compiles product and test targets; swift test then runs with --skip-build and the same scratch", () => {
  for (const [mode, filter, skip, expectTest] of [["filter", "ATests|BTests", "Never", ["--filter", "ATests|BTests", "--skip", "Never"]], ["skip", "-", "Never", ["--skip", "Never"]], ["build-tests", "-", "None", null]]) {
    const d = setup();
    fs.writeFileSync(path.join(d, "plan.tsv"), `desktop/native/Pkg\tdesktop_native_Pkg\t${mode}\t${filter}\t${skip}\n`);
    fs.writeFileSync(path.join(d, "bin", "swift"), `#!/bin/bash\nif [ "$1" = --version ]; then echo s; exit 0; fi\necho "$*" >> "${d}/calls"\n[ "$1" = test ] && echo "Test Case 'A.b' passed (0.1 seconds)"\nexit 0\n`, { mode: 0o755 });
    const r = run(d);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const calls = fs.readFileSync(path.join(d, "calls"), "utf8").trim().split("\n");
    const sp = path.join(d, "scratch", "desktop_native_Pkg");
    assert.equal(calls[0], `build --build-tests --package-path desktop/native/Pkg --scratch-path ${sp}`);
    if (!expectTest) { assert.equal(calls.length, 1, calls.join("\n")); continue; }
    assert.equal(calls.length, 2, calls.join("\n"));
    assert.equal(calls[1], `test --skip-build --package-path desktop/native/Pkg --scratch-path ${sp} ${expectTest.join(" ")}`);
  }
});

test("only an owner PR scratch miss reports cold build minutes for each configuration", (t) => {
  const d = setup();
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  fs.appendFileSync(path.join(d, "plan.tsv"), "desktop/native/Pkg\tdesktop_native_Pkg_spi\tbuild-tests\t-\tNone\t-DMODELPLAN_TEST_ONLY_SPI\n");
  const r = run(d, { SEED_ROOT: seedDir(d) });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const summary = fs.readFileSync(path.join(d, "sum"), "utf8");
  assert.match(summary, /Pkg`: build ok .*cold build \d+\.\d{2} min/);
  assert.match(summary, /Pkg` \(-DMODELPLAN_TEST_ONLY_SPI\): build ok .*cold build \d+\.\d{2} min/);
  fs.writeFileSync(path.join(d, "sum"), "");
  assert.equal(run(d).status, 0);
  assert.doesNotMatch(fs.readFileSync(path.join(d, "sum"), "utf8"), /cold build/);
});

test("#3032: PHASE=build runs no test; PHASE=test tests the kept products, and rows of one scratch test without --skip-build", () => {
  const d = setup();
  fs.writeFileSync(path.join(d, "bin", "swift"), `#!/bin/bash\nif [ "$1" = --version ]; then echo "Swift 6.0"; exit 0; fi\necho "$*" >> "${d}/calls"\nfor a in "$@"; do case $a in --scratch-path) n=1;; *) [ "\${n:-}" = 1 ] && { mkdir -p "$a"; echo "$1" >> "$a/log"; n=0; };; esac; done\n[ "$1" = test ] && echo "Test Case 'A.b' passed (0.1 seconds)"\nexit 0\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(d, "plan.tsv"), ["desktop/native/A\theadless\tbuild-tests\t-\tNone", "desktop/native/B\theadless\tfilter\tT\tNone", "clients/swift/C\town\tfilter\tT\tNone", ""].join("\n"));
  const calls = () => { const out = fs.readFileSync(path.join(d, "calls"), "utf8").trim().split("\n"); fs.rmSync(path.join(d, "calls")); return out; };
  let r = run(d, { PHASE: "build" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /COMPILE ok/);
  assert.deepEqual(calls().map((c) => c.split(" ")[0]), ["build", "build", "build"]);
  r = run(d, { PHASE: "test" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /TESTS ok/);
  const tests = calls();
  assert.deepEqual(tests.map((c) => [c.split(" ")[0], c.includes("--skip-build")]), [["test", false], ["test", true]]);
  assert.equal(fs.readFileSync(path.join(d, "scratch", "headless", "log"), "utf8"), "build\nbuild\ntest\n", "the test phase clears nothing");
  assert.notEqual(run(d, { PHASE: "tests" }).status, 0);
});
