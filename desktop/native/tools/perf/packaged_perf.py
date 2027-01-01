#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Measure one packaged ModelPlan.app on a disposable hosted Mac. See docs/mac-ci.md.

  packaged_perf.py archives --subject <checkout> --out <dir>
      Build the engine of the checkout for both architectures, in the layout package-neutral.sh reads. The released
      engine that a commit pins is not used: two commits can pin the same release and would then measure one engine.
  packaged_perf.py measure --app <ModelPlan.app> --helper <walkthrough_input> --codex-fixture <bin> --work <dir>
                           --out <file.json> --sha <commit>
      Run the app on throwaway profiles with synthetic vendor programs and write the values reader_perf.py --packaged
      compares. Each measurement stands alone: one that fails leaves its key out, records why under "notMeasured",
      and makes the exit status 1. Budgets are not judged here.
"""
from __future__ import annotations

import argparse
from datetime import datetime
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import shutil
import signal
import subprocess
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "verification/walkthrough"))
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "distribution"))
import source_cli  # noqa: E402
import packaged_fixtures as fixtures  # noqa: E402
import walkthrough as walk  # noqa: E402
from perf_report import REQUIRED, stats  # noqa: E402
from reader_perf import parse_mac_usage  # noqa: E402

SETTLE_SECONDS = 120
IDLE_SECONDS = 30 * 60
REQUEST_SECONDS = 60 * 60
# After this many failures in a row the engine waits 30 minutes before it asks again by itself, so ten manual
# refreshes fit in without an automatic request between them.
FAILURES_BEFORE_REFRESH = 4
MANUAL_SPACING_SECONDS = 31  # The engine answers a manual refresh at most every 30 seconds.
STAGE = re.compile(r"timing launch stage=(\S+) uptimeMs=(\d+)")
STARTUP_STAGES = re.compile(
    r"engine-handshake|engine-first-rows|first-(?:reading|fresh)\.codex|"
    r"codex-(?:decoded|handoff|store-entry|store-applied|sinks-complete|widget-drawn)|"
    r"hidden-(?:prewarm-(?:start|end)|deck-skipped)|compact-metal-skipped|"
    r"compact-(?:plate|plate-wait|lamp-wait)-(?:start|end)|"
    r"metal\.(?:deck\.bgra8Unorm|compact\.rgba8Unorm)\."
    r"(?:device\.[01]|(?:library|pipeline|tile\.rgba16Float\.pipeline)-(?:start|end))|"
    r"sink\.\d+\.\d+")
COMPARISON_LAUNCHES = 3
FRESH = re.compile(r"^(\S+) .*\breader tool=codex state=fresh\b")
RETRY = re.compile(r"\[retry\] ((?:pressed|held) reason=[a-z-]+|queued|task|dropped stopped|"
                   r"deferred (?:delivery|gate)|request|reply(?: runtime=[a-z_]+)?|failed)$")
READER = re.compile(r"\breader tool=codex (state=.*)$")
# What can hold a press back: the press itself, the app's lifecycle and the engine connection.
TRACE = re.compile(r"^\S+ \w+ \[(?:retry|lifecycle|engine)\] ")


class MeasurementError(Exception):
    """A value could not be measured; the message is printed as the reason."""


def build_archives(subject: Path, out: Path) -> None:
    sha = os.environ.get("SUBJECT_SHA")
    if sha is None:
        sha = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=subject, text=True).strip()
    source_cli.build_archives(subject, sha, out, perf=True)


# Process sampling

def parse_processes(output: str) -> dict[int, dict]:
    found = {}
    for line in output.splitlines():
        fields = line.split(None, 4)
        if len(fields) != 5 or not fields[0].isdigit() or not fields[1].isdigit():
            continue
        cpu_ms, rss = parse_mac_usage(f"{fields[2]} {fields[3]}")
        found[int(fields[0])] = {"ppid": int(fields[1]), "cpuMs": cpu_ms, "rssMiB": rss, "command": fields[4]}
    return found


def processes() -> dict[int, dict]:
    return parse_processes(subprocess.check_output(
        ["/bin/ps", "-A", "-ww", "-o", "pid=,ppid=,time=,rss=,command="], text=True, errors="replace", timeout=30))


def app_processes(table: dict[int, dict], app: int, before: set[int], stand_ins: str) -> dict[int, dict]:
    """The app, everything it started, and the WebKit helpers that appeared after its launch.

    launchd starts the WebKit helpers, so they are no children of the app; nothing else on the runner opens a web view.
    The synthetic vendor programs and what they start are the fixture's cost, not the app's.
    """
    children: dict[int, list[int]] = {}
    for pid, item in table.items():
        children.setdefault(item["ppid"], []).append(pid)
    queue = [app] + [pid for pid, item in table.items() if "com.apple.WebKit." in item["command"] and pid not in before]
    found: dict[int, dict] = {}
    while queue:
        pid = queue.pop()
        if pid in found or pid not in table or stand_ins in table[pid]["command"]:
            continue
        found[pid] = table[pid]
        queue += children.get(pid, [])
    return found


class CpuTotal:
    """CPU time used since the first sample, over processes that come and go."""

    def __init__(self, first: dict[int, dict]):
        self.last = {pid: item["cpuMs"] for pid, item in first.items()}
        self.total = 0.0

    def add(self, sample: dict[int, dict]) -> None:
        for pid, item in sample.items():
            previous = self.last.get(pid, 0.0)
            # A smaller value than before is another process under a reused pid.
            self.total += item["cpuMs"] - previous if item["cpuMs"] >= previous else item["cpuMs"]
            self.last[pid] = item["cpuMs"]


# The app's own log

class AppLog:
    def __init__(self, home: Path):
        self.path = home / "Library/Logs/ModelPlan/ModelPlan.log"
        self.offset = self.path.stat().st_size if self.path.exists() else 0

    def lines(self) -> list[str]:
        """Complete lines written since this object was made."""
        try:
            with self.path.open("rb") as stream:
                stream.seek(self.offset if self.path.stat().st_size >= self.offset else 0)
                text = stream.read().decode("utf-8", errors="replace")
        except FileNotFoundError:
            return []
        return text[:text.rfind("\n") + 1].splitlines()


def engine_start_ms(lines: list[str]) -> int | None:
    """Engine process start to the first current Codex reading in the app, on the app's monotonic clock."""
    stages = {match[1]: int(match[2]) for match in map(STAGE.search, lines) if match}
    if "engine-spawn" not in stages or "first-fresh.codex" not in stages:
        return None
    return stages["first-fresh.codex"] - stages["engine-spawn"]


