// Round G, owner-approved task 09. Pure view; positional windows, one aligned number per cell.
import {t,has,formatCredits} from '../../shared/runtime/i18n.js';
import {esc, dhm, tok, hm, approxCost, countdown} from './mfd-pages/engine-fmt.js';
import {fillColour, numberColour} from './colour-mode.js';
import {emptyKey, emptyColumn} from './empty-bays.js';
import './strings/engine.js';
import '../../shared/runtime/strings/common.js';
import './strings/review49.js';
const TAG = {'5h':'eng.t5h', day:'eng.tDay', week:'eng.tWeek', month:'eng.tMonth'};
const LABEL = {'5h':'eng.row5h', day:'eng.rowDay', week:'eng.rowWeek', month:'eng.rowMonth'};
const H = 3600e3;
// D464: the range row holds the big token figure (32 px); the reserve is one quiet line (26 px).
// The one source of the card's row heights (b7-owner-6): the label column and every column take this same template, and the
// Today and Reserve heights are the CSS variables --eng-row-t / --eng-row-r (prototype-engine.css), so a row and its label
// can never be sized apart. Every row's content and its label are centred in their own track.
export const rowsTemplate = m => [m.rows.length ? `repeat(${m.rows.length},minmax(0,1fr))` : '', 'var(--eng-row-t)', m.reserve ? 'var(--eng-row-r)' : ''].filter(Boolean).join(' ');
// B3 (owner 11-29): the numbers of the reserve line (reset count, credits, balance) use value ink; the words stay quiet.
const NUM = /([$¥€]?\d[\d,.]*)/;
export const numInk = text => String(text).split(NUM).map((p, i) => i % 2 ? `<b class="qrv-n">${esc(p)}</b>` : esc(p)).join('');
const bar = c => `<span class="qmeter"><span class="qbar">${Array.from({length:10},(_,i)=>`<i${i<c.lit?' class="on"':''}></i>`).join('')}</span>${c.timeLit==null?'':`<span class="qtime" data-frac="${c.timeLeft}" aria-hidden="true">${Array.from({length:10},(_,i)=>`<i${i<c.timeLit?(i===c.timeLit-1?' class="on cur"':' class="on"'):''}></i>`).join('')}</span>`}</span>`;
const paint = c => ` style="--qf:${fillColour(c.level)||'var(--lcd-muted)'};--qn:${numberColour(c.level)||'var(--lcd-ink)'}"`;
// G3-109: an extra whose period has no copy (role "other") shows its name alone, never a raw key like extra.per.other.
const extraName = c => c.name || t('eng.other');
const extraPer = c => has('extra.per.'+c.period) ? t('extra.per.'+c.period) : null;
const periodTag = c => c.extra ? (extraPer(c) ? t('extra.name',{n:extraName(c),p:extraPer(c)}) : extraName(c)) : t(TAG[c.period]||'eng.other');
// D417: an extra window's name is a short label (MCP, Opus, Fable: at most 6 characters) shown in full on every width.
const NAME_MAX = 5;
// The six-column cell cannot fit "Sonnet" beside its time (fit spec D417), so its narrow variants use the defined short form.
const NARROW = {Sonnet: 'Snt'};
const narrowName = c => NARROW[extraName(c)] || extraName(c);
const fitsNarrow = c => [...narrowName(c)].length <= (c.named ? NAME_MAX : 3);
const extraShort = c => fitsNarrow(c) ? narrowName(c) : extraPer(c) ? t('extra.nameShort',{n:[...extraName(c)][0],p:extraPer(c)}) : t('eng.other');
const ageText = m => m >= 60 ? t('age.hoursShort',{h:Math.floor(m/60)}) : t('age.minutesShort',{m:Math.floor(m)});
// D474 §3.2 / decision 1 (C26): a quota cell has two lines beside its number. Line 1 = the real reset ("4d14h 后重置",
// narrow "4d14h后"), ink-3 and never coloured. Line 2 = the estimate: "预计 2d16h 后用完" (narrow "2d16h用完"), always red (D514),
// only when it runs out before the reset, else nothing (D522: silence means fine); used up "已用完" and drawing "扣点中" in red.
// Each line is {full, short}; a narrow cell starts at its narrow form, a wide one falls back to it (host fit()).
// §3.4 失败·2h: the age of the kept reading in whole units (45m, 2h, 3d).
const failAge = m => m < 60 ? `${Math.max(1,Math.round(m))}m` : m < 1440 ? `${Math.round(m/60)}h` : `${Math.round(m/1440)}d`;
// D612 (Codex P1 on #1574): the hidden side's card and list say what the destination column says about a kept or old reading, next to its number.
export const hiddenQualifier = a => a.state === 'error-lastgood' ? t('eng.failedAge',{a:failAge(a.ageMin||0)}) : a.state === 'stale' && a.ageMin != null ? ageText(a.ageMin) : '';
const L = (full, short = full, cls = '') => ({full, short: short || full, cls});
const NONE = L('');
function lines(col,c,m,row,lead,named){
  const narrow=m.cls==='narrow', pick=(w,n,cls='')=>narrow?L(n,n,cls):L(w,n,cls);
  // CKP-ENG-50 / §3.4: no reading (or a kept reading that lapsed) is a dim "--" with 读不到 on line 1.
  if(col.state==='error'||c.lapsed) return [L(t('eng.unreadable'),t('eng.unreadable'),'dim'),NONE];
  // D275 / CKP-ENG-50: the latest attempt failed but a good reading is kept: its numbers stay, line 1 says how old.
  if(col.state==='error-lastgood') return [L(t('eng.failedAge',{a:failAge(col.ageMin||0)}),t('eng.failedShort')),NONE];
  if(c.noData) return [L(t('eng.noData')),NONE];
  // CKP-ENG-22: a stale reading says how old it is, once per column on its first populated cell's line 1.
  const age=col.state==='stale'&&col.ageMin!=null&&row===lead?ageText(col.ageMin):'';
  // CKP-ENG-26: an unknown reset time leaves line 1 empty (no "reset ?" in every cell); the hover still says it.
  // D667: a used-up window says when it comes back ("1d2h后恢复") in the neutral line-1 ink, and nothing in red; with no
  // known reset it says 已用完, also neutral.
  const usedUp=c.level==='grey';
  const reset=c.resetIn==null?NONE:usedUp?pick(t('eng.restoreLine',{t:countdown(c.resetIn)}),t('eng.restoreNarrow',{t:countdown(c.resetIn,{narrow:true})})):pick(t('eng.resetLine',{t:countdown(c.resetIn)}),t('eng.resetNarrow',{t:countdown(c.resetIn,{narrow:true})}));
  // D667: the run-out estimate ("预计 … 后用完") is the amber warning; the red is the bar and number of that cell.
  const est=c.drawing?L(t('eng.drawCell'),t('eng.drawCell'),'crit'):c.full?NONE:c.remaining===0?(usedUp&&c.resetIn!=null?NONE:L(t('eng.usedUp'),t('eng.usedUp')))
    :c.runOutMin!=null?pick(t('eng.estLine',{t:countdown(c.runOutMin)}),t('eng.estNarrow',{t:countdown(c.runOutMin,{narrow:true})}),'warn')
    :c.plenty?pick(t('eng.plenty'),t('eng.plentyNarrow'),'plenty')
    :NONE;
  const more=c.more?` +${c.more}`:'';
  const join=(...p)=>p.filter(Boolean).join(' ');
  // D667 (supersedes C33): the third-row heading is always 额外/Extra, so every extra cell names its own window. Wide: the name leads line 1.
  // Narrow: the name takes line 1 and the reset moves to line 2, unless the window also has an estimate (or is used up):
  // then the name moves into the hover and the lines stay reset / estimate.
  if(named&&narrow&&!est.full) return [L(join(named.narrow,age)+more),L(reset.full,reset.short)];
  if(named&&!narrow) return [L(join(named.wide,reset.full,age)+more,join(named.narrow,reset.short,age)+more),est];
  return [L(join(reset.full,age)+more,join(reset.short,age)+more),est];
}
// D474 §7.1: hover or focus shows the shared three-part card (src/hover-card.ts): title, facts, basis. The element carries
// the same text in its aria-label. `key` is stable across redraws so an open card survives a refresh.
const hcText = (title, facts, basis) => [title, ...facts, basis].filter(Boolean).join(' · ');
const hcAttrs = (key, title, facts, basis = '') => `data-hc="${esc(title)}" data-hc-key="${esc(key)}" data-hc-facts="${esc(facts.filter(Boolean).join('\n'))}" data-hc-basis="${esc(basis)}" aria-label="${esc(hcText(title, facts.filter(Boolean), basis))}"`;
const hoverTag = c => c.extra && has('extra.quota.'+c.period) ? t('extra.hover',{n:extraName(c),p:t('extra.quota.'+c.period)}) : periodTag(c);
function title(col,c,ui){return [col.name,hoverTag(c),c.value==null?t('eng.noReading'):t(ui.used?'eng.used':'eng.left',{v:Math.round(c.value)}),
  c.level==='low'?t('eng.lvLow'):c.level==='mid'?t('eng.lvMid'):'',c.runOutMin!=null?t('eng.runOut',{t:dhm(c.runOutMin)}):c.plenty?t('eng.plenty'):'',c.resetIn!=null?t('eng.resetIn',{t:dhm(c.resetIn)}):c.value!=null&&!col.grey?t('eng.resetUnknown'):'',
  c.lapsed||col.state==='error'?t('eng.unreadable'):'',(c.lapsed||col.grey)&&col.attemptAt!=null?t('eng.lastTry',{at:hm(col.attemptAt)}):''].filter(Boolean).join(' · ');}
