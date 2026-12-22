// SPDX-License-Identifier: MIT
// P2-44: the first-run window's three steps (frozen te-windows first-1..3). The host draws the body, the three step lamps and
// the Back / Continue keys and says which step it is on (firstRunStep); this page is the inside of the black glass only.
// Consent stays at the native boundary: the allow key sends the same per-tool request the Subscriptions window sends, so
// one press changes that one provider and no other.
import { providerCatalogue } from '../../../generated/providers.js';
import { teFirstRunWords } from '../../strings/te/first-run.js';
import { teSubscriptionWords } from '../../strings/te/subscriptions.js';
import { brand } from './brand.js';
import type { TESubscriptionSnapshot } from './subscriptions.js';
import { escapeHTML as html } from './tape.js';

/** Whether the provider's sign-in may sit in the Keychain, as its own read disclosure says. */
const keychainSignIn = (id: string) =>
  providerCatalogue.providers.some(provider =>
    provider.id === id && 'readDisclosure' in provider && /Keychain/.test(provider.readDisclosure.en));

type Locale = keyof typeof teFirstRunWords;
type Words = typeof teFirstRunWords[Locale];
type Tool = NonNullable<TESubscriptionSnapshot['subscriptionTools']>[number];

const found = (tool: Tool) => tool.attached || tool.actions.includes('allow') || tool.status !== 'not-found';
export const firstRunFound = (tools: readonly Tool[]) => tools.filter(tool => !tool.id.startsWith('declared:') && !tool.dismissed && found(tool));

function readout(words: Words, locale: Locale, tool: Tool) {
  const text = tool.readout || words.readingYet;
  if (locale === 'en') return text;
  return text.replace(/^Weekly (\d+%) · resets (Mon|Tue|Wed|Thu|Fri|Sat|Sun) (\d{1,2}:\d{2})$/,
    (_, remaining, day: keyof Words['weekdays'], time) => words.weeklyReadout.replace('{remaining}', () => remaining)
      .replace('{day}', () => words.weekdays[day]).replace('{time}', () => time))
    .replace(/^(\d+)h (\d+%) · resets (\d{1,2}:\d{2})$/,
      (_, hours, remaining, time) => words.hoursReadout.replace('{hours}', () => hours).replace('{remaining}', () => remaining)
        .replace('{time}', () => time));
}

const allowed = (tool: Tool) => tool.attached && tool.status === 'reading';

