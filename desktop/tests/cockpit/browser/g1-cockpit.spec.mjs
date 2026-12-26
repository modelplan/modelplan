// SPDX-License-Identifier: MIT
// G1 web checks use the built page and synthetic data through its normal bridge.
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';
import {usePerPage} from '../pseudo-long.mjs';

async function open(page,data=visualFixture().data,range=null) {
 await usePerPage(page,6);// these journeys predate the per-language page capacity (D474 §3.1: en 5); master-band.spec covers it
 await page.addInitScript(()=>{window.__g1Messages=[];window.webkit={messageHandlers:{cockpit:{postMessage(raw){window.__g1Messages.push(JSON.parse(raw));}}}};});
 await page.clock.setFixedTime(new Date('2026-11-04T12:00:00Z'));
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance,shell:range?{...shell,range}:shell,redBelow:25}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('display',{data}))).toBe(true);
 return {send,receive,data};
}

test('CKP-ENG-02 one or two subscriptions keep three engine columns',async({page})=>{
 const data=visualFixture().data;data.projection.rows=data.projection.rows.slice(0,1);
 // A row the widget hides (signed out: menu and settings only, no dock surface) gets no tab and no column either.
 const hidden=structuredClone(data.projection.rows[0]);hidden.id='synthetic-signed-out';hidden.name={en:'Signed out',zh:'未登录'};hidden.surfaces=['menu','settings'];hidden.accounts[0].subscriptionRef=null;hidden.accounts[0].accountLocator=null;hidden.accounts[0].valueState='none';data.projection.rows.push(hidden);
 const {send,receive}=await open(page,data);
 for(const count of [1,2]){
  if(count===2){const row=structuredClone(data.projection.rows[0]);row.id='synthetic-second';row.accounts[0].subscriptionRef=null;row.accounts[0].accountLocator=null;data.projection.rows.push(row);expect(await receive(send('display',{data}))).toBe(true);}
  await expect(page.locator('.eng-keys')).toHaveAttribute('data-slots','3');
  await expect(page.locator('.eng-keys [data-role=scope-key][data-sub]')).toHaveCount(count);
  await expect(page.locator('.eng-keys .ek-bay')).toHaveCount(3-count);
  // Build 14c (G3-77): the empty slots are unnamed add-subscription bays, never the hidden tool.
  for(const bay of await page.locator('.eng-keys .ek-bay').all())await expect(bay).toHaveAttribute('data-add-subscription','');
  await expect(page.locator('[data-role=quota-panel]')).not.toContainText('Signed out');
 }
});

test('CKP-ENG-14 / D667 the thresholds no longer colour a cell: 51, 50, 26 and 25 are calm without a forecast, zero is grey',async({page})=>{
 const data=visualFixture().data,extra=structuredClone(data.projection.rows[0]);extra.id='synthetic-fifth';extra.accounts[0].subscriptionRef=null;extra.accounts[0].accountLocator=null;data.projection.rows.push(extra);
 for(const [i,row] of data.projection.rows.entries())for(const window of row.accounts[0].windows)window.remainingPercent=[51,50,26,25,0][i];
 await open(page,data);
 const cells=page.locator('[data-role=subscription-column][data-col] [data-role=quota-cell][data-row="first"]');await expect(cells).toHaveCount(5);
 // D667 (supersedes D539 for cells): red only for a run-out before the reset; used up is grey; no threshold amber.
 for(const [i,kind] of ['ok','ok','ok','ok','grey'].entries())await expect(cells.nth(i)).toHaveClass(new RegExp('\\blv-'+kind+'\\b'));
 await page.getByRole('button',{name:'Plans',exact:true}).click();const values=page.locator('.sa-list .sa .v');
 for(const [i,kind] of ['ok','ok','ok','ok','grey'].entries())await expect(values.nth(i)).toHaveClass(new RegExp('\\blv-'+kind+'\\b'));
});

test('CKP-STRIP-04 ALERT stays English while its accessible label localizes',async({page})=>{
 const {send,receive}=await open(page);const lamp=page.locator('[data-role=alert-control]');
 await expect(lamp).toContainText('ALERT');await expect(lamp).toHaveAttribute('aria-label','Alert inactive');
 expect((await lamp.boundingBox()).height).toBeCloseTo((await page.locator('[data-settings]').boundingBox()).height,0);
 expect(await receive(send('appearance',{...appearance,locale:'zh-CN'}))).toBe(true);
 await expect(lamp).toContainText('ALERT');await expect(lamp).toHaveAttribute('aria-label','告警未激活');
});

test('CKP-STRIP-07 Option opens and dismisses the help map without a help key',async({page})=>{
 const {send,receive}=await open(page);const map=page.locator('#help-map'),detach=page.locator('[data-detach]');
 await expect(page.locator('[data-help],button[aria-label="Help"]')).toHaveCount(0);const before=await detach.boundingBox();
 await page.keyboard.down('Alt');await expect(map).toBeVisible();await expect(map.locator('[data-target="[data-detach]"]')).toContainText('Float as window');
 const otherLabels=()=>map.locator('.an:not([data-target="[data-detach]"])').evaluateAll(nodes=>nodes.map(n=>({target:n.dataset.target,x:n.getBoundingClientRect().x,y:n.getBoundingClientRect().y})));
 const labelsBefore=await otherLabels();expect(await detach.boundingBox()).toEqual(before);await page.keyboard.up('Alt');await expect(map).toBeHidden();
 expect(await receive(send('shell',{...shell,attached:false}))).toBe(true);
 await page.keyboard.down('Alt');await expect(map.locator('[data-target="[data-detach]"]')).toContainText('Attach to menu bar');expect(await otherLabels()).toEqual(labelsBefore);await page.keyboard.up('Alt');await expect(map).toBeHidden();
});

test('G3-55 right-click on the cockpit raises no browser context menu',async({page})=>{
 await open(page);
 for(const selector of ['.ck-head','.ck-port','body']){
  const prevented=await page.locator(selector).first().evaluate(el=>{const e=new MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2});el.dispatchEvent(e);return e.defaultPrevented;});
  expect(prevented,selector).toBe(true);
 }
});

// D667: the strip now has a line per running session (two in this fixture), not five fixed lines; the title keeps its D444 wording.
test('CKP-STRIP-08 record strip has five lines open and closed; the retired compact tier is refused (D444)',async({page})=>{
 // D667: the strip is as tall as what runs (the fixture runs two sessions), not five fixed lines.
 const {send,receive}=await open(page);await expect(page.locator('[data-role=session-timeline] .tl')).toHaveCount(2);
 expect(await receive(send('shell',{...shell,tier:'tall',profile:'closed'}))).toBe(true);await expect(page.locator('[data-role=session-timeline] .tl')).toHaveCount(2);
 expect(await receive(send('shell',{...shell,tier:'compact'}))).toBe(false);await expect(page.locator('[data-role=session-timeline] .tl')).toHaveCount(2);
 await expect(page.locator('#cockpit')).toHaveAttribute('data-layout','890');await expect(page.locator('html')).toHaveAttribute('data-profile','full');
});

test('CKP-STRIP-11 v1 session lines expose text without state-square or done indicators',async({page})=>{
 await open(page);const row=page.locator('[data-role=session-timeline] .t-observed').first();
 await expect(row.locator('.t-tool')).toHaveText('Codex');await expect(row.locator('.t-proj')).toHaveText('modelPlans');
 await expect(row.locator('.t-live')).toHaveText('●');await expect(row.locator('.session-state,.done,.error,[data-session-state]')).toHaveCount(0);
});

