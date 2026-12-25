// SPDX-License-Identifier: MIT
// The audit matrix (D863): finish x language x scenario x view, rendered on the real TE web LCD. The nightly run walks all of it; the PR's fast
// subset (one finish, Chinese, the scenarios that carry the consent and read-failure rules) runs inside the WebKit shard.
import { readdirSync } from 'node:fs';
import { SCENARIOS, openState } from './open.mjs';
import { judge, snapshot, whoIs, providerWithData } from './invariants.mjs';

export const FINISHES = ['silver', 'black'], LANGS = ['zh', 'en'], RANGES = ['today', '7d', '30d'];
export const ALL_SCENARIOS = Object.keys(SCENARIOS);
export const FAST = { finishes: ['silver'], langs: ['zh'], ranges: ['today'], scopes: ['all', 0],
  scenarios: ['normal', 'pending-consent', 'mixed-consent', 'read-failed', 'exhausted-unknown-reset', 'api-key', 'zcode-peak', 'no-subscription', 'provider-zcode-unbound', 'provider-zcode-mixed', 'provider-kimi-quota-only', 'provider-zcode-production-quota-only', 'provider-zcode-imported', 'provider-antigravity-ten-days', 'provider-codex-comparison',
    // #3239: the production quota payload of every other reader that has a quota.
    'provider-claude-production-quota-only', 'provider-codex-production-quota-only', 'provider-kimi-production-quota-only', 'provider-gemini-production-quota-only', 'provider-cursor-production-quota-only', 'provider-antigravity-production-quota-only', 'provider-copilot-production-quota-only', 'provider-opencodego-production-quota-only', 'provider-grok-production-quota-only', 'provider-minimax-production-quota-only', 'provider-kiro-production-quota-only', 'provider-deepseek-production-quota-only'] };
export const FULL = { finishes: FINISHES, langs: LANGS, ranges: RANGES, scopes: ['all', 0, 1], scenarios: ALL_SCENARIOS };

export const brandFilesOf = official => new Set(readdirSync(official + '/assets/brands'));

const expectations = (scenario, canary) => ({
  provider: SCENARIOS[scenario].provider,
  variant: SCENARIOS[scenario].variant,
  readerModel: SCENARIOS[scenario].readerModel,
  consentCanary: canary ? 'CANARY-PROJ' : null,
  noData: scenario === 'pending-consent' ? 'consent-no-leak' : scenario === 'no-subscription' ? 'no-subscription-no-data' : null,
  peakDrawn: scenario === 'zcode-peak',
});

/** The scenario's pages x ranges x scopes on one loaded deck, then its Glance. Resolves to { states, violations }. */
export async function auditScenario(browser, base, scenario, finish, lang, cfg, brandFiles) {
  const states = [], violations = [];
  const canary = scenario === 'pending-consent' || scenario === 'mixed-consent';
  const record = async (page, opened, view) => {
    // A page change replaces its image nodes. Decode the current nodes before
    // testing the existing logo invariant so a pending fetch cannot look broken.
    await page.evaluate(() => Promise.all([...document.querySelectorAll('[data-role=te-deck] img')]
      .map(img => img.decode().catch(() => {}))));
    const facts = await page.evaluate(snapshot);
    const errors = opened.errors.splice(0);
    const expect = expectations(scenario, canary);
    const who = whoIs(opened.data, lang);
    if (expect.provider) who.withData = providerWithData(opened.data, expect.provider, view.range);
    const found = judge(facts, { scenario, view, who, errors, brandFiles, expect });
    const state = { scenario, finish, lang, view };
    states.push(state);
    for (const v of found) violations.push({ ...v, scenario, finish, lang, view });
  };
  const context = await browser.newContext({ deviceScaleFactor: 1, timezoneId: 'UTC' });
  try {
    const page = await context.newPage();
    const opened = await openState(page, base, scenario, { finish, lang, form: 'deck' });
    const deck = page.locator('[data-role=te-deck]');
    const press = async locator => { await locator.click({ force: true, timeout: 3000 }); await page.waitForTimeout(120); };
    await record(page, opened, { kind: 'deck', page: 0, range: 'today', scope: 'all', selected: null });
    let activeRange = 'today';
    const historic = ['provider-zcode-imported', 'provider-antigravity-ten-days'].includes(scenario);
    const ranges = historic ? RANGES : cfg.ranges;
    for (const scope of cfg.scopes) {
      let selected = null;
      if (scope === 'all') await press(deck.locator('[data-role=te-all]'));
      else {
        const key = deck.locator('[data-role=te-subscription]').nth(scope);
        if (!(await key.isVisible()) || !(await key.isEnabled())) {
          if (scope === 0 && SCENARIOS[scenario].provider && scenario !== 'provider-qwen-local-counts') {
            violations.push({ invariant: 'provider-data-visible', detail: 'Quota: subscription key missing or disabled',
              scenario, finish, lang, view: { kind: 'deck', page: 0, range: 'today', scope } });
          }
          continue;
        }
        selected = ((await key.getAttribute('aria-label')) ?? '').split(' · ')[1] ?? null;
        await press(key);
      }
      for (let pageIndex = 0; pageIndex < 4; pageIndex++) {
        await press(deck.locator('[data-role=te-page-key]').nth(pageIndex));
        for (const [r, range] of RANGES.entries()) {
          if (!ranges.includes(range)) continue;
          const key = deck.locator('[data-role=te-range-key]').nth(r);
          // Models uses whichever range the previous page left active.
          if (!(await key.isVisible())) {
            await record(page, opened, { kind: 'deck', page: pageIndex, range: activeRange, scope, selected });
            break;
          }
          await press(key);
          activeRange = range;
          await record(page, opened, { kind: 'deck', page: pageIndex, range, scope, selected });
        }
        if (scenario === 'provider-codex-comparison' && pageIndex === 3 && scope === 'all') {
          await press(deck.locator('[data-role=te-model-key]').last());
          await press(deck.locator('[data-act="extra:5"]'));
          await record(page, opened, { kind: 'deck', page: 3, range: activeRange, scope, selected, beyondCap: true });
        }
      }
    }
  } finally { await context.close(); }
  const glanceContext = await browser.newContext({ deviceScaleFactor: 1, timezoneId: 'UTC' });
  try {
    const page = await glanceContext.newPage();
    const opened = await openState(page, base, scenario, { finish, lang, form: 'glance' });
    // Glance has no range keys: it shows the shell's range (Today here), so it is one view.
    await record(page, opened, { kind: 'glance', page: 0, range: 'today', scope: 'all', selected: null });
  } finally { await glanceContext.close(); }
  return { states, violations };
}
