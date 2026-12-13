// SPDX-License-Identifier: MIT
import { teModelWords } from '../../strings/te/models.js';
import { crossesLabel, type Bounds, type Position, type Segment } from './chart-geometry.js';
import { effortMark } from './dot.js';
import type { ModelKey } from './quota.js';
import { escapeHTML as html } from './tape.js';

export type ModelTier = ModelKey['model']['efforts'][number];
type Locale = keyof typeof teModelWords;
type ScoredTier = ModelTier & { ability: number; cost: number };
type Point = { key: ModelKey; tier: ScoredTier };
const tiers = ['low', 'medium', 'high', 'xhigh', 'max'];
const scored = (tier: ModelTier | undefined): tier is ScoredTier =>
  !!tier && tier.ability !== null && tier.cost !== null && tier.cost > 0 && tiers.includes(tier.effort);

export const starTier = (key?: ModelKey) => key?.model.efforts.find(tier => tier.effort === key.model.recommended);
export const currentTier = (key?: ModelKey) => key?.model.efforts.find(tier => tier.effort === key.current);
export const hasModelLadder = (key?: ModelKey) => scored(currentTier(key));
const n = (value: number) => Number(value.toFixed(3));
export const modelText = (x: number, y: number, content: string, classes = '', anchor = 'start', attributes = '') =>
  `<text x="${n(x)}" y="${n(y)}" class="${classes}" text-anchor="${anchor}" ${attributes}>${content}</text>`;
export const modelRect = (x: number, y: number, width: number, height: number, classes: string) =>
  `<rect x="${n(x)}" y="${n(y)}" width="${width}" height="${height}" class="${classes}"/>`;
const circle = ([x, y]: Position, radius: number, classes: string, attributes = '') =>
  `<circle cx="${n(x)}" cy="${n(y)}" r="${radius}" class="${classes}" ${attributes}/>`;
const trace = (points: Position[], classes: string) =>
  `<polyline points="${points.map(([x, y]) => n(x) + ',' + n(y)).join(' ')}" class="${classes}"/>`;

let measure: CanvasRenderingContext2D | null | undefined;
export function modelTextWidth(text: string, weight = 500, size = 11) {
  measure ??= document.createElement('canvas').getContext('2d');
  if (!measure) return [...text].length * size;
  measure.font = `${weight} ${size}px "DM Sans", system-ui, sans-serif`;
  return measure.measureText(text).width;
}

interface Anchor { dx: number; dy: number; align: 'start' | 'middle' | 'end' }
function labelPlacer(occupied: Bounds[], segments: Segment[]) {
  return (text: string, [x, y]: Position, weight: number, anchors: readonly Anchor[]) => {
    const width = modelTextWidth(text, weight) + 4;
    for (const { dx, dy, align } of anchors) {
      const left = x + dx - (align === 'end' ? width - 2 : align === 'middle' ? width / 2 : 2);
      const box = { left, right: left + width, top: y + dy - 11, bottom: y + dy + 4 };
      if (box.left < 54 || box.right > 444 || box.top < 39 || box.bottom > 217 ||
          occupied.some(b => box.left < b.right && box.right > b.left && box.top < b.bottom && box.bottom > b.top) ||
          segments.some(segment => crossesLabel(box, segment))) continue;
      occupied.push(box);
      return { x: x + dx, y: y + dy, align };
    }
  };
}
const names: readonly Anchor[] = [
  { dx: 11, dy: 4, align: 'start' }, { dx: -11, dy: 4, align: 'end' },
  { dx: 0, dy: -14, align: 'middle' }, { dx: 0, dy: 21, align: 'middle' },
];

