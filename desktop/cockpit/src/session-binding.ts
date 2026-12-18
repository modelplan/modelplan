// SPDX-License-Identifier: MIT
import {provider, providers} from "./providers.js";
// Which subscription a reported session belongs to, and each subscription's identity colour and mark: one place, so
// the faders, the record strip, the MFD lists and the HUD agree (owner build 13: Codex sessions matched nothing).
// A producer-verified subscriptionRef wins, and when it names no member the session stays unbound. Without one, a session joins the single subscription of its tool when
// there is exactly one; with two or more of the same tool it stays unbound, because nothing says which account ran it.
import {brandColour,resolveColours,NEUTRAL} from './livery.js';
import type {WireCockpitData} from '../generated/wire.js';
import {cockpitMembers,establishedButUnreadable} from './members.js';

type Session=NonNullable<WireCockpitData['details']>['sessions'][number];
type Member=ReturnType<typeof cockpitMembers>[number];

// A session's harness (the producer's source) to the tool row that reads its quota.
export const sessionTool=(source:string)=>provider(source)?.id??null;
export const toolDevelopers:Readonly<Record<string,string>>=Object.fromEntries(providers.filter(p=>p.developer).map(p=>[p.id,p.developer]));
// Identity colour and allowlisted mark per vendor key (the engine bar's palette).
export const vendorPalette:Readonly<Record<string,{colour:string;logo:string}>>=Object.fromEntries(providers.filter(p=>p.vendor&&p.logo).map(p=>[p.vendor,p.logo] as const).map(([key,logo])=>[key,{colour:brandColour(key),logo}]));
export {NEUTRAL};
/** The members' identity colours for one view, in member order: brand colours, with the collision rule applied (COL-2.1-18). */
export const memberColours=(members:readonly {readonly key:string;readonly row:{readonly vendorKey:string|null}}[]):Map<string,string>=>{const colours=resolveColours(members.map(m=>m.row.vendorKey));return new Map(members.map((m,i)=>[m.key,colours[i]!]));};

/** The member a session belongs to, or null when that cannot be said. */
export function sessionMember(members:readonly Member[],session:Pick<Session,'source'|'subscriptionRef'>):Member|null {
 if(session.subscriptionRef)return members.find(m=>m.key===session.subscriptionRef)??null;
 const tool=sessionTool(session.source);if(!tool)return null;
 const same=members.filter(m=>m.row.id===tool);
 const only=same.length===1?same[0]!:null;
 return only&&!establishedButUnreadable(only.row,only.account)?only:null;
}
/** D391 (owner 2026-11-22): a subscription unticked in Settings has no subscription card, so its sessions never add
 * models to any cockpit model view (fader banks, model cards, the All scope) — this replaces the D123/D135 live-use
 * inclusion. A reference to a known hidden member is refused. An unbound or unknown reference may use the same-tool
 * fallback: two accounts of one ticked tool cannot be told apart, but that tool itself is ticked. */
export function sessionAdmittedBy(members:readonly Member[],session:Pick<Session,'source'|'subscriptionRef'>,allMembers:readonly Member[]=members):boolean {
 const bound=session.subscriptionRef?sessionMember(allMembers,session):null;
 return bound?members.some(m=>m.key===bound.key):members.some(m=>m.row.id===sessionTool(session.source));
}
/** Every session's member key (null when unbound), for one render. */
export function sessionMembers(data:WireCockpitData|null|undefined):Map<string,string|null> {
 const out=new Map<string,string|null>();if(!data?.details)return out;
 const members=cockpitMembers(data);
 for(const s of data.details.sessions)out.set(s.sessionRef,sessionMember(members,s)?.key??null);
 return out;
}
