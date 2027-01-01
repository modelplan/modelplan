// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { admission, busyReason, guardedBuild, lastSuccesses, manifestsChanged, renewalDue, SEED_SLOTS, SEED_STEP } from "../mac-compile/seed-renew.mjs";
import { parseWorkflowYaml } from "../workflow-policy.mjs";
import { repositoryFiles, testTargets } from "../check-swift-test-targets.mjs";
import { buildPlan } from "../mac-compile/pr.mjs";
import { HOSTED_NEVER_RUN, forHosted, SPI_FLAG, SPI_PACKAGES,withTestTargets, seedPlan, APP_INTEGRATION_MAX_CLASSES, FILTER_MAX, NEVER_RUN, ownerPackage, plan, testClasses, toTsv } from "../mac-compile/plan.mjs";

const HAVE_YAML = !parseWorkflowYaml("a: 1").unavailable;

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

function planSingleChange(name, source, skips) {
  const file = `${AI}/Tests/ModelPlanAppIntegrationTests/${name}.swift`;
  const inputs = { ...aiFiles, [file]: source };
  const rows = plan([file], Object.keys(inputs), (f) => inputs[f], {}, undefined, skips);
  return [rows[0], forHosted(rows)[0]];
}

test("#3970: #3911 at 06de7c6b filters the runtime class and reports the unselected extension", () => {
  const changed = [
    "CommunityCockpitDetailsRealServerTests",
    "DockCodexRuntimeRealServerTests",
    "DockRealDiagnosticsMenuTests",
  ].map((name) => `${AI}/Tests/ModelPlanAppIntegrationTests/${name}.swift`);
  const files = [`${AI}/Package.swift`, ...changed];
  const sources = {
    [`${AI}/Package.swift`]: "",
    [changed[0]]: "extension CommunityCockpitEntryTests { func testNormalEntryReceivesCockpitDetailsFromRealAppServer() {} }",
    [changed[1]]: `@MainActor final class DockCodexRuntimeRealServerTests: XCTestCase {
      func testSameRuntimeMemberUpdatesTheOpenCard() async throws {
        let script = """
          if [ "$1" = app-server ]; then echo '{"id":1}'; fi
          """
      }
      func testR01ExplicitLocalGrantShowsFourThenThreePercentWithSourceTime() async throws {}
      func testR06LocalHistoryChangeReachesTheSameSubscribedMember() async throws {}
    }`,
    [changed[2]]: `#if MODELPLAN_DOCK_REAL_CONTEXT_JOURNEY
    @MainActor final class DockRealDiagnosticsMenuTests: XCTestCase {
      func testD24RealReaderFailureAddsOnlyOneLocalizedDiagnosticsAction() async throws {}
    }
    #endif`,
  };
  const read = (file) => sources[file];
  assert.throws(() => plan(changed, files, read, {}, undefined, {}), /CommunityCockpitDetailsRealServerTests.swift/);
  const rows = plan([changed[1]], files, read, {}, undefined, {});
  const app = toTsv(forHosted(rows)).split("\t");
  assert.deepEqual(app.slice(2, 4), ["filter", "DockCodexRuntimeRealServerTests"]);

  const [ordinary] = plan([changed[1]], files, (file) => file === changed[1]
    ? read(file).replace("XCTestCase {", "XCTestCase { func testOrdinary() {}")
    : read(file), {}, undefined, {});
  assert.deepEqual([ordinary.mode, ordinary.filter], ["filter", "DockCodexRuntimeRealServerTests"]);

  const extension = `${AI}/Tests/More.swift`;
  const [mixed] = plan([changed[1]], [...files, extension], (file) => file === extension
    ? "extension DockCodexRuntimeRealServerTests { func testOrdinary() {} }"
    : read(file), {}, undefined, {});
  assert.deepEqual([mixed.mode, mixed.filter], ["filter", "DockCodexRuntimeRealServerTests"]);
});

for (const journey of ["DockStripRealServerTests", "DockResetRealServerTests"]) {
  test(`#4079: ${journey} needs a trusted reason for its nested disabled guards`, () => {
    const file = (name) => `${AI}/Tests/ModelPlanAppIntegrationTests/${name}.swift`;
    const changed = [file(journey), file("NativeShellBatchTests")];
    const files = [`${AI}/Package.swift`, ...changed];
    const sources = {
      [files[0]]: "",
      [changed[0]]: `/* Header */
        // More comments

        #if MODELPLAN_DOCK_REAL_STRIP_JOURNEY
        final class ${journey}: XCTestCase {
          #if INNER
          func testJourney() {}
          #endif
        }
        #endif

        // End`,
      [changed[1]]: "final class NativeShellBatchTests: XCTestCase { func testOrdinary() {} }",
    };
    for (const paths of [[changed[0]], changed]) {
      const [row] = plan(paths, files, (f) => sources[f], {}, undefined, {});
      assert.equal(row.filter, paths.length === 1 ? "" : "NativeShellBatchTests");
      assert.deepEqual(row.evidence[0], { file: changed[0], excluded: "trusted build flags MODELPLAN_DOCK_REAL_STRIP_JOURNEY" });
      assert.equal(row.mode, paths.length === 1 ? "build-tests" : "filter");
    }
  });
}

test("#4079: a false guard removes only the declarations it covers", () => {
  const file = `${AI}/Tests/Journey.swift`;
  const guarded = "#if !DEBUG\nfinal class Journey: XCTestCase {}\n#endif";
  const ordinary = "final class Ordinary: XCTestCase { func testOrdinary() {} }";
  for (const source of [ordinary + "\n" + guarded, guarded + "\n" + ordinary]) {
    const [row] = plan([file], [...Object.keys(aiFiles), file], () => source, {}, undefined, {});
    assert.deepEqual([row.mode, row.filter], ["filter", "Ordinary"]);
  }
  for (const branch of ["#else", "#elseif OTHER"]) {
    const source = guarded.replace("#endif", branch + "\n" + ordinary + "\n#endif");
    const [row] = plan([file], [...Object.keys(aiFiles), file], () => source, {}, undefined, {});
    assert.deepEqual([row.mode, row.filter], ["filter", "Ordinary"]);
  }
});

