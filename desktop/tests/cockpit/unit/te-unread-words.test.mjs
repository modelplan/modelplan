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
const {USER_MUST_ACT,causeWords}=await import('../quota-display-fixture.mjs');
const {providerCatalogue}=await import('../../../cockpit/.tmp/compiled/generated/providers.js');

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
  const id=['codex','claude','cursor'][i],cause=causeWords(id,c.code);
  return {...structuredClone(seed),id,state:c.state,reason:{code:c.code,text:cause.text,class:cause.class},
   nextStep:cause.nextStep?{text:cause.nextStep}:null,surfaces:c.dock?['dock','settings']:['settings'],
   accounts:structuredClone(c.accounts??[]).map(a=>({...a,
    lastFailure:a.lastFailure&&{...a.lastFailure,...causeWords(id,a.lastFailure.code)},
    subscriptionRef:a.subscriptionRef&&`${a.subscriptionRef.slice(0,-1)}${i+1}`}))};
 });
 data.subscriptions=[];
 if(data.details)Object.assign(data.details,{resetEvents:[],sessions:[],subscriptions:[]});
 return {data,rows:quotaRows(data,now,true)};
}
const plain=html=>html.replaceAll('&#39;',"'").replaceAll('&amp;', '&');
function page(seen,locale,{selected,glance=false,teCanUpdate=false}={}){
 const local=value=>typeof value==='string'?value:value[locale==='zh-CN'?'zh':'en'];
 const c={model:{data:seen.data,now},appearance:{locale,teCanUpdate},glance,rows:seen.rows,range:'7d',models:[],tapeOffset:0,showUsed:false,page:0,local,
  text:key=>teCopy[locale][key],shortTime:clock,since:minutes=>teCountdown(locale,minutes),gap:null,note:'',preview:null,holdingDial:false,modelID:'',
  scope:selected?selected.id:'all',engineBusy:false,detected:[],managedSubscriptions:true,root:{dataset:{reduceMotion:'true'}}};
 return {upper:plain(quotaRowsHTML(c,selected,seen.rows,now,true)),lower:plain(conclusions(c,selected,seen.rows,now,false))};
}
const flat=html=>html.replace(/<[^>]+>/g,'|').replace(/\s*\|[\s|]*/g,'|').replace(/^\||\|$/g,'');

test('failed-reading-user-must-act: "?", the cause, the last good read, grey numbers and what they are',()=>{
 const words={en:`?|Sign-in expired|last ok ${clock(old)}|Greyed numbers are from then; a new read replaces them|Sign in to Codex again|Retry ⏎|Subscriptions`,
  'zh-CN':`?|登录过期|上次成功 ${clock(old)}|灰色数字是上次读到的，读到新数会自动更新|重新登录 Codex 后再读|重试 ⏎|订阅管理`};
 for(const locale of locales){
  const seen=scene('old reading, login_expired'),{upper,lower}=page(seen,locale,{selected:seen.rows[0]});
  assert.equal(flat(lower),words[locale]);
  assert.match(upper,/te-home-single (?:te-home-window-scroll )?stale/);
  assert.match(upper,/data-remaining="40"/,'the numbers stay on the page');
  assert.doesNotMatch(upper+lower,/data-reading-value=|te-warning|even pace|用得比时间|data-role="quota-tape"/);
 }
});

test('failed-reading-no-action: the cause, the last good read and a retry, without "?"',()=>{
 for(const locale of locales)for(const [code,en,zh] of [
  ['network',"Can't reach the service|last ok "+clock(old)+'|Check the connection; it retries on its own','连不上服务|上次成功 '+clock(old)+'|请检查网络，会自动重试'],
  ['timeout',"Can't reach the service|last ok "+clock(old)+'|No action needed; it retries on its own','连不上服务|上次成功 '+clock(old)+'|会自动重试，不用处理'],
  ['schema_changed','The Codex CLI is too old; please update it|last ok '+clock(old)+'|Update the Codex CLI','Codex 命令行过旧，请更新|上次成功 '+clock(old)+'|更新 Codex 命令行']]){
  const seen=scene('old reading, '+code),{upper,lower}=page(seen,locale,{selected:seen.rows[0]});
  assert.equal(flat(lower),locale==='en'?`${en}|Retry now`:`${zh}|现在重试`);
  assert.match(upper,/data-remaining="40"/);
  assert.doesNotMatch(upper+lower,/te-badge|te-warning|data-reading-value=/);
 }
});

