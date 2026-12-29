#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""macOS release plumbing: secret-backed signing and draft-only beta publication."""
import argparse
import base64
import hashlib
import html
import importlib.util
import json
import os
from pathlib import Path
import plistlib
import re
import secrets
import signal
import stat
import tarfile
import zipfile
import posixpath
import subprocess
import tempfile
import time
from http.client import HTTPException, IncompleteRead
from urllib.parse import quote, unquote, urlparse, urlsplit
from urllib.request import urlopen
from urllib.error import HTTPError, URLError
import xml.etree.ElementTree as ET

SIGNING = ('MACOS_CERTIFICATE_P12_BASE64', 'MACOS_CERTIFICATE_PASSWORD',
           'MACOS_SIGNING_IDENTITY', 'MACOS_TEAM_ID', 'MACOS_BUNDLE_ID',
           'MACOS_OFFICIAL_WORKFLOW_ID', 'CANDIDATE_RUN_ID', 'MACOS_FEED_URL')
NOTARY = ('APPLE_NOTARY_KEY_P8_BASE64', 'APPLE_NOTARY_KEY_ID', 'APPLE_NOTARY_ISSUER_ID')
SPARKLE = ('SPARKLE_ED25519_PRIVATE_KEY', 'SPARKLE_TOOLS_URL',
           'SPARKLE_TOOLS_SHA256', 'MACOS_UPDATE_URL')
ADHOC_BETA = SPARKLE + ('MACOS_BETA_FEED_URL', 'MACOS_RELEASE_NOTES_URL', 'MACOS_BUNDLE_ID',
                        'MACOS_OFFICIAL_WORKFLOW_ID', 'CANDIDATE_RUN_ID')
ROOT = Path(__file__).resolve().parents[4]
CREDENTIAL_PIN_FILE = ROOT / 'desktop/native/credential-agent-artifact-pin.json'
CREDENTIAL_HELPER = Path('Contents/Helpers/modelplan-credential-agent')
CREDENTIAL_MANIFEST = Path('Contents/Resources/credential-agent.json')
NS = 'http://www.andymatuschak.org/xml-namespaces/sparkle'
ET.register_namespace('sparkle', NS)


class ConfigurationError(ValueError):
    """Safe diagnostic containing setting names only, never their values."""


def require_beta_configuration(env):
    decision = release_plan(env)['adhoc_appcast']
    if not decision['requested_on_main']:
        raise ConfigurationError('Beta requires an explicit canonical-main workflow dispatch')
    if decision['missing']:
        raise ConfigurationError('Beta signing is disabled; configure required GitHub environment '
                                 'secret/settings: ' + ', '.join(decision['missing']))


def release_plan(env):
    trusted = (env.get('GITHUB_EVENT_NAME') == 'workflow_dispatch' and
               env.get('GITHUB_REF') == 'refs/heads/main' and
               env.get('GITHUB_REPOSITORY') == 'modelplan/modelplan')
    result = {}
    for stage, names in [('sign', SIGNING), ('notarize', SIGNING + NOTARY),
                         ('appcast', SIGNING + NOTARY + SPARKLE), ('adhoc_appcast', ADHOC_BETA)]:
        requested = env.get('ADHOC_BETA_REQUESTED' if stage == 'adhoc_appcast' else 'RELEASE_REQUESTED') == 'true'
        authorized = trusted and requested
        missing = [name for name in names if not env.get(name, '').strip()]
        result[stage] = {'ready': authorized and not missing, 'missing': missing,
                         'requested_on_main': authorized}
    return result


def https_url(value):
    url = urlparse(value)
    if url.scheme != 'https' or not url.hostname or url.username or url.password or url.fragment:
        raise ValueError('A credential-free HTTPS URL is required')
    return value


def beta_feed_url(env):
    beta = https_url(env['MACOS_BETA_FEED_URL'])
    official = env.get('MACOS_FEED_URL', '').strip()
    if official:
        def location(value):
            url = urlparse(https_url(value))
            # Query strings cannot turn the same hosted file into a separate channel.
            path = posixpath.normpath('/' + unquote(url.path).lstrip('/'))
            return url.hostname.lower(), url.port or 443, path
        if location(beta) == location(official):
            raise ValueError('Beta and notarized feeds must use separate files')
    return beta


def sha256(path):
    with Path(path).open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def refresh_helper_identity(app):
    """Refresh both consistency records after helper bytes change, before the App is sealed."""
    app = Path(app)
    helper = app / 'Contents/Helpers/modelplan'
    info_path = app / 'Contents/Info.plist'
    pin = app / 'Contents/Resources/modelplan.sha256'
    if any(path.is_symlink() for path in (helper, info_path, pin)):
        raise ValueError('Linked helper identity input')
    digest = sha256(helper)
    info = plistlib.loads(info_path.read_bytes())
    info['ModelPlanBundledHelperSHA256'] = digest
    info_path.write_bytes(plistlib.dumps(info))
    pin.write_text(digest + '\n')
    return digest


