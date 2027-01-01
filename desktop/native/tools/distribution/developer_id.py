#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Developer ID signing and notarization of the official release app (D594, Bundle ID per D550).

Runs only inside the macos-release environment job of .github/workflows/macos-release.yml, on a manual dispatch
from main only (macrevb-1550-1: a tag would choose the very workflow code that checks it). Stages, each a separate workflow step:

  keychain   import the Developer ID identity into a temporary keychain (the .p12 never stays on disk)
  sign       sign nested code inside-out, then the app, with hardened runtime and a secure timestamp; re-pin the
             credential helper to its signed bytes after proving its code is the approved helper's code
  notarize   notarytool (App Store Connect API key), staple, then codesign/stapler/spctl verification; write and
             verify the final archive before writing the build receipt
  cleanup    always: restore the keychain search list, delete the temporary keychain and every key file

Ported from CodexBar (.github/scripts/setup-signing.sh, Scripts/sign-and-notarize.sh, .github/workflows/release.yml)
and Sparkle's code-signing notes (no --deep; nested code signed before its container). Secret values are read from
the environment only, never printed, never passed to child processes except as the arguments Apple's tools need.
"""
import argparse
import base64
import binascii
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import plistlib
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[4]
CREDENTIAL_PIN_FILE = ROOT / 'desktop/native/credential-agent-artifact-pin.json'
# D531: the committed Sparkle EdDSA public key an updater build carries (SUPublicEDKey).
UPDATE_KEY_FILE = ROOT / 'desktop/native/update/sparkle-public-key.txt'
STATE = 'modelplan-developer-id'
APP_ID = 'ai.modelplan.app'
HELPER_ID = 'ai.modelplan.credential-agent'
HELPER = Path('Contents/Helpers/modelplan-credential-agent')
CLI = Path('Contents/Helpers/modelplan')
MANIFEST = Path('Contents/Resources/credential-agent.json')
SIGNING = ('MACOS_CERTIFICATE_P12_BASE64', 'MACOS_CERTIFICATE_PASSWORD', 'MACOS_TEAM_ID')
NOTARY = ('APPLE_NOTARY_KEY_P8_BASE64', 'APPLE_NOTARY_KEY_ID', 'APPLE_NOTARY_ISSUER_ID')
ALL_SECRETS = SIGNING + NOTARY
# OWNER_TEST_RELEASE_TOKEN (D665) is only in the delivery step's env; it is dropped here too in case a step ever holds it.
TOKENS = ('GH_TOKEN', 'GITHUB_TOKEN', 'ACTIONS_RUNTIME_TOKEN', 'ACTIONS_ID_TOKEN_REQUEST_TOKEN', 'OWNER_TEST_RELEASE_TOKEN')
WORKFLOW = 'modelplan/modelplan/.github/workflows/macos-release.yml'
RELEASE_REF = re.compile(r'refs/heads/main')
# Apple's Developer ID G2 intermediate (valid 2021-09-22 to 2031-09-17), pinned so the chain never depends on the image.
CA_URL = 'https://www.apple.com/certificateauthority/DeveloperIDG2CA.cer'
CA_SHA256 = 'f16cd3c54c7f83cea4bf1a3e6a0819c8aaa8e4a1528fd144715f350643d2df3a'
MACHO = {bytes.fromhex(v) for v in ('feedface', 'cefaedfe', 'feedfacf', 'cffaedfe', 'cafebabe', 'bebafeca', 'cafebabf', 'bfbafeca')}
CODE_BUNDLES = ('.framework', '.app', '.xpc', '.appex')
# Anything that looks like base64 or hex key material is scrubbed from tool output, whatever its source.
LONG_TOKEN = re.compile(r'[A-Za-z0-9+/_-]{32,}={0,2}')
P12_PASSWORD_ENV = 'MODELPLAN_P12_PASSIN'
RE_EXPORT_HINT = 're-export the certificate from Keychain Access as .p12'
UUID = re.compile(r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}')


def _load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
    return module


cli_pin = _load('developer_id_cli_pin', Path(__file__).with_name('check_cli_pin_consistency.py'))
release = _load('developer_id_release', Path(__file__).with_name('release.py'))
architectures = _load('developer_id_architectures', Path(__file__).with_name('check_app_architectures.py'))
agent = _load('developer_id_agent', ROOT / 'desktop/native/ModelPlanCredentialAgent/tools/check_embedded_agent.py')


class StageError(Exception):
    """A refusal whose text names settings, files and tools only, never a secret value."""


def authorize(env):
    """Only a manual dispatch of this workflow, in the canonical repository, from the protected main branch."""
    ref = env.get('GITHUB_REF', '')
    if (env.get('GITHUB_EVENT_NAME') != 'workflow_dispatch' or env.get('GITHUB_REPOSITORY') != 'modelplan/modelplan'
            or not RELEASE_REF.fullmatch(ref) or env.get('GITHUB_WORKFLOW_REF') != f'{WORKFLOW}@{ref}'):
        raise StageError('Developer ID signing runs only from a manual macos-release.yml dispatch on main')


def require(env, names):
    missing = [name for name in names if not env.get(name, '').strip()]
    if missing:
        raise StageError('Missing macos-release environment settings: ' + ', '.join(missing))
    return {name: env[name].strip() for name in names}


def validated(env, names):
    values = require(env, names)
    patterns = {'MACOS_TEAM_ID': r'[A-Z0-9]{10}', 'APPLE_NOTARY_KEY_ID': r'[A-Z0-9]{10}', 'APPLE_NOTARY_ISSUER_ID': UUID.pattern}
    for name, pattern in patterns.items():
        if name in values and not re.fullmatch(pattern, values[name]):
            raise StageError(f'{name} has an unexpected format')
    for name in ('MACOS_CERTIFICATE_P12_BASE64', 'APPLE_NOTARY_KEY_P8_BASE64'):
        if name in values:
            try:
                values[name] = base64.b64decode(values[name], validate=True)
            except (binascii.Error, ValueError):
                raise StageError(f'{name} is not valid base64') from None
            if not values[name]:
                raise StageError(f'{name} is empty')
    if 'APPLE_NOTARY_KEY_P8_BASE64' in values and not values['APPLE_NOTARY_KEY_P8_BASE64'].lstrip().startswith(b'-----BEGIN PRIVATE KEY-----'):
        raise StageError('APPLE_NOTARY_KEY_P8_BASE64 is not an App Store Connect .p8 key')
    return values


class Runner:
    """Runs Apple's tools with no release secret or GitHub token in their environment and redacted failure output."""

    def __init__(self, env=None):
        self.env = dict(os.environ if env is None else env)
        self.hidden = sorted({self.env[k].strip() for k in ALL_SECRETS if len(self.env.get(k, '').strip()) >= 4}, key=len, reverse=True)

    def hide(self, *values):
        """Also redact values made during a stage (such as the temporary keychain password)."""
        self.hidden = sorted(set(self.hidden) | {v for v in values if v and len(v) >= 4}, key=len, reverse=True)

    def redact(self, text):
        for value in self.hidden:
            text = text.replace(value, '***')
        return LONG_TOKEN.sub('***', text)

    def __call__(self, args, *, input=None, check=True, timeout=3600, env=None):
        args = [str(arg) for arg in args]
        child = {k: v for k, v in self.env.items() if k not in ALL_SECRETS and k not in TOKENS}
        child.update(env or {})
        result = subprocess.run(args, input=input, capture_output=True, text=True, env=child, timeout=timeout)
        if check and result.returncode:
            name = Path(args[0]).name
            # security names its failing subcommand and its own error text (stderr only: stdout may describe keychain
            # items), redacted; the text never carries a secret value (D-E diagnostics).
            if name == 'security' and len(args) > 1:
                name = f'security {args[1]}'
                detail = self.redact(result.stderr.strip())[-1000:]
            else:
                detail = self.redact((result.stdout + result.stderr).strip())[-4000:]
            raise StageError(f'{name} failed (exit {result.returncode})' + (f': {detail}' if detail else ''))
        return result


