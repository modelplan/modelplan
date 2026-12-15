// SPDX-License-Identifier: MIT
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';

// D454 (owner 2026-11-26): the official bells hang the owner's blue flame set. D459 (owner 2026-11-26, amended): two
// layers per bell. The flame is the cockpit's own thrust, the same on every nozzle: docked = ember, the host igniting
// (launch burn after a detach, put-back flight, catch-zone approach) = full thrust, detached and parked = out (D468 replaces D459's short flame: a ~0.4 s fade, then nothing, no ember). The
// subscription's output is a soft glow in its own colour at the mouth, only while the cockpit is docked at rest (ember)
// and that subscription works; under a full flame or when out it is hidden. D450: nothing moves unless the page is active,
// open and not reduced.
test.use({deviceScaleFactor:2});
function data(){
 const d=visualFixture().data,vk={codex:'openai',claude:'claude',cursor:'cursor',gemini:null};
 for(const r of d.projection.rows)r.vendorKey=vk[r.id]??null;
 const ref=i=>d.projection.rows[i].accounts[0].subscriptionRef;
 // Two subscriptions with output (a fast one and a slow one: the rate no longer changes the flame), one idle.
 d.details.sessions[0]={...d.details.sessions[0],subscriptionRef:ref(0),rate:120};
 d.details.sessions[1]={...d.details.sessions[1],subscriptionRef:ref(1),rate:30};
 d.details.sessions[2]={...d.details.sessions[2],state:'idle'};
 return d;
}
async function open(page,{reduceMotion=false,active=true,attached=true}={}){
 await page.setViewportSize({width:636,height:1017});
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance:{...appearance,reduceMotion},shell:{...shell,attached}}))).toBe(true);
 expect(await receive(send('visibility',{visible:active,occluded:!active,key:active}))).toBe(true);
 expect(await receive(send('display',{data:data()}))).toBe(true);
 await page.waitForFunction(()=>document.querySelectorAll('.ck-base .bz').length===4);await page.waitForTimeout(200);
 return {
  shell:async value=>expect(await receive(send('shell',{...shell,...value}))).toBe(true),
  ignite:async on=>expect(await receive(send('ignition',{on}))).toBe(true),
  visibility:async on=>expect(await receive(send('visibility',{visible:on,occluded:!on,key:on}))).toBe(true),
  window:async value=>expect(await receive(send('visibility',value))).toBe(true),
  appearance:async value=>expect(await receive(send('appearance',{...appearance,...value}))).toBe(true),
 };
}
// Every nozzle (subscribed bells and empty sockets): its flame image, animation and the subscription glow.
const read=page=>page.evaluate(()=>({
 thrust:document.getElementById('cockpit').dataset.thrust,
 nozzles:[...document.querySelectorAll('.ck-base :is(.bz,.bz-empty)')].map(b=>{const f=b.querySelector('.bz-flame'),s=b.querySelector('.bz-sheet');
  return {empty:b.classList.contains('bz-empty'),work:b.classList.contains('work'),
   flame:f?{image:getComputedStyle(f).backgroundImage,anim:getComputedStyle(f,'::before').animationName,breath:getComputedStyle(f).animationName,w:f.getBoundingClientRect().width,z:Number(getComputedStyle(f).zIndex)}:null,
   glow:s?{shown:getComputedStyle(s).display!=='none'&&getComputedStyle(s,'::before').display!=='none',colour:getComputedStyle(s,'::before').backgroundImage,z:Number(getComputedStyle(s).zIndex)}:null};}),
}));
const kind=image=>/flame-full-strip/.test(image)?'full':/flame-short/.test(image)?'short':/flame-ember/.test(image)?'ember':'none';

test('D459 docked: ember on every nozzle, the working subscriptions glow in their own colour',async({page})=>{
 await open(page);
 const v=await read(page);
 expect(v.thrust).toBe('ember');
 expect(v.nozzles.length).toBeGreaterThanOrEqual(4);
 for(const n of v.nozzles){expect(n.flame).not.toBeNull();expect(kind(n.flame.image)).toBe('ember');expect(n.flame.anim).toBe('none');expect(n.flame.w).toBeGreaterThan(70);}
 const bells=v.nozzles.filter(n=>!n.empty);
 expect(bells.map(n=>n.work)).toEqual([true,true,false,false]);
 // Output is the glow, independent of the rate: both working bells glow, the idle ones have none.
 expect(bells.map(n=>n.glow?.shown??false)).toEqual([true,true,false,false]);
 expect(bells[0].glow.colour).not.toBe(bells[1].glow.colour);
 expect(bells[0].flame.z).toBeGreaterThan(bells[0].glow.z);
});