def run(*args, input=None):
    # Do not echo subprocess arguments/output: upstream key tools can echo bad input.
    env = {k: v for k, v in os.environ.items()
           if k not in SIGNING + NOTARY + SPARKLE + ADHOC_BETA and k not in ('GH_TOKEN', 'GITHUB_TOKEN')}
    result = subprocess.run(args, input=input, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env)
    if result.returncode:
        raise RuntimeError(f'{Path(args[0]).name} failed (output withheld; no credential diagnostics uploaded)')
    return result.stdout


class DownloadError(ValueError):
    """Only the original public endpoint and a safe failure category may reach stage logs."""

    def __init__(self, endpoint, status, code=None):
        super().__init__(f'{endpoint}: {status}')
        self.code = code


class _DownloadDeadline(Exception):
    pass


def _expire_download(signum, frame):
    raise _DownloadDeadline


def download(request, *, limit=None, read=None, timeout=60, opener=None):
    """Read a fresh response per attempt. Keep validation and all writes outside the retry loop."""
    url = request if isinstance(request, str) else request.full_url
    parts = urlsplit(url)
    endpoint = quote((parts.hostname or 'unknown') + (parts.path or '/'), safe='/%._-:[]')
    opener = opener or urlopen
    deadline = time.monotonic() + 120
    # These POSIX command-line stages run on the main thread. A socket timeout alone
    # resets on each read and cannot bound DNS, redirects or a slow trickle of bytes.
    if any(signal.getitimer(signal.ITIMER_REAL)):
        raise DownloadError(endpoint, 'another deadline is active')
    previous = signal.signal(signal.SIGALRM, _expire_download)
    try:
        signal.setitimer(signal.ITIMER_REAL, 120)
        for attempt in range(5):
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise _DownloadDeadline
            try:
                with opener(request, timeout=min(timeout, remaining)) as response:
                    result = read(response) if read else response.read(limit)
                    # A capped read can legitimately leave bytes for the caller's
                    # size check. A short read with bytes still owed is a disconnect.
                    if getattr(response, 'length', None) and (limit is None or len(result) < limit):
                        raise IncompleteRead(b'')
                if time.monotonic() >= deadline:
                    raise _DownloadDeadline
                return result
            except HTTPError as error:
                error.close()
                failure = DownloadError(endpoint, f'HTTP {error.code}', error.code)
                transient = error.code in (429, 500, 502, 503, 504)
            except (OSError, HTTPException) as error:
                reason = error.reason if isinstance(error, URLError) and isinstance(error.reason, Exception) else error
                transient = isinstance(reason, (TimeoutError, ConnectionError, IncompleteRead))
                failure = DownloadError(endpoint, f'read failed ({type(reason).__name__})')
            if not transient or attempt == 4:
                raise failure from None
            delay = 2 ** attempt
            if time.monotonic() + delay >= deadline:
                raise failure from None
            time.sleep(delay)
    except _DownloadDeadline:
        raise DownloadError(endpoint, 'download timed out after 120 seconds') from None
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        signal.signal(signal.SIGALRM, previous)


def fetch_cli(pin_path, output):
    pin = json.loads(Path(pin_path).read_text())
    version = pin['version']
    if not re.fullmatch(r'\d+\.\d+\.\d+', version):
        raise ValueError('Invalid pinned CLI release')
    expected_base = f'https://github.com/modelplan/modelplan/releases/download/v{version}'
    if pin['release'] != expected_base:
        raise ValueError('Unexpected CLI release source')
    output = Path(output)
    if output.exists() or output.is_symlink():
        raise FileExistsError(output)
    archives = {}
    lines = []
    for arch in ('arm64', 'amd64'):
        name = f'modelplan_darwin_{arch}.tar.gz'
        expected = pin['sha256'][f'darwin_{arch}']
        if not re.fullmatch('[0-9a-f]{64}', expected):
            raise ValueError('Invalid pinned CLI checksum')
        data = download(f'{expected_base}/{name}', limit=64 * 1024 * 1024 + 1)
        if len(data) > 64 * 1024 * 1024 or hashlib.sha256(data).hexdigest() != expected:
            raise ValueError('CLI download checksum/size mismatch')
        archives[name] = data
        lines.append(f'{expected}  {name}\n')
    # Publish the pair only after both downloads have passed their pins.
    output.mkdir(parents=True, exist_ok=False)
    for name, data in archives.items():
        (output / name).write_bytes(data)
    (output / 'checksums.txt').write_text(''.join(lines))


def check_archive(archive):
    with zipfile.ZipFile(archive) as bundle:
        entries = bundle.infolist()
        if not entries or len(entries) > 10000 or sum(x.file_size for x in entries) > 1024 ** 3:
            raise ValueError('Candidate archive exceeds size/entry limits')
        seen = set()
        for item in entries:
            path = item.filename
            if path in seen or path.startswith('/') or '..' in path.split('/') or '\\' in path:
                raise ValueError('Unsafe or duplicate archive path')
            seen.add(path)
            if not (path.startswith('ModelPlan.app/') or path.startswith('__MACOSX/')):
                raise ValueError('Only ModelPlan.app and archive metadata are permitted')
            if stat.S_ISLNK(item.external_attr >> 16):
                target = bundle.read(item).decode('utf-8')
                resolved = posixpath.normpath(posixpath.join(posixpath.dirname(path), target))
                if target.startswith('/') or not resolved.startswith('ModelPlan.app/'):
                    raise ValueError('External archive symlink')
        if 'ModelPlan.app/Contents/Info.plist' not in seen:
            raise ValueError('Missing app Info.plist')


