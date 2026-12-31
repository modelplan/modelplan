# SPDX-License-Identifier: MIT
"""Developer ID signing and notarization gates (D594), with synthetic values and a scripted fake Mac only.

Nothing here touches a real keychain, certificate, Apple account or notary service. The fake runner models just
enough of codesign, security, ditto, notarytool, stapler and spctl to check order, scope and fail-closed paths.
"""
import base64
import hashlib
import importlib.util
from io import BytesIO
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('developer_id', Path(__file__).with_name('developer_id.py'))
devid = importlib.util.module_from_spec(spec); spec.loader.exec_module(devid)

ROOT = Path(__file__).resolve().parents[4]
TEAM = 'SYNTHTEAM1'
IDENTITY = 'A' * 40
P12 = b'synthetic-p12-bytes'
P8 = b'-----BEGIN PRIVATE KEY-----\nc3ludGhldGljLW5vdC1hLWtleQ==\n-----END PRIVATE KEY-----\n'
SECRETS = {
    'MACOS_CERTIFICATE_P12_BASE64': base64.b64encode(P12).decode(),
    'MACOS_CERTIFICATE_PASSWORD': 'synthetic-p12-password',
    'MACOS_TEAM_ID': TEAM,
    'APPLE_NOTARY_KEY_P8_BASE64': base64.b64encode(P8).decode(),
    'APPLE_NOTARY_KEY_ID': 'SYNTHKEY01',
    'APPLE_NOTARY_ISSUER_ID': '00000000-0000-4000-8000-000000000000',
}
SYNTH_CA = b'synthetic intermediate certificate'
MACHO = b'\xcf\xfa\xed\xfe'
FAT = b'\xca\xfe\xba\xbe'


# The accepted release commit (#3059); GITHUB_SHA below is the head the run was dispatched at.
SOURCE = 'c' * 40


def trusted_env(**changes):
    env = dict(SECRETS, GITHUB_EVENT_NAME='workflow_dispatch', GITHUB_REF='refs/heads/main',
               GITHUB_REPOSITORY='modelplan/modelplan', GITHUB_SHA='b' * 40, GITHUB_RUN_ID='1',
               GITHUB_WORKFLOW_REF='modelplan/modelplan/.github/workflows/macos-release.yml@refs/heads/main')
    env.update(changes)
    return env


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


class Result:
    def __init__(self, returncode=0, stdout='', stderr=''):
        self.returncode, self.stdout, self.stderr = returncode, stdout, stderr


class FakeMac:
    """Scripted stand-in for the macOS tools. A code file is MAGIC + b'CODE:' + body + b'|SIG:' + signature."""

    def __init__(self, app=None, *, team=TEAM, identities=None, notary='Accepted', spctl_source='Notarized Developer ID',
                 alter_helper_code=False, entitlements=b'', fail_import=None, openssl=None, fail_ca_import=None, ca_in_keychain=False):
        self.fail_import, self.openssl = fail_import, openssl or Result()
        self.fail_ca_import, self.ca_in_keychain = fail_ca_import, ca_in_keychain
        self.app, self.team, self.notary, self.spctl_source = app, team, notary, spctl_source
        self.identities = identities if identities is not None else [
            f'  1) {IDENTITY} "Developer ID Application: Synthetic Owner ({TEAM})"', '     1 valid identities found']
        self.alter_helper_code, self.entitlements = alter_helper_code, entitlements
        self.calls, self.signed, self.keychains, self.search_list = [], [], set(), ['/Users/runner/Library/Keychains/login.keychain-db']
        self.snapshots = {}

    def __call__(self, args, *, input=None, check=True, env=None):
        args = [str(a) for a in args]
        self.calls.append(args)
        result = self.dispatch(args, input)
        if check and result.returncode:
            if args[0] == 'security':
                raise devid.StageError(f'security {args[1]} failed (exit {result.returncode}): {result.stderr}')
            raise devid.StageError(f'{Path(args[0]).name} failed: {result.stderr}')
        return result

    def code_path(self, args):
        return Path(args[-1])

    def dispatch(self, args, input):
        tool = args[0]
        if tool == 'openssl':
            return self.openssl
        if tool == 'codesign':
            if '--remove-signature' in args:
                path = self.code_path(args); data = path.read_bytes()
                path.write_bytes(data.split(b'|SIG:')[0]); return Result()
            if '--sign' in args:
                path = self.code_path(args)
                if self.app is not None and path == self.app:
                    info = plistlib.loads((path / 'Contents/Info.plist').read_bytes())
                    self.snapshots['app-seal'] = {
                        'cli': sha(path / 'Contents/Helpers/modelplan'),
                        'info-cli': info.get('ModelPlanBundledHelperSHA256'),
                        'pin-cli': (path / 'Contents/Resources/modelplan.sha256').read_text().strip(),
                        'manifest': json.loads((path / 'Contents/Resources/credential-agent.json').read_text())}
                if path.is_file():
                    body = path.read_bytes().split(b'|SIG:')[0]
                    if self.alter_helper_code and path.name == 'modelplan-credential-agent':
                        body += b'-changed'
                    path.write_bytes(body + b'|SIG:devid-' + self.team.encode())
                self.signed.append(path); return Result()
            if '--verify' in args:
                return Result() if self.code_path(args).exists() else Result(1, stderr='missing code')
            if '--entitlements' in args:
                return Result(stdout=self.entitlements.decode())
            if args[1].startswith('-d'):
                path = self.code_path(args)
                identifier = ('ai.modelplan.credential-agent' if path.name == 'modelplan-credential-agent'
                              else 'ai.modelplan.app' if path.suffix == '.app' else path.name)
                return Result(stderr=(f'Executable={path}\nIdentifier={identifier}\nCodeDirectory v=20500 flags=0x10000(runtime)\n'
                                      f'Authority=Developer ID Application: Synthetic Owner ({self.team})\n'
                                      'Authority=Developer ID Certification Authority\nAuthority=Apple Root CA\n'
                                      f'Timestamp=7 Dec 2026 at 03:00:00\nTeamIdentifier={self.team}\n'))
        if tool == 'xcrun' and args[1] == 'lipo':
            path = Path(args[-1])
            return Result(stdout='x86_64 arm64\n' if path.read_bytes().startswith(FAT) else 'arm64\n')
        if tool == 'security':
            command = args[1]
            if command == 'create-keychain':
                self.keychains.add(args[-1])
            elif command == 'delete-keychain':
                self.keychains.discard(args[-1])
            elif command == 'list-keychains':
                if '-s' in args:
                    self.search_list = args[args.index('-s') + 1:]
                else:
                    return Result(stdout=''.join(f'    "{k}"\n' for k in self.search_list))
            elif command == 'find-identity':
                return Result(stdout='\n'.join(self.identities) + '\n')
            elif command == 'find-certificate':
                return Result(stdout=f'SHA-256 hash: {devid.CA_SHA256.upper()}\n' if self.ca_in_keychain else '')
            elif command == 'import':
                if self.fail_ca_import and args[2].endswith('.cer'):
                    return Result(returncode=1, stderr=self.fail_ca_import)
                if self.fail_import and Path(args[2]).name.endswith('.p12'):
                    return Result(returncode=1, stderr=self.fail_import)
                if Path(args[2]).name.endswith('.p12'):
                    self.snapshots['p12'] = Path(args[2]).read_bytes()
            return Result()
        if tool == 'ditto':
            if '-x' in args:
                source = Path(Path(args[-2]).read_bytes().decode().removeprefix('PK-synthetic-zip:'))
                shutil.copytree(source, Path(args[-1]) / source.name, symlinks=True)
                return Result()
            Path(args[-1]).write_bytes(b'PK-synthetic-zip:' + str(args[-2]).encode()); return Result()
        if tool == 'xcrun' and args[1] == 'notarytool':
            key = Path(args[args.index('--key') + 1])
            self.snapshots['notary-key'] = key.read_bytes()
            if args[2] == 'submit':
                return Result(stdout=json.dumps({'id': '11111111-2222-4333-8444-555555555555', 'status': self.notary,
                                                 'message': 'synthetic'}))
            if args[2] == 'log':
                Path(args[-1]).write_text('{"issues": []}\n'); return Result()
        if tool == 'xcrun' and args[1] == 'stapler':
            return Result()
        if tool == 'spctl':
            return Result(stderr=f'{args[-1]}: accepted\nsource={self.spctl_source}\n')
        raise AssertionError(f'unexpected command {args}')


def make_app(directory):
    # Resolved like sign_app resolves it: on macOS TMPDIR (/var/folders) is a symlink to /private/var/folders.
    app = Path(directory).resolve() / 'release-app/ModelPlan.app'
    contents = app / 'Contents'
    for sub in ('MacOS', 'Helpers', 'Resources', 'Frameworks/Synthetic.framework/Versions/A'):
        (contents / sub).mkdir(parents=True)
    (contents / 'Frameworks/Synthetic.framework/Versions/Current').symlink_to('A')
    (contents / 'MacOS/ModelPlan').write_bytes(MACHO + b'CODE:app|SIG:adhoc')
    (contents / 'Frameworks/Synthetic.framework/Versions/A/Synthetic').write_bytes(MACHO + b'CODE:framework|SIG:adhoc')
    cli = contents / 'Helpers/modelplan'; cli.write_bytes(MACHO + b'CODE:cli|SIG:adhoc')
    helper = contents / 'Helpers/modelplan-credential-agent'; helper.write_bytes(FAT + b'CODE:helper|SIG:adhoc')
    (contents / 'Resources/modelplan.sha256').write_text(sha(cli) + '\n')
    manifest = {'schemaVersion': 1, 'sha256': sha(helper), 'bytes': helper.stat().st_size,
                'inputSHA256': 'c' * 64, 'bundleIdentifier': 'ai.modelplan.credential-agent'}
    (contents / 'Resources/credential-agent.json').write_text(json.dumps(manifest, sort_keys=True) + '\n')
    cli_version = json.loads((ROOT / devid.cli_pin.PIN).read_text())['version']
    (contents / 'Info.plist').write_bytes(plistlib.dumps({
        'ModelPlanPublicSource': SOURCE, 'ModelPlanHelperVersion': cli_version,
        'CFBundleIdentifier': 'ai.modelplan.app', 'CFBundleExecutable': 'ModelPlan', 'ModelPlanEdition': 'official',
        'CFBundleShortVersionString': '0.1.0', 'CFBundleVersion': '1', 'ModelPlanBundledHelperSHA256': sha(cli),
        'ModelPlanCockpitEntryEnabled': False}))
    pin = Path(directory) / 'credential-agent-artifact-pin.json'
    pin.write_text(json.dumps({'runID': '1', 'artifactName': 'synthetic-helper', 'sha256': sha(helper)}))
    return app, pin


