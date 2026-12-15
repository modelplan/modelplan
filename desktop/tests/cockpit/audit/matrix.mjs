// SPDX-License-Identifier: MIT
// The audit matrix (D863): finish x language x scenario x view, rendered on the real TE web LCD. The nightly run walks all of it; the PR's fast
// subset (one finish, Chinese, the scenarios that carry the consent and read-failure rules) runs inside the WebKit shard.
import { readdirSync } from 'node:fs';
import { SCENARIOS, openState } from './open.mjs';
import { judge, snapshot, whoIs } from './invariants.mjs';

export const FINISHES = ['silver', 'black'], LANGS = ['zh', 'en'], RANGES = ['today', '7d', '30d'];
export const ALL_SCENARIOS = Object.keys(SCENARIOS);
export const FAST = { finishes: ['silver'], langs: ['zh'], ranges: ['today'], scopes: ['all', 0],
  scenarios: ['normal', 'pending-consent', 'mixed-consent', 'read-failed', 'exhausted-unknown-reset', 'api-key', 'zcode-peak', 'no-subscription'] };
export const FULL = { finishes: FINISHES, langs: LANGS, ranges: RANGES, scopes: ['all', 0, 1], scenarios: ALL_SCENARIOS };

export const brandFilesOf = official => new Set(readdirSync(official + '/assets/brands'));

const expectations = (scenario, canary) => ({
  consentCanary: canary ? 'CANARY-PROJ' : null,
  noData: scenario === 'pending-consent' ? 'consent-no-leak' : scenario === 'no-subscription' ? 'no-subscription-no-data' : null,
  peakDrawn: scenario === 'zcode-peak',
});

/** The scenario's pages x ranges x scopes on one loaded deck, then its Glance. Resolves to { states, violations }. */
export async function auditScenario(browser, base, scenario, finish, lang, cfg, brandFiles) {
  const states = [], violations = [];
  const canary = scenario === 'pending-consent' || scenario === 'mixed-consent';
  const record = async (page, opened, view) => {
    const facts = await page.evaluate(snapshot);
    const errors = opened.errors.splice(0);
    const found = judge(facts, { scenario, view, who: whoIs(opened.data, lang), errors, brandFiles, expect: expectations(scenario, canary) });
    const state = { scenario, finish, lang, view };
    states.push(state);
    for (const v of found) violations.push({ ...v, scenario, finish, lang, view });
  };
  const context = await browser.newContext({ deviceScaleFactor: 1 });
  try {
    const page = await context.newPage();
    const opened = await openState(page, base, scenario, { finish, lang, form: 'deck' });
    const deck = page.locator('[data-role=te-deck]');
    const press = async locator => { await locator.click({ force: true, timeout: 3000 }); await page.waitForTimeout(120); };
    await record(page, opened, { kind: 'deck', page: 0, range: 'today', scope: 'all', selected: null });
    for (const scope of cfg.scopes) {
      let selected = null;
      if (scope === 'all') await press(deck.locator('[data-role=te-all]'));
      else {
        const key = deck.locator('[data-role=te-subscription]').nth(scope);
        if (!(await key.isVisible()) || !(await key.isEnabled())) continue;
        selected = ((await key.getAttribute('aria-label')) ?? '').split(' · ')[1] ?? null;
        await press(key);
      }
      for (let pageIndex = 0; pageIndex < 4; pageIndex++) {
        await press(deck.locator('[data-role=te-page-key]').nth(pageIndex));
        for (const [r, range] of RANGES.entries()) {
          if (!cfg.ranges.includes(range)) continue;
          const key = deck.locator('[data-role=te-range-key]').nth(r);
          // a page without range keys (the model chart) is one view, recorded under the range still in force
          if (await key.isVisible()) await press(key); else if (r > 0) continue;
          await record(page, opened, { kind: 'deck', page: pageIndex, range, scope, selected });
        }
      }
    }
  } finally { await context.close(); }
  const glanceContext = await browser.newContext({ deviceScaleFactor: 1 });
  try {
    const page = await glanceContext.newPage();
    const opened = await openState(page, base, scenario, { finish, lang, form: 'glance' });
    // Glance has no range keys: it shows the shell's range (Today here), so it is one view.
    await record(page, opened, { kind: 'glance', page: 0, range: 'today', scope: 'all', selected: null });
  } finally { await glanceContext.close(); }
  return { states, violations };
}
