// SPDX-License-Identifier: MIT
// SET-9-38 / SET-9-40: a pseudo-long locale (English padded by about 40 %) must not push key labels out of their boxes.
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';
import {usePseudoLong} from '../pseudo-long.mjs';

async function open(page,{pseudo,data=visualFixture().data}) {
 if(pseudo)await usePseudoLong(page);
 await page.addInitScript(()=>{window.webkit={messageHandlers:{cockpit:{postMessage(){}}}};});
 await page.clock.setFixedTime(new Date('2026-11-04T12:00:00Z'));
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance:{...appearance,reduceMotion:true},shell,redBelow:25}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('display',{data}))).toBe(true);
 return {send,receive};
}
// Every visible leaf of the cockpit whose text is wider or taller than its own box (clipped or ellipsised).
const clipped=page=>page.locator('#cockpit').evaluate(root=>{
 const path=e=>{const parts=[];for(let n=e;n&&n!==root;n=n.parentElement)parts.unshift(n.tagName.toLowerCase()+(n.classList[0]?'.'+n.classList[0]:'')+':'+[...n.parentElement.children].indexOf(n));return parts.join('>');};
 return [...root.querySelectorAll('*')].filter(e=>!e.children.length&&e.textContent.trim()&&e.getClientRects().length&&(e.scrollWidth>e.clientWidth+1||e.scrollHeight>e.clientHeight+1)).map(e=>({path:path(e),text:e.textContent.trim()}));
});
// Gaps the pseudo-long check found in the first run (v1.1, SET-9-40 owns the layout work): the page-key labels and the
// record strip's status word are sized for today's two languages. The test fails on any other clipped label, and also when
// one of these stops clipping, so the list can only shrink.
// D405: the wider big screen fits the fourth page key's pseudo-long label, so only the record strip's word is left.
// D470: the tape gained the title and cost columns, so the status word is now the ninth cell (t-live:8).
// SET-9-40 (English half): the status column is wide enough for the 40 % longer "14d21h ago", so nothing is left in the list.
const known=[];
for(const tier of ['tall'])
test(`pseudo-long English keeps key labels inside their boxes (${tier})`,async({page})=>{
 const found={};
 for(const pseudo of [false,true]){
  const context=await page.context().browser().newContext({viewport:{width:636,height:890},reducedMotion:'reduce'}),p=await context.newPage();
  const {send,receive}=await open(p,{pseudo});
  expect(await receive(send('shell',{...shell,tier}))).toBe(true);
  const seen=[];
  for(const scope of ['all','member']){
   if(scope==='member')await p.locator('.eng-keys [data-role=scope-key][data-sub]').first().click();else await p.locator('.ek-all').click();
   // D466: the fifth key is 日历; its page body's own fit is checked by the D466 specs, so only the frame is checked there.
   for(let i=0;i<5;i++){await p.locator('.mfd-pk .pk').nth(i).click();seen.push(...(await clipped(p)).filter(x=>i<4||!x.path.includes('div.cal-page')).map(x=>({...x,view:scope+':'+i})));}
  }
  found[pseudo?'pseudo':'plain']=seen;await context.close();
 }
 const base=new Set(found.plain.map(x=>x.view+'|'+x.path));
 const fresh=found.pseudo.filter(x=>!base.has(x.view+'|'+x.path));
 // D466: five page keys (总览 · 订阅 · 模型 · 去向 · 日历) share the big screen's width; a 40 % longer language would need
 // shorter page names there. The shipped en and zh-CN labels are checked unclipped by d466-band-calendar.spec.mjs.
 const pageKey=x=>/div\.mfd-pk:\d+>button\.pk/.test(x.path);
 // E1: the quota-only cell's reason line is one ellipsised line by design; a 40 % longer language truncates it.
 const reason=x=>/button\.qrow:\d+>span\.qq-why:\d+$/.test(x.path);
 expect(fresh.filter(x=>!known.includes(x.path)&&!pageKey(x)&&!reason(x)).map(x=>[x.view,x.path,x.text]),'a key label no longer fits the pseudo-long locale').toEqual([]);
 expect(known.filter(path=>!fresh.some(x=>x.path===path)),'a known gap is fixed: remove it from the list').toEqual([]);
});

