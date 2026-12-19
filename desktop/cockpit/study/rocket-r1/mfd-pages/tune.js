import {websiteWords,modelUrl,methodologyUrl} from './public-helpers.js';
import {secondaryLink} from './public-helpers.js';
// 模型: the shared scope selection, including eligible older versions actually used in the last week.
// The HUD opens this page as a view
// (return rule). Pure view (spec 2.6).
import {t} from '../../../shared/runtime/i18n.js';
import {fill, esc, approxCost, tokShort} from '../../../shared/runtime/mfd-pages/fmt.js';
import {chartModels, currentOf, accountsIn, rangeKey} from './scope.js';
import {pageRange, rangeWord} from './page-range.js';
import {shareLabel} from './share.js';
import {frontierSvg} from './frontier.js';
import {withOlderLabel} from './public-helpers.js';

// CKP-MFD-65 (V1-FINAL 8.3): the usage list. One row per known model: colour chip, model, current effort and the
// recommended one, a share bar, ≈cost (from WP-06's price data; empty for a model without a public price), share. Models in use come
// first by their share of the range's tokens; unused ones follow in the published order, dimmed. With no usage record
// at all the list is in the published (recommendation) order and the share and ≈cost columns stay empty.
const RANGE_KEY = {today: 'recentToday', '7d': 'recent7d', '30d': 'recent30d'};
export function usageRows(d, ui) {
  const range = pageRange(ui);
  // b8-owner-21: the ranking is the lever cards' own usage (model-card.ts cardUsage, one model id each); inside a subscription
  // scope it is that subscription's own sources' rows, so a scope narrows the usage, never blanks it.
  const key = RANGE_KEY[range] ?? null;
  const ranking = key ? (ui.scope ? d.modelUseBySub?.[ui.scope]?.[key] : d.modelRanking?.[key]) : null;
  const used = new Map((ranking?.top ?? []).map(r => [r.name, r]));
  const candidates = d.listModels ?? chartModels(d, ui);
  const active = candidates.filter(m => m.latestEffort !== undefined);
  // Recent models remain selectable beyond the chart's ten-model cap; keep unused choices available as well.
  const field = [...active, ...candidates.filter(m => m.latestEffort === undefined).slice(0, Math.max(1, 10 - active.length))];
  // A model the history ranks as used stays listed even when it falls outside the ten-model field (macrevc-1058-4).
  const extra = (d.listModels ?? []).filter(m => used.has(m.id) && !field.some(f => f.id === m.id));
  const ms = [...field, ...extra].map(m => withOlderLabel(m, t('mfd.olderBadge')));
  const rows = ms.map(m => ({m, tokens: used.get(m.id)?.tokens ?? null}));
  // D541/D637: a model the history ranks as used is listed even with no ModelPlan score ("未评分") or no catalogue entry ("未收录"): its
  // tokens count, it gets no ability bar and no ★. The row sits among the scored ones by the page range's tokens.
  // D391: a scored model that is not in the listed set belongs to a subscription outside the scope or unticked; no model view shows it.
  const known = new Set(d.knownIds ?? []), seen = new Set([...rows.map(r => r.m.id), ...(d.scoredIds ?? [])]);
  const unscored = [];
  for (const r of ranking?.top ?? []) {
    const name = String(r.name ?? '').replace(/[^A-Za-z0-9 .\-()]/g, '').slice(0, 48).trim();
    if (!name || seen.has(r.name) || !(r.tokens > 0)) continue;
    seen.add(r.name);
    unscored.push({m: {id: r.name, name, short: name, rec: '', e: [], unscored: true, unlisted: !known.has(r.name)}, tokens: r.tokens});
  }
  // C8 (owner 11-29): the one shared order (7-day tokens, then ability, src/model-order.ts) is the order of `listModels`, the HUD
  // list's models; the rows follow it whatever range the page shows (the share column still follows the page range).
  const rank = new Map((d.listModels ?? []).map((m, i) => [m.id, i]));
  rows.sort((a, b) => (rank.get(a.m.id) ?? Infinity) - (rank.get(b.m.id) ?? Infinity));
  for (const u of unscored) {
    const at = rows.findIndex(r => (r.tokens ?? 0) < u.tokens);
    rows.splice(at < 0 ? rows.length : at, 0, u);
  }
  // b8-owner-77/78: the share's whole is the window's named-model tokens (model-card.ts cardTotal), the fader card's own denominator.
  const listed = rows.reduce((sum, r) => sum + (r.tokens ?? 0), 0), total = Math.max(listed, ranking?.tokens ?? 0);
  return {rows, total, hasUsage: rows.some(r => r.tokens != null)};
}
const costKey = ui => RANGE_KEY[pageRange(ui)];
// A subscription scope reads that subscription's own rows (modelUseBySub), never the whole history's.
const costOf = (d, ui) => ui.scope ? d.modelUseBySub?.[ui.scope]?.[costKey(ui)]?.cost : d.modelCost?.[costKey(ui)];
// A known estimate of exactly zero reads "≈$0"; a model without a price has no entry at all, so its cell stays empty.
const costText = v => v === 0 ? '≈$0' : approxCost(v);
const totalCost = (d, ui) => { const v = approxCost(ui.scope ? d.modelUseBySub?.[ui.scope]?.[costKey(ui)]?.total : d.modelCost?.total?.[costKey(ui)]); return v ? ` · ${esc(v)}` : ''; };
// The effort a model runs at now, as the ladder label the cards and the ★ use (Med, High). The scope's latest session first, then the
// card's own current (any session in the history), then the HUD list's latest effort.
const LABEL = {low: 'Low', medium: 'Med', med: 'Med', high: 'High', xhigh: 'XHigh', max: 'Max'};
const asLabel = e => (e ? LABEL[String(e).toLowerCase()] ?? String(e) : null);
export const currentLabel = (d, ui, m) => asLabel(currentOf(d, ui, m.id)?.effort ?? (d.models ?? []).find(x => x.id === m.id)?.current ?? m.latestEffort ?? m.current);
// The ★-effort row of a model's effort rows [label, ability, cost, ...]: its ability index and cost per task; null when unpublished.
const numOrNull = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
// D515 + D637: no ★ published: the highest published effort supplies the numbers (the website's effortFor); `label` names it.
const topRow = m => (m.e ?? []).filter(x => numOrNull(x[1]) != null).reduce((b, x) => !b || x[1] > b[1] || (x[1] === b[1] && (x[2] ?? Infinity) < (b[2] ?? Infinity)) ? x : b, null);
export const starRow = m => { const r = (m.e ?? []).find(x => x[0] === m.rec) ?? (m.rec ? null : topRow(m)); return {ability: numOrNull(r?.[1]), cost: numOrNull(r?.[2]), label: r?.[0] ?? null}; };
// $/task as the website table: cents below $10, one decimal below $100.
const taskCost = v => '$' + (v >= 100 ? Math.round(v) : v >= 10 ? v.toFixed(1) : v.toFixed(2));
// b8-owner-22: 列表 | 图 as a visible segmented control on the page itself (the bottom key stays as the second way); the choice is kept for the session.
const segment = (on) => `<span class="md-seg" role="group" aria-label="${esc(t('mfd.oList'))} | ${esc(t('mfd.oChart'))}"><button type="button" data-mfd="mview:list" class="${on === 'list' ? 'on' : ''}" aria-pressed="${on === 'list'}">${esc(t('mfd.oList'))}</button><button type="button" data-mfd="mview:chart" class="${on === 'chart' ? 'on' : ''}" aria-pressed="${on === 'chart'}">${esc(t('mfd.oChart'))}</button></span>`;
// DESIGN.md 1: the one frame of both views: title line with the segmented control, content, and the website links pinned to the bottom.
const titleLine = (text, on) => `<div class="md-h"><span>${text}</span>${segment(on)}</div>`;
const footer = (ui, id) => `<div class="md-foot">${secondaryLink(modelUrl(id), websiteWords(ui.lang).compare)} ${secondaryLink(methodologyUrl('effort-ladder'), websiteWords(ui.lang).how)}</div>`;
// Cost bar: log scale across the listed ★ costs, like the chart's x axis (a linear bar made $0.08 a 1 px dot next to $2.90).
const costFill = (c, lo, hi) => c == null ? 0 : hi > lo ? Math.round((0.15 + 0.85 * (Math.log(c) - Math.log(lo)) / (Math.log(hi) - Math.log(lo))) * 100) : 100;
const shareText = (tokens, total) => (tokens > 0 && total > 0 ? shareLabel(Math.min(1, tokens / total)) : '—');
function list(d, ui) {
  const {rows, total, hasUsage} = usageRows(d, ui);
  if (!rows.length) return `<p class="mp-empty">${t('mfd.noModels')}</p>`;
  const inUse = rows.filter(r => r.tokens != null).length, accounts = accountsIn(d, ui);
  // D515 (owner 11-30, option 1): ability and cost per task come from the model's ★-effort row, so they show without any history. Ability bars are
  // linear from 0 to the best listed model; cost bars are log across the listed models.
  const stars = rows.map(({m}) => starRow(m)), maxA = Math.max(0, ...stars.map(s => s.ability ?? 0));
  const costs = stars.map(s => s.cost).filter(c => c != null && c > 0), lo = Math.min(...costs), hi = Math.max(...costs);
  const head = `<div class="md-hd" data-lang="${esc(ui.lang)}" aria-hidden="true"><i></i><span class="md-hn">${esc(t('mfd.mdHModel'))}</span><span class="md-hn">${esc(t('mfd.mdHEffort'))}</span><span class="md-hn md-h2">${esc(t('mfd.ability'))}</span><span class="md-hn md-h2">${esc(t('mfd.mdHCost'))}</span><span class="md-hn md-hr">${esc(t('mfd.mdHUse'))}</span></div>`;
  const body = rows.map(({m, tokens}, i) => {
    const cur = currentLabel(d, ui, m), colour = m.accent || accounts.find(a => a.id === (m.accounts ?? [])[0])?.colour || 'var(--lcd-muted)';
    const idle = hasUsage && tokens == null, cost = costOf(d, ui)?.[m.id], s = stars[i], share = shareText(tokens, total);
    const aPct = s.ability != null && maxA > 0 ? Math.max(3, Math.round(s.ability / maxA * 100)) : 0, cPct = costFill(s.cost > 0 ? s.cost : null, lo, hi);
    const tip = [m.name, m.unscored && t(m.unlisted ? 'fad.cardUnlisted' : 'mfd.mdTipUnscored'), cur && t('mfd.mdTipNow', {e: cur}), m.rec && '★' + m.rec, !m.rec && !m.unscored && s.ability != null && t('mfd.mdTipNoStar', {e: s.label}), s.ability != null && t('mfd.mdTipAbility', {a: s.ability.toFixed(1)}), s.cost != null && t('mfd.mdTipCost', {c: taskCost(s.cost)}),
      tokens != null && [t('mfd.mdTipUse', {r: rangeWord(ui), n: tokShort(tokens)}), cost != null && costText(cost)].filter(Boolean).join(' '), share !== '—' && tokens != null && share, s.cost != null && t('mfd.mdTipLog')].filter(Boolean).join(' · ');
    const bar = (cls, p) => `<i class="${cls}" aria-hidden="true">${p > 0 ? `<b data-p="${p}"></b>` : ''}</i>`;
    return `<button type="button" class="md-row ${idle ? 'idle' : ''} ${ui.selModel === m.id ? 'sel' : ''}" ${m.unlisted ? '' : `data-mfd="model:${esc(m.id)}" `}data-model="${esc(m.id)}" aria-label="${esc(t('mfd.mdRowAria', {m: m.name}))}" title="${esc(tip)}"><i class="chip" data-v="${esc(colour)}"></i><span class="md-n"><b>${esc(m.short || m.name)}</b>${m.unlisted ? ` <i class="md-tag">${esc(t('fad.cardUnlisted'))}</i>` : ''}${m.running ? `<i class="md-live" title="${esc(t('mfd.mdLive'))}"></i>` : ''}</span><span class="md-e">${m.rec ? `<i class="md-star">★${esc(m.rec)}</i>` : '—'}</span><b class="md-an">${m.unscored ? esc(t('mfd.mdUnscored')) : s.ability == null ? '—' : s.ability.toFixed(1)}</b>${s.ability == null ? '<i class="md-ab"></i>' : bar('md-ab', aPct)}<b class="md-cn">${s.cost == null ? '—' : taskCost(s.cost)}</b>${s.cost == null ? '<i class="md-cb"></i>' : bar('md-cb', cPct)}<span class="md-s">${esc(share)}</span></button>`;
  }).join('');
  const title = hasUsage ? esc(t('mfd.mdTitleUsed', {r: rangeWord(ui), n: inUse})) + totalCost(d, ui) : esc(t('mfd.mdTitle', {r: rangeWord(ui), n: rows.length})) + totalCost(d, ui);
  return `${titleLine(title, 'list')}<div class="md-list" data-usage="${hasUsage}">${head}${body}</div>${footer(ui, rows[0].m.id)}`;
}