// D535: dots tooltip fact: "time elapsed X% · used Y% · at this pace …" (only with a known time position and reading).
const paceFact=c=>c.timeLeft==null||c.remaining==null||c.lapsed?'':t('eng.hcPace',{e:Math.round((1-c.timeLeft)*100),u:Math.round(100-c.remaining),p:c.runOutMin!=null?t('eng.paceRunOut',{t:dhm(c.runOutMin)}):t('eng.paceLasts')});
function factsOf(col,c,ui){return [c.value==null?t('eng.noReading'):t(ui.used?'eng.used':'eng.left',{v:Math.round(c.value)}),
  c.level==='low'?t('eng.lvLow'):c.level==='mid'?t('eng.lvMid'):'',c.resetIn!=null?t('eng.resetIn',{t:dhm(c.resetIn)}):c.value!=null&&!col.grey?t('eng.resetUnknown'):'',
  c.runOutMin!=null?t('eng.runOut',{t:dhm(c.runOutMin)}):c.plenty?t('eng.plenty'):'',
  paceFact(c),
  c.lapsed||col.state==='error'?t('eng.unreadable'):'',(c.lapsed||col.grey)&&col.attemptAt!=null?t('eng.lastTry',{at:hm(col.attemptAt)}):''].filter(Boolean);}
