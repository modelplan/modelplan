# SPDX-License-Identifier: MIT
"""D57: find and verify the app built from the selected ref, before or after the rename."""
from pathlib import Path
import re
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[4]
SCRIPT = ROOT / 'desktop/native/verification/walkthrough/one-app.sh'
BUILD = SCRIPT.with_name('build-parts.sh').read_text()
BUILD_COMMAND = 'bash "$GITHUB_WORKSPACE/desktop/native/verification/walkthrough/build-parts.sh"'
PACKAGER = ROOT / 'desktop/native/tools/package-neutral.sh'
WORKFLOW = (ROOT / '.github/workflows/test-build-walkthrough.yml').read_text()


class OneAppTests(unittest.TestCase):
    FINDER = ('app=$(bash "$GITHUB_WORKSPACE/desktop/native/verification/walkthrough/one-app.sh" '
              '"$build")')
    LOCAL_FINDER = FINDER.replace('$build', '$RUNNER_TEMP/local-app')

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

    def job(self, name):
        # The hosted verification suite uses only the Python standard library.
        jobs = re.findall(rf'^  {name}:\n(.*?)(?=^  \S|\Z)', WORKFLOW, re.M | re.S)
        self.assertEqual(len(jobs), 1, name)
        return jobs[0]

    def step(self, job, heading, condition=None):
        steps = re.split(r'^      - ', job, flags=re.M)[1:]
        matches = [step for step in steps if step.startswith(heading)]
        self.assertEqual(len(matches), 1, heading)
        self.assertNotIn('continue-on-error:', matches[0])
        self.assertEqual(re.findall(r'(?m)^        if: (.*)$', matches[0]), [condition] if condition else [])
        return matches[0]

    def strict_commands(self, step):
        self.assertIn('\n        run: |\n          set -euo pipefail\n', step)
        return [line.strip() for line in step.splitlines()]

    def test_workflow_uses_the_finder_for_the_packaged_app(self):
        for name in ('package', 'walkthrough'):
            self.assertEqual(self.job(name).count(BUILD_COMMAND), 1)
        lines = [line.strip() for line in (BUILD + WORKFLOW).splitlines()]
        self.assertEqual([line for line in lines if line.startswith('app=')],
                         [self.FINDER, self.LOCAL_FINDER])
        self.assertEqual([line for line in lines if 'APP=' in line], ['echo "APP=$app" >> "$GITHUB_ENV"'])

    def test_packaged_app_signature_is_checked_before_use(self):
        # The selected ref signs and verifies the bundle before the packaging command returns.
        self.assert_in_order(PACKAGER.read_text().splitlines(), [
            'set -euo pipefail',
            'codesign --force --sign - --options runtime ${app_entitlements[@]+"${app_entitlements[@]}"} "$app"',
            'codesign --verify --deep --strict "$app"',
            "printf '%s\\n' \"$app\"",
        ])

        package = self.job('package')
        walk = self.job('walkthrough')
        self.assertNotIn('strategy:', package)
        self.assertNotIn('continue-on-error:', package + walk)
        self.assertIn('\n    needs: [resolve, package]\n', walk)
        self.assertIn("\n    if: ${{ needs.resolve.outputs.busy != 'true' && needs.package.result == 'success' }}\n", walk)
        self.assertEqual(re.findall(r'(?m)^          - leg: (\S+)$', walk), [
            'synthetic', 'dogfood-zh', 'dogfood-en', 'dogfood-zh-black', 'dogfood-en-black', 'keychain',
        ])
        self.assertEqual((WORKFLOW + BUILD).count('package-neutral.sh'), 1)
        identity = ('python3 "$GITHUB_WORKSPACE/desktop/native/tools/distribution/'
                    'check_cli_pin_consistency.py" --repo . --app "$app" --source-sha "$SHA"')
        build = self.step(package, 'name: Package and check the closed app and separate cockpit')
        upload = self.step(package, 'uses: actions/upload-artifact@')
        self.assertLess(package.index(build), package.index(upload))
        self.assertIn('id: archive', build)
        self.assertIn('id: upload', upload)
        self.assertIn('path: ${{ runner.temp }}/parts.zip', upload)
        self.assertIn('if-no-files-found: error', upload)
        self.assertIn('checksum: ${{ steps.archive.outputs.checksum }}', package)
        self.assertIn('artifact: ${{ steps.upload.outputs.artifact-id }}', package)
        self.assertIn('SHA: ${{ needs.resolve.outputs.sha }}', build)
        self.assert_in_order(BUILD.splitlines(), [
            'set -euo pipefail',
            '[[ "$(git rev-parse HEAD)" == "$SHA" ]]',
            'bash desktop/native/tools/package-neutral.sh "$RUNNER_TEMP/cli-archives" "$build" --owner-test-parts',
            self.FINDER,
            'python3 "$tools/check_cli_pin_consistency.py" --repo . --app "$app" --source-sha "$SHA"',
            'python3 "$tools/owner_test_parts.py" check-parts --parts "$parts" --repo .',
            'codesign --verify --deep --strict "$parts/ModelPlan.app"',
        ])
        self.assert_in_order(self.strict_commands(build), [
            'set -euo pipefail',
            BUILD_COMMAND,
            'ditto -c -k --sequesterRsrc "$RUNNER_TEMP/parts" "$RUNNER_TEMP/parts.zip"',
            'python3 "$GITHUB_WORKSPACE/desktop/native/tools/distribution/owner_test_parts.py" '
            'check-archive --archive "$RUNNER_TEMP/parts.zip"',
            """checksum=$(shasum -a 256 "$RUNNER_TEMP/parts.zip" | cut -d ' ' -f 1)""",
            'echo "checksum=$checksum" >> "$GITHUB_OUTPUT"',
        ])

        # Every leg must stop on a failed transfer or check before exposing APP.
        fetch = "${{ steps.inventory.outputs.rebuild != 'true' }}"
        download = self.step(walk, 'uses: actions/download-artifact@', fetch)
        verify = self.step(walk, 'name: Verify the transferred parts', fetch)
        retry = self.step(walk, 'name: Rebuild expired parts', "${{ steps.inventory.outputs.rebuild == 'true' }}")
        assemble = self.step(walk, 'name: Assemble and verify the local app')
        use = self.step(walk, 'name: Walk the app')
        order = [walk.index(step) for step in (download, verify, retry, assemble, use)]
        self.assertEqual(order, sorted(order))
        self.assertIn('SHA: ${{ needs.resolve.outputs.sha }}', retry)
        self.assertIn('run: ' + BUILD_COMMAND, retry)
        self.assertIn('artifact-ids: ${{ needs.package.outputs.artifact }}', download)
        self.assertIn('path: ${{ runner.temp }}', download)
        self.assertIn('CHECKSUM: ${{ needs.package.outputs.checksum }}', verify)
        self.assertIn('MODES: ${{ needs.package.outputs.modes }}', verify)
        self.assertIn('SHA: ${{ needs.resolve.outputs.sha }}', assemble)
        self.assertIn('SHA: ${{ needs.resolve.outputs.sha }}', use)
        self.assert_in_order(self.strict_commands(verify), [
            'set -euo pipefail',
            '[[ "$CHECKSUM" =~ ^[0-9a-f]{64}$ ]]',
            r"""printf '%s  %s\n' "$CHECKSUM" "$RUNNER_TEMP/parts.zip" | shasum -a 256 -c -""",
            'python3 "$GITHUB_WORKSPACE/desktop/native/tools/distribution/owner_test_parts.py" '
            'check-archive --archive "$RUNNER_TEMP/parts.zip"',
            'ditto -x -k "$RUNNER_TEMP/parts.zip" "$RUNNER_TEMP/parts"',
            r"""printf '%s  %s\n' "$MODES" "$RUNNER_TEMP/modes" | shasum -a 256 -c -""",
            'codesign --verify --deep --strict "$RUNNER_TEMP/parts/ModelPlan.app"',
        ])
        self.assert_in_order(self.strict_commands(assemble), [
            'set -euo pipefail',
            'python3 "$GITHUB_WORKSPACE/desktop/native/tools/distribution/owner_test_parts.py" '
            'assemble --parts "$RUNNER_TEMP/parts" --output "$RUNNER_TEMP/local-app" --repo .',
            self.LOCAL_FINDER,
            'test -x "$app/Contents/MacOS/ModelPlan"',
            'test -x "$app/Contents/Helpers/modelplan"',
            'codesign --force --sign - --options runtime "$app"',
            'codesign --verify --deep --strict "$app"',
            identity,
            'echo "APP=$app" >> "$GITHUB_ENV"',
        ])
        self.assert_in_order([line.strip() for line in use.splitlines()], [
            'python3 "$dir/walkthrough.py" --app "$APP" --out "$RUNNER_TEMP/walkthrough" '
            '--home "$RUNNER_TEMP/profile" \\',
        ])


if __name__ == '__main__':
    unittest.main()
