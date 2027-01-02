# SPDX-License-Identifier: MIT
"""Require a complete capture set with the recorded subject, harness and PNG digests."""

import hashlib
import json
import os
import sys
from pathlib import Path

output = Path(os.environ["MODELPLAN_DESIGN_CAPTURE_OUT"])
variants = [f"{finish}-{locale}" for finish in ("silver", "black") for locale in ("en-US", "zh-CN")]
scenarios = [
    "general-current", "general-checking", "general-available", "general-automatic-off",
    "general-updater-unavailable", "general-after-read", "general-failed", "diagnostics",
    "menubar-unread", "menubar-read",
] + [f"te-deck-{state}" for state in ("closed-unread", "alerts-unread", "alerts-summary", "closed-read", "alerts-read")]
expected = {f"{scenario}-{variant}" for scenario in scenarios for variant in variants}
if sys.argv[1:] == ["--picture-names"]:
    for scenario in sorted(expected):
        print(f"{scenario}.png")
    sys.exit(0)
manifest = json.loads((output / "manifest.json").read_text())
head = os.environ["MODELPLAN_DESIGN_CAPTURE_SHA"]
pr = int(os.environ["MODELPLAN_DESIGN_CAPTURE_PR"])
attempt = int(os.environ["GITHUB_RUN_ATTEMPT"])
if (manifest["subjectPR"], manifest["headSHA"], manifest["harnessSHA"], manifest["runAttempt"]) != (
    pr, head, os.environ["MODELPLAN_DESIGN_CAPTURE_HARNESS_SHA"], attempt
):
    raise SystemExit("Capture manifest does not match the verified run")
captures = manifest["captures"]
if len(captures) != len(expected) or {item["scenarioID"] for item in captures} != expected:
    raise SystemExit("Capture manifest does not cover every pilot scenario exactly once")
if {path.name for path in output.glob("*.png")} != {f"{scenario}.png" for scenario in expected}:
    raise SystemExit("Capture directory does not match the pilot inventory")
for item in captures:
    scenario = item["scenarioID"]
    finish = "black" if "-black-" in scenario else "silver"
    locale = "zh-CN" if scenario.endswith("-zh-CN") else "en-US"
    dark = finish == "black"
    # The Deck's production host always uses Dark Aqua. Its independent finish
    # is chosen by the cockpit theme and read from the rendered page.
    appearance = "NSAppearanceNameDarkAqua" if dark or scenario.startswith("te-deck-") else "NSAppearanceNameAqua"
    if (item["headSHA"], item["runAttempt"], item["appearance"], item["locale"]) != (head, attempt, appearance, locale):
        raise SystemExit(f"{scenario}: capture metadata does not match its scenario (AppKit appearance: {item['appearance']})")
    if scenario.startswith("te-") and item.get("teFinish") != finish:
        raise SystemExit(f"{scenario}: rendered TE finish does not match its scenario")
    name = f"{scenario}.png"
    digest = hashlib.sha256((output / name).read_bytes()).hexdigest()
    if item["sha256"] != {name: digest}:
        raise SystemExit(f"{scenario}: PNG digest does not match its manifest")
