# SPDX-License-Identifier: MIT
"""Guard (#1869): a packaged app never reaches SwiftPM's Bundle.module, which ends the process on any Mac but the one that
built it. Resource lookups go through ResourceLookup, and the packager copies each bundle they ask for."""
import re
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(ROOT / 'desktop/native/tools/distribution'))
from test_package_neutral_hook import PackageNeutralFixture  # noqa: E402

# The uses that an .app cannot reach: a command-line check tool, and the menu-bar image and the text catalogue, which
# resolve an .app first. The catalogue reads a whole folder, and its package serves clients without ResourceLookup.
MENU_BAR = 'desktop/native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/CommunityMenuBar.swift'
CATALOGUE = 'clients/swift/ModelPlanWire/Sources/ModelPlanWire/Catalogue.swift'
ALLOWED = {'desktop/native/ContractChecks/Checks.swift': ['let indexURL = Bundle.module.url('],
           MENU_BAR: ['static var buildBundleURL: URL { Bundle.module.', 'packagedBundleURL(appURL: appURL) ?? Bundle.module.'],
           CATALOGUE: ['''if main.bundleURL.pathExtension == "app" {
            let resources = main.resourceURL ?? main.bundleURL.appendingPathComponent("Contents/Resources")
            root = resources.appendingPathComponent("ModelPlanWire_ModelPlanWire.bundle")
        } else {
            root = Bundle.module.bundleURL
        }''']}
# D57/D321: reserved artwork ships in the official edition only. #3274: the window layouts are MIT and place the
# Settings window, which both editions open, so both carry them.
OFFICIAL_ONLY = {'ModelPlanOfficialDock', 'ModelPlanTEShellVisuals', 'ModelPlanTEMarks'}
BOTH_EDITIONS = {'ModelPlanAppIntegration', 'ModelPlanDockResources', 'ModelPlanTEWindowLayout', 'ModelPlanWire'}
MODULE = re.compile(r'(?<!module: )(?:\bBundle)?\.module\b')
ASKED = re.compile(r'ResourceLookup\.file\("(\w+)"|"(\w+)_\2\.bundle"')


def unsafe(code, allowed=()):
    for text in allowed:
        code = code.replace(text, '', 1)
    return [match.group(0) for match in MODULE.finditer(code)]


def bundles(code):
    return {one or other for one, other in ASKED.findall(code)}


class PackagedResourceGuardTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.sources = {}
        for top in ('desktop', 'clients'):
            for path in sorted((ROOT / top).rglob('*.swift')):
                relative = path.relative_to(ROOT).as_posix()
                if not re.search(r'/(Tests|AppCLIContractTests|\.build|node_modules)/', relative):
                    cls.sources[relative] = re.sub(r'(?m)^\s*//.*$', '', path.read_text(encoding='utf-8'))
        cls.asked = {path: bundles(code) for path, code in cls.sources.items() if bundles(code)}

    def test_bundle_module_is_only_a_lookup_argument(self):
        found = {path: unsafe(code, ALLOWED.get(path, ())) for path, code in self.sources.items()}
        self.assertEqual({path: uses for path, uses in found.items() if uses}, {})
        for code in ('Bundle.module.url(forResource: "a", withExtension: "b")', 'packaged ?? Bundle.module', 'let b: Bundle = .module'):
            self.assertTrue(unsafe(code), code)

    def test_every_lookup_names_the_bundle_of_its_own_target(self):
        self.assertEqual(set().union(*self.asked.values()), BOTH_EDITIONS | OFFICIAL_ONLY)
        for path, names in self.asked.items():
            folder = (ROOT / path).parent
            while not (folder / 'Package.swift').is_file():
                folder = folder.parent
            manifest = (folder / 'Package.swift').read_text(encoding='utf-8')
            for name in names:
                with self.subTest(path=path, bundle=name):
                    self.assertRegex(manifest, r'Package\(\s*name: "' + name + '"')
                    self.assertRegex(manifest, r'(?s)\.target\(\s*name: "' + name + r'".*?resources: \[\.copy')

    def test_the_packager_copies_each_bundle_the_app_asks_for(self):
        asked = set().union(*self.asked.values())
        for edition, expected in (('official', asked), ('neutral', asked - OFFICIAL_ONLY)):
            with self.subTest(edition=edition), tempfile.TemporaryDirectory() as folder:
                fixture = PackageNeutralFixture(Path(folder))
                result = fixture.run(environment={'MODELPLAN_EDITION': edition})
                self.assertEqual(result.returncode, 0, result.stderr)
                resources = fixture.output / 'ModelPlan.app/Contents/Resources'
                self.assertEqual({path.name for path in resources.glob('*.bundle')}, {f'{name}_{name}.bundle' for name in expected})


if __name__ == '__main__':
    unittest.main()
