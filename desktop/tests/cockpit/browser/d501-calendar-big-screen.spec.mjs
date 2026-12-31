// SPDX-License-Identifier: MIT
// D501 (owner-approved calendar big screen, option A, mocks 2026-11-30; D499): the 日历 page is the Apple day, week and month
// view filling the whole screen. 今天 = the day view (00–24, an all-day lane, the teal now line) with the "next 24 hours" list on
// its right; 7天 = the week view; 30天 = the month view (Sunday first). Pointing at a mark opens a popover with its details; a click
// on a day opens that day's list as a popover; the legend sits in the header; the bottom range keys 今天 / 7天 / 30天 pick the view.
// Built page through its normal bridge; synthetic data only. The page has no timers, so a fixed clock is enough.
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell,excludePortholeFlicker} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';

test.beforeEach(async({page})=>excludePortholeFlicker(page));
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
 return data;
}
async function open(page,{locale='zh-CN',range='today',data=band(),now=NOW,skin='graphite'}={}){
 await page.clock.setFixedTime(new Date(now));
 await page.addInitScript(()=>{window.__posts=[];window.webkit={messageHandlers:{cockpit:{postMessage(raw){window.__posts.push(JSON.parse(raw));}}}};});
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance:{...appearance,locale},skin,shell:{...shell,range},redBelow:25}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('plugins',{plugins:PLUGINS}))).toBe(true);
 expect(await receive(send('display',{data}))).toBe(true);
 await page.locator('.mfd-pk [data-role=page-key][data-mfd="page:calendar"]').click();
 const cal=page.locator('.pg-calendar .cal-page');await expect(cal).toHaveAttribute('data-view',range);
 return {cal,send,receive};
}
const inside=(inner,outer,slack=1)=>inner.x>=outer.x-slack&&inner.y>=outer.y-slack&&inner.x+inner.width<=outer.x+outer.width+slack&&inner.y+inner.height<=outer.y+outer.height+slack;
/** The page fills its screen and nothing spills out of it. */
async function fills(page,cal,bodySel){
 const [screen,box,body]=await Promise.all([page.locator('.pg-calendar').evaluate(e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e),p=k=>parseFloat(s['padding'+k]);return {width:r.width-p('Left')-p('Right'),height:r.height-p('Top')-p('Bottom')};}),cal.boundingBox(),cal.locator(bodySel).boundingBox()]);
 expect(box.width).toBeGreaterThan(screen.width-3);expect(box.height).toBeGreaterThan(screen.height-3);// the page takes the screen's whole content area
 expect(body.y+body.height).toBeGreaterThan(box.y+box.height-4);// the view takes the rest of the screen under the header
 expect(body.height).toBeGreaterThan(box.height*.7);
 expect(await cal.evaluate(e=>e.scrollHeight<=e.clientHeight+1&&e.scrollWidth<=e.clientWidth+1)).toBe(true);
 const head=await cal.locator('.cal-head').boundingBox(),legend=await cal.locator('.cal-head .cal-legend').boundingBox();
 expect(inside(legend,head,.5)).toBe(true);// the legend is in the header
 expect(await cal.locator('.cal-head .cal-legend').evaluate(e=>e.scrollWidth<=e.clientWidth+1)).toBe(true);// and nothing of it is cut
}

