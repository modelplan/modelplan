// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { definitions, displayMessages } from '../../../cockpit/.tmp/compiled/generated/wire.js';
import { linkCompiledStudy } from '../compiled-study-link.mjs';
import { capture as delivery } from '../fixture.mjs';
import { resolveMessage, summaryText } from '../../../cockpit/.tmp/compiled/src/display/messages.js';
import { conforms } from '../../../cockpit/.tmp/compiled/src/schema.js';

const capture = JSON.parse(readFileSync(new URL('../../../../schema/app-cli/captures/WireDisplayMessage.json', import.meta.url)));

test('the catalog covers every Go key with matching named parameters in both languages', () => {
  const keys = definitions.DisplayMessage.properties.key.enum;
  assert.deepEqual(Object.keys(displayMessages).sort(), [...keys].sort());
  const params = template => [...template.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();
  for (const key of keys) {
    const { en, zh } = displayMessages[key];
    assert.deepEqual(params(en), params(zh), key);
    const args = Object.fromEntries(params(en).map(slot => [slot, capture.args[slot]]));
    assert.ok(conforms({ key, args }, definitions.DisplayMessage, definitions), key);
    assert.ok(resolveMessage({ key, args }), key);
    for (const slot of params(en)) {
      assert.equal(resolveMessage({ key, args: { ...args, [slot]: undefined } }), undefined, key);
    }
  }
});

test('Go label arguments stay literal and a missing or mismatched domain message keeps the delivered text', () => {
  assert.deepEqual(resolveMessage(capture), { en: 'Tool A, Tool B: Sign in', zh: '工具 A、工具 B：登录' });
  const tools = { en: '{action} $&', zh: '工具' };
  assert.deepEqual(resolveMessage({ ...capture, args: { ...capture.args, tools } }), { en: '{action} $&: Sign in', zh: '工具：登录' });
  const text = { en: 'Reading is off', zh: '读取已关闭' };
  const data = { projection: { rowsSummary: { text } } };
  assert.equal(summaryText(data), text);
  assert.equal(summaryText({ ...data, summaryMessage: capture }), text);
  assert.deepEqual(summaryText({ ...data, summaryMessage: { key: 'summary.readersOff', args: {} } }), text);
});

linkCompiledStudy();
const src = '../../../cockpit/.tmp/compiled/src/';
const { deckModel } = await import(src + 'deck-model.js');
const { pageTitle, waitingTitle, backTitle, subscriptionKey, consentTitle, consentReview } = await import(src + 'display/messages.js');
const { projectReminders } = await import(src + 'display/reminders.js');
const { tapeLanes, tapeNoteText, peakTimes } = await import(src + 'display/tape-text.js');
const { dotText, modelKeyLabel, pointText, chartNames, chartLabel, comparisonReference, comparisonAnswer } = await import(src + 'display/model-text.js');
const now = new Date(2026, 10, 11, 11, 20).getTime();
const name = { en: 'Tool', zh: '工具' };

for (const locale of ['en', 'zh-CN']) {
  const en = locale === 'en';
  const local = text => en ? text.en : text.zh;
  const data = delivery();
  data.projection.rows[0].name = name;
  const deck = deckModel(data, now);
  const row = deck.quota(false, 'all').rows[0];

  test(locale + ' member labels, consent and navigation keep names literal and handle an empty scope', () => {
    assert.equal(pageTitle(locale, 1, row), en ? 'Usage · Tool' : '用量 · 工具');
    assert.equal(pageTitle(locale, 2), en ? 'Where · All' : '去向 · 全部');
    assert.equal(pageTitle(locale, 1, row, 'Custom'), en ? 'Usage · Custom' : '用量 · Custom');
    assert.equal(waitingTitle(locale, 3, local(name)), en ? 'Models · Tool waiting for consent' : '模型 · 工具 等你同意');
    assert.equal(backTitle(locale, 0, false, row), en ? 'Back to Quota · Tool' : '返回 额度 · 工具');
    assert.equal(backTitle(locale, 0, true), en ? 'Back to Alerts' : '返回 提醒');
    assert.deepEqual(subscriptionKey(locale, 0, row), { name: local(name), label: '1 · ' + local(name) });
    assert.deepEqual(subscriptionKey(locale, 1), { name: '', label: '2' });
    assert.equal(consentTitle(locale, local(name)), en ? 'Tool · We ask before reading' : '工具 · 读之前先问你');
    assert.equal(consentReview(locale, local(name)), en ? 'See what Tool reads ⏎' : '先看 工具 要读什么 ⏎');
  });

  test(locale + ' reminders keep the stale cause, last successful read, tooltip and link boundary', () => {
    const item = { member: row.id, who: name, at: now, text: name };
    const stale = { ...item, kind: 'stale', settings: true, tip: name,
      failure: { name, code: 'keychain_temporarily_unavailable', lastSuccessfulAt: now } };
    const alerts = projectReminders([
      { ...item, kind: 'stale' }, stale,
      { ...item, quota: { window: { en: 'Week', zh: '每周' }, remaining: 0, resetMinutes: null, runOutMinutes: null } },
      { ...item, reserve: { name, count: 1, expiresAt: now + 3600000 } },
      { ...item, peak: { endsAt: null } },
      { ...item, at: undefined, text: { en: 'Unknown', zh: '未知。' } },
    ], [row], now, locale);
    assert.deepEqual(alerts.map(alert => alert.sentence), en ? [
      'Tool: The Keychain is temporarily unavailable; it will retry on its own', 'Tool weekly used up',
      'Tool: 1 spare reset · expires in 1h', 'Tool is now in peak', 'Unknown',
    ] : ['工具：钥匙串暂时不可用，稍后自动重试', '工具 周额已用完', '工具 可重置 1 次 · 1时后到期', '工具 正处于高峰', '未知']);
    assert.equal(alerts[0].last, en ? 'Last successful read 11:20' : '上次成功 11:20');
    assert.equal(alerts[0].date.label, '11:20');
    assert.equal(alerts[0].tip, local(name));
    assert.equal(alerts[0].linkEnd, local(name).length);
    assert.equal(alerts[0].action, 'reminder-retry');
    assert.equal(alerts.at(-1).date, undefined);
    assert.equal(alerts.at(-1).linkEnd, 0);
    assert.deepEqual(deck.alerts([], now, 15, undefined, true, locale), []);
  });

  test(locale + ' tape labels distinguish retained and unread lanes and preserve the held reset note', () => {
    const stale = { ...row, stale: true, failed: true };
    const { lanes: [lane] } = tapeLanes(deck.tape, [stale], undefined, now, '7d', locale, local);
    assert.equal(lane.failedRead, true);
    assert.equal(lane.spoken, local(name));
    assert.equal(lane.retained, en ? 'Tool · No current reading' : '工具 · 没有当前读数');
    assert.equal(lane.unread, en ? "Tool · Can't read" : '工具 · 读不到');
    assert.equal(lane.bandTip('available'), en ? 'Tool · Available' : '工具 · 额度内可用');
    assert.equal(lane.gap, en ? 'Tool · Gap' : '工具 · 空档');
    assert.equal(lane.resetTip(now), en ? 'Tool · Reset (read from vendor) 11:20' : '工具 · 重置（读到的时间） 11:20');
    assert.equal(lane.peak(false, ''), en ? 'Tool · Official peak, counts faster' : '工具 · 官方高峰，扣得快');
    const { detail, note } = lane.notice({ at: now, observed: false, dateOnly: false });
    assert.equal(detail, en ? 'Tool · 11:20 · Reset · publication' : '工具 · 11:20 · 重置 · 公告汇总');
    assert.equal(tapeNoteText(locale, note, local), en ? 'Tool · Reset · publication' : '工具 · 重置 · 公告汇总');
    assert.deepEqual(tapeLanes(deck.tape, [], undefined, now, '7d', locale, local).lanes, []);
    const peak = { rowId: row.row.id, startsAt: new Date(now).toISOString(), endsAt: new Date(now + 3600000).toISOString() };
    const hours = peakTimes({ peaks: [peak] }, row, now, now + 86400000, locale);
    assert.equal(hours.peakHours(peak), '11:20–12:20');
    assert.equal(hours.onePeakHours(peak), '11:20–12:20');
  });

  test(locale + ' model captions and chart accessibility text keep the preview and missing speed distinct', () => {
    const key = { model: { name: 'Model A', recommended: 'high', efforts: [{ effort: 'high' }] }, current: 'high', base: 'high' };
    assert.equal(modelKeyLabel(locale, key, 'high', 'H', true, 2), en ? 'Model A · High · Recommended' : 'Model A · 高 · 推荐档');
    assert.equal(dotText(locale, key, [key], true, 'low').accessibleLabel, en ? 'Preview Model A L · now H' : '预演 Model A L · 当前 H');
    assert.equal(dotText(locale, undefined, [], false, null).caption, en ? 'Model' : '模型');
    assert.equal(chartNames([key])(key.model.name), 'Model A');
    assert.equal(chartLabel(key, '★H'), 'Model A ★H');
    assert.equal(comparisonReference(locale, 'Model A', '★H', true),
      en ? 'vs Model A ★H (provisional) · compare only' : '比 Model A ★H（暂定） · 只是比较');
    assert.deepEqual(comparisonAnswer(locale, 'Model A', '★H', [0], ['+2%'], true, false), {
      full: 'Model A ★H', spoken: en ? 'Cheapest stronger · Model A ★H · Ability +2% · Used' : '更强里最便宜 · Model A ★H · 能力 +2% · 用过',
    });
    const point = pointText(locale, key, { ability: 80, cost: 2, label: 'High', speed: null }, 1);
    assert.equal(point.detail, 'Model A · High · 80 · ×2.0');
    assert.equal(point.open, en ? 'Model A · High · 80 · ×2.0 · no speed' : 'Model A · High · 80 · ×2.0 · 无速度');
    assert.equal(point.description, en ? 'Model A · Ability ↑ 80 · Cost → ×2.0 · Speed ↗ no speed' : 'Model A · 能力 ↑ 80 · 成本 → ×2.0 · 速度 ↗ 无速度');
    assert.equal(point.flat('', false, true), en ? 'Model A · Ability ↑ 80 · Cost → ×2.0 · Speed ↗ —' : 'Model A · 能力 ↑ 80 · 成本 → ×2.0 · 速度 ↗ —');
  });
}
