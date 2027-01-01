// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { readCaptures } from "../design-captures-plan.mjs";
import { sharedHarness, assertListed } from "./design-captures-helpers.mjs";

const registry = readCaptures();

test("the kept readings and comparison scenes use their registered Deck states and steps (#4286)", () => {
  const kept = registry.scenarios["te-usage-kept-readings"];
  assertListed(kept, ["usage-kept", "usage-unbound-name"]);
  const comparison = registry.scenarios["te-comparison-end"];
  const own = sharedHarness.replace("2487", "4295");
  assert.ok(comparison.harnessFiles.includes(own));
  const source = fs.readFileSync(new URL("../../" + own, import.meta.url), "utf8");
  assert.ok(source.includes(`func ${comparison.filter.split("/")[1]}()`));
  assert.match(source, /edgeDeck\(capture, area: "models-current-high"/);
  assert.match(source, /verificationSetHostVisibility/);
  assert.match(source, /deck-comparison-other-tier-alerts-open/);
});
