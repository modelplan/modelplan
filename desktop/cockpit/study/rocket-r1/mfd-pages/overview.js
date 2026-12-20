// 总览 (V1-FINAL §8.1, r5-1 option A): three layers from top to bottom. 1 the alert rows (tightest first, two or three lines at
// most, "+N ▸" for the rest); 2 the totals row (the range's ≈cost large, its tokens beside it, ≈cost per day on the right,
// "since MM-DD" instead of the range when the record is shorter); 3 one bar per day (per hour for Today), stacked in the
// subscription colours, its height the day's ≈cost from zero. No price data means no bars: there is no token fallback.
// The Grid key switches layer 3 to the day-by-hour heatmap (D390). Pure view (spec 2.6).
import {t} from '../../../shared/runtime/i18n.js';
import {chartPalette} from '../chart-colours.js';
import {esc, tok, unit, md, mon, wd, tip, fill} from '../../../shared/runtime/mfd-pages/fmt.js';
import {accountsIn, rangeKey} from './scope.js';
import {statusItems,statusRow} from './public-helpers.js';
import {bullet, sentenceHtml} from './alerts.js';

// The same local wall time `back` calendar days earlier: a day across a DST change is 23 or 25 hours, so fixed 24-hour
// steps would date a bucket a day off (audit F 6). The series are indexed by local calendar day (prototype-history.ts).
const daysBefore = (ms, back) => { const x = new Date(ms); return new Date(x.getFullYear(), x.getMonth(), x.getDate() - back, x.getHours(), x.getMinutes(), x.getSeconds(), x.getMilliseconds()).getTime(); };

// D667 (owner 2026-12-09): the red and amber quota lines no longer stand at the top of the big screen; they belong to the
// ALERT lamp, which opens the full list (the 提醒 page) while they are unread. The slot keeps only the list-only lines (reset
// news, peaks, lower-effort advice, unreadable and kept readings, banked resets about to expire), and stays the same height.
const lampLine = x => (x.level === 'red' || x.level === 'amber') && (x.topic === undefined || x.topic === 'quota');
function alertItems(d) {
  let a = statusItems(d.alerts);
  // Three or more subscriptions that cannot be read merge into one grey line (V1-FINAL §8.1). A retained (stale) reading is
  // not unreadable: it keeps its own line with the reading's age.
  const grey = a.filter(x => x.level === 'grey' && x.kind === 'unreadable');
  // b7-owner-11j: the merged line names the subscriptions it stands for (its hover) and, like every unreadable row, opens
  // Settings › Subscriptions on a press (the deck answers [data-settings]).
  if (grey.length >= 3) a = [...a.filter(x => !grey.includes(x)), {level: 'grey', kind: 'unreadable', settings: true, text: t('mfd.ovUnreadN', {n: grey.length}), tip: t('mfd.ovUnreadTip', {names: grey.map(x => x.name).filter(Boolean).join(' · ')})}];
  return a;
}
const alertRow = (x, more = '') => `<li class="al-${x.level}${x.settings ? ' al-go' : ''}"${x.news ? ` data-news="${esc(x.news)}"` : ''}${x.settings ? ' data-settings=""' : ''} data-tip="${esc(x.tip || x.text)}">${bullet(x)}<span>${sentenceHtml(x.text)}</span>${more}</li>`;
// D536 R1: the overview's alert slot has a fixed height whatever the alert count, so the chart under it never moves: two lines
// ("No alerts" when empty, the "+N ▸" button at the end of line 2); one line on a short cockpit (V1-FINAL §13).
export function alertSlot(d, {short = false} = {}) {
  const a = alertItems({...d, alerts: (d.alerts || []).filter(x => !lampLine(x))}), lines = short ? 1 : 2, shown = a.slice(0, lines), rest = a.length - shown.length;
  // D667: an empty slot is blank (the lamp says whether anything is unread), never "No alerts" beside a lit lamp.
  const body = a.length ? shown.map((x, i) => alertRow(x, rest > 0 && i === shown.length - 1 ? `<button class="ov-more" data-mfd="alerts">${t('mfd.moreAlerts', {n: rest})}</button>` : '')).join('') : `<li class="ov-none" aria-hidden="true"></li>`;
  return `<ul class="mfd-alerts ov-alerts${short ? ' short' : ''}" data-slot="alerts">${body}</ul>`;
}

