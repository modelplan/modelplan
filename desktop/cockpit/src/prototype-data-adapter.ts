// SPDX-License-Identifier: MIT
// Preserve the producer's nulls, empty lists and zero values; join only the
// verified subscription references already admitted by the wire projection.
import type {WireAccount,WireWindow,WireCockpitData,WireCockpitDetails} from '../generated/wire.js';
import {walletCny,walletUsd} from '../generated/catalogue.js';
export interface PrototypeEngineSupplement {
 readonly todayTokens:number|null; readonly todayAverageGenerationTps:number|null;
 readonly resetCards:WireCockpitDetails['subscriptions'][number]['resetCounts']|null;
 readonly reserveCredits:WireAccount['credits'];
}
type ResetCounts=NonNullable<PrototypeEngineSupplement['resetCards']>;
// The Deck and Reserve row share the same admission rule for an unbound saved login.
function unboundResetCards(account:WireAccount):WireAccount['resetCards']|null {
 const f=account.resetCards;
 if(account.subscriptionRef!==null||!f||!f.sources.length||!f.sources.every(x=>(x.source==='zcode-account'||x.source==='claude-account') && x.source===f.sources[0]!.source)||(f.state!=='complete'&&f.state!=='partial')||f.count===null||!(f.count>0))return null;
 return f;
}
function subscriptionDetail(account:WireAccount,data?:WireCockpitData){
 const ref=account.subscriptionRef;
 if(ref===null||!data?.subscriptions.some(s=>s.subscriptionRef===ref))return null;
 const matches=data.details?.subscriptions.filter(s=>s.subscriptionRef===ref)??[];
 return matches.length===1?matches[0]!:null;
}
export function deckResetCards(account:WireAccount,data?:WireCockpitData){
 return account.subscriptionRef===null?unboundResetCards(account):subscriptionDetail(account,data)?.resetCards??null;
}
export function accountResetCounts(account:WireAccount):ResetCounts|null {
 const f=unboundResetCards(account);
 if(!f||f.count===null)return null;
 const byExpiry=new Map<string|null,number>();
 for(const item of f.items??[])byExpiry.set(item.expiresAt,(byExpiry.get(item.expiresAt)??0)+1);
 const listed=[...byExpiry.values()].reduce((n,v)=>n+v,0);
 const out:{kind:string;count:number|null;expiresAt:string|null}[]=[...byExpiry].map(([expiresAt,count])=>({kind:'reset',count,expiresAt}));
 if(f.count>listed)out.push({kind:'reset',count:f.count-listed,expiresAt:out.length?null:f.earliestExpiresAt??null});
 return out;
}
export function prototypeEngineSupplement(account:WireAccount,data?:WireCockpitData):PrototypeEngineSupplement {
 const ref=account.subscriptionRef;
 const detail=subscriptionDetail(account,data);
 // Multiple sources cannot be averaged without their underlying denominators.
 const eligible=detail?.today.filter(t=>t.bindingBasis==='source-wide-current-binding'&&t.observedOutputTokens>=0&&(t.generationTps===null||t.generationTps>=0))??[];
 const today=eligible.length===1&&detail?.today.length===1?eligible[0]:null;
 const wireCredits=detail?.credits;
 return {todayTokens:today?.observedTotalTokens??today?.observedOutputTokens??null,todayAverageGenerationTps:today?.generationTps??null,resetCards:detail?detail.resetCounts:ref===null?accountResetCounts(account):null,
  reserveCredits:wireCredits?{balance:wireCredits.balance,unit:'credits'}:detail?null:account.credits};
}
export const cockpitDetails=(data:WireCockpitData)=>data.details;
// Settings "Project names" off: labels and session titles are dropped before any surface or accessibility text sees
// them (macrevb-1303-3: with project names off, no project or session name reaches the DOM). References, kinds,
// counts and tokens stay, so the rows still group and rank.
export function withoutProjectNames(data:WireCockpitData):WireCockpitData {
 // A project whose name the page hides is still a project: its state becomes hidden, a session with none stays none.
 const unname=<T extends {projectLabel:string|null;projectState?:'named'|'unnamed'|'hidden'|'none';title?:string|null}>(s:T):T=>{
  const {title:_title,...rest}=s;const out={...rest,projectLabel:null,...(s.projectLabel!==null&&s.projectState&&s.projectState!=='none'?{projectState:'hidden' as const}:{})} as T;
  return 'title' in s&&s.title===null?{...out,title:null}:out;};
 const details=data.details?{...data.details,sessions:data.details.sessions.map(unname),
  ...(data.details.recentSessions?{recentSessions:data.details.recentSessions.map(unname)}:{})}:data.details;
 const hide=<T extends {label:string|null}>(rows:readonly T[])=>rows.map(p=>p.label===null?p:{...p,label:null});
 const usageWindow=(w:NonNullable<NonNullable<WireCockpitData['history']>['usage']>['today'])=>({...w,projects:hide(w.projects),
  sessions:w.sessions.map(x=>({...x,title:null,projectLabel:null,projectState:x.projectState==='none'?x.projectState:'hidden' as const}))});
 // namesHidden tells the page a missing project name is withheld, not unknown (it reads 项目名已隐藏, not 未命名项目).
 const usage=data.history?.usage?{...data.history.usage,namesHidden:true,today:usageWindow(data.history.usage.today),recent7d:usageWindow(data.history.usage.recent7d),recent30d:usageWindow(data.history.usage.recent30d)}:undefined;
 const history=data.history?{...data.history,projects:{recent7d:hide(data.history.projects.recent7d),recent30d:hide(data.history.projects.recent30d)},...(usage?{usage}:{})}:data.history;
 return {...data,details,history};
}

