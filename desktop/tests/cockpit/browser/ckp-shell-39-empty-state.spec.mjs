// SPDX-License-Identifier: MIT
// CKP-SHELL-39 / b8-owner-55 (D549) on the built page through its normal bridge: with no subscription read yet the quota
// table says so in two lines (naming a detected tool), the Overview carries the one connect key and every other page a
// text link. A real press posts the one typed bridge action, `openSettingsRow` with the target the host allowed.
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';

async function open(page,{locale='en',theme='night',empty=true,display=true}={}) {
 await page.addInitScript(()=>{window.sent=[];window.webkit={messageHandlers:{cockpit:{postMessage(raw){window.sent.push(JSON.parse(raw));}}}};});
 await page.clock.setFixedTime(new Date('2026-11-04T12:00:00Z'));
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const data=visualFixture().data;if(empty){data.projection.rows=[];data.subscriptions=[];data.details=null;}
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance:{...appearance,locale,theme},shell,redBelow:25}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 if(display)expect(await receive(send('display',{data}))).toBe(true);
 return {send,receive,data};
}
const posted=page=>page.evaluate(()=>window.sent.filter(m=>m.type==='action').map(m=>m.key===undefined?m.action:m.action+':'+m.key));
const COPY={
 en:{title:'No subscriptions yet',text:'Sign in to a coding tool and it appears here.',key:'Connect your first tool ›',codexKey:'Set up Codex ›'},
 'zh-CN':{title:'还没有订阅',text:'登录一个编程工具后会自动出现。',key:'连接第一个工具 ›',codexKey:'设置 Codex ›'},
};
const tools=[{id:'codex',name:'Codex',detected:true},{id:'claude',name:'Claude Code',detected:false},{id:'gemini',name:'Gemini CLI',detected:false}];

for(const locale of ['en','zh-CN']) for(const theme of ['night','day']) {
 test(`b8-owner-55 the empty quota table is two lines and no button; the Overview has one connect key (${locale}, ${theme})`,async({page})=>{
  await open(page,{locale,theme});
  await expect(page.locator('[data-role=quota-panel] .ec-empty-title')).toHaveText(COPY[locale].title);
  await expect(page.locator('[data-role=quota-panel] .ec-empty-sub')).toHaveText(COPY[locale].text);
  await expect(page.locator('[data-role=quota-panel] button'),'a text link, not a second key').toHaveCount(1);
  await expect(page.locator('[data-role=quota-panel] .ec-empty-link')).toHaveText(COPY[locale].key);
  await expect(page.locator('.mfd-page .fr-primary')).toHaveCount(1);
  await expect(page.locator('.mfd-page .fr-primary')).toHaveText(COPY[locale].key);
  await expect(page.locator('.mfd-page')).not.toContainText('modelplan doctor');
  const lamp=await page.locator('.s6-alert').getAttribute('aria-label');
  expect(lamp,'the lamp copy is not part of this change').toBe(locale==='en'?'Alert inactive':'告警未激活');
 });
}

test('b8-owner-55 a real press asks native for the supported list, a scripted click asks for nothing',async({page})=>{
 await open(page);
 const key=page.locator('.mfd-page .fr-primary');
 await key.evaluate(e=>e.click());
 expect(await posted(page),'a scripted click asks for nothing').toEqual([]);
 await key.click();
 expect(await posted(page)).toEqual(['openSettingsRow:supported']);
});

test('b8-owner-55 a detected tool is named: quota table, Overview key, other pages, and the details list with the doctor command',async({page})=>{
 const {send,receive}=await open(page,{locale:'zh-CN'});
 expect(await receive(send('detected',{tools}))).toBe(true);
 await expect(page.locator('[data-role=quota-panel] .ec-empty-title')).toHaveText('检测到 Codex，还没连接');
 await expect(page.locator('.mfd-page .fr-primary')).toHaveText(COPY['zh-CN'].codexKey);
 await page.locator('.mfd-page .fr-primary').click();
 expect((await posted(page)).at(-1)).toBe('openSettingsRow:codex');
 await page.locator('.mfd-page [data-fr-details]').click();
 await expect(page.locator('.mfd-page .fr-code')).toHaveText('modelplan doctor');
 await expect(page.locator('.mfd-page .fr-tool.on')).toContainText('Codex');
 await page.locator('[data-mfd="page:sub"]').click();
 await expect(page.locator('.mfd-page .fr-primary')).toHaveCount(0);
 await expect(page.locator('.mfd-page .fr-link')).toHaveText(COPY['zh-CN'].codexKey);
 await expect(page.locator('.mfd-page')).not.toContainText('modelplan doctor');
});

test('b8-owner-55 the guide follows a language change and goes away once a subscription is read',async({page})=>{
 const {send,receive}=await open(page);
 expect(await receive(send('appearance',{...appearance,locale:'zh-CN'}))).toBe(true);
 await expect(page.locator('[data-role=quota-panel] .ec-empty-title')).toHaveText(COPY['zh-CN'].title);
 const full=visualFixture().data;
 expect(await receive(send('display',{data:full}))).toBe(true);
 await expect(page.locator('.mfd-page .fr-guide')).toHaveCount(0);
 await expect(page.locator('[data-role=quota-panel] .ec-empty')).toHaveCount(0);
});

// macrevb-1463-1: with no reading path allowed the engine refuses the query, so no display ever comes. The host says so
// (`idle`) and the page shows the connect key instead of staying on "Reading".
test('b8-owner-55 zero allowed scopes: the page shows the connect guide with no display, and a display replaces it',async({page})=>{
 const {send,receive,data}=await open(page,{display:false});
 await expect(page.locator('.mfd-page .fr-primary')).toHaveCount(0);
 expect(await receive(send('detected',{tools:[tools[1],tools[2]],idle:true}))).toBe(true);
 await expect(page.locator('.mfd-page .fr-primary')).toHaveText(COPY.en.key);
 await expect(page.locator('[data-role=quota-panel] .ec-empty-link')).toHaveText(COPY.en.key);
 await page.locator('.mfd-page .fr-primary').click();
 expect((await posted(page)).at(-1)).toBe('openSettingsRow:supported');
 await page.locator('[data-mfd="page:sub"]').click();
 await expect(page.locator('.mfd-page .fr-link')).toHaveText(COPY.en.key);
 expect(await receive(send('detected',{tools:[tools[1],tools[2]]}))).toBe(true);
 await expect(page.locator('.mfd-page .fr-guide')).toHaveCount(0);
});

// macrevb-1463-2: six detected tools must not push the doctor line and Copy out of the pane.
test('b8-owner-55 six detected tools: the list scrolls and Copy stays inside the pane and can be pressed',async({page})=>{
 const {send,receive}=await open(page);
 const six=['codex','zai','claude','gemini','cursor','kiro'].map((id,i)=>({id,name:['Codex','ZCode','Claude Code','Gemini CLI','Cursor','Kiro'][i],detected:true}));
 expect(await receive(send('detected',{tools:six}))).toBe(true);
 await page.locator('.mfd-page [data-fr-details]').click();
 const copy=page.locator('.mfd-page .fr-copy');
 const [pane,box]=await Promise.all([page.locator('.mfd-page').boundingBox(),copy.boundingBox()]);
 expect(box.y+box.height,'Copy is inside the pane').toBeLessThanOrEqual(pane.y+pane.height);
 await copy.click({trial:true});
 await copy.click();
});