const readBasis=(col,c)=>[c.runOutMin!=null?t('eng.hcEstimate'):'',col.ageMin!=null?t('eng.hcRead',{a:ageText(col.ageMin)}):''].filter(Boolean).join(' · ');
const qtxt=(l,n)=>`<em class="qtxt ql${n}${l.cls?' '+l.cls:''}" data-full="${esc(l.full)}" data-short="${esc(l.short)}">${esc(l.full)}</em>`;
function cell(col,c,row,m,ui,fresh,lead){
  const different=c.extra||c.period!==m.rowPeriods[row], tag=different?periodTag(c):'';
  // D667 (b11-owner-21): the third row's heading is always 额外 / Extra, so an extra cell always names its own window
  // (the heading used to turn into "MCP" when only one window kind was present, and back into 额外 when a second appeared).
  const named=c.extra?{wide:extraName(c),narrow:extraShort(c)}:different?{wide:tag,narrow:tag}:null;
  const [l1,l2]=lines(col,c,m,row,lead,named);
  const title_=t('eng.hcWindowTitle',{s:col.short,w:c.all&&c.all.length>1?t('eng.extra'):hoverTag(c)});
  const facts=c.all&&c.all.length>1?c.all.map(x=>title(col,x,ui).split(' · ').slice(1).join(' · ')):factsOf(col,c,ui);
  const hc=hcAttrs(`cell:${col.id}:${row}`,title_,facts,readBasis(col,c));
  const value=c.value==null||c.lapsed;
  return `<div class="qcell lv-${c.level}${c.extra?' qx':''}${c.drawing?' used':''}${c.noData?' nodata':''}${c.lapsed?' lapsed':''}" data-row="${row}" data-kind="${c.extra?'extra':c.kind}" data-tag="${esc(tag)}" data-more="${c.more||0}"${paint(c)} tabindex="0" ${hc} data-role="quota-cell">
    <span class="qline"><b class="qnum${fresh?' lcd-in':''}"><span class="qvalue">${value?'--':Math.round(c.value)}</span>${value?'':'<small>%</small>'}</b><span class="qlines">${qtxt(l1,1)}${l2.full?qtxt(l2,2):''}</span></span>${bar(c)}</div>`;
}
// D464 (reverses CKP-ENG-53's order, D290(2)): the range row leads with tokens, the big figure, then ≈cost, then speed;
// the host drops speed and then ≈cost when they do not fit; tokens never drop. No usage record at all: "quota only" (CKP-ENG-50).
const cap=r=>r==='today'?'Today':r;
const rangeName = (m, col) => t('eng.range' + cap(m.range || 'today'));
// §7.1 range-row tokens: the total, then input / cache write / cache read / output (zeros hidden; 含推理 on 7天 / 30天 only),
// the cache-read share, the ≈$ basis and the unpriced note. A shared-source 今天 cell explains itself (G-a).
function todayHover(col,m){
 const range=m.range||'today',title=t('eng.hcRangeTitle',{s:col.short,r:rangeName(m,col)});
 if(col.shared)return {title:t('eng.hcSharedTitle',{tool:col.tool||col.short}),facts:[t('eng.hcShared',{n:col.shared.subscriptions,tool:col.tool||col.short,total:tok(col.shared.total)})],basis:''};
 if(col.today==null)return null;
 const k=col.kinds,n=v=>tok(v),facts=[t('eng.hcTotal',{n:tok(col.today)})];
 if(k){
  const total=k.input+k.cacheWrite+k.cacheRead+k.output;
  if(k.input>0)facts.push(t('eng.hcInput',{n:n(k.input)}));if(k.cacheWrite>0)facts.push(t('eng.hcCacheWrite',{n:n(k.cacheWrite)}));if(k.cacheRead>0)facts.push(t('eng.hcCacheRead',{n:n(k.cacheRead)}));
  facts.push(t('eng.hcOutput',{n:n(k.output)})+(k.reasoning>0?' · '+t('eng.hcReasoning',{n:n(k.reasoning)}):''));
  if(k.cacheRead>0&&total>0)facts.push(t('eng.hcCacheShare',{p:Math.round(100*k.cacheRead/total)}));
 }
 const cost=approxCost(col.cost);if(cost)facts.push(t('eng.hcCost',{c:cost}));
 if(col.unpricedShare!=null&&col.unpricedShare>0)facts.push(t('eng.hcUnpriced',{p:Math.max(1,Math.round(100*col.unpricedShare))}));
 return {title,facts,basis:col.ageMin!=null?t('eng.hcRead',{a:ageText(col.ageMin)}):''};
}
function today(col,m){
 const range=m.range||'today';
 const cost=approxCost(col.cost);
 const parts=(col.shared?`<span class="qtokens shared">—</span>`:col.today==null?'':`<span class="qtokens">${tok(col.today)}</span>`)+(cost?`<span class="qcost" title="${esc(t('eng.costHint'))}" aria-label="${esc(cost+' · '+t('eng.costHint'))}">${esc(cost)}</span>`:'')+(col.speed==null?'':`<span class="qaverage" aria-label="${esc(t('eng.averageAria',{n:col.speed}))}">${Math.round(col.speed)}<em> t/s</em></span>`);
 if(!parts&&col.quotaOnly&&!col.noUsage){
  const hc=hcAttrs(`range:${col.id}`,t('eng.quotaOnlyAria'),[]);
  return `<button type="button" class="qrow qrow-t" tabindex="0" ${hc}><span class="qq">${t('eng.quotaOnly')}</span><span class="qq-why">${t('eng.quotaOnlyWhy')}</span><span class="qq-go">${t('eng.quotaOnlyGo')}</span></button>`;
 }
 const h=todayHover(col,m),hc=h?` tabindex="0" ${hcAttrs(`range:${col.id}`,h.title,h.facts,h.basis)}`:` aria-label="${esc(t(range==='today'?'eng.todayBasis':'eng.rangeBasis'))}"`;
 return `<div class="qrow qrow-t"${hc}>${parts||(col.noUsage?`<span class="qq">${t('eng.noUsage',{r:t('eng.noUsageRange'+cap(range))})}</span>`:'')}</div>`;}
