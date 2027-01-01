// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import path from "node:path";
import { plan, readCaptures } from "../design-captures-plan.mjs";

const registry = readCaptures();

test("the review scenarios require every finish, language and widget size (#3660)", () => {
  const states = {
    "3593-te-kiro-format": ["deck-kiro-format-update", "deck-kiro-format-no-updater",
      "settings-subs-kiro-format-none", "settings-subs-kiro-format-old"],
    "3593-te-kiro-kept": ["deck-kiro-kept", "deck-kiro-kept-no-updater", "deck-parse-kept", "deck-parse-kept-no-updater", "deck-retired-kept", "deck-option-rejected-kept"],
    "3028-te-mcp-allowance": ["all-fresh-3", "all-fresh-1000", "all-kept-3", "all-kept-1000", "single-3", "single-0",
      "single-1000", "single-percentage", "single-window-kept"].map((state) => "deck-mcp-" + state),
    "3313-te-cause-words": ["card-long-kept-retired", "card-long-kept-keychain", "card-long-kept-network",
      "card-long-failed-retired", "card-long-failed-keychain", "empty-long-cause-retired", "empty-long-cause-keychain",
      "deck-unread-retired", "deck-unread-retired-kept", "deck-unread-keychain", "deck-unread-network",
      "card-permission-system", "card-failed-signed-out", "glance-cause-saved-key-kept", "glance-cause-saved-key-no-reading"],
    "te-saved-key-waits": ["subscriptions-no-variable", "subscriptions-variable-set",
      "reading-paths-no-variable", "reading-paths-variable-set",
      "deck-quota-all", "deck-quota-opencode-go", "unusable-entry-rows", "consent-question", "unusable-entry-opened",
      "first-run-consent-no-variable", "first-run-consent-variable-set",
      "glance", "widget-tile", "widget-card", "widget-strip",
      "first-run-list-waiting", "deepseek-refused-row"],
    "3229-te-deck-counted-used": ["quota-counted-used-all", "quota-counted-used-single",
      "quota-counted-used-glance-four", "quota-counted-used-glance-eight"],
    "3576-te-quota-status": ["quota-all-named-countdown", "quota-all-failed", "quota-all-spare-resets"],
    "3582-te-quota-rows": ["rows-top", "rows-end", "rows-long-plan", "rows-old", "rows-failed", "rows-reading"],
    "te-quota-payg-spend": ["deck-quota-payg-alone", "deck-quota-payg-shared"],
    "te-widget-held-preview": ["before", "refreshed", "dropped"].map((state) => "widget-held-preview-" + state),
  };
  for (const [id, names] of Object.entries(states)) {
    const p = plan("Design-captures: " + id, registry);
    assert.equal(p.error, undefined);
    const widget = id === "te-widget-held-preview";
    assert.equal(p.npm, !widget);
    const [scenario] = p.scenarios;
    const harness = scenario.harnessFiles.map((file) => fs.readFileSync(new URL("../../" + file, import.meta.url), "utf8")).join("\n");
    assert.ok(harness.includes("func " + scenario.filter.split("/")[1] + "()"));
    if (widget) {
      assert.deepEqual(scenario.harnessFiles, ["desktop/native/tools/ci/design-capture-pilot/DesignCaptureWidget.swift"]);
      assert.equal(scenario.filter, "DesignCaptureWidget/testHostedDesignCaptureHeldPreview");
      assert.ok(harness.includes("dock.setTETapePreview(instant)"));
      assert.ok(harness.includes("dock.setTETapePreview(nil)"));
      for (const state of ["before", "refreshed", "dropped"]) assert.ok(harness.includes('try save("' + state + '")'));
    }
    const sizes = widget ? ["-small", "-medium", "-large"] : [""];
    const expected = widget ? [] : ["manifest.json"];
    if (id === "3576-te-quota-status" || id === "3582-te-quota-rows" || id === "te-quota-payg-spend") {
      assert.equal(scenario.verifier, "desktop/native/tools/ci/design-capture-pilot/verify2487.py");
    }
    for (const name of names) {
      for (const finish of ["silver", "black"]) {
        for (const locale of ["en-US", "zh-CN"]) {
          for (const size of sizes) expected.push([name, finish, locale].join("-") + size + ".png");
        }
      }
    }
    assert.deepEqual(scenario.outputs, expected, id);
    for (const surface of registry.surfaces) {
      assert.equal(surface.scenarios.includes(id), !widget && (!surface.path.includes("ModelPlanSettings/") || id.startsWith("3593-te-kiro-")));
    }
  }
});

