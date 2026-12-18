// SPDX-License-Identifier: MIT
// One fixture set for both sides (D815). Each fixture names the prototype's own scenario hook (D14.set({scen})) and the TE skin test host
// scene plus an optional data mutation, so "pending consent", "read failed", "stale", "warning", "exhausted" and "multi-page" mean the
// same situation on both. proto: null records that the prototype has no state for it (reported as a prototype gap, not skipped silently).
import { acceptanceFixture } from '../acceptance-fixture.mjs';

const withKnob = data => {
  // the prototype's GLM-5.4 has all five efforts and sits on High (star on High); give the skin's first model the same ladder
  const alpha = data.details?.publication?.models?.[0];
  if (alpha) {
    alpha.recommended = 'high';
    alpha.efforts = [['low', 'Low', 30, 1, 6], ['medium', 'Med', 40, 2, 9], ['high', 'High', 50, 3, 12], ['xhigh', 'XHigh', 55, 4, 15], ['max', 'Max', 60, 5, 18]]
      .map(([effort, label, ability, cost, time]) => ({ effort, label, star: effort === 'high', ability, cost, time }));
    for (const session of data.details.recentSessions) if (session.model === alpha.id) session.effort = 'high';
  }
  return data;
};
export const FIXTURES = {
  normal: { label: 'four plans, all readable', proto: { scen: 'normal' }, skin: { scene: 'default', mut: withKnob } },
  'pending-consent': { label: 'detected tools waiting for consent', proto: { scen: 'first' }, skin: { scene: 'consent' } },
  'read-failed': { label: 'one plan cannot be read', proto: { scen: 'err' }, skin: { scene: 'default', mut: () => withKnob(acceptanceFixture('read-failed').data) } },
  stale: { label: 'an old reading of one plan', proto: null, skin: { scene: 'default', mut: () => withKnob(acceptanceFixture('stale').data) } },
  warning: { label: 'one plan runs out before its reset', proto: { scen: 'warn' }, skin: { scene: 'default', mut: () => withKnob(acceptanceFixture('warning').data) } },
  exhausted: { label: 'one plan is used up', proto: { scen: 'used' }, skin: { scene: 'default', mut: () => withKnob(acceptanceFixture('exhausted').data) } },
  'multi-page': { label: 'six plans, two key pages', proto: { scen: 'pages' }, skin: { scene: 'six-plans' } },
};
export const fixtureIds = Object.keys(FIXTURES);
