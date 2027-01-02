// SPDX-License-Identifier: MIT
// ALERT lamp and alert list rule (owner D38, 2026-11-06). One shared source for the lamp, the column wash,
// the blink conditions and the public-screen list.
// - RED: a current window at or below the red line T (Settings threshold), which includes an exhausted window.
//   "Credits being drawn" is red too, but no reader reports it yet, so it never appears here.
// - AMBER (D539): at or below the warning threshold, or a run-out forecast before reset (or with no known reset).
// - Public reset announcements/confirmations and lower-effort advice are list-only (blue); banked resets are list-only
//   too, amber within 48 hours of expiry and grey before that (#2704). None of them lights the lamp. Credits being drawn
//   and non-reset official notices have no producer field yet, so they are not listed.
// - ALR-51 (WP-11, V1-FINAL §11, §12): a subscription that cannot be read, and a retained (stale) reading, are grey:
//   list-only, never lit, never a column wash; a grey row opens Settings › Subscriptions.
// Every red, amber and unreadable line is the one shared sentence (shared/runtime/alert-sentence.js, ALR-50).
import type {WireCockpitData} from '../generated/wire.js';
import {cockpitMembers,unseenMembers} from './members.js';
import {reserveSoon} from './reserve-expiry.js';
import {newsLive,newsMark,waitingMembers} from './news-clock.js';
import {withoutConfirmedAnnouncements} from './reset-events.js';
import {exactMoment} from './reset-lifecycle.js';
import {dayOffset} from './calendar-time.js';
import {currentWindow,runOutMinutes,windowIsFull} from './prototype-data-adapter.js';
import {adviceAction,alertSentence,isUnreadable,notOpen,openSettingsAction,resetsAvailable,unreadableCauseKey,type Both} from '../shared/runtime/alert-sentence.js';
import {quotaColour} from '../shared/runtime/quota-colour.js';
import {tables} from '../shared/runtime/i18n.js';
import {relativeMoment,dhm,hm,wd,md} from '../shared/runtime/mfd-pages/fmt.js';
import '../shared/runtime/strings/common.js';
import '../shared/runtime/strings/mfd.js';
import '../shared/runtime/strings/host.js';

export type CautionLevel='red'|'amber';
/** #2702: an announced exact moment as a clock time (the relative form drops the minutes past one day): 20:42 today, its
 *  weekday 1 to 6 local calendar days ahead (as on the time strip, so a week away never reads as today), else its date. */
function clockMoment(at:number,ui:{now:number;lang:'en'|'zh-CN'}):string {
 const days=dayOffset(ui.now,at);
 if(days===0)return hm(at);
 return `${days>=1&&days<=6?wd(at,ui):md(at,ui)} ${hm(at)}`;
}
/** ALR-51: red and amber light the lamp; blue (announced, not yet in effect) and grey (unreadable) are list-only. */
export type AlertLevel=CautionLevel|'blue'|'grey';
/** D474 §4.1 (C41): only a quota condition lights the lamp, washes a column, colours a page arrow or a subscription's
 *  status. A reserve item expiring within 48 h is amber and counted in the list, but never lit. */
