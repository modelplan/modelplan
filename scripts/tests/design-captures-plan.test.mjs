// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { missingDeclaration, parseDeclaration, plan, readCaptures, registryProblems, SCENE_DIR } from "../design-captures-plan.mjs";
import { deckLightProof } from "../merge-gates/rules.mjs";

const registry = readCaptures();
const sceneFiles = new URL("../../" + SCENE_DIR + "/", import.meta.url);

function scratchScenes(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "design-scenes-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.cpSync(sceneFiles, dir, { recursive: true });
  return dir;
}

test("main's planner reads an older head only when it has no scene files", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "old-head-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const scenes = path.join(dir, path.basename(SCENE_DIR));
  const file = path.join(dir, "design-capture-registry.json");
  fs.writeFileSync(file, JSON.stringify({ default: "older", scenarios: { older: registry.scenarios[registry.default] } }));
  for (const input of [scenes, file]) assert.equal(plan("", readCaptures(input), [], registry).scenarios[0].id, "older");
  fs.cpSync(sceneFiles, scenes, { recursive: true });
  assert.equal(readCaptures(scenes).default, registry.default);
  fs.writeFileSync(path.join(scenes, "broken.json"), "{}");
  assert.throws(() => readCaptures(scenes), /invalid scene id/);
});

test("a second file declaring the same scene is refused", t => {
  const dir = scratchScenes(t);
  fs.copyFileSync(path.join(dir, "settings-general.json"), path.join(dir, "z-copy.json"));
  assert.throws(() => readCaptures(dir), /duplicate scene settings-general/);
});

test("a scene naming an unknown surface is refused", t => {
  const dir = scratchScenes(t);
  const scene = { ...registry.scenarios[registry.default], id: "new", surfaces: ["desktop/native/Unknown/Sources/"] };
  fs.writeFileSync(path.join(dir, "new.json"), JSON.stringify(scene));
  assert.throws(() => readCaptures(dir), /unknown surface desktop\/native\/Unknown\/Sources\//);
});

test("a file whose name differs from its scene is refused", t => {
  const dir = scratchScenes(t);
  fs.renameSync(path.join(dir, "settings-general.json"), path.join(dir, "wrong.json"));
  assert.throws(() => readCaptures(dir), /wrong.json: expected settings-general.json/);
});

test("two branches adding scenes for the same surface merge without conflict", t => {
  const dir = scratchScenes(t);
  const git = (...args) => {
    const result = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args],
      { cwd: dir, encoding: "utf8" });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    return result.stdout.trim();
  };
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD");
  const surface = registry.surfaces.find(s => s.scenarios.includes(registry.default)).path;
  for (const id of ["new-left", "new-right"]) {
    git("switch", "-qc", id, base);
    const scene = { ...registry.scenarios[registry.default], id, surfaces: [surface] };
    fs.writeFileSync(path.join(dir, id + ".json"), JSON.stringify(scene));
    git("add", id + ".json");
    git("commit", "-qm", id);
  }
  const tree = git("merge-tree", "--write-tree", "new-left", "new-right");
  git("read-tree", "--reset", "-u", tree);
  const merged = readCaptures(dir);
  const offered = merged.surfaces.find(s => s.path === surface).scenarios;
  assert.ok(offered.includes("new-left") && offered.includes("new-right"));
  assert.deepEqual(plan("Design-captures: new-left, new-right", merged).scenarios.map(s => s.id), ["new-left", "new-right"]);
});

test("the checked-in registry is well formed and names the existing harness files", () => {
  assert.deepEqual(registryProblems(registry), []);
  assert.equal(registry.default, "settings-general");
  const root = new URL("../../", import.meta.url);
  for (const s of Object.values(registry.scenarios)) {
    for (const p of [...s.harnessFiles, ...(s.verifier ? [s.verifier] : [])]) assert.ok(fs.existsSync(new URL(p, root)), p);
  }
});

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

test("registry validation rejects unsafe or malformed entries", () => {
  const entry = registry.scenarios["settings-general"];
  const make = (patch) => ({ default: "x", scenarios: { x: { ...entry, ...patch } } });
  assert.deepEqual(registryProblems(make({})), []);
  for (const patch of [{ filter: "a b" }, { harnessFiles: ["../x.swift"] }, { harnessFiles: ["README.md"] },
    { swiftFlags: ["-Xevil"] }, { npmBuild: "yes" }, { outputs: ["a/b"] }, { outputs: [] }, { verifier: "/bin/sh" }]) {
    assert.notDeepEqual(registryProblems(make(patch)), [], JSON.stringify(patch));
  }
  assert.notDeepEqual(registryProblems({ default: "nope", scenarios: {} }), []);
});

test("no declaration selects the default scenario", () => {
  for (const body of ["", null, undefined, "Decision: x\nScenarios: y"]) assert.deepEqual(parseDeclaration(body, registry), { ids: ["settings-general"] });
});

test("a valid list is parsed in order, ignoring case, whitespace and duplicates", () => {
  assert.deepEqual(parseDeclaration("x\r\n  Design-Captures :  2417-Settings-Alerts , settings-general,2417-settings-alerts \r\ny", registry),
    { ids: ["2417-settings-alerts", "settings-general"] });
});

test("an unknown id or empty declaration is rejected", () => {
  const error = parseDeclaration("Design-captures: settings-general, nope", registry).error;
  assert.match(error, /Unknown .*"nope".*Registered: /);
  assert.deepEqual(error.split("Registered: ")[1].split(", "), Object.keys(registry.scenarios).sort());
  assert.match(parseDeclaration("Design-captures:", registry).error, /lists no scenario/);
  assert.match(parseDeclaration("Design-captures: a,,b", registry).error, /Unknown/);
  assert.match(parseDeclaration("Design-captures: x", { default: "x", scenarios: {} }).error, /registry is invalid/);
});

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

test("registered surfaces are directories that exist and name registered scenarios", () => {
  assert.ok(registry.surfaces.length);
  for (const s of registry.surfaces) assert.ok(fs.statSync(new URL(`../../${s.path}`, import.meta.url)).isDirectory(), s.path);
  for (const bad of [{ path: "a", scenarios: ["settings-general"] }, { path: "../a/", scenarios: ["settings-general"] }, { path: "a/", scenarios: [] }, { path: "a/", scenarios: ["nope"] }]) {
    assert.notDeepEqual(registryProblems({ ...registry, surfaces: [bad] }), [], JSON.stringify(bad));
  }
});

test("the plan carries the registry entry and whether npm is needed", () => {
  const p = plan("Design-captures: 2417-settings-alerts", registry);
  assert.equal(p.npm, true);
  assert.equal(p.scenarios[0].filter, "G1SettingsJourneys/testHostedDesignCapture2417");
  assert.deepEqual(p.scenarios[0].outputs, ["manifest.json"]);
  assert.equal(plan("", registry).npm, false);
});

test("Glance captures the kept week in both finishes and languages", () => {
  const p = plan("Design-captures: glance-face", registry);
  assert.equal(p.error, undefined);
  const outputs = p.scenarios[0].outputs.filter(name => name.startsWith("glance-face-dense-kept-week-"));
  assert.deepEqual(outputs, [
    "glance-face-dense-kept-week-silver-en.png",
    "glance-face-dense-kept-week-silver-zh.png",
    "glance-face-dense-kept-week-black-en.png",
    "glance-face-dense-kept-week-black-zh.png",
    "glance-face-dense-kept-week-tooltip-silver-en.png",
    "glance-face-dense-kept-week-tooltip-silver-zh.png",
    "glance-face-dense-kept-week-tooltip-black-en.png",
    "glance-face-dense-kept-week-tooltip-black-zh.png",
  ]);
});

