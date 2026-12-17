// SPDX-License-Identifier: MIT
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,currentSample,pageId,shell} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';

// D667 (owner 2026-12-09): the red line no longer colours an engine cell (red is a run-out before the reset); it still decides
// which lamp alerts are red lines in the list the lamp opens. The choices stay inclusive with the legacy fallback.
test('C-07 C-23 shared threshold choices use inclusive remaining quota and legacy fallback (the alert list, D667)',async({page})=>{
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw),data=currentSample();data.projection.rows=data.projection.rows.slice(0,1);data.subscriptions=[];const account=data.projection.rows[0].accounts[0];account.subscriptionRef=null;account.accountLocator=null;const w=account.windows[0];Object.assign(w,{id:'session:18000:main:main',role:'session',durationSeconds:18000,limitKey:'main',poolKey:'main'});delete w.modelScope;
 for(const raw of [send('load',{appearance,shell,redBelow:25}),send('visibility',{visible:true,occluded:false,key:true}),send('display',{data})])expect(await receive(raw)).toBe(true);
 const cell=page.locator('.eng-cols .ec [data-role=quota-cell][data-row=first]'),red=page.locator('.pg-alerts .mfd-alerts.all li.al-red');
 await page.locator('[data-role=alert-control]').click();await expect(page.locator('.pg-alerts')).toBeVisible();
 for(const threshold of [10,15,20,25,30,40]){
  expect(await receive(send('appearance',{...appearance,redBelow:threshold}))).toBe(true);
  w.remainingPercent=threshold;expect(await receive(send('display',{data}))).toBe(true);await expect(red).toHaveCount(1);await expect(cell).not.toHaveClass(/lv-low/);
  w.remainingPercent=threshold+1;expect(await receive(send('display',{data}))).toBe(true);await expect(red).toHaveCount(0);
 }
 expect(await receive(send('appearance',{...appearance,redBelow:16}))).toBe(true);w.remainingPercent=20;expect(await receive(send('display',{data}))).toBe(true);await expect(red).toHaveCount(1);
 w.remainingPercent=26;expect(await receive(send('display',{data}))).toBe(true);await expect(red).toHaveCount(0);
});
