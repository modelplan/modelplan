// SPDX-License-Identifier: MIT
import type {WireCockpitData,WireCockpitSession,WireCockpitUsageSession} from '../generated/wire.js';

// The Go query selects running sessions from the same account activity the
// Dock reads. Age those verdicts on the existing cockpit clock, even if a
// replacement row or display is delayed. Older payloads carry no matching
// activity, so their historical session list remains readable.
function workingDeadlines(data:WireCockpitData):Map<string,number> {
 const until=new Map<string,number>();
 for(const row of data.projection.rows){
  for(const account of row.accounts){
   if(!account.subscriptionRef)continue;
   const cap=freshnessCap(account,row);
   for(const activity of account.activity??[]){
    if(!activity.bindingVerified||activity.subscriptionRef!==account.subscriptionRef)continue;
    const expiry=Date.parse(activity.expiresAt);
    // The Dock holds the finished turn for one two-second observer interval.
    const end=activity.phase==='finished'?Math.min(expiry,Date.parse(activity.recordAt)+2000):expiry;
    // The running-session branch follows the widget's freshness cap too (macrev2-1489-1).
    if(Number.isFinite(end))until.set(sessionKey(activity),Math.min(end,cap));
   }
  }
 }
 return until;
}
// The time at which the widget stops trusting this account's reading: the earlier of the row's expiresAt and the
// account's freshUntil (Infinity when neither is set).
function freshnessCap(account:{freshUntil?:string|null},row?:{expiresAt:string|null}):number {
 let cap=Infinity;
 for(const v of [row?.expiresAt,account.freshUntil]){if(v===null||v===undefined)continue;const at=Date.parse(v);if(Number.isFinite(at))cap=Math.min(cap,at);}
 return cap;
}
const sessionKey=(s:Pick<WireCockpitSession,'subscriptionRef'|'sessionRef'>)=>
 s.subscriptionRef+'\u0000'+s.sessionRef;

type Row=WireCockpitData['projection']['rows'][number];
type Account=Row['accounts'][number];

// b9-owner-80: the Quota Gauges ring spins from the account's own verified activity, with no session binding. The
// nozzle and lamp read the same verdict: the latest end among this account's live turns, or null when none is live.
// The Dock's admission rules: a current reading, a verified binding to this very subscription, a record that is not
// in the future, and a turn still inside its expiry (a finished turn holds for one two-second observer interval).
// It also follows the widget's freshness rule exactly (EngineDockContentProvider accountCurrent, D521): the row is
// authorised and fresh, and neither the row's expiresAt nor the account's freshUntil has passed; either of those
// ends the verdict at that time, so the cockpit clock clears the nozzle and lamp with the widget.
export function accountWorkingUntil(account:Pick<Account,'subscriptionRef'|'valueState'|'activity'|'freshUntil'>,now:number,row?:Pick<Row,'consent'|'state'|'expiresAt'>):number|null {
 if(!account.subscriptionRef||account.valueState!=='current')return null;
 if(row&&(row.state!=='fresh'||(row.consent!=='allowed'&&row.consent!=='implicit'&&row.consent!=='not_required')))return null;
 const cap=freshnessCap(account,row);
 if(!(now<cap))return null;
 let until:number|null=null;
 for(const a of account.activity??[]){
  if(!a.bindingVerified||a.subscriptionRef!==account.subscriptionRef)continue;
  const recorded=Date.parse(a.recordAt),expiry=Date.parse(a.expiresAt);
  if(!Number.isFinite(recorded)||!Number.isFinite(expiry)||recorded>now)continue;
  const end=Math.min(cap,a.phase==='finished'?Math.min(expiry,recorded+2000):expiry);
  if(end>now&&(until===null||end>until))until=end;
 }
 return until;
}

