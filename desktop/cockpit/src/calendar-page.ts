// SPDX-License-Identifier: MIT
// D466 calendar and time system (calendar-system.md §2, §4; band round 3): the cockpit's time surfaces.
// - The 24 h strip at the right edge of every subscription column: now at the top, +24 h at the bottom; a teal now bar,
//   the peak window in the maker colour, white reset ticks, an amber run-out tick, a blue dot for a timed official reset.
//   No text; always drawn (an empty strip is still the way into the calendar). Its hit area is wider than the 6 pt bar.
// - Its hover card, to the left of the strip: "<name> · 接下来 24 小时", one line per item (or "nothing" and the next two
//   later items), then "7 天日历 ›".
// - The big screen's 日历 tab (the 5th page key; D499 Apple day, week and month views): the header range switch picks the view
//   (今天 = day view + the next 24 hours, 7天 = week, 30天 = month); details open as popovers; a chip shows the subscription filter.
// Every word comes from the string tables (strings/calendar.js); the page has no timers (the host's tick redraws it).
import {t} from '../shared/runtime/i18n.js';
import '../shared/runtime/strings/calendar.js';
import '../shared/runtime/strings/plugins.js';
import {dayPieces,hhmm,addDays,startOfDay,dayOffset,wallHours,monthDay,HOUR} from './calendar-time.js';
import {covers,within,type CalItem,type CalModel} from './calendar-model.js';

type Locale='en'|'zh-CN';
const el=<K extends keyof HTMLElementTagNameMap>(tag:K,className?:string,text?:string)=>{const e=document.createElement(tag);if(className)e.className=className;if(text!==undefined)e.textContent=text;return e;};
const pct=(v:number)=>`${(Math.max(0,Math.min(1,v))*100).toFixed(3)}%`;
const nameOf=(model:CalModel,sub:number,locale:Locale)=>{const s=model.subs[sub];return s?(locale==='en'?s.name.en:s.name.zh).split(' / ')[0]!:'';};
const itemName=(model:CalModel,x:CalItem,locale:Locale)=>x.who?(locale==='en'?x.who.en:x.who.zh):nameOf(model,x.sub,locale);
/** D466/D519: an announcement chip says its state in one whole short word (never a cut "官方重"); the dot beside it is hollow (announced) or solid (confirmed). */
const officialWord=(x:CalItem)=>t(x.stage==='observed'?'cal.legReset':x.stage==='awaiting'?'cal.offAwaitChip':x.status==='confirmed'?'cal.offConfChip':'cal.offAnnChip');
/** The account sentence of a confirmed message (what changed for THIS account), or '' before a confirmation. */
const NOTE:Record<string,string>={weeklyNotSeen:'cal.noteWeeklyNotSeen',weeklyUnknown:'cal.noteWeeklyUnknown',creditNotSeen:'cal.noteCreditNotSeen',creditObserved:'cal.noteCreditObserved',readingStale:'cal.noteReadingStale',readingUnreadable:'cal.noteReadingUnreadable'};
export const noteWords=(x:CalItem):string=>x.note==='weeklyObserved'?t('cal.resetOnAccount',{time:hhmm(x.at)}):x.note?t(NOTE[x.note]!):'';
const stateClass=(x:CalItem)=>x.status===null?'':x.status==='confirmed'?' conf':' ann';
const weekday=(at:number)=>t('plugin.calWd'+new Date(at).getDay());

/** What an item says, without its time and subscription. */
export function itemWords(x:CalItem,locale:Locale):string {
 if(x.kind==='official'&&x.stage==='observed')return noteWords(x);
 switch(x.kind){
  case 'reset5h':return t('cal.reset5h');
  case 'resetWeek':return t('cal.resetWeek');
  case 'resetMonth':return t('cal.resetMonth',{w:x.label?(locale==='en'?x.label.en:x.label.zh):t('cal.monthly')});
  case 'peak':return t(x.tentative?'cal.peakTentative':'cal.peakSpan');
  case 'runout':return t('cal.runOut');
  case 'official':return t(x.stage==='awaiting'?'cal.officialAwait':x.status==='confirmed'?'cal.officialConf':'cal.officialAnn')+(x.until!==null?` · ${t('cal.until',{d:monthDay(x.until)})}`:'')+(x.undated?` · ${t('cal.timeTbd')}`:'')+(x.note?` · ${noteWords(x)}`:'');
  case 'credit':return t(x.stage==='awaiting'?'cal.creditAwait':x.stage==='observed'?'cal.creditObs':x.status==='confirmed'?'cal.creditConf':'cal.creditAnn')+(x.undated?` · ${t('cal.timeTbd')}`:'')+(x.note&&x.stage!=='observed'?` · ${noteWords(x)}`:'');
  case 'reserve':return t('cal.reserveLine');
 }
}
/** The time column of a line: "13:04", "22:00–02:00", or "全天". */
export function itemTime(x:CalItem):string {
 if(x.allDay)return t('cal.allDay');
 return x.kind==='peak'?`${hhmm(x.at)}–${x.end===null?'…':hhmm(x.end)}`:hhmm(x.at);
}
/** D466: rendered news carries its mark, so the news clock records a look only for what is on screen. */
const marked=(e:HTMLElement,x:CalItem)=>{if(x.news&&x.mark)e.dataset.news=x.mark;return e;};
const tone=(x:CalItem)=>x.kind==='peak'?'peak':x.kind==='runout'?'warn':x.kind==='official'||x.kind==='credit'?(x.news?'news':'past'):x.kind==='reserve'?'reserve':'reset';

