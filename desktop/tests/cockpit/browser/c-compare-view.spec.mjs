// SPDX-License-Identifier: MIT
// Supersedes: D165 by D535 (ckp-mfd-33-effort-share.spec.mjs: ability as a share of Max became one absolute chart; the retired "CKP-MFD-52 + D165" tests).
// Supersedes: D177 by D535 (b7-effort-page.test.mjs "D177(3)" relative change: now the cost/ability change figures and gauges of this screen).
// Owner build 13 (CKP-MFD, study views.js round D1): trying an effort on a fader shows "Effort · <model>" (v1 final; was "Compare · <model>") on the
// MFD (effort screen v2): the cost and ability change figures with their gauges, the reading line, the absolute chart, the effort keys, the
// website links and the fast key. The built page through its normal bridge; synthetic profile only.
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell,excludePortholeFlicker} from '../fixture.mjs';
import {readFileSync} from 'node:fs';
import {build13Profile,SESSION_REF} from '../build13-fixture.mjs';
// Cut from the real /v1/client shape (data.speedTiers), the same file the module-level unit test reads.
// The producer's wire tier drops the client-only reviewedAt, so the delivered cut does too.
const speedTiers=JSON.parse(readFileSync(new URL('../unit/client-speed-tiers.fixture.json',import.meta.url),'utf8')).data.speedTiers.map(({reviewedAt,...tier})=>tier);

test.beforeEach(async({page})=>excludePortholeFlicker(page));
async function open(page,locale='en',tiers=false,edit=null,tier='tall'){
 await page.setViewportSize({width:636,height:tier==='tall'?890:640});
 await page.addInitScript(()=>{window.webkit={messageHandlers:{cockpit:{postMessage(){}}}};});
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance:{...appearance,locale},shell:{...shell,tier},redBelow:25}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 const data=build13Profile();
 if(tiers){ // Published ids as /v1/client carries them (the tiers match a model by its published id), plus the tiers.
  const ids={'gpt-6.1-sol':'sol-6.1','gpt-6-astra':'astra-unlisted','gpt-6-luna':'luna','gpt-6.1-terra':'auto:openai:51617927bdb7d656'},fix=m=>({...m,id:ids[m.id]??m.id});
  data.details.publication={...data.details.publication,models:data.details.publication.models.map(fix),speedTiers:structuredClone(speedTiers)};
  data.details.publishedModels=data.details.publishedModels.map(fix);
  for(const x of data.details.sessions)x.model=ids[x.model]??x.model;
  // A second running session, on Terra, so its comparison has a current effort to measure the trial against.
  data.details.sessions.push({...data.details.sessions[0],sessionRef:'00000000000000c2',model:ids['gpt-6.1-terra'],effort:'medium'});
 }
 edit?.(data);
 expect(await receive(send('display',{data}))).toBe(true);
}
// C8 (owner 11-29): the lever cards are ordered by 7-day tokens, then ability, so a card is found by name, not by position.
const sol=page=>page.locator('.fd-ch:not(.empty)').filter({hasText:'Sol'}).first();
// The gauge readings of the screen, cost first, then ability: [[role, text], ...] (shares of the top effort).
const cells=page=>page.locator('.mfd-page .er-cols').evaluate(c=>[...c.querySelectorAll('.er-c')].map(col=>[...col.querySelectorAll('.ev[data-role]')].map(n=>[n.dataset.role,n.textContent])));

