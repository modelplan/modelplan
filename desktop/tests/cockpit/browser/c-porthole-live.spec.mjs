// SPDX-License-Identifier: MIT
// D644 live porthole, page side: chips sit where the layout put them in the scene (whatever box the field occupies), and a
// porthole that stops drawing while still on screen shows the 2D stills again (Codex/ghglm #1623 findings 2 and 3).
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,sampleWithDetails,shell} from '../fixture.mjs';

const eff=(ability,cost)=>[{effort:'low',label:'low',star:false,ability:ability-8,cost:cost/3,time:30},{effort:'high',label:'high',star:true,ability,cost,time:30}];
const model=(id,ability,cost)=>({id,name:'Synthetic '+id,developerId:'openai',recommended:'high',efforts:eff(ability,cost)});
function data(){const d=sampleWithDetails();d.details.publishedModels=[model('strong',70,.9),model('mid',55,.4)];return d;}

async function open(page){
  await page.addInitScript(()=>{window.__porthole=[];window.webkit={messageHandlers:{porthole:{postMessage:m=>window.__porthole.push(JSON.parse(m))}}};});
  await page.setViewportSize({width:636,height:890});
  await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit&&!!window.modelPlanPorthole);
  const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
  expect(await receive(send('load',{appearance,shell:{...shell,tier:'tall'}}))).toBe(true);
  expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
  expect(await receive(send('display',{data:data()}))).toBe(true);
  await expect(page.locator('.ck-field')).toHaveAttribute('data-still','ready');
  expect(await page.evaluate(()=>window.modelPlanPorthole.live('{"available":true}'))).toBe(true);
  await expect.poll(()=>page.evaluate(()=>window.__porthole.filter(m=>m.type==='scene'&&m.rockets.length).length)).toBeGreaterThan(0);
  const scene=await page.evaluate(()=>window.__porthole.filter(m=>m.type==='scene').at(-1));
  return {send,receive,scene};
}
// One rocket, nose at (100, 50) in the scene: the layout puts its full chip on the right, 6 pt past the hull, centred on the nose.
const anchor=(scene)=>JSON.stringify({seq:scene.seq,rockets:[{id:scene.rockets[0].id,nose:[100,50],box:[97,50,103,90]}],planets:[]});

test('D644 chips land at scene origin + plate, even when the field reaches outside the port',async({page})=>{
  const {scene}=await open(page);
  expect(await page.evaluate(raw=>window.modelPlanPorthole.anchors(raw),anchor({...scene,rockets:scene.rockets.slice(0,1)}))).toBe(true);
  const box=await page.locator('.lv-chip').first().evaluate(e=>{const r=e.getBoundingClientRect();return {l:r.left,t:r.top};});
  expect(Math.abs(box.l-(scene.rect.x+109))).toBeLessThan(1);
  expect(Math.abs(box.t-(scene.rect.y+42.5))).toBeLessThan(1);
  const leaderOk=await page.evaluate(()=>[...document.querySelectorAll('.lv-leaders line')].length===0);
  expect(leaderOk).toBe(true);
});
test('D644 a live porthole that stops while on screen shows the stills again; the next drawn scene hides them',async({page})=>{
  const {send,receive,scene}=await open(page);
  expect(await page.evaluate(raw=>window.modelPlanPorthole.anchors(raw),anchor({...scene,rockets:scene.rockets.slice(0,1)}))).toBe(true);
  await expect(page.locator('.ck-field')).toHaveAttribute('data-live','on');
  expect(await receive(send('visibility',{visible:true,occluded:false,key:false}))).toBe(true);
  await expect.poll(()=>page.evaluate(()=>window.__porthole.at(-1)?.type)).toBe('stop');
  await expect(page.locator('.ck-field')).not.toHaveAttribute('data-live','on');
  await expect(page.locator('.ck-still')).toBeVisible();
  await expect(page.locator('.ck-port')).not.toHaveAttribute('data-live','on');
  // Active again: a new scene goes out, and the stills stay until the host has drawn it.
  expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
  await expect.poll(()=>page.evaluate(()=>window.__porthole.at(-1)?.type)).toBe('scene');
  await expect(page.locator('.ck-field')).not.toHaveAttribute('data-live','on');
});
