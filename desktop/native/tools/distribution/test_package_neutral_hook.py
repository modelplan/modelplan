# SPDX-License-Identifier: MIT
"""Shell-orchestration fixtures only; no real build, signature, helper or GUI proof.

Artifact names and pin fields follow M3's published contract. Universal/signature
validation is an inert boundary here; these tests prove shell orchestration,
early pin rejection and verifier failure propagation, not a real signed artifact.
"""
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[4]


class PackageNeutralFixture:
    def __init__(self, root):
        self.root = root
        self.repo = root / 'repo'
        self.bin = root / 'bin'
        self.bin.mkdir()
        self.home = root / 'home'
        self.home.mkdir()
        self.log = root / 'commands.jsonl'
        self.log.write_text('')
        self.script = self.repo / 'desktop/native/tools/package-neutral.sh'
        self.script.parent.mkdir(parents=True)
        shutil.copyfile(ROOT / 'desktop/native/tools/package-neutral.sh', self.script)
        # The real release-names check runs inside packaging (D57).
        (self.script.parent / 'distribution').mkdir()
        shutil.copyfile(ROOT / 'desktop/native/tools/distribution/check_release_names.py',
                        self.script.parent / 'distribution/check_release_names.py')
        message = self.repo / 'cli/internal/catalogue/i18n/messages/summary/summary.readersOff.json'
        message.parent.mkdir(parents=True)
        message.write_text('{"en":"Reading is off","zh-CN":"读取已关闭"}')
        (self.repo / 'LICENSE').write_text('Synthetic MIT fixture; no product or helper bytes.')
        visuals = self.repo / json.loads((ROOT / 'source-policy.json').read_text())['reservedVisuals']['prefix']
        visuals.mkdir(parents=True)
        (visuals / 'LICENSE.md').write_text('Synthetic visuals license')
        (visuals / 'icons').mkdir()
        (visuals / 'icons/AppIcon.icns').write_bytes(b'icns synthetic')
        te = visuals / 'te'
        te.mkdir()
        for pixels in (16, 32):
            (te / f'menubar-mark-v2-{pixels}.png').write_bytes(f'synthetic TE {pixels}'.encode())
        (self.repo / 'THIRD-PARTY-TRADEMARKS.md').write_text('Synthetic trademark notice')
        # D531: a synthetic committed Sparkle public key (32 zero bytes), read only by MODELPLAN_SPARKLE=1 packages.
        (self.repo / 'desktop/native/update').mkdir(parents=True)
        (self.repo / 'desktop/native/update/sparkle-public-key.txt').write_text('A' * 43 + '=\n')
        # The committed accent colours that packaging compiles with actool.
        shutil.copytree(ROOT / 'desktop/native/SettingsColors.xcassets',
                        self.repo / 'desktop/native/SettingsColors.xcassets')
        self.archives = root / 'archives'
        self.archives.mkdir()
        sums = []
        for arch in ['arm64', 'amd64']:
            archive = self.archives / f'modelplan_darwin_{arch}.tar.gz'
            with tarfile.open(archive, 'w:gz') as file:
                for name, data in [('modelplan', b'synthetic CLI ' + arch.encode()),
                                   ('THIRD-PARTY-NOTICES.md', b'synthetic notices')]:
                    entry = tarfile.TarInfo(f'modelplan_darwin_{arch}/{name}')
                    entry.size = len(data)
                    file.addfile(entry, io.BytesIO(data))
            sums.append(f'{hashlib.sha256(archive.read_bytes()).hexdigest()}  {archive.name}\n')
        (self.archives / 'checksums.txt').write_text(''.join(sums))
        stub = '#!' + sys.executable + '\n' + r'''import json, os
from pathlib import Path
import sys
name = Path(sys.argv[0]).name
args = sys.argv[1:]
with open(os.environ['PACKAGING_COMMAND_LOG'], 'a') as output:
    output.write(json.dumps({'command': name, 'args': args}) + '\n')
if name == 'git':
    if args[-2:] == ['rev-parse', 'HEAD']:
        print('a' * 40)
    elif args[-2:] != ['status', '--porcelain']:
        raise SystemExit('unsupported fixture git command')
elif name == 'swift':
    scratch = Path(args[args.index('--scratch-path') + 1])
    triple = args[args.index('--triple') + 1]
    arch = triple.split('-')[0]
    configuration = args[args.index('--configuration') + 1]
    # SwiftPM's own answer to --show-bin-path: the classic layout, or the one newer toolchains use.
    if os.environ.get('PACKAGING_BIN_LAYOUT') == 'new':
        build = scratch / 'out/Products' / configuration.capitalize()
    else:
        build = scratch / (arch + '-apple-macosx') / configuration
    if '--show-bin-path' in args:
        print(build.parent / 'missing' if os.environ.get('PACKAGING_BIN_PATH_MISSING') == '1' else build)
        raise SystemExit(0)
    build.mkdir(parents=True)
    (build / 'ModelPlanCommunityApp').write_bytes(b'synthetic App executable ' + arch.encode())
    layout = os.environ.get('PACKAGING_WIRE_LAYOUT', 'Contents/Resources/messages')
    messages = build / 'ModelPlanWire_ModelPlanWire.bundle' / layout
    message = messages / 'summary/summary.readersOff.json'
    message.parent.mkdir(parents=True)
    if os.environ.get('PACKAGING_WIRE_MISSING') != '1':
        message.write_text('{"en":"Reading is off","zh-CN":"读取已关闭"}')
    resources = build / 'ModelPlanAppIntegration_ModelPlanAppIntegration.bundle'
    resources.mkdir()
    (resources / 'fixture.txt').write_text('synthetic resource')
    (resources / 'Resources').mkdir()
    for tray in ('tray.png', 'tray@2x.png', 'NOTICE.md'):
        (resources / 'Resources' / tray).write_text('synthetic reserved tray ' + tray)
    official = build / 'ModelPlanOfficialDock_ModelPlanOfficialDock.bundle'
    official.mkdir()
    (official / 'fixture.txt').write_text('synthetic official resource')
    # The native TE deck and the Settings frame draw with these; they ship only in the official edition (P2-39, P2-26).
    nested = 'Contents/Resources/' if os.environ.get('PACKAGING_NESTED_TE') == '1' else ''
    for extra, files in {'ModelPlanTEMarks': ['logo/ring-silver-ink-32.svg', 'logo/ring-black-ink-32.svg'],
                         'ModelPlanTEShellVisuals': ['Scenes/silver.scene.json', 'Scenes/black.scene.json'],
                         'ModelPlanTEWindowLayout': ['deck.layout.json', 'windows.layout.json']}.items():
        if os.environ.get('PACKAGING_WITHOUT_BUNDLE') == extra:
            continue
        for relative in files:
            if os.environ.get('PACKAGING_WITHOUT_FILE') == relative:
                continue
            part = build / (extra + '_' + extra + '.bundle') / (nested + relative)
            part.parent.mkdir(parents=True, exist_ok=True)
            part.write_text('synthetic ' + extra)
    dock = build / 'ModelPlanDockResources_ModelPlanDockResources.bundle'
    relative_mark = ('Resources/Marks/zai-white.svg' if os.environ.get('PACKAGING_FLAT_BUNDLE') == '1'
                     else 'Contents/Resources/Resources/Marks/zai-white.svg')
    mark = dock / relative_mark
    mark.parent.mkdir(parents=True)
    if os.environ.get('PACKAGING_NO_BETA_MARK') != '1':
        mark.write_text('synthetic beta-only mark')
    if os.environ.get('PACKAGING_DUPLICATE_BETA_MARK') == '1':
        duplicate = dock / 'other' / 'zai-white.svg'
        duplicate.parent.mkdir(parents=True)
        duplicate.write_text('synthetic duplicate')
    # SwiftPM copies the Sparkle binary framework next to the product (used only by MODELPLAN_SPARKLE=1 packages).
    sparkle = build / 'Sparkle.framework/Versions/B'
    (sparkle / 'Updater.app').mkdir(parents=True)
    (sparkle / 'Autoupdate').write_bytes(b'synthetic Autoupdate')
elif name == 'ditto':
    import shutil
    shutil.copytree(args[-2], args[-1], symlinks=True)
elif name == 'install_name_tool':
    pass
elif name == 'xcrun':
    if args[:1] == ['actool']:
        catalog, resources = Path(args[1]), Path(args[3])
        if (args[2] != '--compile' or args[4:] != ['--platform', 'macosx', '--minimum-deployment-target', '15.0',
                                                   '--target-device', 'mac']
                or catalog.name != 'SettingsColors.xcassets'
                or not (catalog / 'AccentColor.colorset/Contents.json').is_file() or not resources.is_dir()):
            raise SystemExit('unsupported fixture actool command')
        (resources / 'Assets.car').write_bytes(b'synthetic compiled colours; not an actool proof')
        raise SystemExit(0)
    if args[:2] == ['lipo', '-archs']:
        print(os.environ.get('PACKAGING_ARCHS', 'arm64')); raise SystemExit(0)
    if args[:2] != ['lipo', '-create']:
        raise SystemExit('unsupported fixture xcrun command')
    split = args.index('-output')
    Path(args[split + 1]).write_bytes(b''.join(Path(p).read_bytes() for p in args[2:split]))
elif name == 'npm':
    # Synthetic canonical cockpit editions; the real build and pin check run in CI (u11-native).
    cockpit = Path(args[args.index('--prefix') + 1])
    for edition in ('community', 'official'):
        out = cockpit / '.tmp' / edition
        out.mkdir(parents=True, exist_ok=True)
        page = ('synthetic ' + edition + ' cockpit').encode()
        (out / 'index.html').write_bytes(page)
        import hashlib
        (out / 'bundle-manifest.json').write_text(json.dumps({'schemaVersion': 1, 'edition': edition, 'interfaceOnly': True,
                                                             'files': {'index.html': hashlib.sha256(page).hexdigest()}}))
elif name == 'python3':
    if args and args[0].endswith('/source_cli.py'):
        assert '--prepare' in args
        sys.exit(0)
    if args and args[0].endswith('/check-bundle-pins.py'):
        variable = 'PACKAGING_APP_PIN_EXIT' if '--app' in args else 'PACKAGING_PIN_EXIT'
        raise SystemExit(int(os.environ.get(variable, '0')))
    if args and args[0].endswith('/check_app_architectures.py'):
        raise SystemExit(0)
    if args and args[0].endswith('/embed_fixed_helper.py'):
        raise SystemExit(int(os.environ.get('PACKAGING_EMBED_EXIT', '0')))
    if args and args[0].endswith('/check_embedded_agent.py'):
        raise SystemExit(int(os.environ.get('PACKAGING_FINAL_CHECK_EXIT', '0')))
    if not args or not args[0].endswith('/write-consent-bundle-identity.py'):
        os.execv(os.environ['PACKAGING_REAL_PYTHON'], [os.environ['PACKAGING_REAL_PYTHON']] + args)
# Signing and verifier statuses are explicit inert boundaries here. Tests
# assert the actual shell forwards pins and propagates verifier failures;
# real universal/signature validation belongs to the canonical U7 tool tests.
'''
        for name in ['git', 'swift', 'xcrun', 'codesign', 'python3', 'npm', 'ditto', 'install_name_tool']:
            command = self.bin / name
            command.write_text(stub)
            command.chmod(0o700)
        self.output = root / 'packaged'
        # A stale generated pins file from an earlier local build.
        self.generated = self.repo / 'desktop/native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/CockpitBundlePins.generated.swift'
        self.generated.parent.mkdir(parents=True)
        self.generated.write_text('stale')
        self.artifact = root / 'credential-artifact'
        self.artifact.mkdir()
        self.credential = self.artifact / 'modelplan-credential-agent'
        self.credential.write_bytes(b'synthetic credential artifact; not a Mach-O or signing proof')
        self.credential_sha = hashlib.sha256(self.credential.read_bytes()).hexdigest()
        (self.artifact / 'credential-agent.json').write_text(json.dumps({
            'schemaVersion': 1, 'sha256': self.credential_sha, 'bytes': self.credential.stat().st_size,
            'inputSHA256': 'b' * 64, 'bundleIdentifier': 'ai.modelplan.credential-agent'}))

    def run(self, *, arguments=(), environment=None):
        env = {'PATH': str(self.bin) + ':/usr/bin:/bin', 'HOME': str(self.home),
               'TMPDIR': str(self.root), 'LANG': 'en_US.UTF-8',
               'PACKAGING_COMMAND_LOG': str(self.log), 'PACKAGING_REAL_PYTHON': sys.executable,
               'MODELPLAN_CREDENTIAL_AGENT_ARTIFACT': str(self.artifact),
               'MODELPLAN_CREDENTIAL_AGENT_SHA256': self.credential_sha}
        for key, value in (environment or {}).items():
            if value is None:
                env.pop(key, None)
            else:
                env[key] = value
        return subprocess.run(['/bin/bash', str(self.script), str(self.archives), str(self.output), *arguments],
                              env=env, capture_output=True, text=True, timeout=15)

    def commands(self):
        return [json.loads(line) for line in self.log.read_text().splitlines()]

    @staticmethod
    def snapshot(paths):
        return {str(p): hashlib.sha256(p.read_bytes()).hexdigest() for p in paths}


class PackageNeutralHookTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.fixture = PackageNeutralFixture(Path(self.temp.name))

    def test_flat_wire_bundle_is_verified_before_signing(self):
        result = self.fixture.run(environment={'PACKAGING_WIRE_LAYOUT': 'messages'})
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('Verified packaged catalogue', result.stdout)

    def test_missing_wire_message_stops_before_signing(self):
        result = self.fixture.run(environment={'PACKAGING_WIRE_MISSING': '1'})
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('Missing or stale packaged catalogue', result.stderr)
        self.assertFalse(any(c['command'] == 'codesign' for c in self.fixture.commands()))

    def test_current_script_orchestration_orders_identity_before_outer_seal(self):
        inputs = list(self.fixture.archives.iterdir()) + list(self.fixture.artifact.iterdir())
        before = self.fixture.snapshot(inputs)
        result = self.fixture.run()
        self.assertEqual(result.returncode, 0, result.stderr)
        commands = self.fixture.commands()
        identity = next(i for i, c in enumerate(commands) if c['command'] == 'python3' and c['args'][0].endswith('/write-consent-bundle-identity.py'))
        prepare = next(i for i, c in enumerate(commands) if c['command'] == 'python3' and c['args'][0].endswith('/source_cli.py'))
        compile_app = next(i for i, c in enumerate(commands) if c['command'] == 'swift')
        self.assertLess(prepare, compile_app)
        self.assertIn('-DMODELPLAN_APP_ENGINE', commands[compile_app]['args'])
        self.assertIn('--engine', commands[identity]['args'])
        seals = [(i, c['args'][-1]) for i, c in enumerate(commands)
                 if c['command'] == 'codesign' and '--force' in c['args']]
        self.assertEqual(len(seals), 2)
        self.assertTrue(seals[0][1].endswith('/Contents/Helpers/modelplan'))
        self.assertLess(seals[0][0], identity)
        self.assertLess(identity, seals[1][0])
        self.assertTrue(seals[1][1].endswith('/ModelPlan.app'))
        embed = next(i for i, c in enumerate(commands) if c['command'] == 'python3' and c['args'][0].endswith('/embed_fixed_helper.py'))
        final = commands[-1]
        self.assertLess(embed, seals[1][0])
        self.assertTrue(final['args'][0].endswith('/check_embedded_agent.py'))
        self.assertIn('--single', final['args'])
        self.assertEqual(final['args'][final['args'].index('--expected-sha256') + 1], self.fixture.credential_sha)
        embed_args = commands[embed]['args']
        self.assertIn('--universal', embed_args)
        self.assertEqual(embed_args[embed_args.index('--expected-sha256') + 1], self.fixture.credential_sha)
        self.assertTrue(all(not c['args'][0].endswith('/build_fixed_helper.py') for c in commands if c['command'] == 'python3'))
        self.assertTrue(all('credential-agent' not in target for _, target in seals))
        self.assertEqual(self.fixture.snapshot(inputs), before)
        resources = self.fixture.output / 'ModelPlan.app' / 'Contents' / 'Resources'
        self.assertFalse(list((resources / 'ModelPlanDockResources_ModelPlanDockResources.bundle').rglob('zai-white.svg')))
        # D57/D321: a build from source is the neutral edition: no reserved artwork (official icon, Dock
        # bundle, menu-bar template), but the reserved licence stays because the drawing code is linked.
        self.assertFalse((resources / 'ModelPlanOfficialDock_ModelPlanOfficialDock.bundle').exists())
        integration = resources / 'ModelPlanAppIntegration_ModelPlanAppIntegration.bundle'
        self.assertTrue((integration / 'fixture.txt').is_file())
        self.assertEqual([p.name for p in integration.rglob('*') if p.is_file()], ['fixture.txt'])
        self.assertEqual((resources / 'VISUAL-LICENSE.md').read_text(), 'Synthetic visuals license')
        self.assertFalse((resources / 'AppIcon.icns').exists())
        self.assertFalse((resources / 'TE').exists())
        self.assertNotIn('CFBundleIconFile', (resources.parent / 'Info.plist').read_text())
        self.assertTrue((resources / 'THIRD-PARTY-TRADEMARKS.md').is_file())
        self.assertEqual((resources / 'LICENSE.txt').read_bytes(), (self.fixture.repo / 'LICENSE').read_bytes())
        self.assertTrue((resources / 'CLI-THIRD-PARTY-NOTICES.md').is_file())
        # The app accent is compiled into the bundle and named in Info.plist.
        self.assertTrue((resources / 'Assets.car').is_file())
        self.assertIn('<key>NSAccentColorName</key><string>AccentColor</string>', (resources.parent / 'Info.plist').read_text())

    def test_official_edition_adds_the_official_icon_and_visuals_licence(self):
        result = self.fixture.run(environment={'MODELPLAN_EDITION': 'official'})
        self.assertEqual(result.returncode, 0, result.stderr)
        resources = self.fixture.output / 'ModelPlan.app' / 'Contents' / 'Resources'
        self.assertEqual((resources / 'VISUAL-LICENSE.md').read_text(), 'Synthetic visuals license')
        self.assertEqual((resources / 'AppIcon.icns').read_bytes(), b'icns synthetic')
        for pixels in (16, 32):
            self.assertEqual((resources / f'TE/menubar-mark-v2-{pixels}.png').read_bytes(), f'synthetic TE {pixels}'.encode())
        self.assertIn('<key>CFBundleIconFile</key><string>AppIcon</string>', (resources.parent / 'Info.plist').read_text())
        self.assertTrue((resources / 'ModelPlanOfficialDock_ModelPlanOfficialDock.bundle' / 'fixture.txt').is_file())
        self.assertTrue((resources / 'ModelPlanAppIntegration_ModelPlanAppIntegration.bundle/Resources/tray@2x.png').is_file())
        self.assertFalse(list((resources / 'ModelPlanDockResources_ModelPlanDockResources.bundle').rglob('zai-white.svg')))

    TE_BUNDLES = ('ModelPlanTEMarks', 'ModelPlanTEShellVisuals', 'ModelPlanTEWindowLayout')

    def test_p2_26_only_the_official_package_carries_the_artwork_bundles(self):
        for edition, nested in (('official', '0'), ('official', '1'), ('neutral', '0')):
            with self.subTest(edition=edition, nested=nested), tempfile.TemporaryDirectory() as folder:
                fixture = PackageNeutralFixture(Path(folder))
                result = fixture.run(environment={'MODELPLAN_EDITION': edition, 'PACKAGING_NESTED_TE': nested})
                self.assertEqual(result.returncode, 0, result.stderr)
                resources = fixture.output / 'ModelPlan.app/Contents/Resources'
                for name in ('ModelPlanOfficialDock', 'ModelPlanTEMarks', 'ModelPlanTEShellVisuals'):
                    self.assertEqual((resources / f'{name}_{name}.bundle').is_dir(), edition == 'official', name)
                # #3274: the MIT window layouts place the Settings window of both editions.
                self.assertTrue((resources / 'ModelPlanTEWindowLayout_ModelPlanTEWindowLayout.bundle').is_dir())

    def test_p2_26_an_official_package_that_cannot_draw_the_deck_is_refused(self):
        cases = [{'PACKAGING_WITHOUT_BUNDLE': name} for name in self.TE_BUNDLES]
        cases += [{'PACKAGING_WITHOUT_FILE': name} for name in (
            'logo/ring-silver-ink-32.svg', 'logo/ring-black-ink-32.svg', 'Scenes/silver.scene.json', 'Scenes/black.scene.json', 'deck.layout.json')]
        for case in cases:
            with self.subTest(case=case), tempfile.TemporaryDirectory() as folder:
                fixture = PackageNeutralFixture(Path(folder))
                result = fixture.run(environment={'MODELPLAN_EDITION': 'official', **case})
                self.assertNotEqual(result.returncode, 0)
                name = next(iter(case.values()))
                self.assertIn(name, result.stderr)

    def test_packaging_refuses_a_neutral_bundle_that_still_carries_reserved_art(self):
        # The packager runs the edition check before sealing: a reserved Dock bundle in a neutral app stops it.
        script = self.fixture.script.read_text()
        self.fixture.script.write_text(script.replace('if [ "$edition" = official ]; then\n    cp -R "$bin_path',
                                                      'if true; then\n    cp -R "$bin_path', 1))
        result = self.fixture.run()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('neutral edition carries reserved artwork', result.stderr)
        self.assertFalse(any(c['command'] == 'codesign' and '--force' in c['args'] and c['args'][-1].endswith('.app')
                             for c in self.fixture.commands()))

    def test_unknown_edition_fails_before_building(self):
        result = self.fixture.run(environment={'MODELPLAN_EDITION': 'community'})
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('MODELPLAN_EDITION must be neutral (default) or official', result.stderr)
        self.assertEqual(self.fixture.commands(), [])

    def test_flat_resource_bundle_excludes_beta_only_mark(self):
        result = self.fixture.run(environment={'PACKAGING_FLAT_BUNDLE': '1'})
        self.assertEqual(result.returncode, 0, result.stderr)
        bundle = self.fixture.output / 'ModelPlan.app' / 'Contents' / 'Resources' / 'ModelPlanDockResources_ModelPlanDockResources.bundle'
        self.assertFalse(list(bundle.rglob('zai-white.svg')))

    def test_absent_or_duplicate_beta_mark_fails_closed(self):
        for env in ({'PACKAGING_NO_BETA_MARK': '1'}, {'PACKAGING_DUPLICATE_BETA_MARK': '1'}):
            with self.subTest(environment=env):
                with tempfile.TemporaryDirectory() as folder:
                    fixture = PackageNeutralFixture(Path(folder))
                    result = fixture.run(environment=env)
                    self.assertNotEqual(result.returncode, 0)
                    self.assertIn('Expected exactly one beta-only Z.ai mark', result.stderr)
                    self.assertFalse(any(c['command'] == 'codesign' for c in fixture.commands()))

    def test_existing_output_fails_without_building_or_signing(self):
        self.fixture.output.mkdir()
        result = self.fixture.run()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('refusing overwrite', result.stderr)
        self.assertEqual(self.fixture.commands(), [])

    def test_existing_cli_pin_mismatch_fails_before_any_seal(self):
        archive = self.fixture.archives / 'modelplan_darwin_arm64.tar.gz'
        archive.write_bytes(archive.read_bytes() + b'changed')
        result = self.fixture.run()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('Official CLI checksum mismatch', result.stderr)
        self.assertFalse(any(c['command'] == 'codesign' for c in self.fixture.commands()))

    def test_missing_independent_credential_pin_fails_before_build(self):
        result = self.fixture.run(environment={'MODELPLAN_CREDENTIAL_AGENT_SHA256': None})
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.fixture.commands(), [])

    def test_missing_artifact_pin_file_fails_before_build(self):
        (self.fixture.artifact / 'credential-agent.json').unlink()
        result = self.fixture.run()
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.fixture.commands(), [])

    def test_mismatched_credential_pin_fails_before_build(self):
        result = self.fixture.run(environment={'MODELPLAN_CREDENTIAL_AGENT_SHA256': '0' * 64})
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('Credential helper pin mismatch', result.stderr)
        self.assertEqual(self.fixture.commands(), [])

    def test_embed_verifier_failure_prevents_outer_seal(self):
        result = self.fixture.run(environment={'PACKAGING_EMBED_EXIT': '47'})
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(any(c['command'] == 'codesign' for c in self.fixture.commands()))

    def test_final_pin_verifier_failure_fails_packaging(self):
        result = self.fixture.run(environment={'PACKAGING_FINAL_CHECK_EXIT': '48'})
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.fixture.commands()[-1]['command'], 'python3')


