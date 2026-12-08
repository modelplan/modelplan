// SPDX-License-Identifier: MIT
// CKP-FAD-24 / CKP-FAD-17 (D115, D122, D196) and G3-92 on the built official page through its normal bridge, synthetic data only.
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell} from '../fixture.mjs';
import {origin} from '../port.mjs';
import {visualFixture} from '../visual-fixture.mjs';
import {levelK} from '../../../cockpit/study/rocket-r1/fader-view.js';

const effort=(e,ability,cost,star=false)=>({effort:e,label:e,star,ability,cost,time:null});
// C8 (owner 11-29): lever cards are ordered by 7-day tokens, then ability, so Sol's synthetic abilities are set above Opus's to keep the card order Sol, Opus, GLM.
// Sol: ★ Med, current High; Opus: ★ Med, current XHigh; GLM: one effort, ★ Max = current Max (owner build G3-92).
export function throttleData({glmEfforts=['max']}={}){
 const data=visualFixture().data;
 // GLM remains eligible after live sessions clear because this fixture has a visible ZCode subscription.
 const zai=structuredClone(data.projection.rows[0]);zai.id='zai';zai.name={en:'ZCode',zh:'ZCode'};zai.vendorKey='glm';
 zai.accounts.forEach(a=>{a.subscriptionRef=null;a.accountLocator=null;});data.projection.rows.push(zai);
 data.details.publication={contractVersion:1,publicationId:'0123456789abcdef01234567',publishedAt:'2026-11-12T00:00:00Z',source:'client',truncated:false,models:[
  {id:'sol',name:'Sol 6.1',developerId:'openai',recommended:'medium',efforts:[effort('low',63.9,.13),effort('medium',69.8,.25,true),effort('high',72.8,.38),effort('xhigh',76,.63),effort('max',77.5,1.06)]},
  {id:'opus',name:'Opus 5.5',developerId:'anthropic',recommended:'medium',efforts:[effort('low',45.6,1.2),effort('medium',55.4,2.9,true),effort('high',58.1,3.95),effort('xhigh',60.1,7.5),effort('max',62.4,13)]},
  {id:'glm',name:'GLM-5.3',developerId:'zhipuai',recommended:'max',efforts:glmEfforts.map((e,i)=>effort(e,40+i,1+i,e==='max'))},
 ]};
 data.details.sessions=[
  {sessionRef:'0000000000000001',source:'codex',subscriptionRef:null,model:'sol',effort:'high',projectLabel:'modelPlans',lastObservedAt:'2026-10-20T14:05:00Z',state:'running',rate:null},
  {sessionRef:'0000000000000002',source:'claude',subscriptionRef:null,model:'opus',effort:'xhigh',projectLabel:'desktop',lastObservedAt:'2026-10-20T14:04:00Z',state:'running',rate:null},
  {sessionRef:'0000000000000003',source:'zcode',subscriptionRef:null,model:'glm',effort:'max',projectLabel:'modelPlans',lastObservedAt:'2026-10-20T14:03:00Z',state:'idle',rate:null},
 ];
 return data;
}
export async function openThrottles(page,{theme='night',tier='tall',height=890,glmEfforts}={}){
 await page.setViewportSize({width:636,height});
 await page.addInitScript(()=>{window.webkit={messageHandlers:{cockpit:{postMessage(){}}}};});
 await page.clock.setFixedTime(new Date('2026-10-20T14:05:00Z'));
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance:{...appearance,theme},shell:{...shell,tier},redBelow:25}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('display',{data:throttleData({glmEfforts})}))).toBe(true);
 await expect(page.locator('.fd-ch:not(.empty)')).toHaveCount(3);
 // D405: the code-drawn slots follow the travel's size; wait until they are drawn for the current one.
 await page.waitForFunction(()=>[...document.querySelectorAll('.fd-ch .fd-travel')].every(t=>{const s=t.querySelector('.fd-slotsvg');return s&&Math.abs(Number(s.getAttribute('height'))-t.offsetHeight)<1;}));
 await page.waitForFunction(()=>document.querySelectorAll('.fd-cap').length&&[...document.querySelectorAll('.fd-cap')].every(c=>!c.getAnimations().length));
 return {send,receive};
}
const centres=page=>page.locator('.fd-ch:not(.empty)').evaluateAll(list=>list.map(ch=>{const mid=e=>{const r=e.getBoundingClientRect(),cs=getComputedStyle(e),t=new DOMMatrix(cs.transform).c||0,oy=parseFloat((cs.transformOrigin||'0 0').split(' ')[1])||0;return r.left+r.width/2-(r.height/2-oy)*t;};
 return {name:ch.querySelector('.st-name').textContent,column:mid(ch),slot:mid(ch.querySelector('.fd-slot')),lever:mid(ch.querySelector('.fd-cap')),strip:mid(ch.querySelector('.fd-strip')),frame:ch.querySelector('.fd-cap').dataset.frame};}));