test("#4079: a directive in a multiline string cannot hide the following class", () => {
  const source = 'let script = """\n#if !DEBUG\n"""\n#if DEBUG\nclass VisibleTests: XCTestCase {}\n#endif';
  for (const row of planSingleChange("VisibleTests", source, {})) {
    assert.deepEqual([row.mode, row.filter], ["filter", "VisibleTests"]);
  }
});

for (const guard of ["DEBUG && os(macOS)", "canImport(AppKit) // comment"]) {
  test(`#4079: selects the changed class behind #if ${guard}`, () => {
    const source = `#if ${guard}
      final class GuardedTests: XCTestCase { func testVisible() {} }
      #endif`;
    for (const row of planSingleChange("GuardedTests", source, {})) {
      assert.deepEqual([row.mode, row.filter], ["filter", "GuardedTests"]);
    }
  });
}

test("#4079: PluginBridgeTests uses class evidence when raw strings prevent a case scan", () => {
  const pkg = "desktop/native/ModelPlanCockpitWeb";
  const dir = `${pkg}/Tests/ModelPlanCockpitWebTests`;
  const file = `${dir}/PluginBridgeTests.swift`;
  const paths = [`${pkg}/Package.swift`, file, `${dir}/BridgeTests.swift`];
  const read = (f) => readFileSync(new URL(`../../${f}`, import.meta.url), "utf8");
  const rows = plan([file], paths, read);
  for (const [row] of [rows, forHosted(rows)]) {
    assert.equal(row.filter, "BridgeTests");
    assert.deepEqual(row.evidence, [{ file, classes: ["BridgeTests"] }]);
  }
});

test("#4079: a scanned AppIntegration extension selects its declared owner and its own cases", () => {
  const dir = `${AI}/Tests/ModelPlanAppIntegrationTests`;
  const file = `${dir}/EngineSettingsContextOwnerTestTests.swift`;
  const paths = [`${AI}/Package.swift`, file, `${dir}/CommunityCockpitEntryTests.swift`];
  const read = (f) => readFileSync(new URL(`../../${f}`, import.meta.url), "utf8");
  const [row] = forHosted(plan([file], paths, read));
  assert.equal(row.filter, "CommunityCockpitEntryTests");
  assert.deepEqual(row.evidence, [{ file, classes: ["CommunityCockpitEntryTests"],
    cases: ["CommunityCockpitEntryTests/testOwnerTestBuildShowsItsCliVersionInAbout"] }]);
});

test("#4614: a root publication change runs the embedded test targets in the root manifest", () => {
  const inventory = repositoryFiles(fileURLToPath(new URL("../..", import.meta.url)));
  const paths = [...inventory.keys()];
  const read = (file) => inventory.get(file);
  const changed = [`${N}/Sources/ModelPlanCore/PublicPublication.swift`];
  const [row] = forHosted(plan(changed, paths, read));
  assert.equal(row.dir, N);
  assert.equal(row.evidence, undefined);
  assert.notEqual(row.mode, "build-tests");

  const targets = testTargets(read(`${N}/Package.swift`));
  const classes = targets.flatMap(({ path }) => paths
    .filter((file) => file.startsWith(`${N}/${path}/`) && file.endsWith(".swift"))
    .flatMap((file) => testClasses(read(file))));
  assert.ok(classes.includes("FieldFleetPickerTests"));
  const excluded = [...NEVER_RUN, ...HOSTED_NEVER_RUN];
  const missed = classes.filter((name) => !excluded.includes(name)
    && (row.skip.split("|").includes(name) || (row.mode === "filter" && !row.filter.split("|").includes(name))));
  assert.deepEqual(missed, []);
});

test("#4614: only the compiled test needs evidence beside a changed pilot capture", () => {
  const capture = "desktop/native/tools/ci/design-capture-pilot/DesignCapture3515.swift";
  const compiled = "desktop/native/ShellTests/PulsePlacementTests.swift";
  const changed = [capture, compiled];
  const paths = ["desktop/native/Package.swift", ...changed];
  const read = (f) => readFileSync(new URL(`../../${f}`, import.meta.url), "utf8");
  const [row] = forHosted(plan(changed, paths, read));
  assert.deepEqual(row.evidence, [{ file: compiled, classes: ["PulsePlacementTests"] }]);
  assert.equal(row.filter, "PulsePlacementTests");
});

test("#4079: a changed test file with no selection fails even beside a selected class", () => {
  for (const pkg of [AI, "desktop/native/Sub"]) {
    const file = `${pkg}/Tests/EmptyTests.swift`;
    const sibling = `${pkg}/Tests/OtherTests.swift`;
    const inputs = { [`${pkg}/Package.swift`]: "", [file]: "import XCTest",
      [sibling]: "final class OtherTests: XCTestCase { func testOther() {} }" };
    for (const source of ["import XCTest", "extension OtherTests { func helper() {} }"]) {
      inputs[file] = source;
      for (const changed of [[file], [file, sibling]]) {
        assert.throws(() => plan(changed, Object.keys(inputs), (f) => inputs[f]), { message: new RegExp(file) });
      }
    }
  }
});

test("#4079: the production test methods in 6e5ef024b do not name XCTest files", () => {
  const settings = "desktop/native/ModelPlanSettings";
  const key = `${settings}/Sources/ModelPlanSettings/ReaderKey.swift`;
  const backend = `${AI}/Sources/ModelPlanAppIntegration/AppServerReaderKeyBackend.swift`;
  const inputs = {
    ...aiFiles,
    [`${settings}/Package.swift`]: "",
    [key]: "protocol ReaderKeyBackend { func test(_ provider: ReaderKeyProvider) async }\npublic func test() async {}",
    [backend]: "struct AppServerReaderKeyBackend { func test(_ provider: ReaderKeyProvider) async {} }",
    [`${settings}/Sources/ModelPlanSettings/BackendTests.swift`]: "extension ReaderKeyBackend { func test() async {} }",
    [`${settings}/Tests/ReaderKeyTests.swift`]: "final class ReaderKeyTests: XCTestCase {}",
  };
  const changed = [key, backend, `${settings}/Sources/ModelPlanSettings/BackendTests.swift`];
  const tsv = buildPlan({ changed, files: Object.keys(inputs), read: (f) => inputs[f], rocket: {} });
  assert.match(tsv, /ModelPlanSettings\t[^\n]*\tfilter\tReaderKeyTests\t/);
  assert.match(tsv, /ModelPlanAppIntegration\theadless\tbuild-tests\t/);
});

