# SPDX-License-Identifier: MIT
"""update_publish.py: the notarized build reaches the feed and the update host only as itself (D531, D594).

Synthetic values and a scripted curl only; nothing here reaches R2, Cloudflare or GitHub.
"""
from datetime import datetime, timedelta, timezone
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import plistlib
import re
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch
import zipfile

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
                       'archiveSHA256': sha(self.zip), 'ownerTestBuild': False,
                       'cockpitEntry': 'closed', 'updateChannel': 'stable'}
        self.checked = []

    def run_receipt(self, channel='stable', **change):
        (self.artifact / 'build-receipt.json').write_text(json.dumps(dict(self.record, **change)))
        return publish.receipt(self.artifact, '1.0.0', 4321, FEED, self.root / 'out', check_archive=self.checked.append,
                               channel=channel)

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
                       {'archiveSHA256': '0' * 64}, {'ownerTestBuild': True}, {'ownerTestBuild': None}):
            with self.subTest(change=change):
                with self.assertRaises(publish.PublishError):
                    self.run_receipt(**change)
                self.assertFalse((self.root / 'out').exists())

    def test_d770_an_open_cockpit_receipt_reaches_only_the_beta_feed(self):
        """D770: the beta channel package opens the cockpit entry; its receipt is taken for the beta feed only."""
        self.assertEqual(self.run_receipt('beta', cockpitEntry='open', updateChannel='beta'), 'ModelPlan-1.0.0-4321-arm64.zip')
        for channel, change in (('stable', {'cockpitEntry': 'open'}), ('stable', {'cockpitEntry': 'open', 'updateChannel': 'beta'}),
                                ('beta', {'cockpitEntry': 'open'}), ('stable', {'cockpitEntry': None}),
                                ('stable', {'cockpitEntry': True}), ('stable', {'updateChannel': None})):
            with self.subTest(channel=channel, change=change):
                shutil.rmtree(self.root / 'out', ignore_errors=True)
                record = dict(self.record, **change)
                record = {k: v for k, v in record.items() if v is not None}
                (self.artifact / 'build-receipt.json').write_text(json.dumps(record))
                with self.assertRaises(publish.PublishError):
                    publish.receipt(self.artifact, '1.0.0', 4321, FEED, self.root / 'out', check_archive=self.checked.append,
                                    channel=channel)
                self.assertFalse((self.root / 'out').exists())

    def test_d665_an_owner_test_receipt_never_reaches_the_feed(self):
        """The receipt developer_id.py writes for an owner test package with the updater (D665) is refused as it is,
        and also with its archive renamed or the candidate flag forced."""
        (self.artifact / 'ModelPlan-arm64.zip').unlink()
        (self.artifact / 'ModelPlan-owner-test-arm64.zip').write_bytes(self.zip)
        owner = dict(self.record, updateCandidate=False, ownerTestBuild=True, archive='ModelPlan-owner-test-arm64.zip')
        for change in ({}, {'updateCandidate': True}, {'archive': 'ModelPlan-arm64.zip'}):
            with self.subTest(change=change):
                with self.assertRaises(publish.PublishError):
                    self.record = dict(owner, **change); self.run_receipt()
                self.assertFalse((self.root / 'out').exists())
        (self.artifact / 'ModelPlan-arm64.zip').write_bytes(self.zip)
        for change in ({'updateCandidate': True, 'archive': 'ModelPlan-arm64.zip'},):
            with self.assertRaises(publish.PublishError):
                self.record = dict(owner, **change); self.run_receipt()
        self.assertFalse((self.root / 'out').exists())


feed_spec = importlib.util.spec_from_file_location('update_feed_for_publish_tests', Path(__file__).with_name('update_feed.py'))
feed_module = importlib.util.module_from_spec(feed_spec); feed_spec.loader.exec_module(feed_module)
BETA_FEED = 'https://updates.modelplan.ai/macos/appcast-beta.xml'
BASE = 'https://updates.modelplan.ai/macos'
SIG = __import__('base64').b64encode(bytes(64)).decode()


