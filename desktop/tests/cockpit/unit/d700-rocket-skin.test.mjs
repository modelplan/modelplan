// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { SCENES } from '../../../../scripts/merge-gates/visual.mjs';
import { rocketGeometry, rocketVisualScenes } from '../../../cockpit/.tmp/compiled/src/skins/rocket/geometry.js';

test('D700: the rocket skin exposes the original shell size and all D489 scenes', () => {
  assert.deepEqual(rocketGeometry.size, { width: 636, height: 951 });
  assert.deepEqual(rocketGeometry.titleBar, { x: 24, y: 250, width: 190, height: 32 });
  assert.equal(rocketGeometry.hitAreas.flamePassThrough.y, rocketGeometry.size.height);
  assert.deepEqual(rocketVisualScenes, SCENES);
});
