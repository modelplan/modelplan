// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { readCaptures } from "../design-captures-plan.mjs";
import { harnessText } from "./design-captures-helpers.mjs";

const registry = readCaptures();

test("manual update results and refresh counts cover both finishes and languages (#3687)", () => {
  const general = ["general-automatic-off-current", "general-automatic-off-failed", "general-restart-tried", "general-automatic-off-offered"];
  const pictures = (names) => names.flatMap((name) => ["silver", "black"].flatMap((finish) =>
    ["en-US", "zh-CN"].map((locale) => `${name}-${finish}-${locale}.png`)));
  const te = registry.scenarios["2487-te-settings"];
  assert.deepEqual(te.outputs, ["manifest.json",
    ...pictures([...general, "diagnostics-deck-refresh-all", "diagnostics-single-refresh", "diagnostics-deck-refresh-skipped"])]);
  assert.ok(registry.surfaces.find((s) => s.path === "desktop/native/ModelPlanSettings/Sources/")
    .scenarios.includes("2487-te-settings"));
  assert.ok(harnessText(te).includes("func " + te.filter.split("/")[1] + "()"));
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
