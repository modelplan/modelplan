// SPDX-License-Identifier: MIT
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell} from '../fixture.mjs';

// D532 option B: a small blue lamp on the gear while an update waits. The ALERT lamp keeps meaning alerts only,
// and the gear then opens Settings on About through one fixed action.
async function open(page,{locale='en',updateAvailable}={}){
 await page.addInitScript(()=>{window.__ev=[];window.webkit={messageHandlers:{cockpit:{postMessage(raw){window.__ev.push(JSON.parse(raw));}}}};});
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance:{...appearance,locale},shell:{...shell,...(updateAvailable===undefined?{}:{updateAvailable})}}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 return {send,receive};
}
const actions=page=>page.evaluate(()=>window.__ev.filter(e=>e.type==='action').map(e=>e.action));

test('D532 no update: the gear is plain and opens Settings',async({page})=>{
 await open(page);
 const gear=page.locator('[data-settings]');
 await expect(gear).not.toHaveAttribute('data-update','');
 expect(await gear.evaluate(e=>getComputedStyle(e,'::after').content)).toBe('none');
 await gear.click();
 expect(await actions(page)).toEqual(['openSettings']);
});

test('D532 update waiting: a solid blue dot on the gear, the label says so, the click opens About',async({page})=>{
 const {send,receive}=await open(page,{updateAvailable:true});
 const gear=page.locator('[data-settings]');
 await expect(gear).toHaveAttribute('data-update','');
 await expect(gear).toHaveAttribute('aria-label','Settings · update available');
 const dot=await gear.evaluate(e=>{const s=getComputedStyle(e,'::after');return {w:s.width,h:s.height,r:s.borderRadius,anim:s.animationName,bg:s.backgroundColor};});
 expect(dot.w).toBe('8px');expect(dot.h).toBe('8px');expect(dot.anim).toBe('none');
 // It never touches the ALERT lamp: that stays unlit and keeps its own label.
 await expect(page.locator('.s6-alert')).not.toHaveClass(/lit/);
 await gear.click();
 expect(await actions(page)).toEqual(['openSettingsUpdate']);
 // The lamp goes out when the host says the update is gone.
 expect(await receive(send('shell',{...shell,updateAvailable:false}))).toBe(true);
 await expect(gear).not.toHaveAttribute('data-update','');
 await expect(gear).toHaveAttribute('aria-label','Settings');
});

test('D532 the Chinese label',async({page})=>{
 await open(page,{locale:'zh-CN',updateAvailable:true});
 await expect(page.locator('[data-settings]')).toHaveAttribute('aria-label','设置 · 有可用更新');
});
