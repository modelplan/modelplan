# SPDX-License-Identifier: MIT
"""D57: find and verify the app built from the selected ref, before or after the rename."""
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[4]
SCRIPT = ROOT / 'desktop/native/verification/walkthrough/one-app.sh'
PACKAGER = ROOT / 'desktop/native/tools/package-neutral.sh'
WORKFLOW = (ROOT / '.github/workflows/test-build-walkthrough.yml').read_text()


class OneAppTests(unittest.TestCase):
    FINDER = ('app=$(bash "$GITHUB_WORKSPACE/desktop/native/verification/walkthrough/one-app.sh" '
              '"$RUNNER_TEMP/subject-build")')

    def find(self, *names):
        with tempfile.TemporaryDirectory() as folder:
            for name in names:
                (Path(folder) / name / 'Contents').mkdir(parents=True)
            result = subprocess.run(['bash', str(SCRIPT), folder], capture_output=True, text=True)
            return result.returncode, result.stdout.strip().removeprefix(folder + '/')

    def test_renamed_and_pre_rename_bundles_are_found(self):
        self.assertEqual(self.find('ModelPlan.app'), (0, 'ModelPlan.app'))
        self.assertEqual(self.find('ModelPlan Community.app'), (0, 'ModelPlan Community.app'))

    def test_none_both_or_other_names_are_refused(self):
        for names in ((), ('ModelPlan.app', 'ModelPlan Community.app'), ('Other.app',)):
            with self.subTest(names=names):
                self.assertNotEqual(self.find(*names)[0], 0)

    def assert_in_order(self, lines, expected):
        self.assertEqual([line for line in lines if line in expected], expected)

    def test_packaged_app_signature_is_checked_before_use(self):
        # The selected ref signs and verifies the bundle before the packaging command returns.
        self.assert_in_order(PACKAGER.read_text().splitlines(), [
            'set -euo pipefail',
            'codesign --force --sign - --options runtime "$app"',
            'codesign --verify --deep --strict "$app"',
            "printf '%s\\n' \"$app\"",
        ])

        # The workflow must stop on a failed package or helper check before exposing APP.
        lines = [line.strip() for line in WORKFLOW.splitlines()]
        self.assert_in_order(lines[lines.index('walkthrough:'):], [
            '- name: Package the ref with the cockpit entry open',
            'set -euo pipefail',
            'bash desktop/native/tools/package-neutral.sh "$RUNNER_TEMP/cli-archives" '
            '"$RUNNER_TEMP/subject-build" --owner-test',
            self.FINDER,
            'python3 "$GITHUB_WORKSPACE/desktop/native/tools/distribution/'
            'check_cli_pin_consistency.py" --repo . --app "$app" --source-sha "$SHA"',
            'echo "APP=$app" >> "$GITHUB_ENV"',
            'python3 "$dir/walkthrough.py" --app "$APP" --out "$RUNNER_TEMP/walkthrough" '
            '--home "$RUNNER_TEMP/profile" \\',
        ])

    def test_workflow_uses_the_finder_for_the_packaged_app(self):
        lines = [line.strip() for line in WORKFLOW.splitlines()]
        self.assertEqual([line for line in lines if line.startswith('app=')], [self.FINDER])
        self.assertEqual([line for line in lines if 'APP=' in line], ['echo "APP=$app" >> "$GITHUB_ENV"'])


if __name__ == '__main__':
    unittest.main()
