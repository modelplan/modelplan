// SPDX-License-Identifier: MIT
// #3020: today's web Glance in every state of desktop/tests/shared/states/glance.json, in both languages. Every word
// asserted here is read from the table. A check the code on main does not meet is an expected failure that names the
// pull request (or follow-up) which repairs it; the table's words are never changed to match the code.
import { readFileSync } from 'node:fs';
import { test, expect as base } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance, commands, pageId, shell } from '../fixture.mjs';
import { after, FRI_1530, FRI_2042, memberRef, minutesAgo, NOW, plan, resetEvent, scene, SEEN_0920, SEEN_1218,
  sub, THU_1242, unallowed, weekdayPeaks, win } from '../glance-states-fixture.mjs';

test.use({ timezoneId: 'UTC', actionTimeout: 2000 });
const expect = base.configure({ timeout: 1000 });
const TABLE = JSON.parse(readFileSync(new URL('../../shared/states/glance.json', import.meta.url), 'utf8'));
const LOCALES = ['en', 'zh-CN'];

// ---- the table's words ----
const rowOf = id => TABLE.find(row => row.id === id);
const fill = (text, values = {}) => Object.entries(values).reduce((out, [key, value]) => out.replaceAll(`{${key}}`, value), text);
/** The facts of one row, as the table separates them; `field` is zh/en, tooltip, no_judgement or nothing_current. */
const facts = (id, locale, field) => {
  const lang = locale === 'en' ? 'en' : 'zh';
  return rowOf(id)[field ? `${field}_${lang}` : lang].split(/\s*[;；]\s*/);
};
const fact = (id, locale, index = 0, values, field) => fill(facts(id, locale, field)[index], values);
const choices = (id, locale, index = 0, values) => fact(id, locale, index, values).split(' / ');
/** Spacing between two elements is the style's, and capitals are the sentence's: the words and their order are compared. */
const plain = text => text.replace(/\s+/g, '').toLowerCase();

