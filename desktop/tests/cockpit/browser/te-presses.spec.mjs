// SPDX-License-Identifier: MIT
// #4250 supersedes #2600 and #3295 on Where. One row has one destination today.
// The title, free space, tool and model each have their own press in the table.
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { deck, LOCALES, modelsData, NOW, PAGES, readTable, refs, session, whereData } from '../page-states-fixture.mjs';
import { shell } from '../fixture.mjs';
import { teEdgeFixture } from '../te-edge-fixture.mjs';
import { acceptanceFixture } from '../acceptance-fixture.mjs';

test.use({ timezoneId: 'UTC' });
const table = readTable('presses');
const key = (d, name) => d.page.locator(`[data-act="${name}"]`);
const pageKey = (d, name) => key(d, 'page' + PAGES[name]);
const pressed = button => expect(button).toHaveAttribute('aria-pressed', 'true', { timeout: 1000 });
const projects = d => d.page.locator('[data-role=te-where-projects]');
const list = d => d.page.locator('[data-role=te-where-sessions]');
const rows = d => list(d).getByRole('row');
const title = row => row.locator('[role=rowheader] b');
const model = row => row.locator('.te-where-model .te-name');
const tool = row => row.locator('.te-where-tool .te-name');
const lower = d => d.page.locator('.te-lower');
const comparison = d => lower(d).locator('.te-compare-head');
const selected = d => d.page.locator('[data-role=te-model-key][aria-pressed=true]');
const back = (d, way) => way === 'Esc' ? d.page.keyboard.press('Escape') :
  way === '全部' ? key(d, 'all').click() : d.page.locator('[data-back]').click();

function sessions({ unknown = false, unlisted = false, empty = false } = {}) {
  const data = whereData(ref => empty ? [] : Array.from({ length: 8 }, (_, i) => ({
    ...session(String(i), 1000, { ref: unknown ? null : ref, title: 'Work ' + i }),
    ...(unlisted && { model: 'unknown', modelDisplay: 'Aurora' }),
  })), { unbound: unknown });
  const usage = data.history.usage.recent7d;
  if (!unknown && !empty) usage.subscriptionProjects = [{
    subscriptionRef: refs(data)[0], sessionCount: 8, projects: [], otherProjects: 0,
    models: [{ model: 'model-a', effort: 'medium', lastObservedAt: NOW, tokens: 8000 }],
  }];
  return data;
}

async function where(d, options = {}) {
  const data = sessions(options);
  if (options.todayEmpty) data.history.usage.today = sessions({ empty: true }).history.usage.today;
  await d.open({ data, page: 'where', subscription: options.scoped ? 1 : undefined });
  await expect(rows(d)).toHaveCount(8);
  return rows(d).first();
}

// Keep setup and the existing behavior outside test.fail. A bad fixture must fail the test.
function differs(row) {
  test.fail(true, row.code_differs);
}

async function leaveDetails(d, row, target, name) {
  for (const way of row.back) {
    if (way === 'same') await target.click();
    else await back(d, way);
    await expect(projects(d)).toBeVisible();
    await target.click();
    await expect(lower(d)).toContainText(name);
  }
}

async function details(d, row, part, options) {
  const first = await where(d, options);
  const target = part(first);
  await expect(target).toBeVisible();
  await target.click();
  differs(row);
  await pressed(pageKey(d, 'where'));
  await pressed(key(d, 'all'));
  await expect(projects(d)).toHaveCount(0, { timeout: 1000 });
  await expect(lower(d)).toContainText('Work 0', { timeout: 1000 });
  await leaveDetails(d, row, target, 'Work 0');
}

async function route(d, row) {
  const scoped = row.from === 'Where subscription';
  await where(d, { scoped });
  const origin = key(d, scoped ? '0' : 'all');
  const last = rows(d).last();
  await list(d).focus();
  await d.page.keyboard.press('End');
  await expect(last).toBeFocused();
  const scroll = () => list(d).evaluate(node => node.scrollTop);
  const place = await scroll();
  expect(place).toBeGreaterThan(0);
  const target = row.press === 'Tool ›' ? tool(last) : model(last);
  await expect(target).toBeVisible();
  if (row.id !== 'P07') await expect(target.locator('..').locator('.te-lead-mark')).toBeVisible();
  for (const way of row.back) {
    await target.click();
    if (row.id === 'P07') differs(row);
    await pressed(key(d, '0'));
    if (row.to === 'Models at session effort') {
      await pressed(pageKey(d, 'models'));
      await expect(selected(d)).toHaveAttribute('title', 'Alpha');
      await expect(selected(d).locator('b')).toContainText('M');
    } else {
      await pressed(pageKey(d, 'where'));
      await expect(rows(d).first().locator('.te-where-tool .te-lead-mark')).toHaveCount(0);
    }
    await back(d, way);
    await pressed(pageKey(d, 'where'));
    await pressed(origin);
    await expect(last).toBeFocused();
    expect(await scroll()).toBe(place);
  }
}