test('CKP-ENG-07 a monthly-only quota stays in Other and distinguishes unknown from absent',async({page})=>{
 const data=visualFixture().data;data.projection.rows=data.projection.rows.slice(0,1);
 const account=data.projection.rows[0].accounts[0],monthly={...structuredClone(account.windows[0]),id:'monthly:2592000:main:main',role:'monthly',durationSeconds:2592000,limitKey:'main',poolKey:'main',remainingPercent:42,label:{en:'Monthly',zh:'每月'}};
 account.windows=[monthly];const {send,receive}=await open(page,data);const col=page.locator('[data-role=subscription-column][data-col]').first();
 await expect(col.locator('[data-role=quota-cell][data-row="first"]')).toBeEmpty();await expect(col.locator('[data-role=quota-cell][data-row="second"]')).toBeEmpty();
 await expect(col.locator('[data-role=quota-cell][data-row="other"] .qvalue')).toHaveText('42');await expect(col.locator('[data-role=quota-cell][data-row="other"]')).toHaveAttribute('data-kind','extra');await expect(col.locator('[data-role=quota-cell][data-row="other"]')).toHaveAttribute('data-tag',/mo/i);
 monthly.remainingPercent=null;expect(await receive(send('display',{data}))).toBe(true);
 await expect(col.locator('[data-role=quota-cell][data-row="other"] .qvalue')).toHaveText('--');await expect(col.locator('[data-role=quota-cell][data-row="first"]')).toBeEmpty();
});

test('CKP-ENG-08 Today uses today output and today average, with unknown left blank',async({page})=>{
 const data=visualFixture().data;const detail=data.details.subscriptions[0];detail.today[0].observedOutputTokens=12000;detail.today[0].generationTps=42;
 const {send,receive}=await open(page,data,'today');const row=page.locator('[data-role=subscription-column][data-col]').first().locator('.qrow-t');
 await expect(row.locator('.qtokens')).toHaveText('12k');await expect(row.locator('.qaverage')).toContainText('42');
 detail.today=[];expect(await receive(send('display',{data}))).toBe(true);
 await expect(row.locator('.qtokens')).toHaveCount(0);await expect(row.locator('.qaverage')).toHaveCount(0);
});

test('CKP-ENG-06 named general windows and the tightest Other quota stay separate',async({page})=>{
 const data=visualFixture().data;data.projection.rows=data.projection.rows.slice(0,1);const account=data.projection.rows[0].accounts[0];
 const first={...structuredClone(account.windows[0]),remainingPercent:75},week={...structuredClone(account.windows[1]),remainingPercent:65};
 const restricted={...structuredClone(first),id:'session:18000:code_review:code_review',limitKey:'code_review',poolKey:'code_review',remainingPercent:30,modelScope:{models:['opus']}};
 const monthly={...structuredClone(first),id:'monthly:2592000:main:main',role:'monthly',durationSeconds:2592000,remainingPercent:20};
 account.windows=[restricted,week,monthly,first];
 await open(page,data);const col=page.locator('[data-role=subscription-column][data-col]').first();
 await expect(col.locator('[data-role=quota-cell][data-row="first"] .qvalue')).toHaveText('75');
 await expect(col.locator('[data-role=quota-cell][data-row="second"] .qvalue')).toHaveText('65');
 await expect(col.locator('[data-role=quota-cell][data-row="other"] .qvalue')).toHaveText('20');
 await expect(col.locator('[data-role=quota-cell][data-row="other"]')).toHaveAttribute('data-more','1');
 const other=col.locator('[data-role=quota-cell][data-row="other"]'),label=other.locator('.qtxt.ql1');
 await expect(label).toBeVisible();await expect(label).toHaveText('5h +1');// C33 (D474): the cell names the window; the hover adds the period
 await expect(other).toHaveAccessibleName(/5h · 5h quota · 30% left[\s\S]*5h · monthly quota · 20% left/);
 await expect(col.locator('[data-role=quota-cell][data-row="other"]')).toHaveAttribute('data-kind','extra');
 await expect(col.locator('[data-role=quota-cell][data-row="other"]')).toHaveAttribute('data-tag',/mo/i);
});

test('CKP-ENG-12 quota bars have ten segments and only known remaining time has dots',async({page})=>{
 const data=visualFixture().data;data.projection.rows=data.projection.rows.slice(0,1);const window=data.projection.rows[0].accounts[0].windows[0];window.resetsAt='2026-11-04T12:00:01Z';
 const {send,receive}=await open(page,data);const cell=page.locator('[data-role=subscription-column][data-col]').first().locator('[data-role=quota-cell][data-row="first"]');
 await expect(cell.locator('.qbar i')).toHaveCount(10);await expect(cell.locator('.qtime i')).toHaveCount(10);expect(await cell.locator('.qtime i.on').count()).toBeGreaterThanOrEqual(1);
 expect((await cell.locator('.qbar').boundingBox()).width).toBeGreaterThan((await cell.boundingBox()).width-10-16);// the strip's 16 pt text margin is the cell's right edge (D474 §6.1)
 // D535: one current-position dot (the last lit one) and a hover line with elapsed, used and pace.
 await expect(cell.locator('.qtime i.cur')).toHaveCount(1);expect(await cell.locator('.qtime i').evaluateAll(els=>els.findIndex(e=>e.classList.contains('cur'))+1)).toBe(await cell.locator('.qtime i.on').count());
 expect(await cell.getAttribute('data-hc-facts')).toMatch(/(时间已过|Time elapsed) \d+%/);
 window.resetsAt=null;expect(await receive(send('display',{data}))).toBe(true);await expect(cell.locator('.qtime')).toHaveCount(0);
 window.resetsAt='2026-11-04T13:00:00Z';window.role='other';window.durationSeconds=null;window.id='other:unknown:main:main';expect(await receive(send('display',{data}))).toBe(true);
 await expect(page.locator('[data-role=subscription-column][data-col]').first().locator('[data-role=quota-cell][data-row="other"] .qtime')).toHaveCount(0);
});

test('CKP-MFD-01 the public screen stays beside the faders with no expand key',async({page})=>{
 await open(page);const mfd=page.locator('[data-role=screen]'),faders=page.locator('.dk-fad');await expect(mfd).toBeVisible();await expect(faders).toBeVisible();
 const a=await mfd.boundingBox(),b=await faders.boundingBox();expect(a.width).toBeGreaterThan(b.width);expect(a.x).toBeGreaterThanOrEqual(b.x+b.width);
 await expect(page.locator('[data-expand],[aria-label*="Expand" i]')).toHaveCount(0);
});

test('CKP-STRIP-15 v1 session text is rendered safely from the admitted bridge',async({page})=>{
 const data=visualFixture().data,payload='<img src=x onerror="window.g1Injected=true">';Object.assign(data.details.sessions[0],{source:payload,model:payload,effort:payload,projectLabel:payload});await open(page,data);
 const row=page.locator('[data-role=session-timeline] .t-observed').first();for(const selector of ['.t-tool','.t-model','.t-eff','.t-proj'])await expect(row.locator(selector)).toHaveText(payload);
 await expect(row.locator('img,svg,script')).toHaveCount(0);expect(await page.evaluate(()=>window.g1Injected)).toBeUndefined();
});

test('CKP-ENG-09 reserve uses reported reset counts and credits, not a public confirmation',async({page})=>{
 const data=visualFixture().data;data.projection.rows=data.projection.rows.slice(0,1);const detail=data.details.subscriptions[0];detail.resetCounts=[];detail.credits=null;
 data.details.resetEvents=[{version:1,id:'synthetic-reset',provider:'openai',rowId:'codex',status:'confirmed',publishedAt:'2026-11-04T11:00:00Z',expiresAt:'2026-11-05T12:00:00Z',source:{kind:'publication',publicationId:'0123456789abcdef01234567'}}];
 const {send,receive}=await open(page,data);const col=page.locator('[data-role=subscription-column][data-col]').first();
 await expect(col.locator('.qrv-c,.qrv-p')).toHaveCount(0);
 detail.resetCounts=[{kind:'tokens',count:2,expiresAt:'2026-11-10T12:00:00Z'}];detail.credits={balance:19613.957,observedAt:'2026-11-04T12:00:00Z'};
 expect(await receive(send('display',{data}))).toBe(true);await expect(col.locator('.qrv-c')).toContainText('2');await expect(col.locator('.qrv-p')).toHaveText('Credits 19,614');// CKP-ENG-52 names it
 // CKP-ENG-52: the reserve names its credits and leaves out a zero.
 for(const [value,expected] of [[0.2,'Credits <1'],[0,null]]){detail.credits.balance=value;expect(await receive(send('display',{data}))).toBe(true);if(expected===null)await expect(col.locator('.qrv-p')).toHaveCount(0);else await expect(col.locator('.qrv-p')).toHaveText(expected);}
});

