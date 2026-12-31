# SPDX-License-Identifier: MIT
import base64
import hashlib
import importlib.util
from io import BytesIO
import itertools
import json
import plistlib
import shutil
import signal
from pathlib import Path
import stat
import tempfile
import unittest
from unittest.mock import patch
from urllib.error import HTTPError, URLError
from urllib.request import Request
import zipfile
import xml.etree.ElementTree as ET

spec = importlib.util.spec_from_file_location('release_scaffold', Path(__file__).with_name('release.py'))
release = importlib.util.module_from_spec(spec); spec.loader.exec_module(release)


class Downloads(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.output = self.root / 'cli'
        self.pin = self.root / 'pin.json'
        self.pin.write_text(json.dumps({
            'version': '1.2.3',
            'release': 'https://github.com/modelplan/modelplan/releases/download/v1.2.3',
            'sha256': {f'darwin_{arch}': hashlib.sha256(arch.encode()).hexdigest()
                       for arch in ('arm64', 'amd64')},
        }))
        self.sleep = self.enterContext(patch.object(release.time, 'sleep'))
        self.open = self.enterContext(patch.object(release, 'urlopen'))

    def http(self, code):
        return HTTPError('https://redirect.invalid/?token=hidden', code, 'hidden', {}, None)

    def test_cli_recovers_after_two_503s(self):
        self.open.side_effect = [self.http(503), self.http(503), BytesIO(b'arm64'), BytesIO(b'amd64')]
        release.fetch_cli(self.pin, self.output)
        self.assertEqual(self.open.call_count, 4)
        self.assertEqual(self.sleep.call_count, 2)
        for arch in ('arm64', 'amd64'):
            self.assertEqual((self.output / f'modelplan_darwin_{arch}.tar.gz').read_bytes(), arch.encode())
        self.assertEqual(len((self.output / 'checksums.txt').read_text().splitlines()), 2)

    def test_cli_wrong_checksum_is_final_and_discards_the_pair(self):
        self.open.side_effect = [BytesIO(b'arm64'), BytesIO(b'wrong')]
        with self.assertRaisesRegex(ValueError, 'checksum/size mismatch'):
            release.fetch_cli(self.pin, self.output)
        self.assertEqual(self.open.call_count, 2)
        self.sleep.assert_not_called()
        self.assertFalse(self.output.exists())

    def test_http_failure_is_sanitized_and_bounded(self):
        request = Request('https://user:hidden@example.org/files/item?token=hidden#hidden',
                          headers={'Authorization': 'Bearer hidden'})
        for code, attempts in ((503, 5), (404, 1), (403, 1), (501, 1)):
            with self.subTest(code=code):
                self.open.reset_mock()
                self.open.side_effect = [self.http(code) for _ in range(attempts)]
                with self.assertRaises(release.DownloadError) as failure:
                    release.download(request, limit=10)
                self.assertEqual(str(failure.exception), f'example.org/files/item: HTTP {code}')
                self.assertEqual(self.open.call_count, attempts)

    def test_deadline_caps_the_next_timeout_and_prevents_another_attempt(self):
        self.open.side_effect = [URLError(TimeoutError('hidden')), ConnectionResetError('hidden')]
        with patch.object(release.time, 'monotonic', side_effect=[0, 0, 118, 119, 119]):
            with self.assertRaisesRegex(release.DownloadError, 'ConnectionResetError'):
                release.download('https://example.org/data', limit=10)
        self.assertEqual([call.kwargs['timeout'] for call in self.open.call_args_list], [60, 1])
        self.sleep.assert_called_once_with(1)

    def test_alarm_interrupts_a_stalled_read_and_restores_the_handler(self):
        class Stalled(BytesIO):
            def read(self, size):
                signal.raise_signal(signal.SIGALRM)

        previous = signal.getsignal(signal.SIGALRM)
        response = Stalled()
        self.open.return_value = response
        with self.assertRaisesRegex(release.DownloadError, 'example.org/data: download timed out'):
            release.download('https://example.org/data', limit=10)
        self.assertTrue(response.closed)
        self.assertEqual(signal.getitimer(signal.ITIMER_REAL), (0, 0))
        self.assertEqual(signal.getsignal(signal.SIGALRM), previous)

    def test_short_response_restarts_but_size_limit_is_final(self):
        short = BytesIO(b'part')
        short.length = 5
        capped = BytesIO(b'oversized')
        capped.length = 5
        self.open.side_effect = [short, capped]
        self.assertEqual(release.download('https://example.org/data', limit=5), b'overs')
        self.assertEqual(self.open.call_count, 2)
        self.assertTrue(short.closed and capped.closed)

    def test_nontransient_url_error_is_immediate_and_hides_the_reason(self):
        self.open.side_effect = URLError('hidden')
        with self.assertRaises(release.DownloadError) as failure:
            release.download('https://example.org/data?token=hidden', limit=10)
        self.assertEqual(str(failure.exception), 'example.org/data: read failed (URLError)')
        self.open.assert_called_once()


class ReleaseGates(unittest.TestCase):
    def configured(self):
        env = {key: 'synthetic-present-value' for key in release.SIGNING + release.NOTARY + release.SPARKLE}
        env.update(RELEASE_REQUESTED='true', GITHUB_EVENT_NAME='workflow_dispatch', GITHUB_REF='refs/heads/main',
                   GITHUB_REPOSITORY='modelplan/modelplan')
        return env

    def test_empty_environment_skips_every_stage(self):
        plan = release.release_plan({})
        self.assertEqual(set(plan), {'sign', 'notarize', 'appcast'})
        self.assertTrue(all(not stage['ready'] for stage in plan.values()))
        self.assertIn('SPARKLE_ED25519_PRIVATE_KEY', plan['appcast']['missing'])

    def test_each_missing_signing_value_blocks_entire_chain(self):
        for key in release.SIGNING:
            with self.subTest(key=key):
                env = self.configured(); del env[key]
                self.assertFalse(any(stage['ready'] for stage in release.release_plan(env).values()))

    def test_notary_and_sparkle_skip_independently(self):
        env = self.configured(); del env['APPLE_NOTARY_KEY_P8_BASE64']
        plan = release.release_plan(env)
        self.assertTrue(plan['sign']['ready']); self.assertFalse(plan['notarize']['ready']); self.assertFalse(plan['appcast']['ready'])
        env = self.configured(); del env['SPARKLE_ED25519_PRIVATE_KEY']
        plan = release.release_plan(env)
        self.assertTrue(plan['notarize']['ready']); self.assertFalse(plan['appcast']['ready'])

    def test_no_pr_tag_other_branch_or_unrequested_signing(self):
        for name, value in [('GITHUB_EVENT_NAME', 'pull_request'), ('GITHUB_REF', 'refs/tags/v1.0.0'),
                            ('GITHUB_REF', 'refs/heads/unreviewed'), ('GITHUB_REPOSITORY', 'fork/modelplan'),
                            ('RELEASE_REQUESTED', 'false')]:
            env = self.configured(); env[name] = value
            self.assertFalse(any(x['ready'] for x in release.release_plan(env).values()))

    def test_all_signed_stage_dependency_combinations(self):
        names = tuple(dict.fromkeys(release.SIGNING + release.NOTARY + release.SPARKLE))
        for present in itertools.product((False, True), repeat=len(names)):
            env = self.configured()
            for name, exists in zip(names, present):
                if not exists:
                    del env[name]
            plan = release.release_plan(env)
            for stage, required in [('sign', release.SIGNING), ('notarize', release.SIGNING + release.NOTARY),
                                    ('appcast', release.SIGNING + release.NOTARY + release.SPARKLE)]:
                self.assertEqual(plan[stage]['ready'], all(name in env for name in required), (stage, present))
            self.assertFalse(release.stage_decision(env, 'ADHOC_BETA_REQUESTED', release.ADHOC_BETA)['ready'])

    def test_decisions_contain_names_but_not_values(self):
        env = self.configured(); output = str(release.release_plan(env))
        self.assertNotIn('synthetic-present-value', output)

    def test_upstream_error_does_not_echo_bad_secret(self):
        result = type('Result', (), {'returncode': 1, 'stdout': b'PRIVATE-EXAMPLE', 'stderr': b'PRIVATE-EXAMPLE'})()
        with patch.object(release.subprocess, 'run', return_value=result):
            with self.assertRaises(RuntimeError) as error:
                release.run('/fake/sign_update', '--ed-key-file', '-')
            self.assertNotIn('PRIVATE-EXAMPLE', str(error.exception))


class AdhocBetaGates(unittest.TestCase):
    def beta_decision(self, env):
        return release.stage_decision(env, 'ADHOC_BETA_REQUESTED', release.ADHOC_BETA)

    def configured(self):
        env = {name: 'synthetic-present-value' for name in release.ADHOC_BETA}
        env.update(ADHOC_BETA_REQUESTED='true', GITHUB_EVENT_NAME='workflow_dispatch',
                   GITHUB_REF='refs/heads/main', GITHUB_REPOSITORY='modelplan/modelplan')
        return env

    def test_every_combination_of_required_settings(self):
        for present in itertools.product((False, True), repeat=len(release.ADHOC_BETA)):
            with self.subTest(present=present):
                env = self.configured()
                missing = [name for name, exists in zip(release.ADHOC_BETA, present) if not exists]
                for name in missing:
                    del env[name]
                plan = release.release_plan(env)
                decision = self.beta_decision(env)
                self.assertEqual(decision['ready'], not missing)
                self.assertEqual(decision['missing'], missing)
                self.assertNotIn('synthetic-present-value', str(decision))
                self.assertFalse(any(plan[name]['ready'] for name in ('sign', 'notarize', 'appcast')))
                self.assertNotIn('synthetic-present-value', str(plan))

    def test_whitespace_settings_are_missing(self):
        for name in release.ADHOC_BETA:
            env = self.configured(); env[name] = '  '
            self.assertEqual(self.beta_decision(env)['missing'], [name])

    def test_beta_is_independent_of_apple_and_official_feed_configuration(self):
        env = self.configured()
        for name in release.SIGNING + release.NOTARY:
            if name not in release.ADHOC_BETA:
                env.pop(name, None)
        self.assertTrue(self.beta_decision(env)['ready'])
        env.update(ReleaseGates().configured())
        self.assertTrue(all(stage['ready'] for stage in release.release_plan(env).values()))
        for name in release.SIGNING + release.NOTARY:
            if name not in release.ADHOC_BETA:
                without = dict(env); del without[name]
                self.assertTrue(self.beta_decision(without)['ready'])
                self.assertFalse(release.release_plan(without)['appcast']['ready'])

    def test_trusted_main_dispatch_and_explicit_beta_request_required(self):
        for name, value in [('GITHUB_EVENT_NAME', 'pull_request'), ('GITHUB_EVENT_NAME', 'push'),
                            ('GITHUB_REF', 'refs/tags/v1.0.0'), ('GITHUB_REF', 'refs/heads/topic'),
                            ('GITHUB_REPOSITORY', 'fork/modelplan'), ('GITHUB_REPOSITORY', ''),
                            ('ADHOC_BETA_REQUESTED', 'false')]:
            env = self.configured(); env[name] = value
            self.assertFalse(self.beta_decision(env)['ready'])
        env = self.configured(); del env['ADHOC_BETA_REQUESTED']; env['RELEASE_REQUESTED'] = 'true'
        self.assertFalse(self.beta_decision(env)['ready'])

    def test_feed_files_must_be_distinct_even_with_url_aliases(self):
        for official in ['https://updates.example.invalid/beta.xml',
                         'https://UPDATES.example.invalid:443/beta.xml',
                         'https://updates.example.invalid/a/../beta.xml',
                         'https://updates.example.invalid/%62eta.xml?channel=stable']:
            with self.subTest(official=official), self.assertRaisesRegex(ValueError, 'separate files'):
                release.beta_feed_url({'MACOS_BETA_FEED_URL': 'https://updates.example.invalid/beta.xml',
                                       'MACOS_FEED_URL': official})
        env = {'MACOS_BETA_FEED_URL': 'https://updates.example.invalid/beta.xml'}
        self.assertEqual(release.beta_feed_url(env), env['MACOS_BETA_FEED_URL'])
        env['MACOS_FEED_URL'] = 'https://updates.example.invalid/stable.xml'
        self.assertEqual(release.beta_feed_url(env), env['MACOS_BETA_FEED_URL'])


class BetaZaiPackaging(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(); self.addCleanup(self.tmp.cleanup)
        root = Path(self.tmp.name)
        self.app = root / 'Synthetic.app'
        resources = self.app / 'Contents/Resources'; resources.mkdir(parents=True)
        (resources / 'THIRD-PARTY-TRADEMARKS.md').write_text('Synthetic notice')
        self.source_root = root / 'source'; source = self.source_root / 'desktop/third-party/dock-resources/Resources/Marks/zai-white.svg'
        source.parent.mkdir(parents=True); source.write_bytes(b'synthetic original beta mark')
        self.source = source
        bundle = resources / 'ModelPlanDockResources_ModelPlanDockResources.bundle' / 'Contents/Resources/Resources'
        (bundle / 'Marks').mkdir(parents=True)
        self.destination = bundle / 'Marks/zai-white.svg'
        self.manifest = bundle / 'manifest.json'
        attribution = bundle / 'Marks/SOURCES.md'; attribution.write_text('synthetic vendor attribution')
        self.manifest.write_text(json.dumps({'schemaVersion': 1, 'files': {
            'logo-zai-white': {'path':'Marks/zai-white.svg','sha256':release.sha256(source),'bytes':source.stat().st_size,'betaOnly':True},
            'notice-vendors': {'path':'Marks/SOURCES.md','sha256':release.sha256(attribution),'bytes':attribution.stat().st_size}}}))
        source_manifest = self.source_root / 'desktop/third-party/dock-resources/Resources/manifest.json'
        source_manifest.write_bytes(self.manifest.read_bytes())
        (self.app / 'Contents/Info.plist').write_bytes(plistlib.dumps({'CFBundleIdentifier':'test.synthetic'}))

    def test_beta_default_embeds_verified_original_and_enables_switch(self):
        release.configure_beta_zai(self.app, source_root=self.source_root)
        self.assertEqual(self.destination.read_bytes(), self.source.read_bytes())
        self.assertIs(plistlib.loads((self.app / 'Contents/Info.plist').read_bytes())['zaiMarkEnabled'], True)

    def test_switch_off_keeps_mark_absent(self):
        release.configure_beta_zai(self.app, source_root=self.source_root, zaiMarkEnabled=False)
        self.assertFalse(self.destination.exists())
        self.assertIs(plistlib.loads((self.app / 'Contents/Info.plist').read_bytes())['zaiMarkEnabled'], False)

    def test_missing_tampered_or_duplicate_mark_fails_closed(self):
        for case in ('tampered', 'missing_notice', 'missing_attribution', 'duplicate_destination'):
            with self.subTest(case=case), tempfile.TemporaryDirectory() as temp:
                app = Path(temp) / 'Synthetic.app'; shutil.copytree(self.app, app)
                source_root = Path(temp) / 'source'; shutil.copytree(self.source_root, source_root)
                if case == 'tampered': (source_root / self.source.relative_to(self.source_root)).write_bytes(b'tampered')
                if case == 'missing_notice': (app / 'Contents/Resources/THIRD-PARTY-TRADEMARKS.md').unlink()
                if case == 'missing_attribution': (app / self.manifest.relative_to(self.app)).parent.joinpath('Marks/SOURCES.md').unlink()
                if case == 'duplicate_destination':
                    path = app / self.destination.relative_to(self.app); path.write_bytes(b'preexisting')
                with self.assertRaises(ValueError):
                    release.configure_beta_zai(app, source_root=source_root)
                self.assertNotIn('zaiMarkEnabled', plistlib.loads((app / 'Contents/Info.plist').read_bytes()))


class AdhocBetaCandidate(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.app = self.root / 'ModelPlan.app'
        self.resources = self.app / 'Contents/Resources'; self.resources.mkdir(parents=True)
        dock = self.resources / 'ModelPlanDockResources_ModelPlanDockResources.bundle' / 'Resources'
        (dock / 'Marks').mkdir(parents=True)
        shutil.copyfile(release.ROOT / 'desktop/third-party/dock-resources/Resources/manifest.json', dock / 'manifest.json')
        shutil.copyfile(release.ROOT / 'desktop/third-party/dock-resources/Resources/Marks/SOURCES.md', dock / 'Marks/SOURCES.md')
        (self.resources / 'THIRD-PARTY-TRADEMARKS.md').write_text('synthetic third-party trademark notice')
        self.helper = self.app / 'Contents/Helpers/modelplan'; self.helper.parent.mkdir()
        self.helper.write_bytes(b'synthetic universal helper')
        self.credential = self.app / release.CREDENTIAL_HELPER
        self.credential.write_bytes(b'synthetic pinned credential helper')
        pin = {'schemaVersion': 1, 'sha256': release.sha256(self.credential), 'bytes': self.credential.stat().st_size,
               'inputSHA256': 'b' * 64, 'bundleIdentifier': 'ai.modelplan.credential-agent'}
        (self.resources / 'credential-agent.json').write_text(json.dumps(pin))
        approval = self.root / 'approved.json'; approval.write_text(json.dumps({'runID': '123', 'artifactName': 'synthetic', 'sha256': pin['sha256']}))
        pin_override = patch.object(release, 'CREDENTIAL_PIN_FILE', approval)
        pin_override.start(); self.addCleanup(pin_override.stop)
        executable = self.app / 'Contents/MacOS/ModelPlan'; executable.parent.mkdir()
        executable.write_bytes(b'synthetic universal executable')
        self.output = self.root / 'payload'
        self.info = {'CFBundleIdentifier': 'test.modelplan', 'CFBundleExecutable': 'ModelPlan',
                     'CFBundleVersion': '42', 'CFBundleShortVersionString': '0.1 & beta',
                     'LSMinimumSystemVersion': '15.0',
                     'SUPublicEDKey': base64.b64encode(bytes(32)).decode()}
        self.write_info()
        (self.resources / 'build-edition.json').write_text(json.dumps({'edition': 'official'}))
        (self.resources / 'release-provenance.json').write_text(json.dumps({'sourceCommit': 'a' * 40}))
        (self.resources / 'modelplan.sha256').write_text(release.sha256(self.helper) + '\n')
        for name in ('LICENSE.txt', 'CLI-THIRD-PARTY-NOTICES.md', 'VISUAL-LICENSE.md'):
            (self.resources / name).write_text('synthetic notice')
        self.env = dict(AdhocBetaGates().configured(), GITHUB_SHA='a' * 40, RUNNER_TEMP=str(self.root),
                        MACOS_BUNDLE_ID='test.modelplan', MACOS_BETA_FEED_URL='https://example.invalid/beta.xml',
                        MACOS_FEED_URL='https://example.invalid/stable.xml',
                        MACOS_UPDATE_URL='https://example.invalid/ModelPlan-beta-arm64.zip',
                        MACOS_RELEASE_NOTES_URL='https://example.invalid/notes/42')
        environment = patch.dict(release.os.environ, self.env, clear=True)
        environment.start(); self.addCleanup(environment.stop)
        self.calls = []
        self.signature = base64.b64encode(bytes(64)).decode()

    def write_info(self):
        (self.app / 'Contents/Info.plist').write_bytes(plistlib.dumps(self.info))

    def fake_run(self, *args, input=None):
        self.calls.append((args, input))
        if args[:3] == ('xcrun', 'lipo', '-archs'):
            return b'arm64'
        if args[:4] == ('codesign', '--force', '--sign', '-') and args[-1] == str(self.app):
            info = plistlib.loads((self.app / 'Contents/Info.plist').read_bytes())
            self.assertIs(info.get('zaiMarkEnabled'), True)
            mark = self.resources / 'ModelPlanDockResources_ModelPlanDockResources.bundle/Resources/Marks/zai-white.svg'
            source = release.ROOT / 'desktop/third-party/dock-resources/Resources/Marks/zai-white.svg'
            self.assertEqual(mark.read_bytes(), source.read_bytes())
        if args[:5] == ('codesign', '--force', '--deep', '--sign', '-'):
            self.helper.write_bytes(b'synthetic helper changed by deep signing')
        if args[0] == 'ditto':
            Path(args[-1]).write_bytes(b'synthetic zip; not an installable app')
        if '-p' in args:
            return self.signature.encode()
        return b''

    def prepare(self):
        return release.adhoc_appcast(self.app, self.output, '/fake/sign_update')

    def test_payload_signing_order_integrity_xml_and_draft_metadata(self):
        original_credential = release.sha256(self.credential)
        with patch.object(release, 'run', side_effect=self.fake_run):
            self.prepare()
        self.assertEqual(release.sha256(self.credential), original_credential)
        commands = [args for args, _ in self.calls]
        seal = commands.index(('codesign', '--force', '--sign', '-', str(self.app)))
        verify = commands.index(('codesign', '--verify', '--deep', '--strict', str(self.app)))
        archive = self.output / 'ModelPlan-beta-arm64.zip'
        zip_index = commands.index(('ditto', '-c', '-k', '--sequesterRsrc', '--keepParent', str(self.app), str(archive)))
        self.assertLess(seal, verify); self.assertLess(verify, zip_index)
        self.assertFalse(any('--deep' in args and '--force' in args for args in commands if args[0] == 'codesign'))
        self.assertEqual((self.resources / 'modelplan.sha256').read_text().strip(), release.sha256(self.helper))
        self.assertIn(('/fake/sign_update', '--ed-key-file', '-', '--verify', str(archive), self.signature), commands)
        swift = next(args for args in commands if args[0] == 'swift')
        self.assertEqual(swift[-3:], (self.info['SUPublicEDKey'], self.signature, str(archive)))
        for args, data in self.calls:
            self.assertNotIn(self.env['SPARKLE_ED25519_PRIVATE_KEY'], args)

            if args[0] == '/fake/sign_update':
                self.assertEqual(data, self.env['SPARKLE_ED25519_PRIVATE_KEY'].encode() + b'\n')
        xml = ET.parse(self.output / 'appcast-beta.xml')
        item = xml.find('channel/item')
        self.assertEqual(xml.find('channel/link').text, self.env['MACOS_BETA_FEED_URL'])
        self.assertEqual(item.find(f'{{{release.NS}}}channel').text, 'beta')
        self.assertEqual(item.find(f'{{{release.NS}}}minimumSystemVersion').text, '15.0.0')
        self.assertEqual(item.find(f'{{{release.NS}}}releaseNotesLink').text, self.env['MACOS_RELEASE_NOTES_URL'])
        self.assertEqual(item.find('enclosure').attrib[f'{{{release.NS}}}edSignature'], self.signature)
        self.assertEqual(item.find('enclosure').attrib['url'], self.env['MACOS_UPDATE_URL'])
        self.assertEqual(item.find('enclosure').attrib['length'], str(archive.stat().st_size))
        manifest = json.loads((self.output / 'draft-release.json').read_text())
        self.assertIs(manifest['draft'], True); self.assertIs(manifest['prerelease'], True)
        self.assertEqual(manifest['target_commitish'], self.env['GITHUB_SHA'])
        for line in (self.output / 'SHA256SUMS').read_text().splitlines():
            checksum, name = line.split('  ')
            self.assertEqual(checksum, release.sha256(self.output / name))
        self.assertEqual({path.name for path in self.output.iterdir()},
                         {'ModelPlan-beta-arm64.zip', 'appcast-beta.xml', 'SHA256SUMS', 'draft-release.json',
                          'RELEASE_NOTES.md', 'release-notes.html'})
        self.assertIn('Gatekeeper', (self.output / 'RELEASE_NOTES.md').read_text())
        self.assertIn('re-granting', (self.output / 'RELEASE_NOTES.md').read_text())
        self.assertIn('0.1 &amp; beta', (self.output / 'release-notes.html').read_text())

    def test_beta_mark_tamper_after_sign_fails_before_archive(self):
        def corrupt(*args, **kwargs):
            value = self.fake_run(*args, **kwargs)
            if args[:4] == ('codesign', '--force', '--sign', '-') and args[-1] == str(self.app):
                mark = self.resources / 'ModelPlanDockResources_ModelPlanDockResources.bundle/Resources/Marks/zai-white.svg'
                mark.write_bytes(b'tampered after signing')
            return value
        with patch.object(release, 'run', side_effect=corrupt), self.assertRaisesRegex(ValueError, 'changed after signing'):
            self.prepare()
        self.assertFalse((self.output / 'ModelPlan-beta-arm64.zip').exists())

    def test_adhoc_post_sign_mismatch_fails_before_archive(self):
        def corrupt(*args, **kwargs):
            value = self.fake_run(*args, **kwargs)
            if args[:4] == ('codesign', '--force', '--sign', '-') and args[-1] == str(self.app):
                self.credential.write_bytes(b'changed after seal')
            return value
        with patch.object(release, 'run', side_effect=corrupt), self.assertRaisesRegex(Exception, 'helper-(size|hash)-mismatch'):
            self.prepare()
        self.assertFalse((self.output / 'ModelPlan-beta-arm64.zip').exists())

    def test_signed_path_preserves_helper_and_detects_post_sign_tamper(self):
        env = dict(self.env, MACOS_SIGNING_IDENTITY='Developer ID Application: Synthetic',
                   MACOS_TEAM_ID='synthetic-team', MACOS_CERTIFICATE_P12_BASE64=base64.b64encode(b'synthetic').decode(),
                   MACOS_CERTIFICATE_PASSWORD='synthetic')
        original = release.sha256(self.credential)
        def command(*args, **kwargs):
            if args[:2] == ('file', '-b'):
                return b'Mach-O synthetic' if Path(args[-1]) in (self.helper, self.credential, self.app / 'Contents/MacOS/ModelPlan') else b'text'
            if args[0] == 'codesign' and '--force' in args:
                Path(args[-1]).write_bytes(b'resigned') if Path(args[-1]).is_file() else None
            return b''
        display = type('Result', (), {'stderr': b'TeamIdentifier=synthetic-team'})()
        with patch.dict(release.os.environ, env, clear=True), patch.object(release, 'validate_candidate'), \
             patch.object(release, 'refresh_helper_identity'), patch.object(release, 'run', side_effect=command), \
             patch.object(release.subprocess, 'run', return_value=display):
            release.sign(self.app)
            self.assertEqual(release.sha256(self.credential), original)
            def tamper(*args, **kwargs):
                value = command(*args, **kwargs)
                if args[0] == 'codesign' and '--force' in args and args[-1] == str(self.app):
                    self.credential.write_bytes(b'tampered')
                return value
            with patch.object(release, 'run', side_effect=tamper), self.assertRaisesRegex(Exception, 'helper-(size|hash)-mismatch'):
                release.sign(self.app)

    def test_notary_staple_cannot_change_helper_before_archive(self):
        env = dict(self.env, APPLE_NOTARY_KEY_P8_BASE64=base64.b64encode(b'synthetic').decode(),
                   APPLE_NOTARY_KEY_ID='synthetic', APPLE_NOTARY_ISSUER_ID='synthetic')
        def command(*args, **kwargs):
            if args[:2] == ('xcrun', 'notarytool'):
                return b'{"status":"Accepted","id":"synthetic"}'
            if args[:3] == ('xcrun', 'stapler', 'staple'):
                self.credential.write_bytes(b'tampered')
            return self.fake_run(*args, **kwargs)
        with patch.dict(release.os.environ, env, clear=True), patch.object(release, 'run', side_effect=command), \
             self.assertRaisesRegex(Exception, 'helper-(size|hash)-mismatch'):
            release.notarize(self.app, self.output)
        self.assertFalse((self.output / 'ModelPlan-arm64.zip').exists())

    def test_invalid_candidate_is_refused_before_signing_or_output(self):
        # Exercise the real shared validation rather than replacing it with a successful stub.
        invalid = [('CFBundleIdentifier', 'wrong.bundle'), ('LSMinimumSystemVersion', '13.0'),
                   ('CFBundleVersion', 'not-a-build'),
                   ('SUFeedURL', self.env['MACOS_FEED_URL'])]
        for key, value in invalid:
            with self.subTest(key=key):
                original = self.info.get(key); self.info[key] = value; self.write_info()
                with patch.object(release, 'run', side_effect=self.fake_run), self.assertRaises(ValueError):
                    self.prepare()
                self.assertFalse(self.output.exists())
                self.assertFalse(any(args[0] == 'codesign' for args, _ in self.calls))

                if original is None: self.info.pop(key)
                else: self.info[key] = original
                self.write_info(); self.calls.clear()
        for name, invalid_text in [('build-edition.json', '{"edition":"community"}'),
                                   ('release-provenance.json', '{"sourceCommit":"wrong"}'),
                                   ('modelplan.sha256', 'incorrect')]:
            with self.subTest(name=name):
                path = self.resources / name; original = path.read_text(); path.write_text(invalid_text)
                with patch.object(release, 'run', side_effect=self.fake_run), self.assertRaises(ValueError):
                    self.prepare()
                self.assertFalse(self.output.exists()); self.assertEqual(self.calls, [])
                path.write_text(original)
        (self.resources / 'VISUAL-LICENSE.md').unlink()
        with patch.object(release, 'run') as command, self.assertRaises(ValueError):
            self.prepare()
        command.assert_not_called()

    def test_universal_candidate_is_refused(self):
        with patch.object(release, 'run', return_value=b'arm64 x86_64'), self.assertRaisesRegex(ValueError, 'arm64'):
            self.prepare()
        self.assertFalse(self.output.exists())

    def test_each_bundled_executable_rejects_a_universal_slice(self):
        for relative in ('Contents/MacOS/ModelPlan', 'Contents/Helpers/modelplan'):
            def inspect(*args, input=None):
                if args[:3] == ('xcrun', 'lipo', '-archs'):
                    return b'arm64 x86_64' if args[3].endswith(relative) else b'arm64'
                return b''
            with self.subTest(relative=relative), patch.object(release, 'run', side_effect=inspect):
                with self.assertRaisesRegex(ValueError, 'exactly arm64'):
                    release.validate_candidate(self.app, self.env['GITHUB_SHA'], self.env['MACOS_BUNDLE_ID'], None,
                                               feed=self.env['MACOS_BETA_FEED_URL'])

    def test_signed_path_still_requires_valid_team(self):
        with patch.object(release, 'run', side_effect=self.fake_run), self.assertRaisesRegex(ValueError, 'source/team'):
            release.validate_candidate(self.app, self.env['GITHUB_SHA'], self.env['MACOS_BUNDLE_ID'], '',
                                       feed=self.env['MACOS_BETA_FEED_URL'])

    def test_equal_feed_files_refused_before_validation_or_signing(self):
        with patch.dict(release.os.environ, {'MACOS_FEED_URL': self.env['MACOS_BETA_FEED_URL']}):
            with patch.object(release, 'validate_candidate') as validate, patch.object(release, 'run') as command:
                with self.assertRaisesRegex(ValueError, 'separate files'):
                    self.prepare()
                validate.assert_not_called(); command.assert_not_called()
        self.assertFalse(self.output.exists())

    def test_notarized_appcast_also_refuses_the_beta_feed_file(self):
        with patch.dict(release.os.environ, {'MACOS_FEED_URL': self.env['MACOS_BETA_FEED_URL']}):
            with patch.object(release, 'sign_archive') as sign, self.assertRaisesRegex(ValueError, 'separate files'):
                release.appcast(self.app, self.output, '/fake/sign_update')
            sign.assert_not_called()
        self.assertFalse(self.output.exists())

    def test_non_https_beta_urls_are_refused_before_signing(self):
        for name in ('MACOS_BETA_FEED_URL', 'MACOS_UPDATE_URL', 'MACOS_RELEASE_NOTES_URL'):
            with self.subTest(name=name), patch.dict(release.os.environ, {name: 'http://example.invalid/file'}):
                with patch.object(release, 'run') as command, self.assertRaises(ValueError):
                    self.prepare()
                command.assert_not_called()
                self.assertFalse(self.output.exists())

    def test_failed_signature_verification_never_creates_manifest_or_appcast(self):
        def fail_verification(*args, input=None):
            if args[0] == 'swift':
                raise RuntimeError('synthetic public-key mismatch')
            return self.fake_run(*args, input=input)
        with patch.object(release, 'run', side_effect=fail_verification), self.assertRaises(RuntimeError):
            self.prepare()
        self.assertFalse((self.output / 'draft-release.json').exists())
        self.assertFalse((self.output / 'appcast-beta.xml').exists())


    def test_resigning_refreshes_info_and_resource_pin_together(self):
        self.info.update(ModelPlanHelperVersion='0.5.43',
                         ModelPlanSourceHelperSHA256='a' * 64,
                         ModelPlanBundledHelperSHA256=release.sha256(self.helper))
        self.write_info()
        with patch.object(release, 'run', side_effect=self.fake_run):
            self.prepare()
        info = plistlib.loads((self.app / 'Contents/Info.plist').read_bytes())
        self.assertEqual(info['ModelPlanBundledHelperSHA256'], release.sha256(self.helper))
        self.assertEqual((self.resources / 'modelplan.sha256').read_text().strip(), info['ModelPlanBundledHelperSHA256'])
        self.assertEqual(info['ModelPlanSourceHelperSHA256'], 'a' * 64)
        self.assertEqual(info['ModelPlanHelperVersion'], '0.5.43')


class CandidateArchive(unittest.TestCase):
    def check(self, extra=None):
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / 'candidate.zip'
            with zipfile.ZipFile(path, 'w') as archive:
                archive.writestr('ModelPlan.app/Contents/Info.plist', 'neutral-test-only')
                if extra:
                    name, value, symlink = extra
                    item = zipfile.ZipInfo(name)
                    if symlink: item.external_attr = (stat.S_IFLNK | 0o777) << 16
                    archive.writestr(item, value)
            release.check_archive(path)

    def test_internal_framework_links_allowed(self):
        self.check(('ModelPlan.app/Contents/Frameworks/Test.framework/Versions/Current', 'A', True))

    def test_traversal_and_external_links_refused(self):
        for extra in [('../escape', 'x', False), ('/absolute', 'x', False), ('other.app/a', 'x', False),
                      ('ModelPlan.app/link', '../../outside', True), ('ModelPlan.app/link', '/private/tmp', True)]:
            with self.subTest(extra=extra), self.assertRaises(ValueError): self.check(extra)

    def test_community_bundle_cannot_become_signed_official_candidate(self):
        with tempfile.TemporaryDirectory() as root:
            app = Path(root) / 'ModelPlan.app'; resources = app / 'Contents/Resources'; resources.mkdir(parents=True)
            (resources / 'build-edition.json').write_text('{"edition":"community"}')
            (resources / 'release-provenance.json').write_text('{"sourceCommit":"' + 'a' * 40 + '"}')
            (app / 'Contents/Info.plist').write_bytes(release.plistlib.dumps({}))
            with self.assertRaisesRegex(ValueError, 'edition'): release.validate_candidate(app, 'a' * 40, 'test.bundle', 'EXAMPLE123')


class AppcastCandidate(unittest.TestCase):
    def test_signature_size_versions_escape_and_minimum_os(self):
        with tempfile.TemporaryDirectory() as root:
            archive = Path(root) / 'app.zip'; archive.write_bytes(b'synthetic archive, not an update')
            signature = base64.b64encode(bytes(64)).decode()
            info = {'CFBundleVersion': '42', 'CFBundleShortVersionString': '1.2.3 & test'}
            xml = release.appcast_bytes(info, archive, signature, 'https://example.invalid/app.zip?a=1&b=2', 'https://example.invalid/appcast.xml')
            parsed = ET.fromstring(xml); item = parsed.find('channel/item')
            self.assertIsNone(item.find(f'{{{release.NS}}}channel'))
            self.assertIsNone(item.find(f'{{{release.NS}}}releaseNotesLink'))
            self.assertEqual(item.find(f'{{{release.NS}}}version').text, '42')
            self.assertEqual(item.find(f'{{{release.NS}}}minimumSystemVersion').text, '15.0.0')
            self.assertEqual(item.find('enclosure').attrib['length'], str(archive.stat().st_size))
            self.assertIn('1.2.3 & test', item.find('title').text)

    def test_unsigned_empty_and_non_https_feed_refused(self):
        with tempfile.TemporaryDirectory() as root:
            archive = Path(root) / 'app.zip'; archive.write_bytes(b'neutral')
            info = {'CFBundleVersion': '1', 'CFBundleShortVersionString': '1.0'}
            signature = base64.b64encode(bytes(64)).decode()
            for url in ('http://example.invalid/app.zip', 'https://user:secret@example.invalid/app.zip', 'file:///tmp/app.zip'):
                with self.assertRaises(ValueError): release.appcast_bytes(info, archive, signature, url, 'https://example.invalid/feed')
            with self.assertRaises(ValueError): release.appcast_bytes(info, archive, '', 'https://example.invalid/a', 'https://example.invalid/feed')
            archive.write_bytes(b'')
            with self.assertRaises(ValueError): release.appcast_bytes(info, archive, signature, 'https://example.invalid/a', 'https://example.invalid/feed')


class AppleSiliconArchitectureTests(unittest.TestCase):
    def test_only_exact_arm64_is_accepted(self):
        for output in (b'x86_64', b'arm64 x86_64', b'', b'arm64 arm64', b'arm64e'):
            with self.subTest(output=output), patch.object(release, 'run', return_value=output):
                with self.assertRaises(ValueError):
                    release.require_arm64(Path('/synthetic/app'))
        with patch.object(release, 'run', return_value=b'arm64\n'):
            release.require_arm64(Path('/synthetic/app'))

    def test_architecture_inspection_failure_is_not_accepted(self):
        with patch.object(release, 'run', side_effect=RuntimeError('lipo failed')):
            with self.assertRaises(RuntimeError):
                release.require_arm64(Path('/synthetic/app'))


if __name__ == '__main__':
    unittest.main()
