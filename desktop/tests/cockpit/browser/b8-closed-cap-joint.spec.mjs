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
  const [cap,wall]=await page.evaluate(()=>{
   const rect=selector=>{
    const r=document.querySelector(selector).getBoundingClientRect();
    return {x:r.x,top:r.top,right:r.right,bottom:r.bottom};
   };
   return [rect('.hull-crown'),rect('.hull-upper')];
  });
  const pixel=zoom*2;
  expect((cap.bottom-wall.top)*pixel,'opaque backing extends at least three device pixels under the joint').toBeGreaterThanOrEqual(3);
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
