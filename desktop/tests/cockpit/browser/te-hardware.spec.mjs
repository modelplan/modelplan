// SPDX-License-Identifier: MIT
// P2-18: the TE page in native mode. One script runs twice: with real pointer and keyboard events on the web body, and with the
// te-hardware v1 inputs the Swift shell sends (schema/te-hardware/v1). The page must reach the same state after every step.
import { readFileSync } from 'node:fs';
import { expect, test } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { scenes } from '../../../cockpit/tools/te-proto-diff-scenes.mjs';
import { FIXTURES } from '../fidelity/fixtures.mjs';
import { appearance, commands, pageId, shell } from '../fixture.mjs';
import { withEffortComparisons, withFiveEffortSessions, withoutCurrentEfforts } from '../te-comparison-fixture.mjs';
import { edgeCountsShown, edgePageLamps } from '../native-values.mjs';
import { countTools, teEdgeFixture } from '../te-edge-fixture.mjs';

const NOW = new Date('2026-11-04T12:00:00Z');
test.use({ timezoneId: 'UTC' });

const layout = JSON.parse(readFileSync(new URL('../../../shared/te/layout/deck.layout.json', import.meta.url)));
const partIds = new Set(layout.surfaces.flatMap(surface => surface.parts.map(part => part.id)));
const TIERS = ['L', 'M', 'H', 'XH', 'MAX'];
const PARTS = { 'key-close': ['te-close'], 'key-all': ['te-all'], 'key-sub-1': ['te-subscription', 0], 'key-sub-2': ['te-subscription', 1],
  'key-sub-3': ['te-subscription', 2], 'key-sub-4': ['te-subscription', 3], 'key-next': ['te-next'], 'key-alert': ['te-alert'],
  'key-page-quota': ['te-page-key', 0], 'key-page-usage': ['te-page-key', 1], 'key-page-where': ['te-page-key', 2], 'key-page-models': ['te-page-key', 3],
  'key-model-1': ['te-model-key', 0], 'key-model-2': ['te-model-key', 1], 'key-model-3': ['te-model-key', 2], 'key-model-more': ['te-model-key', 3],
  'key-range-today': ['te-range-key', 0], 'key-range-7d': ['te-range-key', 1], 'key-range-30d': ['te-range-key', 2], knob: ['te-dial'] };

const fixture = name => {
  const { scene, mut } = FIXTURES[name === 'knob' ? 'normal' : name].skin;
  const made = scenes[scene]();
  const data = mut ? mut(made.data) : made.data;
  // The drag tests need the five-effort model at H in All and in both subscriptions they switch between.
  if (name === 'knob') withFiveEffortSessions(data);
  return { data: data.details?.publication ? withEffortComparisons(data) : data, load: made.load ?? {} };
};

/** Mounts the built page as main.ts does. `native` hands the skin a port; frames and their cause land in window.frames. */
async function open(page, { native, name = 'normal', load = {}, data: given, throughBridge = false }) {
  const { data, load: sceneLoad } = fixture(name);
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(NOW);
  await page.goto('/');
  await page.evaluate(async ({ native, pageId, throughBridge }) => {
    const [{ CockpitBridge }, { deckModel }, { createTESkin }] = await Promise.all(
      ['/src/bridge.js', '/src/deck-model.js', '/src/skins/te/index.js'].map(path => import(path)));
    window.sent = []; window.frames = [];
    const root = document.getElementById('cockpit');
    const skin = createTESkin(native ? { frame: (frame, input) => window.frames.push(structuredClone({ frame, input })) } : undefined);
    let bridge;
    const mounted = skin.mount(root, { action: (...call) => bridge.action(...call), acknowledge: ids => bridge.acknowledgeCautions(ids), pin() {}, plugins: {} });
    bridge = new CockpitBridge(pageId, location.origin, raw => window.sent.push(JSON.parse(raw)),
      {
        ...mounted.view, hardware: throughBridge ? skin.hardware : undefined,
        render: (data, now) => skin.render(deckModel(data, now)),
      }, () => crypto.randomUUID());
    root.addEventListener('cockpit-deadline', () => bridge.deadlineChanged());
    bridge.documentHidden(false); bridge.ready();
    window.receive = raw => bridge.receive(raw, { origin: location.origin, isMainFrame: true }) || bridge.lastReject;
    window.hardware = skin.hardware;
  }, { native, pageId, throughBridge });
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.receive(raw), send(type, payload));
  expect(await receive('load', { appearance: { ...appearance, theme: 'day' }, shell, ...sceneLoad, ...load })).toBe(true);
  if (native && !throughBridge) await page.evaluate(() => window.hardware.view('deck-1', 3));
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  expect(await receive('display', { data: given ?? data })).toBe(true);
  await page.evaluate(() => document.fonts.ready);
  // The web body zooms in when it opens; a position read before the end of that is a few points off.
  await page.evaluate(() => Promise.all(document.querySelector('[data-role=te-deck]').getAnimations().map(animation => animation.finished)));
  let gen = 0, sequence = 100;
  const input = (event, view = {}) => page.evaluate(message => window.hardware.receive(message), { context: 'deck-1', viewRevision: 3, ...view, event });
  const part = id => page.locator('[data-role=' + PARTS[id][0] + ']').nth(PARTS[id][1] ?? 0);
  const keyEvent = (key, modifiers = []) => ({ kind: 'key', key, code: key.length === 1 ? 'Key' + key.toUpperCase() : key, modifiers, isRepeat: false });
  const centre = async id => { const box = await part(id).boundingBox(); return [box.x + box.width / 2, box.y + box.height / 2]; };
  const web = {
    press: async id => { await page.mouse.move(...await centre(id)); await page.mouse.down(); },
    release: () => page.mouse.up(),
    // A real cancel ends in no click. WebKit offers no trusted pointercancel here, so the pointer leaves the key instead.
    cancel: async () => { await page.mouse.move(2, 2); await page.mouse.up(); },
    key: (key, modifiers = []) => page.keyboard.press([...modifiers.map(name => name[0].toUpperCase() + name.slice(1)), key].join('+')),
    range: index => part(['key-range-today', 'key-range-7d', 'key-range-30d'][index]).click(),
    // 26 pt a detent on the web dial.
    drag: async steps => {
      const [x, y] = await centre('knob');
      await page.mouse.move(x, y); await page.mouse.down();
      await page.mouse.move(x, y - 26 * steps, { steps: 4 }); await page.mouse.up();
    },
    tier: index => page.locator('[data-role=te-detent-key]').nth(index).click(),
    holdStart: async () => {
      await web.press('knob');
      // Headless WebKit can leave the document animation pending while the pointer stays down.
      // Advance the real hold animation and let its finish event update the Deck.
      await part('knob').evaluate(knob => {
        const hold = knob.getAnimations().find(animation => animation.effect?.getComputedTiming().endTime === 260);
        hold?.finish();
      });
      await expect.poll(() => view(page)).toBe('H');
    },
    holdEnd: () => page.mouse.up(),
    exit: async () => page.mouse.click(...await centre('knob')),
  };
  let held;
  const shellSide = {
    press: async id => { held = { id, gen: ++gen }; },
    release: () => input({ kind: 'commit', partId: held.id, pointerGen: held.gen }),
    cancel: () => input({ kind: 'cancel', partId: held.id, pointerGen: held.gen, reason: 'pointerCancel' }),
    key: (key, modifiers) => input(keyEvent(key, modifiers)),
    range: async position => { await input({ kind: 'slider', partId: 'range-lever', phase: 'detentCrossed', position }); await input({ kind: 'slider', partId: 'range-lever', phase: 'committed', position }); },
    drag: async steps => {
      const pointerGen = ++gen, at = TIERS.indexOf(await view(page));
      const drag = (phase, tier) => input({ kind: 'knobDrag', partId: 'knob', pointerGen, mode: 'capCentre', phase, ...(tier ? { tier } : {}) });
      await drag('began');
      for (let step = 1; step <= steps; step++) await drag('changed', TIERS[at + step]);
      await drag('ended', TIERS[at + steps]);
    },
    tier: async index => {
      // A press on the real label is a return, which the shell finishes with previewEnded.
      const tier = TIERS[index];
      const { currentTier, previewTier } = await lastFrame(page);
      await input({ kind: 'knobStep', partId: 'knob', tier });
      if (tier === currentTier && previewTier) await shellSide.exit();
    },
    // The tier the knob machine reports with a hold is not sent: it could bring a preview back that the page has dropped meanwhile.
    holdStart: () => input({ kind: 'knobHold', partId: 'knob', phase: 'started' }),
    holdEnd: () => input({ kind: 'knobHold', partId: 'knob', phase: 'ended' }),
    exit: () => input({ kind: 'knobPreviewExit', partId: 'knob' }),
  };
  // The web body asks for the close only after its closing motion, the shell's page at once: wait for it before reading what was asked.
  const closeAsked = () => expect.poll(() => page.evaluate(() => window.sent.filter(message => message.action === 'close').length)).toBe(1);
  return { receive, send, input, keyEvent, do: { ...(native ? shellSide : web), closeAsked }, nextGen: () => ++gen };
}

const lastFrame = page => page.evaluate(() => window.frames.at(-1)?.frame);
const view = async page => {
  const frame = await lastFrame(page);
  return frame ? frame.previewTier ?? frame.currentTier ?? null :
    page.evaluate(() => document.querySelector('[data-role=te-detent].current')?.textContent ?? null);
};

/** What the user would see and the host was asked: from the web body's DOM, or from the last frame. The glass is read the same way in both. */
async function trace(page) {
  return page.evaluate(({ parts, tiers }) => {
    const root = document.querySelector('[data-role=te-deck]'), frame = window.frames.at(-1)?.frame;
    const element = ([role, index = 0]) => root.querySelectorAll('[data-role=' + role + ']')[index];
    const text = selector => root.querySelector(selector).innerText.replace(/\s+/g, ' ').trim();
    const lit = {}, off = [];
    let current = null, preview = null, resting = null, range;
    if (frame) {
      for (const { partId, state, breathing } of frame.lamps) lit[partId.replace(/-lamp$/, '')] = state + (breathing ? ' breathing' : '');
      for (const { partId } of frame.disabled) if (parts[partId]) off.push(partId);
      current = frame.currentTier ?? null; preview = frame.previewTier ?? null; range = frame.sliderPosition;
      // NativeDeckMount rests the knob on the same tiers in this order.
      if (!frame.disabled.some(({ partId }) => partId === 'knob')) resting = preview ?? current ?? frame.recommendedTier ?? frame.fallbackTier ?? null;
    } else {
      // The colours the body really paints, so a wrong rule in the frame cannot hide behind the same attribute.
      const orange = 'rgb(223, 96, 76)', white = ['rgb(240, 240, 236)', 'rgb(246, 246, 242)'];
      for (const [id, place] of Object.entries(parts)) {
        const button = element(place);
        if (button.disabled) off.push(id);
        if (id === 'knob' || id === 'key-close' || id.startsWith('key-range-')) continue;
        // The frame sends no lamp for an empty place, so there is none to compare.
        if (button.disabled && /^key-(sub|model)-/.test(id)) continue;
        const own = button.querySelector('.te-running-lamp, .te-reminder-lamp');
        const style = own ? getComputedStyle(own) : getComputedStyle(button, '::after');
        const colour = style.backgroundColor;
        lit[id] = (colour === orange || style.backgroundImage.includes(orange) ? 'orange' : white.includes(colour) ? 'white' : 'off') + (own?.getAnimations().length ? ' breathing' : '');
      }
      const shown = root.querySelector('[data-role=te-detent].current')?.textContent ?? null;
      if (!element(parts.knob).disabled) {
        current = root.querySelector('[data-role=te-detent].observed')?.textContent ?? null;
        // The index also rests on a recommended or fallback tier when no current effort is known. The body marks a preview itself.
        preview = root.querySelector('[data-role=te-detent-key][data-preview=true]') ? shown : null;
        resting = shown;
      }
      range = ['key-range-today', 'key-range-7d', 'key-range-30d'].findIndex(id => element(parts[id]).getAttribute('aria-pressed') === 'true');
    }
    if (![null, ...tiers].includes(current)) throw Error('unknown tier ' + current);
    const handle = root.querySelector('[data-role=tape-handle]');
    return { lit, off: off.sort(), current, preview, resting, range, top: text('.te-top'), lower: text('.te-lower'), dot: root.querySelector('[data-role=te-dot]').textContent,
      tape: handle && !handle.hidden ? handle.style.left : null,
      // The haptic is the native knob's own in native mode.
      asked: window.sent.filter(message => message.type === 'action' && message.action !== 'deckDetent').map(({ action, key }) => key === undefined ? action : action + ':' + key) };
  }, { parts: PARTS, tiers: TIERS });
}

