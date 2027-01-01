// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { appearance, capture, pageId, rawCommands, shell, source } from '../fixture.mjs';
import { CockpitBridge } from '../../../cockpit/.tmp/compiled/src/bridge.js';
import { linkCompiledStudy } from '../compiled-study-link.mjs';
import { pluginInputs } from '../../../cockpit/.tmp/compiled/src/display/plugin-inputs.js';
import { builtinPlugins } from '../../../cockpit/.tmp/compiled/src/plugin-builtins.js';
import { emptyPluginState } from '../../../cockpit/.tmp/compiled/src/plugin-state.js';

linkCompiledStudy();
const { deckModel } = await import('../../../cockpit/.tmp/compiled/src/deck-model.js');

test('only the calendar gets bounded facts from the Go display', () => {
  const data = capture();
  const now = Date.parse('2026-11-11T11:20:00Z');
  const inputs = pluginInputs(data, now);
  assert.deepEqual(builtinPlugins.map(p => [p.id, p.inputKind]),
    [['placeholder', 'none'], ['calendar', 'calendar'], ['resources', 'resources']]);
  for (const plugin of builtinPlugins) {
    const input = inputs[plugin.inputKind];
    if (plugin.id === 'calendar') {
      assert.deepEqual(Object.keys(input).sort(), ['peakRules', 'peaks', 'resets', 'spans', 'subs', 'version']);
      assert.ok(input.subs.length > 0);
      assert.deepEqual(plugin.accept(plugin.derive(input, now)), input);
      assert.equal(plugin.accept(data), undefined);
    } else {
      assert.equal(input, null);
      assert.equal(plugin.derive, undefined);
      assert.equal(plugin.accept(inputs.calendar), undefined);
    }
  }
});

test('plugin state alone cannot open a screen the active skin does not advertise', () => {
  const opened = [];
  const view = {
    pluginScreens: ['calendar'], openPluginScreen(id) { opened.push(id); return true; },
    clear() {}, configure() {}, shell() {}, active() {}, nextDeadline() { return null; },
  };
  const bridge = new CockpitBridge(pageId, source.origin, () => {}, view, () => crypto.randomUUID());
  const command = rawCommands();
  const send = (type, body) => bridge.receive(command(type, body), source);
  bridge.documentHidden(false);
  bridge.ready();
  assert.equal(send('load', { appearance, shell, redBelow: 25 }), true);
  assert.equal(send('plugins', { plugins: emptyPluginState }), true);
  assert.equal(send('pluginScreen', { id: 'resources' }), false);
  assert.equal(send('pluginScreen', { id: 'calendar' }), true);
  assert.deepEqual(opened, ['calendar']);
});

test('the Deck supplies only menu labels and current calendar facts across ticks', () => {
  const data = capture();
  const now = Date.parse('2026-11-11T11:20:00Z');
  const row = data.projection.rows[0];
  const account = row.accounts[0];
  const until = new Date(now + 60_000).toISOString();
  account.valueState = 'current';
  account.windows = [{ ...account.windows[0], role: 'weekly', modelScope: null, current: true,
    remainingPercent: 30, validUntil: until, resetsAt: until, displayUntil: until }];
  data.projection.rows.push(
    { ...row, id: 'off', state: 'off', accounts: [] },
    { ...row, id: 'pending', state: 'needs_consent', name: { en: 'Tool', zh: '工具' }, accounts: [] },
  );
  const deck = deckModel(data, now);
  const inputs = deck.plugins();
  assert.deepEqual(inputs.calendar.resets, [{ sub: 0, kind: 'week', at: now + 60_000 }]);
  assert.deepEqual(deck.at(now + 60_000).plugins().calendar.resets, []);
  assert.deepEqual(inputs.connectable('en').map(({ id, detected }) => [id, detected]), [['pending', true], ['off', false]]);
  for (const [locale, name] of [['en', 'Tool'], ['zh-CN', '工具']]) {
    assert.deepEqual(inputs.connectable(locale)[0], { id: 'pending', name, detected: true, vendorKey: row.vendorKey });
  }
  const empty = deckModel({ ...data, subscriptions: [], projection: { rows: [] }, details: null }, now).plugins();
  assert.deepEqual(empty.connectable('en'), []);
  assert.deepEqual(empty.calendar.subs, []);
  assert.equal(empty.resources, null);
  assert.equal(empty.none, null);
});
