// SPDX-License-Identifier: MIT
// Build-7 owner reports (todo b7-owner-11j, 11b), on the built page through its normal bridge, synthetic data only.
// - 11j: the Overview's "N 个订阅读不到 · 去设置 ›" line opens Settings › Subscriptions on a press and names the
//   subscriptions in its hover;
// - 11b: every mark of the 日历 week grid (peak block, reset chip, run-out line, all-day chip) has a hover tip that says what
//   it is, and the page carries a compact legend.
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell,excludePortholeFlicker} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';

test.beforeEach(async({page})=>excludePortholeFlicker(page));
const local=(d,h,m=0)=>new Date(2026,10,d,h,m).getTime(),NOW=local(27,9,40),H=36e5,iso=t=>new Date(t).toISOString();
const PLUGINS={version:1,entries:[{id:'calendar',enabled:true,pinned:false},{id:'resources',enabled:true,pinned:false}],settings:{}};
async function open(page,data,{locale='zh-CN',range='today'}={}){
 await page.clock.setFixedTime(new Date(NOW));
 await page.addInitScript(()=>{window.sent=[];window.webkit={messageHandlers:{cockpit:{postMessage(raw){window.sent.push(typeof raw==='string'?JSON.parse(raw):raw);}}}};});
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance:{...appearance,locale},shell:{...shell,range},redBelow:25}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('plugins',{plugins:PLUGINS}))).toBe(true);
 expect(await receive(send('display',{data}))).toBe(true);
}
const actions=page=>page.evaluate(()=>window.sent.filter(m=>m.type==='action').map(m=>m.action));

test('b7-owner-11j the merged unreadable line opens Settings › Subscriptions and its hover names the subscriptions',async({page})=>{
 const data=visualFixture().data;
 for(const row of data.projection.rows.slice(1)){const a=row.accounts[0];a.valueState='none';a.windows=[];a.lastFailure={at:iso(NOW-60000),code:'not_signed_in'};}
 await open(page,data,{locale:'en'});
 const line=page.locator('.pg-overview .mfd-alerts li[data-settings]').filter({hasText:'not read'});
 await expect(line).toHaveCount(1);
 await line.hover();
 const tip=page.locator('.mfd-tip');await expect(tip).toBeVisible();
 for(const row of data.projection.rows.slice(1))await expect(tip).toContainText(row.name.en.split(' / ')[0]);
 await line.click();
 expect(await actions(page)).toContain('openSettingsSubscriptions');
});

function week(){
 const data=visualFixture().data,rows=data.projection.rows,z=rows[1];
 z.id='zai';z.name={en:'ZCode / GLM',zh:'ZCode / GLM'};z.vendorKey='glm';
 data.projection.rows=[rows[0],z];data.subscriptions=data.subscriptions.slice(0,2);data.details.subscriptions=data.details.subscriptions.slice(0,2);
 for(const row of data.projection.rows)for(const w of row.accounts[0].windows)w.resetsAt=null;
 rows[0].accounts[0].windows[1].resetsAt=iso(local(31,5,42)+24*H);
 z.accounts[0].windows[0].resetsAt=iso(local(27,13,4));
 data.details.sessions=[];
 data.details.peaks=[{rowId:'zai',startsAt:iso(local(27,22)),endsAt:iso(local(28,2)),status:'confirmed'}];
 const a=rows[0].accounts[0],w=a.windows[1];
 data.details.forecasts=[{source:rows[0].id,subscriptionRef:a.subscriptionRef,windowId:w.id,runsOutAt:iso(local(28,12)),pace:'tight',basis:'recent-rate',observedAt:iso(NOW-120000)}];
 data.details.subscriptions[0].resetCards={state:'complete',count:1,truncated:false,sources:[],items:[{id:'1'.padStart(64,'0'),expiresAt:iso(NOW+50*H).replace('.000Z','Z')}]};
 return data;
}
for(const [locale,runOut,legendWords,legendRun] of [['zh-CN','预计用完','高峰','预计用完'],['en','est. run-out','Peak','Run-out']])
test(`b7-owner-11b D501 every mark of the 日历 week opens a popover saying what it is, and the header legend names them (${locale})`,async({page})=>{
 await open(page,week(),{locale,range:'7d'});
 await page.locator('.mfd-pk [data-role=page-key][data-mfd="page:calendar"]').click();
 const cal=page.locator('.pg-calendar .cal-page');await expect(cal).toHaveAttribute('data-view','7d');
 const tip=cal.locator('.cal-pop');
 // The run-out line is a hairline: it still hovers (a taller hit area), and the popover says it is a forecast.
 const run=cal.locator('.w7-run').first();await expect(run).toHaveCount(1);
 await run.hover();await expect(tip).toBeVisible();await expect(tip).toContainText(runOut);
 // Every drawn mark carries a popover of its own.
 const marks=cal.locator('.w7-pk,.w7-rc,.w7-run,.w7-chip');
 const n=await marks.count();expect(n).toBeGreaterThan(2);
 expect(await marks.evaluateAll(es=>es.filter(e=>!(e.getAttribute('data-pop')||'').trim()).length)).toBe(0);
 await cal.locator('.w7-pk').first().hover();await expect(tip).toBeVisible();await expect(tip).toContainText(legendWords);
 // The legend: one compact line in the header, with the peak, reset, run-out and news swatches.
 const legend=cal.locator('.cal-head .cal-legend');await expect(legend).toBeVisible();
 await expect(legend).toContainText(legendWords);await expect(legend).toContainText(legendRun);
 await expect(legend.locator('i')).toHaveCount(5);
 expect(await legend.evaluate(e=>e.scrollWidth<=e.clientWidth+1)).toBe(true);
});
