# SPDX-License-Identifier: MIT
import argparse
import contextlib
import io
import json
import os
import select
from pathlib import Path
import subprocess
import socket
import sys
import tarfile
import tempfile
import time
import unittest
from unittest.mock import MagicMock, patch

import run as drive
import release
from engine_process import EngineFailure


class DriverClock:
    """Virtual clock for the driver's own time budgets (wall and monotonic).

    Time advances only when the driver sleeps, never while it does preflight
    I/O, so a slow host cannot spend the budget before a case has started.
    Each driver sleep still yields briefly for real, so the subject worker and
    its process group are real and actually running. `on_sleep` runs on every
    driver sleep: the first one happens inside the active case's wait loop.
    """
    HOLD_LIMIT = 30  # real seconds; a hold never outlives it

    def __init__(self, on_sleep=None, hold_limit=HOLD_LIMIT):
        self.wall = time.time()
        self.mono = time.monotonic()
        self.on_sleep = on_sleep
        self.sleeps = 0
        self.hold_limit = hold_limit
        self.held_since = None
        self.hold_expired = False

    def time(self):
        return self.wall

    def monotonic(self):
        return self.mono

    def sleep(self, seconds):
        self.sleeps += 1
        # on_sleep may return False to hold virtual time until an event happens.
        # A hold is bounded in real time: after hold_limit the clock runs again,
        # so the driver's own scenario/run deadlines end the case and the test
        # fails on its outcome (and hold_expired) instead of hanging.
        hold = self.on_sleep is not None and self.on_sleep(self) is False
        if hold and not self.hold_expired:
            self.held_since = self.held_since or time.monotonic()
            if time.monotonic() - self.held_since >= self.hold_limit:
                self.hold_expired = True
        if not hold:
            self.held_since = None
        if not hold or self.hold_expired:
            self.advance(seconds)
        time.sleep(min(seconds, .01))

    def advance(self, seconds):
        self.wall += seconds
        self.mono += seconds


class DriveTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='engine-drive-test-')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.binary = self.root / 'subject'
        self.binary.write_text('#!/usr/bin/env python3\nimport time\ntime.sleep(30)\n')
        self.binary.chmod(0o700)
        self.args = argparse.Namespace(output=self.root / 'evidence', binary=self.binary,
            source_sha='a' * 40, release=None, old_release=[],
            shape=Path(__file__).with_name('profile.json'), context=None, level='L1',
            run_id='test-run', attempt='1', epoch='test-epoch', timeout=20,
            scenario_timeout=1, deadline=None, stop_file=None)
        drive.STOP = False

    def execute(self, clock=None):
        with contextlib.redirect_stdout(io.StringIO()), \
             (patch.object(drive, 'time', clock) if clock else contextlib.nullcontext()):
            status = drive.execute(self.args)
        manifest = json.loads((self.args.output / 'manifest.json').read_text())
        return status, manifest

    def test_loopback_recording_trap_does_not_probe_host_dns(self):
        with patch.object(socket, 'getfqdn', side_effect=AssertionError('DNS forbidden')), \
             patch.object(socket, 'gethostbyaddr', side_effect=AssertionError('DNS forbidden')):
            server = drive.LoopbackTrapServer(('127.0.0.1', 0), drive.fixture.Trap)
            try:
                self.assertEqual(server.server_address[0], '127.0.0.1')
                self.assertEqual(server.server_name, 'localhost')
            finally:
                server.server_close()

    def test_source_or_pending_profile_cannot_qualify_as_l2(self):
        self.args.level = 'L2'
        unapproved = json.loads(self.args.shape.read_text())
        unapproved.update(fidelity='hand-built', approvalRef=None)
        self.args.shape = self.root / 'pending-profile.json'
        self.args.shape.write_text(json.dumps(unapproved))
        status, result = self.execute()
        self.assertEqual(status, 1)
        self.assertIsNone(result['earnedLevel'])
        self.assertIn('released-subject-required', result['qualification'])
        self.assertIn('coordinator-shape-approval-required', result['qualification'])
        self.assertTrue(all(s['outcome'] == 'unsupported' for s in result['scenarios']))
        self.assertEqual(result['cleanup']['outcome'], 'cleaned', result['cleanup'])
        self.assertFalse((self.args.output / '.work').exists())

    def test_hosted_mac_is_l1_even_with_approved_inputs(self):
        shape = dict(fidelity='approved-shape-export', approvalRef='shape-review')
        subject = dict(kind='released')
        context = dict(dedicatedTestMac=True, approvalRef='run-review')
        with patch.object(drive.platform, 'system', return_value='Darwin'), patch.dict(os.environ, GITHUB_ACTIONS='true'):
            self.assertEqual(drive.qualification('L2', shape, subject, {'v0.5.46': {}, 'v0.5.47': {}}, context),
                             ['dedicated-test-mac-required'])
        with patch.object(drive.platform, 'system', return_value='Darwin'), patch.dict(os.environ, GITHUB_ACTIONS='false'):
            self.assertEqual(drive.qualification('L2', shape, subject, {'v0.5.46': {}, 'v0.5.47': {}}, context), [])

    def test_stop_records_not_run_and_preserves_subject_profile(self):
        self.args.stop_file = self.root / 'stop'
        self.args.stop_file.touch()
        status, result = self.execute()
        self.assertEqual(status, 1)
        self.assertTrue(all(s['outcome'] == 'not-run' and s['reason'] == 'caller-stop' for s in result['scenarios']))
        self.assertEqual(result['subject']['binarySHA256'], release.sha(self.binary.read_bytes()))
        self.assertEqual(result['cleanup']['outcome'], 'cleaned', result['cleanup'])

    def test_timeout_reaps_owned_worker_and_keeps_outcome(self):
        # A real stalled subject exercises supervisor/worker process-group cleanup.
        # One scenario is enough; this is not a mock of the timeout implementation.
        # The driver's clock is virtual so slow preflight cannot exhaust the run budget first.
        with patch.object(drive, 'IDS', ['U2-migration']):
            status, result = self.execute(DriverClock())
        self.assertEqual(status, 1)
        self.assertEqual(result['scenarios'][0]['outcome'], 'timeout')
        self.assertEqual(result['scenarios'][0]['reason'], 'scenario-deadline')
        self.assertEqual(result['cleanup']['outcome'], 'cleaned', result['cleanup'])
        self.assertFalse((self.args.output / '.work').exists())

    def pressure_home(self, exit_code, code, committed=True, replay_generation=3):
        home = MagicMock()
        request = dict(requestId='revoke', expectStoreEpoch='epoch', expectGeneration=2,
                       deny=['copilot.runtime_usage'])
        home.request.return_value = request
        receipt = dict(requestId='revoke', storeEpoch='epoch', committed=committed,
                       committedGeneration=3, code=code)
        if code == 'cleanup_pending':
            receipt.update(cleanupError='cleanup_incomplete', cleanupPending=['copilot.runtime_usage'])

        def cli(args, payload, check=False):
            if check and exit_code:
                raise AssertionError('nonzero CLI exit')
            return subprocess.CompletedProcess(args, exit_code, json.dumps(receipt))

        home.run.side_effect = cli
        home.state.return_value = dict(requests={'epoch/revoke': dict(result=receipt)})
        pressure, replay = MagicMock(), MagicMock()
        home.engine.side_effect = [pressure, replay]
        pressure.__enter__.return_value.send.side_effect = [None] * 24 + [EngineFailure('input-pipe-closed')]
        replay.__enter__.return_value.request.return_value = dict(
            result=dict(data=dict(receipt, committedGeneration=replay_generation)))
        return home

    def test_pressure_replays_committed_revoke_when_reader_delays_cleanup(self):
        home = self.pressure_home(1, 'cleanup_pending')
        result = drive.run('U3-backpressure-receipt', home)
        self.assertTrue(result['durableReceiptReplay'])
        self.assertEqual(result['unreadRequests'], 24)

    def test_pressure_rejects_uncommitted_or_inconsistent_receipts(self):
        for exit_code, code, committed, check in [
                (1, 'cleanup_pending', False, 'pressure-revoke-not-committed'),
                (1, 'ok', True, 'pressure-revoke-exit'),
                (1, 'invalid_request', False, 'pressure-revoke-unexpected-code')]:
            with self.subTest(check=check), self.assertRaisesRegex(EngineFailure, check):
                drive.run('U3-backpressure-receipt', self.pressure_home(exit_code, code, committed))

    def test_pressure_reports_observed_replay_generation(self):
        home = self.pressure_home(0, 'ok', replay_generation=4)
        with self.assertRaisesRegex(EngineFailure, 'pressure-receipt-recommitted') as failure:
            drive.run('U3-backpressure-receipt', home)
        self.assertEqual((failure.exception.expected, failure.exception.received), (3, 4))

    def test_pressure_failure_values_reach_log(self):
        stub = self.root / 'stub_worker.py'
        stub.write_text('import json, sys\n'
                        'c = json.load(open(sys.argv[2]))\n'
                        "json.dump(dict(outcome='fail', reason='scenario-assertion',"
                        " checkCode='pressure-input-not-delivered', expected=24, received=17),"
                        " open(c['result'], 'w'))\n")
        self.args.scenario_timeout = 15
        log = io.StringIO()
        with patch.object(drive, 'IDS', ['U3-backpressure-receipt']), patch.object(drive, '__file__', str(stub)), \
             contextlib.redirect_stderr(log):
            status, _ = self.execute()
        self.assertEqual(status, 1)
        # Python may print a ResourceWarning after the driver's line.
        failure = json.loads([line for line in log.getvalue().splitlines() if line.startswith('{')][-1])
        self.assertEqual(failure['checkCode'], 'pressure-input-not-delivered')
        self.assertEqual((failure['expected'], failure['received']), (24, 17))

    def test_failed_scenario_surfaces_its_check_code_in_log_and_manifest(self):
        # A hosted-runner flake showed only the generic scenario-assertion; the specific require() code
        # the worker records in its evidence must reach the driver's log line and the manifest.
        stub = self.root / 'stub_worker.py'
        stub.write_text('import json, sys\n'
                        'c = json.load(open(sys.argv[2]))\n'
                        "json.dump(dict(outcome='fail', reason='scenario-assertion', failureClass='EngineFailure',"
                        " checkCode='startup-cleanup-not-retried'), open(c['result'], 'w'))\n")
        self.args.scenario_timeout = 15
        log = io.StringIO()
        with patch.object(drive, 'IDS', ['U3-shared-revoke-receipt']), patch.object(drive, '__file__', str(stub)), \
             contextlib.redirect_stderr(log):
            status, result = self.execute()
        self.assertEqual(status, 1)
        entry = result['scenarios'][0]
        self.assertEqual((entry['outcome'], entry['reason']), ('fail', 'scenario-assertion'))
        self.assertEqual(entry.get('checkCode'), 'startup-cleanup-not-retried')
        self.assertIn('"checkCode": "startup-cleanup-not-retried"', log.getvalue())

    def test_absolute_deadline_marks_active_case_timeout_and_rest_not_run(self):
        clock = DriverClock()
        self.args.deadline = clock.time() + 17  # 15s cleanup reserve, 2s work
        self.args.scenario_timeout = 20
        with patch.object(drive, 'IDS', ['U2-migration', 'U2-two-writers']):
            status, result = self.execute(clock)
        self.assertEqual(status, 1)
        self.assertGreater(clock.sleeps, 0)  # the deadline hit while the first case was active
        self.assertEqual(result['scenarios'][0]['outcome'], 'timeout')
        self.assertEqual(result['scenarios'][0]['reason'], 'run-deadline')
        self.assertEqual(result['scenarios'][1]['outcome'], 'not-run')
        self.assertEqual(result['scenarios'][1]['reason'], 'run-deadline')
        self.assertEqual(result['cleanup']['outcome'], 'cleaned', result['cleanup'])

    def test_absolute_deadline_survives_slow_preflight(self):
        # Preflight time must count once against the absolute deadline, not twice.
        clock = DriverClock()
        self.args.deadline = clock.time() + 17.5  # 15s reserve, 1.5s preflight, 1s work; the old double count left none
        self.args.scenario_timeout = 20
        real = drive.qualification
        def slow(*a, **k):
            clock.advance(1.5)  # exactly 1.5s of preflight on both clocks, however slow the host is
            return real(*a, **k)
        with patch.object(drive, 'IDS', ['U2-migration', 'U2-two-writers']), patch.object(drive, 'qualification', slow):
            status, result = self.execute(clock)
        self.assertEqual(status, 1)
        self.assertEqual(result['scenarios'][0]['outcome'], 'timeout')
        self.assertEqual(result['scenarios'][0]['reason'], 'run-deadline')
        self.assertEqual(result['scenarios'][1]['outcome'], 'not-run')

    def test_stop_during_case_ends_owned_process_and_keeps_remaining_not_run(self):
        self.args.stop_file = self.root / 'stop-during'
        # Event ordering, not a timer racing the scenario timeout: the driver's clock
        # is held until the worker is running its case (it has built the synthetic
        # home, so its TERM handler is installed), and only then is the stop given.
        home = self.args.output / '.work' / 'U2-migration-home' / 'bin'
        def stop_when_case_runs(clock):
            if not home.exists():
                return False
            self.args.stop_file.touch()
        clock = DriverClock(on_sleep=stop_when_case_runs)
        with patch.object(drive, 'IDS', ['U2-migration', 'U2-two-writers']):
            status, result = self.execute(clock)
        self.assertEqual(status, 1)
        self.assertFalse(clock.hold_expired, 'worker never started its case')
        self.assertTrue(self.args.stop_file.exists())
        self.assertTrue(all(s['outcome'] == 'not-run' and s['reason'] == 'caller-stop'
                            for s in result['scenarios']))
        self.assertEqual(result['cleanup']['outcome'], 'cleaned', result['cleanup'])

    def test_driver_clock_hold_is_bounded_in_real_time(self):
        clock = DriverClock(on_sleep=lambda c: False, hold_limit=.2)
        began = time.monotonic()
        start = clock.monotonic()
        while clock.monotonic() == start:
            self.assertLess(time.monotonic() - began, 5, 'hold never released')
            clock.sleep(.05)
        self.assertTrue(clock.hold_expired)

    def test_stalled_worker_fails_the_stop_test_in_bounded_time(self):
        # A worker that never reaches its case: the hold expires, the driver's
        # own 1s scenario timeout ends the case, and the owned process is reaped.
        self.args.stop_file = self.root / 'never-given'
        clock = DriverClock(on_sleep=lambda c: False, hold_limit=.5)
        began = time.monotonic()
        with patch.object(drive, 'IDS', ['U2-migration']):
            status, result = self.execute(clock)
        self.assertLess(time.monotonic() - began, 15)
        self.assertTrue(clock.hold_expired)
        self.assertEqual(result['scenarios'][0]['outcome'], 'timeout')
        self.assertEqual(result['cleanup']['outcome'], 'cleaned', result['cleanup'])

    def test_stop_before_worker_is_ready_still_confirms_cleanup(self):
        # Stop on the first wait-loop sleep, usually before the worker has
        # installed its TERM handler. Darwin then answers the group KILL with
        # EPERM (only a zombie leader is left). Give that answer on every host,
        # after delivering the KILL, so the outcome does not depend on how far
        # the worker got: cleanup must be proven by the empty-group probe.
        real_killpg = os.killpg
        def darwin_killpg(pgid, sig):
            if sig == drive.signal.SIGKILL:
                with contextlib.suppress(OSError):
                    real_killpg(pgid, sig)
                raise PermissionError(1, 'Operation not permitted')
            return real_killpg(pgid, sig)
        self.args.stop_file = self.root / 'stop-early'
        clock = DriverClock(on_sleep=lambda c: self.args.stop_file.touch())
        with patch.object(drive, 'IDS', ['U2-migration', 'U2-two-writers']), \
             patch.object(drive.os, 'killpg', darwin_killpg):
            status, result = self.execute(clock)
        self.assertEqual(status, 1)
        self.assertGreater(clock.sleeps, 0)  # the stop came while the first case was active
        self.assertTrue(all(s['outcome'] == 'not-run' and s['reason'] == 'caller-stop'
                            for s in result['scenarios']))
        self.assertEqual(result['cleanup']['outcome'], 'cleaned', result['cleanup'])

    def test_eperm_on_group_kill_with_live_member_stays_unconfirmed(self):
        # The EPERM path must prove the group empty; a surviving member is a failure.
        # Leader ends on TERM; its forked member ignores TERM and so survives it.
        # The member writes 'R' only after both handlers are installed (the
        # leader's before the fork), so the test never signals a half-ready group.
        child = ('import os, signal, time\n'
                 'signal.signal(signal.SIGTERM, lambda *_: os._exit(0))\n'
                 'if os.fork() == 0:\n'
                 '    signal.signal(signal.SIGTERM, signal.SIG_IGN)\n'
                 '    os.write(1, b"R")\n'
                 'time.sleep(30)\n')
        process = subprocess.Popen([sys.executable, '-c', child], start_new_session=True,
                                   stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        self.addCleanup(process.stdout.close)
        self.addCleanup(process.stdin.close)
        def kill_group():
            with contextlib.suppress(OSError):
                os.killpg(process.pid, drive.signal.SIGKILL)
            with contextlib.suppress(Exception):
                process.wait(timeout=3)
        self.addCleanup(kill_group)
        ready, _, _ = select.select([process.stdout], [], [], 10)
        self.assertTrue(ready and process.stdout.read(1) == b'R', 'group member not ready within 10s')
        real_killpg = os.killpg
        def darwin_killpg(pgid, sig):
            if sig == drive.signal.SIGKILL:
                raise PermissionError(1, 'Operation not permitted')
            return real_killpg(pgid, sig)
        with patch.object(drive.os, 'killpg', darwin_killpg), self.assertRaises(PermissionError):
            drive.terminate(process)
        self.assertIsNotNone(process.returncode)  # leader reaped; a member survived

    def test_cleanup_failure_keeps_original_results_and_durable_evidence(self):
        def finish(args, output, scratch, manifest, *rest):
            for s in manifest['scenarios']:
                s.update(outcome='pass', reason='observed')
            return []
        def fail_cleanup(path):
            before = json.loads((self.args.output / 'manifest.json').read_text())
            self.assertTrue(all(s['outcome'] == 'pass' for s in before['scenarios']))
            self.assertTrue((self.args.output / 'profile.json').exists())
            raise PermissionError('read-only cache')
        with patch.object(drive, 'run_scenarios', side_effect=finish), patch.object(drive.shutil, 'rmtree', side_effect=fail_cleanup):
            status, result = self.execute()
        self.assertEqual(status, 1)
        self.assertEqual(result['outcome'], 'pass')
        self.assertTrue(all(s['outcome'] == 'pass' for s in result['scenarios']))
        self.assertEqual(result['cleanup']['outcome'], 'failed')
        self.assertIsNone(result['earnedLevel'])
        self.assertEqual(json.loads((self.args.output / 'cleanup.json').read_text())['reasons'], ['scratch-removal-failed'])

    def test_preflight_failure_also_has_all_scenario_outcomes(self):
        self.args.binary = self.root / 'missing'
        status, result = self.execute()
        self.assertEqual(status, 1)
        self.assertEqual(result['outcome'], 'not-run')
        self.assertTrue(all(s['reason'] == 'preflight-or-harness-failed' for s in result['scenarios']))
        self.assertEqual(result['cleanup']['outcome'], 'cleaned', result['cleanup'])

    def test_annotated_release_tag_resolves_to_commit_not_tag_object(self):
        tag = io.BytesIO(json.dumps(dict(object=dict(type='tag', sha='a' * 40))).encode())
        commit = io.BytesIO(json.dumps(dict(object=dict(type='commit', sha='b' * 40))).encode())
        with patch.object(release.urllib.request, 'urlopen', side_effect=[tag, commit]):
            self.assertEqual(release.resolve_commit('v0.5.47'), 'b' * 40)
        with patch.object(release, 'resolve_commit', return_value='b' * 40):
            with self.assertRaisesRegex(ValueError, 'release-tag-commit-mismatch'):
                release.fetch('v0.5.47', 'a' * 40, self.root / 'must-not-exist')
        self.assertFalse((self.root / 'must-not-exist').exists())

    def test_release_checksum_and_executable_bytes_are_both_checked(self):
        asset = release.asset_name()
        data = b'ordinary-release-test-bytes'
        stream = io.BytesIO()
        with tarfile.open(fileobj=stream, mode='w:gz') as archive:
            item = tarfile.TarInfo('modelplan')
            item.size = len(data)
            archive.addfile(item, io.BytesIO(data))
        packed = stream.getvalue()
        (self.root / asset).write_bytes(packed)
        (self.root / 'modelplan').write_bytes(data)
        (self.root / 'checksums.txt').write_text(release.sha(packed) + '  ' + asset + '\n')
        record = dict(tag='v0.5.47', commit='b' * 40, asset=asset,
                      archiveSHA256=release.sha(packed), binarySHA256=release.sha(data))
        path = self.root / 'release.json'
        path.write_text(json.dumps(record))
        _, identity = release.verify(path)
        self.assertEqual(identity['binarySHA256'], release.sha(data))
        (self.root / 'modelplan').write_bytes(b'source-build-substitution')
        with self.assertRaisesRegex(ValueError, 'release-executable-mismatch'):
            release.verify(path)
        (self.root / 'modelplan').write_bytes(data)
        (self.root / asset).write_bytes(packed + b'modified')
        with self.assertRaisesRegex(ValueError, 'release-checksum-mismatch'):
            release.verify(path)


    # WP2: released writers are fetched once per (tag, commit, platform) and a refused API read says which limit it was.
    def release_files(self):
        asset = release.asset_name()
        stream = io.BytesIO()
        with tarfile.open(fileobj=stream, mode='w:gz') as archive:
            item = tarfile.TarInfo('modelplan')
            item.size = 5
            archive.addfile(item, io.BytesIO(b'bytes'))
        packed = stream.getvalue()
        return asset, packed, (release.sha(packed) + '  ' + asset + '\n').encode()

    def pin_release_checksums(self, checksums, *commits):
        pins = patch.dict(release.CHECKSUMS_PINS, {('v0.5.47', commit): release.sha(checksums) for commit in commits})
        pins.start()
        self.addCleanup(pins.stop)

    def test_released_writers_are_cached_per_tag_commit_and_platform(self):
        asset, packed, checksums = self.release_files()
        self.pin_release_checksums(checksums, 'b' * 40, 'c' * 40)
        cache = self.root / 'cache'
        with patch.object(release, 'resolve_commit', return_value='b' * 40), \
                patch.object(release, 'download', side_effect=lambda tag, name, limit: checksums if name == 'checksums.txt' else packed) as get:
            self.assertEqual(release.fetch('v0.5.47', 'b' * 40, self.root / 'one', cache), 'fetched')
            self.assertEqual(get.call_count, 2)
        entry = cache / ('v0.5.47-' + 'b' * 40 + '-' + asset)
        self.assertTrue((entry / asset).is_file() and (entry / 'checksums.txt').is_file())
        with patch.object(release, 'resolve_commit') as resolve, patch.object(release, 'download') as get:
            self.assertEqual(release.fetch('v0.5.47', 'b' * 40, self.root / 'two', cache), 'cache-hit')
            resolve.assert_not_called()
            get.assert_not_called()
        self.assertEqual((self.root / 'two' / 'modelplan').read_bytes(), b'bytes')
        # another commit for the same tag is a different key
        with patch.object(release, 'resolve_commit', return_value='c' * 40), \
                patch.object(release, 'download', side_effect=lambda tag, name, limit: checksums if name == 'checksums.txt' else packed) as get:
            self.assertEqual(release.fetch('v0.5.47', 'c' * 40, self.root / 'three', cache), 'fetched')
            self.assertEqual(get.call_count, 2)

    def test_corrupt_cache_entry_is_dropped_and_refetched(self):
        asset, packed, checksums = self.release_files()
        self.pin_release_checksums(checksums, 'b' * 40)
        cache = self.root / 'cache'
        entry = cache / ('v0.5.47-' + 'b' * 40 + '-' + asset)
        entry.mkdir(parents=True)
        (entry / asset).write_bytes(packed + b'tampered')
        (entry / 'checksums.txt').write_bytes(checksums)
        with patch.object(release, 'resolve_commit', return_value='b' * 40), \
                patch.object(release, 'download', side_effect=lambda tag, name, limit: checksums if name == 'checksums.txt' else packed) as get:
            self.assertEqual(release.fetch('v0.5.47', 'b' * 40, self.root / 'one', cache), 'fetched')
            self.assertEqual(get.call_count, 2)
        self.assertEqual((entry / asset).read_bytes(), packed)

    def test_cache_with_replaced_archive_and_checksums_is_rejected(self):
        asset, packed, checksums = self.release_files()
        self.pin_release_checksums(checksums, 'b' * 40)
        cache = self.root / 'cache'
        entry = cache / ('v0.5.47-' + 'b' * 40 + '-' + asset)
        entry.mkdir(parents=True)
        stream = io.BytesIO()
        with tarfile.open(fileobj=stream, mode='w:gz') as archive:
            item = tarfile.TarInfo('modelplan')
            item.size = 4
            archive.addfile(item, io.BytesIO(b'evil'))
        fake = stream.getvalue()
        (entry / asset).write_bytes(fake)
        (entry / 'checksums.txt').write_bytes((release.sha(fake) + '  ' + asset + '\n').encode())  # consistent with the archive
        with patch.object(release, 'resolve_commit', return_value='b' * 40), \
                patch.object(release, 'download', side_effect=lambda tag, name, limit: checksums if name == 'checksums.txt' else packed):
            self.assertEqual(release.fetch('v0.5.47', 'b' * 40, self.root / 'one', cache), 'fetched')
        self.assertEqual((self.root / 'one' / 'modelplan').read_bytes(), b'bytes')  # never the cached bytes

    def test_cache_cannot_supply_replacement_bytes_after_a_tag_moves(self):
        asset, packed, checksums = self.release_files()
        cache = self.root / 'cache'
        for expected in ('b' * 40, 'f830589cc613daf16267c692b735c3a240ec4d2e'):
            with self.subTest(expected=expected):
                entry = cache / f'v0.5.47-{expected}-{asset}'
                entry.mkdir(parents=True)
                (entry / asset).write_bytes(packed)
                (entry / 'checksums.txt').write_bytes(checksums)
                output = self.root / f'moved-tag-{expected}'
                with patch.object(release, 'resolve_commit', return_value='c' * 40), \
                        patch.object(release, 'download', return_value=checksums):
                    with self.assertRaisesRegex(ValueError, 'release-tag-commit-mismatch'):
                        release.fetch('v0.5.47', expected, output, cache)
                self.assertFalse(output.exists())

    def test_invalid_rate_limit_header_values_are_omitted(self):
        headers = {'X-RateLimit-Remaining': 'unknown', 'X-RateLimit-Used': '-2',
                   'X-RateLimit-Limit': '7 units', 'X-RateLimit-Reset': 'later',
                   'X-RateLimit-Resource': 'other', 'Retry-After': '3.5'}
        self.assertEqual(release.diag.note(headers, status=429), 'HTTP 429')
        valid = {'X-RateLimit-Remaining': '0', 'X-RateLimit-Used': '48',
                 'X-RateLimit-Limit': '60', 'X-RateLimit-Reset': '1797409000',
                 'X-RateLimit-Resource': 'core', 'Retry-After': '5'}
        self.assertEqual(release.diag.note(valid, status=429),
                         'HTTP 429 x-ratelimit-remaining=0 x-ratelimit-used=48 x-ratelimit-limit=60 '
                         'x-ratelimit-resource=core x-ratelimit-reset=1797409000 retry-after=5')

    def test_refused_github_read_records_rate_limit_headers(self):
        headers = {'X-RateLimit-Remaining': '0', 'X-RateLimit-Resource': 'core', 'Retry-After': '60', 'Set-Cookie': 'secret'}
        error = release.urllib.error.HTTPError('https://api.github.com/x', 403, 'Forbidden', headers,
                                               io.BytesIO(b'{"message":"API rate limit exceeded"}'))
        with patch.object(release.urllib.request, 'urlopen', side_effect=error):
            with self.assertRaises(ValueError) as caught:
                release.resolve_commit('v0.5.47')
        text = str(caught.exception)
        for part in ('github-api-http-error', 'HTTP 403', 'x-ratelimit-remaining=0', 'x-ratelimit-resource=core', 'retry-after=60',
                     'category=primary-rate-limit'):
            self.assertIn(part, text)
        self.assertNotIn('API rate limit exceeded', text)
        self.assertNotIn('secret', text)
        download = release.urllib.error.HTTPError('https://github.com/x', 429, 'Too Many', {'Retry-After': '5'}, io.BytesIO(b''))
        with patch.object(release.urllib.request, 'urlopen', side_effect=download):
            with self.assertRaisesRegex(ValueError, 'release-download-http-error: HTTP 429 retry-after=5'):
                release.download('v0.5.47', 'checksums.txt', 65536)

    # #4275: a broken connection or a server error is asked again, a refusal never.
    def ask_with(self, *answers):
        pause = patch.object(release, 'pause')
        opened = patch.object(release.urllib.request, 'urlopen', side_effect=list(answers))
        self.addCleanup(patch.stopall)
        return opened.start(), pause.start()

    def http_error(self, code):
        return release.urllib.error.HTTPError('https://example.invalid/x', code, 'status', {}, io.BytesIO(b''))

    def commit_answer(self):
        return io.BytesIO(json.dumps(dict(object=dict(type='commit', sha='b' * 40))).encode())

    def test_dropped_connection_is_asked_again_until_answered(self):
        drops = (release.http.client.RemoteDisconnected('closed'), release.urllib.error.URLError('reset'))
        opened, pause = self.ask_with(*drops, self.commit_answer())
        self.assertEqual(release.resolve_commit('v0.5.47'), 'b' * 40)
        self.assertEqual(opened.call_count, 3)
        self.assertEqual([call.args[0] for call in pause.call_args_list], [2, 6])

    def test_server_error_is_asked_again(self):
        for code in (500, 502, 503, 504):
            with self.subTest(code=code):
                opened, _ = self.ask_with(self.http_error(code), io.BytesIO(b'data'))
                self.assertEqual(release.download('v0.5.47', 'checksums.txt', 65536), b'data')
                self.assertEqual(opened.call_count, 2)
                patch.stopall()

    def test_body_cut_short_is_asked_again(self):
        cut = io.BytesIO(b'da')
        cut.length = 2  # http.client leaves the unread Content-Length here when the peer closes early
        for first in (cut, release.http.client.IncompleteRead(b'da', 2), TimeoutError('timed out')):
            with self.subTest(first=type(first).__name__):
                opened, _ = self.ask_with(first, io.BytesIO(b'data'))
                self.assertEqual(release.download('v0.5.47', 'checksums.txt', 65536), b'data')
                self.assertEqual(opened.call_count, 2)
                patch.stopall()

    def test_third_failure_is_final_and_says_how_often_it_was_asked(self):
        drop = release.http.client.RemoteDisconnected('Remote end closed connection without response')
        opened, _ = self.ask_with(drop, drop, drop)
        with self.assertRaisesRegex(ValueError, r'github-api-connection-error: .*without response \(asked 3 times\)'):
            release.resolve_commit('v0.5.47')
        self.assertEqual(opened.call_count, 3)
        patch.stopall()
        opened, _ = self.ask_with(*[self.http_error(503) for _ in range(3)])
        with self.assertRaisesRegex(ValueError, r'release-download-http-error: HTTP 503 \(asked 3 times\)'):
            release.download('v0.5.47', 'checksums.txt', 65536)
        self.assertEqual(opened.call_count, 3)

    def test_refusal_and_size_limit_are_asked_once(self):
        opened, pause = self.ask_with(self.http_error(404))
        with self.assertRaisesRegex(ValueError, r'github-api-http-error: HTTP 404.* \(asked 1 time\)'):
            release.resolve_commit('v0.5.47')
        self.assertEqual(opened.call_count, 1)
        patch.stopall()
        opened, pause = self.ask_with(io.BytesIO(b'too large'))
        with self.assertRaisesRegex(ValueError, 'release-download-bound'):
            release.download('v0.5.47', 'checksums.txt', 4)
        self.assertEqual(opened.call_count, 1)
        pause.assert_not_called()


if __name__ == '__main__':
    unittest.main()