// Within 48 h an expiry reads in whole hours ("40h"), under an hour in minutes.
const expiryLeft = m => m < 60 ? `${Math.max(1,Math.round(m))}m` : `${Math.round(m/60)}h`;
function reserve(col,m,ui){
  const r=col.reserve;if(!r)return '<div class="qrow qrow-r"></div>';
  // D474 §3.1 (CKP-ENG-52, C24, C43): one quiet line, "重置 3 次 · 1 次 40h 后到期" / "重置 1 次 · 点数 1,865". Only the
  // expiry clause is amber, and only for items expiring within 48 h (reserveSoon). Narrow: "3次·40h到期" (en "3 resets ·
  // 1 exp. 40h"); the points drop first. A banked reset confirmed during its news clock adds a plain blue "+1" (C3).
  const narrow=m.cls==='narrow', left=r.warn&&r.firstExpiry!=null?expiryLeft((r.firstExpiry-ui.now)/6e4):null;
  const words=r.cards==null?'':t(r.cards===1?'eng.resetWordOne':'eng.resetsWords',{n:r.cards}),compact=r.cards==null?'':t(r.cards===1?'eng.resetCompactOne':'eng.resetsCompact',{n:r.cards});
  const n=r.expiring||1, exp=left?t('eng.expires',{n,t:left}):'',expShort=left?t('eng.expiresShort',{n,t:left}):'',expSmall=left?t('eng.expiresNarrowest',{n,t:left}):'';
  const plus=r.plus>0?`<b class="qrv-plus" aria-hidden="true" data-news="${esc(r.plusMarks||'')}">+${r.plus}</b>`:'';
  // G3-109: a money balance arrives formatted and escaped; it reads "Balance $12.34", or the value alone when narrow.
  const points=r.money?t('eng.balance',{v:r.money}):r.credits==null?'':t('eng.points',{v:formatCredits(r.credits,ui.lang).replace('<','&lt;')});
  const aria=[words,r.plus>0?t('eng.plusAria',{n:r.plus}):'',exp,points].filter(Boolean).join(' · ');
  const f=(a,b)=>narrow?b:a;
  // The +1 sits beside the count, outside the fitted span (fit() rewrites the span's text).
  // Narrow with an expiry: if even the short pair does not fit, the host drops the count (data-drop) so the clause stays
  // whole ("reset exp. 40h"); the time is never cut.
  const drop=narrow&&left?' data-drop=""':'';
  const cards=(words?`<span class="qrv-c"${drop} data-full="${esc(f(words,compact))}" data-short="${esc(compact)}">${numInk(f(words,compact))}</span>`:'')+plus;
  const expiry=left?`<span class="qrv-x warn" data-full="${esc(f(exp,expShort))}" data-short="${esc(expShort)}" data-small="${esc(expSmall)}">${esc(f(exp,expShort))}</span>`:'';
  const pts=points&&!(narrow&&left)?`<span class="qrv-p"${r.money?` data-full="${esc(points)}" data-short="${esc(r.money)}"`:''}>${numInk(points)}</span>`:'';
  const sep=d=>`<i class="qrv-sep"${d} aria-hidden="true">${narrow&&ui.lang!=='en'?'·':' · '}</i>`;
  const parts=[cards,expiry,pts].filter(Boolean);
  // §7.1 reserve row: each banked reset with its expiry, the points, the balance.
  const lines=(r.list||[]).map(c=>c.expiresAt==null?t('eng.hcCardNoExpiry',{n:c.count}):t('eng.hcCardLine',{n:c.count,t:countdown(Math.max(0,(c.expiresAt-ui.now)/6e4))})),
    hcFacts=[...lines,r.plus>0?t('eng.plusAria',{n:r.plus}):'',r.money?t('eng.balance',{v:r.money}):r.credits==null?'':t('eng.hcPoints',{v:formatCredits(r.credits,ui.lang).replace('<','&lt;')})];
  return `<div class="qrow qrow-r${narrow?' narrow':''}" tabindex="0" ${hcAttrs('reserve:'+col.id,t('eng.hcReserveTitle',{s:col.short}),hcFacts,'')}>${parts.map((p,i)=>i?sep(i===1&&words&&drop?drop:'')+p:p).join('')}</div>`;
}
// Exactly two extra instruments in the wide-column prototype; missing history stays unplotted.
function detail(col, ui) {
 const values=col.usage7, valid=values?.length===7&&values.every(v=>Number.isFinite(v)&&v>=0);
 const max=valid?Math.max(1,...values):1;
 const points=valid?values.map((v,i)=>`${2+i*16},${30-v/max*26}`).join(' '):'';
 const cells=col.state==='ok'?Object.values(col.cells).filter(c=>c&&c.resetIn!=null):[];
 const c=cells.find(c=>c.runOutMin!=null)||cells[0];
 const run=c?.runOutMin, reset=c?.resetIn, known=reset!=null&&reset>0&&run!=null&&run>=0&&run<=reset;
 const runX=known?2+96*run/reset:null;
 const resetLabel=reset==null?'--':dhm(reset);
 return `<div class="eng-detail"><div class="eng-history" role="img" aria-label="${esc(t('eng.usage7'))}"><span>${t('eng.usage7')}</span><svg viewBox="0 0 100 34" preserveAspectRatio="none" aria-hidden="true"><path class="eng-track" d="M2 32H98"/>${valid?`<polyline points="${points}"/>`:''}</svg></div>
 <div class="eng-reset" role="img" aria-label="${esc(t('eng.timelineAria',{reset:resetLabel})+(known?' · '+t('eng.runOut',{t:dhm(run)}):''))}"><span class="eng-endpoints"><span>${t('eng.now')}</span><span aria-label="${esc(t('eng.resetPoint')+' · '+resetLabel)}">${resetLabel}</span></span><svg viewBox="0 0 100 12" preserveAspectRatio="none" aria-hidden="true"><path class="eng-track" d="M2 6H98"/><path d="M2 3V9${reset==null?'':'M98 2V10'}"/>${known?`<path class="eng-runout" d="M${runX} 1V11"/>`:''}</svg>${known?`<span class="eng-runout-label">${t('eng.runOutC',{t:dhm(run)})}</span>`:''}</div></div>`;
}
// CKP-ENG-50: a subscription still being read shows a dark placeholder in every row, no text; an unreadable one with
// nothing to show still says so in its first row.
const placeholder=(col,r)=>`<div class="qcell loading" data-row="${r}" aria-label="${esc(col.name+' · '+t('eng.loading'))}" data-role="quota-cell"><span class="qph" aria-hidden="true"></span></div>`;
const UNREAD={kind:'5h',period:'5h',remaining:null,value:null,level:'none',lit:0,timeLeft:null,timeLit:null,resetIn:null,resetAt:null,resetText:null,runOutMin:null};
function column(col,m,ui,changed){
 const cells=col.state==='error'&&!m.rows.some(r=>col.cells[r])?{...col.cells,[m.rows[0]]:UNREAD}:col.cells;
 return `<div class="ec${col.tint?' tint-'+col.tint:''}${col.grey?' grey':''}${col.off?' dimmed':''}" data-col="${esc(col.id)}" data-state="${esc(col.state)}" data-role="subscription-column">`+
 m.rows.map(r=>col.state==='loading'?placeholder(col,r):cells[r]?cell(col,cells[r],r,m,ui,changed.has(`${col.id}:${r}`),m.rows.find(x=>cells[x])):`<div class="qcell none" data-row="${r}" data-role="quota-cell"></div>`).join('')+today(col,m)+(m.reserve?reserve(col,m,ui):'')+(m.rich?detail(col,ui):'')+'</div>';}