def sha256(path):
    with Path(path).open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def write_private(path, data):
    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, 'wb') as stream:
        stream.write(data)


def fetch_ca():
    try:
        return release.download(CA_URL, limit=65537, opener=urlopen)
    except release.DownloadError as error:
        raise StageError(str(error)) from None


def keychain_list(text):
    return [line.strip().strip('"') for line in text.splitlines() if line.strip()]


def one_identity(text, team):
    found = re.findall(r'^\s*\d+\)\s+([0-9A-F]{40})\s+"Developer ID Application: .+ \(([A-Z0-9]{10})\)"\s*$', text, re.M)
    if len(found) != 1 or found[0][1] != team:
        raise StageError('Expected exactly one valid Developer ID Application identity for MACOS_TEAM_ID in the certificate')
    return found[0][0]


def classify_pkcs12_error(text):
    """The class of an openssl pkcs12 failure, never its text."""
    low = text.lower()
    if 'mac verify' in low or 'mac verification' in low:
        return 'mac verify failure'
    if 'unsupported' in low or 'unknown pbe' in low or 'algorithm' in low or 'legacy' in low:
        return 'unsupported algorithm'
    if 'asn1' in low or 'not enough data' in low or 'wrong tag' in low or 'header too long' in low:
        return 'not a PKCS#12 file (asn1 error)'
    return 'other error'


