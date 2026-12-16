// SPDX-License-Identifier: MIT
import { teTourWords } from '../../strings/te/tour.js';
import type { TEKey } from './input.js';
import { escapeHTML as html } from './tape.js';

type Locale = keyof typeof teTourWords;
const highlights = [[14, 46, 88, 370], [14, 414, 340, 52],
  [430, 404, 150, 124], [104, 344, 460, 70], [478, 14, 88, 36]] as const;

export function mountTETour(root: HTMLElement, screen: HTMLElement, complete: () => void, signal: AbortSignal, changed: () => void) {
  const masked = [...root.children].filter(node => node !== screen).concat([...screen.children]);
  const shade = document.createElement('i');
  const border = document.createElement('i');
  shade.className = 'te-tour-shade';
  border.className = 'te-tour-border';
  shade.setAttribute('aria-hidden', 'true');
  border.setAttribute('aria-hidden', 'true');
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
    // The step attribute counts from 1 (the stylesheet's per-step layout is keyed to it).
    guide.dataset.step = root.dataset.tourStep = String(step + 1);
    guide.setAttribute('aria-label', words.label);
    const forward = step === highlights.length - 1 ? words.finish : words.next;
    const progress = words.progress.replace('{n}', String(step + 1)).replace('{total}', String(highlights.length));
    guide.innerHTML = `<h2 tabindex="-1">${html(title)}</h2>
      <p>${html(line)}</p>${detail ? `<p>${html(detail)}</p>` : ''}
      <span class="te-tour-progress" role="img" aria-label="${html(progress)}">${highlights.map((_, index) => `<i${index === step ? ' class="on"' : index < step ? ' class="seen"' : ''}></i>`).join('')}</span>
      <div class="te-tour-controls">
        <button type="button" data-tour="next">${step === highlights.length - 1 ? 'Enter' : '→'} ${forward}</button>
        ${step ? `<span aria-hidden="true"> · </span><button type="button" data-tour="back">← ${words.back}</button>` : ''}
        <span aria-hidden="true"> · </span><button type="button" data-tour="skip">Esc ${words.skip}</button>
      </div>`;
    for (const node of [shade, border]) {
      [node.style.left, node.style.top, node.style.width, node.style.height] = spot.map(value => `${value}px`);
    }
    guide.querySelector('h2')?.focus({ preventScroll: true });
    changed();
  }

  function close() {
    if (!guide.isConnected) return;
    guide.remove();
    shade.remove();
    border.remove();
    delete root.dataset.tourStep;
    masked.forEach(element => element.removeAttribute('inert'));
    previous?.focus({ preventScroll: true });
    previous = null;
    changed();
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

  /** True: the open tour took this key. */
  function key(event: TEKey): boolean {
    if (!guide.isConnected || event.metaKey && event.key.toLowerCase() === 'w') return false;
    if (event.key === 'Tab') {
      const buttons = [...guide.querySelectorAll('button')];
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.shiftKey ? (index <= 0 ? buttons.length - 1 : index - 1) : (index + 1) % buttons.length;
      event.preventDefault(); buttons[next].focus();
      return true;
    }
    if (event.metaKey || event.ctrlKey || event.altKey || event.repeat) return true;
    if (event.key === 'Escape') finish();
    else if (event.key === 'ArrowLeft') back();
    else if (event.key === 'ArrowRight' || event.key === 'Enter' && !(event.target instanceof HTMLButtonElement)) next();
    else return true;
    event.preventDefault();
    return true;
  }

  document.addEventListener('keydown', event => {
    if (event.isTrusted && key(event)) event.stopImmediatePropagation();
  }, { capture: true, signal });

  return {
    key,
    frame() {
      if (!guide.isConnected) return;
      const spot = highlights[step];
      const [x, y, width, height] = spot;
      // The native shell counts from 1 too: it refuses a step 0 that has a spot.
      return { step: step + 1, rect: { x, y, width, height } };
    },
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
      masked.forEach(element => element.setAttribute('inert', ''));
      root.append(shade, border);
      screen.append(guide);
      paint();
    },
  };
}
