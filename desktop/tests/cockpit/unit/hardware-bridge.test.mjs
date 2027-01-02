// SPDX-License-Identifier: MIT
// P2-22: the page's end of the te-hardware v1 envelope. The host's end: CockpitHardwareLinkTests.swift.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CockpitBridge } from '../../../cockpit/.tmp/compiled/src/bridge.js';
import { conforms } from '../../../cockpit/.tmp/compiled/src/schema.js';
import { definitions } from '../../../cockpit/.tmp/compiled/generated/hardware.js';
import { appearance, commands, pageId, sessionId, shell, source } from '../fixture.mjs';

const CONTEXT = [pageId, sessionId, '41', 'epoch-z'].join('/');
const commit = (pointerGen, partId = 'key-next') => ({ kind: 'commit', partId, pointerGen });

/** A page whose hardware toggles a lamp for every input it takes, so an input applied twice shows. */
function fixture({ hardware = true, ready = true } = {}) {
  const posted = [], taken = [], active = [];
  let view, lit = false, behaviour = () => true;
  const frame = () => bridge.hardwareFrame({ ...view, lamps: [{ partId: 'key-next-lamp', state: lit ? 'orange' : 'off' }], disabled: [], a11ySummary: '' });
  const page = {
    clear() { lit = false; if (view) frame(); }, render() {}, nextDeadline: () => null, tick() {}, configure() {}, updateAppearance() {}, shell() {},
    active: value => active.push(value), dispose() {},
    ...(hardware ? { hardware: {
      view(context, viewRevision) { view = { context, viewRevision }; frame(); },
      receive(input) {
        if (!behaviour(input)) return false;
        taken.push({ ...input.event, active: active.at(-1) }); lit = !lit; frame();
        return true;
      },
    } } : {}),
  };
  let id = 100;
  const bridge = new CockpitBridge(pageId, source.origin, raw => posted.push(JSON.parse(raw)), page, () => `00000000-0000-4000-8000-${String(++id).padStart(12, '0')}`);
  const send = commands();
  bridge.documentHidden(false);
  if (ready) bridge.ready();
  assert.equal(bridge.receive(send('load', { appearance, shell }), source), true);
  const window = { visible: true, occluded: false, key: true };
  const input = (event, { head = {}, at = window, ...view } = {}) =>
    send('hardware', { ...at, ...head, input: { context: CONTEXT, viewRevision: 3, ...view, event } });
  return { bridge, send, input, posted, taken, active, frame, window, receive: raw => bridge.receive(raw, source),
    frames: () => posted.filter(message => message.type === 'hardwareFrame'), behave: value => { behaviour = value; } };
}

test('the first frame follows ready and names the view the host computes too', () => {
  const now = fixture();
  assert.deepEqual(now.posted.map(message => message.type), ['ready', 'hardwareFrame']);
  assert.deepEqual([now.posted[1].through, now.posted[1].frame.context, now.posted[1].frame.viewRevision], ['0', CONTEXT, 3]);
  const later = fixture({ ready: false });
  assert.deepEqual(later.posted, []);
  later.bridge.ready();
  assert.deepEqual(later.posted.map(message => message.type), ['ready', 'hardwareFrame']);
});

test('an input is applied once: repeated and reordered messages are refused', () => {
  const f = fixture();
  const [first, second, third] = [f.input(commit(1)), f.input({ kind: 'key', key: 'l', code: 'KeyL', modifiers: [], isRepeat: false }), f.input(commit(2))];
  assert.equal(f.receive(second), true);
  assert.equal(f.receive(second), false);
  assert.equal(f.bridge.lastReject, 'recv.sequence');
  assert.equal(f.receive(first), false, 'made earlier, arrived later');
  assert.equal(f.receive(third), true);
  assert.deepEqual(f.taken.map(event => event.kind), ['key', 'commit']);
});