// The vertical centre of a level label (Max .. Low) beside the travels: the detent rows.
const row=(page,level)=>page.locator(`.sc-l[data-level="${level}"]`).first().evaluate(e=>{const r=e.getBoundingClientRect();return r.top+r.height/2;});
// B7: the cap is sheared about its grip row, so its box middle moves; x is the tile's centre line at that grip row (the unsheared x).
const box=locator=>locator.evaluate(e=>{const r=e.getBoundingClientRect(),cs=getComputedStyle(e),t=new DOMMatrix(cs.transform).c||0,oy=parseFloat((cs.transformOrigin||'0 0').split(' ')[1])||0;return {x:r.left+r.width/2-(r.height/2-oy)*t,y:r.top+r.height/2,top:r.top,bottom:r.bottom,width:r.width,height:r.height};});
const channel=(page,i)=>page.locator('.fd-ch:not(.empty)').nth(i);
// D405 (owner 11-24): the slot is code-drawn on the tilted lever face, so its centre line leans for the outer columns. The
// centre x of a column's slot at page row y, read from the drawn slot polygon.
const slotLine=(ch,y)=>ch.evaluate((ch,y)=>{const core=ch.querySelector('.fd-slotsvg .sl-core'),tb=ch.querySelector('.fd-travel').getBoundingClientRect();
 const p=core.getAttribute('points').trim().split(/\s+/).map(s=>s.split(',').map(Number)),f=(y-tb.top-p[0][1])/(p[3][1]-p[0][1]);
 return tb.left+((p[0][0]+(p[3][0]-p[0][0])*f)+(p[1][0]+(p[2][0]-p[1][0])*f))/2;},y);
// The lever frame a level shows (Low 0 .. Max 32) on the tilted face's detent row.
const frameFor=level=>String(Math.round((1-levelK(level))*32));

for(const theme of ['night','day'])for(const [tier,height] of [['tall',890]])
 test(`G3-92 every lever sits on its slot centre in its column (${theme}, ${tier})`,async({page})=>{
  await openThrottles(page,{theme,tier,height});
  const list=await centres(page);
  expect(list.map(c=>c.name)).toEqual(['Sol 6.1','Opus 5.5','GLM-5.3']);
  // the real lever is the baked frame of the current effort on its detent row: High, XHigh, Max (Max 32)
  expect(list.map(c=>c.frame)).toEqual([frameFor('High'),frameFor('XHigh'),'32']);
  for(const [i,c] of list.entries()){
   const ch=channel(page,i),low=await row(page,'Low');
   expect(Math.abs(c.lever-await slotLine(ch,await grip(ch))),c.name+' lever on the slot line at its row').toBeLessThanOrEqual(.5);
   expect(Math.abs(await slotLine(ch,low)-c.column),c.name+' slot near end vs column').toBeLessThanOrEqual(.5);
   expect(Math.abs(c.column-c.strip),c.name+' column vs LCD').toBeLessThanOrEqual(.5);
  }
 });

// G3-92 (owner 11-12: the blue trial ghost grip looked off-centre in the GLM column): a trial in each column in turn, GLM with
// two efforts so it can show one; the ghost grip, the lever and the slot share the column centre.
for(const theme of ['night','day'])for(const [tier,height] of [['tall',890]])
 test(`G3-92 every trial ghost grip sits on its slot centre in its column (${theme}, ${tier})`,async({page})=>{
  await openThrottles(page,{theme,tier,height,glmEfforts:['high','max']});
  for(const [i,trial] of [[0,'Med'],[1,'High'],[2,'High']]){
   const ch=channel(page,i),slider=ch.locator('[role=slider]');await slider.focus();await page.keyboard.press('ArrowDown');
   await expect(slider).toHaveAttribute('aria-valuetext',trial);await expect(ch.locator('.fd-ghost')).toBeVisible();
   await expect.poll(async()=>Math.abs((await box(ch.locator('.fd-ghost'))).y-await row(page,trial))).toBeLessThanOrEqual(1);
   const [ghost,lever,column]=await Promise.all(['.fd-ghost','.fd-cap'].map(s=>box(ch.locator(s))).concat(box(ch)));
   for(const [name,x,y] of [['ghost',ghost.x,ghost.y],['lever',lever.x,await grip(ch)],['column',column.x,await row(page,'Low')]])expect(Math.abs(x-await slotLine(ch,y)),`column ${i} ${name} vs slot line`).toBeLessThanOrEqual(.5);
  }
 });