// 图 (CKP-MFD-66, amended by G3-168): the ability-cost frontier of the user's models. Every model carries its name on the
// chart (offset or on a leader line where they would collide); hover still adds the point's full detail.
function chart(d, ui) {
  const first = usageRows(d, ui).rows[0]?.m.id, field = chartModels(d, ui);
  // A model selected or ranked first from the list stays on the chart even outside the ten-model field (macrevc-1058-11).
  const extra = (d.listModels ?? []).filter(m => (m.id === ui.selModel || m.id === first) && !field.some(f => f.id === m.id));
  const ms = [...field, ...extra].map(m => withOlderLabel(m, t('mfd.olderBadge')));
  if (!ms.length) return `<p class="mp-empty">${t('mfd.noModels')}</p>`;
  const {w, h} = fill(ui, 'fc', {w: 260, h: 180}), {rows, hasUsage} = usageRows(d, ui);
  const title = hasUsage ? esc(t('mfd.mdTitleUsed', {r: rangeWord(ui), n: rows.filter(r => r.tokens != null).length})) + totalCost(d, ui) : esc(t('mfd.mdTitle', {r: rangeWord(ui), n: ms.length})) + totalCost(d, ui);
  // b8-owner-22: no unlabelled white "seen" dot on this chart; the current effort is in the list and on the lever cards.
  return `${titleLine(title, 'chart')}<div class="mfd-fill" data-fill="fc" data-models="${ms.map(m => m.id).join(' ')}">${frontierSvg(ms, {w, h, trial: ui.trials, selected: ui.selModel,
    axis: {ability: t('mfd.ability'), cost: t('mfd.cost')}, aria: t('mfd.frontierAria')})}</div>${footer(ui, ms.find(m => m.id === ui.selModel)?.id || ms[0].id)}`;
}

export const tune = {
  id: 'tune', title: 'mfd.pTune',
  // 列表 | 图 (the list is the default); the other slots stay in place.
  optionKeys: ui => [{id: 'models', a: {value: 'list', text: t('mfd.oList'), on: ui.models !== 'chart'}, b: {value: 'chart', text: t('mfd.oChart'), on: ui.models === 'chart'}}, rangeKey(ui), null, null],
  render: (d, ui) => ui.models === 'chart' ? chart(d, ui) : list(d, ui),
  // A row selects the model, the same as pressing its card (the deck takes {select}).
  onClick(act, val, ui) { if (act === 'opt' && val === 'range') return {range: ui?.optionChoice}; return act === 'model' ? {select: val} : null; },
};
