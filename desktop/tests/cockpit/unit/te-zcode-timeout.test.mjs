// SPDX-License-Identifier: MIT
// #2592: a ZCode quota timeout after a good read keeps that reading. Its numbers turn old, its status says it could not
// be read, and the Glance keeps its lane. The reading and its verdict come from Go's own table.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {linkCompiledStudy} from '../compiled-study-link.mjs';

linkCompiledStudy();
const {quotaTimeline}=await import('../quota-display-fixture.mjs');
const compiled='../../../cockpit/.tmp/compiled/src/';
const {quotaRows}=await import(compiled+'skins/te/quota.js');
const {quotaRowsHTML,createQuotaPage,conclusions}=await import(compiled+'skins/te/pages/quota.js');
const {tapeHTML}=await import(compiled+'skins/te/tape.js');
const {teCopy,teCountdown}=await import(compiled+'strings/te/common.js');

const table=JSON.parse(readFileSync(new URL('../../../../cli/internal/rows/testdata/quota-display.json',import.meta.url),'utf8'));
const now=Date.parse(table.now);
const clock=at=>{const date=new Date(at);return String(date.getHours()).padStart(2,'0')+':'+String(date.getMinutes()).padStart(2,'0');};

const timedOut="a ZCode key's reading kept through a timeout reads as old";

