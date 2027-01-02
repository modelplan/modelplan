// SPDX-License-Identifier: MIT
import { readFileSync } from 'node:fs';
import { withQuotaDisplay } from './quota-display-fixture.mjs';
import { after, scene, sub, win } from './quota-states-fixture.mjs';

/** Read the approved words for capture waits, including the variants with a different count or time. */
export function quotaPictureLabels(locale) {
  const rows = JSON.parse(readFileSync(new URL('../shared/states/quota.json', import.meta.url), 'utf8'));
  const english = locale === 'en-US' || locale === 'en';
  const words = id => english ? rows.find(row => row.id === id).en.split('; ') : rows.find(row => row.id === id).zh.split('；');
  const first = id => words(id)[0];
  const model = first('all-model-used-up');
  return {
    shortName: sub('codex').name, longName: sub('claude').name,
    five: words('current-one')[1].split(' / ')[0], day: words('days-used').at(-2).split(' 6%')[0],
    used: first('all-used-up'), model, models: first('all-models-used-up'),
    modelReturn: words('all-models-used-up')[1], unknownModel: english ? 'Model quota used up' : model,
    failedToday: first('today-failed'), lateDay: first('days-late'),
    failedLate: first('today-late-failed'),
    allLate: ['12/27', '12/28', '12/29'].map((date, index) => english ?
      `Dec ${date.slice(3)} ${[6, 9, 21][index]}% since 14:00` : `${date} 14:00 起 ${[6, 9, 21][index]}%`),
    widest: [english ? 'Dec 29 100% since 23:58' : '12/29 23:58 起 100%', words('days-used').at(-1).replace('48', '100')],
    reset: first('all-just-reset').split(' / ')[0], wait: words('used-up')[2],
    paid: first('all-paid-use'), returnLine: first('line-paid-use').replace('07:29', '12:00'),
    basis: first('conclusion-run-out').match(/[（(]([^）)]+)[）)]$/)[1],
    month: first('monthly-only'), period: words('monthly-only')[1],
    monthlyReset: english ? 'Resets in 26d 12h' : '26天12时后重置',
    monthlyFull: english ? 'Resets in 26d 12h' : '26 天 12 小时后重置',
    incomplete: first('today-incomplete'), nothing: first('today-nothing'), missing: first('today-no-reading'),
    today: words('today-used').at(-1), past: first('days-incomplete'),
    none: first('weeks-all-lasted'), one: english ? 'Lasted 7 of 8 weeks' : '8 周中 1 周用完',
    all: first('weeks-all-out'), some: first('weeks-some'), showUsed: first('show-used'),
    available: first('preview-quota-left').split(' · ').at(-1), early: first('one-early-hours'),
    // The preview fixture starts at 10:00 on Wednesday, with the reset 30 hours later.
    likely: first('preview-used-up').split(' · ')[1].replace(sub('codex').name + ' ', '')
      .replace(english ? 'Sun 21:00' : '周日 21:00', english ? 'Thu 16:00' : '周四 16:00'),
    compactLikely: english ? 'likely out until Thu 16:00' : '预计周四 16:00 才恢复',
  };
}

