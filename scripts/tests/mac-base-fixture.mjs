// SPDX-License-Identifier: MIT
// #4305: the smallest repository whose Mac job has a package plan and GUI classes, and the steps such a job records.
import { readFileSync } from "node:fs";

const CI = "desktop/native/tools/ci";
export const APP = "desktop/native/ModelPlanAppIntegration";
export const TESTS = `${APP}/Tests/ModelPlanAppIntegrationTests`;
export const TYPES = `${APP}/Sources/App/Types.swift`;
export const types = (a, b) => `struct TypeA {\n  let value = ${a}\n}\nstruct TypeB {\n  let value = ${b}\n}\n`;
export const leftOut = (...tests) => ({ [`${CI}/gui-left-out.json`]:
  JSON.stringify({ schemaVersion: 1, skips: Object.fromEntries(tests.map((name) => [name, "opt-in"])), buildFlags: {} }) });
const code = (name) => [`${CI}/${name}`, readFileSync(new URL(`../../${CI}/${name}`, import.meta.url), "utf8")];
export const nativeFiles = (headless = []) => ({
  [`${APP}/Package.swift`]: "", [TYPES]: types(1, 1),
  [`${TESTS}/ATests.swift`]: "final class ATests: XCTestCase { func testA() { _ = TypeA() } }\n",
  [`${TESTS}/BTests.swift`]: "final class BTests: XCTestCase { func testB() { _ = TypeB() } }\n",
  [`${CI}/native-test-partition.json`]: JSON.stringify({ schemaVersion: 1, packages: { "app-integration": {
    packagePath: APP, testModule: "ModelPlanAppIntegrationTests", testSources: TESTS, headless, ownerGui: [], allowedSkips: [] } } }),
  ...leftOut(), ...Object.fromEntries(["pr-gui-classes.sh", "gui_test_selection.py", "native_test_partition.py"].map(code)),
});
export const macSteps = ({ base, merged, sha, seconds = 60 }) => [
  { name: `Mac comparison base ${base}`, conclusion: "success" },
  { name: `Merge head ${sha} into base ${merged}`, conclusion: "success" },
  { name: "App integration tests, GUI classes that name a changed type", conclusion: "success",
    started_at: "2026-12-30T01:00:00Z", completed_at: new Date(Date.parse("2026-12-30T01:00:00Z") + seconds * 1000).toISOString() },
];