def fetch_sparkle(output):
    env = os.environ; url = https_url(env['SPARKLE_TOOLS_URL'])
    if not re.fullmatch(r'https://github.com/sparkle-project/Sparkle/releases/download/[0-9]+\.[0-9]+\.[0-9]+/[^/?]+\.tar\.xz', url):
        raise ValueError('Use a reviewed, immutable Sparkle release tar.xz URL')
    expected = env['SPARKLE_TOOLS_SHA256']
    if not re.fullmatch('[0-9a-f]{64}', expected): raise ValueError('Missing tool archive SHA256')
    output = Path(output)
    if output.exists() or output.is_symlink():
        raise FileExistsError(output)
    with tempfile.TemporaryDirectory(prefix='modelplan-sparkle-', dir=env['RUNNER_TEMP']) as directory:
        archive = Path(directory) / 'tools.tar.xz'
        data = download(url, limit=128 * 1024 * 1024 + 1)
        if len(data) > 128 * 1024 * 1024 or hashlib.sha256(data).hexdigest() != expected:
            raise ValueError('Sparkle tool archive checksum/size mismatch')
        archive.write_bytes(data)
        with tarfile.open(archive) as package:
            members = [m for m in package.getmembers() if m.name.removeprefix('./') == 'bin/sign_update' and m.isfile()]
            if len(members) != 1 or members[0].size > 32 * 1024 * 1024:
                raise ValueError('Expected one reviewed standalone sign_update tool')
            data = package.extractfile(members[0]).read()
            output.mkdir(parents=True, exist_ok=False)
            tool = output / 'sign_update'; tool.write_bytes(data); tool.chmod(0o700)


def validate_candidate(app, source, bundle_id, team_id, *, feed=None):
    app = Path(app).resolve(strict=True)
    # All symlinks must resolve inside the candidate; frameworks may use internal links.
    for item in app.rglob('*'):
        if item.is_symlink() and not item.resolve(strict=True).is_relative_to(app):
            raise ValueError('Candidate contains an external symlink')
    resource = app / 'Contents/Resources'
    edition = json.loads((resource / 'build-edition.json').read_text())
    provenance = json.loads((resource / 'release-provenance.json').read_text())
    info = plistlib.loads((app / 'Contents/Info.plist').read_bytes())
    if edition.get('edition') != 'official' or provenance.get('sourceCommit') != source:
        raise ValueError('Candidate edition or exact source commit mismatch')
    if not re.fullmatch('[0-9a-f]{40}', source) or (team_id is not None and not re.fullmatch('[A-Z0-9]{10}', team_id)):
        raise ValueError('Invalid approved source/team')
    if info.get('CFBundleIdentifier') != bundle_id or not bundle_id:
        raise ValueError('Candidate bundle ID mismatch')
    if info.get('LSMinimumSystemVersion') not in ('15.0', '15.0.0'):
        raise ValueError('Candidate deployment floor mismatch')
    if not re.fullmatch(r'\d+(?:\.\d+){0,2}', info.get('CFBundleVersion', '')):
        raise ValueError('Invalid build version')
    for name in ('LICENSE.txt', 'CLI-THIRD-PARTY-NOTICES.md', 'VISUAL-LICENSE.md'):
        if not (resource / name).is_file():
            raise ValueError('Candidate license notice missing')
    helper = app / 'Contents/Helpers/modelplan'
    if sha256(helper) != (resource / 'modelplan.sha256').read_text().strip():
        raise ValueError('Candidate bundled CLI hash mismatch')
    check_bundle_architectures(app, app / 'Contents/MacOS' / info['CFBundleExecutable'])
    return info


def require_arm64(executable):
    # Exact architecture, including cardinality: do not accept universal or malformed output.
    if run('xcrun', 'lipo', '-archs', str(executable)).decode().split() != ['arm64']:
        raise ValueError('Candidate executable must contain exactly arm64')


def check_credential_pin(app):
    if CREDENTIAL_PIN_FILE.is_symlink() or not CREDENTIAL_PIN_FILE.is_file() or CREDENTIAL_PIN_FILE.stat().st_size > 4096:
        raise ValueError('Approved credential helper pin is missing or linked')
    approved = json.loads(CREDENTIAL_PIN_FILE.read_text())
    if not isinstance(approved, dict) or set(approved) != {'runID', 'artifactName', 'sha256'}:
        raise ValueError('Invalid approved credential helper pin')
    expected = approved.get('sha256')
    checker_path = ROOT / 'desktop/native/ModelPlanCredentialAgent/tools/check_embedded_agent.py'
    spec = importlib.util.spec_from_file_location('release_credential_checker', checker_path)
    checker = importlib.util.module_from_spec(spec); spec.loader.exec_module(checker)
    pin = json.loads(checker.regular_member(Path(app), CREDENTIAL_MANIFEST).read_text())
    if not expected:
        raise ValueError('Approved credential helper SHA is missing')
    checker.require_expected_sha(pin, expected)
    checker.check_pair(Path(app), Path(app), pin)


