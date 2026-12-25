# SPDX-License-Identifier: MIT
import copy
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
REPO = ROOT.parent.parent
sys.path.insert(0, str(ROOT))
from engine_process import EngineProcess, EngineFailure, EngineTimeout, build_binary
from engine_runner import await_pending, plain_smoke, verify_baseline, zero_rows, empty_states, backpressure, admission, evaluate_admission, shared_state, null_selectors, fresh_rows, _wait_scheduler_capture
from engine_build import build_tools
from shape_home import build_home
from contracts import load_json, encoded, write_private
import run as engine_cli


class ScriptedEngine(EngineProcess):
    """Replays frames through the real read and validation path, one per request."""

    def __init__(self, home, frames):
        super().__init__('/synthetic/not-launched', home, 's')
        self.frames = list(frames)

    def send(self, id, method, params):
        frame = self.frames.pop(0)
        if frame is not None:
            self.buffer.extend(json.dumps({**frame, 'id': id}).encode() + b'\n')

    def _bytes_ready(self, timeout):
        raise EngineTimeout('output-deadline')


def rows_frame(state='pending', generation=5, sequence=2, session='s', **extra):
    data = {'sequence': sequence, 'projection': {'rows': [], 'rowsSummary': {'state': state}, **extra}}
    return {'jsonrpc': '2.0', 'result': {'sessionId': session, 'storeEpoch': 'e', 'consentGeneration': generation, 'data': data}}


class PendingRetryTests(unittest.TestCase):
    def engine(self, frames):
        home = tempfile.TemporaryDirectory()
        self.addCleanup(home.cleanup)
        engine = ScriptedEngine(home.name, frames)
        engine.epoch, engine.floor = 'e', 5
        return engine

    def test_a_rejected_frame_ends_the_scenario(self):
        for code, frame in (('wrong-session', rows_frame(session='other')),
                            ('private-value-below-floor', rows_frame(generation=4)),
                            ('unexpected-token-field', rows_frame(accessToken='synthetic'))):
            with self.subTest(code=code):
                engine = self.engine([frame, rows_frame()])
                with self.assertRaises(EngineFailure) as caught:
                    await_pending(engine, {'rowsSummary': {'state': 'ok'}}, 2)
                self.assertEqual(str(caught.exception), code)

    def test_no_answer_yet_may_recover(self):
        busy = {'jsonrpc': '2.0', 'error': {'code': -32013, 'message': 'changed', 'data': {'sessionId': 's'}}}
        for first in (busy, None):
            with self.subTest(first=first):
                engine = self.engine([first, rows_frame()])
                projection = await_pending(engine, {'rowsSummary': {'state': 'ok'}}, 5)
                self.assertEqual(projection['rowsSummary']['state'], 'pending')



