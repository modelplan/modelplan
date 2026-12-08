#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Hand a notarized build to the update feed and, on request, to the update host (D531, D594).

Runs only in the feed job of .github/workflows/macos-release.yml (environment macos-update). Two stages:

  receipt  check the sign job's build receipt (Developer ID, notarized, stapled, this version and build, this feed)
           and copy the archive under its never-reused feed name ModelPlan-<version>-<build>-arm64.zip
  draft    take the files of the reviewed draft release (archive digest given by the owner), never a rebuild
  upload   write the archive create-only at the R2 origin (an existing object is never replaced), wait until the
           public host serves its exact bytes, and only then replace appcast.xml and read it back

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
    """Runs curl with its whole configuration on stdin, so no key reaches argv, the process list or a file. Returns the
    HTTP status code (as text) and redacted diagnostics; transport failures give status '000'."""

    def __init__(self, hidden=()):
        self.hidden = [value for value in hidden if value]

    def __call__(self, lines, output):
        args = ['curl', '--disable', '--silent', '--show-error', '--proto', '=https', '--max-time', '900',
                '--output', str(output), '--write-out', '%{http_code}', '--config', '-']
        child = {k: v for k, v in os.environ.items() if not k.startswith('R2_') and k not in ('SPARKLE_ED25519_PRIVATE_KEY', 'GH_TOKEN', 'GITHUB_TOKEN')}
        result = subprocess.run(args, input=_config(lines), capture_output=True, text=True, env=child, timeout=960)
        code = result.stdout.strip()[-3:] if result.returncode == 0 else '000'
        text = result.stderr
        for value in self.hidden:
            text = text.replace(value, '***')
        return code, text.strip()[-2000:]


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


def wait_public(curl, url, expected, scratch, sleep, wait):
    """True once the public host serves exactly these bytes; any error or other bytes means try again until wait ends."""
    deadline = wait
    while True:
        code, _ = curl([('url', url), ('header', 'Cache-Control: no-cache')], scratch)
        if code == '200' and scratch.is_file() and sha256(scratch) == expected:
            scratch.unlink(missing_ok=True)
            return True
        if deadline <= 0:
            scratch.unlink(missing_ok=True)
            return False
        sleep(30); deadline -= 30


def upload(directory, archive_name, feed, download_base, env, curl=None, sleep=time.sleep, wait=600):
    """R1393-2/-4: the archive is written create-only at the origin (an existing object is never replaced, whatever the
    public CDN says), and the appcast changes only after the public host serves the archive's exact bytes."""
    directory = Path(directory)
    if not ARCHIVE_NAME.fullmatch(archive_name):
        raise PublishError('unexpected archive name')
    archive, appcast = directory / archive_name, directory / 'appcast.xml'
    for path in (archive, appcast):
        if path.is_symlink() or not path.is_file():
            raise PublishError(f'{path.name} is missing')
    archive_url = f'{download_base.rstrip("/")}/{archive_name}'
    if archive_url.encode() not in appcast.read_bytes():
        raise PublishError('appcast.xml does not name this archive on the update host')
    values = r2_settings(env)
    curl = curl or Curl(values.values())
    auth = [('aws-sigv4', 'aws:amz:auto:s3'), ('user', f"{values['R2_UPDATES_ACCESS_KEY_ID']}:{values['R2_UPDATES_SECRET_ACCESS_KEY']}")]
    archive_key, feed_key = public_key(archive_url, download_base), public_key(feed, download_base)
    account = values['R2_UPDATES_ACCOUNT_ID']
    scratch = directory / '.served'
    want = sha256(archive)

    # 1. The origin, read with the bucket key, decides whether the archive exists: never the public CDN.
    code, detail = curl([('url', object_url(account, archive_key))] + auth, scratch)
    if code == '200':
        same = sha256(scratch) == want
        scratch.unlink(missing_ok=True)
        if not same:
            raise PublishError(f'{archive_name} already exists at the origin with other bytes; nothing changed')
    elif code == '404':
        scratch.unlink(missing_ok=True)
        # Create-only at the origin: a concurrent or earlier object makes R2 answer 412 instead of replacing it.
        put(curl, auth, object_url(account, archive_key), archive, ARCHIVE_HEADERS + ('If-None-Match: *',), scratch)
    else:
        scratch.unlink(missing_ok=True)
        raise PublishError(f'cannot tell whether {archive_name} exists at the origin (HTTP {code}); nothing changed')

    # 2. The appcast changes only once the public host serves the archive it will name.
    if not wait_public(curl, archive_url, want, scratch, sleep, wait):
        raise PublishError('the update host does not serve the archive yet; the appcast was left unchanged')
    put(curl, auth, object_url(account, feed_key), appcast, APPCAST_HEADERS, scratch)
    if not wait_public(curl, feed, sha256(appcast), scratch, sleep, wait):
        raise PublishError('the update host still serves another appcast; check the cache rule for the appcast URL')
    return {'archive': archive_url, 'appcast': feed}


