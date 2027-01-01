# SPDX-License-Identifier: MIT
import hashlib
import json
import plistlib
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import check_cli_pin_consistency as module
import source_cli

SHA = 'c' * 40
SOURCE = {'arm64': 'a' * 64, 'x86_64': 'b' * 64}
VERSION = source_cli.app_version(SHA)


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
