// SPDX-License-Identifier: MIT
// D466 / D145 / D138 (owner report b7-owner-17, 11-29): the 日历 tab never turns into a plain list of days. 7天 is the week grid;
// 30天 is a Sunday-first month grid of week rows (every day a cell, a picked day's word list beneath); 今天 stays the 24 h
// agenda lanes (D466). Holds for every subscription scope (all, one subscription) in zh and en.
// Built page through its normal bridge; synthetic data only.
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell,excludePortholeFlicker} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';

test.beforeEach(async({page})=>excludePortholeFlicker(page));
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
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance:{...appearance,locale},shell:{...shell,range:range??'today'},redBelow:25}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('plugins',{plugins:PLUGINS}))).toBe(true);
 expect(await receive(send('display',{data}))).toBe(true);
 return {send,receive,data};
}

const cols=page=>page.locator('[data-role=subscription-column][data-col]:not(.pl-col)');
const PAGES=page=>page.locator('.pg-calendar .cal-page');
async function openCalendar(page,locale,range,only){
 const {send,receive}=await open(page,{locale});
 if(only){await cols(page).nth(1).locator('.ec-strip').click({position:{x:2,y:60}});}
 else await page.locator('.mfd-pk [data-role=page-key][data-mfd="page:calendar"]').click();
 expect(await receive(send('shell',{...shell,range}))).toBe(true);
 const cal=PAGES(page);await expect(cal).toHaveAttribute('data-view',range);
 return {cal,send,receive};
}
for(const locale of ['zh-CN','en'])for(const only of [false,true])for(const range of ['today','7d','30d'])
test(`D466 D145 D138 the 日历 tab never shows a plain day list: ${range}, ${only?'one subscription':'all subscriptions'}, ${locale}`,async({page})=>{
 const {cal}=await openCalendar(page,locale,range,only);
 await expect(cal.locator('.cal-30')).toHaveCount(0);await expect(cal.locator('.c30-d')).toHaveCount(0);
 if(range==='today'){await expect(cal.locator('.cal-ag .ag-lane')).not.toHaveCount(0);return;}
 if(range==='7d'){await expect(cal.locator('.cal-wk7 .w7-dh')).toHaveCount(7);return;}
 // 30天: week rows of seven day cells, Sunday first, the 30 days from today all present.
 const mo=cal.locator('.cal-mo');await expect(mo).toBeVisible();
 const wd=await mo.locator('.mo-wd').allTextContents();expect(wd).toHaveLength(7);
 expect(wd[0]).toBe(locale==='en'?'Sun':'周日');
 expect(await mo.locator('.mo-wk').count()).toBeGreaterThanOrEqual(5);
 await expect(mo.locator('.mo-day[data-day]')).toHaveCount(30);
 const xs=await mo.locator('.mo-day').evaluateAll(es=>[...new Set(es.map(e=>Math.round(e.getBoundingClientRect().left)))]);
 expect(xs.length).toBe(7);
 await expect(mo.locator('.mo-day.today')).toHaveCount(1);
 // D499: a click on a day opens that day's list as a popover; the grid stays under it.
 await mo.locator('.mo-day[data-day="4"]').click();
 await expect(cal.locator('.mo-day.sel')).toHaveAttribute('data-day','4');
 await expect(cal.locator('.cal-pop.day .cp-h')).toBeVisible();await expect(mo).toBeVisible();
 if(!only){// the reserve (two days out) and the weekly reset (Tue) appear as marks inside their day cells
  await expect(mo.locator('.mo-day[data-day="2"] .mo-m.reserve')).toHaveCount(1);
  await expect(mo.locator('.mo-day .mo-m.resetWeek').first()).toBeVisible();
 }
});

// b8-owner-2 (build-7 report) / D667: the 日历 page has no bottom bar of its own (its only option was the range); the strip's
// 今天 / 7天 / 30天 keys are the one range and drive the calendar view.
for(const locale of ['zh-CN','en'])
test(`b8-owner-2 / D667 the calendar has no second range key; the strip keys drive its view (${locale})`,async({page})=>{
 const {cal,send,receive}=await openCalendar(page,locale,'today',false);
 await expect(page.locator('.mfd-ok [data-opt="range"]')).toHaveCount(0);await expect(page.locator('.mfd-ok')).toBeHidden();
 const key=page.locator('.ck-range');
 const labels=locale==='en'?['Today','7d','30d']:['今天','7天','30天'];
 expect(await key.locator('.rk-label').allTextContents()).toEqual(labels);
 await expect(key.locator('[data-role=range-key][data-range-key="today"]')).toHaveAttribute('aria-checked','true');
 await key.locator('[data-role=range-key][data-range-key="30d"]').click();
 const asked=await page.evaluate(()=>window.__posts.filter(m=>m.type==='action'&&m.action==='rangeSelect'));
 expect(asked.length).toBeGreaterThan(0);expect(JSON.stringify(asked.at(-1))).toContain('30d');
 await expect(cal).toHaveAttribute('data-view','30d');
 await expect(key.locator('[data-role=range-key][data-range-key="30d"]')).toHaveAttribute('aria-checked','true');
});