class FailureEvidenceTests(unittest.TestCase):
    def run_with_setup_failure(self, output, **patches):
        with (mock.patch.multiple(engine_cli, **patches),
              mock.patch.object(engine_cli, 'dirty_paths', return_value=[]),
              mock.patch('candidate.dirty_paths', return_value=[])):
            summary = engine_cli.run(output, ['U14-protocol-smoke'])
        self.assertEqual(summary['checks']['runner-setup'], 'fail')
        evidence = (output / 'reports/runner-setup.json').read_bytes()
        manifest = load_json(output / 'bundle/manifest.json')
        check = next(check for check in manifest['checks'] if check['id'] == 'runner-setup')
        self.assertEqual(check['outcome'], 'fail')
        self.assertEqual((output / 'bundle' / check['evidence'][0]['ref']).read_bytes(), evidence)
        self.assertNotIn(b'private-canary', evidence)
        report = json.loads(evidence)
        self.assertLessEqual(len(report['lastEngineMessages']), 5)
        return report, manifest

    def test_malformed_initialize_reply_keeps_safe_setup_evidence(self):
        with tempfile.TemporaryDirectory() as directory:
            binary = Path(directory) / 'synthetic-engine'
            binary.write_text(f'#!{sys.executable}\n' + '''
import json
request = json.loads(input())
envelope = dict(sessionId=request['params']['sessionId'], storeEpoch='private-canary',
                consentGeneration=0, data={})
print(json.dumps(dict(jsonrpc='2.0', id=1, result=envelope)))
print(json.dumps(dict(jsonrpc='2.0', method='engine/health', params=envelope)))
''')
            binary.chmod(0o700)
            report, _ = self.run_with_setup_failure(Path(directory) / 'run', build_tools=mock.Mock(
                return_value={'plain': binary, 'metadata': {}}))
        self.assertEqual(report['operation'], 'initialize')
        self.assertEqual(report['expected'], 'initialize capabilities array')
        self.assertEqual(report['received'], 'missing or invalid capabilities')
        self.assertEqual(report['lastEngineMessages'], [
            {'kind': 'result', 'id': 1}, {'kind': 'notification', 'method': 'engine/health'}])

    def test_setup_exceptions_keep_safe_evidence(self):
        cases = (('build_home', AssertionError, 'build-home', False),
                 ('build_tools', RuntimeError, 'build-tools', True),
                 ('verify_baseline', AssertionError, 'verify-baseline', True),
                 ('schema_check', TypeError, 'wire-schema-check', True))
        with tempfile.TemporaryDirectory() as directory:
            for stage, error, operation, has_baseline in cases:
                with self.subTest(stage=stage):
                    patches = {'build_tools': mock.Mock(return_value={'plain': 'fixture',
                               'validator': 'validator', 'metadata': {}}),
                               'plain_smoke': mock.Mock(return_value={'wireMessages': []})}
                    patches[stage] = mock.Mock(side_effect=error('private-canary'))
                    report, manifest = self.run_with_setup_failure(Path(directory) / stage, **patches)
                    self.assertEqual(report['operation'], operation)
                    self.assertEqual(report['errorCode'], error.__name__)
                    self.assertEqual(report['expected'], 'operation completes')
                    self.assertEqual(report['received'], 'operation failed')
                    self.assertEqual(report['lastEngineMessages'], [])
                    self.assertEqual(manifest['shapeBaseline'] is not None, has_baseline)
                    self.assertEqual(manifest['artifacts']['helper']['state'], 'unsupported')

    def test_message_bound_records_only_safe_recent_frame_fields(self):
        with tempfile.TemporaryDirectory() as home:
            frame = rows_frame(state='/private/path', access='synthetic-account-and-token')
            engine = ScriptedEngine(home, [frame] * 7)
            with engine_cli.EngineDiagnostics() as trace:
                for _ in range(6):
                    engine.request('rows/subscribe')
                engine.messages = [None] * 256
                with self.assertRaisesRegex(EngineFailure, 'message-bound') as caught:
                    engine.request('rows/subscribe')
            report = trace.failure(caught.exception)
        self.assertEqual(report['outcome'], 'fail')
        self.assertEqual(report['errorCode'], 'message-bound')
        self.assertEqual((report['expected'], report['received']), (256, 257))
        self.assertEqual(report['operation'], 'rows/subscribe')
        self.assertEqual(len(report['lastEngineMessages']), 5)
        self.assertEqual(report['lastEngineMessages'][-1],
                         {'kind': 'result', 'id': 8, 'sequence': 2, 'rowsState': 'unknown'})
        self.assertNotIn('/private/path', json.dumps(report))
        self.assertNotIn('synthetic-account-and-token', json.dumps(report))

    def test_timeout_records_the_request_and_recent_messages(self):
        with tempfile.TemporaryDirectory() as home:
            engine = ScriptedEngine(home, [rows_frame(), None])
            with engine_cli.EngineDiagnostics() as trace:
                engine.request('rows/subscribe')
                with self.assertRaises(EngineTimeout) as caught:
                    engine.request('diagnostics/get')
            report = trace.failure(caught.exception)
        self.assertEqual(report['outcome'], 'timeout')
        self.assertEqual(report['errorCode'], 'output-deadline')
        self.assertEqual(report['expected'], 'matching reply')
        self.assertEqual(report['received'], 'no matching reply')
        self.assertEqual(report['operation'], 'diagnostics/get')
        self.assertEqual(report['lastEngineMessages'][-1]['rowsState'], 'pending')
    def test_empty_state_assertion_records_expected_and_received_states(self):
        projection = {'rowsSummary': {'state': 'no_consent'}}
        with (tempfile.TemporaryDirectory() as home,
              mock.patch('engine_runner.EngineProcess'),
              mock.patch('engine_runner.fixture_hello'),
              mock.patch('engine_runner.fresh_rows', return_value=projection)):
            with engine_cli.EngineDiagnostics() as trace:
                with self.assertRaisesRegex(EngineFailure, 'wrong-empty-summary-readers_off') as caught:
                    empty_states('plain', home, 'fixture')
            report = trace.failure(caught.exception)
        self.assertEqual(report['case'], 'readers_off')
        self.assertEqual(report['expected'], 'readers_off')
        self.assertEqual(report['received'], 'no_consent')


