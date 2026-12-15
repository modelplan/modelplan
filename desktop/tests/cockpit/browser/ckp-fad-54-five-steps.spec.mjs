// SPDX-License-Identifier: MIT
// WP-08 (V1-FINAL §7, r5-2): model cards and the five steps of clicking a card and dragging its fader, on the built
// official page through its normal bridge; synthetic data only. CKP-FAD-50…57.
// 1 normal: the card shows use; 2 click: frame, the effort page comes in over 150 ms, page keys dim, Back · Fast below;
// 3 drag: a blue ghost follows, the real lever stays, the card reads "Try XHigh / Now High"; 4 release: the trial stays;
// 5 cancel: Esc cancels the trial (the ghost glides back in 280 ms), a second Esc returns to the page; a second click or a
// click on empty space deselects.
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';

const effort=(e,ability,cost,star=false)=>({effort:e,label:e,star,ability,cost,time:null});
// As in ckp-fad-24-throttle: Sol ★ Med, current High; Opus ★ Med, current XHigh; GLM one effort, ★ Max (idle).
function throttleData(){
 const data=visualFixture().data;
 data.details.publication={contractVersion:1,publicationId:'0123456789abcdef01234567',publishedAt:'2026-11-12T00:00:00Z',source:'client',truncated:false,models:[
  {id:'sol',name:'Sol 6.1',developerId:'openai',recommended:'medium',efforts:[effort('low',63.9,.13),effort('medium',69.8,.25,true),effort('high',72.8,.38),effort('xhigh',76,.63),effort('max',77.5,1.06)]},
  {id:'opus',name:'Opus 5.5',developerId:'anthropic',recommended:'medium',efforts:[effort('low',45.6,1.2),effort('medium',55.4,2.9,true),effort('high',58.1,3.95),effort('xhigh',60.1,7.5),effort('max',62.4,13)]},
  {id:'glm',name:'GLM-5.3',developerId:'zhipu',recommended:'max',efforts:[effort('max',40,1,true)]},
 ]};
 data.details.sessions=[
  {sessionRef:'0000000000000001',source:'codex',subscriptionRef:null,model:'sol',effort:'high',projectLabel:'modelPlans',lastObservedAt:'2026-10-20T14:05:00Z',state:'running',rate:null},
  {sessionRef:'0000000000000002',source:'claude',subscriptionRef:null,model:'opus',effort:'xhigh',projectLabel:'desktop',lastObservedAt:'2026-10-20T14:04:00Z',state:'running',rate:null},
  {sessionRef:'0000000000000003',source:'claude',subscriptionRef:null,model:'glm',effort:'max',projectLabel:'modelPlans',lastObservedAt:'2026-10-20T14:03:00Z',state:'idle',rate:null},
 ];
 return data;
}

