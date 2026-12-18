// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const tokens = JSON.parse(readFileSync(new URL('../../../shared/ui-tokens.json', import.meta.url), 'utf8'));

test('D700/D672: both TE variants share geometry, type floors and the monochrome status policy', () => {
  assert.deepEqual(Object.keys(tokens.skins?.te ?? {}).sort(), ['black', 'silver']);
  for (const skin of Object.values(tokens.skins.te)) {
    assert.deepEqual(skin.radiusPx, { body: 15, key: 4, screen: 3, recess: 6 });
    assert.deepEqual(skin.typeFloorPx, { compactDisplay: 10, screenText: 11 });
    assert.equal(skin.status, 'monochrome');
    assert.equal(skin.colours, undefined);
  }
  assert.ok(Object.keys(tokens.colours).every(name => !name.startsWith('status.')));
  assert.deepEqual(Object.keys(tokens.skins.rocket.colours).sort(),
    ['status.crit', 'status.crit.text', 'status.ok', 'status.warn']);
});
