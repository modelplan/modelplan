// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { linkCompiledStudy } from '../compiled-study-link.mjs';

linkCompiledStudy();
const { usageHTML } = await import('../../../cockpit/.tmp/compiled/src/skins/te/usage.js');

test('#2118 Usage names readable unpublished models and keeps their tokens', () => {
  const now = Date.parse('2026-11-04T12:00:00Z');
  const row = { id: 'sub', account: { subscriptionRef: 'sub' }, row: { id: 'codex', name: { en: 'Codex', zh: 'Codex' } } };
  const used = (model, modelDisplay, tokens) => ({ model, modelDisplay, tokens, effort: null, lastObservedAt: '2026-11-04T11:00:00Z' });
  const data = { subscriptions: [{ subscriptionRef: 'sub' }], details: { publishedModels: [] }, history: { coverage: 'local-history',
    subscriptions: [], usage: { measure: 'total-tokens', today: { bindings: [], sessions: [], subscriptionProjects: [{ subscriptionRef: 'sub', models: [
      used('unknown', 'Aurora', 3000), used('unpublished-id', 'Aurora', 500), used('unknown', undefined, 2000),
    ] }] } } } };
  const blank = () => '';
  for (const [locale, label] of [['en', 'Aurora · Unlisted'], ['zh-CN', 'Aurora · 未收录']]) {
    const { top } = usageHTML(data, [row], [row], row, [], now, now, 'today', locale, blank, blank, blank);
    // The name prints alone with the full title; the marker is its own element, so the column cannot cut it.
    assert.ok(top.includes(`<b class="te-name" title="${label}">Aurora</b>`));
    assert.ok(top.includes(`<small class="te-unlisted">${label.slice('Aurora '.length)}</small>`));
    assert.match(top, /data-reading="usage:today:sub:unlisted:Aurora"\s+data-reading-value="3500"/);
    // Unreadable names get no row (#2113), and the raw id never shows.
    assert.equal((top.match(/class="te-usage-row[ "]/g) ?? []).length, 1);
    assert.doesNotMatch(top, />unpublished-id<|>unknown</);
    const models = data.history.usage.today.subscriptionProjects[0].models;
    models[0].effort = 'high';
    const known = usageHTML(data, [row], [row], row, [], now, now, 'today', locale, blank, blank, blank);
    assert.ok(known.top.includes(`<small class="te-unlisted">H ${label.slice('Aurora '.length)}</small>`));
    models[0].effort = null;
  }
});
