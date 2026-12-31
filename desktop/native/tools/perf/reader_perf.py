#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""WP-17 reader and engine measurements. See docs/mac-ci.md for reproduction."""
from __future__ import annotations

import argparse
from datetime import datetime, timedelta, timezone
import json
import math
import os
from pathlib import Path
import select
import shutil
import subprocess
import sys
import tempfile
import time

from packaged_fixtures import UNMEASURED_TOOLS
from perf_report import REQUIRED, IDLE_SECONDS, fmt, stats, write_summary

TOOLS = ("antigravity", "claude", "codex", "copilot", "kiro", "zai")
REQUESTS_PER_HOUR = 12
AUTOMATIC_VIEWS_PER_DAY = 288
# P90 wall times tolerate substantial contention on shared runners. Idle CPU
# is process time, and RSS is the maximum sampled while the subscribed engine idles.
LIMITS = {
    "manualRefreshMs": ("Manual Codex refresh to fixture response, p90 (ms)", 500),
    "firstCodexReadingMs": ("Engine start to fixture-backed Codex quota, p90 (ms)", 2000),
    "idleCpuMs": ("Idle engine CPU (ms per 60 s)", 1500),
    "idleRssMiB": ("Idle engine peak sampled RSS (MiB)", 96),
}
MAC_IDLE_SECONDS = 30 * 60
# Prospective package ceilings, using the existing scheduler cadence and cockpit
# CPU budget, with headroom for the native shell, WebKit and credential handoff.
PACKAGE_LIMITS = {
    **{f"requestsPerHour.{tool}": (f"{tool} automatic requests per hour", REQUESTS_PER_HOUR)
       for tool in TOOLS},
    "idleCpuPercent": ("Packaged process tree mean CPU (% of one core, 30 min)", 10),
    "idleRssMiB": ("Packaged process tree peak sampled RSS (MiB, 30 min)", 512),
    "manualRefreshMs": ("Packaged manual refresh p90 (ms)", 5000),
    "firstCodexReadingMs": ("Packaged engine start to current rows p90 (ms)", 2000),
}
ACCOUNTING_FIXTURE = Path(__file__).resolve().parents[4] / (
    "cli/internal/speed/testdata/accounting/sessions/2026/11/16/rollout-redacted.jsonl"
)
CODEX_PLAN = "plus"
WINDOW_MINUTES = 300
USED_PERCENT = 23


def seed_quota(codex: Path) -> tuple[str, str]:
    observed = datetime.now(timezone.utc).replace(microsecond=0)
    reset = observed + timedelta(hours=3)
    observed_at = observed.strftime("%Y-%m-%dT%H:%M:%SZ")
    reset_at = reset.strftime("%Y-%m-%dT%H:%M:%SZ")
    day = codex / "sessions" / observed.strftime("%Y/%m/%d")
    day.mkdir(parents=True, exist_ok=True)
    event = {
        "timestamp": observed_at,
        "type": "event_msg",
        "payload": {
            "type": "token_count",
            "rate_limits": {
                "limit_id": "codex",
                "plan_type": CODEX_PLAN,
                "primary": {
                    "window_minutes": WINDOW_MINUTES,
                    "used_percent": USED_PERCENT,
                    "resets_at": int(reset.timestamp()),
                },
            },
        },
    }
    (day / "rollout-wp17-quota.jsonl").write_text(json.dumps(event) + "\n", encoding="utf-8")
    return observed_at, reset_at


def has_fixture_reading(rows: list[dict], observed_at: str, reset_at: str) -> bool:
    for row in rows:
        if row["id"] != "codex" or row["state"] != "fresh":
            continue
        for account in row["accounts"]:
            if (account["route"] != "local_log" or account["plan"]["id"] != CODEX_PLAN
                    or account["valueState"] != "current" or account["observedAt"] != observed_at):
                continue
            if any(window["role"] == "session" and window["current"] is True
                   and window["durationSeconds"] == WINDOW_MINUTES * 60
                   and window["remainingPercent"] == 100 - USED_PERCENT
                   and window["resetsAt"] == reset_at for window in account["windows"]):
                return True
    return False


