// SPDX-License-Identifier: MIT
// b8-owner-45 (D535, D516/D519): the 订阅 detail page on the Fable base. Pure view, synthetic data only.
process.env.TZ = 'America/Los_Angeles';
import test from 'node:test';
import assert from 'node:assert/strict';
import {plans, usageBlock, timeDots, heroState} from '../../../cockpit/study/rocket-r1/mfd-pages/plans.js';
import {setLanguage} from '../../../cockpit/study/rocket-r1/i18n.js';
import '../../../cockpit/study/rocket-r1/strings/mfd.js';

globalThis.document ??= {documentElement: {}};
const now = Date.parse('2026-12-01T20:00:00Z'), MIN = 6e4;
const sums = {inputTokens: 1.9e6, observedOutputTokens: 328e3, cacheReadTokens: 172e6, cacheWriteTokens: 0};
const acct = (more = {}) => ({id: 'codex', name: 'ChatGPT Pro 100', short: 'Codex', plan: 'Pro 100', colour: '#6aa8ff', logo: 'openai-white.svg', vendor: 'openai', state: 'ok', source: 'native', ageMin: 4,
  windows: [{kind: 'week', label: '每周', remaining: 0, resetIn: 440, trend: null}, {kind: '5h', label: '5小时', remaining: 92, resetIn: 189, trend: null}], extras: [], cards: [{expiresAt: now + 24 * 1440 * MIN}], credits: {balance: 993, readAt: now - 4 * MIN, drawing: false},
  forecast: null, peak: null, usageStats: {recent7d: {sums, metrics: {generationTps: {status: 'ok', value: 45}}}, recent30d: {sums, metrics: {}}}, ...more});
const data = a => ({now, accounts: [a], cost: {daily: [{accountId: a.id, values: [1, 2, null, 4, 8, 9.1, 40], priced: [], unpriced: []}]}});
const ui = (more = {}) => ({now, lang: 'zh-CN', scope: 'codex', range: '7d', redAt: 25, ...more});
const page = (a, u = ui()) => { setLanguage(u.lang); return plans.render(data(a), u); };
const text = h => h.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');

