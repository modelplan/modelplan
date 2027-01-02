# SPDX-License-Identifier: MIT
"""Synthetic feeds only: no key, archive or network."""
import base64
import importlib.util
import os
import re
import subprocess
import textwrap
from pathlib import Path
import tempfile
import unittest
import xml.etree.ElementTree as ET

spec = importlib.util.spec_from_file_location('update_feed', Path(__file__).with_name('update_feed.py'))
feed_module = importlib.util.module_from_spec(spec); spec.loader.exec_module(feed_module)
NS = feed_module.NS
FEED = 'https://updates.example.invalid/macos/appcast.xml'
SIG = base64.b64encode(bytes(64)).decode()


def add(previous, version, channel='stable', **overrides):
    values = dict(feed=FEED, version=version, display_version='1.0.' + version, channel=channel,
                  archive_url=f'https://updates.example.invalid/macos/ModelPlan-{version}.zip', length=10,
                  signature=SIG, notes_en='Fixes.', notes_zh='修复。')
    values.update(overrides)
    return feed_module.add_item(previous, **values)


def versions(data, channel=None):
    root = ET.fromstring(data)
    return [(item.findtext(f'{{{NS}}}version'), item.findtext(f'{{{NS}}}channel'))
            for item in root.find('channel').findall('item')]