test('D88 attached shows the detach key and detached shows put back in the same strip slot',async({page})=>{
 const {send,receive}=await open(page);const key=page.locator('.ck-head [data-detach]');
 const slots=async()=>Promise.all(['[data-settings]','[data-detach]','[data-close]'].map(s=>page.locator('.ck-head '+s).boundingBox()));
 await expect(key).toBeVisible();await expect(key).toHaveAttribute('aria-label','Float as window');await expect(key).toHaveAttribute('aria-pressed','false');
 const attached=await slots();expect(attached[1].x).toBeGreaterThan(attached[0].x);expect(attached[2].x-attached[1].x).toBeCloseTo(attached[1].x-attached[0].x,0);
 await key.click();expect(await page.evaluate(()=>window.__g1Messages.filter(m=>m.type==='action').at(-1)?.action)).toBe('detach');
 expect(await receive(send('shell',{...shell,attached:false}))).toBe(true);
 await expect(key).toBeVisible();await expect(key).toHaveAttribute('aria-label','Attach to menu bar');await expect(key).toHaveAttribute('aria-pressed','true');
 expect((await slots()).map(r=>r.x)).toEqual(attached.map(r=>r.x));
 await key.click();expect(await page.evaluate(()=>window.__g1Messages.filter(m=>m.type==='action').at(-1)?.action)).toBe('putBack');
 expect(await receive(send('shell',{...shell,attached:true}))).toBe(true);await expect(key).toHaveAttribute('aria-label','Float as window');
 expect(await receive(send('appearance',{...appearance,locale:'zh-CN'}))).toBe(true);await expect(key).toHaveAttribute('aria-label','独立窗口');
});

test('CKP-SHELL-03 gear, detach and close share a strip key geometry and order',async({page})=>{
 await open(page);const controls=await Promise.all(['[data-settings]','[data-detach]','[data-close]'].map(s=>page.locator(s).boundingBox()));
 expect(controls.every(Boolean)).toBe(true);expect(controls[0].x).toBeLessThan(controls[1].x);expect(controls[1].x).toBeLessThan(controls[2].x);
 for(const r of controls.slice(1)){expect(r.width).toBeCloseTo(controls[0].width,0);expect(r.height).toBeCloseTo(controls[0].height,0);}
});

test('CKP-STRIP-01 cockpit strip exposes one ordered row of its required controls',async({page})=>{
 await open(page);const selectors=['.ck-brand','[data-caution]','[data-shutter]','[data-range]','[data-settings]','[data-detach]','[data-close]'];const rects=[];
 for(const selector of selectors){const element=page.locator('.ck-head '+selector);await expect(element).toBeVisible();rects.push(await element.boundingBox());}
 for(let i=1;i<rects.length;i++)expect(rects[i].x).toBeGreaterThan(rects[i-1].x);
 expect(Math.max(...rects.map(r=>r.y))-Math.min(...rects.map(r=>r.y))).toBeLessThan(26);
 const header=await page.locator('.ck-head').boundingBox();expect(rects[2].x+rects[2].width/2).toBeCloseTo(header.x+header.width/2,0); // WP-10: ALERT sits left of the centred porthole switch
 await expect(page.locator('.ck-head .wordmark')).toHaveText('ModelPlan');
 await expect(page.locator('.ck-head [data-help],.ck-head button[aria-label="Help"]')).toHaveCount(0);
});

test('CKP-ENG-04 All and vendor keys share scope and the neutral underline geometry',async({page})=>{
 await open(page);const all=page.locator('.ek-all'),vendor=page.locator('.eng-keys [data-role=scope-key][data-sub]').first();
 await expect(all).toHaveAttribute('aria-pressed','true');await expect(vendor).toHaveAttribute('aria-pressed','false');
 const underline=all.locator('.bl'),vendorLine=vendor.locator('.bl');const active=await underline.evaluate(e=>({opacity:Number(getComputedStyle(e).opacity),color:getComputedStyle(e).backgroundColor,height:e.getBoundingClientRect().height}));
 const rgb=active.color.match(/\d+/g).slice(0,3).map(Number);expect(Math.max(...rgb)-Math.min(...rgb)).toBeLessThan(30);
 expect(active.height).toBeCloseTo((await vendorLine.boundingBox()).height,0);
 await page.getByRole('button',{name:'Plans',exact:true}).click();await vendor.click();
 await expect(all).toHaveAttribute('aria-pressed','false');await expect(vendor).toHaveAttribute('aria-pressed','true');await expect(page.locator('.sp-h')).toBeVisible();
 expect(Number(await underline.evaluate(e=>getComputedStyle(e).opacity))).toBeLessThan(active.opacity);
 await all.click();await expect(all).toHaveAttribute('aria-pressed','true');await expect(page.locator('.sa-list')).toBeVisible();
});


test('CKP-MFD-10 subscription header and quota windows use delivered reading and relative reset',async({page})=>{
 const data=visualFixture().data;data.projection.rows=data.projection.rows.slice(0,1);data.projection.rows[0].vendorKey=null;const account=data.projection.rows[0].accounts[0];account.observedAt='2026-11-04T11:55:00Z';account.windows[0].resetsAt='2026-11-04T13:00:00Z';
 await open(page,data);await page.getByRole('button',{name:'Plans',exact:true}).click();await page.locator('.eng-keys [data-role=scope-key][data-sub]').first().click();
 // #2987: a row without a vendor key is named by its tool ID, so a declared tool keeps its mark here as on the engine keys.
 await expect(page.locator('.sp-h .mg')).toHaveCount(1);await expect(page.locator('.sp-h b')).toHaveText(data.projection.rows[0].name.en);await expect(page.locator('.sp-sub .pl')).toContainText(account.plan.name.en);
 await expect(page.locator('.sp-sub .src')).toContainText('5');await expect(page.locator('.sp-sub .src')).toHaveAttribute('title','modelplan CLI');
 const w=page.locator('.sp-w').filter({hasText:'75%'}).first();await expect(w.locator('.v')).toHaveText('75%');await expect(w.locator('.sg i')).toHaveCount(10);await expect(w.locator('em.rst')).toContainText('1h');await expect(w).not.toContainText('2026');await expect(w.locator('.td i')).toHaveCount(10);
});

test('CKP-MFD-10 a subscription of a tool the provider table does not declare has no mark in its header',async({page})=>{
 const data=visualFixture().data;data.projection.rows=data.projection.rows.slice(0,1);const row=data.projection.rows[0];row.vendorKey=null;row.id='synthetic-tool';
 await open(page,data);await page.getByRole('button',{name:'Plans',exact:true}).click();await page.locator('.eng-keys [data-role=scope-key][data-sub]').first().click();
 await expect(page.locator('.sp-h b')).toHaveText(row.name.en);await expect(page.locator('.sp-h .mg')).toHaveCount(0);
});

test('CKP-MFD-03 / D667 screen option keys remain in one row with choices and active indicator (blank caps are not drawn)',async({page})=>{
 await open(page);const keys=page.locator('.mfd-ok > button');await expect(keys).toHaveCount(2);await expect(page.locator('.mfd-ok > .ok.off')).toBeHidden();const boxes=await Promise.all((await keys.all()).map(x=>x.boundingBox()));expect(Math.max(...boxes.map(x=>x.y))-Math.min(...boxes.map(x=>x.y))).toBeLessThan(2);
 const buttons=page.locator('.mfd-ok button');expect(await buttons.count()).toBeGreaterThan(0);
 for(const button of await buttons.all()){expect(await button.locator('[data-choice]').count()).toBeGreaterThanOrEqual(2);await expect(button.locator('[data-choice].on')).toHaveCount(1);const led=await button.locator('[data-choice].on').evaluate(e=>{const s=getComputedStyle(e,'::after');return {content:s.content,height:parseFloat(s.height)};});expect(led.content).not.toBe('none');expect(led.height).toBeGreaterThan(0);await expect(button).not.toContainText('◂');}
 const first=buttons.first(),other=first.locator('[data-choice]:not(.on)').first(),value=await other.getAttribute('data-choice');await other.click();await expect(page.locator('.mfd-ok button').first().locator('[data-choice].on')).toHaveAttribute('data-choice',value);
});

