import {websiteWords,planUrl} from './public-helpers.js';
import {secondaryLink} from './public-helpers.js';
// 订阅 (spec 6.2, CodexBar-style reserve). Under 全部: one line per subscription (pressing one scopes to it, like
// its engine key). In a subscription scope, two halves on the 概况 | 记录 key:
//   概况: header; windows (bar, %, absolute reset time, countdown); 额外重置; 点数; 高峰时段.
//   记录: header; 重置记录 with sources (自然到期 / 官方 / 额外重置 / 修正); 周期历史 (10 cycles, stacked by model / effort / fast).
// Pure view (spec 2.6).
import {t,formatCredits} from '../i18n.js';
import {esc, tok, dhm, hm, when, md, bar10, level, chip, tip, fill, relativeMoment, resetMoment, approxCost} from './fmt.js';
import {levelOf, plentyHint, statusBySub} from '../engine-model.js';
import {timeLeft} from '../window-time.js';
import {accountOf, modelOf, rangeKey, rangeOf} from './scope.js';
import {fillColour} from '../colour-mode.js';

const VIA = {native: 'mfd.viaNative', codexbar: 'mfd.viaCodexbar', manual: 'mfd.viaManual'};
const tightest = a => [...a.windows].filter(w => w.remaining != null).sort((x, y) => x.remaining - y.remaining)[0] || a.windows[0];
const lvOf = (r, ui) => r === 0 ? 'low' : level(r, ui.redAt); // used up is red; otherwise the one rule (spec 2.1)
// round D2: the 10-segment bar's lit segments take fillColour() (status colours, or the subscription's identity colour
// in brand mode); the percentage keeps its status colour, so the status still shows in brand mode.
const qbar = (r, lv, colour) => { const f = fillColour(lv, colour); return f ? bar10(r, lv).replace(/<i class="on">/g, `<i class="on" style="background:${f}">`) : bar10(r, lv); };

const subscriptionMarks = {cursor: 'cursor.svg', copilot: 'copilot.svg', opencode: 'opencode.svg'};
// Keep the canonical white Z intrinsic: the generic monochrome path masks with vendor ink.
export function glyph(a, white = false) {
  const logo = a.logo || (Object.hasOwn(subscriptionMarks, a.vendor) ? subscriptionMarks[a.vendor] : '');
  if (!logo) return '';
  return (a.colourLogo || ['nozzle-p1/zai-white.svg', 'zhipu.svg'].includes(logo))
    ? `<img class="mg orig" src="assets/brands/${esc(logo)}" alt="">`
    : `<i class="mg" style="--v:${white ? 'var(--lcd-ink)' : a.colour};-webkit-mask-image:url('assets/brands/${esc(logo)}');mask-image:url('assets/brands/${esc(logo)}')"></i>`;
}

function header(a, ui) {
  // D535 / b8-owner-45: line 1 = mark, name, plan link; line 2 = "{plan} · {n} 分钟前更新" (the plan is dropped when the name already says it).
  const ok = a.state === 'ok', age = a.ageMin;
  // D516 empty state: a subscription with no current or retained reading says so and offers Settings; it is not stale and not loading.
  const none = a.state === 'none';
  const upd = none ? t('mfd.subNoData') : !ok ? t('mfd.subStale', {t: dhm(age ?? 0)}) : age == null || age < 1 ? t('mfd.subUpdatedNow') : age >= 60 ? t('mfd.subUpdatedH', {h: Math.round(age / 60)}) : t('mfd.subUpdatedM', {m: Math.floor(age)});
  const plan = a.plan && !String(a.name).toLowerCase().includes(String(a.plan).toLowerCase()) ? a.plan : '';
  return `<div class="sp-h" style="--acc:${a.colour}"><i class="acc" aria-hidden="true"></i>${glyph(a, true)}<b>${esc(a.name)}</b>${a.vendor === 'unknown' ? '' : secondaryLink(planUrl(a.vendor),websiteWords(ui.lang).plans)}<div class="sp-sub">${plan ? `<em class="pl">${esc(plan)}</em>` : ''}<em title="${esc(a.source === 'native' || !VIA[a.source] ? 'modelplan CLI' : t(VIA[a.source]))}" class="src ${ok ? '' : 'stale'}">${esc(upd)}</em>${none ? `<button type="button" class="sp-set" data-settings>${esc(t('openSettings'))}</button>` : ''}</div></div>`;
}

