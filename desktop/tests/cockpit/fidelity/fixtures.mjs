// SPDX-License-Identifier: MIT
// One fixture set for both sides (D815). Each fixture names the prototype's own scenario hook (D14.set({scen})) and the TE skin test host
// scene plus an optional data mutation, so "pending consent", "read failed", "stale", "warning", "exhausted" and "multi-page" mean the
// same situation on both. proto: null records that the prototype has no state for it (reported as a prototype gap, not skipped silently).
import { readFileSync } from 'node:fs';
import { mutators } from '../../../cockpit/tools/te-proto-diff-scenes.mjs';

// The prototype's "normal" scenario has plans 2 and 4 working (running lamps); give the skin the same recent sessions.
const running = (data, plans = [1, 3]) => {
  // unique subscription refs per plan (as the te-proto-diff "rich" scene does), then recent verified activity on the running ones
  const refs = data.projection.rows.map((_, i) => '00000000000000' + (30 + i));
  data.subscriptions = refs.map(ref => ({ ...data.subscriptions[0], subscriptionRef: ref }));
  data.projection.rows.forEach((row, i) => { row.accounts[0].subscriptionRef = refs[i]; });
  // the prototype's four plans are Codex, ZCode, Antigravity and Claude (te-proto-diff-scenes sixPlans names its extra rows the same way)
  [['codex', 'Codex'], ['zcode', 'ZCode'], ['antigravity', 'Antigravity'], ['claude', 'Claude Code']].forEach(([id, name], i) => {
    if (data.projection.rows[i]) Object.assign(data.projection.rows[i], { id, vendorKey: id, name: { en: name, zh: name } });
  });
  // every plan keeps the same model sessions, so selecting any key still shows a model (as the prototype does)
  const sessions = data.details?.recentSessions ?? [];
  if (data.details) data.details.recentSessions = refs.flatMap((ref, i) => sessions.map(s => ({ ...s, subscriptionRef: ref, sessionRef: '00000000000000' + i + s.sessionRef.slice(-1) })));
  // the prototype's GLM-5.4 has all five efforts and sits on High (star on High); give the skin's first model the same ladder
  const alpha = data.details?.publication?.models?.[0];
  if (alpha) {
    alpha.recommended = 'high';
    alpha.efforts = [['low', 'Low', 30, 1, 6], ['medium', 'Med', 40, 2, 9], ['high', 'High', 50, 3, 12], ['xhigh', 'XHigh', 55, 4, 15], ['max', 'Max', 60, 5, 18]]
      .map(([effort, label, ability, cost, time]) => ({ effort, label, star: effort === 'high', ability, cost, time }));
    for (const session of data.details.recentSessions) if (session.model === alpha.id) session.effort = 'high';
  }
  plans.forEach((plan, i) => {
    const account = data.projection.rows[plan]?.accounts[0];
    if (account) account.activity = [{ sessionRef: '00000000000000c' + i, subscriptionRef: account.subscriptionRef, bindingVerified: true, phase: 'model',
      recordAt: '2026-11-04T11:58:00Z', expiresAt: '2026-11-04T12:09:00Z' }];
  });
  return data;
};
const base = (...mutations) => data => mutations.reduce((d, m) => m(d), running(data));
const window0 = (data, fn) => { const account = data.projection.rows[0].accounts[0]; for (const w of account.windows) fn(w, account); return data; };

