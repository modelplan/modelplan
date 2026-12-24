// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {providerCatalogue} from '../../../cockpit/.tmp/compiled/generated/providers.js';
import {compareSpeedTiers} from '../../../cockpit/.tmp/compiled/src/speed-tiers.js';
import {shadeOf} from '../../../cockpit/.tmp/compiled/src/livery.js';
import {MAKERS, TOOLS} from '../../../cockpit/.tmp/compiled/src/livery-table.js';
import {sessionTool, toolDevelopers, vendorPalette} from '../../../cockpit/.tmp/compiled/src/session-binding.js';

test('descriptor preserves the session display inventory and accepted aliases', () => {
  const expected = {codex:'codex','claude-code':'claude',claude:'claude',zcode:'zai',zai:'zai',glm:'zai',opencode:'opencodego',opencodego:'opencodego',gemini:'gemini',grok:'grok',kimi:'kimi',qwen:'qwen',cursor:'cursor',copilot:'copilot'};
  const sources = Object.fromEntries(providerCatalogue.providers.filter(p => p.sessionDisplay).flatMap(p => [p.id, ...p.aliases].map(a => [a,p.id])));
  assert.deepEqual(sources, expected);
  for (const [source, id] of Object.entries(expected)) {
    assert.equal(sessionTool(source), id);
    assert.equal(sessionTool(source.toUpperCase()), id);
  }
  for (const source of ['amp','droid','kiro','minimax','deepseek','antigravity','native:codex','unknown','']) assert.equal(sessionTool(source), null);
  assert.deepEqual(toolDevelopers, {codex:'openai',claude:'anthropic',gemini:'google',grok:'xai',kimi:'kimi',zai:'zhipuai',minimax:'minimax',qwen:'alibaba'});
  assert.deepEqual(Object.fromEntries(Object.entries(vendorPalette).map(([k,v]) => [k,v.logo])), {openai:'openai',claude:'claude',cursor:'cursor',copilot:'copilot',kimi:'kimi',glm:'zai-white',opencode:'opencode'});
});

test('fast-mode titles retain their exact harness and pool mappings', () => {
  for (const [harness, pool, title] of [['codex','codex','Codex'], ['claude-code','claude','Claude Code']]) {
    assert.deepEqual(compareSpeedTiers({id:'synthetic'}, {harness,speed:2,cost:1}), {pool,speedTiers:{[title+'|synthetic']:{speed:2,cost:1}}});
  }
  for (const harness of ['claude','CODEX','opencode','unknown','']) {
    assert.deepEqual(compareSpeedTiers({id:'synthetic'}, {harness,speed:2,cost:1}), {pool:null,speedTiers:{}});
  }
});

test('vendor keys keep the maker colours of the replaced hand copy', () => {
  const makerOf = {openai:'openai',claude:'anthropic',anthropic:'anthropic',glm:'zhipuai',zhipu:'zhipuai',zhipuai:'zhipuai',kimi:'kimi',google:'google',xai:'xai',meta:'meta',deepseek:'deepseek',alibaba:'alibaba',xiaomi:'xiaomi',minimax:'minimax'};
  const known = providerCatalogue.providers.flatMap(p => [p.id, p.brandKey, p.logoKey, ...p.aliases, ...p.defaultMakers]);
  for (const key of new Set([...Object.keys(makerOf), ...Object.keys(MAKERS), ...Object.keys(TOOLS), ...known, 'constructor', 'unknown', ''])) {
    const expected = Object.hasOwn(makerOf, key) ? MAKERS[makerOf[key]] : Object.hasOwn(TOOLS, key) ? TOOLS[key] : null;
    assert.equal(shadeOf(key), expected, key);
  }
});

test('history sources keep the harness ids the native copies mapped to a tool', () => {
  const owners = Object.fromEntries(providerCatalogue.providers.flatMap(p => p.historySources.map(source => [source, p.id])));
  assert.deepEqual(owners, {'claude-code':'claude',codex:'codex',zcode:'zai',opencode:'opencodego'});
});
