// SPDX-License-Identifier: MIT
// D417: model-scoped and monthly quotas keep their names in the TE Deck.
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';

const NOW=new Date('2026-11-24T12:30:00Z');
const win=(id,role,seconds,label,limitKey,remaining,modelScope)=>({source:'saved_login',id,role,durationSeconds:seconds,label:{en:label,zh:label},limitKey,poolKey:'main',resetMode:'fixed',remainingPercent:remaining,resetsAt:'2026-11-26T12:00:00Z',observedAt:'2026-11-24T12:00:00Z',current:true,validUntil:'2030-01-01T00:00:00Z',...(modelScope?{modelScope:{models:modelScope}}:{})});
function fixture(){
 const data=visualFixture().data,rows=data.projection.rows,base=rows[0];
 const clone=(id,name,windows)=>{const row=structuredClone(base);row.id=id;row.name={en:name,zh:name};row.vendorKey=null;for(const a of row.accounts){a.subscriptionRef=null;a.accountLocator=null;delete a.resetCards;delete a.today;delete a.activity;a.windows=windows;}return row;};
 const five=()=>({...win('session:18000:five_hour:main','session',18000,'5 hours','five_hour',80),label:{en:'5 hours',zh:'5 小时'}}),week=()=>win('weekly:604800:weekly:main','weekly',604800,'Weekly','weekly',55);
 rows.splice(0,rows.length,
  clone('zcode','ZCode',[five(),week(),win('monthly:2592000:mcp:main','monthly',2592000,'MCP','mcp',42)]),
  clone('claude','Claude Code',[five(),week(),win('weekly:604800:other:main','weekly',604800,'Opus','other',31,['opus'])]),
  clone('sonnet','Claude Max',[five(),week(),win('weekly:604800:other:main','weekly',604800,'Sonnet','other',34,['sonnet'])]),
  clone('s1','Spare 1',[five(),week()]),clone('s2','Spare 2',[five(),week()]),clone('s3','Spare 3',[five(),week()]));
 data.subscriptions=[];
 return data;
}
async function open(page,locale,data=fixture()){
 for(const [index,row] of data.projection.rows.entries()){
  Object.assign(row,{state:'fresh',consent:'allowed',expiresAt:'2026-11-24T15:00:00Z'});
  for(const account of row.accounts){
   // Exercise the named windows with a live reading, inside the ten-minute freshness boundary.
   Object.assign(account,{observedAt:'2026-11-24T12:29:00Z',freshUntil:'2026-11-24T15:00:00Z'});
   account.subscriptionRef=account.accountLocator=String(index+1).padStart(16,'0');
   for(const window of account.windows)Object.assign(window,{observedAt:account.observedAt,resetsAt:'2026-11-24T14:30:00Z'});
   data.subscriptions.push({subscriptionRef:account.subscriptionRef,accounts:[{tool:row.id,account:structuredClone(account)}]});
  }
 }
 await page.addInitScript(()=>{window.webkit={messageHandlers:{cockpit:{postMessage(){}}}};});
 await page.clock.setFixedTime(NOW);
 await page.goto('/?skin=te&pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance:{...appearance,locale},shell,redBelow:25}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('display',{data}))).toBe(true);
}

for(const locale of ['zh-CN','en'])test(`D417 MCP, Opus and Sonnet remain named beside spare subscriptions (${locale})`,async({page})=>{
 await open(page,locale);
 const table=page.locator('[data-role=te-deck]');
 await expect(table.locator('.te-reading')).toHaveCount(4);
 await expect(table.locator('.te-quota-home-labels')).not.toContainText(/其他|Other/);
 const cells=await table.locator('.te-reading .te-label-name').evaluateAll(list=>list.map(t=>{const col=t.closest('.te-reading').getBoundingClientRect(),r=t.getBoundingClientRect();
  return {text:t.textContent,fits:t.scrollWidth<=t.clientWidth+1,inside:r.left>=col.left-1&&r.right<=col.right+1};}));
 expect(cells.length).toBe(3);
 const joined=cells.map(c=>c.text).join('|');
 for(const name of ['MCP','Opus'])expect(joined,name).toContain(name);
 expect(joined,'Sonnet or its short form Snt').toMatch(/Sonnet|Snt/);
 for(const c of cells){expect(c,JSON.stringify(c)).toMatchObject({fits:true,inside:true});expect(c.text).not.toMatch(/其他|Other/);}
});

for(const locale of ['zh-CN','en'])test(`Kiro's monthly credits and agent requests have separate names (${locale})`,async({page})=>{
 const data=fixture(),row=data.projection.rows[0];
 row.id='kiro';row.name={en:'Kiro',zh:'Kiro'};
 data.projection.rows=[row];
 const credit=win('monthly:2592000:kiro_credits:main','monthly',2592000,'Credit','kiro_credits',42);
 credit.label.zh='积分';
 const agent=win('monthly:2592000:kiro_agentic_requests:main','monthly',2592000,'Agent','kiro_agentic_requests',60);
 agent.label.zh='智能体';
 row.accounts[0].windows=[credit,agent];
 await open(page,locale,data);
 await page.locator('[data-role=te-subscription]').first().click();
 const labels=page.locator('.te-window-row .te-home-window-label');
 const names=locale==='en'?['Credit','Agent']:['积分','智能体'];
 await expect(labels).toHaveCount(2);
 for(const name of names)await expect(labels.filter({hasText:name})).toHaveCount(1);
});
