// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { HOSTED_NEVER_RUN, forHosted, SPI_FLAG, withTestTargets, seedPlan, APP_INTEGRATION_MAX_CLASSES, FILTER_MAX, NEVER_RUN, ownerPackage, plan, testClasses, toTsv } from "../mac-compile/plan.mjs";

const files = {
  "desktop/native/Package.swift": "",
  "desktop/native/Sources/App/App.swift": "struct App {}",
  "desktop/native/Tests/AppTests/AppTests.swift": [
    "final class AppTests: XCTestCase {}",
    "@MainActor final class MainActorTests: XCTestCase {}",
    "@available(macOS 15, *) @MainActor class AttributedTests : BaseCase, XCTestCase {}",
    "final class DockBehaviourTests: XCTestCase {}",
    "class Helper: NSObject {}",
    "// class Commented: XCTestCase {}",
  ].join("\n"),
  "desktop/native/Sub/Package.swift": "",
  "desktop/native/Sub/Sources/S.swift": "",
  "desktop/native/Sub/Tests/SubTests.swift": "final class SubTests: XCTestCase {}",
  "desktop/native/NoTests/Package.swift": "",
  "desktop/native/NoTests/Sources/N.swift": "",
  "desktop/web/x.swift": "",
};
const all = Object.keys(files);
const read = (f) => files[f];

test("class declarations: attributes, modifiers and spacing as in compile-first.sh", () => {
  assert.deepEqual(testClasses(files["desktop/native/Tests/AppTests/AppTests.swift"]), ["AppTests", "MainActorTests", "AttributedTests", "DockBehaviourTests"]);
});

test("nearest package owns a file", () => {
  const pk = new Set(["desktop/native", "desktop/native/Sub"]);
  assert.equal(ownerPackage("desktop/native/Sub/Tests/SubTests.swift", pk), "desktop/native/Sub");
  assert.equal(ownerPackage("desktop/native/Sources/App/App.swift", pk), "desktop/native");
  assert.equal(ownerPackage("desktop/web/x.swift", pk), null);
});

test("touched packages get their own classes, minus the never-run list", () => {
  const rows = plan(["desktop/native/Sources/App/App.swift", "desktop/native/Sub/Package.swift", "desktop/native/NoTests/Sources/N.swift", "desktop/web/x.swift", "desktop/native/README.md"], all, read);
  assert.deepEqual(rows.map((r) => [r.dir, r.mode, r.filter]), [
    ["desktop/native", "filter", "AppTests|AttributedTests|MainActorTests"],
    ["desktop/native/NoTests", "build-tests", ""],
    ["desktop/native/Sub", "filter", "SubTests"],
  ]);
  assert.equal(rows[0].skip, NEVER_RUN.join("|"));
  assert.equal(rows[2].scratch, "desktop_native_Sub");
  for (const n of ["DockBehaviourTests", "DockClickFocusTests", "CockpitContextMenuAndReloadTests", "GeneratedDecoderTests", "GeneratedConsentPortTests"]) assert.ok(NEVER_RUN.includes(n), n);
});

test("no Swift change under desktop/native: empty plan", () => {
  assert.deepEqual(plan(["desktop/web/x.swift", "docs/a.md", "desktop/native/README.md"], all, read), []);
});

test("a long class list runs the whole package minus the never-run classes", () => {
  const many = Array.from({ length: 80 }, (_, i) => `final class LongName${i}Tests: XCTestCase {}`).join("\n");
  const rows = plan(["desktop/native/Sub/Sources/S.swift"], all, (f) => (f === "desktop/native/Sub/Tests/SubTests.swift" ? many : read(f)));
  assert.ok(many.length > FILTER_MAX);
  assert.deepEqual([rows[0].mode, rows[0].filter], ["skip", ""]);
  assert.equal(toTsv(rows), `desktop/native/Sub\tdesktop_native_Sub\tskip\t-\t${NEVER_RUN.join("|")}\t-`);
});

const AI = "desktop/native/ModelPlanAppIntegration";
const aiFiles = {
  [`${AI}/Package.swift`]: "",
  [`${AI}/Sources/X/X.swift`]: "struct X {}",
  [`${AI}/Tests/AAATests.swift`]: "final class AAATests: XCTestCase {}\nfinal class DockBehaviourTests: XCTestCase {}",
  [`${AI}/Tests/BBBTests.swift`]: "final class BBBTests: XCTestCase {}",
};
const aiRead = (f) => aiFiles[f];

test("AppIntegration broad source change builds tests only", () => {
  const rows = plan([`${AI}/Sources/X/X.swift`], Object.keys(aiFiles), aiRead);
  assert.deepEqual(rows.map((r) => [r.mode, r.filter]), [["build-tests", ""]]);
});

