// SPDX-License-Identifier: MIT
// b8-owner-61: an established subscription has its place with a reading, a stale reading, or "?" when the user must act (D943).
// The engine half (cli/internal/quota/b8_owner_61_zcode_vanish_test.go) drives a good read, a sign-in change and a
// failed read through the real reader and rows, and writes what the rows say at each step to
// tests/shared/b8-owner-61-zcode-vanish.json. This half holds the cockpit members (tab, column, fader), the widget's
// show rule (members.ts seenMember, mirrored by EngineDockContentProvider) and the grey line to the same file, with the
// worst host memory: nothing in the seen set (a fallback key after an app restart, or a forgotten set).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {linkCompiledStudy} from '../compiled-study-link.mjs';
import {cockpitMembers,seenMember,setSeenSubscriptions} from '../../../cockpit/.tmp/compiled/src/members.js';
import {capture} from '../fixture.mjs';
import {PROVIDER_SCENARIOS} from '../fidelity/fixtures.mjs';
import {scenes} from '../../../cockpit/tools/te-proto-diff-scenes.mjs';

// The compiled page code imports the plain-JS study modules next to it; link them into the build output (ignored by git).
const out=new URL('../../../cockpit/.tmp/compiled/',import.meta.url);
linkCompiledStudy();
globalThis.document??={documentElement:{}};
const {cautionItems}=await import('../../../cockpit/.tmp/compiled/src/caution.js');

const fixture=JSON.parse(readFileSync(new URL('../../shared/b8-owner-61-zcode-vanish.json',import.meta.url),'utf8'));
const REF='00000000000000a1',now=Date.parse('2026-12-02T03:00:00Z'),at=new Date(now-60000).toISOString();

function data(step){
 const base=capture(),seed=base.projection.rows[0],row=structuredClone(seed);
 row.id='zai';row.surfaces=step.dock?['dock','menu','settings']:['menu','settings'];row.reason={...row.reason,code:step.reason};
 row.accounts=step.accounts.map(f=>({...structuredClone(seed.accounts[0]),route:f.route,valueState:f.valueState,subscriptionRef:f.verified?REF:null,accountLocator:null,
  observedAt:f.valueState==='none'?null:at,freshUntil:f.valueState==='current'?new Date(now+3600000).toISOString():null,
  quotaDisplay:undefined,lastFailure:f.lastFailure?{code:f.lastFailure,at}:null,windows:[],credits:null}));
 base.projection.rows=[row];
 base.subscriptions=row.accounts.filter(a=>a.subscriptionRef).map(a=>({subscriptionRef:a.subscriptionRef,accounts:[{tool:'zai',account:structuredClone(a)}]}));
 if(base.details){base.details.resetEvents=[];base.details.sessions=[];base.details.subscriptions=[];}
 return base;
}

for(const sc of fixture.scenarios)for(const step of sc.steps)test(`b8-owner-61 ${sc.name}: ${step.step}`,()=>{
 try{
  setSeenSubscriptions([]);
  const d=data(step),members=cockpitMembers(d);
  assert.equal(members.length,step.accounts.length,'a tab, column and fader for each account the engine places');
  for(const m of members)assert.equal(seenMember(m),true,'the widget keeps its ring (same rule)');
  const grey=cautionItems(d,now,20).filter(i=>i.level==='grey');
  for(const m of members){
   const line=grey.find(i=>i.member===m.key);
   if(m.account.valueState==='current')assert.equal(line,undefined,'a current reading has no grey line');
   else assert.equal(line?.kind,m.account.valueState==='retained'?'stale':'unreadable',`${m.account.valueState}: the grey line says why`);
  }
 }finally{setSeenSubscriptions(null);}
});

test('b8-owner-61 a verified placeholder keeps the key its reading had',()=>{
 const steps=fixture.scenarios[0].steps,before=steps.find(s=>s.accounts[0]?.valueState==='current'),after=steps.find(s=>s.accounts[0]?.valueState==='none');
 assert.ok(before&&after);
 assert.deepEqual(cockpitMembers(data(after)).map(m=>m.key),cockpitMembers(data(before)).map(m=>m.key));
});

for (const [id, scenario] of Object.entries(PROVIDER_SCENARIOS)) {
  test(id + ' keeps its widget member with no saved visibility', () => {
    const wire = scenario.mut(scenes[scenario.scene]().data);
    const [row] = wire.projection.rows;
    try {
      setSeenSubscriptions([]);
      const members = cockpitMembers(wire);
      if (id === 'provider-qwen-local-counts') {
        assert.equal(row.id, 'qwen');
        assert.deepEqual(row.accounts, []);
        assert.deepEqual(members, [], 'history-only adapter cannot invent a quota member');
        return;
      }
      assert.deepEqual(members.map(member => [member.row.id, member.key]),
        [[scenario.provider.id, row.accounts[0].subscriptionRef]]);
      assert.ok(seenMember(members[0]));
    } finally {
      setSeenSubscriptions(null);
    }
  });
}