test('every frame names the last input the page took, refused ones included', () => {
  const f = fixture(), through = () => f.frames().at(-1).through;
  const sequence = raw => JSON.parse(raw).sequence;
  const taken = f.input(commit(1)), refused = f.input(commit(1)), broken = f.input(commit(2));
  assert.equal(f.receive(taken), true);
  assert.equal(through(), sequence(taken));
  f.behave(() => false);
  const count = f.frames().length;
  assert.equal(f.receive(refused), false);
  assert.equal(f.bridge.lastReject, 'hardware.refused');
  assert.equal(f.frames().length, count, 'a refused input has no frame');
  f.frame();
  assert.equal(through(), sequence(refused));
  f.behave(() => { throw Error('view'); });
  assert.equal(f.receive(broken), false);
  assert.equal(f.bridge.lastReject, 'hardware.view');
  f.behave(() => true);
  assert.equal(f.receive(broken), false, 'an input that failed half way is not applied again');
  f.frame();
  assert.equal(through(), sequence(broken));
  assert.equal(f.taken.length, 1);
});

test('an input brings the window state it was made in, so it never waits for a visibility message', () => {
  const f = fixture();
  assert.equal(f.active.at(-1), false);
  assert.equal(f.receive(f.input(commit(1))), true);
  assert.equal(f.taken[0].active, true);
  assert.equal(f.frames().at(-1).through, '2');
  const changes = f.active.length;
  f.receive(f.input(commit(2)));
  assert.equal(f.active.length, changes, 'an unchanged state is not applied again');
  // A cancel after the window lost key still arrives.
  f.receive(f.input({ kind: 'cancel', partId: 'key-next', pointerGen: 3, reason: 'windowResignedKey' }, { at: { ...f.window, key: false } }));
  assert.equal(f.taken.at(-1).active, false);
});

test('a frame drawn while the window state changes does not yet answer the input', () => {
  const f = fixture();
  const seen = [];
  f.behave(() => { f.frame(); seen.push(f.frames().at(-1).through); return true; });
  const before = f.frames().at(-1).through;
  const push = f.active.push.bind(f.active);
  f.active.push = value => { push(value); f.frame(); seen.push(f.frames().at(-1).through); };
  f.receive(f.input(commit(1)));
  assert.deepEqual(seen, [before, '2']);
});

test('clear starts a new view: old inputs are refused, the old picture keeps the old stamp', () => {
  const f = fixture(), old = f.input(commit(1));
  const next = { generation: '42', viewRevision: '4' };
  assert.equal(f.bridge.clear(f.send('clear', next), source), true);
  const order = f.posted.slice(2).map(message => [message.type, message.viewRevision, message.frame?.viewRevision]);
  assert.deepEqual(order, [['hardwareFrame', '3', 3], ['cleared', '4', undefined], ['hardwareFrame', '4', 4]]);
  assert.equal(f.frames().at(-1).frame.context, [pageId, sessionId, '42', 'epoch-z'].join('/'));
  assert.equal(f.receive(old), false);
  assert.equal(f.receive(f.input(commit(1), { head: next, context: [pageId, sessionId, '42', 'epoch-z'].join('/'), viewRevision: 4 })), true);
  assert.equal(f.taken.length, 1);
});

test('#4273: the shell sends each value of the small display, and a frame may ask for the button', () => {
  const f = fixture();
  for (const display of ['preparing', 'waiting', 'three', 'two', 'one', 'skip', 'back', 'normal']) {
    assert.equal(f.receive(f.input({ kind: 'launchDisplay', display })), true, display);
    assert.equal(f.taken.at(-1).display, display);
  }
  const frame = { context: CONTEXT, viewRevision: 3, lamps: [], disabled: [], a11ySummary: '' };
  const valid = value => conforms(value, { $ref: '#/$defs/HardwareFrame' }, definitions);
  assert.equal(valid(frame), true, 'a page that does not ask keeps the knob');
  for (const knobFace of ['knob', 'button']) assert.equal(valid({ ...frame, knobFace }), true, knobFace);
  for (const knobFace of ['rocket', '', null, true]) assert.equal(valid({ ...frame, knobFace }), false, String(knobFace));
});

