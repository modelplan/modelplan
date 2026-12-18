// 去向 (spec 6.5): 项目 | 时间. 项目 is the r5 project ranking (7 | 30 days). 时间 lists every session today or in the
// last 7 days: running first, then ended, filtered by the scope, scrollable. The record strip's "+N ▸" opens it
// as a view (mfd.js openSessionsFromMore). Tokens, never money. Pure view (spec 2.6).
import {t} from '../../../shared/runtime/i18n.js';
import '../strings/review49.js';
import '../strings/where-usage.js';
import {scopedProject} from '../project-attribution.js';
import {esc, tok, dhm, stamp, chip, bolt, approxCost, when} from '../../../shared/runtime/mfd-pages/fmt.js';
import {accountOf, modelOf, poolsIn, sessionsIn, accountsIn, rangeOf, rangeKey} from './scope.js';
import {rangeWord} from './page-range.js';
import {toolName} from '../session-line.js';

// TODO(#1050, WP-06): the ≈cost cell stays empty until the client-v1.6 price data (~11-21) reaches this page.
// 项目 (CKP-MFD-67): one row per project: colour chip, name, model and effort, ≈cost (empty until WP-06's prices reach
// this page), share; the row's background is as long as its share. The range is the header's (page-range.js).
function projects(d, ui) {
  const pools = poolsIn(d, ui), range = rangeOf(ui);
  // The ranking has 7- and 30-day figures; until today's arrives (WP-02) Today says so (CKP-SHELL-50) instead of another range's rows.
  if (range === 'today') return `<p class="mp-empty">${t('mfd.rangeNoToday')}</p>`;
  let rows = d.projectRanking[range === '7d' ? 'recent7d' : 'recent30d'];
  rows = rows.map(p => scopedProject(p, d.accounts.map(a => a.id), ui.scope)).filter(p => p.available !== false);
  if (pools) rows = rows.map(p => ({...p, configs: p.configs.filter(c => !modelOf(d,c.model)?.pool || pools.includes(modelOf(d,c.model).pool))})).filter(p => p.configs.length);
  if (!rows.length) return `<p class="mp-empty">${t('mfd.noSessions')}</p>`;
  const accounts = accountsIn(d, ui);
  return `<div class="wd-h">${esc(t('mfd.whProjTitle', {r: rangeWord({range: rangeOf(ui)}), n: rows.length}))}</div><div class="wd-list">${rows.map(p => {
    const c = p.configs[0], m = modelOf(d, c.model), share = p.tokenScope !== 'unknown' && Number.isFinite(p.share) ? Math.round(p.share * 100) : null;
    const colour = accounts.find(a => a.pool && m?.pool === a.pool)?.colour || 'var(--lcd-muted)';
    return `<div class="wd" data-p="${share ?? 0}"><i class="chip" data-v="${esc(colour)}"></i><span class="wd-n">${esc(p.project)}</span><span class="wd-c">${esc(m?.short || c.model)} ${esc(c.effort || '--')}</span><span class="wd-m" data-cost></span><span class="wd-s">${share == null ? '' : share + '%'}</span></div>`;
  }).join('')}</div>`;
}

export function sessionRows(d, ui) {
  const list = sessionsIn(d, ui, rangeOf(ui));
  const run = list.filter(x => x.running).sort((a, b) => (b.startedAt ?? b.lastAt) - (a.startedAt ?? a.lastAt)), done = list.filter(x => !x.running).sort((a, b) => (b.lastAt ?? b.endedAt) - (a.lastAt ?? a.endedAt));
  return {run, done};
}
function timeline(d, ui) {
  const {run, done} = sessionRows(d, ui);
  if (!run.length && !done.length) return `<p class="mp-empty">${t('mfd.noSessions')}</p>`;
  const row = x => {
    const a = accountOf(d, x.sub), m = modelOf(d, x.model);
    const time = x.running ? (x.startedAt == null ? '▶' : `▶${dhm((d.now - x.startedAt) / 6e4)}`) : stamp(x.lastAt ?? x.endedAt, ui);
    return `<button class="ws ${x.running ? 'run' : ''}" type="button" aria-disabled="true" tabindex="-1" data-mfd="session:${x.ref}" data-tip="${esc(`${x.tool} · ${x.project}`)}">${chip(a?.colour || 'var(--lcd-muted)')}<span class="ws-m">${esc(m?.short || x.model)} ${esc(x.effort || '--')}${x.fast ? ` ${bolt(t('mfd.fastRow'))}` : ''}</span><span class="ws-p">${esc(x.project)}</span><span class="ws-at">${time}</span><span class="ws-tk">${tok(x.tokens)}</span></button>`;
  };
  return `<div class="wd-h">${esc(t('mfd.whSessTitle', {r: rangeWord({range: rangeOf(ui)}), n: run.length + done.length}))}</div><div class="ws-list" tabindex="0">${run.length ? `<div class="ws-h">${t('mfd.running')} ${run.length}</div>${run.map(row).join('')}` : ''}${done.length ? `<div class="ws-h">${t(done.every(x => x.lastAt != null) ? 'mfd.lastSeen' : 'mfd.ended')} ${done.length}</div>${done.map(row).join('')}` : ''}</div>`;
}

