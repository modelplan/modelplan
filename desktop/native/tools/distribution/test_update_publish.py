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
BASE = 'https://updates.modelplan.ai/macos'
ENV = {'R2_UPDATES_ACCOUNT_ID': 'a' * 32, 'R2_UPDATES_ACCESS_KEY_ID': 'SYNTHKEYID0123456789',
       'R2_UPDATES_SECRET_ACCESS_KEY': 'synthsecretsynthsecretsynthsecret0123456789'}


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


class FakeCurl:
    """Records each curl config (what would go to stdin) and serves a scripted host."""

    def __init__(self, served=None, appcast_after=0):
        self.calls, self.served, self.puts = [], dict(served or {}), {}
        self.appcast_after = appcast_after

    def __call__(self, lines, output=None):
        config = dict(lines); self.calls.append(lines)
        url = config['url']
        if 'upload-file' in config:
            self.puts[url] = Path(config['upload-file']).read_bytes()
            key = url.split('/modelplan-updates/', 1)[1]
            if key.endswith('appcast.xml') and self.appcast_after:
                self.appcast_after -= 1; self.pending = self.puts[url]
            else:
                self.served[f'https://updates.modelplan.ai/{key}'] = self.puts[url]
            return 0, ''
        if url == FEED and getattr(self, 'pending', None) is not None:
            if self.appcast_after:
                self.appcast_after -= 1
            else:
                self.served[FEED] = self.pending; self.pending = None
        if url in self.served:
            Path(output).write_bytes(self.served[url]); return 0, ''
        return 22, 'The requested URL returned error: 404'


class Upload(unittest.TestCase):
    NAME = 'ModelPlan-1.0.0-4321-arm64.zip'

    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(); self.addCleanup(self.directory.cleanup)
        self.dir = Path(self.directory.name)
        (self.dir / self.NAME).write_bytes(b'PK-synthetic-notarized')
        (self.dir / 'appcast.xml').write_bytes(f'<rss><enclosure url="{BASE}/{self.NAME}"/></rss>'.encode())

    def upload(self, curl, env=ENV):
        return publish.upload(self.dir, self.NAME, FEED, BASE, env, curl=curl, sleep=lambda s: None, wait=120)

    def test_archive_first_appcast_last_with_the_cache_rules(self):
        curl = FakeCurl()
        self.upload(curl)
        puts = [dict(c) for c in curl.calls if 'upload-file' in dict(c)]
        self.assertEqual([p['url'] for p in puts], [f'https://{"a" * 32}.r2.cloudflarestorage.com/modelplan-updates/macos/{self.NAME}',
                                                    f'https://{"a" * 32}.r2.cloudflarestorage.com/modelplan-updates/macos/appcast.xml'])
        headers = [[v for k, v in c if k == 'header'] for c in curl.calls if 'upload-file' in dict(c)]
        self.assertIn('Cache-Control: public, max-age=31536000, immutable', headers[0])
        self.assertIn('Content-Type: application/zip', headers[0])
        self.assertIn('Cache-Control: public, max-age=300', headers[1])
        self.assertIn('Content-Type: application/xml', headers[1])
        self.assertEqual(list(curl.puts.values()), [b'PK-synthetic-notarized', (self.dir / 'appcast.xml').read_bytes()])
        self.assertTrue(all(dict(c).get('aws-sigv4') == 'aws:amz:auto:s3' for c in curl.calls if 'upload-file' in dict(c)))

    def test_keys_go_to_curl_on_stdin_only(self):
        # Curl() builds argv without any key; the key travels in the config text.
        runner = publish.Curl(ENV.values())
        args_seen = []
        original = publish.subprocess.run
        def fake_run(args, **kw):
            args_seen.append((args, kw.get('input', ''), kw.get('env', {})))
            class R: returncode, stdout, stderr = 0, '', ''
            return R()
        publish.subprocess.run = fake_run
        try:
            runner([('url', FEED), ('user', 'SYNTHKEYID0123456789:' + ENV['R2_UPDATES_SECRET_ACCESS_KEY'])])
        finally:
            publish.subprocess.run = original
        args, stdin, env = args_seen[0]
        for value in ENV.values():
            self.assertFalse(any(value in a for a in args))
            self.assertNotIn(value, json.dumps(env))
        self.assertIn(ENV['R2_UPDATES_SECRET_ACCESS_KEY'], stdin)
        self.assertIn('--disable', args)

    def test_an_existing_archive_with_other_bytes_is_never_replaced(self):
        curl = FakeCurl(served={f'{BASE}/{self.NAME}': b'PK-other-build'})
        with self.assertRaisesRegex(publish.PublishError, 'already exists'):
            self.upload(curl)
        self.assertFalse(any('upload-file' in dict(c) for c in curl.calls))

    def test_an_identical_archive_is_kept_and_only_the_appcast_goes_up(self):
        curl = FakeCurl(served={f'{BASE}/{self.NAME}': b'PK-synthetic-notarized'})
        self.upload(curl)
        self.assertEqual([dict(c)['url'].rsplit('/', 1)[1] for c in curl.calls if 'upload-file' in dict(c)], ['appcast.xml'])

    def test_waits_for_the_cached_appcast_then_gives_up(self):
        self.upload(FakeCurl(appcast_after=2))
        with self.assertRaisesRegex(publish.PublishError, 'another appcast'):
            self.upload(FakeCurl(appcast_after=100))

    def test_missing_or_malformed_settings_and_foreign_urls_are_refused(self):
        for env in ({}, dict(ENV, R2_UPDATES_ACCOUNT_ID='not-an-account'), dict(ENV, R2_UPDATES_ACCESS_KEY_ID='a b')):
            with self.subTest(env=sorted(env)), self.assertRaises(publish.PublishError) as caught:
                self.upload(FakeCurl(), env=env)
            self.assertNotIn(ENV['R2_UPDATES_SECRET_ACCESS_KEY'], str(caught.exception))
        with self.assertRaises(publish.PublishError):
            publish.upload(self.dir, self.NAME, 'https://evil.example/macos/appcast.xml', BASE, ENV, curl=FakeCurl())
        with self.assertRaises(publish.PublishError):
            publish.upload(self.dir, '../escape.zip', FEED, BASE, ENV, curl=FakeCurl())
        (self.dir / 'appcast.xml').write_bytes(b'<rss/>')
        with self.assertRaisesRegex(publish.PublishError, 'does not name'):
            self.upload(FakeCurl())


if __name__ == '__main__':
    unittest.main()
