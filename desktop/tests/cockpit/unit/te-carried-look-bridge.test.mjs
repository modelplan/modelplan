// SPDX-License-Identifier: MIT
// #3354: D444's action gates, checked on the shared cockpit bridge that the TE page is driven by.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CockpitBridge } from '../../../cockpit/.tmp/compiled/src/bridge.js';
import { appearance, pageId, rawCommands as commands, source, shell } from '../fixture.mjs';

test('native forced closure and a later open shell preserve action gates (D444: one layout throughout)', () => {
  const events = [], shells = [];
  let id = 100;
  const view = { clear() {}, render() {}, nextDeadline() { return null; }, tick() {}, configure() {}, updateAppearance() {},
    shell(value) { shells.push(value); }, active() {}, dispose() {} };
  const bridge = new CockpitBridge(pageId, source.origin, raw => events.push(JSON.parse(raw)), view,
    () => `00000000-0000-4000-8000-${String(++id).padStart(12, '0')}`);
  const send = commands();
  bridge.documentHidden(false);
  bridge.ready();
  const receive = (type, payload) => bridge.receive(send(type, payload), source);
  const posted = () => events.filter(event => event.type === 'action').map(event => event.action);
  const gates = () => ['shutterToggle', 'detach', 'putBack'].map(action => bridge.action(action));

  assert.equal(receive('load', { appearance, shell: { ...shell, profile: 'closed', forcedClosed: true } }), true);
  assert.equal(receive('visibility', { visible: true, occluded: false, key: true }), true);
  // Forced closed and attached: no shutter toggle, detach only.
  assert.deepEqual(gates(), [false, true, false]);

  // A later open shell lifts the forced closure and nothing else.
  assert.equal(receive('shell', shell), true);
  assert.deepEqual(gates(), [true, true, false]);
  assert.equal(receive('shell', { ...shell, attached: false }), true);
  assert.deepEqual(gates(), [true, false, true]);
  assert.deepEqual(posted(), ['detach', 'shutterToggle', 'detach', 'shutterToggle', 'putBack']);

  // One layout: the retired compact tier is refused and the shell stays as it was.
  const before = shells.length;
  assert.equal(receive('shell', { ...shell, tier: 'compact' }), false);
  assert.equal(shells.length, before);
  assert.ok(shells.every(value => value.tier === 'tall'));
});