// D470 (S13, CKP-MFD-67): with the producer's `history.usage`, every project and session in the header range, ranked by
// total tokens (input + output + cache). Tokens are the big figure, ≈$ small (D464); a 2 pt bar carries the share. The
// Codex Auto Review row and "other N" (past the 200-row cap) keep the shares adding up to the range total.
const usageRange = ui => ({today: 'today', '7d': 'recent7d', '30d': 'recent30d'}[rangeOf(ui)]);
export const usageWindow = (d, ui) => d.usage ? d.usage[usageRange(ui)] : null;
const pctOf = v => Math.round(v * 100);
const kindWord = kind => ({independent: 'mfd.wuIndependent', home: 'mfd.wuHome', none: 'mfd.wuNone'})[kind];
export function projectName(p) {
  if (kindWord(p.kind)) return t(kindWord(p.kind));
  return p.label || t(p.hidden ? 'mfd.wuHidden' : 'mfd.wuUnnamed');
}
// b7-owner-11k: the producer keys the "no project" bucket per source and rule, so one range can list the same bucket
// twice. Rows of the same bucket kind (none, home, independent) are one row: tokens, cost, share and sessions added, every
// project reference kept (`refs`) so the row opens the sessions of all of them. A named project is never folded into a bucket.
const add = (a, b) => a == null || b == null ? null : a + b;
function mergeBuckets(list) {
  const out = [], at = new Map();
  for (const p of list) {
    if (!kindWord(p.kind)) { out.push(p); continue; }
    const first = at.get(p.kind);
    if (!first) { const row = {...p, refs: [p.ref]}; at.set(p.kind, row); out.push(row); continue; }
    first.refs.push(p.ref);
    first.sessions += p.sessions; first.share += p.share; first.running = first.running || p.running;
    first.cost = first.cost == null && p.cost == null ? null : (first.cost ?? 0) + (p.cost ?? 0);
    first.tokens = {total: first.tokens.total + p.tokens.total, input: add(first.tokens.input, p.tokens.input), output: add(first.tokens.output, p.tokens.output), cacheRead: add(first.tokens.cacheRead, p.tokens.cacheRead), cacheWrite: add(first.tokens.cacheWrite, p.tokens.cacheWrite), complete: first.tokens.complete && p.tokens.complete};
    first.firstAt = first.firstAt == null ? p.firstAt : p.firstAt == null ? first.firstAt : Math.min(first.firstAt, p.firstAt);
    first.lastAt = first.lastAt == null ? p.lastAt : p.lastAt == null ? first.lastAt : Math.max(first.lastAt, p.lastAt);
    first.subs = [...new Set([...first.subs, ...p.subs])];
  }
  return out;
}
const refsOf = p => p.refs ?? [p.ref];
export function sessionProject(x) {
  if (kindWord(x.projectKind) || x.projectState === 'none') return t(kindWord(x.projectKind) || 'mfd.wuNone');
  if (x.projectState === 'hidden') return t('mfd.wuHidden');
  return x.projectLabel || t('mfd.wuUnnamed');
}
const modelName = (d, id, approx) => { const m = id ? modelOf(d, id)?.short || id : '--'; return approx && id ? t('mfd.wuApprox', {m}) : m; };
function tokenTip(k) {
  const s = t('mfd.wuTokens', {t: tok(k.total), i: tok(k.input), o: tok(k.output), cr: tok(k.cacheRead), cw: tok(k.cacheWrite)});
  return k.complete ? s : `${s}\n${t('mfd.wuPartial')}`;
}
// §7.1: the full name, the token split, last active and first active.
function rowTip(name, x, ui, extra = []) {
  const cost = approxCost(x.cost);
  return [name, ...extra, tokenTip(x.tokens), t('mfd.wuShare', {s: pctOf(x.share)}), cost ? t('mfd.wuCost', {c: cost}) : '',
    x.lastAt != null ? t('mfd.wuLast', {at: when(x.lastAt, ui)}) : '', x.firstAt != null ? t('mfd.wuFirst', {at: when(x.firstAt, ui)}) : ''].filter(Boolean).join('\n');
}
const cells = x => `<span class="wu-t">${tok(x.tokens.total)}</span><span class="wd-m">${esc(approxCost(x.cost) || '')}</span><span class="wd-s">${pctOf(x.share)}%</span><i class="wu-bar" data-p="${pctOf(x.share)}"></i>`;
const runMark = on => on ? '<b class="wu-run" aria-hidden="true">▶</b>' : '';
function extras(w, ui) {
  const out = [];
  if (!ui.scope && w.review) out.push({review: true, tokens: w.review.tokens, share: w.review.share, cost: w.review.cost, lastAt: w.review.lastAt, firstAt: null, runs: w.review.runs, model: w.review.model});
  return out;
}
function reviewRow(d, r, ui) {
  const name = t('mfd.wuReview');
  // b8-owner-64: Auto Review is priced as the dated fallback model; when the publication has no price for it the cell
  // stays empty and the hover says why, never a silent gap.
  const why = approxCost(r.cost) ? [] : [t('mfd.wuReviewUnpriced', {m: modelName(d, r.model, false)})];
  return `<div class="wd wu wu-review" data-tip="${esc(rowTip(name, r, ui, [t('mfd.wuReviewTip'), modelName(d, r.model, true), ...why]))}"><i class="chip" data-v="var(--lcd-muted)"></i><span class="wd-n">${esc(name)} <em class="wd-c">${esc(t('mfd.wuReviewRuns', {n: r.runs}))}</em></span>${cells(r)}</div>`;
}
function otherRow(o, ui) {
  if (ui.scope || !o.count) return '';
  const name = t('mfd.wuOther', {n: o.count});
  return `<div class="wd wu wu-other" data-tip="${esc(rowTip(name, o, ui))}"><i class="chip" data-v="var(--lcd-ghost)"></i><span class="wd-n">${esc(name)}</span>${cells(o)}</div>`;
}
// b7-owner-3/11k: 全部 holds rows a scoped view cannot show: other subscriptions' use (and tools with no readable
// subscription) and the Auto Review row, which has no per-subscription split. The scoped page says so and how much.
function scopeNote(hidden, w, ui) {
  if (!ui.scope) return '';
  const review = w.review?.tokens.total ?? 0, tokens = hidden.reduce((s, r) => s + r.tokens.total, 0) + review, n = hidden.length + (w.review ? 1 : 0);
  if (!n || !(tokens > 0)) return '';
  const what = hidden.length && w.review ? t('mfd.wuScopeJoin', {a: t('mfd.wuScopeOtherSubs'), b: t('mfd.wuScopeReview')}) : t(hidden.length ? 'mfd.wuScopeOtherSubs' : 'mfd.wuScopeReview');
  return `<p class="wu-cut wu-scope">${esc(t('mfd.wuScopeNote', {what, n, t: tok(tokens)}))}</p>`;
}
const byTokens = (a, b) => b.tokens.total - a.tokens.total;
// The range header with its measured total (board ①): "7d · 12 projects · 1.2B · ≈$310"; scoped, the count only, since
// the window total is all subscriptions'.
function header(text, w, ui) {
  const cost = approxCost(w.cost), total = ui.scope ? '' : ` · ${tok(w.tokens.total)}${cost ? ` · ${cost}` : ''}`;
  return `<div class="wd-h">${esc(text + total)}</div>`;
}
// macrevb-1303-6: the lists are the producer's top rows of all subscriptions; a scope or a project filter can only
// show what is listed, so a cut is said, never shown as "no sessions".
const cutNote = (count, ui) => ui.scope && count > 0 ? `<p class="wu-cut">${esc(t('mfd.wuCutScope'))}</p>` : '';
// The share bar is the subscription's colour when one subscription holds the row; several (or none) stay neutral, as
// the wire has no per-subscription split yet. Buckets are grey (board ①).
const barColour = (d, subs, bucket) => !bucket && subs.length === 1 ? accountOf(d, subs[0])?.colour ?? null : null;
const withBar = (html, colour) => colour ? html.replace('<i class="wu-bar"', `<i class="wu-bar" data-v="${esc(colour)}"`) : html;
function usageProjects(d, ui, w) {
  // b8-owner-64: a row with no tokens (a session of only zero-token turns) says nothing and is not listed or counted.
  const all = mergeBuckets(w.projects).filter(p => p.tokens.total > 0), rows = all.filter(p => !ui.scope || p.subs.includes(ui.scope));
  const list = [...rows, ...extras(w, ui)].sort(byTokens);
  if (!list.length) return `<p class="mp-empty">${t('mfd.noSessions')}</p>${cutNote(w.otherProjects.count, ui)}${scopeNote(all.filter(r => !rows.includes(r)), w, ui)}`;
  const n = ui.scope ? rows.length : w.projectCount - (w.projects.length - all.length);
  return `${header(t('mfd.whProjTitle', {r: rangeWord({range: rangeOf(ui)}), n}), w, ui)}<div class="wd-list wu-list" tabindex="0">${list.map(p => {
    if (p.review) return reviewRow(d, p, ui);
    const bucket = !!kindWord(p.kind), name = projectName(p), colour = bucket ? 'var(--lcd-muted)' : accountOf(d, p.subs[0])?.colour || 'var(--lcd-muted)';
    const meta = [t('mfd.wuSessions', {n: p.sessions}), modelName(d, p.model, p.modelApprox) + (p.effort ? ' ' + p.effort : ''), ui.scope ? t('mfd.wuCombined') : ''].filter(Boolean);
    return `<button class="wd wu${bucket ? ' wu-bucket' : ''}" type="button" data-mfd="proj:${esc(p.ref)}" data-tip="${esc(rowTip(name, p, ui, meta))}"><i class="chip" data-v="${esc(colour)}"></i><span class="wd-n">${runMark(p.running)}${esc(name)}</span>${withBar(cells(p), barColour(d, p.subs, bucket))}</button>`;
  }).join('')}${otherRow(w.otherProjects, ui)}</div>${cutNote(w.otherProjects.count, ui)}${scopeNote(all.filter(r => !rows.includes(r)), w, ui)}`;
}
function usageSessions(d, ui, w) {
  let rows = w.sessions.filter(x => x.tokens.total > 0 && (!ui.scope || x.sub === ui.scope));
  const project = ui.project ? mergeBuckets(w.projects).find(p => refsOf(p).includes(ui.project)) : null;
  if (ui.project) rows = rows.filter(x => (project ? refsOf(project) : [ui.project]).includes(x.projectRef ?? 'unattributed'));
  const back = ui.project ? `<button class="wu-back" type="button" data-mfd="where:all">${esc(t('mfd.wuAllSessions'))}</button>` : '';
  // macrevb-1303-7: the Auto Review row joins before the empty test, so a range with only background runs shows them.
  // D470 (recommendation 4): sorted by tokens; a running session is marked ▶, not pinned.
  const list = [...rows, ...(ui.project ? [] : extras(w, ui))].sort(byTokens);
  // macrevb-1303-6: a project's sessions below the listed top are one continuation row with their exact remainder. In a
  // scoped view the wire has no per-subscription project total, so no remainder is computed (the project's count and
  // tokens are all subscriptions'): a note says only this subscription's top sessions are listed, with no numbers.
  let more = null;
  const scopedCut = !!(ui.scope && project && project.sessions > rows.length);
  if (project && !ui.scope && project.sessions > rows.length) {
    const tokens = Math.max(0, project.tokens.total - rows.reduce((s, x) => s + x.tokens.total, 0));
    more = {count: project.sessions - rows.length, tokens: {...project.tokens, total: tokens, complete: false}, share: Math.max(0, project.share - rows.reduce((s, x) => s + x.share, 0)), cost: null};
  }
  const scopeSess = ui.project ? '' : scopeNote(w.sessions.filter(x => x.sub !== ui.scope), w, ui);
  const scopedNote = scopedCut ? `<p class="wu-cut">${esc(t('mfd.wuScopedTop'))}</p>` : '';
  if (!list.length && !more && !scopedCut) return `${back}<p class="mp-empty">${t('mfd.noSessions')}</p>${cutNote(w.otherSessions.count, ui)}`;
  const title = project ? t('mfd.wuProjSess', {p: projectName(project), n: ui.scope ? rows.length : project.sessions}) : t('mfd.whSessTitle', {r: rangeWord({range: rangeOf(ui)}), n: ui.scope ? rows.length : w.sessionCount});
  const moreRow = more ? `<div class="wd wu wu-other" data-tip="${esc(t('mfd.wuMoreBelow', {n: more.count}))}"><i class="chip" data-v="var(--lcd-ghost)"></i><span class="wd-n">${esc(t('mfd.wuMoreBelow', {n: more.count}))}</span>${cells(more)}</div>` : '';
  return `${back}${project ? `<div class="wd-h">${esc(title)}</div>` : header(title, w, ui)}<div class="wd-list wu-list wu-sess" tabindex="0">${list.map(x => {
    if (x.review) return reviewRow(d, x, ui);
    // b8-owner-64: line 1 is the session's own title (else the tool and its start time); line 2 adds only what line 1 lacks
    // (project, model and effort, last active), so nothing is said twice, and the ▶ sits inline before line 1.
    const a = accountOf(d, x.sub), where = sessionProject(x), name = x.title || `${toolName(x.tool)} · ${stamp(x.firstAt ?? x.lastAt, ui)}`;
    const meta = [where, `${modelName(d, x.model, x.modelApprox)}${x.effort ? ' ' + x.effort : ''}`, x.title && !x.running ? stamp(x.lastAt, ui) : ''].filter(Boolean).join(' · ');
    return `<div class="wd wu wu-s${x.running ? ' run' : ''}" data-session="${esc(x.ref)}" data-tip="${esc(rowTip(name, x, ui, [`${x.tool} · ${where}`, modelName(d, x.model, x.modelApprox)]))}"><i class="chip" data-v="${esc(a?.colour || 'var(--lcd-muted)')}"></i><span class="wd-n"><span class="wu-l1">${runMark(x.running)}${esc(name)}</span><small class="wu-meta">${esc(meta)}</small></span>${withBar(cells(x), a?.colour ?? null)}</div>`;
  }).join('')}${moreRow}${ui.project ? '' : otherRow(w.otherSessions, ui)}</div>${ui.project ? scopedNote : cutNote(w.otherSessions.count, ui)}${scopeSess}`;
}

export const where = {
  id: 'where', title: 'mfd.pWhere',
  // 项目 | 会话, and the range key in the middle (D536: the same slot on every page); it mirrors the header range.
  optionKeys: ui => [
    {id: 'where', a: {value:'proj', text: t('mfd.oProj'), on: ui.where !== 'time'}, b: {value:'time', text: t('mfd.oSessions'), on: ui.where === 'time'}},
    rangeKey(ui), null],
  render: (d, ui) => { const w = usageWindow(d, ui); if (w) return ui.where === 'time' ? usageSessions(d, ui, w) : usageProjects(d, ui, w); return ui.where === 'time' ? timeline(d, ui) : projects(d, ui); },
  onClick(act, val, ui) {
    if (act === 'opt' && val === 'where') return {patch: {mfdWhere: ui.optionChoice ?? (ui.where === 'time' ? 'proj' : 'time')}};
    if (act === 'opt' && val === 'range') return {range: ui.optionChoice};
    if (act === 'session') return {open: ['session', {from: 'mfd', key: val, ref: val}]};
    return null;
  },
};
