# SPDX-License-Identifier: MIT
import contextlib
import io
import json
import re
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import native_test_partition as partition

ROOT = Path(__file__).resolve().parents[4]
MANIFEST = partition.load_manifest()
PKG = {
    "testModule": "Mod",
    "testSources": "Tests",
    "preexistingSkip": ["GeneratedPortTests"],
    "headless": ["Fast"],
    "allowedSkips": {"Fast/testEnvGated": {"leg": "headless", "reason": "synthetic"},
                     "Window/testHostedOnly": {"leg": "gui", "reason": "synthetic"}},
}
LISTED = ["Mod.Fast/testA", "Mod.Fast/testEnvGated", "Mod.FastLater/testB", "Mod.Window/testC",
          "Mod.Window/testHostedOnly", "Contract.GeneratedPortTests/testD"]


def log(cases):
    return "\n".join(f"Test Case '-[{c.replace('/', ' ')}]' {s} (0.001 seconds)." for c, s in cases)


class PlanTests(unittest.TestCase):
    def test_frozen_tests_are_excluded_and_the_report_leg_is_rejected(self):
        pkg = {**PKG, "rocketReport": ["FastLater", "Window/testC"]}
        _, required, _ = partition.plan(pkg, LISTED, "gui")
        self.assertEqual(required, ["Mod.Window/testHostedOnly"])
        with self.assertRaisesRegex(partition.PartitionError, "unknown leg"):
            partition.plan(pkg, LISTED, "rocket-report")

    def test_legs_partition_the_listed_suite_exactly(self):
        _, gui, summary = partition.plan(PKG, LISTED, "gui")
        _, headless, _ = partition.plan(PKG, LISTED, "headless")
        self.assertEqual(headless, ["Mod.Fast/testA", "Mod.Fast/testEnvGated"])
        # Prefix look-alikes and new classes stay on the GUI leg; pre-existing exclusions run nowhere.
        self.assertEqual(gui, ["Mod.FastLater/testB", "Mod.Window/testC", "Mod.Window/testHostedOnly"])
        self.assertEqual(summary, {"suite": 5, "gui": 3, "headless": 2})

    def test_both_legs_use_one_selector_as_filter_and_skip(self):
        gui_args, _, _ = partition.plan(PKG, LISTED, "gui")
        headless_args, _, _ = partition.plan(PKG, LISTED, "headless")
        self.assertEqual(gui_args, ["--skip", "GeneratedPortTests", "--skip", r"^Mod\.(Fast)/"])
        self.assertEqual(headless_args, ["--skip", "GeneratedPortTests", "--filter", r"^Mod\.(Fast)/"])

    def test_stale_headless_class_fails(self):
        with self.assertRaisesRegex(partition.PartitionError, "Gone"):
            partition.plan({**PKG, "headless": ["Fast", "Gone"]}, LISTED, "headless")

    def test_list_parser_ignores_build_noise(self):
        text = "Building for debugging...\n[3/4] Compiling\nMod.Fast/testA\nBuild complete!\n"
        self.assertEqual(partition.listed_ids(text, "Mod"), ["Mod.Fast/testA"])
        with self.assertRaises(partition.PartitionError):
            partition.listed_ids("Build complete!\n", "Mod")


class VerifyTests(unittest.TestCase):
    def setUp(self):
        _, self.expected, _ = partition.plan(PKG, LISTED, "headless")

    def test_exact_execution_passes(self):
        text = log([("Mod.Fast/testA", "passed"), ("Mod.Fast/testEnvGated", "skipped")])
        self.assertEqual(partition.verify(PKG, self.expected, text, "headless"), [])

    def test_missing_extra_failed_and_unlisted_skips_fail(self):
        text = log([("Mod.Fast/testA", "skipped"), ("Mod.Window/testC", "passed")])
        errors = partition.verify(PKG, self.expected, text, "headless")
        self.assertTrue(any("not executed: Mod.Fast/testEnvGated" in e for e in errors))
        self.assertTrue(any("belongs to the other leg" in e and "Window/testC" in e for e in errors))
        self.assertTrue(any("skipped without an allowed-skip entry" in e and "Fast/testA" in e for e in errors))
        self.assertTrue(any("failed: Mod.Fast/testA" in e for e in
                            partition.verify(PKG, self.expected, log([("Mod.Fast/testA", "failed"), ("Mod.Fast/testEnvGated", "passed")]), "headless")))

    def test_repository_admits_exactly_the_deferred_settings_and_capture_skips_on_the_gui_leg(self):
        pkg = MANIFEST["packages"]["app-integration"]
        source = (ROOT / "desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/G1SettingsJourneys.swift").read_text()
        methods = re.findall(r"func (testG1_\w+)\(\) async throws \{(.*?)\n    \}\n", source, re.S)
        deferred = sorted(name for name, body in methods if "throw XCTSkip(" in body)
        complete = sorted(name for name, body in methods if "throw XCTSkip(" not in body)
        admitted = sorted(k.split("/", 1)[1] for k in pkg["allowedSkips"] if k.startswith("G1SettingsJourneys/"))
        capture = "testHostedDesignCaptureSettingsGeneral"
        self.assertEqual(admitted, sorted([*deferred, capture]))
        self.assertEqual(len(deferred), 10)
        cases = [f"ModelPlanAppIntegrationTests.G1SettingsJourneys/{name}" for name in [*deferred, capture]]
        complete_cases = [f"ModelPlanAppIntegrationTests.G1SettingsJourneys/{name}" for name in complete]
        # The ordinary GUI leg has no capture output directory, so the capture skips along with the deferred journeys.
        self.assertEqual(partition.verify(pkg, cases + complete_cases,
                                          log([(c, "skipped") for c in cases] + [(c, "passed") for c in complete_cases]), "gui"), [])
        for case in (cases[0], cases[-1]):
            self.assertEqual(partition.verify(pkg, [case], log([(case, "skipped")]), "headless"),
                             [f"skipped without an allowed-skip entry for the headless leg: {case}"])
        self.assertTrue(any("allowed-skip entry for the gui leg" in e for e in
                            partition.verify(pkg, complete_cases[:1], log([(complete_cases[0], "skipped")]), "gui")))
        self.assertTrue(any("failed:" in e for e in
                            partition.verify(pkg, cases[:1], log([(cases[0], "failed")]), "gui")))


    def test_repository_admits_only_the_cli_missing_gui_skip(self):
        pkg = MANIFEST["packages"]["app-integration"]
        case = "ModelPlanAppIntegrationTests.CommunityCockpitEntryTests/testNormalEntryRejectsOutdatedCLI"
        self.assertEqual(partition.verify(pkg, [case], log([(case, "skipped")]), "gui"), [])
        self.assertTrue(any("skipped without an allowed-skip entry" in e for e in
                            partition.verify(pkg, [case], log([(case, "skipped")]), "headless")))

    def test_a_skip_allowed_on_the_other_leg_is_not_allowed_here(self):
        pkg = {**PKG, "headless": ["Fast", "Window"]}
        _, expected, _ = partition.plan(pkg, LISTED, "headless")
        text = log([(i, "skipped" if i.endswith("HostedOnly") else "passed") for i in expected])
        self.assertTrue(any("HostedOnly" in e for e in partition.verify(pkg, expected, text, "headless")))


