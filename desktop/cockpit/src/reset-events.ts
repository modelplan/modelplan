// SPDX-License-Identifier: MIT
// D466 / b8-owner-73: one reset message, read the same way on every surface. A confirmation that names its announcement
// (`confirms`) replaces it: the announcement is not drawn or lit beside the confirmation it led to. When several independent
// events are live, the one dot and the card show the newest phase (confirmed first on a tie, then the stable id).
import type {WireAccount,WireResetArrival,WireResetEvent} from '../generated/wire.js';

export type ResetMember={row:{id:string};account:WireAccount;unstable:boolean};

export function appliesToMember(e:WireResetEvent,m:ResetMember):boolean {
 return m.row.id===e.rowId&&(!e.planIds?.length||e.planIds.includes(m.account.plan.id));
}

/** resetEvents + resetArrivalsV1: look up only the verified subscription reference. */
export function resetArrival(e:WireResetEvent,ref:string|null):WireResetArrival['state'] {
 if(e.kind==='reset_credit'||!ref)return 'cannot_tell';
 const state=e.arrivals?.find(a=>a.subscriptionRef===ref)?.state;
 return state==='arrived'||state==='not_arrived'?state:'cannot_tell';
}

export function memberArrival(e:WireResetEvent,m:ResetMember):WireResetArrival['state'] {
 return resetArrival(e,m.unstable||!appliesToMember(e,m)?null:m.account.subscriptionRef);
}

const ms=(v:string|undefined)=>{const t=v?Date.parse(v):NaN;return Number.isFinite(t)?t:null;};
/** The account's own arrival, never the public schedule or confirmation time. */
export function memberArrivalTime(e:WireResetEvent,m:ResetMember):number|null {
 if(memberArrival(e,m)!=='arrived')return null;
 return ms(e.arrivals?.find(a=>a.subscriptionRef===m.account.subscriptionRef)?.arrivedAt);
}
/** The ids of announcements that a later confirmation names. */
export function confirmedAnnouncementIds(events:readonly WireResetEvent[]):ReadonlySet<string> {
 const ids=new Set<string>();
 for(const e of events)if(e.status==='confirmed'&&e.confirms)ids.add(e.confirms);
 return ids;
}
/** Events minus the announcements that a confirmation in the same list has taken over. */
export const withoutConfirmedAnnouncements=(events:readonly WireResetEvent[]):WireResetEvent[]=>{
 const gone=confirmedAnnouncementIds(events);
 return events.filter(e=>!(e.status==='announced'&&gone.has(e.id)));
};
/** When an event's current phase began: the confirmation for a confirmed event, else its publication. */
const phaseStart=(e:WireResetEvent):number=>(e.status==='confirmed'?ms(e.confirmedAt):null)??ms(e.publishedAt)??0;
/** The one event a single dot and the card speak for: the newest phase, a confirmation before an announcement, then the id. */
export function shownEvent(events:readonly WireResetEvent[]):WireResetEvent|null {
 const live=withoutConfirmedAnnouncements(events);
 return live.slice().sort((a,b)=>phaseStart(b)-phaseStart(a)||Number(b.status==='confirmed')-Number(a.status==='confirmed')||(a.id<b.id?-1:a.id>b.id?1:0))[0]??null;
}
