# SPDX-License-Identifier: MIT
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import tarfile
import tempfile
import unittest
from contextlib import redirect_stdout
from types import SimpleNamespace
from unittest.mock import Mock, patch

import packaged_fixtures as fixtures
import packaged_perf as perf
import reader_perf

STAND_INS = "/work/steady/.local/bin"
PS = f"""  100     1   0:10.00  204800 /work/ModelPlan.app/Contents/MacOS/ModelPlan
  101   100   0:02.00  51200 /work/ModelPlan.app/Contents/Helpers/modelplan app-server
  102   101   0:01.00  10240 /bin/sh {STAND_INS}/kiro-cli acp
  103   102   0:00.50  1024 /bin/date +%s
  200     1   0:03.00  102400 /System/WebKit.framework/com.apple.WebKit.WebContent.xpc/com.apple.WebKit.WebContent
  201     1   0:09.00  102400 /System/WebKit.framework/com.apple.WebKit.GPU.xpc/com.apple.WebKit.GPU
  300     1   1:00.00  999999 /usr/libexec/unrelated
"""


class SamplingTests(unittest.TestCase):
    def test_retry_diagnostics_distinguish_a_press_from_a_request_and_reply(self):
        lines = ["info [retry] pressed reason=awaiting-consent", "info [retry] request", "info [retry] reply"]
        self.assertTrue(perf.after_press(0, lines).endswith("Retry: pressed reason=awaiting-consent, request, reply"))

    def test_retry_timeout_identifies_where_the_ready_press_stopped(self):
        for stages in (
            ["queued"],
            ["queued", "task"],
            ["queued", "task", "deferred gate", "held reason=paused"],
            ["queued", "task", "dropped stopped"],
            ["queued", "task", "deferred delivery", "held reason=awaiting-rows"],
            ["queued", "task", "request", "reply runtime=cooldown"],
            ["queued", "task", "request", "reply runtime=scheduled"],
        ):
            with self.subTest(stages=stages):
                lines = ["info [retry] pressed reason=ready", *[f"info [retry] {stage}" for stage in stages]]
                lines.append("info [retry] unrelated private text")
                self.assertEqual(perf.after_press(0, lines),
                                 "0 readings asked after the press, row then: unchanged; Retry: "
                                 + ", ".join(["pressed reason=ready", *stages])
                                 + "; Retry lines this script does not know: 1")

    def test_a_stage_of_a_newer_app_is_counted_not_left_out(self):
        lines = ["info [retry] pressed reason=ready", "info [retry] parked", "info [retry] parked again"]
        said = perf.after_press(0, lines)
        self.assertTrue(said.endswith("Retry: pressed reason=ready; Retry lines this script does not know: 2"), said)
        self.assertNotIn("does not know", perf.after_press(0, lines[:1]))
        self.assertIn("aaa", perf.script_note("bbb", "aaa"))
        self.assertIsNone(perf.script_note("bbb", "bbb"))
        self.assertIsNone(perf.script_note("bbb", None))

    def test_a_press_without_a_reading_keeps_the_trace_the_window_and_the_stack(self):
        with tempfile.TemporaryDirectory() as directory:
            work = Path(directory) / "work"
            work.mkdir()
            home = work / "manual"
            press = "2026-12-30T11:50:38.000Z info [retry] "
            shown = [press + "pressed reason=ready", press + "queued",
                     "2026-12-30T11:50:38.100Z info [lifecycle] presentation=withdrawn reason=paused pause=screenSleep"]
            other = "2026-12-30T11:50:38.100Z info [dock] elsewhere"

            class Stub(perf.Session):
                def __init__(self, rig, _):
                    self.rig, self.ui, self.log = rig, Mock(), SimpleNamespace(lines=lambda: [])
                    self.process = SimpleNamespace(pid=41)
                    self.stop, self.open_retry = Mock(), lambda: "subscriptions.fix.codex"
                    self.save_ui_evidence = saved

                def wait_for(self, read, seconds, what):
                    if "refreshed" in what:
                        raise perf.MeasurementError("timed out")
                    return read()

            def profile(*_, **__):
                home.mkdir()
                return home

            saved, log = Mock(), io.StringIO()
            settings = work / "settings.json"
            settings.write_text("{}")
            rig = SimpleNamespace(out=Path(directory) / "after.json", work=work, profile=profile)
            with patch.object(perf, "Session", Stub), patch("packaged_perf.time.sleep"), \
                    patch.object(perf.fixtures, "request_times", return_value=[0.0] * 4), \
                    patch.object(perf.fixtures, "set_codex_readable"), \
                    patch.object(perf, "AppLog", return_value=SimpleNamespace(lines=lambda: [*shown, other])), \
                    patch("packaged_perf.subprocess.run") as run, redirect_stdout(log), \
                    self.assertRaisesRegex(perf.MeasurementError, "Retry: pressed reason=ready, queued$"):
                perf.measure_manual_refresh(rig, settings)
            self.assertEqual(log.getvalue().splitlines(), ["After the press: " + line for line in shown])
            self.assertIn(str(Path(directory) / "after.sample.txt"), run.call_args.args[0])
            saved.assert_called_once()

    def test_manual_refresh_uses_the_settings_page_retry_button(self):
        ui = Mock()
        ui.await_target.return_value = {"id": "subscriptions.fix.codex.account"}
        with patch("packaged_perf.time.sleep"):
            button = perf.Session.open_retry(SimpleNamespace(ui=ui))
        pane = {"within": "settings-window", "match": "ax:section-subs"}
        ui.op_await.assert_called_with({"target": pane, "timeout": 30})
        ui.op_click.assert_called_with({"target": pane})
        ui.await_target.assert_called_once_with(
            {"within": "settings-window", "match": "ax^:subscriptions.fix.codex"}, 45)
        self.assertEqual(button, "subscriptions.fix.codex.account")

    def test_retry_timeout_keeps_tree_and_settings_picture_beside_result(self):
        with tempfile.TemporaryDirectory() as directory:
            out = Path(directory) / "after.json"
            frame = [10, 20, 600, 400]
            pane = {"id": "section-subs", "frame": [20, 30, 80, 20]}
            tree = {"windows": [{"role": "AXWindow", "title": "Settings", "frame": frame, "children": [pane]}],
                    "extras": {"children": [{"frame": [1, 2, 3, 4]}]}}
            host = Mock()
            host.now.side_effect = [0, 0, 1, 1, 2, 47]
            host.helper.side_effect = lambda op, *_: {
                "tree": tree, "windows": [{"id": 7, "onScreen": True, "bounds": frame}], "press": {"pressed": True}
            }.get(op)
            host.capture_window.side_effect = lambda path, _: path.write_bytes(b"picture")
            session = perf.Session.__new__(perf.Session)
            session.rig = SimpleNamespace(out=out)
            session.ui = perf.walk.Walkthrough(host, "ModelPlan.app", directory, [], {}, (1280, 800))
            session.log = SimpleNamespace(lines=lambda: ["reader tool=codex state=failed cause=rpc_error"])
            session.stop = Mock()
            log = io.StringIO()
            with patch("packaged_perf.time.sleep"), redirect_stdout(log), self.assertRaisesRegex(
                    perf.walk.WalkthroughError, "timed out waiting for .*subscriptions.fix.codex"):
                with session:
                    session.open_retry()
            self.assertIn("Codex row on this launch: state=failed cause=rpc_error", log.getvalue())
            self.assertEqual(json.loads(out.with_suffix(".tree.json").read_text()), tree)
            picture = out.with_suffix(".window.png")
            host.capture_window.assert_called_once_with(picture, 7)
            self.assertEqual(picture.read_bytes(), b"picture")
            session.stop.assert_called_once()

    def test_missing_window_keeps_truncated_tree_and_screen(self):
        with tempfile.TemporaryDirectory() as directory:
            out = Path(directory) / "before.json"
            session = perf.Session.__new__(perf.Session)
            session.rig = SimpleNamespace(out=out)
            session.ui = Mock()
            session.ui.tree.return_value = {"windows": [], "truncated": True}
            session.ui.host.capture.side_effect = lambda path: path.write_bytes(b"screen")
            session.log = SimpleNamespace(lines=lambda: [])
            session.stop = Mock()
            with redirect_stdout(io.StringIO()), self.assertRaisesRegex(
                    perf.walk.WalkthroughError, "timed out waiting for settings-window"):
                with session:
                    raise perf.walk.WalkthroughError("timed out waiting for settings-window")
            self.assertEqual(json.loads(out.with_suffix(".tree.json").read_text()), session.ui.tree.return_value)
            self.assertEqual(out.with_suffix(".screen.png").read_bytes(), b"screen")
            session.ui.host.capture_window.assert_not_called()
            session.stop.assert_called_once()

    def test_tree_holds_app_engine_and_new_webkit_only(self):
        found = perf.app_processes(perf.parse_processes(PS), 100, {201, 300}, STAND_INS)
        self.assertEqual(sorted(found), [100, 101, 200])
        self.assertEqual(sum(item["rssMiB"] for item in found.values()), 350)

    def test_cpu_total_keeps_exited_and_counts_new_and_reused_pids(self):
        def sample(**values):
            return {int(pid[1:]): {"cpuMs": cpu} for pid, cpu in values.items()}
        total = perf.CpuTotal(sample(p1=1000.0, p2=500.0))
        total.add(sample(p1=1100.0, p2=550.0, p3=40.0))
        total.add(sample(p1=1200.0, p2=10.0))  # 3 exited, 2 is a new process
        self.assertEqual(total.total, 100 + 50 + 40 + 100 + 10)