export const FIXTURES = {
  normal: { label: 'four plans, all readable', proto: { scen: 'normal' }, skin: { scene: 'default', mut: base() } },
  'pending-consent': { label: 'detected tools waiting for consent', proto: { scen: 'first' }, skin: { scene: 'consent' } },
  'read-failed': { label: 'one plan cannot be read', proto: { scen: 'err' }, skin: { scene: 'default', mut: base(mutators.failed) } },
  stale: { label: 'an old reading of one plan', proto: null, skin: { scene: 'default', mut: base(mutators.stale) } },
  warning: { label: 'one plan runs out before its reset', proto: { scen: 'warn' }, skin: { scene: 'default', mut: base(data => window0(data, w => { w.remainingPercent = 12; })) } },
  exhausted: { label: 'one plan is used up', proto: { scen: 'used' }, skin: { scene: 'default', mut: base(data => window0(data, w => { w.remainingPercent = 0; })) } },
  'multi-page': { label: 'six plans, two key pages', proto: { scen: 'pages' }, skin: { scene: 'six-plans' } },
};
export const fixtureIds = Object.keys(FIXTURES);

// The registry test consumes this same table. The production cases replay complete Go
// payloads; the original display-only scenarios still exercise the first-layer contract.
const PROVIDERS = JSON.parse(readFileSync(new URL('./provider-surfaces.json', import.meta.url), 'utf8'));
export function engineProviders() {
  const providers = JSON.parse(readFileSync(new URL('../../shared/provider-surfaces.json', import.meta.url), 'utf8'));
  const login = JSON.parse(readFileSync(new URL('../../shared/provider-zcode-login.json', import.meta.url), 'utf8'));
  for (const [state, display] of Object.entries(login)) providers['zcode-login-' + state] = { display };
  return providers;
}
const PROVIDER_REF = '0123456789abcdef';

function providerFixture(data, provider, variant) {
  const { id, source, vendorKey, name, model, modelName } = provider;
  const [row] = data.projection.rows;
  const [account] = row.accounts;
  Object.assign(row, { id, vendorKey, name: { en: name, zh: name } });
  account.subscriptionRef = PROVIDER_REF;
  data.projection.rows = [row];
  data.subscriptions = [{ subscriptionRef: PROVIDER_REF, accounts: [{ tool: id, account }] }];
  const [published] = data.details.publication.models;
  data.details.publication.models = [{ ...published, id: model, name: modelName, developerId: vendorKey }];
  data.details.recentSessions = [];

  if (variant === 'quota-only') return data;
  const replay = engineProviders()[source + '-' + variant];
  if (replay) return replay.display;
  if (variant === 'production-quota-only') {
    const quota = engineProviders()[source + '-quota-only'];
    if (!quota) throw new Error('Missing engine quota fixture: ' + source);
    return quota.display;
  }
  if (['zai', 'codex', 'claude', 'opencodego'].includes(id)) {
    throw new Error('Missing engine provider fixture: ' + source + '-' + variant);
  }

  // Derive one provider's data from the audit's existing rich scene. The values deliberately
  // go through history.cost, history.usage and the verified subscription join independently.
  const { history } = mutators.rich(structuredClone(data));
  const rebind = entry => ({ ...entry, source, model });
  const [binding] = history.subscriptions;
  history.subscriptions = [{ ...binding, subscriptionRef: PROVIDER_REF, sources: [{ ...binding.sources[0], source }] }];
  for (const range of ['today', 'recent7d', 'recent30d']) {
    const block = history.usage[range];
    const session = { ...rebind(block.sessions[0]), subscriptionRef: PROVIDER_REF, title: name + ' fixture' };
    const project = { ...block.projects[0], model, sources: [source], subscriptionRefs: [PROVIDER_REF],
      sessions: 1, tokens: session.tokens };
    history.usage[range] = { ...block, tokens: session.tokens, sessionCount: 1, sessions: [session], projects: [project] };
    history.cost.models[range] = [{ ...rebind(history.cost.models[range][0]), pricedTokens: session.tokens.total, estimatedUsd: session.tokens.total / 1_000_000 }];
  }
  const amount = history.usage.today.tokens.total;
  const bucket = { source, pricedTokens: amount, unpricedTokens: 0, estimatedUsd: amount / 1_000_000 };
  history.cost.hourly = [{ ...bucket, at: '2026-11-04T11:00:00Z' }];
  history.cost.daily = [{ ...bucket, at: data.calculatedOn }];
  const reading = { state: 'measured', tokens: amount, unit: 'total' };
  history.subscriptions[0].usage = { today: reading, recent7d: reading, recent30d: reading };
  data.history = history;
  return data;
}

