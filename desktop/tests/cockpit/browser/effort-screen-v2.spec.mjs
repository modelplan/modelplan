// SPDX-License-Identifier: MIT
// Supersedes: D165 by D535 (ckp-mfd-33-effort-share.spec.mjs: ability as a share of Max became one absolute chart; the retired "CKP-MFD-52 + D165" tests).
// Supersedes: D177 by D535 (b7-effort-page.test.mjs "D177(3)" relative change: now the cost/ability change figures and gauges of this screen).
// Effort screen v2 (handoff effort-screen-v2, owner-approved 2026-12-02; D516, D519, D535; CKP-MFD-33, CKP-MFD-50..54, CKP-FAD-18).
// The right-hand big screen of a fader trial: the Sol 6.1 scenario of the handoff (running at High, ★ Med) through the built page.
// High -> trial Med reads cost -34 % and ability -7 %, the gauges ~36 % -> 23 % and ~90 % -> 84 % of Max, the chart readout 39.8 / $0.248;
// hovering or focusing XHigh shows 46.0 / $0.630 while the trial stays Med; Esc puts the selected reading back.
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {mkdirSync} from 'node:fs';
import {appearance,commands,pageId,shell,excludePortholeFlicker} from '../fixture.mjs';
import {build13Profile} from '../build13-fixture.mjs';

test.beforeEach(async({page})=>excludePortholeFlicker(page));
async function open(page,{locale='en',theme='night',height=890,edit=null}={}){
 await page.setViewportSize({width:636,height});
 await page.addInitScript(()=>{window.webkit={messageHandlers:{cockpit:{postMessage(){}}}};});
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance:{...appearance,locale,theme},shell:{...shell,tier:'tall'},redBelow:25}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 const data=build13Profile();edit?.(data);
 expect(await receive(send('display',{data}))).toBe(true);
 return {send,receive};
}
async function openSol(page){
 await page.locator('.fd-ch:not(.empty)').filter({hasText:'Sol'}).first().locator('.fd-strip').click();
 const screen=page.locator('[data-role=screen-page][data-page-id=compare]');await expect(screen).toBeVisible();
 await expect(screen.locator('.mfd-title')).toContainText('Sol 6.1');
 return screen;
}
const shown=screen=>screen.locator('.er-r:visible');
const near=(a,b,eps=.006)=>expect(Math.abs(a-b),a+' ≈ '+b).toBeLessThan(eps);
const gaugeV=(screen,k)=>screen.locator('svg.eg[data-k="'+k+'"]').evaluate(svg=>{const v=s=>svg.querySelector(s)?Number(svg.querySelector(s).getAttribute('data-v')):null;return {cur:v('.eg-cur'),trial:v('.eg-try'),rec:v('.eg-rec')};});

test('Sol 6.1 idle: the current High alone, no change figures yet, one reading for the current effort',async({page})=>{
 await open(page);
 const screen=await openSol(page);
 await expect(screen.locator('.mfd-title')).toHaveText('Effort · Sol 6.1');
 await expect(screen.locator('.er-now')).toHaveText('Now High');await expect(screen.locator('.er-try')).toHaveCount(0);
 await expect(screen.locator('.er-d')).toHaveText(['—','—']);
 await expect(shown(screen)).toHaveCount(1);
 await expect(shown(screen).locator('.er-id')).toHaveText('Now High');
 await expect(shown(screen).locator('.er-a')).toHaveText('42.8');await expect(shown(screen).locator('.er-p')).toHaveText('$0.375');
 const a=await gaugeV(screen,'abl'),c=await gaugeV(screen,'cost');
 near(a.cur,42.8/47.5);near(c.cur,.375/1.056);expect(a.trial).toBeNull();near(a.rec,39.8/47.5);near(c.rec,.248/1.056);
 await expect(screen.locator('.er-c-cost .ev')).toHaveText(['36%']);await expect(screen.locator('.er-c-abl .ev')).toHaveText(['90%']);
 await expect(screen.locator('.cmp-status')).toHaveText('Session on High');
});

