// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { CockpitBridge,MAX_MESSAGE_BYTES } from '../../../cockpit/.tmp/compiled/src/bridge.js';
import { linkCompiledStudy } from '../compiled-study-link.mjs';
import { reminderUnreadIDs } from '../../../cockpit/.tmp/compiled/src/caution-ack.js';
import { engineProviders, PROVIDER_SCENARIOS } from '../fidelity/fixtures.mjs';
import { scenes } from '../../../cockpit/tools/te-proto-diff-scenes.mjs';
import { appearance,capture,rawCommands as commands,pageId,sessionId,source,shell } from '../fixture.mjs';

// The TE modules import the plain-JS shared runtime, which tsc does not emit: link it before loading them.
linkCompiledStudy();
const { quotaRows } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');
const { tapeHTML } = await import('../../../cockpit/.tmp/compiled/src/skins/te/tape.js');
const { endFailedPreview } = await import('../../../cockpit/.tmp/compiled/src/skins/te/tape-input.js');
function fixture() {
  const events=[],calls=[];let retained=null,id=100;
  const view={clear(){retained=null;calls.push('clear');},render(data){retained=data;calls.push('render');},nextDeadline(){return null;},tick(now){calls.push(['tick',now]);},configure(){calls.push('configure');},updateAppearance(){calls.push('appearance');},shell(){calls.push('shell');},active(v){calls.push('active:'+v);},dispose(){calls.push('dispose');}};
  const bridge=new CockpitBridge(pageId,source.origin,value=>{events.push(JSON.parse(value));calls.push(JSON.parse(value).type);},view,()=>`00000000-0000-4000-8000-${String(++id).padStart(12,'0')}`);
  const send=commands();bridge.documentHidden(false);bridge.ready();assert.equal(bridge.receive(send('load',{appearance,shell}),source),true);
  assert.equal(bridge.receive(send('visibility',{visible:true,occluded:false,key:true}),source),true);
  return {bridge,send,events,calls,retained:()=>retained};
}
test('a failed refresh returns only the matching held minute to now', () => {
  const f = fixture();
  const minute = Date.UTC(2026, 11, 24, 13);
  const actions = [];
  const voice = { textContent: 'preview' };
  const tape = {
    root: { dataset: { reduceMotion: 'true' } }, range: 'today', tapeOffset: 3600000,
    widgetTapeMinute: minute, tapeReadingAt: minute, get: () => voice,
    actions: { action: (...args) => actions.push(args) }, refresh: () => actions.push('refresh'),
  };
  f.bridge.view.endFailedPreview = at => endFailedPreview(tape, at);
  const send = atUnixMs => f.bridge.receive(f.send('endFailedPreview', { atUnixMs }), source);
  assert.equal(send('invalid'), false);
  assert.equal(send(String(minute - 60000)), true);
  assert.equal(tape.tapeOffset, 3600000);
  assert.deepEqual(actions, []);
  assert.equal(send(String(minute)), true);
  assert.equal(tape.tapeOffset, 0);
  assert.equal(tape.widgetTapeMinute, null);
  assert.equal(tape.tapeReadingAt, null);
  assert.equal(voice.textContent, '');
  assert.deepEqual(actions, [['deckTape', 'now'], 'refresh']);
});

test('real Go cockpit encoding is the typed display input, ready once',()=>{
  const f=fixture();f.bridge.ready();assert.equal(f.events.filter(e=>e.type==='ready').length,1);
  const data=capture();assert.equal(f.bridge.receive(f.send('display',{data}),source),true);
  assert.deepEqual(f.retained(),data);assert.notEqual(f.retained(),data);
  assert.equal(f.bridge.state,'ready');
});
test('unknown, malformed, over-limit and unauthorized bridge messages have no effects',()=>{
  const f=fixture(),before=f.calls.length,base=JSON.parse(f.send('display',{data:capture()}));
  const mutations=[
    {...base,type:'credentials/result'}, {...base,type:'plugin/install'}, {...base,type:'openURL',url:'https://example.invalid'},
    {...base,extra:true}, {...base,version:1}, {...base,pageId:sessionId}, {...base,sessionId:pageId}, {...base,generation:'42'},
    {...base,storeEpoch:'epoch-a'}, {...base,generation:41}, {...base,generation:'01'}, {...base,generation:'18446744073709551616'},
    {...base,requestId:'not-an-id'}, {...base,sequence:'-1'}, {...base,viewRevision:'4'}, {...base,storeEpoch:'unavailable'},
    {...base,data:{...base.data,accessToken:'synthetic-secret'}}, {...base,data:{projection:{},subscriptions:[]}},
  ];
  for(const bad of mutations)assert.equal(f.bridge.receive(JSON.stringify(bad),source),false);
  for(const raw of ['null','[]','{','{}','{"version":1,"version":1}',JSON.stringify(base).replace('"data":','"data":null,"data":'),'{"__proto__":{}}',' '.repeat(MAX_MESSAGE_BYTES+1)])assert.equal(f.bridge.receive(raw,source),false);
  assert.equal(f.bridge.receive(JSON.stringify(base),{...source,isMainFrame:false}),false);
  assert.equal(f.bridge.receive(JSON.stringify(base),{...source,origin:'https://other.invalid'}),false);
  assert.equal(f.bridge.clear(' '.repeat(MAX_MESSAGE_BYTES+1),source),false);
  assert.equal(f.calls.length,before);assert.equal(f.retained(),null);
  assert.equal(f.bridge.receive(JSON.stringify(base),source),true,'rejected messages cannot consume sequence');
  assert.equal(f.bridge.receive(JSON.stringify(base),source),false,'replay');
});
test('strict wire validation rejects malformed identities and unauthorized rows',()=>{
  const f=fixture();
  for(const mutate of [
    d=>d.projection.rows.push(d.projection.rows[0]),
    d=>d.projection.rows[0].accounts[0].accountLocator='private/path',
    d=>d.projection.rows[0].consent='denied',
    d=>d.projection.rows[0].accounts[0].windows[0].remainingPercent="not-a-number",
    d=>d.projection.rows[0].accounts[0].observedAt='not-a-date',
    d=>d.projection.rows[0].accounts[0].observedAt='2026-02-30T12:00:00Z',
    d=>d.subscriptions[0].subscriptionRef='arbitrary',
  ]){const data=capture();mutate(data);assert.equal(f.bridge.receive(f.send('display',{data}),source),false);}
});
test('clear removes all retained values before acknowledgement and blocks old contexts',()=>{
  const f=fixture();assert.equal(f.bridge.receive(f.send('display',{data:capture()}),source),true);
  const old=f.send('display',{data:capture()});
  assert.equal(f.bridge.clear(f.send('clear',{generation:'42',viewRevision:'4'}),source),true);
  assert.equal(f.retained(),null);assert.equal(f.bridge.state,'cleared');
  assert.equal(f.calls.lastIndexOf('clear')<f.calls.lastIndexOf('cleared'),true);
  assert.equal(f.bridge.receive(old,source),false);
  assert.equal(f.bridge.receive(f.send('display',{data:capture()}),source),false);
  assert.equal(f.bridge.receive(f.send('display',{generation:'42',viewRevision:'4',data:capture()}),source),true);
  assert.equal(f.bridge.action('openHistory',capture().projection.rows[0].id),true);
});
test('epoch is equality-only; only an authoritative clear can reset the floor',()=>{
  const f=fixture();
  assert.equal(f.bridge.receive(f.send('display',{storeEpoch:'epoch-a',generation:'1',viewRevision:'4',data:capture()}),source),false);
  assert.equal(f.bridge.clear(f.send('clear',{storeEpoch:'epoch-a',generation:'1',viewRevision:'4'}),source),true);
  assert.equal(f.bridge.receive(f.send('display',{storeEpoch:'epoch-a',generation:'1',viewRevision:'4',data:capture()}),source),true);
  assert.equal(f.bridge.clear(f.send('clear',{storeEpoch:'epoch-z',generation:'100',viewRevision:'5'}),source),false);
  assert.equal(f.bridge.clear(f.send('clear',{storeEpoch:'epoch-a',generation:'0',viewRevision:'5',sessionId:pageId}),source),false);
});
test('same-floor invalidation and a new session cannot revive old deliveries',()=>{
  const f=fixture(),old=f.send('display',{data:capture()});
  assert.equal(f.bridge.clear(f.send('clear',{viewRevision:'4'}),source),true);
  assert.equal(f.bridge.receive(old,source),false);
  assert.equal(f.bridge.receive(f.send('display',{data:capture()}),source),false);
  assert.equal(f.bridge.clear(f.send('clear',{viewRevision:'5',sessionId:pageId}),source),true);
  assert.equal(f.bridge.clear(f.send('clear',{viewRevision:'6'}),source),false);
  assert.equal(f.bridge.receive(f.send('display',{viewRevision:'5',sessionId:pageId,data:capture()}),source),true);
});
test('openWebsite carries a typed page and value, never a URL (CKP-MFD-24)',()=>{
  const f=fixture();
  for(const bad of [undefined,'plans','plans/','/openai','home/x','plans/a b','plans/a?b=1','https://evil.example/x','plans/'+'x'.repeat(65)])assert.equal(f.bridge.action('openWebsite',bad),false,String(bad));
  assert.equal(f.bridge.action('openWebsite','plans/openai'),false,'the plans page is no longer a website link');
  assert.equal(f.bridge.action('openWebsite','methodology/effort-ladder'),true);
  const last=f.events.at(-1);assert.equal(last.action,'openWebsite');assert.equal(last.page,'methodology');assert.equal(last.value,'effort-ladder');assert.equal(last.url,undefined);
});
test('D63 openField may name the clicked rocket by its published display name, nothing else',()=>{
  const f=fixture();
  assert.equal(f.bridge.action('openField'),true);let last=f.events.at(-1);assert.equal(last.action,'openField');assert.equal(last.key,undefined);
  for(const bad of ['',' ','x'.repeat(65),42])assert.equal(f.bridge.action('openField',bad),false,String(bad));
  assert.equal(f.bridge.action('openField','Synthetic 5.5'),true);last=f.events.at(-1);assert.equal(last.action,'openField');assert.equal(last.key,'Synthetic 5.5');
});
test('openSettingsSubscriptions is one fixed action with no payload (CKP-SHELL-39)',()=>{
  const f=fixture();assert.equal(f.bridge.action('openSettingsSubscriptions'),true);
  const last=f.events.at(-1);assert.equal(last.action,'openSettingsSubscriptions');assert.equal(last.key,undefined);assert.equal(last.tool,undefined);
});
test('D532 option B: the update lamp rides the shell and its gear action is fixed with no payload',()=>{
  const f=fixture();
  assert.equal(f.bridge.action('openSettingsUpdate'),true);
  const last=f.events.at(-1);assert.equal(last.action,'openSettingsUpdate');assert.equal(last.key,undefined);assert.equal(last.pane,undefined);
  assert.equal(f.bridge.receive(f.send('shell',{...shell,updateAvailable:true}),source),true);
  assert.equal(f.bridge.receive(f.send('shell',{...shell,updateAvailable:'yes'}),source),false,'only a boolean');
  assert.equal(f.bridge.receive(f.send('shell',{...shell,update:true}),source),false,'no other key');
});
test('only fixed actions are emitted, history is limited to currently displayed rows',()=>{
  const f=fixture();assert.equal(f.bridge.action('openURL'),false);assert.equal(f.bridge.action('chooseSetup','x'),false);
  assert.equal(f.bridge.action('openHistory','unknown'),false);assert.equal(f.bridge.action('openSettings'),true);
  f.bridge.receive(f.send('display',{data:capture()}),source);
  const tool=capture().projection.rows[0].id;assert.equal(f.bridge.action('openHistory',tool),true);
  f.bridge.clear(f.send('clear',{viewRevision:'4'}),source);assert.equal(f.bridge.action('openHistory',tool),false);
  assert.equal(f.events.filter(e=>e.type==='action').every(e=>e.generation==='41'&&e.requestId&&e.sequence),true);
});
test('visibility gates actions, and unload is terminal with no retained snapshot',()=>{
  const f=fixture();f.bridge.receive(f.send('display',{data:capture()}),source);
  for(const value of [{visible:false,occluded:false,key:true},{visible:true,occluded:true,key:true},{visible:true,occluded:false,key:false}]){
    assert.equal(f.bridge.receive(f.send('visibility',value),source),true);assert.equal(f.bridge.action('openSettings'),false);
  }
  f.bridge.receive(f.send('visibility',{visible:true,occluded:false,key:true}),source);
  f.bridge.documentHidden(true);assert.equal(f.bridge.state,'hidden');assert.equal(f.bridge.action('openSettings'),false);
  f.bridge.documentHidden(false);assert.equal(f.bridge.state,'ready');
  assert.equal(f.bridge.receive(f.send('unload'),source),true);assert.equal(f.retained(),null);
  assert.equal(f.bridge.state,'unloaded');assert.equal(f.bridge.receive(f.send('load',{appearance,shell}),source),false);
  assert.equal(f.bridge.action('openSettings'),false);f.bridge.ready();
});
test('UTF-8 byte cap precedes decode, and non-finite JSON numbers fail the typed boundary',()=>{
  const f=fixture(),base=capture();
  const make=character=>({...base,projection:{...base.projection,rows:Array.from({length:7},(_,index)=>({...base.projection.rows[0],id:'tool-'+index,name:{en:character.repeat(60000),zh:'synthetic'}}))}});
  assert.equal(f.bridge.receive(f.send('display',{data:make('a')}),source),true);
  const oversized=f.send('display',{data:make('汉')});
  assert.ok(oversized.length<MAX_MESSAGE_BYTES&&Buffer.byteLength(oversized)>MAX_MESSAGE_BYTES);
  assert.equal(f.bridge.receive(oversized,source),false);
  const raw=f.send('display',{data:base}).replace(/("remainingPercent":)[^,}]+/,(_,key)=>key+'1e309');
  assert.equal(f.bridge.receive(raw,source),false);
});
test('declared plan rows remain visible but cannot request tool history',()=>{
  const f=fixture(),data=capture();data.projection.rows[0].kind='declared';data.projection.rows[0].id='declared:synthetic';
  assert.equal(f.bridge.receive(f.send('display',{data}),source),true);
  assert.equal(f.retained().projection.rows.length,data.projection.rows.length);
  assert.equal(f.bridge.action('openHistory','declared:synthetic'),false);
});