// The engine fixture is the same one replayed by the provider browser audit.
const { quotaRows, modelKeys } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');
const { usageHTML } = await import('../../../cockpit/.tmp/compiled/src/skins/te/usage.js');
const { whereHTML } = await import('../../../cockpit/.tmp/compiled/src/skins/te/where.js');
const { modelMap } = await import('../../../cockpit/.tmp/compiled/src/skins/te/models.js');
globalThis.document.createElement ??= () => ({ getContext: () => null });
for (const provider of ['zcode', 'codex']) for (const variant of ['bound', 'unbound']) {
  test(`${provider} ${variant}: the provider fixture retains its session attribution on every page`, () => {
    const scenario = PROVIDER_SCENARIOS[`provider-${provider}-${variant}`];
    const wire = scenario.mut(scenes[scenario.scene]().data);
    const instant = Date.parse('2026-11-04T12:00:00Z');
    const rows = quotaRows(wire, instant);
    assert.equal(rows.length, 1);
    const [row] = rows;
    for (const range of ['today', '7d', '30d']) {
      const allKeys = modelKeys(wire, rows, range, instant, true);
      const accountKeys = modelKeys(wire, rows, range, instant, false);
      assert.ok(allKeys.some(key => key.model.id === scenario.provider.model));
      assert.equal(accountKeys.some(key => key.model.id === scenario.provider.model), variant === 'bound');
      assert.match(modelMap(allKeys, allKeys[0], null, false, 'en').html, /<svg/);
      const allUsage = usageHTML(wire, rows, rows, undefined, allKeys, instant, instant, range, 'en', () => '', () => '', () => '');
      const accountUsage = usageHTML(wire, rows, rows, row, accountKeys, instant, instant, range, 'en', () => '', () => '', () => '');
      const allWhere = whereHTML(wire, rows, rows, undefined, range, { locale: 'en', showProjectNames: false }, instant, instant, () => '');
      const accountWhere = whereHTML(wire, rows, rows, row, range, { locale: 'en', showProjectNames: false }, instant, instant, () => '');
      assert.match(allUsage.top, /data-reading-value="9300"/);
      assert.match(allWhere.top, /data-reading-value="9300"/);
      if (variant === 'unbound') {
        assert.match(allUsage.top, /data-role="te-usage-unbound"/);
        assert.match(accountUsage.top, /Records without an account/);
        assert.doesNotMatch(accountUsage.top, /data-reading-value="9300"/);
        assert.match(allWhere.top, /data-reading-owner="unbound"/);
        assert.match(accountWhere.top, /te-where-unconfirmed[^>]*>\s*<b>Unknown account/);
        assert.match(accountWhere.lower, /1 more with an unknown account/);
        assert.match(accountWhere.top, /data-reading-owner="unbound"/);
        assert.match(accountWhere.top, /data-reading-value="9300"/);
      } else {
        assert.match(accountUsage.top, /data-reading-value="9300"/);
        assert.match(accountWhere.top, /data-reading-value="9300"/);
        assert.match(accountUsage.lower, /data-role="te-usage-bar"/);
      }
    }
  });
}

