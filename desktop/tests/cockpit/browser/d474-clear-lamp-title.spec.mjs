// SPDX-License-Identifier: MIT
// macrevb-1290-10 (D474 §7.1): TE puts the facts in Alerts and limits the key to a count.
// Neither the list nor the key may expose the old reading at clear acknowledgement or afterwards.
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';

const NAME='Synthetic Review Subscription';
const instant=Date.parse('2026-11-18T12:00:00Z');
const iso=minutes=>new Date(instant+minutes*60000).toISOString();
function alertData(){
 const data=visualFixture().data,row=data.projection.rows[0],a=row.accounts[0];
 row.name={en:NAME,zh:NAME};
 Object.assign(a,{valueState:'current',observedAt:iso(-3),lastFailure:null});a.plan.name=null;
 for(const w of a.windows)Object.assign(w,{current:true,validUntil:iso(600),resetsAt:iso(3331),remainingPercent:13});
 data.projection.rows=[row];
 data.subscriptions=[{subscriptionRef:a.subscriptionRef,accounts:[{tool:row.id,account:structuredClone(a)}]}];
 data.details.peaks=[];
 return data;
}
function emptyData(){const data=visualFixture().data;data.projection.rows=[];data.subscriptions=[];data.details=null;return data;}
// Any subscription, quota or reset fact the reminder carried.
const FACTS=new RegExp(`${NAME}|13\\s*%|\\d+d\\d+h|\\d+h\\d\\d|reset`,'i');

async function open(page){
 await page.addInitScript(facts=>{const re=new RegExp(facts,'i');window.__titleAtClear=[];window.webkit={messageHandlers:{cockpit:{postMessage(raw){
  const message=typeof raw==='string'?JSON.parse(raw):raw;
  if(message.type==='cleared'){
   const lamp=document.querySelector('[data-role=te-alert]');
   const list=document.querySelector('[data-role=te-reminder-list]');
   window.__titleAtClear.push([lamp?.title,lamp?.getAttribute('aria-label'),list?.textContent].some(text=>re.test(text??'')));
  }
 }}}};},FACTS.source);
 await page.clock.setFixedTime(new Date(instant));
 await page.goto('/?skin=te&pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=(raw,method='receive')=>page.evaluate(([m,r])=>window.modelPlanCockpit[m](r),[method,raw]);
 expect(await receive(send('load',{appearance:{...appearance,locale:'en'},shell:{...shell,range:'today'},redBelow:25}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('display',{data:alertData()}))).toBe(true);
 const lamp=page.locator('[data-role=te-alert]');
 await lamp.click();
 const list=page.locator('[data-role=te-reminder-list]');
 await expect(list).toContainText(NAME);
 await expect(list).toContainText(/13\s*%/);
 return {send,receive,lamp};
}
async function noFactsOnHover(page,lamp){
 await lamp.hover();
 const title=await lamp.getAttribute('title');
 expect(title??'').not.toMatch(FACTS);
 expect((await page.locator('[data-role=te-reminder-list]').allTextContents()).join(' ')).not.toMatch(FACTS);
 expect(await lamp.getAttribute('aria-label')).not.toMatch(FACTS);
}

test('macrevb-1290-10 a consent clear removes the lamp title before the cleared acknowledgement',async({page})=>{
 const {send,receive,lamp}=await open(page);
 // The host's consent clear, through the page's dedicated clear entry (the same bounded message).
 expect(await receive(send('clear',{generation:'51',viewRevision:'5'}),'clear')).toBe(true);
 const atClear=await page.evaluate(()=>window.__titleAtClear);
 expect(atClear).toEqual([false]);
 await noFactsOnHover(page,lamp);
});

test('macrevb-1290-10 an empty delivery removes the lamp title through the same reset path',async({page})=>{
 const {send,receive,lamp}=await open(page);
 expect(await receive(send('display',{data:emptyData()}))).toBe(true);
 await expect(page.locator('.te-reading')).toHaveCount(0);
 await noFactsOnHover(page,lamp);
});