test("AppIntegration touched test file filters on its own classes", () => {
  const rows = plan([`${AI}/Tests/AAATests.swift`, `${AI}/Sources/X/X.swift`], Object.keys(aiFiles), aiRead);
  assert.deepEqual(rows.map((r) => [r.mode, r.filter]), [["filter", "AAATests"]]);
});

test("AppIntegration touching too many classes falls back to build-tests", () => {
  const many = Array.from({ length: APP_INTEGRATION_MAX_CLASSES + 1 }, (_, i) => `final class C${i}Tests: XCTestCase {}`).join("\n");
  const rows = plan([`${AI}/Tests/AAATests.swift`], Object.keys(aiFiles), (f) => (f.endsWith("AAATests.swift") ? many : aiRead(f)));
  assert.equal(rows[0].mode, "build-tests");
});

test("AppIntegration deleted test file is not read", () => {
  const rows = plan([`${AI}/Tests/GoneTests.swift`], Object.keys(aiFiles), aiRead);
  assert.equal(rows[0].mode, "build-tests");
});

test("seed plan: every standalone-buildable package, tests built only, one scratch each; run 44422368763's failures left out", () => {
  const f = {
    "desktop/native/Package.swift": 'targets: [.target(name: "Shell", path: "Shell/Sources/Shell"), .target(name: "Free", path: "Free/Sources/Free")]',
    "desktop/native/Sources/A.swift": "",
    "desktop/native/Shell/Package.swift": 'dependencies: [.package(name: "ModelPlanNative", path: "..")]',
    "desktop/native/Shell/Sources/Shell/S.swift": "",
    "desktop/native/Free/Package.swift": "dependencies: []",
    "desktop/native/Free/Tests/FreeTests.swift": "final class FreeTests: XCTestCase {}",
    "desktop/native/Dep/Package.swift": 'dependencies: [.package(name: "ModelPlanNative", path: "..")]',
    "desktop/native/Dep/Sources/D.swift": "",
    "desktop/native/verification/Package.swift": "",
    "desktop/native/verification/U.swift": "",
  };
  const rows = seedPlan(Object.keys(f), (p) => f[p]);
  assert.deepEqual(rows.map((r) => r.dir), ["desktop/native", "desktop/native/Dep", "desktop/native/Free", "desktop/native/verification"]);
  assert.equal(rows[3].flags, SPI_FLAG); // the host is no longer left out: it builds with the SPI flag, as a PR row does
  assert.ok(rows.every((r) => r.mode === "build-tests" && r.filter === ""));
  assert.equal(new Set(rows.map((r) => r.scratch)).size, rows.length);
});

// A miniature of desktop/native: the root embeds Selection's sources as its own targets, Settings and AppIntegration
// depend on the root, verification depends on Settings and AppIntegration, Wire lives outside desktop/native.
const N = "desktop/native";
const g = {
  [`${N}/Package.swift`]: '.target(name: "ModelPlanSelection", path: "ModelPlanSelection/Sources/ModelPlanSelection"), .testTarget(name: "RootTests", path: "RootTests")',
  [`${N}/ModelPlanSelection/Package.swift`]: "",
  [`${N}/ModelPlanSelection/Sources/ModelPlanSelection/S.swift`]: "",
  [`${N}/RootTests/RootTests.swift`]: "final class RootTests: XCTestCase {}",
  [`${N}/ModelPlanSettings/Package.swift`]: '.package(name: "ModelPlanNative", path: ".."), .package(path: "../../../clients/swift/ModelPlanWire")',
  [`${N}/ModelPlanSettings/Sources/A.swift`]: "",
  [`${N}/ModelPlanAppIntegration/Package.swift`]: '.package(name: "ModelPlanNative", path: ".."),\n.package(name: "ModelPlanSettings", path: "../ModelPlanSettings")',
  [`${N}/ModelPlanAppIntegration/Sources/X.swift`]: "",
  [`${N}/verification/Package.swift`]: '.package(path: "../ModelPlanAppIntegration"), .package(path: "../ModelPlanSettings")',
  [`${N}/verification/U11WiredAdapter.swift`]: "",
  [`${N}/ModelPlanCredentialAgent/Package.swift`]: "",
  [`${N}/ModelPlanCredentialAgent/Sources/C.swift`]: "",
  "clients/swift/ModelPlanWire/Package.swift": "",
  "clients/swift/ModelPlanWire/Sources/W.swift": "",
};
const gAll = Object.keys(g);
const gRead = (f) => g[f];
const dirs = (changed) => withTestTargets(plan(changed, gAll, gRead), gAll, changed, gRead).map((r) => `${r.dir.replace(`${N}/`, "").replace(N, "root")}${r.flags ? "+SPI" : ""}`);

