// SPDX-License-Identifier: MIT
// Copyright (c) 2026 ModelPlan.
// G3-47: the cockpit base row in the 46 px reserve below the root, one bell per visible subscription, directly
// under its engine column, plus a dimmed socket under each empty bay. Port of the study's rocket-r1/base.js
// (spec 3.9, entrance C) and base-bells notes: a subscription with a running session bound to it burns (a status-
// coloured sheet below the bell, 12-24 px by output rate); a stale or failed reading is grey; otherwise idle.
// The official edition paints the bells with the released base-bell art; the community edition keeps a plain line. Columns are measured from the drawn engine table, so the row follows paging and the page zoom.
// The host CSP blocks style attributes: every value goes through CSSOM, and wire text never becomes CSS.
import type { WireCockpitData } from '../../../generated/wire.js';
import { cockpitMembers } from '../../members.js';
import { sessionMember } from '../../session-binding.js';
import { UI_TOKEN } from '../../ui-tokens.js';
import { accountWorkingUntil } from '../../session-activity.js';
type Session=NonNullable<WireCockpitData['details']>['sessions'][number];
type Member=ReturnType<typeof cockpitMembers>[number];

const INSET=4,FLAME_MIN=12,FLAME_MAX=24;
// Status colours shared with the engine fills (study colour-mode.js STATUS_HEX).
const FUEL:Readonly<Record<string,string>>={ok:UI_TOKEN.ok,mid:UI_TOKEN.warn,low:UI_TOKEN.crit};
const RANK:Readonly<Record<string,number>>={ok:1,mid:2,low:3};
const COLOUR=/^#[0-9a-f]{6}$/i;

export type BaseLight={key:string;col:string;x:number;w:number;cw:number;colour:string;fuel:string;state:'work'|'stale'|'idle'|'plugin';rate:number|null;len:number;observedActivity?:boolean;name?:string};

// Glow sheet length: 30 t/s or less -> 12, 120 t/s or more -> 24, no rate -> the middle (study flameLen).
// D454/D468 per-nozzle flame dynamics, deterministic per nozzle index (bells then empty sockets), spread wide enough to read at a glance:
// flip 9-11 holds a second (12-hold uneven loop, b8-owner-42), each nozzle starting at its own point of the loop (0, 1/3, 2/3, 1/2 for the first four), length breath +-10% and a 1-2 deg sway over 1.7-2.5 s (1.7/1.9/2.1/2.3 s for the first four)
// (the amplitude lives in bells.css), brightness floor 78-90% per nozzle (--fmin, up to 100%), flicker 0.9-1.3 s.
const FLAME_PHASE=[0,1/3,2/3,1/2];
export function flameDynamics(j:number):[string,string][] {
 const fp=12/(9+(j*7%11)*.2),phase=(FLAME_PHASE[j%4]+Math.floor(j/4)*.07)%1;
 return [['--fp',fp.toFixed(3)+'s'],['--fb',(1.7+(j%4)*.2+(Math.floor(j/4)%3)*.07).toFixed(2)+'s'],['--fbo',(-(j*37%5)*.31).toFixed(2)+'s'],
  ['--fl',(.9+(j*29%5)*.1).toFixed(2)+'s'],['--flo',(-(j*53%7)*.17).toFixed(2)+'s'],['--fo',(-phase*fp).toFixed(3)+'s'],['--sw',['1','-1','.8','-.7'][j%4]],['--fa',['1','.7','1.2','.85'][j%4]],['--fmin',['.78','.82','.86','.9'][j*3%4]]];
}
export function flameLength(rate:number|null):number {
 if(rate===null)return (FLAME_MIN+FLAME_MAX)/2;
 return Math.round(FLAME_MIN+(FLAME_MAX-FLAME_MIN)*Math.max(0,Math.min(1,(rate-30)/90)));
}

// Which subscription a session runs on: the rule of session-binding.ts sessionMember() (PR #761), so the bells agree
// with the faders and the record strip.
export function sessionMemberKey(members:readonly Member[],session:Pick<Session,'source'|'subscriptionRef'>):string|null {
 return sessionMember(members,session)?.key??null;
}