class CheckTests(unittest.TestCase):
    def run_check(self, source, *, pkg=PKG, allowed=None, helper=None):
        with tempfile.TemporaryDirectory() as tmp:
            (Path(tmp) / "Tests").mkdir()
            (Path(tmp) / "Tests" / "Fast.swift").write_text(source)
            if helper:
                (Path(tmp) / "Tests" / "Helpers.swift").write_text(helper)
            manifest = {**MANIFEST, "packages": {"p": {**pkg, "allowedSkips": allowed or {}}}}
            return partition.check(Path(tmp), manifest)

    def test_missing_deck_mount_skip_fails_until_the_gui_entry_is_added(self):
        source = """
        final class NativeDeckMountTests: XCTestCase {
            func testMountedOfficialPage() async throws {
                guard proofDirectory != nil else { throw XCTSkip("Opt-in native window proof") }
            }
        }
        """
        pkg = {**PKG, "headless": [], "testModule": "ModelPlanAppIntegrationTests"}
        entry = "NativeDeckMountTests/testMountedOfficialPage"
        errors = self.run_check(source, pkg=pkg)
        self.assertEqual(len(errors), 1)
        for detail in ("Tests/Fast.swift", "gui", "allowedSkips", entry):
            self.assertIn(detail, errors[0])
        self.assertEqual(self.run_check(source, pkg=pkg, allowed={
            entry: {"leg": "gui", "reason": "opt-in proof directory required"},
        }), [])

    def test_a_main_actor_teardown_block_does_not_use_xctests_own_method(self):
        source = """
        final class Fast: XCTestCase {
            // addTeardownBlock { @MainActor in app.close() }
            func testLocalFixture() { %s }
        }
        """
        for block in ("addTeardownBlock { @MainActor in app.close() }", "addTeardownBlock {\n @MainActor [weak app] in app?.close() }",
                      "addTeardownBlock { await MainActor.run { page.close() } }"):
            errors = self.run_check(source % block)
            self.assertEqual(len(errors), 1, block)
            self.assertIn("Tests/Fast.swift: write tearDownOnMain", errors[0])
        for block in ("tearDownOnMain { app.close() }", "addTeardownBlock { try? files.removeItem(at: root) }"):
            self.assertEqual(self.run_check(source % block), [], block)

    def test_skip_reached_through_helpers_in_the_same_target(self):
        source = """
        final class Fast: XCTestCase {
            func testNeedsFixture() throws { try self.loadFixture() }
            func testLocalFixture() { XCTAssertTrue(true) }
        }
        """
        helper = """
        extension Fast {
            private func loadFixture() throws { try requireFixture() }
        }
        private func requireFixture() throws { try XCTSkipUnless(fixtureAvailable) }
        """
        errors = self.run_check(source, helper=helper)
        self.assertEqual(len(errors), 1)
        for detail in ("Fast/testNeedsFixture", "headless", "Tests/Helpers.swift"):
            self.assertIn(detail, errors[0])

    def test_non_skipping_test_ignores_comments_strings_and_other_types(self):
        source = """
        final class Fast: XCTestCase {
            func testLocalFixture() {
                // throw XCTSkip("example")
                /* outer /* inner */ throw XCTSkip("also a comment") */
                XCTAssertEqual("https://example.test/XCTSkipIf(true)", "fixture")
                validate()
            }
            private func validate() {}
        }
        final class Window: XCTestCase {
            func testRemoteFixture() throws { try validate() }
            private func validate() throws { try XCTSkipIf(fixtureMissing) }
        }
        """
        self.assertEqual(self.run_check(source, allowed={
            "Window/testRemoteFixture": {"leg": "gui", "reason": "remote fixture required"},
        }), [])

    def test_only_selected_tests_need_entries(self):
        source = """
        final class Window: XCTestCase {
            func testFrozen() throws { throw XCTSkip("Rocket only") }
            #if MODELPLAN_TEST_ONLY_SPI
            func testSPI() throws { throw XCTSkip("SPI build only") }
            #else
            func testOrdinary() throws { throw XCTSkip("ordinary GUI leg") }
            #endif
        }
        final class GeneratedPortTests: XCTestCase {
            func testGenerated() throws { throw XCTSkip("separate target") }
        }
        """
        errors = self.run_check(source, pkg={**PKG, "headless": [], "rocketReport": ["Window/testFrozen"]})
        self.assertEqual(len(errors), 1)
        self.assertIn('allowedSkips["Window/testOrdinary"]', errors[0])

    def test_compound_spi_conditions_keep_only_possible_ordinary_branches(self):
        source = """
        final class Window: XCTestCase {
            #if MODELPLAN_TEST_ONLY_SPI && canImport(AppKit)
            func testSPIOnly() throws { throw XCTSkip("requires SPI") }
            #elseif !(canImport(AppKit) && !MODELPLAN_TEST_ONLY_SPI)
            func testMaybeOrdinary() throws { throw XCTSkip("may compile without SPI") }
            #else
            func testOrdinaryElse() throws { throw XCTSkip("may compile without SPI") }
            #endif
            #if (MODELPLAN_TEST_ONLY_SPI || false) && canImport(AppKit)
            func testGroupedSPIOnly() throws { throw XCTSkip("requires SPI") }
            #elseif !MODELPLAN_TEST_ONLY_SPI || canImport(AppKit)
            func testOrdinaryElseIf() throws { throw XCTSkip("compiled without SPI") }
            #else
            func testUnreachableElse() throws { throw XCTSkip("requires SPI") }
            #endif
        }
        """
        errors = self.run_check(source, pkg={**PKG, "headless": []})
        self.assertEqual(len(errors), 3, errors)
        for method in ("testMaybeOrdinary", "testOrdinaryElse", "testOrdinaryElseIf"):
            self.assertTrue(any(f'allowedSkips["Window/{method}"]' in error for error in errors), errors)

    def test_unplaced_skip_names_the_source_without_guessing_an_entry(self):
        errors = self.run_check("final class Fast: XCTestCase { func testA() {} }", helper="""
        func unrelatedHelper() throws { throw XCTSkip("no statically visible caller") }
        """)
        self.assertEqual(len(errors), 1)
        self.assertIn("Tests/Helpers.swift:2: cannot place", errors[0])
        self.assertIn('allowedSkips["Class/testMethod"]', errors[0])

    def test_skip_called_through_a_fixture_instance_needs_an_entry(self):
        """#2277: a registered test reaching the same skip directly must not hide the instance caller."""
        registered = {"Fast/testDirect": {"leg": "headless", "reason": "synthetic"}}
        for call in ("let fixture = Fixture(); try fixture.load()", "try self.fixture.load()", "try Fixture().load()",
                     "try fixture?.load()", "try fixtures[0].load()", "try Fixture.shared.load()",
                     "try fixture.prepare()"):
            with self.subTest(call=call):
                errors = self.run_check(f"""
                final class Fast: XCTestCase {{
                    func testDirect() throws {{ try Fixture.load() }}
                    func testInstance() throws {{ {call} }}
                }}
                """, allowed=registered, helper="""
                struct Fixture {
                    func prepare() throws { try self.load() }
                    func load() throws { throw XCTSkip("fixture unavailable") }
                }
                """)
                self.assertEqual(len(errors), 1, errors)
                self.assertIn("cannot resolve the skip helper for Mod.Fast/testInstance (Tests/Helpers.swift:4)", errors[0])
                self.assertIn('allowedSkips["Fast/testInstance"] with leg "headless"', errors[0])

    def test_a_guessed_instance_receiver_does_not_place_a_skip(self):
        source = """
        final class Fast: XCTestCase {
            func testInstance() throws { try fixture.load() }
        }
        struct Fixture { func load() throws { throw XCTSkip("fixture unavailable") } }
        """
        errors = self.run_check(source)
        self.assertEqual(len(errors), 2, errors)
        self.assertIn("cannot resolve the skip helper for Mod.Fast/testInstance", errors[0])
        self.assertIn("cannot place this XCTest skip", errors[1])
        # The entry answers the test's diagnosis; the skip itself stays unplaced, as it did before #2277.
        errors = self.run_check(source, allowed={"Fast/testInstance": {"leg": "headless", "reason": "synthetic"}})
        self.assertEqual(len(errors), 1, errors)
        self.assertIn("cannot place this XCTest skip", errors[0])

    def test_an_instance_call_to_a_non_skipping_member_needs_no_entry(self):
        self.assertEqual(self.run_check("""
        final class Fast: XCTestCase {
            func testDirect() throws { try Fixture.load() }
            func testInstance() { fixture.describe(); self.fixture.describe() }
        }
        struct Fixture {
            func describe() {}
            func load() throws { throw XCTSkip("fixture unavailable") }
        }
        """, allowed={"Fast/testDirect": {"leg": "headless", "reason": "synthetic"}}), [])

    def test_a_guessed_receiver_only_reaches_members_that_swift_could_call(self):
        """A type name is not a fixture instance, and a private member is not callable from another file."""
        registered = {"Window/testDirect": {"leg": "gui", "reason": "synthetic"}}
        source = """
        final class Fast: XCTestCase {
            func testProductionCalls() { Entry.make(); Workspace.shared.open(url); window.open(url) }
        }
        """
        helper = """
        final class Window: XCTestCase {
            func testDirect() throws { try make(); try open() }
            private func make() throws { throw XCTSkip("needs a display") }
            fileprivate func open() throws { throw XCTSkip("needs a display") }
        }
        """
        self.assertEqual(self.run_check(source, helper=helper, allowed=registered), [])
        errors = self.run_check(helper + """
        final class Fast: XCTestCase { func testInstance() throws { try window.make() } }
        """, allowed=registered)
        self.assertEqual(len(errors), 1, errors)
        self.assertIn("cannot resolve the skip helper for Mod.Fast/testInstance", errors[0])

    def test_a_skip_in_xctest_setup_belongs_to_every_test_of_the_class(self):
        """#2278: XCTest calls setup before each test, so registering those tests places its skip."""
        entries = {f"Fast/{name}": {"leg": "headless", "reason": "synthetic"} for name in ("testA", "testB")}
        for setup in ('override func setUpWithError() throws { try XCTSkipIf(fixtureMissing) }',
                      'override func setUpWithError() throws { try super.setUpWithError(); throw XCTSkip("no fixture") }',
                      '@MainActor override func setUp() async throws { try XCTSkipUnless(fixtureAvailable) }',
                      'override func setUpWithError() throws { try requireFixture() }\n'
                      'private func requireFixture() throws { try XCTSkipUnless(fixtureAvailable) }'):
            with self.subTest(setup=setup):
                source = f"""
                final class Fast: XCTestCase {{
                    {setup}
                    func testA() {{}}
                }}
                """
                extension = "extension Fast { func testB() {} }"
                errors = self.run_check(source, helper=extension)
                self.assertEqual(len(errors), 2, errors)
                for name, error in zip(("testA", "testB"), sorted(errors)):
                    self.assertIn(f'Mod.Fast/{name} can skip on the headless leg (Tests/Fast.swift:', error)
                    self.assertIn(f'add allowedSkips["Fast/{name}"]', error)
                self.assertEqual(self.run_check(source, helper=extension, allowed=entries), [])

    def test_super_setup_in_a_test_class_never_reaches_another_class(self):
        """A test class's superclass is XCTestCase, so `super` cannot name a project class's skipping setup."""
        self.assertEqual(self.run_check("""
        final class Fast: XCTestCase {
            override func setUpWithError() throws { try super.setUpWithError() }
            func testA() {}
        }
        final class Window: XCTestCase {
            override func setUpWithError() throws { throw XCTSkip("needs a display") }
            func testB() {}
        }
        """, allowed={"Window/testB": {"leg": "gui", "reason": "synthetic"}}), [])

    def test_a_skip_no_test_setup_reaches_stays_unplaced(self):
        skip = '{ throw XCTSkip("x") }'
        for source in (f"final class Fast: XCTestCase {{ override func setUpWithError() throws {skip} }}",
                       f"class Base {{ func setUpWithError() throws {skip} }}\n"
                       "final class Fast: XCTestCase { func testA() {} }",
                       # None of these is a method XCTest calls, or one whose XCTSkip can propagate.
                       f"final class Fast: XCTestCase {{ static func setUp() throws {skip}\n func testA() {{}} }}",
                       f"final class Fast: XCTestCase {{ func setUp(_ x: Int) throws {skip}\n func testA() {{}} }}",
                       "final class Fast: XCTestCase { override func setUp() { try? XCTSkipIf(true) }\n"
                       " func testA() {} }"):
            with self.subTest(source=source):
                errors = self.run_check(source)
                self.assertEqual(len(errors), 1, errors)
                self.assertIn("cannot place this XCTest skip", errors[0])

    def test_overloaded_skip_helper_diagnoses_ambiguity(self):
        errors = self.run_check("""
        final class Fast: XCTestCase {
            func testFixture() throws { try load(fixture) }
            private func load(_ fixture: LocalFixture) throws {}
            private func load(_ fixture: RemoteFixture) throws { throw XCTSkip("remote fixture") }
        }
        """)
        self.assertEqual(len(errors), 1)
        self.assertIn("cannot resolve the skip helper for Mod.Fast/testFixture", errors[0])
        self.assertIn("Tests/Fast.swift:5", errors[0])
        self.assertIn('allowedSkips["Fast/testFixture"] with leg "headless"', errors[0])

    def test_window_server_api_in_a_headless_class_fails(self):
        self.assertEqual(self.run_check("final class Fast: XCTestCase { func testA() {} }"), [])
        for api in ("_ = NSApplication.shared", "let w = NSWindow(contentRect: .zero, styleMask: [], backing: .buffered, defer: false)",
                    "panel.orderFrontRegardless()", "NSStatusBar.system.thickness", "NSScreen.main"):
            self.assertTrue(self.run_check(f"final class Fast: XCTestCase {{ func testA() {{ {api} }} }}"), api)

    def test_comments_do_not_count(self):
        self.assertEqual(self.run_check("// No orderFront or NSWindow( here.\nfinal class Fast: XCTestCase {}"), [])

    def test_factories_must_opt_out_of_native_panels(self):
        ok = "final class Fast: XCTestCase { func t() { EngineRowsEntry.make(configuration: .init(a: f(1)),\n settingsStore: s, createsNativePanels: false) } }"
        bad = "final class Fast: XCTestCase { func t() { EngineRowsEntry.make(configuration: .init(a: f(1)), settingsStore: s) } }"
        self.assertEqual(self.run_check(ok), [])
        self.assertTrue(any("createsNativePanels" in e for e in self.run_check(bad)))

    def test_conditionally_compiled_headless_class_fails(self):
        self.assertTrue(any("conditionally" in e for e in self.run_check("#if DRIVE\nfinal class Fast: XCTestCase {}\n#endif")))

    def test_official_page_tests_must_pass_after_the_build(self):
        pkg = MANIFEST["packages"]["app-integration"]
        cases = set()
        partition.skip_problems(ROOT, pkg, partition.source_classes(ROOT, pkg), official_tests=cases)
        # These captures only run with an explicit output directory.
        captures = {
            "NativeDeckMountTests/testMountedOfficialPage",
            "D3515ResetArrivalCaptureTests/testCaptureTheResetArrivalDeck",
        }
        general = "TEGeneralSectionTests/testCaptureGeneralWhenRequested"
        self.assertNotIn(general, cases)
        self.assertTrue(captures <= cases)
        for capture in captures | {general}:
            self.assertIn("opt-in", pkg["allowedSkips"][capture]["reason"])
        cases -= captures
        self.assertIn("D726ReaderRouteJourneys/testD726_ConsentToRealReaderCardByRoute", cases)
        self.assertIn("NativeDeckMountTests/testColdOpenDrawsSavedDeckFinishOnFirstFrame", cases)
        for path in (".github/workflows/desktop.yml", ".github/actions/train-mac/cockpit-spi-tests/action.yml"):
            with self.subTest(path=path):
                job = (ROOT / path).read_text()
                if path.endswith("desktop.yml"):
                    job = job.split("\n  cockpit-spi-tests:\n", 1)[1].split("\n  app-smoke:", 1)[0]
                commands = re.sub(r" *\\\n\s*", " ", job)
                build = re.search(r"^\s*npm run build:official --prefix desktop/cockpit$", commands, re.M)
                self.assertIsNotNone(build)
                run = re.search(
                    r'^\s*swift test --package-path desktop/native/ModelPlanAppIntegration .*'
                    r'--filter "([^"]+)" 2>&1 \| tee "\$log"$',
                    commands[build.end():], re.M)
                self.assertIsNotNone(run)
                checks = commands[build.end() + run.end():]
                for case in sorted(cases):
                    with self.subTest(case=case):
                        test_id = f"{pkg['testModule']}.{case}"
                        self.assertRegex(test_id, run.group(1))
                        passed = f"""grep -Fq "Test Case '-[{test_id.replace('/', ' ')}]' passed" "$log" """
                        self.assertRegex(checks, r"(?m)^ *" + re.escape(passed) + r'\|\| \{ [^\n]*exit 1; \}$')

    def test_repository_manifest_passes(self):
        manifest = partition.load_manifest()
        frozen = json.loads((ROOT / partition.FROZEN_PATH).read_text())
        partition.load_rocket_report(manifest, frozen, require_reasons=True)
        self.assertEqual(partition.check(ROOT, manifest), [])