test('v2 readiness, strict live appearance and native shell state',()=>{
  const f=fixture(), ready=f.events.find(e=>e.type==='ready');
  assert.equal(ready.appearanceVersion,2);
  assert.deepEqual(ready.capabilities,['appearanceUpdates','shellState','shellActions']);
  const appearance={theme:'day',locale:'zh-CN',reduceMotion:true,reduceTransparency:false,showProjectNames:true};
  assert.equal(f.bridge.receive(f.send('appearance',appearance),source),true);
  assert.equal(f.bridge.receive(f.send('appearance',{...appearance,unknown:true}),source),false);
  assert.equal(f.bridge.receive(f.send('appearance',{...appearance,reduceMotion:'yes'}),source),false);
  assert.equal(f.bridge.receive(f.send('shell',{profile:'closed',attached:true,forcedClosed:true,tier:'tall',scope:'all'}),source),true);
  assert.equal(f.bridge.receive(f.send('shell',{profile:'closed',attached:true,forcedClosed:true,tier:'tall',scope:'all',extra:1}),source),false);
  assert.equal(f.bridge.receive(f.send('shell',{profile:'compact',attached:true,forcedClosed:false,tier:'tall',scope:'all'}),source),false);
  // D444: one layout; the retired compact tier is refused like any unknown value.
  assert.equal(f.bridge.receive(f.send('shell',{profile:'open',attached:true,forcedClosed:false,tier:'compact',scope:'all'}),source),false);
});
test('shell actions are gated by native state and visibility',()=>{
  const f=fixture();
  assert.equal(f.bridge.action('putBack'),false);
  assert.equal(f.bridge.receive(f.send('shell',{profile:'open',attached:true,forcedClosed:false,tier:'tall',scope:'all'}),source),true);
  assert.equal(f.bridge.action('detach'),true);assert.equal(f.bridge.action('putBack'),false);
  assert.equal(f.bridge.action('close'),true);assert.equal(f.bridge.action('shutterToggle'),true);
  assert.equal(f.bridge.receive(f.send('shell',{profile:'closed',attached:false,forcedClosed:true,tier:'tall',scope:'all'}),source),true);
  assert.equal(f.bridge.action('detach'),false);assert.equal(f.bridge.action('putBack'),true);assert.equal(f.bridge.action('shutterToggle'),false);
  assert.equal(f.bridge.action('close','extra'),false);
  assert.equal(f.bridge.receive(f.send('visibility',{visible:false,occluded:false,key:true}),source),true);
  assert.equal(f.bridge.action('putBack'),false);
  assert.deepEqual(f.events.filter(e=>e.type==='action').map(e=>e.action),['detach','close','shutterToggle','putBack']);
});

test('ready capabilities are present when DOM readiness follows load',()=>{
  const events=[],view={clear(){},render(){},configure(){},updateAppearance(){},shell(){},active(){},dispose(){}};
  const bridge=new CockpitBridge(pageId,source.origin,value=>events.push(JSON.parse(value)),view,()=>pageId),send=commands();
  assert.equal(bridge.receive(send('load',{appearance,shell}),source),true);assert.equal(events.length,0);bridge.ready();
  assert.equal(events[0].appearanceVersion,2);assert.deepEqual(events[0].capabilities,['appearanceUpdates','shellState','shellActions']);
  const m=send('appearance',{theme:'night',locale:'en',reduceMotion:false,reduceTransparency:false,showProjectNames:true});
  assert.equal(bridge.receive(m,{...source,isMainFrame:false}),false);assert.equal(bridge.receive(m,source),true);assert.equal(bridge.receive(m,source),false);
  assert.equal(bridge.receive(send('shell',{profile:'open',attached:true,forcedClosed:false,tier:'tall',scope:'all',viewRevision:'4'}),source),false);
  assert.equal(bridge.receive(send('unload'),source),true);
  assert.equal(bridge.receive(send('shell',{profile:'open',attached:true,forcedClosed:false,tier:'tall',scope:'all'}),source),false);
});

test('frozen v2 load requires exact initial appearance and tiered shell before ready',()=>{
  const calls=[],events=[],view={clear(){calls.push('clear');},render(){},configure(x){calls.push(['appearance',x]);},updateAppearance(){},shell(x){calls.push(['shell',x]);},active(){},dispose(){}};
  const b=new CockpitBridge(pageId,source.origin,s=>events.push(JSON.parse(s)),view,()=>pageId),send=commands();
  const a={theme:'night',locale:'en',reduceMotion:true,reduceTransparency:false,showProjectNames:true};
  const shell={profile:'closed',attached:true,forcedClosed:true,tier:'tall',scope:'all'};
  const base=JSON.parse(send('load',{appearance:a,shell}));base.version=2;
  for(const bad of [{...base,version:1},{...base,shell:undefined},{...base,shell:{...shell,scope:undefined}},{...base,shell:{...shell,scope:'bad/path'}},{...base,appearance:{...a,profile:'full'}},{...base,shell:{...shell,tier:'full',scope:'all'}},{...base,shell:{...shell,tier:'compact'}},{...base,shell:{...shell,profile:'compact'}},{...base,shell:{...shell,extra:true}}])assert.equal(b.receive(JSON.stringify(bad),source),false);
  assert.equal(b.receive(JSON.stringify(base),source),true);
  assert.deepEqual(calls.filter(Array.isArray),[['appearance',a],['shell',shell]]);
  b.ready();assert.equal(events[0].version,2);assert.equal(events[0].appearanceVersion,2);
  const update=JSON.parse(send('shell',{profile:'open',attached:false,forcedClosed:false,tier:'tall',scope:'all'}));update.version=2;
  assert.equal(b.receive(JSON.stringify(update),source),true);
  assert.deepEqual(calls.filter(Array.isArray).at(-1),['shell',{profile:'open',attached:false,forcedClosed:false,tier:'tall',scope:'all'}]);
});

