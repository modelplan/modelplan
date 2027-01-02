// SPDX-License-Identifier: MIT
// What the host says of each subscription, for the first-run page and the panel's snapshot check. The page that manages
// subscriptions is native: Settings, Subscriptions.
import { teSubscriptionWords } from '../../strings/te/subscriptions.js';

type Locale = keyof typeof teSubscriptionWords;
const routes = ['local', 'key'] as const;
const confirmations = ['history', 'revoke', 'key-consent', 'store-consent', 'store-decline'] as const;
const actions = ['allow', 'key', 'retry', 'permissions', 'update', 'history', 'revoke', 'remove', 'paths', 'dismiss', 'restore', 'key-consent', 'store-consent', 'store-decline', 'move', 'alias'] as const;
const states = ['reading', 'stopped', 'waiting', 'failed', 'signed-out', 'not-found', 'not-open'] as const;
/** #2976, first-run page only: what the tool's own quota consent stands at. `default`: read without a decision; `unsure`: maybe; `none`: no path. */
const quotaConsents = ['ask', 'allowed', 'default', 'unsure', 'none'] as const;
const firstRunEngines = ['ready', 'looking', 'failed', 'stopped'] as const;
const pluginTools = ['codex', 'claude-code'] as const;
const pluginSteps = ['install', 'confirm', 'cancel'] as const;
/** #3761: one line of the first run's plugin offer, in the host's words. */
type PluginLine = {
  tool: typeof pluginTools[number]; text: string;
  keys: { step: typeof pluginSteps[number]; label: string; spoken?: string; enabled: boolean }[];
};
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
  /** #3761, first-run page only: the plugin offer at the end. */
  firstRunOffers?: PluginLine[];
  subscriptionPending?: { id: string; action: typeof confirmations[number] };
};

const isDeclared = (tool: Tool) => tool.id.startsWith('declared:');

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
  const offers = value.firstRunOffers;
  if (offers !== undefined && (!Array.isArray(offers) || offers.length > pluginTools.length || !offers.every(line => line &&
    oneOf(line.tool, pluginTools) && bounded(line.text, 512) && Array.isArray(line.keys) && line.keys.length <= 2 &&
    line.keys.every((key: Record<string, unknown>) => key && oneOf(key.step, pluginSteps) && bounded(key.label, 128) &&
      (key.spoken === undefined || bounded(key.spoken, 128)) && typeof key.enabled === 'boolean')))) return false;
  if (value.subscriptionFocus !== undefined && !bounded(value.subscriptionFocus, 128)) return false;
  if (value.savesInKeychain !== undefined && typeof value.savesInKeychain !== 'boolean') return false;
  if (value.subscriptionFocusRequest !== undefined && !bounded(value.subscriptionFocusRequest, 64)) return false;
  const pending = value.subscriptionPending;
  return pending === undefined || !!pending && typeof pending === 'object' &&
    'id' in pending && bounded(pending.id, 128) && 'action' in pending && oneOf(pending.action, confirmations);
}
