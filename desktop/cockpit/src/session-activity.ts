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

type Account=WireCockpitData['projection']['rows'][number]['accounts'][number];

// b9-owner-80: the Quota Widget ring spins from the account's own verified activity, with no session binding. The
// nozzle and lamp read the same verdict: the latest end among this account's live turns, or null when none is live.
// The Dock's admission rules: a current reading, a verified binding to this very subscription, a record that is not
// in the future, and a turn still inside its expiry (a finished turn holds for one two-second observer interval).
export function accountWorkingUntil(account:Pick<Account,'subscriptionRef'|'valueState'|'activity'>,now:number):number|null {
 if(!account.subscriptionRef||account.valueState!=='current')return null;
 let until:number|null=null;
 for(const a of account.activity??[]){
  if(!a.bindingVerified||a.subscriptionRef!==account.subscriptionRef)continue;
  const recorded=Date.parse(a.recordAt),expiry=Date.parse(a.expiresAt);
  if(!Number.isFinite(recorded)||!Number.isFinite(expiry)||recorded>now)continue;
  const end=a.phase==='finished'?Math.min(expiry,recorded+2000):expiry;
  if(end>now&&(until===null||end>until))until=end;
 }
 return until;
}

export function nextSessionActivityDeadline(data:WireCockpitData,now:number):number {
 const until=workingDeadlines(data);
 let next=Infinity;
 for(const row of data.projection.rows)for(const account of row.accounts){
  const end=accountWorkingUntil(account,now);
  if(end!==null)next=Math.min(next,end);
 }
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
