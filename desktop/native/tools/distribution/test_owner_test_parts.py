# SPDX-License-Identifier: MIT
"""D665: the owner test app exists only after assembly in the protected sign job; its parts are never runnable."""
import hashlib
import importlib.util
import json
import os
import plistlib
import shutil
import stat
import tempfile
import unittest
import zipfile
from pathlib import Path

SPEC = importlib.util.spec_from_file_location('owner_test_parts', Path(__file__).with_name('owner_test_parts.py'))
parts_tool = importlib.util.module_from_spec(SPEC); SPEC.loader.exec_module(parts_tool)


def make_parts(root, edition='community', pin_in_executable=True, extra_files=None):
    parts = Path(root) / 'parts'
    app = parts / 'ModelPlan.app'
    (app / 'Contents/MacOS').mkdir(parents=True)
    (app / 'Contents/Resources').mkdir()
    info = {'CFBundleIdentifier': 'ai.modelplan.app', 'ModelPlanCockpitEntryEnabled': False,
            'ModelPlanEdition': 'official' if edition == 'official' else 'neutral', 'SUFeedURL': 'https://updates.modelplan.ai/macos/appcast.xml'}
    (app / 'Contents/Info.plist').write_bytes(plistlib.dumps(info))
    page = parts / 'Cockpit' / edition
    files = {'index.html': ('synthetic ' + edition + ' page').encode(), **(extra_files or {})}
    for name, data in files.items():
        (page / name).parent.mkdir(parents=True, exist_ok=True)
        (page / name).write_bytes(data)
    manifest = json.dumps({'schemaVersion': 1, 'edition': edition, 'interfaceOnly': True,
                           'files': {name: hashlib.sha256(data).hexdigest() for name, data in files.items()}}).encode()
    (page / 'bundle-manifest.json').write_bytes(manifest)
    pin = hashlib.sha256(manifest).hexdigest()
    (app / 'Contents/MacOS/ModelPlan').write_bytes(b'synthetic executable ' + (pin.encode() if pin_in_executable else b''))
    return parts, pin


