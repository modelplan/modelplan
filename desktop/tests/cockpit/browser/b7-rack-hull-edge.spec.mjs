// SPDX-License-Identifier: MIT
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';
import {decodeRgba} from '../png-alpha.mjs';
import {openHullEdge as EDGE} from '../native-values.mjs';

// b7-owner-15 (owner 11-29): with the cockpit open the menu-bar boom stopped in mid-air, its hook cut off. The native rack
// hid itself under a flat line at the shoulder's depth across the whole window, but left of the shoulder the canopy frame
// falls away in a wide rounded corner. The rack now hides only under the frame's edge, from the table
// CockpitShellLayout.openHullEdge (page px: x, depth below the window top). This pins that table to the built page:
// change the canopy art and the table must move with it.
test.use({deviceScaleFactor:2});
test('open: the canopy frame edge left of the shoulder matches CockpitShellLayout.openHullEdge',async({page})=>{
 expect(EDGE.length,'the table has its points').toBeGreaterThan(10);
 await page.setViewportSize({width:636,height:1017});
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance:{...appearance,reduceMotion:true},shell:{...shell,tier:'tall',profile:'open'}}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('display',{data:visualFixture().data}))).toBe(true);
 await page.waitForTimeout(300);
 const image=decodeRgba(await page.screenshot({omitBackground:true,clip:{x:0,y:0,width:636,height:400}}));
 for(const [x,depth] of EDGE){
  const column=x*2,first=image.rows.findIndex(row=>row[column*4+3]>=128);
  expect(first,`page x ${x}: the frame has ink`).toBeGreaterThan(0);
  // The table may sit up to 1 page px above the measured edge (hiding a sliver of air), never more than 1 below it.
  expect(first/2-depth,`page x ${x}: measured ${first/2}, table ${depth}`).toBeGreaterThanOrEqual(-1);
  expect(first/2-depth,`page x ${x}: measured ${first/2}, table ${depth}`).toBeLessThanOrEqual(1);
 }
});
