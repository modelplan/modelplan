// SPDX-License-Identifier: MIT
// #3298: scripts/check-swift-test-targets.mjs, on this repository and on small fixtures.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkSwiftTestTargets, repositoryFiles, swiftTestRuns, testTargets } from "../check-swift-test-targets.mjs";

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
  assert.deepEqual(step('swift test --package-path a --jobs 2 --skip-build "${selection[@]}" 2>&1 | tee log'), [{ dir: "a", filtered: false, skip: [] }]);
  const variable = swiftTestRuns('    - run: |\n        pkg=desktop/native/A\n        guarded "test run" "$RUNNER_TEMP/l" swift test --package-path "$pkg" --skip B\n');
  assert.deepEqual(variable, [{ dir: "desktop/native/A", filtered: false, skip: ["B"] }]);
});

const MANIFEST = "desktop/native/A/Package.swift";
const fixture = (...workflows) => new Map([
  [MANIFEST, '.testTarget(name: "ATests")'],
  ...workflows.map(([name, on, run]) => [`.github/workflows/${name}.yml`, `on:\n${on}jobs:\n  a:\n    steps:\n      - run: ${run}\n`]),
]);
const RUN = "swift test --package-path desktop/native/A";

test("a skipped target is not run", () => {
  assert.match(checkSwiftTestTargets(fixture(["ci", "  push:\n", `${RUN} --skip ATests`])).problems[0], /no workflow runs it/);
});

test("a target only a manual workflow runs is listed with its reason, never counted", () => {
  const manual = fixture(["report", "  workflow_dispatch:\n", RUN]);
  assert.match(checkSwiftTestTargets(manual).problems[0], /only an opt-in or manual workflow/);
  const listed = checkSwiftTestTargets(manual, { "desktop/native/A#ATests": "needs a second display" });
  assert.deepEqual([listed.problems, listed.run, listed.manual.map((m) => m.reason)], [[], [], ["needs a second display"]]);
  assert.match(checkSwiftTestTargets(manual, { "desktop/native/A#ATests": " " }).problems[0], /with its reason/);
});

test("a called workflow counts when an automatic one calls it", () => {
  const called = ["called", "  workflow_call:\n", RUN];
  assert.match(checkSwiftTestTargets(fixture(called)).problems[0], /only an opt-in or manual/);
  const caller = ["ci", "  merge_group:\n", "true\n  b:\n    uses: ./.github/workflows/called.yml"];
  assert.deepEqual(checkSwiftTestTargets(fixture(called, caller)).problems, []);
});

test("a stale OPT_IN entry fails", () => {
  const files = fixture(["ci", "  push:\n", RUN]);
  assert.match(checkSwiftTestTargets(files, { "desktop/native/A#ATests": "old" }).problems[0], /remove the entry/);
  assert.match(checkSwiftTestTargets(files, { "desktop/native/A#Gone": "old" }).problems[0], /no such test target/);
});