// A member works while one of its sessions is running (the in-use state the engine reports).
// b9-owner-80: it also works while the account's own verified activity says so (the widget ring's signal), bound or not.
function running(data:WireCockpitData,members:readonly Member[],key:string,now:number) {
 const detail=data.details;
 const live=detail?.sessionCoverage==='local-last-seen'?
  detail.sessions.filter(s=>s.state==='running'&&sessionMemberKey(members,s)===key):[];
 const rates=live.map(s=>s.rate).filter((r):r is number=>typeof r==='number'&&Number.isFinite(r)&&r>=0);
 const member=members.find(m=>m.key===key),account=member?.account;
 const activity=account?.activity??[];
 const observedActivity=live.some(s=>s.subscriptionRef===key&&activity.some(a=>
  a.bindingVerified&&a.subscriptionRef===key&&a.sessionRef===s.sessionRef));
 const accountWorks=!!account&&accountWorkingUntil(account,now,member?.row)!==null;
 return {working:live.length>0||accountWorks,observedActivity:observedActivity||accountWorks,rate:rates.length?rates.reduce((a,b)=>a+b,0):null};
}

export function baseLights(root:HTMLElement,data:WireCockpitData,now:number=Date.now()):{lights:BaseLight[];sockets:{x:number;cw:number}[]} {
 const box=root.getBoundingClientRect(),k=box.width?root.offsetWidth/box.width:1;
 const members=cockpitMembers(data),keys=new Set(members.map(m=>m.key));
 const lights:BaseLight[]=[];
 for(const key of root.querySelectorAll<HTMLElement>('.eng-keys .ek[data-sub]')){
  const id=key.dataset.sub??'',member=key.dataset.scope??'';
  const column=[...root.querySelectorAll<HTMLElement>('.ck-eng .ec[data-col]')].find(e=>e.dataset.col===id);
  const r=(column??key).getBoundingClientRect();if(!r.width)continue;
  const vendor=key.querySelector<HTMLElement>('.bl')?.style.getPropertyValue('--v').trim()??'';
  const level=[...(column?.querySelectorAll<HTMLElement>('.qcell')??[])].map(c=>['ok','mid','low'].find(l=>c.classList.contains('lv-'+l))).filter((l):l is string=>!!l).sort((a,b)=>RANK[b]-RANK[a])[0];
  const grey=!!column?.classList.contains('grey'),live=keys.has(member)?running(data,members,member,now):{working:false,observedActivity:false,rate:null};
  const state=grey?'stale':live.working?'work':'idle',cw=r.width*k;
  lights.push({key:member,col:id,x:(r.left+r.width/2-box.left)*k,w:Math.max(8,cw-2*INSET),cw,colour:COLOUR.test(vendor)?vendor:UI_TOKEN.ink3,
   fuel:level?FUEL[level]:UI_TOKEN.ink3,state,rate:live.rate,len:state==='work'?flameLength(live.rate):0,observedActivity:live.observedActivity});
 }
 // D377: a plugin column (Calendar, Resources) hangs the same nozzle. It is never working or stale: dark at rest, lit only by the landing burn with the whole row.
 for(const column of root.querySelectorAll<HTMLElement>('.ck-eng .eng-cols .ec.pl-col[data-plugin]')){
  const r=column.getBoundingClientRect();if(!r.width)continue;const cw=r.width*k;
  lights.push({key:'',col:'',x:(r.left+r.width/2-box.left)*k,w:Math.max(8,cw-2*INSET),cw,colour:UI_TOKEN.ink3,fuel:UI_TOKEN.ink3,state:'plugin',rate:null,len:0,name:column.getAttribute('aria-label')??column.dataset.plugin??''});
 }
 lights.sort((a,b)=>a.x-b.x);
 const sockets=[...root.querySelectorAll<HTMLElement>('.ck-eng .eng-cols .ec-bay')].map(e=>{const r=e.getBoundingClientRect();return {x:(r.left+r.width/2-box.left)*k,cw:r.width*k};}).filter(s=>s.cw>0);
 return {lights,sockets};
}

function px(n:number){return n.toFixed(2)+'px';}
function flameNode(){const flame=document.createElement('i');flame.className='bz-flame';flame.setAttribute('aria-hidden','true');return flame;}