export const lights=<T extends {readonly level:AlertLevel;readonly topic?:AlertTopic}>(item:T):item is T&{readonly level:CautionLevel}=>(item.level==='red'||item.level==='amber')&&(item.topic===undefined||item.topic==='quota');
/** The alert list's count (`提醒 · N`): amber and red only, the reserve included (D474 §3.3). */
export const counted=<T extends {readonly level:AlertLevel}>(item:T)=>item.level==='red'||item.level==='amber';
/** D474 §3.3 / §4.1: what a row is about. Only `quota` lights; `reserve` is counted; the rest are listed below, uncounted. */
export type AlertTopic='quota'|'reserve'|'news'|'peak'|'read'|'advice';
export interface CautionItem {
 /** D474 §4.1: quota, reserve, news, peak, read (grey) or advice. */
 readonly topic:AlertTopic;
 /** §6.2: the subscription name that leads `text`, so a line that does not fit fades the name first, never the time. */
 readonly who?:Both;
 /** Stable per condition and window cycle: a reset or a cleared-then-returning condition is a new condition. */
 readonly id:string; /** Identity of the caution itself: tool, window and severity. Unlike `id` it survives a refresh that moves the reset time. */ readonly stable:string; readonly level:AlertLevel; readonly member:string;
 /** ALR-50: the shared sentence (with the reset when known); `short` drops the reset for a place it does not fit. */
 readonly text:Both; readonly short?:Both;
 /** CKP-MFD-55: the alert list's second line (available resets, or the Settings action of a grey row). */
 readonly detail?:Both;
 /** The row's tooltip, for an entry whose uncertainty the sentence cannot carry (a tentative published peak). */
 readonly tip?:Both;
 /** D466: the one blue dot of reset news (hollow = announced, solid = confirmed, or banked resets about to expire). Rows
  *  without it carry no bullet: colour and words say the rest. */
 readonly dot?:'hollow'|'solid';
 /** D466: the news mark of the announcement this row draws (the clock records a look only for rendered marks). */
 readonly news?:string;
 /** CKP-MFD-56: a grey row opens Settings › Subscriptions instead of selecting the subscription. */
 readonly settings?:true;
 /** A grey row is either a retained (stale) reading or one that cannot be read at all (WP-12: only the latter merge). */
 readonly kind?:'stale'|'unreadable';
 /** TE reader actions use the same cause as the sentence and the last known successful reading. */
 readonly readFailure?:{cause:ReturnType<typeof unreadableCauseKey>; lastSuccessfulAt:number};
 /** #2068: the failure behind a grey row, when the reader named one. A retained reading without one has no cause to show. */
 readonly failure?:{name:Both;code:string;tool:string;reason?:Both;/** A kept reading's time: the row's own `at` is the failure's. */lastSuccessfulAt?:number};
 /** #2068: the banked resets of this row, only when the producer listed every card; `expiresAt` is the soonest. */
 readonly reserve?:{name:Both;count:number;expiresAt:number};
 /** #2068: an announced reset with a published day or time. `relative` is set for a banked or by-deadline one, which keeps
  *  the shared "in …" sentence `key` with its rounded `middle`. */
 readonly announced?:{name:Both;schedule:{from:string;through:string;precision:string};relative?:{key:'mfd.alBankedAnn'|'mfd.alResetAnn';middle:number}};
 readonly resetName?:Both;
 /** The reset moment of the window cycle. An amber forecast can pause within a cycle. */
 readonly cycle?:number;
 /** Plain facts allow each skin to format durations and occurrence times in its own layout. */
 readonly at?:number;
 /** Opaque engine occurrence for the TE Alerts list. */
 readonly unreadID?:string;
 readonly quota?:{window:Both;remaining:number;resetMinutes:number|null;runOutMinutes:number|null;keptForecast?:true};
 readonly peak?:{endsAt:number|null;tentative:boolean};
}
/** #2704: a banked reset that expires later than 48 hours. It belongs to the alert list alone: a place that shows only
 *  what is about to expire (the Rocket overview's alert slot, D667) leaves it out. */
export const longDated=(item:{readonly level:AlertLevel;readonly topic?:AlertTopic})=>item.topic==='reserve'&&item.level==='grey';
/** A window with a real current reading, with what tells its cycles apart. */
export interface ReadWindow {readonly resetAt:number|null;readonly span:number|null;/** The window's remaining percent; tells a refill (a new allowance) from a paused forecast when no reset time is known. */readonly remaining?:number|null}
const span=(minutes:number)=>minutes<60?`${Math.max(0,Math.round(minutes))}m`:minutes<1440?`${Math.floor(minutes/60)}h${String(Math.round(minutes%60)).padStart(2,'0')}`:`${Math.floor(minutes/1440)}d${Math.floor(minutes%1440/60)}h`;
const rank={red:0,amber:1,blue:2,grey:3} as const;
// Both languages from the study's string tables (strings/common.js, strings/mfd.js), so the copy stays the study's.
const both=(key:string,vars:(lang:'en'|'zh-CN')=>Record<string,string>)=>{const one=(lang:'en'|'zh-CN')=>{const v=vars(lang);return String(tables[lang][key]??key).replace(/\{(\w+)\}/g,(m,n)=>v[n]??m);};return {en:one('en'),zh:one('zh-CN')};};
const nameOf=(row:{name:{en:string;zh:string}},lang:'en'|'zh-CN')=>lang==='en'?row.name.en:row.name.zh;
const LADDER=['Low','Med','High','XHigh','Max'] as const;
const ladderLevel=(v:unknown)=>{if(typeof v!=='string')return -1;const aliases:Readonly<Record<string,number>>={low:0,med:1,medium:1,high:2,xhigh:3,max:4};return aliases[v.toLowerCase()]??-1;};
const finite=(v:unknown):v is number=>typeof v==='number'&&Number.isFinite(v);
/** The limits Go uses to raise an unread record (cli/internal/appserver/unread.go): critical to 25 %, warning to 50 % or a trusted run-out. */
const unreadBacked=(severity:string,remaining:number,forecast:boolean)=>severity==='critical'?remaining<=25:severity==='warning'?remaining<=50||forecast:true;