const NOW='2026-10-20T14:05:00Z';
const ranking=(top,total)=>({measure:'observed-output-tokens',attribution:'unattributed',recent7d:{entities:top.length,totalObservedOutputTokens:total,top},recent30d:{entities:0,totalObservedOutputTokens:0,top:[]}});
// The ≈cost (estCost, WP-06) is not in the wire yet, so the bridge refuses it: until then every card shows tokens large and
// shares by tokens (V1-FINAL §7 "no public price"); the ≈$ form is covered by the unit test model-card.test.mjs.
function cardData({opusUnused=false,unlisted=false,sol=null}={}){
 const data=throttleData();
 if(sol)data.details.sessions=[...sol,...data.details.sessions.filter(s=>s.model!=='sol')];
 if(unlisted)Object.assign(data.details.sessions[2],{model:'unknown',modelDisplay:'Sol 6.2'});
 // Sol 212M (17 %), Opus 480M (38 %), GLM 96M (8 %): shares of the 7-day total.
 data.history={version:1,sources:['local-history'],coverage:'local-history',recordingSince:null,dailyFrom:null,subscriptions:[],
  models:ranking([{name:'sol',observedOutputTokens:212e6,observedRequests:900,share:.17},...(opusUnused?[]:[{name:'opus',observedOutputTokens:480e6,observedRequests:900,share:.38}]),
   {name:'glm',observedOutputTokens:96e6,observedRequests:90,share:.08}],1247e6),
  tools:ranking([],0),daily:[],hourly:[],projects:{recent7d:[],recent30d:[]},cycles:[]};
 if(opusUnused)data.details.sessions=data.details.sessions.filter(s=>s.model!=='opus');
 return data;
}
async function open(page,{locale='en',tier='tall',reduceMotion=false,...o}={}){
 await page.setViewportSize({width:636,height:tier==='tall'?890:640});
 await page.addInitScript(()=>{window.webkit={messageHandlers:{cockpit:{postMessage(){}}}};});
 await page.clock.setFixedTime(new Date(NOW));
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance:{...appearance,locale,reduceMotion},shell:{...shell,tier},redBelow:25}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('display',{data:cardData(o)}))).toBe(true);
 await expect(page.locator('.fd-ch:not(.empty)')).toHaveCount(3);
 return send;
}
const card=(page,name)=>page.locator('.fd-ch:not(.empty)').filter({has:page.locator('.st-name',{hasText:name})});
// The visible text lines of a card; the effort line's two parts are spaced by layout (a flex gap), so join them with a space.
const lines=ch=>ch.locator('.fd-strip').evaluate(s=>[...s.children].filter(e=>!e.matches('.st-vend,.cd-bar,.st-pin')).map(e=>e.matches('.cd-eff')&&e.children.length?[...e.children].map(c=>c.textContent.trim()).join(' '):e.textContent.trim()));
const solSession=(n,effort,rate,state='running',minutesAgo=1)=>({sessionRef:String(n).padStart(16,'0'),source:'codex',subscriptionRef:null,model:'sol',effort,projectLabel:'p'+n,lastObservedAt:new Date(Date.parse(NOW)-minutesAgo*60e3).toISOString().replace('.000Z','Z'),state,rate});
const row=(page,level)=>page.locator(`.sc-l[data-level="${level}"]`).first().evaluate(e=>{const r=e.getBoundingClientRect();return r.top+r.height/2;});
const centre=l=>l.evaluate(e=>{const r=e.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};});

test('CKP-FAD-50/55 cards: use large (tokens until ≈cost exists), share bar in the subscription colour, "17%" only (unpriced, D667), effort line; one session lamp, no heading (D467)',async({page})=>{
 await open(page);
 const sol=card(page,'Sol 6.1');
 await expect(sol.locator('.fd-strip')).toHaveAttribute('data-card','normal');
 expect(await lines(sol)).toEqual(['Sol 6.1','212M','17%','High Med']); // ★ is a drawn glyph
 await expect(sol.locator('.cd-rec .g-star')).toHaveCount(1);
 await expect(sol.locator('.eb')).toHaveCount(0); // CKP-FAD-04 superseded: no ability bars
 const bar=await sol.locator('.cd-bar').evaluate(e=>({w:getComputedStyle(e,'::before').width,full:e.getBoundingClientRect().width,colour:getComputedStyle(e,'::before').backgroundColor}));
 expect(parseFloat(bar.w)/bar.full).toBeCloseTo(212/1247,1);expect(bar.colour).not.toBe('rgba(0, 0, 0, 0)');
 // Opus current XHigh, ★ Med: "XHigh ★Med" is 10 characters → "XHigh".
 expect((await lines(card(page,'GLM-5.3')))[1]).toBe('96M');
 expect((await lines(card(page,'Opus 5.5'))).at(-1)).toBe('XHigh');
 // Lamps: Sol and Opus run (lit, in the subscription colour), GLM is idle but used (dim). The row has no label (D467).
 await expect(page.locator('.fd-scale .sc-led')).toHaveText('');
 await expect(sol.locator('.fd-indicator')).toHaveAttribute('data-state','live');
 await expect(card(page,'GLM-5.3').locator('.fd-indicator')).toHaveAttribute('data-state','used');
 // No card line overflows its card (CKP-FAD-57: lines tighten, never overlap; D444: one layout).
 for(const tier of ['tall']){
  const bad=await page.locator('.fd-ch:not(.empty) .fd-strip').evaluateAll(list=>list.flatMap(s=>{const box=s.getBoundingClientRect(),kids=[...s.children].filter(e=>!e.matches('.st-vend,.st-pin')).map(e=>e.getBoundingClientRect());
   return kids.flatMap((r,i)=>[...(r.right>box.right+.5||r.bottom>box.bottom+.5?['out']:[]),...(i&&r.top<kids[i-1].bottom-.5?['overlap']:[])]);}));
  expect(bad,tier).toEqual([]);
 }
});

