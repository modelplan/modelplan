#!/bin/bash
# SPDX-License-Identifier: MIT
# #3053: the window-server (GUI) classes that name a type the pull request changes, run in the pull request's own hosted
# Mac job on the products that job has already built (mac-compile-pr-job.yml; docs/mac-ci.md, "Pull request Mac job").
#
#   env BASE     the live PR base; empty when the comparison cannot be read
#       HEAD     the recorded merge result, even if Git's HEAD has moved
#       ROCKET_FROZEN_BASE_REF  the main commit for all exclusions
#       SCRATCH  the scratch path that holds the built app-integration tests
#       MODELPLAN_U11_TEST_CLI  the real CLI of this head for the tests that start it; without it they skip, which is red
#       GUI_SECONDS (default 280, or 1710 for the required whole leg)  the time cap
#       GUI_IDLE_SECONDS (default 90)  a run that the cap stopped after this long without a line of output hung
#
# Red: a failed test, a share that did not run exactly as selected, a skip that gui-left-out.json on main does not allow, a
# selected class that did not run without a reason on main, a hang, or a cap reached before one class finished. Green with
# names: classes that did not fit into the cap (a warning; the closest to the change run first) and classes listed as
# unstable (gui-unstable.json on main). The main train runs both.
# A selection that cannot be made asks for the whole hosted GUI share. The last line names what ran and what was left out.
set -euo pipefail
tools=desktop/native/tools/ci
pkg=desktop/native/ModelPlanAppIntegration
dir="${RUNNER_TEMP:?}/pr-gui"
limit=${GUI_SECONDS:-280}
idle_limit=${GUI_IDLE_SECONDS:-90}
only=full
rm -rf "$dir"; mkdir -p "$dir"
list="$dir/list.txt"; all="$dir/all.log"; late="$dir/late.txt"
: > "$all"; : > "$late"
select_py="$tools/gui_test_selection.py"
main=${ROCKET_FROZEN_BASE_REF:-origin/main}
partition() { python3 "$tools/native_test_partition.py" "$1" --package app-integration --leg hosted-gui --list "$list" "${@:2}"; }

finish() {
  local status=$? line
  [ -z "${dock_hidden:-}" ] || { defaults write com.apple.dock autohide -bool false; killall Dock || true; }
  # One line in any case. When it cannot be made the step is red: "mac pr result" asks for it. 3: it names a refused class.
  line=$(python3 "$select_py" report --unstable-ref "$main" --only "$only" --log "$all" --late "$late") || { [ $? = 3 ] || line=; status=1; }
  if [ -s "$late" ] && [ "$only" != whole ]; then
    echo "::warning title=GUI classes held for the main train::did not fit into the time cap: $(paste -sd, "$late")"
  fi
  if [ -n "$line" ]; then
    line="$line; $([ "$status" = 0 ] && echo passed || echo FAILED) in ${SECONDS} s"
    echo "$line"
    echo "$line" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
    echo "line=$line" >> "${GITHUB_OUTPUT:-/dev/null}"
  fi
  exit "$status"
}
trap finish EXIT
capped() { perl "$tools/gui-watchdog.pl" "$((limit > SECONDS ? limit - SECONDS : 1))" "$@"; } # 142: stopped with all its children

if [ -n "${BASE:-}" ]; then
  only=$(python3 "$select_py" types --base "$BASE" --head "$HEAD") || only=full
else
  echo "::warning::the merge base could not be read; the whole hosted GUI share is asked for"
fi
[[ $only =~ ^(full|none|[A-Za-z_][A-Za-z0-9_]*(,[A-Za-z_][A-Za-z0-9_]*)*)$ ]] || only=full
if [ "$only" = whole ]; then
  limit=${GUI_SECONDS:-1710}
fi
# For native changes even an empty selection needs checking against the built suite.
if [ "$only" = none ] && git diff --quiet "$BASE" "$HEAD" -- desktop/native; then
  exit 0
