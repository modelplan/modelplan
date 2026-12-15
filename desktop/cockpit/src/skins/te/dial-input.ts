// SPDX-License-Identifier: MIT
import { effortMark } from './dot.js';
import type { ModelKey } from './quota.js';
import { after } from './state.js';
import type { TE } from './state.js';

const angles = { L: -120, M: -60, H: 0, XH: 60, MAX: 120 } as const;
const angleFor = (effort: string | null) => angles[effortMark(effort) as keyof typeof angles];
type Point = { x: number; y: number };
const degrees = (point: Point) => Math.atan2(point.x, -point.y) * 180 / Math.PI;
const distance = (point: Point) => Math.hypot(point.x, point.y);

function crossesCenter(from: Point, to: Point) {
  const dx = to.x - from.x, dy = to.y - from.y;
  const length = dx * dx + dy * dy;
  const t = length ? Math.max(0, Math.min(1, -(from.x * dx + from.y * dy) / length)) : 0;
  return Math.hypot(from.x + t * dx, from.y + t * dy) <= 6;
}

export function wireDial(c: TE, dial: HTMLButtonElement, key: () => ModelKey | undefined, step: (amount: number) => void) {
  const { signal } = c.abort;
  const index = c.root.querySelector<HTMLElement>('.te-dial-index')!;
  const available = () => c.active && !dial.disabled && c.root.dataset.tourStep === undefined;
  const begin = (model: ModelKey) => ({
    current: model.current, initialPreview: c.preview, model: c.modelID, scope: c.scope, range: c.range,
    held: false, hold: undefined as ReturnType<typeof after> | undefined,
  });
  type Gesture = ReturnType<typeof begin>;
  type Drag = Gesture & { pointer: number; cx: number; cy: number; scale: number; start: Point; last: Point;
    angle: number; edge: boolean; moved: boolean; frozen: boolean };
  let drag: Drag | undefined, space: Gesture | undefined;
  const valid = (gesture: Gesture) => available() && c.modelID === gesture.model && c.scope === gesture.scope &&
    c.range === gesture.range && key()?.current === gesture.current;
  const point = (event: PointerEvent, geometry: Pick<Drag, 'cx' | 'cy' | 'scale'>): Point =>
    ({ x: (event.clientX - geometry.cx) / geometry.scale, y: (event.clientY - geometry.cy) / geometry.scale });
  const preview = (effort: string) => c.act('effort:' + effort);

  function armHold(gesture: Gesture) {
    if (gesture.initialPreview && gesture.initialPreview !== gesture.current) {
      gesture.hold = after(c, dial, 260, () => {
        if (!valid(gesture)) return;
        gesture.held = true;
        c.holdingDial = true;
        c.refresh();
      });
    }
  }

  function finish(gesture: Gesture, canceled: boolean) {
    gesture.hold?.cancel();
    const held = c.holdingDial;
    c.holdingDial = false;
    if (canceled && valid(gesture)) c.preview = gesture.initialPreview;
    if (canceled || held) c.refresh();
  }

  function releaseDrag(gesture: Drag, canceled: boolean) {
    drag = undefined;
    if (dial.hasPointerCapture(gesture.pointer)) dial.releasePointerCapture(gesture.pointer);
    index.style.removeProperty('transition');
    index.style.removeProperty('transform');
    dial.style.removeProperty('cursor');
    finish(gesture, canceled);
  }

  function cancel() {
    if (drag) releaseDrag(drag, true);
    if (space) {
      const gesture = space;
      space = undefined;
      finish(gesture, true);
    }
  }

  dial.addEventListener('pointerdown', event => {
    const model = key();
    if (!available() || !event.isTrusted || event.button !== 0 || !event.isPrimary || !model || drag || space) return;
    const angle = angleFor(c.preview ?? model.current);
    if (angle === undefined) return;
    const rect = dial.getBoundingClientRect();
    const geometry = { cx: rect.x + rect.width / 2, cy: rect.y + rect.height / 2, scale: rect.width / dial.offsetWidth || 1 };
    const start = point(event, geometry);
    event.stopPropagation();
    event.preventDefault();
    dial.focus({ preventScroll: true });
    drag = { ...begin(model), ...geometry, pointer: event.pointerId, start, last: start, angle,
      edge: distance(start) >= 12, moved: false, frozen: false };
    dial.setPointerCapture(event.pointerId);
    armHold(drag);
  }, { signal });

  dial.addEventListener('pointermove', event => {
    if (!drag || drag.pointer !== event.pointerId || drag.held) return;
    if (!valid(drag)) { cancel(); return; }
    const next = point(event, drag);
    if (!drag.moved && Math.hypot(next.x - drag.start.x, next.y - drag.start.y) < 4) return;
    drag.moved = true;
    drag.hold?.cancel();
    dial.style.cursor = drag.edge ? 'grabbing' : 'ns-resize';
    if (drag.edge && (drag.frozen || crossesCenter(drag.last, next))) {
      drag.frozen = distance(next) < 10;
      drag.last = next;
      return;
    }
    const delta = drag.edge ? (degrees(next) - degrees(drag.last) + 540) % 360 - 180 : (drag.last.y - next.y) * 60 / 26;
    drag.last = next;
    const levels = (key()?.model.efforts ?? []).filter(level => angleFor(level.effort) !== undefined);
    if (!levels.length) return;
    drag.angle = Math.min(angleFor(levels.at(-1)!.effort), Math.max(angleFor(levels[0].effort), drag.angle + delta));
    index.style.transition = 'none';
    index.style.transform = `rotate(${drag.angle}deg)`;
    const current = levels.findIndex(level => level.effort === (c.preview ?? drag?.current));
    if (current < 0) return;
    const direction = Math.sign(drag.angle - angleFor(levels[current].effort));
    let selected = current;
    for (let next = current + direction; direction && levels[next]; next += direction) {
      const start = angleFor(levels[selected].effort), end = angleFor(levels[next].effort);
      if (Math.abs(drag.angle - start) < Math.abs(end - start) * .56) break;
      selected = next;
    }
    if (selected !== current) preview(levels[selected].effort);
  }, { signal });

  dial.addEventListener('pointerup', event => {
    if (!drag || drag.pointer !== event.pointerId) return;
    const gesture = drag;
    const reset = !gesture.held && !gesture.moved && valid(gesture) &&
      dial.contains(document.elementFromPoint(event.clientX, event.clientY));
    releaseDrag(gesture, false);
    if (reset) c.act('dial');
  }, { signal });
  for (const type of ['pointercancel', 'lostpointercapture']) {
    dial.addEventListener(type, event => { if (drag?.pointer === (event as PointerEvent).pointerId) cancel(); }, { signal });
  }
  dial.addEventListener('blur', cancel, { signal });
  window.addEventListener('blur', cancel, { signal });

  let accumulated = 0, lastWheel = -Infinity, lastStep = -Infinity, gestureSteps = 0;
  dial.addEventListener('wheel', event => {
    if (!available() || !event.isTrusted || drag || space || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    event.preventDefault();
    if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) {
      step(-Math.sign(event.deltaY) * Math.max(1, Math.round(Math.abs(event.deltaY) / 3)));
      return;
    }
    const now = performance.now(), delta = event.deltaY;
    if (now - lastWheel > 150 || accumulated * delta < 0) { accumulated = 0; gestureSteps = 0; }
    lastWheel = now;
    if (Math.abs(delta) < 2 || now - lastStep < 155) return;
    accumulated += delta;
    if (Math.abs(accumulated) < (gestureSteps ? 112 : 36)) return;
    step(-Math.sign(accumulated));
    accumulated = 0; lastStep = now; gestureSteps += 1;
  }, { passive: false, signal });

  let lastKey = -Infinity;
  dial.addEventListener('keydown', event => {
    if (event.key === 'Escape' && (drag || space)) {
      event.preventDefault(); event.stopPropagation(); cancel(); return;
    }
    const model = key();
    if (!event.isTrusted || !available() || !model || event.metaKey || event.ctrlKey || event.altKey ||
      !['ArrowUp', 'ArrowRight', 'ArrowDown', 'ArrowLeft', 'Home', 'End', ' '].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    c.root.dataset.kbdNav = '';
    if (drag) return;
    if (event.key === ' ') {
      if (!event.repeat && !space) { space = begin(model); armHold(space); }
      return;
    }
    if (space) return;
    const now = performance.now();
    if (event.repeat && now - lastKey < 125) return;
    lastKey = now;
    if (event.key === 'Home' || event.key === 'End') {
      const level = model.model.efforts.at(event.key === 'Home' ? 0 : -1);
      if (level) preview(level.effort);
    } else step(event.key === 'ArrowUp' || event.key === 'ArrowRight' ? 1 : -1);
  }, { signal });
  dial.addEventListener('keyup', event => {
    if (event.key !== ' ' || !space) return;
    event.preventDefault();
    event.stopPropagation();
    const gesture = space;
    space = undefined;
    finish(gesture, false);
    if (!gesture.held && valid(gesture)) c.act('dial');
  }, { signal });
  dial.addEventListener('click', event => {
    // Pointer release owns the physical cap. Keyboard and assistive clicks still reset it.
    if (event.detail > 0) event.stopPropagation();
  }, { signal });
}
