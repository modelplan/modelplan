// SPDX-License-Identifier: MIT
import type { WireCockpitData,WireRow,WireAccount } from '../generated/wire.js';

// Verified refs identify one subscription. Fallback identities are session-only:
// a shared row/route is numbered in the CLI's emitted account order.
//
// Build 14c (owner): the cockpit shows exactly the subscriptions the widget shows. The Dock reads only rows whose
// surfaces include "dock" (native DockContentProvider dockRows -> EngineAccountMemberCatalogue); the producer decides
// membership even when a reading is unavailable (cli/internal/rows/build.go). Rows without this surface get no tab, column,
// HUD row or caution. Fallback keys are numbered over the same rows as the native catalogue.
export const dockRows=(data:WireCockpitData):readonly WireRow[]=>data.projection.rows.filter(row=>row.surfaces.includes('dock'));
/** The engine's placeholder (D943): a subscription of any tool that was read before on this Mac and needs the user now. The
 *  engine decides that by the cause; this page only recognises it. It carries no numbers, the verdict "failed", a failure code, and the last verified subscriptionRef when one is known
 *  (b8-owner-61; Pulse AppSettings+Accounts.shownAccounts keeps an enabled account's slot). */
export function unavailableMember(account:WireAccount):boolean{
 return account.route==='unknown'&&account.valueState==='none'&&(account.quotaDisplay?.[0]?.state??'failed')==='failed';
}
// D244 (owner 2026-11-13): one saved order for the widget, the cockpit and Settings (Settings › Subscriptions).
// Members the saved order names come first, in that order; the rest keep the emitted order after them — the same
// rule as the native DockSubscriptionPreferences.orderedIDs. A refresh never re-sorts: every paint reads this order.
let savedOrder:readonly string[]=[];
// The host's hidden entries: member keys hidden in Settings or with the Subscriptions window's Hide, and the tool id of
// an entry that window can only name by its tool (no account, or accounts sharing one unverified route).
let hiddenMembers:ReadonlySet<string>=new Set();
export function memberOrder():readonly string[]{return savedOrder;}
/** Replaces the saved order; returns whether it changed. */
export function setMemberOrder(order:readonly string[]):boolean{
 const seen=new Set<string>(),next=order.filter(key=>!seen.has(key)&&!!seen.add(key));
 if(next.length===savedOrder.length&&next.every((key,i)=>key===savedOrder[i]))return false;
 savedOrder=next;return true;
}
/** Visibility is a display preference; it never removes sessions from the wire payload. */
export function setHiddenMembers(ids:readonly string[]):boolean {
 const next=new Set(ids),changed=next.size!==hiddenMembers.size||[...next].some(id=>!hiddenMembers.has(id));
 hiddenMembers=next;return changed;
}
/** Whether the host hides this account. A tool id hides only that tool's numbered fallback accounts. */
export function isHiddenMember({key,row}:{key:string;row:WireRow}):boolean {
 return hiddenMembers.has(key)||(/#\d+$/.test(key)&&hiddenMembers.has(row.id));
}
/** An entry without an account is named by its tool id alone. */
export function isHiddenTool(id:string):boolean { return hiddenMembers.has(id); }
// D474 decision 3 (C13, C45): a subscription gets a column only after its first good reading on this Mac. The host keeps
// that memory (seen-subscriptions.json, #1289) and sends `seen {ids}`; until a host has sent it (older app, tests) every
// member shows as before. With it, a member shows when its key is in the set or the engine proves a reading. A member
// that was never read lives in Settings and the grey line only.
let seenSubscriptions:ReadonlySet<string>|null=null;
/** Replaces the host's seen set (null: no host memory, today's rule); returns whether it changed. */
export function setSeenSubscriptions(ids:readonly string[]|null):boolean{
 const next=ids===null?null:new Set(ids),prev=seenSubscriptions;
 const changed=next===null||prev===null?next!==prev:next.size!==prev.size||[...next].some(id=>!prev.has(id));
 seenSubscriptions=next;return changed;
}
/** macrevb-1290-6: a privacy clear drops the host's seen set (and everything derived from it: the columns and the grey
 *  lines are recomputed from it on the next paint). A page whose host negotiated `seen` keeps the never-read rule with an
 *  empty set until fresh seen state arrives; a page that never got one keeps today's rule. */
export function forgetSeenSubscriptions():boolean{return seenSubscriptions!==null&&seenSubscriptions.size>0?setSeenSubscriptions([]):false;}
const goodReading=(account:WireAccount)=>account.valueState==='current'||account.valueState==='retained';
/** D943: a failed read left no value and the engine kept no place: it is in Settings only, also beside another account of its tool. */
const withoutPlace=(account:WireAccount)=>account.valueState==='none'&&!!account.lastFailure&&account.lastFailure.code!=='ok'&&!unavailableMember(account);
/** Whether decision 3 lets this member have a column (and a ring); always true without a host seen set. b8-owner-61: the
 *  engine's established placeholder was read on this Mac by proof (its membership), so it keeps its column even when its
 *  key was never in the host's set (without a verified ref its key is a session fallback). The native
 *  widget applies the same rule (EngineDockContentProvider). */
export function seenMember({key,account}:{key:string;row:WireRow;account:WireAccount}):boolean {
  // The first Go verdict describes the snapshot, including a reading already withdrawn at rebuild.
  const expiredReading = account.quotaDisplay?.[0]?.availabilityNotice?.showWithAvailable === true;
  if (withoutPlace(account)) return false;
  return seenSubscriptions === null || seenSubscriptions.has(key) || goodReading(account) ||
    expiredReading || unavailableMember(account);
}
/** Members kept out by decision 3 (never read on this Mac): the alert list still gives them their grey line. */
export function unseenMembers(data:WireCockpitData):{key:string;row:WireRow;account:WireAccount;unstable:boolean}[]{
 return emittedMembers(data).filter(m=>!isHiddenMember(m)&&!seenMember(m));
}
export function hasHiddenMembers(data:WireCockpitData):boolean {
 return emittedMembers(data).some(isHiddenMember);
}
/** ADR 0002, one rule for every surface. 'all': at least one connected entry is hidden and none is visible. 'some': one is
 *  hidden and another is visible. Connected entries are those Subscriptions lists: each account of each row (read or not,
 *  with a column or not), each row that has no account, and each detected tool that has no row. */
export function hiddenState(data:WireCockpitData,detected:readonly {id:string;detected:boolean}[]):'all'|'some'|undefined {
  const rows=data.projection.rows;
  const hidden=[...emittedMembers(data,rows).map(isHiddenMember),...rows.filter(row=>!row.accounts.length).map(row=>isHiddenTool(row.id)),
    ...detected.filter(tool=>tool.detected&&!rows.some(row=>row.id===tool.id)).map(tool=>isHiddenTool(tool.id))];
  if(!hidden.includes(true))return undefined;
  return hidden.includes(false)?'some':'all';
}
/** An account or consent connects a tool. For quota, consent alone requires a quota reader. */
export const hasConnected=(data:WireCockpitData,scope:'all'|'quota'='all'):boolean=>data.projection.rows.some(row=>
  row.accounts.length>0||row.consent==='allowed'&&(scope==='all'||row.reason.code!=='no_reader'));
/** Whether these are exactly the members hidden here: what Go's "all" scope left out is what this page leaves out (AUD-05). */
export function hidesExactly(data:WireCockpitData,refs:readonly string[]):boolean {
 return refs.every(ref=>hiddenMembers.has(ref))&&emittedMembers(data).every(member=>!isHiddenMember(member)||refs.includes(member.key));
}
export function cockpitMembers(data:WireCockpitData,includeHidden=false):{key:string;row:WireRow;account:WireAccount;unstable:boolean}[] {
 const members=emittedMembers(data).filter(m=>(includeHidden||!isHiddenMember(m))&&seenMember(m));if(!savedOrder.length)return members;
 const rank=new Map(savedOrder.map((key,i)=>[key,i] as const));
 return members.map((member,i)=>({member,i,r:rank.get(member.key)??savedOrder.length})).sort((a,b)=>a.r-b.r||a.i-b.i).map(x=>x.member);
}
/** Every subscription in the delivery, also one hidden here, never read or without a column: what "all subscriptions" covers (#3775). */
export function deliveredMembers(data:WireCockpitData){return emittedMembers(data,data.projection?.rows??[]);}
function emittedMembers(data:WireCockpitData,rows=dockRows(data)):{key:string;row:WireRow;account:WireAccount;unstable:boolean}[] {
  const verified=new Set(data.subscriptions.map(s=>s.subscriptionRef));
  const fallbackCounts=new Map<string,number>();
  for(const row of rows)for(const account of row.accounts){
    if(account.subscriptionRef&&verified.has(account.subscriptionRef))continue;
    const base=`${row.id}#${account.route}`;fallbackCounts.set(base,(fallbackCounts.get(base)??0)+1);
  }
  const positions=new Map<string,number>(),seenVerified=new Set<string>();
  const members:{key:string;row:WireRow;account:WireAccount;unstable:boolean}[]=[];
  for(const row of rows)for(const account of row.accounts){
    const ref=account.subscriptionRef;
    if(ref&&verified.has(ref)){
      if(!seenVerified.has(ref)){seenVerified.add(ref);members.push({key:ref,row,account,unstable:false});}
      continue;
    }
    const base=`${row.id}#${account.route}`,position=(positions.get(base)??0)+1;
    positions.set(base,position);
    const collision=(fallbackCounts.get(base)??0)>1;
    // A row/route key is never proof of account identity, even for one member.
    members.push({key:collision?`${base}#${position}`:base,row,account,unstable:true});
  }
  return members;
}