test('CKP-SHELL-22 missing bridge data stays empty and the page makes no external requests',async({page})=>{
 const requests=[];page.on('request',r=>requests.push(r.url()));const data=visualFixture().data;data.projection.rows=[];data.subscriptions=[];data.details=null;
 const {send,receive}=await open(page,data);await expect(page.locator('.eng-keys [data-role=scope-key][data-sub]')).toHaveCount(0);await expect(page.locator('[data-role=session-timeline] .t-observed')).toHaveCount(0);await expect(page.locator('.qvalue')).toHaveCount(0);
 const supplied=visualFixture().data;expect(await receive(send('display',{data:supplied}))).toBe(true);await expect(page.locator('.eng-keys [data-role=scope-key][data-sub]')).toHaveCount(supplied.projection.rows.length);
 const origin=new URL(page.url()).origin;expect(requests.every(url=>new URL(url).origin===origin)).toBe(true);
});

test('Cockpit members (14c): sessions stay on the tape while no subscription has a widget reading yet',async({page})=>{
 // Post-merge sample 11-11 (#847 finding 1): every tool row is menu/settings only (no quota reading yet) while the
 // producer already delivers running sessions; the engine is empty, the sessions are not.
 const data=visualFixture().data;for(const row of data.projection.rows)row.surfaces=['menu','settings'];
 await open(page,data);
 await expect(page.locator('.eng-keys [data-role=scope-key][data-sub]')).toHaveCount(0);await expect(page.locator('[data-role=quota-panel] .ec-empty')).toHaveCount(1);
 // D667: the running ones are rows; the last-seen one waits for the quiet line.
 await expect(page.locator('[data-role=session-timeline] .t-observed')).toHaveCount(data.details.sessions.filter(s=>s.state==='running').length);
});

test('CKP-ENG-10 quota numerals and bars use the LCD font and status inks',async({page})=>{
 const data=visualFixture().data;data.projection.rows=data.projection.rows.slice(0,3);for(const [i,row] of data.projection.rows.entries())row.accounts[0].windows[0].remainingPercent=[75,60,20][i];await open(page,data);
 const cells=page.locator('[data-role=subscription-column][data-col] [data-role=quota-cell][data-row="first"]');await expect(cells).toHaveCount(3);const ink=[];
 for(const cell of await cells.all())ink.push(await cell.evaluate(e=>({font:getComputedStyle(e.querySelector('.qnum')).fontFamily,number:getComputedStyle(e.querySelector('.qnum')).color,bar:getComputedStyle(e.querySelector('.qbar i.on')).backgroundColor})));
 for(const x of ink)expect(x.font).toContain('JetBrains Mono');const rgb=ink[0].number.match(/\d+/g).slice(0,3).map(Number);expect(Math.max(...rgb)-Math.min(...rgb)).toBeLessThan(30);
 // D667: with no run-out estimate 60 % and 20 % are both calm (white number, ok bar); red needs a run-out before the reset.
 expect(ink[1].number).toBe(ink[0].number);expect(ink[1].bar).toBe(ink[0].bar);expect(ink[2].number).toBe(ink[0].number);expect(ink[2].bar).toBe(ink[0].bar);
});

test('CKP-STRIP-05 / D667 alert lamp selects the clear and amber art through bridge updates, never the red art',async({page})=>{
 const data=visualFixture().data;data.projection.rows=data.projection.rows.slice(0,1);data.details=null;for(const w of data.projection.rows[0].accounts[0].windows)w.remainingPercent=75;
 const {send,receive}=await open(page,data),lamp=page.locator('[data-role=alert-control]');await expect(lamp).not.toHaveClass(/\blit\b/);await expect.poll(()=>lamp.evaluate(e=>getComputedStyle(e,'::after').backgroundImage)).toContain('lamp-off-body');
 // D539: above the warning line (50 % by default) without a forecast is not a caution; at or below it the lamp is amber.
 data.projection.rows[0].accounts[0].windows[0].remainingPercent=60;expect(await receive(send('display',{data}))).toBe(true);await expect(lamp).not.toHaveClass(/\b(lit|amber|red)\b/);
 data.projection.rows[0].accounts[0].windows[0].remainingPercent=35;expect(await receive(send('display',{data}))).toBe(true);await expect(lamp).toHaveClass(/\bamber\b/);
 data.projection.rows[0].accounts[0].windows[0].remainingPercent=20;expect(await receive(send('display',{data}))).toBe(true);await expect(lamp).toHaveClass(/\bamber\b/);await expect(lamp).not.toHaveClass(/\bred\b/);
 await expect.poll(()=>lamp.evaluate(e=>getComputedStyle(e,'::after').backgroundImage)).toContain('lamp-amber-body');await expect.poll(()=>lamp.evaluate(e=>getComputedStyle(e,'::before').backgroundImage)).toContain('lamp-amber-glow');
 // D667: every unread caution is the amber lamp with its count; a cleared one (51) leaves it dark.
 for(const [value,kind] of [[25,'amber'],[26,'amber'],[51,null],[0,'amber']]){data.projection.rows[0].accounts[0].windows[0].remainingPercent=value;expect(await receive(send('display',{data}))).toBe(true);if(kind)await expect(lamp).toHaveClass(new RegExp('\\b'+kind+'\\b'));else await expect(lamp).not.toHaveClass(/\blit\b/);}
 // A stale (retained) reading never lights the lamp; it is listed as a blue line.
 data.projection.rows[0].accounts[0].valueState='retained';data.projection.rows[0].accounts[0].observedAt='2026-11-04T10:00:00Z';expect(await receive(send('display',{data}))).toBe(true);await expect(lamp).not.toHaveClass(/\blit\b/);
 await expect(page.locator('.pg-overview .mfd-alerts li.al-grey')).toContainText('Reading is old · last 2h00 ago');await expect(page.locator('.pg-overview .mfd-alerts li.al-red')).toHaveCount(0);
});

test('CKP-ENG-11 / D667 an alert washes no column, draws no warning marks, and missing cells stay blank',async({page})=>{
 const data=visualFixture().data;data.projection.rows=data.projection.rows.slice(0,1);data.details=null;const account=data.projection.rows[0].accounts[0];account.windows=[account.windows[0]];account.windows[0].remainingPercent=10;
 await open(page,data);const col=page.locator('[data-role=subscription-column][data-col]').first(),table=page.locator('.eng-cols');await expect(col).not.toHaveClass(/\btint-/);await expect(col.locator('[data-role=quota-cell][data-row="second"]')).toBeEmpty();
 await expect(table.locator('svg,img,canvas,[class*="hatch"],.warning-icon')).toHaveCount(0);expect(await table.innerText()).not.toMatch(/[▲!]/);
});

test('CKP-ENG-03 paged subscriptions keep empty bays blank (the last page offers one add slot) and signal an off-page caution',async({page})=>{
 const data=visualFixture().data;data.details=null;for(const row of data.projection.rows)for(const w of row.accounts[0].windows)w.remainingPercent=75;
 for(let i=data.projection.rows.length;i<7;i++){const row=structuredClone(data.projection.rows[0]),ref=(i+1).toString(16).padStart(16,'0');row.id='synthetic-'+i;row.name={en:'Synthetic '+i,zh:'模拟 '+i};row.accounts[0].subscriptionRef=ref;row.accounts[0].accountLocator=ref;for(const w of row.accounts[0].windows)w.remainingPercent=i===6?20:75;data.projection.rows.push(row);data.subscriptions.push({subscriptionRef:ref,accounts:[{tool:row.id,account:structuredClone(row.accounts[0])}]});}
 await open(page,data);await expect(page.locator('.eng-keys [data-role=scope-key][data-sub]')).toHaveCount(6);await expect(page.locator(".eng-pk[data-role=subscription-page-key][data-bpage=\"1\"]")).toHaveClass(/\balert\b/);
 await page.locator('[data-role=subscription-page-key][data-bpage="1"]').click();await expect(page.locator('.eng-keys [data-role=scope-key][data-sub]')).toHaveCount(1);await expect(page.locator('.eng-keys .ek-bay')).toHaveCount(5);const bays=page.locator('.eng-cols .ec-bay');await expect(bays).toHaveCount(5);await expect(bays.locator('.qvalue,.qbar,.qtime')).toHaveCount(0);await expect(page.locator('.eng-cols .ec-add')).toHaveCount(1);/* D612: the last page offers the one add slot */for(const [i,bay] of (await bays.all()).entries())if(i>0)expect((await bay.innerText()).trim()).toBe('');
});