def check_bundle_architectures(app, main):
    # Exemption is permitted only for the exact independently approved helper bytes.
    check_credential_pin(app)
    approved = json.loads(CREDENTIAL_PIN_FILE.read_text())['sha256']
    path = ROOT / 'desktop/native/tools/distribution/check_app_architectures.py'
    spec = importlib.util.spec_from_file_location('release_architectures', path)
    module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
    module.validate(app, main, app / 'Contents/Helpers/modelplan', approved,
                    lambda executable: run('xcrun', 'lipo', '-archs', str(executable)).decode().split())


def sign_nested(app, codesign):
    pinned = app / CREDENTIAL_HELPER
    for path in sorted(app.rglob('*'), key=lambda p: len(p.parts), reverse=True):
        if path != pinned and path.is_file() and not path.is_symlink() and b'Mach-O' in run('file', '-b', str(path)):
            codesign(path)
    for path in sorted(app.rglob('*'), key=lambda p: len(p.parts), reverse=True):
        if not path.is_symlink() and path.suffix in ('.framework', '.app', '.xpc', '.appex'):
            codesign(path)


def sign(app):
    env = os.environ
    validate_candidate(app, env['GITHUB_SHA'], env['MACOS_BUNDLE_ID'], env['MACOS_TEAM_ID'])
    if not env['MACOS_SIGNING_IDENTITY'].startswith('Developer ID Application:'):
        raise ValueError('Only an approved Developer ID Application identity is supported')
    with tempfile.TemporaryDirectory(prefix='modelplan-sign-', dir=env['RUNNER_TEMP']) as directory:
        directory = Path(directory); directory.chmod(0o700)
        cert = directory / 'certificate.p12'
        cert.write_bytes(base64.b64decode(env['MACOS_CERTIFICATE_P12_BASE64'], validate=True)); cert.chmod(0o600)
        entitlements = directory / 'entitlements.plist'
        entitlements.write_bytes(plistlib.dumps({}))  # no sandbox/debug exceptions
        keychain = directory / 'signing.keychain-db'; password = secrets.token_urlsafe(32)
        try:
            run('security', 'create-keychain', '-p', password, str(keychain))
            run('security', 'unlock-keychain', '-p', password, str(keychain))
            run('security', 'import', str(cert), '-k', str(keychain), '-P', env['MACOS_CERTIFICATE_PASSWORD'], '-T', '/usr/bin/codesign')
            run('security', 'set-key-partition-list', '-S', 'apple-tool:,apple:,codesign:', '-s', '-k', password, str(keychain))
            app = Path(app)
            def codesign(path):
                run('codesign', '--force', '--sign', env['MACOS_SIGNING_IDENTITY'], '--keychain', str(keychain),
                    '--options', 'runtime', '--timestamp', '--entitlements', str(entitlements), str(path))
            sign_nested(app, codesign)
            refresh_helper_identity(app)
            codesign(app)
            run('codesign', '--verify', '--deep', '--strict', str(app))
            check_credential_pin(app)
            result = subprocess.run(['codesign', '-d', '--verbose=4', str(app)], capture_output=True, check=True)
            if f'TeamIdentifier={env["MACOS_TEAM_ID"]}' not in result.stderr.decode():
                raise ValueError('Signed team mismatch')
        finally:
            if keychain.exists():
                run('security', 'delete-keychain', str(keychain))


def notarize(app, output):
    env = os.environ; output = Path(output); output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='modelplan-notary-', dir=env['RUNNER_TEMP']) as directory:
        directory = Path(directory); directory.chmod(0o700)
        key = directory / 'notary.p8'; key.write_bytes(base64.b64decode(env['APPLE_NOTARY_KEY_P8_BASE64'], validate=True)); key.chmod(0o600)
        upload = directory / 'upload.zip'
        run('ditto', '-c', '-k', '--sequesterRsrc', '--keepParent', str(app), str(upload))
        receipt = json.loads(run('xcrun', 'notarytool', 'submit', str(upload), '--key', str(key),
            '--key-id', env['APPLE_NOTARY_KEY_ID'], '--issuer', env['APPLE_NOTARY_ISSUER_ID'],
            '--wait', '--timeout', '15m', '--output-format', 'json'))
        if receipt.get('status') != 'Accepted':
            raise ValueError('Notarization was not accepted; no update candidate produced')
        run('xcrun', 'stapler', 'staple', str(app)); run('xcrun', 'stapler', 'validate', str(app))
        run('codesign', '--verify', '--deep', '--strict', str(app)); check_credential_pin(app); run('spctl', '--assess', '--type', 'execute', str(app))
        (output / 'notary-receipt.json').write_text(json.dumps({'id': receipt['id'], 'status': 'Accepted'}) + '\n')
        run('ditto', '-c', '-k', '--sequesterRsrc', '--keepParent', str(app), str(output / 'ModelPlan-arm64.zip'))


