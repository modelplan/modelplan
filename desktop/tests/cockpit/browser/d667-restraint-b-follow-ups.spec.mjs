// SPDX-License-Identifier: MIT
// D667 part B review follow-ups (ghglm-1656-2, -3, -4) on the built page through its normal bridge, synthetic data only.
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';

const NOW=Date.parse('2026-11-16T12:00:00Z'),ago=n=>new Date(NOW-n*60000).toISOString();
async function open(page,{running=0,theme='night',profile='open'}={}){
 await page.addInitScript(()=>{window.sent=[];window.webkit={messageHandlers:{cockpit:{postMessage(raw){window.sent.push(typeof raw==='string'?JSON.parse(raw):raw);}}}};});
 await page.clock.setFixedTime(new Date(NOW));
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 const {data}=visualFixture();
 data.details.sessions=Array.from({length:running},(_,i)=>({sessionRef:String(i+1).padStart(16,'0'),source:'claude-code',subscriptionRef:null,model:'Opus 5.5',effort:'high',projectLabel:'p'+i,projectState:'named',lastObservedAt:ago(0),state:'running',rate:50,startedAt:ago(20),observedTotalTokens:1000}));
 expect(await receive(send('load',{appearance:{...appearance,theme,reduceMotion:true},shell:{...shell,profile},redBelow:25}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('plugins',{plugins:{version:1,entries:[{id:'resources',enabled:true,pinned:false}],settings:{}}}))).toBe(true);
 expect(await receive(send('display',{data}))).toBe(true);
 await page.waitForTimeout(150);
 return send;
}
const rect=(page,sel)=>page.evaluate(s=>{const r=document.querySelector(s).getBoundingClientRect();return {top:r.top,bottom:r.bottom,height:r.height};},sel);

// ghglm-1656-2. Invariant: collapsing the session strip never crops, moves or distorts the hull art; the plates keep their
// frame whatever the strip's line count.
for(const theme of ['night','day'])for(const profile of ['open','closed'])
 test(`D667 the hull plates keep their geometry when the strip collapses (${theme}, ${profile})`,async({page})=>{
  const seen=[];const crops='/mnt/dev-data/exchange/restraint-1209/part-b';
  for(const running of [0,1,5]){
   await open(page,{running,profile,theme});
   const lines=await page.locator('[data-role=session-timeline] .t-observed, [data-role=session-timeline] .t-idle, [data-role=session-timeline] > *').count();
   const tape=await rect(page,'.ck-tape');
   const hull={};for(const k of ['record','lower','cone','upper'])hull[k]=await rect(page,'.ck-shell .hull-'+k);
   if(process.env.PLATE_SHOTS)await page.screenshot({path:`${crops}/plate-${process.env.PLATE_SHOTS}-${theme}-${profile}-${running}.png`,clip:{x:0,y:profile==='open'?640:420,width:636,height:250}});
   seen.push({running,tape:tape.height,lines,hull});
  }
  expect(new Set(seen.map(s=>Math.round(s.tape))).size,'the strip really changes height').toBeGreaterThan(1);
  for(const s of seen){
   // the shipped night skin hides the record plate (web/cockpit.css); were it shown, it keeps its 94 px art height
   if(s.hull.record.height)expect(s.hull.record.height,'the record plate keeps the art height').toBeGreaterThanOrEqual(94);
   for(const k of Object.keys(s.hull))expect(s.hull[k],`${k} plate at ${s.running} running`).toEqual(seen[0].hull[k]);
  }
 });

// ghglm-1656-3. Invariant: the hover bar never covers content of the screen under it.
test('D667 the Resources screen keeps its bottom line free for the hover bar',async({page})=>{
 const send=await open(page);
 const GB=1024**3,T0=Date.UTC(2026,10,19,12),samples=[0,1,2,3,4].map(i=>({t:T0+i*5000,cpuUser:30+i*2,cpuSystem:5,load:2.4,memTotal:32*GB,memApp:Math.round(27*GB),memWired:Math.round(3*GB),memCompressed:Math.round(1.4*GB),memCached:Math.round(2*GB),memFree:Math.round(GB),swapUsed:Math.round(.8*GB),pressure:'warn',diskTotal:Math.round(494*GB),diskFree:Math.round(72*GB),netIn:139000,netOut:41000}));
 expect(await page.evaluate(raw=>window.modelPlanCockpit.receive(raw),send('pluginData',{id:'resources',data:{samples}}))).toBe(true);
 await page.locator('.eng-keys .pl-key[data-plugin="resources"]').click();
 await expect(page.locator('.pl-screen[data-plugin="resources"] .pl-draw-chart')).toHaveCount(1);await page.waitForTimeout(250);
 await page.locator('[data-role=screen] .mfd-screen').hover();const bar=page.locator('[data-role=screen] .mfd-ok');
 expect(await bar.count(),'Resources has a bar').toBe(1);
 await expect.poll(()=>bar.evaluate(e=>getComputedStyle(e).opacity)).toBe('1');
 const gap=await page.evaluate(()=>{
  const b=document.querySelector('[data-role=screen] .mfd-ok').getBoundingClientRect(),host=document.querySelector('.pl-screen[data-plugin="resources"]');
  let low=0;for(const e of host.querySelectorAll('[data-card],[data-row],.pl-draw-chart text')){const r=e.getBoundingClientRect();if(r.width&&r.height)low=Math.max(low,r.bottom);}
  return {gap:b.top-low,rows:host.querySelectorAll('[data-card],[data-row]').length};
 });
 expect(gap.rows,'the rows are drawn').toBeGreaterThan(0);
 expect(gap.gap,'the last row ends above the bar').toBeGreaterThanOrEqual(0);
});

// ghglm-1656-4. Invariant: the bare digits open the five views, and V switches the overview chart, only where a shortcut
// is meant: not in a text field, not with a modifier (⌘V is paste), not on other pages (V).
const tabs=['overview','sub','tune','where','calendar'];
const pressed=page=>page.evaluate(()=>[...document.querySelectorAll('.mfd-pk [data-role=page-key][data-mfd^="page:"]')].filter(k=>k.getAttribute('aria-pressed')==='true'||k.classList.contains('on')).map(k=>k.dataset.mfd.slice(5)));
test('D667 bare 1-5 open the five views',async({page})=>{
 await open(page);
 for(const [i,id] of tabs.entries()){await page.keyboard.press(String(i+1));await expect.poll(()=>pressed(page),`key ${i+1}`).toEqual([id]);}
 await page.keyboard.press('1');await expect.poll(()=>pressed(page)).toEqual(['overview']);
});
test('D667 bare digits and V leave text fields and modified keys alone',async({page})=>{
 await open(page);
 await page.evaluate(()=>{const i=document.createElement('input');i.id='probe';document.body.append(i);i.focus();});
 await page.keyboard.press('3');await page.keyboard.press('v');
 expect(await pressed(page)).toEqual(['overview']);
 expect(await page.inputValue('#probe')).toBe('3v');
 await page.evaluate(()=>document.activeElement.blur());
 const chart=()=>page.locator('.pg-overview').evaluate(e=>e.innerHTML.length+':'+(e.querySelector('svg.ov-chart')?.outerHTML.length??0)+':'+e.querySelectorAll('.ov-grid,.ov-cell').length);
 const before=await chart();
 await page.keyboard.press('Meta+v');expect(await chart(),'cmd-V does nothing').toBe(before);
 await page.keyboard.press('v');await expect.poll(chart,'V swaps bars and grid').not.toBe(before);
 await page.keyboard.press('v');await expect.poll(chart,'V swaps back').toBe(before);
 await page.keyboard.press('2');await expect.poll(()=>pressed(page)).toEqual(['sub']);
 const other=await page.locator('.mfd-screen').innerHTML();
 await page.keyboard.press('v');expect(await page.locator('.mfd-screen').innerHTML(),'V does nothing off the overview').toBe(other);
});
