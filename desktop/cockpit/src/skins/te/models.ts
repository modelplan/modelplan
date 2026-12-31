// SPDX-License-Identifier: MIT
import { comparableAcrossModels, shortModelName } from '../../../shared/runtime/model-display.js';
import { fitName } from './label.js';
import { comparisonOf, hasPlotValues, plottable, pointEffort, tiers, type ModelFacts } from './models-entry.js';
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
/** #2098 (third design review): the lit model's name is 14 px bold, every other label 11 (deck.css says the same). */
const LIT_NAME = 14;
const drop = (size: number) => size > 11 ? 5 : 4;
function labelMetrics(text: string, name: boolean, size = 11) {
  labelMeasure ??= document.createElement('canvas').getContext('2d');
  if (!labelMeasure) return { width: [...text].length * size, ascent: size, descent: drop(size) };
  labelMeasure.font = `${name ? 700 : 500} ${size}px "DM Sans", system-ui, sans-serif`;
  const metrics = labelMeasure.measureText(text);
  return { width: metrics.width, ascent: Math.ceil(metrics.actualBoundingBoxAscent) + .75,
    descent: Math.ceil(metrics.actualBoundingBoxDescent) + .75 };
}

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

function modelPoints(key: ModelKey, compared?: string | null): Point[] {
  const levels = key.model.efforts.filter(plottable);
  let order: readonly string[] = tiers;
  // Extend only an existing flat ladder. The folded comparison and 3D use the five chart tiers.
  if (levels.length && compared && !tiers.includes(compared)) {
    const baseline = key.model.efforts.find(level => level.effort === compared);
    if (baseline && hasPlotValues(baseline)) {
      levels.push(baseline);
      order = key.ladder?.efforts ?? key.model.efforts.map(level => level.effort);
    }
  }
  return levels.map(effort => {
    const speed = effort.time !== null && effort.time > 0 ? 1 / effort.time : null;
    return { effort: effort.effort, label: effort.label, ability: effort.ability, cost: effort.cost, speed, provisional: effort.provisional };
  }).sort((a, b) => order.indexOf(a.effort) - order.indexOf(b.effort));
}

/** The entry view's points (#2098): every used model, the rings and the eight names, from the slice 1 function. */
export function comparisonPoints(models: ModelKey[], chosen?: ModelKey, showAll = false, facts?: ModelFacts) {
  const { mode, base, points } = comparisonOf(models, chosen?.model.id, showAll, facts);
  const keys = new Map(models.filter(key => !key.chartExcluded).map(key => [key.model.id, key]));
  const entries = points.map(({ modelId, effort, label, ability, cost, time, provisional, used, named, answer }) => {
    const key = keys.get(modelId)!;
    const point: Point = { effort, label, ability, cost, speed: time === null ? null : 1 / time, provisional };
    return { key, point, used, named, answer, lit: key === chosen && effort === base?.effort };
  });
  return { mode, used: entries.filter(entry => entry.used), rings: entries.filter(entry => !entry.used),
    named: new Set(entries.filter(entry => entry.named).map(entry => entry.key)),
    count: models.filter(key => !key.unused && !key.chartExcluded).length };
}

/** The unstarred fallback tier, taken only from the levels the chart can plot. */
const referenceEffort = (key: ModelKey | undefined) => key && unusedEffort(key) ? pointEffort(key) ?? null : null;

/** Both views start with the comparison's models. A single model can contribute several levels. */
function ladderPlan(models: ModelKey[], chosen: ModelKey | undefined, comparison: ReturnType<typeof comparisonPoints>, unfolded: boolean) {
  const drawn = new Set([...comparison.used, ...comparison.rings].map(entry => entry.key));
  const ladders = models.filter(key => drawn.has(key) || key === chosen && !key.chartExcluded).map(key => {
    const points = modelPoints(key, unfolded && key === chosen ? key.base : null);
    const reference = points.find(point => point.effort === pointEffort(key));
    const current = points.find(point => point.effort === (key.current ?? referenceEffort(key)));
    // An unlit catalogue model stands at its published reference tier, without a current-use pole.
    const catalogue = key.unused && key !== chosen && reference;
    return { key, points, shown: catalogue ? [catalogue] : points, tip: catalogue ? undefined : current };
  });
  const available = ladders.flatMap(group => group.points);
  const focused = ladders.find(group => group.key === chosen);
  // #3292: a point with no published speed stands on the floor of the speed axis, so it takes no view away.
  return { ladders, available, focused };
}