test("#4079: the SPI flag applies only to the test row that actually uses it", () => {
  const source = "#if MODELPLAN_TEST_ONLY_SPI\nfinal class SPITests: XCTestCase {}\n#endif";
  const pkg = "desktop/native/verification";
  const file = `${pkg}/Tests/SPITests.swift`;
  const files = [`${pkg}/Package.swift`, file];
  const [row] = withTestTargets(plan([file], files, () => source), files, [file], () => "");
  assert.deepEqual([row.mode, row.filter, row.flags], ["filter", "SPITests", SPI_FLAG]);
  const web = "desktop/native/ModelPlanCockpitWeb";
  const plugin = `${web}/Tests/ModelPlanCockpitWebTests/PluginDeliveryTests.swift`;
  const inputs = {
    [`${web}/Package.swift`]: "",
    [plugin]: "import XCTest\n" + source.replace("SPITests", "PluginDeliveryTests"),
    [`${web}/Tests/V2BridgeContractTests.swift`]: "final class V2BridgeContractTests: XCTestCase {}",
    "desktop/native/tools/ci/gui-left-out.json": JSON.stringify({ buildFlags: { MODELPLAN_TEST_ONLY_SPI: "PR only" } }),
  };
  const read = (f) => inputs[f];
  const paths = Object.keys(inputs);
  const rows = plan([plugin], paths, read, {}, undefined, {}, { MODELPLAN_TEST_ONLY_SPI: "trusted" });
  const hosted = forHosted(withTestTargets(rows, paths, [plugin], read));
  assert.deepEqual(hosted.map((r) => [r.mode, r.filter, r.flags]), [
    ["filter", "V2BridgeContractTests", undefined], ["build-tests", "", SPI_FLAG],
  ]);
  assert.throws(() => plan([plugin], paths, read, {}, undefined, {}, {}), /PluginDeliveryTests.swift/);
});

test("#4079: a guarded never-run class stays explicitly skipped", () => {
  const source = "#if MODELPLAN_TEST_ONLY_SPI\nfinal class CockpitContextMenuAndReloadTests: XCTestCase {}\n#endif";
  for (const row of planSingleChange("CockpitContextMenuAndReloadTests", source, {})) {
    assert.equal(row.mode, "build-tests");
    assert.ok(row.skip.split("|").includes("CockpitContextMenuAndReloadTests"));
  }
});

test("#3970: the debug build runs a file guarded by #if DEBUG", () => {
  const source = "// Header\n\n#if DEBUG\nfinal class DebugTests: XCTestCase { func testDebug() {} }\n#endif";
  for (const row of planSingleChange("DebugTests", source, {})) {
    assert.deepEqual([row.mode, row.filter], ["filter", "DebugTests"]);
  }
});

test("#4079: uncertain conditions stay in the filter", () => {
  const pkg = "desktop/native/ModelPlanResources";
  const file = `${pkg}/Tests/ModelPlanResourcesTests/SystemResourceReaderTests.swift`;
  const source = `#if canImport(Darwin)
import XCTest
final class SystemResourceReaderTests: XCTestCase {
  func testSavedOffSamplerNeverReadsTicks() {}
}
#endif`;
  const files = [`${pkg}/Package.swift`, file];
  for (const condition of ["canImport(Darwin)", "canImport(AppKit)", "os(macOS)", "DEBUG",
    "CUSTOM_FLAG", "canImport(Darwin) && CUSTOM_FLAG", "DEBUG_EXTRA", "!DEBUG || CUSTOM_FLAG"]) {
    const [row] = plan([file], files, () => source.replace("canImport(Darwin)", condition), {}, undefined, {});
    assert.deepEqual([row.mode, row.filter], ["filter", "SystemResourceReaderTests"], condition);
  }
});

test("#3970: the same guard boundaries apply to a standalone package", () => {
  const file = "desktop/native/Sub/Tests/Guarded.swift";
  const inputs = { "desktop/native/Sub/Package.swift": "", [file]: "#if os(iOS)\nclass Journey: XCTestCase {}\n#endif" };
  assert.throws(() => plan([file], Object.keys(inputs), (f) => inputs[f]), /Guarded.swift/);
});

test("#3386: changing only SettingsWindowCaptureTests builds tests in both pools", () => {
  const source = "final class SettingsWindowCaptureTests: XCTestCase { func testCaptureSettingsWindowWhenRequested() {} }";
  const skips = { "SettingsWindowCaptureTests/testCaptureSettingsWindowWhenRequested": "opt-in" };
  for (const row of planSingleChange("SettingsWindowCaptureTests", source, skips)) {
    assert.deepEqual([row.mode, row.filter], ["build-tests", ""]);
  }
  for (const row of planSingleChange("SettingsWindowCaptureTests", source, {})) {
    assert.deepEqual([row.mode, row.filter], ["filter", "SettingsWindowCaptureTests"]);
  }
});

test("#3386: G1SettingsJourneys keeps its ordinary tests after the nested Acknowledgments class", () => {
  const source = `final class G1SettingsJourneys: XCTestCase {
    func testHostedDesignCaptureSettingsGeneral() {}
    final class Acknowledgments {}
    func testOrdinary() {}
  }`;
  const skips = { "G1SettingsJourneys/testHostedDesignCaptureSettingsGeneral": "opt-in" };
  for (const row of planSingleChange("G1SettingsJourneys", source, skips)) {
    assert.deepEqual([row.mode, row.filter], ["filter", "G1SettingsJourneys"]);
  }
});

