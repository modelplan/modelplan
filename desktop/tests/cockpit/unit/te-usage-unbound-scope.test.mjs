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

for (const [locale, line] of [
  ['en', 'Records without an account'],
  ['zh-CN', '没对上账号的记录'],
]) {
  const excluded = locale === 'en' ? 'Excluded from this account: 1 session could not be verified.' : '未计入此账号：有 1 个会话无法确认归属。';
  test(`#4325 Usage explains the pasted key and counts only the selected tool's sessions (${locale})`, () => {
    const key = { ...zcode, account: { ...zcode.account, route: 'api_key_api' } };
    const reasons = ['two_accounts', 'before_cutoff', 'signed_out_at_read'];
    const one = locale === 'en' ? 'Not counted under this API key: 1 ZCode session.' : '未计入这个 API 密钥：1 个 ZCode 会话。';
    for (const reason of reasons) {
      const data = fixture([unbound('zcode', reason), unbound('claude-code', 'before_cutoff')]);
      assert.equal(notice(page(data, key, locale)), `${line} · ${one}`, reason);
    }
    const data = fixture([...reasons.map(reason => unbound('zcode', reason)), unbound('claude-code', 'before_cutoff')]);
    assert.equal(notice(page(data, claude, locale)), `${line} · ${excluded}`);
    data.history.usage.recent30d.bindings.push(unbound('claude-code', 'two_accounts'));
    const plural = locale === 'en' ? 'Excluded from this account: 2 sessions could not be verified.' : '未计入此账号：有 2 个会话无法确认归属。';
    assert.ok(page(data, claude, locale).includes(plural));
    const three = locale === 'en' ? 'Not counted under this API key: 3 ZCode sessions.' : '未计入这个 API 密钥：3 个 ZCode 会话。';
    assert.ok(page(data, key, locale).includes(three));
  });

  test(`#2668 Usage: the unassigned-history line follows the selected subscription's tool (${locale})`, () => {
    const data = fixture([unbound('zcode', 'two_accounts')]);
    assert.equal(notice(page(data, claude, locale)), null, 'ZCode history does not concern a Claude Code account');
    assert.equal(notice(page(data, zcode, locale)), `${line} · ${excluded}`);
    assert.equal(notice(page(data, undefined, locale)), `${line} · ${locale === 'en' ? 'Two accounts used the same session.' : '同一会话使用过两个账号。'}`);
    assert.match(page(data, undefined, locale), /data-reading="usage:30d:unbound:zcode"/);

    // The history source is named differently from its tool: claude-code belongs to claude.
    data.history.usage.recent30d.bindings.push(unbound('claude-code', 'before_cutoff'));
    assert.equal(notice(page(data, claude, locale)), `${line} · ${excluded}`);
    assert.equal(notice(page(data, zcode, locale)), `${line} · ${excluded}`);
    // With equal counts a fixed order of the reasons decides which sentence leads (usage.json).
    assert.equal(notice(page(data, undefined, locale)), `${line} · ${locale === 'en' ? 'Two accounts used the same session. 1 more session for another reason.'
      : '同一会话使用过两个账号。另有 1 个会话属于其他原因。'}`);
    assert.match(page(data, undefined, locale), /data-reading="usage:30d:unbound:claude-code"/);
  });
}
