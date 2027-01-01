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

test("Where details cover eleven views in both finishes and languages", () => {
  const [scene] = plan("Design-captures: 4239-te-where-details", registry).scenarios;
  assertListed(scene, ["where-details"]);
  const harness = harnessText(scene);
  const views = ["where-share-list", "where-details-running", "where-details-idle-partial-price",
    "where-details-unknown-account", "where-details-subscription-today", "where-subscription-unknown-group",
    "where-details-retained", "where-retained-unknown-note", "where-details-long-title", "where-details-comparison",
    "where-subscription-unknown-records"];
  for (const view of views) assert.ok(harness.includes('"' + view + '"'), view);
  const outputs = views.flatMap(view => ["silver", "black"].flatMap(finish =>
    ["en-US", "zh-CN"].map(locale => `${view}-${finish}-${locale}.png`)));
  assert.deepEqual(scene.outputs, ["manifest.json", ...outputs]);
  const today = harness.split("func captureWhereDetails()")[1].split('try await press("key-all")')[0];
  assert.match(today, /choose\(0, "where-details-running"/);
  assert.match(today, /press\("key-sub-1"\)[\s\S]*choose\(0, "where-details-subscription-today"/);
});

test("Where captures wait for the account and overflow notices by their own roles", () => {
  const [scene] = plan("Design-captures: 4239-te-where-sessions", registry).scenarios;
  assertListed(scene, ["where", "where-unassigned"]);
  const harness = harnessText(scene);
  assert.match(harness, /querySelector\('\[data-role=te-where-account\]'\)"\)\s+images\.append\(try await image\("where-notices"\)\)/);
  assert.match(harness, /querySelector\('\[data-role=te-where-more\]'\)\?\.textContent\.includes\('\\\(omittedNotice\)'\)"\)\s+images\.append\(try await image\("where-other-sessions"\)\)/);
  assert.match(harness, /edgeData\("where-unknown-at-least"[\s\S]*image\("where-unknown-at-least"\)/);
  for (const finish of ["silver", "black"]) for (const locale of ["en-US", "zh-CN"])
    assert.ok(scene.outputs.includes(`where-unknown-at-least-${finish}-${locale}.png`));
});