// --- the 24 h strip ------------------------------------------------------------------------------------------------
/** §5.3: strip marks sit on a 10-minute grid, so the strip redraws only when a mark would move (the host's deadline scheduler). */
export const STRIP_STEP=10*60_000;
export const quantise=(at:number)=>Math.floor(at/STRIP_STEP)*STRIP_STEP;
export const stripItems=(model:CalModel,sub:number)=>within(model.items,model.now,model.now+24*HOUR)
 .filter(x=>covers(x,sub)&&!x.allDay&&x.stage!=='observed');
/** Draws the calm strip of subscription `sub` into `column` (replacing an earlier one): no now bar, no track. A reset is a
 *  notch the rail's width (ink-3), a peak a maker-tint block (≈ 38 %), a run-out an amber dashed tick, a timed official reset
 *  a blue tick. Nothing falls in 24 h: nothing is drawn (the faint rail shows on column hover or focus, so the empty strip
 *  is still findable). The hit area is the column's text margin wide and spans the quota rows; it is never over text. */
export function paintStrip(column:HTMLElement,model:CalModel,sub:number,locale:Locale):HTMLButtonElement {
 column.querySelector(':scope > .ec-strip')?.remove();
 const from=quantise(model.now),span={from,to:from+24*HOUR},Y=(at:number)=>(quantise(at)-span.from)/(span.to-span.from);
 const hit=el('button','ec-strip');hit.type='button';hit.dataset.strip=String(sub);
 hit.setAttribute('aria-label',t('cal.stripAria',{s:nameOf(model,sub,locale)}));
 const bar=el('span','ec-strip-bar');bar.setAttribute('aria-hidden','true');hit.append(bar);
 const mark=(className:string,at:number,end?:number)=>{const m=el('i',className);m.style.top=pct(Y(at));if(end!==undefined)m.style.height=pct(Y(end)-Y(at));bar.append(m);return m;};
 const own=stripItems(model,sub);
 for(const x of own){
  if(x.kind==='peak'){const p=mark('st-peak'+(x.tentative?' tent':''),Math.max(x.at,span.from),Math.min(x.end??span.to,span.to));p.style.setProperty('--c',model.subs[sub]!.colour);}
  else if(x.kind==='runout')mark('st-run',x.at);
  else if(x.kind==='official'||x.kind==='credit')marked(mark('st-off',x.at),x);
  else mark('st-reset',x.at);
 }
 column.append(hit);hit.dataset.marks=String(own.length);
 return hit;
}
/** The hover card's lines for one subscription: the next 24 h, else "nothing" and the next two items after it. */
export function nextLines(model:CalModel,sub:number,locale:Locale):{title:string;now:string|null;lines:{time:string;text:string;tone:string;mark:string|null}[];empty:boolean} {
 const now=model.now,s=model.subs[sub]!,mine=model.items.filter(x=>covers(x,sub)&&!x.allDay&&!x.projected&&x.stage!=='observed');
 const soon=within(mine,now,now+24*HOUR).sort((a,b)=>a.at-b.at);
 const line=(x:CalItem)=>{
  if(x.kind!=='peak')return {time:itemTime(x),text:itemWords(x,locale),tone:tone(x),mark:x.news?x.mark:null};
  const minutes=x.end===null?null:Math.max(1,Math.round((x.end-x.at)/60_000));
  const duration=minutes===null?'':minutes%60===0?`${minutes/60}h`:rel(minutes*60_000);
  const text=t(duration?'cal.peakStartsDuration':'cal.peakStarts',{dur:duration});
  return {time:hhmm(x.at),text,tone:'peak',mark:null};
 };
 let state:string|null=null;
 if(s.rules){const live=mine.find(x=>x.kind==='peak'&&x.at<=now&&(x.end===null||x.end>now));state=live?t('cal.inPeak',{t:live.end===null?'…':hhmm(live.end)}):t('cal.offPeak');}
 const upcoming=soon.filter(x=>!(x.kind==='peak'&&x.at<=now));
 if(upcoming.length)return {title:t('cal.next24',{s:nameOf(model,sub,locale)}),now:state,lines:upcoming.slice(0,6).map(line),empty:false};
 const later=mine.filter(x=>x.at>=now+24*HOUR).sort((a,b)=>a.at-b.at).slice(0,2).map(x=>({...line(x),time:`${weekday(x.at)} ${line(x).time}`}));
 return {title:t('cal.next24',{s:nameOf(model,sub,locale)}),now:state,lines:later,empty:true};
}
/** The hover card for a strip, placed to the left of `anchor` inside `host` (the cockpit), with its "7 天日历 ›" link. */
export function stripCard(host:HTMLElement,anchor:HTMLElement,model:CalModel,sub:number,locale:Locale,open:()=>void):HTMLElement {
 host.querySelector(':scope > .ec-next')?.remove();
 const n=nextLines(model,sub,locale),card=el('div','ec-next mfd-tip');card.setAttribute('role','dialog');card.setAttribute('aria-label',n.title);
 card.append(el('span','h',n.title));
 if(n.now){const r=el('span','ln now');r.append(el('b','',`${t('cal.nowLabel')} ${hhmm(model.now)}`),el('em','',n.now));card.append(r);}
 if(n.empty)card.append(el('span','ln quiet',t('cal.nothing24')));
 for(const [i,x] of n.lines.entries()){const r=el('span','ln '+x.tone);if(x.mark)r.dataset.news=x.mark;r.append(el('b','',(n.empty&&!i?`${t('cal.later')} `:'')+x.time),el('em','',x.text));card.append(r);}
 const link=el('button','ln link',t('cal.open7'));link.type='button';link.onclick=e=>{if(e.isTrusted)open();};card.append(link);
 host.append(card);
 const box=host.getBoundingClientRect(),r=anchor.getBoundingClientRect(),w=card.offsetWidth,h=card.offsetHeight;
 // Left of the strip with no gap (a pointer travelling to the link never leaves it); where the card does not fit there (the
 // first column, a wide 中文 card), to its right: never over its own strip.
 const fitsLeft=r.left-box.left-w>=4;card.classList.toggle('on-right',!fitsLeft);
 card.style.left=`${fitsLeft?r.left-box.left-w:Math.max(4,Math.min(box.width-w-4,r.right-box.left))}px`;card.style.top=`${Math.max(4,Math.min(box.height-h-4,r.top-box.top+8))}px`;
 return card;
}