export function alertList(d, {max = 3} = {}) {
  const a = alertItems(d);
  if (!a.length) return '';
  const shown = a.length > max ? a.slice(0, max - 1) : a;
  const row = x => `<li class="al-${x.level}${x.settings ? ' al-go' : ''}"${x.news ? ` data-news="${esc(x.news)}"` : ''}${x.settings ? ' data-settings=""' : ''} data-tip="${esc(x.tip || x.text)}">${bullet(x)}<span>${sentenceHtml(x.text)}</span></li>`;
  return `<ul class="mfd-alerts">${shown.map(x => statusRow(x) || row(x)).join('')}${
    a.length > shown.length ? `<li class="al-more"><button data-mfd="alerts">${t('mfd.moreAlerts', {n: a.length - shown.length})}</button></li>` : ''}</ul>`;
}

const series = (d, ui) => accountsIn(d, ui).map(a => ({a, daily: d.daily.find(x => x.accountId === a.id)})).filter(x => x.daily);
// The ≈cost series of the selected subscriptions, in the same shape as the token series (the values are US dollars).
const costSeries = (d, ui) => accountsIn(d, ui).map(a => ({a, daily: d.cost?.daily.find(x => x.accountId === a.id)})).filter(x => x.daily);

// §0: "≈$64". Below $100 two significant digits, from $100 whole dollars, from $1000 "≈$1.2k". The same in both languages.
export function usd(v) {
  if (!Number.isFinite(v) || v < 0) return '--';
  if (v === 0) return '≈$0';
  if (v < .01) return '<$0.01';
  if (v < 100) return `≈$${Number(v.toPrecision(2))}`;
  if (v < 999.5) return `≈$${Math.round(v)}`;
  const k = v / 1000;
  return k < 999.5 ? `≈$${Number(k.toPrecision(k < 100 ? 2 : 3))}k` : `≈$${Number((k / 1000).toPrecision(2))}M`;
}
const textWidth = str => [...String(str)].reduce((w, ch) => w + (/[　-鿿＀-￯]/.test(ch) ? 10 : 5.6), 0);
const startOfDay = ms => { const x = new Date(ms); return new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime(); };
const mmdd = ms => { const x = new Date(ms); return `${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
const sums = (costs, n) => {
  let recorded = false, usdSum = 0, priced = 0, unpriced = 0;
  for (const {daily} of costs) daily.values.slice(-n).forEach((v, i, all) => {
    const at = daily.values.length - all.length + i;
    if (v != null) { recorded = true; usdSum += v; }
    priced += daily.priced?.[at] ?? (v > 0 ? 1 : 0); unpriced += daily.unpriced?.[at] ?? 0;
  });
  return {recorded, usd: priced > 0 ? usdSum : null, tokens: priced + unpriced, unpricedShare: priced + unpriced > 0 ? unpriced / (priced + unpriced) : null};
};
// The range's cost figures for the selected subscriptions. Today is the local calendar day's daily bucket, not the last
// 24 hourly ones (a producer may have day-only cost); a range without priced usage has no cost at all.
const rangeCost = (costs, ui) => costs.length ? sums(costs, ui.days === 24 ? 1 : ui.days) : null;

// The totals row. Today's tokens are known only when every selected subscription has a reading; an unknown one is not a
// zero, and an unknown total is left out rather than written "--".
function totals(d, ui, list, costs) {
  const todays = accountsIn(d, ui).map(a => a.todayTokens), todayTokens = todays.length && todays.every(Number.isFinite) ? todays.reduce((s, v) => s + v, 0) : null;
  // Without any daily record only Today's reading exists: the row then says Today, whatever the range key shows.
  const n = ui.days, today = n === 24 || !list.length;
  const c = rangeCost(costs, {days: today ? 24 : n});
  // With a cost section the tokens are the ones the cost counts (priced or not, input and output); else the output tokens.
  const tokens = c?.recorded ? c.tokens : today ? todayTokens : list.length ? list.reduce((s, x) => s + x.daily.values.slice(-n).reduce((p, v) => p + (v || 0), 0), 0) : null;
  const money = c?.usd ?? null;
  const since = !today && d.recordStart != null && d.recordStart > daysBefore(startOfDay(d.now), n - 1) ? d.recordStart : null;
  const covered = since == null ? n : Math.max(1, Math.round((startOfDay(d.now) - since) / 864e5) + 1);
  if (money == null && tokens == null) return '';
  const label = since != null ? t('mfd.ovSince', {d: mmdd(since)}) : t(today ? 'mfd.ovToday' : n === 7 ? 'mfd.ov7d' : 'mfd.ov30d');
  // D464/D474 (b7-owner-5): tokens are the headline, ≈$ is the small figure beside it; ≈$ leads only when no token count exists.
  // D536 R2: six fixed cells on one baseline (label, total, unit, ≈$, spacer, per day); an absent figure leaves its cell empty.
  const per = money != null && !today ? `<span class="ov-per"><i>${t('mfd.ovPerDay')}</i> <em>${usd(money / covered)}</em></span>` : '<span class="ov-pad"></span>';
  return `<div class="ov-top"><span class="lbl">${esc(label)}</span><b class="ov-total">${esc(tokens != null ? tok(tokens) : usd(money))}</b>${tokens != null ? `<span class="ov-unit">${t('mfd.ovToken')}</span>` : '<span class="ov-pad"></span>'}${money != null && tokens != null ? `<span class="ov-usd">${usd(money)}</span>` : '<span class="ov-pad"></span>'}<span class="sp"></span>${per}</div>`;
}

// Equal width buckets, no interpolation. `list` holds the ≈cost series (US dollars per day, or per hour for Today) with the tokens behind
// them. D656: under 全部 (no subscription scope) the bars plot tokens (priced + unpriced), the same unit as the headline, so a subscription
// whose use is nearly free still shows; ≈$ stays in the hover. A subscription scope plots ≈$. A null day has no record and draws
// nothing, a recorded zero draws the 3 px base. Gaps consume display pixels, never data height.
export function overviewBars(d,ui,list){
 const {w:W,h:H}=fill(ui,'ov',{w:260,h:110}),hourly=ui.days===24,instants=d.cost?.hourly?.[0]?.instants,n=hourly?(instants?.length||24):ui.days,byTokens=!ui.scope,fmt=byTokens?tok:usd;
 const palette=chartPalette(d.accounts.filter(a=>list.some(x=>x.a.id===a.id))),byId=new Map(palette.map(x=>[x.id,x]));
  const today=(a,i)=>instants?.[i]!=null&&instants[i]<startOfDay(d.now)?null:a;
 const hourRow=x=>d.cost?.hourly?.find(h=>h.accountId===x.a.id);
 // v: what is drawn (tokens under 全部, else ≈$); u: the ≈$ of the same bucket, for the hover.
 const usdOf=x=>hourly?(hourRow(x)?.values||Array(24).fill(null)).map(today):x.daily?x.daily.values.slice(-n):Array(n).fill(null);
 // A05: with no cost section the bars plot the admitted token history itself (x.tokens, the daily token series); the hover then has no ≈$.
 const tokOf=x=>x.tokens?x.tokens.values.slice(-n).map(v=>v==null?null:v):hourly?(hourRow(x)?.tokens||Array(24).fill(null)).map(today):x.daily.values.slice(-n).map((v,i,all)=>{const at=x.daily.values.length-all.length+i;return v==null?null:(x.daily.priced?.[at]??(v>0?1:0))+(x.daily.unpriced?.[at]??0);});
 const ser=list.map(x=>({a:x.a,fill:byId.get(x.a.id).fill,u:usdOf(x),v:byTokens?tokOf(x):usdOf(x)}));
 const total=Array.from({length:n},(_,i)=>ser.reduce((s,x)=>s+(x.v[i]||0),0));
 // D536 R3: top 12 (the max label), a 13 px axis band under the base; every slot is a day (or an hour) across the whole width.
 const max=Math.max(...(ui.stack?total:ser.flatMap(x=>x.v.map(v=>v||0))),0),top=12,base=Math.max(top+12,H-13);
 const pitch=W/n,bw=!hourly&&n===7?Math.min(30,Math.round(pitch*.62)):Math.max(3,pitch-2),off=(pitch-bw)/2,height=base-top;
 // The 2 px gaps between layers belong to each day's own stack. The scale makes the tallest stack, gaps included, over all days
 // exactly as high as the dashed line.
 let scale=0;
 if(max>0){const fits=total.map((v,i)=>v>0?(height-(ui.stack?Math.max(0,ser.filter(x=>(x.v[i]||0)>0).length-1)*2:0))/v:Infinity);scale=ui.stack?Math.min(...fits):height/max;}
 const hourOf=i=>instants?.[i]!=null?new Date(instants[i]).getHours():i,labelled=new Map();
 // Labels sit under the slot centre: every day at 7 days, every 7th at 30 days, 00/06/12/18 for Today. The last one is the current day / hour.
 if(hourly)for(let i=0;i<n;i++)if(hourOf(i)%6===0)labelled.set(i,p2(hourOf(i)));

 if(!hourly&&n<=7)for(let i=0;i<n;i++)labelled.set(i,i===n-1?t('mfd.todayAxis'):wd(daysBefore(d.now,n-1-i),ui));
 if(!hourly&&n>7)for(let i=n-1;i>=0;i-=7)labelled.set(i,i===n-1?t('mfd.todayAxis'):mmdd(daysBefore(d.now,n-1-i)));
 const curIdx=hourly?(instants?n-1:new Date(d.now).getHours()):n-1;
 let body='';
 for(let i=0;i<n;i++){
  const at=instants?.[i], stamp=hourly?(at!=null?new Date(at).toLocaleTimeString(ui.lang,{hour:'2-digit',minute:'2-digit',hour12:false,timeZoneName:'shortOffset'}):`${String(i).padStart(2,'0')}:00`):md(daysBefore(d.now,n-1-i),ui);
  const per=ser.filter(x=>x.v[i]!=null),both=x=>byTokens&&x.u[i]>0?`${tok(x.v[i])} · ${usd(x.u[i])}`:fmt(x.v[i]),usdTotal=ser.reduce((s,x)=>s+(x.u[i]||0),0),
   lines=[`${stamp} · ${per.length?byTokens&&usdTotal>0?`${tok(total[i])} · ${usd(usdTotal)}`:fmt(total[i]):t('mfd.noRecord')}`,...per.map(x=>`${x.a.short} ${both(x)}`)];
  let y=base;
  const active=ser.filter(x=>(x.v[i]||0)>0),last=active.at(-1);
  const rects=ser.map((x,j)=>{const value=x.v[i];if(!(value>0))return '';const bh=value*scale;
   const xx=ui.stack?i*pitch+off:i*pitch+off+j*bw/Math.max(1,ser.length),ww=ui.stack?bw:Math.max(.2,bw/Math.max(1,ser.length)-.5);
   const yy=ui.stack?y-bh:base-value*scale; if(ui.stack)y=yy-2;
   const h=ui.stack?bh:value*scale,rad=ui.stack&&x!==last?0:Math.min(1.5,h/2,ww/2);
   // Only top corners are rounded. Small values retain their true height.
   const path=`M${xx},${yy+h}V${yy+rad}Q${xx},${yy} ${xx+rad},${yy}H${xx+ww-rad}Q${xx+ww},${yy} ${xx+ww},${yy+rad}V${yy+h}Z`;
   return `<path class="ov-bar" data-sub="${esc(x.a.id)}" data-value="${value}" d="${path}" fill="${x.fill}"/>`;
  }).join('');
  // A recorded day that cost nothing (or a day without sessions after the record started) keeps a 3 px base; a day before the record has nothing.
  const dayEnd=hourly?0:daysBefore(startOfDay(d.now),n-1-i)+864e5,afterStart=!hourly&&d.recordStart!=null&&dayEnd>d.recordStart,stub=(afterStart||per.length)&&!active.length?`<rect class="ov-stub" x="${i*pitch+off}" y="${base-3}" width="${bw}" height="3"/>`:'';
  body+=`<g class="ov-bucket${i===n-1?' ov-last':''}" data-hour="${hourly?i:''}" data-total="${total[i]}" data-tip="${tip(lines)}"><rect class="ov-hit" x="${i*pitch}" y="0" width="${pitch}" height="${H}"/>${rects}${stub}</g>`;
 }
 // The one dashed line carries the highest value (no other scale). Axis labels: clamped to the chart edges, today's in ink.
 const ticks=[...labelled].sort((p,q)=>p[0]-q[0]).map(([i,label])=>{const cx=(i+.5)*pitch,half=textWidth(label)/2,edge=cx-half<0?'start':cx+half>W?'end':'middle';
  return `<text class="ov-ax${i===curIdx?' cur':''}" x="${edge==='start'?0:edge==='end'?W:cx}" y="${H-2}" text-anchor="${edge}">${esc(label)}</text>${!hourly&&n>7?`<path class="ov-tick" d="M${cx} ${base}v3"/>`:''}`;}).join('');
 return `<svg class="ov-chart" data-mode="${ui.stack?'stack':'split'}" data-buckets="${n}" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" data-unit="${byTokens?'tokens':'usd'}" aria-label="${t(hourly?(byTokens?'mfd.ovHourAriaTok':'mfd.ovHourAria'):(byTokens?'mfd.ovChartAriaTok':'mfd.ovChartAria'),{d:n})}">
 ${max>0?`<path class="ov-grid" d="M0 ${top}H${W}"/><text class="ov-max" x="${W}" y="${top-3}" text-anchor="end">${esc(fmt(max))}</text>`:''}<path class="ov-base" d="M0 ${base+.5}H${W}"/>${body}${ticks}</svg>`;
}
const importNote=(imp,v)=>imp>0&&imp<v?` · ${t('mfd.importedPart',{v:tok(imp)})}`:imp>0&&imp>=v?` · ${t('mfd.importedDay')}`:'';

/* 点阵 (D390): the current range as a day-by-hour grid. Columns are the days of the range, rows are six four-hour bands
   (Today: one row of 24 hours). Only hours the hourly series records have a cell; the wire keeps hourly rows for 30 days (D402),
   so 7天 and 30天 fill, and a range without any hourly record says so. Neutral LCD ink in 全部, the vendor
   colour in a subscription scope. Hover: the day, the hours and the tokens per subscription. */
const BAND = 4;
const hourlySeries = (d, ui) => accountsIn(d, ui).map(a => ({a, h: (d.hourlyLong || d.hourly || []).find(x => x.accountId === a.id)})).filter(x => x.h).map(x => ({a: x.a, instants: x.h.instants, values: x.h.values}));
// The selected subscriptions' tokens of the day `back` days ago: the daily token series, else the cost series' token count
// (priced + unpriced). A subscription with no record that day is left out; an unknown day is not a zero.
function dailyTokens(d, ui, back) {
  const out = [];
  for (const a of accountsIn(d, ui)) {
    const own = d.daily?.find(x => x.accountId === a.id)?.values, at = own ? own.length - 1 - back : -1;
    let v = at >= 0 ? own[at] : null;
    if (v == null) { const c = d.cost?.daily?.find(x => x.accountId === a.id), ci = c ? c.values.length - 1 - back : -1; if (ci >= 0 && c.values[ci] != null) v = (c.priced?.[ci] ?? 0) + (c.unpriced?.[ci] ?? 0); }
    if (v != null) out.push({a, v});
  }
  return out;
}
export function heatCells(d, ui, list = hourlySeries(d, ui)) {
  const today = ui.days === 24, cols = today ? 24 : ui.days, rows = today ? 1 : 24 / BAND, t0 = startOfDay(d.now);
  const days = Array.from({length: cols}, (_, k) => today ? t0 : daysBefore(t0, cols - 1 - k));
  const cells = [];
  for (let col = 0; col < cols; col++) for (let row = 0; row < rows; row++) cells.push({col, row, at: days[col], from: today ? col : row * BAND, to: today ? col + 1 : (row + 1) * BAND, recorded: false, total: 0, per: []});
  const at = (day, hour) => cells[today ? hour : days.indexOf(day) * rows + Math.floor(hour / BAND)];
  for (const s of list) s.instants.forEach((ms, i) => {
    const v = s.values[i]; if (v == null || ms > d.now) return;
    const x = new Date(ms), day = startOfDay(ms);
    if (today ? day !== t0 : !days.includes(day)) return;
    const c = at(day, x.getHours()); if (!c) return;
    c.recorded = true; c.total += v;
    const p = c.per.find(q => q.a.id === s.a.id) || (c.per.push({a: s.a, v: 0}), c.per.at(-1)); p.v += v;
  });
  // b7-owner-5: a day the hourly series has no row for is drawn from its daily total as a day band (every band of the day
  // lit alike, the total spread over the bands so it scales against the hourly cells beside it; b8-owner-5 draws them as the same small cells); never an empty day while
  // the bars have data. A day with any hourly cell keeps its hourly cells. Today's one-row grid is hourly only.
  if (!today) for (let col = 0; col < cols; col++) {
    if (cells.some(c => c.col === col && c.recorded)) continue;
    const back = cols - 1 - col, per = dailyTokens(d, ui, back); if (!per.length) continue;
    const total = per.reduce((s, x) => s + x.v, 0);
    for (const c of cells.filter(c => c.col === col)) Object.assign(c, {recorded: true, band: true, total: total / rows, dayTotal: total, per});
  }
  // Four linear steps of the busiest cell (the busiest is always the darkest); a recorded zero is step 0.
  const max = Math.max(0, ...cells.filter(c => c.recorded).map(c => c.total));
  for (const c of cells) c.step = !c.recorded ? null : c.total <= 0 ? 0 : Math.min(4, Math.ceil(c.total / max * 4));
  return {cells, cols, rows, today, days, any: cells.some(c => c.recorded)};
}
const p2 = n => String(n).padStart(2, '0');
function heatmap(d, ui) {
  const {w: AW, h: AH} = fill(ui, 'ov', {w: 300, h: 110}), g = heatCells(d, ui);
  if (!g.any) return `<p class="ov-heat-empty">${t('mfd.heatNoHours')}</p>`;
  const gap = 2, top = 12, lab = g.today ? 0 : 16, note = 0;
  const cw = Math.max(4, Math.min(g.today ? 18 : 28, Math.floor((AW - lab + gap) / g.cols - gap))), ch = Math.max(6, Math.min(g.today ? 24 : 20, Math.floor((AH - top - note + gap) / g.rows - gap)));
  const W = lab + g.cols * (cw + gap) - gap, H = top + g.rows * (ch + gap) - gap, x0 = Math.max(0, Math.floor((AW - W) / 2)), y0 = Math.max(0, Math.floor((AH - note - H) / 2));
  const colour = ui.scope ? accountsIn(d, ui)[0]?.colour : null, nowHour = new Date(d.now).getHours();
  const rects = g.cells.map(x => {
    if (x.step == null) return '';
    const day = md(g.days[x.col], ui), hours = g.today ? `${p2(x.from)}:00` : `${p2(x.from)}:00-${p2(x.to)}:00`;
    // b8-owner-5: a day without hourly data is the same small cells as an hourly day, every cell lit at the day's level.
    if (x.band) return `<rect class="hm nohour s${x.step}" x="${lab + x.col * (cw + gap)}" y="${top + x.row * (ch + gap)}" width="${cw}" height="${ch}" rx="1.2" data-tip="${tip([`${day} · ${t('mfd.heatDay')}`, ...x.per.map(p => `${p.a.short} ${tok(p.v)}`), t('mfd.heatDayNote')])}"/>`;
    return `<rect class="hm s${x.step} ${x.col === g.cols - 1 && x.from <= nowHour && nowHour < x.to ? 'today' : ''}" x="${lab + x.col * (cw + gap)}" y="${top + x.row * (ch + gap)}" width="${cw}" height="${ch}" rx="1.2" data-tip="${tip([`${day} ${hours}`, ...x.per.map(p => `${p.a.short} ${tok(p.v)}`)])}"/>`;
  }).join('');
  // D536 R3: the same column labels as the bars: every weekday at 7 days, every 7th date at 30, 00/06/12/18 for Today.
  const labelText = i => g.today ? p2(i) : i === g.cols - 1 ? t('mfd.todayAxis') : g.cols <= 7 ? wd(g.days[i], ui) : mmdd(g.days[i]);
  const labelAt = g.today ? [0, 6, 12, 18].filter(i => i < g.cols) : g.cols <= 7 ? g.days.map((_, i) => i) : g.days.map((_, i) => i).filter(i => (g.cols - 1 - i) % 7 === 0);
  const marks = labelAt.map(i => { const text = labelText(i), cx = lab + i * (cw + gap) + cw / 2, half = textWidth(text) / 2, edge = cx - half < 0 ? 'start' : cx + half > W ? 'end' : 'middle';
    return `<text class="hm-m${i === g.cols - 1 ? ' cur' : ''}" x="${edge === 'start' ? 0 : edge === 'end' ? W : cx}" y="9" text-anchor="${edge}">${esc(text)}</text>`; });
  const bands = g.today ? '' : Array.from({length: g.rows}, (_, r) => `<text class="hm-m" x="0" y="${top + r * (ch + gap) + ch / 2 + 3}">${p2(r * BAND)}</text>`).join('');
  return `<svg class="ov-heat ${colour ? 'vendor' : ''}" style="left:${x0}px;top:${y0}px;${colour ? `--hv:${colour}` : ''}" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${t(g.today ? 'mfd.heatAriaToday' : 'mfd.heatAria', {d: g.cols})}">${marks.join('')}${bands}${rects}</svg>`;
}


