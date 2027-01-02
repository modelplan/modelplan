// SPDX-License-Identifier: MIT
// #2325: the synthetic readings behind each state of the Deck click list. The WebKit check imports this file; the native
// test runs it, because its clocks must be near the Mac's own.
import { pathToFileURL } from 'node:url';
import { withEffortComparisons } from './te-comparison-fixture.mjs';
import { edgeClock, teEdgeFixture } from './te-edge-fixture.mjs';
import { causeWords, withQuotaDisplay } from './quota-display-fixture.mjs';

const waiting = [
  { id: 'codex', name: 'Codex', detected: true, quotaSources: ['runtime'] },
  { id: 'claude', name: 'Claude Code', detected: true },
];

/** What the host sends for one state: `data` in the display message, `detected` in the detected message. */
export function deckClickFixture(state, clock = edgeClock) {
  if (state === 'empty' || state === 'update') return { data: teEdgeFixture('deck-waiting', clock), detected: [] };
  if (state === 'waiting') return { data: teEdgeFixture('deck-waiting', clock), detected: waiting };
  const undrawn = state === 'undrawn';
  if (undrawn) state = 'ready';
  if (!['ready', 'stale', 'failed', 'format'].includes(state)) throw new Error('Unknown Deck click state: ' + state);
  const now = Date.parse(clock);
  const at = minutes => new Date(now + minutes * 60_000).toISOString();
  // Only Antigravity asks for its history separately, so it takes the third place.
  const data = JSON.parse(JSON.stringify(teEdgeFixture('deck', clock)).replaceAll('"cursor"', '"antigravity"').replaceAll('"Cursor"', '"Antigravity"'));
  // A fifth subscription gives the bank key something to turn to; more models than keys give the fourth key its list.
  const extra = structuredClone(data.projection.rows[0]);
  const subscriptionRef = '00000000000000e5';
  Object.assign(extra, { id: 'kimi', vendorKey: 'kimi', name: { en: 'Kimi', zh: 'Kimi' }, order: data.projection.rows.length + 1 });
  Object.assign(extra.accounts[0], { subscriptionRef, accountLocator: null });
  data.projection.rows.push(extra);
  data.subscriptions.push({ subscriptionRef, accounts: [{ tool: extra.id, account: structuredClone(extra.accounts[0]) }] });
  const models = teEdgeFixture('models-five', clock).details;
  if (undrawn) Object.assign(models.publishedModels[3], { efforts: [], recommended: '' });
  Object.assign(data.details, { publication: models.publication, publishedModels: models.publishedModels,
    recentSessions: models.recentSessions, subscriptions: models.subscriptions });
  withEffortComparisons(data);
  // An announced reset puts its own mark on the tape.
  if (state === 'ready') data.details.resetEvents = [{ version: 1, id: 'deck-click-reset', rowId: 'codex', provider: 'openai', status: 'announced',
    kind: 'direct_reset', planIds: [data.projection.rows[0].accounts[0].plan.id], publishedAt: at(-5), expiresAt: at(9 * 60),
    schedule: { from: at(6 * 60), through: at(6 * 60), precision: 'deadline' },
    source: { kind: 'publication', publicationId: data.details.publication.publicationId } }];
  if (state === 'stale') for (const row of data.projection.rows) {
    // Every reading was taken two hours ago and nothing newer has arrived.
    row.state = 'stale';
    const [account] = row.accounts;
    Object.assign(account, { observedAt: at(-120), freshUntil: at(-60) });
    for (const window of account.windows) Object.assign(window, { current: false, observedAt: at(-120), validUntil: at(-60) });
  }
  if (state === 'format') {
    // The tool answered in a form this version does not know and needs an update. It has its own state so that `failed`
    // keeps Alerts short. (D943: a changed vendor format offers only the retry, which `failed` already shows.)
    const row = data.projection.rows[0];
    row.state = 'failed';
    // This code-only failure has no recovery supplied by the host. Drop the template's consent action
    // so the Deck uses its update_required fallback.
    row.reason = { ...row.reason, code: 'update_required' };
    row.nextStep = null;
    Object.assign(row.accounts[0], { valueState: 'retained', lastFailure: { code: 'update_required', at: at(-1) } });
  }
  let detected = [];
  if (state === 'failed') {
    // One subscription for each thing the glass can offer after a failed read, and one whose history is not allowed yet.
    for (const [index, code] of ['network', 'file_unreadable'].entries()) {
      const row = data.projection.rows[index];
      row.state = 'failed';
      row.reason = { ...row.reason, code };
      Object.assign(row.accounts[0], { valueState: 'retained', lastFailure: { code, at: at(-1) } });
    }
    // Enough quota everywhere else, so that the failures are all that Alerts list and every action is in view.
    for (const row of data.projection.rows) for (const window of row.accounts[0].windows) Object.assign(window, { remainingPercent: 90, full: false });
    // The first one's earlier reading is over too and it needs the user, so it keeps its place with "?" (D943: the engine's
    // placeholder) and Alerts offer to read it again.
    const [first] = data.projection.rows;
    first.state = 'needs_action';
    // Replace the template's consent action with the recovery for the expired login.
    const cause = causeWords(first.id, 'login_expired');
    first.reason = { code: 'login_expired', class: cause.class, text: cause.text };
    first.nextStep = { action: 'open_tool', text: cause.nextStep };
    Object.assign(first.accounts[0], { route: 'unknown', valueState: 'none', windows: [], freshUntil: null,
      lastFailure: { code: 'login_expired', at: at(-1) } });
    const { id, name } = data.projection.rows[2];
    detected = [{ id, name: name.en, detected: true, quotaSources: [], historyConsentPending: true }];
  }
  const result = withQuotaDisplay(data);
  if (state === 'ready') {
    // Codex and the fifth key carry the same exhausted model allowance. The All page shows the
    // engine's verdict. On the subscription page the extra window still opens the gap.
    for (const index of [0, 4]) {
      const account = result.projection.rows[index].accounts[0];
      const display = account.quotaDisplay[0];
      display.conclusion = { state: 'model_used_up', windowId: 'extra', modelCount: 1, returnsAt: account.windows[2].resetsAt };
      display.windows[2].conclusion = display.conclusion;
    }
  }
  for (const group of result.subscriptions) for (const member of group.accounts) {
    member.account = structuredClone(result.projection.rows.find(row => row.id === member.tool).accounts[0]);
  }
  return { data: result, detected };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(JSON.stringify(deckClickFixture(process.argv[2], process.argv[3])));
}
