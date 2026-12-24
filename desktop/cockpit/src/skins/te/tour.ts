// SPDX-License-Identifier: MIT
import { teTourWords } from '../../strings/te/tour.js';
import type { TEKey } from './input.js';
import { escapeHTML as html } from './tape.js';

type Locale = keyof typeof teTourWords;
const highlights = [[14, 46, 88, 370], [14, 414, 340, 52],
  [430, 404, 150, 124], [104, 344, 460, 70], [478, 14, 88, 36]] as const;

const interactive = [
  '[data-role=te-all],[data-role=te-subscription],[data-role=te-next]',
  '[data-role=te-page-key]',
  '[data-role=te-dial],[data-role=te-detent-key]',
  '[data-role=quota-tape]',
  '[data-role=te-close]',
] as const;

export function mountTETour(root: HTMLElement, screen: HTMLElement, save: () => () => void,
  repaint: () => void, complete: () => void, signal: AbortSignal) {
  let restore: (() => void) | undefined;
  const controls = [...root.querySelectorAll<HTMLButtonElement>('button[data-act]')];
  const shade = document.createElement('i');
  const border = document.createElement('i');
  shade.className = 'te-tour-shade';
  border.className = 'te-tour-border';
  shade.setAttribute('aria-hidden', 'true');
  border.setAttribute('aria-hidden', 'true');
  const guide = document.createElement('section');
  guide.className = 'te-tour';
  guide.setAttribute('role', 'dialog');

  let previous: HTMLElement | null = null;
  let locale: Locale = 'en', step = 1, handled = false;

  const allows = (element: Element) => !guide.isConnected || !!element.closest(interactive[step - 1]);
  function paint() {
    const words = teTourWords[locale];
    const [title, line, detail] = words.steps[step - 1];
    const spot = highlights[step - 1];
    // The step attribute counts from 1 (the stylesheet's per-step layout is keyed to it).
    guide.dataset.step = root.dataset.tourStep = String(step);
    controls.forEach(button => { button.inert = !allows(button); });
    screen.querySelector<HTMLElement>('.te-top')!.inert = true;
    guide.setAttribute('aria-label', words.label);
    const forward = step === highlights.length ? words.finish : words.next;
    const progress = words.progress.replace('{n}', String(step)).replace('{total}', String(highlights.length));
    guide.innerHTML = `<h2 tabindex="-1">${html(title)}</h2>
      <p>${html(line)}</p>${detail ? `<p>${html(detail)}</p>` : ''}
      <span class="te-tour-progress" role="img" aria-label="${html(progress)}">${highlights.map((_, index) => `<i${index + 1 === step ? ' class="on"' : index + 1 < step ? ' class="seen"' : ''}></i>`).join('')}</span>
      <div class="te-tour-controls">
        <button type="button" data-tour="next">${step === highlights.length ? 'Enter' : '→'} ${forward}</button>
        ${step > 1 ? `<span aria-hidden="true"> · </span><button type="button" data-tour="back">← ${words.back}</button>` : ''}
        ${step < highlights.length ? `<span aria-hidden="true"> · </span><button type="button" data-tour="skip">Esc ${words.skip}</button>` : ''}
      </div>`;
    for (const node of [shade, border]) {
      [node.style.left, node.style.top, node.style.width, node.style.height] = spot.map(value => `${value}px`);
    }
    repaint();
    guide.querySelector('h2')?.focus({ preventScroll: true });
  }

  function close() {
    if (!guide.isConnected) return;
    guide.remove();
    shade.remove();
    border.remove();
    delete root.dataset.tourStep;
    controls.forEach(button => { button.inert = false; });
    screen.querySelector<HTMLElement>('.te-top')!.inert = false;
    const saved = restore;
    restore = undefined;
    saved?.();
    previous?.focus({ preventScroll: true });
    previous = null;
  }

  function finish() { handled = true; close(); complete(); }
  function next() {
    if (step === highlights.length) finish();
    else { step += 1; paint(); }
  }
  function back() { if (step > 1) { step -= 1; paint(); } }

  guide.addEventListener('click', event => {
    if (!event.isTrusted || !(event.target instanceof HTMLButtonElement)) return;
    if (event.target.dataset.tour === 'next') next();
    if (event.target.dataset.tour === 'back') back();
    if (event.target.dataset.tour === 'skip') finish();
  }, { signal });

  /** True: the open tour took this key. */
  function key(event: TEKey): boolean {
    if (!guide.isConnected) return false;
    if (event.key === 'Tab') {
      const buttons = [...root.querySelectorAll<HTMLElement>('button:not(:disabled), [data-role=quota-tape]')]
        .filter(node => (guide.contains(node) || allows(node)) && node.getClientRects().length && getComputedStyle(node).visibility === 'visible');
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.shiftKey ? (index <= 0 ? buttons.length - 1 : index - 1) : (index + 1) % buttons.length;
      event.preventDefault();
      root.dataset.kbdNav = '';
      // The strip reaches past the screen at step 4: scrolling it into view would slide it under the card.
      buttons[next]?.focus({ preventScroll: true });
      return true;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) { event.preventDefault(); return true; }
    if (event.key === 'Escape' && !event.repeat) finish();
    else if (event.target instanceof Element && allows(event.target)) {
      if (event.key === 'Enter' || event.key === ' ') return false;
      if (step === 1 && (/^[0-4]$/.test(event.key) || ['ArrowUp', 'ArrowDown'].includes(event.key))) return false;
      if (step === 3 && /^(Arrow|Home$|End$)/.test(event.key)) return false;
      if (step === 4 && ['ArrowLeft', 'ArrowRight'].includes(event.key)) return false;
      return true;
    }
    else if (event.repeat) return true;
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
    key, allows,
    frame() {
      if (!guide.isConnected) return;
      const [x, y, width, height] = highlights[step - 1];
      return { step, rect: { x, y, width, height } };
    },
    show(ready: boolean, requested: boolean, language: Locale) {
      if (!requested) handled = false;
      if (!ready || !requested) { close(); return; }
      if (handled) return;
      if (guide.isConnected) {
        if (language !== locale) { locale = language; paint(); }
        return;
      }
      locale = language; step = 1;
      previous = document.activeElement instanceof HTMLElement && root.contains(document.activeElement) ? document.activeElement : null;
      restore = save();
      root.append(shade, border);
      screen.append(guide);
      paint();
    },
  };
}