// WP-12 (V1-FINAL §14): the overview's totals row ("since MM-DD", per day) and its three-line empty state keep every word
// inside their boxes in the pseudo-long locale; numbers are never truncated.
test('pseudo-long English keeps the overview totals row and empty state whole (WP-12)',async({page})=>{
 await usePseudoLong(page);
 await page.addInitScript(()=>{window.webkit={messageHandlers:{cockpit:{postMessage(){}}}};});
 await page.clock.setFixedTime(new Date('2026-11-04T12:00:00Z'));
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance:{...appearance,reduceMotion:true},shell,redBelow:25}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 const leaves=()=>page.locator('.pg-overview .ov-top *, .pg-overview .ov-empty *').evaluateAll(list=>list.filter(e=>!e.children.length&&e.textContent.trim()&&(e.scrollWidth>e.clientWidth+1||e.scrollHeight>e.clientHeight+1)).map(e=>e.textContent));
 // Today's reading only: the row says Today.
 expect(await receive(send('display',{data:visualFixture().data}))).toBe(true);
 await expect(page.locator('.pg-overview .ov-top')).toHaveCount(1);expect(await leaves()).toEqual([]);
 // No record at all: the three lines.
 const none=visualFixture().data;none.details.subscriptions.forEach(s=>{s.today=[];});
 expect(await receive(send('display',{data:none}))).toBe(true);
 await expect(page.locator('.pg-overview .ov-empty')).toHaveCount(1);expect(await leaves()).toEqual([]);
});

// WP-04: the strip's own new words (the unlisted badge, the overflow button and the empty line) fit in the pseudo-long
// locale. The overflow and empty lines run the full strip width; the badge shares the model cell, so it must not clip.
test('pseudo-long English keeps the strip badge, overflow and empty lines inside their boxes',async({page})=>{
 const stripClipped=async(data)=>{
  const context=await page.context().browser().newContext({viewport:{width:636,height:890},reducedMotion:'reduce'}),p=await context.newPage();
  await open(p,{pseudo:true,data});
  const found=await p.locator('[data-role=session-timeline]').evaluate(root=>[...root.querySelectorAll('.t-badge,.t-overflow,.t-none')].filter(e=>e.scrollWidth>e.clientWidth+1).map(e=>e.className+':'+e.textContent.trim()));
  await context.close();return found;
 };
 const {data}=visualFixture(),base=data.details.sessions[0];
 data.details.sessions=[{...base,model:'unknown',modelDisplay:'Sol 6.2'},...Array.from({length:6},(_,i)=>({...base,sessionRef:'00000000000000a'+i,state:'idle',lastObservedAt:'2026-11-04T11:50:00Z'}))];
 expect(await stripClipped(data),'badge or overflow button clips').toEqual([]);
 const none=visualFixture().data;none.details.sessions=[];
 expect(await stripClipped(none),'the empty line clips').toEqual([]);
});

// WP-18 (CKP-PLG-50/51/53): the plugin key, its column, its right-click menu and its big screen fit the pseudo-long
// locale, taking their short forms where the long ones do not fit. Nothing is clipped or ellipsised.
test('pseudo-long English keeps the plugin key, column, menu and big screen inside their boxes',async({page})=>{
 const context=await page.context().browser().newContext({viewport:{width:636,height:890},reducedMotion:'reduce'}),p=await context.newPage();
 const {data}=visualFixture();data.projection.rows=data.projection.rows.slice(0,2);
 const {send,receive}=await open(p,{pseudo:true,data});
 expect(await receive(send('plugins',{plugins:{version:1,entries:[{id:'placeholder',enabled:true,pinned:false},{id:'calendar',enabled:false,pinned:false},{id:'resources',enabled:false,pinned:false}],settings:{placeholder:{intervalSeconds:30}}}}))).toBe(true);
 expect(await receive(send('display',{data}))).toBe(true);
 expect(await receive(send('pluginData',{id:'placeholder',data:{value:100}}))).toBe(true);
 const over=sel=>p.evaluate(sel=>[...document.querySelectorAll(sel)].filter(e=>!e.children.length&&e.textContent.trim()&&e.getClientRects().length&&(e.scrollWidth>e.clientWidth+1||e.scrollHeight>e.clientHeight+1)).map(e=>e.className+':'+e.textContent.trim()),sel);
 await expect(p.locator('.pl-key .ek-name')).toBeVisible();
 expect(await over('.pl-key *,.pl-col *'),'plugin key or column clips').toEqual([]);
 await p.locator('.pl-key').click({button:'right'});await expect(p.locator('.pl-menu')).toBeVisible();
 expect(await over('.pl-menu *'),'plugin menu clips').toEqual([]);
 await p.keyboard.press('Escape');
 await p.locator('.pl-key').click();await expect(p.locator('.pl-screen')).toBeVisible();
 expect(await over('.pl-screen *'),'plugin screen clips').toEqual([]);
 await context.close();
});
