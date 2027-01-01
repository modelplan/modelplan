// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { plan, readCaptures } from "../design-captures-plan.mjs";
import { assertListed } from "./design-captures-helpers.mjs";

const registry = readCaptures();

test("#4409 registers the empty Deck, Where and the setup tooltip", () => {
  const scenes = [
    ["4409-te-deck-no-tool", ["deck-no-tool"]],
    // The state where-no-project draws both of its pictures.
    ["4409-te-where-no-project", ["where-no-project"], ["where-no-project-rest"]],
    ["4409-te-setup-menu-tip", []],
  ];
  for (const [id, states, extraPictures = []] of scenes) {
    const result = plan("Design-captures: " + id, registry);
    assert.equal(result.error, undefined);
    const [scene] = result.scenarios;
    const source = scene.harnessFiles.map(file => fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8")).join("\n");
    assert.ok(source.includes(`func ${scene.filter.split("/")[1]}()`), id);
    if (states.length) assertListed(scene, states);
    for (const extra of extraPictures) assert.ok(source.includes(`image("${extra}")`), extra);
    const pictures = [...states, ...extraPictures].flatMap(stem => ["silver", "black"].flatMap(finish =>
      ["en-US", "zh-CN"].map(locale => `${stem}-${finish}-${locale}.png`)));
    assert.deepEqual(scene.outputs, states.length ? ["manifest.json", ...pictures] : ["status-tooltip-zh-CN.png"]);
  }
});