def valid_admission_observation():
    pins = {
        'gemini': [('cloudcode-pa.googleapis.com', '/v1internal:loadCodeAssist'),
                   ('cloudcode-pa.googleapis.com', '/v1internal:retrieveUserQuota')],
        'cursor': [('cursor.com', '/api/dashboard/get-plan-info'),
                   ('api2.cursor.sh', '/aiserver.v1.DashboardService/GetCurrentPeriodUsage')],
    }
    post_scopes = {}
    for tool, requests in pins.items():
        cases = {}
        for status in ('404', '401', '403'):
            deadline = {'scope': tool + '.account_usage.saved_login', 'disabledReason': 'cooldown',
                        'at': '2100-01-01T00:00:00Z'}
            cases[status] = {'calls': 2, 'readingAvailable': True,
                'requests': [{'event': tool + '-post', 'method': 'POST', 'host': host, 'path': path,
                              'status': 200, 'bodyMatched': True, 'headersMatched': True, 'credentialMatched': True}
                             for host, path in requests],
                'beforeCli': dict(deadline), 'afterCli': dict(deadline),
                'nextAttemptAt': '2100-01-01T00:00:00Z',
                'budgetBeforeSha256': 'a' * 64, 'budgetAfterSha256': 'a' * 64}
        post_scopes[tool] = {'calls': 6, 'initialState': 'unset', 'defaultCheck': False,
                            'grantable': True, 'beforeConsentCalls': 0, 'syntheticLoginPresent': True, 'cases': cases}
    return {
        'sharedSyntheticHome': True, 'unexpectedCalls': 0,
        'postScopes': post_scopes,
        'localHistory': {p: {'before': 2, 'after': 2, 'beforeSha256': 'a' * 64, 'afterSha256': 'a' * 64}
                         for p in ('gemini', 'cursor')},
        'legacyControl': {'calls': 2, 'statuses': [404, 200], 'readingAvailable': True},
        'minimax': {status: {'calls': 1, 'statuses': [int(status)], 'legacyReplyAvailable': True,
                             'legacyCalls': 0, 'budgetBeforeSha256': 'b' * 64, 'budgetAfterSha256': 'b' * 64}
                    for status in ('401', '403')},
        'sharedRefreshBudget': {status: {
            'beforeCli': {'scope': 'minimax.account_usage.api_key', 'disabledReason': 'cooldown',
                          'at': '2100-01-01T00:00:00Z'},
            'afterCli': {'scope': 'minimax.account_usage.api_key', 'disabledReason': 'cooldown',
                         'at': '2100-01-01T00:00:00Z'},
            'attemptAt': '2099-12-31T23:55:00Z', 'serverUntil': None,
            'nextAttemptAt': '2100-01-01T00:05:00Z' if status == '404' else '2100-01-01T00:25:00Z',
            'requestsBefore': 2, 'requestsAfter': 2,
            'budgetBeforeSha256': 'b' * 64, 'budgetAfterSha256': 'b' * 64}
            for status in ('404', '401', '403')},
    }


class RealBinaryTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.work = tempfile.TemporaryDirectory(prefix='u14-real-binary-')
        cls.addClassCleanup(cls.work.cleanup)
        cls.tools = build_tools(REPO, Path(cls.work.name))
        cls.binary = cls.tools['plain']

    def setUp(self):
        self.work = tempfile.TemporaryDirectory(prefix='u14-runner-test-')
        self.addCleanup(self.work.cleanup)
        self.home = Path(self.work.name) / 'home'
        self.baseline = build_home(load_json(ROOT / 'examples/synthetic-shape.json'), self.home)

    def test_admission_build_uses_the_unchanged_production_constructor(self):
        self.assertIn('providers', self.tools)
        metadata = self.tools['metadata']['binaries']['providers']
        self.assertFalse(metadata['constructorChanged'])
        self.assertFalse(metadata['linksHistoryFixture'])
        replacements = {entry['path'] for entry in metadata['overlay']['replacements']}
        self.assertEqual(replacements, {'cli/internal/quota/quota_native.go',
                                       'cli/internal/quota/u14_http_provider.go'})

    def test_admission_reads_cursor_and_qualifies_the_shared_refresh_budget(self):
        result = admission(self.tools['providers'], self.home,
                           load_json(ROOT / 'examples/admission-plan.json'))
        self.assertEqual(result['outcome'], 'pass')
        cursor = result['subscenarios']['U2a-local-history-cursor']
        self.assertEqual(cursor['outcome'], 'pass')
        self.assertEqual((cursor['before'], cursor['after']), (2, 2))
        self.assertEqual(cursor['beforeSha256'], cursor['afterSha256'])
        budget = result['subscenarios']['U3b-refresh-shared-budget']
        self.assertEqual(budget['outcome'], 'pass')
        self.assertEqual(set(budget['cases']), {'404', '401', '403'})
        for case in result['observations']['cases']:
            self.assertEqual(case['localHistory']['cursor']['beforeTokens'], 25)
            self.assertEqual(case['localHistory']['cursor']['afterTokens'], 25)

    def test_plain_app_server_smoke_uses_production_shared_constructor(self):
        report = plain_smoke(self.binary, self.home)
        self.assertEqual(report['outcome'], 'pass')
        self.assertEqual(report['emptyState'], 'pending')  # G3-38: tools being read, not no readings
        self.assertTrue({'claude', 'codex', 'gemini'} <= set(report['rowIds']))
        self.assertTrue({'consent', 'history', 'refresh', 'publication'} <= set(report['capabilities']))
        verify_baseline(self.home, self.baseline, mutable=('.config/modelplan/consent.json',))

    def test_registered_handler_rejects_null_selectors_before_admission_or_read(self):
        result = null_selectors(self.tools['fixture'], self.home)
        self.assertEqual(result['outcome'], 'pass')
        self.assertEqual(result['admissionCallsAfter'], result['admissionCallsBefore'])
        self.assertEqual(result['providerCallsAfter'], result['providerCallsBefore'])

    def test_null_selector_regression_detects_a_removed_production_guard(self):
        # A temporary fault overlay removes only the producer's null guard.
        # It proves this regression reaches the registered executable handler.
        source = REPO / 'cli/internal/appserver/queries/history.go'
        original = source.read_text()
        start = original.index('\t// Optional string fields distinguish omission')
        end = original.index('\n\tswitch p.Kind', start)
        temporary = Path(self.work.name)
        weakened = temporary / 'history_without_null_guard.go'
        write_private(weakened, (original[:start] + original[end:]).encode())
        overlay = load_json(Path(type(self).work.name) / 'fixture-overlay.json')
        overlay['Replace'][str(source)] = str(weakened)
        overlay_path = temporary / 'negative-null-overlay.json'
        write_private(overlay_path, encoded(overlay))
        binary = temporary / 'modelplan-without-null-guard'
        build_binary(REPO, binary, overlay_path)
        with self.assertRaisesRegex(EngineFailure, 'null-selector-not-invalid-params'):
            null_selectors(binary, self.home)

    def test_unknown_history_model_variants_keep_real_binary_rows(self):
        for mode in ('omitted', 'null', 'reported', 'corrupt'):
            with self.subTest(mode=mode):
                result = zero_rows(self.tools['fixture'], self.home, mode)
                self.assertEqual(result['outcome'], 'pass')
                self.assertTrue({'claude', 'codex', 'gemini'} <= set(result['rowIds']))
                self.assertGreater(result['recordedProviderCalls'], 0)
                self.assertEqual(result['historyUnavailable'], mode == 'corrupt')

    def test_engine_empty_states_remain_distinct(self):
        result = empty_states(self.binary, self.home, self.tools['fixture'])
        self.assertEqual(result['outcome'], 'pass')
        self.assertEqual(set(result['states']), {'readers_off', 'pending', 'no_consent', 'empty'})
        self.assertEqual({case['state']: case['binaryRole'] for case in result['cases']},
                         {'readers_off': 'plain', 'pending': 'fixture', 'no_consent': 'plain', 'empty': 'plain'})

    def test_backpressure_exits_at_real_timeout_and_replays_receipt(self):
        result = backpressure(self.tools['fixture'], self.home)
        self.assertEqual(result['outcome'], 'pass')
        self.assertEqual(result['completedQueries'], 2)
        self.assertTrue(result['revokeCommitted'])
        self.assertTrue(result['receiptReplayed'])
        self.assertTrue(result['inflightPrivateFrameCut'])
        self.assertGreaterEqual(result['elapsedSeconds'], 9)
        self.assertLess(result['elapsedSeconds'], 13)

    def test_admission_rejects_a_disabled_real_cursor_producer(self):
        # Retain constructor/HTTP guard, but remove only Cursor's decoder.
        source = REPO / 'cli/internal/localusage/cursor_history.go'
        disabled = Path(self.work.name) / 'cursor_disabled.go'
        write_private(disabled, b'package localusage\nfunc decodeCursorCounts(b []byte) ([]historyDatum, error) { return nil, nil }\n')
        overlay = load_json(Path(type(self).work.name) / 'providers-overlay.json')
        overlay['Replace'][str(source)] = str(disabled)
        overlay_path = Path(self.work.name) / 'cursor-disabled-overlay.json'
        write_private(overlay_path, encoded(overlay))
        binary = Path(self.work.name) / 'modelplan-without-cursor-history'
        build_binary(REPO, binary, overlay_path)
        with self.assertRaisesRegex(EngineFailure, 'local-history-not-readable|cursor-history-seed-not-readable'):
            admission(binary, self.home, load_json(ROOT / 'examples/admission-plan.json'))

    def test_external_revoke_reset_cursor_and_off_tightening(self):
        result = shared_state(self.tools['fixture'], self.home)
        self.assertEqual(result['outcome'], 'pass')
        self.assertTrue(result['externalCLIRevoke'])
        self.assertTrue(result['resetAcrossEpochs'])
        self.assertTrue(result['queryCapAndCancellation'])

    def test_admission_acceptance_rejects_each_forbidden_event(self):
        observation = valid_admission_observation()
        self.assertEqual(evaluate_admission(observation)['outcome'], 'pass')
        for mutate in [lambda x: x['postScopes']['gemini'].update(calls=1),
                       lambda x: x['postScopes']['cursor'].update(defaultCheck=True),
                       lambda x: x['postScopes']['gemini'].update(initialState='allowed'),
                       lambda x: x['postScopes']['gemini'].update(grantable=False),
                       lambda x: x['postScopes']['gemini'].update(beforeConsentCalls=1),
                       lambda x: x.update(unexpectedCalls=1),
                       lambda x: x['localHistory']['gemini'].update(after=0),
                       lambda x: x['localHistory']['cursor'].update(before=0, after=0),
                       lambda x: x['localHistory']['cursor'].update(outcome='unsupported'),
                       lambda x: x['minimax']['401'].update(calls=2),
                       lambda x: x['minimax']['403'].update(legacyCalls=1),
                       lambda x: x.update(sharedSyntheticHome=False)]:
            invalid = copy.deepcopy(observation)
            mutate(invalid)
            with self.assertRaises(EngineFailure):
                evaluate_admission(invalid)

    def test_post_evaluator_rejects_unpinned_bodies_routes_calls_and_budget_changes(self):
        mutations = [lambda c: c['requests'][0].update(method='GET'),
                     lambda c: c['requests'][0].update(host='unreviewed.invalid'),
                     lambda c: c['requests'][0].update(path='/generation'),
                     lambda c: c['requests'][0].update(bodyMatched=False),
                     lambda c: c['requests'][0].update(headersMatched=False),
                     lambda c: c['requests'][0].update(credentialMatched=False),
                     lambda c: c['requests'][0].update(event='unlisted-provider-request'),
                     lambda c: c['requests'][0].update(status=401),
                     lambda c: c.update(calls=3),
                     lambda c: c.update(readingAvailable=False),
                     lambda c: c['afterCli'].update(at='2099-01-01T00:00:00Z'),
                     lambda c: c.update(budgetAfterSha256='b' * 64)]
        for tool in ('gemini', 'cursor'):
            for mutate in mutations:
                observation = valid_admission_observation()
                mutate(observation['postScopes'][tool]['cases']['404'])
                with self.subTest(tool=tool, mutation=mutate), self.assertRaises(EngineFailure):
                    evaluate_admission(observation)

    def test_post_recorder_rejects_bad_body_even_when_production_guard_is_removed(self):
        # Fail the independent recorder if a producer and its guard both regress.
        source = REPO / 'cli/internal/quota/gemini.go'
        original = source.read_text()
        self.assertEqual(original.count('"mode": "HEALTH_CHECK"'), 1)
        bad = Path(self.work.name) / 'gemini_bad_body.go'
        write_private(bad, original.replace('"mode": "HEALTH_CHECK"', '"mode": "ONBOARD"').encode())
        client = Path(self.work.name) / 'unguarded_client.go'
        write_private(client, b'package quota\nimport "net/http"\nvar accountReadClient = func(_ string,c *http.Client)*http.Client{return c}\n')
        overlay = load_json(Path(type(self).work.name) / 'providers-overlay.json')
        overlay['Replace'][str(source)] = str(bad)
        overlay['Replace'][str(REPO / 'cli/internal/quota/reader_client.go')] = str(client)
        overlay_path = Path(self.work.name) / 'bad-post-overlay.json'
        write_private(overlay_path, encoded(overlay))
        binary = Path(self.work.name) / 'modelplan-bad-post'
        build_binary(REPO, binary, overlay_path)
        with self.assertRaisesRegex(EngineFailure, 'gemini-post-capture-not-committed'):
            admission(binary, self.home, load_json(ROOT / 'examples/admission-plan.json'))
        events = (self.home / '404/.u14-http-events.jsonl').read_text().splitlines()
        import json
        requests = [json.loads(line) for line in events]
        self.assertTrue(any(r['provider'] == 'gemini' and r['event'] == 'unlisted-provider-request'
                            and not r['bodyMatched'] for r in requests))

    def test_history_preservation_rejects_changed_values_with_the_same_row_count(self):
        for tool in ('gemini', 'cursor'):
            observation = valid_admission_observation()
            observation['localHistory'][tool]['afterSha256'] = 'b' * 64
            with self.subTest(tool=tool), self.assertRaises(EngineFailure):
                evaluate_admission(observation)

    def test_shared_budget_rejects_lost_deadline_retries_and_changed_store(self):
        for mutate in [lambda b: b['afterCli'].update(at='2099-01-01T00:00:00Z'),
                       lambda b: b['afterCli'].pop('disabledReason'),
                       lambda b: b.update(requestsAfter=3),
                       lambda b: b.update(budgetAfterSha256='c' * 64),
                       lambda b: b.update(nextAttemptAt='2101-01-01T00:00:00Z'),
                       lambda b: b.update(nextAttemptAt='2100-01-01T00:00:00Z')]:
            for status in ('404', '401', '403'):
                observation = valid_admission_observation()
                mutate(observation['sharedRefreshBudget'][status])
                with self.subTest(status=status), self.assertRaises(EngineFailure):
                    evaluate_admission(observation)

    def test_requested_refresh_waits_exactly_for_the_floor_or_retry_after(self):
        # #3219: a manual refresh waits only for the five-minute floor or Retry-After.
        for at, server, code in [
                ('2099-12-31T23:59:59Z', None, 'shared-budget-deadline-bypassed'),
                ('2100-01-01T00:25:00Z', None, 'shared-budget-requested-refresh-held'),
                ('2100-01-01T00:00:00Z', '2100-01-01T00:10:00Z', 'shared-budget-deadline-bypassed'),
                ('2100-01-01T00:10:00Z', '2100-01-01T00:10:00Z', None),
                ('2100-01-01T00:00:00Z', '2099-12-31T23:56:00Z', None)]:
            observation = valid_admission_observation()
            budget = observation['sharedRefreshBudget']['401']
            budget['serverUntil'] = server
            budget['beforeCli']['at'] = budget['afterCli']['at'] = at
            with self.subTest(at=at, server=server):
                if code is None:
                    self.assertEqual(evaluate_admission(observation)['outcome'], 'pass')
                else:
                    with self.assertRaisesRegex(EngineFailure, code):
                        evaluate_admission(observation)

    def test_invalid_run_selection_and_in_checkout_output_are_rejected_before_creation(self):
        output = Path(self.work.name) / 'rejected'
        with self.assertRaises(EngineFailure):
            engine_cli.run(output, ['invented-scenario'])
        self.assertFalse(output.exists())
        with self.assertRaises(EngineFailure):
            engine_cli.run(REPO / 'u14-uncreated-output', ['U3-backpressure'])
        self.assertFalse((REPO / 'u14-uncreated-output').exists())

    def test_git_ignored_worktree_scratch_is_allowed_before_clean_source_check(self):
        output = REPO / '.tmp/uncreated-output-probe'
        with mock.patch.object(engine_cli, 'git', return_value='dirty'):
            with self.assertRaisesRegex(EngineFailure, 'source-must-be-clean-and-committed'):
                engine_cli.run(output, ['U3-backpressure'])
        self.assertFalse(output.exists())

    def test_baseline_tampering_is_rejected(self):
        (self.home / '.claude/.credentials.json').write_text('synthetic tamper')
        with self.assertRaises(EngineFailure):
            verify_baseline(self.home, self.baseline)

    def test_allowlisted_child_environment_ignores_parent_keys_and_real_home(self):
        prior = os.environ.get('U14_SECRET_CANARY')
        os.environ['U14_SECRET_CANARY'] = 'must-not-be-forwarded'
        try:
            with EngineProcess(self.binary, self.home, 'u14-environment') as engine:
                self.assertEqual(engine.environment['HOME'], str(self.home))
                self.assertNotIn('U14_SECRET_CANARY', engine.environment)
                self.assertFalse(any('API_KEY' in key for key in engine.environment))
                engine.initialize()
                engine.shutdown()
        finally:
            if prior is None:
                del os.environ['U14_SECRET_CANARY']
            else:
                os.environ['U14_SECRET_CANARY'] = prior

    def test_protocol_mismatch_is_observed_and_not_restarted(self):
        with EngineProcess(self.binary, self.home, 'u14-version') as engine:
            engine.send(1, 'initialize', {'sessionId': engine.session, 'protocolVersion': '99.0',
                                         'appVersion': 'synthetic', 'capabilities': []})
            result = engine.response(1)
            self.assertEqual(result['error']['code'], -32010)
            self.assertEqual(engine.wait(3), 0)


