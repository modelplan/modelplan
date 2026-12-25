// SPDX-License-Identifier: MIT
// #3113: on Quota All a tighter model's window moves to Usage, and the plan's own window keeps its cell, whatever its
// period. The verdict is the fixture's copy of Go's (cli/internal/rows/quota_display.go), which puts the model's window
// into the plan's cell first.
import test from 'node:test';
import assert from 'node:assert/strict';
import { linkCompiledStudy } from '../compiled-study-link.mjs';
import { quotaTimeline } from '../quota-display-fixture.mjs';

linkCompiledStudy();
const compiled = '../../../cockpit/.tmp/compiled/src/';
const { quotaRows } = await import(compiled + 'skins/te/quota.js');
const { quotaRowsHTML } = await import(compiled + 'skins/te/pages/quota.js');
const { teCopy, teCountdown } = await import(compiled + 'strings/te/common.js');

const now = Date.parse('2026-11-04T12:00:00Z'), HOUR = 3_600_000;
const at = ms => new Date(now + ms).toISOString();

function win(id, role, durationSeconds, en, zh, remainingPercent, scope) {
  return { id, role, durationSeconds, label: { en, zh }, limitKey: 'main', poolKey: scope ?? 'main',
    ...(scope ? { modelScope: { models: [scope] } } : {}), resetMode: 'fixed', remainingPercent, resetsAt: at(3 * HOUR),
    current: true, observedAt: at(-60_000), validUntil: at(HOUR) };
}

function rowsOf(windows) {
  const account = { subscriptionRef: 'one', kind: 'subscription', valueState: 'current', observedAt: at(-60_000), freshUntil: at(HOUR),
    plan: { id: 'pro', name: { en: 'Pro', zh: 'Pro' } }, windows };
  const row = { id: 'gemini', state: 'fresh', consent: 'allowed', reason: { code: 'ok' }, name: { en: 'Gemini CLI', zh: 'Gemini CLI' }, surfaces: ['dock'] };
  return quotaRows({ projection: { rows: [{ ...row, accounts: [{ ...account, quotaDisplay: quotaTimeline(row, account, [], now) }] }] }, subscriptions: [] }, now);
}

/** Quota All's three cells: the two plan columns and Usage, each as the window it draws, its number and its words. */
function cells(rows, locale) {
  const c = { appearance: { locale }, local: text => text[locale === 'zh-CN' ? 'zh' : 'en'], text: key => teCopy[locale][key],
    since: minutes => teCountdown(locale, minutes), shortTime: () => '12:00', rows, range: '7d', tapeOffset: 0, showUsed: false,
    glance: false, page: 0, models: [], model: { now, data: { projection: { rows: [] }, subscriptions: [] } } };
  return quotaRowsHTML(c, undefined, rows, now, true).split(/<div class="te-home-(?:quota-cell|usage-value)"/).slice(1).map(cell => ({
    window: /data-reading="[^":]*:([^"]*)"/.exec(cell)?.[1],
    left: /data-role="reading-number">([^<]*)</.exec(cell)?.[1],
    words: cell.replace(/^[^>]*>/, '').replace(/<[^>]+>/g, ' '),
  }));
}

// [the plan's window, the model's window over the same period, the plan's column]
const cases = [
  [['daily', 86_400, 'Daily', '每日'], ['daily', 86_400, 'Pro daily', 'Pro 每日'], 0],
  [['other', 43_200, '12 hours', '12 小时'], ['daily', 86_400, 'Pro daily', 'Pro 每日'], 0],
  [['session', 18_000, '5 hours', '5 小时'], ['daily', 86_400, 'Pro daily', 'Pro 每日'], 0],
  [['other', 1_209_600, 'Two weeks', '两周'], ['weekly', 604_800, 'Pro weekly', 'Pro 每周'], 1],
];

test('#3113: the plan’s own window keeps its cell when a tighter model window moves to Usage', () => {
  for (const [[role, seconds, en, zh], [modelRole, modelSeconds, modelEn, modelZh], column] of cases) {
    const rows = rowsOf([win('plan', role, seconds, en, zh, 80), win('model', modelRole, modelSeconds, modelEn, modelZh, 10, 'gemini-pro')]);
    // The engine puts the model's window into the plan's cell.
    assert.equal(rows[0].display.cells[column].windowId, 'model', en);
    for (const [locale, plan, model] of [['en', en, modelEn], ['zh-CN', zh, modelZh]]) {
      const drawn = cells(rows, locale), where = `${plan} ${locale}`;
      assert.equal(drawn.length, 3, where);
      assert.deepEqual([drawn[column].window, drawn[column].left], ['plan', '80'], where);
      // Its own title, except where the column's title already names it (the session control case).
      assert.equal(drawn[column].words.includes(plan), role !== 'session', where);
      assert.equal(drawn[1 - column].window, undefined, where);
      assert.deepEqual([drawn[2].window, drawn[2].left], ['model', '10'], where);
      assert.ok(drawn[2].words.includes(model), where);
    }
  }
});
