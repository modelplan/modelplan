// SPDX-License-Identifier: MIT
import { focusElement, type TE } from './state.js';
import { keepTape, resetTape } from './tape-input.js';
import type { TEKey } from './input.js';
import { tePageNames } from '../../strings/te/common.js';

/** What of the chart takes the keys: a model's point, or a level of the lit model that the knob can choose. */
export const chartControl = ':is([data-role=te-model-point], [data-level][data-act])';

const scrollingList = (c: TE) => c.top.querySelector<HTMLElement>('.te-where-sessions, [data-role=quota-home-window-scroll]');
const rowID = (row: HTMLElement) => row.dataset.lead ?? row.dataset.session ?? row.dataset.readingRow;
const rows = (c: TE) => [...c.screen.querySelectorAll<HTMLElement>('[data-lead], .te-where-session[data-session], [data-reading-row]')]
  .filter(row => !row.closest('.te-ghost') && getComputedStyle(row).visibility === 'visible');

/** Where the way back leads, from the saved origin: "Back to Quota · All". Empty when there is none. */
export function backLabel(c: TE) {
  const saved = c.navigation?.back;
  if (!saved) return '';
  const member = c.rows.find(row => row.id === saved.scope);
  const place = saved.alerts ? c.text('alerts') :
    tePageNames[c.appearance.locale][saved.screenPage] + ' · ' + (member ? c.local(member.row.name) : c.text('all'));
  return c.text('back').replace('{place}', () => place);
}

const picks = (c: TE) => c.more && !c.alerts ? [...c.lower.querySelectorAll<HTMLButtonElement>('button[data-act^="extra:"]')] : [];

function focusPick(c: TE, list: HTMLButtonElement[], next: HTMLButtonElement) {
  for (const item of list) item.tabIndex = item === next ? 0 : -1;
  c.root.dataset.kbdNav = '';
  next.focus();
  next.scrollIntoView({ block: 'nearest' });
}

/** The key that leads to a permission in Settings: the history permission beside the chart, or the one a managed consent names. */
const settingsOffer = (c: TE) => c.alerts ? null :
  c.top.querySelector<HTMLButtonElement>('.te-focused-consent [data-act=subscriptions]:not(:disabled)') ??
  (c.managedSubscriptions ? c.lower.querySelector<HTMLButtonElement>('[data-role=consent-title] ~ [data-act=subscriptions]:not(:disabled)') : null);

/** Inside the native shell Tab steps through the chart, the permission key and the open "More models" list before it leaves the glass. */
export function glassTab(c: TE, target: Element | null, reverse: boolean) {
  const list = picks(c), pick = list.find(item => item === target) ?? list.find(item => item.tabIndex === 0) ?? list[0];
  const point = c.top.querySelector<SVGElement>(`${chartControl}[tabindex="0"]`);
  const offer = settingsOffer(c);
  const stops = [point, offer, pick].filter(stop => !!stop);
  const at = stops.findIndex(stop => stop === target);
  // From the glass itself the arrows lead into the chart, and Tab to what stands beside it.
  const next = at >= 0 ? stops[at + (reverse ? -1 : 1)] :
    reverse || !list.length && target !== c.screen && !target?.matches('[data-role=consent-title]') ? undefined : stops[point ? 1 : 0];
  if (!next) return false;
  if (next === pick) focusPick(c, list, next);
  else {
    c.root.dataset.kbdNav = '';
    next.focus();
  }
  return true;
}

export function clearNavigation(c: TE) {
  if (!c.navigation) return;
  c.navigation = undefined;
  c.top.querySelector('[data-back]')?.remove();
}

export function followRow(c: TE, row: HTMLElement) {
  const { screenPage, page, scope, alerts, openedAlertIDs, modelID, pickedModelID } = c;
  const range = c.monthRange?.home ?? c.tapeHome ?? c.range;
  c.navigation = { back: {
    row: row.dataset.lead!, screenPage, page, scope, range, alerts, openedAlertIDs, modelID, pickedModelID,
    top: c.top.scrollTop, lower: c.lower.scrollTop, listOffset: scrollingList(c)?.scrollTop ?? 0,
  } };
  if (row.dataset.unreadId) c.actions.acknowledgeUnread([row.dataset.unreadId]);
  if (row.dataset.model) c.modelID = c.pickedModelID = row.dataset.model;
}

function open(c: TE, row: HTMLElement) {
  if (!c.active || !rows(c).includes(row) || c.root.hasAttribute('data-tour-step')) return;
  c.act(row.dataset.role === 'quota-home-single-usage' ? 'page1' : row.dataset.model ? 'page3' : 'member', row);
  if (c.navigation?.back) focusElement(c, c.screen);
}