async function inert(d, target) {
  await expect(target).toBeVisible();
  await expect(target.locator('.te-lead-mark')).toHaveCount(0);
  const active = () => d.page.locator('[aria-pressed=true]').evaluateAll(keys => keys.map(k => k.dataset.act));
  const before = await active();
  await target.click();
  expect(await active()).toEqual(before);
  await expect(d.page.locator('[data-back]')).toHaveCount(0);
}

async function quota(d, row) {
  await d.open({ data: modelsData(3), page: 'quota' });
  const name = d.page.locator('.te-reading-name:visible').first();
  await expect(name.locator('..').locator('.te-lead-mark')).toBeVisible();
  for (const way of row.back) {
    await name.click();
    await pressed(pageKey(d, 'quota'));
    await pressed(key(d, '0'));
    await back(d, way);
    await pressed(key(d, 'all'));
    await expect(name).toBeVisible();
    if (way !== '全部') await expect(d.page.locator('.te-reading').first()).toBeFocused();
  }
}

// #4225. Native tests check the entry's scope. Here the same row checks its page at the shell boundary.
async function entry(d, row) {
  const member = row.to === 'Quota subscription';
  const more = row.to === 'Quota All at first omitted';
  const data = more ? acceptanceFixture('nine').data : modelsData(3);
  await d.open({ data, page: 'quota' });
  const selection = { scope: member ? refs(data)[0] : 'all', ...(more && { glanceOffset: 7 }) };
  let revision = 0;
  for (const from of ['usage', 'where', 'models', 'alerts']) {
    await key(d, from === 'alerts' ? 'alerts' : 'page' + PAGES[from]).click();
    await d.receive('shell', { ...shell, range: '7d', ...selection, scopeRevision: ++revision });
    if (row.to === 'Last page') {
      if (from === 'alerts') await expect(key(d, 'alerts')).toHaveAttribute('aria-pressed', 'true');
      else await pressed(pageKey(d, from));
    } else {
      await pressed(pageKey(d, 'quota'));
      await pressed(key(d, member ? '0' : 'all'));
      if (more) await expect(d.page.locator('[data-role=page-index]')).toHaveText('2/3');
      await expect(key(d, 'alerts')).toHaveAttribute('aria-pressed', 'false');
    }
  }
}

async function compare(d, row, from) {
  test.slow(row.id === 'P21', 'Three models with two return paths each');
  const details = row.id === 'P32';
  if (details) {
    const data = modelsData(3);
    data.history = sessions({ unknown: true }).history;
    await d.open({ data, page: from });
    await expect(projects(d)).toBeVisible();
    await title(rows(d).first()).click();
  } else await d.open({ data: modelsData(3), page: from });
  const name = comparison(d).locator('.te-compare-name');
  const link = comparison(d).locator('[data-lead=model-comparison]');
  for (const index of details ? [0] : [0, 1, 2]) {
    const button = key(d, 'model' + index);
    await expect(button).toBeEnabled();
    const modelName = await button.getAttribute('title');
    const opened = async () => {
      await pressed(pageKey(d, from));
      await expect(selected(d)).toHaveAttribute('title', modelName);
      await expect(name).toHaveText(modelName, { timeout: 1000 });
    };
    for (const way of row.back) {
      await button.click();
      await opened();
      if (details) {
        await expect(projects(d)).toHaveCount(0);
        await expect(lower(d)).not.toContainText('Work 0');
      }
      if (row.id === 'P21') {
        await expect(link.locator('.te-lead-mark')).toBeVisible();
        await link.click();
        await pressed(pageKey(d, 'models'));
        await expect(selected(d)).toHaveAttribute('title', modelName);
        await back(d, way);
        await opened();
      }
      if (way === 'same' || row.id === 'P21') await button.click();
      else await back(d, way);
      await expect(comparison(d)).toHaveCount(0);
      await pressed(pageKey(d, from));
      if (details) await expect(projects(d)).toBeVisible();
    }
  }
}

