// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import path from "node:path";
import { plan, readCaptures } from "../design-captures-plan.mjs";
import { LIST_FILTER, harnessText, assertListed } from "./design-captures-helpers.mjs";

const registry = readCaptures();

test("the count-only scenarios cover TE Quota, Usage, Where and Models, in both finishes and languages", () => {
  const p = plan("Design-captures: 2400-te-quota-counts, 2400-te-local-counts", registry);
  assert.equal(p.error, undefined);
  assert.equal(p.npm, true);
  const pages = [["deck-counts-quota-all", "deck-counts-quota-single"],
    ["deck-counts-usage", "deck-counts-where", "deck-counts-models-unsubscribed"]];
  p.scenarios.forEach((s, i) => {
    const harness = harnessText(s);
    // The scene names one state, and that state's images are the registered ones.
    assert.equal(s.filter, LIST_FILTER);
    assert.equal(s.states.length, 1);
    const [area] = s.states;
    const body = harness.split(`case "${area}":`)[1].split(/\n        (?:case|default)/)[0];
    const images = [...body.matchAll(/image\("([\w-]+)"\)/g)].map((m) => m[1]);
    assert.deepEqual(images, pages[i]);
    assert.deepEqual(s.outputs, ["manifest.json", ...images.flatMap((name) => ["silver", "black"].flatMap((finish) =>
      ["en-US", "zh-CN"].map((locale) => `${name}-${finish}-${locale}.png`)))]);
  });
});

test("the unsubscribed counts scenario captures exactly the fourteen Deck states at 2x", () => {
  const id = "3635-te-unsubscribed-counts";
  const p = plan("Design-captures: " + id, registry);
  assert.equal(p.error, undefined);
  assert.equal(p.npm, true);
  const [scenario] = p.scenarios;
  const harness = harnessText(scenario);
  assertListed(scenario, ["unsubscribed-counts"]);
  const body = harness.split('case "unsubscribed-counts":')[1].split("\n        default:")[0];
  const names = [
    "deck-unsubscribed-usage-today", "deck-unsubscribed-usage-stale-7d", "deck-unsubscribed-usage-stale-7d-alerts",
    "deck-unsubscribed-where", "deck-all-hidden-counts-usage", "deck-all-hidden-counts-where",
    "deck-readers-off-counts-usage", "deck-readers-off-counts-where",
    "deck-unsubscribed-nothing-today-usage", "deck-unsubscribed-nothing-today-where",
    "deck-unsubscribed-unattributed-only-usage", "deck-unsubscribed-counts-only-where",
    "deck-unsubscribed-unassigned-usage-7d", "deck-unsubscribed-unassigned-where-7d",
  ];
  assert.deepEqual([...body.matchAll(/image\("([\w-]+)"\)/g)].map(m => m[1]), names);
  assert.match(harness, /let captureScale: CGFloat = [^\n]*area == "unsubscribed-counts" \? 2 : scale\n[^\n]*\n[^\n]*scale: captureScale\)/);
  assert.match(body, /edgeData\("unsubscribed-unassigned", clock: clock\)/);
  assert.deepEqual(scenario.outputs, ["manifest.json", ...names.flatMap(name => ["silver", "black"].flatMap(finish =>
    ["en-US", "zh-CN"].map(locale => `${name}-${finish}-${locale}.png`)))]);
  for (const surface of registry.surfaces.filter(s => s.path.includes("Shell/") || s.path.includes("CockpitWeb/"))) {
    assert.ok(surface.scenarios.includes(id), surface.path);
  }
});

test("the mixed count scenario pictures Quota, Usage and Where from the mixed fixture, in both finishes and languages", () => {
  const p = plan("Design-captures: 2400-te-mixed-counts", registry);
  assert.equal(p.error, undefined);
  const [s] = p.scenarios;
  const harness = harnessText(s);
  assertListed(s, ["mixed-counts"]);
  assert.match(harness, /"mixed-counts": "local-counts-mixed"/);
  const body = harness.split('case "mixed-counts":')[1].split(/\n        (?:case|default)/)[0];
  const images = [...body.matchAll(/image\("([\w-]+)"\)/g)].map((m) => m[1]);
  assert.deepEqual(images, ["deck-mixed-quota", "deck-mixed-usage", "deck-mixed-where"]);
  assert.deepEqual(s.outputs, ["manifest.json", ...images.flatMap((name) => ["silver", "black"].flatMap((finish) =>
    ["en-US", "zh-CN"].map((locale) => `${name}-${finish}-${locale}.png`)))]);
});

test("the count card scenario names its own test, and every picture that test writes", () => {
  const p = plan("Design-captures: 4164-te-count-cards", registry);
  assert.equal(p.error, undefined);
  assert.equal(p.npm, false);
  const [s] = p.scenarios;
  const harness = fs.readFileSync(new URL(`../../${s.harnessFiles[0]}`, import.meta.url), "utf8");
  const [type, method] = s.filter.split("/");
  assert.ok(harness.includes(`class ${type}:`) && harness.includes(`func ${method}()`), s.filter);
  const countScenes = harness.match(/private func countCardScenes\(\)[\s\S]*?^    }/m)[0];
  const cards = [...countScenes.matchAll(/^ {12}\("([a-z-]+)", \.engine\(/gm)].map((m) => m[1]);
  assert.deepEqual(cards, ["count-only", "count-only-old", "count-only-failed", "count-tightest", "count-used-up"]);
  assert.deepEqual([...s.outputs].sort(), cards.flatMap((card) => ["silver", "black"].flatMap((finish) =>
    ["en-US", "zh-CN"].map((locale) => `card-states-${card}-${finish}-${locale}.png`))).sort());
});
