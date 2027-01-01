// SPDX-License-Identifier: MIT
// #2325: reads the Deck's glass for the click list. The native test and the WebKit check evaluate this same function in the
// page. It only reads: no listener, no attribute and no focus change.
(() => {
  const root = document.querySelector('[data-role=te-deck]');
  if (!root) return null;
  const screens = [root.querySelector('[data-role=te-screen]'), root.querySelector('[data-role=te-dot]')].filter(Boolean);
  // What the page itself, HTML or the pointer's shape presents as clickable. An element needs no data-act to be found.
  const markup = 'button, a[href], input, select, textarea, summary, label, [role=button], [role=link], [role=tab], [role=switch], ' +
    '[role=checkbox], [role=menuitem], [onclick], [data-act], [data-lcd-key], [data-lead], [data-back], [data-session], [data-role=quota-tape]:not([data-read-only])';
  // A spoken name or session title activates its enclosing row, which already owns the pointer target.
  const clickable = element => !element.matches('[data-lead-action], [data-lead] button[data-act=page1], [data-session-title]') &&
    !element.disabled && element.getAttribute('aria-disabled') !== 'true' &&
    (element.matches(markup) || getComputedStyle(element).cursor === 'pointer' &&
      getComputedStyle(element.parentElement).cursor !== 'pointer');
  const owner = element => {
    if (element?.closest('[data-where-inert]')) return null;
    while (element && !clickable(element)) element = element.parentElement;
    return element;
  };
  const name = element => {
    const { act, lcdKey, member, gapRow, gapWindow, role, lead } = element.dataset;
    if (element.hasAttribute('data-back')) return 'back';
    if (element.hasAttribute('data-where-projects')) return 'projects';
    if (element.dataset.session) return 'session:' + element.dataset.session;
    if (role === 'quota-home-single-usage') return 'page1';
    if (act === 'quota-gap') return act + ':' + gapRow + ':' + gapWindow;
    if (act) return act + (member ? ':' + member : '');
    if (lcdKey !== undefined) return 'row-' + (Number(lcdKey) + 1);
    if (lead && element.matches('.te-usage-row')) return 'usage:' + (member ?? element.dataset.model);
    if (lead && element.matches('button[data-lead]')) {
      const prefix = element.closest('.te-where-details') ? 'detail-' : '';
      return prefix + (member ? 'where:' + member : 'model:' + element.dataset.model);
    }
    if (lead && element.matches('.te-reminders li')) return 'alert:' + member;
    return role ?? element.tagName.toLowerCase() + (element.className ? '.' + String(element.className).split(' ')[0] : '');
  };
  const glass = screens.map(screen => screen.getBoundingClientRect());
  /** A point the pointer reaches: the middle if it is free, otherwise the first free point of a grid. */
  const point = element => {
    const box = element.getBoundingClientRect();
    // The 3D chart's empty corner is outside every model's enlarged target.
    if (element.dataset.act === 'chart-all') {
      const x = box.left + 5, y = box.top + 5;
      if (owner(document.elementFromPoint(x, y)) === element) return { x, y };
    }
    if (element.closest('[data-view=wireframe]') && element.dataset.role === 'te-model-point') {
      for (const mark of element.querySelectorAll('.model-name, circle')) {
        const bounds = mark.getBoundingClientRect();
        const x = bounds.left + bounds.width / 2, y = bounds.top + bounds.height / 2;
        if (owner(document.elementFromPoint(x, y)) === element) return { x, y };
      }
    }
    const cells = [5, 4, 6, 3, 7, 2, 8, 1, 9];
    for (const row of cells) for (const column of cells) {
      const x = box.left + box.width * column / 10, y = box.top + box.height * row / 10;
      if (!glass.some(rect => x > rect.left && x < rect.right && y > rect.top && y < rect.bottom)) continue;
      const hit = document.elementFromPoint(x, y);
      if (hit && screens.some(screen => screen.contains(hit)) && owner(hit) === element) return { x, y };
    }
  };
  const seen = new Map(), hidden = [], leads = {};
  const targets = screens.flatMap(screen => [...screen.querySelectorAll('*')]).flatMap(element => {
    if (!clickable(element)) return [];
    // Unreachable ones are numbered too, so `outOfView` can name one of two like-named elements.
    const base = name(element), count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    const numbered = count === 1 ? base : base + '#' + count, at = point(element);
    if (element.dataset.lead) leads[numbered] = element.dataset.lead;
    if (!at) { hidden.push(numbered); return []; }
    return [{ element: numbered, ...at }];
  });
  // What the glass shows, in the words of the list's `expect`.
  const [top, lower] = [root.querySelector('.te-top'), root.querySelector('.te-lower')];
  const text = element => element?.textContent.replace(/\s+/g, ' ').trim() ?? '';
  // The title is "<page> · <subscription>"; the 3D chart takes the second place for its own name.
  const [page = '', scope = ''] = text(top.querySelector('.te-screen-title > b')).split(' · ');
  const [tool, view] = scope === '3D' ? ['', scope] : [scope, ''];
  const panels = [['alerts', '[data-role=te-reminder-list]'], ['gap', '[data-role=te-quota-gap]'],
    ['disclosure', '[data-role=consent-title]'], ['more', '[data-act^="extra:"]'],
    ['model-comparison', '[data-role=te-model-comparison]'], ['tier-comparison', '.te-compare-head'],
    ['read-failure', '[data-act=retry]'], ['no-permission', '[data-act=permission]'], ['unknown-format', '[data-act=update]'],
    ['history-consent', '[data-act=history-consent]'],
    ['usage', '.te-usage-chart'], ['session', '.te-where-details'], ['where', '.te-where-projects'], ['tape-preview', '.te-tape-preview'], ['tape', '[data-role=quota-tape]']];
  // The quota page's empty block (P2-44) is drawn in the upper glass and leaves the lower one blank.
  const panel = panels.find(([, selector]) => lower.querySelector(selector))?.[0] ??
    text(lower.querySelector('h2, p') ?? top.querySelector('.te-empty-state h2'));
  const shown = { page, tool, view, panel, bank: text(top.querySelector('[data-role=page-index]')),
    tapeRange: lower.querySelector('[data-role=quota-tape]')?.dataset.range ?? '',
    subject: text(lower.querySelector('[data-role=consent-title], .te-compare-head, .te-where-details h2 span')),
    plate: text(lower.querySelector('.te-tape-plate')), model: text(root.querySelector('[data-role=te-dot]')) };
  const back = top.querySelector('[data-back]')?.title ?? '';
  const focus = document.activeElement?.dataset.lead ?? document.activeElement?.dataset.session ?? '';
  const offsets = [top, lower, ...top.querySelectorAll('.te-home-window-scroll, .te-where-sessions')].map(node => node.scrollTop);
  return JSON.stringify({ targets, hidden, shown, leads, back, focus, offsets });
})()
