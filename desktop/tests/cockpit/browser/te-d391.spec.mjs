// SPDX-License-Identifier: MIT
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance, commands, pageId, sampleWithDetails, shell } from '../fixture.mjs';

const now = new Date('2026-11-04T12:30:00Z');
const lastObservedAt = '2026-11-04T12:25:00Z';
const hidden = '1122334455667788';

function fixture() {
  const data = sampleWithDetails();
  const [codex, zai] = data.projection.rows;
  data.projection.rows = [codex, zai];
  zai.id = 'zai';
  zai.name = { en: 'ZCode', zh: 'ZCode' };
  zai.surfaces = ['menu', 'settings'];
  const account = zai.accounts[0];
  account.subscriptionRef = account.accountLocator = hidden;
  data.subscriptions.push({ subscriptionRef: hidden, accounts: [{ tool: zai.id, account }] });
  const [gpt, glm] = data.details.publication.models;
  Object.assign(gpt, { name: 'GPT-5', developerId: 'openai' });
  Object.assign(glm, { name: 'GLM-5', developerId: 'zhipuai' });
  const live = (source, model, index) => ({ sessionRef: '00000000000000a' + index, source, subscriptionRef: null,
    model, effort: null, projectLabel: null, lastObservedAt, state: 'running', rate: null });
  data.details.sessions = [live('codex', gpt.id, 1), live('zcode', glm.id, 2),
    { ...live('zcode', 'unknown', 3), modelDisplay: 'GLM-5.3' }];
  data.history.coverage = 'local-history';
  data.history.usage.measure = 'total-tokens';
  const window = { ...data.history.usage.today, projects: [], sessions: [], subscriptionProjects: [],
    unboundModels: [{ model: glm.id, effort: 'high', tokens: 9000, lastObservedAt }] };
  data.history.usage.recent7d = data.history.usage.recent30d = window;
  return data;
}

async function open(page, data) {
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(now);
  await page.goto('/?skin=te&pageId=' + pageId);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw) || window.modelPlanCockpit.reject(), send(type, payload));
  expect(await receive('load', { appearance: { ...appearance, reduceMotion: true }, shell: { ...shell, range: '30d' } })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  expect(await receive('display', { data })).toBe(true);
  return receive;
}

const keys = page => page.locator('[data-role=te-model-key]:enabled');
async function onlyGPT(page) {
  await expect(keys(page)).toHaveCount(1);
  await expect(keys(page)).toHaveAttribute('title', 'GPT-5');
  await expect(page.locator('[data-role=te-dot]')).not.toContainText('GLM');
  await expect(page.locator('[data-role=te-screen]')).not.toContainText('GLM');
}

test("D391 an unticked subscription's models show in no cockpit model view, live sessions and history included", async ({ page }) => {
  await open(page, fixture());
  await onlyGPT(page);
  await page.getByRole('button', { name: 'Models', exact: true }).click();
  await onlyGPT(page);
  await expect(page.locator('[data-role=te-effort-map]')).not.toContainText('GLM');
});

test("D391 a ticked subscription keeps its sessions' models (the filter is the subscription, not the live-use rule)", async ({ page }) => {
  const data = fixture();
  data.projection.rows[1].surfaces.push('dock');
  await open(page, data);
  await expect(keys(page)).toHaveCount(3);
  await expect(page.getByTitle('GLM-5', { exact: true })).toBeVisible();
  await expect(page.getByTitle('GLM-5.3', { exact: true })).toBeVisible();
});

function record(data, live) {
  const window = data.history.usage.recent30d;
  window.sessions = [{ ...data.history.usage.today.sessions[0], source: live.source, subscriptionRef: null,
    sessionRef: live.sessionRef, model: live.model, modelDisplay: live.modelDisplay, effort: live.effort,
    title: 'Recorded session', lastObservedAt }];
  window.bindings = [{ source: live.source, subscriptionRef: null, state: 'unbound', reason: 'two_accounts', sessions: 1,
    tokens: window.sessions[0].tokens, pricedTokens: 0, costUsd: null }];
}

test('D391 a Settings visibility update removes model cards but preserves the session tape', async ({ page }) => {
  const data = fixture();
  data.projection.rows[1].surfaces.push('dock');
  record(data, data.details.sessions[1]);
  const receive = await open(page, data);
  await page.getByRole('button', { name: 'Models', exact: true }).click();
  await keys(page).and(page.getByTitle('GLM-5', { exact: true })).click();
  data.projection.rows[1].surfaces = ['menu', 'settings'];
  expect(await receive('display', { data })).toBe(true);
  await onlyGPT(page);
  await page.getByRole('button', { name: 'Where', exact: true }).click();
  await expect(page.locator('[data-role=te-where-sessions]')).toContainText('Recorded session');
});

test('D391 OpenCode Go cannot admit an unticked tool from unattributed history', async ({ page }) => {
  const data = fixture();
  const tool = structuredClone(data.projection.rows[0]);
  tool.id = 'opencodego';
  tool.name = { en: 'OpenCode Go', zh: 'OpenCode Go' };
  tool.accounts[0].subscriptionRef = tool.accounts[0].accountLocator = null;
  data.projection.rows.push(tool);
  data.details.sessions = [{ ...data.details.sessions[0], source: tool.id }];
  await open(page, data);
  await onlyGPT(page);
});

test('D391 a hidden same-tool account cannot add a fader while its session stays on tape', async ({ page }) => {
  const data = fixture();
  const [codex, other] = data.projection.rows;
  codex.accounts.push(other.accounts[0]);
  data.projection.rows = [codex];
  data.subscriptions[1].accounts[0].tool = codex.id;
  delete data.history.usage.recent30d.unboundModels;
  data.details.sessions = [data.details.sessions[0], { ...data.details.sessions[2], source: codex.id, subscriptionRef: hidden }];
  record(data, data.details.sessions[1]);
  const receive = await open(page, data);
  await expect(page.getByTitle('GLM-5.3', { exact: true })).toBeVisible();
  expect(await receive('appearance', { ...appearance, reduceMotion: true, hiddenMembers: [hidden] })).toBe(true);
  await onlyGPT(page);
  await page.getByRole('button', { name: 'Where', exact: true }).click();
  await expect(page.locator('[data-role=te-where-sessions]')).toContainText('Recorded session');
});

test('D391 no ticked subscription leaves every model key disabled and unlit', async ({ page }) => {
  const data = fixture();
  data.projection.rows[0].surfaces = ['menu', 'settings'];
  data.details.sessions = [];
  await open(page, data);
  await expect(page.locator('[data-role=te-model-key]')).toHaveCount(4);
  await expect(keys(page)).toHaveCount(0);
  await expect(page.locator('[data-role=te-model-key][aria-pressed=true]')).toHaveCount(0);
});
