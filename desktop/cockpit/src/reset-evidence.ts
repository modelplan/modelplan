// SPDX-License-Identifier: MIT
// 12-03 reset/calendar design: what THIS Mac's own reading says about a reset event, shaped from the cockpit display data
// (the account's current weekly window, its reserve count). The stage rules themselves are in reset-lifecycle.ts.
import type {WireCockpitData,WireResetEvent} from '../generated/wire.js';
import {cardFacts} from './calendar-data.js';
import {currentWindow} from './prototype-data-adapter.js';
import {createReserveLedger,resetState,NO_EVIDENCE,type LocalEvidence,type ResetState} from './reset-lifecycle.js';

type Member={key:string;row:{id:string};account:WireCockpitData['projection']['rows'][number]['accounts'][number]};
const ms=(v:string|null|undefined)=>{const t=v?Date.parse(v):NaN;return Number.isFinite(t)?t:null;};
/** The page's memory of reserve counts, per subscription (a reopened page has no baseline and says "to be checked"). */
export const reserveLedger=createReserveLedger();

/** This Mac's evidence for `e` on member `m` at `now`. Records the reserve count it reads. */
export function localEvidence(data:WireCockpitData,m:Member,e:WireResetEvent,now:number):LocalEvidence {
 const account=m.account;if(account.valueState==='none')return NO_EVIDENCE;
 const fresh=account.valueState==='current',confirmed=ms(e.confirmedAt)??ms(e.publishedAt)??now;
 const weekly=account.windows.find(w=>w.role==='weekly'&&currentWindow(account,w,now)&&w.resetsAt!==null&&w.durationSeconds!==null&&w.durationSeconds>5*3600);
 const reset=ms(weekly?.resetsAt),length=weekly?.durationSeconds??null;
 const weeklyPeriodStart=reset!==null&&length!==null?reset-length*1000:null;
 const facts=cardFacts(data,m as never,now),readAt=ms(account.observedAt);
 if(facts&&!facts.partial&&readAt!==null)reserveLedger.record(m.key,facts.count,readAt);
 const around=reserveLedger.around(m.key,confirmed);
 return {readable:true,fresh,weeklyPeriodStart,reserveCount:around.count,reserveBaseline:around.baseline};
}
/** The stage and account note of `e` on `m` (the one answer every surface reads). */
export const stateOf=(data:WireCockpitData,m:Member,e:WireResetEvent,now:number):ResetState=>resetState(e,now,e.status==='confirmed'?localEvidence(data,m,e,now):NO_EVIDENCE);
