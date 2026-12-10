// SPDX-License-Identifier: MIT
// Copyright (c) 2026 ModelPlan.
// The live porthole's page side (owner D644 / D631, design porthole-3d-1208 sections 3-4). The native porthole layer, under
// this transparent page, draws the scene with Metal; the page sends it the scene (public model data only) and draws what
// sits on top: the name chips with their leaders, the "+n ⤢" pill and the D637 unscored line under the HUD. Until the
// host says it draws the scene (official edition with Metal), the porthole keeps the 2D stills (porthole-still.ts).
// The page asks for frames only while the cockpit is active, open and visible; the host also stops on its own.
import {ht} from '../../host-text.js';
import type {WireCockpitData} from '../../../generated/wire.js';
import {portholeScene,sceneSource,type PortholeScene,type SceneRocket} from './porthole-scene.js';
import {layoutPlates,tightName,CHIP_H,type Plate,type PlateRocket,type Rect} from './porthole-plates.js';
import {parseAnchors,sceneMessage,sceneRect,wantsFrames,type Anchor,type Backplate} from './porthole-wire.js';

declare global {interface Window {modelPlanPorthole?:{live(raw:string):boolean;anchors(raw:string):boolean;state():LiveState}}}
export interface LiveState {readonly live:boolean;readonly running:boolean;readonly seq:number;readonly rockets:number;readonly chips:number;readonly chipWrites:number}
export interface HudPainted {readonly data:WireCockpitData|null|undefined;readonly scope:string;readonly now:number;readonly locale:string}