def identity_count(run, keychain):
    """How many Developer ID Application identities the keychain lists, or None when it cannot be listed."""
    found = run(['security', 'find-identity', '-v', '-p', 'codesigning', keychain], check=False)
    return None if found.returncode else len(re.findall(r'"Developer ID Application: ', found.stdout))


def import_item(run, args, keychain):
    """One security import. "already exists" counts as done only when the keychain then lists exactly one Developer ID
    Application identity (the item came in with the earlier import); any other failure still fails."""
    try:
        run(args)
    except StageError as error:
        if 'already exists' in str(error).lower() and identity_count(run, keychain) == 1:
            return
        raise


def ca_present(run, keychain):
    """Whether the pinned intermediate is already in the keychain (the P12 usually carries its chain)."""
    found = run(['security', 'find-certificate', '-a', '-Z', keychain], check=False)
    return not found.returncode and CA_SHA256.upper() in found.stdout.upper()


def diagnose_keychain_failure(p12, password, keychain, run, imported=False):
    """Safe facts about why the identity import failed: whether the decoded P12 is non-empty and parses as PKCS#12
    (OK or FAIL and the error class only), whether its encryption is one macOS security cannot import, and how many
    Developer ID Application identities the temporary keychain lists (a count only). Never prints a value."""
    parts = []
    modern = False
    try:
        size = Path(p12).stat().st_size if Path(p12).is_file() else 0
        parts.append('decoded P12 ' + ('non-empty' if size else 'EMPTY'))
        if size:
            try:
                result = run(['openssl', 'pkcs12', '-info', '-nokeys', '-noout', '-passin', f'env:{P12_PASSWORD_ENV}', '-in', p12],
                             check=False, env={P12_PASSWORD_ENV: password})
                text = result.stdout + result.stderr
                modern = bool(re.search(r'PBES2|PBKDF2|AES-256-CBC', text))
                if result.returncode:
                    kind = classify_pkcs12_error(text)
                    parts.append(f'PKCS#12 parse FAIL ({kind})'
                                 + ('; informational only: this runner\'s openssl cannot read it, but security imported it' if imported else ''))
                    if kind == 'mac verify failure':
                        parts.append('the MACOS_CERTIFICATE_PASSWORD does not open this P12, or its MAC uses an unsupported algorithm')
                    modern = modern or kind == 'unsupported algorithm'
                else:
                    parts.append('PKCS#12 parse OK')
            except OSError:
                parts.append('PKCS#12 parse not checked (openssl unavailable)')
        if modern and not imported:
            parts.append('the P12 is encrypted with an algorithm macOS security cannot import (for example OpenSSL 3 '
                         f'AES-256-CBC/PBKDF2); {RE_EXPORT_HINT}')
        found = run(['security', 'find-identity', '-v', '-p', 'codesigning', keychain], check=False)
        parts.append('Developer ID Application identities in the temporary keychain: '
                     + (str(len(re.findall(r'"Developer ID Application: ', found.stdout))) if not found.returncode else 'not listable'))
    except Exception:
        parts.append('further diagnostics unavailable')
    return '; '.join(parts)


def setup_keychain(env, root, run, fetch_ca=fetch_ca):
    authorize(env)
    values = validated(env, SIGNING)
    state = Path(root) / STATE
    if state.exists():
        raise StageError('Signing state already exists; run the cleanup stage first')
    ca = fetch_ca()
    if hashlib.sha256(ca).hexdigest() != CA_SHA256:
        raise StageError('Apple Developer ID intermediate certificate does not match its pin')
    state.mkdir(mode=0o700); state.chmod(0o700)
    ca_path = state / 'DeveloperIDG2CA.cer'; ca_path.write_bytes(ca)
    keychain = state / 'signing.keychain-db'
    p12 = state / 'identity.p12'
    password = secrets.token_hex(32)
    # Recorded first, so cleanup can restore the search list even when a later step fails.
    imported = False
    original = keychain_list(run(['security', 'list-keychains', '-d', 'user']).stdout)
    (state / 'original-keychains.json').write_text(json.dumps(original) + '\n')
    if hasattr(run, 'hide'):
        run.hide(password)
    try:
        write_private(p12, values['MACOS_CERTIFICATE_P12_BASE64'])
        run(['security', 'create-keychain', '-p', password, keychain])
        run(['security', 'set-keychain-settings', '-lut', '21600', keychain])
        run(['security', 'unlock-keychain', '-p', password, keychain])
        import_item(run, ['security', 'import', p12, '-k', keychain, '-f', 'pkcs12', '-P', values['MACOS_CERTIFICATE_PASSWORD'],
                          '-T', '/usr/bin/codesign'], keychain)
        imported = True
        # The P12 normally already carries the intermediate; importing it again is what failed with "already exists".
        if not ca_present(run, keychain):
            import_item(run, ['security', 'import', ca_path, '-k', keychain, '-t', 'cert'], keychain)
        run(['security', 'set-key-partition-list', '-S', 'apple-tool:,apple:,codesign:', '-s', '-k', password, keychain])
        run(['security', 'list-keychains', '-d', 'user', '-s', keychain, *original])
        identity = one_identity(run(['security', 'find-identity', '-v', '-p', 'codesigning', keychain]).stdout,
                                values['MACOS_TEAM_ID'])
    except StageError as error:
        # The failing step is named by the runner; add safe facts while the P12 still exists.
        raise StageError(f'{error}; diagnostics: '
                         + diagnose_keychain_failure(p12, values['MACOS_CERTIFICATE_PASSWORD'], keychain, run, imported)) from None
    finally:
        p12.unlink(missing_ok=True)
    (state / 'identity.json').write_text(json.dumps({'sha1': identity, 'teamID': values['MACOS_TEAM_ID']}) + '\n')
    return identity