test('CKP-FAD-52 an unaliased long model name and a long usage line stay within nine visible characters; the full name stays accessible (macrevb-1052-1)',async({page})=>{
 const send=await open(page,{unlisted:true});
 const data=cardData({unlisted:true});data.details.sessions[2].modelDisplay='Future Research Model';
 data.history.models.recent7d.top[0].observedOutputTokens=1000e9;data.history.models.recent7d.top[0].share=1;data.history.models.recent7d.totalObservedOutputTokens=1000e9;
 expect(await page.evaluate(raw=>window.modelPlanCockpit.receive(raw),send('display',{data}))).toBe(true);
 const long=card(page,'Future');
 await expect(long).toHaveCount(1);
 for(const line of await lines(long))expect([...line].length,line).toBeLessThanOrEqual(9);
 expect(await long.locator('.fd-strip').getAttribute('aria-label')).toBe('Future Research Model: Unlisted · Max');
 for(const ch of await page.locator('.fd-ch:not(.empty)').all())for(const line of await lines(ch))expect([...line].length,line).toBeLessThanOrEqual(9);
});

test('CKP-FAD-55 the lamp reads every verified session: a running session at position seven lights it(macrevb-1052-2)',async({page})=>{
 const many=[...Array.from({length:6},(_,i)=>solSession(i+1,'high',null,'idle',i+2)),solSession(7,'high',null,'running',1)];
 await open(page,{sol:many});
 const lamp=card(page,'Sol 6.1').locator('.fd-indicator');
 await expect(lamp).toHaveAttribute('data-state','live');
 const [live,ink]=await lamp.evaluate(e=>{const p=document.createElement('i');p.style.color='var(--lcd-ink)';e.parentElement.append(p);const r=[getComputedStyle(e).color,getComputedStyle(p).color];p.remove();return r;});
 expect(live,'D505: the live lamp is the pale LCD ink (white-cyan), never a subscription brand colour').toBe(ink);
 expect(live).not.toBe('rgb(79, 209, 165)');
 await open(page,{sol:[solSession(1,'high',null,'idle')]});
 await expect(card(page,'Sol 6.1').locator('.fd-indicator')).toHaveAttribute('data-state','used');
});

for(const [locale,one,two,off] of [['zh-CN','1 个会话运行中','2 个会话运行中','没有运行中的会话'],['en','1 session running','2 sessions running','no session running']])
test('D467 (G3-164) the session row has no label, and each lamp is named and has a tooltip ('+locale+')',async({page})=>{
 await open(page,{locale,sol:[solSession(1,'high',null,'running')]});
 await expect(page.locator('.fd-scale .sc-led')).toHaveText('');
 await expect(page.locator('.fd-scale')).not.toContainText(/会话|Sessions/);
 const sol=card(page,'Sol 6.1').locator('.fd-indicator'),glm=card(page,'GLM-5.3').locator('.fd-indicator');
 await expect(sol).toHaveAttribute('title','Sol 6.1 · '+one);
 expect(await sol.getAttribute('aria-label')).toMatch(new RegExp('^Sol 6\\.1 · '+one));
 await expect(glm).toHaveAttribute('title','GLM-5.3 · '+off);
 expect(await glm.getAttribute('aria-label')).toMatch(new RegExp('^GLM-5\\.3 · '+off));
 // The count follows every running session, two here.
 await open(page,{locale,sol:[solSession(1,'high',null,'running'),solSession(2,'high',null,'running',2),solSession(3,'high',null,'idle',3)]});
 await expect(card(page,'Sol 6.1').locator('.fd-indicator')).toHaveAttribute('title','Sol 6.1 · '+two);
});

for(const [locale,caption] of [['en','Lamp = a session is running'],['zh-CN','灯 = 有会话运行中']])
test('D467 / CKP-STRIP-07 the Option help map names the lamp ('+locale+')',async({page})=>{
 await open(page,{locale,sol:[solSession(1,'high',null,'running')]});
 await page.keyboard.down('Alt');
 await expect(page.locator('#help-map [data-target=".fd-indicator"]')).toContainText(caption);
 await page.keyboard.up('Alt');
});

