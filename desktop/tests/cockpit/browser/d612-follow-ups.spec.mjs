// SPDX-License-Identifier: MIT
// D612 follow-ups on the hull-edge page key: drag to reorder (with the page key's 0.6 s dwell), Alt+Arrow, the one-time 7-day sort,
// a swipe that follows the finger, the nozzle cross-fade, "on page N" in the ALERT list and plugin columns in the hover card.
// Synthetic data only, on the built page through its normal bridge.
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';
import {assertChartOrder} from '../chart-order.mjs';

const NOW=Date.parse('2026-11-18T12:00:00Z'),iso=minutes=>new Date(NOW+minutes*60000).toISOString();
const ref=i=>i.toString(16).padStart(16,'0');
async function open(page,data,{locale='zh-CN',scope='',edit=true,order,plugins=null,reduce=false}={}) {
 await page.addInitScript(()=>{window.sent=[];window.webkit={messageHandlers:{cockpit:{postMessage(raw){window.sent.push(JSON.parse(raw));}}}};});
 if(reduce)await page.emulateMedia({reducedMotion:'reduce'});
 await page.clock.setFixedTime(new Date(NOW));
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance:{...appearance,locale,...(reduce?{reduceMotion:true}:{})},shell:scope?{...shell,scope}:shell,redBelow:25,...(edit?{orderEdit:true}:{}),...(order?{memberOrder:order}:{})}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 if(plugins)expect(await receive(send('plugins',{plugins}))).toBe(true);
 expect(await receive(send('display',{data}))).toBe(true);
 return {send,receive};
}
function fixture(n,use=null) {
 const data=visualFixture().data,seed=data.projection.rows[0],detail=data.details.subscriptions[0],history=structuredClone(data.history.subscriptions[0]);
 data.projection.rows=[];data.subscriptions=[];data.details.subscriptions=[];data.history.subscriptions=[];
 for(let i=0;i<n;i++){
  const row=structuredClone(seed),r=ref(i+1),a=row.accounts[0];
  row.id='synthetic-'+(i+1);row.name={en:'Sub '+(i+1),zh:'订阅'+(i+1)};
  Object.assign(a,{subscriptionRef:r,accountLocator:r,valueState:'current',observedAt:iso(-3),lastFailure:null});a.plan.name=null;
  for(const w of a.windows)Object.assign(w,{current:true,validUntil:iso(600),resetsAt:iso(200),remainingPercent:75});
  data.projection.rows.push(row);data.subscriptions.push({subscriptionRef:r,accounts:[{tool:row.id,account:structuredClone(a)}]});
  data.details.subscriptions.push({...structuredClone(detail),subscriptionRef:r,today:[{...detail.today[0],source:row.id}]});
  if(use){const h=structuredClone(history);h.subscriptionRef=r;h.sources[0].source=row.id;h.sources[0].recent7d.outputTokens=use[i]??0;data.history.subscriptions.push(h);}
 }
 const account=i=>data.projection.rows[i].accounts[0];
 const sync=()=>{for(const [i,s] of data.subscriptions.entries())s.accounts[0].account=structuredClone(account(i));};
 return {data,account,sync};
}
const orders=page=>page.evaluate(()=>window.sent.filter(m=>m.action==='memberOrder').map(m=>m.ids));
const shownKeys=page=>page.locator('.eng-keys .ek[data-sub]').evaluateAll(list=>list.map(b=>b.dataset.sub));
const dataPage=page=>page.locator('.eng-pgn').getAttribute('data-page');
async function drag(page,from,to,{after=false,hold=0,release=true}={}) {
 const a=await from.boundingBox();
 await page.mouse.move(a.x+a.width/2,a.y+a.height/2);await page.mouse.down();
 const b=await to.boundingBox();
 await page.mouse.move(b.x+b.width*(after?.8:.2),b.y+b.height/2,{steps:8});
 if(hold)await page.waitForTimeout(hold);
 if(release)await page.mouse.up();
}

