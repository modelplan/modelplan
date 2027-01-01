// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import test from "node:test";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { readCaptures } from "../design-captures-plan.mjs";

const registry = readCaptures();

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