test('CKP-FAD-53 a refused render leaves the held current effort where it was committed, inside the 1.5x band (macrevb-1052-3)',async({page})=>{
 const send=await open(page,{sol:[solSession(1,'high',40),solSession(2,'xhigh',30,'running',2)]}); // High leads: held High
 const sol=card(page,'Sol 6.1'),cur=()=>sol.locator('.cd-cur').textContent();
 expect(await cur()).toBe('High');
 // A display where XHigh leads by 2x (held would become XHigh), refused after the deck painted.
 const refused=await page.evaluate(raw=>{
  const original=Element.prototype.replaceChildren;let armed=true;
  Element.prototype.replaceChildren=function(...n){if(armed&&this.classList?.contains('hud')){armed=false;throw Error('synthetic render failure');}return original.apply(this,n);};
  try{return window.modelPlanCockpit.receive(raw);}finally{Element.prototype.replaceChildren=original;}
 },send('display',{data:cardData({sol:[solSession(1,'high',20),solSession(2,'xhigh',40,'running',2)]})}));
 expect(refused).toBe(false);
 // The repaint of the previous display: High 40 vs XHigh 30 is inside the band, so the committed High stays.
 expect(await cur()).toBe('High');
 // The next good display with the same ratio keeps High too (it would read XHigh had the refused render stuck).
 const again=await page.evaluate(raw=>({ok:window.modelPlanCockpit.receive(raw),why:window.modelPlanCockpit.reject(),state:window.modelPlanCockpit.state()}),send('display',{data:cardData({sol:[solSession(1,'high',40),solSession(2,'xhigh',30,'running',2)]})}));
 expect(again.ok).toBe(true);
 expect(await cur()).toBe('High');
});

test('CKP-FAD-51 unused and zh: dimmed card "未使用 / ★Med", dashed lever',async({page})=>{
 await open(page,{locale:'zh-CN',opusUnused:true});
 const opus=card(page,'Opus 5.5');
 await expect(opus.locator('.fd-strip')).toHaveAttribute('data-card','unused');
 expect(await lines(opus)).toEqual(['Opus 5.5','未使用','Med']);
 await expect(opus.locator('.fd-cap')).toHaveClass(/\bunused\b/);
 await expect(opus.locator('.fd-indicator')).toHaveAttribute('data-state','off');
 expect((await lines(card(page,'Sol 6.1')))[1]).toBe('212M');
 await expect(page.locator('.fd-scale .sc-led')).toHaveText('');
});

test('CKP-FAD-54 the five steps, with their timings',async({page})=>{
 await open(page);
 const sol=card(page,'Sol 6.1'),strip=sol.locator('.fd-strip'),travel=sol.locator('[role=slider]'),ghost=sol.locator('.fd-ghost'),lever=sol.locator('.fd-cap');
 // 1 normal: use on the card, the user's page on the screen.
 const normal=await lines(sol);
 await expect(page.locator('[data-role=screen-page][data-page-id=overview]')).toHaveCount(1);
 const frame=await lever.getAttribute('data-frame');
 // 2 click: frame, content unchanged; the effort page comes in over 150 ms; page keys dim; Back · Fast below.
 await strip.click();
 await expect(sol).toHaveClass(/\bsel\b/);
 expect(await lines(sol)).toEqual(normal);
 const screen=page.locator('[data-role=screen-page][data-page-id=compare]');
 await expect(screen).toHaveCount(1);
 expect(await screen.evaluate(e=>{const s=getComputedStyle(e);return [s.animationName,s.animationDuration];})).toEqual(['cd-page-in','0.15s']);
 await expect(page.locator('.mfd-pk')).toHaveClass(/\bdark\b/);
 await expect(page.locator('.mfd-vk .vk-back')).toHaveCount(0); // D405/D387: no back key on the strip
 expect(await page.locator('#cockpit').getAttribute('data-sel-model')).toBe('sol');
 // 3 drag to XHigh: the blue ghost follows the pointer; the real lever does not move.
 const t=await centre(travel),high=await row(page,'High'),xhigh=await row(page,'XHigh');
 await page.mouse.move(t.x,high);await page.mouse.down();await page.mouse.move(t.x,(high+xhigh)/2+1,{steps:3});
 await expect(ghost).toBeVisible();await expect(ghost).toHaveClass(/\bdrag\b/);
 expect(await lever.getAttribute('data-frame')).toBe(frame);
 // macrevb-1052-4: with the pointer still down the card already shows the tentative effort.
 await page.mouse.move(t.x,xhigh,{steps:2});
 await expect(strip).toHaveAttribute('data-card','try');
 // owner choice 11-29 (option B): the card's foot is the reference line, then one signed value per line (the arrows are drawn, so only the digits show): ability 4 %, cost $66 %
 expect(await lines(sol)).toEqual(['Sol 6.1','Try XHigh','Now High4%$66%']);
 await page.mouse.move(t.x,xhigh+2,{steps:2});await page.mouse.up(); // released near XHigh: snaps to it
 await expect(travel).toHaveAttribute('data-trial','XHigh');
 await expect(strip).toHaveAttribute('data-card','try');
 expect(await lines(sol)).toEqual(['Sol 6.1','Try XHigh','Now High4%$66%']);
 expect(await lever.getAttribute('data-frame')).toBe(frame);
 // 4 release: nothing changes; the trial stays.
 await page.waitForTimeout(400);
 await expect(strip).toHaveAttribute('data-card','try');await expect(screen).toHaveCount(1);
 // 5 cancel: the first Esc cancels only the trial (stays on the effort page); the ghost glides back over 280 ms, then hides.
 await page.keyboard.press('Escape');
 await expect(strip).toHaveAttribute('data-card','normal');
 await expect(page.locator('[data-role=screen-page][data-page-id=compare]')).toHaveCount(1);
 expect(await ghost.evaluate(e=>({back:e.classList.contains('back'),d:getComputedStyle(e).transitionDuration}))).toEqual({back:true,d:expect.stringContaining('0.28s')});
 await expect(ghost).toBeHidden({timeout:2000});
 // The second Esc returns to the page underneath and deselects; the page keys come back.
 await page.keyboard.press('Escape');
 await expect(page.locator('[data-role=screen-page][data-page-id=overview]')).toHaveCount(1);
 await expect(page.locator('.fd-ch.sel')).toHaveCount(0);
 await expect(page.locator('.mfd-pk')).not.toHaveClass(/\bdark\b/);
 expect(await page.locator('#cockpit').getAttribute('data-sel-model')).toBeNull();
});