test('CKP-MFD compare: a fader trial opens the comparison with the two change figures, the gauges, the chart and keys',async({page})=>{
 await open(page);
 await expect(page.locator('.mfd-page')).not.toHaveClass(/pg-compare/);
 await sol(page).locator('.fd-travel').focus();await page.keyboard.press('ArrowUp');
 const screen=page.locator('[data-role=screen-page][data-page-id=compare]');await expect(screen).toBeVisible();
 await expect(screen.locator('.mfd-title')).toHaveText('Effort · Sol 6.1');
 // Sol: current High, trial XHigh, top effort Max (ability 47.5, cost 1.056).
 expect(await cells(page)).toEqual([[['current','36%'],['trial','60%']],[['current','90%'],['trial','97%']]]);
 await expect(screen.locator('.er-name')).toHaveText(['Cost','Ability']);
 await expect(screen.locator('.er-d')).toHaveText(['+68%','+7%']);
 await expect(screen.locator('svg.cmp-chart .pc-line')).toHaveCount(2);
 await expect(screen.locator('.cmp-lad .lad')).toHaveText(['Low','★Med','High','XHigh','Max']);
 await expect(screen.locator('.cmp-lad .lad.try')).toHaveText('XHigh');
 // the keys sit under the chart's columns: one column each, side by side across the whole width
 const [keys,chart]=await Promise.all([screen.locator('.cmp-lad .lad').evaluateAll(k=>k.map(e=>{const r=e.getBoundingClientRect();return r.x+r.width/2;})),screen.locator('svg.cmp-chart .pc-hit').evaluateAll(k=>k.map(e=>{const r=e.getBoundingClientRect();return r.x+r.width/2;}))]);
 keys.forEach((x,i)=>expect(Math.abs(x-chart[i]),'key '+i).toBeLessThan(1.5));
 // the website link stays at the bottom right, named by its text or (when narrow) its tooltip
 expect(await screen.locator('.cmp-foot .cmp-links a').count()).toBeGreaterThanOrEqual(1);
 // D405 (with D387): no back key on the bottom strip; it keeps only this view's own action (fast).
 await expect(page.locator('.mfd-ok.mfd-vk .vk-back')).toHaveCount(0);
 await expect(page.locator('.mfd-ok.mfd-vk .vk-fast')).toHaveCount(1);
 await expect(page.locator('.mfd-pk')).toHaveClass(/dark/);await expect(page.locator('.mfd-pk .pk.on')).toHaveCount(0);
 // The fader shows the trial: ghost cap and blue "Try XHigh" on its card (WP-08: the lamp shows sessions only, CKP-FAD-55).
 await expect(sol(page)).toHaveClass(/\btrying\b/);
 await expect(sol(page).locator('.cd-try')).toContainText('XHigh');
});

test('CKP-MFD compare: the effort keys move the trial, one trial at a time, and back returns to the page',async({page})=>{
 await open(page);
 await sol(page).locator('.fd-travel').focus();await page.keyboard.press('ArrowUp');
 await page.locator('.cmp-lad [data-mfd="try:Max"]').click();
 expect((await cells(page))[1][1]).toEqual(['trial','100%']);
 // Trying another fader replaces this trial.
 const second=page.locator('.fd-ch:not(.empty)').filter({hasText:'Terra'}).first();
 await second.locator('.fd-travel').focus();await page.keyboard.press('ArrowUp');
 await expect(page.locator('.mfd-title')).toHaveText('Effort · Terra 6.1');
 await expect(page.locator('.fd-ch.trying')).toHaveCount(1);
 await page.locator('.mfd-pk .pk').first().click();
 await expect(page.locator('.mfd-page')).toHaveClass(/pg-overview/);await expect(page.locator('.mfd-pk .pk.on')).toHaveCount(1);
 await expect(page.locator('.fd-ch.trying')).toHaveCount(0);
 // Esc returns too, and pressing the LCD again toggles the card.
 await sol(page).locator('.fd-strip').click();await expect(page.locator('[data-role=screen-page][data-page-id=compare]')).toBeVisible();
 await page.keyboard.press('Escape');await expect(page.locator('.mfd-page')).toHaveClass(/pg-overview/);
 await sol(page).locator('.fd-strip').click();await sol(page).locator('.fd-strip').click();
 await expect(page.locator('.mfd-page')).toHaveClass(/pg-overview/);
});