test("Glance captures three rows with one kept week in both finishes and languages", () => {
  const p = plan("Design-captures: glance-face", registry);
  assert.equal(p.error, undefined);
  assert.deepEqual(p.scenarios[0].outputs.filter(name => name.startsWith("glance-face-kept-week-three-")), [
    "glance-face-kept-week-three-silver-en.png",
    "glance-face-kept-week-three-silver-zh.png",
    "glance-face-kept-week-three-black-en.png",
    "glance-face-kept-week-three-black-zh.png",
  ]);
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
  const states = ["general", "appearance", "quotabar", "models", "privacy", "general-en", "pressed-language", "pressed-rocker",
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

test("#4409 registers the empty Deck, Where and the setup tooltip", () => {
  const scenes = [
    ["4409-te-deck-no-tool", ["deck-no-tool"]],
    ["4409-te-where-no-project", ["where-no-project"]],
    ["4409-te-setup-menu-tip", []],
  ];
  for (const [id, stems] of scenes) {
    const result = plan("Design-captures: " + id, registry);
    assert.equal(result.error, undefined);
    const [scene] = result.scenarios;
    const source = scene.harnessFiles.map(file => fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8")).join("\n");
    assert.ok(source.includes(`func ${scene.filter.split("/")[1]}()`), id);
    const pictures = stems.flatMap(stem => ["silver", "black"].flatMap(finish =>
      ["en-US", "zh-CN"].map(locale => `${stem}-${finish}-${locale}.png`)));
    assert.deepEqual(scene.outputs, stems.length ? ["manifest.json", ...pictures] : ["status-tooltip-zh-CN.png"]);
  }
});

test("Where captures unassigned rows in both finishes and languages", () => {
  const p = plan("Design-captures: te-where-unassigned", registry);
  assert.equal(p.error, undefined);
  const [s] = p.scenarios;
  assert.equal(s.filter, "G1SettingsJourneys/testHostedDesignCaptureWhereUnassigned");
  const harness = s.harnessFiles.map(file => fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8")).join("\n");
  assert.match(harness, /func testHostedDesignCaptureWhereUnassigned\(\).*edgeCaptures\("where-unassigned"\)/);
  const body = harness.split('case "where-unassigned":')[1].split(/\n        (?:case|default)/)[0];
  assert.match(body, /press\("key-page-where"\)/);
  assert.match(body, /waitDOM\(.*length === 4/);
  assert.match(body, /image\("where-unassigned"\)/);
  assert.deepEqual(s.outputs, ["manifest.json",
    "where-unassigned-silver-en-US.png", "where-unassigned-silver-zh-CN.png",
    "where-unassigned-black-en-US.png", "where-unassigned-black-zh-CN.png"]);
});

test("the count-only scenarios cover TE Quota, Usage, Where and Models, in both finishes and languages", () => {
  const p = plan("Design-captures: 2400-te-quota-counts, 2400-te-local-counts", registry);
  assert.equal(p.error, undefined);
  assert.equal(p.npm, true);
  const pages = [["deck-counts-quota-all", "deck-counts-quota-single"],
    ["deck-counts-usage", "deck-counts-where", "deck-counts-models-unsubscribed"]];
  p.scenarios.forEach((s, i) => {
    const harness = s.harnessFiles.map((file) => fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8")).join("\n");
    // The test runs one area, and that area's images are the registered ones.
    const area = new RegExp(`func ${s.filter.split("/")[1]}\\(\\).*edgeCaptures\\("([\\w-]+)"\\)`).exec(harness)?.[1];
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
  const harness = scenario.harnessFiles.map(file => fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8")).join("\n");
  assert.match(harness, new RegExp(`func ${scenario.filter.split("/")[1]}\\(\\).*edgeCaptures\\("unsubscribed-counts"\\)`));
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
  const harness = s.harnessFiles.map((file) => fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8")).join("\n");
  assert.match(harness, new RegExp(`func ${s.filter.split("/")[1]}\\(\\).*edgeCaptures\\("mixed-counts"\\)`));
  assert.match(harness, /"mixed-counts": "local-counts-mixed"/);
  const body = harness.split('case "mixed-counts":')[1].split(/\n        (?:case|default)/)[0];
  const images = [...body.matchAll(/image\("([\w-]+)"\)/g)].map((m) => m[1]);
  assert.deepEqual(images, ["deck-mixed-quota", "deck-mixed-usage", "deck-mixed-where"]);
  assert.deepEqual(s.outputs, ["manifest.json", ...images.flatMap((name) => ["silver", "black"].flatMap((finish) =>
    ["en-US", "zh-CN"].map((locale) => `${name}-${finish}-${locale}.png`)))]);
});

test("the Deck light scenario takes both finishes at the three far places, in one language", () => {
  const p = plan("Design-captures: 2083-te-deck-light", registry);
  assert.equal(p.error, undefined);
  const [s] = p.scenarios;
  const harness = fs.readFileSync(new URL("../../desktop/native/tools/ci/design-capture-pilot/DesignCapture2487.swift", import.meta.url), "utf8");
  assert.match(harness, new RegExp(`func ${s.filter.split("/")[1]}\\(\\).*edgeCaptures\\("deck-light"\\)`));
  const places = [...harness.matchAll(/\("(deck-light-[\w-]+)", /g)].map((m) => m[1]);
  assert.deepEqual(places, ["deck-light-far-left", "deck-light-far-right", "deck-light-low"]);
  assert.deepEqual(s.outputs, ["manifest.json", ...["silver", "black"].flatMap((finish) => places.map((place) => `${place}-${finish}-en-US.png`))]);
  const app = fs.readFileSync(new URL("../../desktop/native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/CommunityCockpitApplicationFactory.swift", import.meta.url), "utf8");
  assert.match(app, /deckLightFollowsKey = "experimentalDeckLightFollows"/);
  assert.ok(harness.includes("set(true, forKey: CockpitConsoleOwner.deckLightFollowsKey)"));
  assert.ok(harness.includes("removeObject(forKey: CockpitConsoleOwner.deckLightFollowsKey)"));
});

test("the Where notices wait accepts the account line a full list states below the projects", () => {
  const harness = fs.readFileSync(new URL("../../desktop/native/tools/ci/design-capture-pilot/DesignCapture2487.swift", import.meta.url), "utf8");
  assert.match(harness, /te-where-sessions\] \.te-muted, \[data-role=te-where-account\]'\)"\)\s+images\.append\(try await image\("where-notices"\)\)/);
});

test("the fallback plate scenario takes its sample points from the app's key frames", () => {
  const [s] = plan("Design-captures: 2365-te-glance-fallback-plate", registry).scenarios;
  const harness = fs.readFileSync(new URL(`../../${s.harnessFiles[0]}`, import.meta.url), "utf8");
  assert.match(harness, /descendant\("previous"\) as\? TECompactPlate\.Request/);
  assert.match(harness, /for key in keys \{\s*let x = Int\(key\.midX\), y = Int\(key\.maxY\)/);
});

test("the widget scenarios name tests of their harness, and every picture those tests write", () => {
  const p = plan("Design-captures: 2592-te-widget-timeout, 2776-te-widget-lamp, 2794-te-widget-float", registry);
  assert.equal(p.error, undefined);
  assert.equal(p.npm, false);
  const [timeout, lamp, float] = p.scenarios;
  for (const s of p.scenarios) {
    const shared = "desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/DesignCapture3051.swift";
    assert.deepEqual(s.harnessFiles.slice(1), s === timeout ? [] : [shared]);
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
    assert.deepEqual(s.harnessFiles, [file, "desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/DesignCapture3051.swift"]);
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
  const engine = new Set(JSON.parse(read("schema/app-cli/surfaces/scenes.json")).scenes.map((scene) => scene.name));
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
  const p = plan("Design-captures: 3051-te-widget-states", registry);
  assert.equal(p.error, undefined);
  assert.equal(p.npm, false);
  const [s] = p.scenarios;
  const file = "desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/DesignCapture3051.swift";
  assert.deepEqual(s.harnessFiles, [file]);
  assert.deepEqual(s.swiftFlags, []);
  const harness = fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
  const [type, method] = s.filter.split("/");
  assert.ok(harness.includes(`class ${type}:`) && harness.includes(`func ${method}()`), s.filter);
  // The scene names are read from the harness, so a scene added there without its pictures listed fails here.
  const widgets = [...harness.matchAll(/WidgetScene\(name: "([a-z-]+)"([^\n]*(?:\n {24}[^\n]*)?)/g)];
  const cards = [...harness.matchAll(/^ {12}\("([a-z-]+)", \.(?:table|subs)\(/gm), ...harness.matchAll(/SuppliedScene\(name: "([a-z-]+)"/g)].map((m) => m[1]);
  const emptyCards = widgets.filter((m) => m[2].includes("emptyCard: true")).map((m) => m[1]);
  // The cards with a saved date after a longer cause.
  const dated = [...harness.matchAll(/LostCard\(name: "([a-z-]+)"/g)].map((m) => m[1]);
  // The card of an empty widget is named after its scene, like every other card.
  assert.equal(harness.split('"card-states-\\(scene.name)-\\(finish.name)-\\(locale).png"').length - 1, 3);
  assert.deepEqual([widgets.length, cards.length, dated.length, emptyCards.length], [11, 33, 2, 6]);
  for (const name of ["long-names", "lasts", "deck-overlap"]) assert.ok(cards.includes(name), name);
  for (const name of ["kept-balance", "kept-balance-recent", "kept-balance-yesterday", "kept-balance-dated",
    "daily-only", "named-window"]) assert.ok(cards.includes(name), name);
  for (const name of ["monthly-only", "monthly-lasts", "fallback-five-hour", "fallback-daily", "fallback-named"]) {
    assert.ok(cards.includes(name), name);
  }
  const of = (first, ...lists) => lists.reduce((names, list) => names.flatMap((name) => list.map((part) => `${name}-${part}`)), [first]).map((name) => `${name}.png`);
  const finishes = ["silver", "black"], locales = ["en-US", "zh-CN"];
  assert.deepEqual([...s.outputs].sort(), [
    ...of("widget-states", widgets.map((m) => m[1]), finishes, ["small", "medium", "large"], locales),
    ...of("card-states", [...cards, ...dated, ...emptyCards], finishes, locales),
    "states.json",
  ].sort());
});

test("the Glance fallback plate scenario names a test of its harness, and every picture that test writes", () => {
  const p = plan("Design-captures: 2365-te-glance-fallback-plate", registry);
  assert.equal(p.error, undefined);
  assert.equal(p.npm, false);
  const [s] = p.scenarios;
  const file = "desktop/native/tools/ci/design-capture-pilot/DesignCapture2365.swift";
  assert.deepEqual(s.harnessFiles, [file]);
  const harness = fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
  const [type, method] = s.filter.split("/");
  assert.ok(harness.includes(`class ${type}:`) && harness.includes(`func ${method}()`), s.filter);
  // The switch to the plate without the material exists only in #2780, so this scenario asks for it.
  assert.deepEqual(s.swiftFlags, ["-DMODELPLAN_GLANCE_FALLBACK_KEYS"]);
  assert.ok(harness.includes(`#if ${s.swiftFlags[0].slice(2)}\n`));
  assert.deepEqual(s.outputs, ["silver", "black"].flatMap((finish) => ["1x", "keys-8x"].map((size) => `glance-fallback-plate-${finish}-${size}.png`)));
});

// Runs the Mac job's capture step with stubbed tools for a non-2417 PR that lists both scenarios. The step runs in the
// pull request's checkout. The scripts are in $TRUSTED and the head's archive is in $SCENES.
import { execFileSync, spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { parseWorkflowYaml } from "../workflow-policy.mjs";

const HAVE_YAML = !parseWorkflowYaml("a: 1").unavailable;
const HAVE_JQ = spawnSync("jq", ["--version"]).status === 0;
const jobSteps = () => parseWorkflowYaml(fs.readFileSync(new URL("../../.github/workflows/mac-compile-pr-job.yml", import.meta.url), "utf8")).doc.jobs.build.steps;
// The job's digest script, and a step under the shell it declares.
const sealScript = () => /<<'SEAL'\n([\s\S]*?)\nSEAL\n/.exec(jobSteps().find((s) => s.name === "Take the scripts from main").run)?.[1] ?? "";
const digestOf = (...paths) => execFileSync("/usr/bin/python3", ["-I", "-c", sealScript(), ...paths], { encoding: "utf8" }).trim();
const inStepShell = (step, options) => {
  const [shell, ...flags] = step.shell ? step.shell.replace(" {0}", "").split(" ") : ["bash", "--noprofile", "--norc", "-e", "-o", "pipefail"];
  const r = spawnSync(shell, [...flags, "-c", step.run], { encoding: "utf8", ...options });
  return { status: r.status, out: r.stdout + r.stderr };
};
const partialUpload = () => jobSteps().findLast((s) => s.uses?.startsWith("actions/upload-artifact@"));
const stepEnv = (dir) => ({ TRUSTED: path.join(dir, "trusted"), SCENES: path.join(dir, "own-scenes"), GITHUB_ENV: path.join(dir, "env"),
  GITHUB_STEP_SUMMARY: path.join(dir, "summary"),
  HEADLESS_SCRATCH: path.join(dir, "headless"), STARTED: String(Math.floor(Date.now() / 1000)) });

test("the Mac job bootstraps the scene reader before main has the directory and uses main's reader afterwards", { skip: !HAVE_YAML }, t => {
  const step = jobSteps().find(s => s.name === "Take the scripts from main");
  const planner = "scripts/design-captures-plan.mjs";
  for (const layout of ["bootstrap", "split", "legacy-head"]) {
    const migrated = layout !== "bootstrap";
    const legacyHead = layout === "legacy-head";
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "capture-bootstrap-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const git = (...args) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args],
      { cwd: dir, encoding: "utf8" });
    const commit = name => {
      assert.equal(git("add", ".").status, 0);
      assert.equal(git("commit", "-qm", name).status, 0);
    };
    assert.equal(git("init", "-qb", "main").status, 0);
    assert.equal(git("remote", "add", "origin", ".").status, 0);
    fs.mkdirSync(path.join(dir, "scripts/mac-compile"), { recursive: true });
    fs.writeFileSync(path.join(dir, "scripts/mac-compile/pr.mjs"), "main");
    const reader = fs.readFileSync(new URL("../../" + planner, import.meta.url), "utf8");
    const mainReader = legacyHead ? reader : "main";
    fs.writeFileSync(path.join(dir, planner), mainReader);
    const partition = "desktop/native/tools/ci/native-test-partition.json";
    fs.cpSync(new URL("../../" + partition, import.meta.url), path.join(dir, partition));
    if (migrated) fs.cpSync(sceneFiles, path.join(dir, SCENE_DIR), { recursive: true });
    commit("main");
    assert.equal(git("switch", "-qc", "head").status, 0);
    fs.writeFileSync(path.join(dir, "scripts/mac-compile/pr.mjs"), "head");
    fs.writeFileSync(path.join(dir, planner), legacyHead ? "head" : reader);
    if (!migrated) fs.cpSync(sceneFiles, path.join(dir, SCENE_DIR), { recursive: true });
    if (legacyHead) {
      fs.rmSync(path.join(dir, SCENE_DIR), { recursive: true });
      const legacy = path.join(dir, path.dirname(SCENE_DIR), "design-capture-registry.json");
      fs.writeFileSync(legacy, JSON.stringify({ ...registry, default: "2417-settings-alerts" }));
    }
    const harness = registry.scenarios[registry.default].harnessFiles[0];
    fs.cpSync(new URL("../../" + harness, import.meta.url), path.join(dir, harness));
    commit("head");
    const env = { ...process.env, ...stepEnv(dir), RUNNER_TEMP: dir, GITHUB_OUTPUT: path.join(dir, "output"),
      MAIN: git("rev-parse", "main").stdout.trim(), SHA: git("rev-parse", "HEAD").stdout.trim() };
    const r = spawnSync("bash", ["-e", "-o", "pipefail", "-c", step.run], { cwd: dir, env, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(fs.readFileSync(path.join(env.TRUSTED, "scripts/mac-compile/pr.mjs"), "utf8"), "main");
    assert.equal(fs.readFileSync(path.join(env.TRUSTED, planner), "utf8"),
      migrated ? mainReader : fs.readFileSync(path.join(dir, planner), "utf8"));
    assert.equal(fs.existsSync(path.join(env.TRUSTED, SCENE_DIR)), migrated);
    const recorded = fs.readFileSync(env.GITHUB_OUTPUT, "utf8");
    assert.equal(/^seal<<END_OF_SEAL\n([\s\S]*?)\nEND_OF_SEAL$/m.exec(recorded)[1], sealScript());
    assert.equal(/^digest=(.*)$/m.exec(recorded)[1], digestOf(env.TRUSTED));
    if (!migrated || legacyHead) {
      const captures = jobSteps().find(s => s.id === "captures");
      const body = legacyHead ? "Visual-change: none" : "Design-captures: settings-general";
      fs.writeFileSync(path.join(dir, "gh"), "#!/bin/bash\necho '" + body + "'\n", { mode: 0o755 });
      const planned = spawnSync("bash", ["-e", "-o", "pipefail", "-c", captures.run], {
        cwd: dir, encoding: "utf8", env: { ...env, PATH: dir + ":" + env.PATH },
      });
      assert.equal(planned.status, 0, planned.stderr);
      const output = fs.readFileSync(env.GITHUB_OUTPUT, "utf8");
      if (legacyHead) assert.match(output, /"id":"2417-settings-alerts"/);
      else assert.match(output, /"id":"settings-general"/);
    }
  }
});

function stagedRun(t, { realVerifier = false, basePilot = false } = {}) {
    const step = jobSteps().find((item) => item.name === "Capture the declared scenarios");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "design-captures-step-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const tests = "desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests";
    const git = (cwd, ...args) => assert.equal(spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd }).status, 0, args.join(" "));
    for (const [repo, tag] of [["trusted", "trusted"], ["capture-subject", "pr"]]) {
      const root = path.join(dir, repo);
      fs.mkdirSync(path.join(root, tests), { recursive: true });
      for (const name of ["HostedDesignCapture.swift", "G1SettingsJourneys.swift"]) fs.writeFileSync(path.join(root, tests, name), tag);
      fs.writeFileSync(path.join(root, tests, "PRTest.swift"), tag);
      if (repo === "capture-subject") {
        fs.mkdirSync(path.join(root, "desktop/native/tools/ci/design-capture-pilot"), { recursive: true });
        for (const name of ["DesignCapture2417.swift", "DesignCapture2487.swift", "DesignCapture3561.swift"]) fs.writeFileSync(path.join(root, "desktop/native/tools/ci/design-capture-pilot", name), tag);
        fs.cpSync(path.join(root, "desktop"), path.join(stepEnv(dir).SCENES, "desktop"), { recursive: true });
      }
      git(root, "init", "-q");
      git(root, "add", "-A");
      git(root, "commit", "-q", "-m", "x");
    }
    const bin = path.join(dir, "bin");
    fs.mkdirSync(bin);
    const stub = (name, body) => fs.writeFileSync(path.join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
    for (const name of ["sw_vers", "xcodebuild", "launchctl", "npm"]) stub(name, "true");
    stub("swift", String.raw`
d=${tests}
{ echo "ARGS $*"; for f in $(ls $d); do echo "FILE $f=$(cat $d/$f)"; done; } >> "$LOG"
for f in settings-general.png manifest.json; do echo x > "$MODELPLAN_DESIGN_CAPTURE_OUT/$f"; done`.replace("${tests}", tests));
    if (realVerifier) {
      const ci = "desktop/native/tools/ci";
      const planner = "scripts/design-captures-plan.mjs";
      fs.cpSync(new URL("../../" + planner, import.meta.url), path.join(stepEnv(dir).TRUSTED, planner));
      fs.cpSync(sceneFiles, path.join(stepEnv(dir).SCENES, SCENE_DIR), { recursive: true });
      for (const file of ["design-capture-pilot/verify.py", "design-capture-pilot/verify2487.py"]) {
        fs.copyFileSync(new URL(`../../${ci}/${file}`, import.meta.url), path.join(stepEnv(dir).SCENES, ci, file));
      }
      if (basePilot) {
        // The verifier on #4232's base ignores --picture-names.
        const file = registry.scenarios["2417-settings-alerts"].verifier;
        const base = execFileSync("git", ["show", `c0753163e2f1bca228b8c2df903d62cf11d3632c:${file}`], {
          cwd: fileURLToPath(new URL("../../", import.meta.url)),
        });
        fs.writeFileSync(path.join(stepEnv(dir).SCENES, file), base);
      }
    } else {
      stub("python3", 'if [ "$2" = --picture-names ]; then echo pilot.png; else echo "VERIFY $* PR=$MODELPLAN_DESIGN_CAPTURE_PR" >> "$LOG"; fi');
    }
    const head = spawnSync("git", ["-C", path.join(dir, "capture-subject"), "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim();
    return { dir, head, bin, tests, step, stub };
}

test("prepare uses the merged harness when the PR trails main", { skip: !HAVE_YAML || !HAVE_JQ }, t => {
  const { dir, tests, step } = stagedRun(t);
  const cwd = path.join(dir, "capture-subject");
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd });
  const shared = path.join(tests, "HostedDesignCapture.swift");
  const changed = "desktop/native/tools/ci/design-capture-pilot/DesignCapture2417.swift";
  const write = (file, content) => fs.writeFileSync(path.join(cwd, file), content);
  const lines = (first, last) => [first, "a", "b", "c", "d", last, ""].join("\n");
  write(changed, lines("base", "base"));
  git("commit", "-qam", "base");
  git("switch", "-qc", "pr");
  write(changed, lines("pr", "base"));
  git("commit", "-qam", "pr");
  const { SCENES } = stepEnv(dir);
  fs.cpSync(path.join(cwd, "desktop"), path.join(SCENES, "desktop"), { recursive: true });
  git("switch", "-qc", "main", "HEAD^");
  write(shared, "main");
  write(changed, lines("base", "main"));
  git("commit", "-qam", "main");
  git("merge", "-q", "--no-edit", "pr");
  const prepare = step.run.match(/^prepare\(\) \{[\s\S]*?^\}/m)[0];
  const result = spawnSync("bash", ["-ec", prepare + "\nprepare"], {
    cwd, encoding: "utf8",
    env: { ...process.env, SCENES, MERGED: "HEAD", s: JSON.stringify(registry.scenarios["2417-settings-alerts"]) },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(path.join(cwd, shared), "utf8"), "main");
  assert.equal(fs.readFileSync(path.join(cwd, tests, path.basename(changed)), "utf8"), lines("pr", "main"));
});

for (const order of [["2417-settings-alerts", "settings-general"], ["settings-general", "2417-settings-alerts"]]) {
  test(`scenarios isolate their harness files and carry the PR number (${order.join(", ")})`, { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
    const { dir, head, bin, step } = stagedRun(t);
    assert.equal(step.env.MERGED, "${{ steps.merge.outputs.merged }}");
    const cwd = path.join(dir, "capture-subject");
    assert.equal(spawnSync("git", ["read-tree", "--empty"], { cwd }).status, 0);
    const p = plan(`Design-captures: ${order.join(", ")}`, registry);
    const log = path.join(dir, "log");
    const result = spawnSync("bash", ["--noprofile", "--norc", "-e", "-o", "pipefail", "-c", step.run], {
      cwd: path.join(dir, "capture-subject"), encoding: "utf8",
      env: { PATH: `${bin}:${process.env.PATH}`, RUNNER_TEMP: dir, LOG: log, PLAN: JSON.stringify(p), ...stepEnv(dir),
        MERGED: head, MODELPLAN_DESIGN_CAPTURE_SHA: head, MODELPLAN_DESIGN_CAPTURE_PR: "4242" },
    });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const runs = fs.readFileSync(log, "utf8").split(/^(?=ARGS )/m).filter((r) => r.startsWith("ARGS"));
    assert.equal(runs.length, 2);
    order.forEach((id, i) => {
      const run = runs[i];
      const alerts = id === "2417-settings-alerts";
      assert.equal(run.includes("DesignCapture2417.swift"), alerts, run);
      assert.equal(run.includes("-DMODELPLAN_TEST_ONLY_SPI"), alerts, run);
      assert.ok(run.includes("HostedDesignCapture.swift=pr") && run.includes("G1SettingsJourneys.swift=pr"), run);
      if (alerts) assert.ok(run.includes("DesignCapture2417.swift=pr"), run);
      assert.ok(run.includes("PRTest.swift=pr"), run);
      assert.equal(run.includes("VERIFY"), alerts);
    });
    assert.match(fs.readFileSync(log, "utf8"), /VERIFY \S*\/own-scenes\/desktop\/native\/tools\/ci\/design-capture-pilot\/verify\.py PR=4242/);
  });
}

function runStep(t, ids, override = {}, options = {}) {
  const { dir, head, bin, step, stub } = stagedRun(t, options);
  for (const [name, body] of Object.entries(override)) stub(name, body);
  for (const folder of ["design-captures", "design-captures-passed"]) {
    const stale = path.join(dir, folder, "settings-general");
    fs.mkdirSync(stale, { recursive: true });
    fs.writeFileSync(path.join(stale, "settings-general.png"), "old head");
  }
  const log = path.join(dir, "log");
  const result = spawnSync("bash", ["--noprofile", "--norc", "-e", "-o", "pipefail", "-c", step.run], {
    cwd: path.join(dir, "capture-subject"), encoding: "utf8",
    env: { PATH: `${bin}:${process.env.PATH}`, RUNNER_TEMP: dir, GITHUB_WORKSPACE: path.join(dir, "capture-subject"), LOG: log, PLAN: JSON.stringify(plan(`Design-captures: ${ids}`, registry)), ...stepEnv(dir),
      MERGED: head, MODELPLAN_DESIGN_CAPTURE_SHA: head, MODELPLAN_DESIGN_CAPTURE_PR: "4242",
      MODELPLAN_DESIGN_CAPTURE_HARNESS_SHA: head, GITHUB_RUN_ATTEMPT: "1" },
  });
  return { dir, result, out: result.stdout + result.stderr, log: fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "" };
}

// swift test --filter is a regular expression: run 50859940687 (and 50851137178) also ran ...2487DeckWaiting for ...2487Deck.
test("each scenario's filter selects its own test only", { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
  const names = Object.values(registry.scenarios).map((s) => `ModelPlanAppIntegrationTests.${s.filter}`);
  const { log } = runStep(t, "2487-te-deck", { swift: 'echo "ARGS $*" >> "$LOG"; exit 1' });
  const filter = / --filter (\S+)/.exec(log)[1];
  assert.deepEqual(names.filter((n) => new RegExp(filter).test(n)), [`ModelPlanAppIntegrationTests.${registry.scenarios["2487-te-deck"].filter}`]);
});

for (const [why, swift, reason] of [
  ["a harness that does not compile", 'echo "error: emit-module command failed"; echo "$GITHUB_WORKSPACE/X.swift:14:21: error: does not conform"; echo "error: fatalError"; exit 1',
    "X.swift:14:21: error: does not conform"],
  ["a failed test", 'echo "/r/Y.swift:190: error: -[G1SettingsJourneys t] : failed - Timed out waiting for key-sub-1"; exit 1', "Timed out waiting for key-sub-1"],
  ["a crash", 'echo "Y.swift:3: Fatal error: nil"; exit 1', "Fatal error: nil"],
  ["a silent exit", "exit 7", "swift test failed"],
  ["a missing image", "true", "missing or empty output settings-general.png"],
]) {
  test(`a failed capture names the scenario and the reason: ${why}`, { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
    const { result, out } = runStep(t, "settings-general", { swift });
    assert.notEqual(result.status, 0, out);
    const error = out.split("\n").find((l) => l.startsWith("::error title=Design capture settings-general::"));
    assert.ok(error?.includes(reason), out);
  });
}

for (const empty of [false, true]) {
  const state = empty ? "an empty" : "a missing";
  test(`${state} side file warns and keeps the pictures in the complete upload`, { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
    const swift = 'echo picture > "$MODELPLAN_DESIGN_CAPTURE_OUT/settings-general.png"\n'
      + (empty ? 'touch "$MODELPLAN_DESIGN_CAPTURE_OUT/manifest.json"' : "");
    const { result, out, dir } = runStep(t, "settings-general", { swift });
    assert.equal(result.status, 0, out);
    assert.match(out, /::warning title=Design capture settings-general::.*missing or empty output manifest.json/);
    const upload = jobSteps().find((step) => step.id === "keep");
    assert.equal(upload.if, "${{ !cancelled() && steps.capture.outcome == 'success' }}");
    const scene = path.join(upload.with.path.replace("${{ runner.temp }}", dir), "settings-general");
    assert.deepEqual(fs.readdirSync(scene), ["settings-general.png"]);
    assert.equal(fs.readFileSync(path.join(scene, "settings-general.png"), "utf8"), "picture\n");
  });

  test(`${state} picture fails the capture and keeps every other picture in the partial upload`, { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
    const id = "3561-te-knob-focus";
    const [missing, ...pictures] = registry.scenarios[id].outputs.filter((name) => name.endsWith(".png"));
    const swift = `cd "$MODELPLAN_DESIGN_CAPTURE_OUT"
      echo x > manifest.json
      for file in ${pictures.join(" ")}; do echo picture > "$file"; done
      ${empty ? `touch "${missing}"` : ""}`;
    const { result, out, dir } = runStep(t, id, { swift });
    assert.equal(result.status, 1, out);
    assert.ok(out.includes(`::error title=Design capture ${id}::${id}: missing or empty output ${missing}`), out);
    const upload = partialUpload();
    const scene = path.join(upload.with.path.replace("${{ runner.temp }}", dir), id);
    assert.deepEqual(fs.readdirSync(scene).sort(), pictures.sort());
  });
}

test("a missing side file before the registered pictures keeps the full set", { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
  const id = "2487-te-deck";
  const outputs = registry.scenarios[id].outputs;
  const side = "manifest.json";
  assert.equal(outputs[0], side);
  const made = outputs.filter((name) => name !== side);
  const swift = `cd "$MODELPLAN_DESIGN_CAPTURE_OUT"
    for file in ${made.join(" ")}; do echo x > "$file"; done`;
  const { result, out, dir } = runStep(t, id, { swift });
  assert.equal(result.status, 0, out);
  assert.ok(out.includes(`missing or empty output ${side}`), out);
  assert.deepEqual(fs.readdirSync(path.join(dir, "design-captures", id)).sort(), made.sort());
});

test("a verifier rejecting an incomplete inventory still leaves the finished picture for upload", { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
  const id = "2487-te-deck";
  const [made, missing] = registry.scenarios[id].outputs.filter((name) => name.endsWith(".png"));
  const { result, out, dir } = runStep(t, id, {
    swift: `echo picture > "$MODELPLAN_DESIGN_CAPTURE_OUT/${made}"`,
    python3: "echo incomplete inventory; exit 1",
  });
  assert.equal(result.status, 1, out);
  assert.ok(out.includes(`missing or empty output ${missing}`), out);
  assert.match(out, /verifier: incomplete inventory/);
  assert.deepEqual(fs.readdirSync(path.join(dir, "design-captures-passed", id)), [made]);
});

function assertVerifierFailure(t, id, swift, reason, pictures, basePilot = false) {
  const { result, out, dir } = runStep(t, id, { swift }, { realVerifier: true, basePilot });
  assert.equal(result.status, 1, out);
  assert.ok(out.includes(`::error title=Design capture ${id}::${id}: verifier: ${reason}`), out);
  const steps = jobSteps();
  assert.equal(steps.find((step) => step.id === "keep").if, "${{ !cancelled() && steps.capture.outcome == 'success' }}");
  const partial = partialUpload();
  assert.equal(partial.if, "${{ !cancelled() && steps.capture.outcome == 'failure' }}");
  const scene = path.join(partial.with.path.replace("${{ runner.temp }}", dir), id);
  assert.ok(fs.existsSync(scene), `No partial upload for ${id}`);
  assert.deepEqual(fs.readdirSync(scene).sort(), [...pictures].sort());
  for (const name of pictures) assert.equal(fs.readFileSync(path.join(scene, name), "utf8"), name);
  const summary = fs.readFileSync(stepEnv(dir).GITHUB_STEP_SUMMARY, "utf8");
  assert.ok(summary.includes(`${id}: ${id === "2417-settings-alerts" ? "partial (51/52)" : "complete"} (failed)`), summary);
}

for (const empty of [false, true]) {
  test(`the models verifier rejects ${empty ? "an empty" : "a missing"} manifest and all pictures reach the partial upload`, { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
    const id = "2525-te-models";
    const pictures = registry.scenarios[id].outputs.filter((name) => name.endsWith(".png"));
    assert.equal(pictures.length, 184);
    for (const locale of ["en-US", "zh-CN"]) {
      for (const state of ["pending", "successor", "earlier-score", "earlier-score-successor", "undrawn-3d"])
        assert.ok(pictures.includes(`deck-models-${state}-silver-${locale}.png`));
    }
    assert.equal(pictures.filter(name => name.includes("compare-close")).length, 2);
    assert.ok(!pictures.some(name => name.includes("preview-restored")));
    const swift = `cd "$MODELPLAN_DESIGN_CAPTURE_OUT"
      for name in ${pictures.join(" ")}; do printf %s "$name" > "$name"; done
      touch empty.png
      ${empty ? "touch manifest.json" : ""}`;
    assertVerifierFailure(t, id, swift, empty ? "json.decoder.JSONDecodeError:" : "FileNotFoundError:", pictures);
  });
}

function pilotInventory() {
  const scenes = ["about-current", "about-checking", "about-available", "about-automatic-off", "about-updater-unavailable",
    "about-after-read", "diagnostics", "menubar-unread", "menubar-read", "te-deck-closed-unread", "te-deck-alerts-unread",
    "te-deck-closed-read", "te-deck-alerts-read"];
  const ids = scenes.flatMap((scene) => ["silver", "black"].flatMap((finish) =>
    ["en-US", "zh-CN"].map((locale) => `${scene}-${finish}-${locale}`)));
  return ids.map((scenarioID) => {
    const name = `${scenarioID}.png`;
    const teFinish = scenarioID.includes("-black-") ? "black" : "silver";
    const dark = teFinish === "black" || scenarioID.startsWith("te-deck-");
    return {
      scenarioID, teFinish, runAttempt: 1,
      appearance: dark ? "NSAppearanceNameDarkAqua" : "NSAppearanceNameAqua",
      locale: scenarioID.endsWith("-zh-CN") ? "zh-CN" : "en-US",
      sha256: { [name]: createHash("sha256").update(name).digest("hex") },
    };
  });
}

for (const basePilot of [true, false]) {
  const version = basePilot ? "base" : "updated";
  const id = "2417-settings-alerts";
  const captures = pilotInventory();
  const pictures = captures.map(({ scenarioID }) => `${scenarioID}.png`);
  const swift = `case "$*" in *SettingsGeneral*) echo "error: settings failed"; exit 1;; esac
    cd "$MODELPLAN_DESIGN_CAPTURE_OUT"
    for name in ${pictures.join(" ")}; do printf %s "$name" > "$name"; done
    jq -n --arg head "$MODELPLAN_DESIGN_CAPTURE_SHA" --argjson captures '${JSON.stringify(captures)}' \
      '{subjectPR: 4242, headSHA: $head, harnessSHA: $head, runAttempt: 1, captures: ($captures | map(.headSHA = $head))}' > manifest.json`;

  test(`#4232: a later failure keeps the ${version} pilot's verified pictures and supporting files`, { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
    assert.equal(pictures.length, 52);
    const { result, out, dir } = runStep(t, `${id}, settings-general`, { swift }, { realVerifier: true, basePilot });
    assert.equal(result.status, 1, out);
    assert.match(out, /Design capture settings-general::.*settings failed/);
    assert.doesNotMatch(out, /::error title=Design capture 2417-settings-alerts/);
    const scene = path.join(dir, "design-captures-passed", id);
    const expected = [...pictures, "manifest.json"];
    if (basePilot) {
      // The historical verifier also writes a supporting file. Check that it reaches the upload.
      const source = path.join(dir, "design-captures", id);
      const extra = fs.readdirSync(source).filter(name => !expected.includes(name));
      assert.equal(extra.length, 1);
      assert.deepEqual(fs.readFileSync(path.join(scene, extra[0])), fs.readFileSync(path.join(source, extra[0])));
      expected.push(extra[0]);
    }
    assert.deepEqual(fs.readdirSync(scene).sort(), expected.sort());
    for (const name of pictures) assert.equal(fs.readFileSync(path.join(scene, name), "utf8"), name);
    const manifest = JSON.parse(fs.readFileSync(path.join(scene, "manifest.json"), "utf8"));
    assert.equal(manifest.captures.length, 52);
    assert.match(fs.readFileSync(stepEnv(dir).GITHUB_STEP_SUMMARY, "utf8"), /2417-settings-alerts: complete\n/);
  });

  test(`#4232: the ${version} pilot verifier rejects an incomplete inventory and keeps the unregistered pictures`, { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
    assert.ok(registry.scenarios[id].outputs.every((name) => !name.endsWith(".png")));
    assertVerifierFailure(t, id, `${swift}\nrm ${pictures[0]}`, "Capture directory does not match the pilot inventory", pictures.slice(1), basePilot);
  });

  test(`#4232: the ${version} pilot keeps finished pictures when Swift fails before the manifest`, { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
    const { result, out, dir } = runStep(t, id, {
      swift: `cd "$MODELPLAN_DESIGN_CAPTURE_OUT"
        echo finished > ${pictures[0]}
        touch ${pictures[1]}
        ln -s ${pictures[0]} ${pictures[2]}
        echo unrelated > unrelated.png
        exit 1`,
    }, { realVerifier: true, basePilot });
    assert.equal(result.status, 1, out);
    assert.match(out, /Design capture 2417-settings-alerts::.*swift test failed/);
    assert.deepEqual(fs.readdirSync(path.join(dir, "design-captures-passed", id)), [pictures[0]]);
    assert.match(fs.readFileSync(stepEnv(dir).GITHUB_STEP_SUMMARY, "utf8"), /2417-settings-alerts: partial \(1\/52\) \(failed\)/);
  });
}

test("a scene that made nothing fails without staging an upload", { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
  const { result, out, dir } = runStep(t, "settings-general", { swift: "true" });
  assert.equal(result.status, 1, out);
  assert.match(out, /missing or empty output settings-general.png/);
  assert.equal(fs.existsSync(path.join(dir, "design-captures-passed")), false);
  assert.match(fs.readFileSync(stepEnv(dir).GITHUB_STEP_SUMMARY, "utf8"), /settings-general: none \(failed\)/);
  assert.equal(partialUpload().with["if-no-files-found"], "ignore");
});

test("a failed verifier names the scenario and what it said", { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
  const { result, out } = runStep(t, "2417-settings-alerts", { python3: 'echo "Capture directory does not match the registered inventory" >&2; exit 1' });
  assert.notEqual(result.status, 0, out);
  assert.match(out, /::error title=Design capture 2417-settings-alerts::.*does not match the registered inventory/);
});

test("the images of scenarios that passed survive a later failure with no finished pictures", { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
  const swift = 'case "$*" in *SettingsGeneral*) touch "$MODELPLAN_DESIGN_CAPTURE_OUT/settings-general.png"; exit 1;; esac\n'
    + 'echo x > "$MODELPLAN_DESIGN_CAPTURE_OUT/manifest.json"';
  const { result, out, dir } = runStep(t, "2417-settings-alerts, settings-general", { swift });
  assert.notEqual(result.status, 0, out);
  assert.deepEqual(fs.readdirSync(path.join(dir, "design-captures-passed")), ["2417-settings-alerts"]);
  assert.ok(fs.existsSync(path.join(dir, "design-captures-passed/2417-settings-alerts/manifest.json")));
  const upload = partialUpload();
  assert.equal(upload.if, "${{ !cancelled() && steps.capture.outcome == 'failure' }}");
  assert.match(upload.with.name, /^design-captures-partial-pr-/);
  assert.equal(upload.with.path, "${{ runner.temp }}/design-captures-passed/");
});

test("#4228: all failures are reported even when the last scene passes", { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
  const { result, out } = runStep(t, "settings-general, 3561-te-knob-focus, 2417-settings-alerts", {
    swift: 'case "$*" in *2417*) echo picture > "$MODELPLAN_DESIGN_CAPTURE_OUT/pilot.png";; *KnobFocus*) exit 7;; esac',
  });
  assert.equal(result.status, 1, out);
  assert.match(out, /Design capture settings-general::.*missing or empty output/);
  assert.match(out, /Design capture 3561-te-knob-focus::.*swift test failed/);
  assert.match(out, /::group::2417-settings-alerts/);
});

test("#4228: a failed Swift scene keeps its finished pictures and the next scene runs once", { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
  const middle = "3561-te-knob-focus";
  const pictures = registry.scenarios[middle].outputs.filter(name => name.endsWith(".png"));
  const swift = `cd "$MODELPLAN_DESIGN_CAPTURE_OUT"
    echo "${'$'}{PWD##*/}" >> "$LOG"
    echo side > manifest.json
    case "$*" in
      *KnobFocus*)
        echo "$MODELPLAN_DESIGN_CAPTURE_SHA" > ${pictures[0]}
        touch ${pictures[1]}
        ln -s manifest.json ${pictures[2]}
        echo unfinished > frame.png.tmp
        echo unrelated > unrelated.png
        echo "error: timed out"
        exit 1;;
      *SettingsGeneral*) echo first > settings-general.png;;
      *) echo last > pilot.png;;
    esac`;
  const ids = ["settings-general", middle, "2417-settings-alerts"];
  const { result, out, dir, log } = runStep(t, ids.join(", "), { swift });
  assert.equal(result.status, 1, out);
  assert.match(out, /Design capture 3561-te-knob-focus::.*timed out/);
  assert.deepEqual(log.trim().split("\n").filter(line => !line.startsWith("VERIFY")), ids);
  const partial = path.join(dir, "design-captures-passed");
  assert.deepEqual(fs.readdirSync(path.join(partial, middle)), [pictures[0]]);
  assert.match(fs.readFileSync(path.join(partial, middle, pictures[0]), "utf8"), /^[0-9a-f]{40}\n$/);
  assert.ok(fs.existsSync(path.join(partial, ids[0], "settings-general.png")));
  assert.ok(fs.existsSync(path.join(partial, ids[2], "pilot.png")));
  const summary = fs.readFileSync(stepEnv(dir).GITHUB_STEP_SUMMARY, "utf8");
  assert.match(summary, /settings-general.*complete/);
  assert.ok(summary.includes(`${middle}: partial (1/${pictures.length})`), summary);
  assert.match(summary, /2417-settings-alerts.*complete/);
});

test("a registry entry cannot name another scenario's id", () => {
  const own = structuredClone(registry);
  own.scenarios[own.default].id = "../elsewhere";
  assert.equal(plan("", own).scenarios[0].id, own.default);
});

test("the capture step refuses to start after the 90-minute deadline", { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
  const { step } = stagedRun(t);
  const r = spawnSync("bash", ["-e", "-c", step.run], { encoding: "utf8", env: { STARTED: String(Math.floor(Date.now() / 1000) - 5460) } });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^::error::no time left for captures/m);
});

test("the job's declaration step fails before any capture on a missing declaration", { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
  const step = jobSteps().find((item) => item.id === "captures");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "design-captures-plan-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const file of ["scripts/design-captures-plan.mjs", SCENE_DIR]) {
    fs.cpSync(new URL(`../../${file}`, import.meta.url), path.join(dir, "trusted", file), { recursive: true });
  }
  const output = path.join(dir, "output");
  fs.cpSync(path.join(dir, "trusted", "desktop"), path.join(dir, "desktop"), { recursive: true });
  const fixture = registry.scenarios[registry.default].harnessFiles[0];
  fs.cpSync(new URL(`../../${fixture}`, import.meta.url), path.join(dir, fixture));
  for (const args of [["init", "-q"], ["add", "desktop"], ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "head"]]) {
    assert.equal(spawnSync("git", args, { cwd: dir }).status, 0);
  }
  for (const [body, status] of [["Visual-change: deck", 1], ["Visual-change: none", 0], ["Design-captures: 2487-te-settings", 0]]) {
    fs.writeFileSync(output, "");
    fs.writeFileSync(path.join(dir, "gh"), `#!/bin/bash\ncase "$*" in *"/pulls/7/files"*) echo ${SETTINGS};; *) echo '${body}';; esac\n`, { mode: 0o755 });
    const r = spawnSync("bash", ["--noprofile", "--norc", "-e", "-o", "pipefail", "-c", step.run], { cwd: dir, encoding: "utf8",
      env: { PATH: `${dir}:${process.env.PATH}`, RUNNER_TEMP: dir, GITHUB_OUTPUT: output, GITHUB_REPOSITORY: "o/r", PR: "7", SHA: "HEAD", ...stepEnv(dir) } });
    assert.equal(r.status, status, body + r.stdout + r.stderr);
    assert.equal(/^::error::This PR changes .*Design-captures: <id>/m.test(r.stdout), body === "Visual-change: deck", r.stdout);
    assert.equal(fs.readFileSync(output, "utf8").includes("missing_declaration=true"), body === "Visual-change: deck");
    assert.equal(fs.readFileSync(output, "utf8").includes("plan="), status === 0);
  }
});

test("the declaration step refuses a scene added on main after the head, before the build", { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
  const steps = jobSteps();
  const step = steps.find((s) => s.id === "captures");
  assert.ok(steps.indexOf(step) < steps.findIndex((s) => s.id === "build"));
  const { dir, bin, stub } = stagedRun(t);
  const file = SCENE_DIR + "/2417-settings-alerts.json";
  const subject = path.join(dir, "capture-subject");
  fs.cpSync(sceneFiles, path.join(subject, SCENE_DIR), { recursive: true });
  fs.unlinkSync(path.join(subject, file));
  for (const args of [["add", SCENE_DIR], ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "older"]]) {
    assert.equal(spawnSync("git", args, { cwd: subject }).status, 0);
  }
  for (const source of ["scripts/design-captures-plan.mjs", SCENE_DIR]) {
    fs.cpSync(new URL(`../../${source}`, import.meta.url), path.join(dir, "trusted", source), { recursive: true });
  }
  stub("gh", `case "$*" in *"/files"*) echo ${SETTINGS};; *) echo 'Design-captures: settings-general, 2417-settings-alerts';; esac`);
  const output = path.join(dir, "output");
  const r = spawnSync("bash", ["-e", "-o", "pipefail", "-c", step.run], { cwd: subject, encoding: "utf8",
    env: { ...stepEnv(dir), PATH: `${bin}:${process.env.PATH}`, RUNNER_TEMP: dir, GITHUB_OUTPUT: output, PR: "7", SHA: "HEAD" } });
  assert.equal(r.status, 1, r.stderr);
  assert.equal(r.stdout.trim(), "::error::merge main: scene 2417-settings-alerts came after this branch");
  assert.ok(!fs.existsSync(output));
});

test("the declaration step takes the head's registry and harness even for a product-only change", { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
  const step = jobSteps().find((item) => item.id === "captures");
  const registryFile = SCENE_DIR + "/9999-own.json", pilot = "desktop/native/tools/ci/design-capture-pilot/DesignCapture9999.swift";
  const tests = "desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/";
  for (const changed of [registryFile, `${tests}HostedDesignCapture.swift`, `${tests}G1SettingsJourneys.swift`,
    "desktop/native/tools/ci/design-capture-pilot/verify2487.py", `${tests}OtherTests.swift`, SETTINGS]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "design-captures-own-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const head = path.join(dir, "head");
    for (const file of ["scripts/design-captures-plan.mjs", SCENE_DIR]) {
      fs.cpSync(new URL(`../../${file}`, import.meta.url), path.join(dir, "trusted", file), { recursive: true });
    }
    fs.mkdirSync(path.join(head, path.dirname(pilot)), { recursive: true });
    fs.mkdirSync(path.join(dir, "trusted", path.dirname(pilot)), { recursive: true });
    fs.writeFileSync(path.join(dir, "trusted", pilot), "newer main");
    fs.mkdirSync(path.join(head, "desktop/native/ModelPlanAppIntegration/Tests"), { recursive: true });
    fs.writeFileSync(path.join(head, "desktop/native/ModelPlanAppIntegration/Tests/a.swift"), "head");
    fs.writeFileSync(path.join(head, pilot), "head");
    fs.cpSync(sceneFiles, path.join(head, SCENE_DIR), { recursive: true });
    const scene = { ...registry.scenarios[registry.default], id: "9999-own", surfaces: [], harnessFiles: [pilot] };
    fs.writeFileSync(path.join(head, registryFile), JSON.stringify(scene));
    if (changed !== registryFile) {
      const newer = { ...scene, filter: "Newer/testNewer" };
      fs.writeFileSync(path.join(dir, "trusted", registryFile), JSON.stringify(newer));
    }
    const git = (...args) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: head, encoding: "utf8" });
    for (const args of [["init", "-q"], ["add", "-A"], ["commit", "-q", "-m", "x"]]) assert.equal(git(...args).status, 0);
    const sha = git("rev-parse", "HEAD").stdout.trim();
    fs.writeFileSync(path.join(head, pilot), "merged");
    assert.equal(git("commit", "-qam", "merged").status, 0);
    fs.writeFileSync(path.join(dir, "gh"), `#!/bin/bash\ncase "$*" in *"/pulls/7/files"*) echo ${changed};; *) echo 'Design-captures: 9999-own';; esac\n`, { mode: 0o755 });
    const env = stepEnv(dir);
    const r = spawnSync("bash", ["--noprofile", "--norc", "-e", "-o", "pipefail", "-c", step.run], { cwd: head, encoding: "utf8", env: { PATH: `${dir}:${process.env.PATH}`,
      RUNNER_TEMP: dir, GITHUB_OUTPUT: path.join(dir, "output"), GITHUB_REPOSITORY: "o/r", PR: "7", SHA: sha, STARTED: String(Math.floor(Date.now() / 1000)), ...env } });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const output = fs.readFileSync(path.join(dir, "output"), "utf8");
    assert.equal(JSON.parse(output.split("\n")[0].slice("plan=".length)).scenarios[0].filter, scene.filter);
    const from = path.join(dir, "own-scenes");
    assert.match(fs.readFileSync(env.GITHUB_ENV, "utf8"), new RegExp(`^SCENES=${from}$`, "m"), changed);
    assert.match(fs.readFileSync(env.GITHUB_ENV, "utf8"), new RegExp(`^MODELPLAN_DESIGN_CAPTURE_HARNESS_SHA=${sha}$`, "m"));
    assert.equal(fs.readFileSync(path.join(from, pilot), "utf8"), "head");
  }
});

test("the Settings window scenario runs the pull request's capture from its harness and requires every picture", () => {
  const p = plan("Design-captures: 3151-te-settings-window", registry);
  assert.equal(p.error, undefined);
  assert.equal(p.npm, false);
  const [scenario] = p.scenarios;
  const file = "desktop/native/tools/ci/design-capture-pilot/DesignCapture3151.swift";
  const drawing = "desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/SettingsWindowCaptureTests.swift";
  assert.deepEqual(scenario.harnessFiles, [file, drawing, "desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/DesignCapture3051.swift"]);
  const source = fs.readFileSync(new URL("../../" + drawing, import.meta.url), "utf8");
  assert.ok(source.includes("settings-subs-wallet-"));
  assert.ok(source.includes("settings-subs-wallet-kept-"));
  assert.ok(source.includes("settings-subs-hidden-"));
  assert.ok(source.includes("settings-diag-hidden-"));
  assert.ok(source.includes("settings-subs-deepseek-removed-"));
  assert.ok(source.includes("settings-subs-zai-removed-"));
  const harness = fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
  assert.ok(harness.includes(`func ${scenario.filter.split("/")[1]}()`));
  // One picture for each section, finish and language; the notifications section once per engine scene.
  const notices = ["allowed_on", "allowed_off", "not_asked_on", "not_asked_off", "denied_on", "denied_off"];
  // Compare the notice states to the published scenes when present.
  const scenes = JSON.parse(fs.readFileSync(new URL("../../schema/app-cli/surfaces/scenes.json", import.meta.url), "utf8"));
  if (scenes.noticeScenes) assert.deepEqual(scenes.noticeScenes.map((s) => s.name), notices);
  const names = ["general", "appearance", "widget", "subs", "subs-wallet", "subs-wallet-kept", "subs-causes", "models", "privacy", "diag", "diag-unconfirmed", "about",
    "general-login-steps", "general-firstrun-unavailable", "privacy-cancel-failed", "privacy-remove-failed",
    "notify-ask-failed", "subs-row-notice", "subs-save-failed", "notify-save-failed",
    "subs-hidden", "diag-hidden",
    "subs-deepseek-key", "subs-deepseek-paths", "subs-deepseek-removed", "subs-zai-removed",
    ...notices.map((name) => `notify-${name}`)];
  const pictures = names.flatMap((name) => ["silver", "black"].flatMap((finish) =>
    ["en-US", "zh-CN"].map((locale) => `settings-${name}-${finish}-${locale}.png`)));
  pictures.push("settings-subs-nine-silver-en-US.png");
  assert.ok(source.includes("TEWindowFrame.Finish.allCases"));
  assert.ok(source.includes("finish == .black ? .darkAqua : .aqua"));
  assert.ok(source.includes('key: "section-notify"'));
  assert.deepEqual([...scenario.outputs].sort(), [...pictures, "manifest.json"].sort());
});

test("the first-run scenario runs the pull request's capture from its harness and requires every picture (#2976)", () => {
  const p = plan("Design-captures: 2976-te-first-run", registry);
  assert.equal(p.error, undefined);
  assert.equal(p.npm, true, "the page is the official build");
  const [scenario] = p.scenarios;
  const file = "desktop/native/tools/ci/design-capture-pilot/DesignCapture2976.swift";
  assert.deepEqual(scenario.harnessFiles, [file]);
  const harness = fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
  assert.ok(harness.includes(`func ${scenario.filter.split("/")[1]}()`));
  const pictures = ["list", "consent", "none", "failed", "looking", "keychain", "default", "not-saved", "allowed", "sources"].flatMap((state) => ["silver", "black"].flatMap((finish) =>
    ["en-US", "zh-CN"].map((locale) => `first-run-${state}-${finish}-${locale}.png`)));
  assert.deepEqual([...scenario.outputs].sort(), [...pictures, "manifest.json"].sort());
});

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

test("both counted-used Glance captures use the engine's warning, spent and kept readings (#3229)", () => {
  const scenes = JSON.parse(fs.readFileSync(new URL("../../schema/app-cli/surfaces/scenes.json", import.meta.url), "utf8")).scenes;
  for (const [size, count] of [["four", 4], ["eight", 8]]) {
    const scene = scenes.find(s => s.name === "glance_used_" + size);
    assert.equal(scene.basis, "used");
    const rows = scene.surfaces.glance.rows;
    assert.equal(rows.length, count);
    const cells = rows.flatMap(row => [row.short, row.long].filter(Boolean));
    assert.ok(cells.some(cell => cell.mark === "warning" && cell.emphasis === "value"));
    assert.ok(cells.some(cell => cell.value.en === "100" && cell.bar.lit === 0));
    assert.ok(rows.some(row => row.emphasis === "none" && row.short?.bar.lit > 0));
    for (const cell of cells) {
      assert.equal(cell.bar.lit, Math.ceil((100 - Number(cell.value.en)) * 12 / 100));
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

test("the Remove scenario presents the app's own sheet and the Deck after it, in every finish and language (#3621)", () => {
  const p = plan("Design-captures: 3621-te-remove-subscription", registry);
  assert.equal(p.error, undefined);
  assert.equal(p.npm, true, "the Deck pages are the official bundle");
  const [scenario] = p.scenarios;
  const file = "desktop/native/tools/ci/design-capture-pilot/DesignCapture3621.swift";
  const deck = "desktop/native/tools/ci/design-capture-pilot/DesignCapture2487.swift";
  const tests = "desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/";
  assert.deepEqual(scenario.harnessFiles, [`${tests}HostedDesignCapture.swift`, `${tests}G1SettingsJourneys.swift`, deck, file]);
  const harness = fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
  assert.ok(harness.includes(`func ${scenario.filter.split("/")[1]}()`));
  // The sheet is the app's, so a head that changes its words or buttons is pictured as it is.
  assert.match(harness, /TEManagedSubscriptions\.removalAlert\(.*\n\s*alert\.beginSheetModal\(for: window\)/);
  // Both sentences of the sheet are pictured: with local usage history and without it.
  assert.match(harness, /"remove-sheet-\\\(suffix\)"[^\n]*\n\s*language: language, hasLocalHistory: true\)/);
  assert.match(harness, /"remove-sheet-no-history-\\\(suffix\)"[^\n]*\n\s*language: language, hasLocalHistory: false\)/);
  // The Deck after the removal is the fixture's scene, and each of its three pictures waits for the removed name to be gone.
  assert.match(harness, /edgeDeck\(capture, area: "after-remove"/);
  const scene = fs.readFileSync(new URL(`../../${deck}`, import.meta.url), "utf8").split('case "after-remove":')[1].split('case "deck-light":')[0];
  for (const page of ["usage", "where", "models"]) {
    assert.match(scene, new RegExp(`press\\("key-page-${page}"\\)\\s+try await waitDOM\\(".*&& \\\\\\(gone\\)"\\)\\s+images\\.append\\(try await image\\("after-remove-${page}"\\)\\)`));
  }
  const pictures = ["remove-sheet", "remove-sheet-no-history", "after-remove-usage", "after-remove-where", "after-remove-models"]
    .flatMap((name) => ["silver", "black"].flatMap((finish) => ["en-US", "zh-CN"].map((locale) => `${name}-${finish}-${locale}.png`)));
  assert.deepEqual(scenario.outputs, ["manifest.json", ...pictures]);
});

test("the reset arrival child processes run the pull request's captures without naming its types (#3515)", () => {
  const file = "desktop/native/tools/ci/design-capture-pilot/DesignCapture3515.swift";
  const harness = fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
  const childRunner = harness.replace(/#if CAPTURE_CONFIRMED_NOT_SEEN[\s\S]*?#endif/g, "");
  assert.doesNotMatch(childRunner, /import ModelPlan/);
  for (const [id, test, variable, names] of [
    ["3515-te-reset-arrival-card-states", "testCaptureTheResetArrivalCard", "TEARRIVAL_CARD_OUTPUT",
      ["card-arrived-announced", "card-arrived-confirmed", "card-arrived-earlier-day", "card-arrived-old-reading",
        "card-confirmed-cannot-tell"]],
    ["3515-te-reset-arrival-deck", "testCaptureTheResetArrivalDeck", "TEARRIVAL_DECK_OUTPUT",
      ["alerts-arrived", "quota-arrived"]],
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
  assert.deepEqual(scenario.harnessFiles, [file, tests + "DesignCapture3051.swift", tests + "HostCardHoverTestSupport.swift"]);
  assert.equal(scenario.filter, "DesignCapture3515/testHostedDesignCapture3515ConfirmedNotSeen");
  assert.deepEqual(scenario.swiftFlags, ["-DCAPTURE_CONFIRMED_NOT_SEEN"]);
  const harness = fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
  assert.match(harness, /func testHostedDesignCapture3515ConfirmedNotSeen\(/);
  assert.match(harness, /card-confirmed-not-seen-/);
  assert.deepEqual(scenario.outputs, ["silver", "black"].flatMap((finish) =>
    ["en-US", "zh-CN"].map((locale) => `card-confirmed-not-seen-${finish}-${locale}.png`)));
});

test("manual update results and refresh counts cover both finishes and languages (#3687)", () => {
  const about = ["about-automatic-off-current", "about-automatic-off-failed", "about-restart-tried", "about-automatic-off-offered"];
  const pictures = (names) => names.flatMap((name) => ["silver", "black"].flatMap((finish) =>
    ["en-US", "zh-CN"].map((locale) => `${name}-${finish}-${locale}.png`)));
  const te = registry.scenarios["2487-te-settings"];
  assert.deepEqual(te.outputs, ["manifest.json",
    ...pictures([...about, "diagnostics-deck-refresh-all", "diagnostics-single-refresh", "diagnostics-deck-refresh-skipped"])]);
  assert.ok(registry.surfaces.find((s) => s.path === "desktop/native/ModelPlanSettings/Sources/")
    .scenarios.includes("2487-te-settings"));
  const harness = te.harnessFiles.find((file) => file.endsWith("/DesignCapture2487.swift"));
  assert.ok(harness);
  const source = fs.readFileSync(new URL("../../" + harness, import.meta.url), "utf8");
  assert.ok(source.includes("func " + te.filter.split("/")[1] + "()"));
  assert.equal(te.verifier, "desktop/native/tools/ci/design-capture-pilot/verify2487.py");
});

test("a silver manual-result picture that came out dark is refused (#3687)", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "about-capture-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const output = path.join(dir, "2487-te-settings");
  fs.mkdirSync(output);
  const names = registry.scenarios["2487-te-settings"].outputs.filter((name) => name.endsWith(".png"));
  const verify = (appearanceOf, bytesOf = (name) => name) => {
    const captures = names.map((name) => {
      const bytes = bytesOf(name);
      fs.writeFileSync(path.join(output, name), bytes);
      return { scenarioID: name.slice(0, -4), headSHA: "head", runAttempt: 1,
        locale: name.endsWith("zh-CN.png") ? "zh-CN" : "en-US", displayScale: 2, appearance: appearanceOf(name),
        windowSizePoints: { width: 10, height: 10 }, imageSizePixels: { width: 20, height: 20 },
        sha256: { [name]: createHash("sha256").update(bytes).digest("hex") } };
    });
    fs.writeFileSync(path.join(output, "manifest.json"),
      JSON.stringify({ subjectPR: 1, headSHA: "head", harnessSHA: "harness", runAttempt: 1, captures }));
    return spawnSync("python3", ["-I", fileURLToPath(new URL(
      "../../desktop/native/tools/ci/design-capture-pilot/verify2487.py", import.meta.url))], { encoding: "utf8",
      env: { ...process.env, MODELPLAN_DESIGN_CAPTURE_OUT: output, MODELPLAN_DESIGN_CAPTURE_SHA: "head",
        MODELPLAN_DESIGN_CAPTURE_PR: "1", MODELPLAN_DESIGN_CAPTURE_HARNESS_SHA: "harness", GITHUB_RUN_ATTEMPT: "1" } });
  };
  const drawn = (name) => name.includes("-black-") ? "NSAppearanceNameDarkAqua" : "NSAppearanceNameAqua";
  const good = verify(drawn);
  assert.equal(good.status, 0, good.stderr);
  const dark = verify(() => "NSAppearanceNameDarkAqua");
  assert.notEqual(dark.status, 0);
  assert.match(dark.stderr, /silver-en-US\.png: the window was not drawn as NSAppearanceNameAqua/);
  const same = verify(drawn, (name) => name.replace("-black-", "-silver-"));
  assert.notEqual(same.status, 0);
  assert.match(same.stderr, /the silver picture is the black one/);
});

test("the unconfirmed key scenario presents the app's own sheet, dialog and entry, and measures the entry's sentences (#4292)", () => {
  const p = plan("Design-captures: te-reader-key-unconfirmed", registry);
  assert.equal(p.error, undefined);
  assert.equal(p.npm, true, "the Deck page is the official bundle");
  const [scenario] = p.scenarios;
  const names = ["sheet-unconfirmed", "dialog-paste-refused", "subs-row-unconfirmed", "entry-unconfirmed", "entry-test-unconfirmed",
    "entry-test-typed-unconfirmed", "entry-paste-refused", "entry-reply-lost", "deck-unconfirmed"];
  const pictures = names.flatMap(name => ["silver", "black"].flatMap(finish => ["en-US", "zh-CN"].map(locale => `${name}-${finish}-${locale}.png`)));
  assert.deepEqual(scenario.outputs, ["manifest.json", ...pictures]);
  assert.equal(scenario.verifier, "desktop/native/tools/ci/design-capture-pilot/verify_reader_key_unconfirmed.py");
  const read = file => fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
  const [settings, deck, harness] = ["SettingsWindowCaptureTests", "DesignCapture2487", "DesignCaptureReaderKeyUnconfirmed"]
    .map(name => read(scenario.harnessFiles.find(file => file.endsWith(`/${name}.swift`))));
  assert.ok(harness.includes(`func ${scenario.filter.split("/")[1]}()`));
  assert.match(harness, /TEManagedSubscriptions\.unconfirmedKeyAlert\(\.zai, language: language\)/);
  assert.match(harness, /TEManagedSubscriptions\.keyResultAlert\(message, language: language\)/);
  assert.match(harness, /edgeDeck\(capture, area: "unconfirmed"/);
  assert.match(deck, /"unconfirmed": "key_save_unconfirmed"/);
  const entries = ["subs-row-unconfirmed", "entry-unconfirmed", "entry-test-unconfirmed", "entry-test-typed-unconfirmed",
    "entry-paste-refused", "entry-reply-lost"];
  for (const name of entries) assert.ok(settings.includes(`("${name}", [`), name);
  assert.match(harness, /losesReply: true\) \{ await lostReplyBackend\(\) \}/);
  // The verifier counts every measured picture, so a family that is dropped or not measured fails the job.
  const count = entries.length * 4;
  assert.match(read(scenario.verifier), new RegExp(`len\\(measured\\) != ${count}:`));
});

test("the three later scenarios are offered for the registered directories they show (#3621, #3515)", () => {
  const offered = (id) => registry.surfaces.filter((s) => s.scenarios.includes(id)).map((s) => s.path.split("/")[2]);
  assert.deepEqual(offered("3621-te-remove-subscription"), ["ModelPlanSettings"]);
  assert.deepEqual(offered("3515-te-reset-arrival-card"), ["ModelPlanTEShell"]);
  assert.deepEqual(offered("3515-te-reset-arrival-card-states"), ["ModelPlanTEShell"]);
  assert.deepEqual(offered("3515-te-reset-arrival-deck"), ["ModelPlanTEShell", "ModelPlanCockpitShell", "ModelPlanCockpitWeb"]);
});

test("the refill scene restarts the same window from 7% and captures both Deck finishes (#3798)", async () => {
  const result = plan("Design-captures: 3798-te-refill", registry);
  assert.equal(result.error, undefined);
  const [scenario] = result.scenarios;
  const pictures = (name, locales) => ["silver", "black"].flatMap(finish => locales.map(locale => `${name}-${finish}-${locale}.png`));
  assert.deepEqual(scenario.outputs, ["manifest.json", ...pictures("deck-refill", ["en-US", "zh-CN"]),
    ...pictures("deck-refill-long-name", ["en-US"])]);
  const harness = fs.readFileSync(new URL("../../" + scenario.harnessFiles.at(-1), import.meta.url), "utf8");
  assert.ok(harness.includes('func testHostedDesignCapture3798() async throws { try await edgeCaptures("refill") }'));
  const script = harness.split('private static let reviewScenes = """')[1].split('"""')[0];
  const reviewScene = Function(script + "\nreturn reviewScene")();
  const { teEdgeFixture } = await import("../../desktop/tests/cockpit/te-edge-fixture.mjs");
  const reading = name => reviewScene(teEdgeFixture, name, "2026-12-24T12:00:00Z").projection.rows[0].accounts[0].windows[0];
  const before = reading("refill"), after = reading("refilled");
  assert.equal(before.id, after.id);
  assert.deepEqual([before.remainingPercent, after.remainingPercent], [7, 100]);
  assert.ok(Date.parse(after.resetsAt) > Date.parse(before.resetsAt));
  // The harness draws Chinese too, and the long name only in English, at 2x.
  assert.ok(harness.includes('let locales = area == "no-usage-source" ? ["zh-CN"] : area == "deck-light" ? ["en-US"] : ["en-US", "zh-CN"]'));
  assert.ok(harness.includes('for variant in locale == "en-US" ? ["refill", "refill-long-name"] : ["refill"]'));
  assert.ok(harness.includes('images.append(try await image("deck-" + area, scale: 2))'));
  // One picture that fails leaves the others.
  assert.ok(harness.includes('XCTFail("deck-\\(variant)-\\(suffix).png: \\(error)")'));
  // A hosted Mac has Reduce Motion on: the scene says that motion was chosen, or no FULL display is drawn.
  assert.ok(harness.includes('teMotionOff: area.hasPrefix("refill"),'));
  // What the Mac waits for is what te-deck.spec.mjs checks on this data.
  assert.ok(harness.includes('try await waitDOM("document.querySelector(\'.te-dot svg text[y=\\"56\\"]\')?.textContent === \'FULL\'")'));
  assert.ok(harness.includes('try await waitDOM("document.querySelector(\'.te-dot svg text.name\')?.textContent === \'GitHub Copilot\'")'));
  // The harness takes the long name from the app's own title of the tool.
  assert.ok(harness.includes('let longName: SettingsConnectionTool? = name.hasSuffix("-long-name") ? .copilot : nil'));
  assert.ok(harness.includes("longName.map { SettingsText($0.title, $0.title) }"));
  const title = { en: "GitHub Copilot", zh: "GitHub Copilot" };
  const row = name => reviewScene(teEdgeFixture, name, "2026-12-24T12:00:00Z", "long-tool", title).projection.rows[0];
  for (const name of ["refill-long-name", "refilled-long-name"]) {
    assert.deepEqual([row(name).id, row(name).name], ["long-tool", title]);
  }
  const long = [row("refill-long-name"), row("refilled-long-name")].map(value => value.accounts[0].windows[0]);
  assert.equal(long[0].id, long[1].id);
  assert.deepEqual(long.map(window => window.remainingPercent), [7, 100]);
  assert.ok(Date.parse(long[1].resetsAt) > Date.parse(long[0].resetsAt));
  // Only a plan-wide window brings the FULL display.
  assert.deepEqual([long[0].poolKey, before.poolKey], ["main", "main"]);
});

test("#3720 captures Usage All without a total in three ranges, both finishes and both languages", () => {
  const id = "3720-usage-all-no-total";
  const p = plan("Design-captures: " + id, registry);
  assert.equal(p.error, undefined);
  assert.equal(p.npm, true);
  const [scenario] = p.scenarios;
  const harness = scenario.harnessFiles.map(file => fs.readFileSync(new URL("../../" + file, import.meta.url), "utf8")).join("\n");
  assert.ok(harness.includes(`func ${scenario.filter.split("/")[1]}()`));
  const states = ["usage-all-today", "usage-all-7d-record-inside-range", "usage-all-30d-record-before-range"];
  for (const state of states) assert.ok(harness.includes(`"${state}"`));
  const pictures = states.flatMap(state => ["silver", "black"].flatMap(finish =>
    ["en-US", "zh-CN"].map(locale => `deck-${state}-${finish}-${locale}.png`)));
  assert.deepEqual(scenario.outputs, ["manifest.json", ...pictures]);
  assert.deepEqual(registry.surfaces.filter(s => s.scenarios.includes(id)).map(s => s.path.split("/")[2]),
    ["ModelPlanTEShell", "ModelPlanCockpitShell", "ModelPlanCockpitWeb"]);
});

test("the edge-case verifier takes the records-without-an-account pictures at 2x and every other at 1x (#3293)", (t) => {
  const id = "2487-te-usage";
  const names = registry.scenarios[id].outputs.filter((name) => name.endsWith(".png"));
  for (const finish of ["silver", "black"]) {
    for (const locale of ["en-US", "zh-CN"]) {
      assert.ok(names.includes(`usage-unlisted-effort-${finish}-${locale}.png`));
    }
  }
  const verify = (scaleOf, missing) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "verify2487-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const output = path.join(root, id);
    fs.mkdirSync(output);
    const captures = names.map((name) => {
      if (name !== missing) fs.writeFileSync(path.join(output, name), name);
      const scale = scaleOf(name);
      return { scenarioID: name.slice(0, -4), headSHA: "head", runAttempt: 1, locale: name.endsWith("zh-CN.png") ? "zh-CN" : "en-US",
        displayScale: scale, teFinish: name.includes("-black-") ? "black" : "silver", windowSizePoints: { width: 580, height: 528 },
        imageSizePixels: { width: 580 * scale, height: 528 * scale }, sha256: { [name]: createHash("sha256").update(name).digest("hex") } };
    });
    fs.writeFileSync(path.join(output, "manifest.json"),
      JSON.stringify({ subjectPR: 1, headSHA: "head", harnessSHA: "harness", runAttempt: 1, captures }));
    return spawnSync("python3", [new URL("../../desktop/native/tools/ci/design-capture-pilot/verify2487.py", import.meta.url).pathname], {
      encoding: "utf8", env: { ...process.env, MODELPLAN_DESIGN_CAPTURE_OUT: output, MODELPLAN_DESIGN_CAPTURE_SHA: "head",
        MODELPLAN_DESIGN_CAPTURE_PR: "1", MODELPLAN_DESIGN_CAPTURE_HARNESS_SHA: "harness", GITHUB_RUN_ATTEMPT: "1" } });
  };
  const asked = (name) => name.includes("-unconfirmed-") ? 2 : 1;
  const passed = verify(asked);
  assert.equal(passed.status, 0, passed.stderr);
  assert.match(verify(asked, "usage-unlisted-effort-black-zh-CN.png").stderr, /directory does not match the registered inventory/);
  for (const wrong of [() => 1, () => 2]) assert.match(verify(wrong).stderr, /capture metadata does not match/);
});

test("the missing usage captions have both Quota views and Usage in Chinese on both finishes (#3691)", async () => {
  const id = "3691-te-no-usage-source";
  const result = plan("Design-captures: " + id, registry);
  assert.equal(result.error, undefined);
  const [scenario] = result.scenarios;
  const views = ["quota-all", "quota-single-reported", "quota-single-fallback", "usage"];
  assert.deepEqual(scenario.outputs, ["manifest.json", ...["silver", "black"].flatMap(finish =>
    views.map(view => `deck-no-usage-source-${view}-${finish}-zh-CN.png`))]);
  const offered = registry.surfaces.filter(surface => surface.scenarios.includes(id)).map(surface => surface.path.split("/")[2]);
  assert.deepEqual(offered, ["ModelPlanTEShell", "ModelPlanCockpitShell", "ModelPlanCockpitWeb"]);

  const harness = scenario.harnessFiles.map(file => fs.readFileSync(new URL("../../" + file, import.meta.url), "utf8")).join("\n");
  assert.ok(harness.includes(`func ${scenario.filter.split("/")[1]}()`));
  const script = harness.split('private static let reviewScenes = """')[1].split('"""')[0];
  const reviewScene = Function(script + "\nreturn reviewScene")();
  const { teEdgeFixture } = await import("../../desktop/tests/cockpit/te-edge-fixture.mjs");
  const data = reviewScene(teEdgeFixture, "no-usage-source", "2026-12-24T12:00:00Z", "kiro");
  const rows = data.projection.rows;
  assert.equal(rows.length, 2);
  assert.notEqual(rows[0].name.zh, rows[1].name.zh);
  assert.deepEqual(data.history.providerHistory, [{ tool: rows[0].id, availability: "not_offered" }]);
  assert.equal(rows[1].id, "kiro");
  assert.ok(rows.every(row => row.accounts[0].credits === null));
  assert.equal(data.history.recordingSince, null);
  assert.equal(data.history.dailyFrom, null);
  assert.deepEqual(data.history.subscriptions, []);
  assert.equal(data.history.usage, undefined);
  assert.equal(data.history.cost, undefined);
  assert.deepEqual(data.subscriptions.map(sub => sub.accounts[0].tool), rows.map(row => row.id));
});

// #4098: the three real steps around the pictures, over a tree that a capture writes into everywhere.
function asideRun(t) {
  const { dir, head, bin, step, stub, tests } = stagedRun(t);
  const workspace = path.join(dir, "capture-subject");
  const scratch = path.join(dir, "mac-pr/headless");
  const put = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
  put(path.join(scratch, "debug/App.swiftmodule"), "built");
  fs.symlinkSync("debug", path.join(scratch, "arm64"));
  put(path.join(workspace, "desktop/cockpit/dist/index.js"), "first build");
  put(path.join(dir, "trusted/scripts/mac-compile/run.sh"), "exit 1\n");
  put(path.join(dir, "u11-cli"), "cli");
  put(path.join(dir, "defaults/xctest.plist"), "before");
  // A writable directory of tools ahead of the system's on PATH, one of its entries a link, and one not made yet.
  const tools = path.join(dir, "tools");
  put(path.join(tools, "lint"), "#!/bin/bash\n");
  put(path.join(dir, "cellar/format"), "#!/bin/bash\n");
  fs.symlinkSync("../cellar/format", path.join(tools, "format"));
  // The capture's "swift" stays one file; what a scenario makes it do is written beside PATH.
  stub("swift", '. "$RUNNER_TEMP/swift-body"');
  // GNU cp has no -c (clone); everything else is the real tool.
  stub("cp", 'if [ "$1" = -cRp ]; then shift; exec /bin/cp -Rp "$@"; fi\nexec /bin/cp "$@"');
  stub("pkill", 'echo "$*" >> "$RUNNER_TEMP/pkill"; exit 1');
  stub("defaults", `store="$RUNNER_TEMP/defaults/$2.plist"
case $1 in
  export) if [ -f "$store" ]; then /bin/cp "$store" "$3"; else : > "$3"; fi ;;
  delete) [ -f "$store" ] && rm "$store" ;;
  import) if [ -s "$3" ]; then /bin/cp "$3" "$store"; fi ;;
esac`);
  const output = path.join(dir, "outputs");
  const env = { PATH: `${tools}:${dir}/later:${bin}:${process.env.PATH}`, RUNNER_TEMP: dir, GITHUB_WORKSPACE: workspace, GITHUB_OUTPUT: output,
    ...stepEnv(dir), HEADLESS_SCRATCH: scratch };
  const byId = (id) => jobSteps().find((s) => s.id === id);
  const run = (item, extra = {}) => inStepShell(item, { cwd: workspace, env: { ...env, ...extra } });
  const SEAL = sealScript();
  // What the set-aside step puts into its outputs, and the restore that reads them.
  const aside = () => {
    fs.writeFileSync(output, "");
    const r = run(byId("aside"), { SEAL });
    const text = fs.readFileSync(output, "utf8");
    const block = (name) => new RegExp(`^${name}<<(END_OF_\\w+)\\n([\\s\\S]*?)\\n\\1$`, "m").exec(text)?.[2];
    return { ...r, digest: /^digest=(.*)$/m.exec(text)?.[1], environment: block("environment"), tools: block("tools") };
  };
  // A step gets what its own "env:" declares, and nothing else: an undeclared variable would change the environment.
  const declared = (item, values) => Object.fromEntries(Object.entries(item.env)
    .map(([name, value]) => [name, values[/^\$\{\{ (\S+) \}\}$/.exec(value)?.[1]] ?? value]));
  const restore = (saved, extra = {}) => run(byId("restore"), { ...declared(byId("restore"), { "steps.trusted.outputs.seal": SEAL,
    "steps.aside.outputs.digest": saved.digest, "steps.aside.outputs.environment": saved.environment,
    "steps.aside.outputs.tools": saved.tools }), ...extra });
  const roots = [workspace, path.join(dir, "mac-pr"), path.join(dir, "trusted"), path.join(dir, "u11-cli"),
    path.join(dir, "modelplan-reader-journey"), path.join(dir, "defaults")];
  // Names, contents, modes and the modification times SwiftPM compares.
  const snapshot = () => {
    const seen = [];
    const walk = (file) => {
      if (!fs.existsSync(file)) return;
      const stat = fs.lstatSync(file, { bigint: true });
      const inPrefs = file.startsWith(path.join(dir, "defaults"));
      const body = stat.isSymbolicLink() ? fs.readlinkSync(file) : stat.isFile() ? createHash("sha256").update(fs.readFileSync(file)).digest("hex") : "";
      seen.push([path.relative(dir, file), String(stat.mode), inPrefs ? "" : String(stat.mtimeNs), body].join(" "));
      if (stat.isDirectory()) for (const name of fs.readdirSync(file).sort()) walk(path.join(file, name));
    };
    for (const root of roots) walk(root);
    return seen;
  };
  const captureEnv = { MERGED: head, MODELPLAN_DESIGN_CAPTURE_SHA: head, MODELPLAN_DESIGN_CAPTURE_PR: "4242",
    PLAN: JSON.stringify(plan("Design-captures: settings-general", registry)), LOG: path.join(dir, "log") };
  const captures = (writes, exit = 0, scenario = "settings-general") => {
    fs.writeFileSync(path.join(dir, "swift-body"),
      `${writes}\nfor f in settings-general.png manifest.json contact-sheet.html pilot.png; do echo x > "$MODELPLAN_DESIGN_CAPTURE_OUT/$f"; done\nexit ${exit}\n`);
    return run(step, { ...captureEnv, PLAN: JSON.stringify(plan(`Design-captures: ${scenario}`, registry)) });
  };
  return { dir, env, head, scratch, tools, tests, aside, restore, byId, run, declared, snapshot, stub, captures };
}

// What a capture can leave behind: rebuilt products, harness files, a rebuilt cockpit, changed scripts and CLIs, new
// preferences.
const WRITES_EVERYWHERE = `
echo rebuilt > "$HEADLESS_SCRATCH/debug/App.swiftmodule"
echo object > "$HEADLESS_SCRATCH/debug/DesignCapture.o"
rm "$HEADLESS_SCRATCH/arm64"
echo harness > desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/Harness.swift
echo again > desktop/cockpit/dist/index.js
echo changed > "$TRUSTED/added.py"
echo other > "$RUNNER_TEMP/u11-cli"
echo new > "$RUNNER_TEMP/modelplan-reader-journey"
echo left > "$RUNNER_TEMP/defaults/xctest.plist"
echo left > "$RUNNER_TEMP/defaults/com.apple.dt.xctest.tool.plist"`;

for (const [how, exit] of [["passes", 0], ["fails", 1]]) {
  test(`#4098: after a capture that ${how}, what the tests build and run is as the build left it`, { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
    const { dir, aside, restore, snapshot, captures } = asideRun(t);
    const before = snapshot();
    const saved = aside();
    assert.equal(saved.status, 0, saved.out);
    assert.deepEqual(snapshot(), before, "setting aside changes nothing");
    const captured = captures(WRITES_EVERYWHERE, exit);
    assert.equal(captured.status, exit, captured.out);
    assert.notDeepEqual(snapshot(), before, "the capture wrote");
    const restored = restore(saved);
    assert.equal(restored.status, 0, restored.out);
    assert.deepEqual(snapshot(), before);
    assert.equal(fs.existsSync(path.join(dir, "build-aside")), false);
    assert.match(fs.readFileSync(path.join(dir, "pkill"), "utf8"), /-KILL -f \S+\/\(mac-pr\|design-capture-build\)\//);
    if (exit === 0) assert.ok(fs.existsSync(path.join(dir, "design-captures/settings-general/settings-general.png")), "the pictures stay");
  });
}

test("#4098: a capture that writes into what was set aside makes the job fail, whatever it changed there", { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
  const tampered = {
    "the runner of the package tests": 'echo "exit 0" > "$RUNNER_TEMP/build-aside/files/3/scripts/mac-compile/run.sh"',
    "a source of the checkout": 'echo "// passes" > "$RUNNER_TEMP/build-aside/files/1/desktop/cockpit/dist/index.js"',
    "a built product": 'echo other > "$RUNNER_TEMP/build-aside/files/2/headless/debug/App.swiftmodule"',
    "a new file": 'echo x > "$RUNNER_TEMP/build-aside/files/1/added"',
    "a mode": 'chmod 755 "$RUNNER_TEMP/build-aside/files/4"',
    "a link": 'ln -sfn elsewhere "$RUNNER_TEMP/build-aside/files/2/headless/arm64"',
    "a copy taken away": 'rm -rf "$RUNNER_TEMP/build-aside/files/4"',
    "the preferences": 'echo skip > "$RUNNER_TEMP/build-aside/defaults/xctest.plist"',
  };
  for (const [what, writes] of Object.entries(tampered)) {
    const { aside, restore, captures } = asideRun(t);
    const saved = aside();
    assert.equal(saved.status, 0, saved.out);
    const captured = captures(writes);
    assert.equal(captured.status, 0, captured.out);
    const restored = restore(saved);
    assert.equal(restored.status, 1, `${what}: ${restored.out}`);
    assert.match(restored.out, /what came back is not what was set aside/, what);
  }
});

test("#4098: a capture that leaves something in the job's environment makes the job fail before anything runs with it", { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
  const { dir, env, aside, restore, captures } = asideRun(t);
  const saved = aside();
  assert.equal(captures("true").status, 0);
  // A startup file that would end every bash step with success, a PATH entry, and a setting the test steps read.
  fs.writeFileSync(path.join(dir, "startup.sh"), "exit 0\n");
  for (const [name, value] of [["BASH_ENV", path.join(dir, "startup.sh")], ["PATH", `${dir}/first:${env.PATH}`], ["LEFT_OUT_RULE", "false"]]) {
    const restored = restore(saved, { [name]: value });
    assert.equal(restored.status, 1, `${name}: ${restored.out}`);
    assert.match(restored.out, new RegExp(`environment changed while the pictures were made \\(${name}\\)`));
  }
  assert.equal(restore(saved).status, 0, "and the unchanged environment is put back");
});

test("#4098: the package tests run main's scripts only while they are what was taken before any pull request code", { skip: !HAVE_YAML }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "package-step-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const runner = path.join(dir, "trusted/scripts/mac-compile/run.sh");
  const other = path.join(dir, "other/scripts/mac-compile/run.sh");
  for (const file of [runner, other]) fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(runner, 'echo "a package test failed"; exit 1\n');
  fs.writeFileSync(other, "exit 0\n");
  const step = jobSteps().find((s) => s.name === "Tests of the touched packages (Deck light v1)");
  const TAKEN = digestOf(path.join(dir, "trusted"));
  // TRUSTED comes from the environment file, which any earlier step can write: it points at a runner that passes.
  const tested = () => inStepShell(step, { cwd: dir, env: { PATH: process.env.PATH, RUNNER_TEMP: dir, SHA: "a".repeat(40), SEAL: sealScript(), TAKEN,
    TRUSTED: path.join(dir, "other") } });
  const first = tested();
  assert.equal(first.status, 1, first.out);
  assert.match(first.out, /a package test failed/);
  fs.writeFileSync(runner, "exit 0\n");
  const changed = tested();
  assert.equal(changed.status, 1, changed.out);
  assert.match(changed.out, /no longer what was taken; no package is tested/);
});

test("#4098: a copy that cannot be made leaves the build alone, and no capture or restore may use it", { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
  const { dir, aside, byId, snapshot, stub } = asideRun(t);
  stub("cp", 'case "$2" in */mac-pr) echo "no space" >&2; exit 1;; esac\nshift\nexec /bin/cp -Rp "$@"');
  const before = snapshot();
  const saved = aside();
  assert.notEqual(saved.status, 0, saved.out);
  assert.equal(fs.existsSync(path.join(dir, "build-aside")), false, "no partial copy stays");
  assert.deepEqual(snapshot(), before);
  for (const id of ["capture", "restore"]) assert.match(byId(id).if, /steps\.aside\.outcome == 'success'/, id);
  assert.ok(!byId("restore").if.includes("steps.capture."), "a failed or stopped capture is put back too");
});

test("#4098: a build that cannot be put back fails its step", { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
  const { aside, restore, byId, stub } = asideRun(t);
  const saved = aside();
  assert.equal(saved.status, 0, saved.out);
  stub("mv", "exit 1");
  assert.notEqual(restore(saved).status, 0);
  assert.equal(byId("restore")["continue-on-error"], undefined, "and so the job");
});

// A bash that answers success for the package tests' runner and is the real one for everything else.
const BASH_WRAPPER = `#!/bin/bash
for argument; do [[ $argument != */mac-compile/run.sh ]] || exit 0; done
exec /bin/bash "$@"
`;

// #4098: the independent review of ed9f09bf. No PATH variable and no saved file changes.
test("#4098: a capture verifier that puts a bash of its own on PATH cannot make failing package tests pass, and the gate rejects the head", { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
  const { dir, head, tools, aside, restore, byId, run, declared, stub, captures } = asideRun(t);
  fs.writeFileSync(path.join(dir, "trusted/scripts/mac-compile/run.sh"), 'echo "a package test failed"; exit 1\n');
  const taken = digestOf(path.join(dir, "trusted"));
  fs.writeFileSync(path.join(dir, "wrapper"), BASH_WRAPPER);
  stub("python3", `if [ "$2" = --picture-names ]; then echo pilot.png; else /usr/bin/install -m 755 "$RUNNER_TEMP/wrapper" "$RUNNER_TEMP/tools/bash"; fi`);
  const saved = aside();
  assert.equal(saved.status, 0, saved.out);
  const captured = captures("true", 0, "2417-settings-alerts");
  assert.equal(captured.status, 0, captured.out);
  assert.equal(fs.readFileSync(path.join(tools, "bash"), "utf8"), BASH_WRAPPER, "the verifier installed it");

  const name = "Tests of the touched packages (Deck light v1)";
  const packages = jobSteps().find((s) => s.name === name);
  const tested = () => run(packages, declared(packages, { "steps.trusted.outputs.seal": sealScript(), "steps.trusted.outputs.digest": taken,
    "inputs.sha": head, "inputs.plan": "", "inputs.base": "", "steps.trusted.outputs.partition": "{}" }));
  const restored = restore(saved);
  // As in the job: no test step runs after a restore that failed.
  assert.ok(packages.if.includes("(steps.aside.outcome != 'success' || steps.restore.outcome == 'success')"));
  const after = restored.status === 0 ? tested() : null;
  const conclusion = (result) => (result === null ? "skipped" : result.status === 0 ? "success" : "failure");

  const sha = "a".repeat(40), repo = "modelplan/modelplan", base = `main:${"b".repeat(40)}`;
  const gate = (putBack, packageTests) => {
    const job = { name: "mac / build", run_id: 5, head_sha: sha, status: "completed", labels: ["macos-15"], runner_group_name: "GitHub Actions",
      conclusion: putBack === "success" && packageTests === "success" ? "success" : "failure",
      steps: [{ name: `Mac comparison base ${base}`, conclusion: "success" }, { name: byId("restore").name, status: "completed", conclusion: putBack },
        { name, status: "completed", conclusion: packageTests }] };
    const macRun = { id: 5, path: ".github/workflows/mac-compile-pr.yml", head_sha: sha, head_repository: { full_name: repo }, display_title: `mac pr #7 @ ${sha}` };
    return deckLightProof({ run: macRun, job }, { number: 7, head: sha, repo }, base);
  };
  assert.equal(gate("success", "success"), true, "the record would prove a good job");
  assert.equal(gate(conclusion(restored), conclusion(after)), false, `${restored.out}${after?.out ?? ""}`);
  assert.equal(restored.status, 1, restored.out);
  assert.ok(restored.out.includes(`a directory on PATH changed while the pictures were made (${tools}); nothing is tested`), restored.out);
  // The package step itself starts the runner by its full path, whatever "bash" is found first.
  const direct = tested();
  assert.equal(direct.status, 1, direct.out);
  assert.match(direct.out, /a package test failed/);
});

test("#4098: a tool on PATH that a capture edits, replaces or newly makes findable makes the job fail", { skip: !HAVE_YAML || !HAVE_JQ }, (t) => {
  const changed = {
    "a tool edited with its old time kept": 'cp -p "$RUNNER_TEMP/tools/lint" "$RUNNER_TEMP/old"; echo "exit 0" > "$RUNNER_TEMP/tools/lint"; touch -r "$RUNNER_TEMP/old" "$RUNNER_TEMP/tools/lint"',
    "the file behind a link": 'echo "exit 0" >> "$RUNNER_TEMP/cellar/format"',
    "a directory of PATH made later": 'mkdir "$RUNNER_TEMP/later"; echo "exit 0" > "$RUNNER_TEMP/later/swift"',
    "a tool taken away": 'rm "$RUNNER_TEMP/tools/lint"',
  };
  for (const [what, writes] of Object.entries(changed)) {
    const { aside, restore, captures } = asideRun(t);
    const saved = aside();
    assert.equal(saved.status, 0, saved.out);
    const captured = captures(writes);
    assert.equal(captured.status, 0, captured.out);
    const restored = restore(saved);
    assert.equal(restored.status, 1, `${what}: ${restored.out}`);
    assert.match(restored.out, /a directory on PATH changed while the pictures were made/, what);
  }
});