// --- the big screen's 日历 tab (D499/D501: Apple day, week and month views filling the screen) ---------------------------
// 今天 = the day view (00–24, an all-day lane, the teal now line) with the "next 24 hours" list on its right; 7天 = the week
// view; 30天 = the month view (Sunday first). A mark's details are not drawn on the grid: pointing at it opens a small
// popover; a click on a day (a week header, a month cell) opens that day's list as a popover. The legend sits in the header.
export interface CalendarPageOptions {
 readonly locale:Locale;readonly range:'today'|'7d'|'30d';
 /** The "只看 X" filter's subscription key, or null for all. */
 readonly filter:string|null;readonly filterName:string|null;
 /** The picked day (0 = today). */
 readonly day:number;
 clearFilter():void;pickDay(day:number):void;wider():void;
}
interface Ctx {readonly page:HTMLElement;readonly model:CalModel;readonly o:CalendarPageOptions;readonly box:HTMLElement;readonly head:HTMLElement;readonly pops:Pop[];readonly picked:number|null;pick(day:number):void}
/** What a popover says: a heading (with the subscription's bar), plain lines, or a day's rows. */
interface Pop {
 readonly colour:string|null;readonly title:string;
 readonly lines?:readonly {readonly text:string;readonly tone:string}[];
 readonly rows?:readonly {readonly colour:string;readonly time:string;readonly text:string;readonly tone:string;readonly mark:string|null}[];
 readonly quiet?:string;
}
const POP_ATTR='calPop';
/** Apple day/week views: one line and one label per hour on a scrollable 24 h axis (HOUR_PX per hour), opened near the now line. */
const HOUR_PX=22,SCROLL_ATTR='calScroll';
function hourLines(inner:HTMLElement,lineClass:string,labelClass:string,from:number){
 for(let h=from;h<24;h++){const g=el('i',lineClass);g.style.top=pct(h/24);inner.append(g);const l=el('i',labelClass,String(h).padStart(2,'0'));l.style.top=pct(h/24);inner.append(l);}
}
/** The scroll position survives the host's redraws; the first paint puts the now line a third of the way down. */
function keepScroll(page:HTMLElement,scroller:HTMLElement,inner:HTMLElement,nowFraction:number){
 scroller.addEventListener('scroll',()=>{page.dataset[SCROLL_ATTR]=String(Math.round(scroller.scrollTop));});
 const saved=page.dataset[SCROLL_ATTR],want=saved===undefined?Math.max(0,nowFraction*24*HOUR_PX-scroller.clientHeight/3):Number(saved);
 inner.style.height=24*HOUR_PX+'px';scroller.scrollTop=want;
}
/** The picked day's marks go with its popover (no repaint needed). */
const unselect=(box:HTMLElement)=>{for(const e of box.querySelectorAll<HTMLElement>('.sel')){e.classList.remove('sel');if(e.hasAttribute('aria-pressed'))e.setAttribute('aria-pressed','false');}};
const intlTag=(locale:Locale)=>locale==='en'?'en':'zh-CN';
/** "11月30日" / "Nov 30". */
const dateWords=(at:number,locale:Locale)=>new Intl.DateTimeFormat(intlTag(locale),{month:'short',day:'numeric'}).format(at);
/** The header's day: "11月30日 周一" / "Mon, Nov 30". */
const headDay=(at:number,locale:Locale)=>t('cal.headDay',{d:dateWords(at,locale),w:weekday(at)});
/** A popover's day: "周三 12月2日" / "Wed Dec 2". */
const popDay=(at:number,locale:Locale)=>weekday(at)+' '+dateWords(at,locale);
const rangeWords=(a:number,b:number,locale:Locale)=>t('cal.range',{a:dateWords(a,locale),b:dateWords(b,locale)});
/** "58m", "2h35m", "1d20h": how far ahead a moment is. */
const rel=(ms:number)=>{const m=Math.max(1,Math.round(ms/60_000));if(m<60)return m+'m';const h=Math.floor(m/60);if(h<24)return m%60?h+'h'+String(m%60).padStart(2,'0')+'m':h+'h';const d=Math.floor(h/24);return h%24?d+'d'+(h%24)+'h':d+'d';};
/** A short chip word for a drawn reset ("5小时", "每周", the monthly window's name). */
const chipWord=(x:CalItem,locale:Locale)=>x.kind==='reset5h'?t('cal.chip5h'):x.kind==='resetWeek'?t('cal.weekChip'):x.kind==='resetMonth'?(x.label?(locale==='en'?x.label.en:x.label.zh):t('cal.monthly')):x.kind==='reserve'?t('cal.reserveChip'):x.kind==='credit'&&x.stage==='observed'?t('cal.creditChip'):officialWord(x);
/** A reset said short, for the day view's chips ("5 小时重置"). */
const shortWords=(x:CalItem,locale:Locale)=>x.kind==='reset5h'?t('cal.reset5hS'):x.kind==='resetWeek'?t('cal.resetWeekS'):x.kind==='resetMonth'?t('cal.resetMonthS',{w:x.label?(locale==='en'?x.label.en:x.label.zh):t('cal.monthly')}):x.kind==='runout'?t('cal.runChip'):itemWords(x,locale);