def cleanup(root, run):
    """Always-run step: put the search list back, delete the keychain and every file this flow wrote."""
    state = Path(root) / STATE
    if not state.exists():
        return 'nothing to remove'
    # Every operation runs even when an earlier one fails; any failure makes the step fail (macrevb-1550-3), naming only
    # the operation, never tool output.
    failed = []
    original = state / 'original-keychains.json'
    if original.is_file():
        try:
            if run(['security', 'list-keychains', '-d', 'user', '-s', *json.loads(original.read_text())], check=False).returncode:
                failed.append('restore the keychain search list')
        except (OSError, ValueError, StageError):
            failed.append('restore the keychain search list')
    keychain = state / 'signing.keychain-db'
    try:
        deleted = run(['security', 'delete-keychain', keychain], check=False).returncode == 0
    except (OSError, StageError):
        deleted = False
    # A keychain that was never created is not a failure; one that is still on disk after the delete is.
    if not deleted and keychain.exists():
        failed.append('delete the temporary keychain')
    shutil.rmtree(state, ignore_errors=True)
    if state.exists():
        failed.append('remove the temporary signing directory')
    if failed:
        raise StageError('Cleanup incomplete: could not ' + ', '.join(failed))
    return 'removed'


def is_macho(path):
    with path.open('rb') as stream:
        return stream.read(4) in MACHO


def check_app(app, owner_test=False, beta_cockpit=False):
    """The official ai.modelplan.app package of the kind the dispatch asked for: the release package (no owner test
    marker, D39/D-E) or, with owner_test (D617), the owner test package (marker and cockpit entry both set).

    D770: a release package's cockpit entry is what the dispatch asked for: open (beta_cockpit, the workflow's beta
    channel) only in a beta channel updater package, closed in every other one, so a stable package with the entry open
    is never signed."""
    info_path = app / 'Contents/Info.plist'
    if app.is_symlink() or not app.is_dir() or info_path.is_symlink() or not info_path.is_file():
        raise StageError('Release app bundle is missing or linked')
    info = plistlib.loads(info_path.read_bytes())
    if (info.get('CFBundleIdentifier') != APP_ID or info.get('ModelPlanEdition') != 'official'
            or info.get('CFBundleExecutable') != 'ModelPlan'):
        raise StageError('Only the official ai.modelplan.app package is signed')
    if owner_test:
        if info.get('ModelPlanOwnerTestBuild') is not True or info.get('ModelPlanCockpitEntryEnabled') is not True:
            raise StageError('The owner test signing path takes only the owner test package (D617)')
        if beta_cockpit:
            raise StageError('An owner test package is not a beta channel release package (D770)')
    elif 'ModelPlanOwnerTestBuild' in info:
        raise StageError('Only the release package is signed here; an owner test build needs the owner test input (D617)')
    else:
        entry = info.get('ModelPlanCockpitEntryEnabled')
        if type(entry) is not bool:
            raise StageError('The release package must state ModelPlanCockpitEntryEnabled (D39/D-E)')
        if entry is not bool(beta_cockpit):
            raise StageError('The release package cockpit entry is ' + ('open' if entry else 'closed') + '; this dispatch '
                             'expects it ' + ('open (beta channel, D770)' if beta_cockpit else 'closed (D39/D-E, D770)'))
        if entry and (info.get('ModelPlanUpdateChannel') != 'beta' or not info.get('SUFeedURL')):
            raise StageError('Only a beta channel updater package may open the cockpit entry; a stable package keeps it closed (D770)')
    return info