function back(c: TE) {
  const saved = c.navigation?.back;
  if (!saved || !c.active) return;
  c.endKnobDrag?.();
  c.screenMotion?.cancel();
  c.pages.models.onLeave();
  resetTape(c);
  const { screenPage, page, scope, range, alerts, modelID, pickedModelID } = saved;
  if (range !== c.range) c.actions.action('rangeSelect', range);
  if (scope !== c.scope && (scope === 'all' || c.rows.some(row => row.id === scope))) {
    c.scope = scope;
    c.actions.action('scopeSelect', scope);
  }
  Object.assign(c, { screenPage, page, range, alerts, openedAlertIDs: saved.openedAlertIDs, modelID, pickedModelID, preview: null, more: false });
  c.navigation = { row: saved.row };
  keepTape(c);
  c.refresh();
  c.top.scrollTop = saved.top;
  c.lower.scrollTop = saved.lower;
  const list = scrollingList(c);
  if (list) list.scrollTop = saved.listOffset;
  const row = rows(c).find(item => rowID(item) === saved.row);
  focusElement(c, row ?? c.screen);
  c.root.dispatchEvent(new Event('cockpit-deadline'));
}

export function rowKey(c: TE, event: TEKey, target: Element) {
  if (event.key === 'Escape' && c.navigation?.back) {
    if (!event.repeat) back(c);
    return true;
  }
  if (target.closest(`[data-role=te-dial],[data-role=te-detent-key], ${chartControl}`)) return false;
  const models = picks(c), at = models.findIndex(item => item === target);
  if (at >= 0 || models.length && target === c.screen) {
    const move: Record<string, number> = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1, Home: -Infinity, End: Infinity };
    if (move[event.key]) {
      focusPick(c, models, models[Math.max(0, Math.min(models.length - 1, at + move[event.key]))]);
      return true;
    }
  }
  if (target === c.screen && !c.alerts && c.screenPage === 3 && ['ArrowDown', 'Home'].includes(event.key)) {
    const point = c.top.querySelector<SVGElement>(`${chartControl}[tabindex="0"]`);
    if (point) {
      c.root.dataset.kbdNav = '';
      point.focus();
      return true;
    }
  }
  if (!c.alerts && c.screenPage === 0 && ['ArrowRight', 'ArrowLeft'].includes(event.key)) {
    const row = target.closest<HTMLElement>('[data-lead], [data-reading-row]');
    const gap = target.closest<HTMLElement>('[data-act=quota-gap]');
    const origin = row ?? (target === c.screen || gap ? c.top : null);
    const gaps = origin ? [...origin.querySelectorAll<HTMLElement>('[data-act=quota-gap]:not(:disabled)')] : [];
    const index = gap ? gaps.indexOf(gap) : -1;
    const next = event.key === 'ArrowRight' ? gaps[index + 1] : gap && (gaps[index - 1] ?? row ?? c.screen);
    if (next) {
      c.root.dataset.kbdNav = '';
      focusElement(c, next);
      next.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      return true;
    }
  }
  const list = rows(c).filter(row => !c.alerts || c.lower.contains(row));
  // The tape follows the last row, but is not itself a row. End still lands on the last reading.
  const tape = c.lower.querySelector<HTMLElement>('[data-role=quota-tape]:not([data-empty], [data-read-only])');
  const onTape = tape?.contains(target);
  const current = onTape ? list.length : list.findIndex(row => row.contains(target) || rowID(row) === c.navigation?.row);
  if (tape && event.key === 'ArrowDown' && current === list.length - 1) {
    c.root.dataset.kbdNav = '';
    focusElement(c, tape);
    return true;
  }
  if (onTape && event.key === 'ArrowDown') return true;
  if (onTape && event.key === 'ArrowUp' && !list.length) {
    focusElement(c, c.screen);
    return true;
  }
  if ((event.key === 'Enter' || event.key === ' ' && target.matches('[data-lead-action]')) &&
      !(target instanceof HTMLButtonElement) && current >= 0 && current < list.length && c.screen.contains(target)) {
    if (!event.repeat && list[current].dataset.lead) open(c, list[current]);
    return true;
  }
  const steps: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, PageDown: 4, PageUp: -4, Home: -Infinity, End: Infinity };
  const step = steps[event.key];
  if (!step || !list.length) return false;
  const start = current < 0 && step < 0 ? list.length : current;
  const next = list[Math.max(0, Math.min(list.length - 1, start + step))];
  c.navigation = { ...c.navigation, row: rowID(next) };
  c.root.dataset.kbdNav = '';
  focusElement(c, next);
  next.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  return true;
}

