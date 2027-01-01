// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { plan, readCaptures } from "../design-captures-plan.mjs";

test("the Deck tour step 4 capture requests four base pictures and two Chinese focus pictures", () => {
  const registry = readCaptures();
  const result = plan("Design-captures: 4422-te-tour-step4", registry);
  assert.equal(result.error, undefined);
  assert.equal(result.scenarios.length, 1);
  const [scene] = result.scenarios;
  assert.equal(scene.id, "4422-te-tour-step4");
  const finishes = ["silver", "black"];
  assert.deepEqual(scene.outputs, [
    ...finishes.flatMap(finish => ["en-US", "zh-CN"].map(locale => `tour-step4-2x-${finish}-${locale}.png`)),
    ...finishes.map(finish => `tour-step4-next-focus-2x-${finish}-zh-CN.png`),
  ]);
  assert.equal(scene.npmBuild, true);
  const [, method] = scene.filter.split("/");
  assert.ok(scene.harnessFiles.some(file => file.endsWith("/DesignCapture4422.swift")));
  const harness = scene.harnessFiles
    .map(file => readFileSync(new URL(`../../${file}`, import.meta.url), "utf8"))
    .join("\n");
  assert.ok(harness.includes(`func ${method}()`));
  assert.match(harness, /tour: true, onFailure:/);
  assert.match(harness, /page\.waitForDeck\("native Deck tour reopened"/);
  assert.match(harness, /tourPicture\("tour-step4-next-focus-2x", in: keyWindow\)/);
});
