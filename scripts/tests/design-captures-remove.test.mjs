// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { plan, readCaptures } from "../design-captures-plan.mjs";

const registry = readCaptures();

test("the Remove scenario presents the app's own sheet and the Deck after it, in every finish and language (#3621)", () => {
  const p = plan("Design-captures: 3621-te-remove-subscription", registry);
  assert.equal(p.error, undefined);
  assert.equal(p.npm, true, "the Deck pages are the official bundle");
  const [scenario] = p.scenarios;
  const file = "desktop/native/tools/ci/design-capture-pilot/DesignCapture3621.swift";
  const deck = "desktop/native/tools/ci/design-capture-pilot/DesignCapture2487.swift";
  const tests = "desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/";
  assert.deepEqual(scenario.harnessFiles, [`${tests}HostedDesignCapture.swift`, `${tests}G1SettingsJourneys.swift`, deck, file]);
  const harness = fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
  assert.ok(harness.includes(`func ${scenario.filter.split("/")[1]}()`));
  // The sheet is the app's, so a head that changes its words or buttons is pictured as it is.
  assert.match(harness, /TEManagedSubscriptions\.removalAlert\(.*\n\s*alert\.beginSheetModal\(for: window\)/);
  // Both sentences of the sheet are pictured: with local usage history and without it.
  assert.match(harness, /"remove-sheet-\\\(suffix\)"[^\n]*\n\s*language: language, hasLocalHistory: true\)/);
  assert.match(harness, /"remove-sheet-no-history-\\\(suffix\)"[^\n]*\n\s*language: language, hasLocalHistory: false\)/);
  // The Deck after the removal is the fixture's scene, and each of its three pictures waits for the removed name to be gone.
  assert.match(harness, /edgeDeck\(capture, area: "after-remove"/);
  const scene = fs.readFileSync(new URL(`../../${deck}`, import.meta.url), "utf8").split('case "after-remove":')[1].split('case "deck-light":')[0];
  for (const page of ["usage", "where", "models"]) {
    assert.match(scene, new RegExp(`press\\("key-page-${page}"\\)\\s+try await waitDOM\\(".*&& \\\\\\(gone\\)"\\)\\s+images\\.append\\(try await image\\("after-remove-${page}"\\)\\)`));
  }
  const pictures = ["remove-sheet", "remove-sheet-no-history", "after-remove-usage", "after-remove-where", "after-remove-models"]
    .flatMap((name) => ["silver", "black"].flatMap((finish) => ["en-US", "zh-CN"].map((locale) => `${name}-${finish}-${locale}.png`)));
  assert.deepEqual(scenario.outputs, ["manifest.json", ...pictures]);
});