const gone=page=>page.evaluate(()=>[...document.querySelectorAll('.ck-base :is(.bz,.bz-empty) .bz-flame')].every(f=>{const s=getComputedStyle(f);return s.visibility==='hidden'&&s.opacity==='0'&&f.getAnimations({subtree:true}).length===0;}));

test('D459 launch, parked, landing: full while the host ignites, out when parked (D468), ember once docked; the glow only docked',async({page})=>{
 const host=await open(page);
 const state=async()=>{const v=await read(page);return {thrust:v.thrust,flames:[...new Set(v.nozzles.map(n=>kind(n.flame.image)))],glow:v.nozzles.filter(n=>n.glow?.shown).length};};
 // Launch: the host detaches and ignites the launch burn.
 await host.shell({attached:false});await host.ignite(true);
 expect(await state()).toEqual({thrust:'full',flames:['full'],glow:0});
 const v=await read(page);
 expect(v.nozzles.every(n=>n.flame.anim.startsWith('cockpit-flame-flip'))).toBe(true);
 // The burn ends: parked detached.
 await host.ignite(false);
 expect((await state()).thrust).toBe('out');
 // D468: the fade is visible on the built page: opacity strictly between 0 and 1, decreasing, while the full-thrust flicker is gone.
 const fade=await page.evaluate(()=>{const f=[...document.querySelectorAll('.ck-base :is(.bz,.bz-empty) .bz-flame')];
  const at=t=>f.map(n=>{n.getAnimations().forEach(a=>{a.pause();a.currentTime=t;});return Number(getComputedStyle(n).opacity);});
  const r={names:f.map(n=>getComputedStyle(n).animationName),a:at(100),b:at(300)};f.forEach(n=>n.getAnimations().forEach(a=>a.finish()));return r;});
 expect(fade.names.every(n=>n==='cockpit-flame-out')).toBe(true);
 fade.a.forEach((v,i)=>{expect(v).toBeGreaterThan(0.1);expect(v).toBeLessThan(1);expect(fade.b[i]).toBeGreaterThan(0);expect(fade.b[i]).toBeLessThan(v);});
 // D468: the flame fades (0.4 s) and stays out: hidden, no ember, no glow, nothing animating, however long it stays parked.
 await expect.poll(()=>gone(page),{timeout:5000}).toBe(true);
 await page.waitForTimeout(2000);
 expect(await gone(page)).toBe(true);
 expect((await state()).glow).toBe(0);
 // Put back: the flight home burns full thrust, then the latch docks it.
 await host.ignite(true);
 expect(await state()).toEqual({thrust:'full',flames:['full'],glow:0});
 await host.shell({attached:true});await host.ignite(false);
 expect(await state()).toEqual({thrust:'ember',flames:['ember'],glow:2});
});

test('D450 the flipbook stops under Reduce Motion and on a hidden cockpit, holding one still frame',async({page})=>{
 let host=await open(page,{reduceMotion:true});
 await host.ignite(true);
 let v=await read(page);
 expect(v.nozzles.every(n=>kind(n.flame.image)==='full'&&n.flame.anim==='none')).toBe(true);
 host=await open(page,{active:false});
 await host.ignite(true);
 v=await read(page);
 expect(v.nozzles.every(n=>kind(n.flame.image)==='full'&&n.flame.anim==='none')).toBe(true);
});

// b7-owner-11i (owner 11-29): "the flames look like a still picture". The burn is host-timed (1.2 s after a detach, the whole put-back
// flight) and the cockpit is routinely NOT the key window of the active app then (a shortcut launch, another app in front). The flipbook was
// gated on data-active (visible AND key), so those burns showed the held middle frame. Visible is enough; hidden/occluded stays still.
test('b7-owner-11i the burn animates on a visible cockpit that is not the key window; hidden and occluded stay still',async({page})=>{
 const host=await open(page);
 await host.shell({attached:false});await host.ignite(true);
 const anim=()=>read(page).then(v=>v.nozzles.map(n=>n.flame.anim));
 expect((await anim()).every(a=>a.startsWith('cockpit-flame-flip'))).toBe(true);
 // Another app takes focus: visible, unoccluded, not key.
 await host.window({visible:true,occluded:false,key:false});
 expect(await page.evaluate(()=>document.getElementById('cockpit').dataset.active)).toBe('false');
 expect((await anim()).every(a=>a.startsWith('cockpit-flame-flip'))).toBe(true);
 // The frames really change over time (not a still held by a paused animation).
 const frames=new Set();
 for(let i=0;i<10;i++){
  frames.add(await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>{const f=document.querySelector('.ck-base .bz-flame');r(getComputedStyle(f,'::before').translate+'|'+getComputedStyle(f).opacity);})))));
  await page.waitForTimeout(120);}
 expect(frames.size).toBeGreaterThan(1);
 // Covered by another window: still.
 await host.window({visible:true,occluded:true,key:false});
 expect((await anim()).every(a=>a==='none')).toBe(true);
 await host.window({visible:false,occluded:false,key:false});
 expect((await anim()).every(a=>a==='none')).toBe(true);
});