def setUpModule():
    patcher = patch.object(devid, 'CA_SHA256', hashlib.sha256(SYNTH_CA).hexdigest())
    patcher.start(); unittest.addModuleCleanup(patcher.stop)


class Authorization(unittest.TestCase):
    def test_only_manual_dispatch_of_this_workflow_from_main_or_a_release_tag(self):
        devid.authorize(trusted_env())
        # macrevb-1550-1: a release tag chooses the workflow code that would check it, so no tag is accepted.
        with self.assertRaises(devid.StageError):
            devid.authorize(trusted_env(GITHUB_REF='refs/tags/macos-v1.2.3',
                                        GITHUB_WORKFLOW_REF='modelplan/modelplan/.github/workflows/macos-release.yml@refs/tags/macos-v1.2.3'))
        for name, value in [('GITHUB_EVENT_NAME', 'pull_request'), ('GITHUB_EVENT_NAME', 'merge_group'),
                            ('GITHUB_EVENT_NAME', 'push'), ('GITHUB_EVENT_NAME', 'pull_request_target'),
                            ('GITHUB_EVENT_NAME', 'workflow_run'), ('GITHUB_REF', 'refs/heads/feature'),
                            ('GITHUB_REF', 'refs/tags/v1.2.3'), ('GITHUB_REF', 'refs/tags/macos-v1.2'),
                            ('GITHUB_REF', 'refs/tags/macos-v1.2.3-x'), ('GITHUB_REF', 'refs/pull/1/merge'),
                            ('GITHUB_REPOSITORY', 'fork/modelplan'),
                            ('GITHUB_WORKFLOW_REF', 'modelplan/modelplan/.github/workflows/train.yml@refs/heads/main'),
                            ('GITHUB_WORKFLOW_REF', 'modelplan/modelplan/.github/workflows/macos-release.yml@refs/heads/feature')]:
            with self.subTest(name=name, value=value), self.assertRaises(devid.StageError):
                devid.authorize(trusted_env(**{name: value}))
        env = trusted_env(); del env['GITHUB_WORKFLOW_REF']
        with self.assertRaises(devid.StageError):
            devid.authorize(env)

    def test_missing_settings_are_named_and_values_never_shown(self):
        for name in devid.ALL_SECRETS:
            env = trusted_env(); env[name] = '  '
            with self.subTest(name=name), self.assertRaises(devid.StageError) as caught:
                devid.require(env, devid.ALL_SECRETS)
            self.assertIn(name, str(caught.exception))
            for value in SECRETS.values():
                self.assertNotIn(value, str(caught.exception))

    def test_malformed_identifiers_are_refused_without_echo(self):
        for name, value in [('MACOS_TEAM_ID', 'bad team'), ('APPLE_NOTARY_KEY_ID', 'short-id'), ('APPLE_NOTARY_ISSUER_ID', 'not-a-uuid'),
                            ('MACOS_CERTIFICATE_P12_BASE64', '***not base64***'), ('APPLE_NOTARY_KEY_P8_BASE64', base64.b64encode(b'no pem').decode())]:
            with self.subTest(name=name), self.assertRaises(devid.StageError) as caught:
                devid.validated(trusted_env(**{name: value}), devid.ALL_SECRETS)
            self.assertNotIn(value, str(caught.exception))


class RunnerHygiene(unittest.TestCase):
    def test_child_processes_get_no_release_secret_or_token(self):
        env = trusted_env(GH_TOKEN='synthetic-gh-token', GITHUB_TOKEN='synthetic-github-token', PATH=os.environ.get('PATH', ''))
        runner = devid.Runner(env)
        printed = runner(['sh', '-c', 'env']).stdout
        for value in list(SECRETS.values()) + ['synthetic-gh-token', 'synthetic-github-token']:
            self.assertNotIn(value, printed)

    def test_failure_output_redacts_secret_values(self):
        runner = devid.Runner(trusted_env(PATH=os.environ.get('PATH', '')))
        with self.assertRaises(devid.StageError) as caught:
            runner(['sh', '-c', 'echo "bad synthetic-p12-password and SYNTHKEY01"; exit 3'])
        self.assertNotIn('synthetic-p12-password', str(caught.exception))
        self.assertNotIn('SYNTHKEY01', str(caught.exception))
        self.assertIn('sh failed', str(caught.exception))

    def test_security_failure_names_the_subcommand_and_shows_stderr_not_stdout(self):
        runner = devid.Runner(trusted_env(PATH=os.environ.get('PATH', '')))
        with tempfile.TemporaryDirectory() as directory:
            tool = Path(directory) / 'security'
            tool.write_text('#!/bin/sh\necho keychain-item-detail\necho "MAC verification failed during PKCS12 import" >&2\nexit 1\n')
            tool.chmod(0o700)
            with self.assertRaises(devid.StageError) as caught:
                runner([str(tool), 'import'])
            text = str(caught.exception)
            self.assertIn('security import failed (exit 1)', text)
            self.assertIn('MAC verification failed during PKCS12 import', text)
            self.assertNotIn('keychain-item-detail', text)

    def test_security_stderr_is_scrubbed_of_secrets_and_key_like_runs(self):
        canary = 'CANARY-keychain-password-0123456789'
        blob = 'QUJD' * 20
        runner = devid.Runner(trusted_env(PATH=os.environ.get('PATH', '')))
        runner.hide(canary)
        with tempfile.TemporaryDirectory() as directory:
            tool = Path(directory) / 'security'
            tool.write_text(f'#!/bin/sh\necho "bad {canary} {SECRETS["MACOS_CERTIFICATE_PASSWORD"]} {SECRETS["MACOS_CERTIFICATE_P12_BASE64"]} {blob}" >&2\nexit 1\n')
            tool.chmod(0o700)
            with self.assertRaises(devid.StageError) as caught:
                runner([str(tool), 'import'])
            text = str(caught.exception)
            for value in (canary, SECRETS['MACOS_CERTIFICATE_PASSWORD'], SECRETS['MACOS_CERTIFICATE_P12_BASE64'], blob):
                self.assertNotIn(value, text)
            self.assertIn('security import failed', text)


