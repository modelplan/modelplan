// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { basename } from "node:path";
import { controllers } from "../controller-size.mjs";

const root = new URL("../..", import.meta.url);

function git(...args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" });
}

// The workflow supplies the PR or merge group base. Local runs compare with the branch point.
const base = process.env.CONTROLLER_SIZE_BASE || git("merge-base", "origin/main", "HEAD").trim();

function lineCount(text) {
  return text.split("\n").length - Number(text.endsWith("\n"));
}

for (const path of controllers) {
  const file = basename(path);
  test(`${file} does not grow against the base`, () => {
    const previous = lineCount(git("show", `${base}:${path}`));
    const actual = lineCount(readFileSync(new URL(path, root), "utf8"));
    assert.ok(actual <= previous,
      `${file} grew from ${previous} to ${actual} lines. Put new code in its own Swift file beside ${file}.`);
  });
}
