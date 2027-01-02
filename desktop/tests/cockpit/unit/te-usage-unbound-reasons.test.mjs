// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { CockpitBridge } from '../../../cockpit/.tmp/compiled/src/bridge.js';
import { linkCompiledStudy } from '../compiled-study-link.mjs';
import { appearance, rawCommands as commands, pageId, source, shell } from '../fixture.mjs';
import { session, whereData } from '../page-states-fixture.mjs';

// The TE modules import the plain-JS shared runtime, which tsc does not emit: link it before loading them.
linkCompiledStudy();
const { unconfirmedReason } = await import('../../../cockpit/.tmp/compiled/src/strings/te/where.js');
const { usageHTML } = await import('../../../cockpit/.tmp/compiled/src/skins/te/usage.js');

// #4574: records without an account say why. The two new sentences are the rows of desktop/tests/shared/states/usage.json.
const now = new Date(2026, 11, 17, 12).getTime();
const unbound = (reason, sessions = 1) => ({ source: 'codex', subscriptionRef: null, state: 'unbound', reason,
  sessions, tokens: { total: 8, output: 8, complete: true }, costUsd: null, pricedTokens: 0 });
const member = { id: 'codex-account', account: { subscriptionRef: 'codex-account', plan: {} },
  row: { id: 'codex', name: { en: 'Codex', zh: 'Codex' } }, consent: false };
const line = (bindings, locale, selected = null) => {
  const data = { subscriptions: [{ subscriptionRef: member.id }],
    history: { coverage: 'local-history', subscriptions: [], usage: { measure: 'total-tokens', recent30d: { bindings } } } };
  const html = usageHTML(data, [member], [member], selected, [], now, now, '30d', locale, () => '', () => '', () => '').top;
  return /<p class="te-muted" data-role="te-usage-unbound">(.*?)<\/p>/.exec(html)?.[1];
};

