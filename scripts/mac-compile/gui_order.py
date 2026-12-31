#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""#4305: the GUI classes the pull request Mac job runs for a change, in its order, as JSON (base.mjs macBaseCovers).

pr-gui-classes.sh selects and orders them with gui_test_selection.py; so does this, for two Git trees. `root` holds the
sources of the tree `head`. They are read as text only. Unlike the job, an error is no answer here: it exits 1.
"""
import datetime
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "desktop/native/tools/ci"))
import gui_test_selection as selection
import native_test_partition as partition


def order(root: Path, base: str, head: str, main: str, *, past: bool) -> list[str]:
    manifest = partition.load_manifest(root / partition.MANIFEST_PATH)
    mode, classes = selection.select_types(base, head, root, manifest)
    # For a build of the past every listed class counts as excused: its end date may have passed since.
    today = datetime.date.min if past else datetime.datetime.now(datetime.timezone.utc).date()
    unstable = selection.unstable_now(root, main, today)
    only = selection.render(mode, classes)
    return [name for batch in selection.batches(only, unstable, 20, root, manifest) for name in batch.split(",")]


def reasons(root: Path, main: str) -> list:
    """What main lets the job not run although it was selected."""
    pkg = partition.trusted_package(root, main, selection.PACKAGE_KEY)
    if not pkg:
        raise partition.PartitionError(f"no partition manifest at {main}")
    return [{key: pkg.get(key) for key in ("ownerGui", "ownerGuiReasons", "preexistingSkip", "allowedSkips", "hostedOnly")},
            partition.trusted_frozen(root, main), partition.trusted_left_out(root, main)]


if __name__ == "__main__":
    asked = json.loads(sys.argv[1])
    print(json.dumps([{"order": order(Path(a["root"]).resolve(), a["base"], a["head"], a["main"], past=a["past"]),
                       "reasons": reasons(Path(a["root"]).resolve(), a["main"])} for a in asked]))
