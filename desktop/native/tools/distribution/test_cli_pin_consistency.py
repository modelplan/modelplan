# SPDX-License-Identifier: MIT
import hashlib
import importlib.util
import json
import os
import plistlib
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

PATH = Path(__file__).with_name('check_cli_pin_consistency.py')
spec = importlib.util.spec_from_file_location('cli_pin_consistency', PATH)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

class SyntheticRepo:
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.repo = Path(self.tmp.name)
        self.git('init', '-q')
        self.git('config', 'user.email', 'synthetic@example.invalid')
        self.git('config', 'user.name', 'Synthetic')
        (self.repo / 'cli').mkdir()
        (self.repo / 'cli' / 'source.go').write_text('one\n')
        self.pin = self.repo / 'desktop/native/consent-cli-pin.json'
        self.pin.parent.mkdir(parents=True)
        self.pin.write_text(json.dumps({'version': '0.5.52'}))
        minimum = self.repo / module.MINIMUM
        minimum.parent.mkdir(parents=True, exist_ok=True)
        minimum.write_text('public static let minimumAppServerVersion = "0.5.52"\n')
        self.git('add', '.')
        self.git('commit', '-qm', 'base')
        self.base = self.git('rev-parse', 'HEAD').strip()
        self.git('tag', 'v0.5.52')

    def git(self, *args):
        return subprocess.check_output(['git', '-C', str(self.repo), *args], text=True)

    def commit(self):
        self.git('add', '.')
        self.git('commit', '-qm', 'change')

    def merge_of_head(self, base=None):
        """The pull request's merge commit, made without moving HEAD off the pull request head."""
        return self.git('commit-tree', 'HEAD^{tree}', '-p', base or self.base, '-p', 'HEAD', '-m', 'merge').strip()


class CLIPinConsistencyTests(SyntheticRepo, unittest.TestCase):
    def test_unchanged_cli_passes_and_stale_cli_fails(self):
        module.assert_pin_matches(self.repo)
        (self.repo / 'cli/source.go').write_text('two\n')
        self.commit()
        with self.assertRaisesRegex(ValueError, 'differs'):
            module.assert_pin_matches(self.repo)

    def test_repin_ignores_tests_and_upgrade_fixtures_only(self):
        (self.repo / 'cli/source_test.go').write_text('test\n')
        fixture = self.repo / 'cli/cmd/modelplan/testdata/upgrade/v0.5.52/state.json'
        fixture.parent.mkdir(parents=True)
        fixture.write_text('{}')
        self.commit()
        module.assert_pin_matches(self.repo)

        product = self.repo / 'cli/cmd/modelplan/testdata_extra/embedded.json'
        product.parent.mkdir()
        product.write_text('{}')
        self.commit()
        with self.assertRaisesRegex(ValueError, r'changed paths \(1\):\ncli/cmd/modelplan/testdata_extra/embedded.json'):
            module.assert_pin_matches(self.repo)

    def test_missing_tag_and_invalid_pin_fail_closed(self):
        self.pin.write_text(json.dumps({'version': '0.5.53'}))
        with self.assertRaisesRegex(ValueError, 'tag'):
            module.assert_pin_matches(self.repo)
        self.pin.write_text(json.dumps({'version': '../bad'}))
        with self.assertRaisesRegex(ValueError, 'version'):
            module.assert_pin_matches(self.repo)

    def test_candidate_or_pin_change_triggers(self):
        (self.repo / 'cli/source.go').write_text('two\n')
        self.commit()
        event = {'pull_request': {'base': {'sha': self.base}, 'head': {'ref': 'feature'}, 'labels': [], 'title': 'routine'}}
        self.assertFalse(module.requires_check(self.repo, event, self.merge_of_head()))
        event['pull_request']['labels'] = [{'name': 'release-candidate'}]
        self.assertTrue(module.requires_check(self.repo, event, self.merge_of_head()))
        event['pull_request']['labels'] = []
        self.pin.write_text(json.dumps({'version': '0.5.51'}))
        self.commit()
        self.assertTrue(module.requires_check(self.repo, event, self.merge_of_head()))

    def test_new_tag_and_repin_accept_matching_tree(self):
        (self.repo / 'cli/source.go').write_text('two\n')
        self.commit()
        self.git('tag', 'v0.5.53')
        self.pin.write_text(json.dumps({'version': '0.5.53'}))
        self.commit()
        module.assert_pin_matches(self.repo)

    def test_tag_cannot_be_older_than_the_app_minimum(self):
        self.git('tag', 'v0.5.49')
        self.pin.write_text(json.dumps({'version': '0.5.49'}))
        with self.assertRaisesRegex(ValueError, 'older than the app minimum'):
            module.assert_pin_matches(self.repo)