/** Expose the name as the action while keeping the row's table, heading or list semantics. */
function nameActions(c: TE) {
  const pages = tePageNames[c.appearance.locale];
  for (const row of c.screen.querySelectorAll<HTMLElement>('[data-lead]')) {
    let name = row.querySelector<HTMLElement>('.te-lead-name, [data-lead-action]');
    if (!name && row.matches('li')) {
      // The reminder is a sentence. Only the name immediately before the mark is actionable.
      const mark = row.querySelector('.te-lead-mark');
      const member = c.rows.find(item => item.id === row.dataset.member);
      const word = member && c.local(member.row.name);
      const text = mark?.previousSibling;
      if (word && text instanceof Text && text.nodeValue?.endsWith(word)) {
        name = document.createElement('span');
        text.splitText(text.length - word.length).replaceWith(name);
        name.textContent = word;
      }
    }
    if (!name) continue;
    const page = row.dataset.model ? 3 : row.dataset.role === 'quota-home-single-usage' ? 1 :
      row.dataset.lead === 'conclusion' || c.lower.contains(row) ? 0 : c.screenPage;
    name.setAttribute('role', 'link');
    name.tabIndex = -1;
    name.dataset.leadAction = '';
    // A shortened model name keeps its full name for assistive technology.
    const full = name.querySelector('[aria-label]')?.getAttribute('aria-label') ?? name.textContent!.trim();
    name.setAttribute('aria-label', full + ' · ' + pages[page]);
  }
  for (const row of c.screen.querySelectorAll<HTMLElement>(':is([role=row], .te-reminders li, .te-quota-conclusion):not([data-lead])')) {
    if (!row.querySelector('button, [data-act]')) row.setAttribute('aria-label', row.textContent!.trim() + ' · ' + c.text('readOnly'));
  }
}

/** The glass gets one Tab stop, and one more for the permission key or the list beside the chart. Repainted rows keep the focus of the same reading. */
export function paintNavigation(c: TE, focused: boolean) {
  nameActions(c);
  // Alerts takes the chart's Tab stop and leaves a mark on it, for the drawing may still stand when Alerts closes.
  // A chart of one model's levels draws no point of another model: its stop is on the first level.
  const point = c.top.querySelector<SVGElement>(`${chartControl}[tabindex="0"], ${chartControl}[data-stop]`) ??
    c.top.querySelector<SVGElement>('[data-level][data-act]');
  point?.toggleAttribute('data-stop', c.alerts);
  const chart = c.alerts ? null : point;
  chart?.setAttribute('tabindex', '0');
  const list = picks(c), pick = list.find(item => item === document.activeElement) ?? list[0];
  const offer = settingsOffer(c);
  c.screen.tabIndex = chart || pick ? -1 : 0;
  for (const control of c.screen.querySelectorAll('button:not([tabindex="-1"]), [tabindex="0"]')) {
    if (control !== chart && control !== offer) control.setAttribute('tabindex', '-1');
  }
  if (offer) offer.tabIndex = 0;
  if (pick) pick.tabIndex = 0;
  if (!focused) return;
  const row = rows(c).find(item => rowID(item) === c.navigation?.row);
  (row ?? c.screen).focus({ preventScroll: true });
}

export function wireRows(c: TE) {
  const { signal } = c.abort;
  let press: { row: HTMLElement; pointer: number } | undefined;
  const cancel = () => {
    press?.row.removeAttribute('data-pressed');
    press = undefined;
  };
  c.screen.addEventListener('pointerdown', event => {
    if (!event.isTrusted || event.button !== 0 || !(event.target instanceof Element)) return;
    const row = event.target.closest<HTMLElement>('[data-lead]');
    if (!row || !rows(c).includes(row)) return;
    // The Usage link and the rest of its row share one press, cancellation and destination.
    if (row.dataset.role !== 'quota-home-single-usage' && event.target.closest('button, [data-act]:not([data-lead])')) return;
    cancel();
    press = { row, pointer: event.pointerId };
    row.dataset.pressed = '';
    event.preventDefault();
  }, { signal });
  const inside = (event: PointerEvent) => press?.row.contains(document.elementFromPoint(event.clientX, event.clientY));
  window.addEventListener('pointermove', event => {
    if (press?.pointer === event.pointerId && !inside(event)) cancel();
  }, { signal });
  window.addEventListener('pointerup', event => {
    if (press?.pointer !== event.pointerId) return;
    const row = inside(event) ? press.row : undefined;
    cancel();
    if (row) open(c, row);
  }, { signal });
  window.addEventListener('pointercancel', cancel, { signal });
  window.addEventListener('blur', cancel, { signal });
  window.addEventListener('keydown', event => {
    if (press && event.key === 'Escape') {
      cancel();
      event.preventDefault();
    }
  }, { signal, capture: true });
  c.screen.addEventListener('click', event => {
    if (!event.isTrusted || !(event.target instanceof Element)) return;
    if (event.target.closest('[data-back]')) back(c);
    else if (event.target.closest('button[data-act=page1]')) {
      const row = event.target.closest<HTMLElement>('[data-lead]');
      if (!row) return;
      event.stopPropagation();
      if (!event.detail) open(c, row);
    } else if (!event.detail && !event.target.closest('button')) {
      const row = event.target.closest<HTMLElement>('[data-lead]');
      if (row) open(c, row);
    }
  }, { signal });
}