class UpdateFeedTests(unittest.TestCase):
    def test_one_feed_carries_stable_and_beta_newest_first(self):
        data = add(None, '10')
        data = add(data, '11', 'beta')
        data = add(data, '12')
        self.assertEqual(versions(data), [('12', None), ('11', 'beta'), ('10', None)])

    def test_build_number_must_rise_across_channels(self):
        data = add(add(None, '10'), '11', 'beta')
        for version in ('11', '10', '9'):
            with self.assertRaisesRegex(ValueError, 'increase'):
                add(data, version)

    def test_rejects_unsigned_insecure_or_unlocalized_items(self):
        with self.assertRaisesRegex(ValueError, 'signature'):
            add(None, '1', signature='c2hvcnQ=')
        for url in ('http://updates.example.invalid/a.zip', 'https://user:pw@updates.example.invalid/a.zip',
                    'https://updates.example.invalid/a.zip?id=1'):
            with self.assertRaisesRegex(ValueError, 'HTTPS'):
                add(None, '1', archive_url=url)
        with self.assertRaisesRegex(ValueError, 'channel'):
            add(None, '1', 'nightly')
        with self.assertRaisesRegex(ValueError, 'Chinese'):
            add(None, '1', notes_zh='  ')
        with self.assertRaisesRegex(ValueError, 'nonempty'):
            add(None, '1', length=0)

    def summaries(self, en, zh):
        root = ET.fromstring(add(None, '1', notes_en=en, notes_zh=zh))
        return [root.findtext('.//modelplanSummary' + language) for language in ('En', 'Zh')]

    def test_update_summaries_name_the_first_new_thing_in_both_languages_or_neither(self):
        # A slogan stands above the notes, as in beta.7.
        self.assertEqual(self.summaries("Don't run out.\n\n**A & B.** Details\n\n**Second.** More",
                                        '不被额度卡住。\n\n**重做的完整面板。** 按键、旋钮'), ['A & B', '重做的完整面板'])
        self.assertEqual(self.summaries('- **List item** text', '* **列表项** 文字'), ['List item', '列表项'])
        self.assertEqual(self.summaries('Plain notes only', '**有新功能。** 说明'), [None, None])
        self.assertEqual(self.summaries('**' + 'x' * 121 + '**', '**有新功能。** 说明'), [None, None])
        notes = Path(feed_module.__file__).parents[2] / 'update/notes'
        for version in ('beta.5', 'beta.7'):
            found = self.summaries(*((notes / f'1.0.0-{version}.{language}.md').read_text(encoding='utf-8') for language in ('en', 'zh')))
            self.assertEqual(found[1], '重做的完整面板')
            self.assertTrue(found[0].startswith('A rebuilt'))

    def test_notes_are_escaped_text_and_no_remote_notes_link(self):
        data = add(None, '1', notes_en='<script>alert(1)</script>')
        self.assertNotIn(b'<script>', data)
        self.assertNotIn(b'releaseNotesLink', data)
        langs = [d.get(feed_module.XML_LANG) for d in ET.fromstring(data).iter('description')]
        self.assertEqual(langs, ['en', 'zh-Hans', 'zh-Hant'])

    def test_previous_feed_is_validated_before_merging(self):
        good = add(None, '1')
        with self.assertRaisesRegex(ValueError, 'mismatch'):
            feed_module.add_item(good, **{**dict(feed=FEED.replace('appcast', 'other'), version='2', display_version='1.0.2',
                                 channel='stable', archive_url='https://updates.example.invalid/2.zip', length=1,
                                 signature=SIG, notes_en='a', notes_zh='b')})
        tampered = good.replace(SIG.encode(), b'AAAA')
        with self.assertRaisesRegex(ValueError, 'signature'):
            add(tampered, '2')
        linked = good.replace(b'</item>', b'<sparkle:releaseNotesLink>https://x.invalid/</sparkle:releaseNotesLink></item>')
        with self.assertRaisesRegex(ValueError, 'release-notes'):
            add(linked, '2')

    def test_keeps_at_most_twenty_items(self):
        data = None
        for version in range(1, 26):
            data = add(data, str(version))
        kept = versions(data)
        self.assertEqual(len(kept), feed_module.MAX_ITEMS)
        self.assertEqual(kept[0][0], '25')

    def test_withdraw_removes_one_build_for_rollback(self):
        data = add(add(None, '10'), '11')
        data = feed_module.withdraw(data, feed=FEED, version='11')
        self.assertEqual(versions(data), [('10', None)])
        with self.assertRaisesRegex(ValueError, 'not in the feed'):
            feed_module.withdraw(data, feed=FEED, version='11')
        # The fix ships as a new, higher build, never as a downgrade.
        with self.assertRaisesRegex(ValueError, 'increase'):
            add(data, '10')
        self.assertEqual(versions(add(data, '12'))[0], ('12', None))

    def test_3832_legacy_feed_remembers_the_numeric_maximum_after_withdrawal(self):
        root = ET.fromstring(add(add(None, '9'), '30'))
        channel = root.find('channel')
        channel.remove(channel.find('modelplanHighestBuild'))
        data = feed_module.withdraw(ET.tostring(root), feed=FEED, version='30')
        self.assertEqual(versions(data), [('9', None)])
        self.assertEqual(ET.fromstring(data).findtext('channel/modelplanHighestBuild'), '30')
        with self.assertRaisesRegex(ValueError, 'increase'):
            add(data, '30')
        self.assertEqual(ET.fromstring(add(data, '31')).findtext('channel/modelplanHighestBuild'), '31')

    def test_3832_invalid_highest_build_is_refused(self):
        data = add(None, '30')
        for value in ('', 'bad', '29'):
            with self.subTest(value=value), self.assertRaises(ValueError):
                feed_module.parse_feed(data.replace(b'>30</modelplanHighestBuild>',
                                                    f'>{value}</modelplanHighestBuild>'.encode()), FEED)
        duplicate = data.replace(b'</channel>', b'<modelplanHighestBuild>31</modelplanHighestBuild></channel>')
        with self.assertRaises(ValueError):
            feed_module.parse_feed(duplicate, FEED)

    def test_display_version_shape(self):
        for good in ('1.0.0', '1.2.3-beta.1', '1.2.3-rc.2'):
            add(None, '1', display_version=good)
        for bad in ('1.0', 'v1.0.0', '1.0.0 ', '1.0.0-dev'):
            with self.assertRaisesRegex(ValueError, 'display version'):
                add(None, '1', display_version=bad)