// §7.1 key: full name · plan · alias · updated, and the news line during the clock.
const keyFacts=col=>[col.plan?t('eng.hcKeyPlan',{p:col.plan}):'',col.alias&&col.alias!==col.short?t('eng.hcKeyAlias',{a:col.alias}):'',col.updated||'',col.news?t(col.news==='confirmed'?'eng.newsConfirmed':'eng.newsAnnounced'):''].filter(Boolean);
const key=col=>`<button class="ek bd-r${col.on?' on':''}${col.off?' off':''}" data-sub="${esc(col.id)}" data-col="${esc(col.id)}" data-mat="part" aria-pressed="${col.on}" ${hcAttrs('key:'+col.id,col.name,keyFacts(col))} data-role="scope-key"><span class="ek-identity"><img class="lamp" src="assets/brands/${esc(col.logo)}" alt=""><span class="ek-name" data-full="${esc(col.short)}" data-short="${esc(col.alias||col.short)}" title="${esc(col.name)}">${esc(col.short)}</span></span><i class="bl" style="--v:${esc(col.colour)}"></i><span class="ki">${col.key}</span>${col.news?`<i class="ek-news ${col.news==='confirmed'?'solid':'hollow'}" data-news="${esc(col.newsMarks||'')}" role="img" aria-label="${esc(t(col.news==='confirmed'?'eng.newsConfirmed':'eng.newsAnnounced'))}"></i>`:''}</button>`;
// D667 (b11-owner-21, supersedes D417's per-page heading): the third row's heading is one fixed word, 额外 / Extra (eng.extra),
// on every page and with every set of columns; each cell carries its own window name (MCP, Opus, Fable, ...). A heading that
// changed with the columns on screen read as two different rows in two screenshots of the same cockpit.
function pageDescription(l,m) { return t('rev49.page',{p:l.page+1,names:(l.accounts||[]).map(a=>a.name+(a.status?' · '+t(a.status==='red'?'eng.lvLow':'eng.lvMid'):'')).join(', '),scope:t(m.scoped?'rev49.pageSub':'rev49.pageAll')}); }

