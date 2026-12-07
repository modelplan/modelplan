// SPDX-License-Identifier: MIT
// D602 (b8-owner-29, mock B2): the big-screen 订阅 list pages through the bottom-left key "1–8 | 9–12" when the rows do not fit.
// On the built page through its normal bridge, synthetic data only. Numbers are the subscriptions' key numbers (the engine strip badges).
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';

// n subscriptions in key order 1..n; `alertKey` (1-based) gets a critical alert on its first window.
function fixture(n,alertKey=null) {
 const {data}=visualFixture(),rows=data.projection.rows;
 for(let i=rows.length;i<n;i++){
  const row=structuredClone(rows[i%3]);row.id=`pager-tool-${i}`;row.name={en:`Pager tool ${i+1}`,zh:`工具 ${i+1}`};
  const account=row.accounts[0],ref=(i+100).toString(16).padStart(16,'0');
  account.subscriptionRef=ref;account.accountLocator=ref;
  rows.push(row);data.subscriptions.push({subscriptionRef:ref,accounts:[{tool:row.id,account:structuredClone(account)}]});
 }
 rows.length=n;data.subscriptions.length=n;
 if(alertKey){
  const row=rows[alertKey-1],account=row.accounts[0];account.windows[0].remainingPercent=20;data.subscriptions[alertKey-1].accounts[0].account.windows[0].remainingPercent=20;
  data.details.alerts=[{severity:'critical',source:row.id,subscriptionRef:account.subscriptionRef,windowId:account.windows[0].id,remainingPercent:20}];
 }
 return data;
}
async function open(page,data,locale='en') {
 await page.addInitScript(()=>{window.webkit={messageHandlers:{cockpit:{postMessage(){}}}};});
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance:{...appearance,locale},shell,redBelow:25}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('display',{data}))).toBe(true);
 await page.getByRole('button',{name:locale==='en'?'Plans':'订阅',exact:true}).click();
 await expect(page.locator('.sa-list')).toBeVisible();
}
const key=page=>page.locator('[data-opt="subpage"]');
const rows=page=>page.locator('.sa-list .sa');

test('D602 with 7 subscriptions (everything fits) there is no page key and the left key stays empty',async({page})=>{
 await open(page,fixture(7));
 await expect(rows(page)).toHaveCount(7);await expect(key(page)).toHaveCount(0);
});
test('D602 with 8 subscriptions the list still fits: no page key',async({page})=>{
 await open(page,fixture(8));await expect(rows(page)).toHaveCount(8);await expect(key(page)).toHaveCount(0);
});
test('D602 12 subscriptions: segments 1–8 | 9–12, and the key switches the page',async({page})=>{
 await open(page,fixture(12));
 const k=key(page);await expect(k.locator('[data-choice]')).toHaveText(['1–8','9–12']);
 await expect(k.locator('b.on')).toHaveText('1–8');await expect(rows(page)).toHaveCount(8);
 await k.locator('[data-choice="1"]').click();
 await expect(k.locator('b.on')).toHaveText('9–12');await expect(rows(page)).toHaveCount(4);
 await expect(rows(page).first()).toContainText('Pager tool 9');
 await k.locator('[data-choice="0"]').click();
 await expect(k.locator('b.on')).toHaveText('1–8');await expect(rows(page)).toHaveCount(8);
 // the key keeps its place and the rows keep the full list height: no row given up
 const a=await k.boundingBox();await k.locator('[data-choice="1"]').click();expect(await k.boundingBox()).toEqual(a);
});
test('D602 15 subscriptions: segments 1–8 | 9–15, seven rows on page two',async({page})=>{
 await open(page,fixture(15));
 await expect(key(page).locator('[data-choice]')).toHaveText(['1–8','9–15']);
 await key(page).locator('[data-choice="1"]').click();await expect(rows(page)).toHaveCount(7);
});
test('D602 an alert on the other page turns that page number red; the other number stays calm',async({page})=>{
 await open(page,fixture(12,10));
 const k=key(page),first=k.locator('[data-choice="0"]'),second=k.locator('[data-choice="1"]');
 await expect(second).toHaveClass(/\balert\b/);await expect(first).not.toHaveClass(/\balert\b/);
 const red=await second.evaluate(e=>getComputedStyle(e).color.match(/\d+/g).map(Number)),calm=await first.evaluate(e=>getComputedStyle(e).color);
 expect(red[0]).toBeGreaterThan(180);expect(red[1]).toBeLessThan(120);expect(calm).not.toBe(await second.evaluate(e=>getComputedStyle(e).color));
 await expect(k).toHaveAttribute('aria-label',/9–12.*alert/i);
});
test('D602 without any alert no number is red',async({page})=>{
 await open(page,fixture(12));await expect(key(page).locator('.alert')).toHaveCount(0);
});
test('D602 keyboard: the key is one focusable button, Enter turns the page and wraps, the label names pages and the current one',async({page})=>{
 await open(page,fixture(12));
 const k=key(page);await expect(k).toHaveAttribute('aria-label','Subscription pages: 1–8 | 9–12: 1–8');
 await k.focus();await page.keyboard.press('Enter');
 await expect(k.locator('b.on')).toHaveText('9–12');await expect(k).toHaveAttribute('aria-label','Subscription pages: 1–8 | 9–12: 9–12');
 await page.keyboard.press('Enter');await expect(k.locator('b.on')).toHaveText('1–8');
});
test('D602 Chinese label',async({page})=>{
 await open(page,fixture(12),'zh-CN');
 await expect(key(page)).toHaveAttribute('aria-label','订阅页：1–8 | 9–12：1–8');
});

