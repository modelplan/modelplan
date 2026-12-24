// SPDX-License-Identifier: MIT
// 12-03 reset/calendar design (design-audit-1202 LIFECYCLE.md; D466, D537, D530): ONE answer to "where is this reset message
// now, and what changed for THIS account". Pure: it reads only the published event, the clock and this Mac's own reading, so a
// Mac that missed earlier states (a second Mac, an app opened after the announcement) lands on the current stage directly
// instead of replaying history. The calendar, the key dot and the reserve "+1" read this one result (the alert list keeps its own news clock).
// The pending bounds below equal the widget card's and #1586's news-clock `pendingRetired`: keep the three in step.
import type {WireResetEvent} from '../generated/wire.js';

export type ResetStage='announced'|'due'|'awaiting'|'confirmed'|'observed'|'expired';
/** What the confirmed message may say about this account. null before a confirmation: nothing is claimed yet. */
export type AccountNote='weeklyNotSeen'|'weeklyObserved'|'creditNotSeen'|'creditObserved'|'readingStale'|'readingUnreadable';

/** Evidence from this Mac's own reading. `readable` false: the account cannot be read now. `fresh`: the reading is current. */
export interface LocalEvidence {
 readonly readable:boolean;
 readonly fresh:boolean;
 /** Start of the weekly period the reading shows now (reset moment minus window length), or null when unknown. */
 readonly weeklyPeriodStart:number|null;
 /** The reserve count read after the confirmation, and the count read before it (null: none / no baseline). */
 readonly reserveCount:number|null;
 readonly reserveBaseline:number|null;
}
export const NO_EVIDENCE:LocalEvidence={readable:false,fresh:false,weeklyPeriodStart:null,reserveCount:null,reserveBaseline:null};

export const DUE_LEAD_MS=24*3_600_000;
/** Same bounds as the widget card (B9-73/74): a dated announcement is kept 24 h past its window, an undated one 48 h. */
export const PENDING_AFTER_WINDOW_MS=24*3_600_000;
export const PENDING_UNDATED_MS=48*3_600_000;
/** A new period may start this long before the reading says (clock skew), as the direct-reset test of the engine allows. */
export const CLOCK_SKEW_MS=60_000;

const ms=(v:string|undefined|null)=>{const t=v?Date.parse(v):NaN;return Number.isFinite(t)?t:null;};
/** The moment an announcement is about: its window end, or its exact time. A date-only schedule has none (a date makes no midnight). */
export function scheduledAt(e:Pick<WireResetEvent,'schedule'>):number|null {
 const s=e.schedule;if(!s||s.precision==='date')return null;
 return ms(s.through)??ms(s.from);
}
/** An announced exact moment (#2702): a point deadline, the one schedule the publication states as a single instant (equal
 *  ends). It is shown to the minute on every surface; a range or an approximate time keeps each surface's own rounding. */
export function exactMoment(s:{from:string;through:string;precision:string}|undefined):number|null {
 if(s?.precision!=='deadline')return null;
 const from=ms(s.from);return from!==null&&ms(s.through)===from?from:null;
}
/** True when the event says nothing about when (no schedule at all). */
export const undated=(e:Pick<WireResetEvent,'schedule'>)=>!e.schedule||ms(e.schedule.from)===null&&ms(e.schedule.through)===null;
/** When an unconfirmed announcement stops being kept (the earlier of its own expiry and the pending bound). */
export function pendingUntil(e:WireResetEvent):number {
 return Math.min(ms(e.expiresAt)??Infinity,pendingBound(e));
}
/** The one pending deadline of an unconfirmed announcement, before its own expiry: 48 h after publication when undated, else 24 h
 *  past the end of its window, and a date-only window ends with that whole day (a date makes no midnight). The calendar's
 *  `pendingRetired`, the widget card and `pendingUntil` all read this. Infinity when nothing bounds it. */
