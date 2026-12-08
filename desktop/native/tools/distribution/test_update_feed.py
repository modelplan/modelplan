# SPDX-License-Identifier: MIT
"""Synthetic feeds only: no key, archive or network."""
import base64
import importlib.util
from pathlib import Path
import unittest
import xml.etree.ElementTree as ET

spec = importlib.util.spec_from_file_location('update_feed', Path(__file__).with_name('update_feed.py'))
feed_module = importlib.util.module_from_spec(spec); spec.loader.exec_module(feed_module)
NS = feed_module.NS
FEED = 'https://updates.example.invalid/macos/appcast.xml'
SIG = base64.b64encode(bytes(64)).decode()


def add(previous, version, channel='stable', **overrides):
    values = dict(feed=FEED, version=version, display_version='1.0.' + version, channel=channel,
                  archive_url=f'https://updates.example.invalid/macos/ModelPlan-{version}.zip', length=10,
                  signature=SIG, notes_en='Fixes.', notes_zh='修复。')
    values.update(overrides)
    return feed_module.add_item(previous, **values)


def versions(data, channel=None):
    root = ET.fromstring(data)
    return [(item.findtext(f'{{{NS}}}version'), item.findtext(f'{{{NS}}}channel'))
            for item in root.find('channel').findall('item')]


class UpdateFeedTests(unittest.TestCase):
    def test_one_feed_carries_stable_and_beta_newest_first(self):
        data = add(None, '10')
        data = add(data, '11', 'beta')
        data = add(data, '12')
        self.assertEqual(versions(data), [('12', None), ('11', 'beta'), ('10', None)])

    def test_build_number_must_rise_across_channels(self):
        data = add(add(None, '10'), '11', 'beta')
        for version in ('11', '10', '9'):
            with self.assertRaisesRegex(ValueError, 'increase'):
                add(data, version)

    def test_rejects_unsigned_insecure_or_unlocalized_items(self):
        with self.assertRaisesRegex(ValueError, 'signature'):
            add(None, '1', signature='c2hvcnQ=')
        for url in ('http://updates.example.invalid/a.zip', 'https://user:pw@updates.example.invalid/a.zip',
                    'https://updates.example.invalid/a.zip?id=1'):
            with self.assertRaisesRegex(ValueError, 'HTTPS'):
                add(None, '1', archive_url=url)
        with self.assertRaisesRegex(ValueError, 'channel'):
            add(None, '1', 'nightly')
        with self.assertRaisesRegex(ValueError, 'Chinese'):
            add(None, '1', notes_zh='  ')
        with self.assertRaisesRegex(ValueError, 'nonempty'):
            add(None, '1', length=0)

    def test_notes_are_escaped_text_and_no_remote_notes_link(self):
        data = add(None, '1', notes_en='<script>alert(1)</script>')
        self.assertNotIn(b'<script>', data)
        self.assertNotIn(b'releaseNotesLink', data)
        langs = [d.get(feed_module.XML_LANG) for d in ET.fromstring(data).iter('description')]
        self.assertEqual(langs, ['en', 'zh-Hans', 'zh-Hant'])

    def test_previous_feed_is_validated_before_merging(self):
        good = add(None, '1')
        with self.assertRaisesRegex(ValueError, 'mismatch'):
            feed_module.add_item(good, **{**dict(feed=FEED.replace('appcast', 'other'), version='2', display_version='1.0.2',
                                 channel='stable', archive_url='https://updates.example.invalid/2.zip', length=1,
                                 signature=SIG, notes_en='a', notes_zh='b')})
        tampered = good.replace(SIG.encode(), b'AAAA')
        with self.assertRaisesRegex(ValueError, 'signature'):
            add(tampered, '2')
        linked = good.replace(b'</item>', b'<sparkle:releaseNotesLink>https://x.invalid/</sparkle:releaseNotesLink></item>')
        with self.assertRaisesRegex(ValueError, 'release-notes'):
            add(linked, '2')

    def test_keeps_at_most_twenty_items(self):
        data = None
        for version in range(1, 26):
            data = add(data, str(version))
        kept = versions(data)
        self.assertEqual(len(kept), feed_module.MAX_ITEMS)
        self.assertEqual(kept[0][0], '25')

    def test_withdraw_removes_one_build_for_rollback(self):
        data = add(add(None, '10'), '11')
        data = feed_module.withdraw(data, feed=FEED, version='11')
        self.assertEqual(versions(data), [('10', None)])
        with self.assertRaisesRegex(ValueError, 'not in the feed'):
            feed_module.withdraw(data, feed=FEED, version='11')
        # The fix ships as a new, higher build, never as a downgrade.
        with self.assertRaisesRegex(ValueError, 'increase'):
            add(data, '10')
        self.assertEqual(versions(add(data, '12'))[0], ('12', None))

    def test_display_version_shape(self):
        for good in ('1.0.0', '1.2.3-beta.1', '1.2.3-rc.2'):
            add(None, '1', display_version=good)
        for bad in ('1.0', 'v1.0.0', '1.0.0 ', '1.0.0-dev'):
            with self.assertRaisesRegex(ValueError, 'display version'):
                add(None, '1', display_version=bad)


