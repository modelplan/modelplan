// SPDX-License-Identifier: MIT
// WP-21 lane B, spec 1: the cockpit key and selection rules on the built page through its normal bridge, synthetic data only.
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell,sampleWithDetails} from '../fixture.mjs';
async function open(page,{range='7d'}={}){
 await page.addInitScript(()=>{window.sent=[];window.webkit={messageHandlers:{cockpit:{postMessage(raw){window.sent.push(JSON.parse(raw));}}}};});
 await page.goto('/?skin=te&pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance,shell:{...shell,range},redBelow:25}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('display',{data:sampleWithDetails()}))).toBe(true);
 return {send,receive};
}
const actions=(page,name)=>page.evaluate(n=>window.sent.filter(m=>m.type==='action'&&m.action===n).map(m=>m.key??m.range??m.value??null),name);
const sub=(page,i)=>page.locator('[data-role=te-subscription]').nth(i);
const lit=page=>page.locator('[data-role=te-subscription][aria-pressed=true],[data-role=te-all][aria-pressed=true]').evaluateAll(keys=>keys.map(e=>e.dataset.act));

test('G3-174 G3-212 exactly one scope key is lit at any time',async({page})=>{
 await open(page);
 expect(await lit(page)).toEqual(['all']);
 for(let i=0;i<4;i++){
  await sub(page,i).click();
  expect(await lit(page)).toEqual([String(i)]);
 }
 await page.locator('[data-role=te-all]').click();
 expect(await lit(page)).toEqual(['all']);
});

test('G3-212 changing the TE page posts no scope change',async({page})=>{
 await open(page);
 await sub(page,0).click();const before=await actions(page,'scopeSelect');expect(before).toHaveLength(1);
 await page.locator('[data-role=te-page-key][data-act=page2]').click();
 expect(await lit(page)).toEqual(['0']);
 expect(await actions(page,'scopeSelect')).toEqual(before);
});

test('CKP-SHELL-50 G3-175 the number keys select: 0 is All, 1..n the nth subscription, from any screen',async({page})=>{
 await open(page);
 const keys=page.locator('[data-role=te-page-key]');
 await expect(keys).toHaveCount(4);
 for(const key of await keys.all()){
  await key.click();
  for(let i=1;i<=4;i++){
   await page.keyboard.press(String(i));
   expect(await lit(page)).toEqual([String(i-1)]);
  }
  await page.keyboard.press('0');expect(await lit(page)).toEqual(['all']);
 }
 await page.keyboard.press('1');const sent=(await actions(page,'scopeSelect')).length;
 await page.keyboard.press('1');expect(await lit(page)).toEqual(['0']);
 expect((await actions(page,'scopeSelect')).slice(sent).every(k=>k!=='all')).toBe(true);
});

// Modifier and text-field checks are shared with the entry spec.
const range=(page,key)=>page.locator(`[data-role=te-range-key][data-act="${key}"]`);
test('CKP-SHELL-50 the range key stays pressed, the request is typed, the scope is untouched',async({page})=>{
 await open(page,{range:'7d'});
 const checked=()=>page.locator('[data-role=te-range-key][aria-pressed="true"]').evaluateAll(keys=>keys.map(e=>e.dataset.act));
 expect(await checked()).toEqual(['7d']);
 await sub(page,0).click();const scope=await lit(page);
 await range(page,'30d').click();expect(await checked()).toEqual(['30d']);
 await range(page,'today').click();expect(await checked()).toEqual(['today']);
 expect(await actions(page,'rangeSelect')).toEqual(['30d','today']);
 expect(await lit(page),'choosing a range never moves the selected key').toEqual(scope);
 await range(page,'today').click();expect(await checked()).toEqual(['today']);
 // T walks Today, 7d, 30d, Today.
 await page.keyboard.press('t');expect(await checked()).toEqual(['7d']);
 await page.keyboard.press('t');expect(await checked()).toEqual(['30d']);
 await page.keyboard.press('t');expect(await checked()).toEqual(['today']);
});

test('CKP-SHELL-50 arrows move both the range and keyboard focus within the TE switch',async({page})=>{
 await open(page,{range:'7d'});
 await range(page,'7d').focus();
 await page.keyboard.press('ArrowRight');
 await expect(range(page,'30d')).toBeFocused();
 await expect(range(page,'30d')).toHaveAttribute('aria-pressed','true');
 await page.keyboard.press('ArrowLeft');
 await expect(range(page,'7d')).toBeFocused();
 await expect(range(page,'7d')).toHaveAttribute('aria-pressed','true');
 expect(await actions(page,'rangeSelect')).toEqual(['30d','7d']);
});