test('scope selection only emits an exact currently displayed member or All',()=>{
  const f=fixture(),data=capture(),row=data.projection.rows[0],ref=row.accounts[0].subscriptionRef;
  assert.equal(f.bridge.action('scopeSelect','all'),false);
  assert.equal(f.bridge.receive(f.send('display',{data}),source),true);
  assert.equal(f.bridge.action('scopeSelect',ref),true);assert.equal(f.events.at(-1).key,ref);assert.equal('tool' in f.events.at(-1),false);assert.equal('scope' in f.events.at(-1),false);
  assert.equal(f.bridge.action('scopeSelect','all'),true);assert.equal(f.bridge.action('scopeSelect','/secret'),false);
  const fallback=structuredClone(data);fallback.subscriptions=[];fallback.projection.rows[0].accounts[0].subscriptionRef=null;
  assert.equal(f.bridge.receive(f.send('display',{data:fallback}),source),true);
  const key=`${row.id}#${row.accounts[0].route}`;
  assert.equal(f.bridge.action('scopeSelect',ref),false);assert.equal(f.bridge.action('scopeSelect',key),true);
  assert.equal(f.bridge.clear(f.send('clear',{viewRevision:'4'}),source),true);
  assert.equal(f.bridge.action('scopeSelect',key),false);assert.equal(f.bridge.action('scopeSelect','all'),false);
});

test('hidden members cannot be scoped or refreshed until visible again',()=>{
  const f=fixture(),data=capture(),ref=data.projection.rows[0].accounts[0].subscriptionRef;
  assert.equal(f.bridge.receive(f.send('display',{data}),source),true);
  assert.equal(f.bridge.action('scopeSelect',ref),true);
  assert.equal(f.bridge.receive(f.send('appearance',{...appearance,hiddenMembers:[ref]}),source),true);
  assert.equal(f.bridge.action('scopeSelect',ref),false);
  assert.equal(f.bridge.action('refreshMember',ref),false);
  assert.equal(f.bridge.receive(f.send('appearance',{...appearance}),source),true);
  assert.equal(f.bridge.action('scopeSelect',ref),true);
  assert.equal(f.bridge.receive(f.send('appearance',{...appearance,hiddenMembers:['/secret']}),source),false);
});

test('#2693: the hidden list may name a tool by its id, the saved order may not',()=>{
  const f=fixture();
  assert.equal(f.bridge.receive(f.send('appearance',{...appearance,hiddenMembers:['cursor','codex#saved_login_api']}),source),true);
  for(const hiddenMembers of [['all'],['Cursor'],['claude\n'],['cursor','cursor']])
    assert.equal(f.bridge.receive(f.send('appearance',{...appearance,hiddenMembers}),source),false,JSON.stringify(hiddenMembers));
  assert.equal(f.bridge.receive(f.send('appearance',{...appearance,memberOrder:['cursor']}),source),false);
});

test('macrev-403-2: indexed fallback scopes are current, canonical and session-only',()=>{
  const f=fixture(),data=capture(),row=data.projection.rows[0];data.subscriptions=[];row.accounts[0].subscriptionRef=null;
  const duplicate=structuredClone(row.accounts[0]);duplicate.subscriptionRef='fedcba9876543210';row.accounts.push(duplicate);
  assert.equal(f.bridge.receive(f.send('display',{data}),source),true);
  for(const key of ['codex#saved_login_api#1','codex#saved_login_api#2'])assert.equal(f.bridge.action('scopeSelect',key),true);
  for(const key of ['codex#saved_login_api','codex#saved_login_api#0','codex#saved_login_api#3','codex#saved_login_api#01'])assert.equal(f.bridge.action('scopeSelect',key),false);
  assert.equal(f.bridge.receive(f.send('shell',{...shell,scope:'codex#saved_login_api#2'}),source),true);
  for(const key of ['codex#saved_login_api#0','codex#saved_login_api#01','codex#saved_login_api#1025'])assert.equal(f.bridge.receive(f.send('shell',{...shell,scope:key}),source),false);
  assert.equal(f.bridge.clear(f.send('clear',{viewRevision:'4'}),source),true);
  assert.equal(f.bridge.action('scopeSelect','codex#saved_login_api#1'),false);
});

test('native freshness tick requires active current context and canonical bounded host time',()=>{
  const f=fixture(),data=capture();
  assert.equal(f.bridge.receive(f.send('display',{data}),source),true);
  assert.equal(f.events.at(-1).type,'nextDeadline');assert.equal(f.events.at(-1).deadlineUnixMs,null);
  const payload={nowUnixMs:'1793620800000',reason:'deadline'};
  assert.equal(f.bridge.receive(f.send('tick',payload),source),true);
  for(const bad of [{nowUnixMs:'01',reason:'deadline'},{nowUnixMs:'-1',reason:'deadline'},{nowUnixMs:'1e3',reason:'deadline'},{nowUnixMs:'1.0',reason:'deadline'},{nowUnixMs:'8640000000000001',reason:'deadline'},{nowUnixMs:1,reason:'deadline'},{...payload,extra:true},{...payload,reason:'other'},{...payload,generation:'42'}])assert.equal(f.bridge.receive(f.send('tick',bad),source),false);
  const raw=f.send('tick',{nowUnixMs:'0',reason:'clockChange'});assert.equal(f.bridge.receive(raw,{...source,isMainFrame:false}),false);assert.equal(f.bridge.receive(raw,source),true);assert.equal(f.bridge.receive(raw,source),false);
  assert.equal(f.bridge.receive(f.send('tick',{nowUnixMs:'8640000000000000',reason:'wake'}),source),true);
  assert.equal(f.bridge.receive(f.send('visibility',{visible:false,occluded:false,key:false}),source),true);
  const n=f.events.length;assert.equal(f.bridge.receive(f.send('tick',payload),source),false);assert.equal(f.events.length,n);
});

test('queued ticks cannot cross newer visibility, replacement or generation messages',()=>{
  const f=fixture(),data=capture(),tick={nowUnixMs:'1793620800000',reason:'deadline'};
  assert.equal(f.bridge.receive(f.send('display',{data}),source),true);
  const beforeHide=f.send('tick',tick);
  assert.equal(f.bridge.receive(f.send('visibility',{visible:false,occluded:false,key:false}),source),true);
  const afterHide=f.events.length;assert.equal(f.bridge.receive(beforeHide,source),false);assert.equal(f.events.length,afterHide);
  const hiddenTick=f.send('tick',tick);assert.equal(f.bridge.receive(hiddenTick,source),false);assert.equal(f.events.length,afterHide);
  assert.equal(f.bridge.receive(f.send('visibility',{visible:true,occluded:false,key:true}),source),true);
  assert.equal(f.bridge.receive(hiddenTick,source),false);
  const beforeReplacement=f.send('tick',tick);
  assert.equal(f.bridge.receive(f.send('display',{data}),source),true);
  const afterReplacement=f.events.length;assert.equal(f.bridge.receive(beforeReplacement,source),false);assert.equal(f.events.length,afterReplacement);
  const beforeClear=f.send('tick',tick);
  assert.equal(f.bridge.clear(f.send('clear',{generation:'42',viewRevision:'4'}),source),true);
  assert.equal(f.bridge.receive(f.send('display',{generation:'42',viewRevision:'4',data}),source),true);
  const afterClear=f.events.length;assert.equal(f.bridge.receive(beforeClear,source),false);
  assert.equal(f.bridge.receive(f.send('tick',{...tick,generation:'41',viewRevision:'3'}),source),false);assert.equal(f.events.length,afterClear);
  assert.equal(f.bridge.receive(f.send('tick',{...tick,generation:'42',viewRevision:'4'}),source),true);
  assert.equal(f.bridge.receive(f.send('unload',{generation:'42',viewRevision:'4'}),source),true);
  const afterUnload=f.events.length;assert.equal(f.bridge.receive(f.send('tick',{...tick,generation:'42',viewRevision:'4'}),source),false);assert.equal(f.events.length,afterUnload);
});

test('deadline reports echo the triggering display, appearance or tick request',()=>{
 const f=fixture(),display=JSON.parse(f.send('display',{data:capture()}));
 assert.equal(f.bridge.receive(JSON.stringify(display),source),true);
 const tail=f.events.slice(-2);assert.deepEqual(tail.map(x=>x.type),['rendered','nextDeadline']);assert.equal(tail[0].requestId,display.requestId);assert.equal(tail[1].requestId,display.requestId);assert.equal(BigInt(tail[1].sequence),BigInt(tail[0].sequence)+1n);assert.equal(tail[1].deadlineUnixMs,null);
 const appearance=JSON.parse(f.send('appearance',{theme:'night',locale:'zh-CN',reduceMotion:false,reduceTransparency:false,showProjectNames:true}));assert.equal(f.bridge.receive(JSON.stringify(appearance),source),true);assert.equal(f.events.at(-1).type,'nextDeadline');assert.equal(f.events.at(-1).requestId,appearance.requestId);assert.equal(f.events.at(-1).deadlineUnixMs,null);
 const tick=JSON.parse(f.send('tick',{nowUnixMs:'1793620800000',reason:'wake'}));assert.equal(f.bridge.receive(JSON.stringify(tick),source),true);assert.equal(f.events.at(-1).type,'nextDeadline');assert.equal(f.events.at(-1).requestId,tick.requestId);
});

