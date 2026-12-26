// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";

const root = new URL("../..", import.meta.url);
const directory = "desktop/native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration";

// #3300: keep each ceiling equal to the file's line count. A reduction must stick.
const ceilings = {
  "StaticDockPreviewHost.swift": 3882,
  "EngineDockMenuApplication.swift": 2803,
};

function lineCount(text) {
  return text.split("\n").length - Number(text.endsWith("\n"));
}

for (const [file, ceiling] of Object.entries(ceilings)) {
  test(`${file} stays within its line ceiling`, () => {
    const path = `${directory}/${file}`;
    const actual = lineCount(readFileSync(new URL(path, root), "utf8"));
    // A PR cannot make growth pass by raising the ceiling in this test.
    const base = process.env.CONTROLLER_SIZE_BASE;
    const previous = base
      ? lineCount(execFileSync("git", ["show", `${base}:${path}`], { cwd: root, encoding: "utf8" }))
      : ceiling;
    const limit = Math.min(ceiling, previous);
    assert.ok(actual <= limit,
      `${file} has ${actual} lines, above its ceiling of ${limit}. Put new code in its own Swift file beside ${file}.`);
    assert.equal(actual, ceiling,
      `${file} has ${actual} lines. Lower its ceiling from ${ceiling} to ${actual} in controller-size.test.mjs in the same commit.`);
  });
}
