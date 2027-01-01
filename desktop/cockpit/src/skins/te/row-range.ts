// SPDX-License-Identifier: MIT
import { PAGE_SIZE } from '../../display/quota.js';
import { rowTurn } from './page-wipe.js';

export function rail(role: string, total: number, start = 0, end = 0) {
  const segments = Array.from({ length: total }, (_, index) =>
    index >= start && index < end ? '<i data-visible></i>' : '<i></i>');
  return `<span class="te-row-rail" data-role="${role}" aria-hidden="true">${segments.join('')}</span>`;
}

/** Count the rendered rows, including usage and reserve, but excluding Where's group heading. */
export function bindRowRange(top: HTMLElement, list: HTMLElement, prefix: string) {
  const rows = [...list.querySelectorAll<HTMLElement>(':scope > [role=row]')];
  // A divider can add a pixel to scrollHeight. Count slots, including the unconfirmed heading.
  if (rows.length + Number(!!list.querySelector('.te-where-unconfirmed')) <= PAGE_SIZE) return;
  const title = top.querySelector('.te-screen-title')!;
  const position = document.createElement('small');
  position.dataset.role = prefix + '-position';
  position.className = 'te-row-position';
  title.append(position);
  top.insertAdjacentHTML('beforeend', rail(prefix + '-rail', rows.length));
  const segments = top.lastElementChild!.children;
  const separator = prefix === 'te-where' && list.lang === 'en' ? '/' : ' / ';
  let previous = list.scrollTop;
  const update = () => {
    const box = list.getBoundingClientRect();
    const shown = rows.flatMap((row, index) => {
      const { top, bottom } = row.getBoundingClientRect();
      const visible = top >= box.top - 1 && bottom <= box.bottom + 1;
      segments[index].toggleAttribute('data-visible', visible);
      return visible ? [index + 1] : [];
    });
    if (shown.length) position.textContent = `${shown[0]}–${shown.at(-1)}${separator}${rows.length}`;
    if (prefix === 'te-where') fitWhereCounter(top);
    if (previous !== list.scrollTop && !top.closest('[data-reduce-motion=true]')) {
      list.animate([{ opacity: 0.65 }, { opacity: 1 }], { duration: rowTurn, easing: 'ease-out' });
    }
    previous = list.scrollTop;
  };
  // Move in whole slots even for a wheel event smaller than one row. Large deltas still reach the end.
  const wheel = (event: WheelEvent) => {
    if (!event.deltaY || event.ctrlKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
    event.preventDefault();
    const height = rows[0].offsetHeight;
    const distance = event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? PAGE_SIZE :
      Math.max(1, Math.round(Math.abs(event.deltaY) / height));
    list.scrollTop += Math.sign(event.deltaY) * distance * height;
  };
  list.addEventListener('wheel', wheel, { passive: false });
  top.querySelector<HTMLElement>('.te-where-more')?.addEventListener('wheel', wheel, { passive: false });
  list.addEventListener('scroll', update);
  update();
}

/** With more digits at the end of a long list the counter may need its own line. */
export function fitWhereCounter(top: HTMLElement) {
  const counter = top.querySelector<HTMLElement>('[data-role=te-where-position]');
  const label = top.querySelector<HTMLElement>('.te-where-labels .te-last-column small');
  if (counter && label) {
    counter.classList.remove('te-counter-below');
    if (label.getBoundingClientRect().right + 2 > counter.getBoundingClientRect().left) counter.classList.add('te-counter-below');
  }
}

export function fitRowPosition(top: HTMLElement) {
  // The first column starts at x 150. Keep the range inside the title's 120 points, even after fonts load.
  const position = top.querySelector<HTMLElement>('[data-role=te-subscription-position]');
  if (position) {
    const title = position.parentElement!;
    title.classList.remove('te-stacked-range');
    const label = top.querySelector('.te-column-labels, .te-usage-labels, .te-where-labels');
    if (label && position.getBoundingClientRect().right + 4 > label.children[1].getBoundingClientRect().left) {
      title.classList.add('te-stacked-range');
    }
  }
}
