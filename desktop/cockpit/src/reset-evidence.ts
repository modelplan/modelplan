// SPDX-License-Identifier: MIT
// 12-03 reset/calendar design: what THIS Mac's own reading says about a reset event, shaped from the cockpit display data
// (the account's current weekly window, its reserve count). The stage rules themselves are in reset-lifecycle.ts.
import type {WireCockpitData,WireResetEvent} from '../generated/wire.js';
import {cockpitMembers} from './members.js';
import {currentWindow} from './prototype-data-adapter.js';
import {createReserveLedger,resetState,NO_EVIDENCE,type LocalEvidence,type ResetState} from './reset-lifecycle.js';

type Member={key:string;row:{id:string};account:WireCockpitData['projection']['rows'][number]['accounts'][number]};
const ms=(v:string|null|undefined)=>{const t=v?Date.parse(v):NaN;return Number.isFinite(t)?t:null;};
/** The page's memory of reserve counts, per subscription (a reopened page has no baseline and says "to be checked"). */
const reserveLedger=createReserveLedger();
/** The store/consent barrier: the counts and reading times derive from the cleared display, so they go with it (ghglm-1589-1). */
export const forgetReserveReadings=()=>reserveLedger.clear();

/** The reserve count this Mac read for `m` and when: a complete card inventory (an empty one is a reading of 0), stamped with the
 *  inventory's own observation time, else the account's. null when the inventory is unknown or partial. */
function reserveReading(data:WireCockpitData,m:Member,now:number):{count:number;at:number}|null {
 const details=data.details?.subscriptions.filter(s=>s.subscriptionRef===m.key)??[],cards=details.length===1?details[0]!.resetCards:null;
 if(!cards||cards.state!=='complete'||cards.truncated)return null;
 const items=cards.items??[];if(cards.count!==null&&cards.count>items.length)return null;
 const times=(cards.sources??[]).flatMap(s=>{const t=ms(s.observedAt);return t===null?[]:[t];}),at=times.length?Math.max(...times):ms(m.account.observedAt);
 if(at===null)return null;
 return {count:items.filter(c=>{const t=ms(c.expiresAt);return t===null||t>now;}).length,at};
}
/** Remember the reserve count of `m`'s current display, whatever event (if any) is on screen, so a count read before a later
 *  confirmation is its baseline (ghglm-1589-4). */
export function noteReserveReading(data:WireCockpitData,m:Member,now:number):void {
 if(m.account.valueState==='none')return;
 const r=reserveReading(data,m,now);if(r)reserveLedger.record(m.key,r.count,r.at);
}
/** Every member of a display, hidden ones too (a hidden column is still read). */
export function noteReserveReadings(data:WireCockpitData,now:number):void {for(const m of cockpitMembers(data,true))noteReserveReading(data,m,now);}

/** This Mac's evidence for `e` on member `m` at `now`. */
export function localEvidence(data:WireCockpitData,m:Member,e:WireResetEvent,now:number):LocalEvidence {
 const account=m.account;if(account.valueState==='none')return NO_EVIDENCE;
 // A reading is fresh only until its own freshUntil: the snapshot keeps valueState 'current' while the cockpit stays open (ghglm P1).
 const until=ms(account.freshUntil),fresh=account.valueState==='current'&&(until===null||until>now),confirmed=ms(e.confirmedAt)??ms(e.publishedAt)??now;
 const weekly=account.windows.find(w=>w.role==='weekly'&&currentWindow(account,w,now)&&w.resetsAt!==null&&w.durationSeconds!==null&&w.durationSeconds>5*3600);
 const reset=ms(weekly?.resetsAt),length=weekly?.durationSeconds??null;
 const weeklyPeriodStart=reset!==null&&length!==null?reset-length*1000:null;
 const around=reserveLedger.around(m.key,confirmed);
 return {readable:true,fresh,weeklyPeriodStart,reserveCount:around.count,reserveBaseline:around.baseline};
}
/** The stage and account note of `e` on `m` (the one answer every surface reads). */
export function stateOf(data:WireCockpitData,m:Member,e:WireResetEvent,now:number):ResetState {
 noteReserveReading(data,m,now);
 return resetState(e,now,e.status==='confirmed'?localEvidence(data,m,e,now):NO_EVIDENCE);
}
