// SPDX-License-Identifier: MIT
// B7 ghost lever: the trial ghost grip is the real grip's size (the W74 grip, 74x21 px at 2 px per point), not the old 104x42 grip.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const dir = new URL('../../../official-visuals/cockpit/throttle/', import.meta.url);
const size = (name) => { const b = readFileSync(new URL('assets/' + name, dir)); assert.equal(b.toString('latin1', 1, 4), 'PNG'); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };
test('ghost grips are 74x21 px like the W74 lever grip', () => {
  for (const t of ['night', 'day']) assert.deepEqual(size(`ghost-${t}.png`), [74, 21]);
});
test('the ghost grip is drawn at the real grip size (37 x 10.5 u) has no rod, and the real cap follows the slot slant', () => {
  const css = readFileSync(new URL('throttle.css', dir), 'utf8');
  assert.match(css, /\.fd-ghost\{left:50%;width:calc\(37 \* var\(--u\)\);height:calc\(10\.5 \* var\(--u\)\)/);
  assert.match(css, /\.fd-tline\{display:none\}/);
  assert.match(css, /\.fd-cap\{transform:skewX\(atan\(var\(--slot-slope/);
});
