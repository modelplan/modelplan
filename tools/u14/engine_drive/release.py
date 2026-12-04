# SPDX-License-Identifier: MIT
"""Fetch/verify ordinary public release artifacts; never build or patch a subject."""
import argparse
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import platform
import re
import shutil
import tarfile
import urllib.error
import urllib.request

_spec = importlib.util.spec_from_file_location('modelplan_github_diag', Path(__file__).resolve().parents[2] / 'ci/github_diag.py')
diag = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(diag)

BASE = 'https://github.com/modelplan/modelplan/releases/download/'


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


def verify(record_path):
    path = Path(record_path).resolve()
    record = json.loads(regular(path, 16384))
    tag, commit, asset = record['tag'], record['commit'], record['asset']
    if (not re.fullmatch(r'v[0-9]+\.[0-9]+\.[0-9]+', tag)
            or not re.fullmatch(r'[a-f0-9]{40}', commit) or asset != asset_name()):
        raise ValueError('invalid-release-identity')
    archive = regular(path.parent / asset)
    checksums = regular(path.parent / 'checksums.txt', 65536)
    lines = [line.split() for line in checksums.decode('ascii').splitlines()]
    matches = [parts[0] for parts in lines if len(parts) == 2 and parts[1].lstrip('*') == asset]
    if matches != [sha(archive)] or record['archiveSHA256'] != sha(archive):
        raise ValueError('release-checksum-mismatch')
    binary = binary_from_archive(archive)
    if record['binarySHA256'] != sha(binary):
        raise ValueError('release-binary-mismatch')
    executable = path.parent / 'modelplan'
    if regular(executable) != binary:
        raise ValueError('release-executable-mismatch')
    return executable, dict(tag=tag, commit=commit, asset=asset,
                           archiveSHA256=sha(archive), binarySHA256=sha(binary),
                           checksumsSHA256=sha(checksums), url=BASE + tag + '/' + asset)


def api_json(url):
    headers = {'Accept': 'application/vnd.github+json', 'User-Agent': 'modelplan-u14-engine-drive'}
    # Optional public-repository read token avoids shared hosted-runner API limits.
    # It is never sent to release redirects, the subject, or synthetic providers.
    if os.environ.get('GITHUB_TOKEN'):
        headers['Authorization'] = 'Bearer ' + os.environ['GITHUB_TOKEN']
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=30) as response:
            return json.loads(response.read(65536))
    except urllib.error.HTTPError as error:
        # WP2: say whether this was primary exhaustion, a secondary limit or a permission refusal.
        body = error.read(4096) if hasattr(error, 'read') else b''
        raise ValueError('github-api-http-error: ' + diag.note(error.headers, diag.message_of(body), error.code)) from None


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
        with urllib.request.urlopen(BASE + tag + '/' + name, timeout=60) as response:
            data = response.read(limit + 1)
    except urllib.error.HTTPError as error:
        raise ValueError('release-download-http-error: ' + diag.note(error.headers, '', error.code)) from None
    if len(data) > limit:
        raise ValueError('release-download-bound')
    return data


def finish(output, tag, commit, asset):
    archive = (output / asset).read_bytes()
    binary = binary_from_archive(archive)
    (output / 'modelplan').write_bytes(binary)
    (output / 'modelplan').chmod(0o700)
    record = dict(tag=tag, commit=commit, asset=asset, archiveSHA256=sha(archive), binarySHA256=sha(binary))
    (output / 'release.json').write_text(json.dumps(record, indent=2) + '\n')
    verify(output / 'release.json')


def fetch(tag, commit, output, cache_dir=None):
    if not re.fullmatch(r'v[0-9]+\.[0-9]+\.[0-9]+', tag) or not re.fullmatch(r'[a-f0-9]{40}', commit):
        raise ValueError('invalid-release-identity')
    output = Path(output)
    asset = asset_name()
    names = [('checksums.txt', 65536), (asset, 100 << 20)]
    # One entry per (tag, commit, platform asset): the pinned commit was resolved when the entry was filled, so a
    # hit needs no API read. The cached archive is trusted only against a checksums.txt downloaded from the release
    # on this use (small, not an API read); the cached checksums.txt is never used, so replacing both cached files fails.
    entry = Path(cache_dir) / f'{tag}-{commit}-{asset}' if cache_dir else None
    if entry is not None and entry.is_dir() and all((entry / n).is_file() and not (entry / n).is_symlink()
                                                     and (entry / n).stat().st_size <= lim for n, lim in names):
        output.mkdir(mode=0o700)  # exclusive: never overwrite another task's artifact
        try:
            (output / 'checksums.txt').write_bytes(download(tag, 'checksums.txt', 65536))
            shutil.copyfile(entry / asset, output / asset)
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
                        help='reuse the verified checksums and archive per tag, commit and platform')
    args = parser.parse_args()
    print(args.tag, fetch(args.tag, args.commit, args.output, args.cache_dir))
