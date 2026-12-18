// SPDX-License-Identifier: MIT
// Ported from the opus-r7 study (rocket-r1/mfd-pages/views.js, round D1): the comparison view a fader trial opens
// (spec 6.4). Only the comparison is ported; the alert list and the session view live in prototype-deck.ts.
// Pure view (v8, CKP-MFD-33; v1 final bar version, CKP-MFD-50…54): ability and cost bars as shares of the top effort, the
// share line chart, the effort keys with two numbers under each, the hint row; its own bottom keys (‹ back, ⚡ fast).
// Nothing is applied to a session: there is no Enter-to-apply.
import {websiteWords,modelUrl,methodologyUrl,secondaryLink} from './public-helpers.js';
import {t} from '../../../shared/runtime/i18n.js';
import '../strings/review49.js';
import {esc, fill, bolt, tokShort} from '../../../shared/runtime/mfd-pages/fmt.js';
import {modelOf, rowOf, currentOf} from './scope.js';

const POOL_TOOL = {codex: 'Codex', claude: 'Claude Code'};

/* ---------- comparison view (spec 6.4; round D1, owner 2026-10-23) ---------- */
// args {modelId, current, trial, fast, currentFast}. White = current, blue = trial, gold ★ = recommended. An
// unreported current is never stood in for by ★ (CKP-MFD-19): no white tick, number or column, and the note says
// "current unknown"; the chart is still drawn (build 14c). Effort keys and chart columns set the trial.
// The bottom key row is the view's own (compareKeys): ‹ 返回 <page>, ⚡ 快速 关 | 开.

// One reading of the comparison for the card, its keys and its clicks, so the three always agree.
// D640: with no ★ and no reported effort the page rests on the highest-ability effort that has a cost (the lever's default), never on ''.
const bestOf = m => m.e.reduce((b, r) => numeric(r[1]) && numeric(r[2]) && (!b || r[1] > b[1] || (r[1] === b[1] && r[2] < b[2])) ? r : b, null)?.[0] ?? '';
export function cmpState(d, ui, args) {
  const m = modelOf(d, args.modelId);
  if (!m) return null;
  const now = currentOf(d, {...ui, scope: null}, m.id), tool = now?.tool || POOL_TOOL[m.pool];
  const reported = args.current !== undefined ? args.current : now?.effort ?? null;
  const cur = rowOf(m, reported) ? reported : null, base = cur || m.rec || bestOf(m);
  const tier = d.speedTiers[`${tool}|${m.id}`] || d.speedTiers[`${tool}|${m.pool}`] || null, curFast = !!tier && !!(args.currentFast ?? now?.fast ?? false);
  const trialFast = !!tier && !!(args.fast ?? curFast), trial = args.trial && rowOf(m, args.trial) ? args.trial : base;
  // G3-87: a trial only when the tried configuration differs from the real one (current, or ★ when unreported).
  const trying = trial !== base || trialFast !== curFast;
  return {m, cur, base, tier, curFast, trialFast, trial, trying};
}
const numeric = v => typeof v === 'number' && Number.isFinite(v);
const ratio = (value, reference) => numeric(value) && numeric(reference) && reference > 0 ? value / reference : null;
const colOf = (m, tier, label, fast) => { const r = rowOf(m, label), f = !!(fast && tier); return {label, r, fast: f, cost: numeric(r[2]) && (!f || numeric(tier.cost)) ? r[2] * (f ? tier.cost : 1) : null,
  time: r[3] == null || (f && tier.taskTimeUnknown) ? null : r[3] / (f ? tier.speed : 1)}; };