test("#3386: ambiguous ownership keeps the class in the filter", () => {
  const file = `${AI}/Tests/Capture.swift`;
  const inputs = {
    [`${AI}/Package.swift`]: "",
    [file]: "final class Capture: XCTestCase { func testListed() {} }",
    [`${AI}/Tests/More.swift`]: "extension Capture where Self: Protocol { func testOrdinary() {} }",
  };
  const [row] = plan([file], Object.keys(inputs), (f) => inputs[f], {}, undefined, { "Capture/testListed": "opt-in" });
  assert.deepEqual([row.mode, row.filter], ["filter", "Capture"]);
});

test("#3386: only classes with at least one case and no ordinary cases leave the filter", () => {
  const file = `${AI}/Tests/Capture.swift`;
  const inputs = {
    ...aiFiles,
    [file]: [
      "final class Capture: XCTestCase { func testOne() {} func testTwo() {} }",
      "final class Mixed: XCTestCase { func testOne() {} }",
      "final class Empty: XCTestCase {}",
    ].join("\n"),
    [`${AI}/Tests/More.swift`]: "extension Mixed { func testOrdinary() {} }",
  };
  const skips = { "Capture/testOne": "opt-in", "Capture/testTwo": "opt-in", "Mixed/testOne": "opt-in", "Empty/testOld": "opt-in" };
  const [row] = plan([file], Object.keys(inputs), (f) => inputs[f], {}, undefined, skips);
  assert.deepEqual([row.mode, row.filter], ["filter", "Empty|Mixed"]);
  const [ordinary] = plan([file], Object.keys(inputs), (f) => inputs[f], {}, undefined, {});
  assert.equal(ordinary.filter, "Capture|Empty|Mixed");
});

test("AppIntegration broad source change builds tests only", () => {
  const rows = plan([`${AI}/Sources/X/X.swift`], Object.keys(aiFiles), aiRead);
  assert.deepEqual(rows.map((r) => [r.mode, r.filter]), [["build-tests", ""]]);
});

test("AppIntegration touched test file filters on its own classes", () => {
  const rows = plan([`${AI}/Tests/AAATests.swift`, `${AI}/Sources/X/X.swift`], Object.keys(aiFiles), aiRead);
  assert.deepEqual(rows.map((r) => [r.mode, r.filter]), [["filter", "AAATests"]]);
});