/** The scripted interactions of the fidelity harness (#1798, desktop/tests/cockpit/fidelity/scenarios.mjs) and the cases P2-18 adds. */
const SCRIPTS = {
  'press and release a subscription key': ['normal', async (t, at) => { await t.press('key-sub-2'); await t.release(); await at('selected'); await t.press('key-all'); await t.release(); await at('all again'); }],
  'press cancelled': ['normal', async (t, at) => { await t.press('key-sub-2'); await t.cancel(); await at('after cancel'); await t.press('key-sub-3'); await t.release(); await at('next press works'); }],
  'turn the key page': ['multi-page', async (t, at) => { for (const label of ['page 2', 'page 1']) { await t.press('key-next'); await t.release(); await at(label); } }],
  'page change during a press': ['normal', async (t, at) => {
    await t.press('key-sub-2'); await t.key('2', ['meta']); await at('usage page while held'); await t.release(); await at('released on the new page');
    await t.press('key-sub-4'); await t.key('l'); await at('reminders while held'); await t.release(); await at('release dismisses reminders');
    // Nothing is left to leave, so this Esc closes the Deck (#2624).
    await t.key('Escape'); await t.closeAsked(); await at('close asked');
  }],
  'drag two detents, hold to compare, release': ['knob', async (t, at) => {
    await t.drag(1); await at('one detent'); await t.holdStart(); await at('held'); await t.holdEnd(); await at('back to the preview'); await t.exit(); await at('current');
    await t.drag(2); await at('two detents'); await t.tier(0); await at('label L'); await t.tier(2); await at('label of the current tier');
  }],
  'page change while holding to compare': ['knob', async (t, at) => {
    await t.drag(1); await t.holdStart(); await t.key('2', ['meta']); await at('usage page while held'); await t.holdEnd(); await at('released');
  }],
  'every key, the range and the reminder list': ['warning', async (t, at) => {
    for (const id of ['key-page-usage', 'key-page-where', 'key-page-models', 'key-page-quota', 'key-alert', 'key-alert', 'key-model-1', 'key-sub-4', 'key-page-usage']) {
      await t.press(id); await t.release(); await at(id);
    }
    for (const index of [2, 0, 1]) { await t.range(index); await at('range ' + index); }
  }],
  'keyboard': ['knob', async (t, at) => {
    for (const key of ['ArrowRight', 'Enter', 'ArrowLeft', 'Escape', 'l', 'Escape', '2', 'ArrowDown', 'ArrowUp', '0', 'q', 't']) { await t.key(key); await at(key); }
    await t.key('4', ['meta']); await at('command 4');
  }],
  ...Object.fromEntries(['pending-consent', 'read-failed', 'stale', 'exhausted'].map(name => ['the ' + name + ' state', [name, async (t, at) => {
    for (const id of ['key-sub-1', 'key-alert', 'key-all']) { await t.press(id); await t.release(); await at(id); }
  }]])),
};

test('#2608 line 3: the steady activity lamp choice reaches the native lamps', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const { receive } = await open(page, { native: true });
  const breathing = async () => (await lastFrame(page)).lamps.filter(lamp => lamp.breathing).length;
  await expect.poll(breathing).toBeGreaterThan(0);
  expect(await receive('appearance', { ...appearance, theme: 'day', teSteadyLamp: true })).toBe(true);
  await expect.poll(breathing).toBe(0);
});

for (const [title, [name, script]] of Object.entries(SCRIPTS)) {
  test('same states on the web body and the native shell: ' + title, async ({ page }) => {
    const run = async native => {
      const side = await open(page, { native, name }), steps = [['rest', await trace(page)]];
      await script(side.do, async label => steps.push([label, await trace(page)]));
      return steps;
    };
    const web = await run(false), native = await run(true);
    expect(new Set(web.map(([, state]) => JSON.stringify(state))).size).toBeGreaterThan(1);
    expect(native).toEqual(web);
  });
}

test('close asks the host once, on commit, and leaves the opening and closing to the shell', async ({ page }) => {
  const { input, nextGen } = await open(page, { native: true });
  expect(await page.evaluate(() => document.querySelector('[data-role=te-deck]').getAnimations().length)).toBe(0);
  const closes = () => page.evaluate(() => window.sent.filter(message => message.action === 'close').length);
  const pointerGen = nextGen();
  await input({ kind: 'cancel', partId: 'key-close', pointerGen, reason: 'slidOff' });
  expect(await input({ kind: 'commit', partId: 'key-close', pointerGen })).toBe(false);
  expect(await closes()).toBe(0);
  await input({ kind: 'commit', partId: 'key-close', pointerGen: nextGen() });
  expect(await closes()).toBe(1);
});

// The web body rewrites its page, model and range keys on every repaint, so a press held across one ends without a click there.
// The shell holds the press itself: its commit counts.
test('a page key held across a repaint still acts', async ({ page }) => {
  const { input, keyEvent } = await open(page, { native: true });
  await input(keyEvent('3'));
  expect(await input({ kind: 'commit', partId: 'key-page-where', pointerGen: 1 })).toBe(true);
  const { lamps } = await lastFrame(page);
  expect(lamps.filter(lamp => lamp.state === 'orange').map(lamp => lamp.partId)).toEqual(['key-sub-3-lamp', 'key-page-where-lamp', 'key-model-1-lamp']);
  // A pointer sequence that ends later, after the key acted at press-down, changes nothing more.
  await input({ kind: 'cancel', partId: 'key-page-where', pointerGen: 1, reason: 'lostCapture' });
  expect((await lastFrame(page)).lamps).toEqual(lamps);
});

// The web body used to rewrite its page, model and range keys on every repaint; a press held across one ended on a node that was
// gone, so it never clicked.
test('web body: a key held across a repaint still acts', async ({ page }) => {
  const { receive, do: t } = await open(page, { native: false, name: 'multi-page' });
  const repaint = () => receive('appearance', { ...appearance, theme: 'night' });
  const usage = page.locator('[data-role=te-page-key]').nth(1);
  await t.press('key-page-usage'); await repaint(); await t.release();
  await expect(usage).toHaveAttribute('aria-pressed', 'true');
  const before = await trace(page);
  await t.press('key-next'); await repaint(); await t.release();
  expect((await trace(page)).top).not.toBe(before.top);
  const models = page.locator('[data-role=te-model-key]');
  await t.press('key-model-2'); await repaint(); await t.release();
  await expect(models.nth(1)).toHaveAttribute('aria-pressed', 'true');
});

// The page turn wiped the whole screen, black glass and frame included, and the aluminium plate flashed behind it.
test('web body: a page turn wipes what is drawn on the glass, not the glass', async ({ page }) => {
  await page.addInitScript(() => {
    window.animated = [];
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (keyframes, options) {
      if (keyframes.some?.(frame => 'clipPath' in frame)) window.animated.push(this.dataset.role ?? this.className);
      return animate.call(this, keyframes, options);
    };
  });
  const { do: t } = await open(page, { native: false });
  await t.press('key-page-usage'); await t.release();
  await expect(page.locator('[data-role=te-page-key]').nth(1)).toHaveAttribute('aria-pressed', 'true');
  const wiped = await page.evaluate(() => window.animated);
  expect(wiped.length).toBeGreaterThan(0);
  expect(wiped).not.toContain('te-screen');
  expect(await page.evaluate(() => document.querySelector('[data-role=te-screen]').getAnimations().length)).toBe(0);
});

// Each piece is clipped to its own box, but the title's white bar stands 7 px outside it: it flashed for the whole wipe.
test('web body: halfway through a page turn the bar left of the title is not clipped', async ({ page }) => {
  await page.addInitScript(() => {
    window.frozen = [];
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (keyframes, options) {
      const animation = animate.call(this, keyframes, options);
      if (keyframes.some?.(frame => 'clipPath' in frame)) { animation.pause(); animation.currentTime = 80; window.frozen.push(animation); }
      return animation;
    };
  });
  const { do: t } = await open(page, { native: false });
  await t.press('key-page-usage'); await t.release();
  await expect(page.locator('[data-role=te-page-key]').nth(1)).toHaveAttribute('aria-pressed', 'true');
  const clip = await page.evaluate(() => {
    const title = document.querySelector('.te-screen > .te-top > .te-screen-title');
    const bar = getComputedStyle(title, '::before');
    return { clip: getComputedStyle(title).clipPath, barLeft: bar.left, frozen: window.frozen.length };
  });
  expect(clip.frozen).toBeGreaterThan(0);
  expect(clip.barLeft).toBe('-7px');
  // The box reaches 30 px past each side, so a bar 7 px outside is inside it.
  expect(clip.clip).toMatch(/^inset\(0px -30px/);
});

// The prototype keeps the old page under the wipe; today it vanished first and the glass showed black.
test('web body: during a page turn the old page stays under the wipe and is gone after it', async ({ page }) => {
  await page.addInitScript(() => {
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (keyframes, options) {
      const animation = animate.call(this, keyframes, options);
      if (keyframes.some?.(frame => 'clipPath' in frame)) { animation.pause(); animation.currentTime = 40; }
      return animation;
    };
  });
  const { do: t } = await open(page, { native: false });
  await t.press('key-page-usage'); await t.release();
  await expect(page.locator('[data-role=te-page-key]').nth(1)).toHaveAttribute('aria-pressed', 'true');
  const ghost = await page.evaluate(() => { const g = document.querySelector('.te-screen > .te-ghost'); return g && { text: g.textContent.includes('%') || g.textContent.length > 0, hidden: g.getAttribute('aria-hidden'), z: getComputedStyle(g).zIndex, events: getComputedStyle(g).pointerEvents }; });
  expect(ghost).toMatchObject({ hidden: 'true', z: '-1', events: 'none' });
  await page.evaluate(() => document.getAnimations().forEach(animation => { try { animation.play(); animation.finish(); } catch { animation.cancel(); } }));
  await expect(page.locator('.te-ghost')).toHaveCount(0);
});

// The drag compared only the model, so another subscription that shows the same model let it carry on with the old ladder.
test('web body: a knob drag ends when the subscription changes, though the model is the same', async ({ page }) => {
  await open(page, { native: false, name: 'knob' });
  const shown = () => page.evaluate(() => document.querySelector('[data-role=te-detent].current')?.textContent);
  const observed = () => page.evaluate(() => document.querySelector('[data-role=te-detent].observed')?.textContent);
  const box = await page.locator('[data-role=te-dial]').boundingBox();
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y); await page.mouse.down();
  await page.mouse.move(x, y - 26, { steps: 3 });
  expect(await shown()).toBe('XH');
  expect(await observed()).toBe('H');
  const selectedModel = () => page.locator('[data-role=te-model-key][aria-pressed=true]').innerText();
  const model = await selectedModel();
  await page.keyboard.press('2');
  expect(await selectedModel()).toBe(model);
  expect(await observed()).toBe('H');
  expect(await shown()).toBe(await observed());
  await page.mouse.move(x, y - 52, { steps: 3 });
  expect(await shown()).toBe(await observed());
  await page.mouse.up();
  expect(await shown()).toBe(await observed());
});