export function firstRunPanel(post: (message: string) => void) {
  let expanded = '';
  const send = (key: string, value: string) => post(JSON.stringify({ action: 'manage', key, value }));
  const fill = (text: string, vars: Record<string, string | number>) =>
    Object.entries(vars).reduce((out, [key, value]) => out.replace('{' + key + '}', () => String(value)), text);
  const link = (label: string, action: string, id: string, primary = false, spoken = label) =>
    `<button type="button" class="${primary ? 'te-sub-primary' : 'te-sub-outline'}" data-first-action="${action}" data-first-id="${html(id)}"${
      spoken === label ? '' : ` aria-label="${html(spoken)}"`}>${html(label)}</button>`;

  function promise(words: Words) {
    const kv = (term: string, text: string) => `<div class="te-first-kv"><i>${term}</i><span>${text}</span></div>`;
    return `<div class="te-first-promise"><h2>${words.promiseTitle}</h2><p class="te-first-lead">${words.promiseLead}</p>
      ${kv(words.reads, words.readsText)}${kv(words.where, words.whereText)}${kv(words.keeps, words.keepsText)}${kv(words.never, words.neverText)}
      <p class="te-first-lead te-first-last">${words.promiseNext}</p></div>`;
  }

  function state(words: Words, tool: Tool) {
    if (allowed(tool)) return tool.plan ? fill(words.allowedPlan, { plan: tool.plan }) : words.allowed;
    if (tool.status === 'waiting') return words.waitingAllow;
    if (tool.status === 'signed-out') return words.signedOut;
    if (tool.status === 'failed') return tool.reason === 'file_unreadable' ? words.needsDisk : words.failed;
    return words.readingNow;
  }

  function action(words: Words, tool: Tool) {
    if (tool.actions.includes('allow')) return link(words.allow, 'allow', tool.id, true, words.allow.replace(' ⏎', '') + ' ' + tool.name);
    if (tool.actions.includes('permissions')) return link(words.openSettings, 'permissions', tool.id);
    if (tool.actions.includes('retry')) return link(words.retry, 'retry', tool.id);
    return '';
  }

  function list(words: Words, locale: Locale, tools: Tool[]) {
    const subscription = teSubscriptionWords[locale];
    const here = firstRunFound(tools);
    const missing = tools.filter(tool => !tool.id.startsWith('declared:') && !found(tool)).map(tool => tool.name);
    const opened = here.find(tool => tool.id === expanded)?.id ?? here.find(tool => tool.actions.includes('allow'))?.id ?? '';
    const heading = `<div class="te-sub-heading"><h2>${here.length === 1 ? words.foundOne : fill(words.foundTitle, { n: here.length })}</h2>
      <small>${fill(words.foundHint, { m: here.filter(allowed).length })}</small></div>`;
    const rows = here.map(tool => {
      const selected = tool.id === opened;
      const location = tool.localLocation || tool.location;
      const keychain = keychainSignIn(tool.tool ?? tool.id) && tool.routes.includes('local') &&
        (!location || Object.values(teFirstRunWords).some(table => location.toLowerCase().includes(table.keychain.toLowerCase())));
      const detail = selected ? `<div class="te-first-detail">
        <p><i>${words.detailReads}</i>${html(keychain ? words.quotaToken : subscription.quotaEndpoint)}</p>
        <p><i>${keychain ? words.keychain : words.detailWhere}</i>${html(keychain ? words.keychainNote : location || subscription.signIn)}</p>
        <p><i>${words.detailKeeps}</i>${html(words.detailStorage)}</p>
        <p><i>${words.detailNever}</i>${html(fill(words.detailLimits, { name: tool.name }))}</p></div>` : '';
      return `<div class="te-intro-row" data-first-row="${html(tool.id)}" data-open="${selected}">
        <button type="button" class="te-sub-summary" data-first-action="open" data-first-id="${html(tool.id)}" aria-expanded="${selected}">
          <span class="te-sub-mark">${brand(tool.tool ?? tool.id, tool.name)}</span><span class="te-sub-name"><b>${html(tool.name)}</b>
          <small>${html(keychain ? words.keychainSource : location)}</small></span></button>
        <span class="te-sub-status te-first-state" data-state="${allowed(tool) ? 'reading' : tool.status}">${html(state(words, tool))}</span>
        <div class="te-sub-row-action">${action(words, tool)}</div></div>${detail}`;
    }).join('');
    const footer = missing.length ? `<div class="te-first-missing"><span>${html(fill(words.notFound, { names: missing.join(words.toolSeparator) }))}</span>
      ${link(words.connectKey, 'connect-key', '')}</div>` : '';
    return heading + (here.length ? rows : `<div class="te-sub-empty"><b>${words.nothing}</b><small>${words.nothingHint}</small></div>`) + footer;
  }

  function ready(words: Words, locale: Locale, tools: Tool[], history: boolean) {
    const here = firstRunFound(tools);
    const done = here.filter(allowed);
    const rest = here.filter(tool => !allowed(tool)).map(tool => tool.name);
    const heading = `<div class="te-sub-heading"><h2>${done.length === 1 ? words.readyOne : fill(words.readyTitle, { n: done.length })}</h2>
      <small>${words.readyHint}</small></div>`;
    const rows = done.map(tool => `<div class="te-first-reading" data-first-row="${html(tool.id)}"><span class="te-sub-mark">${brand(tool.tool ?? tool.id, tool.name)}</span>
      <b>${html([tool.name, tool.plan].filter(Boolean).join(' · '))}</b><span>${html(readout(words, locale, tool))}</span></div>`).join('');
    return heading + rows + (rest.length ? `<p class="te-first-note">${html(fill(words.notConnected, { names: rest.join(words.toolSeparator) }))}</p>` : '') +
      (history && done.length ? `<p class="te-first-note">${words.history}</p>` : '');
  }

  return {
    render(state: TESubscriptionSnapshot, locale: Locale) {
      const words = teFirstRunWords[locale];
      const tools = state.subscriptionTools ?? [];
      const step = state.firstRunStep ?? 1;
      const body = step === 1 ? promise(words) : step === 2 ? list(words, locale, tools) : ready(words, locale, tools, state.firstRunHistory === true);
      return `<div class="te-sub-manage-screen te-first" data-role="te-first-run" data-step="${step}">${body}</div>`;
    },
    activate(button: HTMLButtonElement) {
      const action = button.dataset.firstAction ?? '', id = button.dataset.firstId ?? '';
      if (action === 'open') { expanded = expanded === id ? '' : id; return; }
      if (action === 'connect-key') { post(JSON.stringify({ action: 'firstRunSubscriptions' })); return; }
      // One request names one tool: consent changes only that provider.
      if (action === 'allow' || action === 'permissions' || action === 'retry') send(id, action);
    },
  };
}
