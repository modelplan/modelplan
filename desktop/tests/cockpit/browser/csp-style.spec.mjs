// SPDX-License-Identifier: MIT
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell} from '../fixture.mjs';
import {walkScenarios} from '../walk-fixtures.mjs';

test('cockpit rendering and navigation emit no inline-style CSP violations',async({page})=>{
 const violations=[];
 page.on('console',m=>{if(m.type()==='error'&&m.text().includes('Refused to apply a stylesheet'))violations.push(m.text());});
 await page.addInitScript(()=>{window.webkit={messageHandlers:{cockpit:{postMessage(){}}}};});
 await page.goto('/?skin=te&pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),scenario=walkScenarios().find(x=>x.name==='many');
 for(const raw of [send('load',{appearance,shell,redBelow:25}),send('visibility',{visible:true,occluded:false,key:true}),send('display',{data:scenario.data})])
  expect(await page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw)).toBe(true);
 const keys=page.locator('#cockpit button:visible'),count=await keys.count();
 expect(count).toBeGreaterThan(4);
 // Press every key the deck shows; a press may replace the set, so each index is looked up again.
 for(let i=0;i<count;i++){const key=keys.nth(i);if(await key.isVisible()&&await key.isEnabled())await key.click({timeout:1000}).catch(()=>{});}
 await page.waitForTimeout(100);expect(violations).toEqual([]);
});
