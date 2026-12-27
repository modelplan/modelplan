// SPDX-License-Identifier: MIT
// #2990: the owner's word table for a subscription whose last read failed, in both languages. The rows are the engine's own
// (tests/shared/reading-places.json, written by cli/internal/surfaces/d943_places_test.go), whatever tool they stand for.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {linkCompiledStudy} from '../compiled-study-link.mjs';
import {capture} from '../fixture.mjs';

linkCompiledStudy();
const compiled='../../../cockpit/.tmp/compiled/src/';
const {quotaRows}=await import(compiled+'skins/te/quota.js');
const {paintReminderKey,remindersHTML}=await import(compiled+'skins/te/overlays/reminders.js');
const {quotaRowsHTML,conclusions}=await import(compiled+'skins/te/pages/quota.js');
const {subscriptionPanel}=await import(compiled+'skins/te/subscriptions.js');
const {teCopy,teCountdown}=await import(compiled+'strings/te/common.js');
const {USER_MUST_ACT}=await import('../quota-display-fixture.mjs');

const fixture=JSON.parse(readFileSync(new URL('../../shared/reading-places.json',import.meta.url),'utf8'));
const now=Date.parse(fixture.now),old=Date.parse('2026-12-15T00:30:00Z');
const clock=at=>{const date=new Date(at);return String(date.getHours()).padStart(2,'0')+':'+String(date.getMinutes()).padStart(2,'0');};
const date=new Date(now-6*86_400_000),day=(date.getMonth()+1)+'/'+date.getDate();
const locales=['en','zh-CN'];

/** One subscription per named case, all in one list. */
function scene(...names){
 const data=capture(),seed=data.projection.rows[0];
 data.projection.rows=names.map((name,i)=>{
  const c=fixture.cases.find(entry=>entry.name===name);assert.ok(c,name);
  return {...structuredClone(seed),id:['codex','claude','cursor'][i],state:c.state,reason:{...seed.reason,code:c.code},
   surfaces:c.dock?['dock','settings']:['settings'],accounts:structuredClone(c.accounts??[]).map(a=>({...a,subscriptionRef:a.subscriptionRef&&`${a.subscriptionRef.slice(0,-1)}${i+1}`}))};
 });
 data.subscriptions=[];
 if(data.details)Object.assign(data.details,{resetEvents:[],sessions:[],subscriptions:[]});
 return {data,rows:quotaRows(data,now,true)};
}
const plain=html=>html.replaceAll('&#39;',"'");
function page(seen,locale,{selected,glance=false,teCanUpdate=false}={}){
 const local=value=>typeof value==='string'?value:value[locale==='zh-CN'?'zh':'en'];
 const c={model:{data:seen.data,now},appearance:{locale,teCanUpdate},glance,rows:seen.rows,range:'7d',models:[],tapeOffset:0,showUsed:false,page:0,local,
  text:key=>teCopy[locale][key],shortTime:clock,since:minutes=>teCountdown(locale,minutes),gap:null,note:'',preview:null,holdingDial:false,modelID:'',
  scope:selected?selected.id:'all',engineBusy:false,detected:[],managedSubscriptions:true,root:{dataset:{reduceMotion:'true'}}};
 return {upper:plain(quotaRowsHTML(c,selected,seen.rows,now,true)),lower:plain(conclusions(c,selected,seen.rows,now,false))};
}
const flat=html=>html.replace(/<[^>]+>/g,'|').replace(/\s*\|[\s|]*/g,'|').replace(/^\||\|$/g,'');

test('failed-reading-user-must-act: "?", the cause, the last good read, grey numbers and what they are',()=>{
 const words={en:`?|Sign-in expired|last ok ${clock(old)}|Greyed numbers are from then; a new read replaces them|Retry ⏎|Subscriptions`,
  'zh-CN':`?|登录过期|上次成功 ${clock(old)}|灰色数字是上次读到的，读到新数会自动更新|重试 ⏎|订阅管理`};
 for(const locale of locales){
  const seen=scene('old reading, login_expired'),{upper,lower}=page(seen,locale,{selected:seen.rows[0]});
  assert.equal(flat(lower),words[locale]);
  assert.match(upper,/te-home-single (?:te-home-window-scroll )?stale/);
  assert.match(upper,/data-remaining="40"/,'the numbers stay on the page');
  assert.doesNotMatch(upper+lower,/data-reading-value=|te-warning|even pace|用得比时间|data-role="quota-tape"/);
 }
});

test('failed-reading-no-action: the cause, the last good read and a retry, without "?"',()=>{
 for(const locale of locales)for(const [code,en,zh] of [['network',"Can't reach the service",'连不上服务'],['timeout',"Can't reach the service",'连不上服务'],
  ['schema_changed','The vendor changed its format','这家的接口变了']]){
  const seen=scene('old reading, '+code),{upper,lower}=page(seen,locale,{selected:seen.rows[0]});
  assert.equal(flat(lower),locale==='en'?`${en}|last ok ${clock(old)}|Retry now`:`${zh}|上次成功 ${clock(old)}|现在重试`);
  assert.match(upper,/data-remaining="40"/);
  assert.doesNotMatch(upper+lower,/te-badge|te-warning|data-reading-value=/);
 }
});

