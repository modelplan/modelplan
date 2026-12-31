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
    "general-updater-unavailable", "general-after-read", "diagnostics",
    "menubar-unread", "menubar-read",
] + [f"te-deck-{state}" for state in ("closed-unread", "alerts-unread", "closed-read", "alerts-read")]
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

# The four variants of each scenario share a row when the artifact is unzipped.
tiles = "\n".join(
    f'<figure><a href="{scenario}-{variant}.png"><img src="{scenario}-{variant}.png" alt="{scenario}-{variant}"></a>'
    f'<figcaption>{scenario}-{variant}</figcaption></figure>'
    for scenario in scenarios
    for variant in variants
)
(output / "contact-sheet.html").write_text(f"""<!doctype html>
<html lang="en"><meta charset="utf-8"><title>Design captures for PR #{pr}</title>
<style>
body {{ margin: 2rem; font: 16px system-ui; color: #e5e5e5; background: #222; }}
main {{ display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 2rem; }}
figure {{ margin: 0; }} img {{ display: block; max-width: 100%; height: auto; }}
figcaption {{ padding: .5rem 0; }}
</style><h1>Design captures for PR #{pr}</h1><main>{tiles}</main></html>
""", encoding="utf-8")