// D612 (supersedes D376's "◀ 1/2 ▶" and D611's seam light): the hull-edge page key. One narrow key on the hull beside the strip
// end, "› N" on the right and "‹ N" on the left, N = how many subscriptions hide on that side. It sits outside the engine
// table's frame (the host widens .ck-eng over the cockpit's side padding), is the strip's own key material, and never glows:
// only its number turns red when a hidden subscription has an alert (the ALERT lamp's red). The group marker .eng-pgn carries
// the current page for the host; it draws nothing.
const pageSide = (m, side) => {
  const pages = m.leds.filter(l => side < 0 ? l.page < m.page : l.page > m.page);
  const items = pages.flatMap(l => l.accounts.map((a, j) => ({...a, k: (l.from ?? 0) + j + 1})));
  const adj = m.leds[m.page + side];
  const first = adj && adj.accounts.length ? (adj.from ?? 0) + 1 : null, last = first == null ? null : first + adj.accounts.length - 1;
  // D612: the plugin columns (Calendar, Resources) on the pages of that side; the hover card names them on its last row.
  const plugins = pages.flatMap(l => l.plugins || []);
  return {items, first, last, plugins, alert: items.filter(a => a.status)};
};
const pageKey = (m, side, total) => {
  const s = pageSide(m, side);
  const n = s.items.length, label = t(side > 0 ? 'eng.pgNextAria' : 'eng.pgPrevAria');
  const range = s.first == null ? '' : t('eng.pgRange', {a: s.first, b: s.last, n: total});
  const alerts = s.alert.map(a => t('eng.pgAlertName', {k: a.k, name: a.name}));
  const lvl = a => t(a.status === 'red' ? 'eng.lvLow' : 'eng.lvMid');
  const title = s.first == null ? label : t(side > 0 ? 'eng.pgCardNext' : 'eng.pgCardPrev', {a: s.first, b: s.last});
  // At most six rows: the plugin names take the last one, and a longer list ends with "N more" in place of its sixth.
  const rows = s.plugins.length ? 5 : 6, shown = s.items.length > rows ? rows - 1 : s.items.length;
  const facts = s.items.slice(0, shown).map(a => [a.k + ' ' + a.name, a.remaining == null ? '' : Math.round(a.remaining) + '%' + (hiddenQualifier(a) ? ' ' + hiddenQualifier(a) : ''), a.status ? lvl(a) : ''].filter(Boolean).join(' · '));
  if (s.items.length > rows) facts.push(t('eng.pgMore', {n: s.items.length - shown}));
  if (s.plugins.length) facts.push(s.plugins.join(' · '));
  const chevron = side > 0 ? 'M.75 .75 3.25 3.5 .75 6.25' : 'M3.25 .75 .75 3.5 3.25 6.25';
  return `<button type="button" class="eng-pk eng-pk-${side > 0 ? 'next' : 'prev'}${alerts.length ? ' alert' : ''}" data-role="subscription-page-key" data-bpage="${side}" data-mat="part" `
    + `aria-label="${esc(label)}" aria-description="${esc([range, ...alerts].filter(Boolean).join(', '))}" data-hc="${esc(title)}" data-hc-key="pager:${side}" data-hc-facts="${esc(facts.join('\n'))}" data-hc-basis="">`
    + `<svg class="eng-chev" viewBox="0 0 4 7" aria-hidden="true"><path d="${chevron}"/></svg><span class="eng-pk-n${n > 9 ? ' plus' : ''}">${n > 9 ? '9+' : n}</span></button>`;
};
function pager(m) {
  if (m.pages < 2 || !m.leds) return {before: '', after: '', marker: ''};
  const total = m.leds.reduce((n, l) => n + l.accounts.length, 0), cur = m.leds[m.page];
  const group = cur && cur.accounts.length ? t('eng.pgGroupAria', {a: (cur.from ?? 0) + 1, b: (cur.from ?? 0) + cur.accounts.length, n: total}) : t('eng.pgAria', {p: m.page + 1, n: m.pages});
  return {
    before: m.page > 0 ? pageKey(m, -1, total) : '',
    after: m.page < m.pages - 1 ? pageKey(m, 1, total) : '',
    marker: `<span class="eng-pgn" data-page="${m.page}" data-pages="${m.pages}" aria-current="true" role="group" aria-label="${esc(group)}"></span>`,
  };
}

