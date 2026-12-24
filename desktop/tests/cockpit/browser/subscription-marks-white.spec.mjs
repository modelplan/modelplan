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
 // An admitted OpenCode subscription, with its catalogue vendor key.
 const o=d.projection.rows.find(r=>r.id==='cursor');if(o){o.id='opencodego';o.name={en:'OpenCode Go',zh:'OpenCode Go'};o.vendorKey='opencode';}
 // A tool the provider table does not declare has no mark in either edition (#2987: every declared one has).
 const c=d.projection.rows.find(r=>r.id==='claude');if(c){c.id='acme';c.name={en:'Acme Code',zh:'Acme Code'};}
 return d;
}
async function open(page,{community,theme=appearance.theme,payload=data()}){
 const failed=[];
 if(community)await page.route('**/assets/brands/**',route=>route.fulfill({status:404,body:''}));
 page.on('response',r=>{if(r.status()>=400&&!community)failed.push(new URL(r.url()).pathname);});
 await page.setViewportSize({width:636,height:951});
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance:{...appearance,theme,reduceMotion:true},shell}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('display',{data:payload}))).toBe(true);
 await page.waitForFunction(()=>document.querySelectorAll('.eng-keys [data-role=scope-key][data-sub]').length>=4);
 return failed;
}
const keys=page=>page.locator('.eng-keys [data-role=scope-key][data-sub]').evaluateAll(list=>list.map(k=>{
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
 expect(list.find(k=>k.name==='Acme Code')?.mono?.text,'a vendor without a mark gets its monogram').toBe('Ac');
 if(community)expect(list.every(k=>!k.img)).toBe(true);
 expect(failed).toEqual([]);
});

// #2987: these four had no mark in this skin, so their keys printed letters.
for(const [id,name,file] of [['grok','Grok Build','grok.svg'],['kiro','Kiro','kiro.svg'],['amp','Amp','amp.svg'],['droid','Droid','droid.png']])test(`#2987 the ${name} key shows its mark`,async({page})=>{
 const payload=data(),row=payload.projection.rows.find(r=>r.id==='acme');
 row.id=id;row.name={en:name,zh:name};
 const failed=await open(page,{community:false,payload});
 await expect.poll(async()=>(await keys(page)).find(k=>k.name===name)?.img?.loaded).toBe(true);
 expect((await keys(page)).find(k=>k.name===name).img.src).toBe('assets/brands/'+file);
 expect(failed).toEqual([]);
});

test('D525 the OpenCode key shows a white square outline with a transparent centre',async({page})=>{
 await open(page,{community:false});
 const mark=page.locator('.eng-keys [data-role=scope-key][data-sub]').filter({hasText:'OpenCode Go'}).locator('img.lamp');
 await expect(mark).toBeVisible();
 await expect.poll(()=>mark.evaluate(img=>img.complete&&img.naturalWidth>0)).toBe(true);
 const pixels=await mark.evaluate(img=>{
  const canvas=document.createElement('canvas');canvas.width=24;canvas.height=24;
  const ctx=canvas.getContext('2d');ctx.drawImage(img,0,0,24,24);
  const alpha=(x,y)=>ctx.getImageData(x,y,1,1).data[3];
  return {square:img.naturalWidth===img.naturalHeight,centre:alpha(12,12),edge:alpha(3,12),filter:getComputedStyle(img).filter};
 });
 expect(pixels).toMatchObject({square:true,centre:0,edge:255});
 expect(pixels.filter).toContain('invert(1)');

 await page.locator('.eng-keys [data-role=scope-key][data-sub]').filter({hasText:'OpenCode Go'}).click();
 await page.getByRole('button',{name:'Plans',exact:true}).click();
 const cardMark=page.locator('.sp-h .mg');
 await expect(cardMark).toBeVisible();
 expect(await cardMark.evaluate(el=>getComputedStyle(el).maskImage)).toContain('opencode.svg');
 await expect(cardMark).toHaveCSS('filter','brightness(0) invert(1)');
});

for(const [vendor,name] of [['opencode','OpenCode Go'],['cursor','Cursor'],['copilot','Copilot']])test(`D525 ${name} card mark stays white on the day LCD`,async({page})=>{
 const payload=data(),row=payload.projection.rows.find(r=>r.id==='opencodego');
 row.id=vendor==='opencode'?'opencodego':vendor;row.vendorKey=vendor;row.name={en:name,zh:name};
 await open(page,{community:false,theme:'day',payload});
 await page.locator('.eng-keys [data-role=scope-key][data-sub]').filter({hasText:name}).click();
 await page.getByRole('button',{name:'Plans',exact:true}).click();
 const mark=page.locator('.sp-h .mg');
 await expect(mark).toBeVisible();
 expect(await mark.evaluate(el=>getComputedStyle(el).maskImage)).toContain(`${vendor}.svg`);
 await expect(mark).toHaveCSS('filter','brightness(0) invert(1)',{timeout:1000});
});
