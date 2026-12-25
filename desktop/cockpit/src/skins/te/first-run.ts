// SPDX-License-Identifier: MIT
// P2-44: the first-run page. It lists the sign-ins found on this Mac, then asks for consent one tool at a time: nothing is
// read before that tool's own consent, one press changes that one provider, and there is no "allow all". The host draws the
// window body; this page is the inside of the black glass only. The allow key sends the same per-tool request the
// Subscriptions window sends.
import { providerCatalogue } from '../../../generated/providers.js';
import { teCommonWords, teCopy } from '../../strings/te/common.js';
import { teConsentWords } from '../../strings/te/consent.js';
import { teFirstRunWords } from '../../strings/te/first-run.js';
import { teEdgeWords } from '../../strings/te/quota.js';
import { teSubscriptionWords } from '../../strings/te/subscriptions.js';
import { brand } from './brand.js';
import { savedLoginOf } from './overlays/consent.js';
import { noToolHTML } from './overlays/empty.js';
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

const waiting = (tool: Tool) => tool.actions.includes('allow');

export function firstRunPanel(post: (message: string) => void) {
  /** The one tool whose consent is open; empty on the list. */
  let asking = '';
  /** The tool the host last opened the page for. A later snapshot repeats it; it opens the consent once. */
  let taken = '';
  let listed: readonly Tool[] = [];
  const send = (key: string, value: string) => post(JSON.stringify({ action: 'manage', key, value }));
  const fill = (text: string, vars: Record<string, string | number>) =>
    Object.entries(vars).reduce((out, [key, value]) => out.replace('{' + key + '}', () => String(value)), text);
  const link = (label: string, action: string, id: string, primary = false, spoken = label) =>
    `<button type="button" class="${primary ? 'te-sub-primary' : 'te-sub-outline'}"${primary ? ' data-primary' : ''} data-first-action="${action}" data-first-id="${html(id)}"${
      spoken === label ? '' : ` aria-label="${html(spoken)}"`}>${html(label)}</button>`;

  /** What the tool's sign-in is read from, as the host names it. */
  function source(words: Words, locale: Locale, tool: Tool) {
    const location = tool.localLocation || tool.location;
    const named = keychainSignIn(tool.tool ?? tool.id) && tool.routes.includes('local') &&
      (!location || Object.values(teFirstRunWords).some(table => location.toLowerCase().includes(table.keychain.toLowerCase())));
    // The host may name the credential file beside the Keychain; then neither is the only source and its words stay.
    const either = named && !!location?.includes('.credentials.json');
    const keychain = named && !either;
    // Where the host names both places for the Claude sign-in, its words stay.
    const shown = either ? location : place(locale, tool);
    return { keychain, either, shown, text: keychain ? words.keychainSource : shown || fill(words.localSettings, { name: tool.name }) };
  }

  /** Where the saved sign-in a quota read takes its token from: the host's own path, else the Deck consent's. A local
      interface (localLocation) takes none. */
  function signIn(locale: Locale, tool: Tool) {
    const login = tool.localLocation ? undefined : savedLoginOf(tool.tool ?? tool.id);
    if (!login) return undefined;
    const name = login.file?.split('/').pop()?.replaceAll('.', '\\.');
    const path = new RegExp(name ? `~?/[^（）()]*?${name}` : '~?/[\\w./-]+').exec(tool.location)?.[0];
    return path ?? (login.word ? teConsentWords[locale][login.word] : login.file);
  }

  /** The place to show: the host's, but where it names no path and the saved sign-in file is known, that file. */
  const place = (locale: Locale, tool: Tool) => {
    const location = tool.localLocation || tool.location;
    return location?.includes('/') ? location : signIn(locale, tool) || location;
  };

  function state(words: Words, locale: Locale, tool: Tool) {
    if (waiting(tool)) return teConsentWords[locale].signInFound;
    if (tool.attached && tool.status === 'reading') return tool.plan ? fill(words.allowedPlan, { plan: tool.plan }) : words.allowed;
    if (tool.status === 'signed-out') return words.signedOut;
    if (tool.status === 'failed') return tool.reason === 'file_unreadable' ? words.needsDisk : words.failed;
    return words.readingNow;
  }

  function row(words: Words, locale: Locale, tool: Tool) {
    const name = html([tool.name, tool.plan].filter(Boolean).join(' · '));
    const inner = `<span class="te-sub-mark">${brand(tool.tool ?? tool.id, tool.name)}</span>
      <span class="te-first-name"><b>${name}</b><small>${html(state(words, locale, tool))}</small><small>${html(source(words, locale, tool).text)}</small></span>`;
    // A waiting row opens that tool's own consent; it grants nothing by itself.
    const open = waiting(tool) ? `<button type="button" class="te-first-open" data-first-action="ask" data-first-id="${html(tool.id)}">${inner}</button>` :
      `<div class="te-first-open">${inner}</div>`;
    const repair = waiting(tool) ? '' : tool.actions.includes('permissions') ? link(words.openSettings, 'permissions', tool.id) :
      tool.actions.includes('retry') ? link(words.retry, 'retry', tool.id) : '';
    return `<div class="te-first-row-page" data-first-row="${html(tool.id)}">${open}${repair}</div>`;
  }

  function list(words: Words, locale: Locale, tools: readonly Tool[]) {
    const here = firstRunFound(tools);
    listed = here;
    if (!here.length) {
      // No claim before the host's list is in. A found tool the user dismissed is still a found tool.
      if (!tools.length) return `<p class="te-first-note">${words.readingNow}</p>`;
      if (!tools.some(found)) return noToolHTML(locale, 'data-first-action="connect-key"');
      return `<section class="te-empty-state"><div class="te-empty-intro"><h2>${teEdgeWords[locale].noSubscriptions}</h2></div>
        <div class="te-empty-actions">${link(teCommonWords[locale].subscriptions + ' ⏎', 'connect-key', '', true)}</div></section>`;
    }
    const first = here.find(waiting);
    return `<div class="te-first-list">${here.map(tool => row(words, locale, tool)).join('')}
      <button type="button" class="te-first-add" data-first-action="connect-key">${html(words.addSubscription)}</button></div>
      <div class="te-first-foot"><h2>${here.length === 1 ? words.foundOne : fill(words.foundTitle, { n: here.length })}</h2>
      <p class="te-muted">${words.privacy}</p>
      ${first ? link(fill(words.review, { name: first.name }), 'ask', first.id, true) : ''}</div>`;
  }

  function consent(words: Words, locale: Locale, tool: Tool) {
    const subscription = teSubscriptionWords[locale];
    const { keychain, either, shown } = source(words, locale, tool);
    const file = signIn(locale, tool);
    const reads = keychain ? words.quotaToken : either ? words.quotaTokenEither :
      file ? fill(words.signInToken, { file }) : subscription.quotaEndpoint;
    const line = (term: string, text: string) => `<p><i>${term}</i>${html(text)}</p>`;
    return `<div class="te-first-consent" data-first-consent="${html(tool.id)}"><h2>${html(fill(words.consentTitle, { name: tool.name }))}</h2>
      <div class="te-first-detail">
      ${line(words.detailReads, reads)}
      ${line(keychain ? words.keychain : words.detailWhere, keychain ? words.keychainNote : shown || subscription.signIn)}
      ${line(words.detailKeeps, words.detailStorage)}
      ${line(words.detailNever, fill(words.detailLimits, { name: tool.name }))}</div>
      <div class="te-first-withdraw"><p>${words.withdraw}</p>${link(words.withdrawKey, 'connect-key', '')}</div>
      <div class="te-first-actions">${link(words.allow, 'allow', tool.id, true, words.allow.replace(' ⏎', '') + ' ' + tool.name)}
      ${link(teCopy[locale].notNow + ' Esc', 'back', tool.id)}</div></div>`;
  }

  return {
    render(state: TESubscriptionSnapshot, locale: Locale) {
      const words = teFirstRunWords[locale];
      const tools = state.subscriptionTools ?? [];
      if (state.subscriptionFocus && state.subscriptionFocus !== taken) asking = taken = state.subscriptionFocus;
      const tool = firstRunFound(tools).find(item => item.id === asking && waiting(item));
      // A consent the host no longer asks for is closed, so it cannot come back on a later snapshot.
      if (!tool) asking = '';
      const body = tool ? consent(words, locale, tool) : list(words, locale, tools);
      return `<div class="te-sub-manage-screen te-first" data-role="te-first-run">${body}</div>`;
    },
    /** Escape on an open consent does what "Not now" does; false when the list is showing. */
    back() {
      if (!asking) return false;
      asking = '';
      return true;
    },
    activate(button: HTMLButtonElement) {
      const action = button.dataset.firstAction ?? '', id = button.dataset.firstId ?? '';
      if (action === 'connect-key') { post(JSON.stringify({ action: 'firstRunSubscriptions' })); return; }
      if (action === 'ask') { if (listed.some(tool => tool.id === id && waiting(tool))) asking = id; return; }
      if (action === 'back') { asking = ''; return; }
      // Allow is only ever sent from the tool's own open consent, and names that one tool.
      if (action === 'allow') { if (id !== asking) return; asking = ''; send(id, action); return; }
      if (action === 'permissions' || action === 'retry') send(id, action);
    },
  };
}