test('after Settings leaves another app active, a visible Deck still takes Close', async ({ page }) => {
  const { receive, keyEvent } = await open(page, { native: true, name: 'multi-page', throughBridge: true });
  const { context, viewRevision } = await lastFrame(page);
  const hardware = (event, key) => receive('hardware', {
    visible: true, occluded: false, key, input: { context, viewRevision, event },
  });
  const commit = (partId, pointerGen) => ({ kind: 'commit', partId, pointerGen });
  expect(await receive('appearance', { ...appearance, teTour: true })).toBe(true);
  expect(await hardware(keyEvent('Escape'), true)).toBe(true);
  expect((await lastFrame(page)).tour).toBeUndefined();
  for (const [index, part] of ['key-page-usage', 'key-range-30d', 'key-alert', 'key-alert'].entries()) {
    expect(await hardware(commit(part, index + 1), true)).toBe(true);
  }
  expect(await receive('visibility', { visible: true, occluded: false, key: false })).toBe(true);
  expect(await hardware({ kind: 'focusChanged', partId: 'key-close' }, false)).toBe(true);
  const closes = () => page.evaluate(() => window.sent.filter(message => message.action === 'close').length);
  expect(await closes()).toBe(0);
  expect(await hardware(commit('key-close', 5), false)).toBe(true);
  expect(await closes()).toBe(1);
  expect(await hardware(commit('key-close', 5), false)).toBe('hardware.refused');
  expect(await hardware(keyEvent('w', ['meta']), false)).toBe(true);
  expect(await closes()).toBe(2);
  expect(await receive('hardware', { visible: false, occluded: true, key: false,
    input: { context, viewRevision, event: commit('key-close', 6) } })).toBe('hardware.closeRefused');
  expect(await hardware(commit('key-close', 6), true)).toBe('hardware.refused');
  expect(await closes()).toBe(2);
});

test('a replayed sequence neither presses twice nor changes the state', async ({ page }) => {
  const { send, keyEvent } = await open(page, { native: true, name: 'multi-page', throughBridge: true });
  const { context, viewRevision } = await lastFrame(page);
  const packet = event => send('hardware', {
    visible: true, occluded: false, key: true, input: { context, viewRevision, event },
  });
  const deliver = raw => page.evaluate(message => window.receive(message) === true, raw);
  const take = async event => {
    const raw = packet(event);
    expect(await deliver(raw), event.kind).toBe(true);
    return raw;
  };
  const replay = async (...packets) => {
    const before = await trace(page);
    const counts = () => page.evaluate(() => [window.frames.length, window.sent.length]);
    const lengths = await counts();
    for (const raw of packets) expect(await deliver(raw)).toBe(false);
    expect(await counts()).toEqual(lengths);
    expect(await trace(page)).toEqual(before);
  };

  const commit = (partId, pointerGen) => ({ kind: 'commit', partId, pointerGen });
  const slider = position => ({ kind: 'slider', partId: 'range-lever', phase: 'committed', position });
  const next = commit('key-next', 1);
  const usage = commit('key-page-usage', 2);
  const nextPacket = await take(next);
  const usagePacket = await take(usage);
  const cancelPacket = await take({ kind: 'cancel', partId: 'key-close', pointerGen: 3, reason: 'escape' });
  const monthPacket = await take(slider(2));
  expect(await trace(page)).toMatchObject({ lit: { 'key-page-usage': 'orange' }, range: 2 });
  await replay(nextPacket, usagePacket, cancelPacket, monthPacket, packet(next), packet(usage));

  const alerts = commit('key-alert', 4);
  const alertsPacket = await take(alerts);
  const reminders = page.locator('[data-role=te-reminder-list]');
  await expect(reminders).toBeVisible();
  // Replaying the alert toggle would close or acknowledge the open list. Check both wire and pointer replay.
  await replay(alertsPacket, packet(alerts));

  const close = commit('key-close', 5);
  const openState = await trace(page);
  const closePacket = await take(close);
  const closing = await trace(page);
  expect(closing.asked.filter(action => action === 'close')).toEqual(['close']);
  expect(closing.lower).toEqual(openState.lower);
  await replay(closePacket, packet(close));
  const escapePacket = await take(keyEvent('Escape'));
  await expect(reminders).toHaveCount(0);

  // The same press stays spent even after the overlay is gone.
  await replay(closePacket, packet(close));
  await take(commit('key-page-models', 6));
  await take(slider(1));
  expect(await trace(page)).toMatchObject({ lit: { 'key-page-models': 'orange' }, range: 1 });
  await replay(monthPacket, escapePacket);

  await take(commit('key-alert', 7));
  await expect(reminders).toBeVisible();
  await replay(escapePacket);
  await take(keyEvent('Escape'));
  await take(commit('key-close', 8));
  expect((await trace(page)).asked.filter(action => action === 'close')).toEqual(['close', 'close']);
});

test('a cancelled knob drag returns to the preview it started from and its leftovers do not count', async ({ page }) => {
  const { input } = await open(page, { native: true, name: 'knob' });
  const drag = (pointerGen, phase, tier) => input({ kind: 'knobDrag', partId: 'knob', pointerGen, mode: 'rim', phase, ...(tier ? { tier } : {}) });
  await input({ kind: 'knobStep', partId: 'knob', tier: 'XH' });
  for (const [gen, cancel] of [[1, () => drag(1, 'cancelled')], [2, () => input({ kind: 'cancel', partId: 'knob', pointerGen: 2, reason: 'windowResignedKey' })]]) {
    await drag(gen, 'began'); await drag(gen, 'changed', 'MAX');
    expect((await lastFrame(page)).previewTier).toBe('MAX');
    await cancel();
    expect(await lastFrame(page)).toMatchObject({ currentTier: 'H', previewTier: 'XH' });
    expect(await drag(gen, 'ended', 'MAX')).toBe(false);
    expect((await lastFrame(page)).previewTier).toBe('XH');
  }
  // The subject changes under a drag: the old preview does not come back.
  await drag(3, 'began'); await drag(3, 'changed', 'L');
  await input({ kind: 'key', key: '2', code: 'Digit2', modifiers: [], isRepeat: false });
  await drag(3, 'cancelled');
  expect((await lastFrame(page)).previewTier).toBeUndefined();
  // Also when the drag had already turned back to the current tier.
  await input({ kind: 'knobStep', partId: 'knob', tier: 'XH' });
  await drag(4, 'began'); await drag(4, 'changed', 'H');
  await input({ kind: 'key', key: '4', code: 'Digit4', modifiers: [], isRepeat: false });
  expect(await drag(4, 'cancelled')).toBe(false);
  expect((await lastFrame(page)).previewTier).toBeUndefined();
});

test('a knob drag is over once its subject changed, also when the page is back on it before the next drag event', async ({ page }) => {
  const { receive, input, keyEvent } = await open(page, { native: true, name: 'knob' });
  const drag = (pointerGen, phase, tier) => input({ kind: 'knobDrag', partId: 'knob', pointerGen, mode: 'rim', phase, ...(tier ? { tier } : {}) });
  await input(keyEvent('2')); await input(keyEvent('0'));
  const other = await page.evaluate(() => window.sent.find(message => message.action === 'scopeSelect' && message.key !== 'all').key);
  const away = {
    'shell keys': async () => { await input(keyEvent('2')); await input(keyEvent('0')); },
    'hull keys': async gen => { await input({ kind: 'commit', partId: 'key-sub-2', pointerGen: gen + 1 }); await input({ kind: 'commit', partId: 'key-all', pointerGen: gen + 2 }); },
    'page keys': async () => { await page.keyboard.press('2'); await page.keyboard.press('0'); },
    'host scope': async () => { for (const [scope, scopeRevision] of [[other, 1], ['all', 2]]) expect(await receive('shell', { ...shell, scope, scopeRevision })).toBe(true); },
  };
  let gen = 10;
  for (const [how, change] of Object.entries(away)) for (const late of ['cancelled', 'changed', 'ended', 'cancel']) {
    const label = how + ', ' + late;
    await input({ kind: 'knobStep', partId: 'knob', tier: 'XH' });
    await drag(gen, 'began'); await drag(gen, 'changed', 'H');
    const before = await lastFrame(page);
    expect(before, label).toMatchObject({ currentTier: 'H', previewTier: 'H' });
    await change(gen);
    if (late === 'cancel') await input({ kind: 'cancel', partId: 'knob', pointerGen: gen + 3, reason: 'windowResignedKey' });
    else expect(await drag(gen, late, late === 'cancelled' ? undefined : 'MAX'), label).toBe(false);
    expect((await lastFrame(page)).previewTier, label).toBeUndefined();
    gen += 10;
  }
});

test('a tier reported while A/B is held is not a choice', async ({ page }) => {
  const { input } = await open(page, { native: true, name: 'knob' });
  for (const event of [{ kind: 'knobStep', tier: 'XH' }, { kind: 'knobHold', phase: 'started' }, { kind: 'knobStep', tier: 'H' }, { kind: 'knobHold', phase: 'ended' }]) {
    expect(await input({ partId: 'knob', ...event })).toBe(true);
  }
  expect((await lastFrame(page)).previewTier).toBe('XH');
});

test('inputs for another view are refused, and a frame carries the view it was drawn for', async ({ page }) => {
  const { input, send } = await open(page, { native: true });
  await input({ kind: 'commit', partId: 'key-sub-2', pointerGen: 1 });
  const late = await lastFrame(page);
  expect(late).toMatchObject({ context: 'deck-1', viewRevision: 3 });
  expect(late.lamps.find(lamp => lamp.partId === 'key-sub-2-lamp').state).toBe('orange');
  // The barrier arrives while a key is held: its commit still names the old view.
  expect(await page.evaluate(raw => window.receive(raw), JSON.stringify({ ...JSON.parse(send('clear')), viewRevision: '4' }))).toBe(true);
  await page.evaluate(() => window.hardware.view('deck-1', 4));
  const cleared = await lastFrame(page);
  expect(cleared.viewRevision).toBe(4);
  expect(cleared.lamps.filter(lamp => lamp.state !== 'off').map(lamp => lamp.partId)).toEqual(['key-all-lamp', 'key-page-quota-lamp']);
  expect(await input({ kind: 'commit', partId: 'key-page-usage', pointerGen: 2 })).toBe(false);
  expect(await input({ kind: 'commit', partId: 'key-page-usage', pointerGen: 2 }, { context: 'deck-0', viewRevision: 4 })).toBe(false);
  expect(await lastFrame(page)).toEqual(cleared);
  expect(await input({ kind: 'commit', partId: 'key-page-usage', pointerGen: 2 }, { viewRevision: 4 })).toBe(true);
  // The shell's rule for a late frame, as the bridge must apply it: only the stamp tells, because the old frame looks complete.
  const frames = [cleared, late, await lastFrame(page)];
  const shown = frames.reduce((held, frame) => frame.context === held.context && frame.viewRevision === held.viewRevision ? frame : held);
  expect(shown).toEqual(frames[2]);
});

test('every accepted input is answered by one frame that names it; a repaint without a change sends none', async ({ page }) => {
  const { receive, input } = await open(page, { native: true });
  const count = () => page.evaluate(() => window.frames.length);
  for (const event of [{ kind: 'commit', partId: 'key-page-usage', pointerGen: 1 }, { kind: 'commit', partId: 'key-next', pointerGen: 2 },
    { kind: 'knobEndStop', partId: 'knob', direction: 'increase' }, { kind: 'slider', partId: 'range-lever', phase: 'detentCrossed', position: 2 },
    { kind: 'focusChanged', partId: 'knob' }]) {
    const before = await count();
    expect(await input(event)).toBe(true);
    expect(await count(), event.kind).toBe(before + 1);
    expect(await page.evaluate(() => window.frames.at(-1).input.event)).toEqual(event);
  }
  const before = await count();
  expect(await receive('tick', { nowUnixMs: String(NOW.getTime() + 1000), reason: 'deadline' })).toBe(true);
  expect(await count()).toBe(before);
  expect(await receive('shell', { ...shell, range: '30d' })).toBe(true);
  expect(await count()).toBe(before + 1);
  expect(await page.evaluate(() => window.frames.at(-1))).toMatchObject({ frame: { sliderPosition: 2 } });
});

test('frames name parts of the layout and give a reason for every locked one', async ({ page }) => {
  for (const name of ['normal', 'pending-consent', 'multi-page']) {
    const { receive } = await open(page, { native: true, name });
    for (const locale of ['en', 'zh-CN']) {
      expect(await receive('appearance', { ...appearance, locale })).toBe(true);
      const frame = await lastFrame(page);
      expect(frame.lamps.map(lamp => lamp.partId).filter(id => !partIds.has(id))).toEqual([]);
      const empty = frame.disabled.filter(part => /^key-(sub|model)-/.test(part.partId)).length;
      expect(frame.lamps).toHaveLength(15 - empty);
      expect(frame.disabled.map(part => part.partId).filter(id => !partIds.has(id) && !/^knob-tier-/.test(id))).toEqual([]);
      expect(frame.disabled.every(part => part.reason.length > 0)).toBe(true);
      expect(frame.a11ySummary.length).toBeGreaterThan(0);
    }
  }
});

