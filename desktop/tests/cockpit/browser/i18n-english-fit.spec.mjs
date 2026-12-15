// SPDX-License-Identifier: MIT
// D18 / D516: the shipped English copy fits at 100 % on every cockpit page, in both scopes, and the fix for SET-9-40's
// English half: a 40 %-longer English keeps the page-key labels and the record strip's status word inside their boxes.
// I18N_SHOTS=<dir> also writes a screenshot of each page for the owner. Synthetic data only.
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {mkdirSync} from 'node:fs';
import {appearance,commands,pageId,shell} from '../fixture.mjs';
import {build13Profile} from '../build13-fixture.mjs';
import {usePseudoLong} from '../pseudo-long.mjs';

const shots=process.env.I18N_SHOTS;
async function open(page,{pseudo=false,locale='en'}={}) {
 if(pseudo)await usePseudoLong(page);
 await page.addInitScript(()=>{window.webkit={messageHandlers:{cockpit:{postMessage(){}}}};});
 await page.clock.setFixedTime(new Date('2026-11-04T12:00:00Z'));
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance:{...appearance,locale,reduceMotion:true},shell:{...shell,tier:'tall'},redBelow:25}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('display',{data:build13Profile()}))).toBe(true);
}
const clipped=page=>page.locator('#cockpit').evaluate(root=>[...root.querySelectorAll('*')].filter(e=>!e.children.length&&e.textContent.trim()&&e.getClientRects().length&&(e.scrollWidth>e.clientWidth+1||e.scrollHeight>e.clientHeight+1)).map(e=>(e.className&&e.className.baseVal===undefined?e.className:e.tagName)+':'+e.textContent.trim()));
// Sub-pixel overflow that is not English copy and is the same in zh-CN: the ALERT lamp, the range toggles, the empty-bay dash
// glyph and the plan page's "Session" caption measure 1-2 px over their box.
const baseline=x=>/:SPAN:ALERT$|:on:|:bay-dash:|:lbl:Session$/.test(x);
const PAGES=['overview','subscriptions','models','where','calendar'];

test('English at 100 %: no label is clipped on any page, all subscriptions and one subscription',async({page})=>{
 await page.setViewportSize({width:636,height:890});
 await open(page);
 if(shots)mkdirSync(shots,{recursive:true});
 const bad=[];
 for(const scope of ['all','member']){
  if(scope==='member')await page.locator('.eng-keys [data-role=scope-key][data-sub]').first().click();else await page.locator('.ek-all').click();
  for(let i=0;i<5;i++){
   await page.locator('.mfd-pk .pk').nth(i).click();
   bad.push(...(await clipped(page)).map(x=>scope+':'+PAGES[i]+':'+x));
   if(shots)await page.locator('#cockpit').screenshot({path:`${shots}/cockpit-${PAGES[i]}-${scope}-en.png`});
  }
 }
 if(shots){
  // The small card of the lever (the widget-style card on the faders) idle, and with a trial up.
  const card=page.locator('.fd-ch:not(.empty)').first();
  await card.screenshot({path:`${shots}/cockpit-card-en.png`});
  await card.locator('.fd-strip').click();await page.locator('.cmp-lad [data-mfd="try:Low"]').click();
  await card.screenshot({path:`${shots}/cockpit-card-trial-en.png`});
  await page.locator('#cockpit').screenshot({path:`${shots}/cockpit-effort-compare-en.png`});
 }
 expect(bad.filter(x=>!baseline(x))).toEqual([]);
});

test('English 40 % longer: the page-key labels and the record strip status word stay inside their boxes (SET-9-40)',async({page})=>{
 await page.setViewportSize({width:636,height:890});
 await open(page,{pseudo:true});
 const bad=[];
 for(const scope of ['all','member']){
  if(scope==='member')await page.locator('.eng-keys [data-role=scope-key][data-sub]').first().click();else await page.locator('.ek-all').click();
  for(let i=0;i<5;i++){
   await page.locator('.mfd-pk .pk').nth(i).click();
   bad.push(...(await clipped(page)).filter(x=>/pk|t-live/.test(x)).map(x=>scope+':'+i+':'+x));
  }
 }
 expect(bad).toEqual([]);
});