test('D612 drag: a key dropped on the right half of another lands after it, the order is posted once and the numbers follow', async({page})=>{
 const {data}=fixture(9);await open(page,data);
 const keys=page.locator('.eng-keys .ek[data-sub]');
 await drag(page,keys.nth(1),keys.nth(3),{after:true,release:false});
 await expect(page.locator('.eng-ghost')).toHaveCount(1);await expect(keys.nth(3)).toHaveClass(/\bdrop-after\b/);await expect(keys.nth(1)).toHaveClass(/\bdragging\b/);
 await page.mouse.up();
 await expect(page.locator('.eng-ghost')).toHaveCount(0);
 const want=[1,3,4,2,5,6,7,8,9].map(ref);
 expect(await orders(page)).toEqual([want]);
 expect(await shownKeys(page)).toEqual(want.slice(0,6));
 expect(await page.locator('.eng-keys .ek[data-sub] .ki').allTextContents()).toEqual(['1','2','3','4','5','6']);
 assertChartOrder(await page.locator('.eng-keys .ek[data-sub]').evaluateAll(list=>list.map(b=>({id:b.dataset.sub,pos:b.getBoundingClientRect().left}))),want.slice(0,6),'the keys are drawn in the saved order, left to right');
 await expect(page.locator('.ek[aria-pressed="true"]'),'a drag is not a click: nothing got selected').toHaveCount(1);await expect(page.locator('.ek-all')).toHaveAttribute('aria-pressed','true');
});

test('D612 drag: holding on the page key for 0.6 s turns the page, so a key can cross pages; Escape cancels a drag', async({page})=>{
 const {data}=fixture(9);await open(page,data);
 const keys=page.locator('.eng-keys .ek[data-sub]'),next=page.locator('.eng-pk-next');
 await drag(page,keys.nth(0),next,{hold:900,release:false});
 await expect(page.locator('.eng-pgn')).toHaveAttribute('data-page','1');
 await expect(page.locator('.eng-ghost'),'the ghost survives the page turn').toHaveCount(1);
 const target=page.locator('.eng-keys .ek[data-sub]').nth(0);const b=await target.boundingBox();
 await page.mouse.move(b.x+b.width*.2,b.y+b.height/2,{steps:6});await page.mouse.up();
 expect(await orders(page)).toEqual([[2,3,4,5,6,1,7,8,9].map(ref)]);
 expect(await page.locator('.eng-keys .ek[data-sub] .ki').allTextContents()).toEqual(['7','8','9']);
 // Escape: nothing posted, ghost gone.
 const before=(await orders(page)).length;
 const k2=page.locator('.eng-keys .ek[data-sub]');await drag(page,k2.nth(0),k2.nth(2),{release:false});
 await expect(page.locator('.eng-ghost')).toHaveCount(1);await page.keyboard.press('Escape');
 await expect(page.locator('.eng-ghost')).toHaveCount(0);await page.mouse.up();
 expect((await orders(page)).length).toBe(before);
});

test('D612 drag: a drop that is not on a key changes nothing; a host that cannot save the order gets no reordering at all', async({page})=>{
 const {data}=fixture(9);await open(page,data,{edit:false});
 const keys=page.locator('.eng-keys .ek[data-sub]');
 await drag(page,keys.nth(0),page.locator('.eng-lcd'));
 expect(await shownKeys(page)).toEqual([1,2,3,4,5,6].map(ref));
 await drag(page,keys.nth(0),keys.nth(2),{after:true});
 expect(await shownKeys(page),'an order nobody could save is not shown').toEqual([1,2,3,4,5,6].map(ref));
 expect(await orders(page),'a host that did not negotiate gets nothing').toEqual([]);
 await expect(page.locator('.eng-ghost')).toHaveCount(0);
});

test('D612 Alt+Shift+Arrow moves the focused key one place (Alt+Arrow alone still turns the page)', async({page})=>{
 const {data}=fixture(9);await open(page,data);
 await page.locator('.eng-keys .ek[data-sub]').nth(0).focus();
 await page.keyboard.press('Alt+Shift+ArrowRight');
 expect(await orders(page)).toEqual([[2,1,3,4,5,6,7,8,9].map(ref)]);
 expect((await shownKeys(page)).slice(0,2)).toEqual([2,1].map(ref));expect(await dataPage(page)).toBe('0');
});

