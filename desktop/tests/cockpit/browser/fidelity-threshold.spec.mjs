// SPDX-License-Identifier: MIT
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,currentSample,pageId,shell} from '../fixture.mjs';
// D539, as narrowed by D667 (owner 2026-12-09): the persisted thresholds no longer recolour engine cells or the Plans
// readings (red there is a run-out before the reset, used up is grey); they still grade the lamp's alerts, live, without a
// new reading: the list the lamp opens shows a red line at or under the red line and an amber one at or under the warning line.
const list=page=>page.locator('.pg-alerts .mfd-alerts.all');
test('load and appearance share the inclusive threshold in the alert list; cells stay calm (D667)',async({page})=>{
 const data=currentSample();for(const row of data.projection.rows)for(const account of row.accounts)for(const w of account.windows)w.remainingPercent=20;
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance,shell,redBelow:10}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('display',{data}))).toBe(true);
 await expect(page.locator('.eng-cols .ec').first().locator('.qcell.lv-ok').first()).toBeVisible();await expect(page.locator('.qcell.lv-mid,.qcell.lv-low')).toHaveCount(0);
 await page.locator('[data-role=alert-control]').click();
 await expect(list(page).locator('li.al-amber').first()).toBeVisible();await expect(list(page).locator('li.al-red')).toHaveCount(0);
 for(const [red,kind] of [[20,'red'],[25,'red']]){
  expect(await receive(send('appearance',{...appearance,redBelow:red}))).toBe(true);
  await expect(list(page).locator('li.al-'+kind).first()).toBeVisible();await expect(list(page).locator('li.al-'+(kind==='red'?'amber':'red'))).toHaveCount(0);
 }
 await expect(page.locator('.qcell.lv-mid,.qcell.lv-low')).toHaveCount(0);
});

test('D539 applies a changed warning setting to the alert list (D667: not to the cells)',async({page})=>{
 const data=currentSample();
 for(const row of data.projection.rows)for(const account of row.accounts)for(const w of account.windows)w.remainingPercent=45;
 if(data.details)delete data.details.forecasts;
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance,shell,redBelow:25,yellowBelow:40}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('display',{data}))).toBe(true);
 await expect(page.locator('[data-role=alert-control]')).not.toHaveClass(/\blit\b/);
 await page.locator('[data-role=alert-control]').click();await expect(list(page).locator('li.al-amber')).toHaveCount(0);
 expect(await receive(send('appearance',{...appearance,redBelow:25,yellowBelow:50}))).toBe(true);
 await expect(list(page).locator('li.al-amber').first()).toBeVisible();await expect(page.locator('[data-role=alert-control]')).toHaveClass(/\bamber\b/);
 await expect(page.locator('.eng-cols .ec').first().locator('.qcell.lv-ok').first()).toBeVisible();await expect(page.locator('.qcell.lv-mid')).toHaveCount(0);
});

