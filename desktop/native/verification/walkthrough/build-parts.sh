#!/bin/bash
# SPDX-License-Identifier: MIT
# Run from the pinned subject checkout. Only the closed app and its separate page may travel.
set -euo pipefail
tools="$GITHUB_WORKSPACE/desktop/native/tools/distribution"
build="$RUNNER_TEMP/subject-build"
parts="$RUNNER_TEMP/parts"
[[ "$(git rev-parse HEAD)" == "$SHA" ]]
python3 "$tools/source_cli.py" --subject . --sha "$SHA" --out "$RUNNER_TEMP/cli-archives"
bash desktop/native/tools/package-neutral.sh "$RUNNER_TEMP/cli-archives" "$build" --owner-test-parts
app=$(bash "$GITHUB_WORKSPACE/desktop/native/verification/walkthrough/one-app.sh" "$build")
python3 "$tools/check_cli_pin_consistency.py" --repo . --app "$app" --source-sha "$SHA"
mkdir "$parts"
ditto "$app" "$parts/ModelPlan.app"
ditto "$build/Cockpit" "$parts/Cockpit"
python3 "$tools/owner_test_parts.py" check-parts --parts "$parts" --repo .
# This walkthrough has no updater or embedded archives. Refuse extra bundles even inside resources.
extra=$(find "$parts" -mindepth 2 \( -iname '*.app' -o -iname '*.zip' -o -iname '*.tar*' -o -iname '*.tgz' \) -print)
[[ -z "$extra" ]]
codesign --verify --deep --strict "$parts/ModelPlan.app"