function plot(points: readonly Point[], reference: number, ability: string) {
  const logReference = Math.log2(reference);
  const costs = points.map(point => Math.log2(point.tier.cost) - logReference);
  const min = Math.min(-3, Math.floor(Math.min(...costs)));
  const max = Math.max(3, Math.ceil(Math.max(...costs)));
  const step = Math.max(1, Math.ceil((max - min) / 8));
  const costTicks = [...new Set([min, 0, max, ...Array.from({ length: Math.floor((max - min) / step) }, (_, i) => min + i * step)])]
    .sort((a, b) => a - b);
  const abilities = points.map(point => point.tier.ability);
  const low = Math.min(30, Math.floor(Math.min(...abilities) / 10) * 10);
  const high = Math.max(70, Math.ceil(Math.max(...abilities) / 10) * 10);
  const abilitiesStep = Math.max(10, Math.ceil((high - low) / 60) * 10);
  const xp = (log: number) => 60 + (log - min) / (max - min) * 360;
  const yp = (score: number) => 212 - (score - low) / (high - low) * 164;
  const at = ({ tier }: Point): Position => [xp(Math.log2(tier.cost) - logReference), yp(tier.ability)];
  const axis = Array.from({ length: Math.floor((high - low) / abilitiesStep) + 1 }, (_, index) => {
    const score = low + index * abilitiesStep;
    return modelRect(60, yp(score), 368, 1, 'te-model-grid') +
      modelText(50, yp(score) + 4, String(score), '', 'end', 'data-role="te-ability-tick"');
  }).join('') + costTicks.map(value => {
    const ratio = 2 ** value;
    const display = value === -3 ? '⅛' : ratio < .01 || ratio > 999 ? ratio.toExponential(0) : String(ratio);
    return modelRect(xp(value), 44, 1, 168, 'te-model-grid') +
      modelText(xp(value), 226, '×' + display, '', 'middle', 'data-role="te-cost-tick"');
  }).join('') + modelText(60, 50, ability, '', 'start', 'data-role="te-axis-label"');
  return { at, axis };
}

