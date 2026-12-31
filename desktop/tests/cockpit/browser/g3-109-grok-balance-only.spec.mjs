// SPDX-License-Identifier: MIT
// G3-109: the Deck pages six subscriptions across two screens. The synthetic Grok wallet has an
// "other" window with no percentage, and its balance must fit both the list and the opened row.
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {historyOfSessions} from '../fixture.mjs';
import {openDeck,scene,sub} from '../quota-states-fixture.mjs';

test.use({timezoneId:'UTC'});
function fixture(history=false){
 const ref='000000000000000f';
 const wallet=sub('grok',{name:'Grok Build',ref,api:true,windows:[],credits:{balance:12.34,currency:'USD'}});
 const what=scene(['codex','claude','cursor','gemini'].map(id=>sub(id)).concat(wallet,sub('kimi',{name:'Spare'})));
 const {data}=what,account=data.projection.rows[4].accounts[0];
 account.plan={id:'grok',name:{en:'X Subscription',zh:'X 订阅'}};
 account.windows=[{source:'saved_login',id:'other:unknown:other:other',role:'other',durationSeconds:null,label:{en:'Other limit',zh:'其他限额'},limitKey:'other',poolKey:'other',resetMode:'unknown',remainingPercent:null,resetsAt:null,observedAt:account.observedAt,current:true,validUntil:account.freshUntil}];
 // macrev2-925-1: a verified Grok subscription whose local history has a recorded day, so the Overview draws its chart.
 if(history){
  account.accountLocator=ref;
  const sums={inputTokens:null,outputTokens:200,cacheReadTokens:null,cacheWriteTokens:null,cacheHitRatio:null,generationTps:null,observedRequests:1,eligibleRequests:1};
  data.history=historyOfSessions([{sessionRef:'0000000000000001',subscriptionRef:ref,source:'grok',model:'model-a',effort:'medium',lastObservedAt:account.observedAt,totalTokens:200}]);
  const measured={state:'measured',unit:'output',tokens:200};
  data.history.subscriptions=[{subscriptionRef:ref,sources:[{source:'grok',bindingBasis:'source-wide-current-binding',recent7d:sums,recent30d:sums}],usage:{today:measured,recent7d:measured,recent30d:measured}}];
  data.history.daily=[{at:what.now.slice(0,10),source:'grok',origin:'live',observedOutputTokens:200}];
 }
 return what;
}
async function open(page,locale,history=false){
 await page.setViewportSize({width:580,height:528});
 await openDeck(page,fixture(history),locale,{expect});
 const rows=page.locator('.te-quota-home-row');
 await expect(rows).toHaveCount(4);
 await page.locator('[data-role=te-next]').click();
 await expect(rows).toHaveCount(2);
 return rows.filter({hasText:'Grok Build'});
}

for(const locale of ['zh-CN','en'])test(`G3-109 six subscriptions: no raw key, no overflow (${locale})`,async({page})=>{
 await open(page,locale);
 const rows=page.locator('.te-quota-home-row');
 for(const count of [2,4]){
  await expect(rows).toHaveCount(count);
  const texts=await rows.locator('.te-reading-clip, .te-reading-name, .te-home-usage-value small').evaluateAll(list=>list.map(e=>{
   const col=e.closest('[role=cell], strong').getBoundingClientRect(),r=e.getBoundingClientRect();
   return {text:e.textContent,fits:e.scrollWidth<=e.clientWidth+1,inside:r.left>=col.left-1&&r.right<=col.right+1};
  }));
  expect(texts.length).toBeGreaterThan(0);
  for(const x of texts){expect(x.text).not.toMatch(/\b(?:extra|eng)\.[a-z.]+/);expect(x,JSON.stringify(x)).toMatchObject({fits:true,inside:true});}
  if(count===2)await page.locator('[data-role=te-next]').click();
 }
});

async function opened(page,locale,history){
 const grok=await open(page,locale,history);
 await expect(grok.locator('.te-payg-copy small')).toHaveText(locale==='en'?'No reset cycle':'不设重置');
 await grok.click();
 const view=page.locator('[data-role=quota-home-window-scroll]');
 const wallet=view.locator('[data-role=quota-home-balance]');
 await expect(wallet.locator('.te-payg-value b')).toHaveText('$12.34');
 await expect(wallet.locator('.te-payg-value small')).toHaveText(locale==='en'?'Pay as you go':'按量付费');
 await expect(view.locator('[data-role=quota-value]')).toHaveCount(0);
 return view;
}

for(const locale of ['en','zh-CN'])
 test(`G3-109 Quota for a balance-only subscription shows its balance (${locale})`,async({page})=>{
  const overview=await opened(page,locale,false);
  await expect(overview.locator('[data-role=quota-home-single-usage]')).toHaveCount(2);
  await expect(overview.locator('.te-home-usage-value').first()).toContainText(locale==='en'?'No record':'没有记录');
 });

// macrev2-925-1: recorded token history stays visible alongside the wallet and its note.
for(const locale of ['en','zh-CN'])
 test(`G3-109 Quota for a balance-only subscription with token history shows its balance and the history (${locale})`,async({page})=>{
  const overview=await opened(page,locale,true);
  const total=overview.locator('[data-role=quota-home-single-usage][data-range="7d"] .te-home-usage-value b');
  await expect(total).toHaveAttribute('title',/200/);
  await expect(total).toContainText('200');
 });

for(const [locale,label] of [['en','Wallet balance'],['zh-CN','钱包余额']])
 test(`G3-109 the Quota list shows a money balance in its currency (${locale})`,async({page})=>{
  const row=await open(page,locale);
  const wallet=row.locator('.te-payg-value').first();
  await expect(wallet.locator('small')).toHaveText(label);
  await expect(wallet.locator('b')).toHaveText('$12.34');
  const shown=await wallet.locator('.te-reading-clip').evaluate(e=>({text:e.textContent,fits:e.scrollWidth<=e.clientWidth+1}));
  expect(shown).toEqual({text:'$12.34',fits:true});
 });
