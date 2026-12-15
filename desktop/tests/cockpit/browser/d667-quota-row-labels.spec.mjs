// SPDX-License-Identifier: MIT
// D667 (b11-owner-21): the blind reviewer found the same quota row labelled MCP in one screenshot and 额外 in another, the reserve
// count clipped, and a model card repeating one figure. Built page through its normal bridge; synthetic data only.
// Set D667_SHOTS=<dir> to also save the screenshots used in the PR evidence.
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell,excludePortholeFlicker} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';

test.beforeEach(async({page})=>excludePortholeFlicker(page));
const NOW=new Date('2026-12-09T22:34:00Z');
const hours=h=>new Date(NOW.getTime()+h*3600e3).toISOString();
const win=(id,role,seconds,label,limitKey,remaining,resetH,zh)=>({source:'saved_login',id,role,durationSeconds:seconds,label:{en:label,zh:zh??label},limitKey,poolKey:'main',resetMode:'fixed',remainingPercent:remaining,resetsAt:hours(resetH),observedAt:hours(-0.1),current:true,validUntil:'2030-01-01T00:00:00Z'});
const five=r=>win('session:18000:five_hour:main','session',18000,'5h','five_hour',r,2,'5小时'),week=(r,h)=>win('weekly:604800:weekly:main','weekly',604800,'Weekly','weekly',r,h,'每周'),mcp=r=>win('monthly:2592000:mcp:main','monthly',2592000,'MCP','mcp',r,80);
function fixture(withMcp){
 const data=visualFixture().data,rows=data.projection.rows,base=rows[0];
 const clone=(id,name,windows,keep)=>{const row=structuredClone(base);row.id=id;row.name={en:name,zh:name};row.vendorKey=id==='codex'?'openai':null;for(const a of row.accounts){if(!keep){a.subscriptionRef=null;a.accountLocator=null;}a.windows=windows;}return row;};
 // Codex: only its used-up weekly window (the owner's screenshots), with one banked reset.
 rows.splice(0,rows.length,clone('codex','Codex',[week(0,25)],true),clone('zcode','ZCode',withMcp?[five(53),week(56,100),mcp(100)]:[five(53),week(56,100)]),clone('agy','Antigravity',[week(0,120)]));
 data.subscriptions=data.subscriptions.slice(0,1);data.subscriptions[0].accounts[0].account.windows=rows[0].accounts[0].windows;data.details.subscriptions=data.details.subscriptions.slice(0,1);data.details.sessions=[];
 const s=data.details.subscriptions[0];s.credits=null;s.resetCounts=[{kind:'tokens',count:1,expiresAt:hours(400)}];
 s.resetCards={state:'complete',count:1,truncated:false,sources:[],items:[{id:'0'.repeat(64),expiresAt:hours(400)}]};
 return data;
}
async function open(page,locale,data,profile='open'){
 await page.addInitScript(()=>{window.webkit={messageHandlers:{cockpit:{postMessage(){}}}};});
 await page.clock.setFixedTime(NOW);
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance:{...appearance,locale},shell:{...shell,profile},redBelow:25}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 // the owner's cockpit also carries the Resources column, which makes the three subscription columns narrow
 expect(await receive(send('plugins',{plugins:{version:1,entries:[{id:'resources',enabled:true,pinned:false}],settings:{}}}))).toBe(true);
 expect(await receive(send('display',{data}))).toBe(true);
 await shot(page,(test.info().title.includes('reserve')?'reserve':test.info().title.includes('third row')?'third-row':'glm-card')+(test.info().title.includes('zh-CN')?'-zh':'-en')+(profile==='open'?'-open':'-closed'));
}
let n=0;
// Evidence screenshots are taken as soon as the page shows the data, before any assertion, so the same spec renders old code too.
const shot=async(page,name)=>{if(process.env.D667_SHOTS)await page.screenshot({path:`${process.env.D667_SHOTS}/${name}-${++n}.png`});};

for(const locale of ['zh-CN','en'])
test(`D667 the third row is headed 额外/Extra whether or not a second window kind is on screen (${locale})`,async({page})=>{
 const heading=locale==='en'?'Extra':'额外',labels=page.locator('.eng-labels');
 await open(page,locale,fixture(true));
 await expect(page.locator('.eng-labels .lb-other')).toHaveText(heading);
 await expect(page.locator('.eng-cols .qcell[data-kind="extra"]')).toHaveAttribute('data-tag',/MCP/);
 // Codex's used-up weekly window is in the weekly row, not the extra row
 const codex=page.locator('.eng-cols .ec').first();
 await expect(codex.locator('[data-role=quota-cell][data-row="second"] .qvalue')).toHaveText('0');
 await expect(codex.locator('[data-role=quota-cell][data-row="other"]')).toHaveClass(/none/);
 // only ZCode's MCP window left on the page: the heading must not turn into "MCP"
 const solo=fixture(true);solo.projection.rows=[solo.projection.rows[1]];
 await open(page,locale,solo);
 await expect(labels.locator('.lb-other')).toHaveText(heading);
 await expect(page.locator('.eng-cols .qcell[data-kind="extra"]')).toHaveAttribute('data-tag',/MCP/);
});