// B7 ghost lever (owner 11-29): at every trial row, in every slot, the ghost grip's centre lies on the drawn slot line (1 px), and the
// ghost rod meets the real lever's pivot point: its end is on the pivot row at the x of the lever's own row (the baked arm's end).
for(const theme of ['night','day'])
 test(`B7 the ghost grip is centred on the slot line at every trial row in every slot (${theme})`,async({page})=>{
  await openThrottles(page,{theme,tier:'tall',height:890,glmEfforts:['low','medium','high','xhigh','max']});
  await page.locator('.fd-ghost').evaluateAll(g=>g.forEach(e=>e.style.setProperty('transition','none','important')));
  for(let i=0;i<3;i++){
   const ch=channel(page,i),slider=ch.locator('[role=slider]');await slider.focus();
   let seen=0;
   for(const key of ['ArrowUp','ArrowUp','ArrowUp','ArrowUp','ArrowDown','ArrowDown','ArrowDown','ArrowDown','ArrowDown','ArrowDown','ArrowDown','ArrowDown']){
    await page.keyboard.press(key);
    if(!await ch.locator('.fd-ghost').isVisible())continue;
    await page.waitForTimeout(60);
    const ghost=await box(ch.locator('.fd-ghost'));seen++;
    expect(Math.abs(ghost.x-await slotLine(ch,ghost.y)),`slot ${i} ghost on the slot line`).toBeLessThanOrEqual(1);
    expect(Math.abs(ghost.width-37*TALL_U),`slot ${i} ghost is the W74 grip size`).toBeLessThanOrEqual(.5);
   }
   expect(seen,`slot ${i} showed ghosts`).toBeGreaterThan(2);
   await page.keyboard.press('Escape');
  }
 });

// B7 real lever perspective (owner 11-29): the real lever follows the slanted slot at EVERY effort in EVERY slot: its grip centre and the
// pivot end of its baked arm (tile x = middle, the slot-centre pivot row) both lie on the drawn slot line within 1 px. The baked arm is
// vertical in the sprite, so the cap is sheared about its grip centre by the slot's slope; without that the arm's pivot end is up to 2 px
// off the line in the outer slots (the long Low and Max arms).
for(const theme of ['night','day'])
 test(`B7 the real lever grip and arm lie on the slot line at every effort in every slot (${theme})`,async({page})=>{
  const {send,receive}=await openThrottles(page,{theme});
  for(const eff of ['low','medium','high','xhigh','max']){
   const data=throttleData({glmEfforts:['low','medium','high','xhigh','max']});data.details.sessions.forEach(x=>{x.effort=eff;});
   expect(await receive(send('display',{data}))).toBe(true);
   await page.waitForFunction(()=>[...document.querySelectorAll('.fd-cap')].every(c=>!c.getAnimations().length));
   for(let i=0;i<3;i++){
    const ch=channel(page,i);
    const m=await ch.locator('.fd-cap').evaluate(c=>{const b=c.getBoundingClientRect(),cs=getComputedStyle(c),mat=new DOMMatrix(cs.transform),oy=parseFloat(cs.transformOrigin.split(' ')[1]),u=b.height/134,t=mat.c;
     const layoutX=b.left+b.width/2-(b.height/2-oy)*t; // the skew moves the box's middle by (middle row - origin row) x tan
     return {top:b.top,u,oy,t,layoutX,frame:Number(c.dataset.frame)};});
    const gripX=m.layoutX,gripY=m.top+m.oy,pivotY=m.top+65*m.u,pivotX=m.layoutX+(65*m.u-m.oy)*m.t;
    expect(Math.abs(gripX-await slotLine(ch,gripY)),`slot ${i} ${eff} grip on the slot line`).toBeLessThanOrEqual(1);
    expect(Math.abs(pivotX-await slotLine(ch,pivotY)),`slot ${i} ${eff} arm pivot end on the slot line`).toBeLessThanOrEqual(1);
   }
  }
 });