class LogTests(unittest.TestCase):
    LINES = [
        "2026-12-23T10:00:00.100Z notice [lifecycle] timing launch stage=engine-spawn uptimeMs=5000 sinceStartMs=90",
        "2026-12-23T10:00:00.500Z notice [reader] reader tool=codex state=failed cause=rpc_error",
        "2026-12-23T10:00:01.250Z notice [reader] reader tool=codex state=fresh cause=ok was state=failed cause=rpc_error",
        "2026-12-23T10:00:01.251Z notice [lifecycle] timing launch stage=first-fresh.codex uptimeMs=6250 sinceStartMs=1340",
    ]

    def test_engine_start_uses_the_monotonic_stages(self):
        self.assertEqual(perf.engine_start_ms(self.LINES), 1250)
        self.assertIsNone(perf.engine_start_ms(self.LINES[:3]))

    def test_startup_trace_separates_the_request_from_delivery(self):
        lines = [
            self.LINES[0],
            "2026-12-23T10:00:00.300Z notice [engine] timing launch stage=engine-handshake uptimeMs=5200",
            "2026-12-23T10:00:00.400Z notice [engine] timing launch stage=engine-first-rows uptimeMs=5300",
            self.LINES[-1],
        ]
        spawn = perf.datetime.fromisoformat("2026-12-23T10:00:00.100+00:00").timestamp()
        self.assertEqual(perf.startup_trace(lines, [spawn - 1, spawn + 0.7]), {
            "engine-handshake": 200, "engine-first-rows": 300, "first-fresh.codex": 1250,
            "codexRequestWallMs": 700,
        })
        self.assertEqual(perf.startup_trace(self.LINES, [spawn - 1]), {"first-fresh.codex": 1250})
        self.assertEqual(perf.engine_start_ms(lines), 1250)

    def test_fresh_line_time(self):
        self.assertIsNone(perf.fresh_at(self.LINES[:2]))
        self.assertAlmostEqual(perf.fresh_at(self.LINES) % 60, 1.25, places=3)

    def test_startup_probe_retains_only_numeric_offsets_and_sink_durations(self):
        lines = [self.LINES[0], self.LINES[-1]]
        for i, stage in enumerate(("metal.deck.bgra8Unorm.library-start", "metal.deck.bgra8Unorm.library-end",
                                   "metal.compact.rgba8Unorm.tile.rgba16Float.pipeline-end", "hidden-prewarm-end",
                                   "compact-plate-wait-end", "codex-decoded", "codex-handoff", "codex-store-entry",
                                   "codex-store-applied", "sink.2.1-start", "codex-widget-drawn", "private-account")):
            lines.append(f"timing launch stage={stage} uptimeMs={5100 + i} sinceStartMs=100")
        lines.append("timing launch stage=sink.2.1-end uptimeMs=5123 sinceStartMs=100")
        trace = perf.startup_trace(lines, [])
        self.assertEqual(trace["metal.deck.bgra8Unorm.library-end"], 101)
        self.assertEqual(trace["metal.compact.rgba8Unorm.tile.rgba16Float.pipeline-end"], 102)
        self.assertEqual(trace["sink.2.1.durationMs"], 14)
        self.assertEqual(trace["codex-widget-drawn"], 110)
        self.assertNotIn("private-account", trace)

    def test_startup_comparisons_stay_out_of_samples_and_verdict(self):
        modes = []

        def launch(rig, home, mode):
            modes.append(mode)
            value = 1200 if mode == "official" else 5000
            return value, {"first-fresh.codex": value}

        with patch.object(perf, "startup_launch", launch), patch.dict(os.environ, GITHUB_SHA="workflow"), \
                redirect_stdout(io.StringIO()):
            result = perf.new_result("subject")
            perf.merge(result, perf.measure_engine_start(None, None))
            result["startupComparisons"] = perf.compare_startup(None, None)
        self.assertEqual(result["workflowSHA"], "workflow")
        self.assertEqual(result["subjectSHA"], "subject")
        self.assertEqual(result["samples"]["firstCodexReadingMs"], [1200] * 10)
        self.assertEqual(len(result["samples"]["startupTraceMs"]), 10)
        self.assertEqual(result["firstCodexReadingMs"], 1200)
        self.assertEqual(modes[:10], ["official"] * 10)
        for mode in ("no-hidden-deck", "no-compact-metal"):
            self.assertEqual(result["startupComparisons"][mode], [{"first-fresh.codex": 5000}] * 3)
        self.assertFalse(perf.failed_keys(result))

    def test_a_press_without_a_reading_says_what_followed(self):
        self.assertEqual(perf.after_press(0, []), "0 readings asked after the press, row then: unchanged; Retry: no action logged")
        self.assertEqual(perf.after_press(1, self.LINES[:2]),
                         "1 readings asked after the press, row then: state=failed cause=rpc_error; Retry: no action logged")

    def test_log_reads_only_complete_new_lines(self):
        with tempfile.TemporaryDirectory() as directory:
            home = Path(directory)
            path = home / "Library/Logs/ModelPlan/ModelPlan.log"
            path.parent.mkdir(parents=True)
            path.write_text("old\n")
            log = perf.AppLog(home)
            with path.open("a") as stream:
                stream.write("new\nhalf")
            self.assertEqual(log.lines(), ["new"])


