// SPDX-License-Identifier: MIT
// D536-SHORT-1: at every supported screen height the overview keeps at least one alert line and a fully visible foot; only the chart shrinks.
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell,excludePortholeFlicker} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';

test.beforeEach(async({page})=>excludePortholeFlicker(page));
const NOW=new Date(2026,10,4,12).getTime(),H=36e5;
const localDay=back=>{const d=new Date(2026,10,4-back);return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;};
const sums=out=>({inputTokens:null,outputTokens:out,cacheReadTokens:null,cacheWriteTokens:null,cacheHitRatio:null,generationTps:null,observedRequests:1,eligibleRequests:1});
const ranking={measure:'observed-output-tokens',attribution:'unattributed',recent7d:{entities:0,totalObservedOutputTokens:0,top:[]},recent30d:{entities:0,totalObservedOutputTokens:0,top:[]}};
function withAlerts(n){
 const data=visualFixture().data,row=data.projection.rows[0],ref=row.accounts[0].subscriptionRef;
 data.details.resetEvents=Array.from({length:n},(_,i)=>({version:1,id:'synthetic-reset-'+i,provider:'openai',rowId:row.id,status:'confirmed',publishedAt:new Date(NOW-H).toISOString(),expiresAt:new Date(NOW+48*H).toISOString(),
  source:{kind:'publication',publicationId:'0123456789abcdef01234567'}}));
 data.history={version:1,sources:['local-history'],coverage:'local-history',recordingSince:null,dailyFrom:localDay(60),
  subscriptions:[{subscriptionRef:ref,sources:[{source:'codex',bindingBasis:'source-wide-current-binding',recent7d:sums(1),recent30d:sums(1)}]}],
  models:ranking,tools:ranking,daily:[{at:localDay(1),source:'codex',origin:'live',observedOutputTokens:1000},{at:localDay(0),source:'codex',origin:'live',observedOutputTokens:200}],hourly:[],
  projects:{recent7d:[],recent30d:[]},cycles:[],
  cost:{basis:'api-list-price',currency:'USD',pricesAsOf:'2026-11-01',models:{today:[],recent7d:[],recent30d:[]},hourly:[],
   daily:[{at:localDay(1),source:'codex',estimatedUsd:6,pricedTokens:900,unpricedTokens:100},{at:localDay(0),source:'codex',estimatedUsd:3,pricedTokens:180,unpricedTokens:20}]}};
 return data;
}
async function open(page,data,locale){
 await page.addInitScript(()=>{window.webkit={messageHandlers:{cockpit:{postMessage(){}}}};});
 await page.clock.setFixedTime(new Date(NOW));
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance:{...appearance,locale},shell,redBelow:25}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('display',{data}))).toBe(true);
}
// The screen body sizes in CSS px (width x height) the cockpit can take; 150 is the smallest auto-size.
const SIZES=[[320,185],[330,170],[330,150],[330,130]];
for(const [w,h] of SIZES)for(const n of [0,1,4])
 test(`D536-SHORT-1: ${w}x${h} with ${n} alerts keeps an alert line and the whole foot`,async({page})=>{
  await open(page,withAlerts(n),'en');
  await page.evaluate(([w,h])=>{const e=document.querySelector('.mfd-screen');for(const [k,v] of [['width',w],['max-width',w],['height',h],['max-height',h]])e.style.setProperty(k,v+'px','important');},[w,h]);
  await expect(page.locator('.pg-overview .ov-alerts li').first()).toBeVisible();
  await expect.poll(()=>page.locator('.pg-overview .ov-base').count()).toBeGreaterThan(0);
  await expect.poll(()=>page.locator('.pg-overview .ov-alerts').evaluate(e=>Math.round(e.getBoundingClientRect().height))).toBe(h-4-12<140?17:30);
  const g=await page.evaluate(()=>{
   const r=s=>{const e=document.querySelector(s);if(!e)return null;const b=e.getBoundingClientRect();return {top:b.top,bottom:b.bottom,height:b.height};};
   const pg=document.querySelector('.pg-overview').getBoundingClientRect(),pad=parseFloat(getComputedStyle(document.querySelector('.pg-overview')).paddingBottom);
   return {page:{top:pg.top,bottom:pg.bottom},pad,alerts:r('.pg-overview .ov-alerts'),firstLine:r('.pg-overview .ov-alerts li'),top:r('.pg-overview .ov-top'),chart:r('.pg-overview [data-fill="ov"]'),foot:r('.pg-overview .ov-foot'),upd:r('.pg-overview .ov-foot .eng-upd')};
  });
  // below 152 px of page the slot is one 17 px line (V1-FINAL §13); above it two lines
  expect(g.alerts.height).toBeCloseTo(h-4-12<140?17:30,0);
  // at least one alert line, inside the page
  expect(g.firstLine.height).toBeGreaterThan(10);
  expect(g.firstLine.bottom).toBeLessThanOrEqual(g.alerts.bottom+.5);
  // the foot is whole: inside the page box, and the update line is not cut
  expect(g.foot.height).toBeGreaterThanOrEqual(11.5);
  expect(g.foot.bottom).toBeLessThanOrEqual(g.page.bottom+.5);
  expect(g.upd.bottom).toBeLessThanOrEqual(g.page.bottom+.5);
  // regions do not overlap: alerts, totals, chart, foot in order
  expect(g.top.top).toBeGreaterThanOrEqual(g.alerts.bottom-.5);
  expect(g.chart.top).toBeGreaterThanOrEqual(g.top.bottom-.5);
  expect(g.foot.top).toBeGreaterThanOrEqual(g.chart.bottom-.5);
  expect(g.chart.height).toBeGreaterThan(20);
 });
