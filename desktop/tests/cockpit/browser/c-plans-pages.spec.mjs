// SPDX-License-Identifier: MIT
// WP-13 (V1-FINAL 8.2-8.4, 14): the page keys, the Subscription page and the Models and Where pages, on the built page
// through its normal bridge. Synthetic data only.
import {mkdirSync} from 'node:fs';
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell,currentSample,excludePortholeFlicker} from '../fixture.mjs';
import {build13Profile,CODEX_REF} from '../build13-fixture.mjs';

test.beforeEach(async({page})=>excludePortholeFlicker(page));
// n subscriptions: the first n of the sample's four tool rows (each one a column of the quota table).
function dataFor(n){
 const data=currentSample();
 while(data.projection.rows.length<n){const row=structuredClone(data.projection.rows[0]);row.id='extra'+data.projection.rows.length;data.projection.rows.push(row);}
 data.projection.rows=data.projection.rows.slice(0,n);
 return data;
}
async function open(page,data,locale='en'){
 await page.addInitScript(()=>{window.webkit={messageHandlers:{cockpit:{postMessage(){}}}};});
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance:{...appearance,locale},shell,redBelow:25}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('display',{data}))).toBe(true);
 return {send,receive};
}

// D466: the fixed 日历 page key follows 去向.
test('CKP-MFD-63 the page keys read Overview, Plans, Models, Breakdown, Calendar in that order; the effort page has no key',async({page})=>{
 await open(page,dataFor(2));
 expect(await page.locator('.mfd-pk .pk').evaluateAll(k=>k.map(b=>b.dataset.mfd))).toEqual(['page:overview','page:sub','page:tune','page:where','page:calendar']);
 expect(await page.locator('.mfd-pk .pk').allTextContents()).toEqual(['Overview','Plans','Models','Breakdown','Calendar']);
 expect(await page.locator('.mfd-pk .pk').evaluateAll(k=>k.map(b=>b.getAttribute('aria-label')))).toEqual(['Overview','Plans','Models','Breakdown','Calendar']);
});

test('CKP-MFD-63 the Chinese page keys read 总览 订阅 模型 去向 日历',async({page})=>{
 await open(page,dataFor(2),'zh-CN');
 expect(await page.locator('.mfd-pk .pk').allTextContents()).toEqual(['总览','订阅','模型','去向','日历']);
});

for(const n of [1,2])test(`CKP-MFD-64 with ${n} subscription(s) the Subscription page opens the first one expanded`,async({page})=>{
 await open(page,dataFor(n));await page.locator('[data-mfd="page:sub"]').click();
 await expect(page.locator('.mfd-page .sp-now .sp-h')).toBeVisible();
 await expect(page.locator('.mfd-page .sa-list')).toHaveCount(0);
});

for(const n of [3,4])test(`CKP-MFD-64 with ${n} subscriptions it lists one row each, and a row expands that subscription`,async({page})=>{
 await open(page,dataFor(n));await page.locator('[data-mfd="page:sub"]').click();
 await expect(page.locator('.mfd-page .sa-list .sa')).toHaveCount(n);
 await expect(page.locator('.mfd-page .sp-now')).toHaveCount(0);
 await page.locator('.mfd-page .sa-list .sa').nth(1).click();
 await expect(page.locator('.mfd-page .sp-now .sp-h')).toBeVisible();
});

