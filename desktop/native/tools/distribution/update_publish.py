#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Hand a notarized build to the update feed (D531, D594).

Runs only in the feed job of .github/workflows/macos-release.yml (environment macos-update):

  receipt  check the sign job's build receipt (Developer ID, notarized, stapled, this version and build, this feed)
           and copy the archive under its never-reused feed name ModelPlan-<version>-<build>-arm64.zip

Uploading to the update host is manual for now (CR-1796701374). Before any write to the bucket the owner runs, on
their own Mac:

  check-upload  the draft files must be byte for byte the files of the owner-approved release run's own artifact
                (--run-id; R1393-5): a draft editor can replace draft files, SHA256SUMS and the release body together,
                but not a finished run's artifact. Every feed it would replace must hold only older builds (R1393-8); a
                beta release replaces appcast-beta.xml only, so the stable offer stays (R1393-9). It prints the upload
                order: archive first, then the feeds. It writes nothing to the update host. D770: a stable release
                (appcast.xml) is refused unless the archive's own Info.plist keeps the cockpit entry closed; only the
                beta channel package opens it.
"""
import argparse
import hashlib
import importlib.util
import json
from pathlib import Path
import plistlib
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import zipfile
from urllib.error import HTTPError
from urllib.request import Request, urlopen

APP_ID = 'ai.modelplan.app'
FEED_URL = 'https://updates.modelplan.ai/macos/appcast.xml'
DOWNLOAD_BASE = 'https://updates.modelplan.ai/macos'
CONTENT_TYPES = {'zip': 'application/zip', 'xml': 'application/xml'}
REPOSITORY = 'modelplan/modelplan'
RELEASE_WORKFLOW = '.github/workflows/macos-release.yml'
UPDATE_ARTIFACT = 'modelplan-macos-update-signed'
ARCHIVE_NAME = re.compile(r'ModelPlan-[0-9]+\.[0-9]+\.[0-9]+(?:-(?:beta|rc)\.[0-9]+)?-[0-9]+-arm64\.zip')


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


def receipt(artifact, version, build, feed, output, check_archive=None, channel='stable'):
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
    # D665: an owner test package (updater on, for the gear lamp) is never an update candidate; refuse its receipt even if
    # a later change ever marked it one.
    if record.get('ownerTestBuild') is not False:
        raise PublishError('an owner test build never enters a feed (D665)')
    # D770: the receipt says which cockpit entry the build carries; an open one goes only to the beta feed.
    if record.get('updateChannel') != channel:
        raise PublishError(f'build receipt updateChannel is {record.get("updateChannel")!r}, expected {channel!r}')
    if record.get('cockpitEntry') not in ('open', 'closed'):
        raise PublishError('build receipt does not say whether the cockpit entry is open or closed (D770)')
    if record.get('cockpitEntry') == 'open' and channel != 'beta':
        raise PublishError('a build with the cockpit entry open never enters the stable feed (D770)')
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


def _feed_module():
    spec = importlib.util.spec_from_file_location('update_publish_feed', Path(__file__).with_name('update_feed.py'))
    module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
    return module


def archive_cockpit_entry(archive):
    """D770: ModelPlanCockpitEntryEnabled from the approved archive's own Info.plist (None when it cannot be read)."""
    try:
        with zipfile.ZipFile(archive) as bundle:
            info = plistlib.loads(bundle.read('ModelPlan.app/Contents/Info.plist'))
    except (zipfile.BadZipFile, KeyError, OSError, ValueError, plistlib.InvalidFileException):
        return None
    return info.get('ModelPlanCockpitEntryEnabled') if isinstance(info, dict) else None


