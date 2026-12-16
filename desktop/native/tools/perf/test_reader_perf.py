# SPDX-License-Identifier: MIT
import io
import json
import os
from types import SimpleNamespace
import unittest

from reader_perf import first_rows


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
            first_rows(proc, observed_at, reset_at)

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
