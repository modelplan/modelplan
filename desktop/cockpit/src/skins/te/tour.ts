// SPDX-License-Identifier: MIT
import { teTourWords } from '../../strings/te.js';
import { escapeHTML as html } from './tape.js';

type Locale = keyof typeof teTourWords;
const highlights = [null, [14, 46, 88, 370], [14, 414, 340, 52],
  [430, 404, 150, 124], [104, 332, 460, 82], [478, 14, 88, 36]] as const;

export function mountTETour(root: HTMLElement, complete: () => void, signal: AbortSignal) {
  const siblings = [...root.children];
  const guide = document.createElement('section');
  guide.className = 'te-tour';
  guide.setAttribute('role', 'dialog');
  guide.setAttribute('aria-modal', 'true');
  let previous: HTMLElement | null = null;
  let locale: Locale = 'en', step = 0, handled = false;

  function paint() {
    const words = teTourWords[locale];
    const [title, line, detail] = words.steps[step];
    const spot = highlights[step];
    guide.dataset.step = String(step);
    guide.setAttribute('aria-label', words.steps[0][0]);
    guide.innerHTML = `<i aria-hidden="true"></i><div class="te-tour-card">
      <h2 tabindex="-1">${step ? `${step} / ${highlights.length - 1} · ` : ''}${html(title)}</h2>
      <p>${html(line)}</p><p>${html(detail)}</p>
      <div class="te-tour-controls">${step ? `<button type="button" data-tour="back">${words.back}</button>` : ''}
      <button type="button" data-tour="skip">${words.skip}</button>
      <button type="button" data-tour="next">${step === 0 ? words.start : step === highlights.length - 1 ? words.finish : words.next}</button></div></div>`;
    if (spot) {
      const highlight = guide.firstElementChild as HTMLElement;
      [highlight.style.left, highlight.style.top, highlight.style.width, highlight.style.height] = spot.map(value => `${value}px`);
    }
    guide.querySelector('h2')?.focus({ preventScroll: true });
  }

  function close() {
    if (!guide.isConnected) return;
    guide.remove();
    siblings.forEach(element => element.removeAttribute('inert'));
    previous?.focus({ preventScroll: true });
    previous = null;
  }

  function finish() { handled = true; close(); complete(); }
  function next() {
    if (step === highlights.length - 1) finish();
    else { step += 1; paint(); }
  }
  function back() { if (step > 0) { step -= 1; paint(); } }

  guide.addEventListener('click', event => {
    if (!event.isTrusted || !(event.target instanceof HTMLButtonElement)) return;
    if (event.target.dataset.tour === 'next') next();
    if (event.target.dataset.tour === 'back') back();
    if (event.target.dataset.tour === 'skip') finish();
  }, { signal });

  document.addEventListener('keydown', event => {
    if (!event.isTrusted || !guide.isConnected) return;
    if (event.metaKey && event.key.toLowerCase() === 'w') return;
    event.stopImmediatePropagation();
    if (event.key === 'Tab') {
      const buttons = [...guide.querySelectorAll('button')];
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.shiftKey ? (index <= 0 ? buttons.length - 1 : index - 1) : (index + 1) % buttons.length;
      event.preventDefault(); buttons[next].focus();
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey || event.repeat) return;
    if (event.key === 'Escape') finish();
    else if (event.key === 'ArrowLeft') back();
    else if (event.key === 'ArrowRight' || event.key === 'Enter' && !(event.target instanceof HTMLButtonElement)) next();
    else return;
    event.preventDefault();
  }, { capture: true, signal });

  return {
    show(ready: boolean, requested: boolean, language: Locale) {
      if (!requested) handled = false;
      if (!ready || !requested) { close(); return; }
      if (handled) return;
      if (guide.isConnected) {
        if (language !== locale) { locale = language; paint(); }
        return;
      }
      locale = language; step = 0;
      previous = document.activeElement instanceof HTMLElement && root.contains(document.activeElement) ? document.activeElement : null;
      siblings.forEach(element => element.setAttribute('inert', ''));
      root.append(guide); paint();
    },
  };
}