// A published-model profile with a local history: Sol used 900 output tokens, Terra 100, the others none.
const ranking=top=>({entities:top.length,totalObservedOutputTokens:top.reduce((n,e)=>n+e.observedOutputTokens,0),top});
const entity=(name,tokens)=>({name,observedOutputTokens:tokens,observedRequests:1,share:0});
const SUMS={inputTokens:null,outputTokens:1000,cacheReadTokens:null,cacheWriteTokens:null,cacheHitRatio:null,generationTps:null,observedRequests:1,eligibleRequests:1};
function withHistory(used=true,priced=false){
 const data=build13Profile(),at=n=>{const d=new Date(Date.now()-n*864e5);return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;};
 const top=used?[entity('gpt-6.1-sol',900),entity('gpt-6.1-terra',100)]:[],none={measure:'observed-output-tokens',attribution:'unattributed'};
 data.history={version:1,sources:['local-history'],coverage:'local-history',recordingSince:null,dailyFrom:at(3),subscriptions:[{subscriptionRef:CODEX_REF,sources:[{source:'codex',bindingBasis:'source-wide-current-binding',recent7d:SUMS,recent30d:SUMS}]}],daily:[],hourly:[],cycles:[],
  models:{...none,recent7d:ranking(top),recent30d:ranking(top)},tools:{...none,recent7d:ranking([]),recent30d:ranking([])},
  projects:{recent7d:used?[{ref:'p1',label:'modelPlans',model:'gpt-6.1-sol',effort:'high',observedOutputTokens:900,share:0.9},{ref:'p2',label:'site',model:'gpt-6.1-terra',effort:'medium',observedOutputTokens:100,share:0.1}]:[],recent30d:used?[{ref:'p1',label:'modelPlans',model:'gpt-6.1-sol',effort:'high',observedOutputTokens:900,share:0.9},{ref:'p2',label:'site',model:'gpt-6.1-terra',effort:'medium',observedOutputTokens:100,share:0.1}]:[]}};
 if(priced)data.history.cost={basis:'api-list-price',currency:'USD',pricesAsOf:'2026-11-04',daily:[{at:at(1),source:'codex',estimatedUsd:15,pricedTokens:1000,unpricedTokens:0}],hourly:[],
  models:{today:[],recent7d:[{model:'gpt-6.1-sol',source:'codex',estimatedUsd:12,pricedTokens:900,unpricedTokens:0},{model:'gpt-6.1-terra',source:'codex',estimatedUsd:3,pricedTokens:100,unpricedTokens:0}],recent30d:[]}};
 return data;
}

// WP-13 + WP-06 (#1050): the Models rows carry the producer's ≈cost; a model without a price keeps an empty cell.
test('CKP-MFD-65 the Models rows fill the ≈cost cell from the price data and the title carries the total',async({page})=>{
 await open(page,withHistory(true,true));await page.locator('[data-mfd="page:tune"]').click();
 const rows=page.locator('.mfd-page .md-list .md-row');
 // DESIGN.md: the per-row ≈cost moved into the row's tooltip and the title total.
 await expect(rows.nth(0)).toHaveAttribute('title',/≈\$12/);await expect(rows.nth(1)).toHaveAttribute('title',/≈\$3/);
 await expect(rows.last()).not.toHaveAttribute('title',/≈/);
 await expect(page.locator('.mfd-page .md-h > span:first-child')).toHaveText('7d · 2 in use · ≈$15');
});

test('CKP-MFD-65 without price data the Models cost cells and title stay free of ≈$',async({page})=>{
 await open(page,withHistory(true,false));await page.locator('[data-mfd="page:tune"]').click();
 expect((await page.locator('.mfd-page .md-row').evaluateAll(r=>r.map(x=>x.title)))).not.toContain('≈');
 await expect(page.locator('.mfd-page .md-h > span:first-child')).toHaveText('7d · 2 in use');
});

// macrevc-1058-10: ≈cost reads the price rows themselves, not only models the output-token ranking lists (input-only use).
test('CKP-MFD-65 a priced model with no output-token ranking shows its ≈cost, a known zero shows ≈$0, an unpriced model stays blank',async({page})=>{
 const data=withHistory(true,true);data.history.models.recent7d=ranking([entity('gpt-6.1-sol',900)]);
 data.history.cost.models.recent7d.push({model:'gpt-6-luna',source:'codex',estimatedUsd:0,pricedTokens:50,unpricedTokens:0});
 await open(page,data);await page.locator('[data-mfd="page:tune"]').click();
 const cell=id=>page.locator(`.mfd-page .md-row[data-model="${id}"]`);
 await expect(cell('gpt-6.1-terra')).toHaveAttribute('title',/≈\$3/);await expect(cell('gpt-6-luna')).toHaveAttribute('title',/≈\$0/);await expect(cell('gpt-6-astra')).not.toHaveAttribute('title',/≈/);
});

