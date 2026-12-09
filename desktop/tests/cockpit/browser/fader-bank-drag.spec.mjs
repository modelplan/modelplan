// SPDX-License-Identifier: MIT
// Banking ([ / ]) during a fader drag must end the drag: no ghost is left mid-drag, the release starts no trial, and the
// next drag on the repainted channel is accepted. The built page through its normal bridge; synthetic data only.
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell,excludePortholeFlicker} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';

test.beforeEach(async({page})=>excludePortholeFlicker(page));
const model=(id,developerId,ability=40)=>({id,name:'Synthetic '+id,developerId,recommended:'medium',efforts:[{effort:'low',label:'Low',star:false,ability:ability*.75,cost:1,time:null},{effort:'medium',label:'Med',star:true,ability,cost:2,time:null}]});
// The engine's publication: three models, the one in use first. Published: those three, four more OpenAI models,
// one from a developer with no subscription here (xAI) and one Anthropic model in use beyond the engine's three.
function fixture(){
 const data=visualFixture().data;
 const publication=[model('used','openai',50),model('lineup-1','openai',48),model('lineup-2','anthropic',47)];
 data.details.publication={contractVersion:1,publicationId:'0123456789abcdef01234567',publishedAt:'2026-10-24T12:00:00Z',source:'client',truncated:true,models:publication};
 data.details.publishedModels=[...publication,model('more-1','openai',46),model('xai-1','xai'),model('more-2','openai',45),model('also-used','anthropic',49),model('more-3','openai',44)];
 data.details.sessions=[{sessionRef:'00000000000000a1',source:'codex',subscriptionRef:null,model:'used',effort:'medium',projectLabel:null,lastObservedAt:new Date().toISOString(),state:'running',rate:null},
  {sessionRef:'00000000000000a2',source:'claude',subscriptionRef:null,model:'also-used',effort:'medium',projectLabel:null,lastObservedAt:new Date(Date.now()-60e3).toISOString(),state:'idle',rate:null}];
 return data;
}
async function open(page,data){
 await page.addInitScript(()=>{window.webkit={messageHandlers:{cockpit:{postMessage(){}}}};});
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance,shell,redBelow:25}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('display',{data}))).toBe(true);
 return {send,receive};
}
const drag=async(page,slot,key)=>{
 const travel=page.locator('.fd-ch').nth(slot).locator('.fd-travel'),box=await travel.boundingBox(),x=box.x+box.width/2;
 await page.mouse.move(x,box.y+box.height/2);await page.mouse.down();await page.mouse.move(x,box.y+box.height*.95);
 await expect(page.locator('.fd-ch').nth(slot).locator('.fd-ghost.drag')).toHaveCount(1);
 if(key)await page.keyboard.press(key);
 return x;
};

test('banking during a fader drag ends the drag and the release starts no trial',async({page})=>{
 await open(page,fixture());
 const first=await page.locator('.fd-ch').first().getAttribute('data-model');
 await drag(page,0,'Shift+BracketRight');// D667: ⇧] pages the banks
 await expect(page.locator('.bank-lcd')).toHaveText('Bank 2/3');
 expect(await page.locator('.fd-ch').first().getAttribute('data-model')).not.toBe(first);
 await expect(page.locator('.fd-ghost.drag')).toHaveCount(0);
 await page.mouse.up();
 await expect(page.locator('.fd-ch.trying')).toHaveCount(0);
 // A new drag on the repainted channel is accepted (a stale drag would reject the pointerdown).
 await drag(page,0);
 await page.mouse.up();
});

test('banking onto an empty slot during a drag leaves no drag behind',async({page})=>{
 await open(page,fixture());
 await page.keyboard.press('Shift+BracketRight');await expect(page.locator('.bank-lcd')).toHaveText('Bank 2/3');await page.keyboard.press('Shift+BracketRight');
 await expect(page.locator('.bank-lcd')).toHaveText('Bank 3/3');
 await page.keyboard.press('Shift+BracketLeft');await expect(page.locator('.bank-lcd')).toHaveText('Bank 2/3');
 await drag(page,1,'Shift+BracketRight');await expect(page.locator('.bank-lcd')).toHaveText('Bank 3/3');
 await expect(page.locator('.fd-ch').nth(1)).toHaveClass(/empty/);
 await page.mouse.up();
 await expect(page.locator('.fd-ch.trying')).toHaveCount(0);
 await drag(page,0);
 await page.mouse.up();
});


test('a display reorder cancels the drag when the slot receives a different model',async({page})=>{
 const data=fixture(),{send,receive}=await open(page,data);
 const first=page.locator('.fd-ch').first(),model=first.locator('.fd-strip');
 await expect(model).toHaveAttribute('aria-label',/^Synthetic used:/);
 const position=await first.getAttribute('data-model');
 await drag(page,0);
 data.details.sessions[0].state='idle';
 data.details.sessions[1].state='running';
 expect(await receive(send('display',{data}))).toBe(true);
 await expect(model).toHaveAttribute('aria-label',/^Synthetic also-used:/);
 await expect(first).toHaveAttribute('data-model',position);
 await expect(page.locator('.fd-ghost.drag')).toHaveCount(0);
 await page.mouse.up();
 await expect(page.locator('.fd-ch.trying')).toHaveCount(0);
 await drag(page,0);
 await page.mouse.up();
 await expect(first).toHaveClass(/trying/);
});
