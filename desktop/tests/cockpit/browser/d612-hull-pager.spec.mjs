// SPDX-License-Identifier: MIT
// D612: the hull-edge page key for many subscriptions (design /mnt/dev-data/exchange/subs-cockpit-design-1207/design.md and
// spec-zh.md). Synthetic data only, on the built page through its normal bridge.
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';

const NOW=Date.parse('2026-11-18T12:00:00Z'),iso=minutes=>new Date(NOW+minutes*60000).toISOString();
const ref=i=>i.toString(16).padStart(16,'0');
async function open(page,data,{locale='zh-CN',scope='',nudge=false,reduce=false}={}) {
 await page.addInitScript(nudge=>{window.sent=[];window.__cockpitNudge=nudge;window.webkit={messageHandlers:{cockpit:{postMessage(raw){window.sent.push(JSON.parse(raw));}}}};},nudge);
 if(reduce)await page.emulateMedia({reducedMotion:'reduce'});
 await page.clock.setFixedTime(new Date(NOW));
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance:{...appearance,locale,...(reduce?{reduceMotion:true}:{})},shell:scope?{...shell,scope}:shell,redBelow:25}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('display',{data}))).toBe(true);
 return {send,receive};
}
function fixture(n) {
 const data=visualFixture().data,seed=data.projection.rows[0],detail=data.details.subscriptions[0];
 data.projection.rows=[];data.subscriptions=[];data.details.subscriptions=[];
 for(let i=0;i<n;i++){
  const row=structuredClone(seed),r=ref(i+1),a=row.accounts[0];
  row.id='synthetic-'+(i+1);row.name={en:'Sub '+(i+1),zh:'订阅'+(i+1)};
  Object.assign(a,{subscriptionRef:r,accountLocator:r,valueState:'current',observedAt:iso(-3),lastFailure:null});a.plan.name=null;
  for(const w of a.windows)Object.assign(w,{current:true,validUntil:iso(600),resetsAt:iso(200),remainingPercent:75});
  data.projection.rows.push(row);data.subscriptions.push({subscriptionRef:r,accounts:[{tool:row.id,account:structuredClone(a)}]});
  data.details.subscriptions.push({...structuredClone(detail),subscriptionRef:r,today:[{...detail.today[0],source:row.id}]});
 }
 const account=i=>data.projection.rows[i].accounts[0];
 const sync=()=>{for(const [i,s] of data.subscriptions.entries())s.accounts[0].account=structuredClone(account(i));};
 return {data,account,sync};
}
const corner=page=>page.locator('.eng-keys [data-role=scope-key][data-sub] .ki').allTextContents();
const dataPage=page=>page.locator('.eng-pgn').getAttribute('data-page');

test('D612 nine subscriptions (zh, 6 a page): one "› 3" key at the strip end, 全部 keeps the full key height, no ◀ 1/2 ▶', async({page})=>{
 const {data}=fixture(9);await open(page,data);
 const next=page.locator('.eng-pk-next');
 await expect(next).toBeVisible();await expect(page.locator('.eng-pk-prev')).toHaveCount(0);await expect(next.locator('.eng-pk-n')).toHaveText('3');
 await expect(page.locator('.eng-pg')).toHaveCount(0);
 expect(await corner(page)).toEqual(['1','2','3','4','5','6']);
 const [all,sub,pk,lcd,eng]=await Promise.all(['.ek-all','.eng-keys .ek[data-sub]','.eng-pk-next','.eng-lcd','.ck-eng'].map(s=>page.locator(s).first().boundingBox()));
 expect(all.height).toBe(sub.height);
 expect(Math.abs(pk.height-sub.height),'the key is as tall as a subscription key').toBeLessThanOrEqual(0.5);expect(Math.abs(pk.y-sub.y)).toBeLessThanOrEqual(0.5);
 expect(pk.width).toBeCloseTo(9,0);
 expect(pk.x,'on the hull, outside the table frame').toBeGreaterThan(lcd.x+lcd.width);expect(pk.x+pk.width,'inside the clipping box').toBeLessThanOrEqual(eng.x+eng.width);
 await page.screenshot({path:test.info().outputPath('page1.png')});
 await expect(next).toHaveAccessibleName('下一页订阅');await expect(next).toHaveAccessibleDescription('第 7 到 9 个，共 9 个');
 await expect(page.locator('.eng-pgn')).toHaveAttribute('aria-label','订阅，显示第 1 到 6 个，共 9 个');
 // Page 2: the keys keep their place in the whole order, the last page offers the add slot, and the key moves to the left.
 await next.click();
 await expect(page.locator('.eng-pgn')).toHaveAttribute('data-page','1');
 expect(await corner(page)).toEqual(['7','8','9']);
 await expect(page.locator('.eng-pk-next')).toHaveCount(0);await expect(page.locator('.eng-pk-prev .eng-pk-n')).toHaveText('6');
 await expect(page.locator('.ec-add')).toHaveCount(1);await expect(page.locator('.eng-keys .ek-bay')).toHaveCount(3);
 const prev=await page.locator('.eng-pk-prev').boundingBox();expect(prev.x+prev.width,'left of the strip, on the hull').toBeLessThan(lcd.x);
 await page.screenshot({path:test.info().outputPath('page2.png')});
 await page.locator('.eng-pk-prev').click();await expect(page.locator('.eng-pgn')).toHaveAttribute('data-page','0');
});