// CKP-FAD-18 (effort screen v2): the one quiet line at the bottom left says which effort the session is on; a trial never changes it.
test('CKP-FAD-18 the footer says the session stays on its effort, only while a trial is shown, in both languages',async({page})=>{
 for(const [locale,idle,trial] of [['en','Session on High','Trial · session on High'],['zh-CN','会话正在用 High','试算 · 会话仍用 High']]){
  await open(page,locale);
  await sol(page).locator('.fd-strip').click();
  const note=page.locator('[data-role=screen-page][data-page-id=compare] .cmp-status');
  await expect(note).toHaveText(idle);
  await sol(page).locator('.fd-travel').focus();await page.keyboard.press('ArrowUp');
  await expect(note).toHaveText(trial);
  // Small, muted, at the bottom left and clear of the effort keys; no horizontal overflow.
  const box=await note.boundingBox(),lad=await page.locator('.cmp-lad').boundingBox(),page_=await page.locator('.mfd-page').boundingBox();
  expect(box.y).toBeGreaterThanOrEqual(lad.y+lad.height-1);expect(box.x).toBeLessThan(page_.x+30);
  expect(await note.evaluate(e=>parseFloat(getComputedStyle(e).fontSize))).toBeGreaterThanOrEqual(10);
  expect(await page.locator('.mfd-page').evaluate(e=>e.scrollWidth<=e.clientWidth+.5)).toBe(true);
  // The trial returns to the real setting: the line goes back to the idle sentence.
  await page.locator('.cmp-lad .lad.cur').click();
  await expect(note).toHaveText(idle);
 }
});

test('CKP-FAD-18 the footer still shows when the screen is measured before it is laid out',async({page})=>{
 await open(page);
 await page.evaluate(()=>{const e=document.querySelector('.mfd-page');e.style.height='0px';e.style.minHeight='0px';});
 await sol(page).locator('.fd-travel').focus();await page.keyboard.press('ArrowUp');
 await page.evaluate(()=>{const e=document.querySelector('.mfd-page');e.style.height='';e.style.minHeight='';});
 await expect(page.locator('[data-role=screen-page][data-page-id=compare] .cmp-status.trying')).toHaveCount(1);
 await expect(page.locator('[data-role=screen-page][data-page-id=compare] svg.cmp-chart')).toHaveCount(1);
});

test('CKP-MFD compare: Chinese labels match the study',async({page})=>{
 await open(page,'zh-CN');
 await sol(page).locator('.fd-travel').focus();await page.keyboard.press('ArrowUp');
 await expect(page.locator('.mfd-title')).toHaveText('档位对比 · Sol 6.1');
 await expect(page.locator('.er-name')).toHaveText(['成本','能力']);
 await expect(page.locator('.er-sw')).toContainText('当前 High');await expect(page.locator('.er-sw')).toContainText('试算 XHigh');
 await expect(page.locator('.cmp-foot .cmp-links a')).toHaveText(['在网站上对比 ↗','怎么算的 ↗']);
 await expect(page.locator('.mfd-vk')).not.toContainText('返回');
});

test('CKP-MFD compare: no back key on the bottom strip (D405/D387), and a HUD row opens the Effort page instead',async({page})=>{
 await open(page);
 await sol(page).locator('.fd-travel').focus();await page.keyboard.press('ArrowUp');
 await expect(page.locator('.mfd-vk .vk-back')).toHaveCount(0);
 await page.locator('.hud-list .hp').first().click();
 await expect(page.locator('.mfd-page')).toHaveClass(/pg-tune/);
 await expect(page.locator('.fd-ch.trying')).toHaveCount(0);
 // D400: the HUD opens the 模型 page as its key does; the Overview key leaves it: no stale "‹ back" line or switch on the overview.
 await page.locator('[data-mfd="page:overview"]').click();
 await expect(page.locator('.mfd-page')).toHaveClass(/pg-overview/);await expect(page.locator('.mfd-page .mfd-back')).toHaveCount(0);await expect(page.getByRole('tablist')).toHaveCount(0);
});

