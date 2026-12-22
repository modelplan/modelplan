#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# The Linux test commands used by hosted CI and advisory preflight.
set -eo pipefail
cd "$(dirname "$0")/../.."
check=$1
shift
case "$check" in
  routes)
    if [[ "$ROUTE_BASE" =~ ^[0-9a-f]{40}$ && ! "$ROUTE_BASE" =~ ^0+$ ]]; then
      node scripts/merge-gates/route-contracts.mjs --base "$ROUTE_BASE"
    else
      node scripts/merge-gates/route-contracts.mjs cli/internal/quota/routes.registry.json
    fi
    ;;
  go-tests)
    cd cli
    go vet ./... && go test ./...
    ;;
  releaseguard)
    cd cli
    go run ./internal/releaseguard/cmd --root ..
    ;;
  app-contract)
    make app-cli-contract-check
    ;;
  codex-tests)
    cd codex
    npm ci --ignore-scripts && npm test && npm run build
    ;;
  codex-drift)
    git diff --exit-code -- codex/server.bundle.mjs codex/THIRD-PARTY-NOTICES.md
    ;;
  claude-tests)
    node --test claude-code/tests/*.test.mjs
    ;;
  handshake-tests)
    node --test scripts/tests/lbl-coverage.test.mjs scripts/tests/capability-handshake.test.mjs scripts/tests/preflight.test.mjs
    ;;
  pin-cli)
    node scripts/pin-cli.mjs --check
    ;;
  pin-codexbar)
    node scripts/pin-codexbar.mjs --check
    ;;
  data)
    node --test scripts/data-sync.test.mjs && node scripts/data-sync.mjs --check
    ;;
  skill-package)
    node scripts/package-skill.mjs --check
    ;;
  skill-evals)
    python -m unittest discover -s skills/model-plan/evals -p 'test_*.py' -v
    ;;
  canaries)
    cd cli
    if [[ $# -eq 0 ]]; then set -- ./internal/testenv ./internal/quota ./internal/connections ./cmd/modelplan; fi
    go test -count=1 "$@" -run 'Test(ReaderReason|NativeConnectionReasons|CodexRuntimeErrorOutput|KiroRuntimeErrorOutput|CodexProcessErrorOutput|CodexTimeoutKeepsSafeReason|RuntimeErrorsStayOutOfCLIJSONAndLogs)'
    ;;
  go-stress)
    cd cli
    # One package limit covers all five repetitions; cmd/modelplan alone takes minutes per pass.
    go test -count=5 -timeout 30m "$@"
    ;;
  cockpit)
    npm ci --prefix desktop/cockpit --ignore-scripts
    npm run check --prefix desktop/cockpit
    npm test --prefix desktop/cockpit
    ;;
  cockpit-webkit)
    (cd desktop/cockpit && npx playwright install --with-deps webkit)
    npm run test:webkit --prefix desktop/cockpit
    ;;
  cockpit-stress)
    npm run test:webkit --prefix desktop/cockpit -- --repeat-each=5
    ;;
  codex-matrix)
    bash scripts/ci-ok/linux-ci.sh codex-tests
    bash scripts/ci-ok/linux-ci.sh codex-drift
    ;;
  *)
    echo "Unknown Linux check: $check" >&2
    exit 2
    ;;
esac
