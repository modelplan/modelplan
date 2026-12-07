#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Hand a notarized build to the update feed and, on request, to the update host (D531, D594).

Runs only in the feed job of .github/workflows/macos-release.yml (environment macos-update). Two stages:

  receipt  check the sign job's build receipt (Developer ID, notarized, stapled, this version and build, this feed)
           and copy the archive under its never-reused feed name ModelPlan-<version>-<build>-arm64.zip
  upload   put the archive, then appcast.xml, into the R2 bucket through its S3 API (archive first, so the feed
           never names a missing file; an existing archive is never replaced), then read both back from the public
           host and compare bytes

The R2 key is read from the environment and handed to curl on stdin (a config file), never on argv or disk.
Cache rules follow the update-host request: the appcast is served with max-age=300, archives are immutable.
"""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time
from urllib.parse import urlsplit

APP_ID = 'ai.modelplan.app'
BUCKET = 'modelplan-updates'
PREFIX = 'macos/'
R2 = ('R2_UPDATES_ACCOUNT_ID', 'R2_UPDATES_ACCESS_KEY_ID', 'R2_UPDATES_SECRET_ACCESS_KEY')
ARCHIVE_NAME = re.compile(r'ModelPlan-[0-9]+\.[0-9]+\.[0-9]+(?:-(?:beta|rc)\.[0-9]+)?-[0-9]+-arm64\.zip')
APPCAST_HEADERS = ('Content-Type: application/xml', 'Cache-Control: public, max-age=300')
ARCHIVE_HEADERS = ('Content-Type: application/zip', 'Cache-Control: public, max-age=31536000, immutable')


class PublishError(Exception):
    """A refusal whose text names files, URLs and settings only, never a secret value."""


def sha256(path):
    digest = hashlib.sha256()
    with open(path, 'rb') as handle:
        for block in iter(lambda: handle.read(1 << 20), b''):
            digest.update(block)
    return digest.hexdigest()


def _release():
    spec = importlib.util.spec_from_file_location('update_publish_release', Path(__file__).with_name('release.py'))
    module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
    return module


def receipt(artifact, version, build, feed, output, check_archive=None):
    artifact, output = Path(artifact), Path(output)
    archive = artifact / 'ModelPlan-arm64.zip'
    receipt_file = artifact / 'build-receipt.json'
    for path in (archive, receipt_file):
        if path.is_symlink() or not path.is_file():
            raise PublishError(f'{path.name} is missing from the signed artifact')
    record = json.loads(receipt_file.read_text())
    expected = {
        'bundleIdentifier': APP_ID, 'edition': 'official', 'signing': 'Developer ID Application',
        'notarized': True, 'stapled': True, 'hardenedRuntime': True, 'updateCandidate': True, 'updateFeedURL': feed,
        'version': version, 'build': str(build), 'archive': 'ModelPlan-arm64.zip',
    }
    for key, value in expected.items():
        if record.get(key) != value:
            raise PublishError(f'build receipt {key} is {record.get(key)!r}, expected {value!r}')
    if record.get('archiveSHA256') != sha256(archive):
        raise PublishError('archive differs from the one the sign job notarized')
    (check_archive or _release().check_archive)(archive)
    name = f'ModelPlan-{version}-{build}-arm64.zip'
    if not ARCHIVE_NAME.fullmatch(name):
        raise PublishError('unexpected archive name')
    if output.exists():
        raise PublishError('output directory already exists')
    output.mkdir(parents=True)
    shutil.copyfile(archive, output / name)
    shutil.copyfile(receipt_file, output / 'build-receipt.json')
    (output / 'ARCHIVE').write_text(name)
    return name


def r2_settings(env):
    values = {name: env.get(name, '').strip() for name in R2}
    missing = [name for name, value in values.items() if not value]
    if missing:
        raise PublishError('Missing macos-update environment settings: ' + ', '.join(missing))
    if not re.fullmatch('[0-9a-f]{32}', values['R2_UPDATES_ACCOUNT_ID']):
        raise PublishError('R2_UPDATES_ACCOUNT_ID has an unexpected format')
    for name in R2[1:]:
        if not re.fullmatch('[A-Za-z0-9]{16,128}', values[name]):
            raise PublishError(f'{name} has an unexpected format')
    return values


def _config(lines):
    # curl config syntax; every value here is a URL, a path or a header we built, or a key checked above.
    return ''.join(f'{key} = "{value}"\n' for key, value in lines)


class Curl:
    """Runs curl with its whole configuration on stdin, so no key reaches argv, the process list or a file."""

    def __init__(self, hidden=()):
        self.hidden = [value for value in hidden if value]

    def __call__(self, lines, output=None):
        args = ['curl', '--disable', '--fail', '--silent', '--show-error', '--proto', '=https', '--config', '-']
        if output is not None:
            args += ['--output', str(output)]
        child = {k: v for k, v in os.environ.items() if not k.startswith('R2_') and k not in ('SPARKLE_ED25519_PRIVATE_KEY', 'GH_TOKEN', 'GITHUB_TOKEN')}
        result = subprocess.run(args, input=_config(lines), capture_output=True, text=True, env=child, timeout=900)
        text = result.stdout + result.stderr
        for value in self.hidden:
            text = text.replace(value, '***')
        return result.returncode, text.strip()[-2000:]


def object_url(account, key):
    return f'https://{account}.r2.cloudflarestorage.com/{BUCKET}/{key}'


def public_key(url, download_base):
    """The bucket key behind a public URL of the update host: macos/<name>, nothing else."""
    base = urlsplit(download_base)
    parts = urlsplit(url)
    if parts.scheme != 'https' or parts.netloc != base.netloc or parts.query or parts.fragment:
        raise PublishError(f'{url} is not on the update host')
    key = parts.path.lstrip('/')
    if not key.startswith(PREFIX) or '/' in key[len(PREFIX):] or '..' in key:
        raise PublishError(f'{url} is outside the {PREFIX} prefix')
    return key


def upload(directory, archive_name, feed, download_base, env, curl=None, sleep=time.sleep, wait=360):
    directory = Path(directory)
    if not ARCHIVE_NAME.fullmatch(archive_name):
        raise PublishError('unexpected archive name')
    archive, appcast = directory / archive_name, directory / 'appcast.xml'
    for path in (archive, appcast):
        if path.is_symlink() or not path.is_file():
            raise PublishError(f'{path.name} is missing')
    if archive_name.encode() not in appcast.read_bytes():
        raise PublishError('appcast.xml does not name this archive')
    values = r2_settings(env)
    curl = curl or Curl(values.values())
    auth = [('aws-sigv4', 'aws:amz:auto:s3'), ('user', f"{values['R2_UPDATES_ACCESS_KEY_ID']}:{values['R2_UPDATES_SECRET_ACCESS_KEY']}")]
    archive_url = f'{download_base.rstrip("/")}/{archive_name}'
    archive_key, feed_key = public_key(archive_url, download_base), public_key(feed, download_base)
    account = values['R2_UPDATES_ACCOUNT_ID']

    # Archives are never overwritten: a build already on the host must be byte-identical, or the upload stops here.
    existing = directory / '.existing-archive'
    code, _ = curl([('url', archive_url)], output=existing)
    if code == 0:
        same = sha256(existing) == sha256(archive)
        existing.unlink()
        if not same:
            raise PublishError(f'{archive_name} already exists on the update host with other bytes; build a new number')
    else:
        existing.unlink(missing_ok=True)
        put(curl, auth, object_url(account, archive_key), archive, ARCHIVE_HEADERS)
    put(curl, auth, object_url(account, feed_key), appcast, APPCAST_HEADERS)

    # Read back from the public host: the new archive at once; the appcast once the 5-minute cache has turned over.
    check = directory / '.served'
    code, detail = curl([('url', archive_url)], output=check)
    if code or sha256(check) != sha256(archive):
        raise PublishError(f'the update host does not serve the uploaded archive ({detail or "bytes differ"})')
    deadline = wait
    while True:
        code, _ = curl([('url', feed), ('header', 'Cache-Control: no-cache')], output=check)
        if code == 0 and sha256(check) == sha256(appcast):
            break
        if deadline <= 0:
            raise PublishError('the update host still serves another appcast; check the cache rule for the appcast URL')
        sleep(30); deadline -= 30
    check.unlink(missing_ok=True)
    return {'archive': archive_url, 'appcast': feed}


def put(curl, auth, url, path, headers):
    digest = sha256(path)
    lines = [('url', url), ('upload-file', str(path))] + auth + [('header', h) for h in headers]
    lines.append(('header', f'x-amz-content-sha256: {digest}'))
    code, detail = curl(lines)
    if code:
        raise PublishError(f'upload of {Path(path).name} failed: {detail}')


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    sub = parser.add_subparsers(dest='stage', required=True)
    r = sub.add_parser('receipt')
    r.add_argument('--artifact', type=Path, required=True)
    r.add_argument('--version', required=True)
    r.add_argument('--build', required=True)
    r.add_argument('--feed', required=True)
    r.add_argument('--output', type=Path, required=True)
    r.add_argument('--github-output', type=Path)
    u = sub.add_parser('upload')
    u.add_argument('--dir', type=Path, required=True)
    u.add_argument('--archive', required=True)
    u.add_argument('--feed', required=True)
    u.add_argument('--download-base', required=True)
    args = parser.parse_args(argv)
    if args.stage == 'receipt':
        name = receipt(args.artifact, args.version, args.build, args.feed, args.output)
        if args.github_output:
            with open(args.github_output, 'a') as handle:
                handle.write(f'name={name}\n')
        print(f'notarized archive accepted for the feed as {name}')
    else:
        print(json.dumps(upload(args.dir, args.archive, args.feed, args.download_base, os.environ), indent=2))


if __name__ == '__main__':
    try:
        main()
    except PublishError as error:
        raise SystemExit(f'update publish refused: {error}') from None
    except Exception as error:
        raise SystemExit(f'update publish failed: {type(error).__name__}') from None
