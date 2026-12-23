// SPDX-License-Identifier: MIT
// Scene fixtures of the TE prototype diff tool (D766), derived from tests/cockpit/browser/te-deck.spec.mjs and te-alerts.spec.mjs.
import { acceptanceFixture, NOW } from '../../tests/cockpit/acceptance-fixture.mjs';

export { NOW };

const readings = () => acceptanceFixture().data;

function models() {
  const data = readings();
  const ref = data.subscriptions[0].subscriptionRef;
  const [alpha, bravo] = data.details.publication.models;
  alpha.efforts[0].time = 60; alpha.efforts[1].time = 120; bravo.efforts[0].time = 90;
  data.details.recentSessions = [
    { sessionRef: '00000000000000a1', subscriptionRef: ref, source: 'codex', model: alpha.id, effort: 'medium', projectLabel: null, lastObservedAt: '2026-11-04T11:55:00Z', totalTokens: 4000 },
    { sessionRef: '00000000000000a2', subscriptionRef: ref, source: 'codex', model: bravo.id, effort: 'high', projectLabel: null, lastObservedAt: '2026-11-04T11:50:00Z', totalTokens: 3000 },
  ];
  data.details.publishedModels = ['Charlie', 'Delta'].map((name, index) => ({ ...bravo, id: 'extra-' + index, name }));
  for (const [index, model] of data.details.publishedModels.entries()) {
    data.details.recentSessions.push({ ...data.details.recentSessions[1], sessionRef: '00000000000000b' + index, model: model.id, totalTokens: 2000 - index * 1000 });
  }
  return data;
}

export const scenes = {
  models: () => ({ data: models() }),
  default: () => acceptanceFixture(),
  'six-plans': () => acceptanceFixture('six'),
  consent: () => acceptanceFixture('consent'),
  empty: () => acceptanceFixture('empty'),
  alerts: () => acceptanceFixture('alerts'),
  where: () => acceptanceFixture('where'),
};

// Gives a caller's own readings the subscriptions and local history of the shared scenario.
export const mutators = {
  rich(data) {
    const shared = acceptanceFixture().data;
    const refs = shared.projection.rows.map(row => row.accounts[0].subscriptionRef);
    data.subscriptions = refs.map(subscriptionRef => ({ ...data.subscriptions[0], subscriptionRef }));
    data.projection.rows.forEach((row, i) => { row.accounts[0].subscriptionRef = refs[i]; });
    data.history = shared.history;
    return data;
  },
};