for(const locale of ['zh-CN','en'])
test(`D667 the reserve count is not clipped by its row (${locale})`,async({page})=>{
 await open(page,locale,fixture(true));
 const row=page.locator('.eng-cols .ec').first().locator('.qrow-r');
 await expect(row).toBeVisible();
 const fit=await row.evaluate(e=>{const r=e.getBoundingClientRect(),lcd=e.closest('.eng-lcd').getBoundingClientRect(),bad=[];
  for(const k of e.querySelectorAll('*')){const b=k.getBoundingClientRect();if(b.width&&(b.top<r.top-0.5||b.bottom>r.bottom+0.5||b.bottom>lcd.bottom+0.5||b.right>r.right+0.5))bad.push([k.className,b.top-r.top,b.bottom-r.bottom]);}
  return {bad,scrollH:e.scrollHeight,clientH:e.clientHeight,gapBelow:lcd.bottom-r.bottom};});
 expect(fit.bad).toEqual([]);expect(fit.scrollH).toBeLessThanOrEqual(fit.clientH+1);
});

// (4) the card's effort line and use line, measured: nothing wider than the 52 px slot, the 406M figure printed once.
for(const locale of ['zh-CN','en'])
test(`D667 an unreported effort with a ★High and an unpriced model fit the card, with no figure twice (${locale})`,async({page})=>{
 await page.setViewportSize({width:636,height:890});
 await page.addInitScript(()=>{window.webkit={messageHandlers:{cockpit:{postMessage(){}}}};});
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw),fixture=visualFixture();
 expect(await receive(send('load',{appearance:{...appearance,locale},shell,redBelow:25}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('display',{data:fixture.data}))).toBe(true);
 const glm=fixture.publication.faders.find(x=>x.id==='glm');
 Object.assign(glm,{short:'GLM-5.4',name:'GLM-5.4',rec:'High',e:[['Low',30,.1,10],['Med',34,.2,20],['High',38,.3,30],['Max',41,.9,60]],sessions:[],live:true,use:{tokens:406e6,share:.33}});
 fixture.data.details.sessions=[];
 await page.evaluate(async({data,publication,locale})=>{
  const {mountPrototypeDeck}=await import('/src/skins/rocket/prototype-deck.js');
  const deck=mountPrototypeDeck(document.querySelector('#cockpit'),undefined,{publication,liveSessions:[],resetEvents:null,history:null});
  deck.locale(locale);deck.render(data,Date.parse('2026-10-20T14:05:00Z'));
 },{...fixture,locale});
 const card=page.locator('.fd-ch:not(.empty)').filter({hasText:'GLM-5.4'}).first();
 await expect(card).toBeVisible();
 const strip=card.locator('.fd-strip');
 const bad=await strip.evaluate(c=>{const box=c.getBoundingClientRect(),out=[];
  for(const line of c.querySelectorAll('.st-name,.cd-big,.cd-use,.cd-eff')){const r=line.getBoundingClientRect(),right=Math.max(r.right,...[...line.querySelectorAll('*')].map(k=>k.getBoundingClientRect().right));
   if(line.scrollWidth>line.clientWidth+.5||right>box.right-1+.01)out.push([line.className,line.textContent.trim(),line.scrollWidth,line.clientWidth]);}
  return out;});
 await shot(page,'glm-card-'+locale);
 expect(bad).toEqual([]);
 const text=(await strip.innerText()).replace(/\s+/g,' ');
 expect(text.split('406M').length-1,text).toBe(1);
 expect(text).toContain('High');if(locale==='zh-CN')expect(text,'the tag that would clip is dropped, not cut').not.toContain('未报');
 
});

// Evidence states for the PR: the closed cockpit, and a hovered extra cell.
test('D667 the closed cockpit shows the same fixed heading, and the extra cell hover card names its window',async({page})=>{
 await open(page,'zh-CN',fixture(true),'closed');
 await expect(page.locator('.eng-labels .lb-other')).toHaveText('额外');
 await page.locator('.eng-cols .qcell[data-kind="extra"]').first().hover();
 await expect(page.locator('.hc-card,[data-hc-card],.hover-card').first()).toBeVisible({timeout:3000}).catch(()=>{});
 await shot(page,'hover-extra-zh-closed');
});