test('appearance and tick reports obey visibility, replay and generation fences',()=>{
 const f=fixture(),data=capture(),readings=()=>f.events.filter(x=>x.type==='nextDeadline'),render=JSON.parse(f.send('display',{data}));
 assert.equal(f.bridge.receive(JSON.stringify(render),source),true);const first=readings().at(-1);assert.equal(first.requestId,render.requestId);
 const older=JSON.parse(f.send('appearance',{theme:'night',locale:'en',reduceMotion:false,reduceTransparency:false,showProjectNames:true})),newer=JSON.parse(f.send('tick',{nowUnixMs:'1793275320000',reason:'wake'}));
 assert.equal(f.bridge.receive(JSON.stringify(newer),source),true);const second=readings().at(-1);assert.equal(second.requestId,newer.requestId);assert.ok(BigInt(second.sequence)>BigInt(first.sequence));
 const count=readings().length;assert.equal(f.bridge.receive(JSON.stringify(older),source),false);assert.equal(f.bridge.receive(JSON.stringify(newer),source),false);assert.equal(readings().length,count);
 assert.equal(f.bridge.receive(f.send('visibility',{visible:false,occluded:false,key:false}),source),true);const hidden=JSON.parse(f.send('appearance',{theme:'night',locale:'zh-CN',reduceMotion:false,reduceTransparency:false,showProjectNames:true}));assert.equal(f.bridge.receive(JSON.stringify(hidden),source),true);assert.equal(readings().length,count);
 assert.equal(f.bridge.clear(f.send('clear',{generation:'42',viewRevision:'4'}),source),true);assert.equal(f.bridge.receive(f.send('appearance',{generation:'41',viewRevision:'3',theme:'night',locale:'en',reduceMotion:false,reduceTransparency:false,showProjectNames:true}),source),false);assert.equal(readings().length,count);
 assert.equal(f.bridge.receive(f.send('unload',{generation:'42',viewRevision:'4'}),source),true);assert.equal(f.bridge.receive(f.send('appearance',{generation:'42',viewRevision:'4',theme:'night',locale:'en',reduceMotion:false,reduceTransparency:false,showProjectNames:true}),source),false);assert.equal(readings().length,count);
});

test('display and appearance receive the bridge clock, while ticks use the host-supplied instant',()=>{
  const times=[],view={clear(){},configure(){},shell(){},active(){},dispose(){},nextDeadline(){return null;},render(_data,now){times.push(['display',now]);},updateAppearance(_value,now){times.push(['appearance',now]);},tick(now){times.push(['tick',now]);}};
  const send=commands(),bridge=new CockpitBridge(pageId,source.origin,()=>{},view,()=>sessionId,()=>123456);
  bridge.documentHidden(false);bridge.ready();
  assert.equal(bridge.receive(send('load',{appearance,shell}),source),true);
  assert.equal(bridge.receive(send('visibility',{visible:true,occluded:false,key:true}),source),true);
  assert.equal(bridge.receive(send('display',{data:capture()}),source),true);
  assert.equal(bridge.receive(send('appearance',appearance),source),true);
  assert.equal(bridge.receive(send('tick',{nowUnixMs:'234567',reason:'clockChange'}),source),true);
  assert.deepEqual(times,[['display',123456],['appearance',123456],['tick',234567]]);
});

test('redBelow is optional, validated and logged on load and appearance without weakening strict keys',()=>{
 const logs=[],original=console.warn;console.warn=(...args)=>logs.push(args);
 try{
  for(const [input,expected,warn] of [[10,10,false],[15,15,false],[20,20,false],[25,25,false],[30,30,false],[40,40,false],[16,25,true],[undefined,25,true],[17,25,true],['private-synthetic-value',25,true],[null,25,true],[{},25,true],[20.5,25,true]]){
   const seen=[],view={clear(){},configure(_a,n){seen.push(n);},updateAppearance(_a,_now,n){seen.push(n);},shell(){},active(){},dispose(){},nextDeadline(){return null;},render(){},tick(){}};
   const send=commands(),b=new CockpitBridge(pageId,source.origin,()=>{},view,()=>sessionId,()=>1000);b.documentHidden(false);b.ready();
   const extra=input===undefined?{}:{redBelow:input},before=logs.length;
   assert.equal(b.receive(send('load',{appearance,shell,...extra}),source),true);
   assert.equal(b.receive(send('appearance',{...appearance,...extra}),source),true);
   assert.deepEqual(seen,[expected,expected]);assert.equal(logs.length-before,warn?2:0);
   assert.equal(b.receive(send('appearance',{...appearance,...extra,unknown:true}),source),false);
  }
  assert.ok(logs.every(args=>args.length===1&&args[0]==='Cockpit redBelow missing or invalid; using the default.'));
 }finally{console.warn=original;}
});

test('showAllModels (D135) is an optional boolean on load and appearance; off by default; anything else is rejected',()=>{
 const logs=[],original=console.warn;console.warn=(...args)=>logs.push(args);
 try{
  for(const [input,expected] of [[true,true],[false,false],[undefined,false]]){
   const seen=[],view={clear(){},configure(_a,_n,_u,all){seen.push(all);},updateAppearance(_a,_now,_n,_u,all){seen.push(all);},shell(){},active(){},dispose(){},nextDeadline(){return null;},render(){},tick(){}};
   const send=commands(),b=new CockpitBridge(pageId,source.origin,()=>{},view,()=>sessionId,()=>1000);b.documentHidden(false);b.ready();
   const extra=input===undefined?{}:{showAllModels:input};
   assert.equal(b.receive(send('load',{appearance,shell,redBelow:25,...extra}),source),true);
   assert.equal(b.receive(send('appearance',{...appearance,redBelow:25,...extra}),source),true);
   assert.deepEqual(seen,[expected,expected]);
  }
  for(const bad of ['yes',1,null,{}]){
   const view={clear(){},configure(){},updateAppearance(){},shell(){},active(){},dispose(){},nextDeadline(){return null;},render(){},tick(){}};
   const send=commands(),b=new CockpitBridge(pageId,source.origin,()=>{},view,()=>sessionId,()=>1000);b.documentHidden(false);b.ready();
   assert.equal(b.receive(send('load',{appearance,shell,redBelow:25,showAllModels:bad}),source),false);
   assert.equal(b.receive(send('load',{appearance,shell,redBelow:25}),source),true);
   assert.equal(b.receive(send('appearance',{...appearance,redBelow:25,showAllModels:bad}),source),false);
   assert.equal(b.receive(send('appearance',{...appearance,redBelow:25,appearance:{showAllModels:true}}),source),false);
  }
 }finally{console.warn=original;}
});

test('skin (D604) is an optional graphite|grey colourway on load and appearance; absent means graphite; anything else is rejected',()=>{
 for(const [input,expected] of [['grey','grey'],['graphite','graphite'],[undefined,'graphite']]){
  const seen=[],view={clear(){},configure(){},updateAppearance(){},skin(value){seen.push(value);},shell(){},active(){},dispose(){},nextDeadline(){return null;},render(){},tick(){}};
  const send=commands(),b=new CockpitBridge(pageId,source.origin,()=>{},view,()=>sessionId,()=>1000);b.documentHidden(false);b.ready();
  const extra=input===undefined?{}:{skin:input};
  assert.equal(b.receive(send('load',{appearance,shell,redBelow:25,...extra}),source),true);
  assert.equal(b.receive(send('appearance',{...appearance,redBelow:25,...extra}),source),true);
  assert.deepEqual(seen,[expected,expected]);
 }
 for(const bad of ['Grey','slate','',1,true,null,{}]){
  const view={clear(){},configure(){},updateAppearance(){},skin(){throw Error('a rejected message must not reach the view');},shell(){},active(){},dispose(){},nextDeadline(){return null;},render(){},tick(){}};
  const send=commands(),b=new CockpitBridge(pageId,source.origin,()=>{},view,()=>sessionId,()=>1000);b.documentHidden(false);b.ready();
  assert.equal(b.receive(send('load',{appearance,shell,redBelow:25,skin:bad}),source),false);
  assert.equal(b.receive(send('appearance',{...appearance,redBelow:25,skin:bad}),source),false);
  assert.equal(b.receive(send('appearance',{...appearance,redBelow:25,appearance:{skin:'grey'}}),source),false);
 }
 // A view without the optional hook keeps working (older pages).
 const view={clear(){},configure(){},updateAppearance(){},shell(){},active(){},dispose(){},nextDeadline(){return null;},render(){},tick(){}};
 const send=commands(),b=new CockpitBridge(pageId,source.origin,()=>{},view,()=>sessionId,()=>1000);b.documentHidden(false);b.ready();
 assert.equal(b.receive(send('load',{appearance,shell,redBelow:25,skin:'grey'}),source),true);
});

