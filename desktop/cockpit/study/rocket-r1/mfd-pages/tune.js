import {websiteWords,modelUrl,methodologyUrl} from './public-helpers.js';
import {secondaryLink} from './public-helpers.js';
// 模型: the shared scope selection, including eligible older versions actually used in the last week.
// The HUD opens this page as a view
// (return rule). Pure view (spec 2.6).
import {t} from '../i18n.js';
import {fill, esc, approxCost} from './fmt.js';
import {chartModels, currentOf, accountsIn} from './scope.js';
import {pageRange, rangeWord, pct} from './page-range.js';
import {frontierSvg} from './frontier.js';
import {withOlderLabel} from './public-helpers.js';

// CKP-MFD-65 (V1-FINAL 8.3): the usage list. One row per known model: colour chip, model, current effort and the
// recommended one, a share bar, ≈cost (from WP-06's price data; empty for a model without a public price), share. Models in use come
// first by their share of the range's tokens; unused ones follow in the published order, dimmed. With no usage record
// at all the list is in the published (recommendation) order and the share and ≈cost columns stay empty.
export function usageRows(d, ui) {
  const range = pageRange(ui);
  // b8-owner-21: the ranking is the lever cards' own usage (model-card.ts cardUsage, one model id each); inside a subscription
  // scope it is that subscription's own sources' rows, so a scope narrows the usage, never blanks it.
  const key = range === '30d' ? 'recent30d' : range === '7d' ? 'recent7d' : null;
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
  // C8 (owner 11-29): the one shared order (7-day tokens, then ability, src/model-order.ts) is the order of `listModels`, the HUD
  // list's models; the rows follow it whatever range the page shows (the share column still follows the page range).
  const rank = new Map((d.listModels ?? []).map((m, i) => [m.id, i]));
  rows.sort((a, b) => (rank.get(a.m.id) ?? Infinity) - (rank.get(b.m.id) ?? Infinity));
  // The share's whole is every known model's tokens, so the shares of the rows shown add up.
  const total = rows.reduce((sum, r) => sum + (r.tokens ?? 0), 0);
  return {rows, total, hasUsage: rows.some(r => r.tokens != null)};
}
// The price data has 7- and 30-day model rows; Today has none on this page yet, so it shows no ≈$ rather than another range's.
const costKey = ui => ({'7d': 'recent7d', '30d': 'recent30d'})[pageRange(ui)];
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
export const starRow = m => { const r = (m.e ?? []).find(x => x[0] === m.rec) ?? null; return {ability: numOrNull(r?.[1]), cost: numOrNull(r?.[2])}; };
// $/task as the website table: cents below $10, one decimal below $100.
const taskCost = v => '$' + (v >= 100 ? Math.round(v) : v >= 10 ? v.toFixed(1) : v.toFixed(2));
// b8-owner-22: 列表 | 图 as a visible segmented control on the page itself (the bottom key stays as the second way); the choice is kept for the session.
const segment = (ui, on) => `<span class="md-seg" role="group" aria-label="${esc(t('mfd.oList'))} | ${esc(t('mfd.oChart'))}"><button type="button" data-mfd="mview:list" class="${on === 'list' ? 'on' : ''}" aria-pressed="${on === 'list'}">${esc(t('mfd.oList'))}</button><button type="button" data-mfd="mview:chart" class="${on === 'chart' ? 'on' : ''}" aria-pressed="${on === 'chart'}">${esc(t('mfd.oChart'))}</button></span>`;
function list(d, ui) {
  if (pageRange(ui) === 'today') return `<p class="mp-empty period">${t('mfd.rangeNoToday')}</p>`; // no per-model ranking for Today yet (macrevc-1058-7)
  const {rows, total, hasUsage} = usageRows(d, ui);
  if (!rows.length) return `<p class="mp-empty">${t('mfd.noModels')}</p>`;
  const inUse = rows.filter(r => r.tokens != null).length, accounts = accountsIn(d, ui);
  // D515 (owner 11-30, option 1): ability and cost per task come from the model's ★-effort row, so they show without any history; the bars are
  // scaled across the listed models (the best listed model fills its bar).
  const stars = rows.map(({m}) => starRow(m)), maxA = Math.max(0, ...stars.map(s => s.ability ?? 0)), maxC = Math.max(0, ...stars.map(s => s.cost ?? 0));
  const head = `<div class="md-hd" aria-hidden="true"><i></i><span class="md-n">${esc(t('mfd.mdHModel'))}</span><span class="md-e">${esc(t('mfd.mdHEffort'))}</span><span class="md-hn md-h2">${esc(t('mfd.ability'))}</span><span class="md-hn md-h2">${esc(t('mfd.mdHCost'))}</span><span class="md-hn md-h2 md-uh">${esc(t('mfd.mdHUse'))}</span></div>`;
  const body = rows.map(({m, tokens}, i) => {
    const cur = currentLabel(d, ui, m), share = pct(tokens, total), colour = accounts.find(a => a.pool && a.pool === m.pool)?.colour || 'var(--lcd-muted)';
    const idle = hasUsage && tokens == null, cost = costOf(d, ui)?.[m.id], s = stars[i];
    const aPct = s.ability != null && maxA > 0 ? Math.round(s.ability / maxA * 100) : 0, cPct = s.cost != null && maxC > 0 ? Math.round(s.cost / maxC * 100) : 0;
    return `<button type="button" data-p="${share ?? 0}" class="md-row ${idle ? 'idle' : ''} ${ui.selModel === m.id ? 'sel' : ''}" data-mfd="model:${esc(m.id)}" data-model="${esc(m.id)}" aria-label="${esc(t('mfd.mdRowAria', {m: m.name}))}"${idle ? ` title="${esc(t('mfd.mdUnused'))}"` : ''}><i class="chip" data-v="${esc(colour)}"></i><b class="md-n">${esc(m.short || m.name)}</b><span class="md-e"><span class="md-cur">${cur ? esc(cur) : ''}</span>${m.rec ? `<i class="md-star">★${esc(m.rec)}</i>` : ''}</span><b class="md-an">${s.ability == null ? '—' : s.ability.toFixed(1)}</b><i class="md-ab" data-p="${aPct}" aria-hidden="true"></i><b class="md-cn">${s.cost == null ? '—' : taskCost(s.cost)}</b><i class="md-cb" data-p="${cPct}" aria-hidden="true"></i><i class="md-bar" data-p="${share ?? 0}" aria-hidden="true"></i><span class="md-s">${share == null ? '' : share + '%'}</span><span class="md-c" data-cost>${esc(cost == null ? '' : costText(cost) ?? '')}</span></button>`;
  }).join('');
  return `<div class="md-h"><span>${esc(t('mfd.mdTitle', {r: rangeWord(ui), n: hasUsage ? inUse : rows.length}))}${totalCost(d, ui)}</span>${segment(ui, 'list')}</div><div class="md-list" data-usage="${hasUsage}">${head}${body}</div>`;
}

