// SPDX-License-Identifier: MIT
// G1 web checks use the built page and synthetic data through its normal bridge.
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';

async function open(page,data=visualFixture().data,range=null) {
 await page.addInitScript(()=>{window.__g1Messages=[];window.webkit={messageHandlers:{cockpit:{postMessage(raw){window.__g1Messages.push(JSON.parse(raw));}}}};});
 await page.clock.setFixedTime(new Date('2026-11-04T12:00:00Z'));
 await page.goto('/?skin=te&pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance,shell:range?{...shell,range}:shell,redBelow:25}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('display',{data}))).toBe(true);
 return {send,receive,data};
}

test('CKP-ENG-02 only the visible subscriptions enable Deck keys',async({page})=>{
 const data=visualFixture().data;data.projection.rows=data.projection.rows.slice(0,1);
 // A row the widget hides (signed out: menu and settings only, no dock surface) gets no tab and no column either.
 const hidden=structuredClone(data.projection.rows[0]);hidden.id='synthetic-signed-out';hidden.name={en:'Signed out',zh:'未登录'};hidden.surfaces=['menu','settings'];hidden.accounts[0].subscriptionRef=null;hidden.accounts[0].accountLocator=null;hidden.accounts[0].valueState='none';data.projection.rows.push(hidden);
 const {send,receive}=await open(page,data);
 for(const count of [1,2]){
  if(count===2){const row=structuredClone(data.projection.rows[0]);row.id='synthetic-second';row.accounts[0].subscriptionRef=null;row.accounts[0].accountLocator=null;data.projection.rows.push(row);expect(await receive(send('display',{data}))).toBe(true);}
  await expect(page.locator('[data-role=te-subscription]:enabled')).toHaveCount(count);
  await expect(page.locator('[data-role=te-subscription]:disabled')).toHaveCount(4-count);
  await expect(page.getByRole('button',{name:/Signed out/})).toHaveCount(0);
 }
});

// CKP-ENG-14 / D667 is carried against the TE readings in te-carried-d667.spec.mjs.

test('CKP-STRIP-04 the TE alert key has a localized accessible name',async({page})=>{
 const {send,receive}=await open(page);const lamp=page.locator('[data-role=te-alert]');
 await expect(lamp).toHaveAccessibleName(/[a-z]/i);
 expect(await receive(send('appearance',{...appearance,locale:'zh-CN'}))).toBe(true);
 await expect(lamp).toHaveAccessibleName(/[一-龥]/);
});

test('CKP-STRIP-07 the TE keyboard help opens on ? and dismisses on Escape',async({page})=>{
 await open(page);
 const help=page.locator('.te-keyboard-help');
 await page.keyboard.press('?');await expect(help).toBeVisible();
 await page.keyboard.press('Escape');await expect(help).toBeHidden();
});

// G3-55 right-click prevention is checked in te-g1-page.spec.mjs.

test('CKP-STRIP-08 the retired compact tier is refused (D444)',async({page})=>{
 const {send,receive}=await open(page);
 expect(await receive(send('shell',{...shell,tier:'compact'}))).toBe(false);
 await expect(page.locator('[data-role=te-deck]')).toBeVisible();
});

// Monthly-only and named extra windows are checked in te-monthly-quota and te-carried-quota.

test('CKP-ENG-12 quota readings render after the initial display',async({page})=>{
 await open(page);
 await expect(page.locator('.te-reading').first()).toBeVisible();
});

test('CKP-MFD-01 the public screen has no expand key',async({page})=>{
 await open(page);await expect(page.locator('[data-role=te-screen]')).toBeVisible();
 await expect(page.locator('[data-expand],[aria-label*="Expand" i]')).toHaveCount(0);
});

test('CKP-STRIP-15 labels are rendered safely from the admitted bridge',async({page})=>{
 const data=visualFixture().data,payload='<img src=x onerror="window.g1Injected=true">';
 data.projection.rows[0].name.en=payload;
 await open(page,data);
 await expect(page.locator('[data-role=te-subscription]').first()).toHaveAccessibleName('1 · '+payload);
 await expect(page.locator('img[src=x]')).toHaveCount(0);
 expect(await page.evaluate(()=>window.g1Injected)).toBeUndefined();
});

// The reserve is checked against the TE row in te-carried-d667.

// D88 detach and put-back are native controls. The bridge gates remain covered by te-carried-look-bridge.

test('CKP-STRIP-01 the Deck close key sends one close action',async({page})=>{
 await open(page);await page.locator('[data-role=te-close]').click();
 await expect.poll(()=>page.evaluate(()=>window.__g1Messages.filter(m=>m.type==='action').map(m=>m.action))).toEqual(['close']);
});

test('CKP-ENG-04 All and vendor keys share scope',async({page})=>{
 await open(page);
 const all=page.locator('[data-role=te-all]'),vendor=page.locator('[data-role=te-subscription]').first();
 await expect(all).toHaveAttribute('aria-pressed','true');
 await vendor.click();await expect(vendor).toHaveAttribute('aria-pressed','true');
 await expect(all).toHaveAttribute('aria-pressed','false');
 await all.click();await expect(vendor).toHaveAttribute('aria-pressed','false');
});

// CKP-SHELL-22 network isolation is checked in te-g1-page.

test('CKP-ENG-03 unused subscription keys are disabled',async({page})=>{
 const data=visualFixture().data;data.projection.rows=data.projection.rows.slice(0,1);
 await open(page,data);
 await expect(page.locator('[data-role=te-subscription]:disabled')).toHaveCount(3);
});

test('CKP-MFD-02 page keys select and light the current page in both languages',async({page})=>{
 const {send,receive}=await open(page),buttons=page.locator('[data-role=te-page-key]');
 for(const labels of [['Quota','Usage','Where','Models'],['额度','用量','去向','模型']]){
  await expect(buttons).toHaveText(labels);
  for(const button of await buttons.all()){
   await button.click();
   await expect(button).toHaveAttribute('aria-pressed','true');
   await expect(page.locator('[data-role=te-page-key][aria-pressed=true]')).toHaveCount(1);
  }
  if(labels[0]==='Quota')expect(await receive(send('appearance',{...appearance,locale:'zh-CN'}))).toBe(true);
 }
});

test('CKP-ENG-05 the Deck subscription shortcuts select the corresponding keys',async({page})=>{
 await open(page);
 await page.keyboard.press('1');
 await expect(page.locator('[data-role=te-subscription]').first()).toHaveAttribute('aria-pressed','true');
 await page.keyboard.press('0');
 await expect(page.locator('[data-role=te-all]')).toHaveAttribute('aria-pressed','true');
});

test('CKP-STRIP-06 the alert key opens and dismisses the TE reminder list',async({page})=>{
 await open(page);
 const lamp=page.locator('[data-role=te-alert]'),list=page.locator('[data-role=te-reminder-list]');
 await lamp.click();await expect(list).toBeVisible();
 await page.keyboard.press('Escape');await expect(list).toBeHidden();
});

test('CKP-MOT-03 Reduce Motion keeps the subscription keys in place',async({page})=>{
 const {send,receive}=await open(page);
 const key=page.locator('[data-role=te-subscription]').first();
 await expect(key).toBeVisible();
 // The Deck scales in when it opens: a box read during that shows the opening, not the key's place.
 await page.locator('[data-role=te-deck]').evaluate(deck=>Promise.all(deck.getAnimations().map(animation=>animation.finished)));
 const before=await key.boundingBox();
 expect(await receive(send('appearance',{...appearance,reduceMotion:true}))).toBe(true);
 await expect.poll(()=>key.boundingBox()).toEqual(before);
});

test('CKP-STRIP-06 opening Alerts does not lose the selected subscription',async({page})=>{
 await open(page);
 const member=page.locator('[data-role=te-subscription]').nth(1);
 await member.click();
 await expect(member).toHaveAttribute('aria-pressed','true');
 await page.locator('[data-role=te-alert]').click();
 await expect(page.locator('[data-role=te-reminder-list]')).toBeVisible();
 await page.keyboard.press('Escape');
 await expect(member).toHaveAttribute('aria-pressed','true');
});