test("the review fixtures carry the engine readings that the Deck needs (#3660)", async () => {
  const { teEdgeFixture } = await import("../../desktop/tests/cockpit/te-edge-fixture.mjs");
  const harness = fs.readFileSync(new URL("../../desktop/native/tools/ci/design-capture-pilot/DesignCapture2487.swift", import.meta.url), "utf8");
  const script = harness.split('private static let reviewScenes = """')[1].split('"""')[0];
  const reviewScene = Function(script + "\nreturn reviewScene")();
  const noon = "2026-12-24T12:00:00Z";
  const { causes } = JSON.parse(fs.readFileSync(new URL("../../desktop/tests/shared/cause-words.json", import.meta.url), "utf8"));
  const scene = (name) => reviewScene(teEdgeFixture, name, noon, "zai", { en: "ZCode", zh: "ZCode" }, causes);
  const accounts = (name) => scene(name).projection.rows.map((row) => row.accounts[0]);
  for (const variant of ["alone", "shared"]) {
    const data = scene("quota-payg-" + variant);
    const rows = data.projection.rows;
    assert.equal(rows.length, variant === "alone" ? 1 : 4);
    assert.equal(data.history.coverage, "local-history");
    assert.equal(data.history.subscriptions.length, rows.length);
    const key = rows.find(row => row.id === "gemini").accounts[0];
    assert.equal(key.kind, "api");
    assert.equal(key.quotaDisplay[0].payAsYouGo, true);
    assert.equal(key.quotaDisplay[0].balance.amount.en, "¥12.50");
    for (const row of rows) {
      const account = row.accounts[0];
      const member = data.subscriptions.find(item => item.subscriptionRef === account.subscriptionRef);
      assert.deepEqual(member.accounts[0].account, account);
      const { usage } = data.history.subscriptions.find(item => item.subscriptionRef === account.subscriptionRef);
      for (const range of ["today", "recent7d"]) {
        assert.equal(usage[range].state, "measured");
        assert.equal(usage[range].unit, "total");
        assert.ok(usage[range].tokens > 0);
        if (account === key) assert.ok(usage[range].estimatedUsd > 0);
      }
    }
  }
  // The page refuses a display that breaks its schema, and the capture then waits for a picture until it times out.
  const { conforms } = await import("../../desktop/cockpit/src/schema.ts");
  const { definitions } = await import("../../desktop/cockpit/generated/wire.ts");
  const names = [...new Set(harness.match(/"(quota-all|rows)-[a-z-]+"/g).map((name) => name.slice(1, -1))), "quota-counted-used", "held-preview", "extreme", "none"];
  assert.ok(names.length >= 11, names.join());
  for (const name of names) {
    const page = JSON.parse(JSON.stringify(scene(name)));
    assert.ok(conforms(page, { $ref: "#/$defs/CockpitData" }, definitions), `${name}: the page refuses this data`);
  }
  const counted = accounts("quota-counted-used");
  assert.deepEqual(counted.map(account => account.windows.map(window => window.remainingPercent)), [[80, 100, 0], [62, 48], [75, 60]]);
  assert.equal(counted[0].windows[2].poolKey, "models");
  assert.equal(counted[0].quotaDisplay[0].windows[2].state, "used_up");
  assert.equal(counted[1].quotaDisplay[0].windows[1].state, "runs_out");
  assert.equal(counted[2].valueState, "retained");
  assert.equal(counted[2].quotaDisplay[0].state, "stale");
  const countdowns = accounts("quota-all-named-countdown").map((account) => account.windows[2]);
  assert.deepEqual(countdowns.map((window) => [window.remainingPercent, (Date.parse(window.resetsAt) - Date.parse(noon)) / 3600000]), [[0, 2], [0, 92]]);
  assert.equal(countdowns[1].limitKey, "mcp");
  assert.notEqual(countdowns[0].poolKey, "main");
  const failures = accounts("quota-all-failed");
  assert.deepEqual(failures.map((account) => account.lastFailure?.code), ["network", "network", "login_expired", undefined]);
  assert.deepEqual(failures.map((account) => account.observedAt.slice(0, 10)), ["2026-12-24", "2026-12-23", "2026-12-21", "2026-12-24"]);
  const plans = accounts("quota-all-spare-resets");
  assert.deepEqual(plans.slice(0, 2).map((account) => account.plan.name.en), ["Pro", "Pro 200"]);
  assert.ok(plans[2].plan.name.en.length > 30 && plans.every((account) => account.resetCards.count > 0));
  for (const name of ["rows-top", "rows-long-plan", "rows-old", "rows-failed", "rows-reading"]) {
    const data = scene(name);
    assert.equal(data.projection.rows.length, 1);
    assert.equal(data.projection.rows[0].accounts[0].windows.length, 3);
    assert.ok(data.details.subscriptions[0].resetCards.count > 0);
    assert.ok(data.history.subscriptions[0].usage.today.tokens > 0 && data.history.subscriptions[0].usage.recent7d.tokens > 0);
  }
  assert.equal(accounts("rows-top")[0].plan.name.en, "Pro 200");
  assert.equal(accounts("rows-old")[0].valueState, "retained");
  assert.equal(accounts("rows-failed")[0].lastFailure.code, "network");
  for (const [tier, ability, cost] of [["extreme", 65, 6], ["none", 20, 0.5]]) {
    const { publishedModels, recentSessions, effortComparisons } = scene(tier).details;
    const model = publishedModels[0];
    assert.equal(model.recommended, "high");
    assert.equal(recentSessions[0].effort, tier);
    assert.equal(effortComparisons.ladders[0].current, tier);
    assert.deepEqual(model.efforts.filter((level) => level.effort !== tier).map((level) => [level.ability, level.cost, level.time]),
      [[30, 1, 60], [40, 2, 60], [50, 3, 60], [55, 4, 60], [60, 5, 60]]);
    const compared = model.efforts.find((level) => level.effort === tier);
    assert.deepEqual([compared.ability, compared.cost, compared.time, compared.star], [ability, cost, 15, false]);
  }
  assert.ok(harness.includes('locale == "en-US" ? "Similar" : "接近"'));
});