def put(curl, auth, url, path, headers, scratch):
    lines = [('url', url), ('upload-file', str(path))] + auth + [('header', h) for h in headers]
    lines.append(('header', f'x-amz-content-sha256: {sha256(path)}'))
    code, detail = curl(lines, scratch)
    scratch.unlink(missing_ok=True)
    if code == '412':
        raise PublishError(f'{Path(path).name} appeared at the origin meanwhile; it was not replaced')
    if code != '200':
        raise PublishError(f'upload of {Path(path).name} failed (HTTP {code}) {detail}'.strip())


def gh_api(args):
    """GitHub API through gh (GH_TOKEN from the job); returns stdout bytes."""
    result = subprocess.run(['gh', 'api', *args], capture_output=True, timeout=900)
    if result.returncode:
        raise PublishError(f'gh api {args[-1].split("?")[0]} failed')
    return result.stdout


def draft(version, reviewed_sha, feed, download_base, output, repository, api=gh_api):
    """R1393-5: the files of the draft release macos-v<version>, exactly as the owner reviewed them (archive SHA-256),
    with the receipt and SHA256SUMS that the feed job wrote. Nothing is rebuilt or re-signed."""
    if not re.fullmatch('[0-9a-f]{64}', reviewed_sha or ''):
        raise PublishError('give the reviewed archive SHA-256 (64 lowercase hex characters) from the draft SHA256SUMS')
    if not re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+(?:-(?:beta|rc)\.[0-9]+)?', version):
        raise PublishError('unexpected version')
    releases = json.loads(api(['--paginate', '--slurp', f'repos/{repository}/releases?per_page=100']))
    releases = [r for page in releases for r in (page if isinstance(page, list) else [page])]
    drafts = [r for r in releases if r.get('draft') is True and r.get('tag_name') == f'macos-v{version}']
    if len(drafts) != 1:
        raise PublishError(f'expected exactly one draft release macos-v{version}, found {len(drafts)}')
    assets = {a['name']: a['id'] for a in drafts[0].get('assets', [])}
    archives = [n for n in assets if ARCHIVE_NAME.fullmatch(n) and n.startswith(f'ModelPlan-{version}-')]
    if len(archives) != 1 or not {'appcast.xml', 'SHA256SUMS', 'build-receipt.json'} <= set(assets):
        raise PublishError('the draft must hold one archive, appcast.xml, SHA256SUMS and build-receipt.json')
    output = Path(output)
    if output.exists():
        raise PublishError('output directory already exists')
    output.mkdir(parents=True)
    for name in archives + ['appcast.xml', 'SHA256SUMS', 'build-receipt.json']:
        (output / name).write_bytes(api(['-H', 'Accept: application/octet-stream', f'repos/{repository}/releases/assets/{assets[name]}']))
    name = archives[0]
    build = name[len(f'ModelPlan-{version}-'):-len('-arm64.zip')]
    if sha256(output / name) != reviewed_sha:
        raise PublishError('the draft archive is not the one reviewed')
    sums = {line.split()[1]: line.split()[0] for line in (output / 'SHA256SUMS').read_text().splitlines() if len(line.split()) == 2}
    if sums.get(name) != reviewed_sha or sums.get('appcast.xml') != sha256(output / 'appcast.xml'):
        raise PublishError('SHA256SUMS does not match the draft files')
    record = json.loads((output / 'build-receipt.json').read_text())
    expected = {'bundleIdentifier': APP_ID, 'signing': 'Developer ID Application', 'notarized': True, 'stapled': True,
                'updateCandidate': True, 'updateFeedURL': feed, 'version': version, 'build': build, 'archiveSHA256': reviewed_sha}
    for key, value in expected.items():
        if record.get(key) != value:
            raise PublishError(f'build receipt {key} does not match the reviewed draft')
    if f'{download_base.rstrip("/")}/{name}'.encode() not in (output / 'appcast.xml').read_bytes():
        raise PublishError('appcast.xml does not name this archive on the update host')
    (output / 'ARCHIVE').write_text(name)
    return name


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
    d = sub.add_parser('draft')
    d.add_argument('--version', required=True)
    d.add_argument('--archive-sha256', required=True)
    d.add_argument('--feed', required=True)
    d.add_argument('--download-base', required=True)
    d.add_argument('--output', type=Path, required=True)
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
    elif args.stage == 'draft':
        name = draft(args.version, args.archive_sha256, args.feed, args.download_base, args.output, os.environ['GITHUB_REPOSITORY'])
        print(f'reviewed draft accepted: {name}')
    else:
        print(json.dumps(upload(args.dir, args.archive, args.feed, args.download_base, os.environ), indent=2))


if __name__ == '__main__':
    try:
        main()
    except PublishError as error:
        raise SystemExit(f'update publish refused: {error}') from None
    except Exception as error:
        raise SystemExit(f'update publish failed: {type(error).__name__}') from None