if __name__ == "__main__":
    unittest.main()


OWNER = {**PKG, "ownerGui": ["Window"],
         "allowedSkips": {**PKG["allowedSkips"], "FastLater/testOwnerOnly": {"leg": "gui", "reason": "synthetic"}}}


class OwnerGuiTests(unittest.TestCase):
    """D62: the GUI share splits into a hosted part and the classes that need the owner's GUI Mac."""

    def test_hosted_and_owner_legs_split_the_gui_share_exactly(self):
        _, gui, _ = partition.plan(OWNER, LISTED, "gui")
        _, hosted, summary = partition.plan(OWNER, LISTED, "hosted-gui")
        _, owner, _ = partition.plan(OWNER, LISTED, "owner-gui")
        self.assertEqual(owner, ["Mod.Window/testC", "Mod.Window/testHostedOnly"])
        self.assertEqual(hosted, ["Mod.FastLater/testB"])
        self.assertEqual(sorted(hosted + owner), gui)
        self.assertEqual(summary["owner-gui"], 2)

    def test_owner_and_hosted_legs_use_one_selector(self):
        hosted, _, _ = partition.plan(OWNER, LISTED, "hosted-gui")
        owner, _, _ = partition.plan(OWNER, LISTED, "owner-gui")
        self.assertEqual(hosted, ["--skip", "GeneratedPortTests", "--skip", r"^Mod\.(Fast)/", "--skip", r"^Mod\.(Window)/"])
        self.assertEqual(owner, ["--skip", "GeneratedPortTests", "--filter", r"^Mod\.(Window)/"])

    def test_the_hosted_leg_has_no_off_switch(self):
        """#3053: with the switch the hosted leg exited 0 without a test, and its job and check read as a success."""
        self.assertNotIn("hostedGuiLeg", MANIFEST)
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp); (root / "Tests").mkdir()
            (root / "Tests/A.swift").write_text("class Fast: XCTestCase {}\n")
            for value in ("disabled", "off", None):
                manifest = {**MANIFEST, "hostedGuiLeg": value, "packages": {"m": {**PKG, "allowedSkips": {}}}}
                self.assertTrue(any("no off switch" in e for e in partition.check(root, manifest)), value)

    def test_owner_classes_need_a_reason_from_the_closed_list(self):
        self.assertEqual(sorted(MANIFEST["packages"]["app-integration"]["ownerGuiReasons"]), MANIFEST["packages"]["app-integration"]["ownerGui"])
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp); (root / "Tests").mkdir()
            (root / "Tests/A.swift").write_text("class Fast: XCTestCase {}\nclass Window: XCTestCase {}\n")
            def errors(reasons):
                pkg = {**OWNER, "allowedSkips": {}, **({} if reasons is None else {"ownerGuiReasons": reasons})}
                return partition.check(root, {**MANIFEST, "packages": {"m": pkg}})
            self.assertEqual(errors({"Window": "second display"}), [])
            for reasons in (None, {}, {"Window": ""}, {"Window": "it hangs there"}, {"Fast": "second display"}):
                self.assertTrue(any("Window needs a reason" in e for e in errors(reasons)), reasons)
            self.assertTrue(any("names Fast, which is not" in e for e in errors({"Window": "second display", "Fast": "second display"})))

    def test_a_skip_that_the_owner_mac_does_not_have_fails_the_hosted_leg(self):
        rule = {"leg": "gui", "reason": "needs a tall display"}
        def verify(rule, leg="hosted-gui"):
            pkg = {**OWNER, "allowedSkips": {"FastLater/testB": rule}}
            _, expected, _ = partition.plan(pkg, LISTED, leg)
            return partition.verify(pkg, expected, log([(i, "skipped" if "FastLater" in i else "passed") for i in expected]), leg)
        self.assertEqual(verify({**rule, "ownMacSkipsToo": True}), [])
        self.assertEqual(verify(rule), ["skipped on the hosted leg although the owner's Mac runs it: Mod.FastLater/testB (needs a tall display)"])
        self.assertEqual(verify(rule, "gui"), [], "the full leg of the owner's Mac keeps its rule")

    def test_the_hosted_only_test_must_run_on_the_hosted_leg(self):
        pkg = MANIFEST["packages"]["app-integration"]
        [name] = pkg["hostedOnly"]
        self.assertEqual(name, "U6StatusItemFrameTests/testHostedStatusItemTitleChangePublishesLastSettledTopFrame")
        self.assertNotIn("ownMacSkipsToo", pkg["allowedSkips"][name])
        self.assertNotIn(name.split("/")[0], pkg["ownerGui"] + pkg["headless"])

    def test_a_class_with_source_tests_that_the_suite_lacks_is_named(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp); (root / "Tests").mkdir()
            (root / "Tests/A.swift").write_text("""
                class Fast: XCTestCase { func testA() {} }
                class Window: XCTestCase { func testC() {} }
                class Lost: XCTestCase { func testL() {} }
                class Base: XCTestCase { func helper() {} }
                class Report: XCTestCase { func testR() {} }
                #if MODELPLAN_OTHER_JOB
                class Elsewhere: XCTestCase { func testE() {} }
                #endif
            """)
            pkg = {**OWNER, "rocketReport": ["Report/testR"]}
            self.assertEqual(partition.unlisted_classes(root, pkg, ["Mod.FastLater/testB"]), ["Lost"])
            self.assertEqual(partition.unlisted_classes(root, pkg, ["Mod.FastLater/testB", "Mod.Lost/testL"]), [])

    def full_leg(self, leg, gone=None):
        """plan and verify of a full leg through main(), for a suite that no longer lists the class `gone`."""
        names = {"Fast": "testA", "FastLater": "testB", "Keychain": "testK", "Window": "testC"}
        pkg = {**OWNER, "ownerGui": ["Keychain", "Window"], "allowedSkips": {}}
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp); (root / "Tests").mkdir()
            (root / "Tests/A.swift").write_text("".join(f"class {n}: XCTestCase {{ func {m}() {{}} }}\n" for n, m in names.items()))
            listed = [f"Mod.{n}/{m}" for n, m in names.items() if n != gone]
            listing, args, test_log = root / "list", root / "args", root / "log"
            listing.write_text("".join(i + "\n" for i in listed))
            ran = [i for i in listed if not i.startswith("Mod.Fast/")
                   and not (leg == "hosted-gui" and i.startswith(("Mod.Keychain/", "Mod.Window/")))]
            test_log.write_text(log([(i, "passed") for i in ran]))
            common = ["--package", "m", "--leg", leg, "--list", str(listing)]
            out = io.StringIO()
            with patch.object(partition, "__file__", str(root / "a/b/c/d/partition.py")), \
                    patch.object(partition, "load_manifest", return_value={"packages": {"m": pkg}}), \
                    patch.object(partition, "trusted_frozen", return_value={}), patch.object(partition, "load_rocket_report"), \
                    contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
                codes = (partition.main(["plan", *common, "--args", str(args)]), partition.main(["verify", *common, "--log", str(test_log)]))
        return codes, out.getvalue()

    def test_a_whole_suite_passes_both_full_gui_legs(self):
        for leg in ("gui", "hosted-gui"):
            codes, out = self.full_leg(leg)
            self.assertEqual(codes, (0, 0), out)

    def test_an_ordinary_class_that_vanished_fails_both_full_gui_legs(self):
        for leg in ("gui", "hosted-gui"):
            codes, out = self.full_leg(leg, gone="FastLater")
            self.assertEqual(codes[1], 1, out)
            self.assertIn("GUI class FastLater has tests in the source but none in the built suite", out)

    def test_each_owner_class_that_vanished_fails_the_full_gui_plan(self):
        for leg in ("gui", "hosted-gui"):
            for gone in ("Keychain", "Window"):
                codes, out = self.full_leg(leg, gone=gone)
                self.assertEqual(codes, (1, 1), f"{leg} {gone}: {out}")
                self.assertIn(f"ownerGui classes absent from the listed suite: {gone}", out)

    def test_the_hosted_summary_names_what_did_not_run(self):
        pkg = {**OWNER, "ownerGuiReasons": {"Window": "second display"}, "allowedSkips": {"FastLater/testB": {"leg": "gui", "reason": "synthetic"}}}
        self.assertEqual(partition.not_run(pkg, log([("Mod.FastLater/testB", "skipped")])),
                         ["NOT RUN Window: second display (owed before a public release)", "NOT RUN FastLater/testB: skipped, on the owner's Mac too: synthetic"])

    def test_the_classes_moved_from_the_owner_mac_must_run_on_the_hosted_leg(self):
        """#4336: a hosted train is release proof for them, so one that is missing, skipped or not built fails the leg."""
        pkg = {**MANIFEST["packages"]["app-integration"], "rocketReport": []}
        module, classes = pkg["testModule"], partition.source_classes(ROOT, pkg)
        for name, count in (("D41KeychainJourneyTests", 7), ("DockAccessibilityFrameTests", 3)):
            self.assertIn(name, classes)
            tests = [f"{module}.{name}/{t}" for t in re.findall(r"func (test\w+)\(", classes[name].read_text())]
            self.assertEqual(len(tests), count)
            self.assertFalse([k for k in pkg["allowedSkips"] if k.startswith(name + "/")])
            headless = [f"{module}.{n}/testX" for n in pkg["headless"]]
            listed = headless + [f"{module}.OtherGuiTests/testX"] + tests
            _, expected, _ = partition.plan(pkg, listed, "hosted-gui")
            self.assertTrue(set(tests) <= set(expected))
            run = lambda state: partition.verify(pkg, expected, log([(i, state if i == tests[0] else "passed") for i in expected if state or i != tests[0]]), "hosted-gui")
            self.assertEqual(run("passed"), [])
            self.assertEqual(run("failed"), [f"failed: {tests[0]}"])
            self.assertEqual(run("skipped"), [f"skipped without an allowed-skip entry for the hosted-gui leg: {tests[0]}"])
            self.assertEqual(run(None), [f"expected on the hosted-gui leg but not executed: {tests[0]}"])
            self.assertIn(name, partition.unlisted_classes(ROOT, pkg, [i for i in expected if i not in tests]))
            self.assertNotIn(name, partition.unlisted_classes(ROOT, pkg, expected))

    def test_no_owner_list_means_no_owner_leg(self):
        with self.assertRaises(partition.PartitionError):
            partition.plan(PKG, LISTED, "owner-gui")
        _, hosted, _ = partition.plan(PKG, LISTED, "hosted-gui")
        _, gui, _ = partition.plan(PKG, LISTED, "gui")
        self.assertEqual(hosted, gui)

    def test_gui_skips_count_on_both_halves_of_the_gui_share(self):
        _, owner, _ = partition.plan(OWNER, LISTED, "owner-gui")
        self.assertEqual([], partition.verify(OWNER, owner, log([("Mod.Window/testC", "passed"), ("Mod.Window/testHostedOnly", "skipped")]), "owner-gui"))
        _, hosted, _ = partition.plan(OWNER, LISTED, "hosted-gui")
        self.assertEqual([], partition.verify(OWNER, hosted, log([("Mod.FastLater/testB", "passed")]), "hosted-gui"))

    def test_owner_list_rules(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp); (root / "Tests").mkdir()
            (root / "Tests/A.swift").write_text("class Fast: XCTestCase {}\nclass Window: XCTestCase {}\nclass Other: XCTestCase {}\n")
            manifest = {**MANIFEST, "packages": {"m": {**OWNER, "allowedSkips": {}, "ownerGui": ["Window", "Fast"]}}}
            errors = partition.check(root, manifest)
            self.assertTrue(any("ownerGui" in e and "sorted" in e for e in errors), errors)
            self.assertTrue(any("both headless and ownerGui" in e for e in errors), errors)
            manifest["packages"]["m"]["ownerGui"] = ["Missing"]
            self.assertTrue(any("ownerGui class Missing" in e for e in partition.check(root, manifest)))


