// SPDX-License-Identifier: MIT
import { teLaunchWords } from './src/strings/te/launch.js';

const limit = 10;
const flies = row => row?.ability != null && row.cost > 0 && row.time > 0;

export function inspection({ catalogue, models, language }, post, flight) {
  const toggle = document.querySelector('#models');
  const menu = document.querySelector('aside');
  const search = menu.querySelector('input');
  const list = menu.querySelector('section');
  const reset = menu.querySelector('button');
  const status = menu.querySelector('output');
  const zh = language === 'zh';
  const defaults = models.filter(flies).map(m => m.id);
  const fleet = new Map(catalogue.map(item => {
    const { id, name, developerId: maker } = item;
    const initial = models.find(m => m.id === id);
    const levels = item.efforts.filter(flies);
    const level = levels.find(e => e.star || e.effort === item.recommended) ?? levels[0];
    return [id, flies(initial) ? initial : level && { ...level, id, name, maker }];
  }));
  let shown = defaults, focus = null, turn = 0, disposed = false;
  let pending, drawing;

  // Serialise surface loads. During a load keep only the latest camera and
  // selection. A camera-only change never recreates a vehicle or starts a loop.
  async function draw() {
    document.body.dataset.busy = 'true';
    try {
      while (pending && !disposed) {
        const next = pending;
        pending = null;
        await flight.updateRest(next);
      }
    } catch {
      if (!disposed) post('failed');
    } finally {
      drawing = null;
      document.body.dataset.busy = 'false';
    }
  }
  function update(changed = false) {
    pending = {
      models: changed ? (shown === defaults ? models : shown.map(id => fleet.get(id))) : pending?.models,
      left: menu.hidden ? 0 : menu.getBoundingClientRect().right + 24,
      turn, focus,
    };
    drawing ??= draw();
  }

  function renderMenu() {
    const query = search.value.trim().toLowerCase();
    const full = shown.length === limit;
    status.textContent = full ? teLaunchWords[zh ? 'zh-CN' : 'en'].untickFirst : shown.length + ' / ' + limit;
    list.replaceChildren();
    for (const item of catalogue) {
      if (!item.name.toLowerCase().includes(query) && !item.developerId.toLowerCase().includes(query)) continue;
      const selected = shown.includes(item.id);
      const row = document.createElement('button');
      row.type = 'button';
      row.textContent = item.name;
      row.setAttribute('aria-pressed', String(selected));
      row.disabled = !fleet.get(item.id) || (selected ? shown.length === 1 : full);
      row.onclick = () => {
        shown = selected ? shown.filter(id => id !== item.id) : [...shown, item.id];
        if (!shown.includes(focus)) focus = null;
        update(true);
        renderMenu();
      };
      list.append(row);
    }
  }
  toggle.textContent = zh ? '模型' : 'Models';
  reset.textContent = zh ? '恢复默认' : 'Restore defaults';
  search.placeholder = zh ? '搜索模型' : 'Search models';
  search.setAttribute('aria-label', search.placeholder);
  function fold(hidden) {
    if (menu.hidden === hidden) return;
    menu.hidden = hidden;
    toggle.setAttribute('aria-expanded', String(!hidden));
    if (!hidden) renderMenu();
    else if (document.activeElement === search) search.blur();
    update();
  }
  toggle.onclick = () => fold(!menu.hidden);
  search.oninput = renderMenu;
  search.onpointerdown = () => post('search');
  reset.onclick = () => {
    shown = defaults;
    focus = null;
    turn = 0;
    search.value = '';
    update(true);
    renderMenu();
  };
  function back() {
    if (!focus) return post('back');
    focus = null;
    if (menu.hidden) update();
    else fold(true);
  }
  function key(event) {
    if (event.key === 'Escape') { event.preventDefault(); back(); }
  }
  return {
    back,
    focusSearch() { if (!menu.hidden && !disposed) search.focus(); },
    show() { toggle.hidden = false; window.addEventListener('keydown', key); },
    ignores: target => menu.contains(target) || target === toggle,
    focused: () => focus,
    inspect(id) { focus = id; update(); },
    drag(dx) {
      turn = Math.max(-22, Math.min(38, turn + dx * 100 / innerWidth));
      update();
    },
    dispose() {
      disposed = true;
      window.removeEventListener('keydown', key);
      menu.hidden = toggle.hidden = true;
      return drawing;
    },
  };
}