fi
capped swift test list --package-path "$pkg" --scratch-path "$SCRATCH" --skip-build > "$list" ||
  { echo "::error::the GUI classes could not be listed"; exit 1; }
if [ "$only" != whole ]; then
  only=$(python3 "$select_py" check-list --list "$list" --only "$only")
  if [ "$only" = whole ]; then
    limit=${GUI_SECONDS:-1710}
  fi
fi
echo "GUI selection, the closest first: $only"
[ "$only" != none ] || exit 0
python3 "$select_py" batches --only "$only" --unstable-ref "$main" > "$dir/batches.txt"
[ -s "$dir/batches.txt" ] && [ -n "$(cat "$dir/batches.txt")" ] || exit 0 # every selected class is listed as unstable

# A hosted display is 1024 x 768 points; with the system Dock on it nine cockpit window tests skip (#3053). It comes back
# afterwards, so the design captures see the screen they always saw.
if [ "${RUNNER_ENVIRONMENT:-}" = github-hosted ]; then
  dock_hidden=1
  defaults write com.apple.dock autohide -bool true
  killall Dock || true
fi

# Before anything runs: every asked class that has tests in this build's source is in the built suite.
partition plan --only "$(paste -sd, "$dir/batches.txt")" --require-selected --args "$dir/args.txt"
if [ ! -s "$dir/args.txt" ]; then
  # Every selected class is one that a hosted Mac cannot run (ownerGui) or a Rocket-only one; the last line names them.
  [[ $only != full && $only != whole ]] || { echo "::error::the whole GUI share planned no tests"; exit 1; }
  exit 0
fi

failed=0; finished=0; stopped=
# XCTest writes each line at once instead of in blocks, so a run that is stopped has said what it did.
export NSUnbufferedIO=YES
while IFS= read -r batch <&3; do
  if [ -n "$stopped" ] || [ "$SECONDS" -ge "$limit" ]; then
    stopped=1; tr , '\n' <<< "$batch" >> "$late"; continue
  fi
  partition plan --only "$batch" --args "$dir/args.txt" > /dev/null
  [ -s "$dir/args.txt" ] || continue
  selection=()
  while IFS= read -r argument; do selection+=("$argument"); done < "$dir/args.txt"
  log="$dir/batch.log"; status=0
  GUI_TIMEOUT_FILE="$dir/deadline" capped swift test --package-path "$pkg" --scratch-path "$SCRATCH" --jobs 2 --skip-build "${selection[@]}" 2>&1 | tee "$log" || status=$?
  if [ "$status" = 142 ]; then
    stopped=1
    if [ "$only" = whole ]; then
      echo "::error::the required whole GUI leg reached the time cap"
      failed=1
    fi
    stopped_at=$(cat "$dir/deadline" || date +%s)
    idle=$((stopped_at - $(python3 -c 'import os, sys; print(int(os.stat(sys.argv[1]).st_mtime))' "$log")))
    if [ "$idle" -ge "$idle_limit" ]; then
      echo "::error::the GUI classes hung: no output for ${idle} s before the time cap; last line: $(tail -n 1 "$log")"; failed=1
    fi
    if [ "$only" != whole ]; then
      done_=$(python3 "$select_py" cut --unstable-ref "$main" --only "$batch" --log "$log") || failed=1
      tr , '\n' <<< "$batch" | grep -vxF -f <(tr , '\n' <<< "$done_") >> "$late" || true
      batch=$done_
    fi
  elif [ "$status" != 0 ]; then
    failed=1
  fi
  cat "$log" >> "$all"
  # Exactly the batch (of a stopped one, the classes it finished) ran, nothing failed, and every skip is one that main allows here.
  partition verify --left-out-ref "$main" --only "$batch" --log "$log" || failed=1
  [ "$batch" = none ] || finished=1
done 3< "$dir/batches.txt"
[ "$finished" = 1 ] || { echo "::error::the time cap was reached before one GUI class finished"; failed=1; }
exit "$failed"
