// SPDX-License-Identifier: MIT
// P2-22b: what is printed on the machine. The web body paints it; the native shell gets it as `legends`. Both pages run here, and
// the print the user sees on the web body must be the print in the frame.
import { readFileSync } from 'node:fs';
import { expect, test } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { scenes } from '../../../cockpit/tools/te-proto-diff-scenes.mjs';
import { acceptanceFixture } from '../acceptance-fixture.mjs';
import { FIXTURES } from '../fidelity/fixtures.mjs';
import { appearance, capture, commands, pageId, shell } from '../fixture.mjs';
import { withEffortComparisons } from '../te-comparison-fixture.mjs';

const ROLES = { 'te-close': ['key-close'], 'te-all': ['key-all'], 'te-subscription': ['key-sub-1', 'key-sub-2', 'key-sub-3', 'key-sub-4'], 'te-next': ['key-next'], 'te-alert': ['key-alert'],
  'te-page-key': ['key-page-quota', 'key-page-usage', 'key-page-where', 'key-page-models'], 'te-model-key': ['key-model-1', 'key-model-2', 'key-model-3', 'key-model-more'],
  'te-range-key': ['key-range-today', 'key-range-7d', 'key-range-30d'] };
const layout = JSON.parse(readFileSync(new URL('../../../shared/te/layout/deck.layout.json', import.meta.url)));
const partIds = new Set(layout.surfaces.flatMap(surface => surface.parts.map(part => part.id)));

async function open(page, { name = 'normal', locale = 'en', native, change = data => data }) {
  const { scene, mut } = FIXTURES[name].skin, made = scenes[scene]();
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(new Date('2026-11-04T12:00:00Z'));
  await page.addInitScript(() => {
    window.posted = [];
    Object.defineProperty(window, 'webkit', { configurable: true, value: { messageHandlers: { cockpit: { postMessage: raw => window.posted.push(JSON.parse(raw)) } } } });
  });
  await page.goto('/?pageId=' + pageId + '&skin=te' + (native ? '&hardware=native' : ''));
  await page.waitForFunction(() => window.modelPlanCockpit);
  const send = commands();
  const receive = async (type, payload) => expect(await page.evaluate(raw => window.modelPlanCockpit.receive(raw) || window.modelPlanCockpit.reject(), send(type, payload))).toBe(true);
  await receive('load', { appearance: { ...appearance, theme: 'day', locale }, shell, ...made.load });
  await receive('visibility', { visible: true, occluded: false, key: true });
  const data = change(mut ? mut(made.data) : made.data);
  await receive('display', { data: data.details?.publication ? withEffortComparisons(data) : data });
  const frame = () => page.evaluate(() => window.posted.filter(message => message.type === 'hardwareFrame').at(-1).frame);
  return { receive, frame, clear: () => page.evaluate(raw => window.modelPlanCockpit.clear(raw), send('clear', { viewRevision: '4' })) };
}

/** The print as the web body shows it: visible words without spaces, artwork, and what is faded. */
const webPrint = page => page.evaluate(roles => {
  const print = {}, faded = element => !!element && Number(getComputedStyle(element).opacity) < 1;
  for (const [role, ids] of Object.entries(roles)) document.querySelectorAll('[data-role=' + role + ']').forEach((button, index) => {
    const art = button.querySelector('.te-vendor img');
    print[ids[index]] = { words: button.innerText.replace(/\s/g, ''), brand: art?.getAttribute('src').split('/').at(-1).replace(/(-white)?\.\w+$/, '') ?? null,
      icon: role !== 'te-range-key' && (!!button.querySelector(':scope > svg') || getComputedStyle(button, '::before').maskImage.startsWith('url')),
      faded: faded(button.querySelector('.te-vendor')) || faded(button.querySelector(':scope > b')) };
  });
  return { print, star: document.querySelector('.te-detent.recommended, [data-role=te-detent].recommended')?.textContent ?? null };
}, ROLES);
const framePrint = frame => {
  const print = Object.fromEntries(Object.values(ROLES).flat().map(id => [id, { words: '', brand: null, icon: false, faded: false }]));
  for (const { partId, text = '', detail = '', icon, recommended, dimmed } of frame.legends) print[partId] = {
    words: (text + (recommended ? '★' : '') + detail).replace(/\s/g, ''), brand: partId.startsWith('key-sub-') ? icon ?? null : null,
    icon: !partId.startsWith('key-sub-') && !!icon, faded: !!dimmed };
  return { print, star: frame.recommendedTier ?? null };
};

