#!/bin/sh
here=$(dirname "$0")
hook_current() { return 0; }
host_status() {
  snap=$(snapshot)
  if m=$(ago "$snap"); then
    if grep -q '"windows": *\[\]' "$snap" 2>/dev/null; then echo "statusline: recording, last ${m} min ago, but Claude Code passed no usage windows (API key, or no response yet in that session)"
    else echo "statusline: recording, last reading ${m} min ago"; fi
  elif grep -q 'modelplan statusline' "$(settings_file)" 2>/dev/null; then
    echo "statusline: set in $(settings_file), no reading recorded yet (it records once the interactive status line renders)"
  else
    echo "statusline: optional display, not set up (/modelplan:statusline); Claude quota needs an available local snapshot; automatic detection is coming"
  fi
  recent statusline-declined 90 && echo "declined: statusline"
}
. "$here/setup-core.sh"