test('CKP-MFD compare: the title stays whole when the current effort is unknown',async({page})=>{
 await open(page);
 await page.locator('[data-bank="1"]').click(); // Astra sits on the second bank in the C8 order
 const astra=page.locator('.fd-ch:not(.empty)').filter({hasText:'Astra'}).first();await astra.locator('.fd-strip').click();
 const title=page.locator('.mfd-title');await expect(title).toHaveText('Effort · Astra 6');
 expect(await title.evaluate(e=>e.scrollWidth<=e.clientWidth+.5)).toBe(true);
});

test('CKP-FAD-10 CKP-MFD-21: a record-line click closes the comparison and the trial, and shows the session view',async({page})=>{
 await open(page);
 await sol(page).locator('.fd-travel').focus();await page.keyboard.press('ArrowUp');
 await expect(page.locator('[data-role=screen-page][data-page-id=compare]')).toBeVisible();
 await expect(page.locator('.fd-ch.trying')).toHaveCount(1);
 await page.locator(`[data-role=session-timeline] .t-observed[data-session="${SESSION_REF}"]`).click();
 await expect(page.locator('[data-role=screen-page][data-page-id=compare]')).toHaveCount(0);
 await expect(page.locator('[data-role=screen-page][data-page-id=where] .ws-list .ws').first()).toBeVisible();
 await expect(page.locator('.fd-ch.trying')).toHaveCount(0);
});

// CKP-FAD-11 through the ordinary bridge: the publication carries speedTiers; no session is needed for the key.
test('CKP-FAD-11 fast key: a published speed tier lights the LCD lamp and the Off|On key; no tier keeps it dark; an unstated ratio keeps the key with the time unknown',async({page})=>{
 await open(page,'en',true);
 const fader=name=>page.locator('.fd-ch:not(.empty)').filter({hasText:name}).first();
 const trial=async name=>{const f=fader(name);await f.locator('.fd-travel').focus();await page.keyboard.press('ArrowUp');await expect(page.locator('[data-role=screen-page][data-page-id=compare]')).toBeVisible();return f;};
 const back=()=>page.locator('.mfd-pk .pk').first().click();
 const key=page.locator('.mfd-vk button.vk-fast');
 // Overview: a model with a tier shows the fast lamp on its LCD (off until a fast session or trial), one without shows none.
 await expect(fader('Sol').locator('.fd-indicator')).toHaveAttribute('data-fast-mode','off');
 await page.locator('[data-bank="1"]').click();
 await expect(fader('Astra').locator('.fd-indicator')).not.toHaveAttribute('data-fast-mode',/.*/);
 await page.locator('[data-bank="-1"]').click();
 // Tier with a stated ratio: the key shows Off|On, toggles, and the trial lamp follows.
 const sol=await trial('Sol');
 await expect(key).toHaveCount(1);await expect(key).toContainText(/off/i);await expect(key).toContainText(/on/i);
 await expect(key).toHaveAttribute('aria-pressed','false');
 const before=(await cells(page))[0];
 await key.click();await expect(key).toHaveAttribute('aria-pressed','true');
 await expect(sol.locator('.fd-indicator')).toHaveAttribute('data-fast-mode','try');
 const after=(await cells(page))[0];expect(after).not.toEqual(before);
 await key.click();await expect(key).toHaveAttribute('aria-pressed','false');
 await back();
 // A model the published tiers do not list (Astra here carries an id they do not name) keeps the key dark.
 await page.locator('[data-bank="1"]').click(); // Astra is on the second bank in the C8 order
 await trial('Astra');
 await expect(page.locator('.mfd-vk button.vk-fast')).toHaveCount(0);
 await expect(page.locator('.mfd-vk span.vk-fast')).toHaveClass(/off/);
 await back();
 await page.locator('[data-bank="-1"]').click();
 // Unstated ratio (Terra): the key shows; switching it on still prices the trial (the cost share grows by the
 // subscription ratio). Its unknown time is covered by the unit test of the share helper (compare-unknown-current.test.mjs (the configShare taskTimeUnknown assertion)).
 await trial('Terra');
 await expect(key).toHaveCount(1);await expect(key).toContainText(/off/i);
 const tBefore=(await cells(page))[0].find(([r])=>r==='trial')?.[1]??(await cells(page))[0][0][1];
 await key.click();await expect(key).toHaveAttribute('aria-pressed','true');
 const tAfter=(await cells(page))[0].find(([r])=>r==='trial')[1];
 expect(parseInt(tAfter)/parseInt(tBefore)).toBeCloseTo(2.5,0);
});