test('D612 English holds five a page with the same key; a middle page has both keys', async({page})=>{
 const {data}=fixture(12);await open(page,data,{locale:'en'});
 await expect(page.locator('.eng-keys [data-role=scope-key][data-sub]')).toHaveCount(5);await expect(page.locator('.eng-pk-next .eng-pk-n')).toHaveText('7');
 await page.locator('.eng-pk-next').click();
 await expect(page.locator('.eng-pk-prev .eng-pk-n')).toHaveText('5');await expect(page.locator('.eng-pk-next .eng-pk-n')).toHaveText('2');
 expect(await corner(page)).toEqual(['6','7','8','9','10']);
 await expect(page.locator('.ec-add')).toHaveCount(0);
});

test('D612 a hidden subscription that alerts turns only the number of that side red, and nothing pages by itself', async({page})=>{
 const {data,account,sync}=fixture(9);for(const w of account(8).windows)w.remainingPercent=8;sync();await open(page,data);
 const next=page.locator('.eng-pk-next');await expect(next).toHaveClass(/\balert\b/);
 const colours=await next.evaluate(e=>{const probe=document.createElement('i');probe.style.color='var(--st-low)';e.append(probe);const red=getComputedStyle(probe).color;probe.remove();return {red,n:getComputedStyle(e.querySelector('.eng-pk-n')).color,chev:getComputedStyle(e.querySelector('.eng-chev')).color,key:getComputedStyle(e).color};});
 expect(colours.n).toBe(colours.red);expect(colours.chev,'the chevron stays silk-grey').not.toBe(colours.red);
 expect(await dataPage(page)).toBe('0');
 await expect(next).toHaveAccessibleDescription('第 7 到 9 个，共 9 个, 9 号 订阅9 有提醒');
});

test('D612 right-click lists the subscriptions of that side; a row turns to its page and selects it', async({page})=>{
 const {data,account,sync}=fixture(9);for(const w of account(8).windows)w.remainingPercent=8;sync();await open(page,data);
 await page.locator('.eng-pk-next').click({button:'right'});
 const rows=page.locator('.eng-pgmenu [data-jump]');await expect(rows).toHaveCount(3);
 await expect(rows.nth(0)).toContainText('7');await expect(rows.nth(2).locator('.p')).toHaveClass(/\bal\b/);
 await rows.nth(2).click();
 await expect(page.locator('.eng-pgmenu')).toHaveCount(0);expect(await dataPage(page)).toBe('1');
 await expect(page.locator('.ek[aria-pressed="true"]')).toHaveAttribute('data-sub',/./);
 await expect(page.locator('.eng-keys .ek[aria-pressed="true"] .ki')).toHaveText('9');
});

test('D612 press and hold (0.5 s) opens the same list and does not page; Escape closes it', async({page})=>{
 const {data}=fixture(9);await open(page,data);
 const box=await page.locator('.eng-pk-next').boundingBox();
 await page.mouse.move(box.x+4,box.y+13);await page.mouse.down();await page.waitForTimeout(650);await page.mouse.up();
 await expect(page.locator('.eng-pgmenu [data-jump]')).toHaveCount(3);expect(await dataPage(page)).toBe('0');
 await page.keyboard.press('Escape');await expect(page.locator('.eng-pgmenu')).toHaveCount(0);
});

