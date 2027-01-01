# SPDX-License-Identifier: MIT
import hashlib
import json
import plistlib
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import check_cli_pin_consistency as module
import source_cli

SHA = 'c' * 40
SOURCE = {'arm64': 'a' * 64, 'x86_64': 'b' * 64}
VERSION = source_cli.app_version(SHA)
PATH = Path(__file__).with_name('check_cli_pin_consistency.py')
ROOT = PATH.resolve().parents[4]


class BundledHelperTests(unittest.TestCase):
    def setUp(self):
        self.app = Path(self.enterContext(tempfile.TemporaryDirectory())) / 'ModelPlan.app'
        self.helper = self.app / module.HELPER
        self.helper.parent.mkdir(parents=True)
        (self.app / 'Contents/Resources').mkdir()
        self.exe = self.app / 'Contents/MacOS/ModelPlan'
        self.exe.parent.mkdir()
        self.exe.write_text(' '.join([SHA, VERSION, *SOURCE.values()]))
        self.engine = {'version': VERSION, 'sourceCommit': SHA, 'sourceSHA256ByArchitecture': SOURCE}

    def package(self, reports='modelplan ' + VERSION, *, release=True, exit_code=0, declared=VERSION, sources=SOURCE):
        self.helper.write_text(f'#!/bin/sh\n[ "$1" = version ] || exit 2\nprintf "%s\\n" "{reports}"\nexit {exit_code}\n')
        self.helper.chmod(0o755)
        digest = hashlib.sha256(self.helper.read_bytes()).hexdigest()
        (self.app / module.HELPER_HASH).write_text(digest + '\n')
        info = {'ModelPlanPublicSource': SHA, 'ModelPlanBundledHelperSHA256': digest}
        if release:
            info.update(ModelPlanHelperVersion=declared, ModelPlanSourceHelperSHA256ByArchitecture=sources)
        (self.app / 'Contents/Info.plist').write_bytes(plistlib.dumps(info))

    def check(self, owner=False, sha=SHA):
        return module.assert_helper_matches(self.app, sha, engine=None if owner else self.engine, owner_base='0.5.52')

    def test_owner_helper_requires_full_source_exact_version_and_no_release_identity(self):
        version = '0.5.52+owner.' + SHA[:12]
        self.package('modelplan ' + version, release=False)
        self.assertEqual(self.check(owner=True), version)
        for wrong in (SHA[:12], SHA[:12] + 'a' * 28, ''):
            with self.assertRaisesRegex(ValueError, 'source SHA'):
                self.check(owner=True, sha=wrong)
        with self.assertRaisesRegex(ValueError, 'release helper identity'):
            self.check()
        for wrong in ('0.5.52', '0.5.52+perf.' + SHA[:12], version + '0', VERSION):
            self.package('modelplan ' + wrong, release=False)
            with self.assertRaisesRegex(ValueError, 'bundled helper reports'):
                self.check(owner=True)
        self.package('modelplan ' + version)
        with self.assertRaisesRegex(ValueError, 'release helper identity'):
            self.check(owner=True)

    def test_helper_must_match_both_hashes(self):
        for owner in (True, False):
            self.package(release=not owner)
            self.helper.write_bytes(self.helper.read_bytes() + b'\n')
            with self.assertRaisesRegex(ValueError, 'recorded hash'):
                self.check(owner=owner)
            digest = hashlib.sha256(self.helper.read_bytes()).hexdigest()
            (self.app / module.HELPER_HASH).write_text(digest + '\n')
            with self.assertRaisesRegex(ValueError, 'metadata hash'):
                self.check(owner=owner)

    def test_release_helper_passes_through_its_own_version_report(self):
        self.package()
        self.assertEqual(self.check(), VERSION)
        self.exe.write_text(VERSION)
        with self.assertRaisesRegex(ValueError, 'executable lacks'):
            self.check()

    def test_helper_reporting_another_build_is_refused(self):
        for reported in ('modelplan 0.5.51', 'modelplan 0.5.53', 'modelplan 0.1.0-dev',
                         'modelplan 0.5.52+e2e.0123456789ab', 'modelplan 0.5.52-rc.1', 'modelplan',
                         'modelplan 0.5.101', 'modelplan ' + source_cli.app_version('b' * 40)):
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

    def test_declared_identity_must_equal_the_build(self):
        for options in ({'declared': '0.5.49'}, {'sources': {**SOURCE, 'arm64': '0' * 64}}, {'release': False}):
            self.package(**options)
            with self.assertRaises(ValueError):
                self.check()
        self.package()
        self.engine['sourceCommit'] = SHA[:12] + 'a' * 28
        with self.assertRaisesRegex(ValueError, 'source SHA'):
            self.check()

    def test_missing_or_linked_helper_and_invalid_version_fail_closed(self):
        with self.assertRaisesRegex(ValueError, 'missing'):
            self.check()
        self.package()
        self.engine['version'] = '0.5.52-dev'
        with self.assertRaisesRegex(ValueError, 'version'):
            self.check()
        real = self.helper.with_name('real-modelplan')
        self.helper.rename(real)
        self.helper.symlink_to(real)
        with self.assertRaisesRegex(ValueError, 'linked'):
            self.check()


