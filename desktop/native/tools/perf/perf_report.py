#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""WP-17 (G3-123): one JSON summary and one markdown table from the automated cockpit measurement.

Reads the files CockpitPerfMeasurementTests (CommunityCockpitEntryTests.testWP17...) wrote into --dir:

  cold-start.log   `timing launch stage=...` lines, one run per cold start (starts at stage=main)
  attached.log     the app's own `timing open ...` / `timing close ...` lines, one cycle after another
  detached-1.log through detached-4.log   four batches of ten detached cycles
  idle-cpu.txt     `<second> <pid> <%cpu> <label>` per process per second (100 = one core), cockpit open and idle

and uses summarize_timing.py for the stage samples. Writes perf-summary.json and perf-summary.md next to them, prints the
markdown, and exits 1 when a measurement is incomplete (fewer than ten samples for a required stage, an incomplete
detached batch, fewer than 60 idle seconds, a missing file) or a number is over budget (D653: one "PERF OVER BUDGET" line per
metric on stderr). --report-only prints the numbers and the over-budget lines but exits 0 for them (measurement problems still
fail). The budget values are CKP-SHELL-19/53/54 (G3-123): they are not changed here.

The Rocket 3D porthole items (12 fps cap, 0 frames closed, idle CPU while open) are not budgeted any more: the TE skin has no
porthole (D864). Cold start, open/close, idle CPU and the TE numbers (D714) remain; a TE number this run did not write is
listed in the report as not measured, so nobody reads its absence as a pass.

  perf_report.py --dir <dir> [--cores N] [--meta key=value ...] [--report-only]
