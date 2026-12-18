// SPDX-License-Identifier: MIT

import { teKeyboardCommands, teKeyboardHelpWords } from './strings/te/keyboard-help.js';

export function bindTEKeyboardHelp(root: HTMLElement, signal: AbortSignal) {
  const dialog = document.createElement('dialog');
  dialog.className = 'te-keyboard-help';
  dialog.setAttribute('aria-labelledby', 'te-keyboard-help-title');
  function changed(open: boolean) {
    root.toggleAttribute('data-keyboard-help-open', open);
    root.dispatchEvent(new Event('te-input-owner-changed'));
  }
  function dismiss() {
    if (!dialog.open) return;
    dialog.close();
    changed(false);
  }
  dialog.addEventListener('cancel', event => { event.preventDefault(); dismiss(); });
  dialog.addEventListener('click', event => {
    if (event.target === dialog) dismiss();
  });
  signal.addEventListener('abort', () => dialog.remove(), { once: true });

  function fit() {
    if (!dialog.open) return;
    const glass = root.querySelector<HTMLElement>('.te-screen');
    if (!glass) return;
    const rect = glass.getBoundingClientRect();
    const edge = parseFloat(getComputedStyle(glass).paddingTop) * rect.height / glass.offsetHeight + 8;
    dialog.style.top = rect.top + rect.height / 2 + 'px';
    dialog.style.left = rect.left + rect.width / 2 + 'px';
    dialog.style.width = Math.max(0, rect.width - edge * 2) + 'px';
    dialog.style.maxHeight = Math.max(0, rect.height - edge * 2) + 'px';
    dialog.classList.remove('te-keyboard-help-columns');
    if (dialog.scrollHeight > dialog.clientHeight) dialog.classList.add('te-keyboard-help-columns');
  }
  window.addEventListener('resize', fit, { signal });

  function open() {
    const locale = document.documentElement.lang.startsWith('zh') ? 'zh-CN' : 'en';
    const words = teKeyboardHelpWords[locale];
    const heading = document.createElement('h2');
    heading.id = 'te-keyboard-help-title';
    heading.textContent = words.title;
    const list = document.createElement('dl');
    for (const [shortcut, en, chinese] of teKeyboardCommands) {
      const key = document.createElement('dt');
      key.textContent = shortcut;
      const description = document.createElement('dd');
      description.textContent = locale === 'en' ? en : chinese;
      const entry = document.createElement('div');
      entry.append(key, description);
      list.append(entry);
    }
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = words.close;
    close.addEventListener('click', dismiss);
    dialog.replaceChildren(heading, list, close);
    if (!dialog.isConnected) root.append(dialog);
    dialog.showModal();
    fit();
    close.focus({ preventScroll: true });
    changed(true);
  }

  const canOpen = () => !root.inert && !root.hasAttribute('data-tour-step') && !root.hasAttribute('data-alerts-open');
  window.addEventListener('keydown', event => {
    if (dialog.open && event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); dismiss(); return; }
    const nativeHelp = event.key === 'Alt' && !event.isTrusted;
    const helpKey = event.key === '?' && event.isTrusted && !event.metaKey && !event.altKey && !event.ctrlKey;
    if ((!nativeHelp && !helpKey) || event.repeat || !canOpen() || dialog.open) return;
    event.preventDefault();
    open();
  }, { signal, capture: true });

  // The native deck's keys arrive as te-hardware input, not as DOM keydowns: the same dialog opens and closes from them.
  // 'escape' is cancelled when it closed the open dialog, so the page does nothing else with that key.
  root.addEventListener('te-keyboard-help', event => {
    const { detail } = event as CustomEvent<'open' | 'escape' | 'reset'>;
    if (detail === 'open') { if (canOpen() && !dialog.open) open(); }
    else if (dialog.open) { dismiss(); event.preventDefault(); }
  }, { signal });
}