test('with no known current effort the frame leaves the knob free, names no current tier and takes its steps', async ({ page }) => {
  const { data } = fixture('knob');
  const deck = await open(page, { native: true, data: withoutCurrentEfforts(data) });
  const before = await lastFrame(page);
  expect(before.disabled.map(({ partId }) => partId)).not.toContain('knob');
  expect(before).not.toHaveProperty('currentTier');
  expect(before).not.toHaveProperty('previewTier');
  await deck.do.tier(4);
  const after = await lastFrame(page);
  expect(after.previewTier).toBe('MAX');
  expect(after).not.toHaveProperty('currentTier');
});

test('without a recommendation the native frame still accepts published tiers for preview', async ({ page }) => {
  const { data } = fixture('knob');
  for (const model of [...data.details.publication.models, ...data.details.publishedModels ?? []]) {
    model.recommended = '';
    model.efforts = model.efforts.filter(level => ['low', 'high'].includes(level.effort));
    model.efforts.forEach(level => { level.star = false; });
  }
  withoutCurrentEfforts(data);
  data.details.effortComparisons.fallbackLadders = data.details.publication.models.map(model => ({
    model: model.id, current: '', efforts: model.efforts.map(level => level.effort), targets: [],
  }));
  const deck = await open(page, { native: true, data });
  const frame = await lastFrame(page);
  expect(frame.disabled.map(({ partId }) => partId).filter(id => id.startsWith('knob'))).toEqual(['knob-tier-m', 'knob-tier-xh', 'knob-tier-max']);
  expect(frame).not.toHaveProperty('currentTier');
  expect(frame).not.toHaveProperty('recommendedTier');
  await deck.do.tier(2);
  expect(await lastFrame(page)).toHaveProperty('previewTier', 'H');
  expect(await lastFrame(page)).not.toHaveProperty('currentTier');
  await expect(page.locator('[data-role=comparison-value]')).toHaveText(['—', '—', '—']);
  await deck.do.holdStart();
  expect(await lastFrame(page)).not.toHaveProperty('previewTier');
  await deck.do.holdEnd();
  expect(await lastFrame(page)).toHaveProperty('previewTier', 'H');
});

// #4062: a publication can still name a level for a model it has not scored on the current benchmark.
for (const locale of ['en', 'zh-CN']) {
  test(`#4062 no level of an unscored model is recommended on the knob, key or small display, ${locale}`, async ({ page }) => {
    for (const observed of [true, false]) {
      const data = teEdgeFixture('models-unscored-levels');
      for (const model of [...data.details.publication.models, ...data.details.publishedModels]) {
        if (model.id !== 'comparison-0') continue;
        model.recommended = 'medium';
        model.efforts.find(level => level.effort === 'medium').star = true;
      }
      const deck = await open(page, { native: true, data: observed ? data : withoutCurrentEfforts(data),
        load: { appearance: { ...appearance, theme: 'day', locale } } });
      for (const part of ['key-page-models', 'key-model-1']) {
        await deck.do.press(part);
        await deck.do.release();
      }
      await expect(page.locator('[data-role=te-no-score]')).toBeVisible();
      const frame = await lastFrame(page);
      expect(frame).not.toHaveProperty('recommendedTier');
      const key = frame.legends.find(legend => legend.partId === 'key-model-1');
      expect(key).not.toHaveProperty('recommended');
      // The level in use is shown as what it is; with none known the key names no level.
      expect(key.detail).toBe(observed ? 'M' : '');
      await expect(page.locator('[data-role=te-detent].recommended')).toHaveCount(0);
      // The other models' keys keep their own stars.
      await expect(page.locator('[data-role=te-model-key]').first().locator('.star')).toHaveCount(0);
      await expect(page.locator('[data-role=te-dot] .star')).toHaveCount(0);
      await expect(page.locator('[data-role=te-dot]')).not.toContainText(locale === 'en' ? 'Recommended' : '推荐');
    }
  });
}

test('the native frame carries a published fallback separately from current and recommended tiers', async ({ page }) => {
  const { data } = fixture('normal');
  for (const model of [...data.details.publication.models, ...data.details.publishedModels ?? []]) {
    model.recommended = '';
    model.efforts = [
      { effort: 'high', label: 'High', ability: 40, cost: 2, time: 30, star: false },
      { effort: 'xhigh', label: 'Extra high', ability: 46, cost: 3, time: 45, star: false },
      { effort: 'max', label: 'Max', ability: 46, cost: 4, time: 90, star: false },
    ];
  }
  const deck = await open(page, { native: true, data: withoutCurrentEfforts(data) });
  async function expectFallback() {
    const frame = await lastFrame(page);
    expect(frame.fallbackTier).toBe('XH');
    expect(frame).not.toHaveProperty('currentTier');
    expect(frame).not.toHaveProperty('recommendedTier');
    return frame;
  }
  expect(await expectFallback()).not.toHaveProperty('previewTier');
  await deck.do.tier(4);
  expect(await expectFallback()).toHaveProperty('previewTier', 'MAX');
  await deck.do.tier(3);
  expect(await expectFallback()).not.toHaveProperty('previewTier');
});

/** Publish distinct synthetic models so an empty or small original ranking cannot collapse the requested count. */
const withModelCount = (data, count) => {
  const { publication } = data.details;
  const template = publication.models[0];
  const models = Array.from({ length: count }, (_, index) => ({
    ...template, id: 'test-model-' + (index + 1), name: 'Test Model ' + (index + 1),
  }));
  data.details.publishedModels = [...(data.details.publishedModels ?? []), ...models];
  for (const scope of ['today', 'recent7d', 'recent30d']) for (const entry of data.details.effortComparisons[scope]) {
    entry.models = models.map((model, index) => ({ model: model.id, tokens: count - index, current: null }));
  }
  return data;
};

test('a model key without a model, and More without further models, is blank: disabled, no print, no lamp', async ({ page }) => {
  for (const [count, blank] of [[0, ['key-model-1', 'key-model-2', 'key-model-3', 'key-model-more']], [2, ['key-model-3', 'key-model-more']],
    [3, ['key-model-more']], [5, []]]) {
    const { data } = fixture('normal');
    await open(page, { native: true, data: withModelCount(structuredClone(data), count) });
    const frame = await lastFrame(page);
    for (const id of ['key-model-1', 'key-model-2', 'key-model-3', 'key-model-more']) {
      const isBlank = blank.includes(id);
      expect(frame.disabled.some(part => part.partId === id), count + ' ' + id + ' disabled').toBe(isBlank);
      expect(frame.legends.some(legend => legend.partId === id), count + ' ' + id + ' print').toBe(!isBlank);
      expect(frame.lamps.some(lamp => lamp.partId === id + '-lamp'), count + ' ' + id + ' lamp').toBe(!isBlank);
    }
    if (count === 5) expect(frame.legends.find(legend => legend.partId === 'key-model-more')).toMatchObject({ detail: '+2' });
  }
});

// #2495: a model that has only just started running has no measured use yet, so it ranks after the used ones and can be
// the one the Deck opens with. Past the third key, More is the only lamp of the model row that can say which is chosen.
test('a selected model past the third key lights More on every page, on the web body and the native shell', async ({ page }) => {
  const four = withModelCount(structuredClone(fixture('normal').data), 4);
  // The three ranges share their scope objects here, so each is split once.
  const { today, recent7d, recent30d } = four.details.effortComparisons;
  for (const scope of new Set([...today, ...recent7d, ...recent30d])) scope.liveModels = scope.models.splice(3);
  four.details.sessions = [{ sessionRef: '00000000000000d4', source: 'codex', model: 'test-model-4', effort: null, state: 'running',
    subscriptionRef: null, projectLabel: null, rate: null, lastObservedAt: new Date(NOW.getTime() - 60_000).toISOString() }];
  for (const native of [false, true]) {
    const side = await open(page, { native, data: structuredClone(four) });
    const row = async () => {
      const { lit } = await trace(page);
      return ['key-model-1', 'key-model-2', 'key-model-3', 'key-model-more'].map(id => lit[id]);
    };
    const press = async id => { await side.do.press(id); await side.do.release(); };
    const where = native ? 'native ' : 'web ';
    expect(await row(), where + 'as opened').toEqual(['off', 'off', 'off', 'orange']);
    for (const id of ['key-page-usage', 'key-page-where', 'key-page-models', 'key-page-quota']) {
      await press(id);
      expect(await row(), where + id).toEqual(['off', 'off', 'off', 'orange']);
    }
    await press('key-model-1');
    expect(await row(), where + 'after key 1').toEqual(['orange', 'off', 'off', 'off']);
  }
});

// #2119: the running model, else the last used one, is chosen when the Deck or the Models page is opened. A model the
// user pressed stays while it is listed, and nothing moves the choice while the view stays open.
test('the Deck and Models choose the running model again when opened, and keep a pressed one', async ({ page }) => {
  // The page's monotonic clock, moved on by hand past the few seconds in which an open still takes new readings.
  await page.addInitScript(() => {
    const real = performance.now.bind(performance);
    window.later = 0;
    performance.now = () => real() + window.later;
  });
  const three = withModelCount(structuredClone(fixture('normal').data), 3);
  const running = model => {
    const data = structuredClone(three);
    data.details.sessions = [{ sessionRef: '00000000000000e1', source: 'codex', model: 'test-model-' + model, effort: null,
      state: 'running', subscriptionRef: null, projectLabel: null, rate: null,
      lastObservedAt: new Date(NOW.getTime() - 60_000).toISOString() }];
    return data;
  };
  const side = await open(page, { native: false, data: running(1) });
  let revision = 3, generation = 41;
  const send = async (type, payload) => expect(await side.receive(type,
    { ...payload, viewRevision: String(revision), generation: String(generation) })).toBe(true);
  const show = visible => send('visibility', { visible, occluded: !visible, key: visible });
  const deliver = model => send('display', { data: running(model) });
  const settle = () => page.evaluate(() => { window.later += 60_000; });
  const press = async id => { await side.do.press(id); await side.do.release(); };
  const selected = async (model, when) => {
    for (const index of [1, 2, 3]) {
      await expect(page.locator('[data-role=te-model-key]').nth(index - 1), when + ', key ' + index)
        .toHaveAttribute('aria-pressed', String(index === model));
    }
  };
  await selected(1, 'as opened');
  await settle();
  await deliver(2);
  await selected(1, 'another model starts while the view stays open');
  await show(false);
  await show(true);
  await selected(2, 'the Deck is opened again');
  await settle();
  await deliver(3);
  await selected(2, 'another model starts in the reopened view');
  await press('key-page-models');
  await selected(3, 'Models is opened');
  await deliver(1);
  await selected(3, 'Models stays open');
  await press('key-page-quota');
  await selected(3, 'back to Quota');

  // A covered or unfocused window was never closed.
  await send('visibility', { visible: true, occluded: true, key: false });
  await show(true);
  await selected(3, 'uncovered');

  // The macOS host: a close clears the page, and the open draws the reply it kept before it reads afresh.
  const close = async () => { await show(false); revision++; await send('clear', {}); };
  await close();
  await show(true);
  await deliver(3);
  await selected(3, 'the kept reply');
  await deliver(2);
  await selected(2, 'the fresh reading of the open');
  // The host can drop the hidden state on its way to the page: the clear alone then opens the view anew.
  await settle();
  revision++;
  await send('clear', {});
  await deliver(1);
  await selected(1, 'the kept reply after an unheard close');
  await deliver(2);
  await selected(2, 'the fresh reading after it');

  await press('key-model-1');
  for (const id of ['key-page-usage', 'key-page-models', 'key-range-7d', 'key-all']) {
    await press(id);
    await selected(1, 'pressed, then ' + id);
  }
  await press('key-page-quota');
  await show(false);
  await deliver(3);
  await show(true);
  await selected(1, 'pressed, then opened again');
  await close();
  await show(true);
  await deliver(3);
  await selected(1, 'pressed, then closed by the macOS host');
  await press('key-page-models');
  await selected(1, 'pressed, then Models is opened');

  // A consent or store barrier forgets the press with everything else read before it.
  await show(false); revision++; generation++;
  await send('clear', {});
  await show(true);
  await deliver(3);
  await selected(3, 'after a barrier');
});

