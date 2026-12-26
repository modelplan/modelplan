# SPDX-License-Identifier: MIT
"""#3577: without Go the walkthrough tests pass on macOS (the train's Mac runner has none) and fail on Linux in
GitHub Actions (the job that proves them)."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

TESTS = Path(__file__).resolve().parent
# The platform is set after these imports, so only the tests' own condition reads it. A subtest reports as its test.
RUN = """
import json, shutil, subprocess, sys, tempfile, unittest
sys.platform = sys.argv[1]
sys.path.insert(0, sys.argv[2])
result = unittest.TextTestRunner().run(unittest.defaultTestLoader.loadTestsFromName("test_walkthrough"))
rows = lambda found: [[getattr(test, "test_case", test).id(), text] for test, text in found]
with open(sys.argv[3], "w") as report:
    json.dump({"ran": result.testsRun, "skipped": rows(result.skipped), "errors": rows(result.errors),
               "failures": rows(result.failures)}, report)
"""


def without_go(platform):
    """test_walkthrough on that platform in GitHub Actions, with a PATH that holds no go."""
    with tempfile.TemporaryDirectory() as empty:
        report = Path(empty) / "report.json"
        run = subprocess.run([sys.executable, "-B", "-c", RUN, platform, str(TESTS), str(report)],
                             env=dict(os.environ, PATH=empty, GITHUB_ACTIONS="true"),
                             capture_output=True, text=True, timeout=600, check=True)
        return json.loads(report.read_text()), run.stderr[-4000:]


class WithoutGo(unittest.TestCase):
    def test_macos_skips_and_linux_in_github_actions_fails_the_same_tests(self):
        mac, log = without_go("darwin")
        self.assertEqual((mac["errors"], mac["failures"]), ([], []), log)
        skipped = {name for name, why in mac["skipped"] if why.startswith("requires Go")}
        self.assertIn("test_walkthrough.AcceptanceSeedTests.test_engine_members_follow_manifest_order", skipped, log)

        linux, log = without_go("linux")
        self.assertEqual(linux["ran"], mac["ran"])
        self.assertEqual([why for _, why in linux["skipped"] if why.startswith("requires Go")], [], log)
        self.assertEqual({name for name, _ in linux["errors"]}, skipped, log)
        self.assertEqual([trace for _, trace in linux["errors"] if "FileNotFoundError" not in trace or "'go'" not in trace],
                         [], log)


if __name__ == "__main__":
    unittest.main()
