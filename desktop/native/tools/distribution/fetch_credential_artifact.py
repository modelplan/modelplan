#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Fetch one independently approved main-run credential artifact; never build it."""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import stat
import subprocess
import zipfile

ROOT = Path(__file__).resolve().parents[4]
DEFAULT_PIN = ROOT / 'desktop/native/credential-agent-artifact-pin.json'
_diag_spec = importlib.util.spec_from_file_location('modelplan_github_diag', ROOT / 'tools/ci/github_diag.py')
diag = importlib.util.module_from_spec(_diag_spec)
_diag_spec.loader.exec_module(diag)
REPOSITORY = 'modelplan/modelplan'
MAX_ARCHIVE = 64 * 1024 * 1024
MEMBERS = {'modelplan-credential-agent': 32 * 1024 * 1024,
           'credential-agent.json': 4096, 'proof.json': 1024 * 1024,
           'SHA256SUMS': 4096, 'LICENSE.txt': 64 * 1024}


class FetchFailure(ValueError):
    """str(error) stays a fixed category; `detail` carries the HTTP status and rate-limit headers when GitHub refused."""

    def __init__(self, category, detail=''):
        super().__init__(category)
        self.detail = detail


def unique_fields(pairs):
    value = {}
    for key, item in pairs:
        if key in value:
            raise FetchFailure('duplicate-approved-pin-field')
        value[key] = item
    return value


def approval(path):
    try:
        if path.is_symlink() or path.stat().st_size > 4096:
            raise FetchFailure('invalid-approved-pin-file')
        value = json.loads(path.read_bytes(), object_pairs_hook=unique_fields)
    except (OSError, ValueError) as error:
        if isinstance(error, FetchFailure):
            raise
        raise FetchFailure('approved-triple-missing-or-invalid') from None
    if not isinstance(value, dict) or set(value) != {'runID', 'artifactName', 'sha256'}:
        raise FetchFailure('invalid-approved-triple-fields')
    if not isinstance(value['runID'], str) or re.fullmatch(r'[1-9][0-9]{0,19}', value['runID']) is None:
        raise FetchFailure('invalid-approved-run-id')
    if not isinstance(value['artifactName'], str) or re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}', value['artifactName']) is None:
        raise FetchFailure('invalid-approved-artifact-name')
    if not isinstance(value['sha256'], str) or re.fullmatch(r'[0-9a-f]{64}', value['sha256']) is None:
        raise FetchFailure('invalid-approved-helper-digest')
    return value


class GitHub:
    def api(self, route):
        try:
            result = subprocess.run(['gh', 'api', '--hostname', 'github.com', route], check=True, capture_output=True, timeout=60)
            return json.loads(result.stdout)
        except subprocess.CalledProcessError as error:
            raise FetchFailure('github-metadata-request-failed', self.explain(route, error.stderr)) from None
        except (OSError, ValueError, subprocess.SubprocessError) as error:
            raise FetchFailure('github-metadata-request-failed', type(error).__name__) from None

    def explain(self, route, stderr):
        """WP2: after a refused read, repeat it once with -i to capture the response headers (status, rate limit, retry-after)."""
        message = diag.note({}, (stderr or b'').decode('utf-8', 'replace'))
        try:
            again = subprocess.run(['gh', 'api', '--hostname', 'github.com', '-i', route], capture_output=True, timeout=60)
            status, headers, body = diag.parse_include(again.stdout or b'')
            if status is not None and any(k in headers for k in diag.RATE_HEADERS):
                return (message + ' ' + diag.note(headers, diag.message_of(body), status)).strip()
        except (OSError, subprocess.SubprocessError):
            pass
        return (message + ' ' + diag.probe()).strip()

    def release_asset(self, tag, name):
        # A durable copy of the approved helper; its bytes are still checked against the pin.
        try:
            release = self.api(f'repos/{REPOSITORY}/releases/tags/{tag}')
        except FetchFailure as error:
            self.release_error = error.detail  # kept so the caller can say why the fallback was unavailable
            return None
        found = [a for a in (release.get('assets') or []) if isinstance(a, dict) and a.get('name') == name] if isinstance(release, dict) else []
        return found[0] if len(found) == 1 else None

    def download(self, route, destination, accept=None):
        try:
            with destination.open('xb') as file:
                header = ['-H', 'Accept: ' + accept] if accept else []
                subprocess.run(['gh', 'api', '--hostname', 'github.com', *header, route], check=True, stdout=file, stderr=subprocess.PIPE, timeout=120)
        except subprocess.CalledProcessError as error:
            detail = diag.note({}, (error.stderr or b'').decode('utf-8', 'replace')) + ' ' + diag.probe()
            raise FetchFailure('github-artifact-download-failed', detail.strip()) from None
        except (OSError, subprocess.SubprocessError) as error:
            raise FetchFailure('github-artifact-download-failed', type(error).__name__) from None