// A producer-current observation ceases to be current at its deadline, even
// when the containing account and other windows are still current.
export function currentWindow(account:WireAccount,window:WireWindow,now:number):boolean {
 return account.valueState==='current' && window.current && window.remainingPercent!==null && window.validUntil!==null && Date.parse(window.validUntil)>now && beforeDisplayDeadline(window,now);
}
// Q1 (windowDeadlinesV1): past the engine's display deadline a value is gone, whatever the account state says; an older
// engine sends no deadline and nothing changes. The page never extends or recomputes it.
export function beforeDisplayDeadline(window:WireWindow,now:number):boolean {
 return !window.displayUntil || !(Date.parse(window.displayUntil)<=now);
}
// Q1: the wallet carries its own engine deadline, independent of the windows and of nextChangeAt. Past it the wallet is gone
// (no credits at all), so every consumer of the recomputed row sees one rule. No deadline (older engine) changes nothing.
export function withoutExpiredCredits(account:WireAccount,now:number):WireAccount {
 const until=account.credits?.displayUntil;
 if(!account.credits||!until||!(Date.parse(until)<=now))return account;
 const {credits:_credits,...rest}=account;return rest as WireAccount;
}
// Minutes until the engine's forecast run-out. Only a current window qualifies, and a forecast that has
// passed or no longer falls before a known reset is not shown. WP-03: the engine also forecasts a window whose reset time
// is unknown (from the burn rate); `unknownReset` admits that one (the alert model, ALR-51), with no reset to beat.
export function runOutMinutes(data:WireCockpitData|null|undefined,rowId:string,account:WireAccount,window:WireWindow,now:number,unknownReset=false):number|null {
 const ref=account.subscriptionRef,f=ref?data?.details?.forecasts?.find(x=>x.source===rowId&&x.subscriptionRef===ref&&x.windowId===window.id):undefined;
 if(!f?.runsOutAt||(!window.resetsAt&&!unknownReset)||!currentWindow(account,window,now))return null;
 const at=Date.parse(f.runsOutAt),reset=window.resetsAt?Date.parse(window.resetsAt):Infinity;
 return at>now&&at<reset?(at-now)/60000:null;
}
// The engine's own verdict on a current window (WireCockpitForecast.pace). on_track, surplus and full mean it lasts to its reset.
export function forecastPace(data:WireCockpitData|null|undefined,rowId:string,account:WireAccount,window:WireWindow,now:number):'tight'|'on_track'|'surplus'|'exhausted'|'full'|null {
 const ref=account.subscriptionRef,f=ref?data?.details?.forecasts?.find(x=>x.source===rowId&&x.subscriptionRef===ref&&x.windowId===window.id):undefined;
 return f&&currentWindow(account,window,now)?f.pace:null;
}
// D507 step 3 / Pulse b22fcc3: the engine calls a current window "full" when its limit may run over; at 100% it is not used up.
export function windowIsFull(data:WireCockpitData|null|undefined,rowId:string,account:WireAccount,window:WireWindow,now:number):boolean {
 // AUD-07: the window's own fact serves an unbound reading (Copilot), which has no subscription ref for a forecast to key on.
 if(window.full===true)return currentWindow(account,window,now);
 const ref=account.subscriptionRef,f=ref?data?.details?.forecasts?.find(x=>x.source===rowId&&x.subscriptionRef===ref&&x.windowId===window.id):undefined;
 return f?.pace==='full'&&currentWindow(account,window,now);
}
// The window as both desktop window adapters (the deck's subscription list and the engine table) show it. `full` is the
// engine's fact that the limit may run over (AUD-07): the Subscription page must not call a full window used up.
export function deckWindow(data:WireCockpitData|null|undefined,rowId:string,account:WireAccount,w:WireWindow,now:number,locale:'en'|'zh-CN',kind:string){
 const shown=displayWindow(account,w,now),reset=w.resetsAt&&Number.isFinite(Date.parse(w.resetsAt))?Date.parse(w.resetsAt):null;
 return {kind,label:locale==='en'?w.label.en:w.label.zh,remaining:shown?w.remainingPercent:null,resetIn:shown&&reset!==null&&reset>=now?(reset-now)/60000:null,resetAt:shown?reset:null,durationMinutes:typeof w.durationSeconds==='number'&&w.durationSeconds>0?w.durationSeconds/60:null,...runOutFields(runOutMinutes(data,rowId,account,w,now)),full:windowIsFull(data,rowId,account,w,now),elapsed:null};
}
/** The prototype's fields: a negative trend marks the window whose run-out the account's forecast names. */
export const runOutFields=(minutes:number|null)=>({trend:minutes===null?null:-1,runOutMin:minutes});
export const forecastOf=(windows:readonly {trend:number|null;runOutMin:number|null}[])=>{const w=windows.find(x=>x.trend!==null&&x.trend<0);return w?{runOutMin:w.runOutMin}:null;};
export function displayWindow(account:WireAccount,window:WireWindow,now:number):boolean {
 return account.valueState==='retained' && beforeDisplayDeadline(window,now) || currentWindow(account,window,now);
}

