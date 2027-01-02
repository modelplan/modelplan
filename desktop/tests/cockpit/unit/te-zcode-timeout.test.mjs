// SPDX-License-Identifier: MIT
// #2592: a ZCode quota timeout after a good read keeps that reading. Its numbers turn old, its status says it could not
// be read, and the strip keeps its lane. The reading and its verdict come from Go's own table.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {linkCompiledStudy} from '../compiled-study-link.mjs';

// The fixture's last read and timeout fall on the same UTC day.
process.env.TZ='UTC';
linkCompiledStudy();
const {quotaTimeline,failed}=await import('../quota-display-fixture.mjs');
const compiled='../../../cockpit/.tmp/compiled/src/';
const {quotaRows}=await import(compiled+'skins/te/quota.js');
const {createQuotaPage}=await import(compiled+'skins/te/pages/quota.js');
const {quotaRowsHTML,conclusions}=await import('../quota-page-fixture.mjs');
const {tapeHTML}=await import(compiled+'skins/te/tape.js');
const {teCopy,teCountdown}=await import(compiled+'strings/te/common.js');

const table=JSON.parse(readFileSync(new URL('../../../../cli/internal/rows/testdata/quota-display.json',import.meta.url),'utf8'));
const now=Date.parse(table.now);
const clock=at=>{const date=new Date(at);return String(date.getHours()).padStart(2,'0')+':'+String(date.getMinutes()).padStart(2,'0');};

const timedOut="a ZCode key's reading kept through a timeout reads as old";

// The pasted ZCode key of the table's case, read one minute ago and then kept through a timeout.
function scene(change=()=>{},name_=timedOut,count=1){
 const found=table.cases.find(entry=>entry.name===name_);
 assert.ok(found,'Go writes the verdict for this reading');
 const account={...structuredClone(found.account),quotaDisplay:structuredClone(found.display)};
 if(account.lastFailure)account.lastFailure=failed('zai',account.lastFailure.code,account.lastFailure.at);
 change(account);
 const name={en:'ZCode',zh:'ZCode'};
 const data={projection:{rows:[{...found.row,name,surfaces:['dock'],accounts:[account]}]},subscriptions:[]};
 const rows=quotaRows(data,now);
 assert.equal(rows.length,count);
 return {data,rows,observed:Date.parse(account.observedAt)};
}

function context({data,rows},locale){
 const local=value=>typeof value==='string'?value:value[locale==='zh-CN'?'zh':'en'];
 return {model:{data},appearance:{locale},rows,range:'7d',models:[],tapeOffset:0,showUsed:false,page:0,local,
  text:key=>teCopy[locale][key],shortTime:clock,since:minutes=>teCountdown(locale,minutes)};
}

const plain=html=>html.replaceAll('&#39;',"'");

// Deck All and the single-subscription header, as each draws the reading.
function surfaces(seen,locale){
 const view=selected=>({selected,rows:seen.rows,visible:seen.rows,now,appearance:{locale},range:'7d',firstRun:false,focusedTool:undefined});
 const header=createQuotaPage().render(context(seen,locale),view(seen.rows[0])).header;
 return {
  deckAll:plain(quotaRowsHTML(context(seen,locale),undefined,seen.rows,now,true)),
  single:plain(header?header(''):''),
 };
}