def first_rows(proc: subprocess.Popen, observed_at: str, reset_at: str) -> None:
    pending = b""
    for request_id, method, params in (
        (1, "initialize", {"sessionId": "wp17-perf", "protocolVersion": "1.0",
                           "appVersion": "test", "capabilities": ["rows"]}),
        (2, "rows/subscribe", {}),
    ):
        request = {"jsonrpc": "2.0", "id": request_id, "method": method, "params": params}
        proc.stdin.write((json.dumps(request) + "\n").encode())
        proc.stdin.flush()
        deadline = time.monotonic() + 30
        while True:
            line, sep, rest = pending.partition(b"\n")
            if not sep:
                remaining = deadline - time.monotonic()
                if remaining <= 0 or not select.select([proc.stdout], [], [], remaining)[0]:
                    raise RuntimeError(f"{method} timed out")
                chunk = os.read(proc.stdout.fileno(), 65536)
                if not chunk:
                    raise RuntimeError(f"engine exited before {method}")
                pending += chunk
                continue
            pending = rest
            reply = json.loads(line)
            if reply.get("id") != request_id:
                continue
            data = reply["result"]["data"]
            if method == "rows/subscribe":
                rows = data["projection"]["rows"]
                if not has_fixture_reading(rows, observed_at, reset_at):
                    raise RuntimeError("initial projection has no matching synthetic Codex quota reading")
            break


def process_usage(pid: int) -> tuple[float, float]:
    if sys.platform == "darwin":
        # BSD ps reports accumulated user+system time as minutes:seconds
        # (or hours:minutes:seconds), and resident memory in KiB.
        output = subprocess.check_output(
            ["/bin/ps", "-p", str(pid), "-o", "time=", "-o", "rss="], text=True)
        return parse_mac_usage(output)
    # Fields after the parenthesized process name begin with state (field 3).
    fields = Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()
    cpu_ms = (int(fields[11]) + int(fields[12])) * 1000 / os.sysconf("SC_CLK_TCK")
    rss_mib = int(fields[21]) * os.sysconf("SC_PAGE_SIZE") / (1024 * 1024)
    return cpu_ms, rss_mib


def parse_mac_usage(output: str) -> tuple[float, float]:
    cpu, rss = output.split()
    elapsed = 0.0
    for part in cpu.split(":"):
        elapsed = elapsed * 60 + float(part)
    return elapsed * 1000, int(rss) / 1024


def require_running(proc: subprocess.Popen) -> None:
    exit_code = proc.poll()
    if exit_code is not None:
        raise RuntimeError(f"engine exited before stdin closed (exit code {exit_code})")


def measure_engine(engine: Path, idle_seconds: int | None = None) -> dict:
    first_codex_reading_ms = []
    for attempt in range(REQUIRED):
        with tempfile.TemporaryDirectory(prefix="wp17-engine-") as directory:
            home = Path(directory)
            codex = home / ".codex"
            rollout = codex / "sessions/2026/11/16" / ACCOUNTING_FIXTURE.name
            rollout.parent.mkdir(parents=True)
            shutil.copyfile(ACCOUNTING_FIXTURE, rollout)
            observed_at, reset_at = seed_quota(codex)
            env = {"HOME": directory, "PATH": str(home / "bin"), "CODEX_HOME": str(codex),
                   "MODELPLAN_CACHE": str(home / "cache"),
                   "MODELPLAN_BASE": "http://127.0.0.1:1", "MODELPLAN_AIHOT_BASE": "http://127.0.0.1:1"}
            started = time.monotonic()
            with subprocess.Popen([engine, "app-server", "--offline"], env=env,
                                  stdin=subprocess.PIPE, stdout=subprocess.PIPE) as proc:
                try:
                    first_rows(proc, observed_at, reset_at)
                    first_codex_reading_ms.append((time.monotonic() - started) * 1000)
                    if attempt == REQUIRED - 1:
                        idle = measure_idle(proc, idle_seconds)
                    require_running(proc)
                finally:
                    proc.stdin.close()
                    try:
                        proc.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        proc.kill()
                        proc.wait()
                        raise
                if proc.returncode:
                    raise RuntimeError(f"engine exit code {proc.returncode}")
    return {"firstCodexReadingMs": stats(first_codex_reading_ms),
            "firstCodexReadingSamplesMs": first_codex_reading_ms, **idle}


def measure_idle(proc: subprocess.Popen, idle_seconds: int | None = None) -> dict:
    idle_seconds = IDLE_SECONDS if idle_seconds is None else idle_seconds
    time.sleep(2)  # Let startup activity settle before taking the first idle sample.
    started = time.monotonic()
    require_running(proc)
    initial_cpu, rss = process_usage(proc.pid)
    for second in range(1, idle_seconds + 1):
        time.sleep(max(0, started + second - time.monotonic()))
        require_running(proc)
        # Drain unsolicited row updates so the subscribed engine cannot block
        # on a full pipe during the longer macOS idle window.
        if sys.platform == "darwin":
            while select.select([proc.stdout], [], [], 0)[0]:
                if not os.read(proc.stdout.fileno(), 65536):
                    raise RuntimeError("engine stdout closed during idle measurement")
        cpu, current_rss = process_usage(proc.pid)
        rss = max(rss, current_rss)
    elapsed = time.monotonic() - started
    return {"idleSeconds": elapsed, "idleCpuMs": cpu - initial_cpu, "idleRssMiB": rss}