class EpochFloorTests(unittest.TestCase):
    def setUp(self):
        self.work = tempfile.TemporaryDirectory(prefix='u14-epoch-')
        self.addCleanup(self.work.cleanup)
        self.engine = EngineProcess('/nonexistent', self.work.name, 'epoch-test')

    def frame(self, epoch, generation, data):
        return {'jsonrpc': '2.0', 'id': 1, 'result': {'sessionId': 'epoch-test',
                'storeEpoch': epoch, 'consentGeneration': generation, 'data': data}}

    def test_retired_epoch_history_cannot_restore_the_old_floor(self):
        self.engine._validate(self.frame('old', 7, {'items': []}))
        self.engine._validate(self.frame('new', 1, {'items': []}))
        with self.assertRaises(EngineFailure):
            self.engine._validate(self.frame('old', 7, {'items': []}))
        self.assertEqual((self.engine.epoch, self.engine.floor), ('new', 1))

    def test_late_old_epoch_receipt_does_not_change_the_current_context(self):
        self.engine._validate(self.frame('old', 7, {'items': []}))
        self.engine._validate(self.frame('new', 1, {'items': []}))
        self.engine._validate(self.frame('old', 8, {'committed': True}))
        self.assertEqual((self.engine.epoch, self.engine.floor), ('new', 1))

    def test_same_epoch_floor_never_decreases_and_stale_history_is_rejected(self):
        self.engine._validate(self.frame('current', 7, {'items': []}))
        self.engine._validate(self.frame('current', 3, {'committed': True}))
        self.assertEqual(self.engine.floor, 7)
        with self.assertRaises(EngineFailure):
            self.engine._validate(self.frame('current', 6, {'items': []}))