test('CKP-FAD-11 fast key: Chinese key reads 关｜开',async({page})=>{
 await open(page,'zh-CN',true);
 await page.locator('.fd-ch:not(.empty)').filter({hasText:'Sol'}).first().locator('.fd-travel').focus();await page.keyboard.press('ArrowUp');
 const key=page.locator('.mfd-vk button.vk-fast');
 await expect(key).toContainText('关');await expect(key).toContainText('开');
});

// CKP-FAD-11 / CKP-MFD-19 (audit B finding 2): the producer's observed Fast mode (details.sessions[].fast) reaches the
// comparison through the ordinary bridge, so a Fast session's current column is measured as Fast, not standard.
test('CKP-FAD-11 CKP-MFD-19: a session the engine recorded as Fast compares as Fast; an unreported mode stays standard',async({page})=>{
 await open(page,'en',true,data=>{data.details.sessions[0].fast=true;});
 const solFader=page.locator('.fd-ch:not(.empty)').filter({hasText:'Sol'}).first();
 await expect(solFader.locator('.fd-indicator')).toHaveAttribute('data-fast','true');
 await solFader.locator('.fd-strip').click();
 await expect(page.locator('[data-role=screen-page][data-page-id=compare]')).toBeVisible();
 const key=page.locator('.mfd-vk button.vk-fast');
 await expect(key).toHaveAttribute('aria-pressed','true');
});
test('CKP-FAD-11 CKP-MFD-19: without the observed mode the same session stays standard',async({page})=>{
 await open(page,'en',true);
 const solFader=page.locator('.fd-ch:not(.empty)').filter({hasText:'Sol'}).first();
 await expect(solFader.locator('.fd-indicator')).toHaveAttribute('data-fast','false');
 await solFader.locator('.fd-strip').click();
 await expect(page.locator('.mfd-vk button.vk-fast')).toHaveAttribute('aria-pressed','false');
});

// CKP-MFD-33 (effort screen v2): fast mode on the big screen is numbers and the cost line. A fast-only trial keeps the ability (±0%) and
// raises the cost by the subscription ratio; a fast value past the end stop pins to it, a chevron marks it and the number is exact.
test('CKP-MFD-33 fast only: ability is unchanged (±0%), the cost shows both; nothing but numbers for fast on the big screen',async({page})=>{
 await open(page,'en',true);
 await page.locator('.fd-ch:not(.empty)').filter({hasText:'Terra'}).first().locator('.fd-strip').click(); // Terra: ladder Low..XHigh, XHigh is the top effort
 const screen=page.locator('[data-role=screen-page][data-page-id=compare]');await expect(screen).toBeVisible();
 await page.locator('.mfd-vk button.vk-fast').click();
 await expect(screen.locator('.er-d')).toHaveText(['+150%','±0%']);
 const [cost,abl]=await cells(page);
 expect(abl.map(n=>n[0])).toEqual(['current','trial']);expect(abl[0][1]).toBe(abl[1][1]);
 expect(cost.map(n=>n[0])).toEqual(['current','trial']);
 const [c,t]=cost.map(n=>parseInt(n[1]));expect(t/c).toBeGreaterThan(2.3);expect(t/c).toBeLessThan(2.7); // the subscription ratio 2.5
 // both ends say "fast" with a bolt; the chart keeps its axes
 await expect(screen.locator('.er-sw .er-bolt')).toHaveCount(1);
});
test('CKP-MFD-33 fast overflow: the gauge pins to the end, a chevron marks it, the number is exact',async({page})=>{
 await open(page,'en',true);
 await page.locator('.fd-ch:not(.empty)').filter({hasText:'Terra'}).first().locator('.fd-strip').click(); // Terra: ladder Low..XHigh, XHigh is the top effort
 await page.locator('.mfd-vk button.vk-fast').click();
 await page.locator('.cmp-lad [data-mfd="try:XHigh"]').click();
 const [cost,abl]=await cells(page);
 // Terra's top effort (XHigh) at fast = its own cost x 2.5 = 250 % of the top effort's Standard cost
 expect(cost.map(n=>n[0])).toEqual(['current','trial']);expect(cost[1][1]).toBe('250%');
 await expect(page.locator('.er-c-cost .eg-over.try')).toHaveCount(1);
 expect(await page.locator('.er-c-cost svg.eg .eg-try').evaluate(e=>Number(e.getAttribute('width')))).toBe(100);
 await expect(page.locator('.er-c-abl .eg-over')).toHaveCount(0);
});

