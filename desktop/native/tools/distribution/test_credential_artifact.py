# SPDX-License-Identifier: MIT
"""Synthetic approved-run/artifact negative controls; no network or signing."""
import contextlib
import copy
import hashlib
import importlib.util
import io
import json
import os
import subprocess
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
import warnings
import zipfile

ROOT = Path(__file__).resolve().parents[4]
spec = importlib.util.spec_from_file_location('credential_fetch_test', Path(__file__).with_name('fetch_credential_artifact.py'))
fetch = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fetch)


class FakeGitHub:
    def __init__(self, archive):
        self.archive = archive
        self.calls = []
        self.downloads = []
        self.run = {'id': 12345, 'repository': {'full_name': 'modelplan/modelplan'},
                    'head_repository': {'full_name': 'modelplan/modelplan'}, 'head_branch': 'main',
                    'head_sha': 'a' * 40, 'event': 'push', 'status': 'completed', 'conclusion': 'success'}
        self.artifacts = {'total_count': 1, 'artifacts': [
            {'id': 77, 'name': 'approved-u7', 'expired': False, 'size_in_bytes': len(archive),
             'workflow_run': {'id': 12345}}]}

    def api(self, route):
        self.calls.append(route)
        if route == 'repos/modelplan/modelplan/actions/runs/12345':
            return copy.deepcopy(self.run)
        if route == 'repos/modelplan/modelplan/actions/runs/12345/artifacts?per_page=100':
            return copy.deepcopy(self.artifacts)
        raise AssertionError('unexpected or unpinned API request')

    def download(self, route, path, accept=None):
        if route not in ('repos/modelplan/modelplan/actions/artifacts/77/zip', self.release_route):
            raise AssertionError('wrong run-bound artifact')
        self.downloads.append(route)
        path.write_bytes(self.archive)

    release = None

    def release_asset(self, tag, name):
        self.calls.append('release:' + tag + '/' + name)
        return self.release

    release_route = 'repos/modelplan/modelplan/releases/assets/88'


class CredentialArtifactTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.binary = b'synthetic fixed denial helper, not executable'
        self.sha = hashlib.sha256(self.binary).hexdigest()
        self.pin = self.root / 'approved.json'
        self.pin.write_text(json.dumps({'runID': '12345', 'artifactName': 'approved-u7', 'sha256': self.sha}))

    def archive(self, *, binary=None, descriptor=None, extra=(), omit=()):
        binary = self.binary if binary is None else binary
        descriptor = descriptor or {'schemaVersion': 1, 'sha256': self.sha, 'bytes': len(binary),
                                    'inputSHA256': 'b' * 64, 'bundleIdentifier': 'ai.modelplan.credential-agent'}
        content = {'modelplan-credential-agent': binary, 'credential-agent.json': json.dumps(descriptor).encode(),
                   'proof.json': b'{"synthetic":true}', 'SHA256SUMS': b'synthetic audit checksums',
                   'LICENSE.txt': b'Synthetic MIT fixture'}
        output = io.BytesIO()
        with warnings.catch_warnings():
            warnings.simplefilter('ignore', UserWarning)
            with zipfile.ZipFile(output, 'w') as file:
                for name, data in content.items():
                    if name not in omit:
                        file.writestr(name, data)
                for name, data in extra:
                    file.writestr(name, data)
        return output.getvalue()

    def acquire(self, github, name='download'):
        return fetch.acquire(self.root / name, pin_path=self.pin, github=github)

    def test_exact_approved_main_run_and_artifact_are_bound(self):
        github = FakeGitHub(self.archive())
        result = self.acquire(github)
        self.assertEqual(result['approval']['runID'], '12345')
        self.assertEqual(result['approval']['artifactName'], 'approved-u7')
        self.assertEqual(result['environment']['MODELPLAN_CREDENTIAL_AGENT_SHA256'], self.sha)
        binary = Path(result['environment']['MODELPLAN_CREDENTIAL_AGENT_ARTIFACT']) / 'modelplan-credential-agent'
        self.assertEqual(binary.read_bytes(), self.binary)
        self.assertEqual(len(github.downloads), 1)

    def test_missing_approval_never_queries_or_downloads(self):
        self.pin.unlink()
        github = FakeGitHub(self.archive())
        with self.assertRaises(fetch.FetchFailure):
            self.acquire(github)
        self.assertEqual(github.calls, [])

    def test_duplicate_approval_fields_are_not_ambiguous_authority(self):
        self.pin.write_text('{"runID":"12345","runID":"99999","artifactName":"approved-u7","sha256":"' + self.sha + '"}')
        github = FakeGitHub(self.archive())
        with self.assertRaises(fetch.FetchFailure):
            self.acquire(github)
        self.assertEqual(github.calls, [])

    def test_metadata_client_pins_github_origin_despite_host_override(self):
        route = 'repos/modelplan/modelplan/actions/runs/12345'
        with patch.dict(os.environ, {'GH_HOST': 'unrelated.invalid'}), \
             patch.object(fetch.subprocess, 'run', return_value=subprocess.CompletedProcess([], 0, b'{}')) as command:
            fetch.GitHub().api(route)
        self.assertEqual(command.call_args.args[0], ['gh', 'api', '--hostname', 'github.com', route])

    def test_invalid_triples_never_query(self):
        original = json.loads(self.pin.read_text())
        for key, value in [('runID', 'latest'), ('runID', '012345'), ('artifactName', '*'), ('sha256', 'bad')]:
            self.pin.write_text(json.dumps({**original, key: value}))
            github = FakeGitHub(self.archive())
            with self.subTest(key=key, value=value), self.assertRaises(fetch.FetchFailure):
                self.acquire(github)
            self.assertEqual(github.calls, [])

    def test_fork_branch_failure_and_pr_producers_are_rejected(self):
        for index, change in enumerate([{'head_repository': {'full_name': 'someone/fork'}},
                {'head_branch': 'feature'}, {'event': 'pull_request'}, {'conclusion': 'failure'},
                {'status': 'in_progress'}, {'id': 999}, {'head_sha': 'bad'}]):
            github = FakeGitHub(self.archive()); github.run.update(change)
            with self.subTest(change=change), self.assertRaises(fetch.FetchFailure):
                self.acquire(github, 'bad-run-' + str(index))
            self.assertEqual(github.downloads, [])

    def test_zero_matches_or_expired_report_missing_or_expired_without_release(self):
        for mutation in ('missing', 'expired'):
            github = FakeGitHub(self.archive())
            if mutation == 'missing': github.artifacts['artifacts'] = []
            else: github.artifacts['artifacts'][0]['expired'] = True
            with self.subTest(mutation=mutation), self.assertRaisesRegex(fetch.FetchFailure, '^approved-artifact-missing-or-expired$'):
                self.acquire(github, 'gone-' + mutation)
            self.assertEqual(github.downloads, [])
            self.assertIn('release:credential-helper-' + self.sha[:8] + '/u7-credential-helper-' + self.sha[:8] + '.zip', github.calls)

    def test_duplicate_artifacts_stay_not_unique(self):
        github = FakeGitHub(self.archive())
        github.artifacts['artifacts'] *= 2
        with self.assertRaisesRegex(fetch.FetchFailure, '^approved-artifact-not-unique$'):
            self.acquire(github, 'dup')
        self.assertEqual(github.downloads, [])

    def test_expired_artifact_falls_back_to_pinned_release_asset(self):
        github = FakeGitHub(self.archive())
        github.artifacts['artifacts'] = []
        github.release = {'id': 88, 'name': 'u7-credential-helper-' + self.sha[:8] + '.zip', 'size': len(github.archive)}
        result = self.acquire(github, 'release')
        self.assertEqual(github.downloads, [FakeGitHub.release_route])
        self.assertEqual(result['approval']['artifactSource'], 'release-asset')
        binary = Path(result['environment']['MODELPLAN_CREDENTIAL_AGENT_ARTIFACT']) / 'modelplan-credential-agent'
        self.assertEqual(binary.read_bytes(), self.binary)

    def test_release_asset_still_must_match_the_pinned_digest(self):
        github = FakeGitHub(self.archive(binary=b'other bytes', descriptor={'sha256': hashlib.sha256(b'other bytes').hexdigest(), 'bytes': 11}))
        github.artifacts['artifacts'] = []
        github.release = {'id': 88, 'size': len(github.archive)}
        with self.assertRaisesRegex(fetch.FetchFailure, 'independent-helper-pin-mismatch'):
            self.acquire(github, 'release-bad')

    def test_ambiguous_and_wrong_run_artifacts_fail(self):
        for index, mutation in enumerate(['other-run']):
            github = FakeGitHub(self.archive())
            if mutation == 'missing': github.artifacts['artifacts'] = []
            if mutation == 'duplicate': github.artifacts['artifacts'] *= 2
            if mutation == 'expired': github.artifacts['artifacts'][0]['expired'] = True
            if mutation == 'other-run': github.artifacts['artifacts'][0]['workflow_run']['id'] = 999
            with self.subTest(mutation=mutation), self.assertRaises(fetch.FetchFailure):
                self.acquire(github, 'bad-artifact-' + str(index))
            self.assertEqual(github.downloads, [])

    def test_artifact_cannot_approve_its_own_modified_binary(self):
        changed = b'modified artifact'
        own_pin = {'sha256': hashlib.sha256(changed).hexdigest(), 'bytes': len(changed)}
        with self.assertRaisesRegex(fetch.FetchFailure, 'independent-helper-pin-mismatch'):
            self.acquire(FakeGitHub(self.archive(binary=changed, descriptor=own_pin)))

    def test_descriptor_must_match_independent_digest(self):
        with self.assertRaises(fetch.FetchFailure):
            self.acquire(FakeGitHub(self.archive(descriptor={'sha256': '0' * 64, 'bytes': len(self.binary)})))

    def test_traversal_symlink_and_duplicate_members_are_rejected(self):
        link = zipfile.ZipInfo('linked')
        link.create_system = 3; link.external_attr = 0o120777 << 16
        for index, extra in enumerate([[('../escape', b'bad')], [(link, b'target')], [('modelplan-credential-agent', b'duplicate')]]):
            with self.subTest(index=index), self.assertRaises(fetch.FetchFailure):
                self.acquire(FakeGitHub(self.archive(extra=extra)), 'unsafe-' + str(index))
        self.assertFalse((self.root / 'escape').exists())

    def test_missing_required_file_and_existing_output_fail(self):
        with self.assertRaises(fetch.FetchFailure):
            self.acquire(FakeGitHub(self.archive(omit=['credential-agent.json'])), 'missing')
        (self.root / 'existing').mkdir()
        github = FakeGitHub(self.archive())
        with self.assertRaises(fetch.FetchFailure):
            self.acquire(github, 'existing')
        self.assertEqual(github.downloads, [])

    def test_cli_exports_only_verified_binding(self):
        env = self.root / 'github-env'
        args = ['fetch', '--pin', str(self.pin), '--output', str(self.root / 'cli'), '--github-env', str(env)]
        with patch.object(sys, 'argv', args), patch.object(fetch, 'GitHub', return_value=FakeGitHub(self.archive())), contextlib.redirect_stdout(io.StringIO()):
            fetch.main()
        text = env.read_text()
        self.assertIn('MODELPLAN_CREDENTIAL_AGENT_SHA256=' + self.sha, text)
        self.assertIn('MODELPLAN_CREDENTIAL_AGENT_ARTIFACT=', text)
        self.assertEqual(len(text.splitlines()), 2)


    # WP2: pinned artifacts are fetched once per approved pin, and a refused read says which limit it was.
    def cached(self, github, name, cache):
        return fetch.acquire(self.root / name, pin_path=self.pin, github=github, cache_dir=cache)

    def test_cache_miss_fills_and_hit_makes_no_network_read(self):
        cache = self.root / 'cache'
        first = FakeGitHub(self.archive())
        miss = self.cached(first, 'miss', cache)
        self.assertEqual(len(first.downloads), 1)
        entry = cache / ('12345-' + self.sha[:16])
        self.assertTrue((entry / 'download.zip').is_file() and (entry / 'provenance.json').is_file())
        second = FakeGitHub(self.archive())
        hit = self.cached(second, 'hit', cache)
        self.assertEqual((second.calls, second.downloads), ([], []))
        self.assertEqual(hit['approval'], {k: miss['approval'][k] for k in ('runID', 'artifactName', 'sha256', 'repository')} | {'artifactSource': 'cache'})
        binary = Path(hit['environment']['MODELPLAN_CREDENTIAL_AGENT_ARTIFACT']) / 'modelplan-credential-agent'
        self.assertEqual(binary.read_bytes(), self.binary)

    def test_cache_hit_still_checks_the_pin_digest_and_refetches(self):
        cache = self.root / 'cache'
        self.cached(FakeGitHub(self.archive()), 'fill', cache)
        entry = cache / ('12345-' + self.sha[:16])
        other = b'other bytes'
        (entry / 'download.zip').write_bytes(self.archive(binary=other, descriptor={'sha256': hashlib.sha256(other).hexdigest(), 'bytes': len(other)}))
        github = FakeGitHub(self.archive())
        result = self.cached(github, 'again', cache)
        self.assertEqual(len(github.downloads), 1)  # the poisoned entry was dropped, not trusted
        binary = Path(result['environment']['MODELPLAN_CREDENTIAL_AGENT_ARTIFACT']) / 'modelplan-credential-agent'
        self.assertEqual(binary.read_bytes(), self.binary)
        (entry / 'download.zip').write_bytes(b'not a zip')
        github = FakeGitHub(self.archive())
        self.cached(github, 'corrupt', cache)
        self.assertEqual(len(github.downloads), 1)

    def test_cache_hit_receipt_never_republishes_cached_provenance(self):
        cache = self.root / 'cache'
        self.cached(FakeGitHub(self.archive()), 'fill', cache)
        entry = cache / ('12345-' + self.sha[:16])
        record = json.loads((entry / 'provenance.json').read_text())
        record.update(sourceCommit='f' * 40, injected='inert-marker')
        (entry / 'provenance.json').write_text(json.dumps(record))
        hit = self.cached(FakeGitHub(self.archive()), 'hit', cache)
        text = json.dumps(hit['approval']) + (self.root / 'hit' / 'download-receipt.json').read_text()
        self.assertNotIn('inert-marker', text)
        self.assertNotIn('f' * 40, text)
        self.assertEqual(hit['approval']['artifactSource'], 'cache')

    def test_existing_output_is_preserved_for_healthy_and_malformed_cache(self):
        cache = self.root / 'cache'
        self.cached(FakeGitHub(self.archive()), 'fill', cache)
        entry = cache / ('12345-' + self.sha[:16])
        for malformed in (False, True):
            if malformed:
                (entry / 'provenance.json').write_text('{not json')
            existing = self.root / ('existing-%s' % malformed)
            existing.mkdir()
            (existing / 'marker').write_text('keep')
            github = FakeGitHub(self.archive())
            with self.assertRaisesRegex(fetch.FetchFailure, 'use-new-unlinked-artifact-output'):
                self.cached(github, existing.name, cache)
            self.assertEqual((existing / 'marker').read_text(), 'keep')
            self.assertEqual(github.downloads, [])
        fresh = FakeGitHub(self.archive())  # a corrupt cache with a fresh output still recovers
        self.cached(fresh, 'fresh', cache)
        self.assertEqual(len(fresh.downloads), 1)

    def test_refusal_text_is_never_copied_into_the_detail(self):
        marker = b'ghp_INERTMARKER123 token leaked'
        raw = b'HTTP/2.0 403 Forbidden\r\nX-Ratelimit-Remaining: 0\r\n\r\n{"message":"' + marker + b'"}'
        with patch.object(fetch.subprocess, 'run', side_effect=self.refused(raw, b'gh: HTTP 403 ' + marker)):
            with self.assertRaises(fetch.FetchFailure) as caught:
                fetch.GitHub().api('repos/x')
        self.assertNotIn('INERTMARKER', caught.exception.detail)
        self.assertIn('HTTP 403', caught.exception.detail)
        self.assertIn('x-ratelimit-remaining=0', caught.exception.detail)
        self.assertIn('category=', caught.exception.detail)

    def test_cache_is_keyed_by_the_approved_pin(self):
        cache = self.root / 'cache'
        self.cached(FakeGitHub(self.archive()), 'fill', cache)
        self.pin.write_text(json.dumps({'runID': '12345', 'artifactName': 'approved-u7', 'sha256': '1' * 64}))
        github = FakeGitHub(self.archive())
        with self.assertRaisesRegex(fetch.FetchFailure, 'independent-helper-pin-mismatch'):
            self.cached(github, 'other-pin', cache)
        self.assertEqual(len(github.downloads), 1)  # a different digest never reuses the old entry

    def refused(self, stdout, stderr=b'gh: HTTP 403'):
        def run(args, **kwargs):
            if 'rate_limit' in args:
                body = b'{"resources":{"core":{"limit":5000,"remaining":0}}}'
                return subprocess.CompletedProcess(args, 0, b'HTTP/2.0 200 OK\r\nX-Ratelimit-Remaining: 0\r\n\r\n' + body, b'')
            if stdout is None or '-i' not in args:
                raise subprocess.CalledProcessError(1, args, stderr=stderr)
            return subprocess.CompletedProcess(args, 1, stdout, stderr)
        return run

    def test_refused_metadata_read_records_rate_limit_headers(self):
        raw = (b'HTTP/2.0 403 Forbidden\r\nX-Ratelimit-Remaining: 0\r\nX-Ratelimit-Used: 1000\r\n'
               b'X-Ratelimit-Resource: core\r\nRetry-After: 60\r\nAuthorization: secret\r\n\r\n'
               b'{"message":"API rate limit exceeded"}')
        with patch.object(fetch.subprocess, 'run', side_effect=self.refused(raw)):
            with self.assertRaisesRegex(fetch.FetchFailure, '^github-metadata-request-failed$') as caught:
                fetch.GitHub().api('repos/modelplan/modelplan/actions/runs/1')
        detail = caught.exception.detail
        for part in ('HTTP 403', 'x-ratelimit-remaining=0', 'x-ratelimit-used=1000', 'x-ratelimit-resource=core',
                     'retry-after=60'):
            self.assertIn(part, detail)
        self.assertNotIn('secret', detail)
        self.assertIn('category=primary-rate-limit', detail)
        self.assertNotIn('API rate limit exceeded', detail)

    def test_refused_download_records_message_and_remaining_budget(self):
        with patch.object(fetch.subprocess, 'run', side_effect=self.refused(None, b'gh: HTTP 403 Forbidden')):
            with self.assertRaisesRegex(fetch.FetchFailure, '^github-artifact-download-failed$') as caught:
                fetch.GitHub().download('repos/x', self.root / 'zip')
        self.assertIn('HTTP 403 category=permission', caught.exception.detail)
        self.assertIn('core-remaining=0/5000', caught.exception.detail)

    def test_cli_prints_the_detail_after_the_category(self):
        args = ['fetch', '--pin', str(self.pin), '--output', str(self.root / 'cli-fail')]
        error = fetch.FetchFailure('github-metadata-request-failed', 'HTTP 403 x-ratelimit-remaining=0')
        stderr = io.StringIO()
        with patch.object(sys, 'argv', args), patch.object(fetch, 'acquire', side_effect=error), \
                contextlib.redirect_stderr(stderr), self.assertRaises(SystemExit):
            fetch.main()
        self.assertIn('github-metadata-request-failed (HTTP 403 x-ratelimit-remaining=0)', stderr.getvalue())


if __name__ == '__main__':
    unittest.main()
