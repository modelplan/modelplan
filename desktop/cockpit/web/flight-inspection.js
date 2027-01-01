// SPDX-License-Identifier: MIT
import { createRestScene } from './deck-flight.js';
import { teLaunchWords } from './src/strings/te/launch.js';
import { FIELD_LIMIT, windowModel } from './src/field-model.js';

// A new fleet needs a new course. Keep the last complete frame on screen
// until the replacement's hulls, marks and shaders are ready.
function createRestField({ container, schedule, insets, onSelect, onFrame }) {
  const plates = document.createElement('div');
  plates.className = 'lf-plates';
  container.append(plates);
  const camera = { yaw: 0, pitch: 0, focus: null };
  let current, next, ready, boxes, drag;
  function release(entry) {
    entry?.scene.dispose();
    entry?.canvas.remove();
  }
  function draw() {
    if (next) {
      release(current);
      current = next;
      next = null;
      current.canvas.style.visibility = '';
    }
    boxes = current.scene.draw({ ...camera, insets: insets() });
    plates.replaceChildren();
    for (const { id, name, x, y, w, h } of boxes.plates) {
      const plate = document.createElement('div');
      plate.className = 'plate';
      plate.dataset.id = id;
      const text = document.createElement('b');
      text.textContent = name;
      plate.append(text);
      Object.assign(plate.style, { left: x+'px', top: y+'px', width: w+'px', height: h+'px', opacity: '1' });
      plate.onpointerup = () => onSelect(camera.focus === id ? null : id);
      plates.append(plate);
    }
    if (window.__mpLabelProbe) {
      window.__mpLabelProbe.boxes = () => ({ ...boxes, chips: [...plates.children].map(plate => ({
        id: plate.dataset.id, opacity: Number(getComputedStyle(plate).opacity), collapsed: !plate.offsetWidth,
      })) });
      window.__mpLabelProbe.view = () => ({ yaw: boxes.yaw * Math.PI / 180, zoom: boxes.zoom });
    }
    onFrame();
    schedule(draw);
  }
  function attach(canvas) {
    canvas.onpointerdown = event => {
      if (event.button !== 0) return;
      drag = { x: event.clientX, y: event.clientY, yaw: camera.yaw, pitch: camera.pitch };
    };
    canvas.onpointermove = event => {
      if (!drag) return;
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
      if (Math.hypot(dx, dy) <= 4) return;
      drag.moved = true;
      camera.yaw = Math.max(-45, Math.min(45, drag.yaw - dx * .25));
      camera.pitch = Math.max(-6, Math.min(28, drag.pitch + dy * .15));
      schedule(draw);
    };
    canvas.onpointerup = event => {
      if (drag && !drag.moved) {
        const hit = boxes?.hulls.find(b => event.clientX >= b.x && event.clientX <= b.x + b.w &&
          event.clientY >= b.y && event.clientY <= b.y + b.h);
        onSelect(hit?.id === camera.focus ? null : hit?.id ?? null);
      }
      drag = null;
    };
    canvas.onpointercancel = () => { drag = null; };
  }
  return {
    get ready() { return ready; },
    update({ shown, focus, ...options }) {
      camera.focus = focus;
      const key = JSON.stringify(shown);
      if ((next ?? current)?.key === key) return ready;
      release(next);
      const canvas = document.createElement('canvas');
      canvas.style.visibility = 'hidden';
      container.append(canvas);
      attach(canvas);
      next = { canvas, key, scene: createRestScene({ ...options, canvas }) };
      ready = next.scene.ready;
      schedule(draw);
      return ready;
    },
    setSelection(id) { camera.focus = id; },
    dispose() { release(next); release(current); plates.remove(); },
  };
}

// Keep the original rest frame until the first interaction.
// Landing always starts from the module's original pose.
export function inspection({ catalogue, models, ...scene }, post, frame, makeField = createRestField) {
  const { language, reducedMotion } = scene;
  const stage = document.querySelector('#inspection');
  const toggle = document.querySelector('#models');
  const backButton = document.querySelector('#return');
  const menu = document.querySelector('aside');
  const search = menu.querySelector('input');
  const list = menu.querySelector('section');
  const reset = menu.querySelector('button');
  const status = menu.querySelector('output');
  const zh = language === 'zh';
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
  let loading = false, settling = false, revealed = false;
  const signal = new AbortController();
  const listen = (type, fn) => window.addEventListener(type, fn, { capture: true, signal: signal.signal });

  // Keep one continuation while the scene loads and draw only on input.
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
    if (queued) schedule(queued);
  }

  function changeFleet(next) {
    loading = true;
    const ready = view.update(next);
    ready.then(() => {
      if (disposed || view.ready !== ready) return;
      loading = false;
      if (queued) schedule(queued);
    }, () => { if (!disposed && view.ready === ready) post('failed'); });
    settle();
  }
  function rendered() {
    positionReturn();
    if (!settling || loading) return;
    const plates = [...stage.querySelectorAll('.lf-plates .plate')];
    // Wait for every name plate before revealing the replacement course.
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
      view = makeField({
        container: stage, schedule,
        insets: () => ({ left: menu.hidden ? 0 : menu.offsetWidth + 42, right: 0, top: 0, bottom: 0 }),
        onSelect: select,
        onFrame: rendered,
      });
    }
    const selected = fleet.filter(row => row && shown.includes(row.id));
    const selectedModels = selected.map(row => ({
      id: row.id, name: row.name, maker: catalogue.find(item => item.id === row.id).developerId,
      effort: row.sel[0], ability: row.sel[1], cost: row.sel[2], time: row.sel[3],
    }));
    changeFleet({ ...scene, models: selectedModels, shown, focus });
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
      const surface = stage.querySelector('canvas:last-of-type');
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
