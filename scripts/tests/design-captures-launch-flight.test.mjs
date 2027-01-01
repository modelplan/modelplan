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
  const expected = pictures.flatMap(name => ["silver", "black"].flatMap(finish =>
    ["en-US", "zh-CN"].map(locale => `flight-${name}-${finish}-${locale}.png`)));
  expected.splice(8, 0, "flight-engine-black-zh-CN.png");
  assert.deepEqual(scene.outputs, ["manifest.json", ...expected]);
  const swift = harnessText(scene);
  assert.match(swift, /finish == "black" && locale == "zh-CN"[\s\S]+?zoom === 1[\s\S]+?picture\("engine"\)/);
  assert.match(swift, /plates, axis/);
  assert.match(swift, /"models-launch"/);
  for (const name of pictures) assert.ok(swift.includes(`picture("${name}")`), name);
});