async function levels(d, row) {
  const data = modelsData(3);
  const [alpha, , charlie] = data.details.publication.models;
  charlie.efforts.unshift(alpha.efforts[0]);
  await d.open({ data, page: 'models' });
  await key(d, 'model1').click();
  const point = d.page.locator('[data-role=te-model-point][data-model-id="model-c"]');
  const name = lower(d).locator('[data-role=te-answer][data-model-id="model-c"] .te-entry-name');
  const target = row.press === 'Dot' ? point.locator('circle').first() : name;
  await expect(target).toBeVisible();
  await target.click();
  if (row.press === 'Dot') await expect(selected(d)).toHaveAttribute('title', 'Charlie');
  differs(row);
  await expect(selected(d)).toHaveAttribute('title', 'Charlie', { timeout: 1000 });
  const ladder = d.page.locator('[data-role=te-effort-map] [data-level]');
  await expect(ladder).toHaveCount(2, { timeout: 1000 });
  await back(d, row.back[0]);
  await expect(ladder).toHaveCount(0);
  await pressed(pageKey(d, 'models'));
}

const alerts = d => d.page.locator('[data-role=te-reminder-list]');
const sent = d => d.page.evaluate(() => window.sent.filter(message => message.action));
async function update(d, row) {
  const data = modelsData(3);
  const known = row.id !== 'P25';
  const appearance = { teCanUpdate: row.id !== 'P35' };
  if (known) appearance.teUpdateReminder = '00000000-0000-4000-8000-0000000000aa';
  else {
    const first = data.projection.rows[0];
    first.state = 'failed';
    Object.assign(first.accounts[0], { valueState: 'retained', lastFailure: { code: 'schema_changed', at: NOW } });
  }
  await d.open({ data, page: 'quota', appearance });
  await key(d, 'alerts').click();
  await expect(alerts(d)).toBeVisible();
  const item = alerts(d).locator('li').filter({ hasText: known ? 'ModelPlan' : 'Codex' });
  await expect(item).toBeVisible();
  if (!appearance.teCanUpdate) {
    await expect(item.getByRole('button')).toHaveCount(0, { timeout: 1000 });
    await item.click();
    expect((await sent(d)).map(m => m.action)).not.toContain('teCheckUpdates');
    return;
  }
  const word = row.press.split(' / ')[d.locale === 'en' ? 0 : 1];
  const button = item.getByRole('button', { name: word, exact: true });
  await expect(button).toHaveCount(1, { timeout: 1000 });
  await expect(item.getByRole('button')).toHaveCount(1);
  await button.click();
  await expect(alerts(d)).toBeVisible();
  const actions = (await sent(d)).map(m => m.action);
  expect(actions).toContain('teCheckUpdates');
  if (known) expect(actions).toContain('teAcknowledgeUpdate');
  else expect(actions).not.toContain('openSettingsSubscriptions');
}

async function quotaAlert(d, row) {
  const data = teEdgeFixture('alerts-unread', NOW);
  const [record] = data.projection.unread.records;
  const button = key(d, 'alerts');
  const alert = alerts(d).locator(`[data-unread-id="${record.id}"]`);
  await d.open({ data, page: 'usage' });
  await button.click();
  await expect(alert).toBeVisible();
  await alert.click();
  await pressed(pageKey(d, 'quota'));
  await pressed(key(d, '0'));
  await expect(button).toHaveAttribute('aria-pressed', 'false');
  await expect(alerts(d)).toHaveCount(0);

  // The current Back key restores the origin. The table gives that job to Alerts.
  await d.page.locator('[data-back]').click();
  await pressed(pageKey(d, 'usage'));
  await expect(alert).toBeFocused();
  await alert.click();
  expect(row.back).toEqual(['Alerts again']);
  await button.click();
  await expect(alert).toBeVisible();
  differs(row);
  await pressed(pageKey(d, 'usage'));
  await expect(alert).toBeFocused();
}

