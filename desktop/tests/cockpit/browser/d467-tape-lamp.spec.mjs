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

// D667 (supersedes the D467 idle header and last-seen rows): with nothing running the strip is one quiet line in ink-3, the
// last session seen after it; it takes one line, and the big screen takes the rest. A running session brings back the rows.
for(const [locale,quiet,last] of [['en','No sessions running','Last: '],['zh-CN','没有运行中的会话','最近：']])
test(`D467 / D667 tape: one quiet line with the last session when nothing runs, running rows otherwise (${locale})`,async({page})=>{
 await page.setViewportSize({width:636,height:890});
 const data=stripData();data.details.sessions.forEach(s=>{s.state='idle';});
 const {send,receive}=await open(page,data);
 expect(await receive(send('appearance',{...appearance,locale}))).toBe(true);
 const tape=page.locator('[data-role=session-timeline]');
 await expect(tape.locator('.tl')).toHaveCount(1);await expect(tape.locator('.t-observed')).toHaveCount(0);
 await expect(tape.locator('.t-quiet .t-none')).toHaveText(quiet);
 const recent=tape.locator('.t-quiet .t-recent');await expect(recent).toHaveCount(1);await expect(recent).toContainText(last);await expect(recent).toContainText('Claude');
 const [muted,line]=await tape.evaluate(t=>[getComputedStyle(t.querySelector('.t-none')).color,getComputedStyle(t.querySelector('.t-recent')).color]);
 expect(line,'the last session shares the quiet ink-3').toBe(muted);
 const [one,mfd]=await Promise.all([tape.boundingBox(),page.locator('[data-role=screen]').boundingBox()]);expect(one.height).toBeLessThanOrEqual(31);
 // One running session: no quiet line, the running row leads.
 const run=stripData();
 expect(await receive(send('display',{data:run}))).toBe(true);
 await expect(tape.locator('.t-quiet')).toHaveCount(0);
 await expect(tape.locator('.t-observed').first()).toHaveAttribute('data-state','running');
 const [two,mfd2]=await Promise.all([tape.boundingBox(),page.locator('[data-role=screen]').boundingBox()]);
 expect(Math.round(two.height-one.height),'one more line').toBe(16);expect(Math.round(mfd.height-mfd2.height),'the big screen gave it up').toBe(16);
});
