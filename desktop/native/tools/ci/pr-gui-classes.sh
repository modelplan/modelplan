#!/bin/bash
# SPDX-License-Identifier: MIT
# #3053: the window-server (GUI) classes that name a type the pull request changes, run in the pull request's own hosted
# Mac job on the products that job has already built (mac-compile-pr-job.yml; docs/mac-ci.md, "Pull request Mac job").
#
#   env BASE     the merge base of main and the head; empty when it could not be read
#       HEAD     the head commit, checked out in the current directory
#       SCRATCH  the scratch path that holds the built app-integration tests
#       GUI_SECONDS (default 1080)  the time limit for listing and running
#
# Red: a failed test, a share that did not run exactly as selected, a skip the owner's Mac would not make, a hang.
# A selection that cannot be made runs the whole hosted GUI share. The last line names the classes that ran and were left out.
set -euo pipefail
tools=desktop/native/tools/ci
pkg=desktop/native/ModelPlanAppIntegration
tmp=${RUNNER_TEMP:?}
list="$tmp/pr-gui-list.txt"; args="$tmp/pr-gui-args.txt"; log="$tmp/pr-gui.log"
limit=${GUI_SECONDS:-1080}
only=full
rm -f "$list" "$args" "$log"

finish() {
  local status=$? line
  [ -z "${dock_hidden:-}" ] || { defaults write com.apple.dock autohide -bool false; killall Dock || true; }
  # One line in any case. When it cannot be made the step is red: "mac pr result" asks for it.
  line=$(python3 "$tools/gui_test_selection.py" report --only "$only" --log "$log") || { line=; status=1; }
  if [ -n "$line" ]; then
    line="$line; $([ "$status" = 0 ] && echo passed || echo FAILED) in ${SECONDS} s"
    echo "$line"
    echo "$line" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
    echo "line=$line" >> "${GITHUB_OUTPUT:-/dev/null}"
  fi
  exit "$status"
}
trap finish EXIT

guarded() { # guarded <label> <command...>: a hang is stopped with all its children and is red
  local label=$1 left=$((limit - SECONDS)) status=0; shift
  [ "$left" -gt 0 ] || { echo "::error::no time left for the $label of the GUI classes" >&2; return 1; }
  perl "$tools/gui-watchdog.pl" "$left" "$@" || status=$?
  [ "$status" != 142 ] || echo "::error::the $label of the GUI classes hung and was stopped after ${left} s" >&2
  return "$status"
}

if [ -n "${BASE:-}" ]; then
  only=$(python3 "$tools/gui_test_selection.py" types --base "$BASE" --head "$HEAD") || only=full
else
  echo "::warning::the merge base could not be read; the whole hosted GUI share runs"
fi
[[ $only =~ ^(full|none|[A-Za-z_][A-Za-z0-9_]*(,[A-Za-z_][A-Za-z0-9_]*)*)$ ]] || only=full
echo "GUI selection: $only"
[ "$only" != none ] || exit 0

# A hosted display is 1024 x 768 points; with the system Dock on it nine cockpit window tests skip (#3053). It comes back
# afterwards, so the design captures see the screen they always saw.
if [ "${RUNNER_ENVIRONMENT:-}" = github-hosted ]; then
  dock_hidden=1
  defaults write com.apple.dock autohide -bool true
  killall Dock || true
fi

guarded "listing" swift test list --package-path "$pkg" --scratch-path "$SCRATCH" --skip-build > "$list"
python3 "$tools/native_test_partition.py" plan --package app-integration --leg hosted-gui --only "$only" --require-selected --list "$list" --args "$args"
if [ ! -s "$args" ]; then
  # Every selected class is one that a hosted Mac cannot run (ownerGui) or a Rocket-only one; the last line names them.
  [ "$only" != full ] || { echo "::error::the whole GUI share planned no tests"; exit 1; }
  exit 0
fi
selection=()
while IFS= read -r argument; do selection+=("$argument"); done < "$args"
guarded "run" swift test --package-path "$pkg" --scratch-path "$SCRATCH" --jobs 2 --skip-build "${selection[@]}" 2>&1 | tee "$log"
# Exactly the selected share ran, and every skip is one the owner's Mac makes too.
python3 "$tools/native_test_partition.py" verify --package app-integration --leg hosted-gui --only "$only" --list "$list" --log "$log"
