// SPDX-License-Identifier: MIT
import { comparableAcrossModels, displayEffort, shortModelName } from '../../../shared/runtime/model-display.js';
import { fitName } from './label.js';
import { teModelWords } from '../../strings/te/models.js';
import { effortMark } from './dot.js';
import { unusedEffort, type ModelKey } from './quota.js';
import { escapeHTML as html } from './tape.js';

type Locale = keyof typeof teModelWords;
type Point = { effort: string; label: string; ability: number; cost: number; speed: number | null; provisional?: boolean };
type Position = readonly [number, number];
type Annotation = { x: number; y: number; anchor: 'start' | 'middle' | 'end'; leader?: Segment; forced?: true };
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

const traceFrame = (positions: readonly Position[]): Segment[] => positions.slice(1).map((position, index) => [positions[index], position]);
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
    return [{ effort: effort.effort, label: effort.label, ability: effort.ability, cost: effort.cost, speed, provisional: effort.provisional }];
  }).sort((a, b) => tiers.indexOf(a.effort) - tiers.indexOf(b.effort));
}

/** The range fixes the grey points and rings. Selection only reserves a name. */
export function comparisonPoints(models: ModelKey[], chosen?: ModelKey, showAll = false) {
  const eligible = models.filter(key => !key.chartExcluded).flatMap(key => {
    const reference = displayEffort(key.model.efforts, key.model.recommended).effort;
    const point = modelPoints(key).find(point => point.effort === reference?.effort);
    return point ? [{ key, point }] : [];
  });
  const allUsed = eligible.filter(({ key }) => !key.unused);
  const used = showAll ? allUsed : allUsed.slice(0, 8);
  const dominates = (a: Point, b: Point) => comparableAcrossModels(a) && comparableAcrossModels(b) &&
    a.cost <= b.cost && a.ability >= b.ability - .815;
  const allUnused = eligible.filter(({ key }) => key.unused);
  const candidates = showAll ? [] : allUnused.filter(({ point }) => !allUsed.some(other => dominates(other.point, point)));
  const frontier = candidates.filter(({ point }) => comparableAcrossModels(point) && !candidates.some(other =>
    other.point !== point && dominates(other.point, point) && (other.point.cost < point.cost || other.point.ability > point.ability)));
  const rings = showAll ? allUnused : [...frontier, ...candidates.filter(candidate => !frontier.includes(candidate))]
    .slice(0, Math.max(0, 8 - allUsed.length));
  const named = allUsed.filter(({ key }) => key !== chosen).slice(0, chosen ? 7 : 8);
  return { used, rings, named: new Set(named.map(({ key }) => key)), count: models.filter(key => !key.unused && !key.chartExcluded).length };
}

