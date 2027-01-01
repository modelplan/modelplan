# SPDX-License-Identifier: MIT
"""#3053: the GUI classes of the pull request's own Mac job: which are picked, and that nothing unreadable is green."""
import datetime
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import gui_test_selection as selection
import native_test_partition as partition
from test_gui_test_selection import FILES, MANIFEST, TESTS

TOOLS = "desktop/native/tools/ci"
LIB = "desktop/native/Lib/Sources/Lib"
SOURCES = {
    f"{LIB}/Two.swift": "import Foundation\n\npublic struct Alpha {\n  let a = 1\n}\n\n/// About Beta.\n@MainActor\npublic struct Beta {\n  let b = 1\n}\n\nprivate let secret = 1\n",
    f"{LIB}/More.swift": "extension String {\n  var shout: String { self }\n}\npublic struct Gamma {}\n",
    f"{TESTS}/AlphaTests.swift": "final class AlphaTests: XCTestCase { func testA() { _ = Alpha() } }\n",
    f"{TESTS}/BetaTests.swift": "final class BetaTests: XCTestCase { func testB() { _ = Beta() } }\n",
    f"{TESTS}/GammaTests.swift": "final class GammaTests: XCTestCase { func testG() { _ = Gamma(); _ = String() } }\n",
    f"{TESTS}/OwnerTests.swift": "final class OwnerTests: XCTestCase { func testO() { _ = OwnerOnly() } }\n",
    f"{LIB}/OwnerOnly.swift": "public struct OwnerOnly {}\n",
    "docs/a.md": "a\n",
}
PACKAGE = {**MANIFEST["packages"]["app-integration"], "ownerGui": ["OwnerTests"],
           "ownerGuiReasons": {"OwnerTests": "second display"}}
# `swift test` as the job sees it: it runs the listed classes its --filter names, one after the other, and logs like XCTest.
STUB = """#!/usr/bin/env python3
import json, os, re, sys, time
stub = os.environ["STUB_DIR"]
plan = json.load(open(stub + "/plan.json"))
cases = [(c, t) for c, ts in plan["listed"].items() for t in (ts if isinstance(ts, list) else [ts])]
open(stub + "/calls", "a").write(" ".join(sys.argv[1:]) + "\\n")
if sys.argv[2] == "list":
    print("\\n".join(f"ModelPlanAppIntegrationTests.{c}/{t}" for c, t in cases))
    sys.exit(plan.get("list_status", 0))
wanted = [re.compile(sys.argv[i + 1]) for i, a in enumerate(sys.argv) if a == "--filter"]
unwanted = [re.compile(sys.argv[i + 1]) for i, a in enumerate(sys.argv) if a == "--skip"]
status = 0
for name, test in cases:
    test_id = f"ModelPlanAppIntegrationTests.{name}/{test}"
    if any(u.search(test_id) for u in unwanted) or (wanted and not any(w.search(test_id) for w in wanted)) or name in plan.get("silent", []):
        continue
    said = lambda what: print(f"Test Case '-[ModelPlanAppIntegrationTests.{name} {test}]' {what}", flush=True)
    said("started.")
    if name in plan.get("fails_then_waits", []):
        said("failed (0.1 seconds).")
    time.sleep(plan.get("seconds", {}).get(name, 0))
    if name in plan.get("skips", {}):
        print(f"{name}.swift:1: -[ModelPlanAppIntegrationTests.{name} {test}] : Test skipped - {plan['skips'][name]}", flush=True)
        said("skipped (0.1 seconds).")
        print(f"Test Suite '{name}' passed at 2026-12-25 07:42:38.641.", flush=True)
        continue
    result = "failed" if name in plan.get("fails", []) else "passed"
    said(result + " (0.1 seconds).")
    print(f"Test Suite '{name}' {result} at 2026-12-25 07:42:38.641.", flush=True)
    status = status or (1 if result == "failed" and not plan.get("hides_status") else 0)
sys.exit(status)
"""


class Repo(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="gui-classes-")
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name)
        self.root = self.tmp / "repo"
        for rel, text in {**FILES, **SOURCES}.items():
            self.write(rel, text)
        self.write(f"{TOOLS}/native-test-partition.json", json.dumps({**MANIFEST, "windowServerMarkers": [], "panelFactories": [], "packages": {"app-integration": PACKAGE}}))
        for name in ("gui_test_selection.py", "native_test_partition.py", "pr-gui-classes.sh", "gui-watchdog.pl", "gui-unstable.json", "gui-left-out.json"):
            shutil.copy(selection.ROOT / TOOLS / name, self.root / TOOLS / name)
        self.git("init", "-q")
        self.base = self.commit()
        self.git("update-ref", "refs/remotes/origin/main", self.base)

    def write(self, rel, text):
        (self.root / rel).parent.mkdir(parents=True, exist_ok=True)
        (self.root / rel).write_text(text)

    def git(self, *args):
        return subprocess.run(["git", "-C", str(self.root), "-c", "user.name=t", "-c", "user.email=t@example.com",
                               "-c", "commit.gpgsign=false", *args], check=True, capture_output=True, text=True).stdout.strip()

    def commit(self):
        self.git("add", "-A")
        self.git("commit", "-q", "--allow-empty", "-m", "x")
        return self.git("rev-parse", "HEAD")

    def edit(self, rel, old, new):
        text = (self.root / rel).read_text()
        self.assertIn(old, text)
        self.write(rel, text.replace(old, new))


