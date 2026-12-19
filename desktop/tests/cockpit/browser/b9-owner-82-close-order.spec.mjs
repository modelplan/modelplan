// SPDX-License-Identifier: MIT
// macrevc-1486-1 / b9-owner-82 on the built page through its normal bridge (synthetic data only): closing a painted cockpit that keeps
// its page sends the clear and the hidden state in either order (native orders the window out and clears without awaiting the hidden
// receipt). Both orders must reopen on "Waiting for readings" when the first display is slow, never "Readings cleared"; a clear the
// user watches on a page that stays visible still says "Readings cleared".
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell,excludePortholeFlicker,sample} from '../fixture.mjs';

test.beforeEach(async({page})=>excludePortholeFlicker(page));
async function load(page){
 await page.addInitScript(()=>{window.webkit={messageHandlers:{cockpit:{postMessage(){}}}};});
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance,shell,redBelow:25}))).toBe(true);
 return {send,receive};
}
const visibility=(c,visible,gen={})=>c.receive(c.send('visibility',{...gen,visible,occluded:false,key:visible}));
const gen=g=>({generation:String(g),viewRevision:String(g-38)});
const line=page=>page.locator('[data-role=quota-panel] .ec-empty');
// The grace is a CSS animation delay: pause it past the grace and read the rendered opacity there (frame speed never decides).
const pastGrace=page=>line(page).first().evaluate(e=>{const a=e.getAnimations()[0];if(a){a.pause();a.currentTime=2000;}return Number(getComputedStyle(e).opacity);});

for(const order of ['clear then hidden','hidden then clear'])
test(`close (${order}) and reopen with a slow display: the page waits, it never says cleared`,async({page})=>{
 const c=await load(page);
 expect(await visibility(c,true)).toBe(true);
 expect(await c.receive(c.send('display',{data:sample()}))).toBe(true);
 await expect(line(page)).toHaveCount(0);
 if(order==='clear then hidden'){expect(await c.receive(c.send('clear',gen(42)))).toBe(true);expect(await visibility(c,false,gen(42))).toBe(true);}
 else{expect(await visibility(c,false)).toBe(true);expect(await c.receive(c.send('clear',gen(42)))).toBe(true);}
 expect(await visibility(c,true,gen(42))).toBe(true);
 // The display is still on its way past the grace.
 expect(await pastGrace(page)).toBe(1);
 await expect(line(page)).toHaveText('Waiting for readings');
});
test('a clear the user watches on a page that stays visible still says cleared',async({page})=>{
 const c=await load(page);
 expect(await visibility(c,true)).toBe(true);
 expect(await c.receive(c.send('display',{data:sample()}))).toBe(true);
 expect(await c.receive(c.send('clear',gen(42)))).toBe(true);
 // Native re-sends the same visible state after the clear receipt; that is not a hide or a show.
 expect(await visibility(c,true,gen(42))).toBe(true);
 await expect(line(page)).toHaveText('Readings cleared');
 expect(await pastGrace(page)).toBe(1);
});
// #1557: a page that was briefly covered or minimized, or that was painted while out of view, keeps its readings. A clear the
// user then watches withdraws them, so it says cleared, even when no new display arrived after the page came back.
for(const shownFirst of [true,false])
test(`a clear on ${shownFirst?'a covered then uncovered':'a newly visible'} page with retained readings says cleared`,async({page})=>{
 const c=await load(page);
 expect(await visibility(c,shownFirst)).toBe(true);
 expect(await c.receive(c.send('display',{data:sample()}))).toBe(true);
 if(shownFirst)expect(await visibility(c,false)).toBe(true);
 expect(await visibility(c,true)).toBe(true);
 // The readings from before are still on screen.
 await expect(line(page)).toHaveCount(0);
 expect(await c.receive(c.send('clear',gen(42)))).toBe(true);
 await expect(line(page)).toHaveText('Readings cleared');
 expect(await pastGrace(page)).toBe(1);
});