def read_scheduler(path: Path) -> dict:
    result = json.loads(path.read_text())
    hourly = result["requestsPerHour"]
    if set(hourly) != set(TOOLS) or any(len(counts) != 24 for counts in hourly.values()):
        raise ValueError("expected 24 virtual hours for each of the six tools")
    manual = stats(result["manualRefreshMs"])
    if manual["n"] < REQUIRED:
        raise ValueError(f"expected {REQUIRED} manual refresh samples")
    return {**result, "manualRefreshSamplesMs": result["manualRefreshMs"], "manualRefreshMs": manual}


def summarize(current: dict, baseline: dict | None, idle_seconds: int = IDLE_SECONDS) -> tuple[list[dict], str]:
    checks = []

    def check(label: str, measured, before, budget: int, status: bool, exact: bool = False) -> None:
        checks.append({"measurement": label, "before": before, "measured": measured, "budget": budget,
                       "rule": "exact" if exact else "at most", "status": "within" if status else "over"})

    def span(counts: list[int]) -> str:
        low, high = min(counts), max(counts)
        return str(low) if low == high else f"{low}–{high}"

    for tool in TOOLS:
        counts = current["requestsPerHour"][tool]
        check(f"{tool} synthetic requests per hour", span(counts),
              span(baseline["requestsPerHour"][tool]) if baseline else None,
              REQUESTS_PER_HOUR, all(count == REQUESTS_PER_HOUR for count in counts), exact=True)
    views = current["automaticViews"]
    check("Automatic scheduler backend views per day", views, baseline["automaticViews"] if baseline else None,
          AUTOMATIC_VIEWS_PER_DAY, views == AUTOMATIC_VIEWS_PER_DAY, exact=True)
    for key, (label, limit) in LIMITS.items():
        if key == "idleCpuMs" and idle_seconds != IDLE_SECONDS:
            label = f"Idle engine CPU (ms per {idle_seconds} s)"
            limit *= idle_seconds / IDLE_SECONDS
        value = current[key]["p90"] if key in ("manualRefreshMs", "firstCodexReadingMs") else current[key]
        old = (baseline[key]["p90"] if isinstance(baseline[key], dict) else baseline[key]) if baseline else None
        check(label, value, old, limit, value <= limit)

    platform = "macOS" if sys.platform == "darwin" else "Linux"
    return checks, render_checks(checks, f"WP-17 {platform} reader and engine measurements")


def render_checks(checks: list[dict], title: str, *, show_before: bool = True) -> str:
    heading = " Before |" if show_before else ""
    alignment = "---:|" if show_before else ""
    lines = [f"## {title}", "",
             f"| Measurement |{heading} Measured | Budget | Status |",
             f"|---|{alignment}---:|---:|---|"]
    for item in checks:
        before, measured = item["before"], item["measured"]
        old = before if isinstance(before, str) else fmt(before)
        value = measured if isinstance(measured, str) else fmt(measured)
        operator = "=" if item["rule"] == "exact" else "≤"
        previous = f" {old} |" if show_before else ""
        lines.append(f"| {item['measurement']} |{previous} {value} | {operator} {item['budget']} | {item['status']} |")
    return "\n".join(lines) + "\n"


def compare_package(current: dict, baseline: dict | None = None) -> tuple[list[dict], str]:
    checks = []
    for key, (label, limit) in PACKAGE_LIMITS.items():
        value = current.get(key)
        valid = type(value) in (int, float) and math.isfinite(value) and value >= 0
        old = (baseline or {}).get(key)
        if type(old) not in (int, float) or not math.isfinite(old) or old < 0:
            old = None
        status = ("within" if value <= limit else "over") if valid else "missing"
        if baseline is not None and old is None:
            status = "missing"
        checks.append({"measurement": label, "before": old, "measured": value if valid else None,
                       "budget": limit, "rule": "at most", "status": status})
    return checks, render_checks(checks, "WP-17 packaged Mac app measurements", show_before=baseline is not None)


