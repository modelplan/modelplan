// SPDX-License-Identifier: MIT
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,sample,shell} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';

for(const locale of ['en','zh-CN'])test(`visual fixture populates the TE subscription and quota readings (${locale})`,async({page})=>{
 await page.clock.setFixedTime(new Date(2026,10,4,12));
 await page.goto('/?skin=te&pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 // This fixture supplies today's readings, not seven-day history.
 expect(await receive(send('load',{appearance:{...appearance,locale},shell:{...shell,range:'today'}}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('display',{data:sample()}))).toBe(true);
 await expect(page.locator('[data-role=te-deck]')).toBeVisible();
 const fixture=visualFixture();
 for(const row of fixture.data.projection.rows){
  Object.assign(row,{state:'fresh',consent:'allowed',expiresAt:null});
  for(const account of row.accounts){
   account.observedAt='2026-11-04T11:59:00Z';
   for(const window of account.windows)window.resetsAt='2026-11-04T14:00:00Z';
  }
 }
 expect(await receive(send('display',{data:fixture.data}))).toBe(true);
 const count=fixture.data.subscriptions.length;
 await expect(page.locator('[data-role=te-subscription]')).toHaveCount(count);
 const rows=page.getByRole('row');
 await expect(rows.filter({hasText:'75'})).toHaveCount(count);
 await expect(rows.filter({hasText:'60'})).toHaveCount(count);
});