def cockpit_entry(info):
    """D770: what a receipt says about the cockpit entry of the package it describes."""
    return 'open' if info.get('ModelPlanCockpitEntryEnabled') is True else 'closed'


def approved_sha(pin_file):
    pin_file = Path(pin_file)
    if pin_file.is_symlink() or not pin_file.is_file() or pin_file.stat().st_size > 4096:
        raise StageError('Approved credential helper pin is missing or linked')
    pin = json.loads(pin_file.read_text())
    if not isinstance(pin, dict) or set(pin) != {'runID', 'artifactName', 'sha256'} or not re.fullmatch('[0-9a-f]{64}', str(pin['sha256'])):
        raise StageError('Invalid approved credential helper pin')
    return pin['sha256']


def nested_code(app, main):
    """Mach-O files deepest first, then code bundles deepest first; the main executable is sealed with the app."""
    def depth(path):
        return len(path.relative_to(app).parts)
    entries = [p for p in app.rglob('*') if not p.is_symlink()]
    files = sorted((p for p in entries if p.is_file() and p != main and is_macho(p)), key=lambda p: (-depth(p), str(p)))
    bundles = sorted((p for p in entries if p.is_dir() and p.suffix in CODE_BUNDLES), key=lambda p: (-depth(p), str(p)))
    return files + bundles


def unsigned_digest(path, run, workdir):
    """SHA-256 of the code with its signature removed: equal for the approved ad-hoc helper and its re-signed copy."""
    with tempfile.TemporaryDirectory(prefix='code-', dir=workdir) as directory:
        copy = Path(directory) / 'code'
        shutil.copyfile(path, copy)
        run(['codesign', '--remove-signature', copy])
        return sha256(copy)


def check_signature(path, team, run, identifier=None):
    result = run(['codesign', '-d', '--verbose=4', path])
    text = result.stdout + result.stderr
    lines = text.splitlines()
    if (f'TeamIdentifier={team}' not in lines
            or not any(re.fullmatch(rf'Authority=Developer ID Application: .+ \({team}\)', line) for line in lines)
            or not any(line.startswith('Timestamp=') for line in lines)
            or not re.search(r'^CodeDirectory .*flags=0x[0-9a-f]+\([^)]*\bruntime\b', text, re.M)
            or (identifier is not None and f'Identifier={identifier}' not in lines)):
        raise StageError(f'{path.name} is not signed with the team Developer ID, hardened runtime and a secure timestamp')


def check_entitlements(path, run):
    xml = run(['codesign', '-d', '--entitlements', '-', '--xml', path]).stdout.strip()
    if not xml:
        return
    try:
        entitlements = plistlib.loads(xml.encode())
    except Exception:
        raise StageError(f'{path.name} has unreadable entitlements') from None
    if entitlements.get('com.apple.security.get-task-allow'):
        raise StageError(f'{path.name} carries the get-task-allow debug entitlement; notarization would refuse it')


def read_manifest(app):
    try:
        return json.loads(agent.regular_member(app, MANIFEST).read_text())
    except (agent.CheckFailure, OSError, ValueError) as error:
        raise StageError(f'credential helper manifest: {error}') from None


def require_pair(app, manifest, expected):
    try:
        agent.require_expected_sha(manifest, expected)
        agent.check_pair(app, app, manifest)
    except (agent.CheckFailure, OSError, ValueError) as error:
        raise StageError(f'credential helper does not match its pin: {error}') from None


def update_configuration(feed, key_file=UPDATE_KEY_FILE):
    """None for a D5 build; (feed URL, public key) for an updater build, the key read from the reviewed repository file."""
    if feed is None:
        return None
    key_file = Path(key_file)
    if key_file.is_symlink() or not key_file.is_file():
        raise StageError('An updater build needs the committed desktop/native/update/sparkle-public-key.txt')
    return feed, key_file.read_text().strip()


def require_architectures(app, main, helper_sha, run, update=None):
    # update: None keeps D5 (no Sparkle, no feed); otherwise exactly this feed and key (check_app_architectures.py).
    try:
        architectures.validate(app, main, app / CLI, helper_sha, lambda path: run(['xcrun', 'lipo', '-archs', path]).stdout.split(),
                               update=update)
    except ValueError as error:
        raise StageError(f'bundle architecture check: {error}') from None


