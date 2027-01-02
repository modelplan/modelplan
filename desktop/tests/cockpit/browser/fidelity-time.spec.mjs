// SPDX-License-Identifier: MIT
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,currentSample,pageId,shell} from '../fixture.mjs';
test('subscription reset uses the last supplied clock for future and past',async({page})=>{
 const now=new Date(2026,10,4,10,0).getTime(),data=currentSample();
 await page.clock.setFixedTime(new Date(now));
 for(const row of data.projection.rows)for(const account of row.accounts){
  account.freshUntil=new Date(now+86400000).toISOString();
  Object.assign(row,{state:'fresh',consent:'allowed',expiresAt:account.freshUntil});
  account.observedAt=new Date(now-120000).toISOString();
  for(const w of account.windows){w.current=true;w.validUntil=account.freshUntil;w.resetsAt=new Date(now+138*60000).toISOString();}
 }
 await page.goto('/?skin=te&pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance,shell}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('display',{data}))).toBe(true);
 expect(await receive(send('tick',{nowUnixMs:String(now),reason:'clockChange'}))).toBe(true);
 const first=page.locator('.te-quota-home-row').first();
 const countdown=first.locator('[data-role=quota-value] small');
 await expect(countdown.first()).toHaveText('in 2h 18m');
 expect(await receive(send('tick',{nowUnixMs:String(now+136*60000),reason:'clockChange'}))).toBe(true);
 await expect(countdown.first()).toHaveText('in 2m');
 expect(await receive(send('tick',{nowUnixMs:String(now+140*60000),reason:'clockChange'}))).toBe(true);
 // TE drops an elapsed reset instead of projecting a fresh countdown.
 await expect(first).not.toContainText(/\bin /i);
 await expect(first).toContainText('75%');
 // Page interactions must keep the supplied tick time, not consult the host clock.
 await page.getByRole('button',{name:'Today',exact:true}).click();
 await expect(page.locator('[data-role=quota-tape]')).toHaveAttribute('data-range','today');
 await expect(first).not.toContainText(/\bin /i);
 await expect(first).toContainText('75%');
});
