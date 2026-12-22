#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# The cockpit commands u11-cockpit.yml and the cloud preflight (scripts/ci-ok/linux-ci.sh) both run. It lives under
# desktop/cockpit/ so that a change to it is in the workflow's own scope.
set -eo pipefail
cd "$(dirname "$0")/../.."
step=$1
shift
case "$step" in
  deps)
    npm ci --prefix desktop/cockpit --ignore-scripts
    ;;
  check)
    npm run check --prefix desktop/cockpit
    ;;
  unit)
    npm test --prefix desktop/cockpit
    ;;
  browser)
    (cd desktop/cockpit && npx playwright install --with-deps webkit)
    if [[ $EUID -eq 0 ]]; then sudo=(); else sudo=(sudo); fi
    "${sudo[@]}" apt-get install -y --no-install-recommends fonts-noto-cjk
    ;;
  webkit)
    if [[ $# -gt 0 ]]; then npm run test:webkit --prefix desktop/cockpit -- "$@"; else npm run test:webkit --prefix desktop/cockpit; fi
    ;;
  *)
    echo "Unknown cockpit step: $step" >&2
    exit 2
    ;;
esac