def startup_trace(lines: list[str], requests: list[float]) -> dict[str, int]:
    """Offsets from engine spawn. Only the fixture request uses the wall clock."""
    stages = {match[1]: int(match[2]) for match in map(STAGE.search, lines) if match}
    if "engine-spawn" not in stages:
        return {}
    trace = {name: at - stages["engine-spawn"] for name, at in stages.items() if STARTUP_STAGES.fullmatch(name)}
    for line in lines:
        match = STAGE.search(line)
        if match and match[1].startswith("sink.") and match[1] in trace:
            duration = re.search(r"\bdurationMs=(\d+)\b", line)
            if duration:
                trace[match[1] + ".durationMs"] = int(duration[1])
    for line in reversed(lines):
        match = STAGE.search(line)
        if match and match[1] == "engine-spawn":
            stamp = line.split()[0]
            if not stamp.endswith("Z"):
                break
            spawn = datetime.fromisoformat(stamp.replace("Z", "+00:00")).timestamp()
            request = next((at for at in requests if at >= spawn), None)
            if request is not None:
                trace["codexRequestWallMs"] = round((request - spawn) * 1000)
            break
    return trace


def fresh_at(lines: list[str]) -> float | None:
    """Wall-clock seconds of the first line that says the Codex row became current."""
    for line in lines:
        match = FRESH.match(line)
        if match:
            return datetime.fromisoformat(match[1].replace("Z", "+00:00")).timestamp()
    return None


def after_press(asked: int, lines: list[str]) -> str:
    """What followed a press that brought no reading: it tells a press that asked nothing from a read that failed (#3344)."""
    states = [match[1] for match in map(READER.search, lines) if match]
    result = f"{asked} readings asked after the press, row then: {', '.join(states[-3:]) or 'unchanged'}"
    stages = [match[1] for match in map(RETRY.search, lines) if match]
    # The script and the app can come from different commits (#4053): a stage this script does not know is counted,
    # so that it never reads as a press that stopped before it.
    unknown = sum("[retry]" in line for line in lines) - len(stages)
    return (result + "; Retry: " + (", ".join(stages[-8:]) or "no action logged")
            + (f"; Retry lines this script does not know: {unknown}" if unknown else ""))