// ---- the page ----
const sentPages = new WeakSet();
async function open(page, locale, made) {
  await page.setViewportSize({ width: 368, height: 424 });
  await page.clock.setFixedTime(new Date(NOW));
  if (!sentPages.has(page)) {
    sentPages.add(page);
    await page.addInitScript(() => {
      window.sent = [];
      window.webkit = { messageHandlers: { cockpit: { postMessage: raw => window.sent.push(JSON.parse(raw)) } } };
    });
  }
  await page.goto(`/?skin=te&form=glance&pageId=${pageId}`);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  const hostShell = { ...shell, busy: made.busy, ...(made.readersOff ? { readersOffText: made.readersOff } : {}) };
  expect(await receive('load', { appearance: { ...appearance, theme: 'day', locale }, shell: hostShell,
    ...(made.hidden.length ? { hiddenMembers: made.hidden } : {}) })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  expect(await receive('seen', { ids: made.seen })).toBe(true);
  const summary = made.data.projection.rowsSummary;
  if (made.summary) Object.assign(summary, { state: made.summary.state, text: made.summary.text,
    reason: { ...summary.reason, code: made.summary.state } });
  expect(await receive('display', { data: made.data })).toBe(true);
  return { receive };
}

const screen = page => page.locator('[data-role=te-screen]');
const title = page => page.locator('.te-screen-title>b');
const labels = page => page.locator('.te-glance-labels small');
const rows = page => page.locator('[data-role=glance-row-open]');
const rowNamed = (page, name) => rows(page).filter({ has: page.locator('.te-reading-name', { hasText: name }) });
const cells = page => page.locator('[data-role=quota-value]');
const conclusion = page => page.locator('[data-role=glance-conclusion]');
const lanes = page => page.locator('[data-role=tape-lane]');
const laneRest = page => page.locator('[data-role=glance-lanes-rest]');
const actions = page => page.evaluate(() => window.sent.filter(message => message.type === 'action')
  .map(({ action, key }) => key === undefined ? { action } : { action, key }));
const lastAction = async page => (await actions(page)).at(-1);

async function says(locator, ...words) {
  await expect(locator).not.toHaveCount(0);
  for (const word of words) await expect.poll(async () => plain((await locator.allInnerTexts()).join(' ')), { message: word })
    .toContain(plain(word));
}
async function silent(locator, ...words) {
  const text = plain((await locator.allInnerTexts()).join(' '));
  for (const word of words) expect(text, word).not.toContain(plain(word));
}
async function opensMember(page, target, index) {
  await target.click();
  expect(await lastAction(page)).toEqual({ action: 'glanceOpenMember', key: memberRef(index) });
}

// ---- which text gives way ----
/** Every match is painted whole: it fits its own box and every box that would cut it. */
async function uncut(page, selector) {
  const nodes = page.locator(selector);
  await expect(nodes).not.toHaveCount(0);
  expect(await nodes.evaluateAll(found => found.filter(node => {
    if (!node.getClientRects().length) return false;
    const own = node.getBoundingClientRect();
    if (node.clientWidth && node.scrollWidth > node.clientWidth + 1) return true;
    for (let box = node.parentElement; box; box = box.parentElement) {
      if (getComputedStyle(box).overflowX === 'visible') continue;
      const edge = box.getBoundingClientRect();
      if (own.right > edge.right + 1 || own.left < edge.left - 1) return true;
    }
    return false;
  }).map(node => node.textContent))).toEqual([]);
}
async function ellipsized(locator, atMost) {
  const state = await locator.evaluate(node => ({ cut: node.scrollWidth > node.clientWidth, style: getComputedStyle(node).textOverflow,
    width: node.getBoundingClientRect().width }));
  expect(state.cut, 'the text is longer than its box').toBe(true);
  expect(state.style).toBe('ellipsis');
  // The table's widths are the design's; two pixels of type rounding are not a difference.
  if (atMost) expect(state.width).toBeLessThanOrEqual(atMost + 2);
}
/** The table's x is measured from the left edge of the glass. */
const box = async locator => {
  const { x, y, width, height } = await locator.boundingBox();
  const glass = (await locator.page().locator('.te-top').boundingBox()).x;
  return { x: Math.round(x - glass), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
};
const near = (actual, expected, by = 2) => expect(Math.abs(actual - expected), `${actual} is not ${expected}`).toBeLessThanOrEqual(by);

// ---- scenes ----
const LONG = 'Extraordinarily Long Subscription';
const LONG_PLAN = 'Extraordinarily generous yearly plan';
const two = (options = {}) => plan('Claude Code', { tool: 'claude', label: 'Max', ...options });
const four = (first = {}) => scene([plan('Codex', first), two(),
  plan('Cursor', { tool: 'cursor', label: 'Plus' }), plan('Gemini CLI', { tool: 'gemini', label: 'Ultra' })]);
const TOOLS = [['codex', 'Codex'], ['claude', 'Claude Code'], ['cursor', 'Cursor'], ['gemini', 'Gemini CLI'], ['grok', 'Grok'],
  ['kimi', 'Kimi'], ['zai', 'ZCode'], ['antigravity', 'Antigravity'], ['copilot', 'Copilot'], ['windsurf', 'Windsurf']];
const many = (count, change = () => ({})) => TOOLS.slice(0, count).map(([tool, name], index) =>
  plan(name, { tool, label: 'Pro', ...change(index) }));
const longNamed = list => [{ ...list[0], name: LONG, label: LONG_PLAN }, ...list.slice(1)];
const crowded = () => longNamed(many(8, () => ({ windows: [win('five', { left: 100, reset: after(3) }),
  win('week', { left: 100, reset: after(24 * 6 + 23) })] })));
/** One subscription beside three calm ones: the row under test is the first. */
const besideThree = first => scene([first, two(), plan('Cursor', { tool: 'cursor', label: 'Plus' }),
  plan('Gemini CLI', { tool: 'gemini', label: 'Ultra' })]);
const kept = (failure, options = {}) => plan('Codex', { failure, value: 'retained', observed: SEEN_0920, ...options });
/** Never read: nothing to keep. */
const neverRead = failure => sub('Codex', { failure, value: 'none', observed: null, windows: [] });
/** Read before, and every kept window is past the time the engine lets it be shown. */
const expired = () => [win('five', { expired: true }), win('week', { expired: true })];
const lostReading = (failure, options = {}) => sub('Codex', { failure, value: 'retained', observed: SEEN_1218,
  windows: expired(), ...options });
const spent = (name, tool, reset = THU_1242, options = {}) => sub(name, { tool,
  windows: [win('five', { left: 0, reset }), win('week', { left: 40, reset: after(99) })], ...options });
const single = () => sub('Codex', { windows: [win('week', { left: 38, reset: after(99) }), win('five', { left: 62, reset: after(3) }),
  win('month', { left: 80, reset: after(500) })], cards: [after(24 * 16)] });
const monthly = () => scene(TOOLS.slice(0, 3).map(([tool, name]) => sub(name, { tool,
  windows: [win('month', { left: 64, reset: after(24 * 20) })] })));
const mixed = () => scene([plan('Codex'), sub('Claude Code', { tool: 'claude', label: 'Max',
  windows: [win('week', { left: 80, reset: after(99) }), win('month', { left: 20, reset: after(24 * 10) })] })]);
const unreadRecords = count => Array.from({ length: count }, (_, index) => ({ id: (index + 1).toString(16).padStart(32, '0'),
  source: TOOLS[index][0], subscriptionRef: memberRef(index), windowId: 'week', severity: 'critical', expiresAt: after(1) }));
const low = count => scene(many(count, () => ({ windows: [win('week', { left: 4, reset: after(99) })] })), { unread: unreadRecords(2) });
const noTool = (options = {}) => scene([], { seen: [], ...options });
const off = () => noTool({ readersOff: { en: 'Tool readers are disabled', zh: '工具读取器已停用' },
  summary: { state: 'readers_off', text: { en: 'Tool readers are disabled', zh: '工具读取器已停用' } } });
const weekly = (name, tool, options) => sub(name, { tool, windows: [win('week', options)] });

// ---- the checks ----
const STATES = {};
const state = (id, ...checks) => { STATES[id] = checks; };
/** `differs` names, per language, what repairs main; a check without it must pass. */
const check = (name, run, differs = {}) => ({ name, run, differs });
const both = by => ({ en: by, 'zh-CN': by });
const FOLLOW_UP = 'follow-up of #3020';
/** The ruled words of the table, which went ahead of the code (#3357). */
const WORDS = '#3280';

state('top-key-full-panel',
  check('words', async (page, locale) => {
    await open(page, locale, four());
    await says(page.locator('[data-role=te-expand]'), fact('top-key-full-panel', locale));
  }, both(FOLLOW_UP)),
  check('the same word with and without a Deck, mark kept', async (page, locale) => {
    const { receive } = await open(page, locale, four());
    const key = page.locator('[data-role=te-expand]');
    const word = await key.innerText();
    await expect(key.locator('svg')).toHaveCount(1);
    expect(await receive('glance', { offersDeck: true })).toBe(true);
    expect(await key.innerText()).toBe(word);
    await expect(key.locator('svg')).toHaveCount(1);
  }),
  check('action', async (page, locale) => {
    await open(page, locale, four());
    await page.locator('[data-role=te-expand]').click();
    await page.locator('body').press('Enter');
    await page.locator('body').press('Meta+Enter');
    expect(await actions(page)).toEqual(Array(3).fill({ action: 'glanceToDeck' }));
  }),
  check('the key keeps its size and its mark', async (page, locale) => {
    await open(page, locale, four());
    const key = page.locator('[data-role=te-expand]');
    const { width, height } = await box(key);
    near(width, 76);
    near(height, 24);
    await uncut(page, '[data-role=te-expand] svg');
  }));

const alerts = page => page.locator('[data-role=te-alert]');
const list = page => page.locator('[data-role=te-reminder-list]');
async function openAlerts(page, locale, made = low(4)) {
  const out = await open(page, locale, made);
  await alerts(page).click();
  return out;
}
state('top-key-alerts',
  check('unread count', async (page, locale) => {
    const { receive } = await openAlerts(page, locale);
    await says(list(page), choices('top-key-alerts', locale, 0, { n: '2' })[0]);
    const read = low(4);
    read.data.projection.unread.records = [];
    expect(await receive('display', { data: read.data })).toBe(true);
    await says(list(page), choices('top-key-alerts', locale, 0)[1]);
  }, both(FOLLOW_UP)),
  check('how to close', async (page, locale) => {
    await openAlerts(page, locale);
    // "press Alerts again = all read / press Alerts again to close": the second is the line on the screen.
    await says(list(page), choices('top-key-alerts', locale, 1)[1]);
  }),
  check('hidden, and the key closes it again', async (page, locale) => {
    await openAlerts(page, locale);
    await expect(conclusion(page)).toHaveCount(0);
    await expect(lanes(page)).toHaveCount(0);
    await alerts(page).click();
    await expect(list(page)).toHaveCount(0);
    await expect(conclusion(page)).toHaveCount(1);
  }),
  check('an alert row opens its subscription', async (page, locale) => {
    await openAlerts(page, locale);
    await list(page).locator('li').first().click();
    expect(await lastAction(page)).toEqual({ action: 'glanceOpenMember', key: memberRef(0) });
  }, both(FOLLOW_UP)),
  check('at most four alerts', async (page, locale) => {
    await openAlerts(page, locale, low(6));
    expect(await list(page).locator('li').count()).toBeLessThanOrEqual(4);
  }, both(FOLLOW_UP)),
  check('20 px rows, message cut before the time', async (page, locale) => {
    const made = low(4);
    made.data.projection.rows[0].name = { en: LONG + ' ' + LONG_PLAN, zh: (LONG + ' ' + LONG_PLAN) };
    await openAlerts(page, locale, made);
    const first = list(page).locator('li').first();
    near((await box(first)).height, 20);
    await ellipsized(first.locator('span'));
    await uncut(page, '[data-role=te-reminder-list] time');
  }, both(FOLLOW_UP)));

const windowRows = page => page.locator('.te-glance-row');
state('rows-1',
  check('title, window names, readings', async (page, locale) => {
    await open(page, locale, scene([single()]));
    await says(title(page), fact('rows-1', locale, 0, { '名称': 'Codex', name: 'Codex' }));
    await says(page.locator('.te-glance-row .te-reading-name'), ...choices('rows-1', locale, 1));
    await expect(windowRows(page)).toHaveCount(3);
    for (const row of await windowRows(page).all()) {
      await expect(row.locator('[data-role=reading-number]')).toHaveCount(1);
      await expect(row.locator('.te-bar')).toHaveCount(1);
      await expect(row.locator('.te-glance-pace')).toHaveCount(1);
    }
    await expect(conclusion(page)).toHaveCount(1);
    await expect(lanes(page)).toHaveCount(3);
  }),
  check('periods', async (page, locale) => {
    await open(page, locale, scene([single()]));
    await expect(page.locator('.te-glance-plan'))
      .toHaveText(choices('rows-1', locale, 2).map(word => new RegExp(`^${word}$`, 'i')));
  }, { en: FOLLOW_UP }),
  check('reserve row with its expiry', async (page, locale) => {
    await open(page, locale, scene([single()]));
    await says(screen(page), fact('rows-1', locale, 3, { n: '1' }), fact('rows-1', locale, 4, { t: locale === 'en' ? '16d' : '16天' }));
  }, both(FOLLOW_UP)),
  check('hidden', async (page, locale) => {
    await open(page, locale, scene([single()]));
    await expect(labels(page)).toHaveCount(0);
    await expect(page.locator('[data-role=quota-home-usage]')).toHaveCount(0);
  }),
  check('action', async (page, locale) => {
    await open(page, locale, scene([single()]));
    for (let index = 0; index < 3; index++) await opensMember(page, rows(page).nth(index), 0);
  }),
  check('the windows stay after a failed read', async (page, locale) => {
    await open(page, locale, scene([{ ...single(), failure: 'network', value: 'retained', observed: SEEN_0920 }]));
    await expect(windowRows(page)).toHaveCount(3);
  }, both(FOLLOW_UP)),
  check('48 px rows with whole numbers and times', async (page, locale) => {
    await open(page, locale, scene([single()]));
    for (const row of await rows(page).all()) near((await box(row)).height, 48);
    await uncut(page, '[data-role=reading-number]');
    await uncut(page, '.te-glance-cell small');
  }));

state('rows-2-4',
  check('words', async (page, locale) => {
    await open(page, locale, four());
    await says(title(page), fact('rows-2-4', locale, 0));
    await says(labels(page), ...choices('rows-2-4', locale, 1));
    await says(rows(page).first(), fact('rows-2-4', locale, 2, { t: locale === 'en' ? '3h' : '3时' }));
    await says(conclusion(page), fact('rows-2-4', locale, 3));
    await expect(rows(page)).toHaveCount(4);
    await expect(cells(page)).toHaveCount(8);
    await expect(lanes(page)).toHaveCount(4);
  }, { 'zh-CN': WORDS }),
  check('hidden', async (page, locale) => {
    await open(page, locale, four());
    await expect(page.locator('[data-role=quota-home-usage]')).toHaveCount(0);
    await expect(page.locator('[data-role=page-index]')).toHaveCount(0);
  }),
  check('action', async (page, locale) => {
    await open(page, locale, four());
    await opensMember(page, rows(page).nth(1), 1);
  }),
  check('name and plan give way, numbers and times do not', async (page, locale) => {
    await open(page, locale, four({ label: LONG_PLAN }));
    await ellipsized(rows(page).first().locator('.te-glance-plan'));
    await uncut(page, '[data-role=reading-number]');
    await uncut(page, '[data-role=quota-value] small');
    for (const row of await rows(page).all()) near((await box(row)).height, 48);
  }),
  check('two 80 px cells at 150 and 246', async (page, locale) => {
    await open(page, locale, four());
    const found = rows(page).first().locator('[data-role=quota-value]');
    for (const [index, x] of [150, 246].entries()) {
      const at = await box(found.nth(index));
      near(at.x, x);
      near(at.width, 80);
    }
  }));

state('rows-5-8',
  check('words', async (page, locale) => {
    await open(page, locale, scene(many(6)));
    await says(title(page), fact('rows-5-8', locale, 0, { n: '6' }));
    await says(laneRest(page), fact('rows-5-8', locale, 1, { n: '3' }));
    await expect(rows(page)).toHaveCount(6);
  }, { 'zh-CN': WORDS }),
  check('hidden', async (page, locale) => {
    await open(page, locale, scene(many(6)));
    await expect(page.locator('.te-glance-plan')).toHaveCount(0);
    await expect(page.locator('[data-role=page-index]')).toHaveCount(0);
    await expect(lanes(page)).toHaveCount(3);
  }),
  check('action', async (page, locale) => {
    await open(page, locale, scene(many(6)));
    await opensMember(page, rows(page).nth(4), 4);
  }),
  check('32 and 24 px rows', async (page, locale) => {
    for (const [count, height] of [[6, 32], [8, 24]]) {
      await open(page, locale, scene(many(count)));
      for (const row of await rows(page).all()) near((await box(row)).height, height);
    }
  }),
  check('the name gives way, never the number or its time', async (page, locale) => {
    await open(page, locale, scene(crowded()));
    await ellipsized(rows(page).first().locator('.te-reading-name'));
    await uncut(page, '[data-role=reading-number]');
    await uncut(page, '[data-role=glance-back]');
  }),
  check('the name stops at 108 px', async (page, locale) => {
    await open(page, locale, scene(crowded()));
    await ellipsized(rows(page).first().locator('.te-reading-name'), 108);
  }, both(FOLLOW_UP)));

const nine = () => scene(many(10));
state('rows-9-plus',
  check('words', async (page, locale) => {
    await open(page, locale, nine());
    await says(title(page), fact('rows-9-plus', locale, 0, { n: '10' }));
    await says(page.locator('[data-role=glance-rest]'), fact('rows-9-plus', locale, 1, { n: '3' }),
      'Antigravity', 'Copilot', 'Windsurf');
  }),
  check('hidden', async (page, locale) => {
    await open(page, locale, nine());
    await expect(rows(page)).toHaveCount(7);
    await expect(page.locator('[data-role=page-index]')).toHaveCount(0);
  }),
  check('action', async (page, locale) => {
    await open(page, locale, nine());
    await page.locator('[data-role=glance-rest]').click();
    expect(await lastAction(page)).toEqual({ action: 'glanceToDeck' });
  }),
  check('the names are cut, the count is not', async (page, locale) => {
    await open(page, locale, scene(many(10, index => index > 6 ? { label: LONG_PLAN } : {})
      .map((member, index) => index > 6 ? { ...member, name: `${LONG} ${index}` } : member)));
    const rest = page.locator('[data-role=glance-rest]');
    await ellipsized(rest.locator('small'));
    await uncut(page, '[data-role=glance-rest] .te-glance-names>span');
    expect((await box(rest.locator('.te-glance-names>span'))).width).toBeLessThanOrEqual(90);
  }));

const allLast = () => scene(many(6));
const someLast = () => scene(many(6, index => index === 5 ? { windows: [win('five', { judged: false }), win('week', { judged: false })] } : {}));
const changing = () => scene(many(5, index => index < 4 ? { windows: [win('week', { left: 20, reset: after(99), runOut: FRI_1530 })] } : {}));
/** #3052: the app writes words its row does not have, and whether the row or the app changes is not decided. */
const MORE_WORDS = 'an open question on #3052: the app says more than the row';
/** Eight subscriptions, five of them without a judgement: none of the row's three sentences is true of the other five. */
const unjudgedRest = () => scene(many(8, index => index < 3 ? {} :
  { windows: [win('five', { judged: false }), win('week', { judged: false })] }));
state('lanes-rest',
  check('words', async (page, locale) => {
    await open(page, locale, allLast());
    await says(laneRest(page), fact('lanes-rest', locale, 0, { n: '3' }));
    await open(page, locale, someLast());
    await says(laneRest(page), fact('lanes-rest', locale, 1, { n: '3', m: '2' }));
    await open(page, locale, changing());
    await says(laneRest(page), fact('lanes-rest', locale, 2, { n: '1' }));
  }, { 'zh-CN': WORDS }),
  check('no action, no other lanes', async (page, locale) => {
    await open(page, locale, allLast());
    await expect(lanes(page)).toHaveCount(3);
    await expect(laneRest(page).locator('button, a, [data-act]')).toHaveCount(0);
  }),
  check('one line that ends in an ellipsis', async (page, locale) => {
    await open(page, locale, changing());
    const style = await laneRest(page).evaluate(node => {
      const { whiteSpace, textOverflow } = getComputedStyle(node);
      return { whiteSpace, textOverflow };
    });
    expect(style).toEqual({ whiteSpace: 'nowrap', textOverflow: 'ellipsis' });
  }),
  check("nothing about the others but the row's three sentences", async (page, locale) => {
    await open(page, locale, unjudgedRest());
    await expect(lanes(page)).toHaveCount(3);
    const sentences = [0, 1, 2].map(index => plain(fact('lanes-rest', locale, index, { n: '5', m: '0' })));
    for (const said of await laneRest(page).allInnerTexts()) expect(sentences).toContain(plain(said));
  }, both(MORE_WORDS)));

state('monthly-column-only',
  check('words', async (page, locale) => {
    await open(page, locale, monthly());
    await expect(labels(page)).toHaveCount(1);
    await says(labels(page), fact('monthly-column-only', locale, 0));
    await says(rows(page).first(), fact('monthly-column-only', locale, 1, { t: locale === 'en' ? '20d' : '20天' }));
  }),
  check('one column, lanes on 30 days', async (page, locale) => {
    await open(page, locale, monthly());
    await expect(rows(page).first().locator('[data-role=quota-value]')).toHaveCount(1);
    await expect(page.locator('[data-role=tape-day]').first()).toHaveText(/30/);
  }),
  check('action', async (page, locale) => {
    await open(page, locale, monthly());
    await opensMember(page, rows(page).nth(2), 2);
  }),
  check('the column word stays clear of the title', async (page, locale) => {
    await open(page, locale, monthly());
    const head = await box(title(page)), column = await box(labels(page));
    expect(head.x + head.width).toBeLessThanOrEqual(column.x);
  }));

/** Five rows and more, weeks beside a month. Codex's short window is a day, which neither column title names. */
function dayBesideColumns() {
  const made = scene([sub('Codex', { windows: [win('five', { left: 10 }), win('week', { left: 80, reset: after(99) })] }),
    ...many(5).slice(1), sub('Kimi', { tool: 'kimi', windows: [win('month', { left: 64, reset: after(24 * 20) })] })]);
  Object.assign(made.data.projection.rows[0].accounts[0].windows[0],
    { role: 'daily', durationSeconds: 86_400, label: { en: 'Daily', zh: '每日' } });
  return made;
}
state('second-column-mixed',
  check('words', async (page, locale) => {
    await open(page, locale, mixed());
    await says(labels(page), fact('second-column-mixed', locale, 0));
    await says(rowNamed(page, 'Claude Code'), fact('second-column-mixed', locale, 1, { t: locale === 'en' ? '10d' : '10天' }));
  }),
  check('the week behind a tighter month is hidden', async (page, locale) => {
    await open(page, locale, mixed());
    await expect(rowNamed(page, 'Claude Code').locator('[data-column=long] [data-role=reading-number]')).toHaveText(/^20/);
    await expect(rowNamed(page, 'Claude Code')).not.toContainText('80');
  }),
  check('a window the columns do not name gets no word of its own', async (page, locale) => {
    await open(page, locale, dayBesideColumns());
    await expect(labels(page).nth(1)).toHaveText(new RegExp(`^${fact('second-column-mixed', locale, 0)}$`, 'i'));
    const figure = rowNamed(page, 'Codex').locator('[data-column=short]');
    await expect(figure).toContainText('10%');
    // The row writes a figure and its wait; "mo" is the one word before them.
    const wait = fact('second-column-mixed', locale, 1, { t: locale === 'en' ? '3h' : '3时' }).split(' · ')[1];
    expect(plain(await figure.locator('.te-reading-clip').innerText())).toBe(plain(`10%${wait}`));
  }, both(MORE_WORDS)),
  check('action', async (page, locale) => {
    await open(page, locale, mixed());
    await opensMember(page, rowNamed(page, 'Claude Code'), 1);
  }),
  check('numbers and times are whole', async (page, locale) => {
    await open(page, locale, mixed());
    await uncut(page, '[data-role=reading-number]');
    await uncut(page, '[data-role=quota-value] small');
  }));

const zcode = () => sub('ZCode', { tool: 'zai', label: 'GLM Pro', windows: [win('five', { left: 68 }),
  win('week', { left: 61, reset: after(96) }), win('mcp', { left: 2, reset: after(300) })] });
async function noCount(page) {
  await expect(screen(page)).not.toContainText('MCP');
  await expect(page.locator('[data-role=reading-number]', { hasText: /^2%$/ })).toHaveCount(0);
  await expect(page.locator('[data-window=mcp]')).toHaveCount(0);
}
state('monthly-mcp',
  check('the count is not shown beside other subscriptions', async (page, locale) => {
    await open(page, locale, scene([zcode(), two()]));
    await noCount(page);
  }),
  check('the count is not shown for one subscription', async (page, locale) => {
    await open(page, locale, scene([zcode()]));
    await noCount(page);
  }, both(FOLLOW_UP)));

state('current',
  check('words', async (page, locale) => {
    await open(page, locale, four());
    await says(rows(page).first(), fact('current', locale, 0, { t: locale === 'en' ? '3h' : '3时' }));
  }),
  check('white main number, grey other, bar with a needle', async (page, locale) => {
    await open(page, locale, four());
    const found = rows(page).first().locator('[data-role=quota-value]');
    await expect(found.filter({ has: page.locator('.needle') })).toHaveCount(2);
    await expect(rows(page).first().locator('[data-role=quota-value].te-secondary')).toHaveCount(1);
  }),
  check('action', async (page, locale) => {
    await open(page, locale, four());
    await opensMember(page, rows(page).first(), 0);
  }),
  check('the time is whole', async (page, locale) => {
    await open(page, locale, scene(longNamed([plan('Codex', { windows: [win('five', { reset: after(4.98) }),
      win('week', { reset: after(24 * 6 + 23) })] }), two()])));
    await uncut(page, '[data-role=quota-value] small');
  }));

const old = (minutes, options = {}) => plan('Codex', { observed: minutesAgo(minutes), state: 'stale', ...options });
const oldWithMarks = () => scene([old(80, { running: true, windows: [win('five', { left: 62 }),
  win('week', { left: 20, reset: after(99), runOut: FRI_1530 })] }), two()],
{ events: [resetEvent('codex', 'announced', FRI_2042)], peaks: weekdayPeaks('codex') });
const keptWindow = () => scene([plan('Codex', { windows: [win('five', { left: 62 }),
  win('week', { left: 71, reset: after(99), observed: SEEN_0920 })] }), two()]);
state('old',
  check('age in place of the plan', async (page, locale) => {
    const [minutes, date] = choices('old', locale, 0, { n: '15' });
    await open(page, locale, scene([old(15), two()]));
    await says(rows(page).first().locator('.te-glance-plan'), minutes);
    await open(page, locale, scene([old(80), two()]));
    await says(rows(page).first().locator('.te-glance-plan'), date);
  }),
  check('grey, no warning, no lamp, no lane pattern; marks stay', async (page, locale) => {
    await open(page, locale, oldWithMarks());
    const row = rows(page).first(), lane = lanes(page).first();
    await expect(row.locator('[data-role=quota-value].te-secondary')).toHaveCount(2);
    await expect(row.locator('.te-warning, .te-glance-run-dot')).toHaveCount(0);
    await expect(lane.locator('.te-tape-available, .te-tape-forecast, .te-tape-empty-rail')).toHaveCount(0);
    await expect(lane.locator('.te-tape-glance-announced')).toHaveCount(1);
    await expect(lane.locator('.te-tape-peak')).not.toHaveCount(0);
  }),
  check('action', async (page, locale) => {
    await open(page, locale, scene([old(80), two()]));
    await opensMember(page, rows(page).first(), 0);
  }),
  check('a kept window says when it was read', async (page, locale) => {
    await open(page, locale, keptWindow());
    await says(rows(page).first(), choices('old', locale, 0)[1]);
  }, both(FOLLOW_UP)),
  check('name and plan give way, numbers do not', async (page, locale) => {
    await open(page, locale, scene(longNamed([old(80), two()])));
    await ellipsized(rows(page).first().locator('.te-reading-name'));
    await uncut(page, '[data-role=reading-number]');
  }));

const oldAmongSix = (change = {}) => scene(many(6, index => index === 0 ? { observed: SEEN_0920, state: 'stale', ...change } : {}));
state('kept-dense-old',
  check('words', async (page, locale) => {
    await open(page, locale, oldAmongSix());
    await says(rows(page).first().locator('.te-glance-read'), fact('kept-dense-old', locale, 0));
  }, both(FOLLOW_UP)),
  check('grey numbers', async (page, locale) => {
    await open(page, locale, oldAmongSix());
    await expect(rows(page).first().locator('[data-role=quota-value].te-secondary')).toHaveCount(2);
  }),
  check('no bar-end time on a kept window', async (page, locale) => {
    await open(page, locale, scene(many(6, index => index === 0 ? { windows: [win('five', { left: 62 }),
      win('week', { left: 71, reset: after(99), observed: SEEN_0920 })] } : {})));
    await expect(rows(page).first().locator('[data-column=long] [data-role=glance-back]')).toHaveCount(0);
  }),
  check('action', async (page, locale) => {
    await open(page, locale, oldAmongSix());
    await opensMember(page, rows(page).first(), 0);
  }),
  check('the name gives way, never the time', async (page, locale) => {
    await open(page, locale, oldAmongSix({ name: LONG }));
    await ellipsized(rows(page).first().locator('.te-reading-name'));
    await uncut(page, '.te-glance-read');
  }));

const failedKept = () => besideThree(kept('network'));
state('failed-reading-no-action',
  check('words', async (page, locale) => {
    await open(page, locale, failedKept());
    await says(rows(page).first().locator('.te-glance-plan'), fact('failed-reading-no-action', locale, 0));
  }, both(WORDS)),
  check('the full sentence on pointing', async (page, locale) => {
    await open(page, locale, failedKept());
    const titles = await rows(page).first().evaluate(node => [node, ...node.querySelectorAll('[title]')]
      .map(part => part.getAttribute('title') ?? '').join(' '));
    expect(plain(titles)).toContain(plain(fact('failed-reading-no-action', locale, 0, {}, 'tooltip')));
  }, both(FOLLOW_UP)),
  check('grey numbers, no ? and no warning', async (page, locale) => {
    await open(page, locale, failedKept());
    const row = rows(page).first();
    await expect(row.locator('[data-role=quota-value].te-secondary')).toHaveCount(2);
    await expect(row.locator('.te-badge')).toHaveCount(0);
  }),
  check('action', async (page, locale) => {
    await open(page, locale, failedKept());
    await opensMember(page, rows(page).first(), 0);
  }),
  check('the time is whole', async (page, locale) => {
    await open(page, locale, besideThree(kept('network', { name: LONG })));
    await ellipsized(rows(page).first().locator('.te-reading-name'));
    await uncut(page, '.te-glance-plan');
    await uncut(page, '[data-role=reading-number]');
  }));

const signedOutKept = () => besideThree(kept('login_expired'));
state('failed-reading-user-must-act',
  check('words', async (page, locale) => {
    await open(page, locale, signedOutKept());
    await says(rows(page).first(), fact('failed-reading-user-must-act', locale, 0));
  }, both(FOLLOW_UP)),
  check('grey numbers stay, no warning, the time of the last read is spoken', async (page, locale) => {
    await open(page, locale, signedOutKept());
    const row = rows(page).first();
    await expect(row.locator('[data-role=reading-number]')).toHaveCount(2);
    await expect(row.locator('.te-warning, .te-glance-pace')).toHaveCount(0);
    await expect(row).toHaveAccessibleName(/09:20/);
  }),
  check('action', async (page, locale) => {
    await open(page, locale, signedOutKept());
    await opensMember(page, rows(page).first(), 0);
  }),
  check('the time is whole', async (page, locale) => {
    await open(page, locale, besideThree(kept('login_expired', { name: LONG })));
    await uncut(page, '.te-glance-plan');
  }));

const signedOutLost = (options = {}) => besideThree(lostReading('login_expired', options));
state('failed-no-valid-reading-must-act',
  check('the cause and the last good read', async (page, locale) => {
    await open(page, locale, signedOutLost());
    const [cause, last] = facts('failed-no-valid-reading-must-act', locale);
    await says(rowNamed(page, 'Codex'), cause, last);
  }, both(FOLLOW_UP)),
  check('no numbers, bars or lane values', async (page, locale) => {
    await open(page, locale, signedOutLost());
    const row = rowNamed(page, 'Codex');
    await expect(row.locator('[data-role=reading-number], .te-bar')).toHaveCount(0);
    await expect(page.locator('.te-tape-available[data-tip^="Codex"]')).toHaveCount(0);
  }),
  check('action', async (page, locale) => {
    await open(page, locale, signedOutLost());
    await opensMember(page, rowNamed(page, 'Codex'), 0);
  }),
  check('a deliberate sign-out is not shown', async (page, locale) => {
    await open(page, locale, besideThree(lostReading('not_signed_in')));
    await expect(rows(page)).toHaveCount(3);
  }));

const CAUSES = ['login_expired', 'file_unreadable', 'keychain_denied'];
const causes = () => scene(many(3, index => ({ failure: CAUSES[index], value: 'retained', observed: SEEN_1218,
  windows: expired() })));
state('failed-cause-texts',
  check('the cause by type', async (page, locale) => {
    await open(page, locale, causes());
    for (const [index, cause] of choices('failed-cause-texts', locale).entries()) await says(rows(page).nth(index), cause);
  }, both(FOLLOW_UP)),
  check('action', async (page, locale) => {
    await open(page, locale, scene(many(3, index => ({ failure: CAUSES[index], value: 'retained', observed: SEEN_0920 }))));
    await opensMember(page, rows(page).nth(2), 2);
  }));

async function absent(page, name) {
  await expect(rows(page)).toHaveCount(3);
  await expect(rowNamed(page, name)).toHaveCount(0);
  await expect(lanes(page)).toHaveCount(3);
  await expect(screen(page)).not.toContainText(name);
}
state('failed-without-last-reading',
  check('the row and its lane are not there', async (page, locale) => {
    for (const failure of ['network', 'not_signed_in']) {
      await open(page, locale, besideThree(neverRead(failure)));
      await absent(page, 'Codex');
    }
  }));
state('failed-no-information-no-action',
  check('the row and its lane are not there', async (page, locale) => {
    await open(page, locale, besideThree(lostReading('timeout')));
    await absent(page, 'Codex');
  }));

const allKept = () => scene(many(3, () => ({ failure: 'network', value: 'retained', observed: SEEN_0920 })));
state('all-failed-kept',
  check('words', async (page, locale) => {
    await open(page, locale, allKept());
    await says(conclusion(page), fact('all-failed-kept', locale));
  }),
  check('grey rows, no run-out or reset sentence', async (page, locale) => {
    await open(page, locale, allKept());
    await expect(page.locator('.te-glance-row.stale')).toHaveCount(3);
    await expect(conclusion(page).locator('.te-warning, .te-tape-event-mark, [data-role=glance-basis]')).toHaveCount(0);
  }),
  check('action', async (page, locale) => {
    await open(page, locale, allKept());
    await opensMember(page, rows(page).nth(1), 1);
  }),
  check('one whole line', async (page, locale) => {
    await open(page, locale, allKept());
    await uncut(page, '[data-role=glance-conclusion]');
  }));

const someUnread = judged => scene([plan('Codex', judged ? {} : { windows: [win('five', { judged: false }), win('week', { judged: false })] }),
  two(), old(80, { tool: 'cursor' })].map((member, index) => index === 2 ? { ...member, name: 'Cursor' } : member));
state('some-unreadable-rest-last',
  check('the count of those that can be read', async (page, locale) => {
    await open(page, locale, someUnread(true));
    await says(conclusion(page), fact('some-unreadable-rest-last', locale, 0, { n: '2' }));
  }, both(FOLLOW_UP)),
  check('no judgement', async (page, locale) => {
    await open(page, locale, someUnread(false));
    await says(conclusion(page), fact('some-unreadable-rest-last', locale, 0, {}, 'no_judgement'));
  }, both(FOLLOW_UP)),
  check('nothing current', async (page, locale) => {
    await open(page, locale, scene([old(80), old(80, { tool: 'cursor' })]));
    await says(conclusion(page), fact('some-unreadable-rest-last', locale, 0, {}, 'nothing_current'));
  }),
  check('action', async (page, locale) => {
    await open(page, locale, someUnread(true));
    await opensMember(page, rows(page).nth(1), 1);
  }));

state('conclusion-calm',
  check('words', async (page, locale) => {
    const [alone, all] = choices('conclusion-calm', locale, 0);
    await open(page, locale, scene([plan('Codex')]));
    await says(conclusion(page), alone);
    await open(page, locale, four());
    // The pace in brackets belongs to both sentences.
    await says(conclusion(page), all);
  }, { 'zh-CN': WORDS }),
  check('no name, no action', async (page, locale) => {
    await open(page, locale, four());
    await expect(conclusion(page).locator('button, .te-name, b')).toHaveCount(0);
  }),
  check("one of the row's two sentences and no window named", async (page, locale) => {
    // One subscription whose MCP count, listed beside its plan, is behind.
    await open(page, locale, scene([sub('Codex', { windows: [win('five', { left: 90 }), win('week', { left: 90, reset: after(99) }),
      win('mcp', { left: 2, reset: after(600) })] })]));
    const sentences = choices('conclusion-calm', locale, 0).map(words => plain(words.split(/ \(|（/)[0]));
    expect(sentences).toContain(plain(await conclusion(page).locator(':scope > span').innerText()));
  }, both(MORE_WORDS)),
  check('the line is whole', async (page, locale) => {
    await open(page, locale, four());
    await uncut(page, '[data-role=glance-conclusion]');
  }));

const runOut = (name = 'Codex') => besideThree(sub(name, { windows: [win('five', { left: 90, reset: after(3) }),
  win('week', { left: 20, reset: after(99), runOut: FRI_1530 })] }));
const named = name => ({ '名称': name, name });
async function namedLine(page, locale, made, id, index = 0, values = {}) {
  await open(page, locale, made);
  await says(conclusion(page), fact(id, locale, index, { ...named('Codex'), ...values }));
}
const eventName = page => conclusion(page).locator('[data-act=glance-open]');
/** A long name is cut at 140 px, the pace goes first and the time stays. */
async function longEvent(page, time) {
  await ellipsized(eventName(page).locator('b'), 140);
  await expect(conclusion(page).locator('[data-role=glance-basis]:visible, [data-role=pace-lead]:visible')).toHaveCount(0);
  await says(conclusion(page), time);
  await uncut(page, '[data-role=glance-conclusion] [data-estimate]');
}
state('conclusion-run-out',
  check('words', async (page, locale) => {
    await open(page, locale, runOut('Kimi'));
    // The pace opens the line in its own element, so that it can give way first.
    const [pace, line] = fact('conclusion-run-out', locale, 0, named('Kimi')).split(/(?<=, |，)/);
    await says(conclusion(page), line);
    await expect(conclusion(page).locator('[data-role=pace-lead]')).toHaveText(pace.trim());
  }, { 'zh-CN': WORDS }),
  check('"!" on the row', async (page, locale) => {
    await open(page, locale, runOut('Kimi'));
    await expect(rows(page).first().locator('.te-warning')).toHaveCount(1);
  }),
  check('no calm sentence', async (page, locale) => {
    await open(page, locale, runOut());
    await silent(conclusion(page), ...choices('conclusion-calm', locale, 0).map(words => words.split(/ \(|（/)[0]));
  }),
  check('the name opens the Deck on it', async (page, locale) => {
    await open(page, locale, runOut());
    await opensMember(page, eventName(page), 0);
  }),
  check('the pace and the name give way, not the time', async (page, locale) => {
    await open(page, locale, runOut(LONG));
    await longEvent(page, '15:30');
  }, both(FOLLOW_UP)));

const usedUp = (name = 'Codex') => besideThree(spent(name, 'codex'));
state('used-up',
  check('words', async (page, locale) => {
    await open(page, locale, usedUp());
    const [word, back] = facts('used-up', locale);
    await says(rows(page).first(), word, fill(back, { t: locale === 'en' ? '1d 3h' : '1天3时' }));
  }, { en: FOLLOW_UP }),
  check('the same words in a dense row', async (page, locale) => {
    await open(page, locale, scene([spent('Codex', 'codex'), ...many(6).slice(1)]));
    const [word, back] = facts('used-up', locale);
    await says(rows(page).first(), word, fill(back, { t: locale === 'en' ? '2d' : '2天' }));
  }, both(FOLLOW_UP)),
  check('the return in the line', async (page, locale) => {
    await namedLine(page, locale, usedUp(), 'used-up', 2);
  }, { 'zh-CN': WORDS }),
  check('empty bar, no percentage, no warning', async (page, locale) => {
    await open(page, locale, usedUp());
    const cell = rows(page).first().locator('[data-column=short]');
    await expect(cell.locator('.te-bar .lit, .te-warning')).toHaveCount(0);
    await expect(cell).not.toContainText('%');
  }),
  check('action', async (page, locale) => {
    await open(page, locale, usedUp());
    await opensMember(page, rows(page).first(), 0);
  }),
  check('the time is whole', async (page, locale) => {
    await open(page, locale, usedUp(LONG));
    await uncut(page, '[data-role=quota-value] small');
  }));

const unknownReturn = () => besideThree(spent('Codex', 'codex', null));
state('used-up-unknown-return',
  check('words', async (page, locale) => {
    await open(page, locale, unknownReturn());
    const cell = rows(page).first().locator('[data-column=short]');
    const [word, unknown] = facts('used-up-unknown-return', locale);
    await says(cell, word);
    await expect(cell.locator('small')).toHaveText(new RegExp(`^${unknown}$`, 'i'));
  }, { en: FOLLOW_UP, 'zh-CN': WORDS }),
  check('no countdown, no needle', async (page, locale) => {
    await open(page, locale, unknownReturn());
    const cell = rows(page).first().locator('[data-column=short]');
    await expect(cell.locator('.needle')).toHaveCount(0);
    await expect(cell).not.toContainText(/\d/);
  }),
  check('the words are whole', async (page, locale) => {
    await open(page, locale, unknownReturn());
    await uncut(page, '[data-role=quota-value] small');
  }));

const everything = (name = 'Codex', reset = THU_1242) => scene([spent(name, 'codex', reset),
  spent('Claude Code', 'claude', reset === null ? null : after(24 * 3))]);
state('everything-used-up',
  check('words', async (page, locale) => {
    await open(page, locale, everything());
    await expect.poll(async () => plain(await conclusion(page).innerText()))
      .toBe(plain(fact('everything-used-up', locale, 0, named('Codex'))));
  }, both(FOLLOW_UP)),
  check('no percentage in the used-up cells', async (page, locale) => {
    await open(page, locale, everything());
    for (const cell of await page.locator('[data-role=quota-value][data-column=short]').all()) await expect(cell).not.toContainText('%');
  }),
  check('the name opens the Deck on it', async (page, locale) => {
    await open(page, locale, everything());
    await expect(conclusion(page).getByRole('button')).toHaveCount(1);
    await opensMember(page, conclusion(page).getByRole('button'), 0);
  }, both(FOLLOW_UP)),
  check('the name gives way, never the time', async (page, locale) => {
    await open(page, locale, everything(LONG));
    await says(conclusion(page), '12:42');
    await uncut(page, '[data-role=glance-conclusion]');
  }));

state('everything-used-up-unknown',
  check('words', async (page, locale) => {
    await open(page, locale, everything('Codex', null));
    await says(conclusion(page), fact('everything-used-up-unknown', locale));
  }, { en: FOLLOW_UP }),
  check('no name, no time', async (page, locale) => {
    await open(page, locale, everything('Codex', null));
    await expect(conclusion(page)).not.toContainText(/Codex|Claude|\d/);
  }),
  check('action', async (page, locale) => {
    await open(page, locale, everything('Codex', null));
    await opensMember(page, rows(page).nth(1), 1);
  }),
  check('one whole line', async (page, locale) => {
    await open(page, locale, everything('Codex', null));
    await uncut(page, '[data-role=glance-conclusion]');
  }));

const api = balance => sub('OpenRouter', { tool: 'openrouter', api: true, balance, currency: 'CNY' });
/** A pay-per-use account with no wallet, and local history that measured what it spent today. */
function spending() {
  const made = besideThree(sub('OpenRouter', { tool: 'openrouter', api: true, balance: null }));
  const range = usd => ({ state: 'measured', tokens: 120000, unit: 'total', estimatedUsd: usd });
  made.data.history = { ...made.data.history, coverage: 'local-history', subscriptions: [{ subscriptionRef: memberRef(0),
    sources: [], usage: { today: range(3.4), recent7d: range(11.2), recent30d: range(40) } }] };
  return made;
}
state('paid-use-api',
  check('today\'s spend', async (page, locale) => {
    await open(page, locale, spending());
    await says(rows(page).first(), ...facts('paid-use-api', locale).flatMap(text => text.split(' / ')));
  }, both(FOLLOW_UP)),
  check('no bars, no reset', async (page, locale) => {
    await open(page, locale, besideThree(api(12.5)));
    await expect(rows(page).first().locator('.te-bar, [data-role=glance-back], .needle')).toHaveCount(0);
  }),
  check('action', async (page, locale) => {
    await open(page, locale, besideThree(api(12.5)));
    await opensMember(page, rows(page).first(), 0);
  }));

const overage = (name = 'Codex') => besideThree(sub(name, { windows: [win('five', { left: 0, full: true, reset: after(2) }),
  win('week', { left: 40, reset: after(99) })] }));
state('paid-use-overage',
  check('words', async (page, locale) => {
    await open(page, locale, overage());
    await says(rows(page).first(), fact('paid-use-overage', locale));
  }, both(FOLLOW_UP)),
  check('the full sentence on pointing', async (page, locale) => {
    await open(page, locale, overage());
    const titles = await rows(page).first().evaluate(node => [...node.querySelectorAll('[title]')]
      .map(part => part.getAttribute('title')).join(' '));
    expect(plain(titles)).toContain(plain(fact('paid-use-overage', locale, 0, {}, 'tooltip')));
  }),
  check('0% and no "used up"', async (page, locale) => {
    await open(page, locale, overage());
    const cell = rows(page).first().locator('[data-column=short]');
    await expect(cell.locator('[data-role=reading-number]')).toHaveText('0%');
    await silent(cell, fact('used-up', locale, 0));
  }),
  check('action', async (page, locale) => {
    await open(page, locale, overage());
    await opensMember(page, rows(page).first(), 0);
  }),
  check('the time is whole', async (page, locale) => {
    await open(page, locale, overage(LONG));
    await uncut(page, '[data-role=quota-value] small');
  }));

state('prepaid-balance',
  check('amount and label', async (page, locale) => {
    await open(page, locale, besideThree(api(12.5)));
    const [amount, label] = fact('prepaid-balance', locale).split(' ');
    await says(rows(page).first(), amount);
    await expect(rows(page).first().locator('.te-glance-wallet small')).toHaveText(new RegExp(`^${label}$`, 'i'));
  }, both(FOLLOW_UP)),
  check('the wallet label', async (page, locale) => {
    await open(page, locale, besideThree(api(12.5)));
    await says(rows(page).first(), fact('prepaid-balance', locale, 0, {}, 'tooltip'));
  }),
  check('no bars, reset times or spend', async (page, locale) => {
    await open(page, locale, besideThree(api(12.5)));
    await expect(rows(page).first().locator('.te-bar, [data-role=glance-back], .needle')).toHaveCount(0);
  }),
  check('action', async (page, locale) => {
    await open(page, locale, besideThree(api(12.5)));
    await opensMember(page, rows(page).first(), 0);
  }),
  check('a long amount is never cut', async (page, locale) => {
    await open(page, locale, scene([api(123456789.5), ...many(5)]));
    await uncut(page, '.te-glance-wallet b');
  }));

const announced = (name = 'Codex') => scene([plan(name), two()], { events: [resetEvent('codex', 'announced', FRI_2042)] });
state('announced-reset',
  check('words', async (page, locale) => {
    await open(page, locale, announced());
    await says(conclusion(page), fact('announced-reset', locale));
  }, { en: FOLLOW_UP, 'zh-CN': WORDS }),
  check('diamond on the lane, no calm sentence', async (page, locale) => {
    await open(page, locale, announced());
    await expect(lanes(page).first().locator('.te-tape-glance-announced')).toHaveCount(1);
    await silent(conclusion(page), ...choices('conclusion-calm', locale, 0).map(words => words.split(/ \(|（/)[0]));
  }),
  check('the name opens the Deck on it', async (page, locale) => {
    await open(page, locale, announced());
    await opensMember(page, eventName(page), 0);
  }),
  check('the name gives way, never the time', async (page, locale) => {
    await open(page, locale, announced(LONG));
    await ellipsized(eventName(page).locator('b'), 140);
    await says(conclusion(page), '20:42');
    await uncut(page, '[data-role=glance-conclusion] [data-estimate]');
  }, { 'zh-CN': FOLLOW_UP }));

const confirmed = () => scene([plan('Codex'), two()], { events: [resetEvent('codex', 'confirmed', FRI_2042)] });
state('confirmed-reset',
  check('words', async (page, locale) => {
    await open(page, locale, confirmed());
    await says(conclusion(page), fact('confirmed-reset', locale, 0, { '时间': '五 20:42', time: 'Fri 20:42' }));
  }),
  check('not "unconfirmed"', async (page, locale) => {
    await open(page, locale, confirmed());
    await silent(conclusion(page), locale === 'en' ? 'unconfirmed' : '待确认');
  }),
  check('the name opens the Deck on it', async (page, locale) => {
    await open(page, locale, confirmed());
    await opensMember(page, eventName(page), 0);
  }),
  check('one whole line', async (page, locale) => {
    await open(page, locale, confirmed());
    await uncut(page, '[data-role=glance-conclusion] [data-estimate]');
  }));

state('strip',
  check('words', async (page, locale) => {
    await open(page, locale, four());
    await expect(page.locator('[data-role=tape-day], .te-tape-now')
      .filter({ hasText: new RegExp(`^${fact('strip', locale)}$`, 'i') })).toHaveCount(1);
  }, both(FOLLOW_UP)),
  check('read only', async (page, locale) => {
    await open(page, locale, four());
    await expect(page.locator('[data-act=tape-previous], [data-act=tape-next], [data-role=te-range-key]:visible')).toHaveCount(0);
    await expect(page.locator('[data-role=tape-lane] button')).toHaveCount(0);
  }),
  check('a long lane name is cut', async (page, locale) => {
    await open(page, locale, four({ name: LONG }));
    const label = lanes(page).first().locator(':scope > *').first();
    await ellipsized(label, 68);
  }));

const peaksOne = (status = 'confirmed') => scene([plan('ZCode', { tool: 'zai' })], { peaks: weekdayPeaks('zai', status) });
const peaksMany = () => scene([plan('ZCode', { tool: 'zai' }), two()], { peaks: weekdayPeaks('zai') });
state('peak-known-one',
  check('words', async (page, locale) => {
    await open(page, locale, peaksOne());
    await says(screen(page), fact('peak-known-one', locale));
  }, both(FOLLOW_UP)),
  check('hatching on the lane', async (page, locale) => {
    await open(page, locale, peaksOne());
    await expect(page.locator('[data-role=tape-lane] .te-tape-peak')).not.toHaveCount(0);
  }));

state('peak-known-many',
  check('hatching on that lane only, no legend', async (page, locale) => {
    await open(page, locale, peaksMany());
    await expect(lanes(page).nth(0).locator('.te-tape-peak')).not.toHaveCount(0);
    await expect(lanes(page).nth(1).locator('.te-tape-peak')).toHaveCount(0);
    await expect(page.locator('[data-role=te-peak-note]')).toHaveCount(0);
  }));

const rulesMissing = () => scene([plan('ZCode', { tool: 'zai' })]);
state('peak-unavailable',
  check('words in the place of the legend', async (page, locale) => {
    await open(page, locale, rulesMissing());
    await says(screen(page), fact('peak-unavailable', locale));
  }, both(FOLLOW_UP)),
  check('tooltip only with several subscriptions', async (page, locale) => {
    await open(page, locale, scene([plan('ZCode', { tool: 'zai' }), two()]));
    await silent(screen(page), fact('peak-unavailable', locale));
    await expect(lanes(page).first()).toHaveAttribute('title', new RegExp(fact('peak-unavailable', locale)));
  }),
  check('no hatching', async (page, locale) => {
    await open(page, locale, rulesMissing());
    await expect(page.locator('.te-tape-peak')).toHaveCount(0);
  }));

state('peak-tentative',
  check('the legend says tentative', async (page, locale) => {
    await open(page, locale, peaksOne('tentative'));
    await says(screen(page), fact('peak-tentative', locale, 0, { '时段': '工作日 10–18', hours: 'weekdays 10–18' }));
  }, both(FOLLOW_UP)));

const longOne = () => four({ name: LONG });
state('long-name',
  check('cut with an ellipsis, start kept', async (page, locale) => {
    await open(page, locale, longOne());
    const name = rows(page).first().locator('.te-reading-name');
    await ellipsized(name);
    await says(name, fact('long-name', locale, 0, { '名称前段': LONG.slice(0, 8), 'start of name': LONG.slice(0, 8) }).replace('…', ''));
  }),
  check('twins get a tag', async (page, locale) => {
    await open(page, locale, scene([plan(LONG, { label: 'Max' }), plan(LONG, { label: 'Pro' })]));
    await expect(rows(page).first()).toContainText('Max');
    await expect(rows(page).nth(1)).toContainText('Pro');
  }),
  check('action', async (page, locale) => {
    await open(page, locale, longOne());
    await opensMember(page, rows(page).first(), 0);
  }),
  check('the name stops at 112 px', async (page, locale) => {
    await open(page, locale, longOne());
    await ellipsized(rows(page).first().locator('.te-reading-name'), 112);
  }, both(FOLLOW_UP)),
  check('numbers and times are whole', async (page, locale) => {
    await open(page, locale, longOne());
    await uncut(page, '[data-role=reading-number]');
    await uncut(page, '[data-role=quota-value] small');
  }));

state('running',
  check('a 3 px lamp left of the logo', async (page, locale) => {
    await open(page, locale, besideThree(plan('Codex', { running: true })));
    const row = rows(page).first(), lamp = row.locator('.te-glance-run-dot');
    await expect(lamp).toBeVisible();
    const at = await box(lamp), logo = await box(row.locator('strong>*').first());
    near(at.width, 3, 1);
    expect(at.x).toBeLessThanOrEqual(logo.x);
  }),
  check('none when old or failed', async (page, locale) => {
    for (const first of [old(80, { running: true }), kept('network', { running: true })]) {
      await open(page, locale, besideThree(first));
      await expect(page.locator('.te-glance-run-dot')).toHaveCount(0);
    }
  }));

state('hidden-one',
  check('absent from rows, lanes, counts and the line', async (page, locale) => {
    const made = scene(many(6, index => index === 1 ? { windows: [win('week', { left: 4, reset: after(99), runOut: FRI_1530 })] } : {}),
      { hidden: [1] });
    await open(page, locale, made);
    await says(title(page), fact('rows-5-8', locale, 0, { n: '5' }));
    await expect(rows(page)).toHaveCount(5);
    await expect(screen(page)).not.toContainText('Claude');
    await expect(conclusion(page).locator('.te-warning')).toHaveCount(0);
  }));

const rowLink = page => screen(page).locator('button[data-act]:not([data-act=glance-open])');
async function emptyScreen(page, locale, made, id, { rowless = true } = {}) {
  await open(page, locale, made);
  await says(screen(page), ...facts(id, locale));
  if (rowless) await expect(rows(page)).toHaveCount(0);
}
async function noRowsOrStrip(page, locale, made) {
  await open(page, locale, made);
  await expect(rows(page)).toHaveCount(0);
  await expect(lanes(page)).toHaveCount(0);
}
/** The link stands above the sentence, 280 px wide at x 30. */
async function linkRow(page, locale, made, word) {
  await open(page, locale, made);
  const link = rowLink(page);
  await says(link, word);
  const at = await box(link);
  near(at.x, 30);
  near(at.width, 280);
}
const allHidden = () => scene(many(3), { hidden: [0, 1, 2] });
const someHiddenEmpty = () => scene([plan('Codex'), lostReading('timeout', { tool: 'claude' })], { hidden: [0] });
const noneKnown = () => scene([lostReading('timeout'), lostReading('network', { tool: 'claude' })]);
/** The three empty states share one link: design v5's place for adding a tool, here the Subscriptions page. */
const subscriptionsLink = locale => (locale === 'en' ? rowOf('all-hidden').action.split(' / ')[1] : rowOf('all-hidden').action.split(' / ')[0])
  .replace(/^row link /, '').split(' above')[0];
for (const [id, made] of [['all-hidden', allHidden], ['some-hidden-rest-empty', someHiddenEmpty],
  ['nothing-readable-none-has-information', noneKnown]]) {
  state(id,
    check('words', async (page, locale) => emptyScreen(page, locale, made(), id)),
    check('no rows, no strip', async (page, locale) => noRowsOrStrip(page, locale, made())),
    check('the Subscriptions link above the sentence', async (page, locale) => {
      await linkRow(page, locale, made(), subscriptionsLink(locale));
    }, both(FOLLOW_UP)),
    check('the link opens Subscriptions', async (page, locale) => {
      await open(page, locale, made());
      await expect(rowLink(page)).toHaveCount(1);
      await rowLink(page).click();
      expect((await lastAction(page)).action).toBe('openSettingsSubscriptions');
    }));
}

state('no-tool',
  check('words', async (page, locale) => {
    const { receive } = await open(page, locale, noTool());
    // The row's condition is a finished detection that found nothing; before one arrives nothing is known.
    expect(await receive('detected', { tools: [{ id: 'codex', name: 'Codex', detected: false }], idle: true })).toBe(true);
    await says(screen(page), ...facts('no-tool', locale));
    await expect(rows(page)).toHaveCount(0);
  }),
  check('no strip, no columns', async (page, locale) => {
    await noRowsOrStrip(page, locale, noTool());
    await expect(labels(page)).toHaveCount(0);
  }),
  check('the link opens Settings', async (page, locale) => {
    await open(page, locale, noTool());
    await rowLink(page).click();
    expect((await lastAction(page)).action).toBe('openSettingsSubscriptions');
  }),
  check('a 280 px row link', async (page, locale) => linkRow(page, locale, noTool(), facts('no-tool', locale)[0]), both(FOLLOW_UP)));

state('readers-off',
  check('words', async (page, locale) => emptyScreen(page, locale, off(), 'readers-off'), both(FOLLOW_UP)),
  check('no strip, no columns', async (page, locale) => {
    await noRowsOrStrip(page, locale, off());
    await expect(labels(page)).toHaveCount(0);
  }),
  check('the link opens Settings', async (page, locale) => {
    await open(page, locale, off());
    await rowLink(page).click();
    expect((await lastAction(page)).action).toBe('openSettingsSubscriptions');
  }),
  check('a 280 px row link', async (page, locale) => linkRow(page, locale, off(), facts('readers-off', locale)[0]), both(FOLLOW_UP)));

state('reading',
  check('words', async (page, locale) => emptyScreen(page, locale, noTool({ busy: true }), 'reading'), both(WORDS)),
  check('no rows, no strip, no action', async (page, locale) => {
    await noRowsOrStrip(page, locale, noTool({ busy: true }));
    await expect(rowLink(page)).toHaveCount(0);
  }),
  check('two lines', async (page, locale) => {
    await open(page, locale, noTool({ busy: true }));
    await uncut(page, '[data-role=te-engine-busy]');
  }));

const firstRun = () => scene([unallowed('Codex', 'codex'), unallowed('Claude Code', 'claude'), unallowed('Cursor', 'cursor')]);
async function detect(receive) {
  expect(await receive('detected', { tools: TOOLS.slice(0, 3).map(([id, name]) => ({ id, name, detected: true, quotaSources: ['runtime'] })) }))
    .toBe(true);
}
state('consent-first-run',
  check('words', async (page, locale) => {
    const { receive } = await open(page, locale, firstRun());
    await detect(receive);
    await says(screen(page), fact('consent-first-run', locale));
  }),
  check('tool rows waiting, each opening its consent', async (page, locale) => {
    const { receive } = await open(page, locale, firstRun());
    await detect(receive);
    const waiting = screen(page).locator('[data-act^="consent-review:"]');
    await expect(waiting).toHaveCount(3);
    const tool = (await waiting.nth(1).getAttribute('data-act')).slice('consent-review:'.length);
    await waiting.nth(1).click();
    expect(await lastAction(page)).toMatchObject({ action: 'glanceConsent', key: tool });
  }),
  check('no numbers, no strip', async (page, locale) => {
    const { receive } = await open(page, locale, firstRun());
    await detect(receive);
    await expect(cells(page)).toHaveCount(0);
    await expect(lanes(page)).toHaveCount(0);
  }));

state('consent-later',
  check('the row is not there', async (page, locale) => {
    const { receive } = await open(page, locale, besideThree(unallowed('Codex', 'codex')));
    await detect(receive);
    await absent(page, 'Codex');
  }),
  check('nor when the allowed one has no column', async (page, locale) => {
    // Allowed by the user, then by default without an account: neither has a column, and Claude Code and Cursor still wait.
    for (const consent of ['allowed', 'implicit']) {
      const made = scene([neverRead('not_signed_in'), unallowed('Claude Code', 'claude')]);
      if (consent === 'implicit') {
        Object.assign(made.data.projection.rows[0], { consent, state: 'failed', accounts: [] });
        made.data.subscriptions = [];
      }
      const { receive } = await open(page, locale, made);
      await detect(receive);
      await says(screen(page), ...facts('nothing-readable-none-has-information', locale));
      await expect(screen(page).locator('[data-act^="consent-review:"]')).toHaveCount(0);
      for (const name of ['Claude Code', 'Cursor']) await expect(screen(page)).not.toContainText(name);
    }
  }));

// ---- one test per state and language, and one per expected failure ----
test('every state of the table has its checks', () => {
  expect(Object.keys(STATES).sort()).toEqual(TABLE.map(row => row.id).sort());
});

for (const { id } of TABLE) for (const locale of LOCALES) {
  const checks = STATES[id] ?? [];
  const passing = checks.filter(entry => !entry.differs[locale]);
  if (passing.length) test(`${id} · ${locale}`, async ({ page }) => {
    for (const entry of passing) await test.step(entry.name, () => entry.run(page, locale));
  });
  for (const entry of checks.filter(entry => entry.differs[locale])) {
    test(`${id} · ${locale} · ${entry.name} · expected failure: ${entry.differs[locale]}`, async ({ page }) => {
      test.fail(true, `main differs from the table; repaired by ${entry.differs[locale]}`);
      await entry.run(page, locale);
    });
  }
}
