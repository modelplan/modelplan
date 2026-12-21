#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Verify all bundled Mach-O files, except the exact independently pinned helper.

D5 (no updater) stays the default: an app without an approved update configuration may not carry
Sparkle or a feed. D531 allows one exception, and only when the caller names the exact feed URL and
EdDSA public key the build was meant to carry: then Sparkle may sit at Contents/Frameworks only,
without its sandbox XPC services, and the Info.plist must not turn on profiling or silent installs.
"""
import argparse
import base64
import hashlib
import mmap
from pathlib import Path
import plistlib
import re
import subprocess

MAGIC = {bytes.fromhex(value) for value in (
    'feedface', 'cefaedfe', 'feedfacf', 'cffaedfe',
    'cafebabe', 'bebafeca', 'cafebabf', 'bfbafeca')}
HELPER = Path('Contents/Helpers/modelplan-credential-agent')
SPARKLE = Path('Contents/Frameworks/Sparkle.framework')
DEBUG_FEEL_PANEL = b'ModelPlanTEFeelTuningPanel'
# Keys whose value would send more than the version, or install without asking (D531 design, privacy).
FORBIDDEN_UPDATE_KEYS = ('SUEnableSystemProfiling', 'SUAutomaticallyUpdate', 'SUAllowsAutomaticUpdates')


def check_update_configuration(app, info, update):
    """None: D5, no updater at all. Otherwise (feed_url, public_key): exactly that updater."""
    sparkle_parts = [path for path in app.rglob('*')
                     if any(part.lower() == 'sparkle.framework' for part in path.relative_to(app).parts)]
    if update is None:
        if 'ModelPlanUpdateChannel' in info:
            raise ValueError('update channel is not allowed without the updater')
        if 'SUFeedURL' in info:
            raise ValueError('update feed is not allowed in v1')
        if sparkle_parts:
            raise ValueError('Sparkle framework is not allowed in v1')
        return
    feed, key = update
    if info.get('SUFeedURL') != feed or info.get('SUPublicEDKey') != key:
        raise ValueError('update feed or key differs from the approved update configuration')
    if not feed.startswith('https://') or '@' in feed or '?' in feed or '#' in feed:
        raise ValueError('update feed must be a plain HTTPS URL')
    try:
        if len(base64.b64decode(key, validate=True)) != 32:
            raise ValueError
    except ValueError:
        raise ValueError('update public key must be a 32-byte EdDSA key') from None
    # #1393 P1-1: the channel a copy reads before its user picks one; a beta build defaults to the beta feed.
    if info.get('ModelPlanUpdateChannel', 'stable') not in ('beta', 'stable'):
        raise ValueError('update channel must be beta or stable')
    for name in FORBIDDEN_UPDATE_KEYS:
        if info.get(name) is True:
            raise ValueError(f'{name} is not allowed')
    framework = app / SPARKLE
    if framework.is_symlink() or not framework.is_dir():
        raise ValueError('Sparkle framework missing from Contents/Frameworks')
    for path in sparkle_parts:
        relative = path.relative_to(app)
        if relative.parts[:3] != SPARKLE.parts:
            raise ValueError('Sparkle framework outside Contents/Frameworks')
        if 'XPCServices' in relative.parts:
            raise ValueError('Sparkle XPC services are only for sandboxed apps and must be removed')


def inspect(path):
    return subprocess.check_output(['xcrun', 'lipo', '-archs', str(path)], text=True, timeout=30).split()


def has_debug_feel_panel(path):
    with path.open('rb') as stream:
        if not stream.read(1):
            return False
        with mmap.mmap(stream.fileno(), 0, access=mmap.ACCESS_READ) as contents:
            return contents.find(DEBUG_FEEL_PANEL) >= 0


def validate(app, main, cli, approved_sha, inspector=inspect, update=None, *, expect_debug_feel_tuning=False):
    app, main, cli = Path(app), Path(main), Path(cli)
    if app.is_symlink() or not app.is_dir() or not re.fullmatch('[0-9a-f]{64}', approved_sha):
        raise ValueError('invalid app or independent helper pin')
    info = app / 'Contents/Info.plist'
    if info.is_symlink() or not info.is_file() or info.stat().st_size > 65536:
        raise ValueError('invalid bundle metadata')
    check_update_configuration(app, plistlib.loads(info.read_bytes()), update)
    helper = app / HELPER
    if helper.is_symlink() or not helper.is_file() or not 0 < helper.stat().st_size <= 32 * 1024 * 1024:
        raise ValueError('invalid pinned helper')
    if hashlib.sha256(helper.read_bytes()).hexdigest() != approved_sha:
        raise ValueError('credential helper pin mismatch')
    if 'arm64' not in inspector(helper):
        raise ValueError('pinned helper has no arm64 slice')
    required = {main, cli}
    for path in required:
        if path.is_symlink() or not path.is_file() or not path.resolve().is_relative_to(app.resolve()):
            raise ValueError('missing or linked app executable')
        if inspector(path) != ['arm64']:
            raise ValueError('app executable must contain exactly arm64')
    if has_debug_feel_panel(main) != expect_debug_feel_tuning:
        raise ValueError('missing TE feel tuning panel in debug bundle' if expect_debug_feel_tuning
                         else 'TE feel tuning panel in release bundle')

    for path in app.rglob('*'):
        if DEBUG_FEEL_PANEL.decode('ascii') in path.name and not expect_debug_feel_tuning:
            raise ValueError('TE feel tuning panel in release bundle')
        if path.is_symlink():
            try:
                target = path.resolve(strict=True)
            except OSError:
                raise ValueError('invalid bundle link') from None
            if not target.is_relative_to(app.resolve()):
                raise ValueError('external bundle link')
            continue
        if not path.is_file() or path == helper or path == main:
            continue
        with path.open('rb') as stream:
            magic = stream.read(4)
        if magic in MAGIC:
            if not expect_debug_feel_tuning and has_debug_feel_panel(path):
                raise ValueError('TE feel tuning panel in release bundle')
            if path not in required and inspector(path) != ['arm64']:
                raise ValueError('bundled executable must contain exactly arm64')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--app', required=True, type=Path)
    parser.add_argument('--main', required=True, type=Path)
    parser.add_argument('--approved-helper-sha256', required=True)
    parser.add_argument('--update-feed-url', help='D531: the exact SUFeedURL an updater build carries')
    parser.add_argument('--update-public-key-file', type=Path, help='D531: the committed EdDSA public key')
    parser.add_argument('--expect-debug-feel-tuning', action='store_true', help='local debug tuning build only')
    args = parser.parse_args()
    if (args.update_feed_url is None) != (args.update_public_key_file is None):
        parser.error('--update-feed-url and --update-public-key-file go together')
    update = None
    if args.update_feed_url is not None:
        update = (args.update_feed_url, args.update_public_key_file.read_text().strip())
    validate(args.app, args.main, args.app / 'Contents/Helpers/modelplan', args.approved_helper_sha256, update=update,
             expect_debug_feel_tuning=args.expect_debug_feel_tuning)
