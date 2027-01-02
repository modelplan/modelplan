#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Hand a notarized build to the update feed (D531, D594).

In the feed job of .github/workflows/macos-release.yml (environment macos-update):

  receipt  check the sign job's build receipt (Developer ID, notarized, stapled, this version and build, this feed)
           and copy the archive under its never-reused feed name ModelPlan-<version>-<build>-arm64.zip

In that workflow's candidate job, before anything is built (#3059):

  check-build  the build number of the commit to release must be higher than the channel's highest published build

In macos-update-publish.yml, after the public prerelease and the update rehearsal:

  check-upload  the release files must be byte for byte the files of the owner-approved release run's own artifact
                (--run-id; R1393-5): a draft editor can replace draft files, SHA256SUMS and the release body together,
                but not a finished run's artifact. #4337: that artifact holds the feeds and the digests, never the signed
                archive, which every signed-in user could download. It checks the highest published build of each target feed (R1393-8); a
                beta release replaces appcast-beta.xml only, so the stable offer stays (R1393-9). It prints the upload
                order: archive first, then the feeds. It writes nothing to the update host. D770: a stable release
                (appcast.xml) is refused unless the archive's own Info.plist keeps the cockpit entry closed; only the
                beta channel package opens it.

  upload        create the immutable archive, verify its public digest, then write and verify each planned feed.

