#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Hash the thin helpers inside the checksum-verified published Darwin archives."""
import hashlib
import json
from pathlib import Path
import sys
import tarfile
import tempfile

from release import fetch_cli


def main():
    pin = json.load(sys.stdin)
    with tempfile.TemporaryDirectory(prefix="cli-pin-") as directory:
        root = Path(directory)
        pin_path = root / "pin.json"
        pin_path.write_text(json.dumps(pin))
        archives = root / "archives"
        fetch_cli(pin_path, archives)
        hashes = {}
        for arch, source_arch in (("arm64", "arm64"), ("amd64", "x86_64")):
            name = f"modelplan_darwin_{arch}"
            with tarfile.open(archives / f"{name}.tar.gz", "r:gz") as archive:
                members = [member for member in archive if member.name == f"{name}/modelplan"]
                if (len(members) != 1 or not members[0].isfile()
                        or not 0 < members[0].size <= 128 * 1024 * 1024):
                    raise ValueError(f"invalid helper in {name}")
                with archive.extractfile(members[0]) as helper:
                    hashes[source_arch] = hashlib.file_digest(helper, "sha256").hexdigest()
    print(json.dumps(hashes))


if __name__ == "__main__":
    main()
