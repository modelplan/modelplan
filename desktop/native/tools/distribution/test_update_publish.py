# SPDX-License-Identifier: MIT
"""update_publish.py: the notarized build reaches the feed and the update host only as itself (D531, D594).

Synthetic values and a scripted curl only; nothing here reaches R2, Cloudflare or GitHub.
"""
import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('update_publish', Path(__file__).with_name('update_publish.py'))
publish = importlib.util.module_from_spec(spec); spec.loader.exec_module(publish)

FEED = 'https://updates.modelplan.ai/macos/appcast.xml'


def sha(data):
    return hashlib.sha256(data).hexdigest()


class Receipt(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(); self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.artifact = self.root / 'signed-artifact'; self.artifact.mkdir()
        self.zip = b'PK-synthetic-notarized'
        (self.artifact / 'ModelPlan-arm64.zip').write_bytes(self.zip)
        self.record = {'bundleIdentifier': 'ai.modelplan.app', 'edition': 'official', 'signing': 'Developer ID Application',
                       'notarized': True, 'stapled': True, 'hardenedRuntime': True, 'updateCandidate': True,
                       'updateFeedURL': FEED, 'version': '1.0.0', 'build': '4321', 'archive': 'ModelPlan-arm64.zip',
                       'archiveSHA256': sha(self.zip)}
        self.checked = []

    def run_receipt(self, **change):
        (self.artifact / 'build-receipt.json').write_text(json.dumps(dict(self.record, **change)))
        return publish.receipt(self.artifact, '1.0.0', 4321, FEED, self.root / 'out', check_archive=self.checked.append)

    def test_a_notarized_updater_build_gets_its_feed_name(self):
        name = self.run_receipt()
        self.assertEqual(name, 'ModelPlan-1.0.0-4321-arm64.zip')
        self.assertEqual((self.root / 'out' / name).read_bytes(), self.zip)
        self.assertEqual((self.root / 'out/ARCHIVE').read_text(), name)
        self.assertTrue((self.root / 'out/build-receipt.json').is_file())
        self.assertEqual(len(self.checked), 1)

    def test_anything_short_of_the_notarized_build_for_this_version_and_feed_is_refused(self):
        for change in ({'notarized': False}, {'stapled': False}, {'signing': 'ad-hoc only, not Developer ID'},
                       {'updateCandidate': False}, {'updateFeedURL': 'https://evil.example/appcast.xml'},
                       {'version': '1.0.1'}, {'build': '4320'}, {'bundleIdentifier': 'ai.modelplan.other'},
                       {'archiveSHA256': '0' * 64}):
            with self.subTest(change=change):
                with self.assertRaises(publish.PublishError):
                    self.run_receipt(**change)
                self.assertFalse((self.root / 'out').exists())


feed_spec = importlib.util.spec_from_file_location('update_feed_for_publish_tests', Path(__file__).with_name('update_feed.py'))
feed_module = importlib.util.module_from_spec(feed_spec); feed_spec.loader.exec_module(feed_module)
BETA_FEED = 'https://updates.modelplan.ai/macos/appcast-beta.xml'
BASE = 'https://updates.modelplan.ai/macos'
SIG = __import__('base64').b64encode(bytes(64)).decode()


class CheckUpload(unittest.TestCase):
    """R1393-5/-8/-9: the owner's manual upload starts only from the approved bytes, never replaces a newer live feed,
    and a beta release never takes the stable offer away. A dict stands in for the update host."""
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(); self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.host = {}

    def draft(self, build, channel):
        version = f'1.0.{build}' + ('-beta.1' if channel == 'beta' else '')
        out = self.root / f'draft-{build}'
        out.mkdir()
        name = f'ModelPlan-{version}-{build}-arm64.zip'
        archive = b'PK-notarized-' + str(build).encode()
        (out / name).write_bytes(archive)
        feed_module.write_feeds(out, feed=FEED, version=str(build), display_version=version, channel=channel,
                                archive_url=f'{BASE}/{name}', length=len(archive), signature=SIG,
                                notes_en='Fixes.', notes_zh='修复。')
        files = [name] + sorted(p.name for p in out.glob('appcast*.xml'))
        (out / 'SHA256SUMS').write_text(''.join(f'{sha((out / f).read_bytes())}  {f}\n' for f in files))
        approved = {f: sha((out / f).read_bytes()) for f in files}
        return out, approved

    def check(self, out, approved, first=()):
        return publish.check_upload(out, approved, self.host.get, feed=FEED, download_base=BASE, first_publication=set(first))

    def publish(self, out, approved, first=()):
        plan = self.check(out, approved, first)
        for step in plan:
            self.host[step['url']] = step['file'].read_bytes()
        return plan

    def offered(self, url):
        data = self.host.get(url)
        return [] if data is None else [item.findtext(f'{{{feed_module.NS}}}version')
                                        for item in feed_module.items(feed_module.parse_feed(data, url))]

    def test_the_archive_goes_up_before_its_feeds(self):
        out, approved = self.draft(10, 'stable')
        plan = self.publish(out, approved, first=('appcast.xml', 'appcast-beta.xml'))
        self.assertEqual([step['key'] for step in plan],
                         ['macos/ModelPlan-1.0.10-10-arm64.zip', 'macos/appcast.xml', 'macos/appcast-beta.xml'])

    def test_r1393_5_files_not_matching_the_digests_recorded_at_review_are_refused(self):
        out, approved = self.draft(10, 'beta')
        # The appcast and its SHA256SUMS line are swapped together after the review; the approval still holds the old digest.
        forged = (out / 'appcast-beta.xml').read_bytes().replace(b'Fixes.', b'Other.')
        (out / 'appcast-beta.xml').write_bytes(forged)
        (out / 'SHA256SUMS').write_text((out / 'SHA256SUMS').read_text().replace(approved['appcast-beta.xml'], sha(forged)))
        with self.assertRaisesRegex(publish.PublishError, 'approved'):
            self.check(out, approved, first=('appcast-beta.xml',))
        out2, approved2 = self.draft(11, 'beta')
        (out2 / 'ModelPlan-1.0.11-beta.1-11-arm64.zip').write_bytes(b'PK-other')
        with self.assertRaisesRegex(publish.PublishError, 'approved'):
            self.check(out2, approved2, first=('appcast-beta.xml',))
        out3, approved3 = self.draft(12, 'beta')
        for wrong in ({k: v for k, v in approved3.items() if k != 'appcast-beta.xml'}, dict(approved3, **{'appcast.xml': '0' * 64})):
            with self.assertRaisesRegex(publish.PublishError, 'approv'):
                self.check(out3, wrong, first=('appcast-beta.xml',))
        self.assertEqual(self.host, {})

    def test_r1393_8_an_older_draft_never_replaces_a_newer_live_feed(self):
        older, older_ok = self.draft(15, 'beta')
        newer, newer_ok = self.draft(20, 'beta')
        self.publish(newer, newer_ok, first=('appcast-beta.xml',))
        live = dict(self.host)
        for attempt in ((older, older_ok), (newer, newer_ok)):
            with self.assertRaisesRegex(publish.PublishError, 'newer'):
                self.publish(*attempt)
        self.assertEqual(self.host, live)

    def test_r1393_9_a_beta_keeps_the_stable_offer(self):
        stable, stable_ok = self.draft(10, 'stable')
        self.publish(stable, stable_ok, first=('appcast.xml', 'appcast-beta.xml'))
        beta, beta_ok = self.draft(11, 'beta')
        self.publish(beta, beta_ok)
        # A copy older than both: on stable it is still offered build 10, on beta build 11.
        self.assertEqual(self.offered(FEED), ['10'])
        self.assertEqual(self.offered(BETA_FEED), ['11'])
        # A later stable release reaches both channels.
        stable2, stable2_ok = self.draft(12, 'stable')
        self.publish(stable2, stable2_ok)
        self.assertEqual((self.offered(FEED), self.offered(BETA_FEED)), (['12'], ['12']))

    def test_a_stable_release_older_than_the_live_beta_leaves_the_beta_feed_alone(self):
        stable, stable_ok = self.draft(10, 'stable')
        self.publish(stable, stable_ok, first=('appcast.xml', 'appcast-beta.xml'))
        beta, beta_ok = self.draft(30, 'beta')
        self.publish(beta, beta_ok)
        late, late_ok = self.draft(25, 'stable')
        plan = self.publish(late, late_ok)
        self.assertEqual([step['key'] for step in plan], ['macos/ModelPlan-1.0.25-25-arm64.zip', 'macos/appcast.xml'])
        self.assertEqual((self.offered(FEED), self.offered(BETA_FEED)), (['25'], ['30']))

    def test_an_unreadable_live_feed_is_not_taken_for_a_first_publication(self):
        out, approved = self.draft(10, 'beta')
        with self.assertRaisesRegex(publish.PublishError, 'first-publication'):
            self.check(out, approved)

    def test_a_beta_draft_carrying_a_stable_feed_is_refused(self):
        out, approved = self.draft(10, 'beta')
        stable_bytes = (out / 'appcast-beta.xml').read_bytes().replace(BETA_FEED.encode(), FEED.encode())
        (out / 'appcast.xml').write_bytes(stable_bytes)
        with self.assertRaisesRegex(publish.PublishError, 'channel'):
            self.check(out, dict(approved, **{'appcast.xml': sha(stable_bytes)}), first=('appcast.xml', 'appcast-beta.xml'))


if __name__ == '__main__':
    unittest.main()
