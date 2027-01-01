#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Check the sealed helper and its source identity before handing the app to signing."""
import argparse
import hashlib
import json
import plistlib
import re
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from source_cli import MINIMUM, PIN, app_version, owner_version

EXCEPTION = 'release/engine-pin-exceptions.json'
PATH_LIMIT = 20
VERSION = r'(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)'


def git(repo, *args):
    return subprocess.run(['git', '-C', str(repo), *args], stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE, text=True, check=False)


def first_parent(repo, merge):
    """The base the pull request is judged against: the first parent of the checked merge commit of this head."""
    if not re.fullmatch(r'[0-9a-f]{40}', merge or ''):
        raise ValueError('missing pull request merge commit')
    listed = git(repo, 'rev-list', '--parents', '-n', '1', merge)
    head = git(repo, 'rev-parse', '--verify', 'HEAD')
    commits = listed.stdout.split()
    if listed.returncode or head.returncode or len(commits) != 3 or commits[2] != head.stdout.strip():
        raise ValueError('merge commit is not a merge of the checked out pull request head')
    return commits[1]


def requires_check(repo, event, merge):
    pr = event.get('pull_request')
    if not isinstance(pr, dict):
        raise ValueError('missing pull request context')
    labels = {x.get('name') for x in pr.get('labels', []) if isinstance(x, dict)}
    branch = pr.get('head', {}).get('ref', '')
    title = pr.get('title', '').strip().lower()
    candidate = ('release-candidate' in labels or branch.startswith(('candidate/', 'release-candidate/'))
                 or title.startswith(('release candidate:', 'release-candidate:')))
    # Not the event's base.sha: it can predate a re-pin on main that the head has since merged.
    diff = git(repo, 'diff', '--quiet', first_parent(repo, merge) + '...HEAD', '--', PIN)
    if diff.returncode not in (0, 1):
        raise ValueError('cannot compare pull request pin against base')
    return candidate or diff.returncode == 1


def assert_pin_matches(repo, pin=None, *, exact=False, commit="HEAD"):
    try:
        raw = git(repo, 'show', f'{commit}:{PIN}').stdout if commit != 'HEAD' else Path(pin or Path(repo) / PIN).read_text()
        version = json.loads(raw)['version']
    except (OSError, ValueError, KeyError, TypeError) as error:
        raise ValueError('invalid native CLI pin') from error
    if not isinstance(version, str) or not re.fullmatch(VERSION, version):
        raise ValueError('invalid native CLI pin version')
    try:
        source = git(repo, 'show', f'{commit}:{MINIMUM}').stdout if commit != 'HEAD' else (Path(repo) / MINIMUM).read_text()
    except OSError as error:
        raise ValueError('missing app minimum CLI version') from error
    matches = re.findall(r'\bminimumAppServerVersion\s*=\s*"(' + VERSION + r')"', source)
    if len(matches) != 1:
        raise ValueError('invalid app minimum CLI version')
    minimum = matches[0][0]
    if tuple(map(int, version.split('.'))) < tuple(map(int, minimum.split('.'))):
        raise ValueError('pinned CLI version is older than the app minimum ' + minimum)
    tag = 'refs/tags/v' + version
    resolved = git(repo, 'rev-parse', '--verify', tag + '^{commit}')
    if resolved.returncode:
        raise ValueError('pinned CLI release tag is unavailable')
    pin_commit = resolved.stdout.strip()
    tree = git(repo, 'rev-parse', '--verify', commit + ':cli')
    # Keep the full tree identity for reviewed exceptions, but compare shipped paths only.
    diff = git(repo, 'diff', '--name-only', '-z', '--no-renames', pin_commit, commit, '--', 'cli/',
               ':(exclude,glob)cli/**/*_test.go', ':(exclude,glob)cli/**/testdata/**')
    if tree.returncode or diff.returncode:
        raise ValueError('cannot compare candidate CLI with pinned tag')
    paths = sorted(diff.stdout.split('\0')[:-1])
    candidate_tree = tree.stdout.strip()
    relationship = 'differs from' if paths else 'matches'
    summary = (f'candidate cli/ {relationship} pinned CLI tag v{version} ({pin_commit})\n'
               f'candidate CLI tree: {candidate_tree}\n'
               f'changed paths ({len(paths)}):\n' + '\n'.join(paths[:PATH_LIMIT]))
    if len(paths) > PATH_LIMIT:
        summary += f'\n... and {len(paths) - PATH_LIMIT} more'
    action = (f'Cut a CLI release and re-pin, or record the reviewed older engine in {EXCEPTION} '
              'with pin_commit, candidate_cli_tree, changed_paths (all paths sorted), '
              'reason and missing_claimed_fixes.')
    try:
        record = read_exception(repo, commit)
    except ValueError as error:
        raise ValueError(f'{error}\n{summary}\n{action}') from error
    if record is None or exact:
        if not paths:
            return 'candidate CLI tree matches pinned tag'
        raise ValueError(f'{summary}\n{action}')
    if (not paths or not isinstance(record, dict) or record.get('pin_commit') != pin_commit
            or record.get('candidate_cli_tree') != candidate_tree or record.get('changed_paths') != paths):
        raise ValueError(f'stale engine pin exception in {EXCEPTION}\n{summary}\n{action}')
    reason = record.get('reason')
    fixes = record.get('missing_claimed_fixes')
    if (not isinstance(reason, str) or not reason.strip() or not isinstance(fixes, list)
            or not fixes or any(not isinstance(fix, str) or not fix.strip() for fix in fixes)):
        raise ValueError(f'invalid engine pin exception in {EXCEPTION}\n{summary}\n{action}')
    return (f'accepted reviewed older engine v{version} ({pin_commit}): {reason}\n'
            'missing claimed fixes:\n' + '\n'.join(fixes))


