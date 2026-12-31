# SPDX-License-Identifier: MIT
"""Fetch/verify ordinary public release artifacts; never build or patch a subject."""
import argparse
import hashlib
import http.client
import importlib.util
import io
import json
import os
from pathlib import Path
import platform
import re
import shutil
import tarfile
import time
import urllib.error
import urllib.request

_spec = importlib.util.spec_from_file_location('modelplan_github_diag', Path(__file__).resolve().parents[2] / 'ci/github_diag.py')
diag = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(diag)

BASE = 'https://github.com/modelplan/modelplan/releases/download/'
# The U14 writer commits and the published checksums.txt digest reviewed for each.
# Only these identities can use cached bytes without consulting the mutable tag.
CHECKSUMS_PINS = {
    ('v0.5.46', '3602d410b17f9376278413633abeec6e3572ee56'):
        'e4c05ba3757347791002de77985c58c6ceee8c53d626a9e78d354c7dfff2423f',
    ('v0.5.47', 'f830589cc613daf16267c692b735c3a240ec4d2e'):
        'd683ae60a7f3030e0f1c34cb1853d2e99420abdec39bfe757e125921dc429591',
}


# Waits before the second and third try (#4275). Only a broken connection or one of these statuses is asked
# again; a refusal, a size bound or wrong content never is. Tests replace `pause`.
RETRY_WAITS = (2, 6)
RETRY_STATUS = frozenset({500, 502, 503, 504})
BROKEN = (urllib.error.URLError, http.client.IncompleteRead, ConnectionError, TimeoutError)
pause = time.sleep


def times(asked):
    return f' (asked {asked} time{"" if asked == 1 else "s"})'


def ask(request, timeout, size, failure):
    """Read at most size bytes. An HTTPError leaves with `.asked` set; a broken connection ends as ValueError."""
    for asked in range(1, len(RETRY_WAITS) + 2):
        last = asked > len(RETRY_WAITS)
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                data = response.read(size)
                # A bounded read returns short without an error when the peer closes before Content-Length.
                unread = getattr(response, 'length', None)
                if len(data) < size and unread:
                    raise http.client.IncompleteRead(data, unread)
                return data
        except urllib.error.HTTPError as error:  # before BROKEN: it is a URLError too
            if last or error.code not in RETRY_STATUS:
                error.asked = asked
                raise
            error.close()
        except BROKEN as error:
            if last:
                raise ValueError(f'{failure}: {type(error).__name__}: {error}{times(asked)}') from error
        pause(RETRY_WAITS[asked - 1])


def sha(data):
    return hashlib.sha256(data).hexdigest()


def regular(path, limit=100 << 20):
    path = Path(path)
    if path.is_symlink() or not path.is_file() or path.stat().st_size > limit:
        raise ValueError('invalid-artifact-file')
    return path.read_bytes()


def asset_name():
    system = {'Darwin': 'darwin', 'Linux': 'linux'}.get(platform.system())
    arch = {'arm64': 'arm64', 'aarch64': 'arm64', 'x86_64': 'amd64'}.get(platform.machine())
    if not system or not arch:
        raise ValueError('unsupported-release-platform')
    return f'modelplan_{system}_{arch}.tar.gz'


def binary_from_archive(data):
    with tarfile.open(fileobj=io.BytesIO(data), mode='r:gz') as archive:
        entries = archive.getmembers()
        matches = [m for m in entries if m.isfile() and Path(m.name).name == 'modelplan']
        if len(entries) > 100 or len(matches) != 1 or matches[0].size > 100 << 20:
            raise ValueError('invalid-release-archive')
        # Read one regular member, never extract paths, links, or executable helpers.
        return archive.extractfile(matches[0]).read()


def verified_archive(directory, tag, commit, asset):
    archive = regular(directory / asset)
    checksums = regular(directory / 'checksums.txt', 65536)
    archive_digest, checksums_digest = sha(archive), sha(checksums)
    pin = CHECKSUMS_PINS.get((tag, commit))
    if pin is not None and pin != checksums_digest:
        raise ValueError('release-checksums-pin-mismatch')
    lines = [line.split() for line in checksums.decode('ascii').splitlines()]
    matches = [parts[0] for parts in lines if len(parts) == 2 and parts[1].lstrip('*') == asset]
    if matches != [archive_digest]:
        raise ValueError('release-checksum-mismatch')
    return archive, archive_digest, checksums_digest


def verify(record_path):
    path = Path(record_path).resolve()
    record = json.loads(regular(path, 16384))
    tag, commit, asset = record['tag'], record['commit'], record['asset']
    if (not re.fullmatch(r'v[0-9]+\.[0-9]+\.[0-9]+', tag)
            or not re.fullmatch(r'[a-f0-9]{40}', commit) or asset != asset_name()):
        raise ValueError('invalid-release-identity')
    archive, archive_digest, checksums_digest = verified_archive(path.parent, tag, commit, asset)
    if record['archiveSHA256'] != archive_digest:
        raise ValueError('release-checksum-mismatch')
    binary = binary_from_archive(archive)
    if record['binarySHA256'] != sha(binary):
        raise ValueError('release-binary-mismatch')
    executable = path.parent / 'modelplan'
    if regular(executable) != binary:
        raise ValueError('release-executable-mismatch')
    return executable, dict(tag=tag, commit=commit, asset=asset,
                           archiveSHA256=archive_digest, binarySHA256=sha(binary),
                           checksumsSHA256=checksums_digest, url=BASE + tag + '/' + asset)


