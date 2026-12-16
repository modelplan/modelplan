// SPDX-License-Identifier: MIT

import { teKeyboardCommands, teKeyboardHelpWords } from './strings/te/keyboard-help.js';

export function bindTEKeyboardHelp(root: HTMLElement, signal: AbortSignal) {
  const dialog = document.createElement('dialog');
  dialog.setAttribute('aria-labelledby', 'te-keyboard-help-title');
  dialog.addEventListener('click', event => {
    if (event.target === dialog) dialog.close();
  });
  signal.addEventListener('abort', () => dialog.remove(), { once: true });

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
      list.append(key, description);
    }
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = words.close;
    close.addEventListener('click', () => dialog.close());
    dialog.replaceChildren(heading, list, close);
    if (!dialog.isConnected) document.body.append(dialog);
    dialog.showModal();
  }

  window.addEventListener('keydown', event => {
    const nativeHelp = event.key === 'Alt' && !event.isTrusted;
    const helpKey = event.key === '?' && event.isTrusted && !event.metaKey && !event.altKey && !event.ctrlKey;
    if ((!nativeHelp && !helpKey) || event.repeat || root.inert || dialog.open) return;
    event.preventDefault();
    open();
  }, { signal, capture: true });

  // The native deck's keys arrive as te-hardware input, not as DOM keydowns: the same dialog opens and closes from them.
  // 'escape' is cancelled when it closed the open dialog, so the page does nothing else with that key.
  root.addEventListener('te-keyboard-help', event => {
    const { detail } = event as CustomEvent<'open' | 'escape'>;
    if (detail === 'open') { if (!root.inert && !dialog.open) open(); }
    else if (dialog.open) { dialog.close(); event.preventDefault(); }
  }, { signal });
}