test('a Keychain that is only busy for now asks for no access: the engine\'s words over the kept number',()=>{
 const words={en:`The Keychain is temporarily unavailable; it will retry on its own|last ok ${clock(old)}|No action needed; it retries on its own|Retry now`,
  'zh-CN':`钥匙串暂时不可用，稍后自动重试|上次成功 ${clock(old)}|会自动重试，不用处理|现在重试`};
 const denied={en:/Keychain access needed/,'zh-CN':/需要钥匙串访问权限/};
 for(const locale of locales){
  const read=(name,code)=>{
   const seen=scene(name),row=seen.data.projection.rows[0];
   row.reason.code=code;
   Object.assign(row.accounts[0].lastFailure,{code,...causeWords(row.id,code)});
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
 Object.assign(row.accounts[0].lastFailure,causeWords(row.id,row.reason.code));
 const key={dataset:{},setAttribute(){}};
 const c={model:{data:seen.data},rows:quotaRows(seen.data,now,true),managedSubscriptions:true,redBelow:15,
  appearance:{locale},text:name=>teCopy[locale][name],local:value=>value[locale==='en'?'en':'zh'],shortTime:clock,legends:new Map(),get:()=>key};
 const list=remindersHTML(c,paintReminderKey(c,now),now,[]);
 assert.match(list,/<li /);
 const line=locale==='en'?row.name.en+': The Keychain is temporarily unavailable; it will retry on its own':
  row.name.zh+'：钥匙串暂时不可用，稍后自动重试';
 assert.match(list,/data-lead=/);
 assert.ok(list.replace('<span class="te-lead-mark" aria-hidden="true"></span>','').includes('<span>'+line+'<small>'),list);
 assert.match(list,/data-act="reminder-retry"/);
 assert.doesNotMatch(list,/access needed|permission|访问权限|reminder-settings/i);
});

test('failed-no-valid-reading-must-act: the date of the last good read, and no number, bar or time',()=>{
 const words={en:`?|Sign-in expired|last ok ${day}|The last numbers have expired; sign in to read again|Retry ⏎`,
  'zh-CN':`?|登录过期|上次成功 ${day}|那次读到的数已经过期，重新登录后会再读|重试 ⏎`};
 const permission={en:`?|No permission to read|last ok ${day}|System Settings › Privacy & Security › Full Disk Access › ModelPlan|Open System Settings ⏎`,
  'zh-CN':`?|没有读取权限|上次成功 ${day}|系统设置 › 隐私与安全性 › 完全磁盘访问 › 打开 ModelPlan|打开系统设置 ⏎`};
 for(const locale of locales)for(const [code,expected] of [['login_expired',words],['http_401',words],['file_unreadable',permission]]){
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

// #4290: the same 401 from a tool read with a key asks for no sign-in, in the hint over expired numbers too.
test('a rejected key over expired numbers keeps the engine\'s step; only a saved sign-in asks to sign in',()=>{
 const keyed=providerCatalogue.providers.filter(p=>p.consentScopes.some(scope=>scope.endsWith('.account_usage.api_key'))).map(p=>p.id);
 assert.ok(keyed.length>=5,keyed.join());
 const said={text:{en:'Key rejected',zh:'密钥被拒绝'},nextStep:{en:'Check the API key',zh:'请检查 API 密钥'},class:'user_must_act',action:'open_tool'};
 for(const id of keyed)for(const locale of locales){
  const seen=scene('read before, http_401'),row=seen.data.projection.rows[0],key=locale==='en'?'en':'zh';
  Object.assign(row,{id,reason:{code:'http_401',text:said.text,class:said.class},nextStep:{text:said.nextStep,action:said.action}});
  Object.assign(row.accounts[0].lastFailure,said);
  const rows=quotaRows(seen.data,now,true),{lower}=page({...seen,rows},locale,{selected:rows[0]});
  assert.equal(flat(lower),locale==='en'?`?|Key rejected|last ok ${day}|${said.nextStep[key]}|Retry ⏎`:`?|密钥被拒绝|上次成功 ${day}|${said.nextStep[key]}|重试 ⏎`,id);
  assert.doesNotMatch(lower,/sign[ -]in|登录/i,id);
  // Without the engine's sentence, the page's own label claims no sign-in either.
  delete row.accounts[0].lastFailure.text;delete row.reason.text;delete row.reason.class;
  const bare=quotaRows(seen.data,now,true);
  assert.doesNotMatch(page({...seen,rows:bare},locale,{selected:bare[0]}).lower,/sign[ -]in|登录/i,id);
 }
 // Kimi also has a saved sign-in: the engine's own sentence for it still asks to sign in.
 for(const locale of locales){
  const seen=scene('read before, http_401'),row=seen.data.projection.rows[0];
  row.id='kimi';Object.assign(row.accounts[0].lastFailure,causeWords('kimi','http_401'));
  const rows=quotaRows(seen.data,now,true);
  assert.match(page({...seen,rows},locale,{selected:rows[0]}).lower,locale==='en'?/sign in to read again/:/重新登录后会再读/);
 }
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
 assert.equal(status('en',failed('file_unreadable')),'?|No permission to read');
 assert.equal(status('en',failed('network','')),'?|Can’t reach the service');
 const legacy={...failed('network'),reasonLabel:'Old host label'};
 assert.equal(status('en',legacy),'·|Can’t reach the service');
 assert.equal(status('en',{...legacy,reasonLabel:'Engine reason',reasonClass:'user_must_act'}),'?|Engine reason');
});

test('the manager omits retry for a retired service even if an older host offers it',()=>{
 const cause=causeWords('gemini','unsupported_client');
 const tool={id:'gemini',name:'Gemini CLI',plan:'',last:'09:20',location:'',attached:true,routes:['local'],
  status:'failed',reason:'unsupported_client',reasonClass:cause.class,reasonLabel:cause.text.en,
  reasonStep:cause.nextStep.en,actions:['retry','paths']};
 const body=subscriptionPanel(()=>{}).render({subscriptionTools:[tool],subscriptionFocus:tool.id},'en').body;
 assert.match(body,/data-sub-action="paths"/);
 assert.doesNotMatch(body,/data-sub-action="retry"/);
 assert.ok(body.includes(cause.text.en));
 assert.ok(body.includes(cause.nextStep.en));
});

test('a retained account keeps its own class and uses only the matching recovery',()=>{
 const seen=scene('old reading, network'),row=seen.data.projection.rows[0];
 row.reason={code:'stale_reading',class:'nothing_to_do',text:{en:'Stale row',zh:'旧数据'}};
 row.nextStep={action:'refresh',text:{en:'Refresh later',zh:'稍后刷新'}};
 const failure=row.accounts[0].lastFailure;
 Object.assign(failure,{code:'unsupported_client',...causeWords('gemini','unsupported_client')});
 const [retired]=quotaRows(seen.data,now,true);
 assert.equal(retired.account.lastFailure.class,'not_applicable');
 assert.equal(retired.row.reason.class,'nothing_to_do');
 const {lower}=page({...seen,rows:[retired]},'en',{selected:retired});
 assert.match(lower,/Google ended Gemini CLI/);
 assert.doesNotMatch(lower,/data-act="retry"|Refresh later/);
 row.reason={code:'schema_changed',class:'nothing_to_do',text:{en:'Format changed',zh:'格式变了'}};
 row.nextStep={action:'update_cli',text:{en:'Update ModelPlan',zh:'更新 ModelPlan'}};
 Object.assign(failure,{code:'schema_changed',action:'update_cli',...causeWords('kiro','schema_changed')});
 const [changed]=quotaRows(seen.data,now,true);
 assert.equal(changed.row.nextStep.action,'update_cli');
 const body=page({...seen,rows:[changed]},'en',{selected:changed}).lower;
 assert.doesNotMatch(body,/te-badge|te-muted/);
 assert.match(body,/data-act="subscriptions"/);
 assert.doesNotMatch(body,/data-act="retry"/);
});

test('#4288 the step under a cause names the updater only beside its button',()=>{
 for(const [id,code] of [['codex','parse_error'],['kiro','schema_changed']])for(const locale of locales){
  const seen=scene('old reading, network'),row=seen.data.projection.rows[0],cause=causeWords(id,code);
  row.id=id;
  row.reason={code:'stale_reading',class:'reading'};
  Object.assign(row.accounts[0].lastFailure,{code,...cause});
  const rows=quotaRows(seen.data,now,true),step=cause.nextStep[locale==='en'?'en':'zh'];
  const withUpdater=page({...seen,rows},locale,{selected:rows[0],teCanUpdate:true}).lower;
  assert.ok(withUpdater.includes('<p>'+step+'</p>'),withUpdater);
  assert.match(withUpdater,/data-act="update"/);
  const update=locale==='en'?'Update ModelPlan':'更新 ModelPlan';
  const expiredRow={...row,reason:{code,class:cause.class,text:cause.text},nextStep:{action:'update_cli',text:cause.nextStep}};
  const expired={...rows[0],row:expiredRow,failed:true,stale:false,windows:[],account:undefined};
  for(const selected of [rows[0],expired]){
   const without=page({...seen,rows},locale,{selected}).lower;
   assert.ok(without.includes('<p>'+update+'</p>'),without);
   assert.ok(!without.includes(teCopy[locale].checkUpdates),without);
   assert.match(without,/data-act="subscriptions"/);
   assert.ok(flat(without).endsWith('|'+(locale==='en'?'Subscriptions':'订阅管理')),without);
   assert.equal((without.match(/<button/g)??[]).length,1);
  }
  const tool={id,name:id,plan:'',last:'09:20',location:'',attached:true,status:'failed',routes:['local'],
   reason:code,reasonLabel:cause.text[locale==='en'?'en':'zh'],reasonStep:step,actions:['dismiss']};
  const body=subscriptionPanel(()=>{}).render({subscriptionTools:[tool],subscriptionFocus:id},locale).body;
  assert.ok(body.includes('<p class="te-sub-step">'+update+'</p>'),body);
  assert.ok(!body.includes(teCopy[locale].checkUpdates),body);
  assert.doesNotMatch(body,/data-sub-action="update"/);
 }
});

test('a code-only retained failure keeps Retry and never borrows the stale row’s step',()=>{
 const seen=scene('old reading, timeout'),row=seen.data.projection.rows[0];
 row.reason={code:'stale_reading',text:{en:'Stale row',zh:'旧数据'}};
 row.nextStep={action:'update_cli',text:{en:'Unrelated step',zh:'无关步骤'}};
 row.accounts[0].lastFailure={code:'timeout',at:row.accounts[0].lastFailure.at};
 const rows=quotaRows(seen.data,now,true);
 for(const [locale,label,retry] of [['en','Can’t reach the service','Retry now'],['zh-CN','连不上服务','现在重试']]){
  const {lower}=page({...seen,rows},locale,{selected:rows[0]});
  assert.ok(flat(lower).startsWith(label+'|'),lower);
  assert.ok(flat(lower).endsWith('|'+retry),lower);
  assert.doesNotMatch(lower,/te-badge|Stale row|Unrelated step|旧数据|无关步骤/);
 }
});

test('#3831: a stopped account stays in the count with Allow and Remove',()=>{
 const states=JSON.parse(readFileSync(new URL('../subscription-permission-cases.json',import.meta.url),'utf8'));
 const stopped=states.find(row=>row.id==='stopped');
 for(const locale of locales){
  const tool={id:'a',name:'A',plan:'',last:'',location:'',attached:true,status:'stopped',routes:['local'],actions:['allow','remove']};
  const panel=subscriptionPanel(()=>{});
  const body=panel.render({subscriptionTools:[tool],subscriptionFocus:tool.id},locale).body;
  assert.ok(body.includes(stopped[locale==='en'?'en':'zh']));
  assert.match(body,/data-sub-action="pick"/);
  assert.match(body,/data-sub-action="remove"/);
 }
});

test('#3831: a found account keeps its permission notice even while consent actions are unavailable',()=>{
 const states=JSON.parse(readFileSync(new URL('../subscription-permission-cases.json',import.meta.url),'utf8'));
 for(const locale of locales)for(const state of states.filter(row=>row.id.startsWith('allow-'))){
  const notice=state[locale==='en'?'en':'zh'];
  const tool={id:'a',name:'A',plan:'',last:'',location:'',attached:false,detected:true,status:'waiting',routes:['local'],
   actions:state.id==='allow-failed'?['allow']:[],notice,permissionNotice:true};
  const body=subscriptionPanel(()=>{}).render({subscriptionTools:[tool]},locale).body;
  assert.ok(body.includes('<small role="status">'+notice+'</small>'),state.id+' '+locale);
 }
});

test('every cause the user must act on has its own words, never those of a lost network',()=>{
 const network={en:/Can't reach|connection/,'zh-CN':/连不上|网络/};
 const own={http_403:{en:/The provider denied the request/,'zh-CN':/服务商拒绝了请求/},file_linked:{en:/behind a link/,'zh-CN':/位置是链接/}};
 for(const locale of locales)for(const code of USER_MUST_ACT){
  const seen=scene('read before, login_expired');
  Object.assign(seen.data.projection.rows[0].accounts[0].lastFailure,{code,...causeWords('codex',code)});
  const rows=quotaRows(seen.data,now,true),lower=page({...seen,rows},locale,{selected:rows[0]}).lower;
  assert.match(lower,/te-badge">\?/,code);
  assert.doesNotMatch(lower,network[locale],code+' '+locale);
  if(own[code])assert.match(lower,own[code][locale],code+' '+locale);
 }
});

test('#4196 account recovery is the same with and without a kept reading',()=>{
 for(const [id,code,action] of [['kiro','schema_changed','update_cli'],['codex','parse_error','update_cli'],['codex','network','refresh'],['gemini','unsupported_client','none']]){
  for(const kept of [false,true])for(const teCanUpdate of [false,true]){
   const seen=scene('old reading, network'),row=seen.data.projection.rows[0];
   row.id=id;
   const cause=causeWords(id,code);
   Object.assign(row.accounts[0].lastFailure,{code,...cause});
   assert.equal(row.accounts[0].lastFailure.action,action);
   row.reason=kept?{code:'stale_reading',class:'reading'}:{code,class:cause.class,text:cause.text};
   row.nextStep={action:kept?'refresh':action,text:cause.nextStep};
   const rows=quotaRows(seen.data,now,true);
   const selected=kept?rows[0]:{...rows[0],failed:true,stale:false,windows:[],account:undefined};
   const {lower}=page({...seen,rows},'en',{selected,teCanUpdate});
   const expected=action==='none'?undefined:action==='refresh'?'retry':teCanUpdate?'update':'subscriptions';
   if(kept){
    assert.doesNotMatch(lower,/te-badge|te-muted|te-outline/);
    assert.equal((lower.match(/<button/g)??[]).length,expected?1:0);
   }
   assert.equal(lower.match(/data-primary data-act="([^"]+)"/)?.[1],expected,code+' kept='+kept+' updater='+teCanUpdate);
  }
 }
});

test('#4196 a kept reading from an outdated tool offers one retry after the tool update',()=>{
 const seen=scene('old reading, network'),row=seen.data.projection.rows[0];
 row.id='kiro';
 row.reason={code:'stale_reading',class:'reading'};
 const cause=causeWords(row.id,'option_rejected');
 assert.equal(cause.action,'none');
 Object.assign(row.accounts[0].lastFailure,{code:'option_rejected',...cause});
 const rows=quotaRows(seen.data,now,true);
 for(const locale of locales){
  const {lower}=page({...seen,rows},locale,{selected:rows[0],teCanUpdate:true});
  assert.ok(lower.includes(cause.nextStep[locale==='en'?'en':'zh']));
  assert.doesNotMatch(lower,/te-badge|te-muted|te-outline/);
  assert.equal((lower.match(/<button/g)??[]).length,1);
  assert.ok(lower.includes('data-act="retry">'+teCopy[locale].retry+'</button>'));
 }
});

test('#4196 an older failure uses only its matching row recovery',()=>{
 const seen=scene('old reading, network'),row=seen.data.projection.rows[0];
 row.id='kiro';
 const {class:kind,text,nextStep}=causeWords(row.id,'schema_changed');
 row.accounts[0].lastFailure={code:'schema_changed',at:row.accounts[0].lastFailure.at,class:kind,text,nextStep};
 row.nextStep={action:'update_cli',text:nextStep};
 for(const [code,expected] of [['schema_changed','update'],['stale_reading','retry']]){
  row.reason={code,class:kind,text};
  const rows=quotaRows(seen.data,now,true);
  const {lower}=page({...seen,rows},'en',{selected:rows[0],teCanUpdate:true});
  assert.match(lower,new RegExp('data-primary data-act="'+expected+'"'));
 }
});