// The pasted ZCode key of the table's case, read one minute ago and then kept through a timeout.
function scene(change=()=>{},name_=timedOut){
 const found=table.cases.find(entry=>entry.name===name_);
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

// The All and Glance rows are narrow and take the short words (#2512); the header keeps the long ones. Glance names the last read.
test('#2592 after a timeout the digits turn old and the quota status says it cannot be read, in Deck All, the header and Glance',()=>{
 for(const [locale,long,short,glance] of [['en',"Can't read · last read ","Can't read · ","Can't read · last "],['zh-CN','读不到 · 上次成功 ','读不到 · ','读不到 · 上次 ']]){
  const seen=scene(),drawn=surfaces(seen,locale);
  for(const [surface,html] of Object.entries(drawn)){
   const status=({single:long,deckAll:short,glance}[surface])+clock(seen.observed);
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
 // A lone subscription with no failed read shows its windows in the Glance, which has no status. Its row, with the age,
 // is drawn beside another subscription.
 const [kept]=seen.data.projection.rows;
 const data={...seen.data,projection:{rows:[kept,{...structuredClone(kept),id:'codex',name:{en:'Codex',zh:'Codex'}}]}};
 const drawn={...surfaces(seen,'en'),glance:surfaces({...seen,data,rows:quotaRows(data,now)},'en').glance};
 for(const [surface,html] of Object.entries(drawn)){
  assert.ok(html.includes(teCountdown('en',1)+' ago'),surface);
  assert.ok(!html.includes("Can't read"),surface);
 }
 const alone=surfaces(seen,'en').glance;
 assert.match(alone,/data-window="s"/,'alone it shows its windows');
 assert.ok(!alone.includes("Can't read"));
});

const said={
 en:{reason:"Can't reach the service",lastOk:'last ok ',greyed:'Greyed numbers are from then; a new read replaces them',
  retry:'Retry now',unread:'Nothing can be read right now',calm:'No known changes',
  never:'There is no previous reading for this subscription.',lastRead:'Last successful read '},
 'zh-CN':{reason:'连不上服务',lastOk:'上次成功 ',greyed:'灰色数字是上次读到的，读到新数会自动更新',
  retry:'现在重试',unread:'现在都读不到',calm:'没有已知变化',
  never:'这个订阅还没成功读到过额度',lastRead:'上次成功 '},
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
  assert.match(top,/class="te-home-single (?:te-home-window-scroll )?stale"/,locale+' keeps them grey');
  assert.match(top,/data-role="quota-home-single-usage"/,locale+' keeps the usage row');
 }
});

test('#2592 All and Glance do not call a ZCode timeout calm when it is the only subscription',()=>{
 for(const locale of ['en','zh-CN'])for(const glance of [false,true]){
  const html=lower(scene(),locale,{glance}),words=said[locale],surface=locale+(glance?' glance':' deck');
  assert.ok(html.includes(words.unread),surface+' '+html);
  assert.ok(!html.includes(words.calm)&&!html.includes('下面'),surface);
 }
});

// Another subscription that waits for consent: nobody has read it.
function besideOneWaiting(seen){
 const [kept]=seen.data.projection.rows;
 const waiting={...kept,id:'codex',name:{en:'Codex',zh:'Codex'},state:'needs_consent',consent:'unset',reason:{...kept.reason,code:'consent_required'},accounts:[]};
 waiting.quotaDisplay=quotaTimeline(waiting,{valueState:'none',windows:[]},[],now);
 const data={...seen.data,projection:{rows:[kept,waiting]}},rows=quotaRows(data,now);
 assert.deepEqual(rows.map(row=>row.consent),[false,true],'the second one waits');
 return {...seen,data,rows};
}

test('#2592 All and Glance do not call a ZCode timeout calm beside a subscription that waits for consent',()=>{
 for(const locale of ['en','zh-CN'])for(const glance of [false,true]){
  const html=lower(besideOneWaiting(scene()),locale,{glance}),words=said[locale],surface=locale+(glance?' glance':' deck');
  assert.ok(html.includes(words.unread),surface+' '+html);
  assert.ok(!html.includes(words.calm),surface);
 }
});

// A first read that timed out: the account has its reason and no window, and Go calls it failed.
test('#2592 a timeout with no earlier reading says there is none, not that greyed numbers are from then',()=>{
 for(const locale of ['en','zh-CN']){
  const seen=scene(account=>{Object.assign(account,{valueState:'none',windows:[],observedAt:null,freshUntil:null});});
  const [row]=seen.data.projection.rows,[account]=row.accounts;
  row.state='failed';
  account.quotaDisplay=quotaTimeline(row,account,[],now);
  const rows=quotaRows(seen.data,now),words=said[locale];
  assert.ok(rows[0].failed,'the verdict is failed');
  const html=lower({...seen,rows},locale,{selected:rows[0]});
  assert.ok(html.includes(`<p class="te-muted">${words.never}</p>`),locale+' '+html);
  assert.ok(!html.includes(words.greyed)&&!html.includes(words.lastOk),locale+' '+html);
 }
});

test('#2592 a reading kept through another failure draws no greyed numbers, so the block does not speak of them',()=>{
 for(const locale of ['en','zh-CN']){
  const seen=scene(()=>{},'after another failure the same reading reads as failed'),words=said[locale],selected=seen.rows[0];
  assert.ok(selected.failed&&selected.account.valueState==='retained','kept, and failed');
  const html=lower(seen,locale,{selected});
  assert.ok(html.includes(`<small>${words.lastRead}${clock(seen.observed)}</small></h2>`),locale+' '+html);
  assert.ok(!html.includes(words.greyed),locale+' '+html);
 }
});

// A prepaid balance has no window, so the page of one subscription draws no kept number.
test('#2592 a wallet kept through a timeout gives the time of the last good read and speaks of no greyed numbers',()=>{
 for(const locale of ['en','zh-CN']){
  const seen=scene(account=>{Object.assign(account,{kind:'api',windows:[],credits:{balance:20,unit:'money',currency:'CNY',observedAt:account.observedAt}});});
  const [row]=seen.data.projection.rows,[account]=row.accounts;
  account.quotaDisplay=quotaTimeline(row,account,[],now);
  const rows=quotaRows(seen.data,now),words=said[locale],[selected]=rows;
  assert.ok(selected.stale&&!selected.failed&&!selected.windows.length&&account.valueState==='retained','the verdict keeps the wallet as old');
  const html=lower({...seen,rows},locale,{selected});
  assert.ok(html.includes(`${words.reason}<small>${words.lastRead}${clock(seen.observed)}</small></h2>`),locale+' '+html);
  assert.ok(html.includes(`data-act="retry">${words.retry} ⏎</button>`),locale);
  assert.ok(!html.includes(words.greyed),locale+' '+html);
 }
});

test('#2592 an old reading with no failed read keeps the conclusion line and the strip',()=>{
 const seen=scene(account=>{delete account.lastFailure;});
 // The Glance says it has no current reading; the Deck keeps its own line.
 for(const [options,line] of [[{selected:seen.rows[0]},said.en.calm],[{},said.en.calm],[{glance:true},'No current reading']]){
  const html=lower(seen,'en',options);
  assert.ok(html.includes(line),html);
  assert.ok(html.includes('data-role="quota-tape"'));
  assert.ok(!html.includes(said.en.greyed)&&!html.includes(said.en.unread));
 }
});

test('#2592 the Glance lane keeps the grey band and the reset marks after a timeout',()=>{
 const {data,rows}=scene();
 const html=tapeHTML(data,rows,undefined,now,'7d','en',name=>name.en,undefined,row=>row.row.id);
 const lanes=html.split('data-role="tape-lane"').slice(1)
  .map(lane=>[...lane.matchAll(/class="te-tape-([a-z-]+)" data-tip="[^"]*" data-tape-left="/g)].map(([,kind])=>kind));
 assert.deepEqual(lanes,[['retained','retained-reset','retained-reset']]);
});
