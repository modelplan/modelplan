// SPDX-License-Identifier: MIT
// b7-owner-19: every scope key x every MFD page tab x every range key, clicked on one page load.
// Each click must make the tab active and leave the page with visible content (no blank page, no error).
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {walkScenarios,WALK_CLOCK} from '../walk-fixtures.mjs';
import {appearance,commands,pageId,shell,currentSample,excludePortholeFlicker} from '../fixture.mjs';

test.beforeEach(async({page})=>excludePortholeFlicker(page));
test.use({timezoneId:'UTC'});
// CI budget: by default the owner's scenario (one readable with reserve credits) is walked with every tab pair under 全部 at every
// range, and every other scenario checks each tab once per scope at 7天. COCKPIT_WALK_FULL=1 runs the full scope x tab x range matrix.
const FULL=process.env.COCKPIT_WALK_FULL==='1',OWNER='one-readable-with-reserve-credits';

// b7-owner-19 data shape: ONE readable subscription plus FIVE unreadable ones (not signed in / not recognised).
function oneReadableFiveUnreadable(){
 const base=walkScenarios(WALK_CLOCK).find(s=>s.name==='zcode-unreadable'),data=structuredClone(base.data);
 const unreadable=data.projection.rows.at(-1);unreadable.surfaces=['dock','menu','settings'];
 for(let i=1;i<5;i++){const row=structuredClone(unreadable);row.id='unread'+i;row.name={en:'Tool '+i,zh:'工具'+i};data.projection.rows.push(row);}
 return [{name:'one-readable-five-unreadable-seen',data,plugins:base.plugins,seen:[]},{name:'one-readable-five-unreadable-listed',data:structuredClone(data),plugins:base.plugins}];
}
// b7-owner-19 root cause: one readable Codex with a reserve balance (点数 1,865). Under 全部 the page auto-expands that
// single subscription and its reserve block got the list-only credits shape (no daily30), which threw mid-paint:
// the tab lit and the previous page stayed. Scoped to the subscription the credits are not set, so it worked there.
function oneWithReserveCredits(){
 const base=walkScenarios(WALK_CLOCK).find(s=>s.name==='one'),data=structuredClone(base.data);
 data.details.subscriptions[0].credits={balance:1865,observedAt:WALK_CLOCK};
 return [{name:'one-readable-with-reserve-credits',data,plugins:base.plugins}];
}
for(const scenario of [...walkScenarios(WALK_CLOCK).filter(s=>(s.data??s.afterLoading)&&s.name!=='empty'),...oneReadableFiveUnreadable(),...oneWithReserveCredits()])test(`b7-owner-19 scope x tab x range walk: ${scenario.name}`,async({page})=>{
 test.setTimeout(120000);
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.addInitScript(()=>{window.webkit={messageHandlers:{cockpit:{postMessage(){}}}};});
 await page.clock.setFixedTime(new Date(WALK_CLOCK));await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance:{...appearance,locale:'zh-CN'},shell,redBelow:25}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 if(scenario.seen)expect(await receive(send('seen',{ids:scenario.seen}))).toBe(true);
 expect(await receive(send('plugins',{plugins:scenario.plugins}))).toBe(true);
 expect(await receive(send('display',{data:scenario.data??scenario.afterLoading}))).toBe(true);
 const scopes=[...(await page.locator('.eng-krow [data-all]').count()?['all']:[]),...await page.locator('.eng-keys [data-role=scope-key][data-sub]').evaluateAll(k=>k.map(b=>b.dataset.sub))];
 const tabs=await page.locator('.mfd-pk .pk').evaluateAll(k=>k.map(b=>b.dataset.mfd));
 const ranges=await page.locator('[data-role=range-key][data-range-key]').evaluateAll(k=>k.map(b=>b.dataset.rangeKey));
 expect(tabs).toHaveLength(5);expect(ranges).toHaveLength(3);
 let pairCases=0,cases=0,prevTab=null,prevSig='';
 for(const scope of scopes){
  const key=scope==='all'?page.locator('.eng-krow [data-all]'):page.locator(`.eng-keys [data-role=scope-key][data-sub="${scope}"]`);
  await key.click();
  for(const range of FULL?ranges:['7d']){
   await page.locator(`[data-role=range-key][data-range-key="${range}"]`).click();
   for(const tab of tabs){
    const label=`scope ${scope} range ${range} tab ${tab}`;
    await page.locator(`.mfd-pk [data-role=page-key][data-mfd="${tab}"]`).click();
    const state=await page.evaluate(tab=>{
     const pk=document.querySelector(`.mfd-pk [data-role=page-key][data-mfd="${tab}"]`),page=document.querySelector('.mfd-page');
     const r=page?.getBoundingClientRect();
     return {active:pk.classList.contains('on')||pk.getAttribute('aria-pressed')==='true'||pk.getAttribute('aria-selected')==='true'||pk.getAttribute('aria-current')==='page',
      hasPage:!!page,cls:page?.className??'',sig:page?.innerText??'',w:r?.width??0,h:r?.height??0,text:(page?.innerText??'').trim().length,shown:page?[...page.querySelectorAll('*')].filter(e=>{const c=e.getBoundingClientRect();return c.width>0&&c.height>0&&c.left>=r.left-1&&c.top>=r.top-1&&c.right<=r.right+1&&c.bottom<=r.bottom+1&&(e.textContent??'').trim().length>0&&!e.closest('[hidden]');}).length:0,visible:page?getComputedStyle(page).visibility!=='hidden'&&getComputedStyle(page).display!=='none':false};
    },tab);
    const want='pg-'+tab.split(':')[1];
    expect(state.cls.split(' '),label+': the page is the '+tab+' page').toContain(want==='pg-sub'?'pg-sub':want);
    if(prevTab!==null&&prevTab!==tab&&range!=='today')expect(state.sig,label+': content differs from previous tab '+prevTab).not.toBe(prevSig);
    prevTab=tab;prevSig=state.sig;
    expect(state.hasPage,label+': a page is shown').toBe(true);
    expect(state.visible&&state.w>0&&state.h>0,label+': page has a box').toBe(true);
    expect(state.text,label+': page has visible text').toBeGreaterThan(0);
    expect(state.shown,label+': some content is drawn inside the page box').toBeGreaterThan(0);
    expect(state.active,label+': tab is active').toBe(true);
    cases++;
   }
  }
 }
 // Under 全部 every ordered pair of tabs: leaving any tab for any other must show the target's own page, never the previous one.
 if(FULL||scenario.name===OWNER){
 await page.locator('.eng-krow [data-all]').click();
 for(const range of ranges){
  await page.locator(`[data-role=range-key][data-range-key="${range}"]`).click();
  for(const from of tabs)for(const tab of tabs){
   if(from===tab)continue;
   await page.locator(`.mfd-pk [data-role=page-key][data-mfd="${from}"]`).click();
   const before=await page.evaluate(()=>document.querySelector('.mfd-page').className);
   await page.locator(`.mfd-pk [data-role=page-key][data-mfd="${tab}"]`).click();
   const after=await page.evaluate(()=>document.querySelector('.mfd-page').className);
   expect(before.split(' '),`all ${range} ${from}: page identity`).toContain('pg-'+from.split(':')[1]);
   expect(after.split(' '),`all ${range} ${from} -> ${tab}: the page switches`).toContain('pg-'+tab.split(':')[1]);
   pairCases++;
  }
 }
 }
 expect(cases).toBe(scopes.length*(FULL?ranges.length:1)*tabs.length);
 expect(errors).toEqual([]);
});
