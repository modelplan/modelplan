# SPDX-License-Identifier: MIT
import io
import json
import os
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import MagicMock, patch

import reader_perf


class ReaderPerfTests(unittest.TestCase):
    def subscribe(self, row, observed_at, reset_at):
        replies = [
            {"id": 1, "result": {"data": {}}},
            {"id": 2, "result": {"data": {"projection": {"rows": [row]}}}},
        ]
        read_fd, write_fd = os.pipe()
        with os.fdopen(read_fd, "rb") as stdout, os.fdopen(write_fd, "wb") as writer:
            for reply in replies:
                writer.write((json.dumps(reply) + "\n").encode())
            writer.flush()
            proc = SimpleNamespace(stdin=io.BytesIO(), stdout=stdout)
            reader_perf.first_rows(proc, observed_at, reset_at)

    def test_startup_requires_fixture_account_and_window(self):
        observed_at = "2026-12-16T10:00:00Z"
        reset_at = "2026-12-16T13:00:00Z"
        window = {
            "role": "session", "current": True, "durationSeconds": 18000,
            "remainingPercent": 77, "resetsAt": reset_at,
        }
        account = {
            "route": "local_log", "plan": {"id": "plus"}, "valueState": "current",
            "observedAt": observed_at, "windows": [window],
        }
        row = {"id": "codex", "state": "fresh", "accounts": [account]}
        self.subscribe(row, observed_at, reset_at)

        for label, rejected in (
            ("empty Codex row", {**row, "state": "empty", "accounts": []}),
            ("wrong account", {**row, "accounts": [{**account, "plan": {"id": "pro"}}]}),
            ("missing window", {**row, "accounts": [{**account, "windows": []}]}),
            ("wrong reset", {**row, "accounts": [
                {**account, "windows": [{**window, "resetsAt": observed_at}]},
            ]}),
        ):
            with self.subTest(label=label), self.assertRaisesRegex(RuntimeError, "synthetic Codex"):
                self.subscribe(rejected, observed_at, reset_at)

    def test_clean_exit_after_first_rows_invalidates_measurement(self):
        # Linux procfs can still report CPU and zero RSS for an exited, unreaped child.
        for attempts, exit_after_sample in [(1, 0), (1, 1), (1, 2), (2, 0)]:
            with self.subTest(attempts=attempts, exit_after_sample=exit_after_sample):
                proc = MagicMock(pid=123, returncode=0)
                proc.__enter__.return_value = proc
                samples = 0

                def sample(_pid):
                    nonlocal samples
                    samples += 1
                    return 0, 0

                proc.poll.side_effect = lambda: 0 if samples >= exit_after_sample else None
                with (
                    patch.object(reader_perf, "REQUIRED", attempts),
                    patch.object(reader_perf, "IDLE_SECONDS", 1),
                    patch.object(reader_perf, "first_rows"),
                    patch.object(reader_perf.subprocess, "Popen", return_value=proc),
                    patch.object(reader_perf.time, "sleep"),
                    patch.object(reader_perf, "process_usage", side_effect=sample),
                ):
                    with self.assertRaisesRegex(RuntimeError, "engine exited before stdin closed.*0"):
                        reader_perf.measure_engine(Path("engine"))
                self.assertEqual(samples, exit_after_sample)
                proc.stdin.close.assert_called_once()
                proc.wait.assert_called_once_with(timeout=5)