class BinPathTests(unittest.TestCase):
    """The package copies from the directory SwiftPM reports (--show-bin-path), whatever layout the toolchain uses."""

    def package(self, layout, *, official=False, sparkle=False):
        with tempfile.TemporaryDirectory() as root:
            fixture = PackageNeutralFixture(Path(root))
            environment = {'PACKAGING_BIN_LAYOUT': layout}
            if official:
                environment['MODELPLAN_EDITION'] = 'official'
            if sparkle:
                environment.update({'MODELPLAN_SPARKLE': '1', 'MODELPLAN_UPDATE_CHANNEL': 'beta',
                                    'MODELPLAN_UPDATE_FEED_URL': 'https://updates.modelplan.ai/macos/appcast.xml'})
            result = fixture.run(environment=environment)
            self.assertEqual(result.returncode, 0, result.stderr)
            app = fixture.output / 'ModelPlan.app/Contents'
            self.assertEqual((app / 'MacOS/ModelPlan').read_bytes(), b'synthetic App executable arm64')
            resources = app / 'Resources'
            self.assertTrue((resources / 'ModelPlanAppIntegration_ModelPlanAppIntegration.bundle/fixture.txt').is_file())
            self.assertTrue((resources / 'ModelPlanDockResources_ModelPlanDockResources.bundle').is_dir())
            if official:
                self.assertTrue((resources / 'ModelPlanOfficialDock_ModelPlanOfficialDock.bundle/fixture.txt').is_file())
            if sparkle:
                self.assertTrue((app / 'Frameworks/Sparkle.framework/Versions/B/Autoupdate').is_file())
            queries = [c for c in fixture.commands() if c['command'] == 'swift' and '--show-bin-path' in c['args']]
            self.assertEqual(len(queries), 1)
            for flag in ('--package-path', '--scratch-path', '--configuration', '--triple'):
                self.assertIn(flag, queries[0]['args'])

    def test_classic_layout_holds_every_bundle(self):
        self.package('old', official=True, sparkle=True)

    def test_new_toolchain_layout_holds_every_bundle(self):
        self.package('new', official=True, sparkle=True)

    def test_new_layout_neutral_package(self):
        self.package('new')

    def test_missing_bin_path_stops_with_a_clear_message(self):
        with tempfile.TemporaryDirectory() as root:
            fixture = PackageNeutralFixture(Path(root))
            result = fixture.run(environment={'PACKAGING_BIN_PATH_MISSING': '1'})
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('SwiftPM bin path', result.stderr)
            self.assertIn('is not a directory holding ModelPlanCommunityApp', result.stderr)
            self.assertFalse(any(c['command'] == 'codesign' for c in fixture.commands()))


