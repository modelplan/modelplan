// SPDX-License-Identifier: MIT
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';

const NOW=Date.parse('2026-12-01T08:00:00Z');
const iso=at=>new Date(at).toISOString();

test('Codex working light and record strip follow the same turn, including its expiry',async({page})=>{
 const data=visualFixture().data,row=data.projection.rows[0],account=row.accounts[0];
 // The reading is current at the test clock (the fixture's own row expired in October): the widget's freshness rule
 // admits it until the row's expiry, which is after the turn.
 Object.assign(row,{state:'fresh',consent:'allowed',expiresAt:iso(NOW+3_600_000)});
 Object.assign(account,{valueState:'current',freshUntil:iso(NOW+3_600_000)});
 const subscriptionRef=account.subscriptionRef,sessionRef='abcdabcdabcdabcd';
 // The row verdict is also the Dock ring input. The cockpit query projects
 // its session even when the history sampler has no tokens or model yet.
 account.activity=[{sessionRef,subscriptionRef,bindingVerified:true,phase:'model',recordAt:iso(NOW),expiresAt:iso(NOW+90_000)}];
 data.subscriptions[0].accounts[0].account=structuredClone(account);
 data.details.sessions=[{sessionRef,source:'codex',subscriptionRef,model:'unknown',effort:null,projectLabel:null,
  projectState:'hidden',lastObservedAt:iso(NOW),state:'running',rate:null}];
 await page.addInitScript(()=>{
  window.deadlines=[];
  window.webkit={messageHandlers:{cockpit:{postMessage(raw){
   const message=JSON.parse(raw);
   if(message.type==='nextDeadline')window.deadlines.push(message.deadlineUnixMs);
  }}}};
 });
 await page.clock.setFixedTime(new Date(NOW));
 await page.goto('/?pageId='+pageId);
 await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance,shell:{...shell,attached:false}}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('display',{data}))).toBe(true);
 const bell=page.locator('.ck-base .bz').first(),line=page.locator('[data-role=session-timeline] [data-session]').first();// D667: an idle session is the quiet line's last-session link
 await expect(bell).toHaveClass('bz work');
 const sheet=bell.locator('.bz-sheet');
 await expect(sheet).toBeVisible();
 const look=await sheet.evaluate(element=>({
  cone:getComputedStyle(element,'::after').display,
  breathing:getComputedStyle(element,'::after').animationName,
 }));
 expect(look.cone).not.toBe('none');
 expect(look.breathing).toBe('cockpit-light-breathe');
 await expect(line).toContainText('Codex');
 await expect(line).toHaveAttribute('data-state','running');

 // The ring and cockpit hold a just-finished turn for one observer interval.
 const finished=NOW+1000;
 account.activity[0]={...account.activity[0],phase:'finished',recordAt:iso(finished),expiresAt:iso(finished+300_000)};
 data.subscriptions[0].accounts[0].account=structuredClone(account);
 data.details.sessions[0].lastObservedAt=iso(finished);
 await page.clock.setFixedTime(new Date(finished));
 expect(await receive(send('display',{data}))).toBe(true);
 await expect(bell).toHaveClass('bz work');
 await expect(line).toHaveAttribute('data-state','running');

 // The host clock expires both indicators, with no replacement row or reply.
 const expired=finished+2000;
 expect(await page.evaluate(()=>window.deadlines.at(-1))).toBe(String(expired));
 await page.clock.setFixedTime(new Date(expired));
 expect(await receive(send('tick',{nowUnixMs:String(expired),reason:'deadline'}))).toBe(true);
 await expect(bell).toHaveClass('bz idle');
 await expect(bell.locator('.bz-sheet')).toHaveCount(0);
 await expect(line).toHaveAttribute('data-state','idle');
});

test('an expired Codex row idles the nozzle even while a verified turn runs (the widget freshness rule)',async({page})=>{
 const data=visualFixture().data,row=data.projection.rows[0],account=row.accounts[0];
 Object.assign(row,{state:'fresh',consent:'allowed',expiresAt:iso(NOW-1000)});
 Object.assign(account,{valueState:'current',freshUntil:iso(NOW+3_600_000)});
 const subscriptionRef=account.subscriptionRef,sessionRef='abcdabcdabcdabcd';
 account.activity=[{sessionRef,subscriptionRef,bindingVerified:true,phase:'model',recordAt:iso(NOW),expiresAt:iso(NOW+90_000)}];
 data.subscriptions[0].accounts[0].account=structuredClone(account);
 data.details.sessions=[{sessionRef,source:'codex',subscriptionRef,model:'unknown',effort:null,projectLabel:null,
  projectState:'hidden',lastObservedAt:iso(NOW),state:'running',rate:null}];
 await page.addInitScript(()=>{window.webkit={messageHandlers:{cockpit:{postMessage(){}}}};});
 await page.clock.setFixedTime(new Date(NOW));
 await page.goto('/?pageId='+pageId);
 await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance,shell:{...shell,attached:false}}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('display',{data}))).toBe(true);
 await expect(page.locator('.ck-base .bz').first()).toHaveClass('bz idle');
});
