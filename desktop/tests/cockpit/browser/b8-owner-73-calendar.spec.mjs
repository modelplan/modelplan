// SPDX-License-Identifier: MIT
// b8-owner-73 (D466, D501, D519; approved design-audit-1202 week/day views): one reset message is drawn once, in whole words
// (never a cut "官方重"), with the D466 dot (hollow = announced, solid = confirmed); the legend has its own row; the day and
// week views run on a scrollable 24 h axis with a line and a label for every hour.
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell,excludePortholeFlicker} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';

test.beforeEach(async({page})=>excludePortholeFlicker(page));
const local=(d,h,m=0,mo=11)=>new Date(2026,mo,d,h,m).getTime(),NOW=local(2,20,54),iso=t=>new Date(t).toISOString();
const PLUGINS={version:1,entries:[{id:'calendar',enabled:true,pinned:false},{id:'resources',enabled:true,pinned:false}],settings:{}};
const event=(rowId,id,status,extra)=>({version:1,id,rowId,provider:'openai',kind:'direct_reset',status,publishedAt:iso(local(2,12,44)),expiresAt:iso(local(9,0)),source:{kind:'publication',publicationId:'0123456789abcdef01234567'},...extra});
function data(){
 const d=visualFixture().data,rows=d.projection.rows;
 d.projection.rows=[rows[0]];d.subscriptions=d.subscriptions.slice(0,1);d.details.subscriptions=d.details.subscriptions.slice(0,1);
 for(const w of rows[0].accounts[0].windows)w.resetsAt=null;
 d.details.sessions=[];d.details.peaks=[];d.details.forecasts=[];
 const id=rows[0].id;
 d.details.resetEvents=[
  // A was announced and then confirmed by C (confirms): one event, one place. B is another announcement, due tomorrow 16:00.
  event(id,'a','announced',{publishedAt:iso(local(2,9,0)),schedule:{from:iso(local(2,20,0)),through:iso(local(2,20,0)),precision:'deadline'}}),
  event(id,'c','confirmed',{confirms:'a',publishedAt:iso(local(2,20,40)),confirmedAt:iso(local(2,20,40)),confirmedAtBasis:'published'}),
  event(id,'b','announced',{publishedAt:iso(local(2,12,44)),schedule:{from:iso(local(3,16,0)),through:iso(local(3,16,0)),precision:'deadline'}}),
 ];
 return d;
}
async function open(page,{locale='zh-CN',range='7d'}={}){
 await page.clock.setFixedTime(new Date(NOW));
 await page.addInitScript(()=>{window.__posts=[];window.webkit={messageHandlers:{cockpit:{postMessage(raw){window.__posts.push(JSON.parse(raw));}}}};});
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance:{...appearance,locale},shell:{...shell,range},redBelow:25}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('plugins',{plugins:PLUGINS}))).toBe(true);
 expect(await receive(send('display',{data:data()}))).toBe(true);
 await page.locator('.mfd-pk [data-role=page-key][data-mfd="page:calendar"]').click();
 const cal=page.locator('.pg-calendar .cal-page');await expect(cal).toHaveAttribute('data-view',range);
 return {cal};
}
async function loadOnly(page,events){
 await page.clock.setFixedTime(new Date(NOW));
 await page.addInitScript(()=>{window.__posts=[];window.webkit={messageHandlers:{cockpit:{postMessage(raw){window.__posts.push(JSON.parse(raw));}}}};});
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance:{...appearance,locale:'zh-CN'},shell:{...shell,range:'7d'},redBelow:25}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 const d=data();d.details.resetEvents=events(d.projection.rows[0].id);
 expect(await receive(send('display',{data:d}))).toBe(true);
}
const whole=e=>e.scrollWidth<=e.clientWidth+1;

for(const [locale,ann,conf] of [['zh-CN','公告','重置'],['en','News','Reset']])
test('b8-owner-73 week: the confirmed event is drawn once, announcements say a whole word with the right dot ('+locale+')',async({page})=>{
 const {cal}=await open(page,{locale});
 // A (announced, then confirmed by C) is not drawn beside C; B stays. Two official marks in all, never three.
 await expect(cal.locator('[data-pop].official')).toHaveCount(2);
 const confirmed=cal.locator('.w7-chip.official.conf'),announced=cal.locator('.w7-rc.official.ann');
 await expect(confirmed).toHaveCount(1);await expect(announced).toHaveCount(1);
 await expect(confirmed).toHaveText(conf);await expect(announced).toHaveText(ann);
 const label=await cal.locator('.w7-adl').boundingBox();
 expect((await confirmed.boundingBox()).x).toBeGreaterThan(label.x+label.width);
 expect(await confirmed.evaluate(el=>getComputedStyle(el).whiteSpace)).toBe('nowrap');
 expect(await confirmed.evaluate(whole)).toBe(true);expect(await announced.evaluate(whole)).toBe(true);
 const dot=async l=>l.evaluate(e=>{const s=getComputedStyle(e,'::before');return {w:s.width,bg:s.backgroundColor,border:s.borderTopWidth};});
 const hollow=await dot(announced),solid=await dot(confirmed);
 expect(hollow.bg).toBe('rgba(0, 0, 0, 0)');expect(solid.bg).not.toBe('rgba(0, 0, 0, 0)');expect(hollow.w).toBe(solid.w);
 // The popover of the announcement says the whole sentence.
 await announced.hover();
 await expect(cal.locator('.cal-pop')).toContainText(locale==='en'?'Official reset · announced':'官方额度重置 · 已公告');
});

