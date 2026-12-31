// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {linkCompiledStudy} from '../compiled-study-link.mjs';

linkCompiledStudy();
const {quotaRowsHTML}=await import('../../../cockpit/.tmp/compiled/src/skins/te/pages/quota.js');
const {teQuotaWords}=await import('../../../cockpit/.tmp/compiled/src/strings/te/quota.js');
const {teCommonWords}=await import('../../../cockpit/.tmp/compiled/src/strings/te/common.js');

// F05: the engine emits no spend history for DeepSeek (cli/cmd/modelplan/cockpit_history.go admits only Codex, Claude Code,
// OpenCode and ZCode), so a PAYG row shows its verified wallet and never an invented Today / 7 days spend.
const locale='zh-CN';
const words={...teCommonWords[locale],...teQuotaWords[locale]};
const account={kind:'api',route:'api_key_api',subscriptionRef:'sub-deepseek',plan:{name:{en:'Pay as you go',zh:'按量付费'}},
 credits:{balance:10,unit:'money',currency:'USD'},windows:[]};
const row={id:'deepseek',row:{id:'deepseek',name:{en:'DeepSeek',zh:'DeepSeek'},vendorKey:'deepseek'},account,windows:[],
 observed:Date.parse('2026-12-01T00:00:00Z'),stale:false,failed:false,consent:false,display:{state:'normal',available:true,payAsYouGo:true,cells:[{},{}],windows:[]}};
const now=Date.parse('2026-12-01T00:01:00Z');
const context=(data,locale='zh-CN')=>({model:{data},appearance:{locale},glance:false,rows:[row],range:'7d',models:[],tapeOffset:0,showUsed:false,
 local:v=>typeof v==='string'?v:v[locale==='zh-CN'?'zh':'en'],text:key=>words[key]??key,shortTime:()=>'',since:()=>''});

test('#4370: the Quota list prints the engine wallet amount in both languages',()=>{
 for(const [currency,balance,amount] of [['USD',12.34,'$12.34'],['CNY',1234.5,'¥1234.50']]){
  const display={...row.display,balance:{amount:{en:amount,zh:amount}}};
  const wallet={...row,account:{...account,credits:{unit:'money',currency,balance},quotaDisplay:[display]},display};
  for(const locale of ['en','zh-CN']){
   const html=quotaRowsHTML(context({projection:{rows:[]},subscriptions:[]},locale),undefined,[wallet],now,true);
   assert.ok(html.includes(`<b>${amount}</b>`),`${locale}: ${html}`);
  }
 }
});

test('#4370: a verdict without a wallet does not revive an expired amount from credits',()=>{
 const expired={...row,account:{...account,quotaDisplay:[row.display]}};
 const html=quotaRowsHTML(context({projection:{rows:[]},subscriptions:[]}),undefined,[expired],now,true);
 assert.doesNotMatch(html,/\$10\.00/);
});

test('F05: a production-shaped reply (no DeepSeek cost bucket) shows the wallet and no spend labels',()=>{
 const html=quotaRowsHTML(context({projection:{rows:[]},subscriptions:[]}),undefined,[row],now,true);
 assert.match(html,/\$10\.00/);
 assert.match(html,new RegExp(words.walletBalance));
 assert.doesNotMatch(html,new RegExp(words.today+'|'+words.sevenDays));
});

test('F05: even an injected list-price bucket never becomes a DeepSeek spend cell',()=>{
 const history={version:1,cost:{basis:'api-list-price',currency:'USD',pricesAsOf:null,models:{today:[],recent7d:[],recent30d:[]},hourly:[],
  daily:[{at:'2026-12-01',source:'deepseek',estimatedUsd:17.6,pricedTokens:1,unpricedTokens:0}]},
  subscriptions:[{subscriptionRef:'sub-deepseek',sources:[{source:'deepseek'}]}]};
 const html=quotaRowsHTML(context({projection:{rows:[]},subscriptions:[],history}),undefined,[row],now,true);
 assert.doesNotMatch(html,/17\.6|\$18/);
});