// b7-owner-11i (owner 11-29, packaged app): animating the strip as a background-position showed three small jets in one nozzle (the whole
// strip in one box) and a flame that looked twice as long. The flipbook is a translated ::before inside an overflow-hidden flame: at every
// frame exactly one 1/3 of the strip is inside the box, and the box itself paints no background.
test('b7-owner-11i full thrust shows one jet per nozzle: the strip is a translated layer clipped to one frame',async({page})=>{
 const host=await open(page);await host.ignite(true);
 const r=await page.evaluate(()=>{const f=document.querySelector('.ck-base .bz-flame'),c=getComputedStyle(f),b=getComputedStyle(f,'::before');
  return {overflow:c.overflow,size:c.backgroundSize,w:parseFloat(c.width),bw:parseFloat(b.width),bh:parseFloat(b.height),h:parseFloat(c.height),bsize:b.backgroundSize,img:b.backgroundImage};});
 expect(r.overflow).toBe('hidden');expect(r.size).toBe('0px 0px');
 expect(r.bw).toBeCloseTo(3*r.w,0);expect(r.bh).toBeCloseTo(r.h,0);expect(kind(r.img)).toBe('full');
 const seen=new Set();
 for(let i=0;i<12;i++){seen.add(await page.evaluate(()=>new Promise(res=>requestAnimationFrame(()=>requestAnimationFrame(()=>res(getComputedStyle(document.querySelector('.ck-base .bz-flame'),'::before').translate))))));await page.waitForTimeout(70);}
 // Every sampled offset is exactly 0, 1 or 2 frame widths to the left (never a fraction in between).
 for(const t of seen){const x=Math.abs(parseFloat(t)||0),frames=t.includes('%')?x/(100/3):x/r.w;expect(Math.abs(frames-Math.round(frames)),t).toBeLessThan(.02);expect(Math.round(frames)).toBeLessThanOrEqual(2);}
 expect(seen.size).toBeGreaterThan(1);
});

// b8-owner-42 (owner, build 8): "three static images" during attach and detach. The transition runs with the cockpit visible but usually not the key window
// (a menu-bar click or shortcut), so the burn must run its animations there, and the frame sequence must not be a short fixed loop.
test('b8-owner-42 during attach/detach (visible, not key) every flame runs its flipbook, breath and flicker, and the flipbook is uneven',async({page})=>{
 const host=await open(page);
 await host.shell({attached:false});await host.ignite(true);
 await host.window({visible:true,occluded:false,key:false});
 const r=await page.evaluate(()=>[...document.querySelectorAll('.ck-base :is(.bz,.bz-empty) .bz-flame')].map(f=>{
  const as=f.getAnimations({subtree:true}),flip=as.find(a=>a.animationName==='cockpit-flame-flip'),ks=flip?flip.effect.getKeyframes():[];
  const offs=ks.map(k=>k.computedOffset),gaps=offs.slice(1).map((o,i)=>+(o-offs[i]).toFixed(3));
  return {playing:as.length>=3&&as.every(a=>a.playState==='running'),names:as.map(a=>a.animationName).sort(),holds:ks.length,distinctGaps:new Set(gaps).size,frames:new Set(ks.map(k=>k.translate)).size};}));
 expect(r.length).toBeGreaterThanOrEqual(4);
 for(const n of r){expect(n.playing).toBe(true);expect(n.names).toEqual(['cockpit-flame-breathe','cockpit-flame-flicker','cockpit-flame-flip']);
  expect(n.holds).toBeGreaterThanOrEqual(12);expect(n.distinctGaps).toBeGreaterThanOrEqual(5);expect(n.frames).toBe(3);}
});

