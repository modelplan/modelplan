// SPDX-License-Identifier: MIT
// #3298: scripts/check-swift-test-targets.mjs, on this repository and on small fixtures.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { FROZEN, checkSwiftTestTargets, repositoryFiles, swiftTestRuns, testTargets } from "../check-swift-test-targets.mjs";

const repository = () => repositoryFiles(fileURLToPath(new URL("../..", import.meta.url)));
const NATIVE_JOB = ".github/workflows/trusted-mac.yml";
const edit = (files, path, from, to) => {
  const text = files.get(path);
  assert.ok(from.test(text), `${path} no longer holds ${from}`);
  return new Map(files).set(path, text.replace(from, to));
};

test("every Swift test target below desktop/native is run", () => {
  assert.deepEqual(checkSwiftTestTargets(repository()).problems, []);
});

test("#3957: inactive AssemblyTests methods cannot prove coverage", () => {
  const path = "desktop/native/AssemblyTests/SelectionAssemblyTests.swift";
  const files = repository();
  const source = files.get(path);
  assert.equal(source.match(/\bfunc test\w+\(/g).length, 20);
  const guarded = edit(files, path, /    func testAllUsesPublicDefaults[\s\S]*?(?=^\})/m,
    "#if MODELPLAN_E2E_JOURNEY\n$&#endif\n");
  const result = checkSwiftTestTargets(guarded);
  assert.equal(result.problems.length, 1);
  assert.match(result.problems[0], /#ModelPlanAssemblyTests .*no workflow runs it/);

  const restored = edit(files, path, /    func testAllUsesPublicDefaults[\s\S]*?(?=    @MainActor func testRuntimeUsesPublicStore)/,
    "#if MODELPLAN_E2E_JOURNEY\n$&#endif\n");
  assert.deepEqual(checkSwiftTestTargets(restored).problems, []);
});

test("removing the native job's entry from the workflow makes the comparison red", () => {
  const without = edit(repository(), NATIVE_JOB, /^.*swift test --package-path desktop\/native --jobs 2 --skip GeneratedDecoderTests\n/m, "");
  const red = checkSwiftTestTargets(without).problems.join("\n");
  for (const name of ["ModelPlanTEShellTests", "ModelPlanResourcesTests", "ModelPlanEngineStoreTests", "ModelPlanShellTests"]) {
    assert.match(red, new RegExp(`#${name} .*no workflow runs it`));
  }
});

test("removing a lane target from the root manifest makes the comparison red", () => {
  const without = edit(repository(), "desktop/native/Package.swift", /\.testTarget\(name: "ModelPlanTEShellTests"/, '.target(name: "ModelPlanTEShellTests"');
  assert.deepEqual(checkSwiftTestTargets(without).problems.map((p) => p.split(" ")[0]), ["desktop/native/ModelPlanTEShell#ModelPlanTEShellTests"]);
});

test("a test target is read with its own name and path, not its dependencies'", () => {
  const manifest = `targets: [
    // .testTarget(name: "Commented", path: "No")
    .testTarget(name: "A", dependencies: [.product(name: "Lib", package: "lib")], resources: [.copy("https://x/y")]),
    .testTarget(
      name: "B", dependencies: ["A"], path: "Lane/Tests/B"),
  ]`;
  assert.deepEqual(testTargets(manifest), [{ name: "A", path: "Tests/A" }, { name: "B", path: "Lane/Tests/B" }]);
  assert.throws(() => testTargets('.testTarget(name: "A", path: elsewhere)'), /not a literal/);
  assert.throws(() => testTargets('.testTarget(name: "A", exclude: ["x"])'), /teach this check/);
});

test("lists, builds, comments, echoes and filtered runs are not runs of a whole package", () => {
  const step = (run) => swiftTestRuns(`    - name: swift test --package-path named\n      run: ${run}\n`);
  for (const run of [
    "swift test list --package-path a",
    "swift build --package-path a --build-tests",
    "# swift test --package-path a",
    'echo "swift test --package-path a"',
    'grep -qx "swift test --package-path a" log',
  ]) assert.deepEqual(step(run), [], run);
  assert.equal(step("swift test --package-path a --jobs 2 --filter X")[0].filtered, true);
  assert.equal(step("swift test --package-path a --jobs 2 \\\n        --filter 'A|B' 2>&1 | tee log")[0].filtered, true);
  assert.deepEqual(step('swift test --package-path a --jobs 2 --skip-build "${selection[@]}" 2>&1 | tee log'), [{ dir: "a", filtered: false, skip: [], array: true, defines: ["DEBUG"] }]);
  const variable = swiftTestRuns('    - run: |\n        pkg=desktop/native/A\n        guarded "test run" "$RUNNER_TEMP/l" swift test --package-path "$pkg" --skip B\n');
  assert.deepEqual(variable, [{ dir: "desktop/native/A", filtered: false, skip: ["B"], array: false, defines: ["DEBUG"] }]);
});

const MANIFEST = "desktop/native/A/Package.swift";
const SOURCE = "desktop/native/A/Tests/ATests/ATests.swift";
const fixture = (...workflows) => new Map([
  [MANIFEST, '.testTarget(name: "ATests")'],
  [SOURCE, "final class ATests: XCTestCase { func testOne() {} }\n"],
  ...workflows.map(([name, on, run]) => [`.github/workflows/${name}.yml`, `on:\n${on}jobs:\n  a:\n    steps:\n      - run: ${run}\n`]),
]);
const RUN = "swift test --package-path desktop/native/A";
// The repository's own frozen list names targets that no fixture has.
const check = (files, optIn = {}, frozen = {}) => checkSwiftTestTargets(files, optIn, frozen);

test("#3957: nested branches use the flags of the run that skips the tests", () => {
  const source = `final class ATests: XCTestCase {
    #if MODELPLAN_E2E_JOURNEY
      #if DEBUG
        func testJourney() {}
      #endif
    #elseif MODELPLAN_TEST_ONLY_SPI
      func testSPI() {}
    #else
      func testDefault() {}
    #endif
  }`;
  const run = (args) => check(fixture(["ci", "  push:\n", RUN + args]).set(SOURCE, source));
  assert.deepEqual(run("").problems, []);
  assert.match(run(" --skip ATests/testDefault").problems[0], /no workflow runs it/);
  assert.deepEqual(run(" -Xswiftc -DMODELPLAN_TEST_ONLY_SPI --skip ATests/testDefault").problems, []);
  assert.match(run(" -Xswiftc -DMODELPLAN_TEST_ONLY_SPI --skip ATests/testSPI").problems[0], /no workflow runs it/);
});

test("a skipped target is not run", () => {
  assert.match(check(fixture(["ci", "  push:\n", `${RUN} --skip ATests`])).problems[0], /no workflow runs it/);
});

test("a target only a manual workflow runs is listed with its reason, never counted", () => {
  const manual = fixture(["report", "  workflow_dispatch:\n", RUN]);
  assert.match(check(manual).problems[0], /only an opt-in or manual workflow/);
  const listed = check(manual, { "desktop/native/A#ATests": "needs a second display" });
  assert.deepEqual([listed.problems, listed.run, listed.manual.map((m) => m.reason)], [[], [], ["needs a second display"]]);
  assert.match(check(manual, { "desktop/native/A#ATests": " " }).problems[0], /with its reason/);
});

test("a called workflow counts when an automatic one calls it", () => {
  const called = ["called", "  workflow_call:\n", RUN];
  assert.match(check(fixture(called)).problems[0], /only an opt-in or manual/);
  const caller = ["ci", "  merge_group:\n", "true\n  b:\n    uses: ./.github/workflows/called.yml"];
  assert.deepEqual(check(fixture(called, caller)).problems, []);
});

test("a stale OPT_IN entry fails", () => {
  const files = fixture(["ci", "  push:\n", RUN]);
  assert.match(check(files, { "desktop/native/A#ATests": "old" }).problems[0], /remove the entry/);
  assert.match(check(files, { "desktop/native/A#Gone": "old" }).problems[0], /no such test target/);
});

test("the frozen targets are reported as not run, never as run", () => {
  const { run, notRun } = checkSwiftTestTargets(repository());
  const frozen = Object.keys(FROZEN).sort();
  assert.deepEqual(notRun.map((t) => t.id).sort(), frozen);
  assert.deepEqual(run.filter((t) => frozen.includes(t.id)), []);
});

test("each frozen target without its entry is red", () => {
  const red = checkSwiftTestTargets(repository(), {}, {}).problems;
  assert.deepEqual(red.map((p) => p.split(" ")[0]).sort(), Object.keys(FROZEN).sort());
  for (const problem of red) assert.match(problem, /no workflow runs it/);
});

test("a target whose only class --skip takes out is red", () => {
  const files = fixture(["ci", "  push:\n", `${RUN} --skip OnlyTests`]).set(SOURCE, "final class OnlyTests: XCTestCase { func testOne() {} }\n");
  assert.match(check(files).problems[0], /no workflow runs it/);
  const two = new Map(files).set(SOURCE, files.get(SOURCE) + "final class OtherTests: XCTestCase { func testTwo() {} }\n");
  assert.deepEqual(check(two).problems, []);
});

test("#3957: helpers cannot cover a skipped XCTest method", () => {
  const files = fixture(["ci", "  push:\n", `${RUN} --skip ATests/testOnly`]);
  files.set(SOURCE, `final class ATests: XCTestCase {
    func testOnly() async throws {}
    private func testFixture() -> Int { 1 }
    func testValue() -> Int { 2 }
    static func testStatic() {}
  }`);
  assert.match(check(files).problems[0], /no workflow runs it/);
  files.set(SOURCE, files.get(SOURCE).replace("testOnly", "testOther"));
  assert.deepEqual(check(files).problems, []);
  files.set(SOURCE, files.get(SOURCE).replace("func testOther() async throws {}", "private func testHidden() {}"));
  assert.match(check(files).problems[0], /no workflow runs it/);
});

test("#3646: method skips must leave at least one test in the target", () => {
  const files = (skip) => fixture(["ci", "  push:\n", `${RUN} --skip OnlyTests/${skip}`])
    .set(SOURCE, "final class OnlyTests: XCTestCase {\n  func testOne() {}\n  func testTwo() {}\n}\n");
  assert.match(check(files("test.*")).problems[0], /no workflow runs it/);
  assert.deepEqual(check(files("testOne")).problems, []);
  const extension = files("testOne").set(SOURCE, "final class OnlyTests: XCTestCase {}\n")
    .set(SOURCE.replace("ATests.swift", "More.swift"), "extension OnlyTests { func testOne() {} }\n");
  assert.match(check(extension).problems[0], /no workflow runs it/);
  extension.set(SOURCE, "final class OnlyTests: XCTestCase { func testTwo() {} }\n");
  assert.deepEqual(check(extension).problems, []);
});

test("a target whose only class preexistingSkip takes out is red", () => {
  const partition = JSON.stringify({ packages: { a: { packagePath: "desktop/native/A", preexistingSkip: ["OnlyTests"] } } });
  const files = (run) => fixture(["ci", "  push:\n", run])
    .set(SOURCE, "final class OnlyTests: XCTestCase { func testOne() {} }\n")
    .set("desktop/native/tools/ci/native-test-partition.json", partition);
  assert.match(check(files(`${RUN} --skip-build "\${selection[@]}"`)).problems[0], /no workflow runs it/);
  assert.deepEqual(check(files(RUN)).problems, [], "a plain run of the package does not read the partition");
});

test("a frozen entry needs a reason and a target that exists and does not run", () => {
  const id = "desktop/native/A#ATests";
  const idle = fixture();
  assert.deepEqual(check(idle, {}, { [id]: "frozen" }).notRun, [{ id, reason: "frozen" }]);
  assert.match(check(idle, {}, { [id]: " " }).problems[0], /without its reason/);
  assert.match(check(fixture(["ci", "  push:\n", RUN]), {}, { [id]: "frozen" }).problems[0], /remove the entry/);
  assert.match(check(idle, {}, { [id]: "frozen", "desktop/native/A#Gone": "frozen" }).problems[0], /no such test target/);
});

test("a target without a test class is red", () => {
  const files = fixture(["ci", "  push:\n", RUN]).set(SOURCE, "import XCTest\n");
  assert.match(check(files).problems[0], /no XCTestCase class found/);
});
