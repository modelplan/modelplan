// SPDX-License-Identifier: MIT
// b7-owner-19: every scope key x every MFD page tab x every range key, clicked on one page load.
// Each click must make the tab active and leave the page with visible content (no blank page, no error).
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {walkScenarios,WALK_CLOCK} from '../walk-fixtures.mjs';
import {appearance,commands,pageId,shell,currentSample,excludePortholeFlicker} from '../fixture.mjs';

test.beforeEach(async({page})=>excludePortholeFlicker(page));
test.use({timezoneId:'UTC'});

for(const scenario of walkScenarios(WALK_CLOCK).filter(s=>(s.data??s.afterLoading)&&s.name!=='empty'))test(`b7-owner-19 scope x tab x range walk: ${scenario.name}`,async({page})=>{
 test.setTimeout(120000);
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.addInitScript(()=>{window.webkit={messageHandlers:{cockpit:{postMessage(){}}}};});
 await page.clock.setFixedTime(new Date(WALK_CLOCK));await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance:{...appearance,locale:'zh-CN'},shell,redBelow:25}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('plugins',{plugins:scenario.plugins}))).toBe(true);
 expect(await receive(send('display',{data:scenario.data??scenario.afterLoading}))).toBe(true);
 const scopes=[...(await page.locator('.eng-krow [data-all]').count()?['all']:[]),...await page.locator('.eng-keys .ek[data-sub]').evaluateAll(k=>k.map(b=>b.dataset.sub))];
 const tabs=await page.locator('.mfd-pk .pk').evaluateAll(k=>k.map(b=>b.dataset.mfd));
 const ranges=await page.locator('[data-range-key]').evaluateAll(k=>k.map(b=>b.dataset.rangeKey));
 expect(tabs).toHaveLength(5);expect(ranges).toHaveLength(3);
 let cases=0;
 for(const scope of scopes){
  const key=scope==='all'?page.locator('.eng-krow [data-all]'):page.locator(`.eng-keys .ek[data-sub="${scope}"]`);
  await key.click();
  for(const range of ranges){
   await page.locator(`[data-range-key="${range}"]`).click();
   for(const tab of tabs){
    const label=`scope ${scope} range ${range} tab ${tab}`;
    await page.locator(`.mfd-pk .pk[data-mfd="${tab}"]`).click();
    const state=await page.evaluate(tab=>{
     const pk=document.querySelector(`.mfd-pk .pk[data-mfd="${tab}"]`),page=document.querySelector('.mfd-page');
     const r=page?.getBoundingClientRect();
     return {active:pk.classList.contains('on')||pk.getAttribute('aria-pressed')==='true'||pk.getAttribute('aria-selected')==='true'||pk.getAttribute('aria-current')==='page',
      hasPage:!!page,w:r?.width??0,h:r?.height??0,text:(page?.innerText??'').trim().length,shown:page?[...page.querySelectorAll('*')].filter(e=>{const c=e.getBoundingClientRect();return c.width>0&&c.height>0&&c.left>=r.left-1&&c.top>=r.top-1&&c.right<=r.right+1&&c.bottom<=r.bottom+1&&(e.textContent??'').trim().length>0&&!e.closest('[hidden]');}).length:0,visible:page?getComputedStyle(page).visibility!=='hidden'&&getComputedStyle(page).display!=='none':false};
    },tab);
    expect(state.hasPage,label+': a page is shown').toBe(true);
    expect(state.visible&&state.w>0&&state.h>0,label+': page has a box').toBe(true);
    expect(state.text,label+': page has visible text').toBeGreaterThan(0);
    expect(state.shown,label+': some content is drawn inside the page box').toBeGreaterThan(0);
    expect(state.active,label+': tab is active').toBe(true);
    cases++;
   }
  }
 }
 expect(cases).toBe(scopes.length*ranges.length*tabs.length);
 expect(errors).toEqual([]);
});
