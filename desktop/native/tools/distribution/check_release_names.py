#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""D57/D321: the packaged app is one product named ModelPlan.

Checks a packaged .app: its folder, executable, bundle identifier and edition, and that no
file in the bundle (Info.plist, localized strings, notices or executable bytes) still carries
the retired product name. Internal Swift module names are not product names and are allowed.
"""
import argparse
import plistlib
import sys
from pathlib import Path

APP_NAME = 'ModelPlan.app'
EXECUTABLE = 'ModelPlan'
BUNDLE_ID = 'ai.modelplan.app'
DISPLAY_NAMES = {'official': 'ModelPlan', 'neutral': 'ModelPlan (self-built)'}
# The retired user-visible names, in every spelling a bundle could carry them.
FORBIDDEN = [s.encode('utf-8') for s in ('ModelPlan Community', 'ModelPlan-Community', '社区版')]
FORBIDDEN += [s.encode('utf-16-le') for s in ('ModelPlan Community', '社区版')]
FORBIDDEN += [s.encode('utf-16-be') for s in ('ModelPlan Community', '社区版')]


OFFICIAL_DOCK = 'ModelPlanOfficialDock_ModelPlanOfficialDock.bundle'
# P2-26: what the native TE deck draws with. An official app without one of these files opens with the retired web hull.
TE_MARKS = 'ModelPlanTEMarks_ModelPlanTEMarks.bundle'
TE_VISUALS = 'ModelPlanTEShellVisuals_ModelPlanTEShellVisuals.bundle'
TE_LAYOUT = 'ModelPlanTEWindowLayout_ModelPlanTEWindowLayout.bundle'
TE_DECK_FILES = {
    TE_MARKS: ('logo/ring-silver-ink-32.svg', 'logo/ring-black-ink-32.svg'),
    TE_VISUALS: ('Scenes/silver.scene.json', 'Scenes/black.scene.json'),
    TE_LAYOUT: ('deck.layout.json',),
}
TRAY_BUNDLE = 'ModelPlanAppIntegration_ModelPlanAppIntegration.bundle'
TRAY_FILES = ('tray.png', 'tray@2x.png')
TE_TRAY_FILES = ('menubar-mark-v2-16.png', 'menubar-mark-v2-32.png')


def reserved_art(app):
    """Reserved-licence artwork files in the bundle: the official icon, Dock bundle and menu-bar template."""
    resources = Path(app) / 'Contents/Resources'
    found = [f'Contents/Resources/{name}' for name in ('AppIcon.icns', OFFICIAL_DOCK, TE_MARKS, TE_VISUALS)
             if (resources / name).exists()]
    tray = resources / TRAY_BUNDLE
    if tray.is_dir():
        found += sorted(str(p.relative_to(app)) for p in tray.rglob('*') if p.name in TRAY_FILES)
    for name in TE_TRAY_FILES:
        template = resources / 'TE' / name
        if template.exists() or template.is_symlink():
            found.append(str(template.relative_to(app)))
    return found


def missing_deck_files(app):
    """Files of the native deck that are absent or empty, in both SwiftPM bundle layouts (flat, or Contents/Resources)."""
    resources = Path(app) / 'Contents/Resources'
    missing = []
    for bundle, files in TE_DECK_FILES.items():
        for name in files:
            places = (resources / bundle / name, resources / bundle / 'Contents/Resources' / name)
            if not any(place.is_file() and place.stat().st_size for place in places):
                missing.append(f'Contents/Resources/{bundle}/{name}')
    return missing


def problems(app, edition):
    found = []
    app = Path(app)
    if app.name != APP_NAME:
        found.append(f'app folder is {app.name!r}, not {APP_NAME!r}')
    try:
        info = plistlib.loads((app / 'Contents/Info.plist').read_bytes())
    except (OSError, ValueError) as error:
        return found + [f'unreadable Info.plist: {error}']
    expected = {'CFBundleName': 'ModelPlan', 'CFBundleExecutable': EXECUTABLE, 'CFBundleIdentifier': BUNDLE_ID,
                'CFBundleDisplayName': DISPLAY_NAMES[edition], 'ModelPlanEdition': edition}
    for key, value in expected.items():
        if info.get(key) != value:
            found.append(f'Info.plist {key} is {info.get(key)!r}, not {value!r}')
    for key, value in info.items():
        if isinstance(value, str) and 'community' in value.lower():
            found.append(f'Info.plist {key} still says {value!r}')
    if not (app / 'Contents/MacOS' / EXECUTABLE).is_file():
        found.append(f'missing Contents/MacOS/{EXECUTABLE}')
    # Every edition links reserved drawing code, so every bundle carries the reserved licence.
    if not (app / 'Contents/Resources/VISUAL-LICENSE.md').is_file():
        found.append('missing VISUAL-LICENSE.md')
    reserved = reserved_art(app)
    if edition == 'neutral' and reserved:
        found.append('neutral edition carries reserved artwork: ' + ', '.join(reserved))
    if edition == 'official':
        for required in ('Contents/Resources/AppIcon.icns', 'Contents/Resources/' + OFFICIAL_DOCK):
            if required not in reserved:
                found.append('official edition without ' + required)
        found += ['official edition without ' + name for name in missing_deck_files(app)]
    for path in sorted(p for p in app.rglob('*') if p.is_file() and not p.is_symlink()):
        data = path.read_bytes()
        for needle in FORBIDDEN:
            if needle in data:
                found.append(f'{path.relative_to(app)} contains a retired product name')
                break
    return found


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--app', required=True, type=Path)
    parser.add_argument('--edition', required=True, choices=sorted(DISPLAY_NAMES))
    args = parser.parse_args(argv)
    found = problems(args.app, args.edition)
    for line in found:
        print('release names: ' + line, file=sys.stderr)
    if found:
        return 1
    print(f'release names ok: {args.app.name} ({args.edition})')
    return 0


if __name__ == '__main__':
    sys.exit(main())
