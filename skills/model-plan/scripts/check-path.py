"""Compare only the first modelplan on PATH with this Skill's shipped pin."""
import json
from pathlib import Path
import re
import shutil
import subprocess


def release(version):
    match = re.fullmatch(r"v?([0-9]+)\.([0-9]+)\.([0-9]+)"
                         r"(-[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?"
                         r"(?:\+[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?", version)
    if not match:
        return None
    return (*map(int, match.groups()[:3]), match[4] is None)


def main():
    cli = shutil.which("modelplan")
    if not cli or not Path(cli).is_absolute():
        return
    try:
        pin = json.loads((Path(__file__).resolve().parents[1] / "cli-pin.json").read_text())["version"]
        shipped = release(pin)
        output = subprocess.check_output([cli, "version"], stdin=subprocess.DEVNULL,
                                         stderr=subprocess.DEVNULL, timeout=2, text=True).strip()
        if not output.startswith("modelplan "):
            return
        installed = release(output[len("modelplan "):])
    except (OSError, subprocess.SubprocessError, ValueError, KeyError, TypeError):
        return
    if installed and shipped and installed < shipped:
        print("The modelplan CLI on PATH is older than the bundled version, so run `modelplan update` to upgrade it.")


if __name__ == "__main__":
    main()