After the upload and daily in .github/workflows/macos-publication-check.yml:

  publication   one record per signed build: signing, upload, live archive digest, live feed digest and GitHub
                publication, each with an owner and a deadline (#2755). Exits non-zero for a step that is open past its
                deadline, except for a build withheld on purpose (withheld-builds.json, #3311) or older than a published
                build of its channel. It only reads (GitHub runs, artifacts and published releases, the public update host).
"""
import argparse
from datetime import datetime, timedelta, timezone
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
import zipfile
from urllib.request import Request, urlopen

APP_ID = 'ai.modelplan.app'
FEED_URL = 'https://updates.modelplan.ai/macos/appcast.xml'
DOWNLOAD_BASE = 'https://updates.modelplan.ai/macos'
CONTENT_TYPES = {'zip': 'application/zip', 'xml': 'application/xml'}
REPOSITORY = 'modelplan/modelplan'
# #2755: the steps of one signed build: (key, label, owner, hours after signing by which it must be done).
RELEASE_OWNER = 'release owner'  # the person who approves the release environments
PUBLICATION_STEPS = (
    ('signing', 'Signing', 'macos-release.yml', 0),
    ('upload', 'Upload to the update host', RELEASE_OWNER, 24),
    ('archive', 'Live archive digest', RELEASE_OWNER, 24),
    ('feed', 'Live feed digest', RELEASE_OWNER, 24),
    ('github', 'GitHub publication', RELEASE_OWNER, 48),
)
# Runs older than this are not listed: the signed artifact is kept 90 days and a run can be re-run for 30.
PUBLICATION_WINDOW_DAYS = 120
RELEASE_WORKFLOW = '.github/workflows/macos-release.yml'
# #3311: the signed builds that are not published on purpose, each with its reason and the decision.
WITHHELD_FILE = Path(__file__).with_name('withheld-builds.json')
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


def compare_live_build(feeds, name, url, live, build):
    """Return the highest published build and whether the candidate is higher."""
    try:
        rss = feeds.parse_feed(live, url)
    except (ValueError, feeds.ET.ParseError) as error:
        raise PublishError(f'the live {name} is not a valid feed: {error}') from None
    highest = rss.find('channel').findtext(feeds.HIGHEST_BUILD)
    return highest, highest is None or build > feeds.build_version(highest)


def check_upload(draft, approved, fetch_live, *, feed=FEED_URL, download_base=DOWNLOAD_BASE, first_publication=(),
                 resume=False):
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
    if resume:
        display, number = re.fullmatch(r'ModelPlan-(.+)-([0-9]+)-arm64\.zip', archive.name).groups()
        # As in macos-release.yml: a pre-release (beta or rc) goes to beta only, a plain version may go to either.
        if number != version or '-' in display and channel != 'beta':
            raise PublishError('archive and feed disagree on build or channel')
    base = download_base.rstrip('/')
    plan = [{'file': archive, 'key': f'macos/{archive.name}', 'url': f'{base}/{archive.name}', 'contentType': CONTENT_TYPES['zip']}]
    for index, (name, url) in enumerate(targets):
        live = fetch_live(url)
        if live is None:
            if name not in first_publication:
                raise PublishError(f'{url} could not be read; pass --first-publication {name} only if it was never published')
        else:
            if resume and hashlib.sha256(live).hexdigest() == approved[name]:
                continue  # A retry can skip only this exact feed, never a different equal build.
            newest, higher = compare_live_build(feeds, name, url, live, build)
            if not higher:
                if index == 0:
                    raise PublishError(f'the live {name} records build {newest}, newer than or equal to this draft')
                continue  # A stable release can only replace beta if it advances that feed too.
        plan.append({'file': draft / name, 'key': f'macos/{name}', 'url': url, 'contentType': CONTENT_TYPES['xml']})
    return plan


def check_build(build, channel, fetch_live, *, feed=FEED_URL):
    """#3059: the highest build published on the channel (None without one), or PublishError unless build is higher.

    Only the channel's own feed counts, as in check_upload: a stable release may repeat or trail the live beta's number.
    A feed the host does not have passes here; check_upload still wants --first-publication for it."""
    feeds = _feed_module()
    name, url = feeds.feed_files(feed, channel)[0]
    live = fetch_live(url)
    if live is None:
        return None
    newest, higher = compare_live_build(feeds, name, url, live, feeds.build_version(str(build)))
    if not higher:
        raise PublishError(f'build {build} is not higher than build {newest}, recorded in the live {name}')
    return newest


def _gh(args):
    return subprocess.run(['gh', *args], check=True, capture_output=True, text=True, timeout=300).stdout


def approved_from_run(run_id, *, gh=_gh, metadata=False):
    """#1393 P1-2: {file name: SHA-256} of the zip and feed files of a finished, successful manual main run of the release
    workflow (both environments were owner-approved for it to succeed), from the SHA256SUMS in its update artifact.
    #4337: the artifact holds the feeds but not the archive. Every update file it does hold must have its listed digest
    (runs from before that change hold the archive too)."""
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
        candidate = Path(directory) / 'candidate.json'
        if candidate.is_file():
            if set(Path(directory).iterdir()) != {candidate}:
                raise PublishError('candidate artifact contains more than public metadata')
            facts = read_candidate(candidate)
            return facts if metadata else {name: value for name, value in facts['digests'].items()
                                           if name != 'build-receipt.json'}
        if metadata:
            raise PublishError('missing digest-only candidate artifact')
        feeds = ('appcast.xml', 'appcast-beta.xml')
        held = {path.name: sha256(path) for path in Path(directory).iterdir()
                if path.is_file() and not path.is_symlink() and (ARCHIVE_NAME.fullmatch(path.name) or path.name in feeds)}
        sums = Path(directory) / 'SHA256SUMS'
        if not held or sums.is_symlink() or not sums.is_file():
            raise PublishError(f'run {run_id} has no update files with their SHA256SUMS in {UPDATE_ARTIFACT}')
        approved = {}
        for line in sums.read_text(encoding='utf-8').splitlines():
            row = re.fullmatch(r'([0-9a-f]{64})  (\S+)', line)
            if not row or row[2] in approved or not (ARCHIVE_NAME.fullmatch(row[2]) or row[2] in feeds):
                raise PublishError(f'SHA256SUMS of run {run_id} is not a list of its update files')
            approved[row[2]] = row[1]
    if any(approved.get(name) != digest for name, digest in held.items()) or any(name in feeds and name not in held for name in approved):
        raise PublishError(f'the update files of run {run_id} differ from its SHA256SUMS')
    if sum(1 for name in approved if ARCHIVE_NAME.fullmatch(name)) != 1:
        raise PublishError(f'SHA256SUMS of run {run_id} must name exactly one archive')
    return approved


def prepare_publication(run_id, version, directory, rehearsal, *, gh=_gh, fetch_live=None):
    """Bind the protected rehearsal record and public assets to one successful release run."""
    approved = approved_from_run(run_id, gh=gh)
    archive = next(name for name in approved if ARCHIVE_NAME.fullmatch(name))
    display, build = re.fullmatch(r'ModelPlan-(.+)-([0-9]+)-arm64\.zip', archive).groups()
    if display != version:
        raise PublishError('the approved release run made another version')
    if rehearsal != f'pass:{run_id}:{approved[archive]}':
        raise PublishError('missing or failed update rehearsal for this run and archive')
    tag = f'macos-v{display}-b{build}'
    release = json.loads(gh(['api', f'repos/{REPOSITORY}/releases/tags/{tag}']))
    if (release.get('draft') is not False or release.get('prerelease') is not True
            or release.get('tag_name') != tag or not release.get('published_at')):
        raise PublishError('a public GitHub prerelease is required')
    directory.mkdir()
    args = ['release', 'download', tag, '-R', REPOSITORY, '-D', str(directory)]
    for name in (archive, 'appcast*.xml', 'SHA256SUMS', 'build-receipt.json'):
        args.extend(['--pattern', name])
    gh(args)
    plan = check_upload(directory, approved, fetch_live or fetch_public, resume=True)
    return {step['file'].name: approved[step['file'].name] for step in plan}


def _download(request, **options):
    release = _release()
    try:
        return release.download(request, opener=urlopen, **options)
    except release.DownloadError as error:
        if error.code == 404:
            return None
        raise PublishError(str(error)) from None


def fetch_public(url):
    """The live feed from the host, None for a 404; any other failure refuses. A one-off query string makes the CDN
    miss its cache (Cloudflare ignores a request's Cache-Control: no-cache), so the origin's current copy is read."""
    request = Request(f'{url}?check={secrets.token_hex(8)}', headers={'Cache-Control': 'no-cache', 'User-Agent': 'modelplan-update-check'})
    return _download(request, timeout=30, limit=4 * 1024 * 1024 + 1)


def live_archive_digest(url):
    """SHA-256 of the archive as users get it (README step 5), None for a 404; any other failure refuses."""
    def digest_response(response):
        digest = hashlib.sha256()
        for block in iter(lambda: response.read(1 << 20), b''):
            digest.update(block)
        return digest.hexdigest()

    request = Request(url, headers={'User-Agent': 'modelplan-update-check'})
    return _download(request, read=digest_response)


def r2(*args):
    """Use the hosted runner's AWS CLI. Keep credentials in the step environment and diagnostics private."""
    account = os.environ.get('R2_ACCOUNT_ID', '')
    if not re.fullmatch(r'[0-9a-f]{32}', account) or not all(
            os.environ.get(key) for key in ('AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY')):
        raise PublishError('missing R2 configuration')
    command = ['aws', 's3api', '--endpoint-url', f'https://{account}.r2.cloudflarestorage.com',
               '--no-cli-pager', '--output', 'json', *args]
    result = subprocess.run(command, capture_output=True, timeout=300)
    if result.returncode:
        raise PublishError('R2 request failed')
    return json.loads(result.stdout)


def upload(directory, plan, mode, *, store=r2, archive_digest=live_archive_digest, fetch_live=fetch_public):
    """Only the checked file names can become keys. An existing archive is read-only."""
    if mode == 'publish':
        prefix = 'macos'
    elif mode in ('rehearsal', 'rehearsal-fault'):
        run_id = os.environ.get('GITHUB_RUN_ID', '')
        if not re.fullmatch(r'[1-9][0-9]{0,19}', run_id):
            raise PublishError('missing rehearsal run ID')
        prefix = f'rehearsal/{run_id}'
    else:
        raise PublishError('unknown publication mode')
    archive, *feeds = plan
    if not ARCHIVE_NAME.fullmatch(archive) or not set(feeds) <= {'appcast.xml', 'appcast-beta.xml'}:
        raise PublishError('unexpected upload plan')
    for name, digest in plan.items():
        path = directory / name
        if path.is_symlink() or sha256(path) != digest:
            raise PublishError(f'{name} changed after check-upload')

    base = f'https://updates.modelplan.ai/{prefix}'
    bucket = ('--bucket', 'modelplan-updates')
    key = f'{prefix}/{archive}'
    listing = store('list-objects-v2', *bucket, '--prefix', key)
    if not any(item['Key'] == key for item in listing.get('Contents', [])):
        # The conditional write also protects the interval between listing and putting.
        store('put-object', *bucket, '--key', key, '--body', str(directory / archive),
              '--content-type', CONTENT_TYPES['zip'], '--if-none-match', '*')
    digest = archive_digest(f'{base}/{archive}')
    if mode == 'rehearsal-fault' or digest != plan[archive]:
        raise PublishError('public archive digest check failed before the feeds')
    for name in feeds:
        if mode == 'publish' and os.getenv('RELEASE_STOP') == 'on':
            live = fetch_live(f'{base}/{name}')
            if live is None:
                raise PublishError('live feed disappeared before upload')
            if hashlib.sha256(live).hexdigest() == plan[name]:
                continue
            feeds_module = _feed_module()
            number = archive.removesuffix('-arm64.zip').rsplit('-', 1)[1]
            _, higher = compare_live_build(feeds_module, name, f'{base}/{name}', live, feeds_module.build_version(number))
            if not higher:
                raise PublishError('newer or equal feed before upload')
        store('put-object', *bucket, '--key', f'{prefix}/{name}', '--body', str(directory / name),
              '--content-type', CONTENT_TYPES['xml'])
        data = fetch_live(f'{base}/{name}')
        if data is None or hashlib.sha256(data).hexdigest() != plan[name]:
            raise PublishError(f'public {name} digest check failed')


def _time(value):
    return datetime.fromisoformat(value.replace('Z', '+00:00'))


def _feed_job_succeeded(run_id, *, gh=_gh):
    """Whether any attempt of the run finished the release workflow's feed job, which alone uploads the signed artifact."""
    jobs = json.loads(gh(['api', f'repos/{REPOSITORY}/actions/runs/{run_id}/jobs?filter=all&per_page=100']))['jobs']
    return any(job['name'] == 'feed' and job['conclusion'] == 'success' for job in jobs)


def signed_builds(now, *, gh=_gh):
    """(builds, notes): every signed update build of the window, newest first, with its digests from the run's own
    artifact. Runs without that artifact and without a successful feed job (owner test, updater off) are no update builds.
    A build whose artifact cannot be read carries an error instead of digests; an expired or deleted artifact, listed or
    not, leaves only a note."""
    since = (now - timedelta(days=PUBLICATION_WINDOW_DAYS)).strftime('%Y-%m-%d')
    runs, page = [], 1
    try:
        while True:
            rows = json.loads(gh(['api', f'repos/{REPOSITORY}/actions/workflows/{Path(RELEASE_WORKFLOW).name}/runs?branch=main'
                                         f'&event=workflow_dispatch&status=success&created=%3E%3D{since}&per_page=100&page={page}']))['workflow_runs']
            runs += rows
            if len(rows) < 100:
                break
            page += 1
        found = []
        for run in runs:
            artifacts = json.loads(gh(['api', f'repos/{REPOSITORY}/actions/runs/{run["id"]}/artifacts?name={UPDATE_ARTIFACT}&per_page=100']))['artifacts']
            if artifacts or _feed_job_succeeded(run['id'], gh=gh):
                found.append((run['id'], artifacts))
    except (subprocess.SubprocessError, OSError, ValueError, KeyError, TypeError) as error:
        raise PublishError(f'the release runs could not be read ({type(error).__name__})') from None
    builds, notes = [], []
    for run_id, artifacts in found:
        kept = [each for each in artifacts if not each['expired']]
        if not kept:
            notes.append(f'run {run_id}: the signed artifact expired or was deleted, so its publication can no longer be checked')
            continue
        build = {'run': run_id, 'signed': max(_time(each['created_at']) for each in kept)}
        try:
            build['digests'] = approved_from_run(run_id, gh=gh)
            archives = [name for name in build['digests'] if ARCHIVE_NAME.fullmatch(name)]
            if len(archives) != 1 or len(build['digests']) < 2:
                raise PublishError(f'run {run_id} does not hold one archive and its feeds')
            build['archive'] = archives[0]
            build['version'], build['build'] = re.fullmatch(r'ModelPlan-(.+)-([0-9]+)-arm64\.zip', archives[0]).groups()
        except PublishError as error:
            build['error'] = str(error)
        builds.append(build)
    return sorted(builds, key=lambda each: each['signed'], reverse=True), notes


def github_published(tag, *, gh=_gh):
    """Whether the tag's release is public. This endpoint answers 404 for a draft, so a read-only token is enough."""
    try:
        return json.loads(gh(['api', f'repos/{REPOSITORY}/releases/tags/{tag}'])).get('draft') is False
    except subprocess.CalledProcessError as error:
        if 'HTTP 404' in (error.stderr or ''):
            return False
        raise PublishError(f'release {tag} could not be read') from None
    except (subprocess.SubprocessError, OSError, ValueError) as error:
        raise PublishError(f'release {tag} could not be read ({type(error).__name__})') from None


def publication_record(build, successors, now, *, fetch_live, archive_digest, published):
    """The one record of a signed build: {step key: (state, detail)}, states done, superseded, open or overdue.

    A feed file is superseded only when the live bytes are exactly those another signed build in successors made for it:
    a newer build, or one of the other channel with the same build number. A build superseded in all its feeds whose
    archive was never uploaded was passed over: its open steps are superseded too, and shown, not reported."""
    feeds = _feed_module()
    done, passed, waiting = 'done', 'superseded', 'open'

    def read(call, *args):
        try:
            return call(*args), None
        except PublishError as error:
            return None, str(error)

    states, details, offered = [], [], []
    for name in sorted(set(build['digests']) - {build['archive']}):
        url = FEED_URL if name == 'appcast.xml' else feeds.beta_feed_url(FEED_URL)
        live, problem = read(fetch_live, url)
        digest = None if live is None else hashlib.sha256(live).hexdigest()
        if digest is not None and digest == build['digests'][name]:
            states.append(done); offered.append(True)
        elif digest is not None and any(digest == each['digests'].get(name) for each in successors):
            states.append(passed); offered.append(True)
        else:
            states.append(waiting)
            try:
                live_builds = [] if live is None else [each.findtext(f'{{{feeds.NS}}}version')
                                                       for each in feeds.items(feeds.parse_feed(live, url))]
            except (ValueError, feeds.ET.ParseError):
                live_builds = []
            offered.append(build['build'] in live_builds)
            details.append(problem or (f'{name} is not on the update host' if live is None else
                                       f'live {name} digest differs from the signed artifact (it offers build {", ".join(live_builds) or "none"})'))
    feed = waiting if waiting in states else passed if set(states) == {passed} else done
    live, problem = read(archive_digest, f'{DOWNLOAD_BASE}/{build["archive"]}')
    absent = live is None and problem is None
    skipped = feed == passed and absent
    public, unread = read(published, f'macos-v{build["version"]}-b{build["build"]}')
    result = {
        'signing': (done, f'run {build["run"]}'),
        'upload': (passed if skipped else done if live is not None and all(offered) else waiting, ''),
        'archive': (passed if skipped else done if live == build['digests'][build['archive']] else waiting,
                    problem or ('the archive is not on the update host' if absent else
                                '' if live == build['digests'][build['archive']] else 'live archive digest differs from the signed artifact')),
        'feed': (feed, '; '.join(details)),
        'github': (done if public else passed if skipped else waiting,
                   unread or ('' if public else 'not public: the GitHub release is still a draft or missing')),
    }
    for key, _, _, hours in PUBLICATION_STEPS:
        if result[key][0] == waiting and now > build['signed'] + timedelta(hours=hours):
            result[key] = ('overdue', result[key][1])
    return result


def withheld_builds(path=WITHHELD_FILE):
    """{(version, build): entry} of the withheld list. A list that is not exactly as written here refuses."""
    try:
        rows = json.loads(Path(path).read_text(encoding='utf-8'))
    except (OSError, ValueError) as error:
        raise PublishError(f'{Path(path).name} could not be read ({type(error).__name__})') from None
    listed = {}
    for row in rows if isinstance(rows, list) else [None]:
        if not (isinstance(row, dict) and set(row) == {'build', 'version', 'reason', 'decision'} and type(row['build']) is int
                and all(isinstance(row[key], str) and row[key].strip() for key in ('version', 'reason', 'decision'))
                and row['decision'].startswith('https://')):
            raise PublishError(f'{Path(path).name} must list only build (number), version, reason and decision (https link)')
        listed[(row['version'], str(row['build']))] = row
    return listed


def _stable(build):
    return 'appcast.xml' in build['digests']  # only stable artifacts hold it


def publication(now, *, gh=_gh, fetch_live=fetch_public, archive_digest=live_archive_digest, watch=False):
    """(Markdown records, problems) for every signed build. Reads only."""
    listed = withheld_builds()
    builds, notes = signed_builds(now, gh=gh)
    lines, problems = ['## Signed macOS builds: publication records', ''], []
    if not builds:
        lines += ['No signed build to check.', '']
    readable = [each for each in builds if 'error' not in each]
    records = {}
    for build in readable:
        # #2817: one commit gives a beta and a stable release the same build number, and check_upload lets the stable one
        # keep the live beta feed, or take it from a beta that never went up.
        successors = [each for each in readable if int(each['build']) > int(build['build'])
                      or (int(each['build']) == int(build['build']) and _stable(each) != _stable(build))]
        records[build['run']] = publication_record(build, successors, now, fetch_live=fetch_live, archive_digest=archive_digest,
                                                   published=lambda tag: github_published(tag, gh=gh))
    # #3311: published means users got it: the signed archive is live and the GitHub release is public.
    published = [each for each in readable
                 if records[each['run']]['archive'][0] == records[each['run']]['github'][0] == 'done']
    for build in builds:
        if 'error' in build:
            problems.append(f'run {build["run"]}: {build["error"]}')
            lines += [f'### Run {build["run"]}', '', build['error'], '']
            continue
        name = f'{build["version"]} (build {build["build"]})'
        record = records[build['run']]
        entry = listed.get((build['version'], build['build']))
        newer = max((int(each['build']) for each in published
                     if _stable(each) == _stable(build) and int(each['build']) > int(build['build'])), default=None)
        heading, note = f'### {name}, run {build["run"]}', []
        if entry:
            record = {key: (state if state == 'done' else 'withheld', detail) for key, (state, detail) in record.items()}
            heading, note = f'{heading}: withheld', [f'{entry["reason"]} Decision: {entry["decision"]}', '']
        elif newer is not None and any(state in ('open', 'overdue') for state, _ in record.values()):
            record = {key: ('superseded' if state in ('open', 'overdue') else state, detail)
                      for key, (state, detail) in record.items()}
            note = [f'Build {newer} of the same channel is published, so this build is not due any more.', '']
        lines += [heading, '', *note, '| Step | State | Owner | Deadline (UTC) | Detail |', '| --- | --- | --- | --- | --- |']
        for key, label, owner, hours in PUBLICATION_STEPS:
            state, detail = record[key]
            if watch and state in ('open', 'overdue'):
                # Half-hourly alarm for an undispatched candidate or a stalled publication.
                hours = 1
                if now >= build['signed'] + timedelta(hours=hours):
                    state = 'overdue'
            due = (build['signed'] + timedelta(hours=hours)).strftime('%Y-%m-%d %H:%M')
            lines.append(f'| {label} | {state} | {owner} | {due} | {detail} |')
            if state == 'overdue':
                problems.append(f'{name}: {label} is overdue since {due} UTC (owner: {owner}){": " + detail if detail else ""}')
        lines.append('')
    if watch:
        # A run may still be stuck at closure even when the public record is complete.
        since = (now - timedelta(days=1)).strftime('%Y-%m-%d')
        path = f'repos/{REPOSITORY}/actions/workflows/macos-update-publish.yml/runs?branch=main&event=workflow_dispatch&created=%3E%3D{since}&per_page=100'
        active = json.loads(gh(['api', path]))
        if active['total_count'] != len(active['workflow_runs']):
            raise PublishError('incomplete publisher run list')
        for run in active['workflow_runs']:
            if run['status'] != 'completed' and now - _time(run['created_at']) >= timedelta(hours=1):
                problems.append(f'publisher run {run["id"]} is still {run["status"]} after one hour')
    return '\n'.join(lines + [f'- {note}' for note in notes]).rstrip() + '\n', problems


def read_candidate(path):
    """The public artifact holds only the signed build's identity and hashes."""
    metadata = json.loads(path.read_text())
    if set(metadata) != {'version', 'build', 'commit', 'digests'}:
        raise PublishError('unexpected candidate metadata')
    version, build, commit = (metadata[key] for key in ('version', 'build', 'commit'))
    archive = f'ModelPlan-{version}-{build}-arm64.zip'
    if (not re.fullmatch(r'\d+\.\d+\.\d+-beta\.\d+', version) or not re.fullmatch(r'[1-9]\d*', build)
            or not re.fullmatch(r'[0-9a-f]{40}', commit)
            or set(metadata['digests']) != {archive, 'appcast-beta.xml', 'build-receipt.json'}
            or not all(re.fullmatch(r'[0-9a-f]{64}', value) for value in metadata['digests'].values())):
        raise PublishError('missing or conflicting signed beta evidence')
    return metadata


def one_yes_candidate(run_id, version, *, gh=_gh):
    metadata = approved_from_run(run_id, gh=gh, metadata=True)
    if metadata['version'] != version:
        raise PublishError('wrong version for one approval')
    archive = f'ModelPlan-{version}-{metadata["build"]}-arm64.zip'
    digests = metadata['digests']
    candidate = dict(version=version, archive=archive, digest=digests[archive], sha=metadata['commit'], release=str(run_id))
    return candidate, {name: digests[name] for name in (archive, 'appcast-beta.xml')}, digests['build-receipt.json']


def rehearsal_result(run_id, release_run, approved, *, gh=_gh, automatic=False, require_finished=False):
    """Use the latest execution of the actual Mac job, including a successful earlier attempt on a downstream retry."""
    if not re.fullmatch(r'[1-9]\d*', str(run_id)):
        raise PublishError('missing update rehearsal run')
    root = f'repos/{REPOSITORY}/actions/runs/{run_id}'
    run = json.loads(gh(['api', root]))
    workflow = 'macos-update-publish.yml' if automatic else 'macos-publication-check.yml'
    if (run.get('id') != int(run_id) or run.get('path') != '.github/workflows/' + workflow
            or run.get('event') != 'workflow_dispatch' or run.get('head_branch') != 'main'
            or run.get('repository', {}).get('full_name') != REPOSITORY
            or ((require_finished or not automatic) and (run.get('status'), run.get('conclusion')) != ('completed', 'success'))):
        raise PublishError('wrong or unsuccessful update rehearsal run')
    archive = next(name for name in approved if ARCHIVE_NAME.fullmatch(name))
    name = f'Update rehearsal {release_run} {approved[archive]}' if automatic else 'update-rehearsal'
    listing = json.loads(gh(['api', root + '/jobs?filter=all&per_page=100']))
    jobs = [job for job in listing['jobs'] if job['name'] == name]
    if not jobs or len(listing['jobs']) != listing['total_count']:
        raise PublishError('missing or incomplete update rehearsal jobs')
    job = max(jobs, key=lambda item: item['run_attempt'])
    attempt = job['run_attempt']
    if (job['run_id'] != int(run_id) or not 0 < attempt <= run['run_attempt']
            or sum(j['run_attempt'] == attempt for j in jobs) != 1
            or (job['status'], job['conclusion']) != ('completed', 'success')
            or 'macos-15' not in job['labels'] or job['runner_group_name'] != 'GitHub Actions'):
        raise PublishError('failed or ambiguous update rehearsal job')
    with tempfile.TemporaryDirectory() as folder:
        gh(['run', 'download', str(run_id), '-R', REPOSITORY, '-n', f'update-rehearsal-{release_run}-{attempt}', '-D', folder])
        result = json.loads((Path(folder) / 'result.json').read_text())
    rows = result.get('rows', [])
    packages = result.get('packages', {})
    start, target = packages.get('start', {}), packages.get('target', {})
    build = archive.removesuffix('-arm64.zip').rsplit('-', 1)[1]
    if (result.get('stopped') or start.get('notarized') is not True or not str(start.get('build')).isdigit()
            or int(start['build']) >= int(build) or target.get('build') != build or target.get('notarized') is not True
            or not rows or any(row['status'] != 'pass' and
                              (row['row'], row['status']) != ('macOS permission questions', 'not-run') for row in rows)
            or not {'start package', 'target package', 'the real update host is blocked', 'the new build is installed',
                    'the app starts again by itself'} <= {row['row'] for row in rows if row['status'] == 'pass'}
            or any(result.get('digests', {}).get('target ' + name) != digest for name, digest in approved.items())):
        raise PublishError('missing, failed or mismatched update rehearsal evidence')
    return result


def previous_public_beta(candidate, directory, *, gh=_gh):
    """Take the newest earlier public beta by build, excluding the just-published candidate."""
    pages = gh(['api', '--paginate', f'repos/{REPOSITORY}/releases?per_page=100', '--jq', '.[]'])
    versions = []
    for line in pages.splitlines():
        release = json.loads(line)
        tag = release['tag_name']
        match = re.fullmatch(r'macos-v(\d+\.\d+\.\d+-beta\.\d+)-b([1-9]\d*)', tag)
        if match and release['draft'] is False and release['prerelease'] is True and release['published_at']:
            version, build = match.groups()
            archive = f'ModelPlan-{version}-{build}-arm64.zip'
            if archive != candidate['archive']:
                versions.append((int(build), tag, archive, release['assets']))
    if not versions:
        raise PublishError('no previous public beta for the update rehearsal')
    build, tag, archive, assets = max(versions, key=lambda item: item[0])
    if build >= int(candidate['archive'].removesuffix('-arm64.zip').rsplit('-', 1)[1]):
        raise PublishError('the previous public beta is newer or equal')
    directory.mkdir()
    gh(['release', 'download', tag, '-R', REPOSITORY, '-D', str(directory)])
    for name in (archive, 'appcast-beta.xml', 'SHA256SUMS'):
        if [a.get('digest') for a in assets if a['name'] == name] != ['sha256:' + sha256(directory / name)]:
            raise PublishError('the prior public beta differs from GitHub')
    return build


def check_github(candidate, approved, receipt_digest, directory, *, draft=False, gh=_gh, fetch_live=fetch_public):
    """Check the exact draft before editing it and the actual public assets before any host write."""
    archive = candidate['archive']
    build = archive.removesuffix('-arm64.zip').rsplit('-', 1)[1]
    tag = f"macos-v{candidate['version']}-b{build}"
    ref = f'repos/{REPOSITORY}'
    args = ['release', 'view', tag, '-R', REPOSITORY, '--json', 'isDraft,isPrerelease,tagName,targetCommitish,assets']
    release = json.loads(gh(args))
    if (release['tagName'] != tag or release['targetCommitish'] != candidate['sha'] or
            not isinstance(release['isDraft'], bool) or
            (not release['isDraft'] and release['isPrerelease'] is not True)):
        raise PublishError('wrong GitHub draft, target or prerelease')
    if not draft and release['isDraft'] is not False:
        raise PublishError('GitHub release is still a draft')
    names = set(approved) | {'build-receipt.json', 'SHA256SUMS'}
    if sorted(a['name'] for a in release['assets']) != sorted(names):
        raise PublishError('missing or unexpected GitHub release assets')
    directory.mkdir()
    gh(['release', 'download', tag, '-R', REPOSITORY, '-D', str(directory)])
    receipt_file = directory / 'build-receipt.json'
    record = json.loads(receipt_file.read_text())
    expected = dict(version=candidate['version'], build=build, workflowRun=candidate['release'], sourceRef='refs/heads/main',
                    archiveSHA256=candidate['digest'], sourceCommit=candidate['sha'], updateChannel='beta',
                    updateCandidate=True, ownerTestBuild=False, notarized=True, stapled=True,
                    signing='Developer ID Application', bundleIdentifier=APP_ID)
    if (sha256(receipt_file) != receipt_digest or any(record.get(k) != v for k, v in expected.items()) or
            (directory / 'SHA256SUMS').read_text() != ''.join(f'{digest}  {name}\n' for name, digest in approved.items())):
        raise PublishError('GitHub release evidence changed')
    plan = check_upload(directory, approved, fetch_live, resume=True)
    public_tag = None
    if not release['isDraft']:
        public = json.loads(gh(['api', f'{ref}/releases/tags/{tag}']))
        if (public.get('draft') is not False or public.get('prerelease') is not True or not public.get('published_at')
                or public.get('tag_name') != tag or public.get('target_commitish') != candidate['sha']
                or sorted(a['name'] for a in public['assets']) != sorted(names)
                or any(a.get('digest') != 'sha256:' + sha256(directory / a['name']) for a in public['assets'])):
            raise PublishError('GitHub public release or asset digest differs')
        if json.loads(gh(['api', f'{ref}/commits/{tag}']))['sha'] != candidate['sha']:
            raise PublishError('the public tag points at another commit')
        public_tag = tag
    return tag, public_tag, {step['file'].name: approved[step['file'].name] for step in plan}


def require_publication(candidate, approved, public_tag, *, fetch_live=fetch_public, archive_digest=live_archive_digest):
    """A deadline still in the future or a superseding build is insufficient for closure."""
    now = datetime.now(timezone.utc)
    number = candidate['archive'].removesuffix('-arm64.zip').rsplit('-', 1)[1]
    build = dict(candidate, run=candidate['release'], digests=approved, build=number, signed=now)
    # check_github has just verified the public tag and every asset against the artifact.
    result = publication_record(build, [], now, fetch_live=fetch_live, archive_digest=archive_digest,
                                published=lambda tag: tag == public_tag)
    print(json.dumps(result))
    if any(result.get(key, (None,))[0] != 'done' for key, *_ in PUBLICATION_STEPS):
        raise PublishError('publication record is incomplete')


def one_yes(stage, run_id, version, directory, plan, *, gh=_gh, authorize=None,
            fetch_live=fetch_public, archive_digest=live_archive_digest):
    if os.getenv('RELEASE_STOP') != 'on' or os.getenv('MODE') != 'publish':
        raise PublishError('one-approval publication is off or a rehearsal')
    candidate, approved, receipt_digest = one_yes_candidate(run_id, version, gh=gh)
    if authorize is None:
        def authorize(candidate, stage):
            subprocess.run(['node', 'scripts/train/one-yes.mjs', json.dumps(candidate), stage], check=True)

    if stage == 'request':
        return authorize(candidate, stage)
    if stage == 'prerelease':
        authorize(candidate, stage)
    tag, public_tag, files = check_github(candidate, approved, receipt_digest, directory, draft=stage == 'prerelease',
                                          gh=gh, fetch_live=fetch_live)
    if stage == 'rehearsal':
        start = previous_public_beta(candidate, directory.with_name('start'), gh=gh)
        with open(os.environ['GITHUB_OUTPUT'], 'a') as handle:
            print(f'start={start}', file=handle)
        return
    if stage in ('upload', 'close'):
        rehearsal_result(os.getenv('GITHUB_RUN_ID'), run_id, approved, gh=gh, automatic=True)
    if stage == 'close':
        require_publication(candidate, approved, public_tag, fetch_live=fetch_live, archive_digest=archive_digest)
    if stage in ('upload', 'close'):
        authorize(candidate, stage)
    if stage == 'prerelease' and not public_tag:
        authorize(candidate, stage)
        gh(['release', 'edit', tag, '-R', REPOSITORY, '--draft=false', '--prerelease', '--latest=false'])
        check_github(candidate, approved, receipt_digest, directory.with_name('public'), gh=gh, fetch_live=fetch_live)
    if stage == 'upload':
        with plan.open('x') as handle:
            json.dump({'mode': 'publish', 'files': files}, handle)


def prepare_upload(run_id, version, directory, mode, *, gh=_gh, fetch_live=fetch_public):
    switch = os.getenv('RELEASE_STOP', '')
    if switch in ('', 'off'):
        return prepare_publication(run_id, version, directory, os.getenv('UPDATE_REHEARSAL'), gh=gh, fetch_live=fetch_live)
    if switch != 'on' or mode not in ('rehearsal', 'rehearsal-fault'):
        raise PublishError('one-approval delivery requires the approved publisher job')
    # A separate upload rehearsal needs a finished publisher and its successful Mac job.
    candidate, approved, receipt_digest = one_yes_candidate(run_id, version, gh=gh)
    rehearsal_result(os.getenv('REHEARSAL_RUN'), run_id, approved, gh=gh, automatic=True, require_finished=True)
    _, _, files = check_github(candidate, approved, receipt_digest, directory, gh=gh, fetch_live=fetch_live)
    return files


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
    c = sub.add_parser('check-upload', help='check approved files before any bucket write')
    c.add_argument('--draft', type=Path, required=True)
    c.add_argument('--run-id', required=True, help='the owner-approved macos-release run that made this draft')
    c.add_argument('--version', help='download the public prerelease of this approved version')
    c.add_argument('--plan', type=Path, help='save the checked names and digests for upload')
    modes = ('rehearsal', 'rehearsal-fault', 'publish')
    c.add_argument('--mode', choices=modes)
    u = sub.add_parser('upload', help='apply the checked plan and verify public bytes')
    u.add_argument('--draft', type=Path, required=True)
    u.add_argument('--plan', type=Path, required=True)
    u.add_argument('--mode', required=True, choices=modes)
    c.add_argument('--first-publication', action='append', default=[], metavar='NAME',
                   help='a feed file that has never been published (appcast.xml or appcast-beta.xml)')
    b = sub.add_parser('check-build', help='read-only: refuse a build number that is not higher than the published one')
    b.add_argument('--build', required=True)
    b.add_argument('--channel', choices=('beta', 'stable'), required=True)
    report = sub.add_parser('publication', help='read-only: the publication record of every signed build; fails when a step is overdue')
    report.add_argument('--watch', action='store_true', help='alert the release owner after one hour')
    yes = sub.add_parser('one-yes')
    yes.add_argument('step', choices=('request', 'prerelease', 'rehearsal', 'upload', 'close'))
    yes.add_argument('--run-id', required=True)
    yes.add_argument('--version', required=True)
    yes.add_argument('--draft', type=Path, required=True)
    yes.add_argument('--plan', type=Path)
    args = parser.parse_args(argv)
    if args.stage == 'one-yes':
        return one_yes(args.step, args.run_id, args.version, args.draft, args.plan)
    if args.stage == 'publication':
        report, problems = publication(datetime.now(timezone.utc), watch=args.watch)
        print(report)
        for problem in problems:
            print(f'::error::Release owner @guanbear, {problem}', file=sys.stderr)
        if problems:
            raise PublishError(f'{len(problems)} publication step(s) need attention')
        return
    if args.stage == 'check-build':
        newest = check_build(args.build, args.channel, fetch_public)
        print(f'build {args.build} is higher than the published build {newest}' if newest is not None else
              f'no published {args.channel} build yet; check-upload asks for --first-publication')
        return
    if args.stage == 'upload':
        checked = json.loads(args.plan.read_text())
        if checked['mode'] != args.mode:
            raise PublishError('publication mode changed after check-upload')
        upload(args.draft, checked['files'], args.mode)
        return
    if args.stage == 'check-upload':
        if args.version or args.plan or args.mode:
            if not (args.version and args.plan and args.mode) or args.first_publication:
                parser.error('publication requires --version, --plan and --mode together')
            files = prepare_upload(args.run_id, args.version, args.draft, args.mode)
            with args.plan.open('x') as handle:
                json.dump({'mode': args.mode, 'files': files}, handle)
            return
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
