// SPDX-License-Identifier: MIT
import { nameHTML } from './label.js';
import { teSubscriptionWords } from '../../strings/te/subscriptions.js';
import { brand } from './brand.js';
import { escapeHTML as html } from './tape.js';
import { consentScopesOf } from '../../provider-facts.js';

type Locale = keyof typeof teSubscriptionWords;
const routes = ['local', 'key'] as const;
const confirmations = { history: 'confirmHistory', revoke: 'confirmRevoke',
  'key-consent': 'confirmKeyConsent', 'store-consent': 'confirmStoreConsent', 'store-decline': 'confirmStoreDecline' } as const;
const confirmAction = (action: keyof typeof confirmations) => action === 'revoke' ? 'confirm' : 'confirm-' + action;
const actions = ['allow', 'key', 'retry', 'permissions', 'update', 'history', 'revoke', 'remove', 'paths', 'dismiss', 'restore', 'key-consent', 'store-consent', 'store-decline', 'move', 'alias'] as const;
const states = ['reading', 'stopped', 'waiting', 'failed', 'signed-out', 'not-found', 'not-open'] as const;
/** #2976, first-run page only: what the tool's own quota consent stands at. `default`: read without a decision; `unsure`: maybe; `none`: no path. */
const quotaConsents = ['ask', 'allowed', 'default', 'unsure', 'none'] as const;
const firstRunEngines = ['ready', 'looking', 'failed', 'stopped'] as const;
type Route = typeof routes[number];
type Action = typeof actions[number];
type Tool = {
  id: string; name: string; plan: string; last: string; location: string; attached: boolean;
  localLocation?: string; routeFacts?: string[]; quotaConsent?: typeof quotaConsents[number];
  status: typeof states[number]; routes: Route[]; actions: Action[];
  activeRoute?: Route; reason?: string; reasonLabel?: string; notice?: string; held?: boolean; age?: string; metered?: boolean;
  reasonStep?: string; reasonClass?: string;
  tool?: string; dismissed?: boolean; keyRefused?: boolean; keyUnconfirmed?: boolean; detected?: boolean;
  savedInKeychain?: boolean;
  /** #2976, first-run page only: the last press on "Allow reading" for this tool was not saved. */
  notSaved?: boolean;
  permissionNotice?: boolean;
  /** False on a dismissed row whose reading is not paused. */
  hidden?: boolean;
};
export type TESubscriptionSnapshot = {
  subscriptionTools?: Tool[];
  savesInKeychain?: boolean;
  subscriptionFocus?: string;
  /** Which of the host's requests named `subscriptionFocus`: a repeated snapshot keeps it, a new request has a new one. */
  subscriptionFocusRequest?: string;
  /** #2976, first-run page only: why its list is not there. `ready`: it is, also when it is empty. `failed`: the
      engine did not start and nothing was read. `stopped`: it failed after it had started. */
  firstRunEngine?: typeof firstRunEngines[number];
  subscriptionPending?: { id: string; action: keyof typeof confirmations };
  /** The host draws the window chrome (title, Add key, plate and footer): the page is the inside of the black glass only. */
  systemWindowControls?: boolean;
};

const isDeclared = (tool: Tool) => tool.id.startsWith('declared:');

// A local history whose database path the disclosure names, by the consent scope the tool's descriptor declares.
const historyDatabases = new Map([['zai.local_history', '~/.zcode/cli/db/db.sqlite']]);

function historyDetails(tool: string, details: string) {
  const path = consentScopesOf(tool).map(scope => historyDatabases.get(scope)).find(entry => entry !== undefined);
  return path ? `${details} (${path})` : details;
}

/** Why a failed tool could not be read: the host's own sentence, else this page's words for a cause without one. */
export function failureCause(locale: Locale, tool: Tool) {
  return tool.reasonLabel || causeGroup(teSubscriptionWords[locale], tool);
}
function causeGroup(words: typeof teSubscriptionWords[Locale], tool: Tool) {
  if (['network', 'rpc_error', 'http_5xx', 'timeout'].includes(tool.reason ?? '')) return words.network;
  if (['schema_changed', 'parse_error', 'update_required'].includes(tool.reason ?? '')) return words.changed;
  return '';
}

/** An action this page has a meaning for. */
export const knownAction = (action: string) => (actions as readonly string[]).includes(action);

