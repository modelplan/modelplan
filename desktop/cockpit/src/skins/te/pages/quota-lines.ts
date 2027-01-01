// SPDX-License-Identifier: MIT
import { PAGE_SIZE } from '../../../display/quota.js';
import { tePageNames } from '../../../strings/te/common.js';
import type { PageContext } from '../page.js';
import { bindRowRange } from '../row-range.js';
import type { TE } from '../state.js';
import { escapeHTML as html } from '../tape.js';
import { previewStamp } from '../tape-input.js';

/** The Quota page's title over its rows; every other page and the first run have their own. */
export function quotaHeading(c: TE, v: PageContext) {
  const title = v.selected ? c.text('quotaPrefix') + c.local(v.selected.row.name) :
    !c.rows.length ? tePageNames[c.appearance.locale][0] : !v.detectionList && c.rows.length > PAGE_SIZE ?
      c.text('quotaAllCount').replace('{n}', String(c.rows.length)) : c.text('quotaAll');
  const stamp = titleStamp(c, v);
  return stamp ? title + ' · ' + stamp : title;
}

// #4237: the rows above belong to the chosen moment, and their title says which one.
const titleStamp = (c: TE, v: PageContext) =>
  c.screenPage === 0 && !v.firstRun && !v.focusedTool && c.rows.length ? previewStamp(c, v.now) : '';

/** The title's attributes for fitMomentTitle; none while no moment is chosen. */
export function quotaTitleForms(c: TE, v: PageContext, heading: string, paged: boolean) {
  const stamp = titleStamp(c, v);
  if (!stamp) return '';
  // #4237: a title too long for its room never loses the chosen time. All gives up its count, then "All", then the page's
  // name; one subscription's page gives up "Quota", then the end of the name (fitMomentTitle).
  const named = v.selected ? c.local(v.selected.row.name) : '';
  const forms = JSON.stringify([heading, ...(named ? [named + ' · ' + stamp] :
    [...(paged ? [c.text('quotaAll') + ' · ' + stamp] : []), tePageNames[c.appearance.locale][0] + ' · ' + stamp, stamp])]);
  return `data-forms="${html(forms)}"${named ? ` data-name="${html(named)}"` : ''}`;
}

/** A repaint replaces the window list: keep its place and focus while it still shows the same subscription. */
export function keepWindowScroll(top: HTMLElement) {
  const windowScroll = top.querySelector<HTMLElement>('[data-role=quota-home-window-scroll]');
  const scrollScope = windowScroll?.dataset.scope;
  const scrollTop = windowScroll?.scrollTop ?? 0;
  const scrollFocused = document.activeElement === windowScroll;
  return () => {
    const nextWindowScroll = top.querySelector<HTMLElement>('[data-role=quota-home-window-scroll]');
    if (nextWindowScroll && nextWindowScroll.dataset.scope === scrollScope) {
      nextWindowScroll.scrollTop = scrollTop;
      if (scrollFocused) nextWindowScroll.focus({ preventScroll: true });
    }
    if (nextWindowScroll) bindRowRange(top, nextWindowScroll, 'quota-home');
  };
}

/** Whether a line's text is wider than its box. scrollWidth and clientWidth are whole pixels: less than a pixel of overflow
 *  passes them and is still drawn with an ellipsis. Both widths are read in fractions and as drawn, so a scaled Deck compares
 *  like with like. The measured lines have no padding or border: the box is the room for the text. */
function cut(line: Element) {
  const text = document.createRange();
  text.selectNodeContents(line);
  // A thousandth of a pixel is arithmetic noise; a line exactly as wide as its box fits.
  return text.getBoundingClientRect().width - line.getBoundingClientRect().width > 0.001;
}

export function fitQuotaLines(top: HTMLElement) {
  // The time has a fixed place. Shorten it only if the name would be cut, including after the fonts load.
  for (const time of top.querySelectorAll<HTMLElement>('.te-label-time[data-spelled]')) {
    const name = time.previousElementSibling!;
    time.textContent = ' · ' + time.dataset.spelled;
    if (cut(name)) time.textContent = ' · ' + time.dataset.compact;
  }
  for (const line of top.querySelectorAll<HTMLElement>('small[data-bare]')) {
    // The next column starts where this one ends: the verb stays only with 4 pt to spare.
    line.style.marginInlineEnd = '4px';
    line.textContent = line.dataset.whole!;
    if (cut(line)) line.textContent = line.dataset.bare!;
  }
  // Keep the date beside a failure. Shorten the reserve wording before giving up the plan name.
  for (const status of top.querySelectorAll<HTMLElement>('.te-reading strong small[data-compact]')) {
    status.textContent = status.title;
    if (cut(status)) status.textContent = status.dataset.compact!;
    if (status.dataset.spare && cut(status)) status.textContent = status.dataset.spare;
  }
}

