#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""D531: the one Sparkle feed for ModelPlan updates (stable and beta in one file).

Sparkle 2 channels: an item without <sparkle:channel> reaches everyone; an item tagged
<sparkle:channel>beta</sparkle:channel> reaches only copies whose updater allows "beta"
(Settings > About > Update channel). One file means one cache entry, one rollback place and
no way for a beta build to land in a stable-only feed by picking the wrong file.

Rules enforced here, before anything is uploaded:
- every URL is credential-free HTTPS, the feed's own <link> is the configured feed;
- every enclosure carries a 64-byte EdDSA signature and a positive length;
- CFBundleVersion strictly increases over every item already published, on any channel,
  so a rollback is always "publish the old code as a new, higher build", never a downgrade;
- no sparkle:releaseNotesLink (Sparkle would load a remote page in a web view); notes are
  inline <description xml:lang> text, escaped, English and Simplified Chinese;
- at most MAX_ITEMS items are kept, newest first.

`withdraw` removes one build from the feed (rollback step one); copies that already
installed it keep it until the next, higher build is published.

`sign` signs the archive with the SPARKLE_ED25519_PRIVATE_KEY environment secret through
release.py's sign_archive (key on stdin only, verified against the app's own SUPublicEDKey)
and writes the merged feed. Nothing here uploads; publication is a separate, reviewed step.
"""
import argparse
import base64
import email.utils
import importlib.util
import plistlib
import re
import subprocess
import sys
import tempfile
from pathlib import Path
from urllib.parse import urlparse
import xml.etree.ElementTree as ET

NS = 'http://www.andymatuschak.org/xml-namespaces/sparkle'
ET.register_namespace('sparkle', NS)
XML_LANG = '{http://www.w3.org/XML/1998/namespace}lang'
CHANNELS = ('stable', 'beta')
MAX_ITEMS = 20
MINIMUM_SYSTEM = '15.0'


def https_url(value):
    url = urlparse(value or '')
    if url.scheme != 'https' or not url.hostname or url.username or url.password or url.fragment or url.query:
        raise ValueError('A plain credential-free HTTPS URL is required')
    return value


def build_version(value):
    if not isinstance(value, str) or not re.fullmatch(r'[0-9]+(?:\.[0-9]+){0,2}', value):
        raise ValueError('Invalid numeric build version')
    parts = tuple(map(int, value.split('.')))
    return parts + (0,) * (3 - len(parts))


def short_version(value):
    if not isinstance(value, str) or not re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+(?:-(?:beta|rc)\.[0-9]+)?', value):
        raise ValueError('Invalid display version')
    return value


def signature_ok(value):
    try:
        return len(base64.b64decode(value or '', validate=True)) == 64
    except ValueError:
        return False


def empty_feed(feed):
    rss = ET.Element('rss', version='2.0')
    channel = ET.SubElement(rss, 'channel')
    ET.SubElement(channel, 'title').text = 'ModelPlan for macOS'
    ET.SubElement(channel, 'link').text = feed
    ET.SubElement(channel, 'language').text = 'en'
    return rss


def parse_feed(data, feed):
    """The published feed, validated item by item. None (first publication) gives an empty feed."""
    https_url(feed)
    if data is None:
        return empty_feed(feed)
    if len(data) > 4 * 1024 * 1024:
        raise ValueError('Feed exceeds size limit')
    rss = ET.fromstring(data)
    channels = rss.findall('channel')
    if rss.tag != 'rss' or len(channels) != 1:
        raise ValueError('Invalid feed')
    channel = channels[0]
    if channel.findtext('link') != feed:
        raise ValueError('Feed URL mismatch')
    seen = set()
    for item in channel.findall('item'):
        version = build_version(item.findtext(f'{{{NS}}}version'))
        if version in seen:
            raise ValueError('Duplicate build version in feed')
        seen.add(version)
        tag = item.findtext(f'{{{NS}}}channel')
        if tag not in (None, 'beta'):
            raise ValueError('Unknown channel in feed')
        if item.find(f'{{{NS}}}releaseNotesLink') is not None:
            raise ValueError('Remote release-notes links are not allowed')
        enclosure = item.find('enclosure')
        if enclosure is None or not signature_ok(enclosure.get(f'{{{NS}}}edSignature')):
            raise ValueError('Feed item without a valid EdDSA signature')
        https_url(enclosure.get('url'))
        if not re.fullmatch(r'[1-9][0-9]*', enclosure.get('length', '')):
            raise ValueError('Feed item archive length invalid')
    return rss


def items(rss):
    return rss.find('channel').findall('item')


def add_item(previous, *, feed, version, display_version, channel, archive_url, length, signature,
             notes_en, notes_zh, published=None):
    """The feed bytes with one new, signed build added on top."""
    if channel not in CHANNELS:
        raise ValueError('Unsupported update channel')
    new = build_version(version); short_version(display_version); https_url(archive_url)
    if not signature_ok(signature):
        raise ValueError('A 64-byte EdDSA signature is required')
    if not isinstance(length, int) or length <= 0:
        raise ValueError('A nonempty archive is required')
    for text in (notes_en, notes_zh):
        if not isinstance(text, str) or not text.strip() or len(text) > 8000:
            raise ValueError('Release notes in English and Chinese are required (max 8000 characters each)')
    rss = parse_feed(previous, feed)
    old = items(rss)
    if any(build_version(item.findtext(f'{{{NS}}}version')) >= new for item in old):
        raise ValueError('Build version must increase beyond every published build (any channel)')
    item = ET.Element('item')
    ET.SubElement(item, 'title').text = 'ModelPlan ' + display_version
    ET.SubElement(item, 'pubDate').text = email.utils.format_datetime(published) if published else email.utils.formatdate(usegmt=True)
    ET.SubElement(item, f'{{{NS}}}version').text = version
    ET.SubElement(item, f'{{{NS}}}shortVersionString').text = display_version
    ET.SubElement(item, f'{{{NS}}}minimumSystemVersion').text = MINIMUM_SYSTEM
    if channel == 'beta':
        ET.SubElement(item, f'{{{NS}}}channel').text = 'beta'
    # Plain text in an element: ElementTree escapes it, so notes can never inject markup.
    for lang, text in (('en', notes_en), ('zh-Hans', notes_zh), ('zh-Hant', notes_zh)):
        description = ET.SubElement(item, 'description', {XML_LANG: lang})
        description.text = text.strip()
    ET.SubElement(item, 'enclosure', {'url': archive_url, 'length': str(length),
                                      'type': 'application/octet-stream', f'{{{NS}}}edSignature': signature})
    channel_element = rss.find('channel')
    for each in old:
        channel_element.remove(each)
    kept = sorted(old + [item], key=lambda each: build_version(each.findtext(f'{{{NS}}}version')), reverse=True)
    for each in kept[:MAX_ITEMS]:
        channel_element.append(each)
    return ET.tostring(rss, encoding='utf-8', xml_declaration=True)


def withdraw(previous, *, feed, version):
    """Rollback step one: take a bad build out of the feed so no further copy is offered it."""
    rss = parse_feed(previous, feed)
    target = build_version(version)
    matches = [item for item in items(rss) if build_version(item.findtext(f'{{{NS}}}version')) == target]
    if len(matches) != 1:
        raise ValueError('That build is not in the feed')
    rss.find('channel').remove(matches[0])
    return ET.tostring(rss, encoding='utf-8', xml_declaration=True)


def archive_url_for(download_base, display_version, version):
    return f'{https_url(download_base).rstrip("/")}/ModelPlan-{display_version}-{version}-arm64.zip'


def verify_retained(rss, download_base, verify):
    """R1393-3: every build the new feed keeps must be one this pipeline published: its archive sits on the update host
    under the name of its own version and build, and its EdDSA signature verifies against the app's public key over
    the bytes served there (verify(url, length, signature) -> bool). Anything else stops the publication."""
    for item in items(rss):
        version = item.findtext(f'{{{NS}}}version')
        display = item.findtext(f'{{{NS}}}shortVersionString')
        enclosure = item.find('enclosure')
        try:
            short_version(display)
        except ValueError:
            raise ValueError(f'Published build {version} has no valid display version') from None
        expected = archive_url_for(download_base, display, version)
        if enclosure.get('url') != expected:
            raise ValueError(f'Published build {version} points outside the update host or at another archive name')
        if not verify(expected, int(enclosure.get('length')), enclosure.get(f'{{{NS}}}edSignature')):
            raise ValueError(f'Published build {version} does not verify against the app public key; nothing published')


VERIFIER = '''import CryptoKit
import Foundation
let args = CommandLine.arguments
let key = try Curve25519.Signing.PublicKey(rawRepresentation: Data(base64Encoded: args[1])!)
let signature = Data(base64Encoded: args[2])!
let archive = try Data(contentsOf: URL(fileURLWithPath: args[3]), options: .mappedIfSafe)
if !key.isValidSignature(signature, for: archive) { exit(1) }
'''


def served_verifier(public_key, workdir):
    """Download each retained archive from the public host (bounded) and verify its EdDSA signature with CryptoKit."""
    def verify(url, length, signature):
        with tempfile.TemporaryDirectory(prefix='retained-', dir=workdir) as directory:
            archive = Path(directory) / 'archive.zip'
            fetched = subprocess.run(['curl', '--fail', '--silent', '--show-error', '--proto', '=https',
                                      '--max-filesize', str(length), '--output', str(archive), url], timeout=900)
            if fetched.returncode or archive.stat().st_size != length:
                return False
            source = Path(directory) / 'verify.swift'; source.write_text(VERIFIER)
            checked = subprocess.run(['swift', '-module-cache-path', str(Path(directory) / 'cache'), str(source),
                                      public_key, signature, str(archive)], capture_output=True, timeout=600)
            return checked.returncode == 0
    return verify


def load_release_module():
    spec = importlib.util.spec_from_file_location('modelplan_release', Path(__file__).with_name('release.py'))
    module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
    return module


def sign(args):
    release = load_release_module()
    info = plistlib.loads((args.app / 'Contents/Info.plist').read_bytes())
    if info.get('SUFeedURL') != args.feed:
        raise ValueError('The app was built for a different feed')
    if args.archive_url != archive_url_for(args.download_base, info['CFBundleShortVersionString'], info['CFBundleVersion']):
        raise ValueError('The archive URL is not the update host name for this version and build')
    previous = None if args.bootstrap else args.previous.read_bytes()
    if previous is not None:
        verify_retained(parse_feed(previous, args.feed), args.download_base,
                        served_verifier(info['SUPublicEDKey'], args.output.parent))
    signature = release.sign_archive(info, args.archive, args.tool)
    feed = add_item(previous, feed=args.feed, version=info['CFBundleVersion'],
                    display_version=info['CFBundleShortVersionString'], channel=args.channel,
                    archive_url=args.archive_url, length=args.archive.stat().st_size, signature=signature,
                    notes_en=args.notes_en.read_text(), notes_zh=args.notes_zh.read_text())
    args.output.write_bytes(feed)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    sub = parser.add_subparsers(dest='command', required=True)
    s = sub.add_parser('sign', help='sign an archive and add it to the feed')
    s.add_argument('--app', type=Path, required=True)
    s.add_argument('--archive', type=Path, required=True)
    s.add_argument('--archive-url', required=True)
    s.add_argument('--download-base', required=True, help='the update host prefix every archive must sit under')
    s.add_argument('--tool', type=Path, required=True, help="Sparkle's sign_update from release.py fetch-sparkle")
    s.add_argument('--feed', required=True)
    s.add_argument('--channel', choices=CHANNELS, required=True)
    s.add_argument('--previous', type=Path)
    s.add_argument('--bootstrap', action='store_true', help='first publication: no previous feed exists')
    s.add_argument('--notes-en', type=Path, required=True)
    s.add_argument('--notes-zh', type=Path, required=True)
    s.add_argument('--output', type=Path, required=True)
    w = sub.add_parser('withdraw', help='remove one build from the feed (rollback)')
    w.add_argument('--feed', required=True)
    w.add_argument('--previous', type=Path, required=True)
    w.add_argument('--version', required=True)
    w.add_argument('--output', type=Path, required=True)
    args = parser.parse_args(argv)
    if args.command == 'sign':
        if args.bootstrap == (args.previous is not None):
            parser.error('give exactly one of --previous and --bootstrap')
        sign(args)
    else:
        args.output.write_bytes(withdraw(args.previous.read_bytes(), feed=args.feed, version=args.version))
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except ValueError as error:
        print('update feed: ' + str(error), file=sys.stderr)
        sys.exit(1)