// A window limited to named models or a named pool is a 专项 / scoped extra:
// listed under its subscription, never chosen as the plan-wide tightest window.
export function scopedWindow(window:Pick<WireWindow,'modelScope'|'poolKey'>):boolean {
 return (window.modelScope?.models?.length??0)>0 || window.poolKey!=='main';
}

// D544: a pay-as-you-go API account (DeepSeek): no quota window or reset (wording in api-account-text.ts).
export function isAPIAccount(account:WireAccount):boolean { return account.kind==='api'; }

// G3-109: a money balance in its reported ISO 4217 currency ("$12.34"); a money balance without a valid code is a
// plain two-decimal number. Null for anything that is not a finite money balance.
/** `short` is for a narrow column: without the cents, or compact. Both round toward zero, never up. */
export function moneyText(credits:WireAccount['credits'],locale:'en'|'zh-CN',short?:'whole'|'compact'):string|null {
 const balance=credits?.balance;if(!credits||credits.unit!=='money'||typeof balance!=='number'||!Number.isFinite(balance))return null;
 // Match rows.Money for full balances when the engine supplies only the credits.
 if(!short){
  const code=credits.currency;
  const amount=new Intl.NumberFormat('en',{useGrouping:false,minimumFractionDigits:2,maximumFractionDigits:2}).format(balance);
  if(code==='USD')return walletUsd(locale,{amount});
  if(code==='CNY')return walletCny(locale,{amount});
  return (code&&/^[A-Z]{3}$/.test(code)?code+' ':'')+amount;
 }
 const value=short==='whole'?Math.trunc(balance):balance;
 const shape:Intl.NumberFormatOptions&{roundingMode?:'trunc'}=short==='compact'?{notation:'compact',minimumFractionDigits:0,maximumFractionDigits:1,roundingMode:'trunc'}:
  {minimumFractionDigits:0,maximumFractionDigits:0};
 if(credits.currency&&/^[A-Z]{3}$/.test(credits.currency)){try{return new Intl.NumberFormat(locale,{style:'currency',currency:credits.currency,...shape}).format(value);}catch{/* an unknown code falls through */}}
 return new Intl.NumberFormat(locale,shape).format(value);
}