/** `trustedRunOut` (Q2): Go's trusted run-out of a window, in ms, or null. TE passes it; the frozen Rocket keeps its own join. */
export function cautionItems(data:WireCockpitData,now:number,redBelow:number,yellowBelow?:number,engineUnread=false,trustedRunOut?:(member:string,window:string)=>number|null,
 resetName?:(member:string,lang:'en'|'zh-CN')=>string|undefined):CautionItem[] {
 const lamp:{item:CautionItem;remaining:number;resetAt:number}[]=[],list:CautionItem[]=[],grey:CautionItem[]=[];
 const unread = new Map((engineUnread ? data.projection.unread?.records ?? [] : []).map(record =>
  [JSON.stringify([record.source,record.subscriptionRef,record.windowId]),record]));
 const members=cockpitMembers(data),verified=new Set(data.subscriptions.map(s=>s.subscriptionRef));
 // CKP-MFD-55: available resets (banked resets with time left), joined only through a verified reference.
 // The producer may list only part of the cards (state partial, truncated, or a count above the items), so a count of the
 // visible items is exact only for a complete list: `partial` makes the line say "resets available" without a number.
 const cardFacts=(key:string,unstable:boolean)=>{
  if(unstable||!verified.has(key))return null;
  const details=data.details?.subscriptions.filter(s=>s.subscriptionRef===key)??[],cards=details.length===1?details[0]!.resetCards:null;
  if(!cards||cards.state==='unknown')return null;
  const items=cards.items??[],partial=cards.truncated||cards.state!=='complete'||(cards.count!==null&&cards.count>items.length);
  return {items,partial};
 };
 const available=(key:string,unstable:boolean)=>{
  const f=cardFacts(key,unstable);if(!f)return null;
  const n=f.items.filter(c=>{const at=c.expiresAt?Date.parse(c.expiresAt):NaN;return !Number.isFinite(at)||at>now;}).length;
  return n?{n,partial:f.partial}:null;
 };
 const subscription=(row:{name:{en:string;zh:string}})=>({en:row.name.en,zh:row.name.zh});
 const addUnreadable=(row:WireCockpitData['projection']['rows'][number],key:string,code:string,account:typeof row.accounts[number]|null)=>{
  const reason=account?.lastFailure?.text??(row.reason.class&&row.reason.code===code?row.reason.text:undefined);
  const s=alertSentence({kind:'unreadable',subscription:subscription(row),cause:code,tool:row.id,reason});
  const readFailure={cause:unreadableCauseKey(code,row.id),lastSuccessfulAt:Date.parse(account?.observedAt??'')};
  grey.push({id:JSON.stringify(['unread',key,code]),stable:JSON.stringify(['unread',key]),level:'grey',topic:'read',kind:'unreadable',member:key,at:Date.parse(account?.lastFailure?.at??''),settings:true,detail:openSettingsAction(),text:s.text,short:s.short,readFailure,failure:{name:subscription(row),code,tool:row.id,reason}});
 };
 for(const {key,row,account,unstable} of members){
  if(account.valueState!=='current'&&notOpen(account.lastFailure?.code??row.reason.code,row.id))continue; // D943: no reminder for a tool that is not open
  if(account.valueState==='retained'){
   const at=account.observedAt?Date.parse(account.observedAt):NaN,age=Number.isFinite(at)?span((now-at)/60000):null;
   // #2068: a real failure keeps the row listed, with or without a short cause. The row then reports that failed read, so it
   // takes the failure's time, and the last good reading is named apart.
   // The engine withholds a temporary Keychain failure while it is retrying.
   const code=account.lastFailure?.code;
   const real=code&&(isUnreadable(code)||code==='keychain_temporarily_unavailable')?code:null;
   const short=real&&unreadableCauseKey(real,row.id);
   const failed=real?{at:Date.parse(account.lastFailure!.at),failure:{name:subscription(row),code:real,tool:row.id,reason:account.lastFailure?.text,lastSuccessfulAt:at},...(short?{readFailure:{cause:short,lastSuccessfulAt:at}}:{})}:{};
   grey.push({id:JSON.stringify(['stale',key]),stable:JSON.stringify(['stale',key]),level:'grey',topic:'read',kind:'stale',member:key,who:subscription(row),at,settings:true,detail:openSettingsAction(),text:age?both('host.alStaleAge',lang=>({s:nameOf(row,lang),age})):both('host.alStale',lang=>({s:nameOf(row,lang)})),...failed});
  }
  if(account.valueState==='none'){
   // b8-owner-61: a member with no value always says why; the row's reason stands in when the account has no failure.
   const code=account.lastFailure?.code??row.reason.code??null;
   if(code&&isUnreadable(code,row.id))addUnreadable(row,key,code,account);
   continue;
  }
  const extra=available(key,unstable),detail=extra?{detail:resetsAvailable(extra.partial?null:extra.n)}:{};
  for(const w of account.windows){
   if(w.remainingPercent===null)continue;
   const record=unread.get(JSON.stringify([row.id,key,w.id]));
   const retained=account.valueState==='retained';
   // A failed or pending refresh can carry an existing reminder only for its engine lifetime.
   if(retained){
    if(!record||Date.parse(record.expiresAt)<=now)continue;
   }else if(!currentWindow(account,w,now))continue;
   if(w.remainingPercent<=0&&windowIsFull(data,row.id,account,w,now))continue;// D507: full at 100%, no used-up alert
   const resetAt=w.resetsAt?Date.parse(w.resetsAt):NaN,resetMinutes=Number.isFinite(resetAt)&&resetAt>now?(resetAt-now)/60000:null;
   const runOut=retained?null:trustedRunOut?.(key,w.id)??null;
   const out=retained?null:trustedRunOut?(runOut===null?null:(runOut-now)/60000):runOutMinutes(data,row.id,account,w,now,true);
   // Above the warning threshold only the earlier forecast could have raised this warning.
   const keptForecast=retained&&record?.severity==='warning'&&!unreadBacked(record.severity,w.remainingPercent,false);
   const quota={window:w.label,remaining:w.remainingPercent,runOutMinutes:out,resetMinutes,...(keptForecast?{keptForecast:true as const}:{})};
   // #4635: the time of this window's own reading. A partial refresh moves the account's time on past a window it left out.
   const at=Date.parse(w.observedAt??account.observedAt??'');
   const s=alertSentence({kind:'quota',subscription:subscription(row),...quota});
   const unreadID=record?{unreadID:record.id}:{};
   // P2-28: Go's record only counts while the reading shown still backs its severity; a run-out the display no longer trusts drops it.
   const severity=record&&(retained||unreadBacked(record.severity,w.remainingPercent,out!==null))?record.severity:quotaColour(w.remainingPercent,{forecast:out!==null,red:redBelow,yellow:yellowBelow});
   if(severity==='normal'||severity==='none')continue;
   if(severity==='warning'){
    lamp.push({remaining:w.remainingPercent,resetAt:Number.isFinite(resetAt)?resetAt:Infinity,item:{id:JSON.stringify([key,w.id,w.resetsAt,'amber']),stable:JSON.stringify([key,w.id,'amber']),level:'amber',topic:'quota',...unreadID,who:subscription(row),at,quota,member:key,...(Number.isFinite(resetAt)?{cycle:resetAt}:{}),text:s.text,short:s.short,...detail}});
    continue;
   }
   lamp.push({remaining:w.remainingPercent,resetAt:Number.isFinite(resetAt)?resetAt:Infinity,item:{id:JSON.stringify([key,w.id,w.resetsAt]),stable:JSON.stringify([key,w.id,'red']),level:'red',topic:'quota',...unreadID,who:subscription(row),at,quota,member:key,...(Number.isFinite(resetAt)?{cycle:resetAt}:{}),text:s.text,short:s.short,...detail}});
  }
 }
 // ALR-51 / CKP-MFD-56: the producer drops the Dock surface from a signed-out or unreadable tool row, so such a row is not
 // a cockpit member (no tab, column, HUD row or lamp). Its grey line still belongs in the alert list: it is read from the
 // rows the menu or Settings admit, list-only, and adds no member. A row with no surface at all stays hidden.
 const taken=new Set(members.map(m=>m.key));
 for(const row of data.projection.rows){
  if(row.kind!=='tool'||row.surfaces.includes('dock')||!(row.surfaces.includes('menu')||row.surfaces.includes('settings')))continue;
  if(row.state==='off'||row.consent==='unset'||row.consent==='retired')continue;
  const accounts=row.accounts.length?row.accounts:[null];
  for(const account of accounts){
   if(account&&account.valueState!=='none')continue;
   const ref=account?.subscriptionRef,key=ref&&verified.has(ref)?ref:`${row.id}#${account?.route??'row'}`;
   if(taken.has(key))continue;
   const code=account?.lastFailure?.code??row.reason.code;
   if(!code||!isUnreadable(code,row.id))continue;
   taken.add(key);
   addUnreadable(row,key,code,account);
  }
 }
 // CKP-MFD-28 (study mfd-adapter.js resetAlert): an announced exact moment is shown as its clock time, to the minute (#2702); an announced
 // time range is placed at its window's middle, to the half hour; a date-only or missing schedule has no time to show. Never the user's own reset.
 for(const e of withoutConfirmedAnnouncements(data.details?.resetEvents??[])){
  // D466 / DOCK-3.7-05: an announcement is listed for its news clock only (30 min after a look, 3 present hours, 24 h).
  const waiting=waitingMembers(e,members),m=waiting[0];if(!m||!newsLive(e,data,now,m))continue;
  const s=(lang:'en'|'zh-CN')=>{
   const name=waiting.length===1&&e.kind!=='reset_credit'?resetName?.(m.key,lang):undefined;
   return name??(lang==='en'?m.row.name.en:m.row.name.zh);
  };
  const id=JSON.stringify(['reset',e.id]),stable=id;
  const resetLabel={en:s('en'),zh:s('zh-CN')};
  // D166/D428: only reset_credit is a banked reset; a direct reset and a legacy event with no kind use the direct wording.
  const bank=e.kind==='reset_credit';
  if(e.status==='confirmed'){list.push({id,stable,level:'blue',topic:'news',dot:'solid',at:Date.parse(e.confirmedAt??e.publishedAt),news:newsMark(e),member:m.key,resetName:resetLabel,text:both(bank?'mfd.alBankedConf':'mfd.alResetConf',lang=>({s:s(lang)}))});continue;}
  const from=e.schedule?Date.parse(e.schedule.from):NaN,through=e.schedule?Date.parse(e.schedule.through):NaN;
  const mid=e.schedule&&e.schedule.precision!=='date'&&Number.isFinite(from)?Number.isFinite(through)?(from+through)/2:from:null;
  const exact=exactMoment(e.schedule),at=exact??(mid===null?null:Math.round(mid/(30*60000))*30*60000);
  // #2068: the TE list words a direct reset's published time itself. A banked or by-deadline one keeps the shared sentence:
  // an exact moment already reads there as its clock time (#2702); only an "in …" one is counted again to the published time.
  const designed=!bank&&e.schedule?.precision!=='deadline';
  const announced=Number.isFinite(from)&&(designed||exact===null&&at!==null)?{announced:{name:resetLabel,schedule:e.schedule!,...(designed?{}:{relative:{key:bank?'mfd.alBankedAnn' as const:'mfd.alResetAnn' as const,middle:at!}})}}:{};
  list.push({...announced,id,stable,level:'blue',topic:'news',dot:'hollow',at:Date.parse(e.publishedAt),news:newsMark(e),member:m.key,resetName:resetLabel,text:at===null?both(bank?'mfd.alBankedSoon':'mfd.alResetSoon',lang=>({s:s(lang)})):both(bank?'mfd.alBankedAnn':'mfd.alResetAnn',lang=>({s:s(lang),at:exact===null?relativeMoment(at,{now,lang}):clockMoment(exact,{now,lang})}))});
 }
 // D474 §3.3 / §5.1 (C7, C41): banked resets that expire within 48 hours (the shared reserveSoon rule), one amber line
 // per subscription. Counted in the list, never lit: no lamp, wash, arrow or ring; no bullet (amber words say it).
 // #2704 (supersedes D474's 48-hour limit for this list): those that expire later are a line of their own in the ordinary
 // grey, not counted and not lit. A card with no expiry time, or one already expired, is listed by neither.
 // Personal facts are joined only through a verified reference, as the Subscription page joins them.
 const reserve:CautionItem[]=[],later:CautionItem[]=[];
 for(const m of members){
  if(m.unstable||!verified.has(m.key))continue;
  const f=cardFacts(m.key,false);if(!f)continue;
  const add=(rows:CautionItem[],cards:typeof f.items,kind:'cards'|'cardsLater',level:'amber'|'grey')=>{
   const n=cards.length;if(!n)return;
   const expiresAt=Math.min(...cards.map(c=>Date.parse(c.expiresAt!)));
   const facts=f.partial?{}:{reserve:{name:subscription(m.row),count:n,expiresAt}};
   const words=kind==='cards'?'host.alCards':'host.alCardsLater';
   rows.push({...facts,id:JSON.stringify([kind,m.key,n]),stable:JSON.stringify([kind,m.key]),level,topic:'reserve',member:m.key,text:both(words+(f.partial?'Some':n===1?'One':'Many'),lang=>({s:nameOf(m.row,lang),n:String(n),time:dhm((expiresAt-now)/60000)}))});
  };
  add(reserve,f.items.filter(c=>reserveSoon(c.expiresAt??null,now)),'cards','amber');
  add(later,f.items.filter(c=>Date.parse(c.expiresAt??'')>now&&!reserveSoon(c.expiresAt,now)),'cardsLater','grey');
 }
 // D63: a declared plan's published peak-rate window (cockpitPeaksV1), from the same time-of-day windows the CLI's
 // advice reads. Blue and list-only; a peak already over is not listed. Unlike the reset-card loop above, unstable members
 // are not skipped: a peak window is publication data, not a personal reading that may be wrong.
 const peakRows=new Set<string>();
 for(const peak of data.details?.peaks??[]){
  const m=members.find(x=>x.row.id===peak.rowId),start=Date.parse(peak.startsAt),end=peak.endsAt?Date.parse(peak.endsAt):NaN;
  if(!m||!Number.isFinite(start)||(Number.isFinite(end)&&end<=now)||start>now+24*60*60_000||peakRows.has(peak.rowId))continue;
  peakRows.add(peak.rowId);
  const s=(lang:'en'|'zh-CN')=>lang==='en'?m.row.name.en:m.row.name.zh,id=JSON.stringify(['peak',peak.rowId,peak.startsAt]),stable=JSON.stringify(['peak',peak.rowId]);
  // A peak the producer did not confirm (a tool-read ZCode subscription, or a tentative window) says so, in the sentence and the tooltip.
  const tentative=peak.status!=='confirmed',tip=tentative?both('host.alPeakTip',()=>({})):undefined;
  if(start<=now){list.push({id,stable,level:'blue',topic:'peak',member:m.key,who:subscription(m.row),at:start,peak:{endsAt:Number.isFinite(end)?end:null,tentative},tip,text:tentative?both('host.alPeakNowT',lang=>({s:s(lang)})):{en:`${s('en')} ${tables.en['mfd.peak']} · ${tables.en['mfd.peakNow']}`,zh:`${s('zh-CN')} ${tables['zh-CN']['mfd.peak']} · ${tables['zh-CN']['mfd.peakNow']}`}});continue;}
  const wait=(start-now)/60000;
  if(Number.isFinite(end))list.push({id,stable,level:'blue',topic:'peak',member:m.key,who:subscription(m.row),at:start,peak:{endsAt:Number.isFinite(end)?end:null,tentative},tip,text:both(tentative?'host.alPeakT':'alert.peak',lang=>({s:s(lang),in:dhm(wait),dur:dhm((end-start)/60000)}))});
  else list.push({id,stable,level:'blue',topic:'peak',member:m.key,who:subscription(m.row),at:start,peak:{endsAt:Number.isFinite(end)?end:null,tentative},tip,text:both(tentative?'host.alPeakOpenT':'host.alPeakOpen',lang=>({s:s(lang),in:dhm(wait)}))});
 }
 // CKP-MFD-55: tightest first within a colour: the lowest remaining, then the soonest reset.
 lamp.sort((a,b)=>rank[a.item.level]-rank[b.item.level]||a.remaining-b.remaining||a.resetAt-b.resetAt);
 // CKP-MFD-27 (study core.js alerts): on a red quota, each running session of that subscription above its model's
 // recommended effort gets one blue line naming the lower effort, its cost multiple and ability change. The advice stays
 // inside the tool in use: never another model, tool or time of day. It is list-only and never lights the lamp.
 const advice:CautionItem[]=[],red=new Set(lamp.filter(x=>x.item.level==='red').map(x=>x.item.member)),models=data.details?.publication?.models??[];
 for(const x of data.details?.sessions??[]){
  if(x.state!=='running'||!x.subscriptionRef||!red.has(x.subscriptionRef))continue;
  const model=models.find(m=>m.id===x.model),cur=ladderLevel(x.effort),rec=ladderLevel(model?.recommended);if(!model||cur<0||rec<0||cur<=rec)continue;
  const row=(level:number)=>model.efforts.find(e=>ladderLevel(e.effort)===level),now_=row(cur),best=row(rec);
  if(!now_||!best||!finite(now_.cost)||!finite(best.cost)||now_.cost<=0||!finite(now_.ability)||!finite(best.ability))continue;
  const cost=(best.cost/now_.cost).toFixed(2),abl=(best.ability-now_.ability).toFixed(1).replace('-','−');
  advice.push({id:JSON.stringify(['advice',x.subscriptionRef,x.sessionRef,LADDER[cur]]),stable:JSON.stringify(['advice',x.subscriptionRef,x.sessionRef]),level:'blue',topic:'advice',member:x.subscriptionRef,detail:adviceAction(),text:both('alert.advice',()=>({m:model.name,e:LADDER[cur]!,rec:LADDER[rec]!,cost,abl}))});
 }
 // D474 decision 3: a subscription never read on this Mac has no column, but its grey line still says why.
 for(const {key,row,account} of unseenMembers(data)){
  if(account.valueState!=='none')continue;const code=account.lastFailure?.code??row.reason.code??null;if(!code||!isUnreadable(code,row.id))continue;
  addUnreadable(row,key,code,account);
 }
 // D474 §3.3: the counted rows first (red, amber; the reserve after the quota amber), then 新消息, 时段, 读取 uncounted.
 const order={quota:0,reserve:1,news:2,peak:3,advice:4,read:5} as const;
 // #2704: the long-dated reserve lines ask for nothing yet, so they close the list, after the readings that failed.
 return [...[...lamp.map(x=>x.item),...reserve,...advice,...list,...grey].sort((a,b)=>rank[a.level]-rank[b.level]||order[a.topic]-order[b.topic]),...later];
}
/** The lamp shows the most severe condition; list-only items never light it. */
export function cautionLevel(items:readonly CautionItem[],member?:string):CautionLevel|null {
 const own=(member===undefined?items:items.filter(x=>x.member===member)).filter(lights);
 return own.some(x=>x.level==='red')?'red':own.some(x=>x.level==='amber')?'amber':null;
}

/** Windows that have a real current reading right now, keyed `[member, window]`. A condition is cleared only for these:
 *  a pending, stale or missing read says nothing about whether the caution is over. */
export function readWindows(data:WireCockpitData,now:number):Map<string,ReadWindow> {
 const out=new Map<string,ReadWindow>();
 for(const {key,account} of cockpitMembers(data)){
  if(account.valueState==='retained')continue;
  for(const w of account.windows)if(currentWindow(account,w,now)&&w.remainingPercent!==null){
   const at=w.resetsAt?Date.parse(w.resetsAt):NaN;
   out.set(JSON.stringify([key,w.id]),{resetAt:Number.isFinite(at)?at:null,span:finite(w.durationSeconds)&&w.durationSeconds>0?w.durationSeconds*1000:null,remaining:w.remainingPercent});
  }
 }
 return out;
}
