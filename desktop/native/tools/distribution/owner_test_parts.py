#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Owner test package parts (D665, R1393-6b; closes SOL-1393-12/-13 and the #1594 exposure).

The owner test app (cockpit entry open) never exists outside the protected sign job of macos-release.yml, so it never
becomes an Actions artifact, which any signed-in reader of this public repository can download.

The build job (dependency code, no secret) packages with `package-neutral.sh --owner-test-parts`: the executable carries
the cockpit build pin, but the entry is closed (ModelPlanCockpitEntryEnabled false, no ModelPlanOwnerTestBuild, no
Resources/Cockpit). Beside it lies the cockpit page, built from public source. `check-parts` proves the pair is not a
runnable owner test app before the build job uploads it. The sign job (environment macos-release, no dependency code)
`assemble`s the owner test app from the parts: it re-checks them, checks the page against the pin compiled into the
executable and the official page's reserved visuals against this commit, then adds the page and opens the entry, exactly
as `package-neutral.sh --owner-test` does. Only the system Python and the repository's own check-bundle-pins.py run.

  check-parts   --parts DIR                         (DIR holds ModelPlan.app and Cockpit/<edition>)
  check-archive --archive ZIP                       (the parts zip, before it is unpacked)
  assemble      --parts DIR --output DIR [--repo R] (writes OUTPUT/ModelPlan.app)