/** The first form of a chosen moment's title that fits whole, else one subscription's name cut with "…" before the whole
 *  time; the hover title and the spoken label keep the first form. */
export function fitMomentTitle(c: TE) {
  for (const title of c.top.querySelectorAll<HTMLElement>('.te-screen-title > [data-forms]')) {
    const forms = JSON.parse(title.dataset.forms!) as string[], name = title.dataset.name;
    const fits = (text: string) => { title.textContent = text; return title.scrollWidth <= title.clientWidth; };
    // A cut name ends the title at its full width: the time keeps clear of the plan beside it.
    if (name && title.parentElement!.querySelector('.te-home-plan')) title.style.marginInlineEnd = '8px';
    if (forms.some(fits) || !name) continue;
    const time = forms[forms.length - 1].slice(name.length), letters = Array.from(name);
    do letters.pop(); while (!fits(letters.join('').trimEnd() + '…' + time) && letters.length > 1);
  }
}

/** #4311: a cut name's box ends at its drawn "…", so no gap is left before "›". The name stays whole in the element; only
 *  its box shrinks. A browser sets the "…" after as much of the whole name as fits beside it, so that is what is measured:
 *  a shortened copy of the name measures differently (WebKit). */
function hugName(name: HTMLElement) {
  if (!cut(name)) return;
  const width = (node: Element) => parseFloat(getComputedStyle(node).width);
  const probe = name.cloneNode(true) as HTMLElement;
  Object.assign(probe.style, { position: 'absolute', visibility: 'hidden', maxWidth: 'none', width: 'auto' });
  name.parentElement!.append(probe);
  const text = probe.firstChild!, whole = text.textContent!, letters = Array.from(whole), prefix = document.createRange();
  // A range is read as drawn and a computed width as laid out: a scaled Deck puts a factor between them.
  const scale = probe.getBoundingClientRect().width / width(probe);
  text.textContent = '…';
  const ellipsis = width(probe), room = width(name);
  text.textContent = whole;
  let drawn = room;
  do {
    letters.pop();
    prefix.setStart(text, 0);
    prefix.setEnd(text, letters.join('').length);
    drawn = prefix.getBoundingClientRect().width / scale + ellipsis;
  } while (letters.length > 1 && drawn > room);
  // A quarter of a pixel more, so that rounding does not take another letter from it.
  name.style.maxWidth = `${Math.min(room, drawn + .25)}px`;
  probe.remove();
}

/** #4237: a line at a chosen moment with a fact says who it is about and until when; every other part gives way first, in
 *  this order: the word "Preview", the tight wording, the plate's day, the plate with its separator, the subscription's
 *  name (never below three letters and "…"), then a model's name. A peak's hours go only when all of that is not enough. */
function fitMoment(heading: HTMLElement, state: HTMLElement, name: HTMLElement | null) {
  const preview = heading.querySelector<HTMLElement>('.te-tape-preview')!;
  const word = preview.querySelector<HTMLElement>('[data-role=tape-preview-word]')!;
  const plate = preview.querySelector<HTMLElement>('.te-tape-plate')!;
  const separator = heading.querySelector<HTMLElement>('[data-role=tape-separator]')!;
  const over = () => heading.scrollWidth > heading.clientWidth;
  const cut = (text: string, letters: number) => Array.from(text).slice(0, letters).join('').trimEnd() + '…';
  let floor = 0;
  if (name) {
    const whole = name.textContent!, width = name.offsetWidth;
    name.textContent = cut(whole, 3);
    // One point to spare: a width is a whole number, the text is not.
    floor = Math.min(width, name.offsetWidth + 1);
    name.textContent = whole;
  }
  const fit = (full: string, compact: string, tight: string) => {
    word.hidden = false;
    plate.textContent = plate.dataset.whole!;
    preview.style.display = '';
    separator.hidden = false;
    if (name) name.style.maxWidth = 'none';
    state.textContent = full;
    for (const giveUp of [
      () => { state.textContent = compact; },
      () => { word.hidden = true; },
      () => { if (tight) state.textContent = tight; },
      () => { plate.textContent = plate.dataset.clock!; },
      () => { preview.style.display = 'none'; separator.hidden = true; },
      () => {
        // One point more than measured, for the same reason.
        if (!name) return;
        name.style.maxWidth = `${Math.max(floor, name.offsetWidth - (heading.scrollWidth - heading.clientWidth) - 1)}px`;
        hugName(name);
      },
      () => {
        const model = state.dataset.model;
        if (!model) return;
        const rest = state.textContent!.slice(model.length);
        for (let letters = Array.from(model).length - 1; letters >= 3 && over(); letters--) state.textContent = cut(model, letters) + rest;
      },
    ]) {
      if (!over()) return;
      giveUp();
    }
  };
  fit(state.title, state.dataset.compact!, state.dataset.tight!);
  const hourless = state.dataset.hourless;
  if (hourless && over()) fit(hourless, hourless, '');
}

