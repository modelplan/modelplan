// SPDX-License-Identifier: MIT
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';

// WP-22 (D298): the field page hosts the launch-field component (1.1.0, window mode) in the native panel's rectangle.
// Synthetic public model data only. WebGL may be absent here, which exercises the 2D fallback.
const model=i=>({id:'m'+i,name:'Synthetic '+i,developerId:['openai','anthropic','google'][i%3],recommended:'medium',efforts:[{effort:'low',label:'Low',star:false,ability:35+i,cost:.1,time:1},{effort:'medium',label:'Med',star:true,ability:40+i,cost:.2,time:1.4,provisional:i===3}]});
const payload=(n=12,extra={})=>JSON.stringify({language:'en',reduceMotion:true,lowPower:false,contrast:false,models:Array.from({length:n},(_,i)=>model(i)),mine:['m1','m2'],focus:null,asOf:'2026-11-18',...extra});
async function open(page,{noWebGL=false}={}) {
 await page.addInitScript(noWebGL=>{
  window.posted=[];window.messages=[];window.webkit={messageHandlers:{field:{postMessage(m){const v=JSON.parse(m);window.messages.push(v);window.posted.push(v.type);}}}};
  if(noWebGL){const get=HTMLCanvasElement.prototype.getContext;HTMLCanvasElement.prototype.getContext=function(type,...rest){return /webgl/.test(String(type))?null:get.call(this,type,...rest);};}
 },noWebGL);
 await page.setViewportSize({width:1280,height:800});
 await page.goto('/field.html');await page.waitForFunction(()=>!!window.modelPlanField);
 expect(await page.evaluate(()=>window.posted)).toContain('loaded');
}
const show=(page,raw)=>page.evaluate(raw=>window.modelPlanField.show(raw),raw);
const ready=page=>expect.poll(()=>page.evaluate(()=>window.posted.includes('ready')),{timeout:20000}).toBe(true);
const state=page=>page.evaluate(()=>window.modelPlanField.state());
const closes=page=>page.evaluate(()=>window.messages.filter(m=>m.type==='close').map(m=>m.reason));

test('WP-22 hidden subscriptions do not make the field fall back to every published rocket',async({page})=>{
 await open(page,{noWebGL:true});await show(page,payload(4,{mine:[],onlyMine:true}));await ready(page);
 expect((await state(page)).shown).toEqual([]);
});

test('WP-22 the initial field uses only the visible subscription models',async({page})=>{
 await open(page,{noWebGL:true});await show(page,payload(4,{mine:['m1'],onlyMine:true}));await ready(page);
 expect((await state(page)).shown).toEqual(['m1']);
});

