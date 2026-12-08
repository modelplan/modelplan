// Pure formatting helpers for the public-screen views (r7 P4, spec 2.6). No state, no fixtures, no DOM: the views
// import these instead of core.js so they port to the desktop app as they are. Synthetic study.
import {t, tables} from '../i18n.js';
import '../strings/host.js';

export const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
export const LADDER = ['Low', 'Med', 'High', 'XHigh', 'Max'];
// 41m, 2h00, 5d3h (owner's d/h/m form, spec 2.2)
// §0: the hour and day forms round the minutes first, so a time never reads "1h60" (119.7 min is 2h00).
export const dhm = v => { if (v == null) return '--'; if (v < 60) return `${Math.round(v)}m`; const m = Math.round(v); return m < 1440 ? `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}` : `${Math.floor(m / 1440)}d${Math.floor(m % 1440 / 60)}h`; };
// §0 token counts: 950, 34k, 33.9M, 212M, 1.2B (one decimal only while it is a third significant figure).
export const tok = n => n == null ? '--' : n < 1000 ? String(Math.round(n)) : n < 1e6 ? `${Math.round(n / 1000)}k` : n < 99.95e6 ? `${(n / 1e6).toFixed(1)}M` : n < 999.5e6 ? `${Math.round(n / 1e6)}M` : n < 99.95e9 ? `${(n / 1e9).toFixed(1)}B` : `${Math.round(n / 1e9)}B`;
// CKP-ENG-53 / §0: an estimated cost, "≈$64": under $100 two significant figures, to $1,000 whole dollars, then "≈$1.2k".
// Nothing for an unknown or zero cost (a zero without information is not shown).
export const approxCost = v => { if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return null;
  if (v >= 999.5) { const k = v / 1000; return `≈$${k >= 99.95 ? Math.round(k) : Number(k.toPrecision(2))}k`; }
  return v >= 99.5 ? `≈$${Math.round(v)}` : `≈$${Number(v.toPrecision(2))}`; };
