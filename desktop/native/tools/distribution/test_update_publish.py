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


ORIGIN = f'https://{"a" * 32}.r2.cloudflarestorage.com/modelplan-updates/'


class FakeCurl:
    """A scripted R2 origin (S3 API, create-only honoured) and a public host that can lag, fail or serve stale bytes."""

    def __init__(self, origin=None, public=None, lag=0, public_error=None, origin_error=None):
        self.origin = dict(origin or {})            # key -> bytes
        self.public = dict(public or {})            # public url -> bytes (what the CDN serves now)
        self.lag, self.public_error, self.origin_error = lag, public_error, origin_error
        self.calls, self.puts = [], []

    def __call__(self, lines, output):
        config = dict(lines); self.calls.append(lines)
        url = config['url']; output = Path(output)
        if url.startswith(ORIGIN):
            key = url[len(ORIGIN):]
            if 'upload-file' in config:
                headers = [v for k, v in lines if k == 'header']
                if 'If-None-Match: *' in headers and key in self.origin:
                    return '412', 'PreconditionFailed'
                self.origin[key] = Path(config['upload-file']).read_bytes(); self.puts.append((key, headers))
                return '200', ''
            if self.origin_error:
                return self.origin_error, ''
            if key in self.origin:
                output.write_bytes(self.origin[key]); return '200', ''
            return '404', ''
        if self.public_error:
            return self.public_error, ''
        key = 'macos/' + url.rsplit('/', 1)[1]
        if self.lag:
            self.lag -= 1
        elif key in self.origin:
            self.public[url] = self.origin[key]
        if url in self.public:
            output.write_bytes(self.public[url]); return '200', ''
        return '404', ''


class Upload(unittest.TestCase):
    NAME = 'ModelPlan-1.0.0-4321-arm64.zip'

    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(); self.addCleanup(self.directory.cleanup)
        self.dir = Path(self.directory.name)
        (self.dir / self.NAME).write_bytes(b'PK-synthetic-notarized')
        self.appcast = f'<rss><enclosure url="{BASE}/{self.NAME}"/></rss>'.encode()
        (self.dir / 'appcast.xml').write_bytes(self.appcast)

    def upload(self, curl, env=ENV, wait=120):
        return publish.upload(self.dir, self.NAME, FEED, BASE, env, curl=curl, sleep=lambda s: None, wait=wait)

    def test_archive_create_only_then_public_check_then_appcast(self):
        curl = FakeCurl()
        self.upload(curl)
        self.assertEqual([k for k, _ in curl.puts], [f'macos/{self.NAME}', 'macos/appcast.xml'])
        archive_headers, appcast_headers = curl.puts[0][1], curl.puts[1][1]
        self.assertIn('If-None-Match: *', archive_headers)
        self.assertIn('Cache-Control: public, max-age=31536000, immutable', archive_headers)
        self.assertIn('Content-Type: application/zip', archive_headers)
        self.assertIn('Cache-Control: public, max-age=300', appcast_headers)
        self.assertIn('Content-Type: application/xml', appcast_headers)
        put_index = next(i for i, c in enumerate(curl.calls) if dict(c).get('url', '').endswith('appcast.xml') and 'upload-file' in dict(c))
        public_archive_read = next(i for i, c in enumerate(curl.calls) if dict(c)['url'] == f'{BASE}/{self.NAME}')
        self.assertLess(public_archive_read, put_index)
        self.assertTrue(all(dict(c).get('aws-sigv4') == 'aws:amz:auto:s3' for c in curl.calls if dict(c)['url'].startswith(ORIGIN)))

    def test_an_existing_origin_archive_is_never_replaced_whatever_the_cdn_says(self):
        """R1393-2: the origin holds other bytes; the public host answers 503 or a stale 404. Nothing is written."""
        for public_error in ('503', '404', None):
            with self.subTest(public=public_error):
                curl = FakeCurl(origin={f'macos/{self.NAME}': b'PK-original-release'}, public_error=public_error)
                with self.assertRaisesRegex(publish.PublishError, 'already exists at the origin'):
                    self.upload(curl)
                self.assertEqual(curl.puts, [])
                self.assertEqual(curl.origin[f'macos/{self.NAME}'], b'PK-original-release')

    def test_an_unknown_origin_state_or_a_race_changes_nothing(self):
        curl = FakeCurl(origin_error='503')
        with self.assertRaisesRegex(publish.PublishError, 'cannot tell'):
            self.upload(curl)
        self.assertEqual(curl.puts, [])
        # Another writer creates the object between the read and the write: R2 answers 412 and nothing is replaced.
        racing = FakeCurl()
        original = racing.__call__
        def race(lines, output):
            if 'upload-file' in dict(lines) and dict(lines)['url'].endswith('.zip'):
                racing.origin[f'macos/{self.NAME}'] = b'PK-other-writer'
            return original(lines, output)
        with self.assertRaisesRegex(publish.PublishError, 'appeared at the origin meanwhile'):
            self.upload(race)
        self.assertEqual(racing.origin[f'macos/{self.NAME}'], b'PK-other-writer')
        self.assertNotIn('macos/appcast.xml', racing.origin)

    def test_the_appcast_waits_for_the_public_archive(self):
        """R1393-4: the archive is uploaded but the public host still misses it: the appcast is not touched."""
        curl = FakeCurl(lag=1000)
        with self.assertRaisesRegex(publish.PublishError, 'appcast was left unchanged'):
            self.upload(curl)
        self.assertNotIn('macos/appcast.xml', curl.origin)
        curl = FakeCurl(lag=2)
        self.upload(curl)
        self.assertEqual(curl.origin['macos/appcast.xml'], self.appcast)

    def test_an_identical_archive_is_kept_and_only_the_appcast_goes_up(self):
        curl = FakeCurl(origin={f'macos/{self.NAME}': b'PK-synthetic-notarized'})
        self.upload(curl)
        self.assertEqual([k for k, _ in curl.puts], ['macos/appcast.xml'])

    def test_keys_go_to_curl_on_stdin_only(self):
        runner = publish.Curl(ENV.values())
        seen = []
        original = publish.subprocess.run
        def fake_run(args, **kw):
            seen.append((args, kw.get('input', ''), kw.get('env', {})))
            class R: returncode, stdout, stderr = 0, '200', ''
            return R()
        publish.subprocess.run = fake_run
        try:
            self.assertEqual(runner([('url', FEED), ('user', 'SYNTHKEYID0123456789:' + ENV['R2_UPDATES_SECRET_ACCESS_KEY'])], self.dir / 'x')[0], '200')
        finally:
            publish.subprocess.run = original
        args, stdin, env = seen[0]
        for value in ENV.values():
            self.assertFalse(any(value in a for a in args))
            self.assertNotIn(value, json.dumps(env))
        self.assertIn(ENV['R2_UPDATES_SECRET_ACCESS_KEY'], stdin)
        self.assertIn('--disable', args)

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


