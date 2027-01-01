// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { plan, readCaptures } from "../design-captures-plan.mjs";

const registry = readCaptures();

test("#4230 captures both Deck windows from release, with a timing record even for missed pictures", () => {
  const result = plan("Visual-change: place cue\nDesign-captures: 4230-deck-first-frame", registry);
  assert.equal(result.error, undefined);
  const [scene] = result.scenarios;
  assert.equal(scene.npmBuild, true);
  // #4268: the Deck before the page's first frame, in both finishes and languages.
  assert.deepEqual(scene.outputs, ["frames.json", "names-silver-en.png", "names-silver-zh-CN.png",
    "names-black-en.png", "names-black-zh-CN.png"]);
  const swift = fs.readFileSync(new URL("../../" + scene.harnessFiles[0], import.meta.url), "utf8");
  assert.ok(swift.includes(`func ${scene.filter.split("/")[1]}()`));
  assert.match(swift, /\[0, 16, 33, 66, 100, 200, 400\]/);
  assert.match(swift, /including: \[under, body\]/);
  assert.doesNotMatch(swift, /HostedDesignCapture\(/);
});
