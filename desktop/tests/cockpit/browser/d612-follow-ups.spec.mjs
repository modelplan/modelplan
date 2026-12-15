// SPDX-License-Identifier: MIT
// D612 follow-ups on the hull-edge page key: a swipe that follows the finger, the nozzle cross-fade, "on page N" in the ALERT list and plugin columns in the hover card.
// Synthetic data only, on the built page through its normal bridge.
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';

const NOW=Date.parse('2026-11-18T12:00:00Z'),iso=minutes=>new Date(NOW+minutes*60000).toISOString();
const ref=i=>i.toString(16).padStart(16,'0');
async function open(page,data,{locale='zh-CN',scope='',edit=true,order,plugins=null,reduce=false}={}) {
 await page.addInitScript(()=>{window.sent=[];window.webkit={messageHandlers:{cockpit:{postMessage(raw){window.sent.push(JSON.parse(raw));}}}};});
 if(reduce)await page.emulateMedia({reducedMotion:'reduce'});
 await page.clock.setFixedTime(new Date(NOW));
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance:{...appearance,locale,...(reduce?{reduceMotion:true}:{})},shell:scope?{...shell,scope}:shell,redBelow:25,...(order?{memberOrder:order}:{})}))).toBe(true);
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
const dataPage=page=>page.locator('.eng-pgn').getAttribute('data-page');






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
  return new DOMMatrix(getComputedStyle(document.querySelector('.eng-keys [data-role=scope-key][data-sub]')).transform).m41;});
 expect(followed).toBeCloseTo(-21,0);
 await expect(page.locator('.u11-engine-table')).not.toHaveAttribute('data-swiping','1');expect(await dataPage(page)).toBe('0');
 // A real swipe turns the page.
 await page.mouse.wheel(120,0);await expect(page.locator('.eng-pgn')).toHaveAttribute('data-page','1');
 expect(await page.locator('.eng-keys [data-role=scope-key][data-sub]').first().evaluate(e=>getComputedStyle(e).transform),'the new page is not offset').not.toMatch(/matrix\(1, 0, 0, 1, -/);
});

test('D612 the nozzles cross-fade on a page turn: the old bells fade on a copy, the new ones fade in', async({page})=>{
 const {data}=fixture(9);await open(page,data);
 await expect(page.locator('.ck-base:not(.ck-base-out) .bz')).toHaveCount(6);await expect(page.locator('.ck-base-out .bz')).toHaveCount(0);
 await page.locator('.eng-pk-next').click();
 await expect(page.locator('.ck-base-out .bz, .ck-base-out .bz-empty').first()).toBeAttached();
 const names=await page.evaluate(()=>({out:getComputedStyle(document.querySelector('.ck-base-out .bz,.ck-base-out .bz-empty')).animationName,incoming:getComputedStyle(document.querySelector('.ck-base:not(.ck-base-out) .bz')).animationName,hidden:document.querySelector('.ck-base-out').getAttribute('aria-hidden')}));
 expect(names).toEqual({out:'bz-swap-out',incoming:'bz-swap-in',hidden:'true'});
 await expect(page.locator('.ck-base-out .bz, .ck-base-out .bz-empty')).toHaveCount(0,{timeout:2000});
 await expect(page.locator('.ck-base:not(.ck-base-out) .bz')).toHaveCount(3);
 // A redraw of the same page keeps no copy.
 await page.setViewportSize({width:700,height:900});await page.waitForTimeout(300);await expect(page.locator('.ck-base-out *')).toHaveCount(0);
});

test('D612 the ALERT list says on which page a subscription from another page is, and only then', async({page})=>{
 const {data,account,sync}=fixture(9);for(const i of [1,7])for(const w of account(i).windows)w.remainingPercent=5;sync();await open(page,data);
 await page.locator('[data-role=alert-control]').click();
 await expect(page.locator('.al-row[data-al-member="'+ref(8)+'"]').first()).toContainText('在第 2 页');
 await expect(page.locator('.al-row[data-al-member="'+ref(2)+'"]').first()).not.toContainText('在第');
 await page.locator('.al-row[data-al-member="'+ref(8)+'"]').first().click();
 await expect(page.locator('.eng-pgn')).toHaveAttribute('data-page','1');
 await page.locator('[data-role=alert-control]').click();
 await expect(page.locator('.al-row[data-al-member="'+ref(2)+'"]').first()).toContainText('在第 1 页');
 await expect(page.locator('.al-row[data-al-member="'+ref(8)+'"]').first()).not.toContainText('在第');
});