test('only an input of the v1 schema reaches the page', () => {
  const f = fixture();
  const bad = [
    { ...commit(1), extra: true }, commit(-1), commit(1.5), commit(1, ''), { kind: 'press', partId: 'key-next', pointerGen: 1 }, { kind: 'commit', partId: 'key-next' },
    { kind: 'slider', partId: 'range-lever', phase: 'committed', position: 3 }, { kind: 'knobStep', partId: 'knob', tier: 'XL' },
    { kind: 'key', key: 'l', code: 'KeyL', modifiers: ['hyper'], isRepeat: false },
    { kind: 'lockedKeyHint', partId: '' }, { kind: 'launchDisplay' }, { kind: 'launchDisplay', display: 'four' }, { kind: 'launchDisplay', display: 'one', seconds: 1 },
  ];
  for (const event of bad) {
    assert.equal(f.receive(f.input(event)), false, JSON.stringify(event));
    assert.equal(f.bridge.lastReject, 'hardware.fields');
  }
  assert.equal(f.receive(f.send('hardware', { visible: true, occluded: false, input: { context: CONTEXT, viewRevision: 3, event: commit(1) } })), false, 'no key state');
  assert.deepEqual(f.taken, []);
  const shapes = JSON.parse(JSON.stringify(definitions.HardwareInputEvent.oneOf)).map(choice => choice.$ref);
  assert.equal(shapes.length, 14);
  assert.ok(shapes.includes('#/$defs/HardwareTapeScroll'));
  const hint = { kind: 'lockedKeyHint', partId: 'key-next' };
  assert.equal(f.receive(f.input(hint)), true);
  const scroll = { kind: 'tapeScroll', phase: 'changed', x: 150, y: 320, delta: 20_000 };
  assert.equal(f.receive(f.input(scroll)), true);
  assert.deepEqual(f.taken, [{ ...hint, active: true }, { ...scroll, active: true }]);
  assert.equal(conforms({ kind: 'focusChanged' }, { $ref: '#/$defs/HardwareInputEvent' }, definitions), true);
});

test('a page without the native mode refuses hardware and stays as it was', () => {
  const f = fixture({ hardware: false });
  assert.equal(f.receive(f.input(commit(1))), false);
  assert.equal(f.bridge.lastReject, 'hardware.off');
  assert.deepEqual(f.posted.map(message => message.type), ['ready']);
  assert.equal(f.active.at(-1), false);
});

test('nothing is posted after the page unloads', () => {
  const f = fixture();
  f.bridge.unload();
  const count = f.posted.length;
  f.frame();
  assert.equal(f.posted.length, count);
});

test('hardware frame schema carries an optional tour with a typed deck rectangle and step locks', () => {
  const frame = { context: CONTEXT, viewRevision: 3, lamps: [], disabled: [], a11ySummary: '' };
  const valid = value => conforms(value, { $ref: '#/$defs/HardwareFrame' }, definitions);
  const tour = { step: 1, rect: { x: 14, y: 46, width: 88, height: 370 }, lockReason: 'Locked during the tour', lockedParts: ['key-alert'] };
  assert.equal(valid(frame), true);
  assert.equal(valid({ ...frame, tour: { ...tour, step: 5 } }), true);
  assert.equal(valid({ ...frame, tour }), true);
  for (const bad of [
    { ...tour, step: 0 }, { ...tour, step: 6 }, { ...tour, lockReason: '' },
    { ...tour, rect: undefined }, { ...tour, lockedParts: [''] },
    { ...tour, rect: { ...tour.rect, x: -1 } },
    { ...tour, rect: { ...tour.rect, width: 0 } },
    { ...tour, rect: { ...tour.rect, width: 1.5 } },
    { ...tour, rect: { ...tour.rect, bottom: 416 } },
  ]) assert.equal(valid({ ...frame, tour: bad }), false, JSON.stringify(bad));
});

test('hardware frame schema carries page input ownership without disabling the underlying controls', () => {
  const frame = { context: CONTEXT, viewRevision: 3, lamps: [], disabled: [], a11ySummary: '' };
  const valid = inputLock => conforms({ ...frame, inputLock }, { $ref: '#/$defs/HardwareFrame' }, definitions);
  assert.equal(valid({ reason: 'Keyboard shortcuts are open' }), true);
  assert.equal(valid({ reason: 'Reminders are open', allowedParts: ['key-alert', 'key-page-usage'] }), true);
  assert.equal(valid({ reason: '' }), false);
  assert.equal(valid({ reason: 'Reminders are open', allowedParts: [''] }), false);
});