test('pinnedModels (D136): restored from load before configure, reported after each long-press, strictly validated',()=>{
 const order=[],events=[];
 const view={clear(){},configure(){order.push('configure');},restorePins(ids){order.push(['pins',ids]);},updateAppearance(){},shell(){},active(){},dispose(){},nextDeadline(){return null;},render(){},tick(){}};
 const send=commands(),b=new CockpitBridge(pageId,source.origin,v=>events.push(JSON.parse(v)),view,()=>sessionId,()=>1000);b.documentHidden(false);b.ready();
 assert.equal(b.receive(send('load',{appearance,shell,redBelow:25,pinnedModels:['model-b','model-a']}),source),true);
 assert.deepEqual(order,[['pins',['model-b','model-a']],'configure']);
 // Not active yet: the report is kept and sent when the page becomes active.
 assert.equal(b.pinModels(['model-a']),false);
 assert.equal(b.receive(send('visibility',{visible:true,occluded:false,key:true}),source),true);
 let sent=events.filter(e=>e.type==='action'&&e.action==='pinnedModels');
 assert.deepEqual(sent.map(e=>e.ids),[['model-a']]);
 assert.equal(b.pinModels(['model-c','model-a']),true);
 sent=events.filter(e=>e.type==='action'&&e.action==='pinnedModels');
 assert.deepEqual(sent.map(e=>e.ids),[['model-a'],['model-c','model-a']]);
 assert.equal(b.pinModels(['bad\u0007id']),false);
 assert.equal(events.filter(e=>e.type==='action'&&e.action==='pinnedModels').length,2);
 for(const bad of ['x',[1],[''],Array.from({length:65},(_,i)=>'m'+i),null]){
  const b2=new CockpitBridge(pageId,source.origin,()=>{},{...view,restorePins(){}},()=>sessionId,()=>1000);b2.documentHidden(false);b2.ready();
  assert.equal(b2.receive(send('load',{appearance,shell,redBelow:25,pinnedModels:bad}),source),false);
 }
});
test('G3-66: a show tick before the page document event is accepted once the host says visible',()=>{
  const f=fixture(),tick={nowUnixMs:'1793620800000',reason:'show'};
  assert.equal(f.bridge.receive(f.send('display',{data:capture()}),source),true);
  // A prewarmed page: its own visibilitychange has not fired yet, so the document still reports hidden.
  f.bridge.documentHidden(true);
  assert.equal(f.bridge.receive(f.send('visibility',{visible:true,occluded:false,key:true}),source),true);
  assert.equal(f.bridge.receive(f.send('tick',tick),source),true);
});
test('G3-66: a tick refused while the document is hidden names its code, and the next tick is accepted',()=>{
  const f=fixture(),tick={nowUnixMs:'1793620800000',reason:'show'};
  assert.equal(f.bridge.receive(f.send('display',{data:capture()}),source),true);
  f.bridge.documentHidden(true);
  assert.equal(f.bridge.receive(f.send('tick',tick),source),false);
  assert.equal(f.bridge.lastReject,'tick.documentHidden');
  f.bridge.documentHidden(false);
  assert.equal(f.bridge.receive(f.send('tick',tick),source),true);
  assert.equal(f.bridge.lastReject,'none');
});
test('G3-66: reject codes are fixed code paths and never carry message data',()=>{
  const f=fixture(),base=JSON.parse(f.send('display',{data:capture()}));
  const secret='synthetic-secret-value';
  const cases=[[{...base,data:{...base.data,accessToken:secret}},'data.schema'],[{...base,extra:secret},'display.keys'],[{...base,requestId:secret},'msg.header'],[{...base,type:secret},'msg.type']];
  for(const [msg,code] of cases){assert.equal(f.bridge.receive(JSON.stringify(msg),source),false);assert.equal(f.bridge.lastReject,code);assert.ok(!f.bridge.lastReject.includes(secret));assert.match(f.bridge.lastReject,/^[a-z]+\.[A-Za-z]+$/);}
  assert.equal(f.bridge.receive(' '.repeat(MAX_MESSAGE_BYTES+1),source),false);assert.equal(f.bridge.lastReject,'msg.size');
});
test('CKP-SHELL-33: the host ignition message lights and puts out the base bells, strictly typed',()=>{
  const f=fixture(),lit=[];f.bridge.view.ignite=on=>lit.push(on);
  assert.equal(f.bridge.receive(f.send('ignition',{on:true}),source),true);
  assert.equal(f.bridge.receive(f.send('ignition',{on:false}),source),true);
  assert.deepEqual(lit,[true,false]);
  for(const bad of [{on:'yes'},{},{on:true,extra:1}])assert.equal(f.bridge.receive(f.send('ignition',bad),source),false);
  assert.deepEqual(lit,[true,false],'a malformed ignition has no effect');
});
test('WP-22 macrevb-1062-3: the field\'s selection reaches the view as a public model id or a clear, strictly typed',()=>{
  const f=fixture(),picked=[];f.bridge.view.selectModel=id=>picked.push(id);
  assert.equal(f.bridge.receive(f.send('select',{model:'sonnet-5.5'}),source),true);
  assert.equal(f.bridge.receive(f.send('select',{model:null}),source),true);
  assert.deepEqual(picked,['sonnet-5.5',null]);
  for(const bad of [{},{model:''},{model:7},{model:'x'.repeat(129)},{model:'a\u0000b'},{model:'m1',effort:'high'}]){assert.equal(f.bridge.receive(f.send('select',bad),source),false);assert.equal(f.bridge.lastReject,'select.fields');}
  assert.deepEqual(picked,['sonnet-5.5',null],'a malformed selection (or one carrying a tried effort) has no effect');
  f.bridge.view.selectModel=()=>{throw Error('view');};
  assert.equal(f.bridge.receive(f.send('select',{model:'m1'}),source),false);assert.equal(f.bridge.lastReject,'select.view');
  assert.notEqual(f.bridge.state,'unloaded','a selection the view cannot apply never unloads the page');
});
test('WP-22 #1062: the host tells the page the enlarged field closed, strictly typed and without unloading on a view error',()=>{
  const f=fixture();let closed=0;f.bridge.view.fieldClosed=()=>closed++;
  assert.equal(f.bridge.receive(f.send('fieldClosed',{}),source),true);assert.equal(closed,1);
  assert.equal(f.bridge.receive(f.send('fieldClosed',{reason:'esc'}),source),false);assert.equal(f.bridge.lastReject,'fieldClosed.keys');
  f.bridge.view.fieldClosed=()=>{throw Error('view');};
  assert.equal(f.bridge.receive(f.send('fieldClosed',{}),source),false);assert.equal(f.bridge.lastReject,'fieldClosed.view');
  assert.notEqual(f.bridge.state,'unloaded');assert.equal(closed,1);
});
test('D695: the Glance offersDeck message is strictly typed, and the Glance actions are fixed names',()=>{
  const f=fixture();const seen=[];f.bridge.view.glance=value=>seen.push(value);
  assert.equal(f.bridge.receive(f.send('glance',{offersDeck:true}),source),true);assert.deepEqual(seen,[true]);
  assert.equal(f.bridge.receive(f.send('glance',{offersDeck:'yes'}),source),false);assert.equal(f.bridge.lastReject,'glance.fields');
  assert.equal(f.bridge.receive(f.send('glance',{}),source),false);
  f.bridge.view.glance=()=>{throw Error('view');};
  assert.equal(f.bridge.receive(f.send('glance',{offersDeck:false}),source),false);assert.equal(f.bridge.lastReject,'glance.view');
  assert.notEqual(f.bridge.state,'unloaded');
  for(const action of ['glanceToDeck','glanceEscape','glanceDismiss'])assert.equal(f.bridge.action(action),true);
  assert.deepEqual(f.events.filter(e=>e.type==='action').map(e=>e.action),['glanceToDeck','glanceEscape','glanceDismiss']);
  assert.equal(f.bridge.action('glanceOpen'),false);
});
test('Glance opens only an active, currently displayed member', () => {
  const f = fixture();
  const data = capture();
  const key = data.subscriptions[0].subscriptionRef;
  assert.equal(f.bridge.action('glanceOpenMember', key), false);
  assert.equal(f.bridge.receive(f.send('display', { data }), source), true);
  assert.equal(f.bridge.action('glanceOpenMember', 'all'), false);
  assert.equal(f.bridge.action('glanceOpenMember', 'ffffffffffffffff'), false);
  assert.equal(f.bridge.action('glanceOpenMember', key), true);
  assert.equal(f.events.at(-1).key, key);
  assert.equal(f.bridge.receive(f.send('visibility', { visible: false, occluded: false, key: false }), source), true);
  assert.equal(f.bridge.action('glanceOpenMember', key), false);
});
test('Alerts Retry is a payload-free action from an active display', () => {
  const f = fixture();
  assert.equal(f.bridge.action('retryReadings'), false);
  assert.equal(f.bridge.receive(f.send('display', { data: capture() }), source), true);
  assert.equal(f.bridge.action('retryReadings', 'all'), false);
  assert.equal(f.bridge.action('retryReadings'), true);
  const [sent] = f.events.filter(e => e.type === 'action');
  assert.equal(sent.action, 'retryReadings');
  assert.equal('tool' in sent || 'key' in sent, false);
  assert.equal(f.bridge.receive(f.send('visibility', { visible: false, occluded: false, key: false }), source), true);
  assert.equal(f.bridge.action('retryReadings'), false);
  assert.equal(f.events.filter(e => e.type === 'action').length, 1);
});
test('G3-96: reset events as CLI v0.5.59 emits them (kind, confirmedAt, confirmedAtBasis) are displayed, not rejected as data.schema',()=>{
  // Build 14d: the CLI sets kind on every reset event and a confirmation time on a confirmed one. Their schema nodes
  // carried an enum without a type, which the page's bounded validator refuses, so every display with a published
  // reset event (the live Codex reset credit) failed with data.schema and the cockpit never opened.
  // The events come from the real projector (resetevents.CaptureEvents via swiftwire), unedited: announced direct reset,
  // announced reset credit and a confirmed credit. A field the producer adds shows up here without anyone transcribing it.
  const f=fixture(),data=capture();
  assert.deepEqual(data.details.resetEvents.map(e=>[e.kind,e.status,e.confirmedAtBasis??null]),[['reset_credit','confirmed','firstSeen'],['reset_credit','announced',null],['direct_reset','announced',null]]);
  const accepted=f.bridge.receive(f.send('display',{data}),source);
  assert.equal(f.bridge.lastReject,'none');
  assert.equal(accepted,true);
  assert.deepEqual(f.retained().details.resetEvents,data.details.resetEvents);
});
// Recovery contract (G3-96, G3-116; cockpit recovery step 2): a refusal proves the page answered. A view exception is
// refused and the page stays loaded with what it showed; a revision refused once is quarantined.
function failing() {
  const calls=[],fail={render:false,appearance:false,shell:false,tick:false};let shown=null,id=500;
  const view={clear(){shown=null;calls.push('clear');},render(data){if(fail.render)throw Error('synthetic render failure');shown=data;calls.push('render');},nextDeadline(){return null;},
    tick(){if(fail.tick)throw Error('synthetic tick failure');calls.push('tick');},configure(){},updateAppearance(){if(fail.appearance)throw Error('synthetic appearance failure');calls.push('appearance');},
    shell(){if(fail.shell)throw Error('synthetic shell failure');calls.push('shell');},active(){},dispose(){calls.push('dispose');}};
  const events=[],bridge=new CockpitBridge(pageId,source.origin,value=>events.push(JSON.parse(value)),view,()=>`00000000-0000-4000-8000-${String(++id).padStart(12,'0')}`);
  const send=commands();bridge.documentHidden(false);bridge.ready();
  assert.equal(bridge.receive(send('load',{appearance,shell}),source),true);
  assert.equal(bridge.receive(send('visibility',{visible:true,occluded:false,key:true}),source),true);
  return {bridge,send,events,calls,fail,shown:()=>shown};
}
test('a display whose render throws is refused, the page stays loaded, and the next good display renders',()=>{
  const f=failing(),good=capture();
  assert.equal(f.bridge.receive(f.send('display',{data:good}),source),true);
  const next=capture();next.projection.rows[0].name={en:'Next',zh:'下一个'};
  f.fail.render=true;
  assert.equal(f.bridge.receive(f.send('display',{data:next}),source),false);
  assert.equal(f.bridge.lastReject,'display.render');
  assert.equal(f.bridge.disposed,false,'a render failure is not an unload');
  assert.equal(f.bridge.state,'ready');
  assert.equal(f.calls.includes('dispose'),false);
  assert.deepEqual(f.shown(),good,'the last rendered data stays');
  assert.equal(f.events.filter(e=>e.type==='rendered').length,1,'no rendered receipt for the refused display');
  f.fail.render=false;
  const after=capture();after.projection.rows[0].name={en:'After',zh:'之后'};
  assert.equal(f.bridge.receive(f.send('display',{data:after}),source),true,'a good display recovers without disposal');
  assert.deepEqual(f.shown(),after);
  assert.equal(f.events.filter(e=>e.type==='rendered').length,2);
});
test('a refused revision sent again is quarantined; another revision, a clear or a rendered display lifts it',()=>{
  const f=failing(),bad=capture();bad.projection.rows.push(bad.projection.rows[0]); // duplicate row id: schema refusal
  assert.equal(f.bridge.receive(f.send('display',{data:bad}),source),false);
  assert.equal(f.bridge.lastReject,'data.rowDuplicate');
  assert.equal(f.bridge.receive(f.send('display',{data:bad}),source),false);
  assert.equal(f.bridge.lastReject,'display.quarantined','the identical revision is refused at once');
  assert.equal(f.bridge.receive(f.send('display',{data:capture()}),source),true,'a different revision is tried and renders');
  assert.equal(f.bridge.receive(f.send('display',{data:bad}),source),false);
  assert.equal(f.bridge.lastReject,'data.rowDuplicate','after a rendered display the old revision is validated again');
  f.fail.render=true;const throwing=capture();
  assert.equal(f.bridge.receive(f.send('display',{data:throwing}),source),false);
  assert.equal(f.bridge.receive(f.send('display',{data:throwing}),source),false);
  assert.equal(f.bridge.lastReject,'display.quarantined','a revision whose render threw is quarantined too');
  assert.equal(f.bridge.disposed,false);
});
test('appearance, shell and tick view exceptions are refused without unloading the page',()=>{
  const f=failing();assert.equal(f.bridge.receive(f.send('display',{data:capture()}),source),true);
  for(const [kind,message,code] of [['appearance',['appearance',{...appearance,locale:'zh-CN'}],'appearance.view'],['shell',['shell',shell],'shell.view'],['tick',['tick',{nowUnixMs:'1000',reason:'deadline'}],'tick.view']]){
    f.fail[kind]=true;
    assert.equal(f.bridge.receive(f.send(...message),source),false,kind);
    assert.equal(f.bridge.lastReject,code);
    assert.equal(f.bridge.disposed,false,`${kind}: the page stays loaded`);
    f.fail[kind]=false;
    assert.equal(f.bridge.receive(f.send(...message),source),true,`${kind}: the next one is taken`);
  }
  assert.equal(f.calls.includes('dispose'),false);
});
// macrevc-1216-3: the expiry check runs after the context fence and never before a terminal unload.
test('a failing expiry check neither blocks an unload nor changes the context-check result',()=>{
  const f=failing();let throwing=false;
  f.bridge.view.expire=()=>{if(throwing)throw Error('synthetic expiry render failure');};
  assert.equal(f.bridge.receive(f.send('display',{data:capture()}),source),true);
  throwing=true;
  // A message for a stale context is refused as a stale context, whatever the expiry would do.
  assert.equal(f.bridge.receive(f.send('shell',{...shell,generation:'9999'}),source),false);
  assert.equal(f.bridge.lastReject,'recv.context');
  // A same-context message that reaches the expiry is refused for it, and the page stays loaded.
  assert.equal(f.bridge.receive(f.send('shell',{...shell}),source),false);
  assert.equal(f.bridge.lastReject,'expire.view');assert.equal(f.bridge.disposed,false);
  // The unload is terminal and does not wait on the expiry.
  assert.equal(f.bridge.receive(f.send('unload'),source),true);
  assert.equal(f.bridge.disposed,true);assert.equal(f.bridge.state,'unloaded');
});
test('the real Go cockpit capture, as the host sends it, validates and renders through the bridge',()=>{
  // The host decodes this capture into WireCockpitData and encodes it unchanged (BridgeTests in ModelPlanCockpitWeb
  // asserts the encoded display equals the capture); the page takes it, reset events included.
  const f=failing(),data=capture();
  assert.ok(data.details.resetEvents.length>0&&data.projection.resetEvents.length>0,'the capture carries reset events');
  assert.equal(f.bridge.receive(f.send('display',{data}),source),true,f.bridge.lastReject);
  assert.deepEqual(f.shown(),data);
});
test('CKP-SHELL-50: the app range arrives in the shell before the first render and is requested by key only',()=>{
  const f=fixture();
  // The load's shell may carry the range; the view gets it with the shell, before any display.
  const g=(()=>{const calls=[];const view={clear(){},render(){calls.push('render');},nextDeadline(){return null;},tick(){},configure(){calls.push('configure');},updateAppearance(){},shell(s){calls.push(['shell',s]);},active(){},dispose(){}};
    const bridge=new CockpitBridge(pageId,source.origin,()=>{},view,()=>'00000000-0000-4000-8000-000000000999');const send=commands();bridge.documentHidden(false);bridge.ready();
    return {bridge,send,calls};})();
  assert.equal(g.bridge.receive(g.send('load',{appearance,shell:{...shell,range:'30d'}}),source),true);
  assert.deepEqual(g.calls,['configure',['shell',{...shell,range:'30d'}]],'the range is there before any render');
  for(const range of ['24h','7',30,null,'']) assert.equal(f.bridge.receive(f.send('shell',{...shell,range}),source),false,String(range));
  assert.equal(f.bridge.receive(f.send('shell',{...shell,range:'7d'}),source),true);
  assert.equal(g.bridge.receive(g.send('shell',{...shell,range:'7d'}),source),true);assert.deepEqual(g.calls.at(-1),['shell',{...shell,range:'7d'}]);
  assert.equal(f.bridge.receive(f.send('shell',shell),source),true,'an older host without a range is still a valid shell');
  // The page asks; the host decides and echoes it in the next shell.
  for(const range of ['today','7d','30d']){assert.equal(f.bridge.action('rangeSelect',range),true);assert.deepEqual({action:f.events.at(-1).action,key:f.events.at(-1).key},{action:'rangeSelect',key:range});}
  for(const bad of [undefined,'24h','month','all','7']) assert.equal(f.bridge.action('rangeSelect',bad),false,String(bad));
  assert.equal(f.bridge.receive(f.send('visibility',{visible:true,occluded:true,key:true}),source),true);
  assert.equal(f.bridge.action('rangeSelect','7d'),false,'an inactive page cannot ask');
});
test('D466 the shared news clock: strict news message, newsLook only to a host that sent one',()=>{
  const f=fixture(),got=[];
  const view=f.bridge['view'];view.news=items=>got.push(items);
  assert.equal(f.bridge.newsLook([{id:'e1',status:'confirmed'}]),false,'no news host yet: nothing is posted');
  for(const items of [[{id:'e1',status:'done',untilUnixMs:null}],[{id:'e1',status:'confirmed'}],[{id:'',status:'confirmed',untilUnixMs:null}],[{id:'e1',status:'confirmed',untilUnixMs:'1.5'}],Array.from({length:65},()=>({id:'e',status:'announced',untilUnixMs:null}))])
    assert.equal(f.bridge.receive(f.send('news',{items}),source),false);
  assert.equal(got.length,0);
  assert.equal(f.bridge.receive(f.send('news',{items:[{id:'e1',status:'confirmed',untilUnixMs:'1795770000000'},{id:'e2',status:'announced',untilUnixMs:null}]}),source),true);
  assert.deepEqual(got.at(-1),[{id:'e1',status:'confirmed',until:1795770000000},{id:'e2',status:'announced',until:null}]);
  assert.equal(f.bridge.newsLook([{id:'e1',status:'confirmed'}]),true);
  assert.deepEqual(f.events.at(-1).events,[{id:'e1',status:'confirmed'}]);assert.equal(f.events.at(-1).action,'newsLook');
  assert.equal(f.bridge.newsLook([{id:'e1',status:'later'}]),false);
});
test('macrevb-1290-1 late negotiation: looks before the first news message are replayed once, with their time, if still live',()=>{
  const f=fixture(),looks=()=>f.events.filter(e=>e.type==='action'&&e.action==='newsLook');
  const at=Date.now()-60_000;
  assert.equal(f.bridge.newsLook([{id:'live',status:'confirmed'},{id:'gone',status:'announced'}],at),false);
  assert.equal(f.bridge.newsLook([{id:'live',status:'confirmed'}],at+5000),false,'a second look at the same news keeps the first time');
  assert.equal(looks().length,0);
  const until=String(Date.now()+3_600_000);
  assert.equal(f.bridge.receive(f.send('news',{items:[{id:'live',status:'confirmed',untilUnixMs:until},{id:'gone',status:'announced',untilUnixMs:null}]}),source),true);
  assert.deepEqual(looks().map(e=>e.events),[[{id:'live',status:'confirmed',atUnixMs:String(at)}]]);
  // Replayed once only: a later news message posts nothing more.
  assert.equal(f.bridge.receive(f.send('news',{items:[{id:'live',status:'confirmed',untilUnixMs:until}]}),source),true);
  assert.equal(looks().length,1);
});
test('b8-owner-63: the shell carries an optional boolean busy to the view; anything else is refused',()=>{
  const seen=[];const f=fixture();f.bridge.view.shell=v=>seen.push(v);
  assert.equal(f.bridge.receive(f.send('shell',{...shell,busy:true}),source),true);
  assert.equal(seen.at(-1)?.busy,true);
  assert.equal(f.bridge.receive(f.send('shell',{...shell,busy:false}),source),true);
  assert.equal(seen.at(-1)?.busy,false);
  assert.equal(f.bridge.receive(f.send('shell',{...shell,busy:'yes'}),source),false);
  assert.equal(f.bridge.receive(f.send('shell',{...shell}),source),true);
  assert.equal('busy' in seen.at(-1),false,'an older host that sends no busy leaves it out');
});