// Owner 11-12: fast mode on the small fader screen is a ⚡ beside the lamp, symbol only (no text), for both the real mode
// (white) and the trial (solid blue = a trial turns it on, blue outline = a trial turns it off).
test('CKP-FAD-24 fast symbol: ⚡ beside the lamp shows the real fast mode (white) and the trial (blue); no text; none without a fast mode',async({page})=>{
 await open(page,'en',true,data=>{data.details.sessions[0].fast=true;});
 const solFader=page.locator('.fd-ch:not(.empty)').filter({hasText:'Sol'}).first(),bolt=solFader.locator('.fd-fast');
 await expect(bolt).toHaveCount(1);await expect(bolt).toHaveAttribute('data-fast-state','on');
 expect(await bolt.evaluate(e=>e.textContent.trim())).toBe('');
 // the lamp stays a dot, the bolt stands right of it on the same row
 const [lamp,sym]=await Promise.all([solFader.locator('.fd-indicator').boundingBox(),bolt.boundingBox()]);
 expect(sym.x).toBeGreaterThanOrEqual(lamp.x+lamp.width/2);expect(Math.abs(sym.y+sym.height/2-(lamp.y+lamp.height/2))).toBeLessThan(2);
 await expect(solFader.locator('.fd-indicator svg')).toHaveCount(0);
 // trial turns it off: blue outline
 await solFader.locator('.fd-strip').click();
 await page.locator('.mfd-vk button.vk-fast').click();
 await expect(solFader.locator('.fd-fast')).toHaveAttribute('data-fast-state','off');
 await page.locator('.mfd-vk button.vk-fast').click();
 await expect(solFader.locator('.fd-fast')).toHaveAttribute('data-fast-state','on');
 // a model with no fast mode (Astra) shows none
 await page.locator('.mfd-pk .pk').first().click();
 await expect(page.locator('.fd-ch:not(.empty)').filter({hasText:'Astra'}).first().locator('.fd-fast')).toHaveCount(0);
});
test('CKP-FAD-24 fast symbol: a trial that turns fast on shows a solid blue ⚡; standard mode shows none',async({page})=>{
 await open(page,'en',true);
 const solFader=page.locator('.fd-ch:not(.empty)').filter({hasText:'Sol'}).first();
 await expect(solFader.locator('.fd-fast')).toHaveCount(0);
 await solFader.locator('.fd-strip').click();
 await page.locator('.mfd-vk button.vk-fast').click();
 const bolt=solFader.locator('.fd-fast');
 await expect(bolt).toHaveAttribute('data-fast-state','try');
 expect(await bolt.locator('path').evaluate(p=>getComputedStyle(p).fill)).not.toBe('none');
 await page.locator('.mfd-vk button.vk-fast').click();
 await expect(solFader.locator('.fd-fast')).toHaveCount(0);
});