class CheckUpload(unittest.TestCase):
    """R1393-5/-8/-9: the owner's manual upload starts only from the approved bytes, never replaces a newer live feed,
    and a beta release never takes the stable offer away. A dict stands in for the update host."""
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(); self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.host = {}

    @staticmethod
    def archive_bytes(build, cockpit_entry=False):
        """A notarized archive stand-in whose ModelPlan.app Info.plist states the cockpit entry (D770)."""
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, 'w') as bundle:
            info = {'CFBundleIdentifier': 'ai.modelplan.app', 'CFBundleVersion': str(build)}
            if cockpit_entry is not None:
                info['ModelPlanCockpitEntryEnabled'] = cockpit_entry
            bundle.writestr('ModelPlan.app/Contents/Info.plist', plistlib.dumps(info))
        return buffer.getvalue()

    def draft(self, build, channel, cockpit_entry=False, archive=None, version=None):
        version = version or f'1.0.{build}' + ('-beta.1' if channel == 'beta' else '')
        out = self.root / f'draft-{build}'
        out.mkdir()
        name = f'ModelPlan-{version}-{build}-arm64.zip'
        archive = self.archive_bytes(build, cockpit_entry) if archive is None else archive
        (out / name).write_bytes(archive)
        feed_module.write_feeds(out, feed=FEED, version=str(build), display_version=version, channel=channel,
                                archive_url=f'{BASE}/{name}', length=len(archive), signature=SIG,
                                notes_en='Fixes.', notes_zh='修复。')
        files = [name] + sorted(p.name for p in out.glob('appcast*.xml'))
        (out / 'SHA256SUMS').write_text(''.join(f'{sha((out / f).read_bytes())}  {f}\n' for f in files))
        approved = {f: sha((out / f).read_bytes()) for f in files}
        return out, approved

    def check(self, out, approved, first=()):
        return publish.check_upload(out, approved, self.host.get, feed=FEED, download_base=BASE, first_publication=set(first))

    def publish(self, out, approved, first=()):
        plan = self.check(out, approved, first)
        for step in plan:
            self.host[step['url']] = step['file'].read_bytes()
        return plan

    def offered(self, url):
        data = self.host.get(url)
        return [] if data is None else [item.findtext(f'{{{feed_module.NS}}}version')
                                        for item in feed_module.items(feed_module.parse_feed(data, url))]

    def test_the_archive_goes_up_before_its_feeds(self):
        out, approved = self.draft(10, 'stable')
        plan = self.publish(out, approved, first=('appcast.xml', 'appcast-beta.xml'))
        self.assertEqual([step['key'] for step in plan],
                         ['macos/ModelPlan-1.0.10-10-arm64.zip', 'macos/appcast.xml', 'macos/appcast-beta.xml'])

    def test_r1393_5_files_not_matching_the_digests_recorded_at_review_are_refused(self):
        out, approved = self.draft(10, 'beta')
        # The appcast and its SHA256SUMS line are swapped together after the review; the approval still holds the old digest.
        forged = (out / 'appcast-beta.xml').read_bytes().replace(b'Fixes.', b'Other.')
        (out / 'appcast-beta.xml').write_bytes(forged)
        (out / 'SHA256SUMS').write_text((out / 'SHA256SUMS').read_text().replace(approved['appcast-beta.xml'], sha(forged)))
        with self.assertRaisesRegex(publish.PublishError, 'approved'):
            self.check(out, approved, first=('appcast-beta.xml',))
        out2, approved2 = self.draft(11, 'beta')
        (out2 / 'ModelPlan-1.0.11-beta.1-11-arm64.zip').write_bytes(b'PK-other')
        with self.assertRaisesRegex(publish.PublishError, 'approved'):
            self.check(out2, approved2, first=('appcast-beta.xml',))
        out3, approved3 = self.draft(12, 'beta')
        for wrong in ({k: v for k, v in approved3.items() if k != 'appcast-beta.xml'}, dict(approved3, **{'appcast.xml': '0' * 64})):
            with self.assertRaisesRegex(publish.PublishError, 'approv'):
                self.check(out3, wrong, first=('appcast-beta.xml',))
        self.assertEqual(self.host, {})

    def test_r1393_8_an_older_draft_never_replaces_a_newer_live_feed(self):
        older, older_ok = self.draft(15, 'beta')
        newer, newer_ok = self.draft(20, 'beta')
        self.publish(newer, newer_ok, first=('appcast-beta.xml',))
        live = dict(self.host)
        for attempt in ((older, older_ok), (newer, newer_ok)):
            with self.assertRaisesRegex(publish.PublishError, 'newer'):
                self.publish(*attempt)
        self.assertEqual(self.host, live)

    def test_r1393_9_a_beta_keeps_the_stable_offer(self):
        stable, stable_ok = self.draft(10, 'stable')
        self.publish(stable, stable_ok, first=('appcast.xml', 'appcast-beta.xml'))
        beta, beta_ok = self.draft(11, 'beta')
        self.publish(beta, beta_ok)
        # A copy older than both: on stable it is still offered build 10, on beta build 11.
        self.assertEqual(self.offered(FEED), ['10'])
        self.assertEqual(self.offered(BETA_FEED), ['11'])
        # A later stable release reaches both channels.
        stable2, stable2_ok = self.draft(12, 'stable')
        self.publish(stable2, stable2_ok)
        self.assertEqual((self.offered(FEED), self.offered(BETA_FEED)), (['12'], ['12']))

    def test_a_stable_release_older_than_the_live_beta_leaves_the_beta_feed_alone(self):
        stable, stable_ok = self.draft(10, 'stable')
        self.publish(stable, stable_ok, first=('appcast.xml', 'appcast-beta.xml'))
        beta, beta_ok = self.draft(30, 'beta')
        self.publish(beta, beta_ok)
        late, late_ok = self.draft(25, 'stable')
        plan = self.publish(late, late_ok)
        self.assertEqual([step['key'] for step in plan], ['macos/ModelPlan-1.0.25-25-arm64.zip', 'macos/appcast.xml'])
        self.assertEqual((self.offered(FEED), self.offered(BETA_FEED)), (['25'], ['30']))

    def test_3832_withdrawing_the_only_build_keeps_both_publication_checks(self):
        original = self.draft(30, 'beta')
        self.publish(*original, first=('appcast-beta.xml',))
        self.host[BETA_FEED] = feed_module.withdraw(self.host[BETA_FEED], feed=BETA_FEED, version='30')
        self.assertEqual(self.offered(BETA_FEED), [])
        for build in (29, 30):
            draft = original if build == 30 else self.draft(build, 'beta')
            with self.subTest(build=build, check='check-build'), self.assertRaisesRegex(publish.PublishError, '30'):
                publish.check_build(build, 'beta', self.host.get, feed=FEED)
            with self.subTest(build=build, check='check-upload'), self.assertRaisesRegex(publish.PublishError, '30'):
                self.check(*draft)
        self.assertEqual(publish.check_build(31, 'beta', self.host.get, feed=FEED), '30')
        self.publish(*self.draft(31, 'beta'))
        self.assertEqual(self.offered(BETA_FEED), ['31'])

    def test_3832_stable_respects_the_withdrawn_beta_build(self):
        self.publish(*self.draft(10, 'stable'), first=('appcast.xml', 'appcast-beta.xml'))
        self.publish(*self.draft(30, 'beta'))
        self.host[BETA_FEED] = feed_module.withdraw(self.host[BETA_FEED], feed=BETA_FEED, version='30')
        self.publish(*self.draft(29, 'stable'))
        self.assertEqual((self.offered(FEED), self.offered(BETA_FEED)), (['29'], []))
        self.publish(*self.draft(31, 'stable'))
        self.assertEqual((self.offered(FEED), self.offered(BETA_FEED)), (['31'], ['31']))

    def test_4337_withdrawal_is_practised_on_copies_of_both_feeds(self):
        """A published stable build is taken out of copies of both feeds with the withdraw command itself: gone from both,
        its number kept, the live files untouched, the same number refused and a higher one offered afterwards."""
        first, first_ok = self.draft(30, 'stable')
        self.publish(first, first_ok, first=('appcast.xml', 'appcast-beta.xml'))
        live = dict(self.host)
        copies = self.root / 'copies'; copies.mkdir()
        after = {}
        for name, url in feed_module.feed_files(FEED, 'stable'):
            copy, out = copies / name, copies / f'withdrawn-{name}'
            copy.write_bytes(live[url])
            feed_module.main(['withdraw', '--feed', url, '--previous', str(copy), '--version', '30', '--output', str(out)])
            self.assertEqual(copy.read_bytes(), live[url])
            after[url] = out.read_bytes()
        self.assertEqual(set(after), {FEED, BETA_FEED})
        self.assertEqual((self.host, self.offered(FEED), self.offered(BETA_FEED)), (live, ['30'], ['30']))
        # From here on the copies stand in for the host.
        self.host.update(after)
        for url in after:
            self.assertEqual(self.offered(url), [])
            self.assertEqual(feed_module.parse_feed(after[url], url).find('channel').findtext(feed_module.HIGHEST_BUILD), '30')
        for channel in ('stable', 'beta'):
            with self.subTest(channel=channel), self.assertRaisesRegex(publish.PublishError, 'not higher than build 30'):
                publish.check_build(30, channel, self.host.get, feed=FEED)
        with self.assertRaisesRegex(publish.PublishError, 'records build 30'):
            self.check(first, first_ok)
        self.publish(*self.draft(31, 'stable'))
        self.assertEqual((self.offered(FEED), self.offered(BETA_FEED)), (['31'], ['31']))

    def test_an_unreadable_live_feed_is_not_taken_for_a_first_publication(self):
        out, approved = self.draft(10, 'beta')
        with self.assertRaisesRegex(publish.PublishError, 'first-publication'):
            self.check(out, approved)

    def test_3059_a_build_not_higher_than_the_channels_published_one_is_refused(self):
        def check(build, channel):
            return publish.check_build(build, channel, self.host.get, feed=FEED)
        self.assertIsNone(check(1, 'beta'))  # Nothing published yet; check-upload still asks for --first-publication.
        self.publish(*self.draft(10, 'stable'), first=('appcast.xml', 'appcast-beta.xml'))
        self.publish(*self.draft(30, 'beta'))
        for build, channel, newest in ((29, 'beta', 30), (30, 'beta', 30), (9, 'stable', 10), (10, 'stable', 10)):
            with self.subTest(build=build, channel=channel), \
                    self.assertRaisesRegex(publish.PublishError, f'build {build} is not higher than build {newest}'):
                check(build, channel)
        # Numbers, not text: 100 follows 30. A stable release may trail the live beta, as check-upload allows (#2817).
        self.assertEqual((check(31, 'beta'), check(100, 'beta'), check(11, 'stable'), check(30, 'stable')), ('30', '30', '10', '10'))
        self.host[BETA_FEED] = b'<rss/>'
        with self.assertRaisesRegex(publish.PublishError, 'not a valid feed'):
            check(100, 'beta')
        for build in ('', '-1', 'x'):
            with self.subTest(build=build), self.assertRaises((publish.PublishError, ValueError)):
                check(build, 'stable')

    def test_3059_the_check_build_command_reads_the_public_feed_and_an_unreadable_one_refuses(self):
        import contextlib
        original = publish.fetch_public; self.addCleanup(setattr, publish, 'fetch_public', original)
        self.publish(*self.draft(30, 'beta'), first=('appcast-beta.xml',))
        publish.fetch_public = self.host.get
        with contextlib.redirect_stdout(io.StringIO()) as out:
            publish.main(['check-build', '--build', '31', '--channel', 'beta'])
        self.assertIn('higher than the published build 30', out.getvalue())
        with self.assertRaisesRegex(publish.PublishError, 'not higher'):
            publish.main(['check-build', '--build', '30', '--channel', 'beta'])

        def down(url):
            raise publish.PublishError(f'{url} could not be read (URLError)')
        publish.fetch_public = down
        with self.assertRaisesRegex(publish.PublishError, 'could not be read'):
            publish.main(['check-build', '--build', '31', '--channel', 'beta'])

    def test_d770_the_stable_feed_never_offers_an_open_cockpit_build(self):
        """D770: only the beta channel package opens the cockpit entry; check-upload reads the approved archive's own
        Info.plist and refuses a stable release (appcast.xml) unless the entry is closed."""
        for build, entry, archive in ((10, True, None), (11, None, None), (12, 'yes', None), (13, False, b'PK-not-a-zip')):
            with self.subTest(entry=entry, archive=archive):
                out, approved = self.draft(build, 'stable', cockpit_entry=entry, archive=archive)
                with self.assertRaisesRegex(publish.PublishError, 'D770'):
                    self.check(out, approved, first=('appcast.xml', 'appcast-beta.xml'))
        self.assertEqual(self.host, {})
        closed, closed_ok = self.draft(20, 'stable', cockpit_entry=False)
        self.publish(closed, closed_ok, first=('appcast.xml', 'appcast-beta.xml'))
        opened, opened_ok = self.draft(21, 'beta', cockpit_entry=True)
        self.publish(opened, opened_ok)
        self.assertEqual((self.offered(FEED), self.offered(BETA_FEED)), (['20'], ['21']))

    def test_a_beta_draft_carrying_a_stable_feed_is_refused(self):
        out, approved = self.draft(10, 'beta')
        stable_bytes = (out / 'appcast-beta.xml').read_bytes().replace(BETA_FEED.encode(), FEED.encode())
        (out / 'appcast.xml').write_bytes(stable_bytes)
        with self.assertRaisesRegex(publish.PublishError, 'channel'):
            self.check(out, dict(approved, **{'appcast.xml': sha(stable_bytes)}), first=('appcast.xml', 'appcast-beta.xml'))



