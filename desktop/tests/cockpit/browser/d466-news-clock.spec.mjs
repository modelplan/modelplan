// SPDX-License-Identifier: MIT
// D466: TE Alerts tracks when news is seen and asks the host for a tick when it expires.
// Built page through its normal bridge; synthetic data only.
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';
import {keyNews} from '../calendar-fixture.mjs';

const NOW=new Date(2026,10,27,9,24).getTime(),MIN=60_000,H=36e5,iso=t=>new Date(t).toISOString();
async function open(page,data,{news,visible=true}={}){
 await page.addInitScript(()=>{window.__posts=[];window.webkit={messageHandlers:{cockpit:{postMessage(raw){window.__posts.push(JSON.parse(raw));}}}};});
 await page.clock.setFixedTime(new Date(NOW));
 await page.goto('/?skin=te&form=deck&pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance:{...appearance,locale:'en'},shell,redBelow:25}))).toBe(true);
 expect(await receive(send('visibility',{visible,occluded:false,key:visible}))).toBe(true);
 if(news)expect(await receive(send('news',{items:news}))).toBe(true);
 expect(await receive(send('display',{data}))).toBe(true);
 return {send,receive};
}
function banked(status='confirmed',kind='reset_credit'){
 const data=visualFixture().data,row=data.projection.rows[0];
 const at=new Date(2026,10,27,0,29).getTime();
 data.details.resetEvents=[{version:1,id:'codex-banked-1127',provider:'openai',rowId:row.id,kind,status,publishedAt:iso(at-H),...(status==='confirmed'?{confirmedAt:iso(at)}:{}),expiresAt:iso(at+28*24*H),source:{kind:'publication',publicationId:'0123456789abcdef01234567'}}];
 data.details.subscriptions[0].resetCounts=[{kind:'tokens',count:1,expiresAt:iso(NOW+29*24*H)}];
 // No running session: the next whole minute is then no deadline, so the reported one is the news clock's.
 data.details.sessions=[];
 return data;
}
const looks=page=>page.evaluate(()=>window.__posts.filter(m=>m.type==='action'&&m.action==='newsLook').map(m=>m.events));
test.describe('TE Deck',()=>{
 const alert=page=>page.locator('[data-role=te-alert]');
 const line=page=>page.locator('[data-role=te-reminder-list] li[data-level=blue]');
 const announcement=()=>banked('announced','direct_reset');

 // macrevb-1290-7: a routine rollover cannot retire the matching account's news.
 test('a direct reset retires only when the engine says it reached this subscription',async({page})=>{
  const data=visualFixture().data,row=data.projection.rows[0],account=row.accounts[0],week=account.windows[1];
  data.projection.rows=data.projection.rows.slice(0,2);
  data.subscriptions=data.subscriptions.slice(0,2);
  data.details.subscriptions=data.details.subscriptions.slice(0,2);
  data.details.sessions=[];data.details.forecasts=[];data.details.peaks=[];
  for(const tool of data.projection.rows){
   Object.assign(tool,{state:'fresh',consent:'allowed',expiresAt:iso(NOW+H)});
   for(const a of tool.accounts){
    Object.assign(a,{observedAt:iso(NOW-MIN),freshUntil:iso(NOW+H),valueState:'current'});
    for(const w of a.windows)Object.assign(w,{current:true,validUntil:a.freshUntil});
   }
  }
  const confirmedAt=NOW-10*MIN,cycle=start=>Object.assign(week,{durationSeconds:604800,resetsAt:iso(start+7*864e5)});
  const event={version:1,id:'direct-1127',provider:'openai',rowId:row.id,kind:'direct_reset',status:'confirmed',
   publishedAt:iso(confirmedAt-H),confirmedAt:iso(confirmedAt),expiresAt:iso(NOW+7*864e5),source:{kind:'publication',publicationId:'0123456789abcdef01234567'}};
  data.details.resetEvents=[event];
  cycle(confirmedAt-4*MIN);
  const {send,receive}=await open(page,data);
  const check=async expected=>{
   expect(await keyNews(page,data)).toBe(expected?'confirmed':null);
   await alert(page).click();
   await expect(page.locator('[data-news="direct-1127#confirmed"]')).toHaveCount(expected?1:0);
   await alert(page).click();
  };
  await check(true);
  cycle(confirmedAt+MIN);
  for(const [remaining,arrivals] of [[52,undefined],[51,[{subscriptionRef:account.subscriptionRef,state:'not_arrived'}]],
   [50,[{subscriptionRef:account.subscriptionRef,state:'cannot_tell'}]],
   [49,[{subscriptionRef:data.projection.rows[1].accounts[0].subscriptionRef,state:'arrived',arrivedAt:iso(NOW-MIN)}]]]){
   event.arrivals=arrivals;week.remainingPercent=remaining;
   expect(await receive(send('display',{data}))).toBe(true);
   await expect(page.locator('[data-reading="'+account.subscriptionRef+':'+week.id+'"]')).toHaveAttribute('data-remaining',String(remaining));
   await expect(page.locator('[data-reading="'+account.subscriptionRef+':'+week.id+'"]')).toHaveAttribute('data-reading-value',String(remaining));
   await check(true);
  }
  event.arrivals=[{subscriptionRef:account.subscriptionRef,state:'arrived',arrivedAt:iso(confirmedAt+MIN)}];
  expect(await receive(send('display',{data}))).toBe(true);
  await check(false);
 });
 const deadline=page=>page.evaluate(()=>window.__posts.filter(m=>m.type==='nextDeadline').at(-1)?.deadlineUnixMs);
 const tick=async(page,bridge,at)=>{
  await page.clock.setFixedTime(new Date(at));
  expect(await bridge.receive(bridge.send('tick',{nowUnixMs:String(at),reason:'deadline'}))).toBe(true);
 };

 test('D466 the TE alert line goes 30 min after the look and the page asked for that tick',async({page})=>{
  const bridge=await open(page,announcement());
  const at=NOW+7*MIN;
  await page.clock.setFixedTime(new Date(at));
  await alert(page).click();
  await expect(line(page)).toBeVisible();
  expect(await deadline(page)).toBe(String(at+30*MIN));
  await tick(page,bridge,at+30*MIN-1);
  await expect(line(page)).toBeVisible();
  await tick(page,bridge,at+30*MIN);
  await expect(line(page)).toHaveCount(0);
 });

 test('D466 a refresh never looks: news delivered to an open cockpit waits for the user',async({page})=>{
  const data=announcement(),plain=structuredClone(data);
  plain.details.resetEvents=[];
  const bridge=await open(page,plain,{news:[]});
  expect(await bridge.receive(bridge.send('display',{data}))).toBe(true);
  expect(await looks(page)).toEqual([]);
  await alert(page).press('Enter');
  await expect(line(page)).toBeVisible();
  await tick(page,bridge,NOW+MIN);
  expect(await looks(page)).toEqual([[{id:data.details.resetEvents[0].id,status:'announced'}]]);
 });

 test('D466 unseen news is capped at 24 h after its start even with the cockpit hidden',async({page})=>{
  const data=announcement();
  data.details.resetEvents[0].publishedAt=iso(NOW-24*H+MIN);
  const {send,receive}=await open(page,data,{visible:false,news:[]});
  await page.clock.setFixedTime(new Date(NOW+MIN));
  expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
  await alert(page).click();
  await expect(page.locator('[data-role=te-reminder-list]')).toBeVisible();
  await expect(line(page)).toHaveCount(0);
  expect(await looks(page)).toEqual([]);
 });

 test('D466 closing TE Alerts looks at news delivered while the list was open',async({page})=>{
  const data=announcement(),plain=structuredClone(data);
  plain.details.resetEvents=[];
  const bridge=await open(page,plain,{news:[]});
  await alert(page).click();
  await page.clock.setFixedTime(new Date(NOW+MIN));
  expect(await bridge.receive(bridge.send('display',{data}))).toBe(true);
  await expect(line(page)).toBeVisible();
  expect(await looks(page)).toEqual([]);

  const closed=NOW+2*MIN;
  await page.clock.setFixedTime(new Date(closed));
  await alert(page).click();
  await expect(page.locator('[data-role=te-reminder-list]')).toHaveCount(0);
  const posted=[[{id:data.details.resetEvents[0].id,status:'announced'}]];
  expect(await looks(page)).toEqual(posted);
  expect(await deadline(page)).toBe(String(closed+30*MIN));

  await tick(page,bridge,closed+30*MIN);
  await alert(page).click();
  await expect(page.locator('[data-role=te-reminder-list]')).toBeVisible();
  await expect(line(page)).toHaveCount(0);
  expect(await looks(page)).toEqual(posted);
 });

 test('D466 a hidden TE alert list reports its first look only on return',async({page})=>{
  const data=announcement(),plain=structuredClone(data);
  plain.details.resetEvents=[];
  const {send,receive}=await open(page,plain,{news:[]});
  await alert(page).click();
  const visibility=occluded=>receive(send('visibility',{visible:true,occluded,key:!occluded}));
  expect(await visibility(true)).toBe(true);
  expect(await receive(send('display',{data}))).toBe(true);
  expect(await looks(page)).toEqual([]);
  const back=NOW+10*MIN;
  await page.clock.setFixedTime(new Date(back));
  expect(await visibility(false)).toBe(true);
  await expect(line(page)).toBeVisible();
  expect(await looks(page)).toEqual([[{id:data.details.resetEvents[0].id,status:'announced'}]]);
  expect(await deadline(page)).toBe(String(back+30*MIN));
 });

 test('D466 three present hours end unseen TE news across an occlusion, even without key focus',async({page})=>{
  const bridge=await open(page,announcement());
  const visibility=async(occluded,key)=>expect(await bridge.receive(bridge.send('visibility',{visible:true,occluded,key}))).toBe(true);
  for(let t=NOW+15*MIN;t<=NOW+2*H;t+=15*MIN)await tick(page,bridge,t);
  await visibility(true,false);
  const back=NOW+2*H+10*MIN;
  await page.clock.setFixedTime(new Date(back));
  await visibility(false,false);
  expect(await deadline(page)).toBe(String(back+H));
  for(let t=back+15*MIN;t<=back+H;t+=15*MIN)await tick(page,bridge,t);
  await visibility(false,true);
  await alert(page).click();
  await expect(page.locator('[data-role=te-reminder-list]')).toBeVisible();
  await expect(line(page)).toHaveCount(0);
 });
});
