// SPDX-License-Identifier: MIT
import { teParams } from '../../../generated/te-params.js';
import type { TE } from './state.js';

export const rowTurn = 120;

/** The page turn: the new content wipes down the glass. The glass and its frame stay; only what is drawn on them moves, so the plate behind never shows. */
/** What is drawn now, kept so the old page stays under the wipe (the prototype's refresh()). */
export function snapshotGlass(c: TE, keepTitle = false): HTMLElement[] {
  const snapshot = [c.top, c.lower].map(part => part.cloneNode(true) as HTMLElement);
  if (keepTitle) snapshot[0].querySelector<HTMLElement>('.te-screen-title')?.style.setProperty('visibility', 'hidden');
  // A clone starts at the top of its list; wipePage puts it back where the reader had scrolled (#2044).
  const list = '.te-where-sessions, .te-home-window-scroll';
  const offset = c.top.querySelector?.(list)?.scrollTop;
  if (offset) snapshot[0].querySelector<HTMLElement>(list)!.dataset.listOffset = String(offset);
  return snapshot;
}

export function wipePage(c: TE, before: HTMLElement[] = [], keepTitle = false) {
  c.screenMotion?.cancel();
  const fixedTitle = keepTitle ? c.top.querySelector('.te-screen-title') : null;
  const turningRows = keepTitle && !!c.top.querySelector('[data-role=te-subscription-rail]');
  const fade0 = c.root.dataset.reduceMotion === 'true';
  const ghosts = fade0 ? [] : [c.top, c.lower].flatMap((part, index) => {
    const old = before[index];
    if (!old) return [];
    // The old page sits under the new content (z-index -1 above the glass colour) and is removed when the wipe is done.
    old.querySelector('[data-role=te-knob-hint]')?.remove();
    // A role also selects paint (chart bars, trend, page index), so it stays under a name that no live query reads.
    const liveAttributes = ['id', 'data-role', 'data-act', 'data-lead', 'data-back', 'data-session', 'data-session-title', 'data-where-projects'];
    for (const node of [old, ...old.querySelectorAll<HTMLElement>('[id], [data-role], [data-act], [data-lead], [data-back], [data-session], [data-session-title], [data-where-projects]')]) {
      if (node.dataset.role) node.dataset.snapshotRole = node.dataset.role;
      liveAttributes.forEach(name => node.removeAttribute(name));
    }
    // Keep the same paint rules with separate class names for the snapshot glass, title and Usage content.
    const glass = part === c.top ? 'top' : 'lower';
    old.classList.replace('te-' + glass, 'te-snapshot-' + glass);
    for (const name of ['screen-title', 'usage-row', 'usage-rows', 'usage-labels', 'usage-chart', 'usage-slot']) {
      for (const node of old.querySelectorAll('.te-' + name)) {
        node.classList.replace('te-' + name, 'te-snapshot-' + name);
      }
    }
    // The ghost stands beside the live glass. The live glass is clear during the wipe so the old page shows through.
    const wrapper = document.createElement('div');
    wrapper.className = 'te-ghost';
    wrapper.inert = true;
    wrapper.setAttribute('aria-hidden', 'true');
    wrapper.style.left = part.offsetLeft + 'px'; wrapper.style.top = part.offsetTop + 'px';
    wrapper.style.width = part.offsetWidth + 'px'; wrapper.style.height = part.offsetHeight + 'px';
    Object.assign(old.style, { width: '100%', height: '100%', margin: '0', boxSizing: 'border-box' });
    wrapper.append(old);
    // The wrapper carries the glass itself, so the bare glass keeps its colour while the old content is cut away.
    const glassStyle = getComputedStyle(part);
    wrapper.style.background = glassStyle.backgroundColor;
    wrapper.style.borderRadius = glassStyle.borderRadius;
    part.style.background = 'transparent';
    c.screen.style.isolation = 'isolate';
    c.screen.append(wrapper);
    const scrolled = old.querySelector<HTMLElement>('[data-list-offset]');
    if (scrolled) scrolled.scrollTop = Number(scrolled.dataset.listOffset);
    return [{ part, wrapper, old }];
  });
  const clear = () => {
    if (!ghosts.length) return;
    ghosts.splice(0).forEach(({ part, wrapper }) => { wrapper.remove(); part.style.removeProperty('background'); });
    c.screen.style.removeProperty('isolation');
  };
  const fade = c.root.dataset.reduceMotion === 'true';
  const frame = c.screen.getBoundingClientRect();
  const height = frame.height || 1;
  // When the wipe line crosses a box, as shares of the sweep over the screen, and how much of the box lies above the line then.
  const crossing = (box: DOMRect) => {
    const from = Math.min(1, Math.max(0, (box.top - frame.top) / height));
    const to = Math.min(1, Math.max(from, (box.bottom - frame.top) / height));
    const above = (at: number) => Math.min(100, Math.max(0, (frame.top + at * height - box.top) / (box.height || 1) * 100));
    return { from, to, first: above(from), last: above(to) };
  };
  const animations = [...c.top.children, ...c.lower.children].flatMap(element => {
    const box = element.getBoundingClientRect();
    if (!box.height || element === fixedTitle || turningRows && element.matches('.te-row-rail, .te-column-labels, .te-usage-labels, .te-where-labels')) return [];
    if (turningRows) return [element.animate([{ opacity: 0 }, { opacity: 1 }], { duration: rowTurn, easing: 'ease-out' })];
    // Each piece uncovers while the wipe line crosses it, so together they read as one sweep over the screen.
    const { from, to, first, last } = crossing(box);
    return [element.animate(fade ? [{ opacity: 0 }, { opacity: 1 }] : [
      // The box is wider than the piece: the title's white bar stands 7 px outside it and must not be cut (designer, #1863).
      ...[[0, first], [from, first], [to, last], [1, last]].map(([offset, shown]) =>
        ({ clipPath: `inset(0 -30px ${100 - shown!}% -30px)`, offset }))],
    // The prototype's own time and curve (D26 refresh()).
    fade ? { duration: 150, easing: 'ease-out' } : { duration: teParams.tok26.wipe.local, easing: 'cubic-bezier(.2,.7,.2,1)' })];
  });
  // The glass is clear during the wipe, so the old page must leave above the same line: the two pages never show at one place.
  for (const { old } of ghosts) {
    if (turningRows) {
      old.querySelectorAll('.te-row-rail, .te-column-labels, .te-snapshot-usage-labels, .te-where-labels').forEach(node => node.remove());
      animations.push(old.animate([{ opacity: 1 }, { opacity: 0 }], { duration: rowTurn, easing: 'ease-out', fill: 'forwards' }));
      continue;
    }
    const { from, to, first, last } = crossing(old.getBoundingClientRect());
    animations.push(old.animate([[0, first], [from, first], [to, last], [1, last]].map(([offset, gone]) =>
      ({ clipPath: `inset(${gone}% -30px 0 -30px)`, offset })),
    { duration: teParams.tok26.wipe.local, easing: 'cubic-bezier(.2,.7,.2,1)', fill: 'forwards' }));
  }
  c.screenMotion = { cancel: () => { animations.forEach(animation => animation.cancel()); clear(); } };
  Promise.all(animations.map(animation => animation.finished.catch(() => undefined))).then(clear);
}