class ReleaseFixture(unittest.TestCase):
    """P1-2 (#1393 pre-review): the approved digests come from the owner-approved release run's own artifact, which a
    draft editor cannot change, never from the draft or its release body."""
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(); self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.helper = CheckUpload(); self.helper.root = self.root; self.helper.host = {}
        self.draft, approved = self.helper.draft(10, 'beta')
        self.files = {name: (self.draft / name).read_bytes() for name in approved}
        self.files['build-receipt.json'] = b'{}'
        self.archive = next(name for name in approved if name.endswith('.zip'))
        self.files['SHA256SUMS'] = (self.draft / 'SHA256SUMS').read_bytes()
        self.zip = self.files.pop(self.archive)  # #4337: the artifact names the archive's digest, never holds it
        self.approved = approved
        self.run_info = {'path': '.github/workflows/macos-release.yml', 'head_branch': 'main', 'event': 'workflow_dispatch',
                         'status': 'completed', 'conclusion': 'success', 'repository': {'full_name': 'modelplan/modelplan'}}
        self.calls = []
        self.walk = {'rows': [{'row': name, 'status': 'pass'} for name in (
                         'start package', 'target package', 'the real update host is blocked',
                         'the new build is installed', 'the app starts again by itself')],
                     'packages': {'start': {'build': '9', 'notarized': True}, 'target': {'build': '10', 'notarized': True}},
                     'digests': {'target ' + key: value for key, value in self.approved.items()}}
        self.job = dict(name='Update rehearsal 123 ' + self.approved[self.archive], run_id=777, run_attempt=1, status='completed',
                        conclusion='success', labels=['macos-15'], runner_group_name='GitHub Actions')
        self.rehearsals = [self.job]
        self.rehearsal_info = dict(self.run_info, id=777, run_attempt=2, path='.github/workflows/macos-update-publish.yml')

    def rehearsal(self, args):
        if args[0] == 'run':
            self.assertEqual(args[2], '777')
            self.assertIn(f'update-rehearsal-123-{self.rehearsals[-1]["run_attempt"]}', args)
            if self.walk:
                (Path(args[-1]) / 'result.json').write_text(json.dumps(self.walk))
            return ''
        if '/jobs?' in args[1]:
            return json.dumps(dict(jobs=self.rehearsals, total_count=len(self.rehearsals)))
        self.assertEqual(args[1], 'repos/modelplan/modelplan/actions/runs/777')
        return json.dumps(self.rehearsal_info)

    def gh(self, args):
        self.calls.append(args)
        if args[0] == 'api':
            self.assertEqual(args[1], 'repos/modelplan/modelplan/actions/runs/123')
            return json.dumps(self.run_info)
        self.assertEqual(args[:3], ['run', 'download', '123'])
        self.assertIn('modelplan-macos-update-signed', args)
        target = Path(args[args.index('-D') + 1])
        for name, data in self.files.items():
            (target / name).write_bytes(data)
        return ''


