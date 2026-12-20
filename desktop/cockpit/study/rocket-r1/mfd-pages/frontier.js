// SPDX-License-Identifier: MIT
// Ability against cost from public published data only (owner D39/D-B): each model's effort curve, the gold frontier,
// ★ at the recommended effort, a white dot at the effort last seen. It plots published numbers and scores nothing.
import {esc} from '../../../shared/runtime/mfd-pages/fmt.js';
import {t} from '../../../shared/runtime/i18n.js';
import '../strings/review49.js';

const plotted = m => m.e.filter(row => row[1] != null && row[2] > 0);
// D640: with no ★ the point is the highest-ability row (the row the Models list shows), drawn as a plain point, never a ★.
const bestRow = m => plotted(m).reduce((b, x) => !b || x[1] > b[1] || (x[1] === b[1] && x[2] < b[2]) ? x : b, null);
const starRow = m => m.rec ? m.e.find(row => row[0] === m.rec) ?? plotted(m).at(-1) ?? null : bestRow(m);

/** D386: the shared frontier uses each model's recommended effort, not its other plotted efforts.
 * At one cost the most able point comes first (audit F 3). */
export function frontierPoints(models) {
  const points = models.flatMap(m => {const row = starRow(m);return row && row[1] != null && row[2] > 0 ? [{m, row}] : [];}).sort((a, b) => a.row[2] - b.row[2] || b.row[1] - a.row[1]);
  const front = [];let best = -Infinity;
  for (const p of points) if (p.row[1] > best) { front.push(p); best = p.row[1]; }
  return front;
}
function starPath(x, y, r) {
  return Array.from({length: 10}, (_, i) => {
    const angle = -Math.PI / 2 + i * Math.PI / 5, reach = i % 2 ? r * .45 : r;
    return `${i ? 'L' : 'M'}${(x + Math.cos(angle) * reach).toFixed(1)} ${(y + Math.sin(angle) * reach).toFixed(1)}`;
  }).join('') + 'Z';
}
/** Beside its ★, one line lower or higher or on its left if that spot is taken; when none is free the name goes in the
 * first free row down the right-hand edge — or the next column left of it — with a thin leader line back to its ★.
 * A spot counts as free only inside the chart, an overlong published name is fitted to the chart's width (the full
 * name stays in the hover title; the point's tooltip keeps it too), and every name is drawn (G3-168). */