test('WP-22 the field is the launch-field window: native dims, so the component\'s dim is off, and my models fly first',async({page})=>{
 await open(page);expect(await show(page,payload())).toBe(true);await ready(page);
 const s=await state(page);
 expect(s.shown).toEqual(['m1','m2']);
 test.skip(s.flat,'no WebGL in this browser: the 2D fallback test covers it');
 await expect(page.locator('#field.lfw')).toHaveCount(1);
 await expect(page.locator('#field .lfw-dim')).toBeHidden();
 await expect(page.locator('#field .lfw-menu')).toHaveCount(1);
 expect(await page.evaluate(()=>getComputedStyle(document.body).backgroundColor)).toBe('rgba(0, 0, 0, 0)');
});
test('WP-22 Esc on an idle field and the × key ask the host to close, with their reasons',async({page})=>{
 await open(page);await show(page,payload());await ready(page);
 await page.locator('#field .lfw-x').click();
 await page.keyboard.press('Escape');
 await expect.poll(()=>closes(page)).toEqual(['key','esc']);
 expect(await page.evaluate(()=>window.posted)).toContain('activity');
});
test('WP-22 the site key asks the host to open the website; the page never opens a URL itself',async({page})=>{
 await open(page);await show(page,payload());await ready(page);
 await page.locator('#field .lfw-site').click();
 await expect.poll(()=>page.evaluate(()=>window.messages.filter(m=>m.type==='openSite'))).toEqual([{type:'openSite',target:'fleet',params:{}}]);
 expect(page.url()).toMatch(/\/field\.html$/);
});
test('WP-22 Increase Contrast, Reduce Motion and Low Power Mode reach the component live',async({page})=>{
 await open(page);await show(page,payload(4,{reduceMotion:false}));await ready(page);
 expect(await state(page)).toMatchObject({contrast:'normal',reducedMotion:false});
 expect(await page.evaluate(()=>window.modelPlanField.options(JSON.stringify({contrast:true,reduceMotion:true})))).toBe(true);
 expect(await state(page)).toMatchObject({contrast:'more',reducedMotion:true});
 expect(await page.evaluate(()=>window.modelPlanField.options(JSON.stringify({contrast:false,reduceMotion:false})))).toBe(true);
 expect(await state(page)).toMatchObject({contrast:'normal',reducedMotion:false});
 expect(await page.evaluate(()=>window.modelPlanField.power(true))).toBe(true);
 expect((await state(page)).reducedMotion).toBe(true);
 expect(await page.evaluate(()=>window.modelPlanField.options('nope'))).toBe(false);
});
// Component 1.2.0 (reference: its embed-window.html?nogl=1): without WebGL the window swaps in its own 2D field, keeps its
// menu and keys, and reports onFail, which is informational: the field stays open.
test('WP-22 without WebGL the window keeps its menu and keys on the 2D field, and onFail does not close it',async({page})=>{
 await open(page,{noWebGL:true});await show(page,payload());await ready(page);
 expect(await state(page)).toMatchObject({mode:'window',flat:true,shown:['m1','m2']});
 await expect(page.locator('#field.lfw .lfw-flat svg.lf-flat')).toHaveCount(1);
 await expect(page.locator('#field .lfw-menu')).toHaveCount(1);
 await expect(page.locator('#field .lf-scene canvas')).toHaveCount(0);
 await page.waitForTimeout(500);
 expect(await page.evaluate(()=>window.posted.filter(t=>t==='close'||t==='failed'))).toEqual([]);
 await page.locator('#field .lfw-x').click();
 await expect.poll(()=>closes(page)).toEqual(['key']);
});
test('WP-22 a focused rocket outside my models joins the field',async({page})=>{
 await open(page);await show(page,payload(12,{focus:'m7'}));await ready(page);
 expect((await state(page)).shown).toEqual(['m1','m2','m7']);
});
// macrevb-1062-3: the field's selection is the cockpit's. Through the normal entry (show, then a click on a rocket in the
// window's 2D field, which runs in every browser) the host hears the public id; a click on the empty field clears it.
// No effort crosses: a tried effort stays local to the field.
test('WP-22 a rocket chosen or cleared in the field is reported to the host by public model id, never with an effort',async({page})=>{
 await open(page,{noWebGL:true});await show(page,payload());await ready(page);
 const selects=()=>page.evaluate(()=>window.messages.filter(m=>m.type==='select'));
 expect(await selects()).toEqual([],'opening without a focus selects nothing');
 await page.locator('#field .lfw-flat g[role="button"][data-id="m2"]').first().click();
 await expect.poll(selects).toEqual([{type:'select',model:'m2'}]);
 const box=await page.locator('#field .lfw-flat svg.lf-flat').boundingBox();
 await page.mouse.click(box.x+box.width-6,box.y+6);
 await expect.poll(selects).toEqual([{type:'select',model:'m2'},{type:'select',model:null}]);
});
test('WP-22 retracting the selected rocket from the field clears the host\'s selection too',async({page})=>{
 await open(page,{noWebGL:true});await show(page,payload());await ready(page);
 const selects=()=>page.evaluate(()=>window.messages.filter(m=>m.type==='select').map(m=>m.model));
 await page.locator('#field .lfw-flat g[role="button"][data-id="m2"]').first().click();
 await expect.poll(selects).toEqual(['m2']);
 await page.locator('#field .lfw-menu [data-rm="m2"], #field .lfw-menu [data-tg="m2"]').first().click();
 await expect.poll(()=>state(page).then(s=>s.shown)).toEqual(['m1']);
 await expect.poll(selects).toEqual(['m2',null]);
});
test('WP-22 the rocket the field opens on (a porthole click) is the host\'s selection from the start',async({page})=>{
 await open(page,{noWebGL:true});await show(page,payload(12,{focus:'m7'}));await ready(page);
 await expect.poll(()=>page.evaluate(()=>window.messages.filter(m=>m.type==='select'))).toEqual([{type:'select',model:'m7'}]);
});
test('WP-22 dispose clears the page',async({page})=>{
 await open(page);await show(page,payload());await ready(page);await page.evaluate(()=>window.modelPlanField.dispose());
 await expect(page.locator('#field > *')).toHaveCount(0);expect(await page.evaluate(()=>window.modelPlanField)).toBeUndefined();
});
// CKP-PORT-11D: only public data enters the field. The host's payload carries presentation and published models; the page
// keeps nothing else and never asks the host for account or local readings.
test('CKP-PORT-11D the field page takes only public model data and posts only its fixed events',async({page})=>{
 await open(page);
 const withPrivate=JSON.stringify({...JSON.parse(payload(4)),account:'someone@example.invalid',subscriptionRef:'secret-ref',usedPercent:73,projectName:'private'});
 expect(await show(page,withPrivate)).toBe(true);await ready(page);
 const text=await page.evaluate(()=>document.documentElement.innerText+document.documentElement.outerHTML);
 for(const secret of ['someone@example.invalid','secret-ref','private'])expect(text).not.toContain(secret);
 for(const type of await page.evaluate(()=>window.posted))expect(['loaded','ready','activity','close','failed','openSite']).toContain(type);
});

test('D43 every vendor mark the scene asks for loads under the page CSP, close to square',async({page})=>{
 await open(page);
 const sizes=await page.evaluate(async names=>Promise.all(names.map(name=>new Promise(done=>{const image=new Image();image.onload=()=>done([name,image.naturalWidth>0,Math.abs(image.naturalWidth/image.naturalHeight-1)<=.05]);image.onerror=()=>done([name,false,false]);image.src='./assets/brands/'+name;}))),
  ['openai-white.svg','claude-rounded.svg','claude.svg','alibaba.svg','zhipu.svg','x-white.svg','qwen.svg','deepseek.svg','kimi-white.svg','minimax.svg','gemini.svg','xiaomi.svg']);
 for(const [name,loaded,square] of sizes){expect(loaded,name).toBe(true);expect(square,name).toBe(true);}
});
