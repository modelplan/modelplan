// SPDX-License-Identifier: MIT
// Copyright (c) 2026 ModelPlan.
// Name chips for the live porthole (owner D644, design porthole-3d-1208 section 3.4): the Model Map's chip avoidance at half
// size, run once per scene change from the points the native layer projects back. Pure: rectangles in, rectangles out.
// Ported from the website's Model Map (private src/launch-field/launchField.js renderPlates / placeLayerTags): highest
// rank first, a chip starts at its nose and only moves down, each rocket tries both sides at five distances, and the cost
// is leader length plus whatever the chip covers of other rockets (their noses most of all).
export interface Rect {readonly l:number;readonly t:number;readonly r:number;readonly b:number}
export interface PlateRocket {readonly id:string;readonly rank:number|null;
 /** Projected nose (tip) and hull box, in the scene's CSS pixels. */readonly nose:{readonly x:number;readonly y:number};readonly box:Rect;
 /** Chip widths: the full chip, the chip without the maker word (null when the name has none), the rank circle alone. */
 readonly full:number;readonly tight:number|null;readonly compact:number}
export type PlateKind='full'|'tight'|'compact';
export interface Plate {readonly id:string;readonly kind:PlateKind;readonly rect:Rect;
 /** From the nose to the chip's nearest edge, only when the chip sits more than LEADER_MIN away. */readonly leader:readonly [number,number,number,number]|null;readonly cost:number}
export const CHIP_H=15,LEADER_MIN=9,FULL_COUNT=5,FOLD_COST=90;
const DISTANCES=[6,16,28,44,64],GAP_X=3,GAP_Y=2,STEP=2;

const overlap=(a:Rect,b:Rect)=>Math.max(0,Math.min(a.r,b.r)-Math.max(a.l,b.l))*Math.max(0,Math.min(a.b,b.b)-Math.max(a.t,b.t));
const grow=(a:Rect,x:number,y:number):Rect=>({l:a.l-x,t:a.t-y,r:a.r+x,b:a.b+y});
/** Nearest point of a rectangle to p. */
const nearest=(a:Rect,p:{x:number;y:number})=>({x:Math.min(a.r,Math.max(a.l,p.x)),y:Math.min(a.b,Math.max(a.t,p.y))});

/** The name a chip prints when crowded: the leading maker word dropped (website "tight" rule). */
export function tightName(name:string):string|null {
 const m=/^(Claude|DeepSeek|Kimi|Gemini|GLM|Qwen|Grok|MiniMax|GPT)[- ]+(.+)$/.exec(name);
 return m&&m[1]!=='GPT'&&m[1]!=='GLM'&&m[1]!=='Grok'?m[2]!:null;
}

export function layoutPlates(rockets:readonly PlateRocket[],bounds:Rect,obstacles:readonly Rect[]=[]):Plate[] {
 const order=[...rockets].sort((a,b)=>(a.rank??Infinity)-(b.rank??Infinity)||a.nose.y-b.nose.y||a.id.localeCompare(b.id));
 const placed:Rect[]=[],out:Plate[]=[];
 const cover=(r:Rect,self:PlateRocket)=>{
  let c=0;for(const o of rockets){if(o===self)continue;const hull=overlap(r,o.box),noseH=Math.min(o.box.b,o.box.t+(o.box.b-o.box.t)*.25);
   c+=hull*.08+overlap(r,{l:o.box.l,t:o.box.t,r:o.box.r,b:noseH})*.4;}
  return c;
 };
 const best=(rk:PlateRocket,w:number):{rect:Rect;len:number;cost:number}|null=>{
  let win:{rect:Rect;len:number;cost:number}|null=null;
  for(const side of [1,-1])for(const d of DISTANCES){
   const l=side>0?rk.box.r+d:rk.box.l-d-w;if(l<bounds.l||l+w>bounds.r)continue;
   for(let t=Math.max(bounds.t,rk.nose.y-CHIP_H/2);t+CHIP_H<=bounds.b;t+=STEP){
    const rect={l,t,r:l+w,b:t+CHIP_H};
    if(placed.some(p=>overlap(grow(p,GAP_X,GAP_Y),rect)>0)||obstacles.some(o=>overlap(o,rect)>0))continue;
    const p=nearest(rect,rk.nose),len=Math.hypot(p.x-rk.nose.x,p.y-rk.nose.y);
    const cost=.6*len+Math.max(0,len-60)*2.5+cover(rect,rk);
    if(!win||cost<win.cost-1e-9)win={rect,len,cost};
    break;
   }
  }
  return win;
 };
 order.forEach((rk,index)=>{
  const kinds:[PlateKind,number][]=[['full',rk.full],...(rk.tight!=null?[['tight',rk.tight] as [PlateKind,number]]:[]),...(index>=FULL_COUNT?[['compact',rk.compact] as [PlateKind,number]]:[])];
  let pick:{kind:PlateKind;rect:Rect;len:number;cost:number}|null=null;
  for(const [kind,w] of kinds){
   const b=best(rk,w);if(!b)continue;
   if(!pick||b.cost<pick.cost)pick={kind,...b};
   if(b.cost<=FOLD_COST)break;
  }
  if(!pick)return;
  placed.push(pick.rect);
  const p=nearest(pick.rect,rk.nose);
  out.push({id:rk.id,kind:pick.kind,rect:pick.rect,cost:Math.round(pick.cost*10)/10,leader:pick.len>LEADER_MIN?[rk.nose.x,rk.nose.y,p.x,p.y]:null});
 });
 return out;
}