// macrev2-1574-1: the hidden side's summaries (hover card and list) show exactly what the destination cell shows, so a retained reading
// whose window has passed its reset (the cell's lapse rule, engine-model.js lapsed) is blank, never the old number.
function retained(account,{windows=null}={}) {
 Object.assign(account,{valueState:'retained',lastFailure:{code:'network',at:iso(-1)}});
 if(windows)account.windows=windows;
}
const summaryRows=async page=>{
 await page.locator('.eng-pk-next').hover();
 const card=page.locator('.hc-card');await expect(card).toBeVisible();const hover=await card.innerText();
 await page.mouse.move(2,2);await page.locator('.eng-pk-next').click({button:'right'});
 const rows=page.locator('.eng-pgmenu [data-jump]');await expect(rows).toHaveCount(3);
 return {hover,menu:await rows.evaluateAll(r=>r.map(x=>x.innerText))};
};

test('D612 a retained reading past its reset is blank in the hidden-side card and list, as in its column', async({page})=>{
 const {data,account,sync}=fixture(9);const a=account(6);retained(a);for(const w of a.windows)Object.assign(w,{remainingPercent:80,resetsAt:iso(-10)});sync();await open(page,data);
 const {hover,menu}=await summaryRows(page);
 expect(hover).toContain('订阅7');expect(menu[0]).toContain('订阅7');
 expect(hover).not.toMatch(/订阅7[\s·]+\d+%/);
 expect(menu[0]).not.toContain('80%');
});

test('D612 a lapsed extra quota does not replace a valid weekly reading in the hidden-side card and list', async({page})=>{
 const {data,account,sync}=fixture(9);const a=account(6);retained(a);
 const [session,weekly]=a.windows;Object.assign(session,{remainingPercent:90,resetsAt:iso(200)});Object.assign(weekly,{remainingPercent:75,resetsAt:iso(200)});
 a.windows.push({...structuredClone(weekly),id:'weekly:604800:pro:pro',limitKey:'pro',poolKey:'pro',remainingPercent:5,resetsAt:iso(-10),label:{en:'Pro',zh:'专业'}});sync();await open(page,data);
 const {hover,menu}=await summaryRows(page);
 expect(menu[0]).toMatch(/(^|\D)75%/);expect(menu[0]).not.toMatch(/(^|\D)5%/);
 expect(hover).toMatch(/订阅7[\s·]+75%/);
});

test('D612 control: a live extra quota at 5% still sets the hidden-side summary', async({page})=>{
 const {data,account,sync}=fixture(9);const a=account(6);const weekly=a.windows[1];
 a.windows.push({...structuredClone(weekly),id:'weekly:604800:pro:pro',limitKey:'pro',poolKey:'pro',remainingPercent:5,label:{en:'Pro',zh:'专业'}});sync();await open(page,data);
 const {menu}=await summaryRows(page);
 expect(menu[0]).toContain('5%');
});

test('D612 holding Space on the page key for 0.5 s opens the list without paging; a short Space press still pages', async({page})=>{
 const {data}=fixture(9);await open(page,data);
 const next=page.locator('.eng-pk-next');await next.focus();
 await page.keyboard.down(' ');await page.waitForTimeout(650);await page.keyboard.up(' ');
 await expect(page.locator('.eng-pgmenu [data-jump]')).toHaveCount(3);expect(await dataPage(page)).toBe('0');
 await page.keyboard.press('Escape');await expect(page.locator('.eng-pgmenu')).toHaveCount(0);
 await next.focus();await page.keyboard.press(' ');await expect(page.locator('.eng-pgn')).toHaveAttribute('data-page','1');
});

test('D612 a short click on the page key still turns the page and opens no list', async({page})=>{
 const {data}=fixture(9);await open(page,data);
 await page.locator('.eng-pk-next').click();
 await expect(page.locator('.eng-pgn')).toHaveAttribute('data-page','1');await expect(page.locator('.eng-pgmenu')).toHaveCount(0);
});

test('D612 hovering the key shows the card after 0.4 s with the hidden subscriptions and their remaining share', async({page})=>{
 const {data}=fixture(9);await open(page,data);
 await page.locator('.eng-pk-next').hover();
 const card=page.locator('.hc-card');await expect(card).toBeVisible();
 await expect(card).toContainText('下一页 · 7–9');await expect(card).toContainText('订阅9');await expect(card).toContainText('75%');
});