// The query fixtures cross the very same decoder as a native display message.
for (const [id, replay] of Object.entries(engineProviders())) {
  test('provider production query decodes: ' + id, () => {
    const f = fixture();
    assert.ok(replay.display);
    assert.equal(f.bridge.receive(f.send('display', { data: replay.display }), source), true);
    assert.deepEqual(f.retained(), replay.display);
  });
}
for (const [id, scenario] of Object.entries(PROVIDER_SCENARIOS)) {
  if (!id.includes('production-quota-only') && !/^provider-(codex|zcode|claude|opencodego)-(bound|unbound|imported)$/.test(id) && id !== 'provider-antigravity-ten-days') continue;
  test('provider surface replay decodes: ' + id, () => {
    const f = fixture(), data = scenario.mut(scenes[scenario.scene]().data);
    assert.equal(f.bridge.receive(f.send('display', { data }), source), true);
    assert.deepEqual(f.retained(), data);
  });
}

test('D667: one update offer is included once in the shared unread report and acknowledged by identity', () => {
  const offer = '00000000-0000-4000-8000-000000000123';
  const ordinary = 'a'.repeat(32);
  assert.deepEqual(reminderUnreadIDs([ordinary, ordinary], offer), [ordinary, offer]);
  assert.deepEqual(reminderUnreadIDs([ordinary, offer], offer), [ordinary, offer]);
  const f = fixture();
  assert.equal(f.bridge.receive(f.send('display', {data:capture()}), source), true);
  assert.equal(f.bridge.receive(f.send('appearance', {...appearance, teUpdateReminder: offer}), source), true);
  assert.equal(f.bridge.action('teAcknowledgeUpdate', offer), true);
  assert.equal(f.events.at(-1).key, offer);
  assert.equal(f.events.at(-1).action, 'teAcknowledgeUpdate');
  assert.deepEqual(reminderUnreadIDs([ordinary]), [ordinary]);
});

