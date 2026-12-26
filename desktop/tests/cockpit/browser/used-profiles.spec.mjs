// SPDX-License-Identifier: MIT
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance, pageId, rawCommands, shell } from '../fixture.mjs';

const profiles = new URL('../../shared/used-profiles/', import.meta.url);
const cli = new URL('../../../../cli/', import.meta.url);
let binaries;

test.use({ timezoneId: 'UTC', viewport: { width: 580, height: 528 } });

test.beforeAll(() => {
  test.setTimeout(300_000);
  binaries = mkdtempSync(join(tmpdir(), 'cockpit-binaries-'));
  execFileSync('go', ['build', '-o', join(binaries, 'modelplan'), './cmd/modelplan'], { cwd: cli });
  execFileSync('go', ['test', '-c', '-o', join(binaries, 'cockpit.test'), './internal/usedprofile/cockpit'], { cwd: cli });
});

test.afterAll(() => {
  if (binaries) rmSync(binaries, { recursive: true, force: true });
});

async function open(page, name) {
  const display = join(binaries, name + '.json');
  execFileSync(join(binaries, 'cockpit.test'), [
    '-test.run=^TestLoadCockpitProfile$', '-profile', name, '-modelplan', join(binaries, 'modelplan'), '-display', display,
  ], { cwd: cli });
  const { now, data } = JSON.parse(readFileSync(display, 'utf8'));
  await page.clock.setFixedTime(new Date(now));
  await page.addInitScript(() => {
    window.webkit = { messageHandlers: { cockpit: { postMessage() {} } } };
  });
  await page.goto('/?skin=te&form=deck&pageId=' + pageId);
  const send = rawCommands();
  const receive = async (type, payload) => {
    const rejection = await page.evaluate(raw => window.modelPlanCockpit.receive(raw) ? null : window.modelPlanCockpit.reject(), send(type, payload));
    expect(rejection, type).toBeNull();
  };
  await receive('load', { appearance: { ...appearance, reduceMotion: true }, shell: { ...shell, range: '7d' } });
  await receive('visibility', { visible: true, occluded: false, key: true });
  await receive('seen', { ids: data.subscriptions.map(s => s.subscriptionRef) });
  await receive('display', { data });
  return data;
}

// A pending mark pins today's result until the wanted value appears.
function expected(entry) {
  const want = { ...entry.want };
  for (const [key, mark] of Object.entries(entry.pending ?? {})) {
    expect(want[key]).toBeDefined();
    expect(mark.today, mark.waitsFor).not.toBe(want[key]);
    want[key] = mark.today;
  }
  return want;
}

// A Deck expectation names an engine row. The browser uses the display
// name, including the two different names of manually declared plans.
async function checkDeck(page, data, entry, expectations) {
  const id = entry.row;
  const want = expected(entry);
  const source = data.projection.rows.find(row => row.id === id);
  expect(source, id).toBeDefined();
  const row = page.locator('.te-quota-home-row').filter({
    has: page.getByText(source.name.en, { exact: true }).and(page.locator('.te-reading-name')),
  });
  expect(['yes', 'no']).toContain(want.shown);
  await expect(row).toHaveCount(want.shown === 'yes' ? 1 : 0);
  if (want.shown === 'no') return;

  await expect(row).toBeVisible();
  const status = row.locator('strong small');
  const values = row.locator('[data-role=quota-value]');
  if (want.state === 'failed') {
    await expect(row).toHaveClass(/\bstale\b/);
    await expect(status).toHaveText(/^Can't read · /);
  } else if (want.state === 'stale') {
    await expect(row).toHaveClass(/\bstale\b/);
    await expect(status).toHaveText(/ago$|^Last read /);
  } else {
    expect(want.state).toBe('normal');
    await expect(row).not.toHaveClass(/\bstale\b/);
  }

  // The shared Glance expectation also gives the number for these
  // single-window readings, including the last good value after failure.
  const glance = expectations.find(e => e.surface === 'glance' && e.row === id);
  const number = glance && expected(glance).value;
  if (want.valueState) expect(source.accounts[0].valueState).toBe(want.valueState);
  if (/^\d+$/.test(number)) {
    await expect(values.locator('[data-role=reading-number]')).toHaveText(number + '%');
    if (want.state === 'normal') await expect(values).toHaveAttribute('data-reading-value', number);
    else await expect(values).not.toHaveAttribute('data-reading-value');
  } else {
    await expect(row.locator('[data-role=never-read]')).toHaveText('?');
    await expect(values).toHaveCount(0);
  }
}

async function checkUsage(page, data, entry) {
  const history = data.history.providerHistory.find(item => item.tool === entry.row);
  const { availability } = expected(entry);
  expect(history?.availability).toBe(availability);
  // This tool has records but no quota row. Its unread records must not
  // appear as measured tokens, even in the unbound section of Usage.
  expect(availability).toBe('not_counted');
  await page.keyboard.press('Meta+2');
  await expect(page.locator('[data-role=te-range-key]').first()).toBeVisible();
  await expect(page.locator('[data-reading^="usage:"][data-reading$=":' + entry.row + '"]')).toHaveCount(0);
}

const files = readdirSync(profiles).filter(file => file.endsWith('.json')).sort();
expect(files.length).toBeGreaterThan(0);
for (const file of files) {
  const name = file.slice(0, -5);
  const profile = JSON.parse(readFileSync(new URL(file, profiles), 'utf8'));
  test(name, async ({ page }) => {
    expect(profile.expect.length).toBeGreaterThan(0);
    const data = await open(page, name);
    await expect(page.locator('[data-role=te-screen]')).toBeVisible();
    const deck = profile.expect.filter(e => e.surface === 'deck');
    if (!deck.length) await expect(page.locator('[data-role=te-no-quota]')).toBeVisible();
    for (const entry of deck) {
      await test.step(entry.row + ' · ' + entry.table, () => checkDeck(page, data, entry, profile.expect));
    }
    for (const entry of profile.expect.filter(e => e.surface === 'usage')) {
      await test.step(entry.row + ' · ' + entry.table, () => checkUsage(page, data, entry));
    }
  });
}