def read_exception(repo, commit='HEAD'):
    """Only a record committed with the candidate can authorize its older engine."""
    entry = git(repo, 'ls-tree', commit, '--', EXCEPTION)
    if entry.returncode:
        raise ValueError('cannot inspect engine pin exception')
    if not entry.stdout:
        return None
    record = git(repo, 'show', f'{commit}:{EXCEPTION}')
    if record.returncode:
        raise ValueError('cannot read engine pin exception')
    try:
        return json.loads(record.stdout)
    except ValueError as error:
        raise ValueError(f'invalid engine pin exception in {EXCEPTION}') from error

HELPER = Path('Contents/Helpers/modelplan')
HELPER_HASH = Path('Contents/Resources/modelplan.sha256')


def run_helper_version(helper):
    with tempfile.TemporaryDirectory(prefix='cli-helper-') as home:
        environment = {'HOME': home, 'CFFIXED_USER_HOME': home, 'MODELPLAN_CACHE': home + '/cache',
                       'XDG_CONFIG_HOME': home + '/config', 'PATH': '/usr/bin:/bin', 'NO_COLOR': '1',
                       'TMPDIR': home + '/'}
        try:
            result = subprocess.run([str(helper), 'version'], stdin=subprocess.DEVNULL,
                                    stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                    env=environment, timeout=20, check=True)
        except (OSError, subprocess.SubprocessError) as error:
            raise ValueError('bundled helper could not report its version') from error
    return result.stdout.decode('utf-8', 'replace')


def cli_provenance(info, source_commit, version):
    if not re.fullmatch(r'[0-9a-f]{40}', source_commit or '') or info.get('ModelPlanPublicSource') != source_commit:
        raise ValueError('App source differs from expected source SHA')
    if 'ModelPlanHelperVersion' in info:
        if info['ModelPlanHelperVersion'] != version or version != app_version(source_commit):
            raise ValueError('App release version differs from the helper')
        hashes = info.get('ModelPlanSourceHelperSHA256ByArchitecture')
        if not isinstance(hashes, dict) or set(hashes) != {'arm64', 'x86_64'} or any(
                not re.fullmatch(r'[0-9a-f]{64}', str(value)) for value in hashes.values()):
            raise ValueError('invalid helper source hashes')
    elif not re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+\+owner\.' + source_commit[:12], version):
        raise ValueError('App source version differs from the helper')
    elif 'ModelPlanSourceHelperSHA256ByArchitecture' in info:
        raise ValueError('owner build carries release helper identity')
    if 'ModelPlanSourceHelperSHA256' in info:
        raise ValueError('legacy helper identity')
    return {'cliOrigin': 'source', 'cliVersion': version, 'cliSourceCommit': source_commit}