test('D612 the first overflow sorts once by 7-day use, saves it, and never again; an existing order or a host that cannot save is left alone', async({page,context})=>{
 const use=[10,0,500,40,0,0,90,3000,7];
 const {data}=fixture(9,use);const host=await open(page,data);
 const want=[8,3,7,4,1,9,2,5,6].map(ref);
 expect(await orders(page)).toEqual([want]);
 expect(await shownKeys(page)).toEqual(want.slice(0,6));
 // Posted is not saved: the flag waits for the host's own order to come back.
 expect(await page.evaluate(()=>localStorage.getItem('modelplan.cockpit.subsSortedOnce'))).toBeNull();
 const live={...appearance,locale:'zh-CN'};
 expect(await host.receive(host.send('appearance',{theme:live.theme,locale:live.locale,reduceMotion:false,reduceTransparency:false,showProjectNames:true,memberOrder:want}))).toBe(true);
 expect(await page.evaluate(()=>localStorage.getItem('modelplan.cockpit.subsSortedOnce'))).toBe('1');
 await page.reload();await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands();for(const raw of [send('load',{appearance:{...appearance,locale:'zh-CN'},shell,redBelow:25,orderEdit:true}),send('visibility',{visible:true,occluded:false,key:true}),send('display',{data})])await page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await shownKeys(page),'the second open keeps the emitted order (no saved order was sent back here)').toEqual([1,2,3,4,5,6].map(ref));
 // An order the user already has is never overwritten.
 const p2=await context.newPage();await p2.addInitScript(()=>localStorage.removeItem('modelplan.cockpit.subsSortedOnce'));
 await open(p2,data,{order:[9,8,7,6,5,4,3,2,1].map(ref)});
 expect(await orders(p2)).toEqual([]);expect(await shownKeys(p2)).toEqual([9,8,7,6,5,4].map(ref));
 // A host that could not save it answers with the order it really has (none): the page goes back to it and the flag stays unset.
 const p4=await context.newPage();await p4.addInitScript(()=>localStorage.removeItem('modelplan.cockpit.subsSortedOnce'));
 const h4=await open(p4,data);expect(await shownKeys(p4)).toEqual(want.slice(0,6));
 expect(await h4.receive(h4.send('appearance',{theme:'night',locale:'zh-CN',reduceMotion:false,reduceTransparency:false,showProjectNames:true}))).toBe(true);
 expect(await shownKeys(p4)).toEqual([1,2,3,4,5,6].map(ref));
 expect(await p4.evaluate(()=>localStorage.getItem('modelplan.cockpit.subsSortedOnce'))).toBeNull();
 // A host that did not negotiate keeps the flag unset.
 const p3=await context.newPage();await p3.addInitScript(()=>localStorage.removeItem('modelplan.cockpit.subsSortedOnce'));await open(p3,data,{edit:false});
 expect(await p3.evaluate(()=>localStorage.getItem('modelplan.cockpit.subsSortedOnce'))).toBeNull();
});

