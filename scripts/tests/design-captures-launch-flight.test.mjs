// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import test from "node:test";
import { plan, readCaptures } from "../design-captures-plan.mjs";
import { harnessText } from "./design-captures-helpers.mjs";

const registry = readCaptures();

test("#4126 captures the flight, picker and rocket inspection in both finishes and languages", () => {
  const result = plan("Design-captures: 4126-te-launch-flight", registry);
  assert.equal(result.error, undefined);
  const [scene] = result.scenarios;
  const pictures = ["rest", "menu", "unticked", "unticked-folded", "ten", "turned", "near", "back"];
  assert.deepEqual(scene.outputs, ["manifest.json", ...pictures.flatMap(name => ["silver", "black"].flatMap(finish =>
    ["en-US", "zh-CN"].map(locale => `flight-${name}-${finish}-${locale}.png`)))]);
  const swift = harnessText(scene);
  for (const name of pictures) assert.ok(swift.includes(`picture("${name}")`), name);
});
