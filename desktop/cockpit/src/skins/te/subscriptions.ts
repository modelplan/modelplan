// SPDX-License-Identifier: MIT
import { nameHTML } from './label.js';
import { teSubscriptionWords } from '../../strings/te/subscriptions.js';
import { brand } from './brand.js';
import { escapeHTML as html } from './tape.js';
import { consentScopesOf } from '../../provider-facts.js';

type Locale = keyof typeof teSubscriptionWords;
const routes = ['local', 'key'] as const;
const confirmations = { history: 'confirmHistory', revoke: 'confirmRevoke', remove: 'confirmRemove',
  'key-consent': 'confirmKeyConsent', 'store-consent': 'confirmStoreConsent', 'store-decline': 'confirmStoreDecline' } as const;
const confirmAction = (action: keyof typeof confirmations) => action === 'revoke' || action === 'remove' ? 'confirm' : 'confirm-' + action;
const actions = ['allow', 'key', 'retry', 'permissions', 'update', 'history', 'revoke', 'remove', 'paths', 'dismiss', 'restore', 'key-consent', 'store-consent', 'store-decline'] as const;
const states = ['reading', 'waiting', 'failed', 'signed-out', 'not-found', 'not-open'] as const;
type Route = typeof routes[number];
type Action = typeof actions[number];
type Tool = {
  id: string; name: string; plan: string; last: string; location: string; attached: boolean;
  localLocation?: string; routeFacts?: string[];
  status: typeof states[number]; routes: Route[]; actions: Action[];
  activeRoute?: Route; reason?: string; reasonLabel?: string; age?: string; metered?: boolean;
  tool?: string; dismissed?: boolean; keyRefused?: boolean;
};
export type TESubscriptionSnapshot = {
  subscriptionTools?: Tool[];
  subscriptionFocus?: string;
  subscriptionPending?: { id: string; action: keyof typeof confirmations };
};

const isDeclared = (tool: Tool) => tool.id.startsWith('declared:');

// A local history whose database path the disclosure names, by the consent scope the tool's descriptor declares.
const historyDatabases = new Map([['zai.local_history', '~/.zcode/cli/db/db.sqlite']]);

function historyDetails(tool: string, details: string) {
  const path = consentScopesOf(tool).map(scope => historyDatabases.get(scope)).find(entry => entry !== undefined);
  return path ? `${details} (${path})` : details;
}