test('CKP-ENTRY-03 opens on usage with no comparison when publication is absent',async({page})=>{
 const {send,receive}=await open(page);await expect(page.getByRole('button',{name:'Overview',exact:true})).toHaveAttribute('aria-pressed','true');await expect(page.locator('.pg-overview')).toBeVisible();await expect(page.locator('.mfd-compare,[data-comparison]')).toHaveCount(0);await expect(page.locator('.fd-strip:not(:disabled)')).toHaveCount(0);
 await page.getByRole('button',{name:'Plans',exact:true}).click();await expect(page.locator('.pg-sub')).toBeVisible();expect(await receive(send('clear',{generation:'42',viewRevision:'4'}))).toBe(true);await expect(page.locator('.mfd-compare,[data-comparison]')).toHaveCount(0);
});

// D466: 日历 is the fixed 5th page key.
test('CKP-MFD-02 five page keys select and light the current page in both languages',async({page})=>{
 const {send,receive}=await open(page);const buttons=page.locator('.mfd-pk .pk');await expect(buttons).toHaveCount(5);
 for(const labels of [['Overview','Plans','Models','Breakdown','Calendar'],['总览','订阅','模型','去向','日历']]){
  for(const [i,label] of labels.entries()){const key=buttons.nth(i);await expect(key).toHaveAttribute('aria-label',label);await key.click();await expect(key).toHaveAttribute('aria-pressed','true');await expect(key).toHaveClass(/\bon\b/);await expect(buttons.locator('.pk-led')).toHaveCount(5);const activeColor=await key.locator('.pk-led').evaluate(e=>getComputedStyle(e).backgroundColor);for(let j=0;j<5;j++)if(i!==j){await expect(buttons.nth(j)).toHaveAttribute('aria-pressed','false');expect(await buttons.nth(j).locator('.pk-led').evaluate(e=>getComputedStyle(e).backgroundColor)).not.toBe(activeColor);}}
  if(labels[0]==='Overview')expect(await receive(send('appearance',{...appearance,locale:'zh-CN'}))).toBe(true);
 }
});

test('CKP-MFD-04 the built page keys follow one read-only internal page registry',async({page})=>{
 await open(page);const inspection=await page.evaluate(async()=>{const m=await import('/src/skins/rocket/prototype-deck.js');return {ids:m.cockpitPageIds,frozen:Object.isFrozen(m.cockpitPageIds)};});expect(inspection.frozen).toBe(true);const registry=inspection.ids;const keys=await page.locator('.mfd-pk .pk').evaluateAll(nodes=>nodes.map(n=>n.dataset.mfd));expect(keys).toEqual(registry.map(id=>'page:'+id));expect(registry).toEqual(['overview','sub','tune','where','calendar']);// D466: 日历 is the fixed 5th page
});

test('CKP-MOT-05 day appearance lightens cockpit metal while LCDs remain dark',async({page})=>{
 const {send,receive}=await open(page),read=()=>page.evaluate(()=>{const get=q=>{const s=getComputedStyle(document.querySelector(q));return s.backgroundImage==='none'?s.backgroundColor:s.backgroundImage;};/* D667: keys and screens may be one flat colour */return {hull:get('.ck-shell'),key:get('.ek-all'),engine:get('.eng-lcd'),screen:get('.mfd-screen')};});const night=await read();expect(await receive(send('appearance',{...appearance,theme:'day'}))).toBe(true);const day=await read();await expect(page.locator('.ck-port')).toBeVisible();await expect(page.locator('.dk-fad')).toBeVisible();
 const components=s=>[...s.matchAll(/rgb\((\d+),\s*(\d+),\s*(\d+)\)/g)].map(m=>m.slice(1).map(Number));const luminance=s=>components(s).flat().reduce((a,b)=>a+b,0)/Math.max(1,components(s).flat().length);// The plain plate (CKP-SHELL-25) eases its metal over 0.4 s, so wait for the settled day metal.
 await expect.poll(async()=>luminance((await read()).hull)).toBeGreaterThan(luminance(night.hull));expect(luminance(day.key)).toBeGreaterThan(luminance(night.key));for(const lcd of [day.engine,day.screen]){expect(components(lcd).length).toBeGreaterThan(0);expect(Math.max(...components(lcd).flat())).toBeLessThan(32);}
});

test('CKP-ENG-01 five and six subscription columns show names in user order',async({page})=>{
 const data=visualFixture().data;for(let i=data.projection.rows.length;i<6;i++){const row=structuredClone(data.projection.rows[0]),ref=(i+1).toString(16).padStart(16,'0');row.id='synthetic-'+i;row.name={en:'Synthetic '+i,zh:'模拟 '+i};row.accounts[0].subscriptionRef=ref;row.accounts[0].accountLocator=ref;data.projection.rows.push(row);data.subscriptions.push({subscriptionRef:ref,accounts:[{tool:row.id,account:structuredClone(row.accounts[0])}]});}
 for(const row of data.projection.rows)row.vendorKey='openai';const sixth=data.projection.rows.pop();const {send,receive}=await open(page,data);
 for(const count of [5,6]){if(count===6){data.projection.rows.push(sixth);expect(await receive(send('display',{data}))).toBe(true);}const keys=page.locator('.eng-keys [data-role=scope-key][data-sub]');await expect(keys).toHaveCount(count);await expect(keys.locator('img.lamp')).toHaveCount(count);await expect(keys.locator('.ek-name')).toHaveText(data.projection.rows.map(r=>r.name.en));for(const name of await keys.locator('.ek-name').all())await expect(name).toBeVisible();}
 const seventh=structuredClone(data.projection.rows[0]);seventh.id='synthetic-seventh';seventh.name={en:'Seventh',zh:'第七'};seventh.accounts[0].subscriptionRef='0000000000000007';seventh.accounts[0].accountLocator='0000000000000007';data.projection.rows.push(seventh);data.subscriptions.push({subscriptionRef:seventh.accounts[0].subscriptionRef,accounts:[{tool:seventh.id,account:structuredClone(seventh.accounts[0])}]});expect(await receive(send('display',{data}))).toBe(true);await expect(page.locator('.eng-keys [data-role=scope-key][data-sub]')).toHaveCount(6);await page.locator('[data-role=subscription-page-key][data-bpage="1"]').click();await expect(page.locator('.eng-keys [data-role=scope-key][data-sub] .ek-name')).toHaveText(['Seventh']);
});

test('CKP-ENG-05 / D667 ⌥ shortcuts appear in tooltip, accessible name and Option help; the keys carry no visible corner digit',async({page})=>{
 const {send,receive}=await open(page);const all=page.locator('.ek-all'),keys=page.locator('.eng-keys [data-role=scope-key][data-sub]');
 for(const [key,n] of [[all,0],...[...(await keys.all())].map((e,i)=>[e,i+1])]){
  if(n){await expect(key.locator('.ki')).toHaveText(String(n));await expect(key.locator('.ki')).toBeHidden();}else await expect(key.locator('.ki')).toHaveCount(0);await expect(key).toHaveAttribute(n?'data-hc-facts':'title',new RegExp(`⌥${n}\\b`));await expect(key).toHaveAccessibleName(new RegExp(`⌥${n}\\b`));if(n)await expect(key.locator('.ek-name')).not.toHaveAttribute('title',/.+/);
  await key.focus();await expect(key).toBeFocused();
 }
 await page.keyboard.press('Alt+1');await expect(keys.first()).toHaveAttribute('aria-pressed','true');await page.keyboard.press('Alt+0');await expect(all).toHaveAttribute('aria-pressed','true');
 expect(await receive(send('visibility',{visible:true,occluded:false,key:false}))).toBe(true);const before=await page.evaluate(()=>window.__g1Messages.length);await page.keyboard.press('Alt+1');expect(await page.evaluate(()=>window.__g1Messages.length)).toBe(before);await expect(all).toHaveAttribute('aria-pressed','true');expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 await page.keyboard.down('Alt');await expect(page.locator('#help-map')).toContainText('0');await expect(page.locator('#help-map')).toContainText('⌥1–⌥9');await page.keyboard.up('Alt');
 expect(await receive(send('appearance',{...appearance,locale:'zh-CN'}))).toBe(true);for(const [key,n] of [[all,0],...[...(await keys.all())].map((e,i)=>[e,i+1])]){await expect(key).toHaveAccessibleName(new RegExp(`快捷键 ⌥${n}`));await expect(key).toHaveAttribute(n?'data-hc-facts':'title',new RegExp(`快捷键 ⌥${n}`));if(n){await expect(key.locator('.ki')).toHaveText(String(n));await expect(key.locator('.ki')).toBeHidden();}else await expect(key.locator('.ki')).toHaveCount(0);}
});

