# SPDX-License-Identifier: MIT
"""Verify the edge-case native captures against the registered inventory."""
import hashlib
import json
import os
import subprocess
from pathlib import Path

output = Path(os.environ["MODELPLAN_DESIGN_CAPTURE_OUT"])
manifest = json.loads((output / "manifest.json").read_text())
ci = Path(__file__).resolve().parent.parent
planner = os.environ.get("MODELPLAN_DESIGN_CAPTURE_PLANNER", ci.parents[3] / "scripts/design-captures-plan.mjs")
outputs = json.loads(subprocess.check_output(["node", planner, ci / "design-captures.d", "--outputs", output.name]))
expected = {name for name in outputs if name.endswith(".png")}
head = os.environ["MODELPLAN_DESIGN_CAPTURE_SHA"]
pr = int(os.environ["MODELPLAN_DESIGN_CAPTURE_PR"])
attempt = int(os.environ["GITHUB_RUN_ATTEMPT"])
if (manifest["subjectPR"], manifest["headSHA"], manifest["harnessSHA"], manifest["runAttempt"]) != (
    pr, head, os.environ["MODELPLAN_DESIGN_CAPTURE_HARNESS_SHA"], attempt
):
    raise SystemExit("Capture manifest does not match the verified run")
captures = manifest["captures"]
if len(captures) != len(expected) or {item["scenarioID"] + ".png" for item in captures} != expected:
    raise SystemExit("Capture manifest does not cover every edge-case scenario exactly once")
if {path.name for path in output.glob("*.png")} != expected:
    raise SystemExit("Capture directory does not match the registered inventory")
manual_results = ("general-automatic-off-current-", "general-automatic-off-failed-", "general-automatic-off-available-",
                  "general-restart-tried-", "general-automatic-off-offered-", "diagnostics-deck-refresh-skipped-")
for item in captures:
    name = item["scenarioID"] + ".png"
    locale = "zh-CN" if name.endswith("zh-CN.png") else "en-US"
    # The new manual results, refresh counts and records without an account (#3293) are at 2x.
    # Keep the original edge cases at 1x.
    doubled = manual_results + ("diagnostics-deck-refresh-all-", "diagnostics-single-refresh-")
    scale = 2 if output.name == "te-deck-key-press" or name.startswith(doubled) or "-unconfirmed-" in name or "-2x-" in name else 1
    if output.name == "te-deck-key-press":
        state, page = name.removeprefix("usage-").rsplit("-", 4)[:2]
        depth = {"rest": 0, "half-down": 0.5, "held": 1, "half-up": 0.3247183, "released": 0}[state]
        if item.get("usageLamp") != {"quota": "off", "usage": "orange"}[page] or abs(item.get("keyDepth", -1) - depth) > 1e-6:
            raise SystemExit(f"{name}: wrong Usage lamp or presented depth")
    if (item["headSHA"], item["runAttempt"], item["locale"], item["displayScale"]) != (head, attempt, locale, scale):
        raise SystemExit(f"{name}: capture metadata does not match the scenario")
    if name.startswith(("where-", "usage-", "alerts-", "deck-")):
        finish = "black" if "-black-" in name else "silver"
        if item.get("teFinish") != finish:
            raise SystemExit(f"{name}: rendered TE finish does not match its scenario")
    if name.startswith(manual_results):
        wanted = "NSAppearanceNameDarkAqua" if "-black-" in name else "NSAppearanceNameAqua"
        if item.get("appearance") != wanted:
            raise SystemExit(f"{name}: the window was not drawn as {wanted}")
    if item["imageSizePixels"] != {key: int(value * scale) for key, value in item["windowSizePoints"].items()}:
        raise SystemExit(f"{name}: capture is not {scale}x")
    if item["sha256"] != {name: hashlib.sha256((output / name).read_bytes()).hexdigest()}:
        raise SystemExit(f"{name}: PNG digest does not match its manifest")

for silver in sorted(name for name in expected if name.startswith(manual_results) and "-silver-" in name):
    if (output / silver).read_bytes() == (output / silver.replace("-silver-", "-black-")).read_bytes():
        raise SystemExit(f"{silver}: the silver picture is the black one")

if output.name == "2487-te-alerts":
    for finish in ("silver", "black"):
        for locale in ("en-US", "zh-CN"):
            before = output / f"menu-unread-{finish}-{locale}.png"
            after = output / f"menu-acknowledged-{finish}-{locale}.png"
            if before.read_bytes() == after.read_bytes():
                raise SystemExit(f"{finish}-{locale}: the menu bar did not change after acknowledgement")

if output.name == "te-deck-key-press":
    for name in expected:
        if name.startswith("usage-rest-"):
            held = name.replace("usage-rest-", "usage-held-")
            if (output / name).read_bytes() == (output / held).read_bytes():
                raise SystemExit(f"{held}: the key did not change")

if output.name == "2083-te-deck-light":
    for finish in ("silver", "black"):
        places = {(output / f"deck-light-{place}-{finish}-en-US.png").read_bytes() for place in ("far-left", "far-right", "low")}
        if len(places) != 3:
            raise SystemExit(f"{finish}: the light did not move with the Deck")