async function acknowledge(d) {
  const data = teEdgeFixture('alerts-unread', NOW);
  const [record] = data.projection.unread.records;
  await d.open({ data, page: 'quota' });
  const button = key(d, 'alerts');
  await button.click();
  await expect(alerts(d).locator(`[data-unread-id="${record.id}"]`)).toBeVisible();
  const account = data.projection.rows[0].accounts[0];
  const weekly = account.windows.find(window => window.id === record.windowId);
  account.windows.push({ ...weekly, id: 'daily', role: 'daily', durationSeconds: 86400 });
  const later = { ...record, id: 'b'.repeat(32), windowId: 'daily' };
  data.projection.unread.records.push(later);
  await d.receive('display', { data });
  await expect(button).toHaveAttribute('data-unread', '2');
  await button.click();
  await expect(alerts(d)).toHaveCount(0);
  const acks = async () => (await sent(d)).filter(m => m.action === 'unreadAck').map(m => m.ids);
  expect(await acks()).toEqual([[record.id]]);
  data.projection.unread.records.shift();
  await d.receive('display', { data });
  await expect(button).toHaveAttribute('data-unread', '1');
  await button.click();
  await button.click();
  expect(await acks()).toEqual([[record.id], [later.id]]);
}

async function change(d, row) {
  const first = await where(d, { unknown: true, todayEmpty: row.id === 'P30' });
  await title(first).click();
  if (row.press === 'Page key') {
    await pageKey(d, 'usage').click();
    await pressed(pageKey(d, 'usage'));
  } else if (row.press === 'Subscription key') {
    await key(d, '0').click();
    await pressed(key(d, '0'));
  } else if (row.press === 'Session disappears') {
    await d.receive('display', { data: sessions({ empty: true }) });
  } else {
    await key(d, 'today').click();
    await pressed(key(d, 'today'));
  }
  if (row.to === 'Keep details') {
    await expect(first).toBeVisible();
    differs(row);
    await expect(projects(d)).toHaveCount(0);
    await expect(lower(d)).toContainText('Work 0', { timeout: 1000 });
    await leaveDetails(d, row, title(first), 'Work 0');
  } else {
    await expect(lower(d)).not.toContainText('Work 0');
    if (row.id !== 'P27') await pressed(pageKey(d, 'where'));
    if (row.to === 'Projects') {
      await expect(rows(d)).toHaveCount(0);
      await expect(projects(d)).toBeVisible();
    }
  }
}

const checks = {
  P01: (d, row) => details(d, row, title),
  P02: (d, row) => details(d, row, first => first.locator('.te-where-status')),
  P03: async (d, row) => {
    const first = await where(d);
    await title(first).click();
    differs(row);
    await expect(lower(d)).toContainText('Work 0', { timeout: 1000 });
    await title(rows(d).nth(1)).click();
    await expect(lower(d)).toContainText('Work 1');
    await expect(lower(d)).not.toContainText('Work 0');
    await leaveDetails(d, row, title(rows(d).nth(1)), 'Work 1');
  },
  P04: (d, row) => details(d, row, title, { unknown: true }),
  P05: route,
  P06: async (d, row) => {
    const first = await where(d, { scoped: true });
    await expect(first.locator('.te-where-tool .te-lead-mark')).toHaveCount(0);
    await tool(first).click();
    differs(row);
    await pressed(pageKey(d, 'where'));
    await expect(d.page.locator('[data-back]')).toHaveCount(0);
  },
  P07: route,
  P08: route,
  P09: async d => {
    await where(d);
    await inert(d, projects(d).locator('li').first());
  },
  P10: quota,
  P11: entry, P12: entry, P13: entry, P14: entry, P15: entry,
  P16: entry, P17: entry, P18: entry, P19: entry,
  P20: compare,
  P21: compare,
  P22: levels, P23: levels,
  P24: update, P25: update, P26: acknowledge,
  P27: change, P28: change, P29: change, P30: change, P31: change,
  P32: compare,
  P33: async d => inert(d, (await where(d, { unknown: true })).locator('.te-where-tool')),
  P34: async d => inert(d, (await where(d, { scoped: true, unlisted: true })).locator('.te-where-model')),
  P35: update,
  P39: quotaAlert,
};

for (const row of table) {
  if (!Object.hasOwn(checks, row.id)) continue;
  for (const locale of LOCALES) {
    const cases = ['P20', 'P21'].includes(row.id) ? table.find(item => item.id === 'P20').from.toLowerCase().split(', ') : [row.id === 'P32' ? 'where' : row.from];
    for (const from of cases) {
      if (row.id === 'P32' && row.code_differs) {
        test(`state P32 (${locale}), differs: session details must be open before the model press`, async ({ page }) => {
          const d = deck(page, locale, { expect });
          const first = await where(d, { unknown: true });
          await title(first).click();
          differs(row);
          await expect(lower(d)).toContainText('Work 0', { timeout: 1000 });
        });
      }
      const difference = row.code_differs && row.id !== 'P32' ? ', differs: ' : ' ';
      test(`state ${row.id} (${locale})${difference}${from} · ${row.press} → ${row.to}`, async ({ page }) => {
        await checks[row.id](deck(page, locale, { expect }), row, from);
      });
    }
  }
}

