// SPDX-License-Identifier: MIT
import { bindRowRange } from '../row-range.js';
import type { TE } from '../state.js';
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
export function cut(line: Element) {
  const text = document.createRange();
  text.selectNodeContents(line);
  // A thousandth of a pixel is arithmetic noise; a line exactly as wide as its box fits.
  return text.getBoundingClientRect().width - line.getBoundingClientRect().width > 0.001;
}

export function fitQuotaLines(top: HTMLElement) {
  for (const line of top.querySelectorAll<HTMLElement>('[data-role=quota-verdict] [data-short]')) {
    line.textContent = line.dataset.full!;
    if (cut(line)) line.textContent = line.dataset.short!;
  }
  // Keep the full verdict in the fixed fourth column, including the words for an unknown model count.
  for (const line of top.querySelectorAll<HTMLElement>('[data-role=quota-verdict] .te-home-line-one.te-home-fact')) {
    line.style.fontSize = '';
    if (cut(line)) line.style.fontSize = '10px';
  }
  // #4205: nothing of today or the recent days is cut. A cell too narrow for one line takes both lines of its row.
  for (const cell of top.querySelectorAll<HTMLElement>(':is([data-role=quota-today], [data-role=quota-days]) .te-quota-history')) {
    cell.classList.remove('te-two-lines', 'te-three-lines');
    if (!cut(cell.firstElementChild!)) continue;
    cell.classList.add('te-two-lines');
    // The total since the reset follows the last day. With no room for it there, it has a line of its own. A browser can
    // also run it past the cell's side without wrapping it, as WebKit does: then the cell is no taller, only cut.
    if (cell.offsetHeight > 50 || cut(cell)) cell.classList.add('te-three-lines');
  }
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
  // In fractions, as cut() reads them. The fact ends the line, so its right edge tells; a name cut by its own box does not
  // count with its whole text.
  const excess = () => state.getBoundingClientRect().right - heading.getBoundingClientRect().right;
  const over = () => excess() > 0.001;
  const shortened = (text: string, letters: number) => Array.from(text).slice(0, letters).join('').trimEnd() + '…';
  let floor = 0;
  if (name) {
    const whole = name.textContent!, width = name.offsetWidth;
    name.textContent = shortened(whole, 3);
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
        const beyond = Math.max(heading.scrollWidth - heading.clientWidth, Math.ceil(excess()));
        name.style.maxWidth = `${Math.max(floor, name.offsetWidth - beyond - 1)}px`;
        hugName(name);
      },
      () => {
        const model = state.dataset.model;
        if (!model) return;
        const rest = state.textContent!.slice(model.length);
        for (let letters = Array.from(model).length - 1; letters >= 3 && over(); letters--) state.textContent = shortened(model, letters) + rest;
      },
    ]) {
      if (!over()) break;
      giveUp();
    }
    // The word gave way first. A shorter form after it can leave room for it again, and then it stands.
    if (word.hidden && !over()) {
      word.hidden = false;
      if (over()) word.hidden = true;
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
    // #4205: the name, window and time stay when the basis moves to the hover.
    const pace = heading.querySelector<HTMLElement>('[data-role=pace-basis]');
    // "Claude Code" takes the room of a long name in both languages.
    if (pace) pace.hidden = !!name && Array.from(name.textContent ?? '').length > 10;
    const cut = () => heading.scrollWidth > heading.clientWidth || !!name && name.scrollWidth > name.clientWidth;
    if (detail) {
      detail.style.fontSize = '';
      detail.textContent = pace ? detail.dataset.compact! : detail.title;
      if (cut()) {
        if (pace) pace.hidden = true;
        detail.textContent = detail.dataset.compact!;
        // #2919: beside the plate and the arrows the subscription's name keeps its room: "(page 2)" goes first, then "reset".
        if (previewWord && detail.hasAttribute('data-announced')) {
          for (const shorter of [detail.dataset.unpaged!, detail.dataset.brief!]) if (cut()) detail.textContent = shorter;
        }
      }
    }
    // #4311: at a chosen moment "Preview" goes before the name is cut: the plate and "Back to now" already say it.
    if (previewWord && cut()) previewWord.hidden = true;
    // A billed line can still be too wide with its day or page. Keep the name and time at the smaller caption size.
    if (detail?.hasAttribute('data-paid') && cut()) detail.style.fontSize = '11px';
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
