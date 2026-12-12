// SPDX-License-Identifier: MIT
import { teModelWords } from '../../strings/te/models.js';
import { effortMark } from './dot.js';
import type { ModelKey } from './quota.js';
import { escapeHTML as html } from './tape.js';

type Locale = keyof typeof teModelWords;
type Point = { effort: string; label: string; ability: number; cost: number; speed: number | null };

const tiers = ['low', 'medium', 'high', 'xhigh', 'max'];
const number = (n: number) => n.toFixed(1);
const label = (x: number, y: number, text: string, anchor = 'start', css = '') =>
  `<text x="${number(x)}" y="${number(y)}" text-anchor="${anchor}" class="${css}">${html(text)}</text>`;
const position = ([x, y]: readonly number[]) => number(x) + ',' + number(y);
const path = (points: readonly (readonly number[])[], css = '') =>
  `<polyline points="${points.map(position).join(' ')}" class="${css}" />`;
const axis = (values: number[]) => {
  const min = Math.min(...values), max = Math.max(...values);
  return (value: number) => min === max ? 0.5 : (value - min) / (max - min);
};

function modelPoints(key: ModelKey, wireframe: boolean): Point[] {
  return key.model.efforts.flatMap(effort => {
    if (effort.ability === null || effort.cost === null || effort.cost <= 0 || !tiers.includes(effort.effort)) return [];
    const speed = effort.time !== null && effort.time > 0 ? 1 / effort.time : null;
    if (wireframe && speed === null) return [];
    return [{ effort: effort.effort, label: effort.label, ability: effort.ability, cost: effort.cost, speed }];
  }).sort((a, b) => tiers.indexOf(a.effort) - tiers.indexOf(b.effort));
}

export function modelMap(models: ModelKey[], chosen: ModelKey | undefined, preview: string | null, wireframe: boolean, locale: Locale) {
  const words = teModelWords[locale];
  const ladders = models.slice(0, 3);
  if (chosen && !ladders.includes(chosen)) ladders.push(chosen);
  const groups = ladders.map(key => ({ key, points: modelPoints(key, wireframe) })).filter(group => group.points.length > 0);
  const points = groups.flatMap(group => group.points);
  const accessible = wireframe ? words.wireframe : words.ladder;
  const view = wireframe ? 'wireframe' : 'ladder';
  if (!points.length) return `<p class="te-muted" data-role="te-effort-map" data-view="${view}">${wireframe && models.length ? words.noSpeed : words.empty}</p>`;

  const cost = axis(points.map(point => Math.log2(point.cost)));
  const ability = axis(points.map(point => point.ability));
  const speed = axis(points.flatMap(point => point.speed === null ? [] : [point.speed]));
  const base = chosen?.model.efforts.find(effort => effort.effort === chosen.current)?.cost;
  const reference = base && base > 0 ? base : Math.min(...points.map(point => point.cost));
  // Use the same data coordinates for both views. The wireframe projects them onto the Deck glass.
  const project = (x: number, y: number, z: number) => wireframe ? [37 + 266 * x + 83 * y, 148 - 44 * y - 87 * z] :
    [34 + 352 * x, 149 - 109 * z];
  const at = (point: Point) => project(cost(Math.log2(point.cost)), point.speed === null ? 0 : speed(point.speed), ability(point.ability));
  const grid = Array.from({ length: 5 }, (_, i) => i / 4).map(value => wireframe ?
    path([project(value, 0, 0), project(value, 1, 0)], 'guide') + path([project(0, value, 0), project(1, value, 0)], 'guide') :
    path([project(value, 0, 0), project(value, 0, 1)], 'guide') + path([project(0, 0, value), project(1, 0, value)], 'guide')).join('');
  const axes = path([project(0, 0, 1), project(0, 0, 0), project(1, 0, 0)]);
  const min = Math.min(...points.map(point => point.cost)), max = Math.max(...points.map(point => point.cost));
  const annotations = label(32, 16, words.ability) + label(360, 176, words.relativeCost, 'end') +
    (wireframe ? label(390, 102, words.speed, 'end') :
      label(34, 164, '×' + number(min / reference), 'middle') + label(386, 164, '×' + number(max / reference), 'middle'));

  const series = groups.sort((a, b) => Number(a.key === chosen) - Number(b.key === chosen)).map(({ key, points }) => {
    const focused = key === chosen;
    const focusPoint = points.find(point => point.effort === key.current);
    const nodes = points.map(point => {
      const [x, y] = at(point), rec = point.effort === key.model.recommended;
      const current = point === focusPoint, previewed = focused && preview === point.effort && !current;
      const detail = key.model.name + ' · ' + point.label + ' · ' + point.ability + ' · ×' + number(point.cost / reference);
      return `<g><title>${html(detail)}</title><circle cx="${number(x)}" cy="${number(y)}" r="${current || previewed ? 5 : 2.5}"
        class="${current ? 'current' : previewed ? 'preview' : ''}"${previewed ? ' data-role="te-preview-point"' : ''}/>
        ${rec ? `<g data-role="te-recommended-point">${label(x, y - 8, '★', 'middle', 'star')}</g>` : ''}
        ${focused ? label(x, y + 15, effortMark(point.effort), 'middle') : ''}</g>`;
    }).join('');
    const floor = focusPoint && wireframe ? path([at(focusPoint),
      project(cost(Math.log2(focusPoint.cost)), speed(focusPoint.speed!), 0)], 'guide') : '';
    const name = focused ? label(397, 16, key.model.name, 'end', 'model-name') : '';
    return `<g class="${focused ? 'focus' : 'secondary'}">${path(points.map(at))}${floor}${nodes}${name}</g>`;
  }).join('');
  return `<svg data-role="te-effort-map" data-view="${view}" class="te-effort-map" viewBox="0 0 413 184"
    role="img" aria-label="${accessible}">${grid}${axes}${annotations}${series}</svg>`;
}
