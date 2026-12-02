// SPDX-License-Identifier: MIT
import type {WireCockpitData,WireCockpitSession} from '../generated/wire.js';

// The Go query selects running sessions from the same account activity the
// Dock reads. Age those verdicts on the existing cockpit clock, even if a
// replacement row or display is delayed. Older payloads carry no matching
// activity, so their historical session list remains readable.
function workingDeadlines(data:WireCockpitData):Map<string,number> {
 const until=new Map<string,number>();
 for(const row of data.projection.rows){
  for(const account of row.accounts){
   if(!account.subscriptionRef)continue;
   for(const activity of account.activity??[]){
    if(!activity.bindingVerified||activity.subscriptionRef!==account.subscriptionRef)continue;
    const expiry=Date.parse(activity.expiresAt);
    // The Dock holds the finished turn for one two-second observer interval.
    const end=activity.phase==='finished'?Math.min(expiry,Date.parse(activity.recordAt)+2000):expiry;
    if(Number.isFinite(end))until.set(sessionKey(activity),end);
   }
  }
 }
 return until;
}
const sessionKey=(s:Pick<WireCockpitSession,'subscriptionRef'|'sessionRef'>)=>
 s.subscriptionRef+'\u0000'+s.sessionRef;

export function nextSessionActivityDeadline(data:WireCockpitData,now:number):number {
 const until=workingDeadlines(data);
 let next=Infinity;
 for(const s of data.details?.sessions??[]){
  if(s.state!=='running')continue;
  const end=until.get(sessionKey(s));
  if(end!==undefined&&end>now)next=Math.min(next,end);
 }
 return next;
}

export function expireSessionActivity(data:WireCockpitData,now:number):WireCockpitData {
 const details=data.details;
 if(!details?.sessions.some(s=>s.state==='running'))return data;
 const until=workingDeadlines(data);
 let changed=false;
 const sessions=details.sessions.map(s=>{
  if(s.state!=='running'||(until.get(sessionKey(s))??Infinity)>now)return s;
  changed=true;
  return {...s,state:'idle'};
 });
 return changed?{...data,details:{...details,sessions}}:data;
}