// Tokens as on the model cards and the effort page title (V1-FINAL §0): 212M, 4.2M, 830k, 1.2B.
export const tokShort = n => n >= 1e10 ? Math.round(n / 1e9) + 'B' : n >= 1e9 ? (n / 1e9).toFixed(1).replace(/\.0$/, '') + 'B' : n >= 1e8 ? Math.round(n / 1e6) + 'M' : n >= 1e6 ? (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M' : n >= 1e3 ? Math.round(n / 1e3) + 'k' : String(Math.round(n));
export const grouped = n => n == null ? '--' : Math.round(n).toLocaleString('en-US');
export const unit = n => n >= 1e6 ? [(n / 1e6).toFixed(1), 'M'] : n >= 1e3 ? [String(Math.round(n / 1e3)), 'k'] : [String(Math.round(n)), ''];
export const sign = v => v > 0.05 ? '+' + v.toFixed(1) : v < -0.05 ? '−' + Math.abs(v).toFixed(1) : '±0';
export const times = v => v == null || !isFinite(v) ? '—' : '×' + (v >= 10 ? v.toFixed(0) : v.toFixed(2));
// Quota status (spec 2.1, one rule everywhere): ok above 50 %, mid above threshold to 50 % (D22), low at/below "turn red below" (ui.redAt, 25).
// D516 section 2.4: the quota % a page shows follows the Settings choice (ui.pctMode, the engine table's basis); colour stays keyed to what is left.
export const pctShown = (r, ui) => r == null ? null : ui?.pctMode === 'used' ? 100 - r : r;
export const pctCell = (r, ui) => r == null ? '--' : pctShown(r, ui) + '%';
export const pctCaption = ui => `<span class="pct-basis">${tx(ui, ui?.pctMode === 'used' ? 'mfd.pctHeadUsed' : 'mfd.pctHeadLeft')}</span>`;
export const level = (r, redAt = 25) => r == null ? 'none' : r <= redAt ? 'low' : r <= 50 ? 'mid' : 'ok';

const loc = ui => ui.lang === 'en' ? 'en' : 'zh-CN';
// Text from the shared string tables (strings/host.js) for the locale the caller passes, with plural selection.
const rules = {en: new Intl.PluralRules('en'), 'zh-CN': new Intl.PluralRules('zh-CN')};
// Exported for engine-fmt.js (SET-9-38: no inline language choice there either).
export const tx = (ui, key, vars) => {
  let s = tables[loc(ui)][key];
  if (typeof s === 'object') s = s[rules[loc(ui)].select(Number(vars?.n))] ?? s.other;
  return vars ? s.replace(/\{(\w+)\}/g, (m, n) => vars[n] ?? m) : s;
};
// Reset/expiry text is always relative to the supplied reading clock, never the host clock.
export function relativeMoment(ms,ui,full=false) {
  if(!Number.isFinite(ms)||!Number.isFinite(ui.now))return '--';
  const future=ms>ui.now,minutes=Math.max(0,Math.round(Math.abs(ms-ui.now)/60000));
  if(!minutes)return tx(ui,'host.relNow');
  let duration=dhm(minutes);
  if(full){const d=Math.floor(minutes/1440),h=Math.floor(minutes%1440/60),m=minutes%60;
    duration=[d?tx(ui,'host.durDay',{n:d}):'',h?tx(ui,'host.durHour',{n:h}):'',m?tx(ui,'host.durMinute',{n:m}):''].filter(Boolean).join(' ');}
  return tx(ui,future?'host.relFuture':'host.relPast',{d:duration});
}
export const resetMoment=(w,ui,full=false)=>relativeMoment(Number.isFinite(w.resetIn)?ui.now+w.resetIn*60000:w.resetAt,ui,full);
const pad = n => String(n).padStart(2, '0');
export const hm = ms => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
// 10月22日 / Oct 22
export const md = (ms, ui) => new Intl.DateTimeFormat(loc(ui), ui.lang === 'en' ? {month: 'short', day: 'numeric'} : {month: 'long', day: 'numeric'}).format(ms);
export const mon = (ms, ui) => new Intl.DateTimeFormat(loc(ui), {month: 'short'}).format(ms);
export const wd = (ms, ui) => new Intl.DateTimeFormat(loc(ui), {weekday: 'short'}).format(ms);
// An absolute time: 17:23 today, 周六 17:30 within a week, 11月3日 later.
export function when(ms, ui) {
  if (ms == null) return '';
  if (sameDay(ms, ui.now)) return hm(ms);
  return Math.abs(ms - ui.now) < 6.5 * 864e5 ? `${wd(ms, ui)} ${hm(ms)}` : md(ms, ui);
}
// A past moment for record lists: 09:12 today, 10/18 09:12 earlier.
export function stamp(ms, ui) {
  if (sameDay(ms, ui.now)) return hm(ms);
  const d = new Date(ms);
  return `${d.getMonth() + 1}/${d.getDate()} ${hm(ms)}`;
}
// Time until a moment, compact: 30h within two days, then 5天 / 5d (reset-card expiries, CodexBar style).
export function until(ms, ui) {
  const h = (ms - ui.now) / 3600e3;
  const whole=Math.max(0,Math.floor(h));
  return h <= 48 ? `${Math.max(0, Math.round(h))}h` : `${Math.floor(whole/24)}d${whole%24}h`;
}
// A 10-segment LCD bar (quota). Status colour comes from the class (spec 2.1). Lit segments are the remaining tens,
// rounded, but one stays lit while anything is left (as the engine table's bars), so only a used-up window is empty.
export const litTens = pct => pct == null || pct <= 0 ? 0 : Math.max(1, Math.min(10, Math.round(pct / 10)));
export const bar10 = (pct, lv = level(pct)) => { const n = litTens(pct); return `<span class="mb10 lv-${lv}">${Array.from({length: 10}, (_, i) => `<i class="${i < n ? 'on' : ''}"></i>`).join('')}</span>`; };
export const chip = colour => `<i class="chip" style="--v:${colour}"></i>`;
// ⚡ drawn as SVG (the faders' bolt), so Safari can never show it as a colour emoji. label: an accessible name.
export const bolt = (label = '') => `<svg class="g-bolt" viewBox="0 0 6 9" ${label ? `role="img" aria-label="${esc(label)}"` : 'aria-hidden="true"'}><path d="M3.9 0 .3 5.1h2.4L2 9l3.7-5.4H3.3z"/></svg>`;
// A clock glyph (CodexBar's reset-credit icon), drawn so no emoji font is needed.
export const clockIcon = () => '<svg class="ico-clock" viewBox="0 0 10 10" aria-hidden="true"><circle cx="5" cy="5" r="4"/><path d="M5 2.6V5l1.7 1.1"/></svg>';
// Tooltip text: lines joined by a newline, escaped for an attribute.
export const tip = lines => esc(lines.filter(Boolean).join('\n'));
// Size of a flexible area measured by the controller (the view leaves a [data-fill] slot; see mfd.js).
export const fill = (ui, name, fb) => ui.fill?.[name] || fb;
