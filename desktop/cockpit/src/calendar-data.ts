// SPDX-License-Identifier: MIT
// Calendar plugin data (CKP-PLG-06/07): the object that crosses the plugin seam, its strict bounded parser, and the
// host-side shaping from what the cockpit already receives. Nothing here fetches: peaks are the publication's peak
// windows (cockpitPeaksV1, #739), announced resets are the publication's reset events, banked resets and the user's own
// 5 h / weekly resets come from the local quota readings, all inside the `display` data the native host already sends.
import type {WireCockpitData,WireResetEvent} from '../generated/wire.js';
import {UI_TOKEN} from './ui-tokens.js';
import {cockpitMembers} from './members.js';
import {memberColours} from './session-binding.js';
import {currentWindow,isAPIAccount} from './prototype-data-adapter.js';
import {exact,record} from './schema.js';
import {newsLive} from './news-clock.js';
import {matchesReset,memberArrival,withoutConfirmedAnnouncements} from './reset-events.js';
import {exactMoment} from './reset-lifecycle.js';
import {addDays,dayOffset,startOfDay} from './calendar-time.js';
import {planWidePeakRowID} from './provider-facts.js';

export interface CalendarSub {readonly abbr:string;readonly colour:string;readonly name:{readonly en:string;readonly zh:string}}
/** A published peak window; `to` is null when the publication shows no end inside its horizon. */
export interface CalendarPeak {readonly sub:number;readonly from:number;readonly to:number|null;readonly tentative:boolean}
/** One of the user's own quota resets. */
export interface CalendarReset {readonly sub:number;readonly at:number;readonly kind:'5h'|'week'}
/** An all-day item: banked resets usable until `to`, a reset announced at `from` taking effect at `to` (null: no time; it
 *  then sits on the day it was published, as the website's week board does), or `credit`: a banked reset handed out,
 *  placed at `from` (its stated effect time, else its publication) with `to` set only when the source states a time. */
export interface CalendarSpan {readonly sub:number;readonly kind:'cards'|'credit'|'creditConfirmed'|'announced'|'confirmed';readonly from:number;readonly to:number|null;readonly count:number|null}
/** Whether the user has peak rules: `no` is known (the publication's feed is present and the user has no declared plan),
 *  `yes` means a declared plan exists (it may have no window in the next 24 h), `unknown` means the feed is missing. */
export type PeakRules='yes'|'no'|'unknown';
export interface CalendarData {readonly version:1;readonly peakRules:PeakRules;readonly subs:readonly CalendarSub[];readonly peaks:readonly CalendarPeak[];readonly resets:readonly CalendarReset[];readonly spans:readonly CalendarSpan[]}