// v8 (CKP-MFD-33; D165, D177, D190, D201, demo v8) as amended for v1 final (V1-FINAL §8.5, LATER, CKP-MFD-52): cost and
// time are shares of the model's top effort (the published top of the ladder, = 100 %, "Max"); a fast configuration
// multiplies its own cost and time, so a fast trial may go past 100 %. Ability is a share of the same top effort (owner ruling 11-29, D165; D292's
// best-scoring reference is retired), so a "100%" always means Max.
// Ability is ModelPlan's own published score (row[1]), never the AA score (row[4], a tooltip reference only; D292 as amended
// by the owner 11-17). Only ratios are used: no threshold, axis top or "average" text depends on the score's scale, so the
// planned AA-aligned display scale (34.185 + 8.150·q) changes the numbers, not the page.
const ORDER = ['Low', 'Med', 'High', 'XHigh', 'Max'];
const topRow = m => m.e.reduce((a, b) => !a || ORDER.indexOf(b[0]) >= ORDER.indexOf(a[0]) ? b : a, null);
// The highest published ability score of the model (ties: the higher effort); null when no effort has a score.
export const bestRow = m => m.e.reduce((a, b) => numeric(b[1]) && b[1] > 0 && (!a || b[1] > a[1] || (b[1] === a[1] && ORDER.indexOf(b[0]) > ORDER.indexOf(a[0]))) ? b : a, null);
export function shareOfTop(m, c) {
  const top = topRow(m);
  // D165 (owner ruling 11-29): ability, like cost and time, is a share of the model's OWN Max (top) effort.
  return top ? {abl: ratio(c.r[1], top[1]), cost: ratio(c.cost, top[2]), time: ratio(c.time, top[3])} : {abl: null, cost: null, time: null};
}
// One configuration (effort + fast mode) as shares of the top effort: the helper the bars, the chart and a later
// fast-mode view read. Fast multiplies cost by the tier's cost ratio and divides time by its speed (unknown when the
// tier does not state it).
export const configShare = (m, tier, label, fast = false) => rowOf(m, label) ? shareOfTop(m, colOf(m, tier, label, fast)) : null;

const n1 = v => (+v).toFixed(1);
const pctText = v => v == null ? '--' : Math.round(v * 100) + '%';
const star = (x, y, r, extra = '') => { let d = ''; for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + i * Math.PI / 5, rr = i % 2 ? r * .45 : r; d += (i ? 'L' : 'M') + (x + rr * Math.cos(a)).toFixed(2) + ' ' + (y + rr * Math.sin(a)).toFixed(2); }
  return `<path class="pc-star" d="${d}Z"${extra}/>`; };
const clamp01 = v => Math.max(0, Math.min(1, v));

/* ---------- effort screen (handoff effort-screen-v2, owner-approved 2026-12-02; D516/D519 glossary and tokens) ----------
   Top row: title and "now → try". Two columns, cost then ability: the relative change of the trial against the current effort
   (18 px), a dual-track gauge (current on top, trial below, gold tick = ★) and "of Max a → b". Under them one reading line that
   names the effort it reads (the trial, a hovered or focused one, else the current), then ONE absolute chart: ability on the left
   axis (round dots, solid), cost per task on the right axis (square dots, dashed). Effort keys, the footer and links close it.
   Hover or keyboard focus only shows another effort's reading (no redraw); a click or Enter tries it; Esc puts the reading back. */
const ratioOf = (a, b) => numeric(a) && numeric(b) && b > 0 ? a / b - 1 : null;
const signedPct = v => { if (v == null) return null; const p = Math.round(v * 100); return {sign: p > 0 ? '+' : p < 0 ? '−' : '±', n: Math.abs(p)}; };
const abilityText = v => numeric(v) && v > 0 ? v.toFixed(1) : '—';
const costText = v => !numeric(v) ? '—' : '$' + (v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v >= 1 ? v.toFixed(2) : v.toFixed(3));
// A scale from 0 whose top and steps are round numbers (1, 2.5, 5 x 10^k), at most three intervals; stable for the model, whatever is tried.
function niceScale(max) {
  if (!numeric(max) || !(max > 0)) return {step: 1, top: 1};
  for (let p = -4; p <= 6; p++) for (const k of [1, 2.5, 5]) { const step = k * 10 ** p, n = Math.ceil(max / step - 1e-9); if (n <= 3) return {step, top: step * n}; }
  return {step: max, top: max};
}
const decimalsOf = (step, min) => { for (let d = min; d < 4; d++) if (Math.abs(step * 10 ** d - Math.round(step * 10 ** d)) < 1e-6) return d; return 3; };
const GLYPH = {
  ability: '<svg class="er-lg" viewBox="0 0 16 8" aria-hidden="true"><line x1="0" x2="16" y1="4" y2="4"/><circle cx="8" cy="4" r="2.4"/></svg>',
  cost: '<svg class="er-lg" viewBox="0 0 16 8" aria-hidden="true"><line class="dash" x1="0" x2="16" y1="4" y2="4"/><rect x="5.6" y="1.6" width="4.8" height="4.8"/></svg>',
};

