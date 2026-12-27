#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
set -euo pipefail

repo=$(cd "$(dirname "$0")/../../../.." && pwd)
scratch=$(mktemp -d "${TMPDIR:-/tmp}/modelplan-reader-journeys.XXXXXXXX")
trap 'rm -rf "$scratch"' EXIT

# The journeys draw the Deck's own page.
npm ci --prefix "$repo/desktop/cockpit" --ignore-scripts
npm run build --prefix "$repo/desktop/cockpit"
npm run build:official --prefix "$repo/desktop/cockpit"
(cd "$repo" && python3 desktop/native/ModelPlanCockpitWeb/check-bundle-pins.py)

go -C "$repo/cli" build -tags modelplan_reader_journey -o "$scratch/modelplan-journey" ./cmd/modelplan
MODELPLAN_READER_JOURNEY_REGISTRY="$repo/cli/internal/quota/routes.registry.json" \
MODELPLAN_READER_JOURNEY_CLI="$scratch/modelplan-journey" \
  swift test --package-path "$repo/desktop/native/ModelPlanAppIntegration" --scratch-path "$scratch/swift" \
  --jobs 2 --filter D726ReaderRouteJourneys 2>&1 | tee "$scratch/swift-test.log"

grep -Fq "Test Case '-[ModelPlanAppIntegrationTests.D726ReaderRouteJourneys testD726_ConsentToRealReaderCardByRoute]' passed" "$scratch/swift-test.log" \
  || { echo "The native reader journey test did not run and pass" >&2; exit 1; }
node "$repo/scripts/train/journey-surfaces.mjs" "$scratch/swift-test.log"