// #4218: what the comparison's name does depends on whether Models has an entry for the model.
for (const locale of LOCALES) {
  test(`comparison name (${locale}): only a model with a Models entry can be focused or pressed`, async ({ page }) => {
    const d = deck(page, locale, { expect });
    await d.open({ data: teEdgeFixture('models-no-figures', NOW), page: 'quota' });
    const words = locale === 'en' ? 'No score yet; usage still counts' : '暂无分数，用量照常统计';
    const link = comparison(d).locator('[data-lead=model-comparison]');
    // The unpublished name and the listed model that no plan offers any more.
    for (const index of [1, 2]) {
      const button = key(d, 'model' + index);
      const name = await button.getAttribute('title');
      await button.click();
      await expect(comparison(d).locator('.te-compare-name')).toHaveText(name);
      await expect(comparison(d).locator('.te-lead-mark, [role=link], [role=button], button, [tabindex]')).toHaveCount(0);
      await expect(lower(d).locator('[data-role=comparison-value]')).toHaveText(['—', '—', '—']);
      await comparison(d).locator('.te-compare-name').click();
      await pressed(pageKey(d, 'quota'));
      await expect(d.page.locator('[data-back]')).toHaveCount(0);
      // End walks to the last thing the keyboard can reach, which is never this heading.
      await d.page.locator('.te-screen').focus();
      await d.page.keyboard.press('End');
      await expect(d.page.locator('.te-screen :focus')).toHaveCount(1);
      await expect(comparison(d).locator(':focus')).toHaveCount(0);
    }
    await key(d, 'model0').click();
    await expect(link.locator('.te-lead-mark')).toBeVisible();
    await expect(lower(d).locator('[data-role=te-no-score]')).toHaveText(words);
    await expect(lower(d).locator('[data-role=comparison-value]')).toHaveCount(0);
    await link.click();
    await pressed(pageKey(d, 'models'));
    await expect(lower(d).locator('[data-role=te-no-score]')).toHaveText(words);
  });

  test(`comparison name (${locale}): the link shows the whole name, and its keyboard ring covers none of it`, async ({ page }) => {
    const d = deck(page, locale, { expect });
    const data = modelsData(3);
    data.details.publication.models[0].name = 'Experimental Deep Reasoning 6.2';
    await d.open({ data, page: 'quota' });
    await key(d, 'model0').click();
    const link = comparison(d).locator('[data-lead=model-comparison]');
    const name = link.locator('.te-compare-name');
    expect(await name.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0);
    await d.page.locator('.te-screen').focus();
    await d.page.keyboard.press('End');
    await expect(link).toBeFocused();
    // The 1px ring is drawn just inside the link, so the letters and the chevron need more room than that at both ends.
    const room = await link.evaluate(node => {
      const box = node.getBoundingClientRect();
      return [node.querySelector('.te-compare-name').getBoundingClientRect().left - box.left,
        box.right - node.querySelector('.te-lead-mark').getBoundingClientRect().right,
        node.getBoundingClientRect().left - node.previousElementSibling.getBoundingClientRect().right];
    });
    expect(room[0]).toBeGreaterThanOrEqual(2);
    expect(room[1]).toBeGreaterThanOrEqual(2);
    expect(room[2], 'the ring stays clear of the badge').toBeGreaterThanOrEqual(2);
  });

  test(`comparison name (${locale}): a name too long for the heading keeps its chevron inside it`, async ({ page }) => {
    const d = deck(page, locale, { expect });
    const data = modelsData(3);
    data.details.publication.models[0].name = 'Experimental Deep Reasoning Preview 6.2 Extended Thinking Edition for Agents';
    await d.open({ data, page: 'quota' });
    await key(d, 'model0').click();
    const mark = comparison(d).locator('.te-lead-mark');
    await expect(mark).toBeVisible();
    expect(await mark.evaluate(node => node.getBoundingClientRect().right - node.closest('.te-compare-head').getBoundingClientRect().right))
      .toBeLessThanOrEqual(0);
  });
}
