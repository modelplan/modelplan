// SPDX-License-Identifier: MIT
// Copyright (c) 2026 ModelPlan.
// The live porthole's scene (owner D644, design porthole-3d-1208 sections 3.1-3.3): the selected subscription's scored models
// on the Model Map's ability/cost/time grid, each flying its own maker rocket. Pure: no DOM, public data only. The native
// porthole layer draws what this returns; the page lays the name chips out from the points native projects back.
// Rules ported from the website's Model Map (private src/launch-field/launchField.js retarget()/X/Y/Z, src/launch-field/
// abilityScale.ts fieldBand on display scale 0.3, src/home/rocketShape.ts shapeForModel/starshipPick/makerBestShapes) so a
// model sits at the same relative place and flies the same rocket in the porthole and on the Model Map.
import type {WireCockpitData} from '../../../generated/wire.js';
import type {PublishedModel,PublishedEffort} from '../../field-model.js';
import {rocketColour} from '../../livery.js';
import {scopeReach} from '../../hud-fleet.js';

/** One subscription shows all its scored models up to this many; more go into "+n ⤢" (design 3.2). */
export const PORTHOLE_ONE_LIMIT=8;
/** "All" shows the top five scored models across every subscription (design 3.2, owner b10-owner-162). */
export const PORTHOLE_ALL_LIMIT=5;
export type Vehicle='falcon9'|'falconHeavy'|'newGlenn'|'vulcan'|'cz2f'|'cz5'|'cz3b'|'heavy';
export const VEHICLES:readonly Vehicle[]=['falcon9','falconHeavy','newGlenn','vulcan','cz2f','cz5','cz3b','heavy'];

// rocketShape.ts: which fleet a maker flies. xAI flies only SpaceX vehicles.
const NATION:Readonly<Record<string,'us'|'cn'>>={openai:'us',anthropic:'us',xai:'us',google:'us',meta:'us',zhipuai:'cn',kimi:'cn',minimax:'cn',alibaba:'cn',deepseek:'cn',xiaomi:'cn',tencent:'cn',volcengine:'cn'};
const FLEET={us:['falcon9','newGlenn','falconHeavy','vulcan'],cn:['cz2f','cz5','cz3b']} as const;
const SPACEX_ONLY=new Set(['xai']);
export const rocketHash=(text:string):number=>{let h=2166136261;for(let i=0;i<text.length;i++)h=Math.imul(h^text.charCodeAt(i),16777619);return h>>>0;};
const shapeFor=(dev:string,n:number):Vehicle=>{if(SPACEX_ONLY.has(dev))return 'falcon9';const fleet=FLEET[NATION[dev]==='cn'?'cn':'us'];return fleet[(rocketHash(dev)+n)%fleet.length]!;};
/** The vehicle a model flies on the Model Map when it is not the Starship or its maker's Falcon Heavy. */
export const shapeForModel=(dev:string,id:string):Vehicle=>shapeFor(dev,rocketHash(id));
/** The one model that flies the Starship: a SpaceX-only maker's best model when it ranks in the top 3, else the strongest. */
export function starshipPick<T>(list:readonly T[],ability:(m:T)=>number,dev:(m:T)=>string):T|undefined {
 const ranked=[...list].sort((a,b)=>ability(b)-ability(a));
 return ranked.slice(0,3).find(m=>SPACEX_ONLY.has(dev(m)))??ranked[0];
}

/** D640 (amends D515): the effort that places a model: its ★ effort, else its highest-ability effort; it needs both an
 *  ability and a cost (our score), else the model is unscored. Same rule as the website's effortFor. */
export function sceneEffort(m:PublishedModel):PublishedEffort|null {
 const placed=m.efforts.filter(e=>e.ability!=null&&e.cost!=null&&e.cost>0);
 const star=placed.find(e=>e.star||e.effort===m.recommended);
 if(star)return star;
 let best:PublishedEffort|null=null;for(const e of placed)if(!best||e.ability!>best.ability!)best=e;
 return best;
}
/** A model's vehicle across the whole publication, as the website's default Model Map flies it (design 7.2, owner 12-08:
 *  "默认和网站都一样"): one Starship for the strongest scored model (xAI first when in the top 3), xAI's best model on Falcon
 *  Heavy, everyone else on their maker's hashed vehicle. The porthole never re-picks per scene, so a model looks the same
 *  in the porthole and on the Model Map. */
