// SPDX-License-Identifier: MIT
// #2083: the mapping and the draw rule of the Deck's lamp are plain Swift without AppKit. Linux has no other Swift job for
// this package, so the file and its XCTest class are built here as a package of their own, unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const shell = join(desktop, 'native/ModelPlanTEShell');
const swift = process.platform === 'linux' && spawnSync('swift', ['--version']).status === 0;

test('#2083: mapping, limits, displays, cancel and the replay of a drag pass on Linux', { skip: swift ? false : 'no Swift compiler on this Linux machine; the hosted Mac runs the class' }, () => {
  const root = mkdtempSync(join(tmpdir(), 'deck-light-'));
  try {
    for (const dir of ['Sources/ModelPlanTEShell', 'Tests/ModelPlanTEShellTests']) mkdirSync(join(root, dir), { recursive: true });
    copyFileSync(join(shell, 'Sources/ModelPlanTEShell/TEDeckLight.swift'), join(root, 'Sources/ModelPlanTEShell/TEDeckLight.swift'));
    copyFileSync(join(shell, 'Tests/ModelPlanTEShellTests/TEDeckLightTests.swift'), join(root, 'Tests/ModelPlanTEShellTests/TEDeckLightTests.swift'));
    writeFileSync(join(root, 'Package.swift'), `// swift-tools-version: 5.9
import PackageDescription
let package = Package(name: "DeckLight", targets: [
  .target(name: "ModelPlanTEShell"), .testTarget(name: "ModelPlanTEShellTests", dependencies: ["ModelPlanTEShell"]),
])
`);
    const run = spawnSync('swift', ['test', '--package-path', root], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.match(run.stdout + run.stderr, /Executed 1\d tests, with 0 failures/, 'the whole class ran');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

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
