// SPDX-License-Identifier: MIT
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';

// b7-owner-1 (owner 11-29, confirm 2026-11-29/02-b7-porthole-bright-0, 04-porthole-final-1328): the porthole is brighter (night plates at k=0.65, D461 recipe; owner returned from 1.0 to 0.65 on 11-30, D503),
// its glass-edge pane is half strength, and the HUD sits 10 px lower. The plates' own hashes are pinned by scripts/check-porthole-pack.mjs.
test.use({deviceScaleFactor:2});
test('b7-owner-1 (k=0.65 plates) the HUD is 22 px below the port top and the glass-edge pane is at half strength',async({page})=>{
 await page.setViewportSize({width:636,height:951});
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 const data=visualFixture().data,effort=(key,ability,cost,star=false)=>({effort:key,label:key,star,ability,cost,time:30});
 data.details.publishedModels=['Astra','Sol','Terra','Luna'].map((name,i)=>({id:'n'+i,name,developerId:'openai',recommended:'medium',efforts:[effort('low',30+i*3,.02*(i+1)),effort('medium',40+i*2,.05*(i+1),true),effort('high',45+i,.1*(i+1))]}));
 expect(await receive(send('load',{appearance:{...appearance,reduceMotion:true},shell:{...shell,tier:'tall',profile:'open'}}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('display',{data}))).toBe(true);
 await page.waitForSelector('.hud-b .hp');await page.waitForTimeout(300);
 const m=await page.evaluate(()=>{const h=document.querySelector('.hud-b').getBoundingClientRect(),p=document.querySelector('.ck-port').getBoundingClientRect();
  return {dy:h.y-p.y,pane:getComputedStyle(document.querySelector('.ck-port'),'::before').opacity};});
 expect(m.dy,'HUD top below the port top (was 12 px, 10 px lower)').toBeCloseTo(22,0);
 expect(Number(m.pane)).toBeCloseTo(.5,2);
 if(process.env.PORTHOLE_SHOT)await page.locator('.ck-portrow').first().screenshot({path:process.env.PORTHOLE_SHOT});
});
