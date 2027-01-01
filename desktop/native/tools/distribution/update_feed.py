#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""D531: the Sparkle feeds for ModelPlan updates (one per channel, R1393-9).

Copies set to stable read the configured feed (appcast.xml); copies set to beta read appcast-beta.xml next to it
(Settings > About > Update channel; AppUpdateFeed in AppUpdate.swift picks the file). A beta release is written to
the beta feed only, so publishing it never takes the stable offer away; a stable release is written to both, so beta
copies are offered it too. Beta items also carry <sparkle:channel>beta</sparkle:channel>, so a stable copy would skip
one even if it ever read the beta feed. Each feed file holds one release (CR-1796701374): nothing is carried forward.

Rules enforced here, before anything is uploaded:
- every URL is credential-free HTTPS, the feed's own <link> is the configured feed;
- every enclosure carries a 64-byte EdDSA signature and a positive length;
- CFBundleVersion is a fresh, higher build: each channel records its highest published build even after withdrawal.
  update_publish.py checks that number for every feed the draft replaces;
- no sparkle:releaseNotesLink (Sparkle would load a remote page in a web view); notes are
  inline <description xml:lang> text, escaped, English and Simplified Chinese;
- a beta item is never written to the stable feed;
- `sign` publishes a build only on the channel it was packaged for (ModelPlanUpdateChannel);
- D770: only a beta build may carry the open cockpit entry (ModelPlanCockpitEntryEnabled); a stable build keeps it closed.

`withdraw` removes one build from the feed (rollback step one); copies that already
installed it keep it until the next, higher build is published.

`sign` signs the archive with the SPARKLE_ED25519_PRIVATE_KEY environment secret through
release.py's sign_archive (key on stdin only, verified against the app's own SUPublicEDKey)
and writes the channel's one-release feed file(s). Nothing here uploads; publication is a separate, reviewed step.
"""
import argparse
import base64
import email.utils
import importlib.util
import plistlib
import re
import sys
from pathlib import Path
from urllib.parse import urlparse
import xml.etree.ElementTree as ET

NS = 'http://www.andymatuschak.org/xml-namespaces/sparkle'
ET.register_namespace('sparkle', NS)
XML_LANG = '{http://www.w3.org/XML/1998/namespace}lang'
HIGHEST_BUILD = 'modelplanHighestBuild'
CHANNELS = ('stable', 'beta')
MAX_ITEMS = 20
MINIMUM_SYSTEM = '15.0'


def first_new_thing(notes: str) -> str | None:
    """The bold phrase that opens the first note paragraph or list item, as plain text. A slogan above it is no new thing."""
    found = re.search(r'^(?:[-*] )?\*\*(.+?)\*\*', notes, re.MULTILINE)
    phrase = found[1].strip().rstrip('.。') if found else ''
    return phrase if 0 < len(phrase) <= 120 else None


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
    seen = {}
    for item in channel.findall('item'):
        text = item.findtext(f'{{{NS}}}version')
        version = build_version(text)
        if version in seen:
            raise ValueError('Duplicate build version in feed')
        seen[version] = text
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
    highest = channel.findall(HIGHEST_BUILD)
    if len(highest) > 1:
        raise ValueError('Duplicate highest build in feed')
    if highest:
        recorded = build_version(highest[0].text)
        if seen and recorded < max(seen):
            raise ValueError('Highest build is below an offered build')
    elif seen:
        # Upgrade a legacy feed before withdraw can remove its newest item.
        ET.SubElement(channel, HIGHEST_BUILD).text = seen[max(seen)]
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
    channel_element = rss.find('channel')
    highest = channel_element.find(HIGHEST_BUILD)
    if highest is None:
        highest = ET.SubElement(channel_element, HIGHEST_BUILD)
    elif build_version(highest.text) >= new:
        raise ValueError('Build version must increase beyond every published build (any channel)')
    highest.text = version
    old = items(rss)
    item = ET.Element('item')
    ET.SubElement(item, 'title').text = 'ModelPlan ' + display_version
    ET.SubElement(item, 'pubDate').text = email.utils.format_datetime(published) if published else email.utils.formatdate(usegmt=True)
    ET.SubElement(item, f'{{{NS}}}version').text = version
    ET.SubElement(item, f'{{{NS}}}shortVersionString').text = display_version
    ET.SubElement(item, f'{{{NS}}}minimumSystemVersion').text = MINIMUM_SYSTEM
    if channel == 'beta':
        ET.SubElement(item, f'{{{NS}}}channel').text = 'beta'
    # Sparkle selects descriptions by system language. Keep both short lines for the app's language, or neither.
    summaries = {'En': first_new_thing(notes_en), 'Zh': first_new_thing(notes_zh)}
    if all(summaries.values()):
        for language, summary in summaries.items():
            ET.SubElement(item, 'modelplanSummary' + language).text = summary
    # Plain text in an element: ElementTree escapes it, so notes can never inject markup.
    for lang, text in (('en', notes_en), ('zh-Hans', notes_zh), ('zh-Hant', notes_zh)):
        description = ET.SubElement(item, 'description', {XML_LANG: lang})
        description.text = text.strip()
    ET.SubElement(item, 'enclosure', {'url': archive_url, 'length': str(length),
                                      'type': 'application/octet-stream', f'{{{NS}}}edSignature': signature})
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


def beta_feed_url(feed):
    """R1393-9: the beta channel's feed sits next to the configured (stable) feed."""
    https_url(feed)
    if not feed.endswith('/appcast.xml'):
        raise ValueError('The configured feed must end in /appcast.xml')
    return feed[:-len('appcast.xml')] + 'appcast-beta.xml'