test('CKP-MFD-06 / D667 Overview shows delivered today total; threshold notices are on the lamp, list-only lines stay',async({page})=>{
 const data=visualFixture().data;data.projection.rows=data.projection.rows.slice(0,1);data.details.subscriptions=data.details.subscriptions.slice(0,1);const row=data.projection.rows[0],account=row.accounts[0],detail=data.details.subscriptions[0];detail.today[0].observedOutputTokens=12000;
 data.details.alerts=[{severity:'warning',source:row.id,subscriptionRef:account.subscriptionRef,windowId:account.windows[1].id,remainingPercent:35},{severity:'critical',source:row.id,subscriptionRef:account.subscriptionRef,windowId:account.windows[0].id,remainingPercent:20}];account.windows[0].remainingPercent=20;account.windows[0].resetsAt='2026-11-04T15:30:00Z';account.windows[1].remainingPercent=60;data.details.resetEvents=[{version:1,id:'synthetic-reset',provider:'openai',rowId:row.id,status:'confirmed',publishedAt:'2026-11-04T11:00:00Z',expiresAt:'2026-11-05T12:00:00Z',source:{kind:'publication',publicationId:'0123456789abcdef01234567'}}];const {send,receive}=await open(page,data);
 await expect(page.locator('.pg-overview .mfd-alerts')).toBeVisible();await expect(page.locator('.pg-overview .mfd-alerts li.al-red')).toHaveCount(0);await expect(page.locator('.pg-overview .mfd-alerts')).not.toContainText('5h 20% · resets in 3h30');await expect(page.locator('.pg-overview .mfd-alerts li').first()).toHaveClass(/\bal-blue\b/);await expect(page.locator('.pg-overview .mfd-alerts li.al-amber')).toHaveCount(0);await expect(page.locator('.pg-overview .mfd-alerts')).toContainText('official reset · confirmed');await expect(page.locator('.pg-overview .ov-total')).toHaveText('12k');
 const positions=await page.locator('.pg-overview').evaluate(e=>[...e.children].map(n=>n.className));expect(positions.indexOf('mfd-alerts')).toBeLessThan(positions.indexOf('ov-top'));
 const second=visualFixture().data;data.projection.rows.push(second.projection.rows[1]);data.details.subscriptions.push({...second.details.subscriptions[1],today:[]});expect(await receive(send('display',{data}))).toBe(true);await expect(page.locator('.pg-overview .ov-total')).toHaveCount(0);await page.locator('.eng-keys [data-role=scope-key][data-sub]').first().click();await expect(page.locator('.pg-overview .ov-total')).toHaveText('12k');
 detail.today=[];expect(await receive(send('display',{data}))).toBe(true);await expect(page.locator('.pg-overview .ov-total')).toHaveCount(0);
});

test('CKP-MFD-11 reported reset count shows compact expiries and all expiries on hover',async({page})=>{
 const data=visualFixture().data;data.projection.rows=data.projection.rows.slice(0,1);const detail=data.details.subscriptions[0];detail.resetCards={state:'complete',count:5,truncated:false,sources:[],items:Array.from({length:5},(_,i)=>({id:(i+1).toString(16).padStart(64,'0'),expiresAt:`2026-11-${String(6+i).padStart(2,'0')}T12:00:00Z`}))};
 const {send,receive}=await open(page,data);await page.getByRole('button',{name:'Plans',exact:true}).click();await page.locator('.eng-keys [data-role=scope-key][data-sub]').first().click();const cards=page.locator('.pg-sub .pill.rc');await expect(cards).toContainText('5 banked');await expect(cards.locator('em')).toContainText('expire');const title=await cards.getAttribute('data-tip');expect(title.split('\n')).toHaveLength(5);detail.resetCards.count=null;detail.resetCards.items=[];expect(await receive(send('display',{data}))).toBe(true);await expect(cards).toContainText('banked --');delete detail.resetCards;expect(await receive(send('display',{data}))).toBe(true);await expect(cards).toHaveCount(0);
});

test('CKP-MFD-12 scoped subscription shows reported credits and reading age without a fabricated history',async({page})=>{
 const data=visualFixture().data;data.projection.rows=data.projection.rows.slice(0,1);data.details.subscriptions[0].credits={balance:19613.957,observedAt:'2026-11-04T11:55:00Z'};
 const {send,receive}=await open(page,data);await page.getByRole('button',{name:'Plans',exact:true}).click();await page.locator('.eng-keys [data-role=scope-key][data-sub]').first().click();
 const credits=page.locator('.sp-rs .pill.cr');await expect(credits.locator('.cr-bal')).toHaveText('19,614');await expect(credits).toContainText('Credits');await expect(page.locator('.cr-30')).toHaveCount(0);
 for(const [balance,expected] of [[0.2,'<1'],[0,'0']]){data.details.subscriptions[0].credits.balance=balance;expect(await receive(send('display',{data}))).toBe(true);await expect(credits.locator('.cr-bal')).toHaveText(expected);}
 expect(await receive(send('appearance',{...appearance,locale:'zh-CN'}))).toBe(true);await expect(credits).toHaveAttribute('data-tip','5m 前读取');
});