def assert_helper_matches(app, source_sha, *, engine=None, owner_base=None):
    helper = app / HELPER
    if helper.is_symlink() or not helper.is_file() or not 0 < helper.stat().st_size <= 128 * 1024 * 1024:
        raise ValueError('bundled helper is missing, linked or oversized')
    digest = hashlib.sha256(helper.read_bytes()).hexdigest()
    record = app / HELPER_HASH
    if record.is_symlink() or not record.is_file() or record.read_text().strip() != digest:
        raise ValueError('bundled helper does not match its recorded hash')
    info_path = app / 'Contents/Info.plist'
    if info_path.is_symlink() or info_path.stat().st_size > 65536:
        raise ValueError('invalid bundle metadata')
    info = plistlib.loads(info_path.read_bytes())
    if not isinstance(info, dict) or info.get('ModelPlanBundledHelperSHA256') != digest:
        raise ValueError('bundled helper does not match the App metadata hash')
    if info.get('ModelPlanPublicSource') != source_sha:
        raise ValueError('App source differs from expected source SHA')
    if engine is None:
        if 'ModelPlanHelperVersion' in info:
            raise ValueError('owner build carries a release helper identity')
        version = owner_version(owner_base, source_sha)
    else:
        version = app_version(source_sha)
        if engine['sourceCommit'] != source_sha or engine['version'] != version:
            raise ValueError('engine record differs from expected source SHA or version')
        if info.get('ModelPlanHelperVersion') != version:
            raise ValueError('candidate App lacks the expected release helper identity')
        if info.get('ModelPlanSourceHelperSHA256ByArchitecture') != engine['sourceSHA256ByArchitecture']:
            raise ValueError('App helper source hashes differ from the build')
        executable = app / 'Contents/MacOS/ModelPlan'
        data = executable.read_bytes()
        if any(value.encode() not in data for value in
               [version, source_sha, *engine['sourceSHA256ByArchitecture'].values()]):
            raise ValueError('App executable lacks the verified engine identity')
    cli_provenance(info, source_sha, version)
    if run_helper_version(helper) != f'modelplan {version}\n':
        raise ValueError('bundled helper reports a different version')
    return version


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--repo', type=Path, default=Path(__file__).resolve().parents[4])
    parser.add_argument('--event', type=Path)
    parser.add_argument('--merge', help='with --event: the checked merge commit of the pull request head')
    parser.add_argument('--force', action='store_true')
    parser.add_argument('--release-candidate', action='store_true',
                        help='enforce the source tree gate for an official release candidate')
    parser.add_argument('--app', type=Path, help='packaged App to verify')
    parser.add_argument('--pin', type=Path, help='override the native pin for a tree comparison')
    parser.add_argument('--source-sha', help='with --app: require a helper built from this full commit')
    parser.add_argument('--require-release-identity', action='store_true',
                        help='with --app: require the release helper version/source records in Info.plist')
    parser.add_argument('--commit', default='HEAD', help='inspect the exact tree at a full commit SHA')
    parser.add_argument('--exact', action='store_true', help='require the pinned tree even with a reviewed exception')
    args = parser.parse_args()
    enforce = args.force or args.release_candidate
    try:
        if (args.app is None) != (args.source_sha is None):
            raise ValueError('--app and --source-sha must be supplied together')
        if args.app is not None:
            if enforce or args.event or args.pin or args.exact or args.commit != 'HEAD':
                raise ValueError('--app cannot be combined with a pin comparison')
            if args.require_release_identity:
                engine = json.loads((args.app.parent / 'engine.json').read_text())
                version = assert_helper_matches(args.app, args.source_sha, engine=engine)
            else:
                base = json.loads((args.repo / PIN).read_text())['version']
                version = assert_helper_matches(args.app, args.source_sha, owner_base=base)
            print(f'bundled helper is modelplan {version}')
            return 0
        elif args.require_release_identity:
            raise ValueError('--require-release-identity needs --app')
        if not enforce and args.event is None:
            raise ValueError('missing pull request event')
        if not enforce and not requires_check(args.repo, json.loads(args.event.read_text()), args.merge):
            print('not a release candidate or native CLI pin change')
            return 0
        if args.commit != 'HEAD' and (args.pin or not re.fullmatch(r'[a-f0-9]{40}', args.commit)):
            raise ValueError('--commit requires a full SHA and the committed pin')
        print(assert_pin_matches(args.repo, args.pin, exact=args.exact, commit=args.commit))
        return 0
    except (ValueError, OSError, KeyError, TypeError) as error:
        print('CLI pin consistency: ' + str(error), file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
