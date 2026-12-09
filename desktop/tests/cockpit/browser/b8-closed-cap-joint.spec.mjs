// SPDX-License-Identifier: MIT
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';
import {decodeRgba} from '../png-alpha.mjs';

test.use({deviceScaleFactor:2});

for(const zoom of [.85,.96,1])for(const attached of [true,false]){
 test(`closed cap joins the header at ${zoom*100}% (${attached?'attached':'detached'})`,async({page})=>{
  await page.setViewportSize({width:Math.ceil(636*zoom),height:Math.ceil(951*zoom)});
  await page.goto('/?pageId='+pageId);
  await page.waitForFunction(()=>!!window.modelPlanCockpit);
  const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
  expect(await receive(send('load',{appearance,shell:{...shell,attached}}))).toBe(true);
  expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
  expect(await receive(send('display',{data:visualFixture().data}))).toBe(true);
  await page.evaluate(z=>{document.documentElement.style.zoom=String(z);},zoom);
  expect(await receive(send('shell',{...shell,profile:'closed',attached}))).toBe(true);
  await expect(page.locator('#cockpit')).toHaveAttribute('data-shell','closed');
  await page.evaluate(()=>document.fonts.ready);
  const {cap,wall,backing}=await page.evaluate(()=>{
   const crown=document.querySelector('.hull-crown'),upper=document.querySelector('.hull-upper'),root=getComputedStyle(document.querySelector('#cockpit'));
   // D662: the upper wall now starts at --hull-wall-top (21), behind the cap; the cap-to-body joint is still at --hull-cap-h (30).
   const joint=upper.getBoundingClientRect().top+parseFloat(root.getPropertyValue('--hull-cap-h'))-parseFloat(root.getPropertyValue('--hull-wall-top'));
   const rect=element=>{
    const r=element.getBoundingClientRect();
    return {x:r.x,top:r.top,right:r.right,bottom:r.bottom,height:r.height};
   };
   const paint=getComputedStyle(crown,'::before');
   return {cap:rect(crown),wall:{...rect(upper),top:joint},backing:{content:paint.content,top:parseFloat(paint.top),bottom:parseFloat(paint.bottom)}};
  });
  const pixel=zoom*2;
  expect(cap.height).toBeCloseTo(17,0);
  expect(backing.content).toBe('""');
  expect((cap.top+backing.top-wall.top)*pixel,'opaque backing begins inside the cap').toBeLessThanOrEqual(-3);
  expect((cap.bottom-backing.bottom-wall.top)*pixel,'opaque backing extends under the wall').toBeGreaterThanOrEqual(3);
  const pixels=decodeRgba(await page.screenshot({omitBackground:true}));
  const seam=Math.round(wall.top*pixel);
  const from=Math.ceil((cap.x+1)*pixel),through=Math.floor((cap.right-1)*pixel);
  const gaps=[];
  for(let y=seam-2;y<=seam+2;y++){
   for(let x=from;x<through;x++){
    if(pixels.rows[y][x*4+3]<250)gaps.push({x,y});
   }
  }
  expect(gaps,'desktop-visible pixels inside the cap-to-header joint').toEqual([]);
 });
}