test('CKP-STRIP-06 a new caution blinks three times, then stays lit; a new condition retriggers',async({page})=>{
 const data=visualFixture().data;data.details=null;data.projection.rows=data.projection.rows.slice(0,1);const windows=data.projection.rows[0].accounts[0].windows;for(const w of windows)w.remainingPercent=75;
 const {send,receive}=await open(page,data),lamp=page.locator('[data-role=alert-control]');await expect(lamp).not.toHaveClass(/\bflash\b/);
 windows[0].remainingPercent=60;expect(await receive(send('display',{data}))).toBe(true);await expect(lamp).not.toHaveClass(/\b(flash|lit)\b/);
 windows[0].remainingPercent=20;expect(await receive(send('display',{data}))).toBe(true);await expect(lamp).toHaveClass(/\bflash\b/);await expect(lamp).toHaveClass(/\bamber\b/);// D667: never red
 const animation=await lamp.evaluate(e=>{const s=getComputedStyle(e);window.__g1CautionAnimation=e.getAnimations()[0];return {name:s.animationName,duration:s.animationDuration,count:s.animationIterationCount};});expect(animation.name).not.toBe('none');expect(animation.duration).toBe('1s');expect(animation.count).toBe('3');
 // The same condition keeps its blink; a second red window is a new condition and blinks again.
 windows[0].remainingPercent=18;expect(await receive(send('display',{data}))).toBe(true);expect(await lamp.evaluate(e=>e.getAnimations().includes(window.__g1CautionAnimation))).toBe(true);
 windows[1].remainingPercent=10;expect(await receive(send('display',{data}))).toBe(true);await expect(lamp).toHaveClass(/\bamber\b/);expect(await lamp.evaluate(e=>e.getAnimations().includes(window.__g1CautionAnimation))).toBe(false);windows[1].remainingPercent=75;

 await page.getByRole('button',{name:'Plans',exact:true}).click();await lamp.click();await expect(page.locator('.pg-alerts .mfd-alerts.all.ack')).toBeVisible();await expect(lamp).not.toHaveClass(/\bflash\b/);await page.keyboard.press('Escape');windows[0].remainingPercent=19;expect(await receive(send('display',{data}))).toBe(true);await expect(lamp).not.toHaveClass(/\bflash\b/);
 for(const w of windows)w.remainingPercent=75;expect(await receive(send('display',{data}))).toBe(true);await expect(lamp).not.toHaveClass(/\blit|flash\b/);windows[0].remainingPercent=19;expect(await receive(send('display',{data}))).toBe(true);await expect(lamp).toHaveClass(/\bflash\b/);expect(await receive(send('appearance',{...appearance,reduceMotion:true}))).toBe(true);expect(await lamp.evaluate(e=>getComputedStyle(e).animationName)).toBe('none');expect(await receive(send('appearance',appearance))).toBe(true);await expect(lamp).not.toHaveClass(/\bflash\b/);windows[0].remainingPercent=75;expect(await receive(send('display',{data}))).toBe(true);windows[0].remainingPercent=19;expect(await receive(send('display',{data}))).toBe(true);await expect(lamp).toHaveClass(/\bflash\b/);await page.emulateMedia({reducedMotion:'reduce'});await expect(lamp).not.toHaveClass(/\bflash\b/);await page.emulateMedia({reducedMotion:'no-preference'});await expect(lamp).not.toHaveClass(/\bflash\b/);expect(await receive(send('visibility',{visible:false,occluded:false,key:false}))).toBe(true);expect(await lamp.evaluate(e=>getComputedStyle(e).animationName)).toBe('none');expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);data.details=visualFixture().data.details;data.details.alerts=[{severity:'blue',source:data.projection.rows[0].id,subscriptionRef:data.projection.rows[0].accounts[0].subscriptionRef,windowId:windows[0].id,remainingPercent:19}];expect(await receive(send('display',{data}))).toBe(true);/* D38: the lamp follows the reading against T, not the producer's alert severity. */await expect(lamp).toHaveClass(/\bamber\b/);data.details=null;windows[0].remainingPercent=75;expect(await receive(send('display',{data}))).toBe(true);expect(await receive(send('appearance',{...appearance,reduceMotion:true}))).toBe(true);windows[0].remainingPercent=19;expect(await receive(send('display',{data}))).toBe(true);await expect(lamp).not.toHaveClass(/\bflash\b/);expect(await receive(send('appearance',appearance))).toBe(true);await expect(lamp).not.toHaveClass(/\bflash\b/);
});

test('CKP-STRIP-09 / D667 a last-seen record waits for the quiet line and never claims it ended; past three running sessions one line says how many more',async({page})=>{
 const data=visualFixture().data;data.details.sessions[0].rate=58;data.details.sessions[2].rate=58;data.details.sessions.reverse();const {send,receive}=await open(page,data);const rows=page.locator('[data-role=session-timeline] .t-observed');
 // D667: running sessions are the rows; the last-seen one is not a row while anything runs.
 await expect(rows).toHaveCount(2);await expect(rows.nth(0).locator('.t-live')).toHaveText('●');await expect(rows.nth(1).locator('.t-live')).toHaveText('● 58 t/s');await expect(page.locator('[data-role=session-timeline] .t-recent')).toHaveCount(0);
 for(const s of data.details.sessions)s.state='idle';expect(await receive(send('display',{data}))).toBe(true);
 const recent=page.locator('[data-role=session-timeline] .t-quiet .t-recent');await expect(rows).toHaveCount(0);await expect(recent).toContainText('GLM-5.3');await expect(recent).toHaveText(/ago$/);await expect(recent).not.toContainText('t/s');await expect(page.locator('[data-role=session-timeline]')).not.toContainText(/ended|stopped/i);
 expect(await receive(send('appearance',{...appearance,locale:'zh-CN'}))).toBe(true);await expect(recent).toHaveText(/前$/);
 const template={...data.details.sessions[0],state:'running'};data.details.sessions=Array.from({length:7},(_,i)=>({...template,sessionRef:(i+1).toString(16).padStart(16,'0')}));expect(await receive(send('display',{data}))).toBe(true);await expect(rows).toHaveCount(3);await expect(page.locator('[data-role=session-timeline] .t-overflow')).toContainText('4');await expect(page.locator('[data-role=session-timeline] .t-overflow')).toHaveText('另 4 个 ›');data.details.sessionCoverage='unavailable';expect(await receive(send('display',{data}))).toBe(true);await expect(rows).toHaveCount(0);
});

test('CKP-STRIP-10 running session cursors blink, stop when hidden, and stay static under Reduce Motion',async({page})=>{
 const data=visualFixture().data,{send,receive}=await open(page,data),cursors=page.locator('[data-role=session-timeline] .t-cur');await expect(cursors).toHaveCount(2);await expect(page.locator('[data-role=session-timeline] .t-quiet')).toHaveCount(0);/* D667: the last-seen session is not a row while sessions run */
 const style=await cursors.first().evaluate(e=>{const s=getComputedStyle(e);return {width:s.width,height:s.height,duration:s.animationDuration,iterations:s.animationIterationCount,name:s.animationName};});expect(style.width).toBe('6px');expect(style.height).toBe('11px');expect(style.duration).toBe('1.06s');expect(style.iterations).toBe('infinite');expect(style.name).not.toBe('none');
 expect(await receive(send('appearance',{...appearance,reduceMotion:true}))).toBe(true);expect(await cursors.first().evaluate(e=>getComputedStyle(e).animationName)).toBe('none');
 expect(await receive(send('appearance',appearance))).toBe(true);await page.emulateMedia({reducedMotion:'reduce'});expect(await cursors.first().evaluate(e=>getComputedStyle(e).animationName)).toBe('none');await page.emulateMedia({reducedMotion:'no-preference'});expect(await receive(send('shell',{...shell,profile:'closed'}))).toBe(true);expect(await cursors.first().evaluate(e=>getComputedStyle(e).animationName)).toBe('none');expect(await receive(send('shell',shell))).toBe(true);expect(await receive(send('visibility',{visible:false,occluded:false,key:false}))).toBe(true);expect(await cursors.first().evaluate(e=>getComputedStyle(e).animationName)).toBe('none');
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);for(const s of data.details.sessions)s.state='idle';expect(await receive(send('display',{data}))).toBe(true);await expect(cursors).toHaveCount(0);
});

test('CKP-MOT-03 Reduce Motion keeps running cursors static without shifting controls',async({page})=>{
 const data=visualFixture().data,row=data.projection.rows[0],account=row.accounts[0];data.details.alerts=[{severity:'critical',source:row.id,subscriptionRef:account.subscriptionRef,windowId:account.windows[0].id,remainingPercent:20}];account.windows[0].remainingPercent=20;const {send,receive}=await open(page,data);const cursor=page.locator('[data-role=session-timeline] .t-cur').first(),lamp=page.locator('[data-role=alert-control]'),shutter=page.locator('[data-shutter]'),before=await shutter.boundingBox(),cursorBefore=await cursor.boundingBox();await expect(lamp).toHaveClass(/\blit\b/);expect(await receive(send('appearance',{...appearance,reduceMotion:true}))).toBe(true);expect(await cursor.evaluate(e=>getComputedStyle(e).animationName)).toBe('none');expect(await lamp.evaluate(e=>getComputedStyle(e).animationName)).toBe('none');expect(await shutter.boundingBox()).toEqual(before);expect(await cursor.boundingBox()).toEqual(cursorBefore);expect(await receive(send('shell',{...shell,attached:false}))).toBe(true);const putBack=page.locator('[data-detach]');expect(await putBack.evaluate(e=>getComputedStyle(e).transitionDuration)).toBe('0s');await putBack.click();expect(await page.evaluate(()=>window.__g1Messages.filter(m=>m.type==='action').at(-1)?.action)).toBe('putBack');await page.emulateMedia({reducedMotion:'reduce'});expect(await receive(send('appearance',appearance))).toBe(true);expect(await cursor.evaluate(e=>getComputedStyle(e).animationName)).toBe('none');expect(await shutter.boundingBox()).toEqual(before);
});