test("invariant: a PR whose test targets do not compile fails mac-compile (every dependent is built)", () => {
  assert.deepEqual(withTestTargets([], [], [], () => ""), []);
  // Selection-only change: the root (which embeds it) and everything on the root, tests built.
  const sel = dirs([`${N}/ModelPlanSelection/Sources/ModelPlanSelection/S.swift`]);
  for (const want of ["root", "ModelPlanSettings", "ModelPlanAppIntegration", "ModelPlanAppIntegration+SPI", "verification+SPI"]) assert.ok(sel.includes(want), `${want} in ${sel}`);
  assert.ok(!sel.includes("ModelPlanCredentialAgent"));
});

test("a Settings-only change builds the wired verification host with the SPI flag, never standalone", () => {
  const rows = withTestTargets(plan([`${N}/ModelPlanSettings/Sources/A.swift`], gAll, gRead), gAll, [`${N}/ModelPlanSettings/Sources/A.swift`], gRead);
  const v = rows.filter((r) => r.dir === `${N}/verification`);
  assert.deepEqual(v.map((r) => r.flags), [SPI_FLAG]);
  assert.ok(rows.some((r) => r.dir === `${N}/ModelPlanAppIntegration` && r.flags === SPI_FLAG));
  assert.ok(!rows.some((r) => r.dir === N), "root does not depend on Settings");
});

test("a change outside desktop/native reaches its dependents inside it; an unrelated package builds only itself", () => {
  assert.deepEqual(dirs(["clients/swift/ModelPlanWire/Sources/W.swift"]).sort(), ["ModelPlanAppIntegration", "ModelPlanAppIntegration+SPI", "ModelPlanSettings", "verification+SPI"].sort());
  assert.deepEqual(dirs([`${N}/ModelPlanCredentialAgent/Sources/C.swift`]), ["ModelPlanCredentialAgent"]);
});

test("the seed builds every standalone package plus the SPI rows", () => {
  const rows = seedPlan(gAll, gRead);
  assert.ok(rows.every((r) => r.mode === "build-tests"));
  assert.deepEqual(rows.filter((r) => r.dir === `${N}/verification`).map((r) => [r.scratch, r.flags]), [["desktop_native_verification_spi", SPI_FLAG]]);
  assert.ok(rows.some((r) => r.flags === SPI_FLAG && r.scratch.endsWith("_spi")));
});

test("invariant: every row a PR can schedule has its products built by the seed in the same configuration", () => {
  const key = (r) => [r.dir, r.scratch, r.flags ?? ""].join("|");
  const seeded = new Set(seedPlan(gAll, gRead).map(key));
  const swift = gAll.filter((f) => f.endsWith(".swift"));
  for (const f of swift) {
    for (const r of withTestTargets(plan([f], gAll, gRead), gAll, [f], gRead)) assert.ok(seeded.has(key(r)), `${f}: ${key(r)} is not seeded`);
  }
});

test("D480: the hosted pool never runs SettingsB5GridTests; the owner pool still does", () => {
  assert.deepEqual([...HOSTED_NEVER_RUN], ["SettingsB5GridTests"]);
  const ownerRows = [
    { dir: "desktop/native/ModelPlanSettings", scratch: "s", mode: "filter", filter: "SettingsB5GridTests|SettingsOtherTests", skip: NEVER_RUN.join("|") },
    { dir: "desktop/native/Only", scratch: "o", mode: "filter", filter: "SettingsB5GridTests", skip: NEVER_RUN.join("|") },
    { dir: "desktop/native/Big", scratch: "b", mode: "skip", filter: "", skip: NEVER_RUN.join("|") },
  ];
  assert.ok(ownerRows.every((r) => !r.skip.includes("SettingsB5GridTests")), "owner rows are untouched");
  const hosted = forHosted(ownerRows);
  assert.equal(hosted[0].filter, "SettingsOtherTests");
  assert.equal(hosted[0].mode, "filter");
  assert.equal(hosted[1].mode, "build-tests", "a package left with no class only builds its tests");
  assert.ok(hosted.every((r) => r.skip.split("|").includes("SettingsB5GridTests") && NEVER_RUN.every((c) => r.skip.split("|").includes(c))));
  assert.equal(ownerRows[0].filter, "SettingsB5GridTests|SettingsOtherTests", "forHosted does not mutate");
});

test("D480: the workflow passes --hosted to the plan only when the pool is hosted", () => {
  const yml = readFileSync(new URL("../../.github/workflows/mac-compile.yml", import.meta.url), "utf8");
  assert.match(yml, /POOL: \$\{\{ steps\.pick\.outputs\.pool \|\| steps\.pr\.outputs\.pool \}\}/);
  assert.match(yml, /hosted=; \[ "\$POOL" != hosted \] \|\| hosted=--hosted/);
  assert.equal((yml.match(/--hosted/g) ?? []).length, 1, "one place, behind the pool test");
  assert.doesNotMatch(yml, /plan\.mjs --seed[^\n]*--hosted/);
});