export function pendingBound(e:Pick<WireResetEvent,'publishedAt'|'schedule'>):number {
 const published=ms(e.publishedAt),s=e.schedule;
 const end=ms(s?.through)??ms(s?.from);
 return undated(e)?(published===null?Infinity:published+PENDING_UNDATED_MS):end===null?Infinity:(s!.precision==='date'?end+86_400_000:end)+PENDING_AFTER_WINDOW_MS;
}

/** Does this Mac's reading show the change the confirmation announced? Only fresh, matching evidence counts. */
export function observed(e:WireResetEvent,local:LocalEvidence,now:number):boolean {
 if(e.status!=='confirmed'||!local.readable||!local.fresh)return false;
 if(e.kind==='reset_credit')return local.reserveCount!==null&&local.reserveBaseline!==null&&local.reserveCount>local.reserveBaseline;
 // A direct reset: the weekly period now showing began at or after the time the message is about, never in the future.
 // An unscheduled confirmation is about its confirmation (the same anchor as news-clock.ts newsRetired, DOCK-3.7-03), not its
 // publication: a routine weekly restart between the two is not the confirmed reset (ghglm-1589-3).
 const from=ms(e.schedule?.from)??ms(e.confirmedAt)??ms(e.publishedAt);
 return local.weeklyPeriodStart!==null&&from!==null&&local.weeklyPeriodStart<=now&&local.weeklyPeriodStart>=from-CLOCK_SKEW_MS;
}

export interface ResetState {readonly stage:ResetStage;readonly note:AccountNote|null}
/** The current stage of one event and, once confirmed, what it means for this account. Confirmed events are never pushed back by an older announcement. */
export function resetState(e:WireResetEvent,now:number,local:LocalEvidence=NO_EVIDENCE):ResetState {
 const credit=e.kind==='reset_credit';
 if(e.status==='confirmed'){
  const expires=ms(e.expiresAt);if(expires!==null&&expires<=now)return {stage:'expired',note:null};
  if(observed(e,local,now))return {stage:'observed',note:credit?'creditObserved':'weeklyObserved'};
  return {stage:'confirmed',note:!local.readable?'readingUnreadable':!local.fresh?'readingStale':credit?'creditNotSeen':'weeklyNotSeen'};
 }
 if(now>=pendingUntil(e))return {stage:'expired',note:null};
 const at=scheduledAt(e);
 if(at!==null&&now>=at)return {stage:'awaiting',note:null};
 if(at!==null&&now>=at-DUE_LEAD_MS)return {stage:'due',note:null};
 return {stage:'announced',note:null};
}
/** Stages in which the dot, the key and the alert list may still ask for attention (the news clock decides how long). */
export const remindsAttention=(s:ResetStage)=>s==='announced'||s==='due'||s==='confirmed';

/** A reserve count ledger: remembers the counts read, so a count read after a confirmation can be compared with the one read before it. */
export interface ReserveLedger {
 record(key:string,count:number|null,at:number):void;
 /** Forget every reading (the store/consent barrier: derived history must not survive a Forget). */
 clear():void;
 /** The count read before `confirmedAt` and the latest one read at or after it. */
 around(key:string,confirmedAt:number):{baseline:number|null;count:number|null};
}
export function createReserveLedger(max=32):ReserveLedger {
 const seen=new Map<string,{count:number;at:number}[]>();
 return {
  record(key,count,at){
   if(count===null||!Number.isFinite(at))return;
   const list=seen.get(key)??[],last=list[list.length-1];
   if(last&&last.at>=at)return;
   list.push({count,at});
   if(list.length>max)list.shift();
   seen.set(key,list);
  },
  clear(){seen.clear();},
  around(key,confirmedAt){
   const list=seen.get(key)??[];let baseline:number|null=null,count:number|null=null;
   for(const x of list){if(x.at<confirmedAt)baseline=x.count;else count=x.count;}
   return {baseline,count};
  },
 };
}