def sign_app(app, env, root, run, pin_file=CREDENTIAL_PIN_FILE, update=None, owner_test=False, beta_cockpit=False):
    authorize(env)
    team = validated(env, ('MACOS_TEAM_ID',))['MACOS_TEAM_ID']
    state = Path(root) / STATE
    identity_file = state / 'identity.json'
    if not identity_file.is_file():
        raise StageError('Run the keychain stage first')
    identity = json.loads(identity_file.read_text())
    if identity.get('teamID') != team:
        raise StageError('Keychain identity belongs to another team')
    keychain = state / 'signing.keychain-db'
    app = Path(app).resolve(strict=True)
    info = check_app(app, owner_test, beta_cockpit)
    main = app / 'Contents/MacOS' / info['CFBundleExecutable']
    helper = app / HELPER
    approved = approved_sha(pin_file)
    # Before any signature: the bundle carries exactly the approved helper bytes and only arm64 elsewhere.
    manifest = read_manifest(app)
    require_pair(app, manifest, approved)
    require_architectures(app, main, approved, run, update)
    code = nested_code(app, main)
    for path in code + [app]:
        check_entitlements(path, run)
    approved_copy = state / 'approved-credential-agent'
    shutil.copyfile(helper, approved_copy)
    approved_code = unsigned_digest(approved_copy, run, state)

    def codesign(path, identifier=None):
        args = ['codesign', '--force', '--sign', identity['sha1'], '--keychain', keychain, '--options', 'runtime', '--timestamp']
        args += ['--identifier', identifier, '--preserve-metadata=entitlements'] if identifier else ['--preserve-metadata=identifier,entitlements']
        run(args + [path])

    for path in code:
        codesign(path, HELPER_ID if path == helper else None)
    # Helper re-pin (helper-repin-tool): its bytes change when signed, so prove the code is unchanged, then record the
    # signed bytes in the bundle manifest before the app seal covers it.
    if unsigned_digest(helper, run, state) != approved_code:
        raise StageError('Signed credential helper code differs from the approved helper; nothing re-pinned')
    check_signature(helper, team, run, identifier=HELPER_ID)
    signed_helper = sha256(helper)
    repinned = dict(manifest, sha256=signed_helper, bytes=helper.stat().st_size)
    (app / MANIFEST).write_text(json.dumps(repinned, sort_keys=True) + '\n')
    # The bundled CLI was re-signed too: refresh both of its identity records before the outer seal.
    cli_sha = release.refresh_helper_identity(app)
    codesign(app)
    run(['codesign', '--verify', '--deep', '--strict', '--verbose=2', app])
    for path in code:
        check_signature(path, team, run, identifier=HELPER_ID if path == helper else None)
        check_entitlements(path, run)
    check_signature(app, team, run, identifier=APP_ID)
    check_entitlements(app, run)
    require_architectures(app, main, signed_helper, run, update)
    require_pair(app, repinned, signed_helper)
    record = {'teamID': team, 'cliSHA256': cli_sha, 'updateFeedURL': update[0] if update else None, 'ownerTestBuild': bool(owner_test),
              'cockpitEntry': cockpit_entry(info), 'updateChannel': info.get('ModelPlanUpdateChannel'),
              'credentialHelper': {'approvedSHA256': approved, 'signedSHA256': signed_helper,
                                   'unsignedContentSHA256': approved_code, 'identifier': HELPER_ID}}
    (state / 'signing-record.json').write_text(json.dumps(record, indent=2, sort_keys=True) + '\n')
    approved_copy.unlink()
    return record


NOTARY_STATES = ('Accepted', 'Invalid', 'Rejected', 'In Progress')


def notary_findings(text, redact):
    """Only the fields needed to fix a rejection (macrevb-1550-5): status, summary and each issue's path, message and
    severity, redacted and bounded. Nothing else from the log or the response is printed."""
    try:
        log = json.loads(text)
    except ValueError:
        return 'notary log: unreadable'
    if not isinstance(log, dict):
        return 'notary log: unreadable'
    lines = [f"notary status: {log.get('status') if log.get('status') in NOTARY_STATES else 'unexpected'}"]
    summary = log.get('statusSummary')
    if isinstance(summary, str):
        lines.append('summary: ' + summary[:300])
    for issue in (log.get('issues') or [])[:50]:
        if isinstance(issue, dict):
            fields = [str(issue.get(k, ''))[:300] for k in ('severity', 'path', 'message')]
            lines.append('issue: ' + ' | '.join(fields))
    return redact('\n'.join(lines))[:20000]


def verify_signed(app, record, team, run):
    """Nothing in the bundle changed since the sign stage, and its signatures still hold."""
    helper = app / HELPER
    if sha256(helper) != record['credentialHelper']['signedSHA256'] or sha256(app / CLI) != record['cliSHA256']:
        raise StageError('Signed helpers changed after the sign stage')
    require_pair(app, read_manifest(app), record['credentialHelper']['signedSHA256'])
    run(['codesign', '--verify', '--deep', '--strict', '--verbose=2', app])
    check_signature(app, team, run, identifier=APP_ID)
    check_signature(helper, team, run, identifier=HELPER_ID)