def unpack(archive, destination):
    if archive.stat().st_size > MAX_ARCHIVE:
        raise FetchFailure('artifact-archive-too-large')
    with zipfile.ZipFile(archive) as file:
        entries = file.infolist()
        if len(entries) > 4096 or sum(x.file_size for x in entries) > MAX_ARCHIVE:
            raise FetchFailure('artifact-inventory-too-large')
        seen = set()
        for entry in entries:
            name = PurePosixPath(entry.filename)
            mode = entry.external_attr >> 16
            if (name.is_absolute() or '..' in name.parts or '\\' in entry.filename
                    or entry.filename in seen or stat.S_ISLNK(mode)
                    or (stat.S_IFMT(mode) not in (0, stat.S_IFREG, stat.S_IFDIR))):
                raise FetchFailure('unsafe-artifact-member')
            seen.add(entry.filename)
        destination.mkdir()
        for name, limit in MEMBERS.items():
            if name not in seen:
                raise FetchFailure('required-artifact-member-missing')
            entry = file.getinfo(name)
            if entry.is_dir() or not 0 < entry.file_size <= limit:
                raise FetchFailure('invalid-artifact-member-size')
            # Never extract unneeded archive paths, including synthetic proof Apps.
            with (destination / name).open('xb') as output:
                output.write(file.read(entry))


def check_output(output):
    output = Path(output).absolute()
    if '\n' in str(output) or '\r' in str(output) or output.resolve() != output or output.exists():
        raise FetchFailure('use-new-unlinked-artifact-output')
    return output


def new_output(output):
    output = check_output(output)
    output.mkdir(parents=True)
    return output


def verify_archive(output, pin, provenance):
    """Unpack the downloaded archive and bind it to the pin; the digest is checked on every use, cached or not."""
    directory = output / 'artifact'
    unpack(output / 'download.zip', directory)
    binary = directory / 'modelplan-credential-agent'
    actual = hashlib.sha256(binary.read_bytes()).hexdigest()
    descriptor = json.loads((directory / 'credential-agent.json').read_bytes())
    if (not isinstance(descriptor, dict) or actual != pin['sha256'] or descriptor.get('sha256') != pin['sha256']
            or type(descriptor.get('bytes')) is not int or descriptor['bytes'] != binary.stat().st_size):
        raise FetchFailure('independent-helper-pin-mismatch')
    (output / 'download-receipt.json').write_text(json.dumps(provenance, sort_keys=True) + '\n')
    return {'environment': {'MODELPLAN_CREDENTIAL_AGENT_ARTIFACT': str(directory),
                            'MODELPLAN_CREDENTIAL_AGENT_SHA256': pin['sha256']}, 'approval': provenance}


def cache_entry(cache_dir, pin):
    # One entry per approved triple (run, helper digest): a new pin is a new key, so a stale archive is never reused.
    return Path(cache_dir) / f'{pin["runID"]}-{pin["sha256"][:16]}' if cache_dir else None


def from_cache(entry, output, pin):
    """The receipt for a cached archive, or None. The archive is re-checked against the pin by verify_archive.

    The receipt holds only what is verified on this use (the pin and the digest check). The cached provenance
    record is never published: its source commit and any extra fields are unverified claims.
    """
    archive, record = entry / 'download.zip', entry / 'provenance.json'
    if not entry.is_dir() or any(p.is_symlink() or not p.is_file() for p in (archive, record)):
        return None
    if archive.stat().st_size > MAX_ARCHIVE or record.stat().st_size > 4096:
        return None
    provenance = json.loads(record.read_bytes())
    if not isinstance(provenance, dict) or any(provenance.get(k) != pin[k] for k in pin):
        return None
    new_output(output)
    shutil.copyfile(archive, Path(output) / 'download.zip')
    return {**pin, 'repository': REPOSITORY, 'artifactSource': 'cache'}


def store_cache(entry, output, provenance):
    try:
        entry.parent.mkdir(parents=True, exist_ok=True)
        staging = entry.parent / (entry.name + f'.tmp{os.getpid()}')
        shutil.rmtree(staging, ignore_errors=True)
        staging.mkdir()
        shutil.copyfile(output / 'download.zip', staging / 'download.zip')
        (staging / 'provenance.json').write_text(json.dumps(provenance, sort_keys=True) + '\n')
        shutil.rmtree(entry, ignore_errors=True)
        os.replace(staging, entry)
    except OSError:
        pass  # a cache write never fails the fetch


