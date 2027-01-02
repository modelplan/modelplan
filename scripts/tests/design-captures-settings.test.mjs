// SPDX-License-Identifier: MIT
import { loadScenes } from "../surfaces/load.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import path from "node:path";
import { missingDeclaration, plan, readCaptures } from "../design-captures-plan.mjs";

const registry = readCaptures();

const SETTINGS = "desktop/native/ModelPlanSettings/Sources/ModelPlanSettings/SettingsGrid.swift";

test("a change to a captured surface without a declaration fails and names what to declare", () => {
  for (const body of ["", null, "Visual-change: deck", "Visual-change: none\nVisual-change: deck", "Visual-change:", "see Design-captures: below"]) {
    const { error } = plan(body, registry, ["docs/x.md", SETTINGS]);
    assert.match(error ?? "", /changes desktop\/native\/ModelPlanSettings\/Sources\/.*Design-captures: <id>.*Visual-change: none/, String(body));
    assert.ok(error.includes("settings-general") && error.includes("2487-te-settings"));
  }
  for (const body of ["Design-captures: 2487-te-settings", "Visual-change: none", "**Visual-change:** `none`; order only"]) {
    assert.equal(plan(body, registry, [SETTINGS]).error, undefined, body);
  }
  for (const path of ["desktop/native/ModelPlanSettings/Tests/X.swift", "desktop/cockpit/src/deck.ts", "docs/x.md"]) {
    assert.equal(missingDeclaration("Visual-change: deck", [path], registry), null, path);
  }
});

test("the plan carries the registry entry and whether npm is needed", () => {
  const p = plan("Design-captures: 2417-settings-alerts", registry);
  assert.equal(p.npm, true);
  assert.equal(p.scenarios[0].filter, "G1SettingsJourneys/testHostedDesignCapture2417");
  assert.deepEqual(p.scenarios[0].outputs, ["manifest.json"]);
  assert.equal(plan("", registry).npm, false);
});

test("the 2404 Settings pages run from the head's harness and require their pictures", () => {
  const p = plan("Design-captures: 2404-te-settings-pages", registry);
  assert.equal(p.error, undefined);
  assert.equal(p.npm, false);
  const [pages] = p.scenarios;
  const file = "desktop/native/tools/ci/design-capture-pilot/DesignCapture2404.swift";
  const harness = fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
  assert.deepEqual(pages.harnessFiles, [file]);
  const [type, method] = pages.filter.split("/");
  assert.ok(harness.includes(`class ${type}:`) && harness.includes(`func ${method}()`), pages.filter);
  for (const needle of ["TEGeneralSectionTests/testCaptureGeneralWhenRequested", 'writingTo: "TEGENERAL_OUTPUT"']) {
    assert.ok(harness.includes(needle), needle);
  }
  const states = ["general", "appearance", "quotabar", "privacy", "general-en", "pressed-language", "pressed-rocker",
    "other-detent", "pressed-key", "focus-language", "focus-rocker", "focus-key", "disabled"];
  const connectionPictures = ["add", "connect"].flatMap(state =>
    ["en", "zh"].flatMap(language => ["silver", "black"].map(finish => `subscriptions-${state}-${language}-${finish}.png`)));
  const settings = ["silver", "black"].flatMap((finish) => states.map((state) => `${state}-${finish}.png`));
  const retry = ["subscriptions-retry", "subscriptions-retry-held"].flatMap((surface) =>
    ["silver", "black"].flatMap((finish) => ["en", "zh"].map((language) => `${surface}-${finish}-${language}.png`)));
  // #3313, #3496: what a press of Retry, Read again or Refresh that started no read shows, in both languages.
  const answers = ["card-retry", "status-menu-retry", "status-menu-retry-problem", "status-menu-retry-problem-several",
    "status-menu-retry-general", "status-menu-retry-general-te"];
  const nativeAnswers = ["silver", "black"].flatMap((finish) =>
    ["en", "zh"].flatMap((lang) => answers.map((name) => `${name}-${lang}-${finish}.png`)));
  assert.deepEqual(pages.outputs, [...settings, ...connectionPictures, ...retry, ...nativeAnswers]);
});

