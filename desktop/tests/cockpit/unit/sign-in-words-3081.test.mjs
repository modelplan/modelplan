// SPDX-License-Identifier: MIT
// #3081: the sentence about a saved sign-in says what is read and where its permission is. Only the native row text says
// it: the app hands that text to the web panel as the row's location, and no web screen prints it (#4042). First setup
// is handed a short label instead (#3391).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {linkCompiledStudy} from '../compiled-study-link.mjs';

linkCompiledStudy();
const compiled='../../../cockpit/.tmp/compiled/';
const {firstRunPanel}=await import(compiled+'src/skins/te/first-run.js');
const {consentPanel}=await import(compiled+'src/skins/te/overlays/consent.js');
const {providerCatalogue}=await import(compiled+'generated/providers.js');

const swift=readFileSync(new URL('../../../native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/TEManagedSubscriptions.swift',import.meta.url),'utf8');
const [,shortEn,shortZh]=swift.match(/case \.savedLoginApi:[\s\S]*?if firstRun \{ return text\("([^"]*)",\s*"([^"]*)"\) \}\s*return WireCatalogue\.sentence\("subscriptions\.savedSignInPermission", locale: text\("en", "zh-CN"\)\)/);
const short={en:shortEn,'zh-CN':shortZh};
const host=Object.fromEntries(Object.keys(short).map(locale=>{
  const catalogue=JSON.parse(readFileSync(new URL('../../../../scripts/catalogue/'+locale+'.json',import.meta.url),'utf8'));
  return [locale,catalogue['subscriptions.savedSignInPermission']];
}));

test('the sign-in answer says what is read and where its permission is',()=>{
  assert.equal(host.en,'The sign-in on this Mac, to ask for the quota. Its permission is under Reading paths and saved permissions in Settings › Subscriptions.');
  assert.equal(host['zh-CN'],'本机的登录信息，用来查额度；权限见设置 › 订阅中的「读取路径与已保存权限」。');
  const sources=providerCatalogue.providers.filter(provider=>!provider.native?.savedLoginSource &&
    providerCatalogue.scopes.some(scope=>scope.owner===provider.id && scope.route==='saved_login_api' && !scope.externalKeyStore));
  assert.deepEqual(sources.map(provider=>provider.id).sort(),['cursor','grok','kimi']);
  assert.match(swift,/if let source = catalogue\.provider\(id: tool\)\?\.native\?\.savedLoginSource/);
  assert.match(swift,/guard catalogue\.scopes\.contains\(where: \{ \$0\.owner == tool && \$0\.route == "saved_login_api" && \$0\.externalKeyStore != true \}\)/);
});

const scoped=provider=>provider.consentScopes.some(scope=>scope.endsWith('.account_usage.saved_login'));
const waiting=({id,en:name},location)=>({id,tool:id,name,plan:'',status:'waiting',location,last:'',attached:true,dismissed:false,
  routes:['local'],actions:['allow','paths','dismiss'],quotaConsent:'ask',detected:true});
/** The first-setup list and the consent it opens for one tool, as the page draws them. */
function firstSetup(tool,locale){
  const panel=firstRunPanel(()=>{}),state={subscriptionTools:[tool],firstRunEngine:'ready'};
  const list=panel.render(state,locale);
  const consent=panel.render({...state,subscriptionFocus:tool.id,subscriptionFocusRequest:'1'},locale);
  assert.ok(consent.includes(`data-first-consent="${tool.id}"`),`${tool.id}: the consent is open`);
  return {list,consent};
}
/** The Deck's consent for one tool read with its saved sign-in, as the app's Deck asks for it. */
function deck({id,en:name},locale){
  return consentPanel({scope:'consent:'+id,rows:[],page:0,managedSubscriptions:true,appearance:{locale},local:value=>value,text:key=>key,
    detected:[{id,name,detected:true,quotaSources:[],quotaLocations:['saved-login']}]});
}

test('no web screen prints the sentence for a tool that is read with its saved sign-in',()=>{
  const tools=providerCatalogue.providers.filter(scoped);
  for(const id of ['cursor','grok','kimi'])assert.ok(tools.some(tool=>tool.id===id),id);
  for(const [locale,sentence] of Object.entries(host))for(const tool of tools){
    for(const [screen,page] of Object.entries({...firstSetup(waiting(tool,sentence),locale),deck:deck(tool,locale)}))
      assert.ok(!page.includes(sentence),`${tool.id} ${locale} ${screen}`);
  }
});

// What the app's first setup is handed for these tools (#3391).
test('first setup lists the short label and its consent names the file',()=>{
  const files={cursor:'state.vscdb',grok:'~/.grok/auth.json',kimi:'~/.kimi-code/credentials/kimi-code.json'};
  for(const [locale,label] of Object.entries(short))for(const [id,file] of Object.entries(files)){
    const tool=providerCatalogue.providers.find(provider=>provider.id===id);
    const {list,consent}=firstSetup({...waiting(tool,label),activeRoute:'local'},locale);
    assert.ok(list.includes(`<small>${label}</small>`),`${id} ${locale}: the list`);
    assert.ok(consent.includes(file),`${id} ${locale}: the consent names the file`);
    for(const page of [list,consent])assert.ok(!page.includes(host[locale]),`${id} ${locale}`);
  }
});

// The host sends no place where it has none to name, as while a tool's cleanup is pending.
test('first setup says nothing about a saved sign-in where the host names no place',()=>{
  const none=providerCatalogue.providers.filter(provider=>!scoped(provider));
  assert.ok(none.some(provider=>provider.id==='kiro'));
  for(const [locale,term] of [['en','Location'],['zh-CN','位置']])for(const tool of none){
    const {consent}=firstSetup(waiting(tool,''),locale);
    assert.ok(!consent.includes(`<i>${term}</i>`),`${tool.id} ${locale}: no empty or made-up place`);
    assert.ok(!consent.includes(host[locale].slice(0,8)),`${tool.id} ${locale}`);
  }
});