test('D612 keyboard: ⌘⇧] and ⌘⇧[ turn the page without wrapping; a digit reaches a subscription on another page', async({page})=>{
 const {data}=fixture(9);await open(page,data);
 await page.keyboard.press('Meta+Shift+BracketLeft');expect(await dataPage(page)).toBe('0');
 await page.keyboard.press('Meta+Shift+BracketRight');await expect(page.locator('.eng-pgn')).toHaveAttribute('data-page','1');
 await page.keyboard.press('Meta+Shift+BracketRight');expect(await dataPage(page)).toBe('1');
 await page.keyboard.press('Meta+Shift+BracketLeft');await expect(page.locator('.eng-pgn')).toHaveAttribute('data-page','0');
 await page.keyboard.press('Alt+8');
 await expect(page.locator('.eng-pgn')).toHaveAttribute('data-page','1');await expect(page.locator('.eng-keys .ek[aria-pressed="true"] .ki')).toHaveText('8');
});

test('D612 Tab reaches the page keys: the left one before 全部, the right one after the last key', async({page})=>{
 const {data}=fixture(15);await open(page,data);
 await page.locator('.eng-pk-next').click();
 const order=await page.evaluate(()=>[...document.querySelectorAll('.eng-krow button')].map(b=>b.className.includes('eng-pk-prev')?'prev':b.className.includes('eng-pk-next')?'next':b.hasAttribute('data-all')?'all':b.hasAttribute('data-sub')?'sub':'other'));
 expect(order[0]).toBe('prev');expect(order[1]).toBe('all');expect(order.at(-1)).toBe('next');
});

test('D612 a sideways swipe turns one page per gesture and stops at the ends', async({page})=>{
 const {data}=fixture(15);await open(page,data);
 const lcd=await page.locator('.eng-lcd').boundingBox();await page.mouse.move(lcd.x+lcd.width/2,lcd.y+lcd.height/2);
 await page.mouse.wheel(40,0);await page.mouse.wheel(30,0);await page.mouse.wheel(20,0);
 await expect(page.locator('.eng-pgn')).toHaveAttribute('data-page','1');
 await page.waitForTimeout(700);
 await page.mouse.wheel(-60,0);await expect(page.locator('.eng-pgn')).toHaveAttribute('data-page','0');
 await page.waitForTimeout(700);await page.mouse.wheel(-60,0);expect(await dataPage(page)).toBe('0');
});

test('D612 a fresh open shows page 1, unless the selected subscription is on another page', async({page})=>{
 const {data}=fixture(9);await open(page,data,{scope:ref(8)});
 await expect(page.locator('.eng-pgn')).toHaveAttribute('data-page','1');await expect(page.locator('.eng-keys .ek[aria-pressed="true"] .ki')).toHaveText('8');
});

test('D612 paging does not change the selection; the selected key may be on the other page', async({page})=>{
 const {data}=fixture(9);await open(page,data);
 await page.locator('.eng-keys [data-role=scope-key][data-sub]').nth(1).click();
 await page.locator('.eng-pk-next').click();await expect(page.locator('.eng-pgn')).toHaveAttribute('data-page','1');
 await expect(page.locator('.ek-all')).toHaveAttribute('aria-pressed','false');await expect(page.locator('.eng-keys .ek[aria-pressed="true"]')).toHaveCount(0);
 await page.locator('.eng-pk-prev').click();await expect(page.locator('.eng-keys .ek[aria-pressed="true"] .ki')).toHaveText('2');
});

test('D612 the alert list turns to the page of the subscription it names', async({page})=>{
 const {data,account,sync}=fixture(9);for(const w of account(7).windows)w.remainingPercent=5;sync();await open(page,data);
 await page.locator('[data-role=alert-control]').click();
 const row=page.locator('.al-row[data-al-member="'+ref(8)+'"]');await row.first().click();
 await expect(page.locator('.eng-pgn')).toHaveAttribute('data-page','1');await expect(page.locator('.eng-keys .ek[aria-pressed="true"] .ki')).toHaveText('8');
});

test('D612 one-time nudge on the first overflow, then never again', async({page})=>{
 const {data}=fixture(9);await open(page,data,{nudge:true});
 await expect(page.locator('.eng-krow[data-nudge]')).toHaveCount(1,{timeout:4000});
 await expect.poll(()=>page.evaluate(()=>localStorage.getItem('modelplan.cockpit.pagerNudged')),{timeout:4000}).toBe('1');
 await expect(page.locator('.eng-krow[data-nudge]')).toHaveCount(0,{timeout:3000});
 await page.reload();await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands();for(const raw of [send('load',{appearance,shell,redBelow:25}),send('visibility',{visible:true,occluded:false,key:true}),send('display',{data})])await page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 await page.waitForTimeout(2200);await expect(page.locator('.eng-krow[data-nudge]')).toHaveCount(0);
});

