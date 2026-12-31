// SPDX-License-Identifier: MIT
// D18 / D516: English TE Deck labels fit in both scopes. SET-9-40 also checks page keys padded by 40%.
// I18N_SHOTS=<dir> also writes a screenshot of each page for the owner. Synthetic data only.
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {mkdirSync} from 'node:fs';
import {appearance,commands,pageId,shell,sampleWithDetails} from '../fixture.mjs';
import {pseudoLong} from '../pseudo-long.mjs';

const shots=process.env.I18N_SHOTS;
async function open(page,{pseudo=false,locale='en'}={}) {
 if(pseudo)await page.route('**/src/strings/te/common.js',async route=>{
  const response=await route.fetch();
  const source=await response.text();
  // The module prints the fixed keys once, as it loads (#4268), so the longer names go in before that.
  const print='const fixedKeys = ';
  if(source.split(print).length!==2)throw new Error('pseudo-long: the fixed key print in strings/te/common.js changed');
  await route.fulfill({response,body:source.replace(print,'tePageNames.en = '+JSON.stringify(PAGES.map(pseudoLong))+'; teShellKeyWords.en.where = tePageNames.en[2];\n'+print)});
 });
 await page.addInitScript(()=>{window.webkit={messageHandlers:{cockpit:{postMessage(){}}}};});
 await page.clock.setFixedTime(new Date('2026-11-04T12:00:00Z'));
 await page.goto('/?skin=te&pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance:{...appearance,locale,reduceMotion:true},shell:{...shell,tier:'tall'},redBelow:25}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('display',{data:sampleWithDetails()}))).toBe(true);
 await expect(page.locator('[data-role=te-page-key]')).toHaveText(pseudo?PAGES.map(pseudoLong):PAGES);
}
const clipped=page=>page.locator('#cockpit').evaluate(root=>[...root.querySelectorAll('*')].filter(e=>!e.children.length&&e.textContent.trim()&&e.getClientRects().length&&(e.scrollWidth>e.clientWidth+1||e.scrollHeight>e.clientHeight+1)).map(e=>(e.className&&e.className.baseVal===undefined?e.className:e.tagName)+':'+e.textContent.trim()));
const PAGES=['Quota','Usage','Where','Models'];

test('English at 100 %: no label is clipped on any page, all subscriptions and one subscription',async({page})=>{
 await page.setViewportSize({width:636,height:890});
 await open(page);
 if(shots)mkdirSync(shots,{recursive:true});
 const bad=[];
 for(const scope of ['all','member']){
  await page.locator(scope==='member'?'[data-role=te-subscription]':'[data-role=te-all]').first().click();
  for(let i=0;i<PAGES.length;i++){
   await page.locator('[data-role=te-page-key]').nth(i).click();
   bad.push(...(await clipped(page)).map(x=>scope+':'+PAGES[i]+':'+x));
   if(shots)await page.locator('#cockpit').screenshot({path:`${shots}/cockpit-${PAGES[i]}-${scope}-en.png`});
  }
 }
 expect(bad).toEqual([]);
});

test('English 40 % longer: the TE page-key labels stay inside their boxes (SET-9-40)',async({page})=>{
 await page.setViewportSize({width:636,height:890});
 await open(page,{pseudo:true});
 const bad=[];
 for(const scope of ['all','member']){
  await page.locator(scope==='member'?'[data-role=te-subscription]':'[data-role=te-all]').first().click();
  for(let i=0;i<PAGES.length;i++){
   const keys=page.locator('[data-role=te-page-key]');
   await keys.nth(i).click();
   bad.push(...await keys.evaluateAll(list=>list.filter(e=>e.scrollWidth>e.clientWidth+1||e.scrollHeight>e.clientHeight+1).map(e=>e.textContent)));
  }
 }
 expect(bad).toEqual([]);
});