for(const locale of ['zh-CN','en'])
test('D501 今天 is the Apple day view with the next 24 hours on its right, filling the screen ('+locale+')',async({page})=>{
 const {cal}=await open(page,{locale});
 await fills(page,cal,'.cal-ag');
 const [day,side,lane]=await Promise.all([cal.locator('.ag-day').boundingBox(),cal.locator('.ag-side').boundingBox(),cal.locator('.ag-lane').boundingBox()]);
 expect(side.x).toBeGreaterThanOrEqual(day.x+day.width);expect(day.width).toBeGreaterThan(side.width);
 expect(lane.height).toBeGreaterThan(100);
 await expect(cal.locator('.ag-h')).toHaveCount(24);// one label per hour (Apple day view), on a scrollable axisawait expect(cal.locator('.ag-adl')).toHaveText(locale==='en'?'All day':'全天');
 // The now line is at 09:02 of the day, in the cockpit teal, with its time in the gutter.
 const now=await cal.locator('.ag-now').boundingBox();expect(Math.abs((now.y-lane.y)/lane.height-(9+2/60)/24)).toBeLessThan(.02);
 await expect(cal.locator('.ag-nt')).toHaveText('09:02');
 expect(await cal.locator('.ag-now').evaluate(e=>getComputedStyle(e).backgroundColor)).toBe('rgb(127, 240, 214)');
 // The peak that ends at 02:00 is a block at the top of the day; tonight's starts at 22:00.
 await expect(cal.locator('.ag-pk')).toHaveCount(2);
 const [first,last]=await Promise.all([cal.locator('.ag-pk').first().boundingBox(),cal.locator('.ag-pk').last().boundingBox()]);
 expect(first.y).toBeLessThan(lane.y+4);expect(last.y+last.height).toBeGreaterThan(lane.y+lane.height-4);
 // Chips never overlap; every mark sits inside the day column.
 const chips=await cal.locator('.ag-rc').evaluateAll(es=>es.map(e=>{const r=e.getBoundingClientRect();return [r.top,r.bottom];}).sort((a,b)=>a[0]-b[0]));
 expect(chips.length).toBe(2);for(let i=1;i<chips.length;i++)expect(chips[i][0]).toBeGreaterThanOrEqual(chips[i-1][1]-.5);
 for(const m of await cal.locator('.ag-lane [data-pop]').all())expect(inside(await m.boundingBox(),lane,1.5)).toBe(true);
 // The list: the state now, then the items of the next 24 hours with their time and how far away they are.
 await expect(cal.locator('.ag-now-pill')).toContainText(locale==='en'?'Now 09:02':'现在 09:02');
 await expect(cal.locator('.ag-w').first().locator('b')).toHaveText('10:00');await expect(cal.locator('.ag-w').first().locator('em')).toContainText(locale==='en'?'in 58m':'58m 后');
 await expect(cal.locator('.cal-more')).toHaveText(locale==='en'?'7d ›':'7天 ›');
 // Nothing of the state pill, the list rows or the later line is cut (they wrap rather than ellipsize).
 expect(await cal.locator('.ag-now-pill,.ag-w .aw-w,.cal-later span,.ag-w .aw-t').evaluateAll(es=>es.filter(e=>e.scrollWidth>e.clientWidth+1).length)).toBe(0);
 // Pointing at a chip opens its popover, leaving it closes it.
 await cal.locator('.ag-rc').first().hover();
 const pop=cal.locator('.cal-pop');await expect(pop).toBeVisible();await expect(pop).toContainText(locale==='en'?'5h reset':'5小时额度重置');
 expect(inside(await pop.boundingBox(),await cal.boundingBox(),1)).toBe(true);
 await page.mouse.move(5,5);await expect(pop).toHaveCount(0);
});