def check_upload(draft, approved, fetch_live, *, feed=FEED_URL, download_base=DOWNLOAD_BASE, first_publication=()):
    """The ordered uploads for a reviewed draft, or PublishError before anything is written.

    approved: {file name: SHA-256} recorded at review, independent of the draft. fetch_live(url): the live feed bytes,
    or None when the host has no such file. first_publication: feed file names the owner states are not live yet.
    """
    feeds = _feed_module()
    draft = Path(draft)
    if draft.is_symlink() or not draft.is_dir():
        raise PublishError('draft folder is missing')
    archives = [path for path in draft.iterdir() if ARCHIVE_NAME.fullmatch(path.name)]
    if len(archives) != 1:
        raise PublishError('the draft must hold exactly one ModelPlan-<version>-<build>-arm64.zip')
    archive = archives[0]
    appcasts = sorted(path.name for path in draft.iterdir() if path.name in ('appcast.xml', 'appcast-beta.xml'))
    uploads = [archive.name] + appcasts
    # R1393-5: the bytes that go up are the bytes the owner approved; SHA256SUMS travels with the draft, so it proves nothing.
    approved = {name: str(value).strip().lower() for name, value in approved.items()}
    if set(approved) != set(uploads):
        raise PublishError(f'the approval must name exactly {", ".join(uploads)} (approved: {", ".join(sorted(approved)) or "none"})')
    for name in uploads:
        path = draft / name
        if path.is_symlink() or not path.is_file():
            raise PublishError(f'{name} is not a plain file')
        if sha256(path) != approved[name]:
            raise PublishError(f'{name} differs from the digest approved at review')
    entries = {}
    for name in appcasts:
        url = feed if name == 'appcast.xml' else feeds.beta_feed_url(feed)
        try:
            items = feeds.items(feeds.parse_feed((draft / name).read_bytes(), url))
        except (ValueError, feeds.ET.ParseError) as error:
            raise PublishError(f'{name} is not a valid feed for {url}: {error}') from None
        if len(items) != 1:
            raise PublishError(f'{name} must hold exactly this one release')
        item = items[0]
        enclosure = item.find('enclosure')
        if enclosure.get('url') != f'{download_base.rstrip("/")}/{archive.name}' or enclosure.get('length') != str(archive.stat().st_size):
            raise PublishError(f'{name} does not point at {archive.name} with its size')
        entries[name] = (item.findtext(f'{{{feeds.NS}}}version'), item.findtext(f'{{{feeds.NS}}}channel'),
                         enclosure.get(f'{{{feeds.NS}}}edSignature'))
    if len(set(entries.values())) != 1:
        raise PublishError('the draft feeds disagree on the release')
    version, tag, _ = next(iter(entries.values()))
    channel = 'beta' if tag == 'beta' else 'stable'
    targets = feeds.feed_files(feed, channel)
    if appcasts != sorted(name for name, _ in targets):
        raise PublishError(f'a {channel} release updates {", ".join(name for name, _ in targets)} only (channel mismatch)')
    # D770: the owner is the only beta user, so the beta package opens the cockpit entry; the stable feed (appcast.xml)
    # never offers such a build. The archive's bytes are the approved ones, so its Info.plist is what would be installed.
    if 'appcast.xml' in appcasts and archive_cockpit_entry(archive) is not False:
        raise PublishError(f'{archive.name} does not keep the cockpit entry closed; appcast.xml never offers an open-cockpit build (D770)')
    build = feeds.build_version(version)
    base = download_base.rstrip('/')
    plan = [{'file': archive, 'key': f'macos/{archive.name}', 'url': f'{base}/{archive.name}', 'contentType': CONTENT_TYPES['zip']}]
    for index, (name, url) in enumerate(targets):
        live = fetch_live(url)
        if live is None:
            if name not in first_publication:
                raise PublishError(f'{url} could not be read; pass --first-publication {name} only if it was never published')
        else:
            try:
                live_builds = [each.findtext(f'{{{feeds.NS}}}version') for each in feeds.items(feeds.parse_feed(live, url))]
                newest = max(live_builds, key=feeds.build_version, default=None)
            except (ValueError, feeds.ET.ParseError) as error:
                raise PublishError(f'the live {name} is not a valid feed: {error}') from None
            # R1393-8: never replace a feed that already offers this build or a newer one.
            if newest is not None and feeds.build_version(newest) >= build:
                if index == 0:
                    raise PublishError(f'the live {name} already offers build {newest}, newer than or equal to this draft')
                continue  # A stable release older than the live beta leaves the beta feed alone.
        plan.append({'file': draft / name, 'key': f'macos/{name}', 'url': url, 'contentType': CONTENT_TYPES['xml']})
    return plan


def _gh(args):
    return subprocess.run(['gh', *args], check=True, capture_output=True, text=True, timeout=300).stdout