class TypesTests(Repo):
    def pick(self, base=None):
        done = subprocess.run(["python3", str(self.root / TOOLS / "gui_test_selection.py"), "types", "--base", base or self.base,
                               "--head", self.commit(), "--root", str(self.root)], capture_output=True, text=True)
        self.assertEqual(done.returncode, 0, done.stderr)
        return done.stdout.strip()

    def test_new_window_class_requires_the_whole_leg_but_an_edit_or_move_does_not(self):
        path = f"{TESTS}/WindowTests.swift"
        self.edit(path, "makeHelper(); ", "makeHelper();  ")
        self.assertEqual(self.pick(), "WindowTests")
        self.base = self.commit()
        (self.root / path).rename(self.root / TESTS / "Moved.swift")
        self.assertEqual(self.pick(), "WindowTests")
        self.base = self.commit()
        self.write(path, "final class NewTests: XCTestCase { func testNew() {} }\n")
        self.assertEqual(self.pick(), "whole")

    def test_shared_infrastructure_requires_the_whole_leg(self):
        for path in (partition.MANIFEST_PATH, f"{TOOLS}/gui-watchdog.pl",
                     f"{LIB}/AppLifecycleCoordinator.swift", f"{LIB}/CockpitWindowController+Window.swift",
                     f"{TESTS}/WindowTestHarness.swift", f"{TESTS}/MainTeardown.swift"):
            with self.subTest(path=path):
                self.write(path, (self.root / path).read_text() + "\n" if (self.root / path).exists() else "\n")
                self.assertEqual(self.pick(), "whole")
                self.base = self.commit()

    def test_each_surface_figures_fixture_alone_selects_its_reader(self):
        self.write(f"{TESTS}/SurfaceFiguresTests.swift", "final class SurfaceFiguresTests: XCTestCase {}\n")
        self.commit()
        for suffix in ("", ".generated"):
            with self.subTest(suffix=suffix):
                self.write(f"desktop/tests/shared/surface-figures{suffix}.json", "{}\n")
                self.assertEqual(self.pick(self.git("rev-parse", "HEAD")), "SurfaceFiguresTests")

    def test_only_the_type_whose_lines_changed_counts(self):
        self.edit(f"{LIB}/Two.swift", "let b = 1", "let b = 2")
        self.assertEqual(self.pick(), "BetaTests")

    def test_an_attribute_or_comment_above_a_type_belongs_to_it(self):
        self.edit(f"{LIB}/Two.swift", "@MainActor\n", "")
        self.assertEqual(self.pick(), "BetaTests")

    def test_a_private_declaration_or_a_foreign_extension_stands_for_its_file(self):
        self.edit(f"{LIB}/Two.swift", "secret = 1", "secret = 2")
        self.assertEqual(self.pick(), "AlphaTests,BetaTests")
        self.git("reset", "-q", "--hard", self.base)
        self.edit(f"{LIB}/More.swift", "{ self }", "{ self + self }")
        self.assertEqual(self.pick(), "GammaTests")

    def test_the_closest_classes_come_first(self):
        # Window is a changed test class; Beta is named by one class, Common by eight.
        self.edit(f"{TESTS}/WindowTests.swift", "makeHelper(); ", "makeHelper();  ")
        self.edit(f"{LIB}/Two.swift", "let b = 1", "let b = 2")
        self.edit(f"{LIB}/Common.swift", "{}", "{ }")
        self.assertEqual(self.pick(), "WindowTests,BetaTests," + ",".join(f"Filler{i}Tests" for i in range(1, 7)) + ",WidgetTests")

    def test_the_entry_file_of_a_program_picks_nothing(self):
        self.write("desktop/native/Lib/Checks/main.swift", "func makeHelper() {}\n")
        self.assertEqual(self.pick(), "none")

    def test_a_removed_file_and_a_removed_type_still_count(self):
        (self.root / LIB / "Two.swift").unlink()
        self.assertEqual(self.pick(), "AlphaTests,BetaTests")

    def test_a_changed_test_file_and_its_shared_support(self):
        self.edit(f"{TESTS}/WidgetTests.swift", "testA", "testZ")
        self.edit(f"{TESTS}/Support.swift", "func makeHelper() {}", "func makeHelper() { }")
        self.assertEqual(self.pick(), "WidgetTests,WindowTests")

    def test_a_changed_headless_helper_picks_its_gui_users_after_changed_classes(self):
        self.edit(f"{TESTS}/BetaTests.swift", "Beta()", "FastTests.make()")
        self.edit(f"{TESTS}/GammaTests.swift", "Gamma()", "FastTests.make()")
        self.edit(f"{TESTS}/FastTests.swift", "func testA", "static func make() {}\n  func testA")
        self.base = self.commit()
        self.edit(f"{TESTS}/FastTests.swift", "make() {}", "make() { _ = Quick() }")
        self.assertEqual(self.pick(), "BetaTests,GammaTests")
        self.edit(f"{TESTS}/GammaTests.swift", "testG", "testChanged")
        self.assertEqual(self.pick(), "GammaTests,BetaTests")

    def test_a_change_without_a_type_or_a_gui_class_picks_none(self):
        self.write("docs/a.md", "b\n")
        self.write(".github/workflows/ci.yml", "a: 1\n")
        self.edit(f"{LIB}/Quick.swift", "{}", "{ }")  # only a headless class names Quick
        self.assertEqual(self.pick(), "none")

    def test_what_cannot_be_read_is_the_whole_share_never_none(self):
        self.assertEqual(self.pick(), "full", "an empty diff")
        self.write("docs/a.md", "b\n")
        self.assertEqual(self.pick("0" * 40), "full", "an unknown base")
        for i in range(selection.MAX_CHANGED + 1):
            self.write(f"{LIB}/Many{i}.swift", f"struct Many{i} {{}}\n")
        self.assertEqual(self.pick(), "full", "too many files")

    def test_a_file_that_is_not_text_is_the_whole_share(self):
        (self.root / LIB / "Two.swift").write_bytes(b"public struct Alpha { \xff\xfe }\n")
        self.assertEqual(self.pick(), "full")