STATIC_SOURCE = '''import XCTest
final class Fast: XCTestCase {
    let json = "{\\"a\\": {}"            // a brace inside a string
    let block = """
    } not a closing brace {
    """
    struct Helper { func testNotATest() {} }   // nested type: not a test of Fast
    func testA() { if true { } }
    @MainActor func testEnvGated() async throws {}
    private func testHidden() {}
    static func testStatic() {}
    func testWithArgument(_ value: Int) {}
    func helper() {}
    // func testCommentedOut() {}
}
final class FastLater: XCTestCase { func testB() {} }
'''
STATIC_EXTENSION = '''extension Fast {
    nonisolated func testFromExtension() {}
}
'''


class StaticListTests(unittest.TestCase):
    def tree(self, extra=None):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name); (root / "Tests").mkdir()
        (root / "Tests/Fast.swift").write_text(STATIC_SOURCE)
        (root / "Tests/FastMore.swift").write_text(STATIC_EXTENSION if extra is None else extra)
        return root

    def test_reads_what_xctest_discovers_for_the_headless_classes_only(self):
        ids = partition.static_ids(self.tree(), PKG)
        self.assertEqual(sorted(ids), ["Mod.Fast/testA", "Mod.Fast/testEnvGated", "Mod.Fast/testFromExtension"])

    def test_module_qualified_headless_class_keeps_its_tests_and_extensions(self):
        root = self.tree()
        source = root / "Tests/Fast.swift"
        source.write_text(STATIC_SOURCE.replace("class Fast: XCTestCase", "class Fast: XCTest.XCTestCase"))
        self.assertIn("Fast", partition.source_classes(root, PKG))
        self.assertEqual(sorted(partition.static_ids(root, PKG)),
                         ["Mod.Fast/testA", "Mod.Fast/testEnvGated", "Mod.Fast/testFromExtension"])

    def test_a_headless_class_without_tests_or_declared_twice_fails(self):
        with self.assertRaisesRegex(partition.PartitionError, "Gone"):
            partition.static_ids(self.tree(), {**PKG, "headless": ["Fast", "Gone"]})
        with self.assertRaisesRegex(partition.PartitionError, "declared twice"):
            partition.static_ids(self.tree("extension Fast { func testA() {} }\n"), PKG)

    def test_static_plan_runs_the_same_arguments_as_the_listed_plan(self):
        static_args, expected, summary = partition.plan_static(PKG, ["Mod.Fast/testA", "Mod.Fast/testEnvGated"], "headless")
        listed_args, listed_expected, _ = partition.plan(PKG, LISTED, "headless")
        self.assertEqual(static_args, listed_args)
        self.assertEqual(expected, listed_expected)
        self.assertEqual(summary["headless"], 2)

    def test_static_plan_refuses_other_legs_stray_ids_and_missing_classes(self):
        with self.assertRaises(partition.PartitionError):
            partition.plan_static(PKG, ["Mod.Fast/testA"], "gui")
        with self.assertRaisesRegex(partition.PartitionError, "outside the headless share"):
            partition.plan_static(PKG, ["Mod.Fast/testA", "Mod.Window/testC"], "headless")
        with self.assertRaisesRegex(partition.PartitionError, "absent"):
            partition.plan_static({**PKG, "headless": ["Fast", "Gone"]}, ["Mod.Fast/testA"], "headless")

    def test_drift_between_sources_and_binary_is_red(self):
        # The binary ran a test the sources did not show (or missed one they did): verify fails either way.
        _, expected, _ = partition.plan_static(PKG, ["Mod.Fast/testA"], "headless")
        self.assertTrue(partition.verify(PKG, expected, log([("Mod.Fast/testA", "passed"), ("Mod.Fast/testNew", "passed")]), "headless"))
        self.assertTrue(partition.verify(PKG, expected, log([]), "headless"))
        self.assertEqual([], partition.verify(PKG, expected, log([("Mod.Fast/testA", "passed")]), "headless"))

    def test_cli_static_list_round_trip(self):
        import contextlib, io
        with tempfile.TemporaryDirectory() as tmp:
            listing, args, test_log = Path(tmp, "list"), Path(tmp, "args"), Path(tmp, "log")
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                self.assertEqual(0, partition.main(["static-list", "--package", "app-integration", "--root", str(ROOT)]))
            listing.write_text(out.getvalue())
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(0, partition.main(["plan", "--package", "app-integration", "--leg", "headless", "--static",
                                                    "--list", str(listing), "--args", str(args)]))
                self.assertEqual(1, partition.main(["plan", "--package", "app-integration", "--leg", "gui", "--static",
                                                    "--list", str(listing), "--args", str(args)]))
            self.assertIn("--filter", args.read_text().splitlines())
            ids = [line for line in listing.read_text().splitlines() if line]
            test_log.write_text(log([(i, "passed") for i in ids]))
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(0, partition.main(["verify", "--package", "app-integration", "--leg", "headless", "--static",
                                                    "--list", str(listing), "--log", str(test_log)]))


