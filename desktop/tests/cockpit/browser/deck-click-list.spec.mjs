// SPDX-License-Identifier: MIT
// #2325: every row of the Deck's click list, in every scene it names, on the page the native Deck runs. The page is told
// `hardware=native`, so a hardware row arrives as the shell's own message and an LCD row as a mouse click on the glass.
// NativeDeckMountTests runs the same list through the real window on a Mac.
import { readFileSync } from 'node:fs';
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { deckClickFixture } from '../deck-click-fixture.mjs';
import { appearance, rawCommands, pageId, sessionId, shell } from '../fixture.mjs';
import { edgeClock } from '../te-edge-fixture.mjs';

const fixtures = new URL('../../../native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/Fixtures/', import.meta.url);
const { scenes, rows } = JSON.parse(readFileSync(new URL('deck-click-list.json', fixtures), 'utf8'));
const probe = readFileSync(new URL('deck-lcd-probe.js', fixtures), 'utf8');
const tiers = ['L', 'M', 'H', 'XH', 'MAX'];
const matches = (row, scene) => new RegExp('^(?:' + row.scenes + ')$').test(scene.id);
const rowsOf = scene => rows.filter(row => matches(row, scene));

/** The hardware the shell offers for this frame: DeckInput.canUse and DeckInput.tier(at:). */
function hardwareOf(frame) {
  const off = new Set(frame.disabled.map(part => part.partId)), lock = frame.inputLock;
  const usable = id => !off.has(id) && (!lock || !!lock.allowedParts?.includes(id));
  const keys = ['key-close', 'key-all', 'key-sub-1', 'key-sub-2', 'key-sub-3', 'key-sub-4', 'key-next', 'key-alert',
    'key-page-quota', 'key-page-usage', 'key-page-where', 'key-page-models', 'key-model-1', 'key-model-2', 'key-model-3', 'key-model-more'];
  return [...keys.filter(usable), ...usable('range-lever') ? [0, 1, 2].map(index => 'range-lever-' + index) : [],
    ...usable('knob') ? [...frame.previewTier ? ['knob-cap', 'knob-rim'] : [],
      ...tiers.filter(tier => !off.has('knob-tier-' + tier.toLowerCase())).flatMap(tier => [`tier-${tier}-lamp`, `tier-${tier}-label`])] : []];
}

async function openDeck(page, state) {
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(new Date(edgeClock));
  await page.addInitScript(() => {
    window.posted = [];
    window.webkit = { messageHandlers: { cockpit: { postMessage: raw => {
      const message = JSON.parse(raw);
      window.posted.push(message);
      if (message.type === 'hardwareFrame' && message.frame.focus) window.focusDirective = message.frame.focus;
    } } } };
  });
  await page.goto('/?skin=te&hardware=native&pageId=' + pageId);
  // The native test uses this exact response, including the fixture's engine verdicts.
  const send = rawCommands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw) || window.modelPlanCockpit.reject(), send(type, payload));
  const { data, detected } = deckClickFixture(state);
  const update = state === 'update' ? { teUpdateReminder: '00000000-0000-4000-8000-000000000123', teUpdateRead: false } : {};
  expect(await receive('load', { appearance: { ...appearance, theme: 'day', reduceMotion: true, teCanUpdate: true, ...update }, shell: { ...shell, range: '7d' } })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  expect(await receive('display', { data })).toBe(true);
  expect(await receive('detected', { tools: detected })).toBe(true);
  let pointerGen = 0;
  const message = event => send('hardware', { visible: true, occluded: false, key: true,
    input: { context: [pageId, sessionId, '41', 'epoch-z'].join('/'), viewRevision: 3, event } });
  /** The shell's messages, in one turn of the page. `bank2` marks one that is only sent while the second bank shows. */
  const input = async events => expect(await page.evaluate(list => list.every(({ raw, bank2 }) =>
    bank2 && document.querySelector('[data-role=page-index]')?.textContent !== '2/2' || window.modelPlanCockpit.receive(raw) === true),
  events.map(({ bank2, ...event }) => ({ raw: message(event), bank2 })))).toBe(true);
  /** The shell's answer to a focus request (DeckInput.choose): a hull part takes the focus from the web view, which WebKit
   *  tells the page as a blur of its window, and the shell confirms the move. */
  async function moveFocus() {
    const directive = await page.evaluate(() => {
      const asked = window.focusDirective;
      window.focusDirective = undefined;
      if (asked?.kind === 'focusRequest' && asked.partId !== 'lcd-main') window.dispatchEvent(new Event('blur'));
      return asked;
    });
    if (directive?.kind === 'focusRequest') await input([{ kind: 'focusChanged', partId: directive.partId }]);
  }
  const commit = partId => ({ kind: 'commit', partId, pointerGen: ++pointerGen });

  /** The glass and the frame as the list's `expect` names them, and what can be clicked. */
  async function read() {
    const { targets, hidden, shown, leads, back, focus, offsets } = JSON.parse(await page.evaluate(probe));
    const { frame, host } = await page.evaluate(() => {
      const quiet = ['scopeSelect', 'rangeSelect', 'deckTape', 'deckDetent', 'unreadAck'];
      const actions = window.posted.filter(message => message.type === 'action' && !quiet.includes(message.action));
      return { frame: window.posted.filter(message => message.type === 'hardwareFrame').at(-1).frame,
        host: actions.map(({ action, key, sources }) => [action, key, ...sources ?? []].filter(Boolean).join(' ')).join(', ') };
    });
    return { frame, targets, hidden, leads, back, focus, offsets, shown: { ...shown, host, range: String(frame.sliderPosition), tier: frame.currentTier ?? '', preview: frame.previewTier ?? '',
      ...Object.fromEntries(frame.lamps.map(lamp => ['lamp:' + lamp.partId.replace(/-lamp$/, ''), lamp.state])) } };
  }
  async function click(row) {
    const { event, target, element } = row;
    if (target === 'lcd') {
      let glass = await read();
      if (glass.hidden.includes(element) && glass.leads[element]) {
        await page.locator('[data-lead]').evaluateAll((rows, id) =>
          rows.find(row => row.dataset.lead === id).scrollIntoView({ block: 'nearest', inline: 'nearest' }), glass.leads[element]);
        glass = await read();
      }
      const point = glass.targets.find(item => item.element === element);
      expect(point, element + ' is on the glass').toBeTruthy();
      if (row.action === 'member') {
        expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('[data-lead]')?.dataset.member, point)).toBeTruthy();
      }
      await page.mouse.click(point.x, point.y);
      await page.mouse.move(0, 0);
    } else if (event === 'commit') await input([commit(target)]);
    else if (event.startsWith('slider:')) await input([{ kind: 'slider', partId: target, phase: 'committed', position: Number(event.slice(7)) }]);
    else if (event.startsWith('knob-step:')) await input([{ kind: 'knobStep', partId: target, tier: event.slice(10) }]);
    else if (event === 'return-current') {
      await input([{ kind: 'knobStep', partId: target, tier: (await read()).frame.currentTier }, { kind: 'knobPreviewExit', partId: target }]);
    } else expect(event, 'a press the shell answers without a message').toBe('none');
    await moveFocus();
  }
  let entered = false;
  /** From anywhere to the scene, by the same clicks a user has. */
  async function enter(scene) {
    await input([commit('key-page-quota'), commit('key-all'), { ...commit('key-next'), bank2: true },
      { kind: 'slider', partId: 'range-lever', phase: 'committed', position: 0 },
      ...scene.page === 'alerts' ? [] : [commit('key-page-' + scene.page)],
      ...scene.view === 'all' ? [] : [commit(scene.view.replace('tool', 'key-sub'))]]);
    await moveFocus();
    // #2119: the chosen model stays across page and subscription changes, so the way back also chooses the view's first
    // model again. The first entry presses nothing, so what the page opens with is still checked.
    if (entered && (await read()).shown['lamp:key-model-1'] === 'off') {
      await input([commit('key-model-1')]);
      await moveFocus();
      if (scene.page !== 'models' && (await read()).shown.panel === 'tier-comparison') {
        await input([commit('key-model-1')]);
        await moveFocus();
      }
    }
    entered = true;
    if (scene.page === 'alerts') { await input([commit('key-alert')]); await moveFocus(); }
    for (const element of scene.open ?? []) {
      const base = scenes.find(item => item.id === [scene.page, scene.view, scene.state].join('/'));
      const row = rowsOf(base).find(item => item.element === element);
      expect(row, `${scene.id} opens with a listed click`).toBeTruthy();
      await click(row);
    }
    await page.evaluate(() => { window.posted = window.posted.filter(message => message.type === 'hardwareFrame').slice(-1); });
    return read();
  }
  return { click, enter, read };
}