/** `open` takes an action this page does not know, so its row can name it; without it such a snapshot is refused. */
export function validSubscriptions(value: Record<string, unknown>, open = false) {
  const bounded = (value: unknown, size: number) => typeof value === 'string' && value.length <= size;
  const oneOf = (value: unknown, allowed: readonly string[]) => typeof value === 'string' && allowed.includes(value);
  const tools = value.subscriptionTools;
  if (tools !== undefined) {
    if (!Array.isArray(tools) || tools.length > 64 || !tools.every(tool => tool && typeof tool === 'object' &&
      bounded(tool.id, 128) && /^[a-z0-9][a-z0-9#_.:-]{0,127}$/.test(tool.id) && bounded(tool.name, 256) && bounded(tool.plan, 256) &&
      (tool.tool === undefined || typeof tool.tool === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(tool.tool)) &&
      (tool.dismissed === undefined || typeof tool.dismissed === 'boolean') &&
      (tool.hidden === undefined || typeof tool.hidden === 'boolean') &&
      (tool.keyRefused === undefined || typeof tool.keyRefused === 'boolean') &&
      (tool.keyUnconfirmed === undefined || typeof tool.keyUnconfirmed === 'boolean') &&
      (tool.savedInKeychain === undefined || typeof tool.savedInKeychain === 'boolean') &&
      (tool.detected === undefined || typeof tool.detected === 'boolean') &&
      (tool.notSaved === undefined || typeof tool.notSaved === 'boolean') &&
      bounded(tool.last, 64) && bounded(tool.location, 512) && oneOf(tool.status, states) && typeof tool.attached === 'boolean' &&
      (tool.localLocation === undefined || bounded(tool.localLocation, 512)) &&
      (tool.routeFacts === undefined || Array.isArray(tool.routeFacts) && tool.routeFacts.length <= 4 && tool.routeFacts.every((fact: unknown) => bounded(fact, 256))) &&
      (tool.activeRoute === undefined || oneOf(tool.activeRoute, routes)) &&
      (tool.quotaConsent === undefined || oneOf(tool.quotaConsent, quotaConsents)) &&
      (tool.reason === undefined || bounded(tool.reason, 64)) && (tool.reasonLabel === undefined || bounded(tool.reasonLabel, 180)) &&
      (tool.reasonStep === undefined || bounded(tool.reasonStep, 512)) &&
      (tool.reasonClass === undefined || oneOf(tool.reasonClass, ['reading', 'user_must_act', 'nothing_to_do', 'not_applicable'])) &&
      (tool.notice === undefined || bounded(tool.notice, 180)) &&
      (tool.held === undefined || typeof tool.held === 'boolean') &&
      (tool.permissionNotice === undefined || typeof tool.permissionNotice === 'boolean') &&
      (tool.age === undefined || bounded(tool.age, 64)) && (tool.metered === undefined || typeof tool.metered === 'boolean') &&
      Array.isArray(tool.routes) && tool.routes.length <= routes.length && tool.routes.every((route: unknown) => oneOf(route, routes)) &&
      Array.isArray(tool.actions) && tool.actions.length <= actions.length && tool.actions.every((action: unknown) => oneOf(action, actions) ||
        open && typeof action === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(action)) &&
      (!isDeclared(tool) || /^declared:[a-f0-9]{64}$/.test(tool.id) && tool.tool === undefined &&
        tool.attached && tool.routes.length === 0 && tool.actions.length === 0))) return false;
    if (new Set(tools.map(tool => tool.id)).size !== tools.length) return false;
  }
  if (value.firstRunEngine !== undefined && !oneOf(value.firstRunEngine, firstRunEngines)) return false;
  if (value.subscriptionFocus !== undefined && !bounded(value.subscriptionFocus, 128)) return false;
  if (value.savesInKeychain !== undefined && typeof value.savesInKeychain !== 'boolean') return false;
  if (value.subscriptionFocusRequest !== undefined && !bounded(value.subscriptionFocusRequest, 64)) return false;
  const pending = value.subscriptionPending;
  return pending === undefined || !!pending && typeof pending === 'object' &&
    'id' in pending && bounded(pending.id, 128) && 'action' in pending && oneOf(pending.action, Object.keys(confirmations));
}

export function subscriptionPanel(post: (message: string) => void) {
  let adding = false, selecting = '', route: Route = 'local', expanded = '', seenFocus = '';
  let dragging = '';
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
    // A hidden subscription keeps its place in the list (dimmed, checkbox off). Tools that are not connected are listed
    // below; the hidden ones of those move to their own closed list.
    const attached = tools.filter(entry => entry.attached);
    const detected = tools.filter(entry => !entry.attached && !entry.dismissed &&
      (entry.permissionNotice || entry.actions.includes('allow') || entry.detected && entry.actions.includes('key')));
    const dismissed = tools.filter(entry => !entry.attached && entry.dismissed);
    const available = tools.filter(entry => !entry.dismissed && !isDeclared(entry));
    const routeName = (route: Route) => route === 'key' ? words.keyName : words.localName;
    const routeDetails = (tool: Tool, mode: Route | undefined, inKeychain = state.savesInKeychain) =>
      mode === 'key' ? (inKeychain ? words.secureKeychain : words.secure) : tool.location || words.signIn;
    const host = state.systemWindowControls === true;
    const heading = (title: string, tip: string) => `<div class="te-sub-heading"><h2>${html(title)}</h2><small>${html(tip)}</small></div>`;
    const definition = (term: string, value: string) => `<div><dt>${term}</dt><dd>${html(value)}</dd></div>`;
    const failure = (tool: Tool) => {
      if ((tool.reasonClass || tool.reasonStep) && tool.reasonLabel) return tool.reasonLabel;
      if (tool.reason === 'file_unreadable') return words.fileUnreadable;
      return causeGroup(words, tool) || tool.reasonLabel || words.failed;
    };
    // D943: "?" asks for something. After a failure the user can do nothing about, a subscription that was read before has none.
    const nothingToDo = (tool: Tool) => tool.status === 'failed' && !!tool.last &&
      (tool.reasonClass ? tool.reasonClass === 'nothing_to_do' && !tool.actions.includes('update') :
        [words.network, words.changed].some(text => text === failure(tool)));
    const actionFor = (tool: Tool) => {
      if (tool.status === 'signed-out') return tool.actions.includes('retry') ? 'retry' : undefined;
      if (tool.reason === 'saved_key_refused' || tool.reason === 'key_save_unconfirmed') return tool.actions.includes('key') ? 'key' : undefined;
      if (tool.reason === 'saved_key_waits') return tool.actions.includes('key-consent') ? 'key-consent' : undefined;
      if (tool.status === 'failed') {
        const offered = tool.reasonClass === 'not_applicable' && tool.reason !== 'never_read'
          ? tool.actions.filter(action => action !== 'retry') : tool.actions;
        return offered.find(action => action === 'retry' || action === 'permissions' || action === 'update');
      }
      if (tool.status === 'reading' || tool.status === 'not-open') return undefined;
      return tool.actions.find(action => action === 'allow' || action === 'key');
    };
    // #2986, #4292: a saved key that needs a decision goes straight to its own sheet, not through Add.
    const savedKeyAction = (tool: Tool) => tool.keyUnconfirmed ? words.removeKeys : tool.keyRefused ? words.replaceKey : '';
    const stateWord = (tool: Tool) => tool.status === 'signed-out' && tool.reason === 'not_signed_in' ? words.signedOut : words[tool.status];
    const permission = (tool: Tool) => tool.permissionNotice && tool.notice
      ? `<small role="status">${html(tool.notice)}</small>` : '';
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
      retry: words.shortRetry, key: words.key, 'key-consent': words['key-consent'] };
    // The opened row, shared by connected and found rows.
    const opened = (tool: Tool, currentRoute: Route | undefined, primary: Action | undefined) => `<div class="te-sub-disclosure" id="te-sub-${html(tool.id)}">
      ${!tool.dismissed && tool.status !== 'signed-out' && tool.reasonStep ? `<p class="te-sub-step">${html(tool.reasonStep)}</p>` : ''}<dl>
      ${definition(words.reads, routeDetails(tool, currentRoute, tool.savedInKeychain))}${definition(words.keeps, words.storage)}
      ${tool.keyUnconfirmed ? definition(words.keyName, words.keyUnconfirmed) : tool.keyRefused ? definition(words.keyName, words.keyRefused) : ''}
      ${definition(words.last, tool.last || words.dash)}
      ${(tool.routeFacts ?? []).map(fact => definition(words.reads, fact)).join('')}
      ${pending?.id === tool.id && pending.action === 'history' ? definition(words.historySource,
        historyDetails(tool.tool ?? tool.id, words.historyDetails)) : ''}</dl>
      <div class="te-sub-disclosure-actions">${tool.actions.filter(action => Object.hasOwn(confirmations, action) && (primary !== action || pending?.id === tool.id) || action === 'remove' || action === 'paths' || action === 'dismiss' || action === 'alias' ||
        ((action === 'key' || action === 'permissions' || action === 'update') && primary !== action)).map(action => {
          if (Object.hasOwn(confirmations, action) && pending?.id === tool.id && pending.action === action) {
            return button(words[confirmations[action as keyof typeof confirmations]], confirmAction(action as keyof typeof confirmations), tool.id, 'te-sub-outline');
          }
          return button(action === 'key' && savedKeyAction(tool) || words[action], action, tool.id, 'te-sub-outline');
        }).join('')}</div></div>`;
    // A row of a tool that is not connected names the route in short words; the Add step shows the full reading location.
    const foundName = (tool: Tool) => `<span class="te-sub-mark">${brand(tool.tool ?? tool.id, tool.name)}</span><span class="te-sub-name">${nameHTML(tool.name, 'b')}
      ${nameHTML(tool.routes[0] ? routeName(tool.routes[0]) : words.noRoute, 'small')}</span>`;
    // ADR 0002: with every connected entry hidden, the page says so; the rows and their Show keys stay listed.
    const allHidden = !!attached.length && attached.every(entry => entry.dismissed === true && !isDeclared(entry));
    const list = (allHidden ? heading(words.allHidden, words.allHiddenHint) :
      heading((attached.length === 1 ? words.countOne : words.countMany).replace('{n}', String(attached.length)), attached.length ? words.details : '')) +
      (attached.length ? attached.map(tool => {
        const primary = tool.dismissed ? undefined : actionFor(tool);
        // #4291: the opened row asks to confirm this action, so the key that asked does not stand beside the question.
        const asked = pending?.id === tool.id && pending.action === primary;
        const savedKey = savedKeyAction(tool);
        const selected = !tool.held && (expanded === tool.id || pending?.id === tool.id);
        const signIn = tool.status === 'signed-out';
        const signInLine = tool.reasonStep || words.relogin;
        const wrapCause = tool.status === 'failed' && !!tool.reasonLabel || signIn && signInLine !== words.relogin;
        const declared = isDeclared(tool);
        const hidden = tool.dismissed === true && !declared;
        // #3344: only a held press keeps this row. Nothing is known of the tool yet, so it names no state and no route.
        const held = tool.held === true && !hidden;
        const status = held ? '' : hidden ? tool.hidden === false ? words.hiddenOnly : words.hiddenNotRead : declared ? (tool.status === 'reading' ? tool.age || tool.last || words.dash : words.noManualReading) :
          tool.status === 'failed' ? failure(tool) : tool.status === 'not-open' ? tool.reasonLabel || words['not-open'] :
            tool.status !== 'reading' ? signIn && tool.reason !== 'not_signed_in' && (tool.reasonClass || tool.reasonStep) && tool.reasonLabel || stateWord(tool) :
            [words.reading, tool.metered ? words.metered : tool.age].filter(Boolean).join(' · ');
        const plate = held || hidden || tool.status === 'reading' || tool.status === 'stopped' ? '' : `<i aria-hidden="true">${tool.status === 'waiting' || tool.status === 'not-open' || nothingToDo(tool) ? '·' : '?'}</i>`;
        // A Retry answer shares the state column with the old reading. Keep its time visible.
        const lastRead = !hidden && tool.notice && !tool.permissionNotice && tool.last && tool.status === 'failed'
          ? `<small>${html(words.last)} ${html(tool.last)}</small>` : '';
        const currentRoute = tool.activeRoute ?? tool.routes[0];
        const routeLabel = held ? '' : declared ? tool.location : currentRoute ? routeName(currentRoute) : words.noRoute;
        // Prototype row: grip, display checkbox, brand mark and name on one line.
        const handle = tool.actions.includes('move') ? `<button type="button" class="te-sub-grip" draggable="true" data-sub-move="${html(tool.id)}"
          aria-label="${html(words.move.replace('{name}', () => tool.name))}"></button>` : '<span></span>';
        const toggle = hidden ? 'restore' : 'dismiss';
        const visible = tool.actions.includes(toggle) ? `<button type="button" class="te-sub-check" role="checkbox" aria-checked="${!hidden}"
          data-sub-action="${toggle}" data-sub-id="${html(tool.id)}" aria-label="${html((hidden ? words.showRow : words.hideRow).replace('{name}', () => tool.name))}"></button>` : '<span></span>';
        const identity = `<span class="te-sub-mark">${brand(tool.tool ?? tool.id, tool.name)}</span><span class="te-sub-name">${nameHTML(tool.name, 'b')}
            ${nameHTML([tool.plan, routeLabel].filter(Boolean).join(' · '), 'small')}</span>`;
        // A kept row has nothing to open.
        const summary = held ? `<span class="te-sub-summary">${identity}</span>` : `<button type="button" class="te-sub-summary" data-sub-action="expand" data-sub-id="${html(tool.id)}"
            aria-expanded="${selected}"${selected ? ` aria-controls="te-sub-${html(tool.id)}"` : ''}>${identity}
          </button>`;
        return `<div class="te-sub-manage-row" data-expanded="${selected}" data-hidden="${hidden}" data-sub-row="${html(tool.id)}">
          ${handle}${visible}${summary}
          <span class="te-sub-status" data-state="${tool.status}"${wrapCause ? ' data-wrap-cause' : ''}>${plate}<span>${html(status)}
            ${signIn && !hidden ? `<small>${html(signInLine)}</small>` : ''}${lastRead}${tool.notice && !hidden && !tool.permissionNotice ? `<small role="status">${html(tool.notice)}</small>` : ''}</span></span>
          <div class="te-sub-row-action">${hidden ? button(words.show, 'restore', tool.id, 'te-sub-outline', words.showRow.replace('{name}', () => tool.name)) : primary && !asked ? button(signIn ? words.retryLogin : primary === 'key' && savedKey || shortActions[primary],
            primary === 'allow' || primary === 'key' && !savedKey ? 'pick' : primary, tool.id, 'te-sub-primary',
            signIn ? words.retryLogin : primary === 'key' && savedKey || words[primary]) : ''}</div>${permission(tool)}</div>${selected ? opened(tool, currentRoute, primary) : ''}`;
      }).join('') : detected.length ? '' : empty(words.empty, words.emptyHint)) +
      (detected.length ? heading(words.detected, '') + detected.map(tool => {
        const selected = expanded === tool.id || pending?.id === tool.id;
        return `<div class="te-sub-manage-row" data-expanded="${selected}" data-hidden="false" data-sub-row="${html(tool.id)}"><span></span><span></span>
          <button type="button" class="te-sub-summary" data-sub-action="expand" data-sub-id="${html(tool.id)}"
            aria-expanded="${selected}"${selected ? ` aria-controls="te-sub-${html(tool.id)}"` : ''}>${foundName(tool)}</button>
          <span class="te-sub-status" data-state="${tool.status}">${html(stateWord(tool))}</span>
          <div class="te-sub-row-action">${actionFor(tool) ? button(words.add, 'pick', tool.id, 'te-sub-outline', words.connect.replace('{name}', () => tool.name)) : ''}</div>${permission(tool)}</div>${
          selected ? opened(tool, tool.routes[0], actionFor(tool)) : ''}`;
      }).join('') : '') +
      (dismissed.length ? `<details class="te-sub-disclosure"><summary>${words.dismissed}</summary>
        ${dismissed.map(tool => `<div class="te-sub-manage-row" data-hidden="true" data-sub-row="${html(tool.id)}"><span></span><span></span>
          <span class="te-sub-summary">${foundName(tool)}</span>
          <span class="te-sub-status" data-state="${tool.status}">${html(words.hiddenNotRead)}</span>
          <div class="te-sub-row-action">${button(words.show, 'restore', tool.id, 'te-sub-outline', words.showRow.replace('{name}', () => tool.name))}</div></div>`).join('')}</details>` : '');
    const screen = `<div class="te-sub-manage-screen" data-role="te-sub-manager">${adding ? choice || add : list}</div>`;
    return {
      // With a host-drawn frame the Add key, plate and footer belong to the host; `setAdding` is its way in.
      add: host ? '' : button(adding ? words.back : words.add, adding ? 'back' : 'add', '', 'te-key'),
      body: host ? screen : `<div class="te-sub-frame" aria-hidden="true"></div>${screen}
        <p class="te-sub-panel-note">${words.footer}</p>`,
    };
  }

  function move(id: string, target: string) {
    if (id !== target && [id, target].every(key => tools.some(tool => tool.id === key && tool.actions.includes('move')))) {
      post(JSON.stringify({ action: 'move', key: id, value: target }));
    }
  }

  return {
    render,
    get isAdding() { return adding; },
    /** The host's Add key (and its Back state) while the page draws no header of its own. */
    setAdding(value: boolean) { adding = value; selecting = ''; },
    keyMove(id: string, step: number) {
      const order = tools.filter(tool => tool.attached && tool.actions.includes('move')).map(tool => tool.id);
      const index = order.indexOf(id);
      const target = index < 0 ? undefined : order[index + step];
      if (target) move(id, target);
    },
    startDrag(id: string, transfer: DataTransfer) {
      dragging = id;
      transfer.effectAllowed = 'move';
      transfer.setData('application/x-modelplan-subscription', 'move');
    },
    canDrop() { return dragging !== ''; },
    drop(target: string) { move(dragging, target); dragging = ''; },
    cancelDrag() { dragging = ''; },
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