"""
import argparse
import importlib.util
import json
import plistlib
import posixpath
import shutil
import stat
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
APP = 'ModelPlan.app'
COCKPIT = 'Cockpit'
OWNER_KEYS = ('ModelPlanOwnerTestBuild',)
ENTRY = 'ModelPlanCockpitEntryEnabled'


class PartsError(Exception):
    pass


def _pins_module(repo):
    path = Path(repo) / 'desktop/native/ModelPlanCockpitWeb/check-bundle-pins.py'
    spec = importlib.util.spec_from_file_location('check_bundle_pins', path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _no_links(root):
    for path in [root, *root.rglob('*')]:
        if path.is_symlink():
            raise PartsError('linked part: ' + str(path.relative_to(root.parent)))


def _info(app):
    path = app / 'Contents/Info.plist'
    if path.is_symlink() or not path.is_file():
        raise PartsError('missing Info.plist')
    return plistlib.loads(path.read_bytes())


def check_parts(parts, repo=ROOT):
    """The parts are a closed app plus the page its executable is pinned to; never a runnable owner test app."""
    parts = Path(parts)
    if not parts.is_dir() or parts.is_symlink():
        raise PartsError('parts directory missing')
    names = sorted(p.name for p in parts.iterdir() if p.name != '__MACOSX')
    if names != [COCKPIT, APP]:
        raise PartsError('parts must be exactly ModelPlan.app and Cockpit, found ' + ', '.join(names))
    app = parts / APP
    if app.is_symlink():
        raise PartsError('linked app')
    info = _info(app)
    if info.get(ENTRY) is not False:
        raise PartsError('the parts app must keep the cockpit entry closed')
    for key in OWNER_KEYS:
        if key in info:
            raise PartsError('the parts app must not carry ' + key)
    resources = app / 'Contents/Resources'
    for name in (COCKPIT, 'build-edition.json'):
        if (resources / name).exists() or (resources / name).is_symlink():
            raise PartsError('the parts app must not ship ' + name)
    edition = 'official' if info.get('ModelPlanEdition') == 'official' else 'community'
    cockpit = parts / COCKPIT
    _no_links(cockpit)
    editions = sorted(p.name for p in cockpit.iterdir())
    if editions != [edition]:
        raise PartsError(f'Cockpit must hold exactly the {edition} edition, found ' + ', '.join(editions))
    pins = _pins_module(repo)
    try:
        pin, files = pins.inventory(cockpit / edition, edition)
    except (ValueError, OSError, KeyError) as error:
        raise PartsError('cockpit page: ' + str(error)) from None
    executable = app / 'Contents/MacOS/ModelPlan'
    if executable.is_symlink() or not executable.is_file() or pin.encode() not in executable.read_bytes():
        raise PartsError('the executable does not carry the build pin of this cockpit page')
    return {'edition': edition, 'manifestSHA256': pin, 'files': len(files)}


def check_archive(archive):
    """Only ModelPlan.app/ and Cockpit/ (and archive metadata); links stay inside the app; none in the page."""
    with zipfile.ZipFile(archive) as bundle:
        entries = bundle.infolist()
        if not entries or len(entries) > 20000 or sum(x.file_size for x in entries) > 1024 ** 3:
            raise PartsError('parts archive exceeds size/entry limits')
        seen = set()
        for item in entries:
            path = item.filename
            if path in seen or path.startswith('/') or '..' in path.split('/') or '\\' in path:
                raise PartsError('unsafe or duplicate archive path')
            seen.add(path)
            if not path.startswith((APP + '/', COCKPIT + '/', '__MACOSX/')):
                raise PartsError('only ModelPlan.app, Cockpit and archive metadata are permitted')
            if stat.S_ISLNK(item.external_attr >> 16):
                target = bundle.read(item).decode('utf-8')
                resolved = posixpath.normpath(posixpath.join(posixpath.dirname(path), target))
                if not path.startswith(APP + '/') or target.startswith('/') or not resolved.startswith(APP + '/'):
                    raise PartsError('archive link outside ModelPlan.app')
        if APP + '/Contents/Info.plist' not in seen:
            raise PartsError('missing app Info.plist')


def assemble(parts, output, repo=ROOT):
    """Write OUTPUT/ModelPlan.app: the parts app with its pinned page and the entry open (package-neutral --owner-test)."""
    parts, output = Path(parts), Path(output)
    checked = check_parts(parts, repo)
    edition = checked['edition']
    pins = _pins_module(repo)
    reserved_prefix, listed = pins.register(Path(repo))
    _, files = pins.inventory(parts / COCKPIT / edition, edition)
    try:
        pins.check_register(Path(repo), edition, files, reserved_prefix, listed)
    except ValueError as error:
        raise PartsError('cockpit page: ' + str(error)) from None
    if output.exists() or output.is_symlink():
        raise PartsError('output exists; refusing overwrite')
    output.mkdir(parents=True)
    app = output / APP
    shutil.copytree(parts / APP, app, symlinks=True)
    resources = app / 'Contents/Resources'
    shutil.copytree(parts / COCKPIT / edition, resources / COCKPIT, symlinks=True)
    (resources / 'build-edition.json').write_text('{"edition": "%s", "stage": "owner-test"}\n' % edition)
    info_path = app / 'Contents/Info.plist'
    info = _info(app)
    info[ENTRY] = True
    info['ModelPlanOwnerTestBuild'] = True
    info_path.write_bytes(plistlib.dumps(info, fmt=plistlib.FMT_XML))
    # The finished app ships exactly the page whose pin its executable carries.
    pin, shipped = pins.inventory(resources / COCKPIT, edition)
    if pin != checked['manifestSHA256'] or shipped != files:
        raise PartsError('assembled page differs from the checked parts')
    return {**checked, 'app': str(app)}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('stage', choices=('check-parts', 'check-archive', 'assemble'))
    parser.add_argument('--parts', type=Path)
    parser.add_argument('--archive', type=Path)
    parser.add_argument('--output', type=Path)
    parser.add_argument('--repo', type=Path, default=ROOT)
    args = parser.parse_args(argv)
    try:
        if args.stage == 'check-archive':
            if not args.archive:
                parser.error('--archive is required')
            check_archive(args.archive); result = {'archive': 'ok'}
        elif args.stage == 'check-parts':
            if not args.parts:
                parser.error('--parts is required')
            result = check_parts(args.parts, args.repo)
        else:
            if not args.parts or not args.output:
                parser.error('--parts and --output are required')
            result = assemble(args.parts, args.output, args.repo)
    except (PartsError, zipfile.BadZipFile) as error:
        print(f'owner test parts: {error}', file=sys.stderr)
        return 1
    print(json.dumps(result, indent=2))
    return 0


if __name__ == '__main__':
    sys.exit(main())
