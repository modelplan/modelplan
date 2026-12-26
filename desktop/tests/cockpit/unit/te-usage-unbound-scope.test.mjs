// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { usageHTML } from '../../../cockpit/.tmp/compiled/src/skins/te/usage.js';

const now = new Date(2026, 11, 17, 12).getTime();
const member = (id, tool, name) => ({ id, account: { subscriptionRef: id, plan: {} }, row: { id: tool, name: { en: name, zh: name } }, consent: false });
const zcode = member('zai-account', 'zai', 'ZCode'), claude = member('claude-account', 'claude', 'Claude Code');
const rows = [zcode, claude];
const unbound = (source, reason) => ({ source, subscriptionRef: null, state: 'unbound', reason,
  sessions: 1, tokens: { total: 8, output: 8, complete: true }, costUsd: null, pricedTokens: 0 });
const fixture = bindings => ({
  subscriptions: rows.map(row => ({ subscriptionRef: row.id })),
  history: { coverage: 'local-history', subscriptions: [], usage: { measure: 'total-tokens', recent30d: { bindings } } },
});
const page = (data, selected, locale) =>
  usageHTML(data, rows, rows, selected, [], now, now, '30d', locale, () => '', () => '', () => '').top;
const notice = html => /<p class="te-muted" data-role="te-usage-unbound">([^<]*)<\/p>/.exec(html)?.[1] ?? null;

for (const [locale, line, twoAccounts, beforeCutoff] of [
  ['en', 'History can’t be linked to an account', 'Used under two accounts', 'Before account verification'],
  ['zh-CN', '分不清历史属于哪个账号', '使用过两个账号', '账号验证前'],
]) {
  test(`#2668 Usage: the unassigned-history line follows the selected subscription's tool (${locale})`, () => {
    const data = fixture([unbound('zcode', 'two_accounts')]);
    assert.equal(notice(page(data, claude, locale)), null, 'ZCode history does not concern a Claude Code account');
    assert.equal(notice(page(data, zcode, locale)), `${line} · ${twoAccounts}`);
    assert.equal(notice(page(data, undefined, locale)), `${line} · ${twoAccounts}`);
    assert.match(page(data, undefined, locale), /data-reading="usage:30d:unbound:zcode"/);

    // The history source is named differently from its tool: claude-code belongs to claude.
    data.history.usage.recent30d.bindings.push(unbound('claude-code', 'before_cutoff'));
    assert.equal(notice(page(data, claude, locale)), `${line} · ${beforeCutoff}`);
    assert.equal(notice(page(data, zcode, locale)), `${line} · ${twoAccounts}`);
    assert.equal(notice(page(data, undefined, locale)), `${line} · ${twoAccounts} · ${beforeCutoff}`);
    assert.match(page(data, undefined, locale), /data-reading="usage:30d:unbound:claude-code"/);
  });
}