def build_version(value):
    if not isinstance(value, str) or not re.fullmatch(r'[0-9]+(?:\.[0-9]+){0,2}', value):
        raise ValueError('Invalid numeric build version')
    parts = tuple(map(int, value.split('.')))
    return parts + (0,) * (3 - len(parts))


def previous_beta_items(previous, feed):
    if previous is None:
        return []
    root = ET.fromstring(previous)
    if root.tag != 'rss' or len(root.findall('channel')) != 1:
        raise ValueError('Invalid previous beta feed')
    channel = root.find('channel')
    if channel.findtext('link') != feed:
        raise ValueError('Previous beta feed URL mismatch')
    items = channel.findall('item'); versions = set()
    for item in items:
        if item.findtext(f'{{{NS}}}channel') != 'beta':
            raise ValueError('Non-beta item refused in beta feed')
        version = build_version(item.findtext(f'{{{NS}}}version'))
        if version in versions:
            raise ValueError('Duplicate beta build version')
        versions.add(version)
        enclosure = item.find('enclosure')
        if enclosure is None:
            raise ValueError('Previous beta enclosure missing')
        if len(base64.b64decode(enclosure.get(f'{{{NS}}}edSignature', ''), validate=True)) != 64:
            raise ValueError('Previous beta signature missing')
        https_url(enclosure.get('url', ''))
        https_url(item.findtext(f'{{{NS}}}releaseNotesLink', ''))
        if not re.fullmatch(r'[1-9][0-9]*', enclosure.get('length', '')):
            raise ValueError('Previous beta archive length invalid')
    return items


def fetch_beta_history(output, *, bootstrap=False):
    """Only a confirmed 404 may initialize a feed, with explicit first-release opt-in."""
    feed = beta_feed_url(os.environ)
    try:
        previous = download(feed, limit=4 * 1024 * 1024 + 1)
    except DownloadError as error:
        if error.code != 404 or not bootstrap:
            raise
        previous = None
    if previous is not None and len(previous) > 4 * 1024 * 1024:
        raise ValueError('Beta feed exceeds size limit')
    previous_beta_items(previous, feed)
    # An empty RSS is the explicit bootstrap receipt, so later stages always require a file.
    if previous is None:
        root = ET.Element('rss', version='2.0'); channel = ET.SubElement(root, 'channel')
        ET.SubElement(channel, 'link').text = feed
        previous = ET.tostring(root, encoding='utf-8', xml_declaration=True)
    Path(output).write_bytes(previous)


def appcast_bytes(info, archive, signature, download, feed, *, channel_name=None, release_notes=None,
                  previous=None):
    https_url(download); https_url(feed)
    if channel_name is not None and channel_name != 'beta':
        raise ValueError('Unsupported update channel')
    if channel_name == 'beta':
        https_url(release_notes)
    version = build_version(info['CFBundleVersion'])
    if previous is not None and channel_name != 'beta':
        raise ValueError('Beta history cannot enter the official feed')
    old_items = previous_beta_items(previous, feed)
    if any(build_version(item.findtext(f'{{{NS}}}version')) >= version for item in old_items):
        raise ValueError('Beta build version must increase beyond all published builds')
    if len(base64.b64decode(signature, validate=True)) != 64 or Path(archive).stat().st_size <= 0:
        raise ValueError('A real signature and nonempty archive are required')
    rss = ET.Element('rss', version='2.0'); channel = ET.SubElement(rss, 'channel')
    ET.SubElement(channel, 'title').text = 'ModelPlan macOS beta updates' if channel_name == 'beta' else 'ModelPlan official macOS updates'
    ET.SubElement(channel, 'link').text = feed
    item = ET.SubElement(channel, 'item')
    ET.SubElement(item, 'title').text = 'ModelPlan ' + info['CFBundleShortVersionString']
    ET.SubElement(item, f'{{{NS}}}version').text = info['CFBundleVersion']
    ET.SubElement(item, f'{{{NS}}}shortVersionString').text = info['CFBundleShortVersionString']
    ET.SubElement(item, f'{{{NS}}}minimumSystemVersion').text = '15.0.0'
    if channel_name == 'beta':
        ET.SubElement(item, f'{{{NS}}}channel').text = 'beta'
        ET.SubElement(item, f'{{{NS}}}releaseNotesLink').text = release_notes
    ET.SubElement(item, 'description').text = 'Apple silicon macOS 15+ binary.'
    ET.SubElement(item, 'enclosure', {'url': download, f'{{{NS}}}edSignature': signature,
        'length': str(Path(archive).stat().st_size), 'type': 'application/octet-stream'})
    for old in sorted(old_items, key=lambda item: build_version(item.findtext(f'{{{NS}}}version')), reverse=True):
        channel.append(old)
    return ET.tostring(rss, encoding='utf-8', xml_declaration=True)


