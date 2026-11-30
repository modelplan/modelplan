// SPDX-License-Identifier: MIT
// D467 (master spec §6.1 tape, C10 help map): the record strip with nothing running reads the header "Nothing running · recent"
// over the last-seen sessions in ink-3; the Option help map names the lamp. D505 (2026-11-30): the live fader lamp is the pale LCD ink
// (white-cyan) again, not teal and never a subscription brand colour. Both languages, the 636x890 layout, built page.
// Owner decision D277 (2026-11-16): CKP-STRIP-09 / CKP-STRIP-16 / CKP-STRIP-17 on the built page through its normal
// bridge, with synthetic data only. A strip line reads chip · tool · project · model + effort · elapsed · tokens · right
// end; the right end is "● 58 t/s" with the cursor while running, "6m ago" when idle. The strip is "now".
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';

const NOW=Date.parse('2026-11-16T12:00:00Z'),ago=n=>new Date(NOW-n*60000).toISOString();
async function open(page,data){
 await page.addInitScript(()=>{window.__events=[];window.webkit={messageHandlers:{cockpit:{postMessage(v){window.__events.push(typeof v==='string'?JSON.parse(v):v);}}}};});
 await page.clock.setFixedTime(new Date(NOW));
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance,shell,redBelow:25}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('display',{data}))).toBe(true);
 return {send,receive};
}
function stripData(){
 const {data}=visualFixture();
 data.details.sessions=[
  {sessionRef:'0000000000000001',source:'claude-code',subscriptionRef:null,model:'Opus 5.5',effort:'high',projectLabel:'modelplans.ai',projectState:'named',lastObservedAt:ago(0),state:'running',rate:61.2,startedAt:ago(42),observedTotalTokens:310000},
  {sessionRef:'0000000000000002',source:'codex',subscriptionRef:null,model:'unknown',effort:'medium',projectLabel:'cli',projectState:'named',lastObservedAt:ago(6),state:'idle',rate:40,startedAt:ago(31),observedTotalTokens:96000},
  {sessionRef:'0000000000000003',source:'codex',subscriptionRef:null,model:'Sol 6.1',effort:null,projectLabel:'desktop',projectState:'named',lastObservedAt:ago(0),state:'running',rate:null},
 ];
 return data;
}

for(const [locale,head] of [['en','Nothing running · recent'],['zh-CN','现在没有会话在跑 · 最近']])
test(`D467 tape: idle header over last-seen sessions in ink-3, running sessions first (${locale})`,async({page})=>{
 await page.setViewportSize({width:636,height:890});
 const data=stripData();data.details.sessions.forEach(s=>{s.state='idle';});
 const {send,receive}=await open(page,data);
 expect(await receive(send('appearance',{...appearance,locale}))).toBe(true);
 const tape=page.locator('.ck-tape');
 await expect(tape.locator('.t-head')).toHaveText(head);
 await expect(tape.locator('.t-observed')).toHaveCount(3);
 const first=await tape.locator('.t-head').evaluate(e=>e.nextElementSibling.dataset.state);expect(first).toBe('idle');
 const [muted,row]=await tape.evaluate(t=>[getComputedStyle(t.querySelector('.t-head')).color,getComputedStyle(t.querySelector('.t-observed')).color]);
 expect(row,'idle rows share the header ink-3').toBe(muted);
 // The header takes one of the five lines: five lines hold it and four rows; the overflow line counts the rest.
 for(let i=4;i<=8;i++)data.details.sessions.push({...data.details.sessions[0],sessionRef:'000000000000000'+i,state:'idle',lastObservedAt:ago(i)});
 expect(await receive(send('display',{data}))).toBe(true);
 await expect(tape.locator('.t-head')).toHaveCount(1);
 expect(await tape.locator('.tl').count(),'header + rows + overflow stay within the strip').toBeLessThanOrEqual(5);
 // One running session: no header, the running line leads.
 const run=stripData();
 expect(await receive(send('display',{data:run}))).toBe(true);
 await expect(tape.locator('.t-head')).toHaveCount(0);
 await expect(tape.locator('.t-observed').first()).toHaveAttribute('data-state','running');
});

test('D505 the live fader lamp is the pale LCD ink, not teal and not a subscription colour',async({page})=>{
 await page.setViewportSize({width:636,height:890});
 const {receive,send}=await open(page,stripData());
 expect(await receive(send('appearance',{...appearance,locale:'en'}))).toBe(true);
 const live=page.locator('.dk-fad .fd-indicator.live').first();
 await expect(live).toBeVisible();
 const [lit,ink]=await live.evaluate(e=>{const p=document.createElement('i');p.style.color='var(--lcd-ink)';e.parentElement.append(p);const r=[getComputedStyle(e).color,getComputedStyle(p).color];p.remove();return r;});
 expect(lit).toBe(ink);expect(lit).not.toBe('rgb(79, 209, 165)');
});