export function modelLineup(models: readonly ModelKey[], selected: ModelKey | undefined, baseline: ModelKey | undefined,
  preview: string | null, ladder: boolean, locale: Locale) {
  const words = teModelWords[locale];
  const view = ladder ? 'ladder' : 'lineup';
  const stars = models.flatMap(key => {
    const tier = starTier(key);
    return scored(tier) ? [{ key, tier }] : [];
  });
  const active = !ladder || !selected ? [] : selected.model.efforts.filter(scored)
    .sort((a, b) => tiers.indexOf(a.effort) - tiers.indexOf(b.effort)).map(tier => ({ key: selected, tier }));
  const base = starTier(baseline);
  const current = currentTier(selected);
  const fallback = (ladder && scored(current) ? { key: selected!, tier: current } : undefined) ?? stars[0];
  const reference = scored(base) ? base.cost : fallback?.tier.cost;
  if (!reference || !stars.length && !active.length) {
    return `<p class="te-model-empty" data-role="te-effort-map" data-view="${view}">${html(words.emptyLineup)}</p>`;
  }
  const { at, axis } = plot([...stars, ...active], reference, words.ability);
  const fallbackCaption = !scored(base) && fallback
    ? `${words.axisBaseline} ${fallback.key.model.name} ${effortMark(fallback.tier.effort)}` : '';
  let best = -Infinity;
  const frontier = ladder ? [] : [...stars].sort((a, b) => a.tier.cost - b.tier.cost || b.tier.ability - a.tier.ability)
    .filter(({ tier }) => {
      if (tier.ability <= best) return false;
      best = tier.ability;
      return true;
    });
  const guideText = ladder ? words.background : words.frontier;
  const guideY = ladder ? 200 : 62;
  const occupied: Bounds[] = [
    { left: 56, right: 65 + modelTextWidth(words.ability), top: 39, bottom: 54 },
    { left: 424 - modelTextWidth(guideText), right: 432, top: guideY - 11, bottom: guideY + 4 },
  ];
  if (fallbackCaption) occupied.push({
    left: 424 - modelTextWidth(fallbackCaption), right: 432, top: 71, bottom: 86,
  });
  const points = ladder ? [...stars.filter(point => point.key !== selected), ...active] : stars;
  for (const point of points) {
    const [x, y] = at(point);
    const ring = ladder ? active.includes(point) && (point.tier.effort === current?.effort || point.tier.effort === preview) :
      point.key === selected || point.key === baseline;
    const radius = ring ? 9 : 4;
    occupied.push({ left: x - radius, right: x + radius, top: y - radius, bottom: y + radius });
  }
  const line = (ladder ? active : frontier).map(at);
  const segments = line.slice(1).map((point, i) => [line[i]!, point] as const);
  const place = labelPlacer(occupied, segments);
  let info = '';
  let nodes = '';
  if (ladder) {
    nodes = points.map(point => {
      const { tier } = point;
      const pos = at(point);
      if (!active.includes(point)) return circle(pos, 2.5, 'te-model-background',
        `data-role="te-model-background" data-background-model="${html(point.key.model.id)}"`);
      const index = active.indexOf(point);
      const mark = effortMark(tier.effort);
      const star = tier.effort === selected?.model.recommended;
      const upper: Anchor = { dx: 0, dy: -10, align: 'middle' };
      const lower: Anchor = { dx: 0, dy: 18, align: 'middle' };
      const above = [upper, { ...upper, dy: -14 }];
      const below = [lower, { ...lower, dy: 21 }];
      const annotation = place((star ? '★' : '') + mark, pos, 500,
        index % 2 ? [...above, ...below, ...names] : [...below, ...above, ...names]);
      const detail = `${selected?.model.name} · ${mark} · ${tier.ability} · ×${(tier.cost / reference).toFixed(2)}`;
      return `<g><title>${html(detail)}</title>${circle(pos, 3.5, 'te-model-tier')}
        ${tier.effort === current?.effort ? circle(pos, 8, 'te-model-chosen current') : ''}
        ${tier.effort === preview ? circle(pos, 7, 'te-model-baseline preview', 'data-role="te-preview-point"') : ''}
        ${star ? '<g data-role="te-recommended-point">' : ''}
        ${annotation ? modelText(annotation.x, annotation.y, (star ? '<tspan class="star">★</tspan>' : '') + mark,
        'te-model-ink', annotation.align, 'data-role="te-tier-label"') : ''}${star ? '</g>' : ''}</g>`;
    }).join('');
    if (selected && active[0]) {
      const annotation = place(selected.model.name, at(active[0]), 700, [
        { dx: -8, dy: 4, align: 'end' }, { dx: -18, dy: 4, align: 'end' },
        { dx: -18, dy: -20, align: 'end' }, ...names,
      ]);
      if (annotation) info = modelText(annotation.x, annotation.y, html(selected.model.name), 'model-name te-model-ink te-model-bold', annotation.align);
    }
  } else {
    const priority = (point: Point) => point.key === selected ? 0 : point.key === baseline ? 1 : point.key.used ? 2 : 3;
    const ordered = [...points].sort((a, b) => priority(a) - priority(b));
    for (const point of ordered) {
      const { key } = point;
      if (priority(point) === 3) continue;
      const annotation = place(key.model.name, at(point), key === selected ? 700 : 500, names);
      if (annotation) info += modelText(annotation.x, annotation.y, html(key.model.name), 'model-name ' +
        (key === selected ? 'te-model-ink te-model-bold' : key === baseline ? 'te-model-ink' : 'te-model-used-label'), annotation.align);
    }
    nodes = points.map(point => {
      const { key } = point;
      const pos = at(point);
      const detail = key.model.name + ' · ' + (key.used ? words.usedPoint : words.unusedPoint);
      const width = Math.min(424, Math.ceil(modelTextWidth(detail)) + 12);
      const tipX = Math.min(436 - width, Math.max(12, pos[0] + 12));
      const tipY = pos[1] < 65 ? pos[1] + 12 : pos[1] - 28;
      return `<g role="button" tabindex="0" data-act="model-point" data-model-id="${html(key.model.id)}"
        aria-pressed="${key === selected}" aria-label="${html(detail)}" class="te-model-point">
        <title>${html(detail)}</title>${circle(pos, 9, 'te-model-hit')}
        ${circle(pos, key.used ? 3.5 : 3, key.used ? 'te-model-used' : 'te-model-unused')}
        ${key === baseline ? circle(pos, 7, 'te-model-baseline') : ''}
        ${key === selected ? circle(pos, 8, 'te-model-chosen') : ''}
        <g class="te-model-tip" aria-hidden="true">${modelRect(tipX, tipY, width, 18, '')}
          ${modelText(tipX + 6, tipY + 13, html(detail))}</g></g>`;
    }).join('');
  }
  return `<svg data-role="te-effort-map" data-view="${view}" class="te-model-chart" viewBox="0 34 448 198"
    aria-label="${ladder ? words.ladder : words.lineup}">${axis}
    <g data-role="${ladder ? 'te-ladder-trace' : 'te-frontier'}">
      ${trace(line, ladder ? 'te-model-trace' : 'te-model-frontier')}
      ${modelText(428, guideY, guideText, '', 'end')}</g>
      ${fallbackCaption ? modelText(428, 82, html(fallbackCaption), '', 'end') : ''}${nodes}${info}</svg>`;
}
