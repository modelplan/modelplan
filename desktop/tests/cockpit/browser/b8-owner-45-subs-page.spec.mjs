// SPDX-License-Identifier: MIT
// b8-owner-45 (D535, D516/D519): the 订阅 detail page on the Fable base, on the built page through its normal bridge, synthetic data only.
// Geometry, not pixels (D489): one grid, nothing clipped, dots under every segment, one reset phrase, the usage block at the bottom.
// MODELPLAN_SUBS_SHOTS=<dir> also writes a screenshot of each state for review (never committed).
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell,excludePortholeFlicker} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';

test.beforeEach(async({page})=>excludePortholeFlicker(page));
const NOW=Date.parse('2026-11-04T12:00:00Z'),iso=m=>new Date(NOW+m*60000).toISOString();
async function open(page,data,{locale='en',range='7d',viewport}={}) {
 await page.addInitScript(()=>{window.posted=[];window.webkit={messageHandlers:{cockpit:{postMessage(m){window.posted.push(m);}}}};});
 await page.clock.setFixedTime(new Date(NOW));
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance:{...appearance,locale},shell:{...shell,range},redBelow:25}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('display',{data}))).toBe(true);
 await page.getByRole('button',{name:locale==='en'?'Plans':'订阅',exact:true}).click();await page.locator('.eng-keys [data-role=scope-key][data-sub]').first().click();
 await expect(page.locator('.sp-now')).toBeVisible();
}
// One subscription; its first window is the weekly one set by the caller, the second the 5h window.
function fixture({week=0,five=92,weekIn=440,fiveIn=189,forecast=null,cards=null,credits=null}={}) {
 const data=visualFixture().data;data.projection.rows=data.projection.rows.slice(0,1);data.details.subscriptions=data.details.subscriptions.slice(0,1);
 const ref=data.projection.rows[0].accounts[0].subscriptionRef,sums=(out,input,cr,cw,tps)=>({inputTokens:input,outputTokens:out,cacheReadTokens:cr,cacheWriteTokens:cw,cacheHitRatio:null,generationTps:tps,observedRequests:3,eligibleRequests:3}),ranking={measure:'observed-output-tokens',attribution:'unattributed',recent7d:{entities:0,totalObservedOutputTokens:0,top:[]},recent30d:{entities:0,totalObservedOutputTokens:0,top:[]}};
 data.history={version:1,sources:['local-history'],coverage:'local-history',recordingSince:null,dailyFrom:null,subscriptions:[{subscriptionRef:ref,sources:[{source:'codex',bindingBasis:'source-wide-current-binding',recent7d:sums(328000,1900000,172e6,0,45),recent30d:sums(1e6,5e6,600e6,0,40)}]}],models:ranking,tools:ranking,daily:[],hourly:[],projects:{recent7d:[],recent30d:[]},cycles:[]};
 const row=data.projection.rows[0],a=row.accounts[0];a.observedAt=iso(-4);
 const [w0,w1]=a.windows;w0.remainingPercent=five;w0.resetsAt=iso(fiveIn);if(w1){w1.remainingPercent=week;w1.resetsAt=iso(weekIn);}
 data.details.alerts=[];data.details.forecasts=forecast?[{source:row.id,subscriptionRef:a.subscriptionRef,windowId:(forecast.window===0?w0:w1).id,runsOutAt:iso(forecast.in),pace:'tight',basis:'recent-rate',observedAt:iso(-2)}]:[];
 const d=data.details.subscriptions[0];
 if(cards)d.resetCards={state:'complete',count:cards.length,truncated:false,sources:[],items:cards.map((m,i)=>({id:(i+1).toString(16).padStart(64,'0'),expiresAt:iso(m).replace('.000Z','Z')}))};
 if(credits)d.credits={balance:credits,observedAt:iso(-4)};
 return data;
}
const shot=async(page,name)=>{if(process.env.MODELPLAN_SUBS_SHOTS)await page.locator('.mfd-screen,[data-role=screen]').first().screenshot({path:process.env.MODELPLAN_SUBS_SHOTS+'/'+name+'.png'}).catch(()=>{});};
const box=(page,sel)=>page.locator(sel).first().boundingBox();

