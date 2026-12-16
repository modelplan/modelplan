// SPDX-License-Identifier: MIT
import { escapeHTML as html } from './tape.js';
import { firstRunPanel } from './first-run.js';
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

export function mountTEPanel(root: HTMLElement, kind: TEPanelKind, post: (message: string) => void) {
  root.className = 'te-deck te-panel';
  root.dataset.role = 'te-panel';
  root.dataset.panel = kind;
  let current: Snapshot | null = null;
  const subscriptions = kind === 'subscriptions' ? subscriptionPanel(post) : null;
  const firstRun = kind === 'first-run' ? firstRunPanel(post) : null;
  let fade: Animation | undefined;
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
    const focused = document.activeElement instanceof HTMLButtonElement ? document.activeElement.dataset : null;
    const dismissedOpen = root.querySelector<HTMLDetailsElement>('details.te-sub-disclosure')?.open ?? false;
    const scrollTop = root.querySelector<HTMLElement>('.te-sub-manage-screen')?.scrollTop ?? 0;
    document.documentElement.lang = state?.locale ?? 'en';
    root.dataset.finish = state?.theme === 'night' ? 'black' : 'silver';
    root.dataset.contrast = String(!!state?.contrast);
    // A host that draws the window chrome (system controls, later the native TE frame) gets the glass only.
    root.dataset.chrome = kind === 'first-run' || (kind === 'subscriptions' && state?.systemWindowControls) ? 'host' : 'page';
    root.dataset.reduceMotion = String(!!state?.reduceMotion);
    const subscriptionView = subscriptions?.render(state ?? {}, state?.locale ?? 'en') ??
      (firstRun ? { add: '', body: firstRun.render(state ?? {}, state?.locale ?? 'en') } : undefined);
    const title = kind === 'subscriptions' ? teSubscriptionWords[state?.locale ?? 'en'].title : kind === 'first-run' ? '' : words[kind];
    const closeButton = state?.systemWindowControls ? '' :
      `<button type="button" class="te-key te-panel-close" data-action="close">${words.close}</button>`;
    const header = kind === 'first-run' || (kind === 'subscriptions' && state?.systemWindowControls) ? '' :
      `<header><h1>${title}</h1>${subscriptionView?.add ?? ''}${closeButton}</header>`;
    root.innerHTML = header +
      (subscriptionView ? subscriptionView.body : !state ? '' : kind === 'settings' ? `<div class="te-panel-rows">
        ${toggle('keySounds')}${toggle('haptics')}${toggle('selfTest')}
        ${row('motion', [words.system, words.on, words.off])}${row('contrast', [words.standard, words.more])}
        ${row('appearance', [words.system, words.day, words.night])}
        ${state.canUpdate ? row('channel', [words.stable, words.beta]) : ''}
        <div class="te-panel-row"><span>${words.subscriptions}</span><button type="button" class="te-key" data-action="subscriptions">${words.manage}</button></div>
        <div class="te-panel-row"><span>${teTourWords[state.locale].steps[0][0]}</span><button type="button" class="te-key" data-action="replayTour">${teTourWords[state.locale].replay}</button></div></div>` :
        `<div class="te-panel-about"><i class="te-panel-mark" aria-hidden="true"></i>
          <strong>ModelPlan</strong><p>${html(version)}</p><p>${words.info}</p>
          <nav>${links.map(key => `<div><button type="button" class="te-key" data-link="${key}"
            aria-describedby="te-about-${key}">${words[key]}</button><span id="te-about-${key}">${destinations[key]}</span></div>`).join('')}</nav></div>`);
    const dismissed = root.querySelector<HTMLDetailsElement>('details.te-sub-disclosure');
    if (dismissed) dismissed.open = dismissedOpen;
    const screen = root.querySelector<HTMLElement>('.te-sub-manage-screen');
    if (screen) screen.scrollTop = scrollTop;
    if (focused?.subMove) root.querySelector<HTMLButtonElement>(`[data-sub-move="${CSS.escape(focused.subMove)}"]`)?.focus({ preventScroll: true });
    else if (focused?.setting && focused.choice) {
      root.querySelector<HTMLButtonElement>(`[data-setting="${CSS.escape(focused.setting)}"][data-choice="${CSS.escape(focused.choice)}"]`)?.focus();
    }
  };
  render(null);
  let pointerNavigated = false;
  // D24 subs25: primary mouse presses navigate. Native operations still require a button click.
  if (subscriptions) {
    root.addEventListener('keydown', event => {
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
      event.preventDefault(); close();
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