for(const locale of ['zh-CN','en'])
test('D501 7天 is the Apple week view: day headers, an all-day lane, a 0–24 grid, filling the screen ('+locale+')',async({page})=>{
 const {cal}=await open(page,{locale,range:'7d'});
 await fills(page,cal,'.cal-wk7');
 await expect(cal.locator('.w7-dh')).toHaveCount(7);await expect(cal.locator('.w7-dh.today')).toHaveCount(1);await expect(cal.locator('.w7-dh.we')).toHaveCount(2);
 const body=await cal.locator('.w7-body').boundingBox();expect(body.height).toBeGreaterThan(100);
 // Seven equal columns; the all-day lane sits between the headers and the grid.
 const xs=await cal.locator('.w7-col').evaluateAll(es=>es.map(e=>e.getBoundingClientRect().width));
 expect(xs).toHaveLength(7);expect(Math.max(...xs)-Math.min(...xs)).toBeLessThan(1);
 const [days,ad]=await Promise.all([cal.locator('.w7-days').boundingBox(),cal.locator('.w7-ad').boundingBox()]);expect(ad.y).toBeGreaterThanOrEqual(days.y+days.height-.5);expect(body.y).toBeGreaterThanOrEqual(ad.y+ad.height-.5);
 // The reserve expiry is an all-day chip on Friday; peaks are blocks the width of their day; resets are chips at their time.
 await expect(cal.locator('.w7-chip.reserve')).toHaveCount(1);
 const fri=await cal.locator('.w7-col').nth(4).boundingBox(),res=await cal.locator('.w7-chip.reserve').boundingBox();expect(res.x).toBeGreaterThanOrEqual(fri.x-1);expect(res.x+res.width).toBeLessThanOrEqual(fri.x+fri.width+1);
 const pk=await cal.locator('.w7-pk').first().boundingBox();expect(pk.width).toBeGreaterThan(fri.width-5);
 await expect(cal.locator('.w7-run')).toHaveCount(1);await expect(cal.locator('.w7-now.across')).toHaveCount(1);
 // The grid is a scrollable 24 h axis, one line and one label per hour; the now line is on the axis at 09:02 and in view at first paint.
 const axis=await cal.locator('.w7-in').boundingBox(),nowLine=await cal.locator('.w7-now:not(.across)').boundingBox();
 expect(Math.abs((nowLine.y-axis.y)/axis.height-(9+2/60)/24)).toBeLessThan(.02);
 await expect(cal.locator('.w7-hl')).toHaveCount(23);await expect(cal.locator('.w7-g')).toHaveCount(23);
 expect(nowLine.y).toBeGreaterThanOrEqual(body.y-1);expect(nowLine.y).toBeLessThanOrEqual(body.y+body.height+1);
 for(const m of await cal.locator('.w7-in [data-pop]').all())expect(inside(await m.boundingBox(),axis,1.5)).toBe(true);
 // Hover: a popover with the details, gone when the pointer leaves; a click on a day header opens that day's list.
 await cal.locator('.w7-rc.resetWeek').first().hover();
 const pop=cal.locator('.cal-pop');await expect(pop).toBeVisible();await expect(pop).toContainText(locale==='en'?'Weekly reset':'每周额度重置');
 expect(inside(await pop.boundingBox(),await cal.boundingBox(),1)).toBe(true);
 await page.mouse.move(5,5);await expect(pop).toHaveCount(0);
 await cal.locator('.w7-dh').nth(4).click();
 await expect(pop).toHaveCount(1);await expect(pop).toHaveClass(/day/);await expect(pop.locator('.cp-r').first()).toContainText(locale==='en'?/xpires/:'储备到期');
 await expect(cal.locator('.w7-dh').nth(4)).toHaveAttribute('aria-pressed','true');
 await page.keyboard.press('Escape');await expect(pop).toHaveCount(0);
});