test("#4079: #2976 filters eight classes, builds nine and still reports an empty changed file", () => {
  const names = ["CancellationPresentationTests", "CommunityLoginServiceAdapterTests", "ConnectionIntegrationTests",
    "ConsentCoreQ2Tests", "ConsentHostDisplayTests", "D41KeychainJourneyTests", "D726ReaderRouteJourneys",
    "DockRequestedHelpLayoutTests", "ReaderKeyNormalEntryTests"];
  const changed = names.map((name) => `${AI}/Tests/${name}.swift`);
  const empty = `${AI}/Tests/EmptyTests.swift`;
  const inputs = { ...aiFiles, [empty]: "import XCTest" };
  for (const [i, f] of changed.entries()) inputs[f] = `final class ${names[i]}: XCTestCase { func testOne() {} }`;
  const hosted = (paths) => buildPlan({ changed: paths, files: Object.keys(inputs), read: (f) => inputs[f], rocket: {} })
    .split("\n").find((row) => row.startsWith(AI + "\t")).split("\t").slice(2, 4);
  assert.equal(APP_INTEGRATION_MAX_CLASSES, 8);
  assert.deepEqual(hosted(changed.slice(0, 8)), ["filter", names.slice(0, 8).sort().join("|")]);
  assert.deepEqual(hosted(changed), ["build-tests", "-"]);
  assert.throws(() => hosted([...changed, empty]), /EmptyTests.swift/);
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

test("#3027: CockpitWeb's test targets are also built with the SPI flag, as the merge group compiles them", () => {
  assert.ok(SPI_PACKAGES.includes(`${N}/ModelPlanCockpitWeb`));
  const web = `${N}/ModelPlanCockpitWeb`;
  const f = { [`${web}/Package.swift`]: "", [`${web}/Tests/T.swift`]: "final class CockpitTests: XCTestCase {}" };
  const changed = [`${web}/Tests/T.swift`];
  const rows = withTestTargets(plan(changed, Object.keys(f), (p) => f[p]), Object.keys(f), changed, (p) => f[p]);
  assert.deepEqual(rows.map((r) => [r.scratch, r.mode, r.filter, r.flags ?? ""]), [
    ["desktop_native_ModelPlanCockpitWeb", "filter", "CockpitTests", ""],
    ["desktop_native_ModelPlanCockpitWeb_spi", "build-tests", "", SPI_FLAG], // build only, no test run
  ]);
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
  assert.doesNotMatch(yml, /--hosted/, "mac-compile.yml compiles on the compile Macs only");
  const rows = buildPlan({ changed: [`${N}/ModelPlanSettings/Sources/A.swift`], files: gAll, read: gRead, rocket: {} }).split("\n").map((row) => row.split("\t"));
  assert.ok(rows.length > 2);
  assert.ok(rows.every((row) => row[4].split("|").includes("SettingsB5GridTests")), "every row of the pull request job leaves the class out");
});

// D709 / R11 CI-1: the PR head never decides which of its own tests the required Mac leg omits.

const planScript = resolve(dirname(fileURLToPath(import.meta.url)), "../mac-compile/plan.mjs");
const frozenPath = "desktop/tests/cockpit/rocket-frozen.json";
const TRUSTED_AI = "desktop/native/ModelPlanAppIntegration";

function planFromRepo(baseFrozen, headFrozen, extraClass, baseSkips, headSkips, partitionSkips, flags) {
  const leftOut = "desktop/native/tools/ci/gui-left-out.json";
  const partition = "desktop/native/tools/ci/native-test-partition.json";
  const dir = mkdtempSync(join(tmpdir(), "plan-trusted-"));
  try {
    const git = (...a) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8" });
    const put = (f, text) => { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), text); };
    const putPartition = (allowedSkips) => put(partition, JSON.stringify({ packages: { "app-integration": { allowedSkips } } }));
    git("init", "-q", "-b", "main");
    put("desktop/native/Package.swift", "");
    put(`${TRUSTED_AI}/Package.swift`, "");
    put(`${TRUSTED_AI}/Tests/T/SkinNeutralTests.swift`, "final class SkinNeutralTests: XCTestCase {}");
    put(`${TRUSTED_AI}/Tests/T/RocketOnlyTests.swift`, "final class RocketOnlyTests: XCTestCase {}");
    if (extraClass) put(`${TRUSTED_AI}/Tests/T/${extraClass}.swift`, `final class ${extraClass}: XCTestCase {}`);
    if (baseSkips) put(leftOut, JSON.stringify({ skips: baseSkips }));
    if (flags) put(leftOut, JSON.stringify({ skips: {}, buildFlags: flags.base }));
    if (partitionSkips) putPartition(partitionSkips.base);
    put(frozenPath, JSON.stringify(baseFrozen));
    git("add", "-A"); git("commit", "-qm", "base");
    const base = git("rev-parse", "HEAD").trim();
    put(`${TRUSTED_AI}/Tests/T/SkinNeutralTests.swift`, "final class SkinNeutralTests: XCTestCase { func testX() {} }");
    put(`${TRUSTED_AI}/Tests/T/RocketOnlyTests.swift`, "final class RocketOnlyTests: XCTestCase { func testY() {} }");
    if (extraClass) put(`${TRUSTED_AI}/Tests/T/${extraClass}.swift`, `final class ${extraClass}: XCTestCase { func testZ() {} }`);
    if (headSkips) put(leftOut, JSON.stringify({ skips: headSkips }));
    if (flags) {
      put(leftOut, JSON.stringify({ skips: {}, buildFlags: flags.head }));
      put(`${TRUSTED_AI}/Tests/T/PluginDeliveryTests.swift`, "#if MODELPLAN_TEST_ONLY_SPI\nclass PluginDeliveryTests: XCTestCase {}\n#endif");
    }
    if (partitionSkips) putPartition(partitionSkips.head);
    put(frozenPath, JSON.stringify(headFrozen));
    git("add", "-A"); git("commit", "-qm", "head");
    const out = execFileSync("node", [planScript, base, git("rev-parse", "HEAD").trim()], { cwd: dir, encoding: "utf8" });
    return out.split("\n").map((l) => l.split("\t")).find((c) => c[0] === TRUSTED_AI);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test("#3386: the CLI takes opt-in cases from the base even when the head changes the list", () => {
  const row = planFromRepo({}, {}, undefined, { "RocketOnlyTests/testY": "opt-in" }, { "SkinNeutralTests/testX": "opt-in" });
  assert.deepEqual(row.slice(2, 4), ["filter", "SkinNeutralTests"]);
});

test("#4079: a head-only SPI entry cannot excuse a changed file", () => {
  const spi = { MODELPLAN_TEST_ONLY_SPI: "SPI tests run separately" };
  const replay = (flags) => planFromRepo({}, {}, undefined, undefined, undefined, undefined, flags);
  assert.match(replay({ base: spi, head: {} })[6], /PluginDeliveryTests.swift.*MODELPLAN_TEST_ONLY_SPI/);
  assert.throws(() => replay({ base: {}, head: spi }), /PluginDeliveryTests.swift/);
});

test("#4079: only the trusted base can excuse every changed capture", () => {
  const captures = { "RocketOnlyTests/testY": "opt-in capture", "SkinNeutralTests/testX": "opt-in capture" };
  assert.deepEqual(planFromRepo({}, {}, undefined, captures, {}).slice(2, 4), ["build-tests", "-"]);
  assert.deepEqual(planFromRepo({}, {}, undefined, {}, captures).slice(2, 4), ["filter", "RocketOnlyTests|SkinNeutralTests"]);
});

test("#3970: neither base nor head partition skips remove a class from the CLI filter", () => {
  const rule = { leg: "headless", reason: "requires the real synthetic-test CLI supplied and required by the U11 workflow" };
  const row = planFromRepo({}, {}, undefined, undefined, undefined, {
    base: { "RocketOnlyTests/testY": rule },
    head: { "SkinNeutralTests/testX": rule },
  });
  assert.deepEqual(row.slice(2, 4), ["filter", "RocketOnlyTests|SkinNeutralTests"]);
});

test("CR-4090c: the remaining frozen class needs no outcome beside a runnable sibling", () => {
  const file = `${TRUSTED_AI}/Tests/ModelPlanAppIntegrationTests/DockWorkingHostInjectionTests.swift`;
  const sibling = file.replace("DockWorkingHostInjectionTests", "OtherTests");
  const inputs = {
    [`${TRUSTED_AI}/Package.swift`]: "",
    [file]: "final class DockWorkingHostInjectionTests: XCTestCase { func testWorking() {} }",
    [sibling]: "final class OtherTests: XCTestCase { func testOther() {} }",
  };
  const frozen = { nativeGuiClasses: ["app-integration:DockWorkingHostInjectionTests"] };
  const rows = (changed) => plan(changed, Object.keys(inputs), (path) => inputs[path], frozen);
  for (const pool of [(result) => result, forHosted]) {
    const [alone] = pool(rows([file]));
    assert.equal(alone.mode, "build-tests");
    assert.match(alone.skip, /DockWorkingHostInjectionTests/);
    assert.deepEqual(alone.evidence, [{ file, excluded: "trusted frozen classes DockWorkingHostInjectionTests" }]);
    const [mixed] = pool(rows([file, sibling]));
    assert.equal(mixed.filter, "OtherTests");
    assert.deepEqual(mixed.evidence, [
      { file, excluded: "trusted frozen classes DockWorkingHostInjectionTests" },
      { file: sibling, classes: ["OtherTests"] },
    ]);
  }
});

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

test("seed renewal follows manifest changes on main, including a change that was reverted", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "seed-main-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-c", "user.name=Seed test", "-c", "user.email=seed@example.com", ...args],
    { cwd, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" }).trim();
  git("init", "-b", "main");
  const engine = "clients/swift/ModelPlanEngineClient";
  const layout = "desktop/shared/te/layout";
  const unrelated = "clients/swift/Unrelated";
  const commit = (file, contents = "changed") => {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file), contents);
    git("add", file);
    git("commit", "-m", file);
    return git("rev-parse", "HEAD");
  };
  commit(`${AI}/Package.swift`, `dependencies: [.package(path: "../../../${engine}"), .package(path: "../../shared/te/layout")]`);
  commit(`${engine}/Package.swift`, "// Engine client");
  commit(`${layout}/Package.swift`, "// Layout");
  const base = commit(`${unrelated}/Package.swift`, "// Unrelated");
  const code = commit("desktop/native/sub/Code.swift");
  const webManifest = commit("desktop/web/Package.swift");
  assert.equal(manifestsChanged(base, webManifest, cwd), false);
  const lockfile = commit("desktop/native/sub/Package.resolved");
  assert.equal(manifestsChanged(code, lockfile, cwd), true);
  git("revert", "--no-edit", lockfile);
  assert.equal(manifestsChanged(code, git("rev-parse", "HEAD"), cwd), true);
  const rootManifest = commit("desktop/native/Package.swift");
  assert.equal(manifestsChanged(`${rootManifest}^`, rootManifest, cwd), true);

  const now = Date.UTC(2026, 11, 16, 8, 17);
  for (const [file, expected] of [
    [`${unrelated}/Package.swift`, false],
    [`${engine}/Package.swift`, true],
    [`${layout}/Package.swift`, true],
    [`${layout}/Package.resolved`, true],
  ]) {
    const head = commit(file);
    const last = { sha: `${head}^`, finished: now - 86_400_000 };
    assert.equal(renewalDue({ now, last, changed: (sha) => manifestsChanged(sha, head, cwd) }), expected, file);
  }
});