// b9-owner-80: a fader's session lamp follows the same verdict. For each working account with no bound running session
// row, the lamp goes to the fader of the model with that subscription's latest activity (its newest session row), or, when
// no such model has a fader linked to the account, to every fader linked to it. Returns fader id -> subscription refs.
export function workingLampFaders(data:WireCockpitData,now:number,faders:ReadonlyArray<{readonly id:string;readonly accounts:readonly string[]}>):Map<string,string[]> {
 const out=new Map<string,string[]>();
 const sessions=[...(data.details?.sessions??[]),...(data.details?.recentSessions??[])];
 for(const row of data.projection.rows)for(const account of row.accounts){
  const ref=account.subscriptionRef;
  if(!ref||accountWorkingUntil(account,now,row)===null)continue;
  // A running session lights its own lamp only when its model maps to a fader in the current publication; one with no
  // model ('unknown') or a model with no fader lights nothing, so it does not suppress the fallback (macrev2-1489-3).
  if((data.details?.sessions??[]).some(s=>s.state==='running'&&s.subscriptionRef===ref&&!!s.model&&s.model!=='unknown'&&faders.some(f=>f.id===s.model)))continue;
  // AUD-02: an unknown-model running session with a readable modelDisplay lights its own unlisted fader (publication-faders.ts), so the
  // fallback must not also light the published faders of that subscription.
  if((data.details?.sessions??[]).some(s=>s.state==='running'&&s.subscriptionRef===ref&&s.model==='unknown'&&!!s.modelDisplay&&faders.some(f=>f.id==='unlisted:'+s.modelDisplay)))continue;
  let model:string|null=null,latest=-Infinity;
  for(const s of sessions){
   if(s.subscriptionRef!==ref||!s.model||s.model==='unknown')continue;
   const at=Date.parse(s.lastObservedAt);
   if(Number.isFinite(at)&&at<=now+60_000&&at>latest){latest=at;model=s.model;}
  }
  const linked=faders.filter(f=>f.accounts.includes(ref));
  const targets=model&&linked.some(f=>f.id===model)?linked.filter(f=>f.id===model):linked;
  for(const f of targets)out.set(f.id,[...(out.get(f.id)??[]),ref]);
 }
 return out;
}

// macrevb-1542-1 (AUD-02): an unlisted fader suppresses the fallback only while it is in the rendered deck. `deck(lamps)` renders
// the deck for a lamp set and returns its fader ids; an unlisted fader the deck leaves out (pin order, scope, display limit)
// is dropped from the candidates and the fallback is recomputed. The same map comes back when nothing is dropped.
export function workingLampFadersForDeck(data:WireCockpitData,now:number,faders:ReadonlyArray<{readonly id:string;readonly accounts:readonly string[]}>,deck:(lamps:Map<string,string[]>)=>ReadonlyArray<string>):Map<string,string[]> {
 const first=workingLampFaders(data,now,faders);
 const shown=new Set(deck(first));
 const visible=faders.filter(f=>!f.id.startsWith('unlisted:')||shown.has(f.id));
 return visible.length===faders.length?first:workingLampFaders(data,now,visible);
}

/** The accounts the widget's verdict marks working at `now`: the cockpit re-renders when this changes with the clock. */
export function workingSignature(data:WireCockpitData,now:number):string {
 const refs:string[]=[];
 for(const row of data.projection.rows)for(const account of row.accounts)if(account.subscriptionRef&&accountWorkingUntil(account,now,row)!==null)refs.push(account.subscriptionRef);
 return refs.sort().join(',');
}

// A history session with no detail session row is running only on the history flag, for ten minutes after its last
// activity; at exactly ten minutes it no longer is. Where reads this verdict and the clock below wakes at its end.
const HISTORY_ACTIVITY_MS=10*60_000;
export function historyRunningUntil(session:Pick<WireCockpitUsageSession,'running'|'lastObservedAt'>,now:number):number|null {
 const last=Date.parse(session.lastObservedAt),until=last+HISTORY_ACTIVITY_MS;
 return session.running&&last<=now&&now<until?until:null;
}

export function nextSessionActivityDeadline(data:WireCockpitData,now:number):number {
 const until=workingDeadlines(data);
 let next=Infinity;
 for(const row of data.projection.rows)for(const account of row.accounts){
  const end=accountWorkingUntil(account,now,row);
  if(end!==null)next=Math.min(next,end);
 }
 for(const s of data.details?.sessions??[]){
  if(s.state!=='running')continue;
  const end=until.get(sessionKey(s));
  if(end!==undefined&&end>now)next=Math.min(next,end);
 }
 // The same match Where makes: a detail row for this session and subscription replaces the history flag.
 const detailed=new Map((data.details?.sessions??[]).map(s=>[s.sessionRef,s.subscriptionRef]));
 const usage=data.history?.usage;
 for(const range of [usage?.today,usage?.recent7d,usage?.recent30d])for(const s of range?.sessions??[]){
  if(detailed.get(s.sessionRef)===s.subscriptionRef)continue;
  next=Math.min(next,historyRunningUntil(s,now)??Infinity);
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