export function modelMap(models: ModelKey[], chosen: ModelKey | undefined, preview: string | null, wantWireframe: boolean, locale: Locale, emptyNotice?: string, showAll = false) {
  const words = teModelWords[locale];
  const peerNames = models.map(key => key.model.name);
  const ladders = models.filter(key => !key.chartExcluded && (!wantWireframe || !key.unused || key === chosen)).map(key => {
    const points = modelPoints(key);
    const catalogueEffort = key.unused ? displayEffort(key.model.efforts, key.model.recommended).effort?.effort : null;
    const current = points.find(point => point.effort === (key.current ?? unusedEffort(key) ?? catalogueEffort));
    const tip = current?.speed != null ? current : undefined;
    return { key, points, current, tip };
  });
  const available = ladders.flatMap(group => group.points);
  const focused = ladders.find(group => group.key === chosen);
  const withSpeed = available.filter(point => point.speed !== null);
  const focusedSpeeds = focused?.points.filter(point => point.speed !== null).length ?? 0;
  // Every plotted model needs a plottable current point for its pole and rocket.
  const allPlottedHaveTips = ladders.every(({ points, tip }) => points.length === 0 || tip !== undefined);
  const wireframe = wantWireframe && withSpeed.length > 0 && allPlottedHaveTips &&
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
  if (!available.length || emptyNotice) {
    const empty = !models.length ? words.noModels : models.some(key => key.model.efforts.length) ? words.noChart : words.empty;
    return { ...metadata, legend: '', hint: '',
      html: `<p class="te-muted" data-role="te-effort-map" data-view="${view}">${html(emptyNotice ?? empty)}</p>` };
  }

  const comparison = comparisonPoints(models, chosen, showAll);
  const flatPoints = [...comparison.rings, ...comparison.used.filter(({ key }) => key !== chosen)];
  const points = wireframe ? withSpeed : [...flatPoints.map(({ point }) => point), ...focused?.points ?? []];
  if (!points.length) return { ...metadata, legend: '', hint: '', html: `<p class="te-muted" data-role="te-effort-map" data-view="${view}">${html(emptyNotice ?? words.empty)}</p>` };
  const base = wireframe ? focused?.current?.cost : chosen && displayEffort(chosen.model.efforts, chosen.model.recommended).effort?.cost;
  const reference = base ?? Math.min(...points.map(point => point.cost));
  const relative = (point: Point) => Math.log2(point.cost) - Math.log2(reference);
  const tickCost = costTicks.map(Math.log2);
  // The signed drawing's cost span (log2 -2.2 to 3.3) is kept, and widened only when a model lies outside it.
  const lowCost = Math.min(-2.2, ...points.map(relative)) - (points.some(point => relative(point) < -2.2) ? .15 : 0);
  const highCost = Math.max(3.3, ...points.map(relative)) + (points.some(point => relative(point) > 3.3) ? .15 : 0);
  const cost = (value: number) => (value - lowCost) / (highCost - lowCost);
  const abilities = points.map(point => point.ability);
  const lowAbility = Math.min(...abilities) - 2, highAbility = Math.max(...abilities) + 1;
  // Round steps and no more lines than the prototype's three.
  const step = [1, 2, 5, 10, 20, 25, 50, 100].find(size =>
    Math.floor(highAbility / size) - Math.ceil(lowAbility / size) + 1 <= 3) ?? 100;
  const tickAbility = Array.from({ length: Math.max(0, Math.floor(highAbility / step) - Math.ceil(lowAbility / step) + 1) },
    (_, i) => (Math.ceil(lowAbility / step) + i) * step);
  const ability = (value: number) => (value - lowAbility) / (highAbility - lowAbility);
  const speed = axis(withSpeed.map(point => point.speed!));
  // D26 map19 and map3d19 coordinates, less the 30 px of glass padding and the 40 px title: this drawing owns the whole 413 × 192 area.
  const project = (x: number, y: number, z: number): Position => wireframe ?
    [26 + 260 * x + 92 * y, 166 - 50 * y - 105 * z] : [38 + 362 * x, 160 - 142 * z];
  const at = (point: Point, height = ability(point.ability)) =>
    project(cost(relative(point)), wireframe ? speed(point.speed!) : 0, height);
  const guide = 'class="guide"';
  const axisLabel = 'data-role="te-axis-label"';
  const frame: Position[] = wireframe ? [project(0, 0, 1.05), project(0, 0, 0)] : [[30, 6], [30, 160], [400, 160]];
  const axes = path(frame, 'class="axis"') +
    (wireframe ? path([project(0, 0, 0), project(1, 0, 0), project(1, 1, 0), project(0, 1, 0), project(0, 0, 0)], 'class="guide"') +
      label(32, 60, words.ability, axisLabel) +
      label(156, 181, words.costAxis, axisLabel + ' text-anchor="middle"') +
      label(374, 110, words.speed, axisLabel + ' text-anchor="end"') :
      label(36, 14, words.ability, axisLabel));
  const grid = wireframe ? Array.from({ length: 6 }, (_, i) => {
    const v = i / 5;
    return path([project(v, 0, 0), project(v, 1, 0)], guide) + path([project(0, v, 0), project(1, v, 0)], guide);
  }).join('') : tickCost.map((value, i) => {
    const x = cost(value), [px] = project(x, 0, 0);
    return path([[px, 18], [px, 160]], guide) + label(px, 174, '×' + costTicks[i], 'text-anchor="middle" data-role="te-cost-tick"');
  }).join('') + tickAbility.map(value => {
    const y = project(0, 0, ability(value))[1];
    return path([[30, y], [400, y]], guide) + label(24, y + 3.5, String(value), 'text-anchor="end" data-role="te-ability-tick"');
  }).join('');

  const segments: Segment[] = traceFrame(frame);
  const traceSegments = (positions: Position[]): Segment[] =>
    positions.slice(1).map((position, index) => [positions[index], position]);
  let frontier = '';
  let frontierPositions: Position[] = [];
  // Ruling 1216 A7: with one model on the chart its best-value boundary is the model's own line, so none is drawn or named.
  // A model with only provisional points is not one of them.
  const others = comparison.used.filter(({ key }) => key !== chosen).map(({ point }) => point).filter(comparableAcrossModels);
  const own = (focused?.points ?? []).filter(comparableAcrossModels);
  if (!wireframe && others.length + Number(own.length > 0) > 1) {
    let best = -Infinity;
    const boundary = [...others, ...own]
      .sort((a, b) => a.cost - b.cost || b.ability - a.ability).filter(point => {
      if (point.ability <= best) return false;
      best = point.ability;
      return true;
    });
    const positions = boundary.map(point => at(point));
    segments.push(...traceSegments(positions));
    frontierPositions = positions;
  }
  const seriesData = ladders.map(({ key, points, tip }) => ({
    key, shown: wireframe ? points.filter(point => point.speed !== null) : key === chosen ? points : [], tip: wireframe ? tip : undefined,
  }))
    .filter(group => group.shown.length > 0)
    .sort((a, b) => Number(b.key === chosen) - Number(a.key === chosen));
  const tracks = new Map(seriesData.map(({ key, shown, tip }) => {
    const positions = shown.map(point => at(point));
    const trace = traceSegments(positions);
    // 3D: one pole per model, from the floor to the top of its current tier (D26 map3d19).
    if (tip) trace.push([at(tip, 0), at(tip)]);
    return [key, trace.length ? trace : [[positions[0], positions[0]] as Segment]];
  }));
  for (const track of tracks.values()) segments.push(...track);
  const occupied: Bounds[] = wireframe ? [
    { left: 31, right: 92, top: 49, bottom: 64 },
    { left: 120, right: 192, top: 170, bottom: 185 },
    { left: 330, right: 378, top: 99, bottom: 114 },
  ] : [
    { left: 35, right: 98, top: 3, bottom: 18 },
  ];
  const axisWords = [...occupied];
  for (const point of points) {
    const [x, y] = at(point);
    const radius = focused?.points.includes(point) && (point.effort === (chosen?.current ?? unusedEffort(chosen)) || point.effort === preview) ? 7 : 5;
    occupied.push({ left: x - radius, right: x + radius, top: y - radius, bottom: y + radius });
  }
  // The signed 3D view (D26 map3d19) sets a small rocket on the top of each model's pole, at its current tier.
  for (const { key, tip } of seriesData) {
    if (!tip) continue;
    const [x, y] = at(tip);
    if (!unusedEffort(key)) occupied.push({ left: x - 7, right: x + 7, top: y - 18, bottom: y - 2 });
    const [floorX, floorY] = at(tip, 0);
    occupied.push({ left: floorX - 6, right: floorX + 6, top: floorY - 3, bottom: floorY + 3 });
  }
  const joins: Segment[] = [];
  // Ruling 1216c 3: a forced name may cross a line but never text. The boxes of text (axis words, ticks, placed labels) are kept apart from point circles and rockets.
  const textBoxes = new Set<Bounds>(axisWords);
  function place(text: string, point: Point, key: ModelKey, name: boolean, tight = false): Annotation | undefined {
    const origin = at(point);
    const [x, y] = origin;
    const metrics = labelMetrics(text, name);
    const { width } = metrics;
    const ascent = tight ? metrics.ascent : 11;
    const descent = tight ? metrics.descent : 4;
    const focus = key === chosen;
    const radius = focus && (point.effort === (key.current ?? unusedEffort(key)) || point.effort === preview) ? 7 : 5;
    const own = tracks.get(key) ?? [];
    const foreign = [...tracks].filter(([other]) => other !== key).flatMap(([, trace]) => trace);
    if (name && !focus && wireframe && (own.every(([start, end]) => distance(start, end) < .15) ||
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
      if (gap > 12 || box.left < (wireframe ? 4 : 32) || box.right > 409 ||
          box.top < 3 || box.bottom > (wireframe ? 189 : 158) ||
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
      textBoxes.add(reservation);
      return { x: labelX, y: labelY, anchor, leader };
    }
    // The point's tooltip remains available when its nearby positions are occupied.
  }
  type Candidate = readonly [number, number, 'start' | 'middle' | 'end'];
  /** D26 LB.best: take the first free candidate. The flat selected name may cross lines while respecting text and chart bounds. */
  function placeBox(text: string, candidates: readonly Candidate[], name: boolean, fallback: 'omit' | 'clear' | 'first' = 'omit'): Annotation | undefined {
    const { width } = labelMetrics(text, name);
    const rects = candidates.map(([x, y, anchor]) => {
      const left = anchor === 'end' ? x - width : anchor === 'middle' ? x - width / 2 : x;
      return { x, y, anchor, box: { left: left - .5, right: left + width + .5, top: y - 11, bottom: y + 4 } };
    });
    const free = ({ box }: typeof rects[number]) => box.left >= (wireframe ? 4 : 32) && box.right <= 409 && box.top >= 3 && box.bottom <= (wireframe ? 189 : 158) &&
      !occupied.some(other => box.left < other.right && box.right > other.left && box.top < other.bottom && box.bottom > other.top) &&
      !segments.some(segment => crossesLabel(box, segment)) && !joins.some(segment => crossesLabel(box, segment));
    const freePlace = rects.find(free);
    const clear = ({ box }: typeof rects[number]) => box.left >= (wireframe ? 4 : 32) && box.right <= 409 && box.top >= 3 && box.bottom <= (wireframe ? 189 : 158) &&
      ![...textBoxes].some(other => box.left < other.right && box.right > other.left && box.top < other.bottom && box.bottom > other.top);
    const chosenPlace = freePlace ?? (fallback === 'omit' ? undefined : rects.find(clear)) ?? (fallback === 'first' ? rects[0] : undefined);
    if (!chosenPlace) return;
    occupied.push(chosenPlace.box);
    textBoxes.add(chosenPlace.box);
    return { x: chosenPlace.x, y: chosenPlace.y, anchor: chosenPlace.anchor, ...(freePlace ? {} : { forced: true as const }) };
  }
  // 3D: each model names itself beside the top of its pole with its current tier (D26 map3d19, focus first).
  const tierSuffix = (key: ModelKey) => {
    const effort = unusedEffort(key) ?? (wireframe ? key.current : null);
    return effort ? ' ' + (effort === key.model.recommended ? '★' : '') + effortMark(effort) : '';
  };
  // Leave room on either side of a marker for the label gap.
  const labelWidth = (409 - 32) / 2 - 12;
  const labels = new Map(seriesData.map(({ key }) => [
    key, fitName(shortModelName(key.model.name, peerNames), tierSuffix(key), text => labelMetrics(text, true).width <= labelWidth),
  ]));
  const names = new Map<ModelKey, Annotation>();
  for (const { key, tip } of seriesData) {
    if (!tip) continue;
    const [x, y] = at(tip);
    const layout = placeBox(labels.get(key)!, [[x + 10, y - 8, 'start'], [x - 10, y - 8, 'end'], [x, y - 21, 'middle'], [x + 10, y + 6, 'start'],
      [x - 10, y + 6, 'end'], [x + 10, y - 20, 'start'], [x - 10, y - 20, 'end']], key === chosen, key === chosen ? 'first' : 'omit');
    if (layout) names.set(key, layout);
  }
  const tiersByPoint = new Map<Point, Annotation>();
  const ranking = (point: Point) => point.effort === chosen?.current ? 0 : point.effort === chosen?.model.recommended ? 1 :
    point.effort === preview ? 2 : 3;
  const selectedSeries = seriesData.find(({ key }) => key === chosen);
  // Ruling 1216c 3, the order of text: the current tier and the star first, then the selected model's name, then the other tiers (one that would touch the name is not drawn).
  const placeTiers = (list: Point[]) => {
    if (!chosen) return;
    for (const point of list) {
      if (wireframe && point.effort === chosen.current) continue;
      const caption = (point.effort === chosen.model.recommended ? '★' : '') + effortMark(point.effort);
      // Reserve the full text line normally. A priority mark can use its measured ink in tighter trace gaps.
      const layout = place(caption, point, chosen, false) ??
        (ranking(point) < 2 ? place(caption, point, chosen, false, true) : undefined);
      if (layout) tiersByPoint.set(point, layout);
    }
  };
  const orderedTiers = selectedSeries ? [...selectedSeries.shown].sort((a, b) => ranking(a) - ranking(b)) : [];
  placeTiers(orderedTiers.filter(point => point.effort === chosen?.current || point.effort === chosen?.model.recommended));
  // Ruling 1216 A4: the selected model's name is always on the flat chart. The line's tail first, then every other point from the back,
  // and when nothing is free a place that crosses a line but touches no text is taken (a grey line's name then gives way, because the place is reserved).
  let selectedName: Annotation | undefined;
  let selectedLabel = chosen ? shortModelName(chosen.model.name, peerNames) + tierSuffix(chosen) : '';
  const selectedShown = selectedSeries?.shown;
  if (!wireframe && chosen && selectedShown?.length) {
    const fallbackPoint = selectedShown.find(point => point.effort === unusedEffort(chosen));
    if (fallbackPoint) selectedName = place(selectedLabel, fallbackPoint, chosen, true);
    for (let index = selectedShown.length - 1; index >= 0 && !selectedName; index--) selectedName = place(selectedLabel, selectedShown[index], chosen, true);
    if (!selectedName) {
      const forcedPlaces = [...selectedShown].reverse().flatMap((point): Candidate[] => {
        const [x, y] = at(point);
        return [[x + 9, y - 8, 'start'], [x - 9, y - 8, 'end'], [x, y - 14, 'middle'], [x + 9, y + 14, 'start'], [x - 9, y + 14, 'end'], [x, y + 20, 'middle']];
      });
      selectedName = placeBox(selectedLabel, forcedPlaces, true, 'clear');
      if (!selectedName) {
        const graphemes = Array.from(new Intl.Segmenter(locale).segment(selectedLabel), part => part.segment);
        // At this stage only two priority tier labels can occupy this row. Give the shortened name
        // three well-spaced positions if the candidates beside the trace are crowded.
        const shortenedPlaces: Candidate[] = [...forcedPlaces, [48, 148, 'middle'], [220, 148, 'middle'], [393, 148, 'middle']];
        do {
          graphemes.pop();
          selectedLabel = graphemes.join('').trimEnd() + '…';
          selectedName = placeBox(selectedLabel, shortenedPlaces, true, 'clear');
        } while (!selectedName && graphemes.length);
      }
    }
  }
  placeTiers(orderedTiers.filter(point => point.effort !== chosen?.current && point.effort !== chosen?.model.recommended));
  const leaderHTML = (layout: Annotation) => layout.leader ? path(layout.leader, 'class="te-label-leader" aria-hidden="true"') : '';
  const anchorHTML = ({ anchor }: Annotation) => 'text-anchor="' + anchor + '"';
  const series = seriesData.map(({ key, shown, tip }) => {
    const focus = key === chosen;
    const nodes = shown.map(point => {
      const [x, y] = at(point);
      const recommended = focus && point.effort === key.model.recommended;
      const current = focus && point.effort === key.current;
      const previewed = focus && preview === point.effort && !current;
      const detail = key.model.name + ' · ' + point.label + ' · ' + point.ability + ' · ×' + number(point.cost / reference);
      const caption = (recommended ? '<tspan class="star">★</tspan>' : '') + html(effortMark(point.effort));
      const layout = focus ? tiersByPoint.get(point) : undefined;
      const selectedPoint = !wireframe && focus && comparison.used.some(entry => entry.key === key && entry.point.effort === point.effort);
      const annotation = layout ? leaderHTML(layout) +
        label(layout.x, layout.y, caption, anchorHTML(layout) + ' data-role="te-tier-label"') : '';
      // 3D keeps the tier points of the selected model only; its current tier is the pole, not a ring.
      const unused = point.effort === unusedEffort(key);
      if (wireframe && !focus && !unused) return '';
      const ring = wireframe ? previewed || unused : current || previewed || unused;
      return `<g><title>${html(detail)}</title>
        <circle cx="${number(x)}" cy="${number(y)}" r="${ring ? (wireframe ? 7 : 6.5) : wireframe ? 2.2 : 2.7}"
          class="${current && !wireframe ? 'current' : previewed ? 'preview' : unused ? 'unused' : selectedPoint ? 'used-model' : ''}"${selectedPoint ? ' data-role="te-selected-used-point"' : ''}${previewed ? ' data-role="te-preview-point"' : ''}/>
        ${recommended ? '<g data-role="te-recommended-point">' : ''}${annotation}${recommended ? '</g>' : ''}</g>`;
    }).join('');
    const printed = !wireframe && focus ? selectedLabel : labels.get(key)!;
    const full = key.model.name + tierSuffix(key);
    const position = wireframe ? names.get(key) : focus ? selectedName : place(printed, shown.find(point => point.effort === unusedEffort(key)) ?? shown[shown.length - 1], key, true);
    const name = position ? leaderHTML(position) + label(position.x, position.y, html(printed) +
      (printed === full ? '' : `<title>${html(full)}</title>`),
      'class="model-name"' + (printed === full ? '' : ` aria-label="${html(full)}"`) +
      (position.forced ? ' data-forced="true"' : '') + ' ' + anchorHTML(position)) : '';
    const [tipX, tipY] = tip ? at(tip) : [0, 0];
    const [floorX, floorY] = tip ? at(tip, 0) : [0, 0];
    const pole = tip ? `<polyline class="te-pole" points="${number(floorX)},${number(floorY)} ${number(tipX)},${number(tipY)}"/>
      <ellipse class="te-floor" cx="${number(floorX)}" cy="${number(floorY)}" rx="6" ry="2.2"/>` : '';
    const rocket = tip && !unusedEffort(key) ? `<g class="te-rocket" data-role="te-rocket" transform="translate(${number(tipX)} ${number(tipY - 9)}) scale(.9)" aria-hidden="true">
      <path d="M0-8.2C2.8-6.2 4.05-2.7 4.05 1.25V5.9H-4.05V1.25C-4.05-2.7-2.8-6.2 0-8.2Z"/>
      <path d="M-4.05 1.5-6.25 4.8V7L-4.05 6.1M4.05 1.5 6.25 4.8V7L4.05 6.1"/></g>` : '';
    return `<g class="${focus ? 'focus' : 'secondary'}">${pole}${path(shown.map(point => at(point)))}${nodes}${rocket}${name}</g>`;
  }).join('');
  const firstTarget = flatPoints.filter(({ key }) => key !== chosen)
    .reduce<typeof flatPoints[number] | undefined>((first, entry) => !first || entry.point.cost < first.point.cost ? entry : first, undefined);
  const markers = wireframe ? '' : flatPoints.map(entry => {
    const { key, point } = entry;
    const [x, y] = at(point);
    let caption = fitName(shortModelName(key.model.name, peerNames), '', text => labelMetrics(text, true).width <= labelWidth);
    let layout: Annotation | undefined;
    if (!key.unused && comparison.named.has(key)) {
      const candidates: Candidate[] = [[x + 8, y - 7, 'start'], [x - 8, y + 14, 'end'], [x, y - 14, 'middle'],
        [x - 8, y - 7, 'end'], [x + 8, y + 14, 'start'], [x, y + 20, 'middle'],
        ...[-10, -5, 0, 5, 10].flatMap((offset): Candidate[] =>
          [[x + 10, y + offset, 'start'], [x - 10, y + offset, 'end'], [x + offset, y - 9, 'middle'], [x + offset, y + 17, 'middle']])];
      layout = place(caption, point, key, true) ?? placeBox(caption, candidates, true, 'clear');
      const graphemes = Array.from(new Intl.Segmenter(locale).segment(caption), part => part.segment);
      while (!layout && graphemes.length > 1) {
        graphemes.pop();
        caption = graphemes.join('').trimEnd() + '…';
        layout = placeBox(caption, candidates, true, 'clear');
      }
    }
    const name = layout ? leaderHTML(layout) + label(layout.x, layout.y, html(caption), 'class="model-name" aria-label="' + html(key.model.name) + '" ' + (layout.forced ? 'data-forced="true" ' : '') + anchorHTML(layout)) : '';
    const detail = key.model.name + ' · ' + (key.unused ? words.unused : words.used) + ' · ' + words.ability + ' ' + point.ability + ' · ' + words.costAxis + ' ×' + number(point.cost / reference) + ' · ' + words.speed + ' ' + (point.speed === null ? '—' : number(point.speed * 60) + ' ' + words.speedUnit);
    const interaction = key === chosen ? 'data-role="te-selected-model-ring"' :
      `data-role="te-model-point" data-model-id="${html(key.model.id)}" data-act="chart-model:${models.indexOf(key)}" data-cost="${point.cost}" tabindex="${entry === firstTarget ? 0 : -1}" role="button" aria-label="${html(detail)}"`;
    return `<g class="secondary" ${interaction}><g><title>${html(detail)}</title><circle class="${key.unused ? 'unused-model' : 'used-model'}" cx="${number(x)}" cy="${number(y)}" r="2.5"/></g>${name}</g>`;
  }).join('');
  const selectedReference = focused?.points.find(point => point.effort === displayEffort(chosen!.model.efforts, chosen!.model.recommended).effort?.effort);
  const cross = !wireframe && selectedReference ? path([[30, at(selectedReference)[1]], [400, at(selectedReference)[1]]], 'class="axis" data-role="te-selected-cross"') : '';
  if (frontierPositions.length) {
    // The label sits on the line, at the best-value end first (D26 map19).
    const candidates = [...frontierPositions].reverse().flatMap(([x, y]): Candidate[] => [[x - 6, y - 8, 'end'], [x + 6, y + 14, 'start'], [x - 6, y + 14, 'end']]);
    const layout = placeBox(words.frontier, candidates, false) ?? placeBox(words.frontier, [[395, 24, 'end'], [395, 40, 'end'], [395, 56, 'end']], false, 'clear');
    frontier = `<g data-role="te-frontier">${path(frontierPositions, 'class="frontier"')}${layout ?
      label(layout.x, layout.y, words.frontier, anchorHTML(layout) + ' data-role="te-frontier-label"') : ''}</g>`;
  }

  return { ...metadata, html: `<svg data-role="te-effort-map" data-view="${view}" class="te-effort-map" viewBox="0 0 413 192"
    role="${wireframe || !firstTarget ? 'img' : 'group'}" aria-label="${html(words.chartName(wireframe ? words.wireframe : words.ladder, chosen?.model.name ?? '', preview ?? chosen?.current ?? unusedEffort(chosen) ?? '', chosen?.model.recommended ?? '') + (wireframe ? '' : ' · ' + words.pointSummary(comparison.count, comparison.rings.length)))}">${grid}${axes}${cross}${frontier}${markers}${series}</svg>` };
}