export function vehicleTable(published:readonly PublishedModel[]):Map<string,Vehicle> {
 const scored=published.flatMap(m=>{const e=sceneEffort(m);return e?[{id:m.id,dev:m.developerId,ability:e.ability!}]:[];});
 const out=new Map<string,Vehicle>();
 const best=new Map<string,{id:string;ability:number}>();
 for(const m of scored)if(SPACEX_ONLY.has(m.dev)){const b=best.get(m.dev);if(!b||m.ability>b.ability)best.set(m.dev,{id:m.id,ability:m.ability});}
 for(const m of scored)out.set(m.id,shapeForModel(m.dev,m.id));
 for(const b of best.values())out.set(b.id,'falconHeavy');
 const top=starshipPick(scored,m=>m.ability,m=>m.dev);if(top)out.set(top.id,'heavy');
 return out;
}

// launchField.js: the field's frame in scene units (wide layout) and the display-0.3 altitude band (abilityScale.ts).
export const FIELD={YT:15,LIFT:4,X0:-9,X1:9,ZF:3.2,ZB:-8.5,ZU:2.3} as const;
export const BAND={below:4,above:3,minSpan:14,default:[44,60] as const};
const STOPS:readonly {at:number;body:string|null}[]=[{at:40,body:null},{at:50,body:'moon'},{at:60,body:'mars'},{at:70,body:'jupiter'},{at:80,body:'saturn'},{at:90,body:null},{at:100,body:null}];
export function fieldBand(abilities:readonly number[]):{min:number;max:number} {
 if(!abilities.length)return {min:BAND.default[0],max:BAND.default[1]};
 const min=Math.floor(Math.min(...abilities))-BAND.below;
 return {min,max:Math.max(Math.ceil(Math.max(...abilities))+BAND.above,min+BAND.minSpan)};
}
/** Scene coordinates of a placed effort, as the Model Map computes them for the same visible fleet. */
export function fieldPlacer(efforts:readonly {ability:number;cost:number;time:number|null}[]) {
 const band=fieldBand(efforts.map(e=>e.ability));
 let lc0=-1.3,lc1=.5,tmax=1;
 if(efforts.length){
  const cs=efforts.map(e=>e.cost);lc0=Math.log10(Math.min(...cs))-.22;lc1=Math.log10(Math.max(...cs))+.22;
  if(lc1-lc0<1){const c=(lc0+lc1)/2;lc0=c-.5;lc1=c+.5;}
  tmax=Math.max(.6,...efforts.map(e=>e.time??0))*1.15;
 }
 const {YT,LIFT,X0,X1,ZB,ZU}=FIELD;
 return {band,
  x:(c:number)=>X0+.8+((Math.log10(c)-lc0)/(lc1-lc0))*(X1-X0-1.6),
  y:(a:number)=>Math.max(1.4,((a-band.min)/(band.max-band.min))*YT+LIFT),
  z:(t:number|null)=>t==null?ZU:1.2-(t/tmax)*(1.2-ZB-.6)};
}

export interface SceneRocket {readonly id:string;readonly name:string;readonly dev:string;readonly vehicle:Vehicle;readonly effort:string;readonly star:boolean;
 readonly ability:number;readonly cost:number;readonly time:number|null;
 /** The model's row number in the HUD list, the one the name chip shows; null when the HUD does not list it (off the frontier). */
 readonly rank:number|null;readonly colour:string;readonly x:number;readonly y:number;readonly z:number;
 /** Flame flicker period, seconds (D39/D-H: 0.43 + (i mod 4) x 0.07). */
 readonly period:number}
export interface PortholeScene {readonly scope:string;readonly rockets:readonly SceneRocket[];
 /** Scored models of the selection left out by the cap ("+n ⤢"). */readonly more:number;
 /** Models of the selection without our score (D637 line); 0 hides the line. */readonly unscored:number;
 readonly band:{readonly min:number;readonly max:number};readonly orbits:readonly {readonly at:number;readonly y:number;readonly body:string|null}[];
 /** Rocket height in points at 1x (design 3.1: fewer rockets fly bigger). */readonly rocketPt:number}
