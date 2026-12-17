# SPDX-License-Identifier: MIT
import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('bundle_pin_guard', Path(__file__).with_name('check-bundle-pins.py'))
guard = importlib.util.module_from_spec(spec)
spec.loader.exec_module(guard)


class BundleMetadataTests(unittest.TestCase):
    def test_official_te_logo_matches_the_reserved_svg(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            path = root / 'desktop/reserved/te/deck-black.svg'
            path.parent.mkdir(parents=True)
            svg = b'<svg />'
            path.write_bytes(svg)
            files = {'assets/te/deck-black.svg': svg}
            guard.check_register(root, 'official', files, 'desktop/reserved/', {})
            files['assets/te/deck-black.svg'] = b'<svg><path /></svg>'
            with self.assertRaisesRegex(ValueError, 'differs from its reserved source'):
                guard.check_register(root, 'official', files, 'desktop/reserved/', {})

    def test_appledouble_is_ignored_but_corruption_is_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'source-policy.json').write_text(json.dumps({'reservedVisuals': {'prefix': 'desktop/reserved/', 'binaries': {}}}))
            factory = root / guard.FACTORY
            factory.parent.mkdir(parents=True)
            factory.write_text('public static let manifestPins = CockpitBuildPins.manifest\n')
            for edition in ('community', 'official'):
                bundle = root / 'desktop/cockpit/.tmp' / edition
                bundle.mkdir(parents=True)
                content = b'synthetic public bundle'
                (bundle / 'index.html').write_bytes(content)
                manifest = json.dumps(dict(schemaVersion=1, edition=edition, interfaceOnly=True,
                                           files={'index.html': hashlib.sha256(content).hexdigest()})).encode()
                (bundle / 'bundle-manifest.json').write_bytes(manifest)
                (bundle / '._index.html').write_bytes(b'metadata')
                metadata_dir = bundle / '._transport'
                metadata_dir.mkdir()
                (metadata_dir / 'unlisted').write_bytes(b'metadata')
            self.assertEqual([entry['files'] for entry in guard.write(root)], [1, 1])
            result = subprocess.run([sys.executable, '-B', str(Path(guard.__file__)), '--repo', str(root)],
                                    check=True, capture_output=True, text=True)
            self.assertEqual([entry['files'] for entry in json.loads(result.stdout)], [1, 1])
            (root / 'desktop/cockpit/.tmp/community/index.html').write_bytes(b'corrupt')
            with self.assertRaises(ValueError):
                guard.validate(root)


if __name__ == '__main__':
    unittest.main()