for (const name of Object.keys(FIXTURES)) for (const locale of ['en', 'zh-CN']) {
  test(`the shell prints what the web body prints: ${name}, ${locale}`, async ({ page }) => {
    const { frame } = await open(page, { name, locale, native: true });
    const last = await frame();
    await open(page, { name, locale });
    await expect.poll(() => webPrint(page)).toEqual(framePrint(last));
    const web = await webPrint(page);
    // One print path (teShellKeyWords): the web body and the shell print the same words, including Page and Where.
    if (locale === 'en') {
      expect(web.print['key-next'].words).toBe('Next');
      expect(web.print['key-page-where'].words).toBe('Where');
    }
    for (const { partId } of last.legends) if (!partId.startsWith('key-range-')) expect(partIds.has(partId), partId).toBe(true);
  });
}

test('native cold open sends its frame and render receipt even when mark readback is denied', async ({ page }) => {
  await page.addInitScript(() => {
    const read = CanvasRenderingContext2D.prototype.getImageData;
    CanvasRenderingContext2D.prototype.getImageData = function (...args) {
      if (this.canvas.width === 256 && this.canvas.height === 256) {
        window.markReadDenied = true;
        throw new DOMException('Canvas readback denied', 'SecurityError');
      }
      return read.apply(this, args);
    };
  });
  const { frame } = await open(page, { native: true, change: capture });
  expect(await page.evaluate(() => window.posted.some(message => message.type === 'rendered'))).toBe(true);
  expect((await frame()).legends).toContainEqual(expect.objectContaining({ partId: 'key-sub-1', icon: 'openai' }));
  await expect.poll(() => page.evaluate(() => window.markReadDenied)).toBe(true);
});

test('each kind of key says its print in its own fields', async ({ page }) => {
  // The third plan has no artwork; the fourth is gone.
  const { frame } = await open(page, { native: true, locale: 'zh-CN', change: data => {
    const [codex, , cursor] = data.projection.rows;
    const zcode = acceptanceFixture('nine').data.projection.rows.find(row => row.id === 'zcode');
    const acme = { ...cursor, id: 'acme', vendorKey: 'acme', name: { en: 'Acme', zh: 'Acme' } };
    data.projection.rows = [codex, { ...zcode, order: 2 }, acme];
    data.subscriptions = data.projection.rows.map(row => ({
      subscriptionRef: row.accounts[0].subscriptionRef, accounts: [{ tool: row.id, account: row.accounts[0] }],
    }));
    data.details.recentSessions = data.details.recentSessions.filter(session => session.source === 'codex');
    return data;
  } });
  const { legends, recommendedTier } = await frame();
  const of = id => legends.find(legend => legend.partId === id);
  expect(of('key-sub-1')).toEqual({ partId: 'key-sub-1', text: '1', icon: 'openai' });
  expect(of('key-sub-2')).toEqual({ partId: 'key-sub-2', text: '2', icon: 'zai' });
  expect(of('key-sub-3')).toEqual({ partId: 'key-sub-3', text: '3', detail: 'Ac' });
  expect(of('key-sub-4')).toEqual({ partId: 'key-sub-4', text: '4', dimmed: true });
  expect(of('key-all')).toEqual({ partId: 'key-all', text: '全部' });
  expect(of('key-page-where')).toEqual({ partId: 'key-page-where', text: '去向', icon: 'where' });
  expect(of('key-alert')).toEqual({ partId: 'key-alert', text: '提醒', icon: 'alert' });
  expect(of('key-model-1')).toMatchObject({ detail: 'H', recommended: true });
  expect(recommendedTier).toBe('H');
});

test('the English words follow the prototype and the signed Where key ruling', async ({ page }) => {
  const { frame } = await open(page, { native: true });
  const { legends } = await frame();
  expect(Object.fromEntries(legends.filter(({ partId }) => !/^key-(sub-|model-\d)/.test(partId)).map(({ partId, text }) => [partId, text]))).toEqual({
    'key-close': 'Close', 'key-all': 'All', 'key-next': 'Next', 'key-alert': 'Alerts', 'key-page-quota': 'Quota', 'key-page-usage': 'Usage',
    'key-page-where': 'Where', 'key-page-models': 'Models', 'key-range-today': 'Today', 'key-range-7d': '7d', 'key-range-30d': '30d' });
});

