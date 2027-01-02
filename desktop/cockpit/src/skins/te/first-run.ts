// SPDX-License-Identifier: MIT
// P2-44: the first-run page. It lists the sign-ins found on this Mac, then asks for consent one tool at a time: nothing is
// read before that tool's own consent, one press changes that one provider, and there is no "allow all". The host draws the
// window body; this page is the inside of the black glass only. The allow key asks for that one tool's consent and names
// no other.
import { generalOpenDeckKey } from '../../../generated/catalogue.js';
import { providerCatalogue } from '../../../generated/providers.js';
import { teCommonWords, teCopy } from '../../strings/te/common.js';
import { teConsentWords } from '../../strings/te/consent.js';
import { teFirstRunWords } from '../../strings/te/first-run.js';
import { teEdgeWords } from '../../strings/te/quota.js';
import { teSubscriptionWords } from '../../strings/te/subscriptions.js';
import { brand } from './brand.js';
import { savedLoginOf } from './overlays/consent.js';
import { noToolHTML } from './overlays/empty.js';
import { failureCause, knownAction, type TESubscriptionSnapshot } from './subscriptions.js';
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

/** The tool waits for its own consent. That is what the host says of it, not whether a grant can be sent right now: while
    another tool's grant is on its way, the row keeps its words and its key is only disabled. */
const waiting = (tool: Tool) => tool.status === 'waiting' && tool.quotaConsent !== 'none';
const askable = (tool: Tool) => waiting(tool) && tool.actions.includes('allow');
// #4291: the engine has yet to check whether an older saved key is there.
/** A key's spoken name: its label without the printed Enter sign. */
const unmarked = (label: string) => label.replace(' ⏎', '');
const savedKeyWaits = (tool: Tool) => waiting(tool) && tool.reason === 'saved_key_waits';
const counted = (tool: Tool) => !savedKeyWaits(tool) && (waiting(tool) || tool.quotaConsent === 'allowed' || tool.status === 'reading');