// Paints the row into its own layer under the root; returns a disposer.
export function mountPrototypeBase(root:HTMLElement,data:()=>WireCockpitData|null,label:(light:BaseLight)=>string) {
 let layer=root.querySelector<HTMLElement>(':scope > .ck-base:not(.ck-base-out)');
 if(!layer){layer=document.createElement('div');layer.className='ck-base';root.append(layer);}
 const base=layer;let last='',lastCols='';
 // D612: on a page turn the old bells fade out on a copy in this sibling layer while the new ones fade in; the copy leaves the document when its fade ends.
 let out=root.querySelector<HTMLElement>(':scope > .ck-base-out');
 if(!out){out=document.createElement('div');out.className='ck-base ck-base-out';out.setAttribute('aria-hidden','true');root.append(out);}
 const ghosts=out;
 const paint=()=>{
  const value=data();
  if(!value||!root.offsetWidth){if(base.childElementCount)base.replaceChildren();last='';return;}
  const {lights,sockets}=baseLights(root,value),key=JSON.stringify([lights,sockets,lights.map(label)]);
  if(key===last)return;last=key;
  const nodes:HTMLElement[]=[];
  for(const [j,z] of lights.entries()){
   const b=document.createElement('span');b.className='bz '+z.state;b.setAttribute('role','img');b.setAttribute('aria-label',label(z));
   for(const [k,v] of [['left',px(z.x)],['--w',px(z.w)],['--cw',px(z.cw)],['--v',z.colour],['--fuel',z.fuel],['--len',z.len+'px'],
    ['--fd',(.19+(j*37%5)*.017).toFixed(3)+'s'],
    ...flameDynamics(j)] as const)b.style.setProperty(k,v);
   const glow=document.createElement('i');glow.className='bz-glow';const line=document.createElement('i');line.className='bz-line';b.append(glow,line);
   // D294: verified account activity lights the mouth and faint cone while at rest.
   if(z.state==='work'){
    const sheet=document.createElement('i');sheet.className='bz-sheet';
    if(z.observedActivity)sheet.dataset.observedActivity='';
    b.append(sheet);
   }
   // D454/D459: every nozzle hangs the owner's blue flame (official edition; the community edition hides it). Its kind is
   // the cockpit's thrust (#cockpit[data-thrust], view.ts), never the subscription's output, which is the sheet's glow.
   b.append(flameNode());
   // CKP-ENG-20: hovering lights the column and shows the name (text only).
   const tip=document.createElement('span');tip.className='bz-tip';tip.setAttribute('aria-hidden','true');tip.textContent=label(z);b.append(tip);
   const column=()=>[...root.querySelectorAll<HTMLElement>('.ck-eng .ec[data-col]')].find(e=>e.dataset.col===z.col);
   b.addEventListener('pointerenter',()=>column()?.classList.add('xhl'));b.addEventListener('pointerleave',()=>column()?.classList.remove('xhl'));
   nodes.push(b);
  }
  for(const [k,s] of sockets.entries()){const e=document.createElement('span');e.className='bz-empty';for(const [n,v] of flameDynamics(lights.length+k))e.style.setProperty(n,v);e.setAttribute('aria-hidden','true');e.style.setProperty('left',px(s.x));e.style.setProperty('--cw',px(s.cw));const line=document.createElement('i');line.className='bz-line';e.append(line);e.append(flameNode());nodes.push(e);}
  // The columns the nozzles hang under: a page turn changes them, a refresh of the same page does not.
  const cols=JSON.stringify([lights.map(z=>[z.key,z.col,z.name??'']),sockets.length]),turning=lastCols!==''&&cols!==lastCols&&!!root.querySelector('.eng-krow[data-turn]');lastCols=cols;
  const leaving=turning?[...base.children]:[];
  base.replaceChildren(...nodes);
  if(turning){base.dataset.swap='';ghosts.replaceChildren();for(const o of leaving){const g=o.cloneNode(true) as HTMLElement;g.removeAttribute('role');g.removeAttribute('aria-label');g.addEventListener('animationend',e=>{if(e.target===g)g.remove();});ghosts.append(g);}}
  else{delete base.dataset.swap;}
 };
 const engine=root.querySelector<HTMLElement>('.ck-eng');
 const mutations=new MutationObserver(paint),resize=typeof ResizeObserver==='undefined'?null:new ResizeObserver(paint);
 if(engine){mutations.observe(engine,{childList:true,subtree:true});resize?.observe(engine);}
 resize?.observe(root);
 // Clearing is synchronous: no private name may outlive a clear or a waiting/empty page (privacy contract).
 return {paint,clear(){base.replaceChildren();ghosts.replaceChildren();last='';lastCols='';delete base.dataset.swap;},dispose(){mutations.disconnect();resize?.disconnect();base.replaceChildren();ghosts.remove();}};
}