test("seed renewal waits when current and renews by seven days without changes", () => {
  const now = Date.UTC(2026, 11, 16, 8, 17);
  const day = 86_400_000;
  const current = { sha: "main", finished: now - day };
  const unchanged = () => false;
  assert.equal(renewalDue({ now, changed: unchanged }), true);
  assert.equal(renewalDue({ now, last: current, changed: unchanged }), false);
  assert.equal(renewalDue({ now, last: current, changed: (sha) => sha === "main" }), true);
  assert.equal(renewalDue({ now, last: { ...current, finished: now - 6 * day + 1 }, changed: unchanged }), false);
  assert.equal(renewalDue({ now, last: { ...current, finished: now - 6 * day - 1 }, changed: unchanged }), true);
  assert.equal(renewalDue({ now, last: { ...current, finished: now - 7 * day }, changed: unchanged }), true);
});

test("seed renewal defers for a waiting owner compile or an active train", async () => {
  const run = (id, display_title = "mac-compile PR #1 @ head") => ({ id, display_title, run_attempt: 1 });
  const read = ({ trains = [], compiles = [], jobs = [] }) => async (query, key) => {
    if (key === "jobs") return jobs;
    if (query.includes("train.yml") && query.endsWith("status=in_progress")) return trains;
    if (query.includes("mac-compile.yml") && query.endsWith("status=queued")) return compiles;
    return [];
  };
  assert.match(await busyReason(read({ trains: [run(3)] }), 1), /train/);
  assert.match(await busyReason(read({ compiles: [run(2)], jobs: [{ name: "compile", status: "queued" }] }), 1), /owner compile/);
  assert.match(await busyReason(read({ compiles: [run(2)] }), 1), /routing is pending/);
  assert.equal(await busyReason(read({ compiles: [run(2)], jobs: [{ name: "compile", status: "completed", conclusion: "skipped" }] }), 1), null);
  assert.equal(await busyReason(read({ compiles: [run(1), run(2, "mac-compile seed")] }), 1), null);
  await assert.rejects(busyReason(async () => { throw new Error("Actions unavailable"); }, 1), /unavailable/);
});

test("seed history accepts a successful Mac build and ignores a skipped one", async () => {
  const now = Date.UTC(2026, 11, 16, 8, 17);
  const sha = "a".repeat(40);
  const finished = now - 1000;
  const read = async (url, key) => {
    if (key === "workflow_runs") {
      assert.match(url, /branch=main&status=success&/);
      if (url.includes("event=workflow_dispatch")) return [];
      return [
        { id: 11, run_attempt: 1, display_title: "mac-compile seed", head_sha: "b".repeat(40) },
        { id: 10, run_attempt: 2, display_title: "mac-compile seed", head_sha: sha },
      ];
    }
    if (url === "/actions/runs/11/attempts/1/jobs") return [{ name: "compile", conclusion: "skipped" }];
    assert.equal(url, "/actions/runs/10/attempts/2/jobs");
    return [{ name: "compile", conclusion: "success", completed_at: new Date(finished).toISOString() }];
  };
  assert.deepEqual((await lastSuccesses(read, now, 12)).get(null), { sha, finished });
});