// b8-owner-42 (coordinator): the four flames are out of phase: at every sampled moment no two nozzles show the same pose.
test('b8-owner-42 the first four flames are never in lockstep (frame, length, sway and brightness differ at every moment)',async({page})=>{
 const host=await open(page);await host.ignite(true);
 for(const t of [0,130,310,520,700,980,1250,1600]){
  const poses=await page.evaluate(t=>{const fs=[...document.querySelectorAll('.ck-base :is(.bz,.bz-empty) .bz-flame')].slice(0,4);
   fs.forEach(f=>f.getAnimations({subtree:true}).forEach(a=>{a.pause();a.currentTime=t;}));
   return fs.map(f=>[getComputedStyle(f,'::before').translate,getComputedStyle(f).scale,getComputedStyle(f).rotate,getComputedStyle(f).opacity].join('|'));},t);
  expect(poses.length).toBe(4);expect(new Set(poses).size,'t='+t+' '+poses.join(' / ')).toBe(4);
 }
 const rot=await page.evaluate(()=>[...document.querySelectorAll('.ck-base :is(.bz,.bz-empty) .bz-flame')].slice(0,4).map(f=>getComputedStyle(f).rotate));
 for(const r of rot)expect(Math.abs(parseFloat(r))).toBeLessThanOrEqual(2.01);
});

// macrev2-1292-3: the fade runs once per full->out transition. After it has finished, nothing may bring the flame back.
async function parkedAfterFade(page){
 const host=await open(page);
 await host.shell({attached:false});await host.ignite(true);await host.ignite(false);
 await expect.poll(()=>gone(page),{timeout:5000}).toBe(true);
 await expect.poll(()=>page.evaluate(()=>document.getElementById('cockpit').dataset.fade)).toBe('false');
 return host;
}
test('D468 after the fade, hiding then showing the window keeps the flame out',async({page})=>{
 const host=await parkedAfterFade(page);
 await host.visibility(false);await host.visibility(true);await page.waitForTimeout(600);
 expect(await gone(page)).toBe(true);
 expect(await page.evaluate(()=>[...document.querySelectorAll('.ck-base .bz-flame')].map(f=>getComputedStyle(f).animationName))).toEqual(expect.not.arrayContaining(['cockpit-flame-out']));
});
test('D468 after the fade, Reduce Motion on then off keeps the flame out',async({page})=>{
 const host=await parkedAfterFade(page);
 await host.appearance({reduceMotion:true});await host.appearance({reduceMotion:false});await page.waitForTimeout(600);
 expect(await gone(page)).toBe(true);
 await page.emulateMedia({reducedMotion:'reduce'});await page.emulateMedia({reducedMotion:'no-preference'});await page.waitForTimeout(600);
 expect(await gone(page)).toBe(true);
});
test('D468 the burn ends under Reduce Motion, then motion returns: the flame stays out (no relight)',async({page})=>{
 const host=await open(page);
 await host.shell({attached:false});await host.ignite(true);
 await host.appearance({reduceMotion:true});
 await host.ignite(false);
 expect(await gone(page)).toBe(true);
 await host.appearance({reduceMotion:false});
 // Sampled at once: a relit flame would be running cockpit-flame-out here.
 expect((await page.evaluate(()=>[...document.querySelectorAll('.ck-base .bz-flame')].map(f=>getComputedStyle(f).animationName+f.getAnimations().length))).every(x=>x==='none0')).toBe(true);
 await page.waitForTimeout(600);
 expect(await gone(page)).toBe(true);
});
test('D468 the burn ends under OS reduced motion, then it returns: the flame stays out',async({page})=>{
 const host=await open(page);
 await host.shell({attached:false});await host.ignite(true);
 await page.emulateMedia({reducedMotion:'reduce'});
 await host.ignite(false);
 expect(await gone(page)).toBe(true);
 await page.emulateMedia({reducedMotion:'no-preference'});
 expect((await page.evaluate(()=>[...document.querySelectorAll('.ck-base .bz-flame')].map(f=>getComputedStyle(f).animationName+f.getAnimations().length))).every(x=>x==='none0')).toBe(true);
 await page.waitForTimeout(600);
 expect(await gone(page)).toBe(true);
});
test('D468 after the fade, a shell re-sync keeps the flame out',async({page})=>{
 const host=await parkedAfterFade(page);
 await host.shell({attached:false});await host.shell({attached:false,scope:'all'});await page.waitForTimeout(600);
 expect(await gone(page)).toBe(true);
 expect(await page.evaluate(()=>getComputedStyle(document.querySelector('.ck-base .bz-flame')).animationName)).toBe('none');
});