// b8-owner-21 (supersedes macrevc-1058-3): a subscription scope reads that subscription's own cost rows (rows of its sources), so the
// shares and ≈cost fill instead of staying blank while the lever cards show numbers.
test('CKP-MFD-65 under a selected subscription the Models shares and ≈cost come from that subscription\'s own sources',async({page})=>{
 const {send,receive}=await open(page,withHistory(true,true));await page.locator('[data-mfd="page:tune"]').click();
 expect(await receive(send('shell',{...shell,scope:CODEX_REF}))).toBe(true);
 await expect(page.locator('.mfd-page .md-row').first()).toBeVisible();
 await expect(page.locator('.mfd-page .md-row[data-model="gpt-6.1-sol"]')).toHaveAttribute('title',/≈\$12/);
 await expect(page.locator('.mfd-page .md-row[data-model="gpt-6.1-sol"] .md-s')).toHaveText(/\d+%/);
 await expect(page.locator('.mfd-page .md-h > span:first-child')).toContainText('≈$15');
});

// macrevc-1058-5: after opening a model from the HUD, a list pick selects the picked row.
test('CKP-MFD-65 a list pick after opening a model from the HUD selects the picked row',async({page})=>{
 await open(page,withHistory());await page.locator('.hud .hp').first().click();
 await page.locator('.mfd-page .md-seg [data-mfd="mview:list"]').click();
 const rows=page.locator('.mfd-page .md-row'),other=await rows.evaluateAll(r=>r.map(x=>x.dataset.model));
 const sel=await page.locator('.mfd-page .md-row.sel').getAttribute('data-model'),pick=other.find(id=>id!==sel);
 await page.locator(`.mfd-page .md-row[data-model="${pick}"]`).click();
 await expect(page.locator('.mfd-page .md-row.sel')).toHaveAttribute('data-model',pick);
});

// macrevc-1058-4: a model the history ranks as used stays listed even outside the ten-model field.
test('CKP-MFD-65 a used model outside the ten-model field is still listed and selectable',async({page})=>{
 const data=withHistory();
 for(let i=0;i<12;i++)data.details.publishedModels.push({...structuredClone(data.details.publishedModels[0]),id:'gpt-x'+i,name:'GPT X'+i});
 data.history.models.recent7d=ranking([entity('gpt-6.1-sol',900),entity('gpt-x11',50)]);
 await open(page,data);await page.locator('[data-mfd="page:tune"]').click();
 const row=page.locator('.mfd-page .md-row[data-model="gpt-x11"]');await expect(row).toBeVisible();await row.click();
 await expect(page.locator('.mfd-page .md-row.sel')).toHaveAttribute('data-model','gpt-x11');
 // macrevc-1058-11: the chart keeps that selected model.
 await page.locator('.mfd-page .md-seg [data-mfd="mview:chart"]').click();
 await expect(page.locator('.mfd-page .mfd-fill')).toHaveAttribute('data-models',/\bgpt-x11\b/);
});

// macrevc-1058-6: every project in the title is a row (the list scrolls).
test('CKP-MFD-67 ten projects give ten rows',async({page})=>{
 const data=withHistory();
 data.history.projects.recent7d=Array.from({length:10},(_,i)=>({ref:'p'+i,label:'proj'+i,model:'gpt-6.1-sol',effort:'high',observedOutputTokens:10,share:.1}));
 await open(page,data);await page.locator('[data-mfd="page:where"]').click();await page.locator('.ok[data-opt="where"] b[data-choice="proj"]').click();
 await expect(page.locator('.mfd-page .wd-h')).toHaveText('7d · 10 projects');await expect(page.locator('.mfd-page .wd')).toHaveCount(10);
});

// b8-owner-77: Today reads its own model use now (one share definition); with none recorded the list keeps the published order and the title counts its models.
test('CKP-MFD-65 the Models list with no use recorded for Today counts its models and leaves the shares empty',async({page})=>{
 const {send,receive}=await open(page,withHistory());await page.locator('[data-mfd="page:tune"]').click();
 expect(await receive(send('shell',{...shell,range:'today'}))).toBe(true);
 await expect(page.locator('.mfd-page .md-h > span:first-child')).toHaveText(`Today · ${await page.locator('.mfd-page .md-row').count()} models`);
 // DESIGN.md: the list stays (ability and cost need no history), the share cells read —.
 expect(await page.locator('.mfd-page .md-s').allTextContents()).toEqual(Array(await page.locator('.mfd-page .md-row').count()).fill('—'));
});

