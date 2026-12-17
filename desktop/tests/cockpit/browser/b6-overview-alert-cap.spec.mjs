// SPDX-License-Identifier: MIT
// D536 (2026-12-01, supersedes owner build 6's budget): the Overview's alert slot is fixed (30 px, two lines, "+N ▸" ends line 2) so the
// totals row and the chart never move; a tooltip never covers the totals headline. Built page, synthetic data.
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell,excludePortholeFlicker} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';

test.beforeEach(async({page})=>excludePortholeFlicker(page));
const NOW=new Date(2026,10,4,12).getTime(),H=36e5;
const localDay=back=>{const d=new Date(2026,10,4-back);return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;};
const sums=out=>({inputTokens:null,outputTokens:out,cacheReadTokens:null,cacheWriteTokens:null,cacheHitRatio:null,generationTps:null,observedRequests:1,eligibleRequests:1});
const ranking={measure:'observed-output-tokens',attribution:'unattributed',recent7d:{entities:0,totalObservedOutputTokens:0,top:[]},recent30d:{entities:0,totalObservedOutputTokens:0,top:[]}};
// Priced usage (so the bars exist) and n confirmed resets, one alert line each.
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
const box=(page,sel)=>page.locator(sel).first().evaluate(e=>{const r=e.getBoundingClientRect();return {top:r.top,bottom:r.bottom,left:r.left,right:r.right,height:r.height};});

const slot=async page=>({
 alerts:await box(page,'.pg-overview .ov-alerts'),top:await box(page,'.pg-overview .ov-top'),chart:await box(page,'.pg-overview [data-fill="ov"]'),
 base:await page.locator('.pg-overview .ov-base').evaluate(e=>e.getBoundingClientRect().bottom),foot:await box(page,'.pg-overview .ov-foot')});

// D536 R1..R4: the alert slot is fixed, so the totals row, the chart and its baseline sit at the same place for 0, 1 and 4 alerts.
for(const locale of ['en','zh-CN'])
 test(`D536: the totals row and the chart baseline do not move with 0, 1 or 4 alerts (${locale})`,async({page})=>{
  const got=[];
  for(const n of [0,1,4]){
   await open(page,withAlerts(n),locale);
   const a=await slot(page);got.push(a);
   expect(a.alerts.height).toBeCloseTo(30,0);
   await expect(page.locator('.pg-overview .ov-alerts li')).toHaveCount(n===0?1:Math.min(n,2));
   if(n===0)await expect(page.locator('.pg-overview .ov-none')).toHaveText('');// D667: an empty slot is blank, never "no notices" beside a lit lamp
   if(n>2){await expect(page.locator('.pg-overview .ov-alerts li').last().locator('.ov-more')).toHaveText('+'+(n-2)+' ▸');await page.locator('.pg-overview .ov-more').click();await expect(page.locator('.mfd-alerts.all li')).toHaveCount(n);}
  }
  for(const k of ['top','chart','foot'])for(const side of ['top','bottom','left','right'])expect(got[1][k][side]).toBeCloseTo(got[0][k][side],1),expect(got[2][k][side]).toBeCloseTo(got[0][k][side],1);
  expect(got[1].base).toBeCloseTo(got[0].base,1);expect(got[2].base).toBeCloseTo(got[0].base,1);
 });

for(const locale of ['en','zh-CN'])
 test(`D536: the chart fills the width with 7 bars slots and a label under each day (${locale})`,async({page})=>{
  await open(page,withAlerts(1),locale);
  await expect(page.locator('.pg-overview .ov-bucket')).toHaveCount(7);
  await expect(page.locator('.pg-overview .ov-ax')).toHaveCount(7);
  await expect(page.locator('.pg-overview .ov-ax.cur')).toHaveText(locale==='en'?'Today':'今天');
  const [area,svg]=await Promise.all([box(page,'.pg-overview [data-fill="ov"]'),box(page,'.pg-overview svg.ov-chart')]);
  expect(Math.abs(svg.right-area.right)).toBeLessThan(2);expect(Math.abs(svg.left-area.left)).toBeLessThan(2);
  // each label is centred under its slot
  const slots=await page.locator('.pg-overview .ov-hit').evaluateAll(es=>es.map(e=>{const r=e.getBoundingClientRect();return (r.left+r.right)/2;}));
  const labels=await page.locator('.pg-overview .ov-ax').evaluateAll(es=>es.map(e=>{const r=e.getBoundingClientRect();return (r.left+r.right)/2;}));
  labels.forEach((x,i)=>expect(Math.abs(x-slots[i])).toBeLessThan(3));
 });

