// SPDX-License-Identifier: MIT
// #2592: a ZCode quota timeout after a good read keeps that reading. Its numbers turn old, its status says it could not
// be read, and the Glance keeps its lane. The reading and its verdict come from Go's own table.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {linkCompiledStudy} from '../compiled-study-link.mjs';

linkCompiledStudy();
const compiled='../../../cockpit/.tmp/compiled/src/';
const {quotaRows}=await import(compiled+'skins/te/quota.js');
const {quotaRowsHTML,createQuotaPage,conclusions}=await import(compiled+'skins/te/pages/quota.js');
const {tapeHTML}=await import(compiled+'skins/te/tape.js');
const {teCopy,teCountdown}=await import(compiled+'strings/te/common.js');

const table=JSON.parse(readFileSync(new URL('../../../../cli/internal/rows/testdata/quota-display.json',import.meta.url),'utf8'));
const now=Date.parse(table.now);
const clock=at=>{const date=new Date(at);return String(date.getHours()).padStart(2,'0')+':'+String(date.getMinutes()).padStart(2,'0');};

// The pasted ZCode key of the table's case, read one minute ago and then kept through a timeout.
function scene(change=()=>{}){
 const found=table.cases.find(entry=>entry.name==="a ZCode key's reading kept through a timeout reads as old");
 assert.ok(found,'Go writes the verdict for this reading');
 const account={...structuredClone(found.account),quotaDisplay:structuredClone(found.display)};
 change(account);
 const name={en:'ZCode',zh:'ZCode'};
 const data={projection:{rows:[{...found.row,name,surfaces:['dock'],accounts:[account]}]},subscriptions:[]};
 const rows=quotaRows(data,now);
 assert.equal(rows.length,1);
 return {data,rows,observed:Date.parse(account.observedAt)};
}

function context({data,rows},locale,glance){
 const local=value=>typeof value==='string'?value:value[locale==='zh-CN'?'zh':'en'];
 return {model:{data},appearance:{locale},glance,rows,range:'7d',models:[],tapeOffset:0,showUsed:false,page:0,local,
  text:key=>teCopy[locale][key],shortTime:clock,since:minutes=>teCountdown(locale,minutes)};
}

const plain=html=>html.replaceAll('&#39;',"'");

// Deck All, the single-subscription header and Glance, as each draws the reading.
function surfaces(seen,locale){
 const view=selected=>({selected,rows:seen.rows,visible:seen.rows,now,appearance:{locale},range:'7d',firstRun:false,focusedTool:undefined});
 const header=createQuotaPage().render(context(seen,locale,false),view(seen.rows[0])).header;
 return {
  deckAll:plain(quotaRowsHTML(context(seen,locale,false),undefined,seen.rows,now,true)),
  single:plain(header?header(''):''),
  glance:plain(quotaRowsHTML(context(seen,locale,true),undefined,seen.rows,now,true)),
 };
}

