// SPDX-License-Identifier: MIT
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';
import {decodeRgba} from '../png-alpha.mjs';

// b7-owner-11h (owner 11-29): with the cockpit closed, the menu-bar rack did not reach the collapsed cockpit. The native
// window's top edge is the porthole band (228 page px: strip top 253 less CockpitShellLayout.closedSlabBand 25) and the
// rack ends on the layout's closed shoulder line. The graphite cap art (cap-slab.svg) paints its first opaque row
// CockpitShellLayout.closedCapInset (7) page px below that edge, so a line at the edge left a 7 px gap. This pins the
// built page to the Swift constant: change the art or the band, and both numbers move together.
const WINDOW_TOP=228,CAP_INSET=7;
test.use({deviceScaleFactor:2});
test('closed: the cap art starts closedCapInset page px under the native window top edge',async({page})=>{
 await page.setViewportSize({width:636,height:951});
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance:{...appearance,reduceMotion:true},shell:{...shell,tier:'tall',profile:'closed'}}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('display',{data:visualFixture().data}))).toBe(true);
 await page.waitForTimeout(300);
 const image=decodeRgba(await page.screenshot({omitBackground:true,clip:{x:0,y:0,width:636,height:400}}));
 // The cap's first opaque row across the central columns (the rounded shoulders start later).
 const x0=Math.floor(image.width*.3),x1=Math.floor(image.width*.7);
 const first=image.rows.findIndex(row=>{let n=0;for(let x=x0;x<x1;x++)if(row[x*4+3]>=128)n++;return n>=(x1-x0)*.9;});
 expect(first).toBeGreaterThan(0);
 expect(first/2-WINDOW_TOP,'cap art first row below the window top edge (page px)').toBeCloseTo(CAP_INSET,0);
});
