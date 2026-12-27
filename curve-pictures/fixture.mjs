// SPDX-License-Identifier: MIT
import { deckClickFixture } from '../desktop/tests/cockpit/deck-click-fixture.mjs';
import { edgeClock } from '../desktop/tests/cockpit/te-edge-fixture.mjs';

export function pictureFixture(state) {
  const { data, detected } = deckClickFixture('curve');
  const row = data.projection.rows[0];
  const account = row.accounts[0];
  const { subscriptionRef } = account;
  const [five, week] = account.windows;
  account.windows = [five, week];
  const [short, current, previous] = data.history.remainingCurves;
  const now = Date.parse(edgeClock) / 1000;
  const points = (end, knots) => {
    const readings = [];
    for (let i = 1; i < knots.length; i++) {
      const [from, start] = knots[i - 1];
      const [to, finish] = knots[i];
      for (let minute = from; minute < to; minute += 20) {
        const remaining = Math.round(start + (finish - start) * (minute - from) / (to - from));
        readings.push({ at: end + minute * 60, remaining });
      }
    }
    const [minute, remaining] = knots.at(-1);
    return [...readings, { at: end + minute * 60, remaining }];
  };
  short.points = points(now, [[-180, 100], [-120, 94], [-60, 94], [-20, 82], [-2, 79]]);
  current.points = points(now, [[-5760, 100], [-4320, 92], [-3600, 92], [-2880, 80],
    [-2160, 76], [-1440, 76], [-720, 70], [-2, 64]]);
  previous.points = points(Date.parse(previous.resetsAt) / 1000, [[-10080, 100], [-8640, 86],
    [-7200, 86], [-5760, 57], [-2880, 42], [-1440, 15], [-1, 8]]);
  const forecast = (window, projectedRemainingPercent) => ({
    source: row.id, subscriptionRef, windowId: window.id, observedAt: window.observedAt,
    basis: 'recent-rate', pace: 'on_track', runsOutAt: null, projectedRemainingPercent,
  });
  data.details.forecasts = [forecast(five, 61), forecast(week, 28)];
  if (state === 'gap') {
    const afterReset = points(now, [[-1440, 100], [-720, 92], [-2, 64]]);
    afterReset[0].breakBefore = true;
    current.points = [
      ...points(now, [[-5760, 100], [-4320, 85]]),
      ...points(now, [[-2880, 65], [-2160, 53]]),
      ...afterReset,
    ];
  }
  if (state === 'runs-out') {
    const { projectedRemainingPercent, ...outlook } = data.details.forecasts[1];
    data.details.forecasts[1] = { ...outlook, pace: 'tight', runsOutAt: '2026-11-06T00:00:00Z' };
  }
  if (state === 'local-hours') {
    data.history.hourly = [-90, -89, -88, -48, -47, -16, -15, -14, -13, -4, -3, -2, -1].map(hour => ({
      source: row.id, origin: 'live', at: new Date((now + hour * 3600) * 1000).toISOString(),
      observedOutputTokens: 1000,
    }));
  }
  if (state === 'empty') data.history.remainingCurves = [];
  data.subscriptions.find(group => group.subscriptionRef === subscriptionRef).accounts[0].account = account;
  return { data, detected, subscriptionRef };
}