class RequestTests(unittest.TestCase):
    def measure(self, offsets, fresh):
        with patch.object(fixtures, "request_times", lambda home, tool: [1000 + at for at in offsets.get(tool, [])]):
            session = SimpleNamespace(home=Path("/h"), log=SimpleNamespace(
                lines=lambda: [f"t notice [reader] reader tool={tool} state=fresh cause=ok" for tool in fresh]))
            return perf.measure_requests(session, 1000, 3600)

    def test_counts_one_hour_and_a_silent_reader_is_missing_not_zero(self):
        result = self.measure({"codex": [-60, 0, 300, 3599, 3600], "kiro": [-60], "copilot": [5]}, ["codex", "kiro"])
        self.assertEqual(result["requestsPerHour.codex"], 3)
        for tool in ("kiro", "copilot", "antigravity"):
            self.assertNotIn(f"requestsPerHour.{tool}", result)
            self.assertIn(f"requestsPerHour.{tool}", result["notMeasured"])

    def test_one_failed_measurement_keeps_the_others(self):
        def boom(*_):
            raise perf.MeasurementError("no button in /work/x")

        class Session:
            def __init__(self, *_): pass
            def __enter__(self): return self
            def __exit__(self, *_): pass
            def finish_first_run(self): pass

        result = perf.new_result("a" * 40)
        rig = SimpleNamespace(work=Path("/work"), profile=lambda name: Path("/work/steady"))
        with patch.multiple(perf, Session=Session, measure_manual_refresh=boom,
                            measure_idle=lambda *_: {"idleCpuPercent": 1.0, "idleRssMiB": 2.0, "samples": {"n": 1}},
                            measure_requests=lambda *_: {f"requestsPerHour.{t}": 6 for t in fixtures.MEASURED_TOOLS},
                            compare_startup=lambda *_: {},
                            measure_engine_start=lambda *_: {"firstCodexReadingMs": 9}), \
                redirect_stdout(io.StringIO()):
            perf.measure(rig, result, 0, 1, 1)
        self.assertEqual(perf.failed_keys(result), ["manualRefreshMs"])
        self.assertNotIn("/work", result["notMeasured"]["manualRefreshMs"])
        delivered = {key for key in reader_perf.PACKAGE_LIMITS if key in result}
        self.assertEqual(delivered | set(result["notMeasured"]), set(reader_perf.PACKAGE_LIMITS))

    def test_failed_first_run_leaves_no_key_unexplained(self):
        def profile(_):
            raise perf.MeasurementError("no profile")
        result = perf.new_result("")
        with redirect_stdout(io.StringIO()):
            perf.measure(SimpleNamespace(work=Path("/work"), profile=profile), result, 0, 1, 1)
        self.assertEqual(set(result["notMeasured"]), set(reader_perf.PACKAGE_LIMITS))


class FixtureTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory(prefix="perf home ")  # A space: every path must be quoted.
        self.addCleanup(directory.cleanup)
        self.home = Path(directory.name) / "home"
        codex = Path(directory.name) / "codex"
        codex.write_text('#!/bin/sh\necho "$# $1 $CODEX_HOME"\n')
        fixtures.install(self.home, codex)

    def ask(self, program, *arguments, text=""):
        return subprocess.run([str(fixtures.bin_dir(self.home) / program), *arguments], input=text, text=True,
                              capture_output=True, check=True, env=fixtures.environment(self.home)).stdout

    def test_codex_wrapper_drops_options(self):
        self.assertEqual(self.ask("codex", "-c", "features.plugins=false", "app-server"),
                         f"1 app-server {self.home}/.codex\n")

    def test_only_quota_requests_are_counted(self):
        rpc = '{"jsonrpc":"2.0","id":%d,"method":"%s","params":{}}'
        self.ask("kiro-cli", text=rpc % (1, "initialize") + "\n")
        self.assertEqual(fixtures.request_times(self.home, "kiro"), [])
        reply = self.ask("kiro-cli", text=rpc % (2, "_kiro/account/getUsage") + "\n")
        self.assertEqual(json.loads(reply)["id"], 2)
        self.assertEqual(len(fixtures.request_times(self.home, "kiro")), 1)

        bodies = [rpc % (1, "connect"), rpc % (4, "account.getQuota")]
        reply = self.ask("copilot", text="".join(f"Content-Length: {len(b)}\r\n\r\n{b}" for b in bodies))
        self.assertIn("quotaSnapshots", reply)
        self.assertEqual(len(fixtures.request_times(self.home, "copilot")), 1)

        self.ask("agy", "--version")
        self.assertEqual(fixtures.request_times(self.home, "antigravity"), [])
        self.assertEqual(json.loads(self.ask("agy", "usage"))["status"], "SUCCESS")
        self.assertEqual(len(fixtures.request_times(self.home, "antigravity")), 1)

    def test_every_budgeted_tool_is_measured_or_explained(self):
        self.assertEqual(sorted([*fixtures.MEASURED_TOOLS, *fixtures.UNMEASURED_TOOLS]), sorted(reader_perf.TOOLS))