for(const locale of ['zh-CN','en'])
test('D501 30天 is the Apple month view, Sunday first, filling the screen; a click on a day opens its list ('+locale+')',async({page})=>{
 const {cal}=await open(page,{locale,range:'30d'});
 await fills(page,cal,'.cal-mo');
 const wk=await cal.locator('.cal-mo .mo-wk:not(.mo-wds)').evaluateAll(es=>es.map(e=>e.getBoundingClientRect().height));
 expect(wk).toHaveLength(5);expect(Math.min(...wk)).toBeGreaterThan(24);expect(Math.max(...wk)-Math.min(...wk)).toBeLessThan(1);// the rows share the screen's height
 await expect(cal.locator('.mo-wd').first()).toHaveText(locale==='en'?'Sun':'周日');
 await expect(cal.locator('.mo-day[data-day]')).toHaveCount(30);await expect(cal.locator('.mo-day.today')).toHaveCount(1);
 // Both sides of a midnight-crossing peak are visible as marks; the legend lists peak, reset, run, official and confirmed.
 await expect(cal.locator('.cal-head .cal-legend i')).toHaveCount(5);
 await expect(cal.locator('.mo-day[data-day="0"] .mo-m.peak').first()).toBeVisible();
 await expect(cal.locator('.mo-day[data-day="24"] .mo-m.peak').first()).toBeVisible();
 await expect(cal.locator('.mo-day[data-day="1"] .mo-m.runout')).toHaveCount(1);await expect(cal.locator('.mo-day[data-day="4"] .mo-m.reserve')).toHaveCount(1);
 await expect(cal.locator('.mo-day[data-day="2"] .mo-m.resetWeek')).toHaveCount(1);
 // Every mark fits its cell, whole.
 expect(await cal.locator('.mo-m').evaluateAll(es=>es.filter(e=>e.scrollWidth>e.clientWidth+1).length)).toBe(0);
 await cal.locator('.mo-day[data-day="7"]').click();
 const pop=cal.locator('.cal-pop.day');await expect(pop).toBeVisible();await expect(cal.locator('.mo-day.sel')).toHaveAttribute('data-day','7');
 await expect(pop.locator('.cp-h')).toContainText(locale==='en'?'Mon Dec 7':'周一 12月7日');
 // macrevc-1354-2: the peak that started the evening before is listed too (00:00, ends 02:00), with tonight's.
 await expect(pop.locator('.cp-r')).toHaveCount(3);await expect(pop.locator('.cp-r').first()).toContainText('00:00');await expect(pop.locator('.cp-r').first()).toContainText('02:00');
 await expect(pop.locator('.cp-r',{hasText:locale==='en'?'Weekly reset':'每周额度重置'})).toHaveCount(1);await expect(pop.locator('.cp-r',{hasText:'22:00'})).toHaveCount(1);
 expect(inside(await pop.boundingBox(),await cal.boundingBox(),1)).toBe(true);
 // It stays through a repaint (the host's minute tick), closes with a click elsewhere, and another day replaces it.
 await cal.locator('.mo-day[data-day="9"]').click();await expect(pop).toHaveCount(1);await expect(cal.locator('.mo-day.sel')).toHaveAttribute('data-day','9');
 await cal.locator('.cal-range').click();await expect(pop).toHaveCount(0);await expect(cal.locator('.mo-day.sel')).toHaveCount(0);
});

test('D501 the popover is forgotten when another page is shown, and 今天 never carries one',async({page})=>{
 const {cal,send,receive}=await open(page,{range:'7d'});
 await cal.locator('.w7-dh').nth(2).click();await expect(cal.locator('.cal-pop.day')).toHaveCount(1);
 await page.locator('.mfd-pk .pk').first().click();await page.locator('.mfd-pk [data-role=page-key][data-mfd="page:calendar"]').click();
 await expect(page.locator('.pg-calendar .cal-page .cal-pop')).toHaveCount(0);
 await cal.locator('.w7-dh').nth(2).click();await expect(cal.locator('.cal-pop.day')).toHaveCount(1);
 expect(await receive(send('shell',{...shell,range:'today'}))).toBe(true);
 await expect(page.locator('.pg-calendar .cal-page')).toHaveAttribute('data-view','today');await expect(page.locator('.pg-calendar .cal-pop')).toHaveCount(0);
});

// D667: the strip's range keys 今天 / 7天 / 30天 (the one app range; the big screen no longer repeats them) pick the view.
test('D501 / D667 the strip range keys 今天 / 7天 / 30天 switch the view',async({page})=>{
 const {cal}=await open(page,{range:'7d'});
 await expect(page.locator('.mfd-ok [data-opt="range"]')).toHaveCount(0);
 const keys=page.locator('[data-role=range-key][data-range-key]');
 await expect(keys.locator('.rk-label')).toHaveText(['今天','7天','30天']);
 await keys.nth(0).click();await expect(cal).toHaveAttribute('data-view','today');
 await keys.nth(2).click();await expect(cal).toHaveAttribute('data-view','30d');
 await keys.nth(1).click();await expect(cal).toHaveAttribute('data-view','7d');
});

