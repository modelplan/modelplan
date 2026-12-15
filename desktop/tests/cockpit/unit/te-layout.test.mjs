// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { parseTELayout } from '../../../cockpit/.tmp/compiled/src/skins/te/layout.js';

const layoutDir = new URL('../../../shared/te/layout/', import.meta.url);
const logoDir = new URL('../../../shared/te/logo/', import.meta.url);
const read = url => JSON.parse(readFileSync(url, 'utf8'));
const source = read(new URL('layout.json', layoutDir));
const params = read(new URL('../../../shared/te/params/params.json', import.meta.url));
const boxes = ({ parts }) => Object.fromEntries(parts.map(({ id, rect }) => [id, rect]));
const near = (actual, expected, id) => {
  for (const [axis, value] of Object.entries(expected)) {
    assert.ok(Math.abs(actual[axis] - value) <= 0.5, id + '.' + axis);
  }
};

test('D845 and D836: loads the frozen Deck and Glance shell parts and section 16 openings', () => {
  const { deck, deckWithRangeLever, glance } = parseTELayout(JSON.stringify(source)).surfaces;
  const measured = boxes(deck);
  for (const theme of Object.values(params.themes)) {
    for (const [id, { box }] of Object.entries(theme)) {
      // The wall starts 2 pt outside the bezel measured by #1798. The time
      // slider inside the LCD belongs to the web content.
      if (id === 'screen' || id === 'time-slider' || id === 'wordmark') continue;
      near(measured[id], box, id);
    }
    const { x, y, w, h } = theme.screen.box;
    assert.deepEqual(measured.screen, { x: x - 2, y: y - 2, w: w + 4, h: h + 4 });
  }
  near(measured.logo, { x: 20, y: 16, w: 32, h: 32 }, 'Deck logo');
  near(boxes(glance).logo, { x: 12, y: 12, w: 24, h: 24 }, 'Glance logo');
  near(deck.wordmark, { x: 60, y: 28, baseline: 43.24 }, 'Deck wordmark');
  near(glance.wordmark, { x: 44, y: 16, baseline: 32.43 }, 'Glance wordmark');
  assert.deepEqual(boxes(glance).screen, { x: 10, y: 42, w: 332, h: 300 });
  assert.deepEqual(boxes(deckWithRangeLever)['range-lever'], { x: 188, y: 20, w: 244, h: 24 });
  assert.equal(deckWithRangeLever.parts.length, deck.parts.length - 2);
});

test('rejects an unknown version, an overlapping part, and a focus gap', () => {
  const rejects = (mutate, pattern) => {
    const layout = structuredClone(source);
    mutate(layout, layout.surfaces.deck.parts);
    assert.throws(() => parseTELayout(JSON.stringify(layout)), pattern);
  };
  rejects(layout => { layout.version++; }, /version/);
  rejects((_, parts) => { parts[1].rect = parts[0].rect; }, /overlap/);
  rejects((_, parts) => { parts.find(p => p.focusIndex === 0).focusIndex = 99; }, /focusIndex/);
});

test('D828: logo assets retain the frozen bytes', () => {
  const hashes = Object.fromEntries(readFileSync(new URL('MD5SUMS', logoDir), 'utf8')
    .trim().split('\n').map(line => line.split('  ').reverse()));
  assert.equal(Object.keys(hashes).length, 8);
  const originals = readdirSync(logoDir).filter(name => name.endsWith('.svg')).sort();
  assert.deepEqual(originals, Object.keys(hashes).sort());
  for (const name of originals) {
    assert.equal(createHash('md5').update(readFileSync(new URL(name, logoDir))).digest('hex'), hashes[name], name);
  }
});