test("the Settings window scenario runs the pull request's capture from its harness and requires every picture", () => {
  const p = plan("Design-captures: 3151-te-settings-window", registry);
  assert.equal(p.error, undefined);
  assert.equal(p.npm, false);
  const [scenario] = p.scenarios;
  const file = "desktop/native/tools/ci/design-capture-pilot/DesignCapture3151.swift";
  const drawing = "desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/SettingsWindowCaptureTests.swift";
  assert.deepEqual(scenario.harnessFiles, [file, drawing, "desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/DesignCapture3051.swift", "desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/SurfaceScenes.swift"]);
  const source = fs.readFileSync(new URL("../../" + drawing, import.meta.url), "utf8");
  assert.ok(source.includes("settings-about-older-cli-"));
  assert.ok(source.includes("settings-about-older-cli-folder-"));
  assert.ok(source.includes("settings-subs-wallet-"));
  assert.ok(source.includes("settings-subs-wallet-kept-"));
  assert.ok(source.includes("settings-subs-codex-installed-"));
  assert.ok(source.includes("settings-subs-hidden-"));
  assert.ok(source.includes("settings-diag-hidden-"));
  assert.ok(source.includes("settings-subs-deepseek-removed-"));
  assert.ok(source.includes("settings-subs-zai-removed-"));
  assert.ok(source.includes("settings-subs-sign-in-"));
  const additionalStates = ["widget-active", "appearance-scroll-hint", "diag-exported", "widget-collapse-on"];
  // The Chinese Appearance page fits its clip, so its picture is named for having no scroll hint.
  assert.ok(source.includes('settings-appearance-\\(english ? "scroll-hint" : "no-scroll-hint")-'));
  for (const state of additionalStates.filter((name) => name !== "appearance-scroll-hint")) {
    assert.ok(source.includes(`settings-${state}-`));
  }
  const harness = fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
  assert.ok(harness.includes(`func ${scenario.filter.split("/")[1]}()`));
  // One picture for each section, finish and language; the notifications section once per engine scene.
  const notices = ["allowed_on", "allowed_off", "not_asked_on", "not_asked_off", "denied_on", "denied_off"];
  // Compare the notice states to the published scenes when present.
  const scenes = loadScenes();
  if (scenes.noticeScenes) assert.deepEqual(scenes.noticeScenes.map((s) => s.name), notices);
  // #4058 removes the standalone Models page. Its old entry opens Appearance.
  const names = ["general", "appearance", "widget", "subs", "subs-sign-in", "subs-wallet", "subs-wallet-kept", "subs-codex-installed", "subs-causes", "privacy", "diag", "diag-unconfirmed", "about", "about-older-cli",
    "about-older-cli-folder",
    ...additionalStates,
    "general-login-steps", "general-firstrun-unavailable", "privacy-cancel-failed", "privacy-remove-failed",
    "notify-ask-failed", "subs-row-notice", "subs-save-failed", "notify-save-failed",
    "subs-hidden", "diag-hidden",
    "subs-deepseek-key", "subs-deepseek-paths", "subs-deepseek-removed", "subs-zai-removed",
    "subs-read-access-end", "sidebar-keyboard-focus",
    ...notices.map((name) => `notify-${name}`)];
  assert.ok(source.includes("settings-subs-read-access-end-"));
  assert.ok(source.includes("settings-sidebar-keyboard-focus-"));
  const pictures = names.flatMap((name) => ["silver", "black"].flatMap((finish) =>
    ["en-US", "zh-CN"].map((locale) => {
      const shown = name === "appearance-scroll-hint" && locale === "zh-CN" ? "appearance-no-scroll-hint" : name;
      return `settings-${shown}-${finish}-${locale}.png`;
    })));
  pictures.push("settings-subs-nine-silver-en-US.png");
  assert.ok(source.includes("TEWindowFrame.Finish.allCases"));
  assert.ok(source.includes("finish == .black ? .darkAqua : .aqua"));
  assert.ok(source.includes('key: "section-notify"'));
  assert.deepEqual([...scenario.outputs].sort(), [...pictures, "manifest.json"].sort());
});
