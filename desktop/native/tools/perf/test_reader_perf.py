# SPDX-License-Identifier: MIT
import io
import json
import os
from itertools import product
from pathlib import Path
from types import SimpleNamespace
import unittest
import tempfile
from contextlib import redirect_stderr, redirect_stdout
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
        exit_cases = [(1, 0), (1, 1), (1, 2), (2, 0)]
        for platform, (attempts, exit_after_sample) in product(("linux", "darwin"), exit_cases):
            with self.subTest(platform=platform, attempts=attempts, exit_after_sample=exit_after_sample):
                proc = MagicMock(pid=123, returncode=0)
                proc.__enter__.return_value = proc
                samples = 0

                def sample(_pid):
                    nonlocal samples
                    samples += 1
                    return 0, 0

                proc.poll.side_effect = lambda: 0 if samples >= exit_after_sample else None
                # Keep the write end open so macOS can poll a quiet, running engine.
                read_fd, write_fd = os.pipe()
                with (
                    os.fdopen(read_fd, "rb") as stdout,
                    os.fdopen(write_fd, "wb"),
                    patch.object(reader_perf.sys, "platform", platform),
                    patch.object(reader_perf, "REQUIRED", attempts),
                    patch.object(reader_perf, "IDLE_SECONDS", 1),
                    patch.object(reader_perf, "first_rows"),
                    patch.object(reader_perf.subprocess, "Popen", return_value=proc),
                    patch.object(reader_perf.time, "sleep"),
                    patch.object(reader_perf, "process_usage", side_effect=sample),
                ):
                    proc.stdout = stdout
                    with self.assertRaisesRegex(RuntimeError, "engine exited before stdin closed.*0"):
                        reader_perf.measure_engine(Path("engine"))
                self.assertEqual(samples, exit_after_sample)
                proc.stdin.close.assert_called_once()
                proc.wait.assert_called_once_with(timeout=5)

    def test_mac_ps_usage(self):
        self.assertEqual(reader_perf.parse_mac_usage("  2:03.50  102400\n"), (123500, 100))
        self.assertEqual(reader_perf.parse_mac_usage("1:02:03.50 1024"), (3723500, 1))

    def test_package_comparison_exit_status_and_output(self):
        values = {key: limit for key, (_, limit) in reader_perf.PACKAGE_LIMITS.items()}
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "measurements.json"
            argv = ["reader_perf.py", "--dir", directory, "--packaged", str(source)]
            for key in values:
                for value, status, expected in ((values[key], "within", 0),
                                                (values[key] + 1, "over", 1),
                                                (None, "missing", 1)):
                    with self.subTest(key=key, status=status):
                        current = dict(values)
                        if value is None:
                            del current[key]
                        else:
                            current[key] = value
                        source.write_text(json.dumps(current))
                        with patch("sys.argv", argv), redirect_stdout(io.StringIO()) as output:
                            self.assertEqual(reader_perf.main(), expected)
                        result = json.loads((root / "packaged-reader-perf-summary.json").read_text())
                        label = reader_perf.PACKAGE_LIMITS[key][0]
                        check = next(c for c in result["budgetCheck"] if c["measurement"] == label)
                        self.assertEqual(check["status"], status)
                        self.assertIn(f"| {status} |", output.getvalue())
                        if status == "missing":
                            with patch("sys.argv", argv + ["--report-only"]), redirect_stdout(io.StringIO()):
                                self.assertEqual(reader_perf.main(), 1)

    def test_hosted_package_checks_current_values_only(self):
        from packaged_fixtures import UNMEASURED_TOOLS

        gaps = {f"requestsPerHour.{tool}": reason for tool, reason in UNMEASURED_TOOLS.items()}
        values = {key: limit for key, (_, limit) in reader_perf.PACKAGE_LIMITS.items() if key not in gaps}
        values["notMeasured"] = gaps
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "current.json"
            argv = ["reader_perf.py", "--dir", directory, "--packaged", str(source), "--packaged-hosted"]
            source.write_text(json.dumps(values))
            with patch("sys.argv", argv), redirect_stdout(io.StringIO()) as output:
                self.assertEqual(reader_perf.main(), 0)
            self.assertNotIn("Before", output.getvalue())
            self.assertIn("| Measurement | Measured | Budget | Status |", output.getvalue())
            self.assertEqual(output.getvalue().count("| missing |"), len(gaps))
            for invalid in ({}, {**values, "idleRssMiB": 513}, {**values, "notMeasured": {}},
                            {**values, "requestsPerHour.claude": 13}, {**values, "manualRefreshMs": None}):
                with self.subTest(invalid=invalid):
                    source.write_text(json.dumps(invalid))
                    with patch("sys.argv", argv), redirect_stdout(io.StringIO()):
                        self.assertEqual(reader_perf.main(), 1)

    def test_collect_mode_prints_reasons_and_judges_nothing(self):
        with tempfile.TemporaryDirectory() as directory:
            source, baseline = Path(directory) / "after.json", Path(directory) / "before.json"
            source.write_text(json.dumps({"idleRssMiB": 9999, "notMeasured": {
                "requestsPerHour.claude": "no stand-in", "requestsPerHour.zai": "no stand-in", "idleRssMiB": "unused"}}))
            baseline.write_text(json.dumps({"notMeasured": {"idleRssMiB": "app exited"}}))
            argv = ["reader_perf.py", "--dir", directory, "--packaged", str(source), "--baseline-packaged", str(baseline)]
            with patch("sys.argv", argv + ["--packaged-collect"]), redirect_stdout(io.StringIO()) as output:
                self.assertEqual(reader_perf.main(), 0)
            text = output.getvalue()
            self.assertIn("| missing |", text)
            self.assertIn("- Measured: claude automatic requests per hour, zai automatic requests per hour: no stand-in", text)
            self.assertIn("RSS (MiB, 30 min): app exited", text)
            self.assertNotIn("unused", text)
            with patch("sys.argv", argv), redirect_stdout(io.StringIO()):
                self.assertEqual(reader_perf.main(), 1)

    def test_missing_supplied_baseline_is_reported(self):
        values = {key: limit for key, (_, limit) in reader_perf.PACKAGE_LIMITS.items()}
        checks, _ = reader_perf.compare_package(values, {})
        self.assertTrue(all(c["status"] == "missing" for c in checks))

    def test_supplied_baseline_file_must_hold_the_measurements(self):
        values = {key: limit for key, (_, limit) in reader_perf.PACKAGE_LIMITS.items()}
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "measurements.json"
            source.write_text(json.dumps(values))
            baseline = root / "baseline.json"
            argv = ["reader_perf.py", "--dir", directory, "--packaged", str(source)]
            supplied = argv + ["--baseline-packaged", str(baseline)]
            baseline.write_text(json.dumps(values))
            for accepted in (argv, supplied):
                with patch("sys.argv", accepted), redirect_stdout(io.StringIO()):
                    self.assertEqual(reader_perf.main(), 0)
            for text in ("null", "", "{}", "[]", "[1]", "0", "false", '"text"', '{"other": 1}'):
                for extra in ([], ["--report-only"]):
                    with self.subTest(baseline=text, extra=extra):
                        baseline.write_text(text)
                        with patch("sys.argv", supplied + extra), redirect_stdout(io.StringIO()), \
                                redirect_stderr(io.StringIO()):
                            try:
                                status = reader_perf.main()
                            except SystemExit as exit_:
                                status = exit_.code
                        self.assertNotEqual(status, 0)

    def test_package_invalid_values_are_missing(self):
        for invalid in (True, -1, float("nan"), float("inf"), "12"):
            with self.subTest(invalid=invalid):
                checks, _ = reader_perf.compare_package({"idleRssMiB": invalid})
                self.assertTrue(all(c["status"] == "missing" for c in checks))

    def test_mac_fixture_budget_scales_idle_cpu_only(self):
        current = {"requestsPerHour": {tool: [12] * 24 for tool in reader_perf.TOOLS},
                   "automaticViews": 288, "manualRefreshMs": {"p90": 500},
                   "firstCodexReadingMs": {"p90": 2000}, "idleCpuMs": 45000,
                   "idleRssMiB": 96}
        checks, _ = reader_perf.summarize(current, None, reader_perf.MAC_IDLE_SECONDS)
        self.assertTrue(all(c["status"] == "within" for c in checks))
        current["idleCpuMs"] += 1
        checks, _ = reader_perf.summarize(current, None, reader_perf.MAC_IDLE_SECONDS)
        self.assertEqual([c["measurement"] for c in checks if c["status"] == "over"],
                         ["Idle engine CPU (ms per 1800 s)"])