// Synthetic Actions history for two runner slots. Each entry: [slot, days ago, job conclusion, renewal step conclusion, runner ID].
const NOW = Date.UTC(2026, 11, 16, 8, 17);
const [ONE, TWO] = SEED_SLOTS;
function slotHistory(entries, { train = [], compiles = [], jobs: otherJobs = [] } = {}) {
  const runs = entries.map((_, i) => ({ id: 100 + i, run_attempt: 1, display_title: "mac-compile seed", head_sha: String(i + 1).repeat(40) }));
  return async (url, key) => {
    if (key === "workflow_runs") {
      if (url.includes("train.yml")) return url.endsWith("status=in_progress") ? train : [];
      if (!url.includes("created=")) return url.endsWith("status=queued") ? compiles : [];
      // As the API does, list a run only under its own status: a failed or unfinished job makes the run so.
      return url.includes("event=schedule")
        ? runs.filter((_, i) => url.includes(`&status=${entries[i][2] ?? "in_progress"}&`)) : [];
    }
    const id = Number(/runs\/(\d+)\//.exec(url)[1]);
    if (id < 100) return otherJobs;
    const [slot, days, conclusion, step = conclusion, runner = slot === ONE ? 11 : 22] = entries[id - 100];
    return [{ name: `seed (${slot})`, runner_id: runner, labels: ["self-hosted", "modelplan-compile", slot], conclusion,
      completed_at: conclusion ? new Date(NOW - days * 86_400_000).toISOString() : null,
      steps: [{ name: SEED_STEP, conclusion: step }] }];
  };
}
const slotAdmission = (read, env = {}) => admission({ read, now: NOW, changed: () => false,
  env: { GITHUB_EVENT_NAME: "schedule", GITHUB_RUN_ID: "1", SEED_SLOTS: "true", ...env } });

test("two runner slots: the stale one is renewed while the other is fresh", async () => {
  assert.deepEqual(await slotAdmission(slotHistory([[ONE, 1, "success"], [TWO, 8, "success"]])), { reason: null, due: [TWO] });
  assert.deepEqual(await slotAdmission(slotHistory([[ONE, 8, "success"], [TWO, 1, "success"]])), { reason: null, due: [ONE] });
  assert.deepEqual(await slotAdmission(slotHistory([[ONE, 1, "success"], [TWO, 1, "success"]])), { reason: "the seed is current", due: [] });
  assert.deepEqual(await slotAdmission(slotHistory([[ONE, 1, "success"]])), { reason: null, due: [TWO] });
});

// The live inventory as runner-inventory.yml hands it to the planner: the runner IDs that hold each slot label now.
const holding = (one, two) => ({ RUNNER_INVENTORY: JSON.stringify({ at: NOW, pools: {}, seed_slots: { [ONE]: one, [TWO]: two } }) });

test("#2259: a replacement runner does not inherit the seed freshness of the runner it replaced", async () => {
  const fresh = [[ONE, 1, "success"], [TWO, 1, "success"]];
  assert.deepEqual(await slotAdmission(slotHistory(fresh), holding([11], [22])), { reason: "the seed is current", due: [] });
  assert.deepEqual(await slotAdmission(slotHistory(fresh), holding([11], [33])), { reason: null, due: [TWO] }, "slot 2 moved to runner 33");
  const renewed = [...fresh, [TWO, 0, "success", "success", 33]];
  assert.deepEqual((await slotAdmission(slotHistory(renewed), holding([11], [33]))).due, [], "the replacement's own renewal counts");
  assert.deepEqual((await slotAdmission(slotHistory(renewed), holding([11], [22]))).due, [], "the first runner took its slot back");
  assert.deepEqual((await slotAdmission(slotHistory(fresh), holding([22], [11]))).due, [ONE, TWO], "swapped labels");
  assert.deepEqual((await slotAdmission(slotHistory([[ONE, 1, "success"], [TWO, 8, "success"], [TWO, 1, "success", "success", 99]]), holding([11], [22]))).due, [TWO],
    "a newer renewal by another runner does not hide that this one's is stale");
  assert.deepEqual((await slotAdmission(slotHistory(fresh), holding([11], [22, 33]))).due, [TWO], "every runner that can take the leg needs a renewal");
});

test("#2259: a slot no runner holds is not queued, and without live identities the slot history still decides", async () => {
  assert.deepEqual((await slotAdmission(slotHistory([]), holding([11], []))).due, [ONE], "nothing could take slot 2's leg");
  const history = [[ONE, 1, "success"], [TWO, 8, "success"]];
  for (const inventory of [undefined, "", "{", JSON.stringify({ at: NOW, error: "runner group 3: HTTP 401" }), JSON.stringify({ at: NOW, pools: {} }),
    JSON.stringify({ at: NOW, seed_slots: { [ONE]: "11", [TWO]: [null] } })]) {
    assert.deepEqual((await slotAdmission(slotHistory(history), { RUNNER_INVENTORY: inventory })).due, [TWO], String(inventory));
  }
});

test("a pending, failed, skipped or no-op renewal does not advance a slot, and the other slot's success still counts", async () => {
  for (const [conclusion, step] of [[null, null], ["failure", "failure"], ["cancelled", "cancelled"], ["skipped", "skipped"], ["success", "skipped"]]) {
    const read = slotHistory([[ONE, 1, "success"], [TWO, 8, "success"], [TWO, 0, conclusion, step]]);
    assert.deepEqual((await slotAdmission(read)).due, [TWO], `${conclusion}/${step}`);
  }
  // Another slot's success, however new, is not evidence for this one.
  const last = await lastSuccesses(slotHistory([[ONE, 0, "success"], [TWO, 8, "success"]]), NOW, 1, SEED_SLOTS);
  assert.equal(last.get(TWO).finished, NOW - 8 * 86_400_000);
  assert.equal(last.get(TWO).sha, "2".repeat(40), "each slot keeps the main SHA it was built from");
});

test("a slot's success counts inside a run whose other leg failed or is still pending", async () => {
  for (const status of ["failure", "cancelled", "in_progress", "queued"]) {
    const read = async (url, key) => {
      if (key === "workflow_runs") {
        return url.includes("event=schedule") && url.includes(`&status=${status}&`)
          ? [{ id: 7, run_attempt: 1, display_title: "mac-compile seed", head_sha: "a".repeat(40) }] : [];
      }
      return [{ labels: [ONE], conclusion: "success", completed_at: new Date(NOW - 1000).toISOString(), steps: [{ name: SEED_STEP, conclusion: "success" }] },
        { labels: [TWO], conclusion: status === "failure" ? "failure" : null, completed_at: null, steps: [] }];
    };
    const last = await lastSuccesses(read, NOW, 1, SEED_SLOTS);
    assert.deepEqual([...last.keys()], [ONE], status);
  }
});

test("retrying one failed leg keeps the other slot's success from the earlier attempt", async () => {
  const run = { id: 7, run_attempt: 2, display_title: "mac-compile seed", head_sha: "a".repeat(40) };
  const leg = (slot, conclusion, days = 0) => ({ labels: [slot], conclusion, steps: [{ name: SEED_STEP, conclusion }],
    completed_at: conclusion ? new Date(NOW - days * 86_400_000).toISOString() : null });
  for (const [status, retry, due] of [["in_progress", null, [TWO]], ["success", "success", []]]) {
    const second = leg(TWO, retry);
    const read = async (url, key) => {
      if (key === "workflow_runs") return url.includes("created=") && url.includes("event=schedule") && url.includes(`&status=${status}&`) ? [run] : [];
      if (url === "/actions/runs/7/jobs?filter=all") return [leg(ONE, "success"), leg(TWO, "failure"), second];
      return url === "/actions/runs/7/attempts/2/jobs" ? [second] : [];
    };
    assert.deepEqual((await slotAdmission(read)).due, due, status);
  }
});

test("slot renewals keep the priority of PR compiles and the main train; a dispatch renews every slot", async () => {
  const stale = [[ONE, 8, "success"]];
  assert.deepEqual(await slotAdmission(slotHistory(stale, { train: [{ id: 3 }] })), { reason: "the main train is active", due: [] });
  const waiting = { compiles: [{ id: 2, run_attempt: 1, display_title: "mac-compile PR #1 @ head" }], jobs: [{ name: "compile", status: "queued" }] };
  assert.match((await slotAdmission(slotHistory(stale, waiting))).reason, /owner compile/);
  // The arriving PR that the selector leaves on the owner pool is what stops a running renewal, before it has a runner.
  assert.match(await busyReason(slotHistory([], waiting), 1), /owner compile/);
  const dispatch = { GITHUB_EVENT_NAME: "workflow_dispatch" };
  assert.deepEqual(await slotAdmission(slotHistory([[ONE, 1, "success"]]), dispatch), { reason: null, due: SEED_SLOTS });
  assert.deepEqual(await slotAdmission(slotHistory([]), { ...dispatch, SEED_SLOTS: "false" }), { reason: null, due: [null] });
});

test("the workflow's seed matrix, step name and per-slot concurrency match the planner", () => {
  const yml = readFileSync(new URL("../../.github/workflows/mac-compile.yml", import.meta.url), "utf8");
  const job = yml.slice(yml.indexOf("\n  seed:\n"), yml.indexOf("\n  report:\n"));
  assert.ok(job.includes(`slot: [${SEED_SLOTS.join(", ")}]`));
  assert.ok(job.includes(`- name: ${SEED_STEP}\n`));
  assert.ok(job.includes("group: mac-compile-seed-${{ matrix.slot }}"));
  assert.equal(job.match(/if: contains\(fromJSON\(needs\.plan\.outputs\.seed_slots\), matrix\.slot\)/g).length, job.match(/^      - /gm).length, "a current slot runs no step");
  assert.match(yml, /run: \$\{\{ steps\.seed\.outputs\.slots != '' && 'false' \|\| steps\.plan\.outputs\.run \}\}/);
});

test("#2260: a seed leg exists only for a due slot, out of the literal runner labels", { skip: !HAVE_YAML && "PyYAML is unavailable" }, () => {
  const { jobs } = parseWorkflowYaml(readFileSync(new URL("../../.github/workflows/mac-compile.yml", import.meta.url), "utf8")).doc;
  const { slot, exclude, ...rest } = jobs.seed.strategy.matrix;
  assert.deepEqual([slot, rest], [SEED_SLOTS, {}], "the labels stay a literal list");
  // Evaluate the workflow's own expressions, as GitHub does before any leg asks for a runner.
  const legs = (due) => {
    const needs = { plan: { outputs: { seed_slots: JSON.stringify(due) } } };
    const evaluate = (text) => new Function("needs", "fromJSON", "contains", `return (${text.slice(3, -2)});`)(needs, JSON.parse, (list, item) => list.includes(item));
    const excluded = (exclude ?? []).map((entry) => evaluate(entry.slot));
    return slot.filter((label) => !excluded.includes(label));
  };
  assert.deepEqual(legs([TWO]), [TWO], "slot 1 is current: no job waits for its runner, online or not");
  assert.deepEqual(legs([ONE]), [ONE]);
  assert.deepEqual(legs(SEED_SLOTS), SEED_SLOTS);
});

test("#2259: the nightly planner reads who holds each slot, only while per-slot renewal is on", { skip: !HAVE_YAML && "PyYAML is unavailable" }, () => {
  const { jobs } = parseWorkflowYaml(readFileSync(new URL("../../.github/workflows/mac-compile.yml", import.meta.url), "utf8")).doc;
  assert.equal(jobs.plan.steps.find((step) => step.id === "seed").env.RUNNER_INVENTORY, "${{ needs.inventory.outputs.inventory }}");
  const reads = (event_name, slots, seed = false) => Boolean(new Function("github", "vars", "inputs", `return (${jobs.inventory.if.slice(3, -2)});`)(
    { repository: "modelplan/modelplan", ref: "refs/heads/main", event_name, event: { workflow_run: {} } }, { MAC_CI_SEED_SLOTS: slots }, { pool: "auto", seed }));
  assert.equal(reads("schedule", "on"), true);
  assert.equal(reads("schedule", ""), false);
  assert.equal(reads("workflow_dispatch", "on", true), false, "a dispatched seed renews every slot");
  assert.equal(reads("workflow_dispatch", "on"), false, "#3032: a hand-started compile names the compile Macs; no pool is picked");
});

test("a running seed stops for new priority work and keeps its API token out of the build", { timeout: 10_000 }, async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "seed-stop-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const started = join(cwd, "started");
  const script = "require('fs').writeFileSync(process.argv[1], String(process.env.GH_TOKEN)); setTimeout(() => {}, 5000);";
  const check = async () => existsSync(started) ? "an owner compile is waiting" : null;
  const result = await guardedBuild(process.execPath, ["-e", script, started], { ...process.env, GH_TOKEN: "fixture" }, check, 20);
  assert.equal(result, 1);
  assert.equal(readFileSync(started, "utf8"), "undefined");
});
