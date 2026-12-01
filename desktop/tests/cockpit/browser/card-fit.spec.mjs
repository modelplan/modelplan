// SPDX-License-Identifier: MIT
// Owner choice 11-29 (option B, v9 symbols): the small lever card fits its slot at 1x in zh and en in every state
// (idle, trial up, trial down, unreported current vs ★). Every line is measured against the card, and nothing is clipped.
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell,excludePortholeFlicker} from '../fixture.mjs';
import {build13Profile} from '../build13-fixture.mjs';

test.beforeEach(async({page})=>excludePortholeFlicker(page));
async function open(page,locale){
 await page.setViewportSize({width:636,height:890});
 await page.addInitScript(()=>{window.webkit={messageHandlers:{cockpit:{postMessage(){}}}};});
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance:{...appearance,locale},shell,redBelow:25}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('display',{data:build13Profile()}))).toBe(true);
}
// Every visible line of the card must sit inside the strip's padding box: no horizontal scroll, and the line's right edge within the card.
const fits=card=>card.evaluate(c=>{const box=c.getBoundingClientRect(),bad=[];
 for(const line of c.querySelectorAll('.st-name,.cd-big,.cd-use,.cd-eff,.cd-try,.cd-now,.cd-rb')){const r=line.getBoundingClientRect(),kids=[...line.querySelectorAll('*')].map(k=>k.getBoundingClientRect().right);
  const right=Math.max(r.right,...kids);
  if(line.scrollWidth>line.clientWidth+.5||right>box.right-1+.01||r.left<box.left||r.bottom>box.bottom+.01||r.top<box.top)bad.push([line.className,line.textContent.trim(),line.scrollWidth,line.clientWidth,+(right-box.right).toFixed(1)]);}
 return bad;});
for(const locale of ['en','zh-CN'])
test(`the small card fits its slot in every state (${locale}, 1x)`,async({page})=>{
 await open(page,locale);
 const card=name=>page.locator('.fd-ch:not(.empty)').filter({hasText:name}).first();
 let c=card('Sol');expect(await fits(c.locator('.fd-strip'))).toEqual([]);

 await c.locator('.fd-strip').click();
 for(const e of ['Low','XHigh','Max']){
  await page.locator(`.cmp-lad [data-mfd="try:${e}"]`).click();
  await expect(c.locator('.cd-rb')).toHaveCount(2); // one value per line
  expect(await fits(c.locator('.fd-strip')),`Sol trial ${e}`).toEqual([]);
 }
 // an unreported current effort: "vs ★Med" in gold, then the readout
 await page.locator('[data-bank="1"]').click();c=card('Astra');
 await c.locator('.fd-strip').click();await page.locator('.cmp-lad [data-mfd="try:High"]').click();
 await expect(c.locator('.cd-now .cd-rec')).toHaveCount(1);
 expect(await fits(c.locator('.fd-strip')),'Astra trial High').toEqual([]);
 expect(await c.locator('.cd-try').evaluate(e=>[getComputedStyle(e).fontSize,getComputedStyle(e).letterSpacing])).toEqual(['11px','-0.55px']);
});

// Owner report 11-29: on the effort big screen in English the bar label "Ability" ran into the bar. A label's text box must stay clear of its bar track.
for(const locale of ['en','zh-CN'])
test(`the bar labels do not touch the bar tracks on the effort page (${locale})`,async({page})=>{
 await open(page,locale);
 await page.locator('.fd-ch:not(.empty)').filter({hasText:'Sol'}).first().locator('.fd-strip').click();
 await expect(page.locator('.mfd-page.pg-compare')).toBeVisible();
 const gaps=await page.locator('svg.cmp-bars').evaluate(svg=>[...svg.querySelectorAll('.pc-bar')].map(g=>{const l=g.querySelector('.pc-label').getBBox(),t=g.querySelector('.pc-track').getBBox();return {label:g.querySelector('.pc-label').textContent,gap:+(t.x-(l.x+l.width)).toFixed(2)};}));
 for(const g of gaps)expect(g.gap,`${g.label}: space between the label and the track`).toBeGreaterThanOrEqual(8); // zh keeps 10 px; the old English column left 4 px with the test fonts and none with a wider system font
});