// #3164 and #4094: exercise the actual chip inserted by the Deck, including an unbound account.
const day=1440;
for(const locale of ['en','zh-CN']){
 const en=locale==='en';
 const tomorrow=en?'1 reset expires in 1 day':'1 次重置1 天后到期';
 const later=en?'1 reset expires in 4 days':'1 次重置4 天后到期';
 const undated=en?'1 reset without an expiry':'1 次重置未注明到期时间';
 for(const {name,dates,groups,first} of [
  {name:'unbound Claude',dates:[day,day,4*day],groups:[en?'2 resets expire in 1 day':'2 次重置1 天后到期',later],first:2},
  {name:'two dates',dates:[4*day,day],groups:[tomorrow,later],first:1},
  {name:'dated and undated',dates:[day,null],groups:[tomorrow,undated],first:1},
 ]){
  test(`Reserve expiry parity: ${name} (${locale})`,async({page})=>{
   const data=fixture({week:50});
   const facts={state:'complete',count:dates.length,truncated:false,sources:[],items:dates.map((m,i)=>({
    id:(i+1).toString(16).padStart(64,'0'),expiresAt:m===null?null:iso(m),
   }))};
   if(name==='unbound Claude'){
    const row=visualFixture().data.projection.rows.find(r=>r.id==='claude');
    const account=row.accounts[0];
    account.subscriptionRef=null;account.accountLocator=null;account.observedAt=iso(-4);
    facts.sources=[{source:'claude-account',observedAt:iso(-4)}];
    account.resetCards=facts;
    data.projection.rows=[row];data.subscriptions=[];data.details.subscriptions=[];delete data.history;
   }else data.details.subscriptions[0].resetCards=facts;
   await open(page,data,{locale});
   const chip=page.locator('.sp-rs .pill.rc');
   await expect(chip.locator('em')).toHaveText(en?`${first} expire${first===1?'s':''} 1d0h`:`${first} 次 1d0h 后到期`);
   const total=en?`${dates.length} banked resets`:`额外重置 ${dates.length} 次`;
   await expect(chip).toHaveAccessibleName([total,...groups].join(en?'; ':'，'));
   const tip=page.locator('.mfd-screen .mfd-tip');
   const lines=[groups[0]+' ●',groups[1]];
   await chip.hover();
   await expect(tip).toBeVisible();
   await expect(tip.locator('span')).toHaveText(lines);
   await page.mouse.move(0,0);
   await expect(tip).toBeHidden();
   await page.getByRole('button',{name:en?'Plans':'订阅',exact:true}).focus();
   for(let i=0;i<12 && !(await chip.evaluate(el=>el===document.activeElement));i++)await page.keyboard.press('Tab');
   await expect(chip).toBeFocused();
   await expect(tip).toBeVisible();
   await expect(tip.locator('span')).toHaveText(lines);
   await page.keyboard.press('Tab');
   await expect(tip).toBeHidden();
  });
 }
}