// D709 / R11 CI-1: the PR head never decides which of its own tests the required Mac leg omits.
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const planScript = resolve(dirname(fileURLToPath(import.meta.url)), "../mac-compile/plan.mjs");
const frozenPath = "desktop/tests/cockpit/rocket-frozen.json";
const TRUSTED_AI = "desktop/native/ModelPlanAppIntegration";

function planFromRepo(baseFrozen, headFrozen, extraClass) {
  const dir = mkdtempSync(join(tmpdir(), "plan-trusted-"));
  try {
    const git = (...a) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8" });
    const put = (f, text) => { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), text); };
    git("init", "-q", "-b", "main");
    put("desktop/native/Package.swift", "");
    put(`${TRUSTED_AI}/Package.swift`, "");
    put(`${TRUSTED_AI}/Tests/T/SkinNeutralTests.swift`, "final class SkinNeutralTests: XCTestCase {}");
    put(`${TRUSTED_AI}/Tests/T/RocketOnlyTests.swift`, "final class RocketOnlyTests: XCTestCase {}");
    if (extraClass) put(`${TRUSTED_AI}/Tests/T/${extraClass}.swift`, `final class ${extraClass}: XCTestCase {}`);
    put(frozenPath, JSON.stringify(baseFrozen));
    git("add", "-A"); git("commit", "-qm", "base");
    const base = git("rev-parse", "HEAD").trim();
    put(`${TRUSTED_AI}/Tests/T/SkinNeutralTests.swift`, "final class SkinNeutralTests: XCTestCase { func testX() {} }");
    put(`${TRUSTED_AI}/Tests/T/RocketOnlyTests.swift`, "final class RocketOnlyTests: XCTestCase { func testY() {} }");
    if (extraClass) put(`${TRUSTED_AI}/Tests/T/${extraClass}.swift`, `final class ${extraClass}: XCTestCase { func testZ() {} }`);
    put(frozenPath, JSON.stringify(headFrozen));
    git("add", "-A"); git("commit", "-qm", "head");
    const out = execFileSync("node", [planScript, base, git("rev-parse", "HEAD").trim()], { cwd: dir, encoding: "utf8" });
    return out.split("\n").map((l) => l.split("\t")).find((c) => c[0] === TRUSTED_AI);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test("D709: a class listed only in the PR head's rocket-frozen.json still runs in the required leg", () => {
  const row = planFromRepo({}, { nativeGuiClasses: ["app-integration:SkinNeutralTests"] });
  assert.equal(row[2], "filter");
  assert.equal(row[3], "RocketOnlyTests|SkinNeutralTests");
  assert.ok(!row[4].includes("SkinNeutralTests"), "the head's own exclusion never reaches the skip pattern");
});

test("D709: a class listed in the trusted base is skipped from the required leg", () => {
  const frozen = { nativeGuiClasses: ["app-integration:RocketOnlyTests"], nativeGuiCases: { "app-integration:SkinNeutralTests/testX": "r" } };
  const row = planFromRepo(frozen, {});
  assert.equal(row[3], "SkinNeutralTests");
  assert.ok(row[4].split("|").includes("^ModelPlanAppIntegrationTests\\.RocketOnlyTests/"));
  assert.ok(row[4].split("|").includes("^ModelPlanAppIntegrationTests\\.SkinNeutralTests/testX$"));
});

test("D709-1: an approved class or case skips exactly that class or case, never a look-alike", () => {
  const frozen = { nativeGuiClasses: ["app-integration:G3CardMarkAndGapTests"], nativeGuiCases: { "app-integration:SkinNeutralTests/testX": "r" } };
  const skip = new RegExp(planFromRepo(frozen, {}, "G3CardMarkAndGapTests")[4]);
  const id = (c, m) => `ModelPlanAppIntegrationTests.${c}/${m}`;
  assert.ok(skip.test(id("G3CardMarkAndGapTests", "testA")), "the approved class is skipped");
  assert.ok(!skip.test(id("TEG3CardMarkAndGapTests", "testA")), "a class that merely ends with the name still runs");
  assert.ok(!skip.test(id("G3CardMarkAndGapTestsMore", "testA")), "a class that merely starts with the name still runs");
  assert.ok(skip.test(id("SkinNeutralTests", "testX")), "the approved case is skipped");
  assert.ok(!skip.test(id("OtherSkinNeutralTests", "testX")), "the same test name in a look-alike class still runs");
  assert.ok(!skip.test(id("SkinNeutralTests", "testXY")), "a longer test name still runs");
});
