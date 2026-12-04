#!/bin/sh
# SPDX-License-Identifier: MIT
# D507 amendment (owner 2026-12-04, row D563): installs the owner-Mac freshness check as two launchd agents for the
# current user (no sudo, nothing outside ~/Library and the chosen record folder):
#   ai.modelplan.dev.freshness          nightly at --hour (local time), reads ModelPlan's cached state
#   ai.modelplan.dev.freshness-upgrade  when a watched vendor app or CLI changes (WatchPaths), records the same cached state
#
#   sh scripts/freshness/install.sh --out <dir> [--modelplan <path>] [--hour 4]   install or update
#   sh scripts/freshness/install.sh --uninstall                                   remove both agents
#   sh scripts/freshness/install.sh --print-plist nightly|upgrade --out <dir> ... print a plist and change nothing
# <dir> is where the records go (for example a folder the coordinator reads). The check script is copied next to the
# agents' state, so the agents do not depend on this checkout.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
out="" bin="" hour=4 mode=install which=""
while [ $# -gt 0 ]; do
  case $1 in
    --out) out=$2; shift ;;
    --modelplan) bin=$2; shift ;;
    --hour) hour=$2; shift ;;
    --uninstall) mode=uninstall ;;
    --print-plist) mode=print; which=$2; shift ;;
    *) echo "usage: install.sh --out <dir> [--modelplan <path>] [--hour 0-23] | --uninstall | --print-plist nightly|upgrade --out <dir>" >&2; exit 2 ;;
  esac
  shift
done
agents="$HOME/Library/LaunchAgents"
home="$HOME/Library/Application Support/ModelPlan/freshness"
labels="ai.modelplan.dev.freshness ai.modelplan.dev.freshness-upgrade"
uid=$(id -u)

if [ "$mode" = uninstall ]; then
  for l in $labels; do
    launchctl bootout "gui/$uid/$l" 2>/dev/null || true
    rm -f "$agents/$l.plist"
  done
  echo "removed: $labels (records and $home stay)"
  exit 0
fi

[ -n "$out" ] || { echo "install.sh: --out <dir> is required" >&2; exit 2; }
case $hour in [0-9]|1[0-9]|2[0-3]) ;; *) echo "install.sh: --hour 0-23" >&2; exit 2 ;; esac
[ -n "$bin" ] || bin=$(command -v modelplan || true)
if [ -z "$bin" ] && [ -x /Applications/ModelPlan.app/Contents/MacOS/modelplan ]; then bin=/Applications/ModelPlan.app/Contents/MacOS/modelplan; fi
[ -n "$bin" ] || { echo "install.sh: modelplan CLI not found; pass --modelplan <path>" >&2; exit 2; }

# launchd's PATH: the directories where the watched CLIs were found now, then the usual system ones, so the agent
# fingerprints the same CLI files it watches (macrevb-1503-2).
agent_path() {
  dirs=""
  for c in codex claude kiro-cli copilot gemini agy grok; do
    p=$(command -v "$c" 2>/dev/null || true)
    case $p in /*) d=$(dirname "$p"); case ":$dirs:" in *":$d:"*) ;; *) dirs="$dirs$d:" ;; esac ;; esac
  done
  printf '%s/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin' "$dirs"
}

xml() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }

# The vendor files whose change means an upgrade: app bundle Info.plists, and the CLIs resolved now (their real file).
watch_paths() {
  for a in Codex ChatGPT Claude ZCode Antigravity Cursor Kiro; do
    printf '    <string>%s</string>\n' "$(xml "/Applications/$a.app/Contents/Info.plist")"
  done
  for c in codex claude kiro-cli copilot gemini agy grok; do
    p=$(command -v "$c" 2>/dev/null || true)
    [ -n "$p" ] || continue
    r=$(realpath "$p" 2>/dev/null || readlink -f "$p" 2>/dev/null || printf '%s' "$p")
    printf '    <string>%s</string>\n' "$(xml "$r")"
  done
}

plist() { # plist nightly|upgrade
  label=ai.modelplan.dev.freshness
  [ "$1" = upgrade ] && label=ai.modelplan.dev.freshness-upgrade
  cat <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/sh</string>
    <string>$(xml "$home/freshness-check.sh")</string>
    <string>$1</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>MODELPLAN_BIN</key><string>$(xml "$bin")</string>
    <key>FRESHNESS_OUT</key><string>$(xml "$out")</string>
    <key>PATH</key><string>$(xml "$(agent_path)")</string>
  </dict>
EOF
  if [ "$1" = nightly ]; then
    printf '  <key>StartCalendarInterval</key>\n  <dict><key>Hour</key><integer>%s</integer><key>Minute</key><integer>17</integer></dict>\n' "$hour"
  else
    printf '  <key>WatchPaths</key>\n  <array>\n%s\n  </array>\n  <key>ThrottleInterval</key><integer>600</integer>\n' "$(watch_paths)"
  fi
  cat <<EOF
  <key>ProcessType</key><string>Background</string>
  <key>LowPriorityIO</key><true/>
  <key>StandardOutPath</key><string>$(xml "$home/agent.log")</string>
  <key>StandardErrorPath</key><string>$(xml "$home/agent.log")</string>
</dict>
</plist>
EOF
}

if [ "$mode" = print ]; then
  case $which in nightly|upgrade) plist "$which"; exit 0 ;; *) echo "--print-plist nightly|upgrade" >&2; exit 2 ;; esac
fi

mkdir -p "$agents" "$home" "$out"
cp "$here/freshness-check.sh" "$home/freshness-check.sh"
for w in nightly upgrade; do
  l=ai.modelplan.dev.freshness
  [ "$w" = upgrade ] && l=ai.modelplan.dev.freshness-upgrade
  plist "$w" > "$agents/$l.plist"
  plutil -lint "$agents/$l.plist" >/dev/null
  launchctl bootout "gui/$uid/$l" 2>/dev/null || true
  launchctl bootstrap "gui/$uid" "$agents/$l.plist"
done
# A first record now, so the evaluator has a baseline before the first night.
MODELPLAN_BIN=$bin FRESHNESS_OUT=$out /bin/sh "$home/freshness-check.sh" nightly
echo "installed: $labels; records go to $out"