test('D612 the swipe follows the finger, springs back when short and slow, and is a rubber band past the ends', async({page})=>{
 const {data}=fixture(15);await open(page,data);
 const lcd=await page.locator('.eng-lcd').boundingBox();await page.mouse.move(lcd.x+lcd.width/2,lcd.y+lcd.height/2);
 const dx=sel=>page.locator(sel).first().evaluate(e=>new DOMMatrix(getComputedStyle(e).transform).m41);
 // Past the first page: a band, at most 40 pt, in the finger's direction (measured in the same task as the wheel events, before the release).
 const band=await page.evaluate(async()=>{const lcd=document.querySelector('.eng-lcd'),m=sel=>new DOMMatrix(getComputedStyle(document.querySelector(sel)).transform).m41;
  for(const dx of [-100,-100,-100]){lcd.dispatchEvent(new WheelEvent('wheel',{deltaX:dx,bubbles:true,cancelable:true}));await new Promise(r=>requestAnimationFrame(r));}
  return {keys:m('.eng-keys .ek[data-sub]'),cols:m('.eng-cols > .ec')};});
 expect(band.keys).toBeGreaterThan(5);expect(band.keys).toBeLessThanOrEqual(40);expect(band.cols).toBeGreaterThan(5);
 await expect(page.locator('.u11-engine-table')).not.toHaveAttribute('data-swiping','1');
 expect(await dataPage(page)).toBe('0');
 // Short and slow: it follows, then goes back.
  const followed=await page.evaluate(async()=>{const lcd=document.querySelector('.eng-lcd');for(let i=0;i<3;i++){lcd.dispatchEvent(new WheelEvent('wheel',{deltaX:7,bubbles:true,cancelable:true}));await new Promise(r=>requestAnimationFrame(r));}
  return new DOMMatrix(getComputedStyle(document.querySelector('.eng-keys .ek[data-sub]')).transform).m41;});
 expect(followed).toBeCloseTo(-21,0);
 await expect(page.locator('.u11-engine-table')).not.toHaveAttribute('data-swiping','1');expect(await dataPage(page)).toBe('0');
 // A real swipe turns the page.
 await page.mouse.wheel(120,0);await expect(page.locator('.eng-pgn')).toHaveAttribute('data-page','1');
 expect(await page.locator('.eng-keys .ek[data-sub]').first().evaluate(e=>getComputedStyle(e).transform),'the new page is not offset').not.toMatch(/matrix\(1, 0, 0, 1, -/);
});

test('D612 the nozzles cross-fade on a page turn: the old bells fade on a copy, the new ones fade in', async({page})=>{
 const {data}=fixture(9);await open(page,data);
 await expect(page.locator('.ck-base:not(.ck-base-out) .bz')).toHaveCount(6);await expect(page.locator('.ck-base-out .bz')).toHaveCount(0);
 // The copy lives 0.14 s: record it with an observer instead of racing the clock on a loaded machine.
 await page.evaluate(()=>{window.__seen=null;new MutationObserver(()=>{const o=document.querySelector('.ck-base-out .bz,.ck-base-out .bz-empty'),n=document.querySelector('.ck-base:not(.ck-base-out) .bz');if(o&&n&&!window.__seen)window.__seen={out:getComputedStyle(o).animationName,incoming:getComputedStyle(n).animationName,hidden:document.querySelector('.ck-base-out').getAttribute('aria-hidden')};}).observe(document.getElementById('cockpit'),{childList:true,subtree:true});});
 await page.locator('.eng-pk-next').click();
 await expect.poll(()=>page.evaluate(()=>window.__seen)).toEqual({out:'bz-swap-out',incoming:'bz-swap-in',hidden:'true'});
 await expect(page.locator('.ck-base-out .bz, .ck-base-out .bz-empty')).toHaveCount(0,{timeout:4000});
 await expect(page.locator('.ck-base:not(.ck-base-out) .bz')).toHaveCount(3);
 await page.setViewportSize({width:700,height:900});await page.waitForTimeout(300);await expect(page.locator('.ck-base-out *')).toHaveCount(0);
});

test('D612 the ALERT list says on which page a subscription from another page is, and only then', async({page})=>{
 const {data,account,sync}=fixture(9);for(const i of [1,7])for(const w of account(i).windows)w.remainingPercent=5;sync();await open(page,data);
 await page.locator('[data-caution]').click();
 await expect(page.locator('.al-row[data-al-member="'+ref(8)+'"]').first()).toContainText('在第 2 页');
 await expect(page.locator('.al-row[data-al-member="'+ref(2)+'"]').first()).not.toContainText('在第');
 await page.locator('.al-row[data-al-member="'+ref(8)+'"]').first().click();
 await expect(page.locator('.eng-pgn')).toHaveAttribute('data-page','1');
 await page.locator('[data-caution]').click();
 await expect(page.locator('.al-row[data-al-member="'+ref(2)+'"]').first()).toContainText('在第 1 页');
 await expect(page.locator('.al-row[data-al-member="'+ref(8)+'"]').first()).not.toContainText('在第');
});

test('D612 English: the ALERT list says "on page 2"', async({page})=>{
 const {data,account,sync}=fixture(12);for(const w of account(10).windows)w.remainingPercent=5;sync();await open(page,data,{locale:'en'});
 await page.locator('[data-caution]').click();
 await expect(page.locator('.al-row[data-al-member="'+ref(11)+'"]').first()).toContainText('on page 3');
});

test('D612 the hover card of the page key also lists the plugin columns of that side', async({page})=>{
 const {data}=fixture(9);
 await open(page,data,{plugins:{version:1,entries:[{id:'calendar',enabled:true,pinned:false},{id:'resources',enabled:true,pinned:false}],settings:{}}});
 await page.locator('.eng-pk-next').hover();
 const card=page.locator('.hc-card');await expect(card).toBeVisible();
 await expect(card).toContainText('订阅9');await expect(card).toContainText('资源占用');
});

test('D612 a routine display refresh during a cross-page drag does not cancel it: the page still turns and one correct order is posted',async({page})=>{
 const {data}=fixture(9);const host=await open(page,data);
 const keys=page.locator('.eng-keys .ek[data-sub]'),next=page.locator('.eng-pk-next');
 await drag(page,keys.nth(0),next,{release:false});
 await page.waitForTimeout(250);
 expect(await host.receive(host.send('display',{data}))).toBe(true);
 await expect(page.locator('.eng-ghost'),'the ghost is put back in the new table').toHaveCount(1);
 await page.waitForTimeout(900);
 await expect(page.locator('.eng-pgn')).toHaveAttribute('data-page','1');
 expect(await host.receive(host.send('display',{data}))).toBe(true);
 const b=await page.locator('.eng-keys .ek[data-sub]').nth(0).boundingBox();
 await page.mouse.move(b.x+b.width*.2,b.y+b.height/2,{steps:6});await page.mouse.up();
 expect(await orders(page)).toEqual([[2,3,4,5,6,1,7,8,9].map(ref)]);
 await expect(page.locator('.eng-ghost')).toHaveCount(0);
 // Escape during a refreshed drag still cancels.
 const k=page.locator('.eng-keys .ek[data-sub]');await drag(page,k.nth(0),k.nth(1),{release:false});
 expect(await host.receive(host.send('display',{data}))).toBe(true);
 await page.keyboard.press('Escape');await page.mouse.up();
 await expect(page.locator('.eng-ghost')).toHaveCount(0);expect((await orders(page)).length).toBe(1);
});

test('D612 the hidden-side card and menu report the tightest remaining share including extra quotas',async({page})=>{
 const {data,account,sync}=fixture(9);
 const w0=account(8).windows[0],base=w0.role+':'+(w0.durationSeconds??'unknown')+':'+w0.limitKey+':'+w0.poolKey,w=structuredClone(w0);w0.id=base+':1';w.id=base+':2';w.modelScope={models:['opus']};w.label={en:'Opus',zh:'Opus'};w.remainingPercent=5;
 account(8).windows.push(w);sync();await open(page,data);
 await page.locator('.eng-pk-next').hover();
 await expect(page.locator('.hc-card')).toContainText('订阅9 · 5%');
 await page.locator('.eng-pk-next').click({button:'right'});
 await expect(page.locator('.eng-pgmenu [data-jump]').nth(2).locator('.p')).toHaveText('5%');
 await page.locator('.eng-pgmenu [data-jump]').nth(2).click();
 await expect(page.locator('.eng-cols > .ec').nth(2)).toContainText('5');
});

test('D612 exact multiples of the page size: the last page is full and every subscription stays reachable (zh 12, en 10)',async({page})=>{
 const {data}=fixture(12);await open(page,data);
 await page.locator('.eng-pk-next').click();
 await expect(page.locator('.eng-keys .ek[data-sub]')).toHaveCount(6);await expect(page.locator('.eng-pk-prev .eng-pk-n')).toHaveText('6');
 expect(await page.locator('.eng-keys .ek[data-sub] .ki').allTextContents()).toEqual(['7','8','9','10','11','12']);
 await page.keyboard.press('1');await expect(page.locator('.eng-pgn')).toHaveAttribute('data-page','0');
});

test('D612-5 a drag does not outlive its subscription: hiding it or a privacy clear removes the ghost and the drop posts nothing',async({page})=>{
 const {data}=fixture(9);const host=await open(page,data);
 const keys=page.locator('.eng-keys .ek[data-sub]');
 await drag(page,keys.nth(0),keys.nth(3),{release:false});
 await expect(page.locator('.eng-ghost')).toHaveCount(1);
 expect(await host.receive(host.send('appearance',{theme:'night',locale:'zh-CN',reduceMotion:false,reduceTransparency:false,showProjectNames:true,hiddenMembers:[ref(1)]}))).toBe(true);
 await expect(page.locator('.eng-ghost'),'its name is gone with it').toHaveCount(0);
 expect(await page.evaluate(()=>document.body.innerText.includes('订阅1\n')||!!document.querySelector('.eng-ghost'))).toBe(false);
 const b=await page.locator('.eng-keys .ek[data-sub]').nth(2).boundingBox();await page.mouse.move(b.x+b.width*.8,b.y+b.height/2,{steps:4});await page.mouse.up();
 expect(await orders(page)).toEqual([]);
 // A privacy clear followed by a fresh display with the same subscriptions does not bring the drag back.
 await host.receive(host.send('appearance',{theme:'night',locale:'zh-CN',reduceMotion:false,reduceTransparency:false,showProjectNames:true}));
 const k2=page.locator('.eng-keys .ek[data-sub]');await drag(page,k2.nth(0),k2.nth(3),{release:false});
 await expect(page.locator('.eng-ghost')).toHaveCount(1);
 expect(await page.evaluate(raw=>window.modelPlanCockpit.clear(raw),host.send('clear',{generation:'51',viewRevision:'5'}))).toBe(true);
 await expect(page.locator('.eng-ghost')).toHaveCount(0);
 await page.mouse.up();expect(await orders(page)).toEqual([]);
});

test('D612-1 the one-time sort with an unverified member among the verified ones: only the committed (verified) order is awaited, the flag is consumed, and a reset does not sort again',async({page})=>{
 const use=[10,0,500,40,0,0,90,3000,7];
 const {data}=fixture(9,use);
 data.subscriptions.splice(2,1);// the third subscription has no verified identity now: a fallback key Settings cannot save
 const host=await open(page,data);
 const posted=(await orders(page))[0];expect(posted.length).toBe(9);
 const saved=posted.filter(k=>/^[0-9a-f]{16}$/.test(k));expect(saved.length).toBe(8);
 expect(await page.evaluate(()=>localStorage.getItem('modelplan.cockpit.subsSortedOnce'))).toBeNull();
 expect(await host.receive(host.send('appearance',{theme:'night',locale:'zh-CN',reduceMotion:false,reduceTransparency:false,showProjectNames:true,memberOrder:saved}))).toBe(true);
 expect(await page.evaluate(()=>localStorage.getItem('modelplan.cockpit.subsSortedOnce'))).toBe('1');
 // The owner resets the order in Settings and the cockpit is opened again: nothing sorts it a second time.
 await host.receive(host.send('appearance',{theme:'night',locale:'zh-CN',reduceMotion:false,reduceTransparency:false,showProjectNames:true}));
 await page.reload();await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands();for(const raw of [send('load',{appearance:{...appearance,locale:'zh-CN'},shell,redBelow:25,orderEdit:true}),send('visibility',{visible:true,occluded:false,key:true}),send('display',{data})])await page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await page.evaluate(()=>window.sent.filter(m=>m.action==='memberOrder').length)).toBe(0);
});
