// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { capture } from '../fixture.mjs';
import { linkCompiledStudy } from '../compiled-study-link.mjs';

const cockpit = new URL('../../../cockpit/', import.meta.url);
const ts = createRequire(new URL('package.json', cockpit))('typescript');
const skin = new URL('src/skins/te/', cockpit);

function forbidden(source) {
  const file = ts.createSourceFile('page.ts', source, ts.ScriptTarget.Latest, true);
  const violations = [];
  function visit(node) {
    if (ts.isStringLiteralLike(node) && /(?:^|\/)generated\/wire(?:\.[cm]?[jt]s)?$/.test(node.text)) violations.push(node.text);
    if (ts.isIdentifier(node) && node.text === 'WireCockpitData') violations.push(node.text);
    if (ts.isPropertyAccessExpression(node) && ['data', 'received'].includes(node.name.text)) violations.push(node.getText());
    if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression) &&
        ['data', 'received'].includes(node.argumentExpression.text)) violations.push(node.getText());
    ts.forEachChild(node, visit);
  }
  visit(file);
  return violations;
}

test('TE pages and their context cannot import the wire or read the delivery', () => {
  for (const bad of [
    "import type { WireRow } from '../../../generated/wire.js'",
    "export * from '../../../../generated/wire'",
    "const wire = import('../../../generated/wire.js')",
    "v.model?.data", "c.model['received']",
  ]) assert.ok(forbidden(bad).length, bad);
  const files = readdirSync(skin, { recursive: true }).filter(path => path.endsWith('.ts'));
  assert.ok(files.includes('page.ts') && files.includes('pages/quota.ts'));
  for (const path of files) assert.deepEqual(forbidden(readFileSync(new URL(path, skin), 'utf8')), [], path);
});

test('the mounted projection retains its source privately across host ticks', async () => {
  linkCompiledStudy();
  const { deckModel } = await import(new URL('.tmp/compiled/src/deck-model.js', cockpit));
  const data = capture();
  const now = Date.parse('2026-11-11T11:20:00Z');
  const deck = deckModel(data, now);
  for (const view of [deck, deck.at(now + 1000)]) {
    assert.ok(Object.isFrozen(view));
    for (const key of ['data', 'received', 'projection', 'history', 'details']) assert.equal(key in view, false);
    assert.deepEqual(view.summary?.text, data.projection.rowsSummary?.text);
    assert.ok(view.quota(false, 'all').rows.length);
  }
  assert.equal(deck.now, now);
  assert.equal(deck.at(now + 1000).now, now + 1000);
});
