// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import test from "node:test";
import { plan, readCaptures } from "../design-captures-plan.mjs";
import { sharedHarness, harnessText, assertListed } from "./design-captures-helpers.mjs";

const registry = readCaptures();

test("the refill scene restarts the same window from 7% and captures both Deck finishes (#3798)", async () => {
  const result = plan("Design-captures: 3798-te-refill", registry);
  assert.equal(result.error, undefined);
  const [scenario] = result.scenarios;
  const pictures = (name, locales) => ["silver", "black"].flatMap(finish => locales.map(locale => `${name}-${finish}-${locale}.png`));
  assert.deepEqual(scenario.outputs, ["manifest.json", ...pictures("deck-refill", ["en-US", "zh-CN"]),
    ...pictures("deck-refill-long-name", ["en-US"])]);
  const harness = harnessText(scenario);
  assert.ok(scenario.harnessFiles.includes(sharedHarness));
  assert.ok(scenario.harnessFiles.includes(sharedHarness.replace("2487", "3798")));
  assert.ok(harness.includes('func testHostedDesignCapture3798() async throws {'));
  assert.ok(harness.includes('try await edgeCaptures("refill") {'));
  const script = harness.split('private static let reviewScenes = """')[1].split('"""')[0];
  const reviewScene = Function(script + "\nreturn reviewScene")();
  const { teEdgeFixture } = await import("../../desktop/tests/cockpit/te-edge-fixture.mjs");
  const reading = name => reviewScene(teEdgeFixture, name, "2026-12-24T12:00:00Z").projection.rows[0].accounts[0].windows[0];
  const before = reading("refill"), after = reading("refilled");
  assert.equal(before.id, after.id);
  assert.deepEqual([before.remainingPercent, after.remainingPercent], [7, 100]);
  assert.ok(Date.parse(after.resetsAt) > Date.parse(before.resetsAt));
  // The harness draws Chinese too, and the long name only in English, at 2x.
  assert.ok(harness.includes('locales: [String] = ["en-US", "zh-CN"]'));
  assertListed(registry.scenarios["3691-te-no-usage-source"], ["no-usage-source"], ["zh-CN"]);
  assertListed(registry.scenarios["2083-te-deck-light"], ["deck-light"], ["en-US"]);
  assert.ok(harness.includes('for variant in locale == "en-US" ? ["refill", "refill-long-name"] : ["refill"]'));
  assert.ok(harness.includes('return [try await page.scaledImage("deck-" + area, 2)]'));
  // One picture that fails leaves the others.
  assert.ok(harness.includes('XCTFail("deck-\\(variant)-\\(suffix).png: \\(error)")'));
  // A hosted Mac has Reduce Motion on: the scene says that motion was chosen, or no FULL display is drawn.
  assert.ok(harness.includes('motion: true) { page in'));
  assert.ok(harness.includes('teMotionOff: motion,'));
  // What the Mac waits for is what te-deck.spec.mjs checks on this data.
  assert.ok(harness.includes('try await waitDOM("document.querySelector(\'.te-dot svg text[y=\\"56\\"]\')?.textContent === \'FULL\'")'));
  assert.ok(harness.includes('try await waitDOM("document.querySelector(\'.te-dot svg text.name\')?.textContent === \'GitHub Copilot\'")'));
  // The harness takes the long name from the app's own title of the tool.
  assert.ok(harness.includes('let longName: SettingsConnectionTool? = name.hasSuffix("-long-name") ? .copilot : nil'));
  assert.ok(harness.includes("longName.map { SettingsText($0.title, $0.title) }"));
  const title = { en: "GitHub Copilot", zh: "GitHub Copilot" };
  const row = name => reviewScene(teEdgeFixture, name, "2026-12-24T12:00:00Z", "long-tool", title).projection.rows[0];
  for (const name of ["refill-long-name", "refilled-long-name"]) {
    assert.deepEqual([row(name).id, row(name).name], ["long-tool", title]);
  }
  const long = [row("refill-long-name"), row("refilled-long-name")].map(value => value.accounts[0].windows[0]);
  assert.equal(long[0].id, long[1].id);
  assert.deepEqual(long.map(window => window.remainingPercent), [7, 100]);
  assert.ok(Date.parse(long[1].resetsAt) > Date.parse(long[0].resetsAt));
  // Only a plan-wide window brings the FULL display.
  assert.deepEqual([long[0].poolKey, before.poolKey], ["main", "main"]);
});
