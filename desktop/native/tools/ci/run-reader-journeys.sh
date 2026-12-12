#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
set -euo pipefail

repo=$(cd "$(dirname "$0")/../../../.." && pwd)
scratch=$(mktemp -d "${TMPDIR:-/tmp}/modelplan-reader-journeys.XXXXXXXX")
trap 'rm -rf "$scratch"' EXIT

go -C "$repo/cli" build -tags modelplan_reader_journey -o "$scratch/modelplan-journey" ./cmd/modelplan
MODELPLAN_READER_JOURNEY_CLI="$scratch/modelplan-journey" \
  swift test --package-path "$repo/desktop/native/ModelPlanAppIntegration" --scratch-path "$scratch/swift" \
  --filter D726ReaderRouteJourneys
