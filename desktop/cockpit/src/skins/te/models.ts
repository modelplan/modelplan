// SPDX-License-Identifier: MIT
import { teModelWords } from '../../strings/te/models.js';
import { effortMark } from './dot.js';
import type { ModelKey } from './quota.js';
import { escapeHTML as html } from './tape.js';

type Locale = keyof typeof teModelWords;
type Point = { effort: string; label: string; ability: number; cost: number; speed: number | null };
type Position = readonly [number, number];
type Annotation = { x: number; y: number; anchor: 'start' | 'middle' | 'end' };
type Bounds = { left: number; right: number; top: number; bottom: number };
type Segment = readonly [Position, Position];

// D24 LB.hitSeg clips a line against a candidate label rectangle.
function crossesLabel(rect: Bounds, [[x, y], [endX, endY]]: Segment) {
  const dx = endX - x, dy = endY - y;
  const edges = [[-dx, x - rect.left], [dx, rect.right - x], [-dy, y - rect.top], [dy, rect.bottom - y]];
  let enter = 0, exit = 1;
  for (const [direction, distance] of edges) {
    if (direction === 0) {
      if (distance < 0) return false;
      continue;
    }
    const at = distance / direction;
    if (direction < 0) enter = Math.max(enter, at);
    else exit = Math.min(exit, at);
    if (enter > exit) return false;
  }
  return true;
}

const tiers = ['low', 'medium', 'high', 'xhigh', 'max'];
const costTicks = [0.5, 1, 2, 4, 8];
const number = (n: number) => n.toFixed(1);
const label = (x: number, y: number, content: string, attributes = '') =>
  `<text x="${number(x)}" y="${number(y)}" ${attributes}>${content}</text>`;
const path = (points: readonly Position[], attributes = '') =>
  `<polyline points="${points.map(([x, y]) => number(x) + ',' + number(y)).join(' ')}" ${attributes}/>`;
const axis = (values: number[]) => {
  const min = Math.min(...values), max = Math.max(...values);
  return (value: number) => min === max ? 0.5 : (value - min) / (max - min);
};

function modelPoints(key: ModelKey): Point[] {
  return key.model.efforts.flatMap(effort => {
    if (effort.ability === null || effort.cost === null || effort.cost <= 0 || !tiers.includes(effort.effort)) return [];
    const speed = effort.time !== null && effort.time > 0 ? 1 / effort.time : null;
    return [{ effort: effort.effort, label: effort.label, ability: effort.ability, cost: effort.cost, speed }];
  }).sort((a, b) => tiers.indexOf(a.effort) - tiers.indexOf(b.effort));
}