export function validSubscriptions(value: Record<string, unknown>) {
  const bounded = (value: unknown, size: number) => typeof value === 'string' && value.length <= size;
  const oneOf = (value: unknown, allowed: readonly string[]) => typeof value === 'string' && allowed.includes(value);
  const tools = value.subscriptionTools;
  if (tools !== undefined) {
    if (!Array.isArray(tools) || tools.length > 64 || !tools.every(tool => tool && typeof tool === 'object' &&
      bounded(tool.id, 128) && /^[a-z0-9][a-z0-9#_.:-]{0,127}$/.test(tool.id) && bounded(tool.name, 256) && bounded(tool.plan, 256) &&
      (tool.tool === undefined || typeof tool.tool === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(tool.tool)) &&
      (tool.dismissed === undefined || typeof tool.dismissed === 'boolean') &&
      (tool.keyRefused === undefined || typeof tool.keyRefused === 'boolean') &&
      bounded(tool.last, 64) && bounded(tool.location, 512) && oneOf(tool.status, states) && typeof tool.attached === 'boolean' &&
      (tool.localLocation === undefined || bounded(tool.localLocation, 512)) &&
      (tool.routeFacts === undefined || Array.isArray(tool.routeFacts) && tool.routeFacts.length <= 4 && tool.routeFacts.every((fact: unknown) => bounded(fact, 256))) &&
      (tool.activeRoute === undefined || oneOf(tool.activeRoute, routes)) &&
      (tool.reason === undefined || bounded(tool.reason, 64)) && (tool.reasonLabel === undefined || bounded(tool.reasonLabel, 180)) &&
      (tool.age === undefined || bounded(tool.age, 64)) && (tool.metered === undefined || typeof tool.metered === 'boolean') &&
      Array.isArray(tool.routes) && tool.routes.length <= routes.length && tool.routes.every((route: unknown) => oneOf(route, routes)) &&
      Array.isArray(tool.actions) && tool.actions.length <= actions.length && tool.actions.every((action: unknown) => oneOf(action, actions)) &&
      (!isDeclared(tool) || /^declared:[a-f0-9]{64}$/.test(tool.id) && tool.tool === undefined &&
        tool.attached && tool.routes.length === 0 && tool.actions.length === 0))) return false;
    if (new Set(tools.map(tool => tool.id)).size !== tools.length) return false;
  }
  if (value.subscriptionFocus !== undefined && !bounded(value.subscriptionFocus, 128)) return false;
  const pending = value.subscriptionPending;
  return pending === undefined || !!pending && typeof pending === 'object' &&
    'id' in pending && bounded(pending.id, 128) && 'action' in pending && oneOf(pending.action, Object.keys(confirmations));
}

export function subscriptionPanel(post: (message: string) => void) {
  let adding = false, selecting = '', route: Route = 'local', expanded = '', seenFocus = '';
  let tools: Tool[] = [], pending: TESubscriptionSnapshot['subscriptionPending'];
  const button = (name: string, action: string, id = '', style = 'te-sub-primary', spokenName = name) =>
    `<button type="button" class="${style}" data-sub-action="${action}" data-sub-id="${html(id)}"${spokenName === name ? '' :
      ` aria-label="${html(spokenName)}"`}>${html(name)}</button>`;
  const send = (key: string, value: string) => post(JSON.stringify({ action: 'manage', key, value }));

  // D24 prototype subs25 / list25 / add25. Account facts and mutations stay at the native boundary.
  function render(state: TESubscriptionSnapshot, locale: Locale) {
    const words = teSubscriptionWords[locale];
    tools = state.subscriptionTools ?? [];
    pending = state.subscriptionPending;
    if (state.subscriptionFocus && state.subscriptionFocus !== seenFocus) {
      expanded = state.subscriptionFocus;
      seenFocus = expanded;
    }
    const tool = tools.find(entry => entry.id === selecting);
    const attached = tools.filter(entry => entry.attached && !entry.dismissed);
    const dismissed = tools.filter(entry => entry.dismissed);
    const available = tools.filter(entry => !entry.dismissed && !isDeclared(entry));
    const routeName = (route: Route) => route === 'key' ? words.keyName : words.localName;
    const routeDetails = (tool: Tool, mode: Route | undefined) =>
      mode === 'key' ? words.secure : tool.location || words.signIn;
    const heading = (title: string, tip: string) => `<div class="te-sub-heading"><h2>${html(title)}</h2><small>${html(tip)}</small></div>`;
    const definition = (term: string, value: string) => `<div><dt>${term}</dt><dd>${html(value)}</dd></div>`;
    const failure = (tool: Tool) => {
      if (tool.reason === 'file_unreadable') return words.fileUnreadable;
      if (['network', 'rpc_error', 'http_5xx', 'timeout'].includes(tool.reason ?? '')) return words.network;
      if (['schema_changed', 'parse_error', 'update_required'].includes(tool.reason ?? '')) return words.changed;
      return tool.reasonLabel || words.failed;
    };
    // D943: "?" asks for something. After a failure the user can do nothing about, a subscription that was read before has none.
    const nothingToDo = (tool: Tool) => tool.status === 'failed' && !!tool.last && [words.network, words.changed].some(text => text === failure(tool));
    const actionFor = (tool: Tool) => {
      if (tool.status === 'signed-out') return tool.actions.includes('retry') ? 'retry' : undefined;
      if (tool.reason === 'saved_key_refused') return tool.actions.includes('key') ? 'key' : undefined;
      if (tool.status === 'failed') return tool.actions.find(action => action === 'retry' || action === 'permissions' || action === 'update');
      if (tool.status === 'reading' || tool.status === 'not-open') return undefined;
      return tool.actions.find(action => action === 'allow' || action === 'key');
    };
    const empty = (message: string, tip = '') => `<div class="te-sub-empty"><b>${message}</b><small>${tip}</small></div>`;
    const choice = tool && adding ? heading(words.connect.replace('{name}', () => tool.name), words.chooseRoute) + `
      <div class="te-sub-route">${tool.routes.map(mode => `<button type="button" class="${mode === route ? 'te-sub-primary' : 'te-sub-outline'}"
        data-sub-action="route" data-sub-id="${mode}" aria-pressed="${mode === route}">${words[mode]}</button>`).join('')}</div>
      <div class="te-sub-disclosure"><dl>
      ${route === 'local' ? definition(words.from, tool.localLocation || routeDetails(tool, route)) + definition(words.found, words.localDetected) :
        definition(words.stored, routeDetails(tool, route))}
      ${definition(words.reads, words.quotaEndpoint)}${definition(words.never, words.limits)}</dl>
      <div class="te-sub-disclosure-actions">${route === 'key' && tool.actions.includes('key') ? button(words.enterKey + ' ⏎', 'submit', tool.id) :
        route === 'local' && tool.actions.includes('allow') ? button(words.allowRead + ' ⏎', 'submit', tool.id) : ''}</div></div>` : '';
    const add = heading(words.addTitle, words.pickOne) + `<div class="te-sub-grid">${available.map(tool =>
      `<button type="button" data-sub-action="pick" data-sub-id="${html(tool.id)}" ${tool.attached || !tool.routes.length ? 'disabled' : ''}>
        ${brand(tool.tool ?? tool.id, tool.name)}${nameHTML(tool.name, 'b')}
        <small>${tool.attached ? words.added : tool.routes.map(routeName).join(' / ') || words[tool.status]}</small></button>`).join('')}</div>`;
    const shortActions = { allow: words.shortAllow, permissions: words.shortPermissions, update: words.shortUpdate,
      retry: words.shortRetry, key: words.key };
    const currentRoute = (tool: Tool) => tool.activeRoute ?? tool.routes[0];
    // Listed and hidden rows name a subscription the same way, so two of one tool stay apart.
    const identity = (tool: Tool) => {
      const mode = currentRoute(tool);
      const routeLabel = isDeclared(tool) ? tool.location : mode ? routeName(mode) : words.noRoute;
      return `<span class="te-sub-mark">${brand(tool.tool ?? tool.id, tool.name)}</span><span class="te-sub-name">${nameHTML(tool.name, 'b')}
            ${nameHTML([tool.plan, routeLabel].filter(Boolean).join(' · '), 'small')}</span>`;
    };
    // A hidden row says that it is hidden: the host's status describes its reader, not what the pages show.
    const hiddenRows = dismissed.map(tool => `<div class="te-sub-manage-row"><span class="te-sub-summary">
          ${identity(tool)}</span>
          <span class="te-sub-status" data-state="hidden"><i aria-hidden="true">·</i><span>${words.hidden}</span></span>
          <div class="te-sub-row-action">${button(words.restore, 'restore', tool.id, 'te-sub-outline')}</div></div>`).join('');
    // ADR 0002: with every connected entry hidden, the hidden list is the page, so Restore needs no disclosure or scroll.
    const allHidden = !attached.length && dismissed.some(entry => entry.attached);
    const list = allHidden ? heading(words.allHidden, words.allHiddenHint) + hiddenRows :
      heading((attached.length === 1 ? words.countOne : words.countMany).replace('{n}', String(attached.length)), words.details) +
      (attached.length ? attached.map(tool => {
        const primary = actionFor(tool);
        const replaces = !!tool.keyRefused;
        const selected = expanded === tool.id || pending?.id === tool.id;
        const signIn = tool.status === 'signed-out';
        const declared = isDeclared(tool);
        const status = declared ? (tool.status === 'reading' ? tool.age || tool.last || words.dash : words.noManualReading) :
          tool.status === 'failed' ? failure(tool) : tool.status === 'not-open' ? tool.reasonLabel || words['not-open'] : tool.status === 'signed-out' && tool.reason === 'not_signed_in' ? words.signedOut :
            tool.status !== 'reading' ? words[tool.status] :
            [words.reading, tool.metered ? words.metered : tool.age].filter(Boolean).join(' · ');
        const plate = tool.status === 'reading' ? '' : `<i aria-hidden="true">${tool.status === 'waiting' || tool.status === 'not-open' || nothingToDo(tool) ? '·' : '?'}</i>`;
        const disclosure = selected ? `<div class="te-sub-disclosure" id="te-sub-${html(tool.id)}"><dl>
          ${definition(words.reads, routeDetails(tool, currentRoute(tool)))}${definition(words.keeps, words.storage)}
          ${replaces ? definition(words.keyName, words.keyRefused) : ''}
          ${definition(words.last, tool.last || words.dash)}
          ${(tool.routeFacts ?? []).map(fact => definition(words.reads, fact)).join('')}
          ${pending?.id === tool.id && pending.action === 'history' ? definition(words.historySource,
            historyDetails(tool.tool ?? tool.id, words.historyDetails)) : ''}</dl>
          <div class="te-sub-disclosure-actions">${tool.actions.filter(action => Object.hasOwn(confirmations, action) || action === 'paths' || action === 'dismiss' ||
            (action === 'key' && primary !== 'key')).map(action => {
              if (Object.hasOwn(confirmations, action) && pending?.id === tool.id && pending.action === action) {
                return button(words[confirmations[action as keyof typeof confirmations]], confirmAction(action as keyof typeof confirmations), tool.id, 'te-sub-outline');
              }
              return button(action === 'key' && replaces ? words.replaceKey : words[action], action, tool.id, 'te-sub-outline');
            }).join('')}</div></div>` : '';
        return `<div class="te-sub-manage-row" data-expanded="${selected}">
          <button type="button" class="te-sub-summary" data-sub-action="expand" data-sub-id="${html(tool.id)}"
            aria-expanded="${selected}"${selected ? ` aria-controls="te-sub-${html(tool.id)}"` : ''}>
            ${identity(tool)}
          </button>
          <span class="te-sub-status" data-state="${tool.status}">${plate}<span>${html(status)}
            ${signIn ? `<small>${words.relogin}</small>` : ''}</span></span>
          <div class="te-sub-row-action">${primary ? button(signIn ? words.retryLogin : primary === 'key' && replaces ? words.replaceKey : shortActions[primary],
            primary === 'allow' || primary === 'key' && !replaces ? 'pick' : primary, tool.id, 'te-sub-primary',
            signIn ? words.retryLogin : primary === 'key' && replaces ? words.replaceKey : words[primary]) : ''}</div></div>${disclosure}`;
      }).join('') : empty(words.empty, words.emptyHint)) +
      (dismissed.length ? `<details class="te-sub-disclosure"><summary>${words.dismissed}</summary>
        ${hiddenRows}</details>` : '');
    return {
      add: button(adding ? words.back : words.add, adding ? 'back' : 'add', '', 'te-key'),
      body: `<div class="te-sub-frame" aria-hidden="true"></div><div class="te-sub-manage-screen" data-role="te-sub-manager">${adding ? choice || add : list}</div>
        <p class="te-sub-panel-note">${words.footer}</p>`,
    };
  }

  return {
    render,
    // D24 act25: selecting a row toggles its disclosure, and the header key returns Add to the list.
    activate(button: HTMLButtonElement) {
      const action = button.dataset.subAction ?? '', id = button.dataset.subId ?? '';
      const tool = tools.find(entry => entry.id === id);
      switch (action) {
      case 'add': adding = true; selecting = ''; return;
      case 'back': adding = false; selecting = ''; return;
      case 'pick':
        if (tool && tool.routes.length) { adding = true; selecting = tool.id; route = tool.routes.includes('local') ? 'local' : 'key'; }
        return;
      case 'expand': if (tool) expanded = expanded === id ? '' : id; return;
      case 'route':
        if (tools.find(entry => entry.id === selecting)?.routes.includes(id as Route)) route = id as Route;
        return;
      case 'submit':
        if (tool && selecting === id && tool.actions.includes(route === 'local' ? 'allow' : 'key')) {
          send(id, route === 'local' ? 'allow' : 'key'); selecting = ''; adding = false; expanded = id;
        }
        return;
      case 'confirm':
      case 'confirm-history':
      case 'confirm-key-consent':
      case 'confirm-store-consent':
      case 'confirm-store-decline':
        if (pending?.id === id && action === confirmAction(pending.action)) send(id, action);
        return;
      default: if (tool?.actions.includes(action as Action)) send(id, action);
      }
    },
  };
}
