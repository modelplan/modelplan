// SPDX-License-Identifier: MIT
// b8-owner-55 (D549): the first-run empty state. The host's `detected` list is checked strictly; a connect press asks
// native for one Settings row, and only for a tool the host named as detected; the doctor command lives only under the
// Overview's details.
import test from 'node:test';
import assert from 'node:assert/strict';
import {CockpitBridge} from '../../../cockpit/.tmp/compiled/src/bridge.js';
import {connectTarget,engineEmptyLines,guidePageHTML,validDetection} from '../../../cockpit/.tmp/compiled/src/first-run-guide.js';
import {appearance,commands,pageId,source,shell} from '../fixture.mjs';
import {tables} from '../../../cockpit/study/rocket-r1/i18n.js';
import '../../../cockpit/study/rocket-r1/strings/host.js';

// The page's ht() over the same tables (src/host-text.ts).
const tr=locale=>(key,vars)=>{const s=(locale==='en'?tables.en:tables['zh-CN'])[key];return vars?s.replace(/\{(\w+)\}/g,(m,n)=>String(vars[n]??m)):s;};
const zh=tr('zh-CN'),en=tr('en');

const codex={id:'codex',name:'Codex',detected:true},claude={id:'claude',name:'Claude Code',detected:false},gemini={id:'gemini',name:'Gemini CLI',detected:false},
 cursor={id:'cursor',name:'Cursor',detected:false},zai={id:'zai',name:'ZCode',detected:true};
function bridge(){
 const events=[],got=[],idle=[];let id=100;
 const view={clear(){},render(){},nextDeadline(){return null;},tick(){},configure(){},updateAppearance(){},shell(){},active(){},detected(tools,i){got.push(tools);idle.push(i);}};
 const b=new CockpitBridge(pageId,source.origin,v=>events.push(JSON.parse(v)),view,()=>`00000000-0000-4000-8000-${String(++id).padStart(12,'0')}`);
 const send=commands();b.documentHidden(false);b.ready();assert.equal(b.receive(send('load',{appearance,shell}),source),true);
 assert.equal(b.receive(send('visibility',{visible:true,occluded:false,key:true}),source),true);
 return {b,send,got,idle,actions:()=>events.filter(e=>e.type==='action')};
}

test('detected: a valid list reaches the view; malformed lists are refused',()=>{
 const f=bridge();
 assert.equal(f.b.receive(f.send('detected',{tools:[codex,claude]}),source),true);
 assert.deepEqual(f.got.at(-1),[codex,claude]);
 assert.equal(f.b.receive(f.send('detected',{tools:[]}),source),true);
 for(const tools of [[{...codex,id:'Codex'}],[codex,codex],[{...codex,extra:1}],[{...codex,name:''}],[{...codex,name:'a\nb'}],[{...codex,detected:'yes'}],Array.from({length:33},(_,i)=>({id:'t'+i,name:'T',detected:false}))])
  assert.equal(f.b.receive(f.send('detected',{tools}),source),false,JSON.stringify(tools).slice(0,60));
 assert.equal(f.b.receive(f.send('detected',{tools:[codex],at:'1'}),source),false,'extra fields are refused');
 assert.equal(validDetection([codex,claude]),true);
});

test('detected: idle is an optional boolean the view receives (macrevb-1463-1)',()=>{
 const f=bridge();
 assert.equal(f.b.receive(f.send('detected',{tools:[claude],idle:true}),source),true);
 assert.equal(f.idle.at(-1),true);
 assert.equal(f.b.receive(f.send('detected',{tools:[claude]}),source),true);
 assert.equal(f.idle.at(-1),false);
 for(const idle of ['yes',1,null])assert.equal(f.b.receive(f.send('detected',{tools:[claude],idle}),source),false,String(idle));
});

test('openSettingsRow: only supported, detected or a tool the host named as detected crosses',()=>{
 const f=bridge();
 assert.equal(f.b.action('openSettingsRow','codex'),false,'nothing detected yet');
 assert.equal(f.b.action('openSettingsRow','supported'),true);
 assert.equal(f.b.action('openSettingsRow','detected'),true);
 assert.equal(f.b.receive(f.send('detected',{tools:[codex,claude]}),source),true);
 assert.equal(f.b.action('openSettingsRow','codex'),true);
 assert.equal(f.b.action('openSettingsRow','claude'),false,'a tool that is not detected');
 assert.equal(f.b.action('openSettingsRow'),false);
 assert.deepEqual(f.actions().map(a=>[a.action,a.key]),[['openSettingsRow','supported'],['openSettingsRow','detected'],['openSettingsRow','codex']]);
});

test('connect target: the supported list, one named tool, or the detected section',()=>{
 assert.deepEqual(connectTarget(zh,[claude]),{key:'supported',label:'连接第一个工具 ›'});
 assert.deepEqual(connectTarget(zh,[codex,claude]),{key:'codex',label:'设置 Codex ›'});
 assert.deepEqual(connectTarget(en,[codex,zai,claude]),{key:'detected',label:'Connect found tools (2) ›'});
 assert.deepEqual(engineEmptyLines(zh,[]),{title:'还没有订阅',text:'登录一个编程工具后会自动出现。'});
 assert.equal(engineEmptyLines(zh,[codex]).title,'检测到 Codex，还没连接');
});

test('details: the tool list scrolls on its own, the doctor line and Copy sit outside it (macrevb-1463-2)',()=>{
 const six=[codex,zai,claude,gemini,cursor,{id:'kiro',name:'Kiro',detected:false}];
 const html=guidePageHTML('overview',en,six,true);
 const list=html.indexOf('class="fr-tools"'),end=html.indexOf('</ul>'),cmd=html.indexOf('class="fr-cmd"');
 assert.ok(list>0&&end>list&&cmd>end,'the command follows the list, outside it');
 assert.match(html.slice(end),/data-fr-copy/);
});

test('overview: one primary key, the doctor command only under details; other pages: a sentence and a link',()=>{
 const none=guidePageHTML('overview',zh,[claude,gemini,cursor]);
 assert.equal((none.match(/class="fr-primary"/g)??[]).length,1);
 assert.match(none,/data-connect="supported">连接第一个工具 ›/);
 assert.match(none,/没有提醒/);assert.doesNotMatch(none,/modelplan doctor/);
 const one=guidePageHTML('overview',zh,[codex,claude]);
 assert.match(one,/data-connect="codex">设置 Codex ›/);assert.match(one,/class="fr-link" data-connect="supported">连接其他工具 ›/);
 const open=guidePageHTML('overview',zh,[codex,claude,gemini,cursor],true);
 assert.match(open,/modelplan doctor/);assert.match(open,/data-fr-copy/);assert.match(open,/aria-expanded="true">详情 ▾/);
 assert.match(open,/Codex<\/span><span class="fr-tool-s">已检测到 · 还没允许读取/);assert.match(open,/其他 1 个工具/);
 for(const page of ['sub','tune','where','calendar']){
  const html=guidePageHTML(page,en,[codex]);
  assert.doesNotMatch(html,/fr-primary/,page+' has no second big key');assert.match(html,/class="fr-link" data-connect="codex">Set up Codex ›/);
  assert.doesNotMatch(html,/modelplan doctor/);
 }
 assert.match(guidePageHTML('sub',zh,[codex]),/允许读取后，这里显示 Codex 的额度、重置时间和 7 天用量。/);
 assert.doesNotMatch(guidePageHTML('overview',en,[{id:'x',name:'<b>',detected:true}]),/<b>/,'names are escaped');
});