export const CALENDAR_MAX_BYTES=16*1024;
export const LIMITS={subs:16,peaks:64,resets:64,spans:16} as const;
export const emptyCalendar:CalendarData=Object.freeze({version:1,peakRules:'unknown',subs:[],peaks:[],resets:[],spans:[]});
// Times are epoch milliseconds between 2000 and 2100: anything else is not a calendar time.
const MIN_T=946_684_800_000,MAX_T=4_102_444_800_000;
const time=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=MIN_T&&v<=MAX_T;
const text=(v:unknown,max:number):v is string=>typeof v==='string'&&v.length>0&&v.length<=max&&!/[\u0000-\u001f\u007f]/.test(v);
const index=(v:unknown,subs:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&v<subs;
const list=(v:unknown,max:number):v is unknown[]=>Array.isArray(v)&&v.length<=max;
/** Strict structural check for calendar data from the host or the shaping below: exact keys, bounded lists and
 *  strings, known kinds, in-range times and subscription indices. Returns a frozen copy, or null. */
export function parseCalendarData(v:unknown):CalendarData|null {
 // `peakRules` is optional on the wire (a host that does not say leaves it unknown).
 const rules=record(v)&&'peakRules' in v?v.peakRules:'unknown';
 if(rules!=='yes'&&rules!=='no'&&rules!=='unknown')return null;
 if(!exact(v,record(v)&&'peakRules' in v?['version','peakRules','subs','peaks','resets','spans']:['version','subs','peaks','resets','spans'])||v.version!==1||!list(v.subs,LIMITS.subs)||!list(v.peaks,LIMITS.peaks)||!list(v.resets,LIMITS.resets)||!list(v.spans,LIMITS.spans))return null;
 const subs:CalendarSub[]=[];
 for(const s of v.subs){
  if(!exact(s,['abbr','colour','name'])||typeof s.abbr!=='string'||!/^[A-Za-z0-9]{1,3}$/.test(s.abbr)||typeof s.colour!=='string'||!/^#[0-9a-f]{6}$/i.test(s.colour)||!exact(s.name,['en','zh'])||!text(s.name.en,64)||!text(s.name.zh,64))return null;
  subs.push(Object.freeze({abbr:s.abbr,colour:s.colour,name:Object.freeze({en:s.name.en,zh:s.name.zh})}));
 }
 const n=subs.length,peaks:CalendarPeak[]=[],resets:CalendarReset[]=[],spans:CalendarSpan[]=[];
 for(const p of v.peaks){
  if(!exact(p,['sub','from','to','tentative'])||!index(p.sub,n)||!time(p.from)||!(p.to===null||time(p.to)&&p.to>p.from)||typeof p.tentative!=='boolean')return null;
  peaks.push(Object.freeze({sub:p.sub,from:p.from,to:p.to,tentative:p.tentative}));
 }
 for(const r of v.resets){
  if(!exact(r,['sub','at','kind'])||!index(r.sub,n)||!time(r.at)||(r.kind!=='5h'&&r.kind!=='week'))return null;
  resets.push(Object.freeze({sub:r.sub,at:r.at,kind:r.kind}));
 }
 for(const s of v.spans){
  if(!exact(s,['sub','kind','from','to','count'])||!index(s.sub,n)||!['cards','credit','creditConfirmed','announced','confirmed'].includes(s.kind as string)||!time(s.from)||!(s.to===null||time(s.to)&&s.to>=s.from)||!(s.count===null||typeof s.count==='number'&&Number.isSafeInteger(s.count)&&s.count>=0&&s.count<=999))return null;
  spans.push(Object.freeze({sub:s.sub,kind:s.kind as CalendarSpan['kind'],from:s.from,to:s.to,count:s.count}));
 }
 return Object.freeze({version:1,peakRules:rules,subs:Object.freeze(subs),peaks:Object.freeze(peaks),resets:Object.freeze(resets),spans:Object.freeze(spans)});
}

/** D375: the calendar writes subscription names, never codes. A name over 7 characters keeps 6 and an ellipsis. */
export const shortName=(name:string)=>{const chars=[...name];return chars.length>7?chars.slice(0,6).join('')+'…':name;};
// `abbr` is a legacy field of the seam (a host may still send it): nothing draws it. By tool row, then vendor, else from the name.
const ROW_ABBR:Readonly<Record<string,string>>={claude:'CL',codex:'CX',zai:'GL',glm:'GL',cursor:'CU',copilot:'CP',gemini:'GE',grok:'GR',kimi:'KI',qwen:'QW',minimax:'MM',opencodego:'OC',opencode:'OC'};
const VENDOR_ABBR:Readonly<Record<string,string>>={claude:'CL',openai:'CX',glm:'GL',cursor:'CU',copilot:'CP',kimi:'KI',opencode:'OC'};
export function abbreviation(rowId:string,vendorKey:string|null,name:string):string {
 const own=ROW_ABBR[rowId]??(vendorKey?VENDOR_ABBR[vendorKey]:undefined);if(own)return own;
 const letters=name.replace(/[^A-Za-z0-9]/g,'').toUpperCase().slice(0,2);return letters||'XX';
}
/** Older engines may omit the negotiated peak feed. */
const peakFeed=(data:WireCockpitData)=>Array.isArray(data.details?.peaks);
const label=(v:string,fallback:string)=>v.replace(/[\u0000-\u001f\u007f]/g,'').slice(0,64)||fallback.slice(0,64);
const ms=(v:string|null|undefined)=>{const t=v?Date.parse(v):NaN;return Number.isFinite(t)?t:null;};
/** A published day can straddle local midnight. A range covering several days keeps its first day and its last. */
export function announcedDate(schedule:{from:string;through:string;precision:string}|undefined,now?:number){
 if(schedule?.precision!=='date')return null;
 const from=ms(schedule.from),through=ms(schedule.through);
 if(from===null)return null;
 const range=through!==null&&dayOffset(from,through)>1;
 const day=startOfDay(range||through===null?from:(from+through)/2);
 const end=through===null||through===from?addDays(day,1):through;
 if(range)return {at:day,range,end:undefined};
 const at=now===undefined?day:now<end?Math.max(day,startOfDay(now)):null;
 return {at,end,range};
}

/** Confirmations and banked resets keep their stated day. */
export function resetDate(event:WireResetEvent,now?:number){
 if(event.status==='announced'&&event.kind!=='reset_credit')return announcedDate(event.schedule,now);
 if(event.schedule?.precision!=='date')return null;
 const from=ms(event.schedule.from),through=ms(event.schedule.through);
 if(from===null)return null;
 return {at:startOfDay(from),end:undefined,range:through!==null&&dayOffset(from,through)>0};
}

/** When an announced reset takes effect: an exact moment as announced; else the middle of its window down to the half hour
 *  (never into the next local day), a date-only schedule at that local day's start, no schedule: unknown. */
export function effectiveAt(schedule:{from:string;through:string;precision:string}|undefined):number|null {
 if(schedule?.precision==='date')return announcedDate(schedule)?.at??null;
 if(!schedule)return null;const from=ms(schedule.from),through=ms(schedule.through);if(from===null)return null;
 const exactAt=exactMoment(schedule);if(exactAt!==null)return exactAt;
 const mid=through===null?from:(from+through)/2;// Floor on the local day's own half-hour grid (a zone like Kathmandu, UTC+5:45, has no UTC-aligned half hours).
 const d=new Date(mid),day0=new Date(d.getFullYear(),d.getMonth(),d.getDate()).getTime();return day0+Math.floor((mid-day0)/1_800_000)*1_800_000;
}
type Member=ReturnType<typeof cockpitMembers>[number];
/** The banked reset cards of one member: the future expiries the producer states, and the exact count, or null when it has none.
 *  The producer may list only part of the cards (state partial, truncated, or a count above the items): then there is no
 *  exact count and no expiry beyond the one it states itself (macrevc-844-5/6, as the alert list does). `expiries` is every
 *  known future expiry, earliest first (the 7- and 30-day calendar draws each one, macrev2-1291-5). */
export function cardFacts(data:WireCockpitData,m:Member,now:number):{count:number|null;partial:boolean;expiries:number[]}|null {
  const verified=new Set(data.subscriptions.map(s=>s.subscriptionRef));
  if(m.unstable||!verified.has(m.key))return null;
  const details=data.details?.subscriptions.filter(s=>s.subscriptionRef===m.key)??[],cards=details.length===1?details[0]!.resetCards:null;
  if(!cards||cards.state==='unknown')return null;
  const items=cards.items??[],partial=cards.truncated||cards.state!=='complete'||cards.count!==null&&cards.count>items.length;
  const live=items.filter(c=>{const t=ms(c.expiresAt);return t===null||t>now;});
  const known=live.flatMap(c=>{const t=ms(c.expiresAt);return t!==null?[t]:[];}).sort((a,b)=>a-b);
  // A stated earliest expiry that has passed is not a reason to drop the cards: any listed card still live keeps the
  // span, with no date beyond a stated future one (macrevc-844-8).
  const stated=ms(cards.earliestExpiresAt),statedFuture=stated!==null&&stated>now;
  if(!live.length&&!statedFuture&&(!partial||stated!==null||cards.count===0))return null;
  const expiries=partial?(statedFuture?[stated!]:[]):known.length?known:statedFuture?[stated!]:[];
  return {count:partial?null:live.length,partial,expiries:[...new Set(expiries)]};
}
/** Shape the calendar from the cockpit display data at `now`. Only the user's own subscriptions (the engine's members)
 *  appear; a peak, reset event or banked reset of a row the user does not have is left out. */
/** `keepFrom`: a peak that ended before it is dropped (the day view of the 日历 page keeps today's earlier peaks, so it passes today's midnight). */
export function calendarFromCockpit(data:WireCockpitData,now:number,bounded=true,keepFrom=now):CalendarData {
 // `bounded` is the plugin seam's transport cap (16 subscriptions, 64 peaks, ...). The fixed 日历 page and the strips read
 // the whole display (macrev2-1291-7), so the band's last bank still has its strip.
 const members=bounded?cockpitMembers(data).slice(0,LIMITS.subs):cockpitMembers(data);
 const colours=memberColours(members);
 const subs:CalendarSub[]=members.map(m=>({abbr:abbreviation(m.row.id,m.row.vendorKey,m.row.name.en),colour:colours.get(m.key)??UI_TOKEN.ink2,name:{en:label(m.row.name.en,m.row.id),zh:label(m.row.name.zh,m.row.id)}}));
 // A published peak is plan-wide for its row: every subscription on that row has it (two ZCode accounts share one window),
 // not only the first (macrev2-1291-4).
 const subsOfRow=(rowId:string)=>members.flatMap((m,i)=>m.row.id===rowId?[i]:[]);
 const peaks:CalendarPeak[]=[];
 for(const p of data.details?.peaks??[]){
  const from=ms(p.startsAt),to=ms(p.endsAt);
  if(from===null||to!==null&&(to<=from||to<=keepFrom))continue;
  for(const sub of subsOfRow(p.rowId)){
   if(peaks.some(x=>x.sub===sub&&x.from===from&&x.to===to))continue;
   peaks.push({sub,from,to,tentative:p.status!=='confirmed'});
  }
 }
 // The user's own resets: the next reset of each current 5-hour (session) and weekly window.
 const resets:CalendarReset[]=[];
 // D544: an API account never has a reset (its windows are empty by contract; this guard keeps it so on the page).
 members.forEach((m,sub)=>{if(isAPIAccount(m.account))return;for(const w of m.account.windows){
  if(w.role!=='session'&&w.role!=='weekly'||w.modelScope||!currentWindow(m.account,w,now))continue;
  const at=ms(w.resetsAt);if(at===null||at<=now)continue;
  const kind=w.role==='session'?'5h':'week';if(!resets.some(r=>r.sub===sub&&r.kind===kind&&r.at===at))resets.push({sub,at,kind});
 }});
 const spans:CalendarSpan[]=[];
 // Reset cards: personal facts, joined only through a verified subscription reference (as the alert list does).
 members.forEach((m,sub)=>{
  if(isAPIAccount(m.account))return;
  const facts=cardFacts(data,m,now);if(!facts)return;
  spans.push({sub,kind:'cards',from:now,to:facts.expiries[0]??null,count:facts.count});
 });
 // Announced (or confirmed) public resets for the user's rows, still current.
 for(const e of withoutConfirmedAnnouncements(data.details?.resetEvents??[])){
  // A plan-scoped announcement belongs to that plan's subscription only (as the alert list and the key dot join it).
  const found=members.findIndex(m=>matchesReset(e,m)&&!isAPIAccount(m.account)&&memberArrival(e,m)!=='arrived'),sub=found<0?null:found;
  const published=ms(e.publishedAt),expires=ms(e.expiresAt);
  if(sub===null||published===null||expires===null||expires<=now)continue;
  const date=resetDate(e,now);
  if(date?.at===null)continue;
  const at=date?.at??effectiveAt(e.schedule);
  // D466 (macrevb-1290-2): the same news clock as the key dot, the reserve "+1" and the alert list. An announcement is
  // drawn while it is news; a timed one also until its time passes. An untimed banked reset leaves with the others.
  if(date?.end===undefined&&!newsLive(e,data,now,members[sub])&&!(at!==null&&at>now))continue;
  // A banked reset (+1) is placed where the website puts it: the stated time, else the day it was published.
  if(e.kind==='reset_credit'){spans.push({sub,kind:e.status==='confirmed'?'creditConfirmed':'credit',from:at??published,to:at,count:1});continue;}
  const from=date?.end!==undefined&&at!==null?Math.min(published,now,at):Math.min(published,now);
  spans.push({sub,kind:e.status==='confirmed'?'confirmed':'announced',from,to:at!==null&&at>=from?at:null,count:null});
 }
 const clip=<T,>(xs:T[],n:number)=>xs.slice(0,n);
 // Peak rules exist for a declared plan, and for a subscription the tool reads itself whose provider publishes plan-wide
 // windows (ZCode, D328): its window may simply fall outside the 24 h horizon. The producer sends no separate fact for
 // this, so the page asks the provider descriptor for that one tool (D406).
 const hasRules=members.some(m=>m.row.id.startsWith('declared:')||m.row.id===planWidePeakRowID);
 const peakRules:PeakRules=!peakFeed(data)?'unknown':hasRules?'yes':'no';
 const cap=<T,>(xs:T[],n:number)=>bounded?clip(xs,n):xs;
 return {version:1,peakRules,subs,peaks:cap(peaks.sort((a,b)=>a.from-b.from),LIMITS.peaks),resets:cap(resets.sort((a,b)=>a.at-b.at),LIMITS.resets),spans:cap(spans,LIMITS.spans)};
}
