// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { plan, readCaptures } from "../design-captures-plan.mjs";
import { sharedHarness } from "./design-captures-helpers.mjs";

const registry = readCaptures();

test("the live Usage press covers every stage with the lamp off and on (#4342)", () => {
  const id = "te-deck-key-press";
  const result = plan("Design-captures: 2487-te-deck, " + id, registry);
  assert.equal(result.error, undefined);
  const scene = result.scenarios.find(s => s.id === id);
  assert.equal(scene.filter, "G1SettingsJourneys/testHostedDesignCaptureDeckKeyPress");
  const states = ["rest", "half-down", "held", "half-up", "released"];
  const pictures = states.flatMap(state => ["quota", "usage"].flatMap(page =>
    ["silver", "black"].flatMap(finish => ["en-US", "zh-CN"].map(locale =>
      `usage-${state}-${page}-${finish}-${locale}.png`))));
  assert.deepEqual(scene.outputs, ["manifest.json", ...pictures]);
  assert.ok(scene.harnessFiles.includes(sharedHarness));
  const own = sharedHarness.replace("2487", "4342");
  assert.ok(scene.harnessFiles.includes(own));
  const press = fs.readFileSync(new URL("../../" + own, import.meta.url), "utf8");
  assert.match(press, /func testHostedDesignCaptureDeckKeyPress\(\)[^\n]*\n\s*try await edgeCaptures\("key-press"\)/);
  assert.match(press, /edgeDeck\(capture, area: "deck",[^)]*reduceMotion: false\)/);
  assert.match(press, /if shell\.redraw\.isOwed \{ shell\.draw\(\) \}/);
  assert.match(press, /try await g1Wait\("Usage .*presented on /);
  assert.match(press, /shell\.drawCount > draws/);
  assert.match(press, /shown\.time > before/);
  assert.match(press, /abs\(shown\.keyDepth - depth\) < 0\.000001/);
  assert.match(press, /abs\(shell\.submittedKeyDepth - depth\) < 0\.000001/);
  assert.match(press, /XCTAssertEqual\(shell\.submittedKeyDepth, depth, accuracy: 0\.000001/);
  assert.doesNotMatch(press, /shell\.redraw\.isOwed, let light/);
  assert.match(press, /guard let light = try\? await shadowOnScreen\(\)/);
  assert.match(press, /heldLight = try await shadowOnScreen\(\)/);
  assert.match(press, /TEKeyTravel\.pose\(sampled\)\.cast/);
  assert.match(press, /shot\["keyDepth"\] = shell\.submittedKeyDepth/);
  assert.match(press, /\(depth == 0 \|\| change > 2\)/);
  assert.match(press, /captureSingleWindow\(window, scale: scale\)/);
  assert.match(press, /abs\(\(light - restLight\) - change\) <= 1/);
  assert.match(press, /deckPage\.scaledImage\("usage-rest-.*", 2\)/);
  assert.match(press, /capture\.capture\(window, scenario: "usage-/);
  assert.match(press, /locale: locale, scale: 2, activate: false/);
  assert.deepEqual([...press.matchAll(/photograph\("([\w-]+)", after: (\d+)/g)].map(m => [m[1], Number(m[2])]),
    [["half-down", 29], ["held", 29], ["half-up", 25], ["released", 21]]);
});