def feed_files(feed, channel):
    """(file name, feed URL) for every feed a release of this channel is written to, the channel's own feed first."""
    if channel not in CHANNELS:
        raise ValueError('Unsupported update channel')
    beta = ('appcast-beta.xml', beta_feed_url(feed))
    return [beta] if channel == 'beta' else [('appcast.xml', feed), beta]


def write_feeds(output, *, feed, channel, published=None, **item):
    """Writes the one-release feed file(s) for this release into a new directory; returns the paths."""
    output = Path(output)
    output.mkdir(parents=True, exist_ok=True)
    published = published or email.utils.parsedate_to_datetime(email.utils.formatdate(usegmt=True))
    written = []
    for name, url in feed_files(feed, channel):
        if (output / name).exists():
            raise ValueError(f'{name} already exists')
        (output / name).write_bytes(add_item(None, feed=url, channel=channel, published=published, **item))
        written.append(output / name)
    return written


def archive_url_for(download_base, display_version, version):
    return f'{https_url(download_base).rstrip("/")}/ModelPlan-{display_version}-{version}-arm64.zip'


def load_release_module():
    spec = importlib.util.spec_from_file_location('modelplan_release', Path(__file__).with_name('release.py'))
    module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
    return module


def sign(args):
    release = load_release_module()
    info = plistlib.loads((args.app / 'Contents/Info.plist').read_bytes())
    if info.get('SUFeedURL') != args.feed:
        raise ValueError('The app was built for a different feed')
    # #1393 P1-1: a copy with no saved choice reads the feed of the channel it was packaged for (ModelPlanUpdateChannel),
    # so a build is published only on that channel: beta testers keep being offered the next beta.
    if info.get('ModelPlanUpdateChannel') != args.channel:
        raise ValueError('The app was packaged for a different update channel')
    # D770: the beta channel package opens the cockpit entry; a stable release (written to both feeds) never does.
    if info.get('ModelPlanCockpitEntryEnabled') is not False and args.channel != 'beta':
        raise ValueError('A stable release keeps the cockpit entry closed (D770)')
    if args.archive_url != archive_url_for(args.download_base, info['CFBundleShortVersionString'], info['CFBundleVersion']):
        raise ValueError('The archive URL is not the update host name for this version and build')
    signature = release.sign_archive(info, args.archive, args.tool)
    # CR-1796701374: one release per feed file for now. Earlier entries are not carried forward, so nothing that did not
    # pass this run's notarized-archive gate can be offered; Sparkle offers only builds newer than the installed one anyway.
    # R1393-9: a beta writes appcast-beta.xml only, so the stable feed keeps its offer.
    write_feeds(args.output_dir, feed=args.feed, version=info['CFBundleVersion'],
                display_version=info['CFBundleShortVersionString'], channel=args.channel,
                archive_url=args.archive_url, length=args.archive.stat().st_size, signature=signature,
                notes_en=args.notes_en.read_text(), notes_zh=args.notes_zh.read_text())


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
    s.add_argument('--notes-en', type=Path, required=True)
    s.add_argument('--notes-zh', type=Path, required=True)
    s.add_argument('--output-dir', type=Path, required=True, help='gets appcast-beta.xml, and appcast.xml for stable')
    w = sub.add_parser('withdraw', help='remove one build from the feed (rollback)')
    w.add_argument('--feed', required=True)
    w.add_argument('--previous', type=Path, required=True)
    w.add_argument('--version', required=True)
    w.add_argument('--output', type=Path, required=True)
    args = parser.parse_args(argv)
    if args.command == 'sign':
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