/** The popover of one drawn mark: what it is, whose and when ("周三 12月2日 05:42 · 1d20h 后"), and the run-out before a reset. */
function itemPop(model:CalModel,x:CalItem,locale:Locale):Pop {
 const now=model.now,s=model.subs[x.sub]!;
 const when=x.allDay?popDay(x.at,locale)+(x.until!==null?' · '+t('cal.until',{d:monthDay(x.until)}):''):x.kind==='peak'?popDay(x.at,locale)+' '+hhmm(x.at)+'–'+(x.end===null?'…':hhmm(x.end)):popDay(x.at,locale)+' '+hhmm(x.at);
 const lines:{text:string;tone:string}[]=[{text:when+(!x.allDay&&x.at>now?' · '+t('cal.in',{t:rel(x.at-now)}):''),tone:'when'}];
 if(x.kind==='reset5h'||x.kind==='resetWeek'||x.kind==='resetMonth'){
  const run=model.items.filter(y=>y.sub===x.sub&&y.kind==='runout'&&y.at>now&&y.at<x.at).sort((a,b)=>a.at-b.at)[0];
  if(run)lines.push({tone:'warn',text:t('cal.before',{x:weekday(run.at)+' '+hhmm(run.at)+' '+itemWords(run,locale)})});
 }
 return {colour:s.colour,title:itemName(model,x,locale)+' '+itemWords(x,locale),lines};
}
/** The popover of one day: every item of it, all-day first, then by time. A 5-hour reset is today's only. */
function dayPop(model:CalModel,i:number,locale:Locale):Pop {
 const today=startOfDay(model.now),from=addDays(today,i),to=addDays(today,i+1);
 const items=within(model.items,from,to).filter(x=>!(x.kind==='reset5h'&&i>0)).sort((a,b)=>Number(b.allDay)-Number(a.allDay)||a.at-b.at);
 const seen5=new Set<number>(),rows:NonNullable<Pop['rows']>[number][]=[];
 for(const x of items){
  if(x.kind==='reset5h'){if(seen5.has(x.sub))continue;seen5.add(x.sub);}
  const words=x.kind==='peak'?t('cal.peakUntil',{t:x.end===null?'…':hhmm(x.end)}):itemWords(x,locale);
  rows.push({colour:model.subs[x.sub]!.colour,time:x.kind==='peak'?(x.at<from?'00:00':hhmm(x.at)):itemTime(x),text:itemName(model,x,locale)+' '+words,tone:tone(x),mark:x.news?x.mark:null});
 }
 return {colour:null,title:popDay(from,locale),rows,quiet:rows.length?undefined:t('cal.nothingDay')};
}
function buildPop(c:Pop,role:string):HTMLElement {
 const n=el('div','cal-pop');n.setAttribute('role',role);
 const h=el('p','cp-h');if(c.colour)h.style.setProperty('--c',c.colour);else h.classList.add('plain');h.append(el('span','',c.title));n.append(h);
 for(const l of c.lines??[])n.append(el('p','cp-l '+l.tone,l.text));
 for(const r of c.rows??[]){const p=el('p','cp-r '+r.tone);if(r.mark)p.dataset.news=r.mark;p.style.setProperty('--c',r.colour);p.append(el('b','',r.time),el('span','',r.text));n.append(p);}
 if(c.quiet)n.append(el('p','cp-l quiet',c.quiet));
 return n;
}
/** The one popover of a page: a hover tip (gone when the pointer leaves) or a day's list (stays until a click elsewhere or Esc). */
function popovers(box:HTMLElement){
 let cur:HTMLElement|null=null,sticky=false;
 const place=(n:HTMLElement,anchor:HTMLElement)=>{
  const b=box.getBoundingClientRect(),r=anchor.getBoundingClientRect(),w=n.offsetWidth,h=n.offsetHeight;
  const left=Math.max(3,Math.min(b.width-w-3,r.left-b.left+r.width/2-w/2));
  const below=r.bottom-b.top+4,above=r.top-b.top-4-h;
  const top=above>=3&&(anchor.matches('.ag-rc.official.past')||below+h>b.height-3)?above:Math.min(below,Math.max(3,b.height-h-3));
  n.style.left=left.toFixed(1)+'px';n.style.top=top.toFixed(1)+'px';
 };
 const hide=()=>{cur?.remove();cur=null;sticky=false;};
 return {
  hide,get sticky(){return sticky;},
  tip(anchor:HTMLElement,c:Pop){if(sticky)return;hide();cur=buildPop(c,'tooltip');box.append(cur);place(cur,anchor);},
  day(anchor:HTMLElement,c:Pop,day:number){hide();cur=buildPop(c,'dialog');cur.classList.add('day');cur.dataset.day=String(day);box.append(cur);sticky=true;place(cur,anchor);},
 };
}
let closeSticky:(()=>void)|null=null;
if(typeof window!=='undefined')window.addEventListener('keydown',e=>{if(e.key==='Escape')closeSticky?.();});

/** The compact legend of the header. A reset is a dot in the month view. */
function legend(locale:Locale,monthly:boolean):HTMLElement {
 const box=el('p','cal-legend');box.setAttribute('aria-label',t('cal.legend'));
  const items:(readonly [string,string])[]=[['lg-pk','cal.legPeak'],[monthly?'lg-dot':'lg-rc','cal.legReset'],['lg-run','cal.legRun'],['lg-off','cal.legOfficial'],['lg-conf','cal.legConfirmed']];
 for(const [cls,key] of items){const g=el('span','lg');g.append(el('i',cls),el('em','',t(key)));box.append(g);}
 void locale;return box;
}
/** Marks a drawn element with the popover it opens. */
const withPop=(ctx:Ctx,e:HTMLElement,c:Pop)=>{e.dataset.pop=String(ctx.pops.length);ctx.pops.push(c);return e;};

