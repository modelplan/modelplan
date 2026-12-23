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
const {quotaRowsHTML,createQuotaPage}=await import(compiled+'skins/te/pages/quota.js');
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

test('#2592 after a timeout the digits turn old and the quota status says it cannot be read, in Deck All, the header and Glance',()=>{
 for(const [locale,words] of [['en',"Can't read · "],['zh-CN','读不到 · ']]){
  const seen=scene(),status=words+clock(seen.observed),drawn=surfaces(seen,locale);
  for(const [surface,html] of Object.entries(drawn))assert.ok(html.includes(status),`${locale} ${surface}: ${status}`);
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

test('#2592 the Glance lane keeps the grey band and the reset marks after a timeout',()=>{
 const {data,rows}=scene();
 const html=tapeHTML(data,rows,undefined,now,'7d','en',name=>name.en,undefined,row=>row.row.id);
 const lanes=html.split('data-role="tape-lane"').slice(1)
  .map(lane=>[...lane.matchAll(/class="te-tape-([a-z-]+)" data-tip="[^"]*" data-tape-left="/g)].map(([,kind])=>kind));
 assert.deepEqual(lanes,[['retained','retained-reset','retained-reset']]);
});
