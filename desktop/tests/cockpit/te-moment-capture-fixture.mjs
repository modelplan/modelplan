// SPDX-License-Identifier: MIT
// #4311: the states of the design capture 4380-te-quota-moment, a chosen moment on the Quota page's strip. The Mac
// harness (design-capture-pilot/DesignCapture4380.swift) runs this file for each state, and te-moment-capture.spec.mjs
// drives the same states in a browser, so a wait that cannot be met fails before a Mac runs it. Fixed clock and synthetic
// subscriptions only.
import { pathToFileURL } from 'node:url';
import { withQuotaDisplay } from './quota-display-fixture.mjs';
import { after, FRI_1530, scene, sub, weekdayPeaks, win } from './quota-states-fixture.mjs';

/** Codex's week is expected to run out a day from the fixed clock, and resets three days later. */
const forecasts = { codex: { week: after(1440) } };
const usual = () => [sub('codex'), sub('claude')];
const usedUp = name => [sub('codex', { ...name, windows: [win('five'), win('week', { left: 0, reset: FRI_1530 })] }),
  sub('claude')];
/** Codex's five hours are used up and billed beside its week; it is back within quota two days and four hours from now. */
const billed = () => [sub('codex', { windows: [win('five', { left: 0, full: true, reset: after(52 * 60) }), win('week')] }),
  sub('claude')];
const MODEL = 'weekly:604800:other:other';
/** A limit of one model beside the plan's windows, as the engine sends it, expected to run out a day from now. */
function withModel(what) {
  const account = what.data.projection.rows[0].accounts[0], week = account.windows.find(window => window.role === 'weekly');
  const reset = after(4 * 1440);
  account.windows.push({ ...week, id: MODEL, limitKey: 'other', poolKey: 'other', modelScope: { models: ['fable'] },
    label: { en: 'Fable', zh: 'Fable' }, remainingPercent: 40, resetsAt: reset, validUntil: reset, displayUntil: reset });
  return what;
}
const modelForecast = { codex: { [MODEL]: after(1440) } };
const LONG = { en: 'Codex Research and Development Team Account for the Northern Region',
  zh: '北方区域研发与发展团队共享账户以及备用订阅的很长名称' };
/** The first subscription under a long name, Latin in English and Chinese in Chinese. */
function longName(what) {
  for (const row of what.data.projection.rows.slice(0, 1)) row.name = LONG;
  return what;
}
const openPeak = [{ rowId: 'claude', status: 'tentative', startsAt: '2026-12-22T10:00:00Z', endsAt: null }];
const weekPreview = ['likely used up until Sun 10:40', '预计已用完，周日 10:40 恢复（估算）'];

/** How each state is reached and what shows it is there. `key` is the subscription key pressed first; `hours` is the
 *  chosen moment in steps of Shift+→ (three hours each on seven days); `events` presses of → go from event to event.
 *  `line` is in the full sentence of the line's title. `rows` is a figure that stands in one row, or in `cells` of them.
 *  `page` is in the glass's text. `cut` asks for a subscription's name cut in the line. Each text is [English, Chinese]. */
