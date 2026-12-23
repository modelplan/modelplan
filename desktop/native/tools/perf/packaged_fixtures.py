# SPDX-License-Identifier: MIT
"""Synthetic vendor programs and consent for the packaged-app measurement.

The packaged app runs unmodified. Its engine looks for vendor programs on PATH,
so stand-ins in the throwaway home answer for four of the six readers, and each
one records when it was asked for quota. No account, token or vendor host is used.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import shlex
import shutil
import subprocess

MEASURED_TOOLS = ("antigravity", "codex", "copilot", "kiro")
# Reasons are printed under the table: a missing value never looks like a pass.
UNMEASURED_TOOLS = {
    tool: ("its reader has no local program to stand in for and asks only a compiled-in HTTPS vendor host; "
           "answering for that host would need a real account or a trusted interception certificate, "
           "and hosted CI uses neither")
    for tool in ("claude", "zai")
}
PROGRAMS = {"antigravity": "agy", "codex": "codex", "copilot": "copilot", "kiro": "kiro-cli"}

CODEX = """#!/bin/sh
# The engine may put options before the command; the fixture takes the command only.
for argument in "$@"; do
  if [ "$argument" = app-server ]; then
    CODEX_HOME=@CODEX_HOME@ exec @FIXTURE@ app-server
  fi
done
exit 2
"""
KIRO = """#!/bin/sh
while IFS= read -r request; do
  case "$request" in
    *'"method":"initialize"'*) echo '{"id":1,"result":{"protocolVersion":1}}' ;;
    *'"method":"_kiro/account/getUsage"'*)
      /bin/date +%s >> @LOG@ || exit 5
      echo '{"id":2,"result":{"success":true,"data":{"planName":"KIRO PRO","billingCycleReset":"@RESET@","usageBreakdowns":[{"resourceType":"CREDIT","used":3,"limit":10}]}}}' ;;
    *) exit 4 ;;
  esac
done
"""
COPILOT = r"""#!/bin/sh
while IFS= read -r header; do
  case "$header" in 'Content-Length: '*) n=${header#Content-Length: } ;; *) exit 2 ;; esac
  n=$(printf '%s' "$n" | tr -d '\r')
  IFS= read -r blank || exit 3
  request=$(/bin/dd bs=1 count="$n" 2>/dev/null)
  case "$request" in
    *'"method":"connect"'*) body='{"id":1,"result":{"protocolVersion":3}}' ;;
    *'"method":"auth.getStatus"'*) body='{"id":3,"result":{"isAuthenticated":true,"authType":"user"}}' ;;
    *'"method":"account.getQuota"'*)
      /bin/date +%s >> @LOG@ || exit 5
      body='{"id":4,"result":{"quotaSnapshots":{"premium_interactions":{"usedRequests":25,"entitlementRequests":100,"remainingPercentage":75,"resetDate":"@RESET@"}}}}' ;;
    *'"method":"models.list"'*) body='{"id":5,"result":{"models":[]}}' ;;
    *) exit 4 ;;
  esac
  printf 'Content-Length: %s\r\n\r\n%s' "${#body}" "$body"
done
"""
AGY = """#!/bin/sh
if [ "$1" = --version ]; then echo 1.5.22; exit; fi
/bin/date +%s >> @LOG@ || exit 5
printf '%s\\n' '{"status":"SUCCESS","num_turns":0,"command":{"name":"usage","data":{"groups":[{"name":"Gemini Models","buckets":[{"window":"weekly","remaining_fraction":0.65,"reset_time":"@RESET@"}]}]}}}'
"""


def bin_dir(home: Path) -> Path:
    return home / ".local/bin"


def log_path(home: Path, tool: str) -> Path:
    return home / ".codex/e2e-calls.jsonl" if tool == "codex" else home / "perf-requests" / f"{tool}.log"


def environment(home: Path) -> dict[str, str]:
    return {"HOME": str(home), "CFFIXED_USER_HOME": str(home), "TMPDIR": f"{home}/tmp/",
            "PATH": f"{bin_dir(home)}:/usr/bin:/bin", "LANG": "en_US.UTF-8"}


def set_codex_readable(home: Path, readable: bool) -> None:
    (home / ".codex/e2e-mode").write_text("readable" if readable else "failing", encoding="utf-8")


def install(home: Path, codex_fixture: Path, tools=MEASURED_TOOLS, readable: bool = True) -> None:
    for directory in (bin_dir(home), home / "tmp", home / ".codex", home / "perf-requests"):
        directory.mkdir(parents=True, exist_ok=True)
    fixture = bin_dir(home) / "synthetic-codex"
    shutil.copy(codex_fixture, fixture)
    fixture.chmod(0o755)
    reset = (datetime.now(timezone.utc) + timedelta(days=2)).strftime("%Y-%m-%dT%H:%M:%SZ")
    for tool in tools:
        text = {"antigravity": AGY, "codex": CODEX, "copilot": COPILOT, "kiro": KIRO}[tool]
        for key, value in (("@CODEX_HOME@", shlex.quote(str(home / ".codex"))),
                           ("@FIXTURE@", shlex.quote(str(fixture))),
                           ("@LOG@", shlex.quote(str(log_path(home, tool)))), ("@RESET@", reset)):
            text = text.replace(key, value)
        program = bin_dir(home) / PROGRAMS[tool]
        program.write_text(text, encoding="utf-8")
        program.chmod(0o755)
    set_codex_readable(home, readable)


def grant(cli: Path, home: Path, tools=MEASURED_TOOLS) -> None:
    """Allow the stand-in readers through the bundled engine's own consent command."""
    def consent(*arguments: str, body: dict | None = None) -> dict:
        done = subprocess.run([str(cli), "consent", *arguments, "--json"], env=environment(home), text=True,
                              input=None if body is None else json.dumps(body), capture_output=True, timeout=120)
        if done.returncode:
            raise RuntimeError(f"consent {' '.join(arguments)} failed: {done.stderr.strip()[-500:]}")
        return json.loads(done.stdout)

    consent("init")
    before = consent()
    consent("grant", body={
        "requestId": "00000000-0000-4000-8000-000000000001", "expectStoreEpoch": before["storeEpoch"],
        "expectGeneration": before["generation"], "consentTextVersion": before["consentTextVersion"],
        "allow": [f"{tool}.runtime_usage" for tool in tools], "deny": []})


def request_times(home: Path, tool: str) -> list[float]:
    """Wall-clock seconds of every quota request the stand-in for tool answered."""
    try:
        lines = log_path(home, tool).read_text(encoding="utf-8").splitlines()
    except FileNotFoundError:
        return []
    if tool == "codex":
        return [json.loads(line)["at"] / 1000 for line in lines]
    return [float(line) for line in lines]
