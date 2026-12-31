// SPDX-License-Identifier: MIT
// D501: day, week and month on the TE quota tape. Keep the local-time boundaries,
// overnight peak and original day/week resets across the November–December boundary.
// Built page through its normal bridge; synthetic data only. The page has no timers, so a fixed clock is enough.
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';
import {mountCalendar} from '../calendar-fixture.mjs';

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
async function open(page,{locale='zh-CN',range='today',data=band(),now=NOW,skin='graphite'}={}){
 await page.clock.setFixedTime(new Date(now));
 await page.addInitScript(()=>{window.__posts=[];window.webkit={messageHandlers:{cockpit:{postMessage(raw){window.__posts.push(JSON.parse(raw));}}}};});
 await page.goto('/?skin=te&pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance:{...appearance,locale,theme:skin==='grey'?'day':'night'},skin,shell:{...shell,range},redBelow:25}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('plugins',{plugins:PLUGINS}))).toBe(true);
 expect(await receive(send('display',{data}))).toBe(true);
 const cal=page.locator('[data-role=quota-tape]');
 await expect(cal).toHaveAttribute('data-range',range);
 return {cal,send,receive};
}
async function openCalendar(page,options){
 const {send,receive}=await open(page,options);
 const cal=await mountCalendar(page,options.data,options.locale,'today');
 return {cal,send,async receive(raw){
  const accepted=await receive(raw);
  if(accepted)await page.evaluate(message=>window.redrawCalendar(JSON.parse(message)),raw);
  return accepted;
 }};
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

for(const skin of ['graphite','grey'])for(const locale of ['en','zh-CN'])
test('#3493 a retained account shows its arrival and only the waiting account counts down ('+skin+', '+locale+')',async({page})=>{
 await page.setViewportSize({width:636,height:951});
 const now=local(30,7),data=band(),row=data.projection.rows[0],a=row.accounts[0];
 const b={...structuredClone(a),subscriptionRef:'00000000000000cc'};
 row.accounts.push(b);data.subscriptions.push({subscriptionRef:b.subscriptionRef,accounts:[]});
 a.valueState='retained';a.freshUntil=iso(now-H);
 const at=iso(local(30,10)),event={version:1,id:'direct-1130',provider:'openai',rowId:row.id,kind:'direct_reset',status:'announced',
  publishedAt:iso(now-H),expiresAt:iso(now+24*H),source:{kind:'publication',publicationId:'0123456789abcdef01234567'},
  schedule:{from:at,through:at,precision:'window'},arrivals:[{subscriptionRef:a.subscriptionRef,state:'arrived',arrivedAt:iso(now-600e3)},
   {subscriptionRef:b.subscriptionRef,state:'not_arrived'}]};
 data.details.resetEvents=[event];
 const {cal,send,receive}=await openCalendar(page,{locale,skin,data,now});
 await expect(page.locator('[data-role=te-deck]')).toHaveAttribute('data-finish',skin==='grey'?'silver':'black');
 const check=async prefix=>{
  const chip=cal.locator('.'+prefix+'-rc.official.past'),badge=cal.locator('.'+prefix+'-nt');
  await expect(badge).toHaveText('07:00');
  await expect(chip).toBeVisible();
  const [c,t]=await Promise.all([chip.boundingBox(),badge.boundingBox()]);
  expect(t.x+t.width).toBeLessThanOrEqual(c.x);
  const lines=await cal.locator('.'+prefix+'-now').evaluateAll(es=>es.map(el=>Number(getComputedStyle(el).zIndex)));
  expect(lines).toHaveLength(prefix==='ag'?1:2);
  expect(await chip.evaluate(el=>Number(getComputedStyle(el).zIndex))).toBeGreaterThan(Math.max(...lines));
  await expect(chip).toHaveCSS('background-color','rgb(13, 16, 21)');
 };
 await check('ag');
 const arrived=cal.locator('.ag-rc.official.past'),upcoming=cal.locator('.ag-w.official .aw-w');
 await expect(arrived).toContainText(locale==='en'?'Reset on this account since 06:50':'本账号 06:50 起已重置');
 await expect(arrived).not.toHaveClass(/\bann\b/);
 await expect(upcoming).toHaveCount(1);
 await expect(upcoming).toContainText('2');
 expect(await cal.locator('.ag-rc.official,.ag-w.official .aw-w').evaluateAll(es=>es.every(e=>e.scrollWidth<=e.clientWidth+1&&e.scrollHeight<=e.clientHeight+1))).toBe(true);
 await arrived.hover();
 await expect(cal.locator('.cal-pop .cp-l')).not.toContainText(locale==='en'?'in ':'后');
 expect(await receive(send('shell',{...shell,range:'7d'}))).toBe(true);
 await expect(cal).toHaveAttribute('data-view','7d');
 await check('w7');
 const chips=cal.locator('.w7-rc.official');
 await expect(chips).toHaveCount(2);
 const [past,live]=await Promise.all([cal.locator('.w7-rc.official.past').boundingBox(),cal.locator('.w7-rc.official.news').boundingBox()]);
 expect(live.y).toBeGreaterThanOrEqual(past.y+past.height-.5);
 event.arrivals[1]={...event.arrivals[0],subscriptionRef:b.subscriptionRef};
 expect(await receive(send('display',{data}))).toBe(true);
 await expect(chips).toHaveCount(1);
 await expect(chips).toHaveText(locale==='en'?'Reset':'重置');
 expect(await receive(send('shell',{...shell,range:'today'}))).toBe(true);
 await expect(upcoming).toHaveCount(0);
 await expect(cal.locator('.ag-rc.official.news')).toHaveCount(0);
 await check('ag');
});

for(const locale of ['en','zh-CN'])
test('#3956 a confirmed reset names both accounts on the chips and the tool on the shared news line ('+locale+')',async({page})=>{
 const data=band(),row=data.projection.rows[0],a=row.accounts[0],b={...structuredClone(a),subscriptionRef:'00000000000000cc'};
 // Keep the month cell's two slots for the two official records.
 data.projection.rows=[row];
 data.subscriptions=data.subscriptions.slice(0,1);
 data.details.subscriptions=data.details.subscriptions.slice(0,1);
 data.details.peaks=[];
 data.details.forecasts=[];
 delete data.details.subscriptions[0].resetCards;
 for(const account of [a,b])for(const window of account.windows)window.resetsAt=null;
 b.plan={id:'plus',name:{en:'Plus',zh:'Plus'}};
 row.accounts.push(b);data.subscriptions.push({subscriptionRef:b.subscriptionRef,accounts:[]});
 const event={version:1,id:'confirmed-1130',provider:'openai',rowId:row.id,kind:'direct_reset',status:'confirmed',
  publishedAt:iso(NOW-H),confirmedAt:iso(NOW-H),expiresAt:iso(NOW+24*H),
  source:{kind:'publication',publicationId:'0123456789abcdef01234567'},
  arrivals:[a,b].map(account=>({subscriptionRef:account.subscriptionRef,state:'not_arrived'}))};
 data.details.resetEvents=[event];
 const {cal,send,receive}=await openCalendar(page,{locale,data});
 const news=cal.locator('.cal-news'),chips=cal.locator('.ag-chip.official');
 await expect(chips).toHaveCount(2);
 await expect(chips.nth(1)).toContainText('Plus');
 await expect(news).not.toContainText('Plus');
 await expect(news).toContainText(locale==='en'?'Official reset confirmed':'官方重置已确认');
 const label=await cal.locator('.ag-adl').boundingBox();
 expect((await chips.first().boundingBox()).x).toBeGreaterThan(label.x+label.width);
 event.arrivals[0]={subscriptionRef:a.subscriptionRef,state:'arrived',arrivedAt:iso(NOW-H)};
 event.arrivals[1].state='cannot_tell';
 expect(await receive(send('display',{data}))).toBe(true);
 await expect(news).toContainText('Plus');
 const unknown=locale==='en'?'Reset on this account: unknown':'本账号重置情况未知';
 await expect(news).toContainText(unknown);
 await chips.nth(1).hover();
 await expect(cal.locator('.cal-pop')).toContainText(unknown);
 event.arrivals[1].state='not_arrived';
 expect(await receive(send('display',{data}))).toBe(true);
 await expect(news).toContainText(locale==='en'?'Reset not seen on this account yet':'本账号尚未见重置');
 await expect(news).toContainText('11/30');
 expect(await news.evaluate(el=>{
  const [dot,text]=el.children;
  return dot.offsetWidth===10 && text.offsetLeft>=dot.offsetLeft+dot.offsetWidth+4 &&
    text.scrollWidth<=text.clientWidth+1 && text.getBoundingClientRect().bottom<=el.getBoundingClientRect().bottom+1;
 })).toBe(true);
 for(const [range,selector] of [['7d','.w7-chip'],['30d','.mo-m']]){
  expect(await receive(send('shell',{...shell,range}))).toBe(true);
  const marks=cal.locator(selector+'.official');
  await expect(marks).toHaveCount(2);
  await expect(marks).toHaveText(Array(2).fill(locale==='en'?'Reset':'重置'));
  expect(await marks.evaluateAll(es=>es.every(el=>el.scrollWidth<=el.clientWidth+1 &&
    el.scrollHeight<=el.clientHeight+1 && getComputedStyle(el).whiteSpace==='nowrap'))).toBe(true);
 }
 expect(await receive(send('shell',{...shell,range:'today'}))).toBe(true);
 const yesterday=iso(local(29,20));
 event.schedule={from:yesterday,through:yesterday,precision:'deadline'};
 expect(await receive(send('display',{data}))).toBe(true);
 await expect(news).toContainText('11/29 20:00');
 event.kind='reset_credit';
 delete event.schedule;
 delete event.arrivals;
 expect(await receive(send('display',{data}))).toBe(true);
 const banked=cal.locator('.ag-chip.credit');
 await expect(banked).toHaveCount(2);
 await expect(banked.nth(1)).toContainText('Plus');
 expect(await banked.evaluateAll(es=>es.every(el=>el.scrollWidth<=el.clientWidth+1))).toBe(true);
});