test('G3-92 a Max-only model shows no ghost: keys, drag and label clicks all land on its one effort',async({page})=>{
 await openThrottles(page);
 const glm=channel(page,2),slider=glm.locator('[role=slider]');await slider.focus();
 for(const key of ['ArrowDown','ArrowUp'])await page.keyboard.press(key);
 await expect(slider).toHaveAttribute('aria-valuetext','Max');await expect(glm.locator('.fd-ghost')).toBeHidden();await expect(glm.locator('.fd-tline')).toBeHidden();
});

// D419/D433 (measured on the direction 06 prototype): this fixture has one bank, so the lever tier runs to the column bottom and the
// travel is .7353 of the tier plus 16 px (u = (travel - 16)/97): tall tier .501 x 257 px.
const TALL_U=.7353*.5*257/97;   // D485: the lever tier starts at half the column (was .499)
for(const [tier,height,u] of [['tall',890,TALL_U]])
 test(`CKP-FAD-24 the baked throttle is drawn per theme at the travel's scale (${tier})`,async({page})=>{
  const {send,receive}=await openThrottles(page,{tier,height});
  const sol=channel(page,0),lever=await box(sol.locator('.fd-cap'));
  expect(await sol.locator(".fd-cap").evaluate(e=>e.offsetWidth)).toBeCloseTo(64*u,0);expect(lever.height).toBeCloseTo(134*u,1);
  // the grip of the baked lever sits on its detent row (Max 16.5 u .. Low 113.5 u inside the frame)
  expect(Math.abs(await grip(sol)-await row(page,'High'))).toBeLessThanOrEqual(.6);
  // D405: the slot is code-drawn; no plate bitmap. The lever art follows the theme.
  const art=()=>sol.evaluate(ch=>['.fd-slot','.fd-cap'].map(s=>getComputedStyle(ch.querySelector(s)).backgroundImage));
  expect((await art()).join()).toMatch(/throttle\/lever-night\.png/);expect((await art()).join()).not.toMatch(/plate-/);
  await expect(sol.locator('.fd-slotsvg .sl-core')).toHaveCount(1);
  expect(await receive(send('appearance',{...appearance,theme:'day'}))).toBe(true);
  expect((await art()).join()).toMatch(/throttle\/lever-day\.png/);expect((await art()).join()).not.toMatch(/plate-/);
 });

test('CKP-FAD-24 the recommended effort is a small gold ★ tick on the slot scale',async({page})=>{
 await openThrottles(page);
 for(const [i,level] of [[0,'Med'],[1,'Med'],[2,'Max']]){
  const ch=channel(page,i),rec=await box(ch.locator('.fd-rec')),star=await box(ch.locator('.fd-rec .g-star')),slotX=await slotLine(ch,rec.y);
  expect(Math.abs(rec.y-await row(page,level)),'★ on the '+level+' row').toBeLessThanOrEqual(1);
  expect(rec.x-slotX).toBeGreaterThan(12);expect(rec.x-slotX).toBeLessThan(16);   // D405: just right of the grip (15.5 u), clear of the gap names
  expect(Math.abs(rec.width-3*TALL_U)).toBeLessThanOrEqual(.1);expect(star.width).toBeLessThanOrEqual(9);   // 3 u wide
  expect(await ch.locator('.fd-rec').evaluate(e=>getComputedStyle(e).backgroundColor)).toBe('rgb(212, 185, 148)');
 }
});