class ChannelFeedTests(unittest.TestCase):
    """R1393-9: beta copies read appcast-beta.xml, stable copies appcast.xml; a beta release never touches the stable feed."""
    STABLE = 'https://updates.example.invalid/macos/appcast.xml'

    def item(self, version, channel):
        return dict(version=version, display_version='1.0.' + version, channel=channel,
                    archive_url=f'https://updates.example.invalid/macos/ModelPlan-1.0.{version}-{version}-arm64.zip',
                    length=10, signature=SIG, notes_en='Fixes.', notes_zh='修复。')

    def test_beta_feed_sits_next_to_the_configured_feed(self):
        self.assertEqual(feed_module.beta_feed_url(self.STABLE), 'https://updates.example.invalid/macos/appcast-beta.xml')
        for bad in ('https://updates.example.invalid/macos/feed.xml', 'http://updates.example.invalid/macos/appcast.xml'):
            with self.assertRaises(ValueError):
                feed_module.beta_feed_url(bad)

    def test_a_beta_release_writes_only_the_beta_feed_and_a_stable_release_writes_both(self):
        self.assertEqual([name for name, _ in feed_module.feed_files(self.STABLE, 'beta')], ['appcast-beta.xml'])
        self.assertEqual([name for name, _ in feed_module.feed_files(self.STABLE, 'stable')], ['appcast.xml', 'appcast-beta.xml'])
        with tempfile.TemporaryDirectory() as directory:
            out = Path(directory)
            written = feed_module.write_feeds(out / 'stable', feed=self.STABLE, **self.item('10', 'stable'))
            self.assertEqual(sorted(path.name for path in written), ['appcast-beta.xml', 'appcast.xml'])
            stable = ET.fromstring((out / 'stable/appcast.xml').read_bytes())
            self.assertEqual(stable.findtext('channel/link'), self.STABLE)
            beta = ET.fromstring((out / 'stable/appcast-beta.xml').read_bytes())
            self.assertEqual(beta.findtext('channel/link'), feed_module.beta_feed_url(self.STABLE))
            self.assertEqual(versions((out / 'stable/appcast-beta.xml').read_bytes()), [('10', None)])
            written = feed_module.write_feeds(out / 'beta', feed=self.STABLE, **self.item('11', 'beta'))
            self.assertEqual([path.name for path in written], ['appcast-beta.xml'])
            self.assertFalse((out / 'beta/appcast.xml').exists())
            self.assertEqual(versions((out / 'beta/appcast-beta.xml').read_bytes()), [('11', 'beta')])