SOURCE = {'arm64': 'a' * 64, 'x86_64': 'b' * 64}
ROOT = Path(__file__).resolve().parents[4]


def write_app(app, reports='modelplan 0.5.52', *, release=True, exit_code=0, declared='0.5.52', sources=SOURCE):
    """Synthetic helper executable plus the records package-neutral.sh writes after sealing."""
    helper = app / 'Contents/Helpers/modelplan'
    helper.parent.mkdir(parents=True, exist_ok=True)
    (app / 'Contents/Resources').mkdir(exist_ok=True)
    helper.write_text(f'#!/bin/sh\n[ "$1" = version ] || exit 2\nprintf "%s\\n" "{reports}"\nexit {exit_code}\n')
    helper.chmod(0o755)
    digest = hashlib.sha256(helper.read_bytes()).hexdigest()
    (app / 'Contents/Resources/modelplan.sha256').write_text(digest + '\n')
    info = {'CFBundleExecutable': 'ModelPlan', 'ModelPlanPublicSource': 'c' * 40,
            'ModelPlanBundledHelperSHA256': digest}
    if release:
        info.update({'ModelPlanHelperVersion': declared, 'ModelPlanSourceHelperSHA256ByArchitecture': sources})
    (app / 'Contents/Info.plist').write_bytes(plistlib.dumps(info))
    return app


