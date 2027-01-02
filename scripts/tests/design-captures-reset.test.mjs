// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { plan, readCaptures } from "../design-captures-plan.mjs";

const registry = readCaptures();

test("the reset arrival child processes run the pull request's captures without naming its types (#3515)", () => {
  const file = "desktop/native/tools/ci/design-capture-pilot/DesignCapture3515.swift";
  const harness = fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
  const childRunner = harness.replace(/#if CAPTURE_CONFIRMED_NOT_SEEN[\s\S]*?#endif/g, "");
  assert.doesNotMatch(childRunner, /import ModelPlan/);
  for (const [id, test, variable, names] of [
    ["3515-te-reset-arrival-card-states", "testCaptureTheResetArrivalCard", "TEARRIVAL_CARD_OUTPUT",
      ["card-arrived-announced", "card-arrived-confirmed", "card-arrived-earlier-day", "card-arrived-old-reading",
        "card-confirmed-cannot-tell", "card-confirmed-reset", "card-confirmed-reset-untimed"]],
    ["3515-te-reset-arrival-deck", "testCaptureTheResetArrivalDeck", "TEARRIVAL_DECK_OUTPUT",
      ["alerts-arrived", "quota-arrived", "quota-arrived-ahead", "alerts-both-waiting", "quota-both-waiting",
        "quota-confirmed-reset", "quota-confirmed-reset-untimed"]],
  ]) {
    const p = plan("Design-captures: " + id, registry);
    assert.equal(p.error, undefined);
    assert.equal(p.npm, true);
    const [scenario] = p.scenarios;
    assert.deepEqual(scenario.harnessFiles, [file]);
    // The registered outer test hands its own child test the directory, under the name that test reads.
    const outer = harness.split(`func ${scenario.filter.split("/")[1]}()`)[1].split("\n    }")[0];
    assert.ok(outer.includes(`run("D3515ResetArrivalCaptureTests/${test}", writingTo: "${variable}")`), id);
    assert.deepEqual(scenario.outputs, names.flatMap((name) => ["silver", "black"].flatMap((finish) =>
      ["en-US", "zh-CN"].map((locale) => `${name}-${finish}-${locale}.png`))), id);
  }
});

test("the confirmed extra reset with an unchanged count has four card pictures (#3308)", () => {
  const id = "3515-te-reset-arrival-card";
  const file = "desktop/native/tools/ci/design-capture-pilot/DesignCapture3515.swift";
  const result = plan("Design-captures: " + id, registry);
  assert.equal(result.error, undefined);
  const [scenario] = result.scenarios;
  const tests = "desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/";
  assert.deepEqual(scenario.harnessFiles, [file, tests + "DesignCapture3051.swift", tests + "HostCardHoverTestSupport.swift", "desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/SurfaceScenes.swift"]);
  assert.equal(scenario.filter, "DesignCapture3515/testHostedDesignCapture3515ConfirmedNotSeen");
  assert.deepEqual(scenario.swiftFlags, ["-DCAPTURE_CONFIRMED_NOT_SEEN"]);
  const harness = fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
  assert.match(harness, /func testHostedDesignCapture3515ConfirmedNotSeen\(/);
  assert.match(harness, /card-confirmed-not-seen-/);
  assert.deepEqual(scenario.outputs, ["silver", "black"].flatMap((finish) =>
    ["en-US", "zh-CN"].map((locale) => `card-confirmed-not-seen-${finish}-${locale}.png`)));
});

test("the Glance and Deck reset and Kiro captures share one Swift build (#4288)", () => {
  const ids = ["4196-te-glance-date-reset", "4142-te-deck-date-reset", "3593-te-kiro-kept", "3593-te-kiro-format"];
  const { scenarios } = plan("Design-captures: " + ids.join(", "), registry);
  assert.deepEqual(scenarios.map(s => s.id), ids);
  for (const scene of scenarios) {
    assert.deepEqual(scene.swiftFlags, ["-DMODELPLAN_TEST_ONLY_SPI"], scene.id);
  }
  const [glance, ...decks] = scenarios;
  const file = "desktop/native/tools/ci/design-capture-pilot/DesignCapture4196.swift";
  assert.ok(glance.harnessFiles.includes(file));
  assert.ok(decks.every(scene => !scene.harnessFiles.includes(file)));
  const harness = fs.readFileSync(new URL("../../" + file, import.meta.url), "utf8");
  assert.ok(harness.includes("func " + glance.filter.split("/")[1] + "()"));
});