test('CKP-MFD-65 the Models page follows the header range: its title, rows and shares change with it',async({page})=>{
 const data=withHistory();data.history.models.recent30d=ranking([entity('gpt-6.1-terra',800),entity('gpt-6.1-sol',200)]);
 const {send,receive}=await open(page,data);await page.locator('[data-mfd="page:tune"]').click();
 const rows=page.locator('.mfd-page .md-list .md-row');
 await expect(page.locator('.mfd-page .md-h > span:first-child')).toHaveText('7d · 2 in use');
 expect(await rows.evaluateAll(r=>r.slice(0,2).map(x=>x.dataset.model))).toEqual(['gpt-6.1-sol','gpt-6.1-terra']);
 expect(await receive(send('shell',{...shell,range:'30d'}))).toBe(true);
 await expect(page.locator('.mfd-page .md-h > span:first-child')).toHaveText('30d · 2 in use');
 // C8 (owner 11-29): the row ORDER is the shared 7-day order whatever the range; the shares and the title follow the range.
 expect(await rows.evaluateAll(r=>r.slice(0,2).map(x=>x.dataset.model))).toEqual(['gpt-6.1-sol','gpt-6.1-terra']);
 await expect(rows.nth(0).locator('.md-s')).toHaveText('20%');await expect(rows.nth(1).locator('.md-s')).toHaveText('80%');
 // Today has no recorded model use in this fixture (b8-owner-77): the title counts the listed models.
 expect(await receive(send('shell',{...shell,range:'today'}))).toBe(true);
 await expect(page.locator('.mfd-page .md-h > span:first-child')).toHaveText(`Today · ${await rows.count()} models`);
});

test('CKP-MFD-65 the Models page lists models by usage with a share each, and a row selects the model',async({page})=>{
 await open(page,withHistory());await page.locator('[data-mfd="page:tune"]').click();
 const rows=page.locator('.mfd-page .md-list .md-row');
 expect(await rows.evaluateAll(r=>r.slice(0,2).map(x=>x.dataset.model))).toEqual(['gpt-6.1-sol','gpt-6.1-terra']);
 await expect(rows.nth(0).locator('.md-s')).toHaveText('90%');await expect(rows.nth(1).locator('.md-s')).toHaveText('10%');
 await expect(page.locator('.mfd-page .md-h > span:first-child')).toHaveText('7d · 2 in use');
 const last=rows.last();await expect(last).toHaveClass(/\bidle\b/);await expect(last.locator('.md-s')).toHaveText('—');
 await rows.nth(1).click();await expect(page.locator('.mfd-page .md-row.sel')).toHaveAttribute('data-model','gpt-6.1-terra');
});

test('CKP-MFD-65 without a usage record the Models list keeps the published order and leaves share empty',async({page})=>{
 await open(page,withHistory(false));await page.locator('[data-mfd="page:tune"]').click();
 await expect(page.locator('.mfd-page .md-row').first()).toBeVisible();
 expect(await page.locator('.mfd-page .md-s').allTextContents()).toEqual(Array(await page.locator('.mfd-page .md-row').count()).fill('—'));
 await expect(page.locator('.mfd-page .md-row.idle')).toHaveCount(0);
});

test('CKP-MFD-66 the Models chart key shows the frontier and names every plotted model without hover (G3-168)',async({page})=>{
 await open(page,withHistory());await page.locator('[data-mfd="page:tune"]').click();
 expect(await page.locator('.mfd-page .md-seg button').allTextContents()).toEqual(['List','Chart']);await expect(page.locator('.mfd-ok [data-opt="models"]')).toHaveCount(0);// D667: one 列表 | 图, in the page's title line
 await page.locator('.mfd-page .md-seg [data-mfd="mview:chart"]').click();
 await expect(page.locator('.mfd-page svg.fc')).toBeVisible();
 expect(await page.locator('.mfd-page svg.fc .fc-l').count()).toBe(await page.locator('.mfd-page svg.fc .fc-star').count());
});