test('b8-owner-45 the owner case (weekly used up, credits): hero says used up once, reset said once per row, dots under every segment',async({page})=>{
 await open(page,fixture({week:0,credits:993,cards:[24*1440]}));await shot(page,'s1-used-up-en');
 const hero=page.locator('.sp-w.hero');await expect(hero.locator('.lbl')).toHaveText('Weekly');
 await expect(hero.locator('.v')).toHaveText('0%');await expect(hero.locator('.st em.used')).toHaveText('used up');await expect(hero.locator('.st em.crit')).toHaveCount(0);// D667: used up is neutral
 await expect(hero.locator('.sg i')).toHaveCount(20);await expect(hero.locator('.td i')).toHaveCount(20);
 const row=page.locator('.sp-w:not(.hero)').first();await expect(row.locator('.sg i')).toHaveCount(10);await expect(row.locator('.td i')).toHaveCount(10);
 for(const el of await page.locator('.sp-w .rst').all())expect((await el.textContent()).match(/resets in/g)?.length).toBe(1);
 await expect(page.locator('.sp-rs .pill.rc')).toContainText('1 banked');await expect(page.locator('.sp-rs .pill.cr')).toContainText('Credits');
});
test('b8-owner-45 one grid: bars start on one x, resets and % end on one x, the usage block sits at the bottom, nothing is clipped',async({page})=>{
 await open(page,fixture({week:0,credits:993,cards:[24*1440]}));
 const bars=await page.locator('.sp-w .bd').evaluateAll(els=>els.map(e=>Math.round(e.getBoundingClientRect().left)));
 expect(new Set(bars).size,'bars on one start x').toBe(1);
 const rights=await page.locator('.sp-w .rst').evaluateAll(els=>els.map(e=>Math.round(e.getBoundingClientRect().right)));
 expect(new Set(rights).size,'resets on one end x').toBe(1);
 for(const sel of ['.sp-w .rst','.sp-w .v','.sp-w .st em','.sp-h b','.stat-total','.u-lg .lg b'])for(const el of await page.locator(sel).all())expect(await el.evaluate(e=>e.scrollWidth<=e.clientWidth+1),sel+' is not clipped').toBe(true);
 const fit=await page.locator('.sp-now').evaluate(e=>[e.scrollHeight,e.clientHeight]);expect(fit[0],'the owner case fits the screen without scrolling (scrollHeight '+fit[0]+' / '+fit[1]+')').toBeLessThanOrEqual(fit[1]+1);
 const now=await box(page,'.sp-now'),use=await box(page,'.sp-stats');expect(use.y+use.height).toBeGreaterThan(now.y+now.height-12);
 const sizes=await page.locator('.sp-now *').evaluateAll(els=>els.filter(e=>e.childElementCount===0&&e.textContent.trim()).map(e=>parseFloat(getComputedStyle(e).fontSize)));
 expect(Math.min(...sizes)).toBeGreaterThanOrEqual(10);
});
test('b8-owner-45 Chinese owner case fits the screen without scrolling',async({page})=>{
 await open(page,fixture({week:0,credits:993,cards:[24*1440]}),{locale:'zh-CN'});
 const fit=await page.locator('.sp-now').evaluate(e=>[e.scrollHeight,e.clientHeight]);expect(fit[0],'scrollHeight '+fit[0]+' / '+fit[1]).toBeLessThanOrEqual(fit[1]+1);
});
test('b8-owner-45 D535 dots: one under each segment, lit = time left, the last lit dot is current and larger; no tick line',async({page})=>{
 await open(page,fixture({week:80,five:60,fiveIn:150,weekIn:5000}));
 const row=page.locator('.sp-w:not(.hero)').first();
 const on=await row.locator('.td i.on').count(),now=await row.locator('.td i.now').count();
 expect(now).toBe(1);expect(on).toBeGreaterThan(0);
 const idx=await row.locator('.td i').evaluateAll(els=>els.findIndex(e=>e.classList.contains('now')));expect(idx).toBe(on-1);
 const big=await row.locator('.td i.now').evaluate(e=>parseFloat(getComputedStyle(e,'::before').width)),small=await row.locator('.td i.on:not(.now)').first().evaluate(e=>parseFloat(getComputedStyle(e,'::before').width));
 expect(big).toBeGreaterThan(small);
 const dots=await row.locator('.td i').evaluateAll(els=>els.map(e=>e.getBoundingClientRect().left+e.getBoundingClientRect().width/2)),segs=await row.locator('.sg i').evaluateAll(els=>els.map(e=>e.getBoundingClientRect().left+e.getBoundingClientRect().width/2));
 dots.forEach((x,i)=>expect(Math.abs(x-segs[i])).toBeLessThan(1.5));
 await row.hover();await expect(page.locator('.mfd-tip')).toContainText('Time elapsed');
 await expect(page.locator('.sp-now .tick,.sp-now .now-line')).toHaveCount(0);
});
test('b8-owner-45 a run-out on the weekly window is said once, in the hero, amber (D667)',async({page})=>{
 await open(page,fixture({week:38,five:71,weekIn:3*1440,fiveIn:108,forecast:{window:1,in:20*60+35}}));await shot(page,'s3-run-out-en');
 await expect(page.locator('.sp-w.hero .lbl')).toHaveText('Weekly');await expect(page.locator('.sp-w.hero .st em.warn')).toHaveText('est. out in 20h35');
 await expect(page.locator('.sp-now em.warn')).toHaveCount(1);await expect(page.locator('.sp-now em.crit')).toHaveCount(0);
});
test('b8-owner-45 a banked reset expiring within 48 h is a notice (not amber), and the 5h window used up draws credits once',async({page})=>{
 await open(page,fixture({week:60,five:0,fiveIn:190,weekIn:5000,cards:[30*60],credits:993}));await shot(page,'s5-expiry-en');
 await expect(page.locator('.sp-rs .pill.rc.near')).toHaveCount(1);
 const c=await page.locator('.sp-rs .pill.rc em').evaluate(e=>getComputedStyle(e).color);expect(c).toBe('rgb(159, 210, 255)');
 await expect(page.locator('.sp-w.hero .st em.used')).toHaveText('used up');// D667: neutral
});
test('b8-owner-45 usage: total, ≈cost slot, split bar and legend; Today says no statistics yet',async({page})=>{
 await open(page,fixture({week:50,five:90}));await shot(page,'s2-usage-en');
 await expect(page.locator('.stat-h')).toContainText('7d usage');await expect(page.locator('svg.u-bar rect').first()).toBeVisible();
 await page.locator('[data-role=range-key][data-range-key="today"]').click();// D667: the strip's keys are the one range
 await expect(page.locator('.sp-stats')).toContainText('No usage statistics for today yet');await shot(page,'s7-today-en');
});
test('b8-owner-45 Chinese: labels and one reset phrase; the white mark; accent strip colour is the maker accent',async({page})=>{
 await open(page,fixture({week:0,credits:993,cards:[24*1440]}),{locale:'zh-CN'});await shot(page,'s1-used-up-zh');
 await expect(page.locator('.sp-w.hero .st em.used')).toHaveText('已用完');await expect(page.locator('.sp-w.hero .rst')).toContainText('后重置');
 await expect(page.locator('.sp-rs .lbl')).toHaveText('储备');await expect(page.locator('.sp-rs .pill.rc')).toContainText('额外重置');
 expect(await page.locator('.sp-h .acc').evaluate(e=>getComputedStyle(e).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
});

// Coordinator (#1403): the approved design is a single screen, so no state may scroll vertically.
const STATES=[
 ['s1 used up + reserve',{week:0,credits:993,cards:[24*1440]}],
 ['s2 ok',{week:50,five:90}],
 ['s3 run-out',{week:38,five:71,weekIn:3*1440,fiveIn:108,forecast:{window:1,in:20*60+35}}],
 ['s4 plenty',{week:96,five:99,weekIn:270,fiveIn:100}],
 ['s5 expiry within 48 h',{week:60,five:55,cards:[30*60],credits:993}],
 ['s6 5h used up + credits',{week:60,five:0,fiveIn:190,weekIn:5000,cards:[24*1440],credits:993}],
 ['s7 today',{week:0,credits:993,cards:[24*1440],range:'today'}],
];
for(const locale of ['en','zh-CN'])for(const [name,{range,...f}] of STATES)
 test('b8-owner-45 all 7 states: '+name+' does not scroll vertically ('+locale+')',async({page})=>{
  await open(page,fixture(f),{locale,range:range||'7d'});
  // the owner's screen body is about 320x185 CSS px (DESIGN.md): measure the page at that height, not at the roomier test shell
  const fit=await page.locator('.sp-now').evaluate(e=>{e.style.setProperty('flex','none','important');e.style.setProperty('height','185px','important');e.style.setProperty('width','320px','important');return [e.scrollHeight,e.clientHeight];});
  expect(fit[0],name+' scrollHeight '+fit[0]+' / clientHeight '+fit[1]).toBeLessThanOrEqual(fit[1]+1);
 });

test('b8-owner-45 macrevc-1403-1: a scoped weekly window and a 31-day monthly window take their dots from the wire duration',async({page})=>{
 const data=fixture({week:80,five:60,fiveIn:150,weekIn:5000});const a=data.projection.rows[0].accounts[0];
 const [w0,w1]=a.windows;
 Object.assign(w1,{id:'weekly:604800:main:main:1',role:'weekly',durationSeconds:604800,limitKey:'main',poolKey:'main',modelScope:{models:['opus']},label:{en:'Opus weekly',zh:'Opus 每周'},remainingPercent:50,resetsAt:iso(3000)});
 Object.assign(w0,{id:'monthly:2678400:main:main',role:'monthly',durationSeconds:31*86400,limitKey:'main',poolKey:'main',label:{en:'Monthly',zh:'每月'},remainingPercent:70,resetsAt:iso(30*1440)});
 await open(page,data);
 const fracs=await page.locator('.sp-w .td').evaluateAll(els=>els.map(e=>Number(e.dataset.frac)));
 expect(fracs.length,'both windows carry dots').toBe(2);
 expect(fracs.some(f=>Math.abs(f-3000/10080)<0.001),'scoped weekly uses 7 days').toBe(true);
 expect(fracs.some(f=>Math.abs(f-30/31)<0.001),'31-day month uses the wire duration, not 30 days').toBe(true);
});
test('b8-owner-45 macrevc-1403-2: a subscription with no reading says no data yet and opens Settings',async({page})=>{
 const data=fixture();const a=data.projection.rows[0].accounts[0];Object.assign(a,{valueState:'none',windows:[],observedAt:null});
 await open(page,data);
 await expect(page.locator('.sp-sub .src')).toHaveText('No data yet');
 });
test('b8-owner-45 macrevc-1403-2 zh: the empty header says 还没有读数, never 暂无',async({page})=>{
 const data=fixture();Object.assign(data.projection.rows[0].accounts[0],{valueState:'none',windows:[],observedAt:null});
 await open(page,data,{locale:'zh-CN'});
 await expect(page.locator('.sp-sub .src')).toHaveText('还没有读数');
});
test('b8-owner-45 macrevc-1403-2 settings: the no-data header opens Settings',async({page})=>{
 const data=fixture();Object.assign(data.projection.rows[0].accounts[0],{valueState:'none',windows:[],observedAt:null});
 await open(page,data);await expect(page.locator('.sp-sub .src.stale')).toHaveCount(1);
 await page.locator('.sp-sub [data-settings]').click();
 expect(await page.evaluate(()=>window.posted.some(m=>JSON.stringify(m).includes('openSettings')))).toBe(true);
});

test('b8-owner-45 macrevc-1403-4: the auto-expanded single subscription shows one credits chip',async({page})=>{
 const data=fixture({week:50,credits:993});
 await page.addInitScript(()=>{window.posted=[];window.webkit={messageHandlers:{cockpit:{postMessage(m){window.posted.push(m);}}}};});
 await page.clock.setFixedTime(new Date(NOW));
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance:{...appearance,locale:'en'},shell:{...shell,range:'7d'},redBelow:25}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('display',{data}))).toBe(true);
 await page.getByRole('button',{name:'Plans',exact:true}).click();
 await expect(page.locator('.sp-now')).toBeVisible();
 await expect(page.locator('.sp-rs .pill.cr')).toHaveCount(1);
});