export interface SceneSource {readonly published:readonly PublishedModel[];
 /** Published ids the selection reaches (plan lists, reported models, developer match, this week's sessions). */readonly reached:readonly string[];
 /** Models this week's sessions used that the publication does not list: unscored by definition. */readonly unpublished:readonly string[];
 /** The HUD list's ids, in its order. */readonly hud:readonly string[];readonly scope:string}

/** Separate rockets that would stand on one another from the home view, sideways only and never across their cost order
 *  (the Model Map's separateRockets, simplified to the porthole's fixed view). */
function separate(xs:number[],gap=1.3):number[] {
 const order=xs.map((x,i)=>({x,i})).sort((a,b)=>a.x-b.x||a.i-b.i),out=[...xs];
 const mean=xs.reduce((s,x)=>s+x,0)/(xs.length||1);
 for(let k=1;k<order.length;k++)if(order[k]!.x-order[k-1]!.x<gap)order[k]!.x=order[k-1]!.x+gap;
 const shift=mean-order.reduce((s,o)=>s+o.x,0)/(order.length||1),lo=FIELD.X0+.4,hi=FIELD.X1-.4;
 for(const o of order)out[o.i]=Math.min(hi,Math.max(lo,o.x+shift));
 return out;
}

export function portholeScene(src:SceneSource):PortholeScene {
 const byId=new Map(src.published.map(m=>[m.id,m])),vehicles=vehicleTable(src.published),hudRank=new Map(src.hud.map((id,i)=>[id,i+1]));
 const ids=[...new Set(src.reached)];
 const scored=ids.flatMap(id=>{const m=byId.get(id),e=m?sceneEffort(m):null;return m&&e?[{m,e}]:[];})
  .sort((a,b)=>b.e.ability!-a.e.ability!||a.m.id.localeCompare(b.m.id));
 const unscored=ids.filter(id=>{const m=byId.get(id);return !m||!sceneEffort(m);}).length+new Set(src.unpublished.filter(id=>!byId.has(id))).size;
 const limit=src.scope==='all'?PORTHOLE_ALL_LIMIT:PORTHOLE_ONE_LIMIT,shown=scored.slice(0,limit);
 const place=fieldPlacer(shown.map(s=>({ability:s.e.ability!,cost:s.e.cost!,time:s.e.time??null})));
 const xs=separate(shown.map(s=>place.x(s.e.cost!)));
 // Chip order: the HUD's rows first in its order, then the rest by score (they have no row number).
 const rockets=shown.map((s,i):SceneRocket=>({id:s.m.id,name:s.m.name,dev:s.m.developerId,vehicle:vehicles.get(s.m.id)??shapeForModel(s.m.developerId,s.m.id),
  effort:s.e.label||s.e.effort,star:s.e.star===true||s.e.effort===s.m.recommended,ability:s.e.ability!,cost:s.e.cost!,time:s.e.time??null,
  rank:hudRank.get(s.m.id)??null,colour:rocketColour(s.m.developerId),x:xs[i]!,y:place.y(s.e.ability!),z:place.z(s.e.time??null),period:.43+(i%4)*.07}));
 const inBand=STOPS.filter(s=>s.at>=place.band.min&&s.at<=place.band.max).slice(-2);
 const n=rockets.length;
 return {scope:src.scope,rockets,more:scored.length-shown.length,unscored,band:place.band,
  orbits:inBand.map(s=>({at:s.at,y:place.y(s.at),body:s.body})),rocketPt:n<=4?40:n<=6?36:32};
}

/** The scene's source from the cockpit data: the same reach as the HUD list, and its rows for the chip numbers. */
export function sceneSource(data:WireCockpitData|null|undefined,scope:string,hud:readonly string[],now=Date.now()):SceneSource {
 const reach=scopeReach(data,scope,now);
 if(!reach)return {published:data?.details?.publishedModels??[],reached:[],unpublished:[],hud,scope};
 const published=reach.published as readonly PublishedModel[],known=new Set(published.map(m=>m.id));
 return {published,reached:published.filter(m=>reach.usable(m.id)||reach.latest.has(m.id)).map(m=>m.id),
  unpublished:[...reach.latest.keys()].filter(id=>!known.has(id)),hud,scope};
}