test('CKP-FAD-24/-17 a drag moves the blue ghost continuously and snaps it to the nearest effort; the lever stays',async({page})=>{
 await openThrottles(page);
 const sol=channel(page,0),travel=sol.locator('[role=slider]'),ghost=sol.locator('.fd-ghost'),line=sol.locator('.fd-tline'),lever=sol.locator('.fd-cap');
 const t=await box(travel),high=await row(page,'High'),med=await row(page,'Med'),low=await row(page,'Low');
 // the rod starts at the lever's pivot, the slot centre midway between the Max and Low rows (on the tilted face High sits just above it)
 const pivot=(await row(page,'Max')+low)/2;
 await expect(ghost).toBeHidden();await expect(line).toBeHidden();
 await page.mouse.move(t.x,high);await page.mouse.down();
 // between the detents the ghost follows the pointer (no snapping while dragging)
 const between=med+(low-med)*.7;await page.mouse.move(t.x,between,{steps:4});
 await expect(ghost).toBeVisible();expect(Math.abs((await box(ghost)).y-between)).toBeLessThanOrEqual(1);
 await expect(line).toBeHidden(); // option B: no ghost rod
 expect(await lever.getAttribute('data-frame')).toBe(frameFor('High'));
 await page.mouse.up();
 // released 70 % of the way to Low: the trial is Low, the ghost sits on the Low row and the real lever stays on High
 await expect(travel).toHaveAttribute('aria-valuetext','Low');await expect(travel).toHaveAttribute('data-trial','Low');await expect(travel).toHaveAttribute('data-lever','High');
 await expect.poll(async()=>Math.abs((await box(ghost)).y-low)).toBeLessThanOrEqual(1);
 expect(await lever.getAttribute('data-frame')).toBe(frameFor('High'));await expect(sol.locator('.cd-try')).toContainText('Low');
 await expect(line).toBeHidden();
 // dropping the ghost back on the real lever cancels the trial (CKP-FAD-17)
 const g=await box(ghost);await page.mouse.move(t.x,g.y);await page.mouse.down();await page.mouse.move(t.x,high+3,{steps:4});await page.mouse.up();
 await expect(travel).toHaveAttribute('data-trial','');await expect(ghost).toBeHidden();await expect(line).toBeHidden();await expect(travel).toHaveAttribute('aria-valuetext','High');
});

test('CKP-FAD-24 a release snaps only to efforts the model has (GLM has Max only)',async({page})=>{
 await openThrottles(page);
 const glm=channel(page,2),travel=glm.locator('[role=slider]'),t=await box(travel);
 await page.mouse.move(t.x,await row(page,'Max'));await page.mouse.down();await page.mouse.move(t.x,await row(page,'Low'),{steps:4});
 await expect(glm.locator('.fd-ghost')).toBeVisible();await page.mouse.up();
 await expect(travel).toHaveAttribute('aria-valuetext','Max');await expect(travel).toHaveAttribute('data-trial','');await expect(glm.locator('.fd-ghost')).toBeHidden();
});

test('CKP-FAD-12 the real lever glides through the baked frames when the current effort changes',async({page})=>{
 const {send,receive}=await openThrottles(page);
 const lever=channel(page,0).locator('.fd-cap'),data=throttleData();data.details.sessions[0].effort='low';
 expect(await lever.getAttribute('data-frame')).toBe('16');
 // Deterministic: the glide is a CSS transition of --fd-frame. Deliver the display and capture the transition in the SAME task (it is
 // still running there, however slow the runner is), pause it and drive its clock by hand: start, end and a monotonic path.
 const raw=send('display',{data});
 const path=await lever.evaluate((e,raw)=>{
  const ok=window.modelPlanCockpit.receive(raw);
  const glides=e.getAnimations().filter(a=>a.transitionProperty==='--fd-frame');
  if(glides.length!==1)return {ok,glides:glides.length};
  const [glide]=glides;glide.pause();const span=glide.effect.getComputedTiming().endTime;
  const frames=[0,.1,.25,.5,.75,.9,1].map(f=>{glide.currentTime=f*span;return Number(getComputedStyle(e).getPropertyValue('--fd-frame').trim());});
  glide.finish();
  return {ok,glides:1,span,frames,end:Number(getComputedStyle(e).getPropertyValue('--fd-frame').trim())};
 },raw);
 expect(path.ok).toBe(true);
 expect(path.glides,'one --fd-frame transition on the lever').toBe(1);
 expect(path.span,'the glide takes time').toBeGreaterThan(0);
 expect(path.frames[0],'starts on the old High frame').toBe(16);
 expect(path.frames.at(-1),'ends on the Low frame').toBe(0);
 expect(path.end).toBe(0);
 for(let i=1;i<path.frames.length;i++)expect(path.frames[i],'monotonic glide '+path.frames).toBeLessThanOrEqual(path.frames[i-1]);
 expect(path.frames.some(f=>f>0&&f<16),'intermediate frames '+path.frames).toBe(true);
 expect(await lever.getAttribute('data-frame')).toBe('0');
});

