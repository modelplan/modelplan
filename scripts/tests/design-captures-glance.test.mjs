// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { plan, readCaptures } from "../design-captures-plan.mjs";

const registry = readCaptures();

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

test("both counted-used Glance captures use the engine's warning, spent and kept readings (#3229)", () => {
  const scenes = JSON.parse(fs.readFileSync(new URL("../../schema/app-cli/surfaces/scenes.json", import.meta.url), "utf8")).scenes;
  for (const [size, count] of [["four", 4], ["eight", 8]]) {
    const scene = scenes.find(s => s.name === "glance_used_" + size);
    assert.equal(scene.basis, "used");
    const rows = scene.surfaces.glance.rows;
    assert.equal(rows.length, count);
    const cells = rows.flatMap(row => [row.short, row.long].filter(Boolean));
    assert.ok(cells.some(cell => cell.mark === "warning" && cell.emphasis === "value"));
    assert.ok(cells.some(cell => cell.value.en === "Used" && cell.bar.lit === 0));
    assert.ok(rows.some(row => row.emphasis === "none" && row.short?.bar.lit > 0));
    for (const cell of cells) {
      if (cell.value.en === "Used") {
        assert.deepEqual(cell.value, { en: "Used", zh: "用完" });
        assert.deepEqual(cell.unit, { en: "", zh: "" });
        assert.equal(cell.bar.lit, 0);
      } else {
        assert.equal(cell.bar.lit, Math.ceil((100 - Number(cell.value.en)) * 12 / 100));
      }
    }
  }
});

test("the Glance review includes all its new pictures in both finishes and languages (#4296)", () => {
  const { outputs } = plan("Design-captures: glance-face", registry).scenarios[0];
  for (const scene of ["dense-used-up-month", "dense-used-up-unknown", "counted-used-one", "dense-kept-twin",
    "used-up-unknown-named", "dense-used-up-unknown-tooltip"]) {
    for (const finish of ["silver", "black"]) {
      for (const language of ["en", "zh"]) {
        const file = `glance-face-${scene}-${finish}-${language}.png`;
        assert.ok(outputs.includes(file), file);
      }
    }
  }
});
