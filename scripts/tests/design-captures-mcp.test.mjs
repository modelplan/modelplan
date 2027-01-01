// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { plan, readCaptures } from "../design-captures-plan.mjs";

const registry = readCaptures();

test("the Deck MCP pictures use the engine scenes on both finishes and in both languages", () => {
  const result = plan("Design-captures: 4164-te-mcp-count", registry);
  assert.equal(result.error, undefined);
  assert.equal(result.npm, true);
  const [scenario] = result.scenarios;
  const harness = fs.readFileSync(new URL("../../" + scenario.harnessFiles.find(file => file.endsWith("DesignCapture4164.swift")), import.meta.url), "utf8");
  assert.ok(harness.includes("func " + scenario.filter.split("/")[1] + "()"));
  const { scenes } = JSON.parse(fs.readFileSync(new URL("../../schema/app-cli/surfaces/scenes.json", import.meta.url)));
  const pictures = ["alone-selected"];
  for (const [, name, picture] of harness.matchAll(/\("(count-only[a-z-]*)", "([a-z-]+)"\)/g)) {
    const scene = scenes.find(scene => scene.name === name);
    const account = scene.projection.rows.find(row => row.id === "zai").accounts[0];
    assert.equal(account.windows[0].mcpRemaining, 3);
    assert.ok(account.quotaDisplay[0].availabilityNotice);
    pictures.push(picture);
  }
  assert.equal(pictures.length, 5);
  const files = pictures.flatMap(picture => ["silver", "black"].flatMap(finish =>
    ["en-US", "zh-CN"].map(locale => `deck-count-only-${picture}-${finish}-${locale}.png`)));
  assert.deepEqual([...scenario.outputs].sort(), ["manifest.json", "contact-sheet.html", ...files].sort());
});
