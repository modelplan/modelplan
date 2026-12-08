// SPDX-License-Identifier: MIT
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,sampleWithDetails,shell} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';

test('admitted cockpit details populate faders and pin on release',async({page})=>{
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance,shell}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 const data=visualFixture().data;
 data.details.publication={contractVersion:1,publicationId:'0123456789abcdef01234567',publishedAt:'2026-10-24T12:00:00Z',source:'client',truncated:false,models:[
  {id:'model-a',name:'Alpha',developerId:'openai',recommended:'medium',efforts:[{effort:'medium',label:'Med',star:true,ability:40,cost:2,time:null}]},
  {id:'model-b',name:'Bravo',developerId:'anthropic',recommended:'high',efforts:[{effort:'high',label:'High',star:true,ability:null,cost:null,time:null}]},
  {id:'model-c',name:'Charlie',developerId:'google',recommended:'max',efforts:[{effort:'max',label:'Max',star:true,ability:50,cost:4,time:null}]},
 ]};
 expect(await receive(send('display',{data}))).toBe(true);
 const strips=page.locator('.fd-strip');await expect(page.locator('.fd-ch:not(.empty)')).toHaveCount(3);
 // C8 (owner 11-29): no tokens, so the order is ability: Charlie 50, Alpha 40, Bravo unknown
 await expect(strips.nth(0)).toContainText('Charlie');await expect(strips.nth(1)).toContainText('Alpha');await expect(strips.nth(2)).toContainText('Bravo');
 const box=await strips.nth(2).boundingBox();await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();await page.waitForTimeout(600);
 await expect(page.locator('.st-pin')).toHaveCount(0);await page.mouse.up();
 await expect(strips.nth(0)).toContainText('Bravo');await expect(strips.nth(0).locator('.st-pin')).toHaveCount(1);
 data.details.sessions=[{sessionRef:'0123456789abcdef',source:'codex',subscriptionRef:null,model:'model-b',effort:'high',projectLabel:null,lastObservedAt:new Date(Date.now()-3600e3).toISOString(),state:'running',rate:null}];
 expect(await receive(send('display',{data}))).toBe(true);
 await expect(strips.nth(0)).toContainText('Bravo');await expect(strips.nth(1)).toContainText('Charlie');await expect(strips.nth(2)).toContainText('Alpha'); // a session no longer reorders (C8)
 delete data.details.publication;expect(await receive(send('display',{data}))).toBe(true);await expect(page.locator('.fd-ch.empty')).toHaveCount(3);
});

test('S10 trial does not transfer to a replacement publication occupying the same fader slot',async({page})=>{
 await page.addInitScript(()=>{window.webkit={messageHandlers:{cockpit:{postMessage(){}}}};});await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw),data=visualFixture().data;
 const model={id:'model-a',name:'Alpha',developerId:'openai',recommended:'medium',efforts:[{effort:'medium',label:'Med',star:true,ability:40,cost:2,time:null},{effort:'high',label:'High',star:false,ability:50,cost:3,time:null}]};
 data.details.publication={contractVersion:1,publicationId:'0123456789abcdef01234567',publishedAt:'2026-10-24T12:00:00Z',source:'client',truncated:false,models:[model]};
 for(const raw of [send('load',{appearance,shell}),send('visibility',{visible:true,occluded:false,key:true}),send('display',{data})])expect(await receive(raw)).toBe(true);
 const slider=page.locator('.fd-ch:not(.empty) [role=slider]').first();await slider.focus();await page.keyboard.press('ArrowUp');await expect(slider).toHaveAttribute('aria-valuetext','High');
 expect(await receive(send('display',{data}))).toBe(true);await expect(slider).toHaveAttribute('aria-valuetext','High');
 data.details.publication={...data.details.publication,publicationId:'fedcba9876543210fedcba98',models:[{...model,id:'model-b',name:'Bravo'}]};expect(await receive(send('display',{data}))).toBe(true);
 await expect(page.locator('.fd-strip').first()).toContainText('Bravo');await expect(slider).toHaveAttribute('aria-valuetext','Med');await expect(page.locator('.fd-ch:not(.empty) .fd-ghost')).toBeHidden();
 await slider.focus();await page.keyboard.press('ArrowUp');await expect(slider).toHaveAttribute('aria-valuetext','High');
 data.details.publication.models=[{...model,id:'model-c',name:'Charlie'}];expect(await receive(send('display',{data}))).toBe(true);await expect(slider).toHaveAttribute('aria-valuetext','Med');
 await slider.focus();await page.keyboard.press('ArrowUp');await expect(slider).toHaveAttribute('aria-valuetext','High');
 data.details.publication.publicationId='aaaaaaaaaaaaaaaaaaaaaaaa';expect(await receive(send('display',{data}))).toBe(true);await expect(slider).toHaveAttribute('aria-valuetext','Med');
});