def api_json(url):
    headers = {'Accept': 'application/vnd.github+json', 'User-Agent': 'modelplan-u14-engine-drive'}
    # Optional public-repository read token avoids shared hosted-runner API limits.
    # It is never sent to release redirects, the subject, or synthetic providers.
    if os.environ.get('GITHUB_TOKEN'):
        headers['Authorization'] = 'Bearer ' + os.environ['GITHUB_TOKEN']
    try:
        return json.loads(ask(urllib.request.Request(url, headers=headers), 30, 65536, 'github-api-connection-error'))
    except urllib.error.HTTPError as error:
        # WP2: say whether this was primary exhaustion, a secondary limit or a permission refusal.
        body = error.read(4096) if hasattr(error, 'read') else b''
        raise ValueError('github-api-http-error: ' + diag.note(error.headers, diag.message_of(body), error.code)
                         + times(error.asked)) from None


def resolve_commit(tag):
    url = 'https://api.github.com/repos/modelplan/modelplan/git/ref/tags/' + tag
    obj = api_json(url)['object']
    for _ in range(4):
        if obj['type'] == 'commit' and re.fullmatch(r'[a-f0-9]{40}', obj['sha']):
            return obj['sha']
        if obj['type'] != 'tag' or not re.fullmatch(r'[a-f0-9]{40}', obj['sha']):
            break
        url = 'https://api.github.com/repos/modelplan/modelplan/git/tags/' + obj['sha']
        obj = api_json(url)['object']
    raise ValueError('invalid-release-tag')


def download(tag, name, limit):
    try:
        data = ask(BASE + tag + '/' + name, 60, limit + 1, 'release-download-connection-error')
    except urllib.error.HTTPError as error:
        raise ValueError('release-download-http-error: ' + diag.note(error.headers, '', error.code)
                         + times(error.asked)) from None
    if len(data) > limit:
        raise ValueError('release-download-bound')
    return data


def finish(output, tag, commit, asset):
    archive, archive_digest, _ = verified_archive(output, tag, commit, asset)
    binary = binary_from_archive(archive)
    (output / 'modelplan').write_bytes(binary)
    (output / 'modelplan').chmod(0o700)
    record = dict(tag=tag, commit=commit, asset=asset, archiveSHA256=archive_digest, binarySHA256=sha(binary))
    (output / 'release.json').write_text(json.dumps(record, indent=2) + '\n')
    verify(output / 'release.json')


def fetch(tag, commit, output, cache_dir=None):
    if not re.fullmatch(r'v[0-9]+\.[0-9]+\.[0-9]+', tag) or not re.fullmatch(r'[a-f0-9]{40}', commit):
        raise ValueError('invalid-release-identity')
    output = Path(output)
    asset = asset_name()
    names = [('checksums.txt', 65536), (asset, 100 << 20)]
    entry = Path(cache_dir) / f'{tag}-{commit}-{asset}' if cache_dir and (tag, commit) in CHECKSUMS_PINS else None
    if entry is not None and entry.is_dir():
        output.mkdir(mode=0o700)  # exclusive: never overwrite another task's artifact
        try:
            for name, limit in names:
                (output / name).write_bytes(regular(entry / name, limit))
            finish(output, tag, commit, asset)
            return 'cache-hit'
        except (OSError, ValueError, tarfile.TarError):
            shutil.rmtree(entry, ignore_errors=True)  # a corrupt entry is dropped and the fetch starts again
            shutil.rmtree(output, ignore_errors=True)
    if resolve_commit(tag) != commit:
        raise ValueError('release-tag-commit-mismatch')
    output.mkdir(mode=0o700)  # exclusive: never overwrite another task's artifact
    for name, limit in names:
        (output / name).write_bytes(download(tag, name, limit))
    finish(output, tag, commit, asset)
    if entry is not None:
        try:
            staging = entry.parent / (entry.name + f'.tmp{os.getpid()}')
            shutil.rmtree(staging, ignore_errors=True)
            staging.mkdir(parents=True)
            for name, _ in names:
                shutil.copyfile(output / name, staging / name)
            shutil.rmtree(entry, ignore_errors=True)
            os.replace(staging, entry)
        except OSError:
            pass  # a cache write never fails the fetch
    return 'fetched'


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--tag', required=True)
    parser.add_argument('--commit', required=True, help='full commit resolved from the public release tag')
    parser.add_argument('--output', required=True, type=Path)
    parser.add_argument('--cache-dir', type=Path, default=os.environ.get('MODELPLAN_FETCH_CACHE') or None,
                        help='reuse artifacts with pinned checksums for this tag, commit and platform')
    args = parser.parse_args()
    print(args.tag, fetch(args.tag, args.commit, args.output, args.cache_dir))
