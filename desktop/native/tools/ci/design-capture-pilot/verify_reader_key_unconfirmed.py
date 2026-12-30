# SPDX-License-Identifier: MIT
"""Report cut or misplaced sentences of the key entry after the capture job has written every picture."""
import json
import os
from pathlib import Path

output = Path(os.environ["MODELPLAN_DESIGN_CAPTURE_OUT"])
captures = json.loads((output / "manifest.json").read_text())["captures"]
measured = [image for image in captures if "geometryErrors" in image]
errors = [f"{image['file']}: {error}" for image in measured for error in image["geometryErrors"]]
# Four Settings pictures in two finishes and two languages.
if len(measured) != 16:
    errors.append(f"{len(measured)} measured Settings pictures, not 16")
if errors:
    raise SystemExit("\n".join(errors))