class AppleSiliconPackageTests(unittest.TestCase):
    def test_neutral_package_builds_and_embeds_only_arm64(self):
        with tempfile.TemporaryDirectory() as root:
            fixture = PackageNeutralFixture(Path(root))
            result = fixture.run()
            self.assertEqual(result.returncode, 0, result.stderr)
            commands = fixture.commands()
            builds = [c for c in commands if c['command'] == 'swift' and 'build' in c['args'] and '--show-bin-path' not in c['args']]
            self.assertEqual(len(builds), 1)
            self.assertIn('arm64-apple-macosx14.0', builds[0]['args'])
            embed = next(c for c in commands if c['command'] == 'python3' and c['args'][0].endswith('/embed_fixed_helper.py'))
            self.assertIn('--universal', embed['args'])
            check = next(c for c in commands if c['command'] == 'python3' and c['args'][0].endswith('/check_app_architectures.py'))
            self.assertEqual(check['args'][check['args'].index('--approved-helper-sha256') + 1], fixture.credential_sha)
            self.assertFalse(any(c['command'] == 'xcrun' and c['args'][:2] == ['lipo', '-create'] for c in commands))

    def test_intel_or_universal_executable_stops_before_app_seal(self):
        for archs in ('x86_64', 'arm64 x86_64', ''):
            with self.subTest(archs=archs), tempfile.TemporaryDirectory() as root:
                fixture = PackageNeutralFixture(Path(root))
                result = fixture.run(environment={'PACKAGING_ARCHS': archs})
                self.assertNotEqual(result.returncode, 0)
                self.assertIn('exactly arm64', result.stderr)
                self.assertFalse(any(c['command'] == 'codesign' for c in fixture.commands()))