test('CKP-FAD-54 re-dragging an open trial: the card follows the pointer, also back onto the real detent, before release (macrevb-1052-4)',async({page})=>{
 await open(page);
 const sol=card(page,'Sol 6.1'),strip=sol.locator('.fd-strip'),travel=sol.locator('[role=slider]');
 await strip.click();
 const t=await centre(travel),high=await row(page,'High'),xhigh=await row(page,'XHigh'),med=await row(page,'Med');
 await page.mouse.move(t.x,high);await page.mouse.down();await page.mouse.move(t.x,xhigh,{steps:3});await page.mouse.up();
 await expect(travel).toHaveAttribute('data-trial','XHigh');
 expect((await lines(sol))[1]).toBe('Try XHigh');
 // Second drag of the same fader: the open XHigh trial must not outrank the pointer.
 await page.mouse.move(t.x,xhigh);await page.mouse.down();await page.mouse.move(t.x,med,{steps:4});
 expect((await lines(sol))[1]).toBe('Try Med');
 await page.mouse.move(t.x,high,{steps:4}); // the real High detent, pointer still down
 await expect(strip).toHaveAttribute('data-card','normal');
 expect((await lines(sol))[1]).not.toContain('Try');
 await page.mouse.up();
 await expect(strip).toHaveAttribute('data-card','normal');
 await expect(travel).toHaveAttribute('data-trial','');
});

// macrevc-1052-1: the card's use, share and cost follow the app's range (shell.range), through the normal bridge.
test('CKP-FAD-50 / LBL-2.2-51 the card follows the app range: 7d, 30d, Today',async({page})=>{
 const send=await open(page,{});
 const data=cardData();
 data.history.models.recent30d={entities:1,totalObservedOutputTokens:2000e6,top:[{name:'sol',observedOutputTokens:999e6,observedRequests:9,share:.5}]};
 const receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw),sol=card(page,'Sol 6.1');
 expect(await receive(send('display',{data}))).toBe(true);
 expect((await lines(sol)).slice(1,3)).toEqual(['212M','17%']);
 for(const [range,big,use] of [['30d','999M','50%'],['7d','212M','17%']]){
  expect(await receive(send('shell',{...shell,range}))).toBe(true);
  await expect(sol.locator('.cd-big')).toHaveText(big);
  expect((await lines(sol)).slice(1,3)).toEqual([big,use]);
 }
 // Today: the wire ranks no tokens for it yet (WP-06), so the card never falls back to another period's figure.
 expect(await receive(send('shell',{...shell,range:'today'}))).toBe(true);
 await expect(sol.locator('.cd-big')).not.toHaveText(/\d+M/);
 await expect(sol.locator('.fd-strip')).toHaveAttribute('data-card','norecord');
});