export const cautionView = c => `<button class="caution${c.level ? ' lit ' + c.level : ''}${c.flash ? ' flash' : ''}" data-caution data-mat="part" aria-label="${c.level ? t('eng.cautionLitAria') : t('eng.cautionAria')}"><span>ALERT</span></button>`;


export function engineView(m,{changed=new Set(),lang='zh-CN',now=Date.now()}={}){
 const ui={lang,now,used:m.used},n=m.slots;
 const addLabel=esc(t("eng.addSubscription"));
 // CKP-ENG-56 / D95: one add affordance in the first empty bay; paged bays stay blank (CKP-ENG-03).
 const empty=Array.from({length:n-m.cols.length},(_,i)=>emptyColumn(m,m.cols.length+i,addLabel,i===0&&m.page===m.pages-1)).join('');
 const emptyKeys=Array.from({length:n-m.cols.length},()=>emptyKey(addLabel)).join('');
 const basis=`<i class="lb-basis" data-basis="${m.used?'used':'left'}">${t(m.used?'eng.headUsed':'eng.head')}</i>`;
 const labels=m.empty?'':m.rows.map((r,i)=>`<span class="lb lb-${r}">${t(r==='other'?'eng.extra':LABEL[m.rowPeriods[r]]||'eng.other')}${i===0?basis:''}</span>`).join('')+`<span class="lb lb-t" aria-label="${esc(t((m.range||'today')==='today'?'eng.todayBasis':'eng.rangeBasis'))}">${t('eng.range'+cap(m.range||'today'))}</span>`+(m.reserve?`<span class="lb lb-r" tabindex="0" aria-label="${esc(t('eng.reserveHint'))}" data-tip="${esc(t('eng.reserveHint'))}">${t('eng.reserve')}</span>`:'');
 const pg=pager(m);
 const keys=`<div class="eng-krow">${pg.marker}${pg.before}<button class="ek ek-all${m.scoped?'':' on'}" data-all data-mat="part" aria-pressed="${!m.scoped}" aria-label="${t('eng.allAria')}" data-role="scope-key"><span>${t('eng.all')}</span><i class="bl" aria-hidden="true"></i></button><div class="eng-keys" style="--n:${n}">${m.cols.map(key).join('')}${emptyKeys}</div>${pg.after}</div>`;
 return `${keys}<div class="eng-lcd cls-${m.cls}${m.rich?' few-rich':''}${m.reserve?' has-res':''}" data-mat="well" style="--n:${n};--rows:${rowsTemplate(m)}">${m.empty?`<p class="ec-empty">${t('eng.empty')}</p>`:`<div class="eng-labels">${labels}</div><div class="eng-cols">${m.cols.map(col=>column(col,m,ui,changed)).join('')}${empty}</div>`}</div>`;
}