export function fitQuotaConclusion(c: TE) {
  const heading = c.lower.querySelector<HTMLElement>('.te-quota-conclusion');
  if (!heading) return;
  const navigation = c.lower.querySelector<HTMLElement>('.te-tape-event-controls');
  heading.style.marginInlineEnd = `${(navigation?.offsetWidth ?? 0) + 8}px`;
  // Spec section 5: an overflowing line drops the window name first, then shortens the subscription name with "…";
  // the verb and the time stay whole.
  const detail = heading.querySelector<HTMLElement>('[data-compact]');
  const name = heading.querySelector<HTMLElement>('.te-tape-event-name');
  const link = name?.parentElement;
  if (link?.classList.contains('te-lead-name')) link.style.maxWidth = 'none';
  if (name) name.style.maxWidth = 'none';
  // Text that only runs on after the fact is cut at the end of the line; it takes no room from the name or the window.
  const more = heading.querySelector<HTMLElement>('.te-conclusion-more');
  if (more) more.style.display = 'none';
  if (detail?.dataset.role === 'tape-state') fitMoment(heading, detail, name);
  else {
    const previewWord = heading.querySelector<HTMLElement>('[data-role=tape-preview-word]');
    if (previewWord) previewWord.hidden = false;
    // #3192: what a forecast assumes opens its line and goes with the window name when the line overflows.
    const pace = heading.querySelector<HTMLElement>('[data-role=pace-lead]');
    if (pace) pace.hidden = false;
    const cut = () => heading.scrollWidth > heading.clientWidth || !!name && name.scrollWidth > name.clientWidth;
    if (detail) {
      detail.textContent = detail.title;
      if (cut()) {
        if (pace) pace.hidden = true;
        detail.textContent = detail.dataset.compact!;
        if (detail.dataset.tight && cut()) detail.textContent = detail.dataset.tight;
        // #2919: beside the plate and the arrows the subscription's name keeps its room: "(page 2)" goes first, then "reset".
        if (previewWord && detail.hasAttribute('data-announced')) {
          for (const shorter of [detail.dataset.unpaged!, detail.dataset.brief!]) if (cut()) detail.textContent = shorter;
        }
      }
    }
    // #4311: at a chosen moment "Preview" goes before the name is cut: the plate and "Back to now" already say it.
    if (previewWord && cut()) previewWord.hidden = true;
    const excess = heading.scrollWidth - heading.clientWidth;
    // One point more than measured: both widths are whole numbers, the text is not.
    if (name && excess > 0) {
      name.style.maxWidth = `${Math.max(0, name.offsetWidth - excess - 1)}px`;
      hugName(name);
    }
  }
  if (!more) return;
  more.style.display = '';
  if (!more.querySelector('.te-tape-note')) {
    // Design review #2785: a notice's detail is drawn whole or left out with its " · "; the hover title keeps it.
    if (more.scrollWidth > more.clientWidth) more.style.display = 'none';
    return;
  }
  // A block line is cut at its end: without room left after the whole fact, that cut would reach the verb or the time.
  const fact = document.createRange();
  fact.setStart(heading, 0);
  fact.setEndBefore(more);
  const line = heading.getBoundingClientRect();
  if (line.right - fact.getBoundingClientRect().right < line.width * .15) more.style.display = 'none';
}