class ApprovalFromRun(ReleaseFixture):
    def test_digests_are_the_run_artifact_files(self):
        approved = publish.approved_from_run('123', gh=self.gh)
        self.assertEqual(approved, self.approved)
        self.assertEqual(approved[self.archive], sha(self.zip))
        publish.check_upload(self.draft, approved, lambda url: None, feed=FEED, download_base=BASE,
                             first_publication={'appcast-beta.xml'})

    def test_4337_one_changed_byte_of_the_proven_archive_is_refused(self):
        approved = publish.approved_from_run('123', gh=self.gh)
        archive = self.draft / self.archive
        archive.write_bytes(self.zip[:-1] + bytes([self.zip[-1] ^ 1]))
        with self.assertRaisesRegex(publish.PublishError, f'{self.archive} differs from the digest approved'):
            publish.check_upload(self.draft, approved, lambda url: None, feed=FEED, download_base=BASE,
                                 first_publication={'appcast-beta.xml'})

    def test_4337_a_run_from_before_the_private_candidate_still_reads_and_a_wrong_list_is_refused(self):
        self.files[self.archive] = self.zip  # what earlier runs left in the artifact
        self.assertEqual(publish.approved_from_run('123', gh=self.gh), self.approved)
        sums = self.files['SHA256SUMS']
        lines = sums.splitlines(keepends=True)
        for why, files in {
            'another archive': {self.archive: self.zip + b'x'},
            'another feed': {'appcast-beta.xml': b'<rss/>'},
            'an extra feed': {'appcast.xml': b'<rss/>'},
            'no feed': {'appcast-beta.xml': None},
            'no list': {'SHA256SUMS': None},
            'an empty list': {'SHA256SUMS': b''},
            'no archive line': {'SHA256SUMS': b''.join(l for l in lines if b'.zip' not in l), self.archive: None},
            'a name twice': {'SHA256SUMS': sums + lines[0]},
            'a foreign name': {'SHA256SUMS': sums + b'0' * 64 + b'  ../x\n'},
        }.items():
            with self.subTest(why=why):
                saved = dict(self.files)
                self.files = {name: data for name, data in dict(saved, **files).items() if data is not None}
                with self.assertRaises(publish.PublishError):
                    publish.approved_from_run('123', gh=self.gh)
                self.files = saved

    def test_a_draft_whose_files_and_release_body_were_edited_together_is_refused(self):
        approved = publish.approved_from_run('123', gh=self.gh)
        forged = self.files['appcast-beta.xml'].replace(b'Fixes.', b'Other.')
        (self.draft / 'appcast-beta.xml').write_bytes(forged)
        (self.draft / 'SHA256SUMS').write_text(f'{sha(forged)}  appcast-beta.xml\n')
        with self.assertRaisesRegex(publish.PublishError, 'approved'):
            publish.check_upload(self.draft, approved, lambda url: None, feed=FEED, download_base=BASE,
                                 first_publication={'appcast-beta.xml'})

    def test_only_a_successful_main_dispatch_of_the_release_workflow_counts(self):
        for change in ({'path': '.github/workflows/other.yml'}, {'head_branch': 'feature'}, {'event': 'push'},
                       {'conclusion': 'failure'}, {'status': 'in_progress'}, {'repository': {'full_name': 'fork/modelplan'}}):
            with self.subTest(change=change):
                saved = dict(self.run_info); self.run_info.update(change)
                with self.assertRaises(publish.PublishError):
                    publish.approved_from_run('123', gh=self.gh)
                self.run_info = saved
        for bad in ('12a', '', '-1'):
            with self.assertRaises(publish.PublishError):
                publish.approved_from_run(bad, gh=self.gh)

    def test_check_upload_cli_requires_the_run(self):
        with self.assertRaises(SystemExit):
            publish.main(['check-upload', '--draft', str(self.draft)])

    def test_publication_requires_the_exact_pass_and_public_prerelease(self):
        record = f'pass:123:{self.approved[self.archive]}'
        version = '1.0.10-beta.1'
        release = dict(draft=False, prerelease=True, published_at='2027-01-01', tag_name=f'macos-v{version}-b10')

        def gh(args):
            if args[0] == 'release':
                self.assertEqual(args[2], release['tag_name'])
                target = Path(args[args.index('-D') + 1])
                for name, data in self.files.items():
                    (target / name).write_bytes(data)
                (target / self.archive).write_bytes(self.zip)
                return ''
            if 'releases/tags/' in args[1]:
                return json.dumps(release)
            return self.gh(args)

        def prepare(proof=record, display=version):
            return publish.prepare_publication('123', display, self.root / 'public', proof, gh=gh,
                                               fetch_live=lambda url: self.helper.draft(9, 'beta')[0].joinpath(
                                                   'appcast-beta.xml').read_bytes())

        for bad in (None, '', record.replace('pass', 'fail'), record.replace('123', '124'), record[:-1] + 'z'):
            with self.assertRaisesRegex(publish.PublishError, 'rehearsal'):
                prepare(bad)
        with self.assertRaisesRegex(publish.PublishError, 'version'):
            prepare(display='1.0.10-beta.2')
        for field, value in [('draft', True), ('prerelease', False), ('published_at', None)]:
            with patch.dict(release, {field: value}), self.assertRaisesRegex(publish.PublishError, 'prerelease'):
                prepare()
        self.assertEqual(prepare(), self.approved)

    def test_original_three_input_dispatch_reaches_upload_with_switch_unset_or_off(self):
        # The main workflow dispatch and protected environment record, without any #4460 inputs.
        inputs = dict(run_id='123', version='1.0.10-beta.1', mode='publish')
        record = f'pass:123:{self.approved[self.archive]}'
        old = (self.helper.draft(9, 'beta')[0] / 'appcast-beta.xml').read_bytes()

        def gh(args):
            if args[0] == 'release':
                for name, data in {**self.files, self.archive: self.zip}.items():
                    (Path(args[args.index('-D') + 1]) / name).write_bytes(data)
                return ''
            if 'releases/tags/' in args[1]:
                return json.dumps(dict(draft=False, prerelease=True, published_at='2027-01-01',
                                       tag_name='macos-v1.0.10-beta.1-b10'))
            return self.gh(args)

        prepare = publish.prepare_upload
        def dispatch(settings, proof):
            folder = Path(tempfile.mkdtemp(dir=self.root))
            draft, plan = str(folder / 'updates'), str(folder / 'plan.json')
            with patch.dict('os.environ', settings, clear=True), patch.object(publish, 'upload') as upload, \
                    patch.object(publish, 'prepare_upload', side_effect=lambda *args: prepare(*args, gh=gh, fetch_live=lambda url: old)):
                if proof is not None:
                    publish.os.environ['UPDATE_REHEARSAL'] = proof
                publish.main(['check-upload', '--run-id', inputs['run_id'], '--version', inputs['version'],
                              '--mode', inputs['mode'], '--draft', draft, '--plan', plan])
                publish.main(['upload', '--mode', inputs['mode'], '--draft', draft, '--plan', plan])
                upload.assert_called_once_with(Path(draft), self.approved, 'publish')

        for settings in ({}, {'RELEASE_STOP': 'off'}):
            dispatch(settings, record)
            for invalid in (None, '', '777', record.replace('pass', 'fail'), record.replace('123', '124'), record[:-1] + 'z'):
                with self.assertRaisesRegex(publish.PublishError, 'rehearsal'):
                    dispatch(settings, invalid)


