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


if __name__ == '__main__':
    unittest.main()