test('D831: the read flag of an offered update is a boolean on the appearance message', () => {
  const offer = '00000000-0000-4000-8000-000000000123';
  const f = fixture();
  assert.equal(f.bridge.receive(f.send('display', {data:capture()}), source), true);
  assert.equal(f.bridge.receive(f.send('appearance', {...appearance, teUpdateReminder: offer, teUpdateRead: true}), source), true);
  assert.equal(f.bridge.receive(f.send('appearance', {...appearance, teUpdateReminder: offer, teUpdateRead: 'yes'}), source), false);
});

// #2589: use the generated engine replay of a pasted-key subscription, including its actual row ID,
// route, quota display and single five-hour window. The published calendar is the separate details seam.
test('P2-51 pasted-key ZCode peak calendar survives the bridge and hatches today and seven days, never thirty', () => {
  const f = fixture(), data = engineProviders()['zcode-quota-only'].display;
  const now = Date.parse('2026-11-04T12:00:00Z');
  assert.equal(data.projection.rows[0].accounts[0].route, 'api_key_api');
  data.details = { version: 1, sources: [], subscriptions: [], sessions: [], sessionCoverage: 'unavailable', resetEvents: [], alerts: [], peaks: [
    { rowId: 'zai', startsAt: '2026-11-04T12:00:00Z', endsAt: '2026-11-04T14:00:00Z', status: 'tentative' },
    { rowId: 'zai', startsAt: '2026-11-09T12:00:00Z', endsAt: '2026-11-09T16:00:00Z', status: 'tentative' },
    { rowId: 'zai', startsAt: '2026-11-24T12:00:00Z', endsAt: '2026-11-24T16:00:00Z', status: 'tentative' },
  ] };
  // This view has no plugin columns, as the TE Deck: it takes the app's plugin state and ignores it (#2998).
  assert.equal(f.bridge.receive(f.send('plugins', { plugins: { version: 1, entries: [], settings: {} } }), source), true);
  assert.equal(f.bridge.receive(f.send('display', { data }), source), true);
  assert.deepEqual(f.retained().details.peaks, data.details.peaks);
  const render = (range, compact) => {
    const retained = f.retained();
    return tapeHTML(retained, quotaRows(retained, now), undefined, now, range, 'en', value => value.en, undefined, compact);
  };
  for (const [range, count] of [['today', 1], ['7d', 2], ['30d', 0]]) {
    for (const compact of [undefined, () => 'GLM']) {
      const html = render(range, compact);
      assert.equal((html.match(/class="te-tape-peak"/g) ?? []).length, count, range);
      assert.equal(/Peak \(tentative\)/.test(html), count > 0, range);
    }
  }
  // Missing rules are said in the lane's name and tooltip; a lane with data carries no text of its own.
  const spoken = /class="te-tape-lane"[^>]* aria-label="([^"]+) · Peak rules unavailable" title="\1 · Peak rules unavailable"/;
  for (const compact of [undefined, () => 'GLM']) assert.doesNotMatch(render('7d', compact), spoken);
  for (const peaks of [[], undefined]) {
    data.details.peaks = peaks;
    assert.equal(f.bridge.receive(f.send('display', { data }), source), true);
    for (const compact of [undefined, () => 'GLM']) {
      const html = render('7d', compact);
      assert.match(html, spoken);
      assert.doesNotMatch(html.replace(/<[^>]*>/g, ''), /Peak rules unavailable/);
    }
  }
});

