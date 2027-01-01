// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { plan, readCaptures } from "../design-captures-plan.mjs";
import { harnessText, assertListed } from "./design-captures-helpers.mjs";

const registry = readCaptures();

test("Where captures unassigned rows in both finishes and languages", () => {
  const p = plan("Design-captures: te-where-unassigned", registry);
  assert.equal(p.error, undefined);
  const [s] = p.scenarios;
  assertListed(s, ["where-unassigned"]);
  const harness = harnessText(s);
  const body = harness.split('case "where-unassigned":')[1].split(/\n        (?:case|default)/)[0];
  assert.match(body, /press\("key-page-where"\)/);
  assert.match(body, /waitDOM\(.*length === 4/);
  assert.match(body, /image\("where-unassigned"\)/);
  assert.deepEqual(s.outputs, ["manifest.json",
    "where-unassigned-silver-en-US.png", "where-unassigned-silver-zh-CN.png",
    "where-unassigned-black-en-US.png", "where-unassigned-black-zh-CN.png"]);
});

test("the Where notices wait accepts the account line a full list states below the projects", () => {
  const harness = fs.readFileSync(new URL("../../desktop/native/tools/ci/design-capture-pilot/DesignCapture2487.swift", import.meta.url), "utf8");
  assert.match(harness, /te-where-sessions\] \.te-muted, \[data-role=te-where-account\]'\)"\)\s+images\.append\(try await image\("where-notices"\)\)/);
});