def sign_archive(info, archive, tool):
    env = os.environ
    key = env['SPARKLE_ED25519_PRIVATE_KEY'].strip().encode() + b'\n'
    signature = run(str(tool), '--ed-key-file', '-', '-p', str(archive), input=key).decode().strip()
    run(str(tool), '--ed-key-file', '-', '--verify', str(archive), signature, input=key)
    # Verify independently against the public key actually embedded in the candidate.
    verifier = '''import CryptoKit
import Foundation
let args = CommandLine.arguments
let key = try Curve25519.Signing.PublicKey(rawRepresentation: Data(base64Encoded: args[1])!)
let signature = Data(base64Encoded: args[2])!
let archive = try Data(contentsOf: URL(fileURLWithPath: args[3]), options: .mappedIfSafe)
if !key.isValidSignature(signature, for: archive) { exit(1) }
'''
    with tempfile.TemporaryDirectory(prefix='modelplan-verify-', dir=env['RUNNER_TEMP']) as directory:
        source = Path(directory) / 'verify.swift'; source.write_text(verifier)
        run('swift', '-module-cache-path', str(Path(directory) / 'module-cache'), str(source),
            info['SUPublicEDKey'], signature, str(archive))
    return signature


def appcast(app, output, tool):
    env = os.environ; output = Path(output); archive = output / 'ModelPlan-arm64.zip'
    if env.get('MACOS_BETA_FEED_URL', '').strip():
        beta_feed_url(env)
    info = plistlib.loads((Path(app) / 'Contents/Info.plist').read_bytes())
    check_credential_pin(app)
    signature = sign_archive(info, archive, tool)
    (output / 'appcast.xml').write_bytes(appcast_bytes(info, archive, signature, env['MACOS_UPDATE_URL'], env['MACOS_FEED_URL']))
    (output / 'SHA256SUMS').write_text(f'{sha256(archive)}  {archive.name}\n')


def configure_beta_zai(app, *, source_root=None, zaiMarkEnabled=True):
    """Install the checked-in mark only for an explicitly enabled beta package."""
    if not isinstance(zaiMarkEnabled, bool):
        raise ValueError('Invalid beta mark switch')
    app = Path(app)
    source_root = ROOT if source_root is None else Path(source_root)
    resources = app / 'Contents/Resources'
    bundle = resources / 'ModelPlanDockResources_ModelPlanDockResources.bundle'
    info_path = app / 'Contents/Info.plist'
    notice = resources / 'THIRD-PARTY-TRADEMARKS.md'
    for path in (app, app / 'Contents', resources, bundle):
        if path.is_symlink() or not path.is_dir():
            raise ValueError('Missing or linked beta resource directory')
    for path in (info_path, notice):
        if path.is_symlink() or not path.is_file():
            raise ValueError('Missing or linked beta metadata or trademark notice')
    candidates = [bundle / 'Resources/manifest.json', bundle / 'Contents/Resources/Resources/manifest.json',
                  bundle / 'Contents/Resources/manifest.json', bundle / 'manifest.json']
    manifests = [p for p in candidates if p.is_file()]
    if len(manifests) != 1:
        raise ValueError('Expected one beta resource manifest')
    manifest = manifests[0]
    for parent in (manifest, *manifest.relative_to(bundle).parents):
        path = parent if parent == manifest else bundle / parent
        if path.is_symlink(): raise ValueError('Linked beta resource path')
    root = manifest.parent
    destination = root / 'Marks/zai-white.svg'
    if (root / 'Marks').is_symlink() or not (root / 'Marks').is_dir() or destination.exists() or destination.is_symlink():
        raise ValueError('Missing or nonempty beta mark destination')
    source_resources = source_root / 'desktop/third-party/dock-resources/Resources'
    source_manifest = source_resources / 'manifest.json'
    source = source_resources / 'Marks/zai-white.svg'
    if source.is_symlink() or source_manifest.is_symlink() or not source.is_file() or not source_manifest.is_file():
        raise ValueError('Missing or linked beta source')
    if manifest.stat().st_size > 65536 or source_manifest.stat().st_size > 65536:
        raise ValueError('Beta resource manifest too large')
    raw = manifest.read_bytes()
    if source_manifest.read_bytes() != raw:
        raise ValueError('Beta resource manifest mismatch')
    value = json.loads(raw)
    record = value.get('files', {}).get('logo-zai-white', {})
    if (value.get('schemaVersion') != 1 or record.get('betaOnly') is not True or
            record.get('path') != 'Marks/zai-white.svg' or
            not re.fullmatch(r'[0-9a-f]{64}', str(record.get('sha256', ''))) or
            not isinstance(record.get('bytes'), int) or isinstance(record.get('bytes'), bool) or
            not 0 < record['bytes'] <= 1_048_576):
        raise ValueError('Invalid beta mark manifest')
    data = source.read_bytes()
    if len(data) != record['bytes'] or hashlib.sha256(data).hexdigest() != record['sha256']:
        raise ValueError('Beta mark hash mismatch')
    attribution = value.get('files', {}).get('notice-vendors', {})
    sources = root / 'Marks/SOURCES.md'
    if (attribution.get('path') != 'Marks/SOURCES.md' or sources.is_symlink() or not sources.is_file() or
            not isinstance(attribution.get('bytes'), int) or isinstance(attribution.get('bytes'), bool) or
            not 0 < attribution['bytes'] <= 1_048_576 or
            not re.fullmatch(r'[0-9a-f]{64}', str(attribution.get('sha256', '')))):
        raise ValueError('Missing or invalid vendor attribution')
    attribution_bytes = sources.read_bytes()
    if len(attribution_bytes) != attribution['bytes'] or hashlib.sha256(attribution_bytes).hexdigest() != attribution['sha256']:
        raise ValueError('Vendor attribution hash mismatch')
    info = plistlib.loads(info_path.read_bytes())
    if not isinstance(info, dict) or ('zaiMarkEnabled' in info and not isinstance(info['zaiMarkEnabled'], bool)):
        raise ValueError('Invalid beta mark configuration')
    if zaiMarkEnabled:
        with destination.open('xb') as output: output.write(data)
    info['zaiMarkEnabled'] = zaiMarkEnabled
    info_path.write_bytes(plistlib.dumps(info, sort_keys=False))
    return (destination, record['sha256'], sources, attribution['sha256']) if zaiMarkEnabled else None


