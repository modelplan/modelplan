#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Hand a notarized build to the update feed (D531, D594).

Runs only in the feed job of .github/workflows/macos-release.yml (environment macos-update):

  receipt  check the sign job's build receipt (Developer ID, notarized, stapled, this version and build, this feed)
           and copy the archive under its never-reused feed name ModelPlan-<version>-<build>-arm64.zip

Uploading to the update host is manual for now (CR-1796701374): the owner uploads the reviewed draft files after
checking their SHA-256 digests (desktop/native/update/README.md).
"""
import argparse
import hashlib
import importlib.util
import json
from pathlib import Path
import re
import shutil

APP_ID = 'ai.modelplan.app'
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
    args = parser.parse_args(argv)
    name = receipt(args.artifact, args.version, args.build, args.feed, args.output)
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