// #2495: beside "Try" the small display names the current tier. An unfamiliar one is up to four letters and is squeezed
// like MAX, or the two captions print over each other.
for (const [theme, finish] of [['day', 'silver'], ['night', 'black']]) {
  for (const [locale, words] of [['en', ['Try', 'now EXTR']], ['zh-CN', ['预演', '当前 EXTR']]]) {
    test(`comparing from an unfamiliar tier keeps the small display's captions apart: ${finish} ${locale}`, async ({ page }) => {
      const { data } = fixture('normal');
      for (const model of data.details.publication.models) {
        model.efforts.push({ effort: 'extreme', label: 'Extreme', star: false, ability: 55, cost: 4, time: 15 });
      }
      for (const session of data.details.recentSessions) session.effort = 'extreme';
      const side = await open(page, { native: false, data: withEffortComparisons(data), load: { appearance: { ...appearance, theme, locale } } });
      await expect(page.locator('[data-role=te-deck]')).toHaveAttribute('data-finish', finish);
      await side.do.tier(TIERS.indexOf('H'));
      const [left, right, ...more] = await page.locator('[data-role=te-dot] text[y="13"]').evaluateAll(texts => texts.map(text => {
        const { x, width } = text.getBBox();
        return { words: text.textContent, start: x, end: x + width };
      }));
      expect([left.words, right.words, more.length]).toEqual([...words, 0]);
      // In the display's own points; rounded, because the Chinese pair stands at exactly 2.
      expect(Math.round((right.start - left.end) * 10) / 10).toBeGreaterThanOrEqual(2);
    });
  }
}

test('a subscription key without a subscription has no lamp', async ({ page }) => {
  await open(page, { native: true, data: scenes.empty().data });
  const frame = await lastFrame(page);
  const empty = frame.disabled.map(part => part.partId).filter(id => id.startsWith('key-sub-'));
  expect(empty.length).toBeGreaterThan(0);
  for (const id of empty) expect(frame.lamps.some(lamp => lamp.partId === id + '-lamp'), id).toBe(false);
  expect(frame.lamps.some(lamp => lamp.partId === 'key-all-lamp')).toBe(true);
});

test('the keyboard help opens from a native key and Escape closes it and does nothing else', async ({ page }) => {
  const { input } = await open(page, { native: true });
  await page.evaluate(async () => {
    const { bindTEKeyboardHelp } = await import('/src/te-keyboard-help.js');
    bindTEKeyboardHelp(document.getElementById('cockpit'), new AbortController().signal);
  });
  const key = (name, modifiers = []) => input({ kind: 'key', key: name, code: name === '?' ? 'Slash' : name, modifiers, isRepeat: false });
  const helpIsOpen = () => page.evaluate(() => document.querySelector('dialog[open]') !== null);
  expect(await helpIsOpen()).toBe(false);
  await input({ kind: 'focusChanged', partId: 'range-lever' });
  expect(await key('?', ['shift'])).toBe(true);
  expect(await helpIsOpen()).toBe(true);
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button')).toBeFocused();
  const top = await page.locator('.te-top').boundingBox();
  const lower = await page.locator('.te-lower').boundingBox();
  const help = await dialog.boundingBox();
  expect(help.y - top.y).toBeGreaterThanOrEqual(8);
  expect(lower.y + lower.height - help.y - help.height).toBeGreaterThanOrEqual(8);
  const before = await page.evaluate(() => window.sent.length);
  const shown = await lastFrame(page);
  await input({ kind: 'commit', partId: 'key-page-usage', pointerGen: 1 });
  await input({ kind: 'slider', partId: 'range-lever', phase: 'committed', position: 1 });
  await input({ kind: 'knobScroll', partId: 'knob', tier: 'XH', source: 'wheel' });
  await key('2', ['meta']);
  await key('w', ['meta']);
  expect(await lastFrame(page)).toMatchObject({ lamps: shown.lamps, sliderPosition: shown.sliderPosition });
  expect((await lastFrame(page)).previewTier).toBe(shown.previewTier);
  expect(await page.evaluate(() => window.sent.length)).toBe(before);
  expect(shown.focus).toEqual({ kind: 'focusRequest', partId: 'lcd-main' });
  expect(await key('Escape')).toBe(true);
  expect(await helpIsOpen()).toBe(false);
  expect((await lastFrame(page)).focus).toEqual({ kind: 'focusRequest', partId: 'range-lever' });
  // The key that closed the dialog was not also a page Escape (which would have acted on the screen under it).
  expect(await page.evaluate(() => window.sent.length)).toBe(before);
  expect(await key('Escape')).toBe(true);
  expect(await helpIsOpen()).toBe(false);
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt' })));
  await expect(dialog.getByRole('button')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);
  expect((await lastFrame(page)).focus).toEqual({ kind: 'focusRequest', partId: 'range-lever' });
});

test('D791: reminders own Deck input until dismissed', async ({ page }) => {
  const { do: hardware, input, nextGen } = await open(page, { native: true, name: 'warning' });
  await input({ kind: 'focusChanged', partId: 'key-alert' });
  await hardware.key('l');
  const reminders = page.locator('[data-role=te-reminder-list]');
  await expect(reminders).toBeVisible();
  const shown = await lastFrame(page);
  expect(shown.inputLock?.allowedParts).toEqual(expect.arrayContaining(['key-alert', 'key-page-usage']));
  await input({ kind: 'commit', partId: 'key-close', pointerGen: nextGen() });
  await hardware.range(1);
  await hardware.tier(3);
  await expect(reminders).toBeVisible();
  expect(await lastFrame(page)).toMatchObject({ lamps: shown.lamps, sliderPosition: shown.sliderPosition });
  expect((await lastFrame(page)).previewTier).toBeUndefined();
  expect(await page.evaluate(() => window.sent.some(message => message.action === 'close'))).toBe(true);

  await hardware.key('Escape');
  await expect(reminders).toHaveCount(0);
  expect((await lastFrame(page)).focus).toEqual({ kind: 'focusRequest', partId: 'key-alert' });
  await hardware.key('l');
  await input({ kind: 'commit', partId: 'key-alert', pointerGen: nextGen() });
  await expect(reminders).toHaveCount(0);
});

test('D26: hiding or losing Deck focus releases the comparison before another hardware input', async ({ page }) => {
  const { do: hardware, receive } = await open(page, { native: true, name: 'knob' });
  for (const visible of [false, true]) {
    await hardware.tier(3);
    expect((await lastFrame(page)).previewTier).toBe('XH');
    await hardware.holdStart();
    expect((await lastFrame(page)).previewTier).toBeUndefined();
    expect(await receive('visibility', { visible, occluded: false, key: false })).toBe(true);
    expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
    expect((await lastFrame(page)).previewTier).toBe('XH');
    await hardware.tier(4);
    expect((await lastFrame(page)).previewTier).toBe('MAX');
  }
});

test('#3663: native frames locate an unmarked current and preview on the model ladder', async ({ page }) => {
  const { data } = fixture('knob');
  const model = data.details.publication.models[0];
  model.efforts = model.efforts.map(level => level.effort === 'max' ? { ...level, effort: 'extra', label: 'extra' } : level);
  for (const session of data.details.recentSessions) session.effort = 'extra';
  const { input } = await open(page, { native: true, data: withEffortComparisons(data) });
  const drag = (phase, tier, ladderIndex) => input({ kind: 'knobDrag', partId: 'knob', pointerGen: 1, mode: 'capCentre', phase,
    ...(tier ? { tier } : {}), ...(ladderIndex === undefined ? {} : { ladderIndex }) });
  const frame = await lastFrame(page);
  expect(frame.recommendedTier).toBe('H');
  expect(frame.knobLadder).toEqual({ currentIndex: 4, stops: [
    { tier: 'L', angle: -120 }, { tier: 'M', angle: -60 }, { tier: 'H', angle: 0 },
    { tier: 'XH', angle: 60 }, { label: 'EXTR', angle: 120 },
  ] });
  await drag('began');
  await drag('changed', 'XH');
  expect((await lastFrame(page)).previewTier).toBe('XH');
  await drag('changed', 'UNMARKED', 4);
  await drag('ended');
  // The native release keeps the current comparison until the knob sends previewEnded.
  expect(await lastFrame(page)).toMatchObject({
    a11ySummary: 'Quota · All · Preview Alpha EXTR · now EXTR',
    knobLadder: { currentIndex: 4, previewIndex: 4 },
  });
  await input({ kind: 'knobPreviewExit', partId: 'knob' });
  expect(await lastFrame(page)).toEqual(frame);

  for (const session of data.details.recentSessions) session.effort = 'high';
  const deck = await open(page, { native: true, data: withEffortComparisons(data) });
  await deck.input({ kind: 'knobStep', partId: 'knob', tier: 'UNMARKED', ladderIndex: 4 });
  expect((await lastFrame(page)).knobLadder).toMatchObject({ currentIndex: 2, previewIndex: 4 });
});

test('a tier the model does not publish is named and refused', async ({ page }) => {
  const { data } = fixture('knob');
  const model = data.details.publication.models[0];
  model.efforts = model.efforts.filter(level => !['xhigh', 'max'].includes(level.effort));
  const { input } = await open(page, { native: true, data: withEffortComparisons(data) });
  const frame = await lastFrame(page);
  expect(frame.disabled.map(part => part.partId).filter(id => id.startsWith('knob-'))).toEqual(['knob-tier-xh', 'knob-tier-max']);
  expect(await input({ kind: 'knobStep', partId: 'knob', tier: 'XH' })).toBe(true);
  expect(await lastFrame(page)).toEqual(frame);
});

test('a press or hover on a printed tier the model lacks says so on the lower screen', async ({ page }) => {
  const { data } = fixture('normal');
  const model = data.details.publication.models[0];
  model.efforts = model.efforts.filter(level => !['xhigh', 'max'].includes(level.effort));
  const { input } = await open(page, { native: true, data: withEffortComparisons(data) });
  const hint = page.locator('.te-lower .te-lock-hint');
  await expect(hint).toHaveCount(0);
  expect(await input({ kind: 'lockedKeyHint', partId: 'knob-tier-max' })).toBe(true);
  await expect(hint).toHaveText('This model has no such tier');
});

test('the native page draws its two glasses exactly as the web body does, and nothing else', async ({ page }) => {
  const glass = [{ x: 108, y: 56, width: 448, height: 352 }, { x: 360, y: 424, width: 68, height: 80 }];
  test.setTimeout(120_000);
  // Reduced motion: the web body's opening otherwise leaves its text drawn for the 0.9 scale for some 400 ms, and the native page has no opening.
  for (const name of ['normal', 'pending-consent', 'read-failed', 'stale', 'warning', 'exhausted', 'multi-page']) for (const theme of ['day', 'night']) {
    const shots = {};
    for (const native of [false, true]) {
      const side = await open(page, { native, name, load: { appearance: { ...appearance, theme, reduceMotion: true } } });
      shots[native] = [];
      for (const step of ['rest', 'key-sub-1', 'key-page-usage', 'key-page-where', 'key-page-models', 'preview']) {
        if (step === 'preview') { if (!await page.locator('[data-role=te-detent-key]').nth(3).isDisabled()) await side.do.tier(3); }
        else if (step !== 'rest') { await side.do.press(step); await side.do.release(); }
        await page.mouse.move(2, 2);
        await page.evaluate(() => document.getAnimations().filter(animation => Number.isFinite(animation.effect.getComputedTiming().endTime)).forEach(animation => animation.finish()));
        // A logo that loads late would be missing from one side only.
        await page.evaluate(() => Promise.all([...document.images].map(image => image.decode())));
        for (const clip of glass) shots[native].push([step, (await page.screenshot({ clip })).toString('base64')]);
      }
    }
    const different = await page.evaluate(async ([web, native]) => {
      const pixels = async png => {
        const image = new Image(); image.src = 'data:image/png;base64,' + png; await image.decode();
        const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height }), g = canvas.getContext('2d');
        g.drawImage(image, 0, 0);
        return g.getImageData(0, 0, image.width, image.height).data;
      };
      const list = [];
      for (const [index, [step, png]] of web.entries()) {
        const [a, b] = [await pixels(png), await pixels(native[index][1])];
        let count = 0, first;
        for (let i = 0; i < a.length; i += 4) if ([0, 1, 2].some(channel => a[i + channel] !== b[i + channel])) { count++; first ??= [i / 4, a[i], b[i]]; }
        if (count) list.push([step, index % 2 ? 'small' : 'big', count, first]);
      }
      return list;
    }, [shots.false, shots.true]);
    expect(different, name + ' ' + theme).toEqual([]);
  }
  // Outside the two glasses the page is clear, and no key of the body can be reached.
  const drawn = await page.evaluate(() => [...document.querySelectorAll('[data-role=te-deck] > *')].filter(element => element.getClientRects().length).map(element => element.dataset.role));
  expect(drawn).toEqual(['te-screen', 'te-dot']);
  const shot = await page.screenshot({ omitBackground: true });
  const opaque = await page.evaluate(async ({ png, glass }) => {
    const image = new Image(); image.src = 'data:image/png;base64,' + png; await image.decode();
    const canvas = Object.assign(document.createElement('canvas'), { width: 580, height: 528 }), g = canvas.getContext('2d');
    g.drawImage(image, 0, 0);
    const { data } = g.getImageData(0, 0, 580, 528);
    let outside = 0;
    for (let y = 0; y < 528; y++) for (let x = 0; x < 580; x++)
      if (data[(y * 580 + x) * 4 + 3] && !glass.some(r => x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height)) outside++;
    return outside;
  }, { png: shot.toString('base64'), glass });
  expect(opaque).toBe(0);
});