// D667 (supersedes D536 / b8-owner-47's fixed bottom key row): the big screen reaches the bottom of the console on every page;
// a page's display options float over its bottom edge only while the pointer is on the big screen (or the keyboard is in it),
// and none of them is a time range (the strip's keys are the one range).
for(const locale of ['en','zh-CN'])
 test(`D667: no bottom key row on any page; the display bar shows only on hover and never carries the range (${locale})`,async({page})=>{
  await open(page,withAlerts(1),locale);
  const bar=page.locator('[data-role=screen] .mfd-ok'),shown=()=>bar.evaluate(e=>{const s=getComputedStyle(e);return s.display!=='none'&&s.opacity==='1';});
  for(const id of ['overview','sub','tune','where','calendar']){
   await page.locator(`.mfd-pk [data-role=page-key][data-mfd="page:${id}"]`).click();await page.mouse.move(2,2);
   await expect(page.locator('.mfd-ok [data-opt="range"]')).toHaveCount(0);
   await expect.poll(shown,`${id}: hidden while the pointer is away`).toBe(false);
   const [screen,mfd]=await Promise.all([box(page,'.dk-mfd .mfd-screen'),box(page,'.dk-mfd')]);
   expect(Math.abs(screen.bottom-mfd.bottom),`${id}: the screen takes the old key row`).toBeLessThan(1);
  }
  await page.locator('.mfd-pk [data-role=page-key][data-mfd="page:overview"]').click();await page.locator('[data-role=screen] .mfd-screen').hover();
  await expect.poll(shown,'the overview shows its bar on hover').toBe(true);
  await expect(bar.locator('[data-opt]')).toHaveCount(2);await expect(bar.locator('[data-opt="chart"]')).toBeVisible();
 });

for(const locale of ['en','zh-CN'])
 test(`b6: the "On this Mac" tooltip sits below the totals row, never over its headline (${locale})`,async({page})=>{
  await open(page,withAlerts(2),locale);
  const top=page.locator('.pg-overview .ov-top');
  await top.hover({position:{x:6,y:6}});
  const tip=page.locator('[data-role=screen] .mfd-tip');await expect(tip).toBeVisible();
  const t=await box(page,'.dk-mfd .mfd-tip'),r=await box(page,'.pg-overview .ov-top');
  expect(t.top).toBeGreaterThanOrEqual(r.bottom-.5);
 });

for(const locale of ['en','zh-CN'])
 for(const n of [1,2])
  test(`b6: an alert line's tooltip never covers the totals headline, with ${n} alert(s) (${locale})`,async({page})=>{
   await open(page,withAlerts(n),locale);
   const rows=page.locator('.pg-overview .mfd-alerts li[data-tip]');await expect(rows).toHaveCount(n);
   const first=await box(page,'.pg-overview .mfd-alerts li[data-tip]');
   await page.mouse.move(first.left+6,(first.top+first.bottom)/2);
   await expect(page.locator('[data-role=screen] .mfd-tip')).toBeVisible();
   const t=await box(page,'.dk-mfd .mfd-tip'),head=await box(page,'.pg-overview .ov-top');
   expect(t.bottom<=head.top+.5||t.top>=head.bottom-.5).toBe(true);
   await expect(page.locator('[data-role=screen] .mfd-tip')).not.toBeEmpty();
   // the totals row's own tip still sits below it when space permits
   await page.mouse.move(head.left+6,head.top+6);
   const own=await box(page,'.dk-mfd .mfd-tip');
   expect(own.top).toBeGreaterThanOrEqual(head.bottom-.5);
  });
