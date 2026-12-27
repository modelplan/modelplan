#!/bin/sh
# Read-only status shared by both plugins. The wrapper supplies the host-specific checks.
. "$here/setup-lib.sh"
ago() { # minutes since a file changed
  t=$(date -r "$1" +%s 2>/dev/null) || return 1
  echo $(( ($(date +%s) - t) / 60 ))
}
echo "plugin: $plugin $(plugin_version) (answering: this check ran)"
hints_status=$(sh "$here/automatic-hints.sh" status)
echo "$hints_status"
cli=$(sh "$here/find-cli.sh" "$min_cli")
why=$(fetch_error)
if [ -z "$cli" ]; then
  if [ "${MODELPLAN_PLUGIN_CLI:-}" = off ]; then echo "cli: missing; fetching is off (MODELPLAN_PLUGIN_CLI=off) and none is installed"
  elif [ "$host" = codex ] && [ "$hints_status" = 'automatic-hints: off' ]; then
    echo "cli: the plugin's CLI $min_cli is not fetched yet. Nothing downloads it while hints are off. Turn hints on and send a message, or install modelplan yourself."
  elif [ -n "$why" ]; then echo "cli: fetch of the plugin's CLI $min_cli failed: $why"
  elif [ "$host" = codex ] && ! hook_current; then
    echo "cli: the plugin's CLI $min_cli is not fetched yet. Allow the hook in Codex and send a message to start the background download."
  else echo "cli: the plugin's CLI $min_cli is not fetched yet (it downloads in the background after a message)"; fi
else
  out=$("$cli" version </dev/null 2>&1); cliv=$(printf '%s' "$out" | awk 'NR == 1 {print $2}')
  if [ -z "$cliv" ]; then echo "cli: failed at $cli: $(printf '%s' "$out" | head -1 | cut -c1-160)"
  elif [ "$cli" = "$pinned_cli" ]; then echo "cli: ok $cliv, the plugin's own copy (pinned release, checksum-checked) at $cli"
  elif at_least "$cliv" "$min_cli"; then echo "cli: ok $cliv, installed by you at $cli"
  else echo "cli: $cliv at $cli is older than the plugin's $min_cli${why:+; fetching $min_cli failed: $why}"; fi
fi
host_status
# Other plans read through CodexBar (optional): the CLI reports its own config and cache.
if [ -n "$cli" ] && [ -n "$cliv" ] && at_least "$cliv" 0.5.13; then
  echo "codexbar (other plans, optional):"
  "$cli" codexbar --lang en </dev/null 2>&1 | head -16 | sed 's/^/  /'
fi
if [ -n "$cli" ] && [ -n "$cliv" ] && at_least "$cliv" 0.5.30; then
  echo "connections (other plans: native or CodexBar):"
  "$cli" connections --lang en </dev/null 2>&1 | head -12 | sed 's/^/  /'
fi
# These records are this machine's, from whichever session ran last.
if m=$(ago "$state/hook-ran"); then
  r=$(head -1 "$state/hook-result" 2>/dev/null)
  echo "hook: last ran ${m} min ago on this machine (any session), plugin $(cat "$state/hook-ran" 2>/dev/null)${r:+, result: $r}"
  case $r in failed*) if s=$(ago "$state/hook-ok"); then echo "hook-last-success: ${s} min ago"; else echo "hook-last-success: never"; fi ;; esac
else echo "hook: has not run yet (it runs when you send a message; disabled hooks or a managed policy stop it)"; fi
r=$(head -1 "$state/hook-result" 2>/dev/null)
if [ "$hints_status" = 'automatic-hints: off' ]; then
  echo "hints: off by choice; explicit questions still work"
elif ! hook_current; then
  echo "hints: allow the hook in Codex"
elif [ -n "$cli" ] && [ -n "$cliv" ] && at_least "$cliv" "$min_cli" && [ -f "$state/hook-ran" ]; then
  case $r in
    failed*) echo "hints: failing (the last run could not compute them; the next message retries)" ;;
    ok) echo "hints: computed on the last run; missing quota readings remain unknown" ;;
    *) echo "hints: not verified yet (send a message, then check again)" ;;
  esac
else
  echo "hints: off until the CLI is ok and the hook has run"
fi
