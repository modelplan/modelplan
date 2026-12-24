// SPDX-License-Identifier: MIT
// Opens the built TE skin on one fixture for the product audit (D863). Same scenes and wire commands as the fidelity harness and the
// browser specs; it works on any Playwright page (the PR shard's spec and the nightly runner share it), with the clock fixed and Reduce Motion on.
import { appearance, commands, pageId, shell } from '../fixture.mjs';
import { scenes, NOW } from '../../../cockpit/tools/te-proto-diff-scenes.mjs';
import { acceptanceFixture } from '../acceptance-fixture.mjs';
import { FIXTURES, PROVIDER_SCENARIOS } from '../fidelity/fixtures.mjs';

const running = FIXTURES.normal.skin.mut;
const CANARY = 'CANARY-PROJ';
const tokens = total => ({ total, input: total, output: 0, cacheRead: 0, cacheWrite: 0, complete: true });

/** A canary project in the usage history and the recent sessions of some sources: if its text reaches the screen, that source's data leaked. */
function withCanary(data, sources) {
  const usage = data.history.usage;
  const now = '2026-11-04T11:55:00Z', start = '2026-11-04T10:01:00Z';
  const template = structuredClone(usage.today.projects[0]);
  for (const range of ['today', 'recent7d', 'recent30d']) {
    const block = usage[range];
    const secret = block.sessions.filter(s => sources.includes(s.source));
    for (const s of secret) { s.projectLabel = CANARY; s.projectRef = 'canary'; s.title = CANARY + ' work'; }
    block.projects = block.projects.filter(p => p.ref !== 'canary');
    if (secret.length) block.projects.push({ ...template, ref: 'canary', label: CANARY, sessions: secret.length, sources, firstObservedAt: start, lastObservedAt: now, tokens: tokens(9_000_000) });
    if (secret.length === block.sessions.length) block.projects = block.projects.filter(p => p.ref === 'canary');
  }
  for (const s of data.details.recentSessions) if (sources.includes(s.source)) s.projectLabel = CANARY;
  return data;
}
const unconsent = row => Object.assign(row, { consent: 'unset', state: 'needs_consent', accounts: [], vendorKey: null });

const exhausted = (data, reset) => { for (const w of data.projection.rows[0].accounts[0].windows) { w.remainingPercent = 0; if (!reset) w.resetsAt = null; } return data; };

/** Every audited situation. mut gets the scene's data after the shared "four plans, all readable" base. */
export const SCENARIOS = {
  ...PROVIDER_SCENARIOS,
  normal: { label: 'four plans, all readable', ...FIXTURES.normal.skin },
  'pending-consent': { label: 'detected tools waiting for consent', scene: 'default', mut: d => {
    const data = withCanary(running(d), ['codex', 'claude', 'cursor', 'gemini']);
    data.projection.rows.forEach(unconsent);
    return data;
  } },
  'mixed-consent': { label: 'one plan of four has no consent', scene: 'default', mut: d => {
    // Cursor is the third plan's source in the rich history; its sessions carry the canary
    const data = withCanary(running(d), ['cursor']);
    unconsent(data.projection.rows[2]);
    return data;
  } },
  'read-failed': { label: 'one plan cannot be read', ...FIXTURES['read-failed'].skin },
  stale: { label: 'an old reading of one plan', ...FIXTURES.stale.skin },
  'exhausted-known-reset': { label: 'one plan is used up, reset known', scene: 'default', mut: d => exhausted(running(d), true) },
  'exhausted-unknown-reset': { label: 'one plan is used up, reset unknown', scene: 'default', mut: d => exhausted(running(d), false) },
  'no-subscription': { label: 'nothing subscribed', scene: 'empty' },
  'api-key': { label: 'a pay-as-you-go API key subscription', scene: 'default', mut: d => {
    const data = running(d); const account = data.projection.rows[3].accounts[0];
    Object.assign(account, { kind: 'api', windows: [], route: 'api_key_api', credits: { balance: 12, unit: 'money', currency: 'USD' } });
    return data;
  } },
  'zcode-peak': { label: 'ZCode inside a confirmed peak window', scene: 'default', mut: d => {
    const data = running(d);
    // Keep the audit-only peak in slot two, on the first subscription page.
    const fixture = acceptanceFixture('nine').data;
    const zcode = fixture.projection.rows.find(row => row.id === 'zcode');
    const subscription = fixture.subscriptions.find(entry => entry.subscriptionRef === zcode.accounts[0].subscriptionRef);
    data.projection.rows.splice(1, 0, zcode);
    data.subscriptions.push(subscription);
    data.details.peaks = [{ rowId: 'zcode', startsAt: '2026-11-04T11:00:00Z', endsAt: '2026-11-04T15:00:00Z', status: 'confirmed' }];
    return data;
  } },
};

const load = (finish, lang) => ({ ...appearance, theme: finish === 'silver' ? 'day' : 'night', locale: lang === 'zh' ? 'zh-CN' : 'en', reduceMotion: true });

/** Load the skin; resolves to { data, errors } where errors keeps filling with console errors and uncaught exceptions. */
export async function openState(page, base, scenario, { finish = 'silver', lang = 'zh', form = 'deck' } = {}) {
  const errors = [];
  page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  page.on('pageerror', e => errors.push('exception: ' + e.message));
  await page.setViewportSize(form === 'glance' ? { width: 368, height: 424 } : { width: 580, height: 528 });
  await page.clock.setFixedTime(new Date(NOW));
  await page.addInitScript(() => { window.sent = []; window.webkit = { messageHandlers: { cockpit: { postMessage: r => window.sent.push(JSON.parse(r)) } } }; });
  const spec = SCENARIOS[scenario];
  const sc = spec ? scenes[spec.scene]() : acceptanceFixture(scenario);
  const data = spec?.mut ? spec.mut(sc.data) : sc.data;
  await page.goto(base + '/?skin=te&pageId=' + pageId + '&form=' + form);
  const send = commands();
  const rc = (t, p) => page.evaluate(r => window.modelPlanCockpit.receive(r), send(t, p));
  await rc('load', { appearance: load(finish, lang), shell, ...(sc.load || {}) });
  await rc('visibility', { visible: true, occluded: false, key: true });
  if (await rc('display', { data }) !== true) throw new Error('the skin rejected the fixture "' + scenario + '"');
  await page.waitForTimeout(300);
  return { data, errors, rc, send };
}