class BundledHelperTests(unittest.TestCase):
    """The packaged Contents/Helpers/modelplan must be the declared pinned release."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        root = Path(self.tmp.name)
        self.pin = root / 'consent-cli-pin.json'
        self.pin.write_text(json.dumps({'version': '0.5.52', 'sourceSHA256ByArchitecture': SOURCE}))
        self.app = root / 'ModelPlan.app'
        self.helper = self.app / 'Contents/Helpers/modelplan'
        self.helper.parent.mkdir(parents=True)

    def package(self, *args, **options):
        write_app(self.app, *args, **options)

    def check(self, **options):
        return module.assert_helper_matches(self.app, self.pin, **options)

    def test_owner_helper_requires_full_source_exact_version_and_no_release_identity(self):
        sha = 'c' * 40
        version = '0.5.52+owner.' + sha[:12]
        self.package('modelplan ' + version, release=False)
        self.assertEqual(self.check(source_sha=sha), version)
        for wrong in (sha[:12], sha[:12] + 'a' * 28, ''):
            with self.assertRaisesRegex(ValueError, 'source SHA'):
                self.check(source_sha=wrong)
        with self.assertRaisesRegex(ValueError, 'release identity'):
            self.check(source_sha=sha, require_release_identity=True)
        for wrong in ('0.5.52', '0.5.52+perf.' + sha[:12], version + '0'):
            self.package('modelplan ' + wrong, release=False)
            with self.assertRaisesRegex(ValueError, 'bundled helper reports'):
                self.check(source_sha=sha)
        self.package('modelplan ' + version)
        with self.assertRaisesRegex(ValueError, 'release helper identity'):
            self.check(source_sha=sha)

    def test_owner_helper_must_match_both_hashes(self):
        sha = 'c' * 40
        self.package('modelplan 0.5.52+owner.' + sha[:12], release=False)
        self.helper.write_bytes(self.helper.read_bytes() + b'\n')
        with self.assertRaisesRegex(ValueError, 'recorded hash'):
            self.check(source_sha=sha)
        digest = hashlib.sha256(self.helper.read_bytes()).hexdigest()
        (self.app / 'Contents/Resources/modelplan.sha256').write_text(digest + '\n')
        with self.assertRaisesRegex(ValueError, 'metadata hash'):
            self.check(source_sha=sha)

    def test_pinned_release_helper_passes_through_its_own_version_report(self):
        self.package()
        self.assertEqual(self.check(require_release_identity=True), '0.5.52')
        self.package(release=False)
        self.assertEqual(self.check(), '0.5.52')

    def test_helper_reporting_another_build_is_refused(self):
        # Older release, an unreleased source build and a source build stamped on top of the pin.
        for reported in ('modelplan 0.5.51', 'modelplan 0.5.53', 'modelplan 0.1.0-dev',
                         'modelplan 0.5.52+e2e.0123456789ab', 'modelplan 0.5.52-rc.1', 'modelplan'):
            with self.subTest(reported=reported):
                self.package(reported)
                with self.assertRaisesRegex(ValueError, 'bundled helper reports'):
                    self.check()

    def test_helper_that_cannot_report_a_version_is_refused(self):
        self.package(exit_code=3)
        with self.assertRaisesRegex(ValueError, 'could not report'):
            self.check()
        self.package()
        self.helper.chmod(0o644)
        with self.assertRaisesRegex(ValueError, 'could not report'):
            self.check()

    def test_helper_replaced_after_its_records_were_written_is_refused(self):
        self.package()
        self.helper.write_text('#!/bin/sh\necho "modelplan 0.5.52"\n')
        self.helper.chmod(0o755)
        with self.assertRaisesRegex(ValueError, 'recorded hash'):
            self.check()
        # Matching resource record but stale Info.plist hash.
        digest = hashlib.sha256(self.helper.read_bytes()).hexdigest()
        (self.app / 'Contents/Resources/modelplan.sha256').write_text(digest + '\n')
        with self.assertRaisesRegex(ValueError, 'metadata hash'):
            self.check()

    def test_declared_identity_must_equal_the_pin(self):
        self.package(declared='0.5.49')
        with self.assertRaisesRegex(ValueError, "declares helper '0.5.49'"):
            self.check()
        self.package(sources={**SOURCE, 'arm64': '0' * 64})
        with self.assertRaisesRegex(ValueError, 'source hashes'):
            self.check()
        self.package(release=False)
        with self.assertRaisesRegex(ValueError, 'lacks a release helper identity'):
            self.check(require_release_identity=True)

    def test_missing_or_linked_helper_and_invalid_pin_fail_closed(self):
        with self.assertRaisesRegex(ValueError, 'missing'):
            self.check()
        self.package()
        real = self.helper.with_name('real-modelplan')
        self.helper.rename(real)
        self.helper.symlink_to(real)
        with self.assertRaisesRegex(ValueError, 'linked'):
            self.check()
        self.pin.write_text(json.dumps({'version': '0.5.52-dev'}))
        with self.assertRaisesRegex(ValueError, 'pin version'):
            self.check()


class CandidateCommandTests(SyntheticRepo, unittest.TestCase):
    """The command a candidate job runs: bundled helper and source tree must both match the pin."""

    def run_gate(self, *args):
        return subprocess.run([sys.executable, str(PATH), '--repo', str(self.repo), *args],
                              capture_output=True, text=True)

    def make_app(self, reports):
        # Outside the synthetic repository so the App does not dirty its tree.
        outside = tempfile.TemporaryDirectory()
        self.addCleanup(outside.cleanup)
        return write_app(Path(outside.name) / 'candidate.app', reports, release=False)

    def write_exception(self, **overrides):
        record = {
            'pin_commit': self.base,
            'candidate_cli_tree': self.git('rev-parse', 'HEAD:cli').strip(),
            'changed_paths': ['cli/source.go'],
            'reason': 'Reviewed older engine for this candidate',
            'missing_claimed_fixes': ['New provider fix'],
        }
        record.update(overrides)
        path = self.repo / module.EXCEPTION
        path.parent.mkdir(exist_ok=True)
        path.write_text(json.dumps(record))
        self.commit()

    def change_cli(self):
        (self.repo / 'cli/source.go').write_text('newer engine\n')
        self.commit()

    def test_release_candidate_default_gate(self):
        self.assertEqual(self.run_gate('--release-candidate').returncode, 0)
        self.change_cli()
        result = self.run_gate('--release-candidate')
        self.assertEqual(result.returncode, 1)
        self.assertIn('cli/source.go', result.stderr)
        self.assertIn('Cut a CLI release and re-pin', result.stderr)
        self.assertIn(module.EXCEPTION, result.stderr)
        self.write_exception()
        result = self.run_gate('--release-candidate')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('New provider fix', result.stdout)
        self.assertEqual(self.run_gate('--release-candidate', '--exact').returncode, 1)
        self.assertEqual(self.run_gate('--release-candidate', '--exact', '--commit', self.base).returncode, 0)
        reviewed = self.git('rev-parse', 'HEAD').strip()
        # Even edits to the same changed path invalidate the reviewed tree.
        (self.repo / 'cli/source.go').write_text('another engine fix\n')
        self.commit()
        result = self.run_gate('--release-candidate')
        self.assertEqual(result.returncode, 1)
        self.assertIn('stale engine pin exception', result.stderr)
        self.assertEqual(self.run_gate('--release-candidate', '--commit', reviewed).returncode, 0)
        (self.repo / 'cli/source.go').write_text('one\n')
        self.commit()
        result = self.run_gate('--release-candidate')
        self.assertEqual(result.returncode, 1)
        self.assertIn('stale engine pin exception', result.stderr)

    def test_fixture_only_repin_requires_clearing_the_old_exception(self):
        fixture = self.repo / 'cli/testdata/upgrade/v0.5.52/state.json'
        fixture.parent.mkdir(parents=True)
        fixture.write_text('{}')
        self.commit()
        self.write_exception(changed_paths=[str(fixture.relative_to(self.repo))])
        result = self.run_gate('--force')
        self.assertEqual(result.returncode, 1)
        self.assertIn('stale engine pin exception', result.stderr)
        (self.repo / module.EXCEPTION).write_text('null\n')
        self.commit()
        result = self.run_gate('--force')
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_exception_must_match_pin_and_paths_and_describe_missing_fixes(self):
        self.change_cli()
        for overrides, message in (
                ({'pin_commit': '0' * 40}, 'stale'),
                ({'changed_paths': []}, 'stale'),
                ({'reason': ''}, 'invalid'),
                ({'missing_claimed_fixes': []}, 'invalid')):
            with self.subTest(overrides=overrides):
                self.write_exception(**overrides)
                result = self.run_gate('--release-candidate')
                self.assertEqual(result.returncode, 1)
                self.assertIn(message + ' engine pin exception', result.stderr)

    def test_ordinary_pr_does_not_enforce_candidate_tree(self):
        self.change_cli()
        event = {'pull_request': {'base': {'sha': self.base}, 'head': {'ref': 'feature'},
                                  'labels': [], 'title': 'routine'}}
        path = self.repo / 'event.json'
        path.write_text(json.dumps(event))
        result = self.run_gate('--event', str(path), '--merge', self.merge_of_head())
        self.assertEqual(result.returncode, 0, result.stderr)
        event['pull_request']['labels'] = [{'name': 'release-candidate'}]
        path.write_text(json.dumps(event))
        self.assertEqual(self.run_gate('--event', str(path), '--merge', self.merge_of_head()).returncode, 1)

    def test_event_without_a_merge_commit_of_the_head_is_refused(self):
        self.change_cli()
        path = self.repo / 'event.json'
        path.write_text(json.dumps({'pull_request': {'base': {'sha': self.base}, 'head': {'ref': 'feature'},
                                                     'labels': [], 'title': 'routine'}}))
        head = self.git('rev-parse', 'HEAD').strip()
        reversed_parents = self.git('commit-tree', 'HEAD^{tree}', '-p', head, '-p', self.base, '-m', 'merge').strip()
        for merge, message in (([], 'missing pull request merge commit'),
                               (['--merge', 'HEAD'], 'missing pull request merge commit'),
                               (['--merge', head], 'not a merge of'),
                               (['--merge', reversed_parents], 'not a merge of'),
                               (['--merge', '0' * 40], 'not a merge of')):
            with self.subTest(merge=merge):
                result = self.run_gate('--event', str(path), *merge)
                self.assertEqual(result.returncode, 1)
                self.assertIn(message, result.stderr)

    def test_path_diagnostic_is_capped(self):
        for index in range(module.PATH_LIMIT + 2):
            (self.repo / 'cli' / f'file-{index:02}.go').write_text('new\n')
        self.commit()
        result = self.run_gate('--release-candidate')
        self.assertEqual(result.returncode, 1)
        self.assertIn('changed paths (22)', result.stderr)
        self.assertIn('... and 2 more', result.stderr)
        self.assertNotIn('cli/file-21.go', result.stderr)

    def test_stale_engine_candidate_is_refused_even_when_helper_matches_the_pin(self):
        # Today's owner build: the released 0.5.52 helper inside an App whose cli/ moved on.
        app = self.make_app('modelplan 0.5.52')
        self.assertEqual(self.run_gate('--force', '--app', str(app)).returncode, 0)
        (self.repo / 'cli/source.go').write_text('newer engine\n')
        self.commit()
        result = self.run_gate('--force', '--app', str(app))
        self.assertEqual(result.returncode, 1)
        self.assertIn('differs from pinned CLI tag v0.5.52', result.stderr)
        # Helper-only mode (routine builds) still passes; it makes no source-tree claim.
        self.assertEqual(self.run_gate('--app', str(app)).returncode, 0)

    def test_candidate_with_a_different_helper_is_refused(self):
        app = self.make_app('modelplan 0.1.0-dev')
        result = self.run_gate('--force', '--app', str(app))
        self.assertEqual(result.returncode, 1)
        self.assertIn("bundled helper reports 'modelplan 0.1.0-dev'", result.stderr)
        result = self.run_gate('--app', str(app), '--require-release-identity')
        self.assertEqual(result.returncode, 1)
        self.assertIn('lacks a release helper identity', result.stderr)


class StaleEventBaseTests(SyntheticRepo, unittest.TestCase):
    """#2956: the shipped repo-checks step, with an event base.sha from before a re-pin on main."""

    STEP = '      - name: "CLI candidate pin: compare candidate or changed native pin to its release tag"\n'

    def setUp(self):
        super().setUp()
        script = self.repo / PATH.relative_to(ROOT)
        script.parent.mkdir(parents=True, exist_ok=True)
        script.write_bytes(PATH.read_bytes())
        script.with_name('source_cli.py').write_bytes(PATH.with_name('source_cli.py').read_bytes())
        self.commit()
        self.event_base = self.git('rev-parse', 'HEAD').strip()
        self.git('branch', '-M', 'main')
        self.git('checkout', '-qb', 'pr')
        (self.repo / 'cli/feature.go').write_text('pull request\n')
        self.commit()
        # Main releases a new CLI and re-pins after the event base.
        self.git('checkout', '-q', 'main')
        (self.repo / 'cli/source.go').write_text('released\n')
        self.commit()
        self.git('tag', 'v0.5.53')
        self.pin.write_text(json.dumps({'version': '0.5.53'}))
        self.commit()

    def merge_main_into_pr(self):
        self.git('checkout', '-q', 'pr')
        self.git('merge', '-q', '--no-edit', 'main')

    def run_step(self, **event):
        """Run the step's own command in a merge checkout, with the PR head in a second worktree."""
        head = self.git('rev-parse', 'pr').strip()
        self.git('checkout', '-q', '--detach', 'main')
        self.git('merge', '-q', '--no-ff', '--no-edit', 'pr')
        outside = tempfile.TemporaryDirectory()
        self.addCleanup(outside.cleanup)
        temp = Path(outside.name)
        self.git('worktree', 'add', '-q', '--detach', str(temp / 'pr-head'), head)
        pr = {'base': {'sha': self.event_base}, 'head': {'ref': 'pr', 'sha': head}, 'labels': [], 'title': 'routine'}
        (temp / 'pr-event.json').write_text(json.dumps({'pull_request': {**pr, **event}}))
        step = (ROOT / '.github/workflows/repo-checks.yml').read_text().split(self.STEP)[1].split('\n      - ')[0]
        command = step.split('        run: ')[1].split('\n')[0]
        environment = {**os.environ, 'RUNNER_TEMP': str(temp),
                       'GITHUB_SHA': self.git('rev-parse', 'HEAD').strip()}
        return subprocess.run(['bash', '-eo', 'pipefail', '-c', command], cwd=self.repo, env=environment,
                              capture_output=True, text=True)

    def assert_refused(self, result):
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn('differs from pinned CLI tag', result.stderr)

    def test_repin_on_main_is_not_the_pull_requests_pin_change(self):
        self.merge_main_into_pr()
        result = self.run_step()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('not a release candidate or native CLI pin change', result.stdout)

    def test_release_candidate_is_still_enforced(self):
        self.merge_main_into_pr()
        self.assert_refused(self.run_step(labels=[{'name': 'release-candidate'}]))

    def test_pull_request_that_moves_the_pin_back_is_still_enforced(self):
        self.merge_main_into_pr()
        self.pin.write_text(json.dumps({'version': '0.5.52'}))
        self.commit()
        self.assert_refused(self.run_step())

    def test_pull_request_that_repins_like_main_is_still_enforced(self):
        # Same pin bytes as main, so the merge commit shows no pin change; the pull request's own diff does.
        self.git('checkout', '-q', 'pr')
        self.pin.write_text(json.dumps({'version': '0.5.53'}))
        self.commit()
        self.assert_refused(self.run_step())