test('C-09 page accepts absent and valid publication',async({page})=>{
 await page.addInitScript(()=>{window.webkit={messageHandlers:{cockpit:{postMessage(){}}}};});await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw),data=visualFixture().data;
 expect(await receive(send('load',{appearance,shell}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 delete data.details.publication;expect(await receive(send('display',{data}))).toBe(true);
 data.details.publication={contractVersion:1,publicationId:'0123456789abcdef01234567',publishedAt:'2026-10-24T12:00:00Z',source:'client',truncated:false,models:[]};
 expect(await receive(send('display',{data}))).toBe(true);
});

test('the normal entry shows faders from negotiated details, without the visual fixture',async({page})=>{
 await page.addInitScript(()=>{window.webkit={messageHandlers:{cockpit:{postMessage(){}}}};});await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance,shell}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('display',{data:sampleWithDetails()}))).toBe(true);
 await expect(page.locator('.fd-ch:not(.empty)')).toHaveCount(2);await expect(page.locator('.fd-ch.empty')).toHaveCount(1);
 await expect(page.locator('.fd-ch:not(.empty) .st-name').first()).toHaveText('Bravo'); // C8 (owner 11-29): no tokens, so the stronger model (50 against 40) leads
});

test('an unlisted ZCode model shows its session effort on the fader card and record strip',async({page})=>{
 const now=new Date('2026-11-24T12:30:00Z');
 await page.clock.setFixedTime(now);
 await page.addInitScript(()=>{window.webkit={messageHandlers:{cockpit:{postMessage(){}}}};});
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw),data=visualFixture().data;
 const row=data.projection.rows[0],account=row.accounts[0],subscription=data.subscriptions[0];
 row.id='zai';row.name={en:'ZCode',zh:'ZCode'};subscription.accounts[0].tool=row.id;
 data.details.publication={contractVersion:1,publicationId:'0123456789abcdef01234567',publishedAt:'2026-11-24T12:00:00Z',source:'client',truncated:false,models:[]};
 data.details.sessions=[{sessionRef:'0123456789abcdef',source:'zcode',subscriptionRef:account.subscriptionRef,model:'unknown',modelDisplay:'Glm 5.4',effort:'high',projectLabel:null,lastObservedAt:'2026-11-24T12:29:00Z',state:'running',rate:null}];
 for(const raw of [send('load',{appearance:{...appearance,locale:'zh-CN'},shell}),send('visibility',{visible:true,occluded:false,key:true}),send('display',{data})])expect(await receive(raw)).toBe(true);
 const strip=page.locator('.fd-strip[data-card=unlisted]');
 await expect(strip).toContainText('未收录');await expect(strip.locator('.cd-cur')).toHaveText('High');
 await expect(page.locator('.fd-ch').filter({has:strip}).locator('.fd-travel')).toBeHidden();
 const record=page.locator('[data-session="0123456789abcdef"]');
 await expect(record.locator('.t-badge')).toHaveText('未收录');await expect(record.locator('.t-eff')).toHaveText('High');
 data.details.sessions[0].effort='ultra';
 data.details.sessions[0].lastObservedAt='2026-11-24T12:00:00Z';
 expect(await receive(send('display',{data}))).toBe(true);
 await expect(strip.locator('.cd-cur')).toHaveText('Ultra');
 await expect(record.locator('.t-eff')).toHaveText('Ultra');
});