export function modelMap(models: ModelKey[], chosen: ModelKey | undefined, preview: string | null, wantWireframe: boolean, locale: Locale) {
  const words = teModelWords[locale];
  const ladders = models.map(key => ({ key, points: modelPoints(key) }));
  const available = ladders.flatMap(group => group.points);
  const focused = ladders.find(group => group.key === chosen);
  const withSpeed = available.filter(point => point.speed !== null);
  const focusedSpeeds = focused?.points.filter(point => point.speed !== null).length ?? 0;
  const wireframe = wantWireframe && withSpeed.length > 0 &&
    (!focused || (focusedSpeeds > 0 && focusedSpeeds === focused.points.length));
  const view = wireframe ? 'wireframe' : 'ladder';
  const fallback = wantWireframe && !wireframe;
  const metadata = {
    wireframe,
    fallback,
    legend: fallback ? (focusedSpeeds ? words.partialSpeed : words.noSpeed) : wireframe ? words.wireframeLegend : words.ladderLegend,
    hint: fallback ? words.compareHint : wireframe ? words.seeFlat : words.see3D,
  };
  if (!available.length) return { ...metadata,
    html: `<p class="te-muted" data-role="te-effort-map" data-view="${view}">${words.empty}</p>` };

  const points = wireframe ? withSpeed : available;
  const base = focused?.points.find(point => point.effort === chosen?.current)?.cost;
  const reference = base ?? Math.min(...points.map(point => point.cost));
  const relative = (point: Point) => Math.log2(point.cost) - Math.log2(reference);
  const tickCost = costTicks.map(Math.log2);
  const cost = axis([...points.map(relative), ...tickCost, -1.4, 3.4]);
  const abilities = points.map(point => point.ability);
  const span = Math.max(...abilities) - Math.min(...abilities);
  const step = Math.max(10, Math.ceil(span / 50) * 10);
  const minAbility = Math.floor(Math.min(...abilities) / step) * step;
  const maxAbility = Math.ceil(Math.max(...abilities) / step) * step;
  const tickAbility = Array.from({ length: Math.round((maxAbility - minAbility) / step) + 1 }, (_, i) => minAbility + i * step);
  const ability = axis([minAbility - 5, maxAbility + 5]);
  const speed = axis(withSpeed.map(point => point.speed!));
  const project = (x: number, y: number, z: number): Position => wireframe ?
    [34 + 259 * x + 88 * y, 153 - 39 * y - 98 * z] : [36 + 322 * x, 149 - 126 * z];
  const at = (point: Point, height = ability(point.ability)) =>
    project(cost(relative(point)), wireframe ? speed(point.speed!) : 0, height);
  const guide = 'class="guide"';
  const axisLabel = 'data-role="te-axis-label"';
  const axes = path([project(0, 0, 1), project(0, 0, 0), project(1, 0, 0)]) +
    (wireframe ? label(40, 55, words.ability, axisLabel) +
      label(164, 169, words.costAxis, axisLabel + ' text-anchor="middle"') +
      label(380, 107, words.speed, axisLabel + ' text-anchor="end"') :
      label(42, 17, words.ability, axisLabel));
  const grid = wireframe ? Array.from({ length: 5 }, (_, i) => {
    const v = i / 4;
    return path([project(v, 0, 0), project(v, 1, 0)], guide) + path([project(0, v, 0), project(1, v, 0)], guide);
  }).join('') : tickCost.map((value, i) => {
    const x = cost(value), [px, py] = project(x, 0, 0);
    return path([project(x, 0, 0), project(x, 0, 1)], guide) +
      label(px, py + 16, '×' + costTicks[i], 'text-anchor="middle" data-role="te-cost-tick"');
  }).join('') + tickAbility.map(value => {
    const height = ability(value), [x, y] = project(0, 0, height);
    return path([project(0, 0, height), project(1, 0, height)], guide) +
      label(x - 7, y + 3, String(value), 'text-anchor="end" data-role="te-ability-tick"');
  }).join('');

  const segments: Segment[] = [
    [project(0, 0, 1), project(0, 0, 0)], [project(0, 0, 0), project(1, 0, 0)],
  ];
  const blockLine = (positions: Position[]) => {
    for (let i = 1; i < positions.length; i++) segments.push([positions[i - 1], positions[i]]);
  };
  let frontier = '';
  if (!wireframe) {
    let best = -Infinity;
    const boundary = [...points].sort((a, b) => a.cost - b.cost || b.ability - a.ability).filter(point => {
      if (point.ability <= best) return false;
      best = point.ability;
      return true;
    });
    const positions = boundary.map(point => at(point));
    blockLine(positions);
    frontier = `<g data-role="te-frontier">${path(positions, 'class="frontier"')}
      ${path([[287, 14], [301, 14]], 'class="frontier"')}${label(305, 17, words.frontier)}</g>`;
  }
  const seriesData = ladders.map(({ key, points }) => ({ key, shown: wireframe ? points.filter(p => p.speed !== null) : points }))
    .filter(group => group.shown.length > 0)
    .sort((a, b) => Number(b.key === chosen) - Number(a.key === chosen));
  for (const { shown } of seriesData) blockLine(shown.map(point => at(point)));
  const occupied: Bounds[] = wireframe ? [
    { left: 37, right: 96, top: 44, bottom: 58 },
    { left: 129, right: 198, top: 158, bottom: 172 },
    { left: 332, right: 386, top: 97, bottom: 111 },
  ] : [
    { left: 39, right: 98, top: 6, bottom: 20 },
    { left: 280, right: 413, top: 0, bottom: 22 },
  ];
  for (const point of points) {
    const [x, y] = at(point);
    const radius = focused?.points.includes(point) && (point.effort === chosen?.current || point.effort === preview) ? 7 : 5;
    occupied.push({ left: x - radius, right: x + radius, top: y - radius, bottom: y + radius });
  }
  function place(text: string, [x, y]: Position, name = false, radius = 5): Annotation | undefined {
    const width = [...text].reduce((total, char) =>
      total + (char === ' ' ? 4 : /[MW@★]/.test(char) || char.charCodeAt(0) > 127 ? 12 : 8), 4);
    const middle = (dx: number, dy: number): Annotation => ({ x: x + dx, y: y + dy, anchor: 'middle' });
    const side = (dx: number, dy: number): Annotation => ({ x: x + dx, y: y + dy, anchor: dx < 0 ? 'end' : 'start' });
    // Preferred anchors from D24 map19 and map3d19, followed by room for wider published names.
    const preferred = name ?
      (wireframe ? [side(10, -8), side(-10, -8), middle(0, -21), side(10, 6), side(-10, 6)] :
        [side(9, 4), side(-6, -10), middle(0, -12), side(-6, 16), side(9, -10), side(9, 16)]) :
      (wireframe ? [middle(0, 13), side(6, 4), side(-6, 4), middle(0, -6)] :
        [middle(0, radius + 11), side(radius + 2, 4), side(-radius - 2, 4), middle(0, -radius - 3)]);
    const candidates = [...preferred, side(8, 3), side(-8, 3), middle(0, -8), middle(0, 15),
      side(8, -7), side(-8, -7), side(8, 15), side(-8, 15),
      middle(0, -21), middle(0, 28), side(15, -19), side(-15, -19), side(15, 25), side(-15, 25)];
    for (const distance of [24, 36, 48, 60, 72]) {
      candidates.push(middle(0, -distance), middle(0, distance));
      for (const dy of [3, -12, 19, -distance, distance]) {
        candidates.push(side(distance, dy), side(-distance, dy));
      }
    }
    for (const candidate of candidates) {
      const left = candidate.x - (candidate.anchor === 'end' ? width : candidate.anchor === 'middle' ? width / 2 : 0);
      const box = { left, right: left + width, top: candidate.y - 13, bottom: candidate.y + 4 };
      // The flat view's ability ticks sit left of the vertical axis.
      const fits = box.left >= (wireframe ? 4 : 36) && box.right <= 409 &&
        box.top >= 3 && box.bottom <= (wireframe ? 172 : 151);
      if (fits && !occupied.some(other =>
        box.left < other.right && box.right > other.left && box.top < other.bottom && box.bottom > other.top) &&
        !segments.some(segment => crossesLabel(box, segment))) {
        occupied.push(box);
        return candidate;
      }
    }
    // Points retain their tooltips when there is no free inline label position.
  }
  const series = seriesData.map(({ key, shown }) => {
    const focus = key === chosen;
    const nodes = shown.map(point => {
      const [x, y] = at(point);
      const recommended = focus && point.effort === key.model.recommended;
      const current = focus && point.effort === key.current;
      const previewed = focus && preview === point.effort && !current;
      const detail = key.model.name + ' · ' + point.label + ' · ' + point.ability + ' · ×' + number(point.cost / reference);
      const caption = (recommended ? '<tspan class="star">★</tspan>' : '') + effortMark(point.effort);
      const layout = focus ? place((recommended ? '★' : '') + effortMark(point.effort), [x, y], false, current || previewed ? 9 : 4) : undefined;
      const annotation = layout ? label(layout.x, layout.y, caption, 'text-anchor="' + layout.anchor + '" data-role="te-tier-label"') : '';
      return `<g><title>${html(detail)}</title>${wireframe ? path([at(point), at(point, 0)], 'class="guide" data-role="te-tier-drop"') : ''}
        <circle cx="${number(x)}" cy="${number(y)}" r="${current || previewed ? 6.5 : 2.7}"
          class="${current ? 'current' : previewed ? 'preview' : ''}"${previewed ? ' data-role="te-preview-point"' : ''}/>
        ${recommended ? '<g data-role="te-recommended-point">' : ''}${annotation}${recommended ? '</g>' : ''}</g>`;
    }).join('');
    const current = wireframe ? shown.find(point => point.effort === key.current) : undefined;
    const position = place(key.model.name, at(current ?? shown[shown.length - 1]), true);
    const name = position ? label(position.x, position.y, html(key.model.name),
      'class="model-name" text-anchor="' + position.anchor + '"') : '';
    return `<g class="${focus ? 'focus' : 'secondary'}">${path(shown.map(point => at(point)))}${nodes}${name}</g>`;
  }).join('');

  return { ...metadata, html: `<svg data-role="te-effort-map" data-view="${view}" class="te-effort-map" viewBox="0 0 413 174"
    role="img" aria-label="${wireframe ? words.wireframe : words.ladder}">${grid}${axes}${frontier}${series}</svg>` };
}
