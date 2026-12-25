// SPDX-License-Identifier: MIT
// Cockpit recovery step 2 (G3-96, G3-116): a display whose render throws is refused, the built page stays loaded and the
// next good display renders. The host's correlated health probe names its
// page: another page id is a mismatch, never an answer. Built page, normal bridge, real Go capture.
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,capture,commands,pageId,shell} from '../fixture.mjs';

async function open(page){
  await page.addInitScript(()=>{window.webkit={messageHandlers:{cockpit:{postMessage(){}}}};});
  await page.goto('/?skin=te&pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
  const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
  expect(await receive(send('load',{appearance,shell,redBelow:25}))).toBe(true);
  expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
  return {send,receive};
}
// Every markup write under way during one delivery throws, as a view bug would, at most `failures` times.
const deliverWithFailingWrites=(page,raw,failures)=>page.evaluate(({raw,failures})=>{
  const original=Object.getOwnPropertyDescriptor(Element.prototype,'innerHTML');let hits=0;
  Object.defineProperty(Element.prototype,'innerHTML',{...original,set(value){if(hits<(failures??Infinity)){hits++;throw Error('synthetic render failure');}original.set.call(this,value);}});
  try{return {accepted:window.modelPlanCockpit.receive(raw),reject:window.modelPlanCockpit.reject(),hit:hits>0};}
  finally{Object.defineProperty(Element.prototype,'innerHTML',original);}
},{raw,failures});
for(const [title,failures] of [['one write',1],['every write of the delivery, the repaint of the last data included,',null]])
 test(`a render in which ${title} throws is refused, the page stays and the next display renders`,async({page})=>{
  const {send,receive}=await open(page);
  expect(await receive(send('display',{data:capture()}))).toBe(true);
  const next=capture();next.projection.rows[0].name={en:'Replaced',zh:'已替换'};
  expect(await deliverWithFailingWrites(page,send('display',{data:next}),failures)).toEqual({accepted:false,reject:'display.render',hit:true});
  expect(await page.evaluate(()=>window.modelPlanCockpit.state())).toBe('ready');
  await expect(page.locator('[data-role=te-screen]')).toBeVisible();
  const after=capture();after.projection.rows[0].name={en:'Recovered',zh:'已恢复'};
  expect(await receive(send('display',{data:after}))).toBe(true);
  await expect(page.locator('[data-role=te-subscription][data-act="0"]')).toHaveAttribute('aria-label','1 · Recovered');
 });
test('the correlated probe answers only for its own page',async({page})=>{
  await open(page);
  expect(await page.evaluate(id=>window.modelPlanCockpit.state(id),pageId)).toBe('ready');
  expect(await page.evaluate(id=>window.modelPlanCockpit.state(id.toUpperCase()),pageId)).toBe('ready');
  expect(await page.evaluate(()=>window.modelPlanCockpit.state('00000000-0000-4000-8000-00000000ffff'))).toBe('mismatch');
  expect(await page.evaluate(()=>window.modelPlanCockpit.state())).toBe('ready');
});