test('CKP-FAD-54 a second click on the card, or a click on empty fader space, deselects; one model at a time',async({page})=>{
 await open(page);
 const sol=card(page,'Sol 6.1'),opus=card(page,'Opus 5.5');
 await sol.locator('.fd-strip').click();await expect(sol).toHaveClass(/\bsel\b/);
 await opus.locator('.fd-strip').click(); // another card = the first is deselected
 await expect(page.locator('.fd-ch.sel')).toHaveCount(1);await expect(opus).toHaveClass(/\bsel\b/);
 await opus.locator('.fd-strip').click();
 await expect(page.locator('.fd-ch.sel')).toHaveCount(0);await expect(page.locator('[data-role=screen-page][data-page-id=compare]')).toHaveCount(0);
 await sol.locator('.fd-strip').click();await expect(page.locator('[data-role=screen-page][data-page-id=compare]')).toHaveCount(1);
 const leds=await sol.locator('.fd-leds').evaluate(e=>{const r=e.getBoundingClientRect();return {x:r.left+4,y:r.top+r.height/2};});
 await page.mouse.click(leds.x,leds.y); // the lamp row beside the lamp: empty space
 await expect(page.locator('.fd-ch.sel')).toHaveCount(0);await expect(page.locator('[data-role=screen-page][data-page-id=compare]')).toHaveCount(0);
});

test('CKP-FAD-54 Reduce Motion: the effort page switches without the fade and the ghost does not glide',async({page})=>{
 await open(page,{reduceMotion:true});
 const sol=card(page,'Sol 6.1');
 await sol.locator('.fd-strip').click();
 expect(await page.locator('[data-role=screen-page][data-page-id=compare]').evaluate(e=>getComputedStyle(e).animationName)).toBe('none');
 await sol.locator('[role=slider]').focus();await page.keyboard.press('ArrowUp');
 await expect(sol.locator('.fd-strip')).toHaveAttribute('data-card','try');
 await page.keyboard.press('Escape');
 expect(await sol.locator('.fd-ghost').evaluate(e=>getComputedStyle(e).transitionProperty)).not.toContain('top');
 await expect(sol.locator('.fd-ghost')).toBeHidden({timeout:2000});
});

test('CKP-FAD-14 hovering a fader shows the blue dashed what-if box at the level under the pointer; leaving hides it',async({page})=>{
 await open(page);
 const sol=card(page,'Sol 6.1'),travel=sol.locator('[role=slider]'),peek=sol.locator('.fd-peek');
 await expect(peek).not.toHaveClass(/\bon\b/);
 const box=await travel.boundingBox(),xhigh=box.y+8+(box.height-16)*.25; // XHigh is a quarter of the way down from Max
 await page.mouse.move(box.x+box.width/2,xhigh);
 await expect(peek).toHaveClass(/\bon\b/);
 await expect(peek).toHaveCSS('opacity','1'); // after its 100 ms fade
 const p=await peek.evaluate(e=>{const s=getComputedStyle(e),r=e.getBoundingClientRect();return {style:s.borderTopStyle,y:r.top+r.height/2,opacity:s.opacity};});
 expect(p.style).toBe('dashed');
 expect(Math.abs(p.y-xhigh)).toBeLessThan(3);
 // A hover is not a trial: the card still reads its normal lines and nothing is selected.
 await expect(sol.locator('.fd-strip')).not.toHaveAttribute('data-card','try');
 await expect(page.locator('.fd-ch.sel')).toHaveCount(0);
 await page.mouse.move(box.x+box.width/2+200,xhigh);
 await expect(peek).not.toHaveClass(/\bon\b/);
});

