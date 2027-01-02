// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { plan, readCaptures } from "../design-captures-plan.mjs";
import { assertListed } from "./design-captures-helpers.mjs";

const registry = readCaptures();

test("the Deck light scenario takes both finishes at the three far places, in one language", () => {
  const p = plan("Design-captures: 2083-te-deck-light", registry);
  assert.equal(p.error, undefined);
  const [s] = p.scenarios;
  const harness = fs.readFileSync(new URL("../../desktop/native/tools/ci/design-capture-pilot/DesignCapture2487.swift", import.meta.url), "utf8");
  assertListed(s, ["deck-light"]);
  assert.deepEqual(s.locales, ["en-US"]);
  const places = [...harness.matchAll(/\("(deck-light-[\w-]+)", /g)].map((m) => m[1]);
  assert.deepEqual(places, ["deck-light-far-left", "deck-light-far-right", "deck-light-low"]);
  assert.deepEqual(s.outputs, ["manifest.json", ...["silver", "black"].flatMap((finish) => places.map((place) => `${place}-${finish}-en-US.png`))]);
  const app = fs.readFileSync(new URL("../../desktop/native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/CommunityCockpitApplicationFactory.swift", import.meta.url), "utf8");
  assert.match(app, /deckLightFollowsKey = "experimentalDeckLightFollows"/);
  assert.ok(harness.includes("set(true, forKey: CockpitConsoleOwner.deckLightFollowsKey)"));
  assert.ok(harness.includes("removeObject(forKey: CockpitConsoleOwner.deckLightFollowsKey)"));
});