class StateRowTests(Repo):
    """#3053: a changed row of a state table picks the GUI classes that read the table or name the row."""
    TABLE = "desktop/tests/shared/states/cards.json"
    SCENES = "desktop/tests/shared/glance-scenes.json"

    def setUp(self):
        super().setUp()
        self.table({"open": 1, "close": 1})
        self.write(self.SCENES, json.dumps([{"id": "calm", "scene": "normal"}, {"id": "late", "scene": "used_up"}]))
        self.write(selection.SCENES, json.dumps({"version": 1, "scenes": [{"name": "normal", "n": 1}, {"name": "used_up", "n": 1}]}))
        self.write(f"{TESTS}/RowSupport.swift", 'struct CardRow { static let table = "../../desktop/tests/shared/states/cards.json" }\n')
        self.write(f"{TESTS}/AlphaTests.swift", 'final class AlphaTests: XCTestCase { func testA() { _ = CardRow.named("open") } }\n')
        self.write(f"{TESTS}/BetaTests.swift", 'final class BetaTests: XCTestCase { func testB() { _ = CardRow.named("close") } }\n')
        self.write(f"{TESTS}/GammaTests.swift", 'final class GammaTests: XCTestCase { func testG() { read("desktop/tests/shared/glance-scenes.json"); _ = "open" } }\n')
        self.base = self.commit()

    def table(self, rows):
        self.write(self.TABLE, json.dumps([{"id": k, "ms": v} for k, v in rows.items()]))

    pick = TypesTests.pick

    def test_the_class_that_names_the_changed_row_and_no_other(self):
        self.table({"open": 2, "close": 1})
        self.assertEqual(self.pick(), "AlphaTests", "GammaTests spells the word but reads another table")

    def test_a_removed_row_counts_and_an_unchanged_table_does_not(self):
        self.table({"open": 1})
        self.assertEqual(self.pick(), "BetaTests")
        self.write(self.TABLE, json.dumps([{"id": "close", "ms": 1}, {"id": "open", "ms": 1}], indent=1))
        self.assertEqual(self.pick(), "none", "another layout and order")

    def test_a_class_that_reads_the_table_itself(self):
        self.write(self.SCENES, json.dumps([{"id": "calm", "scene": "used_up"}, {"id": "late", "scene": "used_up"}]))
        self.assertEqual(self.pick(), "GammaTests")

    def test_a_glance_row_reaches_the_class_that_names_it_through_the_scene_list(self):
        glance = "desktop/tests/shared/states/glance.json"
        self.write(glance, json.dumps([{"id": "open", "en": "a"}, {"id": "calm", "en": "a"}]))
        self.base = self.commit()
        self.write(glance, json.dumps([{"id": "open", "en": "b"}, {"id": "calm", "en": "a"}]))
        self.assertEqual(self.pick(), "GammaTests")
        self.git("reset", "-q", "--hard", self.base)
        self.write(glance, json.dumps([{"id": "open", "en": "a"}, {"id": "calm", "en": "b"}]))
        self.assertEqual(self.pick(), "none", "no class names that row")

    def test_a_changed_scene_stands_for_the_rows_it_shows(self):
        self.write(f"{TESTS}/AlphaTests.swift", 'final class AlphaTests: XCTestCase { func testA() { _ = CardRow.named("late") } }\n')
        self.write(f"{TESTS}/RowSupport.swift", 'struct CardRow { static let table = "schema/app-cli/surfaces/scenes.json" }\n')
        self.base = self.commit()
        self.write(selection.SCENES, json.dumps({"version": 1, "scenes": [{"name": "normal", "n": 1}, {"name": "used_up", "n": 2}]}))
        self.assertEqual(self.pick(), "AlphaTests,GammaTests")

    def test_a_split_scene_stands_for_the_rows_it_shows(self):
        self.write(f"{TESTS}/AlphaTests.swift", 'final class AlphaTests: XCTestCase { func testA() { _ = CardRow.named("late") } }')
        self.write(f"{TESTS}/RowSupport.swift", 'struct CardRow { static let table = "schema/app-cli/surfaces/scenes" }')
        path = f"{selection.SCENE_DIRECTORY}/used_up.json"
        self.write(path, json.dumps({"name": "used_up", "n": 1}))
        self.base = self.commit()
        self.write(path, json.dumps({"name": "used_up", "n": 2}))
        self.assertEqual(self.pick(), "AlphaTests,GammaTests")

    def test_a_changed_scene_picks_a_class_that_reads_only_the_row_table(self):
        self.write(f"{TESTS}/AlphaTests.swift", 'final class AlphaTests: XCTestCase { func testA() { _ = CardRow.named("late") } }\n')
        self.write(f"{TESTS}/BetaTests.swift", 'final class BetaTests: XCTestCase { func testB() { _ = CardRow.named("calm") } }\n')
        self.write(f"{TESTS}/RowSupport.swift", 'struct CardRow { static let table = "desktop/tests/shared/glance-scenes.json" }\n')
        self.base = self.commit()
        self.write(selection.SCENES, json.dumps({"version": 1, "scenes": [{"name": "normal", "n": 1}, {"name": "used_up", "n": 2}]}))
        self.assertEqual(self.pick(), "AlphaTests,GammaTests", "BetaTests names a row of another scene")

    def test_a_table_spelled_by_its_file_name_alone_is_found(self):
        self.write(f"{TESTS}/RowSupport.swift", 'struct CardRow { static let table = folder.appendingPathComponent("cards.json") }\n')
        self.base = self.commit()
        self.table({"open": 2, "close": 1})
        self.assertEqual(self.pick(), "AlphaTests")

    def test_a_table_that_cannot_be_read_is_the_whole_share(self):
        self.write(self.TABLE, "not json")
        self.assertEqual(self.pick(), "full")


class SurfaceSceneTests(unittest.TestCase):
    # Both edits selected these five GUI classes on main, including the two that iterate over every scene.
    legacy = {"SettingsWindowCaptureTests", "TEGlanceFaceTests", "TEGlanceNativeContentTests",
              "TENotificationsSectionTests", "TEWidgetTileFaceTests"}

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.manifest = partition.load_manifest()
        sources = partition.package(self.manifest, selection.PACKAGE_KEY)["testSources"]
        (self.root / sources).parent.mkdir(parents=True)
        (self.root / sources).symlink_to(selection.ROOT / sources, target_is_directory=True)
        (self.root / "desktop/tests").mkdir(parents=True, exist_ok=True)
        (self.root / "desktop/tests/shared").symlink_to(selection.ROOT / "desktop/tests/shared", target_is_directory=True)

    def pick(self, path, before, after):
        target = self.root / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(after)
        # Only the fixture changed. Supply the diff, Swift tree, fixture lookup and old contents.
        with patch.object(selection, "package_graph", return_value=[]), \
                patch.object(selection, "git", side_effect=[path + "\0", "", path, before]):
            mode, classes = selection.select_types("base", "head", self.root, self.manifest)
        self.assertIn(mode, ("classes", "none"))
        return set(classes)

    def test_bundle_and_split_edits_keep_the_main_selection(self):
        for name, group in [("glance_used_four", "scenes"), ("noticeScenes", "noticeScenes")]:
            path = f"{selection.SCENE_DIRECTORY}/{name}.json"
            before = (selection.ROOT / path).read_text()
            edited = json.loads(before)
            if group == "scenes":
                edited["projection"]["rows"][0]["name"]["en"] = "Edited"
            else:
                edited[0]["permission"] = "denied"
            after = json.dumps(edited)

            def bundle(text):
                value = json.loads(text)
                return json.dumps({group: [value] if group == "scenes" else value})

            with self.subTest(name=name):
                bundled = self.pick(selection.SCENES, bundle(before), bundle(after))
                split = self.pick(path, before, after)
                self.assertGreaterEqual(bundled, self.legacy)
                self.assertGreaterEqual(split, bundled)

    def test_new_unknown_file_selects_scene_users(self):
        path = f"{selection.SCENE_DIRECTORY}/new-file.txt"
        self.assertGreaterEqual(self.pick(path, "", "new"), self.legacy)


def refused_if_selected(root, ref):
    """Every GUI class as if a change named it: (classes the hosted plan runs, tests of any class that it does not run with their
    reasons, tests that would be refused). What runs comes from the plan itself, not from the code that gives the reasons."""
    manifest = partition.load_manifest(root / TOOLS / "native-test-partition.json")
    partition.load_rocket_report(manifest, partition.trusted_frozen(root, ref))
    pkg = partition.package(manifest, "app-integration")
    module, gui = pkg["testModule"], set(partition.source_classes(root, pkg)) - set(pkg["headless"])
    codes, lists = selection.class_codes(root, pkg, gui | set(pkg["headless"])), selection.LeftOut(root, ref)
    suite = [f"{module}.{name}/{test}" for name in codes for test in sorted(selection.tests_with(codes[name], name, set()))]
    planned = {i.removeprefix(module + ".") for i in partition.plan(pkg, suite, "hosted-gui")[1]}
    every = {f"{name}/{test}": why for name in sorted(gui) for test, why in lists.reasons(name, codes[name]).items()}
    reasons = {test: why for test, why in every.items() if test not in planned}
    return sorted({i.split("/")[0] for i in planned}), reasons, sorted(t for t, why in reasons.items() if why is None)


