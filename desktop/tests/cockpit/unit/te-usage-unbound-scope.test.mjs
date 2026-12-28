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
const notice = html => /<p class="te-muted" data-role="te-usage-unbound">(.*?)<\/p>/.exec(html)?.[1].replace(/<b(?: class="te-usage-grey-key")?>/, "").replace(/ · 8 (?:tokens|token)<\/b><br>/, " · ") ?? null;

for (const [locale, line, twoAccounts, beforeCutoff] of [
  ['en', 'Records without an account', 'Two accounts used the same session.', 'The records predate account verification.'],
  ['zh-CN', '没对上账号的记录', '同一会话使用过两个账号。', '记录早于账号验证。'],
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
    assert.equal(notice(page(data, undefined, locale)), `${line} · ${locale === "en" ? "The records lack a single verified account." : "无法确认记录属于同一个已验证的账号。"}`);
    assert.match(page(data, undefined, locale), /data-reading="usage:30d:unbound:claude-code"/);
  });
}
