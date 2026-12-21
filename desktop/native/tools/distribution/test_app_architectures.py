# SPDX-License-Identifier: MIT
import base64
import hashlib
import plistlib
import importlib.util
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('app_architectures', Path(__file__).with_name('check_app_architectures.py'))
arch = importlib.util.module_from_spec(spec); spec.loader.exec_module(arch)
FEED = 'https://updates.example.invalid/macos/appcast.xml'
KEY = base64.b64encode(bytes(range(32))).decode()
OTHER_KEY = base64.b64encode(bytes(range(1, 33))).decode()


class BundleArchitectureTests(unittest.TestCase):
    def test_only_pinned_credential_helper_may_be_universal(self):
        with tempfile.TemporaryDirectory() as directory:
            app = Path(directory) / 'Synthetic.app'
            main = app / 'Contents/MacOS/app'; cli = app / 'Contents/Helpers/modelplan'
            credential = app / 'Contents/Helpers/modelplan-credential-agent'
            main.parent.mkdir(parents=True); cli.parent.mkdir(parents=True)
            (app / 'Contents/Info.plist').write_bytes(plistlib.dumps({'CFBundleIdentifier': 'synthetic.test'}))
            main.write_bytes(b'\xcf\xfa\xed\xfeapp'); cli.write_bytes(b'\xcf\xfa\xed\xfecli')
            credential.write_bytes(b'\xca\xfe\xba\xbeapproved')
            pin = hashlib.sha256(credential.read_bytes()).hexdigest()
            extra = app / 'Contents/Helpers/other'; extra.write_bytes(b'\xcf\xfa\xed\xfeother')
            def inspector(path):
                return ['arm64', 'x86_64'] if path == credential else ['arm64']
            arch.validate(app, main, cli, pin, inspector)
            with self.assertRaisesRegex(ValueError, 'pin'):
                arch.validate(app, main, cli, '0'*64, inspector)
            def other_universal(path):
                return ['arm64', 'x86_64'] if path in (credential, extra) else ['arm64']
            with self.assertRaisesRegex(ValueError, 'exactly arm64'):
                arch.validate(app, main, cli, pin, other_universal)
            with self.assertRaisesRegex(ValueError, 'arm64'):
                arch.validate(app, main, cli, pin, lambda path: ['x86_64'])
            extra.write_bytes(credential.read_bytes())
            with self.assertRaisesRegex(ValueError, 'exactly arm64'):
                arch.validate(app, main, cli, pin, lambda path: ['arm64', 'x86_64'] if path in (credential, extra) else ['arm64'])
            extra.unlink(); extra.symlink_to(Path(directory) / 'outside')
            with self.assertRaises(ValueError): arch.validate(app, main, cli, pin, inspector)

    def test_release_rejects_debug_feel_tuning_panel(self):
        with tempfile.TemporaryDirectory() as directory:
            app = Path(directory) / 'Synthetic.app'
            main = app / 'Contents/MacOS/ModelPlan'
            cli = app / 'Contents/Helpers/modelplan'
            helper = app / arch.HELPER
            main.parent.mkdir(parents=True)
            cli.parent.mkdir(parents=True)
            (app / 'Contents/Info.plist').write_bytes(plistlib.dumps({}))
            macho = b'\xcf\xfa\xed\xfe'
            for item in (main, cli, helper):
                item.write_bytes(macho + b'compiled')
            pin = hashlib.sha256(helper.read_bytes()).hexdigest()
            arm64 = lambda _: ['arm64']
            marker = b'ModelPlanTEFeelTuningPanel'

            arch.validate(app, main, cli, pin, arm64)
            with self.assertRaisesRegex(ValueError, 'missing TE feel tuning panel'):
                arch.validate(app, main, cli, pin, arm64, expect_debug_feel_tuning=True)
            main.write_bytes(macho + marker)
            with self.assertRaisesRegex(ValueError, 'TE feel tuning panel in release bundle'):
                arch.validate(app, main, cli, pin, arm64)
            arch.validate(app, main, cli, pin, arm64, expect_debug_feel_tuning=True)

            main.write_bytes(macho + b'compiled')
            stray = app / 'Contents/Helpers/stray'
            stray.write_bytes(macho + marker)
            with self.assertRaisesRegex(ValueError, 'TE feel tuning panel in release bundle'):
                arch.validate(app, main, cli, pin, arm64)

    def test_rejects_update_feed_and_sparkle_framework(self):
        with tempfile.TemporaryDirectory() as directory:
            app = Path(directory) / 'Synthetic.app'
            main = app / 'Contents/MacOS/app'; cli = app / 'Contents/Helpers/modelplan'
            helper = app / arch.HELPER
            main.parent.mkdir(parents=True); cli.parent.mkdir(parents=True)
            for item in (main, cli, helper): item.write_bytes(b'synthetic')
            pin = hashlib.sha256(helper.read_bytes()).hexdigest()
            info = app / 'Contents/Info.plist'
            info.write_bytes(plistlib.dumps({'SUFeedURL': 'https://example.invalid/feed'}))
            with self.assertRaisesRegex(ValueError, 'update feed'):
                arch.validate(app, main, cli, pin, lambda _: ['arm64'])
            info.write_bytes(plistlib.dumps({'ModelPlanUpdateChannel': 'beta'}))
            with self.assertRaisesRegex(ValueError, 'channel'):
                arch.validate(app, main, cli, pin, lambda _: ['arm64'])
            info.write_bytes(plistlib.dumps({}))
            (app / 'Contents/Frameworks/Sparkle.framework').mkdir(parents=True)
            with self.assertRaisesRegex(ValueError, 'Sparkle'):
                arch.validate(app, main, cli, pin, lambda _: ['arm64'])

    def test_approved_update_configuration_admits_exactly_that_updater(self):
        with tempfile.TemporaryDirectory() as directory:
            app = Path(directory) / 'Synthetic.app'
            main = app / 'Contents/MacOS/app'; cli = app / 'Contents/Helpers/modelplan'
            helper = app / arch.HELPER
            main.parent.mkdir(parents=True); cli.parent.mkdir(parents=True)
            for item in (main, cli, helper): item.write_bytes(b'synthetic')
            pin = hashlib.sha256(helper.read_bytes()).hexdigest()
            info = app / 'Contents/Info.plist'
            plist = {'SUFeedURL': FEED, 'SUPublicEDKey': KEY, 'SUEnableAutomaticChecks': True}
            info.write_bytes(plistlib.dumps(plist))
            framework = app / 'Contents/Frameworks/Sparkle.framework/Versions/B'
            framework.mkdir(parents=True)
            sparkle_binary = framework / 'Sparkle'; sparkle_binary.write_bytes(b'\xcf\xfa\xed\xfesparkle')
            arm64 = lambda _: ['arm64']
            arch.validate(app, main, cli, pin, arm64, update=(FEED, KEY))
            # Without the approval the same bundle is still refused (D5 default).
            with self.assertRaisesRegex(ValueError, 'update feed'):
                arch.validate(app, main, cli, pin, arm64)
            for wrong in ((FEED + 'x', KEY), (FEED, OTHER_KEY)):
                with self.assertRaisesRegex(ValueError, 'differs'):
                    arch.validate(app, main, cli, pin, arm64, update=wrong)
            for bad_feed in ('http://updates.example.invalid/appcast.xml', FEED + '?id=1'):
                info.write_bytes(plistlib.dumps({**plist, 'SUFeedURL': bad_feed}))
                with self.assertRaisesRegex(ValueError, 'plain HTTPS'):
                    arch.validate(app, main, cli, pin, arm64, update=(bad_feed, KEY))
            info.write_bytes(plistlib.dumps({**plist, 'SUPublicEDKey': 'c2hvcnQ='}))
            with self.assertRaisesRegex(ValueError, '32-byte'):
                arch.validate(app, main, cli, pin, arm64, update=(FEED, 'c2hvcnQ='))
            for name in arch.FORBIDDEN_UPDATE_KEYS:
                info.write_bytes(plistlib.dumps({**plist, name: True}))
                with self.assertRaisesRegex(ValueError, name):
                    arch.validate(app, main, cli, pin, arm64, update=(FEED, KEY))
            # P1-1: the build's default update channel is beta or stable, and only an updater build names one.
            for channel in ('beta', 'stable'):
                info.write_bytes(plistlib.dumps({**plist, 'ModelPlanUpdateChannel': channel}))
                arch.validate(app, main, cli, pin, arm64, update=(FEED, KEY))
            info.write_bytes(plistlib.dumps({**plist, 'ModelPlanUpdateChannel': 'nightly'}))
            with self.assertRaisesRegex(ValueError, 'channel'):
                arch.validate(app, main, cli, pin, arm64, update=(FEED, KEY))
            info.write_bytes(plistlib.dumps(plist))
            # Universal Sparkle slices must be thinned like every other bundled executable.
            with self.assertRaisesRegex(ValueError, 'exactly arm64'):
                arch.validate(app, main, cli, pin, lambda path: ['arm64', 'x86_64'] if path == sparkle_binary else ['arm64'],
                              update=(FEED, KEY))
            xpc = framework / 'XPCServices/Installer.xpc'; xpc.mkdir(parents=True)
            with self.assertRaisesRegex(ValueError, 'XPC'):
                arch.validate(app, main, cli, pin, arm64, update=(FEED, KEY))
            xpc.rmdir(); xpc.parent.rmdir()
            (app / 'Contents/Resources/Sparkle.framework').mkdir(parents=True)
            with self.assertRaisesRegex(ValueError, 'outside'):
                arch.validate(app, main, cli, pin, arm64, update=(FEED, KEY))