export const overview = {
  id: 'overview', title: 'mfd.pOverview',
  optionKeys: ui => [
    // CKP-MFD-62 (D390): the key switches between the bars and the day-by-hour heatmap; its hint follows the mode (G3-172:
    // the lit side always names what is drawn).
    {id: 'chart', hint: t(ui.chart === 'grid' ? 'mfd.oGridHint' : 'mfd.oBarsHint'), a: {value:'bars', text: t('mfd.oBars'), on: ui.chart !== 'grid'}, b: {value:'grid', text: t('mfd.oGrid'), on: ui.chart === 'grid'}},
    // CKP-SHELL-50: the app's range; Today is the 24-hour chart (ui.days follows the range in the deck).
    rangeKey(ui),
    // Stack / split shapes the bars only; the heatmap has no layers to split.
    ui.chart === 'grid' ? null : {id:'stack',a:{value:'stack', text:t('mfd.oStack'),on:ui.stack},b:{value:'split', text:t('mfd.oSplit'),on:!ui.stack}},
    null],
  render(d, ui) {
    // D536: four fixed regions. R1 the alert slot (30 px, always there; one line on a short cockpit, V1-FINAL §13), R2 the totals
    // row, R3 the chart (the only flexible region, data-fill), R4 the foot the deck adds. Every state keeps the regions in place.
    const short = fill(ui, 'page', {w: 330, h: 190}).h - 12 < 140;
    const alerts = alertSlot(d, {short}), accounts = accountsIn(d, ui);
    const list = series(d, ui), costs = costSeries(d, ui);
    const todays = accounts.map(a => a.todayTokens), todayKnown = todays.length > 0 && todays.every(Number.isFinite);
    const ghost = '<div class="ov-ghost" aria-hidden="true"></div>', box = inner => `<div class="mfd-fill ov-state">${inner}</div>`;
    // First read: nothing recorded, no reading yet. A placeholder block stands where the totals will be.
    if (accounts.length && accounts.every(a => a.state === 'loading' || a.state === 'none') && !list.length && !todayKnown)
      return `${alerts}<div class="ov-top ov-skel" aria-busy="true"><i></i></div>${box('')}`;
    // No usage record: the alert rows stay, and three lines say why the rest is empty (in the chart region only).
    // D390 (macrevb-1212-2): the lit Grid key says its own hourly empty state, never the Bars message about future daily bars.
    if (!list.length && !todayKnown && ui.chart === 'grid')
      return `${alerts}${ghost}<div class="mfd-fill" data-fill="ov">${heatmap(d, ui)}</div>`;
    if (!list.length && !todayKnown)
      return `${alerts}${ghost}${box(`<div class="mp-empty ov-empty"><b>${t('mfd.ovNoRecord1')}</b><span>${t('mfd.ovNoRecord2')}</span><span>${t('mfd.ovNoRecord3')}</span></div>`)}`;
    const row = totals(d, ui, list, costs) || ghost;
    // Bars exist only with ≈cost for the selected subscriptions and range. The line under them says how much of that use had
    // no public price and so is not counted.
    const c = rangeCost(costs, ui), share = c?.unpricedShare;
    const instants = d.cost?.hourly?.[0]?.instants, ids = new Set(costs.map(x => x.a.id));
    // D656: under 全部 the bars plot tokens, so priced use is not needed; a scope plots ≈$ and still needs a price.
    const byTokens = !ui.scope, key = byTokens ? 'tokens' : 'values';
    // A05: under 全部 without a recorded cost section the admitted token history is plotted on its own (the totals row's
    // fallback); a day range only, as the Today chart needs hourly rows. A scope still plots ≈$ and needs a price.
    const fromTokens = byTokens && !c?.recorded && ui.days !== 24 && list.some(x => x.daily.values.slice(-ui.days).some(v => v > 0));
    const plot = fromTokens ? list.map(x => ({a: x.a, tokens: x.daily})) : costs;
    const bars = fromTokens || (byTokens ? c?.tokens > 0 : c?.usd != null) && (ui.days !== 24 || (d.cost.hourly || []).some(h => ids.has(h.accountId) && (h[key] || []).some((v, i) => v != null && !(instants?.[i] < startOfDay(d.now)))));
    const chart = (ui.chart === 'grid' ? `<div class="mfd-fill" data-fill="ov">${heatmap(d, ui)}</div>` : bars ? `<div class="mfd-fill" data-fill="ov">${overviewBars(d, ui, plot)}</div>` : box(`<p class="ov-noprice">${t('mfd.ovNoPrice')}</p>`))
      + (share > 0 ? `<p class="ov-note">${t('mfd.ovUnpriced', {p: share < .01 ? '<1' : Math.round(share * 100)})}</p>` : '');
    return `${alerts}${row}${chart}`;
  },
  onClick(act, val, ui) {
    if (act === 'opt' && val === 'chart') return {patch: {mfdChart: ui.optionChoice != null ? (ui.optionChoice === 'grid' ? 'grid' : 'bars') : ui.chart === 'grid' ? 'bars' : 'grid'}};
    if (act === 'opt' && val === 'range') return {range: ui.optionChoice};
    if (act === 'opt' && val === 'stack') return {patch: {mfdStack: ui.optionChoice != null ? ui.optionChoice === 'stack' : !ui.stack}};
    if (act === 'alerts') return {open: ['alerts', {from: 'mfd', key: 'alerts'}]};
    return null;
  },
};
