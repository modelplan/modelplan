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
from source_cli import PIN, app_version, owner_version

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
    parser.add_argument('--app', type=Path, required=True)
    parser.add_argument('--source-sha', required=True)
    parser.add_argument('--require-release-identity', action='store_true')
    args = parser.parse_args()
    if args.require_release_identity:
        engine = json.loads((args.app.parent / 'engine.json').read_text())
        version = assert_helper_matches(args.app, args.source_sha, engine=engine)
    else:
        base = json.loads((args.repo / PIN).read_text())['version']
        version = assert_helper_matches(args.app, args.source_sha, owner_base=base)
    print(f'bundled helper is modelplan {version}')


if __name__ == '__main__':
    main()