test('incomplete session bindings use output tokens throughout the Usage range total', () => {
  const scenario = PROVIDER_SCENARIOS['provider-zcode-unbound'];
  const wire = scenario.mut(scenes[scenario.scene]().data);
  const instant = Date.parse('2026-11-04T12:00:00Z');
  const rows = quotaRows(wire, instant);
  const window = wire.history.usage.today;
  const [unbound] = window.bindings;
  window.bindings = [
    { ...unbound, tokens: { ...unbound.tokens, total: 0, output: 110, complete: false } },
    { ...unbound, subscriptionRef: rows[0].id, state: 'bound',
      tokens: { ...unbound.tokens, total: 50, output: 20, complete: true } },
  ];
  const all = usageHTML(wire, rows, rows, undefined, [], instant, instant, 'today', 'en', () => '', () => '', () => '');
  assert.match(all.top, /data-role="te-usage-unbound"/);
  assert.match(all.top, /data-reading-value="110" data-reading-unit="output"/);
  assert.match(all.top, /data-reading-value="20" data-reading-unit="output:/);
  assert.match(all.lower, /130 output tokens/);
});

// One scale holds one unit: the two series would read as 30 against 100 although one counts output and one total tokens.
test('account history in another unit than the unconfirmed records draws no second bar and names both units', () => {
  const scenario = PROVIDER_SCENARIOS['provider-zcode-unbound'];
  const wire = scenario.mut(scenes[scenario.scene]().data);
  const instant = Date.parse('2026-11-04T12:00:00Z');
  const rows = quotaRows(wire, instant);
  const window = wire.history.usage.today;
  const [unbound] = window.bindings;
  const slots = value => Array.from({ length: 24 }, (_, hour) => hour === 12 ? value : 0);
  window.bindings = [
    { ...unbound, tokens: { ...unbound.tokens, total: 100, output: 20, complete: true }, slots: slots(100) },
    { ...unbound, subscriptionRef: rows[0].id, state: 'bound', reason: undefined,
      tokens: { ...unbound.tokens, total: 0, output: 30, complete: false }, slots: slots(30) },
  ];
  const render = selected => usageHTML(wire, rows, rows, selected, [], instant, instant, 'today', 'en', () => '', () => '', () => '');
  const account = render(rows[0]);
  assert.match(account.lower, /Today 30 output tokens/);
  assert.doesNotMatch(account.lower, /te-usage-unconfirmed|data-split|te-usage-grey-key|te-usage-own-key/);
  assert.match(account.lower, /data-role="te-usage-bar"[^>]*30 output tokens/);
  assert.match(account.lower, /data-role="te-usage-key">Records without an account · 100 total tokens · not in total</);
  assert.match(account.top, /<b>Records without an account · 100 total tokens<\/b>/);
  const all = render(undefined);
  assert.match(all.lower, /Today 50 output tokens/);
  assert.match(all.top, /data-reading-value="20" data-reading-unit="output"/);
});

// Source-wide time buckets cannot describe an account when another session is unbound.
test('mixed session attribution hides account chart bars across all ranges', () => {
  const scenario = PROVIDER_SCENARIOS['provider-zcode-unbound'];
  const wire = scenario.mut(scenes[scenario.scene]().data);
  const instant = Date.parse('2026-11-04T12:00:00Z');
  const rows = quotaRows(wire, instant);
  const [row] = rows;
  for (const [range, key] of [['today', 'today'], ['7d', 'recent7d'], ['30d', 'recent30d']]) {
    const window = wire.history.usage[key];
    const [unbound] = window.bindings;
    window.bindings = [
      { ...unbound, tokens: { ...unbound.tokens, total: 9200 } },
      { ...unbound, subscriptionRef: row.id, state: 'bound', reason: undefined,
        tokens: { ...unbound.tokens, total: 100 } },
    ];
    const all = usageHTML(wire, rows, rows, undefined, [], instant, instant, range, 'en', () => '', () => '', () => '');
    const account = usageHTML(wire, rows, rows, row, [], instant, instant, range, 'en', () => '', () => '', () => '');
    assert.match(all.lower, /9\.3K tokens/);
    assert.match(all.lower, /data-role="te-usage-bar"/);
    assert.match(account.lower, /100 tokens/);
    assert.match(account.lower, /No time breakdown/);
    assert.doesNotMatch(account.lower, /data-role="te-usage-bar"/);
    const width = range === 'today' ? 24 : range === '7d' ? 7 : 5;
    for (const binding of window.bindings) {
      binding.slots = Array(width).fill(0);
      binding.slots[width - 1] = binding.tokens.total;
    }
    const mixed = usageHTML(wire, rows, rows, row, [], instant, instant, range, 'en', () => '', () => '', () => '');
    assert.match(mixed.lower, /100 tokens/);
    assert.match(mixed.lower, /data-role="te-usage-unconfirmed"[^>]*Records without an account · 9.2K tokens/);
    assert.match(mixed.lower, /data-role="te-usage-bar"[^>]*100 tokens/);
    assert.doesNotMatch(mixed.lower, /9.3K tokens/);
    window.bindings.pop();
    const only = usageHTML(wire, rows, rows, row, [], instant, instant, range, 'zh-CN', () => '', () => '', () => '');
    assert.match(only.top, /没对上账号/);
    assert.match(only.lower, /data-role="te-usage-unconfirmed"/);
    assert.doesNotMatch(only.lower, /<h2>[^<]*9.2K/);
  }
});

test('All Usage hides charts with missing source coverage or mismatched token units', () => {
  const scenario = PROVIDER_SCENARIOS['provider-zcode-unbound'];
  const instant = Date.parse('2026-11-04T12:00:00Z');
  for (const mismatch of ['shared source', 'token unit']) {
    const wire = structuredClone(scenario.mut(scenes[scenario.scene]().data));
    if (mismatch === 'shared source') {
      const other = '00000000000000a2';
      wire.subscriptions.push({ subscriptionRef: other, accounts: [] });
      wire.history.subscriptions.push({ ...wire.history.subscriptions[0], subscriptionRef: other });
    } else {
      delete wire.history.cost;
    }
    const rows = quotaRows(wire, instant);
    for (const range of ['today', '7d', '30d']) {
      const all = usageHTML(wire, rows, rows, undefined, [], instant, instant, range, 'en', () => '', () => '', () => '');
      assert.match(all.lower, /9\.3K tokens/, mismatch);
      assert.doesNotMatch(all.lower, /data-role="te-usage-bar"/, mismatch);
      assert.match(all.lower, /No time breakdown/, mismatch);
    }
  }
});
