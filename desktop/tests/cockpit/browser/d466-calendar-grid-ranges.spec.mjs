// SPDX-License-Identifier: MIT
// D466: TE presents scheduled events on the quota tape. Its three ranges must still
// follow the host and the range switch in each scope and both languages.
// Built page through its normal bridge; synthetic data only.
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';

const local=(d,h,m=0)=>new Date(2026,10,d,h,m).getTime(),NOW=local(27,9,40),H=36e5,iso=t=>new Date(t).toISOString();
const PLUGINS={version:1,entries:[{id:'calendar',enabled:true,pinned:false},{id:'resources',enabled:true,pinned:false}],settings:{}};
const GB=1024**3,reading=t=>({t,cpuUser:19,cpuSystem:3,load:2.4,memTotal:32*GB,memApp:Math.round(9.2*GB),memWired:Math.round(4.5*GB),memCompressed:Math.round(1.4*GB),memCached:Math.round(12.8*GB),memFree:Math.round(4.1*GB),swapUsed:0,pressure:'normal',diskTotal:494*GB,diskFree:120*GB,netIn:1_200_000,netOut:86_000});
// Codex (no time rules, weekly reset Tue 05:42, a reserve expiring in two days) and ZCode / GLM (5 h reset 13:04, the
// 22:00–02:00 peak), as in the 11-27 screenshots.
function band(){
 const data=visualFixture().data,rows=data.projection.rows;
 const z=rows[1];z.id='zai';z.name={en:'ZCode / GLM',zh:'ZCode / GLM'};z.vendorKey='glm';
 data.projection.rows=[rows[0],z];data.subscriptions=data.subscriptions.slice(0,2);data.details.subscriptions=data.details.subscriptions.slice(0,2);
 for(const row of data.projection.rows)for(const w of row.accounts[0].windows)w.resetsAt=null;
 rows[0].accounts[0].windows[1].resetsAt=iso(local(31,5,42)+24*H);
 z.accounts[0].windows[0].resetsAt=iso(local(27,13,4));
 data.details.sessions=[];
 data.details.peaks=[{rowId:'zai',startsAt:iso(local(27,22)),endsAt:iso(local(28,2)),status:'confirmed'}];
 data.details.subscriptions[0].today=[{source:'codex',observedOutputTokens:5.6e6,generationTps:56,bindingBasis:'source-wide-current-binding'}];
 data.details.subscriptions[0].resetCounts=[{kind:'tokens',count:1,expiresAt:iso(NOW+50*H)}];
 data.details.subscriptions[0].resetCards={state:'complete',count:1,truncated:false,sources:[],items:[{id:'1'.padStart(64,'0'),expiresAt:iso(NOW+50*H).replace('.000Z','Z')}]};
 return data;
}
async function open(page,{locale='zh-CN',data=band(),range}={}){
 await page.clock.setFixedTime(new Date(NOW));
 await page.addInitScript(()=>{window.__posts=[];window.webkit={messageHandlers:{cockpit:{postMessage(raw){window.__posts.push(JSON.parse(raw));}}}};});
 await page.goto('/?skin=te&pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance:{...appearance,locale},shell:{...shell,range:range??'today'},redBelow:25}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('plugins',{plugins:PLUGINS}))).toBe(true);
 expect(await receive(send('display',{data}))).toBe(true);
 return {send,receive,data};
}

const tape=page=>page.locator('[data-role=quota-tape]');
async function openCalendar(page,locale,range,only){
 const {send,receive,data}=await open(page,{locale});
 const scope=only?data.projection.rows[1].accounts[0].subscriptionRef:shell.scope;
 expect(await receive(send('shell',{...shell,range,scope}))).toBe(true);
 await expect(tape(page)).toHaveAttribute('data-range',range);
 return tape(page);
}
for(const locale of ['zh-CN','en'])for(const only of [false,true])for(const range of ['today','7d','30d'])
test(`D466 TE displays a timeline for ${range}, ${only?'one subscription':'all subscriptions'}, ${locale}`,async({page})=>{
 const cal=await openCalendar(page,locale,range,only);
 const lanes=cal.locator('[data-role=tape-lane]');
 await expect(lanes.first()).toBeVisible();
 await expect(page.locator('[data-role=te-all]')).toHaveAttribute('aria-pressed',String(!only));
 const ticks=cal.locator('[data-role=tape-day]');
 const positions=await ticks.evaluateAll(days=>days.map(d=>parseFloat(d.dataset.tapeLeft)));
 expect(positions[0]).toBe(0);
 expect(positions).toEqual([...positions].sort((a,b)=>a-b));
 if(range==='today'){
  await expect(cal).toContainText('15:40');
 }else if(range==='7d'){
  await expect(ticks).toHaveCount(8);
 }else{
  // The month strip marks Mondays, starting at the next one, Nov 30.
  await expect(ticks).toHaveCount(5);
  await expect(ticks.nth(1)).toHaveText('11/30');
 }
 // A single subscription shows its own windows instead of the other subscription.
 await expect(lanes.filter({hasText:'Codex'})).toHaveCount(only?0:1);
});

// b8-owner-2 / D667: a single range switch drives the timeline and reports to the host.
for(const locale of ['zh-CN','en'])
test(`b8-owner-2 / D667 the TE range keys drive the quota tape (${locale})`,async({page})=>{
 const cal=await openCalendar(page,locale,'today',false);
 const key=page.locator('[data-role=te-range-key]');
 const labels=locale==='en'?['Today','7d','30d']:['今天','7天','30天'];
 await expect(key).toHaveText(labels);
 await expect(key.first()).toHaveAttribute('aria-pressed','true');
 await key.last().press('Enter');
 const asked=await page.evaluate(()=>window.__posts.filter(m=>m.type==='action'&&m.action==='rangeSelect'));
 expect(asked.length).toBeGreaterThan(0);expect(JSON.stringify(asked.at(-1))).toContain('30d');
 await expect(cal).toHaveAttribute('data-range','30d');
 await expect(key.last()).toHaveAttribute('aria-pressed','true');
});
