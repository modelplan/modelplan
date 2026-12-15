// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { decodeTELayout } from "../../../cockpit/.tmp/compiled/src/skins/te/layout.js";

const repository = new URL("../../../../", import.meta.url);
const shared = new URL("../../../shared/te/", import.meta.url);
const readJSON = (url) => JSON.parse(readFileSync(url, "utf8"));
const document = (name) => readJSON(new URL(`layout/${name}.layout.json`, shared));

test("D833 Deck and Glance use the frozen LCD cutouts and logo positions", () => {
  const cases = [
    ["deck", [104, 52, 456, 360], [102, 50, 460, 364], [20, 16, 32, 32]],
    ["glance", [12, 44, 328, 296], [10, 42, 332, 300], [12, 12, 24, 24]],
  ];
  for (const [name, bezel, opening, logo] of cases) {
    const [surface] = decodeTELayout(document(name)).surfaces;
    const rect = (id) => {
      const { x, y, w, h } = surface.parts.find((part) => part.id === id).rect;
      return [x, y, w, h];
    };
    assert.deepEqual(rect("lcd-main"), bezel);
    const cutout = surface.parts.find(({ id }) => id === "lcd-main").opening;
    assert.deepEqual([cutout.x, cutout.y, cutout.w, cutout.h], opening);
    assert.deepEqual(rect("wordmark-logo"), logo);
  }
});

test("both Deck range layouts match the frozen measurements for all mapped hardware", () => {
  const { themes } = readJSON(new URL("params/params.json", shared));
  for (const [finish, parts] of Object.entries(themes)) {
    const { surfaces } = decodeTELayout(document("deck"));
    const deck = surfaces.find(({ id }) => id === "range-keys");
    for (const part of deck.parts.filter(({ kind, id }) =>
      kind === "key" || kind === "knob" || id === "wordmark" || id === "lcd-main")) {
      const id = part.id === "lcd-main" ? "screen" : part.id;
      for (const axis of ["x", "y", "w", "h"]) {
        assert.ok(Math.abs(part.rect[axis] - parts[id].box[axis]) <= 0.5, `${finish} ${id} ${axis}`);
      }
    }
  }
});

test("each TE layout has a contiguous focus order and disjoint controls", () => {
  for (const name of ["deck", "glance", "widget", "windows"]) {
    const value = document(name);
    assert.equal(decodeTELayout(value).family, name);
    for (const surface of value.surfaces) {
      const focusable = surface.parts.filter((part) => part.focusIndex !== null);
      const indices = focusable.map((part) => part.focusIndex).sort((a, b) => a - b);
      assert.deepEqual(indices, indices.map((_, index) => index));
      assert.ok(focusable.every((part) => part.a11yKey));
    }
  }
  const deck = document("deck");
  const [surface] = deck.surfaces;
  const parts = surface.parts.filter((part) => part.focusIndex !== null);
  parts[1].rect = { ...parts[0].rect };
  assert.throws(() => decodeTELayout(deck), /overlap/);
  parts[1].focusIndex = parts[0].focusIndex;
  assert.throws(() => decodeTELayout(deck), /focus/);
});

test("D828 both frozen logo masters and their six variants retain their bytes", () => {
  const manifest = readJSON(new URL("logo/manifest.json", shared));
  assert.equal(Object.keys(manifest.md5).length, 8);
  assert.ok(manifest.md5["mp-mark-master.svg"]);
  assert.ok(manifest.md5["mp-ring-master.svg"]);
  for (const [name, md5] of Object.entries(manifest.md5)) {
    const art = readFileSync(new URL(`desktop/official-visuals/${manifest.path}/${name}`, repository));
    assert.equal(createHash("md5").update(art).digest("hex"), md5, name);
  }
});