// macrevb-1179-2: check the actual glyph bounds with the shipped fonts loaded.
for(const [kind,wide] of [
 ['full-width','Ｑｗｅｎ－Ｌｏｎｇ－Ｃｏｎｔｅｘｔ－Ｉｎｓｔｒｕｃｔ－Ｐｒｅｖｉｅｗ－２０２６－１１－２２'],
 ['uppercase','QWEN3-CODER-NEXT-INSTRUCT-REASONING-EXPERIMENTAL-PREVIEW-NOVEMBER-2026'],
]) test(`CKP-MFD-66 a ${kind} published model name is fitted inside the chart; title and tooltip keep the full name (G3-168)`,async({page})=>{
 const data=withHistory();
 data.details.publishedModels.push({...structuredClone(data.details.publishedModels[0]),id:'wide-x',name:wide});
 await open(page,data);await page.evaluate(()=>document.fonts.ready);await page.locator('[data-mfd="page:tune"]').click();
 await page.locator('.mfd-page .md-seg [data-mfd="mview:chart"]').click();
 const label=page.locator('.mfd-page svg.fc .fc-l',{has:page.locator('title',{hasText:wide})});
 await expect(label).toHaveCount(1);
 const fit=await page.locator('.mfd-page svg.fc').evaluate(svg=>{const vb=svg.viewBox.baseVal;return [...svg.querySelectorAll('.fc-l')].map(t=>{const b=t.getBBox();return b.x>=0&&b.x+b.width<=vb.width&&b.y>=0&&b.y+b.height<=vb.height;});});
 expect(fit.every(Boolean)).toBe(true);
 expect(await label.locator('title').textContent()).toBe(wide);
 expect(await page.locator('.mfd-page svg.fc .fc-inspect').evaluateAll(c=>c.map(x=>x.dataset.tip))).toContainEqual(expect.stringContaining(wide));
});

test('CKP-MFD-67 / D667 the Breakdown page has Projects | Sessions and no second range key; project rows carry their share as a bar',async({page})=>{
 await open(page,withHistory());await page.locator('[data-mfd="page:where"]').click();
 expect(await page.locator('.ok[data-opt="where"] b').allTextContents()).toEqual(['Projects','Sessions']);await page.locator('.ok[data-opt="where"] b[data-choice="proj"]').click();
 await expect(page.locator('.mfd-ok [data-opt="range"]')).toHaveCount(0);await expect(page.locator('.mfd-ok .ok:not(.off)')).toHaveCount(1);
 await expect(page.locator('.mfd-page .wd-h')).toHaveText('7d · 2 projects');
 expect(await page.locator('.mfd-page .wd').evaluateAll(r=>r.map(x=>x.dataset.p+'%'))).toEqual(['90%','10%']);
 await expect(page.locator('.mfd-page .wd .wd-s').first()).toHaveText('90%');
});

// b11-owner-15: the page first paints on Sessions (the Projects choice is one click away).
test('b11-owner-15 the Breakdown page first paints with Sessions on and Projects off',async({page})=>{
 await open(page,withHistory());await page.locator('[data-mfd="page:where"]').click();
 await expect(page.locator('.ok[data-opt="where"] b[data-choice="time"]')).toHaveClass(/\bon\b/);
 await expect(page.locator('.ok[data-opt="where"] b[data-choice="proj"]')).not.toHaveClass(/\bon\b/);
 await expect(page.locator('.mfd-page .wd-list')).toHaveCount(0);
});

test('CKP-MFD-67 the Sessions view titles its count; an empty period says so',async({page})=>{
 await open(page,withHistory(false));await page.locator('[data-mfd="page:where"]').click();
 // The default is Sessions; switch to Projects (empty here), then back.
 await expect(page.locator('.ok[data-opt="where"] b[data-choice="time"]')).toHaveClass(/\bon\b/);
 await page.locator('.ok[data-opt="where"] b[data-choice="proj"]').click();
 await expect(page.locator('.mfd-page .mp-empty')).toHaveText('No sessions in this period');
 await page.locator('.ok[data-opt="where"] b[data-choice="time"]').click();
 await expect(page.locator('.mfd-page .wd-h')).toHaveText('7d · 1 session');
});