// One gauge: 14 px tall, drawn on a 0-100 viewBox stretched to the column. 1 border, 5 current, 2 groove, 5 trial, 1 border.
// With no trial the current fills the lane. Quartile ticks, a bright end stop (= the model's top effort, standard mode) and the gold ★ tick.
function gaugeHtml(k, cur, trial, rec, trying, topName, ref = false) {
  const w = v => (clamp01(v) * 100).toFixed(2), over = v => numeric(v) && v > 1;
  let svg = '<rect class="eg-frame" x="0" y=".5" width="100" height="13" vector-effect="non-scaling-stroke"/>';
  if (trying) svg += '<rect class="eg-groove" x="0" y="6" width="100" height="2"/>';
  if (cur != null) svg += `<rect class="eg-cur${ref ? ' ref' : ''}" data-v="${cur}" x="0" y="1" width="${w(cur)}" height="${trying ? 5 : 12}"/>`;
  if (trying && trial != null) svg += `<rect class="eg-try" data-v="${trial}" x="0" y="8" width="${w(trial)}" height="5"/>`;
  for (const q of [25, 50, 75]) svg += `<line class="eg-tick" x1="${q}" x2="${q}" y1="0" y2="2.5" vector-effect="non-scaling-stroke"/><line class="eg-tick" x1="${q}" x2="${q}" y1="11.5" y2="14" vector-effect="non-scaling-stroke"/>`;
  svg += '<line class="eg-end" x1="100" x2="100" y1="0" y2="14" vector-effect="non-scaling-stroke"/>';
  if (rec != null) svg += `<line class="eg-rec" data-v="${rec}" x1="${w(rec)}" x2="${w(rec)}" y1="0" y2="14" vector-effect="non-scaling-stroke"/>`;
  const chevrons = (over(cur) ? '<i class="eg-over cur" aria-hidden="true">›</i>' : '') + (trying && over(trial) ? '<i class="eg-over try" aria-hidden="true">›</i>' : '');
  const nums = (cur != null ? `<b class="ev ev-cur${ref ? ' ref' : ''}" data-role="current">${pctText(cur)}</b>` : '') + (cur != null && trying ? '<i class="ev-arrow" aria-hidden="true">→</i>' : '')
    + (trying ? `<b class="ev ev-try" data-role="trial">${trial == null ? '—' : pctText(trial)}</b>` : cur == null ? '<b class="ev ev-none">—</b>' : '');
  return `<div class="eg-box"><svg class="eg" data-k="${k}" viewBox="0 0 100 14" preserveAspectRatio="none" aria-hidden="true">${svg}</svg>${chevrons}</div><div class="eg-n"><span class="eg-of">${esc(t('mfd.erOf', {e: topName}))}</span>${nums}</div>`;
}

