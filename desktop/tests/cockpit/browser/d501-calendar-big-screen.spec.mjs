// SPDX-License-Identifier: MIT
// D501: day, week and month on the TE quota tape. Keep the local-time boundaries,
// overnight peak and original day/week resets across the November–December boundary.
// Built page through its normal bridge; synthetic data only. The page has no timers, so a fixed clock is enough.
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';

const local=(d,h,m=0,mo=10)=>new Date(2026,mo,d,h,m).getTime(),NOW=local(30,9,2),H=36e5,iso=t=>new Date(t).toISOString();
const PLUGINS={version:1,entries:[{id:'calendar',enabled:true,pinned:false},{id:'resources',enabled:true,pinned:false}],settings:{}};
// Mon 30 Nov 09:02. Codex: weekly reset Wed 05:42, a run-out forecast Tue 10:00, a reserve expiring Fri 12:00. ZCode / GLM: the
// 5-hour reset 10:00, the weekly reset 19:07, a daily peak 22:00–02:00.
function band(){
 const data=visualFixture().data,rows=data.projection.rows;
 const z=rows[1];z.id='zai';z.name={en:'ZCode / GLM',zh:'ZCode / GLM'};z.vendorKey='glm';
 data.projection.rows=[rows[0],z];data.subscriptions=data.subscriptions.slice(0,2);data.details.subscriptions=data.details.subscriptions.slice(0,2);
 for(const row of data.projection.rows)for(const w of row.accounts[0].windows)w.resetsAt=null;
 rows[0].accounts[0].windows[1].resetsAt=iso(local(2,5,42,11));
 z.accounts[0].windows[0].resetsAt=iso(local(30,10,0));
 if(z.accounts[0].windows[1])z.accounts[0].windows[1].resetsAt=iso(local(30,19,7));
 data.details.sessions=[];
 data.details.peaks=[];for(let k=-1;k<31;k++)data.details.peaks.push({rowId:'zai',startsAt:iso(local(30+k,22)),endsAt:iso(local(31+k,2)),status:'confirmed'});
 const a=rows[0].accounts[0],w=a.windows[1];
 data.details.forecasts=[{source:rows[0].id,subscriptionRef:a.subscriptionRef,windowId:w.id,runsOutAt:iso(local(1,10,0,11)),pace:'tight',basis:'recent-rate',observedAt:iso(NOW-120000)}];
 data.details.subscriptions[0].resetCards={state:'complete',count:1,truncated:false,sources:[],items:[{id:'1'.padStart(64,'0'),expiresAt:iso(local(4,12,0,11)).replace('.000Z','Z')}]};
 for(const row of data.projection.rows){
  Object.assign(row,{state:'fresh',consent:'allowed',expiresAt:iso(NOW+2*H)});
  for(const account of row.accounts){
   Object.assign(account,{observedAt:iso(NOW-120000),freshUntil:iso(NOW+2*H)});
   for(const w of account.windows)Object.assign(w,{current:true,validUntil:account.freshUntil});
  }
 }
 return data;
}
async function open(page,{locale='zh-CN',range='today',data=band()}={}){
 await page.clock.setFixedTime(new Date(NOW));
 await page.addInitScript(()=>{window.__posts=[];window.webkit={messageHandlers:{cockpit:{postMessage(raw){window.__posts.push(JSON.parse(raw));}}}};});
 await page.goto('/?skin=te&pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance:{...appearance,locale},shell:{...shell,range},redBelow:25}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('plugins',{plugins:PLUGINS}))).toBe(true);
 expect(await receive(send('display',{data}))).toBe(true);
 const cal=page.locator('[data-role=quota-tape]');
 await expect(cal).toHaveAttribute('data-range',range);
 return {cal,send,receive};
}
async function fits(page,cal){
 const screen=await page.locator('[data-role=te-deck]').boundingBox(),box=await cal.boundingBox();
 expect(box.width).toBeGreaterThan(100);
 expect(box.height).toBeGreaterThan(15);
 expect(box.x).toBeGreaterThanOrEqual(screen.x);
 expect(box.x+box.width).toBeLessThanOrEqual(screen.x+screen.width+1);
 expect(box.y+box.height).toBeLessThanOrEqual(screen.y+screen.height+1);
 await expect(cal.locator('[data-role=tape-lane]')).toHaveCount(2);
}
const reset=(cal,at)=>cal.locator('[data-tape-event="'+at+'"]');

for(const locale of ['zh-CN','en'])
test('D501 今天 shows the next 24 hours from the host clock ('+locale+')',async({page})=>{
 const {cal}=await open(page,{locale});
 await fits(page,cal);
 await expect(cal).toContainText('09:02');
 await expect(cal).toContainText('15:02');
 await expect(cal).toContainText('21:02');
 await expect(cal).toContainText('03:02');
 await expect(cal.locator('.te-tape-peak')).toHaveCount(1);
 await expect(reset(cal,local(30,10))).toBeVisible();
 await expect(reset(cal,local(30,19,7))).toBeVisible();
 await expect(reset(cal,local(2,5,42,11))).toHaveCount(0);
});

for(const locale of ['zh-CN','en'])
test('D501 7天 has daily ticks, peaks and a weekly reset ('+locale+')',async({page})=>{
 const {cal}=await open(page,{locale,range:'7d'});
 await fits(page,cal);
 const ticks=cal.locator('[data-role=tape-day]');
 await expect(ticks).toHaveCount(8);
 const xs=await ticks.evaluateAll(es=>es.map(e=>parseFloat(e.dataset.tapeLeft)));
 for(let i=2;i<xs.length;i++)expect(xs[i]-xs[i-1]).toBeCloseTo(100/7,1);
 await expect(cal.locator('.te-tape-peak')).toHaveCount(7);
 await expect(reset(cal,local(2,5,42,11))).toBeVisible();
});

for(const locale of ['zh-CN','en'])
test('D501 30天 keeps the Monday ticks and long resets across the month boundary ('+locale+')',async({page})=>{
 const {cal}=await open(page,{locale,range:'30d'});
 await fits(page,cal);
 const days=cal.locator('[data-role=tape-day]');
 await expect(days).toHaveCount(5);
 await expect(days.nth(1)).toHaveText('12/07');
 await expect(days.last()).toHaveText('12/28');
 // The monthly marker is a vertical SVG line, so its own bounding box has zero width.
 await expect(cal.locator('.te-month-track').first()).toBeVisible();
 await expect(reset(cal,local(2,5,42,11))).toHaveAttribute('data-measured','true');
 await expect(reset(cal,local(30,10))).toHaveCount(0);
});

test('D501 switching from week to today removes later events',async({page})=>{
 const {cal,send,receive}=await open(page,{range:'7d'});
 await expect(reset(cal,local(2,5,42,11))).toBeVisible();
 expect(await receive(send('shell',{...shell,range:'today'}))).toBe(true);
 await expect(cal).toHaveAttribute('data-range','today');
 await expect(reset(cal,local(2,5,42,11))).toHaveCount(0);
 await expect(reset(cal,local(30,10))).toBeVisible();
});

// One range selector drives the TE time strip.
test('D501 / D667 the strip range keys 今天 / 7天 / 30天 switch the view',async({page})=>{
 const {cal}=await open(page,{range:'7d'});
 const keys=page.locator('[data-role=te-range-key]');
 await expect(keys).toHaveText(['今天','7天','30天']);
 await keys.nth(0).click();await expect(cal).toHaveAttribute('data-range','today');
 await keys.nth(2).click();await expect(cal).toHaveAttribute('data-range','30d');
 await keys.nth(1).click();await expect(cal).toHaveAttribute('data-range','7d');
});

// TE exposes the details directly on the mark.
for(const locale of ['zh-CN','en'])
test('D501 monthly reset marks keep the vendor name and local time ('+locale+')',async({page})=>{
 const {cal}=await open(page,{locale,range:'30d'});
 await expect(reset(cal,local(2,5,42,11))).toHaveAttribute('data-tip',/Codex.*05:42/);
 await expect(reset(cal,local(30,19,7))).toHaveAttribute('data-tip',/ZCode.*19:07/);
});

// A peak continuing across midnight remains one segment on the rolling timeline.
for(const range of ['today','7d'])
test('D501 overnight peak spans its local start and end on the '+range+' tape',async({page})=>{
 const {cal}=await open(page,{range});
 const mark=cal.locator('.te-tape-peak').first();
 const span=range==='today'?24:168;
 const [left,right]=await mark.evaluate(e=>[parseFloat(e.dataset.tapeLeft),parseFloat(e.dataset.tapeRight)]);
 expect(left).toBeCloseTo(100*(local(30,22)-NOW)/(span*H),1);
 expect(right).toBeCloseTo(100*(1-(local(31,2)-NOW)/(span*H)),1);
});

// Dense announcement input should not displace the measured reset.
for(const locale of ['zh-CN','en'])
test('D501 dense announcements leave the weekly timeline readable ('+locale+')',async({page})=>{
 const data=band();
 data.details.resetEvents=Array.from({length:17},(_,i)=>({version:1,provider:'openai',rowId:'codex',status:'announced',publishedAt:iso(NOW-H),expiresAt:iso(NOW+20*24*H),source:{kind:'publication',publicationId:'0123456789abcdef01234567'},id:'dense-'+i,kind:'direct_reset',schedule:{from:iso(local(30,0)),through:iso(local(30,0)),precision:'date'}}));
 const {cal}=await open(page,{locale,range:'7d',data});
 await fits(page,cal);
 await expect(reset(cal,local(2,5,42,11))).toBeVisible();
 await expect(cal.locator('.te-tape-peak')).toHaveCount(7);
});
