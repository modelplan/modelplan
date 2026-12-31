# SPDX-License-Identifier: MIT
"""Report layout failures after the capture job has written all four pictures."""
import json
import os
from pathlib import Path

output = Path(os.environ["MODELPLAN_DESIGN_CAPTURE_OUT"])
captures = json.loads((output / "manifest.json").read_text())["captures"]
errors = [f"{image['file']}: {error}" for image in captures for error in image["geometryErrors"]]
if errors:
    raise SystemExit("\n".join(errors))
