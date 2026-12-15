// SPDX-License-Identifier: MIT
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';

// b8-owner-12 (owner 11-30, badcase/1130 "没选中的时候订阅色特别暗"): the unselected subscription keys' underlines were almost black
// (opacity .22 on the dark key), so the subscriptions could not be told apart. Unselected now shows its colour at about
// .6 of the selected strength; the selected key keeps full opacity and its glow.
test('b8-owner-12 unselected subscription underlines stay recognisable next to the selected one',async({page})=>{
 await page.setViewportSize({width:636,height:951});
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance:{...appearance,reduceMotion:true},shell}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('display',{data:visualFixture().data}))).toBe(true);
 await page.waitForFunction(()=>document.querySelectorAll('.eng-keys .ek[data-sub]').length>=2);
 await page.locator('.eng-keys .ek[data-sub]').first().click();await page.waitForTimeout(250);
 const keys=await page.evaluate(()=>[...document.querySelectorAll('.eng-keys .ek[data-sub]')].map(k=>{const s=getComputedStyle(k.querySelector('.bl'));
  return {on:k.getAttribute('aria-pressed')==='true',opacity:Number(s.opacity)};}));
 const on=keys.filter(k=>k.on),off=keys.filter(k=>!k.on);
 expect(on.length).toBe(1);expect(off.length).toBeGreaterThan(0);
 // Selected stays at full strength; unselected is lit enough to read but clearly below it (effective luminance ratio 0.5 to 0.8).
 expect(on[0].opacity).toBe(1);
 for(const k of off){expect(k.opacity/on[0].opacity).toBeGreaterThanOrEqual(0.5);expect(k.opacity/on[0].opacity).toBeLessThanOrEqual(0.8);}
});