for (const [locale, absent, one, two, general, signedOut, space] of [
  ['en', "Recorded while the app wasn't running, so not counted to an account.", '1 more session for another reason.',
    '2 more sessions for other reasons.', 'The records lack a single verified account.', 'No account was verified when read.', ' '],
  ['zh-CN', 'App 没运行时的记录，没算进账号。', '另有 1 个会话属于其他原因。', '另有 2 个会话属于其他原因。',
    '无法确认记录属于同一个已验证的账号。', '读取时没有已验证的账号。', ''],
]) {
  // The sentences are escaped for HTML on the page.
  const page = text => text.replaceAll("'", '&#39;');
  test(`#4574 one reason: records from while the app was not running say so (${locale})`, () => {
    assert.equal(unconfirmedReason(locale, [unbound('app_not_running', 3)]), absent);
    assert.ok(line([unbound('app_not_running')], locale).includes(page(absent)), line([unbound('app_not_running')], locale));
  });

  test(`#4574 two reasons: the most frequent leads, then the count of the other sessions (${locale})`, () => {
    const bindings = [unbound('two_accounts', 2), unbound('app_not_running'), unbound('app_not_running', 2)];
    assert.equal(unconfirmedReason(locale, bindings), absent + space + two);
    assert.equal(unconfirmedReason(locale, [unbound('signed_out_at_read'), unbound('app_not_running', 4)]), absent + space + one);
    const shown = line(bindings, locale);
    assert.ok(shown.includes(page(absent)) && shown.includes(two) && shown.indexOf(page(absent)) < shown.indexOf(two), shown);
    assert.ok(!shown.includes(general), shown);
    // A reason with no session in this range adds nothing to the count.
    assert.equal(unconfirmedReason(locale, [unbound('app_not_running'), unbound('imported_without_session', 0)]), absent);
  });

  test(`#4574 an unknown reason keeps working (${locale})`, () => {
    assert.equal(unconfirmedReason(locale, [unbound('a_later_reason', 2)]), general);
    assert.equal(unconfirmedReason(locale, [unbound('app_not_running', 2), unbound('a_later_reason')]), absent + space + one);
    assert.equal(unconfirmedReason(locale, [unbound('a_later_reason', 2), unbound('signed_out_at_read')]), general + space + one);
    assert.ok(line([unbound('a_later_reason')], locale).includes(general));
  });

  test(`#4574 a chosen account: the app not running takes the place of the left-out count only when it leads (${locale})`, () => {
    const excluded = n => locale === 'en' ? `Excluded from this account: ${n === 1 ? '1 session' : `${n} sessions`} could not be verified.`
      : `未计入此账号：有 ${n} 个会话无法确认归属。`;
    const only = line([unbound('app_not_running', 2)], locale, member);
    assert.ok(only.includes(page(absent)) && !only.includes(excluded(2)), only);
    const mostly = line([unbound('app_not_running', 2), unbound('two_accounts')], locale, member);
    assert.ok(mostly.includes(page(absent)) && mostly.includes(one), mostly);
    for (const [bindings, n] of [[[unbound('two_accounts', 2), unbound('app_not_running')], 3],
      [[unbound('before_cutoff')], 1]]) {
      const shown = line(bindings, locale, member);
      assert.ok(shown.includes(excluded(n)) && !shown.includes(page(absent)), shown);
    }
  });

  // usage.json: with equal counts the app not running leads; otherwise a fixed order of the reason codes decides.
  test(`#4682 two reasons equally frequent: one leads in either input order, then the count (${locale})`, () => {
    for (const [first, second, lead] of [['app_not_running', 'signed_out_at_read', absent],
      ['app_not_running', 'two_accounts', absent], ['signed_out_at_read', 'two_accounts', signedOut],
      ['signed_out_at_read', 'a_later_reason', signedOut]]) {
      for (const pair of [[first, second], [second, first]]) {
        const bindings = pair.map(reason => unbound(reason, 2));
        assert.equal(unconfirmedReason(locale, bindings), lead + space + two, pair.join(' '));
        const shown = line(bindings, locale);
        assert.ok(shown.includes(page(lead)) && shown.includes(two) && !shown.includes(general), shown);
      }
    }
    assert.equal(unconfirmedReason(locale, [unbound('signed_out_at_read')]), signedOut);
  });

  test(`#4682 a chosen account with equal counts: the app not running leads and takes the left-out count's place (${locale})`, () => {
    for (const bindings of [[unbound('two_accounts'), unbound('app_not_running')], [unbound('app_not_running'), unbound('two_accounts')]]) {
      const shown = line(bindings, locale, member);
      assert.ok(shown.includes(page(absent)) && shown.includes(one) && !/could not be verified|无法确认归属/.test(shown), shown);
    }
  });
}

test('#4574 the page accepts a reason it has no sentence for, and still refuses other shapes', () => {
  const view = { retained: null, clear() {}, render(data) { this.retained = data; }, nextDeadline: () => null, tick() {},
    configure() {}, updateAppearance() {}, shell() {}, active() {}, dispose() {} };
  let id = 100;
  const bridge = new CockpitBridge(pageId, source.origin, () => {}, view,
    () => `00000000-0000-4000-8000-${String(++id).padStart(12, '0')}`);
  const send = commands(); bridge.documentHidden(false); bridge.ready();
  assert.equal(bridge.receive(send('load', { appearance, shell }), source), true);
  assert.equal(bridge.receive(send('visibility', { visible: true, occluded: false, key: true }), source), true);
  const withReason = reason => {
    const data = whereData(() => [session('a', 9000, { ref: null })], { unbound: true });
    data.history.usage.today.bindings[0].reason = reason;
    return data;
  };
  for (const reason of ['app_not_running', 'a_later_reason']) {
    assert.equal(bridge.receive(send('display', { data: withReason(reason) }), source), true, reason);
    assert.equal(view.retained.history.usage.today.bindings[0].reason, reason);
  }
  assert.equal(bridge.receive(send('display', { data: withReason(7) }), source), false);
});
