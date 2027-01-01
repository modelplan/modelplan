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

const coordinates = ({ x, y, w, h }) => [x, y, w, h];

test("D833 Deck and Glance expose the outer LCD cutouts as their canonical rectangles", () => {
  const cases = [
    ["deck", {
      "lcd-main": { opening: [102, 50, 460, 364], bezel: [104, 52, 456, 360] },
      "lcd-model": { opening: [354, 418, 80, 92], bezel: [356, 420, 76, 88] },
    }, [20, 16, 32, 32]],
    ["glance", {
      "lcd-main": { opening: [10, 42, 332, 300], bezel: [12, 44, 328, 296] },
    }, [12, 12, 24, 24]],
  ];
  for (const [family, displays, logo] of cases) {
    for (const surface of decodeTELayout(document(family)).surfaces) {
      const part = (id) => surface.parts.find((item) => item.id === id);
      for (const [id, { opening, bezel }] of Object.entries(displays)) {
        assert.deepEqual(coordinates(part(id).rect), opening, `${family}/${surface.id}/${id}`);
        assert.deepEqual(coordinates(part(id).bezel), bezel);
      }
      assert.deepEqual(coordinates(part("wordmark-logo").rect), logo);
    }
  }
});

test("each Deck tier star clears the small display by at least 1.5 pt", () => {
  const { deckPrint: { tierStarX, tierStarRadius, starEdge } } = readJSON(new URL("params/params.json", shared));
  // The left tip is 72 degrees from vertical, with a round join extending half the stroke width.
  const reach = tierStarRadius * Math.sin(2 * Math.PI / 5) + starEdge / 2;
  for (const surface of decodeTELayout(document("deck")).surfaces) {
    const opening = surface.parts.find(({ id }) => id === "lcd-model").rect;
    for (const center of tierStarX) {
      const gap = center - reach - (opening.x + opening.w);
      assert.ok(gap >= 1.5, `${surface.id}: star at ${center} clears the opening by ${gap} pt`);
    }
  }
});

test("both Deck range layouts match the frozen measurements for all mapped hardware", () => {
  const { themes } = readJSON(new URL("params/params.json", shared));
  for (const [finish, parts] of Object.entries(themes)) {
    const { surfaces } = decodeTELayout(document("deck"));
    const deck = surfaces.find(({ id }) => id === "range-keys");
    // the reference shows the range as one switch (the range-lever surface): three equal cells, 2 pt inside the ends of its track
    const track = surfaces.find(({ id }) => id === "range-lever").parts.find(({ id }) => id === "range-lever").rect;
    const cells = ["today", "7d", "30d"].map((range) => parts["key-range-" + range].box);
    cells.forEach((cell, index) => assert.deepEqual(cell, { x: track.x + 2 + index * (track.w - 4) / 3, y: track.y, w: (track.w - 4) / 3, h: track.h }, `${finish} range cell ${index}`));
    for (const part of deck.parts.filter(({ kind, id }) => !id.startsWith("key-range-") &&
      (kind === "key" || kind === "knob" || id === "wordmark" || id === "lcd-main"))) {
      const id = part.id === "lcd-main" ? "screen" : part.id;
      // the reference nudges the printed wordmark with a transform: the measured box includes it, the layout holds the box before it
      const [, , , , dx = 0, dy = 0] = /^matrix\((.+)\)$/.exec(parts[id].style?.transform ?? "")?.[1].split(",").map(Number) ?? [];
      // #4273: the approved native knob stands 4 pt left of the measured reference, which is the web-drawn hull
      const moved = id === "knob" ? -4 : 0;
      const box = { ...parts[id].box, x: parts[id].box.x - dx + moved, y: parts[id].box.y - dy };
      for (const axis of ["x", "y", "w", "h"]) {
        assert.ok(Math.abs((part.bezel ?? part.rect)[axis] - box[axis]) <= 0.5, `${finish} ${id} ${axis}`);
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

test("the outer LCD cutout participates in overlap checks", () => {
  const deck = document("deck");
  const wordmark = deck.surfaces[0].parts.find(({ id }) => id === "wordmark");
  wordmark.inkRect = { x: 103, y: 49, w: 1, h: 2 };
  assert.throws(() => decodeTELayout(deck), /overlap: wordmark, lcd-main/);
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