test('D612 English: the ALERT list says "on page 2"', async({page})=>{
 const {data,account,sync}=fixture(12);for(const w of account(10).windows)w.remainingPercent=5;sync();await open(page,data,{locale:'en'});
 await page.locator('[data-role=alert-control]').click();
 await expect(page.locator('.al-row[data-al-member="'+ref(11)+'"]').first()).toContainText('on page 3');
});

test('D612 the hover card of the page key also lists the plugin columns of that side', async({page})=>{
 const {data}=fixture(9);
 await open(page,data,{plugins:{version:1,entries:[{id:'calendar',enabled:true,pinned:false},{id:'resources',enabled:true,pinned:false}],settings:{}}});
 await page.locator('.eng-pk-next').hover();
 const card=page.locator('.hc-card');await expect(card).toBeVisible();
 await expect(card).toContainText('订阅9');await expect(card).toContainText('资源占用');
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
 await expect(page.locator('.eng-keys [data-role=scope-key][data-sub]')).toHaveCount(6);await expect(page.locator('.eng-pk-prev .eng-pk-n')).toHaveText('6');
 expect(await page.locator('.eng-keys [data-role=scope-key][data-sub] .ki').allTextContents()).toEqual(['7','8','9','10','11','12']);
 await page.keyboard.press('Alt+1');await expect(page.locator('.eng-pgn')).toHaveAttribute('data-page','0');
});

// D653 item 1: a subscription on a page that is not shown keeps updating; turning the page shows the current reading at once.
test('D653 readings for a subscription on the page that is not shown keep arriving: the key, the ALERT list and the cell are current without turning the page',async({page})=>{
 const {data,account,sync}=fixture(9);const {send,receive}=await open(page,data);
 const cell=()=>page.locator('[data-role=subscription-column][data-col="'+ref(9)+'"]'),next=page.locator('.eng-pk-next');
 await expect(next).not.toHaveClass(/\balert\b/);
 // 1. A new reading drops subscription 9 (page 2) to 8% while page 1 stays shown.
 for(const w of account(8).windows)w.remainingPercent=8;sync();
 expect(await receive(send('display',{data}))).toBe(true);
 expect(await dataPage(page),'the update does not turn the page').toBe('0');
 await expect(next).toHaveClass(/\balert\b/);
 await expect(next).toHaveAccessibleDescription('第 7 到 9 个，共 9 个, 9 号 订阅9 有提醒');
 await page.locator('[data-role=alert-control]').click();
 await expect(page.locator('.al-row[data-al-member="'+ref(9)+'"]').first()).toContainText('在第 2 页');
 await page.locator('[data-role=alert-control]').click();
 expect(await dataPage(page)).toBe('0');
 // 2. It recovers to 60% while page 1 is still shown: the alert goes and the page is still 1.
 for(const w of account(8).windows)w.remainingPercent=60;sync();
 expect(await receive(send('display',{data}))).toBe(true);
 expect(await dataPage(page)).toBe('0');
 await expect(next).not.toHaveClass(/\balert\b/);
 // 3. A last reading of 8% arrives, then the page is turned: the cell shows 8 at once (no second display, no wait).
 for(const w of account(8).windows)w.remainingPercent=8;sync();
 expect(await receive(send('display',{data}))).toBe(true);
 await next.click();
 await expect(page.locator('.eng-pgn')).toHaveAttribute('data-page','1');
 await expect(cell()).not.toHaveClass(/tint-/);// D667: no column wash; 8 % with no run-out forecast is calm
 expect((await cell().innerText()).replace(/\s+/g,' ')).toMatch(/^8 % /);
 // The subscription of page 1 was not touched.
 await page.locator('.eng-pk-prev').click();
 await expect(page.locator('[data-role=subscription-column][data-col="'+ref(1)+'"]')).toContainText('75');
});