test('unreadable: with no publication and no history the Models and Breakdown pages say the data is unavailable',async({page})=>{
 await open(page,dataFor(2));
 await page.locator('[data-mfd="page:tune"]').click();await expect(page.locator('.mfd-page .mp-empty')).toHaveText('No data');
 await page.locator('[data-mfd="page:where"]').click();await expect(page.locator('.mfd-page .mp-empty')).toHaveText('No data');
});

test('CKP-MFD-68 the Models and Breakdown lists scroll inside the page, so a short cockpit shows fewer rows',async({page})=>{
 await open(page,withHistory());
 await page.locator('[data-mfd="page:tune"]').click();
 expect(await page.locator('.mfd-page .md-list').evaluate(e=>getComputedStyle(e).overflowY)).toBe('auto');
 await page.locator('[data-mfd="page:where"]').click();await page.locator('.ok[data-opt="where"] b[data-choice="proj"]').click();
 expect(await page.locator('.mfd-page .wd-list').evaluate(e=>getComputedStyle(e).overflowY)).toBe('auto');
});

// b8-owner-21 / b8-owner-22 (D515): the Models page lists ability and cost bars on every row even without history; 列表 | 图 is a visible
// segmented control; the chart carries scale marks and one thin ladder per model. Screenshots go to the designer's exchange directory.
// Captures go to Playwright's per-test output; MODELPLAN_SHOT_DIR (a designer's exchange folder) additionally receives a copy when set.
const SHOTS=process.env.MODELPLAN_SHOT_DIR||null;
async function shot(loc,testInfo,name){await loc.screenshot({path:testInfo.outputPath(name)});if(SHOTS){mkdirSync(SHOTS,{recursive:true});await loc.screenshot({path:SHOTS+'/'+name});}}
for(const locale of ['zh-CN','en'])test('D515 Models page ('+locale+'): ability and cost bars on every row, segmented 列表 | 图, chart scale marks; screenshots',async({page},testInfo)=>{
 await open(page,withHistory(false,false),locale);await page.locator('[data-mfd="page:tune"]').click();
 const rows=page.locator('.mfd-page .md-list .md-row');await expect(rows.first()).toBeVisible();
 const n=await rows.count();expect(n).toBeGreaterThan(1);
 for(let i=0;i<n;i++){
  expect(await rows.nth(i).locator('.md-an').textContent()).toMatch(/^\d+\.\d$/);
  expect(await rows.nth(i).locator('.md-cn').textContent()).toMatch(/^\$\d/);
  expect(await rows.nth(i).locator('.md-ab b').evaluate(e=>getComputedStyle(e).getPropertyValue('--p'))).toMatch(/^\d+%$/);
  expect(await rows.nth(i).locator('.md-cb b').evaluate(e=>getComputedStyle(e).getPropertyValue('--p'))).toMatch(/^\d+%$/);
  expect(await rows.nth(i).locator('.chip').evaluate(e=>getComputedStyle(e).backgroundColor),'maker chip is coloured, not grey').not.toBe('rgb(135, 147, 158)');
 }
 const tag=locale==='zh-CN'?'zh':'en';
 await shot(page.locator('.mfd-page'),testInfo,'list-'+tag+'-v2.png');
 await page.locator('.mfd-page .md-seg [data-mfd="mview:chart"]').click();
 await expect(page.locator('.mfd-page svg.fc')).toBeVisible();
 expect(await page.locator('.mfd-page svg.fc .fc-tl').count(),'nice scale marks on both axes').toBeGreaterThanOrEqual(3);
 await expect(page.locator('.mfd-page svg.fc .fc-gr').first()).toBeAttached();
 await expect(page.locator('.mfd-page svg.fc .fc-cur')).toHaveCount(0);
 await expect(page.locator('.mfd-page .md-seg button.on')).toHaveAttribute('data-mfd','mview:chart');
 await shot(page.locator('.mfd-page'),testInfo,'chart-'+tag+'-v2.png');
 await shot(page.locator('body'),testInfo,'chart-full-'+tag+'-v2.png');
 // the choice stays when the page is left and opened again
 await page.locator('[data-mfd="page:overview"]').click();await page.locator('[data-mfd="page:tune"]').click();
 await expect(page.locator('.mfd-page svg.fc')).toBeVisible();
 await page.locator('.mfd-page .md-seg [data-mfd="mview:list"]').click();await expect(rows.first()).toBeVisible();
});