class Draft(unittest.TestCase):
    """R1393-5: publication takes the reviewed draft's own files, checked against the reviewed digest."""
    NAME = 'ModelPlan-1.0.0-4321-arm64.zip'

    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(); self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.zip = b'PK-synthetic-notarized'
        self.appcast = f'<rss><enclosure url="{BASE}/{self.NAME}"/></rss>'.encode()
        receipt = {'bundleIdentifier': 'ai.modelplan.app', 'signing': 'Developer ID Application', 'notarized': True,
                   'stapled': True, 'updateCandidate': True, 'updateFeedURL': FEED, 'version': '1.0.0', 'build': '4321',
                   'archiveSHA256': sha(self.zip)}
        self.files = {self.NAME: self.zip, 'appcast.xml': self.appcast, 'build-receipt.json': json.dumps(receipt).encode(),
                      'SHA256SUMS': f'{sha(self.zip)}  {self.NAME}\n{sha(self.appcast)}  appcast.xml\n'.encode()}
        self.releases = [{'draft': True, 'tag_name': 'macos-v1.0.0', 'assets': [{'name': n, 'id': i} for i, n in enumerate(self.files)]}]

    def api(self, args):
        if args[-1].startswith('repos/modelplan/modelplan/releases?'):
            return json.dumps([self.releases]).encode()
        asset = int(args[-1].rsplit('/', 1)[1])
        return list(self.files.values())[asset]

    def run_draft(self, reviewed=None, out='out'):
        return publish.draft('1.0.0', reviewed or sha(self.zip), FEED, BASE, self.root / out, 'modelplan/modelplan', api=self.api)

    def test_the_reviewed_draft_is_taken_as_is(self):
        self.assertEqual(self.run_draft(), self.NAME)
        self.assertEqual((self.root / 'out' / self.NAME).read_bytes(), self.zip)
        self.assertEqual((self.root / 'out/appcast.xml').read_bytes(), self.appcast)

    def test_other_bytes_than_reviewed_are_refused(self):
        with self.assertRaisesRegex(publish.PublishError, 'not the one reviewed'):
            self.run_draft(reviewed='0' * 64)
        self.files['appcast.xml'] = b'<rss>changed</rss>'
        with self.assertRaises(publish.PublishError):
            self.run_draft(out='out2')
        with self.assertRaises(publish.PublishError):
            self.run_draft(reviewed='not-a-digest', out='out3')

    def test_a_published_or_missing_draft_is_refused(self):
        self.releases[0]['draft'] = False
        with self.assertRaisesRegex(publish.PublishError, 'exactly one draft'):
            self.run_draft()


if __name__ == '__main__':
    unittest.main()