def missing_reasons(current: dict, baseline: dict | None) -> str:
    """Why a packaged value is missing, one line per distinct reason."""
    grouped: dict[tuple[str, str], list[str]] = {}
    for column, values in (("Measured", current), ("Before", baseline or {})):
        reasons = values.get("notMeasured")
        for key, reason in (reasons if isinstance(reasons, dict) else {}).items():
            if key in PACKAGE_LIMITS and key not in values:
                grouped.setdefault((column, str(reason).replace("\n", " ")), []).append(PACKAGE_LIMITS[key][0])
    if not grouped:
        return ""
    return "\nNot measured:\n\n" + "".join(
        f"- {column}: {', '.join(labels)}: {reason}\n" for (column, reason), labels in grouped.items())


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dir", type=Path, required=True)
    parser.add_argument("--engine", type=Path)
    parser.add_argument("--packaged", type=Path, help="JSON of packaged-app measurements keyed by PACKAGE_LIMITS")
    parser.add_argument("--baseline-packaged", type=Path)
    parser.add_argument("--scheduler", type=Path)
    parser.add_argument("--baseline-engine", type=Path)
    parser.add_argument("--baseline-scheduler", type=Path)
    parser.add_argument("--report-only", action="store_true")
    parser.add_argument("--packaged-collect", action="store_true",
                        help="with --packaged: print the table without judging it, while the budgets await first numbers")
    parser.add_argument("--packaged-hosted", action="store_true",
                        help="check one hosted package, allowing only the documented fixture gaps")
    parser.add_argument("--meta", nargs="*", default=[])
    args = parser.parse_args()
    if args.packaged_hosted and (not args.packaged or args.baseline_packaged or args.packaged_collect or args.report_only):
        parser.error("--packaged-hosted requires --packaged alone")
    if args.packaged:
        if args.engine or args.scheduler or args.baseline_engine or args.baseline_scheduler:
            parser.error("package comparison and fixture measurements are separate modes")
        current = json.loads(args.packaged.read_text())
        baseline = None
        if args.baseline_packaged:
            try:
                baseline = json.loads(args.baseline_packaged.read_text())
            except ValueError:
                pass
            if not isinstance(baseline, dict):
                parser.error("--baseline-packaged must contain a JSON object")
        checks, table = compare_package(current, baseline)
        table += missing_reasons(current, baseline)
        meta = dict(item.split("=", 1) for item in args.meta)
        if baseline is not None:
            table += f"\nBefore commit: {meta.get('baselineSha', 'open')}  \n"
            table += f"After commit: {meta.get('sha', 'open')}\n"
        else:
            table += f"\nCommit: {meta.get('sha', 'open')}\n"
        result = {"schema": 2, "meta": meta,
                  "baseline": baseline, "current": current, "budgetCheck": checks}
        args.dir.mkdir(parents=True, exist_ok=True)
        write_summary(args.dir, "packaged-reader-perf-summary", result, table)
        print(table, end="")
        if args.packaged_collect:
            return 0
        if args.packaged_hosted:
            reasons = current.get("notMeasured")
            for key, check in zip(PACKAGE_LIMITS, checks):
                if check["status"] == "within":
                    continue
                tool = key.removeprefix("requestsPerHour.")
                if (key in current or tool not in UNMEASURED_TOOLS or
                        not isinstance(reasons, dict) or reasons.get(key) != UNMEASURED_TOOLS[tool]):
                    return 1
            return 0
        return int(any(c["status"] == "missing" or
                       (c["status"] == "over" and not args.report_only) for c in checks))
    if args.baseline_packaged or args.packaged_collect or not args.engine or not args.scheduler:
        parser.error("supply --engine and --scheduler or --packaged")
    if sys.platform not in ("linux", "darwin"):
        parser.error("engine process measurements require Linux or macOS")
    idle_seconds = MAC_IDLE_SECONDS if sys.platform == "darwin" else IDLE_SECONDS
    if bool(args.baseline_engine) != bool(args.baseline_scheduler):
        parser.error("supply both baseline paths")
    baseline = None
    if args.baseline_engine:
        baseline = {**measure_engine(args.baseline_engine.resolve(), idle_seconds), **read_scheduler(args.baseline_scheduler)}
    current = {**measure_engine(args.engine.resolve(), idle_seconds), **read_scheduler(args.scheduler)}
    checks, table = summarize(current, baseline, idle_seconds)
    result = {"schema": 2, "meta": dict(item.split("=", 1) for item in args.meta),
              "baseline": baseline, "current": current, "budgetCheck": checks}
    args.dir.mkdir(parents=True, exist_ok=True)
    if sys.platform == "darwin":
        table += "\nThe packaged app is measured in its own job of this workflow; see docs/mac-ci.md.\n"
    write_summary(args.dir, "reader-perf-summary", result, table)
    print(table, end="")
    return int(not args.report_only and any(c["status"] == "over" for c in checks))


if __name__ == "__main__":
    sys.exit(main())