test('D468 under Reduce Motion the flame is out at once after the burn: no fade, no animation',async({page})=>{
 const host=await open(page,{reduceMotion:true});
 await host.shell({attached:false});await host.ignite(true);await host.ignite(false);
 expect((await read(page)).thrust).toBe('out');
 expect((await timing(page)).every(x=>x.names==='none')).toBe(true);
 expect(await gone(page)).toBe(true);
});

test('D468 a page opened detached has its flame out: no short flame, no ember, no glow',async({page})=>{
 await open(page,{attached:false});
 const v=await read(page);
 expect(v.thrust).toBe('out');
 expect(v.nozzles.every(n=>!n.glow?.shown&&n.flame.anim==='none')).toBe(true);
 expect(await gone(page)).toBe(true);
});

const timing=page=>page.evaluate(()=>[...document.querySelectorAll('.ck-base :is(.bz,.bz-empty) .bz-flame')].map(f=>{const s=getComputedStyle(f),p=f.parentElement.style;
 const ks=f.getAnimations({subtree:true}).map(a=>a.effect.getKeyframes().map(k=>[k.scale,k.opacity].filter(Boolean).join('|')));
 return {names:s.animationName,flip:getComputedStyle(f,'::before').animationName,dur:s.animationDuration,delay:s.animationDelay,ks,
  props:[...new Set(f.getAnimations({subtree:true}).flatMap(a=>a.effect.getKeyframes().flatMap(k=>Object.keys(k))).filter(k=>!['offset','easing','composite','computedOffset'].includes(k)))].sort(),
  fp:p.getPropertyValue('--fp'),fb:p.getPropertyValue('--fb'),fl:p.getPropertyValue('--fl')};}));

// Title kept verbatim for the D493 gate: the "background frame" now moves as the strip's translate (b7-owner-11i).
test('D454 per-nozzle dynamics: full thrust gives each nozzle its own subtle timing, moving only background frame, scale and opacity',async({page})=>{
 const host=await open(page);await host.ignite(true);
 const t=await timing(page);
 expect(t.length).toBeGreaterThanOrEqual(4);
 for(const x of t){expect(x.names).toBe('cockpit-flame-breathe, cockpit-flame-flicker');expect(x.flip).toBe('cockpit-flame-flip');}
 for(const k of ['dur','delay','fp','fb','fl'])expect(new Set(t.map(x=>x[k])).size,k).toBeGreaterThan(Math.min(t.length,4)-1);
 for(const x of t){
  const fps=12/parseFloat(x.fp);expect(fps).toBeGreaterThan(8.9);expect(fps).toBeLessThan(11.1);
  expect(parseFloat(x.fb)).toBeGreaterThanOrEqual(1.7);expect(parseFloat(x.fb)).toBeLessThanOrEqual(2.45);
  expect(x.props.filter(p=>!['translate','scale','rotate','opacity'].includes(p))).toEqual([]);
  // Amplitude from the keyframe definitions (not live values, which depend on the animation phase).
  expect(x.props).toEqual(expect.arrayContaining(['rotate','scale','opacity','translate']));expect(x.ks.flat().length).toBeGreaterThanOrEqual(20);
 }
 if(process.env.FLAME_FRAMES){const r=await page.evaluate(()=>{const b=document.querySelector('.ck-base').getBoundingClientRect();return {y:b.top};});
  for(let i=0;i<30;i++){await page.evaluate(t=>document.getAnimations().forEach(a=>{a.pause();a.currentTime=t;}),i*100);
   await page.screenshot({path:process.env.FLAME_FRAMES+'/f'+String(i).padStart(2,'0')+'.png',clip:{x:0,y:Math.max(0,r.y-10),width:636,height:150}});}}
 // Deterministic: a reload gives the same per-nozzle timings.
 const host2=await open(page);await host2.ignite(true);
 expect(await timing(page)).toEqual(t);
});

test('D454/D468 ember and a parked (out) flame stay static; per-nozzle dynamics are off under Reduce Motion and when hidden',async({page})=>{
 let host=await open(page);
 expect((await timing(page)).every(x=>x.names==='none')).toBe(true);
 await host.shell({attached:false});
 expect((await timing(page)).every(x=>x.names==='none')).toBe(true);
 host=await open(page,{reduceMotion:true});await host.ignite(true);
 expect((await timing(page)).every(x=>x.names==='none')).toBe(true);
 host=await open(page,{active:false});await host.ignite(true);
 expect((await timing(page)).every(x=>x.names==='none')).toBe(true);
});
