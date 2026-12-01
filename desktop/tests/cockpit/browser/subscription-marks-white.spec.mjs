// SPDX-License-Identifier: MIT
// b8-owner-10/11 (owner 2026-11-30), rule: every subscription key shows the vendor's white mark; a vendor without a mark,
// or a mark the bundle does not ship (the Community edition has no vendor marks, macrev2-1348-3), shows a white monogram
// in the same box, never a coloured image, a broken image or a blank. Synthetic data only.
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';

function data(){
 const d=visualFixture().data,vk={codex:'openai',claude:null,cursor:'cursor',gemini:null};
 for(const r of d.projection.rows)r.vendorKey=vk[r.id]??null;
 // An admitted Antigravity subscription: no vendor key, named by its tool ID.
 const g=d.projection.rows.find(r=>r.id==='gemini');if(g){g.id='antigravity';g.name={en:'Antigravity',zh:'Antigravity'};}
 // A tool with no checked mark in either edition.
 const c=d.projection.rows.find(r=>r.id==='claude');if(c){c.id='droid';c.name={en:'Droid',zh:'Droid'};}
 return d;
}
async function open(page,{community}){
 const failed=[];
 if(community)await page.route('**/assets/brands/**',route=>route.fulfill({status:404,body:''}));
 page.on('response',r=>{if(r.status()>=400&&!community)failed.push(new URL(r.url()).pathname);});
 await page.setViewportSize({width:636,height:951});
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance:{...appearance,reduceMotion:true},shell}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('display',{data:data()}))).toBe(true);
 await page.waitForFunction(()=>document.querySelectorAll('.eng-keys .ek[data-sub]').length>=4);
 return failed;
}
const keys=page=>page.locator('.eng-keys .ek[data-sub]').evaluateAll(list=>list.map(k=>{
 const img=k.querySelector('img.lamp'),mono=k.querySelector('.lamp.mono'),box=(img??mono)?.getBoundingClientRect();
 return {name:k.querySelector('.ek-name')?.dataset.full,img:img?{src:img.getAttribute('src'),loaded:img.complete&&img.naturalWidth>0,filter:getComputedStyle(img).filter}:null,
  mono:mono?{text:mono.textContent,colour:getComputedStyle(mono).color,width:box.width,height:box.height}:null};
}));

for(const community of [false,true])test(`every subscription key shows the vendor's white mark or a white monogram (${community?'community':'official'})`,async({page})=>{
 const failed=await open(page,{community});
 await expect.poll(async()=>(await keys(page)).every(k=>k.mono||k.img?.loaded)).toBe(true);
 const list=await keys(page);
 for(const k of list){
  expect(k.img||k.mono,`${k.name}: the key has a mark or a monogram`).toBeTruthy();
  if(k.img){expect(k.img.loaded,k.name).toBe(true);expect(k.img.filter,`${k.name}: the mark is white`).toContain('invert(1)');}
  else{expect(k.mono.text.length,k.name).toBeGreaterThan(0);expect(k.mono.colour).toBe('rgb(255, 255, 255)');expect(k.mono.width).toBeGreaterThan(8);}
 }
 const ag=list.find(k=>k.name==='Antigravity');
 expect(ag,'the Antigravity key is shown').toBeTruthy();
 if(community)expect(ag.mono?.text).toBe('An');
 else expect(ag.img?.src).toMatch(/antigravity\.png$/);
 expect(list.find(k=>k.name==='Droid')?.mono?.text,'a vendor without a mark gets its monogram').toBe('Dr');
 if(community)expect(list.every(k=>!k.img)).toBe(true);
 expect(failed).toEqual([]);
});
