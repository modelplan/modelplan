// SPDX-License-Identifier: MIT
import { teModelWords } from '../../strings/te.js';
import { effortMark } from './dot.js';
import type { ModelKey } from './quota.js';
import { escapeHTML as html } from './tape.js';

type Locale = keyof typeof teModelWords;
type Point = { effort: string; label: string; ability: number; cost: number; speed: number | null };
type Position = readonly [number, number];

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
  const wireframe = wantWireframe && withSpeed.length > 0 &&
    (!focused || focused.points.some(point => point.speed !== null));
  const view = wireframe ? 'wireframe' : 'ladder';
  const fallback = wantWireframe && !wireframe;
  const metadata = {
    wireframe,
    legend: fallback ? words.noSpeed : wireframe ? words.wireframeLegend : words.ladderLegend,
    hint: wireframe ? words.seeFlat : words.see3D,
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
  const axes = path([project(0, 0, 1), project(0, 0, 0), project(1, 0, 0)]);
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

  let frontier = '';
  if (!wireframe) {
    let best = -Infinity;
    const boundary = [...points].sort((a, b) => a.cost - b.cost || b.ability - a.ability).filter(point => {
      if (point.ability <= best) return false;
      best = point.ability;
      return true;
    });
    frontier = `<g data-role="te-frontier">${path(boundary.map(point => at(point)), 'class="frontier"')}
      ${path([[287, 14], [301, 14]], 'class="frontier"')}${label(305, 17, words.frontier)}</g>`;
  }
  const series = ladders.map(({ key, points: tiers }) => {
    const shown = wireframe ? tiers.filter(point => point.speed !== null) : tiers;
    if (!shown.length) return '';
    const focus = key === chosen;
    const nodes = shown.map((point, index) => {
      const [x, y] = at(point);
      const recommended = focus && point.effort === key.model.recommended;
      const current = focus && point.effort === key.current;
      const previewed = focus && preview === point.effort && !current;
      const detail = key.model.name + ' · ' + point.label + ' · ' + point.ability + ' · ×' + number(point.cost / reference);
      const caption = (recommended ? '<tspan class="star">★</tspan>' : '') + effortMark(point.effort);
      const direction = index % 2 === 0 ? -8 : 14;
      return `<g><title>${html(detail)}</title>${wireframe ? path([at(point), at(point, 0)], 'class="guide" data-role="te-tier-drop"') : ''}
        <circle cx="${number(x)}" cy="${number(y)}" r="${current || previewed ? 4.5 : 2.7}"
          class="${current ? 'current' : previewed ? 'preview' : ''}"${previewed ? ' data-role="te-preview-point"' : ''}/>
        ${recommended ? '<g data-role="te-recommended-point">' : ''}${label(x, y + direction, caption, 'text-anchor="middle" data-role="te-tier-label"')}${recommended ? '</g>' : ''}</g>`;
    }).join('');
    const [x, y] = at(shown[shown.length - 1]);
    const end = x > 330;
    const name = label(x + (end ? -8 : 8), y + 2, html(key.model.name),
      'class="model-name" text-anchor="' + (end ? 'end' : 'start') + '"');
    return `<g class="${focus ? 'focus' : 'secondary'}">${path(shown.map(point => at(point)))}${nodes}${name}</g>`;
  }).join('');

  return { ...metadata, html: `<svg data-role="te-effort-map" data-view="${view}" class="te-effort-map" viewBox="0 0 413 174"
    role="img" aria-label="${wireframe ? words.wireframe : words.ladder}">${grid}${axes}${frontier}${series}</svg>` };
}