test('Sol 6.1: High -> trial Med reads -34 % and -7 %, 36 % -> 23 % and 90 % -> 84 % of Max, 39.8 and $0.248',async({page})=>{
 await open(page);
 const screen=await openSol(page);
 await screen.locator('.lad[data-hover="Med"]').click();
 await expect(screen.locator('.er-sw')).toHaveText('Now High→Try Med');
 await expect(screen.locator('.er-d')).toHaveText(['−34%','−7%']);
 // both big numbers: 18 px, weight 600, the same foreground; the percent sign is 13 px
 for(const d of await screen.locator('.er-d').all()){
  expect(await d.evaluate(e=>{const s=getComputedStyle(e),u=getComputedStyle(e.querySelector('small'));return [s.fontSize,s.fontWeight,u.fontSize].join(' ');})).toBe('18px 600 13px');
 }
 expect(await screen.locator('.er-d').evaluateAll(e=>new Set(e.map(x=>getComputedStyle(x).color)).size)).toBe(1);
 await expect(screen.locator('.er-c-cost .eg-n')).toHaveText('of Max36%→23%');await expect(screen.locator('.er-c-abl .eg-n')).toHaveText('of Max90%→84%');
 const a=await gaugeV(screen,'abl'),c=await gaugeV(screen,'cost');
 near(a.cur,42.8/47.5);near(a.trial,39.8/47.5);near(c.cur,.375/1.056);near(c.trial,.248/1.056);
 expect(Math.round(c.cur*100)).toBe(36);expect(Math.round(c.trial*100)).toBe(23);expect(Math.round(a.cur*100)).toBe(90);expect(Math.round(a.trial*100)).toBe(84);
 // the gauge: 14 px tall, the current lane above the trial lane (5 px each), the trial in blue
 const geo=await screen.locator('svg.eg[data-k="abl"]').evaluate(svg=>{const r=s=>svg.querySelector(s).getBoundingClientRect(),g=svg.getBoundingClientRect();return {h:g.height,cur:[r('.eg-cur').top-g.top,r('.eg-cur').height],trial:[r('.eg-try').top-g.top,r('.eg-try').height],trialFill:getComputedStyle(svg.querySelector('.eg-try')).fill};});
 expect(geo.h).toBe(14);expect(geo.cur).toEqual([1,5]);expect(geo.trial).toEqual([8,5]);
 // the reading line: the trial, its ability index and its cost per task
 await expect(shown(screen)).toHaveCount(1);
 await expect(shown(screen).locator('.er-id')).toHaveText('Try ★Med · Rec');await expect(shown(screen).locator('.er-a')).toHaveText('39.8');await expect(shown(screen).locator('.er-p')).toHaveText('$0.248');
 await expect(screen.locator('.lad.try')).toHaveText('★Med');await expect(screen.locator('.lad.cur')).toHaveText('High');
 await expect(screen.locator('.cmp-status')).toHaveText('Trial · session on High');
 // ONE chart: ability on the left axis from zero, cost per task on the right axis from zero
 await expect(screen.locator('svg.cmp-chart')).toHaveCount(1);
 await expect(screen.locator('svg.cmp-chart .pc-tick-l')).toHaveText(['0','25','50','$0.0','$0.5','$1.0','$1.5']);
 await expect(screen.locator('svg.cmp-chart .pc-star[data-role="rec"]')).toHaveCount(1);
 await expect(screen.locator('svg.cmp-chart .pc-band-trial')).toHaveAttribute('data-effort','Med');
});