test('G3-134 an unlisted model with a readable name gets a card: its name, "Unlisted", no lever, and clicking it opens nothing',async({page})=>{
 await open(page,{unlisted:true});
 const card3=card(page,'Sol 6.2');
 await expect(card3).toHaveCount(1);
 await expect(card3.locator('.fd-strip')).toHaveAttribute('data-card','unlisted');
 expect(await lines(card3)).toEqual(['Sol 6.2','Unlisted','Max']);
 await expect(card3.locator('.fd-cap')).toBeHidden();
 await expect(card3.locator('.fd-indicator')).toHaveAttribute('data-state','used'); // its session is idle
 expect(await card3.locator('.fd-strip').getAttribute('aria-label')).toBe('Sol 6.2: Unlisted · Max');
 // macrevb-1052-5: no lever means no slider: out of the keyboard and accessibility trees, no out-of-range aria-valuenow.
 const slider=card3.locator('.fd-travel');
 await expect(slider).toBeHidden();await expect(slider).toHaveAttribute('tabindex','-1');await expect(slider).not.toHaveAttribute('role','slider');
 await expect(slider).not.toHaveAttribute('aria-valuenow',/.*/);await expect(card3.getByRole('slider')).toHaveCount(0);
 await card3.locator('.fd-strip').click();
 await expect(page.locator('[data-role=screen-page][data-page-id=compare]')).toHaveCount(0);
 await expect(page.locator('.fd-ch.sel')).toHaveCount(0);
 // The published models keep their cards.
 await expect(card(page,'Sol 6.1')).toHaveCount(1);
});

test('a new model inherits its bound provider colour and running session light',async({page})=>{
 const send=await open(page,{unlisted:true});
 const data=cardData({unlisted:true});
 Object.assign(data.details.sessions[2],{source:'codex',subscriptionRef:data.projection.rows[0].accounts[0].subscriptionRef,modelDisplay:'Future Codex',state:'running'});
 expect(await page.evaluate(raw=>window.modelPlanCockpit.receive(raw),send('display',{data}))).toBe(true);
 const future=card(page,'Future'),known=card(page,'Sol 6.1');
 await expect(future.locator('.fd-indicator')).toHaveAttribute('data-state','live');
 // D505: the live lamp is the pale LCD ink (white-cyan), whatever the provider.
 const lit=e=>{const p=document.createElement('i');p.style.color='var(--lcd-ink)';e.parentElement.append(p);const r=[getComputedStyle(e).color,getComputedStyle(p).color];p.remove();return r;};
 for(const lamp of [future.locator('.fd-indicator'),known.locator('.fd-indicator')]){const [c,ink]=await lamp.evaluate(lit);expect(c).toBe(ink);expect(c).not.toBe('rgb(79, 209, 165)');}
 expect(await future.locator('.st-vend b').first().evaluate(e=>e.style.getPropertyValue('--v')),'the card strip still carries the provider colour').toMatch(/^#/);
});

test('unlisted session gets segments only from explicitly verified bindings across account changes',async({page})=>{
 const send=await open(page,{unlisted:true}),data=cardData({unlisted:true}),row=data.projection.rows[0],first=row.accounts[0].subscriptionRef,second='fedcba9876543210';
 const account=structuredClone(row.accounts[0]);account.subscriptionRef=second;account.accountLocator=second;row.accounts.push(account);
 data.subscriptions.push({subscriptionRef:second,accounts:[{tool:row.id,account:structuredClone(account)}]});
 const session=data.details.sessions[2];Object.assign(session,{source:'codex',subscriptionRef:null,modelDisplay:'Future Codex',state:'running'});
 const display=async()=>expect(await page.evaluate(raw=>window.modelPlanCockpit.receive(raw),send('display',{data}))).toBe(true);
 const future=card(page,'Future');await display();await expect(future.locator('.fd-indicator')).toHaveAttribute('data-state','live');await expect(future.locator('.st-vend b')).toHaveCount(0);
 row.accounts.pop();data.subscriptions=data.subscriptions.filter(s=>s.subscriptionRef!==second);await display();
 await expect(future.locator('.fd-indicator')).toHaveAttribute('data-state','live');await expect(future.locator('.st-vend b')).toHaveCount(0);
 session.subscriptionRef=first;await display();await expect(future.locator('.st-vend b')).toHaveCount(1);
 row.accounts.push(account);data.subscriptions.push({subscriptionRef:second,accounts:[{tool:row.id,account:structuredClone(account)}]});
 data.details.sessions.push({...session,sessionRef:'0000000000000004',subscriptionRef:first},{...session,sessionRef:'0000000000000005',subscriptionRef:second});
 await display();await expect(future.locator('.st-vend b')).toHaveCount(2);
});
