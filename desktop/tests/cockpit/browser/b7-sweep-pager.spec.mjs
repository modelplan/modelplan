// SPDX-License-Identifier: MIT
// b7-sweep-2: D612: the hull page key shows its whole number (not clipped) in both languages and both themes.
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell} from '../fixture.mjs';
import {walkScenarios} from '../walk-fixtures.mjs';

for(const locale of ['en','zh-CN'])for(const theme of ['night','day'])
test('b7-sweep-2 the pager number is not clipped ('+locale+', '+theme+')',async({page})=>{
 await page.addInitScript(()=>{window.webkit={messageHandlers:{cockpit:{postMessage(){}}}};});
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),scenario=walkScenarios().find(s=>s.name==='many');
 for(const raw of [send('load',{appearance:{...appearance,locale,theme},shell,redBelow:25}),send('visibility',{visible:true,occluded:false,key:true}),send('plugins',{plugins:scenario.plugins}),send('display',{data:scenario.data})])
  expect(await page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw)).toBe(true);
 const n=page.locator('.eng-pk-next .eng-pk-n');await expect(n).toHaveText(/^\d+\+?$/);
 const m=await n.evaluate(el=>{const r=document.createRange();r.selectNodeContents(el);const t=r.getBoundingClientRect(),b=el.getBoundingClientRect();return {textW:t.width,boxW:b.width,left:t.left-b.left,right:b.right-t.right,scroll:el.scrollWidth,client:el.clientWidth};});
 console.log(JSON.stringify(m));
 expect(m.scroll,'text fits the box').toBeLessThanOrEqual(m.client);
 expect(m.left).toBeGreaterThanOrEqual(0);expect(m.right).toBeGreaterThanOrEqual(0);
});