// 图 (CKP-MFD-66, amended by G3-168): the ability-cost frontier of the user's models. Every model carries its name on the
// chart (offset or on a leader line where they would collide); hover still adds the point's full detail.
function chart(d, ui) {
  const first = usageRows(d, ui).rows[0]?.m.id, field = chartModels(d, ui);
  // A model selected or ranked first from the list stays on the chart even outside the ten-model field (macrevc-1058-11).
  const extra = (d.listModels ?? []).filter(m => (m.id === ui.selModel || m.id === first) && !field.some(f => f.id === m.id));
  const ms = [...field, ...extra].map(m => withOlderLabel(m, t('mfd.olderBadge')));
  if (!ms.length) return `<p class="mp-empty">${t('mfd.noModels')}</p>`;
  const {w, h} = fill(ui, 'fc', {w: 260, h: 180});
  // b8-owner-22: no unlabelled white "seen" dot on this chart; the current effort is in the list and on the lever cards.
  return `${segment(ui, 'chart')}<div class="mfd-fill" data-fill="fc" data-models="${ms.map(m => m.id).join(' ')}">${frontierSvg(ms, {w, h, trial: ui.trials, selected: ui.selModel,
    axis: {ability: t('mfd.ability'), cost: t('mfd.cost')}, aria: t('mfd.frontierAria')})}<span class="tune-links">${secondaryLink(modelUrl(ms.find(m => m.id === ui.selModel)?.id || ms[0].id), websiteWords(ui.lang).compare)} ${secondaryLink(methodologyUrl('effort-ladder'), websiteWords(ui.lang).how)}</span></div>`;
}

export const tune = {
  id: 'tune', title: 'mfd.pTune',
  // 列表 | 图 (the list is the default); the other slots stay in place.
  optionKeys: ui => [{id: 'models', a: {value: 'list', text: t('mfd.oList'), on: ui.models !== 'chart'}, b: {value: 'chart', text: t('mfd.oChart'), on: ui.models === 'chart'}}, null, null, null],
  render: (d, ui) => ui.models === 'chart' ? chart(d, ui) : list(d, ui),
  // A row selects the model, the same as pressing its card (the deck takes {select}).
  onClick(act, val) { return act === 'model' ? {select: val} : null; },
};