class TrustedRocketExclusionTests(unittest.TestCase):
    """D709 / R11 CI-1: the PR under test never decides which of its own tests are exempt."""

    FROZEN_PATH = partition.FROZEN_PATH

    def repo(self, base_frozen, head_frozen):
        root = Path(tempfile.mkdtemp())
        self.addCleanup(lambda: subprocess.run(["rm", "-rf", str(root)]))
        git = lambda *a: subprocess.run(["git", "-C", str(root), "-c", "user.name=t", "-c", "user.email=t@t", *a], check=True, capture_output=True)
        git("init", "-q", "-b", "main")
        target = root / self.FROZEN_PATH
        target.parent.mkdir(parents=True)
        target.write_text(json.dumps(base_frozen))
        git("add", "-A")
        git("commit", "-qm", "base")
        git("update-ref", "refs/remotes/origin/main", "HEAD")
        target.write_text(json.dumps(head_frozen))  # the PR head's own edit, uncommitted is enough: it is the checkout
        return root

    def frozen(self, *classes):
        return {"nativeGuiClasses": [f"pkg:{c}" for c in classes], "nativeGuiReasons": {f"pkg:{c}": "D709 rocket-only" for c in classes}}

    def packages(self, frozen, require_reasons=False):
        manifest = {"packages": {"pkg": {}}}
        partition.load_rocket_report(manifest, frozen, require_reasons)
        return manifest["packages"]["pkg"]

    def test_d709_check_validates_proposals_but_audits_with_trusted_exclusions(self):
        for exclusion in (
            self.frozen("Window"),
            {"nativeGuiCases": {"pkg:Window/testC": "D709 rocket-only"}},
        ):
            for base, checkout, status in (({}, exclusion, 1), (exclusion, {}, 0)):
                with self.subTest(base=base, checkout=checkout):
                    root = self.repo(base, checkout)
                    tests = root / "Tests"
                    tests.mkdir()
                    (tests / "Tests.swift").write_text("""
                    final class Fast: XCTestCase { func testA() {} }
                    final class Window: XCTestCase {
                        func testC() throws { throw XCTSkip("requires a fixture") }
                    }
                    """)
                    manifest = {**MANIFEST, "packages": {"pkg": dict(PKG)}}
                    with patch.object(partition, "load_manifest", return_value=manifest):
                        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()) as stderr:
                            actual = partition.main(["check", "--root", str(root), "--rocket-frozen-ref", "origin/main"])
                    self.assertEqual(actual, status, stderr.getvalue())
                    if status:
                        self.assertIn('allowedSkips["Window/testC"]', stderr.getvalue())

    def test_d709_check_rejects_a_dangling_checkout_proposal(self):
        root = self.repo({}, self.frozen("Missing"))
        (root / "Tests").mkdir()
        (root / "Tests" / "Fast.swift").write_text("final class Fast: XCTestCase { func testA() {} }")
        manifest = {**MANIFEST, "packages": {"pkg": dict(PKG)}}
        with patch.object(partition, "load_manifest", return_value=manifest):
            with contextlib.redirect_stderr(io.StringIO()) as stderr:
                self.assertEqual(partition.main(["check", "--root", str(root)]), 1)
        self.assertIn("Rocket report entry Missing must name a declared case or a GUI class", stderr.getvalue())

    def test_entry_listed_only_in_the_pr_head_still_runs_and_fails_the_required_leg(self):
        root = self.repo({}, self.frozen("Window"))
        pkg = {**PKG, **self.packages(partition.trusted_frozen(root))}
        self.assertEqual(pkg.get("rocketReport", []), [])
        args, expected, _ = partition.plan(pkg, LISTED, "gui")
        self.assertIn("Mod.Window/testC", expected)
        self.assertNotIn(r"^Mod\.Window/", args)
        errors = partition.verify(pkg, expected, log([("Mod.Window/testC", "failed"), ("Mod.FastLater/testB", "passed"),
                                                       ("Mod.Window/testHostedOnly", "skipped")]), "gui")
        self.assertIn("failed: Mod.Window/testC", errors)

    def test_an_approved_exclusion_leaves_the_required_leg(self):
        root = self.repo(self.frozen("Window"), self.frozen("Window"))
        pkg = {**PKG, **self.packages(partition.trusted_frozen(root))}
        _, required, _ = partition.plan(pkg, LISTED, "gui")
        self.assertEqual(required, ["Mod.FastLater/testB"])

    def test_an_exclusion_removed_in_the_head_is_still_excluded_until_it_merges_and_a_missing_base_excludes_nothing(self):
        root = self.repo(self.frozen("Window"), {})
        self.assertEqual(partition.trusted_frozen(root)["nativeGuiClasses"], ["pkg:Window"])
        self.assertEqual(partition.trusted_frozen(root, "refs/remotes/origin/nowhere"), {})

    def test_an_exclusion_without_a_reason_is_rejected(self):
        with self.assertRaisesRegex(partition.PartitionError, "missing reason"):
            self.packages({"nativeGuiClasses": ["pkg:Window"]}, require_reasons=True)