export function firstRunPanel(post: (message: string) => void) {
  /** The one tool whose consent is open; empty on the list. */
  let asking = '';
  /** The host's request that last opened a tool's consent. Later snapshots repeat it; it opens the consent once. */
  let taken = '';
  let listed: readonly Tool[] = [];
  /** The plugin whose installation the page asks about; Escape answers "Cancel". */
  let confirming = '';
  const plugin = (tool: string, step: string) => post(JSON.stringify({ action: 'firstRunPlugin', key: tool, value: step }));
  const send = (key: string, value: string) => post(JSON.stringify({ action: 'manage', key, value }));
  const fill = (text: string, vars: Record<string, string | number>) =>
    Object.entries(vars).reduce((out, [key, value]) => out.replace('{' + key + '}', () => String(value)), text);
  const link = (label: string, action: string, id: string, primary = false, spoken = label, enabled = true) =>
    `<button type="button" class="${primary ? 'te-sub-primary' : 'te-sub-outline'}"${primary ? ' data-primary' : ''} data-first-action="${action}" data-first-id="${html(id)}"${
      spoken === label ? '' : ` aria-label="${html(spoken)}"`}${enabled ? '' : ' disabled'}>${html(label)}</button>`;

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
    // The first-run host supplies a short source label for a local sign-in. Keep the file
    // disclosure in the consent details, even when the list uses that label.
    const summary = tool.quotaConsent && tool.activeRoute === 'local' && location && !location.includes('/') ? location : shown;
    return { keychain, either, shown, text: keychain ? words.keychainSource : summary };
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
    if (savedKeyWaits(tool) && !tool.notSaved) return teSubscriptionWords[locale].waiting;
    if (waiting(tool)) return tool.notSaved ? words.notSaved : tool.quotaConsent === 'default' ? words.readByDefault : teConsentWords[locale].signInFound;
    if (tool.status === 'waiting') return words.noQuota;
    // The host cannot say whether a read runs right now, so an allowed tool without a reading does not claim one. The name
    // beside it has the plan, which only a reading brings.
    if (tool.status === 'reading') return tool.plan || tool.last ? words.allowed : words.allowedUnread;
    if (tool.status === 'signed-out') return words.signedOut;
    if (tool.status === 'failed') return tool.reason === 'file_unreadable' ? words.needsDisk : failureCause(locale, tool) || words.failed;
    return teSubscriptionWords[locale][tool.status];
  }

  function row(words: Words, locale: Locale, tool: Tool) {
    const name = html([tool.name, tool.plan].filter(Boolean).join(' · '));
    // An action of a newer host draws no key; the row names it, so it does not just look as if nothing can be done.
    const text = [state(words, locale, tool), ...tool.actions.filter(action => !knownAction(action))].join(' · ');
    // The third line names a place that is read: none on a tool without a quota path, or where no place is known.
    const noQuota = tool.status === 'waiting' && !waiting(tool);
    const from = noQuota ? '' : source(words, locale, tool).text;
    const inner = `<span class="te-sub-mark">${brand(tool.tool ?? tool.id, tool.name)}</span>
      <span class="te-first-name"><b>${name}</b><small${tool.status === 'failed' ? ' class="te-first-cause"' : ''}>${html(text)}</small>${from ? `<small>${html(from)}</small>` : ''}</span>`;
    // A waiting row opens that tool's own consent; it grants nothing by itself.
    const open = waiting(tool) ? `<button type="button" class="te-first-open" data-first-action="ask" data-first-id="${html(tool.id)}"${askable(tool) ? '' : ' disabled'}>${inner}</button>` :
      `<div class="te-first-open">${inner}</div>`;
    const repair = waiting(tool) ? '' : tool.actions.includes('permissions') ? link(words.openSettings, 'permissions', tool.id) :
      tool.actions.includes('retry') ? link(words.retry, 'retry', tool.id) :
      tool.actions.includes('update') ? link(words.update, 'update', tool.id) : '';
    return `<div class="te-first-row-page" data-first-row="${html(tool.id)}">${open}${repair}</div>`;
  }

  /** #3761: one line per tool. The host names the line's words and keys; a press asks it for that one step. */
  const offer = (line: NonNullable<TESubscriptionSnapshot['firstRunOffers']>[number]) =>
    `<div class="te-first-offer" data-first-offer="${line.tool}" data-keys="${line.keys.length}"><p>${html(line.text)}</p>${
      line.keys.map(key => link(key.label, 'plugin-' + key.step, line.tool, false, key.spoken ?? key.label, key.enabled)).join('')}</div>`;

  function list(words: Words, locale: Locale, tools: readonly Tool[], offers: NonNullable<TESubscriptionSnapshot['firstRunOffers']>) {
    const here = firstRunFound(tools);
    listed = here;
    if (!here.length) {
      // A found tool the user dismissed is still a found tool.
      if (!tools.some(found)) return noToolHTML(locale, 'data-first-action="connect-key"');
      return `<section class="te-empty-state"><div class="te-empty-intro"><h2>${teEdgeWords[locale].noSubscriptions}</h2></div>
        <div class="te-empty-actions">${link(teCommonWords[locale].subscriptions + ' ⏎', 'connect-key', '', true)}</div></section>`;
    }
    const first = here.find(askable) ?? here.find(waiting);
    const signIns = here.filter(counted);
    const count = signIns.length;
    // A sign-in that is read, or may be read, without a decision: the heading must not promise to ask before reading.
    const read = signIns.some(tool => waiting(tool) && (tool.quotaConsent === 'default' || tool.quotaConsent === 'unsure'));
    // Without a waiting sign-in no question comes any more.
    const heading = !count ? (here.some(savedKeyWaits) ? teSubscriptionWords[locale].waiting : words.emptyUnread) :
      !first ? count === 1 ? words.allowedOne : fill(words.allowedTitle, { n: count }) : count === 1 ? read ? words.foundOneReading : words.foundOne :
      fill(read ? words.foundTitleReading : words.foundTitle, { n: count });
    // The end: no tool waits. With a sign-in to show, the way on is the Deck; without one, the page only closes.
    const openDeck = generalOpenDeckKey(locale);
    const way = first ? link(fill(words.review, { name: first.name }), 'ask', first.id, true, undefined, askable(first)) :
      count ? link(openDeck, 'deck', '', true, unmarked(openDeck)) :
      link(words.done, 'done', '', true, unmarked(words.done));
    const lines = !first && count ? offers : [];
    confirming = lines.find(line => line.keys.some(key => key.step === 'cancel'))?.tool ?? '';
    // The main key stands before the offer lines: beside an offer it shares the heading's row, so the add key stays in the list.
    return `<div class="te-first-list">${here.map(tool => row(words, locale, tool)).join('')}
      <button type="button" class="te-first-add" data-first-action="connect-key">${html(words.addSubscription)}</button></div>
      <div class="te-first-foot"><h2>${heading}</h2>
      ${way}${lines.map(offer).join('')}</div>`;
  }

  function consent(words: Words, locale: Locale, tool: Tool) {
    const subscription = teSubscriptionWords[locale];
    const { keychain, either, shown } = source(words, locale, tool);
    const file = signIn(locale, tool);
    const reads = keychain ? words.quotaToken : either ? words.quotaTokenEither :
      file ? fill(words.signInToken, { file }) : subscription.quotaEndpoint;
    const line = (term: string, text: string) => `<p><i>${term}</i>${html(text)}</p>`;
    return `<div class="te-first-consent" data-first-consent="${html(tool.id)}"><h2>${html(fill(tool.quotaConsent === 'default' ? words.consentTitleReading : words.consentTitle, { name: tool.name }))}</h2>
      <div class="te-first-detail">
      ${line(words.detailReads, reads)}
      ${keychain ? line(words.keychain, words.keychainNote) : shown ? line(words.detailWhere, shown) : ''}
      ${line(words.detailKeeps, words.detailStorage)}</div>
      <div class="te-first-withdraw"><p>${words.withdraw}</p>${link(words.withdrawKey, 'connect-key', '')}</div>
      <div class="te-first-actions">${link(words.allow, 'allow', tool.id, true, unmarked(words.allow) + ' ' + tool.name, askable(tool))}
      ${link(teCopy[locale].notNow + ' Esc', 'back', tool.id)}</div></div>`;
  }

  /** No list yet: the engine still looks, or it failed and the page says so with the one way on. */
  function engineNote(words: Words, engine: NonNullable<TESubscriptionSnapshot['firstRunEngine']>) {
    if (engine === 'looking') return `<p class="te-first-note" role="status">${words.looking}</p>`;
    return `<section class="te-empty-state" data-role="te-first-failed" role="alert"><div class="te-empty-intro"><h2>${words.engineFailed}</h2>
      ${engine === 'failed' ? `<p class="te-muted">${words.nothingRead}</p>` : ''}</div>
      <div class="te-empty-actions">${link(words.tryAgain + ' ⏎', 'engine-retry', '', true, words.tryAgain)}</div></section>`;
  }

  return {
    render(state: TESubscriptionSnapshot, locale: Locale) {
      const words = teFirstRunWords[locale];
      const tools = state.subscriptionTools ?? [];
      const screen = (body: string) => `<div class="te-sub-manage-screen te-first" data-role="te-first-run">${body}</div>`;
      const engine = state.firstRunEngine ?? (tools.length ? 'ready' : 'looking');
      // The tool the page was opened for is taken once the list is in, not before.
      if (engine !== 'ready') { asking = ''; listed = []; confirming = ''; return screen(engineNote(words, engine)); }
      // Asking again for the same tool is a new request, also after "Not now".
      const focus = state.subscriptionFocus ?? '';
      const request = (state.subscriptionFocusRequest ?? '') + ' ' + focus;
      if (focus && request !== taken) { asking = focus; taken = request; }
      const tool = firstRunFound(tools).find(item => item.id === asking && waiting(item));
      // A consent the host no longer asks for is closed, so it cannot come back on a later snapshot.
      if (!tool) asking = '';
      confirming = '';
      const body = tool ? consent(words, locale, tool) : list(words, locale, tools, state.firstRunOffers ?? []);
      return screen(body);
    },
    /** Escape on an open consent does what "Not now" does, and on a plugin's question what "Cancel" does; false when
        neither is open. */
    back() {
      if (!asking && confirming) { plugin(confirming, 'cancel'); confirming = ''; return true; }
      if (!asking) return false;
      asking = '';
      return true;
    },
    activate(button: HTMLButtonElement) {
      const action = button.dataset.firstAction ?? '', id = button.dataset.firstId ?? '';
      if (action === 'connect-key') { post(JSON.stringify({ action: 'firstRunSubscriptions' })); return; }
      if (action === 'done') { post(JSON.stringify({ action: 'close' })); return; }
      if (action === 'deck') { post(JSON.stringify({ action: 'firstRunDeck' })); return; }
      if (action.startsWith('plugin-')) { plugin(id, action.slice('plugin-'.length)); return; }
      if (action === 'engine-retry') { post(JSON.stringify({ action: 'firstRunRetry' })); return; }
      if (action === 'ask') { if (listed.some(tool => tool.id === id && askable(tool))) asking = id; return; }
      if (action === 'back') { asking = ''; return; }
      // Allow is only ever sent from the tool's own open consent, and names that one tool.
      if (action === 'allow') { if (id !== asking) return; asking = ''; send(id, action); return; }
      if (action === 'permissions' || action === 'retry' || action === 'update') send(id, action);
    },
  };
}