"""
from __future__ import annotations

import argparse
import json
import math
import os
import statistics
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import summarize_timing  # noqa: E402

REQUIRED = 10
DETACHED_BATCHES = 4
IDLE_SECONDS = 60
BUDGETS = {"visibleMs": 200, "animationMs": 400, "idleCpuPercent": 10}
# D714 / D696 (TE): the TE surfaces' own numbers, from te-motion.txt (`<metric> <value>` per sample) and te-deck-idle-cpu.txt
# (the idle-cpu.txt format, TE Deck open and idle). The motion budgets are the spec 4 durations plus 70 ms of scheduling
# slack; the idle budget is the cockpit's (D653); the widget redraw budget is one 60 Hz frame's quarter. Missing files
# are listed as not measured (the TE skin is selectable only once #1685 lands), never a measurement problem.
TE_MOTION = {"glance-open": ("Glance open, animation complete (ms)", 250), "glance-close": ("Glance close, gone (ms)", 230),
             "deck-open": ("Deck open, animation complete (ms)", 250), "deck-close": ("Deck close, gone (ms)", 230),
             "widget-redraw": ("widget redraw (ms per redraw)", 4)}
TE_IDLE_BUDGET = 10
# (json key, stage name in the log)
COLD_STAGES = [("engineHandshake", "engine-handshake"), ("firstRendered", "first-rendered"),
               ("firstRenderedWithData", "first-rendered-with-data")]
OPEN_STAGES = [("windowVisible", "window-visible"), ("pageRendered", "page-rendered"), ("animationComplete", "animation-complete")]
CLOSE_STAGES = [("gone", "gone")]
OPEN_LABELS = {"windowVisible": "visible", "pageRendered": "rendered", "animationComplete": "animation complete"}


def percentile(samples: list, pct: float):
    """Nearest rank: the smallest sample with at least pct percent of the samples at or below it."""
    ordered = sorted(samples)
    return ordered[max(0, math.ceil(pct / 100 * len(ordered)) - 1)]


def stats(samples: list) -> dict:
    if not samples:
        return {"n": 0, "min": None, "median": None, "p90": None, "max": None}
    return {"n": len(samples), "min": min(samples), "median": statistics.median(samples),
            "p90": percentile(samples, 90), "max": max(samples)}


def build(directory: str, cores: int = 0, meta: dict | None = None) -> dict:
    problems: list[str] = []

    def timing(name: str, *, optional: bool = False) -> dict:
        path = os.path.join(directory, name)
        if not os.path.exists(path):
            if not optional:
                problems.append(f"{name} is missing")
            return {}
        return summarize_timing.stage_samples([path])

    def pick(groups: dict, group: str, stage: str) -> list:
        return list(groups.get(group, {}).get(stage, []))

    sections: dict = {}
    cold = timing("cold-start.log")
    sections["coldStart"] = {}
    for key, stage in COLD_STAGES:
        row = sections["coldStart"][key] = stats(pick(cold, "launch", stage))
        if key == "firstRenderedWithData" and os.path.exists(os.path.join(directory, "cold-start.log")) and row["n"] < REQUIRED:
            problems.append(f"coldStart first-rendered-with-data: n={row['n']} < {REQUIRED}")
    batches = [timing(f"detached-{i}.log", optional=True) for i in range(1, DETACHED_BATCHES + 1)]
    batch_animation = [pick(batch, "open", "animation-complete") for batch in batches]
    detached_problems = []
    for i, batch in enumerate(batches, 1):
        animation = len(batch_animation[i - 1])
        visible = len(pick(batch, "open", "window-visible"))
        gone = len(pick(batch, "close", "gone"))
        if animation != REQUIRED:
            detached_problems.append(f"detached measurement incomplete: batch {i} has {animation} animation samples; expected {REQUIRED}")
        elif visible != REQUIRED or gone != REQUIRED:
            detached_problems.append(f"detached measurement incomplete: batch {i} has {visible} visible and {gone} close samples; expected {REQUIRED} each")
    problems.extend(detached_problems)

    # Archived logs still provide descriptive statistics but cannot satisfy the batch gate.
    detached = batches if any(batches) else [timing("detached.log", optional=True)]
    attached_present = os.path.exists(os.path.join(directory, "attached.log"))
    for scenario, logs in (("attached", [timing("attached.log")]), ("detached", detached)):
        sections[scenario] = {"open": {}, "close": {}}
        check_minimum = scenario == "attached" and attached_present
        for key, stage in OPEN_STAGES:
            row = sections[scenario]["open"][key] = stats([sample for log in logs for sample in pick(log, "open", stage)])
            if check_minimum and key in ("windowVisible", "animationComplete") and row["n"] < REQUIRED:
                problems.append(f"{scenario} open {stage}: n={row['n']} < {REQUIRED}")
        for key, stage in CLOSE_STAGES:
            row = sections[scenario]["close"][key] = stats([sample for log in logs for sample in pick(log, "close", stage)])
            if check_minimum and row["n"] < REQUIRED:
                problems.append(f"{scenario} close {stage}: n={row['n']} < {REQUIRED}")
    sections["detached"]["batchAnimationMs"] = batch_animation
    idle_path = os.path.join(directory, "idle-cpu.txt")
    if os.path.exists(idle_path):
        result = summarize_timing.cpu([idle_path], cores)
        sections["idleCpu"] = {"samples": result["samples"], "meanPercent": result["totalMeanPercent"],
                               "maxPercent": result["totalMaxPercent"], "commands": result["commands"]}
        if result["samples"] < IDLE_SECONDS:
            problems.append(f"idle CPU: {result['samples']} samples < {IDLE_SECONDS}")
    else:
        problems.append("idle-cpu.txt is missing")
        sections["idleCpu"] = {"samples": 0, "meanPercent": None, "maxPercent": None, "commands": []}

    checks = []

    def check(name: str, statistic: str, value, budget: float) -> None:
        if value is not None:
            checks.append({"name": name, "statistic": statistic, "value": value, "budget": budget,
                           "status": "within" if value <= budget else "over"})

    for scenario in ("attached", "detached"):
        if scenario == "detached" and detached_problems:
            continue
        for key, label, budget in (("windowVisible", "visible", BUDGETS["visibleMs"]), ("animationComplete", "animation", BUDGETS["animationMs"])):
            row = sections[scenario]["open"][key]
            check(f"{scenario} {label} ms", "median", row["median"], budget)
            check(f"{scenario} {label} ms", "p90", row["p90"], budget)
    check("idle CPU %", "mean", sections["idleCpu"]["meanPercent"], BUDGETS["idleCpuPercent"])
    te = sections["te"] = {"motion": {}, "idleCpu": None}
    motion_path = os.path.join(directory, "te-motion.txt")
    if os.path.exists(motion_path):
        samples: dict = {}
        with open(motion_path, encoding="utf-8") as handle:
            for line in handle:
                parts = line.split()
                if len(parts) == 2 and parts[0] in TE_MOTION:
                    try:
                        samples.setdefault(parts[0], []).append(float(parts[1]))
                    except ValueError:
                        problems.append(f"te-motion.txt: unreadable value {parts[1]!r}")
        for key, (label, budget) in TE_MOTION.items():
            row = te["motion"][key] = stats(samples.get(key, []))
            if row["n"]:
                if row["n"] < REQUIRED:
                    problems.append(f"TE {key}: n={row['n']} < {REQUIRED}")
                check(f"TE {label}", "median", row["median"], budget)
                check(f"TE {label}", "p90", row["p90"], budget)
    te_idle = os.path.join(directory, "te-deck-idle-cpu.txt")
    if os.path.exists(te_idle):
        result = summarize_timing.cpu([te_idle], cores)
        te["idleCpu"] = {"samples": result["samples"], "meanPercent": result["totalMeanPercent"], "maxPercent": result["totalMaxPercent"]}
        if result["samples"] < IDLE_SECONDS:
            problems.append(f"TE idle CPU: {result['samples']} samples < {IDLE_SECONDS}")
        check("TE Deck idle CPU %", "mean", te["idleCpu"]["meanPercent"], TE_IDLE_BUDGET)
    return {"schema": 1, "required": REQUIRED, "budgets": BUDGETS, "meta": meta or {}, "sections": sections,
            "budgetCheck": checks, "problems": problems}


def unmeasured(result: dict) -> list:
    """Every TE number this run did not write (D714)."""
    te = result["sections"].get("te", {})
    missing = [f"TE: {label}" for key, (label, _) in TE_MOTION.items() if not te.get("motion", {}).get(key, {}).get("n")]
    if not te.get("idleCpu"):
        missing.append("TE: Deck open and idle, CPU %")
    return missing


def over_budget(result: dict) -> list:
    """One line per metric that is over its budget, naming the statistic, the measured value and the budget."""
    return [f"PERF OVER BUDGET: {c['name']} {c['statistic']} = {fmt(c['value'])} > budget {fmt(c['budget'])}"
            for c in result["budgetCheck"] if c["status"] == "over"]


def fmt(value) -> str:
    if value is None:
        return "-"
    return str(int(value)) if float(value).is_integer() else f"{value:.1f}"


def markdown(result: dict) -> str:
    sections = result["sections"]
    lines = ["## WP-17 cockpit measurement (budgets enforced, D653)", ""]
    meta = result.get("meta") or {}
    if meta:
        lines += [", ".join(f"{k}={v}" for k, v in meta.items()), ""]
    lines += ["| measurement | n | median | p90 | min | max |", "|---|---:|---:|---:|---:|---:|"]

    def row(label: str, s: dict) -> None:
        lines.append(f"| {label} | {s['n']} | {fmt(s['median'])} | {fmt(s['p90'])} | {fmt(s['min'])} | {fmt(s['max'])} |")

    for key, stage in COLD_STAGES:
        row(f"cold start: {stage} (ms from launch)", sections["coldStart"][key])
    for scenario in ("attached", "detached"):
        for key, _ in OPEN_STAGES:
            row(f"{scenario} open: {OPEN_LABELS[key]} (ms)", sections[scenario]["open"][key])
        row(f"{scenario} close: gone (ms)", sections[scenario]["close"]["gone"])
    idle = sections["idleCpu"]
    lines += [f"| idle CPU, cockpit open (% of one core, per second) | {idle['samples']} | {fmt(idle['meanPercent'])} (mean) | - | - | {fmt(idle['maxPercent'])} |"]
    te = sections.get("te", {})
    for key, (label, _) in TE_MOTION.items():
        s = te.get("motion", {}).get(key)
        if s and s["n"]:
            row(label, s)
    if te.get("idleCpu"):
        t = te["idleCpu"]
        lines.append(f"| TE Deck idle CPU (% of one core, per second) | {t['samples']} | {fmt(t['meanPercent'])} (mean) | - | - | {fmt(t['maxPercent'])} |")
    lines.append("")
    lines += ["| budget | statistic | measured | budget | |", "|---|---|---:|---:|---|"]
    for c in result["budgetCheck"]:
        lines.append(f"| {c['name']} | {c['statistic']} | {fmt(c['value'])} | budget {fmt(c['budget'])} | {c['status']} |")
    batches = sections["detached"].get("batchAnimationMs", [])
    if batches:
        lines += ["", "| detached batch | n | animation samples (ms, in cycle order) |", "|---:|---:|---|"]
        for i, samples in enumerate(batches, 1):
            timings = ", ".join(map(fmt, samples)) or "-"
            lines.append(f"| {i} | {len(samples)} | {timings} |")
    over = over_budget(result)
    if over:
        lines += ["", "Over budget:"] + [f"- {line}" for line in over]
    if result["problems"]:
        lines += ["", "Measurement problems:"] + [f"- {p}" for p in result["problems"]]
    missing = unmeasured(result)
    if missing:
        lines += ["", "Not measured by this harness:"] + [f"- {item}" for item in missing]
    return "\n".join(lines) + "\n"


def write_summary(directory, stem: str, result: dict, table: str) -> None:
    with open(os.path.join(directory, stem + ".json"), "w", encoding="utf-8") as handle:
        json.dump(result, handle, indent=2)
        handle.write("\n")
    with open(os.path.join(directory, stem + ".md"), "w", encoding="utf-8") as handle:
        handle.write(table)


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--dir", required=True)
    parser.add_argument("--cores", type=int, default=0)
    parser.add_argument("--meta", nargs="*", default=[], help="key=value pairs recorded in the summary (runner, commit ...)")
    parser.add_argument("--report-only", action="store_true", help="do not fail on an over-budget number (measurement problems still fail)")
    args = parser.parse_args(argv)
    meta = dict(item.split("=", 1) for item in args.meta if "=" in item)
    result = build(args.dir, args.cores, meta)
    text = markdown(result)
    write_summary(args.dir, "perf-summary", result, text)
    print(text, end="")
    over = over_budget(result)
    for line in over:
        print(line, file=sys.stderr)
    return 1 if result["problems"] or (over and not args.report_only) else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
