// SPDX-License-Identifier: MIT
import { escapeHTML as html } from './tape.js';

export type TEPanelKind = 'settings' | 'about';
type Appearance = 'system' | 'day' | 'night';
type Motion = 'system' | 'on' | 'off';
type Channel = 'stable' | 'beta';
type Snapshot = {
  version: 1; locale: 'en' | 'zh-CN'; theme: 'day' | 'night'; reduceMotion: boolean;
  appearance: Appearance; motion: Motion; contrast: boolean; channel: Channel; canUpdate: boolean;
  keySounds: boolean; haptics: boolean; selfTest: boolean; appVersion: string;
};
type Setting = 'appearance' | 'motion' | 'contrast' | 'channel' | 'keySounds' | 'haptics' | 'selfTest';
const choices = {
  appearance: ['system', 'day', 'night'], motion: ['system', 'on', 'off'], channel: ['stable', 'beta'],
  contrast: ['false', 'true'], keySounds: ['false', 'true'], haptics: ['false', 'true'], selfTest: ['false', 'true'],
} as const;
const links = ['website', 'source', 'privacy', 'license'] as const;
const copy = {
  en: {
    settings: 'Settings', about: 'About ModelPlan', close: 'Close', subscriptions: 'Subscriptions', manage: 'Manage…',
    keySounds: 'Key sounds', haptics: 'Haptics', selfTest: 'Launch self-test', motion: 'Reduce motion', contrast: 'Contrast',
    appearance: 'Appearance', channel: 'Update channel', off: 'Off', on: 'On', system: 'Follow system',
    day: 'Silver · day', night: 'Black · night', standard: 'Standard', more: 'Enhanced', stable: 'Stable', beta: 'Beta',
    info: 'Local quota and usage for your AI subscriptions',
    website: 'Website', source: 'Source', privacy: 'Privacy', license: 'License',
  },
  'zh-CN': {
    settings: '设置', about: '关于 ModelPlan', close: '关闭', subscriptions: '订阅', manage: '管理…',
    keySounds: '按键声音', haptics: '触感', selfTest: '启动自检', motion: '减少动态', contrast: '对比度',
    appearance: '外观', channel: '更新通道', off: '关', on: '开', system: '跟随系统',
    day: '银 · 日', night: '黑 · 夜', standard: '标准', more: '增强', stable: '正式', beta: '测试',
    info: '查看 AI 订阅的本机额度和用量',
    website: '网站', source: '源码', privacy: '隐私', license: '许可',
  },
} as const;

function snapshot(value: unknown): value is Snapshot {
  if (!value || typeof value !== 'object') return false;
  const state = value as Record<string, unknown>;
  return state.version === 1 && (state.locale === 'en' || state.locale === 'zh-CN') &&
    (state.theme === 'day' || state.theme === 'night') &&
    typeof state.appearance === 'string' && (choices.appearance as readonly string[]).includes(state.appearance) &&
    typeof state.motion === 'string' && (choices.motion as readonly string[]).includes(state.motion) &&
    typeof state.channel === 'string' && (choices.channel as readonly string[]).includes(state.channel) &&
    typeof state.appVersion === 'string' && state.appVersion.length <= 64 &&
    ['reduceMotion', 'contrast', 'canUpdate', 'keySounds', 'haptics', 'selfTest'].every(key => typeof state[key] === 'boolean');
}

export function mountTEPanel(root: HTMLElement, kind: TEPanelKind, post: (message: string) => void) {
  root.className = 'te-deck te-panel';
  root.dataset.role = 'te-panel';
  root.dataset.panel = kind;
  let current: Snapshot | null = null;
  let fade: Animation | undefined;
  const close = () => post(JSON.stringify({ action: 'close' }));
  const render = (state: Snapshot | null) => {
    const words = copy[state?.locale ?? 'en'];
    const row = (key: Setting, labels: readonly string[]) => `<div class="te-panel-row">
      <span id="te-setting-${key}">${words[key]}</span><div class="te-panel-rocker" role="group" aria-labelledby="te-setting-${key}">
      ${choices[key].map((value, index) => `<button type="button" data-setting="${key}" data-choice="${value}"
        aria-pressed="${String(state?.[key]) === value}">${labels[index]}</button>`).join('')}</div></div>`;
    const toggle = (key: Setting) => row(key, [words.off, words.on]);
    const focused = document.activeElement instanceof HTMLButtonElement ? document.activeElement.dataset : null;
    document.documentElement.lang = state?.locale ?? 'en';
    root.dataset.finish = state?.theme === 'night' ? 'black' : 'silver';
    root.dataset.contrast = String(!!state?.contrast);
    root.dataset.reduceMotion = String(!!state?.reduceMotion);
    root.innerHTML = `<header><h1>${words[kind]}</h1><button type="button" class="te-key te-panel-close" data-action="close">${words.close}</button></header>` +
      (!state ? '' : kind === 'settings' ? `<div class="te-panel-rows">
        ${toggle('keySounds')}${toggle('haptics')}${toggle('selfTest')}
        ${row('motion', [words.system, words.on, words.off])}${row('contrast', [words.standard, words.more])}
        ${row('appearance', [words.system, words.day, words.night])}
        ${state.canUpdate ? row('channel', [words.stable, words.beta]) : ''}
        <div class="te-panel-row"><span>${words.subscriptions}</span><button type="button" class="te-key" data-action="subscriptions">${words.manage}</button></div></div>` :
        `<div class="te-panel-about"><i class="te-panel-mark" aria-hidden="true"></i>
          <strong>ModelPlan</strong><p>${html(state.appVersion)} · ${words[state.channel]}</p><p>${words.info}</p>
          <nav>${links.map(key => `<button type="button" class="te-key" data-link="${key}">${words[key]}</button>`).join('')}</nav></div>`);
    if (focused?.setting && focused.choice) {
      root.querySelector<HTMLButtonElement>(`[data-setting="${CSS.escape(focused.setting)}"][data-choice="${CSS.escape(focused.choice)}"]`)?.focus();
    }
  };
  render(null);
  root.addEventListener('click', event => {
    const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('button') : null;
    if (!event.isTrusted || !button) return;
    if (button.dataset.action === 'close') { close(); return; }
    if (!current) return;
    const { action, setting, choice, link } = button.dataset;
    if (kind === 'settings' && action === 'subscriptions') post(JSON.stringify({ action }));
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