// The one absolute chart. Columns are the effort keys' columns (point = column centre); ability on the left axis, cost per task on the right.
function chartSvg(m, s, {w: W, h: H}, ui) {
  const efforts = m.e.map(r => r[0]), n = efforts.length, bw = W / n, X = i => (i + .5) * bw, T0 = 6, B0 = 6;
  const shownFast = !!s.tier && (s.trying ? s.trialFast : s.curFast);
  const modes = s.tier ? [false, true] : [false];
  const at = (l, f) => colOf(m, s.tier, l, f);
  const abl = efforts.map(l => { const v = at(l, false).r[1]; return numeric(v) && v > 0 ? v : null; });
  const cost = efforts.map(l => { const v = at(l, shownFast).cost; return numeric(v) ? v : null; });
  // the range covers the standard and the fast data of the model, so switching effort or fast mode never moves the axes
  const aScale = niceScale(Math.max(0, ...abl.filter(numeric))), cScale = niceScale(Math.max(0, ...modes.flatMap(f => efforts.map(l => at(l, f).cost)).filter(numeric)));
  const Y = (v, sc) => T0 + (1 - Math.min(v, sc.top) / sc.top) * (H - T0 - B0), Ya = v => Y(v, aScale), Yc = v => Y(v, cScale);
  const aDec = decimalsOf(aScale.step, 0), cDec = decimalsOf(cScale.step, 1);
  const trialI = s.trying ? efforts.indexOf(s.trial) : -1, curI = s.cur ? efforts.indexOf(s.cur) : -1, recI = efforts.indexOf(m.rec);
  let g = '';
  // column washes: the trial in blue, else the current in neutral
  if (trialI >= 0) g += `<rect class="pc-band pc-band-trial" data-effort="${esc(efforts[trialI])}" x="${n1(trialI * bw + 3)}" y="1" width="${n1(bw - 6)}" height="${H - 2}" rx="2"/>`;
  else if (curI >= 0) g += `<rect class="pc-band pc-band-current" data-effort="${esc(efforts[curI])}" x="${n1(curI * bw + 3)}" y="1" width="${n1(bw - 6)}" height="${H - 2}" rx="2"/>`;
  // gridlines and the left axis (ability); the right axis (cost per task) as short ticks and labels
  for (let v = 0; v <= aScale.top + 1e-9; v += aScale.step) g += `<line class="pc-grid" x1="26" x2="${n1(W - 32)}" y1="${n1(Ya(v))}" y2="${n1(Ya(v))}"/><text class="pc-tick-l" x="22" y="${n1(Ya(v) + 3.5)}" text-anchor="end">${v.toFixed(aDec)}</text>`;
  for (let v = 0; v <= cScale.top + 1e-9; v += cScale.step) g += `<line class="pc-rtick" x1="${n1(W - 31)}" x2="${n1(W - 27)}" y1="${n1(Yc(v))}" y2="${n1(Yc(v))}"/><text class="pc-tick-l" x="${n1(W - 1)}" y="${n1(Yc(v) + 3.5)}" text-anchor="end">$${v.toFixed(cDec)}</text>`;
  // the current effort: a dotted neutral line; the trial: a solid blue line
  if (curI >= 0 && curI !== trialI) g += `<line class="pc-cur-line" data-effort="${esc(efforts[curI])}" x1="${n1(X(curI))}" x2="${n1(X(curI))}" y1="${T0}" y2="${H - B0}"/>`;
  if (trialI >= 0) g += `<line class="pc-trial-line" data-effort="${esc(efforts[trialI])}" x1="${n1(X(trialI))}" x2="${n1(X(trialI))}" y1="${T0}" y2="${H - B0}"/>`;
  const runs = vs => { const out = []; vs.forEach((v, i) => { if (v == null) return; if (!out.length || vs[i - 1] == null) out.push([]); out.at(-1).push(i); }); return out; };
  const line = (vs, Yf) => runs(vs).filter(r => r.length > 1).map(r => `<polyline points="${r.map(i => n1(X(i)) + ',' + n1(Yf(vs[i]))).join(' ')}"/>`).join('');
  g += `<g class="pc-line pc-abl" data-series="abl">${line(abl, Ya)}</g><g class="pc-line pc-cost" data-series="cost">${line(cost, Yc)}</g>`;
  const dot = (i, v, Yf, kind, role) => { if (v == null) return ''; const x = n1(X(i)), y = n1(Yf(v)), r = role === 'trial' ? 3.6 : role === 'current' ? 3 : 2.3;
    return kind === 'abl' ? `<circle class="pc-dot pc-dot-${role}" data-role="${role}" data-effort="${esc(efforts[i])}" cx="${x}" cy="${y}" r="${r}"/>`
      : `<rect class="pc-dot pc-sq pc-dot-${role}" data-role="${role}" data-effort="${esc(efforts[i])}" x="${n1(X(i) - r)}" y="${n1(Yf(v) - r)}" width="${n1(r * 2)}" height="${n1(r * 2)}"/>`; };
  for (let i = 0; i < n; i++) {
    const role = i === trialI ? 'trial' : i === curI ? 'current' : 'plain';
    g += dot(i, abl[i], Ya, 'abl', role) + dot(i, cost[i], Yc, 'cost', role);
  }
  // ★: the recommended effort on the ability line; the trial ring stays around it when the trial is the ★
  if (recI >= 0 && abl[recI] != null) g += (recI === trialI ? `<circle class="pc-ring-rec" cx="${n1(X(recI))}" cy="${n1(Ya(abl[recI]))}" r="6"/>` : '') + star(X(recI), Ya(abl[recI]), 4.4, ' data-role="rec"');
  // hover / focus indicators: a neutral dashed line and rings, one set per effort, shown by the deck while it is looked at
  efforts.forEach((l, i) => {
    g += `<g class="er-hv" data-hv="${esc(l)}" data-effort="${esc(l)}"><line x1="${n1(X(i))}" x2="${n1(X(i))}" y1="${T0}" y2="${H - B0}"/>${abl[i] != null ? `<circle cx="${n1(X(i))}" cy="${n1(Ya(abl[i]))}" r="5"/>` : ''}${cost[i] != null ? `<rect x="${n1(X(i) - 4.5)}" y="${n1(Yc(cost[i]) - 4.5)}" width="9" height="9"/>` : ''}</g>`; });
  g += efforts.map((l, i) => `<rect class="pc-hit" data-mfd="try:${esc(l)}" data-hover="${esc(l)}" x="${n1(i * bw)}" y="0" width="${n1(bw)}" height="${H}"/>`).join('');
  const aria = t('mfd.erChartAria', {m: m.short, efforts: efforts.join(' → ')});
  return `<svg class="cmp-chart" data-scale="absolute" data-a-top="${aScale.top}" data-c-top="${cScale.top}" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(aria)}">${g}</svg>`;
}

