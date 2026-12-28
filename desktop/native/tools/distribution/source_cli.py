#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Build both Darwin CLI archives from a verified checkout for owner tests or measurements."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tarfile

PIN = "desktop/native/consent-cli-pin.json"


def owner_version(pin, sha):
    if not re.fullmatch(r"[0-9a-f]{40}", sha):
        raise ValueError("expected a full source SHA")
    return f"{pin}+owner.{sha[:12]}"


def build_archives(subject, sha, out, *, perf=False):
    def git(*args):
        return subprocess.check_output(["git", *args], cwd=subject, text=True).strip()

    if not re.fullmatch(r"[0-9a-f]{40}", sha) or git("rev-parse", "HEAD") != sha:
        raise ValueError("checkout HEAD differs from expected source SHA")
    if git("status", "--porcelain", "--untracked-files=all"):
        raise ValueError("source checkout must be clean")
    pin = json.loads((subject / ("codex/cli-pin.json" if perf else PIN)).read_text())["version"]
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", pin):
        raise ValueError("invalid CLI pin version")
    version = f"{pin}+perf.{sha[:12]}" if perf else owner_version(pin, sha)
    flags = ("" if perf else "-s -w ") + "-X main.version=" + version
    out.mkdir(parents=True, exist_ok=False)
    checksums = []
    for arch in ("arm64", "amd64"):
        folder = out / f"modelplan_darwin_{arch}"
        folder.mkdir()
        subprocess.run(["go", "build", "-trimpath", "-ldflags", flags,
                        "-o", str(folder.resolve() / "modelplan"), "./cmd/modelplan"], cwd=subject / "cli", check=True,
                       env={**os.environ, "GOOS": "darwin", "GOARCH": arch, "CGO_ENABLED": "0"})
        shutil.copyfile(subject / "LICENSE", folder / "LICENSE")
        shutil.copyfile(subject / "cli/THIRD-PARTY-NOTICES.md", folder / "THIRD-PARTY-NOTICES.md")
        archive = out / f"{folder.name}.tar.gz"
        with tarfile.open(archive, "w:gz") as writer:
            writer.add(folder, arcname=folder.name)
        checksums.append(f"{hashlib.sha256(archive.read_bytes()).hexdigest()}  {archive.name}")
    (out / "checksums.txt").write_text("\n".join(checksums) + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--subject", type=Path, required=True)
    parser.add_argument("--sha", required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    build_archives(args.subject, args.sha, args.out)