test('CKP-MOT-06 visible text and well nesting respect the v1 budget',async({page})=>{
 const {send,receive}=await open(page);const inspect=()=>page.locator('#cockpit').evaluate(root=>{const nodes=[...root.querySelectorAll('*')];const small=nodes.filter(e=>!e.children.length&&e.textContent.trim()&&e.getClientRects().length&&!e.matches('.eng-keys .ek[data-sub] .ki')).map(e=>({text:e.textContent.trim(),size:parseFloat(getComputedStyle(e).fontSize)})).filter(x=>x.size>0&&x.size<10);const depths=nodes.filter(e=>e.getAttribute('data-mat')==='well').map(e=>{let depth=1;for(let p=e.parentElement;p&&p!==root;p=p.parentElement)if(p.getAttribute('data-mat')==='well')depth++;return depth;});return {small,depths,legends:root.querySelectorAll('legend').length};});for(const tier of ['tall'])for(const locale of ['en','zh-CN']){expect(await receive(send('shell',{...shell,tier}))).toBe(true);expect(await receive(send('appearance',{...appearance,locale}))).toBe(true);for(const scope of ['all','member']){if(scope==='member')await page.locator('.eng-keys [data-role=scope-key][data-sub]').first().click();else await page.locator('.ek-all').click();for(let i=0;i<4;i++){await page.locator('.mfd-pk .pk').nth(i).click();const audit=await inspect();expect(audit.small).toEqual([]);expect(Math.max(0,...audit.depths)).toBeLessThanOrEqual(2);expect(audit.legends).toBe(0);}}}
});

test('CKP-MOT-07 active key text and quota bars meet contrast thresholds in both themes',async({page})=>{
 const data=visualFixture().data;data.projection.rows=data.projection.rows.slice(0,3);for(const [i,row] of data.projection.rows.entries())row.accounts[0].windows[0].remainingPercent=[75,35,20][i];const {send,receive}=await open(page,data);await page.locator('.eng-keys [data-role=scope-key][data-sub]').first().click();
 const audit=()=>page.evaluate(()=>{const rgb=s=>[...s.matchAll(/rgb\((\d+),\s*(\d+),\s*(\d+)\)/g)].map(m=>m.slice(1).map(Number)),lum=c=>c.map(x=>x/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4).reduce((s,x,i)=>s+x*[.2126,.7152,.0722][i],0),ratio=(a,b)=>{const x=lum(a),y=lum(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05)},color=e=>rgb(getComputedStyle(e).color)[0],stops=e=>{const s=getComputedStyle(e);return rgb(s.backgroundImage==='none'?s.backgroundColor:s.backgroundImage);}/* D667: flat keys and glass */,lcd=stops(document.querySelector('.eng-lcd'));const keys=[...document.querySelectorAll('.mfd-pk .pk'),document.querySelector('.ek-all'),document.querySelector('.eng-keys [data-role=scope-key][data-sub].on')].map(k=>({fg:color(k.querySelector('.ek-name')??k.querySelector('span')),bg:stops(k)}));const bars=[...document.querySelectorAll('[data-role=subscription-column][data-col] [data-role=quota-cell][data-row="first"] .qbar i.on:first-child')].map(e=>rgb(getComputedStyle(e).backgroundColor)[0]);return {keys:keys.map(k=>k.bg.length?Math.min(...k.bg.map(bg=>ratio(k.fg,bg))):0),bars:bars.map(c=>Math.min(...lcd.map(bg=>ratio(c,bg))))};});
 for(const theme of ['night','day']){if(theme==='day')expect(await receive(send('appearance',{...appearance,theme}))).toBe(true);const result=await audit();expect(result.keys).toHaveLength(7);for(const n of result.keys)expect(n).toBeGreaterThanOrEqual(4.5);expect(result.bars).toHaveLength(3);for(const n of result.bars)expect(n).toBeGreaterThanOrEqual(3);}
});

test('CKP-STRIP-16 / D667 record strip right-end text fits without ellipsis in both locales',async({page})=>{
 const {send,receive}=await open(page);
 for(const tier of ['tall']){
  expect(await receive(send('shell',{...shell,tier}))).toBe(true);
  for(const locale of ['en','zh-CN']){
   expect(await receive(send('appearance',{...appearance,locale}))).toBe(true);
   const labels=page.locator('[data-role=session-timeline] .t-observed .t-live');await expect(labels).toHaveCount(2);// D667: running rows only
   for(const label of await labels.all()){const size=await label.evaluate(e=>({scroll:e.scrollWidth,client:e.clientWidth,text:e.textContent}));expect(size.text).not.toMatch(/[\u2026]/);expect(size.scroll).toBeLessThanOrEqual(size.client);}
  }
 }
});

// macrev2-478-1 and the D38 press clause: the lamp is global, so its list is too, whatever subscription is selected;
// prototype mfd.js:39-58,75,121,170 returns with "‹ Back to <page>", Esc, a page key or a second lamp press.
async function alertScope(page,slots){
 const data=visualFixture().data;data.details=null;data.projection.rows=data.projection.rows.slice(0,2);data.subscriptions=data.subscriptions.slice(0,2);
 for(let i=2;i<slots;i++){const row=structuredClone(data.projection.rows[0]),ref=(i+1).toString(16).padStart(16,'0');row.id='tool'+i;row.name={en:'Synthetic '+i,zh:'合成 '+i};row.accounts[0].subscriptionRef=ref;row.accounts[0].accountLocator=ref;data.projection.rows.push(row);data.subscriptions.push({subscriptionRef:ref,accounts:[{tool:row.id,account:structuredClone(row.accounts[0])}]});}
 for(const r of data.projection.rows)for(const w of r.accounts[0].windows){w.remainingPercent=75;w.resetsAt='2026-11-04T15:30:00Z';}
 data.projection.rows[slots-1===1?0:slots-1].accounts[0].windows[0].remainingPercent=20;
 const opened=await open(page,data);return {...opened,lamp:page.locator('[data-role=alert-control]')};
}
test('CKP-STRIP-06 ALERT under a healthy selected subscription lists the other subscription and returns',async({page})=>{
 const {lamp}=await alertScope(page,2);await expect(lamp).toHaveClass(/\bamber\b/);// D667
 await page.locator('.eng-keys [data-role=scope-key][data-sub]').nth(1).click();await page.getByRole('button',{name:'Plans',exact:true}).click();
 await lamp.click();
 const list=page.locator('.pg-alerts .mfd-alerts.all');await expect(list).toBeVisible();await expect(list).toContainText('Codex');
 await expect(lamp).toHaveClass(/\bmfd-src\b/);await expect(page.locator('.mfd-back')).toHaveText('‹ Back to Plans');
 // Back returns to the page it came from, with its scope intact.
 await page.locator('.mfd-back').click();await expect(page.locator('.pg-sub')).toBeVisible();await expect(lamp).not.toHaveClass(/\bmfd-src\b/);
 // Esc returns; a second lamp press returns; a page key leaves the view for that page.
 await lamp.click();await expect(list).toBeVisible();await page.keyboard.press('Escape');await expect(page.locator('.pg-sub')).toBeVisible();
 await lamp.click();await expect(list).toBeVisible();await lamp.click();await expect(page.locator('.pg-sub')).toBeVisible();
 await lamp.click();await expect(list).toBeVisible();await page.getByRole('button',{name:'Models',exact:true}).click();await expect(page.locator('.pg-tune')).toBeVisible();
});
test('CKP-STRIP-06 ALERT reveals a critical subscription on another engine page',async({page})=>{
 const {lamp}=await alertScope(page,7);await expect(lamp).toHaveClass(/\bamber\b/);// D667await expect(page.locator('.eng-keys')).not.toContainText('Synthetic 6');
 await page.locator('.eng-keys [data-role=scope-key][data-sub]').nth(1).click();await lamp.click();
 await expect(page.locator('.pg-alerts .mfd-alerts.all')).toContainText('Synthetic 6');
});
test('CKP-STRIP-06 ALERT under All keeps the overview control and opens the same full list',async({page})=>{
 const {lamp}=await alertScope(page,2);await expect(page.locator('.pg-overview .mfd-alerts')).not.toContainText('Codex');// D667: the quota line is on the lamp
 await lamp.click();await expect(page.locator('.pg-alerts .mfd-alerts.all')).toContainText('Codex');await expect(page.locator('.mfd-back')).toHaveText('‹ Back to Overview');
});
