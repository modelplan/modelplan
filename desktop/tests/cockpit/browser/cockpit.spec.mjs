// SPDX-License-Identifier: MIT
import { test,expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance,commands,pageId,sample,currentSample,shell,excludePortholeFlicker } from '../fixture.mjs';
test.beforeEach(async({page})=>excludePortholeFlicker(page));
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
    window.webkit={messageHandlers:{cockpit:{postMessage(raw){const message=JSON.parse(raw);window.__events.push({...message,privateAtClear:message.type==='cleared'?document.querySelector('.private-content').textContent:null});}}}};
    window.__resetCounts=()=>Object.keys(counts).forEach(key=>counts[key]=0);
    // Real browser callbacks/timing; only document.hidden is controlled because
    // headless WebKit has no native occlusion/key window. Not an OS visibility proof.
    window.__setHidden=value=>{Object.defineProperty(document,'hidden',{configurable:true,get:()=>value});document.dispatchEvent(new Event('visibilitychange'));};
  });
  await page.goto('/?pageId='+pageId);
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
  await expect(page.locator('.ck-eng')).toContainText('PRIVATE-CANARY');
  expect(await page.evaluate(()=>window.__xss)).toBeUndefined();
  expect(await page.locator('.private-content img').count()).toBe(0);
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
// The lamp pulse, tracked from the moment the page starts it (a class change seen by a MutationObserver, before any
// frame): its timing, and how it ended. A starved runner can run the 480 ms motion out between two evaluates, so the
// outcome comes from the animation's own finish/cancel events and play state, never from a missing list entry.
async function trackPulse(page) {
  await page.evaluate(()=>{new MutationObserver(()=>{
    const a=document.getAnimations().find(x=>x.animationName==='cockpit-state-pulse');
    if(!a||window.__pulse)return;
    const r={animation:a,finished:false,cancelled:false,info:{timing:{...a.effect.getTiming()},keyframes:a.effect.getKeyframes(),easing:getComputedStyle(document.querySelector('.activity')).animationTimingFunction}};
    a.addEventListener('finish',()=>{r.finished=true});a.addEventListener('cancel',()=>{r.cancelled=true});
    window.__pulse=r;
  }).observe(document.body,{subtree:true,attributes:true,attributeFilter:['class']});});
}
// 'ran-out' only when the pulse finished on its own clock (finish event, or play state finished); a cancelled pulse is
// 'cancelled' whether it is observed before or after its deadline; otherwise it is still 'running'.
async function pulseVerdict(page) {
  return page.evaluate(()=>{const r=window.__pulse;if(!r)return 'no-pulse';const state=r.animation.playState;
    if(r.finished||state==='finished')return 'ran-out';
    if(r.cancelled||state==='idle')return 'cancelled';
    return 'running';});
}
async function finishMotion(page) {
  await page.evaluate(()=>Promise.all(document.getAnimations().map(a=>a.finished.catch(()=>{}))));
}
test('real WebKit callback counts stay zero; finite opacity motion stops on every visibility gate',async({page},info)=>{
  const {send}=await open(page);
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>resolve())));
  expect(await page.evaluate(()=>window.__counts.callbacks)).toBeGreaterThan(0);
  const evidence=[];
  async function count(state,expected) {
    await page.evaluate(()=>window.__resetCounts());
    const before=await page.evaluate(()=>document.getAnimations().map(a=>a.currentTime));
    await sleep(250);
    // A starved CI runner can stretch the fixed 250 ms wait past the 480 ms motion. The pulse may then be gone from the list
    // only if it finished on its own clock; one that was cancelled (or never ran) is a failed gate at any observation time.
    const verdict=expected.length>0?await pulseVerdict(page):null;
    const actual=await page.evaluate(()=>({counts:{...window.__counts},animations:document.getAnimations().map(a=>({playState:a.playState,timing:a.effect.getTiming(),keyframes:a.effect.getKeyframes()}))}));
    expect(actual.counts).toEqual({requests:0,callbacks:0,timeouts:0,intervals:0});
    // Ended on its own clock: gone from the list, or still listed as finished until a frame updates style.
    const states=actual.animations.map(a=>a.playState),ranOut=verdict==='ran-out'&&states.every(state=>state==='finished');
    expect(ranOut?'ran-out':states).toEqual(ranOut?'ran-out':expected);
    expect(await infiniteAnimations(page)).toEqual([]);
    evidence.push({state,currentTimeBefore:before,pulse:verdict,...actual});
  }
  await count('loaded-awaiting-data',[]);
  // Read the pulse's timing when the page starts it (class change, before any frame), not from getAnimations() some
  // evaluates later: a starved runner can run the 480 ms motion out, or list another animation first, in that gap.
  await trackPulse(page);
  const initial=currentSample();await display(page,send,initial);
  await page.waitForFunction(()=>window.__pulse);
  const {timing:pulseTiming,keyframes:frames,easing}=await page.evaluate(()=>window.__pulse.info);
  const timing={...pulseTiming,easing};
  expect(timing.iterations).toBe(2);expect(timing.duration).toBe(240);
  // CSS easing applies per keyframe interval, not across the whole iteration.
  for(let i=0;i<frames.length-1;i++){
    const steps=Number(frames[i].easing.match(/steps\((\d+)/)[1]);
    const seconds=(frames[i+1].computedOffset-frames[i].computedOffset)*timing.duration/1000;
    expect(steps/seconds).toBeLessThanOrEqual(30);
  }
  expect(frames.every(frame=>Object.keys(frame).every(key=>['offset','computedOffset','easing','composite','opacity'].includes(key)))).toBe(true);
  await count('ready-key-visible',['running']);
  await finishMotion(page);await count('visible-idle',[]);
  let reading=74;
  async function changed() {
    const data=structuredClone(initial);data.projection.rows[0].accounts[0].windows[0].remainingPercent=reading--;
    expect(await receive(page,send('display',{data}))).toBe(true);
    expect(await page.evaluate(()=>document.getAnimations().map(a=>a.playState))).toEqual(['running']);
  }
  for(const [name,visibility] of [
    ['native-hidden',{visible:false,occluded:false,key:true}],
    ['native-occluded',{visible:true,occluded:true,key:true}],
    ['native-not-key',{visible:true,occluded:false,key:false}],
  ]){
    expect(await receive(page,send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
    await changed();expect(await receive(page,send('visibility',visibility))).toBe(true);await count(name,[]);
  }
  expect(await receive(page,send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
  await changed();await page.evaluate(()=>window.__setHidden(true));await count('document-hidden',[]);
  await page.evaluate(()=>window.__setHidden(false));await count('visible-again-no-replay',[]);
  await changed();expect(await receive(page,send('clear',{viewRevision:'4'}),'clear')).toBe(true);await count('cleared',[]);
  expect(await receive(page,send('unload',{viewRevision:'4'}))).toBe(true);await count('unloaded',[]);
  expect(await page.evaluate(()=>window.modelPlanCockpit)).toBeUndefined();expect(await page.locator('#cockpit').textContent()).toBe('');
  const path=info.outputPath('callback-counts.json');await mkdir(dirname(path),{recursive:true});
  await writeFile(path,JSON.stringify({profile:'headless WebKit; document.hidden controlled by test',scenarios:evidence},null,2));
  await info.attach('callback-counts',{path,contentType:'application/json'});
});
// Negative control for the gate above: a pulse that ends on its own clock passes even when it is observed late, a pulse
// cancelled before its deadline fails, and it fails when it is observed after the deadline too.
for(const [name,cancel,wait,expected] of [
  ['finished on its own clock, observed after its deadline',false,700,'ran-out'],
  ['cancelled before its deadline, observed at once',true,0,'cancelled'],
  ['cancelled before its deadline, observed after the deadline',true,700,'cancelled'],
])test('pulse verdict: '+name,async({page})=>{
  const {send}=await open(page);await trackPulse(page);await display(page,send);
  await page.waitForFunction(()=>window.__pulse);
  if(cancel)await page.evaluate(()=>window.__pulse.animation.cancel());
  if(wait)await sleep(wait);
  expect(await pulseVerdict(page)).toBe(expected);
});
test('computed animation iteration counts reject infinity, including pseudo-elements',async({page})=>{
  const {send}=await open(page);await display(page,send);
  expect(await infiniteAnimations(page)).toEqual([]);
  // Negative controls prove that the computed-style guard sees both cases,
  // including disabled animations whose iteration declaration is still infinite.
  await page.evaluate(()=>document.body.style.setProperty('animation-iteration-count','infinite','important'));
  expect(await infiniteAnimations(page)).toContain('BODY.r1');
  await page.evaluate(()=>document.body.style.removeProperty('animation-iteration-count'));
  // A same-origin stylesheet meets the page CSP and exercises the pseudo scan.
  await page.route('**/infinite-guard.css',route=>route.fulfill({contentType:'text/css',body:'#cockpit::before{animation-iteration-count:infinite!important}'}));
  const probe=await page.addStyleTag({url:'/infinite-guard.css'});
  expect(await infiniteAnimations(page)).toContain('DIV.ck private-content::before');
  await probe.evaluate(node=>node.remove());
  expect(await infiniteAnimations(page)).toEqual([]);
});
test('identical and timestamp-only deliveries do not restart motion; hidden changes are not queued',async({page})=>{
  const {send}=await open(page),initial=currentSample();await display(page,send,initial);
  // Compare animation identities, not counts: a finished animation can linger in getAnimations() until a frame
  // updates style (slow CI), which says nothing about motion restarting. Only a never-seen or still-active
  // animation counts as motion.
  const seen=()=>page.evaluate(()=>{window.__seenAnims=new Set([...(window.__seenAnims||[]),...document.getAnimations()]);});
  // Only the lamp pulse is the motion under test; an unrelated transition that starts late must not read as a restart.
  const fresh=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(
    document.getAnimations().filter(a=>a.animationName==='cockpit-state-pulse'&&(!window.__seenAnims.has(a)||a.playState!=='finished')).length)))));
  // A started pulse is the class the page adds to the lamp, seen by a MutationObserver (microtask, no frame needed).
  // Counting getAnimations() alone races the 480 ms motion: on a slow runner a new pulse can finish and leave the list
  // before the two frames of fresh() have passed, which reads as "no motion started".
  await page.evaluate(()=>{window.__pulses=0;new MutationObserver(records=>{for(const r of records)
    if(r.target.classList.contains('state-pulse')&&!(r.oldValue||'').split(/\s+/).includes('state-pulse'))window.__pulses++;})
    .observe(document.body,{subtree:true,attributes:true,attributeFilter:['class'],attributeOldValue:true});});
  const pulses=()=>page.evaluate(()=>window.__pulses);
  const settle=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  await page.evaluate(()=>window.__firstPulse=document.getAnimations()[0]);
  await seen();
  expect(await receive(page,send('display',{data:structuredClone(initial)}))).toBe(true);
  expect(await page.evaluate(()=>document.getAnimations()[0]===window.__firstPulse)).toBe(true);
  await settle();expect(await pulses()).toBe(0);
  await finishMotion(page);
  const data=structuredClone(initial);data.projection.rows[0].accounts[0].observedAt='2026-10-29T12:01:00Z';
  expect(await receive(page,send('display',{data}))).toBe(true);
  expect(await fresh()).toBe(0);expect(await pulses()).toBe(0);
  data.projection.rows[0].accounts[0].windows[0].remainingPercent=74;
  expect(await receive(page,send('display',{data}))).toBe(true);
  // Wait for the condition (one pulse started), then let two frames pass to show it is not restarted a second time.
  await page.waitForFunction(()=>window.__pulses>=1);await settle();
  expect(await pulses()).toBe(1);
  await seen();
  expect(await receive(page,send('visibility',{visible:false,occluded:false,key:true}))).toBe(true);
  data.projection.rows[0].accounts[0].windows[0].remainingPercent=73;
  expect(await receive(page,send('display',{data}))).toBe(true);
  expect(await receive(page,send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
  expect(await fresh()).toBe(0);expect(await pulses()).toBe(1);
  expect(await infiniteAnimations(page)).toEqual([]);
});
test('fixed keyboard-reachable actions have current context; reduced motion has no animations',async({page})=>{
  await page.emulateMedia({reducedMotion:'reduce'});
  const {send}=await open(page);await display(page,send);
  await page.getByRole('button',{name:'Settings',exact:true}).focus();await page.keyboard.press('Enter');
  const event=await page.evaluate(()=>window.__events.filter(e=>e.type==='action').at(-1));
  expect(event.action).toBe('openSettings');expect(event.generation).toBe('41');
  expect(await page.evaluate(()=>document.getAnimations().length)).toBe(0);
  const subscription=page.getByRole('button',{name:/^Codex · Shortcut key 1$/});await expect(subscription).toBeVisible();await subscription.focus();await page.keyboard.press('Enter');
  const scopeEvent=await page.evaluate(()=>window.__events.filter(e=>e.type==='action').at(-1));
  expect(scopeEvent.action).toBe('scopeSelect');expect(scopeEvent.key).toBe(sample().projection.rows[0].accounts[0].subscriptionRef);expect(scopeEvent.generation).toBe('41');
  expect(await page.locator('svg,canvas,img').count()).toBe(0);
  await page.evaluate(()=>window.postMessage({type:'plugin/install',url:'https://example.invalid'},'*'));
  expect(await page.evaluate(()=>window.__events.filter(e=>e.type==='action').length)).toBe(2);
});
// D489: the four full-* scenes moved to visual-scenes.spec.mjs; CI diffs the PR's base and head renders of them
// (desktop/tests/cockpit/visual-diff.mjs) instead of comparing against committed baseline images.