test('b8-owner-73 week: the legend has a row of its own, whole, under the date and the filter',async({page})=>{
 const {cal}=await open(page);
 const [head,legend,range]=await Promise.all([cal.locator('.cal-head').boundingBox(),cal.locator('.cal-head .cal-legend').boundingBox(),cal.locator('.cal-head .cal-range').boundingBox()]);
 expect(legend.y).toBeGreaterThanOrEqual(range.y+range.height-1);expect(legend.x).toBeLessThanOrEqual(head.x+1);
 expect(await cal.locator('.cal-head .cal-legend').evaluate(whole)).toBe(true);
 await expect(cal.locator('.cal-head .cal-legend')).toContainText('预计用完');
 await expect(cal.locator('.cal-head .cal-legend .lg-off')).toHaveCount(1);await expect(cal.locator('.cal-head .cal-legend .lg-conf')).toHaveCount(1);
});

for(const range of ['today','7d'])
test('b8-owner-73 '+range+': a line and a label for every hour on a scrollable axis that opens at the now line',async({page})=>{
 const {cal}=await open(page,{range});
 const axis=range==='today'?'.ag-in':'.w7-in',scroller=range==='today'?'.ag-body':'.w7-body',labels=range==='today'?'.ag-h':'.w7-hl',lines=range==='today'?'.ag-g':'.w7-g';
 await expect(cal.locator(labels)).toHaveCount(range==='today'?24:23);await expect(cal.locator(lines)).toHaveCount(range==='today'?24:23);
 const [box,inner]=await Promise.all([cal.locator(scroller).boundingBox(),cal.locator(axis).boundingBox()]);
 expect(inner.height).toBeGreaterThan(box.height*1.5);// more axis than screen: it scrolls
 expect(await cal.locator(scroller).evaluate(e=>e.scrollTop)).toBeGreaterThan(0);// and opens down the day, near now (20:54)
 const now=await cal.locator(range==='today'?'.ag-now':'.w7-now:not(.across)').boundingBox();
 expect(now.y).toBeGreaterThanOrEqual(box.y-1);expect(now.y).toBeLessThanOrEqual(box.y+box.height+1);
 // Scrolling by hand sticks across a redraw of the page.
 await cal.locator(scroller).evaluate(e=>{e.scrollTop=0;e.dispatchEvent(new Event('scroll'));});
 expect(await cal.locator(scroller).evaluate(e=>e.scrollTop)).toBe(0);
});

test('b8-owner-73 dot: the key shows ONE dot for the newest phase; an older confirmed event does not turn a newer announcement solid',async({page})=>{
 // B is a newer announcement; X is an older, still-live confirmed event (before the fix any confirmed event made the dot solid).
 await loadOnly(page,id=>[event(id,'x','confirmed',{publishedAt:iso(local(2,4,0)),confirmedAt:iso(local(2,4,44)),confirmedAtBasis:'published'}),
  event(id,'b','announced',{publishedAt:iso(local(2,12,44)),schedule:{from:iso(local(3,16,0)),through:iso(local(3,16,0)),precision:'deadline'}})]);
 await expect(page.locator('[data-role=quota-panel] .ek .ek-news')).toHaveCount(1);
 await expect(page.locator('[data-role=quota-panel] .ek .ek-news')).toHaveClass(/hollow/);
});

test('b8-owner-73 dot: a confirmation that names its announcement is the one solid dot',async({page})=>{
 await loadOnly(page,id=>[event(id,'a','announced',{publishedAt:iso(local(2,9,0)),schedule:{from:iso(local(2,20,0)),through:iso(local(2,20,0)),precision:'deadline'}}),
  event(id,'c','confirmed',{confirms:'a',publishedAt:iso(local(2,20,40)),confirmedAt:iso(local(2,20,40)),confirmedAtBasis:'published'})]);
 await expect(page.locator('[data-role=quota-panel] .ek .ek-news')).toHaveCount(1);
 await expect(page.locator('[data-role=quota-panel] .ek .ek-news')).toHaveClass(/solid/);
});