export const PROVIDER_SCENARIOS = Object.fromEntries(PROVIDERS.flatMap(provider => {
  const variants = ['bound', 'quota-only'];
  if (provider.id !== 'qwen') variants.push('production-quota-only');
  if (provider.id === 'zai' || provider.id === 'codex') variants.push('unbound');
  const scenarioID = provider.id === 'zai' ? 'zcode' : provider.id;
  return variants.map(variant => [
    'provider-' + scenarioID + '-' + variant,
    { label: provider.name + ' ' + variant, scene: 'default', provider, variant: variant === 'production-quota-only' ? 'quota-only' : variant, mut: data => providerFixture(data, provider, variant) },
  ]);
}));

// Each historic case carries an expected model and count independently of what the engine emitted.
for (const [id, source, model, modelName, variant] of [
  ['zcode-imported', 'zcode', 'glm-5.4', 'GLM-5.4', 'imported'],
  ['antigravity-ten-days', 'antigravity', 'gemini-4-hydrogen-tiered-high', 'Gemini 4 Hydrogen (High)', 'older-session'],
]) {
  const provider = { ...PROVIDERS.find(p => p.source === source), model, modelName };
  PROVIDER_SCENARIOS['provider-' + id] = { label: provider.name + ' historical usage', scene: 'default', provider, variant,
    readerModel: engineProviders()[id].readerModel, mut: () => engineProviders()[id].display };
}

PROVIDER_SCENARIOS['provider-codex-comparison'] = { label: 'ten measured models', scene: 'default', provider: PROVIDERS.find(provider => provider.id === 'codex'), variant: 'comparison', mut: () => engineProviders()['codex-comparison'].display };

const zcode = PROVIDERS.find(provider => provider.id === 'zai');
PROVIDER_SCENARIOS['provider-zcode-mixed'] = { label: 'ZCode bound and unbound sessions', scene: 'default', provider: zcode, variant: 'mixed', mut: () => engineProviders()['zcode-mixed'].display };
PROVIDER_SCENARIOS['provider-zcode-login-fresh'] = { label: 'ZCode saved login fresh quota', scene: 'default', provider: zcode, variant: 'quota-only', mut: () => engineProviders()['zcode-login-fresh'].display };
PROVIDER_SCENARIOS['provider-zcode-login-retained'] = { label: 'ZCode saved login retained quota', scene: 'default', provider: zcode, variant: 'retained', mut: () => engineProviders()['zcode-login-retained'].display };

// These count adapters have genuine reader/cache fixtures. The engine currently
// omits their model totals from the cockpit history; the audit checks the raw
// recorded count rather than accepting an empty wire as an empty input.
for (const provider of PROVIDERS.filter(p => ['kimi', 'gemini', 'cursor', 'copilot', 'grok', 'qwen'].includes(p.id))) {
  PROVIDER_SCENARIOS['provider-' + provider.id + '-local-counts'] = {
    label: provider.name + ' local count reader', scene: 'default', provider, variant: 'local-counts',
    mut: () => engineProviders()[provider.source + '-local-counts'].display,
  };
}

for (const [variant, model, modelName, shortModelName] of [
  ['astra', 'gpt-6.3-astra', 'GPT-6.3 Astra', 'Astra 6.3'],
  ['sol', 'gpt-6.2-sol', 'GPT-6.2 Sol', 'Sol 6.2'],
]) {
  const provider = { ...PROVIDERS.find(p => p.id === 'codex'), model, modelName, shortModelName };
  PROVIDER_SCENARIOS['provider-codex-' + variant] = { label: modelName, scene: 'default', provider, variant: 'bound', mut: () => engineProviders()['codex-' + variant].display };
}
