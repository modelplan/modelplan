// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

const root = new URL("../../", import.meta.url);
const manifest = JSON.parse(readFileSync(new URL("docs/borrowed/pulse/manifest.json", root), "utf8"));

test("Pulse manifest lists borrowed files", () => {
  assert.ok(manifest.files.length > 0);
});

for (const { path, sha256 } of manifest.files) {
  test(`Pulse manifest SHA-256 matches ${path}`, () => {
    const bytes = readFileSync(new URL(path, root));
    assert.equal(createHash("sha256").update(bytes).digest("hex"), sha256);
  });
}