test('Sol 6.1: hovering XHigh shows 46.0 and $0.630 while the trial stays Med; leaving, Esc and focus',async({page})=>{
 await open(page);
 const screen=await openSol(page);
 await screen.locator('.lad[data-hover="Med"]').click();
 await screen.locator('.lad[data-hover="XHigh"]').hover();
 await expect(shown(screen)).toHaveCount(1);
 await expect(shown(screen).locator('.er-id')).toHaveText('View XHigh');await expect(shown(screen).locator('.er-a')).toHaveText('46.0');await expect(shown(screen).locator('.er-p')).toHaveText('$0.630');
 // the selection is untouched: title row, change figures, blue column, effort keys
 await expect(screen.locator('.er-sw')).toHaveText('Now High→Try Med');await expect(screen.locator('.er-d')).toHaveText(['−34%','−7%']);
 await expect(screen.locator('.lad.try')).toHaveText('★Med');await expect(screen.locator('svg.cmp-chart .pc-band-trial')).toHaveAttribute('data-effort','Med');
 // the neutral dashed indicator is on XHigh only, and drawn at the XHigh points
 await expect(screen.locator('svg.cmp-chart .er-hv.hot')).toHaveAttribute('data-effort','XHigh');await expect(screen.locator('svg.cmp-chart .er-hv.hot')).toHaveCount(1);
 // sweeping across the chart columns follows the pointer
 const box=await screen.locator('svg.cmp-chart .pc-hit[data-hover="High"]').boundingBox();
 await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
 await expect(shown(screen).locator('.er-id')).toHaveText('View High');await expect(shown(screen).locator('.er-a')).toHaveText('42.8');await expect(shown(screen).locator('.er-p')).toHaveText('$0.375');
 // looking at the selected effort itself is no temporary view: no dashed indicator, no outline on its key
 await screen.locator('.lad[data-hover="Med"]').hover();
 await expect(screen.locator('svg.cmp-chart .er-hv.hot')).toHaveCount(0);await expect(screen.locator('.lad.hot')).toHaveCount(0);await expect(shown(screen).locator('.er-id')).toHaveText('Try ★Med · Rec');
 // leaving the page restores the selected reading
 await page.mouse.move(2,2);
 await expect(shown(screen).locator('.er-id')).toHaveText('Try ★Med · Rec');await expect(shown(screen).locator('.er-a')).toHaveText('39.8');
 // keyboard focus on a key is a view, Esc puts the reading back and keeps the trial and the screen
 await screen.locator('.lad[data-hover="XHigh"]').focus();
 await expect(shown(screen).locator('.er-id')).toHaveText('View XHigh');await expect(shown(screen).locator('.er-a')).toHaveText('46.0');
 await page.keyboard.press('Escape');
 await expect(shown(screen).locator('.er-id')).toHaveText('Try ★Med · Rec');await expect(screen).toBeVisible();await expect(screen.locator('.lad.try')).toHaveText('★Med');
 // Enter on a focused key tries it (and the key keeps the keyboard focus through the redraw)
 await screen.locator('.lad[data-hover="XHigh"]').focus();await page.keyboard.press('Enter');
 await expect(screen.locator('.lad.try')).toHaveText('XHigh');await expect(screen.locator('.er-d')).toHaveText(['+68%','+7%']);
 await expect(page.locator('[data-role=screen-page][data-page-id=compare] .lad[data-hover="XHigh"]')).toBeFocused();
});

test('every text on the screen is at least 10 px and nothing is clipped, in both languages and themes',async({page})=>{
 for(const [locale,theme] of [['zh-CN','night'],['en','night'],['zh-CN','day'],['en','day']]){
  await open(page,{locale,theme});
  const screen=await openSol(page);await screen.locator('.lad[data-hover="Med"]').click();
  const bad=await screen.evaluate(root=>{const out=[],box=root.getBoundingClientRect();
   for(const e of root.querySelectorAll('*')){const own=[...e.childNodes].some(n=>n.nodeType===3&&n.textContent.trim());if(!own)continue;
    const s=getComputedStyle(e),size=parseFloat(s.fontSize);if(size<10)out.push(['small',e.className.baseVal??e.className,e.textContent.trim().slice(0,20),size]);
    const r=e.getBoundingClientRect();if(r.width&&(r.right>box.right+.5||r.left<box.left-.5||r.bottom>box.bottom+.5))out.push(['outside',e.className.baseVal??e.className,e.textContent.trim().slice(0,20)]);
    if(e.scrollWidth>e.clientWidth+1&&s.overflow!=='visible'&&e.clientWidth>0&&!e.closest('svg'))out.push(['clipped',e.className,e.textContent.trim().slice(0,20)]);}
   return out;});
  expect(bad,locale+' '+theme).toEqual([]);
 }
});

// Renders for the owner (not an assertion): EFFORT_RENDER_DIR=/path node ... playwright test effort-screen-v2
test('renders: night and day, zh and en, at the default window size',async({page})=>{
 test.skip(!process.env.EFFORT_RENDER_DIR,'set EFFORT_RENDER_DIR to write the renders');
 mkdirSync(process.env.EFFORT_RENDER_DIR,{recursive:true});
 for(const [locale,theme] of [['zh-CN','night'],['en','night'],['zh-CN','day'],['en','day']]){
  await open(page,{locale,theme});
  const screen=await openSol(page);await screen.locator('.lad[data-hover="Med"]').click();
  await page.mouse.move(2,2);
  const tag=(locale==='en'?'en':'zh')+'-'+theme;
  await page.screenshot({path:process.env.EFFORT_RENDER_DIR+'/trial-med-'+tag+'.png'});
  await screen.screenshot({path:process.env.EFFORT_RENDER_DIR+'/screen-trial-med-'+tag+'.png'});
  await screen.locator('.lad[data-hover="XHigh"]').hover();
  await screen.screenshot({path:process.env.EFFORT_RENDER_DIR+'/screen-hover-xhigh-'+tag+'.png'});
 }
});
