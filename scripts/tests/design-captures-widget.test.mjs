// SPDX-License-Identifier: MIT
import { loadScenes } from "../surfaces/load.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { plan, readCaptures } from "../design-captures-plan.mjs";

const registry = readCaptures();

test("the widget scenarios name tests of their harness, and every picture those tests write", () => {
  const p = plan("Design-captures: 2592-te-widget-timeout, 2776-te-widget-lamp, 2794-te-widget-float", registry);
  assert.equal(p.error, undefined);
  assert.equal(p.npm, false);
  const [timeout, lamp, float] = p.scenarios;
  for (const s of p.scenarios) {
    const shared = "desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/DesignCapture3051.swift";
    assert.deepEqual(s.harnessFiles.slice(1), s === timeout ? [] : [shared, "desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/SurfaceScenes.swift"]);
    const harness = fs.readFileSync(new URL(`../../${s.harnessFiles[0]}`, import.meta.url), "utf8");
    const [type, method] = s.filter.split("/");
    assert.ok(harness.includes(`class ${type}:`) && harness.includes(`func ${method}()`), s.filter);
    for (const flag of s.swiftFlags) assert.ok(harness.includes(`#if ${flag.slice(2)}\n`), flag);
  }
  const of = (...lists) => lists.reduce((names, list) => names.flatMap((name) => list.map((part) => `${name}-${part}`)), ["widget"]).map((name) => `${name}.png`);
  const same = (a, b) => assert.deepEqual([...a].sort(), [...b].sort());
  same(timeout.outputs, of(["timeout"], ["silver", "black"], ["small", "medium", "large"], ["en-US", "zh-CN"]));
  same(lamp.outputs, of(["lamp"], ["off", "unread", "deck-open"], ["silver", "black"], ["1x", "3x"]));
  same(float.outputs, [...of(["docked", "floating"], ["silver", "black"], ["display", "2x"]), "position-line.txt"]);
  // The unread state exists only in #2776, so only that scenario may ask for it.
  assert.deepEqual([timeout, lamp, float].map((s) => s.swiftFlags), [[], ["-DMODELPLAN_WIDGET_UNREAD"], []]);
});

test("the strip and face scenarios name tests of their harness, and every picture those tests write", () => {
  const p = plan("Design-captures: 2848-te-widget-strip, 2088-te-widget-face", registry);
  assert.equal(p.error, undefined);
  assert.equal(p.npm, false);
  const file = "desktop/native/tools/ci/design-capture-pilot/DesignCaptureWidget.swift";
  const harness = fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
  for (const s of p.scenarios) {
    assert.deepEqual(s.harnessFiles, [file, "desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/DesignCapture3051.swift", "desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/SurfaceScenes.swift"]);
    assert.deepEqual(s.swiftFlags, []);
    const [type, method] = s.filter.split("/");
    assert.ok(harness.includes(`class ${type}:`) && harness.includes(`func ${method}()`), s.filter);
  }
  const [strip, face] = p.scenarios;
  const of = (first, ...lists) => lists.reduce((names, list) => names.flatMap((name) => list.map((part) => `${name}-${part}`)), [first]).map((name) => `${name}.png`);
  const same = (a, b) => assert.deepEqual([...a].sort(), [...b].sort());
  same(strip.outputs, [
    ...of("strip", ["rest", "focus", "hover", "open"], ["silver", "black"], ["display", "2x"]),
    ...of("strip", ["rest"], ["silver", "black"], ["bottom-2x"]),
    ...of("strip", ["refill"], ["silver", "black"], ["2x"]),
  ]);
  same(face.outputs, [...of("widget-face", ["1", "3", "8"], ["silver", "black"], ["small", "medium", "large"], ["en-US", "zh-CN"]),
    ...of("widget-face-3-horizontal", ["silver", "black"], ["medium"], ["en-US"]),
    // The used-up tile with the engine's return time and in a time-strip preview (#2850).
    ...of("widget-face", ["engine140h", "preview"], ["black"], ["small", "medium", "large"], ["en-US", "zh-CN"])]);
});

