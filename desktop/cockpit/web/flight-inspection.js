// SPDX-License-Identifier: MIT
import { createLaunchField, fuelGrades, makerLogoHtml } from './runtime/field-scene/launch-field.js';
import { windowModel } from './src/field-model.js';

// The website renderer owns its camera and hit testing. Keep the original rest
// frame until an explicit drag, rocket selection or fleet change, then dissolve
// to its field. Landing always starts from the module's original pose.
export function inspection({ catalogue, models, language, reducedMotion }, post, frame) {
  const stage = document.querySelector('#inspection');
  const toggle = document.querySelector('#models');
  const backButton = document.querySelector('#return');
  const menu = document.querySelector('aside');
  const search = menu.querySelector('input');
  const list = menu.querySelector('section');
  const reset = menu.querySelector('button');
  const status = menu.querySelector('output');
  const zh = language === 'zh';
  const assets = new URL('./assets/', document.baseURI).href;
  const fleet = catalogue.map(item => {
    const row = windowModel(item);
    const initial = models.find(m => m.id === item.id);
    if (!row || !initial) return row;
    const effort = item.efforts.find(e => e.effort === initial.effort);
    const sel = row.e.find(e => e[0] === (effort?.label || effort?.effort));
    return sel ? { ...row, sel } : row;
  });
  const defaults = models.filter(m => m.ability != null && m.cost != null && m.time != null).map(m => m.id);
  let shown = [...defaults], focus = null, view, queued, pending, until = 0, disposed = false;
  const signal = new AbortController();
  const listen = (type, fn) => window.addEventListener(type, fn, { capture: true, signal: signal.signal });

  // The field requests a frame even with reduced motion. Keep one continuation
  // while still and wake only for input or a texture finishing its load.
  function schedule(callback) {
    queued = callback;
    if (!pending && !disposed && performance.now() < until) {
      pending = frame(time => {
        pending = 0;
        const draw = queued;
        queued = null;
        if (!disposed) {
          try { draw(time); }
          catch { post('failed'); }
        }
      });
    }
    return pending || 0;
  }
  function wake(duration = 350) {
    until = Math.max(until, performance.now() + duration);
    if (queued) schedule(queued);
  }
  function select(id) {
    focus = id;
    view?.setSelection(id);
    wake(900);
  }
  // The field lays its labels out after framing. Use the untranslated anchor so
  // folding the menu restores Return without feeding the last offset back in.
  function positionReturn() {
    const { offsetLeft: x, offsetTop: y, offsetWidth: w, offsetHeight: h } = backButton;
    const gap = 10;
    const labels = [...stage.querySelectorAll('.lf-plates .plate')].map(node => node.getBoundingClientRect());
    const row = labels.filter(r => r.width && r.bottom + gap > y && r.top < y + h + gap);
    let offset = '';
    if (row.some(r => r.right + gap > x && r.left < x + w + gap)) {
      const right = Math.ceil(Math.max(...row.map(r => r.right))) + gap;
      offset = right + w <= innerWidth - 16 ? (right - x) + 'px' : '0px ' + (toggle.offsetTop - y) + 'px';
    }
    if (backButton.style.translate !== offset) backButton.style.translate = offset;
  }

  function update() {
    if (!view) {
      view = createLaunchField({
        container: stage, language, assetBase: assets, reducedMotion: true,
        gaugeLeft: () => menu.hidden ? 28 : 358,
        insets: () => ({ left: menu.hidden ? 136 : 450, right: 80, top: 90, bottom: 96 }),
        logo: maker => makerLogoHtml(maker, assets),
        onSelect: id => { if (id) select(id); },
        onFail: () => post('failed'),
        onFrame: () => { stage.classList.add('visible'); positionReturn(); },
      });
    }
    const selected = fleet.filter(row => row && shown.includes(row.id));
    const grades = fuelGrades(selected.map(row => ({
      id: row.id, ability: row.sel[1], cost: row.sel[2], costBasisId: 'fleet',
    })));
    view.update({ models: selected.map(row => ({ ...row, fuel: grades.get(row.id) ?? 'mid' })), shown, focus, language });
    // Cold GPU setup can take longer than the motion itself.
    wake(1800);
  }

  function renderMenu() {
    const query = search.value.trim().toLowerCase();
    status.textContent = shown.length + ' / 9';
    list.replaceChildren();
    catalogue.forEach((item, index) => {
      if (!item.name.toLowerCase().includes(query) && !item.developerId.toLowerCase().includes(query)) return;
      const selected = shown.includes(item.id);
      const row = document.createElement('button');
      row.type = 'button';
      row.textContent = item.name;
      row.setAttribute('aria-pressed', String(selected));
      row.disabled = fleet[index]?.sel?.[3] == null || (selected ? shown.length === 1 : shown.length >= 9);
      row.onclick = () => {
        shown = selected ? shown.filter(id => id !== item.id) : [...shown, item.id];
        if (!shown.includes(focus)) focus = null;
        update();
        renderMenu();
      };
      list.append(row);
    });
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
    // Only the interactive field needs reframing. Leave the approved rest frame alone.
    if (view) update();
  }
  toggle.onclick = () => fold(!menu.hidden);
  search.oninput = renderMenu;
  search.onpointerdown = () => post('search');
  reset.onclick = () => {
    shown = [...defaults];
    focus = null;
    search.value = '';
    update();
    renderMenu();
  };
  listen('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); back(); }
  });
  for (const type of ['pointermove', 'pointerdown', 'pointerup']) {
    listen(type, event => { if (view && (event.buttons || type !== 'pointermove')) wake(); });
  }
  listen('load', () => { if (view) wake(); });
  function back() {
    fold(true);
    if (focus) select(null);
    else post('back');
  }
  return {
    schedule, back,
    focusSearch() { if (!menu.hidden && !disposed) search.focus(); },
    show() { toggle.hidden = false; },
    active: () => !!view,
    ignores: target => menu.contains(target) || target === toggle,
    inspect(id) { focus = id; update(); },
    drag(press, event) {
      update();
      const surface = stage.querySelector('canvas');
      // Transfer the active pointer using its original down point so the
      // first drag turns the camera even when the field was not mounted.
      surface.dispatchEvent(new PointerEvent('pointerdown', {
        pointerId: event.pointerId, pointerType: event.pointerType, buttons: 1,
        clientX: press.x, clientY: press.y, bubbles: false,
      }));
      surface.dispatchEvent(new PointerEvent('pointermove', {
        pointerId: event.pointerId, pointerType: event.pointerType, buttons: 1,
        clientX: event.clientX, clientY: event.clientY, bubbles: false,
      }));
    },
    leave() {
      if (!view || reducedMotion) return;
      return stage.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 180, fill: 'forwards' }).finished;
    },
    dispose() {
      disposed = true;
      signal.abort();
      if (pending) cancelAnimationFrame(pending);
      view?.dispose();
      stage.classList.remove('visible');
      menu.hidden = toggle.hidden = true;
    },
  };
}