def approved_from_run(run_id, *, gh=_gh):
    """#1393 P1-2: {file name: SHA-256} of the zip and feed files in the update artifact of a finished, successful
    manual main run of the release workflow (both environments were owner-approved for it to succeed)."""
    if not re.fullmatch(r'[1-9][0-9]{0,19}', str(run_id)):
        raise PublishError('--run-id must be the numeric id of the release run')
    try:
        run = json.loads(gh(['api', f'repos/{REPOSITORY}/actions/runs/{run_id}']))
    except (subprocess.SubprocessError, OSError, ValueError) as error:
        raise PublishError(f'release run {run_id} could not be read ({type(error).__name__})') from None
    expected = {'path': RELEASE_WORKFLOW, 'head_branch': 'main', 'event': 'workflow_dispatch', 'status': 'completed',
                'conclusion': 'success'}
    for key, value in expected.items():
        if run.get(key) != value:
            raise PublishError(f'run {run_id} {key} is {run.get(key)!r}, expected {value!r}')
    if (run.get('repository') or {}).get('full_name') != REPOSITORY:
        raise PublishError(f'run {run_id} is not a {REPOSITORY} run')
    with tempfile.TemporaryDirectory() as directory:
        try:
            gh(['run', 'download', str(run_id), '-R', REPOSITORY, '-n', UPDATE_ARTIFACT, '-D', directory])
        except (subprocess.SubprocessError, OSError) as error:
            raise PublishError(f'the {UPDATE_ARTIFACT} artifact of run {run_id} could not be downloaded ({type(error).__name__})') from None
        approved = {path.name: sha256(path) for path in Path(directory).iterdir()
                    if path.is_file() and not path.is_symlink()
                    and (ARCHIVE_NAME.fullmatch(path.name) or path.name in ('appcast.xml', 'appcast-beta.xml'))}
    if not approved:
        raise PublishError(f'run {run_id} has no update files in {UPDATE_ARTIFACT}')
    return approved


def fetch_public(url):
    """The live feed from the host, None for a 404; any other failure refuses. A one-off query string makes the CDN
    miss its cache (Cloudflare ignores a request's Cache-Control: no-cache), so the origin's current copy is read."""
    request = Request(f'{url}?check={secrets.token_hex(8)}', headers={'Cache-Control': 'no-cache', 'User-Agent': 'modelplan-update-check'})
    try:
        with urlopen(request, timeout=30) as response:
            return response.read(4 * 1024 * 1024 + 1)
    except HTTPError as error:
        if error.code == 404:
            return None
        raise PublishError(f'{url} answered HTTP {error.code}') from None
    except OSError as error:
        raise PublishError(f'{url} could not be read ({type(error).__name__})') from None


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    sub = parser.add_subparsers(dest='stage', required=True)
    r = sub.add_parser('receipt')
    r.add_argument('--artifact', type=Path, required=True)
    r.add_argument('--version', required=True)
    r.add_argument('--build', required=True)
    r.add_argument('--feed', required=True)
    r.add_argument('--channel', choices=('beta', 'stable'), required=True, help='D770: the dispatch channel')
    r.add_argument('--output', type=Path, required=True)
    r.add_argument('--github-output', type=Path)
    c = sub.add_parser('check-upload', help='check a reviewed draft before any bucket write; prints the upload order')
    c.add_argument('--draft', type=Path, required=True)
    c.add_argument('--run-id', required=True, help='the owner-approved macos-release run that made this draft')
    c.add_argument('--first-publication', action='append', default=[], metavar='NAME',
                   help='a feed file that has never been published (appcast.xml or appcast-beta.xml)')
    args = parser.parse_args(argv)
    if args.stage == 'check-upload':
        approved = approved_from_run(args.run_id)
        plan = check_upload(args.draft, approved, fetch_public, first_publication=set(args.first_publication))
        for number, step in enumerate(plan, 1):
            print(f'{number}. {step["file"].name} -> {step["key"]} (Content-Type: {step["contentType"]}), then check {step["url"]}')
        return
    name = receipt(args.artifact, args.version, args.build, args.feed, args.output, channel=args.channel)
    if args.github_output:
        with open(args.github_output, 'a') as handle:
            handle.write(f'name={name}\n')
    print(f'notarized archive accepted for the feed as {name}')


if __name__ == '__main__':
    try:
        main()
    except PublishError as error:
        raise SystemExit(f'update publish refused: {error}') from None
    except Exception as error:
        raise SystemExit(f'update publish failed: {type(error).__name__}') from None