// #2710: the strip says in text that peak hours are unknown, and one subscription's hatching is explained with its hours.
test('#2710 the Deck strip writes missing peak rules and the hatched hours on screen, in English and Chinese', () => {
  // The strip writes local hours: move the replay's UTC times to the same wall clock, so the reading and its reset
  // stay where they were against the clocks and peak hours below in every time zone.
  const at = hour => new Date(2026, 10, 4, hour).toISOString(), now = Date.parse(at(12));
  const shift = now - Date.parse('2026-11-04T12:00:00Z');
  const data = JSON.parse(JSON.stringify(engineProviders()['zcode-quota-only'].display), (_, value) =>
    /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(value) ? new Date(Date.parse(value) + shift).toISOString() : value);
  data.details = { version: 1, sources: [], subscriptions: [], sessions: [], sessionCoverage: 'unavailable', resetEvents: [], alerts: [], peaks: [] };
  const row = data.projection.rows[0];
  const note = (locale, { one = true, range = 'today', strip = true, compact } = {}) => {
    const rows = quotaRows(data, now);
    const html = tapeHTML(data, rows, one ? rows[0] : undefined, Date.parse(at(8)), range, locale, value => value[locale === 'en' ? 'en' : 'zh'],
      undefined, compact, { span: { today: 1, '7d': 7, '30d': 30 }[range] * 86_400_000, strip });
    return /data-role="te-peak-note"[^>]*>([^<]*)</.exec(html)?.[1] ?? null;
  };
  for (const one of [true, false]) {
    assert.equal(note('en', { one }), row.name.en + ' · Peak rules unavailable');
    assert.equal(note('zh-CN', { one }), row.name.zh + ' · 读不到高峰规则');
  }
  assert.equal(note('en', { strip: false }), null);
  // The line above the strip shows a mark's data-tip on pointing: every band of the lane says it, in every range.
  for (const [locale, missing] of [['en', 'Peak rules unavailable'], ['zh-CN', '读不到高峰规则']]) {
    for (const range of ['today', '30d']) {
      const html = tapeHTML(data, quotaRows(data, now), undefined, now, range, locale, value => value[locale === 'en' ? 'en' : 'zh']);
      const tips = [...html.matchAll(/(?:class="te-tape-(?:available|metered|unavailable)"|<rect class="te-tape-[a-z-]+")[^>]*? data-tip="([^"]*)"/g)];
      assert.ok(tips.length, range);
      for (const [, tip] of tips) assert.ok(tip.endsWith(' · ' + missing), tip);
    }
  }
  assert.equal(note('en', { compact: () => 'GLM' }), null);
  data.details.peaks = [{ rowId: row.id, startsAt: at(14), endsAt: at(18), status: 'confirmed' }];
  assert.equal(note('en'), 'Hatching = peak, 14:00–18:00');
  assert.equal(note('zh-CN'), '斜线 = 高峰 14:00–18:00');
  assert.equal(note('en', { one: false }), null);
  assert.equal(note('en', { range: '30d' }), null, 'thirty days draws no hatching to explain');
  data.details.peaks = [{ rowId: row.id, startsAt: at(14), endsAt: at(18), status: 'tentative' }];
  assert.equal(note('en'), 'Hatching = peak, 14:00–18:00 (tentative)');
  assert.equal(note('zh-CN'), '斜线 = 高峰 14:00–18:00（暂定）');

  // Hours without a day are said only when they hold for every hatched peak; otherwise each entry names its day. 4 November is a Wednesday.
  const day = (date, hour) => new Date(2026, 10, date, hour).toISOString();
  const said = (peaks, range = '7d') => {
    data.details.peaks = peaks.map(([startsAt, endsAt]) => ({ rowId: row.id, startsAt, ...(endsAt ? { endsAt } : {}), status: 'confirmed' }));
    return ['en', 'zh-CN'].map(locale => note(locale, { range }));
  };
  assert.deepEqual(said([[day(5, 14), day(5, 18)], [day(6, 14), day(6, 18)]]), ['Hatching = peak, 14:00–18:00', '斜线 = 高峰 14:00–18:00'], 'the same hours every day');
  assert.deepEqual(said([[day(4, 12), day(4, 14)], [day(9, 12), day(9, 16)]]),
    ['Hatching = peak, Wed 12:00–14:00, Mon 12:00–16:00', '斜线 = 高峰 周三 12:00–14:00、周一 12:00–16:00'], 'different hours on two days');
  assert.deepEqual(said([[day(2, 14)]]), ['Hatching = peak, from Mon 14:00', '斜线 = 高峰 周一 14:00 起'], 'an open peak that began two days ago');
  assert.deepEqual(said([[day(6, 14)]]), ['Hatching = peak, from Fri 14:00', '斜线 = 高峰 周五 14:00 起'], 'an open peak that starts in two days');
  assert.deepEqual(said([[day(4, 14)]], 'today'), ['Hatching = peak, from 14:00', '斜线 = 高峰 14:00 起'], 'an open peak that starts today');
  assert.deepEqual(said([[day(5, 22), day(6, 2)]]), ['Hatching = peak, Thu 22:00–Fri 02:00', '斜线 = 高峰 周四 22:00–周五 02:00'], 'an end on another day');
  assert.deepEqual(said([[day(5, 22), day(6, 2)], [day(6, 22), day(7, 2)]]), ['Hatching = peak, 22:00–02:00', '斜线 = 高峰 22:00–02:00'], 'the same hours every night');
  // Each peak has its own status: the line says "tentative" of all peaks only when all are, and never of a confirmed one without "some".
  const [wed, thu, fri] = [[day(4, 14), day(4, 18)], [day(5, 14), day(5, 18)], [day(6, 12), day(6, 16)]];
  const status = (...peaks) => {
    data.details.peaks = peaks.map(([[startsAt, endsAt], status]) => ({ rowId: row.id, startsAt, endsAt, status }));
    return ['en', 'zh-CN'].map(locale => note(locale, { range: '7d' }));
  };
  const [c, t] = ['confirmed', 'tentative'];
  for (const [first, second, en, zh] of [[c, c, '', ''], [t, t, ' (tentative)', '（暂定）'], [c, t, ' (some tentative)', '（部分暂定）'], [t, c, ' (some tentative)', '（部分暂定）']]) {
    const label = first + ', ' + second;
    assert.deepEqual(status([wed, first], [thu, second]), ['Hatching = peak, 14:00–18:00' + en, '斜线 = 高峰 14:00–18:00' + zh], label);
    // In English a list with the word behind it does not surely fit, so the short sentence stands in for it.
    assert.deepEqual(status([wed, first], [fri, second]), ['Hatching = peak, ' + (en ? 'hours differ' : 'Wed 14:00–18:00, Fri 12:00–16:00') + en,
      '斜线 = 高峰 周三 14:00–18:00、周五 12:00–16:00' + zh], label + ', different hours');
    // The same hours on Thursday and Friday, other hours from Saturday on: five entries, never a list that ends in "…".
    const five = [[day(5, 1), day(5, 5)], [day(6, 1), day(6, 5)], [day(7, 2), day(7, 6)], [day(8, 2), day(8, 6)], [day(9, 2), day(9, 6)]];
    assert.deepEqual(status(...five.map((peak, index) => [peak, index ? second : first])), ['Hatching = peak, hours differ' + en, '斜线 = 高峰 各段时间不同' + zh], label + ', five peaks');
  }
  // Pointing at a peak gives its own day, hours and status, also with fewer than four lanes. The Glance stays as it is.
  const [only] = quotaRows(data, now);
  const tips = compact => [...tapeHTML(data, [only], only, Date.parse(at(8)), '7d', 'en', value => value.en, undefined, compact, { span: 7 * 86_400_000, strip: true })
    .matchAll(/class="te-tape-peak" data-tip="[^"]*? · ([^"]*)"/g)].map(([, tip]) => tip);
  status([[day(5, 1), day(5, 5)], c], [[day(9, 2), day(9, 6)], t]);
  assert.deepEqual([...new Set(tips())], ['Official peak, counts faster · Thu 01:00–05:00', 'Peak (tentative), counts faster · Mon 02:00–06:00']);
  assert.deepEqual([...new Set(tips(() => 'GLM'))], ['Official peak, counts faster', 'Peak (tentative), counts faster']);
  // With four lanes the line above the strip says the same about the peak pointed at.
  const lanes = quotaRows(data, now)[0];
  const four = { ...lanes, windows: Array.from({ length: 4 }, () => lanes.windows[0]) };
  data.details.peaks = [[day(4, 12), day(4, 14)], [day(9, 12), day(9, 16)]].map(([startsAt, endsAt]) => ({ rowId: row.id, startsAt, endsAt, status: 'confirmed' }));
  const pointed = tapeHTML(data, [four], four, Date.parse(at(8)), '7d', 'en', value => value.en, undefined, undefined, { span: 7 * 86_400_000, strip: true });
  assert.match(pointed, /data-tip="[^"]*Official peak, counts faster · Mon 12:00–16:00"/);
  assert.doesNotMatch(pointed, /te-peak-note/);
  // The grey band of an old reading keeps its hatching (#2589), so the line explains it. A window that is used up until after the peak draws none.
  const [window] = lanes.windows, spent = { ...window, remaining: 0, reset: Date.parse(day(10, 9)) };
  data.details.peaks = [{ rowId: row.id, startsAt: day(5, 14), endsAt: day(5, 18), status: 'confirmed' }];
  for (const [windows, kept, hatched] of [[[{ ...window, stale: true }], true, true], [[{ ...window, stale: true }, spent], true, true], [[spent], false, false]]) {
    const one = { ...lanes, windows }, html = tapeHTML(data, [one], one, Date.parse(at(8)), '7d', 'en', value => value.en, undefined, undefined, { span: 7 * 86_400_000, strip: true });
    assert.equal(html.includes('class="te-tape-retained"'), kept);
    assert.equal(html.includes('class="te-tape-peak"'), hatched);
    assert.equal(html.includes('Hatching = peak'), hatched, 'the line explains the hatching that is drawn, and only that');
  }
});

// The pasted-key ZCode lane, by the classes drawn on it, with one tentative peak four hours after the reading.
function zcodeLane(valueState, hoursLater, compact, range = 'today', state) {
  const data = engineProviders()['zcode-quota-only'].display;
  data.projection.rows[0].accounts[0].valueState = valueState;
  if (state) data.projection.rows[0].state = state;
  data.details = { version: 1, sources: [], subscriptions: [], sessions: [], sessionCoverage: 'unavailable', resetEvents: [], alerts: [], peaks: [
    { rowId: 'zai', startsAt: '2026-11-04T16:00:00Z', endsAt: '2026-11-04T20:00:00Z', status: 'tentative' },
  ] };
  const now = Date.parse('2026-11-04T12:00:00Z') + hoursLater * 3_600_000;
  const html = tapeHTML(data, quotaRows(data, now), undefined, now, range, 'en', value => value.en, undefined, compact);
  return new Set([...html.matchAll(/class="te-tape-(available|peak|reset|retained|retained-reset)"/g)].map(match => match[1]));
}

// #2589: a reading past its freshness but under ten minutes old still draws availability, and its row still says so. Without
// the hatching that lane reads as off-peak; the published window does not depend on the reading.
test('P2-51 a kept reading under ten minutes old keeps its bar, its reset and the published peak on the Deck and the Glance', () => {
  for (const compact of [undefined, () => 'GLM']) assert.deepEqual(zcodeLane('retained', 0, compact), new Set(['available', 'reset', 'peak']));
});

// #2589, #2518: an old reading takes the kept state on both surfaces, never a blank lane, and the published peak stays on it.
test('P2-51 an old reading shows the kept state with the published peak on the Glance as on the Deck, not a blank lane', () => {
  for (const compact of [undefined, () => 'GLM']) {
    for (const range of ['today', '7d']) assert.deepEqual(zcodeLane('retained', 2, compact, range), new Set(['retained', 'retained-reset', 'peak']), range);
    assert.ok(!zcodeLane('retained', 2, compact, '30d').has('peak'), 'thirty days draws no hatching');
  }
});

// #2926: published peak hours do not come from the failed read, so the grey lane of its last value keeps them.
test('#2926 a failed ZCode read keeps the published peak on its grey lane, today and in seven days', () => {
  for (const compact of [undefined, () => 'GLM']) {
    for (const range of ['today', '7d']) {
      assert.deepEqual(zcodeLane('retained', 2, compact, range, 'failed'), new Set(['retained', 'retained-reset', 'peak']), range);
    }
    assert.ok(!zcodeLane('retained', 2, compact, '30d', 'failed').has('peak'), 'thirty days draws no hatching');
  }
});

test('#2998: a refused plugin message names the field that failed', () => {
  const f = fixture(), good = { version: 1, entries: [], settings: {} };
  const entry = { id: 'resources', enabled: true, pinned: false };
  for (const [field, plugins] of [
    ['keys', { ...good, extra: 1 }], ['version', { ...good, version: 2 }], ['entries', { ...good, entries: {} }],
    ['settings', { ...good, settings: [] }], ['entries.keys', { ...good, entries: [{ id: 'resources' }] }],
    ['entries.id', { ...good, entries: [entry, entry] }], ['entries.enabled', { ...good, entries: [{ ...entry, enabled: 1 }] }],
    ['entries.pinned', { ...good, entries: [{ ...entry, enabled: false, pinned: true }] }],
    ['settings.id', { ...good, settings: { 'Bad id': {} } }], ['settings.values', { ...good, settings: { resources: 5 } }],
    ['settings.key', { ...good, settings: { resources: { 'a b': 5 } } }],
    ['settings.value', { ...good, settings: { resources: { intervalSeconds: 2.5 } } }],
  ]) {
    assert.equal(f.bridge.receive(f.send('plugins', { plugins }), source), false, field);
    assert.equal(f.bridge.lastReject, 'plugins.fields.' + field);
    // The host keeps letters, digits and dots, at most 40 (CockpitPageDelivery): the whole reason must survive.
    assert.match(f.bridge.lastReject, /^[a-zA-Z0-9.]{1,40}$/);
  }
  assert.equal(f.bridge.receive(f.send('plugins', { plugins: good, more: true }), source), false);
  assert.equal(f.bridge.lastReject, 'plugins.fields.keys');
});

test('#2998: a view that has plugin columns and answers false still refuses', () => {
  const view = { clear() {}, render() {}, nextDeadline() { return null; }, tick() {}, configure() {}, shell() {}, active() {}, plugins() { return false; } };
  const bridge = new CockpitBridge(pageId, source.origin, () => {}, view, () => pageId), send = commands();
  assert.equal(bridge.receive(send('load', { appearance, shell }), source), true);
  assert.equal(bridge.receive(send('plugins', { plugins: { version: 1, entries: [], settings: {} } }), source), false);
  assert.equal(bridge.lastReject, 'plugins.view');
});