// The All and Glance rows are narrow and take the short words (#2512); the header keeps the long ones. Chinese is one wording.
test('#2592 after a timeout the digits turn old and the quota status says it cannot be read, in Deck All, the header and Glance',()=>{
 for(const [locale,long,short] of [['en',"Can't read · ",'failed '],['zh-CN','读不到 · ','读不到 · ']]){
  const seen=scene(),drawn=surfaces(seen,locale);
  for(const [surface,html] of Object.entries(drawn)){
   const status=(surface==='single'?long:short)+clock(seen.observed);
   assert.ok(html.includes(`>${status}</small>`),`${locale} ${surface}: ${status}`);
  }
  for(const [surface,greyRow] of [['deckAll',/class="te-reading stale /],['glance',/class="te-glance-row stale"/]]){
   assert.match(drawn[surface],greyRow,locale+' '+surface+' turns the digits old');
   assert.match(drawn[surface],/data-reading="zai#api_key_api:s"\s+data-remaining="60"/,locale+' '+surface+' keeps the numbers');
   assert.doesNotMatch(drawn[surface],/data-reading-value=/,locale+' '+surface+' draws no number as current');
  }
 }
});

test('#2592 an old reading with no failed read still says how old it is',()=>{
 const seen=scene(account=>{delete account.lastFailure;});
 for(const [surface,html] of Object.entries(surfaces(seen,'en'))){
  assert.ok(html.includes(teCountdown('en',1)+' ago'),surface);
  assert.ok(!html.includes("Can't read"),surface);
 }
});

const said={
 en:{reason:"Can't reach the service",lastOk:'last ok ',greyed:'Greyed numbers are from then; a new read replaces them',
  retry:'Retry now',failedAll:"Can't read the latest quota · the greyed numbers are the last read",calm:'No known changes'},
 'zh-CN':{reason:'连不上服务',lastOk:'上次成功 ',greyed:'上面是那时读到的数，已经变灰；读到新的会自动换掉',
  retry:'现在重试',failedAll:'读不到最新额度 · 下面是上次读到的数（已变灰）',calm:'没有已知变化'},
};

// The lower half of the Quota page: of one subscription when one is selected, else of All or of Glance.
function lower(seen,locale,{selected,glance=false}={}){
 const c={...context(seen,locale,glance),gap:null,tapeOffset:0,note:'',preview:null,holdingDial:false,modelID:'',
  scope:selected?selected.id:'all',engineBusy:false,root:{dataset:{reduceMotion:'true'}},model:{now,data:seen.data}};
 return plain(conclusions(c,selected,seen.rows,now,false));
}

test('#2592 after a timeout the lower half of one subscription says why and offers a retry, under the kept numbers',()=>{
 for(const locale of ['en','zh-CN']){
  const seen=scene(),words=said[locale],selected=seen.rows[0];
  const html=lower(seen,locale,{selected});
  assert.ok(html.includes(`${words.reason}<small>${words.lastOk}${clock(seen.observed)}</small></h2>`),locale+' '+html);
  assert.ok(html.includes(`<p class="te-muted">${words.greyed}</p>`),locale);
  assert.ok(html.includes(`data-act="retry">${words.retry} ⏎</button>`),locale);
  assert.match(html,/data-act="subscriptions"/,locale);
  assert.ok(!html.includes(words.calm)&&!html.includes('data-role="quota-tape"'),locale+' draws no conclusion line or strip');
  const top=quotaRowsHTML(context(seen,locale,false),selected,seen.rows,now,true);
  for(const window of ['s','w'])assert.ok(top.includes(`data-reading="zai#api_key_api:${window}"`),locale+' keeps window '+window);
  assert.match(top,/class="te-home-single stale"/,locale+' keeps them grey');
  assert.match(top,/data-role="quota-home-single-usage"/,locale+' keeps the usage row');
 }
});

test('#2592 All and Glance do not call a ZCode timeout calm when it is the only subscription',()=>{
 for(const locale of ['en','zh-CN'])for(const glance of [false,true]){
  const html=lower(scene(),locale,{glance}),words=said[locale],surface=locale+(glance?' glance':' deck');
  assert.ok(html.includes(words.failedAll),surface+' '+html);
  assert.ok(!html.includes(words.calm),surface);
 }
});

test('#2592 an old reading with no failed read keeps the conclusion line and the strip',()=>{
 const seen=scene(account=>{delete account.lastFailure;});
 for(const options of [{selected:seen.rows[0]},{},{glance:true}]){
  const html=lower(seen,'en',options);
  assert.ok(html.includes(said.en.calm),html);
  assert.ok(!html.includes(said.en.greyed));
 }
});

test('#2592 the Glance lane keeps the grey band and the reset marks after a timeout',()=>{
 const {data,rows}=scene();
 const html=tapeHTML(data,rows,undefined,now,'7d','en',name=>name.en,undefined,row=>row.row.id);
 const lanes=html.split('data-role="tape-lane"').slice(1)
  .map(lane=>[...lane.matchAll(/class="te-tape-([a-z-]+)" data-tip="[^"]*" data-tape-left="/g)].map(([,kind])=>kind));
 assert.deepEqual(lanes,[['retained','retained-reset','retained-reset']]);
});
