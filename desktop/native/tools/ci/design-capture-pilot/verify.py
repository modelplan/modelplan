# SPDX-License-Identifier: MIT
"""Require a complete capture set with the recorded subject, harness and PNG digests."""

import hashlib
import json
import os
from pathlib import Path

output = Path(os.environ["MODELPLAN_DESIGN_CAPTURE_OUT"])
manifest = json.loads((output / "manifest.json").read_text())
expected = {
    f"{scenario}-{appearance}"
    for appearance in ("light", "dark")
    for scenario in (
        "about-current", "about-checking", "about-available", "about-automatic-off",
        "about-updater-unavailable", "diagnostics",
        "te-deck-alerts-before", "te-deck-alerts-after",
        "te-glance-alerts-before", "te-glance-alerts-after",
    )
}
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
    dark = scenario.endswith("-dark")
    # The Deck's production host always uses Dark Aqua. Its independent finish
    # is chosen by the cockpit theme and read from the rendered page.
    appearance = "NSAppearanceNameDarkAqua" if dark or scenario.startswith("te-deck-") else "NSAppearanceNameAqua"
    if (item["headSHA"], item["runAttempt"], item["appearance"], item["locale"]) != (head, attempt, appearance, "en-US"):
        raise SystemExit(f"{scenario}: capture metadata does not match its scenario (AppKit appearance: {item['appearance']})")
    if scenario.startswith("te-") and item.get("teFinish") != ("black" if dark else "silver"):
        raise SystemExit(f"{scenario}: rendered TE finish does not match its scenario")
    name = f"{scenario}.png"
    digest = hashlib.sha256((output / name).read_bytes()).hexdigest()
    if item["sha256"] != {name: digest}:
        raise SystemExit(f"{scenario}: PNG digest does not match its manifest")

# The two appearances for each scenario are adjacent when the artifact is unzipped.
tiles = "\n".join(
    f'<figure><a href="{scenario}.png"><img src="{scenario}.png" alt="{scenario}"></a>'
    f'<figcaption>{scenario}</figcaption></figure>'
    for scenario in sorted(expected, key=lambda name: (name.rsplit("-", 1)[0], name.endswith("-dark")))
)
(output / "contact-sheet.html").write_text(f"""<!doctype html>
<html lang="en"><meta charset="utf-8"><title>Design captures for PR #{pr}</title>
<style>
body {{ margin: 2rem; font: 16px system-ui; color: #e5e5e5; background: #222; }}
main {{ display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 2rem; }}
figure {{ margin: 0; }} img {{ display: block; width: 100%; max-height: 650px; object-fit: contain; }}
figcaption {{ padding: .5rem 0; }}
</style><h1>Design captures for PR #{pr}</h1><main>{tiles}</main></html>
""", encoding="utf-8")
