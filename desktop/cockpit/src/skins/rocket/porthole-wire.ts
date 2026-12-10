// SPDX-License-Identifier: MIT
// Copyright (c) 2026 ModelPlan.
// The live porthole's page <-> host messages (owner D644): the scene the page sends (public data only) and the projected
// points the host sends back. Pure, so the wire is unit-tested without a page.
import type {PortholeScene} from './porthole-scene.js';
import type {Rect} from './porthole-plates.js';

export interface Anchor {readonly id:string;readonly nose:readonly [number,number];readonly box:readonly [number,number,number,number]}
/** Scene area in the port at 1x (design 3.1: glass right half, x 300-585 and y 24-225 of the 636 x 244 canvas). */
export function sceneRect(port:{width:number;height:number}):Rect {
 const k=port.width/636;return {l:300*k,t:24,r:585*k,b:Math.max(48,port.height-19)};
}
const finite=(v:unknown):v is number=>typeof v==='number'&&Number.isFinite(v);
/** The host's projected points, validated: only rockets of the current scene, finite numbers. */
export function parseAnchors(raw:string,ids:ReadonlySet<string>):{seq:number;rockets:Anchor[];planets:[number,number,number,number][]}|null {
 try{
  const v=JSON.parse(raw) as {seq?:unknown;rockets?:unknown;planets?:unknown};
  if(!v||!finite(v.seq)||!Array.isArray(v.rockets))return null;
  const rockets=(v.rockets as {id?:unknown;nose?:unknown;box?:unknown}[]).flatMap(r=>typeof r?.id==='string'&&ids.has(r.id)&&Array.isArray(r.nose)&&r.nose.length===2&&r.nose.every(finite)&&Array.isArray(r.box)&&r.box.length===4&&r.box.every(finite)?[{id:r.id,nose:r.nose as [number,number],box:r.box as [number,number,number,number]}]:[]);
  const planets=Array.isArray(v.planets)?(v.planets as unknown[]).filter((p):p is [number,number,number,number]=>Array.isArray(p)&&p.length===4&&p.every(finite)):[];
  return {seq:v.seq,rockets,planets};
 }catch{return null;}
}
/** The wire form of a scene for the host: public ids, vehicles, positions and livery colours only. */
export interface Backplate {readonly path:string;readonly frame:Rect;readonly clip:Rect;readonly dim:number}
const box=(r:Rect)=>({x:r.l,y:r.t,w:r.r-r.l,h:r.b-r.t});
export function sceneMessage(scene:PortholeScene,seq:number,rect:Rect,reduceMotion:boolean,backplate:Backplate|null=null):Record<string,unknown> {
 return {type:'scene',seq,rect:box(rect),rocketPt:scene.rocketPt,reduceMotion,
  ...(backplate?{backplate:{path:backplate.path,frame:box(backplate.frame),clip:box(backplate.clip),dim:backplate.dim}}:{}),
  rockets:scene.rockets.map(r=>({id:r.id,vehicle:r.vehicle,x:r.x,y:r.y,z:r.z,head:r.colour,period:r.period})),
  orbits:scene.orbits.map(o=>({y:o.y,body:o.body}))};
}

/** D631: the page asks the host for frames only while the cockpit is active, its porthole open and the page visible. */
export const wantsFrames=(s:{readonly active:string|undefined;readonly shell:string|undefined;readonly hidden:boolean}):boolean=>s.active==='true'&&s.shell==='open'&&!s.hidden;