class RetainedProvenanceTests(unittest.TestCase):
    """R1393-3: a new publication keeps only builds this pipeline published and that verify against the app key."""
    BASE = 'https://updates.example.invalid/macos'

    def feed(self, url=None, display='1.0.0'):
        data = add(None, '10', display_version=display, archive_url=url or f'{self.BASE}/ModelPlan-{display}-10-arm64.zip')
        return feed_module.parse_feed(data, FEED)

    def test_a_verified_build_on_the_host_is_kept(self):
        calls = []
        feed_module.verify_retained(self.feed(), self.BASE, lambda *a: calls.append(a) or True)
        self.assertEqual(calls, [(f'{self.BASE}/ModelPlan-1.0.0-10-arm64.zip', 10, SIG)])

    def test_foreign_host_other_name_or_failed_signature_stops_publication(self):
        for url in ('https://evil.example/macos/ModelPlan-1.0.0-10-arm64.zip', f'{self.BASE}/ModelPlan-1.0.0-11-arm64.zip',
                    f'{self.BASE}/other/ModelPlan-1.0.0-10-arm64.zip', f'{self.BASE}/ModelPlan-9.9.9-10-arm64.zip'):
            with self.subTest(url=url), self.assertRaises(ValueError):
                feed_module.verify_retained(self.feed(url=url), self.BASE, lambda *a: True)
        with self.assertRaisesRegex(ValueError, 'does not verify'):
            feed_module.verify_retained(self.feed(), self.BASE, lambda *a: False)


class UpdateWorkflowShapeTests(unittest.TestCase):
    """D531: the updater path of macos-release.yml keeps the EdDSA key in one approved job, after notarization."""
    def setUp(self):
        root = Path(__file__).resolve().parents[4]
        self.assertFalse((root / '.github/workflows/macos-update.yml').exists(), 'one release workflow signs and feeds')
        self.text = (root / '.github/workflows/macos-release.yml').read_text()
        self.before, rest = self.text.split('\n  feed:\n', 1)
        self.feed, self.publish = rest.split('\n  publish:\n', 1)

    def test_manual_only_and_the_feed_is_fixed_in_the_repository(self):
        self.assertIn('workflow_dispatch:', self.text)
        for trigger in ('\n  push:', '\n  pull_request', '\n  schedule:', 'merge_group'):
            self.assertNotIn(trigger, self.text)
        self.assertIn('MODELPLAN_UPDATE_FEED_URL: https://updates.modelplan.ai/macos/appcast.xml\n', self.text)
        self.assertNotIn('vars.MODELPLAN_UPDATE', self.text)

    def test_only_the_approved_feed_job_reads_the_key_and_only_after_notarization(self):
        self.assertNotIn('SPARKLE_ED25519_PRIVATE_KEY', self.before)
        self.assertIn('environment: macos-update', self.feed)
        self.assertIn('needs: [build, sign]', self.feed)
        self.assertEqual(self.text.count('secrets.SPARKLE_ED25519_PRIVATE_KEY'), 1)
        self.assertIn('SPARKLE_ED25519_PRIVATE_KEY: ${{ secrets.SPARKLE_ED25519_PRIVATE_KEY }}', self.feed)
        self.assertIn('name: modelplan-macos-developer-id', self.feed)
        self.assertLess(self.feed.index('update_publish.py receipt'), self.feed.index('update_feed.py sign'))

    def test_draft_first_and_publication_only_of_the_reviewed_draft(self):
        self.assertIn('--draft', self.feed)
        self.assertNotIn('update_publish.py upload', self.feed)
        self.assertNotIn('R2_UPDATES', self.feed)
        self.assertIn("inputs.mode == 'publish-draft'", self.publish.split('\n')[0])
        self.assertLess(self.publish.index('update_publish.py draft'), self.publish.index('update_publish.py upload'))
        self.assertIn('--archive-sha256 "$REVIEWED"', self.publish)
        for publisher in ('wrangler', 'aws s3', 'rclone', 'git push'):
            self.assertNotIn(publisher, self.text)
        self.assertIn('--download-base "$MODELPLAN_UPDATE_DOWNLOAD_BASE"', self.feed)

if __name__ == '__main__':
    unittest.main()
