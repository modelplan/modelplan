// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

// #4286: an area that only names Deck states lists them in its scene file, and this one test draws them.
export const LIST_FILTER = "G1SettingsJourneys/testHostedDesignCaptureStates";
export const sharedHarness = "desktop/native/tools/ci/design-capture-pilot/DesignCapture2487.swift";
export const harnessText = scenario => scenario.harnessFiles.map(file => fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8")).join("\n");

export function assertListed(scenario, states, locales) {
  assert.equal(scenario.filter, LIST_FILTER);
  assert.deepEqual(scenario.states, states);
  if (locales) assert.deepEqual(scenario.locales, locales);
}