// macrevc-1354-1: a month mark opens its own details on hover and closes when the pointer leaves.
for(const locale of ['zh-CN','en'])
test('D501 every visible mark of the 30天 month view opens its own popover on hover ('+locale+')',async({page})=>{
 const {cal}=await open(page,{locale,range:'30d'});
 const marks=cal.locator('.mo-m');const n=await marks.count();expect(n).toBeGreaterThan(5);
 const kinds=new Set();
 for(let i=0;i<n;i++){
  const m=marks.nth(i);kinds.add(await m.evaluate(e=>[...e.classList].find(c=>['peak','resetWeek','resetMonth','runout','reserve','official','credit'].includes(c))));
  await m.hover();const pop=cal.locator('.cal-pop');await expect(pop).toBeVisible();await expect(pop.locator('.cp-h')).not.toHaveText('');
  expect(await pop.evaluate(e=>{const r=e.getBoundingClientRect(),b=e.parentElement.getBoundingClientRect();return r.left>=b.left-1&&r.right<=b.right+1&&r.top>=b.top-1&&r.bottom<=b.bottom+1;})).toBe(true);
  await page.mouse.move(5,5);await expect(pop).toHaveCount(0);
 }
 expect([...kinds].sort()).toEqual(['peak','reserve','resetWeek','runout']);
});

// macrevc-1354-2: the day popover lists a peak that started the evening before, in the week and the month.
for(const [range,pick] of [['7d','.w7-dh'],['30d','.mo-day[data-day]']])
test('D501 the day popover of the day after an overnight peak lists the continuing peak and that evening\'s ('+range+')',async({page})=>{
 const {cal}=await open(page,{range});
 await cal.locator(pick).nth(1).click();
 const rows=cal.locator('.cal-pop.day .cp-r',{hasText:'ZCode'});
 await expect(rows).toHaveCount(2);await expect(rows.first()).toContainText('00:00');await expect(rows.first()).toContainText('02:00');await expect(rows.last()).toContainText('22:00');
});

// macrevc-1354-3: a dense day (17 all-day announcements and the ordinary items) keeps every row reachable inside the screen.
for(const locale of ['zh-CN','en'])
test('D501 a dense day popover stays inside the screen and scrolls to its last row ('+locale+')',async({page})=>{
 const data=band();
 data.details.resetEvents=Array.from({length:17},(_,i)=>({version:1,provider:'openai',rowId:'codex',status:'announced',publishedAt:iso(NOW-H),expiresAt:iso(NOW+20*24*H),source:{kind:'publication',publicationId:'0123456789abcdef01234567'},id:'dense-'+i,kind:'direct_reset',schedule:{from:iso(local(30,0)),through:iso(local(30,0)),precision:'date'}}));
 const {cal}=await open(page,{locale,range:'7d',data});
 await cal.locator('.w7-dh').first().click();
 const pop=cal.locator('.cal-pop.day');await expect(pop).toBeVisible();
 const rows=pop.locator('.cp-r');expect(await rows.count()).toBeGreaterThanOrEqual(20);
 const inBox=async()=>{const [p,b]=await Promise.all([pop.boundingBox(),cal.boundingBox()]);return p.x>=b.x-1&&p.y>=b.y-1&&p.x+p.width<=b.x+b.width+1&&p.y+p.height<=b.y+b.height+1;};
 expect(await inBox()).toBe(true);
 expect(await pop.evaluate(e=>e.scrollHeight>e.clientHeight&&getComputedStyle(e).overflowY==='auto')).toBe(true);
 await rows.last().scrollIntoViewIfNeeded();
 const [last,p]=await Promise.all([rows.last().boundingBox(),pop.boundingBox()]);expect(last.y+last.height).toBeLessThanOrEqual(p.y+p.height+1);expect(last.y).toBeGreaterThanOrEqual(p.y-1);
 expect(await inBox()).toBe(true);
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
 const {cal,send,receive}=await open(page,{locale,skin,data,now});
 await expect(page.locator('html')).toHaveAttribute('data-skin',skin);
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
 const {cal,send,receive}=await open(page,{locale,data});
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