class SignEntryTests(unittest.TestCase):
    """P1-1 (#1393 pre-review): the production sign entry publishes a build only on the channel it was packaged for,
    so a copy's default channel (ModelPlanUpdateChannel) is always the feed its updates arrive in."""
    STABLE = 'https://updates.example.invalid/macos/appcast.xml'
    BASE = 'https://updates.example.invalid/macos'

    def run_sign(self, channel, **info_change):
        import argparse, plistlib, types
        directory = tempfile.TemporaryDirectory(); self.addCleanup(directory.cleanup)
        root = Path(directory.name)
        (root / 'ModelPlan.app/Contents').mkdir(parents=True)
        info = {'SUFeedURL': self.STABLE, 'CFBundleShortVersionString': '1.1.0-beta.1', 'CFBundleVersion': '42',
                'ModelPlanUpdateChannel': 'beta'}
        info.update(info_change)
        info = {k: v for k, v in info.items() if v is not None}
        (root / 'ModelPlan.app/Contents/Info.plist').write_bytes(plistlib.dumps(info))
        archive = root / 'ModelPlan-1.1.0-beta.1-42-arm64.zip'; archive.write_bytes(b'PK-zip')
        (root / 'en.md').write_text('Fixes.'); (root / 'zh.md').write_text('修复。')
        original = feed_module.load_release_module
        feed_module.load_release_module = lambda: types.SimpleNamespace(sign_archive=lambda *a: SIG)
        self.addCleanup(setattr, feed_module, 'load_release_module', original)
        args = argparse.Namespace(app=root / 'ModelPlan.app', archive=archive, archive_url=f'{self.BASE}/{archive.name}',
                                  download_base=self.BASE, tool=root / 'sign_update', feed=self.STABLE, channel=channel,
                                  notes_en=root / 'en.md', notes_zh=root / 'zh.md', output_dir=root / 'out')
        feed_module.sign(args)
        return sorted(p.name for p in (root / 'out').iterdir())

    def test_a_beta_package_signs_into_the_beta_feed(self):
        self.assertEqual(self.run_sign('beta'), ['appcast-beta.xml'])

    def test_the_package_channel_must_be_the_published_channel(self):
        for channel, change in (('stable', {}), ('beta', {'ModelPlanUpdateChannel': 'stable'}),
                                ('beta', {'ModelPlanUpdateChannel': None}), ('beta', {'SUFeedURL': self.BASE + '/other.xml'})):
            with self.subTest(channel=channel, change=change):
                with self.assertRaises(ValueError):
                    self.run_sign(channel, **change)

    def test_d770_only_a_beta_package_carries_the_open_cockpit_entry_into_a_feed(self):
        self.assertEqual(self.run_sign('beta', ModelPlanCockpitEntryEnabled=True), ['appcast-beta.xml'])
        stable = {'ModelPlanUpdateChannel': 'stable'}
        self.assertEqual(self.run_sign('stable', ModelPlanCockpitEntryEnabled=False, **stable), ['appcast-beta.xml', 'appcast.xml'])
        for entry in (True, None, 'false'):
            with self.subTest(entry=entry):
                with self.assertRaisesRegex(ValueError, 'D770'):
                    self.run_sign('stable', ModelPlanCockpitEntryEnabled=entry, **stable)


