// SPDX-License-Identifier: MIT
// One model order for the lever cards, the Models page and the HUD list (owner rulings C8 and D494, 2026-11-29): a model with a
// session running RIGHT NOW first; all others by 7-day total tokens descending, ties broken by ability (the model's ability at
// its ★ effort); anything else keeps its incoming order. A model only recorded days ago does not lead.
// The lever cards (publication-faders.ts) and the HUD list (hud-fleet.ts) call this; the Models page lists the HUD
// list's models (`listModels`) in that same order.
export interface UseKey {readonly live?:boolean;readonly tokens?:number|null;readonly ability?:number|null}
const num=(v:unknown):number|null=>typeof v==='number'&&Number.isFinite(v)?v:null;
export const compareByUse=(a:UseKey,b:UseKey):number=>Number(b.live===true)-Number(a.live===true)||(num(b.tokens)??0)-(num(a.tokens)??0)||(num(b.ability)??-Infinity)-(num(a.ability)??-Infinity);
/** A stable sort of `items` into the shared order; `read(item)` gives its tokens and ability. Returns a new array. */
export const orderModels=<T>(items:readonly T[],read:(item:T)=>UseKey):T[]=>items.map((item,i)=>({item,i,k:read(item)}))
 .sort((a,b)=>compareByUse(a.k,b.k)||a.i-b.i).map(x=>x.item);
/** The ability of a model's ★ effort from its effort rows [label, ability, ...]; null when unknown. */
export const starAbility=(rows:readonly (readonly unknown[])[]|null|undefined,rec:string):number|null=>num((rows??[]).find(r=>r[0]===rec)?.[1]);
/** b9-owner-103: the lever cards follow the selected period. Pinned models first (in pin order), then by `compareByUse` with the
 *  tokens of the SELECTED range (今天 / 7天 / 30天): a model running now leads, then most use first, a model with none in the period
 *  last. Equal keys keep their incoming order. CodexBar's menu order is the user's own order
 *  only (Sources/CodexBar/Settings/SettingsStore.swift orderedProviders()), which is our pins; it has no usage order. */
export const orderForPeriod=<T>(items:readonly T[],read:(item:T)=>UseKey&{readonly pin?:number|null}):T[]=>items.map((item,i)=>({item,i,k:read(item)}))
 .sort((a,b)=>(a.k.pin??Infinity)-(b.k.pin??Infinity)||compareByUse(a.k,b.k)||a.i-b.i).map(x=>x.item);