const picked = (state, keys) => Object.fromEntries(keys.map(key => [key, state[key]]));

for (const scene of scenes) {
  test(`Deck click list: ${scene.id}`, async ({ page }) => {
    test.slow();
    const deck = await openDeck(page, scene.state);
    const start = await deck.enter(scene);
    if (scene.id === 'quota/all/ready') {
      expect(start.shown).toMatchObject({ range: '0', tapeRange: 'today' });
    }
    const listed = rowsOf(scene);
    // Both ways: a clickable part or glass element without a row fails, and so does a row without its element.
    // A clipped row still needs a listed click and a real hit point after scrolling.
    expect(listed.map(row => row.element).sort())
      .toEqual([...hardwareOf(start.frame), ...start.targets.map(item => item.element), ...start.hidden].sort());
    expect(start.hidden.filter(name => !start.leads[name]), 'a control that cannot be reached').toEqual([]);
    expect(start.back).toBe('');
    for (const row of listed) await test.step(`${row.element}: ${row.visibleChange}`, async () => {
      const before = await deck.enter(scene);
      expect.soft(before.shown, `${row.element}: the scene is the same again`).toEqual(start.shown);
      await deck.click(row);
      const destination = await deck.read();
      const after = destination.shown;
      if (!row.expect || row.dead) { expect.soft(after, `${row.element}: nothing changes`).toEqual(before.shown); return; }
      const wanted = Object.fromEntries(Object.entries(row.expect).map(([key, value]) =>
        [key, value === '*' && after[key] !== before.shown[key] ? after[key] : value]));
      expect.soft(picked(after, Object.keys(wanted)), `${row.element}: ${row.visibleChange}`).toEqual(wanted);
      expect.soft(picked(before.shown, Object.keys(wanted)), `${row.element}: the change was not there before`).not.toEqual(wanted);
      if (before.leads[row.element]) {
        const scope = scene.view === 'all' ? 'All' : before.shown.tool;
        const origin = scene.page === 'alerts' || scene.id.endsWith('+alerts') ? 'Alerts' : before.shown.page + ' · ' + scope;
        expect(destination.back).toBe('Back to ' + origin);
        await deck.click({ target: 'lcd', element: 'back' });
        const returned = await deck.read();
        const restored = ['page', 'tool', 'bank', 'range', 'lamp:key-alert'];
        expect(returned.back).toBe('');
        expect(returned.focus).toBe(before.leads[row.element]);
        expect(picked(returned.shown, restored)).toEqual(picked(before.shown, restored));
      }
    });
  });
}