class ArchiveTests(unittest.TestCase):
    def test_archives_have_the_packager_layout_and_the_subject_version(self):
        with tempfile.TemporaryDirectory() as directory:
            subject, out = Path(directory) / "subject", Path(directory) / "out"
            (subject / "codex").mkdir(parents=True)
            (subject / "cli").mkdir()
            (subject / "codex/cli-pin.json").write_text('{"version": "1.2.3"}')
            (subject / "cli/THIRD-PARTY-NOTICES.md").write_text("notices")

            (subject / "LICENSE").write_text("license")
            native = subject / perf.source_cli.PIN
            native.parent.mkdir(parents=True)
            native.write_text('{"version": "2.3.4"}')

            def build(command, env, **_):
                self.assertEqual((env["GOOS"], env["CGO_ENABLED"]), ("darwin", "0"))
                self.assertIn(env["GOARCH"], ("arm64", "amd64"))
                self.assertIn(flags, command)
                Path(command[command.index("-o") + 1]).write_text("engine")

            sha = "b" * 40
            with patch.dict(os.environ, SUBJECT_SHA=sha), patch.object(perf.subprocess, "run", side_effect=build):
                flags = "-X main.version=1.2.3+perf." + sha[:12]
                with patch.object(perf.subprocess, "check_output", side_effect=[sha, ""]):
                    perf.build_archives(subject, out)
                flags = "-s -w -X main.version=2.3.4+owner." + sha[:12]
                with patch.object(perf.subprocess, "check_output", side_effect=[sha, ""]):
                    perf.source_cli.build_archives(subject, sha, out.with_name("owner"))
            for folder in (out, out.with_name("owner")):
                lines = (folder / "checksums.txt").read_text().splitlines()
                self.assertEqual(len(lines), 2)
                for arch in ("arm64", "amd64"):
                    name = f"modelplan_darwin_{arch}"
                    path = folder / (name + ".tar.gz")
                    self.assertIn(hashlib.sha256(path.read_bytes()).hexdigest() + "  " + path.name, lines)
                    with tarfile.open(path) as archive:
                        for member in ("modelplan", "LICENSE", "THIRD-PARTY-NOTICES.md"):
                            self.assertIn(name + "/" + member, archive.getnames())

    def test_wrong_sha_and_dirty_checkout_fail_before_building(self):
        with tempfile.TemporaryDirectory() as directory:
            subject = Path(directory)
            out = subject / "out"
            sha = "b" * 40
            for responses, reason in [(["a" * 40], "HEAD"), ([sha, "?? extra.go"], "clean")]:
                with patch.object(perf.subprocess, "check_output", side_effect=responses):
                    with self.assertRaisesRegex(ValueError, reason):
                        perf.source_cli.build_archives(subject, sha, out)
                self.assertFalse(out.exists())


class GuardTests(unittest.TestCase):
    def test_measure_refuses_other_machines(self):
        argv = ["packaged_perf.py", "measure", "--sha", "x"]
        for name in ("app", "helper", "codex-fixture", "work", "out"):
            argv += ["--" + name, "/nonexistent"]
        environment = {key: value for key, value in os.environ.items() if key != "RUNNER_ENVIRONMENT"}
        with patch.dict(os.environ, environment, clear=True), patch("sys.argv", argv), \
                self.assertRaisesRegex(SystemExit, "GitHub-hosted"):
            perf.main()


if __name__ == "__main__":
    unittest.main()