export function comparison(d, ui, args) {
  const s = cmpState(d, ui, args);
  if (!s) return `<p class="mp-empty">${t('mfd.noModels')}</p>`;
  const {m, cur, base, tier, trial} = s;
  if (!rowOf(m, base)) return `<p class="mp-empty">${t('mfd.noModels')}</p>`;
  const cols = {C: colOf(m, tier, base, s.curFast), T: colOf(m, tier, trial, s.trialFast), R: rowOf(m, m.rec) ? colOf(m, tier, m.rec, false) : null};
  const words = websiteWords(ui.lang), size = fill(ui, 'cmp', {w: 300, h: 60}), levels = m.e.map(r => r[0]), top = topRow(m)?.[0] ?? 'Max';
  const hasAbility = numeric(topRow(m)?.[1]) && topRow(m)[1] > 0;
  const bolted = f => f ? `<i class="er-bolt" aria-hidden="true">${bolt()}</i>` : '';
  // top row: the title and "now → try" (an unreported current is compared with ★ and says so)
  // b10-owner-166: a reported current that is the ★ effort reads "当前 ★Med · 推荐" (narrow form), never the unreported path
  const nowText = cur === m.rec ? (x => `${esc(x.slice(0, x.indexOf('★')))}<em class="er-g">${esc(x.slice(x.indexOf('★')) + ' ' + t('mfd.erIsRec'))}</em>`)(t('mfd.erNow', {e: '★' + base})) : esc(t('mfd.erNow', {e: base}));
  const nowSide = cur ? `<span class="er-now">${nowText}${bolted(s.curFast)}</span>`
    : s.trying ? `<span class="er-now ref">${esc(t(m.rec ? 'mfd.erRef' : 'mfd.erRefPlain', {e: base}))}</span>` : `<span class="er-now ref">${esc(t('mfd.erUnreported'))}</span>`;
  const trySide = s.trying ? `<i class="er-arrow" aria-hidden="true">→</i><span class="er-try">${esc(t('mfd.erTry', {e: trial}))}${bolted(s.trialFast)}</span>` : '';
  const head = `<div class="cmp-h"><b class="mfd-title">${esc(t('mfd.erTitle', {m: m.short}))}</b><span class="er-sw">${nowSide}${trySide}</span></div>`;
  // the two changes (raw values, rounded once at the end) and the gauges (shares of the top effort at standard speed)
  const vc = shareOfTop(m, cols.C), vt = shareOfTop(m, cols.T), vr = cols.R ? shareOfTop(m, cols.R) : {};
  const dCost = signedPct(ratioOf(cols.T.cost, cols.C.cost)), dAbl = signedPct(ratioOf(cols.T.r[1], cols.C.r[1]));
  const change = x => `<b class="er-d" data-trying="${s.trying}">${s.trying && x ? `<i>${x.sign}</i>${x.n}<small>%</small>` : '<span class="er-none">—</span>'}</b>`;
  const column = (k, name, x) => `<div class="er-c er-c-${k}"><div class="er-l"><span class="er-name">${esc(name)}</span>${change(x)}</div>${gaugeHtml(k, vc[k], s.trying ? vt[k] : null, vr[k], s.trying, top, !cur)}</div>`;
  const cards = `<div class="er-cols" data-trying="${s.trying}">${column('cost', t('mfd.erCost'), dCost)}${column('abl', t('mfd.erAbility'), dAbl)}</div>`;
  // one reading line: an effort's identity, its ability index and its cost per task. Every effort has one; the base one shows, the deck shows another while it is looked at
  const mode = !!tier && (s.trying ? s.trialFast : s.curFast);
  const baseEffort = s.trying ? trial : base;
  // b10-owner-164: the shown effort is the ★ one -> its name and "· 推荐" in star gold (narrow form: 320 px); no legend line.
  // An unreported current already reads "推荐 ★High", so it takes no suffix.
  const idOf = l => {
    const isRec = l === m.rec, shown = l === baseEffort, key = shown ? (s.trying ? 'erReadTry' : cur ? 'erReadNow' : m.rec ? 'erReadRec' : 'erReadTop') : 'erReadView';
    const text = t('mfd.' + key, {e: (isRec && key !== 'erReadRec' ? '★' : '') + l}), suffix = isRec && key !== 'erReadRec', at = text.indexOf('★');
    const html = at < 0 ? esc(text) : esc(text.slice(0, at)) + `<em class="er-g">${esc(text.slice(at) + (suffix ? ' ' + t('mfd.erIsRec') : ''))}</em>`;
    return {html, suffix};
  };
  // hover titles (existing title mechanism): what this reading is, and what ★ means when it is the ★ effort
  const tipOf = l => [l === baseEffort && (s.trying || cur || m.rec) ? t(s.trying ? 'mfd.erTipTry' : cur ? 'mfd.erTipNow' : 'mfd.erTipRec', {e: l, m: m.short}) : '', l === m.rec && !(l === baseEffort && !s.trying && !cur) ? t('mfd.erTipRec', {e: l, m: m.short}) : ''].filter(Boolean).join('\n');
  const read = l => { const c = colOf(m, tier, l, mode), a = abilityText(c.r[1]), p = costText(c.cost);
    const id = idOf(l), tip = tipOf(l);
    return `<span class="er-r${l === baseEffort ? ' base' : ''}${l === baseEffort && s.trying ? ' try' : ''}" data-hv="${esc(l)}" data-effort="${esc(l)}"${tip ? ` title="${esc(tip)}"` : ''}><b class="er-id">${id.html}</b><span class="er-vals"><span class="er-k">${GLYPH.ability}${id.suffix ? '' : `<i>${esc(t('mfd.erAbility'))}</i>`}<b class="er-a">${a}</b></span><span class="er-k">${GLYPH.cost}<b class="er-p">${p}</b><i>${esc(t('mfd.erPerTask'))}</i></span>${bolted(mode)}</span></span>`; };
  const readLine = `<div class="er-line" data-mode="${mode ? 'fast' : 'standard'}">${levels.map(read).join('')}</div>`;
  const chart = levels.length < 2 ? `<p class="cmp-single">${esc(t('mfd.cmpSingle'))}</p>` : size.h >= 34 && size.w >= 160 ? chartSvg(m, s, size, ui) : '';
  const keyCls = l => `${l === base && cur ? 'cur' : ''} ${l === trial && s.trying ? 'try' : ''}`.trim();
  const keys = `<div class="cmp-lad">${levels.map(l => { const c = colOf(m, tier, l, mode); return `<button type="button" class="lad ${keyCls(l)} ${l === m.rec ? 'rec' : ''}" data-mfd="try:${esc(l)}" data-hover="${esc(l)}" data-hv="${esc(l)}" ${l === m.rec ? ` title="${esc(t('mfd.erTipRec', {e: l, m: m.short}))}"` : ''} aria-label="${esc(t('mfd.erKeyAria', {e: l, a: abilityText(c.r[1]), c: costText(c.cost)}))}">${l === m.rec ? '★' : ''}${esc(l)}</button>`; }).join('')}</div>`;
  // footer: which effort the session is on (a trial never changes it), and the website links; a missing ability score is said here
  const status = !hasAbility ? t('mfd.noAbility') : !cur ? (m.rec ? t('mfd.erUnreportedTry') : t('mfd.erUnreportedTryPlain', {e: base})) : s.trying ? t('mfd.erKeep', {e: base}) : t('mfd.erOn', {e: base});
  const href = modelUrl(m.publishedId ?? m.id), room = size.w - textW(status) * 1.2 - 14;
  const full = textW(words.compare + ' ↗') * 1.2 <= room, how = full && (textW(words.compare + ' ↗') + textW(words.how + ' ↗')) * 1.2 + 10 <= room;
  const links = `<span class="cmp-links">${full ? secondaryLink(href, words.compare) + (how ? secondaryLink(methodologyUrl('cost-basis'), words.how) : '')
    : `<a class="website-link cmp-link-i" href="${href}" target="_blank" rel="noopener noreferrer" title="${esc(words.compare)}" aria-label="${esc(words.compare)}">↗</a>`}</span>`;
  const foot = `<div class="cmp-foot"><span class="cmp-status${s.trying ? ' trying' : ''}">${esc(status)}</span>${links}</div>`;
  return `${head}${cards}${readLine}<div class="mfd-fill" data-fill="cmp">${chart}</div><div class="cmp-keys">${keys}${foot}</div>`;
}