test('the owner case: the used-up week is the hero, grey (D667), said once, with the plain track', () => {
  const h = page(acct());
  assert.match(h, /<div class="sp-w hero[^"]*"[^>]*><span class="lbl">每周/);
  assert.match(h, /<b class="v lv-grey">0<small>%<\/small><\/b><span class="st"><em class="used">已用完<\/em>/);
  assert.equal((h.match(/后重置/g) || []).length, 2, 'one reset phrase per window, never twice');
  assert.doesNotMatch(h, /7h20后|分钟前<\/em>/);
  assert.match(h, /class="sg n20 lv-grey dead"/);assert.doesNotMatch(h, /lv-low|class="crit"/);
  assert.equal((h.match(/<span class="sg n10 lv-ok">(?:<i class="on"[^>]*><\/i>){9}<i><\/i><\/span>/g) || []).length, 1, 'the 5小时 row lights 9 of 10');
});
test('the header: accent strip, white mark, plan dropped when the name has it, "{n} 分钟前更新"', () => {
  const h = page(acct());
  assert.match(h, /<i class="acc"/);
  assert.match(h, /--v:var\(--lcd-ink\)/, 'white mark');
  assert.doesNotMatch(h, /class="pl"/);
  assert.match(h, /class="src ">4 分钟前更新</);
  assert.match(page(acct({name: 'Codex', plan: 'Pro 100'})), /class="pl">Pro 100<\/em>/);
  assert.match(page(acct({ageMin: 0.2})), /刚刚更新/);
  assert.match(page(acct({state: 'stale', ageMin: 130})), /读数过期 · 2h10 前/);
});
test('one grid: every non-hero window has a 10-segment bar, its own dots and one reset phrase', () => {
  const h = page(acct());
  const row = h.match(/<div class="sp-w "[\s\S]*?<\/div>/)[0];
  assert.equal((row.match(/<i class="on"/g) || []).length, 9 + 5, '9 bar segments + the time dots');
  assert.match(row, /<b class="v lv-ok">92%<\/b><em class="rst">3h09 后重置<\/em>/);
});
test('D535: time is dots only; one dot per segment, the last lit dot is the current position, no tick line', () => {
  const h = timeDots(.62, 10);
  assert.equal((h.match(/<i/g) || []).length, 10);
  assert.equal((h.match(/class="on/g) || []).length, 6);
  assert.equal((h.match(/ now"/g) || []).length, 1);
  assert.match(h, /<i class="on now"><\/i><i class=""><\/i>/);
  assert.equal(timeDots(null, 10), '');
  assert.match(timeDots(0, 10), /^<span[^>]*>(<i class=""><\/i>){10}<\/span>$/, 'reset reached: nothing lit, no current dot');
  assert.doesNotMatch(page(acct()), /tick|now-line/);
  const row = page(acct()).match(/<div class="sp-w hero[^>]*data-tip="([^"]*)"/)[1];
  assert.match(row, /时间已过 \d+% · 已用 100%/, 'the tooltip says elapsed and used');
  assert.equal((page(acct({state: 'stale'})).match(/class="td /g) || []).length, 0, 'a stale reading has no dots');
});
test('the hero is the limiting window: used up, then run-out before the reset, then the lowest', () => {
  const a = acct({windows: [{kind: '5h', label: '5小时', remaining: 60, resetIn: 100, trend: -1, runOutMin: 40}, {kind: 'week', label: '每周', remaining: 30, resetIn: 5000, trend: null}], forecast: {runOutMin: 40}});
  const s = heroState(a, ui());
  assert.equal(s.hero.w.kind, '5h');
  assert.equal(s.hero.lv, 'low', 'D667: red is the window in use that runs out before its reset');
  const h = page(a);
  assert.match(h, /<em class="warn">预计 40m 后用完<\/em>/, 'D667: the run-out words are the amber warning');
  assert.equal((h.match(/<em class="warn">[^<]*用完/g) || []).length, 1, 'the run-out is said once');
  assert.equal(heroState(acct({windows: [{kind: '5h', label: '5小时', remaining: 80, resetIn: 100}, {kind: 'week', label: '每周', remaining: 30, resetIn: 5000}]}), ui()).hero.w.kind, 'week');
});
test('D504 plenty and D522 silence: plenty only for a weekly near reset, otherwise nothing in the state slot', () => {
  const a = acct({windows: [{kind: 'week', label: '每周', remaining: 96, resetIn: 270}, {kind: '5h', label: '5小时', remaining: 99, resetIn: 100}]});
  assert.match(page(a), /<em class="good">余量足<\/em>/);
  assert.doesNotMatch(page(acct({windows: [{kind: 'week', label: '每周', remaining: 50, resetIn: 5000}]})), /余量足|够用到重置<\/em>/);
});
test('reserve chips: banked resets with expiry (24d), notice within 48 h, no zero chip', () => {
  const h = page(acct());
  assert.match(h, /<span class="lbl">储备<\/span>/);
  assert.match(h, /class="pill rc ".*?↺ 额外重置 1 次 · <em>24d 后到期<\/em>/s);
  assert.match(h, /点数 <b class="cr-bal">993<\/b>/);
  assert.doesNotMatch(h, /4m前读取|读取/);
  const soon = page(acct({cards: [{expiresAt: now + 30 * 60 * MIN}, {expiresAt: now + 90 * 60 * MIN}]}));
  assert.match(soon, /pill rc near/);
  assert.match(soon, /额外重置 2 次 · <em>1 次 1d6h 后到期/);
  assert.doesNotMatch(page(acct({cards: [], credits: null})), /sp-rs/);
});
test('drawing credits is said once: in the hero, not again on the chip', () => {
  const h = page(acct({credits: {balance: 993, readAt: now, drawing: true}}));
  assert.match(h, /已用完 · 正在扣点数/);
  assert.equal((h.match(/正在扣点数/g) || []).length, 1);
  const only = page(acct({windows: [{kind: 'week', label: '每周', remaining: 50, resetIn: 5000}], credits: {balance: 993, readAt: now, drawing: true}}));
  assert.equal((only.match(/正在扣点数/g) || []).length, 1, 'the chip says it when no window does');
});
test('usage: title, 16px total with ≈$, split bar, legend of non-zero kinds largest first, cache hit, daily bars; no 缓存写 0', () => {
  const h = page(acct());
  assert.match(h, /7天用量 · 关联工具/);
  assert.match(h, /<b>174M<\/b><small>token<\/small><em>≈\$64<\/em>/);
  assert.match(h, /class="u-bar"/);
  assert.doesNotMatch(h, /缓存写/, 'a zero kind is left out');
  const lg = h.slice(h.indexOf('class="u-lg"'));
  assert.ok(lg.indexOf('缓存读') < lg.indexOf('输入') && lg.indexOf('输入') < lg.indexOf('输出'), 'largest first');
  assert.match(h, /缓存命中 <b>99%<\/b> · 速度 <b>45 t\/s<\/b>/);
  assert.match(h, /<svg class="u-cost"/);
  assert.equal((h.match(/<rect class="e"/g) || []).length, 1, 'a day without a record is a base tick');
  assert.match(h, /<em>&lt;1%<\/em>|<em><1%<\/em>/);
});
test('usage states: today says no statistics yet; unreported kind makes the total --', () => {
  assert.match(page(acct(), ui({range: 'today'})), /还没有今天的用量统计 · 见 7天 \/ 30天/);
  const a = acct({usageStats: {recent7d: {sums: {...sums, cacheReadTokens: null}, metrics: {}}, recent30d: {}}});
  assert.match(usageBlock(a, ui(), data(a)), /<b>--<\/b>/);
  assert.match(usageBlock(a, ui(), data(a)), /<span>缓存读<\/span><b>--<\/b><em><\/em>/, 'the legend keeps the reported kinds and shows -- for the unreported one');
  assert.doesNotMatch(usageBlock(a, ui(), data(a)), /class="u-bar"/, 'no bar without a total');
});
test('English: labels, one reset phrase, widths token', () => {
  const h = page(acct({windows: [{kind: 'week', label: 'Weekly', remaining: 0, resetIn: 440}, {kind: '5h', label: '5h', remaining: 92, resetIn: 189}]}), ui({lang: 'en'}));
  assert.match(h, /used up/);
  assert.match(h, /resets in 7h20/);
  assert.match(h, /Updated 4 min ago/);
  assert.match(h, /Reserve/);
  assert.match(h, /↺ 1 banked · <em>expires 24d<\/em>/);
  assert.match(h, /7d usage · Linked tools/);
  setLanguage('zh-CN');
});