class CheckParts(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(); self.addCleanup(self.temp.cleanup)
        self.parts, self.pin = make_parts(self.temp.name)
        self.app = self.parts / 'ModelPlan.app'

    def set_info(self, **changes):
        info = plistlib.loads((self.app / 'Contents/Info.plist').read_bytes())
        for key, value in changes.items():
            if value is None:
                info.pop(key, None)
            else:
                info[key] = value
        (self.app / 'Contents/Info.plist').write_bytes(plistlib.dumps(info))

    def refused(self, needle):
        with self.assertRaises(parts_tool.PartsError) as caught:
            parts_tool.check_parts(self.parts)
        self.assertIn(needle, str(caught.exception))

    def test_closed_app_and_its_pinned_page_pass(self):
        self.assertEqual(parts_tool.check_parts(self.parts), {'edition': 'community', 'manifestSHA256': self.pin, 'files': 1})

    def test_a_runnable_owner_test_app_is_refused(self):
        self.set_info(ModelPlanCockpitEntryEnabled=True); self.refused('entry closed')
        self.set_info(ModelPlanCockpitEntryEnabled=None); self.refused('entry closed')
        self.set_info(ModelPlanCockpitEntryEnabled=False, ModelPlanOwnerTestBuild=True); self.refused('ModelPlanOwnerTestBuild')
        self.set_info(ModelPlanOwnerTestBuild=False); self.refused('ModelPlanOwnerTestBuild')

    def test_a_page_inside_the_app_is_refused(self):
        shutil.copytree(self.parts / 'Cockpit/community', self.app / 'Contents/Resources/Cockpit')
        self.refused('must not ship Cockpit')

    def test_a_build_edition_file_inside_the_app_is_refused(self):
        (self.app / 'Contents/Resources/build-edition.json').write_text('{"edition": "community", "stage": "owner-test"}')
        self.refused('build-edition.json')

    def test_a_page_the_executable_is_not_pinned_to_is_refused(self):
        (self.app / 'Contents/MacOS/ModelPlan').write_bytes(b'synthetic executable without a pin')
        self.refused('build pin')

    def test_a_changed_page_is_refused(self):
        (self.parts / 'Cockpit/community/index.html').write_text('changed')
        self.refused('cockpit page')

    def test_the_other_edition_or_an_extra_part_is_refused(self):
        (self.parts / 'Cockpit/community').rename(self.parts / 'Cockpit/official')
        self.refused('exactly the community edition')
        (self.parts / 'Cockpit/official').rename(self.parts / 'Cockpit/community')
        (self.parts / 'extra.txt').write_text('x')
        self.refused('exactly ModelPlan.app and Cockpit')

    def test_a_linked_page_file_is_refused(self):
        (self.parts / 'Cockpit/community/link').symlink_to('index.html')
        self.refused('linked part')


class Assemble(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(); self.addCleanup(self.temp.cleanup)
        self.parts, self.pin = make_parts(self.temp.name)
        self.output = Path(self.temp.name) / 'release-app'

    def test_assembly_opens_the_entry_with_the_pinned_page_and_leaves_the_parts_closed(self):
        result = parts_tool.assemble(self.parts, self.output)
        app = self.output / 'ModelPlan.app'
        self.assertEqual(result['manifestSHA256'], self.pin)
        info = plistlib.loads((app / 'Contents/Info.plist').read_bytes())
        self.assertIs(info['ModelPlanCockpitEntryEnabled'], True)
        self.assertIs(info['ModelPlanOwnerTestBuild'], True)
        self.assertEqual(info['SUFeedURL'], 'https://updates.modelplan.ai/macos/appcast.xml')
        self.assertEqual((app / 'Contents/Resources/Cockpit/index.html').read_text(), 'synthetic community page')
        self.assertEqual((app / 'Contents/Resources/build-edition.json').read_text(), '{"edition": "community", "stage": "owner-test"}\n')
        # The parts themselves stay closed (they were the public artifact's content).
        self.assertEqual(parts_tool.check_parts(self.parts)['manifestSHA256'], self.pin)

    def test_assembly_refuses_unchecked_parts_and_an_existing_output(self):
        (self.parts / 'ModelPlan.app/Contents/MacOS/ModelPlan').write_bytes(b'no pin')
        with self.assertRaises(parts_tool.PartsError):
            parts_tool.assemble(self.parts, self.output)
        self.assertFalse(self.output.exists())
        self.parts, _ = make_parts(Path(self.temp.name) / 'again')
        self.output.mkdir()
        with self.assertRaises(parts_tool.PartsError):
            parts_tool.assemble(self.parts, self.output)

    def test_official_page_must_match_this_commits_reserved_visuals(self):
        root = Path(self.temp.name)
        pins = parts_tool._pins_module(parts_tool.ROOT)
        reserved_prefix, _ = pins.register(parts_tool.ROOT)
        visuals = parts_tool.ROOT / reserved_prefix
        files = {
            'assets/te/deck-black.svg': (visuals / 'te/deck-black.svg').read_bytes(),
            'runtime/field-scene/launch-field.css': (visuals / 'runtime/field-scene/launch-field.css').read_bytes(),
            'assets/art/rockets/falcon9-256.webp': (visuals / 'runtime/field-scene/rockets/falcon9-256.webp').read_bytes(),
        }
        marks = {'assets/brands/vendor.svg': b'<svg/>', 'assets/SOURCES.md': b'Vendor credits'}
        parts, _ = make_parts(root / 'matching', 'official', extra_files={**files, **marks})
        parts_tool.assemble(parts, self.output)
        for name, data in files.items():
            with self.subTest(name=name):
                # Both the manifest and the executable agree with the altered page.
                parts, _ = make_parts(root / name, 'official', extra_files={**files, name: data + b'changed'})
                parts_tool.check_parts(parts)
                output = root / name / 'out'
                with self.assertRaises(parts_tool.PartsError) as caught:
                    parts_tool.assemble(parts, output)
                self.assertIn('reserved source: ' + name, str(caught.exception))
                self.assertFalse(output.exists())

    def test_official_page_refuses_unmapped_artwork(self):
        for name in ('assets/unmapped.svg', 'assets/SOURCES.md.svg'):
            with self.subTest(name=name):
                parts, _ = make_parts(Path(self.temp.name) / name, 'official', extra_files={name: b'<svg/>'})
                parts_tool.check_parts(parts)
                with self.assertRaises(parts_tool.PartsError) as caught:
                    parts_tool.assemble(parts, self.output)
                self.assertIn('reserved source: ' + name, str(caught.exception))
                self.assertFalse(self.output.exists())

    def test_cli_reports_failure_without_a_traceback(self):
        (self.parts / 'ModelPlan.app/Contents/MacOS/ModelPlan').write_bytes(b'no pin')
        self.assertEqual(parts_tool.main(['assemble', '--parts', str(self.parts), '--output', str(self.output)]), 1)


class CheckArchive(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(); self.addCleanup(self.temp.cleanup)
        self.zip = Path(self.temp.name) / 'parts.zip'

    def write(self, entries):
        with zipfile.ZipFile(self.zip, 'w') as bundle:
            for name, data, link in entries:
                info = zipfile.ZipInfo(name)
                if link:
                    info.external_attr = (stat.S_IFLNK | 0o777) << 16
                bundle.writestr(info, data)

    def test_the_parts_layout_passes(self):
        self.write([('ModelPlan.app/Contents/Info.plist', b'x', False), ('Cockpit/community/index.html', b'x', False),
                    ('ModelPlan.app/Contents/Frameworks/Sparkle.framework/Sparkle', 'Versions/Current/Sparkle', True),
                    ('__MACOSX/._x', b'', False)])
        parts_tool.check_archive(self.zip)

    def test_other_entries_and_links_are_refused(self):
        base = [('ModelPlan.app/Contents/Info.plist', b'x', False)]
        for extra in [('other/file', b'x', False), ('Cockpit/community/link', 'index.html', True),
                      ('ModelPlan.app/Contents/escape', '../../Cockpit', True), ('ModelPlan.app/../x', b'x', False)]:
            with self.subTest(extra=extra[0]):
                self.write(base + [extra])
                with self.assertRaises(parts_tool.PartsError):
                    parts_tool.check_archive(self.zip)
        self.write([('Cockpit/community/index.html', b'x', False)])
        with self.assertRaises(parts_tool.PartsError):
            parts_tool.check_archive(self.zip)


if __name__ == '__main__':
    unittest.main()