class RefreshRaceTests(unittest.TestCase):
    def test_wait_uses_terminal_scheduler_outcome_before_capture(self):
        with tempfile.TemporaryDirectory() as directory:
            Path(directory, 'capture.json').write_text('{"status":"ok"}')
            engine = mock.Mock()
            engine.request.side_effect = [
                {'result': {'data': {'refreshDecisions': [
                    {'scope': 'codex.runtime_usage', 'outcome': 'deferred', 'reason': 'budget'}]}}},
                {'result': {'data': {'refreshDecisions': [
                    {'scope': 'codex.runtime_usage', 'outcome': 'deferred', 'reason': 'budget'},
                    {'scope': 'codex.runtime_usage', 'outcome': 'succeeded', 'reason': 'completed', 'canary': 'must-not-retain'}]}}},
            ]
            transitions = _wait_scheduler_capture(engine, directory, 'codex.runtime_usage', 'capture.json',
                lambda capture, outcome: capture['status'] == 'ok' and outcome == 'succeeded', 'capture-missing')
            self.assertEqual(engine.request.call_count, 2)
            self.assertEqual(transitions, [{'outcome': 'deferred', 'reason': 'budget'},
                                           {'outcome': 'succeeded', 'reason': 'completed'}])

    def test_rows_retry_transient_busy_and_consent_change(self):
        engine = mock.Mock()
        engine.request.side_effect = [
            {'error': {'code': -32013}},
            {'error': {'code': -32023}},
            {'result': {'data': {'projection': {'rows': []}}}},
        ]
        self.assertEqual(fresh_rows(engine), {'rows': []})
        self.assertEqual(engine.request.call_count, 3)

    def test_capture_accepts_completed_startup_followed_by_deferred_request(self):
        with tempfile.TemporaryDirectory() as directory:
            Path(directory, 'capture.json').write_text('{"status":"ok"}')
            engine = mock.Mock()
            engine.request.return_value = {'result': {'data': {'refreshDecisions': [
                {'scope': 'minimax.account_usage.api_key', 'outcome': 'succeeded', 'reason': 'completed'},
                {'scope': 'minimax.account_usage.api_key', 'outcome': 'deferred', 'reason': 'budget'}]}}}
            transitions = _wait_scheduler_capture(engine, directory, 'minimax.account_usage.api_key', 'capture.json',
                lambda capture, outcome: capture['status'] == 'ok' and outcome == 'succeeded', 'capture-missing')
            self.assertEqual([item['outcome'] for item in transitions], ['succeeded', 'deferred'])
            self.assertEqual(engine.request.call_count, 1)


if __name__ == '__main__':
    unittest.main()
