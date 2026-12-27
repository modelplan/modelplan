// SPDX-License-Identifier: MIT
import { firstRunPanel } from './first-run.js';
import { escapeHTML as html } from './tape.js';
import { subscriptionPanel, validSubscriptions, type TESubscriptionSnapshot } from './subscriptions.js';
import { tePanelWords } from '../../strings/te/panels.js';
import { teSubscriptionWords } from '../../strings/te/subscriptions.js';
import { teTourWords } from '../../strings/te/tour.js';

export type TEPanelKind = 'settings' | 'about' | 'subscriptions' | 'first-run';
type Appearance = 'system' | 'day' | 'night';
type Motion = 'system' | 'on' | 'off';
type Channel = 'stable' | 'beta';
type Snapshot = TESubscriptionSnapshot & {
  version: 1; locale: 'en' | 'zh-CN'; theme: 'day' | 'night'; reduceMotion: boolean;
  appearance: Appearance; motion: Motion; contrast: boolean; channel: Channel; canUpdate: boolean;
  keySounds: boolean; haptics: boolean; selfTest: boolean; appVersion: string; appBuild?: string; systemWindowControls?: boolean;
};
type Setting = 'appearance' | 'motion' | 'contrast' | 'channel' | 'keySounds' | 'haptics' | 'selfTest';
const choices = {
  appearance: ['system', 'day', 'night'], motion: ['system', 'on', 'off'], channel: ['stable', 'beta'],
  contrast: ['false', 'true'], keySounds: ['false', 'true'], haptics: ['false', 'true'], selfTest: ['false', 'true'],
} as const;
const links = ['website', 'source', 'privacy', 'license'] as const;
function snapshot(value: unknown): value is Snapshot {
  if (!value || typeof value !== 'object') return false;
  const state = value as Record<string, unknown>;
  return validSubscriptions(state) && state.version === 1 && (state.locale === 'en' || state.locale === 'zh-CN') &&
    (state.theme === 'day' || state.theme === 'night') &&
    typeof state.appearance === 'string' && (choices.appearance as readonly string[]).includes(state.appearance) &&
    typeof state.motion === 'string' && (choices.motion as readonly string[]).includes(state.motion) &&
    typeof state.channel === 'string' && (choices.channel as readonly string[]).includes(state.channel) &&
    typeof state.appVersion === 'string' && state.appVersion.length <= 64 &&
    (state.systemWindowControls === undefined || typeof state.systemWindowControls === 'boolean') &&
    (state.appBuild === undefined || typeof state.appBuild === 'string' && /^\d+(?:\.\d+){0,2}$/.test(state.appBuild) && state.appBuild.length <= 32) &&
    ['reduceMotion', 'contrast', 'canUpdate', 'keySounds', 'haptics', 'selfTest'].every(key => typeof state[key] === 'boolean');
}