/* ---------- 概况 ---------- */
const PER = {'5h': '5h', day: 'day', daily: 'day', week: 'week', weekly: 'week', month: 'month', monthly: 'month'};
const LEN = {'5h': 300, day: 1440, week: 10080, month: 43200};
// STANDARD 4.8: ten days or more read as whole days ("24d"); below that the shared d/h/m form (30h is "1d6h").
const span = m => m == null ? '--' : m >= 14400 ? `${Math.floor(m / 1440)}d` : dhm(m);
// The facts of one window, by the engine table's own rules (levelOf: red at the line / used up / drawing, amber = run-out before the reset).
function winInfo(a, w, extra, ui, runOutW) {
  const r = w.remaining ?? null, grey = a.state !== 'ok';
  const est = extra ? (w.trend != null && w.trend < 0 && w.runOutMin != null ? w.runOutMin : null) : (w === runOutW ? a.forecast.runOutMin : null);
  const runOutBefore = !grey && est != null && r != null && r > 0 && (w.resetIn == null || est < w.resetIn);
  const drawing = r === 0 && !grey && !!a.credits?.drawing, per = PER[w.period || w.kind] || w.kind;
  return {w, extra, r, per, grey, usedUp: r === 0, drawing, runOutBefore, est: runOutBefore ? est : null,
    lv: levelOf(r, ui.redAt, {runOutBefore, drawing}),
    plenty: !grey && plentyHint({period: per, remaining: r, resetIn: w.resetIn ?? null, runOutBefore})};
}
const lit = (r, n) => r == null || r <= 0 ? 0 : Math.max(1, Math.min(n, Math.round(r / (100 / n))));
// n segments (hero 20, others 10); the empty track of a used-up window is tinted red, not grey (Fable: used up = dark-red track).
function segs(i, n) {
  const on = lit(i.r, n);
  return `<span class="sg n${n} lv-${i.lv}${i.usedUp ? ' dead' : ''}">${Array.from({length: n}, (_, k) => k < on ? '<i class="on"></i>' : '<i></i>').join('')}</span>`;
}
// D535: time progress is dots only. One dot under each bar segment; lit dots = the time that remains (as the widget ring); the
// last lit dot is the current position (slightly larger and brighter). Only a good reading has them.
export function timeDots(f, n) {
  const on = f == null ? null : f <= 0 ? 0 : Math.max(1, Math.min(n, Math.round(f * n)));
  return on == null ? '' : `<span class="td n${n}" data-frac="${f}" aria-hidden="true">${Array.from({length: n}, (_, k) => `<i class="${k < on ? 'on' : ''}${k === on - 1 ? ' now' : ''}"></i>`).join('')}</span>`;
}
function rowTip(i, ui, f) {
  const w = i.w, at = w.resetIn != null ? when(ui.now + w.resetIn * 60000, ui) : '';
  const dots = f != null && i.r != null ? t('mfd.subDotTip', {e: Math.round((1 - f) * 100), u: 100 - i.r}) + (i.est != null ? ' · ' + t('mfd.runOut', {t: dhm(i.est)}) : i.usedUp ? '' : ' · ' + t('mfd.subPace')) : '';
  return tip([`${w.label} · ${i.r == null ? '--' : t('mfd.subLeft', {r: i.r})}${at ? ' · ' + t('mfd.subResetAt', {at}) : ''}`, dots]);
}
// One window row (16 px): label, 10 segments with their dots, %, one reset phrase (or the word that replaces it: used up, narrow run-out).
function winRow(i, a, ui) {
  const w = i.w, f = i.grey ? null : timeLeft(w);
  const rst = i.usedUp && !i.grey ? `<em class="crit">${t('mfd.subUsedUp')}</em>` : i.runOutBefore ? `<em class="crit">${t('mfd.runOutNarrow', {t: dhm(i.est)})}</em>` : `<em class="rst">${w.resetIn != null ? t('mfd.subResetIn', {t: dhm(w.resetIn)}) : ''}</em>`;
  return `<div class="sp-w ${i.grey ? 'stale' : ''}" data-tip="${rowTip(i, ui, f)}"><span class="lbl">${esc(w.label)}</span><span class="bd">${segs(i, 10)}${timeDots(f, 10)}</span><b class="v lv-${i.lv}">${i.r == null ? '--' : i.r + '%'}</b>${rst}</div>`;
}
// The limiting window gets the hero row: the only row with words about state, so a run-out is said once on the page.
function heroRow(i, a, ui) {
  const w = i.w, f = i.grey ? null : timeLeft(w);
  const state = i.grey ? '' : i.usedUp ? `<em class="crit">${t(i.drawing ? 'mfd.subUsedDraw' : 'mfd.subUsedUp')}</em>` : i.runOutBefore ? `<em class="crit">${t('mfd.runOut', {t: dhm(i.est)})}</em>` : i.plenty ? `<em class="good">${t('mfd.subPlenty')}</em>` : '';
  return `<div class="sp-w hero ${i.grey ? 'stale' : ''}" data-tip="${rowTip(i, ui, f)}"><span class="lbl">${esc(w.label)}</span><b class="v lv-${i.lv}">${i.r == null ? '--' : `${i.r}<small>%</small>`}</b><span class="st">${state}</span><em class="rst">${w.resetIn != null ? t('mfd.subResetIn', {t: dhm(w.resetIn)}) : ''}</em><span class="bd">${segs(i, 20)}${timeDots(f, 20)}</span></div>`;
}
const rankOf = i => i.r == null ? [3, 0] : i.usedUp ? [0, 0] : i.runOutBefore ? [1, i.r] : [2, i.r];
const heroOf = list => list.reduce((best, i) => { const x = rankOf(i), y = rankOf(best); return x[0] < y[0] || (x[0] === y[0] && x[1] < y[1]) ? i : best; });
export function heroState(a, ui) {
  const runOutW = a.forecast ? a.windows.find(w => w.trend != null && w.trend < 0) : null;
  const main = a.windows.map((w, k) => [w, k]).sort((x, y) => (LEN[PER[x[0].kind]] ?? 1e9) - (LEN[PER[y[0].kind]] ?? 1e9) || x[1] - y[1]).map(x => winInfo(a, x[0], false, ui, runOutW));
  const list = [...main, ...a.extras.map(w => winInfo(a, w, true, ui, runOutW))];
  return {list, hero: list.length ? heroOf(list) : null};
}
function windows(a, ui) {
  const {list, hero} = heroState(a, ui);
  return hero ? heroRow(hero, a, ui) + list.filter(i => i !== hero).map(i => winRow(i, a, ui)).join('') : '';
}
// Banked resets as a chip (glossary: 额外重置 {n} 次 · {t} 后到期). Within 48 h the expiry is a notice (--trial), never amber.
// count: the reported number (null = reported but unknown, shown "--"); times: the known expiries in ms. Zero banked = no chip.
export function bankedChip(count, times, ui) {
  const list = [...times].filter(Number.isFinite).sort((x, y) => x - y);
  if (count === 0 || (count === undefined && !list.length)) return '';
  const n = count ?? null, first = list[0];
  const near = first != null && (first - ui.now) / 3600e3 <= 48, k = first == null ? 0 : list.filter(x => x === first).length;
  const exp = first == null ? '' : (list.length > 1 && k < list.length ? t('mfd.subBankedExpK', {k, n: k, t: span(Math.max(0, (first - ui.now) / 6e4))}) : t('mfd.subBankedExp', {t: span(Math.max(0, (first - ui.now) / 6e4))}));
  const lines = list.map(x => `${t('mfd.cardExp', {d: relativeMoment(x, ui, true)})}${(x - ui.now) / 3600e3 <= 48 ? ' ●' : ''}`);
  const word = n == null ? t('mfd.subBankedUnknown') : t('mfd.subBanked', {n});
  return `<span class="pill rc ${near ? 'near' : ''}"${lines.length ? ` data-tip="${tip(lines)}"` : ''} aria-label="${esc(first == null ? word : t('mfd.cardsAria', {n: n ?? list.length, d: relativeMoment(first, ui, true)}))}">${word}${exp ? ` · <em>${exp}</em>` : ''}</span>`;
}
export const cardsBlock = (a, ui) => a.cards.length ? bankedChip(a.cards.length, a.cards.map(c => c.expiresAt), ui) : '';
// Credits chip: the balance; the read time is in the tooltip only when it differs from the header age by more than 5 min.
export function creditsChipHtml(balance, readAt, drawing, ui, ageMin, saidDrawing = false) {
  if (balance == null) return '';
  const old = readAt != null && ageMin != null && Math.abs((ui.now - readAt) / 6e4 - ageMin) > 5;
  return `<span class="pill cr"${old ? ` data-tip="${tip([t('mfd.creditsRead', {t: relativeMoment(readAt, ui)})])}"` : ''}>${t('mfd.subCredits', {c: `<b class="cr-bal">${esc(formatCredits(balance, ui.lang))}</b>`})}${drawing && !saidDrawing ? ` · <em class="crit">${t('mfd.subDrawingChip')}</em>` : ''}</span>`;
}
const creditsChip = (a, ui, said) => a.credits ? creditsChipHtml(a.credits.balance, a.credits.readAt, a.credits.drawing, ui, a.ageMin, said) : '';
// The reserve row ("储备"): the chips for banked resets and credits; the deck adds the personal ones (reset cards, reported balance) into .chips.
export const reserveRowHtml = chips => `<div class="sp-rs"><span class="lbl">${t('mfd.subReserve')}</span><span class="chips">${chips}</span></div>`;
// Credits with a limit or a 30-day series keep their sub-lines under the chips (label column empty).
export function creditsBlock(a, ui) {
  const c = a.credits;
  if (!c || !Array.isArray(c.daily30)) return '';
  const W = Math.max(120, Math.min(240, fill(ui, 'page', {w: 330, h: 170}).w - 16 - 40 - 64 - 12));
  const max = Math.max(...c.daily30, 1), bw = W / 30, sum = c.daily30.reduce((s, v) => s + v, 0);
  const bars = c.daily30.map((v, i) => `<rect data-tip="${tip([t('mfd.credits'),formatCredits(v,ui.lang),relativeMoment(ui.now-(29-i)*864e5,ui)])}" x="${(i * bw + .5).toFixed(1)}" y="${(14 - v / max * 13).toFixed(1)}" width="${(bw - 1).toFixed(1)}" height="${(v / max * 13 + .6).toFixed(1)}"/>`).join('');
  const left = c.limit ? Math.round((c.limit - c.used) / c.limit * 100) : null;
  return `${c.limit ? `<div class="cr-l sub"><span class="lbl"></span><span class="lv-${level(left, ui.redAt)}">${esc(t('mfd.creditsLimit', {u: formatCredits(c.used,ui.lang), l: formatCredits(c.limit,ui.lang), r: left}))}</span>${c.resetsAt ? `<em>${t('mfd.creditsReset', {t: dhm((c.resetsAt - ui.now) / 6e4)})}</em>` : ''}</div>` : ''}
    <div class="cr-l sub"><span class="lbl"></span><svg class="cr-30" viewBox="0 0 ${W} 15" width="${W}" height="15" aria-hidden="true">${bars}</svg><em>${esc(t('mfd.credits30', {n: formatCredits(sum,ui.lang)}))}</em></div>`;
}
function peak(a, ui) {
  if (!a.peak) return '';
  const day = new Date(ui.now); day.setHours(0, 0, 0, 0);
  const x = ms => ((ms - day.getTime()) / 864e5 * 80).toFixed(1), live = ui.now >= a.peak.from && ui.now < a.peak.until;
  const soon = !live && a.peak.from > ui.now && (a.peak.from - ui.now) / 6e4 <= 720;
  const word = live ? `<em class="live">${t('mfd.subPeakLive', {at: hm(a.peak.until)})}</em>` : `<em class="${soon ? 'near' : ''}">${t('mfd.subPeakIn', {t: dhm((a.peak.from - ui.now) / 6e4)})}</em>`;
  return `<div class="pk-l"><span class="lbl">${t('mfd.subPeak')}</span><span class="pill">${hm(a.peak.from)}–${hm(a.peak.until)}</span><svg class="pk-strip" viewBox="0 0 80 8" width="80" height="8" aria-hidden="true"><rect class="tr" x="0" y="3" width="80" height="2"/><rect class="band" x="${x(a.peak.from)}" y="2" width="${(x(a.peak.until) - x(a.peak.from)).toFixed(1)}" height="4"/><rect class="now" x="${x(ui.now)}" y="0" width="1" height="8"/></svg>${word}</div>`;
}
function reserve(a, ui, saidDrawing) {
  const chips = cardsBlock(a, ui) + creditsChip(a, ui, saidDrawing);
  return chips ? reserveRowHtml(chips) : '';
}