class WorkflowWiringTests(unittest.TestCase):
    def test_official_release_enforces_source_tree_before_packaging(self):
        workflow = (ROOT / '.github/workflows/macos-release.yml').read_text()
        step = ('      - name: Require the release candidate CLI tree to match its reviewed pin\n'
                '        if: ${{ !inputs.owner_test }}\n'
                '        run: python3 desktop/native/tools/distribution/check_cli_pin_consistency.py --release-candidate')
        self.assertIn(step, workflow)
        self.assertLess(workflow.index(step), workflow.index('Fetch CLI archives from the reviewed native consent pin'))

    def test_built_apps_are_checked_against_the_pin_they_were_packaged_from(self):
        neutral = (ROOT / '.github/workflows/macos-distribution.yml').read_text()
        self.assertIn('check_cli_pin_consistency.py --app "$RUNNER_TEMP/neutral-build/ModelPlan.app" '
                      '--pin desktop/native/consent-cli-pin.json --require-release-identity', neutral)
        self.assertLess(neutral.index('package-neutral.sh "$RUNNER_TEMP/cli-archives"'),
                        neutral.index('check_cli_pin_consistency.py --app'))
        smoke = (ROOT / '.github/workflows/desktop.yml').read_text()
        self.assertIn('check_cli_pin_consistency.py --app "$RUNNER_TEMP/smoke-neutral-build/ModelPlan.app" '
                      '--pin codex/cli-pin.json', smoke)


if __name__ == '__main__':
    unittest.main()