test('focus leaves the glass at either end and comes back to the key that opened the tour', async ({ page }) => {
  const { receive, input, keyEvent } = await open(page, { native: true });
  const directive = () => page.evaluate(() => window.frames.at(-1).frame.focus);
  // Arrow keys move into the glass and then between its rows.
  await input({ kind: 'focusChanged', partId: 'key-sub-1' });
  await input(keyEvent('ArrowDown'));
  expect(await directive()).toEqual({ kind: 'focusRequest', partId: 'lcd-main' });
  await input(keyEvent('ArrowDown'));
  await expect(page.locator('[data-lcd-key="1"]')).toBeFocused();
  await input({ kind: 'focusChanged', partId: 'lcd-main' });
  expect(await directive()).toBeUndefined();

  await input({ kind: 'focusChanged', partId: 'lcd-main' });
  await expect(page.locator('.te-screen [tabindex="0"]')).toHaveCount(0);
  await page.keyboard.press('Tab');
  expect(await directive()).toEqual({ kind: 'focusExit', partId: 'lcd-main', direction: 'next' });
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);

  await input({ kind: 'focusChanged', partId: 'key-alert' });
  const ordinaryDisabled = (await lastFrame(page)).disabled;
  expect(await receive('appearance', { ...appearance, teTour: true })).toBe(true);
  expect(await directive()).toEqual({ kind: 'focusRequest', partId: 'lcd-main' });
  const locked = await lastFrame(page);
  expect(locked.tour).toMatchObject({ step: 1, rect: { x: 14, y: 46, width: 88, height: 370 }, lockReason: expect.stringMatching(/\S/) });
  expect(locked.inputLock).toMatchObject({ reason: locked.tour.lockReason, allowedParts: expect.arrayContaining(['key-sub-1']) });
  expect(locked.disabled).toEqual(ordinaryDisabled);
  const disabled = locked.tour.lockedParts;
  expect(disabled).toEqual(expect.arrayContaining(['key-alert', 'key-page-usage', 'knob', 'range-lever']));
  expect(disabled).not.toContain('key-sub-1');
  const before = await trace(page);
  for (const event of [{ kind: 'commit', partId: 'key-page-usage', pointerGen: 50 }, { kind: 'knobStep', partId: 'knob', tier: 'MAX' }, { kind: 'slider', partId: 'range-lever', phase: 'committed', position: 2 }]) await input(event);
  await input(keyEvent('w', ['meta']));
  await input(keyEvent('2', ['meta']));
  await input(keyEvent('?', ['shift']));
  expect(await trace(page)).toEqual(before);
  await input(keyEvent('Escape'));
  expect(await page.evaluate(() => window.sent.filter(message => message.action === 'teTourDone').length)).toBe(1);
  expect(await directive()).toEqual({ kind: 'focusRequest', partId: 'key-alert' });
  expect((await lastFrame(page)).disabled.map(part => part.partId)).not.toContain('key-page-usage');
});

const frameCount = page => page.evaluate(() => window.frames.length);

test('Alerts returns focus to its native opener when leaving the notice', async ({ page }) => {
  const list = page.locator('[data-role=te-reminder-list]');
  const notice = list.locator('[data-act=reminder-settings]').first();
  const pointerExits = { 'Alerts pointer commit': 'key-alert', 'page key pointer commit': 'key-page-usage', 'All over a consent disclosure': 'key-all' };
  for (const leave of ['Escape', ...Object.keys(pointerExits), 'page shortcut', 'notice action']) {
    await test.step(leave, async () => {
      const { do: shell, input, keyEvent } = await open(page, { native: true, name: 'pending-consent' });
      if (pointerExits[leave] === 'key-all') await page.locator('.te-top [data-act^="consent-review:"]').first().click();
      await input({ kind: 'focusChanged', partId: 'key-alert' });
      if (leave === 'Escape') await shell.key('l');
      else { await shell.press('key-alert'); await shell.release(); }

      await input({ kind: 'focusChanged', partId: 'lcd-main' });
      await notice.focus();
      await expect(notice).toBeFocused();
      const before = await frameCount(page);
      if (leave === 'Escape') await shell.key('Escape');
      else if (leave === 'page shortcut') await input(keyEvent('2', ['meta']));
      else if (leave === 'notice action') {
        await notice.click();
        expect(await page.evaluate(() => window.sent.filter(message => message.action === 'openSettingsSubscriptions'))).toHaveLength(1);
      } else {
        await shell.press(pointerExits[leave]);
        await shell.release();
      }
      expect.soft(await frameCount(page)).toBeGreaterThan(before);
      expect.soft((await lastFrame(page)).focus).toEqual({ kind: 'focusRequest', partId: 'key-alert' });
      await expect.soft(list).toHaveCount(0);
    });
  }
});

/** `act` is the page's own event, not an input: it must leave a new frame that asks for this focus. */
async function asksFocus(page, act, partId) {
  const before = await frameCount(page);
  await act();
  expect(await frameCount(page)).toBeGreaterThan(before);
  const last = await page.evaluate(() => window.frames.at(-1));
  expect(last.frame.focus).toEqual({ kind: 'focusRequest', partId });
  expect(last.input).toBeUndefined();
}

test('a key pressed inside the glass moves focus between rows at once', async ({ page }) => {
  // The web view is first responder, so its keys arrive as DOM events and no input is being answered.
  const { input } = await open(page, { native: true });
  const before = await frameCount(page);
  await asksFocus(page, () => page.keyboard.press('ArrowDown'), 'lcd-main');
  await expect(page.locator('[data-lcd-key="0"]')).toBeFocused();
  expect(await frameCount(page)).toBe(before + 1);
  // The same key as an input is still answered by one frame, which carries the request.
  await input({ kind: 'focusChanged', partId: 'lcd-main' });
  expect(await input({ kind: 'key', key: 'ArrowDown', code: 'ArrowDown', modifiers: [], isRepeat: false })).toBe(true);
  expect(await frameCount(page)).toBe(before + 3);
  expect((await lastFrame(page)).focus).toEqual({ kind: 'focusRequest', partId: 'lcd-main' });
  await expect(page.locator('[data-lcd-key="1"]')).toBeFocused();
});

test('a click inside the glass that moves focus tells the shell at once', async ({ page }) => {
  // The pointer opens and leaves a tool's consent page on the glass.
  await open(page, { native: true, name: 'pending-consent' });
  await asksFocus(page, () => page.locator('.te-top [data-act^="consent-review:"]').first().click(), 'lcd-main');
  expect(await page.evaluate(() => document.activeElement.dataset.role)).toBe('consent-title');
  await asksFocus(page, () => page.locator('.te-lower [data-act=all]').click(), 'lcd-main');

  // The pointer ends a tour that was started from a hull key.
  const tour = await open(page, { native: true });
  await tour.input({ kind: 'focusChanged', partId: 'key-alert' });
  await tour.receive('appearance', { ...appearance, teTour: true });
  await asksFocus(page, () => page.locator('[data-tour=skip]').click(), 'key-alert');
});

test('a focus request the shell never confirmed is repeated for the next view', async ({ page }) => {
  const { receive, input, send } = await open(page, { native: true });
  const clear = async revision => {
    expect(await page.evaluate(raw => window.receive(raw), JSON.stringify({ ...JSON.parse(send('clear')), viewRevision: String(revision) }))).toBe(true);
    await page.evaluate(next => window.hardware.view('deck-1', next), revision);
    return lastFrame(page);
  };
  await input({ kind: 'focusChanged', partId: 'key-alert' });
  expect(await receive('appearance', { ...appearance, teTour: true })).toBe(true);
  await input({ kind: 'focusChanged', partId: 'lcd-main' });
  // Clearing ends the tour. That frame still names the old view, so the shell drops it and the request in it.
  expect(await clear(4)).toMatchObject({ viewRevision: 4, focus: { kind: 'focusRequest', partId: 'key-alert' } });
  expect(await input({ kind: 'focusChanged', partId: 'key-alert' }, { viewRevision: 4 })).toBe(true);
  expect((await clear(5)).focus).toBeUndefined();
});

test('without a port the page is the web body', async ({ page }) => {
  await open(page, { native: false });
  expect(await page.evaluate(() => [window.hardware === undefined, document.querySelector('[data-role=te-deck]').dataset.hardware, window.frames.length])).toEqual([true, undefined, 0]);
});

test('TS-08 native range replay receives the same faint line through a scale handoff', async ({ page }) => {
  await open(page, { native: true, load: { shell: { ...shell, range: 'today' } } });
  const tape = page.locator('[data-role=quota-tape]');
  const band = await page.locator('.te-tape-overlay').boundingBox();
  await page.mouse.move(band.x + band.width * .75, band.y + 12);
  await page.mouse.down();
  await page.mouse.move(band.x + band.width + 1, band.y + 12);
  await expect(page.locator('.te-tape-more')).toBeVisible();
  const frame = () => page.evaluate(() => window.frames.at(-1).frame);
  expect(await frame()).toMatchObject({ sliderPosition: 0, sliderPreview: 1000 });
  // B1: the push widens the scale and the native slider goes with it; back to now restores the user's range.
  await page.mouse.move(band.x + band.width + 25, band.y + 12);
  expect(await frame()).toMatchObject({ sliderPosition: 1, sliderPreview: 1000 });
  await page.mouse.up();
  expect(await frame()).toMatchObject({ sliderPosition: 1, sliderPreview: 1000 });
  await tape.press('Escape');
  expect(await frame()).toMatchObject({ sliderPosition: 0 });
  expect((await frame()).sliderPreview).toBeUndefined();
});

test('P2-47 TS-10 only live horizontal contact can push past the edge', async ({ page }) => {
  const { input } = await open(page, { native: true, load: { shell: { ...shell, range: 'today' } } });
  const band = await page.locator('.te-tape-overlay').boundingBox();
  const scroll = (phase, dx = 0) => input({ kind: 'tapeScroll', phase,
    x: Math.round(band.x + band.width / 2), y: Math.round(band.y + 12), delta: dx * 1000 });
  const range = page.locator('[data-role=quota-tape]');
  await scroll('began');
  await scroll('changed', 400);
  await expect(page.locator('.te-tape-more')).toBeVisible();
  await scroll('ended');
  await scroll('momentum', 32);
  await expect(range).toHaveAttribute('data-range', 'today');
  await scroll('began');
  await expect(page.locator('.te-tape-more')).toBeVisible();
  await scroll('changed', 20);
  await expect(range).toHaveAttribute('data-range', '7d');
  await scroll('ended');
});

