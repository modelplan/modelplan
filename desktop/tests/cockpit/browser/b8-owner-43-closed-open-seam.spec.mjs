// SPDX-License-Identifier: MIT
// b8-owner-43 (owner 12-01): with the porthole closed and the cockpit attached, opening the cockpit showed a one-device-row
// band of desktop between the closed cap and the hull rails at both shoulders. The page draws the closed cap's last art row
// and the rails' first row on the same page edge (--hull-cap-h), so at a fractional device scale (DPR x the D500 Auto zoom)
// both layers cover that device row only partly; the header plate covers it in the middle, nothing opaque at the shoulders.
// This drives the owner's sequence (page loaded already closed and attached, then shown) and the shutter-toggle sequence at
// D500 zooms that hit the shared row, on Retina (2) and external (1) displays, and reads the joint's pixels.
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';
import {decodeRgba} from '../png-alpha.mjs';

// Zooms where the base build (75d0d05f) showed the band in this harness; 0.895 is the owner's MacBook (1109 device px hull).
const cases={2:[.8605,.8725,.895,.9325,.985],1:[.8725,.9325,.9775]};
for(const [dpr,zooms] of Object.entries(cases))test.describe(`device scale ${dpr}`,()=>{
 test.use({deviceScaleFactor:Number(dpr)});
 for(const sequence of ['opened closed','closed after open'])for(const zoom of zooms){
  test(`attached cockpit ${sequence} at ${(zoom*100).toFixed(2)}% keeps the cap joined to the rails`,async({page})=>{
   test.setTimeout(90000);
   const k=Number(dpr);
   // The native canvas: 636 x 1017 page px at the page zoom (CockpitShellLayout.pageSize, pageZoom = scale).
   await page.setViewportSize({width:Math.ceil(636*zoom),height:Math.ceil(1017*zoom)});
   await page.goto('/?pageId='+pageId);
   await page.waitForFunction(()=>!!window.modelPlanCockpit);
   await page.evaluate(z=>{document.documentElement.style.zoom=String(z);},zoom);
   const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
   const closed={...shell,profile:'closed',attached:true};
   expect(await receive(send('load',{appearance,shell:sequence==='opened closed'?closed:{...shell,attached:true}}))).toBe(true);
   expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
   expect(await receive(send('display',{data:visualFixture().data}))).toBe(true);
   if(sequence==='closed after open')expect(await receive(send('shell',closed))).toBe(true);
   await expect(page.locator('#cockpit')).toHaveAttribute('data-shell','closed',{timeout:20000});
   await page.evaluate(()=>document.fonts.ready);
   // The shutter's own motion (250 ms) and the cap's fade have ended.
   await page.waitForTimeout(700);
   const {cap,wall}=await page.evaluate(()=>{
    const rect=q=>{const r=document.querySelector('.ck-shell '+q).getBoundingClientRect();return {x:r.x,right:r.right,top:r.top};};
    // D662: the upper wall starts at --hull-wall-top (21); the cap-to-rail joint stays at --hull-cap-h (30).
    const root=getComputedStyle(document.querySelector('#cockpit')),wall=rect('.hull-upper');
    wall.top+=parseFloat(root.getPropertyValue('--hull-cap-h'))-parseFloat(root.getPropertyValue('--hull-wall-top'));
    return {cap:rect('.hull-crown'),wall};
   });
   const pixels=decodeRgba(await page.screenshot({omitBackground:true}));
   const seam=Math.round(wall.top*zoom*k),from=Math.ceil((cap.x*zoom+2)*k),through=Math.floor((cap.right*zoom-2)*k);
   const gaps=[];
   for(let y=seam-3;y<=seam+3;y++)for(let x=from;x<through;x++)if(pixels.rows[y][x*4+3]<250)gaps.push({x,y});
   expect(gaps.slice(0,8),`${gaps.length} desktop-visible pixels in the cap-to-rail joint`).toEqual([]);
  });
 }
});
