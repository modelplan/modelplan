// SPDX-License-Identifier: MIT
import { teModelWords } from '../../strings/te/models.js';
import { effortMark } from './dot.js';
import type { ModelKey } from './quota.js';
import { escapeHTML as html } from './tape.js';

type Locale = keyof typeof teModelWords;
type Point = { effort: string; label: string; ability: number; cost: number; speed: number | null };
type Position = readonly [number, number];
type Annotation = { x: number; y: number; anchor: 'start' | 'middle' | 'end'; leader?: Segment };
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

const nearest = ({ left, right, top, bottom }: Bounds, [x, y]: Position): Position =>
  [Math.max(left, Math.min(right, x)), Math.max(top, Math.min(bottom, y))];
const distance = ([x, y]: Position, [u, v]: Position) => Math.hypot(x - u, y - v);

function distanceToSegment([x, y]: Position, [[u, v], [a, b]]: Segment) {
  const dx = a - u, dy = b - v;
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared ? Math.max(0, Math.min(1, ((x - u) * dx + (y - v) * dy) / lengthSquared)) : 0;
  return Math.hypot(x - u - t * dx, y - v - t * dy);
}

let labelMeasure: CanvasRenderingContext2D | null | undefined;
function labelMetrics(text: string, name: boolean) {
  labelMeasure ??= document.createElement('canvas').getContext('2d');
  if (!labelMeasure) return { width: [...text].length * 11, ascent: 11, descent: 4 };
  labelMeasure.font = `${name ? 700 : 500} 11px "DM Sans", system-ui, sans-serif`;
  const metrics = labelMeasure.measureText(text);
  return { width: metrics.width, ascent: Math.ceil(metrics.actualBoundingBoxAscent) + .75,
    descent: Math.ceil(metrics.actualBoundingBoxDescent) + .75 };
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
  // A legend or hint explains something drawn; with no point to draw (no subscription, or nothing scored) there is none (#1850).
  if (!available.length) return { ...metadata, legend: '', hint: '',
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
  const traceSegments = (positions: Position[]): Segment[] =>
    positions.slice(1).map((position, index) => [positions[index], position]);
  let frontier = '';
  if (!wireframe) {
    let best = -Infinity;
    const boundary = [...points].sort((a, b) => a.cost - b.cost || b.ability - a.ability).filter(point => {
      if (point.ability <= best) return false;
      best = point.ability;
      return true;
    });
    const positions = boundary.map(point => at(point));
    segments.push(...traceSegments(positions));
    frontier = `<g data-role="te-frontier">${path(positions, 'class="frontier"')}
      ${path([[287, 14], [301, 14]], 'class="frontier"')}${label(305, 17, words.frontier)}</g>`;
  }
  const seriesData = ladders.map(({ key, points }) => ({ key, shown: wireframe ? points.filter(p => p.speed !== null) : points }))
    .filter(group => group.shown.length > 0)
    .sort((a, b) => Number(b.key === chosen) - Number(a.key === chosen));
  const tracks = new Map(seriesData.map(({ key, shown }) => {
    const positions = shown.map(point => at(point));
    const trace = traceSegments(positions);
    if (wireframe) trace.push(...shown.map((point, index): Segment => [positions[index], at(point, 0)]));
    return [key, trace.length ? trace : [[positions[0], positions[0]] as Segment]];
  }));
  for (const track of tracks.values()) segments.push(...track);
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
  // The signed 3D view (D26 map3d19) sets a small rocket on the top of each model's pole, at its current tier.
  const rocketTip = (key: ModelKey, shown: Point[]) => wireframe ? shown.find(point => point.effort === key.current) : undefined;
  for (const { key, shown } of seriesData) {
    const tip = rocketTip(key, shown);
    if (!tip) continue;
    const [x, y] = at(tip);
    occupied.push({ left: x - 7, right: x + 7, top: y - 18, bottom: y - 2 });
  }
  const joins: Segment[] = [];
  function place(text: string, point: Point, key: ModelKey, name: boolean, tight = false): Annotation | undefined {
    const origin = at(point);
    const [x, y] = origin;
    const metrics = labelMetrics(text, name);
    const { width } = metrics;
    const ascent = tight ? metrics.ascent : 11;
    const descent = tight ? metrics.descent : 4;
    const focus = key === chosen;
    const radius = focus && (point.effort === key.current || point.effort === preview) ? 7 : 5;
    const own = tracks.get(key) ?? [];
    const foreign = [...tracks].filter(([other]) => other !== key).flatMap(([, trace]) => trace);
    if (name && !focus && (own.every(([start, end]) => distance(start, end) < .15) ||
        foreign.some(line => distanceToSegment(origin, line) < 3))) return;
    // An exactly overlaid trace is visually the same trace for a selected tier. It has no separate name.
    const distinct = !name && focus ? foreign.filter(line => !own.some(other =>
      line.every(end => distanceToSegment(end, other) < .15))) : foreign;
    const size = radius + 1.5;
    const directions = [[1, 0], [0, -1], [-1, 0], [0, 1], [1, -1], [-1, -1], [-1, 1], [1, 1]];
    // Try the approved neighbors first, then slide cardinal candidates along the same edge.
    const candidates = [
      ...directions.map(([dx, dy]) => ({ dx, dy, shiftAlong: 0 })),
      ...[-5, 5, -7, 7, -9, 9, -11, 11].flatMap(shiftAlong =>
        directions.slice(0, 4).map(([dx, dy]) => ({ dx, dy, shiftAlong }))),
    ];
    for (const { dx, dy, shiftAlong } of candidates) {
      const shift = dy ? size + (ascent + descent) / 2 : 0;
      const labelX = x + dx * size + (dx ? 0 : shiftAlong);
      const labelY = y + dy * shift + (ascent - descent) / 2 + (dy ? 0 : shiftAlong);
      const anchor = dx < 0 ? 'end' : dx > 0 ? 'start' : 'middle';
      const left = labelX - (dx < 0 ? width : dx === 0 ? width / 2 : 0);
      const box = { left: left - .5, right: left + width + .5, top: labelY - ascent, bottom: labelY + descent };
      const reservation = { ...box, top: labelY - 11, bottom: labelY + 4 };
      const attachment = nearest(box, origin);
      const gap = distance(origin, attachment);
      if (gap > 12 || box.left < (wireframe ? 4 : 36) || box.right > 409 ||
          box.top < 3 || box.bottom > (wireframe ? 172 : 151) ||
          occupied.some(other => reservation.left < other.right && reservation.right > other.left &&
            reservation.top < other.bottom && reservation.bottom > other.top) ||
          segments.some(segment => crossesLabel(box, segment)) ||
          joins.some(segment => crossesLabel(box, segment)) ||
          distinct.some(segment => distanceToSegment(attachment, segment) <= gap)) continue;
      const from: Position = [x + (attachment[0] - x) * radius / gap, y + (attachment[1] - y) * radius / gap];
      const connector: Segment = [from, attachment];
      const corridor = { left: Math.min(from[0], attachment[0]) - .35, right: Math.max(from[0], attachment[0]) + .35,
        top: Math.min(from[1], attachment[1]) - .35, bottom: Math.max(from[1], attachment[1]) + .35 };
      if (distinct.some(segment => crossesLabel(corridor, segment))) continue;
      const leader = dx && dy || shiftAlong || gap > 9 ? connector : undefined;
      if (leader && (joins.some(segment => crossesLabel(corridor, segment)) ||
          occupied.some(bounds => crossesLabel(bounds, leader) &&
            !(bounds.left === x - radius && bounds.top === y - radius)))) continue;
      if (leader) joins.push(leader);
      occupied.push(reservation);
      return { x: labelX, y: labelY, anchor, leader };
    }
    // The point's tooltip remains available when its nearby positions are occupied.
  }
  const tiersByPoint = new Map<Point, Annotation>();
  const ranking = (point: Point) => point.effort === chosen?.current ? 0 : point.effort === chosen?.model.recommended ? 1 :
    point.effort === preview ? 2 : 3;
  const selectedSeries = seriesData.find(({ key }) => key === chosen);
  if (selectedSeries && chosen) {
    for (const point of [...selectedSeries.shown].sort((a, b) => ranking(a) - ranking(b))) {
      const caption = (point.effort === chosen.model.recommended ? '★' : '') + effortMark(point.effort);
      // Reserve the full text line normally. A priority mark can use its measured ink in tighter trace gaps.
      const layout = place(caption, point, chosen, false) ??
        (ranking(point) < 2 ? place(caption, point, chosen, false, true) : undefined);
      if (layout) tiersByPoint.set(point, layout);
    }
  }
  const leaderHTML = (layout: Annotation) => layout.leader ? path(layout.leader, 'class="te-label-leader" aria-hidden="true"') : '';
  const anchorHTML = ({ anchor }: Annotation) => 'text-anchor="' + anchor + '"';
  const series = seriesData.map(({ key, shown }) => {
    const focus = key === chosen;
    const nodes = shown.map(point => {
      const [x, y] = at(point);
      const recommended = focus && point.effort === key.model.recommended;
      const current = focus && point.effort === key.current;
      const previewed = focus && preview === point.effort && !current;
      const detail = key.model.name + ' · ' + point.label + ' · ' + point.ability + ' · ×' + number(point.cost / reference);
      const caption = (recommended ? '<tspan class="star">★</tspan>' : '') + effortMark(point.effort);
      const layout = focus ? tiersByPoint.get(point) : undefined;
      const annotation = layout ? leaderHTML(layout) +
        label(layout.x, layout.y, caption, anchorHTML(layout) + ' data-role="te-tier-label"') : '';
      return `<g><title>${html(detail)}</title>${wireframe ? path([at(point), at(point, 0)], 'class="guide" data-role="te-tier-drop"') : ''}
        <circle cx="${number(x)}" cy="${number(y)}" r="${current || previewed ? 6.5 : 2.7}"
          class="${current ? 'current' : previewed ? 'preview' : ''}"${previewed ? ' data-role="te-preview-point"' : ''}/>
        ${recommended ? '<g data-role="te-recommended-point">' : ''}${annotation}${recommended ? '</g>' : ''}</g>`;
    }).join('');
    const position = place(key.model.name, shown[shown.length - 1], key, true);
    const name = position ? leaderHTML(position) + label(position.x, position.y, html(key.model.name),
      'class="model-name" ' + anchorHTML(position)) : '';
    const tip = rocketTip(key, shown);
    const [tipX, tipY] = tip ? at(tip) : [0, 0];
    const rocket = tip ? `<g class="te-rocket" data-role="te-rocket" transform="translate(${number(tipX)} ${number(tipY - 9)}) scale(.9)" aria-hidden="true">
      <path d="M0-8.2C2.8-6.2 4.05-2.7 4.05 1.25V5.9H-4.05V1.25C-4.05-2.7-2.8-6.2 0-8.2Z"/>
      <path d="M-4.05 1.5-6.25 4.8V7L-4.05 6.1M4.05 1.5 6.25 4.8V7L4.05 6.1"/></g>` : '';
    return `<g class="${focus ? 'focus' : 'secondary'}">${path(shown.map(point => at(point)))}${nodes}${rocket}${name}</g>`;
  }).join('');

  return { ...metadata, html: `<svg data-role="te-effort-map" data-view="${view}" class="te-effort-map" viewBox="0 0 413 174"
    role="img" aria-label="${wireframe ? words.wireframe : words.ladder}">${grid}${axes}${frontier}${series}</svg>` };
}