class OneYes(ReleaseFixture):
    def setUp(self):
        super().setUp()
        self.version = '1.0.10-beta.1'
        self.digest = self.approved[self.archive]
        self.record = dict(version=self.version, build='10', workflowRun='123', sourceRef='refs/heads/main',
                           archiveSHA256=self.digest, updateChannel='beta', updateCandidate=True, ownerTestBuild=False,
                           notarized=True, stapled=True, signing='Developer ID Application', bundleIdentifier=publish.APP_ID,
                           sourceCommit='a' * 40)
        self.files['build-receipt.json'] = json.dumps(self.record).encode()
        self.public = dict(self.files, **{self.archive: self.zip})
        self.metadata = dict(version=self.version, build='10', commit=self.record['sourceCommit'],
                             digests=dict(self.approved, **{'build-receipt.json': sha(self.files['build-receipt.json'])}))
        self.files = {'candidate.json': json.dumps(self.metadata).encode()}
        self.tag = f'macos-v{self.version}-b10'
        self.draft_release = True
        self.writes = []
        self.checked = []
        self.live = (self.helper.draft(9, 'beta')[0] / 'appcast-beta.xml').read_bytes()
        self.archive_digest = self.digest
        self.env = patch.dict('os.environ', RELEASE_STOP='on', MODE='publish', GITHUB_RUN_ID='777')
        self.env.start()
        self.addCleanup(self.env.stop)

    def github(self, args):
        if '777' in args[2:] or 'actions/runs/777' in args[1]:
            return self.rehearsal(args)
        if args[0] == 'release':
            self.assertEqual(args[2], self.tag)
            if args[1] == 'view':
                return json.dumps(dict(tagName=self.tag, isDraft=self.draft_release, isPrerelease=not self.draft_release,
                                       targetCommitish=self.record['sourceCommit'], assets=[dict(name=n) for n in self.public]))
            if args[1] == 'edit':
                self.writes.append('prerelease')
                self.draft_release = False
            if args[1] == 'download':
                dest = Path(args[args.index('-D') + 1])
                for name, data in self.public.items():
                    (dest / name).write_bytes(data)
            return ''
        if 'releases/tags/' in args[1]:
            return json.dumps(dict(tag_name=self.tag, draft=False, prerelease=True, published_at='2027-01-01',
                                   target_commitish=self.record['sourceCommit'],
                                   assets=[dict(name=n, digest='sha256:' + sha(data)) for n, data in self.public.items()]))
        if 'commits/' in args[1]:
            return json.dumps({'sha': self.record['sourceCommit']})
        return self.gh(args)

    def step(self, stage, version=None):
        base = Path(tempfile.mkdtemp(dir=self.root))
        def authorize(candidate, stage):
            self.checked.append(stage)
            if stage == 'close':
                self.writes.append(stage)
        publish.one_yes(stage, '123', version or self.version, base / 'updates', base / 'plan',
                        gh=self.github, authorize=authorize, fetch_live=lambda url: self.live,
                        archive_digest=lambda url: self.archive_digest)
        if stage == 'upload':
            return json.loads((base / 'plan').read_text())['files']

    def test_request_is_read_only_and_rejection_keeps_the_draft_private(self):
        self.step('request')
        self.assertEqual(self.checked, ['request'])
        self.assertEqual(set(self.files), {'candidate.json'})
        self.assertEqual(set(self.metadata), {'commit', 'build', 'version', 'digests'})
        self.assertNotIn(b'<?xml', self.files['candidate.json'])
        self.assertTrue(self.draft_release)
        self.assertEqual(self.writes, [])
        with patch.object(publish, 'check_github', side_effect=AssertionError('draft access')):
            self.step('request')
        with self.assertRaisesRegex(publish.PublishError, 'rejected'):
            publish.one_yes('prerelease', '123', self.version, self.root / 'rejected', None, gh=self.github,
                            authorize=lambda *args: self.reject(), fetch_live=lambda url: self.live)
        self.assertTrue(self.draft_release)
        self.assertEqual(self.writes, [])
        with patch.dict(self.files, {'appcast-beta.xml': self.public['appcast-beta.xml']}):
            with self.assertRaisesRegex(publish.PublishError, 'metadata'):
                self.step('request')

    def reject(self):
        raise publish.PublishError('review rejected')

    def test_rehearsal_must_succeed_in_this_run_for_this_file(self):
        self.draft_release = False
        self.rehearsals.append(dict(self.job, run_attempt=2, conclusion='failure'))
        with self.assertRaisesRegex(publish.PublishError, 'failed'):
            self.step('upload')
        self.rehearsals.pop()
        for change in ({'run_id': 778}, {'name': 'wrong'}, {'labels': ['self-hosted']}, {'status': 'in_progress'}):
            with patch.dict(self.job, change), self.assertRaisesRegex(publish.PublishError, 'rehearsal'):
                self.step('upload')
        for change in ({'rows': []}, {'stopped': 'failed'}, {'digests': {}}, {'packages': {}},
                       {'digests': dict(self.walk['digests'], **{'target ' + self.archive: 'a' * 64})}):
            with patch.dict(self.walk, change), self.assertRaisesRegex(publish.PublishError, 'rehearsal'):
                self.step('upload')
        self.assertEqual(self.writes, [])
        self.assertEqual(self.checked, [])

    def test_isolated_upload_modes_require_the_completed_automatic_publisher(self):
        self.draft_release = False
        def prepare(mode):
            return publish.prepare_upload('123', self.version, Path(tempfile.mkdtemp(dir=self.root)) / 'updates',
                                          mode, gh=self.github, fetch_live=lambda url: self.live)

        with patch.dict('os.environ', REHEARSAL_RUN='777', UPDATE_REHEARSAL='invalid'):
            for mode in ('rehearsal', 'rehearsal-fault'):
                self.assertEqual(prepare(mode), self.approved)
                for failure in ({'conclusion': 'failure'}, {'status': 'in_progress'},
                                {'path': '.github/workflows/macos-publication-check.yml'}):
                    with patch.dict(self.rehearsal_info, failure), self.assertRaisesRegex(publish.PublishError, 'rehearsal'):
                        prepare(mode)
                with patch.dict(self.job, conclusion='failure'), self.assertRaisesRegex(publish.PublishError, 'failed'):
                    prepare(mode)
                with patch.dict(self.walk, digests={}), self.assertRaisesRegex(publish.PublishError, 'mismatched'):
                    prepare(mode)
            with self.assertRaisesRegex(publish.PublishError, 'approved publisher'):
                prepare('publish')
        self.assertEqual(self.writes, [])

    def test_rehearsal_fetches_the_latest_earlier_public_beta(self):
        old = self.helper.draft(8, 'beta')[0]
        files = {p.name: p.read_bytes() for p in old.iterdir()}
        earlier = dict(tag_name='macos-v1.0.8-beta.1-b8', prerelease=True, draft=False, published_at='2027-01-01',
                       assets=[dict(name=n, digest='sha256:' + sha(data)) for n, data in files.items()])
        self.draft_release = False
        def gh(args):
            if args[:2] == ['api', '--paginate']:
                return '\n'.join(json.dumps(item) for item in
                                 [dict(earlier, tag_name=self.tag), dict(earlier, tag_name='macos-v1.0.9-beta.1-b9', draft=True),
                                  earlier, dict(earlier, tag_name='macos-v1.0.7-beta.1-b7')])
            if args[:3] == ['release', 'download', earlier['tag_name']]:
                for name, data in files.items():
                    (Path(args[-1]) / name).write_bytes(data)
                return ''
            return self.github(args)
        with patch.dict('os.environ', GITHUB_OUTPUT=str(self.root / 'output')):
            publish.one_yes('rehearsal', '123', self.version, self.root / 'target', None, gh=gh, fetch_live=lambda url: self.live)
        self.assertEqual((self.root / 'output').read_text(), 'start=8\n')
        self.assertEqual((self.root / 'target' / self.archive).read_bytes(), self.zip)
        self.assertEqual(self.writes, [])

    def test_one_yes_and_retry(self):
        self.step('request')
        self.step('prerelease')
        self.assertEqual(self.step('upload'), self.approved)
        self.live = self.public['appcast-beta.xml']
        self.step('close')
        self.step('prerelease')
        self.assertEqual(self.step('upload'), {self.archive: self.digest})
        self.assertEqual(self.writes, ['prerelease', 'close'])
        self.assertEqual(self.checked, ['request', 'prerelease', 'prerelease', 'upload', 'close', 'prerelease', 'upload'])

    def test_refusals_before_publication(self):
        for setting in ({'MODE': 'rehearsal'}, {'MODE': 'rehearsal-fault'}, {'RELEASE_STOP': 'off'}):
            with patch.dict('os.environ', setting), self.assertRaises(publish.PublishError):
                self.step('prerelease')
        with self.assertRaisesRegex(publish.PublishError, 'wrong version'):
            self.step('prerelease', '1.0.10-beta.2')
        with patch.dict(self.public, {self.archive: self.zip + b'x'}), self.assertRaisesRegex(publish.PublishError, 'digest'):
            self.step('prerelease')
        self.live = (self.helper.draft(11, 'beta')[0] / 'appcast-beta.xml').read_bytes()
        with self.assertRaisesRegex(publish.PublishError, 'newer'):
            self.step('prerelease')
        self.assertEqual(self.writes, [])

    def test_no_closure_before_every_public_read(self):
        self.draft_release = False
        with self.assertRaisesRegex(publish.PublishError, 'incomplete'):
            self.step('close')
        self.live = self.public['appcast-beta.xml']
        self.archive_digest = None
        with self.assertRaisesRegex(publish.PublishError, 'incomplete'):
            self.step('close')
        del self.public['build-receipt.json']
        with self.assertRaisesRegex(publish.PublishError, 'missing'):
            self.step('close')
        self.assertEqual(self.writes, [])


