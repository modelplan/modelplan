# SPDX-License-Identifier: MIT
"""#3053: the GUI classes of the pull request's own Mac job: which are picked, and that nothing unreadable is green."""
import json
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

import gui_test_selection as selection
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
STUB = """#!/bin/bash
echo "$@" >> "$STUB_DIR/calls"
[ "$1" = test ] || exit 9
if [ "$2" = list ]; then cat "$STUB_DIR/list"; exit "$(cat "$STUB_DIR/list-status" 2>/dev/null || echo 0)"; fi
cat "$STUB_DIR/log"
exit "$(cat "$STUB_DIR/status" 2>/dev/null || echo 0)"
"""


class Repo(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="gui-classes-")
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name)
        self.root = self.tmp / "repo"
        for rel, text in {**FILES, **SOURCES}.items():
            self.write(rel, text)
        self.write(f"{TOOLS}/native-test-partition.json", json.dumps({**MANIFEST, "packages": {"app-integration": PACKAGE}}))
        for name in ("gui_test_selection.py", "native_test_partition.py", "pr-gui-classes.sh", "gui-watchdog.pl"):
            shutil.copy(selection.ROOT / TOOLS / name, self.root / TOOLS / name)
        self.git("init", "-q")
        self.base = self.commit()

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


class JobStepTests(Repo):
    """pr-gui-classes.sh itself, with a stub for swift."""

    CASES = {"AlphaTests": "testA", "BetaTests": "testB", "GammaTests": "testG", "OwnerTests": "testO", "FastTests": "testA",
             "WidgetTests": "testA", "WindowTests": "testA"}

    def setUp(self):
        super().setUp()
        self.stub = self.tmp / "stub"
        self.stub.mkdir()
        (self.stub / "swift").write_text(STUB)
        (self.stub / "swift").chmod(0o755)
        self.suite = dict(self.CASES)
        for i in range(1, 7):
            self.suite[f"Filler{i}Tests"] = "testA"
        for i in range(1, 6):
            self.suite[f"Plain{i}Tests"] = "testA"

    def run_step(self, ran, base=None, status=0, listed=None, list_status=0, verdict="passed", seconds="60"):
        module = "ModelPlanAppIntegrationTests"
        head = self.commit()
        listed = self.suite if listed is None else listed
        (self.stub / "list").write_text("".join(f"{module}.{c}/{t}\n" for c, t in listed.items()))
        (self.stub / "list-status").write_text(str(list_status))
        (self.stub / "log").write_text("".join(f"Test Case '-[{module}.{c} {self.suite[c]}]' {verdict} (0.1 seconds).\n" for c in ran))
        (self.stub / "status").write_text(str(status))
        (self.stub / "calls").write_text("")
        output = self.tmp / "output"
        output.write_text("")
        env = {"PATH": f"{self.stub}:{os.environ['PATH']}", "STUB_DIR": str(self.stub), "RUNNER_TEMP": str(self.tmp),
               "GITHUB_OUTPUT": str(output), "SCRATCH": "s", "GUI_SECONDS": seconds, "HEAD": head, "BASE": self.base if base is None else base}
        done = subprocess.run(["bash", f"{TOOLS}/pr-gui-classes.sh"], cwd=self.root, env=env, capture_output=True, text=True)
        self.calls = (self.stub / "calls").read_text().splitlines()
        return done.returncode, output.read_text().strip().removeprefix("line="), done.stdout + done.stderr

    def hosted(self):
        return [c for c in self.suite if c not in ("FastTests", "OwnerTests")]

    def test_the_named_classes_run_and_the_line_counts_them(self):
        self.edit(f"{LIB}/Two.swift", "let b = 1", "let b = 2")
        status, line, out = self.run_step(["BetaTests"])
        self.assertEqual(status, 0, out)
        self.assertRegex(line, r"^GUI classes: 1 ran, 16 left out; passed in \d+ s$")
        self.assertIn(r"--filter ^ModelPlanAppIntegrationTests\.(BetaTests)/", self.calls[1])

    def test_a_failed_class_is_red_and_still_counted(self):
        self.edit(f"{LIB}/Two.swift", "let b = 1", "let b = 2")
        status, line, _ = self.run_step(["BetaTests"], status=1, verdict="failed")
        self.assertNotEqual(status, 0)
        self.assertRegex(line, r"^GUI classes: 1 ran, 16 left out; FAILED")
        # Even when swift test itself ends with 0.
        self.assertNotEqual(self.run_step(["BetaTests"], verdict="failed")[0], 0)

    def test_a_selected_class_that_did_not_run_is_red(self):
        self.edit(f"{LIB}/Two.swift", "let b = 1", "let b = 2")
        self.assertNotEqual(self.run_step([])[0], 0, "swift ran nothing")
        listed = {c: t for c, t in self.suite.items() if c != "BetaTests"}
        status, line, out = self.run_step([], listed=listed)
        self.assertNotEqual(status, 0, "not in the built suite")
        self.assertIn("absent from the built suite: BetaTests", out)
        self.assertNotEqual(self.run_step(["BetaTests"], list_status=1)[0], 0, "the listing failed")

    def test_no_named_type_runs_nothing_and_says_so(self):
        self.write("docs/a.md", "b\n")
        status, line, _ = self.run_step([])
        self.assertEqual((status, self.calls), (0, []))
        self.assertRegex(line, r"^GUI classes: 0 ran, 17 left out; none names a changed type; passed")

    def test_a_selection_that_cannot_be_made_runs_the_whole_hosted_share(self):
        self.write("docs/a.md", "b\n")
        for why, base in [("the merge base could not be read", ""), ("unreadable diff", "0" * 40)]:
            status, line, out = self.run_step(self.hosted(), base=base)
            self.assertEqual(status, 0, why + out)
            self.assertRegex(line, r"^GUI classes: 16 ran, 1 left out; no selection could be made", why)
            self.assertNotEqual(self.run_step([], base=base)[0], 0, why + ": nothing ran, so it is red")
        for i in range(selection.MAX_CHANGED + 1):
            self.write(f"{LIB}/Many{i}.swift", f"struct Many{i} {{}}\n")
        self.assertNotEqual(self.run_step([])[0], 0, "too many files: nothing ran, so it is red")

    def test_a_class_of_the_owners_mac_is_named_as_not_run(self):
        self.edit(f"{LIB}/OwnerOnly.swift", "{}", "{ }")
        status, line, out = self.run_step([])
        self.assertEqual(status, 0, out)
        self.assertRegex(line, r"0 ran, 17 left out; 1 asked for but not run here \([^)]*\): OwnerTests")

    def test_a_hang_is_red(self):
        self.edit(f"{LIB}/Two.swift", "let b = 1", "let b = 2")
        (self.stub / "swift").write_text("#!/bin/bash\nsleep 60\n")
        status, line, out = self.run_step([], seconds="2")
        self.assertNotEqual(status, 0)
        self.assertRegex(out, "hung and was stopped|no time left")
        self.assertIn("FAILED", line)


if __name__ == "__main__":
    unittest.main()
