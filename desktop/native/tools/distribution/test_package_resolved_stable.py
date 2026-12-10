# SPDX-License-Identifier: MIT
"""#1393 follow-up: Package.resolved of ModelPlanAppIntegration must not flip with MODELPLAN_SPARKLE.

SwiftPM prunes a pin whose package the manifest does not declare, so a plain `swift build` used to delete the
tracked Sparkle pin. The manifest therefore declares the Sparkle package unconditionally; only the product link
and the compile define are gated by the flag. Static checks here (Linux); mac-compile proves a real build leaves
the file unchanged.
"""
import json
import re
import unittest
from pathlib import Path

PKG = Path(__file__).resolve().parents[2] / 'ModelPlanAppIntegration'
MANIFEST = (PKG / 'Package.swift').read_text()
SPARKLE_URL = 'https://github.com/sparkle-project/Sparkle'


class PackageResolvedStableTests(unittest.TestCase):
    def test_sparkle_package_is_declared_for_every_build(self):
        self.assertRegex(MANIFEST, r'(?m)^\s*\.package\(url: "' + re.escape(SPARKLE_URL) + r'", exact: "[0-9.]+"\),?\s*$',
                         'Sparkle must be a plain dependencies entry, not behind the MODELPLAN_SPARKLE flag')
        self.assertNotRegex(MANIFEST, r'sparklePackage', 'no flag-gated dependency list may remain')

    def test_link_and_define_stay_behind_the_flag(self):
        self.assertRegex(MANIFEST, r'let sparkleProduct: \[Target\.Dependency\] = sparkleUpdater \?')
        self.assertRegex(MANIFEST, r'let sparkleDefine: \[SwiftSetting\] = sparkleUpdater \?')
        self.assertIn('+ sparkleProduct', MANIFEST)
        self.assertIn('swiftSettings: sparkleDefine', MANIFEST)

    def test_committed_pin_matches_the_manifest_version(self):
        version = re.search(r'sparkle-project/Sparkle", exact: "([0-9.]+)"', MANIFEST).group(1)
        pins = json.loads((PKG / 'Package.resolved').read_text())['pins']
        self.assertEqual([(p['identity'], p['state']['version']) for p in pins], [('sparkle', version)])


if __name__ == '__main__':
    unittest.main()