class UpdateWorkflowShapeTests(unittest.TestCase):
    """D531: the updater path of macos-release.yml keeps the EdDSA key in one approved job, after notarization."""
    def setUp(self):
        root = Path(__file__).resolve().parents[4]
        self.assertFalse((root / '.github/workflows/macos-update.yml').exists(), 'one release workflow signs and feeds')
        self.text = (root / '.github/workflows/macos-release.yml').read_text()
        self.before, self.feed = self.text.split('\n  feed:\n', 1)

    def test_manual_only_and_the_feed_is_fixed_in_the_repository(self):
        self.assertIn('workflow_dispatch:', self.text)
        for trigger in ('\n  push:', '\n  pull_request', '\n  schedule:', 'merge_group'):
            self.assertNotIn(trigger, self.text)
        self.assertIn('MODELPLAN_UPDATE_FEED_URL: https://updates.modelplan.ai/macos/appcast.xml\n', self.text)
        self.assertNotIn('vars.MODELPLAN_UPDATE', self.text)

    def test_only_the_approved_feed_job_reads_the_key_and_only_after_notarization(self):
        self.assertNotIn('SPARKLE_ED25519_PRIVATE_KEY', self.before)
        self.assertIn('environment: macos-update', self.feed)
        self.assertIn('needs: [candidate, build, sign]', self.feed)
        self.assertEqual(self.text.count('secrets.SPARKLE_ED25519_PRIVATE_KEY'), 1)
        self.assertIn('SPARKLE_ED25519_PRIVATE_KEY: ${{ secrets.SPARKLE_ED25519_PRIVATE_KEY }}', self.feed)
        self.assertNotIn('download-artifact', self.feed)
        self.assertLess(self.feed.index('gh release download "$CANDIDATE_TAG"'), self.feed.index('update_publish.py receipt --artifact'))  # #4337
        self.assertLess(self.feed.index('update_publish.py receipt'), self.feed.index('update_feed.py sign'))

    def test_r1393_feed_files_per_channel_and_approval_digests_in_the_run_summary(self):
        self.assertIn('--output-dir "$RUNNER_TEMP/update-artifact"', self.feed)
        self.assertNotIn('--output "$RUNNER_TEMP/update-artifact/appcast.xml"', self.feed)
        self.assertIn('appcast*.xml > SHA256SUMS', self.feed)
        self.assertIn('>> "$GITHUB_STEP_SUMMARY"', self.feed)
        # #1393 P1-1: the package's default channel is the channel it is published on.
        self.assertIn("MODELPLAN_UPDATE_CHANNEL: ${{ inputs.channel }}", self.before)
        self.assertIn('--channel "$CHANNEL"', self.feed)
        self.assertIn('"$ARCHIVE" appcast*.xml SHA256SUMS build-receipt.json', self.feed)

    def test_ghglm_1393_2_no_bare_array_expansion_for_bash_3_2(self):
        """macos-latest runs /bin/bash 3.2, where an empty array under set -u is unbound: no bare "${name[@]}"."""
        import re
        self.assertEqual(re.findall(r'"\$\{\w+\[@\]\}"', self.text), [])

    def test_ghglm_1393_7_the_draft_tag_names_the_build(self):
        """A second dispatch of the same version from a later commit must not collide after the key was used."""
        self.assertIn('gh release create "macos-v$VERSION-b$BUILD"', self.feed)
        self.assertNotIn('gh release create "macos-v$VERSION" ', self.feed)

    def test_draft_only_one_release_per_feed_and_no_upload(self):
        """The signing workflow stops at the draft. Only the separate publisher can upload."""
        self.assertIn('--draft', self.feed)
        for gone in ('previous-appcast', '--previous', '--bootstrap', 'update_publish.py upload', 'R2_UPDATES', '\n  publish:'):
            self.assertNotIn(gone, self.text)
        for publisher in ('wrangler', 'aws s3', 'rclone', 'git push'):
            self.assertNotIn(publisher, self.text)

    def test_4505_only_the_approved_upload_step_receives_storage_keys(self):
        root = Path(__file__).resolve().parents[4]
        workflow = (root / '.github/workflows/macos-update-publish.yml').read_text()
        self.assertIn('environment: macos-update', workflow)
        jobs = dict(re.findall(r'^  ([\w-]+):\n(.*?)(?=^  [\w-]+:\n|\Z)', workflow.split('jobs:\n')[1], re.M | re.S))
        self.assertIn('environment: macos-publish', jobs['prerelease'])
        self.assertIn('environment: macos-delivery', jobs['delivery'])
        self.assertIn('needs: request', jobs['prerelease'])
        self.assertIn('needs: [request, prerelease]', jobs['update-rehearsal'])
        self.assertIn('runs-on: macos-15', jobs['update-rehearsal'])
        self.assertIn('update-rehearsal/rehearse.py', jobs['update-rehearsal'])
        self.assertIn('needs.update-rehearsal.result == \'success\'', jobs['delivery'])
        self.assertIn('needs: delivery', jobs['close'])
        self.assertIn("inputs.mode == 'publish'", jobs['close'])
        self.assertIn("vars.RELEASE_STOP == 'on'", jobs['request'])
        self.assertIn("vars.RELEASE_STOP == 'off'", jobs['publish'])
        self.assertIn('UPDATE_REHEARSAL: ${{ vars.MACOS_UPDATE_REHEARSAL }}', jobs['publish'])
        self.assertNotIn('inputs.rehearsal_run', jobs['publish'])
        self.assertIn('REHEARSAL_RUN: ${{ inputs.rehearsal_run }}', jobs['delivery'])
        self.assertNotIn('MACOS_UPDATE_REHEARSAL', jobs['delivery'])
        self.assertIn('permissions: {}', jobs['configuration'])
        self.assertNotIn('github.token', jobs['configuration'])
        self.assertIn('needs.configuration.outputs.invalid == \'true\'', jobs['notify'])
        self.assertIn('failure()', jobs['notify'])
        self.assertIn('issues: write', jobs['notify'])
        self.assertEqual({name for name, job in jobs.items() if ': write' in job}, {'notify', 'prerelease', 'close'})
        for name, job in jobs.items():
            if 'secrets.R2_UPDATES_' in job:
                self.assertIn(name, ['publish', 'delivery'])
                self.assertNotIn(': write', job)
                self.assertEqual(job.count('secrets.R2_UPDATES_'), 3)
                keys = job.split('AWS_ACCESS_KEY_ID:')[1].split('update_publish.py upload')[0]
                self.assertNotIn('GH_TOKEN', keys)
            if name != 'update-rehearsal':
                self.assertNotIn('upload-artifact', job)
        self.assertIn('contents: write', jobs['prerelease'])
        self.assertIn('issues: write', jobs['close'])
        self.assertNotIn(': write', jobs['request'])
        self.assertIn("github.ref == 'refs/heads/main'", workflow)
        self.assertIn("github.repository == 'modelplan/modelplan'", workflow)
        self.assertIn("github.event_name == 'workflow_dispatch'", workflow)
        before, upload = workflow.split('      - name: Upload and verify the archive before the feeds')
        upload, after = upload.split('      - name: Check publication')
        self.assertIn('update_publish.py check-upload', before)
        self.assertIn('update_publish.py upload', upload)
        self.assertIn('update_publish.py publication', after)
        self.assertNotIn('secrets.', before + after.split('  request:')[0])
        self.assertNotIn('GH_TOKEN', upload)
        self.assertEqual(upload.count('secrets.R2_UPDATES_'), 3)

    def test_4460_switch_fails_visibly_and_tells_the_owner(self):
        root = Path(__file__).resolve().parents[4]
        workflow = (root / '.github/workflows/macos-update-publish.yml').read_text()
        config, notify = workflow.split('  configuration:\n')[1].split('  publish:\n')[0].split('  notify:\n')
        script = textwrap.dedent(config.split('run: |\n')[1])
        alert = textwrap.dedent(notify.split('run: |\n')[1])
        with tempfile.TemporaryDirectory() as directory:
            summary = Path(directory) / 'summary'
            output = Path(directory) / 'output'
            for value in ('', 'off', 'on', 'true', 'typo', 'OFF'):
                summary.write_text('')
                output.write_text('')
                env = dict(os.environ, RELEASE_STOP=value, GITHUB_STEP_SUMMARY=str(summary), GITHUB_OUTPUT=str(output))
                run = subprocess.run(['bash', '-e', '-c', script], capture_output=True, text=True, env=env)
                if value in ('true', 'typo', 'OFF'):
                    self.assertNotEqual(run.returncode, 0)
                    self.assertIn('must be on, off or unset', summary.read_text())
                    self.assertEqual(output.read_text(), 'invalid=true\n')
                    sent = subprocess.run(['bash', '-e', '-c', 'gh() { echo "$@"; }\n' + alert],
                                          capture_output=True, text=True, env=env, check=True)
                    self.assertIn('issue create', sent.stdout)
                    self.assertIn('--assignee guanbear', sent.stdout)
                else:
                    self.assertEqual(run.returncode, 0)
                    self.assertEqual(output.read_text(), '')
                    self.assertIn('is ' + (value or 'off'), summary.read_text())

    def test_4460_only_public_metadata_before_review(self):
        uploads = self.feed.split('      - uses: actions/upload-artifact@')[1:]
        self.assertEqual(len(uploads), 2)
        self.assertIn("vars.RELEASE_STOP == 'on'", uploads[0])
        self.assertIn('path: ${{ runner.temp }}/update-artifact/candidate.json', uploads[0])
        self.assertNotIn('appcast', uploads[0])
        self.assertNotIn('receipt', uploads[0])
        self.assertIn("vars.RELEASE_STOP == 'off'", uploads[1])
        self.assertIn('--draft', self.feed)


if __name__ == '__main__':
    unittest.main()