for(const locale of ['zh-CN','en'])test('D515 Models page ('+locale+') with usage: share and ≈cost on every priced row; screenshot',async({page},testInfo)=>{
 await open(page,withHistory(true,true),locale);await page.locator('[data-mfd="page:tune"]').click();
 const rows=page.locator('.mfd-page .md-list .md-row');await expect(rows.first()).toBeVisible();
 await expect(rows.first().locator('.md-s')).toHaveText(/\d+%/);await expect(rows.first()).toHaveAttribute('title',/≈\$/);
 await shot(page.locator('.mfd-page'),testInfo,'list-usage-'+(locale==='zh-CN'?'zh':'en')+'-v2.png');
});

// macrevb-1364-1: the chart keeps the measured container size through a reopen and a range change (it fell back to 260x180 and lost its scale row).
test('CKP-MFD-66 the Models chart keeps its measured size and scale row when reopened and when the range changes',async({page})=>{
 const {send,receive}=await open(page,withHistory(true,true));await page.locator('[data-mfd="page:tune"]').click();
 await page.locator('.mfd-page .md-seg [data-mfd="mview:chart"]').click();
 const check=async(what)=>{
  await expect(page.locator('.mfd-page svg.fc')).toBeVisible();
  const m=await page.evaluate(()=>{const a=document.querySelector('.mfd-page [data-fill="fc"]'),s=a.querySelector('svg.fc');return {aw:a.clientWidth,ah:a.clientHeight,sw:+s.getAttribute('width'),sh:+s.getAttribute('height'),ticks:[...s.querySelectorAll('.fc-tl')].map(x=>x.textContent)};});
  expect({w:m.sw,h:m.sh},what).toEqual({w:m.aw,h:m.ah});
  expect(m.ticks.some(x=>x.startsWith('$')),what+': cost ticks are drawn').toBe(true);
 };
 await check('first draw');
 await page.locator('[data-mfd="page:overview"]').click();await page.locator('[data-mfd="page:tune"]').click();await check('reopened');
 expect(await receive(send('shell',{...shell,range:'30d'}))).toBe(true);await check('range change');
 expect(await receive(send('display',{data:withHistory(true,true)}))).toBe(true);await check('data update');
});

// macrevb-1364-4: hovering a plotted point brightens its own ladder and keeps the point's inspect tooltip.
test('CKP-MFD-66 hovering an effort point highlights that model\'s ladder',async({page})=>{
 await open(page,withHistory(true,true));await page.locator('[data-mfd="page:tune"]').click();
 await page.locator('.mfd-page .md-seg [data-mfd="mview:chart"]').click();
 const point=page.locator('.mfd-page svg.fc .fc-inspect').first();await expect(point).toBeAttached();
 const box=await point.boundingBox();await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
 const hovered=await page.evaluate(()=>{const g=document.querySelector('.mfd-page svg.fc .fc-g:hover');return g?{model:g.dataset.model,width:getComputedStyle(g.querySelector('.fc-m')).strokeWidth}:null;});
 expect(hovered,'the point sits inside a hovered ladder group').not.toBeNull();expect(parseFloat(hovered.width)).toBeGreaterThan(1.2);
 expect(await point.getAttribute('data-tip')).toBeTruthy();
});

// macrevb-1364-2 (coordinator ruling, round 2): without a cost section a subscription scope has no attributable model use, so its shares read dashes.
test('CKP-MFD-65 under a subscription a history without a cost section shows dashes for the share, never device-wide use',async({page})=>{
 const {send,receive}=await open(page,withHistory(true,false));await page.locator('[data-mfd="page:tune"]').click();
 expect(await receive(send('shell',{...shell,scope:CODEX_REF}))).toBe(true);
 const rows=page.locator('.mfd-page .md-list .md-row');await expect(rows.first()).toBeVisible();
 expect(await page.locator('.mfd-page .md-s').allTextContents()).toEqual(Array(await rows.count()).fill('—'));
 expect(await rows.evaluateAll(r=>r.map(x=>x.title))).not.toContain('≈');
});