test('a late trackpad end releases the tape and starts its 60 s return', async ({ page }) => {
  const { input } = await open(page, { native: true });
  const band = await page.locator('.te-tape-overlay').boundingBox();
  const scroll = (phase, dx = 0) => input({ kind: 'tapeScroll', phase,
    x: Math.round(band.x + band.width / 2), y: Math.round(band.y + 12), delta: dx * 1000 });
  const screen = page.locator('[data-role=te-screen]');
  const returns = () => screen.evaluate(element => element.getAnimations()
    .filter(animation => animation.effect?.getTiming().duration === 60_000).length);
  const back = page.getByRole('button', { name: 'Back to now' });
  await scroll('began');
  await scroll('changed', 150);
  await expect(back).toBeVisible();
  // What the shell's link queues behind a full delivery queue: other inputs first, then the one end.
  await input({ kind: 'lockedKeyHint', partId: 'key-next' });
  expect(await returns()).toBe(0);
  expect(await scroll('ended')).toBe(true);
  await expect.poll(returns).toBe(1);
  // A second end changes nothing, and the next gesture still moves the tape.
  await scroll('ended');
  expect(await returns()).toBe(1);
  await scroll('began');
  expect(await returns()).toBe(0);
  await scroll('ended');
  await expect.poll(returns).toBe(1);
  await screen.evaluate(element => element.getAnimations()
    .find(animation => animation.effect?.getTiming().duration === 60_000).finish());
  await expect(back).toHaveCount(0);
});

for (const finish of ['silver', 'black']) for (const locale of ['en', 'zh-CN']) {
  test(`P2-53 tape drag transfers arrow focus from the knob (${finish}, ${locale})`, async ({ page }) => {
    test.slow();
    const theme = finish === 'silver' ? 'day' : 'night';
    const load = { appearance: { ...appearance, theme, locale }, shell: { ...shell, range: '7d' } };
    for (const native of [false, true]) {
      const { input, keyEvent } = await open(page, { native, load });
      if (native) await input({ kind: 'focusChanged', partId: 'knob' });
      else await page.locator('[data-role=te-dial]').focus();

      const tape = page.locator('[data-role=quota-tape]');
      const { x, y, width, height } = await tape.locator('.te-tape-overlay').boundingBox();
      await page.mouse.move(x + width / 4, y + height / 2);
      await page.mouse.down();
      await page.mouse.move(x + width / 2, y + height / 2, { steps: 3 });
      await page.mouse.up();

      await expect(tape).toBeFocused();
      if (native) {
        expect(await page.evaluate(() => window.frames.some(({ frame }) => frame.focus?.kind === 'focusRequest' &&
          frame.focus.partId === 'lcd-main'))).toBe(true);
        await input({ kind: 'focusChanged', partId: 'lcd-main' });
      }
      const tapeTime = () => page.evaluate(() => Number(window.sent.filter(message => message.action === 'deckTape').at(-1)?.key));
      const dragged = await tapeTime();
      expect(dragged).toBeGreaterThan(NOW.getTime());
      await page.keyboard.press('Shift+ArrowRight');
      await expect.poll(tapeTime).toBe(dragged + 3 * 3600_000);
      await expect(tape).toBeFocused();
      if (native) await input(keyEvent('ArrowLeft', ['shift']));
      else await page.keyboard.press('Shift+ArrowLeft');
      await expect.poll(tapeTime).toBe(dragged);
      expect(await view(page)).toBe('H');
    }
  });

  test(`P2-53 tape wheel and trackpad follow the prototype axes (D755) (${finish}, ${locale})`, async ({ page }) => {
    test.slow();
    const theme = finish === 'silver' ? 'day' : 'night';
    const load = { appearance: { ...appearance, theme, locale }, shell: { ...shell, range: '7d' } };
    const { data } = fixture('normal');
    // Keep the tested offsets clear of reset markers so the settle timer cannot snap a notch.
    for (const row of data.projection.rows) {
      for (const window of row.accounts[0].windows) window.resetsAt = '2026-11-06T12:00:00Z';
    }
    for (const native of [false, true]) {
      const { input } = await open(page, { native, load, data });
      const tape = page.locator('[data-role=quota-tape]');
      const { x, y, width, height } = await tape.locator('.te-tape-overlay').boundingBox();
      const position = x + width / 2;
      await page.mouse.move(position, y + height / 2);
      const keys = () => page.evaluate(() => window.sent.filter(message => message.action === 'deckTape').map(message => message.key));
      const step = String(NOW.getTime() + 3 * 3600_000);
      const twoSteps = String(NOW.getTime() + 6 * 3600_000);
      const expected = [];
      for (const [dx, dy, key] of [[0, 100, step], [100, 10, twoSteps], [-100, -10, step], [10, -100, 'now']]) {
        if (native) {
          await input({ kind: 'tapeScroll', phase: 'wheel', x: Math.round(position),
            y: Math.round(y + height / 2), delta: (Math.abs(dx) > Math.abs(dy) ? dx : dy) * 1000 });
        } else await page.mouse.wheel(dx, dy);
        expected.push(key);
        await expect.poll(keys).toEqual(expected);
      }
    }
  });

  test(`P2-53 tape preview plate leaves the quota conclusion visible (D755) (${finish}, ${locale})`, async ({ page }) => {
    test.slow();
    const theme = finish === 'silver' ? 'day' : 'night';
    const load = { appearance: { ...appearance, theme, locale } };
    for (const native of [false, true]) {
      await open(page, { native, load });
      const tape = page.locator('[data-role=quota-tape]');
      await tape.press('ArrowRight');
      const plate = page.locator('.te-tape-preview');
      const conclusion = page.locator('.te-quota-conclusion');
      const back = page.getByRole('button', { name: locale === 'en' ? 'Back to now' : '回到现在' });
      await expect(back).toBeVisible();
      await expect(conclusion).toBeVisible();
      const [heading, preview] = await Promise.all([conclusion.boundingBox(), back.boundingBox()]);
      expect(heading.x + heading.width).toBeLessThan(preview.x);
      await tape.press('Escape');
      await expect(plate).toHaveCount(0);
    }
  });
}

test('D759: TE strip preview returns after sixty seconds of inactivity', async ({ page }) => {
  for (const native of [false, true]) {
    await open(page, { native });
    const tape = page.locator('[data-role=quota-tape]');
    await tape.press('ArrowRight');
    const plate = page.locator('.te-tape-preview');
    await expect(plate).toBeVisible();
    const duration = await page.locator('[data-role=te-screen]').evaluate(screen =>
      screen.getAnimations().filter(animation => animation.effect.getKeyframes().length === 0)
        .map(animation => animation.effect.getTiming().duration));
    expect(duration).toContain(60_000);
    await page.locator('[data-role=te-screen]').evaluate(screen =>
      screen.getAnimations().find(animation => animation.effect.getTiming().duration === 60_000).finish());
    await expect(plate).toHaveCount(0);
    expect(await page.evaluate(() => window.sent.filter(m => m.action === 'deckTape').at(-1)?.key)).toBe('now');
  }
});

test('D875: TE strip widens only after resting and pushing beyond the edge', async ({ page }) => {
  for (const native of [false, true]) {
    await open(page, { native, load: { shell: { ...shell, range: 'today' } } });
    const tape = page.locator('[data-role=quota-tape]');
    const { x, y, width, height } = await tape.locator('.te-tape-overlay').boundingBox();
    const mid = y + height / 2;
    await page.mouse.move(x + width / 2, mid);
    await page.mouse.down();
    await page.mouse.move(x + width + 4, mid);
    await expect(tape).toHaveAttribute('data-range', 'today');
    await page.waitForTimeout(140);
    await expect(tape).toHaveAttribute('data-range', 'today');
    const instant = () => page.evaluate(() => window.sent.filter(m => m.action === 'deckTape').at(-1)?.key);
    const atEdge = await instant();
    await page.mouse.move(x + width + 25, mid);
    await expect(tape).toHaveAttribute('data-range', '7d');
    expect(await instant()).toBe(atEdge);
    await page.mouse.up();
    await tape.press('Escape');
    await expect(tape).toHaveAttribute('data-range', 'today');
  }
});

test('D759: TE seven-day strip commits a free scrub to the closest hour', async ({ page }) => {
  for (const native of [false, true]) {
    await open(page, { native, load: { shell: { ...shell, range: '7d' } } });
    const tape = page.locator('[data-role=quota-tape]');
    await expect(tape).toHaveAttribute('data-range', '7d');
    const { x, y, width, height } = await tape.locator('.te-tape-overlay').boundingBox();
    await page.mouse.move(x + width * (61.2 / 168), y + height / 2);
    await page.mouse.down();
    await page.mouse.up();
    const expected = String(NOW.getTime() + 61 * 3600_000);
    await expect.poll(() => page.evaluate(() => window.sent.filter(m => m.action === 'deckTape').at(-1)?.key)).toBe(expected);
  }
});

test('D759: TE thirty-day strip labels Mondays', async ({ page }) => {
  await open(page, { native: false, load: { shell: { ...shell, range: '30d' } } });
  const ticks = page.locator('[data-role=quota-tape] [data-role=tape-day]');
  expect((await ticks.allTextContents()).slice(1)).toEqual(['11/09', '11/16', '11/23', '11/30']);
});

test.describe('Today strip in UTC', () => {
  test.use({ timezoneId: 'UTC' });

  test('D759: TE Today strip labels clock times and the weekday at midnight', async ({ page }) => {
    await open(page, { native: true, load: { shell: { ...shell, range: 'today' } } });
    const ruler = page.locator('[data-role=quota-tape]');
    await expect(ruler.locator('[data-tick-start]')).toHaveText('Today');
    await expect(ruler.locator('[data-role=tape-day]:not([data-tick-start])')).toHaveText(['12:00', '18:00', 'Thu', '06:00']);
  });
});

test('#4273: the 3D view asks for the button and the small display shows what the shell says, inside its glass', async ({ page }) => {
  for (const locale of ['en', 'zh-CN']) {
    const { input } = await open(page, { native: true, name: 'knob', load: { appearance: { ...appearance, theme: 'day', locale } } });
    const dot = page.locator('[data-role=te-dot]'), ask = async () => (await lastFrame(page)).knobFace ?? 'knob';
    const models = pointerGen => input({ kind: 'commit', partId: 'key-page-models', pointerGen });
    const show = display => input({ kind: 'launchDisplay', display });
    expect(await ask()).toBe('knob');
    await models(1);
    expect(await ask()).toBe('knob');
    await models(2);
    await expect(page.locator('[data-role=te-effort-map]')).toHaveAttribute('data-view', 'wireframe');
    expect(await ask()).toBe('button');
    const ordinary = await dot.innerHTML();
    const words = { en: ['Preparing', 'Launch', 'Cancel'], 'zh-CN': ['准备中', '按下 发射', '再按取消'] }[locale];
    for (const [display, text] of [['preparing', words[0]], ['waiting', words[1]], ['three', words[2]], ['two', words[2]], ['one', words[2]]]) {
      expect(await show(display)).toBe(true);
      await expect(dot.locator('text')).toHaveText(text);
      // The glass is 68 wide and the words start at 5.
      expect(await dot.locator('text').evaluate(node => node.getBBox().x + node.getComputedTextLength())).toBeLessThanOrEqual(63);
      expect((await lastFrame(page)).knobFace).toBe('button');
      expect((await lastFrame(page)).a11ySummary).toContain(await dot.getAttribute('aria-label'));
    }
    await show('normal');
    expect(await dot.innerHTML()).toBe(ordinary);
    await show('waiting');
    await models(3);
    expect(await ask()).toBe('knob');
    // The faces change on the seat: until the shell says normal the page keeps the last value.
    await expect(dot.locator('text')).toHaveText(words[1]);
    await show('normal');
    await expect(dot.locator('text').first()).not.toHaveText(words[1]);
  }
});

