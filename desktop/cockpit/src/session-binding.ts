// SPDX-License-Identifier: MIT
// Which subscription a reported session belongs to, and each subscription's identity colour and mark: one place, so
// the faders, the record strip, the MFD lists and the HUD agree (owner build 13: Codex sessions matched nothing).
// A producer-verified subscriptionRef wins, and when it names no member the session stays unbound. Without one, a session joins the single subscription of its tool when
// there is exactly one; with two or more of the same tool it stays unbound, because nothing says which account ran it.
import {brandColour,resolveColours,NEUTRAL} from './livery.js';
import {providerCatalogue} from '../generated/providers.js';
import type {WireCockpitData} from '../generated/wire.js';
import {cockpitMembers,unavailableZCodeMember} from './members.js';

type Session=NonNullable<WireCockpitData['details']>['sessions'][number];
type Member=ReturnType<typeof cockpitMembers>[number];

// A session's harness (the producer's source) to the tool row that reads its quota.
const sessionTools:ReadonlyMap<string,string>=new Map(providerCatalogue.providers.filter(p=>p.sessionDisplay).flatMap(p=>[p.id,...p.aliases].map(source=>[source,p.id])));
export const sessionTool=(source:string)=>sessionTools.get(source.toLowerCase())??null;
/** Whether the user has allowed reading this tool. `implicit` is a default-on read with no recorded grant; it may be read,
 *  but until the user allows it no Deck model key names its models (#2856). */
export const readGranted=(row:{readonly consent:string;readonly state:string}):boolean=>row.state!=='needs_consent'&&(row.consent==='allowed'||row.consent==='not_required'||row.consent==='retired');
/** The same for a history source. One whose tool has no row was never allowed either. */
export const sourceReadGranted=(data:WireCockpitData,source:string):boolean=>{const tool=sessionTool(source)??source;return data.projection.rows.some(row=>row.id===tool&&readGranted(row));};
// A subscription's tool to the developer of the models it runs (the CLI's eligibleCockpitVendors).
export const toolDevelopers:Readonly<Record<string,string>>=Object.fromEntries(providerCatalogue.providers.flatMap(p=>p.defaultMakers.map(maker=>[p.id,maker])));
// Identity colour and allowlisted mark per vendor key (the engine bar's palette).
export const vendorPalette:Readonly<Record<string,{colour:string;logo:string}>>=Object.fromEntries(providerCatalogue.providers.filter(p=>p.brandKey&&p.logoKey).map(p=>[p.brandKey,{colour:brandColour(p.brandKey),logo:p.logoKey}]));
export {NEUTRAL};
/** The members' identity colours for one view, in member order: brand colours, with the collision rule applied (COL-2.1-18). */
export const memberColours=(members:readonly {readonly key:string;readonly row:{readonly vendorKey:string|null}}[]):Map<string,string>=>{const colours=resolveColours(members.map(m=>m.row.vendorKey));return new Map(members.map((m,i)=>[m.key,colours[i]!]));};

/** The member a session belongs to, or null when that cannot be said. */
export function sessionMember(members:readonly Member[],session:Pick<Session,'source'|'subscriptionRef'>):Member|null {
 if(session.subscriptionRef)return members.find(m=>m.key===session.subscriptionRef)??null;
 const tool=sessionTool(session.source);if(!tool)return null;
 const same=members.filter(m=>m.row.id===tool);
 const only=same.length===1?same[0]!:null;
 return only&&!unavailableZCodeMember(only.row,only.account)?only:null;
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