function localDay(clock, offset = 0) {
  const date = new Date(clock);
  date.setDate(date.getDate() + offset);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

/** #4205: one engine response for both views. The engine supplies each verdict and both history summaries. */
export function quotaCapture(clock, resetCards) {
  const at = minutes => after(minutes, clock);
  const five = at(120), week = at(3 * 1440), runsOutAt = at(3 * 1440 - 18 * 60);
  const observed = at(-1);
  const plans = [
    sub('codex', { observed, windows: [win('five', { left: 60, reset: five }), win('week', { left: 52, reset: week })] }),
    sub('claude', { observed, windows: [win('five', { left: 0, full: true, reset: five })] }),
    sub('cursor', { observed, windows: [win('week', { reset: week })] }),
    sub('gemini', { observed, windows: [win('week', { reset: week })] }),
  ];
  const { data } = scene(plans, { now: clock, history: true, resetCards, forecasts: { codex: { five: null, week: runsOutAt },
    cursor: { week: null } } });
  data.projection.forecasts = data.details.forecasts;
  const day = offset => localDay(clock, offset);
  data.calculatedOn = day(0);
  const result = withQuotaDisplay(data);
  const [codex, claude, cursor, gemini] = result.projection.rows.map(row => row.accounts[0].quotaDisplay[0]);
  const lasts = { state: 'lasts', windowId: 'week', returnsAt: week };
  const unknown = { state: 'cannot_tell', reason: 'too_few_readings' };
  codex.conclusion = { state: 'runs_out', windowId: 'week', returnsAt: week, runsOutAt, span: { count: 18, unit: 'hours' } };
  codex.windows[0].conclusion = { state: 'lasts', windowId: 'five', returnsAt: five };
  codex.windows[1].conclusion = codex.conclusion;
  claude.windows[0].conclusion = claude.conclusion = { state: 'used_up', windowId: 'five', returnsAt: five, payAsYouGo: true };
  cursor.windows[0].conclusion = cursor.conclusion = lasts;
  gemini.windows[0].conclusion = gemini.conclusion = unknown;

  // The Deck freezes the local clock at 10:00, so the late reading is always at 09:10.
  const subscriptionRef = plans[0].ref;
  const since = new Date(result.calculatedOn + 'T09:10:00').toISOString();
  result.history.quotaDays = [{ subscriptionRef, kind: 'weekly', windowId: 'week', usedPercent: 48, days: [
    { day: day(-3), state: 'complete', usedPercent: 6 },
    { day: day(-2), state: 'complete', usedPercent: 21 },
    { day: day(-1), state: 'complete', usedPercent: 9 },
    { day: day(0), state: 'since', since, today: true, usedPercent: 12 },
  ] }];
  result.history.cycles = [{ subscriptionRef, kind: 'weekly', attribution: 'source',
    pastQuotaWeeks: { state: 'some_ran_out', counted: 8, ranOut: 3, lasted: 5, averageLeft: 35 },
    cycles: [65, 100, 65, 65, 100, 65, 100, 65].map((points, index) => ({
      startedAt: at((3 - (9 - index) * 7) * 1440), resetsAt: at((3 - (8 - index) * 7) * 1440),
      points, hadDrop: false, spent: [],
    })),
  }];
  return result;
}

/** The native Deck and WebKit open these deliveries on All, then press the same subscription keys. */
export function quotaPicture(state, clock) {
  const at = minutes => after(minutes, clock);
  const observed = at(-1), five = at(120), week = at(3 * 1440);
  const plan = (id, windows, extra = {}) => sub(id, { observed, windows, ...extra });
  const delivery = (plans, forecasts = {}) => {
    const { data } = scene(plans, { now: clock, history: true, forecasts });
    data.projection.forecasts = data.details.forecasts;
    data.calculatedOn = localDay(clock);
    return withQuotaDisplay(data);
  };
  if (state === 'reserve') return quotaCapture(clock, { codex: 1 });
  if (state === 'show-used') return quotaCapture(clock);
  if (state === 'history') return historyPictures(clock);
  if (['days-late', 'days-all-late', 'days-widest', 'today-failed', 'today-failed-late'].includes(state)) {
    const failed = state.startsWith('today-failed'), widest = state === 'days-widest';
    const day = offset => localDay(clock, offset);
    const localTime = (offset, time) => new Date(`${day(offset)}T${time}:00`).toISOString();
    // A day first read late says from when it counts; every other day is complete.
    const read = (late, offset, time = '14:00') => late ? { state: 'since', since: localTime(offset, time) } :
      { state: 'complete' };
    const subscription = plan('codex', [win('week', { left: widest ? 0 : 52, reset: week })],
      failed ? { observed: localTime(0, '14:00'), failure: 'http_401' } : {});
    const data = delivery([subscription]);
    const display = data.projection.rows[0].accounts[0].quotaDisplay[0];
    if (!failed) display.windows[0].conclusion = display.conclusion =
      { state: widest ? 'used_up' : 'lasts', windowId: 'week', returnsAt: week };
    const all = widest || state === 'days-all-late';
    // The widest the row gets: three days first read just before midnight, one of them the whole total.
    const shares = widest ? [0, 0, 100, 0] : [6, 9, 21, 12], started = widest ? '23:58' : '14:00';
    data.history.quotaDays = [{ subscriptionRef: subscription.ref, windowId: 'week', kind: 'weekly',
      usedPercent: widest ? 100 : 48, days: [
        { day: day(-3), usedPercent: shares[0], ...read(all, -3, started) },
        { day: day(-2), usedPercent: shares[1], ...read(all || state === 'days-late', -2, started) },
        { day: day(-1), usedPercent: shares[2], ...read(all, -1, started) },
        { day: day(0), today: true, usedPercent: shares[3], ...read(state === 'today-failed-late', 0, '09:10') },
      ] }];
    return data;
  }
  if (state === 'api-spend') {
    const data = delivery([plan('gemini', [], { api: true })]);
    const usage = data.history.subscriptions.find(item => item.subscriptionRef === data.subscriptions[0].subscriptionRef).usage;
    usage.recent7d.estimatedUsd = 3.25;
    return data;
  }
  if (state === 'monthly') {
    const data = delivery([plan('codex', [win('month', { left: 52, reset: at(26 * 1440 + 720) })])]);
    const display = data.projection.rows[0].accounts[0].quotaDisplay[0];
    display.windows[0].conclusion = display.conclusion = { state: 'cannot_tell', reason: 'too_few_readings', windowId: 'month' };
    return data;
  }
  if (state === 'used-up' || state === 'models' || state === 'model-unknown') {
    const first = state === 'model-unknown' ? 'unknown' : 'opus';
    const exhausted = [win('week', { left: 0, reset: five, model: first })];
    if (state === 'models') exhausted.push(win('week', { left: 0, reset: at(240), model: 'sonnet' }));
    const data = delivery([
      plan('codex', [win('five', { left: 0, reset: five })]),
      plan('claude', [win('week', { reset: week }), ...exhausted]),
      plan('cursor', [win('week', { reset: at(7 * 1440 - 5) })]),
      plan('gemini', [win('week', { reset: week })], { failure: 'login_expired', state: 'needs_action', expired: true }),
    ]);
    const [used, model, fresh] = data.projection.rows.map(row => row.accounts[0].quotaDisplay[0]);
    used.windows[0].conclusion = used.conclusion = { state: 'used_up', windowId: 'five', returnsAt: five };
    const last = exhausted.at(-1);
    model.conclusion = { state: 'model_used_up', windowId: 'week:' + last.model, returnsAt: last.reset };
    if (state !== 'model-unknown') model.conclusion.modelCount = exhausted.length;
    for (const window of exhausted) {
      const windowId = 'week:' + window.model;
      model.windows.find(item => item.id === windowId).conclusion = { state: 'model_used_up', windowId, returnsAt: window.reset };
    }
    fresh.windows[0].conclusion = fresh.conclusion = { state: 'cannot_tell', reason: 'just_reset', windowId: 'week' };
    return data;
  }
  if (state === 'paid') {
    const data = delivery([plan('claude', [win('five', { left: 0, full: true, reset: five })])]);
    const display = data.projection.rows[0].accounts[0].quotaDisplay[0];
    display.windows[0].conclusion = display.conclusion = { state: 'used_up', windowId: 'five', returnsAt: five, payAsYouGo: true };
    return data;
  }
  if (state === 'forecast' || state === 'forecast-claude' || state === 'preview') {
    const id = state === 'forecast-claude' ? 'claude' : 'codex';
    const runsOutAt = at(state === 'preview' ? 12 * 60 : 2 * 1440 + (id === 'claude' ? 660 : 330));
    const returnsAt = after(18 * 60, runsOutAt);
    const windows = [win('week', { left: 12, reset: returnsAt })];
    if (state === 'preview') windows.push(win('week', { left: 1, reset: week, model: 'opus' }));
    const data = delivery([plan(id, windows)], { [id]: { week: runsOutAt } });
    const account = data.projection.rows[0].accounts[0], display = account.quotaDisplay[0];
    display.windows[0].conclusion = display.conclusion = { state: 'runs_out', windowId: 'week',
      returnsAt, runsOutAt, span: { count: 18, unit: 'hours' } };
    if (state === 'preview') account.quotaConclusionPreview = [
      { from: runsOutAt, conclusion: { state: 'used_up', windowId: 'week', returnsAt } },
    ];
    return data;
  }
  throw new Error('Unknown Quota picture: ' + state);
}

function historyPictures(clock) {
  const returnsAt = after(3 * 1440, clock);
  const plans = ['codex', 'claude', 'cursor', 'gemini'].map(id => sub(id, {
    observed: after(-1, clock), windows: [win('week', { left: 64, reset: returnsAt })],
  }));
  const { data } = scene(plans, { now: clock, history: true });
  data.calculatedOn = localDay(clock);
  const result = withQuotaDisplay(data);
  const today = [
    { state: 'not_enough_readings' }, { state: 'nothing_used', usedPercent: 0 },
    { state: 'no_reading' }, { state: 'complete', usedPercent: 12 },
  ];
  const weeks = [
    { state: 'none_ran_out', counted: 8, ranOut: 0, lasted: 8, averageLeft: 41 },
    { state: 'some_ran_out', counted: 8, ranOut: 1, lasted: 7, averageLeft: 35 },
    { state: 'all_ran_out', counted: 8, ranOut: 8, lasted: 0 },
    { state: 'some_ran_out', counted: 8, ranOut: 3, lasted: 5, averageLeft: 35 },
  ];
  result.history.quotaDays = plans.map(({ ref }, index) => ({
    subscriptionRef: ref, kind: 'weekly', windowId: 'week', usedPercent: 36, days: [
      { day: localDay(clock, -3), state: 'complete', usedPercent: 6 },
      // With one day incomplete, the parts listed beside it stay under the total.
      { day: localDay(clock, -2), state: 'complete', usedPercent: index === 3 ? 15 : 21 },
      { day: localDay(clock, -1), ...(index === 3 ? { state: 'not_enough_readings' } : { state: 'complete', usedPercent: 9 }) },
      { day: localDay(clock), today: true, ...today[index] },
    ],
  }));
  result.history.cycles = plans.map(({ ref }, index) => ({
    subscriptionRef: ref, kind: 'weekly', attribution: 'source', pastQuotaWeeks: weeks[index], cycles: [],
  }));
  for (const row of result.projection.rows) {
    const display = row.accounts[0].quotaDisplay[0];
    display.windows[0].conclusion = display.conclusion = { state: 'lasts', windowId: 'week', returnsAt };
  }
  return result;
}