test('a Keychain that is only busy for now asks for no access: the engine\'s words over the kept number',()=>{
 const words={en:`The Keychain is temporarily unavailable; it will retry on its own|last ok ${clock(old)}|Retry now`,
  'zh-CN':`钥匙串暂时不可用，稍后自动重试|上次成功 ${clock(old)}|现在重试`};
 const denied={en:/Keychain access needed/,'zh-CN':/需要钥匙串访问权限/};
 for(const locale of locales){
  const read=(name,code)=>{
   const seen=scene(name),row=seen.data.projection.rows[0];
   row.reason.code=row.accounts[0].lastFailure.code=code;
   const rows=quotaRows(seen.data,now,true);
   return {rows,...page({...seen,rows},locale,{selected:rows[0]})};
  };
  const busy=read('old reading, network','keychain_temporarily_unavailable');
  assert.equal(busy.rows[0].windows.length,1);
  assert.equal(flat(busy.lower),words[locale]);
  assert.doesNotMatch(busy.upper+busy.lower,/access needed|访问权限|te-badge|[?？]/);
  assert.match(busy.upper,/data-remaining="40"/);
  // Without a kept number there is still no network to check.
  assert.doesNotMatch(read('read before, login_expired','keychain_temporarily_unavailable').lower,/Check the connection|检查网络/);
  const refused=read('read before, login_expired','keychain_denied').lower;
  assert.match(refused,denied[locale]);
  assert.match(refused,/te-badge">\?/);
 }
});

for(const locale of locales)test('Alerts lists a retained reading after a temporary Keychain failure: '+locale,()=>{
 const seen=scene('old reading, network'),row=seen.data.projection.rows[0];
 row.reason.code=row.accounts[0].lastFailure.code='keychain_temporarily_unavailable';
 const key={dataset:{},setAttribute(){}};
 const c={model:{data:seen.data},rows:quotaRows(seen.data,now,true),managedSubscriptions:true,redBelow:15,
  appearance:{locale},text:name=>teCopy[locale][name],shortTime:clock,legends:new Map(),get:()=>key};
 const list=remindersHTML(c,paintReminderKey(c,now),now,[]);
 assert.match(list,/<li /);
 const line=locale==='en'?row.name.en+': The Keychain is temporarily unavailable; it will retry on its own':
  row.name.zh+'：钥匙串暂时不可用，稍后自动重试';
 assert.ok(list.includes('<span>'+line+'<small>'),list);
 assert.match(list,/data-act="reminder-retry"/);
 assert.doesNotMatch(list,/access needed|permission|访问权限|reminder-settings/i);
});

test('failed-no-valid-reading-must-act: the date of the last good read, and no number, bar or time',()=>{
 const words={en:`?|Sign-in expired|last ok ${day}|The last numbers have expired; sign in to read again|Retry ⏎`,
  'zh-CN':`?|登录过期|上次成功 ${day}|那次读到的数已经过期，重新登录后会再读|重试 ⏎`};
 const permission={en:`?|No permission to read|last ok ${day}|System Settings › Privacy & Security › Full Disk Access › Enable ModelPlan|Open System Settings ⏎`,
  'zh-CN':`?|没有读取权限|上次成功 ${day}|系统设置 › 隐私与安全性 › 完全磁盘访问 › 打开 ModelPlan|打开系统设置 ⏎`};
 for(const locale of locales)for(const [code,expected] of [['login_expired',words],['file_unreadable',permission]]){
  const seen=scene('read before, '+code),{upper,lower}=page(seen,locale,{selected:seen.rows[0]});
  assert.equal(flat(lower),expected[locale]);
  assert.doesNotMatch(upper,/data-remaining|data-reading|te-bar|\d:\d\d|%/);
  const all=page(seen,locale).upper;
  assert.match(all,/data-role="never-read"/,'the list holds one "?" in the number place');
  assert.doesNotMatch(all,/data-remaining|%/);
 }
 // A place recorded before the date was kept says the rest.
 const seen=scene('read before, login_expired');
 seen.data.projection.rows[0].accounts[0].observedAt=null;
 const rows=quotaRows(seen.data,now,true);
 assert.equal(flat(page({...seen,rows},'en',{selected:rows[0]}).lower),'?|Sign-in expired|The last numbers have expired; sign in to read again|Retry ⏎');
});

test('failed-without-last-reading and failed-no-information-no-action have no row',()=>{
 for(const name of ['never read, login_expired','never read, network','read before, network','read before, schema_changed'])assert.deepEqual(scene(name).rows,[],name);
});

test('all-failed-kept: nothing can be read now, and no run-out, reset or availability conclusion',()=>{
 for(const locale of locales)for(const glance of [false,true])for(const names of [['old reading, network','old reading, login_expired'],
  ['old reading, network','old reading, timeout'],['old reading, login_expired','read before, login_expired']]){
  const {lower}=page(scene(...names),locale,{glance}),said=lower.slice(0,lower.indexOf('</h2>'));
  assert.equal(flat(said),locale==='en'?'Nothing can be read now':'现在都读不到',names.join(' + '));
 }
});

test('the Subscriptions window: signed out and an ended sign-in are two texts, and only a cause to act on has "?"',()=>{
 const status=(locale,extra)=>{
  const body=subscriptionPanel(()=>{}).render({subscriptionTools:[{id:'a',name:'A',plan:'',last:'09:20',location:'',attached:true,routes:['local'],actions:[],...extra}]},locale).body;
  return flat(body.match(/<span class="te-sub-status"[\s\S]*?<div class="te-sub-row-action">/)[0]).replace(/\|$/,'');
 };
 const signIn=reason=>({status:'signed-out',reason}),failed=(reason,last='09:20')=>({status:'failed',reason,last});
 assert.equal(status('en',signIn('login_expired')),'?|Sign-in expired|Sign in from Terminal first');
 assert.equal(status('zh-CN',signIn('login_expired')),'?|登录过期|先去终端登录');
 assert.equal(status('en',signIn('not_signed_in')),'?|Signed out|Sign in from Terminal first');
 assert.equal(status('zh-CN',signIn('not_signed_in')),'?|未登录|先去终端登录');
 assert.equal(status('en',failed('network')),'·|Can’t reach the service');
 assert.equal(status('zh-CN',failed('schema_changed')),'·|接口变了');
 // The sentence is wider than the status column: the column says the short word, the opened row the sentence.
 const changed = { ...failed('schema_changed'), id: 'kiro', tool: 'kiro', actions: ['update'] };
 assert.equal(status('en', changed), '·|Needs update');
 assert.equal(status('zh-CN', changed), '·|需更新');
 const opened = (locale, tool) => subscriptionPanel(()=>{}).render({subscriptionFocus:tool.id,subscriptionTools:[{name:'A',plan:'',location:'',attached:true,routes:['local'],...tool}]},locale).body;
 assert.ok(plain(opened('en', changed)).includes('<p class="te-sub-cause">Answer format changed; needs a ModelPlan update</p>'));
 assert.ok(plain(opened('zh-CN', changed)).includes('<p class="te-sub-cause">返回格式变了，需更新 ModelPlan</p>'));
 assert.doesNotMatch(opened('en', { ...changed, tool: 'codex' }), /te-sub-cause/);
 assert.equal(status('en',failed('file_unreadable')),'?|No permission to read');
 assert.equal(status('en',failed('network','')),'?|Can’t reach the service');
});

test('every cause the user must act on has its own words, never those of a lost network',()=>{
 const network={en:/Can't reach|connection/,'zh-CN':/连不上|网络/};
 const own={http_403:{en:/The provider denied the request/,'zh-CN':/服务商拒绝了请求/},file_linked:{en:/behind a link/,'zh-CN':/位置是链接/}};
 for(const locale of locales)for(const code of USER_MUST_ACT){
  const seen=scene('read before, login_expired');
  seen.data.projection.rows[0].accounts[0].lastFailure.code=code;
  const rows=quotaRows(seen.data,now,true),lower=page({...seen,rows},locale,{selected:rows[0]}).lower;
  assert.match(lower,/te-badge">\?/,code);
  assert.doesNotMatch(lower,network[locale],code+' '+locale);
  if(own[code])assert.match(lower,own[code][locale],code+' '+locale);
 }
});

test('Kiro changed answers keep Retry now over the last reading with or without an updater', () => {
  const seen = scene('old reading, schema_changed');
  const row = seen.data.projection.rows[0];
  row.id = 'kiro';
  row.reason = { code: 'stale_reading', text: { en: 'Showing the last reading', zh: '显示的是上次读到的数' } };
  row.nextStep = { action: 'refresh', text: { en: 'Refresh later', zh: '稍后再刷新' } };
  seen.rows = quotaRows(seen.data, now, true);
  for (const locale of locales) for (const teCanUpdate of [false, true]) {
    const { upper, lower } = page(seen, locale, { selected: seen.rows[0], teCanUpdate });
    assert.equal(flat(lower), locale === 'en'
      ? `Answer format changed; needs a ModelPlan update|last ok ${clock(old)}|Retry now`
      : `返回格式变了，需更新 ModelPlan|上次成功 ${clock(old)}|现在重试`);
    assert.match(lower, /data-act="retry"/);
    assert.doesNotMatch(lower, /data-act="(?:update|subscriptions)"|te-badge/);
    assert.match(upper, /data-remaining="40"/);
  }
});