// Conservative bound for 10 px chart text, including uppercase and fallback glyphs.
// Code points rather than UTF-16 units keep astral characters intact when fitted.
export const labelWidth = text => [...text].length * 10 + 2;
// DESIGN.md 3: a name sits beside its ★ in this order: right on the same baseline, below-right, left, above-left (the frontier rises left to
// right, so the free room is below-right). The gold frontier counts as occupied (sampled into small boxes) so no name lands on the line. A
// name with none of the four spots joins a stack in the empty lower-right of the plot, rows 12 px apart from the bottom up, lowest ★ on the
// lowest row so the leader lines never cross; each leader runs from its ★ to the name's left baseline.
function nameLabels(items, width, height, taken, {stackRight = width - 2, stackBottom = height - 6, line = []} = {}) {
  // `taken` (stars, axis gutters, placed names) is never overlapped; `line` (the sampled frontier) is avoided while any spot allows it.
  const boxes = [...taken], placed = new Map();
  const clear = (x, y, w, list) => !list.some(b => x < b.x1 && b.x0 < x + w && y - 8 < b.y1 && b.y0 < y + 2);
  const inside = (x, y, w) => x >= 1 && x + w <= width - 1 && y - 8 >= 0 && y + 2 <= height;
  const free = (x, y, w, soft = true) => inside(x, y, w) && clear(x, y, w, boxes) && (!soft || clear(x, y, w, line));
  const claim = (item, spot, w) => { boxes.push({x0: spot.x, x1: spot.x + w, y0: spot.y - 8, y1: spot.y + 2}); placed.set(item, spot); };
  const sized = [...items].sort((a, b) => b.sel - a.sel || a.dim - b.dim || a.order - b.order).map(item => {
    let text = item.text, w = labelWidth(text);
    while (w > width - 2 && text.length > 2) { text = [...text].slice(0, -2).join('') + '…'; w = labelWidth(text); }
    return {item, text, w};
  });
  const stack = [];
  for (const s of sized) {
    const {item, w} = s, {sx, sy} = item;
    const spot = [[sx + 7, sy + 3], [sx + 6, sy + 13], [sx - 7 - w, sy + 3], [sx - 7 - w, sy - 7]].map(([x, y]) => ({x, y})).find(p => free(p.x, p.y, w));
    if (spot) claim(item, spot, w); else stack.push(s);
  }
  // Lowest ★ first so it takes the lowest row; rows that are not free (a ★, a line) are skipped.
  let row = 0;
  for (const s of stack.sort((a, b) => b.item.sy - a.item.sy)) {
    const {item, w} = s;
    let spot = null;
    for (; !spot && stackBottom - row * 12 - 8 >= 0; row++) { const y = stackBottom - row * 12, x = stackRight - w; if (free(x, y, w, false)) spot = {x, y}; }
    if (!spot) for (let x = width - w - 1; x >= 1 && !spot; x -= 5) for (let y = 8; y <= height - 2 && !spot; y += 2) if (free(x, y, w, false)) spot = {x, y};
    spot ??= {x: Math.max(1, width - w - 1), y: Math.max(8, Math.min(height - 2, item.sy))};
    s.leader = true;
    claim(item, spot, w);
  }
  return sized.map(({item, text, w, leader}) => {
    const spot = placed.get(item);
    const lead = leader ? `<line class="fc-lead" x1="${(item.sx + 4).toFixed(1)}" y1="${item.sy.toFixed(1)}" x2="${(spot.x - 1).toFixed(1)}" y2="${(spot.y - 3).toFixed(1)}"/>` : '';
    const title = text !== item.text ? `<title>${esc(item.text)}</title>` : '';
    return `${lead}<text class="fc-l ${item.dim ? 'dim' : ''} ${item.sel ? 'sel' : ''}" x="${spot.x.toFixed(1)}" y="${spot.y.toFixed(1)}">${title}${esc(text)}</text>`;
  }).join('');
}
// "Nice" axis marks: ability at multiples of 10 (of 5 when the span is under 15); cost on the 1-3 log sequence, powers of ten only when the
// 1-3 labels would sit closer than 40 px.
const niceY = (lo, hi) => { const step = hi - lo < 15 ? 5 : 10, out = []; for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) out.push(v); return out; };
function niceX(lo, hi, X) {
  const seq = steps => { const out = []; for (let k = Math.floor(Math.log10(lo)) - 1; k <= Math.ceil(Math.log10(hi)); k++) for (const s of steps) { const v = s * 10 ** k; if (v >= lo && v <= hi) out.push(v); } return out; };
  let out = seq([1, 3]);
  if (out.some((v, i) => i && X(v) - X(out[i - 1]) < 40)) out = seq([1]);
  return out.length ? out : [lo, hi];
}
const money = v => '$' + Number(v.toPrecision(2));
export function frontierSvg(models, {w: width, h: height, current = {}, axis = {}, aria = '', selected = null, named = null} = {}) {
  const all = models.flatMap(m => plotted(m).map(row => ({m, row})));
  if (!all.length) return '';
  const left = 26, right = 56, top = 10, bottom = 16, log = Math.log10;
  const costs = all.map(p => log(p.row[2])), abilities = all.map(p => p.row[1]);
  // Pad the domain so no ★ sits on an axis: x (log) 6 % of its span each side, y 4 % of the ability span.
  const cSpan = Math.max(...costs) - Math.min(...costs) || 1, aSpan = Math.max(...abilities) - Math.min(...abilities) || 2;
  const minCost = Math.min(...costs) - .06 * cSpan, spanCost = cSpan * 1.12;
  const minAbility = Math.min(...abilities) - .04 * aSpan, spanAbility = aSpan * 1.08;
  const X = cost => left + (log(cost) - minCost) / spanCost * (width - left - right);
  const Y = ability => height - bottom - (ability - minAbility) / spanAbility * (height - top - bottom);
  const at = row => `${X(row[2]).toFixed(1)},${Y(row[1]).toFixed(1)}`;
  const front = frontierPoints(models);
  // Coincident recommendations share one line vertex but all remain on the frontier.
  const leaders = new Set(models.filter(m => {const row = starRow(m);return row && front.some(p => p.row[1] === row[1] && p.row[2] === row[2]);}).map(m => m.id));
  // b8-owner-22: each model's ladder is ONE thin line through its own effort points (a small dot each); the chosen or hovered model is
  // bright, the others dimmed, and only the gold frontier stays bold. A line never leaves its plotted points.
  const curvesOf = () => models.map(m => { const pts = plotted(m).map(at); if (!pts.length) return '';
    return `<g class="fc-g ${m.id === selected ? 'focus' : ''}" data-model="${esc(m.id)}"><polyline class="fc-m" points="${pts.join(' ')}"/>${plotted(m).filter(row => row[0] !== m.rec).map(row => `<circle class="fc-pt" cx="${X(row[2]).toFixed(1)}" cy="${Y(row[1]).toFixed(1)}" r="1.6"/>`).join('')}<polyline class="fc-hit" points="${pts.join(' ')}"/>${plotted(m).map(row => inspectOf(m, row)).join('')}</g>`; }).join('');
  // A session reports the wire key ("high"), a row names its label ("High"): the model's labels map one to the other
  // (audit F 4); a study model without them already reports labels.
  const isCurrent = (m, row) => !!current[m.id] && row[0] === (m.labels?.[current[m.id]] ?? current[m.id]);
  const seen = m => m.e.find(row => isCurrent(m, row)) ?? null;
  // Each point's inspect target lives INSIDE its model's group, so hovering a point also brightens that model's ladder (macrevb-1364-4).
  const inspectOf = (m, row) => {
    const roles = [isCurrent(m, row) && t('rev49.current'), m.rec === row[0] && t('rev49.recommended')].filter(Boolean).join(' · ') || t('rev49.published');
    const label = t('rev49.point', {m: m.name, e: row[0], a: row[1], c: row[2], s: roles});
    return `<circle class="fc-inspect" cx="${X(row[2]).toFixed(1)}" cy="${Y(row[1]).toFixed(1)}" r="5" fill="transparent" stroke="none" role="img" aria-label="${esc(label)}" data-tip="${esc(label)}"/>`;
  };
  const curves = curvesOf();
  // Scale marks and light gridlines at nice values inside the padded domain.
  const aMin = minAbility, aMax = minAbility + spanAbility, cMin = 10 ** minCost, cMax = 10 ** (minCost + spanCost);
  const yTicks = niceY(aMin, aMax), xTicks = niceX(cMin, cMax, X), plotR = width - 2;
  const grid = yTicks.map(v => `<path class="fc-gr" d="M${left} ${Y(v).toFixed(1)}H${plotR}"/><text class="fc-tl" x="${left - 4}" y="${(Y(v) + 3.5).toFixed(1)}" text-anchor="end">${Math.round(v)}</text>`).join('')
    + xTicks.map(v => `<path class="fc-gr" d="M${X(v).toFixed(1)} ${top}V${height - bottom}"/><text class="fc-tl" x="${X(v).toFixed(1)}" y="${height - 4}" text-anchor="middle">${money(v)}</text>`).join('');
  // The cost title goes at the right end of the tick row only when it clears the last tick label by 8 px.
  const lastTick = xTicks.length ? X(xTicks.at(-1)) + [...money(xTicks.at(-1))].length * 3 : left, costW = [...(axis.cost || '')].length * 10;
  const costTitle = axis.cost && lastTick + 8 <= plotR - costW ? `<text class="fc-al" x="${plotR}" y="${height - 4}" text-anchor="end">${esc(axis.cost)}</text>` : '';
  const marks = models.map(m => {
    const star = starRow(m), dot = seen(m);if (!star) return '';
    const dim = leaders.has(m.id) ? '' : 'dim';
    return `${m.rec ? `<path class="fc-star ${dim}" d="${starPath(X(star[2]), Y(star[1]), m.id === selected ? 5 : 4)}"/>` : `<circle class="fc-pt ${dim}" cx="${X(star[2]).toFixed(1)}" cy="${Y(star[1]).toFixed(1)}" r="${m.id === selected ? 3.5 : 3}"/>`}${dot ? `<circle class="fc-cur" cx="${X(dot[2]).toFixed(1)}" cy="${Y(dot[1]).toFixed(1)}" r="3"/>` : ''}`;
  }).join('');
  // Occupied: every ★ (8x8) and the gold frontier, sampled every 4 px into 4x4 boxes, so a name never lands on the line.
  const taken = models.flatMap(m => [starRow(m), seen(m)].filter(Boolean)).map(row => ({x0: X(row[2]) - 4, x1: X(row[2]) + 4, y0: Y(row[1]) - 4, y1: Y(row[1]) + 4}));
  // The axis gutters (y labels, the cost tick row) and the frontier are avoided while any spot allows it.
  const line = [{x0: 0, x1: left, y0: 0, y1: height}, {x0: 0, x1: width, y0: height - bottom, y1: height}], fp = front.map(p => [X(p.row[2]), Y(p.row[1])]);
  for (let i = 1; i < fp.length; i++) {
    const [x0, y0] = fp[i - 1], [x1, y1] = fp[i], n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 4));
    for (let k = 0; k <= n; k++) { const x = x0 + (x1 - x0) * k / n, y = y0 + (y1 - y0) * k / n; line.push({x0: x - 2, x1: x + 2, y0: y - 2, y1: y + 2}); }
  }
  const names = nameLabels(models.flatMap((m, order) => { const star = starRow(m);return star && (!named || named.has(m.id)) ? [{text: m.short, sx: X(star[2]), sy: Y(star[1]), dim: !leaders.has(m.id), sel: m.id === selected, order}] : []; }), width, height, taken, {stackRight: plotR, stackBottom: height - bottom - 6, line});
  return `<svg class="fc" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="group" aria-label="${esc(aria)}">${grid}<path class="fc-ax" d="M${left} ${top}V${height - bottom}H${plotR}"/><text class="fc-al" x="${left + 4}" y="${top + 8}">${esc(axis.ability || '')}</text>${costTitle}${curves}<polyline class="fc-front" points="${front.map(p => at(p.row)).join(' ')}"/>${marks}${names}</svg>`;
}
