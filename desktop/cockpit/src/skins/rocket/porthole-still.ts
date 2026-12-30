// SPDX-License-Identifier: MIT
// Copyright (c) 2026 ModelPlan.
// Static porthole scene: replays one owner-approved baked projection of the default public fleet
// (official edition only). Background first, then per model flame, halo and body at the recorded
// logical rectangles; flames and halos add with plus-lighter and flicker (owner D39/D-H: on, static under
// Reduce Motion; web/cockpit.css gates it on an active, open, visible page). No WebGL, no personal data:
// the roster is the public study fleet.
// Prototype: rocket-r1/porthole.js:187-192 (syncStill) and study/porthole-sprites/composer.js:13-31,34.
export type StillLayer={left:number;top:number;width:number;height:number;file:string};
export type StillModel={id:string;name?:string;nozzle:{x:number;y:number};body?:StillLayer;flame?:StillLayer;halo?:StillLayer};
export type StillProjection={id:string;theme:'night'|'day';layout:890;width:number;height:number;background:string;models:StillModel[]};
export type StillPack={base:string;projections:StillProjection[]};
export function mountPortholeStill(field:HTMLElement,cockpit:HTMLElement,pack:StillPack|null):{dispose():void}|null{
  if(!pack?.projections.length)return null;
  const opener=new AbortController();
  // A HUD row lights its rocket by published display name, the one key the still's roster and the publication share.
  const lit=(event:Event)=>{const name=(event as CustomEvent<string|null>).detail;for(const e of field.querySelectorAll<HTMLElement>('[data-model-name]'))e.classList.toggle('ck-hot',e.dataset.modelName===name);};
  cockpit.addEventListener('hud-hover',lit,{signal:opener.signal});
  let chosen:string|null=null;const mark=()=>{for(const e of field.querySelectorAll<HTMLElement>('[data-model-name]'))e.classList.toggle('ck-sel',chosen!==null&&e.dataset.modelName===chosen);};
  cockpit.addEventListener('model-select',event=>{chosen=(event as CustomEvent<string|null>).detail??null;mark();},{signal:opener.signal});
  const host=document.createElement('div');host.className='ck-still';host.setAttribute('aria-hidden','true');field.prepend(host);
  const base=new URL(pack.base,document.baseURI).href;let painted='';
  const paint=()=>{
    const theme=document.documentElement.dataset.theme==='day'?'day':'night';
    const frame=pack.projections.find(p=>p.theme===theme&&p.layout===890);
    // The field may reach past the port's padding box (official edition, G3-82: the canopy art box); its
    // computed insets hold even while it is hidden, so the still is sized to the box it will fill.
    const port=field.parentElement??field,cs=getComputedStyle(field),inset=(v:string)=>parseFloat(v)||0;
    const W=port.clientWidth-inset(cs.left)-inset(cs.right),H=port.clientHeight-inset(cs.top)-inset(cs.bottom);
    if(!frame||!W||!H){field.dataset.still=frame?'sizing':'none';return;}
    // Owner 11-25 (porthole bottom too bright): the whole scene (earth, horizon glow, rockets, chart) sits lower in the glass,
    // so the header's glareshield hides the glow's lower part. --ck-still-drop is that shift as a fraction of the window height;
    // --ck-still-dim is the glow's peak-brightness cut (0..1), a dark wash over the earth that leaves the rockets alone.
    const num=(name:string)=>Math.max(0,Math.min(.5,parseFloat(cs.getPropertyValue(name))||0));
    const drop=num('--ck-still-drop'),dim=num('--ck-still-dim');
    const key=`${frame.id}:${W}x${H}:${drop}:${dim}`;if(key===painted)return;painted=key;
    // Cover the field like a background: scale to the larger ratio and centre; the port clips the rest.
    const s=Math.max(W/frame.width,H/frame.height);
    const stage=document.createElement('div');stage.className='ck-still-stage';
    stage.style.width=frame.width+'px';stage.style.height=frame.height+'px';
    stage.style.transform=`translate(${(W-frame.width*s)/2}px,${(H-frame.height*s)/2+H*drop}px) scale(${s})`;
    const layer=(className:string,l:{left:number;top:number;width:number;height:number},file:string)=>{
      const e=document.createElement('i');e.className='ck-still-layer '+className;
      Object.assign(e.style,{left:l.left+'px',top:l.top+'px',width:l.width+'px',height:l.height+'px',backgroundImage:`url("${new URL(file,base).href}")`});
      stage.append(e);return e;
    };
    layer('ck-still-bg',{left:0,top:0,width:frame.width,height:frame.height},frame.background);
    if(dim>0){const e=document.createElement('i');e.className='ck-still-layer ck-still-dim';
      Object.assign(e.style,{left:'0px',top:'0px',width:frame.width+'px',height:frame.height+'px',opacity:String(dim)});stage.append(e);}
    for(const [index,m] of frame.models.entries())for(const kind of ['flame','halo','body'] as const){
      const l=m[kind];if(!l)continue;
      // Prototype composer.js:26: per-model period 0.43 + (i mod 4) x 0.07 s and phase -(i mod 3) x 0.13 s, scaled about the nozzle.
      const flicker=kind==='body'?'':` ck-flicker ck-p${index%4} ck-o${index%3}`;
      const e=layer('ck-still-'+kind+(kind!=='body'&&m.halo?' ck-still-add':'')+flicker,l,l.file);
      if(kind==='body'&&m.name)e.dataset.modelName=m.name;
      if(flicker)e.style.transformOrigin=`${m.nozzle.x-l.left}px ${m.nozzle.y-l.top}px`;
    }
    host.replaceChildren(stage);host.dataset.projection=frame.id;field.dataset.still='ready';mark();
  };
  paint();
  const resize=new ResizeObserver(paint);resize.observe(field.parentElement??field);
  const attributes=new MutationObserver(paint);
  attributes.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});
  attributes.observe(cockpit,{attributes:true,attributeFilter:['data-layout']});
  return {dispose(){opener.abort();resize.disconnect();attributes.disconnect();host.remove();delete field.dataset.still;}};
}