// G3-92 (owner 11-12): detent -> y is one mapping from the effort NAME on the full Low..Max scale, for the lever, the ghost and the
// rod. GLM (Low + Max) with the lever on Max and a trial on Low: the rod starts at the lever's grip edge (the Max detent) and
// ends on the ghost, which sits exactly on the Low row. The old art hid the rod's top under the lever's baked handle (it looked
// like it started at XHigh). Also: unknown current (lever on the ★ row), a 3-effort model, 1x and 2x.
// The lever's grip centre: its baked tile is fixed, the grip moves inside it by frame (Max 32 at 16.5 u .. Low 0 at 113.5 u).
const grip=async ch=>{const b=await box(ch.locator('.fd-cap')),f=Number(await ch.locator('.fd-cap').getAttribute('data-frame')),u=b.height/134;return b.top+(16.5+97*(1-f/32))*u;};
const scaleRows=async page=>Object.fromEntries(await Promise.all(['Low','Med','High','XHigh','Max'].map(async l=>[l,await row(page,l)])));
for(const theme of ['night','day'])for(const dsf of [1,2])for(const [tier,height] of [['tall',890]])
 test(`G3-92 detent rows are one mapping for lever, ghost and rod; axis shared (${theme}, ${dsf}x, ${tier})`,async({browser})=>{
  const ctx=await browser.newContext({deviceScaleFactor:dsf,baseURL:origin});
  try {
   const page=await ctx.newPage();
   await openThrottles(page,{theme,tier,height,glmEfforts:['low','max']});
   // This matrix checks final geometry; the glide is covered separately above.
   await page.locator('.fd-ghost').evaluateAll(ghosts=>ghosts.forEach(ghost=>ghost.style.setProperty('transition','none','important')));
   const rows=await scaleRows(page);
   // Sol (index 0): lever High, trial Max (rod above the lever). GLM (index 2): lever Max, trial Low (rod down to Low).
   for(const [i,keys,from,to] of [[0,['ArrowUp','ArrowUp'],'High','Max'],[2,['ArrowDown'],'Max','Low']]){
    const ch=channel(page,i),slider=ch.locator('[role=slider]');await slider.focus();for(const k of keys)await page.keyboard.press(k);
    await expect(slider).toHaveAttribute('aria-valuetext',to);await expect(slider).toHaveAttribute('data-lever',from);
    await expect.poll(async()=>Math.abs((await box(ch.locator('.fd-ghost'))).y-rows[to]),{timeout:15000}).toBeLessThanOrEqual(.6);
    const lever=await box(ch.locator('.fd-cap')),ghost=await box(ch.locator('.fd-ghost'));
    // option B (owner 11-29): no ghost rod
    await expect(ch.locator('.fd-tline')).toBeHidden();
    expect(Math.abs(await grip(ch)-rows[from]),'lever grip on its own detent row').toBeLessThanOrEqual(.6);
    // D405: every part sits on the (tilted-face) slot line at its own row
    for(const [name,x,y] of [['ghost',ghost.x,ghost.y],['lever',lever.x,await grip(ch)]])expect(Math.abs(x-await slotLine(ch,y)),name+' on the slot line').toBeLessThanOrEqual(.5);
   }
  } finally { await ctx.close(); }
 });

// Unknown current: no session, so the lever rests on the ★ row; a trial on another effort still lands on that effort's row.
test('G3-92 unknown current: the lever is on the ★ row and the ghost on the trial effort row',async({page})=>{
 const {send,receive}=await openThrottles(page);
 const data=throttleData();data.details.sessions=[];expect(await receive(send('display',{data}))).toBe(true);
 await expect(page.locator('.fd-ch:not(.empty)')).toHaveCount(3);
 const rows=await scaleRows(page);
 for(const [i,star] of [[0,'Med'],[1,'Med'],[2,'Max']]){
  const ch=channel(page,i);await expect.poll(async()=>Math.abs(await grip(ch)-rows[star])).toBeLessThanOrEqual(.6);
  const slider=ch.locator('[role=slider]');await slider.focus();await expect(slider).toHaveAttribute('data-lever',star);
  if(i<2){await page.keyboard.press('ArrowUp');await expect.poll(async()=>Math.abs((await box(ch.locator('.fd-ghost'))).y-rows.High)).toBeLessThanOrEqual(.6);}
 }
});