class SourceBuildTests(unittest.TestCase):
    def test_build_info_must_match_full_clean_commit(self):
        helper = Path(self.enterContext(tempfile.TemporaryDirectory())) / 'modelplan'
        helper.write_bytes(VERSION.encode())
        info = '\n'.join(['modelplan: ' + source_cli.GO_VERSION, 'build\tGOOS=darwin', 'build\tGOARCH=arm64',
                          'build\tCGO_ENABLED=0', 'build\t-trimpath=true', 'build\tvcs.revision=' + SHA,
                          'build\tvcs.modified=false'])
        with patch.object(source_cli.os, 'uname', return_value=type('Host', (), {'sysname': 'Linux'})()), \
             patch.object(source_cli.subprocess, 'check_output', return_value=info):
            source_cli.verify_binary(helper, 'arm64', VERSION, SHA)
            with self.assertRaisesRegex(ValueError, 'wrong engine build'):
                source_cli.verify_binary(helper, 'arm64', VERSION, SHA[:12] + 'd' * 28)
            with self.assertRaisesRegex(ValueError, 'wrong engine build'):
                source_cli.verify_binary(helper, 'amd64', VERSION, SHA)

    def test_replaced_inputs_fail_before_identity_generation(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        def build(subject, sha, out, **options):
            for arch in source_cli.ARCHES:
                folder = out / ('modelplan_darwin_' + arch)
                folder.mkdir(parents=True)
                for name in ('modelplan', 'LICENSE', 'THIRD-PARTY-NOTICES.md'):
                    (folder / name).write_text(arch + name)
        for arch, swift in source_cli.ARCHES.items():
            folder = root / ('cli-' + swift)
            build(root, SHA, folder)
        with patch.object(source_cli, 'build_archives', side_effect=build):
            record = source_cli.verify_inputs(root, SHA, root)
            self.assertEqual(record['version'], VERSION)
            for arch, swift in source_cli.ARCHES.items():
                helper = root / ('cli-' + swift) / ('modelplan_darwin_' + arch) / 'modelplan'
                self.assertEqual(record['sourceSHA256ByArchitecture'][swift], hashlib.sha256(helper.read_bytes()).hexdigest())
                helper.write_text('replacement')
                with self.assertRaisesRegex(ValueError, 'replaced engine input'):
                    source_cli.prepare_identity(root, SHA, root)
                helper.write_text(arch + 'modelplan')
        self.assertFalse((root / 'engine.json').exists())

    def test_minimum_is_checked_before_compiling(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        minimum = root / source_cli.MINIMUM
        minimum.parent.mkdir(parents=True)
        minimum.write_text('let minimumAppServerVersion = "1.0.0"')
        with self.assertRaisesRegex(ValueError, 'older than the Swift minimum'):
            source_cli.check_compatibility(root)


class SyntheticRepo:
    def setUp(self):
        self.repo = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.git('init', '-q')
        self.git('config', 'user.email', 'synthetic@example.invalid')
        self.git('config', 'user.name', 'Synthetic')
        (self.repo / 'cli').mkdir()
        (self.repo / 'cli/source.go').write_text('one\n')
        self.pin = self.repo / module.PIN
        self.pin.parent.mkdir(parents=True)
        self.pin.write_text(json.dumps({'version': '0.5.52'}))
        minimum = self.repo / module.MINIMUM
        minimum.parent.mkdir(parents=True, exist_ok=True)
        minimum.write_text('public static let minimumAppServerVersion = "0.5.52"\n')
        self.commit()
        self.base = self.git('rev-parse', 'HEAD').strip()
        self.git('tag', 'v0.5.52')

    def git(self, *args):
        return subprocess.check_output(['git', '-C', str(self.repo), *args], text=True)

    def commit(self):
        self.git('add', '.')
        self.git('commit', '-qm', 'change')

    def merge_of_head(self):
        return self.git('commit-tree', 'HEAD^{tree}', '-p', self.base, '-p', 'HEAD', '-m', 'merge').strip()


class CandidateCommandTests(SyntheticRepo, unittest.TestCase):
    def run_gate(self, *args):
        return subprocess.run([sys.executable, str(PATH), '--repo', str(self.repo), *args],
                              capture_output=True, text=True)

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

    def test_app_verification_requires_source_and_rejects_pin_comparison(self):
        for args in [(), ('--source-sha', SHA, '--force')]:
            result = self.run_gate('--app', 'candidate.app', *args)
            self.assertEqual(result.returncode, 1)
            self.assertIn('--app', result.stderr)


class StaleEventBaseTests(SyntheticRepo, unittest.TestCase):
    """#2956: an event base.sha from before a re-pin on main."""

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
        """Compare the PR head against the first parent of the merge checkout."""
        head = self.git('rev-parse', 'pr').strip()
        self.git('checkout', '-q', '--detach', 'main')
        self.git('merge', '-q', '--no-ff', '--no-edit', 'pr')
        outside = tempfile.TemporaryDirectory()
        self.addCleanup(outside.cleanup)
        temp = Path(outside.name)
        self.git('worktree', 'add', '-q', '--detach', str(temp / 'pr-head'), head)
        pr = {'base': {'sha': self.event_base}, 'head': {'ref': 'pr', 'sha': head}, 'labels': [], 'title': 'routine'}
        (temp / 'pr-event.json').write_text(json.dumps({'pull_request': {**pr, **event}}))
        command = [sys.executable, str(PATH), '--repo', str(temp / 'pr-head'),
                   '--event', str(temp / 'pr-event.json'), '--merge', self.git('rev-parse', 'HEAD').strip()]
        return subprocess.run(command, cwd=self.repo,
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
    def test_official_release_checks_the_built_helper_before_signing(self):
        workflow = (ROOT / '.github/workflows/macos-release.yml').read_text()
        step = ('check_cli_pin_consistency.py --app "$RUNNER_TEMP/release-build/ModelPlan.app" '
                '--source-sha "$SOURCE_COMMIT"')
        self.assertIn(step, workflow)
        self.assertLess(workflow.index('source_cli.py --subject'), workflow.index(step))
        self.assertLess(workflow.index(step), workflow.index('\n  sign:'))

    def test_built_apps_are_checked_against_the_pin_they_were_packaged_from(self):
        neutral = (ROOT / '.github/workflows/macos-distribution.yml').read_text()
        self.assertIn('check_cli_pin_consistency.py --app "$RUNNER_TEMP/neutral-build/ModelPlan.app" '
                      '--source-sha "$GITHUB_SHA" --require-release-identity', neutral)
        self.assertLess(neutral.index('package-neutral.sh "$RUNNER_TEMP/cli-archives"'),
                        neutral.index('check_cli_pin_consistency.py --app'))
        smoke = (ROOT / '.github/workflows/desktop.yml').read_text()
        self.assertIn('check_cli_pin_consistency.py --app "$RUNNER_TEMP/smoke-neutral-build/ModelPlan.app" '
                      '--source-sha "$SOURCE_SHA"', smoke)


if __name__ == '__main__':
    unittest.main()