def notarize_app(app, output, env, root, run, pin_file=CREDENTIAL_PIN_FILE, update=None, owner_test=False, beta_cockpit=False,
                 *, source_commit):
    authorize(env)
    # #3059: the accepted commit may lie behind the head this run was dispatched at, so GITHUB_SHA does not name the source.
    if not re.fullmatch(r'[0-9a-f]{40}', source_commit or ''):
        raise StageError('--source-commit must be the full accepted commit SHA')
    values = validated(env, NOTARY + ('MACOS_TEAM_ID',))
    team = values['MACOS_TEAM_ID']
    state = Path(root) / STATE
    record_file = state / 'signing-record.json'
    if not record_file.is_file():
        raise StageError('Run the sign stage first')
    record = json.loads(record_file.read_text())
    if record.get('teamID') != team or record['credentialHelper']['approvedSHA256'] != approved_sha(pin_file):
        raise StageError('Signing record does not match this team or the approved helper pin')
    feed = update[0] if update else None
    if record.get('updateFeedURL') != feed:
        raise StageError('Signing record was made for another update configuration')
    if record.get('ownerTestBuild') is not bool(owner_test):
        raise StageError('Signing record was made for the other package kind (release or owner test)')
    app = Path(app).resolve(strict=True)
    info = check_app(app, owner_test, beta_cockpit)
    if record.get('cockpitEntry') != cockpit_entry(info) or record.get('updateChannel') != info.get('ModelPlanUpdateChannel'):
        raise StageError('Signing record was made for another cockpit entry or update channel (D770)')
    verify_signed(app, record, team, run)
    # The build job checked the helper's own version before signing. Never execute it beside signing secrets.
    version = cli_pin.app_version(source_commit)
    if owner_test:
        version = cli_pin.owner_version(json.loads((ROOT / cli_pin.PIN).read_text())['version'], source_commit)
    try:
        provenance = cli_pin.cli_provenance(info, source_commit, version)
    except ValueError as error:
        raise StageError(str(error)) from error
    require_architectures(app, app / 'Contents/MacOS' / info['CFBundleExecutable'], record['credentialHelper']['signedSHA256'], run, update)
    output = Path(output)
    if output.exists():
        raise StageError('Output directory already exists')
    work = state / 'notary'
    work.mkdir(mode=0o700)
    key = work / 'AuthKey.p8'
    notary = ['--key', key, '--key-id', values['APPLE_NOTARY_KEY_ID'], '--issuer', values['APPLE_NOTARY_ISSUER_ID']]
    try:
        write_private(key, values['APPLE_NOTARY_KEY_P8_BASE64'])
        upload = work / 'ModelPlan-notarize.zip'
        run(['ditto', '-c', '-k', '--sequesterRsrc', '--keepParent', app, upload])
        result = run(['xcrun', 'notarytool', 'submit', upload, *notary, '--wait', '--timeout', '45m',
                      '--output-format', 'json'], check=False)
        try:
            receipt = json.loads(result.stdout)
        except ValueError:
            receipt = {}
        request, status = str(receipt.get('id', '')), receipt.get('status')
        if status != 'Accepted' or not UUID.fullmatch(request):
            if UUID.fullmatch(request):
                log = state / 'notary-log.json'
                run(['xcrun', 'notarytool', 'log', request, *notary, log], check=False)
                if log.is_file():
                    print(notary_findings(log.read_text(), run.redact if hasattr(run, 'redact') else (lambda text: text)))
            shown = status if status in NOTARY_STATES else 'unexpected'
            raise StageError(f'Apple notarization did not accept the app (status {shown}); nothing archived')
    finally:
        key.unlink(missing_ok=True)
        shutil.rmtree(work, ignore_errors=True)
    run(['xcrun', 'stapler', 'staple', app])
    run(['xcrun', 'stapler', 'validate', app])
    verify_signed(app, record, team, run)
    gate = run(['spctl', '-a', '-vv', '-t', 'execute', app])
    if 'source=Notarized Developer ID' not in (gate.stdout + gate.stderr).splitlines():
        raise StageError('Gatekeeper did not accept the app as Notarized Developer ID')
    output.mkdir(parents=True)
    # D617: the owner test package has its own name so it can never be mistaken for, or fed as, a release archive.
    archive = output / ('ModelPlan-owner-test-arm64.zip' if owner_test else 'ModelPlan-arm64.zip')
    run(['ditto', '-c', '-k', '--sequesterRsrc', '--keepParent', app, archive])
    with tempfile.TemporaryDirectory(prefix='modelplan-final-zip-', dir=root) as extracted:
        run(['ditto', '-x', '-k', archive, extracted])
        extracted_app = Path(extracted) / app.name
        extracted_main = extracted_app / 'Contents/MacOS' / info['CFBundleExecutable']
        verify = ['codesign', '--verify', '--deep', '--strict', '--verbose=4']
        run(verify + [extracted_app])
        run(verify + [extracted_main])
        run(['spctl', '--assess', '--type', 'execute', extracted_app])
    build = {
        'edition': 'official', 'bundleIdentifier': APP_ID,
        'version': info.get('CFBundleShortVersionString'), 'build': info.get('CFBundleVersion'),
        'sourceCommit': source_commit, 'sourceRef': env.get('GITHUB_REF'), 'workflowRun': env.get('GITHUB_RUN_ID'),
        'signing': 'Developer ID Application', 'teamID': team, 'hardenedRuntime': True, 'secureTimestamp': True,
        'notarized': True, 'notaryRequestID': request, 'stapled': True, 'gatekeeper': 'accepted: Notarized Developer ID',
        # R1393-6 / D625: an owner test package may carry the updater (to show the gear lamp) but is never an update
        # candidate, so the feed job, which takes only updateCandidate receipts, never puts it in a feed.
        'minimumMacOS': '15.0', 'architectures': ['arm64'], 'intel': 'unsupported',
        'updateCandidate': update is not None and not owner_test, 'updateFeedURL': feed, 'ownerTestBuild': bool(owner_test),
        # D770: open only for an owner test package or a beta channel release package; update_publish.py refuses an open
        # entry on any feed but beta.
        'cockpitEntry': cockpit_entry(info), 'updateChannel': info.get('ModelPlanUpdateChannel'),
        'archive': archive.name, 'archiveSHA256': sha256(archive),
        **provenance,
        'cliSHA256': record['cliSHA256'], 'credentialHelper': record['credentialHelper'],
    }
    if not owner_test:
        build['cliSourceSHA256ByArchitecture'] = info['ModelPlanSourceHelperSHA256ByArchitecture']
    (output / 'build-receipt.json').write_text(json.dumps(build, indent=2) + '\n')
    (output / 'SHA256SUMS').write_text(f'{build["archiveSHA256"]}  {archive.name}\n')
    return build


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('stage', choices=('keychain', 'sign', 'notarize', 'cleanup'))
    parser.add_argument('--app', type=Path)
    parser.add_argument('--output', type=Path)
    parser.add_argument('--update-feed-url', help='D531: the SUFeedURL of an updater build (key: update/sparkle-public-key.txt)')
    parser.add_argument('--owner-test', action='store_true', help='D617: sign the owner test package (cockpit open), never published')
    parser.add_argument('--beta-cockpit', action='store_true',
                        help='D770: the beta channel release package, which opens the cockpit entry (stable keeps it closed)')
    parser.add_argument('--source-commit', help='#3059: the accepted main commit this package was built from (notarize)')
    args = parser.parse_args(argv)
    update = update_configuration(args.update_feed_url)
    env = dict(os.environ)
    root = Path(env.get('RUNNER_TEMP') or '')
    if not env.get('RUNNER_TEMP') or not root.is_dir():
        raise StageError('RUNNER_TEMP is required')
    run = Runner(env)
    if args.stage == 'cleanup':
        print('temporary signing state: ' + cleanup(root, run))
    elif args.stage == 'keychain':
        setup_keychain(env, root, run); print('Developer ID identity imported into a temporary keychain')
    elif args.stage == 'sign':
        if not args.app:
            parser.error('--app is required')
        record = sign_app(args.app, env, root, run, update=update, owner_test=args.owner_test, beta_cockpit=args.beta_cockpit)
        print(json.dumps({'signed': True, 'credentialHelper': record['credentialHelper'], 'cliSHA256': record['cliSHA256']}, indent=2))
    else:
        if not args.app or not args.output:
            parser.error('--app and --output are required')
        build = notarize_app(args.app, args.output, env, root, run, update=update, owner_test=args.owner_test,
                             beta_cockpit=args.beta_cockpit, source_commit=args.source_commit)
        print(json.dumps({k: build[k] for k in ('notarized', 'stapled', 'gatekeeper', 'notaryRequestID', 'archiveSHA256')}, indent=2))


if __name__ == '__main__':
    try:
        main()
    except StageError as error:
        raise SystemExit(f'Developer ID stage refused: {error}') from None
    except Exception as error:
        # Never print values, arguments or tool output from an unexpected failure.
        raise SystemExit(f'Developer ID stage failed: {type(error).__name__}') from None
