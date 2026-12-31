// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const shell = join(desktop, 'native/ModelPlanTEShell');

test('#2083: the lamp rests where both scenes have it, and the shader measures its way from there', () => {
  const visuals = join(desktop, 'official-visuals/te-shell/Sources/ModelPlanTEShellVisuals');
  const shader = readFileSync(join(visuals, 'TEShellVisuals.swift'), 'utf8').split('shaderSource = #"""')[1];
  const [, x, y] = shader.match(/constant float2 LAMP_REST = float2\((-?[\d.]+), (-?[\d.]+)\);/);
  const [, left, up] = readFileSync(join(shell, 'Sources/ModelPlanTEShell/TEDeckLight.swift'), 'utf8').match(/static let rest = Lamp\(left: (\d+), up: (\d+)\)/);
  const [, cx, cy] = shader.match(/constant float2 RC = float2\(([\d.]+), ([\d.]+)\);/);
  for (const theme of ['silver', 'black']) {
    const lamp = JSON.parse(readFileSync(join(visuals, `Scenes/${theme}.scene.json`), 'utf8')).uniforms.uRecLamp;
    // Equal as the floats the shader holds: any difference at all would move the fall of light at rest.
    assert.deepEqual([Number(x), Number(y)].map(Math.fround), lamp.slice(0, 2).map(Math.fround), theme);
    assert.deepEqual(lamp, [-167.8, -560, 616], theme);
    assert.ok(Math.abs(Number(cx) - lamp[0] - Number(left)) < 1e-9 && Number(cy) - lamp[1] === Number(up), theme);
  }
});