class Upload(unittest.TestCase):
    def setUp(self):
        self.helper = CheckUpload()
        self.helper.setUp()
        self.addCleanup(self.helper.doCleanups)
        self.directory, approved = self.helper.draft(10, 'stable')
        steps = self.helper.check(self.directory, approved, first=('appcast.xml', 'appcast-beta.xml'))
        self.plan = {step['file'].name: approved[step['file'].name] for step in steps}
        self.archive = next(iter(self.plan))
        self.objects = {}
        self.events = []

    def store(self, operation, *args):
        if operation == 'list-objects-v2':
            return {'Contents': [{'Key': key} for key in self.objects]}
        self.assertEqual(operation, 'put-object')
        key = args[args.index('--key') + 1]
        if key.endswith('.zip'):
            self.assertEqual(args[args.index('--if-none-match') + 1], '*')
            self.assertNotIn(key, self.objects)
        self.events.append('put ' + key)
        self.objects[key] = Path(args[args.index('--body') + 1]).read_bytes()

    def read(self, url):
        key = url.removeprefix('https://updates.modelplan.ai/')
        self.events.append('read ' + key)
        return self.objects[key]

    def upload(self, mode='publish'):
        publish.upload(self.directory, self.plan, mode, store=self.store,
                       archive_digest=lambda url: sha(self.read(url)), fetch_live=self.read)

    def test_archive_public_digest_precedes_each_feed_and_retry_never_replaces_the_zip(self):
        self.upload()
        self.assertEqual(self.events, [
            'put macos/' + self.archive, 'read macos/' + self.archive,
            'put macos/appcast.xml', 'read macos/appcast.xml',
            'put macos/appcast-beta.xml', 'read macos/appcast-beta.xml',
        ])
        self.events.clear()
        self.upload()
        self.assertEqual(self.events[0], 'read macos/' + self.archive)
        self.assertNotIn('put macos/' + self.archive, self.events)

    def test_archive_collision_or_wrong_public_bytes_stop_before_the_feed(self):
        key = 'macos/' + self.archive
        self.objects[key] = b'unrelated'
        with self.assertRaisesRegex(publish.PublishError, 'public archive digest'):
            self.upload()
        self.assertEqual(self.events, ['read ' + key])
        self.assertEqual(self.objects, {key: b'unrelated'})
        self.objects.clear()
        with patch.object(self, 'read', return_value=b'wrong'), self.assertRaises(publish.PublishError):
            self.upload()
        self.assertEqual(set(self.objects), {key})

    def test_retry_after_the_feed_write_does_not_write_again(self):
        self.upload()
        self.events.clear()
        with patch.dict('os.environ', RELEASE_STOP='on'):
            self.upload()
        self.assertEqual(self.events, ['read macos/' + self.archive, 'read macos/appcast.xml', 'read macos/appcast-beta.xml'])

    def test_changed_local_byte_refuses_before_any_write(self):
        path = self.directory / 'appcast.xml'
        path.write_bytes(path.read_bytes() + b'!')
        with self.assertRaisesRegex(publish.PublishError, 'changed'):
            self.upload()
        self.assertEqual(self.events, [])

    def test_rehearsal_and_fault_use_only_the_test_prefix(self):
        with patch.dict('os.environ', GITHUB_RUN_ID='123'):
            with self.assertRaisesRegex(publish.PublishError, 'before the feeds'):
                self.upload('rehearsal-fault')
            self.assertEqual(set(self.objects), {'rehearsal/123/' + self.archive})
            self.upload('rehearsal')
        self.assertEqual(set(self.objects), {'rehearsal/123/' + name for name in self.plan})

    def test_bad_feed_readback_stops_the_next_feed(self):
        read = self.read
        with patch.object(self, 'read', side_effect=lambda url: read(url) if url.endswith('.zip') else b'wrong'):
            with self.assertRaisesRegex(publish.PublishError, 'appcast.xml'):
                self.upload()
        self.assertNotIn('macos/appcast-beta.xml', self.objects)

    def test_the_publisher_takes_every_version_that_the_release_workflow_allows_on_a_channel(self):
        for build, version in ((20, '2.0.0-rc.1'), (21, '2.0.0'), (22, '2.0.1-beta.3')):
            directory, approved = self.helper.draft(build, 'beta', version=version)
            steps = publish.check_upload(directory, approved, self.helper.host.get, first_publication={'appcast-beta.xml'}, resume=True)
            self.assertEqual([step['file'].name for step in steps][1:], ['appcast-beta.xml'], version)
        for build, version in ((23, '2.0.2-rc.1'), (24, '2.0.2-beta.1')):
            directory, approved = self.helper.draft(build, 'stable', version=version)
            with self.assertRaisesRegex(publish.PublishError, 'build or channel'):
                publish.check_upload(directory, approved, self.helper.host.get,
                                     first_publication={'appcast.xml', 'appcast-beta.xml'}, resume=True)

    def test_retry_skips_only_identical_live_feeds(self):
        self.helper.host[FEED] = (self.directory / 'appcast.xml').read_bytes()
        old, _ = self.helper.draft(9, 'beta')
        self.helper.host[BETA_FEED] = (old / 'appcast-beta.xml').read_bytes()
        steps = publish.check_upload(self.directory, self.plan, self.helper.host.get, resume=True)
        self.assertEqual([step['file'].name for step in steps], [self.archive, 'appcast-beta.xml'])
        self.helper.host[FEED] = self.helper.host[FEED].replace(b'Fixes.', b'Other.')
        with self.assertRaisesRegex(publish.PublishError, 'newer'):
            publish.check_upload(self.directory, self.plan, self.helper.host.get, resume=True)