/* ---------- 记录 ---------- */
const SRC = {natural: 'mfd.srcNatural', official: 'mfd.srcOfficial', card: 'mfd.srcCard', correction: 'mfd.srcFix'};
function resets(a, ui, kind) {
  const rows = a.resets.filter(r => r.kind === kind).slice(0, 4);
  if (!rows.length) return `<p class="mp-empty sm">${t('mfd.noResets')}</p>`;
    return `<div class="rs-list">${rows.map(r => `<div class="rs src-${r.source} ${r.pending ? 'pending' : ''}"><span class="rs-at">${relativeMoment(r.at,ui)}</span>
    <b class="rs-src">${r.source === 'card' ? '↺ ' : ''}${t(SRC[r.source])}</b><em>${r.pending ? t('mfd.srcPending') : r.waiting ? t('mfd.srcWaiting') : ''}</em></div>`).join('')}</div>`;
}
// The last 10 cycles of a window: bars of the points used, stacked by model / effort / fast (vendor colour in
// steps; fast is hatched); a cycle with a meter drop (a banked reset) carries ↺. Hover lists the breakdown.
export function cycles(d, a, ui, kind) {
  const list = d.paceHistory[a.id]?.[kind] || [];
  if (!list.length) return '';
  const {w: W, h: H} = fill(ui, 'cyc', {w: 250, h: 60}), n = list.length, bw = W / n, top = 9, base = H - 1;
  const keyOf = s => `${s.model}|${s.effort}|${s.fast}`, keys = [...new Set(list.flatMap(c => c.spent.map(keyOf)))];
  const op = k => [1, .66, .44, .3, .2][keys.indexOf(k)] ?? .2;
  const Yp = p => (base - top) * p / 100;
  const bars = list.map((c, i) => {
    const x = i * bw + bw * .18, w = bw * .64, name = s => `${modelOf(d, s.model)?.short || s.model} ${s.effort || '--'}${s.fast ? ' ⚡' : ''}`;
    const lines = [t('mfd.cycleTip', {when: `${relativeMoment(Date.parse(c.start), ui)}–${relativeMoment(Date.parse(c.end), ui)}`, p: c.points}), ...c.spent.map(s => `${name(s)} · ${s.points}`), c.hadDrop ? t('mfd.cycleDrop') : ''];
    let y = base, segs;
    if (c.spent.length) segs = c.spent.map(s => { const h = Yp(s.points); y -= h; return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${Math.max(0, h).toFixed(1)}" fill="${s.fast ? 'url(#mfd-hatch)' : 'var(--cv)'}" fill-opacity="${s.fast ? 1 : op(keyOf(s))}"/>`; }).join('');
    else { const h = Yp(c.points); segs = `<rect x="${x.toFixed(1)}" y="${(base - h).toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" fill="var(--cv)" fill-opacity=".7"/>`; }
    return `<g class="cy" data-tip="${tip(lines)}"><rect class="hit" x="${(i * bw).toFixed(1)}" y="0" width="${bw.toFixed(1)}" height="${H}"/>${segs}${c.hadDrop ? `<text class="drop" x="${(x + w / 2).toFixed(1)}" y="${(base - Yp(c.points) - 2).toFixed(1)}" text-anchor="middle">↺</text>` : ''}</g>`;
  }).join('');
  return `<svg class="cy-chart" style="--cv:${a.colour}" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${t('mfd.cycles')}">
    <defs><pattern id="mfd-hatch" width="3" height="3" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="3" height="3" fill="var(--cv)" fill-opacity=".25"/><rect width="1.4" height="3" fill="var(--cv)"/></pattern></defs>
    <path class="cy-100" d="M0 ${top}H${W}"/><path class="cy-base" d="M0 ${base}H${W}"/>${bars}</svg>`;
}

/* ---------- 全部: one row per subscription ---------- */
// polish A: rows spread over the screen's height (a spacer of up to 14 px between rows); when every row fits on two
// lines, the second line gives the plan, the tightest window and its absolute reset time. More rows than fit still
// scroll, as before.
const VG = '<i class="vg" aria-hidden="true"></i>';
// 专项 under its subscription in the list: the name with its period, the bar, the percentage and the time to the reset.
const extraRow = (x, ui, colour) => { const lv = lvOf(x.remaining, ui); return `<div class="sa-x" data-tip="${tip([x.label, resetMoment(x,ui)])}"><b>${esc(x.label)}</b>${qbar(x.remaining, lv, colour)}<span class="v lv-${lv}">${x.remaining == null ? '--' : x.remaining + '%'}</span><em>${x.resetIn != null ? dhm(x.resetIn) : '--'}</em></div>`; };
function list(d, ui) {
  const {page} = subPages(d, ui), shown = d.accounts.slice(page * SUB_PAGE, (page + 1) * SUB_PAGE);
  const n = shown.length, nx = shown.reduce((k, a) => k + a.extras.length, 0), h = fill(ui, 'page', {w: 330, h: 170}).h - 12, two = n * 30 + (n - 1) * 2 + nx * 15 <= h;
  return `<div class="sa-list ${two ? 'two' : ''}">${shown.map(a => {
    const w = tightest(a), r = w?.remaining, lv = lvOf(r, ui), near = a.cards.some(c => (c.expiresAt - ui.now) / 3600e3 <= 48);
    const reserve = [a.cards.length ? `<i class="${near ? 'amber' : ''}">↺${a.cards.length}</i>` : '', a.credits ? `<i class="${a.credits.drawing ? 'lv-low' : ''}">${esc(formatCredits(a.credits.balance,ui.lang))}</i>` : ''].join('');
    const abs = w ? resetMoment(w,ui) : '';
    const sub = two ? `<span class="sa-d">${esc([a.plan, w?.label, abs].filter(Boolean).join(' · '))}</span>` : '';
    return `<button class="sa" data-mfd="scope:${a.id}" data-col="${a.id}" data-tip="${tip([a.name, `${w?.label || ''} · ${abs}`])}">${chip(a.colour)}<b>${esc(a.short)}</b>${qbar(r, lv, a.colour)}<span class="v lv-${lv}">${r == null ? '--' : r + '%'}</span><em>${w?.resetIn != null ? dhm(w.resetIn) : '--'}</em><span class="sa-r">${reserve}</span>${sub}</button>${a.extras.map(x => extraRow(x, ui, a.colour)).join('')}`;
  }).join(VG)}</div>`;
}

const cycleKind = (a, ui) => a.windows.some(w => w.kind === ui.cycle) ? ui.cycle : a.windows[0]?.kind;

// D535 / b8-owner-45 (STANDARD, Fable §8.2): this range's tokens: total + ≈cost, a split bar by kind (accent family), a legend of the
// non-zero kinds largest first, cache hit and speed, and the daily ≈cost mini bars. No info-less zero.
export function usageBlock(a, ui, d) {
 if (rangeOf(ui) === 'today') return `<div class="sp-stats sp-use" data-days="today"><p class="mp-empty">${t('mfd.subNoToday')}</p></div>`;
 const days = rangeOf(ui) === '30d' ? 30 : 7, w = a.usageStats?.[`recent${days}d`], s = w?.sums, rate = w?.metrics?.generationTps;
 const head = `<span class="stat-h" title="${esc(t('mfd.statsBasis'))}">${t('mfd.statsTitle', {d: days})} · ${t('mfd.statsScope')}</span>`;
 if (!s) return `<div class="sp-stats sp-use" data-days="${days}"><div class="u-h">${head}</div><span class="missing">${t('mfd.statsMissing')}</span></div>`;
 const hit = s.inputTokens != null && s.cacheReadTokens != null && s.inputTokens + s.cacheReadTokens > 0 ? s.cacheReadTokens / (s.inputTokens + s.cacheReadTokens) : null;
 const ok = v => typeof v === 'number' && Number.isFinite(v);
 const kinds = [['in', 'mfd.statInput', s.inputTokens], ['cr', 'mfd.statCache', s.cacheReadTokens], ['cw', 'mfd.statWrite', s.cacheWriteTokens], ['out', 'mfd.statOutput', s.observedOutputTokens]];
 // b7-owner-4: the figure is the total of the four kinds; one unreported kind makes it unknown.
 const total = kinds.every(k => ok(k[2])) ? kinds.reduce((p, k) => p + k[2], 0) : null;
 const shown = kinds.filter(k => ok(k[2]) && k[2] > 0), share = v => total > 0 ? v / total : 0;
 const pct = v => share(v) < .005 ? esc('<1%') : Math.round(share(v) * 100) + '%';
 const series = d?.cost?.daily?.find(x => x.accountId === a.id), vals = series ? series.values.slice(-days) : [];
 const sum = vals.reduce((p, v) => p + (ok(v) ? v : 0), 0), cost = approxCost(sum), partial = !!series && (series.unpriced || []).slice(-days).some(v => v > 0);
 const bars = (() => {
  if (!series || !vals.some(ok) || !(sum > 0)) return '';
  const W = 84, H = 14, bw = W / days, max = Math.max(...vals.filter(ok), 1e-9);
  return `<svg class="u-cost" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(`${cost} / ${days}`)}">${vals.map((v, i) => {
   const x = (i * bw + (days > 7 ? .3 : .5)).toFixed(1), bwd = (bw - (days > 7 ? .6 : 1)).toFixed(1), ms = ui.now - (vals.length - 1 - i) * 864e5;
   if (!ok(v) || v <= 0) return `<rect class="e" x="${x}" y="${H - 1}" width="${bwd}" height="1"/>`;
   const h = Math.max(1, v / max * (H - 1));
   return `<rect class="${i === vals.length - 1 ? 'now' : ''}" data-tip="${tip([`${md(ms, ui)} · ${approxCost(v)}`])}" x="${x}" y="${(H - h).toFixed(1)}" width="${bwd}" height="${h.toFixed(1)}"/>`;
  }).join('')}</svg>`;
 })();
 // The bar is an SVG (the page CSP drops inline styles): widths in percent, at least 1.2 % each (about 3 px), a 0.4 % gap.
 const bar = (() => {
  const min = 1.2, gap = .4, free = 100 - gap * (shown.length - 1);
  let w = shown.map(k => Math.max(min, share(k[2]) * free)); const over = w.reduce((x, y) => x + y, 0) - free;
  if (over > 0) { const big = w.indexOf(Math.max(...w)); w[big] -= over; }
  let x = 0;
  return shown.map((k, i) => { const r = `<rect class="k-${k[0]}"${k[0] === 'cw' ? ' fill="url(#sp-hatch)"' : ''} x="${x.toFixed(2)}" width="${w[i].toFixed(2)}" y="0" height="6"/>`; x += w[i] + gap; return r; }).join('');
 })();
 // With one kind unreported the total (and so the bar and the shares) is unknown; the legend still lists what was reported, "--" for the rest.
 const legend = total != null ? [...shown].sort((x, y) => y[2] - x[2]) : [...kinds.filter(k => ok(k[2]) && k[2] > 0).sort((x, y) => y[2] - x[2]), ...kinds.filter(k => !ok(k[2]))];
 const lgHtml = legend.length ? `<div class="u-lg">${legend.map(k => `<span class="lg"><i class="k-${k[0]}"></i><span>${t(k[1])}</span><b>${ok(k[2]) ? esc(tok(k[2])) : '--'}</b><em>${total != null ? pct(k[2]) : ''}</em></span>`).join('')}</div>` : `<span class="missing">${t('mfd.subNoUsage')}</span>`;
 const split = (total > 0 ? `<svg class="u-bar" viewBox="0 0 100 6" preserveAspectRatio="none" width="100%" height="6" role="img" aria-label="${esc(`${t('mfd.statsTitle', {d: days})} ${tok(total)} token: ${shown.map(k => t(k[1]) + ' ' + tok(k[2])).join(', ')}`)}"><defs><pattern id="sp-hatch" width="3" height="3" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="3" height="3" fill="var(--acc)" fill-opacity=".38"/><rect width="1.4" height="3" fill="var(--acc)"/></pattern></defs>${bar}</svg>` : '') + lgHtml;
 return `<div class="sp-stats sp-use" data-days="${days}"><div class="u-h">${head}${total != null ? `<span class="stat-total"><b>${esc(tok(total))}</b><small>token</small>${cost ? `<em${partial ? ` title="${esc(t('mfd.subPartial'))}"` : ''}>${cost}</em>` : ''}</span>` : `<span class="stat-total"><b>--</b></span>`}</div>
  ${split}<div class="u-aux"><span>${t('mfd.statHit')} <b>${hit == null ? '--' : Math.round(hit * 100) + '%'}</b> · ${t('mfd.statSpeed')} <b>${rate?.status === 'ok' ? `${Math.round(rate.value)} t/s` : '--'}</b></span>${bars}</div></div>`;
}

// CKP-MFD-64 (V1-FINAL 8.2): the subscription the page expands. A chosen scope wins; with fewer than 3 subscriptions
// and none chosen, the first one opens expanded (nothing to choose between); with 3 or more, none (the list).
export const AUTO_EXPAND_BELOW = 3;
export const subjectOf = (d, ui) => (ui.scope && accountOf(d, ui.scope)) || (d.accounts.length && d.accounts.length < AUTO_EXPAND_BELOW ? d.accounts[0] : null);

// D602 (b8-owner-29, mock B2): the list shows `SUB_PAGE` subscriptions a page. More than that, and the bottom-left key pages them as "1–8 | 9–12": the
// numbers are the subscriptions' key numbers (the engine strip badges), and a page holding a subscription with a caution alert shows its numbers red.
// Everything fitting leaves the key empty (D536). The page is clamped here so a shrinking list never leaves a blank page.
export const SUB_PAGE = 8;
export const SUB_SEGMENTS = 3; // D606: the key fits three range segments at 8 per page; more pages use the compact form
const QUIET = new Set(['stale', 'error', 'error-lastgood']); // readings without a status colour, as in the engine table
export function subPages(d, ui) {
  const list = d.accounts, count = Math.max(1, Math.ceil(list.length / SUB_PAGE)), page = Math.min(Math.max(ui.subPage | 0, 0), count - 1);
  // The deck's scope-filtered d.alerts carry no subscription id; its unfiltered allAlerts do, as member keys.
  const status = statusBySub(d.allAlerts && d.ids ? d.allAlerts.map(x => ({level: x.level, sub: d.ids.get(x.member)})) : d.alerts);
  const pages = Array.from({length: count}, (_, p) => { const from = p * SUB_PAGE, to = Math.min(list.length, from + SUB_PAGE);
    return {page: p, from, to, label: to - from > 1 ? `${from + 1}–${to}` : String(from + 1), alert: list.slice(from, to).some(a => !QUIET.has(a.state) && status.has(a.id))}; });
  return {count, page, pages};
}
function subPageKey(d, ui) {
  if (d.accounts.length <= SUB_PAGE) return null;
  const {page, pages} = subPages(d, ui);
  const aria = t('mfd.subPagesAria', {pages: pages.map(p => p.label + (p.alert ? ` (${t('mfd.subPageAlert')})` : '')).join(' | '), cur: pages[page].label});
  // D606: up to three segments fit the key; four or more pages use "‹ 2/4 ›" inside the same key (a half click or Enter turns the page). The
  // current number and the arrows go red when that page, or the page the arrow leads to, holds an alert.
  if (pages.length > SUB_SEGMENTS) {
    const n = pages.length, prev = (page + n - 1) % n, next = (page + 1) % n;
    return {id: 'subpage', aria, enter: next, items: [{value: prev, text: '‹', on: false, alert: pages[prev].alert}, {value: page, text: `${page + 1}/${n}`, on: true, alert: pages[page].alert}, {value: next, text: '›', on: false, alert: pages[next].alert}]};
  }
  return {id: 'subpage', aria,
    items: pages.map(p => ({value: p.page, text: p.label, on: p.page === page, alert: p.alert}))};
}

export const plans = {
  id: 'sub', title: 'mfd.pSub',
  optionKeys(ui, d) {
    const a = subjectOf(d, ui);
    if (!a) return [subPageKey(d, ui), null, null, null];
    const hist = ui.subTab === 'hist', ws = a.windows, k = cycleKind(a, ui);
    return [{id: 'tab', a: {value:'now', text: t('mfd.oNow'), on: !hist}, b: {value:'hist', text: t('mfd.oHist'), on: hist}},
      hist && ws.length > 1 ? {id: 'cycle', a: {value:ws[0].kind, text: ws[0].label, on: k === ws[0].kind}, b: {value:ws[1].kind, text: ws[1].label, on: k === ws[1].kind}} : !hist ? rangeKey(ui) : null, null, null];
  },
  render(d, ui) {
    const a = subjectOf(d, ui);
    if (!a) return list(d, ui);
    if (ui.subTab === 'hist') {
      const k = cycleKind(a, ui), w = a.windows.find(x => x.kind === k), cy = cycles(d, a, ui, k);
      return `${header(a, ui)}<div class="sec"><span class="lbl">${t('mfd.resets')}</span><em>${esc(w?.label || '')}</em></div>${resets(a, ui, k)}
        ${cy ? `<div class="sec"><span class="lbl">${t('mfd.cycles')}</span><em>${esc(w?.label || '')}</em></div><div class="mfd-fill" data-fill="cyc">${cy}</div>` : ''}`;
    }
    // b8-owner-45: one grid. "Now" (windows, reserve, peak) never follows the range; the usage block sits at the bottom, right above the range key.
    const {hero} = heroState(a, ui), said = !!hero && hero.usedUp && hero.drawing && !hero.grey;
    const now = [`<div class="sp-ws">${windows(a, ui)}</div>`, reserve(a, ui, said), creditsBlock(a, ui), peak(a, ui)].filter(Boolean).join('');
    return `<div class="sp-now" style="--acc:${a.colour}${a.extras.length ? ';--sp-lbl:54px' : ''}">${header(a, ui)}<i class="sp-rule"></i>${now}${usageBlock(a, ui, d)}</div>`;
  },
  onClick(act, val, ui, d) {
    if (act === 'scope') return {scope: val};
    if (act === 'opt' && val === 'range') return {range: ui.optionChoice};
    if (act === 'opt' && val === 'tab') return {patch: {mfdSubTab: ui.optionChoice ?? (ui.subTab === 'hist' ? 'now' : 'hist')}};
    if (act === 'opt' && val === 'cycle') { const a = subjectOf(d, ui), k = cycleKind(a, ui), ws = a.windows; return {patch: {mfdCycle: ui.optionChoice ?? (k === ws[0].kind ? ws[1].kind : ws[0].kind)}}; }
    return null;
  },
};
