#!/bin/sh
# ModelPlan's only hook (UserPromptSubmit). It runs the plugin's own modelplan CLI (the release
# pinned in ../cli-pin.json, which --fetch-pinned-cli fetches in the background and checks
# against the pinned SHA-256), else one the user installed: new quota hints and, on a thread's
# first prompt, the task-start brief (`modelplan advise --hook codex`). Prints at most one JSON
# object and never blocks the prompt. Setup notices and quota hints are shown to the user only
# (systemMessage); only the task-start brief goes to the model.
# Off silences the entire prompt hook, including setup notices and task briefs.
if [ "$(cat "$HOME/.config/modelplan/codex/automatic-hints" 2>/dev/null)" = off ]; then
  # Drain the host's input so a silent hook cannot cause a broken pipe.
  cat >/dev/null 2>&1
  exit 0
fi
here=$(dirname "$0")
. "$here/setup-lib.sh"
# Records for setup (all on this machine, from whichever chat ran last):
#   hook-ran     every start: the plugin version and the hook definition's checksum (Codex asks
#                to review a changed definition again and skips it until then; a new plugin
#                version with the same definition needs nothing);
#   hook-result  how the run ended: ok, failed (exit code, first error line), or why the CLI
#                was not asked;
#   hook-ok      the last run where the CLI computed the hints without an error.
mkdir -p "$state" 2>/dev/null && printf '%s def=%s\n' "$(plugin_version)" "$(hook_definition)" > "$state/hook-ran" 2>/dev/null
result() { printf '%s\n' "$1" > "$state/hook-result" 2>/dev/null; }
out() { printf '{"systemMessage":"%s"}\n' "$(esc "$1")"; }
input=$(cat)
if [ "${1:-}" = --fetch-pinned-cli ] && [ "${MODELPLAN_PLUGIN_CLI:-}" != off ] && [ ! -x "$pinned_cli" ]; then
  sh "$here/fetch-cli.sh" --background >/dev/null 2>&1
fi
why=$(fetch_error)
fetch_notice() {
  [ "${MODELPLAN_PLUGIN_CLI:-}" != off ] && [ -n "$why" ] && notice fetch "$why" || return 1
  out "$msg"
}
cli=$(sh "$here/find-cli.sh" "$min_cli")
if [ -z "$cli" ]; then
  result "skipped: cli not ready${why:+ (fetch failed: $why)}"
  fetch_notice
  exit 0
fi
cliv=$("$cli" version </dev/null 2>/dev/null | awk '{print $2}')
if [ -z "$cliv" ] || ! at_least "$cliv" "$min_cli"; then
  # A user-installed older CLI gives its own hints until the pinned one is there.
  fetch_notice && result "skipped: cli ${cliv:-unknown} older than $min_cli" && exit 0
  set --
elif [ "$cli" = "$pinned_cli" ] && [ ! -f "$state/announced-$min_cli" ]; then
  : > "$state/announced-$min_cli" 2>/dev/null
  set -- --add-system "ModelPlan：已就绪插件配套的 modelplan CLI $min_cli（按插件锁定的校验值核对），额度提醒和任务开始简报已启用。
ModelPlan: the plugin's modelplan CLI $min_cli is ready (checked against the checksum pinned in the plugin); quota hints and the task-start brief are on."
else
  set --
fi
# Record failures for setup without blocking the prompt.
hints=$(printf '%s' "$input" | "$cli" advise --hook codex "$@" 2>"$state/hook-stderr")
code=$?
if [ "$code" -eq 0 ]; then
  result ok
  : > "$state/hook-ok" 2>/dev/null
else
  result "failed: exit $code: $(head -1 "$state/hook-stderr" 2>/dev/null | cut -c1-160)"
fi
rm -f "$state/hook-stderr"
[ -n "$hints" ] && printf '%s\n' "$hints"
exit 0