def verify_beta_zai(app, proof):
    if proof is None:
        raise ValueError('Missing beta mark proof')
    mark, expected_mark, sources, expected_sources = proof
    for path, expected in ((mark, expected_mark), (sources, expected_sources)):
        if path.is_symlink() or not path.is_file() or sha256(path) != expected:
            raise ValueError('Beta mark or attribution changed after signing')
    info = plistlib.loads((Path(app) / 'Contents/Info.plist').read_bytes())
    if info.get('zaiMarkEnabled') is not True:
        raise ValueError('Beta mark switch changed after signing')


def adhoc_appcast(app, output, tool, *, previous=None):
    env = os.environ
    require_beta_configuration(env)
    feed = beta_feed_url(env)
    https_url(env['MACOS_UPDATE_URL']); https_url(env['MACOS_RELEASE_NOTES_URL'])
    # Team identity is only optional here; the Developer ID path still supplies and validates it.
    info = validate_candidate(app, env['GITHUB_SHA'], env['MACOS_BUNDLE_ID'], None, feed=feed)
    app = Path(app)
    output = Path(output); output.mkdir(parents=True, exist_ok=False)
    beta_mark_proof = configure_beta_zai(app)
    info = plistlib.loads((app / 'Contents/Info.plist').read_bytes())
    sign_nested(app, lambda path: run('codesign', '--force', '--sign', '-', str(path)))
    # The CLI helper may be re-signed; update its own integrity record before the outer seal.
    refresh_helper_identity(app)
    run('codesign', '--force', '--sign', '-', str(app))
    run('codesign', '--verify', '--deep', '--strict', str(app))
    check_credential_pin(app)
    verify_beta_zai(app, beta_mark_proof)
    archive = output / 'ModelPlan-beta-arm64.zip'
    run('ditto', '-c', '-k', '--sequesterRsrc', '--keepParent', str(app), str(archive))
    signature = sign_archive(info, archive, tool)
    appcast = output / 'appcast-beta.xml'
    appcast.write_bytes(appcast_bytes(info, archive, signature, env['MACOS_UPDATE_URL'], feed,
                                    channel_name='beta', release_notes=env['MACOS_RELEASE_NOTES_URL'],
                                    previous=previous))
    notes = ('# ModelPlan ' + info['CFBundleShortVersionString'] + ' (ad-hoc beta)\n\n'
             'Build: ' + info['CFBundleVersion'] + '\n\nSource commit: ' + env['GITHUB_SHA'] + '\n\n'
             'Apple silicon macOS 15+ build.\n\n'
             'This beta is ad-hoc signed and is not notarized. Gatekeeper may block first open; '
             'after trying to open the app, use System Settings → Privacy & Security → Open Anyway '
             'and confirm the first-open prompt if you trust this release.\n\n'
             'Accessibility and Screen Recording (TCC) grants may need re-granting after updates.\n\n'
             'Updates use the separate beta feed and Sparkle EdDSA signatures.\n')
    markdown = output / 'RELEASE_NOTES.md'; markdown.write_text(notes)
    rendered = output / 'release-notes.html'
    rendered.write_text('<!doctype html><meta charset="utf-8"><title>ModelPlan beta</title><pre>' +
                        html.escape(notes) + '</pre>\n')
    (output / 'SHA256SUMS').write_text(''.join(f'{sha256(path)}  {path.name}\n'
                                             for path in (archive, appcast, markdown, rendered)))
    (output / 'draft-release.json').write_text(json.dumps({
        'tag_name': 'macos-beta-' + info['CFBundleVersion'],
        'target_commitish': env['GITHUB_SHA'],
        'name': 'ModelPlan ' + info['CFBundleShortVersionString'] + ' (ad-hoc beta)',
        'draft': True, 'prerelease': True,
        'body': notes
    }, indent=2) + '\n')