// The bottom key row while the comparison is shown: fast mode in the trial (both states printed, only for a tool with a
// fast mode; otherwise a dark key). D405 (with D387): the strip keeps only this view's own actions; the "‹ back" key is
// gone (a page key, Esc, the same card or empty fader space returns), and a dark spacer keeps the fast key on the right.
export function compareKeys(d, ui, args, {back = ''} = {}) {
  const s = cmpState(d, ui, args);
  const fast = s?.tier
    ? `<button class="ok soft vk-fast" data-mfd="fast" data-mat="part" aria-pressed="${s.trialFast}" aria-label="${esc(t('mfd.kFastAria', {on: t(s.trialFast ? 'mfd.fastOn' : 'mfd.fastOff')}))}"><span class="ok-l"><i class="vk-g" aria-hidden="true">${bolt()}</i><span class="vk-n">${t('mfd.kFast')}</span><b class="${s.trialFast ? '' : 'on'}">${t('mfd.fastOff')}</b><i class="ok-sep" aria-hidden="true"></i><b class="${s.trialFast ? 'on' : ''}">${t('mfd.fastOn')}</b></span></button>`
    : `<span class="ok soft off vk-fast" data-mat="part" aria-hidden="true"></span>`;
  // D536: three caps like every page (no back key on the strip, D405): empty, empty, fast on the right.
  return `<div class="mfd-ok mfd-vk" role="toolbar" aria-label="${esc(t('mfd.vkAria'))}"><span class="ok soft off vk-pad" data-mat="part" aria-hidden="true"></span><span class="ok soft off vk-pad" data-mat="part" aria-hidden="true"></span>${fast}</div>`;
}
const cmpClick = (act, val, ui, d, args) => {
  if (act === 'try') return {trial: {...args, trial: val}};
  if (act === 'fast') { const s = cmpState(d, ui, args); return s?.tier ? {trial: {...args, fast: !s.trialFast, currentFast: s.curFast}} : null; }
  return null;
};

const textW = s => [...String(s)].reduce((w, ch) => w + (/[　-鿿＀-￯]/.test(ch) ? 10 : 5.6), 0);

export const compareView = {render: comparison, keys: compareKeys, pageless: true, ownTitle: true, onClick: cmpClick};
