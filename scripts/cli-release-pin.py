# SPDX-License-Identifier: MIT
"""Prepare a reviewable pin patch on a fresh, read-only runner after publication."""
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
from urllib.request import urlopen

UPGRADE = Path("testdata/cli-upgrade")
NATIVE = Path("desktop/native")
FIXTURES = NATIVE / "ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/Fixtures"
TEST = NATIVE / "tools/distribution/test_consent_input.py"
PLATFORM = "linux_amd64"
NAME = "modelplan_" + PLATFORM


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def helper(url, dist, directory):
    # Compare the public bytes with the build whose assets passed both release readbacks.
    for name in ("checksums.txt", NAME + ".tar.gz"):
        expected = (dist / name).read_bytes()
        with urlopen(url + "/" + name, timeout=60) as response:
            data = response.read(len(expected) + 1)
        require(data == expected, "published bytes differ from build")
        if name == "checksums.txt":
            sums = data.decode().splitlines()
    archive_hash = digest(data)
    require(archive_hash + "  " + name in sums, "missing Linux checksum")
    with tarfile.open(dist / name, "r:gz") as archive:
        members = [m for m in archive if m.name == NAME + "/modelplan"]
        require(len(members) == 1 and members[0].isfile() and 0 < members[0].size <= 128 * 1024**2,
                "invalid Linux helper")
        binary = archive.extractfile(members[0]).read()
    exe = directory / "modelplan"
    exe.write_bytes(binary)
    exe.chmod(0o500)
    return archive_hash, digest(binary)


# Both negative controls run inside the same namespaces as the helper. A failed
# probe aborts before the first invocation. No runner home or checkout is mounted.
PROBE = r"""
import errno, os, socket, sys
try:
    with open(sys.argv[1], "rb"):
        raise SystemExit("outside file readable")
except FileNotFoundError:
    pass
with socket.socket() as sock:
    sock.settimeout(3)
    try:
        sock.connect(("192.0.2.1", 443))
    except OSError as exc:
        if exc.errno not in (errno.ENETUNREACH, errno.EACCES, errno.EPERM):
            raise
    else:
        raise SystemExit("network reachable")
os.execv(sys.argv[2], sys.argv[2:])
"""


def sandbox(directory, args, *, upgrade=False):
    outside = directory / "outside"
    outside.touch()
    home = directory / ("upgrade-home" if upgrade else "preview-home")
    home.mkdir()
    for tool in (".claude", ".codex"):
        (home / tool).mkdir()
    command = ["bwrap", "--unshare-all", "--die-with-parent", "--new-session", "--clearenv",
               "--ro-bind", "/usr", "/usr", "--symlink", "usr/lib", "/lib",
               "--symlink", "usr/lib64", "/lib64", "--symlink", "usr/bin", "/bin",
               "--dev", "/dev", "--tmpfs", "/tmp", "--bind", str(home), "/synthetic",
               "--ro-bind", str(directory / "modelplan"), "/modelplan", "--chdir", "/synthetic",
               "--setenv", "HOME", "/synthetic", "--setenv", "PATH", "",
               "--setenv", "MODELPLAN_READERS", "", "--setenv", "MODELPLAN_HISTORY", "",
               "--setenv", "MODELPLAN_CODEXBAR", "off"]
    if upgrade:
        command += ["--setenv", "PATH", "/usr/bin:/bin", "--ro-bind", str(UPGRADE.resolve() / "generate.sh"),
                    "/generate.sh", "--bind", str(directory / "state"), "/state"]
    return subprocess.run(command + ["/usr/bin/python3", "-I", "-c", PROBE, str(outside), *args],
                          check=True, capture_output=True, timeout=120).stdout


def validate_preview(data):
    preview = json.loads(data)
    require(preview["mode"] == "off" and preview["tools"] and preview["scopes"] and
            all(t["allowed"] is False for t in preview["tools"]) and
            all(s["state"] == "unset" for s in preview["scopes"]), "consent or readers active")


def capture(tag, sha, dist):
    url = "https://github.com/modelplan/modelplan/releases/download/" + tag
    with tempfile.TemporaryDirectory() as tmp:
        directory = Path(tmp).resolve()
        archive_hash, binary_hash = helper(url, dist, directory)
        output = sandbox(directory, ["/modelplan", "consent", "--json"])
        validate_preview(output)
        provenance = {
            "command": ["consent", "--json"], "exit": 0, "cliVersion": tag[1:],
            "sourceRelease": url.replace("/download/", "/tag/"), "sourceCommit": sha,
            "capturePlatform": PLATFORM, "sourceArchiveSHA256": archive_hash,
            "rawSourceHelperSHA256": binary_hash, "outputSHA256": digest(output), "bytes": len(output),
            "syntheticHomeOnly": True, "ownerHomeDenied": True, "networkDenied": True, "allReadersOff": True,
            "isolation": {"filesystem": "Bubblewrap with a synthetic home, verified helper and read-only system tools.",
                          "network": "Private network namespace, outbound connect refused before execution.",
                          "outsideDirectoryReadDenied": True, "networkSocketDenied": True},
        }
        (FIXTURES / f"consent-{tag}-synthetic.json").write_bytes(output)
        (FIXTURES / f"consent-{tag}-provenance.json").write_text(json.dumps(provenance, indent=2) + "\n")
        test, count = re.subn(r'(provenance\["sourceCommit"\], ")[0-9a-f]{40}', r'\g<1>' + sha, TEST.read_text())
        require(count == 1, "missing source commit assertion")
        TEST.write_text(test)

        # Give the state generator a fresh home and its own isolated output directory.
        state = directory / "state"
        state.mkdir()
        written = datetime.now(timezone.utc).date().isoformat()
        sandbox(directory, ["/bin/sh", "/generate.sh", "/modelplan", "/state"], upgrade=True)
        require(written == datetime.now(timezone.utc).date().isoformat(), "capture crossed UTC midnight")
        require(not (UPGRADE / tag).exists(), "upgrade fixture already exists")
        for entry in state.rglob("*"):
            require(not entry.is_symlink() and (entry.is_file() or entry.is_dir()), "unsafe fixture entry")
        shutil.copytree(state, UPGRADE / tag)
        (UPGRADE / "current.json").write_text(json.dumps({"tag": tag, "written": written}) + "\n")


def main(tag, sha, dist):
    require(re.fullmatch(r"v[0-9]+\.[0-9]+\.[0-9]+", tag) and re.fullmatch(r"[0-9a-f]{40}", sha),
            "invalid subject")
    require(subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip() == sha,
            "pin base differs from the release")
    capture(tag, sha, Path(dist))
    subprocess.run(["node", "scripts/pin-cli.mjs", tag, "--native"], check=True)
    pin = json.loads((NATIVE / "consent-cli-pin.json").read_text())
    for key, expected in pin["sha256"].items():
        require(digest((Path(dist) / f"modelplan_{key}.tar.gz").read_bytes()) == expected,
                "pin differs from the checked build")
    subprocess.run(["node", "scripts/changelog.mjs", "--collate", tag], check=True)
    subprocess.run([sys.executable, "-B", str(TEST)], check=True)
    subprocess.run(["go", "test", "-count=1", "-run", "^TestUpgrade", "./cmd/modelplan"], cwd="cli", check=True)


if __name__ == "__main__":
    main(*sys.argv[1:])