// D606: 8 rows a page in both languages; more subscriptions add pages. Up to three segments fit the key; four or more pages use the compact "‹ 2/4 ›" form.
const fits=page=>key(page).evaluate(k=>{const l=k.querySelector('.ok-l'),kb=k.getBoundingClientRect(),lb=l.getBoundingClientRect();return {fit:l.scrollWidth<=l.clientWidth+1&&lb.left>=kb.left-1&&lb.right<=kb.right+1&&k.scrollWidth<=k.clientWidth+1,w:kb.width};});
for(const locale of ['en','zh-CN'])for(const zoom of [1,1.5])test(`D606 20 subscriptions (${locale}, zoom ${zoom}): three segments 1–8 | 9–16 | 17–20 fit the key, pages switch, alert colour on page 3`,async({page})=>{
 await open(page,fixture(20,19),locale);
 if(zoom!==1){await page.setViewportSize({width:Math.ceil(636*zoom),height:Math.ceil(890*zoom)});await page.evaluate(z=>{document.documentElement.style.zoom=String(z);},zoom);}
 const k=key(page);await expect(k.locator('[data-choice]')).toHaveText(['1–8','9–16','17–20']);
 expect((await fits(page)).fit).toBe(true);
 await expect(rows(page)).toHaveCount(8);
 await k.locator('[data-choice="1"]').click();await expect(rows(page)).toHaveCount(8);await expect(k.locator('b.on')).toHaveText('9–16');
 await k.locator('[data-choice="2"]').click();await expect(rows(page)).toHaveCount(4);await expect(k.locator('b.on')).toHaveText('17–20');
 await expect(k.locator('[data-choice="2"]')).toHaveClass(/\balert\b/);
 await expect(k.locator('.alert')).toHaveCount(1);
 const red=await k.locator('[data-choice="2"]').evaluate(e=>getComputedStyle(e).color.match(/\d+/g).map(Number));expect(red[0]).toBeGreaterThan(180);expect(red[1]).toBeLessThan(120);
 await expect(k).toHaveAttribute('aria-label',/17–20 \(.+\)/);
});
for(const locale of ['en','zh-CN'])for(const zoom of [1,1.5])test(`D606 33 subscriptions (${locale}, zoom ${zoom}): the compact form "‹ 2/5 ›" fits, halves and Enter page, the label lists every range`,async({page})=>{
 await open(page,fixture(33,33),locale);
 if(zoom!==1){await page.setViewportSize({width:Math.ceil(636*zoom),height:Math.ceil(890*zoom)});await page.evaluate(z=>{document.documentElement.style.zoom=String(z);},zoom);}
 const k=key(page);await expect(k.locator('.ok-l b')).toHaveText(['‹','1/5','›']);
 expect((await fits(page)).fit).toBe(true);await expect(rows(page)).toHaveCount(8);
 const ranges=locale==='en'?'1–8 | 9–16 | 17–24 | 25–32 | 33 (alert)':'1–8 | 9–16 | 17–24 | 25–32 | 33 (有提醒)';
 await expect(k).toHaveAttribute('aria-label',locale==='en'?`Subscription pages: ${ranges}: 1–8`:`订阅页：${ranges}：1–8`);
 const box=await k.boundingBox();
 await page.mouse.click(box.x+box.width*0.9,box.y+box.height/2);await expect(k.locator('b.on')).toHaveText('2/5');
 await page.mouse.click(box.x+box.width*0.1,box.y+box.height/2);await expect(k.locator('b.on')).toHaveText('1/5');
 await page.mouse.click(box.x+box.width*0.1,box.y+box.height/2);await expect(k.locator('b.on')).toHaveText('5/5');
 await expect(rows(page)).toHaveCount(1);await expect(k.locator('b.on')).toHaveClass(/\balert\b/);
 await k.focus();await page.keyboard.press('Enter');await expect(k.locator('b.on')).toHaveText('1/5');
 await page.keyboard.press('Enter');await expect(k.locator('b.on')).toHaveText('2/5');
});
test('D606 24 subscriptions is still three segments; 25 switch to the compact form',async({page})=>{
 await open(page,fixture(24));await expect(key(page).locator('[data-choice]')).toHaveText(['1–8','9–16','17–24']);
 await open(page,fixture(25));await expect(key(page).locator('.ok-l b')).toHaveText(['‹','1/4','›']);
});