// Effort screen v2: with fast on (real or trial) the cost line is drawn with the tier applied; the axes never move, so every point is higher.
const lineYs=(page,sel)=>page.locator('.mfd-page svg.cmp-chart '+sel+' polyline').evaluate(p=>p.getAttribute('points').split(' ').map(q=>Number(q.split(',')[1])));
test('CKP-MFD-33 fast line: a fast trial raises every point of the cost line, the axes and the ability line stay',async({page})=>{
 await open(page,'en',true);
 await page.locator('.fd-ch:not(.empty)').filter({hasText:'Sol'}).first().locator('.fd-strip').click();
 const chart=page.locator('.mfd-page svg.cmp-chart');
 const tops=()=>chart.evaluate(e=>[e.dataset.aTop,e.dataset.cTop]),ticks=()=>chart.locator('.pc-tick-l').allTextContents();
 const [aBefore,cBefore,tBefore,abl]=[await lineYs(page,'.pc-cost'),await tops(),await ticks(),await lineYs(page,'.pc-abl')];
 await page.locator('.mfd-vk button.vk-fast').click();
 const cAfter=await lineYs(page,'.pc-cost');
 expect(cAfter).toHaveLength(aBefore.length);
 for(let i=0;i<cAfter.length;i++)expect(cAfter[i],'point '+i).toBeLessThan(aBefore[i]);
 expect(await tops()).toEqual(cBefore);expect(await ticks()).toEqual(tBefore);expect(await lineYs(page,'.pc-abl')).toEqual(abl);
 await page.locator('.mfd-vk button.vk-fast').click();
 expect(await lineYs(page,'.pc-cost')).toEqual(aBefore);
});
test('CKP-MFD-33 fast line: a real fast session draws the fast cost line and the bolt too',async({page})=>{
 await open(page,'en',true,data=>{data.details.sessions[0].fast=true;});
 await page.locator('.fd-ch:not(.empty)').filter({hasText:'Sol'}).first().locator('.fd-strip').click();
 await expect(page.locator('.mfd-page .er-sw .er-bolt')).toHaveCount(1);
 await expect(page.locator('.mfd-page .er-line[data-mode="fast"]')).toHaveCount(1);
});

// Effort screen v2: the chart marks the selection in layers: the trial in blue (a wash, a solid line, a ring and a square), the current as a dotted
// neutral line with filled marks, ★ on the ability line; with no trial the current column carries the neutral wash.
test('CKP-MFD-33 chart marks: trial blue, current dotted, ★ gold on the ability line; the wash is neutral without a trial',async({page})=>{
 await open(page,'en',true);
 await page.locator('.fd-ch:not(.empty)').filter({hasText:'Sol'}).first().locator('.fd-strip').click();
 const chart=page.locator('.mfd-page svg.cmp-chart');
 await expect(chart.locator('.pc-band-current')).toHaveAttribute('data-effort','High');await expect(chart.locator('.pc-band-trial')).toHaveCount(0);
 await expect(chart.locator('.pc-star[data-role="rec"]')).toHaveCount(1);
 await page.locator('.cmp-lad [data-mfd="try:XHigh"]').click();
 await expect(chart.locator('.pc-band-trial')).toHaveAttribute('data-effort','XHigh');await expect(chart.locator('.pc-band-current')).toHaveCount(0);
 await expect(chart.locator('.pc-cur-line')).toHaveAttribute('data-effort','High');await expect(chart.locator('.pc-trial-line')).toHaveAttribute('data-effort','XHigh');
 await expect(chart.locator('.pc-dot-trial')).toHaveCount(2);await expect(chart.locator('.pc-dot-current')).toHaveCount(2);
 const [r,g,b]=(await chart.locator('.pc-trial-line').evaluate(e=>getComputedStyle(e).stroke)).match(/\d+/g).map(Number);expect(b).toBeGreaterThan(r+40);
 // the trial on the ★ keeps its ring around the star
 await page.locator('.cmp-lad [data-mfd="try:Med"]').click();
 await expect(chart.locator('.pc-ring-rec')).toHaveCount(1);
});