class UnknownPackageKeyTests(unittest.TestCase):
    """D709-2: a typo in a package key must fail check and name the key, not silently exclude nothing."""

    def check_cli(self, frozen):
        root = Path(tempfile.mkdtemp())
        self.addCleanup(lambda: subprocess.run(["rm", "-rf", str(root)]))
        target = root / partition.FROZEN_PATH
        target.parent.mkdir(parents=True)
        target.write_text(json.dumps(frozen))
        manifest = {"packages": {"app-integration": {}}}
        with self.assertRaises(partition.PartitionError) as caught:
            partition.load_rocket_report(manifest, json.loads(target.read_text()), require_reasons=True)
        return str(caught.exception)

    def test_unknown_package_key_on_a_class_entry_is_named(self):
        message = self.check_cli({"nativeGuiClasses": ["app-integation:Window"], "nativeGuiReasons": {"app-integation:Window": "r"}})
        self.assertIn("app-integation", message)

    def test_unknown_package_key_on_a_case_entry_is_named(self):
        message = self.check_cli({"nativeGuiCases": {"app-integation:Window/testC": "r"}})
        self.assertIn("app-integation", message)

    def test_check_command_exits_nonzero_for_the_checkout_file(self):
        root = Path(tempfile.mkdtemp())
        self.addCleanup(lambda: subprocess.run(["rm", "-rf", str(root)]))
        (root / "desktop/tests/cockpit").mkdir(parents=True)
        (root / partition.FROZEN_PATH).write_text(json.dumps({"nativeGuiClasses": ["app-integation:Window"], "nativeGuiReasons": {"app-integation:Window": "r"}}))
        shown = subprocess.run(["python3", str(Path(partition.__file__)), "check", "--root", str(root)], capture_output=True, text=True)
        self.assertNotEqual(shown.returncode, 0)
        self.assertIn("app-integation", shown.stderr)


class AnchoredSelectorTests(unittest.TestCase):
    def test_d709_1_an_approved_class_and_case_never_match_look_alikes(self):
        import re
        pkg = {**PKG, "rocketReport": ["Window", "Fast/testA"]}
        patterns = partition.rocket_report_filters(pkg)
        matches = lambda i: any(re.search(p, i) for p in patterns)
        self.assertTrue(matches("Mod.Window/testC") and matches("Mod.Fast/testA"))
        self.assertFalse(matches("Mod.TEWindow/testC") or matches("Mod.WindowMore/testC"))
        self.assertFalse(matches("Mod.OtherFast/testA") or matches("Mod.Fast/testAB") or matches("Mod.Fast/testB"))