def publish_beta(output):
    """Create a new draft prerelease only; never edit an existing release or live feed."""
    env = os.environ
    if (env.get('GITHUB_EVENT_NAME') != 'workflow_dispatch' or
            env.get('GITHUB_REF') != 'refs/heads/main' or
            env.get('GITHUB_REPOSITORY') != 'modelplan/modelplan'):
        raise ConfigurationError('Draft publication requires canonical-main workflow dispatch')
    output = Path(output)
    metadata = json.loads((output / 'draft-release.json').read_text())
    if (metadata.get('draft') is not True or metadata.get('prerelease') is not True or
            metadata.get('target_commitish') != env['GITHUB_SHA'] or
            not re.fullmatch(r'[0-9a-f]{40}', env['GITHUB_SHA'])):
        raise ValueError('Only an exact-commit draft prerelease is allowed')
    feed = ET.parse(output / 'appcast-beta.xml')
    items = previous_beta_items(ET.tostring(feed.getroot()), feed.findtext('channel/link'))
    version = items[0].findtext(f'{{{NS}}}version')
    if metadata.get('tag_name') != 'macos-beta-' + version:
        raise ValueError('Beta release tag does not match appcast version')
    release_url = 'https://github.com/modelplan/modelplan/releases/download/' + metadata['tag_name']
    if (items[0].find('enclosure').get('url') != release_url + '/ModelPlan-beta-arm64.zip' or
            items[0].findtext(f'{{{NS}}}releaseNotesLink') != release_url + '/release-notes.html'):
        raise ValueError('Beta appcast URLs must match the draft release assets')
    names = ('ModelPlan-beta-arm64.zip', 'appcast-beta.xml', 'RELEASE_NOTES.md', 'release-notes.html')
    expected = ''.join(f'{sha256(output / name)}  {name}\n' for name in names)
    if (output / 'SHA256SUMS').read_text() != expected:
        raise ValueError('Beta payload checksum mismatch')
    # The publishing step receives only GITHUB_TOKEN, never signing secrets.
    command_env = {k: v for k, v in env.items() if k not in SIGNING + NOTARY + SPARKLE + ADHOC_BETA}
    # --target is ignored for existing tags. Refuse them instead of attaching this
    # exact-source payload to a tag that could name another commit.
    tag = subprocess.run(['gh', 'api', '--include', '--method', 'GET',
                          'repos/modelplan/modelplan/git/ref/tags/' + metadata['tag_name']],
                         stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=command_env)
    if tag.returncode == 0:
        raise ValueError('Beta tag already exists; inspect it before retrying')
    status = (tag.stdout or b'').splitlines()
    if not status or len(status[0].split()) < 2 or status[0].split()[1] != b'404':
        raise RuntimeError('Cannot confirm that the beta tag is unused; no release created')
    result = subprocess.run(['gh', 'release', 'create', metadata['tag_name'],
                             *(str(output / name) for name in (*names, 'SHA256SUMS', 'draft-release.json')),
                             '--repo', 'modelplan/modelplan', '--target', env['GITHUB_SHA'],
                             '--title', metadata['name'], '--notes-file', str(output / 'RELEASE_NOTES.md'),
                             '--draft', '--prerelease', '--latest=false'],
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=command_env)
    if result.returncode:
        raise RuntimeError('Draft prerelease creation failed; existing releases are never overwritten')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('stage', choices=('plan', 'fetch-cli', 'fetch-sparkle', 'fetch-beta-history', 'publish-beta',
                                        'check-archive', 'sign', 'notarize', 'appcast', 'adhoc_appcast'))
    parser.add_argument('--archive'); parser.add_argument('--app'); parser.add_argument('--output'); parser.add_argument('--pin'); parser.add_argument('--tool')
    parser.add_argument('--previous-appcast')
    parser.add_argument('--bootstrap', action='store_true')
    args = parser.parse_args()
    if args.stage == 'plan':
        plan = release_plan(os.environ); print(json.dumps(plan, indent=2))
        with open(os.environ['GITHUB_OUTPUT'], 'a') as output:
            for stage, decision in plan.items(): output.write(f'{stage}={str(decision["ready"]).lower()}\n')
        if os.environ.get('ADHOC_BETA_REQUESTED') == 'true':
            require_beta_configuration(os.environ)
    elif args.stage == 'fetch-cli': fetch_cli(args.pin, args.output)
    elif args.stage == 'fetch-sparkle': fetch_sparkle(args.output)
    elif args.stage == 'check-archive': check_archive(args.archive)
    elif args.stage == 'fetch-beta-history': fetch_beta_history(args.output, bootstrap=args.bootstrap)
    elif args.stage == 'publish-beta': publish_beta(args.output)
    else:
        if not release_plan(os.environ)[args.stage]['ready']:
            raise ValueError('Release stage is not authorized/configured')
        if args.stage == 'sign': sign(args.app)
        elif args.stage == 'notarize': notarize(args.app, args.output)
        elif args.stage == 'appcast': appcast(args.app, args.output, args.tool)
        else:
            if not args.previous_appcast:
                raise ConfigurationError('Beta generation requires --previous-appcast (fetch-beta-history first)')
            adhoc_appcast(args.app, args.output, args.tool, previous=Path(args.previous_appcast).read_bytes())


if __name__ == '__main__':
    try: main()
    except (ConfigurationError, DownloadError) as error:
        raise SystemExit(str(error)) from None
    except Exception as error:
        # Never include key-tool stdout, environment values or command arguments in errors.
        raise SystemExit(f'Release stage failed: {type(error).__name__}; inspect the nonsecret stage configuration.') from None