// Deck All starts with the header wording and keeps it in the title when the short dated line fits.
test('#2592 after a timeout the digits turn old and the quota status says it cannot be read, in Deck All and the header',()=>{
 for(const [locale,long,short] of [['en',"Can't read · last read ","Can't read · "],['zh-CN','读不到 · 上次成功 ','读不到 · ']]){
  const seen=scene(),drawn=surfaces(seen,locale);
  for(const [surface,html] of Object.entries(drawn)){
   const status=long+clock(seen.observed);
   assert.ok(html.includes(`>${status}</small>`),`${locale} ${surface}: ${status}`);
  }
  assert.ok(drawn.deckAll.includes(`title="${long}${clock(seen.observed)}" data-compact="${short}${clock(seen.observed)}"`));
  assert.match(drawn.deckAll,/class="te-reading stale /,locale+' turns the digits old');
  assert.match(drawn.deckAll,/data-reading="zai#api_key_api:s"\s+data-remaining="60"/,locale+' keeps the numbers');
  assert.doesNotMatch(drawn.deckAll,/data-reading-value=/,locale+' draws no number as current');
 }
});

test('#2592 an old reading with no failed read still says how old it is',()=>{
 const seen=scene(account=>{delete account.lastFailure;});
 const drawn=surfaces(seen,'en');
 for(const [surface,html] of Object.entries(drawn)){
  assert.ok(html.includes(teCountdown('en',1)+' ago'),surface);
  assert.ok(!html.includes("Can't read"),surface);
 }
});

const said={
 en:{reason:"Can't reach the service",step:'No action needed; it retries on its own',lastOk:'last ok ',greyed:'Greyed numbers are from then',retry:'Retry now',unread:'Nothing can be read now',calm:'No known changes'},
 'zh-CN':{reason:'连不上服务',step:'会自动重试，不用处理',lastOk:'上次成功 ',greyed:'灰色数字是上次读到的',retry:'现在重试',unread:'现在都读不到',calm:'没有已知变化'},
};

// The lower half of the Quota page: of one subscription when one is selected, else of All.
function lower(seen,locale,{selected}={}){
 const c={...context(seen,locale),gap:null,tapeOffset:0,note:'',preview:null,holdingDial:false,modelID:'',
  scope:selected?selected.id:'all',engineBusy:false,root:{dataset:{reduceMotion:'true'}},model:{now,data:seen.data}};
 return plain(conclusions(c,selected,seen.rows,now,false));
}

test('#2592 after a timeout the lower half of one subscription says why and offers a retry, under the kept numbers',()=>{
 for(const locale of ['en','zh-CN']){
  const seen=scene(),words=said[locale],selected=seen.rows[0];
  const html=lower(seen,locale,{selected});
  // The cause, last good read, engine step and retry. The user need not act, so there is no "?".
  assert.equal(html,`<h2>${words.reason}<small>${words.lastOk}${clock(seen.observed)}</small></h2><p>${words.step}</p><button type="button" data-primary data-act="retry">${words.retry}</button>`,locale);
  assert.ok(!html.includes(words.calm)&&!html.includes('data-role="quota-tape"'),locale+' draws no conclusion line or strip');
  const top=quotaRowsHTML(context(seen,locale),selected,seen.rows,now,true);
  for(const window of ['s','w'])assert.ok(top.includes(`data-reading="zai#api_key_api:${window}"`),locale+' keeps window '+window);
  assert.match(top,/class="te-home-single (?:te-home-window-scroll )?stale"/,locale+' keeps them grey');
  assert.doesNotMatch(top,/data-role="quota-home-single-usage"/,locale+' omits token rows');
 }
});

test('#2592 All does not call a ZCode timeout calm when it is the only subscription',()=>{
 for(const locale of ['en','zh-CN']){
  const html=lower(scene(),locale),words=said[locale];
  assert.ok(html.includes(words.unread),locale+' '+html);
  assert.ok(!html.includes(words.calm)&&!html.includes('下面'),locale);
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

test('#2592 All does not call a ZCode timeout calm beside a subscription that waits for consent',()=>{
 for(const locale of ['en','zh-CN']){
  const html=lower(besideOneWaiting(scene()),locale),words=said[locale];
  assert.ok(html.includes(words.unread),locale+' '+html);
  assert.ok(!html.includes(words.calm),locale);
 }
});

// A first read that timed out has nothing to show and asks for nothing.
test('#2592 a timeout with no earlier reading has no place',()=>{
 const seen=scene(account=>{Object.assign(account,{valueState:'none',windows:[],observedAt:null,freshUntil:null});},timedOut,0);
 const [row]=seen.data.projection.rows,[account]=row.accounts;
 row.state='failed';
 account.quotaDisplay=quotaTimeline(row,account,[],now);
 assert.equal(account.quotaDisplay[0].state,'none');
 for(const managed of [true,false])assert.deepEqual(quotaRows(seen.data,now,managed),[]);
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
  assert.ok(html.includes(`${words.reason}<small>${words.lastOk}${clock(seen.observed)}</small></h2>`),locale+' '+html);
  assert.ok(html.includes(`data-act="retry">${words.retry}</button>`),locale);
  assert.ok(!html.includes(words.greyed),locale+' '+html);
 }
});

test('#2592 an old reading with no failed read keeps the conclusion line and the strip',()=>{
 const seen=scene(account=>{delete account.lastFailure;});
 for(const [options,line] of [[{selected:seen.rows[0]},said.en.calm],[{},said.en.calm]]){
  const html=lower(seen,'en',options);
  assert.ok(html.includes(line),html);
  assert.ok(html.includes('data-role="quota-tape"'));
  assert.ok(!html.includes(said.en.greyed)&&!html.includes(said.en.unread));
 }
});

test('#2592 the strip keeps the grey band and the reset marks after a timeout',()=>{
 const {data,rows}=scene();
 const html=tapeHTML(data,rows,undefined,now,'7d','en',name=>name.en);
 const lanes=html.split('class="te-tape-track">').slice(1)
  .map(lane=>[...lane.split('</div>')[0].matchAll(/class="te-tape-([a-z-]+)"/g)].map(([,kind])=>kind));
 assert.deepEqual(lanes,[['retained','retained-reset','retained-reset']]);
});
