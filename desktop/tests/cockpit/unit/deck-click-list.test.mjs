// SPDX-License-Identifier: MIT
// #2325: the Deck click list against the page's source. The browser and native checks compare the list with what one scene
// shows; this one catches an action that no scene shows, and a row or an exemption that has nothing left to describe.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';

const skin = new URL('../../../cockpit/src/skins/te/', import.meta.url);
const list = JSON.parse(readFileSync(new URL(
  '../../../native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/Fixtures/deck-click-list.json', import.meta.url), 'utf8'));
const matches = (row, scene) => new RegExp('^(?:' + row.scenes + ')$').test(scene.id);

/** Actions a part of the hull has in the native Deck, and the list's name for that part. */
const hull = { close: 'key-close', all: 'key-all', next: 'key-next', alerts: 'key-alert', model3: 'key-model-more', page3: 'key-page-models', dial: 'knob-cap', effort: 'tier-L-lamp' };
/** Actions the native Deck never shows. */
const exempt = {
  previous: 'The wheel moves back one subscription page. There is no Previous button on the Deck.',
};

test('every action of the TE page has a click-list row or a stated exemption', () => {
  const source = readdirSync(skin, { recursive: true }).filter(name => name.endsWith('.ts'))
    .map(name => readFileSync(new URL(name, skin), 'utf8')).join('\n');
  // The Deck's one click handler. The panel pages have their own `data-action` and handlers.
  const input = readFileSync(new URL('input.ts', skin), 'utf8');
  const actions = new Set([...source.matchAll(/data-act="([a-z][a-z0-9-]*)/g), ...input.matchAll(/\baction === '([^']+)'/g),
    ...input.matchAll(/\baction\.startsWith\('([^':]+):'\)/g)].map(match => match[1]));
  assert.ok(actions.size > 20, 'the source still names its actions this way');
  const listed = new Set(list.rows.map(row => row.element.replace(/[:#].*/, '')));
  // A numbered row keeps its physical name in the probe and names its shared action separately.
  for (const row of list.rows.filter(row => row.action)) {
    assert.match(row.element, /^row-\d+$/);
    assert.equal(row.target, 'lcd');
    assert.ok(actions.has(row.action), 'a row names an action that is gone');
    assert.ok(row.expect?.tool, 'a member row selects its subscription');
    listed.add(row.action);
  }
  const missing = [...actions].filter(action => !listed.has(action) && !listed.has(hull[action]) && !exempt[action]);
  assert.deepEqual(missing, [], 'add a row (and a scene that shows it) to deck-click-list.json');
  assert.deepEqual(Object.keys(exempt).filter(action => !actions.has(action)), [], 'an exemption for an action that is gone');
});

test('the click list is consistent', () => {
  assert.equal(new Set(list.scenes.map(scene => scene.id)).size, list.scenes.length, 'scene ids are unique');
  for (const row of list.rows) {
    assert.ok(row.visibleChange, row.element + ' names its visible change');
    assert.ok(list.scenes.some(scene => matches(row, scene)), `${row.element} (${row.scenes}) matches no scene`);
    assert.equal(!row.expect, row.visibleChange.startsWith('None: '), row.element + ' either changes something or says that it does not');
  }
  for (const scene of list.scenes) {
    assert.equal(scene.outOfView, undefined, scene.id + ' must walk clipped rows too');
    const elements = list.rows.filter(row => matches(row, scene)).map(row => row.element);
    assert.equal(new Set(elements).size, elements.length, scene.id + ' has one row for each element');
  }
  // Issue #2325 asks for each page, alone and for one tool, and for the states without current readings.
  for (const page of ['quota', 'usage', 'where', 'models', 'alerts']) for (const view of ['all', 'tool-1'])
    for (const state of ['ready', 'stale', 'waiting', ...view === 'all' ? ['empty'] : []])
      assert.ok(list.scenes.some(scene => scene.id === [page, view, state].join('/')), [page, view, state].join('/'));
});

test('the large screen lists each subscription, Where session and alert separately', () => {
  for (const scene of list.scenes.filter(scene => /^(usage|where)\/all\/(ready|stale|failed)/.test(scene.id))) {
    const rows = list.rows.filter(row => matches(row, scene) && row.element.startsWith(scene.page + ':'));
    const keys = list.rows.filter(row => matches(row, scene) && /^key-sub-[1-4]$/.test(row.element));
    assert.deepEqual(rows.map(row => row.expect.tool).sort(), keys.map(row => row.expect.tool).sort(), scene.id);
    assert.ok(rows.every(row => row.expect.page === (scene.page === 'usage' ? 'Usage' : 'Where')), scene.id);
  }
  for (const scene of list.scenes.filter(scene => /^where\/.*\/(ready|stale|failed)/.test(scene.id))) {
    const rows = list.rows.filter(row => matches(row, scene));
    const sessions = rows.filter(row => row.element.startsWith('session:'));
    assert.equal(sessions.length, scene.view === 'all' ? 4 : 1, scene.id);
    assert.ok(sessions.every(row => row.expect.page === 'Where' && row.expect.panel ===
      (scene.open?.includes(row.element) ? 'where' : 'session')), scene.id);
    const models = rows.filter(row => row.element.startsWith('model:'));
    assert.ok(models.length && models.every(row => row.expect.page === 'Models' && row.expect.model), scene.id);
    if (scene.open) {
      assert.ok(rows.some(row => row.element === 'projects' && row.expect.panel === 'where'), scene.id);
      assert.ok(rows.some(row => row.element.startsWith('detail-model:') && row.expect.page === 'Models'), scene.id);
      assert.equal(rows.some(row => row.element.startsWith('detail-where:')), scene.view === 'all', scene.id);
    }
  }
  for (const scene of list.scenes.filter(scene => scene.page === 'alerts' && scene.state === 'ready')) {
    const alerts = list.rows.filter(row => matches(row, scene) && row.element.startsWith('alert:'));
    assert.equal(alerts.length, 5, scene.id);
    assert.ok(alerts.every(row => row.expect.page === 'Quota' && row.expect['lamp:key-alert'] === 'off'), scene.id);
  }
});