def acquire(output, *, pin_path=DEFAULT_PIN, github=None, cache_dir=None):
    pin = approval(Path(pin_path))  # No network or build is possible without reviewed inputs.
    entry = cache_entry(cache_dir, pin)
    check_output(output)  # refuse an existing output before any cache or network work; its contents are never touched
    if entry is not None:
        try:
            provenance = from_cache(entry, output, pin)
            if provenance is not None:
                return verify_archive(Path(output).absolute(), pin, provenance)
        except (OSError, ValueError, zipfile.BadZipFile):
            # A corrupt or mismatching entry is dropped; the fetch below starts again on a fresh output.
            shutil.rmtree(entry, ignore_errors=True)
            shutil.rmtree(Path(output).absolute(), ignore_errors=True)  # check_output proved it did not exist, so it is ours
    github = github or GitHub()
    prefix = f'repos/{REPOSITORY}/actions/runs/{pin["runID"]}'
    run = github.api(prefix)
    if (not isinstance(run, dict) or str(run.get('id')) != pin['runID']
            or (run.get('repository') or {}).get('full_name') != REPOSITORY
            or (run.get('head_repository') or {}).get('full_name') != REPOSITORY
            or run.get('head_branch') != 'main' or run.get('event') not in ('push', 'workflow_dispatch')
            or run.get('status') != 'completed' or run.get('conclusion') != 'success'
            or not isinstance(run.get('head_sha'), str) or re.fullmatch('[0-9a-f]{40}', run['head_sha']) is None):
        raise FetchFailure('untrusted-or-unsuccessful-producer-run')
    listing = github.api(prefix + '/artifacts?per_page=100')
    if (not isinstance(listing, dict) or type(listing.get('total_count')) is not int
            or not 0 <= listing['total_count'] <= 100 or not isinstance(listing.get('artifacts'), list)):
        raise FetchFailure('ambiguous-artifact-inventory')
    matches = [a for a in listing['artifacts'] if a.get('name') == pin['artifactName']]
    if len(matches) > 1:
        raise FetchFailure('approved-artifact-not-unique')
    artifact = matches[0] if matches else None
    if artifact is not None and artifact.get('expired') is True:
        artifact = None
    if artifact is not None and (type(artifact.get('id')) is not int or artifact['id'] <= 0
            or type(artifact.get('size_in_bytes')) is not int or not 0 < artifact['size_in_bytes'] <= MAX_ARCHIVE
            or (artifact.get('workflow_run') or {}).get('id') != run['id']):
        raise FetchFailure('invalid-or-expired-approved-artifact')
    route, accept, source, identity = None, None, 'actions-artifact', None
    if artifact is not None:
        route, identity = f'repos/{REPOSITORY}/actions/artifacts/{artifact["id"]}/zip', artifact['id']
    else:
        short = pin['sha256'][:8]
        asset = github.release_asset(f'credential-helper-{short}', f'u7-credential-helper-{short}.zip')
        if (not isinstance(asset, dict) or type(asset.get('id')) is not int or asset['id'] <= 0
                or type(asset.get('size')) is not int or not 0 < asset['size'] <= MAX_ARCHIVE):
            raise FetchFailure('approved-artifact-missing-or-expired', getattr(github, 'release_error', ''))
        route, accept, source, identity = f'repos/{REPOSITORY}/releases/assets/{asset["id"]}', 'application/octet-stream', 'release-asset', asset['id']
    output = new_output(output)
    archive = output / 'download.zip'
    github.download(route, archive, accept) if accept else github.download(route, archive)
    provenance = {**pin, 'repository': REPOSITORY, 'sourceCommit': run['head_sha'], 'artifactID': identity, 'artifactSource': source}
    result = verify_archive(output, pin, provenance)
    if entry is not None:
        store_cache(entry, output, provenance)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--pin', type=Path, default=DEFAULT_PIN)
    parser.add_argument('--github-env', type=Path)
    parser.add_argument('--cache-dir', type=Path, default=os.environ.get('MODELPLAN_FETCH_CACHE') or None,
                        help='reuse a verified archive per approved pin; the digest is re-checked on every use')
    args = parser.parse_args()
    try:
        result = acquire(args.output, pin_path=args.pin, cache_dir=args.cache_dir)
        if args.github_env is not None:
            with args.github_env.open('a') as output:
                for key, value in result['environment'].items():
                    output.write(key + '=' + value + '\n')
        print(json.dumps(result['approval'], sort_keys=True))
    except (OSError, ValueError, TypeError, KeyError, AttributeError, zipfile.BadZipFile) as error:
        category = str(error) if isinstance(error, FetchFailure) else 'invalid-artifact-data'
        detail = getattr(error, 'detail', '')
        parser.exit(1, 'Credential artifact fetch failed: ' + category + (' (' + detail + ')' if detail else '') + '\n')


if __name__ == '__main__':
    main()
