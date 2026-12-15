// SPDX-License-Identifier: MIT
// Audit F (11-11, cockpit web page logic): the deck's held state across deliveries and bank pages, through the normal
// bridge with synthetic data. Pure-logic parts are in unit/cockpit-page-audit-f.test.mjs.
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell,excludePortholeFlicker} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';

test.beforeEach(async({page})=>excludePortholeFlicker(page));
// C8 (owner 11-29): the faders order by 7-day tokens, then ability, so each fixture model has its own ability (Low is 75 % of Med).
const model=(id,developerId,ability=40)=>({id,name:'Synthetic '+id,developerId,recommended:'medium',efforts:[{effort:'low',label:'Low',star:false,ability:ability*.75,cost:1,time:null},{effort:'medium',label:'Med',star:true,ability,cost:2,time:null}]});
const NOW=Date.now();
const session=(ref,source,model,effort,agoSec=0)=>({sessionRef:ref,source,subscriptionRef:null,model,effort,projectLabel:null,lastObservedAt:new Date(NOW-agoSec*1000).toISOString(),state:'running',rate:null});
// As c-fader-banks.spec.mjs: faders used, also-used, lineup-1, lineup-2, more-1, more-2, more-3 (banks 3, 3, 1).
function fixture(abilities={}){
 const data=visualFixture().data;
 const publication=[model('used','openai',abilities.used??50),model('lineup-1','openai',48),model('lineup-2','anthropic',abilities['lineup-2']??47)];
 data.details.publication={contractVersion:1,publicationId:'0123456789abcdef01234567',publishedAt:'2026-10-24T12:00:00Z',source:'client',truncated:true,models:publication};
 data.details.publishedModels=[...publication,model('more-1','openai',46),model('xai-1','xai'),model('more-2','openai',45),model('also-used','anthropic',49),model('more-3','openai',44)];
 data.details.sessions=[session('00000000000000a1','codex','used','medium',20),session('00000000000000a2','claude','also-used','medium',40)];
 return data;
}
async function open(page,data){
 await page.addInitScript(()=>{window.webkit={messageHandlers:{cockpit:{postMessage(){}}}};});
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance,shell,redBelow:25}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 const display=async data=>expect(await receive(send('display',{data}))).toBe(true);
 await display(data);return display;
}
const fader=(page,name)=>page.locator('.fd-ch:not(.empty)').filter({has:page.locator(`.fd-strip[aria-label^="Synthetic ${name}:"]`)});
const screen=page=>page.locator('[data-role=screen-page][data-page-id=compare]');

test('audit F 1 (CKP-FAD-09): an open trial stays on its model when a session update reorders the faders',async({page})=>{
 const display=await open(page,fixture());
 await fader(page,'lineup-1').locator('.fd-strip').click();
 await screen(page).locator('.cmp-lad [data-mfd="try:Low"]').click();
 await expect(page.locator('.mfd-title')).toHaveText('Effort · Synthetic lineup-1');
 // lineup-2 becomes the strongest model: it moves ahead of lineup-1 and takes lineup-1's old position.
 const data=fixture({'lineup-2':60});
 await display(data);
 await expect(page.locator('.mfd-title')).toHaveText('Effort · Synthetic lineup-1');
 await expect(page.locator('.fd-ch.trying')).toHaveCount(0); // lineup-1 is on bank 2 now; nothing on bank 1 is in a trial
 await expect(fader(page,'lineup-2')).not.toHaveClass(/\btrying\b/);
 await page.locator('[data-bank="1"]').click();
 await expect(fader(page,'lineup-1')).toHaveClass(/\btrying\b/);
});

test('audit F 2 (CKP-MFD-19): the comparison measures against the session effort reported now',async({page})=>{
 const display=await open(page,fixture());
 await fader(page,'used').locator('.fd-strip').click();
 const chart=screen(page).locator('.cmp-chart');
 const current=chart.locator('.pc-band-current'),bars=screen(page).locator('.er-cols');
 // the gauges carry one current number each (cost, ability) and no trial lane
 const nums=role=>bars.locator(`.ev[data-role="${role}"]`);
 await expect(current).toHaveAttribute('data-effort','Med');
 await expect(nums('current')).toHaveCount(2);
 const before=await nums('current').allTextContents();
 const data=fixture();data.details.sessions[0].effort='low';await display(data);
 await expect(current).toHaveAttribute('data-effort','Low');
 // the bars follow the newly reported effort (Low's shares, not Med's)
 await expect(nums('current')).toHaveCount(2);
 expect(await nums('current').allTextContents()).not.toEqual(before);
 // No new trial of the old effort appeared; the card opened from the LCD still tries nothing.
 await expect(chart.locator('.pc-band-trial')).toHaveCount(0);
 await expect(nums('trial')).toHaveCount(0);
// The session ends: current is unreported (unknown), the chart has no current column or line.
 const ended=fixture();ended.details.sessions=ended.details.sessions.slice(1);await display(ended);
 await expect(current).toHaveCount(0);
 await expect(chart.locator('.pc-cur-line')).toHaveCount(0);
 await expect(screen(page).locator('.er-now.ref')).toHaveCount(1);
 // b10-owner-166: the baseline stays as the gold ★ reference, no current column or line is drawn
 await expect(nums('current')).toHaveCount(2);await expect(bars.locator('.ev-cur.ref')).toHaveCount(2);
});

test('audit F 5 (CKP-MFD-22): the comparison website link names the published model',async({page})=>{
 await open(page,fixture());
 await fader(page,'used').locator('.fd-strip').click();
 await expect(screen(page).locator('.cmp-foot .cmp-links a').first()).toHaveAttribute('href',/\/effort\?model=used$/);
});

test('audit F 7 (CKP-FAD-17): an empty slot never keeps a trial\'s ghost cap',async({page})=>{
 await open(page,fixture());
 await fader(page,'also-used').locator('.fd-strip').click();
 await screen(page).locator('.cmp-lad [data-mfd="try:Low"]').click();
 const ghost=page.locator('.fd-ch[data-slot="1"] .fd-ghost');
 // the trial renders asynchronously on a loaded runner: wait for the ghost cap before switching banks
 await expect(ghost).toBeVisible();
 await expect(ghost).toHaveJSProperty('hidden',false);
 await page.keyboard.press('Shift+BracketRight');await expect(page.locator('.bank-lcd')).toHaveText('Bank 2/3');
 await page.keyboard.press('Shift+BracketRight');
 await expect(page.locator('.bank-lcd')).toHaveText('Bank 3/3');
 await expect(page.locator('.fd-ch[data-slot="1"]')).toHaveClass(/\bempty\b/);
 await expect(ghost).toHaveJSProperty('hidden',true);
 await page.keyboard.press('Escape');
 await expect(ghost).toHaveJSProperty('hidden',true);
});