class LeftOutListTests(Repo):
    def test_every_entry_needs_a_valid_name_and_a_reason(self):
        good = {"schemaVersion": 1, "skips": {"ATests/testA": "no Metal device"}, "buildFlags": {"MODELPLAN_X": "runs elsewhere"}}
        self.assertEqual(partition.left_out_entries(good)["skips"], good["skips"])
        for bad in ({**good, "skips": {"ATests/testA": " "}}, {**good, "skips": {"ATests": "x"}}, {**good, "buildFlags": {"DEBUG": "x"}},
                    {**good, "schemaVersion": 2}, {**good, "skip": {}}, {"schemaVersion": 1, "skips": {}}, []):
            with self.assertRaises(partition.PartitionError):
                partition.left_out_entries(bad)
            self.write(partition.LEFT_OUT_PATH, json.dumps(bad))
            self.assertEqual(len(partition.left_out_problems(self.root)), 1)

    def test_the_list_in_this_repository_holds_no_build_input_and_every_flag(self):
        self.assertEqual(partition.left_out_problems(selection.ROOT), [])
        listed = partition.left_out_entries(json.loads((selection.ROOT / partition.LEFT_OUT_PATH).read_text()))
        for test, reason in listed["skips"].items():
            self.assertNotRegex(reason, r"(?i)\bpins\b|canonical|synthetic|\bCLI\b", test)

    def test_every_test_of_every_gui_class_runs_here_or_has_a_reason(self):
        # So no pull request meets a refusal it did not cause.
        runs, reasons, refused = refused_if_selected(selection.ROOT, "HEAD")
        self.assertEqual(refused, [])
        self.assertGreater(len(runs), 100)
        self.assertGreater(len(reasons), 50)
        pkg = partition.package(partition.load_manifest(), "app-integration")
        gui = set(partition.source_classes(selection.ROOT, pkg)) - set(pkg["headless"])
        self.assertEqual(gui - set(runs) - {t.split("/")[0] for t in reasons}, set(), "a class without a test")

    def test_a_skip_of_the_headless_leg_is_judged_by_the_same_list(self):
        # #3351: the reader journey skipped in the pull request's headless leg, and the manifest called that allowed.
        pkg = partition.package(partition.load_manifest(), "app-integration")
        case = "D726ReaderRouteJourneys/testD726_ConsentToRealReaderCardByRoute"
        name, method = case.split("/")
        log = f"a.swift:1: -[M.{name} {method}] : Test skipped - no app server\nTest Case '-[M.{name} {method}]' skipped (0.1 seconds).\n"
        pkg = {**pkg, "testModule": "M"}
        self.assertEqual(partition.verify(pkg, [f"M.{case}"], log, "headless"), [], "the main train's own legs keep their rule")
        listed = partition.left_out_entries(json.loads((selection.ROOT / partition.LEFT_OUT_PATH).read_text()))
        self.assertEqual(partition.verify(pkg, [f"M.{case}"], log, "headless", listed["skips"]),
                         [f"skipped, and a skipped test is not a passed one: M.{case} (no app server)"])

    def test_the_reason_of_every_form_of_skip_is_named(self):
        for said, reason in (("Test skipped - no display", "no display"), ("Test skipped: required true value but got false - no display",
                             "required true value but got false - no display"), ("Test skipped", "no reason given")):
            log = f"a.swift:1: -[M.ATests testA] : {said}\nTest Case '-[M.ATests testA]' skipped (0.1 seconds).\n"
            self.assertIn(f"M.ATests/testA ({reason})", partition.verify({"testModule": "M"}, ["M.ATests/testA"], log, "headless", {})[0])

    def test_only_the_trusted_ref_counts(self):
        self.write(partition.LEFT_OUT_PATH, json.dumps({"schemaVersion": 1, "skips": {"XTests/testX": "mine"}, "buildFlags": {}}))
        self.assertNotIn("XTests/testX", partition.trusted_left_out(self.root, "origin/main")["skips"])
        self.assertEqual(partition.trusted_left_out(self.root, "origin/gone"), {"skips": {}, "buildFlags": {}}, "an unreadable ref allows nothing")
        (self.root / partition.LEFT_OUT_PATH).write_text("not json")
        self.git("update-ref", "refs/remotes/origin/main", self.commit())
        self.assertEqual(partition.trusted_left_out(self.root, "origin/main"), {"skips": {}, "buildFlags": {}}, "an invalid list allows nothing")


class UnstableListTests(Repo):
    ENTRY = {"issue": 7, "until": "2027-01-15", "evidence": "https://github.com/o/r/actions/runs/1"}

    def problems(self, classes, **over):
        self.write(partition.UNSTABLE_PATH, json.dumps({"schemaVersion": 1, "classes": classes, **over}))
        return partition.unstable_problems(self.root, partition.load_manifest(self.root / TOOLS / "native-test-partition.json"))

    def test_an_entry_needs_an_issue_an_end_date_and_evidence(self):
        self.assertEqual(self.problems({"BetaTests": self.ENTRY}), [])
        for key, word in (("issue", "an issue number"), ("until", "an end date"), ("evidence", "evidence")):
            self.assertIn(word, self.problems({"BetaTests": {k: v for k, v in self.ENTRY.items() if k != key}})[0])
        for bad in ({"issue": 0}, {"issue": "7"}, {"issue": True}, {"until": "soon"}, {"until": "2027-02-30"}, {"until": ""},
                    {"until": "20270115"}, {"evidence": "seen it"}, {"untill": "x"}):
            self.assertEqual(len(self.problems({"BetaTests": {**self.ENTRY, **bad}})), 1, bad)
        self.assertEqual(len(self.problems({"BetaTests": None})), 1)
        self.assertEqual(len(self.problems({}, schemaVersion=2)), 1)
        for name in ("FastTests", "GoneTests"):
            self.assertIn("no GUI class", self.problems({name: self.ENTRY})[0])

    def test_check_is_red_for_a_bad_list(self):
        script = [sys.executable, str(self.root / TOOLS / "native_test_partition.py"), "check", "--root", str(self.root)]
        run = lambda: subprocess.run(script, capture_output=True, text=True)
        before = run()
        self.assertNotIn("gui-unstable", before.stderr)
        self.problems({"BetaTests": {"issue": 7}})
        after = run()
        self.assertEqual(after.returncode, 1)
        self.assertIn("BetaTests needs an end date", after.stderr)
        self.write(partition.UNSTABLE_PATH, "not json")
        self.assertIn("gui-unstable.json: unreadable", run().stderr)

    def test_the_list_in_this_repository_is_valid(self):
        self.assertEqual(partition.unstable_problems(selection.ROOT, partition.load_manifest()), [])