export function mountTEPanel(root: HTMLElement, kind: TEPanelKind, post: (message: string) => void, initialHostChrome = false) {
  root.className = 'te-deck te-panel';
  root.dataset.role = 'te-panel';
  root.dataset.panel = kind;
  let current: Snapshot | null = null;
  const firstRun = kind === 'first-run' ? firstRunPanel(post) : null;
  const subscriptions = kind === 'subscriptions' ? subscriptionPanel(post) : null;
  let fade: Animation | undefined;
  let hostAdding = false;
  const close = () => post(JSON.stringify({ action: 'close' }));
  const render = (state: Snapshot | null) => {
    const words = tePanelWords[state?.locale ?? 'en'];
    const build = state?.appBuild ? words.build.replace('{n}', state.appBuild) : '';
    const version = words.version.replace('{build}', build)
      .replace('{channel}', state?.channel === 'beta' ? words.betaChannel : words.stableChannel)
      .replace('{version}', () => state?.appVersion ?? '');
    const destinations = { website: 'modelplan.ai', source: 'github.com/modelplan/modelplan',
      privacy: words.privacyNote, license: words.licenseNote };
    const row = (key: Setting, labels: readonly string[]) => `<div class="te-panel-row">
      <span id="te-setting-${key}">${words[key]}</span><div class="te-panel-rocker" role="group" aria-labelledby="te-setting-${key}">
      ${choices[key].map((value, index) => `<button type="button" data-setting="${key}" data-choice="${value}"
        aria-pressed="${String(state?.[key]) === value}">${labels[index]}</button>`).join('')}</div></div>`;
    const toggle = (key: Setting) => row(key, [words.off, words.on]);
    const active = document.activeElement;
    const held = active instanceof HTMLButtonElement && root.contains(active) ? active : null;
    const heldHiddenHeader = root.querySelector('details.te-sub-disclosure > summary') === active;
    const focused = held?.dataset;
    const dismissedOpen = root.querySelector<HTMLDetailsElement>('details.te-sub-disclosure')?.open ?? false;
    const scrollTop = root.querySelector<HTMLElement>('.te-sub-manage-screen')?.scrollTop ?? 0;
    document.documentElement.lang = state?.locale ?? 'en';
    root.dataset.finish = state?.theme === 'night' ? 'black' : 'silver';
    root.dataset.contrast = String(!!state?.contrast);
    const hostChrome = subscriptions !== null && (state?.systemWindowControls ?? initialHostChrome);
    root.dataset.chrome = hostChrome ? 'host' : 'page';
    if (hostChrome && subscriptions.isAdding !== hostAdding) {
      hostAdding = subscriptions.isAdding;
      post(JSON.stringify({ action: 'adding', value: String(hostAdding) }));
    }
    root.dataset.reduceMotion = String(!!state?.reduceMotion);
    const subscriptionView = subscriptions?.render(state ?? { systemWindowControls: hostChrome }, state?.locale ?? 'en');
    if (firstRun) {
      root.dataset.chrome = 'host';
      // A host update redraws the whole page. Focus stays on the same key, or the next Enter would go to the primary key,
      // which on a consent allows the read.
      const scrolled = root.querySelector<HTMLElement>('.te-first-list, .te-first-consent')?.scrollTop ?? 0;
      root.innerHTML = state ? firstRun.render(state, state.locale) : '';
      const view = root.querySelector<HTMLElement>('.te-first-list, .te-first-consent');
      if (view) view.scrollTop = scrolled;
      const { firstAction, firstId } = focused ?? {};
      if (held && firstAction) {
        const same = [...root.querySelectorAll<HTMLButtonElement>('button[data-first-action]')]
          .filter(button => button.dataset.firstAction === firstAction && button.dataset.firstId === firstId);
        (same.find(button => button.className === held.className) ?? same[0])?.focus({ preventScroll: true });
      }
      return;
    }
    const title = kind === 'subscriptions' ? teSubscriptionWords[state?.locale ?? 'en'].title : words[kind === 'settings' ? 'settings' : 'about'];
    const closeButton = state?.systemWindowControls ? '' :
      `<button type="button" class="te-key te-panel-close" data-action="close">${words.close}</button>`;
    const header = hostChrome ? '' :
      `<header><h1>${title}</h1>${subscriptionView?.add ?? ''}${closeButton}</header>`;
    root.innerHTML = header +
      (subscriptionView ? subscriptionView.body : !state ? '' : kind === 'settings' ? `<div class="te-panel-rows">
        ${/* #2608: the key sound switch returns when samples ship. */''}${toggle('haptics')}${toggle('selfTest')}
        ${row('motion', [words.system, words.on, words.off])}${row('contrast', [words.standard, words.more])}
        ${row('appearance', [words.system, words.day, words.night])}
        ${state.canUpdate ? row('channel', [words.stable, words.beta]) : ''}
        <div class="te-panel-row"><span>${words.subscriptions}</span><button type="button" class="te-key" data-action="subscriptions">${words.manage}</button></div>
        <div class="te-panel-row"><span>${teTourWords[state.locale].label}</span><button type="button" class="te-key" data-action="replayTour">${teTourWords[state.locale].replay}</button></div></div>` :
        `<div class="te-panel-about"><i class="te-panel-mark" aria-hidden="true"></i>
          <strong>ModelPlan</strong><p>${html(version)}</p><p>${words.info}</p>
          <nav>${links.map(key => `<div><button type="button" class="te-key" data-link="${key}"
            aria-describedby="te-about-${key}">${words[key]}</button><span id="te-about-${key}">${destinations[key]}</span></div>`).join('')}</nav></div>`);
    const dismissed = root.querySelector<HTMLDetailsElement>('details.te-sub-disclosure');
    if (dismissed) dismissed.open = dismissedOpen;
    const screen = root.querySelector<HTMLElement>('.te-sub-manage-screen');
    if (screen) screen.scrollTop = scrollTop;
    const hiddenHeader = dismissed?.querySelector<HTMLElement>('summary');
    if (heldHiddenHeader) hiddenHeader?.focus({ preventScroll: true });
    else if (focused?.subMove) root.querySelector<HTMLButtonElement>(`[data-sub-move="${CSS.escape(focused.subMove)}"]`)?.focus({ preventScroll: true });
    else if (held && focused?.subAction && focused.subId !== undefined) {
      const buttons = [...root.querySelectorAll<HTMLButtonElement>('button[data-sub-action]:enabled')]
        .filter(button => button.dataset.subId === focused.subId);
      const same = buttons.filter(button => button.dataset.subAction === focused.subAction);
      const checkbox = held.classList.contains('te-sub-check') && buttons.find(button => button.classList.contains('te-sub-check'));
      const match = checkbox || same.find(button => button.className === held.className) || same[0];
      if (match) match.focus({ preventScroll: true });
      else {
        const row = buttons.find(button => button.dataset.subAction === 'expand');
        const route = root.querySelector<HTMLButtonElement>('button[data-sub-action=route][aria-pressed=true]');
        const fallback = row ?? route ?? (buttons.some(button => dismissed?.contains(button)) ? hiddenHeader : null);
        fallback?.focus({ preventScroll: true });
        fallback?.scrollIntoView({ block: 'nearest' });
      }
    }
    else if (subscriptions && focused?.action === 'close') root.querySelector<HTMLButtonElement>('button[data-action=close]')?.focus();
    else if (focused?.setting && focused.choice) {
      root.querySelector<HTMLButtonElement>(`[data-setting="${CSS.escape(focused.setting)}"][data-choice="${CSS.escape(focused.choice)}"]`)?.focus();
    }
  };
  render(null);
  let pointerNavigated = false;
  // D24 subs25: primary mouse presses navigate. Native operations still require a button click.
  if (subscriptions) {
    root.addEventListener('keydown', event => {
      if (event.isTrusted && ['Tab', 'Enter', ' ', 'ArrowUp', 'ArrowDown'].includes(event.key)) root.dataset.kbdNav = '';
      if (event.isTrusted && event.repeat && event.key === 'Enter') event.preventDefault();
      const handle = event.target instanceof HTMLElement ? event.target.dataset.subMove : undefined;
      if (!event.isTrusted || !handle || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
      event.preventDefault();
      subscriptions.keyMove(handle, event.key === 'ArrowUp' ? -1 : 1);
    });
    root.addEventListener('dragstart', event => {
      const handle = event.target instanceof HTMLElement ? event.target.dataset.subMove : undefined;
      if (event.isTrusted && handle && event.dataTransfer) subscriptions.startDrag(handle, event.dataTransfer);
    });
    root.addEventListener('dragend', () => subscriptions.cancelDrag());
    root.addEventListener('dragover', event => {
      if (event.isTrusted && subscriptions.canDrop()) event.preventDefault();
    });
    root.addEventListener('drop', event => {
      if (!event.isTrusted || !subscriptions.canDrop()) return;
      event.preventDefault();
      const target = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-sub-row]')?.dataset.subRow : undefined;
      if (target) subscriptions.drop(target);
      else subscriptions.cancelDrag();
    });
    const navigation = new Set(['add', 'back', 'expand', 'pick', 'route']);
    root.addEventListener('pointerdown', event => {
      delete root.dataset.kbdNav;
      if (!event.isTrusted || !event.isPrimary || event.button !== 0) return;
      pointerNavigated = false;
      if (event.pointerType !== 'mouse' || !(event.target instanceof Element) || !current) return;
      const button = event.target.closest('button') ??
        event.target.closest('.te-sub-manage-row')?.querySelector('button.te-sub-summary');
      if (!(button instanceof HTMLButtonElement) || button.disabled || !navigation.has(button.dataset.subAction ?? '')) return;
      event.preventDefault();
      pointerNavigated = true;
      subscriptions.activate(button);
      render(current);
    });
  }
  root.addEventListener('click', event => {
    if (!event.isTrusted) return;
    // Pointer-down can replace the target with another action under the pointer.
    if (pointerNavigated && event.detail !== 0) { pointerNavigated = false; return; }
    const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('button') : null;
    if (!button) return;
    if (button.dataset.action === 'close') { close(); return; }
    if (!current) return;
    if (subscriptions && button.dataset.subAction) {
      subscriptions.activate(button);
      render(current);
      return;
    }
    if (firstRun && button.dataset.firstAction) {
      // The second press of a double-click lands on the consent view that just opened; it must not allow anything.
      if (event.detail > 1) return;
      firstRun.activate(button);
      render(current);
      return;
    }
    const { action, setting, choice, link } = button.dataset;
    if (kind === 'settings' && (action === 'subscriptions' || action === 'replayTour')) post(JSON.stringify({ action }));
    if (kind === 'settings' && setting && choice && Object.hasOwn(choices, setting) &&
      (choices[setting as Setting] as readonly string[]).includes(choice)) post(JSON.stringify({ action: 'set', key: setting, value: choice }));
    if (kind === 'about' && (links as readonly string[]).includes(link ?? '')) post(JSON.stringify({ action: 'link', key: link }));
  });
  document.addEventListener('keydown', event => {
    if (event.isTrusted && (event.key === 'Escape' || (event.metaKey && event.key.toLowerCase() === 'w'))) {
      event.preventDefault();
      // On a consent, Escape goes back to the list; a held Escape does not go on to close the window. Cmd-W closes.
      if (firstRun && event.key === 'Escape') {
        if (event.repeat) return;
        if (firstRun.back()) { render(current); return; }
      }
      close();
    }
    // The first-run keys print ⏎. A held Enter does not repeat, so it cannot open a consent and allow it in one press.
    if (firstRun && current && event.isTrusted && event.key === 'Enter') {
      if (event.repeat) { event.preventDefault(); return; }
      if (event.target instanceof HTMLButtonElement) return;
      const primary = root.querySelector<HTMLButtonElement>('[data-primary][data-first-action]');
      if (!primary) return;
      event.preventDefault();
      firstRun.activate(primary);
      render(current);
    }
  });
  return Object.freeze({
    /** The host's Add key and its Back state, for a subscription window whose chrome the host draws. */
    setAdding(value: boolean) {
      if (!subscriptions || !current) return false;
      subscriptions.setAdding(value);
      render(current);
      return true;
    },
    receive(value: unknown) {
      if (!snapshot(value)) return false;
      const changed = current?.theme !== value.theme && current !== null;
      current = value;
      render(value);
      if (changed) {
        fade?.cancel();
        if (!value.reduceMotion && !matchMedia('(prefers-reduced-motion: reduce)').matches) fade = root.animate([{ opacity: .45 }, { opacity: 1 }], { duration: 300 });
      }
      return true;
    },
  });
}
