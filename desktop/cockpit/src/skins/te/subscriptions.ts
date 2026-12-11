// SPDX-License-Identifier: MIT
import { teSubscriptionWords } from '../../strings/te.js';
import { escapeHTML as html } from './tape.js';

type Locale = keyof typeof teSubscriptionWords;
const routes = ['local', 'key'] as const;
const actions = ['allow', 'key', 'retry', 'permissions', 'update', 'revoke', 'remove'] as const;
const states = ['reading', 'waiting', 'failed', 'signed-out', 'not-found'] as const;
type Route = typeof routes[number];
type Action = typeof actions[number];
type Tool = {
  id: string; name: string; plan: string; last: string; location: string; attached: boolean;
  status: typeof states[number]; routes: Route[]; actions: Action[];
};
export type TESubscriptionSnapshot = {
  subscriptionTools?: Tool[];
  subscriptionFocus?: string;
  subscriptionPending?: { id: string; action: 'remove' | 'revoke' };
};

export function validSubscriptions(value: Record<string, unknown>) {
  const bounded = (value: unknown, size: number) => typeof value === 'string' && value.length <= size;
  const oneOf = (value: unknown, allowed: readonly string[]) => typeof value === 'string' && allowed.includes(value);
  const tools = value.subscriptionTools;
  if (tools !== undefined) {
    if (!Array.isArray(tools) || tools.length > 32 || !tools.every(tool => tool && typeof tool === 'object' &&
      bounded(tool.id, 64) && /^[a-z][a-z0-9-]{0,63}$/.test(tool.id) && bounded(tool.name, 128) && bounded(tool.plan, 128) &&
      bounded(tool.last, 64) && bounded(tool.location, 512) && oneOf(tool.status, states) && typeof tool.attached === 'boolean' &&
      Array.isArray(tool.routes) && tool.routes.length <= routes.length && tool.routes.every((route: unknown) => oneOf(route, routes)) &&
      Array.isArray(tool.actions) && tool.actions.length <= actions.length && tool.actions.every((action: unknown) => oneOf(action, actions)))) return false;
    if (new Set(tools.map(tool => tool.id)).size !== tools.length) return false;
  }
  if (value.subscriptionFocus !== undefined && !bounded(value.subscriptionFocus, 64)) return false;
  const pending = value.subscriptionPending;
  return pending === undefined || !!pending && typeof pending === 'object' &&
    'id' in pending && bounded(pending.id, 64) && 'action' in pending && oneOf(pending.action, ['revoke', 'remove']);
}

export function subscriptionPanel(post: (message: string) => void) {
  let adding = false, selecting = '', route: Route = 'local', expanded = '', seenFocus = '';
  let tools: Tool[] = [], pending: TESubscriptionSnapshot['subscriptionPending'];
  const button = (name: string, action: string, id = '', active = false) =>
    `<button type="button" class="te-key" data-sub-action="${action}" data-sub-id="${html(id)}" aria-pressed="${active}">${html(name)}</button>`;
  const send = (key: string, value: string) => post(JSON.stringify({action:'manage',key,value}));

  function render(state: TESubscriptionSnapshot, locale: Locale) {
    const words = teSubscriptionWords[locale];
    tools = state.subscriptionTools ?? [];
    pending = state.subscriptionPending;
    if (state.subscriptionFocus && state.subscriptionFocus !== seenFocus) {
      expanded = state.subscriptionFocus;
      seenFocus = expanded;
    }
    const tool = tools.find(entry => entry.id === selecting);
    const attached = tools.filter(entry => entry.attached);
    const available = tools.filter(entry => !entry.attached);
    const choice = tool && adding ? `<h2>${html(tool.name)}</h2>
      <div class="te-sub-route">${tool.routes.map(mode => button(words[mode], 'route', mode, mode === route)).join('')}</div>
      <p>${html(route === 'key' ? words.secure : tool.location || words.signIn)}</p>
      <p>${words.disclosure}</p><p>${words.storage}</p>
      ${route === 'key' && tool.actions.includes('key') ? button(words.enterKey, 'submit', tool.id) :
        route === 'local' && tool.actions.includes('allow') ? button(words.allowRead, 'submit', tool.id) : ''}
      ${button(words.back, 'back')}` : '';
    const list = (adding ? `<h2>${words.add}</h2>` : '') + (adding ?
      (available.length ? available.map(tool => `<div class="te-sub-manage-row">
        ${button(tool.name, 'pick', tool.id)}<small>${tool.routes.map(route=>words[route]).join(' · ')}</small></div>`).join('') : `<p>${words.empty}</p>`) + button(words.back,'back') :
      (attached.length ? attached.map(tool => {
        const primary = tool.actions.find(action => !['revoke', 'remove'].includes(action));
        return `<div class="te-sub-manage-row">
          ${button(tool.name, 'expand', tool.id, expanded === tool.id)}<small>${html([tool.plan, words[tool.status]].filter(Boolean).join(' · '))}</small>
          ${primary ? button(words[primary], primary === 'allow' || primary === 'key' ? 'pick' : primary, tool.id) : ''}</div>
          ${expanded === tool.id || pending?.id === tool.id ? `<div class="te-sub-disclosure">
            <p>${html(tool.location || words.signIn)}</p><p>${words.storage}</p>${tool.last ? `<p>${html(tool.last)}</p>` : ''}
            ${tool.actions.filter(action => action === 'revoke' || action === 'remove').map(action =>
              pending?.id === tool.id && pending.action === action ? button(words[action === 'revoke' ? 'confirmRevoke' : 'confirmRemove'], 'confirm', tool.id) :
                button(words[action], action, tool.id)).join('')}</div>` : ''}`;
      }).join('') : `<p>${words.empty}</p>`));
    return {
      add: adding ? '' : button(words.add, 'add'),
      body: `<div class="te-sub-manage-screen" data-role="te-sub-manager">${choice || list}</div><p class="te-sub-panel-note">${words.footer}</p>`,
    };
  }

  return {
    render,
    click(button: HTMLButtonElement) {
      const action = button.dataset.subAction ?? '', id = button.dataset.subId ?? '';
      const tool = tools.find(entry => entry.id === id);
      switch (action) {
      case 'add': adding = true; selecting = ''; return;
      case 'back': if (selecting) selecting = ''; else adding = false; return;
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
      case 'confirm': if (pending?.id === id) send(id, 'confirm'); return;
      default: if (tool?.actions.includes(action as Action)) send(id, action);
      }
    },
  };
}