test("the widget tile scenario pictures the engine's own scenes at three sizes, in both finishes and languages", () => {
  const p = plan("Design-captures: widget-medium-face", registry);
  assert.equal(p.error, undefined);
  assert.equal(p.npm, false);
  const [s] = p.scenarios, read = (file) => fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
  const [type, method] = s.filter.split("/"), harness = read(s.harnessFiles[0]);
  assert.ok(harness.includes(`class ${type}:`) && harness.includes(`func ${method}()`), s.filter);
  // The drawing test names the scenes; each is one the engine wrote, and each has its four pictures at every size.
  const drawing = read("desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/TEWidgetTileFaceTests.swift");
  const names = JSON.parse(`[${/captureScenes = \[([^\]]+)\]/.exec(drawing)[1]}]`);
  const engine = new Set(loadScenes().scenes.map((scene) => scene.name));
  for (const name of names) assert.ok(engine.has(name), name);
  assert.deepEqual(s.outputs, [...names.flatMap((name) => ["small", "medium", "large"].flatMap((size) => ["silver", "black"].flatMap((finish) =>
    ["en", "zh"].map((locale) => `widget-${size}-${name.replaceAll("_", "-")}-${finish}-${locale}.png`)))),
    ...["kept-balance", "kept-balance-hidden", "kept-balance-must-act", "kept-balance-must-act-hidden", "kept-balance-twins"]
      .flatMap((name) => ["small", "medium", "large"].flatMap((size) => ["silver", "black"].flatMap((finish) =>
        ["en", "zh"].map((locale) => ["widget", size, name, finish, locale].join("-") + ".png")))),
  ]);
  assert.ok(harness.includes("drawKeptBalance(into: out)"));
});

test("the widget state scenario names a test of its harness, and every picture that test writes", () => {
  const p = plan("Design-captures: 3051-te-widget-states, 3051-te-card-states", registry);
  assert.equal(p.error, undefined);
  assert.equal(p.npm, false);
  const [widget, card] = p.scenarios;
  const file = "desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/DesignCapture3051.swift";
  const harness = fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
  assert.notEqual(widget.filter, card.filter);
  for (const s of [widget, card]) {
    assert.deepEqual(s.harnessFiles, [file, "desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/SurfaceScenes.swift"]);
    assert.deepEqual(s.swiftFlags, []);
    const [type, method] = s.filter.split("/");
    assert.ok(harness.includes(`class ${type}:`) && harness.includes(`func ${method}()`), s.filter);
    assert.deepEqual(plan(`Design-captures: ${s.id}`, registry).scenarios, [s]);
  }
  // The scene names are read from the harness, so a scene added there without its pictures listed fails here.
  const widgets = [...harness.matchAll(/WidgetScene\(name: "([a-z-]+)"([^\n]*(?:\n {24}[^\n]*)?)/g)]
    // The scenario te-saved-key-waits draws this one, and lists its pictures (#4291).
    .filter((m) => m[1] !== "saved-key-waits");
  const cardScenes = harness.match(/private func cardScenes\(\)[\s\S]*?^    }/m)[0];
  const cards = [...cardScenes.matchAll(/^ {12}\("([a-z-]+)", \.(?:table|subs|engine)\(/gm), ...harness.matchAll(/SuppliedScene\(name: "([a-z-]+)"/g)].map((m) => m[1]);
  const emptyCards = widgets.filter((m) => m[2].includes("emptyCard: true")).map((m) => m[1]);
  // The cards with a saved date after a longer cause.
  const dated = [...harness.matchAll(/LostCard\(name: "([a-z-]+)"/g)].map((m) => m[1]);
  // The card of an empty widget is named after its scene, like every other card.
  assert.equal(harness.split('"card-states-\\(scene.name)-\\(finish.name)-\\(locale).png"').length - 1, 3);
  assert.deepEqual([widgets.length, cards.length, dated.length, emptyCards.length], [11, 42, 2, 6]);
  assert.ok(cards.includes("counted-used-up"));
  for (const name of ["long-names", "lasts", "deck-overlap"]) assert.ok(cards.includes(name), name);
  for (const name of ["kept-balance", "kept-balance-recent", "kept-balance-yesterday", "kept-balance-dated",
    "daily-only", "named-window"]) assert.ok(cards.includes(name), name);
  for (const name of ["monthly-only", "monthly-lasts", "monthly-old", "monthly-old-alone",
    "monthly-old-week-old", "monthly-old-no-window",
    "monthly-old-yesterday", "monthly-old-hours", "fallback-five-hour", "fallback-daily", "fallback-named"]) {
    assert.ok(cards.includes(name), name);
  }
  const of = (first, ...lists) => lists.reduce((names, list) => names.flatMap((name) => list.map((part) => `${name}-${part}`)), [first]).map((name) => `${name}.png`);
  const finishes = ["silver", "black"], locales = ["en-US", "zh-CN"];
  assert.deepEqual([...widget.outputs].sort(), [
    ...of("widget-states", widgets.map((m) => m[1]), finishes, ["small", "medium", "large"], locales),
    "states.json",
  ].sort());
  assert.deepEqual([...card.outputs].sort(), [
    ...of("card-states", [...cards, ...dated, ...emptyCards], finishes, locales),
    "states.json",
  ].sort());
});