export const MOMENT_SCENES = {
  'expected-all': { what: () => scene(usual(), { forecasts }), hours: 16, rows: ['Likely out', '预计已用完'],
    line: weekPreview },
  'expected-one': { what: () => scene(usual(), { scope: 'codex', forecasts }), key: 'key-sub-1', hours: 16,
    rows: ['Likely out', '预计已用完'], line: weekPreview },
  'expected-used-basis': { what: () => scene(usual(), { forecasts, showUsed: true }), hours: 16,
    rows: ['Likely out', '预计已用完'], line: weekPreview },
  // All's line never speaks for a limit of one model, so Codex's week is expected to run out too: the line says "likely"
  // for it, and the week column and the third one hold the words side by side.
  'expected-third-column': { what: () => withModel(scene(usual(),
    { forecasts: { codex: { ...forecasts.codex, ...modelForecast.codex } }, history: true })), hours: 16,
    rows: ['Likely out', '预计已用完'], cells: 2, page: ['Fable', 'Fable'],
    line: ['Codex ' + weekPreview[0], 'Codex ' + weekPreview[1]] },
  'expected-month': { what: () => scene([sub('codex'), sub('cursor', { windows: [win('month', { left: 40 })] })],
    { forecasts: { cursor: { month: after(1440) } } }), hours: 16, rows: ['Likely out', '预计已用完'],
    line: ['Cursor likely used up until Jan 4 10:40', 'Cursor 预计已用完，1月4日 10:40 恢复（估算）'] },
  'expected-model': { what: () => withModel(scene([sub('codex')], { scope: 'codex', forecasts: modelForecast })),
    key: 'key-sub-1', hours: 16, rows: ['Likely out', '预计已用完'],
    line: ['Fable likely used up until Sun 10:40', '预计 Fable额度已用完，周日 10:40 恢复'] },
  'return-one': { what: () => scene(usedUp(), { scope: 'codex' }), key: 'key-sub-1', events: 1,
    line: ['Week resets', '周额度恢复'] },
  'return-all': { what: () => scene(usedUp()), events: 1, line: ['Codex week resets', 'Codex 周额度恢复'] },
  'return-billed': { what: () => scene(billed(), { scope: 'codex' }), key: 'key-sub-1', events: 1,
    line: ['5-hour resets (now pay as you go)', '5 小时额度恢复（现在按量付费）'] },
  'return-billed-all': { what: () => scene(billed()), events: 1,
    line: ['5-hour resets (now pay as you go)', '5 小时额度恢复（现在按量付费）'] },
  'return-long-name': { what: () => longName(scene(usedUp())), events: 1, cut: true,
    line: ['week resets', '周额度恢复'] },
  'cut-name': { what: () => longName(scene(usual(), { forecasts })), hours: 16, cut: true,
    line: weekPreview },
  'cut-name-at-rest': { what: () => longName(scene(usual(), { forecasts })), cut: true,
    line: ['(at this pace)', '按当前速度'] },
  'peak-tentative': { what: () => scene(usual(), { peaks: weekdayPeaks('claude', 'tentative') }), hours: 1,
    line: ['peak hours 10:00–18:00 (tentative)', '高峰时段 10:00–18:00（暂定）'] },
  'peak-tentative-open': { what: () => scene(usual(), { peaks: openPeak }), hours: 9,
    line: ['peak hours from Tue 10:00 (tentative)', '高峰时段 周二 10:00 起（暂定）'] },
};

/** The Quota page is drawn and its strip can be focused. */
const READY = "!!document.querySelector('[data-role=quota-tape]:not([data-empty])') && " +
  "!!document.querySelector('[data-role=te-screen] [data-role=quota-value]')";

/** The page is still: its fonts are in and its short animations are over. A chosen moment starts the 60 s way back to now,
 *  itself an animation, and a window that is not drawn may never finish one, so the page stops waiting after 2 s. */
const SETTLE = "await Promise.race([new Promise(done => setTimeout(done, 2000)), document.fonts.ready.then(() => " +
  "Promise.allSettled(document.getAnimations().filter(a => a.effect?.getComputedTiming().endTime <= 1000)" +
  ".map(a => a.finished)))]); return true";

/** One state as the harness reads it: the data with the facts the engine adds to it (`quotaDisplay`; without them the page
 *  draws no forecast and no return of quota) and the JavaScript that answers whether the state is drawn. */
export function momentState(name, language) {
  const state = MOMENT_SCENES[name];
  if (!state) throw new Error('unknown state ' + name);
  const what = state.what(), at = language === 'zh-CN' ? 1 : 0, text = JSON.stringify;
  const line = "document.querySelector('.te-quota-conclusion')";
  // The full preview names the subscription. Its row identifies the window even when the plate shortens.
  const window = name === 'expected-month' ? 'month' : name === 'expected-third-column' ? 'week' : null;
  const checks = [
    state.line && `((${line}?.title || ${line}?.textContent) ?? '').includes(${text(state.line[at])})`,
    window && `document.querySelector('[data-reading$=":${window}"] [data-role=reading-number]')?.textContent === ${text(state.rows[at])}`,
    name === 'expected-third-column' && `document.querySelector('[data-reading$=":${MODEL}"] [data-role=reading-number]')?.textContent === ${text(state.rows[at])}`,
    name === 'cut-name-at-rest' && `${line}?.querySelector('[data-role=deck-run-out]')?.textContent.includes(${text(at ? '周额度' : 'weekly quota')})`,
    state.rows && "[...document.querySelectorAll('.te-top [data-role=reading-number]')]" +
      `.filter(node => node.textContent === ${text(state.rows[at])}).length === ${state.cells ?? 1}`,
    state.page && `(document.querySelector('.te-top')?.textContent ?? '').includes(${text(state.page[at])})`,
    state.cut && `(node => !!node && node.scrollWidth > node.clientWidth)(${line}?.querySelector('.te-tape-event-name'))`,
  ].filter(Boolean);
  return { name, now: Date.parse(what.now), data: withQuotaDisplay(what.data), showUsed: !!what.showUsed,
    key: state.key ?? null, hours: state.hours ?? 0, events: state.events ?? 0, ready: READY, check: checks.join(' && '),
    settle: SETTLE };
}

// The harness reads every state in both languages from one run.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(JSON.stringify(Object.fromEntries(['en-US', 'zh-CN'].map(language =>
    [language, Object.keys(MOMENT_SCENES).map(name => momentState(name, language))]))));
}