class Keychain(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(); self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.ca = lambda: SYNTH_CA

    def test_imports_one_team_identity_then_deletes_the_p12(self):
        mac = FakeMac()
        devid.setup_keychain(trusted_env(), self.root, mac, fetch_ca=self.ca)
        state = self.root / devid.STATE
        self.assertEqual(mac.snapshots['p12'], P12)
        self.assertFalse(any(path.suffix == '.p12' for path in state.rglob('*')))
        self.assertEqual(json.loads((state / 'identity.json').read_text()), {'sha1': IDENTITY, 'teamID': TEAM})
        self.assertIn(str(state / 'signing.keychain-db'), mac.keychains)
        self.assertEqual(mac.search_list[0], str(state / 'signing.keychain-db'))
        imports = [c for c in mac.calls if c[:2] == ['security', 'import']]
        self.assertTrue(all('-A' not in c for c in imports))
        self.assertIn('/usr/bin/codesign', imports[0])
        self.assertEqual(oct(state.stat().st_mode & 0o777), '0o700')

    def refusal(self, **mac):
        root = Path(tempfile.mkdtemp(dir=self.root)); canary = 'CANARY-p12-password-9876543210'
        env = trusted_env(MACOS_CERTIFICATE_PASSWORD=canary)
        with self.assertRaises(devid.StageError) as caught:
            devid.setup_keychain(env, root, FakeMac(**mac), fetch_ca=self.ca)
        text = str(caught.exception)
        self.assertNotIn(canary, text)
        self.assertNotIn(SECRETS['MACOS_CERTIFICATE_P12_BASE64'], text)
        self.assertFalse(any(path.suffix == '.p12' for path in root.rglob('*')))
        return text

    def test_import_failure_names_subcommand_and_reports_safe_p12_facts(self):
        text = self.refusal(fail_import='MAC verification failed during PKCS12 import (wrong password?)', identities=[],
                            openssl=Result(returncode=1, stderr='Error outputting keys and certificates\nmac verify failure\n'))
        self.assertIn('security import failed (exit 1)', text)
        self.assertIn('MAC verification failed', text)
        self.assertIn('decoded P12 non-empty', text)
        self.assertIn('PKCS#12 parse FAIL (mac verify failure)', text)
        self.assertIn('Developer ID Application identities in the temporary keychain: 0', text)
        self.assertNotIn(devid.RE_EXPORT_HINT, text)

    ALREADY = 'security: SecKeychainItemImport: The specified item already exists in the keychain.'

    def test_already_exists_with_one_identity_proceeds(self):
        mac = FakeMac(fail_ca_import=self.ALREADY)
        devid.setup_keychain(trusted_env(), self.root, mac, fetch_ca=self.ca)
        self.assertEqual(len([c for c in mac.calls if c[:2] == ['security', 'import'] and c[2].endswith('.p12')]), 1)

    def test_already_exists_with_no_identity_fails(self):
        text = self.refusal(fail_ca_import=self.ALREADY, identities=[])
        self.assertIn('already exists', text)

    def test_already_exists_on_p12_with_two_identities_fails(self):
        two = [f'  1) {IDENTITY} "Developer ID Application: A ({TEAM})"', f'  2) {"B" * 40} "Developer ID Application: B ({TEAM})"']
        self.refusal(fail_import=self.ALREADY, identities=two)

    def test_ca_already_in_keychain_is_not_imported_again(self):
        mac = FakeMac(ca_in_keychain=True)
        devid.setup_keychain(trusted_env(), self.root, mac, fetch_ca=self.ca)
        self.assertEqual([c for c in mac.calls if c[:2] == ['security', 'import'] and c[2].endswith('.cer')], [])

    def test_unreadable_p12_for_openssl_is_informational_when_security_imported_it(self):
        mac = FakeMac(openssl=Result(returncode=1, stderr='unsupported algorithm: PBES2\n'), identities=[])
        with self.assertRaises(devid.StageError) as caught:
            devid.setup_keychain(trusted_env(), self.root, mac, fetch_ca=self.ca)
        text = str(caught.exception)
        self.assertIn('informational only', text)
        self.assertNotIn(devid.RE_EXPORT_HINT, text)

    def test_modern_p12_encryption_gets_the_re_export_hint(self):
        text = self.refusal(fail_import='MAC verification failed during PKCS12 import (wrong password?)',
                            openssl=Result(returncode=0, stderr='MAC: sha256, Iteration 2048\nPKCS7 Encrypted data: PBES2, PBKDF2, AES-256-CBC\n'))
        self.assertIn('PKCS#12 parse OK', text)
        self.assertIn('cannot import', text)
        self.assertIn('re-export the certificate from Keychain Access as .p12', text)

    def test_unsupported_algorithm_and_garbage_are_classified(self):
        text = self.refusal(fail_import='x', openssl=Result(returncode=1, stderr='unsupported algorithm: RC2-40-CBC\n'))
        self.assertIn('(unsupported algorithm)', text)
        self.assertIn(devid.RE_EXPORT_HINT, text)
        text = self.refusal(fail_import='x', openssl=Result(returncode=1, stderr='asn1 encoding routines:wrong tag\n'))
        self.assertIn('(not a PKCS#12 file (asn1 error))', text)

    def test_identity_count_is_reported_when_import_succeeds_but_no_identity_matches(self):
        text = self.refusal(identities=[f'  1) {IDENTITY} "Apple Development: Synthetic Owner ({TEAM})"'],
                            openssl=Result())
        self.assertIn('Expected exactly one valid Developer ID Application identity', text)
        self.assertIn('Developer ID Application identities in the temporary keychain: 0', text)

    def test_wrong_team_or_ambiguous_identity_is_refused(self):
        for identities in ([f'  1) {IDENTITY} "Developer ID Application: Other (OTHERTEAM1)"'],
                           [f'  1) {IDENTITY} "Apple Development: Synthetic Owner ({TEAM})"'],
                           [f'  1) {IDENTITY} "Developer ID Application: A ({TEAM})"',
                            f'  2) {"B" * 40} "Developer ID Application: B ({TEAM})"'], []):
            with self.subTest(identities=identities):
                root = Path(tempfile.mkdtemp(dir=self.root))
                with self.assertRaises(devid.StageError):
                    devid.setup_keychain(trusted_env(), root, FakeMac(identities=identities), fetch_ca=self.ca)
                self.assertFalse((root / devid.STATE / 'identity.json').exists())
                self.assertFalse(any(path.suffix == '.p12' for path in root.rglob('*')))

    def test_intermediate_certificate_must_match_its_pin(self):
        with self.assertRaises(devid.StageError):
            devid.setup_keychain(trusted_env(), self.root, FakeMac(), fetch_ca=lambda: b'not the Apple intermediate')

    def test_intermediate_download_retries_a_timeout_before_checking_the_pin(self):
        with patch('time.sleep'), patch.object(devid, 'urlopen', side_effect=[
                TimeoutError(), BytesIO(b'wrong intermediate')]) as open_url:
            with self.assertRaisesRegex(devid.StageError, 'does not match its pin'):
                devid.setup_keychain(trusted_env(), self.root, FakeMac())
        self.assertEqual(open_url.call_count, 2)
        self.assertFalse((self.root / devid.STATE).exists())

    def test_cleanup_restores_search_list_and_deletes_keychain(self):
        mac = FakeMac()
        devid.setup_keychain(trusted_env(), self.root, mac, fetch_ca=self.ca)
        devid.cleanup(self.root, mac)
        self.assertEqual(mac.keychains, set())
        self.assertEqual(mac.search_list, ['/Users/runner/Library/Keychains/login.keychain-db'])
        self.assertFalse((self.root / devid.STATE).exists())
        devid.cleanup(self.root, mac)  # idempotent: a job that failed before setup has nothing to remove

    def test_cleanup_failures_are_reported_and_every_step_still_runs(self):
        """macrevb-1550-3: a failed restore or delete fails the step, and the other operations still run."""
        for failing in ('list-keychains', 'delete-keychain'):
            with self.subTest(failing=failing):
                root = Path(tempfile.mkdtemp(dir=self.root))
                mac = FakeMac(); devid.setup_keychain(trusted_env(), root, mac, fetch_ca=self.ca)
                keychain = root / devid.STATE / 'signing.keychain-db'
                keychain.write_bytes(b'synthetic keychain')
                def broken(args, *, input=None, check=True, mac=mac):
                    if args[0] == 'security' and args[1] == failing and '-s' in args or (args[0] == 'security' and args[1] == failing == 'delete-keychain'):
                        mac.calls.append([str(a) for a in args]); return Result(returncode=1, stderr='synthetic-p12-password')
                    if args[0] == 'security' and args[1] == 'delete-keychain':
                        Path(args[-1]).unlink(missing_ok=True)
                    return mac(args, input=input, check=check)
                with self.assertRaisesRegex(devid.StageError, 'Cleanup incomplete') as caught:
                    devid.cleanup(root, broken)
                self.assertNotIn('synthetic-p12-password', str(caught.exception))
                ran = [c[1] for c in mac.calls if c[0] == 'security']
                self.assertIn('delete-keychain', ran)
                self.assertTrue(any(c[:2] == ['security', 'list-keychains'] and '-s' in c for c in mac.calls))
                self.assertFalse((root / devid.STATE).exists() and failing == 'list-keychains')

    def test_cleanup_with_nothing_created_succeeds(self):
        self.assertEqual(devid.cleanup(Path(tempfile.mkdtemp(dir=self.root)), FakeMac()), 'nothing to remove')

    def test_unauthorized_setup_touches_nothing(self):
        mac = FakeMac()
        with self.assertRaises(devid.StageError):
            devid.setup_keychain(trusted_env(GITHUB_EVENT_NAME='pull_request'), self.root, mac, fetch_ca=self.ca)
        self.assertEqual(mac.calls, [])


class Signing(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(); self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.app, self.pin = make_app(self.root)
        self.approved = sha(self.app / 'Contents/Helpers/modelplan-credential-agent')

    def keychain(self, mac):
        devid.setup_keychain(trusted_env(), self.root, mac, fetch_ca=lambda: SYNTH_CA)

    def sign(self, mac, **env):
        self.keychain(mac)
        return devid.sign_app(self.app, trusted_env(**env), self.root, mac, pin_file=self.pin)

    def test_signs_inside_out_with_runtime_timestamp_and_no_deep(self):
        mac = FakeMac(self.app)
        self.sign(mac)
        order = mac.signed
        self.assertEqual(order[-1], self.app)
        for index, path in enumerate(order):
            for inner in order[index + 1:]:
                self.assertFalse(inner.is_relative_to(path) and inner != path, f'{inner} signed after its container {path}')
        self.assertIn(self.app / 'Contents/Helpers/modelplan-credential-agent', order)
        self.assertIn(self.app / 'Contents/Helpers/modelplan', order)
        self.assertIn(self.app / 'Contents/Frameworks/Synthetic.framework', order)
        self.assertNotIn(self.app / 'Contents/MacOS/ModelPlan', order)  # sealed by the app signature itself
        for call in (c for c in mac.calls if c[0] == 'codesign' and '--sign' in c):
            self.assertNotIn('--deep', call)
            self.assertEqual(call[call.index('--sign') + 1], IDENTITY)
            self.assertIn('--timestamp', call)
            self.assertEqual(call[call.index('--options') + 1], 'runtime')
            self.assertIn('--keychain', call)
        helper_call = next(c for c in mac.calls if '--sign' in c and c[-1].endswith('modelplan-credential-agent'))
        self.assertEqual(helper_call[helper_call.index('--identifier') + 1], 'ai.modelplan.credential-agent')

    def test_helper_is_repinned_to_its_signed_bytes_with_the_approved_link_kept(self):
        mac = FakeMac(self.app)
        record = self.sign(mac)
        helper = self.app / 'Contents/Helpers/modelplan-credential-agent'
        manifest = json.loads((self.app / 'Contents/Resources/credential-agent.json').read_text())
        self.assertEqual(manifest['sha256'], sha(helper))
        self.assertNotEqual(manifest['sha256'], self.approved)
        self.assertEqual(manifest['bytes'], helper.stat().st_size)
        self.assertEqual((manifest['inputSHA256'], manifest['bundleIdentifier']), ('c' * 64, 'ai.modelplan.credential-agent'))
        self.assertEqual(record['credentialHelper']['approvedSHA256'], self.approved)
        self.assertEqual(record['credentialHelper']['signedSHA256'], sha(helper))
        unsigned = hashlib.sha256(FAT + b'CODE:helper').hexdigest()
        self.assertEqual(record['credentialHelper']['unsignedContentSHA256'], unsigned)
        self.assertEqual(mac.snapshots['app-seal']['manifest'], manifest)  # re-pinned before the outer seal

    def test_helper_whose_code_changes_when_signed_is_refused_before_the_app_seal(self):
        mac = FakeMac(self.app, alter_helper_code=True)
        with self.assertRaisesRegex(devid.StageError, 'credential helper'):
            self.sign(mac)
        self.assertNotIn(self.app, mac.signed)

    def test_unapproved_helper_is_refused_before_any_signature(self):
        helper = self.app / 'Contents/Helpers/modelplan-credential-agent'
        helper.write_bytes(FAT + b'CODE:other|SIG:adhoc')
        mac = FakeMac(self.app)
        with self.assertRaises(devid.StageError):
            self.sign(mac)
        self.assertEqual(mac.signed, [])

    def test_cli_identity_is_refreshed_before_the_outer_seal(self):
        mac = FakeMac(self.app)
        record = self.sign(mac)
        cli = sha(self.app / 'Contents/Helpers/modelplan')
        seal = mac.snapshots['app-seal']
        self.assertEqual((seal['cli'], seal['info-cli'], seal['pin-cli']), (cli, cli, cli))
        self.assertEqual(record['cliSHA256'], cli)

    def test_signature_from_another_team_is_refused(self):
        mac = FakeMac(self.app, team='OTHERTEAM1')
        mac.identities = [f'  1) {IDENTITY} "Developer ID Application: Synthetic Owner ({TEAM})"']
        with self.assertRaises(devid.StageError):
            self.sign(mac)

    def test_debug_entitlement_is_refused(self):
        entitlements = plistlib.dumps({'com.apple.security.get-task-allow': True})
        with self.assertRaisesRegex(devid.StageError, 'entitlement'):
            self.sign(FakeMac(self.app, entitlements=entitlements))

    def test_wrong_app_identity_edition_or_owner_test_build_is_refused(self):
        for change in ({'CFBundleIdentifier': 'ai.modelplan.other'}, {'ModelPlanEdition': 'neutral'}, {'ModelPlanOwnerTestBuild': True}):
            with self.subTest(change=change):
                info_path = self.app / 'Contents/Info.plist'
                original = info_path.read_bytes()
                info_path.write_bytes(plistlib.dumps({**plistlib.loads(original), **change}))
                mac = FakeMac(self.app)
                with self.assertRaises(devid.StageError):
                    devid.sign_app(self.app, trusted_env(), self.root, mac, pin_file=self.pin)
                self.assertEqual(mac.signed, [])
                info_path.write_bytes(original)

    def test_signing_needs_the_keychain_stage(self):
        mac = FakeMac(self.app)
        with self.assertRaises(devid.StageError):
            devid.sign_app(self.app, trusted_env(), self.root, mac, pin_file=self.pin)
        self.assertEqual(mac.signed, [])


class NotaryLog(unittest.TestCase):
    def test_only_the_needed_fields_are_printed_and_redacted(self):
        """macrevb-1550-5: a rejection prints status, summary and issues only, through the redactor."""
        log = json.dumps({'status': 'Invalid', 'statusSummary': 'Archive contains critical validation errors',
                          'jobId': 'secret-job', 'sha256': 'f' * 64, 'ticketContents': [{'path': 'x'}],
                          'issues': [{'severity': 'error', 'path': 'ModelPlan.app/Contents/MacOS/ModelPlan',
                                      'message': 'The signature does not include a secure timestamp. SYNTHKEY01', 'docUrl': 'https://x'}]})
        runner = devid.Runner(trusted_env())
        text = devid.notary_findings(log, runner.redact)
        self.assertIn('notary status: Invalid', text)
        self.assertIn('secure timestamp', text)
        self.assertNotIn('SYNTHKEY01', text)
        for hidden in ('secret-job', 'f' * 64, 'ticketContents', 'docUrl'):
            self.assertNotIn(hidden, text)
        self.assertIn('unexpected', devid.notary_findings(json.dumps({'status': 'made-up <script>'}), runner.redact))
        self.assertEqual(devid.notary_findings('not json', runner.redact), 'notary log: unreadable')


class SymlinkedTemporaryRoot(unittest.TestCase):
    """macOS runners keep TMPDIR under /var/folders, a symlink to /private/var/folders; sign_app resolves the app path
    (the bundle it signs is the real one), so the fixture must name the same resolved app the tool signs."""

    def test_signing_under_a_symlinked_root_seals_the_resolved_app(self):
        with tempfile.TemporaryDirectory() as directory:
            real = Path(directory) / 'real'; real.mkdir()
            link = Path(directory) / 'link'; link.symlink_to(real)
            app, pin = make_app(link)
            mac = FakeMac(app)
            devid.setup_keychain(trusted_env(), link, mac, fetch_ca=lambda: SYNTH_CA)
            devid.sign_app(app, trusted_env(), link, mac, pin_file=pin)
            self.assertEqual(mac.signed[-1], app)
            self.assertIn('app-seal', mac.snapshots)


class Notarization(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(); self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.app, self.pin = make_app(self.root)
        self.output = self.root / 'signed-artifact'

    def signed(self, mac):
        devid.setup_keychain(trusted_env(), self.root, mac, fetch_ca=lambda: SYNTH_CA)
        devid.sign_app(self.app, trusted_env(), self.root, mac, pin_file=self.pin)

    def test_accepted_stapled_build_gets_a_truthful_receipt(self):
        mac = FakeMac(self.app); self.signed(mac)
        devid.notarize_app(self.app, self.output, trusted_env(), self.root, mac, pin_file=self.pin, source_commit=SOURCE)
        receipt = json.loads((self.output / 'build-receipt.json').read_text())
        self.assertEqual(receipt['signing'], 'Developer ID Application')
        self.assertEqual(receipt['teamID'], TEAM)
        self.assertIs(receipt['notarized'], True); self.assertIs(receipt['stapled'], True)
        self.assertEqual(receipt['gatekeeper'], 'accepted: Notarized Developer ID')
        self.assertEqual(receipt['notaryRequestID'], '11111111-2222-4333-8444-555555555555')
        self.assertEqual(receipt['bundleIdentifier'], 'ai.modelplan.app')
        self.assertEqual(receipt['architectures'], ['arm64'])
        self.assertEqual(receipt['sourceCommit'], SOURCE)
        version = json.loads((ROOT / devid.cli_pin.PIN).read_text())['version']
        self.assertEqual((receipt['cliOrigin'], receipt['cliVersion'], receipt['cliReleaseTag']),
                         ('release', version, 'v' + version))
        self.assertNotIn('cliSourceCommit', receipt)
        sums = (self.output / 'SHA256SUMS').read_text()
        self.assertIn('  ModelPlan-arm64.zip\n', sums)
        self.assertIn(sha(self.output / 'ModelPlan-arm64.zip'), sums)
        text = (self.output / 'build-receipt.json').read_text()
        for value in SECRETS.values():
            if value != TEAM:
                self.assertNotIn(value, text)
        self.assertEqual(mac.snapshots['notary-key'], P8)
        self.assertFalse(any(path.suffix == '.p8' for path in self.root.rglob('*')))
        order = [c[:3] for c in mac.calls]
        self.assertLess(order.index(['xcrun', 'notarytool', 'submit']), order.index(['xcrun', 'stapler', 'staple']))
        self.assertLess(order.index(['xcrun', 'stapler', 'staple']), order.index(['xcrun', 'stapler', 'validate']))
        self.assertTrue(any(c[0] == 'spctl' and '-vv' in c for c in mac.calls))
        self.assertTrue(any(c[:5] == ['codesign', '--verify', '--deep', '--strict', '--verbose=2'] for c in mac.calls))
        archive = str(self.output / 'ModelPlan-arm64.zip')
        create = mac.calls.index(['ditto', '-c', '-k', '--sequesterRsrc', '--keepParent', str(self.app), archive])
        extract, verify_app, verify_main, assess = mac.calls[create + 1:]
        self.assertEqual(extract[:-1], ['ditto', '-x', '-k', archive])
        extracted_app = Path(extract[-1]) / self.app.name
        verify = ['codesign', '--verify', '--deep', '--strict', '--verbose=4']
        self.assertEqual(verify_app, verify + [str(extracted_app)])
        self.assertEqual(verify_main, verify + [str(extracted_app / 'Contents/MacOS/ModelPlan')])
        self.assertEqual(assess, ['spctl', '--assess', '--type', 'execute', str(extracted_app)])
        self.assertFalse(extracted_app.parent.exists())

    def test_failed_archive_check_leaves_no_receipt_or_checksum(self):
        mac = FakeMac(self.app)
        self.signed(mac)
        for check, command in (
            ('extract', ['ditto', '-x', '-k']),
            ('app signature', ['codesign', '--verify', '--deep', '--strict', '--verbose=4', 'ModelPlan.app']),
            ('executable signature', ['codesign', '--verify', '--deep', '--strict', '--verbose=4', 'ModelPlan']),
            ('Gatekeeper', ['spctl', '--assess', '--type', 'execute', 'ModelPlan.app']),
        ):
            with self.subTest(check=check):
                output = Path(tempfile.mkdtemp(dir=self.root)) / 'out'
                mac = FakeMac(self.app)
                dispatch = mac.dispatch

                def fail_check(args, input):
                    actual = args[:3] if args[0] == 'ditto' else args[:-1] + [Path(args[-1]).name]
                    if actual == command:
                        return Result(1, stderr='synthetic archive check failure')
                    return dispatch(args, input)

                with patch.object(mac, 'dispatch', side_effect=fail_check):
                    with self.assertRaisesRegex(devid.StageError, 'synthetic archive check failure'):
                        devid.notarize_app(self.app, output, trusted_env(), self.root, mac, pin_file=self.pin, source_commit=SOURCE)
                self.assertTrue((output / 'ModelPlan-arm64.zip').is_file())
                self.assertFalse((output / 'build-receipt.json').exists())
                self.assertFalse((output / 'SHA256SUMS').exists())
                extract = next(c for c in mac.calls if c[:3] == ['ditto', '-x', '-k'])
                self.assertFalse(Path(extract[-1]).exists())

    def test_rejected_notarization_leaves_no_archive_or_receipt(self):
        for status in ('Invalid', 'Rejected', 'In Progress'):
            with self.subTest(status=status):
                output = Path(tempfile.mkdtemp(dir=self.root)) / 'out'
                mac = FakeMac(self.app, notary=status)
                if not (self.root / devid.STATE / 'signing-record.json').exists():
                    self.signed(mac)
                with self.assertRaisesRegex(devid.StageError, 'notari'):
                    devid.notarize_app(self.app, output, trusted_env(), self.root, mac, pin_file=self.pin, source_commit=SOURCE)
                self.assertFalse((output / 'build-receipt.json').exists())
                self.assertFalse((output / 'ModelPlan-arm64.zip').exists())
                self.assertFalse(any(path.suffix == '.p8' for path in self.root.rglob('*')))

    def test_gatekeeper_must_name_a_notarized_developer_id_source(self):
        mac = FakeMac(self.app, spctl_source='Developer ID'); self.signed(mac)
        with self.assertRaisesRegex(devid.StageError, 'Gatekeeper'):
            devid.notarize_app(self.app, self.output, trusted_env(), self.root, mac, pin_file=self.pin, source_commit=SOURCE)
        self.assertFalse((self.output / 'build-receipt.json').exists())

    def test_notarization_needs_a_signed_record(self):
        with self.assertRaises(devid.StageError):
            devid.notarize_app(self.app, self.output, trusted_env(), self.root, FakeMac(self.app), pin_file=self.pin, source_commit=SOURCE)

    def test_3059_the_receipt_needs_the_accepted_commit_never_the_dispatched_head(self):
        mac = FakeMac(self.app); self.signed(mac)
        for source in (None, '', 'c' * 12, 'C' * 40, 'main'):
            with self.subTest(source=source), self.assertRaisesRegex(devid.StageError, '--source-commit'):
                devid.notarize_app(self.app, self.output, trusted_env(), self.root, mac, pin_file=self.pin, source_commit=source)
        self.assertFalse(any(c[:3] == ['xcrun', 'notarytool', 'submit'] for c in mac.calls))

    def test_helper_changed_after_signing_is_refused(self):
        mac = FakeMac(self.app); self.signed(mac)
        helper = self.app / 'Contents/Helpers/modelplan-credential-agent'
        helper.write_bytes(helper.read_bytes() + b'tampered')
        with self.assertRaises(devid.StageError):
            devid.notarize_app(self.app, self.output, trusted_env(), self.root, mac, pin_file=self.pin, source_commit=SOURCE)
        self.assertFalse(any(c[:3] == ['xcrun', 'notarytool', 'submit'] for c in mac.calls))


class UpdaterBuild(unittest.TestCase):
    """D531 + D594: an updater build (Sparkle compiled in, feed and key in Info.plist) signs and notarizes only with the
    exact update configuration, and Sparkle's nested code is signed before the framework (Sparkle code-signing docs)."""
    FEED = 'https://updates.modelplan.ai/macos/appcast.xml'

    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(); self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.app, self.pin = make_app(self.root)
        self.key = base64.b64encode(bytes(range(32))).decode()
        self.key_file = self.root / 'sparkle-public-key.txt'; self.key_file.write_text(self.key + '\n')
        sparkle = self.app / 'Contents/Frameworks/Sparkle.framework'
        version = sparkle / 'Versions/B'
        (version / 'Updater.app/Contents/MacOS').mkdir(parents=True)
        (version / 'Sparkle').write_bytes(MACHO + b'CODE:sparkle|SIG:adhoc')
        (version / 'Autoupdate').write_bytes(MACHO + b'CODE:autoupdate|SIG:adhoc')
        (version / 'Updater.app/Contents/MacOS/Updater').write_bytes(MACHO + b'CODE:updater|SIG:adhoc')
        (sparkle / 'Versions/Current').symlink_to('B')
        (sparkle / 'Sparkle').symlink_to('Versions/Current/Sparkle')
        info_path = self.app / 'Contents/Info.plist'
        info = plistlib.loads(info_path.read_bytes())
        info.update(SUFeedURL=self.FEED, SUPublicEDKey=self.key, CFBundleShortVersionString='1.0.0', CFBundleVersion='4321')
        info_path.write_bytes(plistlib.dumps(info))
        self.output = self.root / 'signed-artifact'

    def update(self):
        return devid.update_configuration(self.FEED, key_file=self.key_file)

    def sign(self, mac, update):
        devid.setup_keychain(trusted_env(), self.root, mac, fetch_ca=lambda: SYNTH_CA)
        return devid.sign_app(self.app, trusted_env(), self.root, mac, pin_file=self.pin, update=update)

    def test_sparkle_is_signed_inside_out_and_the_receipt_names_the_feed(self):
        mac = FakeMac(self.app)
        record = self.sign(mac, self.update())
        self.assertEqual(record['updateFeedURL'], self.FEED)
        version = self.app / 'Contents/Frameworks/Sparkle.framework/Versions/B'
        order = mac.signed
        for inner in (version / 'Autoupdate', version / 'Updater.app', version / 'Sparkle'):
            self.assertLess(order.index(inner), order.index(self.app / 'Contents/Frameworks/Sparkle.framework'), inner)
        self.assertLess(order.index(version / 'Updater.app/Contents/MacOS/Updater'), order.index(version / 'Updater.app'))
        self.assertEqual(order[-1], self.app)
        self.assertFalse(any(path.is_symlink() for path in order))
        devid.notarize_app(self.app, self.output, trusted_env(), self.root, mac, pin_file=self.pin, source_commit=SOURCE, update=self.update())
        receipt = json.loads((self.output / 'build-receipt.json').read_text())
        self.assertIs(receipt['updateCandidate'], True)
        self.assertEqual(receipt['updateFeedURL'], self.FEED)
        self.assertEqual((receipt['version'], receipt['build']), ('1.0.0', '4321'))

    def test_sparkle_without_the_update_configuration_is_refused_before_any_signature(self):
        mac = FakeMac(self.app)
        with self.assertRaisesRegex(devid.StageError, 'Sparkle|feed'):
            self.sign(mac, None)
        self.assertEqual(mac.signed, [])

    def test_another_feed_or_key_is_refused_before_any_signature(self):
        other_key = self.root / 'other-key.txt'; other_key.write_text(base64.b64encode(bytes(32)).decode())
        for update in (('https://evil.example/appcast.xml', self.key), devid.update_configuration(self.FEED, key_file=other_key)):
            with self.subTest(update=update[0]):
                mac = FakeMac(self.app)
                with self.assertRaises(devid.StageError):
                    self.sign(mac, update)
                self.assertEqual(mac.signed, [])

    def test_notarizing_with_another_update_configuration_is_refused(self):
        mac = FakeMac(self.app); self.sign(mac, self.update())
        with self.assertRaisesRegex(devid.StageError, 'update configuration'):
            devid.notarize_app(self.app, self.output, trusted_env(), self.root, mac, pin_file=self.pin, source_commit=SOURCE, update=None)
        self.assertFalse(any(c[:3] == ['xcrun', 'notarytool', 'submit'] for c in mac.calls))

    def test_missing_or_linked_public_key_file_is_refused(self):
        with self.assertRaises(devid.StageError):
            devid.update_configuration(self.FEED, key_file=self.root / 'absent.txt')
        link = self.root / 'linked-key.txt'; link.symlink_to(self.key_file)
        with self.assertRaises(devid.StageError):
            devid.update_configuration(self.FEED, key_file=link)
        self.assertIsNone(devid.update_configuration(None))


class BetaCockpitPackage(unittest.TestCase):
    """D770 (owner, 12-13): the official beta channel package opens the cockpit entry; the stable package keeps it closed.
    The dispatch says which (--beta-cockpit on the beta channel), the package must match it, and the receipt says it."""
    # The updater package fixture, without re-running UpdaterBuild's own tests.
    FEED, setUp, update, sign = UpdaterBuild.FEED, UpdaterBuild.setUp, UpdaterBuild.update, UpdaterBuild.sign

    def set_info(self, **change):
        info_path = self.app / 'Contents/Info.plist'
        info = plistlib.loads(info_path.read_bytes())
        for key, value in change.items():
            if value is None:
                info.pop(key, None)
            else:
                info[key] = value
        info_path.write_bytes(plistlib.dumps(info))

    def sign_and_notarize(self, beta_cockpit):
        mac = FakeMac(self.app)
        devid.setup_keychain(trusted_env(), self.root, mac, fetch_ca=lambda: SYNTH_CA)
        record = devid.sign_app(self.app, trusted_env(), self.root, mac, pin_file=self.pin, update=self.update(),
                                beta_cockpit=beta_cockpit)
        devid.notarize_app(self.app, self.output, trusted_env(), self.root, mac, pin_file=self.pin, source_commit=SOURCE, update=self.update(),
                           beta_cockpit=beta_cockpit)
        return record, json.loads((self.output / 'build-receipt.json').read_text())

    def test_the_beta_official_package_is_signed_open_and_the_receipt_says_so(self):
        self.set_info(ModelPlanUpdateChannel='beta', ModelPlanCockpitEntryEnabled=True)
        record, receipt = self.sign_and_notarize(True)
        self.assertEqual((record['cockpitEntry'], record['updateChannel']), ('open', 'beta'))
        self.assertEqual((receipt['cockpitEntry'], receipt['updateChannel']), ('open', 'beta'))
        self.assertIs(receipt['updateCandidate'], True)
        self.assertIs(receipt['ownerTestBuild'], False)
        self.assertEqual(receipt['archive'], 'ModelPlan-arm64.zip')

    def test_the_stable_official_package_is_signed_closed_and_the_receipt_says_so(self):
        self.set_info(ModelPlanUpdateChannel='stable')
        record, receipt = self.sign_and_notarize(False)
        self.assertEqual((receipt['cockpitEntry'], receipt['updateChannel']), ('closed', 'stable'))
        self.assertIs(receipt['updateCandidate'], True)

    def test_an_open_entry_off_the_beta_channel_or_against_the_dispatch_is_refused_before_any_signature(self):
        for beta_cockpit, change in (
                (False, {'ModelPlanUpdateChannel': 'stable', 'ModelPlanCockpitEntryEnabled': True}),   # stable, open
                (True, {'ModelPlanUpdateChannel': 'stable', 'ModelPlanCockpitEntryEnabled': True}),    # stable, open, flag
                (True, {'ModelPlanUpdateChannel': None, 'ModelPlanCockpitEntryEnabled': True}),        # no channel
                (True, {'ModelPlanUpdateChannel': 'beta', 'SUFeedURL': None, 'ModelPlanCockpitEntryEnabled': True}),
                (False, {'ModelPlanUpdateChannel': 'beta', 'ModelPlanCockpitEntryEnabled': True}),     # flag missing
                (True, {'ModelPlanUpdateChannel': 'beta', 'ModelPlanCockpitEntryEnabled': False}),     # flag, closed
                (False, {'ModelPlanUpdateChannel': 'stable', 'ModelPlanCockpitEntryEnabled': None}),   # unstated
                (False, {'ModelPlanUpdateChannel': 'stable', 'ModelPlanCockpitEntryEnabled': 'false'})):
            with self.subTest(beta_cockpit=beta_cockpit, change=change):
                original = (self.app / 'Contents/Info.plist').read_bytes()
                self.set_info(**change)
                with self.assertRaises(devid.StageError):
                    devid.check_app(self.app, beta_cockpit=beta_cockpit)
                (self.app / 'Contents/Info.plist').write_bytes(original)
        self.set_info(ModelPlanUpdateChannel='stable', ModelPlanCockpitEntryEnabled=True)
        mac = FakeMac(self.app)
        with self.assertRaisesRegex(devid.StageError, 'D770'):
            self.sign(mac, self.update())
        self.assertEqual(mac.signed, [])

    def test_an_owner_test_package_is_not_a_beta_cockpit_package(self):
        self.set_info(ModelPlanUpdateChannel='beta', ModelPlanCockpitEntryEnabled=True, ModelPlanOwnerTestBuild=True)
        with self.assertRaisesRegex(devid.StageError, 'D770'):
            devid.check_app(self.app, owner_test=True, beta_cockpit=True)
        self.assertEqual(devid.check_app(self.app, owner_test=True)['ModelPlanCockpitEntryEnabled'], True)

    def test_notarizing_a_package_changed_after_signing_is_refused(self):
        self.set_info(ModelPlanUpdateChannel='beta', ModelPlanCockpitEntryEnabled=True)
        mac = FakeMac(self.app)
        devid.setup_keychain(trusted_env(), self.root, mac, fetch_ca=lambda: SYNTH_CA)
        devid.sign_app(self.app, trusted_env(), self.root, mac, pin_file=self.pin, update=self.update(), beta_cockpit=True)
        record_file = self.root / devid.STATE / 'signing-record.json'
        record = json.loads(record_file.read_text())
        record_file.write_text(json.dumps(dict(record, cockpitEntry='closed')))
        with self.assertRaisesRegex(devid.StageError, 'cockpit entry'):
            devid.notarize_app(self.app, self.output, trusted_env(), self.root, mac, pin_file=self.pin, source_commit=SOURCE, update=self.update(),
                               beta_cockpit=True)

    def test_the_workflow_opens_the_entry_only_for_the_beta_channel_release_package(self):
        workflow = (ROOT / '.github/workflows/macos-release.yml').read_text()
        self.assertIn('elif [ "$CHANNEL" = beta ]; then\n', workflow)
        self.assertIn('"$RUNNER_TEMP/release-build" --beta-cockpit\n', workflow)
        self.assertEqual(workflow.count('[ "$OWNER_TEST" != true ] && [ "$CHANNEL" = beta ] && owner=--beta-cockpit\n'), 2)
        self.assertIn('--channel "$CHANNEL"', workflow)


class OwnerTestPackage(unittest.TestCase):
    """D617: the owner test package (cockpit open) is also Developer ID signed and notarized, through the same sign job
    and guards; it is marked as an owner test build, never an update candidate, and gets its own archive name."""

    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(); self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.app, self.pin = make_app(self.root)
        info_path = self.app / 'Contents/Info.plist'
        info = plistlib.loads(info_path.read_bytes())
        del info['ModelPlanHelperVersion']
        info.update(ModelPlanOwnerTestBuild=True, ModelPlanCockpitEntryEnabled=True)
        info_path.write_bytes(plistlib.dumps(info))
        self.output = self.root / 'signed-artifact'

    def sign(self, mac, owner_test):
        devid.setup_keychain(trusted_env(), self.root, mac, fetch_ca=lambda: SYNTH_CA)
        return devid.sign_app(self.app, trusted_env(), self.root, mac, pin_file=self.pin, owner_test=owner_test)

    def test_widget_and_host_preserve_their_entitlements_in_signing_order(self):
        widget = self.app / 'Contents/PlugIns/ModelPlanWidget.appex'
        binary = widget / 'Contents/MacOS/ModelPlanWidget'
        binary.parent.mkdir(parents=True)
        binary.write_bytes(MACHO + b'CODE:widget|SIG:adhoc')
        mac = FakeMac(self.app)
        self.sign(mac, True)
        paths = (binary, widget, self.app)
        calls = [c for c in mac.calls if '--sign' in c and Path(c[-1]) in paths]
        self.assertEqual(tuple(Path(c[-1]) for c in calls), paths)
        for call in calls:
            self.assertIn('--preserve-metadata=identifier,entitlements', call)

    def test_owner_test_package_is_signed_notarized_and_marked(self):
        mac = FakeMac(self.app)
        record = self.sign(mac, True)
        self.assertIs(record['ownerTestBuild'], True)
        self.assertEqual(mac.signed[-1], self.app)
        devid.notarize_app(self.app, self.output, trusted_env(), self.root, mac, pin_file=self.pin, source_commit=SOURCE, owner_test=True)
        receipt = json.loads((self.output / 'build-receipt.json').read_text())
        self.assertIs(receipt['ownerTestBuild'], True)
        self.assertIs(receipt['updateCandidate'], False)
        self.assertIs(receipt['notarized'], True)
        self.assertEqual(receipt['archive'], 'ModelPlan-owner-test-arm64.zip')
        self.assertTrue((self.output / 'ModelPlan-owner-test-arm64.zip').is_file())
        self.assertFalse((self.output / 'ModelPlan-arm64.zip').exists())

    def test_r1393_6_an_owner_test_package_with_the_updater_is_never_an_update_candidate(self):
        """D625: the owner test package may carry the updater (gear lamp on a signed build) but never enters a feed."""
        key = base64.b64encode(bytes(range(32))).decode()
        key_file = self.root / 'sparkle-public-key.txt'; key_file.write_text(key + '\n')
        sparkle = self.app / 'Contents/Frameworks/Sparkle.framework/Versions/B'
        (sparkle / 'Updater.app/Contents/MacOS').mkdir(parents=True)
        for name, code in (('Sparkle', b'sparkle'), ('Autoupdate', b'autoupdate'), ('Updater.app/Contents/MacOS/Updater', b'updater')):
            (sparkle / name).write_bytes(MACHO + b'CODE:' + code + b'|SIG:adhoc')
        (sparkle.parent / 'Current').symlink_to('B'); (sparkle.parent.parent / 'Sparkle').symlink_to('Versions/Current/Sparkle')
        info_path = self.app / 'Contents/Info.plist'
        info = plistlib.loads(info_path.read_bytes())
        info.update(SUFeedURL=UpdaterBuild.FEED, SUPublicEDKey=key, CFBundleShortVersionString='1.0.0', CFBundleVersion='4321',
                    ModelPlanUpdateChannel='beta')
        info_path.write_bytes(plistlib.dumps(info))
        update = devid.update_configuration(UpdaterBuild.FEED, key_file=key_file)
        mac = FakeMac(self.app)
        devid.setup_keychain(trusted_env(), self.root, mac, fetch_ca=lambda: SYNTH_CA)
        record = devid.sign_app(self.app, trusted_env(), self.root, mac, pin_file=self.pin, update=update, owner_test=True)
        self.assertIs(record['ownerTestBuild'], True)
        self.assertEqual(record['updateFeedURL'], UpdaterBuild.FEED)
        with self.assertRaisesRegex(devid.StageError, 'update configuration'):
            devid.notarize_app(self.app, self.output, trusted_env(), self.root, mac, pin_file=self.pin, source_commit=SOURCE, update=None, owner_test=True)
        devid.notarize_app(self.app, self.output, trusted_env(), self.root, mac, pin_file=self.pin, source_commit=SOURCE, update=update, owner_test=True)
        receipt = json.loads((self.output / 'build-receipt.json').read_text())
        self.assertIs(receipt['ownerTestBuild'], True)
        self.assertIs(receipt['updateCandidate'], False)
        self.assertEqual(receipt['updateFeedURL'], UpdaterBuild.FEED)
        self.assertEqual(receipt['archive'], 'ModelPlan-owner-test-arm64.zip')

        version = json.loads((ROOT / devid.cli_pin.PIN).read_text())['version']
        self.assertEqual((receipt['cliOrigin'], receipt['cliVersion'], receipt['cliSourceCommit']),
                         ('source', version + '+owner.' + SOURCE[:12], SOURCE))
        self.assertNotIn('cliReleaseTag', receipt)
        publish = devid._load('publish', Path(__file__).with_name('update_publish.py'))
        # Even a receipt mistakenly marked as a candidate with the public archive name must be refused.
        receipt.update(updateCandidate=True, archive='ModelPlan-arm64.zip')
        (self.output / 'build-receipt.json').write_text(json.dumps(receipt))
        (self.output / 'ModelPlan-owner-test-arm64.zip').rename(self.output / receipt['archive'])
        with self.assertRaisesRegex(publish.PublishError, 'owner test build'):
            publish.receipt(self.output, receipt['version'], receipt['build'], UpdaterBuild.FEED, self.root / 'feed')

    def test_owner_test_package_without_the_owner_test_flag_is_refused(self):
        mac = FakeMac(self.app)
        with self.assertRaisesRegex(devid.StageError, 'owner test'):
            self.sign(mac, False)
        self.assertEqual(mac.signed, [])

    def test_release_package_with_the_owner_test_flag_is_refused(self):
        for change in ({'ModelPlanOwnerTestBuild': None}, {'ModelPlanCockpitEntryEnabled': False}, {'ModelPlanOwnerTestBuild': 'yes'}):
            with self.subTest(change=change):
                info_path = self.app / 'Contents/Info.plist'
                original = info_path.read_bytes()
                info = plistlib.loads(original)
                for key, value in change.items():
                    if value is None:
                        info.pop(key)
                    else:
                        info[key] = value
                info_path.write_bytes(plistlib.dumps(info))
                mac = FakeMac(self.app)
                with self.assertRaises(devid.StageError):
                    self.sign(mac, True)
                self.assertEqual(mac.signed, [])
                info_path.write_bytes(original)

    def test_notarizing_with_another_package_kind_than_signed_is_refused(self):
        mac = FakeMac(self.app); self.sign(mac, True)
        with self.assertRaises(devid.StageError):
            devid.notarize_app(self.app, self.output, trusted_env(), self.root, mac, pin_file=self.pin, source_commit=SOURCE, owner_test=False)
        self.assertFalse(any(c[:3] == ['xcrun', 'notarytool', 'submit'] for c in mac.calls))


class WorkflowShape(unittest.TestCase):
    """Text checks of the release workflow (no YAML parser on the macOS runner)."""
    @classmethod
    def setUpClass(cls):
        cls.workflow = (ROOT / '.github/workflows/macos-release.yml').read_text()

    def jobs(self):
        lines = self.workflow.split('\n'); start = lines.index('jobs:')
        blocks, name = {}, None
        for line in lines[start + 1:]:
            match = re.match(r'^  ([A-Za-z0-9_-]+):\s*$', line)
            if match:
                name = match.group(1); blocks[name] = []
            elif name:
                blocks[name].append(line)
        return {key: '\n'.join(value) for key, value in blocks.items()}

    def test_manual_dispatch_only(self):
        on = re.search(r'^on:\n((?:  .*\n|\n)*)', self.workflow, re.M).group(1)
        self.assertEqual(re.findall(r'^  ([a-z_]+):', on, re.M), ['workflow_dispatch'])
        for event in ('pull_request', 'merge_group', 'workflow_call', 'push:', 'schedule', 'workflow_run'):
            self.assertNotIn(event, on)

    def test_secrets_only_in_the_two_protected_jobs(self):
        jobs = self.jobs()
        holders = [name for name, text in jobs.items() if 'secrets.' in text]
        self.assertEqual(holders, ['sign', 'feed'])
        self.assertIn('\n    environment: macos-release\n', '\n' + jobs['sign'] + '\n')
        self.assertIn('\n    environment: macos-update\n', '\n' + jobs['feed'] + '\n')
        for name, text in jobs.items():
            if name not in ('sign', 'feed'):
                self.assertNotIn('environment:', text)
        # The Developer ID job never sees the update keys, and the feed job never sees a Developer ID or notary key.
        # D665, #4337: both hold the private repository's token, read only by the steps that write or take a private draft.
        self.assertEqual(set(re.findall(r'secrets\.([A-Z0-9_]+)', jobs['sign'])), set(devid.ALL_SECRETS) | {'OWNER_TEST_RELEASE_TOKEN'})
        self.assertEqual(set(re.findall(r'secrets\.([A-Z0-9_]+)', jobs['feed'])), {'SPARKLE_ED25519_PRIVATE_KEY', 'OWNER_TEST_RELEASE_TOKEN'})
        self.assertIn('needs: [candidate, build, sign]', jobs['feed'])
        self.assertIn('inputs.updater', re.search(r'^    if: (.*)$', jobs['feed'], re.M).group(1))
        self.assertIn('--draft', jobs['feed'])
        # CR-1796701374: nothing is uploaded to the update host by CI; the owner uploads the reviewed draft by hand.
        self.assertEqual(set(jobs), {'candidate', 'build', 'sign', 'feed'})
        self.assertNotIn('R2_', self.workflow)
        self.assertNotIn('secrets: inherit', self.workflow)
        self.assertNotIn('toJSON(secrets', self.workflow)
        self.assertNotIn('set -x', self.workflow)

    def test_every_job_is_gated_to_main_and_uses_its_hosted_runner(self):
        for name, text in self.jobs().items():
            with self.subTest(job=name):
                condition = re.search(r'^    if: (.*)$', text, re.M).group(1)
                for needle in ("github.repository == 'modelplan/modelplan'", "github.event_name == 'workflow_dispatch'",
                               "github.ref == 'refs/heads/main'"):
                    self.assertIn(needle, condition)
                runner = 'ubuntu-latest' if name == 'candidate' else r'macos-(?:\d+|latest)'
                self.assertRegex(text, rf'(?m)^    runs-on: {runner}$')
                self.assertNotIn('self-hosted', text)

    def test_3059_every_later_job_uses_the_accepted_commit(self):
        ref = '${{ needs.candidate.outputs.sha }}'
        for name, text in self.jobs().items():
            if name == 'candidate':
                continue
            with self.subTest(job=name):
                self.assertEqual(text.count('uses: actions/checkout@'), 1)
                self.assertEqual(re.findall(r'^          ref: (.*)$', text, re.M), [ref])
                self.assertNotIn('GITHUB_SHA', text)
                self.assertNotIn('github.sha', text)
        self.assertIn('--source-commit "$SOURCE_COMMIT"', self.jobs()['sign'])
        self.assertIn('modelplan/modelplan $SOURCE_COMMIT, run', self.jobs()['sign'])
        self.assertIn('--target "$SOURCE_COMMIT"', self.jobs()['feed'])

    def test_keychain_is_always_deleted_and_checkouts_hold_no_credentials(self):
        sign = self.jobs()['sign']
        cleanup = sign[sign.index('Delete the temporary keychain'):]
        self.assertIn('if: always()', cleanup.split('- name:')[0])
        self.assertIn('developer_id.py cleanup', cleanup.split('- name:')[0])
        self.assertEqual(self.workflow.count('uses: actions/checkout@'), self.workflow.count('persist-credentials: false'))

    def test_actions_are_pinned_and_no_tag_reaches_a_job(self):
        for line in self.workflow.splitlines():
            if 'uses:' in line and not line.strip().startswith('#'):
                self.assertRegex(line, r'uses: [\w.-]+/[\w.-]+@[0-9a-f]{40} # v\d+$')
        for name, text in self.jobs().items():
            condition = re.search(r'^    if: (.*)$', text, re.M).group(1)
            self.assertNotIn('refs/tags', condition, name)
            self.assertNotIn('startsWith(github.ref', condition, name)

    def test_owner_test_signing_uses_the_same_protected_job_and_stays_private(self):
        """D617: one owner_test input on the same main-only dispatch; signing still only in the macos-release job."""
        on = re.search(r'^on:\n((?:  .*\n|\n)*)', self.workflow, re.M).group(1)
        self.assertIn('      owner_test:\n', on)
        self.assertIn('        type: boolean\n', on[on.index('owner_test:'):])
        self.assertIn('        default: false\n', on[on.index('owner_test:'):])
        jobs = self.jobs()
        # #1393 adds the feed job (D531); it never runs for an owner test package (R1393-6, D625).
        self.assertEqual(set(jobs), {'candidate', 'build', 'sign', 'feed'})
        self.assertIn('--owner-test-parts', jobs['build'])
        self.assertIn('--owner-test', jobs['sign'])
        self.assertNotIn('owner-test', jobs['feed'])
        self.assertIn('&& inputs.updater && !inputs.owner_test }}', jobs['feed'])
        for publisher in ('wrangler', 'aws s3', 'R2_'):
            self.assertNotIn(publisher, self.workflow)

    def steps(self, job):
        """(name or uses, if, text) for each step of a job."""
        text = self.jobs()[job]
        out = []
        for chunk in re.split(r'\n      - ', '\n' + text.split('\n    steps:\n', 1)[1])[1:]:
            head = chunk.split('\n', 1)[0]
            condition = re.search(r'^        if: (.*)$', chunk, re.M)
            out.append((head, condition.group(1) if condition else '', chunk))
        return out

    def test_owner_test_package_is_delivered_only_as_a_private_draft_release(self):
        """macrevb-1594-2 + D665: Actions artifacts and releases of this public repository are readable beyond the owner;
        the signed owner test package goes only to a draft release of the private repository OWNER_TEST_RELEASE_REPO."""
        steps = self.steps('sign')
        self.assertEqual([s for s in steps if 'upload-artifact' in s[2]], [])  # #4337: no signed file is ever an artifact
        deliver = [s for s in steps if 'private draft release' in s[0]]
        self.assertEqual(len(deliver), 1)
        head, condition, body = deliver[0]
        self.assertEqual(condition, '${{ inputs.owner_test }}')
        self.assertIn('gh release create', body)
        self.assertIn('--draft', body)
        self.assertIn('-R "$OWNER_TEST_RELEASE_REPO"', body)
        self.assertIn('ModelPlan-owner-test-arm64.zip', body)
        self.assertIn('.private)" = true ]', body)
        self.assertIn('!= "$GITHUB_REPOSITORY"', body)
        self.assertEqual(re.findall(r'secrets\.([A-Z0-9_]+)', body), ['OWNER_TEST_RELEASE_TOKEN'])
        self.assertIn('          GH_TOKEN: ${{ secrets.OWNER_TEST_RELEASE_TOKEN }}\n', body)
        self.assertIn('          OWNER_TEST_RELEASE_REPO: ${{ vars.OWNER_TEST_RELEASE_REPO }}\n', body)
        # #4337: besides that step only the release candidate's delivery reads the token here, and one step of the feed job.
        holders = {job: [s[0] for s in self.steps(job) if 'secrets.OWNER_TEST_RELEASE_TOKEN' in s[2]] for job in ('sign', 'feed')}
        self.assertEqual(holders, {'sign': ['name: Deliver the signed release candidate to a private draft (owner only)', deliver[0][0]],
                                   'feed': ['name: Take exactly the proven candidate from the private draft']})
        self.assertEqual(self.workflow.count('secrets.OWNER_TEST_RELEASE_TOKEN'), 3)
        self.assertLess(steps.index(deliver[0]), next(i for i, s in enumerate(steps) if 'Delete the temporary keychain' in s[0]))
        self.assertIn('\n      contents: read\n', self.jobs()['sign'])
        self.assertNotIn('contents: write', self.jobs()['sign'])
        self.assertIn('\n      contents: read\n', self.jobs()['build'])
        self.assertIn('OWNER_TEST_RELEASE_TOKEN', devid.TOKENS)

    def test_4337_no_artifact_holds_a_signed_file(self):
        """Artifacts of a public repository are readable for every signed-in user: the build job uploads before any
        signature, and the feed job uploads the feeds, the digests and the receipt, never the archive."""
        paths = {}
        for job in self.jobs():
            for head, _, chunk in self.steps(job):
                if 'actions/upload-artifact@' in head:
                    block = chunk.split('          path: ', 1)[1].split('          if-no-files-found:', 1)[0]
                    paths.setdefault(job, []).extend(re.findall(r'runner\.temp \}\}/(\S+)', block))
        self.assertEqual(paths, {'build': ['unsigned/ModelPlan-owner-test-parts.zip', 'unsigned/ModelPlan-arm64-unsigned.zip'],
                                 'feed': ['update-artifact/appcast*.xml', 'update-artifact/SHA256SUMS', 'update-artifact/build-receipt.json']})

    def test_step_bodies_never_expand_a_possibly_empty_array(self):
        """macrevb-1594-1: the hosted runner's /bin/bash is 3.2, where an empty "${a[@]}" under set -u aborts."""
        for line in self.workflow.splitlines():
            self.assertNotRegex(line, r'\[@\]', line)

    def test_package_kind_flags_reach_every_command_for_both_inputs(self):
        """macrevb-1594-1 + D665: replay the four step bodies with stubbed commands for every owner_test x updater
        combination (bash 3.2 safe: no arrays); --update-feed-url reaches sign and notarize whenever the updater is on,
        for the owner test package too (gear lamp, D625); the feed job still never runs for it."""
        import subprocess
        bodies = []
        excluded = []
        validation_steps = [
            ('build', 'name: Check the version, channel and release notes'),
            ('sign', 'name: Require the accepted train proof to be the newest still'),
        ]
        for job in ('build', 'sign'):
            for head, _, chunk in self.steps(job):
                if 'OWNER_TEST: ' not in chunk or 'run: |' not in chunk:
                    continue
                body = chunk.split('run: |\n', 1)[1]
                # These checks use OWNER_TEST for release notes and walkthrough proof, respectively.
                if (job, head) in validation_steps:
                    self.assertNotRegex(body, r'package-neutral\.sh|distribution/|developer_id\.py', head)
                    excluded.append((job, head))
                    continue
                bodies.append((head, body))
        self.assertEqual(excluded, validation_steps)
        self.assertEqual(len(bodies), 4, [b[0] for b in bodies])
        for owner, updater, channel in [(o, u, c) for o in ('true', 'false') for u in ('true', 'false') for c in ('beta', 'stable')]:
            for head, body in bodies:
                script = '\n'.join(line[10:] for line in body.splitlines())
                stub = 'python3() { printf "%s\\n" "$*" >> "$LOG"; }\nbash() { printf "%s\\n" "$*" >> "$LOG"; }\n'
                with tempfile.TemporaryDirectory() as directory:
                    log = Path(directory) / 'log'
                    result = subprocess.run(['bash', '-c', stub + script], capture_output=True, text=True,
                                            env={'OWNER_TEST': owner, 'UPDATER': updater, 'CHANNEL': channel, 'LOG': str(log), 'RUNNER_TEMP': directory,
                                                 'SOURCE_COMMIT': SOURCE,
                                                 'MODELPLAN_UPDATE_FEED_URL': 'https://updates.modelplan.ai/macos/appcast.xml', 'PATH': os.environ['PATH']})
                    self.assertEqual(result.returncode, 0, (head, owner, result.stderr))
                    calls = log.read_text().splitlines()
                self.assertEqual(len(calls), 1, (head, owner, calls))
                call = calls[0]
                if 'check_cli_pin_consistency' in call:
                    self.assertEqual(f'--source-sha {SOURCE}' in call, owner == 'true', (head, owner, call))
                    self.assertEqual('--require-release-identity' in call, owner == 'false', (head, owner, call))
                else:
                    self.assertEqual('--owner-test' in call, owner == 'true', (head, owner, call))
                    # D770: the beta channel release package (and only it) opens the cockpit entry, in packaging and signing.
                    self.assertEqual('--beta-cockpit' in call, owner == 'false' and channel == 'beta', (head, owner, channel, call))
                if 'package-neutral.sh' in call:
                    # D665: the build job packages only the owner test parts; the sign job assembles the app.
                    self.assertEqual(call.endswith(' --owner-test-parts'), owner == 'true', (head, owner, call))
                if 'developer_id.py notarize' in call:
                    self.assertIn(f'--source-commit {SOURCE}', call)  # #3059
                if 'developer_id.py' in call:
                    self.assertEqual('--update-feed-url https://updates.modelplan.ai/macos/appcast.xml' in call,
                                     updater == 'true', (head, owner, updater, call))
                    self.assertNotIn('--update-feed-url  ', call)

    def test_owner_test_run_uploads_only_the_checked_parts(self):
        """D665 (sealed-owner-test, follow-up of rulings 1393b/1393c): Actions artifacts are public to signed-in readers, so
        an owner test run uploads exactly one artifact, the build job's parts (closed app + page), and only after
        owner_test_parts.py has checked them; sign and feed upload nothing for it, and no sealing key is wired."""
        jobs = self.jobs()
        for job in ('build', 'sign', 'feed'):
            job_off = '&& !inputs.owner_test }}' in re.search(r'^    if: (.*)$', jobs[job], re.M).group(1)
            for head, condition, chunk in self.steps(job):
                if 'actions/upload-artifact@' not in head or job_off or condition == '${{ !inputs.owner_test }}':
                    continue
                self.assertEqual((job, condition), ('build', '${{ inputs.owner_test }}'), (job, head))
                self.assertIn('          name: modelplan-macos-owner-test-parts\n', chunk)
                self.assertIn('ModelPlan-owner-test-parts.zip', chunk)
        build = self.steps('build')
        parts_uploads = [i for i, s in enumerate(build) if 'name: modelplan-macos-owner-test-parts' in s[2] and 'upload-artifact@' in s[0]]
        self.assertEqual(len(parts_uploads), 1)
        parts = [i for i, s in enumerate(build) if s[0].startswith('name: Check and archive the owner test parts')]
        self.assertEqual(len(parts), 1)
        self.assertLess(parts[0], parts_uploads[0])
        head, condition, body = build[parts[0]]
        self.assertEqual(condition, '${{ inputs.owner_test }}')
        self.assertNotIn('continue-on-error', body)
        self.assertLess(body.index('owner_test_parts.py check-parts'), body.index('ditto -c -k'))
        self.assertIn('owner_test_parts.py check-archive', body)
        self.assertIn('set -euo pipefail', body)
        self.assertTrue(re.search(r'^    if: (.*)$', jobs['feed'], re.M).group(1).endswith('&& !inputs.owner_test }}'))
        code = '\n'.join(l for l in self.workflow.splitlines() if not l.lstrip().startswith('#'))
        for gone in ('handoff.py', '.sealed', 'MACOS_OWNER_TEST_HANDOFF'):
            self.assertNotIn(gone, code)

    def test_owner_test_app_is_assembled_only_in_the_sign_job(self):
        """D665: the runnable owner test app (entry open) comes into being only in the protected sign job, from the parts
        whose digest the build job reported; the build job never packages it."""
        jobs = self.jobs()
        self.assertNotRegex(jobs['build'], r'--owner-test(?![-\w])')
        self.assertIn('--owner-test-parts', jobs['build'])
        for job in ('build', 'feed'):
            self.assertNotIn('owner_test_parts.py assemble', jobs[job])
        sign = self.steps('sign')
        assemble = [i for i, s in enumerate(sign) if 'owner_test_parts.py assemble' in s[2]]
        self.assertEqual(len(assemble), 1)
        head, condition, body = sign[assemble[0]]
        self.assertEqual(condition, '${{ inputs.owner_test }}')
        self.assertIn('EXPECTED: ${{ needs.build.outputs.parts_sha256 }}', body)
        self.assertLess(body.index('"$EXPECTED"'), body.index('check-archive'))
        self.assertLess(body.index('check-archive'), body.index('ditto -x -k'))
        self.assertNotIn('secrets.', body)
        keychain = next(i for i, s in enumerate(sign) if 'Import the Developer ID identity' in s[0])
        self.assertLess(assemble[0], keychain)
        self.assertIn('parts_sha256: ${{ steps.parts.outputs.sha256 }}', jobs['build'])
        download = [s for s in sign if 'download-artifact@' in s[0] and 'modelplan-macos-owner-test-parts' in s[2]]
        self.assertEqual([s[1] for s in download], ['${{ inputs.owner_test }}'])

    def test_d665_no_dependency_install_or_app_build_beside_a_secret(self):
        """npm ci (and the lockfile's code), SwiftPM, pip and go run only in the build job, which has no secret,
        no environment and no write permission."""
        install = re.compile(r'\b(?:npm|pnpm|yarn|bun)\s+(?:ci|install|i|add|exec|run)\b|\bnpx\b|package-neutral\.sh|'
                             r'\bswift\s+(?:build|test|run|package)\b|\bpip3?\s+install\b|-m\s+pip\b|\bgo\s+(?:run|build|get|install|mod)\b|'
                             r'actions/(?:setup-node|setup-go|cache)@')
        jobs = self.jobs()
        for name in ('sign', 'feed'):
            self.assertIsNone(install.search(jobs[name]), name)
        self.assertRegex(jobs['build'], r'package-neutral\.sh')
        self.assertNotIn('secrets.', jobs['build'])
        self.assertNotIn(': write', jobs['build'])
        self.assertNotIn('actions/cache@', self.workflow)

    def test_ad_hoc_ci_path_stays_secret_free(self):
        text = (ROOT / '.github/workflows/macos-distribution.yml').read_text()
        self.assertNotIn('secrets.', text)
        self.assertNotIn('environment:', text)
        self.assertNotIn('developer_id.py', text)
        self.assertIn("'signing': 'ad-hoc only, not Developer ID', 'notarized': False", text)


if __name__ == '__main__':
    unittest.main()