test('D612 reduced motion: a page change is a 0.15 s fade, not a slide', async({page})=>{
 const {data}=fixture(9);await open(page,data,{reduce:true});
 await page.locator('.eng-pk-next').click();
 const name=await page.evaluate(()=>{const keys=document.querySelector('.eng-keys');return getComputedStyle(keys).animationName+' '+getComputedStyle(keys).animationDuration;});
 expect(name).toBe('eng-page-fade 0.15s');
});

test('D612 up to six subscriptions: nothing changes (no page key, no marker)', async({page})=>{
 const {data}=fixture(6);await open(page,data);
 await expect(page.locator('.eng-pk')).toHaveCount(0);await expect(page.locator('.eng-pgn')).toHaveCount(0);
});

// macrev2-1574-3: a hold started before the engine detaches (a consent clear, an engine replacement) is dropped; no menu opens from an old model.
async function holdThen(page,data,act){
 const {send,receive}=await open(page,data);
 const box=await page.locator('.eng-pk-next').boundingBox();
 await page.mouse.move(box.x+4,box.y+13);await page.mouse.down();await page.waitForTimeout(200);
 await act(send,receive);
 await page.waitForTimeout(600);await page.mouse.up();
}
test('D612 a hold pending when a consent clear is delivered opens nothing (no table, no menu, no old names)', async({page})=>{
 const {data}=fixture(9);
 await holdThen(page,data,async(send,receive)=>{expect(await receive(send('clear',{generation:'42',viewRevision:'4'}))).toBe(true);});
 await expect(page.locator('.eng-pgmenu')).toHaveCount(0);await expect(page.locator('.eng-krow')).toHaveCount(0);
 expect(await page.locator('body').innerText()).not.toContain('订阅8');
});

test('D612 a hold pending when the engine is replaced opens nothing from the old model', async({page})=>{
 const {data}=fixture(9);
 await holdThen(page,data,async(send,receive)=>{const next=fixture(9).data;for(const row of next.projection.rows)row.name={en:'New '+row.id,zh:'新'+row.id};expect(await receive(send('display',{data:next}))).toBe(true);});
 await expect(page.locator('.eng-pgmenu')).toHaveCount(0);
 expect(await page.locator('body').innerText()).not.toContain('订阅8');
});

// Codex P1 on #1574: an open hull-key list is refreshed by the deadline tick with the cells' lapse rule, never keeping the old reading.
test('D612 an open hull-key list drops a retained reading when its reset passes on a deadline tick', async({page})=>{
 const {data,account,sync}=fixture(9);const a=account(6);retained(a);for(const w of a.windows)Object.assign(w,{remainingPercent:80,resetsAt:iso(30)});sync();
 const {send,receive}=await open(page,data);
 await page.locator('.eng-pk-next').click({button:'right'});
 const rows=page.locator('.eng-pgmenu [data-jump]');await expect(rows).toHaveCount(3);await expect(rows.first()).toContainText('80%');
 expect(await receive(send('tick',{nowUnixMs:String(NOW+60*60000),reason:'deadline'}))).toBe(true);
 await expect(page.locator('.eng-pgmenu [data-jump]')).toHaveCount(3);
 await expect(page.locator('.eng-pgmenu [data-jump]').first()).toContainText('订阅7');
 await expect(page.locator('.eng-pgmenu [data-jump]').first()).not.toContainText('80%');
});

// Codex P1 on #1574 (PRRT_kwDOVFx3487BdqVD): a kept reading whose reset has not passed carries its "stale · age" qualifier in the hidden-side card and list.
test('D612 a retained reading keeps its qualifier and age in the hidden-side card and list', async({page})=>{
 const {data,account,sync}=fixture(9);const a=account(6);retained(a);for(const w of a.windows)Object.assign(w,{remainingPercent:80,resetsAt:iso(200)});sync();await open(page,data);
 const {hover,menu}=await summaryRows(page);
 expect(hover).toMatch(/订阅7[\s·]+80%\s*读数过期·3m/);
 expect(menu[0]).toContain('80%');expect(menu[0]).toContain('读数过期·3m');
});
test('D612 control: a current reading shows no qualifier in the hidden-side card and list', async({page})=>{
 const {data}=fixture(9);await open(page,data);
 const {hover,menu}=await summaryRows(page);
 expect(hover).not.toContain('读数过期');expect(menu[0]).not.toContain('读数过期');
});
