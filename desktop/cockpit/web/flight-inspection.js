// SPDX-License-Identifier: MIT
import { createLaunchField, fuelGrades, makerLogoHtml } from './runtime/field-scene/launch-field.js';
import { teLaunchWords } from './src/strings/te/launch.js';
import { FIELD_LIMIT, windowModel } from './src/field-model.js';

// The website renderer owns its camera and hit testing. Keep the original rest
// frame until the first interaction, then dissolve to the ready field.
// Landing always starts from the module's original pose.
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
  let loading = 0, settling = false, revealed = false;
  const signal = new AbortController();
  const listen = (type, fn) => window.addEventListener(type, fn, { capture: true, signal: signal.signal });

  // The field requests a frame even with reduced motion. Keep one continuation
  // while still and wake only for input or a texture finishing its load.
  function schedule(callback) {
    queued = callback;
    if (!pending && !disposed && !loading && (settling || performance.now() < until)) {
      pending = frame(time => {
        pending = 0;
        const draw = queued;
        queued = null;
        if (loading) { queued = draw; return; }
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
    if (focus && !menu.hidden) return fold(true);
    view.setSelection(id);
    settle();
  }
  function settle() {
    settling = true;
    document.body.dataset.busy = 'true';
    wake();
  }

  // Three loads both hull maps into detached images. Their load events never
  // reach window. Observe only the images created synchronously by update(),
  // then restore the document method before yielding to any other task.
  function changeFleet(next) {
    const images = [];
    const create = document.createElementNS;
    const own = Object.hasOwn(document, 'createElementNS');
    document.createElementNS = function(namespace, tag, ...args) {
      const node = create.call(this, namespace, tag, ...args);
      if (tag === 'img') images.push(node);
      return node;
    };
    try { view.update(next); }
    finally {
      if (own) document.createElementNS = create;
      else delete document.createElementNS;
    }
    for (const image of images) {
      if (!image.src.includes('/art/rockets/')) continue;
      loading++;
      image.addEventListener('load', () => {
        if (--loading === 0 && !disposed) settle();
      }, { once: true, signal: signal.signal });
      image.addEventListener('error', () => post('failed'), { once: true, signal: signal.signal });
    }
    settle();
  }
  function rendered() {
    positionReturn();
    if (!settling || loading) return;
    const plates = [...stage.querySelectorAll('.lf-plates .plate')];
    // Even in reduced motion the component staggers plate births. Keep
    // drawing through the last one, including on slow or cold hardware.
    const hot = stage.querySelector('.plate.hot');
    if (plates.length !== shown.length || plates.some(plate =>
      !plate.offsetWidth || !Number(plate.style.opacity) ||
      (!focus && !hot && Number(plate.style.opacity) < 1))) return;
    settling = false;
    revealed = true;
    stage.classList.add('visible');
    menu.style.visibility = '';
    document.body.dataset.busy = 'false';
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
        insets: () => ({ left: menu.hidden ? 170 : 500, right: 80, top: 90, bottom: 96 }),
        logo: maker => makerLogoHtml(maker, assets),
        onSelect: select,
        onFail: () => post('failed'),
        onFrame: rendered,
      });
    }
    const selected = fleet.filter(row => row && shown.includes(row.id));
    const grades = fuelGrades(selected.map(row => ({
      id: row.id, ability: row.sel[1], cost: row.sel[2], costBasisId: 'fleet',
    })));
    changeFleet({ models: selected.map(row => ({ ...row, fuel: grades.get(row.id) ?? 'mid' })), shown, focus, language });
  }

  function renderMenu() {
    const query = search.value.trim().toLowerCase();
    status.textContent = shown.length === FIELD_LIMIT
      ? teLaunchWords[zh ? 'zh-CN' : 'en'].untickFirst : shown.length + ' / ' + FIELD_LIMIT;
    list.replaceChildren();
    catalogue.forEach((item, index) => {
      if (!item.name.toLowerCase().includes(query) && !item.developerId.toLowerCase().includes(query)) return;
      const selected = shown.includes(item.id);
      const row = document.createElement('button');
      row.type = 'button';
      row.textContent = item.name;
      row.setAttribute('aria-pressed', String(selected));
      row.disabled = fleet[index]?.sel?.[3] == null || (selected ? shown.length === 1 : shown.length >= FIELD_LIMIT);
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
    if (!hidden) {
      focus = null;
      menu.style.visibility = 'hidden';
      renderMenu();
    } else if (document.activeElement === search) search.blur();
    update();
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
    listen(type, () => { if (view) wake(); });
  }
  listen('pointerdown', event => {
    if (!menu.hidden && stage.contains(event.target)) fold(true);
  });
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
    focused: () => focus,
    ignores: target => menu.contains(target) || target === toggle || !!target.closest?.('.plate, .vdot'),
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
      if (!revealed || reducedMotion) return;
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