export function paintCalendarPage(page:HTMLElement,model:CalModel,o:CalendarPageOptions):void {
 const box=el('div','cal-page');box.dataset.view=o.range;page.replaceChildren(box);
 const head=el('div','cal-head');
 if(o.filter!==null&&o.filterName){const chip=el('button','cal-chip on');chip.type='button';chip.dataset.calFilter=o.filter;chip.append(el('span','',t('cal.only',{s:o.filterName})),el('b','','✕'));chip.setAttribute('aria-label',t('cal.only',{s:o.filterName})+' · '+t('cal.onlyClear'));const colour=model.subs[0]?.colour;if(colour&&/^#[0-9a-f]{6}$/i.test(colour))chip.style.setProperty('--c',colour);chip.onclick=e=>{if(e.isTrusted)o.clearFilter();};head.append(chip);}
 else head.append(el('span','cal-chip',t('cal.all')));
 box.append(head);
 const pop=popovers(box),days=o.range==='7d'?7:30;
 const raw=page.dataset[POP_ATTR],at=raw===undefined?NaN:Number(raw);
 if(o.range==='today'||!(at>=0&&at<days))delete page.dataset[POP_ATTR];
 const picked=page.dataset[POP_ATTR]===undefined?null:at;
 const ctx:Ctx={page,model,o,box,head,pops:[],picked,pick(day){if(page.dataset[POP_ATTR]===String(day))delete page.dataset[POP_ATTR];else page.dataset[POP_ATTR]=String(day);o.pickDay(day);}};
 if(o.range==='today')agenda(ctx);else if(o.range==='7d')week(ctx);else month(ctx);
 head.append(legend(o.locale,o.range==='30d'));
 // Hover: a mark's popover. Click: a day's list stays; a click elsewhere (or Esc) closes it.
 box.onpointerover=e=>{const m=(e.target as Element).closest?.<HTMLElement>('[data-pop]');if(!m||!box.contains(m)){if(!pop.sticky)pop.hide();return;}const c=ctx.pops[Number(m.dataset.pop)];if(c)pop.tip(m,c);};
 box.onpointerleave=()=>{if(!pop.sticky)pop.hide();};
 box.addEventListener('click',e=>{const target=e.target as Element;if(pop.sticky&&!target.closest('.cal-pop')&&!target.closest('[data-day]')){pop.hide();delete page.dataset[POP_ATTR];unselect(box);}});
 closeSticky=()=>{if(pop.sticky){pop.hide();delete page.dataset[POP_ATTR];unselect(box);}};
 if(picked!==null){const anchor=box.querySelector<HTMLElement>('.w7-dh[data-day="'+picked+'"],.mo-day[data-day="'+picked+'"]');if(anchor)pop.day(anchor,dayPop(model,picked,o.locale),picked);}
}
function newsLine(ctx:Ctx){
 const {model,o,box}=ctx,news=model.items.filter(x=>x.news);if(!news.length)return;
 const x=news[news.length-1]!,line=el('p','cal-news');
 const name=x.sharedNews?nameOf(model,x.sub,o.locale):itemName(model,x,o.locale);
 const when=x.allDay?monthDay(x.at):(dayOffset(model.now,x.at)===0?'':monthDay(x.at)+' ')+hhmm(x.at);
 const words=x.kind==='official'&&x.status==='confirmed'?t('cal.newsConfirmed')+
  (x.sharedNews?'':' · '+(x.note==='weeklyNotSeen'?t('cal.newsNotSeen'):t('cal.noteWeeklyUnknown'))):itemWords(x,o.locale);
 marked(line,x);line.append(el('i','al-dot '+(x.status==='confirmed'?'solid':'hollow')),el('span','',name+' · '+words+' · '+when));
 box.append(line);
}
/** Rows placed at their time never overlap: one that would sit on the one above moves down, and the last ones move up to stay inside. */
function settle(rows:readonly HTMLElement[],want:readonly number[],h:number,lh:number){
 const heights=rows.map(row=>Math.max(lh,row.offsetHeight+1));
 const scale=Math.min(1,h/Math.max(1,heights.reduce((sum,height)=>sum+height,0)));
 const ys=[...want];
 for(let i=0;i<ys.length;i++)ys[i]=Math.max(ys[i]!,i?ys[i-1]!+heights[i-1]!*scale:0);
 for(let i=ys.length-1;i>=0;i--)ys[i]=Math.max(0,Math.min(ys[i]!, (ys[i+1]??h)-heights[i]!*scale));
 rows.forEach((r,i)=>{r.style.top=ys[i]!.toFixed(1)+'px';});
}
const allDayText=(x:CalItem,locale:Locale)=>x.kind==='reserve'?t('cal.reserveChip'):x.kind==='credit'&&x.stage==='observed'?t('cal.creditChip'):officialWord(x);
const narrowWord=(x:CalItem,locale:Locale)=>x.status==='confirmed'&&x.kind==='official'?t('cal.legReset'):chipWord(x,locale);
// Keep the clock gutter as a minimum and reserve the actual localized label width.
function fitAllDayLabel(grid:HTMLElement,label:HTMLElement){
 grid.style.setProperty('--all-day-width',Math.ceil(label.getBoundingClientRect().width)+'px');
}
const allDayClass=(x:CalItem)=>x.kind+(x.news?' news':x.kind==='official'||x.kind==='credit'?' past':'')+stateClass(x);

/** 今天: the Apple day view (00–24 with an all-day lane and the now line) and the next 24 hours as a list on its right. */
function agenda(ctx:Ctx){
 const {model,o,box,head}=ctx,now=model.now,today=startOfDay(now),tomorrow=addDays(today,1),L=o.locale,many=model.subs.length>1;
 head.append(el('span','cal-range',headDay(now,L)));
 newsLine(ctx);
 const body=el('div','cal-ag'),day=el('div','ag-day'),side=el('div','ag-side');
 // The all-day lane.
 const ad=el('div','ag-ad'),label=el('span','ag-adl',t('cal.allDay'));ad.append(label);
 for(const x of within(model.items,today,tomorrow).filter(x=>x.allDay)){
  const label=(x.who?itemName(model,x,L)+' · ':'')+allDayText(x,L)+(x.kind==='official'&&x.stage==='observed'?' '+hhmm(x.at):'');
  const chip=marked(el('span','ag-chip '+allDayClass(x),label),x);chip.style.setProperty('--c',model.subs[x.sub]!.colour);withPop(ctx,chip,itemPop(model,x,L));ad.append(chip);
 }
 const scroller=el('div','ag-body'),area=el('div','ag-in'),lane=el('div','ag-lane');scroller.append(area);
 hourLines(area,'ag-g','ag-h',0);
 // Peaks (blocks, clipped to today), resets (chips), run-outs (an amber dashed line).
 const chips:{e:HTMLElement;y:number}[]=[];
 for(const x of within(model.items,today,tomorrow).filter(x=>!x.allDay)){
  const s=model.subs[x.sub]!;
  if(x.kind==='peak'){
   for(const piece of dayPieces(Math.max(x.at,today),x.end??Math.max(x.at+HOUR,now),today,1)){
    const b=el('i','ag-pk'+(x.tentative?' tent':''));b.style.setProperty('--c',s.colour);b.style.top=pct(piece.start/24);b.style.height=pct((piece.end-piece.start)/24);
    b.append(el('span','',x.at<today?nameOf(model,x.sub,L)+' '+t('cal.peakUntil',{t:x.end===null?'…':hhmm(x.end)}):nameOf(model,x.sub,L)+' '+t('cal.peakSpan')+' '+hhmm(x.at)+'–'+(x.end===null?'…':hhmm(x.end))));
    withPop(ctx,b,itemPop(model,x,L));lane.append(b);
   }
   continue;
  }
  if(x.kind==='runout'){
   const r=el('i','ag-run');r.style.top=pct(wallHours(x.at)/24);r.append(el('span','',nameOf(model,x.sub,L)+' '+t('cal.runChip')));withPop(ctx,r,itemPop(model,x,L));lane.append(r);continue;
  }
  const c=marked(el('span','ag-rc '+x.kind+(x.kind==='official'||x.kind==='credit'?(x.news?' news':' past'):'')+stateClass(x),itemName(model,x,L)+' '+shortWords(x,L)),x);
  c.style.setProperty('--c',s.colour);withPop(ctx,c,itemPop(model,x,L));lane.append(c);chips.push({e:c,y:wallHours(x.at)/24});
 }
 const nowAt=pct(wallHours(now)/24),nl=el('i','ag-now');nl.style.top=nowAt;lane.append(nl);
 const nt=el('b','ag-nt',hhmm(now));nt.style.top=nowAt;area.append(nt);
 area.append(lane);day.append(ad,scroller);
 // The next 24 hours.
 const upcoming=within(model.items,now,now+24*HOUR).filter(x=>!x.allDay&&x.stage!=='observed'&&!(x.kind==='peak'&&x.at<=now)).sort((a,b)=>a.at-b.at);
 const state=model.subs.map((s,i)=>s.rules?nextLines(model,i,L).now:null).map((v,i)=>v?(many?nameOf(model,i,L)+' ':'')+v:'').filter(Boolean);
 const words=el('div','ag-words'),nowRow=el('p','ag-now-pill');nowRow.textContent=t('cal.nowLabel')+' '+hhmm(now)+(state.length?' · '+state.join(' · '):'');
 for(const x of upcoming){
  const p=marked(el('p','ag-w '+tone(x)+(x.kind==='official'?' official':'')),x);p.style.setProperty('--c',model.subs[x.sub]!.colour);
  const when=x.kind==='peak'?hhmm(x.at)+'–'+(x.end===null?'…':hhmm(x.end)):hhmm(x.at),prefix=x.at>=tomorrow?t('cal.tomorrow')+' ':'';
  const top=el('span','aw-t');top.append(el('b','',prefix+when));if(x.kind!=='peak')top.append(el('em','',t('cal.in',{t:rel(x.at-now)})));
  p.append(top,el('span','aw-w',itemName(model,x,L)+' '+itemWords(x,L)));words.append(p);
 }
 if(!upcoming.length)words.append(el('p','ag-w quiet',t('cal.nothing24')));
 const later=model.items.filter(x=>!x.allDay&&!x.projected&&x.at>=now+24*HOUR&&x.kind!=='peak').slice(0,1);// one line: the soonest; the week has the rest
 const foot=el('div','cal-later'),fh=el('p','cl-h');fh.append(el('b','',t('cal.later')));
 const more=el('button','cal-more',t('cal.open7s'));more.type='button';more.onclick=e=>{if(e.isTrusted)o.wider();};fh.append(more);foot.append(fh);
 for(const x of later)foot.append(el('span',tone(x),weekday(x.at)+' '+hhmm(x.at)+' '+(many?itemName(model,x,L)+' ':'')+itemWords(x,L)));
 side.append(el('p','ag-sh',t('cal.next24h')),nowRow,words,foot);
 body.append(day,side);box.append(body);
 fitAllDayLabel(body,label);
 keepScroll(ctx.page,scroller,area,wallHours(now)/24);
 // Chips never overlap: laid out once drawn (the lane's height is known only then).
 const h=lane.clientHeight||24*HOUR_PX;chips.sort((a,b)=>a.y-b.y);
 settle(chips.map(c=>c.e),chips.map(c=>c.y*h-6.5),h,14);
}
const DAYS=7;
/** 7天: the Apple week view: day headers, an all-day lane, a 0–24 grid with peak blocks, reset chips and run-out lines, the now line. */
function week(ctx:Ctx){
 const {model,o,box,head,picked}=ctx,now=model.now,today=startOfDay(now),end=addDays(today,DAYS),L=o.locale;
 head.append(el('span','cal-range',rangeWords(today,addDays(today,DAYS-1),L)));
 const grid=el('div','cal-wk7'),days=el('div','w7-days'),allDay=el('div','w7-ad'),scroller=el('div','w7-body'),body=el('div','w7-in');scroller.append(body);
 grid.append(days,allDay,scroller);box.append(grid);
 const label=el('span','w7-adl',t('cal.allDay'));allDay.append(label);
 fitAllDayLabel(grid,label);
 hourLines(body,'w7-g','w7-hl',1);
 const col=(i:number)=>'calc(var(--w7-g) + (100% - var(--w7-g)) * '+(i/DAYS)+')',colW='calc((100% - var(--w7-g)) / '+DAYS+')';
 const place=(e:HTMLElement,i:number)=>{e.style.left=col(i);e.style.width=colW;};
 for(let i=0;i<DAYS;i++){
  const at=addDays(today,i),wd=new Date(at).getDay(),b=el('button','w7-dh'+(i===0?' today':'')+(wd===0||wd===6?' we':'')+(i===picked?' sel':''));b.type='button';b.dataset.day=String(i);place(b,i);
  b.append(el('i','',weekday(at)),el('b','',String(new Date(at).getDate())));b.setAttribute('aria-pressed',String(i===picked));b.onclick=e=>{if(e.isTrusted)ctx.pick(i);};days.append(b);
  const c=el('div','w7-col'+(i===picked?' sel':''));place(c,i);body.append(c);
 }
 const inWeek=model.items.filter(x=>x.kind==='peak'?x.at<end&&(x.end??x.at+HOUR)>today:x.at>=today&&x.at<end);
 // All-day: one chip on the day that matters (banked reset on its issue day, reserve on its expiry, an untimed announcement
 // on its day); never a bar. A day shows at most two lines of chips: when more fall on it the first chip and a "+N" chip (which
 // opens the day) stand for them, and every item stays in the day's popover (macrev2-1291-6).
 const byDay=new Map<number,CalItem[]>();
 for(const x of inWeek.filter(x=>x.allDay)){const i=dayOffset(now,x.at);if(i<0||i>=DAYS)continue;byDay.set(i,[...(byDay.get(i)??[]),x]);}
 let allDayHeight=15;
 for(const [i,xs] of byDay){
  const shown=xs.length>2?xs.slice(0,1):xs;
  let top=1;
  shown.forEach(x=>{
   const chip=el('span','w7-chip '+allDayClass(x),narrowWord(x,L));
   marked(chip,x);chip.style.setProperty('--c',model.subs[x.sub]!.colour);place(chip,i);chip.style.top=top+'px';
   withPop(ctx,chip,itemPop(model,x,L));allDay.append(chip);
   top+=chip.offsetHeight+1;
  });
  if(xs.length>2){
   const more=el('button','w7-chip w7-more','+'+(xs.length-1));more.type='button';more.dataset.day=String(i);place(more,i);more.style.top=top+'px';
   more.onclick=e=>{if(e.isTrusted)ctx.pick(i);};withPop(ctx,more,{colour:null,title:popDay(addDays(today,i),L),lines:xs.map(x=>({tone:'when',text:itemName(model,x,L)+' '+itemWords(x,L)}))});allDay.append(more);
  }
  allDayHeight=Math.max(allDayHeight,top+(xs.length>2?13:0)+1);
 }
 allDay.style.height=allDayHeight+'px';
 // Peaks: blocks in the maker colour, split at local midnights; overlapping subscriptions share the day's width.
 const peakSubs=[...new Set(inWeek.filter(x=>x.kind==='peak').map(x=>x.sub))].sort((a,b)=>a-b);
 for(const x of inWeek.filter(x=>x.kind==='peak'))for(const piece of dayPieces(Math.max(x.at,today),x.end??Math.max(x.at+HOUR,now),today,DAYS)){
  const b=el('i','w7-pk'+(x.tentative?' tent':''));b.style.setProperty('--c',model.subs[x.sub]!.colour);b.style.top=pct(piece.start/24);b.style.height=pct((piece.end-piece.start)/24);
  const share=peakSubs.length,slot=peakSubs.indexOf(x.sub);
  b.style.left='calc('+col(piece.day)+' + 2px + ('+colW+' - 4px) * '+(slot/share)+')';b.style.width='calc(('+colW+' - 4px) / '+share+')';
  if(x.at>=addDays(today,piece.day))b.append(el('span','',t('cal.peakSpan')));
  withPop(ctx,b,itemPop(model,x,L));body.append(b);
 }
 // Resets: rounded chips in the maker colour ("5小时", "每周"); today's next 5-hour reset only. Run-out: an amber dashed line.
 const next5=new Set<number>();
 const chips=Array.from({length:DAYS},()=>[] as HTMLElement[]);
 for(const x of inWeek.filter(x=>!x.allDay&&x.kind!=='peak')){
  const i=dayOffset(now,x.at);if(i<0||i>=DAYS)continue;
  if(x.kind==='reset5h'){if(i!==0||next5.has(x.sub))continue;next5.add(x.sub);}
  if(x.kind==='runout'){const line=el('i','w7-run');line.style.top=pct(wallHours(x.at)/24);place(line,i);line.append(el('span','',t('cal.runChip')));withPop(ctx,line,itemPop(model,x,L));body.append(line);continue;}
  const chip=el('span','w7-rc '+x.kind+(x.kind==='official'||x.kind==='credit'?(x.news?' news':' past'):'')+stateClass(x),narrowWord(x,L));
  marked(chip,x);chip.style.setProperty('--c',model.subs[x.sub]!.colour);chip.style.top=pct(wallHours(x.at)/24);chip.style.left='calc('+col(i)+' + 2px)';chip.style.maxWidth='calc('+colW+' - 4px)';
  withPop(ctx,chip,itemPop(model,x,L));body.append(chip);chips[i]!.push(chip);
 }
 // The now line: faint across the week, solid on today, its time in the gutter.
 const nowAt=pct(wallHours(now)/24),across=el('i','w7-now across');across.style.top=nowAt;across.style.left='var(--w7-g)';across.style.right='0';body.append(across);
 const nowLine=el('i','w7-now');nowLine.style.top=nowAt;place(nowLine,0);body.append(nowLine);
 const nt=el('b','w7-nt',hhmm(now));nt.style.top=nowAt;body.append(nt);
 keepScroll(ctx.page,scroller,body,wallHours(now)/24);
 const h=body.clientHeight||24*HOUR_PX;
 for(const day of chips)settle(day,day.map(chip=>parseFloat(chip.style.top)*h/100-6),h,13);
}
const MONTH=30,MONTH_KINDS:readonly string[]=['peak','resetMonth','resetWeek','runout','reserve','official','credit'];
/** One mark of a month cell: a dot and a word (a reset), a dash and a word (a run-out), or a chip (reserve, announcement). */
function monthMark(ctx:Ctx,x:CalItem):HTMLElement {
 const {model}=ctx,locale=ctx.o.locale;
 const m=marked(el('span','mo-m '+allDayClass(x)),x);
 m.style.setProperty('--c',model.subs[x.sub]!.colour);
 if(x.kind==='resetWeek'||x.kind==='resetMonth')m.append(el('i','mo-dot'),el('span','',chipWord(x,locale)));
 else if(x.kind==='peak')m.append(el('i','mo-peak'),el('span','',t('cal.legPeak')));
 else if(x.kind==='runout')m.append(el('i','mo-dash'),el('span','',t('cal.runChipM')));
 else m.append(el('span','',narrowWord(x,locale)));
 return withPop(ctx,m,itemPop(model,x,locale));
}
/** 30天: the Apple month view, Sunday first: week rows of day cells holding that day's monthly and weekly resets, run-outs, reserve
 *  expiries and announcements; a click on a day opens its list as a popover (D497 grid in every range; D499 popover instead of the list). */
function month(ctx:Ctx){
 const {model,o,box,head,picked}=ctx,now=model.now,today=startOfDay(now),L=o.locale,lead=new Date(today).getDay(),weeks=Math.ceil((lead+MONTH)/7);
 head.append(el('span','cal-range',rangeWords(addDays(today,-lead),addDays(today,MONTH-1),L)));
 const mo=el('div','cal-mo'),wds=el('div','mo-wk mo-wds');mo.style.setProperty('--weeks',String(weeks));
 for(let d=0;d<7;d++)wds.append(el('i','mo-wd',t('plugin.calWd'+d)));
 mo.append(wds);
 const byDay=new Map<number,CalItem[]>();
 for(const x of model.items){
  if(!MONTH_KINDS.includes(x.kind))continue;
  const days=x.kind==='peak'?dayPieces(x.at,x.end??x.at+1,today,MONTH).map(p=>p.day):[dayOffset(now,x.at)];
  for(const day of days){
   if(day<0||day>=MONTH)continue;
   const marks=byDay.get(day)??[];
   // One monthly mark per subscription and day; the day popover lists every interval.
   if(x.kind==='peak'&&marks.some(mark=>mark.kind==='peak'&&mark.sub===x.sub))continue;
   marks.push(x);
   byDay.set(day,marks);
  }
 }
 for(let w=0;w<weeks;w++){
  const row=el('div','mo-wk');
  for(let c=0;c<7;c++){
   const i=w*7+c-lead,at=addDays(today,i),d=new Date(at).getDate(),label=d===1?dateWords(at,L):String(d);
   if(i<0||i>=MONTH){const pad=el('i','mo-day pad');pad.append(el('b','mo-n',label));row.append(pad);continue;}
   const cell=el('button','mo-day'+(i===0?' today':'')+(i===picked?' sel':''));cell.type='button';cell.dataset.day=String(i);cell.setAttribute('aria-pressed',String(i===picked));
   cell.append(el('b','mo-n'+(d===1?' first':''),i===0?String(d):label));
   const xs=byDay.get(i)??[],shown=xs.length>2?xs.slice(0,1):xs,ms=el('span','mo-ms');cell.append(ms);
   for(const x of shown)ms.append(monthMark(ctx,x));
   if(xs.length>2)ms.append(withPop(ctx,el('span','mo-m mo-more','+'+(xs.length-1)),{colour:null,title:popDay(at,L),lines:xs.slice(1).map(x=>({tone:'when',text:itemName(model,x,L)+' '+itemWords(x,L)}))}));
   cell.onclick=e=>{if(e.isTrusted)ctx.pick(i);};row.append(cell);
  }
  mo.append(row);
 }
 box.append(mo);
}