class OwnerTestCockpitEntryTests(unittest.TestCase):
    """Owner D39/D-E: only --owner-test opens the cockpit entry; preflight PF-08 checks the same flag. D770: the official
    beta channel package (--beta-cockpit) opens it too; stable packages keep it closed."""
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.fixture = PackageNeutralFixture(Path(self.temp.name))

    def info(self):
        import plistlib
        return plistlib.loads((self.fixture.output / 'ModelPlan.app/Contents/Info.plist').read_bytes())

    def test_release_and_unverified_packages_keep_the_cockpit_entry_closed(self):
        for arguments in ((), ('--unverified',)):
            with self.subTest(arguments=arguments):
                with tempfile.TemporaryDirectory() as folder:
                    self.fixture = PackageNeutralFixture(Path(folder))
                    result = self.fixture.run(arguments=arguments)
                    self.assertEqual(result.returncode, 0, result.stderr)
                    self.assertIs(self.info()['ModelPlanCockpitEntryEnabled'], False)
                    self.assertNotIn('ModelPlanOwnerTestBuild', self.info())
                    resources = self.fixture.output / 'ModelPlan.app/Contents/Resources'
                    self.assertFalse((resources / 'Cockpit').exists())
                    self.assertFalse((resources / 'build-edition.json').exists())
                    self.assertFalse(any(c['command'] == 'npm' for c in self.fixture.commands()))
                    # No generated cockpit pins: a package without the page admits none, even after an earlier build.
                    self.assertFalse(self.fixture.generated.exists())
                    self.assertFalse(any(c['command'] == 'python3' and c['args'][0].endswith('/check-bundle-pins.py')
                                         for c in self.fixture.commands()))

    def test_only_debug_tuning_mode_expects_the_feel_panel(self):
        for mode, configuration, expects_panel in (
            ('--owner-test', 'release', False),
            ('--debug-tuning', 'debug', True),
            ('--e2e-journey', 'debug', False),
        ):
            with self.subTest(mode=mode), tempfile.TemporaryDirectory() as folder:
                fixture = PackageNeutralFixture(Path(folder))
                result = fixture.run(arguments=(mode,), environment={'MODELPLAN_EDITION': 'official'})
                self.assertEqual(result.returncode, 0, result.stderr)
                commands = fixture.commands()
                build = next(c['args'] for c in commands if c['command'] == 'swift' and '--product' in c['args'])
                self.assertEqual(build[build.index('--configuration') + 1], configuration)
                self.assertEqual('-DMODELPLAN_E2E_JOURNEY' in build, mode == '--e2e-journey')
                check = next(c['args'] for c in commands if c['command'] == 'python3'
                             and c['args'][0].endswith('/check_app_architectures.py'))
                self.assertEqual('--expect-debug-feel-tuning' in check, expects_panel)

    def test_neutral_owner_test_package_ships_the_community_cockpit_page(self):
        result = self.fixture.run(arguments=('--owner-test',))
        self.assertEqual(result.returncode, 0, result.stderr)
        resources = self.fixture.output / 'ModelPlan.app/Contents/Resources'
        self.assertEqual((resources / 'Cockpit/index.html').read_text(), 'synthetic community cockpit')
        self.assertEqual(json.loads((resources / 'build-edition.json').read_text())['edition'], 'community')

    def test_owner_test_package_opens_the_entry_with_the_pinned_official_cockpit(self):
        result = self.fixture.run(arguments=('--owner-test',), environment={'MODELPLAN_EDITION': 'official'})
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIs(self.info()['ModelPlanCockpitEntryEnabled'], True)
        self.assertIs(self.info()['ModelPlanOwnerTestBuild'], True)
        resources = self.fixture.output / 'ModelPlan.app/Contents/Resources'
        self.assertEqual((resources / 'Cockpit/index.html').read_text(), 'synthetic official cockpit')
        self.assertEqual(json.loads((resources / 'build-edition.json').read_text())['edition'], 'official')
        commands = self.fixture.commands()
        checks = [i for i, c in enumerate(commands) if c['command'] == 'python3' and c['args'][0].endswith('/check-bundle-pins.py')]
        self.assertEqual(len(checks), 2)
        pins, shipped = checks
        # Pins are generated from the fresh build (never read from the tree) before the App is compiled with them.
        self.assertIn('--write', commands[pins]['args'])
        builds = [i for i, c in enumerate(commands) if c['command'] == 'npm' and c['args'][0] == 'run']
        self.assertEqual([commands[i]['args'][1] for i in builds], ['build', 'build:official'])
        self.assertLess(max(builds), pins)
        swift = [i for i, c in enumerate(commands) if c['command'] == 'swift']
        self.assertLess(pins, swift[0])
        # Then the finished App is checked to ship exactly that page and pin, before anything is signed.
        app_args = commands[shipped]['args']
        self.assertEqual(app_args[app_args.index('--app') + 1], str(self.fixture.output / 'ModelPlan.app'))
        self.assertLess(max(swift), shipped)
        self.assertLess(shipped, next(i for i, c in enumerate(commands) if c['command'] == 'codesign'))
        identity = next(c for c in commands if c['command'] == 'python3' and c['args'][0].endswith('/write-consent-bundle-identity.py'))
        self.assertEqual(identity['args'][identity['args'].index('--mode') + 1], 'unverified')

    def test_owner_test_package_stops_on_a_cockpit_pin_mismatch(self):
        result = self.fixture.run(arguments=('--owner-test',), environment={'PACKAGING_PIN_EXIT': '1'})
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(any(c['command'] in ('swift', 'codesign') for c in self.fixture.commands()))

    def test_owner_test_package_stops_when_the_app_does_not_ship_its_pinned_page(self):
        result = self.fixture.run(arguments=('--owner-test',), environment={'PACKAGING_APP_PIN_EXIT': '1'})
        self.assertNotEqual(result.returncode, 0)
        self.assertTrue(any(c['command'] == 'swift' for c in self.fixture.commands()))
        self.assertFalse(any(c['command'] == 'codesign' for c in self.fixture.commands()))

    def test_owner_test_parts_compile_the_pin_in_but_keep_the_entry_closed_and_the_page_outside(self):
        """D665: the build job's owner test parts are not a runnable owner test app; the page lies beside the app."""
        result = self.fixture.run(arguments=('--owner-test-parts',), environment={'MODELPLAN_EDITION': 'official'})
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIs(self.info()['ModelPlanCockpitEntryEnabled'], False)
        self.assertNotIn('ModelPlanOwnerTestBuild', self.info())
        resources = self.fixture.output / 'ModelPlan.app/Contents/Resources'
        self.assertFalse((resources / 'Cockpit').exists())
        self.assertFalse((resources / 'build-edition.json').exists())
        self.assertEqual((self.fixture.output / 'Cockpit/official/index.html').read_text(), 'synthetic official cockpit')
        self.assertEqual(sorted(p.name for p in (self.fixture.output / 'Cockpit').iterdir()), ['official'])
        commands = self.fixture.commands()
        checks = [c for c in commands if c['command'] == 'python3' and c['args'][0].endswith('/check-bundle-pins.py')]
        # The pins are generated from the fresh build before the App is compiled; the packaged-page check belongs to
        # assembly (owner_test_parts.py), since this app ships no page.
        self.assertEqual(len(checks), 1)
        self.assertIn('--write', checks[0]['args'])
        pins = commands.index(checks[0])
        self.assertLess(pins, next(i for i, c in enumerate(commands) if c['command'] == 'swift'))
        identity = next(c for c in commands if c['command'] == 'python3' and c['args'][0].endswith('/write-consent-bundle-identity.py'))
        self.assertEqual(identity['args'][identity['args'].index('--mode') + 1], 'unverified')

    BETA = {'MODELPLAN_EDITION': 'official', 'MODELPLAN_SPARKLE': '1', 'MODELPLAN_UPDATE_CHANNEL': 'beta',
            'MODELPLAN_UPDATE_FEED_URL': 'https://updates.modelplan.ai/macos/appcast.xml'}

    def test_d770_the_official_beta_package_opens_the_entry_with_the_release_identity(self):
        """D770: the beta channel package opens the cockpit entry (pinned official page inside the app) but is not an
        owner test build: no owner test marker, release consent identity, updater on the beta channel."""
        result = self.fixture.run(arguments=('--beta-cockpit',), environment=self.BETA)
        self.assertEqual(result.returncode, 0, result.stderr)
        info = self.info()
        self.assertIs(info['ModelPlanCockpitEntryEnabled'], True)
        self.assertNotIn('ModelPlanOwnerTestBuild', info)
        self.assertEqual(info['ModelPlanUpdateChannel'], 'beta')
        self.assertIs(info['SUAllowsAutomaticUpdates'], False)
        resources = self.fixture.output / 'ModelPlan.app/Contents/Resources'
        self.assertEqual((resources / 'Cockpit/index.html').read_text(), 'synthetic official cockpit')
        self.assertEqual(json.loads((resources / 'build-edition.json').read_text()), {'edition': 'official', 'stage': 'beta'})
        self.assertFalse((self.fixture.output / 'Cockpit').exists())
        commands = self.fixture.commands()
        checks = [c for c in commands if c['command'] == 'python3' and c['args'][0].endswith('/check-bundle-pins.py')]
        self.assertEqual([('--write' in c['args'], '--app' in c['args']) for c in checks], [(True, False), (False, True)])
        identity = next(c for c in commands if c['command'] == 'python3' and c['args'][0].endswith('/write-consent-bundle-identity.py'))
        self.assertEqual(identity['args'][identity['args'].index('--mode') + 1], 'release')

    def test_d770_the_stable_package_keeps_the_entry_closed(self):
        """The same official updater package on the stable channel, without --beta-cockpit, keeps the entry closed."""
        result = self.fixture.run(environment=dict(self.BETA, MODELPLAN_UPDATE_CHANNEL='stable'))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIs(self.info()['ModelPlanCockpitEntryEnabled'], False)
        self.assertEqual(self.info()['ModelPlanUpdateChannel'], 'stable')
        self.assertFalse((self.fixture.output / 'ModelPlan.app/Contents/Resources/Cockpit').exists())

    def test_d770_beta_cockpit_is_refused_off_the_official_beta_updater_package(self):
        for change in ({'MODELPLAN_UPDATE_CHANNEL': 'stable'}, {'MODELPLAN_SPARKLE': '0'}, {'MODELPLAN_EDITION': 'neutral'},
                       {'MODELPLAN_EDITION': None}):
            with self.subTest(change=change), tempfile.TemporaryDirectory() as folder:
                fixture = PackageNeutralFixture(Path(folder))
                result = fixture.run(arguments=('--beta-cockpit',), environment=dict(self.BETA, **change))
                self.assertNotEqual(result.returncode, 0)
                self.assertIn('D770', result.stderr)
                self.assertFalse(any(c['command'] in ('npm', 'swift', 'codesign') for c in fixture.commands()))
                self.assertFalse(fixture.output.exists())

    def test_assembled_parts_equal_the_owner_test_package(self):
        """D665: owner_test_parts.py assemble yields the same Info.plist and resources as package-neutral --owner-test."""
        import importlib.util, plistlib
        spec = importlib.util.spec_from_file_location('owner_test_parts', Path(__file__).with_name('owner_test_parts.py'))
        parts_tool = importlib.util.module_from_spec(spec); spec.loader.exec_module(parts_tool)
        full = self.fixture.run(arguments=('--owner-test',), environment={'MODELPLAN_EDITION': 'official'})
        self.assertEqual(full.returncode, 0, full.stderr)
        with tempfile.TemporaryDirectory() as folder:
            fixture = PackageNeutralFixture(Path(folder))
            result = fixture.run(arguments=('--owner-test-parts',), environment={'MODELPLAN_EDITION': 'official'})
            self.assertEqual(result.returncode, 0, result.stderr)
            parts = Path(folder) / 'parts'
            parts.mkdir()
            shutil.copytree(fixture.output / 'ModelPlan.app', parts / 'ModelPlan.app', symlinks=True)
            shutil.copytree(fixture.output / 'Cockpit', parts / 'Cockpit', symlinks=True)
            # The stubbed swift build cannot compile the generated pin in; append it as the real build would carry it.
            manifest = (parts / 'Cockpit/official/bundle-manifest.json').read_bytes()
            with (parts / 'ModelPlan.app/Contents/MacOS/ModelPlan').open('ab') as executable:
                executable.write(hashlib.sha256(manifest).hexdigest().encode())
            parts_tool.assemble(parts, Path(folder) / 'assembled')
            assembled = Path(folder) / 'assembled/ModelPlan.app'
            reference = self.fixture.output / 'ModelPlan.app'
            self.assertEqual(plistlib.loads((assembled / 'Contents/Info.plist').read_bytes()),
                             plistlib.loads((reference / 'Contents/Info.plist').read_bytes()))
            def tree(app):
                root = app / 'Contents/Resources'
                return {p.relative_to(root).as_posix(): p.read_bytes() for p in root.rglob('*') if p.is_file()}
            self.assertEqual(tree(assembled), tree(reference))


if __name__ == '__main__':
    unittest.main()
