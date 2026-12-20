// SPDX-License-Identifier: MIT
// D863: the product audit's fast subset in the PR's WebKit shard (silver, Chinese, the scenarios that carry the consent, read-failure and
// unknown-reset rules). Every state of every scenario is asserted against the invariants in tests/cockpit/audit/invariants.mjs; a violation
// listed in audit/known-bugs.json is expected and the full matrix (audit/run.mjs --full, nightly) judges whether it still reproduces.
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { fileURLToPath } from 'node:url';
import { FAST, auditScenario, brandFilesOf } from '../audit/matrix.mjs';
import { classify } from '../audit/known.mjs';
import { judge, providerWithData, snapshot, whoIs } from '../audit/invariants.mjs';
import { openState, SCENARIOS } from '../audit/open.mjs';

const official = fileURLToPath(new URL('../../../cockpit/.tmp/official', import.meta.url));

for (const scenario of FAST.scenarios) {
  test('TE audit: ' + scenario + ' keeps every invariant on every page', async ({ browser, baseURL }) => {
    test.setTimeout(120_000);
    const { states, violations } = await auditScenario(browser, baseURL, scenario, 'silver', 'zh', FAST, brandFilesOf(official));
    expect(states.length).toBeGreaterThan(4);
    const { unexpected } = classify(violations, new Set([scenario]));
    expect(unexpected.map(v => v.invariant + ' ' + v.view.kind + ':p' + v.view.page + ' ' + v.view.scope + ': ' + v.detail)).toEqual([]);
  });
}

test('TE audit rejects a provider dropped from Usage after a valid bridge delivery', async ({ page, baseURL }) => {
  const scenario = 'provider-codex-bound';
  const { provider, variant } = SCENARIOS[scenario];
  const { data, errors } = await openState(page, baseURL, scenario);
  const usagePage = page.locator('[data-role=te-page-key]').nth(1);
  await usagePage.press('Enter');
  await page.locator('[data-role=te-range-key]').first().press('Enter');
  const reading = page.locator('[data-role=te-usage-rows] [data-reading]');
  await expect(reading).toHaveCount(1);
  const ctx = {
    scenario, view: { kind: 'deck', page: 1, range: 'today', scope: 'all' },
    who: { ...whoIs(data, 'zh'), withData: providerWithData(data, provider, 'today') },
    expect: { provider, variant }, errors, brandFiles: brandFilesOf(official),
  };
  const violations = async () => classify(judge(await page.evaluate(snapshot), ctx)
    .map(v => ({ ...v, scenario, view: ctx.view })), new Set([scenario])).unexpected;
  await expect.poll(violations).toEqual([]);
  await reading.evaluate(node => node.closest('[role=row]').remove());
  expect(await violations()).toContainEqual(expect.objectContaining({
    invariant: 'provider-data-visible', detail: 'Usage: Codex has no matching rendered data',
  }));
});