def script_note(app: str, script: str | None) -> str | None:
    """A dispatched run takes this script from its own ref, not from the commit it measures."""
    if not script or script == app:
        return None
    return f"This script is from commit {script}, the app from {app}: start the run on the app's branch to use its script"


def saw_fresh(lines: list[str], tool: str) -> bool:
    return any(f"reader tool={tool} state=fresh" in line for line in lines)


def requests_in_window(times: list[float], start: float, seconds: float) -> int:
    return sum(start <= moment < start + seconds for moment in times)


# The app under test

class Session:
    """One launch of the packaged app on one throwaway home."""

    def __init__(self, rig: "Rig", home: Path, startup: str | None = None):
        self.rig, self.home = rig, home
        self.before = set(processes())
        self.log = AppLog(home)
        with (rig.work / "app-output.log").open("ab") as output:
            env = fixtures.environment(home)
            if startup:
                env["MODELPLAN_PERF_STARTUP"] = startup
            self.process = subprocess.Popen([str(rig.executable)], env=env,
                                            stdout=output, stderr=output)
        self.ui = walk.Walkthrough(rig.host, rig.app, rig.work, [], {}, rig.screen)
        self.ui.pid = self.process.pid

    def __enter__(self) -> "Session":
        return self

    def __exit__(self, _, error, _traceback) -> None:
        try:
            if isinstance(error, (walk.WalkthroughError, MeasurementError)):
                self.save_ui_evidence()
        finally:
            self.stop()

    def save_ui_evidence(self) -> None:
        """Capture the live app before teardown. A failed capture must preserve the original UI error."""
        out = self.rig.out
        window = None
        try:
            tree = self.ui.tree()
            out.with_suffix(".tree.json").write_text(json.dumps(tree, indent=2) + "\n", encoding="utf-8")
            window = walk.resolve(tree, "settings-window") or walk.resolve(tree, "first-run-window")
        except Exception as error:
            print(f"Could not save element tree: {type(error).__name__}", flush=True)
        try:
            picture = out.with_suffix(".window.png")
            shot = self.ui.window_holding(window["frame"], match_frame=True) if window else None
            if shot:
                self.ui.host.capture_window(picture, shot["id"])
            else:
                # A missing or truncated window tree can itself explain the timeout.
                self.ui.host.capture(out.with_suffix(".screen.png"))
        except Exception as error:
            print(f"Could not save picture: {type(error).__name__}", flush=True)
        try:
            states = [match[1] for match in map(READER.search, self.log.lines()) if match]
            print("Codex row on this launch: " + ("; ".join(states[-3:]) or "no state logged"), flush=True)
        except OSError as error:
            print(f"Could not read Codex row log: {type(error).__name__}", flush=True)

    def save_press_evidence(self, lines: list[str]) -> None:
        """Where a press waits: the app's own lines since the press (synthetic profile, redacted by the app), then the
        main thread's stack, which tells a main thread that is held from a wait for the engine client."""
        for line in lines:
            if TRACE.search(line):
                print("After the press: " + line, flush=True)
        try:
            subprocess.run(["/usr/bin/sample", str(self.process.pid), "1", "-mayDie", "-file",
                            str(self.rig.out.with_suffix(".sample.txt"))],
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30, check=True)
        except (OSError, subprocess.SubprocessError) as error:
            print(f"Could not sample the app: {type(error).__name__}", flush=True)

    def require_running(self) -> None:
        if self.process.poll() is not None:
            raise MeasurementError(f"the app exited during the measurement (exit code {self.process.returncode})")

    def tree(self) -> dict[int, dict]:
        return app_processes(processes(), self.process.pid, self.before, str(fixtures.bin_dir(self.home)))

    def stop(self) -> None:
        """End the app and wait until its engine is gone, so the next launch never meets an old one."""
        mine = {pid: item["command"] for pid, item in self.tree().items()}
        if self.process.poll() is None:
            self.process.terminate()
            try:
                self.process.wait(timeout=15)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait()
        deadline = time.monotonic() + 15
        while True:
            now = processes()
            left = [pid for pid, command in mine.items() if pid in now and now[pid]["command"] == command
                    and "com.apple.WebKit." not in command]
            if not left:
                return
            if time.monotonic() >= deadline:
                for pid in left:
                    try:
                        os.kill(pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass
                return
            time.sleep(0.2)

    def wait_for(self, read, seconds: float, what: str):
        deadline = time.monotonic() + seconds
        while True:
            value = read()
            if value is not None:
                return value
            self.require_running()
            if time.monotonic() >= deadline:
                raise MeasurementError(f"timed out after {seconds:g} s waiting for {what}")
            time.sleep(0.05)

    def finish_first_run(self) -> None:
        """The stand-in readers are allowed before the launch, so the page only has to be closed."""
        self.ui.close_first_run(60)

    def open_retry(self) -> str:
        """Find the failed row's Retry button on the Subscriptions page in Settings."""
        ui = self.ui
        ui.op_await({"target": "status-item", "timeout": 45})
        ui.op_click({"target": "status-item", "button": "right"})
        time.sleep(1.2)
        ui.op_press({"by": "title", "value": "Settings…"})
        pane = {"within": "settings-window", "match": "ax:section-subs"}
        ui.op_await({"target": pane, "timeout": 30})
        ui.op_click({"target": pane})
        ui.op_park({})
        retry = {"within": "settings-window", "match": "ax^:subscriptions.fix.codex"}
        return ui.await_target(retry, 45)["id"]


class Rig:
    def __init__(self, app: Path, helper: Path, codex_fixture: Path, work: Path, out: Path):
        self.out = out
        self.app, self.work, self.codex_fixture = app.resolve(), work.resolve(), codex_fixture.resolve()
        self.executable = self.app / "Contents/MacOS" / walk.read_bundle(self.app)["CFBundleExecutable"]
        self.cli = self.app / "Contents/Helpers/modelplan"
        self.work.mkdir(parents=True, exist_ok=False)
        self.host = walk.Host(str(helper.resolve()))
        frame = walk.set_display(self.host)["screens"][0]["frame"]
        self.screen = (frame[2], frame[3])

    def profile(self, name: str, tools=fixtures.MEASURED_TOOLS, readable: bool = True) -> Path:
        home = self.work / name
        home.mkdir()
        fixtures.install(home, self.codex_fixture, tools, readable)
        fixtures.grant(self.cli, home, tools)
        return home


# Measurements. Each returns the values it owns, plus reasons for those it could not take.

def measure_idle(session: Session, seconds: int) -> dict:
    first = session.tree()
    total, peak = CpuTotal(first), sum(item["rssMiB"] for item in first.values())
    started = time.monotonic()
    samples, second = 1, 0
    while second < seconds:
        # Skip missed seconds instead of catching up with a burst of samples.
        second = max(second + 1, int(time.monotonic() - started))
        time.sleep(max(0.0, started + second - time.monotonic()))
        session.require_running()
        sample = session.tree()
        total.add(sample)
        peak = max(peak, sum(item["rssMiB"] for item in sample.values()))
        samples += 1
    elapsed = time.monotonic() - started
    return {"idleCpuPercent": total.total / (elapsed * 1000) * 100, "idleRssMiB": peak,
            "samples": {"idleSeconds": elapsed, "idleSamples": samples, "idleCpuMs": total.total}}


def measure_requests(session: Session, start: float, seconds: int) -> dict:
    while time.time() < start + seconds:
        session.require_running()
        time.sleep(min(5.0, max(0.05, start + seconds - time.time())))
    lines, result = session.log.lines(), {"notMeasured": {}, "samples": {"requestOffsetsSeconds": {}}}
    for tool in fixtures.MEASURED_TOOLS:
        key = f"requestsPerHour.{tool}"
        times = fixtures.request_times(session.home, tool)
        count = requests_in_window(times, start, seconds)
        result["samples"]["requestOffsetsSeconds"][tool] = [round(moment - start, 1) for moment in times]
        # A reader that never worked asks nothing; zero must not read as a very low request rate.
        if not saw_fresh(lines, tool):
            result["notMeasured"][key] = "the app never showed a current reading for the synthetic program"
        elif not count:
            result["notMeasured"][key] = "the reader asked nothing during the counted hour"
        else:
            result[key] = count
    return result


def startup_launch(rig: Rig, home: Path, mode: str) -> tuple[int, dict]:
    with Session(rig, home, startup=mode) as session:
        value = session.wait_for(lambda: engine_start_ms(session.log.lines()), 60, "the first Codex reading")
        # The verdict stops at first-fresh. Allow the widget to draw after that point.
        deadline = time.monotonic() + 2
        lines = session.log.lines()
        while not any("stage=codex-widget-drawn " in line for line in lines) and time.monotonic() < deadline:
            time.sleep(0.05)
            lines = session.log.lines()
        try:
            trace = startup_trace(lines, fixtures.request_times(home, "codex"))
        except (OSError, ValueError, KeyError) as error:
            print(f"Startup trace unavailable ({type(error).__name__})", flush=True)
            trace = {"first-fresh.codex": value}
        return value, trace


def measure_engine_start(rig: Rig, home: Path) -> dict:
    values, traces = [], []
    for _ in range(REQUIRED):
        value, trace = startup_launch(rig, home, "official")
        values.append(value)
        traces.append(trace)
        print(f"Startup sample {len(values)} offsets (ms) {trace}", flush=True)
    return {"firstCodexReadingMs": stats(values)["p90"],
            "samples": {"firstCodexReadingMs": values, "startupTraceMs": traces}}


def compare_startup(rig: Rig, home: Path) -> dict:
    """Run after the official measurements. No comparison feeds the samples or verdict."""
    comparisons = {}
    for mode in ("no-hidden-deck", "no-compact-metal"):
        traces = comparisons[mode] = []
        for index in range(COMPARISON_LAUNCHES):
            try:
                _, trace = startup_launch(rig, home, mode)
            except (OSError, MeasurementError, walk.WalkthroughError) as error:
                trace = {"error": type(error).__name__}
            traces.append(trace)
            print(f"Startup comparison {mode} {index + 1} offsets (ms) {trace}", flush=True)
    return comparisons


def skip_special(directory: str, names: list[str]) -> list[str]:
    """Sockets and pipes belong to a process that is gone; copytree cannot copy them."""
    paths = ((name, Path(directory) / name) for name in names)
    return [name for name, path in paths if not (path.is_symlink() or path.is_dir() or path.is_file())]


def measure_manual_refresh(rig: Rig, settings: Path) -> dict:
    """Ten presses of the failed row's Retry button, each on a copy of the same waiting profile.

    A reading that succeeded cannot be refreshed again for five minutes, so the fixture fails until the engine waits
    30 minutes by itself. Every sample then starts from that profile, with the fixture answering again.
    """
    home = rig.profile("manual", ("codex",), readable=False)
    saved = home / "Library/Application Support/ModelPlan/settings.json"
    saved.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(settings, saved)  # The first run is done; only its saved settings are carried over.

    def attempts() -> list[float]:
        return fixtures.request_times(home, "codex")

    with Session(rig, home) as session:
        session.wait_for(lambda: len(attempts()) >= FAILURES_BEFORE_REFRESH or None, 15 * 60, "the failed readings")
        time.sleep(5)  # Let the engine write the failure down.
    snapshot = rig.work / "manual-snapshot"
    shutil.copytree(home, snapshot, symlinks=True, ignore=skip_special)
    values, delays = [], []
    for _ in range(REQUIRED):
        shutil.rmtree(home)
        shutil.copytree(snapshot, home, symlinks=True)
        with Session(rig, home) as session:
            button = session.open_retry()
            while time.time() < attempts()[-1] + MANUAL_SPACING_SECONDS:
                time.sleep(0.5)
            known, log = len(attempts()), AppLog(home)
            fixtures.set_codex_readable(home, True)
            pressed = time.time()
            session.ui.op_press({"by": "id", "value": button})
            returned = time.time()
            try:
                shown = session.wait_for(lambda: fresh_at(log.lines()), 60, "the refreshed Codex reading")
            except MeasurementError as error:
                session.save_press_evidence(log.lines())
                raise MeasurementError(f"{error}; {after_press(len(attempts()) - known, log.lines())}") from error
            asked = attempts()[known:]
            if len(asked) != 1 or asked[0] < pressed - 0.01 or shown < pressed:
                raise MeasurementError("an automatic reading ran together with the manual refresh")
            values.append((shown - pressed) * 1000)
            delays.append((returned - pressed) * 1000)
    return {"manualRefreshMs": stats(values)["p90"],
            "samples": {"manualRefreshMs": values, "manualRefreshPressMs": delays}}


def merge(result: dict, part: dict) -> None:
    for key, value in part.items():
        if key in ("samples", "notMeasured"):
            result[key].update(value)
        else:
            result[key] = value


def measure(rig: Rig, result: dict, settle: int, idle: int, hour: int) -> None:
    def attempt(keys: list[str], action) -> bool:
        print(f"Measuring {', '.join(keys)}", flush=True)
        try:
            merge(result, action())
            return True
        except Exception as error:  # One lost value must not lose the others; its reason is reported.
            reason = f"{type(error).__name__}: {error}".replace(str(rig.work), "<work>").replace("\n", " ")[:600]
            print(f"Not measured: {reason}", flush=True)
            result["notMeasured"].update({key: reason for key in keys if key not in result})
            return False

    requests = [f"requestsPerHour.{tool}" for tool in fixtures.MEASURED_TOOLS]
    profile: dict[str, Path] = {}

    def steady() -> dict:
        home = rig.profile("steady")
        with Session(rig, home) as session:
            session.finish_first_run()
            profile["home"] = home
            time.sleep(settle)
            start = time.time()
            attempt(["idleCpuPercent", "idleRssMiB"], lambda: measure_idle(session, idle))
            attempt(requests, lambda: measure_requests(session, start, hour))
        return {}

    attempt([*requests, "idleCpuPercent", "idleRssMiB"], steady)
    if "home" not in profile:
        reason = "the app's first run did not finish"
        result["notMeasured"].update({"firstCodexReadingMs": reason, "manualRefreshMs": reason})
        return
    attempt(["firstCodexReadingMs"], lambda: measure_engine_start(rig, profile["home"]))
    settings = profile["home"] / "Library/Application Support/ModelPlan/settings.json"
    attempt(["manualRefreshMs"], lambda: measure_manual_refresh(rig, settings))
    if "firstCodexReadingMs" in result:
        result["startupComparisons"] = compare_startup(rig, profile["home"])


def new_result(sha: str) -> dict:
    return {"notMeasured": {f"requestsPerHour.{tool}": reason for tool, reason in fixtures.UNMEASURED_TOOLS.items()},
            "samples": {}, "sha": sha, "subjectSHA": sha, "workflowSHA": os.environ.get("GITHUB_SHA")}


def failed_keys(result: dict) -> list[str]:
    """Values this job is meant to deliver but did not."""
    return sorted(set(result["notMeasured"]) - set(new_result("")["notMeasured"]))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    archives = commands.add_parser("archives")
    archives.add_argument("--subject", type=Path, required=True)
    archives.add_argument("--out", type=Path, required=True)
    run = commands.add_parser("measure")
    for name in ("app", "helper", "codex-fixture", "work", "out"):
        run.add_argument("--" + name, type=Path, required=True)
    run.add_argument("--sha", required=True)
    run.add_argument("--settle-seconds", type=int, default=SETTLE_SECONDS)
    run.add_argument("--idle-seconds", type=int, default=IDLE_SECONDS)
    run.add_argument("--request-seconds", type=int, default=REQUEST_SECONDS)
    args = parser.parse_args()
    if args.command == "archives":
        build_archives(args.subject.resolve(), args.out)
        return 0
    if os.environ.get("RUNNER_ENVIRONMENT") != "github-hosted":
        raise SystemExit("refusing to post input here: this tool is for GitHub-hosted runners only")
    if args.request_seconds != REQUEST_SECONDS or args.idle_seconds != IDLE_SECONDS:
        print("Shortened windows: these values are not comparable with the budgets", flush=True)
    note = script_note(args.sha, os.environ.get("GITHUB_SHA"))
    if note:
        print(note, flush=True)
    result = new_result(args.sha)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    try:
        result["environment"] = {
            "macOS": platform.mac_ver()[0], "architecture": platform.machine(),
            "appSHA256": hashlib.sha256((args.app / "Contents/MacOS" / walk.read_bundle(args.app)["CFBundleExecutable"])
                                        .read_bytes()).hexdigest(),
            "engineSHA256": hashlib.sha256((args.app / "Contents/Helpers/modelplan").read_bytes()).hexdigest()}
        measure(Rig(args.app, args.helper, args.codex_fixture, args.work, args.out), result,
                args.settle_seconds, args.idle_seconds, args.request_seconds)
    finally:
        args.out.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    for key in failed_keys(result):
        print(f"Not measured: {key}: {result['notMeasured'][key]}", file=sys.stderr)
    return int(bool(failed_keys(result)))


if __name__ == "__main__":
    sys.exit(main())