export function modelMap(models: ModelKey[], chosen: ModelKey | undefined, preview: string | null, wantWireframe: boolean, locale: Locale, emptyNotice?: string, showAll = false, facts?: ModelFacts, height = 192) {
  const words = teModelWords[locale];
  const peerNames = models.map(key => key.model.name);
  const comparison = comparisonPoints(models, chosen, showAll, facts);
  const unfolded = !wantWireframe && (facts?.unfolded ?? preview !== null);
  const { ladders, available, focused } = ladderPlan(models, chosen, comparison, unfolded);
  const wireframe = wantWireframe && available.length > 0;
  const threeD = !wantWireframe && !emptyNotice && available.length > 0;
  const view = wireframe ? 'wireframe' : 'ladder';
  const metadata = {
    wireframe,
    threeD,
    hasCatalogue: ladders.some(({ key }) => key.unused),
    // Whether the 3D view draws an open mark, which the page's mark legend then names.
    speedless: wireframe && ladders.some(({ shown }) => shown.some(point => point.speed === null)),
    legend: wireframe ? words.wireframeLegend : words.ladderLegend,
    hint: wireframe ? words.seeFlat : threeD ? words.see3D : words.compareHint,
  };
  // A legend or hint explains something drawn; with no point to draw (no subscription, or nothing scored) there is none (#1850).
  if (!available.length || emptyNotice && !wireframe) {
    const empty = !models.length ? words.noModels : models.some(key => key.model.efforts.length) ? words.noChart : words.empty;
    return { ...metadata, legend: '', hint: '',
      html: `<p class="te-muted" data-role="te-effort-map" data-view="${view}">${html(emptyNotice ?? empty)}</p>` };
  }

  // #2098: on entry the page compares models, so no line is drawn and the lit one is a point like the others, only larger.
  // The knob unfolds its levels.
  const entry = !wireframe && !unfolded;
  // Unfolded, the lit model's line draws its levels, so no ring or name of a level stays under it (#2887: one mark each).
  const flatPoints = [...comparison.rings.filter(({ key }) => entry || comparison.mode !== 'levels' || key !== chosen),
    ...comparison.used.filter(({ key }) => entry || key !== chosen)]
    .sort((a, b) => Number(entry && a.lit) - Number(entry && b.lit));
  const lit = entry ? flatPoints.find(point => point.lit) : undefined;
  // The lit model's levels stay inside the axes while folded, so no point moves when the knob unfolds them.
  const points = wireframe ? ladders.flatMap(group => group.shown) : [...flatPoints.map(({ point }) => point), ...focused?.points ?? []];
  if (!points.length) return { ...metadata, legend: '', hint: '', html: `<p class="te-muted" data-role="te-effort-map" data-view="${view}">${html(emptyNotice ?? words.empty)}</p>` };
  const base = wireframe ? focused?.tip?.cost : chosen && modelPoints(chosen).find(point => point.effort === pointEffort(chosen))?.cost;
  const reference = base ?? Math.min(...points.map(point => point.cost));
  const relative = (point: Point) => Math.log2(point.cost) - Math.log2(reference);
  const tickCost = costTicks.map(Math.log2);
  // The signed drawing's cost span (log2 -2.2 to 3.3) is kept, and widened only when a model lies outside it.
  const lowCost = Math.min(-2.2, ...points.map(relative)) - (points.some(point => relative(point) < -2.2) ? .15 : 0);
  const highCost = Math.max(3.3, ...points.map(relative)) + (points.some(point => relative(point) > 3.3) ? .15 : 0);
  const cost = (value: number) => (value - lowCost) / (highCost - lowCost);
  const abilities = points.map(point => point.ability);
  // Keep the lower tick strip and the 10 px gap under the lowest point at every height.
  const axisY = height - 32, plotHeight = axisY - 18;
  const floor = wireframe ? 0 : 10 / plotHeight, highAbility = Math.max(...abilities) + 1;
  const lowAbility = Math.min(...abilities) - Math.max(2, floor * (highAbility - Math.min(...abilities)) / (1 - floor));
  // Round steps and no more lines than the prototype's three.
  const step = [1, 2, 5, 10, 20, 25, 50, 100].find(size =>
    Math.floor(highAbility / size) - Math.ceil(lowAbility / size) + 1 <= 3) ?? 100;
  const tickAbility = Array.from({ length: Math.max(0, Math.floor(highAbility / step) - Math.ceil(lowAbility / step) + 1) },
    (_, i) => (Math.ceil(lowAbility / step) + i) * step);
  const ability = (value: number) => (value - lowAbility) / (highAbility - lowAbility);
  const speed = axis(points.flatMap(point => point.speed ?? []));
  // D26 map19 and map3d19 keep the same horizontal span. Only the vertical projection changes.
  const floorY = height - 26, rise = (floorY - 11) / 155;
  const abilityY = floorY - 106 * rise, speedY = floorY - 56 * rise;
  const labelBottom = wireframe ? height - 3 : axisY - 2;
  const project = (x: number, y: number, z: number): Position => wireframe ?
    [26 + 260 * x + 92 * y, floorY - (50 * y + 105 * z) * rise] : [38 + 362 * x, axisY - plotHeight * z];
  const at = (point: Point, height = ability(point.ability)) =>
    project(cost(relative(point)), wireframe && point.speed !== null ? speed(point.speed) : 0, height);
  // In 3D a line goes to no point without a speed, and across none: it breaks there.
  const runs = (shown: Point[]) => wireframe ? shown.reduce<Point[][]>((all, point) => {
    if (point.speed === null) all.push([]);
    else all[all.length - 1]!.push(point);
    return all;
  }, [[]]).filter(run => run.length > 1) : [shown];
  const guide = 'class="guide"';
  const axisLabel = 'data-role="te-axis-label"';
  const frame: Position[] = wireframe ? [project(0, 0, 1.05), project(0, 0, 0)] : [[30, 6], [30, axisY], [400, axisY]];
  const axes = path(frame, 'class="axis"') +
    (wireframe ? path([project(0, 0, 0), project(1, 0, 0), project(1, 1, 0), project(0, 1, 0), project(0, 0, 0)], 'class="guide"') +
      label(32, abilityY, words.ability, axisLabel) +
      label(156, floorY + 15, words.costAxis, axisLabel + ' text-anchor="middle"') +
      label(374, speedY, words.speed, axisLabel + ' text-anchor="end"') :
      label(36, 14, words.ability, axisLabel));
  const grid = wireframe ? Array.from({ length: 6 }, (_, i) => {
    const v = i / 5;
    return path([project(v, 0, 0), project(v, 1, 0)], guide) + path([project(0, v, 0), project(1, v, 0)], guide);
  }).join('') : tickCost.map((value, i) => {
    const x = cost(value), [px] = project(x, 0, 0);
    return path([[px, 18], [px, axisY]], guide) + label(px, axisY + 14, '×' + costTicks[i], 'text-anchor="middle" data-role="te-cost-tick"');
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
  const others = comparison.used.filter(({ key }) => entry || key !== chosen).map(({ point }) => point).filter(comparableAcrossModels);
  const own = entry ? [] : (focused?.points ?? []).filter(comparableAcrossModels);
  // On entry there is no best-value line: the lit model's cross and the corner words say which way is better.
  if (!wireframe && !entry && others.length + Number(own.length > 0) > 1) {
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
  const seriesData = ladders.map(({ key, points, shown, tip }) => ({
    key, shown: wireframe ? shown : !entry && key === chosen ? points : [],
    tip: wireframe ? tip : undefined,
  }))
    .filter(group => group.shown.length > 0)
    .sort((a, b) => Number(b.key === chosen) - Number(a.key === chosen));
  const tracks = new Map(seriesData.map(({ key, shown, tip }) => {
    const trace = runs(shown).flatMap(run => traceSegments(run.map(point => at(point))));
    // 3D: one pole per model, from the floor to the top of its current tier (D26 map3d19).
    if (tip) trace.push([at(tip, 0), at(tip)]);
    return [key, trace.length ? trace : [[at(shown[0]!), at(shown[0]!)] as Segment]];
  }));
  for (const track of tracks.values()) segments.push(...track);
  const occupied: Bounds[] = wireframe ? [
    { left: 31, right: 92, top: abilityY - 11, bottom: abilityY + 4 },
    { left: 120, right: 192, top: floorY + 4, bottom: floorY + 19 },
    { left: 330, right: 378, top: speedY - 11, bottom: speedY + 4 },
  ] : [
    { left: 35, right: 98, top: 3, bottom: 18 },
  ];
  const axisWords = [...occupied];
  // The dotted cross through the lit point: above it is stronger, left of it cheaper.
  const litReference = focused?.points.find(point => point.effort === pointEffort(chosen!));
  const crossPoint = wireframe ? undefined : entry ? lit?.point : litReference;
  const crossLines: Segment[] = crossPoint ? [[[30, at(crossPoint)[1]], [400, at(crossPoint)[1]]],
    [[at(crossPoint)[0], 18], [at(crossPoint)[0], axisY]]] : [];
  if (entry) segments.push(...crossLines);
  // Ruling 1216c 3: a forced name may cross a line but never text. The boxes of text (axis words, ticks, placed labels) are kept apart from point circles and rockets.
  const textBoxes = new Set<Bounds>(axisWords);
  // The corner words stand beside the ability axis when they end before the cross.
  let corner = '';
  if (entry && crossPoint) {
    const from = 36 + labelMetrics(words.ability, false).width + 14, end = from + labelMetrics(words.uphill, false).width;
    if (end < at(crossPoint)[0] - 4) {
      corner = label(from, 14, words.uphill, 'data-role="te-uphill"');
      occupied.push({ left: from, right: end, top: 3, bottom: 18 });
      axisWords.push({ left: from, right: end, top: 3, bottom: 18 });
      textBoxes.add(axisWords[axisWords.length - 1]!);
    }
  }
  const drawn = wireframe ? points : [...flatPoints.map(({ point }) => point), ...entry ? [] : focused?.points ?? []];
  for (const point of drawn) {
    const [x, y] = at(point);
    const radius = entry && point === lit?.point ||
      focused?.points.includes(point) && (point.effort === (chosen?.current ?? referenceEffort(chosen)) || point.effort === preview) ? 7 : 5;
    occupied.push({ left: x - radius, right: x + radius, top: y - radius, bottom: y + radius });
  }
  // The signed 3D view (D26 map3d19) sets a small rocket on the top of each model's pole, at its current tier.
  for (const { key, tip } of seriesData) {
    if (!tip) continue;
    const [x, y] = at(tip);
    if (!referenceEffort(key)) occupied.push({ left: x - 7, right: x + 7, top: y - 18, bottom: y - 2 });
    const [floorX, floorY] = at(tip, 0);
    occupied.push({ left: floorX - 6, right: floorX + 6, top: floorY - 3, bottom: floorY + 3 });
  }
  const joins: Segment[] = [];
  function place(text: string, point: Point, key: ModelKey, name: boolean, tight = false, reach = 0,
    accept?: (box: Bounds) => boolean, font = 11): Annotation | undefined {
    const origin = at(point);
    const [x, y] = origin;
    const metrics = labelMetrics(text, name, font);
    const { width } = metrics;
    const ascent = tight ? metrics.ascent : font;
    const descent = tight ? metrics.descent : drop(font);
    const focus = key === chosen;
    const radius = entry && point === lit?.point || focus && (point.effort === (key.current ?? referenceEffort(key)) || point.effort === preview) ? 7 : 5;
    const own = tracks.get(key) ?? [];
    const foreign = [...tracks].filter(([other]) => other !== key).flatMap(([, trace]) => trace);
    if (name && !focus && wireframe && (own.every(([start, end]) => distance(start, end) < .15) ||
        foreign.some(line => distanceToSegment(origin, line) < 3))) return;
    // An exactly overlaid trace is visually the same trace for a selected tier. It has no separate name.
    const distinct = !name && focus ? foreign.filter(line => !own.some(other =>
      line.every(end => distanceToSegment(end, other) < .15))) : foreign;
    const size = radius + 1.5 + reach;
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
      // Leave a pixel of ink clearance on either side of a model name, including at fractional positions.
      const margin = name ? 1.5 : .5;
      const box = { left: left - margin, right: left + width + margin, top: labelY - ascent, bottom: labelY + descent };
      const reservation = { ...box, top: labelY - font, bottom: labelY + drop(font) };
      const attachment = nearest(box, origin);
      const gap = distance(origin, attachment);
      if (accept && !accept(box) || gap > 12 + reach * 1.5 || box.left < (wireframe ? 4 : 32) || box.right > 409 ||
          box.top < 3 || box.bottom > labelBottom ||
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
  function placeBox(text: string, candidates: readonly Candidate[], name: boolean, fallback: 'omit' | 'spare' | 'clear' | 'first' = 'omit',
    accept?: (box: Bounds) => boolean, font = 11): Annotation | undefined {
    const { width } = labelMetrics(text, name, font);
    const rects = candidates.map(([x, y, anchor]) => {
      const left = anchor === 'end' ? x - width : anchor === 'middle' ? x - width / 2 : x;
      const margin = name ? 1.5 : .5;
      return { x, y, anchor, box: { left: left - margin, right: left + width + margin, top: y - font, bottom: y + drop(font) } };
    }).filter(({ box }) => !accept || accept(box));
    const free = ({ box }: typeof rects[number]) => box.left >= (wireframe ? 4 : 32) && box.right <= 409 && box.top >= 3 && box.bottom <= labelBottom &&
      !occupied.some(other => box.left < other.right && box.right > other.left && box.top < other.bottom && box.bottom > other.top) &&
      !segments.some(segment => crossesLabel(box, segment)) && !joins.some(segment => crossesLabel(box, segment));
    const freePlace = rects.find(free);
    const clear = ({ box }: typeof rects[number]) => box.left >= (wireframe ? 4 : 32) && box.right <= 409 && box.top >= 3 && box.bottom <= labelBottom &&
      ![...textBoxes].some(other => box.left < other.right && box.right > other.left && box.top < other.bottom && box.bottom > other.top);
    // 'spare' crosses a line but covers neither text nor a point.
    const spare = (rect: typeof rects[number]) => clear(rect) && !occupied.some(other => rect.box.left < other.right &&
      rect.box.right > other.left && rect.box.top < other.bottom && rect.box.bottom > other.top);
    const chosenPlace = freePlace ?? (fallback === 'omit' ? undefined : rects.find(fallback === 'spare' ? spare : clear)) ??
      (fallback === 'first' ? rects[0] : undefined);
    if (!chosenPlace) return;
    occupied.push(chosenPlace.box);
    textBoxes.add(chosenPlace.box);
    return { x: chosenPlace.x, y: chosenPlace.y, anchor: chosenPlace.anchor, ...(freePlace ? {} : { forced: true as const }) };
  }
  // 3D: each model names itself beside the top of its pole with its current tier (D26 map3d19, focus first).
  const tierSuffix = (key: ModelKey) => {
    const effort = referenceEffort(key) ?? (wireframe ? key.current : null);
    return effort ? ' ' + (effort === key.model.recommended ? '★' : '') + effortMark(effort) : '';
  };
  // Leave room on either side of a marker for the label gap.
  const labelWidth = (409 - 32) / 2 - 12;
  // In 3D a model with no current level to plot has no pole, and its name claims no level.
  const suffix = (key: ModelKey, tip: Point | undefined) => wireframe && !tip ? '' : tierSuffix(key);
  const labels = new Map(seriesData.map(({ key, tip }) => [
    key, fitName(shortModelName(key.model.name, peerNames), suffix(key, tip), text => labelMetrics(text, true).width <= labelWidth),
  ]));
  const names = new Map<ModelKey, Annotation>();
  for (const { key, shown, tip } of wireframe ? seriesData : []) {
    // Without a pole the name stands at the model's last point.
    const [x, y] = at(tip ?? shown[shown.length - 1]!);
    const caption = labels.get(key)!;
    const places: Candidate[] = [[x + 10, y - 8, 'start'], [x - 10, y - 8, 'end'], [x, y - 21, 'middle'], [x + 10, y + 6, 'start'],
      [x - 10, y + 6, 'end'], [x + 10, y - 20, 'start'], [x - 10, y - 20, 'end']];
    let layout = placeBox(caption, places, key === chosen, key === chosen ? 'first' : 'omit');
    if (key.unused && !layout) {
      layout = placeBox(caption, [...places, [x, y + 20, 'middle'], [x - 10, y + 20, 'end'], [x + 10, y + 20, 'start']], true, 'spare');
    }
    // In a crowded chart a name can move further out. Keep it tied to its own point with a leader.
    if (!layout && key.unused) {
      const farther: Candidate[] = [];
      for (const gap of [22, 34, 46, 58]) {
        farther.push([x + gap, y, 'start'], [x - gap, y, 'end'], [x, y - gap, 'middle'], [x, y + gap, 'middle']);
      }
      layout = placeBox(caption, farther, true, 'spare');
      if (layout) layout.leader = [[x, y], [layout.x, layout.y - 5]];
    }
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
    const fallbackPoint = selectedShown.find(point => point.effort === referenceEffort(chosen));
    const named = (point: Point) => place(selectedLabel, point, chosen, true, false, 0, undefined, LIT_NAME);
    const boxed = (places: readonly Candidate[]) => placeBox(selectedLabel, places, true, 'clear', undefined, LIT_NAME);
    if (fallbackPoint) selectedName = named(fallbackPoint);
    for (let index = selectedShown.length - 1; index >= 0 && !selectedName; index--) selectedName = named(selectedShown[index]!);
    if (!selectedName) {
      const forcedPlaces = [...selectedShown].reverse().flatMap((point): Candidate[] => {
        const [x, y] = at(point);
        return [[x + 9, y - 8, 'start'], [x - 9, y - 8, 'end'], [x, y - 14, 'middle'], [x + 9, y + 14, 'start'], [x - 9, y + 14, 'end'], [x, y + 20, 'middle']];
      });
      selectedName = boxed(forcedPlaces);
      if (!selectedName) {
        const graphemes = Array.from(new Intl.Segmenter(locale).segment(selectedLabel), part => part.segment);
        // At this stage only two priority tier labels can occupy this row. Give the shortened name
        // three well-spaced positions if the candidates beside the trace are crowded.
        const shortenedPlaces: Candidate[] = [...forcedPlaces, [48, axisY - 12, 'middle'], [220, axisY - 12, 'middle'], [393, axisY - 12, 'middle']];
        do {
          graphemes.pop();
          selectedLabel = graphemes.join('').trimEnd() + '…';
          selectedName = boxed(shortenedPlaces);
        } while (!selectedName && graphemes.length);
      }
    }
  }
  placeTiers(orderedTiers.filter(point => point.effort !== chosen?.current && point.effort !== chosen?.model.recommended));
  // #2887: a level the knob can choose is a button of the same action. The chart's one Tab stop is placed by navigation.ts,
  // and the arrows reach the levels from it in the order of their cost, as they reach the points of models (#3217).
  const levelPress = (effort: string, detail: string, cost: number) => !wireframe && facts?.pressable?.includes(effort) ?
    `data-level="${effort}" data-act="effort:${effort}" data-cost="${cost}" tabindex="-1" role="button" aria-label="${html(detail)}"` : '';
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
      // 3D keeps the tier points of the selected model only; its current tier is the pole, not a ring. A level with a
      // published speed is a solid dot, one without is an open mark, and one that no line reaches keeps its dot, whoever's model it is.
      const unused = point.effort === referenceEffort(key);
      const open = wireframe && point.speed === null;
      const alone = wireframe && point !== tip && !runs(shown).some(run => run.includes(point));
      if (wireframe && !focus && !unused && !open && !alone) return '';
      const ring = wireframe ? previewed || unused : current || previewed || unused;
      const said = open ? detail + ' · ' + words.noSpeed : detail;
      const solid = wireframe && !open;
      return `<g ${focus ? levelPress(point.effort, detail, point.cost) : ''}><title>${html(said)}</title>
        <circle cx="${number(x)}" cy="${number(y)}" r="${ring ? (wireframe ? 7 : 6.5) : open ? 3.5 : wireframe ? 2.2 : 2.7}"
          class="${current && !wireframe ? 'current' : previewed ? 'preview' : unused ? 'unused' : selectedPoint ? 'used-model' : ''}${open ? ' no-speed' : solid && !ring ? ' solid' : ''}"${selectedPoint ? ' data-role="te-selected-used-point"' : ''}${previewed ? ' data-role="te-preview-point"' : ''}/>${solid && ring ? `<circle cx="${number(x)}" cy="${number(y)}" r="2.2" class="solid"/>` : ''}
        ${recommended ? '<g data-role="te-recommended-point">' : ''}${annotation}${recommended ? '</g>' : ''}</g>`;
    }).join('');
    const printed = !wireframe && focus ? selectedLabel : labels.get(key)!;
    const full = key.model.name + suffix(key, tip);
    const position = wireframe ? names.get(key) : focus ? selectedName : place(printed, shown.find(point => point.effort === referenceEffort(key)) ?? shown[shown.length - 1], key, true);
    const name = position ? leaderHTML(position) + label(position.x, position.y, html(printed) +
      (printed === full ? '' : `<title>${html(full)}</title>`),
      'class="model-name"' + (printed === full ? '' : ` aria-label="${html(full)}"`) +
      (position.forced ? ' data-forced="true"' : '') + ' ' + anchorHTML(position)) : '';
    const [tipX, tipY] = tip ? at(tip) : [0, 0];
    const [floorX, floorY] = tip ? at(tip, 0) : [0, 0];
    const pole = tip ? `<polyline class="te-pole" points="${number(floorX)},${number(floorY)} ${number(tipX)},${number(tipY)}"/>
      <ellipse class="te-floor" cx="${number(floorX)}" cy="${number(floorY)}" rx="6" ry="2.2"/>` : '';
    const rocket = tip && !referenceEffort(key) ? `<g class="te-rocket of-${focus ? 'focus' : 'secondary'}" data-role="te-rocket" data-chart-model="${models.indexOf(key)}" transform="translate(${number(tipX)} ${number(tipY - 9)}) scale(.9)" aria-hidden="true">
      <path d="M0-8.2C2.8-6.2 4.05-2.7 4.05 1.25V5.9H-4.05V1.25C-4.05-2.7-2.8-6.2 0-8.2Z"/>
      <path d="M-4.05 1.5-6.25 4.8V7L-4.05 6.1M4.05 1.5 6.25 4.8V7L4.05 6.1"/></g>` : '';
    const lines = runs(shown).map(run => path(run.map(point => at(point)))).join('');
    if (!wireframe) return { rocket, body: `<g class="focus">${lines}${nodes}${name}</g>` };
    const target = tip ?? shown.find(point => point.effort === pointEffort(key)) ?? shown[shown.length - 1]!;
    const description = key.model.name + ' · ' + words.ability + ' ' + target.ability + ' · ' +
      words.costAxis + ' ×' + number(target.cost / reference) + ' · ' + words.speed + ' ' +
      (target.speed === null ? words.noSpeed : number(target.speed * 60) + ' ' + words.speedUnit);
    const button = ` data-role="te-model-point" data-model-id="${html(key.model.id)}" data-act="chart-model:${models.indexOf(key)}"
      data-cost="${target.cost}" tabindex="${focus || !selectedSeries && key === seriesData[0]!.key ? 0 : -1}" role="button" aria-pressed="${focus}" aria-label="${html(description)}"`;
    return { rocket, body: `<g class="${focus ? 'focus' : 'secondary'}"${key.unused && !focus ? ' data-catalogue=""' : ''}${button}>${pole}${lines}${nodes}${name}</g>` };
  });
  const levels = comparison.mode === 'levels';
  // The point of the model on the lit key is read, not pressed.
  const keyed = (key: ModelKey) => key === chosen && !facts?.chartOnly;
  const firstTarget = flatPoints.filter(({ key }) => !keyed(key) && !(levels && key === chosen))
    .reduce<typeof flatPoints[number] | undefined>((first, entry) => !first || entry.point.cost < first.point.cost ? entry : first, undefined);
  const tierCaption = ({ key, point }: typeof flatPoints[number]) =>
    (point.effort === key.model.recommended ? '★' : '') + effortMark(point.effort);
  // An answer is marked while the lower half names it: on the folded view. A turned knob compares levels instead.
  const answered = (marker: typeof flatPoints[number]) => entry && marker.answer;
  // Names go out by rank: the lit model, the answers the lower half names, the used models, then the rings.
  const rankOfName = (marker: typeof flatPoints[number]) => marker.lit ? 0 : answered(marker) ? 1 : marker.used ? 2 : 3;
  const markerNames = new Map<typeof flatPoints[number], { caption: string; layout: Annotation }>();
  const drawnAt = [...flatPoints.map(({ point }) => at(point)), ...entry ? [] : (focused?.points ?? []).map(point => at(point))];
  for (const marker of wireframe ? [] : [...flatPoints].sort((a, b) => rankOfName(a) - rankOfName(b))) {
    const { key, point } = marker;
    if (!marker.named) continue;
    const [x, y] = at(point);
    const font = entry && marker.lit ? LIT_NAME : 11;
    const captionAt = (width: number) => {
      const short = fitName(shortModelName(key.model.name, peerNames), '', text => labelMetrics(text, true, font).width <= width);
      return !levels || key !== chosen ? short : marker.lit ? short + ' ' + tierCaption(marker) : tierCaption(marker);
    };
    let caption = captionAt(labelWidth);
    const candidates: Candidate[] = [[x + 8, y - 7, 'start'], [x - 8, y + 14, 'end'], [x, y - 14, 'middle'],
      [x - 8, y - 7, 'end'], [x + 8, y + 14, 'start'], [x, y + 20, 'middle'],
      ...[-10, -5, 0, 5, 10].flatMap((offset): Candidate[] =>
        [[x + 10, y + offset, 'start'], [x - 10, y + offset, 'end'], [x + offset, y - 9, 'middle'], [x + offset, y + 17, 'middle']])];
    // A name stands nearer its own point than any other, and is written whole or not at all: a stump could be any
    // model. The lit model and the answers must be named, so only their names may be shortened or give up their nearness.
    const own = at(point);
    const away = (box: Bounds, [px, py]: Position) => Math.hypot(Math.max(box.left - px, 0, px - box.right), Math.max(box.top - py, 0, py - box.bottom));
    // With 2 to spare: the box here is an estimate of the drawn text.
    const mine = (box: Bounds) => drawnAt.every(other => distance(other, own) < .5 || away(box, own) + 2 < away(box, other));
    const whole = !caption.includes('…');
    let layout = whole ? place(caption, point, key, true, false, 0, mine, font) ??
      placeBox(caption, candidates, true, 'spare', mine, font) : undefined;
    // Crowded rings reach further out, on a leader line.
    for (const reach of [10, 22]) if (whole) layout ??= place(caption, point, key, true, false, reach, mine, font);
    if (marker.lit || answered(marker)) {
      // A shorter name beside the point is better than a whole one across another point.
      for (const width of [labelWidth, 120, 90]) {
        if (layout) break;
        const shorter = captionAt(width);
        layout = place(shorter, point, key, true, false, 0, undefined, font) ??
          placeBox(shorter, candidates, true, 'spare', undefined, font);
        if (layout) caption = shorter;
      }
      for (const reach of [10, 22]) layout ??= place(caption, point, key, true, false, reach, undefined, font);
      // They are always named, at the foot of the chart when their own neighbourhood is full.
      candidates.push([48, axisY - 12, 'middle'], [220, axisY - 12, 'middle'], [393, axisY - 12, 'middle']);
      // Only these names may sit on a point when nothing else is left; no name ever covers another.
      layout ??= placeBox(caption, candidates, true, 'clear', undefined, font);
      const graphemes = Array.from(new Intl.Segmenter(locale).segment(caption), part => part.segment);
      while (!layout && graphemes.length > 1) {
        graphemes.pop();
        caption = graphemes.join('').trimEnd() + '…';
        layout = placeBox(caption, candidates, true, 'clear', undefined, font);
      }
    }
    if (layout) markerNames.set(marker, { caption, layout });
  }
  // A chart of one model's levels emits them in effort order, as its unfolded line does, so that the chart's Tab stop
  // stays on its level (#3217). Names keep their places.
  const markers = wireframe ? '' : (levels ? [...flatPoints].sort((a, b) => tiers.indexOf(a.point.effort) - tiers.indexOf(b.point.effort)) : flatPoints).map(marker => {
    const { key, point, used } = marker;
    const [x, y] = at(point);
    const isLit = entry && marker.lit;
    const named = markerNames.get(marker);
    const level = levels && key === chosen;
    const full = level ? key.model.name + ' ' + tierCaption(marker) : key.model.name;
    // The ★ of a level takes the accent, as on the keys and the plate.
    const name = named ? leaderHTML(named.layout) + label(named.layout.x, named.layout.y,
      html(named.caption).replace('★', '<tspan class="star">★</tspan>') +
      // The lit name carries its full form for a pointer when it had to be shortened.
      (isLit && named.caption !== full ? `<title>${html(full)}</title>` : ''),
      'class="model-name" aria-label="' + html(full) + '" ' + (named.layout.forced ? 'data-forced="true" ' : '') + anchorHTML(named.layout)) : '';
    const detail = (level ? key.model.name + ' · ' + tierCaption(marker) : full) +
      (used ? ' · ' + words.used : facts?.read === false || key.useUnknown ? '' : ' · ' + words.unused) + ' · ' + words.ability + ' ' + point.ability + ' · ' + words.costAxis + ' ×' + number(point.cost / reference) + ' · ' + words.speed + ' ' + (point.speed === null ? '—' : number(point.speed * 60) + ' ' + words.speedUnit);
    // A level of the lit model is pressable only where the knob can choose it.
    const role = (isLit || key === chosen && !levels) && !used ? 'te-selected-model-ring' : isLit ? 'te-lit-model' : 'te-level-point';
    const press = level ? levelPress(point.effort, detail, point.cost) : '';
    const litCost = isLit ? ` data-cost="${point.cost}"` : '';
    const interaction = press ? `data-role="${role}" ${press}` : keyed(key) || level ? `data-role="${role}"${litCost} role="img" aria-label="${html(detail)}"` :
      `data-role="te-model-point" data-model-id="${html(key.model.id)}" data-act="chart-model:${models.indexOf(key)}" data-cost="${point.cost}" tabindex="${marker === firstTarget ? 0 : -1}" role="button" aria-label="${html(detail)}"`;
    return `<g class="${isLit ? 'lit' : 'secondary'}${answered(marker) ? ' answer' : ''}" ${interaction}><g><title>${html(detail)}</title><circle class="${used ? 'used-model' : key.useUnknown ? 'unknown-model' : 'unused-model'}${isLit ? ' lit-model' : ''}" cx="${number(x)}" cy="${number(y)}" r="${isLit ? used ? '4.5' : '4.6' : '2.5'}"${isLit && used ? ' data-role="te-selected-used-point"' : ''}/></g>${name}</g>`;
  }).join('');
  const cross = crossPoint ? `<g data-role="te-selected-cross">${crossLines.map(line => path([...line], 'class="axis"')).join('')}</g>` : '';
  if (frontierPositions.length) {
    // The label sits on the line, at the best-value end first (D26 map19).
    const candidates = [...frontierPositions].reverse().flatMap(([x, y]): Candidate[] => [[x - 6, y - 8, 'end'], [x + 6, y + 14, 'start'], [x - 6, y + 14, 'end']]);
    const layout = placeBox(words.frontier, candidates, false) ?? placeBox(words.frontier, [[395, 24, 'end'], [395, 40, 'end'], [395, 56, 'end']], false, 'clear');
    frontier = `<g data-role="te-frontier">${path(frontierPositions, 'class="frontier"')}${layout ?
      label(layout.x, layout.y, words.frontier, anchorHTML(layout) + ' data-role="te-frontier-label"') : ''}</g>`;
  }

  return { ...metadata, html: `<svg data-role="te-effort-map" data-view="${view}" class="te-effort-map" height="${height}" viewBox="0 0 413 ${height}"${wireframe && chosen ? ' data-act="chart-all"' : ''}
    role="${!wireframe && !firstTarget && !entry && !facts?.pressable?.length ? 'img' : 'group'}" aria-label="${html(words.chartName(
      wireframe ? words.wireframe : !entry ? words.ladder : levels ? words.levelComparison : words.modelComparison,
      chosen?.model.name ?? '', entry ? '' : preview ?? chosen?.current ?? referenceEffort(chosen) ?? '', chosen?.model.recommended ?? '') +
      (wireframe || facts?.read === false && comparison.rings.length ? '' :
        ' · ' + words.pointSummary(levels ? comparison.used.length : comparison.count,
          comparison.rings.filter(ring => !ring.key.useUnknown).length)))}">${grid}${axes}${corner}${cross}${frontier}${markers}${series.map(model => model.rocket).join('')}${series.map(model => model.body).join('')}</svg>` };
}