class JobStepTests(Repo):
    """pr-gui-classes.sh itself, with a stub for swift."""

    def setUp(self):
        super().setUp()
        self.stub = self.tmp / "stub"
        self.stub.mkdir()
        (self.stub / "swift").write_text(STUB)
        (self.stub / "swift").chmod(0o755)
        self.suite = {"AlphaTests": "testA", "BetaTests": "testB", "GammaTests": "testG", "OwnerTests": "testO", "FastTests": "testA",
                      "WidgetTests": ["testA", "testB"], "WindowTests": "testA", **{f"Filler{i}Tests": "testA" for i in range(1, 7)},
                      **{f"Plain{i}Tests": "testA" for i in range(1, 6)}}

    def run_step(self, base=None, cap="60", idle="90", workflow=None, **plan):
        head = self.commit() if workflow is None else workflow["env"]["HEAD"]
        (self.stub / "plan.json").write_text(json.dumps({"listed": self.suite, **plan}))
        (self.stub / "calls").write_text("")
        output = self.tmp / "output"
        output.write_text("")
        env = {"PATH": f"{self.stub}:{os.environ['PATH']}", "STUB_DIR": str(self.stub), "RUNNER_TEMP": str(self.tmp),
               "GITHUB_OUTPUT": str(output), "SCRATCH": "s", "GUI_SECONDS": cap, "GUI_IDLE_SECONDS": idle, "HEAD": head,
               "BASE": self.base if base is None else base}
        command = ["bash", f"{TOOLS}/pr-gui-classes.sh"]
        if workflow is not None:
            env.update(workflow["env"])
            command = ["bash", "-eo", "pipefail", "-c", workflow["run"]]
        done = subprocess.run(command, cwd=self.root, env=env, capture_output=True, text=True)
        self.calls = (self.stub / "calls").read_text().splitlines()
        return done.returncode, output.read_text().strip().removeprefix("line="), done.stdout + done.stderr

    def change_beta(self):
        self.edit(f"{LIB}/Two.swift", "let b = 1", "let b = 2")

    def change_alpha_and_beta(self):
        self.edit(f"{LIB}/Two.swift", "secret = 1", "secret = 2")

    def test_the_named_classes_run_and_the_line_counts_them(self):
        self.change_beta()
        status, line, out = self.run_step()
        self.assertEqual(status, 0, out)
        self.assertRegex(line, r"^GUI classes: 1 ran, 16 left out; passed in \d+ s$")
        self.assertIn(r"--filter ^ModelPlanAppIntegrationTests\.(BetaTests)/", self.calls[1])

    @unittest.skipUnless(importlib.util.find_spec("yaml"), "workflow parsing requires PyYAML")
    def test_the_workflow_runs_the_original_class_after_head_moves(self):
        import yaml
        path = selection.ROOT / ".github/workflows/mac-compile-pr-job.yml"
        steps = yaml.safe_load(path.read_text())["jobs"]["build"]["steps"]
        gui = next(step for step in steps if step.get("id") == "gui")
        self.write("docs/a.md", "unrelated\n")
        unrelated = self.commit()
        self.git("reset", "--hard", self.base)
        self.change_beta()
        merged = self.commit()
        self.git("reset", "--soft", unrelated)
        self.assertEqual(self.git("diff", "--name-only", merged), "")
        self.assertEqual(selection.select_types(self.base, unrelated, self.root), ("none", []))
        values = {
            "${{ steps.base.outputs.base }}": self.base,
            "${{ steps.merge.outputs.merged }}": merged,
            "${{ steps.merge.outputs.main }}": self.base,
        }
        env = {name: values[value] for name, value in gui["env"].items()}
        workflow = {"env": env, "run": gui["run"]}
        status, line, out = self.run_step(workflow=workflow)
        self.assertEqual(status, 0, out)
        self.assertIn("GUI classes: 1 ran", line)
        self.assertIn(r"--filter ^ModelPlanAppIntegrationTests\.(BetaTests)/", self.calls[1])
        self.write(partition.LEFT_OUT_PATH, json.dumps({"schemaVersion": 1, "skips": {"BetaTests/testB": "skip"}, "buildFlags": {}}))
        self.git("update-ref", "refs/remotes/origin/main", self.commit())
        status, line, out = self.run_step(workflow=workflow, skips={"BetaTests": "unexpected skip"})
        self.assertNotEqual(status, 0, out)
        self.assertIn("BetaTests/testB (unexpected skip)", out)

    def test_a_failed_class_is_red_and_still_counted(self):
        self.change_beta()
        status, line, _ = self.run_step(fails=["BetaTests"])
        self.assertNotEqual(status, 0)
        self.assertRegex(line, r"^GUI classes: 1 ran, 16 left out; FAILED")
        self.assertNotEqual(self.run_step(fails=["BetaTests"], hides_status=True)[0], 0, "swift test itself ended with 0")

    def test_a_failure_in_an_early_batch_is_not_lost(self):
        # 16 hosted classes in one batch become several when the batch is small.
        script = self.root / TOOLS / "pr-gui-classes.sh"
        script.write_text(script.read_text().replace('batches --only "$only"', 'batches --size 3 --only "$only"'))
        status, line, out = self.run_step(base="", fails=["AlphaTests"])
        self.assertNotEqual(status, 0)
        self.assertGreater(len(self.calls), 4)
        self.assertRegex(line, r"^GUI classes: 16 ran, 1 left out; .*FAILED")

    def test_a_selected_class_that_did_not_run_is_red(self):
        self.change_beta()
        self.assertNotEqual(self.run_step(silent=["BetaTests"])[0], 0, "swift ran nothing")
        status, _, out = self.run_step(listed={c: t for c, t in self.suite.items() if c != "BetaTests"})
        self.assertNotEqual(status, 0, "not in the built suite")
        self.assertIn("absent from the built suite: BetaTests", out)
        self.assertNotEqual(self.run_step(list_status=1)[0], 0, "the listing failed")

    def left_out_on_main(self, skips=(), flags=()):
        self.git("reset", "-q", "--hard", self.base)
        self.write(partition.LEFT_OUT_PATH, json.dumps({"schemaVersion": 1, "skips": dict(skips), "buildFlags": dict(flags)}))
        self.base = self.commit()
        self.git("update-ref", "refs/remotes/origin/main", self.base)

    def test_a_skipped_test_is_red_and_named_with_its_reason(self):
        self.change_beta()
        why = "Generate the build-time pins for the canonical cockpit"
        status, line, out = self.run_step(skips={"BetaTests": why})
        self.assertNotEqual(status, 0)
        self.assertIn(f"skipped, and a skipped test is not a passed one: ModelPlanAppIntegrationTests.BetaTests/testB ({why})", out)
        self.assertIn("FAILED", line)

    def test_a_skip_that_main_allows_is_green_and_the_pull_request_cannot_allow_its_own(self):
        self.left_out_on_main(skips={"BetaTests/testB": "no Metal device"})
        self.change_beta()
        status, line, out = self.run_step(skips={"BetaTests": "No Metal device"})
        self.assertEqual(status, 0, out)
        self.assertIn("BetaTests (its tests skipped)", line)
        self.left_out_on_main()
        self.change_beta()
        self.write(partition.LEFT_OUT_PATH, json.dumps({"schemaVersion": 1, "skips": {"BetaTests/testB": "mine"}, "buildFlags": {}}))
        self.assertNotEqual(self.run_step(skips={"BetaTests": "No Metal device"})[0], 0)

    def test_a_class_behind_a_build_flag_is_refused_unless_main_gives_the_reason(self):
        def hide():
            self.change_alpha_and_beta()
            text = (self.root / TESTS / "BetaTests.swift").read_text()
            self.write(f"{TESTS}/BetaTests.swift", f"#if MODELPLAN_NEW\n{text}#endif\n")
            return self.run_step(listed={c: t for c, t in self.suite.items() if c != "BetaTests"})
        status, line, out = hide()
        self.assertNotEqual(status, 0, out)
        self.assertIn("1 ran", line, "the others still ran")
        self.assertIn("REFUSED, left out although the change names their subject: BetaTests", line)
        self.left_out_on_main(flags={"MODELPLAN_NEW": "runs in another job"})
        status, line, out = hide()
        self.assertEqual(status, 0, out)
        self.assertIn("1 asked for but not run here: BetaTests (build flag MODELPLAN_NEW)", line)

    def two_tests(self):
        """BetaTests with testB and testMore on main; both are in the built suite."""
        self.write(f"{TESTS}/BetaTests.swift", "final class BetaTests: XCTestCase {\n  func testB() { _ = Beta() }\n  func testMore() {}\n}\n")
        self.base = self.commit()
        self.git("update-ref", "refs/remotes/origin/main", self.base)
        self.suite["BetaTests"] = ["testB", "testMore"]

    def test_one_test_behind_a_new_build_flag_is_refused_until_main_names_the_flag(self):
        self.two_tests()
        def hide():
            self.change_beta()
            self.edit(f"{TESTS}/BetaTests.swift", "  func testB() { _ = Beta() }\n", "#if MODELPLAN_NEW\n  func testB() { _ = Beta() }\n#endif\n")
            return self.run_step(listed={**self.suite, "BetaTests": ["testMore"]})
        status, line, out = hide()
        self.assertNotEqual(status, 0, out)
        self.assertRegex(line, r"1 ran, 16 left out; REFUSED, [^:]*: BetaTests/testB; FAILED")
        self.left_out_on_main(flags={"MODELPLAN_NEW": "runs in another job"})
        status, line, out = hide()
        self.assertEqual(status, 0, out)
        self.assertIn("1 asked for but not run here: BetaTests/testB (build flag MODELPLAN_NEW)", line)

    def test_one_test_in_the_heads_own_preexisting_skip_is_refused_and_mains_counts(self):
        self.two_tests()
        path = f"{TOOLS}/native-test-partition.json"
        def skip():
            manifest = json.loads((self.root / path).read_text())
            manifest["packages"]["app-integration"]["preexistingSkip"] = ["BetaTests/testB"]
            self.write(path, json.dumps(manifest))
        self.change_beta()
        skip()
        status, line, out = self.run_step()
        self.assertNotEqual(status, 0, out)
        self.assertRegex(line, r"REFUSED, [^:]*: BetaTests/testB; FAILED")
        self.assertIn("expected on the hosted-gui leg but not executed: ModelPlanAppIntegrationTests.BetaTests/testB", out)
        self.git("reset", "-q", "--hard", self.base)
        skip()
        self.base = self.commit()
        self.git("update-ref", "refs/remotes/origin/main", self.base)
        self.change_beta()
        status, line, out = self.run_step()
        self.assertEqual(status, 0, out)
        self.assertIn("BetaTests/testB (preexistingSkip)", line)

    def test_a_long_list_with_a_reason_is_cut_in_the_line_and_whole_in_the_log(self):
        self.left_out_on_main(flags={"MODELPLAN_NEW": "runs in another job"})
        self.change_beta()
        tests = "".join(f"  func testFar{i}() {{}}\n" for i in range(7))
        self.write(f"{TESTS}/BetaMore.swift", f"#if MODELPLAN_NEW\nextension BetaTests {{\n{tests}}}\n#endif\n")
        status, line, out = self.run_step()
        self.assertEqual(status, 0, out)
        self.assertIn("7 asked for but not run here: BetaTests/testFar0, ", line)
        self.assertIn("BetaTests/testFar4 and 2 more (build flag MODELPLAN_NEW)", line)
        self.assertIn("BetaTests/testFar5, BetaTests/testFar6", out)

    def test_a_test_of_an_extension_in_another_file_counts(self):
        self.two_tests()
        self.change_beta()
        self.write(f"{TESTS}/BetaMore.swift", "#if MODELPLAN_NEW\nextension BetaTests {\n  func testFar() {}\n}\n#endif\n")
        status, line, out = self.run_step()
        self.assertNotEqual(status, 0, out)
        self.assertRegex(line, r"REFUSED, [^:]*: BetaTests/testFar; FAILED")

    def test_the_headless_leg_expects_a_test_that_only_the_head_leaves_out(self):
        path = f"{TOOLS}/native-test-partition.json"
        manifest = json.loads((self.root / path).read_text())
        name = manifest["packages"]["app-integration"]["headless"][0]
        manifest["packages"]["app-integration"]["preexistingSkip"] = [f"{name}/testLater"]
        self.write(path, json.dumps(manifest))
        names = manifest["packages"]["app-integration"]["headless"]
        ids = [f"ModelPlanAppIntegrationTests.{n}/testA" for n in names]
        (self.tmp / "list").write_text("\n".join([*ids, f"ModelPlanAppIntegrationTests.{name}/testLater"]))
        (self.tmp / "log").write_text("".join(f"Test Case '-[{i.replace('/', ' ')}]' passed (0.1 seconds).\n" for i in ids))
        verify = lambda *more: subprocess.run([sys.executable, f"{TOOLS}/native_test_partition.py", "verify", "--static", "--package", "app-integration", "--leg", "headless",
                                               "--list", str(self.tmp / "list"), "--log", str(self.tmp / "log"), *more], cwd=self.root, capture_output=True, text=True)
        self.assertEqual(verify().returncode, 0, "without the option as before")
        done = verify("--left-out-ref", "origin/main")
        self.assertEqual(done.returncode, 1)
        self.assertIn(f"expected on the headless leg but not executed: ModelPlanAppIntegrationTests.{name}/testLater", done.stderr)

    def rocket_cases(self, *cases, on_main=True):
        self.git("reset", "-q", "--hard", self.base)
        self.write(partition.FROZEN_PATH, json.dumps({"nativeGuiCases": {f"app-integration:{case}": "Rocket only" for case in cases}}))
        if on_main:
            self.base = self.commit()
            self.git("update-ref", "refs/remotes/origin/main", self.base)

    def test_a_class_whose_cases_are_all_in_the_rocket_report_is_named_alone_and_beside_another(self):
        self.rocket_cases("BetaTests/testB")
        self.change_beta()
        status, line, out = self.run_step()
        self.assertEqual(status, 0, out)
        self.assertRegex(line, r"^GUI classes: 0 ran, 17 left out; 1 asked for but not run here: BetaTests \(Rocket report\); passed")
        self.edit(f"{LIB}/Two.swift", "secret = 1", "secret = 2")
        status, line, out = self.run_step()
        self.assertEqual(status, 0, out)
        self.assertRegex(line, r"^GUI classes: 1 ran, 16 left out; 1 asked for but not run here: BetaTests \(Rocket report\); passed")

    def test_a_case_that_is_not_in_the_rocket_report_and_did_not_run_is_refused(self):
        self.write(f"{TESTS}/BetaTests.swift", "final class BetaTests: XCTestCase { func testB() { _ = Beta() }; func testMore() {} }\n")
        self.base = self.commit()
        self.rocket_cases("BetaTests/testB")
        self.change_alpha_and_beta()
        status, line, out = self.run_step()  # the built suite lacks testMore
        self.assertNotEqual(status, 0, out)
        self.assertIn("BetaTests/testMore", line.split("REFUSED")[1])
        self.assertNotIn("BetaTests/testB,", line.split("REFUSED")[1])

    def test_a_rocket_case_only_in_the_pull_requests_own_head_is_refused(self):
        self.rocket_cases("BetaTests/testB", on_main=False)
        self.change_alpha_and_beta()
        status, line, out = self.run_step(silent=["BetaTests"])
        self.assertNotEqual(status, 0, out)
        self.assertRegex(line, r"1 ran, 16 left out; REFUSED, left out although the change names their subject: BetaTests; FAILED")

    def test_a_pull_request_cannot_hand_its_class_to_the_owners_mac(self):
        self.change_alpha_and_beta()
        path = f"{TOOLS}/native-test-partition.json"
        manifest = json.loads((self.root / path).read_text())
        package = manifest["packages"]["app-integration"]
        package["ownerGui"] = ["BetaTests", "OwnerTests"]
        package["ownerGuiReasons"]["BetaTests"] = "second display"
        self.write(path, json.dumps(manifest))
        status, line, out = self.run_step()
        self.assertNotEqual(status, 0, out)
        self.assertIn("REFUSED, left out although the change names their subject: BetaTests", line)

    def test_no_named_type_runs_nothing_and_says_so(self):
        self.write("docs/a.md", "b\n")
        status, line, _ = self.run_step()
        self.assertEqual((status, self.calls), (0, []))
        self.assertRegex(line, r"^GUI classes: 0 ran, 17 left out; none names a changed type or state row; passed")

    def test_a_selection_that_cannot_be_made_runs_the_whole_hosted_share(self):
        self.write("docs/a.md", "b\n")
        for why, base in [("the merge base could not be read", ""), ("unreadable diff", "0" * 40)]:
            status, line, out = self.run_step(base=base)
            self.assertEqual(status, 0, why + out)
            self.assertRegex(line, r"^GUI classes: 16 ran, 1 left out; no selection could be made", why)
            self.assertNotEqual(self.run_step(base=base, silent=list(self.suite))[0], 0, why + ": nothing ran, so it is red")
        for i in range(selection.MAX_CHANGED + 1):
            self.write(f"{LIB}/Many{i}.swift", f"struct Many{i} {{}}\n")
        status, line, _ = self.run_step()
        self.assertEqual(status, 0)
        self.assertRegex(line, r"^GUI classes: 16 ran, 1 left out; no selection could be made", "too many files")

    def test_a_class_of_the_owners_mac_is_named_as_not_run(self):
        self.edit(f"{LIB}/OwnerOnly.swift", "{}", "{ }")
        status, line, out = self.run_step()
        self.assertEqual(status, 0, out)
        self.assertIn("0 ran, 17 left out; 1 asked for but not run here: OwnerTests (second display)", line)

    def test_inherited_class_requires_whole_run_and_its_execution(self):
        self.edit(f"{TESTS}/AlphaTests.swift", "final class AlphaTests", "class AlphaTests")
        self.write(f"{TESTS}/AddedWindowTests.swift",
                   "import XCTest\nfinal class AddedWindowTests: AlphaTests {\n    func testAdded() { XCTFail() }\n}\n")
        self.suite["AddedWindowTests"] = ["testA", "testAdded"]
        status, line, out = self.run_step(fails=["AddedWindowTests"])
        self.assertIn("changed class of unknown kind", out)
        self.assertIn("whole hosted share required", line)
        self.assertEqual(len(self.calls), 2)
        self.assertNotIn("--filter", self.calls[1])
        self.assertIn("BetaTests testB]' passed", out)
        self.assertIn("AddedWindowTests testAdded]' failed", out)
        self.assertNotEqual(status, 0, out)
        status, _, out = self.run_step(silent=["AddedWindowTests"])
        self.assertNotEqual(status, 0, out)
        self.assertIn("expected on the hosted-gui leg but not executed: ModelPlanAppIntegrationTests.AddedWindowTests/testAdded", out)

    def test_alias_and_changed_superclass_require_whole_run(self):
        path = f"{TESTS}/AliasTests.swift"
        self.write(path, "import XCTest\ntypealias Base = XCTestCase\ntypealias OtherBase = XCTestCase\n"
                   "final class AliasTests: Base { func testAlias() {} }\n")
        self.suite["AliasTests"] = "testAlias"
        for base in ("Base", "OtherBase"):
            with self.subTest(base=base):
                if base == "OtherBase":
                    self.base = self.git("rev-parse", "HEAD")
                    self.edit(path, ": Base", ": OtherBase")
                status, line, out = self.run_step()
                self.assertEqual(status, 0, out)
                self.assertIn("changed class of unknown kind", out)
                self.assertIn("whole hosted share required", line)
                self.assertIn("AliasTests testAlias]' passed", out)

    def test_swift_only_class_overrides_filtered_and_empty_selections(self):
        self.suite["ListedOnlyTests"] = "testWindow"
        self.change_beta()
        for selection_kind in ("filtered", "empty"):
            with self.subTest(selection=selection_kind):
                status, line, out = self.run_step(silent=["ListedOnlyTests"])
                self.assertIn("classes known only to Swift: ListedOnlyTests", out)
                self.assertIn("whole hosted share required", line)
                self.assertEqual(len(self.calls), 2)
                self.assertNotIn("--filter", self.calls[1])
                self.assertIn("AlphaTests testA]' passed", out)
                self.assertNotEqual(status, 0, out)
                self.assertIn("expected on the hosted-gui leg but not executed: ModelPlanAppIntegrationTests.ListedOnlyTests/testWindow", out)
            if selection_kind == "filtered":
                self.base = self.git("rev-parse", "HEAD")
                self.write(f"{LIB}/Unused.swift", "struct Unused {}\n")

    def test_extension_in_another_file_runs_its_class_only(self):
        self.write(f"{TESTS}/BetaMore.swift", "extension BetaTests {\n  func testFar() {}\n}\n")
        self.suite["BetaTests"] = ["testB", "testFar"]
        status, line, out = self.run_step()
        self.assertEqual(status, 0, out)
        self.assertIn("GUI classes: 1 ran", line)
        self.assertIn(r"--filter ^ModelPlanAppIntegrationTests\.(BetaTests)/", self.calls[1])
        self.assertIn("BetaTests testFar]' passed", out)
        self.assertNotIn("AlphaTests testA]", out)

    def test_qualified_new_class_triggers_whole_leg_and_its_failure_blocks(self):
        self.write(f"{TESTS}/AddedWindowTests.swift",
                   "import XCTest\nfinal class AddedWindowTests: XCTest.XCTestCase { func testAdded() { XCTFail() } }\n")
        self.suite["AddedWindowTests"] = "testAdded"
        status, line, out = self.run_step(fails=["AddedWindowTests"])
        self.assertIn("whole hosted share required", line, out)
        self.assertEqual(len(self.calls), 2, "listing and one XCTest process")
        self.assertNotIn("--filter", self.calls[1])
        self.assertIn("BetaTests testB]' passed", out)
        self.assertIn("AddedWindowTests testAdded]' failed", out)
        self.assertNotEqual(status, 0, out)
        self.assertIn("FAILED", line)
        status, _, out = self.run_step(listed={c: t for c, t in self.suite.items() if c != "AddedWindowTests"})
        self.assertNotEqual(status, 0, out)
        self.assertIn("absent from the built suite: AddedWindowTests", out)

    def test_harness_change_requires_every_listed_hosted_class_in_the_log(self):
        self.write(f"{TESTS}/MainTeardown.swift", "func tearDownOnMain() {}\n")
        # Only the built suite knows this class. The source scan cannot define the expected share.
        self.suite["ListedOnlyTests"] = "testWindow"
        status, line, out = self.run_step(silent=["ListedOnlyTests"])
        self.assertIn("whole hosted share required", line, out)
        self.assertIn("BetaTests testB]' passed", out)
        self.assertNotEqual(status, 0, out)
        self.assertIn("expected on the hosted-gui leg but not executed: ModelPlanAppIntegrationTests.ListedOnlyTests/testWindow", out)

    def test_new_class_runs_with_others_and_a_late_class_blocks(self):
        self.write(f"{TESTS}/NewTests.swift", "final class NewTests: XCTestCase { func testNew() {} }\n")
        self.suite["NewTests"] = "testNew"
        status, line, out = self.run_step(fails=["BetaTests"])
        self.assertNotEqual(status, 0, out)
        self.assertEqual(len(self.calls), 2, "listing and one XCTest process")
        self.assertIn("17 ran, 1 left out", line)
        self.assertIn("whole hosted share required", line)
        status, line, out = self.run_step(cap="6", seconds={"BetaTests": 60})
        self.assertNotEqual(status, 0, out)
        self.assertIn("BetaTests", line)
        self.assertIn("FAILED", line)

    def test_the_time_cap_names_what_did_not_fit_and_does_not_fail(self):
        self.change_alpha_and_beta()
        status, line, out = self.run_step(cap="6", seconds={"BetaTests": 60})
        self.assertEqual(status, 0, out)
        self.assertRegex(line, r"^GUI classes: 1 ran, 16 left out; 1 did not fit into the time cap and stay in the train: BetaTests; passed in \d+ s$")
        self.assertLess(int(line.split()[-2]), 14)
        self.assertIn("::warning title=GUI classes held for the main train::did not fit into the time cap: BetaTests", out)

    def test_a_gui_user_of_a_headless_helper_outside_the_cap_is_named(self):
        self.edit(f"{TESTS}/BetaTests.swift", "Beta()", "FastTests.make()")
        self.edit(f"{TESTS}/FastTests.swift", "func testA", "static func make() {}\n  func testA")
        self.base = self.commit()
        self.edit(f"{TESTS}/FastTests.swift", "make() {}", "make() { _ = Quick() }")
        self.edit(f"{TESTS}/AlphaTests.swift", "Alpha()", "Alpha(); _ = 1")
        status, line, out = self.run_step(cap="6", seconds={"BetaTests": 60})
        self.assertEqual(status, 0, out)
        self.assertIn("GUI selection, the closest first: AlphaTests,BetaTests", out)
        self.assertNotIn("FastTests", self.calls[1])
        self.assertRegex(line, r"^GUI classes: 1 ran, 16 left out; 1 did not fit into the time cap and stay in the train: BetaTests; passed in \d+ s$")
        self.assertLess(int(line.split()[-2]), 14)
        self.assertIn("::warning title=GUI classes held for the main train::did not fit into the time cap: BetaTests", out)

    def test_batches_after_the_cap_are_named_too(self):
        # Install the small-batch harness on the base before changing the classes.
        script = self.root / TOOLS / "pr-gui-classes.sh"
        script.write_text(script.read_text().replace('batches --only "$only"', 'batches --size 1 --only "$only"'))
        self.base = self.commit()
        self.change_alpha_and_beta()
        self.edit(f"{LIB}/More.swift", "{ self }", "{ self + self }")
        status, line, out = self.run_step(cap="6", seconds={"BetaTests": 60})
        self.assertEqual(status, 0, out)
        self.assertIn("2 did not fit into the time cap and stay in the train: BetaTests, GammaTests;", line)

    def test_the_time_cap_never_hides_a_failure(self):
        self.change_alpha_and_beta()
        self.assertNotEqual(self.run_step(cap="6", seconds={"BetaTests": 60}, fails=["AlphaTests"])[0], 0, "a finished class failed")
        self.assertNotEqual(self.run_step(cap="6", seconds={"BetaTests": 60}, fails_then_waits=["BetaTests"])[0], 0, "an unfinished one did")

    def test_a_cap_before_the_first_class_and_a_hang_are_red(self):
        self.change_beta()
        status, line, out = self.run_step(cap="5", seconds={"BetaTests": 60})
        self.assertNotEqual(status, 0)
        self.assertIn("before one GUI class finished", out)
        self.git("reset", "-q", "--hard", self.base)
        self.change_alpha_and_beta()
        status, line, out = self.run_step(cap="7", idle="3", seconds={"BetaTests": 60})
        self.assertNotEqual(status, 0)
        self.assertRegex(out, r"the GUI classes hung: no output for \d+ s")
        self.assertIn("FAILED", line)

    def test_an_unstable_class_does_not_block_until_its_end_date(self):
        def on_main(entry):
            self.git("reset", "-q", "--hard", self.base)
            self.write(partition.UNSTABLE_PATH, json.dumps({"schemaVersion": 1, "classes": {"BetaTests": entry}}))
            self.git("update-ref", "refs/remotes/origin/main", self.commit())
            self.git("reset", "-q", "--hard", self.base)
            self.change_alpha_and_beta()
        today = datetime.datetime.now(datetime.timezone.utc).date()
        later, before = str(today + datetime.timedelta(days=9)), str(today - datetime.timedelta(days=2))
        entry = {**UnstableListTests.ENTRY, "until": later}
        on_main(entry)
        status, line, out = self.run_step(fails=["BetaTests"])
        self.assertEqual(status, 0, out)
        self.assertRegex(line, rf"^GUI classes: 1 ran, 16 left out; unstable on hosted Macs, not run here: BetaTests \(#7, until {later}\); passed")
        for why, bad in (("the end date has passed", {**entry, "until": before}), ("no issue", {"until": later, "evidence": entry["evidence"]}),
                         ("no end date", {"issue": 7, "evidence": entry["evidence"]})):
            on_main(bad)
            self.assertNotEqual(self.run_step(fails=["BetaTests"])[0], 0, why)

    def test_a_pull_request_cannot_excuse_its_own_class(self):
        self.change_beta()
        until = str(datetime.date.today() + datetime.timedelta(days=9))
        self.write(partition.UNSTABLE_PATH, json.dumps({"schemaVersion": 1, "classes": {"BetaTests": {**UnstableListTests.ENTRY, "until": until}}}))
        self.assertNotEqual(self.run_step(fails=["BetaTests"])[0], 0)


if __name__ == "__main__":
    unittest.main()