test('#4273: without its knob the 3D view does not ask to turn it, and a preview from the flat view has ended', async ({ page }) => {
  for (const locale of ['en', 'zh-CN']) {
    const { input } = await open(page, { native: true, name: 'knob', load: { appearance: { ...appearance, theme: 'day', locale } } });
    const models = pointerGen => input({ kind: 'commit', partId: 'key-page-models', pointerGen });
    const show = display => input({ kind: 'launchDisplay', display });
    const lower = page.locator('.te-lower'), turn = { en: 'Turn to compare', 'zh-CN': '转旋钮比较' }[locale];
    const flat = { en: 'Models again = flat', 'zh-CN': '再按「模型」看平面' }[locale];
    await models(1);
    const { currentTier } = await lastFrame(page), ordinary = await lower.innerText();
    await input({ kind: 'knobStep', partId: 'knob', tier: 'XH' });
    expect((await lastFrame(page)).previewTier).toBe('XH');
    expect(await lower.innerText()).not.toBe(ordinary);
    // The key that opens the 3D view ends the preview, before the knob is gone.
    await models(2);
    await expect(page.locator('[data-role=te-effort-map]')).toHaveAttribute('data-view', 'wireframe');
    const opened = await lastFrame(page);
    expect([opened.previewTier ?? null, opened.currentTier]).toEqual([null, currentTier]);
    await expect(lower).toContainText(turn);
    await expect(lower).toContainText(flat);
    for (const display of ['preparing', 'waiting', 'three', 'two', 'one']) {
      await show(display);
      await expect(lower).not.toContainText(turn);
      await expect(lower).toContainText(flat);
    }
    // The arrow keys that the page still gets turn no hidden knob.
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press('ArrowRight');
    expect((await lastFrame(page)).previewTier ?? null).toBe(null);
    await show('normal');
    await expect(lower).toContainText(turn);
    // A knob turned over the 3D view, then a host that can launch: the preview ends with its knob.
    await input({ kind: 'knobStep', partId: 'knob', tier: 'XH' });
    expect((await lastFrame(page)).previewTier).toBe('XH');
    await show('preparing');
    expect((await lastFrame(page)).previewTier ?? null).toBe(null);
    await expect(lower).toContainText(flat);
  }
});

test('#4273: Alerts over the 3D view take the knob back until they close', async ({ page }) => {
  const { input } = await open(page, { native: true, name: 'knob' });
  await input({ kind: 'commit', partId: 'key-page-models', pointerGen: 1 });
  await input({ kind: 'commit', partId: 'key-page-models', pointerGen: 2 });
  await input({ kind: 'launchDisplay', display: 'waiting' });
  expect((await lastFrame(page)).knobFace).toBe('button');
  await input({ kind: 'commit', partId: 'key-alert', pointerGen: 3 });
  const over = await lastFrame(page);
  expect(over.inputLock).toBeTruthy();
  expect(over.inputLock.allowedParts).not.toContain('knob');
  expect(over.knobFace).toBeUndefined();
  await expect(page.locator('[data-role=te-effort-map]')).toHaveAttribute('data-view', 'wireframe');
  await input({ kind: 'launchDisplay', display: 'normal' });
  await input({ kind: 'commit', partId: 'key-alert', pointerGen: 4 });
  expect((await lastFrame(page)).knobFace).toBe('button');
});

test('D839: TE knob rim follows clockwise arcs on both sides', async ({ page }) => {
  await open(page, { native: false, name: 'knob' });
  const { x, y, width, height } = await page.locator('[data-role=te-dial]').boundingBox();
  const radius = width * 0.39;
  for (const start of [0, Math.PI]) {
    const move = radians => page.mouse.move(x + width / 2 + radius * Math.cos(radians), y + height / 2 + radius * Math.sin(radians), { steps: 3 });
    await move(start);
    await page.mouse.down();
    await move(start + Math.PI / 3);
    expect(await view(page)).toBe('XH');
    await move(start);
    expect(await view(page)).toBe('H');
    await page.mouse.up();
  }
});

test('TE view key selects on pointer down without activating twice', async ({ page }) => {
  const { do: pointer } = await open(page, { native: false });
  const usage = page.locator('[data-role=te-page-key]').nth(1);
  await pointer.press('key-page-usage');
  await expect(usage).toHaveAttribute('aria-pressed', 'true');
  await expect(usage).toHaveAttribute('data-down', 'true');
  await pointer.release();
  await expect(usage).toHaveAttribute('aria-pressed', 'true');
  const models = page.locator('[data-role=te-page-key]').nth(3);
  await pointer.press('key-page-models');
  const afterDown = await trace(page);
  await pointer.release();
  expect(await trace(page)).toEqual(afterDown);
});

test('Q-21 native locked-key hint reaches the Deck conclusion', async ({ page }) => {
  const { input } = await open(page, { native: true });
  const before = await lastFrame(page);
  const next = before.disabled.find(part => part.partId === 'key-next');
  expect(next).toBeDefined();
  expect(await input({ kind: 'lockedKeyHint', partId: 'key-next' })).toBe(true);
  await expect(page.locator('.te-lower [role=status]')).toHaveText(next.reason);
  expect((await lastFrame(page)).lamps).toEqual(before.lamps);
});


test('a page turn from the LCD returns focus to the page key', async ({ page }) => {
  const { input, keyEvent } = await open(page, { native: true });
  await input({ kind: 'focusChanged', partId: 'lcd-main' });
  await input(keyEvent('2', ['meta']));
  expect((await lastFrame(page)).focus).toEqual({ kind: 'focusRequest', partId: 'key-page-usage' });
});


test('retrying a dropped page turn returns LCD focus to the page key', async ({ page }) => {
  const { input, keyEvent } = await open(page, { native: true });
  await input({ kind: 'focusChanged', partId: 'lcd-main' });
  const turn = keyEvent('2', ['meta']);
  expect(await input(turn, { viewRevision: 2 })).toBe(false);
  expect(await input(turn)).toBe(true);
  expect((await lastFrame(page)).focus).toEqual({ kind: 'focusRequest', partId: 'key-page-usage' });
});

test('the design captures read the same lamps from the page as the native frame carries (#2487)', async ({ page }) => {
  const { receive, input, nextGen } = await open(page, { native: true, data: teEdgeFixture('alerts-unread') });
  const settled = async expected => {
    const lamps = Object.fromEntries((await lastFrame(page)).lamps.map(lamp => [lamp.partId, lamp.state]));
    expect(lamps).toMatchObject(expected);
    expect(await page.evaluate(source => new Function(source)(), edgePageLamps)).toEqual(lamps);
  };
  const press = partId => input({ kind: 'commit', partId, pointerGen: nextGen() });
  await settled({ 'key-alert-lamp': 'white', 'key-page-quota-lamp': 'orange' });
  expect(await receive('display', { data: teEdgeFixture('alerts-acknowledged') })).toBe(true);
  await settled({ 'key-alert-lamp': 'off', 'key-page-quota-lamp': 'orange' });
  expect(await receive('display', { data: teEdgeFixture('where-eight') })).toBe(true);
  await press('key-page-where');
  await settled({ 'key-page-quota-lamp': 'off', 'key-page-where-lamp': 'orange' });
  expect(await receive('display', { data: teEdgeFixture('usage-unpublished') })).toBe(true);
  await press('key-sub-1');
  await press('key-page-usage');
  await settled({ 'key-all-lamp': 'off', 'key-sub-1-lamp': 'orange', 'key-page-usage-lamp': 'orange' });
});

test('the count-only design captures wait for the correct page and subscription (#2400)', async ({ page }) => {
  const script = edgeCountsShown;
  const states = ['quota-all', 'quota-single', 'usage', 'where', 'models'];
  // Exactly the state on screen is shown, so a capture cannot be taken one page too early.
  const shown = expected => expect.poll(() => page.evaluate(([source, states, names]) =>
    states.filter(state => new Function('state', 'names', source)(state, names)), [script, states, countTools])).toEqual(expected);
  const data = teEdgeFixture('local-counts');
  const { receive, input, nextGen } = await open(page, { native: true, data });
  const press = partId => input({ kind: 'commit', partId, pointerGen: nextGen() });
  await shown(['quota-all']);
  const uncounted = structuredClone(data);
  uncounted.history.localCounts = [];
  expect(await receive('display', { data: uncounted })).toBe(true);
  // Removing local token counts leaves the quota readings intact.
  await shown(['quota-all']);
  expect(await receive('display', { data })).toBe(true);
  await press('key-sub-1');
  await shown(['quota-single']);
  await press('key-all');
  await press('key-page-usage');
  await shown(['usage']);
  await press('key-sub-3');
  await press('key-page-where');
  await shown(['where']);
  await press('key-all');
  await press('key-page-models');
  await shown([]);
  expect(await receive('display', { data: teEdgeFixture('local-counts-unsubscribed') })).toBe(true);
  await shown(['models']);
});

test('local counts keep their captions in their own rows, stay out of the total aloud, and keep the Where note whole', async ({ page }) => {
  const data = teEdgeFixture('local-counts-mixed');
  const { receive, input, nextGen } = await open(page, { native: true, data });
  const press = partId => input({ kind: 'commit', partId, pointerGen: nextGen() });
  await press('key-page-usage');
  await expect(page.locator('[data-role=te-usage-local-excluded]')).toHaveText('Local counts not included');
  await expect(page.locator('.te-usage-chart h2')).not.toContainText('All 5');
  const rows = await page.evaluate(() => [...document.querySelectorAll('[data-role=te-usage-rows] .te-usage-row')].flatMap(row => {
    const caption = row.querySelector('.te-usage-caption'), figure = row.querySelector('[data-role=reading-number]');
    if (!caption || !figure) return [];
    const [outer, under, over] = [row, caption, figure].map(node => node.getBoundingClientRect());
    return [{ text: caption.textContent, inRow: under.top >= outer.top - 1 && under.bottom <= outer.bottom + 1,
      clear: under.top >= over.bottom - 2, cut: caption.scrollWidth > caption.clientWidth + 1 }];
  }));
  expect(rows.filter(row => / · /.test(row.text)).length).toBe(3);
  expect(rows.filter(row => !row.inRow || !row.clear || row.cut)).toEqual([]);
  // Every listed subscription keeps its mark and plan, in the order of the keys, and no share is drawn beside local counts.
  const heads = await page.evaluate(() => [...document.querySelectorAll('[data-role=te-usage-rows] .te-usage-row')].map(row => ({
    name: row.querySelector('.te-usage-name b')?.textContent, mark: !!row.querySelector('.te-usage-name img, .te-usage-name svg'),
    plan: !!row.querySelector('.te-usage-name small')?.textContent })));
  expect(heads.map(head => head.name)).toEqual(['Kimi Code', 'Codex', 'Cursor', 'Gemini CLI']);
  expect(heads.filter(head => !head.mark || !head.plan)).toEqual([]);
  await expect(page.locator('[data-role=te-usage-rows]')).not.toContainText('Share');
  await press('key-page-where');
  const note = page.locator('[data-role=te-where-local]');
  await expect(note).toHaveText('Local counts cannot be linked to an account’s sessions (unattributed).');
  expect(await note.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  await expect(page.locator('[data-role=te-where-more]')).toHaveCount(0);
});

for (const part of ['key-page-quota', 'key-sub-1', 'key-alert']) {
  test(`#3288: Enter after leaving a preview on Usage ignores the old ${part} focus`, async ({ page }) => {
    const { do: web } = await open(page, { native: false, name: 'knob' });
    await page.locator('[data-act=page1]').click();
    const oldKey = page.locator('[data-role=' + PARTS[part][0] + ']').nth(PARTS[part][1] ?? 0);
    await oldKey.focus();
    await expect(oldKey).toBeFocused();
    const before = await trace(page);
    await page.locator('[data-role=te-dial]').hover();
    await page.mouse.wheel(0, -80);
    await expect.poll(async () => (await trace(page)).preview).toBe('XH');
    await web.key('Escape');
    await expect.poll(async () => (await trace(page)).preview).toBeNull();
    await web.key('Enter');
    expect(await trace(page)).toEqual(before);
  });
}

test('#3288: scrolling the native knob on Usage transfers focus before Enter', async ({ page }) => {
  const { input, do: hardware } = await open(page, { native: true, name: 'knob' });
  await hardware.press('key-page-usage');
  await hardware.release();
  await input({ kind: 'focusChanged', partId: 'key-alert' });
  await input({ kind: 'knobScroll', partId: 'knob', tier: 'XH', source: 'wheel' });
  const preview = await lastFrame(page);
  expect(preview.previewTier).toBe('XH');
  expect(preview.focus).toEqual({ kind: 'focusRequest', partId: 'knob' });
  await input({ kind: 'focusChanged', partId: 'knob' });
  await hardware.key('Escape');
  expect((await lastFrame(page)).previewTier).toBeUndefined();
  const before = await trace(page);
  await hardware.key('Enter');
  expect(await trace(page)).toEqual(before);
});