class Publication(unittest.TestCase):
    """#2755: one record per signed build; a build stuck past its deadline is reported. Fixtures stand in for GitHub and
    the update host, and the fake gh refuses anything but a read."""
    SIGNED = datetime(2026, 12, 1, 12, 0, tzinfo=timezone.utc)

    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(); self.addCleanup(self.directory.cleanup)
        self.helper = CheckUpload(); self.helper.root = Path(self.directory.name); self.helper.host = {}
        self.host, self.runs, self.public, self.expired = self.helper.host, {}, set(), set()
        self.unlisted = set()  # runs whose artifact is no longer in the listing

    def sign(self, build, channel='beta', run=None, version=None):
        out, approved = self.helper.draft(build, channel, version=version)
        self.runs[run or build] = {name: (out / name).read_bytes() for name in approved}
        return out, approved

    def upload(self, build):
        for name, data in self.runs[build].items():
            self.host[f'{BASE}/{name}'] = data

    def publish_github(self, build, channel='beta'):
        self.public.add(f'macos-v1.0.{build}{"-beta.1" if channel == "beta" else ""}-b{build}')

    def gh(self, args):
        if args[0] == 'run':
            self.assertEqual(args[1], 'download')
            target, files = Path(args[args.index('-D') + 1]), self.runs[int(args[2])]
            for name, data in files.items():
                if not name.endswith('.zip'):  # #4337: only the archive's digest is in the artifact
                    (target / name).write_bytes(data)
            (target / 'SHA256SUMS').write_text(''.join(f'{sha(data)}  {name}\n' for name, data in files.items()))
            return ''
        self.assertEqual((args[0], len(args)), ('api', 2), 'only plain GET requests')
        path = args[1].removeprefix('repos/modelplan/modelplan/')
        if path.startswith('actions/workflows/macos-release.yml/runs?'):
            page = int(path.rsplit('&page=', 1)[1])
            return json.dumps({'workflow_runs': [{'id': run} for run in sorted(self.runs, reverse=True)][100 * (page - 1):100 * page]})
        if '/artifacts?' in path:
            run = int(path.split('/')[2])
            listed = self.runs[run] and run not in self.unlisted
            return json.dumps({'artifacts': [{'expired': run in self.expired, 'created_at': '2026-12-01T12:00:00Z'}] if listed else []})
        if path.endswith('/jobs?filter=all&per_page=100'):
            fed = 'success' if self.runs[int(path.split('/')[2])] else 'skipped'
            return json.dumps({'jobs': [{'name': 'sign', 'conclusion': 'success'}, {'name': 'feed', 'conclusion': fed}]})
        if path.startswith('releases/tags/'):
            if path.removeprefix('releases/tags/') in self.public:
                return json.dumps({'draft': False})
            raise subprocess.CalledProcessError(1, 'gh', stderr='gh: Not Found (HTTP 404)')
        self.assertRegex(path, r'^actions/runs/[0-9]+$')
        return json.dumps({'path': '.github/workflows/macos-release.yml', 'head_branch': 'main', 'event': 'workflow_dispatch',
                           'status': 'completed', 'conclusion': 'success', 'repository': {'full_name': 'modelplan/modelplan'}})

    def report(self, hours=72, **change):
        options = {'gh': self.gh, 'fetch_live': self.host.get,
                   'archive_digest': lambda url: sha(self.host[url]) if url in self.host else None, **change}
        return publish.publication(self.SIGNED + timedelta(hours=hours), **options)

    def healthy(self, build=10, channel='beta'):
        self.sign(build, channel); self.upload(build); self.publish_github(build, channel)

    def test_a_healthy_build_has_every_step_done(self):
        for channel in ('beta', 'stable'):
            with self.subTest(channel=channel):
                self.setUp(); self.healthy(channel=channel)
                text, problems = self.report()
                self.assertEqual(problems, [])
                self.assertEqual(text.count('| done |'), 5)
                self.assertEqual(text.count('### '), 1)

    def test_a_draft_is_reported_only_past_its_deadline(self):
        self.sign(10); self.upload(10)
        text, problems = self.report(hours=47)
        self.assertEqual(problems, [])
        self.assertIn('| GitHub publication | open | release owner | 2026-12-03 12:00 |', text)
        _, problems = self.report(hours=49)
        self.assertEqual(len(problems), 1)
        self.assertRegex(problems[0], r'build 10\): GitHub publication is overdue .*release owner.*still a draft')

    def test_a_differing_live_archive_digest_is_reported(self):
        self.healthy()
        self.host[f'{BASE}/ModelPlan-1.0.10-beta.1-10-arm64.zip'] = b'PK-other'
        self.assertEqual(self.report(hours=23)[1], [])
        _, problems = self.report()
        self.assertEqual(len(problems), 1)
        self.assertRegex(problems[0], 'Live archive digest is overdue .*live archive digest differs')

    def test_a_differing_live_feed_digest_is_reported(self):
        self.healthy()
        self.host[BETA_FEED] = self.host[BETA_FEED].replace(b'Fixes.', b'Other.')
        self.assertEqual(self.report(hours=23)[1], [])
        _, problems = self.report()
        self.assertEqual(len(problems), 1)
        self.assertRegex(problems[0], 'Live feed digest is overdue .*appcast-beta.xml digest differs')

    def test_a_live_feed_still_serving_the_previous_build_is_reported(self):
        self.healthy(10)
        self.sign(11); self.publish_github(11)
        self.host[f'{BASE}/ModelPlan-1.0.11-beta.1-11-arm64.zip'] = self.runs[11]['ModelPlan-1.0.11-beta.1-11-arm64.zip']
        _, problems = self.report()
        self.assertEqual([p.split(' is overdue')[0] for p in problems],
                         ['1.0.11-beta.1 (build 11): Upload to the update host', '1.0.11-beta.1 (build 11): Live feed digest'])
        self.assertIn('offers build 10', problems[1])

    def test_a_newer_signed_build_supersedes_an_older_one(self):
        self.healthy(10); self.sign(11); self.healthy(12)
        text, problems = self.report()
        self.assertEqual(problems, [])
        self.assertEqual(text.count('| superseded |'), 5, text)  # build 10: feed; build 11, passed over: four steps.

    def test_a_published_newer_build_of_the_same_channel_ends_an_older_ones_deadlines(self):
        """#3311: an uploaded archive with a draft release is due until a newer build of its channel is published."""
        self.healthy(10); self.sign(11); self.upload(11)
        self.sign(12)  # Signed only: it ends nothing.
        self.assertIn('1.0.11-beta.1 (build 11): GitHub publication is overdue', ' '.join(self.report()[1]))
        self.upload(12)  # Live, but its release is still a draft: not published.
        self.assertIn('1.0.11-beta.1 (build 11): GitHub publication is overdue', ' '.join(self.report()[1]))
        self.publish_github(12)
        text, problems = self.report()
        self.assertEqual(problems, [])
        self.assertIn('Build 12 of the same channel is published', text)
        # The newest build is never covered by an older published one.
        self.sign(13)
        self.assertEqual({p.split(':')[0] for p in self.report()[1]}, {'1.0.13-beta.1 (build 13)'})

    def test_a_published_newer_build_of_the_other_channel_does_not(self):
        self.sign(10); self.upload(10)
        self.healthy(11, 'stable')
        self.assertIn('1.0.10-beta.1 (build 10): GitHub publication is overdue', ' '.join(self.report()[1]))

    def withheld_and_published(self):
        """The state #3311 was filed in: a published beta, then the two signed builds of beta.5 that stay unpublished."""
        self.healthy(8230)
        for build in (9162, 9237):
            self.sign(build, version='1.0.0-beta.5')

    def test_a_build_withheld_on_purpose_is_printed_and_passes(self):
        """#3311: the committed withheld-builds.json names both builds."""
        self.withheld_and_published()
        text, problems = self.report()
        self.assertEqual(problems, [])
        for build in (9162, 9237):
            self.assertIn(f'### 1.0.0-beta.5 (build {build}), run {build}: withheld', text)
        self.assertEqual(text.count('| withheld |'), 8, text)  # every step but signing, which is done
        self.assertIn('Decision: https://github.com/modelplan/modelplan/issues/3311', text)

    def test_a_build_in_no_list_still_fails(self):
        """#3311: the list covers a version and build number together, nothing else."""
        self.withheld_and_published()
        self.sign(9240, version='1.0.0-beta.5')  # the listed version, another build
        self.helper.root /= 'stable'; self.helper.root.mkdir()
        self.sign(9237, 'stable', run=9999, version='1.0.0')  # the listed build number, another version
        problems = self.report()[1]
        self.assertEqual({p.split(':')[0] for p in problems}, {'1.0.0-beta.5 (build 9240)', '1.0.0 (build 9237)'})
        self.assertEqual(len(problems), 8)

    def test_a_withheld_list_that_cannot_be_read_exactly_refuses(self):
        path = self.helper.root / 'withheld-builds.json'
        row = {'build': 1, 'version': '1.0.0', 'reason': 'r', 'decision': 'https://github.com/modelplan/modelplan/issues/1'}
        path.write_text(json.dumps([row]))
        self.assertEqual(list(publish.withheld_builds(path)), [('1.0.0', '1')])
        for wrong in ({}, [1], [dict(row, build='1')], [dict(row, reason=' ')], [dict(row, decision='see chat')],
                      [dict(row, note='x')], [{k: v for k, v in row.items() if k != 'decision'}]):
            with self.subTest(wrong=wrong):
                path.write_text(json.dumps(wrong))
                with self.assertRaises(publish.PublishError):
                    publish.withheld_builds(path)
        path.write_text('[')
        with self.assertRaises(publish.PublishError):
            publish.withheld_builds(path)

    def test_a_stable_release_with_a_betas_build_number_is_the_followed_procedure(self):
        """#2817: one commit gives one build number; check-upload lets the stable release keep the live beta feed, or
        take it when that beta never went up."""
        for beta_published in (True, False):
            with self.subTest(beta_published=beta_published):
                self.setUp()
                beta = self.sign(10)
                if beta_published:
                    self.helper.publish(*beta, first=('appcast-beta.xml',)); self.publish_github(10)
                self.helper.root /= 'stable'; self.helper.root.mkdir()
                stable = self.sign(10, 'stable', run=11)
                if beta_published:  # A stable release that has not gone up is still reported.
                    self.assertEqual([p.split(' is overdue')[0].split(': ')[1] for p in self.report()[1]],
                                     ['Upload to the update host', 'Live archive digest', 'Live feed digest', 'GitHub publication'])
                plan = self.helper.publish(*stable, first=('appcast.xml', 'appcast-beta.xml'))
                self.publish_github(10, 'stable')
                self.assertEqual(len(plan), 2 if beta_published else 3)
                text, problems = self.report()
                self.assertEqual(problems, [])
                self.assertEqual(text.count('| done |'), 10 if beta_published else 6, text)
                self.host[BETA_FEED] = self.host[BETA_FEED].replace(b'Fixes.', b'Other.')  # No signed build made this.
                self.assertTrue(any('Live feed digest' in p for p in self.report()[1]))

    def test_a_feed_offering_an_unknown_newer_build_supersedes_nothing(self):
        self.healthy(10); self.helper.draft(99, 'beta')
        self.host[BETA_FEED] = (self.helper.root / 'draft-99/appcast-beta.xml').read_bytes()
        self.assertTrue(any('Live feed digest' in p for p in self.report()[1]))

    def test_what_cannot_be_read_is_never_healthy(self):
        self.healthy()
        def down(url):
            raise publish.PublishError(f'{url} answered HTTP 503')
        self.assertTrue(any('HTTP 503' in p for p in self.report(fetch_live=down)[1]))
        self.assertTrue(any('HTTP 503' in p for p in self.report(archive_digest=down)[1]))
        def gh(args, broken):
            if broken in args[1]:
                raise subprocess.CalledProcessError(1, 'gh', stderr='HTTP 502')
            return self.gh(args)
        self.assertIn('could not be read', self.report(gh=lambda a: gh(a, 'releases/tags'))[1][0])
        self.assertIn('could not be downloaded', self.report(gh=lambda a: gh(a, 'download'))[1][0])
        with self.assertRaises(publish.PublishError):
            self.report(gh=lambda a: gh(a, 'workflows/'))

    def test_runs_without_a_signed_update_are_skipped_on_every_page_and_expiry_is_said(self):
        self.sign(10)
        self.runs.update({run: {} for run in range(200, 320)})  # Owner test runs, more than one page, newer than build 10.
        self.assertTrue(self.report()[1])
        self.expired.add(10)
        text, problems = self.report()
        self.assertEqual(problems, [])
        self.assertIn('run 10: the signed artifact expired', text)

    def test_a_signed_build_missing_from_the_artifact_listing_is_still_said(self):
        """#2817: an expired or deleted artifact can leave the listing; the successful feed job proves the build."""
        self.sign(10); self.runs[11] = {}  # Run 11 is an owner test: its feed job was skipped.
        self.unlisted.add(10)
        text, problems = self.report()
        self.assertEqual(problems, [])
        self.assertIn('run 10: the signed artifact expired or was deleted', text)
        self.assertNotIn('run 11', text)

    @patch('time.sleep', return_value=None)
    def test_the_live_archive_digest_reads_the_whole_file_or_refuses(self, sleep):
        from http.client import IncompleteRead
        from urllib.error import HTTPError
        original = publish.urlopen; self.addCleanup(setattr, publish, 'urlopen', original)
        url, data = f'{BASE}/a.zip', b'x' * (3 << 20)
        publish.urlopen = lambda request, timeout: io.BytesIO(data)
        self.assertEqual(publish.live_archive_digest(url), sha(data))
        def failing(error):
            def fake(request, timeout):
                raise error
            return fake
        publish.urlopen = failing(HTTPError(url, 404, 'x', {}, None))
        self.assertIsNone(publish.live_archive_digest(url))
        for error in (HTTPError(url, 503, 'x', {}, None), IncompleteRead(b''), TimeoutError()):
            publish.urlopen = failing(error)
            with self.assertRaises(publish.PublishError):
                publish.live_archive_digest(url)

    @patch('time.sleep', return_value=None)
    def test_interrupted_archive_restarts_the_digest(self, sleep):
        class Interrupted(io.BytesIO):
            def read(self, size):
                if self.tell():
                    raise ConnectionResetError
                return super().read(size)

        with patch.object(publish, 'urlopen', side_effect=[Interrupted(b'partial'), io.BytesIO(b'complete')]) as open_url:
            self.assertEqual(publish.live_archive_digest(f'{BASE}/a.zip'), sha(b'complete'))
        self.assertEqual(open_url.call_count, 2)

    def test_the_command_fails_when_a_step_is_overdue(self):
        import contextlib
        original = publish.publication; self.addCleanup(setattr, publish, 'publication', original)
        with contextlib.redirect_stdout(io.StringIO()) as out, contextlib.redirect_stderr(io.StringIO()) as err:
            publish.publication = lambda now, watch=False: ('records', [])
            publish.main(['publication'])
            publish.publication = lambda now, watch=False: ('records', ['build 10 is overdue'])
            with self.assertRaises(publish.PublishError):
                publish.main(['publication'])
        self.assertEqual(out.getvalue(), 'records\nrecords\n')
        self.assertEqual(err.getvalue(), '::error::Release owner @guanbear, build 10 is overdue\n')

    def test_watch_reports_an_undispatched_build_and_a_stalled_run(self):
        self.sign(10)
        def gh(args):
            if 'workflows/macos-update-publish.yml/runs?' in args[1]:
                return json.dumps({'total_count': 1, 'workflow_runs': [
                    {'id': 777, 'status': 'waiting', 'created_at': self.SIGNED.isoformat()}]})
            return self.gh(args)
        self.assertEqual(self.report(hours=0.9, gh=gh, watch=True)[1], [])
        problems = self.report(hours=1, gh=gh, watch=True)[1]
        self.assertTrue(any('build 10' in p and 'overdue' in p for p in problems))
        self.assertTrue(any('run 777' in p and 'waiting' in p for p in problems))
        self.assertEqual(self.report(hours=1)[1], [])

    def test_the_scheduled_check_is_read_only(self):
        text = (Path(__file__).resolve().parents[4] / '.github/workflows/macos-publication-check.yml').read_text()
        self.assertIn('permissions:\n  contents: read\n  actions: read\n', text)
        scheduled, rehearsal = text.split('\n  update-rehearsal:\n')
        self.assertEqual(scheduled.count('permissions:'), 1)
        self.assertNotRegex(scheduled, r'(?m)^[^#]*(\bwrite\b|secrets\.|environment:)')
        self.assertIn('update_publish.py publication', scheduled)
        # #4346: the job started by hand has one more right, because GitHub shows a draft release only with it. One step gets the
        # token by name, and what it runs only reads.
        self.assertIn("github.event_name == 'workflow_dispatch'", rehearsal.split('\n')[0])
        self.assertIn('    permissions:\n      contents: write', rehearsal)
        self.assertEqual(len(re.findall(r'(?m)^[^#\n]*\bwrite\b', rehearsal)), 1)
        self.assertNotRegex(rehearsal, r'(?m)^[^#\n]*(secrets\.|environment:)')
        self.assertIn('persist-credentials: false', rehearsal)
        self.assertEqual(rehearsal.count('github.token'), 1)
        self.assertNotRegex(rehearsal, r'gh release (?!download )|gh run (?!download )|gh api [^\n]*(-X|--method|-f |-F )')


class FetchPublic(unittest.TestCase):
    """P2-1/P2-3: a live-feed read bypasses the CDN cache; only a 404 means 'not published'."""
    @patch('time.sleep', return_value=None)
    def test_404_is_absent_other_errors_refuse_and_the_cache_is_bypassed(self, sleep):
        from urllib.error import HTTPError
        seen = []
        def answer(code):
            def fake(request, timeout):
                seen.append(request.full_url)
                raise HTTPError(request.full_url, code, 'x', {}, None)
            return fake
        original = publish.urlopen; self.addCleanup(setattr, publish, 'urlopen', original)
        publish.urlopen = answer(404)
        self.assertIsNone(publish.fetch_public(FEED))
        publish.urlopen = answer(503)
        with self.assertRaises(publish.PublishError) as failure:
            publish.fetch_public(FEED)
        self.assertEqual(str(failure.exception), 'updates.modelplan.ai/macos/appcast.xml: HTTP 503')
        self.assertEqual(len(seen), 6)
        self.assertTrue(all(url.startswith(FEED + '?') for url in seen), seen)


if __name__ == '__main__':
    unittest.main()
