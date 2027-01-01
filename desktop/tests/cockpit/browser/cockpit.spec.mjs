// SPDX-License-Identifier: MIT
import { test,expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance,commands,pageId,sample,currentSample,shell } from '../fixture.mjs';
import { setTimeout as sleep } from 'node:timers/promises';
import { writeFile,mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
async function open(page,options=appearance) {
  await page.addInitScript(()=>{
    const counts={requests:0,callbacks:0,timeouts:0,intervals:0};
    const raf=window.requestAnimationFrame.bind(window),timeout=window.setTimeout.bind(window),interval=window.setInterval.bind(window);
    window.requestAnimationFrame=callback=>{counts.requests++;return raf(time=>{counts.callbacks++;callback(time);});};
    window.setTimeout=(...args)=>{counts.timeouts++;return timeout(...args);};
    window.setInterval=(...args)=>{counts.intervals++;return interval(...args);};
    window.__counts=counts;window.__events=[];
    window.webkit={messageHandlers:{cockpit:{postMessage(raw){const message=JSON.parse(raw);window.__events.push({...message,privateAtClear:message.type==='cleared'?document.getElementById('cockpit').textContent:null});}}}};
    window.__resetCounts=()=>Object.keys(counts).forEach(key=>counts[key]=0);
    // Real browser callbacks/timing; only document.hidden is controlled because
    // headless WebKit has no native occlusion/key window. Not an OS visibility proof.
    window.__setHidden=value=>{Object.defineProperty(document,'hidden',{configurable:true,get:()=>value});document.dispatchEvent(new Event('visibilitychange'));};
  });
  await page.goto('/?skin=te&pageId='+pageId);
  await page.waitForFunction(()=>!!window.modelPlanCockpit);
  const send=commands();
  const {profile,...liveAppearance}=options;
  expect(await receive(page,send('load',{appearance:{...appearance,...liveAppearance},shell:{...shell,tier:'tall'}}))).toBe(true);
  return {send};
}
function receive(page,raw,method='receive') {return page.evaluate(({raw,method})=>window.modelPlanCockpit[method](raw),{raw,method});}
async function display(page,send,data=sample()) {
  expect(await receive(page,send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
  expect(await receive(page,send('display',{data}))).toBe(true);
}
test('browser rejects malformed/unknown input; private HTML is text and clear precedes acknowledgement',async({page})=>{
  const {send}=await open(page);
  const data=sample();data.projection.rows[0].name.en='<img src=x onerror="window.__xss=true"> PRIVATE-CANARY';
  await display(page,send,data);
  await expect(page.locator('[data-role=te-deck]')).toContainText('PRIVATE-CANARY');
  expect(await page.evaluate(()=>window.__xss)).toBeUndefined();
  expect(await page.locator('#cockpit img[src="x"],#cockpit [onerror]').count()).toBe(0);
  for(const raw of ['{','null',send('plugin/install'),send('display',{data:{...sample(),credentials:'forbidden'}})])expect(await receive(page,raw)).toBe(false);
  const old=send('display',{data});
  expect(await receive(page,send('clear',{generation:'42',viewRevision:'4'}),'clear')).toBe(true);
  await expect(page.getByText('PRIVATE-CANARY',{exact:false})).toHaveCount(0);
  const proof=await page.evaluate(()=>({html:document.getElementById('cockpit').innerHTML,ack:window.__events.filter(e=>e.type==='cleared').at(-1)}));
  expect(proof.html).not.toContain('PRIVATE-CANARY');expect(proof.ack.privateAtClear).not.toContain('PRIVATE-CANARY');
  expect(proof.ack.generation).toBe('42');
  expect(await receive(page,old)).toBe(false);
  expect(await receive(page,send('display',{data}))).toBe(false);
  expect(await receive(page,send('display',{generation:'42',viewRevision:'4',data:sample()}))).toBe(true);
});
async function infiniteAnimations(page) {
  return page.evaluate(()=>{
    const found=[];
    for(const element of document.querySelectorAll('*'))for(const pseudo of [null,'::before','::after']) {
      const style=getComputedStyle(element,pseudo);
      if(style.animationIterationCount.split(',').some(value=>value.trim()==='infinite'))found.push(element.tagName+'.'+element.className+(pseudo??''));
    }
    for(const animation of document.getAnimations())if(!Number.isFinite(animation.effect.getTiming().iterations))found.push('unbounded runtime effect');
    return found;
  });
}
// Exercise the animation observer with an independent finite opacity transition.
async function trackPulse(page) {
  await page.evaluate(()=>{
    const animation=document.body.animate([{opacity:1},{opacity:0.99}],{duration:480});
    const record={animation,finished:false,cancelled:false};
    animation.addEventListener('finish',()=>{record.finished=true});
    animation.addEventListener('cancel',()=>{record.cancelled=true});
    window.__pulse=record;
  });
}
// 'ran-out' only when the pulse finished on its own clock (finish event, or play state finished); a cancelled pulse is
// 'cancelled' whether it is observed before or after its deadline; otherwise it is still 'running'.
async function pulseVerdict(page) {
  return page.evaluate(()=>{const r=window.__pulse;if(!r)return 'no-pulse';const state=r.animation.playState;
    if(r.finished||state==='finished')return 'ran-out';
    if(r.cancelled||state==='idle')return 'cancelled';
    return 'running';});
}
// The visible-state gate: the named pulse is still running, or ended on its own clock. Nothing else counts.
function pulseVisible(verdict) {return verdict==='running'||verdict==='ran-out';}
async function finishMotion(page) {
  await page.evaluate(()=>Promise.all(document.getAnimations().map(a=>a.finished.catch(()=>{}))));
}
test('real WebKit callback counts stay zero while idle and on every visibility gate',async({page},info)=>{
  const {send}=await open(page);
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>resolve())));
  expect(await page.evaluate(()=>window.__counts.callbacks)).toBeGreaterThan(0);
  const evidence=[];
  async function count(state) {
    await page.evaluate(()=>window.__resetCounts());
    const before=await page.evaluate(()=>document.getAnimations().map(a=>a.currentTime));
    await sleep(250);
    const actual=await page.evaluate(state=>{
      const animations=document.getAnimations();
      if(state==='document-hidden')window.__hiddenAnimations=new WeakSet(animations);
      const visibleAt=window.__visibleAt;
      return {counts:{...window.__counts},animations:animations.map(a=>{
        const {effect,startTime,playbackRate}=a;
        const keyframes=effect.getKeyframes();
        const {endTime}=effect.getComputedTiming();
        const target=effect.target;
        const properties=[...new Set(keyframes.flatMap(frame=>Object.keys(frame)))]
          .filter(key=>!['offset','computedOffset','easing','composite'].includes(key));
        return {
          playState:a.playState,timing:effect.getTiming(),keyframes,
          element:target&&{tag:target.localName,id:target.id,class:target.getAttribute('class'),role:target.dataset?.role},
          pseudo:effect.pseudoElement,properties,transitionProperty:a.transitionProperty,animationName:a.animationName,
          listedWhileHidden:window.__hiddenAnimations?.has(a),
          visibleAt,startTime,playbackRate,endTime,currentTime:a.currentTime,
          startFromVisibleMs:startTime!=null&&visibleAt!=null?startTime-visibleAt:null,
          endFromVisibleMs:startTime!=null&&visibleAt!=null&&playbackRate>0?startTime+endTime/playbackRate-visibleAt:null,
        };
      })};
    },state);
    expect(actual.counts).toEqual({requests:0,callbacks:0,timeouts:0,intervals:0});
    expect(actual.animations.map(a=>a.playState),state+' '+JSON.stringify(actual.animations)).toEqual([]);
    expect(await infiniteAnimations(page)).toEqual([]);
    evidence.push({state,currentTimeBefore:before,...actual});
  }
  await count('loaded-awaiting-data');
  const initial=currentSample();await display(page,send,initial);
  await finishMotion(page);await count('visible-idle');
  let reading=74;
  async function changed() {
    const data=structuredClone(initial);data.projection.rows[0].accounts[0].windows[0].remainingPercent=reading--;
    expect(await receive(page,send('display',{data}))).toBe(true);
    await finishMotion(page);
  }
  for(const [name,visibility] of [
    ['native-hidden',{visible:false,occluded:false,key:true}],
    ['native-occluded',{visible:true,occluded:true,key:true}],
    ['native-not-key',{visible:true,occluded:false,key:false}],
  ]){
    expect(await receive(page,send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
    await changed();expect(await receive(page,send('visibility',visibility))).toBe(true);await count(name);
  }
  expect(await receive(page,send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
  await changed();await page.evaluate(()=>window.__setHidden(true));await count('document-hidden');
  const opening=await page.evaluate(()=>{
    window.__visibleAt=document.timeline.currentTime;
    window.__setHidden(false);
    // Catch a Deck replay before it can finish and leave WebKit's list.
    return document.getElementById('cockpit').getAnimations().map(a=>a.effect.getKeyframes());
  });
  expect(opening,'visible-again-no-replay: Deck motion at visibility change').toEqual([]);
  await count('visible-again-no-replay');
  await changed();expect(await receive(page,send('clear',{viewRevision:'4'}),'clear')).toBe(true);await count('cleared');
  expect(await receive(page,send('unload',{viewRevision:'4'}))).toBe(true);await count('unloaded');
  expect(await page.evaluate(()=>window.modelPlanCockpit)).toBeUndefined();expect(await page.locator('#cockpit').textContent()).toBe('');
  const path=info.outputPath('callback-counts.json');await mkdir(dirname(path),{recursive:true});
  await writeFile(path,JSON.stringify({profile:'headless WebKit; document.hidden controlled by test',scenarios:evidence},null,2));
  await info.attach('callback-counts',{path,contentType:'application/json'});
});
// Negative control for the gate above, with and without an unrelated animation running in the document: a pulse that
// ends on its own clock passes even when observed late, a pulse cancelled before its deadline fails at any observation
// time, and an unrelated running animation never vouches for a cancelled pulse.
for(const [name,cancel,wait,unrelated,expected] of [
  ['finished on its own clock, observed after its deadline',false,700,false,'ran-out'],
  ['finished on its own clock, unrelated animation still running',false,700,true,'ran-out'],
  ['cancelled before its deadline, observed at once',true,0,false,'cancelled'],
  ['cancelled before its deadline, observed after the deadline',true,700,false,'cancelled'],
  ['cancelled before its deadline, unrelated animation still running',true,0,true,'cancelled'],
  ['cancelled before its deadline, unrelated animation running, observed after the deadline',true,700,true,'cancelled'],
])test('pulse verdict: '+name,async({page})=>{
  const {send}=await open(page);await trackPulse(page);await display(page,send);
  await page.waitForFunction(()=>window.__pulse);
  if(unrelated)await page.evaluate(()=>{window.__other=document.body.animate([{opacity:1},{opacity:0.99}],{duration:60000});});
  if(cancel)await page.evaluate(()=>window.__pulse.animation.cancel());
  if(wait)await sleep(wait);
  const verdict=await pulseVerdict(page);
  expect(verdict).toBe(expected);
  expect(pulseVisible(verdict)).toBe(!cancel);
  // The old document-wide read would call this state fine; the unrelated animation is the reason it must not be used.
  if(unrelated)expect(await page.evaluate(()=>document.getAnimations().map(a=>a.playState))).toContain('running');
});
// Natural completion between two reads: the verdict is one read of the pulse's own tracker, so a pulse that finishes
// after a first look still reads as ran-out at the second.
test('pulse verdict: natural finish between two reads passes',async({page})=>{
  const {send}=await open(page);await trackPulse(page);await display(page,send);
  await page.waitForFunction(()=>window.__pulse);
  const first=await pulseVerdict(page);await sleep(700);const second=await pulseVerdict(page);
  expect(pulseVisible(first)).toBe(true);expect(second).toBe('ran-out');expect(pulseVisible(second)).toBe(true);
});
test('computed animation iteration counts reject infinity, including pseudo-elements',async({page})=>{
  const {send}=await open(page);await display(page,send);
  expect(await infiniteAnimations(page)).toEqual([]);
  // Negative controls prove that the computed-style guard sees both cases,
  // including disabled animations whose iteration declaration is still infinite.
  await page.evaluate(()=>document.body.style.setProperty('animation-iteration-count','infinite','important'));
  expect(await infiniteAnimations(page)).toContain('BODY.'+await page.locator('body').getAttribute('class').then(v=>v??''));
  await page.evaluate(()=>document.body.style.removeProperty('animation-iteration-count'));
  // A same-origin stylesheet meets the page CSP and exercises the pseudo scan.
  await page.route('**/infinite-guard.css',route=>route.fulfill({contentType:'text/css',body:'#cockpit::before{animation-iteration-count:infinite!important}'}));
  const probe=await page.addStyleTag({url:'/infinite-guard.css'});
  const name=await page.locator('#cockpit').evaluate(e=>e.tagName+'.'+e.className);
  expect(await infiniteAnimations(page)).toContain(name+'::before');
  await probe.evaluate(node=>node.remove());
  expect(await infiniteAnimations(page)).toEqual([]);
});
test('identical and timestamp-only deliveries do not restart motion; hidden changes are not queued',async({page})=>{
  await page.clock.setFixedTime(new Date('2026-12-17T14:00:30Z'));
  const {send}=await open(page),initial=currentSample();await display(page,send,initial);
  const started=()=>page.evaluate(()=>window.__started);
  await finishMotion(page);
  await page.evaluate(()=>{
    window.__started=[];
    document.addEventListener('animationstart',event=>window.__started.push(event.animationName));
  });
  expect(await receive(page,send('display',{data:structuredClone(initial)}))).toBe(true);
  const data=structuredClone(initial);
  data.projection.rows[0].accounts[0].observedAt='2026-10-29T12:01:00Z';
  expect(await receive(page,send('display',{data}))).toBe(true);
  await finishMotion(page);
  expect(await started()).toEqual([]);
  expect(await receive(page,send('visibility',{visible:false,occluded:false,key:true}))).toBe(true);
  data.projection.rows[0].accounts[0].windows[0].remainingPercent=73;
  expect(await receive(page,send('display',{data}))).toBe(true);
  expect(await receive(page,send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
  await finishMotion(page);
  expect(await started()).toEqual([]);
  expect(await infiniteAnimations(page)).toEqual([]);
});
test('fixed keyboard-reachable actions have current context; reduced motion leaves no animations running',async({page})=>{
  await page.emulateMedia({reducedMotion:'reduce'});
  const {send}=await open(page,{reduceMotion:true});await display(page,send);
  await page.locator('[data-role=te-range-key]').first().press('Enter');
  const event=await page.evaluate(()=>window.__events.filter(e=>e.type==='action').at(-1));
  expect(event.action).toBe('rangeSelect');expect(event.generation).toBe('41');
  await expect.poll(()=>page.evaluate(()=>document.getAnimations().length),{timeout:1000}).toBe(0);
  const subscription=page.locator('[data-role=te-subscription]').first();await expect(subscription).toBeVisible();await subscription.press('Enter');
  const scopeEvent=await page.evaluate(()=>window.__events.filter(e=>e.type==='action').at(-1));
  expect(scopeEvent.action).toBe('scopeSelect');expect(scopeEvent.key).toBe(sample().projection.rows[0].accounts[0].subscriptionRef);expect(scopeEvent.generation).toBe('41');
  expect(await page.locator('canvas,iframe,embed,object').count()).toBe(0);
  await page.evaluate(()=>window.postMessage({type:'plugin/install',url:'https://example.invalid'},'*'));
  expect(await page.evaluate(()=>window.__events.filter(e=>e.type==='action').length)).toBe(2);
});
