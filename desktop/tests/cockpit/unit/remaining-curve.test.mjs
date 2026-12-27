// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { linkCompiledStudy } from '../compiled-study-link.mjs';
linkCompiledStudy();
const { displayPages } = await import('../../../cockpit/.tmp/compiled/src/display/pages.js');
const { remainingCurveHTML } = await import('../../../cockpit/.tmp/compiled/src/skins/te/remaining-curve.js');

const now = Date.parse('2026-12-27T12:00Z');
const reset = now + 3600000;
const ref = '0123456789abcdef';
const keys = { subscriptionRef: ref, source: 'reader', windowId: 'short' };
const observedAt = new Date(now).toISOString();
const window = { wire: { id: 'short', observedAt, durationSeconds: 18000, label: { en: '5 hours', zh: '5 小时' } }, reset, remaining: 58 };
const row = { id: ref, row: { id: 'reader' }, account: { subscriptionRef: ref, valueState: 'current' },
  windows: [window], display: { state: 'normal' } };
const point = (minutes, remaining, breakBefore) => ({ at: now / 1000 - minutes * 60, remaining, breakBefore });
const series = { ...keys, resetsAt: new Date(reset).toISOString(), points: [point(40, 70), point(0, 58)] };
const data = { history: { remainingCurves: [series] }, details: { forecasts: [{ ...keys, observedAt, projectedRemainingPercent: 30 }] } };

test('remaining curve joins only close readings from the same stretch, with real time on a fixed axis', () => {
  for (const [name, before, move, unknown] of [
    ['twenty minutes', point(20, 70), false, 0], ['gap', point(21, 70), true, 12],
    ['rest rose', point(5, 50), true, 0], ['early reset', point(3, 71), true, 0],
  ]) {
    const points = [before, point(0, 58, name === 'early reset')];
    const curve = displayPages({ history: { remainingCurves: [{ ...series, points }] } }).remainingCurve(row, now);
    assert.equal(curve.samples[1].move, move, name);
    assert.equal(curve.unknown, unknown, name);
    assert.equal(curve.samples[1].x, 80);
    assert.equal(curve.end, undefined);
  }
});

test('other cycles, sources, subscriptions and kept readings never fill the selected window', () => {
  for (const mismatch of [{ source: 'other' }, { subscriptionRef: 'other' }, { resetsAt: new Date(reset - 3600000).toISOString() },
    { windowId: 'week' }, { points: [point(241, 80)] }]) {
    assert.equal(displayPages({ history: { remainingCurves: [{ ...series, ...mismatch }] } }).remainingCurve(row, now), undefined);
  }
  for (const change of [{ consent: true }, { stale: true }, { account: {} }, { windows: [{ ...window, stale: true }] }]) {
    assert.equal(displayPages(data).remainingCurve({ ...row, ...change }, now), undefined);
  }
  assert.equal(displayPages(data).remainingCurve(row, reset), undefined);
  const older = { ...keys, projectedRemainingPercent: 80, observedAt: new Date(now - 1000).toISOString() };
  assert.equal(displayPages({ ...data, details: { forecasts: [older] } }).remainingCurve(row, now).end, undefined);
});

test('closed cycles have their own time axis, no current forecast, and a path back', () => {
  const prior = reset - 5 * 3600_000;
  const older = prior - 5 * 3600_000;
  const past = { ...series, resetsAt: new Date(prior).toISOString(), points: [point(300, 11)] };
  const model = displayPages({ ...data, history: { remainingCurves: [
    { ...past, resetsAt: new Date(older).toISOString(), points: [point(600, 2)] }, series, past,
  ] } });
  assert.equal(model.remainingCurve(row, now).previous, prior);
  const priorView = model.remainingCurve(row, now, 'short', prior);
  assert.equal(priorView.previous, older);
  assert.equal(priorView.next, 0);
  assert.equal(priorView.end, undefined);
  assert.equal(priorView.samples[0].x, 80);
  assert.equal(priorView.samples[0].remaining, 11);
  assert.equal(model.remainingCurve(row, now, 'short', older).next, prior);
  assert.equal(model.remainingCurve(row, now, 'short', 0).rest, 30);
  const c = { model, curveWindow: { row: ref, id: 'short', cycle: prior }, appearance: { locale: 'en' }, local: label => label.en };
  const html = remainingCurveHTML(c, row, now);
  assert.match(html, /Next cycle/);
  assert.match(html, /Reset · [^<]*\d{2}:\d{2}/);
  assert.doesNotMatch(html, /30%|>Now</);
});

test('the strip marks only live local hours with one verified binding', () => {
  const other = 'fedcba9876543210';
  const binding = { subscriptionRef: ref, sources: [{ source: 'local' }] };
  const bucket = { source: 'local', origin: 'live', at: '2026-12-27T10:00Z', observedOutputTokens: 42 };
  const project = (hourly, overrides = {}) => displayPages({
    ...data, subscriptions: [binding, { subscriptionRef: other }],
    history: { ...data.history, coverage: 'local-history', subscriptions: [binding], hourly, ...overrides },
  });
  for (const [name, buckets, overrides, expected] of [
    ['one hour', [bucket, bucket], {}, [{ from: 40, to: 60 }]],
    ['no record', [], {}, []],
    ['imported', [{ ...bucket, origin: 'import' }], {}, []],
    ['unbound', [{ ...bucket, source: 'different' }], {}, []],
    ['previous cycle', [{ ...bucket, at: '2026-12-27T07:00Z' }], {}, []],
    ['future', [{ ...bucket, at: '2026-12-27T13:00Z' }], {}, []],
    ['ambiguous', [bucket], { subscriptions: [binding, { ...binding, subscriptionRef: other }] }, undefined],
    ['unavailable', [bucket], { coverage: 'recording-off' }, undefined],
  ]) {
    assert.deepEqual(project(buckets, overrides).remainingCurve(row, now).activity, expected, name);
  }
  for (const locale of ['en', 'zh-CN']) {
    const c = { model: project([]), appearance: { locale }, local: label => label.en };
    const html = remainingCurveHTML(c, row, now);
    assert.match(html, /data-role="local-activity"/);
    assert.match(html, locale === 'en' ? /aria-label="[^"]*No local work recorded/ : /aria-label="[^"]*未记录到本机活动/);
    assert.doesNotMatch(html, /elsewhere|其他设备/);
  }
});

test('the selected window uses only its own forecast and has a spoken alternative in both languages', () => {
  const week = { ...window, runOut: now + 1800000, wire: { id: 'week', durationSeconds: 604800, label: { en: 'Week', zh: '周' } } };
  const selected = { ...row, windows: [window, week] };
  const model = displayPages({ ...data, history: { remainingCurves: [series, { ...series, windowId: 'week' }] } });
  for (const locale of ['en', 'zh-CN']) {
    const c = { model, appearance: { locale }, local: label => label[locale === 'en' ? 'en' : 'zh'] };
    const html = remainingCurveHTML(c, selected, now);
    assert.match(html, /role="img" aria-label="[^"]*70%[^"]*58%[^"]*12[^"]*30%/);
    assert.match(html, locale === 'en' ? /12 points used between readings/ : /用了 12 个百分点/);
    const next = remainingCurveHTML({ ...c, curveWindow: { row: ref, id: 'week' } }, selected, now);
    assert.match(next, locale === 'en' ? /Runs out/ : /用完/);
    assert.doesNotMatch(next, /30%/);
    assert.equal(remainingCurveHTML({ ...c, tapeOffset: 60000 }, selected, now), '');
  }
});
