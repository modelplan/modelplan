// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { parseDeclaration, plan, readCaptures, registryProblems, SCENE_DIR } from "../design-captures-plan.mjs";
import { LIST_FILTER, sharedHarness, harnessText } from "./design-captures-helpers.mjs";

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
  fs.copyFileSync(path.join(dir, registry.default + ".json"), path.join(dir, "z-copy.json"));
  assert.throws(() => readCaptures(dir), new RegExp(`duplicate scene ${registry.default}`));
});

test("a scene naming an unknown surface is refused", t => {
  const dir = scratchScenes(t);
  const scene = { ...registry.scenarios[registry.default], id: "new", surfaces: ["desktop/native/Unknown/Sources/"] };
  fs.writeFileSync(path.join(dir, "new.json"), JSON.stringify(scene));
  assert.throws(() => readCaptures(dir), /unknown surface desktop\/native\/Unknown\/Sources\//);
});

test("a file whose name differs from its scene is refused", t => {
  const dir = scratchScenes(t);
  fs.renameSync(path.join(dir, registry.default + ".json"), path.join(dir, "wrong.json"));
  assert.throws(() => readCaptures(dir), new RegExp(`wrong.json: expected ${registry.default}.json`));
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
  const surface = registry.surfaces.find(s => s.scenarios.some(id => registry.scenarios[id].filter === LIST_FILTER));
  const template = registry.scenarios[surface.scenarios.find(id => registry.scenarios[id].filter === LIST_FILTER)];
  // One area of each kind (docs/design-captures.md): a list of Deck states, and steps in a file of its own.
  const own = "DesignCaptureNewRight.swift";
  const added = {
    "new-left": { scene: { states: ["deck"] } },
    "new-right": { file: own, scene: { filter: "G1SettingsJourneys/testHostedDesignCaptureNewRight", states: undefined,
      harnessFiles: [...template.harnessFiles, path.posix.join(path.posix.dirname(sharedHarness), own)] } },
  };
  for (const [id, { scene, file }] of Object.entries(added)) {
    git("switch", "-qc", id, base);
    fs.writeFileSync(path.join(dir, id + ".json"), JSON.stringify({ ...template, ...scene, id, surfaces: [surface.path] }));
    if (file) fs.writeFileSync(path.join(dir, file), "extension G1SettingsJourneys {}\n");
    git("add", ".");
    git("commit", "-qm", id);
  }
  const tree = git("merge-tree", "--write-tree", "new-left", "new-right");
  git("read-tree", "--reset", "-u", tree);
  const merged = readCaptures(dir);
  const offered = merged.surfaces.find(s => s.path === surface.path).scenarios;
  assert.ok(offered.includes("new-left") && offered.includes("new-right"));
  assert.deepEqual(plan("Design-captures: new-left, new-right", merged).scenarios.map(s => s.id), ["new-left", "new-right"]);
  assert.deepEqual(merged.scenarios["new-left"].states, ["deck"]);
  assert.ok(fs.existsSync(path.join(dir, own)));
});

// Count physical lines, including nested functions, but ignore braces in comments and Swift strings.
function longCaptureFunctions(source) {
  const stack = [];
  const long = [];
  let line = 1;
  let pending;
  const tokens = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|(#*)"""[\s\S]*?"""\1|(#*)"(?:\\.|[^"\\\n])*"\2|\bfunc(?:\s|\/\*[\s\S]*?\*\/)+(\w+)|[{}]|\n/g;
  for (const [token, , , name] of source.matchAll(tokens)) {
    if (name) pending = { name, line };
    if (token === "{") {
      stack.push(pending);
      pending = undefined;
    }
    if (token === "}") {
      const fn = stack.pop();
      if (fn && line - fn.line + 1 > 250) long.push([fn.name, line - fn.line + 1]);
    }
    line += token.split("\n").length - 1;
  }
  return long;
}

test("capture harness functions stay within 250 lines", () => {
  const files = new Set(Object.values(registry.scenarios).flatMap(scene => scene.harnessFiles));
  const pilot = path.dirname(sharedHarness);
  for (const name of fs.readdirSync(new URL("../../" + pilot, import.meta.url))) {
    if (name.endsWith(".swift")) files.add(path.join(pilot, name));
  }
  const longer = {};
  for (const file of files) {
    const source = fs.readFileSync(new URL("../../" + file, import.meta.url), "utf8");
    for (const [name, length] of longCaptureFunctions(source)) longer[file + ":" + name] = length;
  }
  // Existing exceptions may shrink or disappear. New functions get no allowance.
  const limits = {};
  for (const [name, length] of Object.entries(longer)) {
    assert.ok(length <= limits[name], name + " spans " + length + " lines");
  }
});

test("the capture length guard counts nested functions and ignores braces in strings and comments", () => {
  const source = n => ['func outer() {', '  @MainActor func nested() async {', '    let text = "}"',
    '    // }', '    /* } */', '    let js = """', '    }', '    """', ...Array(n - 8).fill(""), '  }', '}'].join("\n");
  assert.deepEqual(longCaptureFunctions(source(248)), []);
  assert.deepEqual(longCaptureFunctions(source(251)), [["nested", 251], ["outer", 253]]);
});

test("a scene that only names Deck states names states the capture file draws, and every language of its pictures (#4286)", () => {
  const text = fs.readFileSync(new URL("../../" + sharedHarness, import.meta.url), "utf8");
  // "alerts" is what the switch draws by default; a state of records that match no account has one case for all.
  const drawn = state => state === "alerts" || state.startsWith("mcp-") && text.includes('name.hasPrefix("mcp-")')
    || state.includes("-unconfirmed-") && text.includes('name.contains("-unconfirmed-")')
    || new RegExp(`\\bcase\\s+(?:"[^"\\n]*"\\s*,\\s*)*"${state}"\\s*[,:]`).test(text);
  let listed = false;
  for (const [id, scene] of Object.entries(registry.scenarios)) {
    if (scene.filter !== LIST_FILTER) {
      assert.equal(scene.states, undefined, `${id}: only ${LIST_FILTER} reads states`);
      continue;
    }
    listed = true;
    assert.ok(scene.harnessFiles.includes(sharedHarness), id);
    assert.ok(scene.states?.length, id);
    for (const state of scene.states) assert.ok(drawn(state), `${id}: no case draws ${state}`);
    const locales = scene.locales ?? ["en-US", "zh-CN"];
    assert.deepEqual([...new Set(scene.outputs.filter(name => name.endsWith(".png"))
      .map(name => /-(silver|black)-(en-US|zh-CN)\.png$/.exec(name).slice(1).join("-")))].sort(),
    ["silver", "black"].flatMap(finish => locales.map(locale => `${finish}-${locale}`)).sort(), id);
  }
  assert.ok(listed, "no scene names its states: delete this test with the generic one");
});

test("the checked-in registry is well formed and names the existing harness files", () => {
  assert.deepEqual(registryProblems(registry), []);
  const root = new URL("../../", import.meta.url);
  for (const s of Object.values(registry.scenarios)) {
    for (const p of [...s.harnessFiles, ...(s.verifier ? [s.verifier] : [])]) assert.ok(fs.existsSync(new URL(p, root)), p);
  }
});

test("every scene copies a file that declares the test its filter names (#4286)", () => {
  for (const [id, scene] of Object.entries(registry.scenarios)) {
    const [type, method] = scene.filter.split("/"), text = harnessText(scene);
    assert.match(text, new RegExp(`func ${method}\\(`), id);
    assert.match(text, new RegExp(`\\b(?:class|extension|struct) ${type}\\b`), id);
  }
});

test("registry validation rejects unsafe or malformed entries", () => {
  const entry = registry.scenarios[registry.default];
  const make = (patch) => ({ default: "x", scenarios: { x: { ...entry, ...patch } } });
  assert.deepEqual(registryProblems(make({})), []);
  for (const patch of [{ filter: "a b" }, { harnessFiles: ["../x.swift"] }, { harnessFiles: ["README.md"] },
    { swiftFlags: ["-Xevil"] }, { npmBuild: "yes" }, { outputs: ["a/b"] }, { outputs: [] }, { verifier: "/bin/sh" }]) {
    assert.notDeepEqual(registryProblems(make(patch)), [], JSON.stringify(patch));
  }
  assert.notDeepEqual(registryProblems({ default: "nope", scenarios: {} }), []);
});

test("registered surfaces are directories that exist and name registered scenarios", () => {
  assert.ok(registry.surfaces.length);
  for (const s of registry.surfaces) assert.ok(fs.statSync(new URL(`../../${s.path}`, import.meta.url)).isDirectory(), s.path);
  for (const bad of [{ path: "a", scenarios: [registry.default] }, { path: "../a/", scenarios: [registry.default] }, { path: "a/", scenarios: [] }, { path: "a/", scenarios: ["nope"] }]) {
    assert.notDeepEqual(registryProblems({ ...registry, surfaces: [bad] }), [], JSON.stringify(bad));
  }
});

test("a registry entry cannot name another scenario's id", () => {
  const own = structuredClone(registry);
  own.scenarios[own.default].id = "../elsewhere";
  assert.equal(plan("", own).scenarios[0].id, own.default);
});

test("the shared plan test contains no registered scene names", () => {
  const source = fs.readFileSync(new URL(import.meta.url), "utf8");
  const words = new Set(source.toLowerCase().match(/[a-z0-9]+(?:-[a-z0-9]+)*/g));
  for (const id of Object.keys(registry.scenarios)) {
    assert.ok(!words.has(id), `Move the check for ${id} to its own capture test file`);
  }
});