test('a change of the print alone sends a frame, and a clear wipes it', async ({ page }) => {
  const { receive, frame, clear } = await open(page, { native: true });
  const count = () => page.evaluate(() => window.posted.filter(message => message.type === 'hardwareFrame').length);
  const before = await count(), first = await frame();
  await receive('appearance', { ...appearance, theme: 'day', locale: 'zh-CN' });
  expect(await count()).toBeGreaterThan(before);
  expect((await frame()).legends.find(legend => legend.partId === 'key-close').text).toBe('收起');
  expect(first.legends.some(legend => legend.partId === 'key-model-1')).toBe(true);
  expect(await clear()).toBe(true);
  const { legends, recommendedTier, viewRevision } = await frame();
  expect(viewRevision).toBe(4);
  expect(legends.filter(legend => legend.partId.startsWith('key-model-') && legend.partId !== 'key-model-more')).toEqual([]);
  expect(legends.filter(legend => legend.icon && legend.partId.startsWith('key-sub-'))).toEqual([]);
  expect(recommendedTier).toBeUndefined();
});

test('native tour sends every page highlight and keeps populated model faces', async ({ page }) => {
  const full = scenes.models().data;
  const { receive, frame } = await open(page, { native: true, change: () => full });
  const modelPart = partId => partId.startsWith('key-model-');
  const modelLegends = frame => frame.legends.filter(({ partId }) => modelPart(partId));
  const modelLamps = frame => frame.lamps.filter(({ partId }) => modelPart(partId));
  const original = await frame();
  expect(modelLegends(original)).toHaveLength(4);
  expect(modelLamps(original)).toHaveLength(4);
  const show = () => receive('appearance', { ...appearance, theme: 'day', teTour: true });
  const visibility = visible => receive('visibility', { visible, occluded: false, key: visible });
  await show();
  const border = page.locator('.te-tour-border');
  const rectangles = [[14, 46, 88, 370], [14, 414, 340, 52], [430, 404, 150, 124], [104, 344, 460, 70], [478, 14, 88, 36]];
  const unlocked = [
    ['key-all', 'key-sub-1', 'key-next'],
    ['key-page-quota', 'key-page-usage', 'key-page-where', 'key-page-models'],
    ['knob'], [], ['key-close'],
  ];
  const hull = [...new Set(unlocked.flat()), 'key-alert', 'range-lever', 'key-model-1'];
  for (const [step, coordinates] of rectangles.entries()) {
    if (step === 1) await page.locator('[data-tour=next]').click();
    else if (step) await page.keyboard.press('ArrowRight');
    const current = await frame();
    const rect = Object.fromEntries(['x', 'y', 'width', 'height'].map((key, index) => [key, coordinates[index]]));
    expect(current.tour).toMatchObject({ step: step + 1, lockReason: 'Locked during the tour', rect });
    await expect(page.locator('[data-tour-step]')).toHaveAttribute('data-tour-step', String(step + 1));
    expect(hull.filter(partId => !current.tour.lockedParts.includes(partId))).toEqual(unlocked[step]);
    expect(await border.evaluate(node => ['left', 'top', 'width', 'height'].map(key => parseFloat(node.style[key])))).toEqual(coordinates);
    expect(modelLegends(current)).toEqual(modelLegends(original));
    expect(modelLamps(current)).toEqual(modelLamps(original));
    expect(current.disabled.filter(({ partId }) => modelPart(partId))).toEqual([]);
  }

  await page.locator('[data-tour=back]').click();
  expect((await frame()).tour).toMatchObject({ step: 4 });
  await visibility(false);
  expect((await frame()).tour).toBeUndefined();
  await visibility(true);
  expect((await frame()).tour).toMatchObject({ step: 1 });
  const { context, viewRevision } = await frame();
  await receive('hardware', { visible: true, occluded: false, key: true, input: { context, viewRevision,
    event: { kind: 'key', key: 'Escape', code: 'Escape', modifiers: [], isRepeat: false } } });
  expect((await frame()).tour).toBeUndefined();
  expect(modelLegends(await frame())).toEqual(modelLegends(original));
});