const post=(message:Record<string,unknown>)=>(window.webkit?.messageHandlers as Record<string,{postMessage(m:string):void}>|undefined)?.porthole?.postMessage(JSON.stringify(message));
// Vendor marks on the chips: the official cockpit's bundled white marks (assets/brands/, SOURCES.md); others print the name only.
const MARKS:Readonly<Record<string,string>>={openai:'openai-white.svg',anthropic:'claude-rounded.svg',zhipuai:'zai-white.svg',kimi:'kimi-white.svg'};
export function mountPortholeLive(field:HTMLElement,cockpit:HTMLElement):{dispose():void}|null {
 const parent=field.parentElement;if(!parent)return null;
 const port:HTMLElement=parent;
 const signal=new AbortController();
 let sentKey='',live=false,running=false,seq=0,scene:PortholeScene|null=null,last:HudPainted|null=null,chips=0,chipWrites=0;
 const layer=document.createElement('div');layer.className='ck-live';layer.setAttribute('aria-hidden','true');
 const leaders=document.createElementNS('http://www.w3.org/2000/svg','svg');leaders.setAttribute('class','lv-leaders');layer.append(leaders);
 const more=document.createElement('button');more.type='button';more.className='lv-more';more.hidden=true;
 const unscored=document.createElement('p');unscored.className='hud-unscored';
 const locale=()=>document.documentElement.lang==='en'?'en':'zh-CN';
 const open=()=>wantsFrames({active:cockpit.dataset.active,shell:cockpit.dataset.shell,hidden:document.hidden});
 const reduce=()=>document.documentElement.dataset.reduceMotion==='true';
 const rectNow=():Rect=>{const p=port.getBoundingClientRect(),r=sceneRect({width:p.width,height:p.height});return {l:p.left+r.l,t:p.top+r.t,r:p.left+r.r,b:p.top+r.b};};
 const hudIds=()=>[...cockpit.querySelectorAll<HTMLElement>('.hud .hud-list [data-hud-model]')].map(e=>e.dataset.hudModel!);
 function paintUnscored(){
  const hud=cockpit.querySelector<HTMLElement>('.hud');const n=live&&scene?scene.unscored:0;
  if(!hud||hud.hidden||n===0){unscored.remove();return;}
  unscored.textContent=ht(locale(),'host.portUnscored',{n});
  if(unscored.parentElement!==hud)hud.append(unscored);
 }
 // The still's background, where the page lays it out (hidden, not removed, in live mode): native draws it under the scene.
 function backplate():Backplate|null{
  const stage=field.querySelector<HTMLElement>('.ck-still-stage'),bg=field.querySelector<HTMLElement>('.ck-still-bg');
  const url=/url\("?([^")]+)"?\)/.exec(bg?.style.backgroundImage??'')?.[1];if(!stage||!url)return null;
  const path=new URL(url,document.baseURI).pathname.replace(/^\/+/,''),s=stage.getBoundingClientRect(),p=port.getBoundingClientRect();
  const dim=parseFloat(field.querySelector<HTMLElement>('.ck-still-dim')?.style.opacity??'0')||0;
  return s.width&&p.width?{path,frame:{l:s.left,t:s.top,r:s.right,b:s.bottom},clip:{l:p.left,t:p.top,r:p.right,b:p.bottom},dim}:null;
 }
 function showStills(){if(field.dataset.live==='on')field.dataset.live='off';if(port.dataset.live==='on')port.dataset.live='off';}
 function send(){
  if(!live)return;
  // Not drawing (inactive, closing, hidden, no scene): the host drops its layer, so the stills come back at once; the next
  // scene hides them again only when the host has drawn it (its anchors).
  if(!open()||!scene){if(running){running=false;sentKey='';post({type:'stop'});}showStills();clearChips();return;}
  // Data refreshes repaint the HUD often; the host hears a scene only when it changed (no redraw, no chip relayout otherwise).
  const next=sceneMessage(scene,0,rectNow(),reduce(),backplate()),key=JSON.stringify(next);
  if(running&&key===sentKey)return;
  running=true;sentKey=key;seq+=1;post({...next,seq});
 }
 function rebuild(){
  if(!last){scene=null;send();paintUnscored();return;}
  scene=portholeScene(sceneSource(last.data,last.scope,hudIds(),last.now));
  more.hidden=!live||scene.more===0;more.textContent='+'+scene.more+' ⤢';more.setAttribute('aria-label',ht(locale(),'host.portMore',{n:scene.more}));
  send();paintUnscored();
 }
 function clearChips(){for(const e of layer.querySelectorAll('.lv-chip'))e.remove();leaders.replaceChildren();chips=0;}
 const canvas=document.createElement('canvas').getContext('2d');
 const textWidth=(text:string)=>{if(!canvas)return text.length*5.6;canvas.font='600 10px "DM Sans",system-ui,sans-serif';return canvas.measureText(text).width;};
 const chipWidth=(r:SceneRocket,name:string)=>4+(r.rank!=null?16:0)+(MARKS[r.dev]?12:0)+textWidth(name)+7;
 function drawChips(anchors:Anchor[],planets:[number,number,number,number][]){
  if(!scene)return;
  const byId=new Map(scene.rockets.map(r=>[r.id,r])),rect=rectNow(),p=port.getBoundingClientRect();
  const W=rect.r-rect.l,H=rect.b-rect.t;
  // Fixed obstacles in scene coordinates: the ⤢ key, the "+n" pill, the planets; the HUD column ends left of the scene.
  const local=(e:Element|null):Rect[]=>{if(!e||(e as HTMLElement).hidden)return [];const b=e.getBoundingClientRect();return b.width?[{l:b.left-rect.l,t:b.top-rect.t,r:b.right-rect.l,b:b.bottom-rect.t}]:[];};
  const obstacles=[...local(port.querySelector('.port-big')),...local(more),...planets.map(([l,t,r,b])=>({l,t,r,b}))];
  const input:PlateRocket[]=anchors.flatMap(a=>{const r=byId.get(a.id);if(!r)return [];const tight=tightName(r.name);
   return [{id:r.id,rank:r.rank,nose:{x:a.nose[0],y:a.nose[1]},box:{l:a.box[0],t:a.box[1],r:a.box[2],b:a.box[3]},full:chipWidth(r,r.name),tight:tight?chipWidth(r,tight):null,compact:CHIP_H}];});
  const plates=layoutPlates(input,{l:0,t:0,r:W,b:H},obstacles);
  clearChips();
  // Chips and leaders are placed inside the layer, which fills the field; the field may reach outside the port (official
  // canopy art box), so offsets come from the layer's own box, not the port's.
  const lb=layer.getBoundingClientRect(),ox=rect.l-lb.left,oy=rect.t-lb.top,svgNS='http://www.w3.org/2000/svg';
  for(const plate of plates){
   const r=byId.get(plate.id)!;
   layer.append(chip(r,plate,ox,oy));
   if(plate.leader){const [x1,y1,x2,y2]=plate.leader,line=document.createElementNS(svgNS,'line');
    for(const [k,v] of Object.entries({x1:x1+ox,y1:y1+oy,x2:x2+ox,y2:y2+oy}))line.setAttribute(k,v.toFixed(1));
    line.setAttribute('style','--c:'+r.colour);line.dataset.modelName=r.name;leaders.append(line);}
  }
  chips=plates.length;chipWrites+=1;
 }
 function chip(r:SceneRocket,plate:Plate,ox:number,oy:number){
  // A chip names its rocket for clicks (stillRocketAt) and for the HUD's hover light, as the still's bodies do.
  const e=document.createElement('span');e.className='lv-chip ck-still-body '+plate.kind;e.dataset.modelName=r.name;
  Object.assign(e.style,{left:(plate.rect.l+ox).toFixed(1)+'px',top:(plate.rect.t+oy).toFixed(1)+'px',width:(plate.rect.r-plate.rect.l).toFixed(1)+'px'});
  e.style.setProperty('--c',r.colour);
  if(r.rank!=null){const n=document.createElement('b');n.className='lv-n';n.textContent=String(r.rank);e.append(n);}
  if(plate.kind!=='compact'){
   const mark=MARKS[r.dev];if(mark){const i=document.createElement('i');i.className='lv-mark';i.style.setProperty('--m',`url('assets/brands/${mark}')`);e.append(i);}
   const s=document.createElement('span');s.textContent=plate.kind==='tight'?tightName(r.name)??r.name:r.name;e.append(s);
  }
  return e;
 }
 const onHud=(event:Event)=>{last=(event as CustomEvent<HudPainted>).detail??null;rebuild();};
 cockpit.addEventListener('hud-painted',onHud,{signal:signal.signal});
 more.addEventListener('click',e=>{e.stopPropagation();if(e.isTrusted)cockpit.dispatchEvent(new CustomEvent('porthole-more'));},{signal:signal.signal});
 unscored.addEventListener('click',e=>{e.stopPropagation();if(e.isTrusted)cockpit.dispatchEvent(new CustomEvent('porthole-models'));},{signal:signal.signal});
 // Open, close, hide and show: the page asks for frames only while the porthole can be seen (D631: closed = no render).
 const watch=new MutationObserver(()=>send());watch.observe(cockpit,{attributes:true,attributeFilter:['data-active','data-shell']});
 document.addEventListener('visibilitychange',send,{signal:signal.signal});
 const resize=new ResizeObserver(()=>{if(live&&running)send();});resize.observe(port);
 window.modelPlanPorthole=Object.freeze({
  live(raw:string){try{const v=JSON.parse(raw) as {available?:unknown};if(typeof v?.available!=='boolean')return false;
   // The stills stay until the host has drawn a scene (its first anchors), so a scene the host refuses never leaves an empty port.
   live=v.available;if(!live){field.dataset.live='off';port.dataset.live='off';}
   if(live){field.append(layer);port.append(more);}else{layer.remove();more.remove();running=false;}
   rebuild();return true;}catch{return false;}},
  anchors(raw:string){if(!live||!scene)return false;const a=parseAnchors(raw,new Set(scene.rockets.map(r=>r.id)));if(!a||a.seq!==seq)return false;field.dataset.live='on';port.dataset.live='on';drawChips(a.rockets,a.planets);return true;},
  state():LiveState{return {live,running,seq,rockets:scene?.rockets.length??0,chips,chipWrites};},
 });
 post({type:'loaded'});
 return {dispose(){signal.abort();watch.disconnect();resize.disconnect();if(running)post({type:'stop'});layer.remove();more.remove();unscored.remove();delete field.dataset.live;delete port.dataset.live;delete window.modelPlanPorthole;}};
}
