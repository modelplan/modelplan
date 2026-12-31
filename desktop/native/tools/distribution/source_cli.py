#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Build both Darwin CLI archives from a verified checkout."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tarfile
import tempfile

PIN = "desktop/native/consent-cli-pin.json"
GO_VERSION = "go1.24.13"
COMPATIBILITY = "0.5.101"
MINIMUM = "desktop/native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/EngineRowsEntry.swift"
ARCHES = {"arm64": "arm64", "amd64": "x86_64"}


def app_version(sha):
    if not re.fullmatch(r"[0-9a-f]{40}", sha):
        raise ValueError("expected a full source SHA")
    return f"{COMPATIBILITY}+app.{sha[:12]}"


def check_compatibility(subject):
    minimum, = re.findall(r'\bminimumAppServerVersion\s*=\s*"([0-9]+\.[0-9]+\.[0-9]+)"',
                          (subject / MINIMUM).read_text())
    if tuple(map(int, COMPATIBILITY.split("."))) < tuple(map(int, minimum.split("."))):
        raise ValueError("app engine is older than the Swift minimum " + minimum)


def owner_version(pin, sha):
    if not re.fullmatch(r"[0-9a-f]{40}", sha):
        raise ValueError("expected a full source SHA")
    return f"{pin}+owner.{sha[:12]}"


def build_archives(subject, sha, out, *, perf=False, app=False, cache=None):
    def git(*args):
        return subprocess.check_output(["git", *args], cwd=subject, text=True).strip()

    if not re.fullmatch(r"[0-9a-f]{40}", sha) or git("rev-parse", "HEAD") != sha:
        raise ValueError("checkout HEAD differs from expected source SHA")
    if git("status", "--porcelain", "--untracked-files=all"):
        raise ValueError("source checkout must be clean")
    if app and perf:
        raise ValueError("incompatible build modes")
    if app:
        check_compatibility(subject)
        pin = COMPATIBILITY
    else:
        pin = json.loads((subject / ("codex/cli-pin.json" if perf else PIN)).read_text())["version"]
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", pin):
        raise ValueError("invalid CLI pin version")
    version = f"{pin}+perf.{sha[:12]}" if perf else owner_version(pin, sha)
    if app:
        version = app_version(sha)
    flags = ("" if perf else "-s -w ") + "-X main.version=" + version
    out.mkdir(parents=True, exist_ok=False)
    checksums = []
    for arch in ARCHES:
        folder = out / f"modelplan_darwin_{arch}"
        folder.mkdir()
        env = {**os.environ, "GOOS": "darwin", "GOARCH": arch, "CGO_ENABLED": "0"}
        if app:
            env.update(GOTOOLCHAIN="local", GOWORK="off", GOENV="off", GOFLAGS="-mod=readonly -buildvcs=true",
                       GOEXPERIMENT="", GOAMD64="v1", GOARM64="v8.0")
            if cache:
                env["GOCACHE"] = str(cache)
            if subprocess.check_output(["go", "env", "GOVERSION"], env=env, text=True).strip() != GO_VERSION:
                raise ValueError("expected " + GO_VERSION)
        subprocess.run(["go", "build", "-trimpath", "-ldflags", flags,
                        "-o", str(folder.resolve() / "modelplan"), "./cmd/modelplan"], cwd=subject / "cli", check=True,
                       env=env)
        if app:
            verify_binary(folder / "modelplan", arch, version, sha)
        shutil.copyfile(subject / "LICENSE", folder / "LICENSE")
        shutil.copyfile(subject / "cli/THIRD-PARTY-NOTICES.md", folder / "THIRD-PARTY-NOTICES.md")
        archive = out / f"{folder.name}.tar.gz"
        with tarfile.open(archive, "w:gz") as writer:
            writer.add(folder, arcname=folder.name)
        checksums.append(f"{hashlib.sha256(archive.read_bytes()).hexdigest()}  {archive.name}")
    (out / "checksums.txt").write_text("\n".join(checksums) + "\n")
    if app and git("status", "--porcelain", "--untracked-files=all"):
        raise ValueError("build modified the checkout")


def verify_binary(binary, arch, version, sha):
    # Read Go build information even when cross-compiling. On the release Mac
    # also ask each executable for its actual version before compiling Swift.
    lines = subprocess.check_output(["go", "version", "-m", str(binary)], text=True).splitlines()
    settings = {line.strip() for line in lines[1:]}
    if not lines[0].endswith(": " + GO_VERSION) or not {
            "build\tGOOS=darwin", "build\tGOARCH=" + arch, "build\tCGO_ENABLED=0",
            "build\tvcs.revision=" + sha, "build\tvcs.modified=false",
            "build\t-trimpath=true"} <= settings or version.encode() not in binary.read_bytes():
        raise ValueError("wrong engine build information for " + arch)
    if os.uname().sysname == "Darwin":
        reported = subprocess.check_output([str(binary.resolve()), "version"], text=True, timeout=20)
        if reported != f"modelplan {version}\n":
            raise ValueError("wrong engine version for " + arch)


def verify_inputs(subject, sha, extracted):
    # An archive and its checksums can be replaced together. Compare against
    # an independent build with an empty cache, including the shipped notices.
    hashes = {}
    with tempfile.TemporaryDirectory() as directory:
        reference = Path(directory) / "reference"
        build_archives(subject, sha, reference, app=True, cache=Path(directory) / "cache")
        for arch, swift_arch in ARCHES.items():
            name = "modelplan_darwin_" + arch
            folder = extracted / ("cli-" + swift_arch) / name
            for member in ("modelplan", "LICENSE", "THIRD-PARTY-NOTICES.md"):
                path = folder / member
                if path.is_symlink() or not path.is_file() or path.read_bytes() != (reference / name / member).read_bytes():
                    raise ValueError("replaced engine input: " + arch + "/" + member)
            hashes[swift_arch] = hashlib.sha256((folder / "modelplan").read_bytes()).hexdigest()
    return {"version": app_version(sha), "sourceCommit": sha, "sourceSHA256ByArchitecture": hashes}


def prepare_identity(subject, sha, extracted):
    identity = verify_inputs(subject, sha, extracted)
    (extracted / "engine.json").write_text(json.dumps(identity))
    swift = subject / MINIMUM.replace("EngineRowsEntry.swift", "AppEngineIdentity.generated.swift")
    hashes = identity["sourceSHA256ByArchitecture"]
    swift.write_text(
        "// SPDX-License-Identifier: MIT\n"
        "#if MODELPLAN_APP_ENGINE\n"
        "public extension CommunityConsentBundleIdentity {\n"
        f'    static let version = "{identity["version"]}"\n'
        f'    static let sourceCommit: String? = "{sha}"\n'
        "    static let sourceSHA256ByArchitecture = [\n"
        f'        "arm64": "{hashes["arm64"]}",\n'
        f'        "x86_64": "{hashes["x86_64"]}",\n'
        "    ]\n}\n#endif\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--subject", type=Path, required=True)
    parser.add_argument("--sha", required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--app", action="store_true")
    parser.add_argument("--prepare", action="store_true")
    args = parser.parse_args()
    if args.prepare:
        prepare_identity(args.subject, args.sha, args.out)
    else:
        build_archives(args.subject, args.sha, args.out, app=args.app)
